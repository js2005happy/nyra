// tests/node/test-batch117-mcp-pauses-twins.test.ts — 第 117 批。
// 钉住：McpCostTracker async 双生、listPausesAsync、budget show async
// 调用面、governance 镜像改走双生、reconcileOneAsync 未传账本时
// plan 核内无同步账本读（116 残余关闭）；同步版保留。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpCostTracker } from "../../src/mcpCost.ts";
import { listPauses, listPausesAsync } from "../../src/costCaps.ts";
import { loadReconcilerLedger, reconcileOneAsync, resolveReconcilerSettings } from "../../src/reconciler.ts";
import type { KanbanTask } from "../../src/kanban.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");

test("batch117: McpCostTracker async 双生与同步同账（pending/failed 配对、坏行）", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b117-"));
  try {
    const now = new Date().toISOString();
    const month = now.slice(0, 7);
    const lines = [
      { ts: now, server: "s", tool: "a", estimate_usd: 1, status: "called", total_usd_after: 0 },
      { ts: now, server: "s", tool: "b", estimate_usd: 2, status: "pending", total_usd_after: 0, id: "mcp_1" },
      { ts: now, server: "s", tool: "b", estimate_usd: 2, status: "failed", total_usd_after: 0, id: "mcp_1" },
      { ts: now, server: "s", tool: "c", estimate_usd: 0.5, status: "pending", total_usd_after: 0, id: "mcp_2" },
    ].map((r) => JSON.stringify(r));
    lines.push("{坏行");
    writeFileSync(join(home, "mcp_spend.jsonl"), lines.join("\n") + "\n");
    const tracker = new McpCostTracker(home);
    expect(await tracker.monthTotalUsdAsync(month)).toBe(tracker.monthTotalUsd(month));
    expect(await tracker.monthTotalUsdAsync(month)).toBe(1.5);
    expect(await tracker.monthTotalUsdWithMetaAsync(month)).toEqual(tracker.monthTotalUsdWithMeta(month));
    expect(await tracker.totalUsdAsync()).toBe(tracker.totalUsd());
    expect(await tracker.totalUsdWithMetaAsync()).toEqual(tracker.totalUsdWithMeta());
    const cfg = { mcp_cost_limit_usd: 10 };
    // 坏行 + 设上限：fail-closed 文案逐字一致。
    expect(await tracker.checkBeforeCallAsync(cfg, "s", "a")).toEqual(tracker.checkBeforeCall(cfg, "s", "a"));
    expect((await tracker.checkBeforeCallAsync(cfg, "s", "a")).blocked).toContain("只是下界");
    expect(await tracker.estimateLineAsync({}, "s", "a")).toBe(tracker.estimateLine({}, "s", "a"));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch117: listPausesAsync 过滤/排序与同步一致", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b117-"));
  try {
    expect(await listPausesAsync(home)).toEqual([]);
    const pause = (id: string, at: string, status: string, agent: string) => ({
      id, at, status, agent, scope: "unknown-amount", capUsd: null, capTokens: null,
      spentUsd: 0, spentTokens: 0, taskId: null, runId: null, checkpointRef: null,
      decidedBy: null, decidedAt: null, note: null,
    });
    writeFileSync(join(home, "cost-pauses.json"), JSON.stringify({
      version: 1,
      pauses: [pause("p1", "2026-12-01T00:00:00.000Z", "paused", "a1"), pause("p2", "2026-12-02T00:00:00.000Z", "resumed", "a2")],
    }));
    expect(await listPausesAsync(home)).toEqual(listPauses(home));
    expect((await listPausesAsync(home, { status: "paused" })).map((p) => p.id)).toEqual(["p1"]);
    expect((await listPausesAsync(home, { agent: "a2" })).map((p) => p.id)).toEqual(["p2"]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch117: reconcileOneAsync 未传账本 run_done 去重 async 写回", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b117-"));
  try {
    const task: KanbanTask = {
      id: "t1", title: "任务", kind: "task", status: "working", agent: null,
      workdir: home, runId: "run-1", attempts: 0, maxAttempts: 3, lastError: null,
      verification: null, review: null, stuckAt: null, stuckFlags: 0,
      watchdogRetries: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    } as KanbanTask;
    const settings = resolveReconcilerSettings({});
    const providers = { runStatus: () => "completed_unverified", runProgressAt: () => null, subagentHeartbeatAt: () => null };
    const first = await reconcileOneAsync(home, task, settings, providers);
    expect(first.action).toBe("run_done");
    expect(loadReconcilerLedger(home).notedRunDone).toEqual(["run-1"]);
    const second = await reconcileOneAsync(home, task, settings, providers);
    expect(second.action).toBe("ok");
    expect(second.detail).toContain("已提醒过");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch117: 源码守卫——budget show/governance 走双生、镜像已删", () => {
  const budgetCli = readSrc("src/budgetCli.ts");
  const asyncPart = budgetCli.slice(budgetCli.indexOf("export async function budgetMainAsync"));
  expect(budgetCli).toContain("monthTotalUsdAsync");
  expect(asyncPart).toContain("listPausesAsync");
  expect(asyncPart).not.toContain("new McpCostTracker(home).monthTotalUsd(");
  const governance = readSrc("src/governance.ts");
  expect(governance).not.toContain("mcpMonthTotalUsdAsync");
  expect(governance).toContain("mcpTracker.monthTotalUsdAsync(month)");
  const reconciler = readSrc("src/reconciler.ts");
  expect(reconciler).toContain("ownLedger = ledger ?? await loadReconcilerLedgerAsync(home)");
});
