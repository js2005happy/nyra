// tests/node/test-batch55-connection-gates.test.ts — 第 55 批之二守卫：
// 连接与速率闸。env 小上限真起服务占满断言 429/error 文案含上限与
// env 名；limiter 用假时钟，不断墙钟（等待只等事件成立）。
import { test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as netConnect, createServer as netServer, type Socket } from "node:net";
import { createSocket } from "node:dgram";
import { FixedWindowLimiter, KeyedFixedWindowLimiter } from "../../src/resourceLimits.ts";
import { HubRelay } from "../../src/hubTransport.ts";
import { registerHubDevice } from "../../src/hub.ts";
import { startExecDaemon, EXEC_PROTOCOL_VERSION } from "../../src/execDaemon.ts";
import { Gateway } from "../../src/gateway.ts";
import { fakeProvider } from "./fake-provider.ts";
import {
  createAguiServerToken, setAguiServerEnabled, startAguiServer,
  type AguiServerRunResult,
} from "../../src/aguiServer.ts";
import {
  createA2aServerToken, setA2aServerEnabled, startA2aServer,
  type A2aServerDeps,
} from "../../src/a2a.ts";
import { AcpServer, type AcpRunResult } from "../../src/acp.ts";
import { EgressGate } from "../../src/egressGate.ts";
import { DISCOVERY_MAGIC, DISCOVERY_PORT, startDiscoveryResponder } from "../../src/pairing.ts";
import { VideoSignalingServer } from "../../src/videoCall.ts";
import { SfuRegistry } from "../../src/sfu.ts";
import { VideoRegistry } from "../../src/groupVideo.ts";
import {
  DEFAULT_LIVEKIT_VOICE_CONFIG, runLiveKitCall,
  type LiveKitPlugins, type LiveKitRoomLike, type LiveKitSessionLike,
} from "../../src/livekitVoice.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function withEnv<T>(vars: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const prev = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    prev.set(k, process.env[k]);
    process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of prev) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function waitFor(label: string, cond: () => boolean, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error(`等不到：${label}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

interface WsClient {
  ws: WebSocket;
  messages: string[];
  closed: Promise<{ code: number; reason: string }>;
}

function wsConnect(url: string): Promise<WsClient> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: string[] = [];
    let closeResolve: (v: { code: number; reason: string }) => void = () => {};
    const closed = new Promise<{ code: number; reason: string }>((r) => { closeResolve = r; });
    ws.addEventListener("message", (ev) => { messages.push(String(ev.data)); });
    ws.addEventListener("close", (ev) => { closeResolve({ code: ev.code, reason: ev.reason }); });
    ws.addEventListener("open", () => resolve({ ws, messages, closed }));
    ws.addEventListener("error", () => reject(new Error("ws connect failed")));
  });
}

test("Batch55.test_fixed_window_limiter_fake_clock", () => {
  const limiter = new FixedWindowLimiter(2, 60_000);
  expect(limiter.tryAcquire(1_000)).toBe(true);
  expect(limiter.tryAcquire(2_000)).toBe(true);
  expect(limiter.tryAcquire(3_000)).toBe(false);
  expect(limiter.count(3_000)).toBe(2);
  expect(limiter.retryAfterMs(3_000)).toBe(58_000);
  // 窗口到期整窗重置。
  expect(limiter.tryAcquire(61_000)).toBe(true);
  expect(limiter.count(61_000)).toBe(1);

  const keyed = new KeyedFixedWindowLimiter(1, 60_000);
  expect(keyed.tryAcquire("1.1.1.1", 0)).toBe(true);
  expect(keyed.tryAcquire("1.1.1.1", 1)).toBe(false);
  expect(keyed.tryAcquire("2.2.2.2", 1)).toBe(true);
  expect(keyed.tryAcquire("1.1.1.1", 60_000)).toBe(true);
});

test("Batch55.test_hub_unauth_limit_and_hello_deadline_sweep", async () => {
  const home = tmpHome("nyra-b55-hub-");
  await withEnv({ NYRA_LIMIT_HUB_UNAUTH_CONNECTIONS: "2" }, async () => {
    const relay = new HubRelay(home, { port: 0, host: "127.0.0.1" });
    const clients: WsClient[] = [];
    try {
      clients.push(await wsConnect(relay.url));
      clients.push(await wsConnect(relay.url));
      // 未鉴权名额占满：upgrade 前 429，文案带上限与 env 名。
      const res = await fetch(`http://127.0.0.1:${relay.port}/`);
      expect(res.status).toBe(429);
      expect(await res.text()).toContain("NYRA_LIMIT_HUB_UNAUTH_CONNECTIONS");
      // hello 截止：sweep 注入未来时钟，未 hello 的连接被 1008 关掉。
      relay.sweep(Date.now() + 6000);
      const closes = await Promise.all(clients.map((c) => c.closed));
      expect(closes.every((c) => c.code === 1008)).toBe(true);
      expect(clients[0]!.messages.join("")).toContain("NYRA_LIMIT_HUB_HELLO_MS");
      // 名额还回来后能再连。
      const again = await wsConnect(relay.url);
      again.ws.close();
      await again.closed;
    } finally {
      for (const c of clients) { try { c.ws.close(); } catch { /* ignore */ } }
      relay.stop();
    }
  });
  rmSync(home, { recursive: true, force: true });
});

