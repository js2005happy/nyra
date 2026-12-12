// tests/node/test-batch14-phone-task-loop.test.ts — 第 14 批：手机多步
// 任务循环（技能执行＋卡住处理＋决策器）。
//
// 假 bridge + 假技能 + LocalDecider，不碰真机、不碰真网。覆盖计划
// 12 项：正常跑完、目标晚出现、目标不出现走决策器、连续两次卡住
// 过期、补救成功存老办法、决策器 null 停下、过期技能拒绝、老办法
// 路径、交接续跑、敏感步骤审批透传、纯函数不发事件、submit 拒绝。
// 三个事件 phone_skill_stale / decider_used / decider_fix_saved 只从
// 循环里发，只记 EVENT_FIELDS 登记的字段。
import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunStore } from "../../src/runs.ts";
import {
  addSkillFix,
  findPhoneSkill,
  newPhoneSkill,
  noteSkillStall,
  savePhoneSkill,
  type PhoneSkill,
  type SkillStep,
} from "../../src/phoneSkills.ts";
import { decideWithSkillFirst, LocalDecider, newDeciderBudget, type Decider } from "../../src/decider.ts";
import { PhoneHandoverTracker, type PhoneActionBridge } from "../../src/phoneHub.ts";
import { runPhoneSkill } from "../../src/phoneTaskLoop.ts";
import { writeHandoverDoneSignal, type HandoverSession } from "../../src/approval.ts";
import { PhoneAppLock, type HandoverRequest, type PhoneActionIntent, type PhoneScreenSnapshot } from "../../src/phone.ts";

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

const APP = "com.example.demo";

function el(id: string, text: string, kind = "button") {
  return { id, text, bounds: { left: 100, top: 300, right: 500, bottom: 400 }, clickable: true, kind };
}

function snapshot(elements: ReturnType<typeof el>[]): PhoneScreenSnapshot {
  return {
    schema_version: 1,
    app: { package: APP, name: "演示 App" },
    display: "main",
    screenWidth: 1080,
    screenHeight: 2400,
    elements: elements as PhoneScreenSnapshot["elements"],
    screenshotSha256: null,
    at: new Date().toISOString(),
  };
}

function step(over: Partial<SkillStep>): SkillStep {
  return { role: "button", label: "", identifier: "", bounds: null, action: "tap", param: null, ...over };
}

function makeSkill(home: string, over: Partial<PhoneSkill> = {}): PhoneSkill {
  const skill: PhoneSkill = {
    ...newPhoneSkill("演示技能", APP),
    steps: [step({ identifier: "btn-next", label: "下一步" })],
    ...over,
  };
  savePhoneSkill(home, skill);
  return skill;
}

/** 假桥：屏幕由回调按读屏次数给，runAction 记调用。 */
class FakeBridge implements PhoneActionBridge {
  runCalls: { intent: PhoneActionIntent; text?: string }[] = [];
  reads = 0;
  constructor(
    private screenFor: (readIndex: number) => PhoneScreenSnapshot,
    private onRun?: (intent: PhoneActionIntent) => { ok: boolean; summary: string },
  ) {}
  async readScreen(): Promise<PhoneScreenSnapshot> {
    return JSON.parse(JSON.stringify(this.screenFor(this.reads++))) as PhoneScreenSnapshot;
  }
  async runAction(intent: PhoneActionIntent, text?: string): Promise<{ ok: boolean; summary: string }> {
    this.runCalls.push({ intent, text });
    return this.onRun?.(intent) ?? { ok: true, summary: "已执行" };
  }
  async notifyHandover(_handover: HandoverRequest): Promise<void> {}
}

/** 假时钟：sleep 只推进计数，不真睡。 */
function fakeClock() {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => { t += ms; },
  };
}

function loopOpts(bridge: FakeBridge, over: Record<string, unknown> = {}) {
  const clock = fakeClock();
  return {
    bridge,
    lock: new PhoneAppLock(),
    seenIds: new Set<string>(),
    waitTargetMs: 2000,
    pollMs: 500,
    now: clock.now,
    sleep: clock.sleep,
    ...over,
  };
}

