// src/proactivity.ts — 主动提醒（nanoMuse 第 9 件：Proactivity 旋钮）。
//
// 三件确定性的事，不调模型：
//   1. 旋钮：Off / Low / Default / High 四档 + 静默时段（默认 22:00–08:00）。
//      默认克制：静默时段内不打扰（不发新消息、不写入收件箱，只记账本）；
//      无事的检查标 `[quiet]`、只留一行（与晨间简报的 quiet 口径一致）。
//   2. 预期回复追踪：对话里认“等 X 到 Y 点发 Z”（或 `nyra proactivity
//      expect` 显式记），到点在原对话问一句“来了吗？”——问句只记进
//      提醒账本与晨间简报的待决策，不跨设备推送（传输层没接通前不假装推了）。
//   3. 设备上线触发：hub 里一台设备刚上线（lastSeen 在最近 10 分钟内
//      且之前没派发过），按 `device.online` 触发器进任务队列；
//      同一设备 10 分钟内只派发一次（防上下线抖动刷屏）。
//
// 档位语义（越往上越爱说话，默认 Default）：
//   off     —— 不跑任何主动检查（只响应用户亲手点的命令）。
//   low     —— 只报到期的事（预期回复到了、待办到了），其余不报。
//   default —— 到期的事 + 设备上线触发（须触发器开着）。
//   high    —— 再加上建议卡片与习惯小结（“顺便告诉你”的那一类）。
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { renameRetryAsync } from "./leafLock.ts";
import {
  mkdir as mkdirAsync, open as openAsync, readFile as readFileAsync, rm as rmAsync,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { resolveNyraHome } from "./memory.ts";
import { EvidenceStore } from "./evidence.ts";
import { readHubDevices, readHubDevicesAsync } from "./hub.ts";
import { dispatchEvent, dispatchEventAsync, type IncomingEvent } from "./eventTriggers.ts";
import {
  dueDreamTodos, dueDreamTodosAsync, listSuggestionCards,
  listSuggestionCardsAsync, type DreamTodo,
} from "./dreamHabits.ts";
import { atomicWriteFileSync, scheduleCoalescedFsync, scheduleCoalescedFsyncAsync, type WriteDurability } from "./fsyncCoalesce.ts";
import { warnAuditWriteFailure } from "./auditWarn.ts";
import { appendLedgerLine, appendLedgerLineAsync } from "./resourceLimits.ts";
import { fileFingerprintAsync, fileFingerprintSync, renameCorruptIfUnchangedAsync, renameCorruptIfUnchangedSync } from "./corruptBackup.ts";

// ---------------------------------------------------------------- 旋钮与静默时段

export type ProactivityLevel = "off" | "low" | "default" | "high";
export const PROACTIVITY_LEVELS: ProactivityLevel[] = ["off", "low", "default", "high"];

export interface ProactivityConfig {
  level: ProactivityLevel;
  /** 静默时段开始 HH:MM（本地时间），默认 22:00。 */
  quietStart: string;
  /** 静默时段结束 HH:MM（本地时间），默认 08:00。 */
  quietEnd: string;
}

export const PROACTIVITY_CONFIG_NAME = "proactivity.json";
export const DEFAULT_PROACTIVITY_CONFIG: ProactivityConfig = {
  level: "default",
  quietStart: "22:00",
  quietEnd: "08:00",
};

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidHHMM(s: string): boolean {
  return HHMM_RE.test(s);
}

function configPath(home: string): string {
  return join(resolveNyraHome(home), PROACTIVITY_CONFIG_NAME);
}

function atomicWrite0600(path: string, data: string, durability: WriteDurability): void {
  // 耐久档位由调用处选（第 37 批）：配置 sync（低频用户配置）；预期回复/上线已见 coalesced（丢了至多重复提醒一次）。
  atomicWriteFileSync(path, data, { durability });
}

/** atomicWrite0600 的 async 等价（第 94 批）：同目录 tmp+rename、0600；
 * sync 档 tmp 先 fsync、coalesced 档 rename 后进合并窗口，口径同同步版。 */
async function atomicWrite0600Async(path: string, data: string, durability: WriteDurability): Promise<void> {
  await mkdirAsync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${process.pid}-${randomBytes(4).toString("hex")}.tmp`);
  const fh = await openAsync(tmp, "wx", 0o600);
  try {
    await fh.writeFile(data, "utf-8");
    if (durability === "sync") await fh.sync();
  } finally {
    await fh.close();
  }
  try { await renameRetryAsync(tmp, path); } catch (err) { try { await rmAsync(tmp, { force: true }); } catch { /* ignore */ } throw err; }
  if (durability === "coalesced") void scheduleCoalescedFsyncAsync(path);
}

/** 读配置：文件不存在回默认值；损坏先备份（同名 .bak-<时间戳>）再回默认值，不拦运行。 */
export function loadProactivityConfig(home: string): ProactivityConfig {
  const path = configPath(home);
  if (!existsSync(path)) return { ...DEFAULT_PROACTIVITY_CONFIG };
  const fp = fileFingerprintSync(path);
  try {
    return decodeProactivityConfig(JSON.parse(readFileSync(path, "utf-8")) as Partial<ProactivityConfig>);
  } catch {
    try { renameCorruptIfUnchangedSync(path, `${path}.bak-${Date.now()}`, fp); }
    catch { /* ignore */ }
    return { ...DEFAULT_PROACTIVITY_CONFIG };
  }
}

/** 主动提醒配置解码核（第 93 批抽出，sync/async 共用）：非法字段回默认值。 */
function decodeProactivityConfig(raw: Partial<ProactivityConfig>): ProactivityConfig {
  const level = PROACTIVITY_LEVELS.includes(raw.level as ProactivityLevel) ? (raw.level as ProactivityLevel) : DEFAULT_PROACTIVITY_CONFIG.level;
  const quietStart = typeof raw.quietStart === "string" && isValidHHMM(raw.quietStart) ? raw.quietStart : DEFAULT_PROACTIVITY_CONFIG.quietStart;
  const quietEnd = typeof raw.quietEnd === "string" && isValidHHMM(raw.quietEnd) ? raw.quietEnd : DEFAULT_PROACTIVITY_CONFIG.quietEnd;
  return { level, quietStart, quietEnd };
}

/** loadProactivityConfig 的 async 等价（第 93 批）：不存在/损坏回默认值、损坏先备份。 */
export async function loadProactivityConfigAsync(home: string): Promise<ProactivityConfig> {
  const path = configPath(home);
  const fp = await fileFingerprintAsync(path);
  try {
    return decodeProactivityConfig(JSON.parse(await readFileAsync(path, "utf-8")) as Partial<ProactivityConfig>);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { ...DEFAULT_PROACTIVITY_CONFIG };
    try { await renameCorruptIfUnchangedAsync(path, `${path}.bak-${Date.now()}`, fp); }
    catch { /* ignore */ }
    return { ...DEFAULT_PROACTIVITY_CONFIG };
  }
}

export function saveProactivityConfig(home: string, cfg: ProactivityConfig): void {
  atomicWrite0600(configPath(home), JSON.stringify(cfg, null, 2) + "\n", "sync");
}

export async function saveProactivityConfigAsync(home: string, cfg: ProactivityConfig): Promise<void> {
  await atomicWrite0600Async(configPath(home), JSON.stringify(cfg, null, 2) + "\n", "sync");
}

function hhmmToMinutes(s: string): number {
  const [h = NaN, m = NaN] = s.split(":").map(Number);
  return h * 60 + m;
}

/**
 * 现在是不是静默时段。开始晚于结束表示跨夜（如 22:00–08:00）：
 * 23:00 在时段内，12:00 不在。开始等于结束表示全天静默（用户亲手设的才有）。
 */
export function isQuietHours(cfg: ProactivityConfig, now = new Date()): boolean {
  const at = now.getHours() * 60 + now.getMinutes();
  const start = hhmmToMinutes(cfg.quietStart);
  const end = hhmmToMinutes(cfg.quietEnd);
  if (start === end) return true;
  if (start < end) return at >= start && at < end;
  return at >= start || at < end;
}

/** 档位允不允许报这一类：off 什么都不报；low 只报到期的事；default 加设备上线；high 再加建议。 */
export function levelAllows(level: ProactivityLevel, kind: "due" | "device" | "suggestion"): boolean {
  if (level === "off") return false;
  if (kind === "due") return true;
  if (kind === "device") return level === "default" || level === "high";
  return level === "high";
}

// ---------------------------------------------------------------- 预期回复追踪

export type ExpectedReplyStatus = "pending" | "arrived" | "asked" | "dropped";

export interface ExpectedReply {
  id: string;
  /** 等谁（如“供应商”“张三”）。 */
  who: string;
  /** 等什么（如“发报价”“回电话”）。 */
  what: string;
  /** 到点时间 ISO。 */
  dueAt: string;
  /** 记这条的会话（到点问回这个会话）；没有就是 null。 */
  conversationId: string | null;
  status: ExpectedReplyStatus;
  createdAt: string;
  askedAt: string | null;
}

export const EXPECTED_REPLIES_FILE = "expected-replies.json";

function expectedRepliesPath(home: string): string {
  return join(resolveNyraHome(home), EXPECTED_REPLIES_FILE);
}

function readJsonFile<T>(path: string, fallback: T): T {
  try {
    if (!existsSync(path)) return fallback;
    return JSON.parse(readFileSync(path, "utf-8")) as T;
  } catch {
    return fallback;
  }
}

/** readJsonFile 的 async 等价（第 94 批）：不存在/损坏回 fallback，口径一致。 */
async function readJsonFileAsync<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFileAsync(path, "utf-8")) as T;
  } catch {
    return fallback;
  }
}

export function listExpectedReplies(home: string): ExpectedReply[] {
  return readJsonFile<ExpectedReply[]>(expectedRepliesPath(home), []);
}

export async function listExpectedRepliesAsync(home: string): Promise<ExpectedReply[]> {
  return readJsonFileAsync<ExpectedReply[]>(expectedRepliesPath(home), []);
}

function writeExpectedReplies(home: string, items: ExpectedReply[]): void {
  atomicWrite0600(expectedRepliesPath(home), JSON.stringify(items, null, 2) + "\n", "coalesced");
}

async function writeExpectedRepliesAsync(home: string, items: ExpectedReply[]): Promise<void> {
  await atomicWrite0600Async(expectedRepliesPath(home), JSON.stringify(items, null, 2) + "\n", "coalesced");
}

/** 预期回复拼装核（第 97 批抽出，sync/async 共用）：空值拒绝文案逐字一致。 */
function buildExpectedReply(input: {
  who: string;
  what: string;
  dueAt: number;
  conversationId?: string | null;
}): ExpectedReply {
  const who = input.who.trim();
  const what = input.what.trim();
  if (!who) throw new Error("等谁不能为空");
  if (!what) throw new Error("等什么不能为空");
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    who,
    what,
    dueAt: new Date(input.dueAt).toISOString(),
    conversationId: input.conversationId ?? null,
    status: "pending",
    createdAt: now,
    askedAt: null,
  };
}

export function addExpectedReply(home: string, input: {
  who: string;
  what: string;
  dueAt: number;
  conversationId?: string | null;
}): ExpectedReply {
  const item = buildExpectedReply(input);
  const items = listExpectedReplies(home);
  items.push(item);
  writeExpectedReplies(home, items);
  recordProactivityEvent(home, "proactivity_expect_added", {
    expect_id: item.id.slice(0, 8),
    who: item.who,
    due_at: item.dueAt,
  });
  return item;
}

export function markExpectedArrived(home: string, id: string): ExpectedReply | null {
  const items = listExpectedReplies(home);
  const it = items.find((x) => x.id === id || x.id.startsWith(id));
  if (!it || it.status === "arrived") return null;
  it.status = "arrived";
  writeExpectedReplies(home, items);
  recordProactivityEvent(home, "proactivity_expect_arrived", { expect_id: it.id.slice(0, 8) });
  return it;
}

/** addExpectedReply 的 async 等价（第 97 批）：拼装核/账本/事件口径逐字一致，IO 走 Async 面；同步版保留兼容。 */
export async function addExpectedReplyAsync(home: string, input: {
  who: string;
  what: string;
  dueAt: number;
  conversationId?: string | null;
}): Promise<ExpectedReply> {
  const item = buildExpectedReply(input);
  const items = await listExpectedRepliesAsync(home);
  items.push(item);
  await writeExpectedRepliesAsync(home, items);
  await recordProactivityEventAsync(home, "proactivity_expect_added", {
    expect_id: item.id.slice(0, 8),
    who: item.who,
    due_at: item.dueAt,
  });
  return item;
}

/** markExpectedArrived 的 async 等价（第 97 批）：id 前缀匹配/已到回 null/事件口径逐字一致；同步版保留兼容。 */
export async function markExpectedArrivedAsync(home: string, id: string): Promise<ExpectedReply | null> {
  const items = await listExpectedRepliesAsync(home);
  const it = items.find((x) => x.id === id || x.id.startsWith(id));
  if (!it || it.status === "arrived") return null;
  it.status = "arrived";
  await writeExpectedRepliesAsync(home, items);
  await recordProactivityEventAsync(home, "proactivity_expect_arrived", { expect_id: it.id.slice(0, 8) });
  return it;
}

export function dropExpectedReply(home: string, id: string): ExpectedReply | null {
  const items = listExpectedReplies(home);
  const it = items.find((x) => x.id === id || x.id.startsWith(id));
  if (!it || it.status === "dropped") return null;
  it.status = "dropped";
  writeExpectedReplies(home, items);
  return it;
}

/** 到期预期回复过滤核（第 94 批抽出，sync/async 共用）。 */
function filterDueExpectedReplies(items: ExpectedReply[], now: number): ExpectedReply[] {
  return items.filter(
    (x) => x.status === "pending" && new Date(x.dueAt).getTime() <= now,
  );
}

/** 到点了还没来、还没问过的预期回复。 */
export function dueExpectedReplies(home: string, now = Date.now()): ExpectedReply[] {
  return filterDueExpectedReplies(listExpectedReplies(home), now);
}

export async function dueExpectedRepliesAsync(home: string, now = Date.now()): Promise<ExpectedReply[]> {
  return filterDueExpectedReplies(await listExpectedRepliesAsync(home), now);
}

/**
 * 到点时间的自然写法解析（只认这几种，认不出返回 null、调用方报错，不猜）：
 *   "今天 15:00" / "明天 09:30" / "周五 15:00"（下一个周五）/
 *   "2026-12-10 15:00" / "15:00"（今天这个点，过了就明天）。
 * 周几：周一=1 … 周日=0/7。
 */
export function parseExpectedDue(text: string, now = new Date()): number | null {
  const t = (text || "").trim();
  if (!t) return null;
  const hm = /(\d{1,2}):(\d{2})/.exec(t);
  if (!hm) return null;
  const hour = Number(hm[1]);
  const minute = Number(hm[2]);
  if (hour > 23 || minute > 59) return null;
  const at = (d: Date): number => {
    const c = new Date(d);
    c.setHours(hour, minute, 0, 0);
    return c.getTime();
  };
  const dateMatch = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (dateMatch) {
    const d = new Date(Number(dateMatch[1]), Number(dateMatch[2]) - 1, Number(dateMatch[3]));
    if (Number.isNaN(d.getTime())) return null;
    return at(d);
  }
  if (t.startsWith("明天")) {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    return at(d);
  }
  if (t.startsWith("今天")) return at(now);
  const weekMatch = /周([一二三四五六日天])/.exec(t);
  if (weekMatch) {
    const map: Record<string, number> = { "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "日": 0, "天": 0 };
    const target = map[weekMatch[1]!]!;
    const d = new Date(now);
    let delta = (target - d.getDay() + 7) % 7;
    const candidate = at(d);
    // 今天就是那天但点已过 → 下周。
    if (delta === 0 && candidate <= now.getTime()) delta = 7;
    d.setDate(d.getDate() + delta);
    return at(d);
  }
  // 只有 HH:MM：今天这个点，过了就明天。
  const today = at(now);
  if (today > now.getTime()) return today;
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  return at(d);
}

// ---------------------------------------------------------------- 提醒账本与审计

export const PROACTIVITY_CHECKS_FILE = "proactivity-checks.jsonl";

export interface ProactivityCheckRecord {
  at: string;
  level: ProactivityLevel;
  quiet: boolean;
  due: number;
  nudged: number;
  line: string;
}

function appendJsonl0600(path: string, value: unknown): void {
  try {
    appendLedgerLine(path, JSON.stringify(value)); // 第 56 批：分段轮转，只分段不删行（本函数唯一调用方是 proactivity-checks）
    scheduleCoalescedFsync(path);
  } catch (err) {
    // 第 45 批：删掉 append 失败时 writeFileSync 整本截断的
    // fallback——那会把全部历史检查记录删到只剩本条。检查账本
    // 写失败不拦检查本身，但丢账要可见（auditWarn）。
    warnAuditWriteFailure(PROACTIVITY_CHECKS_FILE, err);
  }
}

async function appendJsonl0600Async(path: string, value: unknown): Promise<void> {
  try {
    await appendLedgerLineAsync(path, JSON.stringify(value));
    void scheduleCoalescedFsyncAsync(path);
  } catch (err) {
    warnAuditWriteFailure(PROACTIVITY_CHECKS_FILE, err);
  }
}

/** 审计行组装核（第 96 批抽出，sync/async 共用）：字段截断口径一致。 */
function proactivityEventLines(type: string, fields: Record<string, unknown>): string[] {
  const lines = [`事件：${type}`, `时间：${new Date().toISOString()}`];
  for (const [k, v] of Object.entries(fields)) {
    if (v !== null && v !== undefined) lines.push(`${k}：${String(v).slice(0, 200)}`);
  }
  return lines;
}

/** 审计写盘（与 dream 的 recordDreamEvent 同款：写 evidence，不拦操作）。 */
export function recordProactivityEvent(home: string, type: string, fields: Record<string, unknown>): void {
  try {
    new EvidenceStore(join(resolveNyraHome(home), "evidence"), "proactivity").save(
      "proactivity",
      `proactivity://${new Date().toISOString().slice(0, 10)}`,
      proactivityEventLines(type, fields).join("\n"),
    );
  } catch { /* 审计写盘失败不拦操作 */ }
}

