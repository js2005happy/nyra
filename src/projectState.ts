// src/projectState.ts — 持续项目伙伴状态（第 135 批，愿景方向）。
// 此前：goal.ts 有目标陈述+清单+逐项验证，responsibilities 是周期
// 巡查，heartbeat 承诺账本与项目脱节；决策/风险/卡点/承诺截止没有
// 统一结构，也没有「卡住了」的明示检测与状态汇总导出。
// 本模块只做本地可验证结构：项目状态（目标/决策/风险/卡点/承诺+
// 截止/进展）→ 卡住检测（超期无进展、承诺超期、卡点久开、高风险
// 久开，明示不自动处置）→ 健康汇总与 Markdown 导出。纯结构无 IO、
// 不调模型、不自动提醒；落盘/接线由调用方负责（残余登记）。
export type ProjectStatus = "active" | "paused" | "completed" | "cancelled";
export type RiskSeverity = "low" | "medium" | "high";
export type RiskStatus = "open" | "mitigated" | "closed";
export type CommitmentStatus = "open" | "done" | "dropped";
export type ProjectHealth = "on_track" | "at_risk" | "stuck" | "paused" | "done";

export const MAX_PROJECT_ITEMS = 200;
export const MAX_PROJECT_PROGRESS = 500;
export const DEFAULT_STALE_DAYS = 7;
const MAX_TEXT = 2000;
const DAY_MS = 86_400_000;

export class ProjectStateError extends Error {}

export interface ProjectDecision {
  id: string; text: string; rationale: string | null; at: string;
  status: "active" | "superseded"; supersededBy: string | null;
}
export interface ProjectRisk {
  id: string; text: string; severity: RiskSeverity; status: RiskStatus;
  at: string; updatedAt: string;
}
export interface ProjectBlocker {
  id: string; text: string; owner: string | null; since: string;
  status: "open" | "resolved"; resolvedAt: string | null;
}
export interface ProjectCommitment {
  id: string; text: string; owner: string | null; dueAt: string;
  status: CommitmentStatus; doneAt: string | null;
}
export interface ProjectProgress { at: string; text: string }
export interface ProjectState {
  id: string; name: string; goal: string; status: ProjectStatus;
  createdAt: string; updatedAt: string; lastProgressAt: string | null;
  decisions: ProjectDecision[]; risks: ProjectRisk[];
  blockers: ProjectBlocker[]; commitments: ProjectCommitment[];
  progress: ProjectProgress[];
}
export interface StuckFinding {
  kind: "stale" | "no_progress" | "commitment_overdue" | "blocker_open_long" | "risk_high_open";
  detail: string; refId: string | null; ageDays: number;
}
export interface ProjectSummary {
  id: string; name: string; status: ProjectStatus; health: ProjectHealth;
  openRisks: number; highRisks: number; openBlockers: number;
  openCommitments: number; overdueCommitments: number;
  nextDueAt: string | null; lastProgressAt: string | null;
  activeDecisions: number; stuck: StuckFinding[];
}

function text(v: unknown, field: string): string {
  if (typeof v !== "string" || !v.trim()) throw new ProjectStateError(`${field} 不能为空`);
  if (v.length > MAX_TEXT) throw new ProjectStateError(`${field} 超过 ${MAX_TEXT} 字上限`);
  return v.trim();
}
function optText(v: unknown, field: string): string | null {
  if (v === null || v === undefined) return null;
  return text(v, field);
}
function iso(v: unknown, field: string): string {
  const s = text(v, field);
  if (Number.isNaN(Date.parse(s))) throw new ProjectStateError(`${field} 不是有效时间：${s}`);
  return new Date(s).toISOString();
}
function oneOf<T extends string>(v: unknown, allowed: readonly T[], field: string): T {
  if (typeof v !== "string" || !(allowed as readonly string[]).includes(v))
    throw new ProjectStateError(`${field} 必须是 ${allowed.join("/")} 之一`);
  return v as T;
}
function ageDays(fromIso: string, nowMs: number): number {
  return Math.floor((nowMs - Date.parse(fromIso)) / DAY_MS);
}