test("B14-1 技能正常跑完：每步执行一次，成功清零 stalls、uses+1，不发三事件", async () => {
  const home = tmpHome("b14-ok-");
  const skill = makeSkill(home, {
    stalls: 1,
    params: ["text_1"],
    steps: [
      step({ identifier: "btn-next", label: "下一步" }),
      step({ role: "input", identifier: "input-name", label: "姓名", action: "type", param: "{{text_1}}" }),
    ],
  });
  const bridge = new FakeBridge(() => snapshot([el("btn-next", "下一步"), el("input-name", "姓名", "input")]));
  const res = await runPhoneSkill(home, skill, loopOpts(bridge, { params: { text_1: "小明" } }));
  expect(res.kind).toBe("done");
  expect(bridge.runCalls).toHaveLength(2);
  expect(bridge.runCalls[1].text).toBe("小明");
  const saved = findPhoneSkill(home, skill.id);
  expect(saved?.stalls).toBe(0);
  expect(saved?.uses).toBe(1);
  expect(ofType(home, "phone_skill_stale")).toHaveLength(0);
  expect(ofType(home, "decider_used")).toHaveLength(0);
  expect(ofType(home, "decider_fix_saved")).toHaveLength(0);
  // 输入原文不进事件。
  expect(JSON.stringify(collectEvents(home))).not.toContain("小明");
});

test("B14-2 目标晚出现：等目标轮询内出现，照常执行，不算卡住", async () => {
  const home = tmpHome("b14-late-");
  const skill = makeSkill(home);
  const bridge = new FakeBridge((i) =>
    i < 2 ? snapshot([el("txt-loading", "加载中", "text")]) : snapshot([el("btn-next", "下一步")]),
  );
  const res = await runPhoneSkill(home, skill, loopOpts(bridge));
  expect(res.kind).toBe("done");
  expect(bridge.runCalls).toHaveLength(1);
  expect(findPhoneSkill(home, skill.id)?.stalls).toBe(0);
  expect(ofType(home, "decider_used")).toHaveLength(0);
});

test("B14-3 目标始终不出现：等满上限算一次卡住，调决策器并发 decider_used", async () => {
  const home = tmpHome("b14-stall-");
  const skill = makeSkill(home);
  // 屏幕上没有“下一步”，但有“继续”：LocalDecider 挑“继续”补救。
  const bridge = new FakeBridge(() => snapshot([el("btn-continue", "继续")]));
  const res = await runPhoneSkill(home, skill, loopOpts(bridge));
  expect(res.kind).toBe("done");
  expect(bridge.runCalls).toHaveLength(1);
  expect(bridge.runCalls[0].intent.target).toEqual({ element_id: "btn-continue" });
  const used = ofType(home, "decider_used");
  expect(used).toHaveLength(1);
  expect(used[0].option_id).toBe("btn-continue");
  expect(used[0].source).toBe("model");
  expect(used[0].confidence).toBe(0.8);
  // 任务成功收尾清零卡住计数。
  expect(findPhoneSkill(home, skill.id)?.stalls).toBe(0);
});

test("B14-4 连续两次卡住：第二次发 phone_skill_stale，技能过期，停下不执行剩余步骤；再跑不重发", async () => {
  const home = tmpHome("b14-stale-");
  const skill = makeSkill(home, {
    stalls: 1,
    steps: [
      step({ identifier: "btn-next", label: "下一步" }),
      step({ identifier: "btn-done", label: "完成" }),
    ],
  });
  const bridge = new FakeBridge(() => snapshot([el("btn-continue", "继续")]));
  let decideCalls = 0;
  const counting: Decider = {
    async decide() { decideCalls += 1; return null; },
  };
  const res = await runPhoneSkill(home, skill, loopOpts(bridge, { decider: counting }));
  expect(res.kind).toBe("stopped");
  expect(decideCalls).toBe(0); // 过期跃迁直接停，不再调决策器
  expect(bridge.runCalls).toHaveLength(0);
  const stale = ofType(home, "phone_skill_stale");
  expect(stale).toHaveLength(1);
  expect(stale[0].stalls).toBe(2);
  expect(typeof stale[0].skill_id).toBe("string");
  const saved = findPhoneSkill(home, skill.id);
  expect(saved?.stale).toBe(true);
  expect(saved?.stalls).toBe(2);
  // 第三次（过期技能再跑）：起跑拒绝，事件不重发。
  const again = await runPhoneSkill(home, saved as PhoneSkill, loopOpts(bridge, { decider: counting }));
  expect(again.kind).toBe("refused");
  expect(ofType(home, "phone_skill_stale")).toHaveLength(1);
});

