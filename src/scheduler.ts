// src/scheduler.ts — 定时任务，与 Python 版 nyra/scheduler.py 同语义。
// schedule.json 原子写；损坏文件先备份成 .corrupt-<时间戳> 再跳过。
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, rmSync, writeSync, fsyncSync } from "node:fs";
import { renameRetrySync } from "./leafLock.ts";
import { copyCorruptIfUnchangedSync, fileFingerprintSync } from "./corruptBackup.ts";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { SOUL_AGENT_ID_RE } from "./soul.ts";
import { enqueueAutomationResultsAsync } from "./reviewQueue.ts";
import { recordStandaloneEvent } from "./runs.ts";
import { scheduleCoalescedFsyncAsync } from "./fsyncCoalesce.ts";
import { isPidAlive, withFileLock } from "./fileLock.ts";
import { assertNotSymlink } from "./pathGuard.ts";
import { limitFromEnv, appendLedgerLine, readLedgerAllLines, rotateLedgerIfNeeded } from "./resourceLimits.ts";
import { awaitSettled, isCancelError, raceWithSignal } from "./cancel.ts";

export class ScheduleError extends Error {
  constructor(message: string) { super(message); this.name = "ScheduleError"; }
}

export interface ScheduleTask {
  name: string;
  prompt: string;
  every_seconds?: number | null;
  at?: string | null;
  enabled?: boolean;
  workdir?: string | null;
  /** 缺口 42 第三批：任务归属的 Bot（Soul 身份）。指定时守护进程把任务跑在
   *  该 Bot 的电脑 workspace 里（没接电脑时回退到 workdir）；不指定（null）
   *  时行为与以前一致。 */
  agent?: string | null;
  mode?: string;
  max_turns?: number;
  /**
   * Mika P8：任务从哪个会话派出来的（会话 id）。跑完后结果要回到这个
   * 会话——本批先做记录与回执（schedule-returns.jsonl），不做跨端推送；
   * 推送是 hub 传输层的事。不指定（null）时行为与以前一致。
   */
  conversation_id?: string | null;
  last_run?: string | null;
  last_status?: string | null;
  last_summary?: string | null;
  /**
   * 第 45 批认领标记：到期任务执行前先在锁内落 last_run + claim_pid/
   * claim_at/claim_token 再跑（跨进程不重复派发）；跑完合并结果时清掉。
   * 普通任务没有这三个字段，形状不变；认领进程死了（pid 不活）或认领
   * 超过 24 小时，任务到期时可被重新认领（崩溃不永久卡死）。
   */
  claim_pid?: number | null;
  claim_at?: string | null;
  claim_token?: string | null;
}

export interface ScheduleData { tasks: ScheduleTask[]; }

export function schedulePath(home?: string): string {
  const h = home ?? process.env["NYRA_HOME"] ?? join(process.env["HOME"] ?? "", ".nyra");
  return join(h, "schedule.json");
}

