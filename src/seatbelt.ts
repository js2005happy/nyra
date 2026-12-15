// src/seatbelt.ts — P0-6：macOS Seatbelt 沙箱（学 Claude Code 用 sandbox-exec）。
//
// 与 Linux 的 bwrap 是同一层东西：内核级拦截，不是"工具级规则"。差别在于
// macOS 用 SBPL（Sandbox Profile Language，一个 Scheme 方言）描述策略，通过
// `sandbox-exec -p '<profile>' <cmd>` 执行。
//
// 本模块只做两件事，且都是纯函数/只读探测，便于在非 macOS 机器上单测：
//   1. buildSeatbeltProfile()：把 Nyra 的 mode + workdir + allowNet 翻译成 SBPL
//   2. seatbeltBinary()：定位 sandbox-exec（macOS 上固定 /usr/bin/sandbox-exec）
//
// 真正的执行在 tools.ts 的 shell 分支里（与 bwrap 同款），本模块不 spawn。
//
// 已知边界（写清楚，别让人以为它能替代容器）：
//   - SBPL 只能约束文件/网络/进程等系统调用面，不能防"工作目录内的逻辑破坏"
//   - macOS 上 subprocess 继承沙箱，逃逸需要沙箱漏洞；但 fork 出的 daemon 只要
//     在 profile 允许范围内仍可运行
//   - Apple 未把 SBPL 当稳定 API，语法可能随系统版本变化；profile 走最小集
import { existsSync, realpathSync } from "node:fs";
import { posix } from "node:path";
/**
 * 统一取消信号（可靠性打磨第 1 项第一批）。cancel.ts 是叶子模块，
 * 不 import 任何 src 内模块，这里静态导入不会形成循环导入。
 */
import { cancelErrorFromSignal } from "./cancel.ts";
import { buildChildEnv } from "./childEnv.ts";
import { CappedText, shellOutputCapChars } from "./resourceLimits.ts";
import { killProcessTree, registerTrackedProcessTree, treeSpawnOptions } from "./procTree.ts";

export type SeatbeltMode = "read-only" | "workspace-write" | "danger-full-access";

export interface SeatbeltOptions {
  mode: SeatbeltMode;
  /** 工作目录（绝对路径）。写权限只给这里 + 系统临时目录。 */
  workdir: string;
  /** 是否放开网络。默认 false（与 bwrap 后端一致：默认断网）。 */
  allowNet: boolean;
  /** 额外的可写路径（例如 ~/.nyra 需要写会话/记忆时由调用方显式传入）。 */
  extraWritable?: string[];
  /** 额外的只读路径（第 53 批：命令本体所在目录——node/bun 常在
   * /opt/homebrew、~/.nvm、CI 的 hostedtoolcache，不在系统白名单里，
   * 第 48 批收紧读面后沙箱内连解释器都读不到、MCP 服务器起不来。
   * 调用方按命令/参数实际位置显式传入，不放开整盘）。 */
  extraReadable?: string[];
}

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** sandbox-exec 是否可用（仅 macOS 才有；其他平台恒为 false）。 */
export function seatbeltBinary(): string | null {
  if (process.platform !== "darwin") return null;
  return existsSync(SANDBOX_EXEC) ? SANDBOX_EXEC : null;
}

export function seatbeltAvailable(): boolean {
  return seatbeltBinary() !== null;
}

/** SBPL 字符串字面量转义：双引号与反斜杠。
 * 第 49 批：含控制字符（含换行）的路径直接抛错——SBPL 字符串里
 * 裸换行的解析行为不该靠猜，workdir/extraWritable 出现控制字符
 * 只可能是拼错或注入尝试，fail-closed 不生成 profile。 */
