// src/browserUse.ts — Chrome / Edge 自动启动与发现（CDP 只连本机 loopback）。
//
// 这一层只管“让浏览器跑起来并连上”：
//   - 端口上已有同种浏览器在跑 → 直接连，不重复启动；
//   - 没有 → 在三平台常规路径 + PATH 里找可执行文件，找不到就明确报错；
//   - 找到 → 用 Nyra 自己的 profile 目录启动（`~/.nyra/browser-profiles/<chrome|edge>`），
//     绝不碰用户真实浏览器 profile；无显示器的 Linux 默认 headless 启动；
//     环境变量 NYRA_BROWSER_NO_AUTOLAUNCH=1 时不启动、只连（CI / 不想自动起浏览器的机器上用），连不上就快速报错；
//     启动后等 /json 可访问再连，超时报中文错；
//   - 启动的进程记进 `~/.nyra/browser-launched.json`，`nyra browser stop` 只杀
//     Nyra 启动的那个进程，用户自己开的浏览器绝不碰。
//
// 发现与启动都可注入（测试用假 fetch / 假 spawn / 假端口探测），CI 里不真起浏览器。
// 循环只走 loopback：探测、连接、启动参数里没有任何对外地址。
//
// 出口重绑定边界（第 83 批复核，73 批登记的残余）：browser_navigate /
// browser_tabs new 的导航前预检在 tools.ts（assertPublicUrl，元数据硬线
// + allowPrivate 放行私网靠审批明示完整 URL），但预检之后由浏览器进程
// 自己解析+连接，Nyra 无 lookup 钩子钉 IP——预检与连接之间 DNS 重绑定、
// 以及页面重定向/子资源跳去私网或元数据地址，预检都拦不住。本层能做
// 的收紧只有启动参数（见 browserLaunchArgs）：Nyra 自启的浏览器把云
// 元数据主机名在解析层钉成解析失败，重定向/子资源跳去这些名字也一样
// 解析不了。诚实边界：①只覆盖 Nyra 自启的浏览器——连上用户自己开的、
// 或升级前已启动的浏览器没有这条规则；②IP 字面量（如 169.254.169.254）
// 不走主机名解析，规则管不到，起跳靠预检硬线、重定向跳字面量仍是残余；
// ③私网/环回是机主审批确认的合法场景（本地开发站），不做全域解析
// 映射（MAP * 会污染共享浏览器且误伤合法私网）；④不强制出口代理
// （代理 fail-closed 默认不改），真要根治须浏览器层出口代理/网络策略，
// 另批登记。取文本请走 web_fetch（已钉 IP）。
//
// 第 84 批：出口代理评估与 opt-in 落地。评估结论是全量默认强制
// 不可安全做（理由与残余登记在 src/browserEgressProxy.ts 文件头：
// 浏览器 detached 跨 Nyra 进程存活而进程内代理随启动进程退出、
// 审批放行的私网/本地站会被全量公网策略误伤、用户自开浏览器无法
// retrofit、上游代理环境须链式转发、QUIC/WebRTC 的 UDP 旁路取舍）。
// 本批落地 opt-in 子集：机主设 NYRA_BROWSER_EGRESS_PROXY=1 后，
// Nyra 自启浏览器挂本机回环出口代理（逐请求 fetchPublic 同口径
// 校验+钉 IP、元数据硬线、字面量与重绑定都拦；--proxy-bypass-list
// 含 <-loopback> 防环回绕过），默认关、默认行为不变。开启后
// fail-closed：已在跑的浏览器没走代理就拒绝连接并明说（不静默
// 绕过）；代理端口记进启动记录，重连时若代理随旧进程死了就在
// 原端口自愈重启（浏览器指向不变），端口被别的程序占了则报错；
// nyra browser stop 时关掉本进程内的代理。私网放行只认
// NYRA_ALLOW_PRIVATE_URLS=1（与 fetchPublic 同开关）；审批精确
// 放行名单、代理守护进程形态仍是另批登记项。
//
// 第 85 批：上游链式扩到 https/socks5（只连已校验 IP、fail-closed，
// 见 browserEgressProxy.ts）。本机鉴权 token 核心已备但本层不设——
// Chromium 无法经 --proxy-server 注入凭据，设了浏览器只会全网
// 407；守护进程形态须入口（entry.ts/cli.ts）加代理子命令分发 +
// 记录文件防 pid 复用，超出本批文件范围，两项登记在
// browserEgressProxy.ts 文件头，默认关口径不变。
//
// 第 86 批：CDP Fetch 鉴权代答经真机 Chromium 实测评估，结论仍
// 不接线（精确匹配判据与不泄漏已验成立，但 Fetch 做不到只处理
// 鉴权、浏览器内部请求覆盖不到、跨进程 token 归属未定，详见
// browserEgressProxy.ts 文件头 86 批登记）。本层仍不给代理设
// 本机鉴权，opt-in 与默认关口径均不变，不假装已鉴权。
//
// 第 87 批：自启/重连切守护进程 ensure（86 批登记关闭）。opt-in
// 开启自启时先 ensureBrowserEgressDaemon（detached 守护进程，
// 跨 Nyra 进程存活，一次性 CLI 退出后代理不再随进程死）；重连
// 记录里有 egress_proxy_port 时按原端口 ensure 自愈（守护进程
// 还活就复用、死了在原端口重起、被陌生程序占了 fail-closed，
// 不再认「探针通但无守护进程记录」的旧进程内代理——升级前
// 启动的浏览器须 browser stop 后重新启动）。默认关且记录没
// 挂代理时行为逐字不变：不 ensure、不 spawn、不写守护进程
// 记录/锁。stop 口径不变：stopLaunchedBrowser 同步签名不变、
// 文案不变，本进程新建的守护进程顺带 fire-and-forget 关（cli
// browser stop 仍 await stopBrowserEgressDaemon 兜底并输出，
// 两条不重复关同一守护进程靠「只关本进程新建的」登记区分）。

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  CDPBrowser,
  CDPError,
  CONNECT_TIMEOUT_MS,
  DEFAULT_PORT,
  type CDPOptions,
  type CDPTransport,
} from "./cdpBrowser.ts";
import { killProcessTree, killProcessTreeEscalating, registerTrackedProcessTree, treeSpawnOptions } from "./procTree.ts";
import {
  browserEgressProxyArgs,
  browserEgressProxyEnabled,
} from "./browserEgressProxy.ts";
import {
  ensureBrowserEgressDaemon,
  readBrowserEgressDaemonRecord,
  stopBrowserEgressDaemon,
  type EnsureBrowserEgressDaemonOptions,
  type EnsuredBrowserEgressDaemon,
} from "./browserEgressDaemon.ts";

