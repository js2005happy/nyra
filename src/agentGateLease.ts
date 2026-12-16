// src/agentGateLease.ts — 全局并发 agent 闸的跨进程文件租约（第 74 批）。
//
// 55 批登记的诚实边界：agentGate 是进程内信号量，多进程（网关 +
// CLI + 守护）各一份，机器总并发是各进程上限之和。本模块给闸加
// 一层可选的跨进程租约：每个根任务树在共享目录里占一个租约文件
// （pid + 随机 token + 类别 + 创建时间，mtime 即心跳），取格前在
// fileLock 短临界区里扫一遍现存租约、回收过期/死 pid 的、按与
// 进程内闸相同的规则（总顶 + 机主保留格 + peer 子顶）判定能不能
// 再占一格。判定与建文件在同一把短锁里，两个进程不会同时数到
// 同一个空格。
//
// 默认关（NYRA_LIMIT_AGENT_GATE_LEASE=1 才开）：单进程行为与此前
// 完全一致，不写任何文件。开了之后 fail-closed：目录建不了、
// 租约文件写不了、短锁拿不到一律拒绝取格（抛错明示），绝不
// 静默退回进程内闸假装跨进程上限还在。损坏/符号链接的租约文件
// 按「占着」计数直到 mtime 过期才回收，同样 fail-closed。
//
// 诚实边界：租约靠心跳续命（间隔 TTL/3，utimes 刷 mtime）。
// 持有进程事件循环被堵住超过 TTL（或机器休眠）时租约会被回收、
// 别人占格，本进程恢复后发现租约文件没了只标记 lost——已经在跑
// 的任务撤不回，总并发可能短暂超顶一格。这是文件租约的固有
// 语义，不假装强一致。pid 复用同理：死 pid 立即回收，pid 被
// 无关进程复用时靠 mtime 过期兜底（心跳已停，TTL 内回收）。
// 跨进程没有排队公平：owner/background 轮询重试（可取消），
// 先轮询到的先占；peer 不轮询直接拒，与进程内语义一致。
// 进程内格先占、文件租约后等：等租约期间占着本进程一格
// （机主保留格保证 owner 仍能进本地闸再等文件租约）。
import {
  lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { acquireFileLock, isPidAlive, FileLockError } from "./fileLock.ts";
import { cancelErrorFromSignal } from "./cancel.ts";
import type { AgentGateLeaseConfig, GateClass } from "./agentGate.ts";

/** 租约层拒绝（IO/配置类）：fail-closed 明示，不静默放行。 */
export class AgentGateLeaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentGateLeaseError";
  }
}

/** 跨进程格满（peer 直接拒 / 等待超时）：agentGate 转 AgentGateBusyError。 */
export class AgentGateLeaseBusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentGateLeaseBusyError";
  }
}

export interface AgentGateFileLease {
  readonly token: string;
  /** 心跳发现租约文件已被回收：任务照跑（撤不回），但总顶可能短暂超一格。 */
  readonly lost: boolean;
  release(): void;
}

/** 扫租约目录的条目上限：超过按格满处理（fail-closed，防目录被塞爆时全量扫描）。 */
const MAX_LEASE_ENTRIES = 1024;

interface LeaseRecord {
  pid: number;
  token: string;
  cls: GateClass;
  createdAt: number;
}

function isGateClass(v: unknown): v is GateClass {
  return v === "owner" || v === "background" || v === "peer";
}

/**
 * 在短锁内扫一遍租约目录：回收过期（mtime 年龄 > TTL）与死 pid
 * 的租约，返回现存活跃租约的类别计数。损坏/符号链接/非普通
 * 文件按占格计数（类别未知只计总数），mtime 过期后才回收。
 * 调用方须已持有短锁；本函数只做同步文件操作。
 */
function scanAndPrune(dir: string, ttlMs: number, now: number): { total: number; byClass: Record<GateClass, number> } {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (err) {
    throw new AgentGateLeaseError(
      `跨进程 agent 闸租约目录读不了（${dir}）：${err instanceof Error ? err.message : String(err)}；` +
      `fail-closed 拒绝取格（关租约可设 NYRA_LIMIT_AGENT_GATE_LEASE=0）`);
  }
  const byClass: Record<GateClass, number> = { owner: 0, background: 0, peer: 0 };
  let total = 0;
  let scanned = 0;
  for (const name of names) {
    if (!name.endsWith(".json")) continue; // 短锁目录等非租约条目不计
    scanned += 1;
    if (scanned > MAX_LEASE_ENTRIES) {
      // 目录异常膨胀：按格满 fail-closed，不继续全量扫。
      return { total: Number.MAX_SAFE_INTEGER, byClass };
    }
    const path = join(dir, name);
    let mtimeMs: number;
    let isFile = false;
    try {
      const st = lstatSync(path);
      mtimeMs = st.mtimeMs;
      isFile = st.isFile();
    } catch {
      continue; // 刚被持有者释放/回收，不占格
    }
    const expired = now - mtimeMs > ttlMs;
    let record: LeaseRecord | null = null;
    if (isFile) {
      try {
        const raw = JSON.parse(readFileSync(path, "utf-8")) as Partial<LeaseRecord>;
        if (typeof raw.pid === "number" && Number.isInteger(raw.pid) && raw.pid > 0 &&
          typeof raw.token === "string" && raw.token.length > 0 && isGateClass(raw.cls)) {
          record = { pid: raw.pid, token: raw.token, cls: raw.cls, createdAt: typeof raw.createdAt === "number" ? raw.createdAt : 0 };
        }
      } catch { /* 损坏：record 留 null，按占格计数 */ }
    }
    const dead = record !== null && !isPidAlive(record.pid);
    if (expired || dead) {
      try { rmSync(path, { force: true }); } catch { /* 删不掉就下轮再回收；本轮不计数 */ }
      continue;
    }
    total += 1;
    if (record) byClass[record.cls] += 1;
  }
  return { total, byClass };
}