/** recordProactivityEvent 的 async 等价（第 96 批）：证据走 createAsync+saveAsync，失败不拦口径一致。 */
export async function recordProactivityEventAsync(home: string, type: string, fields: Record<string, unknown>): Promise<void> {
  try {
    await (await EvidenceStore.createAsync(join(resolveNyraHome(home), "evidence"), "proactivity")).saveAsync(
      "proactivity",
      `proactivity://${new Date().toISOString().slice(0, 10)}`,
      proactivityEventLines(type, fields).join("\n"),
    );
  } catch { /* 审计写盘失败不拦操作 */ }
}

// ---------------------------------------------------------------- 主动检查

export interface ProactivityCheckResult {
  level: ProactivityLevel;
  /** 静默时段内或无事：只记账本，不打扰。 */
  quiet: boolean;
  /** 旋钮关了：整轮跳过。 */
  skipped?: string;
  dueExpects: ExpectedReply[];
  dueTodos: DreamTodo[];
  /** 建议卡片（只 high 档才出）。 */
  suggestions: string[];
  /** 提醒句（到点问的那句，如“供应商的报价来了吗？”）。 */
  nudges: string[];
  /** 无事时的一行折叠（如 "[quiet] 没什么要提醒的"）。 */
  quietLine: string | null;
}

