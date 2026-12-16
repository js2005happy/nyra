// src/governance.ts — 缺口 43 企业治理控制面（第一批：DSH-1 + DSH-2 + G-4 的治理部分）。
//
//   - DSH-1：版本化 Policy + 不可变 Mandate。Policy 每次改动算一个版本哈希；
//     Mandate 绑定发布时的 Policy 版本与哈希，不可变；恢复/续跑前按当前 Policy
//     重验证，冲突就拒绝、没冲突就换发新授权（旧授权标 superseded）；
//     Policy 发布时通知受影响的工单（任务板上未终态的任务）。
//   - DSH-2：observe / auto 两档 + “would accept”干跑。Bot 主动工作默认 observe，
//     评估通过只记干跑记录不真干；人看过记录没问题再显式切 auto；切 auto 之前
//     先套分层每日上限（已触顶就不接）。月度限额已移除（2026-11-27），
//     这里不再有月度硬顶门。
//   - G-4 的治理部分：自优化环的提议账本见 src/optimizer.ts；这里只提供
//     提议生效前的人批口径（提议须人批，见 optimizer 的 approve）与
//     审计链（governance-audit.jsonl + 运行事件镜像）。
//
// 护城河：
//   - 账本全部原子写 0600，损坏先备份再抛错、不静默重建；
//   - 规则写坏了直接拒绝发布（parseRules 的 warnings 非空就抛错），不静默丢规则；
//   - 授权冲突 / 撤销 / 不存在时，续跑与恢复一律拒绝（fail-closed），不放行；
//   - 分层每日上限没配就不挡人，配了就硬停；
//   - 事件里只记指纹（SHA-256 前 12 位）与 id，不记原文、不记绝对路径。
import { closeSync, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeSync } from "node:fs";
import {
  access as accessAsync, copyFile as copyFileAsync, lstat as lstatAsync,
  readFile as readFileAsync, readdir as readdirAsync,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { resolveHome } from "./config.ts";
import { RunStore } from "./runs.ts";
import { SOUL_AGENT_ID_RE } from "./soul.ts";
import { parseRules, evaluate, type RuleSet } from "./permissionRules.ts";
import { UsageLedger, monthKeyString } from "./usageLedger.ts";
import { McpCostTracker, MCP_PENDING_TTL_MS } from "./mcpCost.ts";
import { businessActionForTool, resolveRedlineTier } from "./businessRedlines.ts";
import { listKanbanTasks, listKanbanTasksAsync, type KanbanTask } from "./kanban.ts";
import { appendInbox } from "./tasks.ts";
import { evaluateTieredCaps, evaluateTieredCapsAsync, handleCaps, handleAudit } from "./costCaps.ts";
import { withFileLock } from "./fileLock.ts";
import {
  BudgetError, BudgetLedger, BUDGET_LEDGER_FILE, budgetLedgerPath,
  reservationExpired, type BudgetLedgerStore,
} from "./budget.ts";
// G-P2-2：准入账本（admission.ts 是叶模块，只引 node 内置，无循环）。
import { recordAdmission } from "./admission.ts";
import { atomicWriteFileSync, scheduleCoalescedFsync } from "./fsyncCoalesce.ts";
import { warnAuditWriteFailure } from "./auditWarn.ts";
import { limitFromEnv, rotateLedgerIfNeeded, readLedgerAllLines } from "./resourceLimits.ts";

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
  renameSync(tmp, path);
}

function loadJson<T>(home: string, file: string, empty: T, validate: (raw: unknown) => raw is T): T {
  const path = join(resolveHome(home), file);
  if (!existsSync(path)) return empty;
  if (lstatSync(path).isSymbolicLink()) throw new GovernanceError(`${file} 不能是符号链接`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    backupCorrupt(path);
    throw new GovernanceError(`${file} 损坏，已备份，请检查后恢复`);
  }
  if (!validate(raw)) {
    backupCorrupt(path);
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

export function policyPath(home: string): string {
  return join(resolveHome(home), POLICY_FILE);
}

export function mandatePath(home: string): string {
  return join(resolveHome(home), MANDATE_FILE);
}

/** 审计链：append-only jsonl，0600。写失败不抛错（审计丢了不该拦住正事），但返回 false。 */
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
    scheduleCoalescedFsync(path);
    return true;
  } catch (err) {
    warnAuditWriteFailure("governance-audit.jsonl", err);
    return false;
  }
}

/** O2：部署级审计的动作（部署/升级/回滚）。 */

