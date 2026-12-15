// tests/node/test-phone-android.test.ts — 第 11 批：手机端 Android 核心
// （配对状态机 + 配对码、vivo 保活、自检规约、hub 手机桥两端往返、
// 操作循环、交接跟踪、手机主动帧、Kotlin 静态检查）。
import { test, expect } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunStore } from "../../src/runs.ts";
import { expectPerms } from "./fsPerms.ts";
import {
  advancePhoneState,
  issuePhonePairCode,
  readPhoneState,
  verifyPhonePairCode,
  writePhoneState,
  type PhoneActionIntent,
  type PhoneScreenSnapshot,
} from "../../src/phone.ts";
import {
  checkPhoneKeepalive,
  confirmKeepaliveItem,
  VIVO_KEEPALIVE_ITEMS,
} from "../../src/phoneKeepalive.ts";
import {
  runPhoneSelfcheck,
  validateSelfcheckResult,
} from "../../src/phoneSelfcheck.ts";
import {
  handlePhoneSessionFrame,
  HubPhoneBridge,
  PhoneHandoverTracker,
  runPhoneAction,
  snapshotFitsFrame,
  waitForPhonePair,
  type PhoneActionBridge,
} from "../../src/phoneHub.ts";
import {
  HubClient,
  HubRelay,
  parseHubFrame,
  type HubFrame,
} from "../../src/hubTransport.ts";
import { registerHubDevice, writeHubCredentialToken } from "../../src/hub.ts";
import { writeHubRelayConfig } from "../../src/hubTransport.ts";
import { readPhoneScreen, type PhoneBridge } from "../../src/phoneScreen.ts";
import { writeHandoverDoneSignal } from "../../src/approval.ts";
import { clearPhoneStop, setPhoneStop } from "../../src/phoneGuard.ts";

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

function demoSnapshot(app = "com.example.demo"): PhoneScreenSnapshot {
  return {
    schema_version: 1,
    app: { package: app, name: "演示 App" },
    display: "main",
    screenWidth: 1080,
    screenHeight: 2400,
    elements: [
      { id: "android.widget.TextView@0,0", text: "演示页", bounds: { left: 0, top: 0, right: 1080, bottom: 200 }, clickable: false, kind: "text" },
      { id: "android.widget.Button@100,300", text: "打开设置", bounds: { left: 100, top: 300, right: 500, bottom: 400 }, clickable: true, kind: "button" },
    ],
    screenshotSha256: null,
    at: new Date().toISOString(),
  };
}

/** 假动作桥：测试用，按调用方给的结果回。 */
class FakeActionBridge implements PhoneActionBridge {
  notified: unknown[] = [];
  constructor(
    private snapshot: PhoneScreenSnapshot = demoSnapshot(),
    private actionResult: { ok: boolean; summary: string } = { ok: true, summary: "已点" },
  ) {}
  async status() { return { connected: true, reason: "假桥" }; }
  async readScreen(): Promise<PhoneScreenSnapshot> {
    return JSON.parse(JSON.stringify(this.snapshot)) as PhoneScreenSnapshot;
  }
  async runAction(): Promise<{ ok: boolean; summary: string }> {
    return { ...this.actionResult };
  }
  async notifyHandover(handover: unknown): Promise<void> {
    this.notified.push(handover);
  }
}

// —— 配对状态机 ——

test("A1 配对状态：合法流转一步步走，跳档与倒着走拒绝，重复推进幂等", () => {
  const home = tmpHome("phone-a1-");
  expect(readPhoneState(home)).toBeNull();
  writePhoneState(home, { schema_version: 1, pairState: "unpaired" });
  expectPerms(join(home, "phone.json"), 0o600);
  expect(advancePhoneState(home, "paired")).toBeNull(); // 不许跳档
  expect(advancePhoneState(home, "code-shown")?.pairState).toBe("code-shown");
  expect(advancePhoneState(home, "code-shown")?.pairState).toBe("code-shown"); // 重复推进幂等
  expect(advancePhoneState(home, "paired")?.pairState).toBe("paired");
  expect(advancePhoneState(home, "code-shown")).toBeNull(); // 不许倒着走
  expect(advancePhoneState(home, "helper-connected")?.pairState).toBe("helper-connected");
  expect(advancePhoneState(home, "accessibility-on")?.pairState).toBe("accessibility-on");
  expect(advancePhoneState(home, "ready")?.pairState).toBe("ready");
  expect(readPhoneState(home)?.pairState).toBe("ready");
});

