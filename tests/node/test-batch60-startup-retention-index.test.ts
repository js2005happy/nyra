// tests/node/test-batch60-startup-retention-index.test.ts — 第 60 批守卫：
// 启动快路径传递依赖、tidy/tasks 保守保留、修订账本索引缓存。
// 假 home 造文件、env 注入，不断墙钟。
import { test, expect } from "bun:test";
import {
  appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendRevisionCas, resetRevisionIndexForTests, revisionIndexStatsForTests,
} from "../../src/revisionIndex.ts";
import { tidyRetentionSweep, undoTidyChange } from "../../src/memoryTidy.ts";
import { tasksRetentionSweep } from "../../src/retention.ts";
import { RunStore } from "../../src/runs.ts";

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const prev = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    prev.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of prev) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("Batch60.test_revision_index_cas_semantics", () => {
  resetRevisionIndexForTests();
  const dir = tmp("nyra60-idx-");
  const path = join(dir, "ledger.jsonl");
  const rev = (id: string, revision: number, content: string) => ({ id, revision, content });
  expect(appendRevisionCas(path, rev("a", 1, "x"))).toEqual({ kind: "appended" });
  expect(appendRevisionCas(path, rev("a", 2, "y"))).toEqual({ kind: "appended" });
  // 同号逐字相同 = 幂等；同号异内容 / 已有更高版 = 冲突带已有号。
  expect(appendRevisionCas(path, rev("a", 2, "y"))).toEqual({ kind: "idempotent" });
  expect(appendRevisionCas(path, rev("a", 2, "z"))).toEqual({ kind: "conflict", existingRevision: 2 });
  expect(appendRevisionCas(path, rev("a", 1, "x"))).toEqual({ kind: "idempotent" }); // 顺序语义保留
  expect(appendRevisionCas(path, rev("a", 1, "w"))).toEqual({ kind: "conflict", existingRevision: 1 });
  expect(readFileSync(path, "utf-8").trim().split("\n").length).toBe(2);
});

test("Batch60.test_revision_index_incremental_and_rebuild", () => {
  resetRevisionIndexForTests();
  const dir = tmp("nyra60-idx2-");
  const path = join(dir, "ledger.jsonl");
  // 预置 200 行外部账本，首写冷建索引全解析。
  const seed = Array.from({ length: 200 }, (_, i) =>
    JSON.stringify({ id: `id${i}`, revision: 1, content: "c" })).join("\n") + "\n";
  writeFileSync(path, seed);
  expect(appendRevisionCas(path, { id: "new", revision: 1, content: "n" })).toEqual({ kind: "appended" });
  const cold = revisionIndexStatsForTests().parsedLines;
  expect(cold).toBeGreaterThanOrEqual(200);
  // 热路径：签名全等，追加不重解析全账。
  expect(appendRevisionCas(path, { id: "new", revision: 2, content: "n2" })).toEqual({ kind: "appended" });
  expect(revisionIndexStatsForTests().parsedLines).toBe(cold);
  // 外部进程追加更高版：只解析增量，且冲突裁决正确。
  appendFileSync(path, JSON.stringify({ id: "new", revision: 5, content: "ext" }) + "\n");
  const before = revisionIndexStatsForTests().parsedLines;
  expect(appendRevisionCas(path, { id: "new", revision: 3, content: "n3" }))
    .toEqual({ kind: "conflict", existingRevision: 5 });
  expect(revisionIndexStatsForTests().parsedLines - before).toBeLessThanOrEqual(2);
  // 外部截断重写：弃索引重建，裁决按新账本。
  writeFileSync(path, JSON.stringify({ id: "solo", revision: 1, content: "s" }) + "\n");
  expect(appendRevisionCas(path, { id: "new", revision: 1, content: "n" })).toEqual({ kind: "appended" });
  expect(appendRevisionCas(path, { id: "solo", revision: 1, content: "other" }))
    .toEqual({ kind: "conflict", existingRevision: 1 });
});

test("Batch60.test_revision_index_half_line_fallback", () => {
  resetRevisionIndexForTests();
  const dir = tmp("nyra60-idx3-");
  const path = join(dir, "ledger.jsonl");
  writeFileSync(path, JSON.stringify({ id: "a", revision: 3, content: "x" }) + "\n" + '{"id":"a","revision":9');
  // 半行尾巴：回落全扫，半行 parse 失败跳过，rev4 可追加（旧口径）。
  expect(appendRevisionCas(path, { id: "a", revision: 4, content: "y" })).toEqual({ kind: "appended" });
});

function tidyLedger(home: string, applied: number, proposed: number): void {
  const lines: string[] = [];
  for (let i = 0; i < applied; i++) {
    lines.push(JSON.stringify({
      id: `chg-${i}`, kind: "merged", entryId: `memg_${String(i).padStart(12, "0")}`,
      keptEntryId: "memg_ffffffffffff", subject: "s", before: "b", after: "a",
      at: new Date(Date.now() - (applied - i) * 1000).toISOString(), by: "cli", status: "applied",
    }));
  }
  for (let i = 0; i < proposed; i++) {
    lines.push(JSON.stringify({
      id: `prop-${i}`, kind: "merged", entryId: "memg_eeeeeeeeeeee",
      keptEntryId: "memg_ffffffffffff", subject: "s", before: "b", after: "a",
      at: new Date().toISOString(), by: "cli", status: "proposed",
    }));
  }
  lines.push("{坏行");
  writeFileSync(join(home, "memory-tidy.jsonl"), lines.join("\n") + "\n");
}