export type BrowserKind = "chrome" | "edge";
/** 启动后等 /json 可访问的最长等待（毫秒）。 */
export const LAUNCH_WAIT_TIMEOUT_MS = 15_000;
/** 端口被占时顺延找空闲端口，最多试几个。 */
export const MAX_PORT_PROBE = 10;

export function browserKindName(kind: BrowserKind): string {
  return kind === "chrome" ? "Chrome" : "Edge";
}

/** 第 83 批：云元数据主机名在浏览器解析层钉成解析失败（~NOTFOUND）。
 * 只钉元数据服务专名（与 net.ts 元数据硬线同口径，metadata.google /
 * instance-data 是同一服务的别名，预检靠解析到链路本地段拦、重定向
 * 跳过去时预检不在场，这里补上）；不做 MAP * 全域映射，不碰私网
 * 合法场景。IP 字面量不走解析、管不到，边界见文件头。 */
export const BROWSER_METADATA_RESOLVER_RULES =
  "MAP metadata.google.internal ~NOTFOUND,MAP metadata.google ~NOTFOUND,MAP instance-data ~NOTFOUND";

/** Nyra 自启浏览器的启动参数（纯函数，供守卫测试钉口径）。
 * --no-pings：关 <a ping> 超链接审计外发，子资源面少一条静默出口。 */
export function browserLaunchArgs(port: number, profile: string, headless: boolean): string[] {
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    `--host-resolver-rules=${BROWSER_METADATA_RESOLVER_RULES}`,
    "--no-pings",
  ];
  if (headless) args.push("--headless=new");
  return args;
}

/** 工具/CLI 参数里的 browser 值：不填默认 chrome，填错直接报中文错。 */
export function parseBrowserKind(value: unknown): BrowserKind {
  if (value === undefined || value === null || value === "") return "chrome";
  if (value === "chrome" || value === "edge") return value;
  throw new CDPError(`浏览器只能是 chrome 或 edge，收到：${String(value)}`);
}

/** Nyra 自己的浏览器 profile 目录（绝不碰用户真实浏览器 profile）。 */
export function browserProfileDir(home: string, kind: BrowserKind): string {
  return join(home, "browser-profiles", kind);
}

export function browserLaunchedRecordPath(home: string): string {
  return join(home, "browser-launched.json");
}

export interface BrowserLaunchRecord {
  browser: BrowserKind;
  port: number;
  /** 只在 Nyra 自己启动时才有；连上用户自己开的浏览器时没有 pid。 */
  pid?: number | undefined;
  profile: string;
  /** CLI `browser tabs switch` 记下的当前标签页（下次命令接着用）。 */
  target_id?: string | undefined;
  /** 第 84 批：opt-in 出口代理的回环端口（浏览器 --proxy-server 指向它）；
   *  没挂代理启动的浏览器没有此字段。重连时据此自愈重启代理。 */
  egress_proxy_port?: number | undefined;
  started_at: string;
}

