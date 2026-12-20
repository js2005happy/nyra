import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { seatbeltAvailable } from "./seatbelt.ts";
import { windowsSandboxAvailable } from "./windowsSandbox.ts";
import { seccompProgram, seccompSupported } from "./seccomp.ts";
import { delimiter, isAbsolute, join } from "node:path";
/* 统一取消信号（可靠性打磨第 1 项第一批）。cancel.ts 是叶子模块， 不 import 任何 src 内模块，这里静态导入不会形成循 */
import { cancelErrorFromSignal } from "./cancel.ts";
import { buildChildEnv } from "./childEnv.ts";
import { CappedText, shellOutputCapChars } from "./resourceLimits.ts";
import { SANDBOX_BACKENDS as SANDBOX_BACKENDS_LIST } from "./configSecurity.ts";
import { killProcessTree, registerTrackedProcessTree, treeSpawnOptions } from "./procTree.ts";
import { assertSandboxPolicy, defaultSandboxPolicy, describeSandboxPolicy, parseSandboxPolicyDeclaration, parseSandboxPolicySpec, validateSandboxPolicy } from "./sandboxPolicy.ts";
import type { SandboxPolicyDeclaration, SandboxPolicyGap } from "./sandboxPolicy.ts";
export { assertSandboxPolicy, defaultSandboxPolicy, describeSandboxPolicy, parseSandboxPolicyDeclaration, parseSandboxPolicySpec, sandboxCapabilityMatrixMarkdown, validateSandboxPolicy, SANDBOX_CAPABILITY_MATRIX, SANDBOX_POLICY_VALUES, SandboxPolicyError } from "./sandboxPolicy.ts";
export type { SandboxPolicyDeclaration, SandboxPolicyGap, SandboxPolicyValidation } from "./sandboxPolicy.ts";

export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access";
export type SandboxBackend = "auto" | "local" | "bwrap" | "seatbelt" | "jobobject" | "e2b";

export const SANDBOX_MODES: readonly SandboxMode[] = ["read-only", "workspace-write", "danger-full-access"];
export const SANDBOX_BACKENDS: readonly SandboxBackend[] = SANDBOX_BACKENDS_LIST as readonly SandboxBackend[];

export type SandboxLevel = "bwrap" | "seatbelt" | "jobobject" | "tool-level" | "none" | "e2b";

export interface SandboxStatus {
  backend: string;
  mode: SandboxMode;
  bwrapAvailable: boolean;
  /** macOS 上 sandbox-exec 是否可用（其他平台恒 false）。 */
  seatbeltAvailable: boolean;
  /** Windows 上 PowerShell 是否可用（其他平台恒 false）。 */
  jobObjectAvailable: boolean;
  level: SandboxLevel;
  detail: string;
  /** M4：seccomp 拒单是否可用（只 Linux x86-64）。 */
  seccompAvailable?: boolean;
  /** 第 133 批：由 mode+allowNet 派生的五维策略声明。 */
  policy: SandboxPolicyDeclaration;
  /** 第 133 批：该后端兑现不了的声明维度（空=可兑现；缺口明示不假装）。 */
  policyGaps: SandboxPolicyGap[];
}

export interface ResolvedSandbox {
  /** 生效的后端（auto 已解析为 bwrap 或 local；e2b 是云沙箱命令后端）。 */
  backend: "bwrap" | "seatbelt" | "jobobject" | "local" | "e2b";
  /** 用户原始选择（auto/local/bwrap/seatbelt/jobobject），用于提示文案。 */
  requested: SandboxBackend;
  mode: SandboxMode;
  level: SandboxLevel;
  allowNet: boolean;
  bwrapAvailable: boolean;
  /** macOS 上 sandbox-exec 是否可用（其他平台恒 false）。 */
  seatbeltAvailable?: boolean;
  /** Windows 上 PowerShell 是否可用（其他平台恒 false）。 */
  jobObjectAvailable?: boolean;
  /** 第156批：生效五维声明（派生为底、config.sandbox_policy/NYRA_SANDBOX_POLICY 覆盖），spawn 前统一 assert 用。 */
  policy: SandboxPolicyDeclaration;
  /** 第156批：声明是否显式给出（工具级/e2b 只对显式声明 fail-closed）。 */
  policyExplicit: boolean;
}