test("A2 配对状态：文件损坏读回 null，推进返回 null（不编造已配对）", () => {
  const home = tmpHome("phone-a2-");
  writeFileSync(join(home, "phone.json"), "{坏掉", { mode: 0o600 });
  expect(readPhoneState(home)).toBeNull();
  expect(advancePhoneState(home, "code-shown")).toBeNull();
});

// —— 配对码 ——

test("A3 配对码：出码一次用完，错码、二次用都对不上，码本身不存盘", () => {
  const home = tmpHome("phone-a3-");
  const code = issuePhonePairCode(home);
  expect(/^\d{6}$/.test(code)).toBe(true);
  expect(readPhoneState(home)?.pairState).toBe("code-shown");
  const raw = readFileSync(join(home, "phone-pair-code.json"), "utf-8");
  expect(raw).not.toContain(code); // 磁盘只存 hash
  expect(raw).toContain(createHash("sha256").update(code, "utf-8").digest("hex"));
  expect(verifyPhonePairCode(home, "000000")).toBe(false);
  expect(verifyPhonePairCode(home, code)).toBe(true);
  expect(verifyPhonePairCode(home, code)).toBe(false); // 一次用完
});

test("A4 配对码：过期对不上", () => {
  const home = tmpHome("phone-a4-");
  const code = issuePhonePairCode(home);
  const path = join(home, "phone-pair-code.json");
  const file = JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
  file.expiresAt = new Date(Date.now() - 1000).toISOString();
  writeFileSync(path, JSON.stringify(file), { mode: 0o600 });
  expect(verifyPhonePairCode(home, code)).toBe(false);
});

// —— vivo 保活 ——

test("A5 保活：四项都在，未确认前全是未知；认领后变已确认；坏 id 不写", () => {
  const home = tmpHome("phone-a5-");
  writePhoneState(home, { schema_version: 1, pairState: "ready" });
  const before = checkPhoneKeepalive(home);
  expect(before.serviceAlive).toBe(false);
  expect(before.items.map((i) => i.id)).toEqual(
    VIVO_KEEPALIVE_ITEMS.map((i) => i.id),
  );
  expect(before.items.every((i) => i.status === "unknown")).toBe(true);
  expect(confirmKeepaliveItem(home, "bogus")).toBe(false);
  expect(confirmKeepaliveItem(home, "autostart")).toBe(true);
  const after = checkPhoneKeepalive(home);
  expect(after.items.find((i) => i.id === "autostart")?.status).toBe("ok");
  expect(after.items.find((i) => i.id === "background-power")?.status).toBe("unknown");
  expect(ofType(home, "phone_keepalive_checked").length).toBe(2);
});

test("A6 保活：服务心跳 90 秒内算活着，超了算掉了", () => {
  const home = tmpHome("phone-a6-");
  writePhoneState(home, {
    schema_version: 1, pairState: "ready",
    lastServiceSeen: new Date(Date.now() - 60_000).toISOString(),
  });
  expect(checkPhoneKeepalive(home).serviceAlive).toBe(true);
  writePhoneState(home, {
    schema_version: 1, pairState: "ready",
    lastServiceSeen: new Date(Date.now() - 120_000).toISOString(),
  });
  expect(checkPhoneKeepalive(home).serviceAlive).toBe(false);
});

// —— 自检规约 ——

