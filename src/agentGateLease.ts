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
// 第 85 批 agent 闸租约跟进票据 FIFO（84 批登记，复用计数租约
// 票据机制）：owner/background 先在 dir/queue 领票（序号锁内发号、
// 类别写进文件名，内容损坏也不丢类别），判定与建租约同锁；锁内
// 按票序模拟前方票据的类别准入（总顶 + 机主保留格 + peer 子顶），
// 模拟后自己仍可准入才占格——后到者不抢空位，cap 并行时前方
// 票据占不满的空位可放行，且类别受限的队首（background 撞保留
// 格、peer 撞子顶）不堵死能用该格的后到者，保留格语义不被 FIFO
// 破坏。peer 不领票、不轮询直接拒，但判定同样先模拟在队票据，
// 不许抢排队者能用的空位。票据心跳/死 pid/过期回收/被回收重领
// 排队尾/截止与取消撤票/上限 1024 fail-closed 与计数租约同口径。
// 队首空位闲置优化（85 批，计数租约同享）：等候期间 watch 租约
// 与 queue 目录的 rename 事件（释放/撤票即唤醒，change 心跳事件
// 忽略，watch 失败静默回落轮询），且有效队首（排位距空位 ≤1）
// 短轮询（pollMs/10 钳 10–50ms）、其余 pollMs 不变——唤醒丢失
// 时队首闲置也只剩短轮询间隔，远处等待者不超 pollMs 无回归。
// 残余：各进程 total/cap、TTL、pollMs 配置不一致时公平与上限只
// 在同配置下成立（判定按本进程配置模拟，票据 TTL 随 pollMs 变，
// pollMs 差太大的进程票据可能被对方按过期回收重排队尾）；混跑
// 旧版本进程不领票、仍可抢空位，混跑期间公平不保证（上限仍由
// 租约计数守住）；watch 在个别平台/文件系统上可能不发或漏发
// 事件，靠短轮询/pollMs 兜底。
// 进程内格先占、文件租约后等：等租约期间占着本进程一格
// （机主保留格保证 owner 仍能进本地闸再等文件租约）。
import {
  lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, watch, writeFileSync,
  type FSWatcher,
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

/**
 * 取一个跨进程租约格（第 85 批票据 FIFO，见文件头）。
 * queue=true（owner/background）先领票再判定，格满/排位未到时
 * 等待（目录事件唤醒 + 自适应轮询），signal abort 抛
 * CancelError，waitMs>0 时超时抛 AgentGateLeaseBusyError，
 * 截止/取消/出错都撤票；queue=false（peer）不领票，模拟在队
 * 票据后仍可准入才占格、否则直接抛 AgentGateLeaseBusyError。
 * IO 失败抛 AgentGateLeaseError（fail-closed）。total 是调用方
 * 现读的全局上限。票据目录 dir/queue 与计数租约的
 * <base>/multi-model/queue 隔离，互不挡队。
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
  const queueDir = join(dir, "queue");
  if (signal?.aborted) throw cancelErrorFromSignal(signal, "stop");
  try {
    mkdirSync(queueDir, { recursive: true, mode: 0o700 });
  } catch (err) {
    throw new AgentGateLeaseError(
      `跨进程 agent 闸租约目录建不了（${dir}）：${err instanceof Error ? err.message : String(err)}；` +
      `fail-closed 拒绝取格（关租约可设 NYRA_LIMIT_AGENT_GATE_LEASE=0，换目录可设 NYRA_AGENT_GATE_LEASE_DIR）`);
  }
  const token = randomBytes(8).toString("hex");
  const fileName = `${process.pid}-${token}.json`;
  const filePath = join(dir, fileName);
  const deadline = waitMs > 0 ? Date.now() + waitMs : Number.POSITIVE_INFINITY;
  const ticketTtlMs = Math.max(5_000, pollMs * 4);
  // peer 不领票（不排队语义不变），但判定模拟在队票据不抢位。
  const ticket = queue ? new FileLeaseTicket({
    queueDir, token, cls, ticketTtlMs, messagePrefix: " agent 闸",
    queueFullMessage: `跨进程 agent 闸排队已满（等待上限 ${MAX_TICKETS}，租约目录 ${dir}）：本次运行被拒绝`,
  }) : null;
  const watcher = queue
    ? new LeaseWakeWatcher([dir, queueDir], (name) => name === fileName || name === ticket?.fileName)
    : null;

  const tryOnce = (): TryOnceResult => {
    // 短临界区：领票+扫+回收+模拟判定+建文件原子化（fileLock
    // 目录锁，只护毫秒段；拿不到锁按格满处理，外层决定等待/拒绝）。
    let releaseLock: () => void;
    try {
      releaseLock = acquireFileLock(dir, "agent-gate-lease", { timeoutMs: 2000, staleMs: 10_000, label: "跨进程 agent 闸租约" });
    } catch (err) {
      if (err instanceof FileLockError) return { admitted: false, rank: 1, free: 0 };
      throw new AgentGateLeaseError(
        `跨进程 agent 闸租约短锁拿不到（${dir}）：${err instanceof Error ? err.message : String(err)}；fail-closed 拒绝取格`);
    }
    try {
      const now = Date.now();
      let tickets = scanAndPruneTickets(queueDir, ticketTtlMs, now, " agent 闸", true);
      let ahead: TicketInfo[];
      if (ticket) {
        tickets = ticket.ensurePresent(tickets, now);
        ahead = tickets.filter((t) => t.seq < ticket.seq!);
      } else {
        ahead = tickets;
      }
      const counts = scanAndPrune(dir, ttlMs, now);
      const free = total - counts.total;
      // 按票序模拟前方准入：前方能用的空位先留给前方，类别受限
      // 的前方（撞保留格/子顶）跳过不堵后到者（见文件头）。
      const simulated = simulateTicketAdmission(ahead, total, counts);
      if (!canAdmitGlobal(cls, total, simulated)) {
        return { admitted: false, rank: ahead.length, free };
      }
      const record: LeaseRecord = { pid: process.pid, token, cls, createdAt: now };
      try {
        writeFileSync(filePath, JSON.stringify(record), { encoding: "utf-8", mode: 0o600, flag: "wx" });
      } catch (err) {
        throw new AgentGateLeaseError(
          `跨进程 agent 闸租约文件写不了（${filePath}）：${err instanceof Error ? err.message : String(err)}；fail-closed 拒绝取格`);
      }
      ticket?.drop(); // 占格成功同锁内撤票，后到者排位立即推进
      return { admitted: true, rank: ahead.length, free };
    } finally {
      releaseLock();
    }
  };

  try {
    for (;;) {
      if (signal?.aborted) throw cancelErrorFromSignal(signal, "stop");
      const result = tryOnce();
      if (result.admitted) break;
      if (!queue) {
        throw new AgentGateLeaseBusyError(`跨进程 agent 闸已满（全局上限 ${total}，租约目录 ${dir}）`);
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new AgentGateLeaseBusyError(
          `跨进程 agent 闸等待超时（全局上限 ${total}，等了 ${waitMs}ms，租约目录 ${dir}；等待上限可调 NYRA_LIMIT_AGENT_GATE_LEASE_WAIT_MS）`);
      }
      await watcher!.sleep(
        Math.min(fileLeasePollDelayMs(pollMs, result.rank, result.free), remaining), signal);
    }
  } catch (err) {
    ticket?.drop(); // 截止/取消/IO 失败撤票，不留幽灵队首
    throw err;
  } finally {
    watcher?.close();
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
 * 排队票据文件名：序号（锁内发号）-pid-token[-类别].json，序与
 * 回收只看文件名+mtime。计数租约票据无类别后缀（84 批格式不变）；
 * agent 闸票据带类别（85 批），内容损坏也不丢类别。无类别后缀
 * 的文件出现在 agent 闸 queue 里不是合法 agent 票据（旧版本从不
 * 写票据），扫描时忽略，与非票据名条目同口径。
 */
const TICKET_NAME_RE = /^(\d{16})-(\d+)-([0-9a-f]+)(?:-(owner|background|peer))?\.json$/;
/** 排队票据上限：超过按排队已满 fail-closed，防目录被塞爆时无界扫描/等待。 */
const MAX_TICKETS = 1024;

interface TicketInfo {
  seq: number;
  pid: number;
  cls: GateClass | null;
  name: string;
}

/** 一轮锁内判定的结果：rank=前方票据数，free=当前空位数（可负）。 */
interface TryOnceResult {
  admitted: boolean;
  rank: number;
  free: number;
}

/**
 * 自适应轮询间隔（85 批队首闲置优化）：有效队首（排位距空位
 * rank-free+1 ≤ 1，即下一个空位就轮到自己）短轮询
 * pollMs/10 钳 10–50ms，其余等待者 pollMs 不变。永不超过
 * pollMs——目录唤醒不可用时也不比 84 批更慢。
 */
export function fileLeasePollDelayMs(pollMs: number, rank: number, free: number): number {
  const base = Math.max(10, Math.floor(pollMs));
  if (rank - free + 1 <= 1) {
    return Math.min(base, Math.max(10, Math.min(50, Math.floor(base / 10))));
  }
  return base;
}

/**
 * 目录事件唤醒（85 批）：watch 租约目录与 queue 目录，只认
 * rename 事件（租约/票据的新建与删除；心跳 utimes 是 change，
 * 忽略免得周期性惊醒全部等待者），锁目录等非 .json 条目与自己
 * 的文件忽略。纯优化：watch 建不起来/报错/漏事件都静默回落
 * 自适应轮询，判定仍只在短锁内做，唤醒本身不放行、不抢位。
 */
class LeaseWakeWatcher {
  private readonly watchers: FSWatcher[] = [];
  private wake: (() => void) | null = null;
  private closed = false;

  constructor(dirs: string[], ignoreName: (name: string) => boolean) {
    for (const dir of dirs) {
      try {
        const watcher = watch(dir, { persistent: false }, (eventType, filename) => {
          if (this.closed || eventType !== "rename") return;
          if (typeof filename === "string" && filename.length > 0) {
            if (!filename.endsWith(".json") || ignoreName(filename)) return;
          }
          this.wake?.();
        });
        watcher.on("error", () => { /* 回落轮询 */ });
        watcher.unref?.();
        this.watchers.push(watcher);
      } catch { /* 该目录 watch 不可用，回落轮询 */ }
    }
  }

  /** 睡 ms，或被目录事件唤醒，或 signal abort 抛 CancelError。 */
  sleep(ms: number, signal: AbortSignal | null | undefined): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(cancelErrorFromSignal(signal, "stop"));
        return;
      }
      const done = (err?: unknown): void => {
        clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", onAbort);
        if (this.wake === wakeFn) this.wake = null;
        if (err !== undefined) reject(err);
        else resolve();
      };
      const timer = setTimeout(() => done(), ms);
      const onAbort = (): void => done(cancelErrorFromSignal(signal!, "stop"));
      const wakeFn = (): void => done();
      this.wake = wakeFn;
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  close(): void {
    this.closed = true;
    this.wake = null;
    for (const watcher of this.watchers) {
      try { watcher.close(); } catch { /* 已关 */ }
    }
    this.watchers.length = 0;
  }
}