let probeOverride: SandboxProbe | undefined;
export function setSandboxProbeForTests(probe?: SandboxProbe): void {
  probeOverride = probe;
}

/** bwrap 不可用时抛出的错误：调用方据此降级或 fail-closed，绝不静默裸奔。 */
export class SandboxUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SandboxUnavailableError";
  }
}

/** bwrap 安装指引（fail-closed 报错里复用，doctor 与文档也用同一句话）。 */
export const BWRAP_INSTALL_HINT =
  "安装 bwrap：Debian/Ubuntu 用 sudo apt install bubblewrap；Fedora 用 sudo dnf install bubblewrap；Arch 用 sudo pacman -S bubblewrap；或改回 --sandbox auto（无 bwrap 时自动用工具级隔离）或 --sandbox local（显式只要工具级隔离）。";

/** 读 NYRA_<name>，旧 ANGEL_<name> 作回退（与 src/config.ts 的 envVar 同语义）。 */
function sandboxEnv(name: string): string | undefined {
  return process.env["NYRA_" + name] || process.env["ANGEL_" + name] || undefined;
}

function envFlagOn(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const v = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(v)) return true;
  if (["0", "false", "no", "off"].includes(v)) return false;
  return undefined;
}

export function detectBwrap(pathEnv?: string): boolean {
  return findBwrap(pathEnv) !== null;
}

/* /** 第 49 批：bwrap 解析成绝对路径（跳过 PATH 空段/相对段——指向 cwd，工作区里放假 bwrap 能顶替沙箱本体、隔 */
function findBwrap(pathEnv?: string): string | null {
  if (process.platform !== "linux") return null;
  const pathValue = pathEnv ?? process.env["PATH"] ?? "";
  for (const dir of pathValue.split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const candidate = join(dir, "bwrap");
    try {
      const st = statSync(candidate);
      if (st.isFile() && (st.mode & 0o111) !== 0) return candidate;
    } catch { /* 不存在或不可读就继续找下一个 PATH 目录 */ }
  }
  return null;
}

/** 解析沙箱模式：显式值 > NYRA_SANDBOX_MODE 环境变量 > config.sandbox_mode > 默认 workspace-write。 */
export function resolveSandboxMode(config?: Record<string, unknown> | null): SandboxMode {
  const raw = sandboxEnv("SANDBOX_MODE") ?? (config?.["sandbox_mode"] as string | undefined) ?? "workspace-write";
  if (!(SANDBOX_MODES as readonly string[]).includes(raw)) {
    throw new Error(`Invalid sandbox_mode: ${raw}. Valid modes: ${SANDBOX_MODES.join(", ")}`);
  }
  return raw as SandboxMode;
}

/** 解析是否放开网络：NYRA_SANDBOX_ALLOW_NET=1 > config.sandbox_allow_net > 默认 false（断网）。 */
export function resolveSandboxAllowNet(config?: Record<string, unknown> | null): boolean {
  const fromEnv = envFlagOn(sandboxEnv("SANDBOX_ALLOW_NET"));
  if (fromEnv !== undefined) return fromEnv;
  return (config?.["sandbox_allow_net"] as boolean | undefined) === true;
}

/* /** 第155批：策略声明解析——mode+allowNet 派生为底，config.sandbox_policy 对象覆盖，NYRA_S */
export function resolveSandboxPolicy(config: Record<string, unknown> | null | undefined, mode: SandboxMode, allowNet: boolean): SandboxPolicyDeclaration {
  let decl = parseSandboxPolicyDeclaration(config?.["sandbox_policy"], defaultSandboxPolicy(mode, allowNet));
  const spec = sandboxEnv("SANDBOX_POLICY");
  if (spec !== undefined) decl = parseSandboxPolicySpec(spec, decl);
  return decl;
}

