// tests/node/test-hub-transport.test.ts — 第 10 批：hub WebSocket 传输层
// （中继 + 客户端 + 会话）：帧校验、中继配置、两端往返（任务发过去、
// 对端记账、做完结果回传；审批请求发过去、决定回传）、对方不在线、
// 中继连不上、重启不重发、CLI 新子命令的错用法。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunStore } from "../../src/runs.ts";
import { expectPerms } from "./fsPerms.ts";
import {
  applyHubTaskResult,
  createHubTask,
  decideHubApproval,
  readHubApprovals,
  readHubDevices,
  readHubTasks,
  registerHubDevice,
  requestHubApproval,
  writeHubCredentialToken,
} from "../../src/hub.ts";
import {
  HUB_DEFAULT_PORT,
  HubRelay,
  HubSession,
  encodeHubFrame,
  parseHubFrame,
  readHubRelayConfig,
  sendHubTaskOnce,
  writeHubRelayConfig,
  type HubFrame,
} from "../../src/hubTransport.ts";
import { handleHub } from "../../src/hubCli.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function collectEvents(home: string): Record<string, unknown>[] {
  const store = new RunStore(join(home, "runs"));
  const out: Record<string, unknown>[] = [];
  for (const s of store.list()) out.push(...store.readEvents(s.run_id));
  return out;
}

function ofType(home: string, type: string): Record<string, unknown>[] {
  return collectEvents(home).filter((e) => e.type === type);
}

async function waitFor(label: string, cond: () => boolean, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`等不到：${label}`);
}

// —— 帧协议 ——

test("T1 帧校验：合法的 task 帧能解析；未知类型、坏 JSON、缺字段、超长都拒绝", () => {
  const good: HubFrame = {
    type: "task", from: "dev-a", to: "dev-b", task_id: "t1",
    conversation_id: "c1", turn_id: "turn-1", text: "帮我看看",
    start_app: null, created_at: new Date().toISOString(),
  };
  const parsed = parseHubFrame(JSON.stringify(good));
  expect(parsed?.type).toBe("task");
  if (parsed?.type === "task") expect(parsed.text).toBe("帮我看看");
  expect(parseHubFrame(JSON.stringify({ type: "bogus", from: "a" }))).toBeNull();
  expect(parseHubFrame("{not json")).toBeNull();
  expect(parseHubFrame(JSON.stringify({ type: "task", from: "a" }))).toBeNull();
  expect(parseHubFrame("x".repeat(64 * 1024 + 1))).toBeNull();
  expect(parseHubFrame("")).toBeNull();
  expect(() => encodeHubFrame({ ...good, text: "y".repeat(70 * 1024) })).toThrow("64 KiB");
});

test("T2 帧校验：ping/pong/error/hello_ok 的字段不对也拒绝", () => {
  expect(parseHubFrame(JSON.stringify({ type: "ping", from: "dev-a" }))?.type).toBe("ping");
  expect(parseHubFrame(JSON.stringify({ type: "ping", from: "" }))).toBeNull();
  expect(parseHubFrame(JSON.stringify({ type: "pong", from: "dev-a" }))).toBeNull();
  expect(parseHubFrame(JSON.stringify({ type: "pong", from: "relay" }))?.type).toBe("pong");
  expect(parseHubFrame(JSON.stringify({ type: "hello_ok", from: "relay", peers: ["dev-a"] }))?.type).toBe("hello_ok");
  expect(parseHubFrame(JSON.stringify({ type: "hello_ok", from: "dev-a", peers: [] }))).toBeNull();
  expect(parseHubFrame(JSON.stringify({ type: "approval_decision", from: "a", to: "b", approval_id: "ap-1", approved: "yes" }))).toBeNull();
});

// —— 中继配置 ——

test("T3 中继配置：写读往返，文件 0600；坏内容读回 null", () => {
  const home = tmpHome("hub-t3-");
  expect(readHubRelayConfig(home)).toBeNull();
  writeHubRelayConfig(home, { url: "ws://127.0.0.1:18790", deviceName: "家里电脑", savedAt: "2026-12-10" });
  expectPerms(join(home, ".nyra", "hub-relay.json"), 0o600);
  expect(readHubRelayConfig(home)?.url).toBe("ws://127.0.0.1:18790");
  expect(readHubRelayConfig(home)?.deviceName).toBe("家里电脑");
});