/**
 * 在短锁内扫排队目录：回收过期（mtime 年龄 > 票据 TTL）与死 pid
 * 的票据，返回现存票据（序号升序）。票据内容损坏不影响判定
 * （序/pid/类别都在文件名里），新鲜且 pid 活着的票据一律算排在
 * 前面，fail-closed 公平。非票据名条目忽略；requireCls 时无类别
 * 后缀的票据也忽略（agent 闸口径，见 TICKET_NAME_RE 注释）。
 * messagePrefix 拼进报错（计数租约传 label、agent 闸传
 * " agent 闸"）。调用方须已持有短锁。
 */
function scanAndPruneTickets(
  queueDir: string, ticketTtlMs: number, now: number, messagePrefix: string, requireCls: boolean,
): TicketInfo[] {
  let names: string[];
  try {
    names = readdirSync(queueDir);
  } catch (err) {
    throw new AgentGateLeaseError(
      `跨进程${messagePrefix}排队目录读不了（${queueDir}）：${err instanceof Error ? err.message : String(err)}；fail-closed 拒绝取格`);
  }
  const tickets: TicketInfo[] = [];
  for (const name of names) {
    const m = TICKET_NAME_RE.exec(name);
    if (!m) continue;
    const cls = isGateClass(m[4]) ? m[4] : null;
    if (requireCls && cls === null) continue;
    const seq = Number(m[1]);
    const pid = Number(m[2]);
    const path = join(queueDir, name);
    let mtimeMs: number;
    try {
      mtimeMs = lstatSync(path).mtimeMs;
    } catch {
      continue; // 刚被持有者撤票/回收
    }
    if (now - mtimeMs > ticketTtlMs || !isPidAlive(pid)) {
      try { rmSync(path, { force: true }); } catch { /* 删不掉下轮再回收；本轮不计数 */ }
      continue;
    }
    tickets.push({ seq, pid, cls, name });
  }
  tickets.sort((a, b) => a.seq - b.seq);
  return tickets;
}

