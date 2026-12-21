// src/tasks.ts — 任务队列，与 Python 版 nyra/tasks.py 同语义。
// 队列只允许 readonly / auto，不允许 full（定时与后台任务不做写入审批旁路）。
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeSync,
  fsyncSync,
} from "node:fs";
import { renameRetrySync } from "./leafLock.ts";
import {
  chmod as chmodAsync, lstat as lstatAsync, mkdir as mkdirAsync,
  open as openAsync, readFile as readFileAsync, stat as statAsync,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { loadConfig, loadConfigAsync, resolveProfile, resolveProvider, resolveHome } from "./config.ts";
import { Provider } from "./providers.ts";
import { loadSession } from "./memory.ts";
import { RunStore, prepareResume, resolveVerifyOrigin, resolveVerifyOriginAsync, acceptVerifyCommand, resolveVerifySettings, type RunState } from "./runs.ts";
import { ApprovalRequired } from "./tools.ts";
import { Agent } from "./agent.ts";
import { resolveReviewerModel } from "./reviewer.ts";
import { markTaskOrigin, markTaskOriginAsync, readTaskOrigin } from "./taskOrigin.ts";
import { markTaskOrg, markTaskOrgAsync } from "./taskOrg.ts";
import type { TaskOrigin } from "./contentLabels.ts";
import { t } from "./i18n.ts";
import { isPidAlive, withFileLock, withFileLockAsync } from "./fileLock.ts";
import { atomicWriteFileAsync, atomicWriteFileSync } from "./fsyncCoalesce.ts";
import { inboxUnreadMax, limitFromEnv } from "./resourceLimits.ts";

export const TASKS_DIR = "tasks";
export const WORKER_LOCK = "worker.lock";
export const INBOX_NAME = "inbox.jsonl";
export const MAX_TASK_CHARS = 8000;

export class TaskError extends Error {
  constructor(message: string) { super(message); this.name = "TaskError"; }
}

export function nyraHome(home?: string): string {
  return home ?? process.env["NYRA_HOME"] ?? join(process.env["HOME"] ?? "", ".nyra");
}

function taskStore(home?: string): RunStore {
  return new RunStore(join(nyraHome(home), TASKS_DIR));
}

function privateChmod(path: string, mode: number): void {
  try { chmodSync(path, mode); } catch { if (process.platform !== "win32") throw new Error(`无法设置权限：${path}`); }
}

/** privateChmod 的 async 等价（第 98 批）：失败口径一致。 */
async function privateChmodAsync(path: string, mode: number): Promise<void> {
  try { await chmodAsync(path, mode); } catch { if (process.platform !== "win32") throw new Error(`无法设置权限：${path}`); }
}

function nowIso(): string {
  return new Date().toISOString().replace(/\+00:00$/, "Z");
}

/** 空/损坏 worker 锁的过期阈值（按文件 mtime；刚建好还没写 pid 的锁不误回收）。 */
export const WORKER_LOCK_CORRUPT_STALE_MS = 30_000;

/**
 * worker 单实例锁（第 45 批竞态修复）：
 * - stale 回收走 rename 抢占：抢到锁文件才校验内容、确认还是那把
 *   stale 锁才删；旧写法「读到死 pid → 无条件 rm」下，两个抢锁者
 *   一人删旧建新、另一人删掉的是新锁，两 worker 同时跑；
 * - 空/损坏锁（解析不出 pid）按 mtime 过期回收，刚建的空锁不抢
 *   （持有者可能正处在建文件与写 pid 之间）；
 * - release 先 rename 抢占再验 pid 是自己才删，自己的锁已被回收、
 *   原位换成别人的锁时不误删（放回去）。
 */
export class WorkerLock {
  path: string;
  private held = false;

  constructor(path: string) { this.path = path; }

  private readLockPid(path: string): number | null {
    try {
      const raw = readFileSync(path, "utf-8").trim();
      return /^\d+$/.test(raw) ? parseInt(raw, 10) : null;
    } catch {
      return null;
    }
  }

  /** 这把锁 stale 吗：pid 已死，或空/损坏且 mtime 过期。 */
  private isStale(path: string): boolean {
    const pid = this.readLockPid(path);
    if (pid !== null) return !isPidAlive(pid);
    try {
      return Date.now() - statSync(path).mtimeMs > WORKER_LOCK_CORRUPT_STALE_MS;
    } catch {
      return false;
    }
  }

  acquire(): boolean {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const fd = openSync(this.path, "wx", 0o600);
        try { writeSync(fd, String(process.pid), null, "utf-8"); } finally { closeSync(fd); }
        this.held = true;
        return true;
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") return false;
        if (!this.isStale(this.path)) return false;
        // rename 抢占 stale 锁：抢到才校验删除，抢不到说明别人先动手。
        const grave = `${this.path}.stale-${process.pid}-${randomBytes(4).toString("hex")}`;
        try { renameRetrySync(this.path, grave); } catch { continue; }
        if (this.isStale(grave)) {
          try { rmSync(grave, { force: true }); } catch { /* ignore */ }
        } else {
          // 误抢了新锁（竞态里换成了活锁）：放回去；原位已被第三者
          // 占用时只能删掉这份（毫秒级三方竞态，持有者 release 时
          // 验 pid 不是自己不会误删第三者的锁）。
          if (!existsSync(this.path)) {
            try { renameRetrySync(grave, this.path); } catch { try { rmSync(grave, { force: true }); } catch { /* ignore */ } }
          } else {
            try { rmSync(grave, { force: true }); } catch { /* ignore */ }
          }
          return false;
        }
        // stale 已清，重走 wx 创建（与别人同时抢时 wx 决定唯一赢家）。
      }
    }
    return false;
  }

  release(): void {
    if (!this.held) return;
    this.held = false;
    const grave = `${this.path}.rel-${process.pid}-${randomBytes(4).toString("hex")}`;
    try { renameRetrySync(this.path, grave); } catch { return; }
    if (this.readLockPid(grave) === process.pid) {
      try { rmSync(grave, { force: true }); } catch { /* ignore */ }
    } else if (!existsSync(this.path)) {
      // 抢到的是别人的锁（自己的已被 stale 回收）：放回去，不误删。
      try { renameRetrySync(grave, this.path); } catch { try { rmSync(grave, { force: true }); } catch { /* ignore */ } }
    } else {
      try { rmSync(grave, { force: true }); } catch { /* ignore */ }
    }
  }
}