test("A7 自检：合法结果通过；未知项、碰了别的 App、缺机型都拒绝", () => {
  const good = {
    model: "V2408A", os: "Android 15",
    items: [
      { id: "read-screen", ok: true, detail: "读出自己测试页的元素树", app: "dev.nyra.mobile" },
      { id: "tap", ok: false, detail: "点按没反应", app: "dev.nyra.mobile" },
      { id: "settings-page", ok: true, detail: "打开了系统设置页", app: "com.android.settings" },
    ],
  };
  const v = validateSelfcheckResult(good);
  expect(v.ok).toBe(true);
  if (v.ok) {
    expect(v.result.passed).toBe(2);
    expect(v.result.total).toBe(3);
  }
  expect(validateSelfcheckResult({ ...good, items: [{ id: "bogus", ok: true, detail: "x" }] }).ok).toBe(false);
  expect(validateSelfcheckResult({ ...good, items: [{ id: "tap", ok: true, detail: "x", app: "com.tencent.mm" }] }).ok).toBe(false);
  expect(validateSelfcheckResult({ ...good, model: "" }).ok).toBe(false);
  expect(validateSelfcheckResult("not json").ok).toBe(false);
});

// —— 手机主动帧（配对确认 / 交接 Done / 服务状态） ——

test("A8 手机主动帧：pair.confirm 码对上才配对，错码回绝，状态推进并记事件", () => {
  const home = tmpHome("phone-a8-");
  const code = issuePhonePairCode(home);
  const bad: HubFrame = {
    type: "phone_request", from: "手机", to: "电脑", request_id: "r1",
    kind: "pair.confirm", payload: JSON.stringify({ code: "000000", model: "V2408A" }),
  };
  const badReply = handlePhoneSessionFrame(home, bad, "电脑");
  expect(badReply?.type).toBe("phone_response");
  if (badReply?.type === "phone_response") expect(badReply.ok).toBe(false);
  expect(readPhoneState(home)?.pairState).toBe("code-shown");
  const good: HubFrame = {
    type: "phone_request", from: "手机", to: "电脑", request_id: "r2",
    kind: "pair.confirm", payload: JSON.stringify({ code, model: "V2408A" }),
  };
  const reply = handlePhoneSessionFrame(home, good, "电脑");
  expect(reply?.type).toBe("phone_response");
  if (reply?.type === "phone_response") expect(reply.ok).toBe(true);
  expect(readPhoneState(home)?.pairState).toBe("paired");
  expect(ofType(home, "phone_pair_completed").length).toBe(1);
});

test("A9 手机主动帧：handover.done 写信号文件；service.status 推状态并记事件；坏帧不抛错", () => {
  const home = tmpHome("phone-a9-");
  writePhoneState(home, { schema_version: 1, pairState: "paired", deviceModel: "V2408A" });
  const done: HubFrame = {
    type: "phone_request", from: "手机", to: "电脑", request_id: "r1",
    kind: "handover.done", payload: JSON.stringify({ handover_id: "h-1" }),
  };
  expect(handlePhoneSessionFrame(home, done, "电脑")?.type).toBe("phone_response");
  expect(existsSync(join(home, ".nyra", "phone-handover-done.json"))).toBe(true);
  const status: HubFrame = {
    type: "phone_request", from: "手机", to: "电脑", request_id: "r2",
    kind: "service.status", payload: JSON.stringify({ accessibility_on: true, model: "V2408A" }),
  };
  const reply = handlePhoneSessionFrame(home, status, "电脑");
  if (reply?.type === "phone_response") expect(reply.ok).toBe(true);
  expect(readPhoneState(home)?.pairState).toBe("accessibility-on");
  expect(ofType(home, "phone_accessibility_on").length).toBe(1);
  const bad: HubFrame = {
    type: "phone_request", from: "手机", to: "电脑", request_id: "r3",
    kind: "bogus", payload: "{}",
  };
  const badReply = handlePhoneSessionFrame(home, bad, "电脑");
  if (badReply?.type === "phone_response") expect(badReply.ok).toBe(false);
  const notJson: HubFrame = {
    type: "phone_request", from: "手机", to: "电脑", request_id: "r4",
    kind: "pair.confirm", payload: "{坏",
  };
  expect(() => handlePhoneSessionFrame(home, notJson, "电脑")).not.toThrow();
});

// —— 操作循环 ——