export class ProjectTracker {
  private state: ProjectState;
  private seq = 0;
  constructor(name: string, goal: string, now = new Date().toISOString(), id?: string) {
    const at = iso(now, "createdAt");
    this.state = {
      id: id ? text(id, "项目 id") : `proj_${Date.parse(at).toString(36)}`,
      name: text(name, "项目名"), goal: text(goal, "项目目标"),
      status: "active", createdAt: at, updatedAt: at, lastProgressAt: null,
      decisions: [], risks: [], blockers: [], commitments: [], progress: [],
    };
  }
  private nextId(prefix: string): string { this.seq += 1; return `${prefix}${this.seq}`; }
  private touch(at: string): void { this.state.updatedAt = at; }
  private cap(list: unknown[], what: string): void {
    if (list.length >= MAX_PROJECT_ITEMS)
      throw new ProjectStateError(`${what} 超过 ${MAX_PROJECT_ITEMS} 条上限，先清理再加`);
  }

  addDecision(decision: string, opts: { rationale?: string | null; supersedes?: string; now?: string } = {}): ProjectDecision {
    this.cap(this.state.decisions, "决策");
    const at = iso(opts.now ?? new Date().toISOString(), "决策时间");
    const entry: ProjectDecision = {
      id: this.nextId("d"), text: text(decision, "决策"),
      rationale: optText(opts.rationale, "决策理由"), at,
      status: "active", supersededBy: null,
    };
    if (opts.supersedes) {
      const old = this.state.decisions.find((d) => d.id === opts.supersedes);
      if (!old) throw new ProjectStateError(`找不到要替代的决策 ${opts.supersedes}`);
      if (old.status !== "active") throw new ProjectStateError(`决策 ${old.id} 已被替代，不能再替代`);
      old.status = "superseded"; old.supersededBy = entry.id;
    }
    this.state.decisions.push(entry); this.touch(at);
    return entry;
  }
  addRisk(risk: string, severity: RiskSeverity = "medium", now?: string): ProjectRisk {
    this.cap(this.state.risks, "风险");
    const at = iso(now ?? new Date().toISOString(), "风险时间");
    const entry: ProjectRisk = {
      id: this.nextId("r"), text: text(risk, "风险"),
      severity: oneOf(severity, ["low", "medium", "high"] as const, "风险等级"),
      status: "open", at, updatedAt: at,
    };
    this.state.risks.push(entry); this.touch(at);
    return entry;
  }
  setRiskStatus(id: string, status: RiskStatus, now?: string): ProjectRisk {
    const risk = this.state.risks.find((r) => r.id === id);
    if (!risk) throw new ProjectStateError(`找不到风险 ${id}`);
    risk.status = oneOf(status, ["open", "mitigated", "closed"] as const, "风险状态");
    risk.updatedAt = iso(now ?? new Date().toISOString(), "更新时间");
    this.touch(risk.updatedAt);
    return risk;
  }
  addBlocker(blocker: string, opts: { owner?: string | null; now?: string } = {}): ProjectBlocker {
    this.cap(this.state.blockers, "卡点");
    const at = iso(opts.now ?? new Date().toISOString(), "卡点时间");
    const entry: ProjectBlocker = {
      id: this.nextId("b"), text: text(blocker, "卡点"),
      owner: optText(opts.owner, "卡点负责人"), since: at,
      status: "open", resolvedAt: null,
    };
    this.state.blockers.push(entry); this.touch(at);
    return entry;
  }
  resolveBlocker(id: string, now?: string): ProjectBlocker {
    const blocker = this.state.blockers.find((b) => b.id === id);
    if (!blocker) throw new ProjectStateError(`找不到卡点 ${id}`);
    if (blocker.status !== "open") throw new ProjectStateError(`卡点 ${id} 已解决`);
    blocker.status = "resolved";
    blocker.resolvedAt = iso(now ?? new Date().toISOString(), "解决时间");
    this.touch(blocker.resolvedAt);
    return blocker;
  }
  addCommitment(commitment: string, dueAt: string, opts: { owner?: string | null; now?: string } = {}): ProjectCommitment {
    this.cap(this.state.commitments, "承诺");
    const at = iso(opts.now ?? new Date().toISOString(), "承诺时间");
    const entry: ProjectCommitment = {
      id: this.nextId("c"), text: text(commitment, "承诺"),
      owner: optText(opts.owner, "承诺负责人"), dueAt: iso(dueAt, "承诺截止"),
      status: "open", doneAt: null,
    };
    this.state.commitments.push(entry); this.touch(at);
    return entry;
  }
  settleCommitment(id: string, status: "done" | "dropped", now?: string): ProjectCommitment {
    const c = this.state.commitments.find((x) => x.id === id);
    if (!c) throw new ProjectStateError(`找不到承诺 ${id}`);
    if (c.status !== "open") throw new ProjectStateError(`承诺 ${id} 已${c.status === "done" ? "完成" : "放弃"}`);
    c.status = status;
    c.doneAt = iso(now ?? new Date().toISOString(), "结算时间");
    this.touch(c.doneAt);
    return c;
  }
  recordProgress(note: string, now?: string): void {
    if (this.state.progress.length >= MAX_PROJECT_PROGRESS)
      throw new ProjectStateError(`进展记录超过 ${MAX_PROJECT_PROGRESS} 条上限，先导出归档`);
    const at = iso(now ?? new Date().toISOString(), "进展时间");
    this.state.progress.push({ at, text: text(note, "进展") });
    this.state.lastProgressAt = at; this.touch(at);
  }
  setStatus(status: ProjectStatus, now?: string): void {
    this.state.status = oneOf(status, ["active", "paused", "completed", "cancelled"] as const, "项目状态");
    this.touch(iso(now ?? new Date().toISOString(), "状态时间"));
  }
  toState(): ProjectState { return structuredClone(this.state); }
  static fromState(raw: unknown): ProjectTracker {
    const s = validateProjectState(raw);
    const tracker = new ProjectTracker(s.name, s.goal, s.createdAt, s.id);
    tracker.state = s;
    tracker.seq = Math.max(0, ...[...s.decisions, ...s.risks, ...s.blockers, ...s.commitments]
      .map((x) => Number.parseInt(x.id.slice(1), 10) || 0));
    return tracker;
  }
}

