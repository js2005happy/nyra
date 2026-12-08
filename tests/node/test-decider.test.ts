// tests/node/test-decider.test.ts — 第 3 批中途决策器（Poki 第 6 件 + Mika P11）：
// 技能老办法优先、置信度 0.6 / 边际 0.15、每步 2 次 / 每轮 5 次预算、
// LocalDecider（测试用）、Jev 适配器（只测请求体拼装与响应解析，
// 不调 live API；没有 key 时 createJevDecider 返回 null）。
import { test, expect } from "bun:test";
import {
  LocalDecider,
  decideWithSkillFirst,
  deciderBudgetLeft,
  isDeciderResultUsable,
  newDeciderBudget,
  optionsFromSnapshot,
  DECIDER_MAX_PER_RUN,
  DECIDER_MAX_PER_STEP,
  type DeciderInput,
} from "../../src/decider.ts";
import {
  buildJevRequest,
  createJevDecider,
  parseJevResponse,
  JevDecider,
} from "../../src/jevDecider.ts";
import { addSkillFix, newPhoneSkill } from "../../src/phoneSkills.ts";

const INPUT: DeciderInput = {
  step: "找不到‘下一步’按钮",
  options: [
    { id: "btn-next", label: "下一步", description: "button" },
    { id: "btn-cancel", label: "取消", description: "button" },
    { id: "btn-back", label: "返回", description: "button" },
  ],
  context: "在微信里发消息",
};

// —— 门槛与预算 ——

test("D1 决策门槛：置信度 ≥ 0.6 且边际 ≥ 0.15 才执行，任一不够就问用户", () => {
  expect(isDeciderResultUsable({ optionId: "a", confidence: 0.9, margin: 0.3, source: "model" })).toBe(true);
  expect(isDeciderResultUsable({ optionId: "a", confidence: 0.59, margin: 0.3, source: "model" })).toBe(false);
  expect(isDeciderResultUsable({ optionId: "a", confidence: 0.9, margin: 0.14, source: "model" })).toBe(false);
  expect(isDeciderResultUsable({ optionId: "a", confidence: 0.6, margin: 0.15, source: "model" })).toBe(true);
});

test("D2 预算：每步 2 次、每轮 5 次，任一超了都不再决策", () => {
  const budget = newDeciderBudget();
  expect(deciderBudgetLeft(budget)).toBe(true);
  budget.perStepUsed = DECIDER_MAX_PER_STEP;
  expect(deciderBudgetLeft(budget)).toBe(false);
  const budget2 = newDeciderBudget();
  budget2.perRunUsed = DECIDER_MAX_PER_RUN;
  expect(deciderBudgetLeft(budget2)).toBe(false);
});

test("D3 屏幕选项：从快照控件生成（无文字的控件不进选项）", () => {
  const options = optionsFromSnapshot([
    { id: "a", text: "下一步", kind: "button" },
    { id: "b", text: "", kind: "image" },
    { id: "c", text: "取消", kind: "button" },
  ]);
  expect(options).toHaveLength(2);
  expect(options[0]).toEqual({ id: "a", label: "下一步", description: "button" });
});

// —— 技能老办法优先 ——

test("D4 技能优先：有老办法直接用（不问模型），没有老办法才问模型", async () => {
  const budget = newDeciderBudget();
  let skill = newPhoneSkill("发消息", "微信");
  skill = addSkillFix(skill, "找不到‘下一步’按钮", "下一步");
  const fromSkill = await decideWithSkillFirst(skill, INPUT, new LocalDecider(), budget);
  expect(fromSkill?.source).toBe("skill-fix");
  expect(fromSkill?.optionId).toBe("btn-next");
  expect(fromSkill?.confidence).toBe(1.0);
  expect(budget.perStepUsed).toBe(0);
  expect(budget.perRunUsed).toBe(0);

  // 没有老办法：问模型。
  const budget2 = newDeciderBudget();
  const fromModel = await decideWithSkillFirst(newPhoneSkill("发消息", "微信"), INPUT, new LocalDecider(), budget2);
  expect(fromModel?.source).toBe("model");
  expect(fromModel?.optionId).toBe("btn-next");
  expect(budget2.perStepUsed).toBe(1);
});

test("D5 模型结果不够格就问用户（返回 null）；预算用完也问用户；没有决策器也问用户", async () => {
  // 低置信度模型。
  const lowConfidence = { decide: async () => ({ optionId: "btn-next", confidence: 0.5, margin: 0.4, source: "model" as const }) };
  expect(await decideWithSkillFirst(null, INPUT, lowConfidence, newDeciderBudget())).toBeNull();
  // 低边际模型。
  const lowMargin = { decide: async () => ({ optionId: "btn-next", confidence: 0.9, margin: 0.1, source: "model" as const }) };
  expect(await decideWithSkillFirst(null, INPUT, lowMargin, newDeciderBudget())).toBeNull();
  // 预算用完。
  const spent = newDeciderBudget();
  spent.perStepUsed = DECIDER_MAX_PER_STEP;
  expect(await decideWithSkillFirst(null, INPUT, new LocalDecider(), spent)).toBeNull();
  // 没有决策器。
  expect(await decideWithSkillFirst(null, INPUT, null, newDeciderBudget())).toBeNull();
  // 模型返回 null。
  const none = { decide: async () => null };
  expect(await decideWithSkillFirst(null, INPUT, none, newDeciderBudget())).toBeNull();
});

