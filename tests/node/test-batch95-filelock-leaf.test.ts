// tests/node/test-batch95-filelock-leaf.test.ts — 第 95 批子任务 A 守卫。
//
// - fileLock 改走 leafLock（第 94 批零 src 依赖叶子锁）：内部实现
//   委托、重复实现删除，公开 API/锁名/标签/超时/stale/错误文案/
//   同步+async 双生语义逐字不变，超时仍抛 FileLockError（leafLock
//   的 LeafLockError 在 fileLock 边界转换）；resolveHome 兜底留在
//   fileLock 层且改直 import 零依赖 version.ts，断 config→vault
//   import 串与 vault→fileLock 环，调用方导入路径不变。同步版保留。
// - takeoverLedger 自身损坏备份 rename 加指纹复检（仿第 94 批
//   handoverContract 契约）：fd 读绑定指纹（dev/ino/mtime/ctime/
//   size）+ 内容 sha256，rename 前复检、rename 后验证、误抢新账本
//   硬链接无覆盖恢复、三方竞态 stranded 保留明示；fail-closed
//   口径不放松（损坏先备份再抛文案逐字不变、结构不对不备份、
//   已被更新抛错重试不扣新账本）。全部用临时 home，不联网。
import { test, expect } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FileLockError, acquireFileLock, acquireFileLockAsync, isPidAlive,
  withFileLock, withFileLockAsync,
} from "../../src/fileLock.ts";
import {
  LeafLockError, acquireLeafLock, acquireLeafLockAsync,
  isPidAlive as leafIsPidAlive,
} from "../../src/leafLock.ts";
import {
  backupCorruptTakeoverLedgerAsyncForTests,
  backupCorruptTakeoverLedgerSyncForTests,
  loadTakeoverLedger, loadTakeoverLedgerAsync, takeoverLedgerPath,
  type TakeoverLedgerSnapshotForTests,
} from "../../src/takeoverLedger.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (home: string) => rmSync(home, { recursive: true, force: true });
const sha256 = (s: string) => createHash("sha256").update(s, "utf-8").digest("hex");

function snapOf(path: string, hashOf?: string): TakeoverLedgerSnapshotForTests {
  const st = statSync(path);
  return {
    dev: st.dev, ino: st.ino, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs,
    size: st.size, hash: sha256(hashOf ?? readFileSync(path, "utf-8")),
  };
}

function plantLock(home: string, name: string, owner: object): string {
  const dir = join(home, `.${name}.lock`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "owner.json"), JSON.stringify(owner), "utf-8");
  return dir;
}

// ---- fileLock 委托 leafLock ----

