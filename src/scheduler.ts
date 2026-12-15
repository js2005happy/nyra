// src/scheduler.ts — 定时任务，与 Python 版 nyra/scheduler.py 同语义。
// schedule.json 原子写；损坏文件先备份成 .corrupt-<时间戳> 再跳过。
import { appendFileSync, copyFileSync, existsSync, mkdirSync, openSync, closeSync, readFileSync, renameSync, rmSync, writeSync, fsyncSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { SOUL_AGENT_ID_RE } from "./soul.ts";
import { enqueueAutomationResults } from "./reviewQueue.ts";
import { recordStandaloneEvent } from "./runs.ts";
import { scheduleCoalescedFsync } from "./fsyncCoalesce.ts";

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
}

export interface ScheduleData { tasks: ScheduleTask[]; }

export function schedulePath(home?: string): string {
  const h = home ?? process.env.NYRA_HOME ?? join(process.env.HOME ?? "", ".nyra");
  return join(h, "schedule.json");
}

const AT_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validateTask(task: Record<string, unknown>): ScheduleTask {
  if (typeof task.name !== "string" || !task.name.trim() || task.name.trim().length > 100) {
    throw new ScheduleError("定时任务名不能为空且不超过 100 字符");
  }
  if (typeof task.prompt !== "string" || !task.prompt.trim() || task.prompt.length > MAX_TASK_CHARS) {
    throw new ScheduleError("定时任务内容不能为空且不超过 8000 字符");
  }
  const every = task.every_seconds;
  const at = task.at;
  if (every === null || every === undefined) {
    if (typeof at !== "string" || !AT_RE.test(at)) throw new ScheduleError("--at 必须是 HH:MM（24 小时制）");
  } else {
    if (typeof every !== "number" || !Number.isInteger(every) || every < 60) {
      throw new ScheduleError("--every 必须是不小于 60 的整数秒数");
    }
  }
  if (task.workdir !== null && task.workdir !== undefined && typeof task.workdir !== "string") {
    throw new ScheduleError("工作目录无效");
  }
  const mode = (task.mode as string) ?? "auto";
  if (!["readonly", "auto"].includes(mode)) throw new ScheduleError("定时任务只允许 readonly 或 auto");
  const maxTurns = (task.max_turns as number) ?? 20;
  if (typeof maxTurns !== "number" || !Number.isInteger(maxTurns) || maxTurns < 1) {
    throw new ScheduleError("--max-turns 必须为正整数");
  }
  // 缺口 42 第三批：agent 与 BotPolicy 的 agent 同口径（soul.ts 的
  // SOUL_AGENT_ID_RE：小写字母开头，小写字母/数字/_/-，最长 32 字）。
  // 旧文件里没这个字段时为 null，不指定 agent 的任务行为不变。
  const agent = (task.agent as string | null | undefined) ?? null;
  if (agent !== null && (typeof agent !== "string" || !SOUL_AGENT_ID_RE.test(agent))) {
    throw new ScheduleError("--agent 必须是小写字母开头的 agent id（小写字母/数字/_/-，最长 32 字）");
  }
  // Mika P8：conversation_id 是会话 id（字符串，不超过 200 字符）；旧文件
  // 里没这个字段时为 null，不指定时行为不变。
  const conversationId = (task.conversation_id as string | null | undefined) ?? null;
  if (conversationId !== null && (typeof conversationId !== "string" || !conversationId.trim() || conversationId.length > 200)) {
    throw new ScheduleError("--conversation-id 必须是不超过 200 字符的会话 id");
  }
  return {
    name: task.name.trim(), prompt: task.prompt,
    every_seconds: every === null || every === undefined ? null : every,
    at: (at as string | null | undefined) ?? null,
    enabled: task.enabled !== false,
    workdir: (task.workdir as string | null) ?? null,
    agent,
    conversation_id: conversationId,
    mode, max_turns: maxTurns,
    last_run: (task.last_run as string | null) ?? null,
    last_status: (task.last_status as string | null) ?? null,
    last_summary: (task.last_summary as string | null) ?? null,
  };
}

const MAX_TASK_CHARS = 8000;

function backupCorrupt(path: string): void {
  try {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    copyFileSync(path, `${path}.corrupt-${stamp}`);
  } catch { /* ignore */ }
}

