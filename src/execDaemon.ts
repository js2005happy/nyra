// src/execDaemon.ts — 本地执行守护进程（权限分离的最小可用形态）。
//
// 由来：拆解一个 Electron agent（Cursor 换皮版 "Grok Bot"）时看到它的
// `local-exec-daemon`：**shell 不在 agent 进程里跑，而在独立进程里跑**，两者只经一个
// 本地 socket 上的行协议通信。这样做的价值不是"更快"，而是可划边界：
//
//   · agent 进程被提示注入攻陷 → 攻击者拿到的是"能发 exec 请求的客户端"，不是"能直接
//     spawn 的进程"；daemon 端可以独立限权（改用户、加 seccomp/Job Object、只挂载工作目录）
//   · daemon 可以独立重启/审计/记日志，agent 崩了不影响正在跑的命令
//
// 本文件只做**机制**，不改现有工具链：
//   1. 行协议（JSON Lines）+ 一次性 token 鉴权
//   2. daemon 端：每条 exec 一个子进程，流式回传 stdout/stderr，最后回 exit
//   3. 客户端：`run()` 聚合成 Nyra 现有工具层需要的形状
//
// 第 74 批（66 批登记）：命令执行沙箱化——默认 auto 走既有沙箱后端
// （Linux bwrap / macOS Seatbelt / Windows 与无后端机器工具级降级），
// 显式 OS 后端不可用时构造期 fail-closed 不启动，口径与 shell 工具
// 一致，分发与降级规则见 src/execDaemonSandbox.ts。allowedRoots/token/
// 连接与 spawn 闸语义不变；沙箱 workdir = 请求 cwd（未给则 daemon 的
// cwd），allowedRoots 仍是 cwd 门，OS 沙箱在此之上把写面收进 workdir。
//
// 零运行时依赖（node 内置 + 叶模块 childEnv 的环境白名单 + 沙箱后端）。

import { createServer, connect, type Server, type Socket } from "node:net";
import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { resolve } from "node:path";
import { buildChildEnv } from "./childEnv.ts";
import { limitFromEnv } from "./resourceLimits.ts";
import { existsSync } from "node:fs";
import { canonicalizePath } from "./pathGuard.ts";
import { killProcessTree, registerTrackedProcessTree, treeSpawnOptions } from "./procTree.ts";
import {
  assertResolvedSandboxPolicy, execSandboxFallbackNotice, resolveExecDaemonSandbox, runExecDaemonSandboxed,
  type ExecDaemonSandboxOptions, type ResolvedSandbox, type SandboxProbe,
} from "./execDaemonSandbox.ts";

export type { ExecDaemonSandboxOptions } from "./execDaemonSandbox.ts";

/** 协议版本：客户端与服务端各带一份，不匹配就拒绝（避免半升级错配）。 */
export const EXEC_PROTOCOL_VERSION = 1;

export interface ExecRequest {
  id: string;
  type: "exec";
  v: number;
  token: string;
  command: string;
  cwd?: string | undefined;
  /** 毫秒。 */
  timeoutMs?: number;
}

export type ExecEvent =
  | { id: string; type: "stdout"; text: string }
  | { id: string; type: "stderr"; text: string }
  | { id: string; type: "exit"; code: number | null; timedOut: boolean; error?: string }
  | { id: string; type: "denied"; reason: string };

export interface ExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  error?: string | undefined;
}

/** 单行 JSON 编解码（协议只允许一行一个消息，避免粘包歧义）。 */
export function encodeMessage(msg: unknown): string {
  return JSON.stringify(msg) + "\n";
}

/** 从缓冲区里切出完整行；返回 [消息数组, 剩余缓冲]。坏行直接丢弃并计数。 */
export function decodeLines(buffer: string): { messages: Record<string, unknown>[]; rest: string; dropped: number } {
  const parts = buffer.split("\n");
  const rest = parts.pop() ?? "";
  const messages: Record<string, unknown>[] = [];
  let dropped = 0;
  for (const line of parts) {
    const t = line.trim();
    if (!t) continue;
    try {
      const v = JSON.parse(t) as unknown;
      if (v && typeof v === "object") messages.push(v as Record<string, unknown>);
      else dropped += 1;
    } catch {
      dropped += 1;
    }
  }
  return { messages, rest, dropped };
}

