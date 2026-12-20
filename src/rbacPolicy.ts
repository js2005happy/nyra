// src/rbacPolicy.ts — 第 140 批：多租户 RBAC 矩阵/审批策略/工作流断点调试结构。
// 审计：orgs.ts 只有 admin/member/viewer × read/write/manage 粗动作
// （canOrg），无资源级权限矩阵、无角色授予防提权校验；审批只有工具级
// 规则（approvalRules）与工作流 approve 节点，无金额/风险分级「须谁批」
// 策略；workflow 有 interrupt 人机回环，无断点/单步调试状态结构。
// 本模块为零依赖叶模块，只做判定与状态结构：不接网关/CLI/运行器，
// 不假装组织级多租户已通（接线残余登记 governance）。

export class RbacPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RbacPolicyError";
  }
}

// ---------- 角色权限矩阵 ----------

/** 角色（含机主伪身份 owner，口径同 orgs.ORG_OWNER_IDENTITY）。 */
export type PolicyRole = "viewer" | "member" | "admin" | "owner";
export const POLICY_ROLES: readonly PolicyRole[] = ["viewer", "member", "admin", "owner"];
const ROLE_RANK: Record<PolicyRole, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };

export type PolicyResource =
  | "org" | "members" | "bots" | "memory" | "tasks"
  | "workflows" | "billing" | "settings" | "audit" | "plugins";
export const POLICY_RESOURCES: readonly PolicyResource[] = [
  "org", "members", "bots", "memory", "tasks",
  "workflows", "billing", "settings", "audit", "plugins",
];

export type PolicyAction = "read" | "write" | "execute" | "approve" | "manage";
export const POLICY_ACTIONS: readonly PolicyAction[] = ["read", "write", "execute", "approve", "manage"];

export type PermissionMatrix = Record<PolicyRole, Partial<Record<PolicyResource, readonly PolicyAction[]>>>;

/**
 * 默认矩阵：viewer 全只读（billing/audit 除外，连读都不给）；
 * member 可读写业务资源、可执行工作流/任务，不碰成员/账单/设置/插件管理；
 * admin 全资源全动作（billing 只读+审批，付款仍机主）；
 * owner 全有。单调性 viewer⊆member⊆admin⊆owner 由 validate 守卫钉住。
 */
const DEFAULT_MATRIX_RAW: PermissionMatrix = {
  viewer: {
    org: ["read"], members: ["read"], bots: ["read"], memory: ["read"],
    tasks: ["read"], workflows: ["read"], settings: ["read"], plugins: ["read"],
  },
  member: {
    org: ["read"], members: ["read"], bots: ["read", "write"],
    memory: ["read", "write"], tasks: ["read", "write", "execute"],
    workflows: ["read", "write", "execute"], settings: ["read"],
    audit: ["read"], plugins: ["read"],
  },
  admin: {
    org: ["read", "write", "manage"], members: ["read", "write", "manage"],
    bots: ["read", "write", "execute", "approve", "manage"],
    memory: ["read", "write", "approve", "manage"],
    tasks: ["read", "write", "execute", "approve", "manage"],
    workflows: ["read", "write", "execute", "approve", "manage"],
    billing: ["read", "approve"], settings: ["read", "write", "manage"],
    audit: ["read", "manage"], plugins: ["read", "write", "approve", "manage"],
  },
  owner: Object.fromEntries(
    POLICY_RESOURCES.map((r) => [r, [...POLICY_ACTIONS]]),
  ) as Record<PolicyResource, PolicyAction[]>,
};
export const DEFAULT_PERMISSION_MATRIX: PermissionMatrix = Object.freeze(DEFAULT_MATRIX_RAW);

function isRole(v: unknown): v is PolicyRole {
  return typeof v === "string" && (POLICY_ROLES as readonly string[]).includes(v);
}
function isResource(v: unknown): v is PolicyResource {
  return typeof v === "string" && (POLICY_RESOURCES as readonly string[]).includes(v);
}
function isAction(v: unknown): v is PolicyAction {
  return typeof v === "string" && (POLICY_ACTIONS as readonly string[]).includes(v);
}

/** 角色对资源能做的动作（矩阵没写即无，不默认放行）。 */
export function allowedActions(
  role: PolicyRole, resource: PolicyResource,
  matrix: PermissionMatrix = DEFAULT_PERMISSION_MATRIX,
): readonly PolicyAction[] {
  return matrix[role]?.[resource] ?? [];
}

export interface PermissionDecision { allowed: boolean; reason: string }

