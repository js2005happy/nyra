// src/dreamHabits.ts — Dream 夜间整理之习惯、建议卡片、待办（Poki 第 7 件）。
//
// 只用两样现成的记录，不碰屏幕（Poki P8 屏幕观察不做：用户没有明确
// opt-in，Dream 里依赖屏幕观察的部分一律不实现）：
//   1. 手机活动账本 `phone-activity.jsonl`（phoneGuard.ts：time/action/app/result）。
//   2. 运行记录 `runs/<运行 ID>/events.jsonl`（tool_start 事件里的工具名与时间）。
//
// 三件确定性的事，不调模型：
//   - 习惯识别：同一 App + 同一动作，在同一个小时段里、在 14 天内出现
//     ≥3 个不同天 → 一条习惯（如“微信 09:00 发消息，5 次 / 3 天”）。
//   - 建议卡片：按规则从习惯与待办里拼（如“这个习惯出现 N 次，要不要存成
//     技能？”“有待办今天到期”），最多 5 张，标题去重。
//   - 待办：一句话 + 截止时间 + 来源 App；到点提醒（提醒只记账本与小结，
//     不跨设备推送）。
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { renameRetryAsync } from "./leafLock.ts";
import {
  mkdir as mkdirAsync, open as openAsync, readFile as readFileAsync,
  readdir as readdirAsync, rm as rmAsync,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { resolveNyraHome } from "./memory.ts";
import { EvidenceStore } from "./evidence.ts";
import { atomicWriteFileSync, scheduleCoalescedFsyncAsync } from "./fsyncCoalesce.ts";

/** 习惯识别往回看几天。 */
export const HABIT_WINDOW_DAYS = 14;
/** 同一 App + 动作在同一小时段出现几个不同天，算一条习惯。 */
export const HABIT_MIN_DAYS = 3;

export interface DreamHabit {
  id: string;
  /** 习惯的来源：phone（手机活动账本）或 run（运行记录）。 */
  kind: "phone" | "run";
  app: string;
  action: string;
  /** 小时段（如 9 表示 09:00–10:00）。 */
  hourBucket: number;
  count: number;
  days: number;
  firstSeen: string;
  lastSeen: string;
}

export interface SuggestionCard {
  id: string;
  title: string;
  why: string;
  /** 建议的来源：habit:<习惯 id> 或 todo:<待办 id>。 */
  source: string;
  createdAt: string;
}

export type DreamTodoStatus = "pending" | "done" | "reminded";

export interface DreamTodo {
  id: string;
  text: string;
  dueAt: string;
  sourceApp: string | null;
  status: DreamTodoStatus;
  createdAt: string;
  remindedAt: string | null;
}

export const DREAM_HABITS_FILE = "dream-habits.json";
export const DREAM_SUGGESTIONS_FILE = "dream-suggestions.json";
export const DREAM_TODOS_FILE = "dream-todos.json";
/** 建议卡片最多留几张。 */
export const MAX_SUGGESTION_CARDS = 5;

function habitsPath(home: string): string {
  return join(resolveNyraHome(home), DREAM_HABITS_FILE);
}

function suggestionsPath(home: string): string {
  return join(resolveNyraHome(home), DREAM_SUGGESTIONS_FILE);
}

function todosPath(home: string): string {
  return join(resolveNyraHome(home), DREAM_TODOS_FILE);
}

function readJsonFile<T>(path: string, fallback: T): T {
  try {
    if (!existsSync(path)) return fallback;
    return JSON.parse(readFileSync(path, "utf-8")) as T;
  } catch {
    return fallback;
  }
}

function atomicWrite0600(path: string, data: string): void {
  // 耐久档 coalesced（第 37 批）：梦境习惯/建议/待办是可再生成的进度状态，断电最多丢一个窗口。
  atomicWriteFileSync(path, data, { durability: "coalesced" });
}

/** readJsonFile 的 async 等价（第 94 批）：不存在/损坏回 fallback，口径一致。 */
async function readJsonFileAsync<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFileAsync(path, "utf-8")) as T;
  } catch {
    return fallback;
  }
}

/** atomicWrite0600 的 async 等价（第 94 批）：同目录 tmp+rename、0600、
 * coalesced 合并刷盘，耐久档与同步版一致。 */
