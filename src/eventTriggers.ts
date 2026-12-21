// src/eventTriggers.ts — 事件触发任务（缺口 7）：webhook 与应用事件源
// （Gmail/日历轮询）进同一任务队列。权限同定时任务：只允许 readonly/
// auto，full 校验层拒绝；触发只是入队，写操作照常挂起等审批；事件
// 内容不可信，进提示词前 wrapUntrusted。每次触发记 event_triggered
// 审计事件；同一事件重复投递只派发一次（投递账本去重）。第 128 批：
// generic HMAC、载荷上限、形状校验；重放账本/投递回查在 webhookLoop。
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { renameRetrySync, renameRetryAsync } from "./leafLock.ts";
import { copyCorruptIfUnchangedAsync, copyCorruptIfUnchangedSync, fileFingerprintAsync, fileFingerprintSync } from "./corruptBackup.ts";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeSync,
} from "node:fs";
import {
  mkdir as mkdirAsync, open as openAsync,
  readFile as readFileAsync, rm as rmAsync,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { addTask, addTaskAsync, TASKS_DIR, nyraHome } from "./tasks.ts";
import { RunStore } from "./runs.ts";
import { wrapUntrusted } from "./untrusted.ts";
import { getCredential } from "./vault.ts";
import { loadCalendarEventsAsync } from "./calendarEvents.ts";
import { withFileLock, withFileLockAsync } from "./fileLock.ts";

export class EventTriggerError extends Error {
  constructor(message: string) { super(message); this.name = "EventTriggerError"; }
}

export class WebhookError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "WebhookError";
    this.status = status;
  }
}

export type EventSource = "webhook" | "gmail" | "device" | "calendar";
export type WebhookSource = "generic" | "github" | "slack";
export const WEBHOOK_SOURCES: readonly string[] = ["generic", "github", "slack"];

export const EVENT_TRIGGERS_FILE = "event-triggers.json";
export const EVENT_DELIVERIES_FILE = "event-deliveries.json";
/** webhook 请求体上限（字节）：网关超限回 413，不进验签/派发。 */
export const WEBHOOK_MAX_BODY_BYTES = 256 * 1024;
/** 带时间戳签名（generic/slack）的重放窗口（秒）。 */
export const WEBHOOK_REPLAY_WINDOW_SECONDS = 300;
export const GMAIL_POLL_STATE_FILE = join("event-sources", "gmail.json");
export const MAX_TASK_CHARS = 8000;
/** 单个事件最多命中几个触发器：防一个事件扇出成一堆任务。 */
export const MAX_DISPATCHES_PER_EVENT = 10;
/** 每分钟最多派发几次：防 webhook 洪水把 token 烧光（进程内计数）。 */
export const MAX_DISPATCHES_PER_MINUTE = 20;
/** Gmail 轮询间隔（秒）：守护进程每轮都问，但不到间隔直接跳过。 */
export const GMAIL_POLL_INTERVAL_SECONDS = 300;
const MAX_PAYLOAD_CHARS = 4000;
const MAX_SUMMARY_CHARS = 200;
const DELIVERY_KEEP = 1000;
const GMAIL_SEEN_KEEP = 500;

export interface IncomingEvent {
  source: EventSource;
  eventType: string;
  eventId: string;
  receivedAt: string;
  actor?: string | null;
  summary?: string;
  payload: Record<string, unknown>;
  /** 鉴权方式：gateway-token / hmac-github / hmac-slack / gmail-oauth / none。 */
  auth?: string;
}

export interface TriggerMatch {
  from_contains?: string;
  subject_contains?: string;
  text_contains?: string;
}

export interface EventTrigger {
  id: string;
  name: string;
  source: EventSource;
  event: string;
  match?: TriggerMatch;
  task: string;
  mode: "readonly" | "auto";
  enabled: boolean;
  /** 建议触发器（G-P1-37 自动化 bundle 自带）：装好但默认关闭，机主看过再开。 */
  suggested?: boolean;
  /** 会前提醒提前量（分钟）：只对 calendar 来源有效，默认 15。 */
  lead_minutes?: number;
  workdir?: string | null;
  max_turns: number;
}

export interface EventTriggerData { triggers: EventTrigger[]; }

export function eventTriggersPath(home?: string): string {
  return join(nyraHome(home), EVENT_TRIGGERS_FILE);
}

export function eventDeliveriesPath(home?: string): string {
  return join(nyraHome(home), EVENT_DELIVERIES_FILE);
}

export function gmailPollStatePath(home?: string): string {
  return join(nyraHome(home), GMAIL_POLL_STATE_FILE);
}

const EVENT_RE = /^[A-Za-z0-9._-]+$/;

