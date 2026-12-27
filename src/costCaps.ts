import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { renameRetrySync, renameRetryAsync } from "./leafLock.ts";
import { copyCorruptIfUnchangedAsync, copyCorruptIfUnchangedSync, fileFingerprintAsync, fileFingerprintSync } from "./corruptBackup.ts";
import {
  lstat as lstatAsync, mkdir as mkdirAsync,
  open as openAsync, readFile as readFileAsync, readdir as readdirAsync, rm as rmAsync, writeFile as writeFileAsync,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { resolveHome, loadConfig, loadConfigAsync } from "./config.ts";
import { RunStore } from "./runs.ts";
import { UsageLedger, localDateString, monthKeyString } from "./usageLedger.ts";
import { resolvePricing } from "./cost.ts";
import { resolveStrictUnknownAmount, type ReserveLimit } from "./budget.ts";
import { acquireFileLockAsync, withFileLock } from "./fileLock.ts";
import { SOUL_AGENT_ID_RE } from "./soul.ts";
import { pauseKanbanTask, pauseKanbanTaskAsync, resumeKanbanTask, resumeKanbanTaskAsync, getKanbanTask, getKanbanTaskAsync } from "./kanban.ts";
import { scheduleCoalescedFsync, scheduleCoalescedFsyncAsync } from "./fsyncCoalesce.ts";
import { warnAuditWriteFailure } from "./auditWarn.ts";
import { readLedgerAllLines, readLedgerAllLinesAsync, rotateLedgerIfNeeded, rotateLedgerIfNeededAsync } from "./resourceLimits.ts";

export class CostCapsError extends Error {}

const CAPS_FILE = "cost-caps.json";
const PAUSES_FILE = "cost-pauses.json";
const MAX_REASON_CHARS = 300;
const MAX_HISTORY = 100;

const TEAM_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const ROLE_RE = /^(owner|user)$/;

export type CapScopeKind = "org" | "team" | "role" | "agent" | "persona";

export interface CostCap {
  scope: string;
  kind: CapScopeKind;
  /** 每日美元上限（只在 agent 层用）；null/缺失 = 当日不限美元。 */
  dayUsd?: number | null;
  /** 每日 token 上限（只在 agent 层用）；null/缺失 = 当日不限 token。 */
  dayTokens?: number | null;
  setBy: string;
  setAt: string;
  reason: string;
}

export interface CapRelaxation {
  id: string;
  at: string;
  scope: string;
  field: "dayUsd" | "dayTokens" | "cap-removed";
  oldValue: number | null;
  newValue: number | null;
  by: string;
  reason: string;
}

export interface CostCapsStore {
  version: 1;
  caps: CostCap[];
  /** agent → team（一台 Bot 一个团队，v1 只认单归属）。 */
  agentTeams: Record<string, string>;
  relaxations: CapRelaxation[];
}

export interface CostPause {
  id: string;
  at: string;
  agent: string;
  /** 触顶的那一层（org/team:/role:/agent:/persona:），手动暂停是 "manual"，
   *  金额未知暂停是 "unknown-amount"（可靠性打磨第 2 项第一批）。 */
  scope: string;
  capUsd: number | null;
  spentUsd: number;
  capTokens: number | null;
  spentTokens: number;
  taskId: string | null;
  runId: string | null;
  /** 检查点引用：runId（运行记录）或 taskId（任务板行），都没有时为 null。 */
  checkpointRef: string | null;
  status: "paused" | "resumed" | "discarded";
  decidedBy: string | null;
  decidedAt: string | null;
  note: string | null;
  /** M1：触顶的是每日层（period 缺失的老记录是已移除的月度层）。 */
  period?: "month" | "day";
  /** M1：period 为 day 时触顶的自然日（本地日期 YYYY-MM-DD）。 */
  day?: string | undefined;
  /** 金额未知暂停的原因（只记短码，不记原文）：
   *  `no-pricing:<模型>`（未配单价）或 `missing-usage:<n>次调用未报用量`。 */
  detail?: string;
}

export interface PauseStore {
  version: 1;
  pauses: CostPause[];
}

export interface TierCheck {
  scope: string;
  /** 这一层算的是每日窗口（缺失 = 老记录的月度层，已随月度限额移除）。 */
  period?: "month" | "day";
  capUsd: number | null;
  spentUsd: number;
  /** 该层美元数是否可判定（没计价的行太多时为 false，此时不判超）。 */
  usdKnown: boolean;
  capTokens: number | null;
  spentTokens: number;
  exceeded: boolean;
  binding: "usd" | "tokens" | null;
}

/** M1：80% 告警——某层用了上限的八成以上、还没超。只告警、不暂停，
 *  到达后也只记一次通知的事由（通知本身由调用方发，判定层不发）。 */
export interface TierWarning {
  scope: string;
  period: "month" | "day";
  kind: "usd" | "tokens";
  /** 已用比例（0.8–1，不含已超的层）。 */
  pct: number;
}

export interface TieredEvaluation {
  allowed: boolean;
  month: string;
  /** M1：判定当天的本地日期（每日层用它）。 */
  day: string;
  agent: string;
  layers: TierCheck[];
  /** M1：已到 80% 的层（未超的才进这里；超了的进 binding，不重复告警）。 */
  warnings: TierWarning[];
  bindingScope: string | null;
  bindingReason: string;
  /** 当月未归属到任何 agent 的花费（分层口径的下界缺口）。 */
  unattributedUsd: number;
  unattributedTokens: number;
}

export interface TieredCtx {
  agent: string;
  role?: string | null | undefined;
  accountId?: string | null | undefined;
  month?: string;
  /** 本次运行进行中、还没落盘的美元花费（null = 未计价，美元层跳过）。 */
  inProgressUsd?: number | null;
  /** 本次运行进行中的 token 数。 */
  inProgressTokens?: number;
}

/** Agent 回调的上下文 holder：调用方知道 runId/taskId 时填进去，暂停记录就带上。 */
export interface TieredCtxHolder {
  runId?: string | null;
  taskId?: string | null;
}

function nowIso(): string {
  return new Date().toISOString().replace(/\+00:00$/, "Z");
}

function shortHash(input: string): string {
  return createHash("sha256").update(input, "utf-8").digest("hex").slice(0, 12);
}

export function hashText(input: string): string {
  return createHash("sha256").update(input, "utf-8").digest("hex");
}

function newCapRelaxationId(): string {
  return `cr_${randomBytes(6).toString("hex")}`;
}

function newPauseId(): string {
  return `cp_${randomBytes(6).toString("hex")}`;
}

function backupCorrupt(path: string, fp: string): void {
  try {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    copyCorruptIfUnchangedSync(path, `${path}.corrupt-${stamp}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp);
  } catch { /* ignore */ }
}

/** 原子写 0600：先写同目录临时文件再 rename；旧文件是符号链接就拒绝。 */
function saveJsonAtomic(home: string, file: string, data: unknown): void {
  const path = join(resolveHome(home), file);
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) {
    throw new CostCapsError(`${file} 不能是符号链接`);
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

function loadJson<T>(home: string, file: string, empty: T, validate: (raw: unknown) => raw is T): T {
  const path = join(resolveHome(home), file);
  if (!existsSync(path)) return empty;
  if (lstatSync(path).isSymbolicLink()) throw new CostCapsError(`${file} 不能是符号链接`);
  let raw: unknown;
  const fp = fileFingerprintSync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    backupCorrupt(path, fp);
    throw new CostCapsError(`${file} 损坏，已备份，请检查后恢复`);
  }
  if (!validate(raw)) {
    backupCorrupt(path, fp);
    throw new CostCapsError(`${file} 格式无效，已备份`);
  }
  return raw;
}

function isCapsStore(raw: unknown): raw is CostCapsStore {
  return !!raw && typeof raw === "object" && (raw as CostCapsStore).version === 1 &&
    Array.isArray((raw as CostCapsStore).caps) &&
    typeof (raw as CostCapsStore).agentTeams === "object" && (raw as CostCapsStore).agentTeams !== null &&
    Array.isArray((raw as CostCapsStore).relaxations);
}

function isPauseStore(raw: unknown): raw is PauseStore {
  return !!raw && typeof raw === "object" && (raw as PauseStore).version === 1 &&
    Array.isArray((raw as PauseStore).pauses);
}

/** 旧 caps 文件迁移（双生共用判定核心）：剥月度字段，无剩余限额的层丢掉。 */
function migrateCapsStore(store: CostCapsStore): CostCapsStore {
  //只在内存里做（下次 setCap 保存时自然落盘）；relaxations 历史不重写。
  const migrated = store.caps
    .filter((c) => c.kind === "agent")
    .map((c) => {
      const { monthUsd: _m, monthTokens: _t, ...rest } = c as CostCap & { monthUsd?: unknown; monthTokens?: unknown };
      return rest as CostCap;
    })
    .filter((c) => c.dayUsd !== null && c.dayUsd !== undefined || c.dayTokens !== null && c.dayTokens !== undefined);
  if (migrated.length !== store.caps.length) store.caps = migrated;
  return store;
}

export function loadCapsStore(home: string): CostCapsStore {
  return migrateCapsStore(loadJson(home, CAPS_FILE, { version: 1, caps: [], agentTeams: {}, relaxations: [] } as CostCapsStore, isCapsStore));
}

/** loadCapsStore 的 async 等价（第 91 批）：符号链接拒绝、损坏先备份再
 * 抛错、迁移口径与同步版逐字一致，IO 走 fs/promises。 */
export async function loadCapsStoreAsync(home: string): Promise<CostCapsStore> {
  const path = join(resolveHome(home), CAPS_FILE);
  let st;
  try {
    st = await lstatAsync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { version: 1, caps: [], agentTeams: {}, relaxations: [] };
    }
    throw err;
  }
  if (st.isSymbolicLink()) throw new CostCapsError(`${CAPS_FILE} 不能是符号链接`);
  const fp = await fileFingerprintAsync(path); // 111：诊断读前指纹，备份复检防误标好版
  const backup = async (): Promise<void> => {
    try {
      const d = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
      await copyCorruptIfUnchangedAsync(path, `${path}.corrupt-${stamp}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp);
    } catch { /* ignore */ }
  };
  let raw: unknown;
  try {
    raw = JSON.parse(await readFileAsync(path, "utf-8"));
  } catch {
    await backup();
    throw new CostCapsError(`${CAPS_FILE} 损坏，已备份，请检查后恢复`);
  }
  if (!isCapsStore(raw)) {
    await backup();
    throw new CostCapsError(`${CAPS_FILE} 格式无效，已备份`);
  }
  return migrateCapsStore(raw);
}

export function loadPauseStore(home: string): PauseStore {
  return loadJson(home, PAUSES_FILE, { version: 1, pauses: [] } as PauseStore, isPauseStore);
}

//---- 第 93 批：锁内同步 IO 改 async（92 批登记残余）----prepare/finish 三件的账本读、原子写、审计 append、事件镜像此前在 async 锁内仍走同步 IO 堵事件循环；本批补 Async 双生，判定核心与文案/fail-closed 口径逐字一致，同步版保留兼容。

