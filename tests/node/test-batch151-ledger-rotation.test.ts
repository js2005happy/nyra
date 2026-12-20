// 第 151 批守卫：账本轮转接线 + 清单哈希链校验 + run 清单落盘。
import { describe, expect, test } from "bun:test";
import {
  appendFileSync, copyFileSync, existsSync, mkdtempSync, readFileSync,
  rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendLedgerLine, ledgerSegmentPaths, rotateLedgerIfNeeded,
} from "../../src/resourceLimits.ts";
import { verifyLedgerSegments, verifyLedgerSegmentsAsync } from "../../src/ledgerVerify.ts";
import {
  appendResourceUsage, claimIdempotency, listCompensations,
  registerCompensation, summarizeResourceUsage,
  COMPENSATION_FILE, IDEMPOTENCY_FILE, RESOURCE_LEDGER_FILE,
} from "../../src/reliability.ts";
import {
  buildRunManifest, evalPipelinePath, persistRunManifest, readEvalPipeline,
  readRunManifest, recordEvalPipelineEntry, RUN_MANIFEST_DIR,
} from "../../src/reproducibility.ts";
import { summarizeEval, type EvalReport } from "../../src/eval/runner.ts";

const dir = () => mkdtempSync(join(tmpdir(), "nyra-b151-"));
const entry = (runId: string) => ({
  runId, durationMs: 100, promptTokens: 10, completionTokens: 5,
  networkBytesIn: 1000, networkBytesOut: 200, storageBytes: 50, calls: 1, spentUsd: 0.01,
});
const manifestInput = {
  model: { provider: "deepseek", id: "deepseek-flash", digest: null },
  params: { temperature: 0 }, tools: [{ name: "shell", version: null }],
  environment: { platform: "linux" }, sourceRevision: "abc123",
};
function fakeReport(id: string): EvalReport {
  const results = [{
    taskId: "t1", category: "code",
    attempts: [{
      taskId: "t1", attempt: 1, durationMs: 1, conditionsHash: "c1", status: "passed" as const,
      reason: null, checks: [], spentUsd: 0, interventions: 0, modelCalls: 0,
      promptTokens: 0, completionTokens: 0, totalTokens: 0,
    }],
  }];
  return {
    schemaVersion: 1, suite: "s1", id, createdAt: "2026-12-17T00:00:00Z",
    sourceRevision: "abc", sourceHash: "s", harnessHash: "h", catalogHash: "cat",
    conditions: { provider: "scripted", model: "m", maxCostUsd: 0, maxTurns: 1, timeoutMs: 1, inputPer1M: 0, outputPer1M: 0 },
    conditionsHash: "c1", environment: {}, wallDurationMs: 1, finishedAt: "2026-12-17T00:01:00Z",
    parentReport: null, results, summary: summarizeEval(results),
  };
}