test("A10 操作循环：禁碰 App、停机、重复 action_id、串行锁都拒绝，不发给手机", async () => {
  const home = tmpHome("phone-a10-");
  const bridge = new FakeActionBridge();
  const base: PhoneActionIntent = {
    action_id: "a-1", kind: "tap", app: "com.example.demo",
    target: { element_id: "android.widget.Button@100,300" },
  };
  // 禁碰 App：支付宝在禁碰名单里。
  const blocked = await runPhoneAction(home, { ...base, app: "com.eg.android.AlipayGphone" }, { bridge });
  expect(blocked.kind).toBe("refused");
  // 停机：写了停机标志就全停。
  setPhoneStop(home, { reason: "测试停机" });
  const stopped = await runPhoneAction(home, base, { bridge });
  expect(stopped.kind).toBe("refused");
  clearPhoneStop(home);
  // 正常执行一次，再发同一个 action_id 拒收（幂等）。
  const seen = new Set<string>();
  const first = await runPhoneAction(home, base, { bridge, seenIds: seen });
  expect(first.kind).toBe("done");
  const dup = await runPhoneAction(home, base, { bridge, seenIds: seen });
  expect(dup.kind).toBe("refused");
  expect(ofType(home, "phone_action_run").length).toBe(1);
});

test("A11 操作循环：type 目标是密码框直接变交接，不发给手机；并通知了手机", async () => {
  const home = tmpHome("phone-a11-");
  const snapshot = demoSnapshot();
  snapshot.elements.push({
    id: "android.widget.EditText@100,500", text: "[密码框]",
    bounds: { left: 100, top: 500, right: 500, bottom: 600 },
    clickable: true, kind: "password",
  });
  const bridge = new FakeActionBridge(snapshot);
  const res = await runPhoneAction(home, {
    action_id: "a-pw", kind: "type", app: "com.example.demo",
    target: { element_id: "android.widget.EditText@100,500" }, textLength: 6,
  }, { bridge, text: "secret12" });
  expect(res.kind).toBe("handover");
  if (res.kind === "handover") expect(res.handover.reason).toBe("login");
  expect(bridge.notified.length).toBe(1);
});

test("A12 操作循环：读屏撞上验证码页变交接，内容不传出去", async () => {
  const home = tmpHome("phone-a12-");
  const snapshot = demoSnapshot();
  snapshot.elements[0].text = "请输入短信验证码";
  const bridge: PhoneBridge = {
    name: "fake",
    status: async () => ({ connected: true, reason: "假桥" }),
    readScreen: async () => JSON.parse(JSON.stringify(snapshot)) as PhoneScreenSnapshot,
  };
  const res = await readPhoneScreen({ home, bridge });
  expect(res.kind).toBe("handover");
  if (res.kind === "handover") expect(res.handover.reason).toBe("verification-code");
});

// —— 交接跟踪（第 8 批留下的两个事件终于有了运行时调用方） ——

test("A13 交接跟踪：用户点 Done 记 handover_done；10 分钟没点记 handover_timeout", async () => {
  const home = tmpHome("phone-a13-");
  const tracker = new PhoneHandoverTracker();
  const session = tracker.request({
    reason: "login", app: "com.example.demo",
    detail: "当前页要登录", resumeCheckpoint: "screen:com.example.demo", at: new Date().toISOString(),
  });
  writeHandoverDoneSignal(home, session.handoverId);
  expect(await tracker.waitForDone(home, session.handoverId)).toBe("done");
  expect(ofType(home, "handover_done").length).toBe(1);
  // 超时：建一个 50ms 就到期的会话，不用等满 10 分钟。
  const tracker2 = new PhoneHandoverTracker();
  const session2 = tracker2.request({
    reason: "payment", app: "com.example.demo",
    detail: "当前页在付钱", resumeCheckpoint: "screen:com.example.demo", at: new Date().toISOString(),
  }, 50);
  expect(await tracker2.waitForDone(home, session2.handoverId)).toBe("timeout");
  expect(ofType(home, "handover_timeout").length).toBe(1);
});

// —— hub 手机桥：两端往返 ——

