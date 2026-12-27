// src/reliability.ts — 第 139 批：失败策略/重试/幂等/补偿/资源账本。
// 审计：failures.ts 四分类、workQueue 入队幂等、usageLedger token/金额已有；
// 缺统一重试决策、通用幂等键去重、补偿动作登记、长任务资源汇总。
// 本模块只依赖 leafLock + resourceLimits 轮转，不调模型不执行补偿动作本身——
// 补偿只登记与追踪状态，执行由调用方在审批后做，绝不自动撤销。
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync,
} from "node:fs";
import { appendFile, lstat, mkdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { acquireLeafLock, acquireLeafLockAsync } from "./leafLock.ts";
import {
  ledgerSegmentPaths, ledgerSegmentPathsAsync,
  rotateLedgerIfNeeded, rotateLedgerIfNeededAsync,
} from "./resourceLimits.ts";

export type FailureClassName = "tool_error" | "model_error" | "verify_error" | "runtime_error";

export interface FailurePolicy {
  /** 该类默认是否值得自动重试（具体错误 retryable=false 时仍不重试）。 */
  autoRetry: boolean;
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** 失败后是否应登记补偿动作（已产生副作用时）。 */
  compensate: boolean;
  hint: string;
}

/** 失败分类表：与 failures.ts 四分类同名，策略在此一处定。 */
export const FAILURE_POLICY: Readonly<Record<FailureClassName, FailurePolicy>> = Object.freeze({
  tool_error: { autoRetry: false, maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0, compensate: true, hint: "工具层失败先查状态再决定，写操作可能已部分落地" },
  model_error: { autoRetry: true, maxAttempts: 4, baseDelayMs: 1000, maxDelayMs: 30000, compensate: false, hint: "限流/超时/5xx 退避重试，鉴权失败不重试" },
  verify_error: { autoRetry: false, maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0, compensate: false, hint: "验证未过要改代码，重跑同一验证无意义" },
  runtime_error: { autoRetry: false, maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0, compensate: true, hint: "配置/状态/成本问题先修因，已有副作用登记补偿" },
});

export interface RetryDecision { retry: boolean; delayMs: number; reason: string }

/** attempt 为已失败次数（1 起）。确定性指数退避，不加随机以便可测。 */
export function retryDecision(
  info: { class: FailureClassName; retryable: boolean },
  attempt: number,
  policy: FailurePolicy = FAILURE_POLICY[info.class],
): RetryDecision {
  if (!info.retryable) return { retry: false, delayMs: 0, reason: "该错误标记不可重试" };
  if (!policy.autoRetry) return { retry: false, delayMs: 0, reason: `${info.class} 默认不自动重试` };
  if (!Number.isInteger(attempt) || attempt < 1) return { retry: false, delayMs: 0, reason: "attempt 非法" };
  if (attempt >= policy.maxAttempts) return { retry: false, delayMs: 0, reason: `已达最大尝试 ${policy.maxAttempts} 次` };
  const delayMs = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1));
  return { retry: true, delayMs, reason: `退避 ${delayMs}ms 后第 ${attempt + 1} 次尝试` };
}

export interface RunWithRetryOptions {
  classify: (err: unknown) => { class: FailureClassName; retryable: boolean };
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (decision: RetryDecision, attempt: number, err: unknown) => void;
  policy?: FailurePolicy;
}

/** 按策略重试；不可重试/达上限原样抛最后的错误，不吞。 */
export async function runWithRetry<T>(fn: (attempt: number) => Promise<T>, opts: RunWithRetryOptions): Promise<T> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    try { return await fn(attempt); } catch (err) {
      const decision = retryDecision(opts.classify(err), attempt, opts.policy);
      if (!decision.retry) throw err;
      opts.onRetry?.(decision, attempt, err);
      if (decision.delayMs > 0) await sleep(decision.delayMs);
    }
  }
}

