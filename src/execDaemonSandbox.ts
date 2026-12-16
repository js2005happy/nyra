// src/execDaemonSandbox.ts — execDaemon 的沙箱分发（第 74 批，66 批登记关闭）。
//
// 此前 daemon 命令裸跑（shell:true，宿主机身份），allowedRoots 只是 cwd 门、
// 不是隔离边界（shell 可 cd 出去）。本模块把命令执行接到既有沙箱后端，
// 口径与 shell 工具（src/tools.ts 的 resolveShellSandbox + 分发分支）一致：
//
//   · 默认 auto：Linux 有 bwrap → bwrap；macOS 有 sandbox-exec → Seatbelt；
//     其余（Windows、无 bwrap 的 Linux、无 sandbox-exec 的 macOS）→
//     工具级降级（裸跑 + 首次执行打印 toolLevelFallbackNotice，不静默）。
//     Windows auto 不自动选 Job Object，与 shell 同理（未经真机验证、
//     隔离面不同），要进程级沙箱须显式 backend:"jobobject"。
//   · 显式 bwrap/seatbelt/jobobject 但本机不可用（或平台不对、或与
//     danger-full-access 互斥）→ resolveSandboxBackend 抛错，daemon
//     构造期 fail-closed 不监听，绝不静默降级裸奔。
//   · 显式 local → 工具级（操作者显式退出 OS 沙箱，与 --sandbox local 同义）；
//     auto + danger-full-access → 工具级（显式要无限制，与 shell 同义）。
//   · e2b → 沙箱内跑命令未接线（须 SDK），构造期抛错 fail-closed，不回落本机。
//   · 沙箱启动/执行失败 → 抛错给 daemon 回 exit error，未降级为裸奔。
//
// env 白名单：三个 runner 内部都走 buildChildEnv()（第 47 批），daemon
// 进程密钥不进沙箱；工具级路径在 execDaemon.ts 里同样走 buildChildEnv()。
// 请求不能带 env，这一点不变。
//
// 已知残余：jobobject 分支没有 shell 工具那道工具级联网拦截
// （checkJobObjectNetworkDenied 在 tools.ts 私有，daemon 引它会把整个
// 工具层拖进来、边界倒置）；Job Object 本身不管文件与网络，显式选它时
// allowNet=false 的网络面只靠工具级规则——daemon 侧暂无此规则，登记待办。
// seatbelt/windows runner 不流式回显（聚合后一次返回），与 shell 工具
// 的 jobobject 分支同口径；bwrap 流式（onStream）。
import {
  resolveSandboxBackend, runSandboxed, toolLevelFallbackNotice,
  SandboxUnavailableError,
  type ResolvedSandbox, type SandboxBackend, type SandboxMode, type SandboxProbe,
} from "./sandbox.ts";
import { runSeatbelt, SeatbeltUnavailableError } from "./seatbelt.ts";
import { runWindowsSandboxed, WindowsSandboxUnavailableError } from "./windowsSandbox.ts";
import { isCancelError } from "./cancel.ts";

export type { ResolvedSandbox, SandboxBackend, SandboxMode, SandboxProbe };

/** daemon 沙箱选项（与 shell 工具 ctx.sandbox 同形）。 */
export interface ExecDaemonSandboxOptions {
  /** 后端选择；不给走 NYRA_SANDBOX 环境变量，再不给默认 auto。 */
  backend?: SandboxBackend;
  /** 模式；不给走 NYRA_SANDBOX_MODE，再不给默认 workspace-write。 */
  mode?: SandboxMode;
  /** 是否放开网络；不给走 NYRA_SANDBOX_ALLOW_NET，再不给默认断网。 */
  allowNet?: boolean;
}

/**
 * 解析 daemon 沙箱（构造期调用）：cfg 拼法与 tools.ts 的
 * resolveShellSandbox 一字不差——显式值进 cfg、backend 同时作 flag，
 * env 优先级（NYRA_SANDBOX / NYRA_SANDBOX_MODE / NYRA_SANDBOX_ALLOW_NET
 * 盖过 cfg 的 mode/allowNet）与 shell 工具完全一致，不另立口径。
 * 解析失败直接抛错（fail-closed，daemon 不启动）。
 */
