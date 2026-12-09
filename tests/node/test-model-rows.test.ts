// tests/node/test-model-rows.test.ts — 第 5 批：每任务模型行。
// 行解析、任务归属事件、按行成本汇总、cost JSON 的 by_row，全部用临时
// home 与内存数据，不联网、不用真 token、不调真模型。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  listModelRows,
  recordTaskModelRow,
  resolveModelRow,
} from "../../src/modelRows.ts";
import { buildCostJson, summarizeByRow } from "../../src/costCli.ts";
import { handleModels } from "../../src/modelsCli.ts";
import type { LedgerRecord } from "../../src/usageLedger.ts";

function tempHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

const BASE_CONFIG = { provider: "deepseek", model: "deepseek-chat" };

function rec(over: Partial<LedgerRecord>): LedgerRecord {
  return {
    date: "2026-12-09",
    month: "2026-12",
    prompt_tokens: 100,
    completion_tokens: 50,
    total_tokens: 150,
    calls: 1,
    spent_usd: 0.01,
    model: "deepseek-chat",
    ...over,
  };
}

test("行解析：config 里配了就用配的", () => {
  const config = {
    ...BASE_CONFIG,
    models: { rows: { chat: "deepseek:deepseek-flash", pictures: "openai:gpt-image-1" } },
  };
  const chat = resolveModelRow("chat", config);
  expect(chat.source).toBe("config");
  expect(chat.provider).toBe("deepseek");
  expect(chat.model).toBe("deepseek-flash");
  const pics = resolveModelRow("pictures", config);
  expect(pics.source).toBe("config");
  expect(pics.provider).toBe("openai");
  expect(pics.model).toBe("gpt-image-1");
});

test("行解析：没配时 chat 跟默认 provider，operating 跟 chat 行", () => {
  const chat = resolveModelRow("chat", BASE_CONFIG);
  expect(chat.source).toBe("auto");
  expect(typeof chat.model).toBe("string");
  expect(chat.model).not.toBe("");
  const op = resolveModelRow("operating", BASE_CONFIG);
  expect(op.source).toBe("auto");
  expect(op.provider).toBe(chat.provider);
  expect(op.model).toBe(chat.model);
});

test("行解析：pictures/clips 没配就是不可用，不编模型", () => {
  for (const row of ["pictures", "clips"] as const) {
    const r = resolveModelRow(row, BASE_CONFIG);
    expect(r.source).toBe("unavailable");
    expect(r.model).toBe(null);
    expect(r.reason).toContain(row);
  }
});

test("行解析：配错的值不抛错——chat 回落到 auto，pictures 仍不可用", () => {
  const config = { ...BASE_CONFIG, models: { rows: { chat: "not-a-ref", pictures: "also-bad" } } };
  const chat = resolveModelRow("chat", config);
  expect(chat.source).toBe("auto");
  expect(typeof chat.model).toBe("string");
  const pics = resolveModelRow("pictures", config);
  expect(pics.source).toBe("unavailable");
  expect(pics.model).toBe(null);
});

test("行解析：没配默认 provider 时 chat/operating 同样不可用", () => {
  const config = { provider: "no-such-provider" };
  expect(resolveModelRow("chat", config).source).toBe("unavailable");
  expect(resolveModelRow("operating", config).source).toBe("unavailable");
});

test("listModelRows：一次解完四行", () => {
  const rows = listModelRows(BASE_CONFIG);
  expect(rows.map((r) => r.row)).toEqual(["chat", "operating", "pictures", "clips"]);
});

test("任务归属事件：没运行目录时走 evidence 回落，文件里有任务、行与模型", () => {
  const home = tempHome("nyra-b5-rows-");
  try {
    const where = recordTaskModelRow(home, null, { task_id: "task-1", row: "chat", model: "deepseek:deepseek-flash" });
    expect(where).toBe("evidence");
    const dir = join(home, "evidence", "model-rows");
    expect(existsSync(dir)).toBe(true);
    const files = readdirSync(dir).filter((f) => f.endsWith(".md"));
    expect(files.length).toBe(1);
    const content = readFileSync(join(dir, files[0]!), "utf-8");
    expect(content).toContain("task-1");
    expect(content).toContain("chat");
    expect(content).toContain("deepseek:deepseek-flash");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("按行汇总：只汇总记了 row 的行；没记行的不归属、不猜", () => {
  const rows = summarizeByRow(
    [
      rec({ row: "chat", spent_usd: 0.02, total_tokens: 300, calls: 2 }),
      rec({ row: "chat", spent_usd: 0.01, total_tokens: 150, calls: 1 }),
      rec({ row: "operating", spent_usd: 0.05, total_tokens: 500, calls: 1 }),
      rec({ spent_usd: 0.09, total_tokens: 900, calls: 3 }),
    ],
    "2026-12",
  );
  expect(rows.map((r) => r.row)).toEqual(["operating", "chat"]);
  const op = rows.find((r) => r.row === "operating")!;
  expect(op.spentUsd).toBeCloseTo(0.05);
  expect(op.totalTokens).toBe(500);
  const chat = rows.find((r) => r.row === "chat")!;
  expect(chat.spentUsd).toBeCloseTo(0.03);
  expect(chat.calls).toBe(3);
  // 别的月份不算进来。
  expect(summarizeByRow([rec({ month: "2026-11", row: "chat" })], "2026-12")).toEqual([]);
});

test("按行汇总：没计价的行 spentUsd 是 null，不写 0 冒充", () => {
  const rows = summarizeByRow([rec({ row: "chat", spent_usd: null })], "2026-12");
  expect(rows.length).toBe(1);
  expect(rows[0]?.spentUsd).toBe(null);
  expect(rows[0]?.totalTokens).toBe(150);
});

test("cost JSON：传入 byRow 时 monthly.by_row 出现；不传时字段不存在", () => {
  const withRows = buildCostJson({
    model: "deepseek-chat",
    config: {},
    monthly: {
      spentUsd: 0.03,
      mcpUsd: 0,
      month: "2026-12",
      resetAt: null,
      byRow: [{ row: "chat", spentUsd: 0.03, totalTokens: 450, calls: 3 }],
    },
  });
  expect(withRows.monthly?.by_row).toEqual([
    { row: "chat", spent_usd: 0.03, total_tokens: 450, calls: 3 },
  ]);
  const withoutRows = buildCostJson({
    model: "deepseek-chat",
    config: {},
    monthly: { spentUsd: 0.03, mcpUsd: 0, month: "2026-12", resetAt: null },
  });
  expect(withoutRows.monthly && "by_row" in withoutRows.monthly).toBe(false);
});

test("nyra models rows：列出四行，pictures/clips 没配就写不可用", async () => {
  const home = tempHome("nyra-b5-rows-");
  const origOut = process.stdout.write;
  const logs: string[] = [];
  process.stdout.write = ((chunk: unknown) => {
    logs.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  try {
    const code = await handleModels(["rows"], home);
    expect(code).toBe(0);
    const out = logs.join("");
    expect(out).toContain("chat");
    expect(out).toContain("operating");
    expect(out).toContain("pictures");
    expect(out).toContain("clips");
    expect(out).toContain("不可用");
  } finally {
    process.stdout.write = origOut;
    rmSync(home, { recursive: true, force: true });
  }
});
