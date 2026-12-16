// tests/node/test-batch71-mcp-write-budget.test.ts — 第 71 批子任务 A。
// MCP 写工具（add_memory / forget_session / dispatch_task）进
// answer_question 每日预算闸：共用账本/分档/额度池、加权计数
// （1/1/5）、超限不进审查、审查 BLOCK 计数、参数错不计数、
// 审查层未开启不计数、dispatch_task 队列上限（queued）。
import { test, expect } from "bun:test";
import { mkdtempSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NyraMcpServer } from "../../src/mcp.ts";
import { MCP_ANSWER_BUDGET_FILE } from "../../src/mcpAnswerBudget.ts";
import { appendMemory } from "../../src/memory.ts";
import { countQueuedTasks } from "../../src/tasks.ts";

const ENV_KEYS = [
  "NYRA_LIMIT_MCP_ANSWER_OWNER_PER_DAY",
  "NYRA_LIMIT_MCP_ANSWER_DEVICE_PER_DAY",
  "NYRA_LIMIT_MCP_ANSWER_GRANT_PER_DAY",
  "NYRA_LIMIT_MCP_ANSWER_GLOBAL_PER_DAY",
  "NYRA_LIMIT_MCP_WRITE_ADD_MEMORY_WEIGHT",
  "NYRA_LIMIT_MCP_WRITE_FORGET_SESSION_WEIGHT",
  "NYRA_LIMIT_MCP_WRITE_DISPATCH_TASK_WEIGHT",
  "NYRA_LIMIT_MCP_DISPATCH_QUEUE_MAX",
] as const;

async function withEnv(vars: Partial<Record<(typeof ENV_KEYS)[number], string>>, fn: () => Promise<void>): Promise<void> {
  const saved = new Map<string, string | undefined>();
  for (const k of ENV_KEYS) {
    saved.set(k, process.env[k]);
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  try {
    await fn();
  } finally {
    for (const k of ENV_KEYS) {
      const v = saved.get(k);
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), "nyra-write71-"));
  appendMemory("种子记忆：写预算测试", undefined, home, undefined, "sess-seed");
  return home;
}

interface Harness {
  server: NyraMcpServer;
  config: Record<string, unknown>;
  reviewCalls: () => number;
  setDecision: (d: "allow" | "deny") => void;
}

function makeHarness(home: string, reviewerEnabled = true): Harness {
  let calls = 0;
  let decision: "allow" | "deny" = "allow";
  const config: Record<string, unknown> = {
    mcp_server: { enabled: true, allow_writes: true },
    reviewer: { enabled: reviewerEnabled },
  };
  const server = new NyraMcpServer({
    home,
    config,
    reviewerRunner: () => ({
      async chat(): Promise<Record<string, unknown>> {
        calls++;
        return { choices: [{ message: { content: JSON.stringify({ decision, reason: "测试审查" }) } }] };
      },
    }) as never,
    answerRunner: async () => ({ text: "回答", runId: "run-answer" }),
    activeSessionIds: () => [],
  });
  return {
    server,
    config,
    reviewCalls: () => calls,
    setDecision: (d) => { decision = d; },
  };
}

let nextId = 1;
async function callTool(
  h: Harness,
  name: string,
  args: Record<string, unknown>,
  caller = "device:phone",
  callerClass: "owner" | "device" | "grant" = "device",
): Promise<{ text: string; isError: boolean; body: Record<string, unknown> }> {
  const res = await h.server.handle(
    { jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } },
    caller,
    { callerClass, readonlyOnly: callerClass === "grant" },
  );
  expect(res.status).toBe(200);
  const body = res.body as Record<string, unknown>;
  const result = body.result as Record<string, unknown> | undefined;
  const content = result?.content as { type: string; text: string }[] | undefined;
  return { text: content?.[0]?.text ?? "", isError: result?.isError === true, body };
}

