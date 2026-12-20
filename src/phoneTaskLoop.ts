// src/phoneTaskLoop.ts — 第 14 批：手机多步任务循环。
//
// 把第 3 批留下的积木接成一个真正跑起来的循环：读一条已存技能 →
// 逐条执行步骤（每步先等目标出现，再调 runPhoneAction 过整条管线）→
// 卡住时计数写回、调中途决策器（先老办法、再 LocalDecider）→
// 决策选中的选项同样过守卫/验目标/审批 → 成功的新办法写回技能 →
// 任务成功清零卡住计数。交接（密码框等）等用户点 Done 后重读屏续跑。
//
// 口径（用户 2026-12-12 批准的推荐方案）：
// - 只用 LocalDecider（规则替身，按关键词挑选项，不代表真“看懂”屏幕）；
//   Jev live 只留接口，不接通、不调外部 API。
// - 单步等目标上限 10 秒、每 500ms 轮询；等不到算一次卡住。
// - 卡住计数：等目标超时算、动作被拒/报错算；问用户（决策器返回
//   null、敏感动作没接审批回调）、用户拒绝、交接超时不算。
// - 连续卡住 2 次技能过期：发 phone_skill_stale、立即停下，不再执行
//   剩余步骤；过期技能起跑即拒绝，不静默跳过、不自动复活。
// - 决策器返回 null：停下、把卡住的样子与屏幕选项交回调用方打印，
//   不猜、不在循环中途弹交互问答。
// - submit 步骤 v1 不支持（PhoneActionIntent 没有 submit 字段）：
//   起跑前预检，碰上就拒绝并明说，不硬编执行语义。swipe / key 等
//   技能步存不下参数的动作同理拒绝。
// - 整任务持一把 App 锁（runPhoneAction 透传锁持有者），两步之间
//   别的任务插不进来；任务级上限：总时长 10 分钟、执行动作数不超过
//   技能步数 + 决策补救步（预算每步 2 次、每轮 5 次）。
// - 本批只执行已存技能，不做“边跑边学”（记步骤、建议存技能是后续批）。
//
// 事件（第 3 批已登记，本批接上 emitter，不新增事件）：
// - decider_used：决策成功、正要执行选中选项前发（含老办法路径，
//   source 区分 skill-fix / model）；返回 null 不发。
// - decider_fix_saved：选中选项执行成功、addSkillFix 确实新增办法并
//   写回磁盘后发；只来自 model 路径，去重后不重发。
// - phone_skill_stale：卡住计数到 2、技能刚变 stale 且写回磁盘后发，
//   只在跃迁时发一次。
// 三个事件记进任务自己的运行（与 phone_action_run 同一条），只记
// EVENT_FIELDS 登记的字段；选项文字、任务目标、输入原文不进事件。
import { join } from "node:path";
import {
  decideWithSkillFirst,
  LocalDecider,
  newDeciderBudget,
  optionsFromSnapshot,
  DECIDER_MAX_PER_RUN,
  type Decider,
  type DeciderOption,
} from "./decider.ts";
import {
  addSkillFix,
  isSkillStale,
  noteSkillStall,
  noteSkillSuccess,
  savePhoneSkillAsync,
  type PhoneSkill,
  type SkillStep,
} from "./phoneSkills.ts";
import {
  phoneAppLock,
  runPhoneAction,
  PhoneHandoverTracker,
  type PhoneActionBridge,
  type PhoneApprovalCallback,
  type RunPhoneActionResult,
} from "./phoneHub.ts";
import { isPhoneStopped } from "./phoneGuard.ts";
import { resolveNyraHome } from "./memory.ts";
import { RunStore } from "./runs.ts";
import type { ApprovalBinding } from "./approval.ts";
import type { PhoneActionIntent, PhoneAppLock, PhoneScreenSnapshot } from "./phone.ts";

/** 单步等目标出现的最长等待（用户定的建议值）。 */
export const PHONE_TASK_WAIT_TARGET_MS = 10 * 1000;
/** 等目标的轮询间隔（与交接等 Done 同款）。 */
export const PHONE_TASK_POLL_MS = 500;
/** 整任务最长时长（与交接等待上限一致）。 */
export const PHONE_TASK_MAX_MS = 10 * 60 * 1000;

