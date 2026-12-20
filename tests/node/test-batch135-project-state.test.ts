// 第 135 批守卫：持续项目伙伴状态 / 卡住检测 / 汇总导出（假数据）。
import { describe, expect, test } from "bun:test";
import {
  detectStuck, exportProjectSummary, projectFromGoal, ProjectStateError,
  ProjectTracker, summarizeProject, validateProjectState,
} from "../../src/projectState.ts";

const T0 = "2026-12-01T00:00:00Z";
const NOW = "2026-12-17T00:00:00Z";

function tracker(): ProjectTracker {
  const p = new ProjectTracker("假项目", "把假功能做完并验证", T0, "proj_fake");
  p.recordProgress("骨架落地", "2026-12-02T00:00:00Z");
  return p;
}

describe("batch135 project state", () => {
  test("结构与校验：空目标/坏时间/超上限明示拒绝", () => {
    expect(() => new ProjectTracker("x", "  ", T0)).toThrow(ProjectStateError);
    expect(() => new ProjectTracker("x", "目标", "不是时间")).toThrow(ProjectStateError);
    const p = tracker();
    expect(() => p.addCommitment("交货", "明天")).toThrow(ProjectStateError);
    expect(() => p.addRisk("风险", "critical" as never)).toThrow(ProjectStateError);
    expect(p.toState().lastProgressAt).toBe("2026-12-02T00:00:00.000Z");
  });

  test("决策替代/风险/卡点/承诺生命周期，重复结算拒绝", () => {
    const p = tracker();
    const d1 = p.addDecision("先做本地版", { rationale: "无云资源", now: T0 });
    const d2 = p.addDecision("改做混合版", { supersedes: d1.id, now: T0 });
    expect(p.toState().decisions[0]?.status).toBe("superseded");
    expect(p.toState().decisions[0]?.supersededBy).toBe(d2.id);
    expect(() => p.addDecision("再替", { supersedes: d1.id })).toThrow(ProjectStateError);
    const r = p.addRisk("真机未验", "high", T0);
    p.setRiskStatus(r.id, "mitigated", T0);
    const b = p.addBlocker("等账号", { owner: "机主", now: T0 });
    p.resolveBlocker(b.id, T0);
    expect(() => p.resolveBlocker(b.id)).toThrow(ProjectStateError);
    const c = p.addCommitment("周五交演示", "2026-12-20T00:00:00Z", { now: T0 });
    p.settleCommitment(c.id, "done", T0);
    expect(() => p.settleCommitment(c.id, "dropped")).toThrow(ProjectStateError);
  });

  test("卡住检测：超期无进展/承诺超期/卡点久开/高风险久开全明示", () => {
    const p = tracker();
    p.addCommitment("交第一版", "2026-12-10T00:00:00Z", { owner: "我", now: T0 });
    p.addBlocker("等真接口", { now: T0 });
    p.addRisk("数据丢失", "high", T0);
    p.addRisk("小抖动", "low", T0);
    const kinds = detectStuck(p.toState(), NOW).map((f) => f.kind).sort();
    expect(kinds).toEqual(["blocker_open_long", "commitment_overdue", "risk_high_open", "stale"]);
    const overdue = detectStuck(p.toState(), NOW).find((f) => f.kind === "commitment_overdue");
    expect(overdue?.ageDays).toBe(7);
    expect(overdue?.detail).toContain("已超期");
  });

  test("无进展与暂停口径：新建无进展判 no_progress，暂停不判卡住", () => {
    const p = new ProjectTracker("新项目", "目标", T0, "proj_new");
    expect(detectStuck(p.toState(), NOW).map((f) => f.kind)).toEqual(["no_progress"]);
    p.setStatus("paused", NOW);
    expect(detectStuck(p.toState(), NOW)).toEqual([]);
    expect(summarizeProject(p.toState(), NOW).health).toBe("paused");
    const fresh = tracker();
    fresh.recordProgress("刚推进", "2026-12-16T00:00:00Z");
    expect(detectStuck(fresh.toState(), NOW)).toEqual([]);
    expect(summarizeProject(fresh.toState(), NOW).health).toBe("on_track");
  });

  test("汇总健康口径与下一截止", () => {
    const p = tracker();
    p.recordProgress("推进中", "2026-12-16T00:00:00Z");
    p.addBlocker("小卡点", { now: "2026-12-16T00:00:00Z" });
    p.addCommitment("晚截止", "2026-12-25T00:00:00Z", { now: T0 });
    p.addCommitment("早截止", "2026-12-20T00:00:00Z", { now: T0 });
    const s = summarizeProject(p.toState(), NOW);
    expect(s.health).toBe("at_risk");
    expect(s.nextDueAt).toBe("2026-12-20T00:00:00.000Z");
    expect(s.openCommitments).toBe(2);
    expect(s.overdueCommitments).toBe(0);
  });

  test("导出 Markdown 全节齐、超期明示、空节写无；往返与 goal 派生", () => {
    const p = tracker();
    const d1 = p.addDecision("旧方案", { now: T0 });
    p.addDecision("新方案", { supersedes: d1.id, now: T0 });
    p.addCommitment("交第一版", "2026-12-10T00:00:00Z", { now: T0 });
    const md = exportProjectSummary([p.toState()], NOW);
    for (const section of ["项目状态汇总", "卡住检测", "决策", "风险", "卡点", "承诺", "近期进展"])
      expect(md).toContain(section);
    expect(md).toContain("已超期");
    expect(md).toContain("已被");
    expect(md).toContain("- 无");
    expect(exportProjectSummary([], NOW)).toContain("（无项目）");
    const round = ProjectTracker.fromState(JSON.parse(JSON.stringify(p.toState())));
    expect(round.toState()).toEqual(p.toState());
    expect(() => validateProjectState({ ...p.toState(), status: "running" })).toThrow(ProjectStateError);
    const dup = p.toState();
    dup.risks.push({ id: dup.decisions[0]!.id, text: "撞号", severity: "low", status: "open", at: T0, updatedAt: T0 });
    expect(() => validateProjectState(dup)).toThrow(ProjectStateError);
    const fromGoal = projectFromGoal({
      id: "goal_fake", statement: "假目标", status: "active",
      createdAt: T0, updatedAt: NOW,
      checklist: [
        { title: "第一项", status: "verified", updatedAt: "2026-12-16T00:00:00Z" },
        { title: "第二项", status: "failed", updatedAt: "2026-12-16T00:00:00Z" },
        { title: "第三项", status: "pending", updatedAt: T0 },
      ],
    });
    expect(fromGoal.progress).toHaveLength(1);
    expect(fromGoal.blockers).toHaveLength(1);
    expect(fromGoal.decisions).toEqual([]);
  });
});