function readAudit(home: string): Record<string, unknown>[] {
  const p = join(home, "mcp-server-audit.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf-8").split("\n").filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

test("Batch71WriteBudget.test_device_cap_rejects_before_review", async () => {
  await withEnv({ NYRA_LIMIT_MCP_ANSWER_DEVICE_PER_DAY: "2" }, async () => {
    const home = tempHome();
    const h = makeHarness(home);
    expect((await callTool(h, "add_memory", { text: "写预算条目一" })).isError).toBe(false);
    expect((await callTool(h, "forget_session", { session_id: "sess-none" })).isError).toBe(false);
    const third = await callTool(h, "add_memory", { text: "写预算条目三不应写入" });
    expect(third.isError).toBe(true);
    expect(third.text).toContain("add_memory 今日预算已用完");
    expect(third.text).toContain("2/2");
    expect(third.text).toContain("NYRA_LIMIT_MCP_ANSWER_DEVICE_PER_DAY");
    expect(third.text).toContain("NYRA_LIMIT_MCP_WRITE_ADD_MEMORY_WEIGHT");
    // 超限不进审查：审查只被调了前两次。
    expect(h.reviewCalls()).toBe(2);
    expect(readFileSync(join(home, "MEMORY.md"), "utf-8")).not.toContain("不应写入");
    // 另一台设备不受影响。
    expect((await callTool(h, "add_memory", { text: "另一台设备条目" }, "device:tablet")).isError).toBe(false);
    // 审计记预算字段。
    const rejected = readAudit(home).find((a) => a.budget_scope === "caller");
    expect(rejected?.ok).toBe(false);
    expect(rejected?.tool).toBe("add_memory");
    expect(rejected?.budget_tier).toBe("device");
    expect(rejected?.budget_used).toBe(2);
    expect(rejected?.budget_limit).toBe(2);
  });
});

test("Batch71WriteBudget.test_weights_dispatch_costs_five", async () => {
  await withEnv({ NYRA_LIMIT_MCP_ANSWER_DEVICE_PER_DAY: "6" }, async () => {
    const home = tempHome();
    const h = makeHarness(home);
    // dispatch 权重 5 + add_memory 权重 1 = 6，刚好用完。
    expect((await callTool(h, "dispatch_task", { task: "权重测试任务", mode: "readonly" })).isError).toBe(false);
    expect(countQueuedTasks(home)).toBe(1);
    expect((await callTool(h, "add_memory", { text: "权重条目" })).isError).toBe(false);
    const over = await callTool(h, "add_memory", { text: "超权重条目" });
    expect(over.isError).toBe(true);
    expect(over.text).toContain("6/6");
    expect(h.reviewCalls()).toBe(2);
  });
  // 额度小于 dispatch 权重时 dispatch 直接拒（不进审查、不计数），
  // 权重小的工具仍可用。
  await withEnv({ NYRA_LIMIT_MCP_ANSWER_DEVICE_PER_DAY: "4" }, async () => {
    const h = makeHarness(tempHome());
    const r = await callTool(h, "dispatch_task", { task: "权重装不下", mode: "readonly" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("本次权重 5");
    expect(h.reviewCalls()).toBe(0);
    expect((await callTool(h, "add_memory", { text: "小权重仍可用" })).isError).toBe(false);
  });
  // 权重 env 可调：dispatch 权重改 2 后额度 2 刚好一次。
  await withEnv({
    NYRA_LIMIT_MCP_ANSWER_DEVICE_PER_DAY: "2",
    NYRA_LIMIT_MCP_WRITE_DISPATCH_TASK_WEIGHT: "2",
  }, async () => {
    const h = makeHarness(tempHome());
    expect((await callTool(h, "dispatch_task", { task: "调权重任务", mode: "readonly" })).isError).toBe(false);
    expect((await callTool(h, "add_memory", { text: "调权重后超限" })).isError).toBe(true);
    expect(h.reviewCalls()).toBe(1);
  });
});

test("Batch71WriteBudget.test_shared_pool_with_answer_and_global", async () => {
  // 与 answer_question 共用额度池：换工具绕不开日上限。
  await withEnv({ NYRA_LIMIT_MCP_ANSWER_DEVICE_PER_DAY: "2" }, async () => {
    const h = makeHarness(tempHome());
    expect((await callTool(h, "answer_question", { question: "问题" })).isError).toBe(false);
    expect((await callTool(h, "add_memory", { text: "共享池条目" })).isError).toBe(false);
    expect((await callTool(h, "add_memory", { text: "共享池超限" })).isError).toBe(true);
    expect((await callTool(h, "answer_question", { question: "再问" })).isError).toBe(true);
    expect(h.reviewCalls()).toBe(1);
  });
  // 全局非 owner 上限同样覆盖写工具，且不报已用量。
  await withEnv({
    NYRA_LIMIT_MCP_ANSWER_DEVICE_PER_DAY: "100",
    NYRA_LIMIT_MCP_ANSWER_GLOBAL_PER_DAY: "1",
  }, async () => {
    const h = makeHarness(tempHome());
    expect((await callTool(h, "add_memory", { text: "全局条目一" }, "device:a")).isError).toBe(false);
    const r = await callTool(h, "add_memory", { text: "全局条目二" }, "device:b");
    expect(r.isError).toBe(true);
    expect(r.text).toContain("NYRA_LIMIT_MCP_ANSWER_GLOBAL_PER_DAY");
    expect(r.text).not.toContain("1/1");
    expect(h.reviewCalls()).toBe(1);
    // owner 不受全局影响、默认不限、不建账本之外的额外计数。
    expect((await callTool(h, "add_memory", { text: "机主条目" }, "owner", "owner")).isError).toBe(false);
  });
});

test("Batch71WriteBudget.test_block_counts_validation_and_disabled_free", async () => {
  await withEnv({ NYRA_LIMIT_MCP_ANSWER_DEVICE_PER_DAY: "1" }, async () => {
    const h = makeHarness(tempHome());
    // 参数校验失败不计数、不进审查。
    for (const [name, args] of [
      ["add_memory", { text: "   " }],
      ["add_memory", { text: "x".repeat(2001) }],
      ["forget_session", { session_id: "" }],
      ["dispatch_task", { task: "任务", mode: "full" }],
      ["dispatch_task", { task: "" }],
    ] as [string, Record<string, unknown>][]) {
      const bad = await callTool(h, name, args);
      expect((bad.body.error as Record<string, unknown>)?.code).toBe(-32602);
    }
    expect(h.reviewCalls()).toBe(0);
    // 审查 BLOCK 已花审查 token，照常计数：额度 1 被这次 BLOCK 用完。
    h.setDecision("deny");
    const blocked = await callTool(h, "add_memory", { text: "会被拦截的条目" });
    expect(blocked.isError).toBe(true);
    expect(blocked.text).toContain("拦截");
    h.setDecision("allow");
    const over = await callTool(h, "add_memory", { text: "BLOCK 后超限" });
    expect(over.isError).toBe(true);
    expect(over.text).toContain("预算已用完");
    expect(h.reviewCalls()).toBe(1);
  });
  // 审查层未开启：直接 BLOCK 不调模型，不计数；开启后额度还在。
  await withEnv({ NYRA_LIMIT_MCP_ANSWER_DEVICE_PER_DAY: "1" }, async () => {
    const home = tempHome();
    const h = makeHarness(home, false);
    const r = await callTool(h, "add_memory", { text: "审查未开条目" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("审查层未开启");
    expect(h.reviewCalls()).toBe(0);
    expect(existsSync(join(home, MCP_ANSWER_BUDGET_FILE))).toBe(false);
    (h.config.reviewer as Record<string, unknown>).enabled = true;
    expect((await callTool(h, "add_memory", { text: "审查开启后条目" })).isError).toBe(false);
  });
});

test("Batch71WriteBudget.test_dispatch_queue_cap", async () => {
  // 队列上限对 owner 也生效（容量闸）；满了明确拒绝、不进审查。
  await withEnv({ NYRA_LIMIT_MCP_DISPATCH_QUEUE_MAX: "2" }, async () => {
    const home = tempHome();
    const h = makeHarness(home);
    expect((await callTool(h, "dispatch_task", { task: "队列任务一" }, "owner", "owner")).isError).toBe(false);
    expect((await callTool(h, "dispatch_task", { task: "队列任务二" }, "owner", "owner")).isError).toBe(false);
    const third = await callTool(h, "dispatch_task", { task: "队列任务三不应入队" }, "owner", "owner");
    expect(third.isError).toBe(true);
    expect(third.text).toContain("队列已满");
    expect(third.text).toContain("NYRA_LIMIT_MCP_DISPATCH_QUEUE_MAX");
    expect(h.reviewCalls()).toBe(2);
    expect(countQueuedTasks(home)).toBe(2);
    // owner 写不建预算账本（默认不限）。
    expect(existsSync(join(home, MCP_ANSWER_BUDGET_FILE))).toBe(false);
  });
  // 队列满预检不烧预算：上限 0 拒一次后放开，device 额度 5
  // 仍够一次 dispatch（权重 5）。
  await withEnv({
    NYRA_LIMIT_MCP_ANSWER_DEVICE_PER_DAY: "5",
    NYRA_LIMIT_MCP_DISPATCH_QUEUE_MAX: "0",
  }, async () => {
    const home = tempHome();
    const h = makeHarness(home);
    const r = await callTool(h, "dispatch_task", { task: "队列关着的任务" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("队列已满");
    expect(h.reviewCalls()).toBe(0);
    process.env.NYRA_LIMIT_MCP_DISPATCH_QUEUE_MAX = "10";
    expect((await callTool(h, "dispatch_task", { task: "队列放开后任务" })).isError).toBe(false);
    expect(countQueuedTasks(home)).toBe(1);
    // 预算已被这次 dispatch 用完。
    expect((await callTool(h, "add_memory", { text: "派发后超限" })).isError).toBe(true);
  });
});

test("Batch71WriteBudget.test_grant_readonly_and_corrupt_ledger", async () => {
  await withEnv({}, async () => {
    const h = makeHarness(tempHome());
    // grant 只读到不了写工具：协议层拒绝，不进审查、不计数。
    const r = await callTool(h, "add_memory", { text: "好友不该写" }, "grant:alice:g1", "grant");
    expect((r.body.error as Record<string, unknown>)?.code).toBe(-32602);
    expect(h.reviewCalls()).toBe(0);
  });
  await withEnv({}, async () => {
    const home = tempHome();
    writeFileSync(join(home, MCP_ANSWER_BUDGET_FILE), "not json", "utf-8");
    const h = makeHarness(home);
    const r = await callTool(h, "add_memory", { text: "账本损坏条目" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain(MCP_ANSWER_BUDGET_FILE);
    expect(h.reviewCalls()).toBe(0);
    // owner 无上限不读账本，损坏不伤 owner 写。
    expect((await callTool(h, "add_memory", { text: "机主损坏账本下条目" }, "owner", "owner")).isError).toBe(false);
  });
});
