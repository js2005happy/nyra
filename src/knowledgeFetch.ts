// src/knowledgeFetch.ts — 缺口 32：知识库网页抓取（静态 + 最小本地 JS 渲染）。
// 静态抓取走全局 fetch；JS 渲染走本机 headless Chromium（Playwright 缓存
// 或 PATH 上的 chrome），不调任何外部渲染服务、不走云端浏览器。
// 渲染失败、超时、无浏览器可用时一律回落静态抓取并把原因记在笔记上
// （fetchMode=render-fallback + fetchNote），绝不把空内容冒充成已渲染内容。
import { spawn } from "node:child_process";
import { accessSync, existsSync, readdirSync, constants as fsConstants } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { buildChildEnv } from "./childEnv.ts";
import { fetchPublic, isMetadataHostOrIp } from "./net.ts";
import { killProcessTree, registerTrackedProcessTree, treeSpawnOptions } from "./procTree.ts";

/** 静态抓取超时（与旧 addUrl 一致）。 */
export const KB_FETCH_TIMEOUT_MS = 20000;
/** JS 渲染超时（virtual-time-budget 与浏览器等待共用这个值）。 */
export const KB_RENDER_TIMEOUT_MS = 15000;
/** robots.txt 抓取超时（取不到按允许处理，不拦收录）。 */
export const KB_ROBOTS_TIMEOUT_MS = 5000;
/** 单次抓取上限：静态 HTML 与渲染后 DOM 都按这个值截（超了直接报错，
// 不把超大页面吞进内存）。 */
export const KB_MAX_FETCH_BYTES = 5 * 1024 * 1024;

/** 抓取方式：static=静态抓取、rendered=JS 渲染成功、
// render-fallback=渲染失败后回落静态（原因见 fetchNote）。 */
export type FetchMode = "static" | "rendered" | "render-fallback";

export type KnowledgeFetchFn = (url: string, init?: RequestInit) => Promise<Response>;
export type RenderResult = { ok: true; html: string } | { ok: false; reason: string };
export type RenderFn = (url: string, opts: { timeoutMs: number }) => Promise<RenderResult>;

/** 与 src/knowledge.ts 的 BROWSER_UA 同一个值（单点定义在
 * 这里，knowledge.ts 引用它）：抓取时发这个 UA，robots.txt 也按它匹配。 */
export const KNOWLEDGE_BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) " +
  "AppleWebKit/537.36 (KHTML, like Gecko) " +
  "Chrome/120.0 Safari/537.36";

function isExecutable(path: string): boolean {
  try { accessSync(path, fsConstants.X_OK); return true; } catch { return false; }
}

/** 找本机可用的 headless 浏览器（只读文件系统，不启动任何东西）：
 * 1) 环境变量 NYRA_RENDER_CHROME（指向浏览器可执行文件）；
 * 2) Playwright 缓存（~/.cache/ms-playwright，Linux/macOS；Windows 下
 *    %LOCALAPPDATA%/ms-playwright）里的 chromium / headless shell；
 * 3) PATH 上的 chromium / chrome。
 * 找不到返回 null——调用方按“无浏览器可用”回落静态，不报错。 */
