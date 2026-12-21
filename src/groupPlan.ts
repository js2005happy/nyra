// src/groupPlan.ts — G-P1-1：群组计划引擎 + 步骤 worktree 隔离 + 独立验收
// （借 Pi 的任务板思路：计划是步骤清单，每步有负责人与验收项；
// 步骤在隔离 worktree 里干活，验收独立于执行者）。
//
// 一条计划：{ 房间, 标题, 步骤[] }；每步：{ 标题, 负责人, 验收项[] }。
// - 步骤启动时建隔离 worktree（git worktree add -b nyra/plan/<计划>/<步>）：
//   主工作区一个字节都不动；工作目录不是 git 仓库时退化成空目录并在
//   步骤里记一笔 worktree: none（不静默假装隔离了）；
// - 每步的验收项落成一条缺口 29 交付契约（manual 检查项，启动时激活）：
//   验收结论只认契约，不认执行者自己说的“做完了”；
// - 步骤完成时先跑确定性检查（runDeterministicChecks：改动文件存在、
//   diff 摘要完整、证据齐全、草稿标未完成、UI 改动附 before 证据）：
//   确定性检查不过，步骤不能标完成；过了再逐项核验收项——全部通过才
//   算完成，有一项不过步骤即失败；
// - 账本 ~/.nyra/group-plans.json（原子写 0600）。
import { spawn, spawnSync } from "node:child_process";
import { renameRetrySync } from "./leafLock.ts";
import { copyCorruptIfUnchangedSync, fileFingerprintSync } from "./corruptBackup.ts";
import { existsSync, lstatSync, mkdirSync, openSync, closeSync, writeSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { resolveNyraHome } from "./memory.ts";
import { RunStore } from "./runs.ts";
import { activateContract, createContract, getContract, markContractItem } from "./contract.ts";
import { runDeterministicChecks, type VerifierCheck } from "./verifier.ts";
import { killProcessTree, killProcessTreeEscalating, registerTrackedProcessTree, treeSpawnOptions } from "./procTree.ts";

export const GROUP_PLANS_FILE = "group-plans.json";
export type PlanStepStatus = "pending" | "running" | "done" | "failed";
export type GroupPlanStatus = "draft" | "active" | "done" | "failed";

export interface PlanStepInput {
  title: string;
  assignee: string;
  acceptance: string[];
}

export interface PlanStep {
  id: string;
  title: string;
  assignee: string;
  acceptance: string[];
  status: PlanStepStatus;
  /** 隔离 worktree 路径（git 仓库时是 worktree，否则是空目录）；null = 未启动。 */
  worktree: string | null;
  /** worktree 的分支名（git 时才有）。 */
  worktree_branch: string | null;
  /** worktree 形态：git = 真 worktree；none = 空目录（非 git 仓库的退化）。 */
  worktree_kind: "git" | "none" | null;
  contract_id: string | null;
  started_at: string | null;
  finished_at: string | null;
  note: string | null;
}

export interface GroupPlan {
  id: string;
  room_id: string;
  title: string;
  workdir: string;
  steps: PlanStep[];
  status: GroupPlanStatus;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface GroupPlanStore {
  version: 1;
  plans: GroupPlan[];
}

export class GroupPlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GroupPlanError";
  }
}

export function groupPlansPath(home: string): string {
  return join(resolveNyraHome(home), GROUP_PLANS_FILE);
}

function nowIso(): string {
  return new Date().toISOString();
}

function newPlanId(): string {
  return `gplan_${randomBytes(6).toString("hex")}`;
}

function newStepId(): string {
  return `step_${randomBytes(4).toString("hex")}`;
}

