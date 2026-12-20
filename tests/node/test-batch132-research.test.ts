// 第 132 批守卫：深度研究闭环（本地假来源）。
// 覆盖：计划校验、来源分层/去重/逐字引用、结论绑来源+不确定性、
// 矛盾标记（立场/数值）、过期刷新、verify、报告导出、状态往返。
import { describe, expect, test } from "bun:test";
import { ResearchError, ResearchSession } from "../../src/research.ts";

function fake(): ResearchSession {
  const r = new ResearchSession("某产品定价", ["官方价多少？", "用户口碑如何？"], "2026-12-17T00:00:00Z");
  r.addSource({ title: "官网定价页", url: "https://example.com/pricing", tier: "primary",
    quote: "Pro 版每月 20 美元", publishedAt: "2026-12-01T00:00:00Z", fetchedAt: "2026-12-17T00:00:00Z" });
  r.addSource({ title: "媒体报道", url: "https://example.com/news", tier: "secondary",
    quote: "Pro 版每月 25 美元", publishedAt: "2025-01-01T00:00:00Z", fetchedAt: "2026-12-17T00:00:00Z" });
  return r;
}

describe("batch132 research", () => {
  test("计划与来源校验：空问题/无引用/坏分层拒绝，同 URL+引用复用编号", () => {
    expect(() => new ResearchSession("x", [])).toThrow(ResearchError);
    const r = fake();
    expect(() => r.addSource({ title: "t", tier: "primary", quote: " ", fetchedAt: "2026-12-17" }))
      .toThrow("逐字引用");
    expect(r.addSource({ title: "官网定价页", url: "https://example.com/pricing", tier: "primary",
      quote: "Pro 版每月 20 美元", fetchedAt: "2026-12-17T00:00:00Z" })).toBe(1);
  });

  test("结论绑来源+不确定性：未登记来源/不存在问题拒绝，无来源明示 unverified", () => {
    const r = fake();
    expect(() => r.addClaim({ questionId: "q9", text: "x", sourceIds: [1], uncertainty: "low" }))
      .toThrow("问题不存在");
    expect(() => r.addClaim({ questionId: "q1", text: "x", sourceIds: [99], uncertainty: "low" }))
      .toThrow("未登记");
    r.addClaim({ questionId: "q1", text: "官方价 20 美元", sourceIds: [1], uncertainty: "low",
      topic: "价格", value: 20 });
    r.addClaim({ questionId: "q2", text: "据记忆口碑不错", sourceIds: [], uncertainty: "high" });
    const v = r.verify("2026-12-17T00:00:00Z");
    expect(v.ok).toBe(false);
    expect(v.problems.join()).toContain("unverified");
    expect(r.exportReport("2026-12-17T00:00:00Z")).toContain("[unverified]");
  });

  test("矛盾标记：同主题数值不一致与立场相反，只标记不裁决", () => {
    const r = fake();
    r.addClaim({ questionId: "q1", text: "20 美元", sourceIds: [1], uncertainty: "low", topic: "价格", value: 20 });
    r.addClaim({ questionId: "q1", text: "25 美元", sourceIds: [2], uncertainty: "medium", topic: "价格", value: 25 });
    r.addClaim({ questionId: "q2", text: "值得买", sourceIds: [1], uncertainty: "medium", topic: "口碑", stance: "supports" });
    r.addClaim({ questionId: "q2", text: "不值得买", sourceIds: [2], uncertainty: "medium", topic: "口碑", stance: "opposes" });
    const cs = r.contradictions();
    expect(cs).toHaveLength(2);
    expect(cs.map((c) => c.reason).join()).toContain("数值不一致");
    expect(r.exportReport("2026-12-17T00:00:00Z")).toContain("矛盾（未裁决）");
  });

  test("过期刷新：全旧来源结论标记，新来源不标记", () => {
    const r = fake();
    r.addClaim({ questionId: "q1", text: "旧价", sourceIds: [2], uncertainty: "medium" });
    r.addClaim({ questionId: "q1", text: "新价", sourceIds: [1], uncertainty: "low" });
    expect(r.staleClaims("2026-12-17T00:00:00Z", 180)).toEqual(["c1"]);
    expect(r.verify("2026-12-17T00:00:00Z").problems.join()).toContain("需刷新");
  });

  test("报告导出：引用编号+分层+不确定性+来源逐字引用齐全", () => {
    const r = fake();
    r.addClaim({ questionId: "q1", text: "官方价 20 美元", sourceIds: [1], uncertainty: "low" });
    const md = r.exportReport("2026-12-17T00:00:00Z");
    expect(md).toContain("# 研究报告：某产品定价");
    expect(md).toContain("[1](一手)");
    expect(md).toContain("不确定性：low");
    expect(md).toContain("> Pro 版每月 20 美元");
    expect(md).toContain("尚无结论");
  });

  test("状态往返：toState/fromState 后核查结果一致，坏状态拒绝", () => {
    const r = fake();
    r.addClaim({ questionId: "q1", text: "官方价 20 美元", sourceIds: [1], uncertainty: "low" });
    const back = ResearchSession.fromState(JSON.parse(JSON.stringify(r.toState())));
    expect(back.verify("2026-12-17T00:00:00Z")).toEqual(r.verify("2026-12-17T00:00:00Z"));
    expect(() => ResearchSession.fromState({ topic: "x", questions: [] })).toThrow(ResearchError);
    expect(() => ResearchSession.fromState(null)).toThrow(ResearchError);
  });
});