describe("batch151 ledger rotation + run manifest persist", () => {
  test("清单哈希链校验：轮转后全过，改段/删段/未登记段全报", async () => {
    const home = dir();
    const path = join(home, "audit.jsonl");
    expect(verifyLedgerSegments(path)).toEqual({ ok: true, segments: 0, problems: [] });
    appendLedgerLine(path, JSON.stringify({ n: 1 }));
    expect(rotateLedgerIfNeeded(path, 1)).toBe(true);
    appendLedgerLine(path, JSON.stringify({ n: 2 }));
    expect(rotateLedgerIfNeeded(path, 1)).toBe(true);
    const ok = verifyLedgerSegments(path);
    expect(ok.ok).toBe(true);
    expect(ok.segments).toBe(2);
    expect((await verifyLedgerSegmentsAsync(path)).ok).toBe(true);
    const { archived } = ledgerSegmentPaths(path);
    appendFileSync(archived[0]!, "篡改\n");
    const tampered = verifyLedgerSegments(path);
    expect(tampered.ok).toBe(false);
    expect(tampered.problems.join()).toContain("哈希不符");
    rmSync(archived[1]!);
    expect(verifyLedgerSegments(path).problems.join()).toContain("归档段缺失");
    copyFileSync(archived[0]!, `${path}.000099`);
    expect(verifyLedgerSegments(path).problems.join()).toContain("未登记");
  });

  test("资源账本达阈值自动分段，汇总跨段且缺段明示不完整", () => {
    const home = dir();
    const prev = process.env["NYRA_LIMIT_LEDGER_SEGMENT_BYTES"];
    process.env["NYRA_LIMIT_LEDGER_SEGMENT_BYTES"] = "65536";
    try {
      for (let i = 0; i < 400; i++) appendResourceUsage(home, entry("r1"));
    } finally {
      if (prev === undefined) delete process.env["NYRA_LIMIT_LEDGER_SEGMENT_BYTES"];
      else process.env["NYRA_LIMIT_LEDGER_SEGMENT_BYTES"] = prev;
    }
    const { archived } = ledgerSegmentPaths(join(home, RESOURCE_LEDGER_FILE));
    expect(archived.length).toBeGreaterThanOrEqual(1);
    const sum = summarizeResourceUsage(home);
    expect(sum.entries).toBe(400);
    expect(sum.totals.calls).toBe(400);
    expect(sum.missingSegments).toBe(0);
    expect(verifyLedgerSegments(join(home, RESOURCE_LEDGER_FILE)).ok).toBe(true);
    rmSync(archived[0]!);
    const broken = summarizeResourceUsage(home);
    expect(broken.missingSegments).toBe(1);
    expect(broken.incomplete).toBe(true);
    expect(broken.entries).toBeLessThan(400);
  });

  test("幂等/补偿账本跨段读：轮转后重复认领与登记仍认得", () => {
    const home = dir();
    expect(claimIdempotency(home, "k1", { ref: "ref-1" }).claimed).toBe(true);
    registerCompensation(home, { id: "c1", runId: "r1", action: "撤销" });
    expect(rotateLedgerIfNeeded(join(home, IDEMPOTENCY_FILE), 1)).toBe(true);
    expect(rotateLedgerIfNeeded(join(home, COMPENSATION_FILE), 1)).toBe(true);
    const dup = claimIdempotency(home, "k1");
    expect(dup.claimed).toBe(false);
    expect(dup.ref).toBe("ref-1");
    expect(listCompensations(home).map((c) => c.id)).toEqual(["c1"]);
    expect(registerCompensation(home, { id: "c1", runId: "r1", action: "撤销" }).status).toBe("pending");
    expect(listCompensations(home)).toHaveLength(1);
  });

  test("eval 流水线账本跨段读，缺段计数", () => {
    const home = dir();
    recordEvalPipelineEntry(home, fakeReport("r1"));
    expect(rotateLedgerIfNeeded(evalPipelinePath(home), 1)).toBe(true);
    recordEvalPipelineEntry(home, fakeReport("r2"));
    const read = readEvalPipeline(home);
    expect(read.entries.map((e) => e.reportId)).toEqual(["r1", "r2"]);
    expect(read.missingSegments).toBe(0);
    const { archived } = ledgerSegmentPaths(evalPipelinePath(home));
    rmSync(archived[0]!);
    const broken = readEvalPipeline(home);
    expect(broken.entries.map((e) => e.reportId)).toEqual(["r2"]);
    expect(broken.missingSegments).toBe(1);
  });

  test("run 清单落盘默认关，显式开才写、去重、读回复核", () => {
    const home = dir();
    const manifest = buildRunManifest(manifestInput);
    const off = persistRunManifest(home, manifest);
    expect(off.persisted).toBe(false);
    expect(off.reason).toContain("默认关");
    expect(existsSync(join(home, RUN_MANIFEST_DIR))).toBe(false);
    const on = persistRunManifest(home, manifest, { enabled: true });
    expect(on.persisted).toBe(true);
    expect(on.deduplicated).toBe(false);
    if (process.platform !== "win32") {
      expect(statSync(on.path!).mode & 0o777).toBe(0o600);
    }
    const again = persistRunManifest(home, manifest, { enabled: true });
    expect(again.deduplicated).toBe(true);
    expect(readRunManifest(home, manifest.fingerprint).fingerprint).toBe(manifest.fingerprint);
    // 索引账本只记一条（去重不重复记）
    const index = readFileSync(join(home, "run-manifests.jsonl"), "utf-8").trim().split("\n");
    expect(index).toHaveLength(1);
    // 指纹验不过的清单拒绝落盘；读回被改过的文件明示
    expect(() => persistRunManifest(home, { ...manifest, params: { temperature: 9 } }, { enabled: true }))
      .toThrow("验不过");
    writeFileSync(on.path!, JSON.stringify({ ...manifest, params: { temperature: 9 } }));
    expect(() => readRunManifest(home, manifest.fingerprint)).toThrow("对不上");
    expect(() => persistRunManifest(home, manifest, { enabled: true })).toThrow("拒绝覆盖");
    expect(() => readRunManifest(home, "../etc/passwd")).toThrow("64 位");
  });

  test("eval 记录顺带落盘同默认关，env 开才写", () => {
    const home = dir();
    const manifest = buildRunManifest(manifestInput);
    const prev = process.env["NYRA_RUN_MANIFEST_PERSIST"];
    delete process.env["NYRA_RUN_MANIFEST_PERSIST"];
    try {
      recordEvalPipelineEntry(home, fakeReport("r1"), { manifest });
      expect(existsSync(join(home, RUN_MANIFEST_DIR))).toBe(false);
      process.env["NYRA_RUN_MANIFEST_PERSIST"] = "1";
      recordEvalPipelineEntry(home, fakeReport("r2"), { manifest });
      expect(readRunManifest(home, manifest.fingerprint).sourceRevision).toBe("abc123");
    } finally {
      if (prev === undefined) delete process.env["NYRA_RUN_MANIFEST_PERSIST"];
      else process.env["NYRA_RUN_MANIFEST_PERSIST"] = prev;
    }
  });
});
