// tests/node/test-batch113-corrupt-prune-recursive.test.ts — 第 113 批。
// 钉住：pruneCorruptBackups 递归子目录（深度/条目有界、不跟随软链、
// 分组键含目录）+ pruneCorruptBackupsAsync 双生同口径，启动改
// fire-and-forget async。既有 batch54/112 只断言顶层行为，无旧口径
// 断言需改（顶层口径不变）。
import { test, expect } from "bun:test";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, symlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CORRUPT_PRUNE_MAX_DEPTH, CORRUPT_PRUNE_MAX_ENTRIES,
  pruneCorruptBackups, pruneCorruptBackupsAsync,
} from "../../src/resourceLimits.ts";

const root = join(import.meta.dir, "..", "..");
const tmpHome = (tag: string) => mkdtempSync(join(tmpdir(), `nyra-b113-${tag}-`));
const BASE = 1700000000000;

/** 在 dir 造 n 份 <src>.corrupt-<i>，mtime 随 i 递增（i 最大最新）。 */
function makeCorrupt(dir: string, src: string, n: number): void {
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < n; i++) {
    const p = join(dir, `${src}.corrupt-${1000 + i}`);
    writeFileSync(p, "x", "utf-8");
    utimesSync(p, new Date(BASE + i * 1000), new Date(BASE + i * 1000));
  }
}
function makeBak(dir: string, src: string, n: number): void {
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < n; i++) {
    const p = join(dir, `${src}.bak-${BASE + i}`);
    writeFileSync(p, "x", "utf-8");
    utimesSync(p, new Date(BASE + i * 1000), new Date(BASE + i * 1000));
  }
}
const count = (dir: string, re: RegExp) => readdirSync(dir).filter((n) => re.test(n)).length;

test("batch113: 子目录递归清扫，同名源不同目录分开计 keep", () => {
  const home = tmpHome("rec");
  makeCorrupt(home, "a.json", 5);
  makeCorrupt(join(home, "sub"), "a.json", 5); // 同名源、不同目录
  makeBak(join(home, "sub", "deep"), "b.json", 4);
  const removed = pruneCorruptBackups(home, 3);
  expect(removed).toBe(2 + 2 + 1);
  expect(count(home, /^a\.json\.corrupt-\d+$/)).toBe(3);
  expect(count(join(home, "sub"), /^a\.json\.corrupt-\d+$/)).toBe(3);
  expect(count(join(home, "sub", "deep"), /^b\.json\.bak-\d+$/)).toBe(3);
  // 每组留的都是最新几份。
  expect(existsSync(join(home, "sub", "a.json.corrupt-1004"))).toBe(true);
  expect(existsSync(join(home, "sub", "a.json.corrupt-1000"))).toBe(false);
});

test("batch113: 软链目录不进、软链文件不删，备份样目录不删", () => {
  if (process.platform === "win32") return; // 软链创建权限口径不同
  const home = tmpHome("link");
  const outside = tmpHome("outside");
  makeCorrupt(outside, "a.json", 5);
  symlinkSync(outside, join(home, "linkdir"));
  const target = join(outside, "target.txt");
  writeFileSync(target, "x", "utf-8");
  symlinkSync(target, join(home, "c.json.corrupt-9999"));
  makeCorrupt(home, "c.json", 5);
  mkdirSync(join(home, "z.json.corrupt-1"), { recursive: true });
  const removed = pruneCorruptBackups(home, 3);
  expect(removed).toBe(2); // 只删 home 内 c.json 真备份的旧 2 份
  expect(count(outside, /^a\.json\.corrupt-\d+$/)).toBe(5); // 软链目录没进
  expect(lstatSync(join(home, "c.json.corrupt-9999")).isSymbolicLink()).toBe(true);
  expect(existsSync(target)).toBe(true);
  expect(lstatSync(join(home, "z.json.corrupt-1")).isDirectory()).toBe(true);
});

