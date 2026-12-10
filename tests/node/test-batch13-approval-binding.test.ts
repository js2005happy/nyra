// tests/node/test-batch13-approval-binding.test.ts — 第 13 批：审批绑定
// 接进手机操作循环。
//
// 结论（先查代码、再动手）：第 12 批复查时 `approval_bound` /
// `approval_recheck_failed` 仍未发出，因为循环里没有审批步骤；文档与
// `checkTapTarget` 写“目标文字含敏感词一律先问”，实际收到就直接拒绝，
// “先问”退化成“直接拒”。本批把缺的“问”补上：敏感 tap / type 先查进程内
// 绑定表（`phone_action::<App>::<动作>`），有绑定且屏幕没变直接放行，
// 复核失败记 `approval_recheck_failed` 并重问，没绑定就调审批回调问用户，
// 批了建绑定、记 `approval_bound`；没接回调、回调拒绝、回调抛错都拒绝，
// 不自动放行。绑定只在进程内有效，进程结束即失效，不落盘。
// 敏感 tap 没批过时落回原有的验目标拒绝（记 `hands_tap_refused`），
// 第 12 批 B12-3 的口径不变。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunStore } from "../../src/runs.ts";
import {
  bindApproval,
  verifyApprovalBinding,
  type ApprovalBinding,
} from "../../src/approval.ts";
import {
  runPhoneAction,
  type PhoneActionBridge,
  type PhoneApprovalCallback,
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

const TAP_APP = "com.example.demo";
const TAP_BUTTON = "android.widget.Button@100,300";

function demoSnapshot(app = TAP_APP): PhoneScreenSnapshot {
  return {
    schema_version: 1,
    app: { package: app, name: "演示 App" },
    display: "main",
    screenWidth: 1080,
    screenHeight: 2400,
    elements: [
      { id: "android.widget.TextView@0,0", text: "演示页", bounds: { left: 0, top: 0, right: 1080, bottom: 200 }, clickable: false, kind: "text" },
      { id: TAP_BUTTON, text: "打开设置", bounds: { left: 100, top: 300, right: 500, bottom: 400 }, clickable: true, kind: "button" },
    ],
    screenshotSha256: null,
    at: new Date().toISOString(),
  };
}

/** 假动作桥：记 runAction 调了几次。 */
class FakeActionBridge implements PhoneActionBridge {
  runCalls = 0;
  constructor(private snapshot: PhoneScreenSnapshot = demoSnapshot()) {}
  async status() { return { connected: true, reason: "假桥" }; }
  async readScreen(): Promise<PhoneScreenSnapshot> {
    return JSON.parse(JSON.stringify(this.snapshot)) as PhoneScreenSnapshot;
  }
  async runAction(): Promise<{ ok: boolean; summary: string }> {
    this.runCalls += 1;
    return { ok: true, summary: "已执行" };
  }
  async notifyHandover(): Promise<void> {}
}

/** 假审批回调：记调了几次、收到什么，返回值由调用方定。 */
function fakeApprover(decide: boolean): { cb: PhoneApprovalCallback; calls: unknown[] } {
  const calls: unknown[] = [];
  const cb: PhoneApprovalCallback = async (req) => {
    calls.push(req);
    return decide;
  };
  return { cb, calls };
}

function tapIntent(over: Partial<PhoneActionIntent> = {}): PhoneActionIntent {
  return {
    action_id: "b13-tap-1", kind: "tap", app: TAP_APP,
    target: { element_id: TAP_BUTTON },
    ...over,
  };
}

test("B13-1 敏感 tap、回调批 yes：发出 approval_bound，绑定存下，动作执行", async () => {
  const home = tmpHome("b13-yes-");
  const snapshot = demoSnapshot();
  snapshot.elements[1].text = "转账";
  const bridge = new FakeActionBridge(snapshot);
  const bindings = new Map<string, ApprovalBinding>();
  const { cb, calls } = fakeApprover(true);
  const res = await runPhoneAction(home, tapIntent(), {
    bridge, approvePhoneAction: cb, approvalBindings: bindings, seenIds: new Set(),
  });
  expect(res.kind).toBe("done");
  expect(bridge.runCalls).toBe(1);
  expect(calls).toHaveLength(1);
  const req = calls[0] as { tool: string; app: string; action: string; controls: unknown[] };
  expect(req.tool).toBe("phone_action");
  expect(req.app).toBe(TAP_APP);
  expect(req.action).toBe("tap");
  expect(req.controls).toHaveLength(2);
  const bound = ofType(home, "approval_bound");
  expect(bound).toHaveLength(1);
  expect(typeof bound[0].approval_id).toBe("string");
  expect(bound[0].tool).toBe("phone_action");
  expect(bound[0].app).toBe(TAP_APP);
  expect(bindings.size).toBe(1);
  expect(ofType(home, "approval_recheck_failed")).toHaveLength(0);
  expect(ofType(home, "hands_tap_refused")).toHaveLength(0);
  rmSync(home, { recursive: true, force: true });
});

test("B13-2 同一屏幕再来一次同样动作：回调没再被叫，直接放行（复核通过）", async () => {
  const home = tmpHome("b13-again-");
  const snapshot = demoSnapshot();
  snapshot.elements[1].text = "转账";
  const bridge = new FakeActionBridge(snapshot);
  const bindings = new Map<string, ApprovalBinding>();
  const { cb, calls } = fakeApprover(true);
  const opts = { bridge, approvePhoneAction: cb, approvalBindings: bindings, seenIds: new Set<string>() };
  expect((await runPhoneAction(home, tapIntent({ action_id: "b13-tap-a" }), opts)).kind).toBe("done");
  expect((await runPhoneAction(home, tapIntent({ action_id: "b13-tap-b" }), opts)).kind).toBe("done");
  expect(bridge.runCalls).toBe(2);
  expect(calls).toHaveLength(1);
  expect(ofType(home, "approval_bound")).toHaveLength(1);
  expect(ofType(home, "approval_recheck_failed")).toHaveLength(0);
  rmSync(home, { recursive: true, force: true });
});

test("B13-3 快照里某控件文字变了再来：发出 approval_recheck_failed，重新问", async () => {
  const home = tmpHome("b13-changed-");
  const snapshot = demoSnapshot();
  snapshot.elements[1].text = "转账";
  const bridge = new FakeActionBridge(snapshot);
  const bindings = new Map<string, ApprovalBinding>();
  const { cb, calls } = fakeApprover(true);
  const opts = { bridge, approvePhoneAction: cb, approvalBindings: bindings, seenIds: new Set<string>() };
  expect((await runPhoneAction(home, tapIntent({ action_id: "b13-tap-a" }), opts)).kind).toBe("done");
  snapshot.elements[1].text = "转账给好友";
  expect((await runPhoneAction(home, tapIntent({ action_id: "b13-tap-b" }), opts)).kind).toBe("done");
  expect(bridge.runCalls).toBe(2);
  expect(calls).toHaveLength(2);
  const failed = ofType(home, "approval_recheck_failed");
  expect(failed).toHaveLength(1);
  expect(typeof failed[0].approval_id).toBe("string");
  expect(typeof failed[0].reason).toBe("string");
  expect((failed[0].reason as string).length).toBeGreaterThan(0);
  expect(ofType(home, "approval_bound")).toHaveLength(2);
  rmSync(home, { recursive: true, force: true });
});

test("B13-4 回调批 no：拒绝、不建绑定、不调手机", async () => {
  const home = tmpHome("b13-no-");
  const snapshot = demoSnapshot();
  snapshot.elements[1].text = "转账";
  const bridge = new FakeActionBridge(snapshot);
  const bindings = new Map<string, ApprovalBinding>();
  const { cb, calls } = fakeApprover(false);
  const res = await runPhoneAction(home, tapIntent(), {
    bridge, approvePhoneAction: cb, approvalBindings: bindings, seenIds: new Set(),
  });
  expect(res.kind).toBe("refused");
  expect(bridge.runCalls).toBe(0);
  expect(calls).toHaveLength(1);
  expect(bindings.size).toBe(0);
  expect(ofType(home, "approval_bound")).toHaveLength(0);
  expect(ofType(home, "approval_recheck_failed")).toHaveLength(0);
  // 没批过落回验目标拒绝：记一次 hands_tap_refused（第 12 批口径不变）。
  expect(ofType(home, "hands_tap_refused")).toHaveLength(1);
  rmSync(home, { recursive: true, force: true });
});

test("B13-5 非敏感 tap：不经过审批步骤（回调没被叫、无绑定事件）", async () => {
  const home = tmpHome("b13-plain-");
  const bridge = new FakeActionBridge();
  const bindings = new Map<string, ApprovalBinding>();
  const { cb, calls } = fakeApprover(true);
  const res = await runPhoneAction(home, tapIntent(), {
    bridge, approvePhoneAction: cb, approvalBindings: bindings, seenIds: new Set(),
  });
  expect(res.kind).toBe("done");
  expect(bridge.runCalls).toBe(1);
  expect(calls).toHaveLength(0);
  expect(bindings.size).toBe(0);
  expect(ofType(home, "approval_bound")).toHaveLength(0);
  expect(ofType(home, "approval_recheck_failed")).toHaveLength(0);
  rmSync(home, { recursive: true, force: true });
});

test("B13-6 没接审批回调的敏感动作：拒绝（绝不自动放行）", async () => {
  const home = tmpHome("b13-nocb-");
  const snapshot = demoSnapshot();
  snapshot.elements[1].text = "转账";
  const bridge = new FakeActionBridge(snapshot);
  const bindings = new Map<string, ApprovalBinding>();
  const res = await runPhoneAction(home, tapIntent(), {
    bridge, approvalBindings: bindings, seenIds: new Set(),
  });
  expect(res.kind).toBe("refused");
  expect(bridge.runCalls).toBe(0);
  expect(bindings.size).toBe(0);
  expect(ofType(home, "approval_bound")).toHaveLength(0);
  expect(ofType(home, "approval_recheck_failed")).toHaveLength(0);
  // 没批过落回验目标拒绝：记一次 hands_tap_refused（第 12 批口径不变）。
  expect(ofType(home, "hands_tap_refused")).toHaveLength(1);
  rmSync(home, { recursive: true, force: true });
});

test("B13-7 App 变了：重新问（旧绑定不跨 App 用）；纯函数复核认 App 不同", async () => {
  const home = tmpHome("b13-app-");
  const snapshotA = demoSnapshot(TAP_APP);
  snapshotA.elements[1].text = "转账";
  const bridgeA = new FakeActionBridge(snapshotA);
  const bindings = new Map<string, ApprovalBinding>();
  const { cb, calls } = fakeApprover(true);
  const seen = new Set<string>();
  expect((await runPhoneAction(home, tapIntent({ action_id: "b13-tap-a" }), {
    bridge: bridgeA, approvePhoneAction: cb, approvalBindings: bindings, seenIds: seen,
  })).kind).toBe("done");
  const otherApp = "com.example.other";
  const snapshotB = demoSnapshot(otherApp);
  snapshotB.elements[1].text = "转账";
  const bridgeB = new FakeActionBridge(snapshotB);
  expect((await runPhoneAction(home, tapIntent({ action_id: "b13-tap-b", app: otherApp }), {
    bridge: bridgeB, approvePhoneAction: cb, approvalBindings: bindings, seenIds: seen,
  })).kind).toBe("done");
  // 换了 App 就重新问：回调又被叫一次，各 App 各记一次 approval_bound；
  // 键里带 App，旧绑定不在新键下，不走复核失败（没有 approval_recheck_failed）。
  expect(calls).toHaveLength(2);
  const bound = ofType(home, "approval_bound");
  expect(bound).toHaveLength(2);
  expect(bound.map((e) => e.app).sort()).toEqual([TAP_APP, otherApp].sort());
  expect(ofType(home, "approval_recheck_failed")).toHaveLength(0);
  // 纯函数：同一份绑定换 App 复核不过（verifyApprovalBinding 的既有行为）。
  const boundA = bindings.get(`phone_action::${otherApp}::tap`);
  expect(boundA).toBeDefined();
  const first = bindings.get(`phone_action::${TAP_APP}::tap`);
  expect(first).toBeDefined();
  expect(verifyApprovalBinding(first!, {
    app: otherApp,
    controls: [{ id: "c1", label: "转账", text: "转账", kind: "button" }],
  }).ok).toBe(false);
  void boundA;
  rmSync(home, { recursive: true, force: true });
});

test("B13-8 敏感 type：回调批 yes 才输，摘要不带要输的原文", async () => {
  const home = tmpHome("b13-type-");
  const snapshot = demoSnapshot();
  snapshot.elements[1] = {
    id: "android.widget.EditText@100,300", text: "转账备注", bounds: { left: 100, top: 300, right: 500, bottom: 400 },
    clickable: true, kind: "text",
  };
  const bridge = new FakeActionBridge(snapshot);
  const bindings = new Map<string, ApprovalBinding>();
  const { cb, calls } = fakeApprover(true);
  const typed = "你好世界";
  const res = await runPhoneAction(home, {
    action_id: "b13-type-1", kind: "type", app: TAP_APP,
    target: { element_id: "android.widget.EditText@100,300" }, textLength: [...typed].length,
  }, {
    bridge, text: typed, approvePhoneAction: cb, approvalBindings: bindings, seenIds: new Set(),
  });
  expect(res.kind).toBe("done");
  expect(bridge.runCalls).toBe(1);
  expect(calls).toHaveLength(1);
  const req = calls[0] as { action: string; summary: string };
  expect(req.action).toBe("type");
  expect(req.summary).not.toContain(typed);
  expect(ofType(home, "approval_bound")).toHaveLength(1);
  expect(ofType(home, "approval_recheck_failed")).toHaveLength(0);
  rmSync(home, { recursive: true, force: true });
});

test("B13-9 绑定纯函数本身不发事件：事件只来自操作循环的 emit", async () => {
  // bindApproval / verifyApprovalBinding 只是纯函数：直接调它们不产生
  // 任何运行记录；approval_bound / approval_recheck_failed 只在
  // runPhoneAction 的门禁里发（B13-1/B13-3 已断言）。
  const home = tmpHome("b13-noemit-");
  const bound = bindApproval({
    tool: "phone_action", app: TAP_APP, action: "tap",
    controls: [{ id: "c1", label: "转账", text: "转账", kind: "button" }],
    summary: "点按转账",
  });
  expect(verifyApprovalBinding(bound, {
    app: TAP_APP,
    controls: [{ id: "c1", label: "转账", text: "转账", kind: "button" }],
  }).ok).toBe(true);
  expect(verifyApprovalBinding(bound, {
    app: TAP_APP,
    controls: [{ id: "c1", label: "转账", text: "转账给好友", kind: "button" }],
  }).ok).toBe(false);
  expect(existsSync(join(home, "runs"))).toBe(false);
  rmSync(home, { recursive: true, force: true });
});
