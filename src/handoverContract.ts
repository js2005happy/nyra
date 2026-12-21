// src/handoverContract.ts — Pi Bot 借鉴第 2 条：交接契约的程序化验收。
//
// 交接不只是“把活递过去”，而是一份契约：交付物清单 + 验收项 + 修正轮次
// 上限。成员交活时程序自己核对（不调模型），过了才唤醒统筹，不过打回
// 一次，再不过停下等人。
//
// 借 Pi Bot 的 group-handoffs / group-handoff-check / group-delivery-run
// 的形状（契约 + 确定性核对 + 打回轮次上限），不抄它的 API 形状与文案，
// 不接 pi 当内核。Nyra 已有的雏形是 H-5 合并（子 agent 结果合并 + 确定
// 性检查 + 人批）与 GROK-4 文件交接（inbox/outbox/changelog），但验收
// 主要靠模型复核和人；本批补中间那层确定性验收——文件在不在、验收项
// 过没过，程序说了算，模型只负责干活不负责自证。
//
// Nyra 比 Pi Bot 多做的两步：验收检查复用缺口 29 的 checker 注册表
// （src/checkers.ts，确定性、不调模型、可复跑）+ 信任阶梯
// （src/trustLadder.ts：验收失败记一次违规、清零本级连续成功计数；
// “打回”也写进信任账本）。验收结果进运行事件（有 runId 时）与审计。
//
// 三条护城河：验收本身是只读核对（不写文件、不发消息、不烧 token）；
// 结论只记元数据与 id，不记任务原文、不记文件内容、不记绝对路径；
// 打回与停下是默认动作，接受须逐项全过，没有“差不多就过”的口子。

import { existsSync, fstatSync, linkSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { renameRetrySync, renameRetryAsync } from "./leafLock.ts";
import { mkdirSync, openSync, writeSync, closeSync, fsyncSync, rmSync } from "node:fs";
import {
  access as accessAsync, link as linkAsync, lstat as lstatAsync, mkdir as mkdirAsync,
  open as openAsync, readFile as readFileAsync, realpath as realpathAsync, rm as rmAsync, stat as statAsync,
} from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { isKnownChecker, runChecker, runCheckerAsync, type CheckerInput } from "./checkers.ts";
import { recordEvidence, recordEvidenceAsync, TrustLadderError } from "./trustLadder.ts";
import { RunStore } from "./runs.ts";
import { scheduleCoalescedFsync, scheduleCoalescedFsyncAsync } from "./fsyncCoalesce.ts";
import { warnAuditWriteFailure } from "./auditWarn.ts";
import { appendLedgerLine, appendLedgerLineAsync } from "./resourceLimits.ts";
import { FileLockError, acquireFileLock, acquireFileLockAsync } from "./fileLock.ts";
import { AsyncLocalStorage } from "node:async_hooks";

export class HandoverContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HandoverContractError";
  }
}

/** 交接契约状态：pending 待验收 / accepted 已接受 / sent-back 已打回 / stopped 已停下等人 / resolved 人工已定夺 / closed 已放弃。 */
export type HandoverContractStatus = "pending" | "accepted" | "sent-back" | "stopped" | "resolved" | "closed";

export const HANDOVER_CONTRACT_STATUS_LABELS: Record<HandoverContractStatus, string> = {
  pending: "待验收",
  accepted: "已接受",
  "sent-back": "已打回",
  stopped: "已停下等人",
  resolved: "人工已定夺",
  closed: "已放弃",
};

/** 一件交付物：期望交回的文件（相对成员工作目录的路径）。 */
export interface HandoverDeliverable {
  id: string;
  /** 相对路径，如 "reports/weekly.md"（绝对路径与 .. 逃逸在立契约时就拒绝）。 */
  path: string;
  description: string;
}

/** 一项验收：一个 checker（缺口 29 注册表里的 id，立契约时就校验存在）。 */
export interface HandoverCheck {
  id: string;
  label: string;
  checker: string;
}

/** 一次验收里的逐项结果（交付物项 + 验收项，共用一个形状）。 */
export interface HandoverCheckItem {
  id: string;
  label: string;
  kind: "deliverable" | "acceptance";
  passed: boolean;
  detail: string;
  /** 证据出处：相对路径、命中的子串、工具在轨迹里的位置；无出处时为 null。 */
  evidence: string | null;
}

export type HandoverVerdict = "accepted" | "sent-back" | "stopped";

export const HANDOVER_VERDICT_LABELS: Record<HandoverVerdict, string> = {
  accepted: "已接受",
  "sent-back": "已打回",
  stopped: "已停下等人",
};

export interface HandoverAttempt {
  at: string;
  /** 第几轮（从 1 起；打回后下一轮轮次 +1）。 */
  round: number;
  passed: boolean;
  passedCount: number;
  total: number;
  items: HandoverCheckItem[];
  verdict: HandoverVerdict;
}

export interface HandoverContract {
  id: string;
  /** 交活的成员 agent。 */
  from: string;
  /** 统筹（接收方 agent）。 */
  to: string;
  task: string;
  deliverables: HandoverDeliverable[];
  checks: HandoverCheck[];
  /** 修正轮次上限（默认 1：Pi Bot 默认一轮；0 = 交一次就定夺，不过直接停下）。 */
  maxRounds: number;
  /** 已用轮次（打回一次 +1）。 */
  roundsUsed: number;
  status: HandoverContractStatus;
  /** 挂到的 GROK-4 交接包 id（没挂时为 null）。 */
  packageId: string | null;
  attempts: HandoverAttempt[];
  createdAt: string;
  updatedAt: string;
}

export interface HandoverContractStore {
  version: 1;
  contracts: HandoverContract[];
}

export const HANDOVER_CONTRACTS_FILE = "handover-contracts.json";
export const HANDOVER_CONTRACT_AUDIT_FILE = "handover-contract-audit.jsonl";
/** 修正轮次上限：默认 1 轮；最多 5 轮（Pi Bot 是按步骤/计划/工作流三级取上限，Nyra 一份契约一个数，更直白）。 */
export const DEFAULT_MAX_ROUNDS = 1;
export const MAX_ROUNDS_LIMIT = 5;
export const MAX_ATTEMPTS_PER_CONTRACT = 20;

export function handoverContractsPath(home: string): string {
  return join(home, HANDOVER_CONTRACTS_FILE);
}

function nowIso(): string {
  return new Date().toISOString().replace(/\+00:00$/, "Z");
}

function newHandoverContractId(): string {
  return `hc_${randomBytes(6).toString("hex")}`;
}


