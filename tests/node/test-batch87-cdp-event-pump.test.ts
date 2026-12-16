// tests/node/test-batch87-cdp-event-pump.test.ts — 第 87 批子任务 D：
// cdpBrowser 事件泵（86 批登记的 CDP 鉴权代答接线前置之一）。
// 全部 mock：push 型假 transport（recv 阻塞等 push，贴近真 WebSocket
// 队列语义），不连真实浏览器、不联网。
// 守卫口径：泵只分发、不接线鉴权——不发 Fetch 域 enable、不暂停
// 普通请求、不持有 token；订阅 Fetch.authRequired 本身不产生事件。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CDPBrowser,
  MAX_EVENT_SUBSCRIBERS,
  MAX_PENDING_CALLS,
  type CDPEvent,
  type CDPTransport,
} from "../../src/cdpBrowser.ts";

const WS_URL = "ws://127.0.0.1:9222/devtools/browser/XYZ";

/** push 型假 transport：recv 没消息就挂着等 push/断开。 */
class PushTransport implements CDPTransport {
  sent: string[] = [];
  closed = false;
  private readonly queue: string[] = [];
  private waiters: Array<{
    resolve: (v: string) => void;
    reject: (e: Error) => void;
  }> = [];
  private failure: Error | null = null;

  sendText(text: string): void {
    this.sent.push(text);
  }

  recvText(timeoutMs?: number): Promise<string> {
    const queued = this.queue.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject };
      this.waiters.push(waiter);
      if (timeoutMs !== undefined) {
        const timer = setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== waiter);
          reject(new Error("等待消息超时"));
        }, timeoutMs) as unknown as { unref?: () => void };
        timer.unref?.();
      }
    });
  }

  push(message: unknown): void {
    const text = typeof message === "string" ? message : JSON.stringify(message);
    const waiter = this.waiters.shift();
    if (waiter) waiter.resolve(text);
    else this.queue.push(text);
  }

  /** 模拟浏览器侧断开：挂着的 recv 与之后的 recv 都报连接已关闭。 */
  dropFromServer(): void {
    this.failure = new Error("连接已关闭");
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w.reject(this.failure);
  }

  close(): void {
    this.closed = true;
    if (!this.failure) this.failure = new Error("连接已关闭");
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w.reject(this.failure);
  }
}

function browserWith(transport: PushTransport): CDPBrowser {
  return new CDPBrowser(WS_URL, { transport, timeoutMs: 1000 });
}

function sentJson(transport: PushTransport, index: number) {
  return JSON.parse(transport.sent[index]!) as Record<string, unknown>;
}

async function flush(rounds = 3): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

test("Batch87Pump.test_concurrent_calls_out_of_order_and_event_dispatched", async () => {
  const transport = new PushTransport();
  const browser = browserWith(transport);
  const events: CDPEvent[] = [];
  browser.onEvent("Page.loadEventFired", (e) => events.push(e));
  const first = browser.call("Runtime.evaluate", { expression: "1" });
  const second = browser.call("Runtime.evaluate", { expression: "2" });
  await flush();
  // 事件夹在两个 response 之间、response 逆序到：各归各，不偷不丢。
  transport.push({ method: "Page.loadEventFired", params: { timestamp: 1 } });
  transport.push({ id: 2, result: { value: "second" } });
  transport.push({ id: 1, result: { value: "first" } });
  expect(await first).toEqual({ value: "first" });
  expect(await second).toEqual({ value: "second" });
  expect(events.map((e) => e.method)).toEqual(["Page.loadEventFired"]);
  expect(browser.pumpStats().pendingCalls).toBe(0);
  browser.close();
});

test("Batch87Pump.test_session_routing_for_events_and_calls", async () => {
  const transport = new PushTransport();
  const browser = browserWith(transport);
  const globalSeen: string[] = [];
  const s1Seen: string[] = [];
  const wildcardSeen: string[] = [];
  browser.onEvent("Network.requestWillBeSent", (e) => globalSeen.push(e.sessionId ?? "-"));
  browser.onEvent("Network.requestWillBeSent", (e) => s1Seen.push(e.sessionId ?? "-"), { sessionId: "S1" });
  browser.onEvent("*", (e) => wildcardSeen.push(e.method));
  const call = browser.callOnSession("S1", "Page.enable");
  await flush();
  expect(sentJson(transport, 0)).toEqual({
    id: 1, method: "Page.enable", params: {}, sessionId: "S1",
  });
  transport.push({ method: "Network.requestWillBeSent", params: {}, sessionId: "S2" });
  transport.push({ method: "Network.requestWillBeSent", params: {}, sessionId: "S1" });
  transport.push({ method: "Page.frameNavigated", params: {} });
  transport.push({ id: 1, result: {}, sessionId: "S1" });
  expect(await call).toEqual({});
  await flush();
  expect(globalSeen).toEqual(["S2", "S1"]); // 无 session 过滤收全部
  expect(s1Seen).toEqual(["S1"]); // session 订阅只收自己的
  expect(wildcardSeen).toEqual([
    "Network.requestWillBeSent", "Network.requestWillBeSent", "Page.frameNavigated",
  ]);
  browser.close();
});

