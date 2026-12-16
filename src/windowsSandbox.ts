// src/windowsSandbox.ts — P0-6：Windows Job Object 沙箱。
//
// 选型（Job Object vs AppContainer，取舍见 docs/sandbox.md）：
//   Job Object 能落地——纯 PowerShell + Add-Type P/Invoke 就能建作业、设限制、
//   把子进程接进去，不依赖原生模块；AppContainer 要建容器档案、配 capability
//   SID、走 STARTUPINFOEX，且默认拿不到用户文件（agent 要读写工作区），
//   不适合做默认后端。
// Job Object 只管进程生命周期与资源（随作业死、进程数上限、可选作业总内存上限），
// 不管文件/网络隔离——文件仍由工具级规则（工作区 containment）兜底；网络在
// allowNet=false 时由本模块的工具级联网拦截兜底（checkJobObjectNetworkDenied，
// 第 75 批从 shell 工具口径接进 runner 与 execDaemon 分支），文档里不夸大这一点。
//
// 本模块的划分与 seatbelt.ts 同款：脚本生成与探测是纯函数/只读（任何平台可单测），
// 真正的执行只在 runWindowsSandboxed 里 spawn PowerShell。
//
// 已知边界（写清楚，别让人以为它能替代容器）：
//   - 子进程先启动、再接进作业，中间有毫秒级窗口：启动瞬间 fork 出的子进程
//     理论上可能逃出作业；作业关柄时只杀作业内的进程
//   - 若子进程出生时已在父作业中（CI runner 的作业），接管必然失败：此时降级
//     为直接执行并在 stderr 告警，不抛错——否则 CI 上永远跑不通（CI #92 根因）
//   - 输出不是流式：子进程输出先落临时文件，命令结束时一次性返回
//     （onStream 不适用；tools.ts 的 jobobject 分支不传 onStream）
//   - 命令与工作目录走 Base64 进脚本，不存在引号转义问题；
//     CreateProcess 命令行约 32KB 上限，超长命令会启动失败并报错
//   - 联网拦截是命令名黑名单，不是内核级拦截：改名、换工具、编码命令都能
//     绕过；真正的 OS 级网络隔离要等 AppContainer 后端（本批不做）
//   - 未在真机 Windows 上跑过：本机是 Linux，靠 CI 的 Windows 任务验证；
//     联网拦截判定是纯函数、任何平台可单测，但真机上「拦下后确实没发出
//     请求」未在本机验过，不冒充已验
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
/**
 * 统一取消信号（可靠性打磨第 1 项第一批）。cancel.ts 是叶子模块，
 * 不 import 任何 src 内模块，这里静态导入不会形成循环导入。
 */
import { cancelErrorFromSignal } from "./cancel.ts";
import { buildChildEnv } from "./childEnv.ts";
import { CappedText, shellOutputCapChars } from "./resourceLimits.ts";
import { killProcessTree, registerTrackedProcessTree } from "./procTree.ts";

export type JobObjectMode = "read-only" | "workspace-write" | "danger-full-access";

export interface JobObjectOptions {
  mode: JobObjectMode;
  /** 工作目录（绝对路径）。命令以此为 cwd 跑。 */
  workdir: string;
  /** 同时存活进程上限（默认 64；0 表示不设）。 */
  maxProcesses?: number | undefined;
  /** 作业总内存上限 MB（默认不设；设了才生效）。 */
  maxMemoryMB?: number | undefined;
}

