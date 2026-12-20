// tests/node/test-batch107-canonical-keys-active-lock.test.ts — 第 107 批。
// 钉住：符号链接别名路径键合并（memory 在飞/串行链/缓存同键、
// activeMemory set 链同键）；activeMemory set 跨进程文件锁
// （sync/async 同一把锁、别名 home 锁目录同址、并发不丢更新）。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalPathKey } from "../../src/pathGuard.ts";
import { listMemoryEntriesAsync } from "../../src/memory.ts";
import {
  loadActiveMemoryConfigAsync, setActiveMemoryCrossSession,
  setActiveMemoryCrossSessionAsync, setActiveMemoryEnabled,
  setActiveMemoryEnabledAsync,
} from "../../src/activeMemory.ts";

const root = join(import.meta.dir, "..", "..");
const tmpHome = (tag: string) => mkdtempSync(join(tmpdir(), `nyra-b107-${tag}-`));

test("batch107: canonicalPathKey 别名同键", () => {
  const home = tmpHome("key");
  const real = join(home, "MEMORY.md");
  writeFileSync(real, "- 甲\n", "utf-8");
  const aliasDir = join(home, "alias");
  symlinkSync(home, aliasDir, "dir");
  expect(canonicalPathKey(join(aliasDir, "MEMORY.md"))).toBe(canonicalPathKey(real));
  expect(canonicalPathKey(join(aliasDir, "不存在.md"))).toBe(canonicalPathKey(join(home, "不存在.md")));
});

test("batch107: memory 别名路径并发 async id 稳定", async () => {
  const home = tmpHome("mem");
  const real = join(home, "MEMORY.md");
  writeFileSync(real, "- 甲条目\n- 乙条目\n", "utf-8");
  const aliasDir = join(home, "alias");
  symlinkSync(home, aliasDir, "dir");
  const [a, b] = await Promise.all([
    listMemoryEntriesAsync(real, "owner"),
    listMemoryEntriesAsync(join(aliasDir, "MEMORY.md"), "owner"),
  ]);
  expect(a.map((e) => e.id)).toEqual(b.map((e) => e.id));
});

test("batch107: activeMemory 别名 home 并发 set 不丢更新", async () => {
  const home = tmpHome("active");
  const alias = join(home, "..", `nyra-b107-alias-${Date.now()}`);
  symlinkSync(home, alias, "dir");
  await Promise.all([
    setActiveMemoryEnabledAsync(home, true),
    setActiveMemoryCrossSessionAsync(alias, true),
    setActiveMemoryEnabledAsync(alias, true, "s1"),
  ]);
  setActiveMemoryEnabled(alias, false, "s2");
  setActiveMemoryCrossSession(home, true);
  const cfg = await loadActiveMemoryConfigAsync(alias);
  expect(cfg.enabled).toBe(true);
  expect(cfg.crossSession).toBe(true);
  expect(cfg.sessions).toEqual({ s1: true, s2: false });
  // 锁释放后锁目录不残留。
  expect(existsSync(join(home, ".active-memory.lock"))).toBe(false);
});

test("batch107: 源码守卫（canonical 键、跨进程锁）", () => {
  const memory = readFileSync(join(root, "src/memory.ts"), "utf-8");
  expect(memory).toContain("canonicalPathKey(memoryPath)");
  expect(memory).not.toContain("resolve(memoryPath)");
  const active = readFileSync(join(root, "src/activeMemory.ts"), "utf-8");
  expect(active).toContain("canonicalPathKey(configPath(home))");
  expect(active).toContain('withFileLock(canonicalizePath(resolveNyraHome(home)), "active-memory"');
  expect(active).toContain('withFileLockAsync(canonicalizePath(resolveNyraHome(home)), "active-memory"');
  expect(readFileSync(join(root, "src/pathGuard.ts"), "utf-8")).toContain("export function canonicalPathKey");
});
