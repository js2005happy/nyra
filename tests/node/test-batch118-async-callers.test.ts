// tests/node/test-batch118-async-callers.test.ts — 第 118 批。
// 钉住：gateway/statsCli/costCli/usageMeter/caps pauses 同步调用方
// 切 async 双生（117 残余关闭）、McpCostTracker reserve/settle 锁内
// appendLocked async 化（同一把 mcp-spend 锁、fail-closed 文案与
// 账本格式逐字不变）；同步版保留不删。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpCostTracker } from "../../src/mcpCost.ts";
import { formatMonthLine, formatMonthLineAsync, handleStats, handleStatsAsync } from "../../src/statsCli.ts";
import { handleCost, handleCostAsync } from "../../src/costCli.ts";
import { buildUsageReport, buildUsageReportAsync } from "../../src/usageMeter.ts";
import { usageMainAsync } from "../../src/usageCli.ts";
import { handleCaps, handleCapsAsync, setCap } from "../../src/costCaps.ts";
import { UsageLedger } from "../../src/usageLedger.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = () => mkdtempSync(join(tmpdir(), "nyra-b118-"));

async function capture(fn: () => number | Promise<number>): Promise<{ code: number; out: string }> {
  const orig = process.stdout.write.bind(process.stdout);
  const origLog = console.log;
  let out = "";
  process.stdout.write = ((chunk: string) => { out += chunk; return true; }) as typeof process.stdout.write;
  console.log = (...args: unknown[]) => { out += args.map(String).join(" ") + "\n"; };
  try {
    return { code: await fn(), out };
  } finally {
    process.stdout.write = orig;
    console.log = origLog;
  }
}