/**
 * 一张排队票据的持有状态（计数租约 84 批机制抽共用，85 批
 * agent 闸同享）：心跳刷 mtime 防被当过期回收；ensurePresent 在
 * 短锁内确认自己的票还在，不在（首次领票/原票被回收）就按现存
 * 最大序号+1 发号排队尾，票据上限 fail-closed；drop 撤票停心跳
 * 幂等。cls 非 null 时类别写进文件名（agent 闸），null 时保持
 * 计数租约原格式。
 */
class FileLeaseTicket {
  seq: number | null = null;
  private path: string | null = null;
  private readonly heartbeat: ReturnType<typeof setInterval>;
  private dropped = false;

  constructor(private readonly opts: {
    queueDir: string;
    token: string;
    cls: GateClass | null;
    ticketTtlMs: number;
    messagePrefix: string;
    queueFullMessage: string;
  }) {
    // 票据已被回收时 utimes 失败不报错——下轮 ensurePresent 发现
    // 票没了会重领排队尾，心跳闭包读最新 path 继续刷新票。
    this.heartbeat = setInterval(() => {
      if (!this.path) return;
      try {
        const now = new Date();
        utimesSync(this.path, now, now);
      } catch { /* 票已被回收，等重领 */ }
    }, Math.max(50, Math.floor(opts.ticketTtlMs / 3)));
    this.heartbeat.unref?.();
  }

