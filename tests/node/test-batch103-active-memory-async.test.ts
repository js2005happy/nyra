// tests/node/test-batch103-active-memory-async.test.ts — 第 103 批面 3。
// 钉住的事：
//   - memory async 双生（syncMemoryIndexAsync/listMemoryEntriesAsync/
//     searchMemoryEntriesAsync）与同步基线命中逐项一致，签名缓存共用；
//   - 记忆索引损坏 async 同样 fail-closed（备份+抛 index_corrupt、
//     不覆盖原文件），召回里记忆段失败被吞、知识库照常；
//   - knowledge listBasesAsync/searchWithOptionsAsync 与同步基线一致
//     （topK/rerank 选项面，纯 BM25 不走 worker/向量）；
//   - 单个知识库坏了跳过，不拦别的库；
//   - 并发 searchMemoryEntriesAsync 同文件 id 稳定不撞（per-path 串行链）；
//   - activeMemory quick/deep 全切 async 面，命中与同步基线一致。
import { test, expect } from "bun:test";
import {
  appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  listMemoryEntries, listMemoryEntriesAsync, memoryIndexPath,
  searchMemoryEntries, searchMemoryEntriesAsync, MemoryDeleteError,
} from "../../src/memory.ts";
import { KnowledgeBase } from "../../src/knowledge.ts";
import { recallBeforeReply, type ActiveMemoryHit } from "../../src/activeMemory.ts";
import { ConversationStore } from "../../src/conversations.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (tag: string) => mkdtempSync(join(tmpdir(), `nyra-b103-${tag}-`));

function seedMemory(home: string, lines: string[]): string {
  const path = join(home, "MEMORY.md");
  writeFileSync(path, lines.join("\n") + "\n", "utf-8");
  return path;
}

function seedKb(home: string, name: string, notes: [string, string][]): KnowledgeBase {
  const kb = new KnowledgeBase(join(home, "knowledge"));
  kb.create(name, "");
  for (const [title, text] of notes) kb.addText(name, text, title, "test");
  return kb;
}

