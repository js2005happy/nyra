// tests/node/test-batch70-mcp-answer-budget.test.ts — 第 70 批子任务 4。
// answer_question 每日预算闸：分档计数、grant 同好友共用、全局非
// owner 上限、owner 默认不限、校验失败不计数、普通失败不退、
// AgentGateBusy 退款、并发准入原子、账本损坏 fail-closed、跨日重置。
import { test, expect } from "bun:test";
import { mkdtempSync, existsSync, readFileSync, writeFileSync, symlinkSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NyraMcpServer } from "../../src/mcp.ts";
import { MCP_ANSWER_BUDGET_FILE } from "../../src/mcpAnswerBudget.ts";
import { AgentGateBusyError } from "../../src/agentGate.ts";

const ENV_KEYS = [
  "NYRA_LIMIT_MCP_ANSWER_OWNER_PER_DAY",
  "NYRA_LIMIT_MCP_ANSWER_DEVICE_PER_DAY",
  "NYRA_LIMIT_MCP_ANSWER_GRANT_PER_DAY",
  "NYRA_LIMIT_MCP_ANSWER_GLOBAL_PER_DAY",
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
  return mkdtempSync(join(tmpdir(), "nyra-answer70-"));
}

interface Harness {
  server: NyraMcpServer;
  calls: () => number;
  setBehavior: (fn: (n: number) => Promise<{ text: string; runId: string }>) => void;
}

function makeHarness(home: string, now?: () => Date): Harness {
  let calls = 0;
  let behavior: (n: number) => Promise<{ text: string; runId: string }> =
    async () => ({ text: "回答", runId: "run-answer" });
  const server = new NyraMcpServer({
    home,
    config: { mcp_server: { enabled: true, allow_writes: false } },
    answerRunner: async () => {
      calls++;
      return behavior(calls);
    },
    ...(now ? { answerBudgetNow: now } : {}),
  });
  return {
    server,
    calls: () => calls,
    setBehavior: (fn) => { behavior = fn; },
  };
}

