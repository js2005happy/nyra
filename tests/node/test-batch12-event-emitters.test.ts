// tests/node/test-batch12-event-emitters.test.ts — 第 12 批：复查第 8 批
// 剩余 10 个已注册、无 emitter 的运行事件。
//
// 结论（先查代码、再动手）：
// - handover_done / handover_timeout 在第 11 批已接上
//   （PhoneHandoverTracker.waitForDone）；本批只修一个重复发出：
//   同一个终态会话等第二次不再重发。
// - hands_tap_refused 本批接上：操作循环 tap 前先读屏验目标
//   （checkTapTarget），验不过拒绝并记事件。
// - 其余 7 个仍无真实运行时落点（见 B12-9 与文档），不编、不伪造。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunStore } from "../../src/runs.ts";
import {
  bindApproval,
  verifyApprovalBinding,
  writeHandoverDoneSignal,
} from "../../src/approval.ts";
import {
  decideHandsRung,
  logHandsRung,
  checkTapTarget,
} from "../../src/hands.ts";
import {
  decideWithSkillFirst,
  LocalDecider,
  newDeciderBudget,
} from "../../src/decider.ts";
import {
  addSkillFix,
  isSkillStale,
  newPhoneSkill,
  noteSkillStall,
} from "../../src/phoneSkills.ts";
import { GrantKeyStore } from "../../src/sentinel.ts";
import {
  PhoneHandoverTracker,
  runPhoneAction,
  type PhoneActionBridge,
} from "../../src/phoneHub.ts";
import type {
  PhoneActionIntent,
  PhoneScreenSnapshot,
} from "../../src/phone.ts";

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

/** 假动作桥：记 runAction 调了几次。 */
class FakeTapBridge implements PhoneActionBridge {
  runCalls = 0;
  constructor(private snapshot: PhoneScreenSnapshot = demoSnapshot()) {}
  async status() { return { connected: true, reason: "假桥" }; }
  async readScreen(): Promise<PhoneScreenSnapshot> {
    return JSON.parse(JSON.stringify(this.snapshot)) as PhoneScreenSnapshot;
  }
  async runAction(): Promise<{ ok: boolean; summary: string }> {
    this.runCalls += 1;
    return { ok: true, summary: "已点" };
  }
  async notifyHandover(): Promise<void> {}
}

const TAP_APP = "com.example.demo";
const TAP_BUTTON = "android.widget.Button@100,300";

function tapIntent(over: Partial<PhoneActionIntent> = {}): PhoneActionIntent {
  return {
    action_id: "tap-1", kind: "tap", app: TAP_APP,
    target: { element_id: TAP_BUTTON },
    ...over,
  };
}

test("B12-1 tap 只有坐标、屏上没对应控件：拒绝、不发给手机、记一次 hands_tap_refused", async () => {
  const home = tmpHome("b12-coords-");
  const bridge = new FakeTapBridge();
  const res = await runPhoneAction(home, tapIntent({ target: { x: 540, y: 1200 } }), { bridge });
  expect(res.kind).toBe("refused");
  expect(bridge.runCalls).toBe(0);
  expect(ofType(home, "hands_tap_refused")).toHaveLength(1);
  expect(ofType(home, "hands_tap_refused")[0].app).toBe(TAP_APP);
  rmSync(home, { recursive: true, force: true });
});

test("B12-2 tap 的元素 id 不在屏上：拒绝、不发给手机、记一次 hands_tap_refused", async () => {
  const home = tmpHome("b12-noel-");
  const bridge = new FakeTapBridge();
  const res = await runPhoneAction(home, tapIntent({ target: { element_id: "android.widget.Button@999,999" } }), { bridge });
  expect(res.kind).toBe("refused");
  expect(bridge.runCalls).toBe(0);
  expect(ofType(home, "hands_tap_refused")).toHaveLength(1);
  rmSync(home, { recursive: true, force: true });
});

test("B12-3 tap 的目标文字含敏感词：拒绝、不发给手机、记一次 hands_tap_refused", async () => {
  const home = tmpHome("b12-sensitive-");
  const snapshot = demoSnapshot();
  snapshot.elements[1].text = "转账";
  const bridge = new FakeTapBridge(snapshot);
  const res = await runPhoneAction(home, tapIntent(), { bridge });
  expect(res.kind).toBe("refused");
  expect(bridge.runCalls).toBe(0);
  expect(ofType(home, "hands_tap_refused")).toHaveLength(1);
  rmSync(home, { recursive: true, force: true });
});

test("B12-4 tap 的目标元素正常：放行、发给手机一次、不记 hands_tap_refused", async () => {
  const home = tmpHome("b12-ok-");
  const bridge = new FakeTapBridge();
  const res = await runPhoneAction(home, tapIntent(), { bridge });
  expect(res.kind).toBe("done");
  expect(bridge.runCalls).toBe(1);
  expect(ofType(home, "hands_tap_refused")).toHaveLength(0);
  rmSync(home, { recursive: true, force: true });
});