export function findRenderChrome(): string | null {
  const override = process.env["NYRA_RENDER_CHROME"];
  if (override && existsSync(override) && isExecutable(override)) return override;
  const cacheBases = [join(homedir(), ".cache", "ms-playwright")];
  if (process.env["LOCALAPPDATA"]) cacheBases.push(join(process.env["LOCALAPPDATA"], "ms-playwright"));
  for (const base of cacheBases) {
    if (!existsSync(base)) continue;
    let entries: string[] = [];
    try { entries = readdirSync(base).sort(); } catch { continue; }
    for (const entry of entries) {
      const dir = join(base, entry);
      const candidates = [
        join(dir, "chrome-linux", "chrome"),
        join(dir, "chrome-linux64", "chrome"),
        join(dir, "chrome-headless-shell-linux64", "chrome-headless-shell"),
        join(dir, "chrome-win", "chrome.exe"),
        join(dir, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
      ];
      for (const c of candidates) {
        if (existsSync(c) && isExecutable(c)) return c;
      }
    }
  }
  const pathDirs = (process.env["PATH"] ?? "").split(process.platform === "win32" ? ";" : ":");
  for (const name of ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "chrome", "headless_shell"]) {
    for (const dir of pathDirs) {
      if (!dir) continue;
      const candidate = join(dir, process.platform === "win32" ? `${name}.exe` : name);
      if (existsSync(candidate) && isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

/** robots.txt 规则匹配（最长前缀胜出；同等长度 Allow 胜出）：
 * 只认 User-agent: * 与 UA 里出现的 token（例如 chrome、mozilla）；
 * Disallow: / 全站禁；空 Disallow 表示不禁。 */
export function robotsAllows(robotsTxt: string, userAgent: string, urlPath: string): boolean {
  const ua = userAgent.toLowerCase();
  interface Group { agents: string[]; allows: string[]; disallows: string[] }
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  for (const rawLine of robotsTxt.split("\n")) {
    const line = rawLine.split("#")[0]!.trim();
    if (!line) continue;
    const [keyRaw, ...valueParts] = line.split(":");
    const key = (keyRaw ?? "").trim().toLowerCase();
    const value = valueParts.join(":").trim();
    if (key === "user-agent") {
      if (!lastWasAgent || !current) { current = { agents: [], allows: [], disallows: [] }; groups.push(current); }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if (key === "allow" && current) {
      if (value) current.allows.push(value);
      lastWasAgent = false;
    } else if (key === "disallow" && current) {
      if (value) current.disallows.push(value);
      lastWasAgent = false;
    } else {
      lastWasAgent = false;
    }
  }
  const path = urlPath || "/";
  let bestLen = -1;
  let bestAllow = true;
  for (const g of groups) {
    const applies = g.agents.some((a) => a === "*" || (a !== "" && ua.includes(a)));
    if (!applies) continue;
    for (const rule of g.disallows) {
      if (path.startsWith(rule) && rule.length > bestLen) { bestLen = rule.length; bestAllow = false; }
    }
    for (const rule of g.allows) {
      if (path.startsWith(rule) && rule.length >= bestLen) { bestLen = rule.length; bestAllow = true; }
    }
  }
  return bestAllow;
}

/** 尊重 robots.txt：取站点的 /robots.txt（5 秒超时），被禁就返回
 * allowed=false；取不到（404/断网/超时）按允许处理，不拦收录。 */
export async function checkRobots(url: string, fetchFn: KnowledgeFetchFn, userAgent: string): Promise<{ allowed: boolean; reason?: string }> {
  let origin = "";
  let path = "/";
  try {
    const parsed = new URL(url);
    origin = parsed.origin;
    path = `${parsed.pathname}${parsed.search}`;
  } catch { return { allowed: true }; }
  let res: Response;
  try {
    res = await fetchFn(`${origin}/robots.txt`, { signal: AbortSignal.timeout(KB_ROBOTS_TIMEOUT_MS) });
  } catch { return { allowed: true }; }
  if (!res.ok) return { allowed: true };
  let txt = "";
  try { txt = await res.text(); } catch { return { allowed: true }; }
  if (!robotsAllows(txt, userAgent, path)) return { allowed: false, reason: `robots.txt 禁止抓取：${url}` };
  return { allowed: true };
}

/** 用本机 headless 浏览器渲染一页，取渲染后的 DOM：
 * --dump-dom + --virtual-time-budget（让页面 JS 跑完）；只在 root 下加
 * --no-sandbox（普通用户保持沙箱）。超时、非零退出、空输出都返回
 * { ok: false, reason }，调用方回落静态。 */
export function renderPageWithChrome(url: string, opts: { chromePath: string; timeoutMs: number }): Promise<RenderResult> {
  // 第 49 批：URL 是 Chromium 命令行最后一个参数——只认 http/https，
  // 选项形字符串（如 --gpu-launcher=… / --renderer-cmd-prefix=…）绝不
  // 当参数传给浏览器；file:// 等本地协议也不渲染。
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return Promise.resolve({ ok: false, reason: `不是合法网址，不渲染：${url}` });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return Promise.resolve({ ok: false, reason: `只渲染 http/https 网页，不渲染：${url}` });
  }
  // 第 50 批：云元数据/链路本地永不渲染。页面内子资源/重定向仍由浏览器
  // 自行发出（挡不住，诚实边界写进 governance），起跳这一道先堵死。
  if (isMetadataHostOrIp(parsed.hostname)) {
    return Promise.resolve({ ok: false, reason: `已拦截云元数据/链路本地地址，不渲染：${url}` });
  }
  return new Promise((resolve) => {
    const args = [
      "--headless", "--disable-gpu", "--disable-dev-shm-usage",
      "--dump-dom", `--virtual-time-budget=${opts.timeoutMs}`, url,
    ];
    if (typeof process.getuid === "function" && process.getuid() === 0) args.unshift("--no-sandbox");
    let child: ReturnType<typeof spawn>;
    try {
      // 第 49 批：浏览器子进程环境走白名单——此前整份 process.env 继承，
      // 模型 Key / 密码箱密码会漏进渲染任意网页的 Chromium 进程。
      // 第 68 批：不用 spawn 的 timeout 选项——Node 超时只杀直接子进程，
      // Chromium 的 renderer/GPU 孙进程成孤儿；改 detached 自成进程组 +
      // 下面手动定时器整组杀。
      child = spawn(opts.chromePath, args, { stdio: ["ignore", "pipe", "ignore"], env: buildChildEnv(), windowsHide: true, ...treeSpawnOptions() });
      registerTrackedProcessTree(child, "knowledge-chrome");
    } catch (e: unknown) {
      resolve({ ok: false, reason: `启动浏览器失败：${e instanceof Error ? e.message : String(e)}` });
      return;
    }
    const decoder = new StringDecoder("utf-8");
    let out = "";
    let tooBig = false;
    let timedOut = false;
    // 手动超时（原 spawn timeout: timeoutMs+5000 的同款宽限）：整组杀，
    // close 回来按 timedOut 报「渲染超时」（与原 signal 口径一致）。
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, opts.timeoutMs + 5000);
    child.stdout?.on("data", (chunk: Buffer) => {
      if (tooBig) return;
      out += decoder.write(chunk);
      if (out.length > KB_MAX_FETCH_BYTES) {
        tooBig = true;
        // 第 49 批：超限立刻杀浏览器，不等它把整页 DOM 吐完/超时才停。
        // 第 68 批：整组杀，renderer 孙进程一并死。
        killProcessTree(child);
      }
    });
    child.on("error", (e: Error) => { clearTimeout(timer); resolve({ ok: false, reason: `启动浏览器失败：${e.message}` }); });
    child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      if (tooBig) { resolve({ ok: false, reason: "渲染结果超过 5MB" }); return; }
      if (timedOut || signal) { resolve({ ok: false, reason: "渲染超时" }); return; }
      if (code !== 0) { resolve({ ok: false, reason: `浏览器退出码 ${code ?? "未知"}` }); return; }
      out += decoder.end();
      if (!out.trim()) { resolve({ ok: false, reason: "浏览器没有输出页面内容" }); return; }
      resolve({ ok: true, html: out });
    });
  });
}

/** 默认渲染函数：找浏览器 → 渲染；找不到浏览器直接返回失败原因。 */
export async function defaultRenderFn(url: string, opts: { timeoutMs: number }): Promise<RenderResult> {
  const chromePath = findRenderChrome();
  if (!chromePath) {
    return { ok: false, reason: "本机没有可用的 headless 浏览器（未找到 Chromium/Chrome；可设 NYRA_RENDER_CHROME 指向浏览器可执行文件）" };
  }
  return renderPageWithChrome(url, { chromePath, timeoutMs: opts.timeoutMs });
}

export interface FetchPageOptions {
  /** 正文抽取（由 knowledge.ts 传入 extractPageText，避免循环导入）。 */
  extract: (html: string) => [string, string];
  fetchFn?: KnowledgeFetchFn;
  userAgent?: string;
  /** 为 true 时先试 JS 渲染；渲染失败回落静态（不抛错，原因记进结果）。 */
  render?: boolean;
  renderFn?: RenderFn;
  renderTimeoutMs?: number;
  maxBytes?: number;
  fetchTimeoutMs?: number;
}

export interface FetchPageResult {
  title: string;
  text: string;
  mode: FetchMode;
  /** 只在 render-fallback 时有：渲染失败的原因。 */
  reason?: string;
}

/** 抓一页回知识库（单页，不爬站）：
 * 1) robots.txt 禁止 → 直接抛错；2) 静态抓取（超时 20 秒、超 5MB 抛错、
 *    非 text/html 抛错）；3) 要求渲染时试本机 headless 浏览器，渲染出的
 *    正文非空才算 rendered；4) 渲染失败或渲染出空正文 → 回落静态正文
 *    （mode=render-fallback，原因记进 reason）；静态也没有正文才抛错。 */
export async function fetchPageForKnowledge(url: string, opts: FetchPageOptions): Promise<FetchPageResult> {
  const maxBytes = opts.maxBytes ?? KB_MAX_FETCH_BYTES;
  // 第 50 批：默认抓取走统一出口（私网/元数据拦截、重定向逐跳复检、
  // 正文流式封顶）；注入 fetchFn 是测试接缝、原样使用。
  const fetchFn: KnowledgeFetchFn = opts.fetchFn ?? ((u, init) =>
    fetchPublic(u, init ?? {}, { timeoutMs: opts.fetchTimeoutMs ?? KB_FETCH_TIMEOUT_MS, maxBytes }));
  const robotsFetch: KnowledgeFetchFn = opts.fetchFn ?? ((u, init) =>
    fetchPublic(u, init ?? {}, { timeoutMs: KB_ROBOTS_TIMEOUT_MS, maxBytes: 256 * 1024 }));
  const userAgent = opts.userAgent ?? KNOWLEDGE_BROWSER_UA;
  const robots = await checkRobots(url, robotsFetch, userAgent);
  if (!robots.allowed) throw new Error(robots.reason ?? `robots.txt 禁止抓取：${url}`);
  let response: Response;
  try {
    response = await fetchFn(url, {
      headers: { "User-Agent": userAgent },
      signal: AbortSignal.timeout(opts.fetchTimeoutMs ?? KB_FETCH_TIMEOUT_MS),
    });
  } catch { throw new Error(`抓取失败：${url}`); }
  const contentType = response.headers.get("Content-Type") ?? "";
  if (contentType && !contentType.toLowerCase().includes("text/html")) throw new Error(`不是网页，无法收录：${url}`);
  const buf = Buffer.from(await response.arrayBuffer());
  if (buf.length > maxBytes) throw new Error(`页面超过 5MB，不收录：${url}`);
  let charset = "utf-8";
  const m = /charset=([A-Za-z0-9_-]+)/i.exec(contentType);
  if (m) charset = m[1]!;
  let staticHtml: string;
  try { staticHtml = new TextDecoder(charset).decode(buf); } catch { staticHtml = buf.toString("utf-8"); }
  const [staticTitle, staticText] = opts.extract(staticHtml);
  if (opts.render) {
    const renderFn = opts.renderFn ?? defaultRenderFn;
    const rendered = await renderFn(url, { timeoutMs: opts.renderTimeoutMs ?? KB_RENDER_TIMEOUT_MS });
    if (rendered.ok) {
      const [renderTitle, renderText] = opts.extract(rendered.html);
      if (renderText.trim()) {
        return { title: renderTitle || staticTitle, text: renderText, mode: "rendered" };
      }
      const reason = "渲染后没有可收录的正文";
      if (staticText.trim()) return { title: staticTitle, text: staticText, mode: "render-fallback", reason };
      throw new Error(`页面没有可收录的正文：${url}`);
    }
    if (staticText.trim()) return { title: staticTitle, text: staticText, mode: "render-fallback", reason: rendered.reason };
    throw new Error(`页面没有可收录的正文：${url}`);
  }
  if (!staticText.trim()) throw new Error(`页面没有可收录的正文：${url}`);
  return { title: staticTitle, text: staticText, mode: "static" };
}
