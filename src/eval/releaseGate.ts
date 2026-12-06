// src/eval/releaseGate.ts — 发版前金标门禁（十年清单第 7 项）。
//
//   发版（打 tag）之前须有一份新鲜的 pass^3 全过报告：
//     - 套件是内置 20 题 nyra-real-tasks-v1；
//     - pass 轮数是 3，且 pass^3 全过（passKRateAll === 1）；
//     - 源码版本等于当前 HEAD（代码一改就失效）；
//     - 报告已跑完，且同目录有成本－质量表（-pareto.md）。
//   纯本地检查，不调模型、不联网；发版是人工动作，CI 不跑真评测。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { paretoFilename } from "./pareto.ts";
import type { EvalReport } from "./runner.ts";

export interface ReleaseEvalCheck {
  ok: boolean;
  reason: string;
  reportPath?: string;
  reportId?: string;
}

/** 在评测结果目录里找一份能放行的 pass^3 报告。 */
export function findReleaseEvalReport(
  evalDir: string,
  headRevision: string,
): ReleaseEvalCheck {
  let files: string[];
  try {
    files = readdirSync(evalDir).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return { ok: false, reason: `评测结果目录不存在：${evalDir}` };
  }
  const candidates: { path: string; report: EvalReport }[] = [];
  for (const f of files) {
    const path = join(evalDir, f);
    try {
      const report = JSON.parse(readFileSync(path, "utf-8")) as EvalReport;
      if (report?.schemaVersion !== 1) continue;
      candidates.push({ path, report });
    } catch {
      continue;
    }
  }
  if (!candidates.length)
    return { ok: false, reason: `目录 ${evalDir} 里没有可读的评测报告` };
  const pass3 = candidates.filter(
    (c) =>
      c.report.suite === "nyra-real-tasks-v1" &&
      (c.report.passes ?? c.report.summary?.passes ?? 1) === 3,
  );
  if (!pass3.length)
    return {
      ok: false,
      reason:
        "没有 pass^3 报告：先跑 bun run scripts/eval.ts run --out <报告.json> --passes 3",
    };
  const fresh = pass3.filter(
    (c) => c.report.sourceRevision === headRevision,
  );
  if (!fresh.length) {
    const latest = pass3
      .sort((a, b) =>
        String(b.report.createdAt ?? "").localeCompare(
          String(a.report.createdAt ?? ""),
        ),
      )[0]!;
    return {
      ok: false,
      reason: `最新 pass^3 报告 ${latest.report.id} 的源码版本是 ${latest.report.sourceRevision}，与当前 HEAD ${headRevision} 不符（代码改过就须重跑）`,
    };
  }
  fresh.sort((a, b) =>
    String(b.report.createdAt ?? "").localeCompare(
      String(a.report.createdAt ?? ""),
    ),
  );
  const best = fresh[0]!;
  if (!best.report.finishedAt)
    return { ok: false, reason: `pass^3 报告 ${best.report.id} 还没跑完` };
  if ((best.report.summary?.passKRateAll ?? 0) !== 1)
    return {
      ok: false,
      reason: `pass^3 报告 ${best.report.id} 没全过（pass^3 通过率 ${best.report.summary?.passKRateAll ?? "未知"}），修好失败项后重跑`,
    };
  if (!existsSync(paretoFilename(best.path)))
    return {
      ok: false,
      reason: `pass^3 报告 ${best.report.id} 缺成本－质量表（${paretoFilename(best.path)} 不存在）`,
    };
  return {
    ok: true,
    reason: `pass^3 全过：报告 ${best.report.id}（${best.report.conditions.provider}/${best.report.conditions.model}，源码版本 ${best.report.sourceRevision}）`,
    reportPath: best.path,
    reportId: best.report.id,
  };
}