// —— 两端往返 ——

async function startTwoSessions(): Promise<{
  relayHome: string; homeA: string; homeB: string;
  relay: HubRelay; sessionA: HubSession; sessionB: HubSession;
  deviceA: { id: string; name: string };
  deviceB: { id: string; name: string };
  localA: { id: string; name: string };
  localB: { id: string; name: string };
  localB2: { id: string; name: string };
}> {
  const relayHome = tmpHome("hub-relay-");
  const homeA = tmpHome("hub-a-");
  const homeB = tmpHome("hub-b-");
  // 名字是跨机器共享的键（见 hubTransport.ts 文件头）：三台机器的注册表
  // 里都要有同名的两台设备，各自的 id 不同。
  // 第 51 批：中继 hello 要验设备 token——各机本地注册生成的 token 与
  // 中继注册表里的哈希对不上，须把中继注册返回的 token 抄进各机凭证
  // 文件（模拟把 token 抄到设备上）。接收方（手机B@homeB）还要显式
  // 开 Remote control（默认关），否则入站 task 被拒。
  const regA = registerHubDevice(relayHome, { name: "电脑A", kind: "computer" });
  const regB = registerHubDevice(relayHome, { name: "手机B", kind: "phone" });
  const localA = registerHubDevice(homeA, { name: "电脑A", kind: "computer" });
  const localB = registerHubDevice(homeA, { name: "手机B", kind: "phone" });
  registerHubDevice(homeB, { name: "电脑A", kind: "computer" });
  const localB2 = registerHubDevice(homeB, { name: "手机B", kind: "phone", remoteControl: true });
  writeHubCredentialToken(homeA, "电脑A", regA.token);
  writeHubCredentialToken(homeA, "手机B", regB.token);
  writeHubCredentialToken(homeB, "电脑A", regA.token);
  writeHubCredentialToken(homeB, "手机B", regB.token);
  const relay = new HubRelay(relayHome, { port: 0 });
  const url = relay.url;
  const sessionA = new HubSession(homeA, { url, device: localA, pollMs: 50 });
  const sessionB = new HubSession(homeB, { url, device: localB2, pollMs: 50 });
  await sessionA.start();
  await sessionB.start();
  return { relayHome, homeA, homeB, relay, sessionA, sessionB, deviceA: regA, deviceB: regB, localA, localB, localB2 };
}

test("T4 两端往返：任务发过去对方记账并回执，做完结果回传到请求方", async () => {
  const ctx = await startTwoSessions();
  try {
    expect(ctx.relay.connectedDeviceNames()).toHaveLength(2);
    const task = createHubTask(ctx.homeA, {
      conversationId: "conv-1", turnId: "turn-1", targetDevice: ctx.localB.id, text: "帮我查一下天气",
    });
    const outcome = await sendHubTaskOnce(ctx.homeA, { url: ctx.relay.url, device: ctx.localA, task });
    expect(outcome.delivered).toBe(true);
    // 对端账本里有了这条任务，fromDevice 记的是发送方的名字。
    await waitFor("对端记账", () => readHubTasks(ctx.homeB).some((t) => t.taskId === task.taskId));
    const onB = readHubTasks(ctx.homeB).find((t) => t.taskId === task.taskId);
    expect(onB?.fromDevice).toBe("电脑A");
    expect(onB?.text).toBe("帮我查一下天气");
    // 对端做完，结果回传到请求方账本。
    applyHubTaskResult(ctx.homeB, task.taskId, "done", "今天晴，3°C");
    await waitFor("结果回传", () => {
      const t = readHubTasks(ctx.homeA).find((x) => x.taskId === task.taskId);
      return t?.status === "done" && t.resultSummary === "今天晴，3°C";
    });
    // 事件：发出方记 hub_task_sent（delivered 真），接收方记 hub_task_received（device 是发送方名字）。
    expect(ofType(ctx.homeA, "hub_task_sent")[0]?.delivered).toBe(true);
    expect(ofType(ctx.homeB, "hub_task_received")).toHaveLength(1);
    expect(ofType(ctx.homeB, "hub_task_received")[0]?.device).toBe("电脑A");
    expect(ofType(ctx.homeB, "hub_task_finished")[0]?.status).toBe("done");
  } finally {
    ctx.sessionA.stop();
    ctx.sessionB.stop();
    ctx.relay.stop();
  }
});