/** 第156批：声明是否显式（config.sandbox_policy 非空对象或 NYRA_SANDBOX_POLICY 非空串）。 */
export function sandboxPolicyExplicit(config: Record<string, unknown> | null | undefined): boolean {
  const raw = config?.["sandbox_policy"];
  if (raw !== undefined && raw !== null && typeof raw === "object" && !Array.isArray(raw) && Object.keys(raw).length > 0) return true;
  const spec = sandboxEnv("SANDBOX_POLICY");
  return spec !== undefined && spec.trim() !== "";
}

/** 第156批 spawn 前统一 assert：OS 后端一律校验，工具级/e2b 只校验显式声明；兑现不了抛错不启动。 */
export function assertResolvedSandboxPolicy(resolved: ResolvedSandbox, opts?: { requireKernel?: boolean }) {
  const osLevel = resolved.level === "bwrap" || resolved.level === "seatbelt" || resolved.level === "jobobject";
  if (!osLevel && !resolved.policyExplicit) return validateSandboxPolicy(resolved.policy, resolved.level, opts);
  return assertSandboxPolicy(resolved.policy, resolved.level, opts);
}

export interface SandboxProbe {
  platform?: string;
  bwrapAvailable?: boolean;
  seatbeltAvailable?: boolean;
  jobObjectAvailable?: boolean;
}

export function resolveSandboxBackend(
  config?: Record<string, unknown> | null,
  flag?: string | null,
  probe?: SandboxProbe,
): ResolvedSandbox {
  probe = probe ?? probeOverride;
  const cfg = config ?? {};
  const raw = flag ?? sandboxEnv("SANDBOX") ?? (cfg["sandbox"] as string | undefined) ?? "auto";
  if (!(SANDBOX_BACKENDS as readonly string[]).includes(raw)) {
    throw new Error(`Invalid sandbox backend: ${raw}. Valid backends: ${SANDBOX_BACKENDS.join(", ")}`);
  }
  const requested = raw as SandboxBackend;
  const mode = resolveSandboxMode(cfg);
  const allowNet = resolveSandboxAllowNet(cfg);
  // 第156批：生效声明随解析结果走，执行路径 spawn 前统一 assert（非法声明在此 fail-closed）。
  const policy = resolveSandboxPolicy(cfg, mode, allowNet);
  const policyExplicit = sandboxPolicyExplicit(cfg);
  const platform = probe?.platform ?? process.platform;
  const bwrapAvailable = probe?.bwrapAvailable ?? detectBwrap();
  const sbAvailable = probe?.seatbeltAvailable ?? seatbeltAvailable();
  const joAvailable = probe?.jobObjectAvailable ?? windowsSandboxAvailable();

  if (requested === "e2b") {
    if (!process.env["E2B_API_KEY"]) {
      throw new Error("--sandbox e2b 未配置：请设置 E2B_API_KEY 环境变量（Key 只走环境变量，不写进配置文件）；配好后控制面可用，沙箱内跑命令仍须 E2B SDK（未接线），执行时会直接报错、不回落本机");
    }
    return { backend: "e2b", requested, mode, level: "e2b", allowNet, bwrapAvailable, policy, policyExplicit };
  }
  if (requested === "bwrap" && mode === "danger-full-access") {
    throw new Error("danger-full-access 与沙箱互斥：该模式要求无限制执行，不能进 bwrap；如需无限制请用 --sandbox local 并自行承担风险");
  }
  if (requested === "bwrap") {
    if (platform !== "linux") {
      throw new Error(`--sandbox bwrap 只支持 Linux（当前平台 ${platform} 没有 bwrap）；请改回 --sandbox auto 或 --sandbox local`);
    }
    if (!bwrapAvailable) {
      throw new Error(`--sandbox bwrap 要求本机安装 bubblewrap，但 PATH 里找不到 bwrap。${BWRAP_INSTALL_HINT}`);
    }
    return { backend: "bwrap", requested, mode, level: "bwrap", allowNet, bwrapAvailable, policy, policyExplicit };
  }
  if (requested === "seatbelt") {
    if (platform !== "darwin") {
      throw new Error(`--sandbox seatbelt 只支持 macOS（当前平台 ${platform}）；请改回 --sandbox auto 或 --sandbox local`);
    }
    if (!sbAvailable) {
      throw new Error("--sandbox seatbelt 要求 /usr/bin/sandbox-exec，但本机找不到它；请改回 --sandbox auto 或 --sandbox local");
    }
    if (mode === "danger-full-access") {
      throw new Error("danger-full-access 与沙箱互斥：该模式要求无限制执行，不能进 Seatbelt；如需无限制请用 --sandbox local 并自行承担风险");
    }
    return { backend: "seatbelt", requested, mode, level: "seatbelt", allowNet, bwrapAvailable, seatbeltAvailable: true, policy, policyExplicit };
  }
  if (requested === "jobobject") {
    if (platform !== "win32") {
      throw new Error(`--sandbox jobobject 只支持 Windows（当前平台 ${platform}）；请改回 --sandbox auto 或 --sandbox local`);
    }
    if (!joAvailable) {
      throw new Error("--sandbox jobobject 要求本机有 PowerShell（powershell.exe 或 pwsh.exe），但 PATH 里找不到它；请改回 --sandbox auto 或 --sandbox local");
    }
    if (mode === "danger-full-access") {
      throw new Error("danger-full-access 与沙箱互斥：该模式要求无限制执行，不能进 Job Object；如需无限制请用 --sandbox local 并自行承担风险");
    }
    return { backend: "jobobject", requested, mode, level: "jobobject", allowNet, bwrapAvailable, jobObjectAvailable: true, policy, policyExplicit };
  }
  if (requested === "local") {
    return { backend: "local", requested, mode, level: "tool-level", allowNet, bwrapAvailable, policy, policyExplicit };
  }
  if (mode === "danger-full-access") {
    return { backend: "local", requested, mode, level: "tool-level", allowNet, bwrapAvailable, policy, policyExplicit };
  }
  if (platform === "linux" && bwrapAvailable) {
    return { backend: "bwrap", requested, mode, level: "bwrap", allowNet, bwrapAvailable, policy, policyExplicit };
  }
  if (platform === "darwin" && sbAvailable) {
    return { backend: "seatbelt", requested, mode, level: "seatbelt", allowNet, bwrapAvailable, seatbeltAvailable: true, policy, policyExplicit };
  }
  return { backend: "local", requested, mode, level: "tool-level", allowNet, bwrapAvailable, policy, policyExplicit };
}

