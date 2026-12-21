// tests/node/test-batch94-takeover-contract.test.ts — 第 94 批子任务 A 守卫。
//
// - takeoverLedger 叶子锁迁移：锁实现抽到零 src 依赖的
//   src/leafLock.ts（不迁 fileLock——它 import config 拉入
//   vault/keystore 整串且与 vault 成环，会把整串带进 kanban
//   闭包）；锁名 .takeover-ledger.lock / 标签「接管账本」/ 10 秒
//   超时 / 30 秒 stale / 报错文案逐字不变，超时仍抛
//   TakeoverLockError。同步版保留不删。
// - handoverContract 契约指纹→rename 窗口收口：fd 绑定指纹
//   （dev/ino/mtime/ctime/size）+ 内容 sha256，rename 前复检、
//   rename 后验证抢到的确是读过的那份，误抢并发写者的新账本
//   用硬链接无覆盖恢复；三方竞态恢复不了时保留被移走版本并
//   明示路径，不删不覆盖。async 打开失败除 ENOENT 外不再当
//   空库（收紧旧 fail-open）。
import { test, expect } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  TakeoverLockError, withTakeoverLedgerLock, withTakeoverLedgerLockAsync,
} from "../../src/takeoverLedger.ts";
import { LeafLockError, acquireLeafLock, acquireLeafLockAsync } from "../../src/leafLock.ts";
import {
  backupCorruptHandoverLedgerAsyncForTests,
  backupCorruptHandoverLedgerSyncForTests,
  loadHandoverContractStore, loadHandoverContractStoreAsync,
  type HandoverLedgerSnapshotForTests,
} from "../../src/handoverContract.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (home: string) => rmSync(home, { recursive: true, force: true });
const sha256 = (s: string) => createHash("sha256").update(s, "utf-8").digest("hex");

function snapOf(path: string, hashOf?: string): HandoverLedgerSnapshotForTests {
  const st = statSync(path);
  return {
    dev: st.dev, ino: st.ino, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs,
    size: st.size, hash: sha256(hashOf ?? readFileSync(path, "utf-8")),
  };
}

function plantLock(home: string, createdAt: number): string {
  const dir = join(home, ".takeover-ledger.lock");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "owner.json"),
    JSON.stringify({ pid: process.pid, createdAt, token: "planted" }), "utf-8");
  return dir;
}

// ---- takeoverLedger 叶子锁迁移 ----

test("batch94: 同步锁临界区/owner/释放与异常释放", () => {
  const home = tmpHome("nyra-b94-tk-sync-");
  try {
    const out = withTakeoverLedgerLock(home, () => {
      const owner = JSON.parse(
        readFileSync(join(home, ".takeover-ledger.lock", "owner.json"), "utf-8"),
      ) as { pid: number; token: string };
      expect(owner.pid).toBe(process.pid);
      expect(owner.token.length).toBeGreaterThan(0);
      return "ok";
    });
    expect(out).toBe("ok");
    expect(existsSync(join(home, ".takeover-ledger.lock"))).toBe(false);
    expect(() => withTakeoverLedgerLock(home, () => { throw new Error("boom"); }))
      .toThrow("boom");
    expect(existsSync(join(home, ".takeover-ledger.lock"))).toBe(false);
  } finally {
    cleanup(home);
  }
});

test("batch94: async 锁串行化并发临界区（同一把锁）", async () => {
  const home = tmpHome("nyra-b94-tk-async-");
  try {
    let active = 0;
    let maxActive = 0;
    const job = () => withTakeoverLedgerLockAsync(home, async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      expect(existsSync(join(home, ".takeover-ledger.lock"))).toBe(true);
      await new Promise((r) => setTimeout(r, 20));
      active -= 1;
    });
    await Promise.all([job(), job(), job()]);
    expect(maxActive).toBe(1);
    expect(existsSync(join(home, ".takeover-ledger.lock"))).toBe(false);
  } finally {
    cleanup(home);
  }
});