async function atomicWrite0600Async(path: string, data: string): Promise<void> {
  await mkdirAsync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${process.pid}-${randomBytes(4).toString("hex")}.tmp`);
  const fh = await openAsync(tmp, "wx", 0o600);
  try {
    await fh.writeFile(data, "utf-8");
  } finally {
    await fh.close();
  }
  try { await renameRetryAsync(tmp, path); } catch (err) { try { await rmAsync(tmp, { force: true }); } catch { /* ignore */ } throw err; }
  void scheduleCoalescedFsyncAsync(path);
}

function dreamHabitEventLines(type: string, fields: Record<string, unknown>): string[] {
  const lines = [`事件：${type}`, `时间：${new Date().toISOString()}`];
  for (const [k, v] of Object.entries(fields)) {
    if (v !== null && v !== undefined) lines.push(`${k}：${String(v).slice(0, 200)}`);
  }
  return lines;
}

function recordDreamHabitEvent(home: string, type: string, fields: Record<string, unknown>): void {
  try {
    new EvidenceStore(join(resolveNyraHome(home), "evidence"), "dream").save(
      "dream",
      `dream://${new Date().toISOString().slice(0, 10)}`,
      dreamHabitEventLines(type, fields).join("\n"),
    );
  } catch { /* 审计写盘失败不拦操作 */ }
}

/** recordDreamHabitEvent 的 async 等价（第 95 批）：证据走 saveAsync。 */
async function recordDreamHabitEventAsync(home: string, type: string, fields: Record<string, unknown>): Promise<void> {
  try {
    await (await EvidenceStore.createAsync(join(resolveNyraHome(home), "evidence"), "dream")).saveAsync(
      "dream",
      `dream://${new Date().toISOString().slice(0, 10)}`,
      dreamHabitEventLines(type, fields).join("\n"),
    );
  } catch { /* 审计写盘失败不拦操作 */ }
}

// ---------------------------------------------------------------- 习惯识别

interface HabitSignal {
  kind: "phone" | "run";
  app: string;
  action: string;
  at: number;
}

/** 手机活动行解码核（第 94 批抽出，sync/async 共用）。 */
function parsePhoneSignalLines(lines: string[], sinceMs: number): HabitSignal[] {
  const out: HabitSignal[] = [];
  for (const line of lines) {
    try {
      const e = JSON.parse(line) as { time?: string; action?: string; app?: string; result?: string };
      if (!e.time || !e.action || !e.app) continue;
      if (e.result && e.result !== "ok") continue;
      const at = new Date(e.time).getTime();
      if (Number.isNaN(at) || at < sinceMs) continue;
      out.push({ kind: "phone", app: e.app, action: e.action, at });
    } catch { continue; }
  }
  return out;
}

/** 从手机活动账本里取信号（只读 ok 的动作；被拒/失败的不算习惯）。 */
function phoneSignals(home: string, sinceMs: number): HabitSignal[] {
  // listPhoneActivity 默认只取最近 20 条；习惯要看 14 天，这里直接读文件。
  const path = join(resolveNyraHome(home), "phone-activity.jsonl");
  if (!existsSync(path)) return [];
  try {
    return parsePhoneSignalLines(readFileSync(path, "utf-8").split("\n").filter(Boolean), sinceMs);
  } catch {
    return [];
  }
}

async function phoneSignalsAsync(home: string, sinceMs: number): Promise<HabitSignal[]> {
  const path = join(resolveNyraHome(home), "phone-activity.jsonl");
  try {
    return parsePhoneSignalLines((await readFileAsync(path, "utf-8")).split("\n").filter(Boolean), sinceMs);
  } catch {
    return [];
  }
}

/** 运行事件行解码核（第 94 批抽出，sync/async 共用）。 */
function parseRunSignalLines(lines: string[], sinceMs: number): HabitSignal[] {
  const out: HabitSignal[] = [];
  for (const line of lines) {
    try {
      const e = JSON.parse(line) as { at?: string; type?: string; name?: string };
      if (e.type !== "tool_start" || !e.at || !e.name) continue;
      const at = new Date(e.at).getTime();
      if (Number.isNaN(at) || at < sinceMs) continue;
      out.push({ kind: "run", app: "agent", action: e.name, at });
    } catch { continue; }
  }
  return out;
}

