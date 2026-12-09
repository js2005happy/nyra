import { test, expect } from "bun:test";
import {
  checkFewshotCoverage,
  FEWSHOT_DEMOS,
  renderFewshotCoverageSection,
} from "../../src/eval/fewshotDemos.ts";
import { RECORDED_TASKS } from "../../src/eval/recordedTasks.ts";

const taskIds = RECORDED_TASKS.map((t) => t.taskId);

test("演示集形状：4 条演示，每条有能力、来源与覆盖", () => {
  expect(FEWSHOT_DEMOS.length).toBe(4);
  for (const d of FEWSHOT_DEMOS) {
    expect(d.capability.length).toBeGreaterThan(0);
    expect(d.source.length).toBeGreaterThan(0);
    expect(d.input.length).toBeGreaterThan(0);
    expect(d.expected.length).toBeGreaterThan(0);
    expect(d.covers.length).toBeGreaterThan(0);
  }
  const ids = FEWSHOT_DEMOS.map((d) => d.id);
  expect(new Set(ids).size).toBe(ids.length);
});

test("覆盖：10 条录制任务全被覆盖，4 条演示全用上", () => {
  const c = checkFewshotCoverage(FEWSHOT_DEMOS, taskIds);
  expect(c.totalTasks).toBe(10);
  expect(c.coveredTasks).toBe(10);
  expect(c.coverage).toBe(1);
  expect(c.uncoveredTasks).toEqual([]);
  expect(c.unusedDemos).toEqual([]);
  expect(renderFewshotCoverageSection(c)).toContain(
    "Few-shot 演示覆盖：10/10 条任务有演示覆盖（100%），4 条演示。",
  );
});

test("覆盖检查能报出没覆盖的任务与没用上的演示", () => {
  // 去掉一条演示 → 它覆盖的任务露出来。
  const fewer = FEWSHOT_DEMOS.filter((d) => d.id !== "demo-code-rule");
  const c1 = checkFewshotCoverage(fewer, taskIds);
  expect(c1.uncoveredTasks).toEqual(["rec-02"]);
  expect(c1.coveredTasks).toBe(9);
  // 加一条不覆盖任何任务的演示 → 报没用上。
  const extra = [
    ...FEWSHOT_DEMOS,
    {
      id: "demo-unused",
      capability: "没用上的能力",
      source: "测试",
      input: "x",
      expected: "y",
      covers: ["rec-nope"],
    },
  ];
  const c2 = checkFewshotCoverage(extra, taskIds);
  expect(c2.unusedDemos).toEqual(["demo-unused"]);
  expect(c2.uncoveredTasks).toEqual([]);
});

test("每条录制任务恰好归到一个演示的能力上（不重不漏）", () => {
  const covered: string[] = FEWSHOT_DEMOS.flatMap((d) => d.covers);
  expect(new Set(covered).size).toBe(covered.length);
  expect([...covered].sort()).toEqual([...taskIds].sort());
});