let nextId = 1;
async function ask(
  h: Harness,
  caller: string,
  callerClass: "owner" | "device" | "grant",
  question = "问题原文不应进审计",
): Promise<{ text: string; isError: boolean; body: Record<string, unknown> }> {
  const res = await h.server.handle(
    {
      jsonrpc: "2.0", id: nextId++, method: "tools/call",
      params: { name: "answer_question", arguments: { question } },
    },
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

test("Batch70AnswerBudget.test_grant_cap_shared_per_peer", async () => {
  await withEnv({ NYRA_LIMIT_MCP_ANSWER_GRANT_PER_DAY: "2" }, async () => {
    const home = tempHome();
    const h = makeHarness(home);
    expect((await ask(h, "grant:alice:g1", "grant")).isError).toBe(false);
    expect((await ask(h, "grant:alice:g2", "grant")).isError).toBe(false);
    const third = await ask(h, "grant:alice:g3", "grant");
    expect(third.isError).toBe(true);
    expect(third.text).toContain("2/2");
    expect(third.text).toContain("NYRA_LIMIT_MCP_ANSWER_GRANT_PER_DAY");
    expect(h.calls()).toBe(2);
    // 另一好友不受影响。
    expect((await ask(h, "grant:bob:g1", "grant")).isError).toBe(false);
    // 审计记预算字段、不记问题原文。
    const audit = readAudit(home);
    const rejected = audit.find((a) => a.budget_scope === "caller");
    expect(rejected?.ok).toBe(false);
    expect(rejected?.budget_tier).toBe("grant");
    expect(rejected?.budget_used).toBe(2);
    expect(rejected?.budget_limit).toBe(2);
    expect(JSON.stringify(audit)).not.toContain("问题原文不应进审计");
  });
});

test("Batch70AnswerBudget.test_device_buckets_and_owner_unlimited", async () => {
  await withEnv({ NYRA_LIMIT_MCP_ANSWER_DEVICE_PER_DAY: "1" }, async () => {
    const home = tempHome();
    const h = makeHarness(home);
    expect((await ask(h, "device:phone", "device")).isError).toBe(false);
    expect((await ask(h, "device:phone", "device")).isError).toBe(true);
    expect((await ask(h, "device:tablet", "device")).isError).toBe(false);
  });
  await withEnv({}, async () => {
    const home = tempHome();
    const h = makeHarness(home);
    for (let i = 0; i < 5; i++) {
      expect((await ask(h, "owner", "owner")).isError).toBe(false);
    }
    // owner 无上限不读/不建账本。
    expect(existsSync(join(home, MCP_ANSWER_BUDGET_FILE))).toBe(false);
  });
  await withEnv({ NYRA_LIMIT_MCP_ANSWER_OWNER_PER_DAY: "0" }, async () => {
    const h = makeHarness(tempHome());
    const r = await ask(h, "owner", "owner");
    expect(r.isError).toBe(true);
    expect(h.calls()).toBe(0);
  });
});

test("Batch70AnswerBudget.test_global_cap_hides_used_and_spares_owner", async () => {
  await withEnv({
    NYRA_LIMIT_MCP_ANSWER_GRANT_PER_DAY: "100",
    NYRA_LIMIT_MCP_ANSWER_GLOBAL_PER_DAY: "3",
  }, async () => {
    const h = makeHarness(tempHome());
    expect((await ask(h, "grant:alice:g1", "grant")).isError).toBe(false);
    expect((await ask(h, "grant:bob:g1", "grant")).isError).toBe(false);
    expect((await ask(h, "grant:carol:g1", "grant")).isError).toBe(false);
    const fourth = await ask(h, "grant:dave:g1", "grant");
    expect(fourth.isError).toBe(true);
    expect(fourth.text).toContain("NYRA_LIMIT_MCP_ANSWER_GLOBAL_PER_DAY");
    // 全局拒绝不报已用数，不泄漏其他调用方活动量。
    expect(fourth.text).not.toContain("3/3");
    expect((await ask(h, "owner", "owner")).isError).toBe(false);
  });
});

test("Batch70AnswerBudget.test_validation_free_failure_counts_gate_busy_refunds", async () => {
  await withEnv({ NYRA_LIMIT_MCP_ANSWER_GRANT_PER_DAY: "2" }, async () => {
    const h = makeHarness(tempHome());
    const bad = await ask(h, "grant:alice:g1", "grant", "   ");
    expect((bad.body.error as Record<string, unknown>)?.code).toBe(-32602);
    const long = await ask(h, "grant:alice:g1", "grant", "x".repeat(2001));
    expect((long.body.error as Record<string, unknown>)?.code).toBe(-32602);
    expect(h.calls()).toBe(0);

    // 普通 runner 失败计数不退（模型可能已调用）。
    h.setBehavior(async () => { throw new Error("provider down"); });
    expect((await ask(h, "grant:alice:g1", "grant")).isError).toBe(true);
    // AgentGateBusy 退款：这次不占额度。
    h.setBehavior(async () => { throw new AgentGateBusyError("peer", 4, "gate busy"); });
    expect((await ask(h, "grant:alice:g1", "grant")).isError).toBe(true);
    h.setBehavior(async () => ({ text: "回答", runId: "run-answer" }));
    expect((await ask(h, "grant:alice:g1", "grant")).isError).toBe(false);
    expect((await ask(h, "grant:alice:g1", "grant")).isError).toBe(true);
  });
});

test("Batch70AnswerBudget.test_concurrent_admission_exact", async () => {
  await withEnv({ NYRA_LIMIT_MCP_ANSWER_GRANT_PER_DAY: "3" }, async () => {
    const h = makeHarness(tempHome());
    h.setBehavior(async () => {
      await new Promise((r) => setTimeout(r, 10));
      return { text: "回答", runId: "run-answer" };
    });
    const results = await Promise.all(
      Array.from({ length: 10 }, () => ask(h, "grant:alice:g1", "grant")),
    );
    expect(results.filter((r) => !r.isError)).toHaveLength(3);
    expect(results.filter((r) => r.isError)).toHaveLength(7);
    expect(h.calls()).toBe(3);
  });
});

test("Batch70AnswerBudget.test_corrupt_ledger_fail_closed_owner_spared", async () => {
  await withEnv({}, async () => {
    const home = tempHome();
    writeFileSync(join(home, MCP_ANSWER_BUDGET_FILE), "not json", "utf-8");
    const h = makeHarness(home);
    const r = await ask(h, "grant:alice:g1", "grant");
    expect(r.isError).toBe(true);
    expect(r.text).toContain(MCP_ANSWER_BUDGET_FILE);
    expect(h.calls()).toBe(0);
    expect(readdirSync(home).some((f) => f.includes(".corrupt-"))).toBe(true);
    // owner 无上限不读账本，损坏不伤 owner。
    expect((await ask(h, "owner", "owner")).isError).toBe(false);
  });
  if (process.platform !== "win32") {
    await withEnv({}, async () => {
      const home = tempHome();
      const target = join(home, "elsewhere.json");
      writeFileSync(target, JSON.stringify({ version: 1, days: {} }), "utf-8");
      symlinkSync(target, join(home, MCP_ANSWER_BUDGET_FILE));
      const h = makeHarness(home);
      const r = await ask(h, "grant:alice:g1", "grant");
      expect(r.isError).toBe(true);
      expect(h.calls()).toBe(0);
    });
  }
});

test("Batch70AnswerBudget.test_day_boundary_and_retention", async () => {
  await withEnv({ NYRA_LIMIT_MCP_ANSWER_GRANT_PER_DAY: "1" }, async () => {
    const home = tempHome();
    // 预置 40 天旧账，验证只保留最近 35 天。
    const days: Record<string, Record<string, number>> = {};
    for (let i = 40; i >= 1; i--) {
      const d = new Date(2026, 11, 16 - i);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      days[key] = { "grant:old": 1 };
    }
    writeFileSync(join(home, MCP_ANSWER_BUDGET_FILE), JSON.stringify({ version: 1, days }), "utf-8");
    let now = new Date(2026, 11, 16, 23, 59);
    const h = makeHarness(home, () => now);
    expect((await ask(h, "grant:alice:g1", "grant")).isError).toBe(false);
    expect((await ask(h, "grant:alice:g1", "grant")).isError).toBe(true);
    now = new Date(2026, 11, 17, 0, 1);
    expect((await ask(h, "grant:alice:g1", "grant")).isError).toBe(false);
    const ledger = JSON.parse(readFileSync(join(home, MCP_ANSWER_BUDGET_FILE), "utf-8")) as {
      days: Record<string, unknown>;
    };
    expect(Object.keys(ledger.days).length).toBeLessThanOrEqual(35);
  });
});

test("Batch70AnswerBudget.test_gateway_and_second_layer_wiring", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), "src", p), "utf-8");
  expect(read("gateway.ts")).toContain("callerClass");
  const mcp = read("mcp.ts");
  expect(mcp).toContain("maxCostUsd,");
  expect(mcp).toContain('resolvePricing(opts.config["pricing"], provider.model)');
  expect(read("tasks.ts")).toContain("maxCostUsd");
});