test("batch94: async 持锁时同步面同锁有界等待后 fail-closed", async () => {
  const home = tmpHome("nyra-b94-tk-cross-");
  try {
    let entered = false;
    let releaseGate!: () => void;
    const gate = new Promise<void>((r) => { releaseGate = r; });
    const held = withTakeoverLedgerLockAsync(home, async () => {
      entered = true;
      await gate;
    });
    for (let i = 0; i < 200 && !entered; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(entered).toBe(true);
    // 同一把 .takeover-ledger.lock：同步短超时拿不到、文案逐字同口径。
    expect(() => acquireLeafLock(home, "takeover-ledger",
      { label: "接管账本", timeoutMs: 60, staleMs: 30_000 }))
      .toThrow(LeafLockError);
    expect(() => acquireLeafLock(home, "takeover-ledger",
      { label: "接管账本", timeoutMs: 60, staleMs: 30_000 }))
      .toThrow("接管账本正被另一进程占用（.takeover-ledger.lock），0.06 秒内没拿到锁；稍后重试，不要手动删锁目录（stale 锁会自动回收）。");
    releaseGate();
    await held;
    expect(existsSync(join(home, ".takeover-ledger.lock"))).toBe(false);
  } finally {
    cleanup(home);
  }
});

test("batch94: stale 锁自动回收（sync/async），活锁不回收", async () => {
  const home = tmpHome("nyra-b94-tk-stale-");
  try {
    plantLock(home, Date.now() - 60_000);
    expect(withTakeoverLedgerLock(home, () => "sync-ok")).toBe("sync-ok");
    expect(existsSync(join(home, ".takeover-ledger.lock"))).toBe(false);
    plantLock(home, Date.now() - 60_000);
    await expect(withTakeoverLedgerLockAsync(home, async () => "async-ok"))
      .resolves.toBe("async-ok");
    expect(existsSync(join(home, ".takeover-ledger.lock"))).toBe(false);
    // 活锁（本进程 pid、刚建）不被当 stale：async 短超时明示放弃。
    plantLock(home, Date.now());
    await expect(acquireLeafLockAsync(home, "takeover-ledger",
      { label: "接管账本", timeoutMs: 60, staleMs: 30_000 }))
      .rejects.toThrow("接管账本正被另一进程占用（.takeover-ledger.lock），0.06 秒内没拿到锁");
    expect(existsSync(join(home, ".takeover-ledger.lock"))).toBe(true);
  } finally {
    cleanup(home);
  }
});

test("batch94: 释放只删自己的锁，误抢别人的锁放回去", () => {
  const home = tmpHome("nyra-b94-tk-release-");
  try {
    const release = acquireLeafLock(home, "takeover-ledger", { label: "接管账本" });
    // 模拟自己的锁已被 stale 回收、原位换成别人的新锁。
    const dir = join(home, ".takeover-ledger.lock");
    rmSync(dir, { recursive: true, force: true });
    plantLock(home, Date.now());
    release();
    release(); // 幂等
    const owner = JSON.parse(readFileSync(join(dir, "owner.json"), "utf-8")) as { token: string };
    expect(owner.token).toBe("planted");
  } finally {
    cleanup(home);
  }
});

test("batch94: 叶子锁源码守卫——零 src 依赖、takeover 无自带实现、口径不变", () => {
  const leaf = readSrc("src/leafLock.ts");
  const imports = leaf.match(/^import[\s\S]*?from "([^"]+)";/gm) ?? [];
  expect(imports.length).toBeGreaterThan(0);
  for (const line of imports) {
    expect(line).toContain('from "node:');
  }
  expect(leaf).toContain("export function acquireLeafLock(");
  expect(leaf).toContain("export async function acquireLeafLockAsync(");

  const takeover = readSrc("src/takeoverLedger.ts");
  expect(takeover).toContain('from "./leafLock.ts"');
  expect(takeover).not.toContain('from "./fileLock.ts"');
  expect(takeover).not.toContain(".stale-${process.pid}");
  expect(takeover).not.toMatch(/function readLockOwner/);
  expect(takeover).not.toContain("Atomics.wait(");
  // 锁名/标签/超时/stale 与迁移前逐字不变，超时转 TakeoverLockError。
  expect(takeover).toContain('const TAKEOVER_LOCK_NAME = "takeover-ledger"');
  expect(takeover).toContain('const TAKEOVER_LOCK_LABEL = "接管账本"');
  expect(takeover).toContain("const TAKEOVER_LOCK_TIMEOUT_MS = 10_000");
  expect(takeover).toContain("const TAKEOVER_LOCK_STALE_MS = 30_000");
  expect(takeover).toContain("throw new TakeoverLockError(err.message)");
  expect(takeover).toContain(".takeover-ledger.lock");
  // 同步版保留不删。
  expect(takeover).toContain("export function withTakeoverLedgerLock<");
  expect(takeover).toContain("export async function withTakeoverLedgerLockAsync<");
  void TakeoverLockError;
});