/**
 * 任务认领 CAS（第 45 批）：锁内校验状态 ∈ {queued, awaiting_approval}
 * 才置 running；抢不到（已被别的 worker/批准者认领或状态已变）抛
 * TaskError，绝不双执行。锁只护校验+置位这一同步段，执行在锁外。
 */
export function claimTaskCas(store: RunStore, runId: string): RunState {
  return withFileLock(dirname(store.baseDir), "task-claim", () => {
    const state = store.markStale(runId);
    if (state.status !== "queued" && state.status !== "awaiting_approval") {
      throw new TaskError(`任务 ${runId} 当前状态为 ${state.status}，已被认领或已结束，不重复执行`);
    }
    return store.claim(runId);
  }, { label: "任务认领" });
}

export interface AddTaskOptions {
  workdir?: string; mode?: string; verifyCmd?: string | null; maxTurns?: number;
  store?: RunStore; config?: Record<string, unknown> | null; trustAgentsVerify?: boolean;
  home?: string | undefined;
  /**
   * 缺口 8：无人值守巡查——为 true 时模式强制 readonly（调用方传 auto 也
   * 按 readonly 落盘），并在运行记录里记 unattended: true。队列任务与
   * 人工运行不设：它们走“写操作挂起等审批”，不是无人值守。
   */
  unattended?: boolean;
  /**
   * 第 2 批 G-P1-10：任务来源（local/peer；不传默认 local）。MCP 派发
   * 传 peer，来源记进 ~/.nyra/task-origins.json，runOne 起 Agent 前
   * 读出来传给 Agent（peer 任务的写操作进提议门）。
   */
  origin?: TaskOrigin;
  /**
   * 缺口 49 第二批：任务的组织归属（org id）。传了即记进
   * ~/.nyra/task-orgs.json（sidecar，与 taskOrigin.ts 同款做法），
   * 读/列走隔离门；不传 = 全局任务。写失败直接抛错，不静默当全局任务跑。
   */
  orgId?: string;
}

/** addTask 入参校验核（第 91 批同步/async 共用）：报错文案与顺序逐字同旧版，
 * workdir 是否为目录由调用方按同步/async stat 先判好传入。 */
function prepareAddTask(
  task: string,
  opts: AddTaskOptions | undefined,
  workdirOk: boolean,
): { unattended: boolean; mode: string; maxTurns: number } {
  const unattended = opts?.unattended === true;
  const mode = unattended ? "readonly" : (opts?.mode ?? "auto");
  if (!task || typeof task !== "string" || task.trim() === "") throw new TaskError("任务内容不能为空");
  if (task.length > MAX_TASK_CHARS) throw new TaskError("任务过长（超过 8000 字符）");
  if (!["readonly", "auto"].includes(mode)) throw new TaskError("队列任务只允许 readonly 或 auto");
  if (!workdirOk) throw new TaskError("工作目录不存在");
  const maxTurns = opts?.maxTurns ?? 20;
  if (typeof maxTurns !== "number" || !Number.isInteger(maxTurns) || maxTurns < 1) throw new TaskError("--max-turns 必须为正整数");
  return { unattended, mode, maxTurns };
}

/** verify 命令接受核（第 91 批同步/async 共用）：来源判定在外层分同步/async。 */
function acceptAddTaskVerify(
  command: string | null,
  source: string | null,
  opts: AddTaskOptions | undefined,
): { verifyCmd: string | null; skipReason: string | null } {
  if (!command) return { verifyCmd: null, skipReason: null };
  const [accepted, reason] = acceptVerifyCommand(command, source, {
    trustAgents: opts?.trustAgentsVerify ?? false, interactive: false,
  });
  return { verifyCmd: accepted, skipReason: reason };
}

/** @deprecated 第 91 批登记：async 路径改用 addTaskAsync；同步版保留兼容。 */
export function addTask(task: string, opts?: AddTaskOptions): RunState {
  const workdir = opts?.workdir ?? process.cwd();
  const { unattended, mode, maxTurns } = prepareAddTask(
    task, opts, existsSync(workdir) && statSync(workdir).isDirectory());
  const config = opts?.config ?? loadConfig(opts?.home);
  const [command, source] = resolveVerifyOrigin(opts?.verifyCmd ?? null, config, workdir);
  const { verifyCmd, skipReason } = acceptAddTaskVerify(command, source, opts);
  const store = opts?.store ?? taskStore(opts?.home);
  const state = store.create(task, newSessionIdForTask(), workdir, mode, maxTurns, "queued", verifyCmd, { unattended });
  if (opts?.orgId) {
    try {
      markTaskOrg(opts?.home ?? null, state.run_id, opts.orgId);
    } catch (err) {
      throw new TaskError(`任务的组织归属记不下来（${err instanceof Error ? err.message : String(err)}），任务不进队列`);
    }
  }
  if (skipReason) store.update(state.run_id, { verify_result: { skip_reason: skipReason } });
  // 第 2 批 G-P1-10：来源记进任务来源账本（只记 run_id + 来源，不记任务文本）。
  // 记失败直接让派发报错——来源记不下来时这条任务不该悄悄按 local 跑。
  markTaskOrigin(opts?.home ?? null, state.run_id, opts?.origin ?? "local");
  return state;
}