export function validateEventTrigger(trigger: Record<string, unknown>): EventTrigger {
  if (typeof trigger["name"] !== "string" || !trigger["name"].trim() || trigger["name"].trim().length > 100) {
    throw new EventTriggerError("触发器名不能为空且不超过 100 字符");
  }
  if (trigger["source"] !== "webhook" && trigger["source"] !== "gmail" && trigger["source"] !== "device" && trigger["source"] !== "calendar") {
    throw new EventTriggerError("触发器来源只允许 webhook、gmail、device 或 calendar");
  }
  if (typeof trigger["event"] !== "string" || !trigger["event"].trim() || trigger["event"].trim().length > 100 || !EVENT_RE.test(trigger["event"].trim())) {
    throw new EventTriggerError("事件名不能为空且不超过 100 字符（只允许字母、数字、点、下划线、连字符）");
  }
  // 日历来源只发出 calendar.meeting_soon：别的事件名永远不会命中，是死触发器，建的时候就拦住。
  if (trigger["source"] === "calendar" && trigger["event"].trim() !== "calendar.meeting_soon") {
    throw new EventTriggerError("日历触发器的事件只能是 calendar.meeting_soon（轮询只会发出这一种事件）");
  }
  // 会前提醒提前量：只对 calendar 来源有效；1–1440 分钟（1 分钟到 1 天）。
  const leadMinutes = trigger["lead_minutes"] as number | undefined;
  if (leadMinutes !== undefined) {
    if (typeof leadMinutes !== "number" || !Number.isInteger(leadMinutes) || leadMinutes < 1 || leadMinutes > 1440) {
      throw new EventTriggerError("--lead-minutes 必须是 1–1440 的整数（分钟）");
    }
  }
  if (typeof trigger["task"] !== "string" || !trigger["task"].trim() || trigger["task"].length > MAX_TASK_CHARS) {
    throw new EventTriggerError("触发任务内容不能为空且不超过 8000 字符");
  }
  const match = (trigger["match"] ?? undefined) as Record<string, unknown> | undefined;
  if (match !== undefined && (typeof match !== "object" || match === null || Array.isArray(match))) {
    throw new EventTriggerError("匹配条件无效");
  }
  const cleanedMatch: TriggerMatch = {};
  if (match) {
    for (const key of ["from_contains", "subject_contains", "text_contains"] as const) {
      const v = match[key];
      if (v !== undefined && v !== null) {
        if (typeof v !== "string" || !v.trim() || v.length > 200) throw new EventTriggerError(`匹配条件 ${key} 不能为空且不超过 200 字符`);
        cleanedMatch[key] = v;
      }
    }
  }
  const mode = (trigger["mode"] as string) ?? "auto";
  if (mode !== "readonly" && mode !== "auto") throw new EventTriggerError("事件触发任务只允许 readonly 或 auto（full 拒绝，与定时任务同规则）");
  if (trigger["workdir"] !== null && trigger["workdir"] !== undefined && typeof trigger["workdir"] !== "string") {
    throw new EventTriggerError("工作目录无效");
  }
  const maxTurns = (trigger["max_turns"] as number) ?? 20;
  if (typeof maxTurns !== "number" || !Number.isInteger(maxTurns) || maxTurns < 1) {
    throw new EventTriggerError("--max-turns 必须为正整数");
  }
  const id = typeof trigger["id"] === "string" && /^[0-9a-f]{16}$/.test(trigger["id"])
    ? trigger["id"]
    : randomBytes(8).toString("hex");
  return {
    id,
    name: trigger["name"].trim(),
    source: trigger["source"] as EventSource,
    event: trigger["event"].trim(),
    ...(Object.keys(cleanedMatch).length ? { match: cleanedMatch } : {}),
    task: trigger["task"],
    mode: mode as "readonly" | "auto",
    enabled: trigger["enabled"] !== false,
    ...(trigger["suggested"] === true ? { suggested: true as const } : {}),
    ...(trigger["source"] === "calendar" && leadMinutes !== undefined ? { lead_minutes: leadMinutes } : {}),
    workdir: (trigger["workdir"] as string | null) ?? null,
    max_turns: maxTurns,
  };
}

function backupCorrupt(path: string, fp: string): void {
  try {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    copyCorruptIfUnchangedSync(path, `${path}.corrupt-${stamp}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp);
  } catch { /* ignore */ }
}

function atomicWriteJson(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${process.pid}-${randomBytes(4).toString("hex")}`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(data, null, 2), null, "utf-8");
    fsyncSync(fd);
  } finally { closeSync(fd); }
  try { renameRetrySync(tmp, path); } catch (err) { try { rmSync(tmp, { force: true }); } catch { /* ignore */ } throw err; }
}

export function loadEventTriggers(path?: string): EventTriggerData {
  const p = path ?? eventTriggersPath();
  if (!existsSync(p)) return { triggers: [] };
  let raw: unknown;
  const fp = fileFingerprintSync(p); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(readFileSync(p, "utf-8"));
  } catch {
    backupCorrupt(p, fp);
    throw new EventTriggerError("事件触发器文件损坏，已备份，请检查后重新添加");
  }
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as Record<string, unknown>)["triggers"])) {
    backupCorrupt(p, fp);
    throw new EventTriggerError("事件触发器文件格式无效，已备份");
  }
  return decodeEventTriggers(raw as EventTriggerData);
}

/** 触发器账本解码核（第 93 批抽出，sync/async 共用）：逐条校验、无效跳过、
 * 基线快照登记口径一致。 */
function decodeEventTriggers(raw: EventTriggerData): EventTriggerData {
  const triggers: EventTrigger[] = [];
  const names = new Set<string>();
  for (const item of (raw as EventTriggerData).triggers) {
    try {
      const trigger = validateEventTrigger(item as unknown as Record<string, unknown>);
      if (names.has(trigger.name)) throw new EventTriggerError(`已存在同名触发器：${trigger.name}`);
      triggers.push(trigger);
      names.add(trigger.name);
    } catch (err: unknown) {
      process.stderr.write(`跳过无效事件触发器：${err instanceof Error ? err.message : String(err)}\n`);
      continue;
    }
  }
  const data = { triggers };
  // 第 45 批：记下这份快照的基线，save 时做三方合并（见下）。
  triggerBaselines.set(data, JSON.stringify(triggers));
  return data;
}

/** loadEventTriggers 返回对象 → 加载时刻的 triggers 快照（JSON）。 */
const triggerBaselines = new WeakMap<EventTriggerData, string>();

/** 保存触发器表（第 45 批）：锁内按基线三方合并，删/改/增才生效、
 * 没碰过的保留现表（并发停用不复活）；同触发器两边都改本次胜。 */
export function saveEventTriggers(data: EventTriggerData, path?: string): string {
  const p = path ?? eventTriggersPath();
  return withFileLock(dirname(p), "event-triggers", () => {
    const baselineJson = triggerBaselines.get(data);
    if (baselineJson === undefined) {
      atomicWriteJson(p, data);
      return p;
    }
    const out = mergeEventTriggers(data, baselineJson, loadEventTriggers(p).triggers);
    atomicWriteJson(p, out);
    // 基线推进到落盘结果，同一 data 对象再次 save 不重复套用旧改动。
    triggerBaselines.set(data, JSON.stringify(out.triggers));
    data.triggers = out.triggers;
    return p;
  }, { label: "事件触发器账本" });
}