// ---- handoverContract 指纹→rename 窗口 ----

test("batch94: 契约损坏/格式无效备份口径不变（sync/async）", async () => {
  const home = tmpHome("nyra-b94-hc-corrupt-");
  try {
    const path = join(home, "handover-contracts.json");
    writeFileSync(path, "{bad", "utf-8");
    expect(() => loadHandoverContractStore(home)).toThrow(/交接契约账本损坏，已备份到 .*\.corrupt-/);
    expect(existsSync(path)).toBe(false);
    const backup = readdirSync(home).find((f) => f.includes(".corrupt-"))!;
    expect(readFileSync(join(home, backup), "utf-8")).toBe("{bad");

    writeFileSync(path, JSON.stringify({ nope: true }), "utf-8");
    await expect(loadHandoverContractStoreAsync(home)).rejects.toThrow("格式无效，已备份到");
    expect(existsSync(path)).toBe(false);

    // 不存在返回空库、有效账本正常读（sync/async 一致）。
    expect(loadHandoverContractStore(home)).toEqual({ version: 1, contracts: [] });
    writeFileSync(path, JSON.stringify({ version: 1, contracts: [] }), "utf-8");
    expect(loadHandoverContractStore(home).contracts).toEqual([]);
    expect((await loadHandoverContractStoreAsync(home)).contracts).toEqual([]);
  } finally {
    cleanup(home);
  }
});

test("batch94: 账本路径是目录时备份后抛错（读失败 hash 为空回落指纹）", async () => {
  for (const mode of ["sync", "async"] as const) {
    const home = tmpHome("nyra-b94-hc-dir-");
    try {
      const path = join(home, "handover-contracts.json");
      mkdirSync(path);
      if (mode === "sync") {
        expect(() => loadHandoverContractStore(home)).toThrow("已备份到");
      } else {
        await expect(loadHandoverContractStoreAsync(home)).rejects.toThrow("已备份到");
      }
      expect(existsSync(path)).toBe(false);
    } finally {
      cleanup(home);
    }
  }
});

test("batch94: rename 前复检——已被换成新账本就不碰它", () => {
  const home = tmpHome("nyra-b94-hc-precheck-");
  try {
    const path = join(home, "handover-contracts.json");
    writeFileSync(path, "{bad", "utf-8");
    const snap = snapOf(path);
    // 并发写者原子写换上新账本（新 inode）。
    const valid = JSON.stringify({ version: 1, contracts: [] });
    writeFileSync(`${path}.tmp`, valid, "utf-8");
    renameSync(`${path}.tmp`, path);
    const result = backupCorruptHandoverLedgerSyncForTests(path, snap);
    expect(result.status).toBe("changed");
    expect(readFileSync(path, "utf-8")).toBe(valid);
    expect(readdirSync(home).some((f) => f.includes(".corrupt-"))).toBe(false);
  } finally {
    cleanup(home);
  }
});