test("B14-5 决策补救成功：新办法写回并发 decider_fix_saved；同一办法第二次不重发", async () => {
  const home = tmpHome("b14-fix-");
  const skill = makeSkill(home);
  const bridge = new FakeBridge(() => snapshot([el("btn-continue", "继续")]));
  const first = await runPhoneSkill(home, skill, loopOpts(bridge));
  expect(first.kind).toBe("done");
  const savedEvents = ofType(home, "decider_fix_saved");
  expect(savedEvents).toHaveLength(1);
  expect(savedEvents[0].option_id).toBe("btn-continue");
  const saved = findPhoneSkill(home, skill.id);
  expect(saved?.fixes).toHaveLength(1);
  expect(saved?.fixes[0].pattern).toBe("找不到“下一步”");
  expect(saved?.fixes[0].fix).toBe("继续");
  // 第二次跑：老办法命中（source skill-fix），不再产生新办法。
  const second = await runPhoneSkill(home, saved as PhoneSkill, loopOpts(bridge));
  expect(second.kind).toBe("done");
  expect(ofType(home, "decider_fix_saved")).toHaveLength(1);
  const used = ofType(home, "decider_used").sort((a, b) => String(a.at).localeCompare(String(b.at)));
  expect(used).toHaveLength(2);
  expect(used[0].source).toBe("model");
  expect(used[1].source).toBe("skill-fix");
});

test("B14-6 决策器返回 null：停下、不猜、不执行任何选项，卡住计数照记", async () => {
  const home = tmpHome("b14-null-");
  const skill = makeSkill(home);
  const bridge = new FakeBridge(() => snapshot([el("btn-continue", "继续")]));
  const res = await runPhoneSkill(home, skill, loopOpts(bridge, { decider: null }));
  expect(res.kind).toBe("stopped");
  if (res.kind === "stopped") {
    expect(res.options.map((o) => o.label)).toContain("继续");
  }
  expect(bridge.runCalls).toHaveLength(0);
  expect(ofType(home, "decider_used")).toHaveLength(0);
  expect(findPhoneSkill(home, skill.id)?.stalls).toBe(1);
});

test("B14-7 过期技能起跑即拒绝：不执行任何步骤", async () => {
  const home = tmpHome("b14-refused-");
  const skill = makeSkill(home, { stalls: 2, stale: true });
  const bridge = new FakeBridge(() => snapshot([el("btn-next", "下一步")]));
  const res = await runPhoneSkill(home, skill, loopOpts(bridge));
  expect(res.kind).toBe("refused");
  expect(bridge.reads).toBe(0);
  expect(bridge.runCalls).toHaveLength(0);
});

test("B14-8 老办法路径：findSkillFix 命中直接用，decider_used 记 source skill-fix，不问模型", async () => {
  const home = tmpHome("b14-oldfix-");
  const base = makeSkill(home);
  const skill = addSkillFix(base, "找不到“下一步”", "继续");
  savePhoneSkill(home, skill);
  const bridge = new FakeBridge(() => snapshot([el("btn-continue", "继续")]));
  let decideCalls = 0;
  const counting: Decider = {
    async decide() { decideCalls += 1; return null; },
  };
  const res = await runPhoneSkill(home, skill, loopOpts(bridge, { decider: counting }));
  expect(res.kind).toBe("done");
  expect(decideCalls).toBe(0);
  const used = ofType(home, "decider_used");
  expect(used).toHaveLength(1);
  expect(used[0].source).toBe("skill-fix");
  expect(used[0].confidence).toBe(1);
  expect(ofType(home, "decider_fix_saved")).toHaveLength(0);
});

