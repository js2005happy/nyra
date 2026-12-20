// src/cdpBrowser.ts — Chrome DevTools Protocol 客户端原生 Node 移植，
// 对应 nyra/cdp_browser.py + nyra/websocket.py。
//
// 只连本机 Chromium 浏览器（Chrome / Edge，DevTools 的 /json/list 与
// WebSocket 都只走 loopback）。本文件只负责连接与协议，不自动启动浏览器——
// 自动启动在 src/browserUse.ts（ensureBrowser），没开又没让自动启动时就
// 明确报错。只用 Node/Bun 内置：HTTP 探测走全局 fetch，WebSocket 走全局
// WebSocket（Bun / Node 24 内置），不用任何 npm 依赖。
// Python 版是 socket 手写 RFC 6455 客户端；Node 版用全局 WebSocket
// 替代，帧处理/掩码/ping-pong 由运行时负责。
//
// 错误约定（接线时注意）：所有失败都以 CDPError（中文 message）抛出，
// 绝不把 fetch / WebSocket 的原始错误直接漏出去；tools.ts 接线处
// 用 cdpErrorMessage(err) 转成 `错误：<中文>` 字符串返回。
// 审批不在这里做（tools.ts 的 checkApproval 已做）。
//
// 第 87 批：事件泵落地（第 86 批登记的 CDP 鉴权代答接线前置之一），
// 评估结论供协调员登记——
// 前置三件：browserUse 切守护进程（86 批已落入口、接线另批）、
// cdpBrowser 事件泵（本批落地）、token 落盘（须机主拍板，未做）。
// 本批只做泵：单读者循环统一收消息，response 按 id 分发给 pending
// call、event 按 method + sessionId 分发给订阅者（此前 call 的 recv
// 循环把事件与别人的响应直接丢弃，并发 call 还会互相偷消息）；
// Target attach/detach 事件维护 session 登记，detach/断开时清理
// 该 session 的订阅与 pending、整连接断开时全清并通知 onDisconnect。
// 不接线鉴权、不假装鉴权：本文件不发 Fetch 域的 enable、不持有
// 也不代答任何 token；光订阅 Fetch.authRequired 不会产生事件
// （没 enable 就没事件），别误以为订阅了就等于已鉴权。普通请求
// 不被泵暂停：handler 异步执行、不阻塞分发，慢/抛错只计数不拖死
// 泵；但调用方若自己 enable Fetch 域，86 批结论①仍成立——
// patterns 为空被 Chromium 拒绝、省略或 * 会暂停每一个请求，
// 逐个 continue 的责任与全站卡住风险都在调用方，本批不替它兜。
// 残余（泵解决不了、登记不变）：浏览器内部请求不挂 target、
// worker 须逐 target attach（86 批②覆盖不全）；detached 浏览器
// 与 token 跨进程归属（86 批③，仍待 browserUse 切守护进程接线
// + token 落盘拍板）；CDP 口本身无鉴权、收益窄（86 批④）；
// 新 target 在 attach+enable 前抢跑请求的竞态仍在，泵只保证
// 订阅之后事件不丢在 call 的 recv 循环里，订阅前已分发的事件
// 不回放（无缓冲，waitForEvent 同理；泵首次启动前积压在
// transport 队列里的消息会在启动后补分发）。结论：鉴权接线仍不做，
// 三前置齐 + 机主拍板 token 落盘后另批再评估。
//
// 第 129 批：浏览器闭环补齐（此前下载/上传/弹窗/iframe/trace 全缺，
// 工具面仍 66 不新增工具，core 方法先行）：弹窗自动处置
// （Page.javascriptDialogOpening→handleJavaScriptDialog，策略显式
// 给、默认不装不假装处理）、下载捕获（Browser.setDownloadBehavior
// + downloadWillBegin/Progress，完成后落盘校验大小/sha256，
// 文件名只取 basename 防穿越）、文件上传（DOM.setFileInputFiles，
// 本地文件先校验存在且为普通文件）、iframe 定位（Page.getFrameTree
// 展平 + createIsolatedWorld 在指定 frame 求值）、操作 trace
// （call/事件环形记录，只记 method/参数键名/成败/耗时，不记参数
// 值防密钥入册；verifyBrowserTrace 校验序号连续与形状）。
// 残余：真浏览器 smoke 未跑（假 CDP 守卫）、SPA 状态/登录态管理
// 未做、trace 只校验不自动回放执行（回放须机主确认副作用）。

import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";

export const DEFAULT_PORT = 9222;
export const CONNECT_TIMEOUT_MS = 10_000;
export const CALL_TIMEOUT_MS = 30_000;
export const LOAD_WAIT_TIMEOUT_MS = 10_000;
/** 事件泵单次 recv 切片（毫秒）：到期只是空闲，泵续收不算断开。 */
export const PUMP_RECV_SLICE_MS = 30_000;
/** 并发 pending call 上限（防调用方泄漏把泵撑爆）。 */
export const MAX_PENDING_CALLS = 256;
/** 事件订阅总数上限（防订阅泄漏）。 */
export const MAX_EVENT_SUBSCRIBERS = 256;
/** trace 环形记录上限（超出丢最旧，seq 不回绕）。 */
export const MAX_TRACE_ENTRIES = 500;
/** 单次上传文件数上限。 */
export const MAX_UPLOAD_FILES = 20;

/** 一条 trace 记录：只记方法/参数键名/成败/耗时，绝不记参数值。 */
export interface BrowserTraceEntry {
  seq: number;
  at: number;
  kind: "call" | "event";
  method: string;
  paramKeys: string[];
  ok: boolean;
  durationMs: number;
}

/** 校验 trace 形状与序号连续（环形截断后首 seq 可 >1，但须连续）。 */
export function verifyBrowserTrace(entries: readonly BrowserTraceEntry[]): {
  ok: boolean;
  problems: string[];
} {
  const problems: string[] = [];
  let prev = 0;
  for (const [i, e] of entries.entries()) {
    if (!Number.isInteger(e.seq) || e.seq < 1) problems.push(`第 ${i + 1} 条 seq 非法`);
    else if (prev !== 0 && e.seq !== prev + 1) problems.push(`seq ${prev}→${e.seq} 不连续`);
    prev = e.seq;
    if (e.kind !== "call" && e.kind !== "event") problems.push(`seq ${e.seq} kind 非法`);
    if (!/^[A-Za-z]+\.[A-Za-z]+$/.test(e.method)) problems.push(`seq ${e.seq} method 形状非法`);
    if (!Array.isArray(e.paramKeys) || e.paramKeys.some((k) => typeof k !== "string")) {
      problems.push(`seq ${e.seq} paramKeys 非法`);
    }
    if (typeof e.ok !== "boolean" || !(e.durationMs >= 0)) problems.push(`seq ${e.seq} ok/durationMs 非法`);
  }
  return { ok: problems.length === 0, problems };
}

