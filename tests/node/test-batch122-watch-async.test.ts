// tests/node/test-batch122-watch-async.test.ts — 第 122 批。
// 钉住：watch 账本/审计/快照/CRUD async 双生，checkWatch/
// checkWatches/runDueWatches/runPendingAction/handleWatch async
// 路径全切双生；判定/校验/文案/0600/软链拒绝/损坏备份指纹与
// 同步版逐字一致；CRUD 与扫描合并写回进同一把 watches 跨进程锁，
// 并发不丢更新、扫描期间新增不丢已删不复活；同步版保留不删。
import { test, expect } from "bun:test";
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addWatch, addWatchAsync, appendWatchAudit, appendWatchAuditAsync,
  checkWatches, getWatch, getWatchAsync, handleWatch, listWatches,
  listWatchesAsync, loadSnapshot, loadSnapshotAsync, loadWatchStore,
  loadWatchStoreAsync, removeWatch, removeWatchAsync, saveSnapshot,
  saveSnapshotAsync, saveWatchStore, saveWatchStoreAsync, setWatchEnabled,
  setWatchEnabledAsync, shortHash, watchAuditPath, watchesPath,
  type WatchContent,
} from "../../src/watch.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (tag: string) => mkdtempSync(join(tmpdir(), `nyra-b122-${tag}-`));
const INPUT = { id: "w1", label: "页面一", kind: "url", target: "https://example.com/a" };
const content = (text: string): WatchContent =>
  ({ ok: true, text, hash: shortHash(text), missing: false, reason: null });

test("batch122: CRUD 双生与同步版等价（校验/文案逐字）", async () => {
  const syncHome = tmpHome("sync");
  const asyncHome = tmpHome("async");
  try {
    const a = addWatch(syncHome, INPUT);
    const b = await addWatchAsync(asyncHome, INPUT);
    expect({ ...b, createdAt: a.createdAt }).toEqual(a);
    expect(await listWatchesAsync(asyncHome)).toHaveLength(1);
    expect(listWatches(syncHome)).toHaveLength(1);
    expect((await getWatchAsync(asyncHome, "w1"))?.id).toBe("w1");
    expect(await getWatchAsync(asyncHome, "nope")).toBeNull();
    expect(getWatch(syncHome, "nope")).toBeNull();
    // 重名 / 没有这个监测：文案逐字
    let syncMsg = "";
    try { addWatch(syncHome, INPUT); } catch (e) { syncMsg = (e as Error).message; }
    await expect(addWatchAsync(asyncHome, INPUT)).rejects.toThrow(syncMsg);
    expect(syncMsg).toBe("已有同名监测：w1");
    syncMsg = "";
    try { setWatchEnabled(syncHome, "nope", true); } catch (e) { syncMsg = (e as Error).message; }
    await expect(setWatchEnabledAsync(asyncHome, "nope", true)).rejects.toThrow(syncMsg);
    expect(syncMsg).toBe("没有这个监测：nope");
    // 开关 + 删除（含快照）
    expect((await setWatchEnabledAsync(asyncHome, "w1", false)).enabled).toBe(false);
    expect(setWatchEnabled(syncHome, "w1", false).enabled).toBe(false);
    await saveSnapshotAsync(asyncHome, "w1", "snap");
    expect(await removeWatchAsync(asyncHome, "w1")).toBe(true);
    expect(await removeWatchAsync(asyncHome, "w1")).toBe(false);
    expect(await loadSnapshotAsync(asyncHome, "w1")).toBeNull();
    saveSnapshot(syncHome, "w1", "snap");
    expect(removeWatch(syncHome, "w1")).toBe(true);
    expect(removeWatch(syncHome, "w1")).toBe(false);
    expect(loadSnapshot(syncHome, "w1")).toBeNull();
    // 账本 0600
    await addWatchAsync(asyncHome, { ...INPUT, id: "w2" });
    if (process.platform !== "win32") expect(statSync(watchesPath(asyncHome)).mode & 0o777).toBe(0o600); // Windows 无 POSIX 权限位（mode 恒 0o666）
  } finally {
    rmSync(syncHome, { recursive: true, force: true });
    rmSync(asyncHome, { recursive: true, force: true });
  }
});