/**
 * 跑一次主动检查（确定性，不调模型）：
 *   off → 跳过；静默时段 → quiet（只记账本，不提醒）；
 *   否则收来到期的预期回复与待办（low 档只收这两类），high 档再加建议卡片；
 *   什么都没有 → `[quiet]` 一行。
 * 到期的预期回复问过一次就标 asked（askedAt），下轮不再重复问。
 */
export function runProactivityCheck(home: string, opts?: { now?: number; nowDate?: Date }): ProactivityCheckResult {
  const now = opts?.now ?? Date.now();
  const nowDate = opts?.nowDate ?? new Date(now);
  const cfg = loadProactivityConfig(home);
  const base: ProactivityCheckResult = {
    level: cfg.level, quiet: false, dueExpects: [], dueTodos: [], suggestions: [], nudges: [], quietLine: null,
  };
  if (cfg.level === "off") {
    return { ...base, skipped: "主动提醒已关（off）", quiet: true, quietLine: "[quiet] 主动提醒已关" };
  }
  if (isQuietHours(cfg, nowDate)) {
    appendCheckRecord(home, { ...base, quiet: true, quietLine: "[quiet] 静默时段，不打扰" });
    return { ...base, quiet: true, quietLine: "[quiet] 静默时段，不打扰" };
  }
  const dueExpects = dueExpectedReplies(home, now);
  const dueTodos = dueDreamTodos(home, now);
  const nudges: string[] = [];
  // 到期的预期回复：问一句，标 asked（下轮不再问）。
  const items = listExpectedReplies(home);
  let changed = false;
  for (const e of dueExpects) {
    nudges.push(`${e.who}的${e.what}来了吗？`);
    const it = items.find((x) => x.id === e.id);
    if (it) {
      it.status = "asked";
      it.askedAt = new Date(now).toISOString();
      changed = true;
      recordProactivityEvent(home, "proactivity_expect_asked", { expect_id: it.id.slice(0, 8), who: it.who });
    }
  }
  if (changed) writeExpectedReplies(home, items);
  for (const t of dueTodos) {
    nudges.push(`待办到了：${t.text}`);
  }
  // 建议卡片只 high 档出（“顺便告诉你”那一类，默认档不打扰）。
  let suggestions: string[] = [];
  if (levelAllows(cfg.level, "suggestion")) {
    suggestions = listSuggestionCards(home).map((c) => c.title);
  }
  const result: ProactivityCheckResult = {
    ...base, dueExpects, dueTodos, suggestions, nudges,
    quiet: nudges.length === 0 && suggestions.length === 0,
    quietLine: nudges.length === 0 && suggestions.length === 0 ? "[quiet] 没什么要提醒的" : null,
  };
  appendCheckRecord(home, result);
  recordProactivityEvent(home, "proactivity_check", {
    level: cfg.level,
    quiet: result.quiet,
    due: dueExpects.length + dueTodos.length,
    nudged: nudges.length,
  });
  return result;
}