/** auto 回落到工具级时，在 doctor 与首次 shell 执行时给一次的提示文案。 */
export function toolLevelFallbackNotice(status: ResolvedSandbox | SandboxStatus): string {
  const osHint = process.platform === "win32"
    ? "想用进程级沙箱请用 --sandbox jobobject（需要 PowerShell；只管进程生命周期与资源，文件靠工具级规则、网络靠工具级拦截）"
    : process.platform === "darwin"
      ? "本机有 sandbox-exec 时 auto 会自动选 Seatbelt；也可显式 --sandbox seatbelt"
      : `想用 OS 级沙箱请安装 bwrap：${BWRAP_INSTALL_HINT}`;
  const missing = process.platform === "win32" ? "本机未启用 Job Object" : process.platform === "darwin" ? "本机无 sandbox-exec" : "本机无 bwrap";
  return `沙箱提示：当前是工具级隔离，不是 OS 沙箱（后端 ${status.backend}，模式 ${status.mode}；${missing}）。` +
    `工作目录内读写与审批、shell 黑名单仍生效，但命令在宿主机上跑，无内核级拦截；` +
    `出工作区写与联网仍由工具级规则拦。${osHint}`;
}

/** 各后端一句话状态（纯函数，供测试直接覆盖 macOS/Windows 才可达的分支）。 */
export function describeSandboxLevel(resolved: ResolvedSandbox): string {
  if (resolved.level === "e2b") {
    return `后端 ${resolved.requested} → e2b（云沙箱，E2B_API_KEY 已设），模式 ${resolved.mode}；控制面（list/create/kill）可用，沙箱内跑命令须 E2B SDK、未接线，执行时会直接报错、不回落本机`;
  }
  if (resolved.level === "bwrap") {
    return `后端 ${resolved.requested} → bwrap（OS 级沙箱，bubblewrap 可用），模式 ${resolved.mode}，网络 ${resolved.allowNet ? "已放开" : "默认断开"}；出工作区写与联网会被挡住`;
  }
  if (resolved.level === "seatbelt") {
    return `后端 ${resolved.requested} → Seatbelt（OS 级沙箱，sandbox-exec 可用），模式 ${resolved.mode}，网络 ${resolved.allowNet ? "已放开" : "默认断开（只放 localhost）"}；出工作区写与联网会被挡住`;
  }
  if (resolved.level === "jobobject") {
    return `后端 ${resolved.requested} → Job Object（进程级沙箱，PowerShell 可用），模式 ${resolved.mode}，网络 ${resolved.allowNet ? "已放开" : "默认断开（工具级拦截联网工具，见 src/tools.ts）"}；作业关柄即全杀、进程数有上限，文件隔离仍由工具级规则兜底`;
  }
  return toolLevelFallbackNotice(resolved);
}