/** 从运行记录里取信号（tool_start 事件：工具名 + 时间；App 记成 agent）。 */
function runSignals(home: string, sinceMs: number): HabitSignal[] {
  const out: HabitSignal[] = [];
  const runsDir = join(resolveNyraHome(home), "runs");
  if (!existsSync(runsDir)) return out;
  let dirs: string[] = [];
  try {
    dirs = readdirSync(runsDir).filter((d) => /^[0-9a-f-]{8,}$/.test(d));
  } catch {
    return out;
  }
  for (const dir of dirs) {
    const eventsPath = join(runsDir, dir, "events.jsonl");
    if (!existsSync(eventsPath)) continue;
    try {
      out.push(...parseRunSignalLines(readFileSync(eventsPath, "utf-8").split("\n").filter(Boolean), sinceMs));
    } catch {
      continue;
    }
  }
  return out;
}

async function runSignalsAsync(home: string, sinceMs: number): Promise<HabitSignal[]> {
  const out: HabitSignal[] = [];
  const runsDir = join(resolveNyraHome(home), "runs");
  let dirs: string[] = [];
  try {
    dirs = (await readdirAsync(runsDir)).filter((d) => /^[0-9a-f-]{8,}$/.test(d));
  } catch {
    return out;
  }
  for (const dir of dirs) {
    try {
      out.push(...parseRunSignalLines((await readFileAsync(join(runsDir, dir, "events.jsonl"), "utf-8")).split("\n").filter(Boolean), sinceMs));
    } catch {
      continue;
    }
  }
  return out;
}

/**
 * 习惯识别（确定性，不调模型）：同一来源 + 同一 App + 同一动作，在同一
 * 小时段里、在窗口内出现 ≥3 个不同天 → 一条习惯。同一小时段按本地
 * 小时算（如 09:00–10:00 都算 9 点档）。
 */
export function analyzeHabits(home: string, opts?: { days?: number; now?: number }): DreamHabit[] {
  const now = opts?.now ?? Date.now();
  const days = opts?.days ?? HABIT_WINDOW_DAYS;
  const sinceMs = now - days * 24 * 60 * 60 * 1000;
  return bucketHabits([...phoneSignals(home, sinceMs), ...runSignals(home, sinceMs)]);
}

/** analyzeHabits 的 async 等价（第 94 批）：信号账本走 promises、分桶核共用。 */
export async function analyzeHabitsAsync(home: string, opts?: { days?: number; now?: number }): Promise<DreamHabit[]> {
  const now = opts?.now ?? Date.now();
  const days = opts?.days ?? HABIT_WINDOW_DAYS;
  const sinceMs = now - days * 24 * 60 * 60 * 1000;
  return bucketHabits([...await phoneSignalsAsync(home, sinceMs), ...await runSignalsAsync(home, sinceMs)]);
}

/** 习惯分桶核（第 94 批抽出，sync/async 共用）。 */
function bucketHabits(signals: HabitSignal[]): DreamHabit[] {
  interface Bucket {
    kind: "phone" | "run";
    app: string;
    action: string;
    hourBucket: number;
    times: number[];
  }
  const buckets = new Map<string, Bucket>();
  for (const s of signals) {
    const hourBucket = new Date(s.at).getHours();
    const key = `${s.kind}|${s.app}|${s.action}|${hourBucket}`;
    const b = buckets.get(key) ?? { kind: s.kind, app: s.app, action: s.action, hourBucket, times: [] };
    b.times.push(s.at);
    buckets.set(key, b);
  }
  const habits: DreamHabit[] = [];
  for (const b of buckets.values()) {
    const daySet = new Set(b.times.map((t) => new Date(t).toISOString().slice(0, 10)));
    if (daySet.size < HABIT_MIN_DAYS) continue;
    const sorted = [...b.times].sort((a, b2) => a - b2);
    habits.push({
      id: randomUUID(),
      kind: b.kind,
      app: b.app,
      action: b.action,
      hourBucket: b.hourBucket,
      count: b.times.length,
      days: daySet.size,
      firstSeen: new Date(sorted[0]!).toISOString(),
      lastSeen: new Date(sorted[sorted.length - 1]!).toISOString(),
    });
  }
  habits.sort((a, b) => b.count - a.count || b.days - a.days);
  return habits;
}

export function readHabits(home: string): DreamHabit[] {
  return readJsonFile<DreamHabit[]>(habitsPath(home), []);
}

export async function readHabitsAsync(home: string): Promise<DreamHabit[]> {
  return readJsonFileAsync<DreamHabit[]>(habitsPath(home), []);
}

export function saveHabits(home: string, habits: DreamHabit[]): void {
  atomicWrite0600(habitsPath(home), JSON.stringify(habits, null, 2) + "\n");
}

export async function saveHabitsAsync(home: string, habits: DreamHabit[]): Promise<void> {
  await atomicWrite0600Async(habitsPath(home), JSON.stringify(habits, null, 2) + "\n");
}

