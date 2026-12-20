// tests/node/test-batch103-plugins-async.test.ts — 第 103 批面 1 守卫。
//
// plugins 同步-only 面补 Async 双生：listPluginTombstonesAsync、
// setPluginStatusAsync、setPluginPinnedAsync、loadRegistryAsync、
// searchRegistryAsync。共用解码/判定核（墓碑映射、registry 条目
// 清洗、search 过滤、状态/固定校验文案逐字一致），async 走
// loadLockAsync/saveLockAsync/verifyRecordAsync/
// recordIntegrityRejectAsync/readFileAsync；setStatus/Pinned async
// 进与 install/uninstall 同一条 installChain 串行链保
// loadLock→改→saveLock 互斥。同步版登记 @deprecated 第 103 批保留
// 兼容；cli handlePlugin 切 async，不再 import 同步版。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  installPluginAsync, listPluginTombstones, listPluginTombstonesAsync,
  loadLockAsync, loadRegistry, loadRegistryAsync, pluginsDir,
  searchRegistry, searchRegistryAsync, setPluginPinned, setPluginPinnedAsync,
  setPluginStatus, setPluginStatusAsync, telemetryPath, uninstallPluginAsync,
} from "../../src/plugins.ts";

const root = join(import.meta.dir, "..", "..");
const tmp = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (dir: string) => rmSync(dir, { recursive: true, force: true });

function skillFile(name: string): string {
  return `---\nname: ${name}\ndescription: 测试技能 ${name}\nwhen: 测试时\nkeywords: 测试\n---\n指令：${name}。\n`;
}

function makePluginDir(name: string, skill: string): string {
  const dir = tmp("nyra-b103-src-");
  mkdirSync(join(dir, "skills"), { recursive: true });
  writeFileSync(join(dir, "skills", `${skill}.md`), skillFile(skill), "utf-8");
  writeFileSync(join(dir, "plugin.json"), JSON.stringify({
    name, version: "1.0.0", description: "演示插件",
    author: "test", license: "MIT", skills: [skill],
  }, null, 2) + "\n", "utf-8");
  return dir;
}

/** 截取某导出函数到下一个顶格 `}` 的函数体（源码守卫用）。 */
function fnBody(src: string, marker: string): string {
  const start = src.indexOf(marker);
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = src.slice(start);
  return rest.slice(0, rest.indexOf("\n}\n"));
}