test("batch95: fileLock 与 leafLock 同一把锁互斥，超时文案逐字、错误类转换", async () => {
  const home = tmpHome("nyra-b95-fl-mutex-");
  try {
    // leafLock 持有 → fileLock 同步拿不到，抛 FileLockError（非 LeafLockError）。
    const releaseLeaf = acquireLeafLock(home, "demo", { label: "演示账本" });
    let syncErr: unknown;
    try {
      acquireFileLock(home, "demo", { timeoutMs: 60, label: "演示账本" });
    } catch (err) {
      syncErr = err;
    }
    expect(syncErr).toBeInstanceOf(FileLockError);
    expect(syncErr).not.toBeInstanceOf(LeafLockError);
    expect((syncErr as Error).message).toBe(
      "演示账本正被另一进程占用（.demo.lock），0.06 秒内没拿到锁；稍后重试，不要手动删锁目录（stale 锁会自动回收）。",
    );
    // async 面同口径。
    await expect(acquireFileLockAsync(home, "demo", { timeoutMs: 60, label: "演示账本" }))
      .rejects.toThrow(FileLockError);
    await expect(acquireFileLockAsync(home, "demo", { timeoutMs: 60, label: "演示账本" }))
      .rejects.toThrow("演示账本正被另一进程占用（.demo.lock），0.06 秒内没拿到锁");
    releaseLeaf();
    // fileLock 持有 → leafLock 拿不到（同一把 .demo.lock、owner 同形状）。
    const releaseFile = acquireFileLock(home, "demo", { label: "演示账本" });
    const owner = JSON.parse(
      readFileSync(join(home, ".demo.lock", "owner.json"), "utf-8"),
    ) as { pid: number; createdAt: number; token: string };
    expect(owner.pid).toBe(process.pid);
    expect(typeof owner.createdAt).toBe("number");
    expect(owner.token.length).toBeGreaterThan(0);
    expect(() => acquireLeafLock(home, "demo", { timeoutMs: 60, label: "演示账本" }))
      .toThrow(LeafLockError);
    await expect(acquireLeafLockAsync(home, "demo", { timeoutMs: 60, label: "演示账本" }))
      .rejects.toThrow("演示账本正被另一进程占用（.demo.lock），0.06 秒内没拿到锁");
    releaseFile();
    releaseFile(); // 幂等
    expect(existsSync(join(home, ".demo.lock"))).toBe(false);
    // label 不给时用锁名（口径不变）。
    const release2 = acquireFileLock(home, "demo");
    expect(() => acquireFileLock(home, "demo", { timeoutMs: 60 }))
      .toThrow("demo正被另一进程占用（.demo.lock），0.06 秒内没拿到锁");
    release2();
  } finally {
    cleanup(home);
  }
});

test("batch95: withFileLock/withFileLockAsync 返回值、抛错释放、同步版保留", async () => {
  const home = tmpHome("nyra-b95-fl-with-");
  try {
    expect(withFileLock(home, "demo", () => "sync-ok")).toBe("sync-ok");
    expect(() => withFileLock(home, "demo", () => { throw new Error("boom"); }))
      .toThrow("boom");
    expect(existsSync(join(home, ".demo.lock"))).toBe(false);
    expect(await withFileLockAsync(home, "demo", async () => 42)).toBe(42);
    await expect(withFileLockAsync(home, "demo", async () => { throw new Error("boom"); }))
      .rejects.toThrow("boom");
    expect(existsSync(join(home, ".demo.lock"))).toBe(false);
    // home 不存在时自动建（同迁移前 mkdir recursive）。
    const deep = join(home, "sub", "deep");
    expect(withFileLock(deep, "demo", () => existsSync(join(deep, ".demo.lock")))).toBe(true);
  } finally {
    cleanup(home);
  }
});

test("batch95: stale 回收与释放只删自己的锁（委托后口径不变）", async () => {
  const home = tmpHome("nyra-b95-fl-stale-");
  try {
    // 死 pid stale 锁同步回收。
    plantLock(home, "demo", { pid: 999999, createdAt: Date.now(), token: "old" });
    expect(withFileLock(home, "demo", () => "sync-ok")).toBe("sync-ok");
    // 活 pid 但 createdAt 超 staleMs，async 回收。
    plantLock(home, "demo", { pid: process.pid, createdAt: Date.now() - 120_000, token: "old" });
    await expect(withFileLockAsync(home, "demo", async () => "async-ok"))
      .resolves.toBe("async-ok");
    expect(existsSync(join(home, ".demo.lock"))).toBe(false);
    // 释放误抢别人的锁放回去。
    const release = acquireFileLock(home, "demo");
    rmSync(join(home, ".demo.lock"), { recursive: true, force: true });
    plantLock(home, "demo", { pid: process.pid, createdAt: Date.now(), token: "planted" });
    release();
    const owner = JSON.parse(
      readFileSync(join(home, ".demo.lock", "owner.json"), "utf-8"),
    ) as { token: string };
    expect(owner.token).toBe("planted");
  } finally {
    cleanup(home);
  }
});

