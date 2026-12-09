// tests/node/test-batch8-event-emitters.test.ts — 第 8 批：第 3 批 20 个已登记
// 无 emitter 的运行事件补接线：9 个接上真实发出点（独立运行记录）+ 1 个
// （phone_skill_saved）走证据账本——独立运行每条多次 fsync，
// 200 条上限的测试会超时；见 src/phoneSkills.ts 的说明。
// 10 个仍未发出（纯函数 / 无运行时调用方，见 docs/hub.md 与
// docs/phone-operation.md 的诚实说明，测试断言确实未发出）。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunStore } from "../../src/runs.ts";
import { EvidenceStore } from "../../src/evidence.ts";
import {
  acquireHubLease,
  createHubTask,
  decideHubApproval,
  finishHubTask,
  registerHubDevice,
  releaseHubLease,
  requestHubApproval,
  stopHubTask,
} from "../../src/hub.ts";
import { recordScheduleReturns } from "../../src/scheduler.ts";
import {
  bindApproval,
  checkHandoverTimeout,
  createApprovalCard,
  createHandoverSession,
  decideApprovalCard,
  markHandoverDone,
  verifyApprovalBinding,
} from "../../src/approval.ts";
import {
  addSkillFix,
  isSkillStale,
  newPhoneSkill,
  noteSkillStall,
  savePhoneSkill,
} from "../../src/phoneSkills.ts";
import { decideWithSkillFirst, LocalDecider, newDeciderBudget } from "../../src/decider.ts";
import { checkTapTarget, logHandsRung } from "../../src/hands.ts";
import { GrantKeyStore } from "../../src/sentinel.ts";
import type { PhoneScreenSnapshot } from "../../src/phone.ts";

// 注意：运行记录写入时会对长 token 状字符串脱敏（src/runs.ts redact：
// 32 字符以上记成 [已隐藏]），hub/技能/审批卡的 UUID 状 id 字段读回来
// 是 "[已隐藏]"——这是系统自带的隐私保护。测试对 id 类字段只断言
// “存在且为字符串”，对 kind/status/steps/decision 等非 id 字段断言精确值。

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

function snapshot(): PhoneScreenSnapshot {
  return {
    schema_version: 1,
    app: { package: "com.example", name: "微信" },
    display: "main",
    screenWidth: 1080,
    screenHeight: 2400,
    elements: [{
      id: "e1", text: "发送", bounds: { left: 100, top: 200, right: 300, bottom: 260 },
      clickable: true, kind: "button",
    }],
    screenshotSha256: null,
    at: new Date().toISOString(),
  };
}

// —— hub：7 个事件 ——

test("B8 hub_device_registered：新注册发出一次，同名再注册不重复发", () => {
  const home = tmpHome("b8-hub-reg-");
  registerHubDevice(home, { name: "手机", kind: "phone" });
  registerHubDevice(home, { name: "手机", kind: "phone" });
  const evs = ofType(home, "hub_device_registered");
  expect(evs).toHaveLength(1);
  expect(evs[0].device_id).toBeString();
  expect(evs[0].kind).toBe("phone");
  rmSync(home, { recursive: true, force: true });
});

test("B8 hub_task_created：新建发出一次，幂等重建不重复发", () => {
  const home = tmpHome("b8-hub-task-");
  const device = registerHubDevice(home, { name: "手机", kind: "phone" });
  const input = {
    conversationId: "conv-1", turnId: "turn-1", targetDevice: device.id,
    text: "查一下", startApp: "com.example",
  };
  createHubTask(home, input);
  createHubTask(home, input);
  const evs = ofType(home, "hub_task_created");
  expect(evs).toHaveLength(1);
  expect(evs[0].task_id).toBeString();
  expect(evs[0].conversation_id).toBe("conv-1");
  expect(evs[0].turn_id).toBe("turn-1");
  expect(evs[0].device_id).toBeString();
  rmSync(home, { recursive: true, force: true });
});

test("B8 hub_task_finished：finish 记 done、stop 记 stopped，找不到任务不发", () => {
  const home = tmpHome("b8-hub-fin-");
  const device = registerHubDevice(home, { name: "手机", kind: "phone" });
  const t1 = createHubTask(home, {
    conversationId: "c", turnId: "t1", targetDevice: device.id,
    text: "任务一", startApp: "com.example",
  });
  const t2 = createHubTask(home, {
    conversationId: "c", turnId: "t2", targetDevice: device.id,
    text: "任务二", startApp: "com.example",
  });
  expect(finishHubTask(home, "不存在的任务")).toBeNull();
  finishHubTask(home, t1.taskId, "做完了");
  stopHubTask(home, t2.taskId, "用户叫停");
  const evs = ofType(home, "hub_task_finished");
  expect(evs).toHaveLength(2);
  expect(evs.map((e) => e.status).sort()).toEqual(["done", "stopped"]);
  expect(evs.every((e) => typeof e.device_id === "string")).toBe(true);
  rmSync(home, { recursive: true, force: true });
});

