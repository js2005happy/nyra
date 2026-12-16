// tests/node/test-batch88-vault-alias.test.ts — 第 88 批子任务 D 守卫。
//
// 87 批登记残余：vault 别名路径门闸键归一 + 同步面遗留锁文案。
// 本批口径：
//   - 门闸键按规范化锁目录归一：符号链接（含悬空链接）、
//     相对/绝对、..、尾斜杠、大小写（win32/darwin）别名同键，
//     目录不存在时规范化父目录、建目录前后键不漂移；
//   - 规范化失败（链接成环等）fail-closed 明示放弃，不退回
//     未归一键、不误报另一进程/文件损坏，门闸不泄漏；
//   - 同步面撞同进程遗留锁目录文案与 async 面一致区分占用方，
//     另一进程占用文案不变；跨进程互斥/stale/限流口径不变。
// 持锁场景用 vault 的 ForTests seam 确定性构造，不靠时序竞态；
// 超时用 lockWaitTimeoutMs 注入短预算，不做墙钟上界断言。
import { test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { spawn } from "node:child_process";
import {
  Vault, holdVaultLockAsyncForTests, holdVaultLockSyncForTests, vaultLockGateKeyForTests,
} from "../../src/vault.ts";
import { FileLockError } from "../../src/fileLock.ts";

const root = join(import.meta.dir, "..", "..");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
// junction 在 win32 建目录链接免管理员权限，POSIX 上 type 被忽略。
const linkDir = (target: string, link: string) => symlinkSync(target, link, "junction");

test("batch88: 门闸键别名归一（链接/相对/../尾斜杠/未建目录/悬空链接）", () => {
  const home = tmpHome("nyra-b88-key-");
  const real = join(home, "real");
  mkdirSync(real);
  const link = join(home, "link");
  linkDir(real, link);
  const linkRel = join(home, "link-rel");
  linkDir("real", linkRel);
  const dangling = join(home, "dangling");
  linkDir(join(home, "notyet"), dangling);

  const key = vaultLockGateKeyForTests(join(real, "vault.json"));
  expect(vaultLockGateKeyForTests(join(link, "vault.json"))).toBe(key);
  expect(vaultLockGateKeyForTests(join(linkRel, "vault.json"))).toBe(key);
  expect(vaultLockGateKeyForTests(join(home, "real", "sub", "..", "vault.json"))).toBe(key);
  expect(vaultLockGateKeyForTests(join(home, ".", "real", ".", "vault.json"))).toBe(key);
  expect(vaultLockGateKeyForTests(`${real}//vault.json`)).toBe(key);
  expect(vaultLockGateKeyForTests(relative(process.cwd(), join(real, "vault.json")))).toBe(key);
  // 目录尚不存在：规范化父目录后拼尾段，链接别名与真实路径同键。
  expect(vaultLockGateKeyForTests(join(link, "new", "deep", "vault.json")))
    .toBe(vaultLockGateKeyForTests(join(real, "new", "deep", "vault.json")));
  // 悬空链接与目标路径同键（目录建成前后不漂移，见下条行为守卫）。
  expect(vaultLockGateKeyForTests(join(dangling, "vault.json")))
    .toBe(vaultLockGateKeyForTests(join(home, "notyet", "vault.json")));
  // 大小写：win32/darwin 默认大小写不敏感卷折叠同键；
  // POSIX 大小写敏感文件系统上是两个目录，键必须不同。
  const upper = vaultLockGateKeyForTests(join(home, "CaseDir", "vault.json"));
  const lower = vaultLockGateKeyForTests(join(home, "casedir", "vault.json"));
  if (process.platform === "win32" || process.platform === "darwin") {
    expect(upper).toBe(lower);
  } else {
    expect(upper).not.toBe(lower);
  }
});

test("batch88: async 持锁时同步面经链接别名立即明示放弃，释放后可写", async () => {
  const home = tmpHome("nyra-b88-async-hold-");
  const real = join(home, "real");
  mkdirSync(real);
  const link = join(home, "link");
  linkDir(real, link);
  const vault = new Vault(join(real, "vault.json"));
  await vault.initAsync("master-pass");
  const syncAlias = new Vault(join(link, "vault.json"));
  expect(syncAlias.unlock("master-pass")).toBe(true);

  const release = await holdVaultLockAsyncForTests(join(real, "vault.json"));
  try {
    let caught: unknown = null;
    try {
      syncAlias.add("ALIAS_KEY", "v-alias");
    } catch (err) {
      caught = err;
    }
    // 别名同键：撞门闸立即放弃，不退回目录锁有界等待误报另一进程。
    expect(caught).toBeInstanceOf(FileLockError);
    expect((caught as Error).message).toContain("同进程异步操作占用");
    expect((caught as Error).message).not.toContain("另一进程");
    expect((caught as Error).message).not.toContain("损坏");
    expect(await vault.listNamesAsync()).toEqual([]);
  } finally {
    await release();
  }
  syncAlias.add("ALIAS_KEY", "v-alias");
  expect(await vault.getAsync("ALIAS_KEY")).toBe("v-alias");
});

test("batch88: 同步经链接别名持锁时 async 面同键排队超时明示，释放后可重试", async () => {
  const home = tmpHome("nyra-b88-sync-hold-");
  const real = join(home, "real");
  mkdirSync(real);
  const link = join(home, "link");
  linkDir(real, link);
  const vault = new Vault(join(real, "vault.json"));
  await vault.initAsync("master-pass");
  const impatient = new Vault(join(real, "vault.json"), { lockWaitTimeoutMs: 60 });
  expect(await impatient.unlockAsync("master-pass")).toBe(true);

  const release = holdVaultLockSyncForTests(join(link, "vault.json"));
  try {
    await expect(impatient.addAsync("K1", "v1")).rejects.toThrow("同进程同步操作占用");
    expect(await vault.listNamesAsync()).toEqual([]);
  } finally {
    release();
  }
  await impatient.addAsync("K1", "v1");
  expect(await vault.getAsync("K1")).toBe("v1");
});

test("batch88: 同步别名持锁释放后排队 async 面被转交唤醒推进", async () => {
  const home = tmpHome("nyra-b88-wake-");
  const real = join(home, "real");
  mkdirSync(real);
  const link = join(home, "link");
  linkDir(real, link);
  const vault = new Vault(join(real, "vault.json"));
  await vault.initAsync("master-pass");

  const release = holdVaultLockSyncForTests(join(home, "real", "sub", "..", "vault.json"));
  const pending = vault.addAsync("QUEUED_KEY", "v-queued");
  release();
  await pending;
  expect(await vault.getAsync("QUEUED_KEY")).toBe("v-queued");
});

test("batch88: 未建目录与悬空链接建目录前后门闸键不漂移", async () => {
  const home = tmpHome("nyra-b88-unbuilt-");
  const real = join(home, "real");
  mkdirSync(real);
  const link = join(home, "link");
  linkDir(real, link);

  // 持锁前 newsub 不存在：经链接别名 claim，真实路径同步 claim 撞同一门闸。
  const aliasPath = join(link, "newsub", "vault.json");
  const realPath = join(real, "newsub", "vault.json");
  const keyBefore = vaultLockGateKeyForTests(aliasPath);
  const release = await holdVaultLockAsyncForTests(aliasPath);
  try {
    expect(() => holdVaultLockSyncForTests(realPath)).toThrow("同进程异步操作占用");
    expect(vaultLockGateKeyForTests(realPath)).toBe(keyBefore);
  } finally {
    await release();
  }

  // 悬空链接：目标目录建成后经链接持锁，目标路径同步 claim 撞同一门闸。
  const dangling = join(home, "dangling");
  const target = join(home, "notyet");
  linkDir(target, dangling);
  const danglingKeyBefore = vaultLockGateKeyForTests(join(dangling, "vault.json"));
  mkdirSync(target);
  expect(vaultLockGateKeyForTests(join(target, "vault.json"))).toBe(danglingKeyBefore);
  const release2 = await holdVaultLockAsyncForTests(join(dangling, "vault.json"));
  try {
    expect(() => holdVaultLockSyncForTests(join(target, "vault.json"))).toThrow("同进程异步操作占用");
  } finally {
    await release2();
  }
});

test("batch88: 同进程遗留锁文案同步/async 一致区分，另一进程文案不变", async () => {
  const home = tmpHome("nyra-b88-legacy-");
  const path = join(home, "vault.json");
  const vault = new Vault(path);
  await vault.initAsync("master-pass");
  const syncVault = new Vault(path, { lockWaitTimeoutMs: 60 });
  expect(syncVault.unlock("master-pass")).toBe(true);
  const impatient = new Vault(path, { lockWaitTimeoutMs: 60 });
  expect(await impatient.unlockAsync("master-pass")).toBe(true);
  const lockDir = join(home, ".vault.lock");

  // owner 是本进程 pid 但门闸空闲：遗留锁目录，两面文案一致明示。
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(
    join(lockDir, "owner.json"),
    JSON.stringify({ pid: process.pid, createdAt: Date.now(), token: "legacy" }),
  );
  try {
    let caught: unknown = null;
    try {
      syncVault.add("K1", "v1");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(FileLockError);
    expect((caught as Error).message).toContain("同进程遗留锁目录占用");
    expect((caught as Error).message).not.toContain("另一进程");
    await expect(impatient.addAsync("K1", "v1")).rejects.toThrow("同进程遗留锁目录占用");
    expect(await vault.listNamesAsync()).toEqual([]);
  } finally {
    rmSync(lockDir, { recursive: true, force: true });
  }
  syncVault.add("K1", "v1");
  expect(await vault.getAsync("K1")).toBe("v1");

  // owner 是另一活进程：同步面仍报另一进程占用，不误报遗留。
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  try {
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(
      join(lockDir, "owner.json"),
      JSON.stringify({ pid: child.pid, createdAt: Date.now(), token: "other" }),
    );
    let caught: unknown = null;
    try {
      syncVault.add("K2", "v2");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(FileLockError);
    expect((caught as Error).message).toContain("另一进程占用");
    expect((caught as Error).message).not.toContain("遗留");
  } finally {
    child.kill();
    rmSync(lockDir, { recursive: true, force: true });
  }
});

test("batch88: 符号链接成环规范化 fail-closed 明示放弃，门闸不泄漏", async () => {
  const home = tmpHome("nyra-b88-loop-");
  const loop1 = join(home, "loop1");
  const loop2 = join(home, "loop2");
  linkDir(loop2, loop1);
  linkDir(loop1, loop2);

  let caught: unknown = null;
  try {
    vaultLockGateKeyForTests(join(loop1, "vault.json"));
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(FileLockError);
  expect((caught as Error).message).toContain("成环");
  expect((caught as Error).message).not.toContain("另一进程");
  expect((caught as Error).message).not.toContain("损坏");
  expect(() => holdVaultLockSyncForTests(join(loop1, "vault.json"))).toThrow("成环");
  await expect(holdVaultLockAsyncForTests(join(loop2, "vault.json"))).rejects.toThrow("成环");

  // 失败不占门闸：正常目录照常持锁/释放，vault 照常可用。
  const real = join(home, "real");
  mkdirSync(real);
  const release = holdVaultLockSyncForTests(join(real, "vault.json"));
  release();
  const vault = new Vault(join(real, "vault.json"));
  await vault.initAsync("master-pass");
  await vault.addAsync("K1", "v1");
  expect(await vault.getAsync("K1")).toBe("v1");
});

test("batch88: 归一与文案区分守卫（源码口径）", () => {
  const src = readFileSync(join(root, "src/vault.ts"), "utf-8");
  expect(src).toContain("function canonicalVaultLockDir");
  expect(src).toContain("lstatSync(candidate).isSymbolicLink()");
  expect(src).toContain("readlinkSync(candidate)");
  expect(src).toContain("realpathSync.native(cur)");
  expect(src).toContain("VAULT_LOCK_SYMLINK_EXPANSION_MAX = 40");
  expect(src).toContain('process.platform === "win32" || process.platform === "darwin"');
  expect(src).toContain("canonical.toLowerCase()");
  // 门闸键只经规范化目录生成，不再裸 resolve 分键。
  expect(src).toContain('join(canonicalVaultLockDir(vaultPath), ".vault.lock")');
  expect(src).not.toContain('join(resolve(dirname(vaultPath)');
  // 同步面目录锁统一走带文案区分的 helper，遗留锁文案两面都在。
  expect(src).toContain("function acquireVaultDirLockSync");
  expect(src.split("同进程遗留锁目录").length - 1).toBeGreaterThanOrEqual(2);
  expect(src).not.toContain("Atomics.wait(");
  expect(src.toLowerCase()).not.toContain("angel");
});