/** doctor 的隔离级别文案（纯函数；jobobject 是进程级沙箱，文案写明）。 */
export function sandboxLevelText(level: SandboxLevel): string {
  if (level === "bwrap") return "OS 沙箱（bwrap）";
  if (level === "seatbelt") return "OS 沙箱（Seatbelt）";
  if (level === "jobobject") return "进程级沙箱（Job Object，文件靠工具级规则、网络靠工具级拦截）";
  if (level === "e2b") return "云沙箱（E2B，控制面已接；沙箱内跑命令须 SDK，未接线）";
  if (level === "tool-level") return "工具级（非 OS 沙箱）";
  return "未生效";
}
export function getSandboxStatus(
  config?: Record<string, unknown> | null,
  flag?: string | null,
  probe?: SandboxProbe,
): SandboxStatus {
  probe = probe ?? probeOverride;
  const bwrapAvailable = probe?.bwrapAvailable ?? detectBwrap();
  const seatbeltAvailableFlag = probe?.seatbeltAvailable ?? seatbeltAvailable();
  const jobObjectAvailableFlag = probe?.jobObjectAvailable ?? windowsSandboxAvailable();
  let mode: SandboxMode = "workspace-write";
  try { mode = resolveSandboxMode(config); } catch { /* 模式非法时 doctor 仍要出状态，detail 里说明 */ }
  try {
    const resolved = resolveSandboxBackend(config, flag, probe);
    const detail = describeSandboxLevel(resolved);
    const policy = resolved.policy;
    const policyGaps = validateSandboxPolicy(policy, resolved.level).gaps;
    return { backend: resolved.backend, mode: resolved.mode, bwrapAvailable, seatbeltAvailable: seatbeltAvailableFlag, jobObjectAvailable: jobObjectAvailableFlag, level: resolved.level, detail: `${detail}；${describeSandboxPolicy(policy, resolved.level)}`, seccompAvailable: seccompSupported(), policy, policyGaps };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      backend: (flag ?? (config?.["sandbox"] as string | undefined) ?? "auto"),
      mode, bwrapAvailable, seatbeltAvailable: seatbeltAvailableFlag, jobObjectAvailable: jobObjectAvailableFlag, level: "none",
      detail: `沙箱配置未生效：${message}`,
      seccompAvailable: seccompSupported(),
      policy: defaultSandboxPolicy(mode, resolveSandboxAllowNet(config)),
      policyGaps: validateSandboxPolicy(defaultSandboxPolicy(mode, resolveSandboxAllowNet(config)), "none").gaps,
    };
  }
}

