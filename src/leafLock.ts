// src/leafLock.ts — 零 src 依赖的叶子目录锁（第 94 批建，
// 第 95 批 fileLock 改走本模块）。
//
// 为什么不直接用 fileLock.ts：fileLock 曾 import config.ts 的
// resolveHome，config 又拉 vault/keystore 一整串，且 vault 反过来
// import fileLock——fileLock 不是叶子。takeoverLedger 被 kanban
// 的启动守卫直接 import、须保持叶子（kanban → takeoverLedger →
// fileLock → config → vault → fileLock 成环且把整串拉进闭包），
// 故把目录锁实现抽到本模块：只依赖 node: 内置，任何叶子模块都
// 可 import 不成环。第 95 批 fileLock 内部实现委托本模块（只在
// fileLock 层做 resolveHome 兜底与 FileLockError 转换，
// isPidAlive / owner 形状亦由本模块导出、fileLock 再导出），
// 重复实现删除，公开 API/口径逐字不变。
//
// 语义与 fileLock.acquireFileLock / takeoverLedger 第 90 批自带
// 锁逐字一致：目录即锁（mkdir 原子创建，EEXIST 即已被占），锁
// 目录 `.<name>.lock` 内放 owner.json（pid + 建锁时间 + 随机
// token）；stale 回收与释放都走 rename 抢占后校验 owner 再删，
// 误抢新锁 rename 回去（原位被第三者占用的毫秒级三方竞态残余
// 同 fileLock，写明不假装不存在）；拿不到锁有界等待后超时抛
// LeafLockError fail-closed，不静默等、不假装成功。读侧不加锁
// （rename 原子写读不到撕裂）。
//
// 与 fileLock 的唯一差别：baseDir 原样使用、不做 resolveHome
// 兜底——叶子调用方（如 takeoverLedger）历来传显式 home 并在
// 其下建锁，迁移前后锁位置必须逐字不变；传空串/相对路径的
// 行为也与迁移前一致，不借迁移悄悄改口径。fileLock 的
// resolveHome 兜底留在 fileLock 层（第 95 批起直 import 零
// 依赖的 version.ts，不再经 config 拉 vault 整串）。
import {
  closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import {
  lstat as lstatAsync, mkdir as mkdirAsync, open as openAsync,
  readFile as readFileAsync, rename as renameAsync, rm as rmAsync,
  stat as statAsync, writeFile as writeFileAsync,
} from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export class LeafLockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LeafLockError";
  }
}

export interface LeafLockOptions {
  timeoutMs?: number;
  staleMs?: number;
  /** 报错文案里的锁名（如「接管账本」）；不给时用 name。 */
  label?: string;
}

/** 锁 owner.json 形状（第 95 批导出，fileLock 以 FileLockOwner 再导出）。 */
export interface LeafLockOwner { pid: number; createdAt: number; token: string }

const DEFAULT_STALE_MS = 30_000;
const DEFAULT_TIMEOUT_MS = 10_000;
const RETRY_MS = 10;

/** rename 瞬时占用重试（440）。第 484 批：重试耗尽仍为可重试码
 * （目标被 async 合并 fsync 句柄/杀毒软件长占，同步版阻塞等待
 * 还堵死事件循环、句柄续体跑不了，1.55s 预算必然耗尽）时，普通
 * 文件做原地覆盖兜底：读 from、截断写 to、fsync to、删 from。
 * 兜底放弃原子性（读者可能看到半截），只在 rename 长占时保数据
 * 不丢；正常路径仍是原子 rename。from/to 任一是目录（锁 rename）
 * 或符号链接不兜底、原样抛原错误；非可重试码不兜底；兜底本身
 * 失败也抛原 rename 错误，不掩盖。opts 仅供测试注入。 */