test("B14-9 交接续跑：密码步交接，Done 后继续；超时作废且不算卡住", async () => {
  const home = tmpHome("b14-handover-");
  const skill = makeSkill(home, {
    params: ["text_1"],
    steps: [
      step({ role: "password", identifier: "input-pwd", label: "", action: "type", param: "{{text_1}}" }),
      step({ identifier: "btn-next", label: "下一步" }),
    ],
  });
  const screen = () => snapshot([el("input-pwd", "", "password"), el("btn-next", "下一步")]);
  // Done 路径：tracker 建会话时就写 Done 信号（模拟用户已点“我做完了”）。
  class DoneTracker extends PhoneHandoverTracker {
    override request(handover: HandoverRequest, deadlineMs?: number): HandoverSession {
      const session = super.request(handover, deadlineMs);
      writeHandoverDoneSignal(home, session.handoverId);
      return session;
    }
  }
  const bridge = new FakeBridge(screen);
  const res = await runPhoneSkill(home, skill, loopOpts(bridge, {
    params: { text_1: "不该被输的密码" },
    tracker: new DoneTracker(),
  }));
  expect(res.kind).toBe("done");
  // 密码步没发给手机（变交接），只有下一步的 tap 真执行。
  expect(bridge.runCalls).toHaveLength(1);
  expect(bridge.runCalls[0].intent.kind).toBe("tap");
  expect(JSON.stringify(collectEvents(home))).not.toContain("不该被输的密码");
  // 超时路径：没人点 Done，任务作废，stalls 不增。
  const home2 = tmpHome("b14-handover-timeout-");
  const skill2 = makeSkill(home2, {
    params: ["text_1"],
    steps: [step({ role: "password", identifier: "input-pwd", label: "", action: "type", param: "{{text_1}}" })],
  });
  const bridge2 = new FakeBridge(screen);
  const res2 = await runPhoneSkill(home2, skill2, loopOpts(bridge2, {
    params: { text_1: "x" },
    handoverDeadlineMs: 50,
  }));
  expect(res2.kind).toBe("stopped");
  expect(findPhoneSkill(home2, skill2.id)?.stalls).toBe(0);
});

test("B14-10 敏感步骤：审批回调被透传；用户拒绝不算卡住，批准照常执行", async () => {
  const home = tmpHome("b14-approval-");
  const skill = makeSkill(home, {
    steps: [step({ identifier: "btn-pay", label: "转账" })],
  });
  const bridge = new FakeBridge(() => snapshot([el("btn-pay", "转账")]));
  let asked = 0;
  const refused = await runPhoneSkill(home, skill, loopOpts(bridge, {
    approvePhoneAction: async () => { asked += 1; return false; },
  }));
  expect(refused.kind).toBe("stopped");
  expect(asked).toBe(1);
  expect(bridge.runCalls).toHaveLength(0);
  expect(findPhoneSkill(home, skill.id)?.stalls).toBe(0);
  const approved = await runPhoneSkill(home, skill, loopOpts(bridge, {
    approvePhoneAction: async () => { asked += 1; return true; },
  }));
  expect(approved.kind).toBe("done");
  expect(bridge.runCalls).toHaveLength(1);
});

test("B14-11 纯函数不发事件：noteSkillStall / decideWithSkillFirst / addSkillFix 零运行记录", async () => {
  const home = tmpHome("b14-pure-");
  const skill = makeSkill(home);
  const stalled = noteSkillStall(skill);
  expect(stalled.stalls).toBe(1);
  const withFix = addSkillFix(skill, "找不到“下一步”", "继续");
  expect(withFix.fixes).toHaveLength(1);
  const decision = await decideWithSkillFirst(skill, {
    step: "找不到“下一步”",
    options: [{ id: "btn-continue", label: "继续" }],
    context: "演示",
  }, new LocalDecider(), newDeciderBudget());
  expect(decision?.optionId).toBe("btn-continue");
  expect(collectEvents(home)).toHaveLength(0);
});

test("B14-12 submit 步骤 v1 不支持：起跑前拒绝，不执行任何步骤；缺参数同样拒绝", async () => {
  const home = tmpHome("b14-submit-");
  const skill = makeSkill(home, {
    steps: [
      step({ identifier: "btn-next", label: "下一步" }),
      step({ identifier: "btn-submit", label: "提交", action: "submit" }),
    ],
  });
  const bridge = new FakeBridge(() => snapshot([el("btn-next", "下一步"), el("btn-submit", "提交")]));
  const res = await runPhoneSkill(home, skill, loopOpts(bridge));
  expect(res.kind).toBe("refused");
  if (res.kind === "refused") expect(res.reason).toContain("submit");
  expect(bridge.runCalls).toHaveLength(0);
  const needParam = makeSkill(home, {
    params: ["text_1"],
    steps: [step({ role: "input", identifier: "input-name", label: "姓名", action: "type", param: "{{text_1}}" })],
  });
  const res2 = await runPhoneSkill(home, needParam, loopOpts(bridge));
  expect(res2.kind).toBe("refused");
  expect(bridge.runCalls).toHaveLength(0);
});