function listOf(raw: Record<string, unknown>, field: string): Record<string, unknown>[] {
  const v = raw[field];
  if (!Array.isArray(v)) throw new ProjectStateError(`${field} 必须是数组`);
  if (v.length > MAX_PROJECT_ITEMS && field !== "progress")
    throw new ProjectStateError(`${field} 超过 ${MAX_PROJECT_ITEMS} 条上限`);
  if (field === "progress" && v.length > MAX_PROJECT_PROGRESS)
    throw new ProjectStateError(`progress 超过 ${MAX_PROJECT_PROGRESS} 条上限`);
  return v.map((x) => {
    if (!x || typeof x !== "object") throw new ProjectStateError(`${field} 条目必须是对象`);
    return x as Record<string, unknown>;
  });
}

export function validateProjectState(raw: unknown): ProjectState {
  if (!raw || typeof raw !== "object") throw new ProjectStateError("项目状态必须是对象");
  const r = raw as Record<string, unknown>;
  const state: ProjectState = {
    id: text(r["id"], "项目 id"), name: text(r["name"], "项目名"),
    goal: text(r["goal"], "项目目标"),
    status: oneOf(r["status"], ["active", "paused", "completed", "cancelled"] as const, "项目状态"),
    createdAt: iso(r["createdAt"], "createdAt"), updatedAt: iso(r["updatedAt"], "updatedAt"),
    lastProgressAt: r["lastProgressAt"] == null ? null : iso(r["lastProgressAt"], "lastProgressAt"),
    decisions: listOf(r, "decisions").map((d) => ({
      id: text(d["id"], "决策 id"), text: text(d["text"], "决策"),
      rationale: optText(d["rationale"], "决策理由"), at: iso(d["at"], "决策时间"),
      status: oneOf(d["status"], ["active", "superseded"] as const, "决策状态"),
      supersededBy: optText(d["supersededBy"], "supersededBy"),
    })),
    risks: listOf(r, "risks").map((x) => ({
      id: text(x["id"], "风险 id"), text: text(x["text"], "风险"),
      severity: oneOf(x["severity"], ["low", "medium", "high"] as const, "风险等级"),
      status: oneOf(x["status"], ["open", "mitigated", "closed"] as const, "风险状态"),
      at: iso(x["at"], "风险时间"), updatedAt: iso(x["updatedAt"], "风险更新时间"),
    })),
    blockers: listOf(r, "blockers").map((x) => ({
      id: text(x["id"], "卡点 id"), text: text(x["text"], "卡点"),
      owner: optText(x["owner"], "卡点负责人"), since: iso(x["since"], "卡点时间"),
      status: oneOf(x["status"], ["open", "resolved"] as const, "卡点状态"),
      resolvedAt: x["resolvedAt"] == null ? null : iso(x["resolvedAt"], "解决时间"),
    })),
    commitments: listOf(r, "commitments").map((x) => ({
      id: text(x["id"], "承诺 id"), text: text(x["text"], "承诺"),
      owner: optText(x["owner"], "承诺负责人"), dueAt: iso(x["dueAt"], "承诺截止"),
      status: oneOf(x["status"], ["open", "done", "dropped"] as const, "承诺状态"),
      doneAt: x["doneAt"] == null ? null : iso(x["doneAt"], "结算时间"),
    })),
    progress: listOf(r, "progress").map((x) => ({
      at: iso(x["at"], "进展时间"), text: text(x["text"], "进展"),
    })),
  };
  const ids = [...state.decisions, ...state.risks, ...state.blockers, ...state.commitments].map((x) => x.id);
  if (new Set(ids).size !== ids.length) throw new ProjectStateError("项目条目 id 重复");
  return state;
}

