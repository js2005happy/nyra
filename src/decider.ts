// src/decider.ts — 中途决策器（Poki 第 6 件 + Mika P11）。
//
// 卡住时怎么办，先后顺序是死的：
// 1. 先用技能里记的老办法（findSkillFix）：上次卡在这儿时怎么过去的。
// 2. 没有老办法，再让小模型在屏幕选项里决策（Decider 接口）。
// 3. 模型给的选项，置信度 ≥ 0.6 且边际 ≥ 0.15 才执行；不够就问用户，
//    绝不猜。
// 4. 预算：每步最多 2 次决策，每轮最多 5 次；超了就停下来问用户。
//
// Decider 是可插拔接口：测试用 LocalDecider（本地/假决策器），
// 真机用 JevDecider（见 jevDecider.ts，TypeSafe skill 的首个落地）。
// live 路径只留接口，不接通——没有 key 时 createJevDecider 返回 null，
// 调用方不许在没 key 的情况下假装有个决策器。
import { findSkillFix, type PhoneSkill } from "./phoneSkills.ts";

/** 决策门槛：置信度 ≥ 0.6 且边际 ≥ 0.15 才执行（Poki 的 0.6 / 0.15）。 */
export const DECIDER_MIN_CONFIDENCE = 0.6;
export const DECIDER_MIN_MARGIN = 0.15;
/** 预算：每步最多 2 次，每轮最多 5 次（Poki 的 2 / 5）。 */
export const DECIDER_MAX_PER_STEP = 2;
export const DECIDER_MAX_PER_RUN = 5;

/** 屏幕上能选的选项：由读屏快照里的控件生成（id + 可见文字）。 */
export interface DeciderOption {
  id: string;
  label: string;
  description?: string;
}

export interface DeciderInput {
  /** 卡在哪一步（如“找不到‘下一步’按钮”）。 */
  step: string;
  /** 屏幕上能选的选项。 */
  options: DeciderOption[];
  /** 上下文：任务目标 + 刚才的动作（不含密码等敏感文本）。 */
  context: string;
}

export interface DeciderResult {
  optionId: string;
  /** 校准后的置信度（0–1）。 */
  confidence: number;
  /** 最佳选项与次佳选项的置信度之差。 */
  margin: number;
  source: "skill-fix" | "model";
}

export interface Decider {
  decide(input: DeciderInput): Promise<DeciderResult | null>;
}

/** 决策是否够格执行：置信度与边际双双达标。 */
export function isDeciderResultUsable(result: DeciderResult): boolean {
  return result.confidence >= DECIDER_MIN_CONFIDENCE && result.margin >= DECIDER_MIN_MARGIN;
}

export interface DeciderBudgetState {
  perStepUsed: number;
  perRunUsed: number;
}

export function newDeciderBudget(): DeciderBudgetState {
  return { perStepUsed: 0, perRunUsed: 0 };
}

/** 预算还够不够：每步 2 次、每轮 5 次，任一超了都不再决策。 */
export function deciderBudgetLeft(budget: DeciderBudgetState): boolean {
  return budget.perStepUsed < DECIDER_MAX_PER_STEP && budget.perRunUsed < DECIDER_MAX_PER_RUN;
}

/**
 * 卡住时的决策流程：先找技能里的老办法，找到了直接用（source skill-fix，
 * 置信度记 1.0）；没有老办法再问小模型；模型结果不够格（置信度/边际
 * 不达标）或预算用完，返回 null——调用方问用户，不猜。
 */
export async function decideWithSkillFirst(
  skill: PhoneSkill | null,
  input: DeciderInput,
  decider: Decider | null,
  budget: DeciderBudgetState,
): Promise<DeciderResult | null> {
  if (skill) {
    const fix = findSkillFix(skill, input.step);
    if (fix) {
      const target = input.options.find((o) => o.label === fix.fix || o.id === fix.fix);
      if (target) {
        return { optionId: target.id, confidence: 1.0, margin: 1.0, source: "skill-fix" };
      }
    }
  }
  if (!decider) return null;
  if (!deciderBudgetLeft(budget)) return null;
  budget.perStepUsed += 1;
  budget.perRunUsed += 1;
  const result = await decider.decide(input);
  if (!result) return null;
  if (!isDeciderResultUsable(result)) return null;
  return result;
}

/**
 * 本地决策器（测试与无模型时用）：按规则挑选项——label 含“下一步/确认/
 * 继续”的优先；没有就选第一个。置信度与边际固定给 0.8 / 0.3，
 * 只是为了让流程跑通，不代表它真“看懂”了屏幕。
 */
export class LocalDecider implements Decider {
  async decide(input: DeciderInput): Promise<DeciderResult | null> {
    if (input.options.length === 0) return null;
    const preferred = input.options.find((o) => /下一步|确认|继续|确定/.test(o.label));
    const chosen = preferred ?? input.options[0]!;
    const second = input.options.find((o) => o.id !== chosen.id);
    const margin = second ? 0.3 : 1.0;
    return { optionId: chosen.id, confidence: 0.8, margin, source: "model" };
  }
}

/** 从读屏快照的控件生成决策选项（id + 可见文字，无文字的控件不进选项）。 */
export function optionsFromSnapshot(elements: { id: string; text: string; kind: string }[]): DeciderOption[] {
  return elements
    .filter((e) => e.text.trim().length > 0)
    .map((e) => ({ id: e.id, label: e.text, description: e.kind }));
}