// ---------------------------------------------------------------- 建议卡片

/**
 * 建议卡片（确定性规则，不调模型）：习惯出现 ≥5 次 → “要不要存成技能？”；
 * 待办今天到期 → “今天到期，别忘了”。最多 5 张，标题去重。
 * 卡片只建议、不执行——点不点、做不做，用户定。
 */
export function buildSuggestionCards(home: string, habits: DreamHabit[]): SuggestionCard[] {
  return buildSuggestionCardsFrom(habits, dueDreamTodos(home));
}

/** buildSuggestionCards 的 async 等价（第 94 批）：待办账本走 promises、拼卡核共用。 */
export async function buildSuggestionCardsAsync(home: string, habits: DreamHabit[]): Promise<SuggestionCard[]> {
  return buildSuggestionCardsFrom(habits, await dueDreamTodosAsync(home));
}

/** 建议卡片拼装核（第 94 批抽出，sync/async 共用）。 */
function buildSuggestionCardsFrom(habits: DreamHabit[], dueTodos: DreamTodo[]): SuggestionCard[] {
  const cards: SuggestionCard[] = [];
  const seen = new Set<string>();
  const push = (title: string, why: string, source: string): void => {
    if (seen.has(title) || cards.length >= MAX_SUGGESTION_CARDS) return;
    seen.add(title);
    cards.push({ id: randomUUID(), title, why, source, createdAt: new Date().toISOString() });
  };
  for (const h of habits) {
    if (h.count < 5) continue;
    const hh = String(h.hourBucket).padStart(2, "0");
    push(
      `${h.app} ${hh}:00 的${h.action}出现了 ${h.count} 次，要不要存成技能？`,
      `最近 ${HABIT_WINDOW_DAYS} 天里 ${h.days} 天都在这个点做同一件事，存成技能下次直接复用。`,
      `habit:${h.id}`,
    );
  }
  for (const t of dueTodos) {
    push(`待办今天到期：${t.text}`, `截止 ${new Date(t.dueAt).toISOString().slice(0, 16).replace("T", " ")}，来源 ${t.sourceApp ?? "手动记的"}。`, `todo:${t.id}`);
  }
  return cards;
}

export function listSuggestionCards(home: string): SuggestionCard[] {
  return readJsonFile<SuggestionCard[]>(suggestionsPath(home), []);
}

export async function listSuggestionCardsAsync(home: string): Promise<SuggestionCard[]> {
  return readJsonFileAsync<SuggestionCard[]>(suggestionsPath(home), []);
}

export function saveSuggestionCards(home: string, cards: SuggestionCard[]): void {
  atomicWrite0600(suggestionsPath(home), JSON.stringify(cards, null, 2) + "\n");
}

export async function saveSuggestionCardsAsync(home: string, cards: SuggestionCard[]): Promise<void> {
  await atomicWrite0600Async(suggestionsPath(home), JSON.stringify(cards, null, 2) + "\n");
}

// ---------------------------------------------------------------- 待办

export function listDreamTodos(home: string): DreamTodo[] {
  return readJsonFile<DreamTodo[]>(todosPath(home), []);
}

export async function listDreamTodosAsync(home: string): Promise<DreamTodo[]> {
  return readJsonFileAsync<DreamTodo[]>(todosPath(home), []);
}

function writeDreamTodos(home: string, todos: DreamTodo[]): void {
  atomicWrite0600(todosPath(home), JSON.stringify(todos, null, 2) + "\n");
}

async function writeDreamTodosAsync(home: string, todos: DreamTodo[]): Promise<void> {
  await atomicWrite0600Async(todosPath(home), JSON.stringify(todos, null, 2) + "\n");
}

/** 待办拼装核（第 97 批抽出，sync/async 共用）：空内容拒绝文案逐字一致。 */
function buildDreamTodo(input: { text: string; dueAt: number; sourceApp?: string | null }): DreamTodo {
  const text = input.text.trim();
  if (!text) throw new Error("待办内容不能为空");
  return {
    id: randomUUID(),
    text,
    dueAt: new Date(input.dueAt).toISOString(),
    sourceApp: input.sourceApp ?? null,
    status: "pending",
    createdAt: new Date().toISOString(),
    remindedAt: null,
  };
}