/* bwrap 挂载面（buildBwrapArgs 与 buildBwrapArgv 共用）：断网、随父进程死、 系统目录只读挂载、/proc */
function bwrapBaseArgs(opts: { workdir: string; allowNet: boolean; mode: SandboxMode; extraRoBinds?: string[]; env?: Record<string, string> | undefined; seccompFd?: number | undefined }): string[] {
  if (opts.mode === "danger-full-access") {
    throw new Error("danger-full-access 与沙箱互斥：该模式要求无限制执行，不能进 bwrap；如需无限制请用 --sandbox local 并自行承担风险");
  }
  const args: string[] = ["bwrap"];
  if (!opts.allowNet) {
    args.push("--unshare-user-try");
    args.push("--unshare-net");
  }
  args.push("--die-with-parent");
  args.push("--unshare-pid");
  if (opts.seccompFd !== undefined) args.push("--seccomp", String(opts.seccompFd));
  for (const dir of ["/usr", "/lib", "/lib64", "/bin", "/etc"]) {
    if (existsSync(dir)) args.push("--ro-bind", dir, dir);
  }
  args.push("--tmpfs", "/proc", "--dev", "/dev", "--tmpfs", "/tmp");
  for (const dir of opts.extraRoBinds ?? []) {
    if (existsSync(dir)) args.push("--ro-bind", dir, dir);
  }
  if (opts.mode === "read-only") args.push("--ro-bind", opts.workdir, opts.workdir);
  else args.push("--bind", opts.workdir, opts.workdir);
  args.push("--chdir", opts.workdir);
  return args;
}

export function buildBwrapArgs(
  command: string,
  opts: { workdir: string; allowNet: boolean; mode: SandboxMode; env?: Record<string, string> | undefined; seccompFd?: number | undefined },
): string[] {
  return [...bwrapBaseArgs(opts), "--", "/bin/sh", "-c", command];
}

/* argv 版（MCP 服务器进程用）：与 buildBwrapArgs 同款挂载面，但不经过 /bin/sh -c——长驻 stdio 进程 */
export function buildBwrapArgv(
  command: string,
  args: string[],
  opts: { workdir: string; allowNet: boolean; mode: SandboxMode; extraRoBinds?: string[]; env?: Record<string, string> | undefined; seccompFd?: number | undefined },
): string[] {
  return [...bwrapBaseArgs(opts), "--", command, ...args];
}

export interface RunSandboxedOptions {
  workdir: string;
  allowNet: boolean;
  mode: SandboxMode;
  /** 超时秒数，默认 60（与 shell 工具默认一致）。 */
  timeout?: number;
  /** 流式回显：每收到一块输出就回调（stream 为 stdout/stderr）。 */
  onStream?: ((stream: "stdout" | "stderr", text: string) => void) | undefined;
  /* 额外环境变量（缺口 42 第二批：电脑 Vault 代填凭证用）。只做显式声明的 变量——与白名单合并后经 spawn env 传进沙箱（不 */
  env?: Record<string, string> | undefined;
  /* 取消信号（可靠性打磨第 1 项第一批）：abort 时杀掉整个 bwrap 进程组， 以 CancelError 拒绝（不是超时结果）。不传 */
  signal?: AbortSignal | undefined;
  /* M4：seccomp 拒单（默认关）。开了就在 bwrap 里加载拒单程序； 本机不支持（非 Linux x86-64）时直接抛错、不进沙箱 */
  seccomp?: boolean;
  /* M4：出口代理地址（如 http://127.0.0.1:端口，EgressGate.listen 返回的）。 只设 http_proxy/ */
  egressProxy?: string;
  /** 第155批：自选五维声明，spawn 前 assert（兑现不了 fail-closed 不启动）；不传用 mode+allowNet 派生。 */
  policy?: SandboxPolicyDeclaration;
  requireKernelPolicy?: boolean;
}

export interface RunSandboxedResult {
  code: number;
  stdout: string;
  stderr: string;
}

