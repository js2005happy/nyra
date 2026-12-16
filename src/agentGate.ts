// src/agentGate.ts — 全局并发 agent 闸（第 55 批）。
//
// 问题：此前并发只靠各入口自己的队列/上限（网关会话、Bot 队列、
// 并行委派线程数），跨入口叠加没有总顶——定时任务、群聊、peer
// 派发、工作流 llm 步同时涌进来时，进程内能同时跑多少棵任务树
// 没人管，模型调用与工具执行一起放大。本模块给进程内所有根任务
// 树一个共同的闸：按根任务树计格（子 agent 借用父级格子，不另
// 占），三类分开调度：
//   - owner（机主交互）：优先，且 total>=2 时保留 1 格不给非 owner，
//     后台再忙机主也能插进来；
//   - background（定时/群计划/工作流等后台）：有界排队；
//   - peer（对端派发）：不排队，拿不到格直接拒，且子顶
//     floor(total/2)（至少 1），对端流量吃不满整闸。
// owner 优先不能把 background 饿死：等待者被后到的 owner 越队
// >=4 次后强制先行（计数判定，不断墙钟，测试确定性）。
//
// 同树重入（第 74 批）：根任务树在 withGateSlot / runWithGateLease
// 作用域里同步等待子工作（典型：agent 任务等 workflow 步）时，
// 作用域内的 acquire 借用根格、不另占——上限=1 时不再父等子、
// 子等格互等。作用域靠 AsyncLocalStorage 显式建立：同上下文里
// 先后两次 acquire 是兄弟根任务、照常排队，绝不凭 enterWith
// 猜父子（猜错会把无关任务算进同一棵树、闸形同虚设）。借用
// 不计数（stats.borrowed 单独记在途借用数），借用 release 是
// no-op，根格只由根 release。
//
// 跨进程租约（第 74 批，默认关）：NYRA_LIMIT_AGENT_GATE_LEASE=1
// 时根格再占一个文件租约（agentGateLease.ts，动态 import，
// 默认关时不拉文件锁链、不写任何文件，单进程行为不变）。
// 借用格不占文件租约（同一棵树只占一格，跨进程同理）。
//
// 诚实边界：默认仍是进程内闸——不开租约时多进程各跑一份闸，
// 总并发是各进程上限之和。占格期间含审批等待（格子按任务树
// 生命周期持有，不按模型调用持有），审批久等会占着格子。
// 本模块是叶子模块：只 import resourceLimits.limitFromEnv、
// cancel.ts、version.resolveHome 与 node 内置，租约模块只在
// 开租约时动态 import，任何模块都能 import，不形成循环。
import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";
import { limitFromEnv } from "./resourceLimits.ts";
import { cancelErrorFromSignal } from "./cancel.ts";
import { resolveHome } from "./version.ts";

export type GateClass = "owner" | "background" | "peer";

export interface GateLease {
  release(): void;
}

/** 闸满/排队满/peer 子顶触顶时的拒绝。文案含上限与可调 env 名。 */
export class AgentGateBusyError extends Error {
  readonly gateClass: GateClass;
  readonly limit: number;
  constructor(gateClass: GateClass, limit: number, message: string) {
    super(message);
    this.name = "AgentGateBusyError";
    this.gateClass = gateClass;
    this.limit = limit;
  }
}

export interface AgentGateCaps {
  total: number;
  queueMax: number;
}

export interface AgentGateStats {
  active: number;
  queued: number;
  /** 同树借用在途数（第 74 批）：借根格、不另占格，只为可见性计数。 */
  borrowed: number;
  activeByClass: Record<GateClass, number>;
  queuedByClass: Record<GateClass, number>;
  total: number;
  queueMax: number;
}

/**
 * 跨进程文件租约配置（第 74 批）。leaseConfig 回调每次 acquire
 * 现读，返回 null = 不开租约（默认）。dir 是各进程共享的租约
 * 目录；ttlMs 是心跳过期回收阈值；pollMs 是格满轮询间隔；
 * waitMs 是 owner/background 等租约的上限（0 = 等到取消为止）。
 */