/** 检查记录拼装核（第 94 批抽出，sync/async 共用）。 */
function buildCheckRecord(result: ProactivityCheckResult): ProactivityCheckRecord {
  return {
    at: new Date().toISOString(),
    level: result.level,
    quiet: result.quiet,
    due: result.dueExpects.length + result.dueTodos.length,
    nudged: result.nudges.length,
    line: result.quietLine ?? result.nudges.join("；"),
  };
}

function appendCheckRecord(home: string, result: ProactivityCheckResult): void {
  try {
    const dir = resolveNyraHome(home);
    mkdirSync(dir, { recursive: true });
    appendJsonl0600(join(dir, PROACTIVITY_CHECKS_FILE), buildCheckRecord(result));
  } catch (err) {
    /* 账本写失败不拦检查，但丢账要可见（第 45 批） */
    warnAuditWriteFailure(PROACTIVITY_CHECKS_FILE, err);
  }
}

async function appendCheckRecordAsync(home: string, result: ProactivityCheckResult): Promise<void> {
  try {
    const dir = resolveNyraHome(home);
    await mkdirAsync(dir, { recursive: true });
    await appendJsonl0600Async(join(dir, PROACTIVITY_CHECKS_FILE), buildCheckRecord(result));
  } catch (err) {
    warnAuditWriteFailure(PROACTIVITY_CHECKS_FILE, err);
  }
}