export function readBrowserLaunchRecord(home: string): BrowserLaunchRecord | null {
  try {
    const raw = readFileSync(browserLaunchedRecordPath(home), "utf-8");
    const rec = JSON.parse(raw) as Partial<BrowserLaunchRecord>;
    if (rec.browser !== "chrome" && rec.browser !== "edge") return null;
    if (typeof rec.port !== "number" || typeof rec.profile !== "string") return null;
    return {
      browser: rec.browser,
      port: rec.port,
      pid: typeof rec.pid === "number" ? rec.pid : undefined,
      profile: rec.profile,
      target_id: typeof rec.target_id === "string" ? rec.target_id : undefined,
      egress_proxy_port: typeof rec.egress_proxy_port === "number"
        && Number.isInteger(rec.egress_proxy_port)
        && rec.egress_proxy_port >= 1 && rec.egress_proxy_port <= 65535
        ? rec.egress_proxy_port
        : undefined,
      started_at: typeof rec.started_at === "string" ? rec.started_at : "",
    };
  } catch {
    return null;
  }
}

export function writeBrowserLaunchRecord(home: string, rec: BrowserLaunchRecord): void {
  mkdirSync(home, { recursive: true });
  writeFileSync(
    browserLaunchedRecordPath(home),
    JSON.stringify(rec, null, 2) + "\n",
    { mode: 0o600 },
  );
}

export function clearBrowserLaunchRecord(home: string): void {
  try {
    rmSync(browserLaunchedRecordPath(home), { force: true });
  } catch {
    // 忽略。
  }
}

/** 记下 CLI 当前标签页（只在有启动记录时才记；没有记录说明浏览器没经过 Nyra 启动/连接）。 */
export function setActiveTarget(home: string, targetId: string): void {
  const rec = readBrowserLaunchRecord(home);
  if (!rec) return;
  writeBrowserLaunchRecord(home, { ...rec, target_id: targetId });
}

// ---- 第 87 批：opt-in 出口代理守护进程登记 ----
//
// 代理活在 detached 守护进程里（browserEgressDaemon.ts），与
// detached 浏览器同寿命口径；本进程只登记「自己新建的」守护
// 进程（home → 端口），供启动失败收尾 / stopLaunchedBrowser /
// shutdown 时关掉自己新建的那个。复用别人建的守护进程不登记：
// 关它归 cli browser stop（await stopBrowserEgressDaemon）或
// 守护进程孤儿回收，不在本进程顺手关（免得与 cli 的 awaited
// stop 双关竞态、输出口径漂移）。
const trackedEgressDaemons = new Map<string, number>();

/** 本进程新建且尚未关的出口代理守护进程端口（测试与状态核查用）。 */
export function activeBrowserEgressProxyPorts(): number[] {
  return [...new Set(trackedEgressDaemons.values())];
}

/** 关掉本进程新建的全部出口代理守护进程（gateway 关停/测试清理
 *  用；浏览器若还指向它们，之后请求 fail-closed 断网、不会绕过）。
 *  复用别人的守护进程不在登记里，不关。 */
export async function shutdownBrowserEgressProxies(): Promise<void> {
  const tracked = [...trackedEgressDaemons.entries()];
  trackedEgressDaemons.clear();
  await Promise.all(tracked.map(([home, port]) => stopTrackedEgressDaemon(home, port)));
}

/** 关本进程新建的守护进程：记录端口已不是登记端口（被别的守护
 *  进程取代）就不动手，不误关别人的。 */
async function stopTrackedEgressDaemon(home: string, port: number): Promise<void> {
  if (trackedEgressDaemons.get(home) === port) trackedEgressDaemons.delete(home);
  const rec = readBrowserEgressDaemonRecord(home);
  if (rec && rec.port !== port) return;
  await stopBrowserEgressDaemon(home).catch(() => {});
}

/** stopLaunchedBrowser 同步口径下顺带关本进程新建的守护进程
 *  （fire-and-forget；不是本进程新建的留给 cli stop/孤儿回收）。 */
function closeTrackedEgressDaemon(home: string, port: number | undefined): void {
  if (port === undefined) return;
  if (trackedEgressDaemons.get(home) !== port) return;
  void stopTrackedEgressDaemon(home, port);
}

/**
 * ensure 出口代理守护进程并登记归属：新建的记进 tracked（收尾
 * 时只关自己建的）；复用的不记（同端口的旧登记保留——还是自己
 * 建的那个；端口变了说明已被取代，清旧登记不误关）。
 * 起不来/被占/端口不一致一律 CDPError fail-closed，文案分
 * 自启（浏览器未启动）与重连（浏览器正指向该端口）两种口径。
 */
