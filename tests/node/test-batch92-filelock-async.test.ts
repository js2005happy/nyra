// tests/node/test-batch92-filelock-async.test.ts — 第 92 批子任务 A 守卫。
//
// fileLock Async 双生（acquireFileLockAsync / withFileLockAsync）：与同步
// 版同一把目录锁，owner/stale/超时口径与报错文案逐字一致，async 轮询
// 不阻塞事件循环；同步版保留。costCaps 三处 async 上下文（pauseForCapAsync
// / pauseForUnknownAmountAsync / resumePauseAsync）锁获取切 Async 双生，
// 91 批登记的「锁获取仍同步」残留收口。全部用临时 home，不联网。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  acquireFileLock, acquireFileLockAsync, withFileLock, withFileLockAsync,
  FileLockError,
} from "../../src/fileLock.ts";
import {
  evaluateTieredCaps, pauseForCapAsync, pauseForUnknownAmountAsync,
  resumePauseAsync,
} from "../../src/costCaps.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (home: string) => rmSync(home, { recursive: true, force: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const graveResidue = (home: string) =>
  readdirSync(home).filter((f) => f.includes(".stale-") || f.includes(".rel-"));

test("batch92: acquireFileLockAsync 拿锁/释放/幂等，owner 口径同同步版", async () => {
  const home = tmpHome("nyra-b92-basic-");
  try {
    const release = await acquireFileLockAsync(home, "demo", { label: "演示账本" });
    const dir = join(home, ".demo.lock");
    expect(existsSync(dir)).toBe(true);
    const owner = JSON.parse(readFileSync(join(dir, "owner.json"), "utf-8")) as
      { pid: number; createdAt: number; token: string };
    expect(owner.pid).toBe(process.pid);
    expect(typeof owner.createdAt).toBe("number");
    expect(owner.token.length).toBeGreaterThan(0);
    await release();
    expect(existsSync(dir)).toBe(false);
    await release(); // 幂等
    expect(graveResidue(home)).toEqual([]);
    // home 不存在时自动建（同同步版 mkdir recursive）。
    const deep = join(home, "sub", "deep");
    const release2 = await acquireFileLockAsync(deep, "demo");
    expect(existsSync(join(deep, ".demo.lock"))).toBe(true);
    await release2();
  } finally {
    cleanup(home);
  }
});

test("batch92: 同步/async 同一把锁互斥，超时文案逐字一致", async () => {
  const home = tmpHome("nyra-b92-mutex-");
  try {
    // 同步持有 → async 拿不到。
    const releaseSync = acquireFileLock(home, "demo", { label: "演示账本" });
    let asyncMsg = "";
    try {
      await acquireFileLockAsync(home, "demo", { timeoutMs: 200, label: "演示账本" });
    } catch (err) {
      expect(err).toBeInstanceOf(FileLockError);
      asyncMsg = (err as Error).message;
    }
    // 同步版同条件下的文案，逐字比对。
    let syncMsg = "";
    try {
      acquireFileLock(home, "demo", { timeoutMs: 200, label: "演示账本" });
    } catch (err) {
      syncMsg = (err as Error).message;
    }
    expect(asyncMsg).toBe(
      "演示账本正被另一进程占用（.demo.lock），0.2 秒内没拿到锁；稍后重试，不要手动删锁目录（stale 锁会自动回收）。",
    );
    expect(asyncMsg).toBe(syncMsg);
    releaseSync();
    // async 持有 → 同步拿不到；释放后同步可拿。
    const releaseAsync = await acquireFileLockAsync(home, "demo", { label: "演示账本" });
    expect(() => acquireFileLock(home, "demo", { timeoutMs: 200, label: "演示账本" }))
      .toThrow("正被另一进程占用");
    await releaseAsync();
    const release2 = acquireFileLock(home, "demo", { timeoutMs: 200 });
    release2();
    expect(existsSync(join(home, ".demo.lock"))).toBe(false);
  } finally {
    cleanup(home);
  }
});

test("batch92: async 等锁不阻塞事件循环，释放后拿到", async () => {
  const home = tmpHome("nyra-b92-nonblock-");
  try {
    const releaseSync = acquireFileLock(home, "demo");
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 5);
    const pending = acquireFileLockAsync(home, "demo", { timeoutMs: 5000 });
    await sleep(80);
    // 等锁期间定时器照常跑（同步版 Atomics.wait 会把这里冻住）。
    expect(ticks).toBeGreaterThanOrEqual(3);
    releaseSync();
    const release = await pending;
    clearInterval(timer);
    await release();
    expect(existsSync(join(home, ".demo.lock"))).toBe(false);
  } finally {
    cleanup(home);
  }
});