test("batch94: rename 后哈希验证——误抢新账本无覆盖恢复原位（sync/async）", async () => {
  for (const mode of ["sync", "async"] as const) {
    const home = tmpHome("nyra-b94-hc-restore-");
    try {
      const path = join(home, "handover-contracts.json");
      const valid = JSON.stringify({ version: 1, contracts: [] });
      writeFileSync(path, valid, "utf-8");
      // 指纹是新账本的、哈希是旧损坏内容的：模拟复检与 rename
      // 之间被换——复检能过，rename 后哈希验证必须检出并恢复。
      const snap = snapOf(path, "{bad");
      const inoBefore = statSync(path).ino;
      const result = mode === "sync"
        ? backupCorruptHandoverLedgerSyncForTests(path, snap)
        : await backupCorruptHandoverLedgerAsyncForTests(path, snap);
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

test("batch94: 三方竞态恢复不了——被移走版本保留明示、不覆盖更新版", async () => {
  for (const mode of ["sync", "async"] as const) {
    const home = tmpHome("nyra-b94-hc-stranded-");
    try {
      const path = join(home, "handover-contracts.json");
      const validB = JSON.stringify({ version: 1, contracts: [], mark: "B" });
      const validC = JSON.stringify({ version: 1, contracts: [], mark: "C" });
      writeFileSync(path, validB, "utf-8");
      const snap = snapOf(path, "{bad");
      // rename 抢占后第三版落到原位：恢复 link 必须 EEXIST 失败。
      const afterRename = () => writeFileSync(path, validC, "utf-8");
      const result = mode === "sync"
        ? backupCorruptHandoverLedgerSyncForTests(path, snap, afterRename)
        : await backupCorruptHandoverLedgerAsyncForTests(path, snap, afterRename);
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

test("batch94: 同 inode 同大小原地改写不被当损坏备份扣下", () => {
  const home = tmpHome("nyra-b94-hc-inplace-");
  try {
    const path = join(home, "handover-contracts.json");
    writeFileSync(path, "{bad12345}", "utf-8");
    const snap = snapOf(path);
    writeFileSync(path, '{"ok":123}', "utf-8"); // 同长度原地改写
    const result = backupCorruptHandoverLedgerSyncForTests(path, snap);
    expect(result.status).toBe("changed");
    expect(readFileSync(path, "utf-8")).toBe('{"ok":123}');
    expect(readdirSync(home).some((f) => f.includes(".corrupt-"))).toBe(false);
  } finally {
    cleanup(home);
  }
});

test("batch94: 契约读侧源码守卫——fd 绑定/哈希/复检顺序/无覆盖恢复", () => {
  const src = readSrc("src/handoverContract.ts");
  expect(src).toContain("fstatSync(fd)");
  expect(src).toContain("await fh.stat()");
  expect(src).toContain("hashLedgerBytes");
  expect(src).toContain("verifyGrabbedSync");
  expect(src).toContain("verifyGrabbedAsync");
  expect(src).toContain("linkSync(backup, path)");
  expect(src).toContain("linkAsync(backup, path)");
  expect(src).toContain("读取期间已被更新，未备份新账本");
  expect(src).toContain("竞态中被移走的版本保留在");
  // 复检在 rename 之前、验证在 rename 之后（sync 备份函数体内序）。
  const fnStart = src.indexOf("function backupCorruptIfUnchangedSync(");
  const fnBody = src.slice(fnStart, src.indexOf("\n}\n", fnStart));
  expect(fnBody.indexOf("sameLedgerSnapshot")).toBeLessThan(fnBody.indexOf("renameRetrySync(path, backup)"));
  expect(fnBody.indexOf("renameRetrySync(path, backup)")).toBeLessThan(fnBody.indexOf("verifyGrabbedSync"));
  // async load 不再 access 失败当空库。
  const loadStart = src.indexOf("export async function loadHandoverContractStoreAsync(");
  const loadBody = src.slice(loadStart, src.indexOf("\n}\n", loadStart));
  expect(loadBody).not.toContain("accessAsync(path)");
  expect(loadBody).toContain('code === "ENOENT"');
  // 用户可见文字不含 angel 子串（handoverContract 既有注释含
  // changelog 一词、非用户可见且非本批引入，不整文件钉）。
  for (const p of ["src/leafLock.ts", "src/takeoverLedger.ts"]) {
    expect(readSrc(p).toLowerCase(), p).not.toContain("angel");
  }
});