async function ensureEgressDaemon(
  home: string,
  requestedPort: number | undefined,
  deps: Omit<EnsureBrowserEgressDaemonOptions, "port"> | undefined,
): Promise<EnsuredBrowserEgressDaemon> {
  let ensured: EnsuredBrowserEgressDaemon;
  try {
    ensured = await ensureBrowserEgressDaemon(home, { ...deps, port: requestedPort });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (requestedPort !== undefined) {
      throw new CDPError(
        `浏览器出口代理起不来（127.0.0.1:${requestedPort}）：${detail} ` +
        `已启动的浏览器正指向这个端口，代理不在场时请求会失败、不会绕过。` +
        `请先 nyra browser stop 关掉浏览器再重新启动，或释放该端口。`,
      );
    }
    throw new CDPError(
      `浏览器出口代理起不来，浏览器未启动（fail-closed，不无代理启动）：${detail}`,
    );
  }
  if (ensured.created) {
    trackedEgressDaemons.set(home, ensured.port);
  } else if (trackedEgressDaemons.get(home) !== ensured.port) {
    trackedEgressDaemons.delete(home);
  }
  return ensured;
}

// ---- 发现：可执行文件 ----

export interface BrowserDiscoveryDeps {
  /** 默认 process.platform；测试注入 win32/darwin/linux 验三平台路径。 */
  platform?: string;
  /** 默认 existsSync；测试注入假文件系统。 */
  pathExists?: (p: string) => boolean;
  /** 默认跑 which/where；测试注入假 PATH。 */
  which?: (name: string) => string | null;
  /** findBrowserExecutableAsync 专用；没给时回落 which（同步注入）再回落默认 async which。 */
  whichAsync?: (name: string) => Promise<string | null>;
}

const WHICH_NAME_ALLOWLIST = new Set([
  "chrome", "msedge", "google-chrome-stable", "google-chrome",
  "chromium", "chromium-browser", "microsoft-edge-stable", "microsoft-edge",
]);

// ---- 第 73 批：which/where 版本探针同步调用清扫（口径变化登记） ----
//
// findBrowserExecutable 是同步导出契约（测试与潜在同步调用方直接取
// string|null），直接翻 async 会让未 await 的调用方拿到 Promise 当
// 路径静默坏掉；故同步版保留：已有 5 秒超时封顶，本批抽成常量并
// 补显式 maxBuffer 64KiB（which 输出一行路径，旧默认 1MiB 超限
// 抛错回 null，新口径超 64KiB 同样抛错回 null，判定不变）；同步
// 超时仍只杀 which 本体、不杀树（登记未修）。生产 async 链路
// ensureBrowser 改走 findBrowserExecutableAsync：async spawn + 进程
// 组 + 信号登记，超时先 TERM 整组、宽限 1 秒后 KILL 整组（裸
// pid），杀后硬截止断管道；输出单流存储封顶 64KiB、超限截断排空
// 后仍取首行（与同步版超限回 null 的差异只在 which 狂输出的极端
// 情形，首行路径判定更宽容）。注入的同步 which 在 async 版里照常
// 被调用（测试假 PATH 不受影响）。
export const WHICH_TIMEOUT_MS = 5000;
const WHICH_MAX_OUTPUT_BYTES = 64 * 1024;
const WHICH_KILL_GRACE_MS = 1000;

function defaultWhich(name: string, platform: string): string | null {
  // 第 49 批：which/where 的参数只认固定浏览器名，不接受外部传入的名字。
  if (!WHICH_NAME_ALLOWLIST.has(name)) return null;
  const cmd = platform === "win32" ? "where" : "which";
  try {
    const out = execFileSync(cmd, [name], { encoding: "utf-8", timeout: WHICH_TIMEOUT_MS, maxBuffer: WHICH_MAX_OUTPUT_BYTES }).trim();
    const first = out.split(/\r?\n/)[0]?.trim();
    return first ? first : null;
  } catch {
    return null;
  }
}

/** defaultWhich 的 async 版（第 73 批）：语义同同步版，子进程走
 * 进程组杀树 + 信号登记。timeoutMs 注入只许调短，供测试验超时。 */
export function defaultWhichAsync(name: string, platform: string, timeoutMs: number = WHICH_TIMEOUT_MS): Promise<string | null> {
  // 第 49 批：which/where 的参数只认固定浏览器名，不接受外部传入的名字。
  if (!WHICH_NAME_ALLOWLIST.has(name)) return Promise.resolve(null);
  const cmd = platform === "win32" ? "where" : "which";
  const capped = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? Math.min(timeoutMs, WHICH_TIMEOUT_MS)
    : WHICH_TIMEOUT_MS;
  return new Promise((resolvePromise) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(cmd, [name], { windowsHide: true, ...treeSpawnOptions() });
    } catch {
      resolvePromise(null);
      return;
    }
    registerTrackedProcessTree(child, "browser-which");
    const outChunks: Buffer[] = [];
    let outBytes = 0;
    let settled = false;
    let timedOut = false;
    let hardTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (value: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (hardTimer) clearTimeout(hardTimer);
      resolvePromise(value);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      if (typeof child.pid === "number") killProcessTreeEscalating(child.pid, WHICH_KILL_GRACE_MS);
      else killProcessTreeEscalating(child, WHICH_KILL_GRACE_MS);
      hardTimer = setTimeout(() => {
        try { child.stdout?.destroy(); } catch { /* 管道已断 */ }
        try { child.stderr?.destroy(); } catch { /* 管道已断 */ }
        if (typeof child.pid === "number") killProcessTree(child.pid, "SIGKILL");
        finish(null);
      }, WHICH_KILL_GRACE_MS + 1000);
    }, capped);
    child.stdout?.on("data", (chunk: Buffer) => {
      const prev = outBytes;
      outBytes += chunk.length;
      if (prev >= WHICH_MAX_OUTPUT_BYTES) return; // 截断存储，继续排空
      outChunks.push(chunk.subarray(0, WHICH_MAX_OUTPUT_BYTES - prev));
    });
    child.stderr?.on("data", () => { /* which 的 stderr 不保留，排空防堵管道 */ });
    child.stdin?.on("error", () => { /* 子进程先退时 EPIPE 不算失败 */ });
    child.stdin?.end();
    child.on("error", () => finish(null));
    child.on("close", (code) => {
      if (timedOut || code !== 0) { finish(null); return; }
      const first = Buffer.concat(outChunks).toString("utf-8").trim().split(/\r?\n/)[0]?.trim();
      finish(first ? first : null);
    });
  });
}