/**
 * runProactivityCheck 的 async 等价（第 94 批）：配置、预期回复、待办、
 * 建议卡片、检查账本全走 async 面；档位/静默/提醒句文案与同步版逐字
 * 一致。审计证据写盘第 96 批已切 recordProactivityEventAsync。同步版保留。
 */
export async function runProactivityCheckAsync(home: string, opts?: { now?: number; nowDate?: Date }): Promise<ProactivityCheckResult> {
  const now = opts?.now ?? Date.now();
  const nowDate = opts?.nowDate ?? new Date(now);
  const cfg = await loadProactivityConfigAsync(home);
  const base: ProactivityCheckResult = {
    level: cfg.level, quiet: false, dueExpects: [], dueTodos: [], suggestions: [], nudges: [], quietLine: null,
  };
  if (cfg.level === "off") {
    return { ...base, skipped: "主动提醒已关（off）", quiet: true, quietLine: "[quiet] 主动提醒已关" };
  }
  if (isQuietHours(cfg, nowDate)) {
    await appendCheckRecordAsync(home, { ...base, quiet: true, quietLine: "[quiet] 静默时段，不打扰" });
    return { ...base, quiet: true, quietLine: "[quiet] 静默时段，不打扰" };
  }
  const dueExpects = await dueExpectedRepliesAsync(home, now);
  const dueTodos = await dueDreamTodosAsync(home, now);
  const nudges: string[] = [];
  const items = await listExpectedRepliesAsync(home);
  let changed = false;
  for (const e of dueExpects) {
    nudges.push(`${e.who}的${e.what}来了吗？`);
    const it = items.find((x) => x.id === e.id);
    if (it) {
      it.status = "asked";
      it.askedAt = new Date(now).toISOString();
      changed = true;
      await recordProactivityEventAsync(home, "proactivity_expect_asked", { expect_id: it.id.slice(0, 8), who: it.who });
    }
  }
  if (changed) await writeExpectedRepliesAsync(home, items);
  for (const t of dueTodos) {
    nudges.push(`待办到了：${t.text}`);
  }
  let suggestions: string[] = [];
  if (levelAllows(cfg.level, "suggestion")) {
    suggestions = (await listSuggestionCardsAsync(home)).map((c) => c.title);
  }
  const result: ProactivityCheckResult = {
    ...base, dueExpects, dueTodos, suggestions, nudges,
    quiet: nudges.length === 0 && suggestions.length === 0,
    quietLine: nudges.length === 0 && suggestions.length === 0 ? "[quiet] 没什么要提醒的" : null,
  };
  await appendCheckRecordAsync(home, result);
  await recordProactivityEventAsync(home, "proactivity_check", {
    level: cfg.level,
    quiet: result.quiet,
    due: dueExpects.length + dueTodos.length,
    nudged: nudges.length,
  });
  return result;
}