/**
 * O2：记一条部署级审计——部署配置变更、升级、回滚都进同一本治理审计账本，
 * 只加 `scope: "deployment"` 区分（不另起一套账本；组织级事件 scope 为
 * "org" 或不填）。密钥轮换、成员变动这类事件也走这里（action 写
 * "key_rotated"/"member_changed" 时 kind 仍为 deployment，由调用方传）。
 * 返回 false 表示写盘失败（不抛错，不破坏部署流程本身）。
 */
export function appendDeploymentAudit(
  home: string,
  entry: { action: string; note: string; actor?: string },
): boolean {
  const note = entry.note.trim().slice(0, MAX_REASON_CHARS);
  if (!note) return false;
  return appendGovernanceAudit(home, {
    kind: "deployment",
    scope: "deployment",
    action: entry.action,
    note,
    actor: entry.actor ?? "owner",
  });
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
  const out: DeploymentAuditEntry[] = [];
  // 第 56 批：分段后读全部段（当前段不存在时归档段仍要读）。
  for (const line of readLedgerAllLines(path).lines) {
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
      // 第 66 批：运行确实在这个目录、镜像却写不进去——此前与“不在
      // 这个目录”同被静默吞掉，证据链缺了这条没人知道。按第 44 批
      // auditWarn 口径当场可见；治理账本本身已落盘，正事不受影响。
      // 也不再去另一个目录补写，免得同一事件两处各一份。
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

function ensureDefaultPolicy(home: string): PolicyVersion {
  const store = loadPolicyStore(home);
  if (store.current) return store.current;
  const rules: PolicyRules = { allow: [], ask: [], deny: [] };
  const version = 1;
  const policy: PolicyVersion = {
    version,
    hash: policyHash(version, "global", rules),
    createdAt: nowIso(),
    createdBy: "system",
    reason: "初始默认策略（空规则：只走红线表与默认审批流程）",
    scope: "global",
    rules,
  };
  store.current = policy;
  saveJsonAtomic(home, POLICY_FILE, store);
  appendGovernanceAudit(home, { action: "policy_created", policy_version: version, hash: policy.hash.slice(0, 12) });
  return policy;
}

// ---------------------------------------------------------------------------
// DSH-1：版本化 Policy
// ---------------------------------------------------------------------------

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
  // 第 45 批：治理账本（policy/mandate/mode/dry-run）共用一把锁整表
  // 读-改-写——revoke/收紧不被并发旧快照复活，版本号不重号。
  // 锁不可重入：内部 ensureDefaultPolicy 等只用无锁版。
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
 * 文案/fail-closed 逐字一致。发布落账仍在治理锁内同步段；通知读在锁外
 * （任务板本就不在治理锁内，受影响授权集以发布时快照为准）。 */
export async function publishPolicyAsync(
  home: string,
  opts: { rules?: PolicyRules | null; scope?: string | undefined; reason: string; createdBy?: string | undefined; runId?: string | null },
): Promise<PublishPolicyResult> {
  const prepared = withFileLock(home, "governance", () => preparePublishPolicyLocked(home, opts), { label: "治理账本" });
  let affectedTasks: string[] = [];
  let notifyError: string | null = null;
  try {
    affectedTasks = affectedTaskIds(await listKanbanTasksAsync(home), prepared.coveredAgents, prepared.coversAll);
    notifyPolicyPublished(home, prepared.policy, prepared.affectedMandates, affectedTasks);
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

/** 策略发布收件箱通知（同步/async 双生共用，文案逐字一致）。 */
function notifyPolicyPublished(home: string, policy: PolicyVersion, affectedMandates: string[], affectedTasks: string[]): void {
  if (affectedMandates.length > 0) {
    appendInbox(
      "governance",
      "policy_changed",
      `策略已发布 v${policy.version}（${policy.hash.slice(0, 12)}）：${affectedMandates.length} 个授权待重验证（${affectedMandates.join("、")}），${affectedTasks.length} 个工单受影响。`,
      home,
    );
  }
}

/** 发布落账核（须在治理锁内调，同步/async 双生共用）：写策略+审计+准入账本，
 * 算出受影响授权集；任务板通知由调用方接。 */
function preparePublishPolicyLocked(
  home: string,
  opts: { rules?: PolicyRules | null; scope?: string | undefined; reason: string; createdBy?: string | undefined; runId?: string | null },
): { policy: PolicyVersion; affectedMandates: string[]; coveredAgents: Set<string>; coversAll: boolean } {
  const reason = (opts.reason ?? "").trim();
  if (!reason) throw new GovernanceError("发布策略须写原因（--reason）");
  if (reason.length > MAX_REASON_CHARS) throw new GovernanceError(`原因过长（超过 ${MAX_REASON_CHARS} 字符）`);
  const scope = (opts.scope ?? "global").trim() || "global";
  if (scope.length > MAX_SCOPE_CHARS) throw new GovernanceError(`范围过长（超过 ${MAX_SCOPE_CHARS} 字符）`);
  const store = loadPolicyStore(home);
  const rules = opts.rules ? rulesToText(opts.rules) : (store.current ? rulesToText(store.current.rules) : { allow: [], ask: [], deny: [] });
  validateRules(rules);
  const version = (store.current?.version ?? 0) + 1;
  const policy: PolicyVersion = {
    version,
    hash: policyHash(version, scope, rules),
    createdAt: nowIso(),
    createdBy: (opts.createdBy ?? "cli").trim() || "cli",
    reason,
    scope,
    rules,
  };
  const oldVersion = store.current?.version ?? 0;
  if (store.current) {
    store.history.unshift(store.current);
    if (store.history.length > MAX_HISTORY) store.history.length = MAX_HISTORY;
  }
  store.current = policy;
  saveJsonAtomic(home, POLICY_FILE, store);
  appendGovernanceAudit(home, {
    action: "policy_published", policy_version: version, hash: policy.hash.slice(0, 12),
    old_policy_version: oldVersion, reason_hash: shortHash(reason), scope,
  });
  mirrorEvent(home, opts.runId ?? null, "policy_changed", {
    policy_version: version, hash: policy.hash.slice(0, 12), reason_hash: shortHash(reason),
  });
  // G-P2-2：策略变更记进统一准入账本（只记版本、哈希与范围，不记原因原文）。
  recordAdmission(home, {
    kind: "policy_changed", actor: policy.createdBy, subject: scope,
    policy_version: version, old_policy_version: oldVersion, policy_hash: policy.hash.slice(0, 12),
    detail: `v${oldVersion} → v${version}`,
  });

  // 通知受影响的工单：仍在 active、绑定旧版本 Policy 的授权所覆盖的任务。
  const mandateStore = loadMandateStore(home);
  const affected = mandateStore.mandates.filter((m) => m.status === "active" && m.policyVersion < version);
  const affectedMandates = affected.map((m) => m.id);
  const coveredAgents = new Set<string>();
  let coversAll = false;
  for (const m of affected) {
    if (m.scope === "global") { coversAll = true; break; }
    const agentMatch = /^agent:([a-z][a-z0-9_-]{0,31})$/.exec(m.scope);
    if (agentMatch) coveredAgents.add(agentMatch[1]!);
  }
  return { policy, affectedMandates, coveredAgents, coversAll };
}

export function getCurrentPolicy(home: string): PolicyVersion {
  // ensureDefaultPolicy 可能首写默认策略，同样进锁防双写。
  return withFileLock(home, "governance", () => ensureDefaultPolicy(home), { label: "治理账本" });
}

// ---------------------------------------------------------------------------
// DSH-1：不可变 Mandate
// ---------------------------------------------------------------------------

export function issueMandate(
  home: string,
  opts: { scope: string; strength?: MandateStrength | undefined; rules?: PolicyRules | null; issuer: string; channel?: MandateChannel | undefined; runId?: string | null },
): Mandate {
  return withFileLock(home, "governance", () => issueMandateLocked(home, opts), { label: "治理账本" });
}
function issueMandateLocked(
  home: string,
  opts: { scope: string; strength?: MandateStrength | undefined; rules?: PolicyRules | null; issuer: string; channel?: MandateChannel | undefined; runId?: string | null },
): Mandate {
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
  const policy = ensureDefaultPolicy(home);
  const mandate: Mandate = {
    id: newMandateId(),
    scope,
    strength,
    rules,
    issuer,
    channel,
    policyVersion: policy.version,
    policyHash: policy.hash,
    status: "active",
    supersededBy: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  const store = loadMandateStore(home);
  store.mandates.unshift(mandate);
  saveJsonAtomic(home, MANDATE_FILE, store);
  appendGovernanceAudit(home, {
    action: "mandate_issued", mandate_id: mandate.id, policy_version: policy.version,
    hash: policy.hash.slice(0, 12), scope, strength, channel,
  });
  mirrorEvent(home, opts.runId ?? null, "mandate_issued", {
    mandate_id: mandate.id, policy_version: policy.version, scope,
  });
  return mandate;
}

export function getMandate(home: string, id: string): Mandate {
  const store = loadMandateStore(home);
  const mandate = store.mandates.find((m) => m.id === id);
  if (!mandate) throw new GovernanceError(`找不到授权 ${id}`);
  return mandate;
}

export function listMandates(home: string, filter?: { status?: MandateStatus }): Mandate[] {
  const store = loadMandateStore(home);
  return store.mandates
    .filter((m) => !filter?.status || m.status === filter.status)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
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
 * 按当前 Policy 重验证一个授权。
 *   - 已是当前版本 → current（原样返回）；
 *   - 旧版本且无冲突 → renewed（换发新授权，旧授权标 superseded）；
 *   - 旧版本且有冲突 → conflicted（原授权不动，调用方必须拒绝续跑/恢复）；
 *   - 已撤销 → 抛错；已 superseded → 顺着 supersededBy 链找到当前授权再验。
 */
export function revalidateMandate(home: string, id: string, opts?: { runId?: string | null }): RevalidateOutcome {
  // 锁内重读：并发 revoke 后这里读到的是 revoked 并抛错，不会把已撤销
  // 授权 supersede 成新授权复活。
  return withFileLock(home, "governance", () => revalidateMandateLocked(home, id, opts), { label: "治理账本" });
}
function revalidateMandateLocked(home: string, id: string, opts?: { runId?: string | null }): RevalidateOutcome {
  const store = loadMandateStore(home);
  let mandate = store.mandates.find((m) => m.id === id);
  if (!mandate) throw new GovernanceError(`找不到授权 ${id}`);
  let hops = 0;
  while (mandate.status === "superseded" && mandate.supersededBy && hops < 10) {
    const next = store.mandates.find((m) => m.id === mandate!.supersededBy);
    if (!next) break;
    mandate = next;
    hops += 1;
  }
  if (mandate.status === "revoked") throw new GovernanceError(`授权 ${mandate.id} 已撤销，不能续跑或恢复，须重新签发`);
  const policy = ensureDefaultPolicy(home);
  const oldVersion = mandate.policyVersion;
  if (oldVersion === policy.version) {
    appendGovernanceAudit(home, { action: "mandate_revalidated", mandate_id: mandate.id, old_policy_version: oldVersion, new_policy_version: policy.version, result: "current" });
    mirrorEvent(home, opts?.runId ?? null, "mandate_revalidated", {
      mandate_id: mandate.id, old_policy_version: oldVersion, new_policy_version: policy.version, result: "current",
    });
    return { mandate, result: "current", conflicts: [], newMandateId: null };
  }
  const policyRules = parseRules(policy.rules);
  const conflicts = findMandateConflicts(policyRules, mandate.rules);
  if (conflicts.length > 0) {
    appendGovernanceAudit(home, { action: "mandate_revalidated", mandate_id: mandate.id, old_policy_version: oldVersion, new_policy_version: policy.version, result: "conflicted", conflicts: conflicts.length });
    mirrorEvent(home, opts?.runId ?? null, "mandate_revalidated", {
      mandate_id: mandate.id, old_policy_version: oldVersion, new_policy_version: policy.version, result: "conflicted",
    });
    return { mandate, result: "conflicted", conflicts, newMandateId: null };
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
  saveJsonAtomic(home, MANDATE_FILE, store);
  appendGovernanceAudit(home, { action: "mandate_revalidated", mandate_id: mandate.id, old_policy_version: oldVersion, new_policy_version: policy.version, result: "renewed", new_mandate_id: renewed.id });
  appendGovernanceAudit(home, { action: "mandate_superseded", mandate_id: mandate.id, superseded_by: renewed.id });
  mirrorEvent(home, opts?.runId ?? null, "mandate_revalidated", {
    mandate_id: mandate.id, old_policy_version: oldVersion, new_policy_version: policy.version, result: "renewed",
  });
  mirrorEvent(home, opts?.runId ?? null, "mandate_superseded", { mandate_id: mandate.id, superseded_by: renewed.id });
  mirrorEvent(home, opts?.runId ?? null, "mandate_issued", {
    mandate_id: renewed.id, policy_version: policy.version, scope: renewed.scope,
  });
  return { mandate: renewed, result: "renewed", conflicts: [], newMandateId: renewed.id };
}

/**
 * 续跑/恢复前的重验证钩子：返回当前有效的授权 id。
 * 冲突、撤销、不存在时抛错——调用方必须拒绝续跑/恢复（fail-closed）。
 */
export function revalidateMandateForResume(home: string, mandateId: string): string {
  const outcome = revalidateMandate(home, mandateId);
  if (outcome.result === "conflicted") {
    throw new GovernanceError(`授权 ${mandateId} 与当前策略冲突，拒绝续跑/恢复：${outcome.conflicts.join("；")}`);
  }
  return outcome.mandate.id;
}

export function revokeMandate(home: string, id: string, reason: string, opts?: { runId?: string | null }): Mandate {
  return withFileLock(home, "governance", () => revokeMandateLocked(home, id, reason, opts), { label: "治理账本" });
}
function revokeMandateLocked(home: string, id: string, reason: string, opts?: { runId?: string | null }): Mandate {
  const reasonText = (reason ?? "").trim();
  if (!reasonText) throw new GovernanceError("撤销授权须写原因（--reason）");
  if (reasonText.length > MAX_REASON_CHARS) throw new GovernanceError(`原因过长（超过 ${MAX_REASON_CHARS} 字符）`);
  const store = loadMandateStore(home);
  const mandate = store.mandates.find((m) => m.id === id);
  if (!mandate) throw new GovernanceError(`找不到授权 ${id}`);
  if (mandate.status === "revoked") throw new GovernanceError(`授权 ${id} 已撤销`);
  mandate.status = "revoked";
  mandate.updatedAt = nowIso();
  saveJsonAtomic(home, MANDATE_FILE, store);
  appendGovernanceAudit(home, { action: "mandate_revoked", mandate_id: id, reason_hash: shortHash(reasonText) });
  mirrorEvent(home, opts?.runId ?? null, "mandate_revoked", { mandate_id: id, reason_hash: shortHash(reasonText) });
  return mandate;
}

// ---------------------------------------------------------------------------
// DSH-2：observe / auto 两档
// ---------------------------------------------------------------------------

export function getAgentMode(home: string, agent: string): AgentMode {
  const store = loadModeStore(home);
  return store.modes[agent]?.mode ?? "observe";
}

export function setAgentMode(home: string, agent: string, mode: AgentMode, by: string, opts?: { runId?: string | null }): AgentMode {
  return withFileLock(home, "governance", () => setAgentModeLocked(home, agent, mode, by, opts), { label: "治理账本" });
}
function setAgentModeLocked(home: string, agent: string, mode: AgentMode, by: string, opts?: { runId?: string | null }): AgentMode {
  if (!SOUL_AGENT_ID_RE.test(agent)) throw new GovernanceError("agent 必须是小写字母开头的 agent id（小写字母/数字/_/-，最长 32 字）");
  if (mode !== "observe" && mode !== "auto") throw new GovernanceError("接单模式只能是 observe 或 auto");
  const store = loadModeStore(home);
  store.modes[agent] = { mode, updatedAt: nowIso(), updatedBy: (by ?? "cli").trim() || "cli" };
  saveJsonAtomic(home, MODE_FILE, store);
  appendGovernanceAudit(home, { action: "governance_mode_changed", agent, mode, by: store.modes[agent].updatedBy });
  mirrorEvent(home, opts?.runId ?? null, "governance_mode_changed", { agent, mode });
  return mode;
}

// ---------------------------------------------------------------------------
// DSH-2：干跑记录（“would accept”账本，只记、不执行）
// ---------------------------------------------------------------------------

export function recordDryRun(
  home: string,
  opts: { agent: string; kind: string; action: string; target: string; reason: string; estimatedCostUsd?: number | null },
): DryRun {
  // 去重判定与追加同临界区，并发同动作不重复记。
  return withFileLock(home, "governance", () => recordDryRunLocked(home, opts), { label: "治理账本" });
}
function recordDryRunLocked(
  home: string,
  opts: { agent: string; kind: string; action: string; target: string; reason: string; estimatedCostUsd?: number | null },
): DryRun {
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
  const path = join(resolveHome(home), DRY_RUN_FILE);
  const existing = listDryRuns(home);
  const dup = existing.find((d) => d.status === "recorded" && d.agent === agent && d.kind === kind && d.action === action && d.target === target);
  if (dup) return dup;
  const entry: DryRun = {
    id: newDryRunId(),
    at: nowIso(),
    agent,
    kind,
    action,
    target,
    reason,
    estimatedCostUsd: typeof opts.estimatedCostUsd === "number" && Number.isFinite(opts.estimatedCostUsd) ? opts.estimatedCostUsd : null,
    status: "recorded",
    decidedBy: null,
    decidedAt: null,
  };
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

export function listDryRuns(home: string, filter?: { agent?: string | undefined; status?: DryRunStatus | undefined }): DryRun[] {
  const path = join(resolveHome(home), DRY_RUN_FILE);
  if (!existsSync(path)) return [];
  if (lstatSync(path).isSymbolicLink()) throw new GovernanceError(`${DRY_RUN_FILE} 不能是符号链接`);
  const out: DryRun[] = [];
  for (const line of readFileSync(path, "utf-8").split("\n")) {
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
 * 干跑账本压缩（第 58 批状态账本保留）：recorded（未定）与坏行、
 * 无 id 行、未知 status 行一律原样保留——非终态永不删、坏行不
 * 静默抹掉（第 44 批口径）；终态（promoted/discarded）按决定
 * 时间（无则记录时间，同刻按行序）只留最新 keep 条，默认 1000，
 * 机主可调 NYRA_LIMIT_DRY_RUNS_KEEP（下限钳 10，防误设 0/负数
 * 把终态史清光）。自动触发（record/decide 写后）须文件先超
 * 1MiB、且预计节省 ≥64KiB 或 ≥文件四分之一才真重写——终态刚
 * 超 keep 一两条时每次决定都全量重写不划算，攒够节省再压；
 * 显式 compactDryRuns 不看阈值/节省，超 keep 就压。调用方须已
 * 持 governance 锁；重写走原子写 sync 档 0600。返回删掉的
 * 终态行数。
 */
const DRY_RUN_COMPACT_MIN_BYTES = 1024 * 1024;
const DRY_RUN_COMPACT_MIN_SAVING_BYTES = 64 * 1024;

function compactDryRunsLocked(home: string, force: boolean): number {
  const path = join(resolveHome(home), DRY_RUN_FILE);
  if (!existsSync(path)) return 0;
  if (lstatSync(path).isSymbolicLink()) throw new GovernanceError(`${DRY_RUN_FILE} 不能是符号链接`);
  const size = statSync(path).size;
  if (!force && size < DRY_RUN_COMPACT_MIN_BYTES) return 0;
  const keep = limitFromEnv("DRY_RUNS_KEEP", 1000, 10, 10_000_000);
  const raw = readFileSync(path, "utf-8");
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
  if (terminal.length <= keep) return 0;
  const newestFirst = [...terminal].sort((a, b) =>
    a.at === b.at ? b.index - a.index : a.at < b.at ? 1 : -1);
  const drop = new Set(newestFirst.slice(keep).map((r) => r.index));
  if (!force) {
    const saving = newestFirst.slice(keep).reduce((sum, r) => sum + r.bytes, 0);
    if (saving < DRY_RUN_COMPACT_MIN_SAVING_BYTES && saving < size / 4) return 0;
  }
  const kept = lines.filter((_line, index) => !drop.has(index));
  atomicWriteFileSync(path, kept.join("\n").replace(/\n*$/, "\n"), { durability: "sync", mode: 0o600 });
  return drop.size;
}

/** 写后自动压缩：失败只 stderr 警告，不拦 record/decide 本身（记录已落盘）。 */
function autoCompactDryRunsLocked(home: string): void {
  try {
    compactDryRunsLocked(home, false);
  } catch (err) {
    process.stderr.write(`警告：干跑账本压缩失败（${DRY_RUN_FILE}）：${err instanceof Error ? err.message : String(err)}；记录本身已落盘，账本暂未压缩。\n`);
  }
}

/** 显式压缩干跑账本（与 record/decide 同一把 governance 锁）。返回删掉的终态行数。 */
export function compactDryRuns(home: string): number {
  return withFileLock(home, "governance", () => compactDryRunsLocked(home, true), { label: "治理账本" });
}

export function decideDryRun(home: string, id: string, decision: "promoted" | "discarded", by: string): DryRun {
  // 锁内 CAS：并发双决定只有先到者落盘，后到者读到终态抛错。
  return withFileLock(home, "governance", () => decideDryRunLocked(home, id, decision, by), { label: "治理账本" });
}
function decideDryRunLocked(home: string, id: string, decision: "promoted" | "discarded", by: string): DryRun {
  const path = join(resolveHome(home), DRY_RUN_FILE);
  const rows = listDryRuns(home);
  const row = rows.find((d) => d.id === id);
  if (!row) throw new GovernanceError(`找不到干跑记录 ${id}`);
  if (row.status !== "recorded") throw new GovernanceError(`干跑记录 ${id} 已是 ${row.status}，不能再定`);
  row.status = decision === "promoted" ? "promoted" : "discarded";
  row.decidedBy = (by ?? "cli").trim() || "cli";
  row.decidedAt = nowIso();
  // 第 44 批：重写只替换目标行，其余行（含坏行、无 id 行）原样保留、
  // 顺序不变（仿 memoryTidy rewriteLedger）——旧口径拿 listDryRuns 的
  // 子集整本重写，坏行会被静默抹掉。
  const raw = readFileSync(path, "utf-8");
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
  atomicWriteFileSync(path, lines.join("\n").replace(/\n*$/, "\n"), { durability: "sync", mode: 0o600 });
  appendGovernanceAudit(home, { action: "dry_run_decided", dry_run_id: id, decision, by: row.decidedBy });
  autoCompactDryRunsLocked(home); // 第 58 批：锁内顺手压缩（阈值/节省够才真写）
  return row;
}

// ---------------------------------------------------------------------------
// DSH-2：分层每日上限门（接单前先套；月度限额已移除）
// ---------------------------------------------------------------------------
export interface AutoAllowed {
  allowed: boolean;
  /** 本月已花（记账信息，不参与判定）。 */
  monthSpentUsd: number;
  reason: string;
}

/**
 * 接单门判定核心（第 90 批抽出，同步/async 双生共用）：输入是已读到
 * 的本月已花、用量账本坏行数与分层判定，输出文案逐字不变。触顶
 * 先于坏行判定（与抽出前顺序一致）。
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
  // 第 66 批：配了上限但用量账本有坏行时，当日花费只是下界，
  // 无法证明未触顶——与第 44 批 MCP 上限同口径 fail-closed，
  // 先修账本。没配上限时坏行只影响记账展示，不拦接单。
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
 * auto 接单前的分层上限检查：没配上限就不挡人，配了且已触顶就拒绝。
 * 第 66 批：整段判定（含月合计读账）都在 fail-closed 围栏内——此前
 * monthTotal / monthTotalUsd 在 try 外，账本读失败直接抛给调用方，
 * team 分派与自动续跑拿不到 {allowed:false} 的判定形态。出错一律
 * 返回不允许 + 原因，调用方形态不变。第 90 批补 async 双生
 * checkAutoAllowedAsync，async 调用方切走；同步版保留给同步调用方
 * （evaluateProactiveAction 等）。
 */
export function checkAutoAllowed(home: string, _agent: string): AutoAllowed {
  let spent = 0;
  // 缺口 43 第三批：分层上限（只剩 agent 每日层）。分层没配就不挡人，
  // 配了且已触顶同样不接单。
  try {
    const month = monthKeyString();
    const usageLedger = new UsageLedger(home);
    const mcpTracker = new McpCostTracker(home);
    // 第 66 批：账本路径被占成目录/符号链接时，底层读账会静默当
    // 空账（readLedgerAllLines 读失败即跳过），花费归零、判定放行。
    // 接单门先验账本形态：存在但不是普通文件即判定失败，不接单。
    for (const [path, label] of [[usageLedger.file, "用量账本"], [mcpTracker.file, "MCP 花费账本"]] as const) {
      if (existsSync(path) && (lstatSync(path).isSymbolicLink() || !lstatSync(path).isFile())) {
        throw new GovernanceError(`${label}不是普通文件，账本损坏`);
      }
    }
    const llm = usageLedger.monthTotal(month);
    spent = llm.spentUsd;
    spent += mcpTracker.monthTotalUsd(month);
    // 第 45 批：接单门把在途预算预留算进进行中花费——并发已预留未结算
    // 的调用同样占日上限，不能等落账了才看见。真正的硬门是调用前
    // budget.reserve 的锁内判定（tiered 层已接线，见 agent.reserveNextCall）；
    // 这里没有本次调用金额可预留，只做含在途的预判。
    const inFlightUsd = new BudgetLedger(home).activeReservedUsd();
    const tiered = evaluateTieredCaps(home, { agent: _agent, inProgressUsd: inFlightUsd });
    return autoAllowedVerdict(spent, llm.skipped, tiered);
  } catch (err) {
    return autoAllowedFailure(spent, err);
  }
}

// ---- 第 90 批：checkAutoAllowedAsync 的 async 读账原语 ----
// usageLedger / mcpCost / budget 三本账尚无 async 面（不在本批
// 所有权内），这里按各账本同步读法逐项镜像 async 读：分段轮转的
// 归档段 + 当前段、清单缺段计坏行、pending 预留配对、预算损坏先
// 备份再抛错，口径与同步版逐字一致，守卫等价测试钉死。账本层出
// 正式 async 原语后本段应改走原语、删镜像。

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
  // 与 readAllWithMeta 同口径：当前段与归档段都不在 = 空账（清单残留不计坏行）。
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

/** McpCostTracker.monthTotalUsd 的 async 镜像（pending/called/failed 配对口径同 effectiveRows）。 */
async function mcpMonthTotalUsdAsync(file: string, month: string): Promise<number> {
  const { lines } = await readLedgerAllLinesAsync(file);
  const rows: { amount: number; ts: string }[] = [];
  const pendingById = new Map<string, { amount: number; ts: string }>();
  for (const line of lines) {
    try {
      const rec = JSON.parse(line) as {
        status?: unknown; estimate_usd?: unknown; id?: unknown; ts: string;
      };
      if (!rec || typeof rec !== "object" || typeof rec.status !== "string") continue;
      const amount = Number(rec.estimate_usd) || 0;
      if (rec.status === "pending") {
        if (typeof rec.id === "string" && rec.id) pendingById.set(rec.id, { amount, ts: rec.ts });
        else rows.push({ amount, ts: rec.ts });
      } else if (rec.status === "called") {
        if (typeof rec.id === "string") pendingById.delete(rec.id);
        rows.push({ amount, ts: rec.ts });
      } else if (rec.status === "failed") {
        if (typeof rec.id === "string") pendingById.delete(rec.id);
      }
    } catch { /* 坏行跳过（monthTotalUsd 只取合计，坏行数不进判定） */ }
  }
  const now = Date.now();
  for (const p of pendingById.values()) {
    const t = Date.parse(p.ts);
    if (Number.isFinite(t) && now - t > MCP_PENDING_TTL_MS) continue;
    rows.push(p);
  }
  let total = 0;
  for (const r of rows) {
    const d = new Date(r.ts);
    if (Number.isNaN(d.getTime())) continue;
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    if (key === month) total += r.amount;
  }
  return total;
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
  const backupCorrupt = async (): Promise<void> => {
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
    spent += await mcpMonthTotalUsdAsync(mcpTracker.file, month);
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
 * DSH-2 的“would accept”评估：只判定，不执行。
 *   - 分层每日上限已触顶 → would-deny；
 *   - 工具命中红线表 never → would-deny；命中 approve 档 → would-accept 但 requiresApproval；
 *   - observe 模式 → would-accept（只记干跑，不真干）；
 *   - auto 模式 → would-accept（可执行，但仍受分层每日上限与审批约束）。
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

// ---------------------------------------------------------------------------
// CLI：nyra governance <policy|mandate|mode|dry-runs>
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

function handleDeploy(args: string[], home: string): number {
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
  const ok = appendDeploymentAudit(home, { action: kind, note });
  if (!ok) throw new GovernanceError("部署审计写盘失败");
  console.log(`已记部署审计：${kind} —— ${note.slice(0, MAX_REASON_CHARS)}`);
  return 0;
}

function handleDeploymentAudit(args: string[], home: string): number {
  const json = hasFlag(args, "--json");
  const all = hasFlag(args, "--all");
  const entries = listDeploymentAudit(home);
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

export function handleGovernance(args: string[], home: string): number {
  const [group, ...rest] = args;
  const json = hasFlag(args, "--json");
  if (!group) {
    console.log("用法：nyra governance <policy|mandate|mode|dry-runs|caps|audit|deploy> ...（详见 docs/governance.md）");
    return 0;
  }

  // 缺口 43 第三批：分层成本上限与审计导出（见 src/costCaps.ts）。
  if (group === "caps") return handleCaps(rest, home);
  if (group === "audit") {
    // O2：部署级审计列表（治理审计账本里 scope 为 deployment 的行）。
    if (rest[0] === "deployment") return handleDeploymentAudit(rest.slice(1), home);
    return handleAudit(rest, home);
  }
  // O2：部署/升级/回滚记一笔部署级审计。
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
