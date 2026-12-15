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
// 诚实边界：这是进程内闸，不是跨进程锁——多进程各跑一份闸，
// 总并发是各进程上限之和。占格期间含审批等待（格子按任务树
// 生命周期持有，不按模型调用持有），审批久等会占着格子。
// 本模块是叶子模块：只 import resourceLimits.limitFromEnv 与
// cancel.ts，任何模块都能 import，不形成循环。
import { limitFromEnv } from "./resourceLimits.ts";
import { cancelErrorFromSignal } from "./cancel.ts";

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
  activeByClass: Record<GateClass, number>;
  queuedByClass: Record<GateClass, number>;
  total: number;
  queueMax: number;
}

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
  private activeByClass: Record<GateClass, number> = { owner: 0, background: 0, peer: 0 };
  private waiters: Waiter[] = [];
  private seq = 0;

  constructor(caps: () => AgentGateCaps) {
    this.capsFn = caps;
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
   * 取一格。owner/background 拿不到时有界排队（队列满抛
   * AgentGateBusyError）；peer 不排队直接拒。signal abort 时摘除
   * 等待者并抛 CancelError（裸 AbortError 映射 stop）。
   */
  async acquire(cls: GateClass, signal?: AbortSignal | null): Promise<GateLease> {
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
    return {
      release: (): void => {
        if (released) return;
        released = true;
        this.activeByClass[cls] = Math.max(0, this.activeByClass[cls] - 1);
        this.pump();
      },
    };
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
      activeByClass: { ...this.activeByClass },
      queuedByClass,
      total: caps.total,
      queueMax: caps.queueMax,
    };
  }
}

/**
 * 进程单例：每次 acquire 现读环境变量（改 NYRA_LIMIT_AGENT_RUNS /
 * NYRA_LIMIT_AGENT_RUN_QUEUE 下一次取格即生效，不用重启）。
 * 默认总顶 8（1–64）、排队上限 32（0–1000；0 = 不排队直接拒）。
 */
export const agentGate = new AgentGate(() => ({
  total: limitFromEnv("AGENT_RUNS", 8, 1, 64),
  queueMax: limitFromEnv("AGENT_RUN_QUEUE", 32, 0, 1000),
}));

/**
 * 第 68 批：闸外根路径直调 provider 的入口层包法——整段操作取一格，
 * fn 结束（成功/抛错）都释放。只许在根入口用：已借格的树内路径
 * （reviewer/judge/hook/multi_model/autoCompact 等）再 acquire 会
 * 自我排队甚至死锁，绝不能包。排队满时 acquire 抛
 * AgentGateBusyError，由各入口按自己的语义收（规划失败/跳过标记/
 * 回落等），这里不吞。signal 可省略（不传或传 null 都不挂取消）。
 * 第 69 批：手动 compact（CLI /compact、--compact、compactSessionFile）
 * 同样整段走本 helper（owner）；workflow 的 llm/协调者 acquire 传
 * 运行级 signal，排队等待可取消。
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
    return await fn();
  } finally {
    lease.release();
  }
}
