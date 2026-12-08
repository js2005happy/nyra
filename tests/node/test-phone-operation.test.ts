// tests/node/test-phone-operation.test.ts — Mika 想法批第 1 批（手机操作的地基）：
// 操作协议、手机守卫、M1 只读读屏、CLI。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PHONE_APP_LOCK_MAX_WAIT_MS,
  PHONE_APP_LOCK_TTL_MS,
  PHONE_PAIR_STATES,
  PhoneAppLock,
  buildPhoneEnvelope,
  readPhoneState,
  validateActionIntent,
  validatePhoneEnvelope,
  validateSnapshot,
  type PhoneScreenSnapshot,
} from "../../src/phone.ts";
import {
  checkPhoneAction,
  checkPhoneRead,
  clearPhoneStop,
  countRecentPhoneActivity,
  isPhoneStopped,
  listPhoneActivity,
  readPhoneGuardConfig,
  recordPhoneActivity,
  setPhoneStop,
  PhoneGuardError,
} from "../../src/phoneGuard.ts";
import {
  FakePhoneBridge,
  NotConnectedPhoneBridge,
  detectHandover,
  formatPhoneScreen,
  readPhoneScreen,
  redactSnapshot,
  PhoneNotConnectedError,
} from "../../src/phoneScreen.ts";
import { handlePhone } from "../../src/phoneCli.ts";
import { RunStore } from "../../src/runs.ts";

function tmpHome(): string {
  return mkdtempSync(join(tmpdir(), "nyra-phone-test-"));
}

function demoSnapshot(app = { package: "com.example.notes", name: "笔记" }, elements?: PhoneScreenSnapshot["elements"]): PhoneScreenSnapshot {
  return {
    schema_version: 1,
    app,
    display: "background",
    screenWidth: 1080,
    screenHeight: 2400,
    elements: elements ?? [
      { id: "e1", text: "我的笔记", bounds: { left: 0, top: 0, right: 1080, bottom: 200 }, clickable: false, kind: "text" },
      { id: "e2", text: "新建笔记", bounds: { left: 100, top: 300, right: 500, bottom: 400 }, clickable: true, kind: "button" },
    ],
    screenshotSha256: null,
    at: "2026-12-08T00:00:00.000Z",
  };
}

// —— 协议：快照校验 ——

test("P1 快照校验：合法通过；坏版本号/越界 bounds/超量元素/坏 kind/坏指纹都拒绝", () => {
  expect(validateSnapshot(demoSnapshot()).ok).toBe(true);
  const badVersion = demoSnapshot(); (badVersion as unknown as Record<string, unknown>).schema_version = 2;
  expect(validateSnapshot(badVersion).ok).toBe(false);
  const oob = demoSnapshot(undefined, [
    { id: "e1", text: "x", bounds: { left: 0, top: 0, right: 2000, bottom: 100 }, clickable: false, kind: "text" },
  ]);
  expect(validateSnapshot(oob).ok).toBe(false);
  const tooMany = demoSnapshot(undefined, Array.from({ length: 501 }, (_, i) => ({
    id: `e${i}`, text: "x", bounds: { left: 0, top: 0, right: 10, bottom: 10 }, clickable: false, kind: "text" as const,
  })));
  expect(validateSnapshot(tooMany).ok).toBe(false);
  const badKind = demoSnapshot(undefined, [
    { id: "e1", text: "x", bounds: { left: 0, top: 0, right: 10, bottom: 10 }, clickable: false, kind: "weird" as never },
  ]);
  expect(validateSnapshot(badKind).ok).toBe(false);
  const badHash = demoSnapshot(); badHash.screenshotSha256 = "xyz";
  expect(validateSnapshot(badHash).ok).toBe(false);
});

// —— 协议：动作意向校验 ——

test("P2 动作意向：tap 须给 target；type 只记长度、带原文就拒绝；坏 key/坏 id/坏方向拒绝", () => {
  expect(validateActionIntent({ action_id: "a1", kind: "tap", app: "com.example.notes", target: { element_id: "e2" } }).ok).toBe(true);
  expect(validateActionIntent({ action_id: "a1", kind: "tap", app: "com.example.notes" }).ok).toBe(false);
  expect(validateActionIntent({ action_id: "a1", kind: "type", app: "com.example.notes", textLength: 5 }).ok).toBe(true);
  const withText = validateActionIntent({ action_id: "a1", kind: "type", app: "com.example.notes", textLength: 5, text: "hello" });
  expect(withText.ok).toBe(false);
  expect(validateActionIntent({ action_id: "a1", kind: "key", app: "com.example.notes", key: "power" }).ok).toBe(false);
  expect(validateActionIntent({ action_id: "a1", kind: "key", app: "com.example.notes", key: "back" }).ok).toBe(true);
  expect(validateActionIntent({ action_id: "a b", kind: "tap", app: "com.example.notes", target: { x: 1, y: 2 } }).ok).toBe(false);
  expect(validateActionIntent({ action_id: "a1", kind: "swipe", app: "com.example.notes", direction: "diagonal" }).ok).toBe(false);
});