export interface AgentGateLeaseConfig {
  dir: string;
  ttlMs: number;
  pollMs: number;
  waitMs: number;
}

export interface AgentGateOptions {
  leaseConfig?: () => AgentGateLeaseConfig | null;
}

/** 租约对象上挂的树身份（符号键，不进公开形状）：作用域与借用判定用。 */
const GATE_LEASE_META = Symbol("nyra.gateLeaseMeta");
interface GateLeaseMeta {
  gate: AgentGate;
  isActive: () => boolean;
}
type LeaseWithMeta = GateLease & { [GATE_LEASE_META]?: GateLeaseMeta };

/** 当前异步上下文里各闸的根树身份（显式作用域建立，见文件头）。 */
const gateTreeScope = new AsyncLocalStorage<Map<AgentGate, GateLeaseMeta>>();

/** background 等待者被 owner 越队多少次后强制先行。 */
const STARVATION_OVERTAKES = 4;

interface Waiter {
  cls: GateClass;
  seq: number;
  overtakes: number;
  resolve: (lease: GateLease) => void;
  reject: (err: unknown) => void;
  onAbort: (() => void) | null;
  signal: AbortSignal | null;
  settled: boolean;
}

export class AgentGate {
  private readonly capsFn: () => AgentGateCaps;
  private readonly leaseConfigFn: (() => AgentGateLeaseConfig | null) | null;
  private activeByClass: Record<GateClass, number> = { owner: 0, background: 0, peer: 0 };
  private borrowedActive = 0;
  private waiters: Waiter[] = [];
  private seq = 0;

  constructor(caps: () => AgentGateCaps, opts: AgentGateOptions = {}) {
    this.capsFn = caps;
    this.leaseConfigFn = opts.leaseConfig ?? null;
  }

  private caps(): AgentGateCaps {
    const raw = this.capsFn();
    const total = Number.isFinite(raw.total) ? Math.max(1, Math.floor(raw.total)) : 1;
    const queueMax = Number.isFinite(raw.queueMax) ? Math.max(0, Math.floor(raw.queueMax)) : 0;
    return { total, queueMax };
  }

  private activeTotal(): number {
    return this.activeByClass.owner + this.activeByClass.background + this.activeByClass.peer;
  }

  private nonOwnerActive(): number {
    return this.activeByClass.background + this.activeByClass.peer;
  }

  /** 现在能不能给 cls 一格（总顶 + 机主保留格 + peer 子顶）。 */
  private canAdmit(cls: GateClass, total: number): boolean {
    if (this.activeTotal() >= total) return false;
    if (cls !== "owner" && total >= 2 && this.nonOwnerActive() >= total - 1) return false;
    if (cls === "peer" && this.activeByClass.peer >= Math.max(1, Math.floor(total / 2))) return false;
    return true;
  }

  private busyError(cls: GateClass, caps: AgentGateCaps, queueFull: boolean): AgentGateBusyError {
    if (queueFull) {
      return new AgentGateBusyError(cls, caps.queueMax,
        `并发 agent 闸排队已满（等待上限 ${caps.queueMax}，总并发上限 ${caps.total}）：本次运行被拒绝，稍后再试；上限可调 NYRA_LIMIT_AGENT_RUN_QUEUE / NYRA_LIMIT_AGENT_RUNS`);
    }
    if (cls === "peer") {
      const peerCap = Math.max(1, Math.floor(caps.total / 2));
      return new AgentGateBusyError(cls, peerCap,
        `并发 agent 闸已满（对端任务子顶 ${peerCap}、总并发上限 ${caps.total}）：对端任务不排队，本次派发被拒绝；总上限可调 NYRA_LIMIT_AGENT_RUNS`);
    }
    return new AgentGateBusyError(cls, caps.total,
      `并发 agent 闸已满（总并发上限 ${caps.total}）：本次运行被拒绝，稍后再试；上限可调 NYRA_LIMIT_AGENT_RUNS`);
  }