test("B12-5 tap 时目标 App 不在前台：拒绝（不瞎点）、不记 hands_tap_refused", async () => {
  const home = tmpHome("b12-fg-");
  const bridge = new FakeTapBridge(demoSnapshot("com.other.app"));
  const res = await runPhoneAction(home, tapIntent(), { bridge });
  expect(res.kind).toBe("refused");
  expect(bridge.runCalls).toBe(0);
  expect(ofType(home, "hands_tap_refused")).toHaveLength(0);
  rmSync(home, { recursive: true, force: true });
});

test("B12-6 被拒的 tap 不占 action_id：同一 id 换个能点的目标可再执行", async () => {
  const home = tmpHome("b12-retry-");
  const seen = new Set<string>();
  const bad = new FakeTapBridge();
  const refused = await runPhoneAction(home, tapIntent({ target: { x: 540, y: 1200 } }), { bridge: bad, seenIds: seen });
  expect(refused.kind).toBe("refused");
  const good = new FakeTapBridge();
  const done = await runPhoneAction(home, tapIntent(), { bridge: good, seenIds: seen });
  expect(done.kind).toBe("done");
  expect(good.runCalls).toBe(1);
  expect(ofType(home, "hands_tap_refused")).toHaveLength(1);
  rmSync(home, { recursive: true, force: true });
});

test("B12-7 交接 Done 后再等一次：不重复记 handover_done", async () => {
  const home = tmpHome("b12-handover-done-");
  const tracker = new PhoneHandoverTracker();
  const session = tracker.request({
    reason: "login", app: TAP_APP,
    detail: "当前页要登录", resumeCheckpoint: "screen:com.example.demo", at: new Date().toISOString(),
  });
  writeHandoverDoneSignal(home, session.handoverId);
  expect(await tracker.waitForDone(home, session.handoverId)).toBe("done");
  expect(await tracker.waitForDone(home, session.handoverId)).toBe("done");
  expect(ofType(home, "handover_done")).toHaveLength(1);
  rmSync(home, { recursive: true, force: true });
});

test("B12-8 交接超时后再等一次：不重复记 handover_timeout", async () => {
  const home = tmpHome("b12-handover-timeout-");
  const tracker = new PhoneHandoverTracker();
  const session = tracker.request({
    reason: "payment", app: TAP_APP,
    detail: "当前页在付钱", resumeCheckpoint: "screen:com.example.demo", at: new Date().toISOString(),
  }, 50);
  expect(await tracker.waitForDone(home, session.handoverId)).toBe("timeout");
  expect(await tracker.waitForDone(home, session.handoverId)).toBe("timeout");
  expect(ofType(home, "handover_timeout")).toHaveLength(1);
  rmSync(home, { recursive: true, force: true });
});

test("B12-9 仍未发出的 7 个事件：调纯函数不产生任何运行记录", async () => {
  const home = tmpHome("b12-noemit-");
  // 审批绑定与复核（纯函数）：循环里没有审批步骤，无从绑定、无从复核。
  const bound = bindApproval({
    tool: "tap", app: TAP_APP, action: "点按",
    controls: [{ id: "c1", label: "打开设置", text: "打开设置", kind: "button" }],
    summary: "点打开设置",
  });
  expect(verifyApprovalBinding(bound, {
    app: TAP_APP,
    controls: [{ id: "c2", label: "打开设置", text: "打开设置", kind: "button" }],
  }).ok).toBe(false);
  // 技能过期（纯函数）：循环不执行技能，意向里没有技能 id，无从记卡住。
  const skill = newPhoneSkill("打开设置", TAP_APP);
  const stalled = noteSkillStall(noteSkillStall(skill));
  expect(isSkillStale(stalled)).toBe(true);
  // 决策器（纯函数 + 本地决策器）：循环没有卡住处理，不调决策器。
  const fixed = addSkillFix(skill, "点打开设置", "点右上角设置");
  const decided = await decideWithSkillFirst(fixed, {
    step: "点打开设置",
    options: [{ id: "o1", label: "点右上角设置" }],
    context: "打开设置页",
  }, new LocalDecider(), newDeciderBudget());
  expect(decided?.source).toBe("skill-fix");
  expect(decided?.optionId).toBe("o1");
  // Hands 阶梯（纯函数）：循环只走屏幕这一档，没有 API/抓取/浏览器
  // 可用性信息，无从选档。
  expect(decideHandsRung({ api: false, fetch: false, inBrowser: false })).toBe("screen");
  expect(logHandsRung("screen", "只能碰屏幕").rung).toBe("screen");
  // 直接调 checkTapTarget 也不发事件：只有操作循环验不过时才发。
  expect(checkTapTarget(demoSnapshot(), { x: 9999, y: 9999 }).ok).toBe(false);
  // 授权吊销（内存存储，无运行时调用方）：进程内 grant 钥匙，别的
  // 进程调不到；过期清理（prune）不是吊销，不发。
  const grants = new GrantKeyStore();
  const key = grants.grant("gmail_send", "a@b.com", "once");
  expect(grants.revoke(key.key)).toBe(true);
  expect(grants.has("gmail_send", "a@b.com")).toBe(false);
  // 以上调用都不应产生运行记录目录。
  expect(existsSync(join(home, "runs"))).toBe(false);
  rmSync(home, { recursive: true, force: true });
});