test("batch103: Async 双生齐备、同步版登记 deprecated、串行链与 async 叶子接线", () => {
  const src = readFileSync(join(root, "src/plugins.ts"), "utf-8");
  for (const name of [
    "listPluginTombstonesAsync", "setPluginStatusAsync", "setPluginPinnedAsync",
    "loadRegistryAsync", "searchRegistryAsync",
  ]) {
    // setStatus/Pinned 返回串行链 Promise（同 uninstallPluginAsync 口径），
    // 其余是 async function；两种导出形态都算双生齐备。
    expect(src).toMatch(new RegExp(`export (async )?function ${name}\\(`));
  }
  for (const name of [
    "listPluginTombstonesAsync", "setPluginStatusAsync", "setPluginPinnedAsync",
    "loadRegistryAsync", "searchRegistryAsync",
  ]) {
    expect(src).toContain(`@deprecated 第 103 批登记：async 路径改用 ${name}`);
  }
  // 墓碑 async 只走 loadLockAsync + 共用映射核。
  const tombs = fnBody(src, "export async function listPluginTombstonesAsync(");
  expect(tombs).toContain("tombstoneList(await loadLockAsync(home))");
  // setStatus async 进 installChain 串行链，复检/审计/锁全走 async 叶子。
  const status = fnBody(src, "export function setPluginStatusAsync(");
  expect(status).toContain("return serializeInstall(async () => {");
  expect(status).toContain("await loadLockAsync(home)");
  expect(status).toContain("await verifyRecordAsync(home, rec)");
  expect(status).toContain("await recordIntegrityRejectAsync(home, rec.name, v)");
  expect(status).toContain("await saveLockAsync(home, lock)");
  expect(status).not.toMatch(/\bloadLock\(/);
  expect(status).not.toMatch(/\bsaveLock\(/);
  expect(status).not.toMatch(/\bverifyRecord\(/);
  expect(status).not.toMatch(/\brecordIntegrityReject\(/);
  // setPinned async 同进串行链、只走 async 锁叶子。
  const pinned = fnBody(src, "export function setPluginPinnedAsync(");
  expect(pinned).toContain("return serializeInstall(async () => {");
  expect(pinned).toContain("await loadLockAsync(home)");
  expect(pinned).toContain("await saveLockAsync(home, lock)");
  expect(pinned).not.toMatch(/\bloadLock\(/);
  expect(pinned).not.toMatch(/\bsaveLock\(/);
  // registry async 走 readFileAsync + 共用清洗/过滤核，不碰同步读。
  const registry = fnBody(src, "export async function loadRegistryAsync(");
  expect(registry).toContain("await readFileAsync(path, \"utf-8\")");
  expect(registry).toContain("collectRegistryEntries(");
  expect(registry).not.toMatch(/\breadFileSync\(/);
  const search = fnBody(src, "export async function searchRegistryAsync(");
  expect(search).toContain("filterRegistry(await loadRegistryAsync(home), query)");
});

test("batch103: cli handlePlugin 切 async、不再 import/调用同步版", () => {
  const cli = readFileSync(join(root, "src/cli.ts"), "utf-8");
  const start = cli.indexOf("async function handlePlugin(");
  expect(start).toBeGreaterThanOrEqual(0);
  const seg = cli.slice(start, cli.indexOf("\n}\n", start));
  expect(seg).toContain("await listPluginsAsync(home)");
  expect(seg).toContain("await listPluginTombstonesAsync(home)");
  expect(seg).toContain("await searchRegistryAsync(home, arg)");
  expect(seg).toContain("(await listPluginsAsync(home)).filter(");
  expect(seg).toContain("await setPluginStatusAsync(home, arg,");
  expect(seg).toContain("await setPluginPinnedAsync(home, arg,");
  // 同步版名字在整个 cli 里都不再出现（裸名，Async 后缀不算）。
  for (const name of ["listPlugins", "listPluginTombstones", "setPluginStatus", "setPluginPinned", "searchRegistry", "loadRegistry"]) {
    expect(cli).not.toMatch(new RegExp(`\\b${name}\\b`));
  }
});

test("batch103: 墓碑 async 与同步一致（空锁/卸载后）", async () => {
  const home = tmp("nyra-b103-tomb-home-");
  const src = makePluginDir("demo-plugin", "demo-skill");
  try {
    expect(await listPluginTombstonesAsync(home)).toEqual([]);
    expect(await listPluginTombstonesAsync(home)).toEqual(listPluginTombstones(home));
    await installPluginAsync(home, src);
    expect(await listPluginTombstonesAsync(home)).toEqual([]);
    await uninstallPluginAsync(home, "demo-plugin");
    const asyncTombs = await listPluginTombstonesAsync(home);
    expect(asyncTombs).toEqual(listPluginTombstones(home));
    expect(asyncTombs).toHaveLength(1);
    expect(asyncTombs[0]?.name).toBe("demo-plugin");
    expect(asyncTombs[0]?.files_removed).toContain("plugin.json");
    expect(asyncTombs[0]?.files_removed).toContain("skills/demo-skill.md");
  } finally {
    cleanup(home);
    cleanup(src);
  }
});

test("batch103: disable/enable/pin/unpin async 落盘", async () => {
  const home = tmp("nyra-b103-status-home-");
  const src = makePluginDir("demo-plugin", "demo-skill");
  try {
    await installPluginAsync(home, src);
    const disabled = await setPluginStatusAsync(home, "demo-plugin", "disabled");
    expect(disabled.status).toBe("disabled");
    expect((await loadLockAsync(home)).plugins["demo-plugin"]?.status).toBe("disabled");
    const enabled = await setPluginStatusAsync(home, "demo-plugin", "active");
    expect(enabled.status).toBe("active");
    expect((await loadLockAsync(home)).plugins["demo-plugin"]?.status).toBe("active");
    const pinned = await setPluginPinnedAsync(home, "demo-plugin", true);
    expect(pinned.pinned).toBe(true);
    expect((await loadLockAsync(home)).plugins["demo-plugin"]?.pinned).toBe(true);
    const unpinned = await setPluginPinnedAsync(home, "demo-plugin", false);
    expect(unpinned.pinned).toBe(false);
    expect((await loadLockAsync(home)).plugins["demo-plugin"]?.pinned).toBe(false);
  } finally {
    cleanup(home);
    cleanup(src);
  }
});

test("batch103: enable 篡改拒绝文案与同步逐字一致、状态不落盘、审计入遥测", async () => {
  const homes: string[] = [];
  const srcs: string[] = [];
  try {
    const messages: string[] = [];
    for (const mode of ["async", "sync"] as const) {
      const home = tmp(`nyra-b103-tamper-${mode}-`);
      const src = makePluginDir("demo-plugin", "demo-skill");
      homes.push(home);
      srcs.push(src);
      await installPluginAsync(home, src);
      // 篡改后停用永远放行（关掉坏东西不该被拦），启用才复检拒绝。
      writeFileSync(
        join(pluginsDir(home), "demo-plugin", "skills", "demo-skill.md"),
        skillFile("demo-skill") + "篡改。\n", "utf-8",
      );
      if (mode === "async") await setPluginStatusAsync(home, "demo-plugin", "disabled");
      else setPluginStatus(home, "demo-plugin", "disabled");
      let message = "";
      try {
        if (mode === "async") await setPluginStatusAsync(home, "demo-plugin", "active");
        else setPluginStatus(home, "demo-plugin", "active");
      } catch (e) { message = (e as Error).message; }
      messages.push(message);
      // 拒绝后状态仍是 disabled（没落盘成 active）。
      expect((await loadLockAsync(home)).plugins["demo-plugin"]?.status).toBe("disabled");
      // 完整性拒绝写遥测审计。
      expect(existsSync(telemetryPath(home))).toBe(true);
      expect(readFileSync(telemetryPath(home), "utf-8")).toContain("integrity_reject");
    }
    expect(messages[0]).toBe(
      "插件 demo-plugin 内容完整性复检不过，拒绝启用（skills/demo-skill.md:modified）；请重新安装或先卸载",
    );
    expect(messages[0]).toBe(messages[1]);
  } finally {
    for (const d of [...homes, ...srcs]) cleanup(d);
  }
});

test("batch103: 未安装/墓碑/坏名报错 async 与同步同文案", async () => {
  const home = tmp("nyra-b103-err-home-");
  const src = makePluginDir("demo-plugin", "demo-skill");
  try {
    await expect(setPluginStatusAsync(home, "nope-plugin", "active"))
      .rejects.toThrow("未安装插件：nope-plugin");
    await expect(setPluginPinnedAsync(home, "nope-plugin", true))
      .rejects.toThrow("未安装插件：nope-plugin");
    expect(() => setPluginStatus(home, "nope-plugin", "active"))
      .toThrow("未安装插件：nope-plugin");
    expect(() => setPluginPinned(home, "nope-plugin", true))
      .toThrow("未安装插件：nope-plugin");
    // 坏名先于查锁报错，文案同 checkPluginName。
    await expect(setPluginStatusAsync(home, "../evil", "active"))
      .rejects.toThrow("插件名无效：../evil（只允许小写字母、数字、- 和 _，以字母或数字开头）");
    await expect(setPluginPinnedAsync(home, "../evil", true))
      .rejects.toThrow("插件名无效：../evil（只允许小写字母、数字、- 和 _，以字母或数字开头）");
    // 墓碑：改状态明示先重装；改固定与同步版同口径报未安装。
    await installPluginAsync(home, src);
    await uninstallPluginAsync(home, "demo-plugin");
    const tomb = (await listPluginTombstonesAsync(home))[0]!;
    await expect(setPluginStatusAsync(home, "demo-plugin", "active"))
      .rejects.toThrow(`插件 demo-plugin 已卸载（墓碑 ${tomb.uninstalled_at}）：先重装再改状态`);
    expect(() => setPluginStatus(home, "demo-plugin", "active"))
      .toThrow(`插件 demo-plugin 已卸载（墓碑 ${tomb.uninstalled_at}）：先重装再改状态`);
    await expect(setPluginPinnedAsync(home, "demo-plugin", true))
      .rejects.toThrow("未安装插件：demo-plugin");
    expect(() => setPluginPinned(home, "demo-plugin", true))
      .toThrow("未安装插件：demo-plugin");
  } finally {
    cleanup(home);
    cleanup(src);
  }
});

test("batch103: registry 双候选去重、畸形 sha/commit 丢字段、search 过滤", async () => {
  const cwdDir = tmp("nyra-b103-reg-cwd-");
  const home = tmp("nyra-b103-reg-home-");
  const prevCwd = process.cwd();
  const goodSha = "A".repeat(64);
  const goodCommit = "B".repeat(40);
  try {
    mkdirSync(join(cwdDir, "plugins"), { recursive: true });
    mkdirSync(pluginsDir(home), { recursive: true });
    // cwd 候选优先：dup-entry 以这里为准；畸形 sha/commit 丢字段；
    // 形状对的大写 sha/commit 归一化小写保留。
    writeFileSync(join(cwdDir, "plugins", "registry.json"), JSON.stringify({
      plugins: [
        { name: "dup-entry", version: "1.0.0", description: "来自 cwd 的猫", source: "https://example.invalid/dup.git", sha256: goodSha, commit: goodCommit },
        { name: "bad-fields", version: "0.1.0", description: "畸形声明", source: "https://example.invalid/bad.git", sha256: "不是哈希", commit: "abc" },
        { name: "half-bad", version: "0.1.0", description: "一半畸形", source: "https://example.invalid/half.git", sha256: "xyz", commit: goodCommit },
        null,
        { version: "0.0.1", source: "https://example.invalid/noname.git" },
        { name: 123, version: "0.0.1", source: "https://example.invalid/numname.git" },
      ],
    }), "utf-8");
    // home 候选兜底：同名 dup-entry 不覆盖 cwd 版，只补新条目。
    writeFileSync(join(pluginsDir(home), "registry.json"), JSON.stringify({
      plugins: [
        { name: "dup-entry", version: "9.9.9", description: "来自 home 的狗", source: "https://example.invalid/dup2.git" },
        { name: "home-only", version: "2.0.0", description: "犬类技能包", source: "https://example.invalid/home.git" },
      ],
    }), "utf-8");
    process.chdir(cwdDir);
    const asyncEntries = await loadRegistryAsync(home);
    expect(asyncEntries).toEqual(loadRegistry(home));
    expect(asyncEntries.map((e) => e.name)).toEqual(["bad-fields", "dup-entry", "half-bad", "home-only"]);
    const dup = asyncEntries.find((e) => e.name === "dup-entry")!;
    expect(dup.version).toBe("1.0.0");
    expect(dup.sha256).toBe(goodSha.toLowerCase());
    expect(dup.commit).toBe(goodCommit.toLowerCase());
    const bad = asyncEntries.find((e) => e.name === "bad-fields")!;
    expect("sha256" in bad).toBe(false);
    expect("commit" in bad).toBe(false);
    const half = asyncEntries.find((e) => e.name === "half-bad")!;
    expect("sha256" in half).toBe(false);
    expect(half.commit).toBe(goodCommit.toLowerCase());
    // search 过滤：空/空白全回、名字大小写不敏感、描述包含、无匹配空。
    expect((await searchRegistryAsync(home)).map((e) => e.name))
      .toEqual(["bad-fields", "dup-entry", "half-bad", "home-only"]);
    expect((await searchRegistryAsync(home, "  ")).map((e) => e.name))
      .toEqual(searchRegistry(home, "  ").map((e) => e.name));
    expect((await searchRegistryAsync(home, "DUP")).map((e) => e.name)).toEqual(["dup-entry"]);
    expect((await searchRegistryAsync(home, "犬类")).map((e) => e.name)).toEqual(["home-only"]);
    expect(await searchRegistryAsync(home, "不存在的词")).toEqual([]);
    // cwd 候选损坏只跳过该候选，home 候选照常读。
    writeFileSync(join(cwdDir, "plugins", "registry.json"), "坏了{{{", "utf-8");
    expect((await loadRegistryAsync(home)).map((e) => e.name)).toEqual(["dup-entry", "home-only"]);
    expect(await loadRegistryAsync(home)).toEqual(loadRegistry(home));
    // 双候选都缺失回空（正常情况）。
    rmSync(join(cwdDir, "plugins", "registry.json"));
    rmSync(join(pluginsDir(home), "registry.json"));
    expect(await loadRegistryAsync(home)).toEqual([]);
    expect(await searchRegistryAsync(home, "dup")).toEqual([]);
  } finally {
    process.chdir(prevCwd);
    cleanup(cwdDir);
    cleanup(home);
  }
});

test("batch103: 并发 setStatus/setPinned 串行不丢更新", async () => {
  const home = tmp("nyra-b103-conc-home-");
  const srcA = makePluginDir("alpha-plugin", "alpha-skill");
  const srcB = makePluginDir("beta-plugin", "beta-skill");
  try {
    await installPluginAsync(home, srcA);
    await installPluginAsync(home, srcB);
    // 同一锁定文件上并发改两个插件的状态与固定：串行链保
    // loadLock→改→saveLock 互斥，四处更新一处不丢。
    await Promise.all([
      setPluginStatusAsync(home, "alpha-plugin", "disabled"),
      setPluginPinnedAsync(home, "beta-plugin", true),
      setPluginStatusAsync(home, "beta-plugin", "disabled"),
      setPluginPinnedAsync(home, "alpha-plugin", true),
    ]);
    const lock = await loadLockAsync(home);
    expect(lock.plugins["alpha-plugin"]?.status).toBe("disabled");
    expect(lock.plugins["alpha-plugin"]?.pinned).toBe(true);
    expect(lock.plugins["beta-plugin"]?.status).toBe("disabled");
    expect(lock.plugins["beta-plugin"]?.pinned).toBe(true);
    // 并发里一个失败（未安装）不毒化串行链，其余照常落盘。
    const settled = await Promise.allSettled([
      setPluginStatusAsync(home, "alpha-plugin", "active"),
      setPluginStatusAsync(home, "nope-plugin", "active"),
      setPluginPinnedAsync(home, "beta-plugin", false),
    ]);
    expect(settled.map((s) => s.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
    const after = await loadLockAsync(home);
    expect(after.plugins["alpha-plugin"]?.status).toBe("active");
    expect(after.plugins["beta-plugin"]?.pinned).toBe(false);
  } finally {
    cleanup(home);
    cleanup(srcA);
    cleanup(srcB);
  }
});