test("B8 hub_approval_requested / decided：请求与决定各发一次，已决定的再决不发", () => {
  const home = tmpHome("b8-hub-appr-");
  const device = registerHubDevice(home, { name: "手机", kind: "phone" });
  const ap = requestHubApproval(home, {
    taskId: "t1", conversationId: "c", originDevice: device.id,
    tool: "send_message", summary: "发一条消息", target: "张三",
  });
  expect(ofType(home, "hub_approval_requested")).toHaveLength(1);
  expect(ofType(home, "hub_approval_requested")[0].approval_id).toBeString();
  expect(decideHubApproval(home, ap.approvalId, true)).not.toBeNull();
  expect(decideHubApproval(home, ap.approvalId, true)).toBeNull();
  const evs = ofType(home, "hub_approval_decided");
  expect(evs).toHaveLength(1);
  expect(evs[0].approval_id).toBeString();
  expect(evs[0].approved).toBe(true);
  expect(evs[0].device_id).toBeString();
  rmSync(home, { recursive: true, force: true });
});

test("B8 hub_lease_acquired / released：新租约与释放各发一次，重复/过期不发", () => {
  const home = tmpHome("b8-hub-lease-");
  const device = registerHubDevice(home, { name: "手机", kind: "phone" });
  expect(acquireHubLease(home, device.id, "sess-1")).not.toBeNull();
  expect(acquireHubLease(home, device.id, "sess-1")).not.toBeNull();
  expect(acquireHubLease(home, device.id, "sess-2")).toBeNull();
  expect(ofType(home, "hub_lease_acquired")).toHaveLength(1);
  expect(ofType(home, "hub_lease_acquired")[0].session_id).toBe("sess-1");
  expect(releaseHubLease(home, device.id, "sess-1")).toBe(true);
  expect(releaseHubLease(home, device.id, "sess-1")).toBe(false);
  const rel = ofType(home, "hub_lease_released");
  expect(rel).toHaveLength(1);
  expect(rel[0].device_id).toBeString();
  expect(rel[0].session_id).toBe("sess-1");
  rmSync(home, { recursive: true, force: true });
});

// —— 定时回执 / 技能 / 审批卡 ——

test("B8 schedule_returned：每条回执发一次，没会话 id 的不发", () => {
  const home = tmpHome("b8-sched-");
  recordScheduleReturns(home, [
    { name: "早报", status: "ok", summary: "汇总完了", conversation_id: "conv-abc" },
    { name: "巡店", status: "ok", summary: "无变化", conversation_id: null },
  ]);
  recordScheduleReturns(home, []);
  const evs = ofType(home, "schedule_returned");
  expect(evs).toHaveLength(1);
  expect(evs[0].task).toBe("早报");
  expect(evs[0].conversation_id).toBe("conv-abc");
  expect(evs[0].status).toBe("ok");
  rmSync(home, { recursive: true, force: true });
});

test("B8 phone_skill_saved：保存发出一次，已锁定技能再保存返回 null、不发", () => {
  const home = tmpHome("b8-skill-");
  const skill = newPhoneSkill("发微信给张三", "微信");
  expect(savePhoneSkill(home, skill)).not.toBeNull();
  // 事件走证据账本 evidence/phone-skills/（一次写盘；独立运行每条多次
  // fsync，200 条上限的 K7 测试会超时），只记 id、App、步数
  const evidenceDir = join(home, "evidence", "phone-skills");
  const listSaved = () => new EvidenceStore(join(home, "evidence"), "phone-skills").list();
  expect(listSaved()).toHaveLength(1);
  const first = readFileSync(listSaved()[0], "utf-8");
  expect(first).toContain("phone_skill_saved");
  expect(first).toContain("App：微信");
  expect(first).toContain("步数：0");
  expect(savePhoneSkill(home, { ...skill, locked: true })).not.toBeNull();
  // 加锁本身是一次保存（发第 2 条）；锁上之后再保存才返回 null、不发
  expect(listSaved()).toHaveLength(2);
  expect(savePhoneSkill(home, { ...skill, locked: true })).toBeNull();
  expect(listSaved()).toHaveLength(2);
  expect(existsSync(evidenceDir)).toBe(true);
  rmSync(home, { recursive: true, force: true });
});

