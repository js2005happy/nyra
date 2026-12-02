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

export const DEFAULT_PORT = 9222;
export const CONNECT_TIMEOUT_MS = 10_000;
export const CALL_TIMEOUT_MS = 30_000;
export const LOAD_WAIT_TIMEOUT_MS = 10_000;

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
  transport?: CDPTransport;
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
  webSocketDebuggerUrl?: string;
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

export class CDPBrowser {
  readonly wsUrl: string | null;
  private ws: CDPTransport | null;
  private readonly timeoutMs: number;
  private readonly connectTimeoutMs: number;
  private readonly createWebSocket: WebSocketFactory;
  private readonly fetchImpl: typeof fetch;
  private nextId = 1;
  private closed = false;

  constructor(
    wsUrl: string | null = null,
    options: CDPOptions = {},
  ) {
    this.wsUrl = wsUrl;
    this.ws = options.transport ?? null;
    this.timeoutMs = options.timeoutMs ?? CALL_TIMEOUT_MS;
    this.connectTimeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
    this.createWebSocket =
      options.createWebSocket ??
      ((url: string) => new WebSocket(url));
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

  async call(
    method: string,
    params: Record<string, unknown> | null = null,
    timeoutMs?: number,
  ): Promise<Record<string, unknown>> {
    if (this.ws === null || this.closed) {
      throw new CDPError("浏览器连接已关闭");
    }
    const msgId = this.nextId;
    this.nextId += 1;
    const payload = { id: msgId, method, params: params ?? {} };
    try {
      await this.ws.sendText(JSON.stringify(payload));
    } catch (err) {
      throw new CDPError(
        `发送 CDP 命令失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const deadline = Date.now() + (timeoutMs ?? this.timeoutMs);
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new CDPError(`浏览器未响应（${method} 超时）`);
      }
      let raw: string;
      try {
        raw = await this.ws.recvText(remaining);
      } catch (err) {
        throw new CDPError(
          `等待浏览器响应失败：${err instanceof Error ? err.message : String(err)}`,
        );
      }
      let message: unknown;
      try {
        message = JSON.parse(raw);
      } catch {
        continue; // 不是 JSON，跳过。
      }
      if (
        typeof message !== "object" ||
        message === null ||
        (message as Record<string, unknown>)["id"] !== msgId
      ) {
        continue; // 事件或别的调用的响应，跳过。
      }
      const msg = message as Record<string, unknown>;
      if ("error" in msg) {
        const error = msg["error"];
        const detail =
          typeof error === "object" && error !== null
            ? ((error as Record<string, unknown>)["message"] ?? error)
            : error;
        throw new CDPError(`CDP 错误 ${method}：${String(detail)}`);
      }
      const result = msg["result"];
      return typeof result === "object" && result !== null
        ? (result as Record<string, unknown>)
        : {};
    }
  }

  private async waitForEvent(
    method: string,
    timeoutMs: number,
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return false;
      let raw: string;
      try {
        raw = await this.ws!.recvText(remaining);
      } catch {
        return false;
      }
      let message: unknown;
      try {
        message = JSON.parse(raw);
      } catch {
        continue;
      }
      if (
        typeof message === "object" &&
        message !== null &&
        (message as Record<string, unknown>)["method"] === method
      ) {
        return true;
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

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const ws = this.ws;
    this.ws = null;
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
