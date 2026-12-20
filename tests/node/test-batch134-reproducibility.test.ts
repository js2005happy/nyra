// 第 134 批守卫：可复现 run 清单 / eval 回归对比 / 流水线账本 / 可观测导出。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildRunManifest, canonicalJson, compareEvalReports, diffRunManifests,
  evalPipelinePath, exportObservability, readEvalPipeline,
  recordEvalPipelineEntry, ReproducibilityError, verifyRunManifest,
} from "../../src/reproducibility.ts";
import { summarizeEval, type EvalReport } from "../../src/eval/runner.ts";
import { handleEval } from "../../src/evalCli.ts";

const input = {
  model: { provider: "deepseek", id: "deepseek-flash", digest: null },
  params: { temperature: 0, maxTurns: 12 },
  tools: [{ name: "read_file", version: "1" }, { name: "shell", version: null }],
  environment: { node: "22", platform: "linux" },
  sourceRevision: "abc123",
};

function report(id: string, statuses: Record<string, "passed" | "failed" | "blocked">,
  patch: Partial<EvalReport> = {}): EvalReport {
  const results = Object.entries(statuses).map(([taskId, status]) => ({
    taskId, category: "code",
    attempts: [{
      taskId, attempt: 1, durationMs: 1, conditionsHash: "c1", status,
      reason: null, checks: [], spentUsd: 0, interventions: 0, modelCalls: 0,
      promptTokens: 0, completionTokens: 0, totalTokens: 0,
    }],
  }));
  return {
    schemaVersion: 1, suite: "nyra-real-tasks-v1", id, createdAt: "2026-12-17T00:00:00Z",
    sourceRevision: "abc", sourceHash: "s", harnessHash: "h", catalogHash: "cat",
    conditions: { provider: "scripted", model: "scripted-v1", maxCostUsd: 0, maxTurns: 1, timeoutMs: 1, inputPer1M: 0, outputPer1M: 0 },
    conditionsHash: "c1", environment: {}, wallDurationMs: 1, finishedAt: "2026-12-17T00:01:00Z",
    parentReport: null, results, summary: summarizeEval(results), ...patch,
  };
}