test("batch122: load/save 双生（损坏备份/格式无效/软链/旧行回填）", async () => {
  const home = tmpHome("load");
  try {
    // 缺文件回空账
    expect(await loadWatchStoreAsync(home)).toEqual({ version: 1, watches: [] });
    // 旧行回填
    writeFileSync(watchesPath(home), JSON.stringify({
      version: 1,
      watches: [{ id: "old", label: "旧", kind: "file", target: "x.txt", createdAt: "t", lastCheckAt: null, lastHash: null, lastStatus: null }],
    }));
    const loaded = await loadWatchStoreAsync(home);
    expect(loaded.watches[0]?.intervalSeconds).toBe(3600);
    expect(loaded.watches[0]?.enabled).toBe(true);
    expect(loaded.watches[0]?.condition).toEqual({ kind: "any", arg: "" });
    expect(loaded.watches[0]?.pendingAction).toBeNull();
    // 损坏：文案逐字 + 备份落盘
    writeFileSync(watchesPath(home), "{oops");
    let syncMsg = "";
    try { loadWatchStore(home); } catch (e) { syncMsg = (e as Error).message; }
    await expect(loadWatchStoreAsync(home)).rejects.toThrow(syncMsg);
    expect(syncMsg).toBe("监测账本损坏，已备份，请检查后恢复");
    expect(readdirSync(home).some((n) => n.includes(".corrupt-"))).toBe(true);
    // 格式无效：文案逐字
    writeFileSync(watchesPath(home), JSON.stringify({ version: 2, watches: [] }));
    syncMsg = "";
    try { loadWatchStore(home); } catch (e) { syncMsg = (e as Error).message; }
    await expect(loadWatchStoreAsync(home)).rejects.toThrow(syncMsg);
    expect(syncMsg).toBe("监测账本格式无效，已备份");
    // 软链账本：load/save 文案逐字
    rmSync(watchesPath(home));
    writeFileSync(join(home, "real.json"), JSON.stringify({ version: 1, watches: [] }));
    symlinkSync(join(home, "real.json"), watchesPath(home));
    await expect(loadWatchStoreAsync(home)).rejects.toThrow("监测账本不能是符号链接");
    await expect(saveWatchStoreAsync(home, { version: 1, watches: [] }))
      .rejects.toThrow("监测账本不能是符号链接");
    expect(() => saveWatchStore(home, { version: 1, watches: [] }))
      .toThrow("监测账本不能是符号链接");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("batch122: 审计/快照双生（0600/截断/null 删除/软链回 null）", async () => {
  const home = tmpHome("audit");
  try {
    appendWatchAudit(home, "watch_changed", { watch_id: "w1" });
    await appendWatchAuditAsync(home, "watch_changed", { watch_id: "w1" });
    const lines = readFileSync(watchAuditPath(home), "utf-8").trim().split("\n")
      .map((l) => JSON.parse(l) as { event: string; watch_id: string });
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatchObject({ event: "watch_changed", watch_id: "w1" });
    if (process.platform !== "win32") expect(statSync(watchAuditPath(home)).mode & 0o777).toBe(0o600); // Windows 无 POSIX 权限位（mode 恒 0o666）
    await saveSnapshotAsync(home, "w1", "x".repeat(70000));
    expect((await loadSnapshotAsync(home, "w1"))?.length).toBe(65536);
    await saveSnapshotAsync(home, "w1", null);
    expect(await loadSnapshotAsync(home, "w1")).toBeNull();
    expect(existsSync(join(home, "watch-snapshots", "w1.txt"))).toBe(false);
    writeFileSync(join(home, "real.txt"), "real");
    symlinkSync(join(home, "real.txt"), join(home, "watch-snapshots", "w1.txt"));
    expect(await loadSnapshotAsync(home, "w1")).toBeNull();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("batch122: 并发 addWatchAsync 不丢更新、同名只成一个", async () => {
  const home = tmpHome("conc");
  try {
    await Promise.all(Array.from({ length: 8 }, (_, i) =>
      addWatchAsync(home, { ...INPUT, id: `w${i}` })));
    expect((await listWatchesAsync(home)).map((w) => w.id).sort())
      .toEqual(["w0", "w1", "w2", "w3", "w4", "w5", "w6", "w7"]);
    const results = await Promise.allSettled([
      addWatchAsync(home, { ...INPUT, id: "dup" }),
      addWatchAsync(home, { ...INPUT, id: "dup" }),
      setWatchEnabledAsync(home, "w0", false),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    const rejected = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    expect(rejected).toHaveLength(1);
    expect((rejected[0]?.reason as Error).message).toBe("已有同名监测：dup");
    expect((await getWatchAsync(home, "w0"))?.enabled).toBe(false);
    expect(await listWatchesAsync(home)).toHaveLength(9);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("batch122: 扫描合并写回——期间新增不丢、已删不复活", async () => {
  const home = tmpHome("merge");
  try {
    await addWatchAsync(home, INPUT);
    await addWatchAsync(home, { ...INPUT, id: "w2", target: "https://example.com/b" });
    // 基线
    await checkWatches(home, { providers: { fetchText: async () => content("v1") } });
    // 第二轮：w1 检查时并发新增 w3、删除 w2；w1 内容变化
    const report = await checkWatches(home, {
      providers: {
        now: new Date(Date.now() + 7200_000),
        fetchText: async (url) => {
          if (url.endsWith("/a")) {
            await addWatchAsync(home, { ...INPUT, id: "w3", target: "https://example.com/c" });
            await removeWatchAsync(home, "w2");
            return content("v2");
          }
          return content("v1");
        },
      },
    });
    expect(report.changed).toEqual(["w1"]);
    const ids = (await listWatchesAsync(home)).map((w) => w.id).sort();
    expect(ids).toEqual(["w1", "w3"]); // w3 不丢、w2 不复活
    expect((await getWatchAsync(home, "w1"))?.lastStatus).toBe("changed");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("batch122: handleWatch 走 async 面（add/list/remove 退出码不变）", async () => {
  const home = tmpHome("cli");
  const orig = process.stdout.write.bind(process.stdout);
  let out = "";
  process.stdout.write = ((chunk: string) => { out += chunk; return true; }) as typeof process.stdout.write;
  try {
    expect(await handleWatch(
      ["add", "--id", "w1", "--label", "页面一", "--url", "https://example.com/a"], home)).toBe(0);
    expect(out).toContain("监测已加：w1");
    out = "";
    expect(await handleWatch(["list"], home)).toBe(0);
    expect(out).toContain("w1");
    expect(await handleWatch(["remove", "w1", "--yes"], home)).toBe(0);
    expect(await listWatchesAsync(home)).toHaveLength(0);
  } finally {
    process.stdout.write = orig;
    rmSync(home, { recursive: true, force: true });
  }
});

test("batch122: async 调用方源码钉（同步面只剩定义与锁内互调）", () => {
  const src = readSrc("src/watch.ts");
  for (const name of [
    "loadWatchStoreAsync", "saveWatchStoreAsync", "appendWatchAuditAsync",
    "addWatchAsync", "removeWatchAsync", "listWatchesAsync", "getWatchAsync",
    "setWatchEnabledAsync", "loadSnapshotAsync", "saveSnapshotAsync",
  ]) {
    expect(src).toContain(`export async function ${name}`);
  }
  // async 上下文全切双生
  for (const call of [
    "await appendWatchAuditAsync(", "await saveSnapshotAsync(",
    "await loadSnapshotAsync(", "await loadWatchStoreAsync(",
    "await addWatchAsync(", "await listWatchesAsync(",
    "await getWatchAsync(", "await removeWatchAsync(",
    "await setWatchEnabledAsync(", "await loadConfigAsync(",
    "await mirrorEventAsync(", "await defaultReadFileAsync(",
    "await assertNotSymlinkAsync(", "await saveCheckedWatchesAsync(",
  ]) {
    expect(src).toContain(call);
  }
  expect(src).not.toMatch(/\bloadConfig\(/);
  expect(src).not.toMatch(/\bmirrorEvent\(/);
  expect(src).not.toMatch(/\bdefaultReadFile\(/);
  // 同步版保留 + @deprecated 登记（10 面）
  for (const name of [
    "loadWatchStore", "saveWatchStore", "appendWatchAudit", "addWatch",
    "removeWatch", "listWatches", "getWatch", "setWatchEnabled",
    "loadSnapshot", "saveSnapshot",
  ]) {
    expect(src).toContain(`export function ${name}(`);
  }
  expect(src.match(/@deprecated 第 122 批登记/g)).toHaveLength(10);
  // 同一把 watches 锁 sync/async
  expect(src).toContain('withFileLock(home, "watches"');
  expect(src).toContain('withFileLockAsync(home, "watches"');
});