test("Batch55.test_hub_per_device_sockets_and_frame_rate", async () => {
  const home = tmpHome("nyra-b55-hub2-");
  await withEnv({
    NYRA_LIMIT_HUB_SOCKETS_PER_DEVICE: "1",
    NYRA_LIMIT_HUB_FRAMES_PER_MIN: "10",
  }, async () => {
    const reg = registerHubDevice(home, { name: "dev-a", kind: "computer" });
    const relay = new HubRelay(home, { port: 0, host: "127.0.0.1" });
    const hello = JSON.stringify({
      type: "hello", from: "dev-a", name: "dev-a", kind: "computer",
      capabilities: [], token: reg.token,
    });
    const first = await wsConnect(relay.url);
    const second = await wsConnect(relay.url);
    try {
      first.ws.send(hello);
      await waitFor("hello_ok", () => first.messages.some((m) => m.includes("hello_ok")));
      // 单设备第二条 socket：error + close 1008。
      second.ws.send(hello);
      const secondClose = await second.closed;
      expect(secondClose.code).toBe(1008);
      expect(second.messages.join("")).toContain("NYRA_LIMIT_HUB_SOCKETS_PER_DEVICE");
      // 帧速率：hello 已占 1 帧，再发 9 帧 ping 满 10，第 11 帧被拒关。
      for (let i = 0; i < 9; i++) first.ws.send(JSON.stringify({ type: "ping", from: "dev-a" }));
      await waitFor("9 pong", () => first.messages.filter((m) => m.includes("pong")).length >= 9);
      first.ws.send(JSON.stringify({ type: "ping", from: "dev-a" }));
      const firstClose = await first.closed;
      expect(firstClose.code).toBe(1008);
      expect(first.messages.join("")).toContain("NYRA_LIMIT_HUB_FRAMES_PER_MIN");
    } finally {
      try { first.ws.close(); } catch { /* ignore */ }
      try { second.ws.close(); } catch { /* ignore */ }
      relay.stop();
    }
  });
  rmSync(home, { recursive: true, force: true });
});

test("Batch55.test_hub_bad_frames_close_1008", async () => {
  const home = tmpHome("nyra-b55-hub3-");
  const relay = new HubRelay(home, { port: 0, host: "127.0.0.1" });
  const client = await wsConnect(relay.url);
  try {
    for (let i = 0; i < 8; i++) client.ws.send("not json");
    const close = await client.closed;
    expect(close.code).toBe(1008);
  } finally {
    try { client.ws.close(); } catch { /* ignore */ }
    relay.stop();
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch55.test_exec_connection_and_spawn_gates", async () => {
  await withEnv({
    NYRA_LIMIT_EXEC_CONNECTIONS: "1",
    NYRA_LIMIT_EXEC_SPAWNS_PER_CONNECTION: "1",
  }, async () => {
    const daemon = await startExecDaemon();
    const socket = netConnect(daemon.port, "127.0.0.1");
    const lines: Record<string, unknown>[] = [];
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf-8");
      const parts = buffer.split("\n");
      buffer = parts.pop() ?? "";
      for (const line of parts) {
        if (line.trim()) lines.push(JSON.parse(line) as Record<string, unknown>);
      }
    });
    const send = (id: string, command: string, timeoutMs?: number): void => {
      socket.write(JSON.stringify({
        id, type: "exec", v: EXEC_PROTOCOL_VERSION, token: daemon.token,
        command, ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      }) + "\n");
    };
    try {
      await new Promise<void>((r) => socket.once("connect", () => r()));
      // 连接占满：第二条连接先收到 denied 行（带上限与 env 名）再被关。
      const second = netConnect(daemon.port, "127.0.0.1");
      const secondText = await new Promise<string>((resolve) => {
        let text = "";
        second.on("data", (c) => { text += c.toString("utf-8"); });
        second.on("close", () => resolve(text));
        second.on("error", () => resolve(text));
      });
      expect(secondText).toContain("denied");
      expect(secondText).toContain("NYRA_LIMIT_EXEC_CONNECTIONS");

      // 并发 spawn=1：阻塞命令在跑时第二条 denied 不关连接。
      const slow = process.platform === "win32" ? "ping -n 6 127.0.0.1 > NUL" : "sleep 5";
      send("slow", slow, 1200);
      send("second", "echo should-be-denied");
      await waitFor("spawn denied", () =>
        lines.some((l) => l.id === "second" && l.type === "denied"));
      const denied = lines.find((l) => l.id === "second")!;
      expect(String(denied.reason)).toContain("NYRA_LIMIT_EXEC_SPAWNS_PER_CONNECTION");
      expect(socket.destroyed).toBe(false);
      // 阻塞命令超时退出后同一连接可再发（名额归还后重试到成功）。
      await waitFor("slow exit", () => lines.some((l) => l.id === "slow" && l.type === "exit"));
      let ok = false;
      for (let i = 0; i < 50 && !ok; i++) {
        send(`echo-${i}`, "echo back-again");
        await waitFor(`echo-${i} settled`, () =>
          lines.some((l) => l.id === `echo-${i}` && (l.type === "exit" || l.type === "denied")));
        ok = lines.some((l) => l.id === `echo-${i}` && l.type === "exit" && l.code === 0);
        if (!ok) await new Promise((r) => setTimeout(r, 100));
      }
      expect(ok).toBe(true);
    } finally {
      socket.destroy();
      await daemon.close();
    }
  });
}, 30000);

