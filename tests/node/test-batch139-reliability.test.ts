// tests/node/test-batch139-reliability.test.ts — 第 139 批守卫。
import { test, expect } from "bun:test";
import { mkdtempSync, appendFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FAILURE_POLICY, retryDecision, runWithRetry, claimIdempotency, claimIdempotencyAsync,
  registerCompensation, registerCompensationAsync, listCompensations, markCompensation,
  appendResourceUsage, appendResourceUsageAsync, summarizeResourceUsage, RESOURCE_LEDGER_FILE,
} from "../../src/reliability.ts";

const dir = () => mkdtempSync(join(tmpdir(), "nyra-rel-"));
const entry = (runId: string, over: Record<string, unknown> = {}) => ({
  runId, durationMs: 100, promptTokens: 10, completionTokens: 5,
  networkBytesIn: 1000, networkBytesOut: 200, storageBytes: 50, calls: 1, spentUsd: 0.01, ...over,
}) as never;

test("失败分类表四类齐全，策略口径钉住", () => {
  expect(Object.keys(FAILURE_POLICY).sort()).toEqual(["model_error", "runtime_error", "tool_error", "verify_error"]);
  expect(FAILURE_POLICY.model_error.autoRetry).toBe(true);
  expect(FAILURE_POLICY.verify_error.autoRetry).toBe(false);
  expect(FAILURE_POLICY.tool_error.compensate).toBe(true);
});

test("retryDecision：退避递增封顶、不可重试/达上限拒绝", () => {
  const info = { class: "model_error" as const, retryable: true };
  expect(retryDecision(info, 1).delayMs).toBe(1000);
  expect(retryDecision(info, 2).delayMs).toBe(2000);
  expect(retryDecision(info, 3).delayMs).toBe(4000);
  expect(retryDecision(info, 4).retry).toBe(false);
  expect(retryDecision({ class: "model_error", retryable: false }, 1).retry).toBe(false);
  expect(retryDecision({ class: "tool_error", retryable: true }, 1).retry).toBe(false);
});

test("runWithRetry：重试后成功；不可重试原样抛", async () => {
  let n = 0; const delays: number[] = [];
  const v = await runWithRetry(async () => { if (++n < 3) throw new Error("429"); return "ok"; },
    { classify: () => ({ class: "model_error", retryable: true }), sleep: async (ms) => { delays.push(ms); } });
  expect(v).toBe("ok"); expect(delays).toEqual([1000, 2000]);
  await expect(runWithRetry(async () => { throw new Error("401"); },
    { classify: () => ({ class: "model_error", retryable: false }), sleep: async () => {} })).rejects.toThrow("401");
});

test("幂等键：首次认领、TTL 内重复回原 ref、过期可重认领、async 同口径", async () => {
  const d = dir();
  const a = claimIdempotency(d, "pay:1", { ref: "r1", now: 1000, ttlMs: 5000 });
  expect(a.claimed).toBe(true);
  const b = claimIdempotency(d, "pay:1", { ref: "r2", now: 2000, ttlMs: 5000 });
  expect(b.claimed).toBe(false); expect(b.ref).toBe("r1");
  const c = await claimIdempotencyAsync(d, "pay:1", { ref: "r3", now: 7000, ttlMs: 5000 });
  expect(c.claimed).toBe(true); expect(c.ref).toBe("r3");
  expect(() => claimIdempotency(d, "")).toThrow();
});

test("补偿登记：重复登记回原条、标记终态不可重复、按 run 过滤", async () => {
  const d = dir();
  const a = registerCompensation(d, { id: "c1", runId: "run1", action: "删除已上传文件", now: 100 });
  expect(a.status).toBe("pending");
  const dup = await registerCompensationAsync(d, { id: "c1", runId: "run1", action: "别的动作", now: 200 });
  expect(dup.action).toBe("删除已上传文件");
  registerCompensation(d, { id: "c2", runId: "run2", action: "退款", now: 300 });
  expect(listCompensations(d, { runId: "run1" }).length).toBe(1);
  expect(markCompensation(d, "c1", "done", 400).status).toBe("done");
  expect(() => markCompensation(d, "c1", "failed")).toThrow("不能重复标记");
  expect(() => markCompensation(d, "nope", "done")).toThrow("不存在");
  expect(listCompensations(d, { status: "pending" }).map((c) => c.id)).toEqual(["c2"]);
});

test("资源账本：汇总时长/token/网络/存储，未知记 incomplete 不估算，坏行计数", async () => {
  const d = dir();
  appendResourceUsage(d, entry("run1"));
  await appendResourceUsageAsync(d, entry("run1", { durationMs: 300, networkBytesIn: null, spentUsd: null }));
  appendResourceUsage(d, entry("run2"));
  appendFileSync(join(d, RESOURCE_LEDGER_FILE), "not json\n");
  const s = summarizeResourceUsage(d);
  expect(s.entries).toBe(3); expect(s.badLines).toBe(1); expect(s.incomplete).toBe(true);
  expect(s.totals.durationMs).toBe(500);
  expect(s.totals.promptTokens).toBe(30);
  expect(s.totals.networkBytesIn).toBe(2000);
  expect(s.byRun["run1"]?.incomplete).toBe(true);
  expect(s.byRun["run2"]?.incomplete).toBe(false);
  expect(summarizeResourceUsage(d, { runId: "run2" }).entries).toBe(1);
  expect(() => appendResourceUsage(d, entry("r", { calls: -1 }))).toThrow();
  if (process.platform !== "win32") expect(statSync(join(d, RESOURCE_LEDGER_FILE)).mode & 0o777).toBe(0o600);
});
