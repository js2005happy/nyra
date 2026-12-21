// src/governance.ts — 缺口 43 企业治理控制面：版本化 Poli
// Mandate（绑定发布时 Policy 版本/哈希，恢复前重验证、冲突拒绝）；
// observe/auto 两档 + 干跑（auto 先套分层每日上限，月度限额已移除
// 提议人批口径与审计链。账本原子写 0600、损坏先备份再抛错；规则写坏
// 拒绝发布；授权冲突/撤销/不存在一律 fail-closed；事件只记指纹与 id。
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, statSync, writeSync } from "node:fs";
import { renameRetrySync, renameRetryAsync } from "./leafLock.ts";
import { copyCorruptIfUnchangedAsync, copyCorruptIfUnchangedSync, fileFingerprintAsync, fileFingerprintSync } from "./corruptBackup.ts";
import {
  access as accessAsync, lstat as lstatAsync,
  mkdir as mkdirAsync, open as openAsync,
  readFile as readFileAsync, readdir as readdirAsync, rm as rmAsync, stat as statAsync,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { resolveHome } from "./config.ts";
import { RunStore } from "./runs.ts";
import { SOUL_AGENT_ID_RE } from "./soul.ts";
import { parseRules, evaluate, type RuleSet } from "./permissionRules.ts";
import { UsageLedger, monthKeyString } from "./usageLedger.ts";
import { McpCostTracker } from "./mcpCost.ts";
import { businessActionForTool, resolveRedlineTier } from "./businessRedlines.ts";
import { listKanbanTasks, listKanbanTasksAsync, type KanbanTask } from "./kanban.ts";
import { appendInbox, appendInboxAsync } from "./tasks.ts";
import { evaluateTieredCaps, evaluateTieredCapsAsync, handleCaps, handleCapsAsync, handleAudit, handleAuditAsync } from "./costCaps.ts";
import { acquireFileLockAsync, withFileLock } from "./fileLock.ts";
import {
  BudgetError, BudgetLedger, BUDGET_LEDGER_FILE, budgetLedgerPath,
  reservationExpired, type BudgetLedgerStore,
} from "./budget.ts";
//G-P2-2：准入账本（admission.ts 是叶模块，只引 node 内置，无循
import { recordAdmission, recordAdmissionAsync } from "./admission.ts";
import { atomicWriteFileAsync, atomicWriteFileSync, scheduleCoalescedFsyncAsync } from "./fsyncCoalesce.ts";
import { warnAuditWriteFailure } from "./auditWarn.ts";
import { limitFromEnv, rotateLedgerIfNeeded, rotateLedgerIfNeededAsync, readLedgerAllLines } from "./resourceLimits.ts";

export class GovernanceError extends Error {}

const POLICY_FILE = "governance-policy.json";
const MANDATE_FILE = "governance-mandates.json";
const MODE_FILE = "governance-modes.json";
const DRY_RUN_FILE = "dry-runs.jsonl";
const AUDIT_FILE = "governance-audit.jsonl";

const MAX_REASON_CHARS = 300;
const MAX_SCOPE_CHARS = 120;
const MAX_HISTORY = 50;

export type MandateStrength = "observe" | "auto";
export type MandateStatus = "active" | "superseded" | "revoked";
export type MandateChannel = "cli" | "telegram" | "discord" | "api" | "gateway";
export type AgentMode = "observe" | "auto";
export type DryRunStatus = "recorded" | "promoted" | "discarded";

export interface PolicyRules {
  allow: string[];
  ask: string[];
  deny: string[];
}

export interface PolicyVersion {
  version: number;
  hash: string;
  createdAt: string;
  createdBy: string;
  reason: string;
  scope: string;
  rules: PolicyRules;
}

export interface PolicyStore {
  version: 1;
  current: PolicyVersion | null;
  history: PolicyVersion[];
}

export interface Mandate {
  id: string;
  scope: string;
  strength: MandateStrength;
  rules: PolicyRules;
  issuer: string;
  channel: MandateChannel;
  policyVersion: number;
  policyHash: string;
  status: MandateStatus;
  supersededBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MandateStore {
  version: 1;
  mandates: Mandate[];
}

export interface ModeStore {
  version: 1;
  modes: Record<string, { mode: AgentMode; updatedAt: string; updatedBy: string }>;
}

export interface DryRun {
  id: string;
  at: string;
  agent: string;
  kind: string;
  action: string;
  target: string;
  reason: string;
  estimatedCostUsd: number | null;
  status: DryRunStatus;
  decidedBy: string | null;
  decidedAt: string | null;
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

function newMandateId(): string {
  return `md_${randomBytes(6).toString("hex")}`;
}

function newDryRunId(): string {
  return `dr_${randomBytes(6).toString("hex")}`;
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
    throw new GovernanceError(`${file} 不能是符号链接`);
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
  if (lstatSync(path).isSymbolicLink()) throw new GovernanceError(`${file} 不能是符号链接`);
  let raw: unknown;
  const fp = fileFingerprintSync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    backupCorrupt(path, fp);
    throw new GovernanceError(`${file} 损坏，已备份，请检查后恢复`);
  }
  if (!validate(raw)) {
    backupCorrupt(path, fp);
    throw new GovernanceError(`${file} 格式无效，已备份`);
  }
  return raw;
}

function isPolicyStore(raw: unknown): raw is PolicyStore {
  return !!raw && typeof raw === "object" && (raw as PolicyStore).version === 1 &&
    ("current" in (raw as PolicyStore)) && Array.isArray((raw as PolicyStore).history);
}

function isMandateStore(raw: unknown): raw is MandateStore {
  return !!raw && typeof raw === "object" && (raw as MandateStore).version === 1 &&
    Array.isArray((raw as MandateStore).mandates);
}

function isModeStore(raw: unknown): raw is ModeStore {
  return !!raw && typeof raw === "object" && (raw as ModeStore).version === 1 &&
    typeof (raw as ModeStore).modes === "object" && (raw as ModeStore).modes !== null;
}

export function loadPolicyStore(home: string): PolicyStore {
  return loadJson(home, POLICY_FILE, { version: 1, current: null, history: [] } as PolicyStore, isPolicyStore);
}

export function loadMandateStore(home: string): MandateStore {
  return loadJson(home, MANDATE_FILE, { version: 1, mandates: [] } as MandateStore, isMandateStore);
}

export function loadModeStore(home: string): ModeStore {
  return loadJson(home, MODE_FILE, { version: 1, modes: {} } as ModeStore, isModeStore);
}

//---- 第 119 批：governance 其余组 async 双生基础 ----

async function backupCorruptAsync(path: string, fp: string): Promise<void> {
  try {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    await copyCorruptIfUnchangedAsync(path, `${path}.corrupt-${stamp}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp);
  } catch { /* ignore */ }
}

/** saveJsonAtomic 的 async 等价（119）。 */
async function saveJsonAtomicAsync(home: string, file: string, data: unknown): Promise<void> {
  const path = join(resolveHome(home), file);
  await mkdirAsync(dirname(path), { recursive: true });
  try {
    if ((await lstatAsync(path)).isSymbolicLink()) {
      throw new GovernanceError(`${file} 不能是符号链接`);
    }
  } catch (err) {
    if (err instanceof GovernanceError) throw err;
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

/** loadJson 的 async 等价（119）。 */
async function loadJsonAsync<T>(home: string, file: string, empty: T, validate: (raw: unknown) => raw is T): Promise<T> {
  const path = join(resolveHome(home), file);
  let st;
  try {
    st = await lstatAsync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return empty;
    throw err;
  }
  if (st.isSymbolicLink()) throw new GovernanceError(`${file} 不能是符号链接`);
  let raw: unknown;
  const fp = await fileFingerprintAsync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(await readFileAsync(path, "utf-8"));
  } catch {
    await backupCorruptAsync(path, fp);
    throw new GovernanceError(`${file} 损坏，已备份，请检查后恢复`);
  }
  if (!validate(raw)) {
    await backupCorruptAsync(path, fp);
    throw new GovernanceError(`${file} 格式无效，已备份`);
  }
  return raw;
}

/** loadPolicyStore async 双生（119）。 */
export async function loadPolicyStoreAsync(home: string): Promise<PolicyStore> {
  return loadJsonAsync(home, POLICY_FILE, { version: 1, current: null, history: [] } as PolicyStore, isPolicyStore);
}

/** loadMandateStore async 双生（119）。 */
export async function loadMandateStoreAsync(home: string): Promise<MandateStore> {
  return loadJsonAsync(home, MANDATE_FILE, { version: 1, mandates: [] } as MandateStore, isMandateStore);
}

/** loadModeStore async 双生（119）。 */
export async function loadModeStoreAsync(home: string): Promise<ModeStore> {
  return loadJsonAsync(home, MODE_FILE, { version: 1, modes: {} } as ModeStore, isModeStore);
}

export function policyPath(home: string): string {
  return join(resolveHome(home), POLICY_FILE);
}

export function mandatePath(home: string): string {
  return join(resolveHome(home), MANDATE_FILE);
}

/** 审计链：append-only jsonl，0600。写失败不抛错（审计丢了不该拦住正事），但返回 false。
 * @deprecated 第 96 批登记：async 路径改用 appendGovernanceAuditAsync；
 * 同步版保留兼容。 */
export function appendGovernanceAudit(home: string, entry: Record<string, unknown>): boolean {
  try {
    const path = join(resolveHome(home), AUDIT_FILE);
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(path) && lstatSync(path).isSymbolicLink()) { warnAuditWriteFailure("governance-audit.jsonl"); return false; }
    rotateLedgerIfNeeded(path); // 第 56 批：open 前分段轮转，保留原追加口径
    const fd = openSync(path, "a", 0o600);
    try {
      writeSync(fd, JSON.stringify({ at: nowIso(), ...entry }) + "\n", null, "utf-8");
    } finally {
      closeSync(fd);
    }
    void scheduleCoalescedFsyncAsync(path);
    return true;
  } catch (err) {
    warnAuditWriteFailure("governance-audit.jsonl", err);
    return false;
  }
}

/** appendGovernanceAudit 的 async 等价（第 95 批、第 96 批自
 * optimizer.ts 迁回本模块）：append-only jsonl 0600、符号链接拒绝、 */
export async function appendGovernanceAuditAsync(
  home: string, entry: Record<string, unknown>,
): Promise<boolean> {
  try {
    const path = join(resolveHome(home), AUDIT_FILE);
    await mkdirAsync(dirname(path), { recursive: true });
    try {
      if ((await lstatAsync(path)).isSymbolicLink()) {
        warnAuditWriteFailure("governance-audit.jsonl");
        return false;
      }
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

/** O2：部署级审计的动作（部署/升级/回滚）。 */

/**
 */
export function appendDeploymentAudit(
  home: string,
  entry: { action: string; note: string; actor?: string },
): boolean {
  const prepared = prepareDeploymentAudit(entry);
  if (!prepared) return false;
  return appendGovernanceAudit(home, prepared);
}

/** appendDeploymentAudit async 双生（119）：审计走 Async 面，
 * 空 note 回 false 口径不变。 */
export async function appendDeploymentAuditAsync(
  home: string,
  entry: { action: string; note: string; actor?: string },
): Promise<boolean> {
  const prepared = prepareDeploymentAudit(entry);
  if (!prepared) return false;
  return appendGovernanceAuditAsync(home, prepared);
}

/** 部署审计条目核（119 抽出，sync/async 共用）。 */
function prepareDeploymentAudit(
  entry: { action: string; note: string; actor?: string },
): Record<string, unknown> | null {
  const note = entry.note.trim().slice(0, MAX_REASON_CHARS);
  if (!note) return null;
  return {
    kind: "deployment",
    scope: "deployment",
    action: entry.action,
    note,
    actor: entry.actor ?? "owner",
  };
}

export interface DeploymentAuditEntry {
  at: string;
  action: string;
  note: string;
  actor: string;
}

/** O2：读回部署级审计（治理审计账本里 scope 为 deployment 的行）。 */
export function listDeploymentAudit(home: string): DeploymentAuditEntry[] {
  const path = join(resolveHome(home), AUDIT_FILE);
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) return [];
  if (existsSync(path) && !lstatSync(path).isFile()) throw new GovernanceError("治理审计账本不是普通文件");
  //第 56 批：分段后读全部段（当前段不存在时归档段仍要读）。
  return parseDeploymentAuditLines(readLedgerAllLines(path).lines);
}

/** listDeploymentAudit async 双生（119）：软链回空、非普通文件
 * 抛错、分段读全部段，口径与同步版逐字一致。 */
export async function listDeploymentAuditAsync(home: string): Promise<DeploymentAuditEntry[]> {
  const path = join(resolveHome(home), AUDIT_FILE);
  try {
    const st = await lstatAsync(path);
    if (st.isSymbolicLink()) return [];
    if (!st.isFile()) throw new GovernanceError("治理审计账本不是普通文件");
  } catch (err) {
    if (err instanceof GovernanceError) throw err;
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
  }
  return parseDeploymentAuditLines((await readLedgerAllLinesAsync(path)).lines);
}

/** 部署审计行解析核（119 抽出，sync/async 共用）：坏行跳过。 */
function parseDeploymentAuditLines(lines: string[]): DeploymentAuditEntry[] {
  const out: DeploymentAuditEntry[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line) as Record<string, unknown>;
      if (!rec || typeof rec !== "object" || rec["scope"] !== "deployment") continue;
      out.push({
        at: typeof rec["at"] === "string" ? rec["at"] : "",
        action: typeof rec["action"] === "string" ? rec["action"] : "",
        note: typeof rec["note"] === "string" ? rec["note"] : "",
        actor: typeof rec["actor"] === "string" ? rec["actor"] : "",
      });
    } catch {
      continue;
    }
  }
  return out;
}

/** 有运行上下文时，把治理事件镜像进运行事件（tasks 目录优先，runs 次之）。 */
function mirrorEvent(home: string, runId: string | null, type: string, fields: Record<string, unknown>): void {
  if (!runId) return;
  for (const dir of ["tasks", "runs"]) {
    const store = new RunStore(join(home, dir));
    try {
      store.load(runId);
    } catch { /* 不在这个目录，换下一个 */ continue; }
    try {
      store.appendEvent(runId, type, fields);
    } catch (err) {
      warnAuditWriteFailure(`运行事件镜像（${dir}/${runId}）`, err);
    }
    return;
  }
}

/** mirrorEvent 的 async 等价（119）：RunStore Async 面，目录顺序与
 * 镜像写失败明示口径同同步版。 */
async function mirrorEventAsync(home: string, runId: string | null, type: string, fields: Record<string, unknown>): Promise<void> {
  if (!runId) return;
  for (const dir of ["tasks", "runs"]) {
    const store = new RunStore(join(home, dir));
    try {
      await store.loadAsync(runId);
    } catch { /* 不在这个目录，换下一个 */ continue; }
    try {
      await store.appendEventAsync(runId, type, fields);
    } catch (err) {
      warnAuditWriteFailure(`运行事件镜像（${dir}/${runId}）`, err);
    }
    return;
  }
}

function validateRules(rules: PolicyRules): RuleSet {
  const parsed = parseRules(rules);
  if (parsed.warnings.length > 0) {
    throw new GovernanceError(`规则写坏了，拒绝发布：${parsed.warnings.join("；")}`);
  }
  return parsed;
}

function rulesToText(rules: PolicyRules): PolicyRules {
  return {
    allow: [...rules.allow],
    ask: [...rules.ask],
    deny: [...rules.deny],
  };
}

/** Policy 版本哈希：版本号 + 范围 + 三档规则（排序后）算 SHA-256。 */
export function policyHash(version: number, scope: string, rules: PolicyRules): string {
  const canonical = JSON.stringify({
    version,
    scope,
    rules: {
      allow: [...rules.allow].sort(),
      ask: [...rules.ask].sort(),
      deny: [...rules.deny].sort(),
    },
  });
  return hashText(canonical);
}

/** 初始默认策略构造核（119 抽出，sync/async 共用）。 */
function buildDefaultPolicy(): PolicyVersion {
  const rules: PolicyRules = { allow: [], ask: [], deny: [] };
  const version = 1;
  return {
    version,
    hash: policyHash(version, "global", rules),
    createdAt: nowIso(),
    createdBy: "system",
    reason: "初始默认策略（空规则：只走红线表与默认审批流程）",
    scope: "global",
    rules,
  };
}

function ensureDefaultPolicy(home: string): PolicyVersion {
  const store = loadPolicyStore(home);
  if (store.current) return store.current;
  const policy = buildDefaultPolicy();
  store.current = policy;
  saveJsonAtomic(home, POLICY_FILE, store);
  appendGovernanceAudit(home, { action: "policy_created", policy_version: policy.version, hash: policy.hash.slice(0, 12) });
  return policy;
}

/** ensureDefaultPolicy 的 async 等价（119，须在治理锁内调）。 */
async function ensureDefaultPolicyAsync(home: string): Promise<PolicyVersion> {
  const store = await loadPolicyStoreAsync(home);
  if (store.current) return store.current;
  const policy = buildDefaultPolicy();
  store.current = policy;
  await saveJsonAtomicAsync(home, POLICY_FILE, store);
  await appendGovernanceAuditAsync(home, { action: "policy_created", policy_version: policy.version, hash: policy.hash.slice(0, 12) });
  return policy;
}


export interface PublishPolicyResult {
  policy: PolicyVersion;
  affectedMandates: string[];
  affectedTasks: string[];
  notifyError: string | null;
}

/** @deprecated 第 91 批登记：async 路径改用 publishPolicyAsync；同步版保留
 * 兼容（同步 CLI handler handleGovernance 仍在用，待切）。 */
export function publishPolicy(
  home: string,
  opts: { rules?: PolicyRules | null; scope?: string | undefined; reason: string; createdBy?: string | undefined; runId?: string | null },
): PublishPolicyResult {
  return withFileLock(home, "governance", () => {
    const prepared = preparePublishPolicyLocked(home, opts);
    let affectedTasks: string[] = [];
    let notifyError: string | null = null;
    try {
      affectedTasks = affectedTaskIds(listKanbanTasks(home), prepared.coveredAgents, prepared.coversAll);
      notifyPolicyPublished(home, prepared.policy, prepared.affectedMandates, affectedTasks);
    } catch (e) {
      notifyError = e instanceof Error ? e.message : String(e);
    }
    return { policy: prepared.policy, affectedMandates: prepared.affectedMandates, affectedTasks, notifyError };
  }, { label: "治理账本" });
}

/** publishPolicy 的 async 等价（第 91 批）：任务板通知读走 Async 面，判定/
 * 文案/fail-closed 逐字一致。第 119 批：发布落账改治理锁 async 版 +
 * 锁内全 async IO（preparePublishPolicyLockedAsync）；通知读在锁外 */
export async function publishPolicyAsync(
  home: string,
  opts: { rules?: PolicyRules | null; scope?: string | undefined; reason: string; createdBy?: string | undefined; runId?: string | null },
): Promise<PublishPolicyResult> {
  const release = await acquireFileLockAsync(home, "governance", { label: "治理账本" });
  let prepared: Awaited<ReturnType<typeof preparePublishPolicyLockedAsync>>;
  try {
    prepared = await preparePublishPolicyLockedAsync(home, opts);
  } finally {
    await release();
  }
  let affectedTasks: string[] = [];
  let notifyError: string | null = null;
  try {
    affectedTasks = affectedTaskIds(await listKanbanTasksAsync(home), prepared.coveredAgents, prepared.coversAll);
    await notifyPolicyPublishedAsync(home, prepared.policy, prepared.affectedMandates, affectedTasks);
  } catch (e) {
    notifyError = e instanceof Error ? e.message : String(e);
  }
  return { policy: prepared.policy, affectedMandates: prepared.affectedMandates, affectedTasks, notifyError };
}

/** 受影响工单筛选核（同步/async 双生共用）。 */
function affectedTaskIds(tasks: KanbanTask[], coveredAgents: Set<string>, coversAll: boolean): string[] {
  return tasks
    .filter((t) => ["queued", "working", "review"].includes(t.status))
    .filter((t) => coversAll || (t.agent !== null && coveredAgents.has(t.agent)))
    .map((t) => t.id);
}

/** 策略发布通知文案核（第 100 批抽出，sync/async 共用）。 */
function policyPublishedSummary(policy: PolicyVersion, affectedMandates: string[], affectedTasks: string[]): string {
  return `策略已发布 v${policy.version}（${policy.hash.slice(0, 12)}）：${affectedMandates.length} 个授权待重验证（${affectedMandates.join("、")}），${affectedTasks.length} 个工单受影响。`;
}

/** 策略发布收件箱通知。
 * 第 100 批登记：同步版只剩同步 publishPolicy 在用。 */
function notifyPolicyPublished(home: string, policy: PolicyVersion, affectedMandates: string[], affectedTasks: string[]): void {
  if (affectedMandates.length > 0) {
    appendInbox("governance", "policy_changed", policyPublishedSummary(policy, affectedMandates, affectedTasks), home);
  }
}

/** notifyPolicyPublished 的 async 等价（第 100 批）：收件箱走 appendInboxAsync。 */
async function notifyPolicyPublishedAsync(home: string, policy: PolicyVersion, affectedMandates: string[], affectedTasks: string[]): Promise<void> {
  if (affectedMandates.length > 0) {
    await appendInboxAsync("governance", "policy_changed", policyPublishedSummary(policy, affectedMandates, affectedTasks), home);
  }
}

type PublishPolicyOpts = { rules?: PolicyRules | null; scope?: string | undefined; reason: string; createdBy?: string | undefined; runId?: string | null };
type PreparedPublish = { policy: PolicyVersion; affectedMandates: string[]; coveredAgents: Set<string>; coversAll: boolean };

/** 发布前置校验核（119 抽出，sync/async 共用，顺序与文案不变）。 */
function validatePublishPolicy(opts: PublishPolicyOpts): { reason: string; scope: string } {
  const reason = (opts.reason ?? "").trim();
  if (!reason) throw new GovernanceError("发布策略须写原因（--reason）");
  if (reason.length > MAX_REASON_CHARS) throw new GovernanceError(`原因过长（超过 ${MAX_REASON_CHARS} 字符）`);
  const scope = (opts.scope ?? "global").trim() || "global";
  if (scope.length > MAX_SCOPE_CHARS) throw new GovernanceError(`范围过长（超过 ${MAX_SCOPE_CHARS} 字符）`);
  return { reason, scope };
}

/** 发布判定核（119 抽出，不做 IO）：规则校验 + 新版本构造 + 历史
 * 截断，改 store 内存态；落盘/审计由调用方按原顺序接。 */
function planPublishPolicy(
  store: PolicyStore, opts: PublishPolicyOpts, v: { reason: string; scope: string },
): { policy: PolicyVersion; oldVersion: number } {
  const rules = opts.rules ? rulesToText(opts.rules) : (store.current ? rulesToText(store.current.rules) : { allow: [], ask: [], deny: [] });
  validateRules(rules);
  const version = (store.current?.version ?? 0) + 1;
  const policy: PolicyVersion = {
    version,
    hash: policyHash(version, v.scope, rules),
    createdAt: nowIso(),
    createdBy: (opts.createdBy ?? "cli").trim() || "cli",
    reason: v.reason,
    scope: v.scope,
    rules,
  };
  const oldVersion = store.current?.version ?? 0;
  if (store.current) {
    store.history.unshift(store.current);
    if (store.history.length > MAX_HISTORY) store.history.length = MAX_HISTORY;
  }
  store.current = policy;
  return { policy, oldVersion };
}

/** 受影响授权集核（119 抽出）：仍在 active、绑定旧版本 Policy 的授权。 */
function affectedFromMandates(
  mandateStore: MandateStore, version: number,
): { affectedMandates: string[]; coveredAgents: Set<string>; coversAll: boolean } {
  const affected = mandateStore.mandates.filter((m) => m.status === "active" && m.policyVersion < version);
  const affectedMandates = affected.map((m) => m.id);
  const coveredAgents = new Set<string>();
  let coversAll = false;
  for (const m of affected) {
    if (m.scope === "global") { coversAll = true; break; }
    const agentMatch = /^agent:([a-z][a-z0-9_-]{0,31})$/.exec(m.scope);
    if (agentMatch) coveredAgents.add(agentMatch[1]!);
  }
  return { affectedMandates, coveredAgents, coversAll };
}

/** 发布落账（须在治理锁内调）：写策略+审计+准入账本，算出受影响
 * 授权集；任务板通知由调用方接。 */
function preparePublishPolicyLocked(home: string, opts: PublishPolicyOpts): PreparedPublish {
  const v = validatePublishPolicy(opts);
  const store = loadPolicyStore(home);
  const { policy, oldVersion } = planPublishPolicy(store, opts, v);
  saveJsonAtomic(home, POLICY_FILE, store);
  appendGovernanceAudit(home, {
    action: "policy_published", policy_version: policy.version, hash: policy.hash.slice(0, 12),
    old_policy_version: oldVersion, reason_hash: shortHash(v.reason), scope: v.scope,
  });
  mirrorEvent(home, opts.runId ?? null, "policy_changed", {
    policy_version: policy.version, hash: policy.hash.slice(0, 12), reason_hash: shortHash(v.reason),
  });
  //G-P2-2：策略变更记进统一准入账本（只记版本、哈希与范围，不记原因原文）。
  recordAdmission(home, {
    kind: "policy_changed", actor: policy.createdBy, subject: v.scope,
    policy_version: policy.version, old_policy_version: oldVersion, policy_hash: policy.hash.slice(0, 12),
    detail: `v${oldVersion} → v${policy.version}`,
  });
  return { policy, ...affectedFromMandates(loadMandateStore(home), policy.version) };
}

/** preparePublishPolicyLocked 的 async 等价（119，须在治理锁 */
async function preparePublishPolicyLockedAsync(home: string, opts: PublishPolicyOpts): Promise<PreparedPublish> {
  const v = validatePublishPolicy(opts);
  const store = await loadPolicyStoreAsync(home);
  const { policy, oldVersion } = planPublishPolicy(store, opts, v);
  await saveJsonAtomicAsync(home, POLICY_FILE, store);
  await appendGovernanceAuditAsync(home, {
    action: "policy_published", policy_version: policy.version, hash: policy.hash.slice(0, 12),
    old_policy_version: oldVersion, reason_hash: shortHash(v.reason), scope: v.scope,
  });
  await mirrorEventAsync(home, opts.runId ?? null, "policy_changed", {
    policy_version: policy.version, hash: policy.hash.slice(0, 12), reason_hash: shortHash(v.reason),
  });
  await recordAdmissionAsync(home, {
    kind: "policy_changed", actor: policy.createdBy, subject: v.scope,
    policy_version: policy.version, old_policy_version: oldVersion, policy_hash: policy.hash.slice(0, 12),
    detail: `v${oldVersion} → v${policy.version}`,
  });
  return { policy, ...affectedFromMandates(await loadMandateStoreAsync(home), policy.version) };
}

/** @deprecated 第 119 批登记：async 路径改用 getCurrentPolicyAsync；同步版保留兼容。 */
export function getCurrentPolicy(home: string): PolicyVersion {
  //ensureDefaultPolicy 可能首写默认策略，同样进锁防双写。
  return withFileLock(home, "governance", () => ensureDefaultPolicy(home), { label: "治理账本" });
}

/** getCurrentPolicy async 双生（119）：同一把 governance 锁 async 版。 */
export async function getCurrentPolicyAsync(home: string): Promise<PolicyVersion> {
  const release = await acquireFileLockAsync(home, "governance", { label: "治理账本" });
  try {
    return await ensureDefaultPolicyAsync(home);
  } finally {
    await release();
  }
}


type IssueMandateOpts = { scope: string; strength?: MandateStrength | undefined; rules?: PolicyRules | null; issuer: string; channel?: MandateChannel | undefined; runId?: string | null };

/** @deprecated 第 119 批登记：async 路径改用 issueMandateAsync；同步版保留兼容。 */
export function issueMandate(home: string, opts: IssueMandateOpts): Mandate {
  return withFileLock(home, "governance", () => issueMandateLocked(home, opts), { label: "治理账本" });
}

/** issueMandate async 双生（119）：同一把 governance 锁 async 版，
 * 锁内 load/save/audit/mirror 全 async，文案/fail-closed 逐字一致。 */
export async function issueMandateAsync(home: string, opts: IssueMandateOpts): Promise<Mandate> {
  const release = await acquireFileLockAsync(home, "governance", { label: "治理账本" });
  try {
    const v = validateIssueMandate(opts);
    const policy = await ensureDefaultPolicyAsync(home);
    const mandate = buildMandate(v, policy);
    const store = await loadMandateStoreAsync(home);
    store.mandates.unshift(mandate);
    await saveJsonAtomicAsync(home, MANDATE_FILE, store);
    await appendGovernanceAuditAsync(home, {
      action: "mandate_issued", mandate_id: mandate.id, policy_version: policy.version,
      hash: policy.hash.slice(0, 12), scope: v.scope, strength: v.strength, channel: v.channel,
    });
    await mirrorEventAsync(home, opts.runId ?? null, "mandate_issued", {
      mandate_id: mandate.id, policy_version: policy.version, scope: v.scope,
    });
    return mandate;
  } finally {
    await release();
  }
}

/** issueMandate 前置校验核（119 抽出，sync/async 共用，顺序与文案不变）。 */
function validateIssueMandate(opts: IssueMandateOpts): {
  scope: string; strength: MandateStrength; channel: MandateChannel; issuer: string; rules: PolicyRules;
} {
  const scope = (opts.scope ?? "").trim();
  if (!scope) throw new GovernanceError("授权须写范围（--scope，例如 agent:nyra 或 global）");
  if (scope.length > MAX_SCOPE_CHARS) throw new GovernanceError(`范围过长（超过 ${MAX_SCOPE_CHARS} 字符）`);
  const strength = opts.strength ?? "observe";
  if (strength !== "observe" && strength !== "auto") throw new GovernanceError("授权强度只能是 observe 或 auto");
  const channel = opts.channel ?? "cli";
  if (!["cli", "telegram", "discord", "api", "gateway"].includes(channel)) throw new GovernanceError("授权接收方式无效");
  const issuer = (opts.issuer ?? "").trim();
  if (!issuer) throw new GovernanceError("授权须写发送者身份（--issuer）");
  const rules = opts.rules ? rulesToText(opts.rules) : { allow: [], ask: [], deny: [] };
  validateRules(rules);
  return { scope, strength, channel, issuer, rules };
}

/** 授权构造核（119 抽出，绑定发布时 Policy 版本/哈希）。 */
function buildMandate(v: ReturnType<typeof validateIssueMandate>, policy: PolicyVersion): Mandate {
  return {
    id: newMandateId(),
    scope: v.scope,
    strength: v.strength,
    rules: v.rules,
    issuer: v.issuer,
    channel: v.channel,
    policyVersion: policy.version,
    policyHash: policy.hash,
    status: "active",
    supersededBy: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
}

function issueMandateLocked(home: string, opts: IssueMandateOpts): Mandate {
  const v = validateIssueMandate(opts);
  const policy = ensureDefaultPolicy(home);
  const mandate = buildMandate(v, policy);
  const store = loadMandateStore(home);
  store.mandates.unshift(mandate);
  saveJsonAtomic(home, MANDATE_FILE, store);
  appendGovernanceAudit(home, {
    action: "mandate_issued", mandate_id: mandate.id, policy_version: policy.version,
    hash: policy.hash.slice(0, 12), scope: v.scope, strength: v.strength, channel: v.channel,
  });
  mirrorEvent(home, opts.runId ?? null, "mandate_issued", {
    mandate_id: mandate.id, policy_version: policy.version, scope: v.scope,
  });
  return mandate;
}

/** 授权查找核（119 抽出，sync/async 共用）：不存在明示抛错。 */
function findMandateOrThrow(store: MandateStore, id: string): Mandate {
  const mandate = store.mandates.find((m) => m.id === id);
  if (!mandate) throw new GovernanceError(`找不到授权 ${id}`);
  return mandate;
}

/** @deprecated 第 119 批登记：async 路径改用 getMandateAsync；同步版保留兼容。 */
export function getMandate(home: string, id: string): Mandate {
  return findMandateOrThrow(loadMandateStore(home), id);
}

/** getMandate async 双生（119）。 */
export async function getMandateAsync(home: string, id: string): Promise<Mandate> {
  return findMandateOrThrow(await loadMandateStoreAsync(home), id);
}

/** 授权列表过滤核（119 抽出，sync/async 共用）。 */
function filterMandates(store: MandateStore, filter?: { status?: MandateStatus }): Mandate[] {
  return store.mandates
    .filter((m) => !filter?.status || m.status === filter.status)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** @deprecated 第 119 批登记：async 路径改用 listMandatesAsync；同步版保留兼容。 */
export function listMandates(home: string, filter?: { status?: MandateStatus }): Mandate[] {
  return filterMandates(loadMandateStore(home), filter);
}

/** listMandates async 双生（119）。 */
export async function listMandatesAsync(home: string, filter?: { status?: MandateStatus }): Promise<Mandate[]> {
  return filterMandates(await loadMandateStoreAsync(home), filter);
}

/** 授权里的规则与当前 Policy 的 deny 规则逐条对撞，返回冲突描述。 */
export function findMandateConflicts(policyRules: RuleSet, mandateRules: PolicyRules): string[] {
  const conflicts: string[] = [];
  const parsed = parseRules(mandateRules);
  for (const rule of [...parsed.allow, ...parsed.ask]) {
    const hit = evaluate(policyRules, { tool: rule.tool, target: rule.specifier ?? undefined });
    if (hit?.action === "deny") {
      conflicts.push(`授权允许 ${rule.raw}，但当前策略拒绝 ${hit.rule.raw}`);
    }
  }
  return conflicts;
}

export type RevalidateResult = "current" | "renewed" | "conflicted";

export interface RevalidateOutcome {
  mandate: Mandate;
  result: RevalidateResult;
  conflicts: string[];
  newMandateId: string | null;
}

/**
 */
/** @deprecated 第 119 批登记：async 路径改用 revalidateMandateAsync；同步版保留兼容。 */
export function revalidateMandate(home: string, id: string, opts?: { runId?: string | null }): RevalidateOutcome {
  //锁内重读：并发 revoke 后这里读到的是 revoked 并抛错，不会把已撤销
  return withFileLock(home, "governance", () => revalidateMandateLocked(home, id, opts), { label: "治理账本" });
}

/** revalidateMandate async 双生（119）：同一把 governance 锁 async
 * 版，锁内 load/save/audit/mirror 全 async，fail-closed 逐字一致。 */
export async function revalidateMandateAsync(home: string, id: string, opts?: { runId?: string | null }): Promise<RevalidateOutcome> {
  const release = await acquireFileLockAsync(home, "governance", { label: "治理账本" });
  try {
    const store = await loadMandateStoreAsync(home);
    const mandate = resolveMandateChain(store, id);
    if (mandate.status === "revoked") throw new GovernanceError(`授权 ${mandate.id} 已撤销，不能续跑或恢复，须重新签发`);
    const policy = await ensureDefaultPolicyAsync(home);
    const plan = planRevalidateMandate(store, mandate, policy);
    if (plan.needsSave) await saveJsonAtomicAsync(home, MANDATE_FILE, store);
    for (const entry of plan.audits) await appendGovernanceAuditAsync(home, entry);
    for (const [type, fields] of plan.mirrors) await mirrorEventAsync(home, opts?.runId ?? null, type, fields);
    return plan.outcome;
  } finally {
    await release();
  }
}

/** 授权链解析核（119 抽出）：superseded 顺链找当前授权，不存在抛错。 */
function resolveMandateChain(store: MandateStore, id: string): Mandate {
  let mandate = store.mandates.find((m) => m.id === id);
  if (!mandate) throw new GovernanceError(`找不到授权 ${id}`);
  let hops = 0;
  while (mandate.status === "superseded" && mandate.supersededBy && hops < 10) {
    const next = store.mandates.find((m) => m.id === mandate!.supersededBy);
    if (!next) break;
    mandate = next;
    hops += 1;
  }
  return mandate;
}

/** 重验证判定核（119 抽出，不做 IO）：current/conflicted 只审计+ */
function planRevalidateMandate(
  store: MandateStore, mandate: Mandate, policy: PolicyVersion,
): { outcome: RevalidateOutcome; audits: Record<string, unknown>[]; mirrors: [string, Record<string, unknown>][]; needsSave: boolean } {
  const oldVersion = mandate.policyVersion;
  if (oldVersion === policy.version) {
    return {
      outcome: { mandate, result: "current", conflicts: [], newMandateId: null },
      audits: [{ action: "mandate_revalidated", mandate_id: mandate.id, old_policy_version: oldVersion, new_policy_version: policy.version, result: "current" }],
      mirrors: [["mandate_revalidated", {
        mandate_id: mandate.id, old_policy_version: oldVersion, new_policy_version: policy.version, result: "current",
      }]],
      needsSave: false,
    };
  }
  const policyRules = parseRules(policy.rules);
  const conflicts = findMandateConflicts(policyRules, mandate.rules);
  if (conflicts.length > 0) {
    return {
      outcome: { mandate, result: "conflicted", conflicts, newMandateId: null },
      audits: [{ action: "mandate_revalidated", mandate_id: mandate.id, old_policy_version: oldVersion, new_policy_version: policy.version, result: "conflicted", conflicts: conflicts.length }],
      mirrors: [["mandate_revalidated", {
        mandate_id: mandate.id, old_policy_version: oldVersion, new_policy_version: policy.version, result: "conflicted",
      }]],
      needsSave: false,
    };
  }
  const renewed: Mandate = {
    ...mandate,
    id: newMandateId(),
    policyVersion: policy.version,
    policyHash: policy.hash,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  mandate.status = "superseded";
  mandate.supersededBy = renewed.id;
  mandate.updatedAt = nowIso();
  store.mandates.unshift(renewed);
  return {
    outcome: { mandate: renewed, result: "renewed", conflicts: [], newMandateId: renewed.id },
    audits: [
      { action: "mandate_revalidated", mandate_id: mandate.id, old_policy_version: oldVersion, new_policy_version: policy.version, result: "renewed", new_mandate_id: renewed.id },
      { action: "mandate_superseded", mandate_id: mandate.id, superseded_by: renewed.id },
    ],
    mirrors: [
      ["mandate_revalidated", {
        mandate_id: mandate.id, old_policy_version: oldVersion, new_policy_version: policy.version, result: "renewed",
      }],
      ["mandate_superseded", { mandate_id: mandate.id, superseded_by: renewed.id }],
      ["mandate_issued", {
        mandate_id: renewed.id, policy_version: policy.version, scope: renewed.scope,
      }],
    ],
    needsSave: true,
  };
}

function revalidateMandateLocked(home: string, id: string, opts?: { runId?: string | null }): RevalidateOutcome {
  const store = loadMandateStore(home);
  const mandate = resolveMandateChain(store, id);
  if (mandate.status === "revoked") throw new GovernanceError(`授权 ${mandate.id} 已撤销，不能续跑或恢复，须重新签发`);
  const policy = ensureDefaultPolicy(home);
  const plan = planRevalidateMandate(store, mandate, policy);
  if (plan.needsSave) saveJsonAtomic(home, MANDATE_FILE, store);
  for (const entry of plan.audits) appendGovernanceAudit(home, entry);
  for (const [type, fields] of plan.mirrors) mirrorEvent(home, opts?.runId ?? null, type, fields);
  return plan.outcome;
}

/**
 * 冲突、撤销、不存在时抛错——调用方必须拒绝续跑/恢复（fail-closed）。
 */
export function revalidateMandateForResume(home: string, mandateId: string): string {
  const outcome = revalidateMandate(home, mandateId);
  if (outcome.result === "conflicted") {
    throw new GovernanceError(`授权 ${mandateId} 与当前策略冲突，拒绝续跑/恢复：${outcome.conflicts.join("；")}`);
  }
  return outcome.mandate.id;
}

/** @deprecated 第 119 批登记：async 路径改用 revokeMandateAsync；同步版保留兼容。 */
export function revokeMandate(home: string, id: string, reason: string, opts?: { runId?: string | null }): Mandate {
  return withFileLock(home, "governance", () => revokeMandateLocked(home, id, reason, opts), { label: "治理账本" });
}

/** revokeMandate async 双生（119）：同一把 governance 锁 async 版，
 * 锁内 load/save/audit/mirror 全 async，文案逐字一致。 */
export async function revokeMandateAsync(home: string, id: string, reason: string, opts?: { runId?: string | null }): Promise<Mandate> {
  const release = await acquireFileLockAsync(home, "governance", { label: "治理账本" });
  try {
    const reasonText = validateRevokeReason(reason);
    const store = await loadMandateStoreAsync(home);
    const mandate = applyRevokeMandate(store, id);
    await saveJsonAtomicAsync(home, MANDATE_FILE, store);
    await appendGovernanceAuditAsync(home, { action: "mandate_revoked", mandate_id: id, reason_hash: shortHash(reasonText) });
    await mirrorEventAsync(home, opts?.runId ?? null, "mandate_revoked", { mandate_id: id, reason_hash: shortHash(reasonText) });
    return mandate;
  } finally {
    await release();
  }
}

/** 撤销原因校验核（119 抽出，sync/async 共用）。 */
function validateRevokeReason(reason: string): string {
  const reasonText = (reason ?? "").trim();
  if (!reasonText) throw new GovernanceError("撤销授权须写原因（--reason）");
  if (reasonText.length > MAX_REASON_CHARS) throw new GovernanceError(`原因过长（超过 ${MAX_REASON_CHARS} 字符）`);
  return reasonText;
}

/** 撤销判定+落账核（119 抽出，不做 IO）。 */
function applyRevokeMandate(store: MandateStore, id: string): Mandate {
  const mandate = store.mandates.find((m) => m.id === id);
  if (!mandate) throw new GovernanceError(`找不到授权 ${id}`);
  if (mandate.status === "revoked") throw new GovernanceError(`授权 ${id} 已撤销`);
  mandate.status = "revoked";
  mandate.updatedAt = nowIso();
  return mandate;
}

function revokeMandateLocked(home: string, id: string, reason: string, opts?: { runId?: string | null }): Mandate {
  const reasonText = validateRevokeReason(reason);
  const store = loadMandateStore(home);
  const mandate = applyRevokeMandate(store, id);
  saveJsonAtomic(home, MANDATE_FILE, store);
  appendGovernanceAudit(home, { action: "mandate_revoked", mandate_id: id, reason_hash: shortHash(reasonText) });
  mirrorEvent(home, opts?.runId ?? null, "mandate_revoked", { mandate_id: id, reason_hash: shortHash(reasonText) });
  return mandate;
}

//---

/** @deprecated 第 119 批登记：async 路径改用 getAgentModeAsync；同步版保留兼容。 */
export function getAgentMode(home: string, agent: string): AgentMode {
  const store = loadModeStore(home);
  return store.modes[agent]?.mode ?? "observe";
}

/** getAgentMode async 双生（119）。 */
export async function getAgentModeAsync(home: string, agent: string): Promise<AgentMode> {
  const store = await loadModeStoreAsync(home);
  return store.modes[agent]?.mode ?? "observe";
}

/** @deprecated 第 119 批登记：async 路径改用 setAgentModeAsync；同步版保留兼容。 */
export function setAgentMode(home: string, agent: string, mode: AgentMode, by: string, opts?: { runId?: string | null }): AgentMode {
  return withFileLock(home, "governance", () => setAgentModeLocked(home, agent, mode, by, opts), { label: "治理账本" });
}

/** setAgentMode async 双生（119）：同一把 governance 锁 async 版，
 * 锁内 load/save/audit/mirror 全 async，文案逐字一致。 */
export async function setAgentModeAsync(home: string, agent: string, mode: AgentMode, by: string, opts?: { runId?: string | null }): Promise<AgentMode> {
  const release = await acquireFileLockAsync(home, "governance", { label: "治理账本" });
  try {
    validateAgentMode(agent, mode);
    const store = await loadModeStoreAsync(home);
    applyAgentMode(store, agent, mode, by);
    await saveJsonAtomicAsync(home, MODE_FILE, store);
    await appendGovernanceAuditAsync(home, { action: "governance_mode_changed", agent, mode, by: store.modes[agent]!.updatedBy });
    await mirrorEventAsync(home, opts?.runId ?? null, "governance_mode_changed", { agent, mode });
    return mode;
  } finally {
    await release();
  }
}

/** setAgentMode 校验核（119 抽出，sync/async 共用）。 */
function validateAgentMode(agent: string, mode: AgentMode): void {
  if (!SOUL_AGENT_ID_RE.test(agent)) throw new GovernanceError("agent 必须是小写字母开头的 agent id（小写字母/数字/_/-，最长 32 字）");
  if (mode !== "observe" && mode !== "auto") throw new GovernanceError("接单模式只能是 observe 或 auto");
}

/** setAgentMode 落账核（119 抽出，不做 IO）。 */
function applyAgentMode(store: ModeStore, agent: string, mode: AgentMode, by: string): void {
  store.modes[agent] = { mode, updatedAt: nowIso(), updatedBy: (by ?? "cli").trim() || "cli" };
}

function setAgentModeLocked(home: string, agent: string, mode: AgentMode, by: string, opts?: { runId?: string | null }): AgentMode {
  validateAgentMode(agent, mode);
  const store = loadModeStore(home);
  applyAgentMode(store, agent, mode, by);
  saveJsonAtomic(home, MODE_FILE, store);
  appendGovernanceAudit(home, { action: "governance_mode_changed", agent, mode, by: store.modes[agent]!.updatedBy });
  mirrorEvent(home, opts?.runId ?? null, "governance_mode_changed", { agent, mode });
  return mode;
}

//---

export interface RecordDryRunOpts { agent: string; kind: string; action: string; target: string; reason: string; estimatedCostUsd?: number | null }

/** @deprecated 第 121 批登记：async 路径改用 recordDryRunAsync；同步版保留兼容。 */
export function recordDryRun(home: string, opts: RecordDryRunOpts): DryRun {
  //去重判定与追加同临界区，并发同动作不重复记。
  return withFileLock(home, "governance", () => recordDryRunLocked(home, opts), { label: "治理账本" });
}

/** recordDryRun async 双生（121）：同锁 async 版，锁内全 async。 */
export async function recordDryRunAsync(home: string, opts: RecordDryRunOpts): Promise<DryRun> {
  const release = await acquireFileLockAsync(home, "governance", { label: "治理账本" });
  try {
    const f = validateDryRunOpts(opts);
    const dup = findDryRunDup(await listDryRunsAsync(home), f);
    if (dup) return dup;
    const entry = buildDryRunEntry(f, opts);
    const path = join(resolveHome(home), DRY_RUN_FILE);
    await mkdirAsync(dirname(path), { recursive: true });
    try {
      if ((await lstatAsync(path)).isSymbolicLink()) throw new GovernanceError(`${DRY_RUN_FILE} 不能是符号链接`);
    } catch (err) {
      if (err instanceof GovernanceError) throw err;
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
    }
    const fh = await openAsync(path, "a", 0o600);
    try {
      await fh.appendFile(JSON.stringify(entry) + "\n", "utf-8");
      await fh.sync();
    } finally {
      await fh.close();
    }
    await appendGovernanceAuditAsync(home, { action: "dry_run_recorded", dry_run_id: entry.id, agent: f.agent, kind: f.kind, dry_run_action: f.action });
    await autoCompactDryRunsLockedAsync(home);
    return entry;
  } finally {
    await release();
  }
}

/** 干跑校验核（121）。 */
function validateDryRunOpts(opts: RecordDryRunOpts): { agent: string; kind: string; action: string; target: string; reason: string } {
  const agent = (opts.agent ?? "").trim();
  if (!agent) throw new GovernanceError("干跑记录须写 agent");
  const kind = (opts.kind ?? "").trim();
  if (!kind) throw new GovernanceError("干跑记录须写类型（kind）");
  const action = (opts.action ?? "").trim();
  if (!action) throw new GovernanceError("干跑记录须写动作（action）");
  const target = (opts.target ?? "").trim();
  if (!target) throw new GovernanceError("干跑记录须写目标（target）");
  const reason = (opts.reason ?? "").trim().slice(0, 200);
  if (!reason) throw new GovernanceError("干跑记录须写原因（reason）");
  return { agent, kind, action, target, reason };
}

/** 干跑去重核（121）。 */
function findDryRunDup(existing: DryRun[], f: { agent: string; kind: string; action: string; target: string }): DryRun | undefined {
  return existing.find((d) => d.status === "recorded" && d.agent === f.agent && d.kind === f.kind && d.action === f.action && d.target === f.target);
}

/** 干跑条目核（121）。 */
function buildDryRunEntry(f: { agent: string; kind: string; action: string; target: string; reason: string }, opts: RecordDryRunOpts): DryRun {
  return {
    id: newDryRunId(), at: nowIso(), ...f,
    estimatedCostUsd: typeof opts.estimatedCostUsd === "number" && Number.isFinite(opts.estimatedCostUsd) ? opts.estimatedCostUsd : null,
    status: "recorded", decidedBy: null, decidedAt: null,
  };
}

function recordDryRunLocked(home: string, opts: RecordDryRunOpts): DryRun {
  const f = validateDryRunOpts(opts);
  const { agent, kind, action } = f;
  const path = join(resolveHome(home), DRY_RUN_FILE);
  const dup = findDryRunDup(listDryRuns(home), f);
  if (dup) return dup;
  const entry = buildDryRunEntry(f, opts);
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new GovernanceError(`${DRY_RUN_FILE} 不能是符号链接`);
  const fd = openSync(path, "a", 0o600);
  try {
    writeSync(fd, JSON.stringify(entry) + "\n", null, "utf-8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  appendGovernanceAudit(home, { action: "dry_run_recorded", dry_run_id: entry.id, agent, kind, dry_run_action: action });
  autoCompactDryRunsLocked(home); // 第 58 批：锁内顺手压缩（阈值/节省够才真写）
  return entry;
}

/** @deprecated 第 119 批登记：async 路径改用 listDryRunsAsync；同步版保留兼容。 */
export function listDryRuns(home: string, filter?: { agent?: string | undefined; status?: DryRunStatus | undefined }): DryRun[] {
  const path = join(resolveHome(home), DRY_RUN_FILE);
  if (!existsSync(path)) return [];
  if (lstatSync(path).isSymbolicLink()) throw new GovernanceError(`${DRY_RUN_FILE} 不能是符号链接`);
  return parseDryRunLines(readFileSync(path, "utf-8"), filter);
}

/** listDryRuns async 双生（119）：不存在回空、软链抛错、坏行跳过，
 * 口径与同步版逐字一致。 */
export async function listDryRunsAsync(home: string, filter?: { agent?: string | undefined; status?: DryRunStatus | undefined }): Promise<DryRun[]> {
  const path = join(resolveHome(home), DRY_RUN_FILE);
  try {
    if ((await lstatAsync(path)).isSymbolicLink()) throw new GovernanceError(`${DRY_RUN_FILE} 不能是符号链接`);
  } catch (err) {
    if (err instanceof GovernanceError) throw err;
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw err;
  }
  return parseDryRunLines(await readFileAsync(path, "utf-8"), filter);
}

/** 干跑行解析核（119 抽出，sync/async 共用）：坏行跳过、过滤+排序不变。 */
function parseDryRunLines(raw: string, filter?: { agent?: string | undefined; status?: DryRunStatus | undefined }): DryRun[] {
  const out: DryRun[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as DryRun;
      if (!row || typeof row !== "object" || typeof row.id !== "string") continue;
      if (filter?.agent && row.agent !== filter.agent) continue;
      if (filter?.status && row.status !== filter.status) continue;
      out.push(row);
    } catch { /* 坏行跳过，不拦住整本账 */ }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

/**
 * 终态行数。
 */
const DRY_RUN_COMPACT_MIN_BYTES = 1024 * 1024;
const DRY_RUN_COMPACT_MIN_SAVING_BYTES = 64 * 1024;

/** 压缩判定核（119 抽出，sync/async 共用，不做 IO）：算出要删的
 * 终态行与重写文本；不压回 null。 */
function planDryRunCompact(raw: string, size: number, force: boolean): { text: string; dropped: number } | null {
  const keep = limitFromEnv("DRY_RUNS_KEEP", 1000, 10, 10_000_000);
  const lines = raw.split("\n");
  const terminal: { index: number; at: string; bytes: number }[] = [];
  lines.forEach((line, index) => {
    const t = line.trim();
    if (!t) return;
    try {
      const row = JSON.parse(t) as DryRun;
      if (!row || typeof row !== "object" || typeof row.id !== "string") return;
      if (row.status !== "promoted" && row.status !== "discarded") return;
      terminal.push({
        index,
        at: typeof row.decidedAt === "string" && row.decidedAt ? row.decidedAt
          : typeof row.at === "string" ? row.at : "",
        bytes: Buffer.byteLength(line, "utf-8") + 1,
      });
    } catch { /* 坏行原样保留，不计终态 */ }
  });
  if (terminal.length <= keep) return null;
  const newestFirst = [...terminal].sort((a, b) =>
    a.at === b.at ? b.index - a.index : a.at < b.at ? 1 : -1);
  const drop = new Set(newestFirst.slice(keep).map((r) => r.index));
  if (!force) {
    const saving = newestFirst.slice(keep).reduce((sum, r) => sum + r.bytes, 0);
    if (saving < DRY_RUN_COMPACT_MIN_SAVING_BYTES && saving < size / 4) return null;
  }
  const kept = lines.filter((_line, index) => !drop.has(index));
  return { text: kept.join("\n").replace(/\n*$/, "\n"), dropped: drop.size };
}

function compactDryRunsLocked(home: string, force: boolean): number {
  const path = join(resolveHome(home), DRY_RUN_FILE);
  if (!existsSync(path)) return 0;
  if (lstatSync(path).isSymbolicLink()) throw new GovernanceError(`${DRY_RUN_FILE} 不能是符号链接`);
  const size = statSync(path).size;
  if (!force && size < DRY_RUN_COMPACT_MIN_BYTES) return 0;
  const plan = planDryRunCompact(readFileSync(path, "utf-8"), size, force);
  if (!plan) return 0;
  atomicWriteFileSync(path, plan.text, { durability: "sync", mode: 0o600 });
  return plan.dropped;
}

/** compactDryRunsLocked 的 async 等价（119，须已持 governance 锁
 * async 版）：判定核共用、重写走 atomicWriteFileAsync。 */
async function compactDryRunsLockedAsync(home: string, force: boolean): Promise<number> {
  const path = join(resolveHome(home), DRY_RUN_FILE);
  let size: number;
  try {
    const st = await lstatAsync(path);
    if (st.isSymbolicLink()) throw new GovernanceError(`${DRY_RUN_FILE} 不能是符号链接`);
    size = (await statAsync(path)).size;
  } catch (err) {
    if (err instanceof GovernanceError) throw err;
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return 0;
    throw err;
  }
  if (!force && size < DRY_RUN_COMPACT_MIN_BYTES) return 0;
  const plan = planDryRunCompact(await readFileAsync(path, "utf-8"), size, force);
  if (!plan) return 0;
  await atomicWriteFileAsync(path, plan.text, { durability: "sync", mode: 0o600 });
  return plan.dropped;
}

/** 写后自动压缩：失败只 stderr 警告，不拦 record/decide 本身（记录已落盘）。 */
function autoCompactDryRunsLocked(home: string): void {
  try {
    compactDryRunsLocked(home, false);
  } catch (err) {
    process.stderr.write(`警告：干跑账本压缩失败（${DRY_RUN_FILE}）：${err instanceof Error ? err.message : String(err)}；记录本身已落盘，账本暂未压缩。\n`);
  }
}

/** autoCompactDryRunsLocked 的 async 等价（119）：警告文案逐字一致。 */
async function autoCompactDryRunsLockedAsync(home: string): Promise<void> {
  try {
    await compactDryRunsLockedAsync(home, false);
  } catch (err) {
    process.stderr.write(`警告：干跑账本压缩失败（${DRY_RUN_FILE}）：${err instanceof Error ? err.message : String(err)}；记录本身已落盘，账本暂未压缩。\n`);
  }
}

/** 显式压缩干跑账本（与 record/decide 同一把 governance 锁）。返回删掉的终态行数。
 * @deprecated 第 121 批登记：async 路径改用 compactDryRunsAsync；同步版保留兼容。 */
export function compactDryRuns(home: string): number {
  return withFileLock(home, "governance", () => compactDryRunsLocked(home, true), { label: "治理账本" });
}

/** compactDryRuns async 双生（121）。 */
export async function compactDryRunsAsync(home: string): Promise<number> {
  const release = await acquireFileLockAsync(home, "governance", { label: "治理账本" });
  try {
    return await compactDryRunsLockedAsync(home, true);
  } finally {
    await release();
  }
}

/** @deprecated 第 119 批登记：async 路径改用 decideDryRunAsync；同步版保留兼容。 */
export function decideDryRun(home: string, id: string, decision: "promoted" | "discarded", by: string): DryRun {
  //锁内 CAS：并发双决定只有先到者落盘，后到者读到终态抛错。
  return withFileLock(home, "governance", () => decideDryRunLocked(home, id, decision, by), { label: "治理账本" });
}

/** decideDryRun async 双生（119）：同一把 governance 锁 async 版，
 * 锁内 list/重写/audit/自动压缩全 async，文案逐字一致。 */
export async function decideDryRunAsync(home: string, id: string, decision: "promoted" | "discarded", by: string): Promise<DryRun> {
  const release = await acquireFileLockAsync(home, "governance", { label: "治理账本" });
  try {
    const path = join(resolveHome(home), DRY_RUN_FILE);
    const row = applyDecideDryRun(await listDryRunsAsync(home), id, decision, by);
    const text = rewriteDryRunLine(await readFileAsync(path, "utf-8"), id, row);
    await atomicWriteFileAsync(path, text, { durability: "sync", mode: 0o600 });
    await appendGovernanceAuditAsync(home, { action: "dry_run_decided", dry_run_id: id, decision, by: row.decidedBy });
    await autoCompactDryRunsLockedAsync(home); // 第 58 批：锁内顺手压缩（阈值/节省够才真写）
    return row;
  } finally {
    await release();
  }
}

/** 决定判定+落账核（119 抽出，sync/async 共用，不做 IO）。 */
function applyDecideDryRun(rows: DryRun[], id: string, decision: "promoted" | "discarded", by: string): DryRun {
  const row = rows.find((d) => d.id === id);
  if (!row) throw new GovernanceError(`找不到干跑记录 ${id}`);
  if (row.status !== "recorded") throw new GovernanceError(`干跑记录 ${id} 已是 ${row.status}，不能再定`);
  row.status = decision === "promoted" ? "promoted" : "discarded";
  row.decidedBy = (by ?? "cli").trim() || "cli";
  row.decidedAt = nowIso();
  return row;
}

/** 干跑重写核（119 抽出）：只替换目标行，其余行（含坏行、无 id
 * 行）原样保留、顺序不变（第 44 批口径）。 */
function rewriteDryRunLine(raw: string, id: string, row: DryRun): string {
  let replaced = false;
  const lines = raw.split("\n").map((line) => {
    const t = line.trim();
    if (!t || replaced) return line;
    try {
      const parsed = JSON.parse(t) as DryRun;
      if (parsed && typeof parsed === "object" && parsed.id === id) {
        replaced = true;
        return JSON.stringify(row);
      }
    } catch { /* 坏行原样保留 */ }
    return line;
  });
  if (!replaced) lines.push(JSON.stringify(row));
  return lines.join("\n").replace(/\n*$/, "\n");
}

function decideDryRunLocked(home: string, id: string, decision: "promoted" | "discarded", by: string): DryRun {
  const path = join(resolveHome(home), DRY_RUN_FILE);
  const row = applyDecideDryRun(listDryRuns(home), id, decision, by);
  atomicWriteFileSync(path, rewriteDryRunLine(readFileSync(path, "utf-8"), id, row), { durability: "sync", mode: 0o600 });
  appendGovernanceAudit(home, { action: "dry_run_decided", dry_run_id: id, decision, by: row.decidedBy });
  autoCompactDryRunsLocked(home); // 第 58 批：锁内顺手压缩（阈值/节省够才真写）
  return row;
}

//---
export interface AutoAllowed {
  allowed: boolean;
  /** 本月已花（记账信息，不参与判定）。 */
  monthSpentUsd: number;
  reason: string;
}

/**
 */
function autoAllowedVerdict(
  spent: number,
  usageSkipped: number,
  tiered: ReturnType<typeof evaluateTieredCaps>,
): AutoAllowed {
  if (!tiered.allowed) {
    return {
      allowed: false,
      monthSpentUsd: spent,
      reason: `分层成本上限已触顶（${tiered.bindingReason}），不接单`,
    };
  }
  //第 66 批：配了上限但用量账本有坏行时，当日花费只是下界，无法证明未触顶——与第
  if (tiered.layers.length > 0 && usageSkipped > 0) {
    return {
      allowed: false,
      monthSpentUsd: spent,
      reason: `分层成本上限判定失败（用量账本有 ${usageSkipped} 行损坏，当日花费只是下界，无法证明未触顶），不接单`,
    };
  }
  return {
    allowed: true,
    monthSpentUsd: spent,
    reason: `本月已花 $${spent.toFixed(2)}（仅记账，分层每日上限未触顶）`,
  };
}

/** 判定出错的 fail-closed 形态（第 42 批，双生共用）：不接单，不当「未触顶」放行。 */
function autoAllowedFailure(spent: number, err: unknown): AutoAllowed {
  return {
    allowed: false,
    monthSpentUsd: spent,
    reason: `分层成本上限判定失败（${err instanceof Error ? err.message : String(err)}），不接单`,
  };
}

/**
 * 第 66 批：整段判定（含月合计读账）都在 fail-closed 围栏内——此前
 * 返回不允许 + 原因，调用方形态不变。第 90 批补 async 双生
 * checkAutoAllowedAsync，async 调用方切走；同步版保留给同步调用方
 */
export function checkAutoAllowed(home: string, _agent: string): AutoAllowed {
  let spent = 0;
  //缺口 43 第三批：分层上限（只剩 agent 每日层）。分层没配就不挡人，配了且
  try {
    const month = monthKeyString();
    const usageLedger = new UsageLedger(home);
    const mcpTracker = new McpCostTracker(home);
    //第 66 批：账本路径被占成目录/符号链接时，底层读账会静默当空账（readL
    for (const [path, label] of [[usageLedger.file, "用量账本"], [mcpTracker.file, "MCP 花费账本"]] as const) {
      if (existsSync(path) && (lstatSync(path).isSymbolicLink() || !lstatSync(path).isFile())) {
        throw new GovernanceError(`${label}不是普通文件，账本损坏`);
      }
    }
    const llm = usageLedger.monthTotal(month);
    spent = llm.spentUsd;
    spent += mcpTracker.monthTotalUsd(month);
    //第 45 批：接单门把在途预算预留算进进行中花费——并发已预留未结算的调用同样
    const inFlightUsd = new BudgetLedger(home).activeReservedUsd();
    const tiered = evaluateTieredCaps(home, { agent: _agent, inProgressUsd: inFlightUsd });
    return autoAllowedVerdict(spent, llm.skipped, tiered);
  } catch (err) {
    return autoAllowedFailure(spent, err);
  }
}

//---- 第 90 批：checkAutoAllowedAsync 的 async 读账原语 -

/** readLedgerAllLines 的 async 镜像（归档段按序 + 当前段 + 清单缺段）。 */
async function readLedgerAllLinesAsync(
  path: string,
): Promise<{ lines: string[]; missingSegments: string[]; archivedCount: number; currentExists: boolean }> {
  const dir = dirname(path);
  const base = basename(path);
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
  const lines: string[] = [];
  for (const seg of [...archived, path]) {
    try {
      const text = await readFileAsync(seg, "utf-8");
      for (const line of text.split("\n")) if (line.trim()) lines.push(line);
    } catch { /* 当前段不存在=空账；归档段缺失由清单核对报 */ }
  }
  const missingSegments: string[] = [];
  try {
    const manifest = await readFileAsync(`${path}.manifest.jsonl`, "utf-8");
    const present = new Set(archived.map((p) => basename(p)));
    for (const line of manifest.split("\n")) {
      if (!line.trim()) continue;
      try {
        const info = JSON.parse(line) as { segment?: string };
        if (info.segment && !present.has(info.segment)) {
          missingSegments.push(info.segment);
        }
      } catch { /* 清单坏行：完整性核对另行报，这里不猜 */ }
    }
  } catch { /* 无清单=从未轮转 */ }
  let currentExists = true;
  try {
    await accessAsync(path);
  } catch {
    currentExists = false;
  }
  return { lines, missingSegments, archivedCount: archived.length, currentExists };
}

/** UsageLedger.monthTotal 的 async 镜像：只取判定要的 spentUsd 与坏行数。 */
async function usageMonthTotalAsync(
  file: string,
  month: string,
): Promise<{ spentUsd: number; skipped: number }> {
  const { lines, missingSegments, archivedCount, currentExists } =
    await readLedgerAllLinesAsync(file);
  //与 readAllWithMeta 同口径：当前段与归档段都不在 = 空账（清单残
  if (!currentExists && archivedCount === 0) return { spentUsd: 0, skipped: 0 };
  let spentUsd = 0;
  let skipped = missingSegments.length;
  for (const line of lines) {
    let rec: { date?: unknown; month?: unknown; spent_usd?: unknown };
    try {
      rec = JSON.parse(line) as typeof rec;
    } catch {
      skipped += 1;
      continue;
    }
    if (!rec || typeof rec !== "object" || typeof rec.date !== "string" || typeof rec.month !== "string") {
      skipped += 1;
      continue;
    }
    if (rec.month !== month) continue;
    if (typeof rec.spent_usd === "number") spentUsd += rec.spent_usd;
  }
  return { spentUsd, skipped };
}

/** BudgetLedger.activeReservedUsd 的 async 镜像（损坏先备份再抛错，文案同 loadBudgetLedger）。 */
async function activeReservedUsdAsync(home: string): Promise<number> {
  const path = budgetLedgerPath(home);
  try {
    await accessAsync(path);
  } catch {
    return 0;
  }
  if ((await lstatAsync(path)).isSymbolicLink()) {
    throw new BudgetError(`${BUDGET_LEDGER_FILE} 不能是符号链接`);
  }
  const fp = await fileFingerprintAsync(path); // 111：诊断读前指纹，备份复检防误标好版
  const backupCorrupt = async (): Promise<void> => {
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
    await backupCorrupt();
    throw new BudgetError(`${BUDGET_LEDGER_FILE} 损坏，已备份，请检查后恢复`);
  }
  const store = raw as BudgetLedgerStore;
  if (!store || typeof store !== "object" || store.version !== 1 || !Array.isArray(store.reservations)) {
    await backupCorrupt();
    throw new BudgetError(`${BUDGET_LEDGER_FILE} 格式无效，已备份`);
  }
  const nowMs = Date.now();
  return store.reservations
    .filter((r) => r.status === "reserved" && !reservationExpired(r, nowMs))
    .reduce((s, r) => s + r.amountUsd, 0);
}

/**
 * checkAutoAllowed 的 async 等价（第 90 批，89 批登记收口）：
 * 账本形态校验、用量/MCP 月合计、在途预留走 fs/promises 真 async
 * IO，校验顺序、spent 累积点位、判定核心与 fail-closed 文案与
 * 同步版逐字一致。第 91 批分层判定改走 evaluateTieredCapsAsync，
 * 整链无同步小段（90 批登记残余收口）。
 */
export async function checkAutoAllowedAsync(home: string, _agent: string): Promise<AutoAllowed> {
  let spent = 0;
  try {
    const month = monthKeyString();
    const usageLedger = new UsageLedger(home);
    const mcpTracker = new McpCostTracker(home);
    for (const [path, label] of [[usageLedger.file, "用量账本"], [mcpTracker.file, "MCP 花费账本"]] as const) {
      let st;
      try {
        st = await lstatAsync(path);
      } catch {
        continue;
      }
      if (st.isSymbolicLink() || !st.isFile()) {
        throw new GovernanceError(`${label}不是普通文件，账本损坏`);
      }
    }
    const llm = await usageMonthTotalAsync(usageLedger.file, month);
    spent = llm.spentUsd;
    spent += await mcpTracker.monthTotalUsdAsync(month);
    const inFlightUsd = await activeReservedUsdAsync(home);
    const tiered = await evaluateTieredCapsAsync(home, { agent: _agent, inProgressUsd: inFlightUsd });
    return autoAllowedVerdict(spent, llm.skipped, tiered);
  } catch (err) {
    return autoAllowedFailure(spent, err);
  }
}

export interface ProactiveVerdict {
  decision: "would-accept" | "would-deny";
  reason: string;
  mode: AgentMode;
  requiresApproval: boolean;
  monthSpentUsd: number;
}

/**
 */
export function evaluateProactiveAction(
  home: string,
  agent: string,
  action: { kind: string; target: string; tool?: string },
): ProactiveVerdict {
  const mode = getAgentMode(home, agent);
  const cap = checkAutoAllowed(home, agent);
  if (!cap.allowed) {
    return { decision: "would-deny", reason: cap.reason, mode, requiresApproval: false, monthSpentUsd: cap.monthSpentUsd };
  }
  let requiresApproval = false;
  if (action.tool) {
    const mapped = businessActionForTool(action.tool);
    if (mapped) {
      const tier = resolveRedlineTier(home, mapped.connector, mapped.action);
      if (tier === "never") {
        return { decision: "would-deny", reason: `红线表：${mapped.connector} ${mapped.action} 永不允许`, mode, requiresApproval: false, monthSpentUsd: cap.monthSpentUsd };
      }
      if (tier === "approve") requiresApproval = true;
    }
  }
  if (mode === "observe") {
    return {
      decision: "would-accept",
      reason: requiresApproval
        ? "observe 模式：评估通过，只记干跑，不真执行；且该动作须人批"
        : "observe 模式：评估通过，只记干跑，不真执行",
      mode,
      requiresApproval,
      monthSpentUsd: cap.monthSpentUsd,
    };
  }
  return {
    decision: "would-accept",
    reason: requiresApproval
      ? "auto 模式：评估通过，但该动作须人批，批了才执行"
      : "auto 模式：评估通过，可执行（仍受分层每日上限与审批约束）",
    mode,
    requiresApproval,
    monthSpentUsd: cap.monthSpentUsd,
  };
}

//---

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

function collectRules(args: string[]): PolicyRules | null {
  const allow = getAllFlags(args, "--allow");
  const ask = getAllFlags(args, "--ask");
  const deny = getAllFlags(args, "--deny");
  if (allow.length === 0 && ask.length === 0 && deny.length === 0) return null;
  return { allow, ask, deny };
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function printPolicy(policy: PolicyVersion): void {
  console.log(`策略 v${policy.version}（${policy.hash.slice(0, 12)}）`);
  console.log(`  范围：${policy.scope}`);
  console.log(`  创建：${policy.createdAt}，${policy.createdBy}`);
  console.log(`  原因：${policy.reason}`);
  console.log(`  规则：allow ${policy.rules.allow.length} 条，ask ${policy.rules.ask.length} 条，deny ${policy.rules.deny.length} 条`);
  for (const r of policy.rules.allow) console.log(`    allow ${r}`);
  for (const r of policy.rules.ask) console.log(`    ask ${r}`);
  for (const r of policy.rules.deny) console.log(`    deny ${r}`);
}

function printMandate(mandate: Mandate): void {
  console.log(`授权 ${mandate.id}（${mandate.status}）`);
  console.log(`  范围：${mandate.scope}，强度：${mandate.strength}，接收方式：${mandate.channel}`);
  console.log(`  发送者：${mandate.issuer}`);
  console.log(`  绑定策略：v${mandate.policyVersion}（${mandate.policyHash.slice(0, 12)}）`);
  if (mandate.supersededBy) console.log(`  已被替代：${mandate.supersededBy}`);
  console.log(`  创建：${mandate.createdAt}，更新：${mandate.updatedAt}`);
  const rules = mandate.rules;
  if (rules.allow.length > 0 || rules.ask.length > 0 || rules.deny.length > 0) {
    for (const r of rules.allow) console.log(`    allow ${r}`);
    for (const r of rules.ask) console.log(`    ask ${r}`);
    for (const r of rules.deny) console.log(`    deny ${r}`);
  }
}

/** deploy 参数解析核（119 抽出，sync/async 共用）。 */
function parseDeployArgs(args: string[]): { kind: string; note: string } {
  const kind = getFlag(args, "--kind") ?? "deploy";
  if (kind !== "deploy" && kind !== "upgrade" && kind !== "rollback") {
    throw new GovernanceError("用法：nyra governance deploy <说明> [--kind deploy|upgrade|rollback]");
  }
  const rest: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--kind") { i += 1; continue; }
    rest.push(args[i]!);
  }
  const note = rest.join(" ").trim();
  if (!note) throw new GovernanceError("用法：nyra governance deploy <说明> [--kind deploy|upgrade|rollback]（说明必填）");
  return { kind, note };
}

function handleDeploy(args: string[], home: string): number {
  const { kind, note } = parseDeployArgs(args);
  const ok = appendDeploymentAudit(home, { action: kind, note });
  if (!ok) throw new GovernanceError("部署审计写盘失败");
  console.log(`已记部署审计：${kind} —— ${note.slice(0, MAX_REASON_CHARS)}`);
  return 0;
}

/** handleDeploy async 双生（119）。 */
async function handleDeployAsync(args: string[], home: string): Promise<number> {
  const { kind, note } = parseDeployArgs(args);
  const ok = await appendDeploymentAuditAsync(home, { action: kind, note });
  if (!ok) throw new GovernanceError("部署审计写盘失败");
  console.log(`已记部署审计：${kind} —— ${note.slice(0, MAX_REASON_CHARS)}`);
  return 0;
}

/** 部署审计打印核（119 抽出，sync/async 共用）。 */
function printDeploymentAudit(entries: DeploymentAuditEntry[], json: boolean, all: boolean): number {
  const shown = all ? entries : entries.slice(-20);
  if (json) {
    console.log(JSON.stringify({ entries: shown, total: entries.length }, null, 2));
    return 0;
  }
  if (entries.length === 0) {
    console.log("暂无部署级审计记录（nyra governance deploy <说明> 记一笔）。");
    return 0;
  }
  console.log(`部署级审计（共 ${entries.length} 条${all ? "" : "，只看最近 20 条，加 --all 看全部"}）：`);
  for (const e of shown) {
    console.log(`- ${e.at} [${e.action}] ${e.note}（${e.actor}）`);
  }
  return 0;
}

function handleDeploymentAudit(args: string[], home: string): number {
  return printDeploymentAudit(listDeploymentAudit(home), hasFlag(args, "--json"), hasFlag(args, "--all"));
}

/** handleDeploymentAudit async 双生（119）。 */
async function handleDeploymentAuditAsync(args: string[], home: string): Promise<number> {
  return printDeploymentAudit(await listDeploymentAuditAsync(home), hasFlag(args, "--json"), hasFlag(args, "--all"));
}

/** handleGovernance async 双生（118 起、119 全组、120 audit export/verify 双生）。 */
export async function handleGovernanceAsync(args: string[], home: string): Promise<number> {
  const [group, ...rest] = args;
  const json = hasFlag(args, "--json");
  if (!group) {
    console.log("用法：nyra governance <policy|mandate|mode|dry-runs|caps|audit|deploy> ...（详见 docs/governance.md）");
    return 0;
  }

  if (group === "caps") return handleCapsAsync(rest, home);
  if (group === "audit") {
    if (rest[0] === "deployment") return handleDeploymentAuditAsync(rest.slice(1), home);
    return handleAuditAsync(rest, home); // 120：export/verify 双生
  }
  if (group === "deploy") return handleDeployAsync(rest, home);

  if (group === "policy") {
    const sub = rest[0];
    if (sub === "publish") {
      const reason = getFlag(rest, "--reason");
      if (!reason) throw new GovernanceError("发布策略须写原因：--reason <原因>");
      const result = await publishPolicyAsync(home, {
        rules: collectRules(rest),
        scope: getFlag(rest, "--scope") ?? undefined,
        reason,
        createdBy: getFlag(rest, "--by") ?? undefined,
      });
      console.log(`策略已发布 v${result.policy.version}（${result.policy.hash.slice(0, 12)}）`);
      console.log(`  受影响的授权：${result.affectedMandates.length} 个${result.affectedMandates.length > 0 ? `（${result.affectedMandates.join("、")}）` : ""}，待重验证`);
      console.log(`  受影响的工单：${result.affectedTasks.length} 个`);
      if (result.notifyError) console.log(`  通知写收件箱失败（策略已发布）：${result.notifyError}`);
      return 0;
    }
    if (sub === "show") {
      const policy = await getCurrentPolicyAsync(home);
      if (json) printJson(policy);
      else printPolicy(policy);
      return 0;
    }
    if (sub === "list") {
      const store = await loadPolicyStoreAsync(home);
      if (json) {
        printJson({ current: store.current, history: store.history });
      } else {
        if (store.current) {
          console.log("当前策略：");
          printPolicy(store.current);
        } else {
          console.log("还没有策略（首次发布将创建 v1）");
        }
        if (store.history.length > 0) {
          console.log(`历史 ${store.history.length} 个版本：`);
          for (const p of store.history) console.log(`  v${p.version}（${p.hash.slice(0, 12)}）${p.createdAt} ${p.reason}`);
        }
      }
      return 0;
    }
    throw new GovernanceError("用法：nyra governance policy <publish|show|list> ...");
  }

  if (group === "mandate") {
    const sub = rest[0];
    if (sub === "issue") {
      const scope = getFlag(rest, "--scope");
      if (!scope) throw new GovernanceError("签发授权须写范围：--scope <范围，例如 agent:nyra 或 global>");
      const strength = getFlag(rest, "--strength") as MandateStrength | null;
      const channel = getFlag(rest, "--channel") as MandateChannel | null;
      const mandate = await issueMandateAsync(home, {
        scope,
        strength: strength ?? undefined,
        rules: collectRules(rest),
        issuer: getFlag(rest, "--issuer") ?? "cli",
        channel: channel ?? undefined,
      });
      console.log(`授权已签发 ${mandate.id}（${mandate.strength}）`);
      console.log(`  范围：${mandate.scope}，绑定策略 v${mandate.policyVersion}（${mandate.policyHash.slice(0, 12)}）`);
      return 0;
    }
    if (sub === "list") {
      const status = getFlag(rest, "--status") as MandateStatus | null;
      const rows = await listMandatesAsync(home, status ? { status } : undefined);
      if (json) {
        printJson(rows);
      } else if (rows.length === 0) {
        console.log("没有授权");
      } else {
        for (const m of rows) {
          console.log(`${m.id} ${m.status} ${m.strength} ${m.scope}（策略 v${m.policyVersion}）${m.createdAt}`);
        }
      }
      return 0;
    }
    if (sub === "show") {
      const id = rest[1];
      if (!id) throw new GovernanceError("用法：nyra governance mandate show <授权 id>");
      const mandate = await getMandateAsync(home, id);
      if (json) printJson(mandate);
      else printMandate(mandate);
      return 0;
    }
    if (sub === "revalidate") {
      const id = rest[1];
      if (!id) throw new GovernanceError("用法：nyra governance mandate revalidate <授权 id>");
      const outcome = await revalidateMandateAsync(home, id);
      if (outcome.result === "current") {
        console.log(`授权 ${outcome.mandate.id} 已是当前策略 v${outcome.mandate.policyVersion}，无需换发`);
      } else if (outcome.result === "renewed") {
        console.log(`授权已换发：旧 ${id} → 新 ${outcome.newMandateId}（策略 v${outcome.mandate.policyVersion}）`);
      } else {
        console.log(`授权 ${id} 与当前策略冲突，拒绝续跑/恢复：`);
        for (const c of outcome.conflicts) console.log(`  - ${c}`);
        console.log("处理：先改策略或重新签发授权，不要绕过。");
        return 2;
      }
      return 0;
    }
    if (sub === "revoke") {
      const id = rest[1];
      if (!id) throw new GovernanceError("用法：nyra governance mandate revoke <授权 id> --reason <原因> [--yes]");
      const reason = getFlag(rest, "--reason");
      if (!reason) throw new GovernanceError("撤销授权须写原因：--reason <原因>");
      if (!hasFlag(rest, "--yes")) {
        console.log(`撤销授权 ${id} 后，绑它的续跑与恢复都会被拒绝。确认请加 --yes。`);
        return 2;
      }
      await revokeMandateAsync(home, id, reason);
      console.log(`授权 ${id} 已撤销`);
      return 0;
    }
    throw new GovernanceError("用法：nyra governance mandate <issue|list|show|revalidate|revoke> ...");
  }

  if (group === "mode") {
    const sub = rest[0];
    if (sub === "show") {
      const agent = getFlag(rest, "--agent") ?? "nyra";
      const mode = await getAgentModeAsync(home, agent);
      if (json) printJson({ agent, mode });
      else console.log(`${agent} 的接单模式：${mode}${mode === "observe" ? "（默认：只记干跑，不真干）" : "（已放行：评估通过可执行，仍受分层每日上限与审批约束）"}`);
      return 0;
    }
    if (sub === "set") {
      const agent = getFlag(rest, "--agent");
      if (!agent) throw new GovernanceError("用法：nyra governance mode set --agent <agent> <observe|auto> [--yes]");
      const mode = rest.find((a) => a === "observe" || a === "auto") as AgentMode | undefined;
      if (mode !== "observe" && mode !== "auto") throw new GovernanceError("接单模式只能是 observe 或 auto");
      if (mode === "auto" && !hasFlag(rest, "--yes")) {
        console.log("切 auto 意味着 Bot 评估通过就真干活（仍受分层每日上限与审批约束）。确认请加 --yes。");
        return 2;
      }
      await setAgentModeAsync(home, agent, mode, "cli");
      console.log(`${agent} 的接单模式已设为 ${mode}`);
      return 0;
    }
    throw new GovernanceError("用法：nyra governance mode <show|set> ...");
  }

  if (group === "dry-runs") {
    const sub = rest[0];
    if (sub === "list") {
      const agent = getFlag(rest, "--agent") ?? undefined;
      const status = getFlag(rest, "--status") as DryRunStatus | null;
      const rows = await listDryRunsAsync(home, { agent, status: status ?? undefined });
      if (json) {
        printJson(rows);
      } else if (rows.length === 0) {
        console.log("没有干跑记录");
      } else {
        for (const d of rows) {
          console.log(`${d.id} ${d.status} ${d.agent} ${d.kind}/${d.action} → ${d.target}（${d.at}）${d.reason}`);
        }
      }
      return 0;
    }
    if (sub === "show") {
      const id = rest[1];
      if (!id) throw new GovernanceError("用法：nyra governance dry-runs show <记录 id>");
      const row = (await listDryRunsAsync(home)).find((d) => d.id === id);
      if (!row) throw new GovernanceError(`找不到干跑记录 ${id}`);
      if (json) printJson(row);
      else console.log(`${row.id} ${row.status} ${row.agent} ${row.kind}/${row.action} → ${row.target}\n  原因：${row.reason}\n  记录于：${row.at}${row.estimatedCostUsd !== null ? `，预估花费 $${row.estimatedCostUsd}` : ""}${row.decidedBy ? `\n  已定：${row.status}，${row.decidedBy}，${row.decidedAt}` : ""}`);
      return 0;
    }
    if (sub === "promote" || sub === "discard") {
      const id = rest[1];
      if (!id) throw new GovernanceError(`用法：nyra governance dry-runs ${sub} <记录 id> [--yes]`);
      if (!hasFlag(rest, "--yes")) {
        console.log(`这一步只改账本状态，不执行任何动作。确认请加 --yes。`);
        return 2;
      }
      const row = await decideDryRunAsync(home, id, sub === "promote" ? "promoted" : "discarded", "cli");
      console.log(`干跑记录 ${row.id} 已标为 ${row.status}（只改账本，不执行动作；要执行请手动操作）`);
      return 0;
    }
    throw new GovernanceError("用法：nyra governance dry-runs <list|show|promote|discard> ...");
  }

  throw new GovernanceError("用法：nyra governance <policy|mandate|mode|dry-runs|caps|audit> ...（详见 docs/governance.md）");
}

/** @deprecated 第 118 批登记：async 路径改用 handleGovernanceAsync；同步版保留兼容。 */
export function handleGovernance(args: string[], home: string): number {
  const [group, ...rest] = args;
  const json = hasFlag(args, "--json");
  if (!group) {
    console.log("用法：nyra governance <policy|mandate|mode|dry-runs|caps|audit|deploy> ...（详见 docs/governance.md）");
    return 0;
  }

  //缺口 43 第三批：分层成本上限与审计导出（见 src/costCaps.ts）。
  if (group === "caps") return handleCaps(rest, home);
  if (group === "audit") {
    //O2：部署级审计列表（治理审计账本里 scope 为 deployment 的
    if (rest[0] === "deployment") return handleDeploymentAudit(rest.slice(1), home);
    return handleAudit(rest, home);
  }
  //O2：部署/升级/回滚记一笔部署级审计。
  if (group === "deploy") return handleDeploy(rest, home);

  if (group === "policy") {
    const sub = rest[0];
    if (sub === "publish") {
      const reason = getFlag(rest, "--reason");
      if (!reason) throw new GovernanceError("发布策略须写原因：--reason <原因>");
      const result = publishPolicy(home, {
        rules: collectRules(rest),
        scope: getFlag(rest, "--scope") ?? undefined,
        reason,
        createdBy: getFlag(rest, "--by") ?? undefined,
      });
      console.log(`策略已发布 v${result.policy.version}（${result.policy.hash.slice(0, 12)}）`);
      console.log(`  受影响的授权：${result.affectedMandates.length} 个${result.affectedMandates.length > 0 ? `（${result.affectedMandates.join("、")}）` : ""}，待重验证`);
      console.log(`  受影响的工单：${result.affectedTasks.length} 个`);
      if (result.notifyError) console.log(`  通知写收件箱失败（策略已发布）：${result.notifyError}`);
      return 0;
    }
    if (sub === "show") {
      const policy = getCurrentPolicy(home);
      if (json) printJson(policy);
      else printPolicy(policy);
      return 0;
    }
    if (sub === "list") {
      const store = loadPolicyStore(home);
      if (json) {
        printJson({ current: store.current, history: store.history });
      } else {
        if (store.current) {
          console.log("当前策略：");
          printPolicy(store.current);
        } else {
          console.log("还没有策略（首次发布将创建 v1）");
        }
        if (store.history.length > 0) {
          console.log(`历史 ${store.history.length} 个版本：`);
          for (const p of store.history) console.log(`  v${p.version}（${p.hash.slice(0, 12)}）${p.createdAt} ${p.reason}`);
        }
      }
      return 0;
    }
    throw new GovernanceError("用法：nyra governance policy <publish|show|list> ...");
  }

  if (group === "mandate") {
    const sub = rest[0];
    if (sub === "issue") {
      const scope = getFlag(rest, "--scope");
      if (!scope) throw new GovernanceError("签发授权须写范围：--scope <范围，例如 agent:nyra 或 global>");
      const strength = getFlag(rest, "--strength") as MandateStrength | null;
      const channel = getFlag(rest, "--channel") as MandateChannel | null;
      const mandate = issueMandate(home, {
        scope,
        strength: strength ?? undefined,
        rules: collectRules(rest),
        issuer: getFlag(rest, "--issuer") ?? "cli",
        channel: channel ?? undefined,
      });
      console.log(`授权已签发 ${mandate.id}（${mandate.strength}）`);
      console.log(`  范围：${mandate.scope}，绑定策略 v${mandate.policyVersion}（${mandate.policyHash.slice(0, 12)}）`);
      return 0;
    }
    if (sub === "list") {
      const status = getFlag(rest, "--status") as MandateStatus | null;
      const rows = listMandates(home, status ? { status } : undefined);
      if (json) {
        printJson(rows);
      } else if (rows.length === 0) {
        console.log("没有授权");
      } else {
        for (const m of rows) {
          console.log(`${m.id} ${m.status} ${m.strength} ${m.scope}（策略 v${m.policyVersion}）${m.createdAt}`);
        }
      }
      return 0;
    }
    if (sub === "show") {
      const id = rest[1];
      if (!id) throw new GovernanceError("用法：nyra governance mandate show <授权 id>");
      const mandate = getMandate(home, id);
      if (json) printJson(mandate);
      else printMandate(mandate);
      return 0;
    }
    if (sub === "revalidate") {
      const id = rest[1];
      if (!id) throw new GovernanceError("用法：nyra governance mandate revalidate <授权 id>");
      const outcome = revalidateMandate(home, id);
      if (outcome.result === "current") {
        console.log(`授权 ${outcome.mandate.id} 已是当前策略 v${outcome.mandate.policyVersion}，无需换发`);
      } else if (outcome.result === "renewed") {
        console.log(`授权已换发：旧 ${id} → 新 ${outcome.newMandateId}（策略 v${outcome.mandate.policyVersion}）`);
      } else {
        console.log(`授权 ${id} 与当前策略冲突，拒绝续跑/恢复：`);
        for (const c of outcome.conflicts) console.log(`  - ${c}`);
        console.log("处理：先改策略或重新签发授权，不要绕过。");
        return 2;
      }
      return 0;
    }
    if (sub === "revoke") {
      const id = rest[1];
      if (!id) throw new GovernanceError("用法：nyra governance mandate revoke <授权 id> --reason <原因> [--yes]");
      const reason = getFlag(rest, "--reason");
      if (!reason) throw new GovernanceError("撤销授权须写原因：--reason <原因>");
      if (!hasFlag(rest, "--yes")) {
        console.log(`撤销授权 ${id} 后，绑它的续跑与恢复都会被拒绝。确认请加 --yes。`);
        return 2;
      }
      revokeMandate(home, id, reason);
      console.log(`授权 ${id} 已撤销`);
      return 0;
    }
    throw new GovernanceError("用法：nyra governance mandate <issue|list|show|revalidate|revoke> ...");
  }

  if (group === "mode") {
    const sub = rest[0];
    if (sub === "show") {
      const agent = getFlag(rest, "--agent") ?? "nyra";
      const mode = getAgentMode(home, agent);
      if (json) printJson({ agent, mode });
      else console.log(`${agent} 的接单模式：${mode}${mode === "observe" ? "（默认：只记干跑，不真干）" : "（已放行：评估通过可执行，仍受分层每日上限与审批约束）"}`);
      return 0;
    }
    if (sub === "set") {
      const agent = getFlag(rest, "--agent");
      if (!agent) throw new GovernanceError("用法：nyra governance mode set --agent <agent> <observe|auto> [--yes]");
      const mode = rest.find((a) => a === "observe" || a === "auto") as AgentMode | undefined;
      if (mode !== "observe" && mode !== "auto") throw new GovernanceError("接单模式只能是 observe 或 auto");
      if (mode === "auto" && !hasFlag(rest, "--yes")) {
        console.log("切 auto 意味着 Bot 评估通过就真干活（仍受分层每日上限与审批约束）。确认请加 --yes。");
        return 2;
      }
      setAgentMode(home, agent, mode, "cli");
      console.log(`${agent} 的接单模式已设为 ${mode}`);
      return 0;
    }
    throw new GovernanceError("用法：nyra governance mode <show|set> ...");
  }

  if (group === "dry-runs") {
    const sub = rest[0];
    if (sub === "list") {
      const agent = getFlag(rest, "--agent") ?? undefined;
      const status = getFlag(rest, "--status") as DryRunStatus | null;
      const rows = listDryRuns(home, { agent, status: status ?? undefined });
      if (json) {
        printJson(rows);
      } else if (rows.length === 0) {
        console.log("没有干跑记录");
      } else {
        for (const d of rows) {
          console.log(`${d.id} ${d.status} ${d.agent} ${d.kind}/${d.action} → ${d.target}（${d.at}）${d.reason}`);
        }
      }
      return 0;
    }
    if (sub === "show") {
      const id = rest[1];
      if (!id) throw new GovernanceError("用法：nyra governance dry-runs show <记录 id>");
      const row = listDryRuns(home).find((d) => d.id === id);
      if (!row) throw new GovernanceError(`找不到干跑记录 ${id}`);
      if (json) printJson(row);
      else console.log(`${row.id} ${row.status} ${row.agent} ${row.kind}/${row.action} → ${row.target}\n  原因：${row.reason}\n  记录于：${row.at}${row.estimatedCostUsd !== null ? `，预估花费 $${row.estimatedCostUsd}` : ""}${row.decidedBy ? `\n  已定：${row.status}，${row.decidedBy}，${row.decidedAt}` : ""}`);
      return 0;
    }
    if (sub === "promote" || sub === "discard") {
      const id = rest[1];
      if (!id) throw new GovernanceError(`用法：nyra governance dry-runs ${sub} <记录 id> [--yes]`);
      if (!hasFlag(rest, "--yes")) {
        console.log(`这一步只改账本状态，不执行任何动作。确认请加 --yes。`);
        return 2;
      }
      const row = decideDryRun(home, id, sub === "promote" ? "promoted" : "discarded", "cli");
      console.log(`干跑记录 ${row.id} 已标为 ${row.status}（只改账本，不执行动作；要执行请手动操作）`);
      return 0;
    }
    throw new GovernanceError("用法：nyra governance dry-runs <list|show|promote|discard> ...");
  }

  throw new GovernanceError("用法：nyra governance <policy|mandate|mode|dry-runs|caps|audit> ...（详见 docs/governance.md）");
}