// —— 协议：同 App 串行锁 ——

test("P3 串行锁：同 App 一把锁；换 App 先放旧锁；过期自动放", () => {
  expect(PHONE_APP_LOCK_TTL_MS).toBe(5 * 60 * 1000);
  expect(PHONE_APP_LOCK_MAX_WAIT_MS).toBe(3 * 60 * 1000);
  const lock = new PhoneAppLock();
  expect(lock.acquire("com.example.notes", "task-1", 1000).ok).toBe(true);
  expect(lock.acquire("com.example.notes", "task-1", 2000).ok).toBe(true);
  const held = lock.acquire("com.example.notes", "task-2", 2000);
  expect(held.ok).toBe(false);
  if (!held.ok) expect(held.reason).toBe("held-by-other");
  const other = lock.acquire("com.example.other", "task-1", 2000);
  expect(other.ok).toBe(false);
  if (!other.ok) expect(other.reason).toBe("already-holding");
  expect(lock.release("com.example.notes", "task-2")).toBe(false);
  expect(lock.release("com.example.notes", "task-1")).toBe(true);
  expect(lock.acquire("com.example.notes", "task-2", 3000).ok).toBe(true);
  // 持有超过 TTL 没放，下次申请时自动放掉。
  expect(lock.acquire("com.example.notes", "task-3", 3000 + PHONE_APP_LOCK_TTL_MS + 1).ok).toBe(true);
  expect(lock.holder("com.example.notes", 3000 + PHONE_APP_LOCK_TTL_MS + 1)).toBe("task-3");
});

// —— 协议：信封与配对状态 ——

test("P4 信封：拼装与校验往返；坏 type 拒绝；配对状态文件不存在/损坏都返回 null", () => {
  const env = buildPhoneEnvelope("screen.read", { app: "com.example.notes" }, "req-1");
  expect(env.schema_version).toBe(1);
  expect(validatePhoneEnvelope(env).ok).toBe(true);
  expect(validatePhoneEnvelope({ ...env, type: "nope" }).ok).toBe(false);
  const home = tmpHome();
  expect(readPhoneState(home)).toBeNull();
  expect(readPhoneState(null)).toBeNull();
  writeFileSync(join(home, "phone.json"), "{bad json", "utf-8");
  expect(readPhoneState(home)).toBeNull();
  writeFileSync(join(home, "phone.json"), JSON.stringify({ schema_version: 1, pairState: "ready", deviceModel: "V2408A" }), "utf-8");
  expect(readPhoneState(home)?.pairState).toBe("ready");
  expect(PHONE_PAIR_STATES).toContain("ready");
});

// —— 守卫 ——

test("P5 守卫读屏：禁碰 App 与禁碰页拒绝；微信普通页放行", () => {
  const home = tmpHome();
  expect(() => checkPhoneRead(home, { appPackage: "com.eg.android.AlipayGphone", appName: "支付宝" })).toThrow(PhoneGuardError);
  expect(() => checkPhoneRead(home, { appPackage: "com.tencent.mm", appName: "微信", title: "账号与安全" })).toThrow(PhoneGuardError);
  expect(checkPhoneRead(home, { appPackage: "com.tencent.mm", appName: "微信", title: "张三" }).foregroundKnown).toBe(true);
  expect(readPhoneGuardConfig(home).max_actions_per_minute).toBe(60);
});

test("P6 守卫写动作：禁做动作与禁按键拒绝；限流满 60 次拒绝；停机标志拦住读写，解除后恢复", () => {
  const home = tmpHome();
  expect(() => checkPhoneAction(home, { action: "reboot", appPackage: "com.example.notes", appName: "笔记" })).toThrow(PhoneGuardError);
  expect(() => checkPhoneAction(home, { action: "key", appPackage: "com.example.notes", appName: "笔记", key: "power" })).toThrow(PhoneGuardError);
  expect(checkPhoneAction(home, { action: "tap", appPackage: "com.example.notes", appName: "笔记" }).foregroundKnown).toBe(true);
  const now = new Date().toISOString();
  for (let i = 0; i < 60; i++) {
    recordPhoneActivity(home, { time: now, action: "tap", app: "com.example.notes", result: "ok" });
  }
  expect(countRecentPhoneActivity(home)).toBe(60);
  expect(() => checkPhoneAction(home, { action: "tap", appPackage: "com.example.notes", appName: "笔记" })).toThrow("60 次");
  setPhoneStop(home, { reason: "测试停机" });
  expect(isPhoneStopped(home)).toBe(true);
  expect(() => checkPhoneRead(home, { appPackage: "com.example.notes", appName: "笔记" })).toThrow("紧急停止");
  expect(clearPhoneStop(home)).toBe(true);
  expect(isPhoneStopped(home)).toBe(false);
  expect(clearPhoneStop(home)).toBe(false);
});