async function backupCorruptAsync(path: string, fp: string): Promise<void> {
  try {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    await copyCorruptIfUnchangedAsync(path, `${path}.corrupt-${stamp}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp);
  } catch { /* ignore */ }
}

/** saveJsonAtomic 的 async 等价（第 93 批）：原子写 0600、符号链接拒绝口径一致。 */
async function saveJsonAtomicAsync(home: string, file: string, data: unknown): Promise<void> {
  const path = join(resolveHome(home), file);
  await mkdirAsync(dirname(path), { recursive: true });
  try {
    if ((await lstatAsync(path)).isSymbolicLink()) {
      throw new CostCapsError(`${file} 不能是符号链接`);
    }
  } catch (err) {
    if (err instanceof CostCapsError) throw err;
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
  }
  const tmp = join(dirname(path), `.${file}-${process.pid}-${randomBytes(4).toString("hex")}`);
  const fh = await openAsync(tmp, "w", 0o600);
  try {
    await fh.writeFile(JSON.stringify(data, null, 2) + "\n", "utf-8");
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

/** loadJson 的 async 等价（第 93 批）：不存在回空、符号链接拒绝、损坏先备份再抛。 */
async function loadJsonAsync<T>(home: string, file: string, empty: T, validate: (raw: unknown) => raw is T): Promise<T> {
  const path = join(resolveHome(home), file);
  let st;
  try {
    st = await lstatAsync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return empty;
    throw err;
  }
  if (st.isSymbolicLink()) throw new CostCapsError(`${file} 不能是符号链接`);
  let raw: unknown;
  const fp = await fileFingerprintAsync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(await readFileAsync(path, "utf-8"));
  } catch {
    await backupCorruptAsync(path, fp);
    throw new CostCapsError(`${file} 损坏，已备份，请检查后恢复`);
  }
  if (!validate(raw)) {
    await backupCorruptAsync(path, fp);
    throw new CostCapsError(`${file} 格式无效，已备份`);
  }
  return raw;
}

/** loadPauseStore 的 async 等价（第 93 批）。 */
export async function loadPauseStoreAsync(home: string): Promise<PauseStore> {
  return loadJsonAsync(home, PAUSES_FILE, { version: 1, pauses: [] } as PauseStore, isPauseStore);
}

/** appendCostCapsAudit 的 async 等价（第 93 批）：写失败返回 false 不抛错口径一致；
 * 第 94 批起合并 fsync 走 Async 登记/刷盘面（不 await，失败 stderr 明示）。 */
export async function appendCostCapsAuditAsync(home: string, entry: Record<string, unknown>): Promise<boolean> {
  try {
    const path = join(resolveHome(home), "governance-audit.jsonl");
    await mkdirAsync(dirname(path), { recursive: true });
    try {
      if ((await lstatAsync(path)).isSymbolicLink()) { warnAuditWriteFailure("governance-audit.jsonl"); return false; }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
    }
    await rotateLedgerIfNeededAsync(path);
    const fh = await openAsync(path, "a", 0o600);
    try {
      await fh.appendFile(JSON.stringify({ at: nowIso(), ...entry }) + "\n", "utf-8");
    } finally {
      await fh.close();
    }
    void scheduleCoalescedFsyncAsync(path);
    return true;
  } catch (err) {
    warnAuditWriteFailure("governance-audit.jsonl", err);
    return false;
  }
}

/** mirrorEvent 的 async 等价（第 93 批）：RunStore Async 面，目录顺序一致。 */
async function mirrorEventAsync(home: string, runId: string | null, type: string, fields: Record<string, unknown>): Promise<void> {
  if (!runId) return;
  for (const dir of ["tasks", "runs"]) {
    try {
      const store = new RunStore(join(home, dir));
      await store.loadAsync(runId);
      await store.appendEventAsync(runId, type, fields);
      return;
    } catch { /* 不在这个目录，换下一个 */ }
  }
}

export function capsPath(home: string): string {
  return join(resolveHome(home), CAPS_FILE);
}

export function pausesPath(home: string): string {
  return join(resolveHome(home), PAUSES_FILE);
}

/** 审计链：append-only jsonl，0600。写失败不抛错（审计丢了不该拦住正事），但返回 false。 */
export function appendCostCapsAudit(home: string, entry: Record<string, unknown>): boolean {
  try {
    const path = join(resolveHome(home), "governance-audit.jsonl");
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(path) && lstatSync(path).isSymbolicLink()) { warnAuditWriteFailure("governance-audit.jsonl"); return false; }
    rotateLedgerIfNeeded(path); // 第 56 批：与 governance.ts 同一账本，open 前分段轮转
    const fd = openSync(path, "a", 0o600);
    try {
      writeSync(fd, JSON.stringify({ at: nowIso(), ...entry }) + "\n", null, "utf-8");
    } finally {
      closeSync(fd);
    }
    scheduleCoalescedFsync(path);
    return true;
  } catch (err) {
    warnAuditWriteFailure("governance-audit.jsonl", err);
    return false;
  }
}

/** 有运行上下文时，把分层上限事件镜像进运行事件（tasks 目录优先，runs 次之）。 */
function mirrorEvent(home: string, runId: string | null, type: string, fields: Record<string, unknown>): void {
  if (!runId) return;
  for (const dir of ["tasks", "runs"]) {
    try {
      const store = new RunStore(join(home, dir));
      store.load(runId);
      store.appendEvent(runId, type, fields);
      return;
    } catch { /* 不在这个目录，换下一个 */ }
  }
}


export function parseCapScope(scope: string): { kind: CapScopeKind; id: string | null } {
  const s = (scope ?? "").trim();
  if (s === "org") return { kind: "org", id: null };
  const m = /^(team|role|agent|persona):(.+)$/.exec(s);
  if (!m) throw new CostCapsError(`上限范围无效：${JSON.stringify(scope)}（应为 org 或 team:<id> / role:<owner|user> / agent:<id> / persona:<id>）`);
  const kind = m[1] as CapScopeKind;
  const id = m[2]!;
  if (kind === "team" && !TEAM_ID_RE.test(id)) throw new CostCapsError(`团队 id 无效：${JSON.stringify(id)}（小写字母/数字开头，字母数字/_/-，最长 32 字）`);
  if (kind === "role" && !ROLE_RE.test(id)) throw new CostCapsError(`角色无效：${JSON.stringify(id)}（只能是 owner 或 user）`);
  if ((kind === "agent" || kind === "persona") && !SOUL_AGENT_ID_RE.test(id)) throw new CostCapsError(`agent id 无效：${JSON.stringify(id)}（小写字母开头，字母数字/_/-，最长 32 字）`);
  return { kind, id };
}

function validateCapValue(v: number | null | undefined, field: string): number | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new CostCapsError(`${field} 必须是 ≥ 0 的数字（0 = 锁死一切，null = 不限）`);
  return v;
}

/** @deprecated 第 119 批登记：async 路径改用 getCapAsync；同步版保留兼容。 */
export function getCap(home: string, scope: string): CostCap | null {
  const store = loadCapsStore(home);
  return store.caps.find((c) => c.scope === scope) ?? null;
}

/** getCap async 双生（119）。 */
export async function getCapAsync(home: string, scope: string): Promise<CostCap | null> {
  const store = await loadCapsStoreAsync(home);
  return store.caps.find((c) => c.scope === scope) ?? null;
}

export function listCaps(home: string): CostCap[] {
  return loadCapsStore(home).caps.slice().sort((a, b) => a.scope.localeCompare(b.scope));
}

/** listCaps async 双生（118）：排序口径同同步版。 */
export async function listCapsAsync(home: string): Promise<CostCap[]> {
  return (await loadCapsStoreAsync(home)).caps.slice().sort((a, b) => a.scope.localeCompare(b.scope));
}

/** @deprecated 第 119 批登记：async 路径改用 listRelaxationsAsync；同步版保留兼容。 */
export function listRelaxations(home: string): CapRelaxation[] {
  return loadCapsStore(home).relaxations.slice().sort((a, b) => b.at.localeCompare(a.at));
}

/** listRelaxations async 双生（119）：排序口径同同步版。 */
export async function listRelaxationsAsync(home: string): Promise<CapRelaxation[]> {
  return (await loadCapsStoreAsync(home)).relaxations.slice().sort((a, b) => b.at.localeCompare(a.at));
}

/**
 *   - 只支持 agent 层每日上限：org / team / role / persona 层不再能设
 *   - 抬高上限或取消上限 = 放宽：记一条 relaxations + 审计（谁、什么时候、
 * @deprecated 第 119 批登记：async 路径改用 setCapAsync；同步版保留兼容。
 */
export type SetCapOpts = { monthUsd?: number | null; monthTokens?: number | null; dayUsd?: number | null | undefined; dayTokens?: number | null | undefined; by?: string | undefined; reason: string; runId?: string | null };

export function setCap(home: string, scope: string, opts: SetCapOpts): CostCap | null {
  //第 45 批：整表读-改-写套锁，收紧（调低/新设）不被并发旧快照整表覆盖复活。
  return withFileLock(home, "cost-caps", () => setCapLocked(home, scope, opts), { label: "成本上限账本" });
}

/** setCap async 双生（119）：同一把 cost-caps 锁走
 * acquireFileLockAsync，锁内 load/save/audit/mirror 全 async， */
export async function setCapAsync(home: string, scope: string, opts: SetCapOpts): Promise<CostCap | null> {
  const release = await acquireFileLockAsync(home, "cost-caps", { label: "成本上限账本" });
  try {
    const v = validateSetCap(scope, opts);
    const store = await loadCapsStoreAsync(home);
    const plan = planSetCap(store, scope, opts, v);
    for (const r of plan.relaxations) {
      await appendCostCapsAuditAsync(home, {
        action: "cost_cap_relaxed", scope, field: r.field, old_value: r.oldValue, new_value: r.newValue, by: v.by, reason_hash: shortHash(v.reason),
      });
      await mirrorEventAsync(home, opts.runId ?? null, "cost_cap_relaxed", { scope, field: r.field, old_value: r.oldValue, new_value: r.newValue });
    }
    if (plan.needsSave) await saveJsonAtomicAsync(home, CAPS_FILE, store);
    if (plan.cap && plan.relaxations.length === 0) {
      await appendCostCapsAuditAsync(home, {
        action: "cost_cap_set", scope, day_usd: plan.nextDayUsd, day_tokens: plan.nextDayTokens, by: v.by, reason_hash: shortHash(v.reason),
      });
      await mirrorEventAsync(home, opts.runId ?? null, "cost_cap_set", { scope, field: "cap" });
    }
    return plan.cap;
  } finally {
    await release();
  }
}

/** setCap 前置校验核（119 抽出，sync/async 共用，顺序与文案不变）。 */
function validateSetCap(scope: string, opts: SetCapOpts): {
  kind: CapScopeKind; reason: string; by: string; dayUsd: number | null; dayTokens: number | null;
} {
  const { kind } = parseCapScope(scope);
  if (kind !== "agent") {
    throw new CostCapsError("分层上限只剩 agent 层每日上限（月度限额已移除）：org / team / role / persona 层不再能设上限");
  }
  if (opts.monthUsd !== undefined || opts.monthTokens !== undefined) {
    throw new CostCapsError("月度上限已移除：分层上限只剩 agent 层每日上限（--day-usd / --day-tokens）");
  }
  const reason = (opts.reason ?? "").trim();
  if (!reason) throw new CostCapsError("设上限须写原因（--reason）");
  if (reason.length > MAX_REASON_CHARS) throw new CostCapsError(`原因过长（超过 ${MAX_REASON_CHARS} 字符）`);
  const by = (opts.by ?? "cli").trim() || "cli";
  const dayUsd = validateCapValue(opts.dayUsd, "每日美元上限");
  const dayTokens = validateCapValue(opts.dayTokens, "每日 token 上限");
  return { kind, reason, by, dayUsd, dayTokens };
}

function setCapLocked(home: string, scope: string, opts: SetCapOpts): CostCap | null {
  const v = validateSetCap(scope, opts);
  const store = loadCapsStore(home);
  const plan = planSetCap(store, scope, opts, v);
  for (const r of plan.relaxations) {
    appendCostCapsAudit(home, {
      action: "cost_cap_relaxed", scope, field: r.field, old_value: r.oldValue, new_value: r.newValue, by: v.by, reason_hash: shortHash(v.reason),
    });
    mirrorEvent(home, opts.runId ?? null, "cost_cap_relaxed", { scope, field: r.field, old_value: r.oldValue, new_value: r.newValue });
  }
  if (plan.needsSave) saveJsonAtomic(home, CAPS_FILE, store);
  if (plan.cap && plan.relaxations.length === 0) {
    appendCostCapsAudit(home, {
      action: "cost_cap_set", scope, day_usd: plan.nextDayUsd, day_tokens: plan.nextDayTokens, by: v.by, reason_hash: shortHash(v.reason),
    });
    mirrorEvent(home, opts.runId ?? null, "cost_cap_set", { scope, field: "cap" });
  }
  return plan.cap;
}

/** setCap 判定核（119 抽出，sync/async 共用，不做 IO）：改 store */
function planSetCap(
  store: CostCapsStore, scope: string, opts: SetCapOpts,
  v: ReturnType<typeof validateSetCap>,
): { cap: CostCap | null; relaxations: CapRelaxation[]; needsSave: boolean; nextDayUsd: number | null; nextDayTokens: number | null } {
  const { kind, reason, by, dayUsd, dayTokens } = v;
  // 放开记录与上限 setAt 用同一个时间戳：两者若跨毫秒，handleCaps 的 `rel[0].at >= cap.setAt` 判定就失败，
  // 「这次是放宽」提示被吞（macOS CI 上 batch119 对照测试就撞到过）。固定一次取时，语义不变且不再竞态。
  const opAt = nowIso();
  const existing = store.caps.find((c) => c.scope === scope);
  const nextDayUsd = opts.dayUsd === undefined ? (existing?.dayUsd ?? null) : dayUsd;
  const nextDayTokens = opts.dayTokens === undefined ? (existing?.dayTokens ?? null) : dayTokens;
  const relaxations: CapRelaxation[] = [];
  const relax = (field: "dayUsd" | "dayTokens" | "cap-removed", oldValue: number | null, newValue: number | null): void => {
    const r: CapRelaxation = {
      id: newCapRelaxationId(), at: opAt, scope, field, oldValue, newValue, by, reason,
    };
    relaxations.push(r);
    store.relaxations.unshift(r);
    if (store.relaxations.length > MAX_HISTORY) store.relaxations.length = MAX_HISTORY;
  };
  if (existing) {
    if (opts.dayUsd !== undefined && nextDayUsd !== (existing.dayUsd ?? null)) {
      if (nextDayUsd === null || ((existing.dayUsd ?? null) !== null && nextDayUsd > (existing.dayUsd as number))) {
        relax("dayUsd", existing.dayUsd ?? null, nextDayUsd);
      }
    }
    if (opts.dayTokens !== undefined && nextDayTokens !== (existing.dayTokens ?? null)) {
      if (nextDayTokens === null || ((existing.dayTokens ?? null) !== null && nextDayTokens > (existing.dayTokens as number))) {
        relax("dayTokens", existing.dayTokens ?? null, nextDayTokens);
      }
    }
  }
  if (nextDayUsd === null && nextDayTokens === null) {
    //两项都空 = 整层删掉（放宽：原来有上限，现在没了）。
    let needsSave = false;
    if (existing) {
      relax("cap-removed", null, null);
      store.caps = store.caps.filter((c) => c.scope !== scope);
      needsSave = true;
    }
    return { cap: null, relaxations, needsSave, nextDayUsd, nextDayTokens };
  }
  const cap: CostCap = {
    scope, kind,
    dayUsd: nextDayUsd, dayTokens: nextDayTokens,
    setBy: by, setAt: opAt, reason,
  };
  if (existing) {
    Object.assign(existing, cap);
  } else {
    store.caps.push(cap);
  }
  return { cap, relaxations, needsSave: true, nextDayUsd, nextDayTokens };
}

/** agent 归属哪个团队（v1 单归属）；teamId 为 null = 解除归属。
 * @deprecated 第 119 批登记：async 路径改用 assignTeamAsync；同步版保留兼容。 */
export function assignTeam(home: string, agent: string, teamId: string | null, by?: string): string | null {
  return withFileLock(home, "cost-caps", () => assignTeamLocked(home, agent, teamId, by), { label: "成本上限账本" });
}

/** assignTeam async 双生（119）：同一把 cost-caps 锁 async 版，
 * 锁内 load/save/audit 全 async，文案逐字一致。 */
export async function assignTeamAsync(home: string, agent: string, teamId: string | null, by?: string): Promise<string | null> {
  const release = await acquireFileLockAsync(home, "cost-caps", { label: "成本上限账本" });
  try {
    validateAssignTeam(agent, teamId);
    const store = await loadCapsStoreAsync(home);
    applyAssignTeam(store, agent, teamId);
    await saveJsonAtomicAsync(home, CAPS_FILE, store);
    await appendCostCapsAuditAsync(home, { action: "cost_cap_team_assigned", agent, team: teamId, by: (by ?? "cli").trim() || "cli" });
    return teamId;
  } finally {
    await release();
  }
}

/** assignTeam 校验核（119 抽出，sync/async 共用）。 */
function validateAssignTeam(agent: string, teamId: string | null): void {
  if (!SOUL_AGENT_ID_RE.test(agent)) throw new CostCapsError("agent 必须是小写字母开头的 agent id");
  if (teamId !== null && !TEAM_ID_RE.test(teamId)) throw new CostCapsError(`团队 id 无效：${JSON.stringify(teamId)}`);
}

/** assignTeam 落账核（119 抽出，不做 IO）。 */
function applyAssignTeam(store: CostCapsStore, agent: string, teamId: string | null): void {
  if (teamId === null) delete store.agentTeams[agent];
  else store.agentTeams[agent] = teamId;
}

function assignTeamLocked(home: string, agent: string, teamId: string | null, by?: string): string | null {
  validateAssignTeam(agent, teamId);
  const store = loadCapsStore(home);
  applyAssignTeam(store, agent, teamId);
  saveJsonAtomic(home, CAPS_FILE, store);
  appendCostCapsAudit(home, { action: "cost_cap_team_assigned", agent, team: teamId, by: (by ?? "cli").trim() || "cli" });
  return teamId;
}

/** 同步读账号文件取角色（AccountStore 的方法全是 async，同步判定走文件直读；文件坏了/没有该账号时返回 null，角色层跳过，不拦判定）。 */


function layerCheck(
  scope: string,
  capUsd: number | null,
  spentUsd: number,
  usdKnown: boolean,
  capTokens: number | null,
  spentTokens: number,
  period: "month" | "day" = "month",
): TierCheck {
  let exceeded = false;
  let binding: "usd" | "tokens" | null = null;
  if (capUsd !== null && usdKnown && spentUsd > capUsd) {
    exceeded = true;
    binding = "usd";
  } else if (capTokens !== null && spentTokens > capTokens) {
    exceeded = true;
    binding = "tokens";
  }
  return { scope, period, capUsd, spentUsd, usdKnown, capTokens, spentTokens, exceeded, binding };
}

/** M1：80% 告警——未超的层里，用了八成以上的按美元/token 各记一条。 */
export function tierWarnings(layers: TierCheck[]): TierWarning[] {
  const out: TierWarning[] = [];
  for (const l of layers) {
    if (l.exceeded) continue;
    const period = l.period ?? "month";
    if (l.capUsd !== null && l.usdKnown && l.capUsd > 0) {
      const pct = l.spentUsd / l.capUsd;
      if (pct >= 0.8) out.push({ scope: l.scope, period, kind: "usd", pct });
    }
    if (l.capTokens !== null && l.capTokens > 0) {
      const pct = l.spentTokens / l.capTokens;
      if (pct >= 0.8) out.push({ scope: l.scope, period, kind: "tokens", pct });
    }
  }
  return out;
}

/** 判定入参归一化（双生共用）：agent 校验、月份、进行中花费口径逐字一致。 */
function tieredCtxCore(ctx: TieredCtx): { agent: string; month: string; inUsd: number | null; inTokens: number } {
  const agent = (ctx.agent ?? "").trim();
  if (!SOUL_AGENT_ID_RE.test(agent)) throw new CostCapsError("判定分层上限须给合法的 agent id");
  return {
    agent,
    month: ctx.month ?? monthKeyString(),
    inUsd: typeof ctx.inProgressUsd === "number" && Number.isFinite(ctx.inProgressUsd) ? Math.max(0, ctx.inProgressUsd) : null,
    inTokens: typeof ctx.inProgressTokens === "number" && Number.isFinite(ctx.inProgressTokens) ? Math.max(0, Math.floor(ctx.inProgressTokens)) : 0,
  };
}

/** 该 agent 的每日上限层（没设每日上限时为 null，双生共用）。 */
function agentDayCap(store: CostCapsStore, agent: string): CostCap | null {
  const cap = store.caps.find((c) => c.scope === `agent:${agent}`) ?? null;
  if (!cap || (cap.dayUsd === null || cap.dayUsd === undefined) && (cap.dayTokens === null || cap.dayTokens === undefined)) return null;
  return cap;
}

function tieredVerdict(
  core: { agent: string; month: string; inUsd: number | null; inTokens: number },
  agentCap: CostCap | null,
  unattributed: { spentUsd: number; totalTokens: number },
  daySpend: { spentUsd: number; totalTokens: number } | null,
): TieredEvaluation {
  const layers: TierCheck[] = [];
  if (agentCap && daySpend) {
    const dayKnown = daySpend.spentUsd > 0 || core.inUsd !== null;
    layers.push(layerCheck(
      `${agentCap.scope}:day`, agentCap.dayUsd ?? null, daySpend.spentUsd + (core.inUsd ?? 0), dayKnown,
      agentCap.dayTokens ?? null, daySpend.totalTokens + core.inTokens, "day",
    ));
  }
  const binding = layers.find((l) => l.exceeded) ?? null;
  const bindingReason = binding
    ? binding.binding === "usd"
      ? `${binding.scope} 层美元上限已超（当日）：已花 $${binding.spentUsd.toFixed(4)} / 上限 $${(binding.capUsd ?? 0).toFixed(2)}（${localDateString()}）`
      : `${binding.scope} 层 token 上限已超（当日）：已用 ${binding.spentTokens.toLocaleString("en-US")} / 上限 ${(binding.capTokens ?? 0).toLocaleString("en-US")}（${localDateString()}）`
    : "";
  return {
    allowed: binding === null,
    month: core.month,
    day: localDateString(),
    agent: core.agent,
    layers,
    warnings: tierWarnings(layers),
    bindingScope: binding?.scope ?? null,
    bindingReason,
    unattributedUsd: unattributed.spentUsd,
    unattributedTokens: unattributed.totalTokens,
  };
}

/**
 * org / team / role / persona 层已随月度限额移除，不再判定（旧 caps
 * @deprecated 第 91 批登记：async 路径改用 evaluateTieredCapsAsync；
 * 同步版保留作公开兼容面（同步调用方未切，登记残余）。
 */
export function evaluateTieredCaps(home: string, ctx: TieredCtx): TieredEvaluation {
  const core = tieredCtxCore(ctx);
  const store = loadCapsStore(home);
  const ledger = new UsageLedger(home);
  const byAgent = ledger.monthSpendByAgent(core.month);
  const agentCap = agentDayCap(store, core.agent);
  const daySpend = agentCap ? ledger.dayAgentTotal(localDateString(), core.agent) : null;
  return tieredVerdict(core, agentCap, byAgent.unattributed, daySpend);
}

async function usageTieredSpendAsync(
  file: string,
  month: string,
  day: string,
  agent: string,
): Promise<{ unattributed: { spentUsd: number; totalTokens: number }; daySpend: { spentUsd: number; totalTokens: number } }> {
  const dir = dirname(file);
  const base = basename(file);
  let names: string[] = [];
  try {
    names = await readdirAsync(dir);
  } catch {
    names = [];
  }
  const archived = names
    .map((n) => {
      if (!n.startsWith(`${base}.`)) return null;
      const rest = n.slice(base.length + 1);
      return /^\d{6}$/.test(rest) ? { n, seq: Number(rest) } : null;
    })
    .filter((x): x is { n: string; seq: number } => x !== null)
    .sort((a, b) => a.seq - b.seq)
    .map((x) => join(dir, x.n));
  const unattributed = { spentUsd: 0, totalTokens: 0 };
  const daySpend = { spentUsd: 0, totalTokens: 0 };
  for (const seg of [...archived, file]) {
    let text: string;
    try {
      text = await readFileAsync(seg, "utf-8");
    } catch {
      continue; /* 当前段不存在=空账；归档段缺失同 readLedgerAllLines 跳过 */
    }
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let rec: { date?: unknown; month?: unknown; total_tokens?: unknown; spent_usd?: unknown; agent?: unknown };
      try {
        rec = JSON.parse(line) as typeof rec;
      } catch {
        continue;
      }
      if (!rec || typeof rec !== "object" || typeof rec.date !== "string" || typeof rec.month !== "string") continue;
      const tokens = (rec.total_tokens as number | undefined) || 0;
      const spent = typeof rec.spent_usd === "number" ? rec.spent_usd : 0;
      const attributed = typeof rec.agent === "string" && rec.agent !== "";
      if (rec.month === month && !attributed) {
        unattributed.totalTokens += tokens;
        unattributed.spentUsd += spent;
      }
      if (rec.date === day && rec.agent === agent) {
        daySpend.totalTokens += tokens;
        daySpend.spentUsd += spent;
      }
    }
  }
  return { unattributed, daySpend };
}

/**
 * evaluateTieredCaps 的 async 等价（第 91 批，90 批登记收口）：caps
 */
export async function evaluateTieredCapsAsync(home: string, ctx: TieredCtx): Promise<TieredEvaluation> {
  const core = tieredCtxCore(ctx);
  const store = await loadCapsStoreAsync(home);
  const ledger = new UsageLedger(home);
  const agentCap = agentDayCap(store, core.agent);
  const { unattributed, daySpend } = await usageTieredSpendAsync(
    ledger.file, core.month, localDateString(), core.agent,
  );
  return tieredVerdict(core, agentCap, unattributed, agentCap ? daySpend : null);
}

export function tieredExceededMessage(ev: TieredEvaluation): string {
  const lines = [
    `分层成本上限已超：${ev.bindingReason}`,
    "运行已中止，任务进可恢复暂停态（检查点已落盘：运行记录 + 任务板行），不是直接丢弃。",
    "恢复办法：抬上限（nyra governance caps set --scope <层>，放宽进证据链）或等明天 0 点重置，再跑 nyra governance caps resume <暂停 id> --yes。",
  ];
  if (ev.unattributedUsd > 0) {
    lines.push(`注意：本月另有 $${ev.unattributedUsd.toFixed(4)} 未归属到任何 agent 的花费（分层数是下界）。`);
  }
  return lines.join("\n");
}


export function listPauses(home: string, filter?: { status?: CostPause["status"] | undefined; agent?: string | undefined }): CostPause[] {
  return filterPauses(loadPauseStore(home), filter);
}

/** listPauses async 双生（117，116 残余）：过滤核共用。 */
export async function listPausesAsync(home: string, filter?: { status?: CostPause["status"] | undefined; agent?: string | undefined }): Promise<CostPause[]> {
  return filterPauses(await loadPauseStoreAsync(home), filter);
}

function filterPauses(store: PauseStore, filter?: { status?: CostPause["status"] | undefined; agent?: string | undefined }): CostPause[] {
  return store.pauses
    .filter((p) => (!filter?.status || p.status === filter.status) && (!filter?.agent || p.agent === filter.agent))
    .sort((a, b) => b.at.localeCompare(a.at));
}

/**
 * 不拦创建。
 * @deprecated 第 91 批登记：async 路径改用 pauseForCapAsync；同步版保留兼容
 * （第 92 批分层回调已切 makeTieredCapCheckAsync，只剩同步 makeTieredCapCheck
 */
export function pauseForCap(
  home: string,
  ev: TieredEvaluation,
  opts: { by?: string; taskId?: string | null | undefined; runId?: string | null | undefined },
): CostPause {
  //第 45 批：暂停账本整表写套锁——去重判定与落盘同临界区，并发 resume/discard 不被旧快照把已决暂停复活成 paused。
  return withFileLock(home, "cost-pauses", () => pauseForCapLocked(home, ev, opts), { label: "成本暂停账本" });
}

/** pauseForCap 的 async 等价（第 91 批）：任务板走 Async 面，判定/文案/
 * fail-closed 逐字一致；暂停账本锁获取走 fileLock Async 双生（第 92 批，
 * 竞态复活。 */
export async function pauseForCapAsync(
  home: string,
  ev: TieredEvaluation,
  opts: { by?: string; taskId?: string | null | undefined; runId?: string | null | undefined },
): Promise<CostPause> {
  const release = await acquireFileLockAsync(home, "cost-pauses", { label: "成本暂停账本" });
  try {
    const prepared = await preparePauseForCapAsync(home, ev, opts);
    if (!prepared.created) return prepared.pause;
    const { pause, scope } = prepared;
    if (pause.taskId) {
      try {
        const task = await getKanbanTaskAsync(home, pause.taskId);
        if (task.status === "working" || task.status === "queued") {
          await pauseKanbanTaskAsync(home, pause.taskId, `分层成本上限已超（${scope}），暂停等处理`);
        }
      } catch { /* 任务板动不了不拦暂停创建 */ }
    }
    await finishPauseForCapAsync(home, pause, scope);
    return pause;
  } finally {
    await release();
  }
}

/** 暂停建账核（同步/async 双生共用）：去重判定 + 落盘，任务板/审计由调用方接。 */
function preparePauseForCap(
  home: string,
  ev: TieredEvaluation,
  opts: { by?: string; taskId?: string | null | undefined; runId?: string | null | undefined },
): { pause: CostPause; scope: string; created: true } | { pause: CostPause; created: false } {
  const store = loadPauseStore(home);
  const planned = planPauseForCap(store, ev, opts);
  if (planned.created) saveJsonAtomic(home, PAUSES_FILE, store);
  return planned;
}

/** preparePauseForCap 的 async 等价（第 93 批）：账本读/原子写走真 async IO。 */
async function preparePauseForCapAsync(
  home: string,
  ev: TieredEvaluation,
  opts: { by?: string; taskId?: string | null | undefined; runId?: string | null | undefined },
): Promise<{ pause: CostPause; scope: string; created: true } | { pause: CostPause; created: false }> {
  const store = await loadPauseStoreAsync(home);
  const planned = planPauseForCap(store, ev, opts);
  if (planned.created) await saveJsonAtomicAsync(home, PAUSES_FILE, store);
  return planned;
}

/** 暂停建账判定核（第 93 批抽出，sync/async 共用）：去重 + 建行 + 截断，不做 IO。 */
function planPauseForCap(
  store: PauseStore,
  ev: TieredEvaluation,
  opts: { by?: string; taskId?: string | null | undefined; runId?: string | null | undefined },
): { pause: CostPause; scope: string; created: true } | { pause: CostPause; created: false } {
  const binding = ev.layers.find((l) => l.exceeded);
  const scope = binding?.scope ?? "manual";
  //每日层按日去重（同 agent 同 scope 同日只留一条）。
  const period = binding?.period ?? "day";
  const day = period === "day" ? ev.day : undefined;
  const open = store.pauses.find((p) =>
    p.status === "paused" && p.agent === ev.agent && p.scope === scope && p.day === day);
  if (open) return { pause: open, created: false };
  const pause: CostPause = {
    id: newPauseId(),
    at: nowIso(),
    agent: ev.agent,
    scope,
    capUsd: binding?.capUsd ?? null,
    spentUsd: binding?.spentUsd ?? 0,
    capTokens: binding?.capTokens ?? null,
    spentTokens: binding?.spentTokens ?? 0,
    taskId: opts.taskId ?? null,
    runId: opts.runId ?? null,
    checkpointRef: opts.runId ?? opts.taskId ?? null,
    status: "paused",
    decidedBy: null,
    decidedAt: null,
    note: null,
    ...(period === "day" ? { period: "day" as const, day } : {}),
  };
  store.pauses.unshift(pause);
  if (store.pauses.length > MAX_HISTORY) store.pauses.length = MAX_HISTORY;
  return { pause, scope, created: true };
}

/** 暂停审计+镜像尾段（同步/async 双生共用）。 */
function finishPauseForCap(home: string, pause: CostPause, _scope: string): void {
  appendCostCapsAudit(home, {
    action: "cost_cap_paused", pause_id: pause.id, agent: pause.agent, scope: pause.scope,
    task_id: pause.taskId, run_id: pause.runId,
  });
  mirrorEvent(home, pause.runId, "cost_cap_paused", { pause_id: pause.id, agent: pause.agent, scope: pause.scope });
}

/** finishPauseForCap 的 async 等价（第 93 批）。 */
async function finishPauseForCapAsync(home: string, pause: CostPause, _scope: string): Promise<void> {
  await appendCostCapsAuditAsync(home, {
    action: "cost_cap_paused", pause_id: pause.id, agent: pause.agent, scope: pause.scope,
    task_id: pause.taskId, run_id: pause.runId,
  });
  await mirrorEventAsync(home, pause.runId, "cost_cap_paused", { pause_id: pause.id, agent: pause.agent, scope: pause.scope });
}

function pauseForCapLocked(
  home: string,
  ev: TieredEvaluation,
  opts: { by?: string; taskId?: string | null | undefined; runId?: string | null | undefined },
): CostPause {
  const prepared = preparePauseForCap(home, ev, opts);
  if (!prepared.created) return prepared.pause;
  const { pause, scope } = prepared;
  if (pause.taskId) {
    try {
      const task = getKanbanTask(home, pause.taskId);
      if (task.status === "working" || task.status === "queued") {
        pauseKanbanTask(home, pause.taskId, `分层成本上限已超（${scope}），暂停等处理`);
      }
    } catch { /* 任务板动不了不拦暂停创建 */ }
  }
  finishPauseForCap(home, pause, scope);
  return pause;
}

/**
 * "unknown-amount"，上限字段恒为 null（不是“上限为 0”，是“没法判定”）。
 * @deprecated 第 91 批登记：async 路径改用 pauseForUnknownAmountAsync；同步版
 */
export function pauseForUnknownAmount(
  home: string,
  opts: { agent: string; detail: string; spentUsd?: number; spentTokens?: number; taskId?: string | null; runId?: string | null },
): CostPause {
  return withFileLock(home, "cost-pauses", () => pauseForUnknownAmountLocked(home, opts), { label: "成本暂停账本" });
}

/** pauseForUnknownAmount 的 async 等价（第 91 批）：任务板走 Async 面，
 * 判定/文案/fail-closed 逐字一致；锁获取走 fileLock Async 双生（第 92 批， */
export async function pauseForUnknownAmountAsync(
  home: string,
  opts: { agent: string; detail: string; spentUsd?: number; spentTokens?: number; taskId?: string | null; runId?: string | null },
): Promise<CostPause> {
  const release = await acquireFileLockAsync(home, "cost-pauses", { label: "成本暂停账本" });
  try {
    const prepared = await preparePauseForUnknownAmountAsync(home, opts);
    if (!prepared.created) return prepared.pause;
    const { pause, detail } = prepared;
    if (pause.taskId) {
      try {
        const task = await getKanbanTaskAsync(home, pause.taskId);
        if (task.status === "working" || task.status === "queued") {
          await pauseKanbanTaskAsync(home, pause.taskId, `金额未知（${detail}），暂停等处理`);
        }
      } catch { /* 任务板动不了不拦暂停创建 */ }
    }
    await finishPauseForUnknownAmountAsync(home, pause, detail);
    return pause;
  } finally {
    await release();
  }
}

/** 金额未知暂停建账核（同步/async 双生共用）。 */
function preparePauseForUnknownAmount(
  home: string,
  opts: { agent: string; detail: string; spentUsd?: number; spentTokens?: number; taskId?: string | null; runId?: string | null },
): { pause: CostPause; detail: string; created: true } | { pause: CostPause; created: false } {
  validateUnknownAmountOpts(opts);
  const store = loadPauseStore(home);
  const planned = planPauseForUnknownAmount(store, opts);
  if (planned.created) saveJsonAtomic(home, PAUSES_FILE, store);
  return planned;
}

/** preparePauseForUnknownAmount 的 async 等价（第 93 批）：校验顺序与同步版一致 */
async function preparePauseForUnknownAmountAsync(
  home: string,
  opts: { agent: string; detail: string; spentUsd?: number; spentTokens?: number; taskId?: string | null; runId?: string | null },
): Promise<{ pause: CostPause; detail: string; created: true } | { pause: CostPause; created: false }> {
  validateUnknownAmountOpts(opts);
  const store = await loadPauseStoreAsync(home);
  const planned = planPauseForUnknownAmount(store, opts);
  if (planned.created) await saveJsonAtomicAsync(home, PAUSES_FILE, store);
  return planned;
}

/** 金额未知暂停前置校验（第 93 批抽出，sync/async 共用）：合法 agent + 非空 detail。 */
function validateUnknownAmountOpts(
  opts: { agent: string; detail: string },
): { agent: string; detail: string } {
  const agent = (opts.agent ?? "").trim();
  if (!SOUL_AGENT_ID_RE.test(agent)) throw new CostCapsError("金额未知暂停须给合法的 agent id");
  const detail = (opts.detail ?? "").trim().slice(0, 200);
  if (!detail) throw new CostCapsError("金额未知暂停须给原因（detail）");
  return { agent, detail };
}

/** 金额未知建账判定核（第 93 批抽出，sync/async 共用）：去重 + 建行 + 截断，不做 IO。 */
function planPauseForUnknownAmount(
  store: PauseStore,
  opts: { agent: string; detail: string; spentUsd?: number; spentTokens?: number; taskId?: string | null; runId?: string | null },
): { pause: CostPause; detail: string; created: true } | { pause: CostPause; created: false } {
  const { agent, detail } = validateUnknownAmountOpts(opts);
  const month = monthKeyString();
  const open = store.pauses.find((p) => p.status === "paused" && p.agent === agent && p.scope === "unknown-amount" && p.at.slice(0, 7) === month);
  if (open) return { pause: open, created: false };
  const pause: CostPause = {
    id: newPauseId(),
    at: nowIso(),
    agent,
    scope: "unknown-amount",
    capUsd: null,
    spentUsd: typeof opts.spentUsd === "number" && Number.isFinite(opts.spentUsd) ? Math.max(0, opts.spentUsd) : 0,
    capTokens: null,
    spentTokens: typeof opts.spentTokens === "number" && Number.isFinite(opts.spentTokens) ? Math.max(0, Math.floor(opts.spentTokens)) : 0,
    taskId: opts.taskId ?? null,
    runId: opts.runId ?? null,
    checkpointRef: opts.runId ?? opts.taskId ?? null,
    status: "paused",
    decidedBy: null,
    decidedAt: null,
    note: null,
    detail,
  };
  store.pauses.unshift(pause);
  if (store.pauses.length > MAX_HISTORY) store.pauses.length = MAX_HISTORY;
  return { pause, detail, created: true };
}

/** 金额未知暂停审计+镜像尾段（同步/async 双生共用）。 */
function finishPauseForUnknownAmount(home: string, pause: CostPause, detail: string): void {
  appendCostCapsAudit(home, {
    action: "cost_cap_paused", pause_id: pause.id, agent: pause.agent, scope: pause.scope,
    task_id: pause.taskId, run_id: pause.runId,
  });
  mirrorEvent(home, pause.runId, "budget_paused", { pause_id: pause.id, agent: pause.agent, reason: detail });
}

/** finishPauseForUnknownAmount 的 async 等价（第 93 批）。 */
async function finishPauseForUnknownAmountAsync(home: string, pause: CostPause, detail: string): Promise<void> {
  await appendCostCapsAuditAsync(home, {
    action: "cost_cap_paused", pause_id: pause.id, agent: pause.agent, scope: pause.scope,
    task_id: pause.taskId, run_id: pause.runId,
  });
  await mirrorEventAsync(home, pause.runId, "budget_paused", { pause_id: pause.id, agent: pause.agent, reason: detail });
}

function pauseForUnknownAmountLocked(
  home: string,
  opts: { agent: string; detail: string; spentUsd?: number; spentTokens?: number; taskId?: string | null; runId?: string | null },
): CostPause {
  const prepared = preparePauseForUnknownAmount(home, opts);
  if (!prepared.created) return prepared.pause;
  const { pause, detail } = prepared;
  if (pause.taskId) {
    try {
      const task = getKanbanTask(home, pause.taskId);
      if (task.status === "working" || task.status === "queued") {
        pauseKanbanTask(home, pause.taskId, `金额未知（${detail}），暂停等处理`);
      }
    } catch { /* 任务板动不了不拦暂停创建 */ }
  }
  finishPauseForUnknownAmount(home, pause, detail);
  return pause;
}

/**
 * 恢复暂停：先重判分层上限，还超就拒绝（fail-closed）；放行后把暂停标
 * @deprecated 第 91 批登记：async 路径改用 resumePauseAsync；同步版保留兼容
 */
export function resumePause(home: string, id: string, by: string, opts?: { runId?: string | null }): CostPause {
  return withFileLock(home, "cost-pauses", () => resumePauseLocked(home, id, by, opts), { label: "成本暂停账本" });
}

/** resumePause 的 async 等价（第 91 批）：任务板走 Async 面，判定/文案/
 * fail-closed 逐字一致；锁获取走 fileLock Async 双生（第 92 批， */
export async function resumePauseAsync(home: string, id: string, by: string, opts?: { runId?: string | null }): Promise<CostPause> {
  const release = await acquireFileLockAsync(home, "cost-pauses", { label: "成本暂停账本" });
  try {
    const { pause, eventType } = await prepareResumePauseAsync(home, id, by);
    if (pause.taskId) {
      try {
        const task = await getKanbanTaskAsync(home, pause.taskId);
        if (task.status === "paused") await resumeKanbanTaskAsync(home, pause.taskId);
      } catch { /* 任务板动不了不拦恢复 */ }
    }
    await finishResumePauseAsync(home, pause, eventType, opts);
    return pause;
  } finally {
    await release();
  }
}

/** 恢复判定+落账核（同步版）：重判 fail-closed 后标 resumed 落盘。 */
function prepareResumePause(home: string, id: string, by: string): { pause: CostPause; eventType: string } {
  const store = loadPauseStore(home);
  const pause = lookupResumablePause(store, id);
  const { eventType, note } = resumeGate(pause, () => loadConfig(home),
    () => evaluateTieredCaps(home, { agent: pause.agent }));
  applyResume(pause, by, note);
  saveJsonAtomic(home, PAUSES_FILE, store);
  return { pause, eventType };
}

/** prepareResumePause 的 async 等价（第 93 批）：账本/config/分层重判/原子写
 * 全走真 async IO，判定核心与文案逐字一致。 */
async function prepareResumePauseAsync(home: string, id: string, by: string): Promise<{ pause: CostPause; eventType: string }> {
  const store = await loadPauseStoreAsync(home);
  const pause = lookupResumablePause(store, id);
  const config = pause.scope === "unknown-amount" ? await loadConfigAsync(home) : null;
  const ev = pause.scope === "unknown-amount" ? null
    : await evaluateTieredCapsAsync(home, { agent: pause.agent });
  const { eventType, note } = resumeGate(pause, () => config!, () => ev!);
  applyResume(pause, by, note);
  await saveJsonAtomicAsync(home, PAUSES_FILE, store);
  return { pause, eventType };
}

/** 恢复记录查找核（第 93 批抽出，sync/async 共用）：不存在/非 paused 明示抛错。 */
function lookupResumablePause(store: PauseStore, id: string): CostPause {
  const pause = store.pauses.find((p) => p.id === id);
  if (!pause) throw new CostCapsError(`找不到暂停记录 ${id}`);
  if (pause.status !== "paused") throw new CostCapsError(`暂停记录 ${id} 已是 ${pause.status}，不能再恢复`);
  return pause;
}

/** 恢复放行判定核（第 93 批抽出，sync/async 共用）：金额未知看严格模式/单价，
 * 分层暂停看重判结果；不放行抛错文案逐字不变。 */
function resumeGate(
  pause: CostPause,
  loadCfg: () => Record<string, unknown>,
  evaluate: () => TieredEvaluation,
): { eventType: string; note: string } {
  if (pause.scope === "unknown-amount") {
    const config = loadCfg();
    if (!resolveStrictUnknownAmount(config)) {
      //严格模式已关，放行。
    } else if (typeof pause.detail === "string" && pause.detail.startsWith("no-pricing:")) {
      const model = pause.detail.slice("no-pricing:".length).trim();
      if (!model || !resolvePricing(config["pricing"], model)) {
        throw new CostCapsError(`还不能恢复：模型 ${model || "（未知）"} 仍未配单价。先在 config.pricing 里配好该模型单价，或跑 nyra budget strict --off 关掉严格模式。`);
      }
    } else {
      throw new CostCapsError(`还不能恢复：${pause.detail ?? "金额未知"}，用量追不回来。先跑 nyra budget strict --off 关掉严格模式再恢复（恢复后那几笔用量仍按未计价记，不补编）。`);
    }
    return { eventType: "budget_resumed", note: "金额未知原因已处理，恢复" };
  }
  const ev = evaluate();
  if (!ev.allowed) {
    throw new CostCapsError(`还不能恢复：${ev.bindingReason}。先抬上限或等明天 0 点重置。`);
  }
  return { eventType: "cost_cap_resumed", note: "上限已处理，恢复" };
}

/** 恢复落账核（第 93 批抽出）：标 resumed + 决定人/时刻/备注，不做 IO。 */
function applyResume(pause: CostPause, by: string, note: string): void {
  pause.status = "resumed";
  pause.decidedBy = (by ?? "cli").trim() || "cli";
  pause.decidedAt = nowIso();
  pause.note = note;
}

/** 恢复审计+镜像尾段（同步/async 双生共用）。 */
function finishResumePause(home: string, pause: CostPause, eventType: string, opts?: { runId?: string | null }): void {
  appendCostCapsAudit(home, { action: "cost_cap_resumed", pause_id: pause.id, agent: pause.agent, by: pause.decidedBy });
  mirrorEvent(home, opts?.runId ?? pause.runId, eventType, { pause_id: pause.id, agent: pause.agent });
}

/** finishResumePause 的 async 等价（第 93 批）。 */
async function finishResumePauseAsync(home: string, pause: CostPause, eventType: string, opts?: { runId?: string | null }): Promise<void> {
  await appendCostCapsAuditAsync(home, { action: "cost_cap_resumed", pause_id: pause.id, agent: pause.agent, by: pause.decidedBy });
  await mirrorEventAsync(home, opts?.runId ?? pause.runId, eventType, { pause_id: pause.id, agent: pause.agent });
}

function resumePauseLocked(home: string, id: string, by: string, opts?: { runId?: string | null }): CostPause {
  const { pause, eventType } = prepareResumePause(home, id, by);
  if (pause.taskId) {
    try {
      const task = getKanbanTask(home, pause.taskId);
      if (task.status === "paused") resumeKanbanTask(home, pause.taskId);
    } catch { /* 任务板动不了不拦恢复 */ }
  }
  finishResumePause(home, pause, eventType, opts);
  return pause;
}

/** 放弃恢复：只关暂停记录本身；任务板任务仍在 paused，想跑再用 nyra kanban resume。
 * @deprecated 第 119 批登记：async 路径改用 discardPauseAsync；同步版保留兼容。 */
export function discardPause(home: string, id: string, by: string, opts?: { runId?: string | null }): CostPause {
  return withFileLock(home, "cost-pauses", () => discardPauseLocked(home, id, by, opts), { label: "成本暂停账本" });
}

/** discardPause async 双生（119）：同一把 cost-pauses 锁 async 版，
 * 锁内 load/save/audit/mirror 全 async，文案逐字一致。 */
export async function discardPauseAsync(home: string, id: string, by: string, opts?: { runId?: string | null }): Promise<CostPause> {
  const release = await acquireFileLockAsync(home, "cost-pauses", { label: "成本暂停账本" });
  try {
    const store = await loadPauseStoreAsync(home);
    const pause = applyDiscardPause(store, id, by);
    await saveJsonAtomicAsync(home, PAUSES_FILE, store);
    await appendCostCapsAuditAsync(home, { action: "cost_cap_discarded", pause_id: pause.id, agent: pause.agent, by: pause.decidedBy });
    await mirrorEventAsync(home, opts?.runId ?? pause.runId, "cost_cap_discarded", { pause_id: pause.id, agent: pause.agent });
    return pause;
  } finally {
    await release();
  }
}

/** 放弃判定+落账核（119 抽出，sync/async 共用，不做 IO）。 */
function applyDiscardPause(store: PauseStore, id: string, by: string): CostPause {
  const pause = store.pauses.find((p) => p.id === id);
  if (!pause) throw new CostCapsError(`找不到暂停记录 ${id}`);
  if (pause.status !== "paused") throw new CostCapsError(`暂停记录 ${id} 已是 ${pause.status}，不能再放弃`);
  pause.status = "discarded";
  pause.decidedBy = (by ?? "cli").trim() || "cli";
  pause.decidedAt = nowIso();
  pause.note = "人工放弃恢复";
  return pause;
}

function discardPauseLocked(home: string, id: string, by: string, opts?: { runId?: string | null }): CostPause {
  const store = loadPauseStore(home);
  const pause = applyDiscardPause(store, id, by);
  saveJsonAtomic(home, PAUSES_FILE, store);
  appendCostCapsAudit(home, { action: "cost_cap_discarded", pause_id: pause.id, agent: pause.agent, by: pause.decidedBy });
  mirrorEvent(home, opts?.runId ?? pause.runId, "cost_cap_discarded", { pause_id: pause.id, agent: pause.agent });
  return pause;
}

/**
 * 判定通过返回 null；超了先建暂停记录（同 agent 同层同月去重），再返回
 */
export function tieredReserveLimits(home: string, agent: string): ReserveLimit[] {
  const id = (agent ?? "").trim();
  if (!SOUL_AGENT_ID_RE.test(id)) throw new CostCapsError("判定分层上限须给合法的 agent id");
  const cap = loadCapsStore(home).caps.find((c) => c.scope === `agent:${id}`) ?? null;
  if (!cap || cap.dayUsd === null || cap.dayUsd === undefined) return [];
  const daySpend = new UsageLedger(home).dayAgentTotal(localDateString(), id);
  return [{ scope: `tiered:${cap.scope}:day`, limitUsd: cap.dayUsd, spentUsd: daySpend.spentUsd }];
}

/**
 * tieredReserveLimits 的 async 等价（第 92 批）：校验顺序（agent 先验、
 * 镜像读数）。同步版保留兼容（同步 makeTieredCapCheck 内部在用）。
 */
export async function tieredReserveLimitsAsync(home: string, agent: string): Promise<ReserveLimit[]> {
  const id = (agent ?? "").trim();
  if (!SOUL_AGENT_ID_RE.test(id)) throw new CostCapsError("判定分层上限须给合法的 agent id");
  const cap = (await loadCapsStoreAsync(home)).caps.find((c) => c.scope === `agent:${id}`) ?? null;
  if (!cap || cap.dayUsd === null || cap.dayUsd === undefined) return [];
  const ledger = new UsageLedger(home);
  const { daySpend } = await usageTieredSpendAsync(ledger.file, monthKeyString(), localDateString(), id);
  return [{ scope: `tiered:${cap.scope}:day`, limitUsd: cap.dayUsd, spentUsd: daySpend.spentUsd }];
}

/** 分层回调判定结论：null = 未超限；exceeded 时 message 为中止文案。 */
export type TieredCapVerdict = { exceeded: boolean; message: string } | null;

/** 分层回调 + 预留层提供者：agent 在 reserveNextCall 里读 reserveLimits 接线。 */
export type TieredCapCheck = ((runSpentUsd: number | null, runTokens: number) => TieredCapVerdict) & {
  reserveLimits?: () => ReserveLimit[];
};

/** TieredCapCheck 的 async 版（第 92 批）：回调与预留层都回 Promise，
 * agent 侧全链 await；判定/文案/fail-closed 与同步版逐字一致。 */
export type TieredCapCheckAsync = ((runSpentUsd: number | null, runTokens: number) => Promise<TieredCapVerdict>) & {
  reserveLimits?: () => Promise<ReserveLimit[]>;
};

export function makeTieredCapCheck(
  home: string,
  agent: string,
  holder?: TieredCtxHolder,
): TieredCapCheck {
  const check: TieredCapCheck = (runSpentUsd, runTokens) => {
    let ev: TieredEvaluation;
    try {
      ev = evaluateTieredCaps(home, { agent, inProgressUsd: runSpentUsd, inProgressTokens: runTokens });
    } catch (err) {
      //第 42 批：评估本身失败（账本损坏等）fail-closed——返回超限中止，不能把「判定出错」当「未超限」放行（暂停记录写不上仍可容忍，见下）。
      return { exceeded: true, message: `成本上限判定失败，已按超限中止：${err instanceof Error ? err.message : String(err)}` };
    }
    if (ev.allowed) return null;
    try {
      pauseForCap(home, ev, { taskId: holder?.taskId ?? null, runId: holder?.runId ?? null });
    } catch { /* 暂停记录写不上不拦中止 */ }
    return { exceeded: true, message: tieredExceededMessage(ev) };
  };
  //第 45 批：把预留层挂在回调上，现有调用方（cli/bot）零改动，agent 的 reserveNextCall 读它把 tiered 层传进 budget.reserve。第 92 批：生产调用方（cli/bot）已切 makeTieredCapCheckAsync，同步版保留作公开兼容面，不删。
  check.reserveLimits = () => tieredReserveLimits(home, agent);
  return check;
}

/**
 * makeTieredCapCheck 的 async 等价（第 92 批）：判定走
 * evaluateTieredCapsAsync、触顶暂停走 pauseForCapAsync、预留层走
 * tieredReserveLimitsAsync；评估失败 fail-closed 文案、暂停记录写不上
 */
export function makeTieredCapCheckAsync(
  home: string,
  agent: string,
  holder?: TieredCtxHolder,
): TieredCapCheckAsync {
  const check: TieredCapCheckAsync = async (runSpentUsd, runTokens) => {
    let ev: TieredEvaluation;
    try {
      ev = await evaluateTieredCapsAsync(home, { agent, inProgressUsd: runSpentUsd, inProgressTokens: runTokens });
    } catch (err) {
      return { exceeded: true, message: `成本上限判定失败，已按超限中止：${err instanceof Error ? err.message : String(err)}` };
    }
    if (ev.allowed) return null;
    try {
      await pauseForCapAsync(home, ev, { taskId: holder?.taskId ?? null, runId: holder?.runId ?? null });
    } catch { /* 暂停记录写不上不拦中止 */ }
    return { exceeded: true, message: tieredExceededMessage(ev) };
  };
  check.reserveLimits = () => tieredReserveLimitsAsync(home, agent);
  return check;
}


export interface AuditSource {
  file: string;
  label: string;
}

export const AUDIT_SOURCES: AuditSource[] = [
  { file: "governance-audit.jsonl", label: "governance" },
  { file: "sso-audit.jsonl", label: "sso" },
  { file: "accounts-audit.jsonl", label: "accounts" },
  { file: "business-redlines-audit.jsonl", label: "redlines" },
  { file: "soul-audit.jsonl", label: "soul" },
    { file: "trust-ladder-audit.jsonl", label: "trust" },
    { file: "model-switch-audit.jsonl", label: "model_switch" },
    { file: "bot-audit.jsonl", label: "bot" },
    { file: "script-preauth-audit.jsonl", label: "script_preauth" },
    { file: "handover-contract-audit.jsonl", label: "handover_contract" },
    { file: "policy-audit.jsonl", label: "policy" },
    { file: "gateway-audit.jsonl", label: "gateway" },
];

/** 稳定序列化（键排序，递归）：同一条记录在任何机器上算出的哈希都一样。 */
export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalStringify(v)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`).join(",")}}`;
}

function chainHash(prevHash: string, recordWithoutHash: Record<string, unknown>): string {
  return hashText(canonicalStringify({ ...recordWithoutHash, prev_hash: prevHash }));
}

function fileSha256(path: string): string | null {
  try {
    if (!existsSync(path) || lstatSync(path).isSymbolicLink()) return null;
    return hashText(readFileSync(path, "utf-8"));
  } catch {
    return null;
  }
}

/** fileSha256 async 双生（120）。 */
async function fileSha256Async(path: string): Promise<string | null> {
  try {
    if ((await lstatAsync(path)).isSymbolicLink()) return null;
    return hashText(await readFileAsync(path, "utf-8"));
  } catch { return null; }
}

export interface ExportAuditResult {
  lines: number;
  outPath: string | null;
  outHash: string;
  headerHash: string;
  text: string;
}

export interface ExportAuditOptions {
  from?: string | null | undefined;
  to?: string | null | undefined;
  sources?: string[] | null | undefined;
  out?: string | null | undefined;
  force?: boolean;
  actor?: string | null | undefined;
  type?: string | null | undefined;
  scope?: string | null | undefined;
  initiator?: string | null | undefined;
}

const SECRET_KEY_RE = /key|token|secret|password|passwd|credential|auth|bearer/i;
const USER_PATH_RE = /(^|[\s"'=:(])(\/(?:home|tmp|Users|var|root|opt)\/[^\s"'},]*)/g;

function scrubExportValue(value: unknown, home: string): unknown {
  if (typeof value === "string") {
    const withoutHome = value.split(home).join("[home]");
    return withoutHome.replace(USER_PATH_RE, "$1[path]");
  }
  if (Array.isArray(value)) return value.map((v) => scrubExportValue(v, home));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY_RE.test(k) ? "<redacted>" : scrubExportValue(v, home);
    }
    return out;
  }
  return value;
}

function matchesExportFilter(rec: Record<string, unknown>, opts: ExportAuditOptions): boolean {
  if (opts.actor) {
    const vals = [rec["actor"], rec["actor_id"], rec["by"]];
    if (!vals.some((v) => v !== undefined && v !== null && v === opts.actor)) return false;
  }
  if (opts.type) {
    const vals = [rec["kind"], rec["action"], rec["type"]];
    if (!vals.some((v) => v !== undefined && v !== null && v === opts.type)) return false;
  }
  if (opts.scope && rec["scope"] !== opts.scope) return false;
  if (opts.initiator) {
    const vals = [rec["initiator"], rec["initiator_kind"]];
    if (!vals.some((v) => v !== undefined && v !== null && v === opts.initiator)) return false;
  }
  return true;
}

/** 导出参数校验/过滤核（120，sync/async 共用）。 */
function prepareExport(home: string, opts: ExportAuditOptions) {
  const resolvedHome = resolveHome(home);
  const from = opts.from ? new Date(`${opts.from}T00:00:00.000Z`).getTime() : null;
  const to = opts.to ? new Date(`${opts.to}T23:59:59.999Z`).getTime() : null;
  if (opts.from && Number.isNaN(from)) throw new CostCapsError(`--from 日期无效：${opts.from}（应为 YYYY-MM-DD）`);
  if (opts.to && Number.isNaN(to)) throw new CostCapsError(`--to 日期无效：${opts.to}（应为 YYYY-MM-DD）`);
  const wanted = opts.sources && opts.sources.length > 0
    ? AUDIT_SOURCES.filter((s) => opts.sources!.includes(s.label)) : AUDIT_SOURCES;
  for (const label of opts.sources ?? []) {
    if (!AUDIT_SOURCES.some((s) => s.label === label)) throw new CostCapsError(`审计来源无效：${label}（应为 ${AUDIT_SOURCES.map((s) => s.label).join("、")}）`);
  }
  const inRange = (rec: Record<string, unknown>): boolean => {
    if (from === null && to === null) return true;
    const at = typeof rec["at"] === "string" ? new Date(rec["at"]).getTime() : NaN;
    if (Number.isNaN(at)) return true;
    if (from !== null && at < from) return false;
    if (to !== null && at > to) return false;
    return true;
  };
  return { resolvedHome, wanted, inRange };
}

type SourceInfo = { file: string; label: string; sha256: string | null; lines: number; skippedBad: number };

/** 单源行解析核（120）：坏行/过滤口径 sync/async 逐字一致。 */
function parseSourceLines(ledgerLines: string[], missing: number, label: string,
  inRange: (r: Record<string, unknown>) => boolean, opts: ExportAuditOptions,
  records: Record<string, unknown>[]): { lines: number; skippedBad: number } {
  let lines = 0; let skippedBad = missing;
  for (const line of ledgerLines) {
    try {
      const rec = JSON.parse(line) as Record<string, unknown>;
      if (!rec || typeof rec !== "object") { skippedBad += 1; continue; }
      if (!inRange(rec) || !matchesExportFilter(rec, opts)) continue;
      lines += 1; records.push({ ...rec, _source: label });
    } catch { skippedBad += 1; }
  }
  return { lines, skippedBad };
}

/** 导出文本拼装核（120）：头部/脱敏/哈希链 sync/async 共用。 */
function buildExportText(resolvedHome: string, sourceInfos: SourceInfo[],
  records: Record<string, unknown>[], policyHash: string | null, mandateHash: string | null) {
  const headerWithoutHash: Record<string, unknown> = {
    type: "export_header", version: 1, format: "nyra-audit-export/1", exported_at: nowIso(),
    sources: sourceInfos,
    policy: { file: "governance-policy.json", sha256: policyHash },
    mandates: { file: "governance-mandates.json", sha256: mandateHash },
  };
  const headerHash = chainHash("0".repeat(64), headerWithoutHash);
  const outLines: string[] = [JSON.stringify({ ...headerWithoutHash, prev_hash: "0".repeat(64), hash: headerHash })];
  let prevHash = headerHash; let seq = 0;
  for (const rec of records) {
    seq += 1;
    const { _source, ...fields } = rec;
    const scrubbed = scrubExportValue(fields, resolvedHome) as Record<string, unknown>;
    const row: Record<string, unknown> = { seq, source: _source, ...scrubbed };
    delete row["hash"]; delete row["prev_hash"];
    const hash = chainHash(prevHash, row);
    outLines.push(JSON.stringify({ ...row, prev_hash: prevHash, hash }));
    prevHash = hash;
  }
  const text = outLines.join("\n") + "\n";
  return { seq, text, outHash: hashText(text), headerHash };
}

/** @deprecated 第 120 批登记：async 路径改用 exportAuditAsync；同步版保留兼容。 */
export function exportAudit(home: string, opts: ExportAuditOptions = {}): ExportAuditResult {
  const { resolvedHome, wanted, inRange } = prepareExport(home, opts);
  const sourceInfos: SourceInfo[] = []; const records: Record<string, unknown>[] = [];
  for (const src of wanted) {
    const path = join(resolvedHome, src.file);
    let lines = 0; let skippedBad = 0;
    if (!existsSync(path) || !lstatSync(path).isSymbolicLink()) {
      const r = readLedgerAllLines(path);
      ({ lines, skippedBad } = parseSourceLines(r.lines, r.missingSegments.length, src.label, inRange, opts, records));
    }
    sourceInfos.push({ file: src.file, label: src.label, sha256: fileSha256(path), lines, skippedBad });
  }
  const { seq, text, outHash, headerHash } = buildExportText(resolvedHome, sourceInfos, records,
    fileSha256(join(resolvedHome, "governance-policy.json")), fileSha256(join(resolvedHome, "governance-mandates.json")));
  let outPath: string | null = null;
  if (opts.out) {
    outPath = resolve(opts.out);
    if (existsSync(outPath) && !opts.force) throw new CostCapsError(`导出目标已存在：${outPath}（加 --force 覆盖，或换个路径）`);
    if (existsSync(outPath) && lstatSync(outPath).isSymbolicLink()) throw new CostCapsError(`导出目标不能是符号链接：${outPath}`);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, text, { mode: 0o600 });
  }
  appendCostCapsAudit(home, { action: "audit_exported", lines: seq, out_hash: outHash.slice(0, 12), sources: wanted.map((s) => s.label).join(",") });
  return { lines: seq, outPath, outHash, headerHash, text };
}

/** exportAudit async 双生（120）：读段/哈希/落盘/审计全 async，格式逐字一致。 */
export async function exportAuditAsync(home: string, opts: ExportAuditOptions = {}): Promise<ExportAuditResult> {
  const { resolvedHome, wanted, inRange } = prepareExport(home, opts);
  const sourceInfos: SourceInfo[] = []; const records: Record<string, unknown>[] = [];
  for (const src of wanted) {
    const path = join(resolvedHome, src.file);
    let lines = 0; let skippedBad = 0;
    let symlink = false;
    try { symlink = (await lstatAsync(path)).isSymbolicLink(); } catch { /* 不存在同同步版 */ }
    if (!symlink) {
      const r = await readLedgerAllLinesAsync(path);
      ({ lines, skippedBad } = parseSourceLines(r.lines, r.missingSegments.length, src.label, inRange, opts, records));
    }
    sourceInfos.push({ file: src.file, label: src.label, sha256: await fileSha256Async(path), lines, skippedBad });
  }
  const { seq, text, outHash, headerHash } = buildExportText(resolvedHome, sourceInfos, records,
    await fileSha256Async(join(resolvedHome, "governance-policy.json")),
    await fileSha256Async(join(resolvedHome, "governance-mandates.json")));
  let outPath: string | null = null;
  if (opts.out) {
    outPath = resolve(opts.out);
    let st: Awaited<ReturnType<typeof lstatAsync>> | null = null;
    try { st = await lstatAsync(outPath); } catch { /* 不存在 */ }
    if (st && !opts.force) throw new CostCapsError(`导出目标已存在：${outPath}（加 --force 覆盖，或换个路径）`);
    if (st?.isSymbolicLink()) throw new CostCapsError(`导出目标不能是符号链接：${outPath}`);
    await mkdirAsync(dirname(outPath), { recursive: true });
    await writeFileAsync(outPath, text, { mode: 0o600 });
  }
  await appendCostCapsAuditAsync(home, { action: "audit_exported", lines: seq, out_hash: outHash.slice(0, 12), sources: wanted.map((s) => s.label).join(",") });
  return { lines: seq, outPath, outHash, headerHash, text };
}

export interface VerifyAuditResult {
  ok: boolean;
  lines: number;
  firstError: string | null;
  sourceWarnings: string[];
}

/**
 * 才是篡改。
 */
/** 验链核（120）：头部/seq/哈希链判定 sync/async 共用；ok 时带 header 供来源警告。 */
function verifyChain(lines: string[]): { ok: boolean; lines: number; firstError: string | null; header?: Record<string, unknown> } {
  if (lines.length === 0) return { ok: false, lines: 0, firstError: "导出文件是空的" };
  let header: Record<string, unknown>;
  try { header = JSON.parse(lines[0]!) as Record<string, unknown>; }
  catch { return { ok: false, lines: 0, firstError: "第 1 行（头部）不是合法 JSON" }; }
  if (header["type"] !== "export_header" || header["format"] !== "nyra-audit-export/1") {
    return { ok: false, lines: 0, firstError: "第 1 行不是 nyra-audit-export/1 的头部" };
  }
  const { hash: headerHash, prev_hash: headerPrev, ...headerRest } = header;
  if (headerPrev !== "0".repeat(64)) return { ok: false, lines: 0, firstError: "头部 prev_hash 不是 64 个 0" };
  if (typeof headerHash !== "string" || chainHash("0".repeat(64), headerRest) !== headerHash) {
    return { ok: false, lines: 0, firstError: "头部哈希对不上（头部被改过）" };
  }
  let prevHash = headerHash as string;
  for (let i = 1; i < lines.length; i++) {
    const lineNo = i + 1;
    let row: Record<string, unknown>;
    try { row = JSON.parse(lines[i]!) as Record<string, unknown>; }
    catch { return { ok: false, lines: i - 1, firstError: `第 ${lineNo} 行不是合法 JSON` }; }
    if (row["seq"] !== i) return { ok: false, lines: i - 1, firstError: `第 ${lineNo} 行 seq 应为 ${i}，实际是 ${JSON.stringify(row["seq"])}` };
    if (row["prev_hash"] !== prevHash) return { ok: false, lines: i - 1, firstError: `第 ${lineNo} 行 prev_hash 与上一行 hash 衔接不上` };
    const { hash, prev_hash, ...rest } = row;
    if (typeof hash !== "string" || chainHash(prevHash, rest) !== hash) {
      return { ok: false, lines: i - 1, firstError: `第 ${lineNo} 行 hash 对不上（该行被改过）` };
    }
    prevHash = hash as string;
  }
  return { ok: true, lines: lines.length - 1, firstError: null, header };
}

/** 来源警告核（120）：counts 为 file→现行数，null=找不到。 */
function sourceWarnings(header: Record<string, unknown>, counts: Map<string, number | null>): string[] {
  const warnings: string[] = [];
  const sources = Array.isArray(header["sources"]) ? header["sources"] as { file: string; lines: number; skippedBad?: number }[] : [];
  for (const s of sources) {
    if (!s || typeof s.file !== "string") continue;
    if (typeof s.skippedBad === "number" && s.skippedBad > 0) {
      warnings.push(`${s.file} 导出时有 ${s.skippedBad} 行损坏被跳过，导出不完整（坏行未进链）`);
    }
    const now = counts.get(s.file);
    if (now === null || now === undefined) { warnings.push(`${s.file} 现在找不到了（导出后被删？）`); continue; }
    if (now < s.lines) warnings.push(`${s.file} 现在只有 ${now} 行，导出时有 ${s.lines} 行（被截断过？）`);
  }
  return warnings;
}

function headerSourceFiles(header: Record<string, unknown>): string[] {
  const sources = Array.isArray(header["sources"]) ? header["sources"] as { file: string }[] : [];
  return sources.filter((s) => s && typeof s.file === "string").map((s) => s.file);
}

/** @deprecated 第 120 批登记：async 路径改用 verifyAuditFileAsync；同步版保留兼容。 */
export function verifyAuditFile(home: string, path: string): VerifyAuditResult {
  let lines: string[];
  try { lines = readFileSync(path, "utf-8").split("\n").filter((l) => l.trim()); }
  catch { return { ok: false, lines: 0, firstError: `读不到导出文件：${path}`, sourceWarnings: [] }; }
  const v = verifyChain(lines);
  if (!v.ok || !v.header) return { ok: v.ok, lines: v.lines, firstError: v.firstError, sourceWarnings: [] };
  const counts = new Map<string, number | null>();
  for (const file of headerSourceFiles(v.header)) {
    const p = join(resolveHome(home), file);
    counts.set(file, existsSync(p) ? readFileSync(p, "utf-8").split("\n").filter((l) => l.trim()).length : null);
  }
  return { ok: true, lines: v.lines, firstError: null, sourceWarnings: sourceWarnings(v.header, counts) };
}

/** verifyAuditFile async 双生（120）：读文件/来源计数全 async，判定逐字一致。 */
export async function verifyAuditFileAsync(home: string, path: string): Promise<VerifyAuditResult> {
  let lines: string[];
  try { lines = (await readFileAsync(path, "utf-8")).split("\n").filter((l) => l.trim()); }
  catch { return { ok: false, lines: 0, firstError: `读不到导出文件：${path}`, sourceWarnings: [] }; }
  const v = verifyChain(lines);
  if (!v.ok || !v.header) return { ok: v.ok, lines: v.lines, firstError: v.firstError, sourceWarnings: [] };
  const counts = new Map<string, number | null>();
  for (const file of headerSourceFiles(v.header)) {
    const p = join(resolveHome(home), file);
    try { counts.set(file, (await readFileAsync(p, "utf-8")).split("\n").filter((l) => l.trim()).length); }
    catch { counts.set(file, null); }
  }
  return { ok: true, lines: v.lines, firstError: null, sourceWarnings: sourceWarnings(v.header, counts) };
}


function getFlag(args: string[], name: string): string | null {
  const i = args.indexOf(name);
  if (i === -1 || i + 1 >= args.length) return null;
  return args[i + 1]!;
}

function getAllFlags(args: string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length - 1; i += 1) {
    if (args[i] === name) out.push(args[i + 1]!);
  }
  return out;
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function money(v: number | null): string {
  return v === null ? "不限" : `$${v.toFixed(2)}`;
}

function tokens(v: number | null): string {
  return v === null ? "不限" : v.toLocaleString("en-US");
}

function printCap(cap: CostCap): void {
  console.log(`${cap.scope}：每日美元 ${money(cap.dayUsd ?? null)}，每日 token ${tokens(cap.dayTokens ?? null)}（${cap.setBy}，${cap.setAt}，${cap.reason}）`);
}

function printEvaluation(ev: TieredEvaluation): void {
  console.log(`分层判定（${ev.day}，agent ${ev.agent}）：${ev.allowed ? "通过" : "已超限"}`);
  for (const l of ev.layers) {
    const usd = l.capUsd === null ? "美元不限" : `美元 $${l.spentUsd.toFixed(4)} / ${money(l.capUsd)}${l.usdKnown ? "" : "（算不出，不判）"}`;
    const tok = l.capTokens === null ? "token 不限" : `token ${l.spentTokens.toLocaleString("en-US")} / ${tokens(l.capTokens)}`;
    console.log(`  ${l.scope}（当日）：${usd}；${tok}${l.exceeded ? ` ← 超限（${l.binding}）` : ""}`);
  }
  for (const w of ev.warnings) {
    console.log(`  提醒：${w.scope}（当日）${w.kind === "usd" ? "美元" : "token"}已用 ${(w.pct * 100).toFixed(0)}%，到 80% 了`);
  }
  if (ev.unattributedUsd > 0 || ev.unattributedTokens > 0) {
    console.log(`  未归属：$${ev.unattributedUsd.toFixed(4)} / ${ev.unattributedTokens.toLocaleString("en-US")} token（分层数是下界）`);
  }
  if (!ev.allowed) console.log(`  ${ev.bindingReason}`);
}

function parseUsdFlag(args: string[], name: string, nullName: string): number | null | undefined {
  if (hasFlag(args, nullName)) return null;
  const raw = getFlag(args, name);
  if (raw === null) return undefined;
  const v = Number(raw);
  if (!Number.isFinite(v) || v < 0) throw new CostCapsError(`${name} 必须是 ≥ 0 的数字`);
  return v;
}

function parseTokensFlag(args: string[], name: string, nullName: string): number | null | undefined {
  if (hasFlag(args, nullName)) return null;
  const raw = getFlag(args, name);
  if (raw === null) return undefined;
  const v = Number(raw);
  if (!Number.isFinite(v) || v < 0 || !Number.isInteger(v)) throw new CostCapsError(`${name} 必须是非负整数`);
  return v;
}

/** @deprecated 第 119 批登记：async 路径改用 handleCapsAsync；同步版保留兼容。 */
export function handleCaps(args: string[], home: string): number {
  const [sub, ...rest] = args;
  const json = hasFlag(args, "--json");
  if (!sub) {
    console.log("用法：nyra governance caps <set|list|show|check|assign-team|pause|resume|discard|pauses> ...（详见 docs/governance.md）");
    return 0;
  }
  if (sub === "set") {
    const scope = getFlag(rest, "--scope");
    if (!scope) throw new CostCapsError("用法：nyra governance caps set --scope <范围> [--day-usd <美元>|--day-usd-null] [--day-tokens <数>|--day-tokens-null] --reason <原因>（只支持 agent 层每日上限）");
    const reason = getFlag(rest, "--reason");
    if (!reason) throw new CostCapsError("设上限须写原因：--reason <原因>");
    const dayUsd = parseUsdFlag(rest, "--day-usd", "--day-usd-null");
    const dayTokens = parseTokensFlag(rest, "--day-tokens", "--day-tokens-null");
    if (dayUsd === undefined && dayTokens === undefined) throw new CostCapsError("至少给一项：--day-usd 或 --day-tokens（--day-usd-null / --day-tokens-null 是取消该项；只支持 agent 层）");
    const cap = setCap(home, scope, { dayUsd, dayTokens, by: getFlag(rest, "--by") ?? undefined, reason });
    if (cap === null) console.log(`已删掉 ${scope} 层的上限（放宽，已进证据链）`);
    else {
      console.log(`上限已设：${cap.scope}：每日美元 ${money(cap.dayUsd ?? null)}，每日 token ${tokens(cap.dayTokens ?? null)}`);
      const rel = listRelaxations(home).filter((r) => r.scope === scope);
      if (rel.length > 0 && rel[0]!.at >= cap.setAt) console.log("  注意：这次是放宽（上限抬高或取消），已记进证据链。");
    }
    return 0;
  }
  if (sub === "list") {
    const caps = listCaps(home);
    const store = loadCapsStore(home);
    if (json) {
      printJson({ caps, agentTeams: store.agentTeams, relaxations: store.relaxations.length });
    } else if (caps.length === 0 && Object.keys(store.agentTeams).length === 0) {
      console.log("还没设过分层上限（分层只剩 agent 层每日上限）");
    } else {
      for (const c of caps) printCap(c);
      for (const [a, t] of Object.entries(store.agentTeams)) console.log(`agent ${a} → 团队 ${t}`);
      console.log(`放宽记录 ${store.relaxations.length} 条（nyra governance caps relaxations 未单列，见账本 cost-caps.json）`);
    }
    return 0;
  }
  if (sub === "show") {
    const scope = getFlag(rest, "--scope");
    if (!scope) throw new CostCapsError("用法：nyra governance caps show --scope <范围>");
    const cap = getCap(home, scope);
    if (!cap) {
      console.log(`${scope} 层没设上限`);
      return 0;
    }
    if (json) printJson(cap);
    else printCap(cap);
    return 0;
  }
  if (sub === "check") {
    const agent = getFlag(rest, "--agent");
    if (!agent) throw new CostCapsError("用法：nyra governance caps check --agent <id> [--account <id>] [--role <owner|user>]");
    const ev = evaluateTieredCaps(home, {
      agent,
      accountId: getFlag(rest, "--account") ?? undefined,
      role: getFlag(rest, "--role") ?? undefined,
    });
    if (json) printJson(ev);
    else printEvaluation(ev);
    return ev.allowed ? 0 : 2;
  }
  if (sub === "assign-team") {
    const agent = getFlag(rest, "--agent");
    if (!agent) throw new CostCapsError("用法：nyra governance caps assign-team --agent <id> --team <团队 id> 或 --clear");
    const team = hasFlag(rest, "--clear") ? null : getFlag(rest, "--team");
    if (team === null && !hasFlag(rest, "--clear")) throw new CostCapsError("须给 --team <团队 id> 或 --clear");
    assignTeam(home, agent, team, getFlag(rest, "--by") ?? undefined);
    console.log(team === null ? `agent ${agent} 已解除团队归属` : `agent ${agent} 已归属团队 ${team}`);
    return 0;
  }
  if (sub === "pause") {
    const agent = getFlag(rest, "--agent");
    if (!agent) throw new CostCapsError("用法：nyra governance caps pause --agent <id> [--task <任务 id>] [--run <运行 id>] --reason <原因>");
    const reason = getFlag(rest, "--reason");
    if (!reason) throw new CostCapsError("手动暂停须写原因：--reason <原因>");
    const ev = evaluateTieredCaps(home, { agent });
    const pause = pauseForCap(home, ev, {
      taskId: getFlag(rest, "--task") ?? undefined,
      runId: getFlag(rest, "--run") ?? undefined,
    });
    console.log(`暂停记录 ${pause.id}（agent ${agent}，检查点：${pause.checkpointRef ?? "无（agent + 月份）"}）`);
    console.log(`  恢复：nyra governance caps resume ${pause.id} --yes（先重判上限，还超就拒绝）`);
    return 0;
  }
  if (sub === "resume" || sub === "discard") {
    const id = rest[0];
    if (!id) throw new CostCapsError(`用法：nyra governance caps ${sub} <暂停 id> --yes`);
    if (!hasFlag(rest, "--yes")) {
      console.log(`${sub === "resume" ? "恢复" : "放弃"}暂停 ${id}：确认请加 --yes。`);
      return 2;
    }
    const pause = sub === "resume" ? resumePause(home, id, "cli") : discardPause(home, id, "cli");
    console.log(`暂停 ${pause.id} 已标为 ${pause.status}${pause.status === "resumed" && pause.taskId ? "（任务板任务已回队列）" : ""}`);
    return 0;
  }
  if (sub === "pauses") {
    const status = getFlag(rest, "--status") as CostPause["status"] | null;
    const agent = getFlag(rest, "--agent") ?? undefined;
    printPauses(listPauses(home, { status: status ?? undefined, agent }), json);
    return 0;
  }
  throw new CostCapsError("用法：nyra governance caps <set|list|show|check|assign-team|pause|resume|discard|pauses> ...");
}

/** handleCaps async 双生（118 起、119 全子命令）：set/list/show/ */
export async function handleCapsAsync(args: string[], home: string): Promise<number> {
  const [sub, ...rest] = args;
  const json = hasFlag(args, "--json");
  if (!sub) {
    console.log("用法：nyra governance caps <set|list|show|check|assign-team|pause|resume|discard|pauses> ...（详见 docs/governance.md）");
    return 0;
  }
  if (sub === "set") {
    const scope = getFlag(rest, "--scope");
    if (!scope) throw new CostCapsError("用法：nyra governance caps set --scope <范围> [--day-usd <美元>|--day-usd-null] [--day-tokens <数>|--day-tokens-null] --reason <原因>（只支持 agent 层每日上限）");
    const reason = getFlag(rest, "--reason");
    if (!reason) throw new CostCapsError("设上限须写原因：--reason <原因>");
    const dayUsd = parseUsdFlag(rest, "--day-usd", "--day-usd-null");
    const dayTokens = parseTokensFlag(rest, "--day-tokens", "--day-tokens-null");
    if (dayUsd === undefined && dayTokens === undefined) throw new CostCapsError("至少给一项：--day-usd 或 --day-tokens（--day-usd-null / --day-tokens-null 是取消该项；只支持 agent 层）");
    const cap = await setCapAsync(home, scope, { dayUsd, dayTokens, by: getFlag(rest, "--by") ?? undefined, reason });
    if (cap === null) console.log(`已删掉 ${scope} 层的上限（放宽，已进证据链）`);
    else {
      console.log(`上限已设：${cap.scope}：每日美元 ${money(cap.dayUsd ?? null)}，每日 token ${tokens(cap.dayTokens ?? null)}`);
      const rel = (await listRelaxationsAsync(home)).filter((r) => r.scope === scope);
      if (rel.length > 0 && rel[0]!.at >= cap.setAt) console.log("  注意：这次是放宽（上限抬高或取消），已记进证据链。");
    }
    return 0;
  }
  if (sub === "list") {
    const caps = await listCapsAsync(home);
    const store = await loadCapsStoreAsync(home);
    if (json) {
      printJson({ caps, agentTeams: store.agentTeams, relaxations: store.relaxations.length });
    } else if (caps.length === 0 && Object.keys(store.agentTeams).length === 0) {
      console.log("还没设过分层上限（分层只剩 agent 层每日上限）");
    } else {
      for (const c of caps) printCap(c);
      for (const [a, t] of Object.entries(store.agentTeams)) console.log(`agent ${a} → 团队 ${t}`);
      console.log(`放宽记录 ${store.relaxations.length} 条（nyra governance caps relaxations 未单列，见账本 cost-caps.json）`);
    }
    return 0;
  }
  if (sub === "show") {
    const scope = getFlag(rest, "--scope");
    if (!scope) throw new CostCapsError("用法：nyra governance caps show --scope <范围>");
    const cap = await getCapAsync(home, scope);
    if (!cap) {
      console.log(`${scope} 层没设上限`);
      return 0;
    }
    if (json) printJson(cap);
    else printCap(cap);
    return 0;
  }
  if (sub === "check") {
    const agent = getFlag(rest, "--agent");
    if (!agent) throw new CostCapsError("用法：nyra governance caps check --agent <id> [--account <id>] [--role <owner|user>]");
    const ev = await evaluateTieredCapsAsync(home, {
      agent,
      accountId: getFlag(rest, "--account") ?? undefined,
      role: getFlag(rest, "--role") ?? undefined,
    });
    if (json) printJson(ev);
    else printEvaluation(ev);
    return ev.allowed ? 0 : 2;
  }
  if (sub === "assign-team") {
    const agent = getFlag(rest, "--agent");
    if (!agent) throw new CostCapsError("用法：nyra governance caps assign-team --agent <id> --team <团队 id> 或 --clear");
    const team = hasFlag(rest, "--clear") ? null : getFlag(rest, "--team");
    if (team === null && !hasFlag(rest, "--clear")) throw new CostCapsError("须给 --team <团队 id> 或 --clear");
    await assignTeamAsync(home, agent, team, getFlag(rest, "--by") ?? undefined);
    console.log(team === null ? `agent ${agent} 已解除团队归属` : `agent ${agent} 已归属团队 ${team}`);
    return 0;
  }
  if (sub === "pause") {
    const agent = getFlag(rest, "--agent");
    if (!agent) throw new CostCapsError("用法：nyra governance caps pause --agent <id> [--task <任务 id>] [--run <运行 id>] --reason <原因>");
    const reason = getFlag(rest, "--reason");
    if (!reason) throw new CostCapsError("手动暂停须写原因：--reason <原因>");
    const ev = await evaluateTieredCapsAsync(home, { agent });
    const pause = await pauseForCapAsync(home, ev, {
      taskId: getFlag(rest, "--task") ?? undefined,
      runId: getFlag(rest, "--run") ?? undefined,
    });
    console.log(`暂停记录 ${pause.id}（agent ${agent}，检查点：${pause.checkpointRef ?? "无（agent + 月份）"}）`);
    console.log(`  恢复：nyra governance caps resume ${pause.id} --yes（先重判上限，还超就拒绝）`);
    return 0;
  }
  if (sub === "resume" || sub === "discard") {
    const id = rest[0];
    if (!id) throw new CostCapsError(`用法：nyra governance caps ${sub} <暂停 id> --yes`);
    if (!hasFlag(rest, "--yes")) {
      console.log(`${sub === "resume" ? "恢复" : "放弃"}暂停 ${id}：确认请加 --yes。`);
      return 2;
    }
    const pause = sub === "resume" ? await resumePauseAsync(home, id, "cli") : await discardPauseAsync(home, id, "cli");
    console.log(`暂停 ${pause.id} 已标为 ${pause.status}${pause.status === "resumed" && pause.taskId ? "（任务板任务已回队列）" : ""}`);
    return 0;
  }
  if (sub === "pauses") {
    const status = getFlag(rest, "--status") as CostPause["status"] | null;
    const agent = getFlag(rest, "--agent") ?? undefined;
    printPauses(await listPausesAsync(home, { status: status ?? undefined, agent }), json);
    return 0;
  }
  throw new CostCapsError("用法：nyra governance caps <set|list|show|check|assign-team|pause|resume|discard|pauses> ...");
}

/** pauses 打印核（118，sync/async 共用）。 */
function printPauses(rows: CostPause[], json: boolean): void {
  if (json) {
    printJson(rows);
  } else if (rows.length === 0) {
    console.log("没有暂停记录");
  } else {
    for (const p of rows) {
      console.log(`${p.id} ${p.status} agent ${p.agent} ${p.scope}（上限 ${money(p.capUsd)} / ${tokens(p.capTokens)}，当时已花 $${p.spentUsd.toFixed(4)} / ${p.spentTokens.toLocaleString("en-US")} token，${p.at}）${p.taskId ? ` 任务 ${p.taskId}` : ""}${p.runId ? ` 运行 ${p.runId}` : ""}`);
    }
  }
}

/** audit export 选项核（120）。 */
function auditExportOpts(rest: string[]): ExportAuditOptions {
  return {
    from: getFlag(rest, "--from") ?? undefined, to: getFlag(rest, "--to") ?? undefined,
    sources: getAllFlags(rest, "--source").length > 0 ? getAllFlags(rest, "--source") : undefined,
    out: getFlag(rest, "--out") ?? undefined, force: hasFlag(rest, "--force"),
    actor: getFlag(rest, "--actor") ?? undefined, type: getFlag(rest, "--type") ?? undefined,
    scope: getFlag(rest, "--scope") ?? undefined, initiator: getFlag(rest, "--initiator") ?? undefined,
  };
}

/** audit 结果打印核（120，sync/async 共用，文案逐字）。 */
function printAuditExport(result: ExportAuditResult, json: boolean): number {
  if (result.outPath) {
    console.log(`已导出 ${result.lines} 条审计记录 → ${result.outPath}（哈希链头部 ${result.headerHash.slice(0, 12)}，文件哈希 ${result.outHash.slice(0, 12)}）`);
    console.log("  验：nyra governance audit verify <文件>");
  } else {
    process.stdout.write(result.text);
    process.stderr.write(`已导出 ${result.lines} 条审计记录（哈希链头部 ${result.headerHash.slice(0, 12)}）。\n`);
  }
  if (json && result.outPath) printJson({ lines: result.lines, out: result.outPath, outHash: result.outHash, headerHash: result.headerHash });
  return 0;
}

function printAuditVerify(result: VerifyAuditResult, json: boolean): number {
  if (json) printJson(result);
  else if (result.ok) {
    console.log(result.sourceWarnings.length
      ? `验链通过：${result.lines} 条记录，哈希链完整，但有完整性警告：`
      : `验链通过：${result.lines} 条记录，哈希链完整。`);
    for (const w of result.sourceWarnings) console.log(`  警告：${w}`);
  } else {
    console.log(`验链失败：${result.firstError}`);
    return 2;
  }
  return result.ok ? 0 : 2;
}

const AUDIT_USAGE = "用法：nyra governance audit <export|verify> [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--source <来源>] [--actor <主体>] [--type <事件类型>] [--scope <deployment|org>] [--initiator <触发方>]（详见 docs/governance.md）";

/** @deprecated 第 120 批登记：async 路径改用 handleAuditAsync；同步版保留兼容。 */
export function handleAudit(args: string[], home: string): number {
  const [sub, ...rest] = args;
  const json = hasFlag(args, "--json");
  if (!sub) { console.log(AUDIT_USAGE); return 0; }
  if (sub === "export") return printAuditExport(exportAudit(home, auditExportOpts(rest)), json);
  if (sub === "verify") {
    const file = rest[0];
    if (!file) throw new CostCapsError("用法：nyra governance audit verify <导出文件>");
    return printAuditVerify(verifyAuditFile(home, resolve(file)), json);
  }
  throw new CostCapsError("用法：nyra governance audit <export|verify> ...");
}

/** handleAudit async 双生（120）：export/verify 走双生，文案/退出码逐字一致。 */
export async function handleAuditAsync(args: string[], home: string): Promise<number> {
  const [sub, ...rest] = args;
  const json = hasFlag(args, "--json");
  if (!sub) { console.log(AUDIT_USAGE); return 0; }
  if (sub === "export") return printAuditExport(await exportAuditAsync(home, auditExportOpts(rest)), json);
  if (sub === "verify") {
    const file = rest[0];
    if (!file) throw new CostCapsError("用法：nyra governance audit verify <导出文件>");
    return printAuditVerify(await verifyAuditFileAsync(home, resolve(file)), json);
  }
  throw new CostCapsError("用法：nyra governance audit <export|verify> ...");
}