test("batch95: resolveHome 兜底留在 fileLock 层（空 home 走 NYRA_HOME，显式 home 优先）", () => {
  const envHome = tmpHome("nyra-b95-fl-env-");
  const explicit = tmpHome("nyra-b95-fl-explicit-");
  const prev = process.env["NYRA_HOME"];
  try {
    process.env["NYRA_HOME"] = envHome;
    const release = acquireFileLock("", "demo");
    expect(existsSync(join(envHome, ".demo.lock"))).toBe(true);
    release();
    const release2 = acquireFileLock(explicit, "demo");
    expect(existsSync(join(explicit, ".demo.lock"))).toBe(true);
    release2();
  } finally {
    if (prev === undefined) delete process.env["NYRA_HOME"];
    else process.env["NYRA_HOME"] = prev;
    cleanup(envHome);
    cleanup(explicit);
  }
});

test("batch95: isPidAlive 再导出同一实现、口径不变", () => {
  expect(isPidAlive).toBe(leafIsPidAlive);
  expect(isPidAlive(process.pid)).toBe(true);
  expect(isPidAlive(0)).toBe(false);
  expect(isPidAlive(-1)).toBe(false);
  expect(isPidAlive(null)).toBe(false);
  expect(isPidAlive(undefined)).toBe(false);
  expect(isPidAlive(1.5)).toBe(false);
});

test("batch95: fileLock 静态守卫——委托 leafLock、断 config 串、无重复实现", () => {
  const lock = readSrc("src/fileLock.ts");
  expect(lock).toContain('from "./leafLock.ts"');
  expect(lock).toContain('from "./version.ts"');
  expect(lock).not.toContain('from "./config.ts"');
  expect(lock).not.toContain('from "./vault.ts"');
  expect(lock).toContain("acquireLeafLock(resolveHome(home), name, opts)");
  expect(lock).toContain("await acquireLeafLockAsync(resolveHome(home), name, opts)");
  expect(lock).toContain("throw new FileLockError(err.message)");
  // 公开 API 与同步版保留。
  expect(lock).toContain("export function acquireFileLock(");
  expect(lock).toContain("export function withFileLock<");
  expect(lock).toContain("export async function acquireFileLockAsync(");
  expect(lock).toContain("export async function withFileLockAsync<");
  expect(lock).toContain("export class FileLockError");
  expect(lock).toContain('export { isPidAlive } from "./leafLock.ts"');
  // 重复实现已删：拿锁/回收/释放的 fs 动作只剩 leafLock 一份。
  expect(lock).not.toContain("Atomics.wait");
  expect(lock).not.toContain("mkdirSync");
  expect(lock).not.toContain("renameSync");
  expect(lock).not.toContain(".stale-${process.pid}");
  // leafLock 仍零 src 依赖。
  const leaf = readSrc("src/leafLock.ts");
  const imports = leaf.match(/^import[\s\S]*?from "([^"]+)";/gm) ?? [];
  expect(imports.length).toBeGreaterThan(0);
  for (const line of imports) {
    expect(line).toContain('from "node:');
  }
  expect(leaf).toContain("export function isPidAlive(");
  expect(leaf).toContain("export interface LeafLockOwner");
});

// ---- takeoverLedger 损坏备份指纹复检 ----