/** 触发器三方合并核（第 93 批抽出，sync/async 共用）：删/改/增口径不变。 */
function mergeEventTriggers(data: EventTriggerData, baselineJson: string, current: EventTrigger[]): EventTriggerData {
  const baseline = JSON.parse(baselineJson) as EventTrigger[];
  const byName = (list: EventTrigger[]) => new Map(list.map((t) => [t.name, t]));
  const baseByName = byName(baseline);
  const nextByName = byName(data.triggers);
  const merged = new Map(current.map((t) => [t.name, t]));
  for (const [name, base] of baseByName) {
    const next = nextByName.get(name);
    if (!next) merged.delete(name); // 本次删掉的
    else if (JSON.stringify(next) !== JSON.stringify(base)) merged.set(name, next); // 本次改过的
    // 没碰过的：保留现表版本（并发停用不复活）
  }
  for (const [name, next] of nextByName) {
    if (!baseByName.has(name)) merged.set(name, next); // 本次新增的
  }
  return { triggers: [...merged.values()] };
}

async function backupCorruptAsync(path: string, fp: string): Promise<void> {
  try {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    await copyCorruptIfUnchangedAsync(path, `${path}.corrupt-${stamp}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp);
  } catch { /* ignore */ }
}

async function atomicWriteJsonAsync(path: string, data: unknown): Promise<void> {
  await mkdirAsync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${process.pid}-${randomBytes(4).toString("hex")}`);
  const fh = await openAsync(tmp, "w", 0o600);
  try {
    await fh.writeFile(JSON.stringify(data, null, 2), "utf-8");
    await fh.sync();
  } finally { await fh.close(); }
  try { await renameRetryAsync(tmp, path); } catch (err) { try { await rmAsync(tmp, { force: true }); } catch { /* ignore */ } throw err; }
}

/** loadEventTriggers 的 async 等价（第 93 批）：损坏先备份再抛、解码核共用。 */
export async function loadEventTriggersAsync(path?: string): Promise<EventTriggerData> {
  const p = path ?? eventTriggersPath();
  let raw: unknown;
  const fp = await fileFingerprintAsync(p); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(await readFileAsync(p, "utf-8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { triggers: [] };
    await backupCorruptAsync(p, fp);
    throw new EventTriggerError("事件触发器文件损坏，已备份，请检查后重新添加");
  }
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as Record<string, unknown>)["triggers"])) {
    await backupCorruptAsync(p, fp);
    throw new EventTriggerError("事件触发器文件格式无效，已备份");
  }
  return decodeEventTriggers(raw as EventTriggerData);
}

/** saveEventTriggers 的 async 等价（第 93 批）：同一把锁（fileLock Async
 * 双生）、三方合并核共用、基线推进口径一致。 */
export async function saveEventTriggersAsync(data: EventTriggerData, path?: string): Promise<string> {
  const p = path ?? eventTriggersPath();
  return withFileLockAsync(dirname(p), "event-triggers", async () => {
    const baselineJson = triggerBaselines.get(data);
    if (baselineJson === undefined) {
      await atomicWriteJsonAsync(p, data);
      return p;
    }
    const out = mergeEventTriggers(data, baselineJson, (await loadEventTriggersAsync(p)).triggers);
    await atomicWriteJsonAsync(p, out);
    triggerBaselines.set(data, JSON.stringify(out.triggers));
    data.triggers = out.triggers;
    return p;
  }, { label: "事件触发器账本" });
}

export function listEventTriggers(home?: string): EventTrigger[] {
  return [...loadEventTriggers(eventTriggersPath(home)).triggers];
}

/** 供网关 GET /api/event-triggers 消费：不含任务提示词（提示词只在终端看）。 */
export function listEventTriggersPublic(home?: string): Array<Pick<EventTrigger, "id" | "name" | "source" | "event" | "mode" | "enabled" | "suggested" | "lead_minutes">> {
  return listEventTriggers(home).map((t) => ({
    id: t.id, name: t.name, source: t.source, event: t.event, mode: t.mode, enabled: t.enabled,
    ...(t.suggested === true ? { suggested: true as const } : {}),
    ...(t.lead_minutes !== undefined ? { lead_minutes: t.lead_minutes } : {}),
  }));
}

export function addEventTrigger(data: EventTriggerData, trigger: Record<string, unknown>): EventTrigger {
  const cleaned = validateEventTrigger(trigger);
  if (data.triggers.some((t) => t.name === cleaned.name)) throw new EventTriggerError(`已存在同名触发器：${cleaned.name}`);
  data.triggers.push(cleaned);
  return cleaned;
}

export function removeEventTrigger(data: EventTriggerData, name: string): boolean {
  const idx = data.triggers.findIndex((t) => t.name === name);
  if (idx < 0) return false;
  data.triggers.splice(idx, 1);
  return true;
}

export function setEventTriggerEnabled(data: EventTriggerData, name: string, enabled: boolean): boolean {
  const t = data.triggers.find((x) => x.name === name);
  if (!t) return false;
  t.enabled = enabled;
  return true;
}

// ---- 匹配与提示词 ----

/** 触发器是否命中事件：来源 + 事件名必须相等；匹配条件全部满足才算命中（不区分大小写）。 */
export function matchEventTrigger(trigger: EventTrigger, event: IncomingEvent): boolean {
  if (trigger.enabled === false) return false;
  if (trigger.source !== event.source) return false;
  if (trigger.event !== event.eventType) return false;
  const m = trigger.match;
  if (!m) return true;
  const actor = (event.actor ?? "").toLowerCase();
  const summary = (event.summary ?? "").toLowerCase();
  const text = `${event.summary ?? ""}\n${JSON.stringify(event.payload)}`.toLowerCase();
  if (m.from_contains && !actor.includes(m.from_contains.toLowerCase())) return false;
  if (m.subject_contains && !summary.includes(m.subject_contains.toLowerCase())) return false;
  if (m.text_contains && !text.includes(m.text_contains.toLowerCase())) return false;
  return true;
}

/** 单行转义：剥换行与方括号，值只能待在模板给它的那一行里。 */
function escapeEventField(value: string): string {
  return value.replace(/[\[\]\r\n]/g, " ").trim();
}

/** 事件填进任务模板：占位符 {{event.type/source/id/actor/summary/
 * payload}}；外部字段进 wrapUntrusted 围栏，单趟替换不二次展开。 */
