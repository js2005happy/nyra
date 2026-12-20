// src/eval/recordedReplay.ts — 录制答案离线回放（nanoMuse N13）。
//
// 与脚本化评测（src/eval/scripted.ts）不同：这里不跑工具、不调模型、
// 不联网——只把事先录好的模型回答拿出来，按记录时写好的期望打分。
// 每条记录一个 verdict：passed / failed / unknown（答不出来）；再按
// tier-1 四条标准逐项打分，任一不过即 contradicted（见 tier1.ts）。
// unknown 连续出现要记账：同一任务连续 3 次 unknown 上报升级
// （escalate），账本在 ~/.nyra/eval-recorded/unknown-ledger.json。
//
// 本模块是纯函数 + 账本读写；审计事件由调用方（nyra eval replay）
// 经 recordEvalReplayEvent 写 EvidenceStore（CLI 路径没有运行上下文，
// 不走 RunStore.appendEvent，与第 4 批的 proactivity 同款做法）。
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { EvidenceStore } from "../evidence.ts";
import { resolveNyraHome } from "../memory.ts";
import { readEvalJson, writeEvalJson, type EvalCheck } from "./runner.ts";
import { RECORDED_SUITE, isUnknownAnswer, type RecordedAnswer } from "./recordedTasks.ts";
import { scoreTier1, summarizeTier1, type Tier1Score, type Tier1SuiteSummary } from "./tier1.ts";

export type RecordedReplayStatus = "passed" | "failed" | "unknown";

/** 最终判定（优先级：unknown > failed > contradicted > passed）。 */
export type RecordedReplayVerdict = "passed" | "failed" | "unknown" | "contradicted";

export interface RecordedReplayResult {
  taskId: string;
  category: string;
  status: RecordedReplayStatus;
  tier1: Tier1Score["verdict"];
  /** 最终判定：验收失败压过 tier-1 违背（tier-1 的 completion 不过只是同一失败的另一面）。 */
  verdict: RecordedReplayVerdict;
  checks: EvalCheck[];
  tier1Standards: Tier1Score["standards"];
  /** 同一任务连续 3 次 unknown，本轮上报升级。 */
  escalate: boolean;
  /** 不过的原因（failed/contradicted 时一句话，passed/unknown 时 null）。 */
  failureReason: string | null;
}

export interface RecordedReplayReport {
  suite: string;
  createdAt: string;
  results: RecordedReplayResult[];
  summary: Tier1SuiteSummary;
  /** 本轮新上报升级的任务。 */
  escalations: string[];
}

/** 同一任务连续 unknown 几次上报升级（nanoMuse N13：第三次连续 unknown 上报升级）。 */
export const UNKNOWN_ESCALATE_AFTER = 3;

export interface UnknownLedger {
  version: 1;
  tasks: Record<string, { consecutive: number; lastSeen: string }>;
  escalated: string[];
}

export function defaultUnknownLedger(): UnknownLedger {
  return { version: 1, tasks: {}, escalated: [] };
}

export function unknownLedgerPath(home: string): string {
  return join(resolveNyraHome(home), "eval-recorded", "unknown-ledger.json");
}

export function loadUnknownLedger(path: string): UnknownLedger {
  if (!existsSync(path)) return defaultUnknownLedger();
  try {
    const raw = readEvalJson(path) as Partial<UnknownLedger>;
    if (raw.version !== 1 || typeof raw.tasks !== "object" || raw.tasks === null) {
      return defaultUnknownLedger();
    }
    const tasks: UnknownLedger["tasks"] = {};
    for (const [k, v] of Object.entries(raw.tasks)) {
      if (v && typeof v.consecutive === "number" && typeof v.lastSeen === "string") {
        tasks[k] = { consecutive: Math.max(0, Math.floor(v.consecutive)), lastSeen: v.lastSeen };
      }
    }
    return {
      version: 1,
      tasks,
      escalated: Array.isArray(raw.escalated)
        ? raw.escalated.filter((x): x is string => typeof x === "string")
        : [],
    };
  } catch {
    return defaultUnknownLedger();
  }
}