export interface WindowsSandboxRunOptions {
  workdir: string;
  mode: JobObjectMode;
  /**
   * 是否放开网络（第 75 批）。显式 false 时，spawn PowerShell 之前先过
   * checkJobObjectNetworkDenied：命中已知联网工具（回环豁免）直接抛
   * JobObjectNetworkDeniedError，命令不执行（fail-closed，与 shell 工具
   * jobobject 分支同语义）。true 或不传不做此检查——不传是既有调用方
   * 口径（shell 工具已在上游按 allowNet 预检、且 allowNet=true 时不该
   * 被 runner 二次拦下）；新调用方只要有 allowNet 概念就必须如实传，
   * 传 false 才有拦截，漏传等于自愿放弃这一道（execDaemon 已传）。
   */
  allowNet?: boolean | undefined;
  /** 超时秒数，默认 60（与 shell 工具默认一致）。 */
  timeout?: number;
  maxProcesses?: number;
  maxMemoryMB?: number;
  /**
   * 取消信号（可靠性打磨第 1 项第一批）：abort 时杀掉 PowerShell 子进程，
   * 以 CancelError 拒绝（不是超时结果）。不传时行为与原来一致。
   */
  signal?: AbortSignal | undefined;
}

export interface WindowsSandboxRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export class WindowsSandboxUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WindowsSandboxUnavailableError";
  }
}

/** allowNet=false 且命令命中联网拦截时抛出（命令未执行，fail-closed）。 */
export class JobObjectNetworkDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JobObjectNetworkDeniedError";
  }
}

// ---- Job Object 后端断网时的工具级网络拦截（第 75 批）----
// Job Object 没有 OS 级网络隔离（cmd.exe 能直接联网），allowNet=false 时
// 在工具级拦掉已知联网工具。localhost/127.0.0.1 回环豁免（bwrap/Seatbelt
// 的断网 profile 同样只放回环）。只在 jobobject 分支调用；bwrap/Seatbelt
// 由 OS 层断网，不走这里。诚实边界：这是命令名黑名单，不是内核级拦截——
// 改名、换工具、编码命令都能绕过；真正的 OS 级网络隔离要等 AppContainer
// 后端（本批不做）。
//
// 口径来源：shell 工具 src/tools.ts 的同名函数（74 批登记 execDaemon 分支
// 缺这道拦截、且 daemon 引 tools.ts 会把整个工具层拖进来、边界倒置）。
// 第 75 批判定逻辑在此落地、execDaemon 与 runner 共用，当时 tools.ts 那份
// 暂保留、两份靠 parity 用例锁同口径；第 76 批 tools.ts 改引本模块并删掉
// 副本（本模块不 import tools.ts，无循环 import），此处为唯一实现，
// tools.ts 只留 re-export 保既有 import 路径。守卫见
// tests/node/test-batch76-jobobject-net-dedup.test.ts（副本已删的源码断言
// + 同一函数引用 + 行为/文案不变），75 批 parity 语料继续过。
const JOBOBJECT_NETWORK_TOOLS = new Set([
  "curl", "wget", "nc", "ncat", "bitsadmin", "certutil",
  "invoke-webrequest", "iwr", "invoke-restmethod", "irm",
  "start-bitstransfer",
]);

function jobobjectNetworkToolName(token: string): string | null {
  const base = token.split(/[/\\]/).pop() ?? token;
  const name = base.toLowerCase().replace(/\.exe$/, "");
  return JOBOBJECT_NETWORK_TOOLS.has(name) ? name : null;
}

function isLocalhostTarget(token: string): boolean {
  const t = token.toLowerCase().replace(/^https?:\/\//, "").replace(/^\[/, "").replace(/\]$/, "");
  const host = t.split(/[/:?]/)[0]!;
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".localhost");
}