/**
 * addTask 的 async 等价（第 91 批）：校验/verify 接受共用核心，config、
 * AGENTS.md、RunStore 建单/更新、来源/组织账本全走 async 面；报错文案、
 * 落盘字段与同步版逐字一致。同步版保留兼容。
 */
export async function addTaskAsync(task: string, opts?: AddTaskOptions): Promise<RunState> {
  const workdir = opts?.workdir ?? process.cwd();
  let workdirOk = false;
  try { workdirOk = (await statAsync(workdir)).isDirectory(); } catch { workdirOk = false; }
  const { unattended, mode, maxTurns } = prepareAddTask(task, opts, workdirOk);
  const config = opts?.config ?? await loadConfigAsync(opts?.home);
  const [command, source] = await resolveVerifyOriginAsync(opts?.verifyCmd ?? null, config, workdir);
  const { verifyCmd, skipReason } = acceptAddTaskVerify(command, source, opts);
  const store = opts?.store ?? taskStore(opts?.home);
  const state = await store.createAsync(task, newSessionIdForTask(), workdir, mode, maxTurns, "queued", verifyCmd, { unattended });
  if (opts?.orgId) {
    try {
      await markTaskOrgAsync(opts?.home ?? null, state.run_id, opts.orgId);
    } catch (err) {
      throw new TaskError(`任务的组织归属记不下来（${err instanceof Error ? err.message : String(err)}），任务不进队列`);
    }
  }
  if (skipReason) await store.updateAsync(state.run_id, { verify_result: { skip_reason: skipReason } });
  // 来源记失败直接让派发报错，口径同同步版（见 addTask）。
  await markTaskOriginAsync(opts?.home ?? null, state.run_id, opts?.origin ?? "local");
  return state;
}

