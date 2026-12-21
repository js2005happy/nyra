// src/fsyncCoalesce.ts — 追加写路径的 fsync 合并（第 16 批）。
//
// 背景：会话增量追加、cron 事故账这类 append-only 文件，每追加一行就
// fsync 一次，在慢盘上一次约 20ms，长会话 400 轮保存 / 事故账 505 条
// 就是 8–10 秒（实测 400 次 append+fsync 8033ms，去掉 fsync 4ms；
// fdatasync 也要 6842ms，换同步方式救不了）。
//
// 口径：数据照常 writeSync 立刻落进页缓存——同机读者立刻看得到，
// 进程崩溃不丢；fsync 合并到 250ms 窗口内只做一次（group commit
// 同款做法），窗口内多次追加共用一次刷盘。代价写明：整机断电 /
// 内核崩溃时，最近一个窗口（≤250ms）内追加的行可能丢；读取端
// 本来就跳过半行/坏行（loadSession、listCronIncidents），丢尾行
// 不破坏整份。原子整写（tmp+fsync+rename）不走这里，仍逐次 fsync。
// 进程正常退出前 beforeExit 把待刷的全部刷掉；定时器 unref，
// 不拖住短命 CLI 进程。
//
// 第 94 批：补 async 登记/刷盘面。登记本身只是排定时器、无同步 IO，
// 真正阻塞事件循环的是窗口到期/flush 时的 fsyncSync（慢盘约 20ms）。
// async 面（scheduleCoalescedFsyncAsync/flushCoalescedFsyncAsync）
// 刷盘走 fs/promises，合并窗口（250ms）、断电最多丢一个窗口的口径
// 与同步版逐字一致；差别只在失败明示：同步版刷不到不报错，async 面
// 真刷盘失败（权限/IO 等）一律 reject/抛错、绝不假报刷盘成功，
// fire-and-forget 调用方另有 stderr 警告。唯一例外与同步版同口径：
// ENOENT（文件/目录已被删、改名或轮转接管）无可刷对象，视为已处置
// 不报错——否则运行目录清理/账本轮转会在窗口内刷出误报警告。sync/async 登记共用同一待刷表：同一文件窗口内只刷一次，
// 任一登记方是 async 则到期走 async 刷盘（同步登记方本就不等结果，
// beforeExit 仍同步兜底刷全部，退出耐久口径不变）。
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, rmSync, statSync, writeSync } from "node:fs";
import {
  chmod as chmodAsync, mkdir as mkdirAsync, open as openAsync,
  rm as rmAsync, stat as statAsync,
} from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { scrubSecretText } from "./secretScrub.ts";
import { renameRetrySync, renameRetryAsync } from "./leafLock.ts";

export const FSYNC_COALESCE_MS = 250;


interface PendingFsync {
  path: string;
  timer: ReturnType<typeof setTimeout>;
  /** 到期走 async 刷盘（任一登记方用了 async 面即为 true，只升不降）。 */
  asyncFlush: boolean;
  /** 有 async 登记方在等/可能在等结果：失败须明示（reject + 警告）。 */
  asyncRequested: boolean;
  settled: boolean;
  promise: Promise<void>;
  resolve: () => void;
  reject: (err: unknown) => void;
}

const pending = new Map<string, PendingFsync>();
/** async 刷盘进行中的待刷项：pendingCount 计入，flush 可汇合等待。 */
const inFlight = new Set<PendingFsync>();
let exitHookInstalled = false;

/** 同步刷一个文件；返回错误（null=刷成），抛不抛由调用面决定。 */
function fsyncPathSync(path: string): unknown {
  try {
    // 目录不是可刷的追加文件：Windows 打开目录句柄 + Flush 可能假成功，
    // 必须明示失败（EISDIR 口径），不许假报刷盘成功。ENOENT 原样上抛，
    // 由 settle 按已处置口径处理。
    if (statSync(path).isDirectory()) {
      const err = new Error(`EISDIR: illegal operation on a directory, fsync '${path}'`) as NodeJS.ErrnoException;
      err.code = "EISDIR";
      return err;
    }
    const fd = openSync(path, "a", 0o600);
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    return null;
  } catch (err) {
    return err;
  }
}