/** 三平台常规安装路径（Linux 全靠 which）。 */
export function browserExecutableCandidates(kind: BrowserKind, platform: string): string[] {
  if (platform === "win32") {
    const programFiles = process.env["ProgramFiles"] ?? "C:\\Program Files";
    const programFilesX86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
    const localAppData = process.env["LOCALAPPDATA"] ?? join(homedir(), "AppData", "Local");
    if (kind === "chrome") {
      return [
        join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
        join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
        join(localAppData, "Google", "Chrome", "Application", "chrome.exe"),
      ];
    }
    return [
      join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
      join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
      join(localAppData, "Microsoft", "Edge", "Application", "msedge.exe"),
    ];
  }
  if (platform === "darwin") {
    return kind === "chrome"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
      : ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"];
  }
  return [];
}

/** PATH 里找的名字（Windows 上 chrome.exe 一般不在 PATH 里，常规路径优先）。 */
export function browserWhichNames(kind: BrowserKind, platform: string): string[] {
  if (platform === "win32") return kind === "chrome" ? ["chrome"] : ["msedge"];
  if (kind === "chrome") return ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser"];
  return ["microsoft-edge-stable", "microsoft-edge"];
}

/** 先扫常规路径，再扫 PATH；都没找到返回 null（调用方报中文错，不静默编一个）。
 * 同步契约保留（见第 73 批登记）；async 调用方用 findBrowserExecutableAsync。 */
export function findBrowserExecutable(kind: BrowserKind, deps: BrowserDiscoveryDeps = {}): string | null {
  const platform = deps.platform ?? process.platform;
  const pathExists = deps.pathExists ?? existsSync;
  for (const candidate of browserExecutableCandidates(kind, platform)) {
    if (pathExists(candidate)) return candidate;
  }
  const which = deps.which ?? ((name: string) => defaultWhich(name, platform));
  for (const name of browserWhichNames(kind, platform)) {
    const found = which(name);
    if (found) return found;
  }
  return null;
}

/** findBrowserExecutable 的 async 版（第 73 批）：顺序/判定同同步版，
 * PATH 探针走 async which（注入的同步 which 照常调用）。 */
export async function findBrowserExecutableAsync(kind: BrowserKind, deps: BrowserDiscoveryDeps = {}): Promise<string | null> {
  const platform = deps.platform ?? process.platform;
  const pathExists = deps.pathExists ?? existsSync;
  for (const candidate of browserExecutableCandidates(kind, platform)) {
    if (pathExists(candidate)) return candidate;
  }
  const whichAsync: (name: string) => Promise<string | null> = deps.whichAsync
    ?? (deps.which ? async (name: string) => deps.which!(name) : (name: string) => defaultWhichAsync(name, platform));
  for (const name of browserWhichNames(kind, platform)) {
    const found = await whichAsync(name);
    if (found) return found;
  }
  return null;
}

// ---- 端口探测 ----

/** /json/version 探针：返回在跑的浏览器种类，没浏览器返回 null。 */
async function probeBrowser(
  port: number,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<BrowserKind | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`http://127.0.0.1:${port}/json/version`, { signal: controller.signal });
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, unknown>;
    const version = typeof data["Browser"] === "string" ? data["Browser"] : "";
    if (!version) return null;
    return /Edg\//.test(version) ? "edge" : "chrome";
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** 端口是否空闲（TCP 连不上 = 空闲；连上或超时 = 被占，保守处理）。 */
function isPortFree(port: number, timeoutMs = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port, timeout: timeoutMs });
    socket.once("connect", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", (err: NodeJS.ErrnoException) => {
      socket.destroy();
      resolve(err.code === "ECONNREFUSED");
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
  });
}

// ---- 启动 ----

