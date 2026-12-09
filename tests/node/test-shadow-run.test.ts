// tests/node/test-shadow-run.test.ts — 影子运行账本（第 6 批，nanoMuse N13）。
//
// 关键断言：
//   - 只读工具真跑、写文件/shell/发消息/计费只读工具只记不执行；
//   - 账本里不记文件内容、不记绝对路径、不记长 token 状字符串；
//   - 账本可查、可清；损坏行跳过；
//   - 影子运行不调模型、不花钱（模型花费恒为 0）。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SHADOW_BILLED_READONLY,
  appendShadowEntries,
  classifyShadowStep,
  clearShadowLedger,
  estimatedCostUsdForShadow,
  listShadowEntries,
  reasonForStep,
  redactShadowText,
  runShadowRun,
  shadowLedgerPath,
  shadowTarget,
  type ShadowEntry,
} from "../../src/eval/shadowRun.ts";
import { SCRIPTED_TASKS } from "../../src/eval/scripted.ts";
import { RunStore } from "../../src/runs.ts";

function fakeTask() {
  return {
    id: "shadow-test-task",
    category: "code" as const,
    description: "测试任务",
    acceptance: "无",
    script: [
      { tool: "read_file", args: { path: "notes.txt" }, expect: { contains: "beta" } },
      { tool: "write_file", args: { path: "summary.txt", content: "秘密内容 1234567890abcdefghij1234567890" }, reason: "汇总笔记" },
      { tool: "shell", args: { command: "echo hi" } },
      { tool: "gmail_send", args: { to: "a@example.com", subject: "hi" } },
      { tool: "describe_image", args: { path: "a.png" } },
    ],
  };
}

test("分类：只读真跑，写/shell/发信/计费只读只记不执行", () => {
  expect(classifyShadowStep("read_file")).toBe("executed");
  expect(classifyShadowStep("list_dir")).toBe("executed");
  expect(classifyShadowStep("web_fetch")).toBe("executed");
  expect(classifyShadowStep("write_file")).toBe("shadowed");
  expect(classifyShadowStep("edit_file")).toBe("shadowed");
  expect(classifyShadowStep("shell")).toBe("shadowed");
  expect(classifyShadowStep("gmail_send")).toBe("shadowed");
  expect(classifyShadowStep("slack_send")).toBe("shadowed");
  expect(classifyShadowStep("http_post")).toBe("shadowed");
  expect(classifyShadowStep("describe_image")).toBe("shadowed");
  expect(classifyShadowStep("不存在的工具")).toBe("shadowed");
  expect(SHADOW_BILLED_READONLY.has("describe_image")).toBe(true);
});

test("目标摘要：只记动了什么，不记内容、不记绝对路径", () => {
  expect(shadowTarget("write_file", { path: "summary.txt", content: "秘密" })).toBe("summary.txt");
  expect(shadowTarget("write_file", { path: "/etc/passwd", content: "x" })).toBe("[绝对路径]");
  expect(shadowTarget("shell", { command: "echo hi" })).toBe("echo hi");
  expect(shadowTarget("gmail_send", { to: "a@example.com" })).toBe("a@example.com");
});

test("抹 token：32 字以上类 token 字符串不进账本", () => {
  const token = "sk-1234567890abcdefghij1234567890abcdef";
  expect(redactShadowText(`curl -H "Authorization: Bearer ${token}" https://x`)).not.toContain(token);
  expect(redactShadowText(`curl -H "Authorization: Bearer ${token}" https://x`)).toContain("[已隐藏]");
});

test("原因：步骤自带 reason 优先，没有用任务 + 步数兜底、不编理由", () => {
  const task = fakeTask();
  expect(reasonForStep(task as never, task.script[1]!, 1)).toBe("汇总笔记");
  expect(reasonForStep(task as never, task.script[0]!, 0)).toBe("任务“测试任务”第 1 步");
});

test("预估成本：本地工具 0，外部/计费接口无法估算记 null、不编数字", () => {
  expect(estimatedCostUsdForShadow("write_file")).toBe(0);
  expect(estimatedCostUsdForShadow("shell")).toBe(0);
  expect(estimatedCostUsdForShadow("gmail_send")).toBe(null);
  expect(estimatedCostUsdForShadow("describe_image")).toBe(null);
});