export async function runSandboxed(
  command: string,
  opts: RunSandboxedOptions,
): Promise<RunSandboxedResult> {
  if (!detectBwrap()) {
    throw new SandboxUnavailableError(`bwrap 不可用，无法进入 OS 沙箱。${BWRAP_INSTALL_HINT}`);
  }
  // 第155批：spawn 前统一 assert（gpu=deny 等兑现不了的声明直接拒绝，不启动不降级）。
  assertSandboxPolicy(opts.policy ?? defaultSandboxPolicy(opts.mode, opts.allowNet), "bwrap", { requireKernel: opts.requireKernelPolicy === true });
  let seccompFd: number | null = null;
  if (opts.seccomp === true) {
    if (!seccompSupported()) {
      throw new Error("seccomp 拒单只支持 Linux x86-64：本机不支持，沙箱不启动（fail-closed，不裸奔）");
    }
    const dir = mkdtempSync(join(tmpdir(), "nyra-seccomp-"));
    try {
      const progPath = join(dir, "prog.bpf");
      writeFileSync(progPath, seccompProgram());
      seccompFd = openSync(progPath, "r");
    } catch (err: unknown) {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
      throw err;
    }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  const childEnv = buildChildEnv({
    ...opts.env,
    ...(opts.egressProxy
      ? { http_proxy: opts.egressProxy, https_proxy: opts.egressProxy, HTTP_PROXY: opts.egressProxy, HTTPS_PROXY: opts.egressProxy }
      : {}),
  });
  const args = buildBwrapArgs(command, {
    ...opts, env: childEnv,
    seccompFd: seccompFd !== null ? 3 : undefined,
  });
  const timeoutMs = (opts.timeout ?? 60) * 1000;
  if (opts.signal?.aborted) {
    if (seccompFd !== null) { try { closeSync(seccompFd); } catch { /* ignore */ } }
    throw cancelErrorFromSignal(opts.signal, "stop");
  }
  return new Promise((resolvePromise, rejectPromise) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(findBwrap() ?? "bwrap", args.slice(1), {
        cwd: opts.workdir,
        ...treeSpawnOptions(),
        env: childEnv,
        ...(seccompFd !== null ? { stdio: ["pipe", "pipe", "pipe", seccompFd] } : {}),
      });
    } catch (err: unknown) {
      if (seccompFd !== null) { try { closeSync(seccompFd); } catch { /* ignore */ } }
      rejectPromise(err);
      return;
    }
    registerTrackedProcessTree(child, "bwrap");
    if (seccompFd !== null) { try { closeSync(seccompFd); } catch { /* ignore */ } seccompFd = null; }
    const stdoutCap = new CappedText(shellOutputCapChars());
    const stderrCap = new CappedText(shellOutputCapChars());
    const cappedStdout = (): string => stdoutCap.text() + (stdoutCap.note() ? `\n${stdoutCap.note()}` : "");
    const cappedStderr = (): string => stderrCap.text() + (stderrCap.note() ? `\n${stderrCap.note()}` : "");
    let timedOut = false;
    let done = false;
    let cancelled = false;
    const finish = (value: RunSandboxedResult): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolvePromise(value);
    };
    const finishCancelled = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      rejectPromise(cancelErrorFromSignal(opts.signal!, "stop"));
    };
    const killTree = (): void => { killProcessTree(child); };
    const onAbort = (): void => {
      cancelled = true;
      killTree();
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
      setTimeout(() => {
        finish({ code: -1, stdout: cappedStdout(), stderr: cappedStderr() + `\n错误：沙箱内命令超时（${opts.timeout ?? 60} 秒）` });
      }, 1000);
    }, timeoutMs);
    child.stdout?.on("data", (d: Buffer) => {
      const text = d.toString("utf-8");
      stdoutCap.push(text);
      try { opts.onStream?.("stdout", text); } catch { /* 回显失败不影响执行 */ }
    });
    child.stderr?.on("data", (d: Buffer) => {
      const text = d.toString("utf-8");
      stderrCap.push(text);
      try { opts.onStream?.("stderr", text); } catch { /* 回显失败不影响执行 */ }
    });
    child.on("close", (code) => {
      if (cancelled) { finishCancelled(); return; }
      if (timedOut) { finish({ code: -1, stdout: cappedStdout(), stderr: cappedStderr() + `\n错误：沙箱内命令超时（${opts.timeout ?? 60} 秒）` }); return; }
      finish({ code: code ?? -1, stdout: cappedStdout(), stderr: cappedStderr() });
    });
    child.on("error", (err: Error) => {
      clearTimeout(timer);
      if (done) return;
      done = true;
      opts.signal?.removeEventListener("abort", onAbort);
      if (cancelled) {
        rejectPromise(cancelErrorFromSignal(opts.signal!, "stop"));
        return;
      }
      rejectPromise(new SandboxUnavailableError(`bwrap 启动失败：${err.message}。${BWRAP_INSTALL_HINT}`));
    });
  });
}
