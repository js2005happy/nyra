// tests/node/test-batch66-memorygate-history.test.ts — 第 66 批守卫：
// getMemoryGateEntry 历史走 revisionIndex 定位回读（照 semanticFacts
// getSemanticFact 第 64 批形态）：暖索引后只解析该 id 行数不全扫、
// 同号历史全量且当前版取文件序末条、坏形状行过滤口径不变、
// 符号链接账本回落全扫仍读得到、不存在 id 返回 null。
import { test, expect } from "bun:test";
import {
  appendFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getMemoryGateEntry, MEMORY_GATE_ENTRIES_FILE,
} from "../../src/memoryGate.ts";
import {
  readRevisionHistoryRows, resetRevisionIndexForTests,
  revisionIndexStatsForTests,
} from "../../src/revisionIndex.ts";

function entryRow(id: string, revision: number, content: string, updatedAt: string) {
  return {
    id, scope: "user", projectId: null, orgId: null, subject: "主题",
    content, sourceRefs: [], status: "confirmed", revision,
    createdAt: "2026-12-01T00:00:00.000Z", updatedAt,
    evidenceQuotes: [content], prevContent: null, actor: "cli",
  };
}

test("Batch66.test_memorygate_history_via_index_rows_only", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b66-hist-"));
  try {
    resetRevisionIndexForTests();
    const path = join(home, MEMORY_GATE_ENTRIES_FILE);
    const lines: string[] = [];
    // 目标 id 三行（含同号撞号行）+ 一行坏形状（status 非法）；
    // 另 200 条无关 id 行，暖索引后历史回读不应再解析它们。
    lines.push(JSON.stringify(entryRow("memg_0123456789ab", 1, "第一版", "2026-12-01T00:00:00.000Z")));
    for (let i = 0; i < 200; i++) {
      lines.push(JSON.stringify(entryRow(
        `memg_${i.toString(16).padStart(12, "0")}`, 1, `无关条目${i}`,
        "2026-12-01T00:00:00.000Z")));
    }
    lines.push(JSON.stringify(entryRow("memg_0123456789ab", 2, "第二版甲", "2026-12-02T00:00:00.000Z")));
    lines.push(JSON.stringify({
      ...entryRow("memg_0123456789ab", 3, "坏形状版", "2026-12-03T00:00:00.000Z"),
      status: "bogus",
    }));
    lines.push(JSON.stringify(entryRow("memg_0123456789ab", 2, "第二版乙", "2026-12-04T00:00:00.000Z")));
    writeFileSync(path, lines.join("\n") + "\n", "utf-8");

    // 同号历史全量（甲、乙都在）、坏形状行被过滤、当前版取末条乙。
    const first = getMemoryGateEntry(home, "memg_0123456789ab")!;
    expect(first.history.map((r) => r.content)).toEqual(["第一版", "第二版甲", "第二版乙"]);
    expect(first.entry.content).toBe("第二版乙");
    expect(first.entry.revision).toBe(2);

    // 不存在 id：索引确证 none，返回 null 且不再解析任何行。
    const beforeNone = revisionIndexStatsForTests().parsedLines;
    expect(getMemoryGateEntry(home, "memg_ffffffffffff")).toBeNull();
    expect(revisionIndexStatsForTests().parsedLines - beforeNone).toBe(0);

    // 索引已暖：再读历史只解析目标 id 的 4 行定位（坏形状行也回读、
    // 由调用方过滤），不全扫 204 行。
    const before = revisionIndexStatsForTests().parsedLines;
    const again = getMemoryGateEntry(home, "memg_0123456789ab")!;
    expect(again.history.map((r) => r.content)).toEqual(["第一版", "第二版甲", "第二版乙"]);
    expect(again.entry.content).toBe("第二版乙");
    expect(revisionIndexStatsForTests().parsedLines - before).toBe(4);

    // 外部追加新版后历史跟上（增量入链），当前版随之更新。
    appendFileSync(path, JSON.stringify(
      entryRow("memg_0123456789ab", 3, "第三版", "2026-12-05T00:00:00.000Z")) + "\n");
    const grown = getMemoryGateEntry(home, "memg_0123456789ab")!;
    expect(grown.history.map((r) => r.revision)).toEqual([1, 2, 2, 3]);
    expect(grown.entry.content).toBe("第三版");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch66.test_memorygate_history_symlink_ledger_falls_back", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b66-link-"));
  try {
    resetRevisionIndexForTests();
    const real = join(home, "real-entries.jsonl");
    writeFileSync(real, JSON.stringify(
      entryRow("memg_0123456789ab", 1, "软链账本正文", "2026-12-01T00:00:00.000Z")) + "\n", "utf-8");
    try {
      symlinkSync(real, join(home, MEMORY_GATE_ENTRIES_FILE), "file");
    } catch {
      return; // 无软链权限的平台跳过（Windows 非管理员）
    }
    expect(readRevisionHistoryRows(join(home, MEMORY_GATE_ENTRIES_FILE), "memg_0123456789ab").kind)
      .toBe("fallback");
    // 回落全扫仍读得到，语义不变；不存在 id 仍为 null。
    expect(getMemoryGateEntry(home, "memg_0123456789ab")?.entry.content).toBe("软链账本正文");
    expect(getMemoryGateEntry(home, "memg_ffffffffffff")).toBeNull();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch66.test_memorygate_history_missing_ledger_is_null", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b66-none-"));
  try {
    resetRevisionIndexForTests();
    // 账本不存在：none 直回 null，不抛错。
    expect(getMemoryGateEntry(home, "memg_0123456789ab")).toBeNull();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
