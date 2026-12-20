// tests/node/test-batch100-plugins-lock-async.test.ts — 第 100 批子面 A 守卫。
//
// auditPluginsAsync 内 refreshLifecycle 同步段 async 化：saveLock 补
// Async 双生（loadLockAsync 第 98 批已有）、lastUsedAt 走
// readLedgerAllLinesAsync、refreshLifecycleAsync 落地，auditPluginsAsync
// 切 async 路径。文案/损坏口径/锁语义与同步版逐字一致；同步版
// saveLock/refreshLifecycle 登记 @deprecated 保留兼容不删。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  auditPluginsAsync, installPluginAsync, loadLock, loadLockAsync, lockPath,
  pluginsDir, refreshLifecycle, refreshLifecycleAsync, saveLock, saveLockAsync,
  telemetryPath, type PluginLock, type PluginRecord,
} from "../../src/plugins.ts";

const root = join(import.meta.dir, "..", "..");
const tmp = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (dir: string) => rmSync(dir, { recursive: true, force: true });
const DAY = 24 * 3600 * 1000;

function record(name: string, installedAtMs: number, extra: Partial<PluginRecord> = {}): PluginRecord {
  return {
    name, version: "1.0.0", source: "test",
    installed_at: new Date(installedAtMs).toISOString(),
    status: "active", pinned: false, files: {}, ...extra,
  };
}