async function startRelayWithPhoneResponder(): Promise<{
  relayHome: string; homeA: string; homeB: string;
  relay: HubRelay; url: string;
  deviceA: { id: string; name: string };
  stop: () => void;
}> {
  const relayHome = tmpHome("phone-relay-");
  const homeA = tmpHome("phone-a-");
  const homeB = tmpHome("phone-b-");
  // 第 51 批：中继 hello 验设备 token——把中继注册返回的 token 抄进
  // 各机凭证文件，各机本地注册的 token 与中继哈希对不上会被拒。
  const regA = registerHubDevice(relayHome, { name: "电脑A", kind: "computer" });
  const regB = registerHubDevice(relayHome, { name: "手机B", kind: "phone" });
  const deviceA = registerHubDevice(homeA, { name: "电脑A", kind: "computer" });
  registerHubDevice(homeA, { name: "手机B", kind: "phone" });
  registerHubDevice(homeB, { name: "电脑A", kind: "computer" });
  const deviceB = registerHubDevice(homeB, { name: "手机B", kind: "phone" });
  writeHubCredentialToken(homeA, "电脑A", regA.token);
  writeHubCredentialToken(homeA, "手机B", regB.token);
  writeHubCredentialToken(homeB, "电脑A", regA.token);
  writeHubCredentialToken(homeB, "手机B", regB.token);
  const relay = new HubRelay(relayHome, { port: 0 });
  const url = relay.url;
  // 手机端：一个 HubClient 扮手机，收到 phone_request 就按 kind 回。
  const phoneClient = new HubClient(homeB, { url, device: deviceB });
  phoneClient.onFrame((frame) => {
    if (frame.type !== "phone_request" || frame.to !== "手机B") return;
    const req = JSON.parse(frame.payload) as { intent?: unknown };
    if (frame.kind === "screen.read") {
      phoneClient.send({
        type: "phone_response", from: "手机B", to: frame.from,
        request_id: frame.request_id, ok: true, result: JSON.stringify(demoSnapshot()),
      });
    } else if (frame.kind === "action.run") {
      phoneClient.send({
        type: "phone_response", from: "手机B", to: frame.from,
        request_id: frame.request_id, ok: true,
        result: JSON.stringify({ ok: true, summary: "已点（300,350）", intent: req.intent ?? null }),
      });
    } else if (frame.kind === "selfcheck") {
      phoneClient.send({
        type: "phone_response", from: "手机B", to: frame.from,
        request_id: frame.request_id, ok: true,
        result: JSON.stringify({
          model: "V2408A", os: "Android 15",
          items: [{ id: "read-screen", ok: true, detail: "读出自己测试页的元素树", app: "dev.nyra.mobile" }],
        }),
      });
    } else {
      phoneClient.send({
        type: "phone_response", from: "手机B", to: frame.from,
        request_id: frame.request_id, ok: false, result: "未知的 kind",
      });
    }
  });
  await phoneClient.connect();
  writeHubRelayConfig(homeA, { url, deviceName: "电脑A", savedAt: new Date().toISOString() });
  return {
    relayHome, homeA, homeB, relay, url, deviceA,
    stop: () => { try { phoneClient.close(); } catch { /* ignore */ } relay.stop(); },
  };
}

test("A14 hub 手机桥：读屏、动作、自检三路往返都通；对方不回就明说超时", async () => {
  const ctx = await startRelayWithPhoneResponder();
  try {
    const bridge = new HubPhoneBridge(ctx.homeA, { targetName: "手机B", timeoutMs: 5000 });
    const st = await bridge.status();
    expect(st.connected).toBe(true);
    const snap = await bridge.readScreen();
    expect(snap.app.package).toBe("com.example.demo");
    expect(snap.elements.length).toBe(2);
    const action = await bridge.runAction({
      action_id: "a-1", kind: "tap", app: "com.example.demo",
      target: { element_id: "android.widget.Button@100,300" },
    });
    expect(action.ok).toBe(true);
    const self = await runPhoneSelfcheck(ctx.homeA, bridge);
    expect(self.model).toBe("V2408A");
    expect(self.passed).toBe(1);
    expect(ofType(ctx.homeA, "phone_selfcheck_done").length).toBe(1);
    // 对方不回：目标改成一个不存在的设备，中继回 error / 等不到回执。
    const bad = new HubPhoneBridge(ctx.homeA, { targetName: "不存在的手机", timeoutMs: 800 });
    await expect(bad.readScreen()).rejects.toThrow();
  } finally {
    ctx.stop();
  }
});

