// src/eval/pareto.ts — 成本－质量报告（固定格式，十年清单第 7 项）。
//
//   每次评测一张表：成功率＋调用次数＋token＋费用＋人工介入次数。
//   未知项写“未知（N 项未知）”，不补 0。纯函数，不调模型、不花 token。
import type { EvalReport } from "./runner.ts";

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

/** 报告 JSON 同目录的成本－质量表文件名：<名>-pareto.md。 */
export function paretoFilename(reportPath: string): string {
  return reportPath.endsWith(".json")
    ? reportPath.slice(0, -".json".length) + "-pareto.md"
    : reportPath + "-pareto.md";
}

/** 固定格式的成本－质量表（Markdown）。 */
export function renderEvalPareto(report: EvalReport): string {
  const s = report.summary;
  const passes = report.passes ?? s.passes ?? 1;
  const lines: string[] = [
    "# 成本－质量报告",
    "",
    `- 套件：${report.suite}`,
    `- 报告：${report.id}`,
    `- 模型：${report.conditions.provider}/${report.conditions.model}`,
    `- 源码版本：${report.sourceRevision}`,
    `- 跑完时间：${report.finishedAt ?? "未跑完"}`,
    "",
    "| 指标 | 数值 |",
    "| --- | --- |",
    `| 首轮通过率 | ${s.passed}/${s.total}（${pct(s.successRateAll)}） |`,
  ];
  if (passes > 1) {
    lines.push(
      `| pass^${passes} 通过率 | ${s.passK}/${s.total}（${pct(s.passKRateAll)}，已执行题里 ${pct(s.passKRate)}） |`,
    );
  }
  lines.push(
    `| 执行覆盖 | ${s.executed}/${s.total}（${pct(s.executionCoverage)}） |`,
    `| 模型调用次数 | ${fmtInt(s.modelCalls, s.unknownModelCallAttempts)} |`,
    `| Token（prompt / completion / 合计） | ${fmtTokens(report)} |`,
    `| 费用 | ${fmtUsd(s.spentUsd, s.unknownCostAttempts)} |`,
    `| 人工介入次数 | ${fmtInt(s.interventions, s.unknownInterventionAttempts)} |`,
    `| 重试挽回 | ${s.recoveredOnRetry} |`,
    `| 总耗时 | ${s.durationMs} ms（墙钟 ${report.wallDurationMs} ms） |`,
    "",
    "未知项不补 0；token 与费用只记模型实报的数字。",
    "",
  );
  return lines.join("\n");
}