export function resolveExecDaemonSandbox(
  opts?: ExecDaemonSandboxOptions,
  probe?: SandboxProbe,
): ResolvedSandbox {
  const cfg: Record<string, unknown> = {};
  if (opts?.backend !== undefined) cfg.sandbox = opts.backend;
  if (opts?.mode !== undefined) cfg.sandbox_mode = opts.mode;
  if (opts?.allowNet !== undefined) cfg.sandbox_allow_net = opts.allowNet;
  const resolved = resolveSandboxBackend(cfg, opts?.backend ?? null, probe);
  if (resolved.level === "e2b") {
    // 与 shell 工具 e2b 分支同口径：控制面可用、沙箱内跑命令未接线，
    // 直接报错不回落本机；daemon 在构造期就拒，免得起来了每条命令才失败。
    throw new Error(
      "exec daemon 沙箱 e2b 未接线：沙箱内跑命令须 E2B SDK，命令不会回落本机执行；" +
      "请改回 sandbox.backend=\"auto\" 或 \"local\"",
    );
  }
  return resolved;
}

/**
 * auto 落到工具级时首次执行打印的提示（与 shell 工具同文案同条件：
 * level=tool-level 且 requested=auto，含 auto+danger-full-access）；
 * 显式 local 返回 null——那是操作者显式退出 OS 沙箱，不用提醒。
 * 调用方保证只打印一次。
 */
export function execSandboxFallbackNotice(resolved: ResolvedSandbox): string | null {
  if (resolved.level !== "tool-level" || resolved.requested !== "auto") return null;
  return toolLevelFallbackNotice(resolved);
}

export interface ExecSandboxRunResult {
  code: number;
  stdout: string;
  stderr: string;
  /** true = 输出已逐块经 onStream 发出，聚合值不要再发一遍（bwrap）。 */
  streamed: boolean;
}

/**
 * 在已解析的 OS 沙箱后端里跑一条命令（level 须为 bwrap/seatbelt/jobobject；
 * 工具级由 daemon 走原裸跑路径，不进这里）。
 *
 * 超时口径：daemon 自己的 timer 是权威（到点 abort + 立刻回 exit，
 * 与裸跑路径同语义）；runner 的 timeout 只作兜底，多给 5 秒宽限，
 * 免得 seatbelt 的超时拒绝（SeatbeltUnavailableError）抢在 daemon
 * timer 前面把「超时被杀」说成「启动失败」。
 * 取消（signal abort）原样抛 CancelError，调用方按已取消收尾。
 * 其余失败抛带「未降级为裸奔」口径的 Error，绝不在这里回落裸跑。
 */
export async function runExecDaemonSandboxed(
  resolved: ResolvedSandbox,
  command: string,
  opts: {
    workdir: string;
    timeoutMs: number;
    signal: AbortSignal;
    onStream: (stream: "stdout" | "stderr", text: string) => void;
  },
): Promise<ExecSandboxRunResult> {
  const timeoutSec = opts.timeoutMs / 1000 + 5;
  try {
    if (resolved.level === "bwrap") {
      const r = await runSandboxed(command, {
        workdir: opts.workdir, allowNet: resolved.allowNet, mode: resolved.mode,
        timeout: timeoutSec, signal: opts.signal, onStream: opts.onStream,
      });
      return { ...r, streamed: true };
    }
    if (resolved.level === "seatbelt") {
      // resolve 已保证 seatbelt + danger 互斥抛错，这里 mode 只剩两档。
      const r = await runSeatbelt(command, {
        workdir: opts.workdir, allowNet: resolved.allowNet,
        mode: resolved.mode as "read-only" | "workspace-write",
        timeout: timeoutSec, signal: opts.signal,
      });
      return { ...r, streamed: false };
    }
    if (resolved.level === "jobobject") {
      const r = await runWindowsSandboxed(command, {
        workdir: opts.workdir,
        mode: resolved.mode as "read-only" | "workspace-write",
        timeout: timeoutSec, signal: opts.signal,
      });
      return { ...r, streamed: false };
    }
    throw new Error(`exec daemon 沙箱后端 ${resolved.level} 不走 OS 沙箱分发（工具级应走裸跑路径）`);
  } catch (err) {
    if (isCancelError(err)) throw err;
    const message = err instanceof Error ? err.message : String(err);
    if (
      err instanceof SandboxUnavailableError ||
      err instanceof SeatbeltUnavailableError ||
      err instanceof WindowsSandboxUnavailableError
    ) {
      throw new Error(`沙箱启动失败，命令未执行（未降级为裸奔）：${message}`);
    }
    throw new Error(
      `沙箱执行失败，命令未完成（未降级为裸奔；显式 sandbox.backend="local" 可退出 OS 沙箱）：${message}`,
    );
  }
}