export type SpawnFn = (
  cmd: string,
  args: string[],
  opts: { detached: boolean; stdio: "ignore" },
) => { pid?: number | undefined; unref?: () => void };

function defaultSpawn(
  cmd: string,
  args: string[],
  opts: { detached: boolean; stdio: "ignore" },
): { pid?: number | undefined; unref?: () => void } {
  const child: ChildProcess = spawn(cmd, args, {
    detached: opts.detached,
    stdio: opts.stdio,
    windowsHide: true,
  });
  return child;
}

export interface EnsureBrowserOptions {
  /** 家目录：启动要写 profile 与启动记录；null 时只能连、不能启动。 */
  home?: string | null;
  browser?: BrowserKind;
  /** 指定端口：不填默认 9222；被占时顺延找空闲端口（显式指定又撞上别种浏览器时直接报错）。 */
  port?: number;
  /** 不填时 Linux 无显示器默认 headless（CI/服务器），其余情况可见启动；显式 true/false 优先。 */
  headless?: boolean;
  fetchImpl?: typeof fetch;
  /** 测试注入：假 WebSocket transport（与 fetchImpl / spawnImpl 同 pattern）。 */
  transport?: CDPTransport;
  spawnImpl?: SpawnFn;
  /** 测试注入：出口代理守护进程 ensure 的假 spawn/探针（第 87 批）。 */
  egressDaemonDeps?: Omit<EnsureBrowserEgressDaemonOptions, "port">;
  discoveryDeps?: BrowserDiscoveryDeps;
  portFreeImpl?: (port: number) => Promise<boolean>;
  connectTimeoutMs?: number;
  launchTimeoutMs?: number;
  /** 测试注入：加速等待循环。 */
  sleepMs?: (ms: number) => Promise<void>;
}