  /**
   * 取一格。已在同闸根树作用域内（withGateSlot / runWithGateLease
   * 建立）且根格还活着时借用根格直接返回——同树同步等待子工作
   * 不再二次排队，上限=1 不互等；借用 release 是 no-op。
   * 否则走进程内闸（owner/background 有界排队、peer 直接拒），
   * 开了跨进程租约时再占文件租约（格满轮询可取消，peer 直接
   * 拒，IO 失败 fail-closed 抛错）。signal abort 抛 CancelError
   * （裸 AbortError 映射 stop），排队/轮询等待者都被摘除。
   */
  async acquire(cls: GateClass, signal?: AbortSignal | null): Promise<GateLease> {
    if (signal?.aborted) throw cancelErrorFromSignal(signal, "stop");
    const meta = gateTreeScope.getStore()?.get(this);
    if (meta && meta.isActive()) {
      this.borrowedActive += 1;
      let released = false;
      const borrowed: LeaseWithMeta = {
        [GATE_LEASE_META]: meta,
        release: (): void => {
          if (released) return;
          released = true;
          this.borrowedActive = Math.max(0, this.borrowedActive - 1);
        },
      };
      return borrowed;
    }
    const local = await this.acquireLocal(cls, signal);
    const leaseConfig = this.leaseConfigFn ? this.leaseConfigFn() : null;
    if (!leaseConfig) return local;
    // 跨进程租约二段：本地格先占（等租约期间占本进程一格，
    // 机主保留格兜底），文件租约拿不到/被取消/IO 失败都把
    // 本地格还回去，不漏格。租约模块动态 import：默认关时
    // 不拉 fileLock/config 链。
    try {
      const { acquireAgentGateFileLease, AgentGateLeaseBusyError } = await import("./agentGateLease.ts");
      const fileLease = await acquireAgentGateFileLease({
        cls,
        total: this.caps().total,
        queue: cls !== "peer",
        signal: signal ?? null,
        config: leaseConfig,
      }).catch((err: unknown) => {
        if (err instanceof AgentGateLeaseBusyError) {
          throw this.busyError(cls, this.caps(), false);
        }
        throw err;
      });
      let released = false;
      const localMeta = (local as LeaseWithMeta)[GATE_LEASE_META];
      const combined: LeaseWithMeta = {
        ...(localMeta ? { [GATE_LEASE_META]: localMeta } : {}),
        release: (): void => {
          if (released) return;
          released = true;
          try { fileLease.release(); } finally { local.release(); }
        },
      };
      return combined;
    } catch (err) {
      local.release();
      throw err;
    }
  }

  /** 进程内取格（原 acquire 本体）：排队/拒绝/取消语义不变。 */
  private async acquireLocal(cls: GateClass, signal?: AbortSignal | null): Promise<GateLease> {
    if (signal?.aborted) throw cancelErrorFromSignal(signal, "stop");
    // caps 现读可能已放宽（env 改大）：先放行排队者，新到者不插队。
    this.pump();
    const caps = this.caps();
    // peer 不排队：能进直接进，进不去直接拒（不进等待队列）。
    if (cls === "peer") {
      if (!this.canAdmit(cls, caps.total)) throw this.busyError(cls, caps, false);
      return this.grant(cls);
    }
    // owner/background：先看能不能立即进——但队列里已有等待者时，
    // 只有 owner 能凭保留格/优先权越队（越队计数给防饿死用），
    // background 新到者不许插队到先到的等待者前面。
    const queuedAhead = this.waiters.length > 0;
    if (this.canAdmit(cls, caps.total) && (!queuedAhead || cls === "owner")) {
      if (cls === "owner") this.noteOvertakes(Number.POSITIVE_INFINITY);
      return this.grant(cls);
    }
    if (this.waiters.length >= caps.queueMax) throw this.busyError(cls, caps, true);
    return new Promise<GateLease>((resolve, reject) => {
      const waiter: Waiter = {
        cls, seq: this.seq++, overtakes: 0, resolve, reject,
        onAbort: null, signal: signal ?? null, settled: false,
      };
      if (signal) {
        const onAbort = (): void => {
          if (waiter.settled) return;
          waiter.settled = true;
          this.waiters = this.waiters.filter((w) => w !== waiter);
          reject(cancelErrorFromSignal(signal, "stop"));
        };
        waiter.onAbort = onAbort;
        signal.addEventListener("abort", onAbort, { once: true });
      }
      this.waiters.push(waiter);
      // 入队后再泵一次：caps 现读可能已放宽，或保留格刚空出来。
      this.pump();
    });
  }

