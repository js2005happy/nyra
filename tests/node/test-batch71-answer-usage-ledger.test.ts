// tests/node/test-batch71-answer-usage-ledger.test.ts — 第 71 批子任务 B。
// answer_question 用量进 UsageLedger：注入 runner 带 usage 成功记账、
// 分档来源标注、未计价记 token 不记金额、失败带 answerUsage 同样记、
// 没带 usage 不记不编数、预算拒绝不记、记账写失败不破坏回答。
import { test, expect } from "bun:test";
import { mkdtempSync, existsSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NyraMcpServer } from "../../src/mcp.ts";
import { UsageLedger, USAGE_LEDGER_FILE, monthKeyString, type LedgerRecord } from "../../src/usageLedger.ts";
import { answerUsageFromSummary, recordAnswerUsage, type McpAnswerUsage } from "../../src/mcpAnswerUsage.ts";

function tempHome(): string {
  return mkdtempSync(join(tmpdir(), "nyra-answer71-"));
}

type RunnerResult = { text: string; runId: string; usage?: McpAnswerUsage | null };

function makeServer(
  home: string,
  behavior: () => Promise<RunnerResult>,
): NyraMcpServer {
  return new NyraMcpServer({
    home,
    config: { mcp_server: { enabled: true, allow_writes: false } },
    answerRunner: async () => behavior(),
  });
}

let nextId = 1;
async function ask(
  server: NyraMcpServer,
  caller: string,
  callerClass?: "owner" | "device" | "grant",
): Promise<{ text: string; isError: boolean }> {
  const res = await server.handle(
    {
      jsonrpc: "2.0", id: nextId++, method: "tools/call",
      params: { name: "answer_question", arguments: { question: "问题" } },
    },
    caller,
    callerClass ? { callerClass, readonlyOnly: callerClass === "grant" } : undefined,
  );
  expect(res.status).toBe(200);
  const result = (res.body as Record<string, unknown>).result as Record<string, unknown> | undefined;
  const content = result?.content as { type: string; text: string }[] | undefined;
  return { text: content?.[0]?.text ?? "", isError: result?.isError === true };
}

function ledgerRecords(home: string): LedgerRecord[] {
  return new UsageLedger(home).readAll();
}

const USAGE: McpAnswerUsage = {
  calls: 2,
  prompt_tokens: 100,
  completion_tokens: 40,
  total_tokens: 140,
  spent_usd: 0.0123,
  model: "test-model",
};

test("Batch71AnswerUsage.test_injected_usage_recorded_with_tier_source", async () => {
  const home = tempHome();
  const server = makeServer(home, async () => ({ text: "回答", runId: "run-1", usage: USAGE }));
  const out = await ask(server, "grant:alice:g1", "grant");
  expect(out.isError).toBe(false);
  expect(out.text).toBe("回答");
  const recs = ledgerRecords(home);
  expect(recs.length).toBe(1);
  const rec = recs[0]!;
  expect(rec.source).toBe("mcp-answer:grant");
  expect(rec.prompt_tokens).toBe(100);
  expect(rec.completion_tokens).toBe(40);
  expect(rec.total_tokens).toBe(140);
  expect(rec.calls).toBe(2);
  expect(rec.spent_usd).toBeCloseTo(0.0123, 10);
  expect(rec.model).toBe("test-model");
  // 不是 soul agent 花的：agent/row 不记归属，不串分层上限。
  expect(rec.agent ?? null).toBeNull();
  expect(rec.row ?? null).toBeNull();
  // 进本月账本口径。
  const month = new UsageLedger(home).monthTotal(monthKeyString());
  expect(month.spentUsd).toBeCloseTo(0.0123, 10);
  expect(month.totalTokens).toBe(140);
  expect(month.calls).toBe(2);
  expect(month.incomplete).toBe(false);
});

