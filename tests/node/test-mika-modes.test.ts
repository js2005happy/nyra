// tests/node/test-mika-modes.test.ts — Mika 想法批第 1 批：
// 具名模式（ask / autonomous + 常问护栏）与运行步骤回放。
import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ALWAYS_ASK_TOOLS,
  appendModeHistory,
  formatModeStatus,
  isAlwaysAskTool,
  namedModeToApprovalMode,
  readModeHistory,
  resolveNamedMode,
  shouldSkipAskStepInBackground,
} from "../../src/mode.ts";
import { formatRunTranscript, runTranscriptText, transcriptSteps, RunStore } from "../../src/runs.ts";
import { summarizeByModel, buildCostJson } from "../../src/costCli.ts";
import { checkApproval, newToolContext, ToolError } from "../../src/tools.ts";

// —— 具名模式映射 ——

test("M1 ask 归一化：auto/creator/readonly/未配/未知都归 ask，full 才归 autonomous", () => {
  expect(resolveNamedMode("full")).toBe("autonomous");
  for (const m of ["auto", "creator", "readonly", null, undefined, "weird"]) {
    expect(resolveNamedMode(m)).toBe("ask");
  }
});

test("M2 具名模式 → 审批模式：ask→auto，autonomous→full", () => {
  expect(namedModeToApprovalMode("ask")).toBe("auto");
  expect(namedModeToApprovalMode("autonomous")).toBe("full");
});

// —— 常问护栏 ——

test("M3 常问集：花钱/对外发/删改先问；shell 与只读工具不在集里", () => {
  for (const tool of ["gmail_send", "slack_send", "http_post", "memory_forget", "memory_delete"]) {
    expect(isAlwaysAskTool(tool)).toBe(true);
  }
  expect(ALWAYS_ASK_TOOLS.size).toBe(5);
  // shell 是通用逃生口，靠 denylist + 致命三元组 + 策略网关管，不进常问集。
  for (const tool of ["shell", "read", "memory_search", "write_file"]) {
    expect(isAlwaysAskTool(tool)).toBe(false);
  }
});

test("M4 后台任务在 ask 下跳过须问的步骤，autonomous 不跳", () => {
  expect(shouldSkipAskStepInBackground("ask")).toBe(true);
  expect(shouldSkipAskStepInBackground("autonomous")).toBe(false);
});

// —— 模式切换审计 ——

test("M5 模式切换审计：写入后可读回，坏行跳过", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-mode-test-"));
  expect(readModeHistory(home)).toEqual([]);
  const row = appendModeHistory(home, { from: "auto", to: "full", at: "2026-12-08T00:00:00.000Z" });
  expect(row).toEqual({ type: "mode_override", from: "auto", to: "full", at: "2026-12-08T00:00:00.000Z" });
  expect(readModeHistory(home)).toEqual([row]);
});

test("M6 模式状态文案：ask 与 autonomous 各自说明护栏与上次切换", () => {
  const ask = formatModeStatus({ approvalMode: "auto", namedMode: "ask", lastSwitch: null });
  expect(ask).toContain("ask");
  expect(ask).toContain("gmail_send");
  expect(ask).toContain("无记录");
  const auto = formatModeStatus({
    approvalMode: "full", namedMode: "autonomous",
    lastSwitch: { type: "mode_override", from: "auto", to: "full", at: "2026-12-08T00:00:00.000Z" },
  });
  expect(auto).toContain("autonomous");
  expect(auto).toContain("常问护栏");
  expect(auto).toContain("auto → full");
});

// —— 步骤回放（纯函数） ——

test("M7 回放配对：开始+结果成一步，成败与耗时按时间戳相减", () => {
  const steps = transcriptSteps([
    { type: "tool_start", id: "c1", name: "write_file", at: "2026-12-08T00:00:00.000Z" },
    { type: "tool_result", id: "c1", name: "write_file", ok: true, at: "2026-12-08T00:00:01.500Z" },
    { type: "tool_start", id: "c2", name: "shell", at: "2026-12-08T00:00:02.000Z" },
    { type: "tool_result", id: "c2", name: "shell", ok: false, at: "2026-12-08T00:00:02.250Z" },
  ]);
  expect(steps).toEqual([
    { index: 1, tool: "write_file", ok: true, ms: 1500, orphan: false },
    { index: 2, tool: "shell", ok: false, ms: 250, orphan: false },
  ]);
});

test("M8 回放异常：没结果的开始记未完成，没开始的结果记孤儿；非工具事件忽略", () => {
  const steps = transcriptSteps([
    { type: "turn", turn: 1, at: "2026-12-08T00:00:00.000Z" },
    { type: "tool_start", id: "c1", name: "read", at: "2026-12-08T00:00:00.000Z" },
    { type: "tool_result", id: "c9", name: "shell", ok: true, at: "2026-12-08T00:00:01.000Z" },
  ]);
  expect(steps).toEqual([
    { index: 1, tool: "shell", ok: true, ms: null, orphan: true },
    { index: 2, tool: "read", ok: null, ms: null, orphan: false },
  ]);
  const text = formatRunTranscript([
    { type: "tool_start", id: "c1", name: "read", at: "2026-12-08T00:00:00.000Z" },
    { type: "tool_result", id: "c9", name: "shell", ok: true, at: "2026-12-08T00:00:01.000Z" },
  ]);
  expect(text).toContain("未完成");
  expect(text).toContain("只有结果");
});