test("batch100: Async 双生齐备、同步版登记 deprecated、audit 已切 async", () => {
  const src = readFileSync(join(root, "src/plugins.ts"), "utf-8");
  expect(src).toContain("export async function loadLockAsync(");
  expect(src).toContain("export async function saveLockAsync(");
  expect(src).toContain("export async function refreshLifecycleAsync(");
  expect(src).toContain("@deprecated 第 100 批登记：async 路径改用 saveLockAsync");
  expect(src).toContain("@deprecated 第 100 批登记：async 路径改用 refreshLifecycleAsync");
  // auditPluginsAsync 函数体内只走 async 刷新，不再调同步 refreshLifecycle(。
  const auditAsync = src.slice(src.indexOf("export async function auditPluginsAsync("));
  const body = auditAsync.slice(0, auditAsync.indexOf("\n}\n"));
  expect(body).toContain("await refreshLifecycleAsync(home)");
  expect(body).not.toMatch(/\brefreshLifecycle\(/);
  expect(body).not.toMatch(/\bsaveLock\(/);
  expect(body).not.toMatch(/\bloadLock\(/);
});

test("batch100: saveLockAsync 新建落盘与同步版逐字一致、无 tmp 残留", async () => {
  const home = tmp("nyra-b100-save-home-");
  const syncHome = tmp("nyra-b100-save-sync-");
  try {
    const lock: PluginLock = {
      version: 1,
      plugins: { "demo-plugin": record("demo-plugin", Date.parse("2026-01-01T00:00:00.000Z")) },
      tombstones: { gone: { uninstalled_at: "2026-01-02T00:00:00.000Z", files_removed: ["plugin.json"] } },
    };
    // plugins 目录尚不存在也照建（与同步版 mkdir recursive 同口径）。
    await saveLockAsync(home, lock);
    saveLock(syncHome, lock);
    const raw = readFileSync(lockPath(home), "utf-8");
    expect(raw).toBe(JSON.stringify(lock, null, 2) + "\n");
    expect(raw).toBe(readFileSync(lockPath(syncHome), "utf-8"));
    expect(await loadLockAsync(home)).toEqual(loadLock(syncHome));
    expect(readdirSync(pluginsDir(home)).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    // 覆盖已有合法锁照常保存。
    const next: PluginLock = { version: 1, plugins: {} };
    await saveLockAsync(home, next);
    expect(await loadLockAsync(home)).toEqual(next);
  } finally {
    cleanup(home);
    cleanup(syncHome);
  }
});

test("batch100: saveLockAsync 损坏守卫与同步版同文案（垃圾/形状不对/目录占位）", async () => {
  for (const bad of ["不是 JSON{{{", JSON.stringify({ version: 2, plugins: {} }), "[]"]) {
    const home = tmp("nyra-b100-corrupt-home-");
    try {
      mkdirSync(pluginsDir(home), { recursive: true });
      writeFileSync(lockPath(home), bad, "utf-8");
      let syncMsg = "";
      try { saveLock(home, { version: 1, plugins: {} }); } catch (e) { syncMsg = (e as Error).message; }
      expect(syncMsg).toContain("拒绝覆盖保存");
      await expect(saveLockAsync(home, { version: 1, plugins: {} })).rejects.toThrow(syncMsg);
      // 原文件保留、备份为损坏原文（固定名 .corrupt 覆盖复制）。
      expect(readFileSync(lockPath(home), "utf-8")).toBe(bad);
      expect(readFileSync(`${lockPath(home)}.corrupt`, "utf-8")).toBe(bad);
    } finally {
      cleanup(home);
    }
  }
  // installed.json 是目录：存在却读不出来，与同步版一样按损坏拒绝覆盖。
  const home = tmp("nyra-b100-dir-home-");
  try {
    mkdirSync(lockPath(home), { recursive: true });
    expect(() => saveLock(home, { version: 1, plugins: {} })).toThrow("拒绝覆盖保存");
    await expect(saveLockAsync(home, { version: 1, plugins: {} })).rejects.toThrow("拒绝覆盖保存");
  } finally {
    cleanup(home);
  }
});

test("batch100: saveLockAsync 同进程并发保存不互踩 tmp、终态合法无残留", async () => {
  const home = tmp("nyra-b100-conc-home-");
  try {
    const locks = Array.from({ length: 8 }, (_, i): PluginLock => ({
      version: 1,
      plugins: { [`p${i}`]: record(`p${i}`, Date.parse("2026-01-01T00:00:00.000Z")) },
    }));
    await Promise.all(locks.map((l) => saveLockAsync(home, l)));
    const final = await loadLockAsync(home);
    // 终态是其中一份完整锁（loadLock 清洗会补 commit/pin，故比插件名）。
    expect(Object.keys(final.plugins)).toHaveLength(1);
    expect(locks.map((l) => Object.keys(l.plugins)[0])).toContain(Object.keys(final.plugins)[0]);
    expect(readdirSync(pluginsDir(home)).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  } finally {
    cleanup(home);
  }
});

/** 两 home 种同一份锁 + 遥测，sync/async 各跑一遍比结果与落盘字节。 */
function seedLifecycleHome(nowMs: number): string {
  const home = tmp("nyra-b100-life-home-");
  const lock: PluginLock = {
    version: 1,
    plugins: {
      "old-active": record("old-active", nowMs - 200 * DAY),
      "old-pinned": record("old-pinned", nowMs - 200 * DAY, { pinned: true }),
      "old-disabled": record("old-disabled", nowMs - 200 * DAY, { status: "disabled" }),
      "old-archived": record("old-archived", nowMs - 200 * DAY, { status: "archived" }),
      "old-but-used": record("old-but-used", nowMs - 200 * DAY),
      "recent": record("recent", nowMs - DAY),
      "bad-installed": record("bad-installed", nowMs - 200 * DAY, { installed_at: "不是时间" }),
    },
  };
  saveLock(home, lock);
  // 遥测：坏行、他人行、旧使用行、近期使用行混排（取最大 ts 的口径）。
  const lines = [
    "坏行{{{",
    JSON.stringify({ ts: new Date(nowMs - DAY).toISOString(), plugin: "别人", skill: "s", action: "use" }),
    JSON.stringify({ ts: new Date(nowMs - 300 * DAY).toISOString(), plugin: "old-but-used", skill: "s", action: "use" }),
    JSON.stringify({ ts: new Date(nowMs - DAY).toISOString(), plugin: "old-but-used", skill: "s", action: "use" }),
    JSON.stringify({ ts: 12345, plugin: "old-active", skill: "s", action: "use" }),
  ];
  writeFileSync(telemetryPath(home), lines.join("\n") + "\n", "utf-8");
  return home;
}

test("batch100: refreshLifecycleAsync 与同步版等价（降级矩阵/顺序/落盘字节）", async () => {
  const nowMs = Date.parse("2026-06-01T00:00:00.000Z");
  const syncHome = seedLifecycleHome(nowMs);
  const asyncHome = seedLifecycleHome(nowMs);
  try {
    const syncChanged = refreshLifecycle(syncHome, nowMs);
    const asyncChanged = await refreshLifecycleAsync(asyncHome, nowMs);
    // pinned 不豁免；disabled/archived 不动；近期用过不降；坏 installed_at 回落 now 不降。
    expect(asyncChanged).toEqual(["old-active", "old-pinned"]);
    expect(asyncChanged).toEqual(syncChanged);
    expect(readFileSync(lockPath(asyncHome), "utf-8"))
      .toBe(readFileSync(lockPath(syncHome), "utf-8"));
    const lock = await loadLockAsync(asyncHome);
    expect(lock.plugins["old-active"]?.status).toBe("stale");
    expect(lock.plugins["old-disabled"]?.status).toBe("disabled");
    expect(lock.plugins["old-but-used"]?.status).toBe("active");
    // 再跑一遍无新增降级（已 stale 不重复报）。
    expect(await refreshLifecycleAsync(asyncHome, nowMs)).toEqual([]);
  } finally {
    cleanup(syncHome);
    cleanup(asyncHome);
  }
});

test("batch100: refreshLifecycleAsync 无降级不落盘、空锁回空、损坏锁同文案抛错", async () => {
  const home = tmp("nyra-b100-noop-home-");
  try {
    // 空 home（无锁定文件）：回空不建文件，与同步版同口径。
    expect(await refreshLifecycleAsync(home)).toEqual([]);
    expect(existsSync(lockPath(home))).toBe(false);
    // 无降级不重写：紧凑格式原样保留（证明没走 saveLockAsync）。
    mkdirSync(pluginsDir(home), { recursive: true });
    const compact = JSON.stringify({
      version: 1,
      plugins: { recent: record("recent", Date.now()) },
    });
    writeFileSync(lockPath(home), compact, "utf-8");
    expect(await refreshLifecycleAsync(home)).toEqual([]);
    expect(readFileSync(lockPath(home), "utf-8")).toBe(compact);
    // 损坏锁：loadLockAsync 损坏口径（备份 + PluginError），audit 同样先抛。
    writeFileSync(lockPath(home), "坏了{{{", "utf-8");
    await expect(refreshLifecycleAsync(home)).rejects.toThrow("插件锁定文件 installed.json 已损坏");
    await expect(auditPluginsAsync(home)).rejects.toThrow("插件锁定文件 installed.json 已损坏");
    expect(readFileSync(lockPath(home), "utf-8")).toBe("坏了{{{");
    expect(readFileSync(`${lockPath(home)}.corrupt`, "utf-8")).toBe("坏了{{{");
  } finally {
    cleanup(home);
  }
});

test("batch100: auditPluginsAsync 先 async 降级 stale 再复检（真插件）", async () => {
  const home = tmp("nyra-b100-audit-home-");
  const src = tmp("nyra-b100-audit-src-");
  try {
    mkdirSync(join(src, "skills"), { recursive: true });
    writeFileSync(
      join(src, "skills", "demo-skill.md"),
      "---\nname: demo-skill\ndescription: 测试技能\nwhen: 测试时\nkeywords: 测试\n---\n指令。\n",
      "utf-8",
    );
    writeFileSync(join(src, "plugin.json"), JSON.stringify({
      name: "demo-plugin", version: "1.0.0", description: "演示插件",
      author: "test", license: "MIT", skills: ["demo-skill"],
    }, null, 2) + "\n", "utf-8");
    await installPluginAsync(home, src);
    const lock = await loadLockAsync(home);
    lock.plugins["demo-plugin"]!.installed_at = new Date(Date.now() - 200 * DAY).toISOString();
    await saveLockAsync(home, lock);
    const audit = await auditPluginsAsync(home);
    expect(audit.staleNow).toEqual(["demo-plugin"]);
    expect(audit.verified).toHaveLength(1);
    expect(audit.verified[0]?.ok).toBe(true);
    expect((await loadLockAsync(home)).plugins["demo-plugin"]?.status).toBe("stale");
  } finally {
    cleanup(home);
    cleanup(src);
  }
});
