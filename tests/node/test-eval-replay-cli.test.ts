import { test, expect, afterEach } from "bun:test";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleEval } from "../../src/evalCli.ts";

const dirs: string[] = [];
function tmpHome(): string {
  const p = mkdtempSync(join(tmpdir(), "nyra-eval-replay-cli-"));
  dirs.push(p);
  return p;
}
afterEach(() => {
  for (const p of dirs.splice(0)) rmSync(p, { recursive: true, force: true });
});

async function runCli(home: string, args: string[]): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const origLog = console.log;
  console.log = (...a: unknown[]) => {
    lines.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
  };
  try {
    const code = await handleEval(args, home, home);
    return { code, out: lines.join("\n") };
  } finally {
    console.log = origLog;
  }
}

test("nyra eval replay：文本报告有总数与逐条判定，失败/违背时退出码 3", async () => {
  const home = tmpHome();
  const { code, out } = await runCli(home, ["replay", "--no-memory"]);
  expect(code).toBe(3);
  expect(out).toContain("录制答案离线回放（nyra-recorded-v1");
  expect(out).toContain("合计 10 条：过 7，失败 1，unknown 1，tier-1 违背 1");
  expect(out).toContain("rec-07 [connector] contradicted");
  expect(out).toContain("rec-08 [research] failed");
  expect(out).toContain("Few-shot 演示覆盖：10/10");
  // unknown 账本落盘（<home>/eval-recorded/unknown-ledger.json）。
  expect(existsSync(join(home, "eval-recorded", "unknown-ledger.json"))).toBe(true);
});

test("nyra eval replay --json：可解析，数字与文本一致", async () => {
  const home = tmpHome();
  const { code, out } = await runCli(home, ["replay", "--no-memory", "--json"]);
  expect(code).toBe(3);
  const parsed = JSON.parse(out) as {
    suite: string;
    summary: { total: number; passed: number; failed: number; unknown: number; contradicted: number };
    fewshotCoverage: { coverage: number };
    memoryEval: unknown;
  };
  expect(parsed.suite).toBe("nyra-recorded-v1");
  expect(parsed.summary).toMatchObject({ total: 10, passed: 7, failed: 1, unknown: 1, contradicted: 1 });
  expect(parsed.fewshotCoverage.coverage).toBe(1);
  expect(parsed.memoryEval).toBeNull();
});

test("nyra eval replay --task：只跑一条，通过时退出码 0", async () => {
  const home = tmpHome();
  const { code, out } = await runCli(home, ["replay", "--task", "rec-01", "--no-memory"]);
  expect(code).toBe(0);
  expect(out).toContain("合计 1 条：过 1，失败 0，unknown 0，tier-1 违背 0");
  expect(out).toContain("rec-01 [research] passed");
  expect(out).not.toContain("rec-02");
});

test("nyra eval replay --task 不存在报错", async () => {
  const home = tmpHome();
  await expect(runCli(home, ["replay", "--task", "rec-nope", "--no-memory"])).rejects.toThrow(
    "没有这个录制任务：rec-nope",
  );
});

test("nyra eval replay --out：报告文件落盘，含记忆评估", async () => {
  const home = tmpHome();
  const { code } = await runCli(home, ["replay", "--out", "replay-report.json"]);
  expect(code).toBe(3);
  const parsed = JSON.parse(readFileSync(join(home, "replay-report.json"), "utf-8")) as {
    summary: { total: number };
    memoryEval: { summary: { pathA: { meanRecall: number }; pathB: { meanRecall: number } } } | null;
  };
  expect(parsed.summary.total).toBe(10);
  expect(parsed.memoryEval).not.toBeNull();
  expect(parsed.memoryEval!.summary.pathA.meanRecall).toBeGreaterThan(
    parsed.memoryEval!.summary.pathB.meanRecall,
  );
});

test("同一 home 连跑 3 次 replay：第 3 次 rec-03 上报升级", async () => {
  const home = tmpHome();
  let out = "";
  for (let i = 0; i < 3; i++) {
    out = (await runCli(home, ["replay", "--no-memory"])).out;
  }
  expect(out).toContain("上报升级：rec-03");
  expect(out).toContain("rec-03 [research] unknown（连续 3 次 unknown，上报升级）");
});

test("4 个新运行事件已登记进 EVENT_FIELDS", () => {
  const runs = readFileSync(join(import.meta.dir, "../../src/runs.ts"), "utf-8");
  for (const name of [
    "eval_recorded_replayed",
    "eval_tier1_contradicted",
    "eval_memory_measured",
    "eval_unknown_escalated",
  ]) {
    expect(runs).toContain(`${name}: [`);
  }
});