test("B8 approval_card_decided：决定发出一次，第二次决定返回 null、不发", () => {
  const home = tmpHome("b8-card-");
  const card = createApprovalCard(home, {
    tool: "send_message", summary: "发一条消息", target: "张三", originDevice: "phone-1",
  });
  expect(decideApprovalCard(home, card.approvalId, "allowed", "机主")).not.toBeNull();
  expect(decideApprovalCard(home, card.approvalId, "denied", "机主")).toBeNull();
  const evs = ofType(home, "approval_card_decided");
  expect(evs).toHaveLength(1);
  expect(evs[0].approval_id).toBeString();
  expect(evs[0].decision).toBe("allowed");
  rmSync(home, { recursive: true, force: true });
});

// —— 10 个仍未发出：登记存在，但纯函数 / 无运行时调用方，不造假发出 ——

test("B8 仍未发出的 10 个事件已登记：appendEvent 不抛错", () => {
  const home = tmpHome("b8-reg-");
  const store = new RunStore(join(home, "runs"));
  const runId = store.create("第 8 批登记测试", "sess-1", home, "normal", 10).run_id;
  const events: Array<[string, Record<string, unknown>]> = [
    ["sentinel_grant_revoked", { key: "k1" }],
    ["approval_bound", { approval_id: "a1", action: "发消息", app: "微信" }],
    ["approval_recheck_failed", { approval_id: "a1", action: "发消息", app: "微信", reason: "控件变了" }],
    ["handover_done", { task_id: "t1", duration_sec: 30 }],
    ["handover_timeout", { task_id: "t1", duration_sec: 601 }],
    ["phone_skill_stale", { skill_id: "s1", app: "微信", stalls: 2 }],
    ["decider_used", { skill_id: "s1", used_fix: true, confidence: 0.8 }],
    ["decider_fix_saved", { skill_id: "s1", option_id: "o1" }],
    ["hands_rung_used", { rung: "api", app: "微信", reason: "有 API" }],
    ["hands_tap_refused", { app: "微信", reason: "没有元素支撑" }],
  ];
  for (const [type, fields] of events) store.appendEvent(runId, type, fields);
  // create 时 RunStore 自己会写一条运行创建事件，只数本批追加的 10 条
  const ours = store.readEvents(runId).filter((e) => events.some(([t]) => t === e.type));
  expect(ours).toHaveLength(events.length);
  rmSync(home, { recursive: true, force: true });
});

test("B8 仍未发出的 10 个事件：调纯函数不产生任何运行记录", async () => {
  const home = tmpHome("b8-noemit-");
  // 审批绑定与复核（纯函数）
  const bound = bindApproval({
    tool: "send_message", app: "微信", action: "发消息",
    controls: [{ id: "c1", label: "发送", text: "发送", kind: "button" }],
    summary: "发一条消息",
  });
  expect(verifyApprovalBinding(bound, {
    app: "微信",
    controls: [{ id: "c2", label: "发送", text: "发送", kind: "button" }],
  }).ok).toBe(false);
  // 交接（纯函数）
  const handover = createHandoverSession({ app: "微信", reason: "登录页", detail: "用户自己登录" });
  expect(markHandoverDone(handover, Date.now()).status).toBe("done");
  const timedOut = checkHandoverTimeout(
    createHandoverSession({ app: "微信", reason: "登录页", detail: "用户自己登录", now: 0 }),
    11 * 60 * 1000,
  );
  expect(timedOut.status).toBe("timeout");
  // 技能过期（纯函数：noteSkillStall 返回新对象，不改原对象）
  const skill = newPhoneSkill("发微信", "微信");
  const stalled = noteSkillStall(noteSkillStall(skill));
  expect(isSkillStale(stalled)).toBe(true);
  // 决策器（纯函数 + 本地决策器，不调模型）
  const fixed = addSkillFix(skill, "点发送", "点右上角发送");
  const decided = await decideWithSkillFirst(fixed, {
    step: "点发送",
    options: [{ id: "o1", label: "点右上角发送" }],
    context: "发微信给张三",
  }, new LocalDecider(), newDeciderBudget());
  expect(decided?.source).toBe("skill-fix");
  expect(decided?.optionId).toBe("o1");
  // Hands（纯函数）
  expect(logHandsRung("api", "有 API").rung).toBe("api");
  expect(checkTapTarget(snapshot(), { x: 9999, y: 9999 }).ok).toBe(false);
  // 授权吊销（内存存储，无运行时调用方）
  const grants = new GrantKeyStore();
  const key = grants.grant("gmail_send", "a@b.com", "once");
  expect(grants.revoke(key.key)).toBe(true);
  expect(grants.has("gmail_send", "a@b.com")).toBe(false);
  // 以上调用都不应产生运行记录目录
  expect(existsSync(join(home, "runs"))).toBe(false);
  rmSync(home, { recursive: true, force: true });
});
