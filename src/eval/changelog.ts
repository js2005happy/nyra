// src/eval/changelog.ts — 评测结果进 CHANGELOG（十年清单第 7 项）。
//
//   nyra eval changelog <报告.json> 读一份已完成的报告，在 CHANGELOG.md
//   的“未发布”一节下追加一条评测结果。同一个报告 id 只记一次；报告
//   没跑完、CHANGELOG 里没有“未发布”一节时拒绝写入。纯文件操作，
//   不调模型、不联网。
import { readFileSync, writeFileSync } from "node:fs";
import type { EvalReport } from "./runner.ts";

export class EvalChangelogError extends Error {}

function pct(rate: number | null): string {
  return rate === null ? "未知" : `${(rate * 100).toFixed(1)}%`;
}

function fmtUsd(v: number | null, unknown: number): string {
  if (v === null) return `未知（${unknown} 项未知）`;
  return "$" + v.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
}

function fmtInt(v: number | null, unknown: number): string {
  if (v === null) return `未知（${unknown} 项未知）`;
  return String(v);
}

function fmtTokens(report: EvalReport): string {
  const s = report.summary;
  const p = fmtInt(s.promptTokens ?? null, s.unknownPromptTokenAttempts ?? 0);
  const c = fmtInt(s.completionTokens ?? null, s.unknownCompletionTokenAttempts ?? 0);
  const t = fmtInt(s.totalTokens ?? null, s.unknownTotalTokenAttempts ?? 0);
  return `${p} / ${c} / ${t}`;
}

/** 一条评测结果的 CHANGELOG 子弹（不带换行结尾）。 */
export function buildEvalChangelogEntry(
  report: EvalReport,
  reportRelPath?: string,
): string {
  if (!report.finishedAt)
    throw new EvalChangelogError(`评测报告 ${report.id} 还没跑完，不能进 CHANGELOG`);
  const s = report.summary;
  const passes = report.passes ?? s.passes ?? 1;
  const date = (report.finishedAt ?? report.createdAt).slice(0, 10);
  const parts = [
    `金标评测 ${date}（${report.suite}，${report.conditions.provider}/${report.conditions.model}）`,
    `首轮通过 ${s.passed}/${s.total}（${pct(s.successRateAll)}）`,
  ];
  if (passes > 1)
    parts.push(`pass^${passes} ${s.passK}/${s.total}（${pct(s.passKRateAll)}）`);
  parts.push(
    `调用 ${fmtInt(s.modelCalls, s.unknownModelCallAttempts)} 次`,
    `token ${fmtTokens(report)}`,
    `费用 ${fmtUsd(s.spentUsd, s.unknownCostAttempts)}`,
    `人工介入 ${fmtInt(s.interventions, s.unknownInterventionAttempts)} 次`,
  );
  if (s.blocked > 0) parts.push(`阻塞 ${s.blocked} 题`);
  const tail = reportRelPath
    ? `；报告 ${report.id}（${reportRelPath}）`
    : `；报告 ${report.id}`;
  return `- ${parts.join("，")}${tail}。`;
}

/**
 * 把一条评测结果追加到 CHANGELOG.md 的“未发布”一节（紧跟标题行之后）。
 * 同一个报告 id 已在文件里时拒绝重复写入。
 */
export function appendEvalChangelogEntry(
  changelogPath: string,
  report: EvalReport,
  reportRelPath?: string,
): string {
  const entry = buildEvalChangelogEntry(report, reportRelPath);
  let text: string;
  try {
    text = readFileSync(changelogPath, "utf-8");
  } catch {
    throw new EvalChangelogError(`CHANGELOG 读不出来：${changelogPath}`);
  }
  if (text.includes(report.id))
    throw new EvalChangelogError(`评测报告 ${report.id} 已在 CHANGELOG 里，不重复写`);
  const lines = text.split("\n");
  const idx = lines.findIndex((l) => l.startsWith("## 未发布"));
  if (idx < 0)
    throw new EvalChangelogError("CHANGELOG 里没有“未发布”一节，先加一节再记评测结果");
  lines.splice(idx + 1, 0, "", entry);
  writeFileSync(changelogPath, lines.join("\n"), "utf-8");
  return entry;
}