function newSessionIdForTask(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${randomBytes(2).toString("hex")}`;
}

export function cancelTask(runId: string, store?: RunStore): RunState {
  const s = store ?? taskStore();
  const state = s.markStale(runId);
  if (state.status === "running" || state.status === "awaiting_approval") {
    throw new TaskError(`任务正在运行（${state.status}），不能取消`);
  }
  if (state.status === "queued") return s.setStatus(runId, "failed", { error: "已取消" });
  throw new TaskError(`任务当前状态为 ${state.status}，不能取消`);
}

/** @deprecated 第 91 批登记：async 路径改用 listTasksAsync；同步版保留兼容。 */
export function listTasks(store?: RunStore): RunState[] {
  const s = store ?? taskStore();
  const result: RunState[] = [];
  for (const state of s.list()) {
    try { result.push(s.markStale(state.run_id)); } catch { result.push(state); }
  }
  return result;
}

/** listTasks 的 async 等价（第 91 批）：顺序、markStale 失败回退原状态口径同同步版。 */
export async function listTasksAsync(store?: RunStore): Promise<RunState[]> {
  const s = store ?? taskStore();
  const result: RunState[] = [];
  for (const state of await s.listAsync()) {
    try { result.push(await s.markStaleAsync(state.run_id)); } catch { result.push(state); }
  }
  return result;
}

/**
 * 第 71 批：queued 任务数（dispatch_task 队列上限的入队前检查用，
 * 与 addTask 同一 home 解析）。此前无现成计数 API。走 listTasks
 * 全扫（与 workerOnce 同口径）；dispatch 本身被预算闸限频，
 * 全扫成本可接受。只数 queued，running / awaiting_approval
 * 已被认领、不占排队位。
 */
/** @deprecated 第 102 批登记：async 路径改用 countQueuedTasksAsync；同步版保留兼容。 */
export function countQueuedTasks(home?: string): number {
  return listTasks(taskStore(home)).filter((s) => s.status === "queued").length;
}

/** countQueuedTasks 的 async 等价（第 102 批）：同 home 解析、同全扫口径。 */
export async function countQueuedTasksAsync(home?: string): Promise<number> {
  return (await listTasksAsync(taskStore(home))).filter((s) => s.status === "queued").length;
}

/** @deprecated 第 100 批登记：async 路径改用 showTaskAsync；同步版保留兼容。 */
export function showTask(runId: string, store?: RunStore, eventLimit = 20): [RunState, Record<string, unknown>[]] {
  const s = store ?? taskStore();
  const state = s.markStale(runId);
  // 第 48 批：走 RunStore.readEvents（runId 校验+软链拒绝），
  // 不再自拼 baseDir/runId/events.jsonl。
  const events = s.readEvents(runId).slice(-eventLimit);
  return [state, events];
}

/** showTask 的 async 等价（第 100 批）：markStale/readEvents 走 Async 面。 */
export async function showTaskAsync(runId: string, store?: RunStore, eventLimit = 20): Promise<[RunState, Record<string, unknown>[]]> {
  const s = store ?? taskStore();
  const state = await s.markStaleAsync(runId);
  const events = (await s.readEventsAsync(runId)).slice(-eventLimit);
  return [state, events];
}

/**
 * NO_REPLY 静默收敛（与 Heartbeat / 晨间简报同款约定）：任务收尾在末尾输出
 * NO_REPLY，即“无须打扰用户”。runOne 不写收件箱、不回邮件，workerOnce
 * 不推 Bot 通知；运行记录本身照常留（证据链不断）。等待审批的任务不适用
 * ——审批本身就是待办，仍须写收件箱让人看到。
 */
export function isNoReplyReply(output: unknown): boolean {
  if (typeof output !== "string") return false;
  // 运行记录会在模型回复后追加 "----" 开头的统计行（用时/轮次/花费……）：
  // 只看模型回复本身，NO_REPLY 须是模型回复的最后一行。
  const lines = output.split("\n");
  const body: string[] = [];
  for (const line of lines) {
    if (line.trim() === "----") break;
    body.push(line.trim());
  }
  const nonEmpty = body.filter(Boolean);
  return nonEmpty.length > 0 && nonEmpty[nonEmpty.length - 1] === "NO_REPLY";
}

/**
 * inbox 压缩（第 58 批状态账本保留）：unread 全留（非终态永不
 * 删），read 按行序只留最新 keep 条，默认 1000，机主可调
 * NYRA_LIMIT_INBOX_READ_KEEP（下限钳 10）；坏行/非对象行原样
 * 保留。append 写后自动触发须能删的 read 行攒够
 * max(10, keep/10) 才真重写，防每次追加全量重写；显式
 * compactInbox 能删就压；markInboxRead 本就整本重写，顺手按
 * keep 精确裁剪（语义不变：仍把全部 unread 标 read 并返回
 * 标了几条，无 unread 时返回 0 且不重写）。调用方须已持 inbox
 * 锁；重写原子写 sync 档 0600。文件不存在/是符号链接时不动
 * （与 loadInbox/markInboxRead 既有口径一致，append 另行抛错）。
 */
function compactInboxLocked(
  h: string,
  opts: { force: boolean; markAllRead?: boolean },
): { removed: number; counted: number } {
  const path = join(h, INBOX_NAME);
  if (!existsSync(path) || lstatSync(path).isSymbolicLink()) return { removed: 0, counted: 0 };
  const plan = planCompactInbox(readFileSync(path, "utf-8"), opts);
  if (plan.writeText !== null) {
    atomicWriteFileSync(path, plan.writeText, { durability: "sync", mode: 0o600 });
    privateChmod(path, 0o600);
  }
  return { removed: plan.removed, counted: plan.counted };
}

/** compactInboxLocked 的 async 等价（第 98 批）：同一把 inbox 锁内调用，
 * 不存在/符号链接不动、计划核共用、重写走 atomicWriteFileAsync sync 档。 */
async function compactInboxLockedAsync(
  h: string,
  opts: { force: boolean; markAllRead?: boolean },
): Promise<{ removed: number; counted: number }> {
  const path = join(h, INBOX_NAME);
  let raw: string;
  try {
    if ((await lstatAsync(path)).isSymbolicLink()) return { removed: 0, counted: 0 };
    raw = await readFileAsync(path, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { removed: 0, counted: 0 };
    throw err;
  }
  const plan = planCompactInbox(raw, opts);
  if (plan.writeText !== null) {
    await atomicWriteFileAsync(path, plan.writeText, { durability: "sync", mode: 0o600 });
    await privateChmodAsync(path, 0o600);
  }
  return { removed: plan.removed, counted: plan.counted };
}

/** inbox 压缩计划核（第 98 批抽出，sync/async 共用）：保留/裁剪/计数口径
 * 逐字一致；writeText 为 null 表示不重写。 */
function planCompactInbox(
  raw: string,
  opts: { force: boolean; markAllRead?: boolean },
): { removed: number; counted: number; writeText: string | null } {
  const keep = limitFromEnv("INBOX_READ_KEEP", 1000, 10, 10_000_000);
  const lines = raw.split("\n");
  const out: (string | null)[] = [];
  const readIndexes: number[] = [];
  let counted = 0;
  lines.forEach((line) => {
    const t = line.trim();
    if (!t) return;
    let item: unknown;
    try {
      item = JSON.parse(t);
    } catch {
      out.push(line); // 坏行原样保留
      return;
    }
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      // 非对象行原样保留；数组行 loadInbox 当 unread 计，markRead
      // 旧口径同样计数但 read 标不进 JSON——计数口径保持不变。
      if (opts.markAllRead && Array.isArray(item)) counted += 1;
      out.push(line);
      return;
    }
    const rec = item as Record<string, unknown>;
    if (!rec["read"] && opts.markAllRead) {
      counted += 1;
      rec["read"] = true;
      readIndexes.push(out.length);
      out.push(JSON.stringify(rec));
    } else if (rec["read"]) {
      readIndexes.push(out.length);
      out.push(line);
    } else {
      out.push(line); // unread 全留
    }
  });
  if (opts.markAllRead && counted === 0) return { removed: 0, counted: 0, writeText: null };
  const excess = readIndexes.length - keep;
  const removed = Math.max(0, excess);
  if (!opts.force && !opts.markAllRead && removed < Math.max(10, Math.ceil(keep / 10))) {
    return { removed: 0, counted, writeText: null };
  }
  if (removed > 0) {
    for (const index of readIndexes.slice(0, excess)) out[index] = null;
  }
  const kept = out.filter((line): line is string => line !== null);
  return {
    removed,
    counted,
    writeText: removed > 0 || counted > 0 ? (kept.length ? kept.join("\n") + "\n" : "") : null,
  };
}

/** 显式压缩 inbox（与 append/markRead 同一把 inbox 锁）。返回删掉的 read 行数。 */
export function compactInbox(home?: string): number {
  const h = nyraHome(home);
  mkdirSync(h, { recursive: true });
  privateChmod(h, 0o700); // 锁目录创建不能把 home 权限放宽（与 append 同口径）
  return withFileLock(h, "inbox", () => compactInboxLocked(h, { force: true }).removed, { label: "inbox 账本" });
}

/** appendInbox 的结果（第 59 批）：超限拒绝也明示，不静默。 */
export interface InboxAppendResult {
  /** true=新条目已作为 unread 落盘；false=未读达上限被拒（见 overflow 审计行）。 */
  appended: boolean;
  /** 本次之后账本里的 unread 条数（拒绝时为拒绝前的条数，不含 overflow 行）。 */
  unread: number;
  /** 本次生效的未读上限（NYRA_LIMIT_INBOX_UNREAD_MAX）。 */
  limit: number;
  /** 账本内现存 overflow 审计行数（含本次；read 保留压缩可能裁掉更旧的）。 */
  overflowTotal: number;
}

/**
 * 往 inbox 追加一条 unread（第 59 批未读上限）：
 * - 上限 NYRA_LIMIT_INBOX_UNREAD_MAX（默认 1000，钳 [10,1e7]），
 *   锁内先数 unread 再追加，多进程不超发；
 * - 超限不删旧 unread、也不静默丢新条目：新条目不进 unread，
 *   改在账本内追加一条 read=true 的 inbox_overflow 审计行，保
 *   原 run_id/原 status/摘要，并 stderr 警告、返回值
 *   appended=false 明示拒绝。计数可见：返回值 overflowTotal、
 *   formatUnreadInbox 尾行、账本内 overflow 行本身；
 * - 为什么不抛错：inbox 是通知账不是主记录（任务结果在 run
 *   记录里），append 多在任务跑完后调用（runOne/briefing 等
 *   未包 try），抛错会把已完成的主流程打成失败；明示拒绝 +
 *   审计行与现有语义最贴合。overflow 行 read=true 不占未读
 *   名额，其总量受 read 保留压缩（58 批）界定，不无界涨。
 * unread 计数口径与 loadInbox 一致：可解析的非 null 对象
 * （含数组行）且 read 为假；坏行不计、原样保留。
 * @deprecated 第 98 批登记：async 路径改用 appendInboxAsync；同步版保留兼容。
 */
export function appendInbox(runId: string, status: string, summary: string, home?: string): InboxAppendResult {
  const h = nyraHome(home);
  mkdirSync(h, { recursive: true });
  privateChmod(h, 0o700);
  const limit = inboxUnreadMax();
  // 第 58 批：追加与压缩同锁，多进程追加/markRead/压缩不互相覆盖。
  // 第 59 批：计数与追加/拒绝同锁，超限判定不竞态。
  return withFileLock(h, "inbox", () => {
    const path = join(h, INBOX_NAME);
    if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new TaskError("inbox 不能是符号链接");
    const { unread, overflowTotal: overflowBefore, rejected, entry } = planInboxAppend(
      existsSync(path) ? readFileSync(path, "utf-8") : "", runId, status, summary, limit,
    );
    let overflowTotal = overflowBefore;
    const fd = openSync(path, "a", 0o600);
    try {
      privateChmod(path, 0o600);
      writeSync(fd, JSON.stringify(entry) + "\n", null, "utf-8");
      fsyncSync(fd);
    } finally { closeSync(fd); }
    if (rejected) {
      overflowTotal += 1;
      process.stderr.write(`警告：inbox 未读已达上限 ${limit}（NYRA_LIMIT_INBOX_UNREAD_MAX 可调），新条目 ${runId}/${status} 被拒，未进未读；原条目信息已记入账本 inbox_overflow 审计行（现存 ${overflowTotal} 条），旧未读不删。请先处理/标记已读再等新通知。\n`);
    }
    try {
      compactInboxLocked(h, { force: false });
    } catch (err) {
      process.stderr.write(`警告：inbox 压缩失败（${INBOX_NAME}）：${err instanceof Error ? err.message : String(err)}；新条目已落盘，账本暂未压缩。\n`);
    }
    return { appended: !rejected, unread: rejected ? unread : unread + 1, limit, overflowTotal };
  }, { label: "inbox 账本" });
}

/** inbox 追加计划核（第 98 批抽出，sync/async 共用）：unread/overflow
 * 计数、超限判定与条目形状逐字一致。 */
function planInboxAppend(
  raw: string,
  runId: string,
  status: string,
  summary: string,
  limit: number,
): { unread: number; overflowTotal: number; rejected: boolean; entry: Record<string, unknown> } {
  let unread = 0;
  let overflowTotal = 0;
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const item = JSON.parse(line) as Record<string, unknown>;
      if (typeof item !== "object" || item === null) continue;
      if (item["status"] === "inbox_overflow") overflowTotal += 1;
      if (!item["read"]) unread += 1;
    } catch { continue; }
  }
  const rejected = unread >= limit;
  const entry = rejected
    ? {
        run_id: runId,
        status: "inbox_overflow",
        summary: `未读已达上限 ${limit}，新条目被拒（原状态 ${status}）：${String(summary).slice(0, 160)}`,
        read: true,
        at: nowIso(),
        overflow: { limit, unread, rejected_status: status },
      }
    : { run_id: runId, status, summary: String(summary).slice(0, 200), read: false, at: nowIso() };
  return { unread, overflowTotal, rejected, entry };
}

/**
 * appendInbox 的 async 等价（第 98 批）：同一把 inbox 锁整段、计划核
 * 共用、追加 fsync/压缩/警告文案逐字一致，IO 走 fs/promises。
 * 补齐 briefing 交付的 async 收件箱段。
 */
export async function appendInboxAsync(runId: string, status: string, summary: string, home?: string): Promise<InboxAppendResult> {
  const h = nyraHome(home);
  await mkdirAsync(h, { recursive: true });
  await privateChmodAsync(h, 0o700);
  const limit = inboxUnreadMax();
  return withFileLockAsync(h, "inbox", async () => {
    const path = join(h, INBOX_NAME);
    let raw = "";
    try {
      if ((await lstatAsync(path)).isSymbolicLink()) throw new TaskError("inbox 不能是符号链接");
      raw = await readFileAsync(path, "utf-8");
    } catch (err) {
      if (err instanceof TaskError) throw err;
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
    }
    const plan = planInboxAppend(raw, runId, status, summary, limit);
    let overflowTotal = plan.overflowTotal;
    const fh = await openAsync(path, "a", 0o600);
    try {
      await privateChmodAsync(path, 0o600);
      await fh.appendFile(JSON.stringify(plan.entry) + "\n", "utf-8");
      await fh.sync();
    } finally { await fh.close(); }
    if (plan.rejected) {
      overflowTotal += 1;
      process.stderr.write(`警告：inbox 未读已达上限 ${limit}（NYRA_LIMIT_INBOX_UNREAD_MAX 可调），新条目 ${runId}/${status} 被拒，未进未读；原条目信息已记入账本 inbox_overflow 审计行（现存 ${overflowTotal} 条），旧未读不删。请先处理/标记已读再等新通知。\n`);
    }
    try {
      await compactInboxLockedAsync(h, { force: false });
    } catch (err) {
      process.stderr.write(`警告：inbox 压缩失败（${INBOX_NAME}）：${err instanceof Error ? err.message : String(err)}；新条目已落盘，账本暂未压缩。\n`);
    }
    return { appended: !plan.rejected, unread: plan.rejected ? plan.unread : plan.unread + 1, limit, overflowTotal };
  }, { label: "inbox 账本" });
}

export function loadInbox(home?: string, unreadOnly = false): Record<string, unknown>[] {
  const path = join(nyraHome(home), INBOX_NAME);
  if (!existsSync(path) || lstatSync(path).isSymbolicLink()) return [];
  const items: Record<string, unknown>[] = [];
  for (const line of readFileSync(path, "utf-8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const item = JSON.parse(line) as Record<string, unknown>;
      if (typeof item === "object" && item !== null && (!unreadOnly || !item["read"])) items.push(item);
    } catch { continue; }
  }
  return items;
}

export function markInboxRead(home?: string): number {
  const h = nyraHome(home);
  mkdirSync(h, { recursive: true });
  privateChmod(h, 0o700); // 锁目录创建不能把 home 权限放宽（与 append 同口径）
  // 第 58 批：读-标-重写（含 read 保留裁剪、坏行原样保留）同锁；
  // 语义不变：全部 unread 标 read、返回标了几条、无 unread 返回 0。
  return withFileLock(h, "inbox",
    () => compactInboxLocked(h, { force: true, markAllRead: true }).counted,
    { label: "inbox 账本" });
}

export function formatUnreadInbox(home?: string): string {
  const all = loadInbox(home);
  const items = all.filter((item) => !item["read"]);
  if (!items.length) return "";
  const lines = [t("inbox.title", { n: items.length })];
  for (const item of items) lines.push(`- ${item["run_id"]}  ${item["status"]}  ${item["summary"] ?? ""}`);
  // 第 59 批：超限被拒计数在未读列表尾行可见，不只躺在审计行里。
  const overflow = all.filter((item) => item["status"] === "inbox_overflow").length;
  if (overflow > 0) {
    lines.push(`- （另有 ${overflow} 条通知因未读上限被拒，详情见 inbox 账本 inbox_overflow 行；标记已读后新通知恢复入账）`);
  }
  return lines.join("\n");
}

function deferApproval(tool: string, summary: string): never {
  throw new ApprovalRequired(tool, summary);
}

export function buildProvider(config?: Record<string, unknown> | null | undefined, home?: string): [Provider, Record<string, unknown>] {
  const cfg = config ?? loadConfig(home);
  const profile = resolveProfile(null, cfg);
  const resolved = resolveProvider({ home: home ?? resolveHome(), config: cfg, providerName: profile.provider, model: profile.model ?? undefined });
  const provider = new Provider(resolved);
  if (!provider.hasCredentials()) throw new TaskError("当前模型没有可用凭证");
  return [provider, cfg];
}

export async function runOne(
  state: RunState,
  opts: { store: RunStore; provider: Provider; config?: Record<string, unknown> | null | undefined; resume?: boolean; interactive?: boolean; approveFn?: ((tool: string, summary: string, details?: Record<string, unknown>) => Promise<boolean | "always"> | boolean | "always") | null; home?: string | undefined; quietInbox?: boolean; disabledTools?: string[] | undefined; maxCostUsd?: number | null | undefined; pricing?: import("./cost.ts").Pricing | null | undefined },
): Promise<[RunState, string]> {
  const [timeout, retries] = resolveVerifySettings(null, null, opts.config ?? null);
  const messages = loadSession(state.session_id, opts.home) ?? [];
  const defer = opts.approveFn !== undefined && opts.approveFn !== null ? opts.approveFn : (!opts.interactive ? deferApproval : null);
  const { RunRecorder } = await import("./runs.ts");
  // 第 2 批 G-P1-10：任务来源——起 Agent 前读来源账本传给 Agent；没记过
  // 按 local 处理（老任务没有来源记录）。第 52 批 C 区：账本损坏等读
  // 失败由 readTaskOrigin fail-closed 成 peer，这里不再兜底成 local。
  // 对方身份名用默认 mcp-peer（来源账本只记来源不记人名）。
  const taskOrigin = readTaskOrigin(opts.home ?? null, state.run_id);
  const agent = await Agent.createAsync(opts.provider, {
    workdir: state.workdir, mode: state.mode, maxTurns: state.max_turns,
    // 缺口 8：运行记录里记了 unattended 的任务，Agent 同样以无人值守跑
    //（只读锁定 + 写操作工具层直接拒绝）；队列任务与人工运行不设。
    unattended: state.unattended === true,
    origin: taskOrigin ?? "local",
    // 第 52 批 C 区：调用方额外禁用的工具（MCP answer_question 禁
    // 私人读工具用）；不传时行为与以前一致。
    ...(opts.disabledTools ? { disabledTools: opts.disabledTools } : {}),
    sessionId: state.session_id, messages,
    interactive: defer !== null ? true : (opts.interactive ?? false),
    approveFn: defer ?? undefined, skillsDirs: [], home: opts.home,
    // 第 70 批：调用方显式传成本硬顶/单价才接（answer_question 用）；
    // workerOnce 等不传行为不变。队列任务是否该守 max_cost 另行登记。
    ...(opts.maxCostUsd !== undefined ? { maxCostUsd: opts.maxCostUsd } : {}),
    ...(opts.pricing !== undefined ? { pricing: opts.pricing } : {}),
    // 缺口 10：队列任务同样过独立审查（审查模型从配置解析）。
    reviewerModel: resolveReviewerModel(opts.config ?? {}).model,
  });
  const recorder = new RunRecorder(opts.store, agent, state.task, {
    state, verifyTimeout: timeout, verifyRetries: retries,
  });
  try {
    const output = await recorder.run(state.task);
    const final = opts.store.load(recorder.runId);
    // 缺口 8：巡查自己管汇报（按汇报条件写收件箱），runOne 的默认收件箱
    // 入口会打扰人（没发现也记一条），quietInbox 时跳过。
    // NO_REPLY：模型明确说无须打扰，收件箱与邮件回信都跳过（运行记录照常留）。
    const silent = isNoReplyReply(output);
    if (!opts.quietInbox && !silent) await appendInboxAsync(final.run_id, final.status, output, opts.home);
    // 缺口 22：邮件任务跑完回信（只回白名单发件人、只回原线程、一次一封；
    // 回信失败不破坏任务结果，只记 stderr）。
    if (!silent) {
      try {
        const { replyMailResultForRun } = await import("./mailInbox.ts");
        await replyMailResultForRun(final.run_id, final.status, output, { home: opts.home });
      } catch (err: unknown) {
        process.stderr.write(`邮件入口：回信失败：${err instanceof Error ? err.message : String(err)}\n`);
      }
    }
    return [final, output];
  } catch (err: unknown) {
    if (err instanceof ApprovalRequired) {
      const final = opts.store.load(recorder.runId);
      const pending = (final.pending_approval ?? {}) as Record<string, unknown>;
      const note = `等待审批：${pending["tool"] ?? ""}`;
      if (!opts.quietInbox) await appendInboxAsync(final.run_id, "awaiting_approval", note, opts.home);
      return [final, note];
    }
    throw err;
  }
}

export async function workerOnce(opts?: { store?: RunStore; provider?: Provider; config?: Record<string, unknown> | null; home?: string; onTaskResult?: ((result: { name: string; status: string; summary: string }) => Promise<void> | void) | undefined }): Promise<[RunState, string][]> {
  const store = opts?.store ?? taskStore(opts?.home);
  const provider = opts?.provider ?? buildProvider(opts?.config, opts?.home)[0];
  const processed: [RunState, string][] = [];
  const attempted = new Set<string>();
  for (;;) {
    const queued = listTasks(store).filter((s) => s.status === "queued" && !attempted.has(s.run_id)).reverse();
    if (!queued.length) break;
    attempted.add(queued[0]!.run_id);
    let state: RunState;
    try {
      // CAS 认领：两个 worker 同时扫到同一条 queued 时只有一个抢到，
      // 抢不到的跳过（不双执行、也不让整轮 worker 崩掉）。
      state = claimTaskCas(store, queued[0]!.run_id);
    } catch (err) {
      if (err instanceof TaskError) continue;
      throw err;
    }
    const [final, output] = await runOne(state, { store, provider, config: opts?.config, interactive: false, home: opts?.home });
    processed.push([final, output]);
    // NO_REPLY：模型明确说无须打扰，Bot 通知也跳过。
    if (opts?.onTaskResult && !isNoReplyReply(output)) {
      try {
        // 队列任务没有人名，用 run_id 当标识，摘要放任务正文前 120 字。
        await opts.onTaskResult({ name: final.run_id, status: final.status, summary: final.task.replace(/\n/g, " ").slice(0, 120) });
      } catch { /* 推送失败不破坏任务结果 */ }
    }
  }
  return processed;
}

export async function approveTask(runId: string, opts?: { store?: RunStore; provider?: Provider; config?: Record<string, unknown> | null; home?: string }): Promise<[RunState, string]> {
  const store = opts?.store ?? taskStore(opts?.home);
  // 先建 provider：没凭证时在认领前就报错，不把任务卡在 running。
  const provider = opts?.provider ?? buildProvider(opts?.config, opts?.home)[0];
  // CAS 认领（第 45 批）：校验 awaiting_approval、备续跑、清待批、
  // 置 running 全在同一临界区（prepareResume 是同步的）；两个人同时
  // 批准同一条时只有一个进得去，另一个看到 running 报错，不双执行。
  const [next, messages, count] = withFileLock(dirname(store.baseDir), "task-claim", () => {
    const state = store.markStale(runId);
    if (state.status !== "awaiting_approval") throw new TaskError(`只能批准处于 awaiting_approval 的任务，当前状态为 ${state.status}`);
    const prepared = prepareResume(store, runId, { home: opts?.home });
    store.update(runId, { pending_approval: null });
    store.claim(runId);
    return prepared;
  }, { label: "任务认领" });
  const [timeout, retries] = resolveVerifySettings(null, null, opts?.config ?? null);
  const { RunRecorder } = await import("./runs.ts");
  const agent = await Agent.createAsync(provider, {
    workdir: next.workdir, mode: next.mode, maxTurns: next.max_turns,
    sessionId: next.session_id, messages, interactive: true, skillsDirs: [], home: opts?.home,
    // 缺口 10：批复后继续跑同样过独立审查。
    reviewerModel: resolveReviewerModel(opts?.config ?? {}).model,
  });
  const recorder = new RunRecorder(store, agent, next.task, {
    state: next, interruptedToolCalls: count, verifyTimeout: timeout, verifyRetries: retries,
  });
  const output = await recorder.run(next.task);
  const final = store.load(recorder.runId);
  await appendInboxAsync(final.run_id, final.status, output, opts?.home);
  // 缺口 22：邮件任务跑完回信（同 runOne：批复后跑完才回，等待审批时不回）。
  try {
    const { replyMailResultForRun } = await import("./mailInbox.ts");
    await replyMailResultForRun(final.run_id, final.status, output, { home: opts?.home });
  } catch (err: unknown) {
    process.stderr.write(`邮件入口：回信失败：${err instanceof Error ? err.message : String(err)}\n`);
  }
  return [final, output];
}

export async function handleTask(argv: string[], workdir: string): Promise<number> {
  if (!argv.length) { process.stdout.write("用法：nyra task <add|list|show|cancel|worker|approve> [选项]\n"); return 2; }
  const action = argv[0];
  const store = taskStore();

  if (action === "add") {
    const task = argv[1] ?? "";
    let wd = workdir; let verify: string | null = null; let mode = "auto";
    let maxTurns: number | null = null; let trust = false;
    for (let i = 2; i < argv.length; i++) {
      if (argv[i] === "--workdir") wd = argv[++i] ?? process.cwd();
      else if (argv[i] === "--verify") verify = argv[++i] ?? null;
      else if (argv[i] === "--mode") mode = argv[++i] ?? "auto";
      else if (argv[i] === "--max-turns") maxTurns = parseInt(argv[++i] ?? "", 10);
      else if (argv[i] === "--trust-agents-verify") trust = true;
    }
    const config = loadConfig();
    const turns = maxTurns ?? (typeof config["max_turns"] === "number" ? config["max_turns"] : 20);
    try {
      const state = await addTaskAsync(task, { workdir: wd, mode, verifyCmd: verify, maxTurns: turns, store, config, trustAgentsVerify: trust });
      const skip = (state.verify_result as Record<string, unknown> | null)?.["skip_reason"] as string | undefined;
      if (skip) process.stderr.write(`注意：${skip}\n`);
      process.stdout.write(state.run_id + "\n");
      return 0;
    } catch (err: unknown) {
      process.stderr.write(`错误：${err instanceof Error ? err.message : String(err)}\n`);
      return 2;
    }
  }

  if (action === "list") {
    for (const state of listTasks(store)) {
      const preview = state.task.replace(/\n/g, " ").slice(0, 60);
      process.stdout.write(`${state.run_id}  ${state.status}  ${preview}\n`);
    }
    return 0;
  }

  if (action === "show") {
    try {
      const [state, events] = await showTaskAsync(argv[1] ?? "", store);
      process.stdout.write(JSON.stringify({ state, events }, null, 2) + "\n");
      return 0;
    } catch (err: unknown) {
      process.stderr.write(`错误：${err instanceof Error ? err.message : String(err)}\n`);
      return 2;
    }
  }

  if (action === "cancel") {
    try {
      cancelTask(argv[1] ?? "", store);
      process.stdout.write(`已取消 ${argv[1]}\n`);
      return 0;
    } catch (err: unknown) {
      process.stderr.write(`错误：${err instanceof Error ? err.message : String(err)}\n`);
      return 2;
    }
  }

  if (action === "worker") {
    const once = argv.includes("--once");
    const intervalIdx = argv.indexOf("--interval");
    const interval = intervalIdx >= 0 ? parseFloat(argv[intervalIdx + 1] ?? "") : 2.0;
    const lock = new WorkerLock(join(store.baseDir, WORKER_LOCK));
    if (!lock.acquire()) { process.stderr.write("错误：已有 worker 在运行\n"); return 1; }
    try {
      for (;;) {
        try {
          const [provider, config] = buildProvider();
          // Phase 3：队列任务结果推送（Bot notifier；没开时返回 null，不推）。
          let taskNotifier: import("./bot/index.ts").BotNotifier | null = null;
          try {
            const { buildNotifierFromConfigAsync } = await import("./bot/index.ts");
            taskNotifier = await buildNotifierFromConfigAsync(resolveHome(), config ?? loadConfig());
          } catch { /* notifier 建不起来就不推，不破坏 worker */ }
          // 第 44 批：回调 async await 推送（同 cli.ts 口径，失败审计在 notifier 内记）。
          const processed = await workerOnce({ store, provider, config, onTaskResult: taskNotifier ? async (r) => { await taskNotifier!.notifyTaskResult(r); } : undefined });
          for (const [final, output] of processed) {
            process.stdout.write(`${final.run_id}  ${final.status}  ${String(output).split("\n")[0]!.slice(0, 80)}\n`);
          }
        } catch (err: unknown) {
          process.stderr.write(`错误：${err instanceof Error ? err.message : String(err)}\n`);
          if (once) return 1;
        }
        if (once) return 0;
        await new Promise((r) => setTimeout(r, interval * 1000));
      }
    } finally {
      lock.release();
    }
  }

  if (action === "approve") {
    try {
      const [final, output] = await approveTask(argv[1] ?? "", { store });
      process.stdout.write(output + "\n");
      return final.status !== "verify_failed" ? 0 : 4;
    } catch (err: unknown) {
      process.stderr.write(`错误：${err instanceof Error ? err.message : String(err)}\n`);
      return 2;
    }
  }

  process.stderr.write(`错误：未知子命令 task ${action}\n`);
  return 2;
}
