// tests/node/test-batch54-resource-limits.test.ts — 第 54 批守卫：
// 资源耗尽上限。累积封顶、账本分段轮转（只分段不删行、缺段可见）、
// 长驻表封顶、保留上限。全部确定性断言，不断墙钟。
import { test, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import {
  CappedText, appendLedgerLine, ledgerSegmentPaths, limitFromEnv,
  pruneCorruptBackups, readLedgerAllLines, rotateLedgerIfNeeded,
} from "../../src/resourceLimits.ts";
import { clearReadCacheForTests, readCacheStatsForTests, readCached } from "../../src/readCache.ts";
import { executeTool, newToolContext } from "../../src/tools.ts";
import { Gateway } from "../../src/gateway.ts";
import { RunStore } from "../../src/runs.ts";
import { EvidenceStore } from "../../src/evidence.ts";
import { ShadowSnapshotStore } from "../../src/shadowSnapshots.ts";

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function withEnv<T>(vars: Record<string, string>, fn: () => T): T {
  const prev = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    prev.set(k, process.env[k]);
    process.env[k] = v;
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

test("Batch54.test_limit_from_env_parse_clamp_fallback", () => {
  withEnv({ NYRA_LIMIT_TEST_X: "42" }, () => {
    expect(limitFromEnv("TEST_X", 10, 1, 100)).toBe(42);
  });
  withEnv({ NYRA_LIMIT_TEST_X: "99999" }, () => {
    expect(limitFromEnv("TEST_X", 10, 1, 100)).toBe(100); // 钳上界
  });
  withEnv({ NYRA_LIMIT_TEST_X: "-5" }, () => {
    expect(limitFromEnv("TEST_X", 10, 1, 100)).toBe(1); // 钳下界
  });
  for (const bad of ["abc", "1.5", "10x", "", "1e9"]) {
    withEnv({ NYRA_LIMIT_TEST_X: bad }, () => {
      expect(limitFromEnv("TEST_X", 10, 1, 100)).toBe(10); // 写坏回默认
    });
  }
  delete process.env.NYRA_LIMIT_TEST_X;
  expect(limitFromEnv("TEST_X", 10, 1, 100)).toBe(10);
});

test("Batch54.test_capped_text_keeps_head_counts_omitted", () => {
  const cap = new CappedText(10);
  cap.push("12345");
  cap.push("67890ABCDE");
  cap.push("more");
  expect(cap.text()).toBe("1234567890");
  expect(cap.omittedChars).toBe(9);
  expect(cap.totalChars).toBe(19);
  expect(cap.note()).toContain("9");
  const small = new CappedText(10);
  small.push("hi");
  expect(small.note()).toBe("");
});

test("Batch54.test_ledger_rotation_segments_manifest_and_missing", () => {
  const dir = tmp("nyra-b54-ledger-");
  const path = join(dir, "audit.jsonl");
  writeFileSync(path, "x".repeat(100) + "\n", "utf-8");
  expect(rotateLedgerIfNeeded(path, 50)).toBe(true);
  expect(existsSync(path)).toBe(false); // 当前段已归档，新段待追加时创建
  const { archived } = ledgerSegmentPaths(path);
  expect(archived.length).toBe(1);
  expect(archived[0]).toContain("audit.jsonl.000001");
  appendLedgerLine(path, JSON.stringify({ n: 2 }));
  const all = readLedgerAllLines(path);
  expect(all.lines.length).toBe(2);
  expect(all.missingSegments).toEqual([]);
  // 清单哈希链：第二段轮转后 prev 指向第一行清单哈希
  writeFileSync(path, readFileSync(path, "utf-8") + "y".repeat(100) + "\n", "utf-8");
  expect(rotateLedgerIfNeeded(path, 50)).toBe(true);
  const manifest = readFileSync(`${path}.manifest.jsonl`, "utf-8").trim().split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  expect(manifest.length).toBe(2);
  expect(manifest[0]!.prevManifestSha256).toBeNull();
  expect(typeof manifest[1]!.prevManifestSha256).toBe("string");
  expect(manifest[1]!.segment).toBe("audit.jsonl.000002");
  // 删掉一段：缺段必须可见，不静默
  rmSync(archived[0]!);
  const after = readLedgerAllLines(path);
  expect(after.missingSegments).toEqual(["audit.jsonl.000001"]);
});

test("Batch54.test_read_cache_evicts_oldest", () => {
  const dir = tmp("nyra-b54-cache-");
  clearReadCacheForTests();
  const loads = new Map<string, number>();
  withEnv({ NYRA_LIMIT_READ_CACHE_ENTRIES: "16" }, () => {
    for (let i = 0; i < 20; i++) {
      const p = join(dir, `f${i}.txt`);
      writeFileSync(p, `v${i}`, "utf-8");
      readCached(p, () => {
        loads.set(p, (loads.get(p) ?? 0) + 1);
        return readFileSync(p, "utf-8");
      });
    }
    expect(readCacheStatsForTests().entries).toBeLessThanOrEqual(16);
    // 最旧的已被淘汰：再读要重跑 loader
    const first = join(dir, "f0.txt");
    readCached(first, () => {
      loads.set(first, (loads.get(first) ?? 0) + 1);
      return readFileSync(first, "utf-8");
    });
    expect(loads.get(first)).toBe(2);
  });
  clearReadCacheForTests();
});

test("Batch54.test_shell_output_accumulation_capped", async () => {
  const dir = tmp("nyra-b54-shell-");
  writeFileSync(join(dir, "gen.cjs"), "process.stdout.write('x'.repeat(100000));\n", "utf-8");
  const ctx = newToolContext({ workdir: dir, mode: "full", interactive: false });
  const prev = process.env.NYRA_LIMIT_SHELL_OUTPUT_CHARS;
  process.env.NYRA_LIMIT_SHELL_OUTPUT_CHARS = "16384";
  try {
    const out = await executeTool("shell", { command: `"${process.execPath}" gen.cjs`, timeout: 30 }, ctx);
    // 结果截 8000 + 省略说明；累积上限 16384，省略 100000-16384
    expect(out).toContain("已丢弃");
    expect(out).toContain(String(100000 - 16384));
    expect(out.length).toBeLessThan(9000);
  } finally {
    if (prev === undefined) delete process.env.NYRA_LIMIT_SHELL_OUTPUT_CHARS;
    else process.env.NYRA_LIMIT_SHELL_OUTPUT_CHARS = prev;
  }
});

test("Batch54.test_gateway_events_capped_cursor_monotonic", async () => {
  const home = tmp("nyra-b54-gw-home-");
  const workdir = tmp("nyra-b54-gw-wd-");
  const gw = new Gateway({ home, workdir });
  withEnv({ NYRA_LIMIT_GATEWAY_EVENTS: "100" }, () => {
    const run = gw.getRun("s1");
    for (let i = 0; i < 150; i++) gw.record(run, "tick", { i });
    expect(run.events.length).toBe(100);
    expect(run.eventsDropped).toBe(50);
    expect(run.events[run.events.length - 1]!.seq).toBe(149);
  });
  // 第 81 批：同步 sessionView 退役，事件切片断言改走 async 版
  // （封顶已在记录时落定，视图读取不依赖环境变量）。
  const view = await gw.sessionViewAsync("s1", 0) as { events: unknown[]; next: number };
  expect(view.next).toBe(150);
  expect(view.events.length).toBe(100);
  const tail = await gw.sessionViewAsync("s1", 140) as { events: { seq: number }[]; next: number };
  expect(tail.events.length).toBe(10);
  expect(tail.events[0]!.seq).toBe(140);
});

test("Batch54.test_gateway_runs_table_capped_keeps_running", () => {
  const home = tmp("nyra-b54-gw2-home-");
  const workdir = tmp("nyra-b54-gw2-wd-");
  const gw = new Gateway({ home, workdir });
  withEnv({ NYRA_LIMIT_GATEWAY_RUNS: "8" }, () => {
    const running = gw.getRun("running-one");
    running.status = "running";
    for (let i = 0; i < 20; i++) gw.getRun(`s${i}`);
    expect(gw.runs.size).toBeLessThanOrEqual(9);
    expect(gw.runs.has("running-one")).toBe(true);
    expect(gw.runs.has("s19")).toBe(true);
  });
});

test("Batch54.test_run_store_prunes_old_terminal_keeps_running", () => {
  const dir = tmp("nyra-b54-runs-");
  const store = new RunStore(join(dir, "runs"));
  const ids: string[] = [];
  for (let i = 0; i < 25; i++) {
    const st = store.create(`t${i}`, "s", dir, "readonly", 1, "running");
    store.setStatus(st.run_id, "completed_unverified");
    ids.push(st.run_id);
  }
  const running = store.create("live", "s", dir, "readonly", 1, "running");
  const removed = store.pruneTerminalRuns(10);
  expect(removed).toBe(15);
  const left = readdirSync(join(dir, "runs"));
  expect(left.length).toBe(11); // 10 终态 + 1 running
  expect(left).toContain(running.run_id);
  expect(left).toContain(ids[ids.length - 1]);
  expect(left).not.toContain(ids[0]);
});

test("Batch54.test_evidence_partition_archives_oldest", () => {
  const dir = tmp("nyra-b54-ev-");
  withEnv({ NYRA_LIMIT_EVIDENCE_FILES: "20" }, () => {
    const store = new EvidenceStore(dir, "sess");
    for (let i = 0; i < 25; i++) store.save("web", `https://example.com/${i}`, `body ${i}`);
    const top = readdirSync(join(dir, "sess")).filter((f) => f.endsWith(".md"));
    expect(top.length).toBeLessThanOrEqual(20);
    const archives = readdirSync(join(dir, "sess")).filter((f) => f.startsWith("archive-"));
    expect(archives.length).toBeGreaterThanOrEqual(1);
    const archivedCount = archives.reduce(
      (n, a) => n + readdirSync(join(dir, "sess", a)).filter((f) => f.endsWith(".md")).length, 0);
    expect(top.length + archivedCount).toBe(25); // 证据不丢，只归档
  });
});

test("Batch54.test_shadow_snapshots_retention", () => {
  const home = tmp("nyra-b54-shadow-home-");
  const workdir = tmp("nyra-b54-shadow-wd-");
  writeFileSync(join(workdir, "a.txt"), "hello\n", "utf-8");
  const store = new ShadowSnapshotStore(home, workdir, "sess", { gitAvailable: () => false });
  withEnv({ NYRA_LIMIT_SHADOW_SNAPSHOTS: "5" }, () => {
    for (let i = 0; i < 8; i++) {
      store.snapshot("write_file", join(workdir, "a.txt"), `edit ${i}`, [{ role: "user", content: `m${i}` }], "sess", null);
    }
    const records = store.list();
    expect(records.length).toBe(5);
    // 最新一张仍可解析恢复目标
    expect(store.resolve("1").id).toBe(records[0]!.id);
  });
});

test("Batch54.test_prune_corrupt_backups_keeps_newest_per_source", () => {
  const dir = tmp("nyra-b54-corrupt-");
  for (let i = 0; i < 6; i++) {
    const p = join(dir, `ledger.jsonl.corrupt-${1000 + i}`);
    writeFileSync(p, "bad", "utf-8");
    const t = new Date(Date.now() - (6 - i) * 1000);
    utimesSync(p, t, t);
  }
  writeFileSync(join(dir, "other.json.corrupt-1"), "bad", "utf-8");
  writeFileSync(join(dir, "ledger.jsonl"), "good", "utf-8");
  const removed = pruneCorruptBackups(dir, 3);
  expect(removed).toBe(3);
  const left = readdirSync(dir).sort();
  expect(left).toContain("ledger.jsonl");
  expect(left).toContain("other.json.corrupt-1");
  expect(left.filter((f) => f.startsWith("ledger.jsonl.corrupt-")).length).toBe(3);
  expect(left).toContain("ledger.jsonl.corrupt-1005");
  mkdirSync(join(dir, "sub"), { recursive: true });
});

test("Batch54.test_read_file_head_only_over_cap", async () => {
    const work = mkdtempSync(join(tmpdir(), "nyra-b54-read-"));
    writeFileSync(join(work, "big.txt"), "y".repeat(200_000), "utf-8");
    process.env.NYRA_LIMIT_READ_FILE_BYTES = "65536";
    try {
      const ctx = newToolContext({ workdir: work, mode: "full", interactive: false });
      const out = await executeTool("read_file", { path: "big.txt" }, ctx);
      expect(out).toContain("超过 read_file 上限 65536 字节");
      expect(out).toContain("200000");
      expect(out.length).toBeLessThan(20_000);
    } finally {
      delete process.env.NYRA_LIMIT_READ_FILE_BYTES;
      rmSync(work, { recursive: true, force: true });
    }
  });

test("Batch54.test_grep_walk_cap_noted", async () => {
    const work = mkdtempSync(join(tmpdir(), "nyra-b54-grep-"));
    for (let i = 0; i < 150; i++) writeFileSync(join(work, `f${String(i).padStart(3, "0")}.txt`), "needle\n", "utf-8");
    process.env.NYRA_LIMIT_GREP_FILES = "100";
    try {
      const ctx = newToolContext({ workdir: work, mode: "full", interactive: false });
      const out = await executeTool("grep_search", { pattern: "needle", path: ".", max_results: 5 }, ctx);
      expect(out).toContain("遍历已达上限 100 个文件");
    } finally {
      delete process.env.NYRA_LIMIT_GREP_FILES;
      rmSync(work, { recursive: true, force: true });
    }
  });

test("Batch54.test_tool_result_central_cap", async () => {
  const work = mkdtempSync(join(tmpdir(), "nyra-b54-central-"));
  for (let i = 0; i < 100; i++) writeFileSync(join(work, `f${String(i).padStart(3, "0")}.txt`), "needle " + "z".repeat(190) + "\n", "utf-8");
  process.env.NYRA_LIMIT_TOOL_RESULT_CHARS = "8000";
  try {
    const ctx = newToolContext({ workdir: work, mode: "full", interactive: false });
    const out = await executeTool("grep_search", { pattern: "needle", path: ".", max_results: 100 }, ctx);
    expect(out).toContain("工具结果超过上限 8000 字符");
    expect(out.length).toBeLessThan(12000);
  } finally {
    delete process.env.NYRA_LIMIT_TOOL_RESULT_CHARS;
    rmSync(work, { recursive: true, force: true });
  }
});

test("Batch54.test_pdf_bfrange_width_capped_and_list_dir_capped", async () => {
  const { parseToUnicodeCMap } = await import("../../src/knowledge.ts");
  const cmap = parseToUnicodeCMap("1 beginbfrange\n<00000000> <FFFFFFFF> <0041>\nendbfrange\n");
  expect(cmap.map.size).toBeLessThanOrEqual(65537);
  const work = mkdtempSync(join(tmpdir(), "nyra-b54-list-"));
  try {
    for (let i = 0; i < 1100; i++) writeFileSync(join(work, `f${String(i).padStart(4, "0")}.txt`), "x", "utf-8");
    const ctx = newToolContext({ workdir: work, mode: "full", interactive: false });
    const out = await executeTool("list_dir", { path: "." }, ctx);
    expect(out).toContain("共 1100 项，只显示前 1000 项");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