/** 单点判定：未知角色/资源/动作一律拒绝并明示，不抛错不放行。 */
export function canDo(
  role: unknown, resource: unknown, action: unknown,
  matrix: PermissionMatrix = DEFAULT_PERMISSION_MATRIX,
): PermissionDecision {
  if (!isRole(role)) return { allowed: false, reason: `未知角色 ${String(role)}，拒绝` };
  if (!isResource(resource)) return { allowed: false, reason: `未知资源 ${String(resource)}，拒绝` };
  if (!isAction(action)) return { allowed: false, reason: `未知动作 ${String(action)}，拒绝` };
  const ok = allowedActions(role, resource, matrix).includes(action);
  return ok
    ? { allowed: true, reason: `${role} 可对 ${resource} 做 ${action}` }
    : { allowed: false, reason: `${role} 不可对 ${resource} 做 ${action}` };
}

/**
 * 矩阵校验：未知角色/资源/动作、重复动作、单调性破坏
 * （低角色有而高角色没有）、manage/approve 不含 read 的怪矩阵，
 * 全部逐条报问题；空数组才算合格。
 */
export function validatePermissionMatrix(matrix: unknown): string[] {
  const problems: string[] = [];
  if (!matrix || typeof matrix !== "object" || Array.isArray(matrix)) return ["矩阵不是对象"];
  const m = matrix as Record<string, unknown>;
  for (const role of Object.keys(m)) {
    if (!isRole(role)) { problems.push(`未知角色 ${role}`); continue; }
    const per = m[role];
    if (!per || typeof per !== "object" || Array.isArray(per)) {
      problems.push(`${role} 的资源表不是对象`); continue;
    }
    for (const [resource, actions] of Object.entries(per as Record<string, unknown>)) {
      if (!isResource(resource)) { problems.push(`${role} 有未知资源 ${resource}`); continue; }
      if (!Array.isArray(actions)) { problems.push(`${role}/${resource} 动作不是数组`); continue; }
      const seen = new Set<string>();
      for (const a of actions) {
        if (!isAction(a)) problems.push(`${role}/${resource} 有未知动作 ${String(a)}`);
        else if (seen.has(a)) problems.push(`${role}/${resource} 动作 ${a} 重复`);
        seen.add(String(a));
      }
      if ((seen.has("manage") || seen.has("approve")) && !seen.has("read")) {
        problems.push(`${role}/${resource} 能 manage/approve 却不能 read，矩阵不一致`);
      }
    }
  }
  for (let i = 0; i + 1 < POLICY_ROLES.length; i++) {
    const lo = POLICY_ROLES[i]!, hi = POLICY_ROLES[i + 1]!;
    for (const resource of POLICY_RESOURCES) {
      for (const a of allowedActions(lo, resource, m as PermissionMatrix)) {
        if (!allowedActions(hi, resource, m as PermissionMatrix).includes(a)) {
          problems.push(`单调性破坏：${lo} 能对 ${resource} 做 ${a}，${hi} 反而不能`);
        }
      }
    }
  }
  return problems;
}

/**
 * 角色授予防提权：操作者须有 members/manage，且授予的角色不得高于
 * 操作者自身；admin 只能授 member/viewer（授 admin 须 owner），
 * owner 伪身份不可授予任何人。
 */
export function validateRoleAssignment(actorRole: unknown, targetRole: unknown): PermissionDecision {
  if (!isRole(actorRole)) return { allowed: false, reason: `未知操作者角色 ${String(actorRole)}，拒绝` };
  if (!isRole(targetRole)) return { allowed: false, reason: `未知目标角色 ${String(targetRole)}，拒绝` };
  if (targetRole === "owner") return { allowed: false, reason: "owner 是机主伪身份，不可授予" };
  if (!canDo(actorRole, "members", "manage").allowed) {
    return { allowed: false, reason: `${actorRole} 无 members/manage，不能授予角色` };
  }
  if (ROLE_RANK[targetRole] >= ROLE_RANK[actorRole] && actorRole !== "owner") {
    return { allowed: false, reason: `${actorRole} 不能授予不低于自身的 ${targetRole}（防提权）` };
  }
  return { allowed: true, reason: `${actorRole} 可授予 ${targetRole}` };
}

/**
 * 租户边界：资源所属组织与操作者组织不一致即拒绝（admin 也不例外）；
 * 只有机主 owner 可跨租户，且须显式给出目标组织（不默认全通）。
 */