/** 检查记录行解码核（第 94 批抽出，sync/async 共用）：坏行跳过。 */
function decodeProactivityChecks(text: string, limit: number): ProactivityCheckRecord[] {
  const out: ProactivityCheckRecord[] = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      out.push(JSON.parse(t) as ProactivityCheckRecord);
    } catch { continue; }
  }
  return out.slice(-Math.max(1, limit));
}

/** 最近 N 条检查记录（新在后），供晨间简报与 `nyra proactivity check` 回看。 */
export function listProactivityChecks(home: string, limit = 20): ProactivityCheckRecord[] {
  const path = join(resolveNyraHome(home), PROACTIVITY_CHECKS_FILE);
  if (!existsSync(path)) return [];
  try {
    return decodeProactivityChecks(readFileSync(path, "utf-8"), limit);
  } catch { return []; }
}

export async function listProactivityChecksAsync(home: string, limit = 20): Promise<ProactivityCheckRecord[]> {
  const path = join(resolveNyraHome(home), PROACTIVITY_CHECKS_FILE);
  try {
    return decodeProactivityChecks(await readFileAsync(path, "utf-8"), limit);
  } catch { return []; }
}

/** 还没问过的提醒句（晨间简报的待决策里捎带一句）。 */

// ---------------------------------------------------------------- 设备上线触发