test("Batch60.test_tidy_retention_default_warn_only", () => {
  const home = tmp("nyra60-tidy-");
  tidyLedger(home, 30, 2);
  withEnv({ NYRA_LIMIT_MEMORY_TIDY_APPLIED_KEEP: undefined, NYRA_LIMIT_MEMORY_TIDY_WARN_BYTES: "10" }, () => {
    const { removed, warning } = tidyRetentionSweep(home);
    expect(removed).toBe(0); // 默认不删
    expect(warning).toContain("NYRA_LIMIT_MEMORY_TIDY_APPLIED_KEEP");
  });
  expect(readFileSync(join(home, "memory-tidy.jsonl"), "utf-8")).toContain("chg-0");
});

test("Batch60.test_tidy_retention_opt_in_crops_oldest_applied_only", () => {
  const home = tmp("nyra60-tidy2-");
  tidyLedger(home, 30, 2);
  withEnv({ NYRA_LIMIT_MEMORY_TIDY_APPLIED_KEEP: "10", NYRA_LIMIT_MEMORY_TIDY_DAYS: undefined }, () => {
    const { removed } = tidyRetentionSweep(home);
    expect(removed).toBe(20);
  });
  const raw = readFileSync(join(home, "memory-tidy.jsonl"), "utf-8");
  expect(raw).not.toContain("chg-0\"");
  expect(raw).toContain("chg-29");
  expect(raw).toContain("prop-0"); // proposed 永不裁
  expect(raw).toContain("{坏行"); // 坏行原样保留
});

test("Batch60.test_tidy_undo_beyond_old_1000_window", () => {
  const home = tmp("nyra60-tidy3-");
  // 1001 条 applied 之后，最旧一条此前被 listTidyChanges(1000) 窗口
  // 挤掉、undo 假报找不到；第 60 批全账扫描定位。条目不存在时
  // restore 回 null，但定位阶段不应因窗口错过——用不存在 entryId
  // 验证返回 null 且不抛错，并以账本未被改写为据。
  tidyLedger(home, 1001, 0);
  const before = readFileSync(join(home, "memory-tidy.jsonl"), "utf-8");
  // 定位到最旧一条后 restore 因条目不存在抛错——证明没被窗口挤掉
  // （旧口径会在定位阶段就回 null、根本走不到 restore）。
  expect(() => undoTidyChange(home, "chg-0")).toThrow("找不到记忆条目");
  expect(readFileSync(join(home, "memory-tidy.jsonl"), "utf-8")).toBe(before);
});

function seedTasks(home: string, terminal: number, running: number): void {
  const store = new RunStore(join(home, "tasks"));
  for (let i = 0; i < terminal; i++) {
    const st = store.create(`t${i}`, "s", home, "readonly", 1, "failed");
  }
  for (let i = 0; i < running; i++) {
    const st = store.create(`r${i}`, "s", home, "readonly", 1, "running");
  }
}

test("Batch60.test_tasks_retention_default_warn_only", () => {
  const home = tmp("nyra60-tasks-");
  seedTasks(home, 15, 1);
  withEnv({ NYRA_LIMIT_TASKS_KEEP: undefined, NYRA_LIMIT_TASKS_WARN_COUNT: "10" }, () => {
    const { removed, warned } = tasksRetentionSweep(home);
    expect(removed).toBe(0);
    expect(warned).toBe(true);
  });
  expect(readdirSync(join(home, "tasks")).length).toBeGreaterThanOrEqual(16);
});

test("Batch60.test_tasks_retention_opt_in_and_live_lock", () => {
  const home = tmp("nyra60-tasks2-");
  seedTasks(home, 30, 1);
  withEnv({ NYRA_LIMIT_TASKS_KEEP: "10" }, () => {
    const { removed } = tasksRetentionSweep(home);
    expect(removed).toBe(20); // 只裁终态，running 保留
  });
  const left = new RunStore(join(home, "tasks")).list();
  expect(left.filter((s) => s.status === "running").length).toBe(1);
  expect(left.filter((s) => s.status === "failed").length).toBe(10);
  // 活 worker 锁持有时整轮跳过。
  const home2 = tmp("nyra60-tasks3-");
  seedTasks(home2, 30, 0);
  mkdirSync(join(home2, "tasks"), { recursive: true });
  writeFileSync(join(home2, "tasks", "worker.lock"), String(process.pid === 1 ? 2 : 1));
  // pid 1 在容器里通常存活；若不可达则本断言退化为不删或删均可——
  // 用当前进程父 pid 更稳：ppid 必活且 != 本进程。
  writeFileSync(join(home2, "tasks", "worker.lock"), String(process.ppid));
  withEnv({ NYRA_LIMIT_TASKS_KEEP: "10" }, () => {
    expect(tasksRetentionSweep(home2).removed).toBe(0);
  });
  expect(existsSync(join(home2, "tasks", "worker.lock"))).toBe(true);
});
