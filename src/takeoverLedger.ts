// src/takeoverLedger.ts — 缺口 50 第二批：接管（take the wheel）的账本。
//
// 叶子模块：只依赖 node:fs / node:path / node:crypto，不 import 任何 src
// 模块——src/kanban.ts 的启动守卫（接管期间禁启动任务）也要读它，叶子
// 才能避免 kanban → botTakeover → kanban 的循环导入。业务逻辑与 CLI
// 在 src/botTakeover.ts 里。
//
// 账本 ~/.nyra/takeovers.json 原子写 0600，损坏先备份再抛错（不静默重建）。
// 一条记录就是一次接管：谁、何时、为什么、暂停了哪几个任务、交还时做了
// 什么、Bot 从哪一步继续。审计字段里不记密码/验证码/支付信息原文——
// 交还时填的 did / resumeFrom 先过第一批的确定性打码（botTakeover 里做）。
//
// 第 90 批：补 Async 双生（共用解码核，文案/损坏备份/fail-closed 逐字
// 一致），同步版标 @deprecated 保留。写临界区此前无锁（多进程
// last-writer-wins、两场接管可同时过检查），本批同步与 async 共用同一
// 把目录锁 .takeover-ledger.lock（owner/stale/10 秒超时口径同
// fileLock；叶子模块不 import src，锁在本文件内实现）。行为变化：
// 拿不到锁超时抛 TakeoverLockError fail-closed，不再静默覆盖。读侧
// 不加锁（rename 原子写读不到撕裂）。
import { randomBytes } from "node:crypto";
import {
  closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync,
  renameSync, rmSync, statSync, writeFileSync, writeSync,
} from "node:fs";
import {
  mkdir as mkdirAsync, open as openAsync, readFile as readFileAsync,
  rename as renameAsync, rm as rmAsync, stat as statAsync,
  writeFile as writeFileAsync,
} from "node:fs/promises";
import { join } from "node:path";