function quote(p: string): string {
  if (/[\x00-\x1f\x7f]/.test(p)) {
    throw new Error(`Seatbelt 路径含控制字符，拒绝生成 profile：${JSON.stringify(p)}`);
  }
  return `"${p.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * 第 57 批：路径的两种拼写——原拼写 + canonical（realpath，存在时）。
 * macOS 上 /tmp、/var、/etc 都是软链（→ /private/...），CI 的
 * workdir/工具目录也常经软链到达；SBPL 按内核解析后的路径匹配，
 * 只发原拼写会让沙箱内读不到本该可读的目录（mac CI 三红根因之一）。
 * 两种都发：原拼写覆盖尚未存在的路径，canonical 覆盖软链目标。
 */
function pathVariants(p: string): string[] {
  const out = [p];
  try {
    const real = realpathSync(p);
    if (real !== p) out.push(real);
  } catch { /* 不存在/读不到：只发原拼写 */ }
  return out;
}

/**
 * 路径的祖先链（不含自身，含根 "/"）：/a/b/c → ["/a/b", "/a", "/"]。
 * 第 64 批纯函数完整性：先 posix.normalize（此前 /a//b///c 的
 * 祖先全是带重复斜杠的死拼写、干净的 /a/b 反而缺失；/a/./b、
 * /a/../b 同理发永不命中的 literal，SBPL 按内核解析后路径匹配）。
 * 词法折叠 ".." 跨软链与内核解析可能不一致，但路径存在时
 * realpath 变体的祖先链才是内核真链，原拼写链本就是 best-effort，
 * 折叠不构成回归；最坏少发一条 metadata 使穿越被拒（fail-closed），
 * 祖先只发 file-read-metadata、不 widen 内容读写。
 * 相对/Windows 拼写回空：契约是 darwin 绝对路径，相对 literal
 * 进 SBPL 永不命中，不假装处理（也不抛错——跨平台纯函数测试会
 * 把 C:\ 路径喂进 profile 生成，profile 只在 darwin 执行）。
 * 反斜杠在 darwin 是合法文件名字符、不是分隔符，绝不当分隔符拆。
 */
export function ancestorsOf(p: string): string[] {
  if (!p.startsWith("/")) return [];
  const out: string[] = [];
  let cur = posix.normalize(p).replace(/\/+$/, "");
  for (;;) {
    const idx = cur.lastIndexOf("/");
    if (idx < 0) break;
    cur = idx === 0 ? "/" : cur.slice(0, idx);
    out.push(cur);
    if (cur === "/") break;
  }
  return out;
}

/**
 * 生成 SBPL profile。
 *
 * 原则：默认拒绝（deny default），再逐项放行——这比"默认允许再禁止"安全得多，
 * 也是 Apple 自己给出的推荐写法。三档 mode 的差异：
 *
 * | mode | 文件写 | 网络 |
 * |---|---|---|
 * | read-only | 不给写（除 /dev/null 等） | 按 allowNet |
 * | workspace-write | workdir + 临时目录 | 按 allowNet |
 * | danger-full-access | 全放开 | 全放开 |
 */
export function buildSeatbeltProfile(opts: SeatbeltOptions): string {
  const { mode, workdir, allowNet, extraWritable = [], extraReadable = [] } = opts;
  if (mode === "danger-full-access") {
    // 与 bwrap 后端语义保持一致：该模式要求无限制执行，profile 只保留最小声明。
    return "(version 1)\n(allow default)\n";
  }

  // 第 57 批：workdir/extra* 入 profile 前 realpath，原拼写与
  // canonical 都发 subpath（软链目录两种拼写都认，见 pathVariants）。
  const workdirVariants = pathVariants(workdir);
  const writableVariants = extraWritable.flatMap(pathVariants);
  const readableVariants = extraReadable.flatMap(pathVariants);
  const subpaths = (paths: string[]): string =>
    [...new Set(paths)].map((p) => `(subpath ${quote(p)})`).join(" ");

  // 第 67 批：系统只读根抽成一份清单，file-read* 与
  // file-map-executable 共用子集、祖先 metadata 也从它推导，避免
  // 三处手抄漂移（65 批只补了读、没补映射与祖先，仍 SIGABRT）。
  // /private/var/select：/bin/sh 启动读 select/sh 软链定真身；
  // /Applications：git 等 /usr/bin 垫片经 xcrun 落到 Xcode 的
  // Contents/Developer，只读不给写；/opt：homebrew 等工具链所在
  // （Workshop/Codex 基础 profile 同款系统面）。仍是白名单，
  // home 内的密钥目录不在内（第 48 批口径不变）。
  const systemReadRoots = [
    "/usr", "/System", "/Library", "/bin", "/sbin", "/etc", "/private/etc",
    "/dev", "/private/tmp", "/private/var/folders",
    "/private/var/select", "/var/select",
    "/private/var/db/timezone", "/var/db/timezone",
    // dyld shared cache 真身位置（第 65 批）：macOS 14+ 在
    // Preboot/Cryptexes 卷，SBPL 按内核解析路径匹配，只给
    // /System 词法路径时 dyld 打不开 cache 直接 abort。
    "/System/Volumes/Preboot", "/private/preboot",
    "/System/Cryptexes", "/private/var/db/dyld", "/var/db/dyld",
    "/Applications", "/opt",
  ];
  // 可执行映射根：dyld 映射主程序/dylib/shared cache 走
  // file-map-executable，与 file-read* 是两个 operation，
  // 只给读不给映射时启动即 abort（空 stderr 的 SIGABRT 形态）。
  // 只给二进制与 cache 真正所在处，不给 /dev、临时目录、时区等。
  const systemMapRoots = [
    "/usr", "/System", "/Library", "/bin", "/sbin",
    "/System/Volumes/Preboot", "/private/preboot",
    "/System/Cryptexes", "/private/var/db/dyld", "/var/db/dyld",
    "/Applications", "/opt",
  ];

  const lines: string[] = [
    "(version 1)",
    "(deny default)",
    "",
    ";; 进程与基本系统调用：不放开就没法起 shell",
    "(allow process-exec*)",
    "(allow process-fork)",
    "(allow sysctl-read)",
    "(allow signal (target same-sandbox))",
    "",
    ";; 启动面（第 57 批）：dyld/libSystem 启动要查用户库与日志服务、",
    ";; 建 posix shm、查同沙箱进程信息；不放行 node/git 在沙箱内",
    ";; 启动即死（mac CI 三红）。只给这几项，不放开 mach-lookup 全面。",
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo")',
    '  (global-name "com.apple.system.logger")',
    // 第 65 批：57 批后 mac 真执行仍信号死（echo/git 均 code=-1、
    // kill -SEGV 变 SIGABRT）——dyld/libSystem 启动 abort 的典型面：
    // cfprefsd（偏好域）、securityd/trustd（证书链校验）、
    // notification_center（darwin 通知注册）。只给这几个具名服务，
    // 不放开 mach-lookup 全面。
    '  (global-name "com.apple.cfprefsd.daemon")',
    '  (global-name "com.apple.cfprefsd.agent")',
    '  (global-name "com.apple.securityd")',
    '  (global-name "com.apple.securityd.xpc")',
    '  (global-name "com.apple.trustd")',
    '  (global-name "com.apple.trustd.agent")',
    '  (global-name "com.apple.ocspd")',
    // 第 67 批：旧名 DirectoryService.libinfo（部分系统版本仍查这个
    // 名字）、分布式通知、mDNS/SystemConfiguration（getaddrinfo 与
    // 网络配置查询走）、CoreServices（启动时查 LaunchServices）。
    // 仍是具名清单，不放开 mach-lookup 全面；不存在的服务名只是
    // 永不命中，不影响 profile 编译。
    '  (global-name "com.apple.system.DirectoryService.libinfo")',
    '  (global-name "com.apple.distributed_notifications@Uv3")',
    '  (global-name "com.apple.mDNSResponder")',
    '  (global-name "com.apple.SystemConfiguration.configd")',
    '  (global-name "com.apple.CoreServices.coreservicesd")',
    '  (global-name "com.apple.system.notification_center"))',
    "(allow ipc-posix-shm)",
    // 第 67 批：POSIX 信号量与 per-pid mach 服务注册同属启动面
    // （Codex/Chrome 基础 profile 与 Apple system.sb 均放行）；
    // mach-register 只给 local-name-prefix ""（本进程自己的服务名），
    // 不是 mach-lookup 全面放开。
    "(allow ipc-posix-sem)",
    '(allow mach-register (local-name-prefix ""))',
    "(allow process-info* (target same-sandbox))",
    // 第 65 批：偏好域只读 + 系统 socket（getaddrinfo/通知走）+
    // 设备 ioctl（tty 探测）——缺任一项 libSystem 都可能 abort 而非
    // 返回 EPERM，表现为信号死而非干净报错。
    "(allow user-preference-read)",
    "(allow system-socket)",
    '(allow file-ioctl (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr") (literal "/dev/tty"))',
    "",
    ";; 读：系统区域 + 工作目录 + 临时目录白名单（第 48 批：此前",
    ";; file-read* 全盘可读，沙箱内 cat ~/.ssh/id_rsa 不受禁读约束）；",
    ";; 时区库（第 57 批）：本地时间换算要读，两种拼写都给。",
    // 第 67 批：macOS 26 上每个进程启动都读根目录的 listing，
    // 只给 "/" metadata 时 /usr/bin/true 都 SIGABRT（空 stderr，
    // 与 65 批 CI 形态吻合）。只给 literal "/" 的 file-read-data：
    // 顶层名字可见，其下任何内容仍按白名单，不发 (subpath "/")。
    '(allow file-read-data (literal "/"))',
    `(allow file-read* ${subpaths(systemReadRoots)} ${subpaths(workdirVariants)})`,
    ";; 可执行映射（第 67 批）：dyld 映射主程序/dylib/cache 的",
    ";; operation 与 file-read* 分开，缺它启动即 abort；范围与",
    ";; 读白名单的二进制子集 + 工作目录一致，不 widen 写面。",
    `(allow file-map-executable ${subpaths(systemMapRoots)} ${subpaths(workdirVariants)})`,
    "",
  ];
  // extraWritable/extraReadable 同理补映射：MCP 的 node/bun 本体
  // 在 hostedtoolcache/homebrew 时只给读不给映射，解释器起不来。
  for (const p of [...new Set(writableVariants)]) {
    lines.push(`(allow file-read* (subpath ${quote(p)}))`);
    lines.push(`(allow file-map-executable (subpath ${quote(p)}))`);
  }
  for (const p of [...new Set(readableVariants)]) {
    lines.push(`(allow file-read* (subpath ${quote(p)}))`);
    lines.push(`(allow file-map-executable (subpath ${quote(p)}))`);
  }
  // 第 57 批：祖先链 metadata——路径穿越（stat/lstat 逐级）要读每级
  // 祖先的 metadata，只给目标 subpath 时 realpath/getcwd 类调用在
  // 祖先处被拒，进程看似“目录不存在”。只给 metadata，不给内容读。
  const ancestorSet = new Set<string>();
  // 第 67 批：系统只读根的祖先也要 metadata——此前只算
  // workdir/extra 的祖先链，/private、/private/var、/private/var/db
  // 这类穿越点全靠 workdir 恰好在 /private/var/folders 下才被顺带
  // 覆盖；真实 workdir 在 home 下时 dyld stat cache 路径在祖先处
  // 被拒。只给 metadata，不给内容读（口径同第 57 批）。
  for (const p of [...systemReadRoots, ...workdirVariants, ...writableVariants, ...readableVariants]) {
    for (const a of ancestorsOf(p)) ancestorSet.add(a);
  }
  if (ancestorSet.size > 0) {
    lines.push(";; 祖先链 metadata（第 57 批）：只给 stat 类穿越，不给内容读");
    for (const a of ancestorSet) lines.push(`(allow file-read-metadata (literal ${quote(a)}))`);
  }
  lines.push("");

  // 写：只有工作目录（workspace-write）与临时目录
  if (mode === "workspace-write") {
    lines.push(";; 写：仅工作目录 + 临时目录");
    lines.push(`(allow file-write* ${subpaths(workdirVariants)})`);
    lines.push('(allow file-write* (subpath "/private/tmp"))');
    lines.push('(allow file-write* (subpath "/private/var/folders"))');
    for (const p of [...new Set(writableVariants)]) lines.push(`(allow file-write* (subpath ${quote(p)}))`);
    // 第 57 批：workspace-write 也给设备节点写数据（重定向到
    // /dev/null、写 stdout/stderr 此前只在 read-only 分支有）。
    lines.push('(allow file-write-data (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr"))');
    lines.push("");
  } else {
    lines.push(";; 只读模式：不给任何 file-write，只留必须的设备节点");
    lines.push('(allow file-write-data (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr"))');
    lines.push("");
  }

  // 网络
  lines.push(allowNet ? ";; 网络：已显式放开" : ";; 网络：默认断开");
  if (allowNet) {
    lines.push("(allow network*)");
  } else {
    lines.push("(allow network-bind (local ip))");
    lines.push("(allow network-inbound (local ip \"localhost:*\"))");
    lines.push("(allow network-outbound (remote ip \"localhost:*\"))");
  }
  lines.push("");
  return lines.join("\n");
}

/** 给 doctor 用的一行摘要。 */
export function describeSeatbelt(opts: SeatbeltOptions): string {
  return `Seatbelt（sandbox-exec），模式 ${opts.mode}，工作目录可写=${opts.mode === "workspace-write"}，网络=${opts.allowNet ? "放开" : "本地回环"}`;
}

// ---- 执行：sandbox-exec -p '<profile>' /bin/sh -c <command> ----
// 返回值形状与 sandbox.ts 的 RunSandboxedResult 一致，便于 tools.ts 复用同一个
// formatSandboxResult。失败（sandbox-exec 不在、spawn 失败）必须抛错——绝不静默裸奔。
export interface SeatbeltRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export class SeatbeltUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SeatbeltUnavailableError";
  }
}

export async function runSeatbelt(
  command: string,
  opts: { workdir: string; mode: SeatbeltMode; allowNet: boolean; timeout?: number; profileExtra?: string[]; signal?: AbortSignal | undefined },
): Promise<SeatbeltRunResult> {
  const bin = seatbeltBinary();
  if (!bin) throw new SeatbeltUnavailableError("sandbox-exec 不可用（仅 macOS 提供）");
  const profile = buildSeatbeltProfile({
    mode: opts.mode,
    workdir: opts.workdir,
    allowNet: opts.allowNet,
    extraWritable: opts.profileExtra ?? [],
  });
  const timeoutMs = (opts.timeout ?? 60) * 1000;
  // 可靠性打磨第 1 项第一批：信号已 abort 时不启动，直接以 CancelError
  // 拒绝（调用方认得出“这是取消”，不记成沙箱失败）。
  if (opts.signal?.aborted) throw cancelErrorFromSignal(opts.signal, "stop");
  const { spawn } = await import("node:child_process");
  return new Promise<SeatbeltRunResult>((resolvePromise, rejectPromise) => {
    let settled = false;
    // 第 49 批登记：bin 是固定绝对路径 /usr/bin/sandbox-exec，
    // profile 与 command 都 argv 直传；command 整段经沙箱内
    // /bin/sh -c 解释是 shell 工具本职（审批在 tools.ts 上游），
    // profile 里的路径经 quote 转义、控制字符直接拒绝（见上）。
    const child = spawn(bin, ["-p", profile, "/bin/sh", "-c", command], {
      cwd: opts.workdir,
      // 第 68 批：detached 自成进程组，超时/取消整组杀（此前单杀
      // sandbox-exec，沙箱内孙进程成孤儿）。Ctrl+C 不直达子组：
      // 收尸靠下面的 abort 监听与超时定时器，二者都在本 Promise 内
      // 必达（signal 由 tools.ts 上游在取消时 abort）。
      ...treeSpawnOptions(),
      // 第 47 批：子进程环境走白名单，密钥不进沙箱（与 bwrap 同口径）。
      env: buildChildEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    // 第 69 批：登记在跑组，cli 收到 SIGINT/SIGTERM 或退出时统一升级杀
    // （此前只靠 abort/超时收尸，父进程信号退出时沙箱内进程成孤儿）；
    // exit/close 自动注销。
    registerTrackedProcessTree(child, "seatbelt");
    // 第 54 批：累积封顶（同 shell 口径），防命令狂输出吃内存。
    const stdoutCap = new CappedText(shellOutputCapChars());
    const stderrCap = new CappedText(shellOutputCapChars());
    // 取消：信号 abort 时杀掉子进程，以 CancelError 拒绝（不是超时错）。
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killProcessTree(child);
      rejectPromise(cancelErrorFromSignal(opts.signal!, "stop"));
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      opts.signal?.removeEventListener("abort", onAbort);
      killProcessTree(child);
      rejectPromise(new SeatbeltUnavailableError(`Seatbelt 执行超时（>${opts.timeout ?? 60} 秒），已终止`));
    }, timeoutMs);
    child.stdout?.on("data", (b: Buffer) => { stdoutCap.push(b.toString("utf-8")); });
    child.stderr?.on("data", (b: Buffer) => { stderrCap.push(b.toString("utf-8")); });
    child.on("error", (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      rejectPromise(new SeatbeltUnavailableError(`sandbox-exec 启动失败：${err.message}`));
    });
    child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      // 第 57 批：被信号杀死时 code 为 null——与 bwrap 对齐记 -1
      // （此前记 0，信号死被当成功），信号名注记进 stderr。
      const stderrText = stderrCap.text() + (stderrCap.note() ? "\n" + stderrCap.note() : "");
      const signalNote = signal ? `错误：命令被信号 ${signal} 终止（沙箱内）` : "";
      resolvePromise({
        code: code ?? -1,
        stdout: stdoutCap.text() + (stdoutCap.note() ? "\n" + stdoutCap.note() : ""),
        stderr: signalNote ? (stderrText ? `${stderrText}\n${signalNote}` : signalNote) : stderrText,
      });
    });
  });
}