  /** owner 抢先入格时，给排在它前面的 background 等待者记一次越队。 */
  private noteOvertakes(beforeSeq: number): void {
    for (const w of this.waiters) {
      if (w.cls === "background" && w.seq < beforeSeq) w.overtakes += 1;
    }
  }

  private grant(cls: GateClass): GateLease {
    this.activeByClass[cls] += 1;
    let released = false;
    const lease: LeaseWithMeta = {
      [GATE_LEASE_META]: { gate: this, isActive: () => !released },
      release: (): void => {
        if (released) return;
        released = true;
        this.activeByClass[cls] = Math.max(0, this.activeByClass[cls] - 1);
        this.pump();
      },
    };
    return lease;
  }

  /**
   * 有空格时按调度序放行等待者：被越队 >=4 次的 background 强制
   * 先行（最早者），其次 owner（FIFO），其次 background（FIFO）。
   * owner 放行时给排在它前面的 background 记越队。放行一个后
   * 重新判定（caps 现读，环境变量改了下一格就生效）。
   */
  private pump(): void {
    for (;;) {
      if (this.waiters.length === 0) return;
      const { total } = this.caps();
      const admissible = this.waiters.filter((w) => this.canAdmit(w.cls, total));
      if (admissible.length === 0) return;
      const starved = admissible.find((w) => w.cls === "background" && w.overtakes >= STARVATION_OVERTAKES);
      const pick = starved
        ?? admissible.find((w) => w.cls === "owner")
        ?? admissible[0]!;
      this.waiters = this.waiters.filter((w) => w !== pick);
      if (pick.cls === "owner") this.noteOvertakes(pick.seq);
      pick.settled = true;
      if (pick.signal && pick.onAbort) pick.signal.removeEventListener("abort", pick.onAbort);
      pick.resolve(this.grant(pick.cls));
    }
  }

  stats(): AgentGateStats {
    const caps = this.caps();
    const queuedByClass: Record<GateClass, number> = { owner: 0, background: 0, peer: 0 };
    for (const w of this.waiters) queuedByClass[w.cls] += 1;
    return {
      active: this.activeTotal(),
      queued: this.waiters.length,
      borrowed: this.borrowedActive,
      activeByClass: { ...this.activeByClass },
      queuedByClass,
      total: caps.total,
      queueMax: caps.queueMax,
    };
  }
}

/**
 * 跨进程租约 env 现读（第 74 批）：NYRA_LIMIT_AGENT_GATE_LEASE=1
 * 才开（默认关，单进程零变化）；目录默认 ~/.nyra/agent-gate-leases
 * （resolveHome 口径，NYRA_HOME 生效），NYRA_AGENT_GATE_LEASE_DIR
 * 可改（多 home 共用一闸时各进程设同一个目录）；TTL 默认 30 秒
 * （3–600 秒，心跳 TTL/3、过期回收）、轮询默认 250ms
 * （25–5000ms）、等待上限默认 0=等到取消（0–3600000ms，设了
 * 超时抛 BusyError，防跨进程同步等待互等到天荒地老）。
 */