/** async 刷一个文件（fs/promises，不阻塞事件循环）；失败抛错不吞。 */
async function fsyncPathAsync(path: string): Promise<void> {
  if ((await statAsync(path)).isDirectory()) {
    const err = new Error(`EISDIR: illegal operation on a directory, fsync '${path}'`) as NodeJS.ErrnoException;
    err.code = "EISDIR";
    throw err;
  }
  const fh = await openAsync(path, "a", 0o600);
  try {
    await fh.sync();
  } finally {
    await fh.close();
  }
}

function warnCoalescedFsyncFailure(path: string, err: unknown): void {
  const detail = err instanceof Error ? err.message : String(err);
  process.stderr.write(scrubSecretText(
    `合并 fsync 刷盘失败（${basename(path)}）：${detail}；最近一个窗口内的追加可能未落盘，请检查目录权限。\n`,
  ));
}

function settleResolve(entry: PendingFsync): void {
  if (entry.settled) return;
  entry.settled = true;
  entry.resolve();
}

function settleReject(entry: PendingFsync, err: unknown, warn: boolean): void {
  if (entry.settled) return;
  entry.settled = true;
  if (warn && entry.asyncRequested) warnCoalescedFsyncFailure(entry.path, err);
  entry.reject(err);
}

/** 按刷盘结果 settle：ENOENT 无可刷对象、与同步版同口径视为已处置。 */
function settleFromError(entry: PendingFsync, err: unknown, warn: boolean): void {
  if ((err as NodeJS.ErrnoException)?.code === "ENOENT") settleResolve(entry);
  else settleReject(entry, err, warn);
}

/**
 * 启动一项 async 刷盘并返回其结果 promise。warnOnFailure=false 只给
 * flushCoalescedFsyncAsync 用（失败抛给调用方明示，不再重复警告）；
 * 定时器到期刷盘为 true，fire-and-forget 登记方靠 stderr 警告明示。
 */
function startAsyncFlush(entry: PendingFsync, warnOnFailure: boolean): Promise<void> {
  inFlight.add(entry);
  void (async () => {
    try {
      await fsyncPathAsync(entry.path);
      settleResolve(entry);
    } catch (err) {
      // 同步 flush/beforeExit 可能已先刷成并 settle，这里不再误报。
      settleFromError(entry, err, warnOnFailure);
    } finally {
      inFlight.delete(entry);
    }
  })();
  return entry.promise;
}

function createEntry(path: string, asyncFlush: boolean): PendingFsync {
  let resolve!: () => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  // 登记方可以 fire-and-forget 不 await：预挂 catch 防 unhandled
  // rejection 崩进程；真正 await 的调用方仍照常收到 reject。
  promise.catch(() => { /* 失败明示走 await 的 reject / stderr 警告 */ });
  const entry: PendingFsync = {
    path,
    timer: setTimeout(() => {
      pending.delete(path);
      if (entry.asyncFlush) {
        startAsyncFlush(entry, true);
      } else {
        const err = fsyncPathSync(path);
        if (err === null) settleResolve(entry);
        else settleFromError(entry, err, true);
      }
    }, FSYNC_COALESCE_MS),
    asyncFlush,
    asyncRequested: asyncFlush,
    settled: false,
    promise,
    resolve,
    reject,
  };
  entry.timer.unref?.();
  pending.set(path, entry);
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.once("beforeExit", () => flushCoalescedFsync());
  }
  return entry;
}

/** 追加写完后调：窗口内同一文件只排一次 fsync。 */
export function scheduleCoalescedFsync(path: string): void {
  if (pending.has(path)) return;
  createEntry(path, false);
}

/**
 * scheduleCoalescedFsync 的 async 等价（第 94 批）：登记口径与合并
 * 窗口同同步版，刷盘走 fs/promises 不阻塞事件循环。返回的 promise
 * 在本次合并刷盘真正完成后 resolve、刷盘失败时 reject（不假成功）；
 * 调用方可以不 await（fire-and-forget，失败改走 stderr 警告明示），
 * await 则等于等一个窗口换耐久确认。刷盘已在进行中时新登记另排
 * 一个窗口——进行中的 fsync 不保证覆盖刚追加的行，不许搭便车。
 */