export interface RunPhoneSkillOpts {
  bridge: PhoneActionBridge;
  /** 技能参数的值（键是参数名，如 text_1）；原文只进帧，不进事件与技能。 */
  params?: Record<string, string>;
  /** 中途决策器；不传用 LocalDecider，传 null 表示没决策器（卡住就问用户）。 */
  decider?: Decider | null;
  /** 敏感动作的审批回调，透传给每步的 runPhoneAction。 */
  approvePhoneAction?: PhoneApprovalCallback;
  approvalBindings?: Map<string, ApprovalBinding>;
  lock?: PhoneAppLock;
  seenIds?: Set<string>;
  /** 单步等目标上限（测试调短用；默认 10 秒）。 */
  waitTargetMs?: number;
  pollMs?: number;
  /** 整任务时长上限（测试调短用；默认 10 分钟）。 */
  maxTaskMs?: number;
  /** 交接等 Done 的上限（测试调短用；默认走 PhoneHandoverTracker 的 10 分钟）。 */
  handoverDeadlineMs?: number;
  tracker?: PhoneHandoverTracker;
  /** 睡眠与时钟（测试注入；默认真睡、真时钟）。 */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export type PhoneTaskOutcome =
  | { kind: "done"; summary: string; stepsRun: number; remedySteps: number; notes: string[] }
  | { kind: "stopped"; reason: string; stepIndex: number | null; options: DeciderOption[]; stepsRun: number; remedySteps: number; notes: string[] }
  | { kind: "refused"; reason: string; stepsRun: 0; remedySteps: 0; notes: string[] };

/** 技能步里 v1 能执行的动作；其余（submit / swipe / key 等）起跑前拒绝。 */
const SUPPORTED_STEP_ACTIONS = new Set(["tap", "type"]);

/** 参数占位 {{text_1}} → 参数名 text_1；不是占位形态就原样返回。 */
function paramNameOf(step: SkillStep): string | null {
  if (!step.param) return null;
  const m = /^\{\{(.+)\}\}$/.exec(step.param.trim());
  return m ? m[1]! : step.param;
}

/**
 * 起跑前预检：过期技能、缺参数、不支持的步骤动作，都在这里拒绝，
 * 不执行任何步骤、不建运行、不发事件。返回拒绝原因；没问题返回 null。
 */
export function preflightPhoneSkill(
  skill: PhoneSkill,
  params: Record<string, string> = {},
): string | null {
  if (isSkillStale(skill)) {
    return `技能“${skill.name}”已过期（连续卡住 ${skill.stalls} 次），拒绝执行；重新存过这条技能才能再用`;
  }
  const missing = skill.params.filter((p) => params[p] === undefined);
  if (missing.length > 0) {
    return `技能“${skill.name}”缺参数值：${missing.join("、")}（调用方给值，不许用空串或上次的值瞎填）`;
  }
  for (let i = 0; i < skill.steps.length; i++) {
    const step = skill.steps[i]!;
    if (!SUPPORTED_STEP_ACTIONS.has(step.action)) {
      return step.action === "submit"
        ? `技能“${skill.name}”第 ${i + 1} 步是 submit，v1 不支持（动作意向没有 submit 字段）：停下来问用户，不硬编执行语义`
        : `技能“${skill.name}”第 ${i + 1} 步动作“${step.action}”技能步存不下它的参数，映射不到：拒绝执行，不编方向或按键`;
    }
    if (step.action === "type") {
      const name = paramNameOf(step);
      if (!name || params[name] === undefined) {
        return `技能“${skill.name}”第 ${i + 1} 步是输入步骤，缺参数值${name ? `：${name}` : ""}（调用方给值，不瞎填）`;
      }
    }
  }
  return null;
}

/** 找目标元素：先按 identifier 精确找，找不到再按 label + role 找。 */
function findStepElement(
  snapshot: PhoneScreenSnapshot,
  step: SkillStep,
): { elementId: string; matchedBy: "identifier" | "label"; ambiguous: number } | null {
  const byId = snapshot.elements.filter((e) => e.id === step.identifier);
  if (byId.length > 0) return { elementId: byId[0]!.id, matchedBy: "identifier", ambiguous: byId.length };
  if (step.label) {
    const byLabel = snapshot.elements.filter((e) => e.kind === step.role && e.text === step.label);
    if (byLabel.length > 0) return { elementId: byLabel[0]!.id, matchedBy: "label", ambiguous: byLabel.length };
  }
  return null;
}

/** 这次拒绝是不是“在问人”而不是技能坏了（不算卡住）。 */
function isAskingUser(reason: string): boolean {
  return /用户拒绝|没接审批回调|审批回调出错|紧急停止/.test(reason);
}

/**
 * 跑一条已存技能。skill 是调用方读出的技能对象；卡住计数、老办法、
 * 成功清零都经 savePhoneSkillAsync 写回磁盘（锁定的技能写不回时如实记
 * note，不假装已保存）。
 */
export async function runPhoneSkill(
  home: string,
  skillInput: PhoneSkill,
  opts: RunPhoneSkillOpts,
): Promise<PhoneTaskOutcome> {
  const params = opts.params ?? {};
  const preflight = preflightPhoneSkill(skillInput, params);
  if (preflight) return { kind: "refused", reason: preflight, stepsRun: 0, remedySteps: 0, notes: [] };

  const lock = opts.lock ?? phoneAppLock;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const waitTargetMs = opts.waitTargetMs ?? PHONE_TASK_WAIT_TARGET_MS;
  const pollMs = opts.pollMs ?? PHONE_TASK_POLL_MS;
  const maxTaskMs = opts.maxTaskMs ?? PHONE_TASK_MAX_MS;
  const decider: Decider | null = opts.decider === undefined ? new LocalDecider() : opts.decider;
  const tracker = opts.tracker ?? new PhoneHandoverTracker();
  const notes: string[] = [];

  let skill = skillInput;
  const store = new RunStore(join(resolveNyraHome(home), "runs"));
  const run = store.create(`手机任务：${skill.name}`, "phone-task", process.cwd(), "readonly", 1, "running");
  const runId = run.run_id;
  const taskId = `phone-task-${runId}`;
  const emit = (type: string, fields: Record<string, unknown>): void => {
    try { store.appendEvent(runId, type, fields); } catch { /* 事件写失败不破坏任务本身 */ }
  };
  const persist = async (next: PhoneSkill): Promise<void> => {
    skill = next;
    if (!(await savePhoneSkillAsync(home, skill))) {
      notes.push("技能写回磁盘失败（可能被锁定或已达上限），本次计数/办法没存下");
    }
  };

  const acquired = lock.acquire(skill.app, taskId);
  if (!acquired.ok) {
    store.setStatus(runId, "failed", { error: `App ${skill.app} 正被另一任务用着` });
    return { kind: "refused", reason: `App ${skill.app} 正被另一任务用着，等它用完再试`, stepsRun: 0, remedySteps: 0, notes };
  }

  const startedAt = now();
  const budget = newDeciderBudget();
  let stepsRun = 0;
  let remedySteps = 0;
  const maxActions = skill.steps.length + DECIDER_MAX_PER_RUN;

  const finish = (outcome: PhoneTaskOutcome): PhoneTaskOutcome => {
    try {
      store.setStatus(runId, outcome.kind === "done" ? "completed_unverified" : "failed",
        outcome.kind === "done" ? {} : { error: outcome.reason.slice(0, 200) });
    } catch { /* 状态写失败不改变任务结果 */ }
    return outcome;
  };
  const stopped = (reason: string, stepIndex: number | null, options: DeciderOption[] = []): PhoneTaskOutcome =>
    finish({ kind: "stopped", reason, stepIndex, options, stepsRun, remedySteps, notes });

  /**
   * 卡住一次：计数 +1 写回；刚变 stale 就发 phone_skill_stale 并返回
   * "stale"（调用方立即停下）；否则返回 "stall"（走决策器）。
   */
  const noteStall = async (): Promise<"stall" | "stale"> => {
    const wasStale = isSkillStale(skill);
    await persist(noteSkillStall(skill));
    if (!wasStale && isSkillStale(skill)) {
      emit("phone_skill_stale", { skill_id: skill.id, stalls: skill.stalls });
      return "stale";
    }
    return "stall";
  };

  /** 等目标出现：轮询读屏，出现返回元素 id 与快照；超时返回 null。 */
  const waitForTarget = async (
    step: SkillStep,
  ): Promise<{ elementId: string; snapshot: PhoneScreenSnapshot } | null> => {
    const deadline = now() + waitTargetMs;
    for (;;) {
      let snapshot: PhoneScreenSnapshot | null = null;
      try {
        snapshot = await opts.bridge.readScreen();
      } catch {
        snapshot = null; // 读屏失败先当目标还没出现，超时统一算卡住
      }
      if (snapshot && snapshot.app.package === skill.app) {
        const found = findStepElement(snapshot, step);
        if (found) {
          if (found.ambiguous > 1) {
            notes.push(`目标“${step.label || step.identifier}”按 ${found.matchedBy} 匹配到 ${found.ambiguous} 个，取第一个`);
          }
          return { elementId: found.elementId, snapshot };
        }
      }
      if (now() >= deadline) return null;
      await sleep(Math.min(pollMs, Math.max(0, deadline - now())));
    }
  };

  /** 交接续跑：建会话等 Done；Done 后重读屏（复核点），超时返回 false。 */
  const waitHandover = async (result: Extract<RunPhoneActionResult, { kind: "handover" }>): Promise<boolean> => {
    const session = tracker.request(result.handover, opts.handoverDeadlineMs);
    const outcome = await tracker.waitForDone(home, session.handoverId);
    if (outcome !== "done") return false;
    try { await opts.bridge.readScreen(); } catch { /* 重读屏失败不挡续跑，下一步等目标会再读 */ }
    return true;
  };

  try {
    for (let i = 0; i < skill.steps.length; i++) {
      const step = skill.steps[i]!;
      budget.perStepUsed = 0;
      if (isPhoneStopped(home)) {
        return stopped("手机操作已紧急停止，剩余步骤作废（不排队、不续跑）", i);
      }
      if (now() - startedAt > maxTaskMs) {
        return stopped(`任务超过时长上限 ${Math.round(maxTaskMs / 1000)} 秒，停下来问用户`, i);
      }
      if (stepsRun + remedySteps >= maxActions) {
        return stopped("任务步数超过上限（技能步数 + 决策补救步），停下来问用户", i);
      }
      // 整任务持锁：步间同步放锁再拿，刷新锁的持有时间（锁 5 分钟过期，
      // 任务上限 10 分钟）；放与拿之间没有 await，别的任务插不进来。
      lock.release(skill.app, taskId);
      const reacquired = lock.acquire(skill.app, taskId);
      if (!reacquired.ok) {
        return stopped(`App ${skill.app} 的锁被别的任务拿走了，停下来问用户`, i);
      }

      const label = step.label || step.identifier;
      const waited = await waitForTarget(step);
      let result: RunPhoneActionResult;
      let pattern: string;
      if (!waited) {
        pattern = `找不到“${label}”`;
        result = { kind: "error", reason: `等了 ${Math.round(waitTargetMs / 1000)} 秒，目标“${label}”始终没出现` };
      } else {
        pattern = `${step.action}“${label}”失败`;
        const text = step.action === "type" ? params[paramNameOf(step) as string] : undefined;
        const intent: PhoneActionIntent = {
          action_id: `${taskId}-s${i}`,
          kind: step.action as "tap" | "type",
          app: skill.app,
          target: { element_id: waited.elementId },
          ...(step.action === "type" ? { textLength: [...(text ?? "")].length } : {}),
        };
        result = await runPhoneAction(home, intent, {
          bridge: opts.bridge,
          text,
          runStore: store,
          runId,
          lock,
          lockHolderId: taskId,
          seenIds: opts.seenIds,
          approvePhoneAction: opts.approvePhoneAction,
          approvalBindings: opts.approvalBindings,
        });
      }

      if (result.kind === "done") {
        stepsRun += 1;
        continue;
      }
      if (result.kind === "handover") {
        // 用户接手做完这一步（密码框等），Done 后从下一步续跑。
        if (await waitHandover(result)) {
          stepsRun += 1;
          continue;
        }
        return stopped(`第 ${i + 1} 步交接超时（用户没点 Done），任务作废`, i);
      }
      // refused / error：先分清是“在问人”还是技能卡住。
      if (isAskingUser(result.reason)) {
        return stopped(`第 ${i + 1} 步停下问用户：${result.reason}`, i);
      }
      if (/已执行过，不重复执行/.test(result.reason)) {
        stepsRun += 1; // 同一进程内重试：这步已成，不重跑
        continue;
      }
      if ((await noteStall()) === "stale") {
        return stopped(`技能“${skill.name}”连续卡住 ${skill.stalls} 次已过期，停下不执行剩余步骤；重新存过才能再用`, i);
      }

      // 卡住处理：新鲜快照生成选项，调决策器（先老办法、再模型）。
      let snapshot: PhoneScreenSnapshot | null = null;
      try { snapshot = await opts.bridge.readScreen(); } catch { snapshot = null; }
      const options = snapshot ? optionsFromSnapshot(snapshot.elements) : [];
      const decision = await decideWithSkillFirst(skill, {
        step: pattern,
        options,
        context: `任务目标：执行技能“${skill.name}”（${skill.app}）；刚才第 ${i + 1} 步 ${step.action}“${label}”没过去`,
      }, decider, budget);
      if (!decision) {
        return stopped(
          `第 ${i + 1} 步卡住（${result.reason}），决策器没给出够格的选择，停下来问用户，不猜`,
          i, options,
        );
      }
      emit("decider_used", {
        option_id: decision.optionId,
        confidence: decision.confidence,
        source: decision.source,
      });
      const chosen = options.find((o) => o.id === decision.optionId);
      remedySteps += 1;
      const remedy = await runPhoneAction(home, {
        action_id: `${taskId}-s${i}-fix${remedySteps}`,
        kind: "tap",
        app: skill.app,
        target: { element_id: decision.optionId },
      }, {
        bridge: opts.bridge,
        runStore: store,
        runId,
        lock,
        lockHolderId: taskId,
        seenIds: opts.seenIds,
        approvePhoneAction: opts.approvePhoneAction,
        approvalBindings: opts.approvalBindings,
      });
      if (remedy.kind === "handover") {
        if (!(await waitHandover(remedy))) {
          return stopped(`第 ${i + 1} 步的补救动作交接超时（用户没点 Done），任务作废`, i);
        }
      } else if (remedy.kind !== "done") {
        if (isAskingUser(remedy.reason)) {
          return stopped(`第 ${i + 1} 步的补救动作停下问用户：${remedy.reason}`, i);
        }
        if ((await noteStall()) === "stale") {
          return stopped(`技能“${skill.name}”连续卡住 ${skill.stalls} 次已过期，停下不执行剩余步骤；重新存过才能再用`, i);
        }
        return stopped(`第 ${i + 1} 步卡住，决策器选的补救动作也没过去（${remedy.reason}），停下来问用户`, i);
      }
      // 补救成功：新办法写回（只来自 model 路径；老办法是复用，不产生新办法）。
      if (decision.source === "model" && chosen) {
        const before = skill.fixes.length;
        const withFix = addSkillFix(skill, pattern, chosen.label);
        if (withFix.fixes.length > before) {
          await persist(withFix);
          emit("decider_fix_saved", { skill_id: skill.id, option_id: decision.optionId });
        }
      }
      stepsRun += 1; // 补救步代替卡住的这一步，继续下一步
    }

    await persist(noteSkillSuccess(skill));
    return finish({
      kind: "done",
      summary: `技能“${skill.name}”跑完 ${stepsRun} 步${remedySteps > 0 ? `（含 ${remedySteps} 步决策补救）` : ""}`,
      stepsRun, remedySteps, notes,
    });
  } finally {
    lock.release(skill.app, taskId);
  }
}