export interface ExecDaemonOptions {
  /** 绑定的地址，默认只回环（**不要**绑 0.0.0.0：那等于把 shell 暴露到局域网）。 */
  host?: string;
  /**
   * 第 51 批：host 非回环时必须显式给 true 才启动，否则抛错——把 shell
   * 暴露到局域网/公网只能是操作者的显式选择，不能靠传错 host 误开。
   */
  allowRemote?: boolean;
  /** 端口，0 = 由系统分配。 */
  port?: number;
  /** 一次性 token；不给则自动生成。给了就须 ≥16 字符（第 51 批）。 */
  token?: string;
  /** 允许执行的最长时间，超过即杀（防止客户端不传超时把 daemon 拖死）。 */
  maxTimeoutMs?: number;
  /** 允许的工作目录白名单（前缀匹配）；空 = 不限制 cwd（沙箱 workdir 落请求 cwd，未给则 daemon 的 cwd）。 */
  allowedRoots?: string[];
  /**
   * 第 74 批：沙箱选择（与 shell 工具 ctx.sandbox 同形）。不给默认
   * auto（读 NYRA_SANDBOX 等环境变量）：有 OS 后端进沙箱、没有降级
   * 工具级并首次执行提示；显式 bwrap/seatbelt/jobobject 不可用时
   * 构造期抛错 fail-closed；显式 local 退出 OS 沙箱。见
   * src/execDaemonSandbox.ts 的口径表。
   */
  sandbox?: ExecDaemonSandboxOptions;
  /** 沙箱探测覆盖（仅测试用，透传 resolveSandboxBackend 的 probe）。 */
  sandboxProbe?: SandboxProbe;
}

export interface ExecDaemon {
  port: number;
  token: string;
  /** 第 74 批：已解析的沙箱（后端/级别/模式/网络），调用方据此知情。 */
  sandbox: ResolvedSandbox;
  close: () => Promise<void>;
}

const DEFAULT_MAX_TIMEOUT_MS = 10 * 60 * 1000;

/** 第 46 批：单连接入站缓冲上限（服务端与客户端同口径），超限断连。 */
export const EXEC_MAX_BUFFER_BYTES = 256 * 1024;
/** 第 46 批：daemon 同时连接数上限，超出的连接直接断开。 */
export const EXEC_MAX_CONNECTIONS = 16;
/** 第 51 批：token 最短长度（字符）；空/短 token 构造即抛错。 */
export const EXEC_MIN_TOKEN_LENGTH = 16;
/** 第 51 批：单连接 denied 上限，达到即关连接（防同一连接无限试 token）。 */
export const EXEC_MAX_DENIED_PER_CONNECTION = 8;
/** 第 46 批：客户端 stdout/stderr 各自的聚合上限，超限截断并标注。 */
export const EXEC_MAX_OUTPUT_BYTES = 1024 * 1024;
const EXEC_TRUNCATED_MARK = "\n[输出已截断：超过 1 MiB 上限]";

function assertExecToken(token: unknown): asserts token is string {
  if (typeof token !== "string" || token.length < EXEC_MIN_TOKEN_LENGTH) {
    throw new Error(`exec daemon token 须至少 ${EXEC_MIN_TOKEN_LENGTH} 字符（空/短 token 不接受）`);
  }
}

/** host 是不是回环绑定地址（127.0.0.0/8、localhost、::1）。 */
function isLoopbackBindHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  if (h === "localhost" || h === "::1" || h === "[::1]") return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

/**
 * 起一个执行守护进程（仍在**当前进程**里，但边界已经存在：
 * 它只认带 token 的 exec 请求，且可以把限权做在子进程 spawn 上）。
 *
 * 真要把边界做实，就把它作为独立 node 进程启动（`node src/execDaemon.ts`），
 * 用 `allowedRoots` 收窄目录；第 74 批起命令默认进 OS 沙箱（auto），
 * 再叠系统账号可进一步收窄。
 */
