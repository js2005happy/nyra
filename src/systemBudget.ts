// src/systemBudget.ts — system 段总量硬截（第 58 批）。
//
// 此前各段各有自己的上限（技能全文、记忆段、项目 AGENTS.md……），
// 但 system 总量没有闸：段数一多、每段都顶格，总量可以无界涨，
// 挤掉对话上下文还不自知。本模块给总量一道硬闸：
// ① 总量预算 NYRA_LIMIT_SYSTEM_CHARS（默认 131072，钳
//    [16384, 1000000]，limitFromEnv 口径：全串整数、写坏回默认）；
// ② 超预算时按 trimOrder 从低到高截非保护段——低优先段先牺牲，
//    截到段头行为止才轮到下一段；按行边界截、保留段头行，截断处
//    明示全文/注入字数，说明本身计入预算；
// ③ 保护段永不截：保护段 alone 就超预算时抛错（列各段字数与
//    env 名），让机主调高预算或精简保护内容，而不是静默砍规则；
// ④ 有截断时末尾加预算摘要段（每段原始→保留 + env 名），摘要
//    本身计入总量（预留后才算截多少）；
// ⑤ 不超预算时输出与逐段 join("\n\n") 逐字一致、无摘要段——
//    正常路径零行为变化。
// 第 59 批：AGENTS.md 拆分——全局层（agentsMdGlobal）保护段、
// 项目层（agentsMdProject，仓库自述）非保护段 trimOrder 65
// （高于记忆 60、低于技能索引 70，理由见 agent.ts 组装处），
// 超预算先截项目层不动全局层，项目层不再占保护额度；保护段
// alone 超限仍显式抛错。
import { limitFromEnv } from "./resourceLimits.ts";

export const SYSTEM_BUDGET_ENV_NAME = "NYRA_LIMIT_SYSTEM_CHARS";
export const SYSTEM_BUDGET_DEFAULT_CHARS = 131072;
export const SYSTEM_BUDGET_MIN_CHARS = 16384;
export const SYSTEM_BUDGET_MAX_CHARS = 1000000;

/** 机主可调的 system 总量预算（字符）：limitFromEnv 口径。 */
export function systemBudgetChars(): number {
  return limitFromEnv(
    "SYSTEM_CHARS",
    SYSTEM_BUDGET_DEFAULT_CHARS,
    SYSTEM_BUDGET_MIN_CHARS,
    SYSTEM_BUDGET_MAX_CHARS,
  );
}

/**
 * system 的一段。protected 段永不截（trimOrder 忽略，调用方传
 * Infinity 表意）；非保护段 trimOrder 越小越先截。text 是该段
 * 完整原文（含段头行）；段与段之间以 "\n\n" 连接，连接符计入总量。
 */
export interface SystemPromptSegment {
  id: string;
  label: string;
  protected: boolean;
  trimOrder: number;
  text: string;
}

/** 保护段 alone 超预算（或不可截部分合计超预算）时抛：不静默砍规则。 */
export class SystemBudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SystemBudgetError";
  }
}

const SEPARATOR = "\n\n";

interface WorkingSegment {
  segment: SystemPromptSegment;
  index: number;
  originalChars: number;
  /** 当前将注入的文本（截断后含截断说明）。 */
  text: string;
  /** 原文保留的前缀字数（未截断时等于 originalChars）。 */
  keptChars: number;
  truncated: boolean;
  /** 已截到段头行（或无行边界可截），行边界截断无能为力。 */
  lineMinimal: boolean;
  /** 极端兜底硬切也已到底（空段或只剩说明）。 */
  hardMinimal: boolean;
  /** 行边界前缀长度升序表（每个 "\n" 的位置；首个即段头行长度）。 */
  boundaries: number[];
}

function trimNote(originalChars: number, keptChars: number): string {
  return `（已截断：全文${originalChars}字，只注入前${keptChars}字；本说明计入总量预算 ${SYSTEM_BUDGET_ENV_NAME}）`;
}

function applyTruncation(w: WorkingSegment, keptChars: number): void {
  w.keptChars = keptChars;
  w.truncated = true;
  w.text = keptChars > 0
    ? w.segment.text.slice(0, keptChars) + "\n" + trimNote(w.originalChars, keptChars)
    : trimNote(w.originalChars, 0);
}

/** 截断后文本长度（保留 keptChars 前缀 + 说明；keptChars=0 只剩说明）。 */
function truncatedLength(originalChars: number, keptChars: number): number {
  const note = trimNote(originalChars, keptChars).length;
  return keptChars > 0 ? keptChars + 1 + note : note;
}

function segmentListing(segments: readonly SystemPromptSegment[]): string {
  return segments
    .map((s) => `${s.label}（${s.id}${s.protected ? "，保护" : ""}）${s.text.length} 字`)
    .join("、");
}

