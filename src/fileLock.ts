// src/fileLock.ts — 跨进程文件锁（第 45 批并发竞态审计）。
//
// 多进程同 home 是常态（CLI + Bot + 网关 + daemon 并存），整表
// 读-改-写账本在多进程下是 last-writer-wins 丢失更新。本模块把
// budget.ts 的目录锁抽成通用件：目录即锁（mkdir 原子创建，EEXIST
// 即已被占），锁目录里放 owner.json（pid + 建锁时间 + 随机 token）。
//
// stale 回收与释放都走 rename 抢占，不再「读 owner → 无条件 rm」：
// 旧写法下两个抢锁者都读到 stale，一人删旧建新，另一人随后删掉
// 的是新锁，两进程同时进临界区。rename 是原子的——抢到目录的那
// 个才有资格校验 owner 并删除；校验发现不是 stale（竞态里换成了
// 新锁）就 rename 回去。残余窗口：rename 回去时原位已被第三者占
// 用，则这把被误抢的锁只能删掉、原持有者释放时发现 owner 不是
// 自己而不误删——窗口毫秒级且需三方竞态，写明不假装不存在。
//
// 锁只护「读-改-写」毫秒段，不是长期持有；拿不到超时抛错，不
// 静默等、不假装写成功。读侧不加锁（rename 原子写读不到撕裂）。
//
// 第 92 批：async 双生 acquireFileLockAsync / withFileLockAsync——与
// 同步版同一把目录锁（同 home 下 `.<name>.lock`、同 owner.json），
// owner/stale/超时口径与报错文案逐字一致，轮询走定时器不阻塞事件
// 循环；同步版保留不删（同步上下文继续用）。
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import {
  mkdir as mkdirAsync, readFile as readFileAsync, rename as renameAsync,
  rm as rmAsync, stat as statAsync, writeFile as writeFileAsync,
} from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { resolveHome } from "./config.ts";

export class FileLockError extends Error {}

export interface FileLockOwner { pid: number; createdAt: number; token: string }

const DEFAULT_STALE_MS = 30_000;
const DEFAULT_TIMEOUT_MS = 10_000;
const RETRY_MS = 10;

/** pid 还活着吗：ESRCH = 死了；EPERM = 活着但没权限；其他按活着算（保守）。 */
export function isPidAlive(pid: number | null | undefined): boolean {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code !== "ESRCH";
  }
}

function readOwner(dir: string): FileLockOwner | null {
  try {
    const raw = JSON.parse(readFileSync(join(dir, "owner.json"), "utf-8")) as Partial<FileLockOwner>;
    if (typeof raw.pid !== "number" || typeof raw.createdAt !== "number") return null;
    return { pid: raw.pid, createdAt: raw.createdAt, token: typeof raw.token === "string" ? raw.token : "" };
  } catch {
    return null;
  }
}