export function scheduleCoalescedFsyncAsync(path: string): Promise<void> {
  const existing = pending.get(path);
  if (existing) {
    existing.asyncFlush = true;
    existing.asyncRequested = true;
    return existing.promise;
  }
  return createEntry(path, true).promise;
}

/**
 * 立刻刷掉待刷的 fsync（给路径只刷那个，不给刷全部）；返回刷了几个
 * 文件。同步版历史口径保留：刷不到不报错、计数照常；但 async 登记
 * 方等的 promise 按真实结果 resolve/reject，不假成功。async 刷盘
 * 进行中的项一并同步刷（beforeExit 兜底靠这条），其 async 结果
 * 随后到达时不再重复 settle/误报。
 */
export function flushCoalescedFsync(path?: string): number {
  const flushedPaths = new Set<string>();
  for (const entry of [...pending.values()]) {
    if (path !== undefined && entry.path !== path) continue;
    clearTimeout(entry.timer);
    pending.delete(entry.path);
    const err = fsyncPathSync(entry.path);
    if (err === null) settleResolve(entry);
    else settleFromError(entry, err, true);
    flushedPaths.add(entry.path);
  }
  for (const entry of [...inFlight]) {
    if (path !== undefined && entry.path !== path) continue;
    if (entry.settled) continue;
    const err = fsyncPathSync(entry.path);
    if (err === null) settleResolve(entry);
    else settleFromError(entry, err, true);
    flushedPaths.add(entry.path);
  }
  return flushedPaths.size;
}

/**
 * flushCoalescedFsync 的 async 等价（第 94 批）：立刻 async 刷掉待
 * 刷项（给路径只刷那个，不给刷全部），刷盘进行中的项汇合等待其
 * 真实结果；返回真正刷成的文件数（ENOENT 无可刷对象按同步版口径
 * 计已处置）。任一真失败抛 AggregateError 明示（含每个失败的底层
 * 错误），成功数不冒充全成——失败即抛、不回计数。
 */
export async function flushCoalescedFsyncAsync(path?: string): Promise<number> {
  const entries: PendingFsync[] = [];
  for (const entry of [...pending.values()]) {
    if (path !== undefined && entry.path !== path) continue;
    clearTimeout(entry.timer);
    pending.delete(entry.path);
    entries.push(entry);
  }
  for (const entry of [...inFlight]) {
    if (path !== undefined && entry.path !== path) continue;
    if (!entries.includes(entry)) entries.push(entry);
  }
  const results = await Promise.allSettled(entries.map((entry) =>
    inFlight.has(entry) ? entry.promise : startAsyncFlush(entry, false)));
  const flushedPaths = new Set<string>();
  const failures: unknown[] = [];
  results.forEach((result, i) => {
    if (result.status === "fulfilled") flushedPaths.add(entries[i]!.path);
    else failures.push(result.reason);
  });
  if (failures.length > 0) {
    throw new AggregateError(
      failures,
      `合并 fsync 刷盘失败（${failures.length} 项）：最近一个窗口内的追加可能未落盘`,
    );
  }
  return flushedPaths.size;
}

/** 待刷项数（含 async 刷盘进行中；测试/诊断用）。 */
export function pendingCoalescedFsyncCount(): number {
  return pending.size + inFlight.size;
}

/**
 * 整写耐久档位（第 37 批统一口径，清单见 docs/governance.md「落盘口径」）：
 * - "sync"：tmp 写完先 fsync 再 rename——安全/授权/裁决状态与低频用户
 *   配置，丢一版的后果（放宽权限、丢审批、丢会话）远大于一次刷盘成本。
 * - "coalesced"：rename 后进 250ms 合并窗口——高频进度/检查点/可重建
 *   缓存，断电最多丢一个窗口，读者立刻可见、进程崩溃不丢。
 * - "none"：不刷盘——纯缓存且明确可重建才许用，须在调用处写明重建路径。
 * 新整写必须选档，不许再各写一份 tmp+rename 且不表态。
 */
export type WriteDurability = "sync" | "coalesced" | "none";