/**
 * 预算摘要段：每段原始→保留（保留数是实际注入长度，截断段含
 * 截断说明），加合计行。摘要含合计数字、合计含摘要长度——
 * 迭代到数字位数稳定（至多几轮），返回摘要与含摘要的总量。
 */
function buildSummary(
  working: readonly WorkingSegment[],
  budgetChars: number,
  originalTotal: number,
): { text: string; totalChars: number } {
  const bodyChars = working.reduce((sum, w) => sum + w.text.length, 0);
  // 段间连接符 (n-1) 个 + 摘要前连接符 1 个 = n 个。
  const separatorChars = SEPARATOR.length * working.length;
  let total = bodyChars + separatorChars;
  let text = "";
  for (let i = 0; i < 8; i++) {
    const lines = [
      `## 系统提示预算摘要（${SYSTEM_BUDGET_ENV_NAME}=${budgetChars}）`,
      "system 段总量超过预算，已按优先级截断非保护段（保护段未截断）；保留数为实际注入长度，截断段含截断说明；本摘要本身计入总量预算：",
      ...working.map((w) =>
        `- ${w.segment.label}（${w.segment.id}${w.segment.protected ? "，保护" : ""}）：${w.originalChars} → ${w.text.length} 字`),

      `- 合计：${originalTotal} → ${total} 字（预算 ${budgetChars} 字）`,
    ];
    text = lines.join("\n");
    const nextTotal = bodyChars + separatorChars + text.length;
    if (nextTotal === total) break;
    total = nextTotal;
  }
  return { text, totalChars: total };
}

/**
 * 行边界截断一段：找最大的行边界前缀，使「前缀 + 说明」不超过
 * targetChars。段头行（首行）永远保留：所有行边界都在首行之后。
 * 连段头行 + 说明都放不下时，截到段头行 stub（可能仍超 target，
 * 由调用方转去截下一段）；stub 不比现状短时不动，只标记到底。
 * 每调用必有进展：要么文本变短，要么 lineMinimal 置位。
 */