export function checkTenantAccess(input: {
  actorRole: unknown; actorOrgId: string | null; resourceOrgId: string | null;
}): PermissionDecision {
  const { actorRole, actorOrgId, resourceOrgId } = input;
  if (!isRole(actorRole)) return { allowed: false, reason: `未知角色 ${String(actorRole)}，拒绝` };
  if (!resourceOrgId) return { allowed: false, reason: "资源无组织归属，拒绝（不默认共享）" };
  if (actorRole === "owner") return { allowed: true, reason: "机主可跨租户访问" };
  if (!actorOrgId) return { allowed: false, reason: "操作者无组织归属，拒绝" };
  return actorOrgId === resourceOrgId
    ? { allowed: true, reason: "同租户" }
    : { allowed: false, reason: `跨租户拒绝：操作者属 ${actorOrgId}，资源属 ${resourceOrgId}` };
}

// ---------- 审批策略（金额/风险分级） ----------

export type RiskTier = "low" | "medium" | "high" | "critical";
export const RISK_TIERS: readonly RiskTier[] = ["low", "medium", "high", "critical"];

export interface ApprovalPolicyRule {
  /** 金额下限（USD，含）；null 表示不看金额只看风险。 */
  minAmountUsd: number | null;
  risk: RiskTier;
  approverRole: PolicyRole;
  quorum: number;
  selfApproveAllowed: boolean;
}

/**
 * 默认分级（取命中的最高要求）：critical 须 owner；high 须 admin 双人；
 * 金额 ≥1000 须 owner，≥100 须 admin，≥10 须 member；medium 须 member。
 * 自批只在 low 且小额时允许。
 */
export const DEFAULT_APPROVAL_RULES: readonly ApprovalPolicyRule[] = Object.freeze([
  { minAmountUsd: null, risk: "critical", approverRole: "owner", quorum: 1, selfApproveAllowed: false },
  { minAmountUsd: null, risk: "high", approverRole: "admin", quorum: 2, selfApproveAllowed: false },
  { minAmountUsd: 1000, risk: "low", approverRole: "owner", quorum: 1, selfApproveAllowed: false },
  { minAmountUsd: 100, risk: "low", approverRole: "admin", quorum: 1, selfApproveAllowed: false },
  { minAmountUsd: 10, risk: "low", approverRole: "member", quorum: 1, selfApproveAllowed: false },
  { minAmountUsd: null, risk: "medium", approverRole: "member", quorum: 1, selfApproveAllowed: false },
]);

export interface ApprovalRequirement {
  required: boolean;
  approverRole: PolicyRole | null;
  quorum: number;
  selfApproveAllowed: boolean;
  reason: string;
}

/**
 * 判定一笔动作须谁批。amountUsd=null 表示金额未知：涉及花钱的动作
 * （spends=true）按未知不等于零处理，至少 admin 批；不花钱且 low 才免批。
 */
export function evaluateApproval(input: {
  amountUsd: number | null;
  risk: RiskTier;
  spends?: boolean;
  rules?: readonly ApprovalPolicyRule[];
}): ApprovalRequirement {
  const { amountUsd, risk } = input;
  if (!(RISK_TIERS as readonly string[]).includes(risk)) {
    throw new RbacPolicyError(`未知风险等级 ${String(risk)}`);
  }
  if (amountUsd !== null && (!Number.isFinite(amountUsd) || amountUsd < 0)) {
    throw new RbacPolicyError("amountUsd 须为非负有限数或 null（未知）");
  }
  const rules = input.rules ?? DEFAULT_APPROVAL_RULES;
  const riskRank = RISK_TIERS.indexOf(risk);
  let best: ApprovalPolicyRule | null = null;
  for (const rule of rules) {
    const riskHit = RISK_TIERS.indexOf(rule.risk) <= riskRank
      && (rule.minAmountUsd === null || (amountUsd !== null && amountUsd >= rule.minAmountUsd));
    if (!riskHit) continue;
    if (!best
      || ROLE_RANK[rule.approverRole] > ROLE_RANK[best.approverRole]
      || (ROLE_RANK[rule.approverRole] === ROLE_RANK[best.approverRole] && rule.quorum > best.quorum)) {
      best = rule;
    }
  }
  if (amountUsd === null && input.spends && (!best || ROLE_RANK[best.approverRole] < ROLE_RANK.admin)) {
    return {
      required: true, approverRole: "admin", quorum: 1, selfApproveAllowed: false,
      reason: "金额未知且涉及花钱，未知不等于零，至少 admin 批",
    };
  }
  if (!best) {
    return {
      required: false, approverRole: null, quorum: 0, selfApproveAllowed: true,
      reason: "low 风险小额，免批",
    };
  }
  return {
    required: true, approverRole: best.approverRole, quorum: best.quorum,
    selfApproveAllowed: best.selfApproveAllowed,
    reason: `风险 ${risk}${amountUsd === null ? "、金额未知" : `、金额 $${amountUsd}`}，须 ${best.approverRole} 批（${best.quorum} 人）`,
  };
}