test("batch92: async stale 回收——死 pid / 活 pid 但超时 / 无 owner 目录超时", async () => {
  const home = tmpHome("nyra-b92-stale-");
  try {
    const dir = join(home, ".demo.lock");
    // 死 pid（createdAt 新也回收，同同步版口径）。
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "owner.json"),
      JSON.stringify({ pid: 999999, createdAt: Date.now(), token: "old" }));
    let release = await acquireFileLockAsync(home, "demo", { timeoutMs: 1000 });
    let owner = JSON.parse(readFileSync(join(dir, "owner.json"), "utf-8")) as
      { pid: number; token: string };
    expect(owner.pid).toBe(process.pid);
    expect(owner.token).not.toBe("old");
    await release();
    // 活 pid 但 createdAt 超过 staleMs。
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "owner.json"),
      JSON.stringify({ pid: process.pid, createdAt: Date.now() - 120_000, token: "old" }));
    release = await acquireFileLockAsync(home, "demo", { timeoutMs: 1000 });
    owner = JSON.parse(readFileSync(join(dir, "owner.json"), "utf-8")) as
      { pid: number; token: string };
    expect(owner.token).not.toBe("old");
    await release();
    // 无 owner.json：新目录不回收（超时），mtime 超过 staleMs 后回收。
    mkdirSync(dir, { recursive: true });
    await expect(acquireFileLockAsync(home, "demo", { timeoutMs: 150 }))
      .rejects.toThrow("正被另一进程占用");
    const old = new Date(Date.now() - 120_000);
    utimesSync(dir, old, old);
    release = await acquireFileLockAsync(home, "demo", { timeoutMs: 1000 });
    await release();
    expect(existsSync(dir)).toBe(false);
    expect(graveResidue(home)).toEqual([]);
  } finally {
    cleanup(home);
  }
});

test("batch92: async 释放不删他人的锁；无效 timeoutMs 回落默认不立即抛", async () => {
  const home = tmpHome("nyra-b92-rel-");
  try {
    const release = await acquireFileLockAsync(home, "demo");
    const dir = join(home, ".demo.lock");
    // 模拟自己的锁被 stale 回收、别人已建新锁：owner 换成别人。
    writeFileSync(join(dir, "owner.json"),
      JSON.stringify({ pid: process.pid, createdAt: Date.now(), token: "someone-else" }));
    await release();
    expect(existsSync(dir)).toBe(true);
    const owner = JSON.parse(readFileSync(join(dir, "owner.json"), "utf-8")) as { token: string };
    expect(owner.token).toBe("someone-else");
    expect(graveResidue(home)).toEqual([]);
    rmSync(dir, { recursive: true, force: true });
    // timeoutMs 无效（0）回落默认 10 秒：等对方释放后拿到，不立即超时。
    const releaseSync = acquireFileLock(home, "demo");
    const pending = acquireFileLockAsync(home, "demo", { timeoutMs: 0 });
    await sleep(40);
    releaseSync();
    const release2 = await pending;
    await release2();
  } finally {
    cleanup(home);
  }
});

test("batch92: withFileLockAsync 返回值/抛错释放/临界区内 await 仍互斥/并发串行", async () => {
  const home = tmpHome("nyra-b92-with-");
  try {
    expect(await withFileLockAsync(home, "demo", async () => 42)).toBe(42);
    await expect(withFileLockAsync(home, "demo", async () => { throw new Error("boom"); }))
      .rejects.toThrow("boom");
    expect(existsSync(join(home, ".demo.lock"))).toBe(false);
    // 临界区内 await 期间锁仍持有：第二个 async 拿锁超时。
    await withFileLockAsync(home, "demo", async () => {
      await sleep(20);
      await expect(acquireFileLockAsync(home, "demo", { timeoutMs: 100 }))
        .rejects.toThrow("正被另一进程占用");
    });
    // 并发临界区串行：同时在区内最多 1 个，计数不丢。
    let active = 0;
    let maxActive = 0;
    let count = 0;
    await Promise.all(Array.from({ length: 8 }, () =>
      withFileLockAsync(home, "demo", async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await sleep(10);
        count += 1;
        active -= 1;
      }, { timeoutMs: 60_000 }))); // Windows CI 慢盘下 8 路串行等锁可超默认 10s
    expect(maxActive).toBe(1);
    expect(count).toBe(8);
    expect(existsSync(join(home, ".demo.lock"))).toBe(false);
    expect(graveResidue(home)).toEqual([]);
    // 同步版仍在且可用（不删）。
    expect(withFileLock(home, "demo", () => "sync-ok")).toBe("sync-ok");
  } finally {
    cleanup(home);
  }
}, 90_000); // Windows CI 慢盘 fsync 高：8 路串行等锁可超默认单测 30s（CI #1274 实证）