function trimAtLineBoundary(w: WorkingSegment, targetChars: number): void {
  if (w.boundaries.length === 0) {
    // 单行段没有行边界可截（整段就是一行），留给极端兜底硬切。
    w.lineMinimal = true;
    return;
  }
  // boundaries 升序、truncatedLength 随前缀单调不减，二分找最大可行前缀。
  let lo = 0;
  let hi = w.boundaries.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const kept = w.boundaries[mid] as number;
    if (truncatedLength(w.originalChars, kept) <= targetChars) {
      best = kept;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (best >= 0) {
    if (w.truncated && best >= w.keptChars) {
      w.lineMinimal = true; // 已在此处或更短，无进展可言
      return;
    }
    applyTruncation(w, best);
    if (best === w.boundaries[0]) w.lineMinimal = true;
    return;
  }
  // 连段头行 + 说明都超 target：截到段头行 stub（若能变短）。
  const headerKept = w.boundaries[0] as number;
  if (truncatedLength(w.originalChars, headerKept) < w.text.length) {
    applyTruncation(w, headerKept);
  }
  w.lineMinimal = true;
}

/**
 * 极端兜底硬切：所有非保护段都已截到段头行、总量仍超预算时才用
 * （段头行本身巨大、或单行段无行边界）。按同一 trimOrder 顺序把
 * 保留前缀硬切到 targetChars 内；紧到连截断说明都放不下时整段
 * 省略（摘要段留痕原始→0）。正常预算下走不到这里。
 */
function hardTrim(w: WorkingSegment, targetChars: number): void {
  w.hardMinimal = true;
  if (targetChars < trimNote(w.originalChars, 0).length) {
    w.keptChars = 0;
    w.truncated = true;
    w.text = "";
    return;
  }
  // 最大 kept 使 truncatedLength <= targetChars；kept 上限为当前保留
  // 前缀（未截断时为全文，硬切必须真切掉东西，故上限 original-1）。
  const upper = Math.min(w.keptChars, w.originalChars - 1);
  let lo = 0;
  let hi = upper;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (truncatedLength(w.originalChars, mid) <= targetChars) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (truncatedLength(w.originalChars, best) < w.text.length || !w.truncated) {
    applyTruncation(w, best);
  }
}

/**
 * 组装 system 提示词并施加总量硬闸。budgetChars 缺省读 env
 * （钳区间）；显式传入时按传入值执行（测试用小预算）。
 * 不超预算：逐字等于 segments.map(text).join("\n\n")。
 * 超预算：按 trimOrder 低→高截非保护段 + 末尾预算摘要，
 * 结果总量（含连接符与摘要）保证 <= budgetChars，否则抛
 * SystemBudgetError（保护段 alone 超预算、或保护段+摘要等
 * 不可截部分合计超预算）。
 */
export function assembleSystemPrompt(
  segments: readonly SystemPromptSegment[],
  budgetChars: number = systemBudgetChars(),
): string {
  if (!Number.isSafeInteger(budgetChars) || budgetChars < 0) {
    throw new SystemBudgetError(
      `system 总量预算非法（${budgetChars}）：请检查 ${SYSTEM_BUDGET_ENV_NAME}（默认 ${SYSTEM_BUDGET_DEFAULT_CHARS}，钳 [${SYSTEM_BUDGET_MIN_CHARS}, ${SYSTEM_BUDGET_MAX_CHARS}]）`,
    );
  }
  for (const s of segments) {
    if (!s.protected && !Number.isFinite(s.trimOrder)) {
      throw new SystemBudgetError(`system 段 ${s.id} 的 trimOrder 非法（${s.trimOrder}）：非保护段必须给有限截断序`);
    }
  }
  const originalTotal = segments.length === 0
    ? 0
    : segments.reduce((sum, s) => sum + s.text.length, 0) + SEPARATOR.length * (segments.length - 1);
  if (originalTotal <= budgetChars) {
    return segments.map((s) => s.text).join(SEPARATOR);
  }

  const protectedSegments = segments.filter((s) => s.protected);
  const protectedAlone = protectedSegments.length === 0
    ? 0
    : protectedSegments.reduce((sum, s) => sum + s.text.length, 0)
      + SEPARATOR.length * (protectedSegments.length - 1);
  if (protectedAlone > budgetChars) {
    throw new SystemBudgetError(
      `system 保护段 alone 已超总量预算：保护段合计 ${protectedAlone} 字 > 预算 ${budgetChars} 字`
      + `（${SYSTEM_BUDGET_ENV_NAME}，默认 ${SYSTEM_BUDGET_DEFAULT_CHARS}，钳 [${SYSTEM_BUDGET_MIN_CHARS}, ${SYSTEM_BUDGET_MAX_CHARS}]）。`
      + `保护段永不截断，请调高 ${SYSTEM_BUDGET_ENV_NAME} 或精简保护内容。各段字数：${segmentListing(segments)}`,
    );
  }

  const working: WorkingSegment[] = segments.map((segment, index) => {
    const boundaries: number[] = [];
    for (let i = 0; i < segment.text.length; i++) {
      if (segment.text[i] === "\n") boundaries.push(i);
    }
    return {
      segment,
      index,
      originalChars: segment.text.length,
      text: segment.text,
      keptChars: segment.text.length,
      truncated: false,
      lineMinimal: false,
      hardMinimal: false,
      boundaries,
    };
  });

  const byTrimOrder = (a: WorkingSegment, b: WorkingSegment): number =>
    a.segment.trimOrder - b.segment.trimOrder || a.index - b.index;

  // 第一阶段：行边界截断，低 trimOrder 先牺牲到段头行才轮到下一段。
  // 每轮按当前状态重算摘要（预留摘要长度）再定截多少。
  for (;;) {
    const summary = buildSummary(working, budgetChars, originalTotal);
    if (summary.totalChars <= budgetChars) break;
    const excess = summary.totalChars - budgetChars;
    const candidate = working
      .filter((w) => !w.segment.protected && !w.lineMinimal)
      .sort(byTrimOrder)[0];
    if (!candidate) break;
    trimAtLineBoundary(candidate, candidate.text.length - excess);
  }

  // 第二阶段（极端兜底）：行边界截到底仍超，硬切段头/单行段。
  for (;;) {
    const summary = buildSummary(working, budgetChars, originalTotal);
    if (summary.totalChars <= budgetChars) break;
    const excess = summary.totalChars - budgetChars;
    const candidate = working
      .filter((w) => !w.segment.protected && !w.hardMinimal)
      .sort(byTrimOrder)[0];
    if (!candidate) break;
    hardTrim(candidate, candidate.text.length - excess);
  }

  const summary = buildSummary(working, budgetChars, originalTotal);
  if (summary.totalChars > budgetChars) {
    throw new SystemBudgetError(
      `system 不可截部分合计仍超总量预算：保护段 ${protectedAlone} 字 + 预算摘要 ${summary.text.length} 字`
      + `等合计 ${summary.totalChars} 字 > 预算 ${budgetChars} 字（${SYSTEM_BUDGET_ENV_NAME}，默认 ${SYSTEM_BUDGET_DEFAULT_CHARS}，`
      + `钳 [${SYSTEM_BUDGET_MIN_CHARS}, ${SYSTEM_BUDGET_MAX_CHARS}]）。保护段永不截断，请调高 ${SYSTEM_BUDGET_ENV_NAME}`
      + `或精简保护内容。各段字数：${segmentListing(segments)}`,
    );
  }
  return [...working.map((w) => w.text), summary.text].join(SEPARATOR);
}