test("Batch71AnswerUsage.test_tier_derivation_owner_and_unknown_device", async () => {
  const home = tempHome();
  const server = makeServer(home, async () => ({ text: "回答", runId: "run-1", usage: USAGE }));
  await ask(server, "owner", "owner");
  // 没给 callerClass 的不认识 caller 按 device 档（与预算闸同一分档）。
  await ask(server, "some-peer");
  const sources = ledgerRecords(home).map((r) => r.source);
  expect(sources).toEqual(["mcp-answer:owner", "mcp-answer:device"]);
});

test("Batch71AnswerUsage.test_unpriced_records_tokens_not_amount", async () => {
  const home = tempHome();
  const server = makeServer(home, async () => ({
    text: "回答", runId: "run-1",
    usage: { calls: 1, prompt_tokens: 10, completion_tokens: null, total_tokens: null, spent_usd: null, model: null },
  }));
  await ask(server, "device:d1", "device");
  const recs = ledgerRecords(home);
  expect(recs.length).toBe(1);
  expect(recs[0]!.spent_usd).toBeNull();
  expect(recs[0]!.prompt_tokens).toBe(10);
  expect(recs[0]!.completion_tokens).toBe(0);
  expect(recs[0]!.model).toBeNull();
  // 未计价：本月花费是下界，incomplete 如实标。
  expect(new UsageLedger(home).monthTotal(monthKeyString()).incomplete).toBe(true);
});

test("Batch71AnswerUsage.test_failure_with_answer_usage_still_recorded", async () => {
  const home = tempHome();
  const server = makeServer(home, async () => {
    const err = new Error("模型调用失败") as Error & { answerUsage?: McpAnswerUsage };
    err.answerUsage = USAGE;
    throw err;
  });
  const out = await ask(server, "grant:bob:g1", "grant");
  expect(out.isError).toBe(true);
  const recs = ledgerRecords(home);
  expect(recs.length).toBe(1);
  expect(recs[0]!.source).toBe("mcp-answer:grant");
  expect(recs[0]!.total_tokens).toBe(140);
});

test("Batch71AnswerUsage.test_no_usage_no_record_no_fabrication", async () => {
  const home = tempHome();
  const okServer = makeServer(home, async () => ({ text: "回答", runId: "run-1" }));
  await ask(okServer, "owner", "owner");
  const failServer = makeServer(home, async () => { throw new Error("没跑起来"); });
  const out = await ask(failServer, "owner", "owner");
  expect(out.isError).toBe(true);
  expect(ledgerRecords(home).length).toBe(0);
  expect(existsSync(join(home, USAGE_LEDGER_FILE))).toBe(false);
});

test("Batch71AnswerUsage.test_budget_rejected_not_recorded", async () => {
  const home = tempHome();
  const key = "NYRA_LIMIT_MCP_ANSWER_GRANT_PER_DAY";
  const saved = process.env[key];
  process.env[key] = "1";
  try {
    const server = makeServer(home, async () => ({ text: "回答", runId: "run-1", usage: USAGE }));
    expect((await ask(server, "grant:alice:g1", "grant")).isError).toBe(false);
    expect((await ask(server, "grant:alice:g1", "grant")).isError).toBe(true);
    // 第二次被预算闸拒绝、runner 没跑：账本只有第一笔。
    expect(ledgerRecords(home).length).toBe(1);
  } finally {
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
  }
});

test("Batch71AnswerUsage.test_ledger_write_failure_does_not_break_answer", async () => {
  const home = tempHome();
  // 账本文件位置放一个目录，追加必失败；回答照常返回。
  mkdirSync(join(home, USAGE_LEDGER_FILE));
  const server = makeServer(home, async () => ({ text: "回答照常", runId: "run-1", usage: USAGE }));
  const out = await ask(server, "owner", "owner");
  expect(out.isError).toBe(false);
  expect(out.text).toBe("回答照常");
});