function agentGateLeaseConfigFromEnv(): AgentGateLeaseConfig | null {
  if (limitFromEnv("AGENT_GATE_LEASE", 0, 0, 1) !== 1) return null;
  const dirOverride = process.env["NYRA_AGENT_GATE_LEASE_DIR"];
  return {
    dir: dirOverride && dirOverride.trim() ? dirOverride.trim() : join(resolveHome(), "agent-gate-leases"),
    ttlMs: limitFromEnv("AGENT_GATE_LEASE_TTL_MS", 30_000, 3_000, 600_000),
    pollMs: limitFromEnv("AGENT_GATE_LEASE_POLL_MS", 250, 25, 5_000),
    waitMs: limitFromEnv("AGENT_GATE_LEASE_WAIT_MS", 0, 0, 3_600_000),
  };
}

/**
 * 进程单例：每次 acquire 现读环境变量（改 NYRA_LIMIT_AGENT_RUNS /
 * NYRA_LIMIT_AGENT_RUN_QUEUE 下一次取格即生效，不用重启）。
 * 默认总顶 8（1–64）、排队上限 32（0–1000；0 = 不排队直接拒）。
 */
export const agentGate = new AgentGate(
  () => ({
    total: limitFromEnv("AGENT_RUNS", 8, 1, 64),
    queueMax: limitFromEnv("AGENT_RUN_QUEUE", 32, 0, 1000),
  }),
  { leaseConfig: agentGateLeaseConfigFromEnv },
);

/**
 * 在根格作用域里跑 fn（第 74 批）：作用域内的同闸 acquire 借用
 * 这格、不另占——根任务同步等待子工作（workflow 步等）时上限=1
 * 不互等。直接 acquire 的根入口（如 Agent.runLoop）取格后用本
 * 函数包住整棵树的执行即可获得同树借用；不包的入口行为不变
 * （嵌套 acquire 照常排队）。lease 不是本模块发的（无树身份）
 * 时原样跑 fn，不假装有作用域。
 */
export function runWithGateLease<T>(lease: GateLease, fn: () => Promise<T>): Promise<T> {
  const meta = (lease as LeaseWithMeta)[GATE_LEASE_META];
  if (!meta) return fn();
  const next = new Map(gateTreeScope.getStore());
  next.set(meta.gate, meta);
  return gateTreeScope.run(next, fn);
}

/**
 * 第 68 批：闸外根路径直调 provider 的入口层包法——整段操作取一格，
 * fn 结束（成功/抛错）都释放。第 74 批借格语义落地后，树内路径
 * （reviewer/judge/smart 评审，第 76 批已中央包本 helper）在根格
 * 作用域内 acquire 借格、不另占，上限=1 不互等；但没有作用域时
 * 同上下文二次 acquire 仍是兄弟根任务照常排队——调用方须确保根
 * 入口经 runWithGateLease / 本 helper 建立作用域。排队满时 acquire 抛
 * AgentGateBusyError，由各入口按自己的语义收（规划失败/跳过标记/
 * 回落等），这里不吞。signal 可省略（不传或传 null 都不挂取消）。
 * 第 69 批：手动 compact（CLI /compact、--compact、compactSessionFile）
 * 同样整段走本 helper（owner）；workflow 的 llm/协调者 acquire 传
 * 运行级 signal，排队等待可取消。
 * 第 74 批：fn 在根格作用域里跑（runWithGateLease）——fn 内同步
 * 等待的子工作（workflow 步等）再 acquire 借根格，上限=1 不互等；
 * 作用域外行为不变。
 */
export function withGateSlot<T>(cls: GateClass, fn: () => Promise<T>): Promise<T>;
export function withGateSlot<T>(
  cls: GateClass,
  signal: AbortSignal | null | undefined,
  fn: () => Promise<T>,
): Promise<T>;
export async function withGateSlot<T>(
  cls: GateClass,
  signalOrFn: AbortSignal | null | undefined | (() => Promise<T>),
  maybeFn?: () => Promise<T>,
): Promise<T> {
  const fn = (typeof signalOrFn === "function" ? signalOrFn : maybeFn)!;
  const signal = typeof signalOrFn === "function" ? null : signalOrFn;
  const lease = await agentGate.acquire(cls, signal);
  try {
    return await runWithGateLease(lease, fn);
  } finally {
    lease.release();
  }
}