/**
 * 原子整写（同目录 tmp + rename），耐久按档位。tmp 名只取 basename
 * （Windows 路径教训同 memory.ts atomicTmpPath）。mode 缺省 0o600，
 * rename 后再 chmod 一次收紧既有宽权限文件（失败忽略，Windows 无
 * POSIX 权限位）；dirMode 给了才带 mode 建目录。
 */
export function atomicWriteFileSync(
  path: string,
  data: string | Buffer,
  opts: { durability?: WriteDurability; mode?: number | null; dirMode?: number; chmodAfter?: boolean } = {},
): void {
  const durability = opts.durability ?? "sync";
  // mode 缺省 0o600；显式给数 = 精确权限位（rename 前 chmod 到位，不被
  // umask 吃掉）；给 null = 不收紧，走创建默认（用户文件新写用）。
  const mode = opts.mode === undefined ? 0o600 : opts.mode;
  const dir = dirname(path);
  mkdirSync(dir, opts.dirMode === undefined ? { recursive: true } : { recursive: true, mode: opts.dirMode });
  // 第 47 批：tmp 用 "wx" 排他创建——"w" 会跟随预置的同名符号链接把
  // 内容写到链接目标（同机攻击者可预埋链接），wx 撞名直接 EEXIST，
  // 换个随机名重试（上限 8 次，撞满说明目录里全是预埋文件，抛错）。
  let tmp = "";
  let fd = -1;
  for (let attempt = 0; attempt < 8; attempt++) {
    tmp = join(dir, `.${basename(path)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
    try {
      fd = openSync(tmp, "wx", mode ?? 0o666);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST" || attempt === 7) throw err;
    }
  }
  try {
    if (typeof data === "string") writeSync(fd, data, null, "utf-8");
    else writeSync(fd, data);
    if (durability === "sync") fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  if (mode !== null) {
    try { chmodSync(tmp, mode); } catch { /* Windows 没有 POSIX 权限位 */ }
  }
  try {
    renameRetrySync(tmp, path);
  } catch (err) {
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
  if (mode !== null && opts.chmodAfter !== false) {
    try { chmodSync(path, mode); } catch { /* Windows 没有 POSIX 权限位 */ }
  }
  if (durability === "coalesced") scheduleCoalescedFsync(path);
}

/**
 * atomicWriteFileSync 的 async 等价（第 95 批）：同目录 wx 随机 tmp +
 * rename，耐久档/mode/dirMode/chmodAfter 口径与同步版逐字一致，
 * IO 走 fs/promises 不阻塞事件循环。coalesced 档登记走 async 面
 * （失败明示口径见 scheduleCoalescedFsyncAsync；本函数不 await
 * 刷盘窗口，与同步版登记即返回同口径，刷盘失败由 async 面警告）。
 */
export async function atomicWriteFileAsync(
  path: string,
  data: string | Buffer,
  opts: { durability?: WriteDurability; mode?: number | null; dirMode?: number; chmodAfter?: boolean } = {},
): Promise<void> {
  const durability = opts.durability ?? "sync";
  const mode = opts.mode === undefined ? 0o600 : opts.mode;
  const dir = dirname(path);
  await mkdirAsync(dir, opts.dirMode === undefined ? { recursive: true } : { recursive: true, mode: opts.dirMode });
  let tmp = "";
  let fh: Awaited<ReturnType<typeof openAsync>> | null = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    tmp = join(dir, `.${basename(path)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
    try {
      fh = await openAsync(tmp, "wx", mode ?? 0o666);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST" || attempt === 7) throw err;
    }
  }
  try {
    if (typeof data === "string") await fh!.writeFile(data, "utf-8");
    else await fh!.writeFile(data);
    if (durability === "sync") await fh!.sync();
  } finally {
    await fh!.close();
  }
  if (mode !== null) {
    try { await chmodAsync(tmp, mode); } catch { /* Windows 没有 POSIX 权限位 */ }
  }
  try {
    await renameRetryAsync(tmp, path);
  } catch (err) {
    try { await rmAsync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
  if (mode !== null && opts.chmodAfter !== false) {
    try { await chmodAsync(path, mode); } catch { /* Windows 没有 POSIX 权限位 */ }
  }
  if (durability === "coalesced") void scheduleCoalescedFsyncAsync(path).catch(() => { /* async 面已明示 */ });
}