const RETRY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
function rmDirSync(d: string): void { try { rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } }
async function rmDirAsync(d: string): Promise<void> { try { await rmAsync(d, { recursive: true, force: true }); } catch { /* ignore */ } }
function sleepSync(ms: number): void { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
export interface RenameRetrySyncOptions {
  retries?: number;
  renameSyncImpl?: (from: string, to: string) => void;
}
export interface RenameRetryAsyncOptions {
  retries?: number;
  renameAsyncImpl?: (from: string, to: string) => Promise<void>;
}
function retryLimit(retries: number | undefined): number {
  return typeof retries === "number" && Number.isFinite(retries) && retries >= 0
    ? Math.floor(retries) : 20;
}
function copyOverwriteSync(from: string, to: string): void {
  const fromStat = lstatSync(from);
  if (!fromStat.isFile()) throw new Error("rename 兜底只适用于普通文件");
  try {
    if (!lstatSync(to).isFile()) throw new Error("rename 兜底只适用于普通文件");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
  }
  const data = readFileSync(from);
  const fd = openSync(to, "w", fromStat.mode);
  try { writeFileSync(fd, data); fsyncSync(fd); } finally { closeSync(fd); }
  rmSync(from, { force: true });
}
async function copyOverwriteAsync(from: string, to: string): Promise<void> {
  const fromStat = await lstatAsync(from);
  if (!fromStat.isFile()) throw new Error("rename 兜底只适用于普通文件");
  try {
    if (!(await lstatAsync(to)).isFile()) throw new Error("rename 兜底只适用于普通文件");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
  }
  const data = await readFileAsync(from);
  const fh = await openAsync(to, "w", fromStat.mode);
  try { await fh.writeFile(data); await fh.sync(); } finally { await fh.close(); }
  await rmAsync(from, { force: true });
}
export function renameRetrySync(from: string, to: string, opts: RenameRetrySyncOptions = {}): void {
  const doRename = opts.renameSyncImpl ?? renameSync;
  const limit = retryLimit(opts.retries);
  for (let i = 0; ; i++) {
    try { doRename(from, to); return; } catch (err) {
      if (!RETRY_CODES.has((err as NodeJS.ErrnoException)?.code ?? "")) throw err;
      if (i >= limit) {
        try { copyOverwriteSync(from, to); return; } catch { throw err; }
      }
      sleepSync(Math.min(10 * (i + 1), 100));
    }
  }
}
export async function renameRetryAsync(
  from: string, to: string, opts: RenameRetryAsyncOptions = {},
): Promise<void> {
  const doRename = opts.renameAsyncImpl ?? renameAsync;
  const limit = retryLimit(opts.retries);
  for (let i = 0; ; i++) {
    try { await doRename(from, to); return; } catch (err) {
      if (!RETRY_CODES.has((err as NodeJS.ErrnoException)?.code ?? "")) throw err;
      if (i >= limit) {
        try { await copyOverwriteAsync(from, to); return; } catch { throw err; }
      }
      await new Promise((r) => setTimeout(r, Math.min(10 * (i + 1), 100)));
    }
  }
}

function normalizeOpts(name: string, opts: LeafLockOptions): { timeoutMs: number; staleMs: number; label: string } {
  return {
    timeoutMs: typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? Math.floor(opts.timeoutMs)
      : DEFAULT_TIMEOUT_MS,
    staleMs: typeof opts.staleMs === "number" && opts.staleMs > 0 ? opts.staleMs : DEFAULT_STALE_MS,
    label: opts.label ?? name,
  };
}

function lockTimeoutError(name: string, label: string, timeoutMs: number): LeafLockError {
  return new LeafLockError(
    `${label}正被另一进程占用（.${name}.lock），${timeoutMs / 1000} 秒内没拿到锁；稍后重试，不要手动删锁目录（stale 锁会自动回收）。`,
  );
}

/** pid 还活着吗：ESRCH = 死了；EPERM = 活着但没权限；其他按活着算（保守）。
 * 第 95 批导出，fileLock 再导出同名函数，调用方导入路径不变。 */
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

function parseLockOwner(raw: string): LeafLockOwner | null {
  try {
    const parsed = JSON.parse(raw) as Partial<LeafLockOwner>;
    if (typeof parsed.pid !== "number" || typeof parsed.createdAt !== "number") return null;
    return { pid: parsed.pid, createdAt: parsed.createdAt, token: typeof parsed.token === "string" ? parsed.token : "" };
  } catch {
    return null;
  }
}

function lockIsStale(owner: LeafLockOwner | null, ageMs: number, staleMs: number): boolean {
  return (owner !== null && (!isPidAlive(owner.pid) || Date.now() - owner.createdAt > staleMs)) ||
    (owner === null && ageMs > staleMs);
}

function readLockOwnerSync(dir: string): LeafLockOwner | null {
  try {
    return parseLockOwner(readFileSync(join(dir, "owner.json"), "utf-8"));
  } catch {
    return null;
  }
}

function lockAgeMsSync(dir: string, owner: LeafLockOwner | null): number {
  if (owner) return Date.now() - owner.createdAt;
  try {
    return Date.now() - statSync(dir).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * 拿锁（阻塞重试到超时）；返回释放函数（只删自己的锁，幂等）。
 * name 是锁名，锁目录为 baseDir 下 `.<name>.lock`；label 用于报错文案。
 */
export function acquireLeafLock(baseDir: string, name: string, opts: LeafLockOptions = {}): () => void {
  const { timeoutMs, staleMs, label } = normalizeOpts(name, opts);
  mkdirSync(baseDir, { recursive: true });
  const dir = join(baseDir, `.${name}.lock`);
  const me: LeafLockOwner = { pid: process.pid, createdAt: Date.now(), token: randomBytes(6).toString("hex") };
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
          renameRetrySync(dir, grave);
        } catch { const cur = readLockOwnerSync(dir); if (cur?.pid === me.pid && cur?.token === me.token) rmDirSync(dir); return; }
        const cur = readLockOwnerSync(grave);
        if (cur && cur.pid === me.pid && cur.token === me.token) {
          rmDirSync(grave);
        } else {
          // 抢到的是别人的锁（自己的已被 stale 回收）：放回去。
          try { renameRetrySync(grave, dir); } catch {
            rmDirSync(grave);
          }
        }
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code ?? "";
      // Windows mkdir 占用偶报 EPERM/EACCES，按占用处理。
      if (code !== "EEXIST" && code !== "EPERM" && code !== "EACCES") throw err;
      const owner = readLockOwnerSync(dir);
      if (lockIsStale(owner, lockAgeMsSync(dir, owner), staleMs)) {
        // rename 抢占 stale 锁：抢到才校验删除，抢不到说明别人先动手、重走循环。
        const grave = `${dir}.stale-${process.pid}-${randomBytes(4).toString("hex")}`;
        try {
          renameRetrySync(dir, grave);
        } catch { const cur = readLockOwnerSync(dir); if (lockIsStale(cur, lockAgeMsSync(dir, cur), staleMs)) rmDirSync(dir); continue; }
        const cur = readLockOwnerSync(grave);
        if (lockIsStale(cur, lockAgeMsSync(grave, cur), staleMs)) {
          rmDirSync(grave);
        } else {
          // 误抢了新锁：放回去（原位被占的极端竞态只能删，见文件头边界）。
          try { renameRetrySync(grave, dir); } catch {
            rmDirSync(grave);
          }
        }
        continue;
      }
      if (Date.now() > deadline) throw lockTimeoutError(name, label, timeoutMs);
      sleepSync(RETRY_MS);
    }
  }
}