test("Batch55.test_gateway_unauth_rate_sse_and_gate_class", async () => {
  const home = tmpHome("nyra-b55-gw-");
  const workdir = tmpHome("nyra-b55-gw-wd-");
  await withEnv({
    NYRA_LIMIT_GATEWAY_UNAUTH_PER_MIN: "2",
    NYRA_LIMIT_GATEWAY_SSE: "1",
    NYRA_LIMIT_GATEWAY_REQUESTS_PER_MIN: "1000",
  }, async () => {
    const gw = new Gateway({
      home, workdir, host: "127.0.0.1", port: 0, mode: "full",
      providerFactory: () => fakeProvider([{ content: "好。" }]),
      config: { mcp_enabled: false, fallback_enabled: false },
    });
    const info = await gw.start();
    const base = `http://127.0.0.1:${info.port}`;
    const abort = new AbortController();
    try {
      // 未鉴权面：health 两次放行，第三次 429 + Retry-After。
      expect((await fetch(`${base}/api/health`)).status).toBe(200);
      expect((await fetch(`${base}/api/health`)).status).toBe(200);
      const limited = await fetch(`${base}/api/health`);
      expect(limited.status).toBe(429);
      expect(limited.headers.get("retry-after")).toBe("60");
      expect(await limited.text()).toContain("NYRA_LIMIT_GATEWAY_UNAUTH_PER_MIN");

      // SSE 名额=1：第一条占住，第二条写头前 429。
      const sid = gw.newSession();
      const headers = { "X-Nyra-Token": gw.token };
      const first = await fetch(`${base}/api/sessions/${sid}/events?since=0`, {
        headers, signal: abort.signal,
      });
      expect(first.status).toBe(200);
      const secondSse = await fetch(`${base}/api/sessions/${sid}/events?since=0`, { headers });
      expect(secondSse.status).toBe(429);
      expect(await secondSse.text()).toContain("NYRA_LIMIT_GATEWAY_SSE");
      abort.abort();

      // gateClass 透传到新建 Agent。
      const run = gw.send(sid, "你好", undefined, "background");
      expect((run.agent as unknown as { gateClass: string }).gateClass).toBe("background");
      await waitFor("run done", () => run.status === "done" || run.status === "error");
    } finally {
      abort.abort();
      await gw.stop();
    }
  });
  rmSync(home, { recursive: true, force: true });
  rmSync(workdir, { recursive: true, force: true });
}, 30000);

function blockingRunner<T>(make: () => T): {
  runner: () => Promise<T>;
  entered: () => boolean;
  release: () => void;
} {
  let enteredFlag = false;
  let releaseFn: () => void = () => {};
  const gate = new Promise<void>((r) => { releaseFn = r; });
  return {
    runner: async () => {
      enteredFlag = true;
      await gate;
      return make();
    },
    entered: () => enteredFlag,
    release: () => releaseFn(),
  };
}

