// src/takeoverLedger.ts — 接管账本（缺口 50）。叶子模块：只依赖
// node: 内置与零 src 依赖的 leafLock/pathGuard，kanban 启动守卫
// 读它不成环；业务/CLI 在 botTakeover。账本 takeovers.json 原子
// 写 0600，损坏先备份再抛错不静默重建；审计不记密码/验证码/支付
// 原文（did/resumeFrom 先打码）。90 批 Async 双生+共用目录锁
// .takeover-ledger.lock（拿不到锁 TakeoverLockError fail-closed，
// 读侧不加锁）；94 批锁迁 leafLock（名/标签/超时/文案逐字不变，
// LeafLockError 边界转换）；95 批损坏备份指纹复检（fd 读绑定
// inode+sha256，误抢硬链接无覆盖恢复、恢复不了明示保留）；
// 96 批备份整段进锁（ALS 识别已持锁、锁外短超时明示重试）+
// lstat 链接身份（符号链接不 rename、复制字节备份明示，悬空
// 链接不当空账本）。110 批 held 键 canonicalPathKey 别名同键。
// 残余：锁外读者 rename→恢复极小窗口可能读空，登记不假装消除。
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync, existsSync, fsyncSync, fstatSync, linkSync, lstatSync, openSync,
  readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeSync,
} from "node:fs";
import {
  access as accessAsync, link as linkAsync, lstat as lstatAsync, open as openAsync,
  readFile as readFileAsync, readlink as readlinkAsync, rm as rmAsync, stat as statAsync, symlink as symlinkAsync,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { LeafLockError, acquireLeafLock, acquireLeafLockAsync, renameRetryAsync, renameRetrySync } from "./leafLock.ts";
import { canonicalPathKey } from "./pathGuard.ts"; // 110：held 键别名同键（pathGuard 只引 node 内置）

export const TAKEOVERS_FILE = "takeovers.json";

// 接管账本锁名/标签/超时（第 96 批上移：损坏备份段也要拿同一把锁，
// 定义须在备份函数之前；锁名/标签/10 秒超时/30 秒 stale 口径不变）。
const TAKEOVER_LOCK_NAME = "takeover-ledger";
const TAKEOVER_LOCK_LABEL = "接管账本";
const TAKEOVER_LOCK_TIMEOUT_MS = 10_000;
const TAKEOVER_LOCK_STALE_MS = 30_000;
/** 损坏备份拿锁的短超时（第 96 批）：写者临界区通常毫秒级，2 秒
 * 拿不到就明示重试，绝不在写者临界区内 rename，也不让只读路径
 * 为备份久等整段锁超时。 */
const TAKEOVER_CORRUPT_BACKUP_LOCK_TIMEOUT_MS = 2_000;

/** 本进程当前执行上下文已持的接管锁 home 集合（第 96 批）：
 * withTakeoverLedgerLock/Async 写入，损坏备份据此识别「已在锁内」
 * 不重复拿锁；其他并发任务不在同一上下文、照常拿锁互斥。 */
const heldTakeoverLocks = new AsyncLocalStorage<ReadonlySet<string>>();
const NO_HELD_TAKEOVER_LOCKS: ReadonlySet<string> = new Set();
function heldTakeoverLockHomes(): ReadonlySet<string> {
  return heldTakeoverLocks.getStore() ?? NO_HELD_TAKEOVER_LOCKS;
}

/** 接管状态：active（Bot 已暂停，人正在操作）/ handed_back（已交还给 Bot）。 */
export type TakeoverStatus = "active" | "handed_back";

export interface TakeoverRecord {
  id: string;
  computerId: string;
  /** 电脑挂在哪台 Soul 身份下（与 BotComputer.agent 同一命名空间）。 */
  agent: string;
  /** 谁接管的（机主是 owner，别人须是信任圈成员）。 */
  takenBy: string;
  /** 为什么接管（--reason；没给时记“未说明原因”）。 */
  reason: string;
  at: string;
  status: TakeoverStatus;
  /** 接管时暂停的任务板任务 id（交还时只恢复这些，恢复后回 queued）。 */
  pausedTaskIds: string[];
  handedBackAt: string | null;
  handedBackBy: string | null;
  /** 接管期间做了什么（已打码，原文不留存；没填时为 null）。 */
  did: string | null;
  /** Bot 从哪一步继续（已打码；没填时为 null）。 */
  resumeFrom: string | null;
  /** 交还时恢复的任务 id（暂停时记的任务里，交还那一刻仍是 paused 的才恢复）。 */
  resumedTaskIds: string[];
}

export interface TakeoverLedger {
  version: 1;
  takeovers: TakeoverRecord[];
}

export function takeoverLedgerPath(home: string): string {
  return join(home, TAKEOVERS_FILE);
}

export function newTakeoverId(): string {
  return `tk_${randomBytes(6).toString("hex")}`;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function writeJsonAtomic(home: string, filename: string, data: string): void {
  const path = join(home, filename);
  const dir = home;
  const tmp = join(dir, `.${filename}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, data, null, "utf-8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameRetrySync(tmp, path);
  } catch (err) {
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

async function writeJsonAtomicAsync(home: string, filename: string, data: string): Promise<void> {
  const path = join(home, filename);
  const tmp = join(home, `.${filename}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  const fh = await openAsync(tmp, "w", 0o600);
  try {
    await fh.writeFile(data, "utf-8");
    await fh.sync();
  } finally {
    await fh.close();
  }
  try {
    await renameRetryAsync(tmp, path);
  } catch (err) {
    try { await rmAsync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

/** 结构不对标记：不备份、原样抛（口径同旧版）。 */
class StructureTakeoverLedger extends Error {}

/** 解接管账本文本（同步/async 共用核心）：结构不对文案逐字同旧版；
 * JSON 解析失败原样上抛，调用方走指纹复检备份后拼损坏文案。 */
function decodeTakeoverLedger(text: string): TakeoverLedger {
  const parsed: unknown = JSON.parse(text);
  if (!isPlainObject(parsed) || !Array.isArray(parsed["takeovers"])) {
    throw new StructureTakeoverLedger(`${TAKEOVERS_FILE} 结构不对（须含 takeovers 列表）`);
  }
  return { version: 1, takeovers: parsed["takeovers"] as TakeoverRecord[] };
}

/**
 * 账本文件指纹（第 95 批，仿第 94 批 handoverContract 契约）：
 * 损坏备份前/后比对，防 rename 误伤并发写者的新账本。
 * dev/ino/mtimeMs/ctimeMs/size 来自打开的 fd（fstat 与读到的
 * 字节同属一个 inode，指纹与内容绑定，不再有「先 stat 后
 * read、中间被换」指纹对不上内容的窗口）；hash 是读到字节的
 * sha256（读失败时为 null，备份验证回落到指纹比对）。仅测试
 * 用导出形状，生产调用方不要构造。
 */
export interface TakeoverLedgerSnapshotForTests {
  dev: number;
  ino: number;
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  hash: string | null;
  /** lstat 链接身份（第 96 批）：linkTarget 非空 = 账本路径本身是
   * 符号链接（值为指向）；null = 不是链接；undefined = 旧测试
   * 构造指纹未带链接信息（复检时只挡「当前已成链接」一种）。 */
  linkDev?: number | null;
  linkIno?: number | null;
  linkTarget?: string | null;
}

type TakeoverSnapshot = TakeoverLedgerSnapshotForTests;

/** 路径本身的 lstat 身份（第 96 批）：与跟随目标的 stat 指纹分开，
 * 防 rename 移走链接冒充备份目标。读不到回 null（未知）。 */
interface TakeoverLinkIdentity {
  linkDev: number;
  linkIno: number;
  linkTarget: string | null;
}

function linkIdentitySync(path: string): TakeoverLinkIdentity | null {
  try {
    const st = lstatSync(path);
    return {
      linkDev: st.dev,
      linkIno: st.ino,
      linkTarget: st.isSymbolicLink() ? readlinkSync(path) : null,
    };
  } catch {
    return null;
  }
}

async function linkIdentityAsync(path: string): Promise<TakeoverLinkIdentity | null> {
  try {
    const st = await lstatAsync(path);
    return {
      linkDev: st.dev,
      linkIno: st.ino,
      linkTarget: st.isSymbolicLink() ? await readlinkAsync(path) : null,
    };
  } catch {
    return null;
  }
}

function snapshotFromStat(
  st: { dev: number; ino: number; mtimeMs: number; ctimeMs: number; size: number },
  hash: string | null,
  link?: TakeoverLinkIdentity,
): TakeoverSnapshot {
  return {
    dev: st.dev, ino: st.ino, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size, hash,
    ...(link ? { linkDev: link.linkDev, linkIno: link.linkIno, linkTarget: link.linkTarget } : {}),
  };
}

function takeoverSnapshotSync(path: string): TakeoverSnapshot | null {
  try {
    return snapshotFromStat(statSync(path), null, linkIdentitySync(path) ?? undefined);
  } catch {
    return null;
  }
}

async function takeoverSnapshotAsync(path: string): Promise<TakeoverSnapshot | null> {
  try {
    return snapshotFromStat(await statAsync(path), null, (await linkIdentityAsync(path)) ?? undefined);
  } catch {
    return null;
  }
}

// 时间戳容差（第 94 批实证）：粗粒度时间戳文件系统上，刚写完的
// 文件 ctime/mtime 可能在下一次 stat 时跳 1ms，精确比对会把没变
// 的账本误判「已被更新」。复检只是避免误碰的优化，权威判定是
// rename 后的内容哈希，故时间戳给 2ms 容差；dev/ino/size 仍
// 精确比对，原子写换 inode 必被检出、原地改写靠哈希检出。
function sameTimeMs(a: number, b: number): boolean {
  return Math.abs(a - b) <= 2;
}

function sameTakeoverSnapshot(a: TakeoverSnapshot | null, b: TakeoverSnapshot | null): boolean {
  if (a === null || b === null) return false;
  if (!(a.dev === b.dev && a.ino === b.ino && sameTimeMs(a.mtimeMs, b.mtimeMs) &&
    sameTimeMs(a.ctimeMs, b.ctimeMs) && a.size === b.size)) return false;
  // 链接身份（第 96 批）：任一侧已知是符号链接、另一侧不是（或
  // 未知），都算已变——读时是普通文件、复检时已成指向同一目标的
  // 链接，stat 指纹全等也绝不能 rename 链接。两侧都已知时再比
  // 链接自身的 dev/ino 与指向。
  if ((a.linkTarget === undefined && b.linkTarget) ||
    (b.linkTarget === undefined && a.linkTarget)) return false;
  if (a.linkTarget !== undefined && b.linkTarget !== undefined) {
    if (a.linkTarget !== b.linkTarget) return false;
    if (a.linkDev != null && b.linkDev != null &&
      (a.linkDev !== b.linkDev || a.linkIno !== b.linkIno)) return false;
  }
  return true;
}

function hashLedgerBytes(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** 损坏备份结果（第 95 批）：backed-up 已备份；changed 文件已被
 * 并发写者更新、未动新账本；stranded 误抢的新版本恢复时原位已被
 * 第三版占用，被移走的版本保留在 backup 未删、未覆盖新账本。 */
type CorruptBackupResult =
  | { status: "backed-up"; backup: string }
  | { status: "changed" }
  | { status: "stranded"; backup: string }
  | { status: "locked" }
  | { status: "symlink"; target: string };

/** 瞬态损坏收口标记（第 96 批守卫修复）：changed/locked 多为
 * 写者临界区/时间戳跳变等一过性竞态（全量负载下 2 秒短超时与
 * 2ms 时间戳容差都可能被墙钟拉长误伤），load 侧据此重读重试
 * 一次；stranded/symlink 是确定性状态，不重试。文案逐字不变。 */
class CorruptBackupTransientError extends Error {}

function corruptBackupChangedError(result: CorruptBackupResult, copyBackup?: string | null): Error {
  if (result.status === "stranded") {
    return new Error(
      `${TAKEOVERS_FILE} 在读取期间已被更新，请重试（竞态中被移走的版本保留在 ${result.backup}，未覆盖新账本）`,
    );
  }
  if (result.status === "locked") {
    return new CorruptBackupTransientError(`${TAKEOVERS_FILE} 正被另一进程写入，未动损坏账本，请稍后重试`);
  }
  if (result.status === "symlink") {
    return new Error(
      `${TAKEOVERS_FILE} 是符号链接（指向 ${result.target}），未移动链接、未动目标文件` +
      `${copyBackup ? `，读到的损坏内容已复制备份到 ${copyBackup}` : "，也未能复制备份"}` +
      `，请手动修复目标文件或移除链接后再试`,
    );
  }
  return new CorruptBackupTransientError(`${TAKEOVERS_FILE} 在读取期间已被更新，未备份新账本，请重试`);
}

function corruptBackupName(path: string): string {
  return `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 符号链接账本的损坏内容复制备份（第 96 批）：只复制读到的字节
 * （wx 0600 + fsync），链接与目标原样保留；写不进去回 null 明示。 */
function copyCorruptBytesSync(path: string, bytes: Buffer): string | null {
  const backup = corruptBackupName(path);
  let fd: number;
  try {
    fd = openSync(backup, "wx", 0o600);
  } catch {
    return null;
  }
  try {
    writeSync(fd, bytes);
    fsyncSync(fd);
  } catch {
    try { closeSync(fd); } catch { /* ignore */ }
    try { rmSync(backup, { force: true }); } catch { /* ignore */ }
    return null;
  }
  try { closeSync(fd); } catch { /* ignore */ }
  return backup;
}

/** copyCorruptBytesSync 的 async 等价（第 96 批）。 */
async function copyCorruptBytesAsync(path: string, bytes: Buffer): Promise<string | null> {
  const backup = corruptBackupName(path);
  let fh: Awaited<ReturnType<typeof openAsync>>;
  try {
    fh = await openAsync(backup, "wx", 0o600);
  } catch {
    return null;
  }
  try {
    await fh.writeFile(bytes);
    await fh.sync();
  } catch {
    try { await fh.close(); } catch { /* ignore */ }
    try { await rmAsync(backup, { force: true }); } catch { /* ignore */ }
    return null;
  }
  try { await fh.close(); } catch { /* ignore */ }
  return backup;
}

/** 非 backed-up 结果拼明示错误（同步）：符号链接时先复制备份读到
 * 的损坏字节（有才复制），其余状态文案同 corruptBackupChangedError。 */
function corruptBackupErrorSync(path: string, result: CorruptBackupResult, bytes?: Buffer): Error {
  const copy = result.status === "symlink" && bytes ? copyCorruptBytesSync(path, bytes) : null;
  return corruptBackupChangedError(result, copy);
}

/** corruptBackupErrorSync 的 async 等价（第 96 批）。 */
async function corruptBackupErrorAsync(
  path: string, result: CorruptBackupResult, bytes?: Buffer,
): Promise<Error> {
  const copy = result.status === "symlink" && bytes ? await copyCorruptBytesAsync(path, bytes) : null;
  return corruptBackupChangedError(result, copy);
}

function corruptTakeoverMessage(backup: string, err: unknown): string {
  return `${TAKEOVERS_FILE} 已损坏，已备份到 ${backup}，请检查后再试：${err instanceof Error ? err.message : String(err)}`;
}

/** rename 抢到手后验证抢到的就是读过的那份（第 95 批）：指纹比
 * dev/ino/size/mtimeMs（rename 会改 ctime，故不比 ctimeMs），
 * 有内容哈希时再比哈希——同 inode 原地改写、同大小同 mtime 的
 * 替换也检得出。验证不了（读不到备份等）按不一致算，宁可恢复
 * 重试也不把新账本当损坏备份扣下。 */
function verifyGrabbedSync(backup: string, snap: TakeoverSnapshot): boolean {
  // 抢到的是符号链接（第 96 批）：链接本身不是读过的账本文件，
  // stat 跟随目标全等也不算验证通过，交恢复段把链接原样放回。
  if (linkIdentitySync(backup)?.linkTarget) return false;
  const cur = takeoverSnapshotSync(backup);
  if (!cur) return false;
  if (cur.dev !== snap.dev || cur.ino !== snap.ino ||
    cur.size !== snap.size || !sameTimeMs(cur.mtimeMs, snap.mtimeMs)) return false;
  if (snap.hash !== null) {
    try {
      return hashLedgerBytes(readFileSync(backup)) === snap.hash;
    } catch {
      return false;
    }
  }
  return true;
}

/** verifyGrabbedSync 的 async 等价（第 95 批）。 */
async function verifyGrabbedAsync(backup: string, snap: TakeoverSnapshot): Promise<boolean> {
  if ((await linkIdentityAsync(backup))?.linkTarget) return false;
  const cur = await takeoverSnapshotAsync(backup);
  if (!cur) return false;
  if (cur.dev !== snap.dev || cur.ino !== snap.ino ||
    cur.size !== snap.size || !sameTimeMs(cur.mtimeMs, snap.mtimeMs)) return false;
  if (snap.hash !== null) {
    try {
      return hashLedgerBytes(await readFileAsync(backup)) === snap.hash;
    } catch {
      return false;
    }
  }
  return true;
}

/** 把误抢的新账本无覆盖放回原位（第 95 批）：link 原子创建、
 * 原位已被第三版占用时 EEXIST 失败绝不覆盖；link 不可用（文件
 * 系统不支持硬链接等）且原位仍空时才 rename 放回。放不回返回
 * false，调用方保留 backup 不删并明示路径。 */
function restoreGrabbedSync(path: string, backup: string): boolean {
  // 误抢的是符号链接（第 96 批）：按原指向重建链接放回原位
  // （symlink 创建本身原子无覆盖，原位被占 EEXIST 绝不覆盖）；
  // 硬链接链接本身在各平台语义不一，不走 linkSync。
  const link = linkIdentitySync(backup);
  if (link?.linkTarget) {
    try {
      symlinkSync(link.linkTarget, path);
    } catch {
      return false;
    }
    try { rmSync(backup, { force: true }); } catch { /* 原位已恢复，备份副本残留无害 */ }
    return true;
  }
  try {
    linkSync(backup, path);
  } catch {
    if (existsSync(path)) return false;
    try {
      renameRetrySync(backup, path);
      return true;
    } catch {
      return false;
    }
  }
  try { rmSync(backup, { force: true }); } catch { /* 原位已恢复，备份副本残留无害 */ }
  return true;
}

/** restoreGrabbedSync 的 async 等价（第 95 批）。 */
async function restoreGrabbedAsync(path: string, backup: string): Promise<boolean> {
  const link = await linkIdentityAsync(backup);
  if (link?.linkTarget) {
    try {
      await symlinkAsync(link.linkTarget, path);
    } catch {
      return false;
    }
    try { await rmAsync(backup, { force: true }); } catch { /* 原位已恢复，备份副本残留无害 */ }
    return true;
  }
  try {
    await linkAsync(backup, path);
  } catch {
    let occupied = true;
    try {
      await accessAsync(path);
    } catch {
      occupied = false;
    }
    if (occupied) return false;
    try {
      await renameRetryAsync(backup, path);
      return true;
    } catch {
      return false;
    }
  }
  try { await rmAsync(backup, { force: true }); } catch { /* 原位已恢复，备份副本残留无害 */ }
  return true;
}

/** 损坏备份（第 95 批指纹复检收口 rename 窗口，仿第 94 批）：
 * 1) rename 前指纹复检——已被并发写者换掉就不碰它；
 * 2) rename 抢占后验证抢到的确是读过的那份（指纹+内容哈希）；
 * 3) 误抢新账本（复检与 rename 之间被换）无覆盖恢复原位，
 *    恢复不了保留被移走版本并明示，绝不删、绝不覆盖更新版。
 * 第 96 批：调用方须已持接管锁（backupCorruptWithLockSync 保证，
 * 写者临界区与本段互斥）；当前路径是符号链接直接回 symlink
 * 绝不 rename 链接；rename 前最后一刻再复检一次收窄窗口。
 * 残余：误抢恢复的极小窗口内原位短暂缺失，锁外只读读者可能
 * 读到空账本（只影响该次只读/守卫判定；走锁写者已被互斥，
 * 不走锁的外部写者仍可能三方竞态 stranded 明示保留）。 */
function backupCorruptIfUnchangedSync(
  path: string,
  snap: TakeoverSnapshot | null,
  afterRenameForTests?: () => void,
): CorruptBackupResult {
  if (!snap) return { status: "changed" };
  const cur = takeoverSnapshotSync(path);
  if (!sameTakeoverSnapshot(snap, cur)) return { status: "changed" };
  if (cur?.linkTarget) return { status: "symlink", target: cur.linkTarget };
  const backup = corruptBackupName(path);
  const cur2 = takeoverSnapshotSync(path);
  if (!sameTakeoverSnapshot(snap, cur2)) return { status: "changed" };
  if (cur2?.linkTarget) return { status: "symlink", target: cur2.linkTarget };
  try {
    renameRetrySync(path, backup);
  } catch {
    return { status: "changed" };
  }
  afterRenameForTests?.();
  if (verifyGrabbedSync(backup, snap)) return { status: "backed-up", backup };
  return restoreGrabbedSync(path, backup) ? { status: "changed" } : { status: "stranded", backup };
}

/** 损坏备份入口（第 96 批）：整段在接管账本锁内跑。已在锁内
 * （ALS 识别，写者 load 损坏时）直接跑；锁外短超时拿同一把锁，
 * 拿不到回 locked 明示重试——绝不在写者临界区内 rename，也就
 * 不会误抢写者刚落盘的新账本、不会让写者在窗口内读空覆盖。
 * 符号链接不拿锁不动它（load 侧复制字节备份+明示）。 */
function backupCorruptWithLockSync(
  path: string,
  snap: TakeoverSnapshot | null,
  afterRenameForTests?: () => void,
): CorruptBackupResult {
  if (!snap) return { status: "changed" };
  if (snap.linkTarget) return { status: "symlink", target: snap.linkTarget };
  const preLink = linkIdentitySync(path);
  if (preLink?.linkTarget) return { status: "symlink", target: preLink.linkTarget };
  const home = dirname(path);
  if (heldTakeoverLockHomes().has(canonicalPathKey(home))) {
    return backupCorruptIfUnchangedSync(path, snap, afterRenameForTests);
  }
  let release: () => void;
  try {
    release = acquireLeafLock(home, TAKEOVER_LOCK_NAME, {
      label: TAKEOVER_LOCK_LABEL,
      timeoutMs: TAKEOVER_CORRUPT_BACKUP_LOCK_TIMEOUT_MS,
      staleMs: TAKEOVER_LOCK_STALE_MS,
    });
  } catch (err) {
    return err instanceof LeafLockError ? { status: "locked" } : { status: "changed" };
  }
  try {
    return backupCorruptIfUnchangedSync(path, snap, afterRenameForTests);
  } finally {
    release();
  }
}

/** backupCorruptIfUnchangedSync 的 async 等价（第 95 批：复检 →
 * rename 抢占 → 指纹+哈希验证 → 误抢无覆盖恢复/保留明示）。 */
async function backupCorruptIfUnchangedAsync(
  path: string,
  snap: TakeoverSnapshot | null,
  afterRenameForTests?: () => void,
): Promise<CorruptBackupResult> {
  if (!snap) return { status: "changed" };
  const cur = await takeoverSnapshotAsync(path);
  if (!sameTakeoverSnapshot(snap, cur)) return { status: "changed" };
  if (cur?.linkTarget) return { status: "symlink", target: cur.linkTarget };
  const backup = corruptBackupName(path);
  const cur2 = await takeoverSnapshotAsync(path);
  if (!sameTakeoverSnapshot(snap, cur2)) return { status: "changed" };
  if (cur2?.linkTarget) return { status: "symlink", target: cur2.linkTarget };
  try {
    await renameRetryAsync(path, backup);
  } catch {
    return { status: "changed" };
  }
  afterRenameForTests?.();
  if (await verifyGrabbedAsync(backup, snap)) return { status: "backed-up", backup };
  return (await restoreGrabbedAsync(path, backup)) ? { status: "changed" } : { status: "stranded", backup };
}

/** backupCorruptWithLockSync 的 async 等价（第 96 批）：锁内识别/
 * 短超时拿锁/符号链接不动，口径与同步版逐字一致。 */
async function backupCorruptWithLockAsync(
  path: string,
  snap: TakeoverSnapshot | null,
  afterRenameForTests?: () => void,
): Promise<CorruptBackupResult> {
  if (!snap) return { status: "changed" };
  if (snap.linkTarget) return { status: "symlink", target: snap.linkTarget };
  const preLink = await linkIdentityAsync(path);
  if (preLink?.linkTarget) return { status: "symlink", target: preLink.linkTarget };
  const home = dirname(path);
  if (heldTakeoverLockHomes().has(canonicalPathKey(home))) {
    return backupCorruptIfUnchangedAsync(path, snap, afterRenameForTests);
  }
  let release: () => Promise<void>;
  try {
    release = await acquireLeafLockAsync(home, TAKEOVER_LOCK_NAME, {
      label: TAKEOVER_LOCK_LABEL,
      timeoutMs: TAKEOVER_CORRUPT_BACKUP_LOCK_TIMEOUT_MS,
      staleMs: TAKEOVER_LOCK_STALE_MS,
    });
  } catch (err) {
    return err instanceof LeafLockError ? { status: "locked" } : { status: "changed" };
  }
  try {
    return await backupCorruptIfUnchangedAsync(path, snap, afterRenameForTests);
  } finally {
    await release();
  }
}

/** 仅测试用（第 95 批）：以给定指纹跑损坏备份，afterRename 在
 * rename 抢占后、验证恢复前同步执行，确定性造竞态窗口。 */
export function backupCorruptTakeoverLedgerSyncForTests(
  path: string,
  snap: TakeoverLedgerSnapshotForTests,
  afterRename?: () => void,
): CorruptBackupResult {
  return backupCorruptWithLockSync(path, snap, afterRename);
}

/** 仅测试用（第 95 批）：backupCorruptTakeoverLedgerSyncForTests
 * 的 async 等价，afterRename 同步执行造竞态窗口。 */
export async function backupCorruptTakeoverLedgerAsyncForTests(
  path: string,
  snap: TakeoverLedgerSnapshotForTests,
  afterRename?: () => void,
): Promise<CorruptBackupResult> {
  return backupCorruptWithLockAsync(path, snap, afterRename);
}

/** 损坏收口（同步）：指纹复检备份成功抛逐字损坏文案；已被更新/
 * 误抢恢复不了抛明示重试，绝不静默重建、绝不扣下新账本。
 * async 版在 loadTakeoverLedgerAsync 内联同口径（await never
 * 帮不上 TS 的 definite-assignment 分析，仿第 94 批内联写法）。 */
function throwCorruptTakeoverSync(
  path: string, snap: TakeoverSnapshot | null, err: unknown, bytes?: Buffer,
): never {
  const result = backupCorruptWithLockSync(path, snap);
  if (result.status !== "backed-up") throw corruptBackupErrorSync(path, result, bytes);
  throw new Error(corruptTakeoverMessage(result.backup, err));
}

/** 悬空符号链接明示（第 96 批）：链接在、目标不在，绝不当空账本
 * 静默重建（旧口径 open ENOENT 回空，写者 rename 会把链接换成
 * 普通文件、指向无声丢失）。 */
function danglingSymlinkError(target: string): Error {
  return new Error(
    `${TAKEOVERS_FILE} 是符号链接但目标不存在（指向 ${target}），未当空账本重建，` +
    `请手动修复目标文件或移除链接后再试`,
  );
}

/**
 * 读接管账本：没有返回空账本；损坏先备份再抛错（不静默重建）。
 * 第 95 批：经 fd 读（fstat 指纹与字节同 inode 绑定 + 内容
 * sha256），关 fd 后才 rename 备份（Windows 不许 rename 打开中
 * 的文件）；备份走指纹复检（见 backupCorruptIfUnchangedSync），
 * 读失败与解析失败同口径，结构不对不备份（口径同旧版）。
 * @deprecated 第 90 批登记：async 路径改用 loadTakeoverLedgerAsync；同步版保留兼容。
 */
export function loadTakeoverLedger(home: string): TakeoverLedger {
  try {
    return loadTakeoverLedgerOnceSync(home);
  } catch (err) {
    // 第 96 批守卫修复：changed/locked 瞬态竞态重读重试一次——
    // 写者已落盘则读到新账本、仍损坏则以新指纹备份；二次仍瞬态
    // 原样抛明示重试，fail-closed 不放松。
    if (!(err instanceof CorruptBackupTransientError)) throw err;
    return loadTakeoverLedgerOnceSync(home);
  }
}

function loadTakeoverLedgerOnceSync(home: string): TakeoverLedger {
  const path = takeoverLedgerPath(home);
  // 链接身份在 open 前取（第 96 批）：与 fd 的目标指纹分开记，
  // 两者之间被换时复检必有一侧对不上、fail-closed 不碰。
  const link = linkIdentitySync(path);
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      const dangling = link?.linkTarget ?? linkIdentitySync(path)?.linkTarget;
      if (dangling) throw danglingSymlinkError(dangling);
      return { version: 1, takeovers: [] };
    }
    throwCorruptTakeoverSync(path, takeoverSnapshotSync(path), err);
  }
  let snap: TakeoverSnapshot | null = null;
  let bytes: Buffer;
  try {
    snap = snapshotFromStat(fstatSync(fd), null, link ?? undefined);
    bytes = readFileSync(fd);
    snap = { ...snap, hash: hashLedgerBytes(bytes) };
  } catch (err) {
    try { closeSync(fd); } catch { /* ignore */ }
    throwCorruptTakeoverSync(path, snap, err);
  }
  try { closeSync(fd); } catch { /* ignore */ }
  try {
    return decodeTakeoverLedger(bytes.toString("utf-8"));
  } catch (err) {
    if (err instanceof StructureTakeoverLedger) throw new Error(err.message);
    throwCorruptTakeoverSync(path, snap, err, bytes);
  }
}

/** loadTakeoverLedger 的 async 等价（第 90 批）：损坏备份/文案逐字
 * 一致。第 95 批同同步版经文件句柄读（stat 指纹与字节同 inode
 * 绑定、内容哈希验证、误抢无覆盖恢复）；打开失败除 ENOENT 外
 * 损坏备份+抛错，不当空账本（fail-closed）。changed/locked 瞬态
 * 竞态重读重试一次（第 96 批守卫修复，同同步版）。 */
export async function loadTakeoverLedgerAsync(home: string): Promise<TakeoverLedger> {
  try {
    return await loadTakeoverLedgerOnceAsync(home);
  } catch (err) {
    if (!(err instanceof CorruptBackupTransientError)) throw err;
    return loadTakeoverLedgerOnceAsync(home);
  }
}

async function loadTakeoverLedgerOnceAsync(home: string): Promise<TakeoverLedger> {
  const path = takeoverLedgerPath(home);
  const link = await linkIdentityAsync(path);
  let fh: Awaited<ReturnType<typeof openAsync>>;
  try {
    fh = await openAsync(path, "r");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      const dangling = link?.linkTarget ?? (await linkIdentityAsync(path))?.linkTarget;
      if (dangling) throw danglingSymlinkError(dangling);
      return { version: 1, takeovers: [] };
    }
    const result = await backupCorruptWithLockAsync(path, await takeoverSnapshotAsync(path));
    if (result.status !== "backed-up") throw await corruptBackupErrorAsync(path, result);
    throw new Error(corruptTakeoverMessage(result.backup, err));
  }
  let snap: TakeoverSnapshot | null = null;
  let bytes: Buffer;
  try {
    snap = snapshotFromStat(await fh.stat(), null, link ?? undefined);
    bytes = await fh.readFile();
    snap = { ...snap, hash: hashLedgerBytes(bytes) };
  } catch (err) {
    try { await fh.close(); } catch { /* ignore */ }
    const result = await backupCorruptWithLockAsync(path, snap);
    if (result.status !== "backed-up") throw await corruptBackupErrorAsync(path, result);
    throw new Error(corruptTakeoverMessage(result.backup, err));
  }
  try { await fh.close(); } catch { /* ignore */ }
  try {
    return decodeTakeoverLedger(bytes.toString("utf-8"));
  } catch (err) {
    if (err instanceof StructureTakeoverLedger) throw new Error(err.message);
    const result = await backupCorruptWithLockAsync(path, snap);
    if (result.status !== "backed-up") throw await corruptBackupErrorAsync(path, result, bytes);
    throw new Error(corruptTakeoverMessage(result.backup, err));
  }
}

/**
 * 写接管账本（原子写 0600）。读-改-写须在 withTakeoverLedgerLock /
 * withTakeoverLedgerLockAsync 临界区内做，单写本身不加锁（防嵌套死锁）。
 * @deprecated 第 90 批登记：async 路径改用 saveTakeoverLedgerAsync；同步版保留兼容。
 */
export function saveTakeoverLedger(home: string, ledger: TakeoverLedger): void {
  writeJsonAtomic(home, TAKEOVERS_FILE, JSON.stringify(ledger, null, 2) + "\n");
}

/** saveTakeoverLedger 的 async 等价（第 90 批）。 */
export async function saveTakeoverLedgerAsync(home: string, ledger: TakeoverLedger): Promise<void> {
  await writeJsonAtomicAsync(home, TAKEOVERS_FILE, JSON.stringify(ledger, null, 2) + "\n");
}

function activeForComputer(ledger: TakeoverLedger, computerId: string): TakeoverRecord | null {
  return ledger.takeovers.find((t) => t.computerId === computerId && t.status === "active") ?? null;
}

function activeForAgent(ledger: TakeoverLedger, agent: string): TakeoverRecord | null {
  return ledger.takeovers.find((t) => t.agent === agent && t.status === "active") ?? null;
}

function takeoversFor(ledger: TakeoverLedger, computerId?: string): TakeoverRecord[] {
  return computerId
    ? ledger.takeovers.filter((t) => t.computerId === computerId)
    : ledger.takeovers;
}

/**
 * 这台电脑当前有没有正在进行的接管（有则返回记录，没有返回 null）。
 * @deprecated 第 90 批登记：async 路径改用 getActiveTakeoverAsync；同步版保留兼容。
 */
export function getActiveTakeover(home: string, computerId: string): TakeoverRecord | null {
  return activeForComputer(loadTakeoverLedger(home), computerId);
}

/** getActiveTakeover 的 async 等价（第 90 批）。 */
export async function getActiveTakeoverAsync(home: string, computerId: string): Promise<TakeoverRecord | null> {
  return activeForComputer(await loadTakeoverLedgerAsync(home), computerId);
}

/**
 * 这个 agent 的电脑当前有没有正在进行的接管（启动守卫用）。
 * @deprecated 第 90 批登记：async 路径改用 getActiveTakeoverForAgentAsync；同步版保留兼容。
 */
export function getActiveTakeoverForAgent(home: string, agent: string): TakeoverRecord | null {
  return activeForAgent(loadTakeoverLedger(home), agent);
}

/** getActiveTakeoverForAgent 的 async 等价（第 90 批）。 */
export async function getActiveTakeoverForAgentAsync(home: string, agent: string): Promise<TakeoverRecord | null> {
  return activeForAgent(await loadTakeoverLedgerAsync(home), agent);
}

/**
 * 列出接管记录（最新在后；给电脑 id 时只列那台的）。
 * @deprecated 第 90 批登记：async 路径改用 listTakeoversAsync；同步版保留兼容。
 */
export function listTakeovers(home: string, computerId?: string): TakeoverRecord[] {
  return takeoversFor(loadTakeoverLedger(home), computerId);
}

/** listTakeovers 的 async 等价（第 90 批）。 */
export async function listTakeoversAsync(home: string, computerId?: string): Promise<TakeoverRecord[]> {
  return takeoversFor(await loadTakeoverLedgerAsync(home), computerId);
}

// ---------------------------------------------------------------------------
// 账本写锁（第 90 批加锁，第 94 批实现迁 src/leafLock.ts）：同步与
// async 共用同一把目录锁 .takeover-ledger.lock，护接管/交还的
// 「查-改-写」临界区；owner/stale/超时口径同 fileLock。锁序：接管锁
// → 任务板锁（接管内暂停任务），任务板侧只读接管账本不拿此锁，
// 不成环。锁名/标签/10 秒超时/30 秒 stale/报错文案迁移前后逐字
// 不变；leafLock 的 LeafLockError 在此转成 TakeoverLockError，
// 调用方 instanceof 与文案都不变。
// ---------------------------------------------------------------------------

export class TakeoverLockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TakeoverLockError";
  }
}

function takeoverLockOpts(): { label: string; timeoutMs: number; staleMs: number } {
  return {
    label: TAKEOVER_LOCK_LABEL,
    timeoutMs: TAKEOVER_LOCK_TIMEOUT_MS,
    staleMs: TAKEOVER_LOCK_STALE_MS,
  };
}

/** 在接管账本锁内跑一段同步临界区（临界区内不许 await）。
 * 第 96 批：临界区在 ALS 持锁上下文里跑，区内 load 遇损坏账本
 * 时备份段识别已持锁、不重复拿锁自死锁。 */
export function withTakeoverLedgerLock<T>(home: string, fn: () => T): T {
  let release: () => void;
  try {
    release = acquireLeafLock(home, TAKEOVER_LOCK_NAME, takeoverLockOpts());
  } catch (err) {
    if (err instanceof LeafLockError) throw new TakeoverLockError(err.message);
    throw err;
  }
  const held = new Set(heldTakeoverLockHomes());
  held.add(canonicalPathKey(home));
  return heldTakeoverLocks.run(held, () => {
    try {
      return fn();
    } finally {
      release();
    }
  });
}

/** 在接管账本锁内跑一段 async 临界区（与同步版同一把锁，轮询不阻塞事件循环）。
 * 第 96 批：同同步版写 ALS 持锁上下文，区外并发任务不共享。 */
export async function withTakeoverLedgerLockAsync<T>(home: string, fn: () => Promise<T>): Promise<T> {
  let release: () => Promise<void>;
  try {
    release = await acquireLeafLockAsync(home, TAKEOVER_LOCK_NAME, takeoverLockOpts());
  } catch (err) {
    if (err instanceof LeafLockError) throw new TakeoverLockError(err.message);
    throw err;
  }
  const held = new Set(heldTakeoverLockHomes());
  held.add(canonicalPathKey(home));
  return heldTakeoverLocks.run(held, async () => {
    try {
      return await fn();
    } finally {
      await release();
    }
  });
}