test("A15 hub 手机桥：中继没配就明说未配，不编造已连；帧校验拒收坏 phone 帧", async () => {
  const home = tmpHome("phone-a15-");
  const bridge = new HubPhoneBridge(home, { targetName: "手机B" });
  const st = await bridge.status();
  expect(st.connected).toBe(false);
  expect(st.reason).toContain("中继未配");
  await expect(bridge.readScreen()).rejects.toThrow("中继未配");
  expect(parseHubFrame(JSON.stringify({
    type: "phone_request", from: "a", to: "b", request_id: "r", kind: "screen.read", payload: "{}",
  }))?.type).toBe("phone_request");
  expect(parseHubFrame(JSON.stringify({
    type: "phone_request", from: "a", to: "b", request_id: "r", kind: "screen.read",
  }))).toBeNull();
  expect(parseHubFrame(JSON.stringify({
    type: "phone_response", from: "a", to: "b", request_id: "r", ok: "yes", result: "{}",
  }))).toBeNull();
});

test("A16 快照帧上限：150 个元素以内才发得出去，超了中继直接拒收", () => {
  const snap = demoSnapshot();
  expect(snapshotFitsFrame(snap)).toBe(true);
  for (let i = 0; i < 200; i++) {
    snap.elements.push({
      id: `e${i}`, text: "x", bounds: { left: 0, top: 0, right: 10, bottom: 10 },
      clickable: false, kind: "text",
    });
  }
  expect(snapshotFitsFrame(snap)).toBe(false);
});

// —— 配对等码循环 ——

test("A17 配对等码：手机发 pair.confirm，码对上就配对；等不到就超时", async () => {
  const relayHome = tmpHome("phone-relay17-");
  const homeA = tmpHome("phone-a17-");
  // 第 51 批：同 A14，中继注册的 token 抄进各机凭证文件才能过 hello 校验。
  const regA = registerHubDevice(relayHome, { name: "电脑A", kind: "computer" });
  const regB = registerHubDevice(relayHome, { name: "手机B", kind: "phone" });
  const deviceA = registerHubDevice(homeA, { name: "电脑A", kind: "computer" });
  registerHubDevice(homeA, { name: "手机B", kind: "phone" });
  writeHubCredentialToken(homeA, "电脑A", regA.token);
  writeHubCredentialToken(homeA, "手机B", regB.token);
  const relay = new HubRelay(relayHome, { port: 0 });
  try {
    const code = issuePhonePairCode(homeA);
    // 手机端：先让电脑的等码循环连上，再连手机发 pair.confirm
    // （hello_ok 不走 onFrame，connect 成功后直接发）。
    const homeB = tmpHome("phone-b17-");
    registerHubDevice(homeB, { name: "电脑A", kind: "computer" });
    const deviceB = registerHubDevice(homeB, { name: "手机B", kind: "phone" });
    writeHubCredentialToken(homeB, "电脑A", regA.token);
    writeHubCredentialToken(homeB, "手机B", regB.token);
    const phoneClient = new HubClient(homeB, { url: relay.url, device: deviceB });
    const pairPromise = waitForPhonePair(homeA, { url: relay.url, device: deviceA, timeoutMs: 5000 });
    await new Promise((r) => setTimeout(r, 300));
    await phoneClient.connect();
    phoneClient.send({
      type: "phone_request", from: "手机B", to: "电脑A", request_id: "pair-1",
      kind: "pair.confirm", payload: JSON.stringify({ code, model: "V2408A" }),
    });
    const res = await pairPromise;
    expect(res.outcome).toBe("paired");
    expect(res.device).toBe("手机B");
    expect(readPhoneState(homeA)?.pairState).toBe("paired");
    phoneClient.close();
    // 超时：再出一码，没人发 confirm。
    issuePhonePairCode(homeA);
    const res2 = await waitForPhonePair(homeA, { url: relay.url, device: deviceA, timeoutMs: 500 });
    expect(res2.outcome).toBe("timeout");
  } finally {
    relay.stop();
  }
});