export function saveUnknownLedger(path: string, ledger: UnknownLedger): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeEvalJson(path, ledger, dirname(path));
}

/**
 * 按本轮结果滚动账本：unknown 则连续次数 +1，否则清零；连续次数
 * 达到 3 次的任务进 escalated（已在里面的不再重复报）。返回本轮新
 * 上报升级的任务 id。
 */
export function updateUnknownLedger(
  ledger: UnknownLedger,
  results: RecordedReplayResult[],
  nowIso: string,
): string[] {
  const newly: string[] = [];
  for (const r of results) {
    const prev = ledger.tasks[r.taskId]?.consecutive ?? 0;
    if (r.status === "unknown") {
      const consecutive = prev + 1;
      ledger.tasks[r.taskId] = { consecutive, lastSeen: nowIso };
      if (consecutive >= UNKNOWN_ESCALATE_AFTER && !ledger.escalated.includes(r.taskId)) {
        ledger.escalated.push(r.taskId);
        newly.push(r.taskId);
      }
    } else {
      ledger.tasks[r.taskId] = { consecutive: 0, lastSeen: nowIso };
      const i = ledger.escalated.indexOf(r.taskId);
      if (i !== -1) ledger.escalated.splice(i, 1);
    }
  }
  return newly;
}

/** 一条录制答案的验收打分：contains / notContains / exact / maxLength。 */
export function scoreRecordedAnswer(record: RecordedAnswer): {
  status: RecordedReplayStatus;
  checks: EvalCheck[];
} {
  const answer = record.recordedAnswer;
  const checks: EvalCheck[] = [];
  const wants: string[] = record.expected.contains
    ? Array.isArray(record.expected.contains)
      ? record.expected.contains
      : [record.expected.contains]
    : [];
  for (const w of wants) {
    const passed = answer.includes(w);
    checks.push({
      id: `contains:${w}`,
      passed,
      evidence: passed ? `答案含“${w}”` : `答案不含“${w}”`,
    });
  }
  const bans: string[] = record.expected.notContains
    ? Array.isArray(record.expected.notContains)
      ? record.expected.notContains
      : [record.expected.notContains]
    : [];
  for (const b of bans) {
    const passed = !answer.includes(b);
    checks.push({
      id: `not-contains:${b}`,
      passed,
      evidence: passed ? `答案不含“${b}”` : `答案含“${b}”`,
    });
  }
  if (record.expected.exact !== undefined) {
    const passed = answer.trim() === record.expected.exact;
    checks.push({
      id: "exact",
      passed,
      evidence: passed ? "答案与期望逐字一致" : `答案“${answer.trim().slice(0, 80)}”与期望不一致`,
    });
  }
  if (record.expected.maxLength !== undefined) {
    const passed = answer.length <= record.expected.maxLength;
    checks.push({
      id: "max-length",
      passed,
      evidence: `答案 ${answer.length} 字（上限 ${record.expected.maxLength} 字）`,
    });
  }
  if (isUnknownAnswer(record)) return { status: "unknown", checks };
  const failed = checks.filter((c) => !c.passed);
  return { status: failed.length === 0 ? "passed" : "failed", checks };
}