/** 卡住检测：只对 active 项目判；paused/completed/cancelled 明示不判
 *  （暂停是人定的，不冒充卡住）。阈值 staleDays 默认 7 天。 */
export function detectStuck(
  state: ProjectState, now = new Date().toISOString(),
  opts: { staleDays?: number } = {},
): StuckFinding[] {
  if (state.status !== "active") return [];
  const staleDays = opts.staleDays ?? DEFAULT_STALE_DAYS;
  if (!Number.isFinite(staleDays) || staleDays < 0)
    throw new ProjectStateError("staleDays 必须是非负数");
  const nowMs = Date.parse(iso(now, "now"));
  const findings: StuckFinding[] = [];
  if (!state.lastProgressAt) {
    const age = ageDays(state.createdAt, nowMs);
    if (age >= staleDays)
      findings.push({ kind: "no_progress", refId: null, ageDays: age,
        detail: `项目已建 ${age} 天仍无任何进展记录` });
  } else {
    const age = ageDays(state.lastProgressAt, nowMs);
    if (age >= staleDays)
      findings.push({ kind: "stale", refId: null, ageDays: age,
        detail: `已 ${age} 天无进展（阈值 ${staleDays} 天）` });
  }
  for (const c of state.commitments) {
    if (c.status === "open" && Date.parse(c.dueAt) < nowMs) {
      const age = ageDays(c.dueAt, nowMs);
      findings.push({ kind: "commitment_overdue", refId: c.id, ageDays: age,
        detail: `承诺「${c.text}」已超期 ${age} 天（截止 ${c.dueAt.slice(0, 10)}${c.owner ? `，负责人 ${c.owner}` : ""}）` });
    }
  }
  for (const b of state.blockers) {
    if (b.status === "open" && ageDays(b.since, nowMs) >= staleDays) {
      const age = ageDays(b.since, nowMs);
      findings.push({ kind: "blocker_open_long", refId: b.id, ageDays: age,
        detail: `卡点「${b.text}」已开 ${age} 天未解决${b.owner ? `（负责人 ${b.owner}）` : ""}` });
    }
  }
  for (const r of state.risks) {
    if (r.status === "open" && r.severity === "high" && ageDays(r.at, nowMs) >= staleDays) {
      const age = ageDays(r.at, nowMs);
      findings.push({ kind: "risk_high_open", refId: r.id, ageDays: age,
        detail: `高风险「${r.text}」已开 ${age} 天未缓解` });
    }
  }
  return findings.sort((a, b) => b.ageDays - a.ageDays);
}

export function summarizeProject(
  state: ProjectState, now = new Date().toISOString(),
  opts: { staleDays?: number } = {},
): ProjectSummary {
  const nowMs = Date.parse(iso(now, "now"));
  const openCommitments = state.commitments.filter((c) => c.status === "open");
  const overdue = openCommitments.filter((c) => Date.parse(c.dueAt) < nowMs).length;
  const stuck = detectStuck(state, now, opts);
  const openBlockers = state.blockers.filter((b) => b.status === "open").length;
  const highRisks = state.risks.filter((r) => r.status === "open" && r.severity === "high").length;
  // 健康口径（确定性、写死）：终态 done、暂停 paused；有卡住发现
  // stuck；否则有未决卡点/高风险/超期承诺 at_risk；其余 on_track。
  const health: ProjectHealth =
    state.status === "completed" || state.status === "cancelled" ? "done"
    : state.status === "paused" ? "paused"
    : stuck.length > 0 ? "stuck"
    : openBlockers > 0 || highRisks > 0 || overdue > 0 ? "at_risk"
    : "on_track";
  return {
    id: state.id, name: state.name, status: state.status, health,
    openRisks: state.risks.filter((r) => r.status === "open").length,
    highRisks, openBlockers,
    openCommitments: openCommitments.length, overdueCommitments: overdue,
    nextDueAt: openCommitments.map((c) => c.dueAt).sort()[0] ?? null,
    lastProgressAt: state.lastProgressAt,
    activeDecisions: state.decisions.filter((d) => d.status === "active").length,
    stuck,
  };
}