  get fileName(): string | null {
    return this.path ? this.path.split(/[\\/]/).pop() ?? null : null;
  }

  /** 锁内确保自己的票在队：返回含自己票的现存票据（升序）。 */
  ensurePresent(tickets: TicketInfo[], now: number): TicketInfo[] {
    // 认票认自己的文件（名含 token），不只认序号：原票被回收后
    // 队列可能已空、新来者序号重起与旧序号相同，只认序号会把
    // 别人的票当自己的插队。
    let ownPresent = false;
    if (this.path !== null && this.seq !== null && tickets.some((t) => t.seq === this.seq)) {
      try { ownPresent = lstatSync(this.path).isFile(); } catch { ownPresent = false; }
    }
    if (ownPresent) return tickets;
    // 首次领票，或原票已被回收（本进程堵过票据 TTL）：锁内按
    // 现存最大序号+1 发号，排到队尾。队列空时序号从 1 重起——
    // 无等待者时无公平可言，锁内判定保证不与在队者撞号。
    if (tickets.length >= MAX_TICKETS) {
      throw new AgentGateLeaseBusyError(this.opts.queueFullMessage);
    }
    const seq = (tickets.length > 0 ? tickets[tickets.length - 1]!.seq : 0) + 1;
    const name = this.opts.cls
      ? `${String(seq).padStart(16, "0")}-${process.pid}-${this.opts.token}-${this.opts.cls}.json`
      : `${String(seq).padStart(16, "0")}-${process.pid}-${this.opts.token}.json`;
    const path = join(this.opts.queueDir, name);
    try {
      writeFileSync(path, JSON.stringify({
        pid: process.pid, token: this.opts.token, seq,
        ...(this.opts.cls ? { cls: this.opts.cls } : {}), createdAt: now,
      }), { encoding: "utf-8", mode: 0o600, flag: "wx" });
    } catch (err) {
      throw new AgentGateLeaseError(
        `跨进程${this.opts.messagePrefix}排队票据写不了（${this.opts.queueDir}）：${err instanceof Error ? err.message : String(err)}；fail-closed 拒绝取格`);
    }
    this.seq = seq;
    this.path = path;
    return [...tickets, { seq, pid: process.pid, cls: this.opts.cls, name }];
  }