test("Batch87Pump.test_unsubscribe_and_handler_error_isolation", async () => {
  const transport = new PushTransport();
  const browser = browserWith(transport);
  const seen: string[] = [];
  const off = browser.onEvent("Page.loadEventFired", () => seen.push("a"));
  browser.onEvent("Page.loadEventFired", () => { throw new Error("boom"); });
  browser.onEvent("Page.loadEventFired", async () => { throw new Error("async boom"); });
  browser.onEvent("Page.loadEventFired", () => seen.push("b"));
  transport.push({ method: "Page.loadEventFired", params: {} });
  await flush();
  expect(seen).toEqual(["a", "b"]); // 抛错 handler 不挡别人
  expect(browser.pumpStats().handlerErrors).toBe(2);
  off();
  off(); // 幂等
  transport.push({ method: "Page.loadEventFired", params: {} });
  await flush();
  expect(seen).toEqual(["a", "b", "b"]);
  // 泵没被 handler 拖死，后续 call 照常。
  const call = browser.call("Page.enable");
  await flush();
  transport.push({ id: 1, result: { ok: true } });
  expect(await call).toEqual({ ok: true });
  browser.close();
});

test("Batch87Pump.test_slow_handler_does_not_block_dispatch", async () => {
  const transport = new PushTransport();
  const browser = browserWith(transport);
  const order: string[] = [];
  browser.onEvent("Fetch.requestPaused", async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
    order.push("slow-done");
  });
  browser.onEvent("Fetch.requestPaused", () => order.push("second-handler"));
  transport.push({ method: "Fetch.requestPaused", params: { requestId: "R1" } });
  transport.push({ method: "Fetch.requestPaused", params: { requestId: "R2" } });
  await flush();
  // 慢 handler 还没跑完，第二条事件已分发：泵不暂停/不串行等 handler。
  expect(order).toEqual(["second-handler", "second-handler"]);
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(order).toContain("slow-done");
  browser.close();
});

test("Batch87Pump.test_handler_can_call_back", async () => {
  const transport = new PushTransport();
  const browser = browserWith(transport);
  let handlerResult: Record<string, unknown> | null = null;
  browser.onEvent("Target.targetCreated", async () => {
    handlerResult = await browser.call("Target.getTargets");
  });
  transport.push({ method: "Target.targetCreated", params: {} });
  await flush();
  expect(sentJson(transport, 0).method).toBe("Target.getTargets");
  transport.push({ id: 1, result: { targetInfos: [] } });
  await flush();
  expect(handlerResult).toEqual({ targetInfos: [] });
  browser.close();
});

test("Batch87Pump.test_wait_for_event_and_no_replay", async () => {
  const transport = new PushTransport();
  const browser = browserWith(transport);
  browser.onEvent("*", () => {}); // 先启动泵，stale 事件被分发掉
  // 已分发的事件不回放（登记残余：无缓冲）。
  transport.push({ method: "Page.loadEventFired", params: { stale: true } });
  await flush();
  expect(await browser.waitForEvent("Page.loadEventFired", 30)).toBeNull();
  const waiting = browser.waitForEvent("Page.loadEventFired", 1000, "S1");
  transport.push({ method: "Page.loadEventFired", params: {}, sessionId: "S2" });
  transport.push({ method: "Page.loadEventFired", params: { fresh: true }, sessionId: "S1" });
  const event = await waiting;
  expect(event?.params).toEqual({ fresh: true });
  expect(event?.sessionId).toBe("S1");
  browser.close();
  expect(await browser.waitForEvent("Page.loadEventFired", 10)).toBeNull();
});