test("batch95: 接管账本损坏先备份再抛、结构不对不备份（sync/async 文案逐字）", async () => {
  for (const mode of ["sync", "async"] as const) {
    const home = tmpHome("nyra-b95-tk-corrupt-");
    try {
      const path = takeoverLedgerPath(home);
      writeFileSync(path, "{not json", "utf-8");
      const load = mode === "sync"
        ? () => loadTakeoverLedger(home)
        : () => loadTakeoverLedgerAsync(home);
      await expect((async () => load())()).rejects.toThrow(
        /takeovers\.json 已损坏，已备份到 .*\.corrupt-\d+-\d+-[a-z0-9]+，请检查后再试：/,
      );
      expect(existsSync(path)).toBe(false);
      const backup = readdirSync(home).find((f) => f.startsWith("takeovers.json.corrupt-"))!;
      expect(readFileSync(join(home, backup), "utf-8")).toBe("{not json");
      // 结构不对：不备份、原文件保留、文案逐字。
      writeFileSync(path, JSON.stringify({ version: 1 }), "utf-8");
      await expect((async () => load())()).rejects.toThrow(
        "takeovers.json 结构不对（须含 takeovers 列表）",
      );
      expect(existsSync(path)).toBe(true);
      expect(readdirSync(home).filter((f) => f.includes(".corrupt-")).length).toBe(1);
      // 不存在返回空账本、有效账本正常读。
      rmSync(path, { force: true });
      const empty = mode === "sync" ? loadTakeoverLedger(home) : await loadTakeoverLedgerAsync(home);
      expect(empty).toEqual({ version: 1, takeovers: [] });
      writeFileSync(path, JSON.stringify({ version: 1, takeovers: [] }), "utf-8");
      const valid = mode === "sync" ? loadTakeoverLedger(home) : await loadTakeoverLedgerAsync(home);
      expect(valid).toEqual({ version: 1, takeovers: [] });
    } finally {
      cleanup(home);
    }
  }
});

test("batch95: 账本路径是目录时备份后抛错（读失败 hash 为空回落指纹）", async () => {
  for (const mode of ["sync", "async"] as const) {
    const home = tmpHome("nyra-b95-tk-dir-");
    try {
      const path = takeoverLedgerPath(home);
      mkdirSync(path);
      if (mode === "sync") {
        expect(() => loadTakeoverLedger(home)).toThrow("已备份到");
      } else {
        await expect(loadTakeoverLedgerAsync(home)).rejects.toThrow("已备份到");
      }
      expect(existsSync(path)).toBe(false);
    } finally {
      cleanup(home);
    }
  }
});

test("batch95: rename 前复检——已被换成新账本就不碰它（sync/async）", async () => {
  for (const mode of ["sync", "async"] as const) {
    const home = tmpHome("nyra-b95-tk-precheck-");
    try {
      const path = takeoverLedgerPath(home);
      writeFileSync(path, "{bad", "utf-8");
      const snap = snapOf(path);
      // 并发写者原子写换上新账本（新 inode）。
      const valid = JSON.stringify({ version: 1, takeovers: [] });
      writeFileSync(`${path}.tmp`, valid, "utf-8");
      renameSync(`${path}.tmp`, path);
      const result = mode === "sync"
        ? backupCorruptTakeoverLedgerSyncForTests(path, snap)
        : await backupCorruptTakeoverLedgerAsyncForTests(path, snap);
      expect(result.status).toBe("changed");
      expect(readFileSync(path, "utf-8")).toBe(valid);
      expect(readdirSync(home).some((f) => f.includes(".corrupt-"))).toBe(false);
    } finally {
      cleanup(home);
    }
  }
});

test("batch95: rename 后哈希验证——误抢新账本无覆盖恢复原位（sync/async）", async () => {
  for (const mode of ["sync", "async"] as const) {
    const home = tmpHome("nyra-b95-tk-restore-");
    try {
      const path = takeoverLedgerPath(home);
      const valid = JSON.stringify({ version: 1, takeovers: [] });
      writeFileSync(path, valid, "utf-8");
      // 指纹是新账本的、哈希是旧损坏内容的：模拟复检与 rename
      // 之间被换——复检能过，rename 后哈希验证必须检出并恢复。
      const snap = snapOf(path, "{bad");
      const inoBefore = statSync(path).ino;
      const result = mode === "sync"
        ? backupCorruptTakeoverLedgerSyncForTests(path, snap)
        : await backupCorruptTakeoverLedgerAsyncForTests(path, snap);
      expect(result.status).toBe("changed");
      expect(readFileSync(path, "utf-8")).toBe(valid);
      if (process.platform !== "win32") {
        expect(statSync(path).ino).toBe(inoBefore); // 硬链接恢复，同一 inode
      }
      expect(readdirSync(home).some((f) => f.includes(".corrupt-"))).toBe(false);
    } finally {
      cleanup(home);
    }
  }
});