async function readLockOwnerAsync(dir: string): Promise<LeafLockOwner | null> {
  try {
    return parseLockOwner(await readFileAsync(join(dir, "owner.json"), "utf-8"));
  } catch {
    return null;
  }
}

async function lockAgeMsAsync(dir: string, owner: LeafLockOwner | null): Promise<number> {
  if (owner) return Date.now() - owner.createdAt;
  try {
    return Date.now() - (await statAsync(dir)).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * 拿锁（async 版）：与 acquireLeafLock 同一把目录锁，owner/stale/
 * 超时口径与报错文案逐字一致；等待走定时器轮询，不阻塞事件
 * 循环。返回 async 释放函数（只删自己的锁，幂等）。
 */
export async function acquireLeafLockAsync(
  baseDir: string,
  name: string,
  opts: LeafLockOptions = {},
): Promise<() => Promise<void>> {
  const { timeoutMs, staleMs, label } = normalizeOpts(name, opts);
  await mkdirAsync(baseDir, { recursive: true });
  const dir = join(baseDir, `.${name}.lock`);
  const me: LeafLockOwner = { pid: process.pid, createdAt: Date.now(), token: randomBytes(6).toString("hex") };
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
          await renameRetryAsync(dir, grave);
        } catch { const cur = await readLockOwnerAsync(dir); if (cur?.pid === me.pid && cur?.token === me.token) await rmDirAsync(dir); return; }
        const cur = await readLockOwnerAsync(grave);
        if (cur && cur.pid === me.pid && cur.token === me.token) {
          await rmDirAsync(grave);
        } else {
          // 抢到的是别人的锁（自己的已被 stale 回收）：放回去。
          try { await renameRetryAsync(grave, dir); } catch {
            await rmDirAsync(grave);
          }
        }
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code ?? "";
      if (code !== "EEXIST" && code !== "EPERM" && code !== "EACCES") throw err;
      const owner = await readLockOwnerAsync(dir);
      if (lockIsStale(owner, await lockAgeMsAsync(dir, owner), staleMs)) {
        // rename 抢占 stale 锁：抢到才校验删除，抢不到说明别人先动手、重走循环。
        const grave = `${dir}.stale-${process.pid}-${randomBytes(4).toString("hex")}`;
        try {
          await renameRetryAsync(dir, grave);
        } catch { const cur = await readLockOwnerAsync(dir); if (lockIsStale(cur, await lockAgeMsAsync(dir, cur), staleMs)) await rmDirAsync(dir); continue; }
        const cur = await readLockOwnerAsync(grave);
        if (lockIsStale(cur, await lockAgeMsAsync(grave, cur), staleMs)) {
          await rmDirAsync(grave);
        } else {
          // 误抢了新锁：放回去（原位被占的极端竞态只能删，见文件头边界）。
          try { await renameRetryAsync(grave, dir); } catch {
            await rmDirAsync(grave);
          }
        }
        continue;
      }
      if (Date.now() > deadline) throw lockTimeoutError(name, label, timeoutMs);
      await new Promise((r) => setTimeout(r, RETRY_MS));
    }
  }
}