/** 一次下载的记录（completed 时带落盘校验结果）。 */
export interface BrowserDownload {
  guid: string;
  url: string;
  suggestedFilename: string;
  state: "inProgress" | "completed" | "canceled";
  receivedBytes: number;
  totalBytes: number;
  filePath?: string | undefined;
  sizeBytes?: number | undefined;
  sha256?: string | undefined;
}

/** 页面 frame（getFrameTree 展平）。 */
export interface BrowserFrame {
  id: string;
  parentId?: string | undefined;
  url: string;
  name: string;
}

const PNG_MAGIC = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

export class CDPError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CDPError";
  }
}

/** 把任意失败转成一句中文（接线处：`错误：${cdpErrorMessage(err)}`）。 */
export function cdpErrorMessage(err: unknown): string {
  if (err instanceof CDPError) return err.message;
  if (err instanceof Error) return err.message || "浏览器操作失败";
  return String(err);
}

// ---- 传输层抽象：测试注入假 transport；生产用全局 WebSocket ----

export interface CDPTransport {
  sendText(text: string): void | Promise<void>;
  recvText(timeoutMs?: number): Promise<string>;
  close(): void | Promise<void>;
}

export type WebSocketFactory = (url: string) => WebSocket;

export interface CDPOptions {
  /** 单次调用超时（毫秒），默认 30_000。 */
  timeoutMs?: number;
  /** 连接超时（毫秒），默认 10_000。 */
  connectTimeoutMs?: number;
  /** 注入的 transport（测试用）；给了它就不再建 WebSocket。 */
  transport?: CDPTransport | undefined;
  /** 注入的 WebSocket 构造器（测试用）；默认用全局 WebSocket。 */
  createWebSocket?: WebSocketFactory;
  /** 注入的 fetch（测试用）；默认用全局 fetch。 */
  fetchImpl?: typeof fetch;
}

/**
 * 全局 WebSocket 的 CDPTransport 适配：事件式 WebSocket 转成
 * Python WebSocketClient 那样的 send_text / recv_text 阻塞式接口。
 * 收到 ping 时运行时自动回 pong；这里只收文本消息进队列。
 */
export class GlobalWebSocketTransport implements CDPTransport {
  private readonly ws: WebSocket;
  private readonly queue: string[] = [];
  private readonly waiters: Array<{
    resolve: (value: string) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];
  private closed = false;

  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (event: MessageEvent) => {
      void this.onMessage(event.data);
    });
    ws.addEventListener("close", () => {
      this.closed = true;
      this.flushWaiters(new Error("连接已关闭"));
    });
    ws.addEventListener("error", () => {
      // close 事件随后会到；这里不单独 reject，等 close 处理。
    });
  }

  /** 等 WebSocket open；超时或失败时 reject（调用方包成 CDPError）。 */
  static connect(
    url: string,
    timeoutMs: number,
    createWebSocket: WebSocketFactory,
  ): Promise<GlobalWebSocketTransport> {
    return new Promise((resolve, reject) => {
      let ws: WebSocket;
      try {
        ws = createWebSocket(url);
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // 忽略。
        }
        reject(new Error("连接浏览器超时"));
      }, timeoutMs);
      const cleanup = () => clearTimeout(timer);
      ws.addEventListener("open", () => {
        cleanup();
        resolve(new GlobalWebSocketTransport(ws));
      }, { once: true });
      ws.addEventListener("error", () => {
        cleanup();
        reject(new Error("连接浏览器失败"));
      }, { once: true });
    });
  }

  private async onMessage(data: unknown): Promise<void> {
    let text: string;
    if (typeof data === "string") {
      text = data;
    } else if (data instanceof ArrayBuffer) {
      text = new TextDecoder("utf-8").decode(data);
    } else if (typeof Blob !== "undefined" && data instanceof Blob) {
      text = await data.text();
    } else if (data instanceof Uint8Array) {
      text = new TextDecoder("utf-8").decode(data);
    } else {
      return;
    }
    const waiter = this.waiters.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve(text);
    } else {
      this.queue.push(text);
    }
  }

  private flushWaiters(err: Error): void {
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      if (!waiter) break;
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
  }

  sendText(text: string): void {
    if (this.closed || this.ws.readyState === WebSocket.CLOSED) {
      throw new Error("连接已关闭");
    }
    if (this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("WebSocket 未连接");
    }
    this.ws.send(text);
  }

  recvText(timeoutMs?: number): Promise<string> {
    const queued = this.queue.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    if (this.closed) return Promise.reject(new Error("连接已关闭"));
    return new Promise((resolve, reject) => {
      const ms = timeoutMs ?? CALL_TIMEOUT_MS;
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.resolve === resolve);
        if (idx !== -1) this.waiters.splice(idx, 1);
        reject(new Error("等待消息超时"));
      }, ms);
      this.waiters.push({ resolve, reject, timer });
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.flushWaiters(new Error("连接已关闭"));
    try {
      this.ws.close();
    } catch {
      // 忽略。
    }
  }
}

