// tests/node/test-batch61-locked-preread-index.test.ts — 第 61 批守卫：
// 锁内预读全扫优化。update/restore 当前版与 semantic 取代/过期链
// get 改走 revisionIndex 当前版定位（只存 offset/length，不存正文），
// 语义逐字不变：同号撞号取文件序末条、更高版坏行回落全扫、外部
// 追加只解析增量、半行/归档段/符号链接回落。不断墙钟：以
// revisionIndex 解析行数计数 + 源码守卫为据。
import { test, expect } from "bun:test";
import {
  appendFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readLatestRevisionRow, resetRevisionIndexForTests, revisionIndexStatsForTests,
} from "../../src/revisionIndex.ts";
import {
  MEMORY_GATE_ENTRIES_FILE, getMemoryGateEntry, restoreMemoryEntry, updateMemoryEntry,
} from "../../src/memoryGate.ts";
import {
  SEMANTIC_FACTS_FILE, createSemanticFact, expireStaleFacts, getSemanticFact,
  listSemanticFacts,
} from "../../src/semanticFacts.ts";

const QUOTES = ["用户原话依据"];
const AT = "2026-06-01T00:00:00.000Z";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function parsed(): number {
  return revisionIndexStatsForTests().parsedLines;
}

function entryRow(id: string, revision: number, content: string, extra: Record<string, unknown> = {}) {
  return {
    id, scope: "user", projectId: null, orgId: null, subject: "主题", content,
    sourceRefs: [], status: "confirmed", revision, createdAt: AT, updatedAt: AT,
    evidenceQuotes: QUOTES, prevContent: null, actor: "cli", ...extra,
  };
}

function factRow(id: string, revision: number, subject: string, content: string, extra: Record<string, unknown> = {}) {
  return {
    id, subject, content, category: "about_you", sourceSession: "s61", entryId: null,
    evidenceQuotes: QUOTES, status: "active", revision, createdAt: AT, updatedAt: AT,
    validUntil: null, supersedes: null, supersededBy: null, actor: "cli", ...extra,
  };
}

function seedEntries(home: string, fillers: number, target: Record<string, unknown>[]): void {
  const lines: string[] = [];
  for (let i = 0; i < fillers; i++) {
    lines.push(JSON.stringify(entryRow(`memg_${i.toString(16).padStart(12, "0")}`, 1, `填充正文${i}`)));
  }
  for (const r of target) lines.push(JSON.stringify(r));
  writeFileSync(join(home, MEMORY_GATE_ENTRIES_FILE), lines.join("\n") + "\n", "utf-8");
}

function seedFacts(home: string, fillers: number, target: Record<string, unknown>[]): void {
  const lines: string[] = [];
  for (let i = 0; i < fillers; i++) {
    lines.push(JSON.stringify(factRow(
      `fact_${i.toString(16).padStart(12, "0")}`, 1, `填充主题${i}`, `填充事实${i}`)));
  }
  for (const r of target) lines.push(JSON.stringify(r));
  writeFileSync(join(home, SEMANTIC_FACTS_FILE), lines.join("\n") + "\n", "utf-8");
}

const TARGET_ENTRY = "memg_aaaaaaaaaaaa";
const TARGET_FACT = "fact_aaaaaaaaaaaa";