export function buildTriggerPrompt(trigger: EventTrigger, event: IncomingEvent): string {
  const payloadText = JSON.stringify(event.payload, null, 2).slice(0, MAX_PAYLOAD_CHARS);
  const subs: Record<string, string> = {
    type: escapeEventField(event.eventType),
    source: escapeEventField(event.source),
    id: wrapUntrusted(event.eventId.slice(0, 200), `event:${event.source}`),
    actor: wrapUntrusted((event.actor ?? "").slice(0, 200), `event:${event.source}`),
    summary: wrapUntrusted((event.summary ?? "").slice(0, MAX_SUMMARY_CHARS), `event:${event.source}`),
    payload: wrapUntrusted(payloadText, `event:${event.source}`),
  };
  return trigger.task.replace(/\{\{event\.(type|source|id|actor|summary|payload)\}\}/g,
    (_m, key: string) => subs[key] ?? "");
}

// ---- 派发：匹配 → 入队 → 记事件（可审计） ----

export interface DispatchEntry {
  triggerId: string;
  triggerName: string;
  runId?: string;
  reason?: string;
}

export interface DispatchResult {
  dispatched: DispatchEntry[];
  skipped: DispatchEntry[];
}

/** 进程内速率计数：每分钟最多派发 MAX_DISPATCHES_PER_MINUTE 次。 */
const dispatchTimestamps: number[] = [];

export function resetEventDispatchRateLimit(): void {
  dispatchTimestamps.length = 0;
}

function checkDispatchRateLimit(now: number): boolean {
  while (dispatchTimestamps.length && now - dispatchTimestamps[0]! > 60_000) dispatchTimestamps.shift();
  return dispatchTimestamps.length < MAX_DISPATCHES_PER_MINUTE;
}

interface DeliveryRecord {
  source: string;
  eventId: string;
  triggerId: string;
  runId: string;
  at: string;
}

/** 投递记录解码核（第 94 批抽出，sync/async 共用）。 */
function decodeDeliveries(raw: { deliveries?: unknown }): DeliveryRecord[] {
  if (!raw || !Array.isArray(raw.deliveries)) return [];
  return (raw.deliveries as DeliveryRecord[]).filter(
    (d) => d && typeof d.source === "string" && typeof d.eventId === "string"
      && typeof d.triggerId === "string" && typeof d.runId === "string",
  );
}

function loadDeliveries(home: string): DeliveryRecord[] {
  const p = eventDeliveriesPath(home);
  if (!existsSync(p)) return [];
  const fp = fileFingerprintSync(p); // 111：诊断读前指纹，备份复检防误标好版
  try {
    return decodeDeliveries(JSON.parse(readFileSync(p, "utf-8")) as { deliveries?: unknown });
  } catch {
    // 投递记录只是幂等账本，不是安全控制：损坏就备份后从空开始，不拦派发。
    backupCorrupt(p, fp);
    return [];
  }
}

export async function loadDeliveriesAsync(home: string): Promise<DeliveryRecord[]> {
  const p = eventDeliveriesPath(home);
  const fp = await fileFingerprintAsync(p); // 111：诊断读前指纹，备份复检防误标好版
  try {
    return decodeDeliveries(JSON.parse(await readFileAsync(p, "utf-8")) as { deliveries?: unknown });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    await backupCorruptAsync(p, fp);
    return [];
  }
}

function saveDeliveries(home: string, deliveries: DeliveryRecord[]): void {
  atomicWriteJson(eventDeliveriesPath(home), { deliveries: deliveries.slice(-DELIVERY_KEEP) });
}

async function saveDeliveriesAsync(home: string, deliveries: DeliveryRecord[]): Promise<void> {
  await atomicWriteJsonAsync(eventDeliveriesPath(home), { deliveries: deliveries.slice(-DELIVERY_KEEP) });
}

/** 事件 id 进证据链时过长会被 redact 抹掉（32 字以上的类 token 字符串）：长 id 只记指纹，完整 id 在投递记录里。 */
export function shortEventId(eventId: string): string {
  if (eventId.length <= 24) return eventId;
  return `sha256:${createHash("sha256").update(eventId).digest("hex").slice(0, 16)}`;
}

/** 派发事件：命中触发器→入队（readonly/auto）→记 event_triggered；
 * 重复投递只派发一次（duplicate 回原 run_id）。全程同一把锁。 */
export function dispatchEvent(event: IncomingEvent, opts?: { home?: string }): DispatchResult {
  const home = opts?.home ?? nyraHome();
  // 第 45 批：匹配（读触发器表）→ 去重判定 → 入队 → 记投递记录全在
  // 同一临界区（与 saveEventTriggers 同一把锁）：并发重复投递只有一个
  // 入队、另一个读到投递记录判 duplicate；并发停用触发器要么在派发
  // 前生效、要么等派发完，不会派发到一半被停用还照常入队。
  // 边界：速率上限仍是进程内计数，跨进程各算各的（投递去重是跨进程的）。
  return withFileLock(nyraHome(home), "event-triggers", () => dispatchEventLocked(event, home), { label: "事件触发器账本" });
}