test("Batch55.test_agui_concurrent_and_busy_thread", async () => {
  const home = tmpHome("nyra-b55-agui-");
  await withEnv({
    NYRA_LIMIT_AGUI_CONCURRENT_RUNS: "1",
    NYRA_LIMIT_AGUI_REQUESTS_PER_MIN: "1000",
  }, async () => {
    setAguiServerEnabled(home, true);
    const { plaintext } = createAguiServerToken(home, "b55");
    const blocking = blockingRunner<AguiServerRunResult>(() => ({
      threadId: "t", runId: "r", status: "finished", text: "好",
      textChars: 1, toolCalls: [], proposals: [], spentUsd: null, error: "",
    }));
    const handle = await startAguiServer(home, {
      port: 0,
      deps: { agentRunner: async () => blocking.runner() },
    });
    const base = `http://127.0.0.1:${handle.port}/`;
    const post = (threadId: string): Promise<Response> => fetch(base, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${plaintext}` },
      body: JSON.stringify({
        threadId, runId: `run-${threadId}`,
        messages: [{ role: "user", content: "你好" }],
      }),
    });
    try {
      const first = post("thread-1");
      await waitFor("agui runner entered", blocking.entered);
      // 同 threadId 并发第二请求明确拒绝（409 busy）。
      const busy = await post("thread-1");
      expect(busy.status).toBe(409);
      expect(await busy.text()).toContain("正忙");
      // 异 thread 撞并发上限 429，文案带上限与 env 名。
      const limited = await post("thread-2");
      expect(limited.status).toBe(429);
      expect(await limited.text()).toContain("NYRA_LIMIT_AGUI_CONCURRENT_RUNS");
      blocking.release();
      const firstRes = await first;
      expect(firstRes.status).toBe(200);
      expect(await firstRes.text()).toContain("RUN_FINISHED");
    } finally {
      blocking.release();
      handle.server.close();
      await handle.closed;
    }
  });
  rmSync(home, { recursive: true, force: true });
}, 30000);

test("Batch55.test_a2a_concurrent_and_busy_context", async () => {
  const home = tmpHome("nyra-b55-a2a-");
  await withEnv({
    NYRA_LIMIT_A2A_CONCURRENT_RUNS: "1",
    NYRA_LIMIT_A2A_REQUESTS_PER_MIN: "1000",
  }, async () => {
    setA2aServerEnabled(home, true);
    const { plaintext } = createA2aServerToken(home, "b55");
    const blocking = blockingRunner<Awaited<ReturnType<NonNullable<A2aServerDeps["agentRunner"]>>>>(() => ({
      taskId: "t", contextId: "c", text: "好", textChars: 1,
      toolCalls: [], proposals: [], spentUsd: null, error: "",
    }));
    const handle = await startA2aServer(home, {
      port: 0,
      deps: { agentRunner: async () => blocking.runner() },
    });
    const base = `http://127.0.0.1:${handle.port}/`;
    const post = (contextId: string): Promise<Response> => fetch(base, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${plaintext}` },
      body: JSON.stringify({
        jsonrpc: "2.0", id: contextId, method: "message/send",
        params: {
          message: {
            role: "user", messageId: `msg-${contextId}`, contextId,
            parts: [{ kind: "text", text: "你好" }],
          },
        },
      }),
    });
    try {
      const first = post("ctx-1");
      await waitFor("a2a runner entered", blocking.entered);
      const busy = await post("ctx-1");
      expect(busy.status).toBe(409);
      expect(await busy.text()).toContain("正忙");
      const limited = await post("ctx-2");
      expect(limited.status).toBe(429);
      expect(await limited.text()).toContain("NYRA_LIMIT_A2A_CONCURRENT_RUNS");
      blocking.release();
      const firstRes = await first;
      expect(firstRes.status).toBe(200);
      await firstRes.text();
    } finally {
      blocking.release();
      handle.server.close();
      await handle.closed;
    }
  });
  rmSync(home, { recursive: true, force: true });
}, 30000);

test("Batch55.test_acp_concurrent_turns", async () => {
  const home = tmpHome("nyra-b55-acp-");
  const wd = tmpHome("nyra-b55-acp-wd-");
  await withEnv({ NYRA_LIMIT_ACP_CONCURRENT_TURNS: "1" }, async () => {
    const blocking = blockingRunner<AcpRunResult>(() => ({
      sessionId: "s", stopReason: "end_turn", text: "好", textChars: 1,
      toolCalls: [], proposals: [], spentUsd: null, usage: null, error: "",
    }));
    const lines: Record<string, unknown>[] = [];
    const server = new AcpServer(home, {
      emit: (l) => lines.push(JSON.parse(l) as Record<string, unknown>),
      deps: { agentRunner: async () => blocking.runner() },
    });
    const send = (msg: unknown): Promise<void> => server.handleLine(JSON.stringify(msg));
    try {
      await send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } });
      await send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: wd } });
      await send({ jsonrpc: "2.0", id: 3, method: "session/new", params: { cwd: wd } });
      const sidOf = (id: number): string =>
        String((lines.find((l) => l.id === id)?.result as Record<string, unknown>)?.sessionId ?? "");
      const prompt = (id: number, sessionId: string): Promise<void> => send({
        jsonrpc: "2.0", id, method: "session/prompt",
        params: { sessionId, prompt: [{ type: "text", text: "你好" }] },
      });
      await prompt(4, sidOf(2));
      await waitFor("acp runner entered", blocking.entered);
      await prompt(5, sidOf(3));
      const err = lines.find((l) => l.id === 5)?.error as { code: number; message: string } | undefined;
      expect(err?.code).toBe(-32000);
      expect(err?.message).toContain("NYRA_LIMIT_ACP_CONCURRENT_TURNS");
      blocking.release();
      await server.drain();
    } finally {
      blocking.release();
    }
  });
  rmSync(home, { recursive: true, force: true });
  rmSync(wd, { recursive: true, force: true });
}, 30000);

test("Batch55.test_egress_connection_limit_connect_429", async () => {
  await withEnv({ NYRA_LIMIT_EGRESS_CONNECTIONS: "1" }, async () => {
    const upstream = netServer((s) => { s.on("data", () => { s.write("PONG"); }); });
    await new Promise<void>((r) => { upstream.listen(0, "127.0.0.1", () => r()); });
    const upstreamPort = (upstream.address() as { port: number }).port;
    const gate = new EgressGate({
      resolve: async () => ["93.184.216.34"],
      dial: async () => netConnect(upstreamPort, "127.0.0.1"),
    });
    const url = await gate.listen(0);
    const port = parseInt(new URL(url).port, 10);
    const readUntil = (sock: Socket, needle: string): Promise<string> =>
      new Promise((resolve, reject) => {
        let text = "";
        const timer = setTimeout(() => reject(new Error(`等不到 ${needle}，已收：${text}`)), 10000);
        sock.on("data", (c) => {
          text += c.toString("utf-8");
          if (text.includes(needle)) { clearTimeout(timer); resolve(text); }
        });
        sock.on("close", () => { clearTimeout(timer); resolve(text); });
        sock.on("error", () => { clearTimeout(timer); resolve(text); });
      });
    const first = netConnect(port, "127.0.0.1");
    try {
      const established = readUntil(first, "\r\n\r\n");
      first.write("CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n");
      expect(await established).toContain("200");
      // 隧道占满名额：第二条 CONNECT 原始 429 行 + 文案带 env 名。
      const second = netConnect(port, "127.0.0.1");
      const refused = readUntil(second, "NYRA_LIMIT_EGRESS_CONNECTIONS");
      second.write("CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n");
      const refusedText = await refused;
      expect(refusedText).toContain("429");
      expect(refusedText).toContain("NYRA_LIMIT_EGRESS_CONNECTIONS");
      second.destroy();
    } finally {
      first.destroy();
      await gate.close();
      await new Promise<void>((r) => { upstream.close(() => r()); });
    }
  });
}, 30000);

test("Batch55.test_discovery_replies_rate_limit_silent_drop", async () => {
  await withEnv({ NYRA_LIMIT_DISCOVERY_REPLIES_PER_MIN: "1" }, async () => {
    let bindError: Error | null = null;
    const responder = startDiscoveryResponder({
      name: "b55", httpPort: 8765,
      onError: (err) => { bindError = err; },
    });
    const client = createSocket("udp4");
    const replies: string[] = [];
    client.on("message", (msg) => { replies.push(msg.toString("utf-8")); });
    try {
      await new Promise<void>((r) => { client.bind(0, "127.0.0.1", () => r()); });
      // 等 responder 真正 bind 上；端口被占（并行环境）时跳过断言。
      await waitFor("discovery bind", () => {
        if (bindError) return true;
        try { return responder.address().port === DISCOVERY_PORT; } catch { return false; }
      });
      if (bindError) return;
      // 本沙箱禁 UDP 发送（EPERM）：探一次，禁则跳过（与既有发现
      // 测试同口径，不算通过假证据）。
      const udpBlocked = await new Promise<boolean>((resolvePromise) => {
        client.send("probe", DISCOVERY_PORT, "127.0.0.1", (err) =>
          resolvePromise(err?.code === "EPERM" || err?.message?.includes("EPERM") === true));
        setTimeout(() => resolvePromise(false), 500);
      });
      if (udpBlocked) {
        console.log("跳过 UDP 发现速率测试：本沙箱禁 UDP 发送（EPERM）");
        return;
      }
      const query = Buffer.from(`${DISCOVERY_MAGIC} b55`);
      client.send(query, DISCOVERY_PORT, "127.0.0.1");
      await waitFor("first discovery reply", () => replies.length >= 1);
      client.send(query, DISCOVERY_PORT, "127.0.0.1");
      client.send(query, DISCOVERY_PORT, "127.0.0.1");
      // 超限静默丢弃：等一小段时间确认没有第二包（事件缺席只能这样验）。
      await new Promise((r) => setTimeout(r, 300));
      expect(replies.length).toBe(1);
    } finally {
      client.close();
      responder.close();
    }
  });
}, 30000);

test("Batch55.test_signal_room_limit_and_join_deadline", async () => {
  await withEnv({ NYRA_LIMIT_SIGNAL_ROOMS: "1" }, async () => {
    const server = new VideoSignalingServer({ port: 0 });
    const a = await wsConnect(server.url);
    const b = await wsConnect(server.url);
    const c = await wsConnect(server.url);
    try {
      a.ws.send(JSON.stringify({ type: "join", room: "room-1", from: "alice" }));
      await waitFor("alice joined", () => a.messages.some((m) => m.includes("joined")));
      // join 新房超限 error 帧；进已有房不受影响。
      b.ws.send(JSON.stringify({ type: "join", room: "room-2", from: "bob" }));
      await waitFor("room limit error", () =>
        b.messages.some((m) => m.includes("NYRA_LIMIT_SIGNAL_ROOMS")));
      b.ws.send(JSON.stringify({ type: "join", room: "room-1", from: "bob" }));
      await waitFor("bob joined existing", () => b.messages.some((m) => m.includes("joined")));
      // 未 join 截止：sweep 注入未来时钟，c 被 1008 关掉，a/b 不受影响。
      server.sweep(Date.now() + 6000);
      const cClose = await c.closed;
      expect(cClose.code).toBe(1008);
      expect(c.messages.join("")).toContain("NYRA_LIMIT_SIGNAL_JOIN_MS");
    } finally {
      for (const client of [a, b, c]) { try { client.ws.close(); } catch { /* ignore */ } }
      server.stop();
    }
  });
}, 30000);

test("Batch55.test_sfu_room_limit_role_switch_and_frame_bytes", async () => {
  const home = tmpHome("nyra-b55-sfu-");
  try {
    await withEnv({
      NYRA_LIMIT_SFU_ROOMS: "1",
      NYRA_LIMIT_SFU_FRAME_BYTES: "1024",
    }, async () => {
      const reg = new SfuRegistry(home);
      reg.createRoom({ id: "room-a" });
      expect(() => reg.createRoom({ id: "room-b" })).toThrow("NYRA_LIMIT_SFU_ROOMS");
      // 角色切换绕过回归：说话者满员时听众切说话者被拒。
      for (let i = 0; i < 8; i++) reg.joinRoom("room-a", `speaker-${i}`, "speaker");
      reg.joinRoom("room-a", "listener-0", "listener");
      expect(() => reg.joinRoom("room-a", "listener-0", "speaker")).toThrow("说话者已满");
      // publish payload 上限。
      expect(() => reg.publish("room-a", "speaker-0", "x".repeat(2048)))
        .toThrow("NYRA_LIMIT_SFU_FRAME_BYTES");
      expect(reg.publish("room-a", "speaker-0", "ok").seq).toBe(1);
      // 关房后名额归还。
      reg.closeRoom("room-a");
      expect(reg.createRoom({ id: "room-b" }).id).toBe("room-b");
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch55.test_group_video_room_and_consumer_limits", async () => {
  const home = tmpHome("nyra-b55-gvideo-");
  try {
    const sfu = new SfuRegistry(home);
    sfu.createRoom({ id: "room-a" });
    sfu.joinRoom("room-a", "alice", "speaker");
    sfu.joinRoom("room-a", "carol", "listener");
    sfu.joinRoom("room-a", "dave", "listener");
    sfu.createRoom({ id: "room-b" });
    sfu.joinRoom("room-b", "bob", "speaker");
    await withEnv({
      NYRA_LIMIT_VIDEO_ROOMS: "1",
      NYRA_LIMIT_VIDEO_CONSUMERS: "1",
    }, async () => {
      const video = new VideoRegistry(home);
      video.startProducer("room-a", "alice", "camera");
      expect(() => video.startProducer("room-b", "bob", "camera"))
        .toThrow("NYRA_LIMIT_VIDEO_ROOMS");
      video.subscribe("room-a", "carol", "alice", 2000);
      expect(() => video.subscribe("room-a", "dave", "alice", 2000))
        .toThrow("NYRA_LIMIT_VIDEO_CONSUMERS");
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

class FakeLiveKitRoom implements LiveKitRoomLike {
  remoteParticipants = new Map<string, { identity: string }>();
  private handlers = new Map<string, Array<(...args: never[]) => void>>();
  on(event: string, cb: (...args: never[]) => void): void {
    const list = this.handlers.get(event) ?? [];
    list.push(cb);
    this.handlers.set(event, list);
  }
  private emit(event: string): void {
    for (const cb of this.handlers.get(event) ?? []) cb();
  }
  async connect(): Promise<void> {}
  async disconnect(): Promise<void> {}
  addParticipant(id: string): void {
    this.remoteParticipants.set(id, { identity: id });
    this.emit("participantConnected");
  }
  removeParticipant(id: string): void {
    this.remoteParticipants.delete(id);
    this.emit("participantDisconnected");
  }
}

class FakeLiveKitSession implements LiveKitSessionLike {
  started = false;
  usage: { modelUsage?: never[] } = { modelUsage: [] };
  private handlers = new Map<string, Array<(ev: Record<string, unknown>) => void>>();
  on(event: string, cb: (ev: Record<string, unknown>) => void): void {
    const list = this.handlers.get(event) ?? [];
    list.push(cb);
    this.handlers.set(event, list);
  }
  async start(): Promise<void> { this.started = true; }
  say(): unknown { return {}; }
  interrupt(): unknown { return {}; }
  async close(): Promise<void> {}
}

test("Batch55.test_livekit_concurrent_calls", async () => {
  const home = tmpHome("nyra-b55-livekit-");
  try {
    await withEnv({ NYRA_LIMIT_LIVEKIT_CALLS: "1" }, async () => {
      const config = {
        provider: "deepseek",
        voice: { livekit: { ...DEFAULT_LIVEKIT_VOICE_CONFIG, enabled: true } },
        pricing: {},
      };
      const env = {
        LIVEKIT_URL: "wss://fake.livekit.cloud",
        LIVEKIT_API_KEY: "fake-key",
        LIVEKIT_API_SECRET: "fake-secret",
      };
      const fakePlugins = (): LiveKitPlugins => {
        const fake = { __fake: "plugin" };
        return {
          vad: fake as never, stt: fake as never, llm: fake as never, tts: fake as never,
          summary: {
            vad: "silero", sttProvider: "openai", sttModel: "whisper-1",
            llmProvider: "deepseek", llmModel: "deepseek-chat",
            ttsProvider: "openai", ttsModel: "tts-1", ttsVoice: "alloy",
          },
        };
      };
      const room = new FakeLiveKitRoom();
      const session = new FakeLiveKitSession();
      const deps = {
        createRoom: () => room,
        createSession: () => session,
        mintToken: async () => ({
          token: "fake-jwt", url: env.LIVEKIT_URL,
          room: "nyra-voice-1", identity: "nyra-voice-agent",
        }),
        createPlugins: async () => fakePlugins(),
        onSignal: () => {},
        setTimer: () => 0,
        clearTimer: () => {},
      };
      const first = runLiveKitCall({ home, room: "nyra-voice-1", config, env, deps });
      await waitFor("livekit session started", () => session.started);
      // 第二通并发超限，在建账本前就抛 LiveKitVoiceError。
      await expect(runLiveKitCall({
        home, room: "nyra-voice-2", config, env,
        deps: { ...deps, createRoom: () => new FakeLiveKitRoom(), createSession: () => new FakeLiveKitSession() },
      })).rejects.toThrow("NYRA_LIMIT_LIVEKIT_CALLS");
      room.addParticipant("user-1");
      room.removeParticipant("user-1");
      const summary = await first;
      expect(summary.endReason).toBe("peer_left");
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 30000);

test("Batch55.test_gateway_connection_limit", async () => {
  const home = tmpHome("nyra-b55-gw-conn-");
  const workdir = tmpHome("nyra-b55-gw-conn-wd-");
  await withEnv({
    NYRA_LIMIT_GATEWAY_CONNECTIONS: "4",
    NYRA_LIMIT_GATEWAY_SSE: "32",
    NYRA_LIMIT_GATEWAY_UNAUTH_PER_MIN: "1000",
    NYRA_LIMIT_GATEWAY_REQUESTS_PER_MIN: "1000",
  }, async () => {
    const gw = new Gateway({
      home, workdir, host: "127.0.0.1", port: 0, mode: "full",
      providerFactory: () => fakeProvider([{ content: "好。" }]),
      config: { mcp_enabled: false, fallback_enabled: false },
    });
    const info = await gw.start();
    const base = `http://127.0.0.1:${info.port}`;
    // 第 58 批保活 Response 只钉住 JS 对象：未读 body 的 socket
    // 生命周期仍归 fetch 运行时（GC 回收/放弃 body/连接池），
    // ubuntu CI 满载下仍偶发提前关一条、计数释放、health 得 200。
    // 第 63 批改原始 socket 占位：连接生死由测试显式持有（destroy
    // 前不会被回收），与 fetch body 语义彻底脱钩；请求仍走同一
    // handle 连接闸 + SSE 路由，断言不变。
    const sockets: Socket[] = [];
    try {
      const sid = gw.newSession();
      const openSse = (): Promise<Socket> => new Promise((resolve, reject) => {
        const sock = netConnect(info.port, "127.0.0.1");
        let text = "";
        const timer = setTimeout(() => reject(new Error(`SSE 占位超时，已收：${text}`)), 10000);
        sock.on("data", (c) => {
          text += c.toString("utf-8");
          // 收到 ": connected" 即服务端已计数并进入 SSE 长连接。
          if (text.includes(": connected")) { clearTimeout(timer); resolve(sock); }
        });
        sock.on("error", (err) => { clearTimeout(timer); reject(err); });
        sock.on("connect", () => {
          sock.write(
            `GET /api/sessions/${sid}/events?since=0 HTTP/1.1\r\n` +
            `Host: 127.0.0.1:${info.port}\r\n` +
            `X-Nyra-Token: ${gw.token}\r\n\r\n`,
          );
        });
        sockets.push(sock);
      });
      for (let i = 0; i < 4; i++) {
        const sock = await openSse();
        expect(sock.destroyed).toBe(false);
      }
      // 守卫：强制 GC 后占位连接仍占满名额（第 58 批 GC 守卫保留）。
      Bun.gc(true);
      await new Promise((r) => setTimeout(r, 200));
      expect(sockets.length).toBe(4);
      expect(sockets.every((s) => !s.destroyed)).toBe(true);
      const limited = await fetch(`${base}/api/health`);
      expect(limited.status).toBe(429);
      expect(limited.headers.get("retry-after")).toBe("60");
      expect(await limited.text()).toContain("NYRA_LIMIT_GATEWAY_CONNECTIONS");
      // 释放一条占位后名额回收，health 恢复 200（证明 429 确由
      // 占满触发、计数释放路径没卡死）。
      sockets[0]!.destroy();
      await waitFor("gateway connection slot released", () => sockets[0]!.destroyed);
      let healthStatus = 0;
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        healthStatus = (await fetch(`${base}/api/health`)).status;
        if (healthStatus === 200) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(healthStatus).toBe(200);
    } finally {
      for (const sock of sockets) sock.destroy();
      await gw.stop();
    }
  });
  rmSync(home, { recursive: true, force: true });
  rmSync(workdir, { recursive: true, force: true });
}, 30000);

test("Batch55.test_agui_a2a_request_rate_before_body", async () => {
  const aguiHome = tmpHome("nyra-b55-agui-rate-");
  const a2aHome = tmpHome("nyra-b55-a2a-rate-");
  try {
    await withEnv({ NYRA_LIMIT_AGUI_REQUESTS_PER_MIN: "1" }, async () => {
      setAguiServerEnabled(aguiHome, true);
      const handle = await startAguiServer(aguiHome, { port: 0 });
      try {
        const base = `http://127.0.0.1:${handle.port}/`;
        expect((await fetch(base)).status).toBe(200);
        const limited = await fetch(base);
        expect(limited.status).toBe(429);
        expect(await limited.text()).toContain("NYRA_LIMIT_AGUI_REQUESTS_PER_MIN");
      } finally {
        handle.server.close();
        await handle.closed;
      }
    });
    await withEnv({ NYRA_LIMIT_A2A_REQUESTS_PER_MIN: "1" }, async () => {
      setA2aServerEnabled(a2aHome, true);
      const handle = await startA2aServer(a2aHome, { port: 0 });
      try {
        const base = `http://127.0.0.1:${handle.port}/.well-known/agent.json`;
        expect((await fetch(base)).status).toBe(200);
        const limited = await fetch(base);
        expect(limited.status).toBe(429);
        expect(await limited.text()).toContain("NYRA_LIMIT_A2A_REQUESTS_PER_MIN");
      } finally {
        handle.server.close();
        await handle.closed;
      }
    });
  } finally {
    rmSync(aguiHome, { recursive: true, force: true });
    rmSync(a2aHome, { recursive: true, force: true });
  }
}, 30000);