/** Job Object + 断网时拦掉联网工具；放行时返回 null。localhost 回环豁免。 */
export function checkJobObjectNetworkDenied(command: string): string | null {
  const tokenRe = /(?:[^\s;&|<>()"'\\]|\\.|"(?:\\.|[^"\\])*"|'[^']*')+|[;&|<>()]/g;
  const rawTokens = command.match(tokenRe) ?? [];
  const tokens = rawTokens.map((t) =>
    t.length >= 2 && t[0] === t[t.length - 1] && (t[0] === '"' || t[0] === "'") ? t.slice(1, -1) : t,
  );
  const separators = new Set([";", "&", "|", "<", ">", "(", ")"]);
  const segments: string[][] = [[]];
  for (const t of tokens) {
    if (separators.has(t)) segments.push([]);
    // 引号脱壳后的 token 里可能还带空格（如 powershell -Command "iwr http://..."），
    // 按空白再拆一层，命令位置与 URL 才能逐个认出来。
    else segments[segments.length - 1]!.push(...t.split(/\s+/).filter(Boolean));
  }
  // 每段的命令位置：段首，以及 powershell/pwsh/cmd 的 -c/-Command//c 后第一词。
  const shellFlags = new Set(["-c", "-command", "/c"]);
  for (const seg of segments) {
    const cmdIdx: number[] = [];
    for (let i = 0; i < seg.length; i++) {
      if (i === 0) { cmdIdx.push(0); continue; }
      const flag = seg[i - 1]!.toLowerCase();
      const shell = (seg[i - 2] ?? "").toLowerCase().replace(/\.exe$/, "");
      if (shellFlags.has(flag) && (shell === "powershell" || shell === "pwsh" || shell === "cmd")) cmdIdx.push(i);
    }
    for (const idx of cmdIdx) {
      const tool = jobobjectNetworkToolName(seg[idx]!);
      if (!tool) continue;
      // certutil 只有 -urlcache 才是联网用法，其余用法（hash、store）放行。
      if (tool === "certutil" && !seg.some((t) => t.toLowerCase() === "-urlcache")) continue;
      const urls = seg.filter((t) => t.includes("://"));
      const others = seg.filter((t, i) => i !== idx && !t.startsWith("-") && !t.startsWith("/") && !t.includes("://"));
      if (urls.length > 0 && urls.every(isLocalhostTarget)) continue;
      if (urls.length === 0 && others.length === 0) continue;
      if (urls.length === 0 && others.every((t) => isLocalhostTarget(t) || /^\d+$/.test(t))) continue;
      return `断网沙箱（Job Object）下禁止联网工具 ${tool}（allowNet=false；本地回环除外）。如需联网请放开网络（--sandbox-allow-net）或改回 --sandbox local`;
    }
  }
  return null;
}

/** 在 PATH 里找 PowerShell：pwsh 优先，没有再找 powershell。非 win32 恒为 null。
 * 返回裸名（既有调用方/测试口径）；真 spawn 用 findPowerShellPath 的全路径。 */
export function findPowerShell(pathEnv?: string, platform: string = process.platform): string | null {
  const full = findPowerShellPath(pathEnv, platform);
  return full === null ? null : basename(full);
}

/** 第 49 批：PowerShell 全路径解析。此前 findPowerShell 只回裸名、
 * runWindowsSandboxed 裸名 spawn 且 cwd=工作区——Windows 裸名搜索
 * 先看当前目录，工作区放 pwsh.exe 就能在沙箱启动时顶替真
 * PowerShell（在 Job Object 之外以机主身份执行）。跳过 PATH
 * 空段/相对段（指向 cwd），spawn 只用解析出的全路径。 */
function findPowerShellPath(pathEnv?: string, platform: string = process.platform): string | null {
  if (platform !== "win32") return null;
  const pathValue = pathEnv ?? process.env["PATH"] ?? "";
  // 分隔符必须按 platform 选，不能用 `/[;:]/`——Windows 路径 `C:\...` 里的 `:` 是盘符，
  // 按 `:` 切会把 `C:\Users\...\Temp\nyra-ps-xxx` 截成 `C` 和 `\Users\...\Temp\nyra-ps-xxx`，
  // 后者是无盘符的根相对路径，解析到当前驱动器（CI 里是 D:）上就永远找不到文件
  // （CI #88 的失败根因；也不能用本机 path.delimiter，platform 可能是模拟的 win32）。
  const delimiter = platform === "win32" ? ";" : ":";
  for (const name of ["pwsh.exe", "powershell.exe"]) {
    for (const dir of pathValue.split(delimiter)) {
      if (!dir) continue;
      // 模拟 win32 时 dir 可能是 POSIX 绝对路径（测试假 PATH），
      // isAbsolute 按本机平台判；真 win32 上 C:\... 同样判绝对。
      // 相对段（含 `.`）跳过：解析出的 candidate 会相对 cwd。
      if (!isAbsolute(dir) && !/^[A-Za-z]:[\\/]/.test(dir)) continue;
      const candidate = join(dir, name);
      try {
        if (existsSync(candidate)) return candidate;
      } catch { /* 不存在或不可读就继续找下一个 PATH 目录 */ }
    }
  }
  return null;
}

/** Windows 上 PowerShell 是否可用（Job Object 后端的前提）。 */
export function windowsSandboxAvailable(pathEnv?: string): boolean {
  return findPowerShell(pathEnv) !== null;
}

/**
 * 生成 PowerShell 脚本（纯函数，可在任何平台单测）。
 *
 * 做法：Add-Type 内联 C# P/Invoke 调 kernel32 建 Job Object；
 * LimitFlags 固定带 JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE（0x2000，作业关柄即全杀，
 * 孤儿进程不留）；maxProcesses > 0 时再加 JOB_OBJECT_LIMIT_ACTIVE_PROCESS（0x8）；
 * maxMemoryMB > 0 时再加 JOB_OBJECT_LIMIT_JOB_MEMORY（0x200，作业总内存上限）。
 * 内存上限必须走扩展结构（JOBOBJECT_EXTENDED_LIMIT_INFORMATION，class 9）：
 * BasicLimits（class 2）里第二个 long 字段的真实含义是 PerJobUserTimeLimit，
 * 不是 JobMemoryLimit——旧代码把它当内存槽位写，512MB 会被当成约 54 秒 CPU
 * 时间（布局字节数恰好对得上所以 echo 测试没炸，但语义是错的）。
 * 子进程是 cmd.exe /c (<命令>)，输出重定向到临时文件（防管道死锁），
 * 等退出后一次性读回、按原退出码退出；finally 里删临时文件并关作业句柄。
 * 接管失败时不一律抛错：先查子进程是否已在父作业中（CI runner 会把步骤进程
 * 放进自己的作业，子进程出生即在其中；Windows 规定一个进程只能属于一个作业，
 * 此时 AssignProcessToJobObject 必然失败）——已在父作业中则降级执行并在 stderr
 * 告警（Job Object 限制不生效，工具级规则兜底）；进程在接管前已退出（极快命令）
 * 则直接读退出码；其余接管失败仍 fail-closed（CI #92 根因）。
 */
export function buildJobObjectScript(command: string, opts: JobObjectOptions): string {
  if (opts.mode === "danger-full-access") {
    throw new Error("danger-full-access 与沙箱互斥：该模式要求无限制执行，不能进 Job Object；如需无限制请用 --sandbox local 并自行承担风险");
  }
  const maxProcs = Math.max(0, Math.floor(opts.maxProcesses ?? 64));
  const maxMemBytes = Math.max(0, Math.floor(opts.maxMemoryMB ?? 0)) * 1024 * 1024;
  // 命令与工作目录走 Base64 进脚本：任意引号、$、反引号都不会破坏脚本结构。
  const cmdB64 = Buffer.from(command, "utf-8").toString("base64");
  const wdB64 = Buffer.from(opts.workdir, "utf-8").toString("base64");
  const lines: string[] = [
    "$ErrorActionPreference = \"Stop\"",
    `$cmd = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String("${cmdB64}"))`,
    `$workdir = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String("${wdB64}"))`,
    "Add-Type -TypeDefinition @\"",
    "using System;",
    "using System.Runtime.InteropServices;",
    "public static class NyraJobObject {",
    "  [DllImport(\"kernel32.dll\", SetLastError = true)]",
    "  public static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);",
    "  [DllImport(\"kernel32.dll\", SetLastError = true)]",
    "  public static extern bool SetInformationJobObject(IntPtr hJob, int JobObjectInfoClass, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);",
    "  [DllImport(\"kernel32.dll\", SetLastError = true)]",
    "  public static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);",
    "  [DllImport(\"kernel32.dll\", SetLastError = true)]",
    "  public static extern bool IsProcessInJob(IntPtr hProcess, IntPtr hJob, out bool result);",
    "  [DllImport(\"kernel32.dll\", SetLastError = true)]",
    "  public static extern bool CloseHandle(IntPtr hObject);",
    "  [StructLayout(LayoutKind.Sequential)]",
    "  public struct BasicLimits {",
    "    public long PerProcessUserTimeLimit;",
    "    public long PerJobUserTimeLimit;",
    "    public uint LimitFlags;",
    "    public UIntPtr MinimumWorkingSetSize;",
    "    public UIntPtr MaximumWorkingSetSize;",
    "    public uint ActiveProcessLimit;",
    "    public UIntPtr Affinity;",
    "    public uint PriorityClass;",
    "    public uint SchedulingClass;",
    "  }",
    "  [StructLayout(LayoutKind.Sequential)]",
    "  public struct ExtendedLimits {",
    "    public BasicLimits BasicLimit;",
    "    public long ReadOperationCount;",
    "    public long WriteOperationCount;",
    "    public long OtherOperationCount;",
    "    public long ReadTransferCount;",
    "    public long WriteTransferCount;",
    "    public long OtherTransferCount;",
    "    public UIntPtr ProcessMemoryLimit;",
    "    public UIntPtr JobMemoryLimit;",
    "    public UIntPtr PeakProcessMemoryUsed;",
    "    public UIntPtr PeakJobMemoryUsed;",
    "  }",
    "}",
    "\"@",
    "$job = [NyraJobObject]::CreateJobObject([IntPtr]::Zero, $null)",
    "if ($job -eq [IntPtr]::Zero) { throw \"CreateJobObject 失败\" }",
    "$limits = [NyraJobObject+ExtendedLimits]::new()",
    "$limits.BasicLimit.LimitFlags = 0x2000",
    ...(maxProcs > 0
      ? ["$limits.BasicLimit.LimitFlags = $limits.BasicLimit.LimitFlags -bor 0x8", `$limits.BasicLimit.ActiveProcessLimit = ${maxProcs}`]
      : []),
    ...(maxMemBytes > 0
      ? ["$limits.BasicLimit.LimitFlags = $limits.BasicLimit.LimitFlags -bor 0x200", `$limits.JobMemoryLimit = ${maxMemBytes}`]
      : []),
    "$size = [System.Runtime.InteropServices.Marshal]::SizeOf($limits)",
    "$ptr = [System.Runtime.InteropServices.Marshal]::AllocHGlobal($size)",
    "try {",
    "  [System.Runtime.InteropServices.Marshal]::StructureToPtr($limits, $ptr, $false)",
    "  $ok = [NyraJobObject]::SetInformationJobObject($job, 9, $ptr, [uint32]$size)",
    "  if (-not $ok) { throw \"SetInformationJobObject 失败\" }",
    "} finally {",
    "  [System.Runtime.InteropServices.Marshal]::FreeHGlobal($ptr)",
    "}",
    "$outFile = [System.IO.Path]::GetTempFileName()",
    "$errFile = [System.IO.Path]::GetTempFileName()",
    "$code = 0",
    "try {",
    "  $psi = New-Object System.Diagnostics.ProcessStartInfo",
    "  $psi.FileName = \"cmd.exe\"",
    "  $psi.Arguments = '/c (' + $cmd + ') > \"' + $outFile + '\" 2> \"' + $errFile + '\"'",
    "  $psi.WorkingDirectory = $workdir",
    "  $psi.UseShellExecute = $false",
    "  $psi.RedirectStandardOutput = $false",
    "  $psi.RedirectStandardError = $false",
    "  $psi.CreateNoWindow = $true",
    "  $p = New-Object System.Diagnostics.Process",
    "  $p.StartInfo = $psi",
    "  [void]$p.Start()",
    "  $assigned = [NyraJobObject]::AssignProcessToJobObject($job, $p.Handle)",
    "  if (-not $assigned) {",
    "    $alreadyInJob = $false",
    "    [void][NyraJobObject]::IsProcessInJob($p.Handle, [IntPtr]::Zero, [ref]$alreadyInJob)",
    "    if ($alreadyInJob) {",
    "      [Console]::Error.WriteLine(\"警告：子进程已在父作业中（例如 CI runner 的作业），Job Object 限制不生效，本次改用工具级规则兜底\")",
    "    } elseif ($p.HasExited) {",
    "      # 进程在接管前已退出（极快命令），无须再接管，直接读退出码",
    "    } else {",
    "      try { $p.Kill() } catch {}",
    "      throw \"AssignProcessToJobObject 失败\"",
    "    }",
    "  }",
    "  $p.WaitForExit()",
    "  $code = $p.ExitCode",
    "  if (Test-Path $outFile) { [Console]::Out.Write([System.IO.File]::ReadAllText($outFile)) }",
    "  if (Test-Path $errFile) { [Console]::Error.Write([System.IO.File]::ReadAllText($errFile)) }",
    "} finally {",
    "  Remove-Item $outFile -ErrorAction SilentlyContinue",
    "  Remove-Item $errFile -ErrorAction SilentlyContinue",
    "  [void][NyraJobObject]::CloseHandle($job)",
    "}",
    "exit $code",
  ];
  return lines.join("\n");
}

/** 给 doctor 用的一行摘要。 */
export function describeJobObject(opts: JobObjectOptions): string {
  const mem = (opts.maxMemoryMB ?? 0) > 0 ? `，作业总内存上限 ${opts.maxMemoryMB}MB` : "";
  return `Job Object（PowerShell + kernel32），模式 ${opts.mode}，同时存活进程上限 ${opts.maxProcesses ?? 64}${mem}；不管文件与网络隔离，仍由工具级规则兜底`;
}

// ---- 执行：powershell -Command <脚本> ----
// 返回值形状与 sandbox.ts 的 RunSandboxedResult 一致，便于 tools.ts 复用同一个
// formatSandboxResult。失败（PowerShell 不在、spawn 失败）必须抛错——绝不静默裸奔。
export async function runWindowsSandboxed(
  command: string,
  opts: WindowsSandboxRunOptions,
): Promise<WindowsSandboxRunResult> {
  // 第 75 批：allowNet=false 先拦联网工具、再找 PowerShell——拒绝口径
  // 不依赖 PowerShell 是否存在，命令确定未执行（与 shell 工具在进
  // PowerShell 前预检同语义）。allowNet 未传/true 不查，见选项注释。
  if (opts.allowNet === false) {
    const netDenied = checkJobObjectNetworkDenied(command);
    if (netDenied) throw new JobObjectNetworkDeniedError(netDenied);
  }
  const ps = findPowerShellPath();
  if (!ps) {
    throw new WindowsSandboxUnavailableError(
      "Windows 上找不到 PowerShell（powershell.exe 或 pwsh.exe），无法使用 Job Object 沙箱；请改回 --sandbox auto 或 --sandbox local",
    );
  }
  const script = buildJobObjectScript(command, {
    mode: opts.mode, workdir: opts.workdir,
    maxProcesses: opts.maxProcesses, maxMemoryMB: opts.maxMemoryMB,
  });
  const timeoutMs = (opts.timeout ?? 60) * 1000;
  // 可靠性打磨第 1 项第一批：信号已 abort 时不启动，直接以 CancelError
  // 拒绝（调用方认得出“这是取消”，不记成沙箱失败）。
  if (opts.signal?.aborted) throw cancelErrorFromSignal(opts.signal, "stop");
  return new Promise<WindowsSandboxRunResult>((resolvePromise, rejectPromise) => {
    // 第 49 批登记：ps 是 PATH 解析出的全路径（见 findPowerShellPath），
    // script argv 直传；command/workdir 经 Base64 进脚本（见
    // buildJobObjectScript），command 整段最终经 cmd.exe /c 解释是
    // shell 工具本职（审批在 tools.ts 上游），maxProcesses/
    // maxMemoryMB 数值在脚本生成时已 floor 夹取、无字符串拼接注入。
    const child = spawn(ps, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
      cwd: opts.workdir,
      // 第 47 批：子进程环境走白名单（SystemRoot/WINDIR/COMSPEC/PATHEXT
      // 已在白名单里），密钥不进沙箱；USERPROFILE/APPDATA/LOCALAPPDATA
      // 是 Windows 程序找用户目录的非密钥变量，显式补上免得子命令找不到家。
      env: buildChildEnv({
        USERPROFILE: process.env["USERPROFILE"],
        APPDATA: process.env["APPDATA"],
        LOCALAPPDATA: process.env["LOCALAPPDATA"],
      }),
    });
    registerTrackedProcessTree(child, "windows-sandbox");
    // 第 54 批：累积封顶（同 tools shell 口径），省略量拼进 stderr 尾。
    const stdoutCap = new CappedText(shellOutputCapChars());
    const stderrCap = new CappedText(shellOutputCapChars());
    const cappedStdout = (): string => stdoutCap.text() + (stdoutCap.note() ? `\n${stdoutCap.note()}` : "");
    const cappedStderr = (): string => stderrCap.text() + (stderrCap.note() ? `\n${stderrCap.note()}` : "");
    let timedOut = false;
    let done = false;
    const finish = (value: WindowsSandboxRunResult): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolvePromise(value);
    };
    // 取消：信号 abort 时杀掉 PowerShell 子进程，以 CancelError 拒绝
    //（不是超时结果）。finish 的 done 守卫保证只落定一次。
    // 第 68 批：整树杀（taskkill /T）——正常路径靠 Job Object 关柄杀
    // 作业内进程，但降级路径（子进程已在父作业中、Assign 失败、作业
    // 为空）杀 PowerShell 本身漏掉 cmd.exe 整棵树；taskkill /T 两条
    // 路径都覆盖。
    const onAbort = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      killProcessTree(child);
      rejectPromise(cancelErrorFromSignal(opts.signal!, "stop"));
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      // 第 68 批：同 onAbort，整树杀覆盖 Job Object 降级路径。
      killProcessTree(child);
      setTimeout(() => {
        finish({ code: -1, stdout: cappedStdout(), stderr: cappedStderr() + `\n错误：沙箱内命令超时（${opts.timeout ?? 60} 秒）` });
      }, 1000);
    }, timeoutMs);
    child.stdout?.on("data", (d: Buffer) => { stdoutCap.push(d.toString("utf-8")); });
    child.stderr?.on("data", (d: Buffer) => { stderrCap.push(d.toString("utf-8")); });
    child.on("close", (code) => {
      if (timedOut) { finish({ code: -1, stdout: cappedStdout(), stderr: cappedStderr() + `\n错误：沙箱内命令超时（${opts.timeout ?? 60} 秒）` }); return; }
      finish({ code: code ?? -1, stdout: cappedStdout(), stderr: cappedStderr() });
    });
    child.on("error", (err: Error) => {
      clearTimeout(timer);
      if (done) return;
      done = true;
      opts.signal?.removeEventListener("abort", onAbort);
      rejectPromise(new WindowsSandboxUnavailableError(`PowerShell 启动失败：${err.message}`));
    });
  });
}