test("D6 LocalDecider：优先“下一步/确认/继续”，没有就选第一个；空选项返回 null", async () => {
  const decider = new LocalDecider();
  const r1 = await decider.decide(INPUT);
  expect(r1?.optionId).toBe("btn-next");
  const r2 = await decider.decide({
    step: "选一个", context: "测试",
    options: [{ id: "x", label: "甲" }, { id: "y", label: "乙" }],
  });
  expect(r2?.optionId).toBe("x");
  expect(await decider.decide({ step: "选一个", context: "测试", options: [] })).toBeNull();
});

// —— Jev 适配器（不调 live） ——

test("D7 Jev 请求体：Choice 选屏幕选项 + Noul 问有没有合适的", () => {
  const req = buildJevRequest(INPUT);
  expect(req.model).toBe("jev-latest");
  expect(req.state).toContain("在微信里发消息");
  expect(req.state).toContain("找不到‘下一步’按钮");
  const pick = req.questions.pick as { type: string; criteria: Record<string, string> };
  expect(pick.type).toBe("choice");
  expect(Object.keys(pick.criteria)).toEqual(["btn-next", "btn-cancel", "btn-back"]);
  expect(pick.criteria["btn-next"]).toContain("下一步");
  const fits = req.questions.fits as { type: string };
  expect(fits.type).toBe("noul");
});

test("D8 Jev 响应解析：Noul 说没有合适的返回 null；置信度/边际不够返回 null；够格的返回选项", () => {
  const good = {
    model: "jev-latest",
    answers: {
      pick: { type: "choice", choice: "btn-next", confidence: 0.85, probabilities: { "btn-next": 0.85, "btn-cancel": 0.1, "btn-back": 0.05 } },
      fits: { type: "noul", noul: 0.9 },
    },
    usage: { input_tokens: 100, output_tokens: 10 },
  };
  const r1 = parseJevResponse(good, INPUT);
  expect(r1?.optionId).toBe("btn-next");
  expect(r1?.confidence).toBe(0.85);
  expect(r1?.margin).toBeCloseTo(0.75);
  expect(r1?.source).toBe("model");
  // Noul 说没有合适的。
  const noFit = { ...good, answers: { ...good.answers, fits: { type: "noul", noul: 0.2 } } };
  expect(parseJevResponse(noFit, INPUT)).toBeNull();
  // 置信度不够。
  const lowConf = { ...good, answers: { ...good.answers, pick: { type: "choice", choice: "btn-next", confidence: 0.5, probabilities: { "btn-next": 0.5, "btn-cancel": 0.4, "btn-back": 0.1 } } } };
  expect(parseJevResponse(lowConf, INPUT)).toBeNull();
  // 边际不够（0.5 vs 0.4，边际 0.1）。
  const lowMargin = { ...good, answers: { ...good.answers, pick: { type: "choice", choice: "btn-next", confidence: 0.9, probabilities: { "btn-next": 0.5, "btn-cancel": 0.4, "btn-back": 0.1 } } } };
  expect(parseJevResponse(lowMargin, INPUT)).toBeNull();
  // 选的选项不在屏幕上。
  const unknown = { ...good, answers: { ...good.answers, pick: { type: "choice", choice: "btn-ghost", confidence: 0.9, probabilities: { "btn-ghost": 0.9 } } } };
  expect(parseJevResponse(unknown, INPUT)).toBeNull();
  // 结构不对。
  expect(parseJevResponse(null, INPUT)).toBeNull();
  expect(parseJevResponse({}, INPUT)).toBeNull();
});

test("D9 Jev 决策器：没有 key 返回 null；有 key 时走注入的 fetch（不碰真网）", async () => {
  expect(createJevDecider({ apiKey: "" })).toBeNull();
  expect(createJevDecider({ apiKey: null })).toBeNull();
  expect(createJevDecider({})).toBeNull();
  const fakeFetch = async (url: string, init: Record<string, unknown>) => {
    expect(url).toBe("https://api.typesafe.ai/v1/systemone");
    const headers = init.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer test-key");
    const body = JSON.parse(String(init.body)) as { model: string };
    expect(body.model).toBe("jev-latest");
    return {
      ok: true,
      status: 200,
      json: async () => ({
        model: "jev-latest",
        answers: {
          pick: { type: "choice", choice: "btn-cancel", confidence: 0.8, probabilities: { "btn-next": 0.1, "btn-cancel": 0.8, "btn-back": 0.1 } },
          fits: { type: "noul", noul: 0.95 },
        },
        usage: { input_tokens: 100, output_tokens: 10 },
      }),
      text: async () => "",
    };
  };
  const decider = createJevDecider({ apiKey: "test-key", fetchFn: fakeFetch });
  expect(decider).toBeInstanceOf(JevDecider);
  const result = await decider!.decide(INPUT);
  expect(result?.optionId).toBe("btn-cancel");
  // HTTP 失败抛错（调用方当成“决策器不可用，问用户”）。
  const failingFetch = async () => ({ ok: false, status: 401, json: async () => ({}), text: async () => "unauthorized" });
  const bad = createJevDecider({ apiKey: "bad-key", fetchFn: failingFetch });
  await expect(bad!.decide(INPUT)).rejects.toThrow("HTTP 401");
});
