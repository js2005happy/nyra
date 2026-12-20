// src/workQueue.ts — 第 3 批 G-P1-13：队列驱动底座（借 Turnstone
// 的“队列驱动 agent”形态：任务先进队列、节点认领、租约保护，
// 认领后崩了能重派，但绝不重复执行）。
//
// - 任务账本 `work-queue.json`：任务 id + 路由 key + 载荷摘要
//   （只记载荷的 SHA-256 前 12 位，不记原文——队列里不留敏感内容）
//   + 状态（queued/claimed/completed/failed）+ 认领节点 + 租约
//   到期 + 纪元 + 幂等键；
// - 幂等键：同一幂等键只进一条任务，重复提交直接回已有的那条
//   （不重复派）；
// - 认领：按 HRW 路由到节点（rendezvous.ts），认领即上租约
//   （默认 60 秒）；租约内别人抢不走；租约过期未完成才可重派；
// - 完成：只有认领的节点能完成（节点 id + 租约令牌都对得上），
//   完成即终态，不可改；
// - 纪元：派发时记当时 Rendezvous 纪元；节点账本变更（节点增减、
//   状态变）后纪元变了，旧纪元的认领作废——重连/改派后旧指令
//   不重复执行；
// - 失败重试：failed 的任务可重回 queued（重试次数 +1，封顶 3 次），
//   超了就留在 failed，不无限重试。
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { copyCorruptIfUnchangedSync, fileFingerprintSync } from "./corruptBackup.ts";
import { existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveNyraHome } from "./memory.ts";
import { RunStore } from "./runs.ts";
import { rendezvousEpoch, routeKey } from "./rendezvous.ts";
import { withFileLock } from "./fileLock.ts";
import { atomicWriteFileSync } from "./fsyncCoalesce.ts";
import { limitFromEnv } from "./resourceLimits.ts";

export const WORK_QUEUE_FILE = "work-queue.json";
export const WORK_QUEUE_DEFAULT_LEASE_MS = 60_000;
export const WORK_QUEUE_MAX_RETRIES = 3;

export type WorkTaskStatus = "queued" | "claimed" | "completed" | "failed";

export class WorkQueueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkQueueError";
  }
}

export interface WorkTask {
  id: string;
  key: string;
  /** 载荷摘要（SHA-256 前 12 位），队列里不留敏感原文。 */
  payload_hash: string;
  /** 幂等键：同一键只进一条任务。 */
  idempotency_key: string;
  status: WorkTaskStatus;
  node: string | null;
  /** 租约令牌原文：只在 claimTask 返回值里出现一次，账本里恒为 null（只存 lease_token_hash）。 */
  lease_token: string | null;
  /** 租约令牌的 SHA-256；账本只存哈希，拿到账本也冒充不了认领者。 */
  lease_token_hash?: string | null;
  lease_until: string | null;
  /** 派发时记的 Rendezvous 纪元；纪元变了认领作废。 */
  epoch: number;
  retries: number;
  created_at: string;
  claimed_at: string | null;
  completed_at: string | null;
}

export interface WorkQueueStore {
  version: 1;
  tasks: WorkTask[];
}

export function workQueuePath(home: string): string {
  return join(resolveNyraHome(home), WORK_QUEUE_FILE);
}