export const DEVICE_ONLINE_SEEN_FILE = "device-online-seen.json";
/** 设备上线后多久内算“刚上线”（超过这个窗口就不再补派发）。 */
export const DEVICE_ONLINE_WINDOW_MS = 10 * 60 * 1000;

function deviceOnlineSeenPath(home: string): string {
  return join(resolveNyraHome(home), DEVICE_ONLINE_SEEN_FILE);
}

function readDeviceOnlineSeen(home: string): Record<string, string> {
  return readJsonFile<Record<string, string>>(deviceOnlineSeenPath(home), {});
}

function writeDeviceOnlineSeen(home: string, seen: Record<string, string>): void {
  atomicWrite0600(deviceOnlineSeenPath(home), JSON.stringify(seen, null, 2) + "\n", "coalesced");
}

async function readDeviceOnlineSeenAsync(home: string): Promise<Record<string, string>> {
  return readJsonFileAsync<Record<string, string>>(deviceOnlineSeenPath(home), {});
}

async function writeDeviceOnlineSeenAsync(home: string, seen: Record<string, string>): Promise<void> {
  await atomicWrite0600Async(deviceOnlineSeenPath(home), JSON.stringify(seen, null, 2) + "\n", "coalesced");
}

/** 设备上线事件拼装核（第 94 批抽出，sync/async 共用）。 */
function buildDeviceOnlineEvent(
  d: { id: string; name: string; kind: string },
  lastSeenMs: number,
  now: number,
): IncomingEvent {
  const minuteBucket = new Date(lastSeenMs).toISOString().slice(0, 16);
  return {
    source: "device",
    eventType: "device.online",
    eventId: `device-online:${d.id}:${minuteBucket}`,
    receivedAt: new Date(now).toISOString(),
    actor: d.name,
    summary: `设备上线：${d.name}（${d.kind}）`,
    payload: { device_id: d.id, device_name: d.name, kind: d.kind },
    auth: "none",
  };
}