export function loadSchedule(path?: string): ScheduleData {
  const p = path ?? schedulePath();
  if (!existsSync(p)) return { tasks: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(p, "utf-8"));
  } catch {
    backupCorrupt(p);
    throw new ScheduleError("定时任务文件损坏，已备份，请检查后重新添加");
  }
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as Record<string, unknown>).tasks)) {
    backupCorrupt(p);
    throw new ScheduleError("定时任务文件格式无效，已备份");
  }
  const tasks: ScheduleTask[] = [];
  const names = new Set<string>();
  for (const item of (raw as ScheduleData).tasks) {
    try {
      const task = validateTask(item as unknown as Record<string, unknown>);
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
  try { renameSync(tmp, p); } catch (err) { try { rmSync(tmp, { force: true }); } catch { /* ignore */ } throw err; }
  return p;
}

export function addScheduleTask(data: ScheduleData, task: Record<string, unknown>): ScheduleData {
  const cleaned = validateTask(task);
  if (data.tasks.some((t) => t.name === cleaned.name)) throw new ScheduleError(`已存在同名定时任务：${cleaned.name}`);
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

export interface TaskRunResult { name: string; status: string; summary: string; conversation_id: string | null; }

/** 任务完成回调（Phase 3：Bot notifier 推送用；回调抛错不破坏守护进程）。 */
export type TaskResultCallback = (result: TaskRunResult) => Promise<void> | void;

export async function runDueTasks(
  data: ScheduleData,
  agentFactory: (task: ScheduleTask) => Promise<string>,
  now: Date = new Date(),
  onTaskResult?: TaskResultCallback,
): Promise<TaskRunResult[]> {
  const results: TaskRunResult[] = [];
  for (const task of dueTasks(data, now)) {
    let summary: string; let status: string;
    try {
      summary = (await agentFactory(task)).slice(0, 200);
      status = "ok";
    } catch (err: unknown) {
      summary = `失败：${err instanceof Error ? err.message : String(err)}`.slice(0, 200);
      status = "error";
    }
    task.last_run = now.toISOString();
    task.last_status = status;
    task.last_summary = summary;
    const result: TaskRunResult = { name: task.name, status, summary, conversation_id: task.conversation_id ?? null };
    results.push(result);
    if (onTaskResult) {
      try { await onTaskResult(result); } catch { /* 推送失败不破坏任务结果 */ }
    }
  }
  return results;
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
    try {
      appendFileSync(path, JSON.stringify(receipt) + "\n", { mode: 0o600 });
    } catch {
      writeSync(openSync(path, "a", 0o600), JSON.stringify(receipt) + "\n");
    }
    scheduleCoalescedFsync(path);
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
  if (!existsSync(path)) return [];
  const out: ScheduleReturnReceipt[] = [];
  for (const line of readFileSync(path, "utf-8").split("\n")) {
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
  agentFactory: (task: ScheduleTask) => Promise<string>,
  opts?: { interval?: number; path?: string | undefined; stopAfter?: number | null; pollers?: Array<() => Promise<void>>; onTaskResult?: TaskResultCallback | undefined },
): Promise<number> {
  const interval = opts?.interval ?? 60.0;
  let rounds = 0;
  const stopAfter = opts?.stopAfter ?? null;
  const pollers = opts?.pollers ?? [];
  try {
    while (stopAfter === null || rounds < stopAfter) {
      let data: ScheduleData;
      try { data = loadSchedule(opts?.path); } catch (err: unknown) {
        // 第 42 批：任务表损坏本轮跳过、绝不回写空表覆盖（旧口径把全部
        // 定时任务静默抹掉）。修好文件后下一轮自动恢复。
        process.stderr.write(`加载定时任务失败，本轮跳过且不回写：${err instanceof Error ? err.message : String(err)}\n`);
        rounds += 1;
        if (stopAfter !== null && rounds >= stopAfter) break;
        await new Promise((r) => setTimeout(r, interval * 1000));
        continue;
      }
      const results = await runDueTasks(data, agentFactory, new Date(), opts?.onTaskResult);
      saveSchedule(data, opts?.path);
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
        const { enqueued } = enqueueAutomationResults(home, results);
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
        try { await poller(); } catch (err: unknown) {
          process.stderr.write(`事件源轮询失败：${err instanceof Error ? err.message : String(err)}\n`);
        }
      }
      rounds += 1;
      if (stopAfter !== null && rounds >= stopAfter) break;
      await new Promise((r) => setTimeout(r, interval * 1000));
    }
  } catch (err: unknown) {
    if (err instanceof Error && err.name === "KeyboardInterrupt") {
      process.stdout.write("定时任务守护进程已停止\n");
    } else throw err;
  }
  return rounds;
}