test("Batch87Pump.test_attach_registers_and_detach_cleans_session", async () => {
  const transport = new PushTransport();
  const browser = browserWith(transport);
  const attach = browser.attachToTarget("T1");
  await flush();
  expect(sentJson(transport, 0)).toEqual({
    id: 1, method: "Target.attachToTarget",
    params: { targetId: "T1", flatten: true },
  });
  transport.push({
    method: "Target.attachedToTarget",
    params: {
      sessionId: "S1",
      targetInfo: { targetId: "T1", type: "page" },
      waitingForDebugger: false,
    },
  });
  transport.push({ id: 1, result: { sessionId: "S1" } });
  expect(await attach).toBe("S1");
  expect(browser.knownSessions()).toEqual([
    { sessionId: "S1", targetId: "T1", type: "page" },
  ]);

  const farewell: string[] = [];
  browser.onEvent("*", (e) => farewell.push(e.method), { sessionId: "S1" });
  const globalSeen: string[] = [];
  browser.onEvent("*", (e) => globalSeen.push(e.method));
  const pendingSessionCall = browser.callOnSession("S1", "Runtime.evaluate", { expression: "1" });
  const pendingOutcome = pendingSessionCall.then(
    () => "resolved",
    (e: Error) => e.message,
  );
  await flush();
  transport.push({
    method: "Target.detachedFromTarget",
    params: { sessionId: "S1", targetId: "T1" },
  });
  expect(await pendingOutcome).toBe("浏览器会话已断开：S1");
  await flush();
  // session 订阅先收到告别事件、随后被清；全局订阅保留。
  expect(farewell).toEqual(["Target.detachedFromTarget"]);
  expect(browser.knownSessions()).toEqual([]);
  expect(browser.pumpStats().subscribers).toBe(1);
  expect(globalSeen).toContain("Target.detachedFromTarget");
  transport.push({ method: "Page.loadEventFired", params: {}, sessionId: "S1" });
  await flush();
  expect(farewell).toEqual(["Target.detachedFromTarget"]); // 已退订，不再收
  expect(globalSeen).toContain("Page.loadEventFired");
  browser.close();
});

test("Batch87Pump.test_target_destroyed_cleans_matching_session", async () => {
  const transport = new PushTransport();
  const browser = browserWith(transport);
  transport.push({
    method: "Target.attachedToTarget",
    params: { sessionId: "S1", targetInfo: { targetId: "T1", type: "page" } },
  });
  transport.push({
    method: "Target.attachedToTarget",
    params: { sessionId: "S2", targetInfo: { targetId: "T2", type: "worker" } },
  });
  browser.onEvent("*", () => {}, { sessionId: "S1" });
  await flush();
  expect(browser.knownSessions().map((s) => s.sessionId).sort()).toEqual(["S1", "S2"]);
  transport.push({ method: "Target.targetDestroyed", params: { targetId: "T1" } });
  await flush();
  expect(browser.knownSessions()).toEqual([
    { sessionId: "S2", targetId: "T2", type: "worker" },
  ]);
  expect(browser.pumpStats().subscribers).toBe(0);
  browser.close();
});

test("Batch87Pump.test_transport_disconnect_cleans_everything_once", async () => {
  const transport = new PushTransport();
  const browser = browserWith(transport);
  transport.push({
    method: "Target.attachedToTarget",
    params: { sessionId: "S1", targetInfo: { targetId: "T1", type: "page" } },
  });
  browser.onEvent("*", () => {});
  const reasons: string[] = [];
  browser.onDisconnect((r) => reasons.push(r));
  const pending = browser.call("Runtime.evaluate", { expression: "1" });
  const pendingOutcome = pending.then(
    () => "resolved",
    (e: Error) => e.message,
  );
  await flush();
  transport.dropFromServer();
  expect(await pendingOutcome).toBe("等待浏览器响应失败：连接已关闭");
  await flush();
  expect(reasons).toEqual(["连接已关闭"]);
  expect(browser.pumpStats()).toMatchObject({
    pendingCalls: 0, subscribers: 0, sessions: 0,
  });
  await expect(browser.call("Page.enable")).rejects.toThrow("浏览器连接已关闭");
  expect(() => browser.onEvent("*", () => {})).toThrow("浏览器连接已关闭");
  // 已断开后再登记 onDisconnect：异步立即通知，不挂着不报。
  const late: string[] = [];
  browser.onDisconnect((r) => late.push(r));
  await flush();
  expect(late).toEqual(["连接已关闭"]);
  browser.close(); // 断开后再 close 不重复通知
  await flush();
  expect(reasons).toEqual(["连接已关闭"]);
});