test("T5 审批往返：请求发给对方，对方决定后决定回传到提问方", async () => {
  const ctx = await startTwoSessions();
  try {
    const approval = requestHubApproval(ctx.homeA, {
      taskId: "task-1", conversationId: "conv-1", originDevice: ctx.localA.id,
      tool: "http_post", summary: "发个请求", notifyDevice: ctx.localB.id,
    });
    // 对方账本里出现同一张审批卡（同一个 approvalId）。
    await waitFor("对方收到审批", () =>
      readHubApprovals(ctx.homeB).some((a) => a.approvalId === approval.approvalId));
    expect(ofType(ctx.homeA, "hub_approval_sent")).toHaveLength(1);
    expect(ofType(ctx.homeB, "hub_approval_received")).toHaveLength(1);
    expect(ofType(ctx.homeB, "hub_approval_received")[0]?.device).toBe("电脑A");
    // 对方拒绝，决定回传到提问方账本。
    decideHubApproval(ctx.homeB, approval.approvalId, false);
    await waitFor("决定回传", () => {
      const a = readHubApprovals(ctx.homeA).find((x) => x.approvalId === approval.approvalId);
      return a?.status === "denied";
    });
    expect(ofType(ctx.homeA, "hub_approval_decided")[0]?.approved).toBe(false);
  } finally {
    ctx.sessionA.stop();
    ctx.sessionB.stop();
    ctx.relay.stop();
  }
});

test("T6 对方不在线：发任务回 delivered 假，原因写明不在线，任务还留在账本", async () => {
  const ctx = await startTwoSessions();
  try {
    ctx.sessionB.stop();
    await waitFor("中继感知对方下线", () => ctx.relay.connectedDeviceNames().length === 1);
    const task = createHubTask(ctx.homeA, {
      conversationId: "conv-2", turnId: "turn-2", targetDevice: ctx.localB.id, text: "你在吗",
    });
    const outcome = await sendHubTaskOnce(ctx.homeA, { url: ctx.relay.url, device: ctx.localA, task });
    expect(outcome.delivered).toBe(false);
    expect(outcome.reason).toContain("不在线");
    expect(readHubTasks(ctx.homeA).find((t) => t.taskId === task.taskId)?.status).toBe("queued");
    expect(ofType(ctx.homeA, "hub_task_sent")[0]?.delivered).toBe(false);
    expect(readHubDevices(ctx.relayHome).find((d) => d.id === ctx.deviceB.id)?.online).toBe(false);
  } finally {
    ctx.sessionA.stop();
    ctx.relay.stop();
  }
});

test("T7 未注册的设备连不上中继；中继没起时发送也如实失败", async () => {
  const relayHome = tmpHome("hub-t7-relay-");
  const homeA = tmpHome("hub-t7-a-");
  const relay = new HubRelay(relayHome, { port: 0 });
  try {
    const stranger = registerHubDevice(homeA, { name: "陌生设备", kind: "computer" });
    const session = new HubSession(homeA, { url: relay.url, device: stranger, pollMs: 50 });
    await expect(session.start()).rejects.toThrow("未在本机注册");
    // 中继没起：一次发送如实失败，不抛错、不假装发出。
    const task = createHubTask(homeA, {
      conversationId: "conv-3", turnId: "turn-3", targetDevice: stranger.id, text: "测连不上",
    });
    const outcome = await sendHubTaskOnce(homeA, { url: "ws://127.0.0.1:9", device: stranger, task });
    expect(outcome.delivered).toBe(false);
    expect(outcome.reason).toContain("连不上");
  } finally {
    relay.stop();
  }
});