/** 与进程内闸相同的准入规则（总顶 + 机主保留格 + peer 子顶），计数换成跨进程的。 */
function canAdmitGlobal(cls: GateClass, total: number, counts: { total: number; byClass: Record<GateClass, number> }): boolean {
  if (counts.total >= total) return false;
  if (cls !== "owner" && total >= 2 && counts.byClass.background + counts.byClass.peer >= total - 1) return false;
  if (cls === "peer" && counts.byClass.peer >= Math.max(1, Math.floor(total / 2))) return false;
  return true;
}

function sleepAbortable(ms: number, signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(cancelErrorFromSignal(signal, "stop"));
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(cancelErrorFromSignal(signal!, "stop"));
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * 取一个跨进程租约格。queue=true（owner/background）格满时轮询
 * 等待，signal abort 抛 CancelError，waitMs>0 时超时抛
 * AgentGateLeaseBusyError；queue=false（peer）格满直接抛
 * AgentGateLeaseBusyError。IO 失败抛 AgentGateLeaseError
 * （fail-closed）。total 是调用方现读的全局上限。
 */
export async function acquireAgentGateFileLease(opts: {
  cls: GateClass;
  total: number;
  queue: boolean;
  signal?: AbortSignal | null | undefined;
  config: AgentGateLeaseConfig;
}): Promise<AgentGateFileLease> {
  const { cls, queue, signal, config } = opts;
  const total = Math.max(1, Math.floor(opts.total));
  const ttlMs = Math.max(100, Math.floor(config.ttlMs));
  const pollMs = Math.max(10, Math.floor(config.pollMs));
  const waitMs = Math.max(0, Math.floor(config.waitMs));
  const dir = config.dir;
  if (signal?.aborted) throw cancelErrorFromSignal(signal, "stop");
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (err) {
    throw new AgentGateLeaseError(
      `跨进程 agent 闸租约目录建不了（${dir}）：${err instanceof Error ? err.message : String(err)}；` +
      `fail-closed 拒绝取格（关租约可设 NYRA_LIMIT_AGENT_GATE_LEASE=0，换目录可设 NYRA_AGENT_GATE_LEASE_DIR）`);
  }
  const token = randomBytes(8).toString("hex");
  const fileName = `${process.pid}-${token}.json`;
  const filePath = join(dir, fileName);
  const deadline = waitMs > 0 ? Date.now() + waitMs : Number.POSITIVE_INFINITY;

  const tryOnce = (): boolean => {
    // 短临界区：扫+回收+判定+建文件原子化（fileLock 目录锁，
    // 只护毫秒段；拿不到锁按格满处理，轮询/拒绝由外层决定）。
    let releaseLock: () => void;
    try {
      releaseLock = acquireFileLock(dir, "agent-gate-lease", { timeoutMs: 2000, staleMs: 10_000, label: "跨进程 agent 闸租约" });
    } catch (err) {
      if (err instanceof FileLockError) return false;
      throw new AgentGateLeaseError(
        `跨进程 agent 闸租约短锁拿不到（${dir}）：${err instanceof Error ? err.message : String(err)}；fail-closed 拒绝取格`);
    }
    try {
      const counts = scanAndPrune(dir, ttlMs, Date.now());
      if (!canAdmitGlobal(cls, total, counts)) return false;
      const record: LeaseRecord = { pid: process.pid, token, cls, createdAt: Date.now() };
      try {
        writeFileSync(filePath, JSON.stringify(record), { encoding: "utf-8", mode: 0o600, flag: "wx" });
      } catch (err) {
        throw new AgentGateLeaseError(
          `跨进程 agent 闸租约文件写不了（${filePath}）：${err instanceof Error ? err.message : String(err)}；fail-closed 拒绝取格`);
      }
      return true;
    } finally {
      releaseLock();
    }
  };

  for (;;) {
    if (signal?.aborted) throw cancelErrorFromSignal(signal, "stop");
    if (tryOnce()) break;
    if (!queue) {
      throw new AgentGateLeaseBusyError(`跨进程 agent 闸已满（全局上限 ${total}，租约目录 ${dir}）`);
    }
    if (Date.now() >= deadline) {
      throw new AgentGateLeaseBusyError(
        `跨进程 agent 闸等待超时（全局上限 ${total}，等了 ${waitMs}ms，租约目录 ${dir}；等待上限可调 NYRA_LIMIT_AGENT_GATE_LEASE_WAIT_MS）`);
    }
    await sleepAbortable(pollMs, signal);
  }

  return makeFileLease(filePath, token, ttlMs);
}

/** 心跳续命 + 只删自己租约的释放（agent 闸与计数租约共用）。 */
function makeFileLease(filePath: string, token: string, ttlMs: number): AgentGateFileLease {
  let lost = false;
  let released = false;
  const heartbeat = setInterval(() => {
    try {
      const now = new Date();
      utimesSync(filePath, now, now);
    } catch {
      // 租约已被回收（本进程堵超过 TTL）或目录被删：标记 lost，
      // 停心跳。任务照跑，总顶可能短暂超一格（见文件头边界）。
      lost = true;
      clearInterval(heartbeat);
    }
  }, Math.max(50, Math.floor(ttlMs / 3)));
  heartbeat.unref?.();

  return {
    token,
    get lost() { return lost; },
    release(): void {
      if (released) return;
      released = true;
      clearInterval(heartbeat);
      // 只删自己的租约：token 对不上（已被回收、文件名被别人复用
      // 的极端情况）绝不误删。
      try {
        const raw = JSON.parse(readFileSync(filePath, "utf-8")) as Partial<LeaseRecord>;
        if (raw.token === token && raw.pid === process.pid) rmSync(filePath, { force: true });
      } catch { /* 文件已没了/损坏：无事可做，过期回收兜底 */ }
    },
  };
}

export interface CountingFileLeaseConfig {
  dir: string;
  ttlMs: number;
  pollMs: number;
}

/**
 * 第 81 批：计数型跨进程租约（76 批登记「文件租约不覆盖
 * multi_model provider 调用层」收尾）。与 agent 闸租约同口径
 * （短锁内扫+回收+判定+建文件、心跳续命、过期/死 pid 回收、
 * 损坏文件按占格、IO 失败 fail-closed），差别只有准入规则：
 * 纯计数 cap、无机主保留格/类别子顶（调用层没有类别语义），
 * 等待由调用方给绝对截止时间（deadlineMs，轮询到截止抛
 * AgentGateLeaseBusyError），不做无限等待。dir 须与 agent 闸
 * 租约目录分开（调用方用子目录），两边计数互不污染。
 */
export async function acquireCountingFileLease(opts: {
  cap: number;
  deadlineMs: number;
  config: CountingFileLeaseConfig;
  label: string;
}): Promise<AgentGateFileLease> {
  const { config, label } = opts;
  const cap = Math.max(1, Math.floor(opts.cap));
  const ttlMs = Math.max(100, Math.floor(config.ttlMs));
  const pollMs = Math.max(10, Math.floor(config.pollMs));
  const dir = config.dir;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (err) {
    throw new AgentGateLeaseError(
      `跨进程${label}租约目录建不了（${dir}）：${err instanceof Error ? err.message : String(err)}；` +
      `fail-closed 拒绝取格（关租约可设 NYRA_LIMIT_AGENT_GATE_LEASE=0，换目录可设 NYRA_AGENT_GATE_LEASE_DIR）`);
  }
  const token = randomBytes(8).toString("hex");
  const filePath = join(dir, `${process.pid}-${token}.json`);

  const tryOnce = (): boolean => {
    let releaseLock: () => void;
    try {
      releaseLock = acquireFileLock(dir, "counting-lease", { timeoutMs: 2000, staleMs: 10_000, label: `跨进程${label}租约` });
    } catch (err) {
      if (err instanceof FileLockError) return false;
      throw new AgentGateLeaseError(
        `跨进程${label}租约短锁拿不到（${dir}）：${err instanceof Error ? err.message : String(err)}；fail-closed 拒绝取格`);
    }
    try {
      const counts = scanAndPrune(dir, ttlMs, Date.now());
      if (counts.total >= cap) return false;
      const record: LeaseRecord = { pid: process.pid, token, cls: "background", createdAt: Date.now() };
      try {
        writeFileSync(filePath, JSON.stringify(record), { encoding: "utf-8", mode: 0o600, flag: "wx" });
      } catch (err) {
        throw new AgentGateLeaseError(
          `跨进程${label}租约文件写不了（${filePath}）：${err instanceof Error ? err.message : String(err)}；fail-closed 拒绝取格`);
      }
      return true;
    } finally {
      releaseLock();
    }
  };

  for (;;) {
    if (tryOnce()) break;
    const remaining = opts.deadlineMs - Date.now();
    if (remaining <= 0) {
      throw new AgentGateLeaseBusyError(
        `跨进程${label}并发已满（全局上限 ${cap}，租约目录 ${dir}）：截止时间前没拿到调用名额，本次调用被拒绝`);
    }
    await sleepAbortable(Math.min(pollMs, remaining), null);
  }
  return makeFileLease(filePath, token, ttlMs);
}
