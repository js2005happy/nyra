// src/mcpAnswerUsage.ts — 第 71 批：answer_question 用量进 UsageLedger。
//
// 背景：answer 短跑（defaultAnswerRunner 的 runOne）花的是本机 token，
// 此前用量只留在该 run 的 usage_summary 里，不进每日用量账本——
// 热力图与本月花费都漏了这部分，预算闸（第 70 批）只数次数也不数钱。
//
// 口径（与账本既有口径一致，不编造）：
//   - 只记 runner 实报的用量：默认 runner 从 run 的 usage_summary 取
//     （主 agent + 子任务 token/calls 已合并在摘要里，金额取已计价的
//     主/子任务/语音三部分之和；都没计价时 spent_usd=null 记未计价，
//     只记 token 与调用数）；
//   - 注入的 answerRunner 可在返回值里带 usage、或在抛出的错误上挂
//     answerUsage，同样会被记；没带就不记（不猜、不补数）；
//   - 来源标 source=mcp-answer:<tier>（owner/device/grant，与预算闸
//     同一分档函数），agent/row 归属不记——这不是某个 soul agent 花的，
//     硬记会串分层上限的账；
//   - 记账失败绝不破坏回答：recordDelta 写失败回 undefined、其他异常
//     在这里吞掉，两者都按 auditWarn 口径写一行 stderr 警告。
import { UsageLedger } from "./usageLedger.ts";
import type { UsageSnapshot } from "./usage.ts";
import { warnAuditWriteFailure } from "./auditWarn.ts";
import { answerTierForCaller, type McpAnswerTier } from "./mcpAnswerBudget.ts";

/** 一次 answer 的用量（runner 实报；拿不到的字段为 null，不编造）。 */
export interface McpAnswerUsage {
  calls: number;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
  /** 已计价花费（美元）；未计价（没配单价/没报 usage）时为 null。 */
  spent_usd: number | null;
  model: string | null;
}

function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

/**
 * 从 run 的 usage_summary（src/runs.ts recordUsageSummary 的形状）取
 * answer 用量。摘要缺失/形状不对回 null（不记账，不编数）。金额只加
 * 已计价部分（spent_usd / delegate_spent_usd / voice_spent_usd 里是
 * 数字的），一个都没有时为 null——与 CLI flush 把语音并进已花费、
 * 未计价记 null 的口径一致；部分计价时金额是下界。
 */
export function answerUsageFromSummary(summary: unknown, model: string | null): McpAnswerUsage | null {
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) return null;
  const s = summary as Record<string, unknown>;
  const priced = [s["spent_usd"], s["delegate_spent_usd"], s["voice_spent_usd"]]
    .map(numOrNull)
    .filter((v): v is number => v !== null);
  return {
    calls: Math.floor(numOrNull(s["calls"]) ?? 0),
    prompt_tokens: numOrNull(s["prompt_tokens"]),
    completion_tokens: numOrNull(s["completion_tokens"]),
    total_tokens: numOrNull(s["total_tokens"]),
    spent_usd: priced.length ? priced.reduce((a, b) => a + b, 0) : null,
    model: typeof model === "string" && model ? model : null,
  };
}

/** runner 失败时挂在错误上的用量（默认 runner 失败路径用）；没有回 undefined。 */
export function answerUsageFromError(err: unknown): unknown {
  if (err && typeof err === "object") {
    return (err as Record<string, unknown>)["answerUsage"];
  }
  return undefined;
}

/**
 * 把一次 answer 的用量记进 UsageLedger（全量当增量，prev=null——每次
 * answer 是独立短跑，与子任务独立快照同口径）。usage 形状不对/缺失
 * 时不记；全零用量由 recordDelta 的零增量口径自然不写行。永不抛错：
 * 写失败按 auditWarn 口径警告，回答本身不受影响。
 */
export function recordAnswerUsage(
  home: string,
  usage: unknown,
  caller: string,
  callerClass?: McpAnswerTier,
): void {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return;
  const u = usage as Record<string, unknown>;
  const calls = Math.floor(numOrNull(u["calls"]) ?? 0);
  const prompt = numOrNull(u["prompt_tokens"]);
  const completion = numOrNull(u["completion_tokens"]);
  const total = numOrNull(u["total_tokens"]);
  const spent = numOrNull(u["spent_usd"]);
  const model = typeof u["model"] === "string" && u["model"].trim() ? u["model"].trim().slice(0, 128) : null;
  // recordDelta 只读 calls 与三个 token 字段；其余快照字段按实报有无填，
  // 不编造样本数之外的数字。
  const snap: UsageSnapshot = {
    calls,
    reported_calls: total !== null || prompt !== null || completion !== null ? calls : 0,
    missing_calls: total !== null || prompt !== null || completion !== null ? 0 : calls,
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: total,
    prompt_samples: prompt !== null ? 1 : 0,
    completion_samples: completion !== null ? 1 : 0,
    total_samples: total !== null ? 1 : 0,
    last_prompt_tokens: prompt,
    context_window_tokens: null,
    context_remaining_tokens: null,
    context_window_source: "unknown",
    context_window_model: model,
  };
  const tier = answerTierForCaller(caller, callerClass);
  try {
    const rec = new UsageLedger(home).recordDelta(
      snap, null, spent, null, model, undefined, null, null, `mcp-answer:${tier}`,
    );
    // undefined = 写盘失败（recordDelta 已写一行 stderr）；再按 auditWarn
    // 统一口径警告一次，让丢账当场可见。null = 零增量不写行，不是失败。
    if (rec === undefined) warnAuditWriteFailure("用量账本（mcp answer）");
  } catch (err) {
    warnAuditWriteFailure("用量账本（mcp answer）", err);
  }
}