test("batch95: 三方竞态恢复不了——被移走版本保留明示、不覆盖更新版（sync/async）", async () => {
  for (const mode of ["sync", "async"] as const) {
    const home = tmpHome("nyra-b95-tk-stranded-");
    try {
      const path = takeoverLedgerPath(home);
      const validB = JSON.stringify({ version: 1, takeovers: [], mark: "B" });
      const validC = JSON.stringify({ version: 1, takeovers: [], mark: "C" });
      writeFileSync(path, validB, "utf-8");
      const snap = snapOf(path, "{bad");
      // rename 抢占后第三版落到原位：恢复 link 必须 EEXIST 失败。
      const afterRename = () => writeFileSync(path, validC, "utf-8");
      const result = mode === "sync"
        ? backupCorruptTakeoverLedgerSyncForTests(path, snap, afterRename)
        : await backupCorruptTakeoverLedgerAsyncForTests(path, snap, afterRename);
      expect(result.status).toBe("stranded");
      if (result.status === "stranded") {
        expect(readFileSync(result.backup, "utf-8")).toBe(validB); // 不删
      }
      expect(readFileSync(path, "utf-8")).toBe(validC); // 不覆盖
    } finally {
      cleanup(home);
    }
  }
});

test("batch95: 同 inode 同大小原地改写不被当损坏备份扣下", () => {
  const home = tmpHome("nyra-b95-tk-inplace-");
  try {
    const path = takeoverLedgerPath(home);
    writeFileSync(path, "{bad12345}", "utf-8");
    const snap = snapOf(path);
    writeFileSync(path, '{"ok":123}', "utf-8"); // 同长度原地改写
    const result = backupCorruptTakeoverLedgerSyncForTests(path, snap);
    expect(result.status).toBe("changed");
    expect(readFileSync(path, "utf-8")).toBe('{"ok":123}');
    expect(readdirSync(home).some((f) => f.includes(".corrupt-"))).toBe(false);
  } finally {
    cleanup(home);
  }
});

test("batch95: 接管账本读侧静态守卫——fd 绑定/哈希/复检顺序/无覆盖恢复", () => {
  const src = readSrc("src/takeoverLedger.ts");
  expect(src).toContain("fstatSync(fd)");
  expect(src).toContain("await fh.stat()");
  expect(src).toContain("hashLedgerBytes");
  expect(src).toContain("verifyGrabbedSync");
  expect(src).toContain("verifyGrabbedAsync");
  expect(src).toContain("linkSync(backup, path)");
  expect(src).toContain("linkAsync(backup, path)");
  expect(src).toContain("读取期间已被更新，未备份新账本");
  expect(src).toContain("竞态中被移走的版本保留在");
  expect(src).toContain("已损坏，已备份到");
  expect(src).toContain("结构不对（须含 takeovers 列表）");
  // 复检在 rename 之前、验证在 rename 之后（sync 备份函数体内序）。
  const fnStart = src.indexOf("function backupCorruptIfUnchangedSync(");
  const fnBody = src.slice(fnStart, src.indexOf("\n}\n", fnStart));
  expect(fnBody.indexOf("sameTakeoverSnapshot")).toBeLessThan(fnBody.indexOf("renameRetrySync(path, backup)"));
  expect(fnBody.indexOf("renameRetrySync(path, backup)")).toBeLessThan(fnBody.indexOf("verifyGrabbedSync"));
  // 同步版保留不删、锁仍直用 leafLock 不经 fileLock。
  expect(src).toContain("export function loadTakeoverLedger(");
  expect(src).toContain("export async function loadTakeoverLedgerAsync(");
  expect(src).toContain('from "./leafLock.ts"');
  expect(src).not.toContain('from "./fileLock.ts"');
  // 用户可见文字不含 angel 子串（三文件整查）。
  for (const p of ["src/fileLock.ts", "src/leafLock.ts", "src/takeoverLedger.ts"]) {
    expect(readSrc(p).toLowerCase(), p).not.toContain("angel");
  }
});