function dispatchEventLocked(event: IncomingEvent, home: string): DispatchResult {
  const now = Date.now();
  const result: DispatchResult = { dispatched: [], skipped: [] };
  const triggers = loadEventTriggers(eventTriggersPath(home)).triggers.filter((t) => matchEventTrigger(t, event));
  if (triggers.length > MAX_DISPATCHES_PER_EVENT) {
    for (const t of triggers.slice(MAX_DISPATCHES_PER_EVENT)) {
      result.skipped.push({ triggerId: t.id, triggerName: t.name, reason: "too-many-matches" });
    }
  }
  const targets = triggers.slice(0, MAX_DISPATCHES_PER_EVENT);
  const deliveries = loadDeliveries(home);
  const store = new RunStore(join(nyraHome(home), TASKS_DIR));
  let deliveriesChanged = false;
  // 第 71 批：投递记录在 finally 里落盘——中途 addTask 抛错时已入队
  // 的触发器也留记录，轮询重试靠 duplicate 去重，不会重复入队
  // （派发记录先行于 seen 标记）。
  try {
  for (const trigger of targets) {
    const dup = deliveries.find((d) => d.source === event.source && d.eventId === event.eventId && d.triggerId === trigger.id);
    if (dup) {
      result.skipped.push({ triggerId: trigger.id, triggerName: trigger.name, runId: dup.runId, reason: "duplicate" });
      continue;
    }
    if (!checkDispatchRateLimit(now)) {
      result.skipped.push({ triggerId: trigger.id, triggerName: trigger.name, reason: "rate-limited" });
      continue;
    }
    const prompt = buildTriggerPrompt(trigger, event);
    // 第 52 批 C 区：事件派发的任务来源记 peer（触发器是机主配的，
    // 但事件内容来自外部；写操作进提议门）。
    const state = addTask(prompt, {
      workdir: trigger.workdir ?? process.cwd(),
      mode: trigger.mode,
      maxTurns: trigger.max_turns,
      home,
      origin: "peer",
    });
    store.appendEvent(state.run_id, "event_triggered", {
      trigger_id: trigger.id,
      trigger_name: trigger.name,
      source: event.source,
      event_id: shortEventId(event.eventId),
      event_type: event.eventType,
      run_id: state.run_id,
      mode: trigger.mode,
      auth: event.auth ?? "none",
    });
    dispatchTimestamps.push(now);
    deliveries.push({ source: event.source, eventId: event.eventId, triggerId: trigger.id, runId: state.run_id, at: new Date(now).toISOString() });
    deliveriesChanged = true;
    result.dispatched.push({ triggerId: trigger.id, triggerName: trigger.name, runId: state.run_id });
  }
  } finally {
    if (deliveriesChanged) {
      try { saveDeliveries(home, deliveries); } catch (err: unknown) {
        process.stderr.write(`投递记录保存失败：${err instanceof Error ? err.message : String(err)}\n`);
      }
    }
  }
  return result;
}

/**
 * dispatchEvent 的 async 等价（第 94 批）：同一把锁（fileLock Async 双生）、
 * 触发器/投递账本、入队（addTaskAsync）、事件追加全走 async 面；去重、
 * 速率上限、too-many-matches、投递记录先行落盘口径与同步版逐字一致。
 * 同步版保留兼容（webhook 等同步调用方）。
 */
export async function dispatchEventAsync(event: IncomingEvent, opts?: { home?: string }): Promise<DispatchResult> {
  const home = opts?.home ?? nyraHome();
  return withFileLockAsync(nyraHome(home), "event-triggers", () => dispatchEventLockedAsync(event, home), { label: "事件触发器账本" });
}

async function dispatchEventLockedAsync(event: IncomingEvent, home: string): Promise<DispatchResult> {
  const now = Date.now();
  const result: DispatchResult = { dispatched: [], skipped: [] };
  const triggers = (await loadEventTriggersAsync(eventTriggersPath(home))).triggers.filter((t) => matchEventTrigger(t, event));
  if (triggers.length > MAX_DISPATCHES_PER_EVENT) {
    for (const t of triggers.slice(MAX_DISPATCHES_PER_EVENT)) {
      result.skipped.push({ triggerId: t.id, triggerName: t.name, reason: "too-many-matches" });
    }
  }
  const targets = triggers.slice(0, MAX_DISPATCHES_PER_EVENT);
  const deliveries = await loadDeliveriesAsync(home);
  const store = new RunStore(join(nyraHome(home), TASKS_DIR));
  let deliveriesChanged = false;
  try {
    for (const trigger of targets) {
      const dup = deliveries.find((d) => d.source === event.source && d.eventId === event.eventId && d.triggerId === trigger.id);
      if (dup) {
        result.skipped.push({ triggerId: trigger.id, triggerName: trigger.name, runId: dup.runId, reason: "duplicate" });
        continue;
      }
      if (!checkDispatchRateLimit(now)) {
        result.skipped.push({ triggerId: trigger.id, triggerName: trigger.name, reason: "rate-limited" });
        continue;
      }
      const prompt = buildTriggerPrompt(trigger, event);
      const state = await addTaskAsync(prompt, {
        workdir: trigger.workdir ?? process.cwd(),
        mode: trigger.mode,
        maxTurns: trigger.max_turns,
        home,
        origin: "peer",
      });
      await store.appendEventAsync(state.run_id, "event_triggered", {
        trigger_id: trigger.id,
        trigger_name: trigger.name,
        source: event.source,
        event_id: shortEventId(event.eventId),
        event_type: event.eventType,
        run_id: state.run_id,
        mode: trigger.mode,
        auth: event.auth ?? "none",
      });
      dispatchTimestamps.push(now);
      deliveries.push({ source: event.source, eventId: event.eventId, triggerId: trigger.id, runId: state.run_id, at: new Date(now).toISOString() });
      deliveriesChanged = true;
      result.dispatched.push({ triggerId: trigger.id, triggerName: trigger.name, runId: state.run_id });
    }
  } finally {
    if (deliveriesChanged) {
      try { await saveDeliveriesAsync(home, deliveries); } catch (err: unknown) {
        process.stderr.write(`投递记录保存失败：${err instanceof Error ? err.message : String(err)}\n`);
      }
    }
  }
  return result;
}

// ---- webhook：验签与事件归一化 ----

function headerValue(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const v = headers[name.toLowerCase()] ?? headers[name];
  if (Array.isArray(v)) return v[0];
  return v;
}

function hmacHex(secret: string, data: string | Buffer): string {
  return createHmac("sha256", secret).update(data).digest("hex");
}