export const TAKEOVERS_FILE = "takeovers.json";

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
    renameSync(tmp, path);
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
    await renameAsync(tmp, path);
  } catch (err) {
    try { await rmAsync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

/** 账本损坏标记（第 90 批共用解码核）：调用方先把原文件 rename 备份到
 * backup 再抛 Error（结构不对不备份，口径同旧版）。 */
class CorruptTakeoverLedger extends Error {
  constructor(readonly backup: string, message: string) {
    super(message);
    this.name = "CorruptTakeoverLedger";
  }
}

/** 结构不对标记：不备份、原样抛（口径同旧版）。 */
class StructureTakeoverLedger extends Error {}

function corruptTakeover(path: string, err: unknown): CorruptTakeoverLedger {
  const backup = `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  return new CorruptTakeoverLedger(
    backup,
    `${TAKEOVERS_FILE} 已损坏，已备份到 ${backup}，请检查后再试：${err instanceof Error ? err.message : String(err)}`,
  );
}

/** 解接管账本文本（同步/async 共用核心）：损坏/结构不对的文案逐字同旧版。 */
function decodeTakeoverLedger(text: string, path: string): TakeoverLedger {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw corruptTakeover(path, err);
  }
  if (!isPlainObject(parsed) || !Array.isArray(parsed["takeovers"])) {
    throw new StructureTakeoverLedger(`${TAKEOVERS_FILE} 结构不对（须含 takeovers 列表）`);
  }
  return { version: 1, takeovers: parsed["takeovers"] as TakeoverRecord[] };
}

/**
 * 读接管账本：没有返回空账本；损坏先备份再抛错（不静默重建）。
 * @deprecated 第 90 批登记：async 路径改用 loadTakeoverLedgerAsync；同步版保留兼容。
 */
export function loadTakeoverLedger(home: string): TakeoverLedger {
  const path = takeoverLedgerPath(home);
  if (!existsSync(path)) return { version: 1, takeovers: [] };
  try {
    return decodeTakeoverLedger(readFileSync(path, "utf-8"), path);
  } catch (err) {
    // 读失败与解析失败同口径（旧版两者在同一 try 里）：先备份再抛。
    if (err instanceof StructureTakeoverLedger) throw new Error(err.message);
    const corrupt = err instanceof CorruptTakeoverLedger ? err : corruptTakeover(path, err);
    try { renameSync(path, corrupt.backup); } catch { /* ignore */ }
    throw new Error(corrupt.message);
  }
}

/** loadTakeoverLedger 的 async 等价（第 90 批）：损坏备份/文案逐字一致。 */
export async function loadTakeoverLedgerAsync(home: string): Promise<TakeoverLedger> {
  const path = takeoverLedgerPath(home);
  let text: string;
  try {
    text = await readFileAsync(path, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { version: 1, takeovers: [] };
    const corrupt = corruptTakeover(path, err);
    try { await renameAsync(path, corrupt.backup); } catch { /* ignore */ }
    throw new Error(corrupt.message);
  }
  try {
    return decodeTakeoverLedger(text, path);
  } catch (err) {
    if (err instanceof CorruptTakeoverLedger) {
      try { await renameAsync(path, err.backup); } catch { /* ignore */ }
      throw new Error(err.message);
    }
    if (err instanceof StructureTakeoverLedger) throw new Error(err.message);
    throw err;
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
// 账本写锁（第 90 批）：同步与 async 共用同一把目录锁
// .takeover-ledger.lock，护接管/交还的「查-改-写」临界区；
// owner/stale/超时口径同 fileLock.acquireFileLock（叶子模块不 import
// src，本地实现），async 版轮询不阻塞事件循环。锁序：接管锁 → 任务板
// 锁（接管内暂停任务），任务板侧只读接管账本不拿此锁，不成环。
// ---------------------------------------------------------------------------

export class TakeoverLockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TakeoverLockError";
  }
}

const TAKEOVER_LOCK_NAME = "takeover-ledger";
const TAKEOVER_LOCK_LABEL = "接管账本";
const TAKEOVER_LOCK_TIMEOUT_MS = 10_000;
const TAKEOVER_LOCK_STALE_MS = 30_000;

interface TakeoverLockOwner { pid: number; createdAt: number; token: string }

function takeoverLockTimeoutError(): TakeoverLockError {
  return new TakeoverLockError(
    `${TAKEOVER_LOCK_LABEL}正被另一进程占用（.${TAKEOVER_LOCK_NAME}.lock），${TAKEOVER_LOCK_TIMEOUT_MS / 1000} 秒内没拿到锁；稍后重试，不要手动删锁目录（stale 锁会自动回收）。`,
  );
}

function isPidAliveLocal(pid: number | null | undefined): boolean {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code !== "ESRCH";
  }
}

function parseLockOwner(raw: string): TakeoverLockOwner | null {
  try {
    const parsed = JSON.parse(raw) as Partial<TakeoverLockOwner>;
    if (typeof parsed.pid !== "number" || typeof parsed.createdAt !== "number") return null;
    return { pid: parsed.pid, createdAt: parsed.createdAt, token: typeof parsed.token === "string" ? parsed.token : "" };
  } catch {
    return null;
  }
}

function lockIsStale(owner: TakeoverLockOwner | null, ageMs: number): boolean {
  return (owner !== null && (!isPidAliveLocal(owner.pid) || Date.now() - owner.createdAt > TAKEOVER_LOCK_STALE_MS)) ||
    (owner === null && ageMs > TAKEOVER_LOCK_STALE_MS);
}

function readLockOwnerSync(dir: string): TakeoverLockOwner | null {
  try {
    return parseLockOwner(readFileSync(join(dir, "owner.json"), "utf-8"));
  } catch {
    return null;
  }
}

function lockAgeMsSync(dir: string, owner: TakeoverLockOwner | null): number {
  if (owner) return Date.now() - owner.createdAt;
  try {
    return Date.now() - statSync(dir).mtimeMs;
  } catch {
    return 0;
  }
}

/** 在接管账本锁内跑一段同步临界区（临界区内不许 await）。 */
export function withTakeoverLedgerLock<T>(home: string, fn: () => T): T {
  mkdirSync(home, { recursive: true });
  const dir = join(home, `.${TAKEOVER_LOCK_NAME}.lock`);
  const me: TakeoverLockOwner = { pid: process.pid, createdAt: Date.now(), token: randomBytes(6).toString("hex") };
  const deadline = Date.now() + TAKEOVER_LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      mkdirSync(dir);
      try {
        writeFileSync(join(dir, "owner.json"), JSON.stringify(me), "utf-8");
      } catch { /* owner 写不上不影响锁本身，stale 判断回落到目录 mtime */ }
      try {
        return fn();
      } finally {
        const grave = `${dir}.rel-${process.pid}-${me.token}`;
        try {
          renameSync(dir, grave);
          const cur = readLockOwnerSync(grave);
          if (cur && cur.pid === me.pid && cur.token === me.token) {
            try { rmSync(grave, { recursive: true, force: true }); } catch { /* ignore */ }
          } else {
            try { renameSync(grave, dir); } catch {
              try { rmSync(grave, { recursive: true, force: true }); } catch { /* ignore */ }
            }
          }
        } catch { /* 锁已被回收/不存在，无事可做 */ }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
      const owner = readLockOwnerSync(dir);
      if (lockIsStale(owner, lockAgeMsSync(dir, owner))) {
        const grave = `${dir}.stale-${process.pid}-${randomBytes(4).toString("hex")}`;
        try {
          renameSync(dir, grave);
        } catch {
          continue;
        }
        const cur = readLockOwnerSync(grave);
        if (lockIsStale(cur, lockAgeMsSync(grave, cur))) {
          try { rmSync(grave, { recursive: true, force: true }); } catch { /* ignore */ }
        } else {
          try { renameSync(grave, dir); } catch {
            try { rmSync(grave, { recursive: true, force: true }); } catch { /* ignore */ }
          }
        }
        continue;
      }
      if (Date.now() > deadline) throw takeoverLockTimeoutError();
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

async function readLockOwnerAsync(dir: string): Promise<TakeoverLockOwner | null> {
  try {
    return parseLockOwner(await readFileAsync(join(dir, "owner.json"), "utf-8"));
  } catch {
    return null;
  }
}

async function lockAgeMsAsync(dir: string, owner: TakeoverLockOwner | null): Promise<number> {
  if (owner) return Date.now() - owner.createdAt;
  try {
    return Date.now() - (await statAsync(dir)).mtimeMs;
  } catch {
    return 0;
  }
}

/** 在接管账本锁内跑一段 async 临界区（与同步版同一把锁，轮询不阻塞事件循环）。 */
export async function withTakeoverLedgerLockAsync<T>(home: string, fn: () => Promise<T>): Promise<T> {
  await mkdirAsync(home, { recursive: true });
  const dir = join(home, `.${TAKEOVER_LOCK_NAME}.lock`);
  const me: TakeoverLockOwner = { pid: process.pid, createdAt: Date.now(), token: randomBytes(6).toString("hex") };
  const deadline = Date.now() + TAKEOVER_LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      await mkdirAsync(dir);
      try {
        await writeFileAsync(join(dir, "owner.json"), JSON.stringify(me), "utf-8");
      } catch { /* owner 写不上不影响锁本身，stale 判断回落到目录 mtime */ }
      try {
        return await fn();
      } finally {
        const grave = `${dir}.rel-${process.pid}-${me.token}`;
        try {
          await renameAsync(dir, grave);
          const cur = await readLockOwnerAsync(grave);
          if (cur && cur.pid === me.pid && cur.token === me.token) {
            try { await rmAsync(grave, { recursive: true, force: true }); } catch { /* ignore */ }
          } else {
            try { await renameAsync(grave, dir); } catch {
              try { await rmAsync(grave, { recursive: true, force: true }); } catch { /* ignore */ }
            }
          }
        } catch { /* 锁已被回收/不存在，无事可做 */ }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
      const owner = await readLockOwnerAsync(dir);
      if (lockIsStale(owner, await lockAgeMsAsync(dir, owner))) {
        const grave = `${dir}.stale-${process.pid}-${randomBytes(4).toString("hex")}`;
        try {
          await renameAsync(dir, grave);
        } catch {
          continue;
        }
        const cur = await readLockOwnerAsync(grave);
        if (lockIsStale(cur, await lockAgeMsAsync(grave, cur))) {
          try { await rmAsync(grave, { recursive: true, force: true }); } catch { /* ignore */ }
        } else {
          try { await renameAsync(grave, dir); } catch {
            try { await rmAsync(grave, { recursive: true, force: true }); } catch { /* ignore */ }
          }
        }
        continue;
      }
      if (Date.now() > deadline) throw takeoverLockTimeoutError();
      await new Promise((r) => setTimeout(r, 10));
    }
  }
}