function lockAgeMs(dir: string, owner: FileLockOwner | null): number {
  if (owner) return Date.now() - owner.createdAt;
  try {
    return Date.now() - statSync(dir).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * 拿锁（阻塞重试到超时）；返回释放函数（只删自己的锁，幂等）。
 * name 是锁名，锁目录为 home 下 `.<name>.lock`；label 用于报错文案。
 */
export function acquireFileLock(
  home: string,
  name: string,
  opts: { timeoutMs?: number; staleMs?: number; label?: string } = {},
): () => void {
  const base = resolveHome(home);
  mkdirSync(base, { recursive: true });
  const dir = join(base, `.${name}.lock`);
  const me: FileLockOwner = { pid: process.pid, createdAt: Date.now(), token: randomBytes(6).toString("hex") };
  const timeoutMs = typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
    ? Math.floor(opts.timeoutMs)
    : DEFAULT_TIMEOUT_MS;
  const staleMs = typeof opts.staleMs === "number" && opts.staleMs > 0 ? opts.staleMs : DEFAULT_STALE_MS;
  const label = opts.label ?? name;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      mkdirSync(dir);
      try {
        writeFileSync(join(dir, "owner.json"), JSON.stringify(me), "utf-8");
      } catch { /* owner 写不上不影响锁本身，stale 判断回落到目录 mtime */ }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        // rename 抢占后校验 token 再删：校验与删除之间不会被换成别人的锁。
        const grave = `${dir}.rel-${process.pid}-${me.token}`;
        try {
          renameSync(dir, grave);
        } catch {
          return; // 锁已被回收/不存在，无事可做
        }
        const cur = readOwner(grave);
        if (cur && cur.pid === me.pid && cur.token === me.token) {
          try { rmSync(grave, { recursive: true, force: true }); } catch { /* ignore */ }
        } else {
          // 抢到的是别人的锁（自己的已被 stale 回收）：放回去。
          try { renameSync(grave, dir); } catch {
            try { rmSync(grave, { recursive: true, force: true }); } catch { /* ignore */ }
          }
        }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
      const owner = readOwner(dir);
      const stale = (owner !== null && (!isPidAlive(owner.pid) || Date.now() - owner.createdAt > staleMs)) ||
        (owner === null && lockAgeMs(dir, null) > staleMs);
      if (stale) {
        // rename 抢占 stale 锁：抢到才校验删除，抢不到说明别人先动手、重走循环。
        const grave = `${dir}.stale-${process.pid}-${randomBytes(4).toString("hex")}`;
        try {
          renameSync(dir, grave);
        } catch {
          continue;
        }
        const cur = readOwner(grave);
        const stillStale = (cur !== null && (!isPidAlive(cur.pid) || Date.now() - cur.createdAt > staleMs)) ||
          (cur === null && lockAgeMs(grave, null) > staleMs);
        if (stillStale) {
          try { rmSync(grave, { recursive: true, force: true }); } catch { /* ignore */ }
        } else {
          // 误抢了新锁：放回去（原位被占的极端竞态只能删，见文件头边界）。
          try { renameSync(grave, dir); } catch {
            try { rmSync(grave, { recursive: true, force: true }); } catch { /* ignore */ }
          }
        }
        continue;
      }
      if (Date.now() > deadline) {
        throw new FileLockError(`${label}正被另一进程占用（.${name}.lock），${timeoutMs / 1000} 秒内没拿到锁；稍后重试，不要手动删锁目录（stale 锁会自动回收）。`);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
    }
  }
}

/** 在锁内跑一段同步读-改-写（临界区内不许 await）。 */
export function withFileLock<T>(home: string, name: string, fn: () => T, opts: { timeoutMs?: number; staleMs?: number; label?: string } = {}): T {
  const release = acquireFileLock(home, name, opts);
  try {
    return fn();
  } finally {
    release();
  }
}

async function readOwnerAsync(dir: string): Promise<FileLockOwner | null> {
  try {
    const raw = JSON.parse(await readFileAsync(join(dir, "owner.json"), "utf-8")) as Partial<FileLockOwner>;
    if (typeof raw.pid !== "number" || typeof raw.createdAt !== "number") return null;
    return { pid: raw.pid, createdAt: raw.createdAt, token: typeof raw.token === "string" ? raw.token : "" };
  } catch {
    return null;
  }
}

async function lockAgeMsAsync(dir: string, owner: FileLockOwner | null): Promise<number> {
  if (owner) return Date.now() - owner.createdAt;
  try {
    return Date.now() - (await statAsync(dir)).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * 拿锁（async 版，第 92 批）：与 acquireFileLock 同一把目录锁，
 * owner/stale/超时口径与报错文案逐字一致；等待走定时器轮询，
 * 不阻塞事件循环。返回 async 释放函数（只删自己的锁，幂等）。
 * name 是锁名，锁目录为 home 下 `.<name>.lock`；label 用于报错文案。
 */
export async function acquireFileLockAsync(
  home: string,
  name: string,
  opts: { timeoutMs?: number; staleMs?: number; label?: string } = {},
): Promise<() => Promise<void>> {
  const base = resolveHome(home);
  await mkdirAsync(base, { recursive: true });
  const dir = join(base, `.${name}.lock`);
  const me: FileLockOwner = { pid: process.pid, createdAt: Date.now(), token: randomBytes(6).toString("hex") };
  const timeoutMs = typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
    ? Math.floor(opts.timeoutMs)
    : DEFAULT_TIMEOUT_MS;
  const staleMs = typeof opts.staleMs === "number" && opts.staleMs > 0 ? opts.staleMs : DEFAULT_STALE_MS;
  const label = opts.label ?? name;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await mkdirAsync(dir);
      try {
        await writeFileAsync(join(dir, "owner.json"), JSON.stringify(me), "utf-8");
      } catch { /* owner 写不上不影响锁本身，stale 判断回落到目录 mtime */ }
      let released = false;
      return async () => {
        if (released) return;
        released = true;
        // rename 抢占后校验 token 再删：校验与删除之间不会被换成别人的锁。
        const grave = `${dir}.rel-${process.pid}-${me.token}`;
        try {
          await renameAsync(dir, grave);
        } catch {
          return; // 锁已被回收/不存在，无事可做
        }
        const cur = await readOwnerAsync(grave);
        if (cur && cur.pid === me.pid && cur.token === me.token) {
          try { await rmAsync(grave, { recursive: true, force: true }); } catch { /* ignore */ }
        } else {
          // 抢到的是别人的锁（自己的已被 stale 回收）：放回去。
          try { await renameAsync(grave, dir); } catch {
            try { await rmAsync(grave, { recursive: true, force: true }); } catch { /* ignore */ }
          }
        }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
      const owner = await readOwnerAsync(dir);
      const stale = (owner !== null && (!isPidAlive(owner.pid) || Date.now() - owner.createdAt > staleMs)) ||
        (owner === null && (await lockAgeMsAsync(dir, null)) > staleMs);
      if (stale) {
        // rename 抢占 stale 锁：抢到才校验删除，抢不到说明别人先动手、重走循环。
        const grave = `${dir}.stale-${process.pid}-${randomBytes(4).toString("hex")}`;
        try {
          await renameAsync(dir, grave);
        } catch {
          continue;
        }
        const cur = await readOwnerAsync(grave);
        const stillStale = (cur !== null && (!isPidAlive(cur.pid) || Date.now() - cur.createdAt > staleMs)) ||
          (cur === null && (await lockAgeMsAsync(grave, null)) > staleMs);
        if (stillStale) {
          try { await rmAsync(grave, { recursive: true, force: true }); } catch { /* ignore */ }
        } else {
          // 误抢了新锁：放回去（原位被占的极端竞态只能删，见文件头边界）。
          try { await renameAsync(grave, dir); } catch {
            try { await rmAsync(grave, { recursive: true, force: true }); } catch { /* ignore */ }
          }
        }
        continue;
      }
      if (Date.now() > deadline) {
        throw new FileLockError(`${label}正被另一进程占用（.${name}.lock），${timeoutMs / 1000} 秒内没拿到锁；稍后重试，不要手动删锁目录（stale 锁会自动回收）。`);
      }
      await new Promise((r) => setTimeout(r, RETRY_MS));
    }
  }
}

/** 在锁内跑一段 async 读-改-写（第 92 批；与同步版同一把锁，临界区内可 await）。 */
export async function withFileLockAsync<T>(home: string, name: string, fn: () => Promise<T>, opts: { timeoutMs?: number; staleMs?: number; label?: string } = {}): Promise<T> {
  const release = await acquireFileLockAsync(home, name, opts);
  try {
    return await fn();
  } finally {
    await release();
  }
}