function backupCorrupt(path: string, fp: string): void {
  try { copyCorruptIfUnchangedSync(path, `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp); } catch { /* ignore */ }
}

export function loadWorkQueue(home: string): WorkQueueStore {
  const path = workQueuePath(home);
  if (!existsSync(path)) return { version: 1, tasks: [] };
  if (lstatSync(path).isSymbolicLink()) throw new WorkQueueError("任务队列账本不能是符号链接");
  let raw: unknown;
  const fp = fileFingerprintSync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    backupCorrupt(path, fp);
    throw new WorkQueueError("任务队列账本损坏，已备份，请检查后恢复");
  }
  if (!raw || typeof raw !== "object" || (raw as WorkQueueStore).version !== 1 ||
    !Array.isArray((raw as WorkQueueStore).tasks)) {
    backupCorrupt(path, fp);
    throw new WorkQueueError("任务队列账本格式无效，已备份");
  }
  const store = raw as WorkQueueStore;
  // 存量兼容：旧账本 lease_token 是明文。读入时立即折成哈希、清掉
  // 明文（下次落盘即只剩哈希）；旧令牌在租约期内仍可完成/标失败。
  for (const task of store.tasks) {
    if (task.lease_token && !task.lease_token_hash) {
      task.lease_token_hash = leaseTokenHash(task.lease_token);
    }
    task.lease_token = null;
  }
  return store;
}

function leaseTokenHash(token: string): string {
  return createHash("sha256").update(token, "utf-8").digest("hex");
}

/** 租约令牌恒定时间比对：比的是哈希，双方都定长 64 位十六进制。 */
function leaseTokenMatches(task: WorkTask, given: string): boolean {
  if (!task.lease_token_hash || typeof given !== "string" || !given) return false;
  const a = Buffer.from(leaseTokenHash(given), "utf-8");
  const b = Buffer.from(task.lease_token_hash, "utf-8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function saveWorkQueue(home: string, store: WorkQueueStore): void {
  // 落盘前最后一道：明文令牌绝不进账本，只留哈希。
  for (const task of store.tasks) {
    if (task.lease_token) {
      task.lease_token_hash = leaseTokenHash(task.lease_token);
      task.lease_token = null;
    }
  }
  const path = workQueuePath(home);
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new WorkQueueError("任务队列账本不能是符号链接");
  atomicWriteFileSync(path, JSON.stringify(store, null, 2), { durability: "coalesced" }); // 第 48 批 wx+随机 tmp
}

/**
 * 队列账本锁（第 45 批）：入队/认领/完成/失败的判定与落盘同临界区，
 * 多进程同 home 不再 last-writer-wins 丢任务或双认领。锁不可重入：
 * 内部实现拆 *Locked 版，公开函数套锁后调；事件记账在锁外做。
 */
function withQueueLock<T>(home: string, fn: () => T): T {
  return withFileLock(resolveNyraHome(home), "work-queue-ledger", fn, { label: "任务队列账本" });
}

function recordQueueEvent(home: string, type: string, fields: Record<string, unknown>): void {
  try {
    const store = new RunStore(join(resolveNyraHome(home), "runs"));
    const state = store.create(`任务队列：${type}`, "work-queue", process.cwd(), "readonly", 1, "running");
    store.appendEvent(state.run_id, type, fields);
    store.setStatus(state.run_id, "completed_unverified");
  } catch { /* 证据写失败不破坏队列本身 */ }
}

function newTaskId(): string {
  return `wq-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function newLeaseToken(): string {
  return randomBytes(24).toString("hex");
}

/**
 * 入队：同一幂等键只进一条，重复提交直接回已有的那条（不重复派）。
 * 路由 key 为空时不入队（没 key 没法路由）。
 */
export function enqueueTask(home: string, key: string, payload: string, idempotencyKey?: string): WorkTask {
  if (!key.trim()) throw new WorkQueueError("入队须给路由 key（没 key 没法路由到节点）");
  // 第 55 批入队放大封顶：key/幂等键与 payload 长度先验（账本只存
  // payload 哈希，但超长输入本身就是放大面，且 key 原样进账本）。
  const keyCap = limitFromEnv("WORK_QUEUE_KEY_CHARS", 200, 10, 10_000);
  if (key.length > keyCap) throw new WorkQueueError(`路由 key 太长（${key.length} 字符，超过 ${keyCap} 字符上限），未入队`);
  if (idempotencyKey !== undefined && idempotencyKey.length > keyCap) {
    throw new WorkQueueError(`幂等键太长（${idempotencyKey.length} 字符，超过 ${keyCap} 字符上限），未入队`);
  }
  const payloadCap = limitFromEnv("WORK_QUEUE_PAYLOAD_CHARS", 65536, 1024, 16 * 1024 * 1024);
  if (payload.length > payloadCap) {
    throw new WorkQueueError(`任务 payload 太长（${payload.length} 字符，超过 ${payloadCap} 字符上限），未入队`);
  }
  const { task, created } = withQueueLock(home, () => enqueueTaskLocked(home, key, payload, idempotencyKey));
  if (created) recordQueueEvent(home, "work_task_enqueued", { task: task.id, key });
  return task;
}

/**
 * 第 55 批：终态（completed/failed）保留上限，入队时剪最旧的。
 * 注意这会缩短幂等窗口：被剪掉的终态任务再用同一幂等键提交会
 * 当新任务重新入队——保留条数就是幂等记忆的长度，机主可调
 * NYRA_LIMIT_WORK_QUEUE_TERMINAL_KEEP 放宽。返回剪掉条数。
 */
function pruneTerminalTasks(store: WorkQueueStore): number {
  const keep = limitFromEnv("WORK_QUEUE_TERMINAL_KEEP", 1000, 0, 1_000_000);
  const terminal = store.tasks
    .filter((t) => t.status === "completed" || t.status === "failed")
    .sort((a, b) => String(a.completed_at ?? a.created_at).localeCompare(String(b.completed_at ?? b.created_at)));
  if (terminal.length <= keep) return 0;
  const drop = new Set(terminal.slice(0, terminal.length - keep).map((t) => t.id));
  store.tasks = store.tasks.filter((t) => !drop.has(t.id));
  return drop.size;
}

function enqueueTaskLocked(home: string, key: string, payload: string, idempotencyKey?: string): { task: WorkTask; created: boolean } {
  const store = loadWorkQueue(home);
  const pruned = pruneTerminalTasks(store);
  const idem = idempotencyKey ?? `idem-${createHash("sha256").update(`${key}\0${payload}`, "utf-8").digest("hex").slice(0, 12)}`;
  const existing = store.tasks.find((t) => t.idempotency_key === idem && t.status !== "failed");
  // 幂等命中不占积压名额（不新建任务）；只剪了终态也要落盘。
  if (existing) {
    if (pruned > 0) saveWorkQueue(home, store);
    return { task: existing, created: false };
  }
  // 第 55 批积压封顶：queued+claimed 到顶新任务明示拒绝，不无界堆账本。
  const backlogCap = limitFromEnv("WORK_QUEUE_TASKS", 1000, 1, 100_000);
  const backlog = store.tasks.filter((t) => t.status === "queued" || t.status === "claimed").length;
  if (backlog >= backlogCap) {
    if (pruned > 0) saveWorkQueue(home, store);
    throw new WorkQueueError(`任务队列积压已满（queued+claimed ${backlog} 条，达到 ${backlogCap} 条上限），新任务未入队，请等积压消化后再提交`);
  }
  const task: WorkTask = {
    id: newTaskId(),
    key,
    payload_hash: createHash("sha256").update(payload, "utf-8").digest("hex").slice(0, 12),
    idempotency_key: idem,
    status: "queued",
    node: null,
    lease_token: null,
    lease_token_hash: null,
    lease_until: null,
    epoch: rendezvousEpoch(home),
    retries: 0,
    created_at: new Date().toISOString(),
    claimed_at: null,
    completed_at: null,
  };
  store.tasks.push(task);
  saveWorkQueue(home, store);
  return { task, created: true };
}

export function getTask(home: string, id: string): WorkTask | null {
  return loadWorkQueue(home).tasks.find((t) => t.id === id) ?? null;
}

export function listTasks(home: string, status?: WorkTaskStatus): WorkTask[] {
  const tasks = loadWorkQueue(home).tasks;
  return status ? tasks.filter((t) => t.status === status) : tasks;
}

/**
 * 认领：HRW 路由到节点，认领即上租约（默认 60 秒）；已认领且租约
 * 未过期的任务别人抢不走；租约过期未完成的才可重派（重派换新
 * 租约令牌，旧令牌作废）；纪元变了（节点账本动过）的旧任务先
 * 重算路由，不按旧节点派。
 */
export function claimTask(
  home: string,
  id: string,
  opts: { leaseMs?: number | undefined; now?: () => number } = {},
): WorkTask {
  const leaseMs = opts.leaseMs ?? WORK_QUEUE_DEFAULT_LEASE_MS;
  if (!Number.isInteger(leaseMs) || leaseMs <= 0 || leaseMs > 3_600_000) {
    throw new WorkQueueError("租约时长只能是 1ms–1 小时");
  }
  const task = withQueueLock(home, () => claimTaskLocked(home, id, leaseMs, opts.now ?? Date.now));
  recordQueueEvent(home, "work_task_claimed", { task: id, node: task.node ?? "", epoch: task.epoch });
  return task;
}

function claimTaskLocked(home: string, id: string, leaseMs: number, now: () => number): WorkTask {
  const store = loadWorkQueue(home);
  const task = store.tasks.find((t) => t.id === id);
  if (!task) throw new WorkQueueError(`没有这个任务：${id}`);
  if (task.status === "completed") throw new WorkQueueError(`任务 ${id} 已完成，不可再认领`);
  if (task.status === "failed") throw new WorkQueueError(`任务 ${id} 已失败（重试已用完），不可再认领`);
  if (task.status === "claimed" && task.lease_until && new Date(task.lease_until).getTime() > now()) {
    throw new WorkQueueError(`任务 ${id} 已被 ${task.node ?? "某节点"} 认领，租约未过期（别人抢不走）`);
  }
  // 纪元变了：节点账本动过，旧路由作废，按当前账本重算。
  const epoch = rendezvousEpoch(home);
  const node = routeKey(home, task.key);
  if (task.epoch !== epoch) task.epoch = epoch;
  task.status = "claimed";
  task.node = node.id;
  const leaseToken = newLeaseToken();
  task.lease_token = null;
  task.lease_token_hash = leaseTokenHash(leaseToken);
  task.lease_until = new Date(now() + leaseMs).toISOString();
  task.claimed_at = new Date(now()).toISOString();
  saveWorkQueue(home, store);
  // 令牌原文只随本次返回值出现一次，账本里只有哈希。
  return { ...task, lease_token: leaseToken };
}

/** 完成：只有认领的节点、凭当次租约令牌能完成；完成即终态。 */
export function completeTask(home: string, id: string, node: string, leaseToken: string, opts: { now?: () => number } = {}): WorkTask {
  const task = withQueueLock(home, () => completeTaskLocked(home, id, node, leaseToken, opts.now ?? Date.now));
  recordQueueEvent(home, "work_task_completed", { task: id, node });
  return task;
}

function completeTaskLocked(home: string, id: string, node: string, leaseToken: string, now: () => number): WorkTask {
  const store = loadWorkQueue(home);
  const task = store.tasks.find((t) => t.id === id);
  if (!task) throw new WorkQueueError(`没有这个任务：${id}`);
  if (task.status !== "claimed") throw new WorkQueueError(`任务 ${id} 现在是 ${task.status}，没被认领就不能完成`);
  if (task.node !== node || !leaseTokenMatches(task, leaseToken)) {
    throw new WorkQueueError(`任务 ${id} 不是你认领的（节点/租约令牌对不上），完成不了——重连后旧令牌作废`);
  }
  if (!task.lease_until || !(Date.parse(task.lease_until) > now())) {
    throw new WorkQueueError(`任务 ${id} 的租约已过期，完成不了——重新认领后再做`);
  }
  task.status = "completed";
  task.completed_at = new Date().toISOString();
  task.lease_token = null;
  task.lease_token_hash = null;
  task.lease_until = null;
  saveWorkQueue(home, store);
  return task;
}

/** 失败：认领节点凭租约令牌标失败；重试次数内可重回 queued，超了留在 failed。 */
export function failTask(home: string, id: string, node: string, leaseToken: string, opts: { now?: () => number } = {}): WorkTask {
  const task = withQueueLock(home, () => failTaskLocked(home, id, node, leaseToken, opts.now ?? Date.now));
  recordQueueEvent(home, "work_task_failed", { task: id, node, retries: task.retries });
  return task;
}

function failTaskLocked(home: string, id: string, node: string, leaseToken: string, now: () => number): WorkTask {
  const store = loadWorkQueue(home);
  const task = store.tasks.find((t) => t.id === id);
  if (!task) throw new WorkQueueError(`没有这个任务：${id}`);
  if (task.status !== "claimed") throw new WorkQueueError(`任务 ${id} 现在是 ${task.status}，没被认领就不能标失败`);
  if (task.node !== node || !leaseTokenMatches(task, leaseToken)) {
    throw new WorkQueueError(`任务 ${id} 不是你认领的（节点/租约令牌对不上），标不了失败`);
  }
  if (!task.lease_until || !(Date.parse(task.lease_until) > now())) {
    throw new WorkQueueError(`任务 ${id} 的租约已过期，标不了失败——重新认领后再做`);
  }
  task.retries += 1;
  if (task.retries > WORK_QUEUE_MAX_RETRIES) {
    task.status = "failed";
  } else {
    task.status = "queued";
  }
  task.node = null;
  task.lease_token = null;
  task.lease_token_hash = null;
  task.lease_until = null;
  saveWorkQueue(home, store);
  return task;
}