describe("batch134 reproducibility", () => {
  test("清单指纹与键序/时间无关，改任一钉住项验不过", () => {
    const a = buildRunManifest(input, new Date("2026-12-17T00:00:00Z"));
    const b = buildRunManifest(
      { ...input, params: { maxTurns: 12, temperature: 0 }, tools: [...input.tools].reverse() },
      new Date("2026-12-18T00:00:00Z"));
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.tools.map((t) => t.name)).toEqual(["read_file", "shell"]);
    expect(verifyRunManifest(a)).toBe(true);
    expect(verifyRunManifest({ ...a, params: { temperature: 1 } })).toBe(false);
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
  });

  test("密钥类键/疑似密钥值拒绝入清单，重复工具拒绝", () => {
    expect(() => buildRunManifest({ ...input, params: { apiKey: "x" } }))
      .toThrow(ReproducibilityError);
    expect(() => buildRunManifest({ ...input, environment: { note: "sk-1234567890abcdefghij" } }))
      .toThrow("疑似密钥");
    expect(() => buildRunManifest({ ...input, tools: [input.tools[0]!, input.tools[0]!] }))
      .toThrow("重复钉版");
    expect(() => buildRunManifest({ model: { provider: "", id: "m" } })).toThrow("provider");
  });

  test("清单 diff 报模型/参数/工具/环境变化", () => {
    const a = buildRunManifest(input);
    const b = buildRunManifest({
      ...input, params: { temperature: 0.5, maxTurns: 12 },
      tools: [{ name: "read_file", version: "2" }, { name: "web", version: null }],
      environment: { node: "24", platform: "linux" },
    });
    const d = diffRunManifests(a, b);
    expect(d.sameFingerprint).toBe(false);
    expect(d.modelChanged).toBe(false);
    expect(d.paramsChangedKeys).toEqual(["temperature"]);
    expect(d.toolsAdded).toEqual(["web"]);
    expect(d.toolsRemoved).toEqual(["shell"]);
    expect(d.toolsVersionChanged).toEqual(["read_file"]);
    expect(d.environmentChangedKeys).toEqual(["node"]);
  });

  test("eval 对比：回归/改进/判定，条件变了不可比", () => {
    const base = report("r1", { t1: "passed", t2: "failed", t3: "passed" });
    const cand = report("r2", { t1: "failed", t2: "passed", t3: "passed", t4: "passed" });
    const cmp = compareEvalReports(base, cand);
    expect(cmp.regressions).toEqual([{ taskId: "t1", from: "passed", to: "failed" }]);
    expect(cmp.improvements).toEqual([{ taskId: "t2", from: "failed", to: "passed" }]);
    expect(cmp.newTasks).toEqual(["t4"]);
    expect(cmp.verdict).toBe("fail");
    const ok = compareEvalReports(base, report("r3", { t1: "passed", t2: "passed", t3: "passed" }));
    expect(ok.verdict).toBe("pass");
    const inc = compareEvalReports(base, report("r4", { t1: "passed" }, { conditionsHash: "c2" }));
    expect(inc.comparable).toBe(false);
    expect(inc.verdict).toBe("incomparable");
    expect(inc.incomparableReasons.join()).toContain("conditionsHash");
  });

  test("流水线账本 append/读回/坏行计数，0600", () => {
    const home = mkdtempSync(join(tmpdir(), "nyra-b134-"));
    const base = report("r1", { t1: "passed" });
    const cand = report("r2", { t1: "failed" });
    const cmp = compareEvalReports(base, cand);
    const manifest = buildRunManifest(input);
    recordEvalPipelineEntry(home, cand, { manifest, comparison: cmp });
    writeFileSync(evalPipelinePath(home), "坏行\n", { flag: "a" });
    const { entries, corruptLines } = readEvalPipeline(home);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.verdict).toBe("fail");
    expect(entries[0]!.regressions).toEqual(["t1"]);
    expect(entries[0]!.manifestFingerprint).toBe(manifest.fingerprint);
    expect(corruptLines).toBe(1);
    if (process.platform !== "win32") {
      expect(statSync(evalPipelinePath(home)).mode & 0o777).toBe(0o600);
    }
  });

  test("可观测导出：Prometheus 转义 + OTLP 形状 + trace 汇总；eval compare CLI", async () => {
    const out = exportObservability(
      [{
        traceId: "a".repeat(32), spanId: "b".repeat(16), parentSpanId: null,
        name: "agent.run", kind: "internal", startTimeUnixNano: "1",
        endTimeUnixNano: "2", attributes: {}, events: [],
        status: { code: "error", message: "boom" }, ended: true,
      }],
      { counters: { nyra_spans_total: [{ labels: { name: 'a"b\nc' }, value: 3 }] }, histograms: {} },
      "0.6.0",
    );
    expect(out.prometheus).toContain('# TYPE nyra_spans_total counter');
    expect(out.prometheus).toContain('name="a\\"b\\nc"} 3');
    expect(out.spanCount).toBe(1);
    expect(out.errorSpanCount).toBe(1);
    expect(JSON.stringify(out.otlp)).toContain("resourceSpans");

    const home = mkdtempSync(join(tmpdir(), "nyra-b134-cli-"));
    const basePath = join(home, "base.json");
    const candPath = join(home, "cand.json");
    writeFileSync(basePath, JSON.stringify(report("r1", { t1: "passed" })));
    writeFileSync(candPath, JSON.stringify(report("r2", { t1: "failed" })));
    expect(await handleEval(["compare", basePath, candPath, "--record", "--json"], home, home)).toBe(1);
    expect(readEvalPipeline(home).entries[0]!.verdict).toBe("fail");
    expect(readFileSync(join(import.meta.dir, "../../docs/eval.md"), "utf-8")).toContain("eval compare");
  });
});
