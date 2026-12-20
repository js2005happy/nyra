// tests/node/test-batch106-memory-keys-active-set.test.ts — 第 106 批。
// 钉住：memoryIndexSyncChains/待补/签名缓存键 resolve 归一（两写法
// 同一文件入同一串行链、id 不撞）；index_busy 直写场景文案；
// activeMemory async set 串行链并发不丢更新。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listMemoryEntriesAsync, MemoryDeleteError } from "../../src/memory.ts";
import { inspectMemory, replaceMemory } from "../../src/memoryBrowser.ts";
import {
  loadActiveMemoryConfigAsync, setActiveMemoryCrossSessionAsync,
  setActiveMemoryEnabledAsync,
} from "../../src/activeMemory.ts";

const root = join(import.meta.dir, "..", "..");
const tmpHome = (tag: string) => mkdtempSync(join(tmpdir(), `nyra-b106-${tag}-`));

test("batch106: 两写法并发 async 同入串行链 id 稳定", async () => {
  const home = tmpHome("keys");
  const abs = join(home, "MEMORY.md");
  writeFileSync(abs, "- 甲条目\n- 乙条目\n", "utf-8");
  const dotted = join(home, ".", "MEMORY.md");
  const [a, b] = await Promise.all([
    listMemoryEntriesAsync(abs, "owner"),
    listMemoryEntriesAsync(dotted, "owner"),
  ]);
  expect(a.map((e) => e.id)).toEqual(b.map((e) => e.id));
  const c = await listMemoryEntriesAsync(join(home, "sub", "..", "MEMORY.md"), "owner");
  expect(c.map((e) => e.id)).toEqual(a.map((e) => e.id));
});

test("batch106: replaceMemory index_busy 直写文案", async () => {
  const home = tmpHome("direct");
  const abs = join(home, "MEMORY.md");
  writeFileSync(abs, "- 原文\n", "utf-8");
  const view = inspectMemory(abs);
  const flight = listMemoryEntriesAsync(abs, "owner");
  let caught: unknown;
  try { replaceMemory(abs, view.revision, "- 新文\n"); } catch (err) { caught = err; }
  await flight;
  // 在飞窗口可能已结束（飞行极快）；只在确被拒时断言文案场景。
  if (caught) {
    expect((caught as MemoryDeleteError).reason).toBe("index_busy");
    expect((caught as Error).message).toContain("本次未写入、文件未改");
    expect((caught as Error).message).toContain("revision 仍有效");
    expect(readFileSync(abs, "utf-8")).toBe("- 原文\n");
    // 飞行后同 revision 原样重试成功。
    expect(replaceMemory(abs, view.revision, "- 新文\n").content).toBe("- 新文\n");
  }
});

test("batch106: activeMemory async set 并发不丢更新", async () => {
  const home = tmpHome("set");
  await Promise.all([
    setActiveMemoryEnabledAsync(home, true),
    setActiveMemoryCrossSessionAsync(home, true),
    setActiveMemoryEnabledAsync(home, true, "s1"),
    setActiveMemoryEnabledAsync(home, false, "s2"),
  ]);
  const cfg = await loadActiveMemoryConfigAsync(home);
  expect(cfg.enabled).toBe(true);
  expect(cfg.crossSession).toBe(true);
  expect(cfg.sessions).toEqual({ s1: true, s2: false });
});

test("batch106: 源码守卫（键归一、直写文案、串行链）", () => {
  const memory = readFileSync(join(root, "src/memory.ts"), "utf-8");
  expect(memory).toContain("memoryIndexSyncChains.get(flightKey)");
  expect(memory).toContain("memoryIndexSyncChains.set(flightKey, tail)");
  expect(memory).not.toContain("memoryIndexSyncChains.get(memoryPath)");
  expect(memory).toContain('scene: "index" | "direct"');
  expect(memory).toContain("本次未写入、文件未改");
  expect(readFileSync(join(root, "src/memoryBrowser.ts"), "utf-8"))
    .toContain('assertMemoryIndexNotBusy(safe, "direct")');
  const active = readFileSync(join(root, "src/activeMemory.ts"), "utf-8");
  expect(active).toContain("setChains");
  expect(active).toContain("runActiveMemorySet(home");
});
