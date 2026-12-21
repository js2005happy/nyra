// src/budget.ts — 并发预算预留：调用前预留、失败拒绝，返回后按实报结算；算不出释放不编数字；过期行标 released 留痕。
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { renameRetrySync, renameRetryAsync } from "./leafLock.ts";
import {
  access as accessAsync, lstat as lstatAsync, mkdir as mkdirAsync,
  open as openAsync, readFile as readFileAsync } from "node:fs/promises";
import {
  copyCorruptIfUnchangedAsync, copyCorruptIfUnchangedSync,
  fileFingerprintAsync, fileFingerprintSync,
} from "./corruptBackup.ts";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { resolveHome } from "./config.ts";
import { acquireFileLock, acquireFileLockAsync, FileLockError } from "./fileLock.ts";
import { computeCostUsd, CHARS_PER_TOKEN, type Pricing } from "./cost.ts";

export class BudgetError extends Error {}

export const BUDGET_LEDGER_FILE = "budget-ledger.json";
export const DEFAULT_RESERVATION_TTL_MS = 3_600_000;
const MAX_HISTORY = 200;

export type ReservationReason = "next-call" | "parallel-thread" | "manual" | "group-turn";
export type ReservationStatus = "reserved" | "settled" | "released";

export interface BudgetReservation {
  id: string;
  owner: string;
  amountUsd: number;
  reason: ReservationReason;
  bindingScope: string | null;
  createdAt: string;
  expiresAt: string;
  pid: number | null;
  status: ReservationStatus;
  settledUsd: number | null;
}

export interface BudgetLedgerStore {
  version: 1;
  reservations: BudgetReservation[];
}

export interface ReserveLimit {
  scope: string;
  limitUsd: number | null;
  spentUsd: number;
}

type ReserveResult = { ok: true; reservation: BudgetReservation } | { ok: false; reason: string; bindingScope: string | null };
type ReserveOpts = { limits?: ReserveLimit[]; ttlMs?: number; reason?: ReservationReason; bindingScope?: string | null };

export interface ReserveCheck {
  allowed: boolean;
  reason?: string;
  bindingScope?: string | null;
}

function nowIso(): string {
  return new Date().toISOString().replace(/\+00:00$/, "Z");
}

function newReservationId(): string {
  return `rsv_${randomBytes(6).toString("hex")}`;
}