function clip(text: string, max: number): string {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

function dedupe(hits: ActiveMemoryHit[]): ActiveMemoryHit[] {
  const seen = new Set<string>();
  const out: ActiveMemoryHit[] = [];
  for (const h of hits) {
    const key = `${h.source}:${clip(h.text, 120)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(h);
  }
  return out;
}

/** 同步基线：按旧 quickRecall 口径用同步 API 组装（记忆 5 + 每库 3）。 */
function syncQuickBaseline(home: string, query: string): ActiveMemoryHit[] {
  const hits: ActiveMemoryHit[] = [];
  for (const { score, entry } of searchMemoryEntries(join(home, "MEMORY.md"), query, { limit: 5, home })) {
    hits.push({ source: "memory", ref: entry.id, text: clip(entry.text, 300), score });
  }
  const kb = new KnowledgeBase(join(home, "knowledge"));
  for (const base of kb.listBases()) {
    const name = String((base as { name?: unknown }).name ?? "");
    if (!name) continue;
    for (const [score, note] of kb.search(name, query, 3)) {
      hits.push({ source: "knowledge", ref: `${name}:${note.title ?? ""}`, text: clip(note.text ?? "", 300), score });
    }
  }
  return dedupe(hits.sort((a, b) => b.score - a.score));
}

test("batch103: memory async 双生与同步基线一致（索引由 async 首建）", async () => {
  const home = tmpHome("mem");
  const memoryPath = seedMemory(home, [
    "- [2026-12-01 09:00] 用户喜欢用工业机器人调试做例子。",
    "- [2026-12-02 09:00] 工业机器人调试先检查伺服驱动器参数。",
    "今天天气晴。",
    "用户的店卖宠物用品。",
  ]);
  // async 先跑：索引由 saveMemoryIndexAsync 落盘，id 随后被同步版复用。
  const asyncList = await listMemoryEntriesAsync(memoryPath, home);
  expect(asyncList.length).toBe(4);
  expect(existsSync(memoryIndexPath(memoryPath))).toBe(true);
  expect(listMemoryEntries(memoryPath, home)).toEqual(asyncList);
  const asyncHits = await searchMemoryEntriesAsync(memoryPath, "工业机器人调试", { limit: 5, home });
  const syncHits = searchMemoryEntries(memoryPath, "工业机器人调试", { limit: 5, home });
  expect(asyncHits.map((h) => [h.score, h.entry.id, h.entry.text]))
    .toEqual(syncHits.map((h) => [h.score, h.entry.id, h.entry.text]));
  expect(asyncHits.length).toBeGreaterThanOrEqual(2);
  // owner 不符与缺文件口径同同步版。
  await expect(searchMemoryEntriesAsync(memoryPath, "工业机器人", { owner: "bot:room1/bot1", home }))
    .rejects.toThrow("owner 不符");
  expect(await listMemoryEntriesAsync(join(home, "不存在.md"), home)).toEqual([]);
  expect(await searchMemoryEntriesAsync(join(home, "不存在.md"), "工业机器人", { home })).toEqual([]);
});

test("batch103: knowledge listBasesAsync/searchWithOptionsAsync 与同步基线一致", async () => {
  const home = tmpHome("kb");
  const kb = seedKb(home, "notes", [
    ["调试手册", "工业机器人调试先检查伺服驱动器参数再校准零点。"],
    ["维护记录", "工业机器人调试后记录转速与温度曲线。"],
    ["菜谱", "番茄炒蛋先炒蛋再下番茄。"],
  ]);
  seedKb(home, "other", [["随记", "工业机器人调试的零点校准要点汇总。"]]);
  expect(await kb.listBasesAsync()).toEqual(kb.listBases());
  const mapHits = (hits: [number, { title: string; text: string }][]) =>
    hits.map(([score, note]) => [score, note.title, note.text]);
  // deep 面：topK 10 + rerank false；quick 面：topK 3 默认 rerank。
  expect(mapHits(await kb.searchWithOptionsAsync("notes", "工业机器人调试", { topK: 10, rerank: false })))
    .toEqual(mapHits(kb.searchWithOptions("notes", "工业机器人调试", { topK: 10, rerank: false })));
  expect(mapHits(await kb.searchWithOptionsAsync("notes", "工业机器人调试", { topK: 3 })))
    .toEqual(mapHits(kb.search("notes", "工业机器人调试", 3)));
  // 纯 BM25 口径：vector:true 同同步版报错，不静默回落；非法参数报错。
  await expect(kb.searchWithOptionsAsync("notes", "工业机器人", { vector: true }))
    .rejects.toThrow("向量检索是异步的");
  await expect(kb.searchWithOptionsAsync("notes", "工业机器人", { topK: -1 }))
    .rejects.toThrow("topK");
  await expect(kb.searchWithOptionsAsync("nope", "工业机器人", { topK: 3 }))
    .rejects.toThrow("知识库不存在：nope");
  expect(await new KnowledgeBase(join(home, "不存在的目录")).listBasesAsync()).toEqual([]);
});

test("batch103: quick 召回命中与同步基线一致", async () => {
  const home = tmpHome("quick");
  seedMemory(home, [
    "用户喜欢用工业机器人调试做例子。",
    "用户的店叫 Hollow & Scale，卖宠物用品。",
    "今天天气晴。",
  ]);
  seedKb(home, "notes", [["调试手册", "工业机器人调试先检查伺服驱动器参数再校准零点。"]]);
  const baseline = syncQuickBaseline(home, "工业机器人调试");
  const recall = await recallBeforeReply(home, "工业机器人调试", { memoryPath: join(home, "MEMORY.md") });
  expect(recall.tier).toBe("quick");
  expect(recall.escalated).toBe(false);
  expect(recall.hits).toEqual(baseline);
});

test("batch103: deep 召回命中与同步基线一致（记忆放宽 + 会话）", async () => {
  const home = tmpHome("deep");
  const memoryPath = seedMemory(home, [
    "工业机器人调试先检查伺服驱动器参数。",
    "今天天气晴。",
  ]);
  seedKb(home, "notes", [["菜谱", "番茄炒蛋先炒蛋再下番茄。"]]);
  const store = new ConversationStore(home);
  try {
    store.record("sess-a", "user", "工业机器人调试遇到转速不稳的问题", null, 1780000000, { workingDir: tmpdir() });
  } finally {
    store.close();
  }
  // quick 只有 1 条记忆命中 → 升级 deep；deep 记忆面 limit 10 同步基线。
  const deepMemoryBaseline = searchMemoryEntries(memoryPath, "工业机器人调试", { limit: 10, home })
    .map(({ score, entry }): ActiveMemoryHit => ({
      source: "memory", ref: entry.id, text: clip(entry.text, 300), score,
    }));
  const recall = await recallBeforeReply(home, "工业机器人调试", {
    sessionId: "sess-a",
    memoryPath,
  });
  expect(recall.tier).toBe("deep");
  expect(recall.escalated).toBe(true);
  expect(recall.hits.filter((h) => h.source === "memory")).toEqual(deepMemoryBaseline);
  expect(recall.hits.some((h) => h.source === "session" && h.ref === "sess-a")).toBe(true);
  expect(recall.hits.some((h) => h.source === "knowledge")).toBe(false);
});

test("batch103: 记忆索引损坏 async fail-closed，召回吞记忆段不拦知识库", async () => {
  const home = tmpHome("corrupt");
  const memoryPath = seedMemory(home, [
    "用户喜欢用工业机器人调试做例子。",
    "工业机器人调试先检查伺服驱动器参数。",
  ]);
  seedKb(home, "notes", [
    ["调试手册", "工业机器人调试先检查伺服驱动器参数再校准零点。"],
    ["维护记录", "工业机器人调试后记录转速与温度曲线。"],
  ]);
  await searchMemoryEntriesAsync(memoryPath, "工业机器人调试", { home }); // 先建索引
  const corrupt = "{这不是合法的索引 JSON，填充填充填充填充";
  writeFileSync(memoryIndexPath(memoryPath), corrupt, "utf-8");
  let caught: unknown = null;
  try {
    await searchMemoryEntriesAsync(memoryPath, "工业机器人调试", { home });
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(MemoryDeleteError);
  expect((caught as MemoryDeleteError).reason).toBe("index_corrupt");
  expect((caught as Error).message).toContain("记忆索引已损坏");
  expect((caught as Error).message).toContain("为免误删已拒绝按索引操作");
  // 原文件保留不被覆盖，备份落盘。
  expect(readFileSync(memoryIndexPath(memoryPath), "utf-8")).toBe(corrupt);
  expect(readdirSync(home).some((f) => f.includes(".corrupt-"))).toBe(true);
  await expect(listMemoryEntriesAsync(memoryPath, home)).rejects.toThrow("记忆索引已损坏");
  // 召回：记忆段失败被吞，知识库命中照常（2 条 → quick）。
  const recall = await recallBeforeReply(home, "工业机器人调试", { memoryPath });
  expect(recall.tier).toBe("quick");
  expect(recall.hits.length).toBeGreaterThanOrEqual(2);
  expect(recall.hits.every((h) => h.source === "knowledge")).toBe(true);
});

test("batch103: 索引 owner 不符 async 同样 fail-closed", async () => {
  const home = tmpHome("owner");
  const memoryPath = seedMemory(home, ["工业机器人调试先检查伺服驱动器参数。"]);
  await listMemoryEntriesAsync(memoryPath, home);
  const index = JSON.parse(readFileSync(memoryIndexPath(memoryPath), "utf-8")) as Record<string, unknown>;
  index["owner"] = "bot:room1/bot1";
  writeFileSync(memoryIndexPath(memoryPath), JSON.stringify(index, null, 2) + "\n", "utf-8");
  await expect(searchMemoryEntriesAsync(memoryPath, "工业机器人调试", { home }))
    .rejects.toThrow("owner 不符：索引属于 bot:room1/bot1，当前记忆文件属于 global");
});

test("batch103: 知识库单库坏跳过，不拦别的库", async () => {
  const home = tmpHome("badkb");
  seedMemory(home, ["用户喜欢用工业机器人调试做例子。"]);
  const kb = seedKb(home, "aaa-bad", [["坏库手册", "工业机器人调试坏库内容。"]]);
  seedKb(home, "zzz-good", [["调试手册", "工业机器人调试先检查伺服驱动器参数再校准零点。"]]);
  // aaa-bad 笔记中间行损坏（末行合法，仍按损坏报错/计数归零）。
  const goodLine = JSON.stringify({
    id: "abc123", title: "坏库手册", source: "test", date: "2026-12-01",
    text: "工业机器人调试坏库内容。", created_at: "2026-12-01T00:00:00",
  });
  writeFileSync(
    join(home, "knowledge", "aaa-bad", "notes.jsonl"),
    `${goodLine}\n{中间行损坏\n${goodLine}\n`,
    "utf-8",
  );
  // meta 损坏的库 listBases 直接跳过。
  mkdirSync(join(home, "knowledge", "mmm-broken"), { recursive: true });
  writeFileSync(join(home, "knowledge", "mmm-broken", "kb.json"), "{bad", "utf-8");
  const bases = await kb.listBasesAsync();
  expect(bases).toEqual(kb.listBases());
  expect(bases.map((b) => b["name"])).toEqual(["aaa-bad", "zzz-good"]);
  expect(bases.find((b) => b["name"] === "aaa-bad")?.notes).toBe(0);
  await expect(kb.searchWithOptionsAsync("aaa-bad", "工业机器人调试", { topK: 3 }))
    .rejects.toThrow("知识库笔记已损坏：aaa-bad");
  const recall = await recallBeforeReply(home, "工业机器人调试", { memoryPath: join(home, "MEMORY.md") });
  expect(recall.tier).toBe("quick");
  expect(recall.hits.some((h) => h.source === "knowledge" && h.ref.startsWith("zzz-good:"))).toBe(true);
  expect(recall.hits.some((h) => h.ref.startsWith("aaa-bad:"))).toBe(false);
  expect(recall.hits.some((h) => h.source === "memory")).toBe(true);
});

test("batch103: 并发 searchMemoryEntriesAsync 同文件 id 稳定不撞", async () => {
  const home = tmpHome("conc");
  const memoryPath = seedMemory(home, [
    "工业机器人调试要点一：检查伺服驱动器。",
    "工业机器人调试要点二：校准零点。",
    "工业机器人调试要点三：记录转速曲线。",
    "工业机器人调试要点四：复核温度。",
    "工业机器人调试要点五：保存参数备份。",
    "工业机器人调试要点六：试运行观察。",
  ]);
  // 无索引起步并发：串行链保证只建一份索引、id 全员一致。
  const searches = await Promise.all(
    Array.from({ length: 8 }, () => searchMemoryEntriesAsync(memoryPath, "工业机器人调试", { limit: 10, home })),
  );
  const firstIds = searches[0]!.map((h) => h.entry.id);
  expect(firstIds.length).toBe(6);
  expect(new Set(firstIds).size).toBe(6);
  for (const hits of searches) expect(hits.map((h) => h.entry.id)).toEqual(firstIds);
  const lists = await Promise.all(
    Array.from({ length: 4 }, () => listMemoryEntriesAsync(memoryPath, home)),
  );
  for (const list of lists) expect(list.map((e) => e.id).sort()).toEqual([...firstIds].sort());
  const index = JSON.parse(readFileSync(memoryIndexPath(memoryPath), "utf-8")) as {
    entries: { id: string }[];
  };
  expect(index.entries.map((e) => e.id).sort()).toEqual([...firstIds].sort());
  // 外部追加新行后并发再搜：旧 id 不变，新 id 全员一致。
  appendFileSync(memoryPath, "工业机器人调试要点七：收尾归档。\n", "utf-8");
  const again = await Promise.all(
    Array.from({ length: 8 }, () => searchMemoryEntriesAsync(memoryPath, "工业机器人调试", { limit: 10, home })),
  );
  const againIds = again[0]!.map((h) => h.entry.id);
  expect(againIds.length).toBe(7);
  expect(new Set(againIds).size).toBe(7);
  for (const id of firstIds) expect(againIds).toContain(id);
  for (const hits of again) expect(hits.map((h) => h.entry.id)).toEqual(againIds);
  // 同步版随后读到同一套 id（签名缓存/索引共用）。
  expect(listMemoryEntries(memoryPath, home).map((e) => e.id).sort()).toEqual([...againIds].sort());
});

test("batch103: 源码守卫（async 面存在、activeMemory 全切、deprecated 登记）", () => {
  const memory = read("src/memory.ts");
  expect(memory).toContain("export function syncMemoryIndexAsync(");
  expect(memory).toContain("export async function listMemoryEntriesAsync(");
  expect(memory).toContain("export async function searchMemoryEntriesAsync(");
  expect(memory).toContain("memoryIndexSyncChains");
  expect(memory).toContain("@deprecated 第 103 批登记：async 路径改用 listMemoryEntriesAsync");
  expect(memory).toContain("@deprecated 第 103 批登记：async 路径改用 searchMemoryEntriesAsync");
  const knowledge = read("src/knowledge.ts");
  expect(knowledge).toContain("async listBasesAsync()");
  expect(knowledge).toContain("async searchWithOptionsAsync(");
  expect(knowledge).toContain("private async loadNotesAsync(");
  expect(knowledge).toContain("@deprecated 第 103 批登记：async 路径改用 listBasesAsync");
  expect(knowledge).toContain("@deprecated 第 103 批登记：async 路径改用 searchWithOptionsAsync");
  const active = read("src/activeMemory.ts");
  expect(active).toContain("await quickRecallAsync(home, query, memoryPath)");
  expect(active).toContain("await searchMemoryEntriesAsync(memoryPath, query, { limit: 5, home })");
  expect(active).toContain("await searchMemoryEntriesAsync(memoryPath, query, { limit: 10, home })");
  expect(active).toContain("await kb.listBasesAsync()");
  expect(active).toContain("await kb.searchWithOptionsAsync(name, query, { topK: 3 })");
  expect(active).toContain("await kb.searchWithOptionsAsync(name, query, { topK: 10, rerank: false })");
  expect(active).not.toContain("searchMemoryEntries(");
  expect(active).not.toContain("kb.listBases()");
  expect(active).not.toContain("kb.search(");
  expect(active).not.toContain("kb.searchWithOptions(");
  for (const src of [memory, knowledge, active]) {
    expect(src.toLowerCase()).not.toContain("angel");
  }
});
