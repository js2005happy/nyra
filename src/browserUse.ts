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
import { killProcessTreeEscalating } from "./procTree.ts";

export type BrowserKind = "chrome" | "edge";
/** 启动后等 /json 可访问的最长等待（毫秒）。 */
export const LAUNCH_WAIT_TIMEOUT_MS = 15_000;
/** 端口被占时顺延找空闲端口，最多试几个。 */
export const MAX_PORT_PROBE = 10;

export function browserKindName(kind: BrowserKind): string {
  return kind === "chrome" ? "Chrome" : "Edge";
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

// ---- 发现：可执行文件 ----

export interface BrowserDiscoveryDeps {
  /** 默认 process.platform；测试注入 win32/darwin/linux 验三平台路径。 */
  platform?: string;
  /** 默认 existsSync；测试注入假文件系统。 */
  pathExists?: (p: string) => boolean;
  /** 默认跑 which/where；测试注入假 PATH。 */
  which?: (name: string) => string | null;
}

const WHICH_NAME_ALLOWLIST = new Set([
  "chrome", "msedge", "google-chrome-stable", "google-chrome",
  "chromium", "chromium-browser", "microsoft-edge-stable", "microsoft-edge",
]);

function defaultWhich(name: string, platform: string): string | null {
  // 第 49 批：which/where 的参数只认固定浏览器名，不接受外部传入的名字。
  if (!WHICH_NAME_ALLOWLIST.has(name)) return null;
  const cmd = platform === "win32" ? "where" : "which";
  try {
    const out = execFileSync(cmd, [name], { encoding: "utf-8", timeout: 5000 }).trim();
    const first = out.split(/\r?\n/)[0]?.trim();
    return first ? first : null;
  } catch {
    return null;
  }
}

/** 三平台常规安装路径（Linux 全靠 which）。 */
export function browserExecutableCandidates(kind: BrowserKind, platform: string): string[] {
  if (platform === "win32") {
    const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
    const programFilesX86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
    const localAppData = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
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

/** 先扫常规路径，再扫 PATH；都没找到返回 null（调用方报中文错，不静默编一个）。 */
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
      const browser = await CDPBrowser.connectToBrowser(port, { fetchImpl, connectTimeoutMs, transport: opts.transport });
      if (home !== null) {
        writeBrowserLaunchRecord(home, {
          browser: kind,
          port,
          profile: browserProfileDir(home, kind),
          started_at: new Date().toISOString(),
        });
      }
      return { browser, kind, port, launched: false };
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
  if (home === null || process.env.NYRA_BROWSER_NO_AUTOLAUNCH === "1") {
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
  const exe = findBrowserExecutable(kind, opts.discoveryDeps);
  if (!exe) {
    throw new CDPError(
      `本机没找到 ${browserKindName(kind)}（三平台常规路径与 PATH 里都没有）。请先安装 ${browserKindName(kind)} 再用 nyra browser launch。`,
    );
  }

  // 5. 启动（Nyra 自己的 profile，绝不碰用户真实 profile）。
  const profile = browserProfileDir(home, kind);
  mkdirSync(profile, { recursive: true });
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
  ];
  // 无显示器的 Linux 默认 headless：CI/服务器上带界面的 Chrome 起不来，
  // /json 15 秒等不到就报错；显式 headless=false 时尊重调用方。
  // 平台走发现注入（默认 process.platform），测试可注入 linux 验这条。
  const headless = opts.headless ?? ((opts.discoveryDeps?.platform ?? process.platform) === "linux" && !process.env.DISPLAY);
  if (headless) args.push("--headless=new");
  const spawnImpl = opts.spawnImpl ?? defaultSpawn;
  let child: { pid?: number | undefined; unref?: () => void };
  try {
    child = spawnImpl(exe, args, { detached: true, stdio: "ignore" });
  } catch (err) {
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
      profile,
      started_at: new Date().toISOString(),
    });
  }
  const browser = await CDPBrowser.connectToBrowser(port, { fetchImpl, connectTimeoutMs, transport: opts.transport });
  return { browser, kind, port, launched: true, pid };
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
 * （记录里没 pid）绝不碰，只清理记录。
 */
export function stopLaunchedBrowser(home: string): string {
  const rec = readBrowserLaunchRecord(home);
  if (!rec) return "没有 Nyra 启动的浏览器在跑（没有启动记录）";
  if (rec.pid === undefined) {
    clearBrowserLaunchRecord(home);
    return `端口 ${rec.port} 上的 ${browserKindName(rec.browser)} 不是 Nyra 启动的（是你自己开的），不杀进程；启动记录已清理`;
  }
  if (!isPidAlive(rec.pid)) {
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