function corruptBackupDest(path: string): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `${path}.corrupt-${stamp}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
}

function backupCorrupt(path: string, fp: string): void {
  try {
    copyCorruptIfUnchangedSync(path, corruptBackupDest(path), fp);
  } catch { /* ignore */ }
}

async function backupCorruptAsync(path: string, fp: string): Promise<void> {
  try {
    await copyCorruptIfUnchangedAsync(path, corruptBackupDest(path), fp);
  } catch { /* ignore */ }
}

function saveJsonAtomic(home: string, file: string, data: unknown): void {
  const path = join(resolveHome(home), file);
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) {
    throw new BudgetError(`${file} 不能是符号链接`);
  }
  const tmp = join(dirname(path), `.${file}-${process.pid}-${randomBytes(4).toString("hex")}`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(data, null, 2) + "\n", null, "utf-8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameRetrySync(tmp, path);
}

async function saveJsonAtomicAsync(home: string, file: string, data: unknown): Promise<void> {
  const path = join(resolveHome(home), file);
  await mkdirAsync(dirname(path), { recursive: true });
  let exists = true;
  try { await accessAsync(path); } catch { exists = false; }
  if (exists && (await lstatAsync(path)).isSymbolicLink()) {
    throw new BudgetError(`${file} 不能是符号链接`);
  }
  const tmp = join(dirname(path), `.${file}-${process.pid}-${randomBytes(4).toString("hex")}`);
  const fh = await openAsync(tmp, "w", 0o600);
  try {
    await fh.writeFile(JSON.stringify(data, null, 2) + "\n", "utf-8");
    await fh.sync();
  } finally {
    await fh.close();
  }
  await renameRetryAsync(tmp, path);
}

export function acquireBudgetLock(home: string, opts: { timeoutMs?: number } = {}): () => void {
  try {
    return acquireFileLock(home, "budget-ledger", { ...opts, label: "预算账本" });
  } catch (err) {
    if (err instanceof FileLockError) throw new BudgetError(err.message);
    throw err;
  }
}

function withBudgetLock<T>(home: string, fn: () => T): T {
  const release = acquireBudgetLock(home);
  try {
    return fn();
  } finally {
    release();
  }
}

export async function acquireBudgetLockAsync(
  home: string, opts: { timeoutMs?: number } = {},
): Promise<() => void> {
  try {
    return await acquireFileLockAsync(home, "budget-ledger", { ...opts, label: "预算账本" });
  } catch (err) {
    if (err instanceof FileLockError) throw new BudgetError(err.message);
    throw err;
  }
}

async function withBudgetLockAsync<T>(home: string, fn: () => Promise<T>): Promise<T> {
  const release = await acquireBudgetLockAsync(home);
  try {
    return await fn();
  } finally {
    release();
  }
}

function isLedgerStore(raw: unknown): raw is BudgetLedgerStore {
  return !!raw && typeof raw === "object" && (raw as BudgetLedgerStore).version === 1 &&
    Array.isArray((raw as BudgetLedgerStore).reservations);
}

export function budgetLedgerPath(home: string): string {
  return join(resolveHome(home), BUDGET_LEDGER_FILE);
}

/**  @deprecated 116：改用 loadBudgetLedgerAsync。 */
export function loadBudgetLedger(home: string): BudgetLedgerStore {
  const path = budgetLedgerPath(home);
  if (!existsSync(path)) return { version: 1, reservations: [] };
  if (lstatSync(path).isSymbolicLink()) throw new BudgetError(`${BUDGET_LEDGER_FILE} 不能是符号链接`);
  let raw: unknown;
  const fp = fileFingerprintSync(path);
  try {
    raw = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    backupCorrupt(path, fp);
    throw new BudgetError(`${BUDGET_LEDGER_FILE} 损坏，已备份，请检查后恢复`);
  }
  if (!isLedgerStore(raw)) {
    backupCorrupt(path, fp);
    throw new BudgetError(`${BUDGET_LEDGER_FILE} 格式无效，已备份`);
  }
  return raw;
}

function saveBudgetLedger(home: string, store: BudgetLedgerStore): void {
  saveJsonAtomic(home, BUDGET_LEDGER_FILE, store);
}

export async function loadBudgetLedgerAsync(home: string): Promise<BudgetLedgerStore> {
  const path = budgetLedgerPath(home);
  try { await accessAsync(path); } catch { return { version: 1, reservations: [] }; }
  if ((await lstatAsync(path)).isSymbolicLink()) throw new BudgetError(`${BUDGET_LEDGER_FILE} 不能是符号链接`);
  let raw: unknown;
  const fp = await fileFingerprintAsync(path);
  try {
    raw = JSON.parse(await readFileAsync(path, "utf-8"));
  } catch {
    await backupCorruptAsync(path, fp);
    throw new BudgetError(`${BUDGET_LEDGER_FILE} 损坏，已备份，请检查后恢复`);
  }
  if (!isLedgerStore(raw)) {
    await backupCorruptAsync(path, fp);
    throw new BudgetError(`${BUDGET_LEDGER_FILE} 格式无效，已备份`);
  }
  return raw;
}

async function saveBudgetLedgerAsync(home: string, store: BudgetLedgerStore): Promise<void> {
  await saveJsonAtomicAsync(home, BUDGET_LEDGER_FILE, store);
}

export function isPidAlive(pid: number | null | undefined): boolean {
  if (typeof pid !== "number" || !Number.isFinite(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as { code?: unknown })?.code;
    if (code === "ESRCH") return false;
    return true;
  }
}

export function reservationExpired(r: BudgetReservation, nowMs = Date.now()): boolean {
  if (r.status !== "reserved") return false;
  const exp = Date.parse(r.expiresAt);
  if (Number.isFinite(exp) && nowMs > exp) return true;
  //手动预留（nyra budget reserve）是跨进程持有的：预留命令跑完退出是正常的，只按 TTL 过期。调用/线程预留的 owner 是正在跑的 agent 进程，死了说明进程崩了、预留没人结算，才按 pid 清掉。
  if (r.reason === "manual") return false;
  if (!isPidAlive(r.pid)) return true;
  return false;
}

export function resolveStrictUnknownAmount(config: Record<string, unknown> | null | undefined): boolean {
  if (!config || typeof config !== "object") return true;
  const b = (config as Record<string, unknown>)["budget"];
  if (!b || typeof b !== "object" || Array.isArray(b)) return true;
  return (b as Record<string, unknown>)["strict_unknown_amount"] !== false;
}

export function estimateCallUsd(
  promptChars: number,
  pricing: Pricing | null,
  completionTokens = 2000,
): number | null {
  if (!pricing) return null;
  const promptTokens = Math.ceil(Math.max(0, promptChars) / CHARS_PER_TOKEN);
  const completion = Math.max(0, Math.floor(completionTokens));
  return computeCostUsd(promptTokens, completion, pricing);
}

export function checkReserve(
  limits: ReserveLimit[],
  reservedUsd: number,
  amountUsd: number,
): ReserveCheck {
  if (typeof amountUsd !== "number" || !Number.isFinite(amountUsd) || amountUsd < 0) {
    return { allowed: false, reason: `预留金额无效：${JSON.stringify(amountUsd)}（必须是 ≥ 0 的数字）` };
  }
  const reserved = typeof reservedUsd === "number" && Number.isFinite(reservedUsd) ? Math.max(0, reservedUsd) : 0;
  for (const l of limits) {
    if (l.limitUsd === null) continue;
    const spent = typeof l.spentUsd === "number" && Number.isFinite(l.spentUsd) ? Math.max(0, l.spentUsd) : 0;
    if (spent + reserved + amountUsd > l.limitUsd) {
      return {
        allowed: false,
        reason: `${l.scope} 层剩余额度不足：已花 $${spent.toFixed(4)} + 在途预留 $${reserved.toFixed(4)} + 本次 $${amountUsd.toFixed(4)} > 上限 $${l.limitUsd.toFixed(2)}`,
        bindingScope: l.scope,
      };
    }
  }
  return { allowed: true };
}

function tightestScope(limits: ReserveLimit[], reservedUsd: number): string | null {
  let best: { scope: string; remaining: number } | null = null;
  for (const l of limits) {
    if (l.limitUsd === null) continue;
    const spent = typeof l.spentUsd === "number" && Number.isFinite(l.spentUsd) ? Math.max(0, l.spentUsd) : 0;
    const remaining = l.limitUsd - spent - reservedUsd;
    if (!best || remaining < best.remaining) best = { scope: l.scope, remaining };
  }
  return best?.scope ?? null;
}

function activeFrom(store: BudgetLedgerStore, now: Date): BudgetReservation[] {
  const nowMs = now.getTime();
  return store.reservations.filter((r) => r.status === "reserved" && !reservationExpired(r, nowMs));
}

export class BudgetLedger {
  home: string;
  constructor(home?: string) {
    this.home = resolveHome(home);
  }

  /** 在途预留（只算活着的 reserved  @deprecated 116：改用 activeAsync。 */
  active(now = new Date()): BudgetReservation[] {
    return activeFrom(loadBudgetLedger(this.home), now);
  }

  async activeAsync(now = new Date()): Promise<BudgetReservation[]> {
    return activeFrom(await loadBudgetLedgerAsync(this.home), now);
  }

  /** 在途预留合计（美元）； @deprecated 116：改用 activeReservedUsdAsync。 */
  activeReservedUsd(now = new Date()): number {
    return this.active(now).reduce((s, r) => s + r.amountUsd, 0);
  }

  async activeReservedUsdAsync(now = new Date()): Promise<number> {
    return (await this.activeAsync(now)).reduce((s, r) => s + r.amountUsd, 0);
  }

  /** 全部记录（最新在前）； @deprecated 116：改用 listAsync。 */
  list(): BudgetReservation[] {
    return loadBudgetLedger(this.home).reservations.slice();
  }

  async listAsync(): Promise<BudgetReservation[]> {
    return (await loadBudgetLedgerAsync(this.home)).reservations.slice();
  }

  /** 按 id 取一条记录； @deprecated 116：改用 getAsync。 */
  get(id: string): BudgetReservation | null {
    return loadBudgetLedger(this.home).reservations.find((r) => r.id === id) ?? null;
  }

  async getAsync(id: string): Promise<BudgetReservation | null> {
    return (await loadBudgetLedgerAsync(this.home)).reservations.find((r) => r.id === id) ?? null;
  }

  /** 预留一笔额度。 @deprecated 116：改用 reserveAsync。 */
  reserve(
    owner: string,
    amountUsd: number,
    opts: ReserveOpts = {},
  ): ReserveResult {
    return withBudgetLock(this.home, () => {
      const store = loadBudgetLedger(this.home);
      const out = this.reserveInStore(store, owner, amountUsd, opts);
      if (out.dirty) saveBudgetLedger(this.home, store);
      return out.result;
    });
  }

  async reserveAsync(
    owner: string,
    amountUsd: number,
    opts: ReserveOpts = {},
  ): Promise<ReserveResult> {
    return withBudgetLockAsync(this.home, async () => {
      const store = await loadBudgetLedgerAsync(this.home);
      const out = this.reserveInStore(store, owner, amountUsd, opts);
      if (out.dirty) await saveBudgetLedgerAsync(this.home, store);
      return out.result;
    });
  }
  private reserveInStore(
  store: BudgetLedgerStore,
  owner: string,
  amountUsd: number,
  opts: ReserveOpts = {},
): { result: ReserveResult; dirty: boolean } {
    const who = (owner ?? "").trim();
    if (!who) throw new BudgetError("预留须给 owner（运行/线程 id）");
    if (typeof amountUsd !== "number" || !Number.isFinite(amountUsd) || amountUsd < 0) {
      throw new BudgetError(`预留金额必须是 ≥ 0 的数字（收到 ${JSON.stringify(amountUsd)}）`);
    }
    const limits = opts.limits ?? [];
    const nowMs = Date.now();
    const live = store.reservations.filter((r) => r.status === "reserved" && !reservationExpired(r, nowMs));
    const reservedUsd = live.reduce((s, r) => s + r.amountUsd, 0);
    const check = checkReserve(limits, reservedUsd, amountUsd);
    if (!check.allowed) {
      return { result: { ok: false, reason: check.reason ?? "剩余额度不足", bindingScope: check.bindingScope ?? null }, dirty: false };
    }
    const ttl = typeof opts.ttlMs === "number" && Number.isFinite(opts.ttlMs) && opts.ttlMs > 0
      ? Math.floor(opts.ttlMs)
      : DEFAULT_RESERVATION_TTL_MS;
    const reservation: BudgetReservation = {
      id: newReservationId(),
      owner: who,
      amountUsd,
      reason: opts.reason ?? "manual",
      bindingScope: opts.bindingScope ?? tightestScope(limits, reservedUsd),
      createdAt: nowIso(),
      expiresAt: new Date(nowMs + ttl).toISOString(),
      pid: process.pid,
      status: "reserved",
      settledUsd: null,
    };
    store.reservations.unshift(reservation);
    for (const r of store.reservations) {
      if (r.status === "reserved" && reservationExpired(r, nowMs)) r.status = "released";
    }
    //截断只淘汰终态行，在途永不淘汰。
    if (store.reservations.length > MAX_HISTORY) {
      let terminalBudget = Math.max(0, MAX_HISTORY - store.reservations.filter((r) => r.status === "reserved").length);
      store.reservations = store.reservations.filter((r) => r.status === "reserved" || terminalBudget-- > 0);
    }
    return { result: { ok: true, reservation }, dirty: true };
  }

  /** 结算一笔预留：按实际花费记 settle @deprecated 116：改用 settleAsync。 */
  settle(id: string, actualUsd: number): BudgetReservation {
    return withBudgetLock(this.home, () => {
      const store = loadBudgetLedger(this.home);
      const row = this.settleInStore(store, id, actualUsd);
      saveBudgetLedger(this.home, store);
      return row;
    });
  }

  async settleAsync(id: string, actualUsd: number): Promise<BudgetReservation> {
    return withBudgetLockAsync(this.home, async () => {
      const store = await loadBudgetLedgerAsync(this.home);
      const row = this.settleInStore(store, id, actualUsd);
      await saveBudgetLedgerAsync(this.home, store);
      return row;
    });
  }
  private settleInStore(store: BudgetLedgerStore, id: string, actualUsd: number): BudgetReservation {
    if (typeof actualUsd !== "number" || !Number.isFinite(actualUsd) || actualUsd < 0) {
      throw new BudgetError(`结算金额必须是 ≥ 0 的数字（收到 ${JSON.stringify(actualUsd)}）`);
    }
    const row = store.reservations.find((r) => r.id === id);
    if (!row) throw new BudgetError(`找不到预留记录 ${id}`);
    if (row.status === "settled") throw new BudgetError(`预留 ${id} 已结算过，不能再结算`);
    if (row.status === "released") throw new BudgetError(`预留 ${id} 已释放，不能再结算`);
    row.status = "settled";
    row.settledUsd = actualUsd;
    return row;
  }

  /** 释放一笔预留（调用没发出、或算不出实际花 @deprecated 116：改用 releaseAsync。 */
  release(id: string): BudgetReservation {
    return withBudgetLock(this.home, () => {
      const store = loadBudgetLedger(this.home);
      const out = this.releaseInStore(store, id);
      if (out.dirty) saveBudgetLedger(this.home, store);
      return out.row;
    });
  }

  async releaseAsync(id: string): Promise<BudgetReservation> {
    return withBudgetLockAsync(this.home, async () => {
      const store = await loadBudgetLedgerAsync(this.home);
      const out = this.releaseInStore(store, id);
      if (out.dirty) await saveBudgetLedgerAsync(this.home, store);
      return out.row;
    });
  }

  private releaseInStore(store: BudgetLedgerStore, id: string): { row: BudgetReservation; dirty: boolean } {
    const row = store.reservations.find((r) => r.id === id);
    if (!row) throw new BudgetError(`找不到预留记录 ${id}`);
    if (row.status === "settled") throw new BudgetError(`预留 ${id} 已结算，不能再释放`);
    if (row.status === "released") return { row, dirty: false };
    row.status = "released";
    return { row, dirty: true };
  }

  /** 把过期行标 released 并写盘； @deprecated 116：改用 pruneExpiredAsync。 */
  pruneExpired(now = new Date()): number {
    return withBudgetLock(this.home, () => {
      const store = loadBudgetLedger(this.home);
      const n = this.pruneExpiredInStore(store, now);
      if (n > 0) saveBudgetLedger(this.home, store);
      return n;
    });
  }

  async pruneExpiredAsync(now = new Date()): Promise<number> {
    return withBudgetLockAsync(this.home, async () => {
      const store = await loadBudgetLedgerAsync(this.home);
      const n = this.pruneExpiredInStore(store, now);
      if (n > 0) await saveBudgetLedgerAsync(this.home, store);
      return n;
    });
  }

  private pruneExpiredInStore(store: BudgetLedgerStore, now: Date): number {
    const nowMs = now.getTime();
    let n = 0;
    for (const r of store.reservations) {
      if (r.status === "reserved" && reservationExpired(r, nowMs)) {
        r.status = "released";
        n += 1;
      }
    }
    return n;
  }
}