/**
 * 查刚上线的设备并按触发器派发：hub 里 online 且 lastSeen 在最近 10 分钟内、
 * 且上次派发时没见过这个 lastSeen 的设备。每台设备一个 lastSeen 只派发一次
 * （防上下线抖动刷屏）。没配 `device.online` 触发器时静默返回（不报错）。
 */
export function checkDeviceOnlineTriggers(home: string, opts?: { now?: number }): {
  checked: number;
  dispatched: { deviceId: string; triggerId: string; runId: string }[];
  skipped: number;
} {
  const now = opts?.now ?? Date.now();
  const seen = readDeviceOnlineSeen(home);
  const devices = readHubDevices(home).filter((d) => d.online && d.lastSeen);
  const out: { deviceId: string; triggerId: string; runId: string }[] = [];
  let skipped = 0;
  for (const d of devices) {
    const lastSeenMs = new Date(d.lastSeen as string).getTime();
    if (Number.isNaN(lastSeenMs) || now - lastSeenMs > DEVICE_ONLINE_WINDOW_MS) {
      skipped += 1;
      continue;
    }
    if (seen[d.id] === d.lastSeen) {
      skipped += 1;
      continue;
    }
    const result = dispatchEvent(buildDeviceOnlineEvent(d, lastSeenMs, now), { home });
    for (const item of result.dispatched) {
      // dispatched 里 runId 一定有（dispatchEvent 里 addTask 后才记 dispatched），
      // 类型上是可选的，这里守一下。
      if (!item.runId) continue;
      out.push({ deviceId: d.id, triggerId: item.triggerId, runId: item.runId });
      recordProactivityEvent(home, "device_online_triggered", {
        device_id: d.id.slice(0, 8),
        trigger_id: item.triggerId.slice(0, 8),
        run_id: item.runId.slice(0, 8),
      });
    }
    if (result.dispatched.length > 0 || result.skipped.length > 0) {
      seen[d.id] = d.lastSeen as string;
    } else {
      // 没配触发器：也记下来（下次 lastSeen 变了再看），但不算派发。
      seen[d.id] = d.lastSeen as string;
    }
  }
  writeDeviceOnlineSeen(home, seen);
  return { checked: devices.length, dispatched: out, skipped };
}

/**
 * checkDeviceOnlineTriggers 的 async 等价（第 94 批）：已见账本、hub
 * 设备注册表、派发（dispatchEventAsync）全走 async 面；窗口/去重口径
 * 与同步版逐字一致。同步版保留兼容。
 */
export async function checkDeviceOnlineTriggersAsync(home: string, opts?: { now?: number }): Promise<{
  checked: number;
  dispatched: { deviceId: string; triggerId: string; runId: string }[];
  skipped: number;
}> {
  const now = opts?.now ?? Date.now();
  const seen = await readDeviceOnlineSeenAsync(home);
  const devices = (await readHubDevicesAsync(home)).filter((d) => d.online && d.lastSeen);
  const out: { deviceId: string; triggerId: string; runId: string }[] = [];
  let skipped = 0;
  for (const d of devices) {
    const lastSeenMs = new Date(d.lastSeen as string).getTime();
    if (Number.isNaN(lastSeenMs) || now - lastSeenMs > DEVICE_ONLINE_WINDOW_MS) {
      skipped += 1;
      continue;
    }
    if (seen[d.id] === d.lastSeen) {
      skipped += 1;
      continue;
    }
    const result = await dispatchEventAsync(buildDeviceOnlineEvent(d, lastSeenMs, now), { home });
    for (const item of result.dispatched) {
      if (!item.runId) continue;
      out.push({ deviceId: d.id, triggerId: item.triggerId, runId: item.runId });
      await recordProactivityEventAsync(home, "device_online_triggered", {
        device_id: d.id.slice(0, 8),
        trigger_id: item.triggerId.slice(0, 8),
        run_id: item.runId.slice(0, 8),
      });
    }
    seen[d.id] = d.lastSeen as string;
  }
  await writeDeviceOnlineSeenAsync(home, seen);
  return { checked: devices.length, dispatched: out, skipped };
}