test("Batch87Pump.test_local_close_rejects_pending_and_notifies_once", async () => {
  const transport = new PushTransport();
  const browser = browserWith(transport);
  const reasons: string[] = [];
  browser.onDisconnect((r) => reasons.push(r));
  const pending = browser.call("Page.enable");
  const pendingOutcome = pending.then(
    () => "resolved",
    (e: Error) => e.message,
  );
  await flush();
  browser.close();
  browser.close();
  expect(await pendingOutcome).toBe("等待浏览器响应失败：连接已关闭");
  expect(transport.closed).toBe(true);
  expect(reasons).toEqual(["连接已关闭"]);
  expect(browser.pumpStats().pendingCalls).toBe(0);
});

test("Batch87Pump.test_unknown_and_garbage_messages_dropped_pump_survives", async () => {
  const transport = new PushTransport();
  const browser = browserWith(transport);
  transport.push("not json at all");
  transport.push({ id: 999, result: {} }); // 未知 id 的迟到 response
  transport.push({ method: "Nobody.subscribed", params: {} });
  const call = browser.call("Page.enable");
  await flush();
  transport.push({ id: 1, result: { ok: true } });
  expect(await call).toEqual({ ok: true });
  expect(browser.pumpStats().droppedMessages).toBe(3);
  expect(browser.pumpStats().dispatchedEvents).toBe(1);
  browser.close();
});

test("Batch87Pump.test_instant_recv_failure_rejects_pending_then_pump_rewakes", async () => {
  // 注入 transport 瞬时 recv 失败：pending 按泵前口径报错、泵停下；
  // 下一次 call 唤醒泵，不假装整连接已断开（订阅保留）。
  let recvCount = 0;
  const transport: CDPTransport & { sent: string[] } = {
    sent: [],
    sendText(text: string) { this.sent.push(text); },
    async recvText() {
      recvCount += 1;
      if (recvCount === 1) throw new Error("等待消息超时");
      return JSON.stringify({ id: 2, result: { ok: true } });
    },
    close() {},
  };
  const browser = new CDPBrowser(WS_URL, { transport, timeoutMs: 1000 });
  const seen: string[] = [];
  browser.onEvent("*", (e) => seen.push(e.method));
  await expect(browser.call("Page.enable")).rejects.toThrow(
    "等待浏览器响应失败：等待消息超时",
  );
  expect(browser.pumpStats().subscribers).toBe(1);
  expect(await browser.call("Page.enable")).toEqual({ ok: true });
  browser.close();
});

test("Batch87Pump.test_subscriber_and_pending_caps", async () => {
  const transport = new PushTransport();
  const browser = browserWith(transport);
  for (let i = 0; i < MAX_EVENT_SUBSCRIBERS; i++) {
    browser.onEvent("*", () => {});
  }
  expect(() => browser.onEvent("*", () => {})).toThrow("浏览器事件订阅过多");
  browser.close();

  const transport2 = new PushTransport();
  const browser2 = browserWith(transport2);
  const pendings: Array<Promise<unknown>> = [];
  for (let i = 0; i < MAX_PENDING_CALLS; i++) {
    pendings.push(browser2.call("Page.enable").catch((e: Error) => e.message));
  }
  await expect(browser2.call("Page.enable")).rejects.toThrow("浏览器并发命令过多");
  browser2.close();
  const settled = await Promise.all(pendings);
  expect(settled.every((m) => m === "等待浏览器响应失败：连接已关闭")).toBe(true);
});

test("Batch87Pump.test_no_auth_wiring_and_no_fetch_enable_sent", async () => {
  // 守卫：泵不接线鉴权——源码（去注释）无 Fetch enable/代答/token，
  // 订阅 authRequired + 正常 call 也不发出任何 Fetch 域命令，
  // 普通请求不被暂停（没 enable 就没暂停，订阅只是登记 handler）。
  const src = readFileSync(
    join(import.meta.dir, "..", "..", "src", "cdpBrowser.ts"),
    "utf-8",
  );
  const codeOnly = src
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n");
  expect(codeOnly).not.toContain("Fetch.enable");
  expect(codeOnly).not.toContain("handleAuthRequests");
  expect(codeOnly).not.toContain("continueRequest");
  expect(codeOnly).not.toContain("authToken");

  const transport = new PushTransport();
  const browser = browserWith(transport);
  browser.onEvent("Fetch.authRequired", () => {});
  browser.onEvent("Fetch.requestPaused", () => {});
  const call = browser.call("Page.navigate", { url: "https://example.com/" });
  await flush();
  transport.push({ id: 1, result: { frameId: "F1" } });
  expect(await call).toEqual({ frameId: "F1" });
  const methods = transport.sent.map((s) => (JSON.parse(s) as { method: string }).method);
  expect(methods).toEqual(["Page.navigate"]); // 没偷偷 enable 任何域
  browser.close();
});
