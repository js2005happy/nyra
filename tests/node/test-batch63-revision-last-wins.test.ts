// tests/node/test-batch63-revision-last-wins.test.ts — 第 63 批守卫：
// 同 id+revision 两行异内容（遗留撞号账本）时，semantic-facts 与
// memory-entries 两本账的 list/get/search/缓存折叠/revisionIndex
// 当前版定位统一取文件序末条。此前 list 同号取先条、get 与索引取
// 末条，同一条当前版在不同入口读出不同正文（62 批登记）。
import { test, expect } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getSemanticFact, listSemanticFacts, searchSemanticFacts,
  resetSemanticLatestCacheForTests, SEMANTIC_FACTS_FILE,
} from "../../src/semanticFacts.ts";
import {
  getMemoryGateEntry, listMemoryGateEntries, MEMORY_GATE_ENTRIES_FILE,
} from "../../src/memoryGate.ts";
import {
  readLatestRevisionRow, resetRevisionIndexForTests,
} from "../../src/revisionIndex.ts";

function factRow(revision: number, content: string, updatedAt: string) {
  return {
    id: "fact_0123456789ab", subject: "撞号主题", content,
    category: "about_you", sourceSession: "s1", entryId: null,
    evidenceQuotes: [content], status: "active", revision,
    createdAt: "2026-12-01T00:00:00.000Z", updatedAt,
    validUntil: null, supersedes: null, supersededBy: null, actor: "cli",
  };
}

function entryRow(revision: number, content: string, updatedAt: string) {
  return {
    id: "memg_0123456789ab", scope: "user", projectId: null, orgId: null,
    subject: "撞号主题", content, sourceRefs: [], status: "confirmed",
    revision, createdAt: "2026-12-01T00:00:00.000Z", updatedAt,
    evidenceQuotes: ["用户原话依据"], prevContent: null, actor: "cli",
  };
}

test("Batch63.test_semantic_same_revision_list_get_search_take_last", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b63-facts-"));
  try {
    resetSemanticLatestCacheForTests();
    resetRevisionIndexForTests();
    const path = join(home, SEMANTIC_FACTS_FILE);
    // 先只落 rev2 先条，list 读到它（缓存建好）；再外部追加同号末条，
    // 增量折叠路径也必须改看末条，不能停在缓存里的先条。
    writeFileSync(path, [
      factRow(1, "原始正文", "2026-12-01T00:00:00.000Z"),
      factRow(2, "alpha firstversion", "2026-12-02T00:00:00.000Z"),
    ].map((r) => JSON.stringify(r)).join("\n") + "\n", "utf-8");
    expect(listSemanticFacts(home).find((f) => f.id === "fact_0123456789ab")?.content)
      .toBe("alpha firstversion");

    appendFileSync(path, JSON.stringify(
      factRow(2, "beta secondversion", "2026-12-03T00:00:00.000Z")) + "\n");

    // list（增量折叠）、get、search、索引定位四口径一致取末条。
    expect(listSemanticFacts(home).find((f) => f.id === "fact_0123456789ab")?.content)
      .toBe("beta secondversion");
    const got = getSemanticFact(home, "fact_0123456789ab")!;
    expect(got.fact.content).toBe("beta secondversion");
    expect(got.history.map((r) => r.revision)).toEqual([1, 2, 2]);
    expect(searchSemanticFacts(home, "secondversion").map((h) => h.fact.content))
      .toEqual(["beta secondversion"]);
    expect(searchSemanticFacts(home, "firstversion")).toEqual([]);
    const row = readLatestRevisionRow(path, "fact_0123456789ab");
    expect(row.kind).toBe("row");
    if (row.kind === "row") {
      expect((row.raw as { content: string }).content).toBe("beta secondversion");
    }

    // 清缓存全量重建折叠同样取末条。
    resetSemanticLatestCacheForTests();
    expect(listSemanticFacts(home).find((f) => f.id === "fact_0123456789ab")?.content)
      .toBe("beta secondversion");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch63.test_memory_gate_same_revision_list_get_take_last", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b63-entries-"));
  try {
    resetRevisionIndexForTests();
    const path = join(home, MEMORY_GATE_ENTRIES_FILE);
    writeFileSync(path, [
      entryRow(1, "原始正文", "2026-12-01T00:00:00.000Z"),
      entryRow(2, "撞号正文甲", "2026-12-02T00:00:00.000Z"),
      entryRow(2, "撞号正文乙", "2026-12-03T00:00:00.000Z"),
    ].map((r) => JSON.stringify(r)).join("\n") + "\n", "utf-8");

    expect(listMemoryGateEntries(home).find((e) => e.id === "memg_0123456789ab")?.content)
      .toBe("撞号正文乙");
    const got = getMemoryGateEntry(home, "memg_0123456789ab")!;
    expect(got.entry.content).toBe("撞号正文乙");
    expect(got.history.map((r) => r.revision)).toEqual([1, 2, 2]);
    const row = readLatestRevisionRow(path, "memg_0123456789ab");
    expect(row.kind).toBe("row");
    if (row.kind === "row") {
      expect((row.raw as { content: string }).content).toBe("撞号正文乙");
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