const AT_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validateTask(task: Record<string, unknown>, opts?: { clampMaxTurns?: boolean }): ScheduleTask {
  if (typeof task["name"] !== "string" || !task["name"].trim() || task["name"].trim().length > 100) {
    throw new ScheduleError("定时任务名不能为空且不超过 100 字符");
  }
  if (typeof task["prompt"] !== "string" || !task["prompt"].trim() || task["prompt"].length > MAX_TASK_CHARS) {
    throw new ScheduleError("定时任务内容不能为空且不超过 8000 字符");
  }
  const every = task["every_seconds"];
  const at = task["at"];
  if (every === null || every === undefined) {
    if (typeof at !== "string" || !AT_RE.test(at)) throw new ScheduleError("--at 必须是 HH:MM（24 小时制）");
  } else {
    if (typeof every !== "number" || !Number.isInteger(every) || every < 60) {
      throw new ScheduleError("--every 必须是不小于 60 的整数秒数");
    }
  }
  if (task["workdir"] !== null && task["workdir"] !== undefined && typeof task["workdir"] !== "string") {
    throw new ScheduleError("工作目录无效");
  }
  const mode = (task["mode"] as string) ?? "auto";
  if (!["readonly", "auto"].includes(mode)) throw new ScheduleError("定时任务只允许 readonly 或 auto");
  let maxTurns = (task["max_turns"] as number) ?? 20;
  // 第 55 批：max_turns 有上限（默认 100），防一条定时任务无界烧轮次。
  // 新增严格拒绝；存量文件 load 时钳到上限保留任务，不因新上限丢任务。
  const maxTurnsCap = limitFromEnv("SCHEDULE_TASK_MAX_TURNS", 100, 1, 1000);
  if (typeof maxTurns !== "number" || !Number.isInteger(maxTurns) || maxTurns < 1 || maxTurns > maxTurnsCap) {
    if (opts?.clampMaxTurns && typeof maxTurns === "number" && Number.isInteger(maxTurns) && maxTurns > maxTurnsCap) {
      maxTurns = maxTurnsCap;
    } else {
      throw new ScheduleError(`--max-turns 必须是 1–${maxTurnsCap} 的整数`);
    }
  }
  // 缺口 42 第三批：agent 与 BotPolicy 的 agent 同口径（soul.ts 的
  // SOUL_AGENT_ID_RE：小写字母开头，小写字母/数字/_/-，最长 32 字）。
  // 旧文件里没这个字段时为 null，不指定 agent 的任务行为不变。
  const agent = (task["agent"] as string | null | undefined) ?? null;
  if (agent !== null && (typeof agent !== "string" || !SOUL_AGENT_ID_RE.test(agent))) {
    throw new ScheduleError("--agent 必须是小写字母开头的 agent id（小写字母/数字/_/-，最长 32 字）");
  }
  // Mika P8：conversation_id 是会话 id（字符串，不超过 200 字符）；旧文件
  // 里没这个字段时为 null，不指定时行为不变。
  const conversationId = (task["conversation_id"] as string | null | undefined) ?? null;
  if (conversationId !== null && (typeof conversationId !== "string" || !conversationId.trim() || conversationId.length > 200)) {
    throw new ScheduleError("--conversation-id 必须是不超过 200 字符的会话 id");
  }
  return {
    name: task["name"].trim(), prompt: task["prompt"],
    every_seconds: every === null || every === undefined ? null : every,
    at: (at as string | null | undefined) ?? null,
    enabled: task["enabled"] !== false,
    workdir: (task["workdir"] as string | null) ?? null,
    agent,
    conversation_id: conversationId,
    mode, max_turns: maxTurns,
    last_run: (task["last_run"] as string | null) ?? null,
    last_status: (task["last_status"] as string | null) ?? null,
    last_summary: (task["last_summary"] as string | null) ?? null,
    // 认领标记只在文件里真有时才保留（普通任务形状不变）；类型不对
    // 按没有认领处理，不让一条坏标记把整条任务判无效。
    ...(typeof task["claim_pid"] === "number" && Number.isInteger(task["claim_pid"]) && task["claim_pid"] > 0
      ? { claim_pid: task["claim_pid"] } : {}),
    ...(typeof task["claim_at"] === "string" && task["claim_at"] ? { claim_at: task["claim_at"] } : {}),
    ...(typeof task["claim_token"] === "string" && task["claim_token"] ? { claim_token: task["claim_token"] } : {}),
  };
}

const MAX_TASK_CHARS = 8000;