export interface EnsuredBrowser {
  browser: CDPBrowser;
  /** 实际连上的浏览器种类（端口上已有的可能与要求的不一样，见下）。 */
  kind: BrowserKind;
  port: number;
  /** true = Nyra 刚启动的；false = 连上已在跑的。 */
  launched: boolean;
  pid?: number | undefined;
  /** 第 84 批：浏览器走的 opt-in 出口代理回环端口；没挂代理时没有。 */
  egressProxyPort?: number | undefined;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 拿到一个能用的浏览器连接：端口上有同种浏览器就直接连；没有就自动启动。
 * home 为 null 时只能连（测试 ctx 没 home 时行为与以前一致：没开就报错）。
 * NYRA_BROWSER_NO_AUTOLAUNCH=1 时同样只连不启动（CI / 不想自动起浏览器的机器上用）。
 */
export async function ensureBrowser(opts: EnsureBrowserOptions = {}): Promise<EnsuredBrowser> {
  const kind = parseBrowserKind(opts.browser);
  // 第 49 批：port 拼进 --remote-debugging-port=<port>，先按整数端口校验，
  // 不让字符串形 port 借 = 值位夹带别的启动参数。
  if (opts.port !== undefined && (!Number.isInteger(opts.port) || opts.port < 1 || opts.port > 65535)) {
    throw new CDPError(`浏览器端口不合规：${String(opts.port)}（应为 1-65535 的整数）`);
  }
  const home = opts.home ?? null;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const connectTimeoutMs = opts.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  const launchTimeoutMs = opts.launchTimeoutMs ?? LAUNCH_WAIT_TIMEOUT_MS;
  const sleep = opts.sleepMs ?? defaultSleep;
  const explicitPort = opts.port !== undefined;
  let port = opts.port ?? DEFAULT_PORT;

  // 1. 指定端口上已有浏览器：同种直接连；别种时显式端口报错、默认端口顺延。
  const running = await probeBrowser(port, fetchImpl, connectTimeoutMs);
  if (running !== null) {
    if (running === kind) {
      // 第 84 批出口代理：记录说这台浏览器挂了代理，就确保代理在
      // 原端口活着（自愈重启/复用旧进程的）；记录没挂而机主已开启
      // opt-in，则 fail-closed 拒绝——已在跑的浏览器改不了启动
      // 参数，静默连上等于绕过机主刚开启的出口策略。
      const prior = home !== null ? readBrowserLaunchRecord(home) : null;
      const priorMatches = prior !== null && prior.browser === kind && prior.port === port;
      const recordedProxyPort = priorMatches ? prior.egress_proxy_port : undefined;
      if (recordedProxyPort !== undefined) {
        // 第 87 批：按记录端口 ensure 守护进程自愈（还活复用、
        // 死了原端口重起、被占 fail-closed）。home 必非 null
        // （recordedProxyPort 只在有记录时才有）。
        await ensureEgressDaemon(home!, recordedProxyPort, opts.egressDaemonDeps);
      } else if (browserEgressProxyEnabled()) {
        throw new CDPError(
          `已开启浏览器出口代理（NYRA_BROWSER_EGRESS_PROXY=1），但端口 ${port} 上已在跑的 ${browserKindName(kind)} ` +
          `启动时没挂代理，改不了它的出口。请先 nyra browser stop（或关掉该浏览器）再重新启动，` +
          `或取消 NYRA_BROWSER_EGRESS_PROXY 后再连。`,
        );
      }
      const browser = await CDPBrowser.connectToBrowser(port, { fetchImpl, connectTimeoutMs, transport: opts.transport });
      if (home !== null) {
        writeBrowserLaunchRecord(home, {
          browser: kind,
          port,
          // 同一台 Nyra 启动的浏览器重连时保留 pid/代理端口/当前标签页，
          // 不把启动记录洗成“用户自己开的”（stop 仍能杀、代理仍能自愈）。
          ...(priorMatches && prior.pid !== undefined ? { pid: prior.pid } : {}),
          ...(priorMatches && prior.target_id !== undefined ? { target_id: prior.target_id } : {}),
          ...(recordedProxyPort !== undefined ? { egress_proxy_port: recordedProxyPort } : {}),
          profile: browserProfileDir(home, kind),
          started_at: priorMatches && prior.started_at ? prior.started_at : new Date().toISOString(),
        });
      }
      return { browser, kind, port, launched: false, egressProxyPort: recordedProxyPort };
    }
    if (explicitPort) {
      throw new CDPError(
        `端口 ${port} 上跑的是 ${browserKindName(running)}，你要的是 ${browserKindName(kind)}（先关掉它，或换个端口再启动）`,
      );
    }
    port += 1;
  }

  // 2. 没 home 时只能连、不能启动：走一次 connectToBrowser，让它报“未检测到”那句中文错。
  // NYRA_BROWSER_NO_AUTOLAUNCH=1 同理：不启动真浏览器（CI 里测试不再依赖真浏览器 +
  // 真网络；也不想自动起浏览器的机器上用），连不上就快速报错。
  if (home === null || process.env["NYRA_BROWSER_NO_AUTOLAUNCH"] === "1") {
    const browser = await CDPBrowser.connectToBrowser(port, { fetchImpl, connectTimeoutMs, transport: opts.transport });
    return { browser, kind, port, launched: false };
  }

  // 3. 找空闲端口（指定端口被别的程序占了就顺延）。
  const portFree = opts.portFreeImpl ?? isPortFree;
  let freePort = -1;
  for (let i = 0; i < MAX_PORT_PROBE; i++) {
    const p = port + i;
    if (await portFree(p)) {
      freePort = p;
      break;
    }
  }
  if (freePort === -1) {
    throw new CDPError(
      `本机 ${port}–${port + MAX_PORT_PROBE - 1} 端口都被占了，浏览器启动不了（先关掉占端口的程序再试）`,
    );
  }
  port = freePort;

  // 4. 找可执行文件。
  const exe = await findBrowserExecutableAsync(kind, opts.discoveryDeps);
  if (!exe) {
    throw new CDPError(
      `本机没找到 ${browserKindName(kind)}（三平台常规路径与 PATH 里都没有）。请先安装 ${browserKindName(kind)} 再用 nyra browser launch。`,
    );
  }

  // 5. 启动（Nyra 自己的 profile，绝不碰用户真实 profile）。
  const profile = browserProfileDir(home, kind);
  mkdirSync(profile, { recursive: true });
  // 无显示器的 Linux 默认 headless：CI/服务器上带界面的 Chrome 起不来，
  // /json 15 秒等不到就报错；显式 headless=false 时尊重调用方。
  // 平台走发现注入（默认 process.platform），测试可注入 linux 验这条。
  const headless = opts.headless ?? ((opts.discoveryDeps?.platform ?? process.platform) === "linux" && !process.env["DISPLAY"]);
  const args = browserLaunchArgs(port, profile, headless);
  // 第 84/87 批：opt-in 出口代理守护进程先 ensure 再启动浏览器
  // （代理起不来就不启动，fail-closed，不无代理裸奔）；默认关时
  // args 与以前逐字一致、不 ensure 不 spawn 守护进程。
  let egressDaemon: EnsuredBrowserEgressDaemon | null = null;
  if (browserEgressProxyEnabled()) {
    egressDaemon = await ensureEgressDaemon(home, undefined, opts.egressDaemonDeps);
    args.push(...browserEgressProxyArgs(egressDaemon.url));
  }
  const spawnImpl = opts.spawnImpl ?? defaultSpawn;
  let child: { pid?: number | undefined; unref?: () => void };
  try {
    child = spawnImpl(exe, args, { detached: true, stdio: "ignore" });
  } catch (err) {
    // 本次新建的守护进程收尾关掉；复用的留着（别的浏览器可能在用）。
    if (egressDaemon?.created) await stopTrackedEgressDaemon(home, egressDaemon.port);
    throw new CDPError(`浏览器启动失败：${err instanceof Error ? err.message : String(err)}`);
  }
  if (child.unref) {
    try {
      child.unref();
    } catch {
      // 忽略。
    }
  }
  const pid = child.pid;

  // 6. 等 /json/version 可访问再连。
  const deadline = Date.now() + launchTimeoutMs;
  let up = false;
  while (Date.now() < deadline) {
    if ((await probeBrowser(port, fetchImpl, 1000)) !== null) {
      up = true;
      break;
    }
    await sleep(250);
  }
  if (!up) {
    if (egressDaemon?.created) await stopTrackedEgressDaemon(home, egressDaemon.port);
    if (pid !== undefined) {
      // 第 68 批：pid 版升级杀整组（浏览器 detached 自成组；此前单发
      // SIGTERM 只杀主进程，renderer/GPU 孙进程成孤儿占 profile 锁）。
      killProcessTreeEscalating(pid, 2000);
    }
    throw new CDPError(
      `浏览器启动超时（${launchTimeoutMs / 1000} 秒内 http://127.0.0.1:${port}/json 没起来）。请检查 ${browserKindName(kind)} 是否能正常启动。`,
    );
  }
  if (pid !== undefined) {
    writeBrowserLaunchRecord(home, {
      browser: kind,
      port,
      pid,
      ...(egressDaemon ? { egress_proxy_port: egressDaemon.port } : {}),
      profile,
      started_at: new Date().toISOString(),
    });
  }
  const browser = await CDPBrowser.connectToBrowser(port, { fetchImpl, connectTimeoutMs, transport: opts.transport });
  return { browser, kind, port, launched: true, pid, egressProxyPort: egressDaemon?.port };
}

/** 进程还活着吗（kill(pid, 0) 探针）。 */
export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * 关掉 Nyra 启动的浏览器：只杀启动记录里的那个 pid。用户自己开的浏览器
 * （记录里没 pid）绝不碰，只清理记录。同步签名与文案不变（第 87 批）：
 * 本进程新建的出口代理守护进程顺带 fire-and-forget 关；别人建的留给
 * cli browser stop 的 awaited stopBrowserEgressDaemon / 孤儿回收。
 */
export function stopLaunchedBrowser(home: string): string {
  const rec = readBrowserLaunchRecord(home);
  if (!rec) return "没有 Nyra 启动的浏览器在跑（没有启动记录）";
  if (rec.pid === undefined) {
    closeTrackedEgressDaemon(home, rec.egress_proxy_port);
    clearBrowserLaunchRecord(home);
    return `端口 ${rec.port} 上的 ${browserKindName(rec.browser)} 不是 Nyra 启动的（是你自己开的），不杀进程；启动记录已清理`;
  }
  if (!isPidAlive(rec.pid)) {
    closeTrackedEgressDaemon(home, rec.egress_proxy_port);
    clearBrowserLaunchRecord(home);
    return `记录里的 ${browserKindName(rec.browser)}（端口 ${rec.port}、pid ${rec.pid}）已经不在了，已清理启动记录`;
  }
  // 第 68 批：先杀后清记录——pid 版升级杀整组（SIGTERM→2 秒宽限→
  // SIGKILL；此前单发 SIGTERM 漏孙进程，且先清记录导致杀失败无从重试）。
  // SIGTERM 真失败（EPERM 等）保留记录，修好权限后可再 stop 重试。
  // 注：宽限定时器 unref，一次性 CLI 进程若在宽限内退出，SIGKILL 那步
  // 不执行——忽略 TERM 的浏览器需长驻进程（gateway）或再次 stop。
  if (!killProcessTreeEscalating(rec.pid, 2000)) {
    return `关 ${browserKindName(rec.browser)} 失败：没有权限杀 pid ${rec.pid}（启动记录已保留，可重试）`;
  }
  closeTrackedEgressDaemon(home, rec.egress_proxy_port);
  clearBrowserLaunchRecord(home);
  return `已关闭 Nyra 启动的 ${browserKindName(rec.browser)}（端口 ${rec.port}、pid ${rec.pid}）`;
}

/**
 * CLI 用：先 ensure（没跑就启动），再切到启动记录里的当前标签页（有的话；
 * 标签页没了就回落到第一个页面目标）。
 */
export async function connectBrowserForCli(
  home: string,
  kind: BrowserKind,
  opts: Omit<EnsureBrowserOptions, "home" | "browser"> = {},
): Promise<EnsuredBrowser> {
  const ensured = await ensureBrowser({ ...opts, home, browser: kind });
  const rec = readBrowserLaunchRecord(home);
  if (rec?.target_id && rec.port === ensured.port) {
    try {
      const switched = await CDPBrowser.connectToTarget(ensured.port, rec.target_id, {
        fetchImpl: opts.fetchImpl ?? fetch,
        connectTimeoutMs: opts.connectTimeoutMs ?? CONNECT_TIMEOUT_MS,
      });
      ensured.browser.close();
      return { ...ensured, browser: switched };
    } catch {
      // 存的标签页没了，回落到第一个页面目标。
    }
  }
  return ensured;
}

export type { CDPOptions };