test("batch113: 深度上限——3 层子目录扫、4 层不扫，常量登记", () => {
  expect(CORRUPT_PRUNE_MAX_DEPTH).toBe(3);
  expect(CORRUPT_PRUNE_MAX_ENTRIES).toBe(20_000);
  const home = tmpHome("depth");
  const d3 = join(home, "d1", "d2", "d3");
  const d4 = join(d3, "d4");
  makeCorrupt(d3, "x.json", 5);
  makeCorrupt(d4, "y.json", 5);
  const removed = pruneCorruptBackups(home, 3);
  expect(removed).toBe(2);
  expect(count(d3, /^x\.json\.corrupt-\d+$/)).toBe(3);
  expect(count(d4, /^y\.json\.corrupt-\d+$/)).toBe(5);
  // maxDepth=0 回到只扫顶层（注入参口径）。
  const home2 = tmpHome("depth0");
  makeCorrupt(join(home2, "sub"), "a.json", 5);
  expect(pruneCorruptBackups(home2, 3, { maxDepth: 0 })).toBe(0);
  expect(count(join(home2, "sub"), /^a\.json\.corrupt-\d+$/)).toBe(5);
});

test("batch113: 条目上限超限停扫不报错，未扫完目录整组不清理", () => {
  // home 只有 sub 一个条目：maxEntries=4 时 sub 扫到一半截断。
  const home = tmpHome("cap");
  makeCorrupt(join(home, "sub"), "a.json", 5);
  expect(pruneCorruptBackups(home, 3, { maxEntries: 4 })).toBe(0);
  expect(count(join(home, "sub"), /^a\.json\.corrupt-\d+$/)).toBe(5);
  // 条目够扫完（1 + 5）则照常清理。
  expect(pruneCorruptBackups(home, 3, { maxEntries: 6 })).toBe(2);
  expect(count(join(home, "sub"), /^a\.json\.corrupt-\d+$/)).toBe(3);
});

test("batch113: async 双生同口径（递归/非数字 .bak/条目上限/缺 home）", async () => {
  const home = tmpHome("async");
  makeCorrupt(join(home, "sub"), "a.json", 5);
  makeBak(join(home, "sub"), "a.json", 4); // 与 .corrupt 分组分开计
  writeFileSync(join(home, "sub", "a.json.bak-备注"), "x", "utf-8");
  writeFileSync(join(home, "sub", "a.json.bak-12a"), "x", "utf-8");
  const removed = await pruneCorruptBackupsAsync(home, 3);
  expect(removed).toBe(2 + 1);
  expect(count(join(home, "sub"), /^a\.json\.corrupt-\d+$/)).toBe(3);
  expect(count(join(home, "sub"), /^a\.json\.bak-\d+$/)).toBe(3);
  expect(existsSync(join(home, "sub", "a.json.bak-备注"))).toBe(true);
  expect(existsSync(join(home, "sub", "a.json.bak-12a"))).toBe(true);

  const capped = tmpHome("async-cap");
  makeCorrupt(join(capped, "sub"), "a.json", 5);
  expect(await pruneCorruptBackupsAsync(capped, 3, { maxEntries: 4 })).toBe(0);
  expect(count(join(capped, "sub"), /^a\.json\.corrupt-\d+$/)).toBe(5);

  // 失败静默：home 不存在回 0、不抛（sync/async 同）。
  expect(await pruneCorruptBackupsAsync(join(home, "不存在"), 3)).toBe(0);
  expect(pruneCorruptBackups(join(home, "不存在"), 3)).toBe(0);
});

test("batch113: 启动改 fire-and-forget async，同步版保留", () => {
  const gw = readFileSync(join(root, "src", "gateway.ts"), "utf-8");
  expect(gw).toContain("void pruneCorruptBackupsAsync(this.home).catch(() => {});");
  expect(gw).not.toContain("pruneCorruptBackups(");
  const bot = readFileSync(join(root, "src", "bot", "index.ts"), "utf-8");
  expect(bot).toContain("void pruneCorruptBackupsAsync(this.home).catch(() => {});");
  expect(bot).not.toContain("pruneCorruptBackups(");
  const rl = readFileSync(join(root, "src", "resourceLimits.ts"), "utf-8");
  expect(rl).toContain("export function pruneCorruptBackups(");
  expect(rl).toContain("export async function pruneCorruptBackupsAsync(");
});