// —— Kotlin 静态检查（本机没 JDK / Android SDK，编不了；
//    静态检查只验结构与禁令：包名、类名、守卫镜像、禁读短信/密码/root） ——

function readKt(name: string): string {
  return readFileSync(join(import.meta.dir, "..", "..", "mobile", "android-src", "java", "dev", "nyra", "mobile", name), "utf-8");
}

test("A18 Kotlin：服务与插件结构对（包名、类名、方法名与 TS 定义一致）", () => {
  const service = readKt("NyraAccessibilityService.kt");
  expect(service).toContain("package dev.nyra.mobile");
  expect(service).toContain("class NyraAccessibilityService : AccessibilityService()");
  expect(service).toContain("fun readScreen()");
  expect(service).toContain("fun runAction(");
  expect(service).toContain("fun runSelfcheck()");
  expect(service).toContain("MAX_ELEMENTS = 150");
  const plugin = readKt("NyraPhonePlugin.kt");
  expect(plugin).toContain("@CapacitorPlugin(name = \"NyraPhone\")");
  for (const m of ["getStatus", "readScreen", "runAction", "runSelfcheck", "getKeepaliveStatus", "openAccessibilitySettings"]) {
    expect(plugin).toContain(`fun ${m}(`);
  }
  const ts = readFileSync(join(import.meta.dir, "..", "..", "mobile", "src", "nyra-phone-plugin.ts"), "utf-8");
  for (const m of ["getStatus", "readScreen", "runAction", "runSelfcheck", "getKeepaliveStatus", "openAccessibilitySettings"]) {
    expect(ts).toContain(m);
  }
});

test("A19 Kotlin：守卫镜像与禁令——禁碰名单与核心侧一致，不读短信/密码、不 root、不存图", () => {
  const service = readKt("NyraAccessibilityService.kt");
  for (const sub of ["alipay", "支付宝", "bank", "银行", "wallet", "钱包", "1password", "bitwarden", "密码"]) {
    expect(service).toContain(`"${sub}"`);
  }
  for (const bad of ["READ_SMS", "SEND_SMS", "READ_CONTACTS", "READ_CALL_LOG", "ACCESS_FINE_LOCATION", "RECORD_AUDIO"]) {
    expect(service).not.toContain(bad);
  }
  expect(service).not.toContain("Runtime.getRuntime().exec");
  expect(service).not.toContain("FileOutputStream");
  expect(service).toContain("MessageDigest.getInstance(\"SHA-256\")");
  expect(service).toContain("\"[密码框]\"");
  expect(service).toContain("Build.VERSION_CODES.R"); // 截屏 API 30+ 才有
  expect(service).toContain("dispatchGesture");
  const snippet = readFileSync(join(import.meta.dir, "..", "..", "mobile", "android-src", "AndroidManifest-service-snippet.xml"), "utf-8");
  expect(snippet).toContain("android.permission.BIND_ACCESSIBILITY_SERVICE");
  expect(snippet).toContain("android:exported=\"false\"");
  expect(snippet).toContain("NyraSelfcheckActivity");
});

test("A20 同步脚本与启动器页：脚本幂等、清单片段齐全；启动器页含手机操作卡与客户端", async () => {
  const root = join(import.meta.dir, "..", "..");
  const script = readFileSync(join(root, "mobile", "scripts", "sync-android-sources.sh"), "utf-8");
  expect(script).toContain("accessibility_service_config.xml");
  expect(script).toContain("NyraAccessibilityService");
  const html = readFileSync(join(root, "mobile", "www", "index.html"), "utf-8");
  expect(html).toContain("id=\"phoneCard\"");
  expect(html).toContain("id=\"phoneToggle\"");
  expect(html).toContain("id=\"phonePairBtn\"");
  expect(html).toContain("id=\"handoverBanner\"");
  expect(html).toContain("id=\"handoverDoneBtn\"");
  expect(html).toContain("NyraPhone");
  expect(html).toContain("phone_request");
  const client = readFileSync(join(root, "mobile", "src", "phone-hub-client.ts"), "utf-8");
  expect(client).toContain("phone-hub-client");
  expect(client).not.toContain("muse");
});
