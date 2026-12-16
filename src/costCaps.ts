// src/costCaps.ts — 缺口 43 第三批：分层成本上限 + 审计导出（企业治理控制面的最后一批）。
//
// 两件事：
//   1. 分层成本上限：只剩 agent 层每日上限（美元与 token 两种，每 Bot 当日
//      用量）。月度限额已移除（2026-11-27，用户令“月度限额全去”）：
//      org / team / role / persona 层的月度上限整个拿掉，不再能设；
//      组织级月度硬顶（config.monthly_cost_limit_usd）也不存在了。
//      放宽上限本身要进证据链（谁、什么时候、从多少抬到多少、为什么）。
//      触顶时任务进可恢复暂停态（检查点已落盘），不是直接丢弃。
//   2. 审计导出：把治理审计日志导出给 SIEM，格式固定一种（JSONL），每条记
//      录带哈希链（改一行就验得出来）；导出操作本身进证据链。
//
// 几个定夺（写死在这里，免得后人各说各话）：
//   - 每日上限只在 agent 层有意义（每 Bot 当日用量）；其他层传了也直接拒绝，
//     不静默收下。没配每日上限时，分层不拦人。
//   - 花费口径：agent 每日层 = 用量账本按 agent 归属拆分的当日花费（与
//     checkAutoAllowed 同口径）；MCP 花费没有 agent 归属，分层不含 MCP——
//     这是诚实边界，不是漏洞，写进文档。
//   - 分层花费是下界：账本里没归属的行（旧行、CLI 交互运行、网关会话）
//     分不下去，只会让分层判定晚触发、不会误触发。
//   - 暂停的“检查点”就是运行记录 + 任务板行：runId 指向的运行记录里有
//     完整状态与用量，任务板行里有任务元数据；不另写一份检查点文件，
//     恢复时按运行记录/任务板行续。没有 runId/taskId 的暂停，检查点就
//     是 agent + 当日 + 当时已花（记录里写清）。
//   - 审计导出只覆盖治理控制面的 5 份审计日志（governance、sso、
//     accounts、business-redlines、soul）；运行级证据链（runs/ 下每运
//     行的 events.jsonl）不在本导出里——那是另一份量级的导出，后续再做。
//   - 旧 caps 文件迁移：load 时剥掉月度字段（monthUsd/monthTokens），
//     无剩余限额的层（非 agent 层、或只剩月度字段的 agent 层）丢掉；
//     relaxations 历史旧值不重写（审计历史原样留着）。
//
// 护城河：
//   - 账本全部原子写 0600，损坏先备份再抛错、不静默重建；
//   - 审计写失败不抛错（审计丢了不该拦住正事），但返回 false；
//   - 事件里只记 id 与 12 位指纹，不记原文、不记绝对路径、不记密钥；
//   - 本模块不 import governance.ts（governance.ts 要调这里的
//     evaluateTieredCaps，单向依赖，不成环）；审计链与运行事件镜像用
//     本模块自己的小函数（与 governance.ts / kanban.ts 同款写法）。
import { closeSync, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync, writeSync } from "node:fs";
import {
  copyFile as copyFileAsync, lstat as lstatAsync, mkdir as mkdirAsync,
  open as openAsync, readFile as readFileAsync, readdir as readdirAsync,
  rename as renameAsync, rm as rmAsync,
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
import { readLedgerAllLines, rotateLedgerIfNeeded, rotateLedgerIfNeededAsync } from "./resourceLimits.ts";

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
   *  `no-pricing:<模型>`（未配单价）或 `missing-usage:<n>次调用未报用量`。
   *  老行没有这个字段，读作 undefined；分层暂停也不填。 */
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

function backupCorrupt(path: string): void {
  try {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    copyFileSync(path, `${path}.corrupt-${stamp}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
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
  renameSync(tmp, path);
}

function loadJson<T>(home: string, file: string, empty: T, validate: (raw: unknown) => raw is T): T {
  const path = join(resolveHome(home), file);
  if (!existsSync(path)) return empty;
  if (lstatSync(path).isSymbolicLink()) throw new CostCapsError(`${file} 不能是符号链接`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    backupCorrupt(path);
    throw new CostCapsError(`${file} 损坏，已备份，请检查后恢复`);
  }
  if (!validate(raw)) {
    backupCorrupt(path);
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
  // 只在内存里做（下次 setCap 保存时自然落盘）；relaxations 历史不重写。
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
  const backup = async (): Promise<void> => {
    try {
      const d = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
      await copyFileAsync(path, `${path}.corrupt-${stamp}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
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

// ---- 第 93 批：锁内同步 IO 改 async（92 批登记残余）----
// prepare/finish 三件的账本读、原子写、审计 append、事件镜像此前
// 在 async 锁内仍走同步 IO 堵事件循环；本批补 Async 双生，判定核心
// 与文案/fail-closed 口径逐字一致，同步版保留兼容。

async function backupCorruptAsync(path: string): Promise<void> {
  try {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    await copyFileAsync(path, `${path}.corrupt-${stamp}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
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
    await renameAsync(tmp, path);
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
  try {
    raw = JSON.parse(await readFileAsync(path, "utf-8"));
  } catch {
    await backupCorruptAsync(path);
    throw new CostCapsError(`${file} 损坏，已备份，请检查后恢复`);
  }
  if (!validate(raw)) {
    await backupCorruptAsync(path);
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

// ---------------------------------------------------------------------------
// 上限账本：范围解析与设置
// ---------------------------------------------------------------------------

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

export function getCap(home: string, scope: string): CostCap | null {
  const store = loadCapsStore(home);
  return store.caps.find((c) => c.scope === scope) ?? null;
}

export function listCaps(home: string): CostCap[] {
  return loadCapsStore(home).caps.slice().sort((a, b) => a.scope.localeCompare(b.scope));
}

export function listRelaxations(home: string): CapRelaxation[] {
  return loadCapsStore(home).relaxations.slice().sort((a, b) => b.at.localeCompare(a.at));
}

/**
 * 设一层上限。dayUsd/dayTokens 传 undefined = 保持原值，null = 取消该项。
 * 两项都取消（或本来就没这一层）= 整层删掉。
 *   - 只支持 agent 层每日上限：org / team / role / persona 层不再能设
 *     上限（月度限额已移除，分层只剩 agent 层每日维）；monthUsd /
 *     monthTokens 也不再接受，传了直接拒绝。
 *   - 抬高上限或取消上限 = 放宽：记一条 relaxations + 审计（谁、什么时候、
 *     从多少到多少、为什么）；调低或新设上限 = 收紧，只记审计。
 */
export function setCap(
  home: string,
  scope: string,
  opts: { monthUsd?: number | null; monthTokens?: number | null; dayUsd?: number | null | undefined; dayTokens?: number | null | undefined; by?: string | undefined; reason: string; runId?: string | null },
): CostCap | null {
  // 第 45 批：整表读-改-写套锁，收紧（调低/新设）不被并发旧快照整表覆盖复活。
  return withFileLock(home, "cost-caps", () => setCapLocked(home, scope, opts), { label: "成本上限账本" });
}
function setCapLocked(
  home: string,
  scope: string,
  opts: { monthUsd?: number | null; monthTokens?: number | null; dayUsd?: number | null | undefined; dayTokens?: number | null | undefined; by?: string | undefined; reason: string; runId?: string | null },
): CostCap | null {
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
  const store = loadCapsStore(home);
  const existing = store.caps.find((c) => c.scope === scope);
  const nextDayUsd = opts.dayUsd === undefined ? (existing?.dayUsd ?? null) : dayUsd;
  const nextDayTokens = opts.dayTokens === undefined ? (existing?.dayTokens ?? null) : dayTokens;
  const relaxations: CapRelaxation[] = [];
  const relax = (field: "dayUsd" | "dayTokens" | "cap-removed", oldValue: number | null, newValue: number | null): void => {
    const r: CapRelaxation = {
      id: newCapRelaxationId(), at: nowIso(), scope, field, oldValue, newValue, by, reason,
    };
    relaxations.push(r);
    store.relaxations.unshift(r);
    if (store.relaxations.length > MAX_HISTORY) store.relaxations.length = MAX_HISTORY;
    appendCostCapsAudit(home, {
      action: "cost_cap_relaxed", scope, field, old_value: oldValue, new_value: newValue, by, reason_hash: shortHash(reason),
    });
    mirrorEvent(home, opts.runId ?? null, "cost_cap_relaxed", { scope, field, old_value: oldValue, new_value: newValue });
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
    // 两项都空 = 整层删掉（放宽：原来有上限，现在没了）。
    if (existing) {
      relax("cap-removed", null, null);
      store.caps = store.caps.filter((c) => c.scope !== scope);
      saveJsonAtomic(home, CAPS_FILE, store);
    }
    return null;
  }
  const cap: CostCap = {
    scope, kind,
    dayUsd: nextDayUsd, dayTokens: nextDayTokens,
    setBy: by, setAt: nowIso(), reason,
  };
  if (existing) {
    Object.assign(existing, cap);
  } else {
    store.caps.push(cap);
  }
  saveJsonAtomic(home, CAPS_FILE, store);
  if (relaxations.length === 0) {
    appendCostCapsAudit(home, {
      action: "cost_cap_set", scope, day_usd: nextDayUsd, day_tokens: nextDayTokens, by, reason_hash: shortHash(reason),
    });
    mirrorEvent(home, opts.runId ?? null, "cost_cap_set", { scope, field: "cap" });
  }
  return cap;
}

/** agent 归属哪个团队（v1 单归属）；teamId 为 null = 解除归属。 */
export function assignTeam(home: string, agent: string, teamId: string | null, by?: string): string | null {
  return withFileLock(home, "cost-caps", () => assignTeamLocked(home, agent, teamId, by), { label: "成本上限账本" });
}
function assignTeamLocked(home: string, agent: string, teamId: string | null, by?: string): string | null {
  if (!SOUL_AGENT_ID_RE.test(agent)) throw new CostCapsError("agent 必须是小写字母开头的 agent id");
  if (teamId !== null && !TEAM_ID_RE.test(teamId)) throw new CostCapsError(`团队 id 无效：${JSON.stringify(teamId)}`);
  const store = loadCapsStore(home);
  if (teamId === null) delete store.agentTeams[agent];
  else store.agentTeams[agent] = teamId;
  saveJsonAtomic(home, CAPS_FILE, store);
  appendCostCapsAudit(home, { action: "cost_cap_team_assigned", agent, team: teamId, by: (by ?? "cli").trim() || "cli" });
  return teamId;
}

/** 同步读账号文件取角色（AccountStore 的方法全是 async，同步判定走文件直读；文件坏了/没有该账号时返回 null，角色层跳过，不拦判定）。 */

// ---------------------------------------------------------------------------
// 分层判定（纯判定，不执行；与单次硬顶同一份数、同一诚实边界）
// ---------------------------------------------------------------------------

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

/**
 * 分层判定核心（第 91 批抽出，同步/async 双生共用）：输入是已读到的
 * caps 账本、当月未归属花费与当日该 agent 花费（没设每日上限时
 * daySpend 为 null、不读当日账），输出层/触顶文案逐字不变。
 */
function tieredVerdict(
  core: { agent: string; month: string; inUsd: number | null; inTokens: number },
  agentCap: CostCap | null,
  unattributed: { spentUsd: number; totalTokens: number },
  daySpend: { spentUsd: number; totalTokens: number } | null,
): TieredEvaluation {
  const layers: TierCheck[] = [];
  // agent 每日层（只在该 agent 设了每日上限时出现；窗口是本地自然日，
  // 当日没归属/没计价的部分同样只算下界）。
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
 * 分层上限判定。只剩 agent 层每日上限：
 *   - agent：该 agent 自己当日的花费（本地自然日，美元与 token 两维）。
 * 进行中的花费（inProgress）加到该层——同一笔钱在各层都算数。
 * 美元数算不出（未计价）时美元层不判超，只判 token。
 * org / team / role / persona 层已随月度限额移除，不再判定（旧 caps
 * 文件里的这些层由 loadCapsStore 在读时丢掉）。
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

/**
 * 用量账本判定读数的 async 镜像（第 91 批）：usageLedger 尚无 async
 * 面，按 readAllWithMeta + monthSpendByAgent / dayAgentTotal 的归属
 * 口径逐项镜像——归档段按序 + 当前段、坏行/形状不对跳过、未归属行
 * 只进 unattributed。判定只用 spentUsd/totalTokens 两数，incomplete
 * 与坏行数不进分层判定（fail-closed 坏行门在 governance 接单门另算）。
 */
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
 * 账本与用量账本走 fs/promises 真 async IO，校验顺序（agent 先验、
 * caps 损坏先抛）、判定核心与触顶文案与同步版逐字一致。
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

// ---------------------------------------------------------------------------
// 可恢复暂停态
// ---------------------------------------------------------------------------

export function listPauses(home: string, filter?: { status?: CostPause["status"] | undefined; agent?: string | undefined }): CostPause[] {
  const store = loadPauseStore(home);
  return store.pauses
    .filter((p) => (!filter?.status || p.status === filter.status) && (!filter?.agent || p.agent === filter.agent))
    .sort((a, b) => b.at.localeCompare(a.at));
}

/**
 * 建一条暂停记录（触顶时调）。同 agent + 同层 + 同月已有未决暂停时直接
 * 返回那条，不重复建（checkCost 每轮都会触发一次，没去重会刷屏）。
 * taskId 给了且任务还在 working/queued 时，任务板任务同步进 paused（不
 * 耗 attempts、不走 fail 路径）；任务板动不了（任务已终态）时只记暂停，
 * 不拦创建。
 * @deprecated 第 91 批登记：async 路径改用 pauseForCapAsync；同步版保留兼容
 * （第 92 批分层回调已切 makeTieredCapCheckAsync，只剩同步 makeTieredCapCheck
 * 兼容面与同步 CLI handler 内部在用）。
 */
export function pauseForCap(
  home: string,
  ev: TieredEvaluation,
  opts: { by?: string; taskId?: string | null | undefined; runId?: string | null | undefined },
): CostPause {
  // 第 45 批：暂停账本整表写套锁——去重判定与落盘同临界区，
  // 并发 resume/discard 不被旧快照把已决暂停复活成 paused。
  return withFileLock(home, "cost-pauses", () => pauseForCapLocked(home, ev, opts), { label: "成本暂停账本" });
}

/** pauseForCap 的 async 等价（第 91 批）：任务板走 Async 面，判定/文案/
 * fail-closed 逐字一致；暂停账本锁获取走 fileLock Async 双生（第 92 批，
 * 与同步版同一把锁、轮询不阻塞事件循环），锁内 await 任务板防 resume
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
  // 每日层按日去重（同 agent 同 scope 同日只留一条）。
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
 * 金额未知暂停（可靠性打磨第 2 项第一批）：配了上限却算不出金额时停下
 * 等人工处理，而不是继续跑。与 pauseForCap 共用同一份暂停账本
 * （cost-pauses.json）与恢复入口（caps resume），scope 固定
 * "unknown-amount"，上限字段恒为 null（不是“上限为 0”，是“没法判定”）。
 * detail 只记短码：`no-pricing:<模型>`（未配单价）或
 * `missing-usage:<n>次调用未报用量`。同 agent + 同 scope + 同月已有
 * 未决暂停时直接返回那条，不重复建。
 * @deprecated 第 91 批登记：async 路径改用 pauseForUnknownAmountAsync；同步版
 * 保留兼容（第 92 批 agent 暂停路径已切 Async 面，只剩公开兼容面）。
 */
export function pauseForUnknownAmount(
  home: string,
  opts: { agent: string; detail: string; spentUsd?: number; spentTokens?: number; taskId?: string | null; runId?: string | null },
): CostPause {
  return withFileLock(home, "cost-pauses", () => pauseForUnknownAmountLocked(home, opts), { label: "成本暂停账本" });
}

/** pauseForUnknownAmount 的 async 等价（第 91 批）：任务板走 Async 面，
 * 判定/文案/fail-closed 逐字一致；锁获取走 fileLock Async 双生（第 92 批，
 * 同 pauseForCapAsync）。 */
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

/** preparePauseForUnknownAmount 的 async 等价（第 93 批）：校验顺序与同步版一致
 * （agent/detail 先验、账本后读——plan 核内校验在读账本之后会改变顺序，
 * 故 async 面先做同样的前置校验再读账本）。 */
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
 * resumed，任务板任务在 paused 时回队列（attempts 不动，不算一次失败）。
 * @deprecated 第 91 批登记：async 路径改用 resumePauseAsync；同步版保留兼容
 * （同步 CLI handler handleCaps 仍在用，待切）。
 */
export function resumePause(home: string, id: string, by: string, opts?: { runId?: string | null }): CostPause {
  return withFileLock(home, "cost-pauses", () => resumePauseLocked(home, id, by, opts), { label: "成本暂停账本" });
}

/** resumePause 的 async 等价（第 91 批）：任务板走 Async 面，判定/文案/
 * fail-closed 逐字一致；锁获取走 fileLock Async 双生（第 92 批，
 * 同 pauseForCapAsync）。 */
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
  // 金额未知暂停（可靠性打磨第 2 项第一批）：不走分层重判——分层上限没超
  // 也不代表金额能算出来。放行条件：严格模式已关，或 no-pricing 的那个
  // 模型现在配好了单价；missing-usage 的用量追不回来，只能先关严格模式
  // 再恢复（恢复后那几笔用量仍按未计价记，不补编）。
  if (pause.scope === "unknown-amount") {
    const config = loadCfg();
    if (!resolveStrictUnknownAmount(config)) {
      // 严格模式已关，放行。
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

/** 放弃恢复：只关暂停记录本身；任务板任务仍在 paused，想跑再用 nyra kanban resume。 */
export function discardPause(home: string, id: string, by: string, opts?: { runId?: string | null }): CostPause {
  return withFileLock(home, "cost-pauses", () => discardPauseLocked(home, id, by, opts), { label: "成本暂停账本" });
}
function discardPauseLocked(home: string, id: string, by: string, opts?: { runId?: string | null }): CostPause {
  const store = loadPauseStore(home);
  const pause = store.pauses.find((p) => p.id === id);
  if (!pause) throw new CostCapsError(`找不到暂停记录 ${id}`);
  if (pause.status !== "paused") throw new CostCapsError(`暂停记录 ${id} 已是 ${pause.status}，不能再放弃`);
  pause.status = "discarded";
  pause.decidedBy = (by ?? "cli").trim() || "cli";
  pause.decidedAt = nowIso();
  pause.note = "人工放弃恢复";
  saveJsonAtomic(home, PAUSES_FILE, store);
  appendCostCapsAudit(home, { action: "cost_cap_discarded", pause_id: pause.id, agent: pause.agent, by: pause.decidedBy });
  mirrorEvent(home, opts?.runId ?? pause.runId, "cost_cap_discarded", { pause_id: pause.id, agent: pause.agent });
  return pause;
}

/**
 * 给 Agent.checkCost 用的回调工厂：每次用量上报后判一次分层上限。
 * 判定通过返回 null；超了先建暂停记录（同 agent 同层同月去重），再返回
 * 超限信息——Agent 收到后抛错中止运行。回调本身绝不抛错（暂停记录写不
 * 上也不拦中止，判定结论照常返回）。
 */
/**
 * 第 45 批：分层每日美元上限 → budget 预留层。spentUsd 是该 agent 当日
 * 已落账花费（不含本次运行进行中花费，调用方按 evaluateTieredCaps 的
 * inProgress 口径自行加上）；没配 dayUsd 返回空数组（token 层不走美元
 * 预留，仍由回调预判）。budget.reserve 在锁内把在途预留一并算进去，
 * 并发调用不会各自拿着旧快照一起穿透日上限。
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
 * caps 损坏先抛）、没配 dayUsd 回空数组、scope/spentUsd 口径与同步版
 * 逐字一致；caps 账本走 loadCapsStoreAsync、当日花费走
 * usageTieredSpendAsync 的 daySpend（与 evaluateTieredCapsAsync 同一份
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
      // 第 42 批：评估本身失败（账本损坏等）fail-closed——返回超限中止，
      // 不能把「判定出错」当「未超限」放行（暂停记录写不上仍可容忍，见下）。
      return { exceeded: true, message: `成本上限判定失败，已按超限中止：${err instanceof Error ? err.message : String(err)}` };
    }
    if (ev.allowed) return null;
    try {
      pauseForCap(home, ev, { taskId: holder?.taskId ?? null, runId: holder?.runId ?? null });
    } catch { /* 暂停记录写不上不拦中止 */ }
    return { exceeded: true, message: tieredExceededMessage(ev) };
  };
  // 第 45 批：把预留层挂在回调上，现有调用方（cli/bot）零改动，
  // agent 的 reserveNextCall 读它把 tiered 层传进 budget.reserve。
  // 第 92 批：生产调用方（cli/bot）已切 makeTieredCapCheckAsync，
  // 同步版保留作公开兼容面，不删。
  check.reserveLimits = () => tieredReserveLimits(home, agent);
  return check;
}

/**
 * makeTieredCapCheck 的 async 等价（第 92 批）：判定走
 * evaluateTieredCapsAsync、触顶暂停走 pauseForCapAsync、预留层走
 * tieredReserveLimitsAsync；评估失败 fail-closed 文案、暂停记录写不上
 * 不拦中止、触顶文案与同步版逐字一致。回调本身绝不抛错（reject 也不
 * 会——评估/暂停的错都在回调内收掉），agent 侧 await 结论再判超限。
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
      // 第 42 批口径同同步版：评估本身失败 fail-closed 返回超限中止。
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

// ---------------------------------------------------------------------------
// 审计导出（给 SIEM）：固定一种格式（JSONL），哈希链可验证
// ---------------------------------------------------------------------------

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
  // GROK-6：信任阶梯审计也是治理审计日志，进同一份 SIEM 导出。
  { file: "trust-ladder-audit.jsonl", label: "trust" },
  // 备用模型切换通知：每次真切换记一行模型切换审计，进同一份 SIEM 导出。
  { file: "model-switch-audit.jsonl", label: "model_switch" },
  // 缺口 27：渠道路由审计（每条入站的路由决定：routed/dropped + 绑定/规则/原因）也是治理审计日志，进同一份 SIEM 导出。
  { file: "bot-audit.jsonl", label: "bot" },
  // Pi Bot 借鉴第 1 条：脚本预授权审计（授权/撤销/使用/拒绝）也是治理审计日志，进同一份 SIEM 导出。
  { file: "script-preauth-audit.jsonl", label: "script_preauth" },
  // Pi Bot 借鉴第 2 条：交接契约验收审计（立约/挂包/验收/打回/停下/定夺/放弃）也是治理审计日志，进同一份 SIEM 导出。
  { file: "handover-contract-audit.jsonl", label: "handover_contract" },
  // O1：策略网关审计（规则增删、命中拒绝/要求人工/演练）进同一份 SIEM 导出。
  { file: "policy-audit.jsonl", label: "policy" },
  // H1：网关逐回合客户端审计（哪条会话、哪个客户端、哪一回合）进同一份 SIEM 导出。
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
  // O2：按主体/事件类型/范围/触发方过滤导出（各审计源的字段名不统一：
  // actor 认 actor|actor_id|by，type 认 kind|action|type，initiator 认
  // initiator|initiator_kind，任一字段命中即算；某行完全没有该概念的字段时
  // 不命中，不过滤的完整导出里仍有它）。
  actor?: string | null | undefined;
  type?: string | null | undefined;
  scope?: string | null | undefined;
  initiator?: string | null | undefined;
}

/**
 * 导出治理审计日志。格式：JSONL，第一行是 export_header（来源文件哈希 +
 * 策略/授权文件哈希，导出时点快照），之后每行一条审计记录，带 seq /
 * prev_hash / hash 哈希链。日期过滤按记录的 at 字段（没有 at 的行不过滤、
 * 照常导出）。导出本身写一条审计（在导出文件写完之后，所以导出文件里
 * 不含它自己那条——这是故意的，写进文档）。
 */
/**
 * 导出脱敏：审计行原文可能含绝对路径与密钥字段，导出前统一处理——
 * home 目录换成 [home]，其他用户路径前缀（/home/、/tmp/、/Users/、
 * /var/、/root/、/opt/ 下的绝对路径）换成 [path]，密钥样字段的值换成
 * <redacted>。只处理数据行，头部没有自由文本不处理。哈希链在脱敏后
 * 的行上算，verify 按导出文本重算，两边一致。
 */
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

/**
 * O2 导出过滤：各审计源的字段名不统一，同一概念有多个名字（actor 有
 * actor/actor_id/by，type 有 kind/action/type，initiator 有
 * initiator/initiator_kind）——任一字段等于过滤值即命中。注意 kind 与
 * action 不是同一概念（部署行 kind 是 "deployment"、action 才是
 * "deploy"），所以不能只认第一个出现的字段。某行完全没有该概念的字段时
 * 不命中（筛不出来不等于丢了：不过滤的完整导出里仍有它）。
 */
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

export function exportAudit(home: string, opts: ExportAuditOptions = {}): ExportAuditResult {
  const resolvedHome = resolveHome(home);
  const from = opts.from ? new Date(`${opts.from}T00:00:00.000Z`).getTime() : null;
  const to = opts.to ? new Date(`${opts.to}T23:59:59.999Z`).getTime() : null;
  if (opts.from && Number.isNaN(from)) throw new CostCapsError(`--from 日期无效：${opts.from}（应为 YYYY-MM-DD）`);
  if (opts.to && Number.isNaN(to)) throw new CostCapsError(`--to 日期无效：${opts.to}（应为 YYYY-MM-DD）`);
  const wanted = opts.sources && opts.sources.length > 0
    ? AUDIT_SOURCES.filter((s) => opts.sources!.includes(s.label))
    : AUDIT_SOURCES;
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
  const sourceInfos: { file: string; label: string; sha256: string | null; lines: number; skippedBad: number }[] = [];
  const records: Record<string, unknown>[] = [];
  for (const src of wanted) {
    const path = join(resolvedHome, src.file);
    let lines = 0;
    let skippedBad = 0;
    if (!existsSync(path) || !lstatSync(path).isSymbolicLink()) {
      // 第 54 批：分段轮转的归档段一并导出；清单记了却缺失的段
      // 计入 skippedBad，导出头部可见不完整，不静默当没发生。
      const { lines: ledgerLines, missingSegments } = readLedgerAllLines(path);
      skippedBad += missingSegments.length;
      for (const line of ledgerLines) {
        try {
          const rec = JSON.parse(line) as Record<string, unknown>;
          if (!rec || typeof rec !== "object") { skippedBad += 1; continue; }
          if (!inRange(rec)) continue;
          if (!matchesExportFilter(rec, opts)) continue;
          lines += 1;
          records.push({ ...rec, _source: src.label });
        } catch {
          skippedBad += 1;
        }
      }
    }
    sourceInfos.push({ file: src.file, label: src.label, sha256: fileSha256(path), lines, skippedBad });
  }
  // 策略与授权文件只记哈希（导出时点的快照，证明导出时策略是哪个版本）。
  const policyHash = fileSha256(join(resolvedHome, "governance-policy.json"));
  const mandateHash = fileSha256(join(resolvedHome, "governance-mandates.json"));
  const headerWithoutHash: Record<string, unknown> = {
    type: "export_header",
    version: 1,
    format: "nyra-audit-export/1",
    exported_at: nowIso(),
    sources: sourceInfos,
    policy: { file: "governance-policy.json", sha256: policyHash },
    mandates: { file: "governance-mandates.json", sha256: mandateHash },
  };
  const headerHash = chainHash("0".repeat(64), headerWithoutHash);
  const outLines: string[] = [JSON.stringify({ ...headerWithoutHash, prev_hash: "0".repeat(64), hash: headerHash })];
  let prevHash = headerHash;
  let seq = 0;
  for (const rec of records) {
    seq += 1;
    const { _source, ...fields } = rec;
    // 导出边界脱敏：绝对路径与密钥字段不进导出文件（见 scrubExportValue）。
    const scrubbed = scrubExportValue(fields, resolvedHome) as Record<string, unknown>;
    const row: Record<string, unknown> = { seq, source: _source, ...scrubbed };
    delete row["hash"];
    delete row["prev_hash"];
    const hash = chainHash(prevHash, row);
    outLines.push(JSON.stringify({ ...row, prev_hash: prevHash, hash }));
    prevHash = hash;
  }
  const text = outLines.join("\n") + "\n";
  const outHash = hashText(text);
  let outPath: string | null = null;
  if (opts.out) {
    outPath = resolve(opts.out);
    if (existsSync(outPath) && !opts.force) throw new CostCapsError(`导出目标已存在：${outPath}（加 --force 覆盖，或换个路径）`);
    if (existsSync(outPath) && lstatSync(outPath).isSymbolicLink()) throw new CostCapsError(`导出目标不能是符号链接：${outPath}`);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, text, { mode: 0o600 });
  }
  appendCostCapsAudit(home, {
    action: "audit_exported", lines: seq, out_hash: outHash.slice(0, 12),
    sources: wanted.map((s) => s.label).join(","),
  });
  // 注意：导出没有运行上下文，所以不镜像运行事件——governance-audit.jsonl
  // 里那条 audit_exported 就是审计记录本身。
  return { lines: seq, outPath, outHash, headerHash, text };
}

export interface VerifyAuditResult {
  ok: boolean;
  lines: number;
  firstError: string | null;
  sourceWarnings: string[];
}

/**
 * 验一条导出的审计文件：头部哈希、每行的 seq 连续、prev_hash 衔接、
 * hash 重算。四项全过才算 ok；第一处断裂就停并报 seq。来源文件漂移
 * （导出后又追加了行）只记 warning，不判失败——追加是正常的，链断了
 * 才是篡改。
 */
export function verifyAuditFile(home: string, path: string): VerifyAuditResult {
  const warnings: string[] = [];
  let lines: string[];
  try {
    lines = readFileSync(path, "utf-8").split("\n").filter((l) => l.trim());
  } catch {
    return { ok: false, lines: 0, firstError: `读不到导出文件：${path}`, sourceWarnings: warnings };
  }
  if (lines.length === 0) return { ok: false, lines: 0, firstError: "导出文件是空的", sourceWarnings: warnings };
  let header: Record<string, unknown>;
  try {
    header = JSON.parse(lines[0]!) as Record<string, unknown>;
  } catch {
    return { ok: false, lines: 0, firstError: "第 1 行（头部）不是合法 JSON", sourceWarnings: warnings };
  }
  if (header["type"] !== "export_header" || header["format"] !== "nyra-audit-export/1") {
    return { ok: false, lines: 0, firstError: "第 1 行不是 nyra-audit-export/1 的头部", sourceWarnings: warnings };
  }
  const { hash: headerHash, prev_hash: headerPrev, ...headerRest } = header;
  if (headerPrev !== "0".repeat(64)) return { ok: false, lines: 0, firstError: "头部 prev_hash 不是 64 个 0", sourceWarnings: warnings };
  if (typeof headerHash !== "string" || chainHash("0".repeat(64), headerRest) !== headerHash) {
    return { ok: false, lines: 0, firstError: "头部哈希对不上（头部被改过）", sourceWarnings: warnings };
  }
  let prevHash = headerHash as string;
  for (let i = 1; i < lines.length; i++) {
    const lineNo = i + 1;
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(lines[i]!) as Record<string, unknown>;
    } catch {
      return { ok: false, lines: i - 1, firstError: `第 ${lineNo} 行不是合法 JSON`, sourceWarnings: warnings };
    }
    if (row["seq"] !== i) return { ok: false, lines: i - 1, firstError: `第 ${lineNo} 行 seq 应为 ${i}，实际是 ${JSON.stringify(row["seq"])}`, sourceWarnings: warnings };
    if (row["prev_hash"] !== prevHash) return { ok: false, lines: i - 1, firstError: `第 ${lineNo} 行 prev_hash 与上一行 hash 衔接不上`, sourceWarnings: warnings };
    const { hash, prev_hash, ...rest } = row;
    if (typeof hash !== "string" || chainHash(prevHash, rest) !== hash) {
      return { ok: false, lines: i - 1, firstError: `第 ${lineNo} 行 hash 对不上（该行被改过）`, sourceWarnings: warnings };
    }
    prevHash = hash as string;
  }
  // 来源漂移只警告：导出后审计又追加是正常的；行数少了才是问题。
  const sources = Array.isArray(header["sources"]) ? header["sources"] as { file: string; lines: number; skippedBad?: number }[] : [];
  for (const s of sources) {
    if (!s || typeof s.file !== "string") continue;
    // 第 44 批：导出时跳过的坏行要显式警告——链本身完整不等于账本
    // 完整，坏行没进导出，不能无条件宣称完整。与来源漂移同口径
    // （warning，不判 ok=false：哈希链没断）。
    if (typeof s.skippedBad === "number" && s.skippedBad > 0) {
      warnings.push(`${s.file} 导出时有 ${s.skippedBad} 行损坏被跳过，导出不完整（坏行未进链）`);
    }
    const p = join(resolveHome(home), s.file);
    if (!existsSync(p)) { warnings.push(`${s.file} 现在找不到了（导出后被删？）`); continue; }
    const now = readFileSync(p, "utf-8").split("\n").filter((l) => l.trim()).length;
    if (now < s.lines) warnings.push(`${s.file} 现在只有 ${now} 行，导出时有 ${s.lines} 行（被截断过？）`);
  }
  return { ok: true, lines: lines.length - 1, firstError: null, sourceWarnings: warnings };
}

// ---------------------------------------------------------------------------
// CLI：nyra governance caps <...> / nyra governance audit <...>
// ---------------------------------------------------------------------------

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
    const rows = listPauses(home, { status: status ?? undefined, agent });
    if (json) {
      printJson(rows);
    } else if (rows.length === 0) {
      console.log("没有暂停记录");
    } else {
      for (const p of rows) {
        console.log(`${p.id} ${p.status} agent ${p.agent} ${p.scope}（上限 ${money(p.capUsd)} / ${tokens(p.capTokens)}，当时已花 $${p.spentUsd.toFixed(4)} / ${p.spentTokens.toLocaleString("en-US")} token，${p.at}）${p.taskId ? ` 任务 ${p.taskId}` : ""}${p.runId ? ` 运行 ${p.runId}` : ""}`);
      }
    }
    return 0;
  }
  throw new CostCapsError("用法：nyra governance caps <set|list|show|check|assign-team|pause|resume|discard|pauses> ...");
}

export function handleAudit(args: string[], home: string): number {
  const [sub, ...rest] = args;
  const json = hasFlag(args, "--json");
  if (!sub) {
    console.log("用法：nyra governance audit <export|verify> [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--source <来源>] [--actor <主体>] [--type <事件类型>] [--scope <deployment|org>] [--initiator <触发方>]（详见 docs/governance.md）");
    return 0;
  }
  if (sub === "export") {
    const result = exportAudit(home, {
      from: getFlag(rest, "--from") ?? undefined,
      to: getFlag(rest, "--to") ?? undefined,
      sources: getAllFlags(rest, "--source").length > 0 ? getAllFlags(rest, "--source") : undefined,
      out: getFlag(rest, "--out") ?? undefined,
      force: hasFlag(rest, "--force"),
      actor: getFlag(rest, "--actor") ?? undefined,
      type: getFlag(rest, "--type") ?? undefined,
      scope: getFlag(rest, "--scope") ?? undefined,
      initiator: getFlag(rest, "--initiator") ?? undefined,
    });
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
  if (sub === "verify") {
    const file = rest[0];
    if (!file) throw new CostCapsError("用法：nyra governance audit verify <导出文件>");
    const result = verifyAuditFile(home, resolve(file));
    if (json) {
      printJson(result);
    } else if (result.ok) {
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
  throw new CostCapsError("用法：nyra governance audit <export|verify> ...");
}