function backupCorrupt(path: string, fp: string): void {
  try {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    copyCorruptIfUnchangedSync(path, `${path}.corrupt-${stamp}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp);
  } catch { /* ignore */ }
}

export function loadSchedule(path?: string): ScheduleData {
  const p = path ?? schedulePath();
  if (!existsSync(p)) return { tasks: [] };
  let raw: unknown;
  const fp = fileFingerprintSync(p); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(readFileSync(p, "utf-8"));
  } catch {
    backupCorrupt(p, fp);
    throw new ScheduleError("定时任务文件损坏，已备份，请检查后重新添加");
  }
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as Record<string, unknown>)["tasks"])) {
    backupCorrupt(p, fp);
    throw new ScheduleError("定时任务文件格式无效，已备份");
  }
  const tasks: ScheduleTask[] = [];
  const names = new Set<string>();
  for (const item of (raw as ScheduleData).tasks) {
    try {
      const task = validateTask(item as unknown as Record<string, unknown>, { clampMaxTurns: true });
      if (names.has(task.name)) throw new ScheduleError(`已存在同名定时任务：${task.name}`);
      tasks.push(task);
      names.add(task.name);
    } catch (err: unknown) {
      process.stderr.write(`跳过无效定时任务：${err instanceof Error ? err.message : String(err)}\n`);
      continue;
    }
  }
  return { tasks };
}

export function saveSchedule(data: ScheduleData, path?: string): string {
  const p = path ?? schedulePath();
  mkdirSync(join(p, ".."), { recursive: true });
  const tmp = join(join(p, ".."), `.schedule-${process.pid}-${randomBytes(4).toString("hex")}`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(data, null, 2), null, "utf-8");
    fsyncSync(fd);
  } finally { closeSync(fd); }
  try { renameRetrySync(tmp, p); } catch (err) { try { rmSync(tmp, { force: true }); } catch { /* ignore */ } throw err; }
  return p;
}

export function addScheduleTask(data: ScheduleData, task: Record<string, unknown>): ScheduleData {
  const cleaned = validateTask(task);
  if (data.tasks.some((t) => t.name === cleaned.name)) throw new ScheduleError(`已存在同名定时任务：${cleaned.name}`);
  // 第 55 批任务总数封顶（默认 200）：只挡新增，存量 load 不丢——
  // 超限的旧任务表照常读、照常跑，删到上限以下才能再加。
  const cap = limitFromEnv("SCHEDULE_TASKS", 200, 1, 10_000);
  if (data.tasks.length >= cap) {
    throw new ScheduleError(`定时任务已达上限（${data.tasks.length} 条，达到 ${cap} 条上限），未添加；先删掉不用的任务再加`);
  }
  data.tasks.push(cleaned);
  return data;
}

export function removeScheduleTask(data: ScheduleData, name: string): boolean {
  const idx = data.tasks.findIndex((t) => t.name === name);
  if (idx < 0) return false;
  data.tasks.splice(idx, 1);
  return true;
}

export function listScheduleTasks(data: ScheduleData): ScheduleTask[] {
  return [...data.tasks];
}

export function isDue(task: ScheduleTask, now: Date = new Date()): boolean {
  if (task.enabled === false) return false;
  if (task.every_seconds !== null && task.every_seconds !== undefined) {
    if (!task.last_run) return true;
    const last = new Date(task.last_run);
    if (Number.isNaN(last.getTime())) return true;
    return (now.getTime() - last.getTime()) / 1000 >= task.every_seconds;
  }
  if (!task.at) return false;
  const [hour, minute] = task.at.split(":").map(Number);
  const scheduled = new Date(now);
  scheduled.setHours(hour ?? NaN, minute ?? NaN, 0, 0);
  if (now < scheduled) return false;
  if (!task.last_run) return true;
  const last = new Date(task.last_run);
  if (Number.isNaN(last.getTime())) return true;
  const sameDay = last.getFullYear() === now.getFullYear() && last.getMonth() === now.getMonth() && last.getDate() === now.getDate();
  return !sameDay;
}

export function dueTasks(data: ScheduleData, now: Date = new Date()): ScheduleTask[] {
  return data.tasks.filter((t) => isDue(t, now));
}

export interface TaskRunResult {
  name: string;
  status: string;
  summary: string;
  conversation_id: string | null;
  /** 认领时刻（落盘的 last_run）；合并结果时只并这三个字段。 */
  last_run?: string;
  /** 本次认领令牌；合并时对不上（任务被删后重建/已被别人认领）就不覆盖。 */
  claim_token?: string | null;
}

/** 认领最长有效期：认领进程还活着也超过这个时长，视为卡死可重认领。 */
const SCHEDULE_CLAIM_MAX_MS = 24 * 60 * 60 * 1000;

/** 定时任务账本锁（schedule.json 的读-改-写临界区；锁不可重入）。 */
export function withScheduleLock<T>(path: string | undefined, fn: () => T): T {
  const p = path ?? schedulePath();
  return withFileLock(dirname(p), "schedule-ledger", fn, { label: "定时任务账本" });
}

function isClaimedByLiveProcess(task: ScheduleTask, now: Date): boolean {
  if (!task.claim_pid || !isPidAlive(task.claim_pid)) return false;
  const at = task.claim_at ? new Date(task.claim_at).getTime() : NaN;
  if (Number.isNaN(at)) return false;
  return now.getTime() - at < SCHEDULE_CLAIM_MAX_MS;
}

/**
 * 认领到期任务（第 45 批）：锁内重读任务表，只认领此刻真到期的，
 * 先把 last_run 落到认领时刻 + 认领标记写回再返回——执行在锁外跑，
 * 期间别的进程（网关 tick / 另一个 daemon）看到 last_run 已更新、
 * 认领进程还活着，不会重复派发同一条。无到期任务不回写文件。
 * 返回的是认领副本（带 claim_token），跑完用 mergeScheduleResults 并回。
 */
/**
 * 第 55 批单轮认领封顶（默认 20）：到期任务按 last_run 最旧优先
 * （没跑过的最优先），只认领前 N 条；其余保持到期、不改 last_run，
 * 下一轮再认领——积压摊到多轮消化，不一轮全派出去。延后条数
 * 写 stderr 明示，不静默。
 */
function selectDueForTick(due: ScheduleTask[]): ScheduleTask[] {
  const cap = limitFromEnv("SCHEDULE_DUE_PER_TICK", 20, 1, 1000);
  if (due.length <= cap) return due;
  const stampOf = (t: ScheduleTask): number => {
    const parsed = t.last_run ? Date.parse(t.last_run) : NaN;
    return Number.isNaN(parsed) ? -Infinity : parsed;
  };
  const sorted = [...due].sort((a, b) => {
    const ta = stampOf(a);
    const tb = stampOf(b);
    return ta === tb ? 0 : ta < tb ? -1 : 1;
  });
  process.stderr.write(`定时任务本轮只认领 ${cap} 条（上限 ${cap} 条/轮），其余 ${due.length - cap} 条到期任务延后到下一轮。\n`);
  return sorted.slice(0, cap);
}

export function claimDueScheduleTasks(path?: string, now: Date = new Date()): ScheduleTask[] {
  return withScheduleLock(path, () => {
    const data = loadSchedule(path);
    const due = selectDueForTick(dueTasks(data, now).filter((t) => !isClaimedByLiveProcess(t, now)));
    if (due.length === 0) return [];
    const claimed: ScheduleTask[] = [];
    for (const task of due) {
      task.last_run = now.toISOString();
      task.last_status = "running";
      task.claim_pid = process.pid;
      task.claim_at = now.toISOString();
      task.claim_token = randomBytes(6).toString("hex");
      claimed.push({ ...task });
    }
    saveSchedule(data, path);
    return claimed;
  });
}

/**
 * 跑完合并（第 45 批）：锁内重读任务表，只把本次结果的
 * last_run/last_status/last_summary 并到同名任务上并清认领标记，
 * 执行期间别人对任务表的增删改（新增、删除、改 prompt/开关）一律
 * 保留，不整表覆盖。任务已被删、或已被别人重新认领（令牌对不上）
 * 的结果不并（不复活已删任务、不覆盖新一轮认领）。无可并时不回写。
 */
export function mergeScheduleResults(path: string | undefined, results: TaskRunResult[]): number {
  if (results.length === 0) return 0;
  return withScheduleLock(path, () => {
    const data = loadSchedule(path);
    let merged = 0;
    for (const result of results) {
      const task = data.tasks.find((t) => t.name === result.name);
      if (!task) continue;
      if (result.claim_token && task.claim_token !== result.claim_token) continue;
      if (result.last_run) task.last_run = result.last_run;
      task.last_status = result.status;
      task.last_summary = result.summary;
      delete task.claim_pid;
      delete task.claim_at;
      delete task.claim_token;
      merged += 1;
    }
    if (merged > 0) saveSchedule(data, path);
    return merged;
  });
}

/** 任务完成回调（Phase 3：Bot notifier 推送用；回调抛错不破坏守护进程）。 */
export type TaskResultCallback = (result: TaskRunResult) => Promise<void> | void;

/**
 * 第 71 批：定时任务执行工厂。signal 是守护级取消信号（关停），工厂
 * 必须把它传到真正干活的那层（agent.run(prompt, { signal })，在途
 * provider.chat 与工具步随之真取消，口径与第 70 批工作流一致）；
 * 被取消时抛 CancelError（agent.run 本身把取消收敛成文本返回，工厂
 * 须按 lastCancelledReason 转抛，见 cli/gateway 两处工厂），正常
 * 返回即视为真完成。没传 signal 的调用方行为与以前一致。
 */
export type ScheduleAgentFactory = (
  task: ScheduleTask,
  signal?: AbortSignal | null,
) => Promise<string>;

export interface ScheduleRunOptions {
  /** 守护级取消信号；abort = 关停。只在执行段传，不装到只读路径。 */
  signal?: AbortSignal | null;
  /** 关停后等在途任务落账的宽限毫秒数（有界，不等自然落定）。 */
  cancelGraceMs?: number;
}

/** 关停宽限默认值：给 agent 取消收尾（存会话/落账）留 5 秒，超时不再等。 */
export const SCHEDULE_CANCEL_GRACE_MS = 5_000;

/**
 * 跑一条任务并定性结果（第 71 批取消口径，与第 70 批工作流触发器
 * 对齐：取消不算失败）：
 *   - 信号已 abort 才轮到本条：工厂根本不调用，记 cancelled；
 *   - 在途 abort：先发信号（工厂已把同一信号传进 agent.run），再给
 *     有界宽限等它落定落账；宽限内落定按实际结果定性（抛
 *     CancelError、或关停期间抛的其它错，都记 cancelled 不记
 *     error；真跑完了记 ok），宽限烧满还没落定记 cancelled 且
 *     不再等——迟到结果丢弃、迟到 rejection 有人接，不谎报已停；
 *   - 无信号：与以前一致，抛错记 error。
 * last_run 不在此推进也不回滚：认领时已落认领时刻（第 45 批防跨
 * 进程重复派发），取消合并的仍是同一时刻——本周期不重派，与进程
 * 崩溃后认领残留的口径一致；调度器没有连续失败计数，cancelled
 * 状态本身就是「不计失败」的落账（审阅队列只收 ok，天然跳过）。
 */
async function runOneScheduleTask(
  task: ScheduleTask,
  agentFactory: ScheduleAgentFactory,
  signal: AbortSignal | null,
  graceMs: number,
): Promise<{ status: string; summary: string }> {
  const classifyError = (err: unknown): { status: string; summary: string } => {
    const message = err instanceof Error ? err.message : String(err);
    if (isCancelError(err)) return { status: "cancelled", summary: message.slice(0, 200) };
    if (signal?.aborted) {
      return { status: "cancelled", summary: `已取消：守护进程关停（${message}）`.slice(0, 200) };
    }
    return { status: "error", summary: `失败：${message}`.slice(0, 200) };
  };
  if (signal?.aborted) {
    return { status: "cancelled", summary: "已取消：守护进程关停，本条未执行" };
  }
  const running = (async () => agentFactory(task, signal))();
  // 宽限烧满后迟到落定的 rejection 不能没人接。
  void running.catch(() => undefined);
  if (!signal) {
    try {
      return { status: "ok", summary: (await running).slice(0, 200) };
    } catch (err: unknown) {
      return classifyError(err);
    }
  }
  let onAbort!: () => void;
  const aborted = new Promise<"aborted">((resolve) => {
    onAbort = () => resolve("aborted");
    signal.addEventListener("abort", onAbort, { once: true });
  });
  const settled = running.then(
    (value) => ({ kind: "done" as const, value }),
    (error: unknown) => ({ kind: "error" as const, error }),
  );
  const first = await Promise.race([settled, aborted.then(() => ({ kind: "aborted" as const }))]);
  if (first.kind === "done") {
    signal.removeEventListener("abort", onAbort);
    return { status: "ok", summary: first.value.slice(0, 200) };
  }
  if (first.kind === "error") {
    signal.removeEventListener("abort", onAbort);
    return classifyError(first.error);
  }
  const grace = await awaitSettled(running, graceMs);
  if (!grace.settled) {
    return {
      status: "cancelled",
      summary: `已取消：守护进程关停，宽限 ${graceMs}ms 内未落定，不再等（迟到结果丢弃）`.slice(0, 200),
    };
  }
  if (grace.error !== undefined) return classifyError(grace.error);
  return { status: "ok", summary: (grace.value ?? "").slice(0, 200) };
}

/**
 * 跑一组已认领（或已判定到期）的任务：逐条执行，结果写回任务对象
 * 的 last_run/last_status/last_summary。落盘由调用方负责——守护进程
 * 与网关走 claimDueScheduleTasks + mergeScheduleResults，不整表回写。
 * 关停信号 abort 后，本批还没轮到的任务不再执行、逐条记 cancelled
 * 并清认领标记（合并时），不留「running」残账。
 */
export async function runClaimedScheduleTasks(
  tasks: ScheduleTask[],
  agentFactory: ScheduleAgentFactory,
  now: Date = new Date(),
  onTaskResult?: TaskResultCallback,
  opts?: ScheduleRunOptions,
): Promise<TaskRunResult[]> {
  const signal = opts?.signal ?? null;
  const graceMs = opts?.cancelGraceMs ?? SCHEDULE_CANCEL_GRACE_MS;
  const results: TaskRunResult[] = [];
  for (const task of tasks) {
    const { status, summary } = await runOneScheduleTask(task, agentFactory, signal, graceMs);
    // 认领时 last_run 已落认领时刻；没认领标记的（内存判定到期）用本轮时刻。
    task.last_run = task.claim_at ?? now.toISOString();
    task.last_status = status;
    task.last_summary = summary;
    const result: TaskRunResult = {
      name: task.name, status, summary, conversation_id: task.conversation_id ?? null,
      last_run: task.last_run, claim_token: task.claim_token ?? null,
    };
    results.push(result);
    if (onTaskResult) {
      try { await onTaskResult(result); } catch { /* 推送失败不破坏任务结果 */ }
    }
  }
  return results;
}

export async function runDueTasks(
  data: ScheduleData,
  agentFactory: ScheduleAgentFactory,
  now: Date = new Date(),
  onTaskResult?: TaskResultCallback,
  opts?: ScheduleRunOptions,
): Promise<TaskRunResult[]> {
  // 内存判定到期也走同一单轮封顶：未选中的不改 last_run、保持到期。
  return runClaimedScheduleTasks(selectDueForTick(dueTasks(data, now)), agentFactory, now, onTaskResult, opts);
}

export interface ScheduleReturnReceipt {
  task: string;
  conversation_id: string;
  status: string;
  summary: string;
  at: string;
}

const SCHEDULE_RETURNS_FILE = "schedule-returns.jsonl";

/**
 * Mika P8 回执：定时任务跑完后，把结果记到原会话的回执账本里
 * （~/.nyra/schedule-returns.jsonl，0600，append-only）。
 * 只有带 conversation_id 的任务才记；回执只是记录——把结果真正
 * 推送回原会话是 hub 传输层的事，本批不做跨端推送。
 */
export function recordScheduleReturns(home: string, results: TaskRunResult[]): ScheduleReturnReceipt[] {
  const receipts: ScheduleReturnReceipt[] = [];
  for (const r of results) {
    if (!r.conversation_id) continue;
    receipts.push({
      task: r.name,
      conversation_id: r.conversation_id,
      status: r.status,
      summary: r.summary,
      at: new Date().toISOString(),
    });
  }
  if (receipts.length === 0) return receipts;
  const dir = join(home, ".nyra");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, SCHEDULE_RETURNS_FILE);
  for (const receipt of receipts) {
    assertNotSymlink(path, path); // 第 48 批
    try {
      appendLedgerLine(path, JSON.stringify(receipt)); // 第 56 批：分段轮转，只分段不删行
    } catch {
      // fallback 同样先轮转再追加，不绕过分段（轮转本身失败则抛错可见）。
      rotateLedgerIfNeeded(path);
      const fd = openSync(path, "a", 0o600);
      try {
        writeSync(fd, JSON.stringify(receipt) + "\n");
      } finally {
        closeSync(fd);
      }
    }
    void scheduleCoalescedFsyncAsync(path);
    recordStandaloneEvent(home, "schedule_returned", {
      task: receipt.task,
      conversation_id: receipt.conversation_id,
      status: receipt.status,
    });
  }
  return receipts;
}

export function readScheduleReturns(home: string): ScheduleReturnReceipt[] {
  const path = join(home, ".nyra", SCHEDULE_RETURNS_FILE);
  const out: ScheduleReturnReceipt[] = [];
  // 第 58 批：回执账本第 56 批已接分段轮转，读者须读全部段
  // （当前段不存在时归档段仍要读；此前只读当前段，轮转后旧
  // 回执凭空消失）。
  for (const line of readLedgerAllLines(path).lines) {
    const t = line.trim();
    if (!t) continue;
    try {
      out.push(JSON.parse(t) as ScheduleReturnReceipt);
    } catch {
      continue;
    }
  }
  return out;
}

export async function runDaemon(
  agentFactory: ScheduleAgentFactory,
  opts?: { interval?: number; path?: string | undefined; stopAfter?: number | null; pollers?: Array<() => Promise<void>>; onTaskResult?: TaskResultCallback | undefined; signal?: AbortSignal | null; cancelGraceMs?: number },
): Promise<number> {
  // 第 70 批：守护级取消信号。abort = 守护进程关停（信号不可恢复，
  // 绝不每轮复用已 abort 的信号继续跑）；睡眠可中断、每轮/每轮询器
  // 前先查。第 71 批：同一信号传进定时任务执行段（工厂 → agent.run，
  // 在途 provider.chat 与工具步真取消）；关停不等当前任务自然落定，
  // 只给有界宽限落账（cancelGraceMs，默认 SCHEDULE_CANCEL_GRACE_MS），
  // 取消记 cancelled 不记 error，未轮到的任务不执行。结果合并/回执/
  // 审阅队列照常落账后才退出本轮，轮询器在关停后不再跑。
  const signal = opts?.signal ?? null;
  const sleep = async (ms: number): Promise<void> => {
    try {
      await raceWithSignal(new Promise<void>((r) => setTimeout(r, ms)), signal, "stop");
    } catch { /* 已取消：立即醒来走关停判定 */ }
  };
  const interval = opts?.interval ?? 60.0;
  let rounds = 0;
  const stopAfter = opts?.stopAfter ?? null;
  const pollers = opts?.pollers ?? [];
  // tick 防重入：本循环逐轮 await 本不会重入，守卫兜住将来改成
  // 定时器驱动时任务跑超过一轮间隔的同进程重复派发。
  let tickInFlight = false;
  try {
    while (stopAfter === null || rounds < stopAfter) {
      if (signal?.aborted) break;
      if (tickInFlight) {
        await sleep(interval * 1000);
        continue;
      }
      tickInFlight = true;
      let claimed: ScheduleTask[];
      try { claimed = claimDueScheduleTasks(opts?.path, new Date()); } catch (err: unknown) {
        // 第 42 批：任务表损坏本轮跳过、绝不回写空表覆盖（旧口径把全部
        // 定时任务静默抹掉）。修好文件后下一轮自动恢复。
        tickInFlight = false;
        process.stderr.write(`加载定时任务失败，本轮跳过且不回写：${err instanceof Error ? err.message : String(err)}\n`);
        rounds += 1;
        if (stopAfter !== null && rounds >= stopAfter) break;
        await sleep(interval * 1000);
        continue;
      }
      // 第 45 批：先认领落盘再跑，跑完重读合并只并结果字段；无到期
      // 任务认领与合并都不回写，执行期间的增删不被整表覆盖。
      const results = await runClaimedScheduleTasks(claimed, agentFactory, new Date(), opts?.onTaskResult, {
        signal,
        ...(opts?.cancelGraceMs !== undefined ? { cancelGraceMs: opts.cancelGraceMs } : {}),
      });
      try {
        mergeScheduleResults(opts?.path, results);
      } catch (err: unknown) {
        process.stderr.write(`定时任务结果合并失败（认领已落盘，不整表覆盖）：${err instanceof Error ? err.message : String(err)}\n`);
      }
      // Mika P8：带 conversation_id 的任务，结果记回原会话的回执账本
      // （只记账，不跨端推送；推送是 hub 传输层的事）。
      try {
        const home = dirname(opts?.path ?? schedulePath());
        recordScheduleReturns(home, results);
      } catch (err: unknown) {
        process.stderr.write(`定时任务回执记账失败：${err instanceof Error ? err.message : String(err)}\n`);
      }
      // 缺口 3b：跑成功的定时任务结果进审阅队列（Automations → review queue），
      // 人在队列里逐项批；失败的任务没有可审结果，inbox 已记。入队失败不破坏
      // 守护进程（只记 stderr），队列本身 fail-closed：不批就不放行。
      try {
        const home = dirname(opts?.path ?? schedulePath());
        const { enqueued } = await enqueueAutomationResultsAsync(home, results);
        for (const item of enqueued) {
          process.stdout.write(`[定时任务] ${item.title} 已进审阅队列（${item.id}，nyra review list 查看）\n`);
        }
      } catch (err: unknown) {
        process.stderr.write(`审阅队列入队失败：${err instanceof Error ? err.message : String(err)}\n`);
      }
      for (const r of results) {
        process.stdout.write(`[定时任务] ${r.name}：${r.status} - ${r.summary.slice(0, 100)}\n`);
      }
      // 缺口 7：应用事件源轮询（本批先做 Gmail 新邮件）。每轮都跑，轮询器自己按
      // 间隔跳过（不到 5 分钟直接返回 not-due，不打 API）；轮询失败只记 stderr，
      // 不破坏守护进程。轮询只入队不执行，执行靠 `nyra task worker`。
      for (const poller of pollers) {
        if (signal?.aborted) break;
        try { await poller(); } catch (err: unknown) {
          process.stderr.write(`事件源轮询失败：${err instanceof Error ? err.message : String(err)}\n`);
        }
      }
      tickInFlight = false;
      rounds += 1;
      if (stopAfter !== null && rounds >= stopAfter) break;
      // 第 71 批：关停信号已到，本轮账已落完，直接退出不再睡眠等下一轮。
      if (signal?.aborted) break;
      await sleep(interval * 1000);
    }
  } catch (err: unknown) {
    if (err instanceof Error && err.name === "KeyboardInterrupt") {
      process.stdout.write("定时任务守护进程已停止\n");
    } else throw err;
  }
  return rounds;
}