function backupCorrupt(path: string, fp: string): void {
  try { copyCorruptIfUnchangedSync(path, `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp); } catch { /* ignore */ }
}

export function loadGroupPlans(home: string): GroupPlanStore {
  const path = groupPlansPath(home);
  if (!existsSync(path)) return { version: 1, plans: [] };
  if (lstatSync(path).isSymbolicLink()) throw new GroupPlanError("群组计划账本不能是符号链接");
  let raw: unknown;
  const fp = fileFingerprintSync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    backupCorrupt(path, fp);
    throw new GroupPlanError("群组计划账本损坏，已备份，请检查后恢复");
  }
  if (!raw || typeof raw !== "object" || (raw as GroupPlanStore).version !== 1 ||
    !Array.isArray((raw as GroupPlanStore).plans)) {
    backupCorrupt(path, fp);
    throw new GroupPlanError("群组计划账本格式无效，已备份");
  }
  return raw as GroupPlanStore;
}

export function saveGroupPlans(home: string, store: GroupPlanStore): void {
  const path = groupPlansPath(home);
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new GroupPlanError("群组计划账本不能是符号链接");
  const tmp = join(dirname(path), `.group-plans-${process.pid}-${Date.now()}`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(store, null, 2), null, "utf-8");
  } finally { closeSync(fd); }
  renameRetrySync(tmp, path);
  try { rmSync(tmp, { force: true }); } catch { /* already renamed */ }
}

function recordPlanEvent(home: string, type: string, fields: Record<string, unknown>): void {
  try {
    const store = new RunStore(join(resolveNyraHome(home), "runs"));
    const state = store.create(`群组计划：${type}`, "group-plan", process.cwd(), "readonly", 1, "running");
    store.appendEvent(state.run_id, type, fields);
    store.setStatus(state.run_id, "completed_unverified");
  } catch { /* 证据写失败不破坏计划本身 */ }
}

function validateStepInput(step: PlanStepInput, index: number): void {
  if (!step.title?.trim()) throw new GroupPlanError(`第 ${index + 1} 步要有标题`);
  if (step.title.trim().length > 200) throw new GroupPlanError(`第 ${index + 1} 步标题最多 200 字`);
  if (!step.assignee?.trim()) throw new GroupPlanError(`第 ${index + 1} 步要指定负责人`);
  if (!Array.isArray(step.acceptance) || !step.acceptance.length) {
    throw new GroupPlanError(`第 ${index + 1} 步至少要有一项验收（没验收项的步骤不进计划）`);
  }
  for (const a of step.acceptance) {
    if (typeof a !== "string" || !a.trim()) throw new GroupPlanError(`第 ${index + 1} 步的验收项不能为空`);
  }
}

/** 建计划：步骤至少 1 步，每步都要有负责人与验收项（没验收项不建）。 */
export function createGroupPlan(home: string, opts: {
  roomId: string;
  title: string;
  workdir: string;
  steps: PlanStepInput[];
  by?: string;
}): GroupPlan {
  if (!opts.roomId?.trim()) throw new GroupPlanError("计划要挂在一个群（room_id）上");
  if (!opts.title?.trim()) throw new GroupPlanError("计划要有标题");
  if (!Array.isArray(opts.steps) || !opts.steps.length) throw new GroupPlanError("计划至少要有一条步骤");
  opts.steps.forEach(validateStepInput);
  const plan: GroupPlan = {
    id: newPlanId(),
    room_id: opts.roomId.trim(),
    title: opts.title.trim(),
    workdir: opts.workdir,
    steps: opts.steps.map((s) => ({
      id: newStepId(),
      title: s.title.trim(),
      assignee: s.assignee.trim(),
      acceptance: s.acceptance.map((a) => a.trim()),
      status: "pending",
      worktree: null,
      worktree_branch: null,
      worktree_kind: null,
      contract_id: null,
      started_at: null,
      finished_at: null,
      note: null,
    })),
    status: "draft",
    created_by: opts.by ?? "owner",
    created_at: nowIso(),
    updated_at: nowIso(),
  };
  const store = loadGroupPlans(home);
  store.plans.push(plan);
  saveGroupPlans(home, store);
  recordPlanEvent(home, "group_plan_created", { plan: plan.id, room: plan.room_id, steps: plan.steps.length });
  return plan;
}

export function getGroupPlan(home: string, planId: string): GroupPlan | null {
  return loadGroupPlans(home).plans.find((p) => p.id === planId) ?? null;
}

export function listGroupPlans(home: string, roomId?: string): GroupPlan[] {
  const all = loadGroupPlans(home).plans;
  return roomId ? all.filter((p) => p.room_id === roomId) : all;
}

function findStep(plan: GroupPlan, stepId: string): PlanStep {
  const step = plan.steps.find((s) => s.id === stepId);
  if (!step) throw new GroupPlanError(`计划 ${plan.id} 里没有步骤 ${stepId}`);
  return step;
}

function derivePlanStatus(plan: GroupPlan): GroupPlanStatus {
  if (plan.steps.every((s) => s.status === "done")) return "done";
  if (plan.steps.some((s) => s.status === "failed") && plan.steps.every((s) => s.status === "done" || s.status === "failed")) return "failed";
  if (plan.steps.some((s) => s.status === "running" || s.status === "done" || s.status === "failed")) return "active";
  return "draft";
}

function savePlan(home: string, plan: GroupPlan): void {
  const store = loadGroupPlans(home);
  const idx = store.plans.findIndex((p) => p.id === plan.id);
  if (idx < 0) throw new GroupPlanError(`找不到计划 ${plan.id}`);
  plan.status = derivePlanStatus(plan);
  plan.updated_at = nowIso();
  store.plans[idx] = plan;
  saveGroupPlans(home, store);
}

/** 往计划里加一步（只能加在还没启动的步骤后面；已完成的计划不加）。 */
export function addPlanStep(home: string, planId: string, step: PlanStepInput): PlanStep {
  const plan = getGroupPlan(home, planId);
  if (!plan) throw new GroupPlanError(`没有这个计划：${planId}`);
  if (plan.status === "done" || plan.status === "failed") throw new GroupPlanError(`计划 ${planId} 已结束（${plan.status}），不能再加步骤`);
  validateStepInput(step, plan.steps.length);
  const created: PlanStep = {
    id: newStepId(),
    title: step.title.trim(),
    assignee: step.assignee.trim(),
    acceptance: step.acceptance.map((a) => a.trim()),
    status: "pending",
    worktree: null,
    worktree_branch: null,
    worktree_kind: null,
    contract_id: null,
    started_at: null,
    finished_at: null,
    note: null,
  };
  plan.steps.push(created);
  savePlan(home, plan);
  return created;
}

function stepWorkdir(home: string, planId: string, stepId: string): string {
  return join(resolveNyraHome(home), "group-plans", planId, "steps", stepId, "work");
}

// ---- 第 72 批：git 调用 async 化 + 超时（口径变化登记） ----
//
// 此前 startPlanStep 两处 spawnSync 且无超时，runGroupPlan 虽是 async
// 链、每步启动仍同步阻塞事件循环且 git 卡住无封顶。本批处置：
// - 新增 startPlanStepAsync（async spawn + POSIX 进程组 + 登记信号
//   转发，超时 TERM 整组→宽限 1 秒→KILL 整组，传裸 pid 防 git 先退
//   取消宽限放走忽略 TERM 的孙进程，同第 70 批 optimizer 口径；杀后
//   硬截止断管道），runGroupPlan 改走它。
// - 同步 startPlanStep 保留：导出同步契约（既有测试与同步调用方），
//   翻签名会让未 await 的调用方拿到 Promise 当步骤静默坏掉；同步版
//   只补超时封顶阻塞，超时仍只杀 git 本体、不杀树（登记未修）。
// - 超时口径变化：此前无超时，现探活 10 秒 / worktree add 120 秒
//   （大仓 checkout 留量）。超时按既有失败路径走（status=null：
//   探活超时记「不是 git 仓库」退化空目录、add 超时记创建失败退化
//   空目录，note 文案不变）。
// - 输出单流存储封顶 1MiB（超限截断存储、继续排空，不杀进程；
//   spawnSync 旧口径超限杀进程且 status=null，调用方只取前 200 字
//   进 note，截断不影响文案）。启动失败 status=null、输出为空，
//   同 spawnSync 旧口径。stdin 立即 EOF。
const GIT_PROBE_TIMEOUT_MS = 10_000;
const GIT_WORKTREE_ADD_TIMEOUT_MS = 120_000;
const GIT_KILL_GRACE_MS = 1000;
const GIT_MAX_OUTPUT_BYTES = 1024 * 1024;

interface GitRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runGitSync(args: string[], cwd: string, timeoutMs: number): GitRunResult {
  const r = spawnSync("git", args, { cwd, encoding: "utf-8", windowsHide: true, timeout: timeoutMs });
  return {
    status: r.status,
    stdout: typeof r.stdout === "string" ? r.stdout : "",
    stderr: typeof r.stderr === "string" ? r.stderr : "",
  };
}

function runGitAsync(args: string[], cwd: string, timeoutMs: number): Promise<GitRunResult> {
  return new Promise((resolvePromise) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("git", args, { cwd, windowsHide: true, ...treeSpawnOptions() });
    } catch {
      resolvePromise({ status: null, stdout: "", stderr: "" });
      return;
    }
    registerTrackedProcessTree(child, "group-plan-git");
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let settled = false;
    let timedOut = false;
    let hardTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (status: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (hardTimer) clearTimeout(hardTimer);
      resolvePromise({
        status: timedOut ? null : status,
        stdout: Buffer.concat(outChunks).toString("utf-8"),
        stderr: Buffer.concat(errChunks).toString("utf-8"),
      });
    };
    const timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      if (typeof child.pid === "number") killProcessTreeEscalating(child.pid, GIT_KILL_GRACE_MS);
      else killProcessTreeEscalating(child, GIT_KILL_GRACE_MS);
      hardTimer = setTimeout(() => {
        try { child.stdout?.destroy(); } catch { /* 管道已断 */ }
        try { child.stderr?.destroy(); } catch { /* 管道已断 */ }
        if (typeof child.pid === "number") killProcessTree(child.pid, "SIGKILL");
        finish(null);
      }, GIT_KILL_GRACE_MS + 1000);
    }, timeoutMs);
    const onData = (chunks: Buffer[], isErr: boolean) => (chunk: Buffer): void => {
      const prev = isErr ? errBytes : outBytes;
      if (isErr) errBytes += chunk.length; else outBytes += chunk.length;
      if (prev >= GIT_MAX_OUTPUT_BYTES) return; // 截断存储，继续排空
      chunks.push(chunk.subarray(0, GIT_MAX_OUTPUT_BYTES - prev));
    };
    child.stdout?.on("data", onData(outChunks, false));
    child.stderr?.on("data", onData(errChunks, true));
    child.stdin?.on("error", () => { /* 子进程先退时 EPIPE 不算失败 */ });
    child.stdin?.end();
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code));
  });
}

/**
 * 步骤启动的同进程重入守卫：同步版靠阻塞天然串行（状态检查与落账
 * 之间无交错），async 版 await git 期间同一步可被重复启动（双
 * worktree add 同分支同目录、双契约、落账互相覆盖），故 claim 后
 * 才放行；同步版查同一张表挡混入。跨进程竞态仍是既有边界。
 */
const startingSteps = new Set<string>();

function claimStepStart(home: string, planId: string, stepId: string): () => void {
  const key = `${home}\0${planId}\0${stepId}`;
  if (startingSteps.has(key)) {
    throw new GroupPlanError(`步骤 ${stepId} 正在启动，不能重复启动`);
  }
  startingSteps.add(key);
  return () => { startingSteps.delete(key); };
}

/**
 * 启动一步：建隔离 worktree + 落一条交付契约（验收项 = manual 检查项，
 * 启动即激活）。git 建 worktree 失败（工作目录不是 git 仓库）时退化
 * 成空目录并在 note 里写明（不静默假装隔离了）。
 */
function prepareStepStart(home: string, planId: string, stepId: string): { plan: GroupPlan; step: PlanStep; dir: string; branch: string } {
  const plan = getGroupPlan(home, planId);
  if (!plan) throw new GroupPlanError(`没有这个计划：${planId}`);
  const step = findStep(plan, stepId);
  if (step.status !== "pending") throw new GroupPlanError(`步骤 ${stepId} 已是 ${step.status} 状态，不能再启动`);
  // 第 49 批：plan/step id 拼进 worktree 路径与分支名，进 git argv 前
  // 按生成格式校验（账本被改成 ../ 或选项形时拒绝，不拼路径）。
  if (!/^gplan_[0-9a-f]+$/.test(plan.id) || !/^step_[0-9a-f]+$/.test(step.id)) {
    throw new GroupPlanError("计划或步骤 id 不合规，拒绝启动");
  }
  const dir = stepWorkdir(home, plan.id, step.id);
  const branch = `nyra/plan/${plan.id}/${step.id}`;
  mkdirSync(dir, { recursive: true });
  return { plan, step, dir, branch };
}

function finishStepStart(
  home: string, planId: string, stepId: string,
  plan: GroupPlan, step: PlanStep, dir: string, branch: string,
  kind: "git" | "none", note: string | null,
): PlanStep {
  const contract = createContract(home, {
    task: `${plan.title} / ${step.title}`,
    deliverables: [{ id: `step-${step.id.slice(0, 8)}`, description: step.title, attributes: [] }],
    checks: step.acceptance.map((a, i) => ({ id: `acc-${i + 1}`, label: a, kind: "manual" as const, checker: null })),
  });
  activateContract(home, contract.id);
  step.worktree = dir;
  step.worktree_branch = kind === "git" ? branch : null;
  step.worktree_kind = kind;
  step.contract_id = contract.id;
  step.status = "running";
  step.started_at = nowIso();
  step.note = note;
  savePlan(home, plan);
  recordPlanEvent(home, "group_plan_step_started", { plan: planId, step: stepId, assignee: step.assignee, worktree: kind });
  return step;
}

export function startPlanStep(home: string, planId: string, stepId: string): PlanStep {
  const release = claimStepStart(home, planId, stepId);
  try {
    const { plan, step, dir, branch } = prepareStepStart(home, planId, stepId);
    let kind: "git" | "none" = "none";
    let note: string | null = null;
    const probe = runGitSync(["rev-parse", "--git-dir"], plan.workdir, GIT_PROBE_TIMEOUT_MS);
    if (probe.status === 0) {
      const add = runGitSync(["worktree", "add", "-b", branch, "--", dir, "HEAD"], plan.workdir, GIT_WORKTREE_ADD_TIMEOUT_MS);
      if (add.status === 0) {
        kind = "git";
      } else {
        note = `worktree 创建失败（${`${add.stdout}${add.stderr}`.trim().slice(0, 200)}），退化成空目录隔离`;
      }
    } else {
      note = "工作目录不是 git 仓库，步骤在空目录里隔离（无 worktree）";
    }
    return finishStepStart(home, planId, stepId, plan, step, dir, branch, kind, note);
  } finally {
    release();
  }
}

/** startPlanStep 的 async 版（第 72 批）：语义/note 文案同同步版，git 走进程组杀树 + 超时。 */
export async function startPlanStepAsync(home: string, planId: string, stepId: string): Promise<PlanStep> {
  const release = claimStepStart(home, planId, stepId);
  try {
    const { plan, step, dir, branch } = prepareStepStart(home, planId, stepId);
    let kind: "git" | "none" = "none";
    let note: string | null = null;
    const probe = await runGitAsync(["rev-parse", "--git-dir"], plan.workdir, GIT_PROBE_TIMEOUT_MS);
    if (probe.status === 0) {
      const add = await runGitAsync(["worktree", "add", "-b", branch, "--", dir, "HEAD"], plan.workdir, GIT_WORKTREE_ADD_TIMEOUT_MS);
      if (add.status === 0) {
        kind = "git";
      } else {
        note = `worktree 创建失败（${`${add.stdout}${add.stderr}`.trim().slice(0, 200)}），退化成空目录隔离`;
      }
    } else {
      note = "工作目录不是 git 仓库，步骤在空目录里隔离（无 worktree）";
    }
    return finishStepStart(home, planId, stepId, plan, step, dir, branch, kind, note);
  } finally {
    release();
  }
}

export interface StepCompletionInput {
  /** 执行者交回的摘要（确定性检查要它非空）。 */
  summary: string;
  /** 改动文件（相对路径，相对步骤 worktree）。 */
  changedFiles: string[];
  /** diff 摘要（可空；有改动文件时最好给）。 */
  diffStat?: string | null;
  /** 每项验收的结论（checkId 对应 acc-1…；证据必填，空证据不算通过）。 */
  checks: { checkId: string; pass: boolean; evidence: string }[];
}

export interface StepCompletionResult {
  ok: boolean;
  step: PlanStep;
  /** 确定性检查不过的项（ok=false 时看它）。 */
  failedDeterministic: VerifierCheck[];
  /** 验收项里没通过的（ok=false 时看它）。 */
  failedAcceptance: string[];
}

/**
 * 完成一步（独立验收，执行者自己说了不算）：
 * ① 确定性检查（改动文件存在、diff 摘要完整、证据齐全…）不过 → 步骤
 *    保持 running，返回不过的项（不标完成、不标失败，等执行者补证据）；
 * ② 验收项逐项核：有任何一项不过 → 步骤标 failed；全部通过 → done。
 * 验收结论写进契约（markContractItem），证据链里另有事件。
 */
export function completePlanStep(home: string, planId: string, stepId: string, input: StepCompletionInput): StepCompletionResult {
  const plan = getGroupPlan(home, planId);
  if (!plan) throw new GroupPlanError(`没有这个计划：${planId}`);
  const step = findStep(plan, stepId);
  if (step.status !== "running") throw new GroupPlanError(`步骤 ${stepId} 还没启动（当前 ${step.status}），不能验收`);
  if (!step.contract_id) throw new GroupPlanError(`步骤 ${stepId} 没有交付契约，先启动再验收`);
  const deterministic = runDeterministicChecks({
    title: step.title,
    summary: input.summary,
    changedFiles: input.changedFiles,
    diffStat: input.diffStat ?? null,
    worktreePath: step.worktree,
    workdir: plan.workdir,
    spentUsd: null,
  });
  const failedDeterministic = deterministic.filter((c) => !c.passed);
  if (failedDeterministic.length) {
    return { ok: false, step, failedDeterministic, failedAcceptance: [] };
  }
  const failedAcceptance: string[] = [];
  for (const c of input.checks) {
    if (!c.pass || !c.evidence.trim()) {
      failedAcceptance.push(c.checkId);
      markContractItem(home, step.contract_id, c.checkId, false, c.evidence || "（无证据）");
    } else {
      markContractItem(home, step.contract_id, c.checkId, true, c.evidence);
    }
  }
  // 没给结论的验收项按没过算（执行者不能靠“少报一项”蒙混过关）。
  const contract = getContract(home, step.contract_id);
  const reported = new Set(input.checks.map((c) => c.checkId));
  for (const check of contract?.checks ?? []) {
    if (!reported.has(check.id)) failedAcceptance.push(check.id);
  }
  step.finished_at = nowIso();
  if (failedAcceptance.length) {
    step.status = "failed";
    step.note = `验收没过：${failedAcceptance.join("、")}`;
    savePlan(home, plan);
    recordPlanEvent(home, "group_plan_step_failed", { plan: planId, step: stepId, reason: step.note });
    return { ok: false, step, failedDeterministic: [], failedAcceptance };
  }
  step.status = "done";
  savePlan(home, plan);
  recordPlanEvent(home, "group_plan_step_completed", { plan: planId, step: stepId, contract_id: step.contract_id, checks_passed: input.checks.length });
  return { ok: true, step, failedDeterministic: [], failedAcceptance: [] };
}

/** 标一步失败（执行者自己报失败，或负责人判定做不下去；须给原因）。 */
export function failPlanStep(home: string, planId: string, stepId: string, reason: string): PlanStep {
  const plan = getGroupPlan(home, planId);
  if (!plan) throw new GroupPlanError(`没有这个计划：${planId}`);
  const step = findStep(plan, stepId);
  if (step.status !== "running" && step.status !== "pending") throw new GroupPlanError(`步骤 ${stepId} 已是 ${step.status} 状态，不能再标失败`);
  step.status = "failed";
  step.finished_at = nowIso();
  step.note = reason.slice(0, 500);
  savePlan(home, plan);
  recordPlanEvent(home, "group_plan_step_failed", { plan: planId, step: stepId, reason: step.note });
  return step;
}

export interface GroupPlanStepResult {
  /** 步骤执行者交回的东西（completePlanStep 的入参）。 */
  summary: string;
  changedFiles: string[];
  diffStat?: string | null;
  /** 每项验收的结论（checkId 对应 acc-1…；证据必填，空证据不算通过）。 */
  checks: { checkId: string; pass: boolean; evidence: string }[];
}

export interface RunGroupPlanOptions {
  /**
   * 步骤执行者：跑一步的任务，返回交回内容（摘要、改动文件、diff 摘要、
   * 每项验收的结论与证据）。抛错 = 这一步失败（标 failed，计划停下）。
   * CLI 注入真实 agent 跑；测试注入假实现。
   */
  runStep: (step: PlanStep, worktree: string | null) => Promise<GroupPlanStepResult>;
  onEvent?: (type: string, fields: Record<string, unknown>) => void;
}

export interface RunGroupPlanResult {
  plan: GroupPlan;
  /** 跑完的步骤数（含失败那步）。 */
  stepsRun: number;
  /** 失败那步的 id（全过时 null）。 */
  failedStepId: string | null;
  /** 失败原因（确定性检查不过 / 验收没过 / 执行者抛错）。 */
  failedReason: string | null;
}

/**
 * 跑一个群组计划：按顺序一步一步跑（上一步没过就停下，不硬跑下一步）。
 * 每步：startPlanStep（建隔离 worktree + 落交付契约）→ runStep（执行者
 * 干活）→ completePlanStep（独立验收：先确定性检查，再逐项核验收项）。
 * 计划状态由 savePlan 按步骤状态派生（全 done = done，有 failed 且无
 * running/pending = failed，其余 = active）。
 */
export async function runGroupPlan(home: string, planId: string, opts: RunGroupPlanOptions): Promise<RunGroupPlanResult> {
  let plan = getGroupPlan(home, planId);
  if (!plan) throw new GroupPlanError(`没有这个计划：${planId}`);
  if (plan.status === "done" || plan.status === "failed") throw new GroupPlanError(`计划 ${planId} 已结束（${plan.status}），不能再跑`);
  let stepsRun = 0;
  for (const step of plan.steps) {
    if (step.status === "done") continue;
    if (step.status !== "pending") throw new GroupPlanError(`步骤 ${step.id} 已是 ${step.status} 状态，计划不能从中间续跑（先处理它）`);
    const started = await startPlanStepAsync(home, planId, step.id);
    stepsRun += 1;
    let result: GroupPlanStepResult;
    try {
      result = await opts.runStep(started, started.worktree);
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err);
      failPlanStep(home, planId, step.id, `执行失败：${reason.slice(0, 300)}`);
      plan = getGroupPlan(home, planId)!;
      return { plan, stepsRun, failedStepId: step.id, failedReason: `执行失败：${reason.slice(0, 300)}` };
    }
    const completed = completePlanStep(home, planId, step.id, {
      summary: result.summary,
      changedFiles: result.changedFiles,
      diffStat: result.diffStat ?? null,
      checks: result.checks,
    });
    plan = getGroupPlan(home, planId)!;
    if (!completed.ok) {
      const reason = completed.failedDeterministic.length
        ? `确定性检查没过：${completed.failedDeterministic.map((c) => c.label).join("、")}`
        : `验收没过：${completed.failedAcceptance.join("、")}`;
      return { plan, stepsRun, failedStepId: step.id, failedReason: reason };
    }
  }
  plan = getGroupPlan(home, planId)!;
  return { plan, stepsRun, failedStepId: null, failedReason: null };
}