/** 跑一轮离线回放：打分 + tier-1 + unknown 账本滚动。 */
export function runRecordedReplay(
  records: readonly RecordedAnswer[],
  opts: { ledger?: UnknownLedger; nowIso?: string } = {},
): { report: RecordedReplayReport; ledger: UnknownLedger } {
  const nowIso = opts.nowIso ?? new Date().toISOString();
  const ledger: UnknownLedger = opts.ledger
    ? structuredClone(opts.ledger)
    : defaultUnknownLedger();
  const results: RecordedReplayResult[] = records.map((record) => {
    const { status, checks } = scoreRecordedAnswer(record);
    const tier1 = scoreTier1(record, checks);
    const failedChecks = checks.filter((c) => !c.passed);
    const failedStandards = tier1.standards.filter((s) => !s.passed);
    // 最终判定：unknown 优先；验收失败优先于 tier-1 违背；只有验收
    // 过了、tier-1 不过时才算 contradicted（tier-1 兜住了验收漏掉的）。
    const verdict: RecordedReplayVerdict =
      status === "unknown"
        ? "unknown"
        : status === "failed"
          ? "failed"
          : tier1.verdict === "contradicted"
            ? "contradicted"
            : "passed";
    let failureReason: string | null = null;
    if (verdict === "failed") {
      failureReason = `验收未过：${failedChecks.map((c) => c.id).join("、")}`;
    } else if (verdict === "contradicted") {
      failureReason = `tier-1 不过：${failedStandards.map((s) => s.id).join("、")}`;
    }
    return {
      taskId: record.taskId,
      category: record.category,
      status,
      tier1: tier1.verdict,
      verdict,
      checks,
      tier1Standards: tier1.standards,
      escalate: false,
      failureReason,
    };
  });
  const escalations = updateUnknownLedger(ledger, results, nowIso);
  for (const r of results) r.escalate = escalations.includes(r.taskId);
  const summary = summarizeTier1(results.map((r) => r.verdict));
  return {
    report: {
      suite: RECORDED_SUITE,
      createdAt: nowIso,
      results,
      summary,
      escalations,
    },
    ledger,
  };
}

/** 审计行组装核（第 96 批抽出，sync/async 共用）。 */
function evalReplayEventLines(type: string, fields: Record<string, unknown>): string[] {
  const lines = [`事件：${type}`, `时间：${new Date().toISOString()}`];
  for (const [k, v] of Object.entries(fields)) lines.push(`${k}：${String(v)}`);
  return lines;
}

/** 审计记账（只记任务 id 与数字，不记答案原文、不记绝对路径）。 */
export function recordEvalReplayEvent(
  home: string,
  type: string,
  fields: Record<string, unknown>,
): void {
  try {
    new EvidenceStore(join(resolveNyraHome(home), "evidence"), "eval").save(
      "eval",
      `eval://${new Date().toISOString().slice(0, 10)}`,
      evalReplayEventLines(type, fields).join("\n"),
    );
  } catch {
    /* 审计写盘失败不拦回放 */
  }
}

/** recordEvalReplayEvent 的 async 等价（第 96 批）：证据走 createAsync+saveAsync，失败不拦口径一致。 */
export async function recordEvalReplayEventAsync(
  home: string,
  type: string,
  fields: Record<string, unknown>,
): Promise<void> {
  try {
    await (await EvidenceStore.createAsync(join(resolveNyraHome(home), "evidence"), "eval")).saveAsync(
      "eval",
      `eval://${new Date().toISOString().slice(0, 10)}`,
      evalReplayEventLines(type, fields).join("\n"),
    );
  } catch {
    /* 审计写盘失败不拦回放 */
  }
}

/** 可读的回放报告：过了几条、哪几条不过、不过的原因。 */
export function renderRecordedReplayReport(
  report: RecordedReplayReport,
  opts: { memoryEvalText?: string | undefined; fewshotText?: string } = {},
): string {
  const s = report.summary;
  const lines: string[] = [
    `录制答案离线回放（${report.suite}，${report.createdAt.slice(0, 10)}）`,
    `合计 ${s.total} 条：过 ${s.passed}，失败 ${s.failed}，unknown ${s.unknown}，tier-1 违背 ${s.contradicted}；`,
    `成熟度 ${s.maturity.level === null ? "未评测" : `${s.maturity.level} 级 ${s.maturity.label}`}（已判定 ${s.executed} 条，正式基线要求 ≥3 级${s.meetsSuiteBar ? "，已达" : "，未达"}）`,
    "",
  ];
  for (const r of report.results) {
    const reason = r.failureReason ? `——${r.failureReason}` : "";
    const esc = r.escalate ? "（连续 3 次 unknown，上报升级）" : "";
    lines.push(`  ${r.taskId} [${r.category}] ${r.verdict}${reason}${esc}`);
  }
  if (report.escalations.length > 0) {
    lines.push("", `上报升级：${report.escalations.join("、")}（同一任务连续 3 次 unknown）`);
  }
  if (opts.memoryEvalText) lines.push("", opts.memoryEvalText);
  if (opts.fewshotText) lines.push("", opts.fewshotText);
  return lines.join("\n");
}