test("Batch71AnswerUsage.test_record_answer_usage_sanitizes_junk", () => {
  const home = tempHome();
  // 形状不对/缺失：不记、不抛。
  recordAnswerUsage(home, undefined, "owner", "owner");
  recordAnswerUsage(home, null, "owner", "owner");
  recordAnswerUsage(home, "junk", "owner", "owner");
  // 负数/NaN/错型字段按未报处理；全零用量零增量不写行。
  recordAnswerUsage(home, {
    calls: -1, prompt_tokens: Number.NaN, completion_tokens: "40",
    total_tokens: -5, spent_usd: -0.1, model: 42,
  }, "owner", "owner");
  expect(ledgerRecords(home).length).toBe(0);
  // 部分合法：合法字段照记，非法字段不编。
  recordAnswerUsage(home, {
    calls: 1, prompt_tokens: 30, completion_tokens: -1,
    total_tokens: null, spent_usd: null, model: " m ",
  }, "grant:alice:g1", "grant");
  const recs = ledgerRecords(home);
  expect(recs.length).toBe(1);
  expect(recs[0]!.prompt_tokens).toBe(30);
  expect(recs[0]!.completion_tokens).toBe(0);
  expect(recs[0]!.spent_usd).toBeNull();
  expect(recs[0]!.model).toBe("m");
  expect(recs[0]!.source).toBe("mcp-answer:grant");
});

test("Batch71AnswerUsage.test_usage_from_summary_priced_parts", () => {
  // 主 + 子任务 + 语音已计价部分相加；token/calls 用摘要合并值。
  const usage = answerUsageFromSummary({
    calls: 3, prompt_tokens: 100, completion_tokens: 50, total_tokens: 150,
    spent_usd: 0.01, cost_status: "priced",
    delegate_spent_usd: 0.002, delegate_calls: 1,
    voice_spent_usd: null, voice_calls: 0,
  }, "model-x");
  expect(usage).toEqual({
    calls: 3, prompt_tokens: 100, completion_tokens: 50, total_tokens: 150,
    spent_usd: 0.012, model: "model-x",
  });
  // 都没计价：金额 null（记未计价），token 照记。
  const unpriced = answerUsageFromSummary({
    calls: 1, prompt_tokens: 10, completion_tokens: null, total_tokens: null,
    spent_usd: null, cost_status: "unpriced",
    delegate_spent_usd: null, delegate_calls: 0,
    voice_spent_usd: null, voice_calls: 0,
  }, null);
  expect(unpriced?.spent_usd).toBeNull();
  expect(unpriced?.prompt_tokens).toBe(10);
  // 摘要缺失/形状不对：null，不记账。
  expect(answerUsageFromSummary(null, "m")).toBeNull();
  expect(answerUsageFromSummary(undefined, "m")).toBeNull();
  expect(answerUsageFromSummary("junk", "m")).toBeNull();
  expect(answerUsageFromSummary([], "m")).toBeNull();
});

test("Batch71AnswerUsage.test_ledger_source_field_validation", () => {
  const home = tempHome();
  const ledger = new UsageLedger(home);
  const snap = {
    calls: 1, reported_calls: 1, missing_calls: 0,
    prompt_tokens: 1, completion_tokens: 1, total_tokens: 2,
    prompt_samples: 1, completion_samples: 1, total_samples: 1,
    last_prompt_tokens: 1, context_window_tokens: null,
    context_remaining_tokens: null, context_window_source: "unknown" as const,
    context_window_model: null,
  };
  // 合法来源照记；非法形状按未标来源（null），不抛错。
  expect(ledger.recordDelta(snap, null, 0.001, null, "m", undefined, null, null, "mcp-answer:grant")?.source)
    .toBe("mcp-answer:grant");
  expect(ledger.recordDelta(snap, null, 0.001, null, "m", undefined, null, null, "Bad Source!")?.source)
    .toBeNull();
  expect(ledger.recordDelta(snap, null, 0.001, null, "m")?.source).toBeNull();
  // 原始行里 source 字段存在，旧读法（readAll）照常解析。
  const lines = readFileSync(join(home, USAGE_LEDGER_FILE), "utf-8").split("\n").filter(Boolean);
  expect(lines.length).toBe(3);
  expect(ledgerRecords(home).length).toBe(3);
});