function isLoopbackWsUrl(wsUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(wsUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") return false;
  return LOOPBACK_HOSTS.has((parsed.hostname || "").toLowerCase());
}

function isStrictBase64(text: string): boolean {
  return (
    text.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(text)
  );
}

/** 一个 DevTools 目标（标签页）：/json/list 里 type === "page" 的那类。 */
export interface CDPTarget {
  id: string;
  title: string;
  url: string;
  type: string;
  webSocketDebuggerUrl?: string | undefined;
}

async function fetchJsonList(
  port: number,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(
      `http://127.0.0.1:${port}/json/list`,
      { signal: controller.signal },
    );
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

/** 一条 CDP 事件（无 id 的消息）：method + params，session 事件带 sessionId。 */
export interface CDPEvent {
  method: string;
  params: Record<string, unknown>;
  sessionId?: string | undefined;
}

/**
 * 事件 handler：异步执行、不阻塞泵分发（普通请求不被暂停）；
 * 抛错/拒绝只计入 pumpStats().handlerErrors，不拖死泵。
 * handler 里可以再 call（pending 按 id 分发，不会偷消息）。
 */
export type CDPEventHandler = (event: CDPEvent) => void | Promise<void>;

/** Target.attachedToTarget 登记的一个 session（flatten 模式）。 */
export interface CDPSessionInfo {
  sessionId: string;
  targetId?: string | undefined;
  type?: string | undefined;
}

/** 事件泵计数（观测用；dropped 含无订阅事件与未知/迟到 response）。 */
export interface CDPPumpStats {
  dispatchedEvents: number;
  droppedMessages: number;
  handlerErrors: number;
  pendingCalls: number;
  subscribers: number;
  sessions: number;
}

interface PendingCall {
  method: string;
  sessionId?: string | undefined;
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface EventSubscriber {
  method: string; // "*" 表示全部事件
  sessionId?: string | undefined; // 给了就只收该 session 的事件
  handler: CDPEventHandler;
}

export class CDPBrowser {
  readonly wsUrl: string | null;
  private ws: CDPTransport | null;
  private readonly timeoutMs: number;
  private readonly connectTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private nextId = 1;
  private closed = false;
  // 事件泵状态：泵是唯一读者，call/订阅都不再自己 recv。
  private dead = false; // transport 断开（区别于本地 close）
  private pumpRunning = false;
  private readonly pending = new Map<number, PendingCall>();
  private readonly subscribers = new Set<EventSubscriber>();
  private readonly sessions = new Map<string, CDPSessionInfo>();
  private readonly disconnectHandlers = new Set<(reason: string) => void>();
  private disconnectReason: string | null = null;
  private dispatchedEvents = 0;
  private droppedMessages = 0;
  private handlerErrors = 0;
  // 第 129 批：trace 环形记录与下载登记。
  private traceSeq = 0;
  private readonly trace: BrowserTraceEntry[] = [];
  private readonly downloads = new Map<string, BrowserDownload>();
  private downloadDir: string | null = null;

  private recordTrace(kind: "call" | "event", method: string, paramKeys: string[], ok: boolean, startedAt: number): void {
    this.traceSeq += 1;
    this.trace.push({
      seq: this.traceSeq, at: startedAt, kind, method,
      paramKeys: [...paramKeys].sort(), ok,
      durationMs: Math.max(0, Date.now() - startedAt),
    });
    if (this.trace.length > MAX_TRACE_ENTRIES) {
      this.trace.splice(0, this.trace.length - MAX_TRACE_ENTRIES);
    }
  }

  /** trace 快照（副本；只含方法/键名/成败，无参数值）。 */
  traceEntries(): BrowserTraceEntry[] {
    return this.trace.map((e) => ({ ...e, paramKeys: [...e.paramKeys] }));
  }

  constructor(
    wsUrl: string | null = null,
    options: CDPOptions = {},
  ) {
    this.wsUrl = wsUrl;
    this.ws = options.transport ?? null;
    this.timeoutMs = options.timeoutMs ?? CALL_TIMEOUT_MS;
    this.connectTimeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  // ---- 连接 ----

  static async connect(
    wsUrl: string,
    options: CDPOptions = {},
  ): Promise<CDPBrowser> {
    if (!isLoopbackWsUrl(wsUrl)) {
      throw new CDPError("只允许连接本机浏览器（ws://127.0.0.1/...）");
    }
    const timeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
    if (options.transport) {
      return new CDPBrowser(wsUrl, options);
    }
    const createWs =
      options.createWebSocket ?? ((url: string) => new WebSocket(url));
    let transport: GlobalWebSocketTransport;
    try {
      transport = await GlobalWebSocketTransport.connect(
        wsUrl,
        timeoutMs,
        createWs,
      );
    } catch (err) {
      throw new CDPError(
        `连接浏览器失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return new CDPBrowser(wsUrl, { ...options, transport });
  }

  /** 列出指定端口上全部页面目标（标签页）。端口上没浏览器时报未检测到。 */
  static async listTargets(
    port: number,
    fetchImpl: typeof fetch = fetch,
    timeoutMs: number = CONNECT_TIMEOUT_MS,
  ): Promise<CDPTarget[]> {
    let targets: unknown;
    try {
      targets = await fetchJsonList(port, fetchImpl, timeoutMs);
    } catch {
      // fetch 失败（含超时 abort）一律按“没检测到浏览器”报，与 Python
      // 的 URLError 分支同口径。注：Node/Bun 的全局 fetch 默认不走
      // HTTP(S)_PROXY，所以 loopback 不会被代理转走（Python 须显式
      // bypass，见 nyra/net.py；这里不需要）。
      throw new CDPError(
        `未检测到本机浏览器（http://127.0.0.1:${port}/json 无法访问）。`
        + `请先用 nyra browser launch 启动，或用 Chrome/Edge 以 --remote-debugging-port=${port} 启动。`,
      );
    }
    if (!Array.isArray(targets)) {
      throw new CDPError("浏览器目标列表格式异常");
    }
    const out: CDPTarget[] = [];
    for (const target of targets) {
      if (typeof target !== "object" || target === null) continue;
      const t = target as Record<string, unknown>;
      if (t["type"] !== "page" || typeof t["id"] !== "string") continue;
      out.push({
        id: t["id"],
        title: typeof t["title"] === "string" ? t["title"] : "",
        url: typeof t["url"] === "string" ? t["url"] : "",
        type: "page",
        webSocketDebuggerUrl:
          typeof t["webSocketDebuggerUrl"] === "string" ? t["webSocketDebuggerUrl"] : undefined,
      });
    }
    return out;
  }

  /**
   * 连指定端口上的浏览器（Chrome / Edge 同一套 CDP，不分浏览器种类）。
   * 取第一个带调试地址的页面目标；没有页面目标时报错。
   */
  static async connectToBrowser(
    port: number = DEFAULT_PORT,
    options: CDPOptions = {},
  ): Promise<CDPBrowser> {
    const targets = await CDPBrowser.listTargets(
      port,
      options.fetchImpl ?? fetch,
      options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS,
    );
    for (const target of targets) {
      if (target.webSocketDebuggerUrl) {
        return CDPBrowser.connect(target.webSocketDebuggerUrl, options);
      }
    }
    throw new CDPError("浏览器正在运行，但没有可用的页面目标（请先打开一个标签页）");
  }

  /** 连指定端口上指定 id 的标签页（browser_tabs switch 用）。 */
  static async connectToTarget(
    port: number,
    targetId: string,
    options: CDPOptions = {},
  ): Promise<CDPBrowser> {
    const targets = await CDPBrowser.listTargets(
      port,
      options.fetchImpl ?? fetch,
      options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS,
    );
    const target = targets.find((t) => t.id === targetId);
    if (!target) {
      throw new CDPError(`找不到标签页：${targetId}（先用 browser_tabs list 列出标签页再切）`);
    }
    if (!target.webSocketDebuggerUrl) {
      throw new CDPError(`标签页 ${targetId} 没有可连接的调试地址`);
    }
    return CDPBrowser.connect(target.webSocketDebuggerUrl, options);
  }

  /** 在指定端口的浏览器里新开一个标签页并打开网址（PUT /json/new）。 */
  static async newTarget(
    port: number,
    url: string,
    fetchImpl: typeof fetch = fetch,
    timeoutMs: number = CONNECT_TIMEOUT_MS,
  ): Promise<CDPTarget> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let created: unknown;
    try {
      const response = await fetchImpl(
        `http://127.0.0.1:${port}/json/new?${new URLSearchParams({ url }).toString()}`,
        { method: "PUT", signal: controller.signal },
      );
      created = await response.json();
    } catch {
      throw new CDPError(
        `新建标签页失败：本机浏览器没响应（http://127.0.0.1:${port}/json/new 无法访问）`,
      );
    } finally {
      clearTimeout(timer);
    }
    if (
      typeof created !== "object" ||
      created === null ||
      typeof (created as Record<string, unknown>)["id"] !== "string"
    ) {
      throw new CDPError("新建标签页失败：浏览器返回的不是标签页");
    }
    const r = created as Record<string, unknown>;
    return {
      id: r["id"] as string,
      title: typeof r["title"] === "string" ? r["title"] : "",
      url: typeof r["url"] === "string" ? r["url"] : url,
      type: "page",
      webSocketDebuggerUrl:
        typeof r["webSocketDebuggerUrl"] === "string" ? r["webSocketDebuggerUrl"] : undefined,
    };
  }

  /** 关掉指定端口浏览器里指定 id 的标签页（GET /json/close/<id>）。 */
  static async closeTarget(
    port: number,
    targetId: string,
    fetchImpl: typeof fetch = fetch,
    timeoutMs: number = CONNECT_TIMEOUT_MS,
  ): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      await fetchImpl(
        `http://127.0.0.1:${port}/json/close/${encodeURIComponent(targetId)}`,
        { signal: controller.signal },
      );
    } catch {
      throw new CDPError(
        `关闭标签页失败：本机浏览器没响应（http://127.0.0.1:${port}/json/close 无法访问）`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  // ---- 低层调用 ----

  /**
   * 发一条 CDP 命令并等 response（泵按 id 分发，可并发）。
   * sessionId 给了就发到该 session（flatten 模式，见 attachToTarget）；
   * id 全连接唯一，session 内外不撞。超时/错误文案与泵前一致。
   */
  async call(
    method: string,
    params: Record<string, unknown> | null = null,
    timeoutMs?: number,
    sessionId?: string,
  ): Promise<Record<string, unknown>> {
    if (this.ws === null || this.closed || this.dead) {
      throw new CDPError("浏览器连接已关闭");
    }
    if (this.pending.size >= MAX_PENDING_CALLS) {
      throw new CDPError(`浏览器并发命令过多（上限 ${MAX_PENDING_CALLS}）`);
    }
    const ws = this.ws;
    const msgId = this.nextId;
    this.nextId += 1;
    const payload: Record<string, unknown> = {
      id: msgId,
      method,
      params: params ?? {},
    };
    if (sessionId !== undefined) payload["sessionId"] = sessionId;
    const result = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(msgId);
        reject(new CDPError(`浏览器未响应（${method} 超时）`));
      }, timeoutMs ?? this.timeoutMs);
      this.pending.set(msgId, { method, sessionId, resolve, reject, timer });
    });
    this.ensurePump();
    const startedAt = Date.now();
    const paramKeys = Object.keys(params ?? {});
    void result.then(
      () => this.recordTrace("call", method, paramKeys, true, startedAt),
      () => this.recordTrace("call", method, paramKeys, false, startedAt),
    );
    try {
      await ws.sendText(JSON.stringify(payload));
    } catch (err) {
      const entry = this.pending.get(msgId);
      if (entry) {
        this.pending.delete(msgId);
        clearTimeout(entry.timer);
        entry.reject(new CDPError(
          `发送 CDP 命令失败：${err instanceof Error ? err.message : String(err)}`,
        ));
      }
    }
    return result;
  }

  /** call 的 session 形态（逐 target enable/代答类接线用这个）。 */
  async callOnSession(
    sessionId: string,
    method: string,
    params: Record<string, unknown> | null = null,
    timeoutMs?: number,
  ): Promise<Record<string, unknown>> {
    return this.call(method, params, timeoutMs, sessionId);
  }

  // ---- 事件泵：订阅 / 分发 / 清理 ----

  /**
   * 订阅事件（method 为 "*" 收全部）。给了 sessionId 只收该 session
   * 的事件；不给收全部（含各 session 的）。返回退订函数（幂等）。
   * 注意：订阅本身不 enable 任何域——没 enable 就没事件（见文件头
   * 鉴权评估），本文件不替调用方发 enable、不暂停普通请求。
   */
  onEvent(
    method: string,
    handler: CDPEventHandler,
    options: { sessionId?: string | undefined } = {},
  ): () => void {
    if (this.ws === null || this.closed || this.dead) {
      throw new CDPError("浏览器连接已关闭");
    }
    if (this.subscribers.size >= MAX_EVENT_SUBSCRIBERS) {
      throw new CDPError(`浏览器事件订阅过多（上限 ${MAX_EVENT_SUBSCRIBERS}）`);
    }
    const sub: EventSubscriber = {
      method,
      sessionId: options.sessionId,
      handler,
    };
    this.subscribers.add(sub);
    this.ensurePump();
    return () => {
      this.subscribers.delete(sub);
    };
  }

  /**
   * 等一条事件（超时/连接已关返回 null，不抛）。只等订阅之后到的
   * 事件，已分发的历史事件不回放。
   */
  waitForEvent(
    method: string,
    timeoutMs: number = LOAD_WAIT_TIMEOUT_MS,
    sessionId?: string,
  ): Promise<CDPEvent | null> {
    if (this.ws === null || this.closed || this.dead) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      let settled = false;
      const finish = (event: CDPEvent | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        off();
        resolve(event);
      };
      const timer = setTimeout(() => finish(null), timeoutMs);
      const off = this.onEvent(method, (event) => finish(event), { sessionId });
    });
  }

  /**
   * 断开通知（本地 close 或 transport 断开，只通知一次）。
   * 已断开时异步立即通知。未来鉴权接线靠它在 CDP 断开时停代答，
   * 本批只提供通知、不接线。
   */
  onDisconnect(handler: (reason: string) => void): () => void {
    if (this.disconnectReason !== null) {
      const reason = this.disconnectReason;
      queueMicrotask(() => {
        try {
          handler(reason);
        } catch {
          // 通知 handler 抛错不外漏。
        }
      });
      return () => {};
    }
    this.disconnectHandlers.add(handler);
    return () => {
      this.disconnectHandlers.delete(handler);
    };
  }

  /** 当前登记的 session（Target.attachedToTarget 维护，detach 即删）。 */
  knownSessions(): CDPSessionInfo[] {
    return [...this.sessions.values()];
  }

  pumpStats(): CDPPumpStats {
    return {
      dispatchedEvents: this.dispatchedEvents,
      droppedMessages: this.droppedMessages,
      handlerErrors: this.handlerErrors,
      pendingCalls: this.pending.size,
      subscribers: this.subscribers.size,
      sessions: this.sessions.size,
    };
  }

  /**
   * attach 一个 target（flatten 模式，返回 sessionId）。
   * 只 attach、不 enable 任何域：逐 session 的 Page/Network/Fetch
   * enable 是调用方的事（含 Fetch 暂停每个请求的代价，见文件头）。
   * session 登记由 Target.attachedToTarget 事件维护；若调用方没开
   * Target.setAutoAttach/setDiscoverTargets，该事件可能不来，
   * knownSessions 就不含它，但 callOnSession 照样可用。
   */
  async attachToTarget(targetId: string): Promise<string> {
    const result = await this.call("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const sessionId = result["sessionId"];
    if (typeof sessionId !== "string" || !sessionId) {
      throw new CDPError(`attach 标签页失败：${targetId}（浏览器未返回 sessionId）`);
    }
    if (!this.sessions.has(sessionId)) {
      this.sessions.set(sessionId, { sessionId, targetId });
    }
    return sessionId;
  }

  /** detach 一个 session 并清理本地登记/订阅/pending（幂等清理）。 */
  async detachFromTarget(sessionId: string): Promise<void> {
    try {
      await this.call("Target.detachFromTarget", { sessionId });
    } finally {
      this.cleanupSession(sessionId, "浏览器会话已断开");
    }
  }

  private ensurePump(): void {
    if (this.pumpRunning || this.ws === null || this.closed || this.dead) {
      return;
    }
    this.pumpRunning = true;
    void this.pumpLoop().finally(() => {
      this.pumpRunning = false;
    });
  }

  private async pumpLoop(): Promise<void> {
    const ws = this.ws;
    if (ws === null) return;
    let sinceYield = 0;
    while (!this.closed && !this.dead) {
      const startedAt = Date.now();
      let raw: string;
      try {
        raw = await ws.recvText(PUMP_RECV_SLICE_MS);
      } catch (err) {
        if (this.closed || this.dead) return;
        const message = err instanceof Error ? err.message : String(err);
        if (message === "连接已关闭") {
          this.transportDisconnected(message);
          return;
        }
        if (Date.now() - startedAt >= PUMP_RECV_SLICE_MS / 2) {
          continue; // 空闲切片到期，续收（连接没断）。
        }
        // 瞬时 recv 失败（注入 transport 居多；真 transport 只在
        // 切片到期或关闭时 reject）：pending 按泵前口径报错，泵停
        // 下等下一次 call/订阅唤醒，订阅保留不假装断开。
        this.rejectAllPending(
          new CDPError(`等待浏览器响应失败：${message}`),
        );
        return;
      }
      const kind = this.dispatch(raw);
      sinceYield += 1;
      // response 分发后让出一拍：等 response 的调用方先续跑（登记
      // 下一条 call / 订阅 load 事件），泵再收下一条；事件洪流每
      // 32 条也让出一拍，免得微任务饿死 call 超时定时器。
      if (kind === "response" || sinceYield >= 32) {
        sinceYield = 0;
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }
  }

  /** 分发一条原始消息；返回种类供泵决定是否让出一拍。 */
  private dispatch(raw: string): "response" | "event" | "other" {
    let message: unknown;
    try {
      message = JSON.parse(raw);
    } catch {
      this.droppedMessages += 1;
      return "other"; // 不是 JSON，跳过。
    }
    if (typeof message !== "object" || message === null) {
      this.droppedMessages += 1;
      return "other";
    }
    const msg = message as Record<string, unknown>;
    if (typeof msg["id"] === "number") {
      const entry = this.pending.get(msg["id"]);
      if (!entry) {
        this.droppedMessages += 1; // 未知/已超时的迟到 response。
        return "response";
      }
      this.pending.delete(msg["id"]);
      clearTimeout(entry.timer);
      if ("error" in msg) {
        const error = msg["error"];
        const detail =
          typeof error === "object" && error !== null
            ? ((error as Record<string, unknown>)["message"] ?? error)
            : error;
        entry.reject(new CDPError(`CDP 错误 ${entry.method}：${String(detail)}`));
      } else {
        const result = msg["result"];
        entry.resolve(
          typeof result === "object" && result !== null
            ? (result as Record<string, unknown>)
            : {},
        );
      }
      return "response";
    }
    if (typeof msg["method"] === "string") {
      const params = msg["params"];
      const event: CDPEvent = {
        method: msg["method"],
        params:
          typeof params === "object" && params !== null
            ? (params as Record<string, unknown>)
            : {},
        sessionId:
          typeof msg["sessionId"] === "string"
            ? msg["sessionId"]
            : // Target attach/detach 是浏览器级事件、顶层无 sessionId，
              // 用 params.sessionId 路由，session 订阅才收得到告别事件。
              (msg["method"] === "Target.attachedToTarget" ||
                  msg["method"] === "Target.detachedFromTarget") &&
                typeof params === "object" && params !== null &&
                typeof (params as Record<string, unknown>)["sessionId"] === "string"
              ? ((params as Record<string, unknown>)["sessionId"] as string)
              : undefined,
      };
      // attach 先登记再分发（handler 里能查到新 session）；
      // detach/destroy 先分发再清理（handler 还能收到告别事件）。
      if (event.method === "Target.attachedToTarget") {
        this.registerSession(event);
      }
      this.recordTrace("event", event.method, Object.keys(event.params), true, Date.now());
      this.dispatchedEvents += 1;
      let matched = 0;
      for (const sub of [...this.subscribers]) {
        if (sub.method !== "*" && sub.method !== event.method) continue;
        if (sub.sessionId !== undefined && sub.sessionId !== event.sessionId) {
          continue;
        }
        matched += 1;
        try {
          const r = sub.handler(event);
          if (r instanceof Promise) {
            r.catch(() => {
              this.handlerErrors += 1;
            });
          }
        } catch {
          this.handlerErrors += 1;
        }
      }
      if (matched === 0) this.droppedMessages += 1;
      if (event.method === "Target.detachedFromTarget") {
        const sessionId = event.params["sessionId"];
        if (typeof sessionId === "string") {
          this.cleanupSession(sessionId, "浏览器会话已断开");
        }
      } else if (event.method === "Target.targetDestroyed") {
        const targetId = event.params["targetId"];
        if (typeof targetId === "string") {
          for (const info of [...this.sessions.values()]) {
            if (info.targetId === targetId) {
              this.cleanupSession(info.sessionId, "浏览器会话已断开");
            }
          }
        }
      }
      return "event";
    }
    this.droppedMessages += 1;
    return "other";
  }

  private registerSession(event: CDPEvent): void {
    const sessionId = event.params["sessionId"];
    if (typeof sessionId !== "string" || !sessionId) return;
    const targetInfo = event.params["targetInfo"];
    const info: CDPSessionInfo = { sessionId };
    if (typeof targetInfo === "object" && targetInfo !== null) {
      const t = targetInfo as Record<string, unknown>;
      if (typeof t["targetId"] === "string") info.targetId = t["targetId"];
      if (typeof t["type"] === "string") info.type = t["type"];
    }
    this.sessions.set(sessionId, info);
  }

  /** 清一个 session：删登记、退其订阅、拒其 pending（全局订阅保留）。 */
  private cleanupSession(sessionId: string, reason: string): void {
    this.sessions.delete(sessionId);
    for (const sub of [...this.subscribers]) {
      if (sub.sessionId === sessionId) this.subscribers.delete(sub);
    }
    for (const [id, entry] of [...this.pending]) {
      if (entry.sessionId === sessionId) {
        this.pending.delete(id);
        clearTimeout(entry.timer);
        entry.reject(new CDPError(`${reason}：${sessionId}`));
      }
    }
  }

  private rejectAllPending(err: Error): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  /** 整连接终局清理（本地 close 与 transport 断开共用，只跑一次）。 */
  private finishDisconnect(reason: string): void {
    if (this.disconnectReason !== null) return;
    this.disconnectReason = reason;
    this.rejectAllPending(new CDPError(`等待浏览器响应失败：${reason}`));
    this.subscribers.clear();
    this.sessions.clear();
    const handlers = [...this.disconnectHandlers];
    this.disconnectHandlers.clear();
    for (const handler of handlers) {
      try {
        handler(reason);
      } catch {
        // 通知 handler 抛错不外漏。
      }
    }
  }

  private transportDisconnected(reason: string): void {
    this.dead = true;
    const ws = this.ws;
    this.ws = null;
    this.finishDisconnect(reason);
    if (ws !== null) {
      try {
        const r = ws.close();
        if (r instanceof Promise) r.catch(() => {});
      } catch {
        // 忽略。
      }
    }
  }

  /** 列出当前浏览器里的全部页面目标（标签页）。 */
  async listTargets(): Promise<CDPTarget[]> {
    return CDPBrowser.listTargets(this.httpPort(), this.fetchImpl);
  }

  /** 在当前浏览器里新开一个标签页并打开网址。 */
  async newTarget(url: string): Promise<CDPTarget> {
    return CDPBrowser.newTarget(this.httpPort(), url, this.fetchImpl);
  }

  /** 关掉当前浏览器里指定 id 的标签页。 */
  async closeTarget(targetId: string): Promise<void> {
    return CDPBrowser.closeTarget(this.httpPort(), targetId, this.fetchImpl);
  }

  /** 连到当前浏览器里指定 id 的标签页（返回新连接；旧连接调用方自己关）。 */
  async connectToTarget(targetId: string): Promise<CDPBrowser> {
    return CDPBrowser.connectToTarget(this.httpPort(), targetId, {
      fetchImpl: this.fetchImpl,
      connectTimeoutMs: this.connectTimeoutMs,
      timeoutMs: this.timeoutMs,
    });
  }

  /** 当前连接的调试端口（从 wsUrl 里取；取不到默认 9222）。 */
  private httpPort(): number {
    if (!this.wsUrl) return DEFAULT_PORT;
    try {
      return Number(new URL(this.wsUrl).port) || DEFAULT_PORT;
    } catch {
      return DEFAULT_PORT;
    }
  }

  // ---- 页面动作 ----

  async navigate(url: string): Promise<string> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new CDPError(`只支持打开 http/https 网址：${url}`);
    }
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      !parsed.hostname
    ) {
      throw new CDPError(`只支持打开 http/https 网址：${url}`);
    }
    await this.call("Page.enable");
    const result = await this.call("Page.navigate", { url });
    await this.waitForEvent("Page.loadEventFired", LOAD_WAIT_TIMEOUT_MS);
    const frameId = result["frameId"];
    return typeof frameId === "string" ? frameId : "";
  }

  async evaluate(
    expression: string,
    timeoutMs?: number,
  ): Promise<unknown> {
    const result = await this.call(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      timeoutMs,
    );
    if ("exceptionDetails" in result) {
      const details = result["exceptionDetails"] as Record<string, unknown>;
      const exception = (details["exception"] as Record<string, unknown>) ?? {};
      const text =
        (exception["description"] as string | undefined) ??
        (details["text"] as string | undefined) ??
        "JS 执行失败";
      throw new CDPError(`页面 JS 报错：${text}`);
    }
    const value = result["result"] as Record<string, unknown> | undefined;
    if (typeof value === "object" && value !== null) {
      if (value["subtype"] === "error") {
        throw new CDPError(
          `页面 JS 报错：${String(value["description"] ?? "JS 错误")}`,
        );
      }
      return value["value"] ?? null;
    }
    return null;
  }

  async click(selector: string): Promise<string> {
    const expression =
      "(function(){var el=document.querySelector(" +
      JSON.stringify(selector) +
      "); if(!el) return 'NOT_FOUND'; el.click(); return 'OK';})()";
    const outcome = await this.evaluate(expression);
    if (outcome === "NOT_FOUND") {
      throw new CDPError(`未找到元素：${selector}`);
    }
    return `已点击：${selector}`;
  }

  /** 定位元素中心坐标（CSS 选择器；getBoundingClientRect 中心点）。找不到抛错。 */
  async elementCenter(selector: string): Promise<{ x: number; y: number }> {
    const expression =
      "(function(){var el=document.querySelector(" +
      JSON.stringify(selector) +
      "); if(!el) return 'NOT_FOUND'; var r=el.getBoundingClientRect(); " +
      "return JSON.stringify({x:r.left+r.width/2, y:r.top+r.height/2});})()";
    const outcome = await this.evaluate(expression);
    if (outcome === "NOT_FOUND") {
      throw new CDPError(`未找到元素：${selector}`);
    }
    if (typeof outcome !== "string") {
      throw new CDPError(`定位元素失败：${selector}`);
    }
    try {
      const pt = JSON.parse(outcome) as { x: number; y: number };
      if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) throw new Error("bad point");
      return pt;
    } catch {
      throw new CDPError(`定位元素失败：${selector}`);
    }
  }

  /** 在坐标点一下（Input.dispatchMouseEvent 按下 + 松开；点完元素获得焦点）。 */
  async mouseClickAt(x: number, y: number): Promise<void> {
    await this.call("Input.dispatchMouseEvent", {
      type: "mousePressed", x, y, button: "left", clickCount: 1,
    });
    await this.call("Input.dispatchMouseEvent", {
      type: "mouseReleased", x, y, button: "left", clickCount: 1,
    });
  }

  /**
   * 往指定元素里输入文字：先按元素中心点一下聚焦，再输。
   * mode=replace（默认）先全选再输（input/textarea 用 select()，可编辑元素用
   * 选区全选），append 直接在光标处追加。返回一句中文小结。
   */
  async type(
    selector: string,
    text: string,
    mode: "replace" | "append" = "replace",
  ): Promise<string> {
    const { x, y } = await this.elementCenter(selector);
    await this.mouseClickAt(x, y);
    if (mode === "replace") {
      await this.evaluate(
        "(function(){var el=document.querySelector(" +
          JSON.stringify(selector) +
          "); if(!el) return; if(typeof el.select==='function'){try{el.select();}catch(e){}} " +
          "else {var s=window.getSelection(); if(s){try{s.selectAllChildren(el);}catch(e){}}}})()",
      );
    }
    await this.call("Input.insertText", { text });
    return `已输入：${selector}（${text.length} 个字符）`;
  }

  async screenshot(): Promise<Buffer> {
    const result = await this.call("Page.captureScreenshot", {
      format: "png",
    });
    const data = result["data"];
    if (typeof data !== "string" || !data) {
      throw new CDPError("截图失败：浏览器未返回图片数据");
    }
    if (!isStrictBase64(data)) {
      throw new CDPError("截图数据无法解码：非法的 base64 数据");
    }
    const raw = Buffer.from(data, "base64");
    if (!raw.subarray(0, 8).equals(PNG_MAGIC)) {
      throw new CDPError("截图失败：浏览器返回的不是 PNG 数据");
    }
    return raw;
  }

  async title(): Promise<string> {
    return String((await this.evaluate("document.title")) ?? "");
  }

  async currentUrl(): Promise<string> {
    return String((await this.evaluate("window.location.href")) ?? "");
  }

  async visibleText(limit = 8000): Promise<string> {
    const text = await this.evaluate(
      "document.body ? document.body.innerText.slice(0, " +
        String(Math.trunc(limit)) +
        ") : ''",
    );
    return String(text ?? "");
  }

  // ---- 第 129 批：弹窗 / 下载 / 上传 / iframe ----

  /**
   * 装弹窗自动处置：alert/confirm/prompt/beforeunload 出现即按策略
   * accept/dismiss（prompt 可带 promptText）。不装则弹窗照常卡住
   * 页面——默认不处理、不假装。返回 stop 与已处置记录。
   */
  async handleDialogs(policy: {
    accept: boolean;
    promptText?: string | undefined;
  }): Promise<{ stop: () => void; seen: Array<{ type: string; message: string; accepted: boolean }> }> {
    await this.call("Page.enable");
    const seen: Array<{ type: string; message: string; accepted: boolean }> = [];
    const off = this.onEvent("Page.javascriptDialogOpening", async (event) => {
      const type = typeof event.params["type"] === "string" ? event.params["type"] : "";
      const message = typeof event.params["message"] === "string" ? event.params["message"] : "";
      seen.push({ type, message, accepted: policy.accept });
      const params: Record<string, unknown> = { accept: policy.accept };
      if (policy.promptText !== undefined) params["promptText"] = policy.promptText;
      await this.call("Page.handleJavaScriptDialog", params);
    });
    return { stop: off, seen };
  }

  /**
   * 开下载捕获：下载落到 dir（须已存在目录），事件登记进度。
   * 完成后 waitForDownload 做落盘校验（大小 + sha256）。
   */
  async enableDownloads(dir: string): Promise<void> {
    const abs = resolve(dir);
    const info = await stat(abs).catch(() => null);
    if (!info?.isDirectory()) throw new CDPError(`下载目录不存在或不是目录：${dir}`);
    this.downloadDir = abs;
    this.onEvent("Browser.downloadWillBegin", (event) => {
      const guid = String(event.params["guid"] ?? "");
      if (!guid) return;
      this.downloads.set(guid, {
        guid,
        url: String(event.params["url"] ?? ""),
        suggestedFilename: String(event.params["suggestedFilename"] ?? ""),
        state: "inProgress", receivedBytes: 0, totalBytes: 0,
      });
    });
    this.onEvent("Browser.downloadProgress", (event) => {
      const guid = String(event.params["guid"] ?? "");
      const rec = this.downloads.get(guid);
      if (!rec) return;
      const state = event.params["state"];
      if (state === "completed" || state === "canceled" || state === "inProgress") rec.state = state;
      if (typeof event.params["receivedBytes"] === "number") rec.receivedBytes = event.params["receivedBytes"];
      if (typeof event.params["totalBytes"] === "number") rec.totalBytes = event.params["totalBytes"];
    });
    await this.call("Browser.setDownloadBehavior", {
      behavior: "allow", downloadPath: abs, eventsEnabled: true,
    });
  }

  /** 下载登记快照。 */
  downloadRecords(): BrowserDownload[] {
    return [...this.downloads.values()].map((d) => ({ ...d }));
  }

  /**
   * 等一笔下载完成并校验落盘：文件名只取 basename（防穿越），
   * 文件须存在、大小与 receivedBytes 一致（received>0 时），
   * 附 sha256。超时/取消/校验不过明示抛错，不假装下好。
   */
  async waitForDownload(timeoutMs: number = 30_000): Promise<BrowserDownload> {
    if (this.downloadDir === null) throw new CDPError("还没开下载捕获（先 enableDownloads）");
    const dir = this.downloadDir;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const done = [...this.downloads.values()].find((d) => d.state !== "inProgress");
      if (done) {
        if (done.state === "canceled") throw new CDPError(`下载被取消：${done.suggestedFilename || done.guid}`);
        const name = basename(done.suggestedFilename);
        if (!name || name === "." || name === "..") throw new CDPError("下载文件名非法，拒绝校验落盘");
        const filePath = join(dir, name);
        const bytes = await readFile(filePath).catch(() => null);
        if (bytes === null) throw new CDPError(`下载完成但文件不在下载目录：${name}`);
        if (done.receivedBytes > 0 && bytes.length !== done.receivedBytes) {
          throw new CDPError(`下载文件大小对不上：事件 ${done.receivedBytes} 字节，落盘 ${bytes.length} 字节`);
        }
        done.filePath = filePath;
        done.sizeBytes = bytes.length;
        done.sha256 = createHash("sha256").update(bytes).digest("hex");
        return { ...done };
      }
      if (Date.now() >= deadline) throw new CDPError("等下载完成超时");
      await new Promise<void>((r) => setTimeout(r, 25));
    }
  }

  /**
   * 往 file input 上传本地文件：文件先校验（存在、普通文件、数量
   * 上限），再 DOM.querySelector 定位 + setFileInputFiles。
   * 选择器找不到/文件不合规明示抛错。
   */
  async uploadFiles(selector: string, files: readonly string[]): Promise<string> {
    if (files.length === 0) throw new CDPError("上传文件列表为空");
    if (files.length > MAX_UPLOAD_FILES) throw new CDPError(`一次最多上传 ${MAX_UPLOAD_FILES} 个文件`);
    const absFiles: string[] = [];
    for (const f of files) {
      const abs = isAbsolute(f) ? f : resolve(f);
      const info = await stat(abs).catch(() => null);
      if (!info?.isFile()) throw new CDPError(`上传文件不存在或不是普通文件：${f}`);
      absFiles.push(abs);
    }
    await this.call("DOM.enable");
    const doc = await this.call("DOM.getDocument", { depth: 0 });
    const root = doc["root"] as Record<string, unknown> | undefined;
    const rootId = typeof root?.["nodeId"] === "number" ? root["nodeId"] : 0;
    if (!rootId) throw new CDPError("拿不到页面 DOM 根节点");
    const found = await this.call("DOM.querySelector", { nodeId: rootId, selector });
    const nodeId = typeof found["nodeId"] === "number" ? found["nodeId"] : 0;
    if (!nodeId) throw new CDPError(`未找到元素：${selector}`);
    await this.call("DOM.setFileInputFiles", { files: absFiles, nodeId });
    return `已上传 ${absFiles.length} 个文件到：${selector}`;
  }

  /** 列全部 frame（主 frame + iframe，展平，带 parentId）。 */
  async listFrames(): Promise<BrowserFrame[]> {
    await this.call("Page.enable");
    const result = await this.call("Page.getFrameTree");
    const out: BrowserFrame[] = [];
    const walk = (node: unknown, parentId?: string): void => {
      if (typeof node !== "object" || node === null) return;
      const n = node as Record<string, unknown>;
      const frame = n["frame"] as Record<string, unknown> | undefined;
      if (frame && typeof frame["id"] === "string") {
        out.push({
          id: frame["id"],
          ...(parentId !== undefined ? { parentId } : {}),
          url: typeof frame["url"] === "string" ? frame["url"] : "",
          name: typeof frame["name"] === "string" ? frame["name"] : "",
        });
        const kids = n["childFrames"];
        if (Array.isArray(kids)) for (const k of kids) walk(k, frame["id"]);
      }
    };
    walk(result["frameTree"]);
    return out;
  }

  /** 在指定 frame（iframe）里求值：隔离世界 + Runtime.evaluate。 */
  async evaluateInFrame(frameId: string, expression: string): Promise<unknown> {
    const world = await this.call("Page.createIsolatedWorld", {
      // grantUniveralAccess 是 CDP 协议原文拼写（少个 s），别"纠正"。
      frameId, worldName: "nyra-frame", grantUniveralAccess: false,
    });
    const contextId = world["executionContextId"];
    if (typeof contextId !== "number") throw new CDPError(`进不去 frame：${frameId}（浏览器未返回执行上下文）`);
    const result = await this.call("Runtime.evaluate", {
      expression, contextId, returnByValue: true, awaitPromise: true,
    });
    if ("exceptionDetails" in result) {
      const details = result["exceptionDetails"] as Record<string, unknown>;
      const exception = (details["exception"] as Record<string, unknown>) ?? {};
      throw new CDPError(`frame 内 JS 报错：${String(exception["description"] ?? details["text"] ?? "JS 执行失败")}`);
    }
    const value = result["result"] as Record<string, unknown> | undefined;
    return value?.["value"] ?? null;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const ws = this.ws;
    this.ws = null;
    // 泵随之停（循环条件查 closed）；pending/订阅/session 全清，
    // onDisconnect 通知一次。transport 已断开时 finishDisconnect
    // 已跑过，这里不重复通知。
    this.finishDisconnect("连接已关闭");
    if (ws !== null) {
      try {
        const r = ws.close();
        if (r instanceof Promise) r.catch(() => {});
      } catch {
        // 忽略。
      }
    }
  }
}