test("Batch61.memory_update_preread_no_full_scan_on_large_ledger", () => {
  resetRevisionIndexForTests();
  const home = tmpHome("nyra61-mem-");
  try {
    seedEntries(home, 2000, [entryRow(TARGET_ENTRY, 1, "第一版"), entryRow(TARGET_ENTRY, 2, "第二版")]);
    const upd = (content: string) => updateMemoryEntry(home, TARGET_ENTRY,
      { content, evidenceQuotes: QUOTES }, null, { actor: "cli", checkVerbatim: false });
    // 首改冷建索引（全解析一次，与 CAS 共用）；之后签名命中只回读一行。
    expect(upd("第三版").revision).toBe(3);
    const before = parsed();
    const v4 = upd("第四版");
    expect(v4.revision).toBe(4);
    expect(parsed() - before).toBeLessThanOrEqual(2);
    expect(getMemoryGateEntry(home, TARGET_ENTRY)!.history.at(-1)!.prevContent).toBe("第三版");
    // 不存在的 id：索引确证无此条，零解析直接 not-found。
    const beforeMiss = parsed();
    expect(() => updateMemoryEntry(home, "memg_bbbbbbbbbbbb",
      { content: "x", evidenceQuotes: QUOTES }, null, { actor: "cli", checkVerbatim: false }))
      .toThrow("找不到记忆条目");
    expect(parsed() - beforeMiss).toBe(0);
    // 删除 + 恢复同走预读定位。
    const beforeDel = parsed();
    expect(updateMemoryEntry(home, TARGET_ENTRY, { status: "deleted" }, null,
      { actor: "cli", checkVerbatim: false }).revision).toBe(5);
    expect(restoreMemoryEntry(home, TARGET_ENTRY, "第四版", { actor: "cli" }).revision).toBe(6);
    expect(parsed() - beforeDel).toBeLessThanOrEqual(4);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch61.memory_update_external_append_delta_and_collision_tie", () => {
  resetRevisionIndexForTests();
  const home = tmpHome("nyra61-mem-ext-");
  try {
    seedEntries(home, 500, [entryRow(TARGET_ENTRY, 1, "第一版")]);
    const upd = (content: string) => updateMemoryEntry(home, TARGET_ENTRY,
      { content, evidenceQuotes: QUOTES }, null, { actor: "cli", checkVerbatim: false });
    expect(upd("第二版").revision).toBe(2); // 热索引
    const path = join(home, MEMORY_GATE_ENTRIES_FILE);
    // 外部进程追加更高版：只解析增量行 + 回读当前版一行。
    appendFileSync(path, JSON.stringify(entryRow(TARGET_ENTRY, 10, "外部第十版")) + "\n");
    let before = parsed();
    expect(upd("第十一版").revision).toBe(11);
    expect(parsed() - before).toBeLessThanOrEqual(3);
    expect(getMemoryGateEntry(home, TARGET_ENTRY)!.history.at(-1)!.prevContent).toBe("外部第十版");
    // 遗留撞号：同 revision 两行异内容，当前版取文件序末条（与 get 同义）。
    appendFileSync(path, JSON.stringify(entryRow(TARGET_ENTRY, 20, "撞号甲")) + "\n");
    appendFileSync(path, JSON.stringify(entryRow(TARGET_ENTRY, 20, "撞号乙")) + "\n");
    before = parsed();
    expect(upd("第二十一版").revision).toBe(21);
    expect(parsed() - before).toBeLessThanOrEqual(4);
    expect(getMemoryGateEntry(home, TARGET_ENTRY)!.history.at(-1)!.prevContent).toBe("撞号乙");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch61.memory_update_invalid_higher_row_falls_back_and_conflicts", () => {
  resetRevisionIndexForTests();
  const home = tmpHome("nyra61-mem-bad-");
  try {
    seedEntries(home, 10, [entryRow(TARGET_ENTRY, 1, "第一版")]);
    const upd = (content: string) => updateMemoryEntry(home, TARGET_ENTRY,
      { content, evidenceQuotes: QUOTES }, null, { actor: "cli", checkVerbatim: false });
    expect(upd("第二版").revision).toBe(2);
    // 更高版是坏行（status 不合法）：预读回落全扫以第二版为准算
    // revision 3，CAS 撞上第 99 版显式 revision-conflict，不假装成功。
    appendFileSync(join(home, MEMORY_GATE_ENTRIES_FILE),
      JSON.stringify(entryRow(TARGET_ENTRY, 99, "坏行", { status: "bogus" })) + "\n");
    const rowsBefore = readFileSync(join(home, MEMORY_GATE_ENTRIES_FILE), "utf-8");
    expect(() => upd("第三版")).toThrow("已有第 99 版");
    expect(readFileSync(join(home, MEMORY_GATE_ENTRIES_FILE), "utf-8")).toBe(rowsBefore);
    expect(getMemoryGateEntry(home, TARGET_ENTRY)!.entry.revision).toBe(2);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch61.semantic_supersede_chain_get_no_full_scan_on_large_ledger", () => {
  resetRevisionIndexForTests();
  const home = tmpHome("nyra61-fact-");
  try {
    seedFacts(home, 2000, [factRow(TARGET_FACT, 1, "目标主题", "旧事实正文")]);
    const create = (content: string) => createSemanticFact(home, {
      subject: "目标主题", content, category: "about_you",
      sourceSession: "s61", entryId: null, evidenceQuotes: QUOTES,
    }, { actor: "cli" });
    const b = create("新事实正文")!;
    expect(getSemanticFact(home, TARGET_FACT)!.fact.status).toBe("superseded");
    // 第二轮取代：取代链 get 只回读被取代事实当前版一行
    // （初始 list 的 readCached 全解析不在此计数内，见源码守卫）。
    const before = parsed();
    const c = create("更新事实正文")!;
    expect(parsed() - before).toBeLessThanOrEqual(2);
    expect(getSemanticFact(home, b.id)!.fact.status).toBe("superseded");
    expect(getSemanticFact(home, b.id)!.fact.supersededBy).toBe(c.id);
    expect(listSemanticFacts(home).filter((f) => f.subject === "目标主题").map((f) => f.id))
      .toEqual([c.id]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch61.semantic_expire_chain_get_no_full_scan_on_large_ledger", () => {
  resetRevisionIndexForTests();
  const home = tmpHome("nyra61-fact-exp-");
  try {
    const past = "2026-01-01T00:00:00.000Z";
    seedFacts(home, 2000, [
      factRow("fact_aaaaaaaaaaaa", 1, "到期甲", "会过期甲", { validUntil: past }),
      factRow("fact_bbbbbbbbbbbb", 1, "到期乙", "会过期乙", { validUntil: past }),
    ]);
    // 先建一条无关事实热索引（CAS 追加建索引），再跑过期扫。
    expect(createSemanticFact(home, {
      subject: "无关主题", content: "无关事实", category: "work",
      sourceSession: "s61", entryId: null, evidenceQuotes: QUOTES,
    }, { actor: "cli" })).not.toBeNull();
    const before = parsed();
    const { expired } = expireStaleFacts(home, new Date("2026-06-01T00:00:00.000Z"));
    expect(expired.sort()).toEqual(["fact_aaaaaaaaaaaa", "fact_bbbbbbbbbbbb"]);
    // 两条过期事实各回读当前版一行，CAS 追加不解析。
    expect(parsed() - before).toBeLessThanOrEqual(3);
    expect(getSemanticFact(home, "fact_aaaaaaaaaaaa")!.history.map((r) => r.status))
      .toEqual(["active", "expired"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch61.semantic_collision_tie_last_and_invalid_higher_fallback", () => {
  resetRevisionIndexForTests();
  const home = tmpHome("nyra61-fact-tie-");
  try {
    // 撞号：同 revision 2 两行，取代追加以文件序末条（乙）为当前版。
    seedFacts(home, 0, [
      factRow(TARGET_FACT, 1, "目标主题", "原始正文"),
      factRow(TARGET_FACT, 2, "目标主题", "撞号甲"),
      factRow(TARGET_FACT, 2, "目标主题", "撞号乙"),
    ]);
    const b = createSemanticFact(home, {
      subject: "目标主题", content: "取代正文", category: "about_you",
      sourceSession: "s61", entryId: null, evidenceQuotes: QUOTES,
    }, { actor: "cli" })!;
    const history = getSemanticFact(home, TARGET_FACT)!.history;
    expect(history.map((r) => [r.revision, r.content, r.status])).toEqual([
      [1, "原始正文", "active"],
      [2, "撞号甲", "active"],
      [2, "撞号乙", "active"],
      [3, "撞号乙", "superseded"],
    ]);
    expect(history.at(-1)!.supersededBy).toBe(b.id);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }

  const home2 = tmpHome("nyra61-fact-bad-");
  try {
    // 更高版坏行：取代链回落全扫以第 1 版算 revision 2，CAS 撞
    // 第 99 版失败重试耗尽——新事实照常建、旧事实仍生效（旧形态）。
    seedFacts(home2, 0, [
      factRow(TARGET_FACT, 1, "目标主题", "旧事实正文"),
      factRow(TARGET_FACT, 99, "目标主题", "坏行", { status: "bogus" }),
    ]);
    const b = createSemanticFact(home2, {
      subject: "目标主题", content: "新事实正文", category: "about_you",
      sourceSession: "s61", entryId: null, evidenceQuotes: QUOTES,
    }, { actor: "cli" });
    expect(b).not.toBeNull();
    expect(getSemanticFact(home2, TARGET_FACT)!.history.length).toBe(1);
    expect(getSemanticFact(home2, TARGET_FACT)!.fact.status).toBe("active");
  } finally {
    rmSync(home2, { recursive: true, force: true });
  }
});

test("Batch61.read_latest_row_fallback_shapes", () => {
  resetRevisionIndexForTests();
  const dir = tmpHome("nyra61-idx-");
  try {
    const path = join(dir, "ledger.jsonl");
    // 账本不存在 = none；存在但无此 id = none；同号取末条。
    expect(readLatestRevisionRow(path, "a")).toEqual({ kind: "none" });
    writeFileSync(path, [
      JSON.stringify({ id: "a", revision: 2, content: "甲" }),
      JSON.stringify({ id: "a", revision: 2, content: "乙" }),
      JSON.stringify({ id: "a", revision: 1, content: "旧" }),
    ].join("\n") + "\n");
    expect(readLatestRevisionRow(path, "missing")).toEqual({ kind: "none" });
    const row = readLatestRevisionRow(path, "a");
    expect(row.kind).toBe("row");
    if (row.kind === "row") {
      expect(row.revision).toBe(2);
      expect((row.raw as { content: string }).content).toBe("乙");
    }
    // 半行尾巴 / 归档段存在 / 符号链接：一律 fallback 走旧全扫。
    appendFileSync(path, '{"id":"a","revision":9');
    expect(readLatestRevisionRow(path, "a")).toEqual({ kind: "fallback" });
    writeFileSync(path, JSON.stringify({ id: "a", revision: 1, content: "x" }) + "\n");
    writeFileSync(`${path}.000001`, JSON.stringify({ id: "a", revision: 0 }) + "\n");
    expect(readLatestRevisionRow(path, "a")).toEqual({ kind: "fallback" });
    rmSync(`${path}.000001`);
    const link = join(dir, "link.jsonl");
    symlinkSync(path, link);
    expect(readLatestRevisionRow(link, "a")).toEqual({ kind: "fallback" });
    // 账本被删后不拿旧索引冒充当前版。
    expect(readLatestRevisionRow(path, "a").kind).toBe("row");
    rmSync(path);
    expect(readLatestRevisionRow(path, "a")).toEqual({ kind: "none" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch61.locked_preread_source_guard", () => {
  const root = join(import.meta.dir, "..", "..");
  const gate = readFileSync(join(root, "src", "memoryGate.ts"), "utf-8");
  const updateBody = gate.slice(
    gate.indexOf("function updateMemoryEntryLocked"),
    gate.indexOf("function restoreMemoryEntryLocked"));
  const restoreBody = gate.slice(
    gate.indexOf("function restoreMemoryEntryLocked"),
    gate.indexOf("function toEntry"));
  for (const body of [updateBody, restoreBody]) {
    expect(body).toContain("currentEntryLocked(home, id)");
    expect(body).not.toContain("getMemoryGateEntry");
  }
  const facts = readFileSync(join(root, "src", "semanticFacts.ts"), "utf-8");
  const createBody = facts.slice(
    facts.indexOf("function createSemanticFactLocked"),
    facts.indexOf("function expireStaleFactsLocked"));
  const expireBody = facts.slice(
    facts.indexOf("function expireStaleFactsLocked"),
    facts.indexOf("function findFactContradictions"));
  for (const body of [createBody, expireBody]) {
    expect(body).toContain("currentFactRevisionLocked(home,");
    expect(body).not.toContain("getSemanticFact");
  }
  // 索引不存正文：定位结构只有 revision/offset/length。
  const index = readFileSync(join(root, "src", "revisionIndex.ts"), "utf-8");
  expect(index).toContain("interface ChainEntry { revision: number; offset: number; length: number }");
  expect(index).toContain("latest: Map<string, ChainEntry>");
});