/** 校验一组审批决定是否满足要求：人数去重、角色达标、自批口径。 */
export function validateApprovals(
  req: ApprovalRequirement,
  requesterId: string,
  approvers: readonly { id: string; role: unknown }[],
): PermissionDecision {
  if (!req.required) return { allowed: true, reason: "免批" };
  const seen = new Set<string>();
  let qualified = 0;
  for (const a of approvers) {
    if (seen.has(a.id)) continue;
    seen.add(a.id);
    if (a.id === requesterId && !req.selfApproveAllowed) continue;
    if (!isRole(a.role)) continue;
    if (req.approverRole && ROLE_RANK[a.role] >= ROLE_RANK[req.approverRole]) qualified++;
  }
  return qualified >= req.quorum
    ? { allowed: true, reason: `合格审批 ${qualified}/${req.quorum}` }
    : { allowed: false, reason: `合格审批不足：${qualified}/${req.quorum}（须 ${req.approverRole} 级${req.selfApproveAllowed ? "" : "、不可自批"}）` };
}

// ---------- 工作流断点/单步调试状态 ----------

export type DebugMode = "running" | "stepping" | "paused" | "done" | "failed";
export type DebugStepStatus = "pending" | "running" | "paused" | "done" | "failed" | "skipped";

export interface WorkflowDebugState {
  stepIds: string[];
  breakpoints: string[];
  mode: DebugMode;
  /** 当前停住/将执行的步骤下标；done/failed 时为 -1。 */
  cursor: number;
  statuses: Record<string, DebugStepStatus>;
  /** 每步断点命中次数。 */
  hits: Record<string, number>;
}

const MAX_DEBUG_STEPS = 500;

/** 建调试状态：步骤 id 不重复、断点须是已有步骤，非法明示抛错。 */
export function createWorkflowDebug(stepIds: readonly string[], breakpoints: readonly string[] = []): WorkflowDebugState {
  if (stepIds.length === 0) throw new RbacPolicyError("调试步骤不能为空");
  if (stepIds.length > MAX_DEBUG_STEPS) throw new RbacPolicyError(`调试步骤超上限 ${MAX_DEBUG_STEPS}`);
  const seen = new Set<string>();
  for (const id of stepIds) {
    if (!id || typeof id !== "string") throw new RbacPolicyError("步骤 id 须为非空字符串");
    if (seen.has(id)) throw new RbacPolicyError(`步骤 id 重复：${id}`);
    seen.add(id);
  }
  for (const bp of breakpoints) {
    if (!seen.has(bp)) throw new RbacPolicyError(`断点 ${bp} 不是已有步骤`);
  }
  return {
    stepIds: [...stepIds],
    breakpoints: [...new Set(breakpoints)],
    mode: "paused",
    cursor: 0,
    statuses: Object.fromEntries(stepIds.map((id) => [id, "pending" as DebugStepStatus])),
    hits: {},
  };
}

/** 执行某步前是否应停：断点命中（非单步放行时）或 stepping 模式每步停。 */
export function shouldPauseBefore(state: WorkflowDebugState, stepId: string): boolean {
  if (state.mode === "done" || state.mode === "failed") return false;
  if (state.mode === "stepping") return true;
  return state.breakpoints.includes(stepId);
}

export type DebugEvent =
  | { type: "continue" }
  | { type: "step_once" }
  | { type: "pause" }
  | { type: "step_done"; stepId: string; status: "done" | "failed" | "skipped" }
  | { type: "toggle_breakpoint"; stepId: string };

/**
 * 调试状态机（纯函数，返回新状态不改入参）：
 * paused --continue--> running（跑到下一断点由 shouldPauseBefore 判定，
 * 命中时调用方发 pause 并记 hits）；paused --step_once--> stepping
 * （只放行当前一步，step_done 后自动回 paused 停在下一步）；
 * step_done failed -> failed 终态；全部 done/skipped -> done。
 * 非法转移（终态再 continue、非当前步 step_done）明示抛错。
 */