test("P7 活动账本：往返、坏行跳过、最近的在前", () => {
  const home = tmpHome();
  recordPhoneActivity(home, { time: "2026-12-08T00:00:00.000Z", action: "screen.read", app: "com.example.notes", result: "ok" });
  recordPhoneActivity(home, { time: "2026-12-08T00:01:00.000Z", action: "screen.read", app: "com.example.notes", result: "refused", reason: "禁碰" });
  const raw = readFileSync(join(home, "phone-activity.jsonl"), "utf-8");
  writeFileSync(join(home, "phone-activity.jsonl"), raw + "{bad line}\n", "utf-8");
  const listed = listPhoneActivity(home);
  expect(listed.length).toBe(2);
  expect(listed[0].result).toBe("refused");
  expect(listed[1].result).toBe("ok");
});

// —— 清洗与交接 ——

test("P8 清洗：密码框只报“有个密码框”，验证码与卡号打码、不留原文", () => {
  const snap = demoSnapshot(undefined, [
    { id: "e1", text: "请输入密码", bounds: { left: 0, top: 0, right: 100, bottom: 50 }, clickable: false, kind: "text" },
    { id: "e2", text: "secret123", bounds: { left: 0, top: 60, right: 100, bottom: 110 }, clickable: true, kind: "password" },
    { id: "e3", text: "验证码 123456", bounds: { left: 0, top: 120, right: 200, bottom: 170 }, clickable: false, kind: "text" },
    { id: "e4", text: "卡号 6222 0000 1111 2222", bounds: { left: 0, top: 180, right: 300, bottom: 230 }, clickable: false, kind: "text" },
  ]);
  const { snapshot, redacted } = redactSnapshot(snap);
  expect(snapshot.elements[1].text).toBe("[密码框]");
  expect(snapshot.elements[1].text).not.toContain("secret123");
  expect(snapshot.elements[2].text).not.toContain("123456");
  expect(snapshot.elements[3].text).not.toContain("6222");
  expect(redacted).toContain("password");
  expect(redacted).toContain("verification_code");
  expect(redacted).toContain("payment");
});

test("P9 交接检测：支付优先于验证码、验证码优先于登录；普通页不交接", () => {
  const pay = demoSnapshot(undefined, [
    { id: "e1", text: "去支付 ¥10", bounds: { left: 0, top: 0, right: 100, bottom: 50 }, clickable: true, kind: "button" },
    { id: "e2", text: "验证码 123456", bounds: { left: 0, top: 60, right: 100, bottom: 110 }, clickable: false, kind: "text" },
  ]);
  expect(detectHandover(pay)).toBe("payment");
  const code = demoSnapshot(undefined, [
    { id: "e1", text: "验证码 123456", bounds: { left: 0, top: 0, right: 100, bottom: 50 }, clickable: false, kind: "text" },
  ]);
  expect(detectHandover(code)).toBe("verification-code");
  const login = demoSnapshot(undefined, [
    { id: "e1", text: "请输入密码", bounds: { left: 0, top: 0, right: 100, bottom: 50 }, clickable: false, kind: "text" },
    { id: "e2", text: "", bounds: { left: 0, top: 60, right: 100, bottom: 110 }, clickable: true, kind: "password" },
  ]);
  expect(detectHandover(login)).toBe("login");
  expect(detectHandover(demoSnapshot())).toBeNull();
});

// —— 读屏流程（假桥） ——

test("P10 读屏往返：假桥读屏成功，活动账本与运行事件都留痕", async () => {
  const home = tmpHome();
  const store = new RunStore(join(home, "runs"));
  const state = store.create("读屏", "sess-1", home, "auto", 10);
  const res = await readPhoneScreen({ home, bridge: new FakePhoneBridge(demoSnapshot()), runStore: store, runId: state.run_id });
  expect(res.kind).toBe("screen");
  if (res.kind === "screen") {
    expect(res.snapshot.app.package).toBe("com.example.notes");
    expect(res.snapshot.elements.length).toBe(2);
  }
  expect(listPhoneActivity(home)[0].result).toBe("ok");
  const events = readFileSync(join(home, "runs", state.run_id, "events.jsonl"), "utf-8");
  expect(events).toContain("phone_screen_read");
});

