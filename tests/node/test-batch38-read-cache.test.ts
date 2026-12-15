// tests/node/test-batch38-read-cache.test.ts — 同步读热路径缓存守卫（第 38 批）。
// 计数/事件断言，不断墙钟（第 33 批纪律）。
import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCached, readCacheStatsForTests, clearReadCacheForTests } from "../../src/readCache.ts";
import { loadSkills } from "../../src/skills.ts";
import { appendMemory, buildMemorySection, listMemoryEntries, memoryIndexPath } from "../../src/memory.ts";
import { scoreBm25 } from "../../src/knowledge.ts";
import { isDenyReadPath, resetDenyReadCache } from "../../src/tools.ts";

function tmpHome(): string {
  return mkdtempSync(join(tmpdir(), "nyra-batch38-"));
}

test("readCached：签名不变不重读，文件改后下一次即失效", () => {
  clearReadCacheForTests();
  const home = tmpHome();
  const path = join(home, "data.txt");
  writeFileSync(path, "v1", "utf-8");
  let loads = 0;
  const load = () => { loads += 1; return loads; };
  expect(readCached(path, load)).toBe(1);
  expect(readCached(path, load)).toBe(1);
  expect(readCacheStatsForTests().hits).toBe(1);
  writeFileSync(path, "v2-longer", "utf-8");
  expect(readCached(path, load)).toBe(2);
});

test("loadSkills：解析走缓存，技能文件改后下一次构造见新内容", () => {
  clearReadCacheForTests();
  const home = tmpHome();
  const dir = join(home, "skills");
  mkdirSync(dir);
  const file = join(dir, "a.md");
  writeFileSync(file, "---\nname: alpha\ndescription: 第一版\n---\n步骤一\n", "utf-8");
  expect(loadSkills([dir])[0]?.description).toBe("第一版");
  const missesAfterFirst = readCacheStatsForTests().misses;
  expect(loadSkills([dir])[0]?.description).toBe("第一版");
  expect(readCacheStatsForTests().misses).toBe(missesAfterFirst);
  writeFileSync(file, "---\nname: alpha\ndescription: 第二版更长一些\n---\n步骤二\n", "utf-8");
  expect(loadSkills([dir])[0]?.description).toBe("第二版更长一些");
});

test("记忆索引：内容不变不重写索引文件，追加后新条目可见且 id 稳定", () => {
  const home = tmpHome();
  const mem = join(home, "MEMORY.md");
  writeFileSync(mem, "- [2026-12-01 10:00] 部署用蓝绿切换\n- [2026-12-01 10:01] 测试跑全量\n", "utf-8");
  const first = listMemoryEntries(mem, home);
  expect(first.length).toBe(2);
  const indexBefore = statSync(memoryIndexPath(mem));
  const second = listMemoryEntries(mem, home);
  const indexAfter = statSync(memoryIndexPath(mem));
  expect(indexAfter.ino).toBe(indexBefore.ino);
  expect(indexAfter.mtimeMs).toBe(indexBefore.mtimeMs);
  expect(second.map((e) => e.id)).toEqual(first.map((e) => e.id));
  appendMemory("新事实：缓存按签名失效", mem, home, new Date("2026-12-15T10:00:00"), "sess-1");
  const third = listMemoryEntries(mem, home);
  expect(third.length).toBe(3);
  expect(third[2]?.source_session).toBe("sess-1");
  expect(buildMemorySection(mem, home, "蓝绿切换部署")).toContain("蓝绿切换");
});

test("scoreBm25：只数查询词后结果与全词频口径一致", () => {
  const docs = [
    ["部署", "蓝绿", "切换", "部署"],
    ["测试", "全量", "部署"],
    ["无关", "内容", "填充"],
    ["蓝绿", "蓝绿", "蓝绿"],
  ];
  const scored = scoreBm25(["部署", "蓝绿"], docs, 3);
  expect(scored.map(([, i]) => i)).toEqual([0, 3, 1]);
  expect(scored.every(([s]) => s > 0)).toBe(true);
  expect(scoreBm25(["不存在"], docs, 3)).toEqual([]);
  expect(scoreBm25([], docs, 3)).toEqual([]);
});

test("禁读清单：改 config 后不 reset 也立即生效", () => {
  const home = tmpHome();
  resetDenyReadCache();
  writeFileSync(join(home, "config.json"), JSON.stringify({ deny_read_globs: [] }), "utf-8");
  const ctx = { home, workdir: home } as never;
  expect(isDenyReadPath(ctx, join(home, ".env"))).toBeNull();
  appendFileSync(join(home, "config.json"), " ", "utf-8");
  writeFileSync(join(home, "config.json"), JSON.stringify({ deny_read_globs: [".env"] }), "utf-8");
  expect(isDenyReadPath(ctx, join(home, ".env"))).not.toBeNull();
});