export async function startExecDaemon(opts: ExecDaemonOptions = {}): Promise<ExecDaemon> {
  const host = opts.host ?? "127.0.0.1";
  // 第 51 批：非回环绑定须显式 allowRemote，否则构造期抛错、不监听。
  if (!isLoopbackBindHost(host) && opts.allowRemote !== true) {
    throw new Error(`exec daemon host ${host} 不是回环地址：绑非回环等于把 shell 暴露出去，确要如此须显式给 allowRemote: true`);
  }
  if (opts.token !== undefined) assertExecToken(opts.token);
  // 第 74 批：沙箱构造期解析——显式 OS 后端不可用/e2b/非法值直接抛错
  // 不监听（fail-closed，与 shell 工具解析失败不跑命令同口径，只是
  // daemon 提前到启动时，免得起来了每条命令才失败）。
  const sandbox = resolveExecDaemonSandbox(opts.sandbox, opts.sandboxProbe);
  let sandboxFallbackWarned = false;
  const token = opts.token ?? randomBytes(16).toString("hex");
  const maxTimeout = opts.maxTimeoutMs ?? DEFAULT_MAX_TIMEOUT_MS;
  const roots = (opts.allowedRoots ?? []).map((r) => r.replace(/[\\/]+$/, ""));
  // 第 55 批连接与 spawn 闸（启动时快照 env 上限）。
  const connLimit = limitFromEnv("EXEC_CONNECTIONS", EXEC_MAX_CONNECTIONS, 1, 1000);
  const spawnsPerConnection = limitFromEnv("EXEC_SPAWNS_PER_CONNECTION", 4, 1, 256);
  const spawnsTotalLimit = limitFromEnv("EXEC_SPAWNS_TOTAL", 16, 1, 1000);
  const helloMs = limitFromEnv("EXEC_HELLO_MS", 10000, 500, 120000);
  let spawnsTotal = 0;
  const spawnsBySocket = new Map<Socket, number>();
  const liveChildren = new Set<{ killTree: () => void }>();

  const connections = new Set<Socket>();
  const server: Server = createServer((socket: Socket) => {
    // 第 55 批：连接数上限 env 化；超限先写 denied 行再 end，
    // 不再静默 destroy（对端能知道为什么被拒、上限是多少）。
    if (connections.size >= connLimit) {
      try {
        socket.end(encodeMessage({
          id: "", type: "denied",
          reason: `exec daemon 连接已满（上限 ${connLimit}，NYRA_LIMIT_EXEC_CONNECTIONS）`,
        } satisfies ExecEvent));
      } catch { try { socket.destroy(); } catch { /* ignore */ } }
      return;
    }
    connections.add(socket);
    // 第 55 批：首请求截止——连上后 helloMs 内没发来第一条请求
    // 就 denied + 关连接，不让空连接无限占名额。
    let sawFirstRequest = false;
    const helloTimer = setTimeout(() => {
      if (sawFirstRequest) return;
      try {
        socket.end(encodeMessage({
          id: "", type: "denied",
          reason: `首请求超时：连上后 ${helloMs} 毫秒内须发第一条请求（NYRA_LIMIT_EXEC_HELLO_MS）`,
        } satisfies ExecEvent));
      } catch { try { socket.destroy(); } catch { /* ignore */ } }
    }, helloMs);
    helloTimer.unref?.();
    socket.on("close", () => {
      connections.delete(socket);
      spawnsBySocket.delete(socket);
      clearTimeout(helloTimer);
    });
    let buffer = "";
    socket.on("data", (chunk) => {
      // 第 46 批：入站缓冲上限 256 KiB，超限断连（不把无换行的
      // 超大行一直攒在内存里）。
      if (Buffer.byteLength(buffer, "utf8") + chunk.length > EXEC_MAX_BUFFER_BYTES) {
        try { socket.destroy(); } catch { /* ignore */ }
        return;
      }
      buffer += chunk.toString("utf8");
      const { messages, rest } = decodeLines(buffer);
      buffer = rest;
      if (messages.length > 0 && !sawFirstRequest) {
        sawFirstRequest = true;
        clearTimeout(helloTimer);
      }
      for (const msg of messages) {
        // 第 51 批：denied 达上限已关连接后，同批剩余消息不再处理。
        if (socket.destroyed || socket.writableEnded) break;
        handle(msg as unknown as ExecRequest, socket);
      }
    });
    socket.on("error", () => { /* 客户端断开是常态，不记错误 */ });
  });

  // 第 51 批：每连接 denied 计数，达上限发完这帧 denied 就关连接，
  // 同一连接不能无限试 token / 刷拒绝请求。
  const deniedCounts = new WeakMap<Socket, number>();
  function deny(socket: Socket, id: string, reason: string): void {
    const ev: ExecEvent = { id, type: "denied", reason };
    const count = (deniedCounts.get(socket) ?? 0) + 1;
    deniedCounts.set(socket, count);
    if (count >= EXEC_MAX_DENIED_PER_CONNECTION) {
      try { socket.end(encodeMessage(ev)); } catch { try { socket.destroy(); } catch { /* ignore */ } }
      return;
    }
    socket.write(encodeMessage(ev));
  }

  // 第 74 批：OS 沙箱路径（bwrap/seatbelt/jobobject）。spawn 闸已在
  // handle 里占好名额，这里只管执行与收尾：daemon timer 到点 abort
  // 整树并立刻回 exit（与裸跑路径同语义，不等 runner 收尸）；名额在
  // runner 真正落定后才归还（与裸跑路径 close 才归还同口径）。
  // runner 不暴露子进程句柄、无法像裸跑路径那样 pause 背压，故转发
  // 按客户端聚合上限（EXEC_MAX_OUTPUT_BYTES/流）封顶、超限标注一次
  // 后丢弃后续——客户端本来也只收这么多，慢客户端不让 socket 缓冲
  // 无界涨。seatbelt/windows 聚合返回、结束时一次转发（同封顶）。
  function runSandboxedExec(args: {
    id: string; command: string; cwd: string | undefined;
    timeoutMs: number; socket: Socket; releaseSpawn: () => void;
  }): void {
    const { id, command, timeoutMs, socket, releaseSpawn } = args;
    const workdir = resolve(args.cwd ?? process.cwd());
    const emit = (ev: ExecEvent): void => {
      try { socket.write(encodeMessage(ev)); } catch { /* 客户端已断 */ }
    };
    if (!existsSync(workdir)) {
      // 裸跑路径 cwd 不存在是 spawn error 回 exit；沙箱路径同形回
      // exit error（不计 denied），命令未执行。
      emit({ id, type: "exit", code: null, timedOut: false, error: `工作目录不存在：${workdir}（沙箱未启动，命令未执行）` });
      releaseSpawn();
      return;
    }
    const controller = new AbortController();
    const liveEntry = { killTree: () => { try { controller.abort(); } catch { /* ignore */ } } };
    liveChildren.add(liveEntry);
    let reported = false;
    let timedOut = false;
    const reportExit = (code: number | null, error?: string): void => {
      if (reported) return;
      reported = true;
      emit({ id, type: "exit", code, timedOut, ...(error !== undefined ? { error } : {}) });
    };
    const forwarded = { stdout: 0, stderr: 0 };
    const truncated = { stdout: false, stderr: false };
    const forward = (stream: "stdout" | "stderr", text: string): void => {
      if (!text || truncated[stream]) return;
      const bytes = Buffer.byteLength(text, "utf8");
      const room = EXEC_MAX_OUTPUT_BYTES - forwarded[stream];
      if (bytes <= room) {
        forwarded[stream] += bytes;
        emit({ id, type: stream, text });
        return;
      }
      const kept = Buffer.from(text, "utf8").subarray(0, Math.max(0, room)).toString("utf8");
      if (kept) emit({ id, type: stream, text: kept });
      emit({ id, type: stream, text: EXEC_TRUNCATED_MARK });
      truncated[stream] = true;
    };
    const timer = setTimeout(() => {
      timedOut = true;
      liveEntry.killTree();
      // 不等 runner 落定：与裸跑路径同理，管道/收尸可能迟到。
      reportExit(null, "超时被杀");
    }, timeoutMs);
    void runExecDaemonSandboxed(sandbox, command, {
      workdir, timeoutMs, signal: controller.signal, onStream: forward,
    }).then((result) => {
      if (!result.streamed) {
        forward("stdout", result.stdout);
        forward("stderr", result.stderr);
      }
      // code -1 = 被信号杀/沙箱内超时（runner 口径），原样回非零码，
      // 不冒充成功；信号注记已在 stderr 里（seatbelt/bwrap）。
      reportExit(result.code);
    }).catch((err: unknown) => {
      if (timedOut) { reportExit(null, "超时被杀"); return; }
      if (controller.signal.aborted) { reportExit(null, "daemon 关闭，命令已终止"); return; }
      reportExit(null, err instanceof Error ? err.message : String(err));
    }).finally(() => {
      clearTimeout(timer);
      liveChildren.delete(liveEntry);
      releaseSpawn();
    });
  }

  function handle(req: ExecRequest, socket: Socket): void {
    if (!req || typeof req !== "object" || Array.isArray(req) || req.type !== "exec") return;
    // 第 46 批：id/command/cwd 严格字符串校验，不再 String() 强转
    // （数字/对象强转出的命令或目录不是请求方真正写的东西）。
    if (typeof req.id !== "string" || !req.id || req.id.length > 200) {
      deny(socket, "", "id 须是非空字符串");
      return;
    }
    const id = req.id;
    if (req.v !== EXEC_PROTOCOL_VERSION) {
      deny(socket, id, `协议版本不匹配（客户端 ${String(req.v)}，服务端 ${EXEC_PROTOCOL_VERSION}）`);
      return;
    }
    // 第 51 批：token 用 timingSafeEqual 比（长度不等直接拒，不抛错）。
    const supplied = typeof req.token === "string" ? Buffer.from(req.token, "utf8") : null;
    const expected = Buffer.from(token, "utf8");
    if (!supplied || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      deny(socket, id, "token 无效");
      return;
    }
    if (typeof req.command !== "string" || !req.command.trim()) {
      deny(socket, id, "命令为空或不是字符串");
      return;
    }
    const command = req.command;
    if (req.cwd !== undefined && typeof req.cwd !== "string") {
      deny(socket, id, "cwd 须是字符串");
      return;
    }
    const cwd = req.cwd ? req.cwd : undefined;
    if (roots.length) {
      const ok = isWithinRoots(cwd ?? "", roots);
      if (!ok) {
        deny(socket, id, `工作目录不在白名单内：${cwd || "(未指定)"}`);
        return;
      }
    }
    // 第 46 批：timeoutMs 给了就须是有限整数，再夹既有上限
    // （Infinity/NaN/字符串不再强转）。
    if (req.timeoutMs !== undefined &&
      (typeof req.timeoutMs !== "number" || !Number.isInteger(req.timeoutMs))) {
      deny(socket, id, "timeoutMs 须是有限整数（毫秒）");
      return;
    }
    const timeoutMs = Math.min(Math.max(1, req.timeoutMs ?? 30_000), maxTimeout);
    // 第156批：spawn 前统一 assert（工具级显式声明兑现不了同样拒绝），不占 spawn 闸。
    try { assertResolvedSandboxPolicy(sandbox); } catch (err) {
      deny(socket, id, `命令未执行（未降级为裸奔）：${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    // 第 55 批：并发 spawn 闸（单连接 + 全 daemon）。超限回 denied
    // 不关连接、也不计入试 token 的 denied 上限——等在跑的命令
    // 退出后同一连接可再发。
    if ((spawnsBySocket.get(socket) ?? 0) >= spawnsPerConnection) {
      try {
        socket.write(encodeMessage({
          id, type: "denied",
          reason: `单连接并发命令已满（上限 ${spawnsPerConnection}，NYRA_LIMIT_EXEC_SPAWNS_PER_CONNECTION），等一条跑完再发`,
        } satisfies ExecEvent));
      } catch { /* 客户端已断 */ }
      return;
    }
    if (spawnsTotal >= spawnsTotalLimit) {
      try {
        socket.write(encodeMessage({
          id, type: "denied",
          reason: `exec daemon 并发命令已满（上限 ${spawnsTotalLimit}，NYRA_LIMIT_EXEC_SPAWNS_TOTAL），稍后再发`,
        } satisfies ExecEvent));
      } catch { /* 客户端已断 */ }
      return;
    }
    spawnsTotal += 1;
    spawnsBySocket.set(socket, (spawnsBySocket.get(socket) ?? 0) + 1);
    let spawnReleased = false;
    const releaseSpawn = (): void => {
      if (spawnReleased) return;
      spawnReleased = true;
      spawnsTotal = Math.max(0, spawnsTotal - 1);
      const n = (spawnsBySocket.get(socket) ?? 1) - 1;
      if (n <= 0) spawnsBySocket.delete(socket);
      else spawnsBySocket.set(socket, n);
    };
    // 第 74 批：OS 沙箱后端走沙箱分发；工具级（auto 无后端降级 /
    // 显式 local / auto+danger）走下面原裸跑路径。auto 降级首次
    // 执行打印提示（与 shell 工具同文案同口径，不静默降级）。
    if (sandbox.level !== "tool-level") {
      runSandboxedExec({ id, command, cwd, timeoutMs, socket, releaseSpawn });
      return;
    }
    if (!sandboxFallbackWarned) {
      sandboxFallbackWarned = true;
      const notice = execSandboxFallbackNotice(sandbox);
      if (notice) console.error(notice);
    }
    // 第 49 批登记：shell:true 是 daemon 的本职——它就是 shell 执行器，
    // command 整段来自持 token 的客户端、整段经 shell 解释。token
    // 即 shell 权限：审批/黑名单在调用方（agent 工具层）做，daemon
    // 只做鉴权、cwd 白名单（allowedRoots，空=不限 cwd）、超时
    // 上限与 env 白名单（请求不能带 env，daemon 密钥不下传）。
    // 第 74 批起裸跑只剩工具级降级/显式 local 两条路（见上）。
    // POSIX 上用独立进程组：这样超时能杀掉整棵树（shell + 它起的子进程），
    // 而不是只杀 shell 让 ping/npm 之类的孙进程继续持有 stdout 管道。
    const child = spawn(command, {
      shell: true,
      // spawn 只用上面校验过的 cwd 值，不回头读原始请求字段。
      cwd,
      // 第 47 批：daemon 子进程环境走白名单，daemon 进程自身的密钥不下传。
      env: buildChildEnv(),
      windowsHide: true,
      ...treeSpawnOptions(),
    });
    registerTrackedProcessTree(child, "exec-daemon");

    let timedOut = false;
    let finished = false;
    const finishOnce = (code: number | null, error?: string) => {
      if (finished) return;
      finished = true;
      emit({ id, type: "exit", code, timedOut, ...(error !== undefined ? { error } : {}) });
    };
    // 第 68 批：整树杀走 procTree——原 Windows taskkill /T（System32
    // 绝对路径、error 监听、失败回退单杀）与 POSIX 组杀的语义都收进
    // helper，本处行为不变（直发 SIGKILL）。
    const killTree = () => { killProcessTree(child); };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
      // 不等 close：管道可能被孙进程继续持有，等下去会把客户端吊死。
      finishOnce(null, "超时被杀");
    }, timeoutMs);

    // 第 55 批：登记在跑子进程，close() 时整树杀掉不留孤儿。
    const liveEntry = { killTree };
    liveChildren.add(liveEntry);
    // 第 55 批 emit 背压：socket 写满（write 返回 false）就 pause
    // 子进程 stdout/stderr，drain 后 resume——慢客户端不再让
    // daemon 无界攒输出缓冲。
    let waitingDrain = false;
    const emit = (ev: ExecEvent) => {
      try {
        const ok = socket.write(encodeMessage(ev));
        if (!ok && !waitingDrain) {
          waitingDrain = true;
          child.stdout?.pause();
          child.stderr?.pause();
          socket.once("drain", () => {
            waitingDrain = false;
            child.stdout?.resume();
            child.stderr?.resume();
          });
        }
      } catch { /* 客户端已断 */ }
    };

    child.stdout?.on("data", (b: Buffer) => emit({ id, type: "stdout", text: b.toString("utf8") }));
    child.stderr?.on("data", (b: Buffer) => emit({ id, type: "stderr", text: b.toString("utf8") }));
    child.on("error", (err) => {
      clearTimeout(timer);
      liveChildren.delete(liveEntry);
      releaseSpawn();
      emit({ id, type: "exit", code: null, timedOut, error: err instanceof Error ? err.message : String(err) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      liveChildren.delete(liveEntry);
      releaseSpawn();
      emit({ id, type: "exit", code, timedOut });
    });
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, host, () => resolve());
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    port,
    token,
    sandbox,
    // 第 55 批：close 杀全部在跑子进程（整树）+ destroy 全部连接，
    // 再关监听——此前只关监听，在跑命令与空连接都留着。
    close: () => new Promise<void>((resolve) => {
      for (const entry of [...liveChildren]) {
        try { entry.killTree(); } catch { /* ignore */ }
      }
      liveChildren.clear();
      for (const socket of [...connections]) {
        try { socket.destroy(); } catch { /* ignore */ }
      }
      connections.clear();
      server.close(() => resolve());
    }),
  };
}

export interface ExecDaemonClientOptions {
  port: number;
  token: string;
  host?: string;
  /** 默认 30s；daemon 端还会再夹一次上限。 */
  timeoutMs?: number;
}

/**
 * 客户端：发一条 exec，聚合流式事件成 ExecResult。
 *
 * 与 Nyra 工具层对齐的三点：超时一定会返回（不吊死调用方）、stderr 单独保留、
 * exitCode 为 null 表示"没拿到退出码"（被拒绝/启动失败/被杀），不要当成 0。
 */
export class ExecDaemonClient {
  private readonly opts: ExecDaemonClientOptions;
  private counter = 0;

  constructor(opts: ExecDaemonClientOptions) {
    // 第 51 批：客户端同样拒空/短 token（构造期抛错，不等连上才被拒）。
    assertExecToken(opts?.token);
    this.opts = opts;
  }

  run(command: string, opts: { cwd?: string; timeoutMs?: number } = {}): Promise<ExecResult> {
    const host = this.opts.host ?? "127.0.0.1";
    const id = `c${++this.counter}`;
    const timeoutMs = opts.timeoutMs ?? this.opts.timeoutMs ?? 30_000;

    return new Promise<ExecResult>((resolve) => {
      let stdout = "";
      let stderr = "";
      let settled = false;
      const socket = connect({ host, port: this.opts.port });
      const finish = (r: ExecResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        try { socket.destroy(); } catch { /* ignore */ }
        resolve(r);
      };
      // 客户端侧兜底：daemon 无响应也要返回，别把 agent 卡死。
      const guard = setTimeout(() => {
        finish({ exitCode: null, stdout, stderr, timedOut: true, error: "客户端等待超时" });
      }, timeoutMs + 5_000);

      // 第 46 批：stdout/stderr 各自聚合上限 1 MiB，超限截断并在
      // 末尾标注一次（口径选截断标注，不整轮报错——已拿到的输出
      // 仍可用，标注让调用方知道后面还有没收下的）。
      let stdoutTruncated = false;
      let stderrTruncated = false;
      const appendCapped = (current: string, text: string, truncated: boolean): { value: string; truncated: boolean } => {
        if (truncated) return { value: current, truncated };
        const room = EXEC_MAX_OUTPUT_BYTES - Buffer.byteLength(current, "utf8");
        if (Buffer.byteLength(text, "utf8") <= room) return { value: current + text, truncated };
        const kept = Buffer.from(text, "utf8").subarray(0, Math.max(0, room)).toString("utf8");
        return { value: current + kept + EXEC_TRUNCATED_MARK, truncated: true };
      };
      let buffer = "";
      socket.on("connect", () => {
        socket.write(encodeMessage({
          id, type: "exec", v: EXEC_PROTOCOL_VERSION, token: this.opts.token,
          command, cwd: opts.cwd, timeoutMs,
        } satisfies ExecRequest));
      });
      socket.on("data", (chunk) => {
        // 第 46 批：客户端入站缓冲同样 256 KiB 上限，超限报错收尾
        // 并断连（daemon 发无换行超大行时不一直攒内存）。
        if (Buffer.byteLength(buffer, "utf8") + chunk.length > EXEC_MAX_BUFFER_BYTES) {
          finish({ exitCode: null, stdout, stderr, timedOut: false, error: "daemon 回包超过 256 KiB 缓冲上限，已断开" });
          return;
        }
        buffer += chunk.toString("utf8");
        const { messages, rest } = decodeLines(buffer);
        buffer = rest;
        for (const m of messages) {
          const ev = m as unknown as ExecEvent;
          if (!ev || typeof ev !== "object" || ev.id !== id) continue;
          if (ev.type === "stdout" && typeof ev.text === "string") {
            const next = appendCapped(stdout, ev.text, stdoutTruncated);
            stdout = next.value; stdoutTruncated = next.truncated;
          } else if (ev.type === "stderr" && typeof ev.text === "string") {
            const next = appendCapped(stderr, ev.text, stderrTruncated);
            stderr = next.value; stderrTruncated = next.truncated;
          } else if (ev.type === "denied") {
            finish({ exitCode: null, stdout, stderr, timedOut: false, error: typeof ev.reason === "string" ? ev.reason : "daemon 拒绝了请求" });
          } else if (ev.type === "exit") {
            finish({
              exitCode: typeof ev.code === "number" ? ev.code : null,
              stdout, stderr,
              timedOut: ev.timedOut === true,
              error: typeof ev.error === "string" ? ev.error : undefined,
            });
          }
        }
      });
      socket.on("error", (err) => {
        finish({ exitCode: null, stdout, stderr, timedOut: false, error: err instanceof Error ? err.message : String(err) });
      });
      socket.on("close", () => {
        finish({ exitCode: null, stdout, stderr, timedOut: false, error: "daemon 连接关闭（未收到 exit）" });
      });
    });
  }
}

/**
 * 路径是否落在允许的白名单根之内。
 *
 * 为什么单独抽出来：白名单判定是**安全边界**，必须能单独测、能跨平台测。
 *
 * 三条踩过的坑：
 *   1. **分隔符混用**：root 写成 `C:/work`、cwd 是 `C:\work\x` —— 直接 `startsWith`
 *      会判"不在根内"（误拒，好一点是拒绝；坏一点是让你怀疑 daemon 坏了）
 *   2. **前缀当包含**：root `/repo` 与 cwd `/repo2` —— 只比字符串会把 `/repo2` 放进来。
 *      所以必须要求根后面紧跟分隔符（或完全相等）
 *   3. **Windows 大小写**：`C:\Work` 与 `c:\work\x` 是同一个目录，比较要忽略大小写
 */
export function isWithinRoots(
  cwd: string,
  roots: readonly string[],
  opts: { caseInsensitive?: boolean } = {},
): boolean {
  if (roots.length === 0) return true; // 空 = 不限制（仅在明确不需要边界时使用）
  const ci = opts.caseInsensitive ?? process.platform === "win32";
  const norm = (p: string): string => {
    // **先统一分隔符、再 resolve、再比**：客户端可以送 `/work/../etc`，纯字符串前缀会把它当成在 `/work` 里
    // ——那是一条真实的越权路径（cwd 由请求方提供）。resolve 之后再比就没有这个口子。
    // 分隔符必须先统一：Windows 风格的 `C:\work\..\Windows` 里 `..` 藏在反斜杠后面，
    // POSIX 的 resolve 不认 `\` 是分隔符，先 resolve 再换斜杠就漏了这段 `..`（R9 在 Linux 上失败就是这个原因）。
    const unified = p.replace(/\\/g, "/");
    // resolve 之后还要再统一一次：Windows 的 resolve 输出反斜杠（`C:\work`），不换回来，
    // 下面 `root + "/"` 的比较在 Windows 上全错（CI #841 Windows 全红就是这个原因）。
    let resolved = resolve(unified);
    // 第 48 批：已存在的 cwd/root 先 realpath——root 内软链指向外部
    // 此前词法判定放行。allowedRoots 本身只是 cwd 门；第 74 批起
    // OS 沙箱把写面收进 cwd（workdir），工具级降级时命令仍可 cd
    // 出去（与 shell 工具工具级同口径，首次执行有提示）。
    if (existsSync(resolved)) resolved = canonicalizePath(resolved);
    resolved = resolved.replace(/\\/g, "/").replace(/\/+$/, "");
    return ci ? resolved.toLowerCase() : resolved;
  };
  const target = norm(cwd);
  return roots.some((r) => {
    const root = norm(r);
    return target === root || target.startsWith(root + "/");
  });
}