test("P11 读屏交接：支付页不传内容、改发交接请求，事件留痕", async () => {
  const home = tmpHome();
  const store = new RunStore(join(home, "runs"));
  const state = store.create("读屏", "sess-1", home, "auto", 10);
  const pay = demoSnapshot(undefined, [
    { id: "e1", text: "去支付 ¥10", bounds: { left: 0, top: 0, right: 100, bottom: 50 }, clickable: true, kind: "button" },
  ]);
  const res = await readPhoneScreen({ home, bridge: new FakePhoneBridge(pay), runStore: store, runId: state.run_id });
  expect(res.kind).toBe("handover");
  if (res.kind === "handover") {
    expect(res.handover.reason).toBe("payment");
    expect(res.handover.detail).not.toContain("¥10");
  }
  const events = readFileSync(join(home, "runs", state.run_id, "events.jsonl"), "utf-8");
  expect(events).toContain("phone_handover_requested");
  expect(listPhoneActivity(home)[0].reason).toBe("handover:payment");
});

test("P12 读屏守卫拒绝：禁碰 App 的屏不读，拒绝记账本与事件", async () => {
  const home = tmpHome();
  const store = new RunStore(join(home, "runs"));
  const state = store.create("读屏", "sess-1", home, "auto", 10);
  const snap = demoSnapshot({ package: "com.eg.android.AlipayGphone", name: "支付宝" });
  await expect(readPhoneScreen({ home, bridge: new FakePhoneBridge(snap), runStore: store, runId: state.run_id })).rejects.toThrow(PhoneGuardError);
  expect(listPhoneActivity(home)[0].result).toBe("refused");
  const events = readFileSync(join(home, "runs", state.run_id, "events.jsonl"), "utf-8");
  expect(events).toContain("phone_guard_refused");
});

test("P13 未接通的桥：status 报未连接，readScreen 抛错；三个新事件都已登记", async () => {
  const bridge = new NotConnectedPhoneBridge();
  const st = await bridge.status();
  expect(st.connected).toBe(false);
  await expect(bridge.readScreen()).rejects.toThrow(PhoneNotConnectedError);
  await expect(readPhoneScreen({ home: tmpHome(), bridge })).rejects.toThrow(PhoneNotConnectedError);
  const home = tmpHome();
  const store = new RunStore(join(home, "runs"));
  const state = store.create("读屏", "sess-1", home, "auto", 10);
  expect(() => store.appendEvent(state.run_id, "phone_screen_read", { app: "x", elements: 1, redacted: "" })).not.toThrow();
  expect(() => store.appendEvent(state.run_id, "phone_handover_requested", { reason: "login", app: "x" })).not.toThrow();
  expect(() => store.appendEvent(state.run_id, "phone_guard_refused", { action: "screen.read", app: "x", reason: "禁碰" })).not.toThrow();
});

// —— CLI 与展示 ——

test("P14 展示：formatPhoneScreen 含 App、元素与坐标，长文字截断", () => {
  const snap = demoSnapshot(undefined, [
    { id: "e1", text: "这是一段超过六十个字的很长的标题文字这是一段超过六十个字的很长的标题文字这是一段超过六十个字的很长的标题文字这是一段超过六十个字的很长的标题文字", bounds: { left: 0, top: 0, right: 100, bottom: 50 }, clickable: false, kind: "text" },
  ]);
  const text = formatPhoneScreen(snap);
  expect(text).toContain("笔记");
  expect(text).toContain("后台屏");
  expect(text).toContain("…");
});

test("P15 CLI：status/screen/stop/setup 四路；screen 未接通返回 2", async () => {
  const home = tmpHome();
  expect(await handlePhone(["status"], home)).toBe(0);
  expect(await handlePhone([], home)).toBe(0);
  expect(await handlePhone(["screen"], home)).toBe(2);
  expect(await handlePhone(["stop", "测试"], home)).toBe(0);
  expect(isPhoneStopped(home)).toBe(true);
  expect(await handlePhone(["stop", "clear"], home)).toBe(0);
  expect(isPhoneStopped(home)).toBe(false);
  expect(await handlePhone(["setup"], home)).toBe(0);
  expect(await handlePhone(["nope"], home)).toBe(2);
});
