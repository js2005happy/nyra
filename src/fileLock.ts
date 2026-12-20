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
//
// 第 95 批：内部实现委托零 src 依赖的叶子锁 src/leafLock.ts
// （第 94 批建，语义与本模块原实现逐字对齐），重复实现删除；
// 本模块只剩两件 fileLock 专属口径——home 经 resolveHome 兜底
// （空串/未给时 NYRA_HOME > ~/.nyra，leafLock 的 baseDir 原样
// 使用、不做兜底）与超时 LeafLockError 转 FileLockError（文案
// 逐字不变，调用方 instanceof 不变）。resolveHome 改直 import
// 零依赖的 version.ts（config.ts 本就从那里 import 再导出，同一
// 函数），断掉 fileLock → config → vault/keystore 的 import 串
// 与 vault → fileLock 的环；调用方导入路径与公开 API 不变。
import { resolveHome } from "./version.ts";
import {
  LeafLockError, acquireLeafLock, acquireLeafLockAsync,
  type LeafLockOwner,
} from "./leafLock.ts";

export class FileLockError extends Error {}

export type FileLockOwner = LeafLockOwner;

/** pid 还活着吗（实现在 leafLock，第 95 批再导出，口径不变）。 */
export { isPidAlive } from "./leafLock.ts";

/**
 * 拿锁（阻塞重试到超时）；返回释放函数（只删自己的锁，幂等）。
 * name 是锁名，锁目录为 home 下 `.<name>.lock`；label 用于报错文案。
 */
export function acquireFileLock(
  home: string,
  name: string,
  opts: { timeoutMs?: number; staleMs?: number; label?: string } = {},
): () => void {
  try {
    return acquireLeafLock(resolveHome(home), name, opts);
  } catch (err) {
    if (err instanceof LeafLockError) throw new FileLockError(err.message);
    throw err;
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
  try {
    return await acquireLeafLockAsync(resolveHome(home), name, opts);
  } catch (err) {
    if (err instanceof LeafLockError) throw new FileLockError(err.message);
    throw err;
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