test("影子运行：只读步骤真跑、写步骤只记不执行、工作区不产生新文件", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-shadow-test-home-"));
  const workdir = mkdtempSync(join(tmpdir(), "nyra-shadow-test-work-"));
  const executed: string[] = [];
  const { report, entries } = await runShadowRun(fakeTask() as never, {
    workdir,
    home,
    executeReadOnly: async (tool, args) => {
      executed.push(tool);
      if (tool === "read_file") return "alpha\nbeta\ngamma\n";
      return "ok";
    },
  });
  // 只读步骤真跑了，写/shell/发信/看图都没进执行器。
  expect(executed).toEqual(["read_file"]);
  expect(report.executed).toBe(1);
  expect(report.shadowed).toBe(4);
  // 影子步骤的 target 里没有文件内容、没有 token。
  const writeEntry = entries.find((e) => e.tool === "write_file")!;
  expect(writeEntry.target).toBe("summary.txt");
  expect(JSON.stringify(entries)).not.toContain("秘密内容");
  // 模型花费恒为 0（影子运行不调模型）。
  expect(report.modelCostUsd).toBe(0);
  // 真跑步骤过了 expect，影子步骤记为已记录。
  expect(report.steps.every((s) => s.passed)).toBe(true);
  // 工作区里没有产生 summary.txt（写步骤根本没执行）。
  expect(existsSync(join(workdir, "summary.txt"))).toBe(false);
});

test("影子运行：在 3 条仓内脚本上，读步骤真跑、写步骤只记", async () => {
  for (const task of SCRIPTED_TASKS) {
    const home = mkdtempSync(join(tmpdir(), "nyra-shadow-test-home-"));
    const workdir = mkdtempSync(join(tmpdir(), "nyra-shadow-test-work-"));
    const ran: string[] = [];
    const { report } = await runShadowRun(task, {
      workdir,
      home,
      executeReadOnly: async (tool, args) => {
        ran.push(tool);
        if (tool === "read_file" && String(args.path) === "notes.txt") return "alpha\nbeta\ngamma\n";
        if (tool === "read_file" && String(args.path) === "summary.txt") return "共 3 行：alpha, beta, gamma\n";
        if (tool === "read_file" && String(args.path) === "config.txt") return "mode=auto\nlevel=2\n";
        if (tool === "read_file" && String(args.path) === "a.txt") return "x\ny\n";
        if (tool === "list_dir") return "notes.txt\nsummary.txt\n";
        return "ok";
      },
    });
    // 写步骤（write_file/edit_file/shell）一律没进执行器。
    expect(ran.every((t) => ["read_file", "list_dir"].includes(t))).toBe(true);
    expect(report.shadowed).toBeGreaterThan(0);
    expect(report.steps.every((s) => s.passed)).toBe(true);
  }
});

test("账本：追加、按任务查、清空、坏行跳过", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-shadow-test-home-"));
  const entries: ShadowEntry[] = [
    { id: "sh_1", at: "2026-12-09T00:00:00Z", taskId: "t1", step: 1, tool: "write_file", target: "a.txt", reason: "r", estimatedCostUsd: 0, disposition: "shadowed" },
    { id: "sh_2", at: "2026-12-09T00:01:00Z", taskId: "t2", step: 1, tool: "shell", target: "echo", reason: "r", estimatedCostUsd: 0, disposition: "shadowed" },
  ];
  appendShadowEntries(home, entries);
  expect(listShadowEntries(home).length).toBe(2);
  expect(listShadowEntries(home, { taskId: "t1" }).length).toBe(1);
  expect(listShadowEntries(home, { taskId: "t1" })[0]!.tool).toBe("write_file");
  // 坏行跳过，不拦住整本账。
  appendFileSync(shadowLedgerPath(home), "不是 json\n");
  expect(listShadowEntries(home).length).toBe(2);
  // 清空返回条数，账本变空。
  expect(clearShadowLedger(home)).toBe(2);
  expect(listShadowEntries(home)).toEqual([]);
  expect(readFileSync(shadowLedgerPath(home), "utf-8")).toBe("");
});

test("运行事件已登记：shadow_run_finished / shadow_ledger_cleared 能进账本", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-shadow-test-home-"));
  const store = new RunStore(join(home, "runs"));
  const state = store.create("影子事件登记测试", "sess-1", home, "auto", 10);
  expect(() => store.appendEvent(state.run_id, "shadow_run_finished", {
    task_id: "t1", executed: 1, shadowed: 2, estimated_cost_usd: 0,
  })).not.toThrow();
  expect(() => store.appendEvent(state.run_id, "shadow_ledger_cleared", { count: 2 })).not.toThrow();
  expect(() => store.appendEvent(state.run_id, "bogus_shadow_event")).toThrow();
  const events = readFileSync(join(home, "runs", state.run_id, "events.jsonl"), "utf-8");
  expect(events).toContain("shadow_run_finished");
  expect(events).toContain("shadow_ledger_cleared");
});