  drop(): void {
    if (this.dropped) return;
    this.dropped = true;
    clearInterval(this.heartbeat);
    if (this.path) {
      try { rmSync(this.path, { force: true }); } catch { /* 过期回收兜底 */ }
      this.path = null;
      this.seq = null;
    }
  }
}

/**
 * 按票序模拟前方票据的类别准入（85 批 agent 闸）：前方票据能
 * 准入的依次占掉模拟空位（空位先留给前方，后到者不抢），类别
 * 受限准入不了的跳过（撞保留格的 background、撞子顶的 peer 不
 * 堵死能用该格的后到者）。返回模拟后的计数，调用方再判自己。
 * 无类别票据在 agent 闸扫描时已被过滤，这里按 peer 保守模拟
 * （占总顶+非 owner+peer 子顶，最挡人）兜底不放行。
 */
function simulateTicketAdmission(
  ahead: TicketInfo[], total: number, counts: { total: number; byClass: Record<GateClass, number> },
): { total: number; byClass: Record<GateClass, number> } {
  const simulated = { total: counts.total, byClass: { ...counts.byClass } };
  for (const ticket of ahead) {
    const cls = ticket.cls ?? "peer";
    if (canAdmitGlobal(cls, total, simulated)) {
      simulated.total += 1;
      simulated.byClass[cls] += 1;
    }
  }
  return simulated;
}