test("T8 重启不重发：启动前已终态的任务，重启会话后不再往回发结果", async () => {
  const ctx = await startTwoSessions();
  try {
    const task = createHubTask(ctx.homeA, {
      conversationId: "conv-4", turnId: "turn-4", targetDevice: ctx.localB.id, text: "重启测试",
    });
    const outcome = await sendHubTaskOnce(ctx.homeA, { url: ctx.relay.url, device: ctx.localA, task });
    expect(outcome.delivered).toBe(true);
    await waitFor("对端记账", () => readHubTasks(ctx.homeB).some((t) => t.taskId === task.taskId));
    applyHubTaskResult(ctx.homeB, task.taskId, "done", "好了");
    await waitFor("结果回传", () =>
      readHubTasks(ctx.homeA).find((x) => x.taskId === task.taskId)?.status === "done");
    const finishedBefore = ofType(ctx.homeA, "hub_task_finished").length;
    // 重启 B 的会话：启动快照里这条已是 done，不应再发一次结果。
    ctx.sessionB.stop();
    const sessionB2 = new HubSession(ctx.homeB, { url: ctx.relay.url, device: ctx.localB2, pollMs: 50 });
    await sessionB2.start();
    await new Promise((r) => setTimeout(r, 600));
    expect(ofType(ctx.homeA, "hub_task_finished")).toHaveLength(finishedBefore);
    sessionB2.stop();
  } finally {
    ctx.sessionA.stop();
    ctx.sessionB.stop();
    ctx.relay.stop();
  }
});

test("T9 中继事件：起中继、对端上下线都记进运行事件", async () => {
  const relayHome = tmpHome("hub-t9-relay-");
  const homeA = tmpHome("hub-t9-a-");
  const regA = registerHubDevice(relayHome, { name: "电脑A", kind: "computer" });
  const relay = new HubRelay(relayHome, { port: 0 });
  try {
    expect(ofType(relayHome, "hub_relay_started")[0]?.port).toBe(relay.port);
    const session = new HubSession(homeA, { url: relay.url, device: regA, pollMs: 50 });
    await session.start();
    expect(ofType(relayHome, "hub_peer_connected")).toHaveLength(1);
    expect(ofType(homeA, "hub_connected")).toHaveLength(1);
    session.stop();
    await waitFor("对端下线事件", () => ofType(relayHome, "hub_peer_disconnected").length === 1);
    expect(existsSync(join(relayHome, ".nyra", "hub-devices.json"))).toBe(true);
  } finally {
    relay.stop();
  }
});

test("T10 默认端口是 18790（与视频信令 18789 错开）", () => {
  expect(HUB_DEFAULT_PORT).toBe(18790);
});

// —— CLI ——

test("T11 CLI：没配中继时 task 只记账本返回 0；send/result/relay/connect 错用法返回 2", async () => {
  const home = tmpHome("hub-t11-");
  registerHubDevice(home, { name: "家里电脑", kind: "computer" });
  // 第 51 批：Remote control 默认关，先派任务被拒（返回 2、不记账本）；
  // 打开后没配中继也只记账本返回 0。
  expect(await handleHub(["task", "@家里电脑", "帮我看看"], home)).toBe(2);
  expect(readHubTasks(home)).toHaveLength(0);
  expect(await handleHub(["remote", "家里电脑", "on"], home)).toBe(0);
  expect(await handleHub(["task", "@家里电脑", "帮我看看"], home)).toBe(0);
  expect(readHubTasks(home)).toHaveLength(1);
  expect(readHubTasks(home)[0].status).toBe("queued");
  expect(await handleHub(["send"], home)).toBe(2);
  expect(await handleHub(["send", "不存在的任务"], home)).toBe(2);
  expect(await handleHub(["result", "不存在的任务", "done", "好了"], home)).toBe(2);
  expect(await handleHub(["result", readHubTasks(home)[0].taskId, "bogus", "好了"], home)).toBe(2);
  expect(await handleHub(["result", readHubTasks(home)[0].taskId, "done", "好了"], home)).toBe(0);
  expect(readHubTasks(home)[0].status).toBe("done");
  expect(await handleHub(["relay", "--port", "0"], home)).toBe(2);
  expect(await handleHub(["relay", "--host", "1.2.3.4"], home)).toBe(2);
  expect(await handleHub(["connect"], home)).toBe(2);
  expect(await handleHub(["connect", "http://127.0.0.1:18790", "--as", "家里电脑"], home)).toBe(2);
});