function atomicWriteJson(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(data, null, 2) + "\n", null, "utf-8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameRetrySync(tmp, path);
  } catch (err: unknown) {
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

/**
 * 账本文件指纹（第 93 批，第 94 批加强）：损坏备份前/后比对，防
 * rename 误伤并发写者的新账本。dev/ino/mtimeMs/ctimeMs/size 来自
 * 打开的 fd（fstat 与读到的字节同属一个 inode，指纹与内容绑定，
 * 不再有「先 stat 后 read、中间被换」指纹对不上内容的窗口）；
 * hash 是读到字节的 sha256（读失败时为 null，备份验证回落到
 * 指纹比对）。仅测试用导出形状，生产调用方不要构造。
 */
export interface HandoverLedgerSnapshotForTests {
  dev: number;
  ino: number;
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  hash: string | null;
}

type LedgerSnapshot = HandoverLedgerSnapshotForTests;

function snapshotFromStat(
  st: { dev: number; ino: number; mtimeMs: number; ctimeMs: number; size: number },
  hash: string | null,
): LedgerSnapshot {
  return { dev: st.dev, ino: st.ino, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size, hash };
}

function ledgerSnapshotSync(path: string): LedgerSnapshot | null {
  try {
    return snapshotFromStat(statSync(path), null);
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

function sameLedgerSnapshot(a: LedgerSnapshot | null, b: LedgerSnapshot | null): boolean {
  return a !== null && b !== null &&
    a.dev === b.dev && a.ino === b.ino && sameTimeMs(a.mtimeMs, b.mtimeMs) &&
    sameTimeMs(a.ctimeMs, b.ctimeMs) && a.size === b.size;
}

function hashLedgerBytes(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** 损坏备份结果（第 94 批）：backed-up 已备份；changed 文件已被
 * 并发写者更新、未动新账本；stranded 误抢的新版本恢复时原位已被
 * 第三版占用，被移走的版本保留在 backup 未删、未覆盖新账本。 */
type CorruptBackupResult =
  | { status: "backed-up"; backup: string }
  | { status: "changed" }
  | { status: "stranded"; backup: string };

function corruptBackupChangedError(result: CorruptBackupResult): HandoverContractError {
  if (result.status === "stranded") {
    return new HandoverContractError(
      `交接契约账本在读取期间已被更新，请重试（竞态中被移走的版本保留在 ${result.backup}，未覆盖新账本）`,
    );
  }
  return new HandoverContractError("交接契约账本在读取期间已被更新，未备份新账本，请重试");
}

/** rename 抢到手后验证抢到的就是读过的那份（第 94 批）：指纹比
 * dev/ino/size/mtimeMs（rename 会改 ctime，故不比 ctimeMs），
 * 有内容哈希时再比哈希——同 inode 原地改写、同大小同 mtime 的
 * 替换也检得出。验证不了（读不到备份等）按不一致算，宁可恢复
 * 重试也不把新账本当损坏备份扣下。 */
function verifyGrabbedSync(backup: string, snap: LedgerSnapshot): boolean {
  const cur = ledgerSnapshotSync(backup);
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

/** 把误抢的新账本无覆盖放回原位（第 94 批）：link 原子创建、
 * 原位已被第三版占用时 EEXIST 失败绝不覆盖；link 不可用（文件
 * 系统不支持硬链接等）且原位仍空时才 rename 放回。放不回返回
 * false，调用方保留 backup 不删并明示路径。 */
function restoreGrabbedSync(path: string, backup: string): boolean {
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

/** 损坏备份（第 93 批指纹复检，第 94 批收口 rename 窗口）：
 * 1) rename 前指纹复检——已被并发写者换掉就不碰它；
 * 2) rename 抢占后验证抢到的确是读过的那份（指纹+内容哈希）；
 * 3) 误抢新账本（复检与 rename 之间被换）无覆盖恢复原位，
 *    恢复不了保留被移走版本并明示，绝不删、绝不覆盖更新版。
 * 残余：误抢恢复的极小窗口内原位短暂缺失，并发读者可能读到
 * 空库（写者持契约锁读-改-写，读者读到空库只影响该次只读
 * 结果）；符号链接账本指纹跟随目标、rename 移走的是链接本身，
 * 与既有口径一致。 */
function backupCorruptIfUnchangedSync(
  path: string,
  snap: LedgerSnapshot | null,
  afterRenameForTests?: () => void,
): CorruptBackupResult {
  if (!snap || !sameLedgerSnapshot(snap, ledgerSnapshotSync(path))) return { status: "changed" };
  const backup = `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    renameRetrySync(path, backup);
  } catch {
    return { status: "changed" };
  }
  afterRenameForTests?.();
  if (verifyGrabbedSync(backup, snap)) return { status: "backed-up", backup };
  return restoreGrabbedSync(path, backup) ? { status: "changed" } : { status: "stranded", backup };
}

/** 仅测试用（第 94 批）：以给定指纹跑损坏备份，afterRename 在
 * rename 抢占后、验证恢复前同步执行，确定性造竞态窗口。 */
export function backupCorruptHandoverLedgerSyncForTests(
  path: string,
  snap: HandoverLedgerSnapshotForTests,
  afterRename?: () => void,
): CorruptBackupResult {
  return backupCorruptIfUnchangedSync(path, snap, afterRename);
}

/** 读交接契约账本；不存在返回空库；损坏先备份再抛错（不静默重建）。
 * 第 94 批：经 fd 读（fstat 指纹与字节同 inode 绑定），关 fd 后
 * 才 rename 备份（Windows 不许 rename 打开中的文件）。 */
export function loadHandoverContractStore(home: string): HandoverContractStore {
  const path = handoverContractsPath(home);
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { version: 1, contracts: [] };
    const result = backupCorruptIfUnchangedSync(path, ledgerSnapshotSync(path));
    if (result.status !== "backed-up") throw corruptBackupChangedError(result);
    throw new HandoverContractError(`交接契约账本损坏，已备份到 ${result.backup}，请检查后再试：${err instanceof Error ? err.message : String(err)}`);
  }
  let snap: LedgerSnapshot | null = null;
  let bytes: Buffer;
  try {
    snap = snapshotFromStat(fstatSync(fd), null);
    bytes = readFileSync(fd);
    snap = { ...snap, hash: hashLedgerBytes(bytes) };
  } catch (err: unknown) {
    try { closeSync(fd); } catch { /* ignore */ }
    const result = backupCorruptIfUnchangedSync(path, snap);
    if (result.status !== "backed-up") throw corruptBackupChangedError(result);
    throw new HandoverContractError(`交接契约账本损坏，已备份到 ${result.backup}，请检查后再试：${err instanceof Error ? err.message : String(err)}`);
  }
  try { closeSync(fd); } catch { /* ignore */ }
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString("utf-8"));
  } catch (err: unknown) {
    const result = backupCorruptIfUnchangedSync(path, snap);
    if (result.status !== "backed-up") throw corruptBackupChangedError(result);
    throw new HandoverContractError(`交接契约账本损坏，已备份到 ${result.backup}，请检查后再试：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Array.isArray((raw as HandoverContractStore).contracts)) {
    const result = backupCorruptIfUnchangedSync(path, snap);
    if (result.status !== "backed-up") throw corruptBackupChangedError(result);
    throw new HandoverContractError(`交接契约账本格式无效，已备份到 ${result.backup}`);
  }
  return raw as HandoverContractStore;
}

/** saveHandoverContractStore 内核：调用方须持契约账本锁（第 92 批）。 */
function saveHandoverContractStoreLocked(home: string, store: HandoverContractStore): void {
  atomicWriteJson(handoverContractsPath(home), store);
}

/**
 * 整表落盘（第 92 批起取契约账本锁，与 async 写面同一把）：
 * 同进程 async 持锁时立即明示放弃（见门闸口径），跨进程有界
 * 等待超时 fail-closed 抛 FileLockError，不静默覆盖。
 */
export function saveHandoverContractStore(home: string, store: HandoverContractStore): void {
  withContractLockSync(home, () => saveHandoverContractStoreLocked(home, store));
}

/** appendHandoverContractAudit 内核：调用方须持契约账本锁（第 92 批）。 */
function appendHandoverContractAuditLocked(home: string, entry: Record<string, unknown>): boolean {
  try {
    const path = join(home, HANDOVER_CONTRACT_AUDIT_FILE);
    mkdirSync(dirname(path), { recursive: true });
    appendLedgerLine(path, JSON.stringify({ at: nowIso(), ...entry })); // 第 56 批：分段轮转，只分段不删行
    scheduleCoalescedFsync(path);
    return true;
  } catch (err) {
    warnAuditWriteFailure("handover-contract-audit.jsonl", err);
    return false;
  }
}

/**
 * 交接契约审计（append-only 0600；写失败返回 false，不抛错、
 * 不拦验收本身）。第 92 批起取契约账本锁与 async 写面串行；
 * 拿不到锁同样按写失败返回 false 并警告（fail-closed：没写
 * 进去就明示，不假装记上了）。
 */
export function appendHandoverContractAudit(home: string, entry: Record<string, unknown>): boolean {
  try {
    return withContractLockSync(home, () => appendHandoverContractAuditLocked(home, entry));
  } catch (err) {
    warnAuditWriteFailure("handover-contract-audit.jsonl", err);
    return false;
  }
}

// ---- 第 91 批：async 等价面（90 批登记 handoverContract 无 async 原语） ----
// 账本/审计/交付物核对走 fs/promises 真 async IO；判定核心（校验、
// 挂包、验收结论、打回文案）与同步版共用纯函数，文案/fail-closed
// 口径逐字一致。同步面保留兼容（标 @deprecated，同步调用方未切
// 登记残余）。第 92 批：checker 注册表（runCheckerAsync）与信任
// 阶梯（recordEvidenceAsync）async 原语已出，check async 面已切；
// scheduleCoalescedFsync 当时仍同步登记（第 94 批起 async 审计改调
// scheduleCoalescedFsyncAsync、到期 async 刷盘）。

async function atomicWriteJsonAsync(path: string, data: unknown): Promise<void> {
  await mkdirAsync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  const fh = await openAsync(tmp, "w", 0o600);
  try {
    await fh.writeFile(JSON.stringify(data, null, 2) + "\n", "utf-8");
    await fh.sync();
  } finally {
    await fh.close();
  }
  try {
    await renameRetryAsync(tmp, path);
  } catch (err: unknown) {
    try { await rmAsync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

/** loadHandoverContractStore 的 async 等价（第 91 批）：不存在返回空库、
 * 损坏先备份（rename）再抛错口径与同步版逐字一致。第 94 批同
 * 同步版经文件句柄读（stat 指纹与字节同 inode 绑定、内容哈希
 * 验证、误抢无覆盖恢复）；打开失败除 ENOENT 外不再当空库
 * （旧版 access 失败一律空库是 fail-open，本批收紧为与同步版
 * 一致的损坏备份+抛错）。 */
export async function loadHandoverContractStoreAsync(home: string): Promise<HandoverContractStore> {
  const path = handoverContractsPath(home);
  let fh: Awaited<ReturnType<typeof openAsync>>;
  try {
    fh = await openAsync(path, "r");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { version: 1, contracts: [] };
    const result = await backupCorruptIfUnchangedAsync(path, await ledgerSnapshotAsync(path));
    if (result.status !== "backed-up") throw corruptBackupChangedError(result);
    throw new HandoverContractError(`交接契约账本损坏，已备份到 ${result.backup}，请检查后再试：${err instanceof Error ? err.message : String(err)}`);
  }
  let snap: LedgerSnapshot | null = null;
  let bytes: Buffer;
  try {
    snap = snapshotFromStat(await fh.stat(), null);
    bytes = await fh.readFile();
    snap = { ...snap, hash: hashLedgerBytes(bytes) };
  } catch (err: unknown) {
    try { await fh.close(); } catch { /* ignore */ }
    const result = await backupCorruptIfUnchangedAsync(path, snap);
    if (result.status !== "backed-up") throw corruptBackupChangedError(result);
    throw new HandoverContractError(`交接契约账本损坏，已备份到 ${result.backup}，请检查后再试：${err instanceof Error ? err.message : String(err)}`);
  }
  try { await fh.close(); } catch { /* ignore */ }
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString("utf-8"));
  } catch (err: unknown) {
    const result = await backupCorruptIfUnchangedAsync(path, snap);
    if (result.status !== "backed-up") throw corruptBackupChangedError(result);
    throw new HandoverContractError(`交接契约账本损坏，已备份到 ${result.backup}，请检查后再试：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Array.isArray((raw as HandoverContractStore).contracts)) {
    const result = await backupCorruptIfUnchangedAsync(path, snap);
    if (result.status !== "backed-up") throw corruptBackupChangedError(result);
    throw new HandoverContractError(`交接契约账本格式无效，已备份到 ${result.backup}`);
  }
  return raw as HandoverContractStore;
}

async function ledgerSnapshotAsync(path: string): Promise<LedgerSnapshot | null> {
  try {
    return snapshotFromStat(await statAsync(path), null);
  } catch {
    return null;
  }
}

/** verifyGrabbedSync 的 async 等价（第 94 批）。 */
async function verifyGrabbedAsync(backup: string, snap: LedgerSnapshot): Promise<boolean> {
  const cur = await ledgerSnapshotAsync(backup);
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

/** restoreGrabbedSync 的 async 等价（第 94 批）。 */
async function restoreGrabbedAsync(path: string, backup: string): Promise<boolean> {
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

/** backupCorruptIfUnchangedSync 的 async 等价（第 93 批，第 94 批
 * 同步收口 rename 窗口：复检 → rename 抢占 → 指纹+哈希验证 →
 * 误抢无覆盖恢复/保留明示）。 */
async function backupCorruptIfUnchangedAsync(
  path: string,
  snap: LedgerSnapshot | null,
  afterRenameForTests?: () => void,
): Promise<CorruptBackupResult> {
  if (!snap || !sameLedgerSnapshot(snap, await ledgerSnapshotAsync(path))) return { status: "changed" };
  const backup = `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    await renameRetryAsync(path, backup);
  } catch {
    return { status: "changed" };
  }
  afterRenameForTests?.();
  if (await verifyGrabbedAsync(backup, snap)) return { status: "backed-up", backup };
  return (await restoreGrabbedAsync(path, backup)) ? { status: "changed" } : { status: "stranded", backup };
}

/** 仅测试用（第 94 批）：backupCorruptHandoverLedgerSyncForTests
 * 的 async 等价，afterRename 同步执行造竞态窗口。 */
export async function backupCorruptHandoverLedgerAsyncForTests(
  path: string,
  snap: HandoverLedgerSnapshotForTests,
  afterRename?: () => void,
): Promise<CorruptBackupResult> {
  return backupCorruptIfUnchangedAsync(path, snap, afterRename);
}

/** saveHandoverContractStoreAsync 内核：调用方须持契约账本锁（第 92 批）。 */
async function saveHandoverContractStoreAsyncLocked(home: string, store: HandoverContractStore): Promise<void> {
  await atomicWriteJsonAsync(handoverContractsPath(home), store);
}

/** saveHandoverContractStore 的 async 等价（第 91 批；第 92 批起
 * 独立调用取契约账本锁），口径同同步版。 */
export async function saveHandoverContractStoreAsync(home: string, store: HandoverContractStore): Promise<void> {
  await withContractLockAsync(home, () => saveHandoverContractStoreAsyncLocked(home, store));
}

/** appendHandoverContractAuditAsync 内核：调用方须持契约账本锁（第 92 批）。 */
async function appendHandoverContractAuditAsyncLocked(home: string, entry: Record<string, unknown>): Promise<boolean> {
  try {
    const path = join(home, HANDOVER_CONTRACT_AUDIT_FILE);
    await mkdirAsync(dirname(path), { recursive: true });
    await appendLedgerLineAsync(path, JSON.stringify({ at: nowIso(), ...entry }));
    void scheduleCoalescedFsyncAsync(path);
    return true;
  } catch (err) {
    warnAuditWriteFailure("handover-contract-audit.jsonl", err);
    return false;
  }
}

/** appendHandoverContractAudit 的 async 等价（第 91 批；第 92 批起
 * 独立调用取契约账本锁，拿不到锁返回 false 并警告），口径同同步版。 */
export async function appendHandoverContractAuditAsync(home: string, entry: Record<string, unknown>): Promise<boolean> {
  try {
    return await withContractLockAsync(home, () => appendHandoverContractAuditAsyncLocked(home, entry));
  } catch (err) {
    warnAuditWriteFailure("handover-contract-audit.jsonl", err);
    return false;
  }
}

// ---- 第 92 批：契约 sync/async 并发写竞态收口（91 批登记残余） ----
// 91 批 async 写面套了契约账本目录锁、同步写者不取锁：sync 的
// 读-改-写能插进 async 临界区的 await 缝里丢更新，跨进程 sync
// 写者之间同样 last-writer-wins。本批同步写者（create/link/
// check/resolve/close 与整表 save/审计 append 独立调用）取与
// async 写面同一把目录锁（.handover-contracts.lock）。
// 同步取锁不能死锁，口径同 vault 门闸（第 87 批）：目录锁之上
// 加同进程门闸登记——
// - async 持锁（临界区里有 await）时同步面立即抛 FileLockError
//   明示放弃：同步等待必然堵事件循环、让持锁方无法推进，等满
//   超时也只是同一失败晚 10 秒；也不把活锁当 stale 回收；
// - 同步持锁时 async 面 FIFO 有界排队，释放转交队首唤醒；
// - 同步重入立即明示不可重入；async 重入不做检测，靠有界
//   超时明示（同 vault 残余）；
// - 门闸排队与跨进程目录锁轮询共用同一总预算，超时 fail-
//   closed 抛 FileLockError，文案区分同进程异步/同步占用、
//   同进程遗留锁目录与另一进程占用，sync/async 两面一致；
// - 拿到门闸后仍须拿目录锁才进临界区，跨进程互斥与 stale
//   回收口径不变，门闸不替代、不绕过它。
// 门闸键按账本目录规范化（已存在祖先 realpath + 不存在尾段
// 词法拼，相对/.. /尾斜杠/已存在符号链接别名同键，建目录
// 前后不漂移；win32/darwin 大小写折叠）。残余：悬空符号
// 链接、bind mount 等非路径层别名不在归一范围，退回目录锁
// 有界等待、超时明示，不死锁；绕过本模块直接对
// "handover-contracts" 用 fileLock 的同进程代码不在门闸登记
// 内（仓内无此用法）；读侧（get/list/load）不取锁——账本
// rename 原子写读不到撕裂。损坏备份 rename 与写者的竞态第 94
// 批收口（fd 绑定指纹+内容哈希、rename 前复检、rename 后验证、
// 误抢无覆盖恢复，见 backupCorruptIfUnchangedSync）；残余仅
// 误抢恢复极小窗口原位短暂缺失与三方竞态下被移走版本保留
// 明示，不删不覆盖。

/**
 * 拿契约账本锁的总等待上限（毫秒，第 92 批）：同进程门闸
 * 排队与跨进程目录锁轮询共用同一预算；同步面撞同进程
 * async 持锁不走等待（立即明示放弃）。
 */
export const HANDOVER_CONTRACT_LOCK_WAIT_TIMEOUT_MS = 10_000;

type ContractLockHolderKind = "sync" | "async";
interface ContractLockWaiter {
  settled: boolean;
  grant: () => void;
  timer: ReturnType<typeof setTimeout> | undefined;
}
interface ContractLockGate {
  holder: ContractLockHolderKind | null;
  waiters: ContractLockWaiter[];
}
const contractLockGates = new Map<string, ContractLockGate>();

/** async 重入检测（第 93 批收口 92 批残余）：临界区上下文里记已持
 * 门闸键，同键再次 withContractLockAsync 立即明示不可重入，不再
 * 排队等满 10 秒超时。跨 await 链传播，兄弟并发互不影响。 */
const contractLockContext = new AsyncLocalStorage<ReadonlySet<string>>();

function contractLockGateKey(home: string): string {
  let cur = resolve(home);
  const tail: string[] = [];
  for (;;) {
    try {
      const real = realpathSync.native(cur);
      const canonical = tail.length > 0 ? join(real, ...tail) : real;
      const key = join(canonical, ".handover-contracts.lock");
      return process.platform === "win32" || process.platform === "darwin" ? key.toLowerCase() : key;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      const parent = dirname(cur);
      if ((code === "ENOENT" || code === "ENOTDIR") && parent !== cur) {
        tail.unshift(basename(cur));
        cur = parent;
        continue;
      }
      throw new FileLockError(
        `交接契约账本锁目录路径无法规范化（${code ?? "未知错误"}），已放弃拿锁，以免同进程门闸键不一致破坏互斥；检查账本目录权限后重试。`,
      );
    }
  }
}

function contractLockGateFor(home: string): { key: string; gate: ContractLockGate } {
  const key = contractLockGateKey(home);
  let gate = contractLockGates.get(key);
  if (!gate) {
    gate = { holder: null, waiters: [] };
    contractLockGates.set(key, gate);
  }
  return { key, gate };
}

/** 释放门闸：有 async 等待者就转交队首（holder 直接变 async），否则清登记。 */
function releaseContractLockGate(key: string, gate: ContractLockGate): void {
  while (gate.waiters.length > 0) {
    const next = gate.waiters.shift()!;
    if (next.settled) continue;
    next.settled = true;
    if (next.timer !== undefined) clearTimeout(next.timer);
    gate.holder = "async";
    next.grant();
    return;
  }
  gate.holder = null;
  if (contractLockGates.get(key) === gate) contractLockGates.delete(key);
}

/**
 * 同步面 claim 门闸（第 92 批，vault 第 87 批口径）：同进程
 * 已有持锁者或 async 等待者时立即明示放弃，绝不进同步等待
 * 堵事件循环让 async 持锁方无法释放。
 */
function claimContractLockGateSync(home: string): { key: string; gate: ContractLockGate } {
  const { key, gate } = contractLockGateFor(home);
  if (gate.holder === "async" || (gate.holder === null && gate.waiters.length > 0)) {
    throw new FileLockError(
      "交接契约账本正被同进程异步操作占用（.handover-contracts.lock），同步等待会堵住事件循环、让对方也无法推进，已立即放弃；稍后重试或改用 async 面，不要手动删锁目录。",
    );
  }
  if (gate.holder === "sync") {
    throw new FileLockError(
      "交接契约账本正被同进程同步操作占用（.handover-contracts.lock，锁不可重入），已立即放弃；不要在交接契约临界区内重入，不要手动删锁目录。",
    );
  }
  gate.holder = "sync";
  return { key, gate };
}

/**
 * async 面 claim 门闸（第 92 批）：空闲直接拿；被占则 FIFO
 * 有界排队（deadline 与目录锁共用总预算），释放转交即唤醒，
 * 超时明示同进程占用并出队，不无限挂。
 */
async function claimContractLockGateAsync(
  home: string,
  deadline: number,
): Promise<{ key: string; gate: ContractLockGate }> {
  const { key, gate } = contractLockGateFor(home);
  if (gate.holder === null && gate.waiters.length === 0) {
    gate.holder = "async";
    return { key, gate };
  }
  const timeoutText = `${HANDOVER_CONTRACT_LOCK_WAIT_TIMEOUT_MS / 1000} 秒`;
  await new Promise<void>((grant, reject) => {
    const waiter: ContractLockWaiter = { settled: false, grant, timer: undefined };
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      waiter.settled = true;
      reject(new FileLockError(
        `交接契约账本正被同进程${gate.holder === "sync" ? "同步" : "异步"}操作占用（.handover-contracts.lock），${timeoutText}内没拿到锁；稍后重试，不要手动删锁目录。`,
      ));
      return;
    }
    waiter.timer = setTimeout(() => {
      if (waiter.settled) return;
      waiter.settled = true;
      const idx = gate.waiters.indexOf(waiter);
      if (idx >= 0) gate.waiters.splice(idx, 1);
      if (gate.holder === null && gate.waiters.length === 0 && contractLockGates.get(key) === gate) {
        contractLockGates.delete(key);
      }
      reject(new FileLockError(
        `交接契约账本正被同进程${gate.holder === "sync" ? "同步" : "异步"}操作占用（.handover-contracts.lock），${timeoutText}内没拿到锁；稍后重试，不要手动删锁目录。`,
      ));
    }, remaining);
    gate.waiters.push(waiter);
  });
  return { key, gate };
}

/** 锁目录 owner 的 pid（读不到/格式不对返回 null，不猜占用方）。 */
function readContractLockOwnerPidSync(home: string): number | null {
  try {
    const raw = JSON.parse(
      readFileSync(join(home, ".handover-contracts.lock", "owner.json"), "utf-8"),
    ) as Partial<{ pid: number }>;
    return typeof raw.pid === "number" ? raw.pid : null;
  } catch {
    return null;
  }
}

/**
 * 同步面拿目录锁（第 92 批）：与 async 写面同一把
 * .handover-contracts.lock（fileLock 目录锁，owner/stale/
 * 超时口径不变）。门闸已保证同进程活持锁者不在这里排队，
 * 超时后 owner 仍是本进程 pid 只可能是同进程遗留锁目录或
 * 绕过门闸的同进程代码，文案与 async 面一致明示，不误报
 * 「另一进程占用」。
 */
function acquireContractDirLockSync(home: string): () => void {
  try {
    return acquireFileLock(resolve(home), "handover-contracts", {
      label: "交接契约账本",
      timeoutMs: HANDOVER_CONTRACT_LOCK_WAIT_TIMEOUT_MS,
    });
  } catch (err) {
    if (err instanceof FileLockError && readContractLockOwnerPidSync(home) === process.pid) {
      throw new FileLockError(
        `交接契约账本正被同进程遗留锁目录占用（.handover-contracts.lock），${HANDOVER_CONTRACT_LOCK_WAIT_TIMEOUT_MS / 1000} 秒内没拿到锁；稍后重试，不要手动删锁目录（stale 锁会自动回收）。`,
      );
    }
    throw err;
  }
}

/** 在契约账本锁内跑一段同步读-改-写（临界区内不许 await、不可重入）。 */
function withContractLockSync<T>(home: string, fn: () => T): T {
  const { key, gate } = claimContractLockGateSync(home);
  let releaseDir: () => void;
  try {
    releaseDir = acquireContractDirLockSync(home);
  } catch (err) {
    releaseContractLockGate(key, gate);
    throw err;
  }
  try {
    return fn();
  } finally {
    try {
      releaseDir();
    } finally {
      releaseContractLockGate(key, gate);
    }
  }
}

/** 锁目录 owner 的 pid（async 版，读不到返回 null）。 */
async function readContractLockOwnerPidAsync(home: string): Promise<number | null> {
  try {
    const raw = JSON.parse(
      await readFileAsync(join(home, ".handover-contracts.lock", "owner.json"), "utf-8"),
    ) as Partial<{ pid: number }>;
    return typeof raw.pid === "number" ? raw.pid : null;
  } catch {
    return null;
  }
}

/**
 * 契约账本目录锁（async 版，第 93 批迁移到 fileLock Async 双生）：
 * 同一把 .handover-contracts.lock，owner/stale 口径一致；deadline
 * 与同进程门闸排队共用总预算（剩余预算作超时）；超时文案与同步面
 * 逐字一致（同进程遗留锁目录 vs 另一进程占用，不误报）。
 */
async function acquireContractLockAsync(home: string, deadline: number): Promise<() => Promise<void>> {
  const remaining = Math.max(1, deadline - Date.now());
  try {
    return await acquireFileLockAsync(resolve(home), "handover-contracts", {
      label: "交接契约账本",
      timeoutMs: remaining,
    });
  } catch (err) {
    if (err instanceof FileLockError) {
      const who = (await readContractLockOwnerPidAsync(home)) === process.pid
        ? "同进程遗留锁目录" : "另一进程";
      throw new FileLockError(`交接契约账本正被${who}占用（.handover-contracts.lock），${HANDOVER_CONTRACT_LOCK_WAIT_TIMEOUT_MS / 1000} 秒内没拿到锁；稍后重试，不要手动删锁目录（stale 锁会自动回收）。`);
    }
    throw err;
  }
}

/** 在契约账本锁内跑一段 async 读-改-写（门闸 FIFO + 同一把目录锁）。 */
async function withContractLockAsync<T>(home: string, fn: () => Promise<T>): Promise<T> {
  const gateKey = contractLockGateKey(home);
  if (contractLockContext.getStore()?.has(gateKey)) {
    throw new FileLockError(
      "交接契约账本正被同进程异步操作占用（.handover-contracts.lock，锁不可重入），已立即放弃；不要在交接契约临界区内重入，不要手动删锁目录。",
    );
  }
  const deadline = Date.now() + HANDOVER_CONTRACT_LOCK_WAIT_TIMEOUT_MS;
  const { key, gate } = await claimContractLockGateAsync(home, deadline);
  let release: () => Promise<void>;
  try {
    release = await acquireContractLockAsync(home, deadline);
  } catch (err) {
    releaseContractLockGate(key, gate);
    throw err;
  }
  try {
    const held = new Set(contractLockContext.getStore() ?? []);
    held.add(key);
    return await contractLockContext.run(held, fn);
  } finally {
    try {
      await release();
    } finally {
      releaseContractLockGate(key, gate);
    }
  }
}

/** 仅测试用（第 93 批）：在契约账本锁临界区内跑回调，造 async 重入场景。 */
export async function withHandoverContractLockAsyncForTests<T>(home: string, fn: () => Promise<T>): Promise<T> {
  return withContractLockAsync(home, fn);
}

// 仅测试用（第 92 批）：确定性地以 async/同步身份持住门闸 +
// 目录锁，造同进程 sync/async 抢锁场景，不靠真实临界区时序
// 竞态；生产代码从不调用。释放函数幂等。
export async function holdHandoverContractLockAsyncForTests(home: string): Promise<() => Promise<void>> {
  const deadline = Date.now() + HANDOVER_CONTRACT_LOCK_WAIT_TIMEOUT_MS;
  const { key, gate } = await claimContractLockGateAsync(home, deadline);
  let releaseDir: () => Promise<void>;
  try {
    releaseDir = await acquireContractLockAsync(home, deadline);
  } catch (err) {
    releaseContractLockGate(key, gate);
    throw err;
  }
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    try {
      await releaseDir();
    } finally {
      releaseContractLockGate(key, gate);
    }
  };
}

export function holdHandoverContractLockSyncForTests(home: string): () => void {
  const { key, gate } = claimContractLockGateSync(home);
  let releaseDir: () => void;
  try {
    releaseDir = acquireContractDirLockSync(home);
  } catch (err) {
    releaseContractLockGate(key, gate);
    throw err;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    try {
      releaseDir();
    } finally {
      releaseContractLockGate(key, gate);
    }
  };
}

/** 交付物路径只认成员工作目录内的相对路径（绝对路径、.. 逃逸、空串一律拒绝）。 */
export function validateDeliverablePath(path: string): void {
  if (typeof path !== "string" || !path.trim()) throw new HandoverContractError("交付物路径不能为空");
  const clean = path.trim().split(sep).join("/");
  if (clean.startsWith("/") || /^[a-zA-Z]:/.test(clean)) {
    throw new HandoverContractError(`交付物只认工作目录内的相对路径：${path}`);
  }
  if (clean.split("/").includes("..")) {
    throw new HandoverContractError(`交付物路径不许 .. 逃出工作目录：${path}`);
  }
}

function validateContractInput(input: {
  from: string; to: string; task: string;
  deliverables: HandoverDeliverable[]; checks: HandoverCheck[]; maxRounds: number;
}): void {
  if (!input.from.trim() || !input.to.trim()) throw new HandoverContractError("交接契约要有交活方与统筹（--from / --to）");
  if (input.from.trim() === input.to.trim()) throw new HandoverContractError("不能给自己交接（from 与 to 是同一个 agent）");
  if (!input.task.trim()) throw new HandoverContractError("交接契约要有任务描述（--task）");
  if (input.task.trim().length > 200) throw new HandoverContractError("交接任务一句话最长 200 字");
  if (!input.deliverables.length) throw new HandoverContractError("交接契约至少要有一件交付物（--deliverable）");
  const dIds = new Set<string>();
  for (const d of input.deliverables) {
    if (!d.id || !d.description) throw new HandoverContractError("交付物要有 id 与描述");
    if (dIds.has(d.id)) throw new HandoverContractError(`交付物 id 重复：${d.id}`);
    dIds.add(d.id);
    validateDeliverablePath(d.path);
  }
  if (!input.checks.length) throw new HandoverContractError("交接契约至少要有一项验收（--check）");
  const cIds = new Set<string>();
  for (const c of input.checks) {
    if (!c.id || !c.label) throw new HandoverContractError("验收项要有 id 与标签");
    if (cIds.has(c.id)) throw new HandoverContractError(`验收 id 重复：${c.id}`);
    cIds.add(c.id);
    if (!isKnownChecker(c.checker)) throw new HandoverContractError(`验收项 ${c.id} 的 checker 未知：${c.checker}（先 nyra handover checkers 看能用的）`);
  }
  if (!Number.isInteger(input.maxRounds) || input.maxRounds < 0 || input.maxRounds > MAX_ROUNDS_LIMIT) {
    throw new HandoverContractError(`修正轮次上限是 0–${MAX_ROUNDS_LIMIT} 的整数（默认 ${DEFAULT_MAX_ROUNDS}）`);
  }
}

type CreateHandoverInput = { from: string; to: string; task: string; deliverables: HandoverDeliverable[]; checks: HandoverCheck[]; maxRounds?: number | undefined };

/** 立契约构造核心（双生共用）：归一化 + 校验 + 新契约形状逐字一致。 */
function buildHandoverContract(input: CreateHandoverInput): HandoverContract {
  const full = {
    from: input.from.trim(),
    to: input.to.trim(),
    task: input.task.trim(),
    deliverables: input.deliverables,
    checks: input.checks,
    maxRounds: input.maxRounds ?? DEFAULT_MAX_ROUNDS,
  };
  validateContractInput(full);
  const at = nowIso();
  return {
    id: newHandoverContractId(),
    ...full,
    roundsUsed: 0,
    status: "pending",
    packageId: null,
    attempts: [],
    createdAt: at,
    updatedAt: at,
  };
}

function contractCreatedAudit(contract: HandoverContract): Record<string, unknown> {
  return {
    action: "contract_created", contract_id: contract.id, from: contract.from, to: contract.to,
    deliverables: contract.deliverables.length, checks: contract.checks.length, max_rounds: contract.maxRounds,
  };
}

/**
 * 立一份交接契约（待验收）。只记元数据进审计，不记任务原文以外的敏感内容。
 * @deprecated 第 91 批登记：async 路径改用 createHandoverContractAsync；同步版保留兼容。
 */
export function createHandoverContract(home: string, input: CreateHandoverInput): HandoverContract {
  const contract = buildHandoverContract(input);
  return withContractLockSync(home, () => {
    const store = loadHandoverContractStore(home);
    store.contracts.push(contract);
    saveHandoverContractStoreLocked(home, store);
    appendHandoverContractAuditLocked(home, contractCreatedAudit(contract));
    return contract;
  });
}

/** createHandoverContract 的 async 等价（第 91 批）：校验在锁外、
 * 读-改-写进契约账本锁，口径同同步版。 */
export async function createHandoverContractAsync(home: string, input: CreateHandoverInput): Promise<HandoverContract> {
  const contract = buildHandoverContract(input);
  return withContractLockAsync(home, async () => {
    const store = await loadHandoverContractStoreAsync(home);
    store.contracts.push(contract);
    await saveHandoverContractStoreAsyncLocked(home, store);
    await appendHandoverContractAuditAsyncLocked(home, contractCreatedAudit(contract));
    return contract;
  });
}

/**
 * @deprecated 第 91 批登记：async 路径改用 getHandoverContractAsync；同步版保留兼容。
 */
export function getHandoverContract(home: string, id: string): HandoverContract | null {
  return loadHandoverContractStore(home).contracts.find((c) => c.id === id) ?? null;
}

/** getHandoverContract 的 async 等价（第 91 批），口径同同步版。 */
export async function getHandoverContractAsync(home: string, id: string): Promise<HandoverContract | null> {
  return (await loadHandoverContractStoreAsync(home)).contracts.find((c) => c.id === id) ?? null;
}

/** 契约过滤核心（双生共用）。 */
function filterHandoverContracts(
  contracts: HandoverContract[],
  filter?: { status?: HandoverContractStatus | undefined; from?: string | undefined; to?: string | undefined },
): HandoverContract[] {
  return contracts.filter((c) => {
    if (filter?.status && c.status !== filter.status) return false;
    if (filter?.from && c.from !== filter.from) return false;
    if (filter?.to && c.to !== filter.to) return false;
    return true;
  });
}

/**
 * @deprecated 第 91 批登记：async 路径改用 listHandoverContractsAsync；同步版保留兼容。
 */
export function listHandoverContracts(home: string, filter?: { status?: HandoverContractStatus | undefined; from?: string | undefined; to?: string | undefined }): HandoverContract[] {
  return filterHandoverContracts(loadHandoverContractStore(home).contracts, filter);
}

/** listHandoverContracts 的 async 等价（第 91 批），口径同同步版。 */
export async function listHandoverContractsAsync(home: string, filter?: { status?: HandoverContractStatus | undefined; from?: string | undefined; to?: string | undefined }): Promise<HandoverContract[]> {
  return filterHandoverContracts((await loadHandoverContractStoreAsync(home)).contracts, filter);
}

/** saveOne：调用方须持契约账本锁（读-改-写同临界区，第 92 批）。 */
function saveOne(home: string, contract: HandoverContract): void {
  const store = loadHandoverContractStore(home);
  const idx = store.contracts.findIndex((c) => c.id === contract.id);
  if (idx < 0) throw new HandoverContractError(`找不到交接契约 ${contract.id}`);
  contract.updatedAt = nowIso();
  store.contracts[idx] = contract;
  saveHandoverContractStoreLocked(home, store);
}

/** saveOne 的 async 等价：调用方须持契约账本锁（读-改-写同临界区）。 */
async function saveOneAsync(home: string, contract: HandoverContract): Promise<void> {
  const store = await loadHandoverContractStoreAsync(home);
  const idx = store.contracts.findIndex((c) => c.id === contract.id);
  if (idx < 0) throw new HandoverContractError(`找不到交接契约 ${contract.id}`);
  contract.updatedAt = nowIso();
  store.contracts[idx] = contract;
  await saveHandoverContractStoreAsyncLocked(home, store);
}

/** 挂包判定核心（双生共用）：不存在/非待验收/已挂包文案逐字一致。 */
function linkContractCore(contract: HandoverContract | null, contractId: string, packageId: string): HandoverContract {
  if (!contract) throw new HandoverContractError(`找不到交接契约 ${contractId}`);
  if (contract.status !== "pending") throw new HandoverContractError(`交接契约 ${contractId} 不是待验收（当前 ${HANDOVER_CONTRACT_STATUS_LABELS[contract.status]}），不能再挂包`);
  if (contract.packageId) throw new HandoverContractError(`交接契约 ${contractId} 已挂到包 ${contract.packageId} 上，一份契约只挂一个包`);
  contract.packageId = packageId;
  return contract;
}

/**
 * 把交接契约挂到一份 GROK-4 交接包上（包 id 只记元数据，不复制包内容）。
 * @deprecated 第 91 批登记：async 路径改用 linkHandoverPackageAsync；同步版保留兼容。
 */
export function linkHandoverPackage(home: string, contractId: string, packageId: string): HandoverContract {
  return withContractLockSync(home, () => {
    const contract = linkContractCore(getHandoverContract(home, contractId), contractId, packageId);
    saveOne(home, contract);
    appendHandoverContractAuditLocked(home, { action: "contract_linked", contract_id: contract.id, package_id: packageId });
    return contract;
  });
}

/** linkHandoverPackage 的 async 等价（第 91 批）：判定与落盘同进
 * 契约账本锁，并发挂包只有一个赢，口径同同步版。 */
export async function linkHandoverPackageAsync(home: string, contractId: string, packageId: string): Promise<HandoverContract> {
  return withContractLockAsync(home, async () => {
    const contract = linkContractCore(await getHandoverContractAsync(home, contractId), contractId, packageId);
    await saveOneAsync(home, contract);
    await appendHandoverContractAuditAsyncLocked(home, { action: "contract_linked", contract_id: contract.id, package_id: packageId });
    return contract;
  });
}

/** 交付物判定尾（双生共用）：越界/符号链接/非普通文件/空文件文案逐字一致。 */
function deliverableVerdict(
  d: HandoverDeliverable,
  real: string,
  realWorkdir: string,
  st: { isSymbolicLink(): boolean; isFile(): boolean; size: number },
): HandoverCheckItem {
  const base: HandoverCheckItem = { id: d.id, label: `交付物 ${d.id}：${d.description}`, kind: "deliverable", passed: false, detail: "", evidence: null };
  // 与缺口 25 修补第二轮 + Pi Bot 第 1 条修补同口径：realpath 只用于越界比较，
  // 返回值与证据一律用词法路径（下游按字符串比路径；macOS 上 /var 与 /private/var 是同一目录）。
  if (real !== realWorkdir && !real.startsWith(realWorkdir + sep)) {
    return { ...base, detail: `文件越界（.. 不许逃出工作目录）：${d.path}` };
  }
  if (st.isSymbolicLink()) return { ...base, detail: `文件是符号链接，不跟（防工作目录外偷渡）：${d.path}` };
  if (!st.isFile()) return { ...base, detail: `不是普通文件：${d.path}` };
  if (st.size === 0) return { ...base, detail: `文件是空的：${d.path}` };
  return { ...base, passed: true, detail: `文件在工作目录里，非空（${st.size} 字节）：${d.path}`, evidence: d.path };
}

function deliverableBase(d: HandoverDeliverable): HandoverCheckItem {
  return { id: d.id, label: `交付物 ${d.id}：${d.description}`, kind: "deliverable", passed: false, detail: "", evidence: null };
}

/** 交付物核对：存在、是普通文件、不是符号链接、非空。realpath 只用于越界比较，不改写返回值。 */
function checkDeliverable(workdir: string, d: HandoverDeliverable): HandoverCheckItem {
  const base = deliverableBase(d);
  const lexical = resolve(workdir, d.path.split("/").join(sep));
  let real: string;
  let realWorkdir: string;
  try {
    if (!existsSync(lexical)) return { ...base, detail: `文件不在工作目录里：${d.path}` };
    real = realpathSync(lexical);
    realWorkdir = realpathSync(workdir);
  } catch {
    return { ...base, detail: `文件读不到：${d.path}` };
  }
  let st;
  try {
    st = lstatSync(lexical);
  } catch {
    return { ...base, detail: `文件读不到：${d.path}` };
  }
  return deliverableVerdict(d, real, realWorkdir, st);
}

/** checkDeliverable 的 async 等价（第 91 批）：存在/realpath/lstat 走
 * fs/promises，判定尾与文案同同步版。 */
async function checkDeliverableAsync(workdir: string, d: HandoverDeliverable): Promise<HandoverCheckItem> {
  const base = deliverableBase(d);
  const lexical = resolve(workdir, d.path.split("/").join(sep));
  let real: string;
  let realWorkdir: string;
  try {
    try {
      await accessAsync(lexical);
    } catch {
      return { ...base, detail: `文件不在工作目录里：${d.path}` };
    }
    real = await realpathAsync(lexical);
    realWorkdir = await realpathAsync(workdir);
  } catch {
    return { ...base, detail: `文件读不到：${d.path}` };
  }
  let st;
  try {
    st = await lstatAsync(lexical);
  } catch {
    return { ...base, detail: `文件读不到：${d.path}` };
  }
  return deliverableVerdict(d, real, realWorkdir, st);
}

export interface CheckHandoverInput {
  /** 成员的工作目录（交付物与 file-exists 类验收的核对地）。 */
  workdir: string;
  /** 任务最终输出文本（output-contains 的核对对象；不给则为空串）。 */
  outputText?: string;
  /** 工具轨迹：按执行顺序的工具名（trajectory-contains / no-tool 的核对对象）。 */
  trajectory?: string[];
}

export interface CheckHandoverOpts {
  /** 有 runId 时把结论写进该运行记录并记事件；没有时只写账本与审计（与缺口 29 的 verifyContract 同口径）。 */
  runId?: string | null;
}

export interface CheckHandoverResult {
  contract: HandoverContract;
  attempt: HandoverAttempt;
  verdict: HandoverVerdict;
  /** 给统筹 / 成员看的一句话（过了是唤醒，打回是待改清单，停下是等人定夺）。 */
  text: string;
  /** 信任阶梯记没记（未登记的主体不记，只对已登记的主体生效）。 */
  trustRecorded: boolean;
}

function checkerInputFor(contract: HandoverContract, input: CheckHandoverInput): CheckerInput {
  return {
    workdir: input.workdir,
    worktreePath: null,
    changedFiles: contract.deliverables.map((d) => d.path),
    diffStat: null,
    title: contract.task,
    summary: (input.outputText ?? "").slice(0, 500),
    outputText: input.outputText ?? "",
    trajectory: input.trajectory ?? [],
    spentUsd: null,
  };
}

/** 信任阶梯记一笔：验收通过记成功、打回或停下记违规（清零本级连续成功计数）。未登记的主体不记、也不抛错。 */
function recordTrust(home: string, agent: string, outcome: "success" | "violation", action: string, runId: string | null | undefined): boolean {
  try {
    recordEvidence(home, "agent", agent, outcome, { action, note: `交接契约验收：${action}`, runId: runId ?? null });
    return true;
  } catch (err: unknown) {
    if (err instanceof TrustLadderError) return false;
    throw err;
  }
}

function verdictEventType(attempt: HandoverAttempt): string {
  return attempt.verdict === "accepted"
    ? "handover_contract_accepted"
    : attempt.verdict === "sent-back"
      ? "handover_contract_sent_back"
      : "handover_contract_stopped";
}

function emitVerdictEvent(home: string, runId: string | null | undefined, contract: HandoverContract, attempt: HandoverAttempt): void {
  if (!runId) return;
  try {
    const store = new RunStore(join(home, "runs"));
    store.appendEvent(runId, verdictEventType(attempt), {
      contract_id: contract.id, from: contract.from, to: contract.to,
      round: attempt.round, passed: attempt.passedCount, total: attempt.total,
    });
  } catch { /* 运行记录写失败不推翻验收结论本身；账本与审计里有 attempt */ }
}

/** emitVerdictEvent 的 async 等价（第 91 批）：运行事件走 RunStore async 面。 */
async function emitVerdictEventAsync(home: string, runId: string | null | undefined, contract: HandoverContract, attempt: HandoverAttempt): Promise<void> {
  if (!runId) return;
  try {
    const store = new RunStore(join(home, "runs"));
    await store.appendEventAsync(runId, verdictEventType(attempt), {
      contract_id: contract.id, from: contract.from, to: contract.to,
      round: attempt.round, passed: attempt.passedCount, total: attempt.total,
    });
  } catch { /* 运行记录写失败不推翻验收结论本身；账本与审计里有 attempt */ }
}

/** 验收前置校验核心（双生共用）：契约不存在/状态不对文案逐字一致。 */
function checkContractPrecheck(contract: HandoverContract | null, contractId: string): HandoverContract {
  if (!contract) throw new HandoverContractError(`找不到交接契约 ${contractId}`);
  if (contract.status !== "pending" && contract.status !== "sent-back") {
    throw new HandoverContractError(`交接契约 ${contractId} 当前是${HANDOVER_CONTRACT_STATUS_LABELS[contract.status]}，不能再验收（停下等人的须先 resolve 或 close）`);
  }
  return contract;
}

/**
 * 验收结论核心（第 91 批抽出，同步/async 双生共用）：逐项结果已算好
 * 时定 verdict、推进轮次/状态、拼 attempt 与给人看的文案，逐字不变。
 */
function applyCheckVerdict(
  contract: HandoverContract,
  items: HandoverCheckItem[],
): { attempt: HandoverAttempt; verdict: HandoverVerdict; text: string } {
  const round = contract.roundsUsed + 1;
  const passedCount = items.filter((i) => i.passed).length;
  const allPass = passedCount === items.length;
  const verdict: HandoverVerdict = allPass ? "accepted" : round <= contract.maxRounds ? "sent-back" : "stopped";
  if (verdict === "sent-back") contract.roundsUsed = round;
  if (verdict === "stopped") contract.roundsUsed = Math.max(contract.roundsUsed, round);
  const attempt: HandoverAttempt = {
    at: nowIso(), round, passed: allPass, passedCount, total: items.length, items, verdict,
  };
  contract.attempts.push(attempt);
  if (contract.attempts.length > MAX_ATTEMPTS_PER_CONTRACT) contract.attempts = contract.attempts.slice(-MAX_ATTEMPTS_PER_CONTRACT);
  contract.status = verdict === "accepted" ? "accepted" : verdict === "sent-back" ? "sent-back" : "stopped";
  const failed = items.filter((i) => !i.passed);
  const text = verdict === "accepted"
    ? `统筹请看：${contract.from} 交的活已通过程序验收（${passedCount}/${items.length} 项全过，第 ${round} 轮），可以汇总了。`
    : verdict === "sent-back"
      ? `打回给 ${contract.from}（第 ${round}/${contract.maxRounds} 轮）：${failed.map((i) => `${i.label}——${i.detail}`).join("；")}。改完再交，轮次用完就停下等人。`
      : `停下等人：${contract.from} 交的活第 ${round} 轮仍没过（${failed.map((i) => `${i.label}——${i.detail}`).join("；")}），修正轮次已用完，须人看一眼再定夺（nyra handover contract resolve ${contract.id} --yes 认下，或 close 放弃）。`;
  return { attempt, verdict, text };
}

function contractCheckedAudit(contract: HandoverContract, attempt: HandoverAttempt): Record<string, unknown> {
  return {
    action: "contract_checked", contract_id: contract.id, from: contract.from, to: contract.to,
    round: attempt.round, verdict: attempt.verdict, passed: attempt.passedCount, total: attempt.total,
    failed: attempt.items.filter((i) => !i.passed).map((i) => i.id),
  };
}

function recordCheckTrust(home: string, contract: HandoverContract, verdict: HandoverVerdict, opts: CheckHandoverOpts): boolean {
  return recordTrust(
    home, contract.from,
    verdict === "accepted" ? "success" : "violation",
    verdict === "accepted" ? "handover_contract_accepted" : verdict === "sent-back" ? "handover_contract_sent_back" : "handover_contract_stopped",
    opts.runId,
  );
}

/** recordTrust 的 async 等价（第 92 批）：信任账本走 recordEvidenceAsync。 */
async function recordCheckTrustAsync(home: string, contract: HandoverContract, verdict: HandoverVerdict, opts: CheckHandoverOpts): Promise<boolean> {
  const outcome = verdict === "accepted" ? "success" : "violation";
  const action = verdict === "accepted" ? "handover_contract_accepted" : verdict === "sent-back" ? "handover_contract_sent_back" : "handover_contract_stopped";
  try {
    await recordEvidenceAsync(home, "agent", contract.from, outcome, { action, note: `交接契约验收：${action}`, runId: opts.runId ?? null });
    return true;
  } catch (err: unknown) {
    if (err instanceof TrustLadderError) return false;
    throw err;
  }
}

/**
 * 程序验收一次交接契约（确定性，不调模型、不花 token）：
 * 交付物逐件核对（存在、普通文件、非符号链接、非空）+ 验收项逐项跑 checker。
 * 全过 → 已接受（唤醒统筹）；不过且还有轮次 → 已打回（轮次 +1）；不过且
 * 轮次用完 → 已停下等人。结论记 attempt（最近 20 条）+ 审计 +（有 runId
 * 时）运行事件；打回与停下同时记一次信任阶梯违规，通过记一次成功。
 * @deprecated 第 91 批登记：async 路径改用 checkHandoverContractAsync；同步版保留兼容。
 */
export function checkHandoverContract(
  home: string,
  contractId: string,
  input: CheckHandoverInput,
  opts: CheckHandoverOpts = {},
): CheckHandoverResult {
  // 第 92 批：整段验收进契约账本锁（与 async 面同一把），
  // 并发 sync/async 验收轮次不重叠、不丢 attempt。
  return withContractLockSync(home, () => checkHandoverContractLocked(home, contractId, input, opts));
}

/** checkHandoverContract 内核：调用方须持契约账本锁（第 92 批）。 */
function checkHandoverContractLocked(
  home: string,
  contractId: string,
  input: CheckHandoverInput,
  opts: CheckHandoverOpts = {},
): CheckHandoverResult {
  const contract = checkContractPrecheck(getHandoverContract(home, contractId), contractId);
  if (!input.workdir || !existsSync(input.workdir)) {
    throw new HandoverContractError(`工作目录不存在：${input.workdir ?? ""}（验收须给 --workdir）`);
  }
  const items: HandoverCheckItem[] = [];
  for (const d of contract.deliverables) items.push(checkDeliverable(input.workdir, d));
  const ci = checkerInputFor(contract, input);
  for (const c of contract.checks) {
    const r = runChecker(c.checker, ci);
    items.push({ id: c.id, label: c.label, kind: "acceptance", passed: r.passed, detail: r.detail, evidence: r.evidence });
  }
  const { attempt, verdict, text } = applyCheckVerdict(contract, items);
  saveOne(home, contract);
  appendHandoverContractAuditLocked(home, contractCheckedAudit(contract, attempt));
  emitVerdictEvent(home, opts.runId, contract, attempt);
  const trustRecorded = recordCheckTrust(home, contract, verdict, opts);
  return { contract, attempt, verdict, text, trustRecorded };
}

/**
 * checkHandoverContract 的 async 等价（第 91 批，90 批登记收口）：
 * 契约读/交付物核对/落盘/审计/运行事件走 fs/promises，整段进契约
 * 账本锁（并发验收轮次不重叠），校验顺序/结论核心/文案逐字一致。
 * checker 与信任阶梯第 92 批已切 async 原语。
 */
export async function checkHandoverContractAsync(
  home: string,
  contractId: string,
  input: CheckHandoverInput,
  opts: CheckHandoverOpts = {},
): Promise<CheckHandoverResult> {
  return withContractLockAsync(home, async () => {
    const contract = checkContractPrecheck(await getHandoverContractAsync(home, contractId), contractId);
    let workdirOk = false;
    if (input.workdir) {
      try {
        await accessAsync(input.workdir);
        workdirOk = true;
      } catch { workdirOk = false; }
    }
    if (!workdirOk) {
      throw new HandoverContractError(`工作目录不存在：${input.workdir ?? ""}（验收须给 --workdir）`);
    }
    const items: HandoverCheckItem[] = [];
    for (const d of contract.deliverables) items.push(await checkDeliverableAsync(input.workdir, d));
    const ci = checkerInputFor(contract, input);
    for (const c of contract.checks) {
      const r = await runCheckerAsync(c.checker, ci);
      items.push({ id: c.id, label: c.label, kind: "acceptance", passed: r.passed, detail: r.detail, evidence: r.evidence });
    }
    const { attempt, verdict, text } = applyCheckVerdict(contract, items);
    await saveOneAsync(home, contract);
    await appendHandoverContractAuditAsyncLocked(home, contractCheckedAudit(contract, attempt));
    await emitVerdictEventAsync(home, opts.runId, contract, attempt);
    const trustRecorded = await recordCheckTrustAsync(home, contract, verdict, opts);
    return { contract, attempt, verdict, text, trustRecorded };
  });
}

/** resolve 判定核心（双生共用）。 */
function resolveContractCore(contract: HandoverContract | null, contractId: string): HandoverContract {
  if (!contract) throw new HandoverContractError(`找不到交接契约 ${contractId}`);
  if (contract.status !== "stopped") {
    throw new HandoverContractError(`交接契约 ${contractId} 当前是${HANDOVER_CONTRACT_STATUS_LABELS[contract.status]}，只有“已停下等人”的才能 resolve`);
  }
  contract.status = "resolved";
  return contract;
}

/**
 * 人工定夺：停下等人的契约由人看过后认下（终态；人说了算，程序不再拦）。
 * @deprecated 第 91 批登记：async 路径改用 resolveHandoverContractAsync；同步版保留兼容。
 */
export function resolveHandoverContract(home: string, contractId: string, by: string): HandoverContract {
  return withContractLockSync(home, () => {
    const contract = resolveContractCore(getHandoverContract(home, contractId), contractId);
    saveOne(home, contract);
    appendHandoverContractAuditLocked(home, { action: "contract_resolved", contract_id: contract.id, from: contract.from, to: contract.to, by });
    return contract;
  });
}

/** resolveHandoverContract 的 async 等价（第 91 批），口径同同步版。 */
export async function resolveHandoverContractAsync(home: string, contractId: string, by: string): Promise<HandoverContract> {
  return withContractLockAsync(home, async () => {
    const contract = resolveContractCore(await getHandoverContractAsync(home, contractId), contractId);
    await saveOneAsync(home, contract);
    await appendHandoverContractAuditAsyncLocked(home, { action: "contract_resolved", contract_id: contract.id, from: contract.from, to: contract.to, by });
    return contract;
  });
}

/** close 判定核心（双生共用）。 */
function closeContractCore(contract: HandoverContract | null, contractId: string): HandoverContract {
  if (!contract) throw new HandoverContractError(`找不到交接契约 ${contractId}`);
  if (contract.status === "accepted" || contract.status === "resolved" || contract.status === "closed") {
    throw new HandoverContractError(`交接契约 ${contractId} 已经是${HANDOVER_CONTRACT_STATUS_LABELS[contract.status]}，不能再放弃`);
  }
  contract.status = "closed";
  return contract;
}

/**
 * 放弃一份契约（终态；待验收、已打回、已停下等人的都能放弃）。
 * @deprecated 第 91 批登记：async 路径改用 closeHandoverContractAsync；同步版保留兼容。
 */
export function closeHandoverContract(home: string, contractId: string, by: string): HandoverContract {
  return withContractLockSync(home, () => {
    const contract = closeContractCore(getHandoverContract(home, contractId), contractId);
    saveOne(home, contract);
    appendHandoverContractAuditLocked(home, { action: "contract_closed", contract_id: contract.id, from: contract.from, to: contract.to, by });
    return contract;
  });
}

/** closeHandoverContract 的 async 等价（第 91 批），口径同同步版。 */
export async function closeHandoverContractAsync(home: string, contractId: string, by: string): Promise<HandoverContract> {
  return withContractLockAsync(home, async () => {
    const contract = closeContractCore(await getHandoverContractAsync(home, contractId), contractId);
    await saveOneAsync(home, contract);
    await appendHandoverContractAuditAsyncLocked(home, { action: "contract_closed", contract_id: contract.id, from: contract.from, to: contract.to, by });
    return contract;
  });
}

/** 契约内容指纹（任务 + 交付物 + 验收项；时间戳与状态不进指纹）。 */
export function handoverContractHash(contract: Pick<HandoverContract, "task" | "deliverables" | "checks">): string {
  const body = JSON.stringify({
    task: contract.task,
    deliverables: contract.deliverables,
    checks: contract.checks.map((c) => ({ id: c.id, label: c.label, checker: c.checker })),
  });
  return createHash("sha256").update(body, "utf-8").digest("hex");
}

export function formatHandoverContract(contract: HandoverContract): string {
  const lines = [
    `交接契约 ${contract.id} [${HANDOVER_CONTRACT_STATUS_LABELS[contract.status]}]`,
    ` ${contract.from} → ${contract.to}；任务：${contract.task}`,
    ` 内容指纹：${handoverContractHash(contract).slice(0, 12)}…`,
    ` 修正轮次：已用 ${contract.roundsUsed}/${contract.maxRounds} 轮`,
    ...(contract.packageId ? [` 挂到的交接包：${contract.packageId}`] : []),
    ` 交付物（${contract.deliverables.length} 件）：`,
    ...contract.deliverables.map((d) => `  - ${d.id}：${d.path}——${d.description}`),
    ` 验收项（${contract.checks.length} 项，确定性、不调模型）：`,
    ...contract.checks.map((c) => `  - ${c.id} ${c.label}（checker：${c.checker}）`),
  ];
  const latest = contract.attempts[contract.attempts.length - 1];
  if (latest) {
    lines.push(` 最近一次验收（第 ${latest.round} 轮，${HANDOVER_VERDICT_LABELS[latest.verdict]}，${latest.passedCount}/${latest.total} 项通过）：`);
    for (const item of latest.items) {
      lines.push(`  - ${item.passed ? "通过" : "未过"} ${item.label}——${item.detail}`);
    }
  } else {
    lines.push(" 未验收过。");
  }
  return lines.join("\n");
}