test("batch118: reserve/settle async 双生与同步同账（pending 占额度、failed 冲正、blocked 文案）", async () => {
  const home = tmpHome();
  try {
    const tracker = new McpCostTracker(home);
    const cfg = { mcp_cost_limit_usd: 1, mcp_tool_costs: { "s.a": 0.6 } };
    const r1 = await tracker.reserveBeforeCallAsync(cfg, "s", "a");
    expect(r1.blocked).toBeNull();
    expect(r1.reservationId).toBeTruthy();
    // pending 已占额度：第二笔 0.6 + 0.6 > 1 必须 blocked，文案与同步口径一致。
    const r2 = await tracker.reserveBeforeCallAsync(cfg, "s", "a");
    expect(r2.reservationId).toBeNull();
    expect(r2.blocked).toContain("MCP 成本上限已到");
    expect(await tracker.totalUsdAsync()).toBeCloseTo(0.6);
    expect(tracker.totalUsd()).toBeCloseTo(0.6);
    // settle failed 冲正 pending，额度释放。
    const rec = await tracker.settleReservationAsync(r1.reservationId, "s", "a", r1.estimate_usd, true);
    expect(rec.status).toBe("failed");
    expect(rec.total_usd_after).toBeCloseTo(0);
    const r3 = await tracker.reserveBeforeCallAsync(cfg, "s", "a");
    expect(r3.blocked).toBeNull();
    const rec2 = await tracker.settleReservationAsync(r3.reservationId, "s", "a", r3.estimate_usd, false);
    expect(rec2.status).toBe("called");
    expect(rec2.total_usd_after).toBeCloseTo(0.6);
    // 账本行格式与同步版一致：键集合不变。
    const lines = readFileSync(join(home, "mcp_spend.jsonl"), "utf-8").trim().split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines.map((l) => l["status"])).toEqual(["pending", "blocked_over_limit", "failed", "pending", "called"]);
    for (const l of lines) {
      expect(Object.keys(l).sort()).toEqual(
        l["id"] ? ["estimate_usd", "id", "server", "status", "tool", "total_usd_after", "ts"]
          : ["estimate_usd", "server", "status", "tool", "total_usd_after", "ts"],
      );
    }
    // recordAsync 同锁追加。
    await tracker.recordAsync("s", "b", 0.1, "called");
    expect(await tracker.totalUsdAsync()).toBeCloseTo(0.7);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch118: 并发 reserveAsync 不穿透上限（锁内 await 仍串行临界区）", async () => {
  const home = tmpHome();
  try {
    const tracker = new McpCostTracker(home);
    const cfg = { mcp_cost_limit_usd: 1, mcp_tool_costs: { "s.a": 0.6 } };
    const [a, b] = await Promise.all([
      tracker.reserveBeforeCallAsync(cfg, "s", "a"),
      tracker.reserveBeforeCallAsync(cfg, "s", "a"),
    ]);
    const ok = [a, b].filter((r) => r.blocked === null);
    const blocked = [a, b].filter((r) => r.blocked !== null);
    expect(ok.length).toBe(1);
    expect(blocked.length).toBe(1);
    expect(await tracker.totalUsdAsync()).toBeCloseTo(0.6);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch118: stats/cost async 双生输出与同步逐字一致", async () => {
  const home = tmpHome();
  try {
    const ledger = new UsageLedger(home);
    ledger.recordDelta(
      { prompt_tokens: 100, completion_tokens: 0, total_tokens: 100, calls: 1 } as never,
      null, 0.5, null, "fake-1", new Date(), "bot-a",
    );
    await new McpCostTracker(home).recordAsync("s", "a", 0.25, "called");
    expect(await formatMonthLineAsync(home)).toBe(formatMonthLine(home));
    const syncJson = await capture(() => handleStats(["--json"], home));
    const asyncJson = await capture(() => handleStatsAsync(["--json"], home));
    expect(asyncJson).toEqual(syncJson);
    const syncStats = await capture(() => handleStats([], home));
    const asyncStats = await capture(() => handleStatsAsync([], home));
    expect(asyncStats).toEqual(syncStats);
    expect(await handleStatsAsync(["bogus"], home)).toBe(2);
    const cfg = { pricing: { "fake-1": { inputPer1M: 1, outputPer1M: 2 } } };
    const syncCost = await capture(() => handleCost(["--show"], cfg, "fake-1", { home }));
    const asyncCost = await capture(() => handleCostAsync(["--show"], cfg, "fake-1", { home }));
    expect(asyncCost).toEqual(syncCost);
    const syncCostJson = await capture(() => handleCost(["--show", "--json"], cfg, "fake-1", { home }));
    const asyncCostJson = await capture(() => handleCostAsync(["--show", "--json"], cfg, "fake-1", { home }));
    expect(asyncCostJson).toEqual(syncCostJson);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch118: usageMeter/caps pauses async 双生与同步同账", async () => {
  const home = tmpHome();
  try {
    setCap(home, "agent:bot-a", { dayUsd: 1, reason: "测试" });
    new UsageLedger(home).recordDelta(
      { prompt_tokens: 10, completion_tokens: 0, total_tokens: 10, calls: 1 } as never,
      null, 0.1, null, "fake-1", new Date(), "bot-a",
    );
    const pause = {
      id: "p1", at: "2026-12-01T00:00:00.000Z", status: "paused", agent: "bot-a",
      scope: "agent:bot-a:day", capUsd: 1, capTokens: null, spentUsd: 1.2,
      spentTokens: 10, taskId: null, runId: null, checkpointRef: null,
      decidedBy: null, decidedAt: null, note: null,
    };
    writeFileSync(join(home, "cost-pauses.json"), JSON.stringify({ version: 1, pauses: [pause] }));
    expect(await buildUsageReportAsync(home)).toEqual(buildUsageReport(home));
    expect((await buildUsageReportAsync(home, "bot-a")).agents[0]?.paused).toBe(true);
    const syncPauses = await capture(() => handleCaps(["pauses"], home));
    const asyncPauses = await capture(() => handleCapsAsync(["pauses"], home));
    expect(asyncPauses).toEqual(syncPauses);
    const syncPausesJson = await capture(() => handleCaps(["pauses", "--json"], home));
    const asyncPausesJson = await capture(() => handleCapsAsync(["pauses", "--json"], home));
    expect(asyncPausesJson).toEqual(syncPausesJson);
    const usage = await capture(() => usageMainAsync(["--json"], home));
    expect(usage.code).toBe(0);
    expect(JSON.parse(usage.out)).toEqual(buildUsageReport(home));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch118: 源码守卫——生产 async 调用方已切双生、同步版保留", () => {
  const gw = readSrc("src/gateway.ts");
  const mcpCall = gw.slice(gw.indexOf("async mcpCall"), gw.indexOf("// -- schedule"));
  expect(mcpCall).toContain("estimateLineAsync");
  expect(mcpCall).toContain("reserveBeforeCallAsync");
  expect(mcpCall).toContain("settleReservationAsync");
  expect(mcpCall).not.toContain(".reserveBeforeCall(");
  expect(gw).toContain("await this.mcpToolsAsync()");
  expect(gw).toContain("await this.mcpCost.totalUsdAsync()");
  expect(gw).toContain("await this.budgetSummaryAsync()");
  // 同步契约保留：settingsView/info 同步面仍在（119 起 async 面走双生）。
  expect(gw).toContain("budgetSummary(): Record<string, unknown>");
  expect(gw).toContain("mcpTools(): Record<string, unknown>[]");
  const cli = readSrc("src/cli.ts");
  for (const name of ["handleCostAsync", "handleStatsAsync", "usageMainAsync", "handleGovernanceAsync", "formatMonthLineAsync"]) {
    expect(cli).toContain(name);
  }
  expect(readSrc("src/tools.ts")).toContain("await buildUsageReportAsync(home, agent)");
  const mcpCost = readSrc("src/mcpCost.ts");
  expect(mcpCost).toContain("withFileLockAsync(this.home, \"mcp-spend\"");
  expect(mcpCost).toContain("appendLedgerLineAsync");
  // 同步版保留不删。
  expect(mcpCost).toContain("reserveBeforeCall(config:");
  expect(mcpCost).toContain("settleReservation(reservationId:");
});