/**
 * 第 81 批计数型跨进程租约 + 第 84 批跨进程 FIFO 公平。
 *
 * 81 批：与 agent 闸租约同口径（短锁内扫+回收+判定+建文件、
 * 心跳续命、过期/死 pid 回收、损坏文件按占格、IO 失败
 * fail-closed），准入是纯计数 cap、无类别子顶，等待由调用方给
 * 绝对截止（deadlineMs，轮询到截止抛 AgentGateLeaseBusyError），
 * 不无限等。dir 须与 agent 闸租约目录分开（调用方用子目录）。
 *
 * 84 批 FIFO（此前轮询先到先得、后到进程可抢空位、饥饿无界）：
 * 每个取格者先在 dir/queue 下领一张排队票据——序号在同一把短锁
 * 内按现存最大序号+1 发（不靠各进程时钟），判定与建租约也在锁
 * 内：空位 free = cap - 现存租约数，只有排位 rank < free 的票据
 * 能占格（cap 个并行名额下队首 free 名放行），后到者即使看见
 * 空位也只能排队，空位先留给队首。票据靠心跳刷 mtime（间隔
 * 票据 TTL/3），票据 TTL = max(5s, pollMs×4)：持有进程死了
 * （死 pid）或事件循环堵过 TTL（mtime 过期）的票据被下轮扫描
 * 回收，不死等；被回收的等待者恢复后重新领票排到队尾（失去
 * 原排位，不插队）。截止/出错时撤自己的票据，不留幽灵队首。
 * 85 批队首闲置优化（与 agent 闸共用）：目录 rename 事件唤醒
 * （释放/撤票即重试）+ 有效队首短轮询、其余 pollMs 不变，
 * 唤醒丢失时队首闲置只剩短轮询间隔（10–50ms）。
 * 残余：①各进程 cap/TTL/pollMs 配置不一致时排位按各自 cap
 * 算、票据 TTL 随 pollMs 变（pollMs 差太大的进程票据可能被
 * 对方按过期回收重排队尾），公平只在同配置下成立（与 81 批
 * 全局上限同前提）；②旧版本进程不领票、仍可抢空位，混跑期间
 * 公平不保证；③票据被回收后重领排队尾，极端反复堵死仍可能
 * 多次失去排位——但每次等待都被调用方截止封顶，不无界饥饿；
 * ④watch 漏事件时回落短轮询/pollMs，不影响正确性。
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
  const queueDir = join(dir, "queue");
  try {
    mkdirSync(queueDir, { recursive: true, mode: 0o700 });
  } catch (err) {
    throw new AgentGateLeaseError(
      `跨进程${label}租约目录建不了（${dir}）：${err instanceof Error ? err.message : String(err)}；` +
      `fail-closed 拒绝取格（关租约可设 NYRA_LIMIT_AGENT_GATE_LEASE=0，换目录可设 NYRA_AGENT_GATE_LEASE_DIR）`);
  }
  const token = randomBytes(8).toString("hex");
  const fileName = `${process.pid}-${token}.json`;
  const filePath = join(dir, fileName);
  const ticketTtlMs = Math.max(5_000, pollMs * 4);
  const ticket = new FileLeaseTicket({
    queueDir, token, cls: null, ticketTtlMs, messagePrefix: label,
    queueFullMessage: `跨进程${label}排队已满（等待上限 ${MAX_TICKETS}，租约目录 ${dir}）：本次调用被拒绝`,
  });
  const watcher = new LeaseWakeWatcher(
    [dir, queueDir], (name) => name === fileName || name === ticket.fileName);

  const tryOnce = (): TryOnceResult => {
    let releaseLock: () => void;
    try {
      releaseLock = acquireFileLock(dir, "counting-lease", { timeoutMs: 2000, staleMs: 10_000, label: `跨进程${label}租约` });
    } catch (err) {
      if (err instanceof FileLockError) return { admitted: false, rank: 1, free: 0 };
      throw new AgentGateLeaseError(
        `跨进程${label}租约短锁拿不到（${dir}）：${err instanceof Error ? err.message : String(err)}；fail-closed 拒绝取格`);
    }
    try {
      const now = Date.now();
      const tickets = ticket.ensurePresent(
        scanAndPruneTickets(queueDir, ticketTtlMs, now, "计数租约", false), now);
      const counts = scanAndPrune(dir, ttlMs, now);
      const free = cap - counts.total;
      const rank = tickets.filter((t) => t.seq < ticket.seq!).length;
      if (free <= 0 || rank >= free) return { admitted: false, rank, free };
      const record: LeaseRecord = { pid: process.pid, token, cls: "background", createdAt: now };
      try {
        writeFileSync(filePath, JSON.stringify(record), { encoding: "utf-8", mode: 0o600, flag: "wx" });
      } catch (err) {
        throw new AgentGateLeaseError(
          `跨进程${label}租约文件写不了（${filePath}）：${err instanceof Error ? err.message : String(err)}；fail-closed 拒绝取格`);
      }
      // 占格成功同锁内撤票：后到者下一轮看到的排位即已推进。
      ticket.drop();
      return { admitted: true, rank, free };
    } finally {
      releaseLock();
    }
  };

  try {
    for (;;) {
      const result = tryOnce();
      if (result.admitted) break;
      const remaining = opts.deadlineMs - Date.now();
      if (remaining <= 0) {
        throw new AgentGateLeaseBusyError(
          `跨进程${label}并发已满（全局上限 ${cap}，租约目录 ${dir}）：截止时间前没拿到调用名额，本次调用被拒绝`);
      }
      await watcher.sleep(
        Math.min(fileLeasePollDelayMs(pollMs, result.rank, result.free), remaining), null);
    }
  } catch (err) {
    ticket.drop(); // 截止/IO 失败撤票，不留幽灵队首挡后面的人
    throw err;
  } finally {
    watcher.close();
  }
  return makeFileLease(filePath, token, ttlMs);
}
