// tests/node/test-phone-skills.test.ts — 第 3 批技能学习环（Poki 第 5 件
// + Mika P11 demo 转技能）：记录实际碰到的控件、不记步骤号、安全字段
// 文本不存、输入变参数、连续两次卡住过期、finish 建议存技能、上限。
import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addPhoneSkillNote,
  addSkillFix,
  deletePhoneSkill,
  findPhoneSkill,
  findSkillFix,
  isSkillStale,
  newPhoneSkill,
  noteSkillStall,
  noteSkillSuccess,
  parameterizeSkillText,
  readPhoneSkills,
  recordSkillStep,
  savePhoneSkill,
  suggestSaveSkill,
  MAX_PHONE_SKILLS,
  MAX_PHONE_SKILL_NOTES,
  type SkillStep,
} from "../../src/phoneSkills.ts";
import type { PhoneScreenSnapshot } from "../../src/phone.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function snapshot(elements: { id: string; text: string; kind: "button" | "input" | "password" | "text" }[]): PhoneScreenSnapshot {
  return {
    schema_version: 1,
    app: { package: "com.example", name: "微信" },
    display: "main",
    screenWidth: 1080,
    screenHeight: 2400,
    elements: elements.map((e) => ({
      id: e.id, text: e.text,
      bounds: { left: 0, top: 0, right: 100, bottom: 50 },
      clickable: true, kind: e.kind,
    })),
    screenshotSha256: null,
    at: new Date().toISOString(),
  };
}

const STEP: SkillStep = {
  role: "button", label: "下一步", identifier: "btn-next",
  bounds: { left: 0, top: 0, right: 100, bottom: 50 }, action: "tap", param: null,
};

// —— 记录步骤 ——

test("K1 记录步骤：记的是碰到的控件（角色、标签、标识、坐标），不记步骤号", () => {
  const snap = snapshot([{ id: "btn-next", text: "下一步", kind: "button" }]);
  const step = recordSkillStep(snap, "btn-next", "tap");
  expect(step).not.toBeNull();
  expect(step?.role).toBe("button");
  expect(step?.label).toBe("下一步");
  expect(step?.identifier).toBe("btn-next");
  expect(step?.action).toBe("tap");
  expect(step).not.toHaveProperty("stepNumber");
  expect(recordSkillStep(snap, "不存在的元素", "tap")).toBeNull();
});

test("K2 安全字段文本不存：密码框的 label 留空，只记“这里有个密码框”", () => {
  const snap = snapshot([{ id: "pwd", text: "我的密码123", kind: "password" }]);
  const step = recordSkillStep(snap, "pwd", "type");
  expect(step?.role).toBe("password");
  expect(step?.label).toBe("");
  expect(JSON.stringify(step)).not.toContain("我的密码123");
});

test("K3 输入变参数：打字内容换成 {{text_1}}，不把用户打的字写死进技能", () => {
  const skill = newPhoneSkill("发消息", "微信");
  skill.steps = [
    { ...STEP, action: "type", param: null },
    { ...STEP, identifier: "btn-send", label: "发送", action: "tap", param: null },
  ];
  const parameterized = parameterizeSkillText(skill, "text_1");
  expect(parameterized.steps[0].param).toBe("{{text_1}}");
  expect(parameterized.steps[1].param).toBeNull();
  expect(parameterized.params).toEqual(["text_1"]);
  // 再参数化一次不重复加。
  expect(parameterizeSkillText(parameterized, "text_1").params).toEqual(["text_1"]);
});

// —— 过期与成功 ——

test("K4 连续两次卡住过期，成功一次清零；锁定的技能不让改", () => {
  let skill = newPhoneSkill("发消息", "微信");
  expect(isSkillStale(skill)).toBe(false);
  skill = noteSkillStall(skill);
  expect(skill.stalls).toBe(1);
  expect(isSkillStale(skill)).toBe(false);
  skill = noteSkillStall(skill);
  expect(isSkillStale(skill)).toBe(true);
  skill = noteSkillSuccess(skill);
  expect(skill.stalls).toBe(0);
  expect(isSkillStale(skill)).toBe(false);
  expect(skill.uses).toBe(1);

  // 锁定的技能不让改。
  const home = tmpHome("skills-k4-");
  const locked = { ...newPhoneSkill("锁定的", "微信"), locked: true };
  savePhoneSkill(home, locked);
  const changed = { ...locked, name: "改名" };
  expect(savePhoneSkill(home, changed)).toBeNull();
  expect(findPhoneSkill(home, locked.id)?.name).toBe("锁定的");
});

// —— 老办法 ——

test("K5 老办法：卡住时先找技能里记的办法，找到了才用；成功的新办法写回技能", () => {
  let skill = newPhoneSkill("发消息", "微信");
  expect(findSkillFix(skill, "找不到‘下一步’按钮")).toBeNull();
  skill = addSkillFix(skill, "找不到‘下一步’按钮", "等 3 秒再找一次");
  expect(findSkillFix(skill, "找不到‘下一步’按钮")?.fix).toBe("等 3 秒再找一次");
  // 同样的办法不重复记。
  const again = addSkillFix(skill, "找不到‘下一步’按钮", "等 3 秒再找一次");
  expect(again.fixes).toHaveLength(1);
  // 锁定的技能不记新办法。
  const locked = addSkillFix({ ...skill, locked: true }, "别的卡住", "别的办法");
  expect(locked.fixes).toHaveLength(1);
});

// —— finish 建议与上限 ——

test("K6 finish 建议：多步任务（≥2 步）建议存技能，单步的不用", () => {
  expect(suggestSaveSkill([STEP, STEP], "微信")).toContain("存成技能");
  expect(suggestSaveSkill([STEP], "微信")).toBeNull();
  expect(suggestSaveSkill([], "微信")).toBeNull();
});

test("K7 存取与删除：200 条技能上限、50 条笔记上限", () => {
  const home = tmpHome("skills-k7-");
  const skill = newPhoneSkill("发消息", "微信");
  skill.steps = [STEP];
  expect(savePhoneSkill(home, skill)).not.toBeNull();
  expect(readPhoneSkills(home)).toHaveLength(1);
  expect(findPhoneSkill(home, skill.id)?.name).toBe("发消息");
  expect(deletePhoneSkill(home, skill.id)).toBe(true);
  expect(deletePhoneSkill(home, skill.id)).toBe(false);
  expect(readPhoneSkills(home)).toHaveLength(0);

  // 200 条上限：塞满 200 条后再存返回 null。
  const many = Array.from({ length: MAX_PHONE_SKILLS }, (_, i) => newPhoneSkill(`技能${i}`, "微信"));
  for (const s of many) savePhoneSkill(home, s);
  expect(readPhoneSkills(home)).toHaveLength(MAX_PHONE_SKILLS);
  expect(savePhoneSkill(home, newPhoneSkill("第 201 条", "微信"))).toBeNull();

  // 50 条笔记上限。
  for (let i = 0; i < MAX_PHONE_SKILL_NOTES; i++) {
    expect(addPhoneSkillNote(home, many[0].id, `笔记${i}`)).not.toBeNull();
  }
  expect(addPhoneSkillNote(home, many[0].id, "第 51 条")).toBeNull();
});
