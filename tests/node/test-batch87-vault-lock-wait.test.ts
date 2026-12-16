// tests/node/test-batch87-vault-lock-wait.test.ts — 第 87 批子任务 C 守卫。
//
// 86 批登记残余：vault 同进程同步面抢锁时 async 面有界等锁。
// 本批同进程门闸（vaultLockGates）口径：
//   - async 持锁时同步面立即明示放弃，不 Atomics.wait 堵事件
//     循环等满超时、不误报另一进程/文件损坏；
//   - 同步持锁时 async 面 FIFO 有界排队，释放转交唤醒，超时
//     FileLockError 明示同进程占用，不无限挂；
//   - 跨进程互斥仍靠同一把目录锁（另一进程占用有界超时、
//     stale 回收不变）；限流 fail-closed 不变，锁等待超时不
//     预记解锁失败。
// 持锁场景用 vault 的 ForTests seam 确定性构造，不靠时序竞态；
// 超时用 lockWaitTimeoutMs 注入短预算，不做墙钟上界断言。
import { test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import {
  VAULT_LOCK_WAIT_TIMEOUT_MS, Vault, holdVaultLockAsyncForTests, holdVaultLockSyncForTests,
} from "../../src/vault.ts";
import { FileLockError } from "../../src/fileLock.ts";

const root = join(import.meta.dir, "..", "..");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

async function makeVault(home: string): Promise<{ path: string; vault: Vault }> {
  const path = join(home, "vault.json");
  const vault = new Vault(path);
  await vault.initAsync("master-pass");
  return { path, vault };
}

test("batch87: async 持锁时同步面立即明示放弃，释放后同步面可写", async () => {
  const home = tmpHome("nyra-b87-async-hold-");
  const { path, vault } = await makeVault(home);
  const syncVault = new Vault(path);
  expect(syncVault.unlock("master-pass")).toBe(true);

  const release = await holdVaultLockAsyncForTests(path);
  try {
    let caught: unknown = null;
    try {
      syncVault.add("SYNC_KEY", "v-sync");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(FileLockError);
    expect((caught as Error).message).toContain("同进程异步操作占用");
    expect((caught as Error).message).not.toContain("另一进程");
    expect((caught as Error).message).not.toContain("损坏");
    // 同步面没写进去，async 面读数不受影响。
    expect(await vault.listNamesAsync()).toEqual([]);
  } finally {
    await release();
  }
  syncVault.add("SYNC_KEY", "v-sync");
  expect(await vault.getAsync("SYNC_KEY")).toBe("v-sync");
});

test("batch87: 同步持锁时 async 面有界等待，超时明示且可重试", async () => {
  const home = tmpHome("nyra-b87-sync-hold-");
  const { path, vault } = await makeVault(home);
  const impatient = new Vault(path, { lockWaitTimeoutMs: 60 });
  expect(await impatient.unlockAsync("master-pass")).toBe(true);

  const release = holdVaultLockSyncForTests(path);
  try {
    let caught: unknown = null;
    try {
      await impatient.addAsync("ASYNC_KEY", "v-async");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(FileLockError);
    expect((caught as Error).message).toContain("同进程同步操作占用");
    expect((caught as Error).message).toContain("没拿到锁");
    expect((caught as Error).message).not.toContain("损坏");
    expect(await vault.listNamesAsync()).toEqual([]);
  } finally {
    release();
  }
  await impatient.addAsync("ASYNC_KEY", "v-async");
  expect(await vault.getAsync("ASYNC_KEY")).toBe("v-async");
});

test("batch87: 同步持锁释放后排队 async 面被转交唤醒推进", async () => {
  const home = tmpHome("nyra-b87-wake-");
  const { path, vault } = await makeVault(home);

  const release = holdVaultLockSyncForTests(path);
  // addAsync 调用返回时等待者已同步入队（门闸 claim 在首个
  // await 前完成），释放即转交，不靠轮询等超时。
  const pending = vault.addAsync("QUEUED_KEY", "v-queued");
  release();
  await pending;
  expect(await vault.getAsync("QUEUED_KEY")).toBe("v-queued");
});

test("batch87: async 等待者 FIFO 转交、短预算等待者超时出队不挡后人", async () => {
  const home = tmpHome("nyra-b87-fifo-");
  const { path, vault } = await makeVault(home);
  const impatient = new Vault(path, { lockWaitTimeoutMs: 60 });
  expect(await impatient.unlockAsync("master-pass")).toBe(true);

  const release = await holdVaultLockAsyncForTests(path);
  const order: string[] = [];
  const first = vault.addAsync("KEY_A", "va").then(() => order.push("A"));
  const second = vault.addAsync("KEY_B", "vb").then(() => order.push("B"));
  // 短预算等待者排在队尾超时出队；释放后 A、B 仍按序完成。
  await expect(impatient.addAsync("KEY_C", "vc")).rejects.toThrow("同进程异步操作占用");
  await release();
  await Promise.all([first, second]);
  expect(order).toEqual(["A", "B"]);
  expect(await vault.listNamesAsync()).toEqual(["KEY_A", "KEY_B"]);
});

test("batch87: 同步重入立即明示不可重入，不等满超时", async () => {
  const home = tmpHome("nyra-b87-reenter-");
  const { path, vault } = await makeVault(home);
  const syncVault = new Vault(path);
  expect(syncVault.unlock("master-pass")).toBe(true);

  const release = holdVaultLockSyncForTests(path);
  try {
    expect(() => syncVault.add("K1", "v1")).toThrow("锁不可重入");
  } finally {
    release();
  }
  syncVault.add("K1", "v1");
  expect(await vault.getAsync("K1")).toBe("v1");
});

test("batch87: 跨进程目录锁互斥不变（另一进程占用有界超时、stale 回收）", async () => {
  const home = tmpHome("nyra-b87-cross-");
  const { path, vault } = await makeVault(home);
  const impatient = new Vault(path, { lockWaitTimeoutMs: 60 });
  expect(await impatient.unlockAsync("master-pass")).toBe(true);
  const lockDir = join(home, ".vault.lock");

  // 另一活进程持锁：async 与同步面都走目录锁有界等待，
  // 超时明示另一进程（门闸空闲，不误报同进程）。
  const syncVault = new Vault(path, { lockWaitTimeoutMs: 60 });
  expect(syncVault.unlock("master-pass")).toBe(true);
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  try {
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(join(lockDir, "owner.json"), JSON.stringify({ pid: child.pid, createdAt: Date.now(), token: "other" }));
    await expect(impatient.addAsync("K1", "v1")).rejects.toThrow("另一进程占用");
    expect(() => syncVault.add("K1", "v1")).toThrow("另一进程占用");
    expect(await vault.listNamesAsync()).toEqual([]);
  } finally {
    child.kill();
    rmSync(lockDir, { recursive: true, force: true });
  }
  await impatient.addAsync("K1", "v1");
  expect(await vault.getAsync("K1")).toBe("v1");

  // stale 锁（owner 超过回收窗口）仍自动回收，async 面推进。
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(
    join(lockDir, "owner.json"),
    JSON.stringify({ pid: process.pid, createdAt: Date.now() - 31_000, token: "stale" }),
  );
  await vault.addAsync("K2", "v2");
  expect(await vault.getAsync("K2")).toBe("v2");
  expect(existsSync(lockDir)).toBe(false);
});

test("batch87: 锁等待超时不预记解锁失败，限流 fail-closed 不变", async () => {
  const home = tmpHome("nyra-b87-rate-");
  const { path, vault } = await makeVault(home);
  vault.lock(); // 清同进程密钥缓存，逼 unlockAsync 走预记路径
  const impatient = new Vault(path, { lockWaitTimeoutMs: 60 });

  const release = await holdVaultLockAsyncForTests(path);
  try {
    await expect(impatient.unlockAsync("master-pass")).rejects.toThrow("同进程异步操作占用");
  } finally {
    await release();
  }
  // 超时发生在预记之前：没记失败账，释放后正确口令直接解锁，
  // 限流账本不存在（成功清零口径不变）。
  expect(existsSync(`${path}.attempts.json`)).toBe(false);
  expect(await impatient.unlockAsync("master-pass")).toBe(true);
  expect(await impatient.lockoutRemainingMsAsync()).toBe(0);

  // 限流账本损坏仍 fail-closed 按锁定处理（86 批口径不变）。
  writeFileSync(`${path}.attempts.json`, "{坏 json");
  const locked = new Vault(path);
  expect(await locked.lockoutRemainingMsAsync()).toBeGreaterThan(0);
  expect(await locked.unlockAsync("master-pass")).toBe(false);
});

test("batch87: 门闸登记与总预算守卫（源码口径）", () => {
  expect(VAULT_LOCK_WAIT_TIMEOUT_MS).toBe(10_000);
  const src = readFileSync(join(root, "src/vault.ts"), "utf-8");
  expect(src).toContain("const vaultLockGates = new Map");
  expect(src).toContain("claimVaultLockGateSync");
  expect(src).toContain("claimVaultLockGateAsync");
  expect(src).toContain("同步等待会堵住事件循环");
  // 同步面等待仍只在 fileLock 的目录锁里，vault 本体不自旋等待。
  expect(src).not.toContain("Atomics.wait(");
  // 跨进程仍同一把目录锁。
  expect(src).toContain('join(base, ".vault.lock")');
});