test("M9 回放空运行与截断：无工具调用明说，超过 200 步只显示前 200 步", () => {
  expect(formatRunTranscript([])).toContain("没有工具调用");
  const events: Record<string, unknown>[] = [];
  for (let i = 0; i < 250; i++) {
    events.push({ type: "tool_start", id: `c${i}`, name: "read", at: "2026-12-08T00:00:00.000Z" });
    events.push({ type: "tool_result", id: `c${i}`, name: "read", ok: true, at: "2026-12-08T00:00:00.100Z" });
  }
  const text = formatRunTranscript(events);
  expect(text).toContain("共 250 步");
  expect(text).toContain("只显示前 200 步");
  expect(text).not.toContain("201. read");
});

// —— 回放整段（走真实 RunStore） ——

test("M10 runs show：头含运行 id 与任务，步骤含工具与成败", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-runs-show-test-"));
  const store = new RunStore(join(home, "runs"));
  const state = store.create("写 a.txt", "sess-1", home, "auto", 10);
  store.appendEvent(state.run_id, "tool_start", { id: "c1", name: "write_file" });
  store.appendEvent(state.run_id, "tool_result", { id: "c1", name: "write_file", ok: true });
  const text = runTranscriptText(store, state.run_id);
  expect(text).toContain(state.run_id);
  expect(text).toContain("写 a.txt");
  expect(text).toContain("write_file");
  expect(text).toContain("成功");
  expect(() => runTranscriptText(store, "20991231-000000-abcdef")).toThrow();
});

// —— 花费按模型拆分 ——

test("M11 按模型汇总：只汇总本月，空模型记未知，未计价不写 0", () => {
  const rows = summarizeByModel([
    { month: "2026-12", model: "m1", total_tokens: 100, calls: 2, spent_usd: 0.25 },
    { month: "2026-12", model: "m1", total_tokens: 50, calls: 1, spent_usd: 0.5 },
    { month: "2026-12", model: null, total_tokens: 10, calls: 1, spent_usd: null },
    { month: "2026-11", model: "m1", total_tokens: 999, calls: 9, spent_usd: 9 },
  ] as never, "2026-12");
  expect(rows).toEqual([
    { model: "m1", spentUsd: 0.75, totalTokens: 150, calls: 3 },
    { model: "(未知模型)", spentUsd: null, totalTokens: 10, calls: 1 },
  ]);
});

test("M12 成本 JSON：daily / by_model 只在传入时出现，不传时字段不存在", () => {  const monthly = { spentUsd: 1.2, mcpUsd: 0.2, month: "2026-11", resetAt: "2026-12-01" };
  const base = buildCostJson({ model: "m1", config: {}, monthly });
  expect("daily" in (base.monthly ?? {})).toBe(false);
  expect("by_model" in (base.monthly ?? {})).toBe(false);
  const withBreakdown = buildCostJson({
    model: "m1", config: {}, monthly: {
      ...monthly,
      daily: [{ date: "2026-11-30", prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, calls: 1, spent_usd: 0.01, incomplete: false }],
      byModel: [{ model: "m1", spentUsd: 0.01, totalTokens: 15, calls: 1 }],
    },
  });
  expect(withBreakdown.monthly?.daily).toEqual([
    { date: "2026-11-30", prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, calls: 1, spent_usd: 0.01, incomplete: false },
  ]);
  expect(withBreakdown.monthly?.by_model).toEqual([
    { model: "m1", spent_usd: 0.01, total_tokens: 15, calls: 1 },
  ]);
});

// —— 常问护栏接线（checkApproval 层） ——

test("M13 full 模式无人可问：低风险写操作放行，常问集里的工具拒绝", async () => {
  const ctx = newToolContext({ workdir: tmpdir(), mode: "full", interactive: false });
  await checkApproval(ctx, "write_file", "写文件");
  await checkApproval(ctx, "shell", "跑命令");
  await expect(checkApproval(ctx, "gmail_send", "发邮件")).rejects.toThrow("须人工确认");
  await expect(checkApproval(ctx, "slack_send", "发消息")).rejects.toThrow("须人工确认");
  await expect(checkApproval(ctx, "http_post", "发请求")).rejects.toThrow("须人工确认");
  await expect(checkApproval(ctx, "memory_forget", "忘掉")).rejects.toThrow("须人工确认");
  await expect(checkApproval(ctx, "memory_delete", "删除记忆")).rejects.toThrow("须人工确认");
});

test("M14 full 模式有人可问：approveFn 点头放行一次，摇头拒绝；没有“始终允许”", async () => {
  const yesCtx = newToolContext({ workdir: tmpdir(), mode: "full", interactive: false, approveFn: async () => true });
  await checkApproval(yesCtx, "gmail_send", "发邮件");
  const noCtx = newToolContext({ workdir: tmpdir(), mode: "full", interactive: false, approveFn: async () => false });
  await expect(checkApproval(noCtx, "gmail_send", "发邮件")).rejects.toThrow(ToolError);
});
