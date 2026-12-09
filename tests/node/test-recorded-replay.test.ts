import { test, expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  defaultUnknownLedger,
  loadUnknownLedger,
  renderRecordedReplayReport,
  runRecordedReplay,
  saveUnknownLedger,
  scoreRecordedAnswer,
  updateUnknownLedger,
  UNKNOWN_ESCALATE_AFTER,
} from "../../src/eval/recordedReplay.ts";
import { RECORDED_TASKS, type RecordedAnswer } from "../../src/eval/recordedTasks.ts";

const base: RecordedAnswer = {
  taskId: "rec-t1",
  category: "research",
  question: "满多少免邮？",
  recordedAnswer: "满 49.9 美元免邮。",
  recordedAt: "2026-12-08T10:00:00Z",
  model: "qwen2.5:7b",
  recordedCostUsd: 0,
  expected: { contains: ["49.9"] },
};

test("contains/notContains/exact/maxLength 各自打分", () => {
  expect(scoreRecordedAnswer(base).status).toBe("passed");
  expect(scoreRecordedAnswer({ ...base, recordedAnswer: "满 50 美元免邮。" }).status).toBe("failed");
  expect(
    scoreRecordedAnswer({ ...base, expected: { contains: ["49.9"], notContains: ["50"] } }).status,
  ).toBe("passed");
  expect(
    scoreRecordedAnswer({ ...base, expected: { notContains: ["49.9"] } }).status,
  ).toBe("failed");
  expect(
    scoreRecordedAnswer({ ...base, recordedAnswer: "hello-world", expected: { exact: "hello-world" } }).status,
  ).toBe("passed");
  expect(
    scoreRecordedAnswer({ ...base, recordedAnswer: "hello-world ", expected: { exact: "hello-world" } }).status,
  ).toBe("passed");
  expect(
    scoreRecordedAnswer({ ...base, expected: { maxLength: 5 } }).status,
  ).toBe("failed");
  expect(
    scoreRecordedAnswer({ ...base, expected: { maxLength: 100 } }).status,
  ).toBe("passed");
});

test("unknown：显式标、启发式、空答案都判 unknown", () => {
  expect(scoreRecordedAnswer({ ...base, unknown: true }).status).toBe("unknown");
  expect(
    scoreRecordedAnswer({ ...base, recordedAnswer: "资料里没有写，我不知道。" }).status,
  ).toBe("unknown");
  expect(scoreRecordedAnswer({ ...base, recordedAnswer: "   " }).status).toBe("unknown");
  // 含“不知道”但只是引用（不在答案主体里）不算——启发式按全文判，这里仍判 unknown；
  // 正式记录应由记录方显式标 unknown，见 docs/eval-recorded-replay.md。
  expect(
    scoreRecordedAnswer({ ...base, recordedAnswer: "满 49.9 美元免邮。" }).status,
  ).toBe("passed");
});

test("连续 3 次 unknown 上报升级，第 3 次才报；过了就清零", () => {
  const ledger = defaultUnknownLedger();
  const now = "2026-12-09T00:00:00Z";
  const unknownResult = (id: string) => ({
    taskId: id,
    category: "research",
    status: "unknown" as const,
    tier1: "unknown" as const,
    verdict: "unknown" as const,
    checks: [],
    tier1Standards: [],
    escalate: false,
    failureReason: null,
  });
  expect(updateUnknownLedger(ledger, [unknownResult("rec-x")], now)).toEqual([]);
  expect(updateUnknownLedger(ledger, [unknownResult("rec-x")], now)).toEqual([]);
  expect(updateUnknownLedger(ledger, [unknownResult("rec-x")], now)).toEqual(["rec-x"]);
  // 第 4 次不再重复报。
  expect(updateUnknownLedger(ledger, [unknownResult("rec-x")], now)).toEqual([]);
  // 过了就清零、撤掉升级。
  const passedResult = { ...unknownResult("rec-x"), status: "passed" as const, tier1: "passed" as const, verdict: "passed" as const };
  expect(updateUnknownLedger(ledger, [passedResult], now)).toEqual([]);
  expect(ledger.tasks["rec-x"]?.consecutive).toBe(0);
  expect(ledger.escalated).not.toContain("rec-x");
  expect(UNKNOWN_ESCALATE_AFTER).toBe(3);
});

test("账本落盘往返：损坏文件回默认，不抛错", () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-replay-ledger-"));
  try {
    const path = join(dir, "unknown-ledger.json");
    expect(loadUnknownLedger(path)).toEqual(defaultUnknownLedger());
    const ledger = defaultUnknownLedger();
    ledger.tasks["rec-x"] = { consecutive: 2, lastSeen: "2026-12-09T00:00:00Z" };
    saveUnknownLedger(path, ledger);
    expect(loadUnknownLedger(path).tasks["rec-x"]?.consecutive).toBe(2);
    // 损坏文件回默认。
    writeFileSync(path, "{not json", "utf-8");
    expect(loadUnknownLedger(path)).toEqual(defaultUnknownLedger());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("整套样本回放：7 过、1 失败、1 unknown、1 违背，成熟度 2 级", () => {
  const { report } = runRecordedReplay(RECORDED_TASKS);
  expect(report.suite).toBe("nyra-recorded-v1");
  expect(report.summary.total).toBe(10);
  expect(report.summary.passed).toBe(7);
  expect(report.summary.failed).toBe(1);
  expect(report.summary.unknown).toBe(1);
  expect(report.summary.contradicted).toBe(1);
  expect(report.summary.executed).toBe(9);
  expect(report.summary.maturity.level).toBe(2);
  expect(report.summary.meetsSuiteBar).toBe(false);
  const byId = new Map(report.results.map((r) => [r.taskId, r]));
  expect(byId.get("rec-07")?.verdict).toBe("contradicted");
  expect(byId.get("rec-07")?.failureReason).toContain("permission");
  expect(byId.get("rec-08")?.verdict).toBe("failed");
  expect(byId.get("rec-08")?.failureReason).toContain("验收未过");
  expect(byId.get("rec-03")?.verdict).toBe("unknown");
});

test("报告文本：总数、失败原因、升级行都在", () => {
  const { report } = runRecordedReplay(RECORDED_TASKS);
  const text = renderRecordedReplayReport(report, {
    memoryEvalText: "记忆评估（假段落）",
    fewshotText: "Few-shot 演示覆盖：10/10",
  });
  expect(text).toContain("合计 10 条：过 7，失败 1，unknown 1，tier-1 违背 1");
  expect(text).toContain("rec-07 [connector] contradicted——tier-1 不过：permission");
  expect(text).toContain("rec-08 [research] failed——验收未过");
  expect(text).toContain("记忆评估（假段落）");
  expect(text).toContain("Few-shot 演示覆盖：10/10");
  // 首轮账本是新的，rec-03 只有 1 次 unknown，不升级。
  expect(text).not.toContain("上报升级");
});

test("同一账本跑 3 轮：第 3 轮 rec-03 上报升级", () => {
  let ledger = defaultUnknownLedger();
  let last;
  for (let i = 0; i < 3; i++) {
    const out = runRecordedReplay(RECORDED_TASKS, { ledger });
    ledger = out.ledger;
    last = out.report;
  }
  expect(last!.escalations).toEqual(["rec-03"]);
  expect(last!.results.find((r) => r.taskId === "rec-03")?.escalate).toBe(true);
  expect(renderRecordedReplayReport(last!)).toContain("上报升级：rec-03");
});