test("batch92: costCaps Async 三件等锁不阻塞、与同步版同一把 cost-pauses 锁", async () => {
  const home = tmpHome("nyra-b92-caps-");
  try {
    const ev = evaluateTieredCaps(home, { agent: "nyra" });
    // 同步持有 cost-pauses 锁 → pauseForCapAsync 等待期间事件循环照常跑，
    // 释放后建账成功、锁目录清掉。
    let releaseSync = acquireFileLock(home, "cost-pauses", { label: "成本暂停账本" });
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 5);
    const pendingPause = pauseForCapAsync(home, ev, {});
    await sleep(80);
    expect(ticks).toBeGreaterThanOrEqual(3);
    releaseSync();
    const pause = await pendingPause;
    clearInterval(timer);
    expect(pause.status).toBe("paused");
    expect(existsSync(join(home, ".cost-pauses.lock"))).toBe(false);
    // resumePauseAsync 同样等锁不冻、释放后恢复成功。
    releaseSync = acquireFileLock(home, "cost-pauses", { label: "成本暂停账本" });
    const pendingResume = resumePauseAsync(home, pause.id, "tester");
    await sleep(40);
    releaseSync();
    const resumed = await pendingResume;
    expect(resumed.status).toBe("resumed");
    expect(existsSync(join(home, ".cost-pauses.lock"))).toBe(false);
    // pauseForUnknownAmountAsync 同样走 Async 锁。
    releaseSync = acquireFileLock(home, "cost-pauses", { label: "成本暂停账本" });
    const pendingUnknown = pauseForUnknownAmountAsync(home, {
      agent: "nyra", detail: "no-pricing:test-model",
    });
    await sleep(40);
    releaseSync();
    const unknown = await pendingUnknown;
    expect(unknown.scope).toBe("unknown-amount");
    expect(existsSync(join(home, ".cost-pauses.lock"))).toBe(false);
  } finally {
    cleanup(home);
  }
});

test("batch92 静态守卫：costCaps 无同步拿锁残留，fileLock 同步版保留、async 不自旋", () => {
  const caps = readSrc("src/costCaps.ts");
  // async 上下文全切 Async 双生（119 起 discardPauseAsync 为第四处）。
  expect(caps.split('await acquireFileLockAsync(home, "cost-pauses"').length - 1).toBe(4);
  expect(caps).not.toContain("= acquireFileLock(");
  expect(caps).not.toContain("锁获取仍同步");
  // 同步上下文的 withFileLock 保留（setCap/assignTeam/同步暂停三件等）。
  expect(caps).toContain('withFileLock(home, "cost-caps"');
  expect(caps).toContain('withFileLock(home, "cost-pauses"');

  const lock = readSrc("src/fileLock.ts");
  expect(lock).toContain("export function acquireFileLock(");
  expect(lock).toContain("export function withFileLock<");
  expect(lock).toContain("export async function acquireFileLockAsync(");
  expect(lock).toContain("export async function withFileLockAsync<");
  // 第95批：实现迁 leafLock，fileLock 只委托。Atomics.wait 只剩
  // leafLock 同步版一处；async 轮询走 setTimeout；超时文案共用一处。
  const leaf = readSrc("src/leafLock.ts");
  expect(lock).toContain("acquireLeafLock");
  expect(lock).not.toContain("Atomics.wait");
  expect(leaf.split("Atomics.wait").length - 1).toBe(1);
  const asyncSection = leaf.slice(leaf.indexOf("export async function acquireLeafLockAsync"));
  expect(asyncSection).toContain("setTimeout(r, RETRY_MS)");
  expect(asyncSection).not.toContain("Atomics.wait");
  const msg = "正被另一进程占用（.${name}.lock），${timeoutMs / 1000} 秒内没拿到锁；稍后重试，不要手动删锁目录（stale 锁会自动回收）。";
  expect(leaf.split(msg).length - 1).toBe(1);
});