export function advanceDebug(state: WorkflowDebugState, event: DebugEvent): WorkflowDebugState {
  const next: WorkflowDebugState = {
    ...state,
    breakpoints: [...state.breakpoints],
    statuses: { ...state.statuses },
    hits: { ...state.hits },
  };
  if (event.type === "toggle_breakpoint") {
    if (!next.stepIds.includes(event.stepId)) throw new RbacPolicyError(`断点 ${event.stepId} 不是已有步骤`);
    next.breakpoints = next.breakpoints.includes(event.stepId)
      ? next.breakpoints.filter((b) => b !== event.stepId)
      : [...next.breakpoints, event.stepId];
    return next;
  }
  if (next.mode === "done" || next.mode === "failed") {
    throw new RbacPolicyError(`调试已终态（${next.mode}），不可再 ${event.type}`);
  }
  switch (event.type) {
    case "continue":
      next.mode = "running";
      return next;
    case "step_once":
      if (next.mode !== "paused") throw new RbacPolicyError("只有 paused 时可单步");
      next.mode = "stepping";
      return next;
    case "pause": {
      next.mode = "paused";
      const cur = next.stepIds[next.cursor];
      if (cur && next.breakpoints.includes(cur)) next.hits[cur] = (next.hits[cur] ?? 0) + 1;
      if (cur && next.statuses[cur] === "pending") next.statuses[cur] = "paused";
      return next;
    }
    case "step_done": {
      const cur = next.stepIds[next.cursor];
      if (cur !== event.stepId) {
        throw new RbacPolicyError(`step_done 步骤 ${event.stepId} 不是当前步 ${cur ?? "(无)"}`);
      }
      next.statuses[event.stepId] = event.status;
      if (event.status === "failed") {
        next.mode = "failed";
        next.cursor = -1;
        return next;
      }
      next.cursor += 1;
      if (next.cursor >= next.stepIds.length) {
        next.mode = "done";
        next.cursor = -1;
        return next;
      }
      // 单步放行只走一步：走完自动停在下一步；running 则继续跑。
      if (next.mode === "stepping") next.mode = "paused";
      return next;
    }
  }
}

/** 状态往返校验：形状/游标/状态值/断点归属逐项查，坏状态明示抛错。 */
export function debugStateFromState(value: unknown): WorkflowDebugState {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new RbacPolicyError("调试状态不是对象");
  }
  const v = value as Record<string, unknown>;
  const stepIds = v["stepIds"];
  const breakpoints = v["breakpoints"];
  if (!Array.isArray(stepIds) || !Array.isArray(breakpoints)) {
    throw new RbacPolicyError("调试状态缺 stepIds/breakpoints 数组");
  }
  const state = createWorkflowDebug(
    stepIds as string[], breakpoints as string[],
  );
  const mode = v["mode"];
  if (!["running", "stepping", "paused", "done", "failed"].includes(mode as string)) {
    throw new RbacPolicyError(`调试状态 mode 非法：${String(mode)}`);
  }
  state.mode = mode as DebugMode;
  const cursor = v["cursor"];
  if (!Number.isInteger(cursor) || (cursor as number) < -1 || (cursor as number) >= state.stepIds.length) {
    throw new RbacPolicyError("调试状态 cursor 越界");
  }
  state.cursor = cursor as number;
  const statuses = v["statuses"];
  if (!statuses || typeof statuses !== "object" || Array.isArray(statuses)) {
    throw new RbacPolicyError("调试状态缺 statuses");
  }
  for (const [id, s] of Object.entries(statuses as Record<string, unknown>)) {
    if (!state.stepIds.includes(id)) throw new RbacPolicyError(`statuses 有未知步骤 ${id}`);
    if (!["pending", "running", "paused", "done", "failed", "skipped"].includes(s as string)) {
      throw new RbacPolicyError(`步骤 ${id} 状态非法：${String(s)}`);
    }
    state.statuses[id] = s as DebugStepStatus;
  }
  const hits = v["hits"];
  if (hits !== undefined) {
    if (!hits || typeof hits !== "object" || Array.isArray(hits)) {
      throw new RbacPolicyError("调试状态 hits 不是对象");
    }
    for (const [id, n] of Object.entries(hits as Record<string, unknown>)) {
      if (!state.stepIds.includes(id) || !Number.isInteger(n) || (n as number) < 0) {
        throw new RbacPolicyError(`hits 条目非法：${id}`);
      }
      state.hits[id] = n as number;
    }
  }
  return state;
}