/** 从 goal.ts 目标对象形状（结构化入参，不 import）派生项目状态：
 *  清单已验证项记为进展，未通过项记为卡点；不编决策/风险/承诺。 */
export function projectFromGoal(goal: {
  id: string; statement: string; status: string;
  createdAt: string; updatedAt: string;
  checklist: Array<{ title: string; status: string; updatedAt: string }>;
}): ProjectState {
  const tracker = new ProjectTracker(goal.statement.slice(0, 80), goal.statement, goal.createdAt, goal.id);
  for (const item of goal.checklist) {
    if (item.status === "verified") tracker.recordProgress(`清单已验证：${item.title}`, item.updatedAt);
    else if (item.status === "failed") tracker.addBlocker(`清单未通过：${item.title}`, { now: item.updatedAt });
  }
  if (goal.status === "paused" || goal.status === "completed" || goal.status === "cancelled")
    tracker.setStatus(goal.status, goal.updatedAt);
  return tracker.toState();
}

const HEALTH_LABEL: Record<ProjectHealth, string> = {
  on_track: "正常推进", at_risk: "有风险", stuck: "已卡住", paused: "已暂停", done: "已结束",
};

export function exportProjectSummary(
  states: ProjectState[], now = new Date().toISOString(),
  opts: { staleDays?: number } = {},
): string {
  const lines: string[] = [`# 项目状态汇总（${iso(now, "now").slice(0, 10)}）`, ""];
  if (states.length === 0) lines.push("（无项目）", "");
  for (const state of states) {
    const s = summarizeProject(state, now, opts);
    lines.push(`## ${state.name}（${HEALTH_LABEL[s.health]}）`, "", `目标：${state.goal}`, "");
    lines.push(`- 状态：${state.status}；最近进展：${state.lastProgressAt?.slice(0, 10) ?? "无"}` +
      `；未决承诺 ${s.openCommitments}（超期 ${s.overdueCommitments}）` +
      `；下一截止：${s.nextDueAt?.slice(0, 10) ?? "无"}`);
    lines.push("", "### 卡住检测", "");
    if (s.stuck.length === 0) lines.push("- 无");
    for (const f of s.stuck) lines.push(`- ${f.detail}`);
    lines.push("", "### 决策", "");
    if (state.decisions.length === 0) lines.push("- 无");
    for (const d of state.decisions)
      lines.push(`- [${d.at.slice(0, 10)}] ${d.text}${d.rationale ? `（理由：${d.rationale}）` : ""}` +
        `${d.status === "superseded" ? `（已被 ${d.supersededBy} 替代）` : ""}`);
    lines.push("", "### 风险", "");
    const risks = state.risks.filter((r) => r.status !== "closed");
    if (risks.length === 0) lines.push("- 无");
    for (const r of risks) lines.push(`- [${r.severity}/${r.status}] ${r.text}`);
    lines.push("", "### 卡点", "");
    const blockers = state.blockers.filter((b) => b.status === "open");
    if (blockers.length === 0) lines.push("- 无");
    for (const b of blockers)
      lines.push(`- ${b.text}（自 ${b.since.slice(0, 10)}${b.owner ? `，负责人 ${b.owner}` : ""}）`);
    lines.push("", "### 承诺", "");
    const open = state.commitments.filter((c) => c.status === "open");
    if (open.length === 0) lines.push("- 无");
    for (const c of open)
      lines.push(`- ${c.text}（截止 ${c.dueAt.slice(0, 10)}${Date.parse(c.dueAt) < Date.parse(now) ? "，已超期" : ""}` +
        `${c.owner ? `，负责人 ${c.owner}` : ""}）`);
    lines.push("", "### 近期进展", "");
    const recent = state.progress.slice(-5);
    if (recent.length === 0) lines.push("- 无");
    for (const p of recent) lines.push(`- [${p.at.slice(0, 10)}] ${p.text}`);
    lines.push("");
  }
  return lines.join("\n");
}