function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf-8");
  const bb = Buffer.from(b, "utf-8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

function sha256Hex(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/** generic 是否已配 HMAC 密钥（128 批）：配了只认签名。 */
export function genericWebhookHmacConfigured(home: string): boolean {
  try { return getCredential("webhook-secret-generic", home) !== null; } catch { return false; }
}

/**
 * 验 webhook 签名。密钥只存密码箱（`nyra vault add webhook-secret-github` /
 * `webhook-secret-slack` / `webhook-secret-generic`，交互输入），不进
 * 配置文件、不进日志。没配密钥时该来源直接 503——不静默放行无签名事件。
 * generic（第 128 批）：`X-Nyra-Timestamp`（秒）+ `X-Nyra-Signature:
 * sha256=<HMAC("<ts>." + 原文)>`，时间戳超重放窗口直接拒。
 */
export function verifyWebhookSignature(
  source: WebhookSource,
  rawBody: Buffer,
  headers: Record<string, string | string[] | undefined>,
  home: string,
): { auth: string } {
  if (source === "generic") {
    const secret = getCredential("webhook-secret-generic", home);
    if (!secret) throw new WebhookError(503, "未配置 webhook 密钥：先运行 nyra vault add webhook-secret-generic（网关须带 NYRA_VAULT_PASSWORD 启动）");
    const ts = headerValue(headers, "x-nyra-timestamp") ?? "";
    const tsNum = Number(ts);
    if (!ts || !Number.isFinite(tsNum) || Math.abs(Date.now() / 1000 - tsNum) > WEBHOOK_REPLAY_WINDOW_SECONDS) {
      throw new WebhookError(401, "通用 webhook 时间戳无效或过期（超过 5 分钟）");
    }
    const sig = headerValue(headers, "x-nyra-signature") ?? "";
    const expected = createHmac("sha256", secret).update(`${ts}.`).update(rawBody).digest("hex");
    if (!sig.startsWith("sha256=") || !safeEqualHex(sig.slice("sha256=".length), expected)) {
      throw new WebhookError(401, "通用 webhook 签名无效");
    }
    return { auth: "hmac-generic" };
  }
  if (source === "github") {
    const secret = getCredential("webhook-secret-github", home);
    if (!secret) throw new WebhookError(503, "未配置 webhook 密钥：先运行 nyra vault add webhook-secret-github（网关须带 NYRA_VAULT_PASSWORD 启动）");
    const sig = headerValue(headers, "x-hub-signature-256") ?? "";
    if (!sig.startsWith("sha256=") || !safeEqualHex(sig.slice("sha256=".length), hmacHex(secret, rawBody))) {
      throw new WebhookError(401, "GitHub webhook 签名无效");
    }
    return { auth: "hmac-github" };
  }
  const secret = getCredential("webhook-secret-slack", home);
  if (!secret) throw new WebhookError(503, "未配置 webhook 密钥：先运行 nyra vault add webhook-secret-slack（网关须带 NYRA_VAULT_PASSWORD 启动）");
  const ts = headerValue(headers, "x-slack-request-timestamp") ?? "";
  const tsNum = Number(ts);
  if (!ts || !Number.isFinite(tsNum) || Math.abs(Date.now() / 1000 - tsNum) > WEBHOOK_REPLAY_WINDOW_SECONDS) {
    throw new WebhookError(401, "Slack webhook 时间戳无效或过期（超过 5 分钟）");
  }
  const sig = headerValue(headers, "x-slack-signature") ?? "";
  if (!sig.startsWith("v0=") || !safeEqualHex(sig.slice(3), hmacHex(secret, `v0:${ts}:${rawBody.toString("utf-8")}`))) {
    throw new WebhookError(401, "Slack webhook 签名无效");
  }
  return { auth: "hmac-slack" };
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

/**
 * 把各家 webhook 的 body 归一化成 IncomingEvent。
 * Slack 的 url_verification 不是事件：返回 { challenge }，网关直接回 challenge，不派发。
 */
export function normalizeWebhookEvent(
  source: WebhookSource,
  body: Record<string, unknown>,
  headers: Record<string, string | string[] | undefined>,
  rawBody: Buffer,
): { event: IncomingEvent } | { challenge: string } {
  const fallbackId = sha256Hex(rawBody).slice(0, 32);
  // 第 128 批：类型字符集校验、超长 id 哈希化。
  const cleanType = (v: string | undefined, label: string): string => {
    const t = (v ?? "unknown").trim();
    if (!t || t.length > 100 || !EVENT_RE.test(t)) throw new EventTriggerError(`${label}事件类型无效（只允许字母、数字、点、下划线、连字符，不超过 100 字符）`);
    return t;
  };
  const cleanId = (v: string | null | undefined): string => {
    const id = (v ?? "").trim();
    if (!id) return fallbackId;
    return id.length > 200 ? sha256Hex(id).slice(0, 32) : id;
  };
  if (source === "github") {
    const sender = asRecord(body["sender"]);
    const pusher = asRecord(body["pusher"]);
    const repo = asRecord(body["repository"]);
    return {
      event: {
        source: "webhook",
        eventType: `github.${cleanType(headerValue(headers, "x-github-event"), "GitHub ")}`,
        eventId: cleanId(headerValue(headers, "x-github-delivery")),
        receivedAt: new Date().toISOString(),
        actor: asString(sender?.["login"]) ?? asString(pusher?.["name"]),
        summary: `${asString(repo?.["full_name"]) ?? "?"} ${asString(body["action"]) ?? ""}`.trim().slice(0, MAX_SUMMARY_CHARS),
        payload: body,
      },
    };
  }
  if (source === "slack") {
    if (body["type"] === "url_verification") return { challenge: String(body["challenge"] ?? "") };
    const ev = asRecord(body["event"]);
    return {
      event: {
        source: "webhook",
        eventType: `slack.${cleanType(asString(ev?.["type"]) ?? undefined, "Slack ")}`,
        eventId: cleanId(asString(body["event_id"])),
        receivedAt: new Date().toISOString(),
        actor: asString(ev?.["user"]) ?? asString(body["team_id"]),
        summary: (asString(ev?.["text"]) ?? "").slice(0, MAX_SUMMARY_CHARS),
        payload: body,
      },
    };
  }
  const type = headerValue(headers, "x-nyra-event")
    ?? asString(body["event"]) ?? asString(body["type"]) ?? asString(body["event_type"]);
  if (!type) throw new EventTriggerError("通用 webhook 缺少事件类型（X-Nyra-Event 请求头或 body 里的 event/type 字段）");
  return {
    event: {
      source: "webhook",
      eventType: cleanType(type, "通用 webhook "),
      eventId: cleanId(headerValue(headers, "x-nyra-event-id") ?? asString(body["event_id"]) ?? asString(body["id"])),
      receivedAt: new Date().toISOString(),
      actor: asString(body["actor"]) ?? asString(asRecord(body["sender"])?.["login"]),
      summary: (asString(body["summary"]) ?? asString(body["text"]) ?? "").slice(0, MAX_SUMMARY_CHARS),
      payload: body,
    },
  };
}

// ---- 应用事件源：Gmail 新邮件轮询 ----

export interface GmailPollState {
  lastPollAt: string | null;
  seenIds: string[];
}

export interface GmailPollResult {
  checked: number;
  newMail: number;
  dispatched: number;
  skipped: string | null;
}

/** Gmail 轮询状态解码核（第 94 批抽出，sync/async 共用）。 */
function decodeGmailPollState(raw: Partial<GmailPollState>): GmailPollState {
  return {
    lastPollAt: typeof raw.lastPollAt === "string" ? raw.lastPollAt : null,
    seenIds: Array.isArray(raw.seenIds) ? raw.seenIds.filter((x): x is string => typeof x === "string") : [],
  };
}

export function loadGmailPollState(home: string): GmailPollState {
  const p = gmailPollStatePath(home);
  if (!existsSync(p)) return { lastPollAt: null, seenIds: [] };
  const fp = fileFingerprintSync(p); // 111：诊断读前指纹，备份复检防误标好版
  try {
    return decodeGmailPollState(JSON.parse(readFileSync(p, "utf-8")) as Partial<GmailPollState>);
  } catch {
    backupCorrupt(p, fp);
    return { lastPollAt: null, seenIds: [] };
  }
}

/** loadGmailPollState 的 async 等价（第 94 批）：不存在回空、损坏备份后回空。 */
export async function loadGmailPollStateAsync(home: string): Promise<GmailPollState> {
  const p = gmailPollStatePath(home);
  const fp = await fileFingerprintAsync(p); // 111：诊断读前指纹，备份复检防误标好版
  try {
    return decodeGmailPollState(JSON.parse(await readFileAsync(p, "utf-8")) as Partial<GmailPollState>);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { lastPollAt: null, seenIds: [] };
    await backupCorruptAsync(p, fp);
    return { lastPollAt: null, seenIds: [] };
  }
}

/** 轮询状态合并核（第 94 批抽出，sync/async 共用）：seenIds 并集、
 * lastPollAt 取较新者，只进不退。 */
function mergeGmailPollState(current: GmailPollState, state: GmailPollState): GmailPollState {
  const seenIds = [...new Set([...current.seenIds, ...state.seenIds])].slice(-GMAIL_SEEN_KEEP);
  const curMs = current.lastPollAt ? Date.parse(current.lastPollAt) : Number.NaN;
  const nextMs = state.lastPollAt ? Date.parse(state.lastPollAt) : Number.NaN;
  const lastPollAt = Number.isFinite(nextMs) && (!Number.isFinite(curMs) || nextMs >= curMs)
    ? state.lastPollAt
    : current.lastPollAt;
  return { lastPollAt, seenIds };
}

export function saveGmailPollState(home: string, state: GmailPollState): void {
  // 第 45 批：轮询是 load → await 搜索 → save，旧快照整表回写会把并发
  // 轮询记下的 seenIds/lastPollAt 冲掉（已见邮件被重派）。锁内与现表
  // 合并：seenIds 取并集，lastPollAt 取较新者，只进不退。
  withFileLock(nyraHome(home), "event-triggers", () => {
    atomicWriteJson(gmailPollStatePath(home), mergeGmailPollState(loadGmailPollState(home), state));
  }, { label: "事件触发器账本" });
}

/** saveGmailPollState 的 async 等价（第 94 批）：同一把锁、合并核共用。 */
export async function saveGmailPollStateAsync(home: string, state: GmailPollState): Promise<void> {
  await withFileLockAsync(nyraHome(home), "event-triggers", async () => {
    await atomicWriteJsonAsync(gmailPollStatePath(home), mergeGmailPollState(await loadGmailPollStateAsync(home), state));
  }, { label: "事件触发器账本" });
}

function gmailAfterDate(d: Date): string {
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

/**
 * 轮询一次 Gmail 收件箱，把没见过的新邮件按 `gmail.new_mail` 事件派发。
 * 首轮只建基线（把当前收件箱记为已见，不派发），否则首次启用会把当天旧邮件全派一遍。
 * 未到轮询间隔直接返回 not-due（守护进程每轮都调，但不频繁打 API）；CLI `--once` 用 force。
 * 第 71 批：seen 只在成功派发（或明确决定跳过）后记；中途取消/限流/
 * 抛错的邮件不记 seen、下轮重处理，整轮未跑完不推进 lastPollAt。
 */
export async function pollGmailTriggers(
  transport: import("./connectors/gmail.ts").GmailTransport,
  opts: { home: string; now?: Date; force?: boolean; signal?: AbortSignal | null },
): Promise<GmailPollResult> {
  const home = opts.home;
  const now = opts.now ?? new Date();
  const gmailTriggers = (await loadEventTriggersAsync(eventTriggersPath(home))).triggers
    .filter((t) => t.enabled !== false && t.source === "gmail");
  if (!gmailTriggers.length) return { checked: 0, newMail: 0, dispatched: 0, skipped: "no-enabled-gmail-trigger" };
  const state = await loadGmailPollStateAsync(home);
  if (!opts.force && state.lastPollAt) {
    const last = Date.parse(state.lastPollAt);
    if (!Number.isNaN(last) && now.getTime() - last < GMAIL_POLL_INTERVAL_SECONDS * 1000) {
      return { checked: 0, newMail: 0, dispatched: 0, skipped: "not-due" };
    }
  }
  // 第 71 批：预取消不打 API、不推进任何标记（与工作流触发器同口径）。
  if (opts.signal?.aborted) return { checked: 0, newMail: 0, dispatched: 0, skipped: "cancelled" };
  const base = state.lastPollAt ? new Date(Date.parse(state.lastPollAt) - 86_400_000) : now;
  const { messages } = await transport.search(`in:inbox after:${gmailAfterDate(base)}`, 25);
  const seen = new Set(state.seenIds);
  const unseen = messages.filter((m) => !seen.has(m.id));
  // 取消落在搜索期间：连首轮基线也不落，标记一点不推进。
  if (opts.signal?.aborted) {
    return { checked: messages.length, newMail: unseen.length, dispatched: 0, skipped: "cancelled" };
  }
  if (state.lastPollAt === null) {
    // 首轮建基线：不派发，只记已见。
    await saveGmailPollStateAsync(home, {
      lastPollAt: now.toISOString(),
      seenIds: [...new Set([...state.seenIds, ...messages.map((m) => m.id)])].slice(-GMAIL_SEEN_KEEP),
    });
    return { checked: messages.length, newMail: unseen.length, dispatched: 0, skipped: "first-run-baseline" };
  }
  // 第 71 批：seen 只记「已明确决定」的邮件——派发完成（投递记录已在
  // dispatchEvent 内先行落盘）、无命中触发器、duplicate、命中数超上限
  // （too-many-matches 是扇出上限的明确决定）都算决定；取消时未派发的、
  // 被速率上限挡下的（rate-limited 是暂时性的）不记 seen，下轮重处理，
  // 已派发的靠投递记录 duplicate 去重。整轮没跑完（取消/限流/抛错）
  // 不推进 lastPollAt：下轮立刻重试，且搜索窗口不前移把失败邮件挤出去。
  let dispatched = 0;
  const processed = new Set<string>();
  let incomplete = false;
  let cancelled = false;
  let finishedLoop = false;
  try {
    for (const m of unseen) {
      if (opts.signal?.aborted) { cancelled = true; break; }
      const event: IncomingEvent = {
        source: "gmail",
        eventType: "gmail.new_mail",
        eventId: m.id,
        receivedAt: now.toISOString(),
        actor: m.from,
        summary: `${m.subject} — ${m.snippet}`.slice(0, MAX_SUMMARY_CHARS),
        payload: {
          id: m.id, threadId: m.threadId, from: m.from, to: m.to,
          subject: m.subject, date: m.date, snippet: m.snippet, labels: m.labels ?? [],
        },
        auth: "gmail-oauth",
      };
      const result = await dispatchEventAsync(event, { home });
      dispatched += result.dispatched.length;
      const rateLimited = result.skipped.some((s) => s.reason === "rate-limited");
      // 缺口 25 的尾巴：同名事件的工作流触发器也跑一遍（全局开关关着直接跳过；
      // 触发失败只记 stderr，不破坏轮询）。
      try {
        const { fireWorkflowEventTriggers } = await import("./workflowTriggers.ts");
        await fireWorkflowEventTriggers(home, event, { signal: opts.signal ?? null });
      } catch (err: unknown) {
        process.stderr.write(`工作流事件触发失败：${err instanceof Error ? err.message : String(err)}\n`);
      }
      if (opts.signal?.aborted) {
        // 取消落在工作流触发段：这封不记 seen，下轮重来时事件派发走
        // duplicate、工作流触发走 firedEvents 去重，没跑完的补跑。
        cancelled = true;
        break;
      }
      if (rateLimited) { incomplete = true; continue; }
      processed.add(m.id);
    }
    finishedLoop = true;
  } finally {
    await saveGmailPollStateAsync(home, {
      lastPollAt: finishedLoop && !incomplete && !cancelled ? now.toISOString() : state.lastPollAt,
      seenIds: [...new Set([...state.seenIds, ...processed])].slice(-GMAIL_SEEN_KEEP),
    });
  }
  return { checked: messages.length, newMail: unseen.length, dispatched, skipped: cancelled ? "cancelled" : null };
}

export interface CalendarPollResult {
  /** 本轮扫到的日历事件数。 */
  checked: number;
  /** 进队列的触发数。 */
  dispatched: number;
  /** 没触发的原因（null 表示正常跑完）。 */
  skipped: string | null;
}

/**
 * 会前提醒轮询（第 6 批，nanoMuse N9）：本地文件，不联网、不调模型。
 * 对每个启用的 calendar 触发器，找“开始时间在（现在，提前量] 内”的事件，
 * 按 calendar.meeting_soon 派发一次。事件 id 里带 lead 分钟数：
 * 同一事件 + 同一提前量只派发一次（重复轮询靠投递记录去重）；
 * 改了提前量会换一个 id、重新提醒一次。已经开始的会议不补提醒
 * （守护进程每轮都跑，漏掉一轮就错过——文档里写明了这一条）。
 */
export async function pollCalendarTriggers(
  opts: { home: string; now?: number; signal?: AbortSignal | null },
): Promise<CalendarPollResult> {
  const home = opts.home;
  const now = opts.now ?? Date.now();
  const calendarTriggers = (await loadEventTriggersAsync(eventTriggersPath(home))).triggers
    .filter((t) => t.enabled !== false && t.source === "calendar");
  if (!calendarTriggers.length) return { checked: 0, dispatched: 0, skipped: "no-enabled-calendar-trigger" };
  const events = await loadCalendarEventsAsync(home);
  let dispatched = 0;
  for (const trigger of calendarTriggers) {
    if (opts.signal?.aborted) break;
    const leadMinutes = trigger.lead_minutes ?? 15;
    const windowEnd = now + leadMinutes * 60_000;
    for (const ev of events) {
      const startMs = Date.parse(ev.start);
      if (Number.isNaN(startMs)) continue;
      if (startMs <= now || startMs > windowEnd) continue;
      const minutesLeft = Math.round((startMs - now) / 60_000);
      const startLabel = new Date(startMs).toLocaleString("zh-CN", {
        month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
      });
      const event: IncomingEvent = {
        source: "calendar",
        eventType: "calendar.meeting_soon",
        eventId: `calendar.meeting_soon:${ev.id}:lead${leadMinutes}`,
        receivedAt: new Date(now).toISOString(),
        actor: "日历",
        summary: `${ev.title}（${startLabel}，还有 ${minutesLeft} 分钟）`.slice(0, MAX_SUMMARY_CHARS),
        payload: {
          event_id: ev.id,
          title: ev.title,
          start: ev.start,
          end: ev.end,
          location: ev.location ?? null,
          lead_minutes: leadMinutes,
          minutes_left: minutesLeft,
        },
        auth: "none",
      };
      const result = await dispatchEventAsync(event, { home });
      dispatched += result.dispatched.length;
      // 与 Gmail 轮询同款：同名事件的工作流触发器也跑一遍。
      try {
        const { fireWorkflowEventTriggers } = await import("./workflowTriggers.ts");
        await fireWorkflowEventTriggers(home, event, { signal: opts.signal ?? null });
      } catch (err: unknown) {
        process.stderr.write(`工作流事件触发失败：${err instanceof Error ? err.message : String(err)}\n`);
      }
    }
  }
  return { checked: events.length, dispatched, skipped: null };
}
