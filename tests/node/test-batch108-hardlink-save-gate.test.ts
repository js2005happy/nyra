// tests/node/test-batch108-hardlink-save-gate.test.ts — 第 108 批。
// 钉住：硬链接别名 inode 键合并（nlink>1 同键、单链路径键稳定、
// 原子写打破硬链接后分键）；saveActiveMemoryConfig 直写入门
// （sync/async 与 set 同锁、并发不丢更新、set 内不自死锁）；
// 损坏备份 rename 前指纹复检（好版不被误抢）。
import { test, expect } from "bun:test";
import {
  existsSync, linkSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalPathKey } from "../../src/pathGuard.ts";
import {
  loadActiveMemoryConfig, loadActiveMemoryConfigAsync,
  saveActiveMemoryConfig, saveActiveMemoryConfigAsync,
  setActiveMemoryEnabled, setActiveMemoryEnabledAsync,
} from "../../src/activeMemory.ts";

const root = join(import.meta.dir, "..", "..");
const tmpHome = (tag: string) => mkdtempSync(join(tmpdir(), `nyra-b108-${tag}-`));

test("batch108: 硬链接别名同键、单链路径键", () => {
  const home = tmpHome("hard");
  const real = join(home, "MEMORY.md");
  const alias = join(home, "ALIAS.md");
  writeFileSync(real, "- 甲\n", "utf-8");
  const singleKey = canonicalPathKey(real);
  expect(singleKey).not.toContain("ino:");
  try { linkSync(real, alias); } catch { return; } // 平台不支持硬链接则跳过
  expect(canonicalPathKey(alias)).toBe(canonicalPathKey(real));
  expect(canonicalPathKey(real)).toContain("ino:");
  // 原子写打破硬链接：real 换新 inode 变单链，键回路径键、与 alias 分开。
  writeFileSync(join(home, "tmp.md"), "- 乙\n", "utf-8");
  renameSync(join(home, "tmp.md"), real);
  expect(canonicalPathKey(real)).toBe(singleKey);
  expect(canonicalPathKey(real)).not.toBe(canonicalPathKey(alias));
});

test("batch108: save 直写与 set 并发不丢更新", async () => {
  const home = tmpHome("save");
  saveActiveMemoryConfig(home, { enabled: true, crossSession: false, sessions: {} });
  expect(loadActiveMemoryConfig(home).enabled).toBe(true);
  await Promise.all([
    saveActiveMemoryConfigAsync(home, { enabled: true, crossSession: true, sessions: { a: true } }),
    setActiveMemoryEnabledAsync(home, true, "b"),
  ]);
  // 两序皆可：save 后 set 则 a+b 都在；set 后 save 则整表为 save 版。
  // 不变量：文件可解析、enabled/crossSession 为真、无锁残留。
  const cfg = await loadActiveMemoryConfigAsync(home);
  expect(cfg.enabled).toBe(true);
  expect(cfg.crossSession).toBe(true);
  expect(existsSync(join(home, ".active-memory.lock"))).toBe(false);
  // set 同步版内部走锁内直写核，不自死锁。
  setActiveMemoryEnabled(home, false, "c");
  expect(loadActiveMemoryConfig(home).sessions["c"]).toBe(false);
});

test("batch108: 损坏配置备份后回默认、好版不误抢", async () => {
  const home = tmpHome("corrupt");
  writeFileSync(join(home, "active-memory.json"), "{坏", "utf-8");
  expect(loadActiveMemoryConfig(home).enabled).toBe(false);
  expect(readdirSync(home).some((f) => f.includes(".bak-"))).toBe(true);
  // 好版正常读、不产生新备份。
  saveActiveMemoryConfig(home, { enabled: true, crossSession: false, sessions: {} });
  const before = readdirSync(home).filter((f) => f.includes(".bak-")).length;
  expect((await loadActiveMemoryConfigAsync(home)).enabled).toBe(true);
  expect(readdirSync(home).filter((f) => f.includes(".bak-")).length).toBe(before);
});

test("batch108: 源码守卫（inode 键、直写入门、指纹复检）", () => {
  const guard = readFileSync(join(root, "src/pathGuard.ts"), "utf-8");
  expect(guard).toContain("st.nlink > 1n");
  expect(guard).toContain("ino:${st.dev}:${st.ino}");
  const active = readFileSync(join(root, "src/activeMemory.ts"), "utf-8");
  expect(active).toContain("saveActiveMemoryConfigLocked(home, cfg)");
  expect(active).toContain("saveActiveMemoryConfigLockedAsync(home, cfg)");
  // 109：指纹复检抽 corruptBackup helper，钉 helper 实现+调用方走它。
  expect(active).toContain("renameCorruptIfUnchangedSync");
  expect(readFileSync(join(root, "src/corruptBackup.ts"), "utf-8")).toContain("st.mtimeNs");
  // 公开 save 不得再裸写（锁内直写核除外）。
  expect(active).not.toContain("export function saveActiveMemoryConfig(home: string, cfg: ActiveMemoryConfig): void {\n  atomicWrite0600");
});