/** @deprecated 第 97 批登记：async 路径改用 addDreamTodoAsync；同步版保留兼容。 */
export function addDreamTodo(home: string, input: {
  text: string;
  dueAt: number;
  sourceApp?: string | null;
}): DreamTodo {
  const todo = buildDreamTodo(input);
  const todos = listDreamTodos(home);
  todos.push(todo);
  writeDreamTodos(home, todos);
  recordDreamHabitEvent(home, "dream_todo_added", {
    todo_id: todo.id.slice(0, 8),
    source_app: todo.sourceApp ?? "",
  });
  return todo;
}

/** @deprecated 第 97 批登记：async 路径改用 completeDreamTodoAsync；同步版保留兼容。 */
export function completeDreamTodo(home: string, id: string): DreamTodo | null {
  const todos = listDreamTodos(home);
  const t = todos.find((x) => x.id === id || x.id.startsWith(id));
  if (!t || t.status === "done") return null;
  t.status = "done";
  writeDreamTodos(home, todos);
  recordDreamHabitEvent(home, "dream_todo_done", { todo_id: t.id.slice(0, 8) });
  return t;
}

/**
 * addDreamTodo 的 async 等价（第 97 批）：拼装核/账本读写/证据事件
 * 口径与同步版逐字一致，IO 走已有 Async 面（list/write/record 事件）。
 * 同步版保留兼容。
 */
export async function addDreamTodoAsync(home: string, input: {
  text: string;
  dueAt: number;
  sourceApp?: string | null;
}): Promise<DreamTodo> {
  const todo = buildDreamTodo(input);
  const todos = await listDreamTodosAsync(home);
  todos.push(todo);
  await writeDreamTodosAsync(home, todos);
  await recordDreamHabitEventAsync(home, "dream_todo_added", {
    todo_id: todo.id.slice(0, 8),
    source_app: todo.sourceApp ?? "",
  });
  return todo;
}

/**
 * completeDreamTodo 的 async 等价（第 97 批）：id 前缀匹配/已办回
 * null/事件口径与同步版逐字一致。同步版保留兼容。
 */
export async function completeDreamTodoAsync(home: string, id: string): Promise<DreamTodo | null> {
  const todos = await listDreamTodosAsync(home);
  const t = todos.find((x) => x.id === id || x.id.startsWith(id));
  if (!t || t.status === "done") return null;
  t.status = "done";
  await writeDreamTodosAsync(home, todos);
  await recordDreamHabitEventAsync(home, "dream_todo_done", { todo_id: t.id.slice(0, 8) });
  return t;
}

/** 到期待办过滤核（第 94 批抽出，sync/async 共用）。 */
function filterDueTodos(todos: DreamTodo[], now: number): DreamTodo[] {
  return todos.filter(
    (t) => t.status === "pending" && new Date(t.dueAt).getTime() <= now,
  );
}

/** 到点了还没办、还没提醒过的待办。 */
export function dueDreamTodos(home: string, now = Date.now()): DreamTodo[] {
  return filterDueTodos(listDreamTodos(home), now);
}

export async function dueDreamTodosAsync(home: string, now = Date.now()): Promise<DreamTodo[]> {
  return filterDueTodos(await listDreamTodosAsync(home), now);
}

/** 提醒一次：标 reminded（下轮不再重复提醒），返回提醒的待办。 */
export function remindDueTodos(home: string, now = Date.now()): DreamTodo[] {
  const todos = listDreamTodos(home);
  const due = todos.filter((t) => t.status === "pending" && new Date(t.dueAt).getTime() <= now);
  if (due.length === 0) return [];
  for (const t of due) {
    t.status = "reminded";
    t.remindedAt = new Date(now).toISOString();
    recordDreamHabitEvent(home, "dream_todo_due", {
      todo_id: t.id.slice(0, 8),
      source_app: t.sourceApp ?? "",
    });
  }
  writeDreamTodos(home, todos);
  return due;
}

/** remindDueTodos 的 async 等价（第 94 批）：待办账本读写走 promises。 */
export async function remindDueTodosAsync(home: string, now = Date.now()): Promise<DreamTodo[]> {
  const todos = await listDreamTodosAsync(home);
  const due = filterDueTodos(todos, now);
  if (due.length === 0) return [];
  for (const t of due) {
    t.status = "reminded";
    t.remindedAt = new Date(now).toISOString();
    await recordDreamHabitEventAsync(home, "dream_todo_due", {
      todo_id: t.id.slice(0, 8),
      source_app: t.sourceApp ?? "",
    });
  }
  await writeDreamTodosAsync(home, todos);
  return due;
}