// ---------- 通用账本文件（append-only jsonl，0600，软链拒绝） ----------
const MAX_LINES = 20000;
function ensureDir(dir: string): void {
  if (existsSync(dir) && lstatSync(dir).isSymbolicLink()) throw new Error(`账本目录是符号链接，拒绝写入：${dir}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}
async function ensureDirAsync(dir: string): Promise<void> {
  try { if ((await lstat(dir)).isSymbolicLink()) throw new Error(`账本目录是符号链接，拒绝写入：${dir}`); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  await mkdir(dir, { recursive: true, mode: 0o700 });
}
// 151 批：三账本接分段轮转（只分段不删段、清单哈希链，口径同
// resourceLimits 既有账本）；读跨全部段，任一段是软链整读拒绝，
// 清单记了却缺失的段计 missing 不静默当完整。
function readLines(dir: string, file: string): { rows: Record<string, unknown>[]; bad: number; missing: number } {
  const p = join(dir, file);
  const { archived, current } = ledgerSegmentPaths(p);
  const rows: Record<string, unknown>[] = []; let bad = 0;
  for (const seg of [...archived, current]) {
    if (!existsSync(seg)) continue;
    if (lstatSync(seg).isSymbolicLink()) throw new Error(`账本文件是符号链接，拒绝读取：${seg}`);
    const parsed = parseLines(readFileSync(seg, "utf-8"));
    rows.push(...parsed.rows); bad += parsed.bad;
  }
  return { rows, bad, missing: missingSegments(p, archived) };
}
async function readLinesAsync(dir: string, file: string): Promise<{ rows: Record<string, unknown>[]; bad: number; missing: number }> {
  const p = join(dir, file);
  const { archived, current } = await ledgerSegmentPathsAsync(p);
  const rows: Record<string, unknown>[] = []; let bad = 0;
  for (const seg of [...archived, current]) {
    try { if ((await lstat(seg)).isSymbolicLink()) throw new Error(`账本文件是符号链接，拒绝读取：${seg}`); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") continue; throw e; }
    const parsed = parseLines(await readFile(seg, "utf-8"));
    rows.push(...parsed.rows); bad += parsed.bad;
  }
  return { rows, bad, missing: missingSegments(p, archived) };
}
function missingSegments(path: string, archived: string[]): number {
  let manifest: string;
  try { manifest = readFileSync(`${path}.manifest.jsonl`, "utf-8"); } catch { return 0; }
  const present = new Set(archived.map((p) => basename(p)));
  let missing = 0;
  for (const line of manifest.split("\n")) {
    if (!line.trim()) continue;
    try {
      const info = JSON.parse(line) as { segment?: unknown };
      if (typeof info.segment === "string" && !present.has(info.segment)) missing++;
    } catch { /* 清单坏行由 verifyLedgerSegments 报 */ }
  }
  return missing;
}
function parseLines(text: string): { rows: Record<string, unknown>[]; bad: number } {
  const rows: Record<string, unknown>[] = []; let bad = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { const v = JSON.parse(line) as unknown; if (v && typeof v === "object") rows.push(v as Record<string, unknown>); else bad++; }
    catch { bad++; }
  }
  return { rows, bad };
}
function appendRow(dir: string, file: string, row: Record<string, unknown>): void {
  ensureDir(dir);
  rotateLedgerIfNeeded(join(dir, file)); // 151 批：达阈值先分段，只分段不删段
  appendFileSync(join(dir, file), JSON.stringify(row) + "\n", { mode: 0o600 });
}
async function appendRowAsync(dir: string, file: string, row: Record<string, unknown>): Promise<void> {
  await ensureDirAsync(dir);
  await rotateLedgerIfNeededAsync(join(dir, file));
  await appendFile(join(dir, file), JSON.stringify(row) + "\n", { mode: 0o600 });
}
function boundedStr(v: unknown, name: string, max = 200): string {
  if (typeof v !== "string" || !v.trim() || v.length > max) throw new Error(`${name} 必须是非空字符串且不超过 ${max} 字符`);
  return v;
}

// ---------- 幂等键去重 ----------
export const IDEMPOTENCY_FILE = "idempotency.jsonl";
export interface IdempotencyClaim { claimed: boolean; key: string; ref: string; firstSeenAt: number }
function keyHash(key: string): string { return createHash("sha256").update(key, "utf-8").digest("hex"); }
function foldClaims(rows: Record<string, unknown>[]): Map<string, { ref: string; ts: number }> {
  const m = new Map<string, { ref: string; ts: number }>();
  for (const r of rows) if (typeof r["k"] === "string" && typeof r["ref"] === "string" && typeof r["ts"] === "number") m.set(r["k"], { ref: r["ref"], ts: r["ts"] });
  return m;
}
function claimCore(rows: Record<string, unknown>[], key: string, now: number, ttlMs: number): IdempotencyClaim | null {
  const prev = foldClaims(rows).get(keyHash(key));
  if (prev && now - prev.ts < ttlMs) return { claimed: false, key, ref: prev.ref, firstSeenAt: prev.ts };
  return null;
}
/** 首次认领返回 claimed=true；TTL 内重复返回原 ref，不重复执行由调用方据此跳过。 */
export function claimIdempotency(dir: string, key: string, opts: { ref?: string; ttlMs?: number; now?: number } = {}): IdempotencyClaim {
  boundedStr(key, "幂等键");
  const now = opts.now ?? Date.now(); const ttlMs = opts.ttlMs ?? 24 * 3600_000;
  const release = acquireLeafLock(dir, "reliability");
  try {
    const { rows } = readLines(dir, IDEMPOTENCY_FILE);
    const dup = claimCore(rows, key, now, ttlMs);
    if (dup) return dup;
    const ref = opts.ref ?? randomUUID();
    appendRow(dir, IDEMPOTENCY_FILE, { k: keyHash(key), ref, ts: now });
    return { claimed: true, key, ref, firstSeenAt: now };
  } finally { release(); }
}
export async function claimIdempotencyAsync(dir: string, key: string, opts: { ref?: string; ttlMs?: number; now?: number } = {}): Promise<IdempotencyClaim> {
  boundedStr(key, "幂等键");
  const now = opts.now ?? Date.now(); const ttlMs = opts.ttlMs ?? 24 * 3600_000;
  const release = await acquireLeafLockAsync(dir, "reliability");
  try {
    const { rows } = await readLinesAsync(dir, IDEMPOTENCY_FILE);
    const dup = claimCore(rows, key, now, ttlMs);
    if (dup) return dup;
    const ref = opts.ref ?? randomUUID();
    await appendRowAsync(dir, IDEMPOTENCY_FILE, { k: keyHash(key), ref, ts: now });
    return { claimed: true, key, ref, firstSeenAt: now };
  } finally { await release(); }
}

// ---------- 补偿动作登记 ----------
export const COMPENSATION_FILE = "compensations.jsonl";
export type CompensationStatus = "pending" | "done" | "failed" | "waived";
export interface Compensation { id: string; runId: string; action: string; detail: string; status: CompensationStatus; createdAt: number; updatedAt: number }
function foldCompensations(rows: Record<string, unknown>[]): Compensation[] {
  const m = new Map<string, Compensation>();
  for (const r of rows) {
    if (r["kind"] === "register" && typeof r["id"] === "string" && !m.has(r["id"])) {
      m.set(r["id"], { id: r["id"], runId: String(r["runId"] ?? ""), action: String(r["action"] ?? ""), detail: String(r["detail"] ?? ""), status: "pending", createdAt: Number(r["ts"] ?? 0), updatedAt: Number(r["ts"] ?? 0) });
    } else if (r["kind"] === "mark" && typeof r["id"] === "string") {
      const c = m.get(r["id"]);
      if (c && ["done", "failed", "waived"].includes(String(r["status"]))) { c.status = r["status"] as CompensationStatus; c.updatedAt = Number(r["ts"] ?? c.updatedAt); }
    }
  }
  return [...m.values()];
}
export function registerCompensation(dir: string, input: { id: string; runId: string; action: string; detail?: string; now?: number }): Compensation {
  boundedStr(input.id, "补偿 id"); boundedStr(input.runId, "runId"); boundedStr(input.action, "补偿动作", 500);
  const release = acquireLeafLock(dir, "reliability");
  try {
    const existing = foldCompensations(readLines(dir, COMPENSATION_FILE).rows).find((c) => c.id === input.id);
    if (existing) return existing;
    const now = input.now ?? Date.now();
    appendRow(dir, COMPENSATION_FILE, { kind: "register", id: input.id, runId: input.runId, action: input.action, detail: (input.detail ?? "").slice(0, 1000), ts: now });
    return { id: input.id, runId: input.runId, action: input.action, detail: input.detail ?? "", status: "pending", createdAt: now, updatedAt: now };
  } finally { release(); }
}
export async function registerCompensationAsync(dir: string, input: { id: string; runId: string; action: string; detail?: string; now?: number }): Promise<Compensation> {
  boundedStr(input.id, "补偿 id"); boundedStr(input.runId, "runId"); boundedStr(input.action, "补偿动作", 500);
  const release = await acquireLeafLockAsync(dir, "reliability");
  try {
    const existing = foldCompensations((await readLinesAsync(dir, COMPENSATION_FILE)).rows).find((c) => c.id === input.id);
    if (existing) return existing;
    const now = input.now ?? Date.now();
    await appendRowAsync(dir, COMPENSATION_FILE, { kind: "register", id: input.id, runId: input.runId, action: input.action, detail: (input.detail ?? "").slice(0, 1000), ts: now });
    return { id: input.id, runId: input.runId, action: input.action, detail: input.detail ?? "", status: "pending", createdAt: now, updatedAt: now };
  } finally { await release(); }
}
export function listCompensations(dir: string, opts: { runId?: string; status?: CompensationStatus } = {}): Compensation[] {
  return foldCompensations(readLines(dir, COMPENSATION_FILE).rows)
    .filter((c) => (!opts.runId || c.runId === opts.runId) && (!opts.status || c.status === opts.status));
}
export function markCompensation(dir: string, id: string, status: Exclude<CompensationStatus, "pending">, now = Date.now()): Compensation {
  const release = acquireLeafLock(dir, "reliability");
  try {
    const c = foldCompensations(readLines(dir, COMPENSATION_FILE).rows).find((x) => x.id === id);
    if (!c) throw new Error(`补偿不存在：${id}`);
    if (c.status !== "pending") throw new Error(`补偿 ${id} 已是 ${c.status}，不能重复标记`);
    appendRow(dir, COMPENSATION_FILE, { kind: "mark", id, status, ts: now });
    return { ...c, status, updatedAt: now };
  } finally { release(); }
}

// ---------- 长任务资源账本 ----------
export const RESOURCE_LEDGER_FILE = "resource-usage.jsonl";
export interface ResourceEntry {
  runId: string; ts?: number;
  durationMs: number | null; promptTokens: number | null; completionTokens: number | null;
  networkBytesIn: number | null; networkBytesOut: number | null; storageBytes: number | null;
  calls: number | null; spentUsd: number | null;
}
const RESOURCE_FIELDS = ["durationMs", "promptTokens", "completionTokens", "networkBytesIn", "networkBytesOut", "storageBytes", "calls", "spentUsd"] as const;
function validateEntry(e: ResourceEntry): Record<string, unknown> {
  boundedStr(e.runId, "runId");
  const row: Record<string, unknown> = { runId: e.runId, ts: e.ts ?? Date.now() };
  for (const f of RESOURCE_FIELDS) {
    const v = e[f];
    if (v !== null && (typeof v !== "number" || !Number.isFinite(v) || v < 0)) throw new Error(`${f} 必须是非负有限数或 null（未知记 null，不估算）`);
    row[f] = v;
  }
  return row;
}
export function appendResourceUsage(dir: string, entry: ResourceEntry): void {
  appendRow(dir, RESOURCE_LEDGER_FILE, validateEntry(entry));
}
export async function appendResourceUsageAsync(dir: string, entry: ResourceEntry): Promise<void> {
  await appendRowAsync(dir, RESOURCE_LEDGER_FILE, validateEntry(entry));
}
export interface ResourceSummary {
  entries: number; badLines: number; incomplete: boolean;
  /** 清单记了却缺失的归档段数（151 批）：>0 时汇总不完整、incomplete 必为 true。 */
  missingSegments: number;
  totals: Record<(typeof RESOURCE_FIELDS)[number], number>;
  byRun: Record<string, { entries: number; incomplete: boolean; totals: Record<(typeof RESOURCE_FIELDS)[number], number> }>;
}
function zeroTotals(): Record<(typeof RESOURCE_FIELDS)[number], number> {
  return { durationMs: 0, promptTokens: 0, completionTokens: 0, networkBytesIn: 0, networkBytesOut: 0, storageBytes: 0, calls: 0, spentUsd: 0 };
}
export function summarizeResourceUsage(dir: string, opts: { runId?: string; since?: number } = {}): ResourceSummary {
  const { rows, bad, missing } = readLines(dir, RESOURCE_LEDGER_FILE);
  const out: ResourceSummary = { entries: 0, badLines: bad, incomplete: missing > 0, missingSegments: missing, totals: zeroTotals(), byRun: {} };
  for (const r of rows.slice(-MAX_LINES)) {
    if (typeof r["runId"] !== "string") { out.badLines++; continue; }
    if (opts.runId && r["runId"] !== opts.runId) continue;
    if (opts.since !== undefined && Number(r["ts"] ?? 0) < opts.since) continue;
    out.entries++;
    const run = (out.byRun[r["runId"]] ??= { entries: 0, incomplete: false, totals: zeroTotals() });
    run.entries++;
    for (const f of RESOURCE_FIELDS) {
      const v = r[f];
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) { out.totals[f] += v; run.totals[f] += v; }
      else { out.incomplete = true; run.incomplete = true; }
    }
  }
  return out;
}
