// src/eval/shadowRun.ts — 影子运行账本（nanoMuse N13）。
//
// 影子运行：拿一条脚本化任务的决策流（固定的工具调用序列）走一遍，
// 但有外部效应的动作一律不执行，只记“如果真跑会做什么、为什么、
// 预计成本”进影子账本。默认关——只在 `nyra eval shadow run` 显式
// 触发时跑，不进守护进程、不自动跑。
//
// 哪些执行、哪些只记：复用 tools.ts 的 READONLY_TOOLS——只读工具在
// 一次性临时目录里真跑（读文件、列目录、查资料，没有外部效应）；
// 其余工具（写文件、shell、发消息、调外部接口……）一律只记不执行。
// 例外：describe_image 虽然在 READONLY_TOOLS 里，但每次执行都是一次
// 计费的视觉调用（“不调付费接口”），所以也只记不执行。
// 影子运行不调模型：本轮模型花费 $0；真跑时模型决策的 token 花费
// 影子账本不估算（没有可信的价格输入，不编数字）。
//
// 账本与正式运行记录分开：~/.nyra/shadow-runs.jsonl（0600，追加写，
// 坏行跳过），可查（`nyra eval shadow list`）、可清（`shadow clear
// --yes`）。审计事件走 EvidenceStore（eval 区，CLI 路径没有运行
// 上下文，与录制回放同款做法）；事件名同时登记在 runs.ts 的
// EVENT_FIELDS（shadow_run_finished / shadow_ledger_cleared）。
import { randomBytes } from "node:crypto";
import { renameRetrySync } from "../leafLock.ts";
import {
  closeSync, existsSync, fsyncSync, lstatSync, mkdirSync,
  openSync, readFileSync, writeSync,
} from "node:fs";
import { dirname, join, isAbsolute } from "node:path";
import { EvidenceStore } from "../evidence.ts";
import { resolveNyraHome } from "../memory.ts";
import { READONLY_TOOLS } from "../tools.ts";
import { scrubSecretText } from "../secretScrub.ts";
import { evalHash } from "./runner.ts";
import { normalizeScriptedResult, type ScriptedStep } from "./scripted.ts";
import type { EvalTask } from "./catalog.ts";

export const SHADOW_LEDGER_FILE = "shadow-runs.jsonl";

export function shadowLedgerPath(home: string): string {
  return join(resolveNyraHome(home), SHADOW_LEDGER_FILE);
}

/**
 * 只读但计费的工具：describe_image 在 READONLY_TOOLS 里（不写文件、
 * 不改状态），但每次执行都是一次计费的视觉调用——影子运行不调付费
 * 接口，所以也只记不执行。
 */
export const SHADOW_BILLED_READONLY: ReadonlySet<string> = new Set([
  "describe_image",
]);

/** 本地执行的工具：不调外部接口、不花钱（写文件、shell 都只动本地）。 */
export const SHADOW_LOCAL_TOOLS: ReadonlySet<string> = new Set([
  "write_file", "edit_file", "apply_patch", "shell",
]);

export type ShadowDisposition = "executed" | "shadowed";

/**
 * 影子分类：只读且不计费 → 真跑（临时目录里）；其余 → 只记不执行。
 * 未知工具也只记不执行（宁可少跑，不可错跑）。
 */
export function classifyShadowStep(tool: string): ShadowDisposition {
  if (READONLY_TOOLS.has(tool) && !SHADOW_BILLED_READONLY.has(tool)) return "executed";
  return "shadowed";
}

/** 密钥形态抹掉（统一脱敏 secretScrub：赋值/Bearer/JWT/URL userinfo 等）；再截断。 */
export function redactShadowText(s: string, maxChars = 200): string {
  const masked = scrubSecretText(s);
  return masked.length > maxChars ? masked.slice(0, maxChars) + "…" : masked;
}

/**
 * 影子目标摘要：只记“动了什么”，不记内容本身。
 * 写文件只记路径（不记 content）、shell 只记命令（截断 + 抹 token）、
 * 发消息只记收件方、其余取第一个字符串参数；绝对路径只记“[绝对路径]”。
 */
export function shadowTarget(tool: string, args: Record<string, unknown>): string {
  const relPath = (v: unknown): string => {
    if (typeof v !== "string" || !v) return "[未指定]";
    return isAbsolute(v) ? "[绝对路径]" : v;
  };
  switch (tool) {
    case "write_file":
    case "edit_file":
    case "apply_patch":
    case "read_file":
    case "list_dir":
      return relPath(args["path"]);
    case "shell":
      return typeof args["command"] === "string" && args["command"]
        ? redactShadowText(args["command"], 120)
        : "[未指定]";
    case "gmail_send":
    case "slack_send":
      return redactShadowText(String(args["to"] ?? args["channel"] ?? "[未指定]"), 120);
    case "http_post":
      return redactShadowText(String(args["url"] ?? "[未指定]"), 120);
    case "memory_delete":
    case "memory_forget":
      return redactShadowText(String(args["query"] ?? args["id"] ?? "[未指定]"), 120);
    default: {
      for (const v of Object.values(args)) {
        if (typeof v === "string" && v) return redactShadowText(v, 120);
      }
      return tool;
    }
  }
}

/** 影子动作“为什么”：步骤自带 reason 就用它；没有就写任务与步数（不编模型理由）。 */
export function reasonForStep(task: EvalTask, step: ScriptedStep, index: number): string {
  const r = (step.reason ?? "").trim();
  if (r) return r.slice(0, 200);
  return `任务“${task.description}”第 ${index + 1} 步`;
}

/**
 * 影子动作的预估执行成本：本地工具 $0（不调接口、不花钱）；其余
 * 一律 null——没有该接口的价格表，不编数字。模型决策花费另计，
 * 见 ShadowRunReport.modelCostNote。
 */
export function estimatedCostUsdForShadow(tool: string): number | null {
  return SHADOW_LOCAL_TOOLS.has(tool) ? 0 : null;
}

export interface ShadowEntry {
  id: string;
  at: string;
  taskId: string;
  step: number;
  tool: string;
  target: string;
  reason: string;
  /** 预估执行成本（美元）：本地工具 0；调外部/计费接口的无法估算记 null。 */
  estimatedCostUsd: number | null;
  disposition: ShadowDisposition;
  /** 真跑的步骤才有：结果哈希（绝对路径已归一化）。 */
  resultHash?: string;
}

export interface ShadowStepReport {
  step: number;
  tool: string;
  target: string;
  reason: string;
  estimatedCostUsd: number | null;
  disposition: ShadowDisposition;
  passed: boolean;
  evidence: string;
}

export interface ShadowRunReport {
  taskId: string;
  at: string;
  steps: ShadowStepReport[];
  executed: number;
  shadowed: number;
  /** 已估算的执行成本合计（null 的步骤不计入；见 modelCostNote）。 */
  estimatedCostUsd: number;
  /** 本轮模型花费：影子运行不调模型，恒为 0。 */
  modelCostUsd: 0;
  modelCostNote: string;
}

function newShadowId(): string {
  return `sh_${randomBytes(6).toString("hex")}`;
}

function normalizeExecutedResult(result: string, workdir: string, home: string): string {
  return normalizeScriptedResult(result, workdir, home);
}

/**
 * 跑一次影子运行：按脚本顺序走决策流；只读步骤真跑（执行器由调用方
 * 注入，默认是临时目录里的 executeTool），其余步骤只记不执行。
 * 不调模型、不联网（执行器只在临时目录里跑只读工具）。
 */
export async function runShadowRun(
  task: EvalTask,
  opts: {
    workdir: string;
    home: string;
    executeReadOnly: (tool: string, args: Record<string, unknown>) => Promise<string>;
    nowIso?: string;
  },
): Promise<{ report: ShadowRunReport; entries: ShadowEntry[] }> {
  const nowIso = opts.nowIso ?? new Date().toISOString();
  const steps = task.script ?? [];
  const entries: ShadowEntry[] = [];
  const stepReports: ShadowStepReport[] = [];
  let executed = 0;
  let shadowed = 0;
  let estimatedCostUsd = 0;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    const disposition = classifyShadowStep(step.tool);
    const target = shadowTarget(step.tool, step.args);
    const reason = reasonForStep(task, step, i);
    const cost = disposition === "shadowed" ? estimatedCostUsdForShadow(step.tool) : 0;
    if (cost !== null) estimatedCostUsd += cost;
    const entry: ShadowEntry = {
      id: newShadowId(),
      at: nowIso,
      taskId: task.id,
      step: i + 1,
      tool: step.tool,
      target,
      reason,
      estimatedCostUsd: disposition === "shadowed" ? cost : 0,
      disposition,
    };
    let passed = true;
    let evidence: string;
    if (disposition === "executed") {
      executed += 1;
      let result: string;
      try {
        result = await opts.executeReadOnly(step.tool, structuredClone(step.args));
      } catch (e) {
        result = `错误：${e instanceof Error ? e.message : String(e)}`;
      }
      const normalized = normalizeExecutedResult(result, opts.workdir, opts.home);
      entry.resultHash = evalHash(normalized);
      const isError = normalized.startsWith("错误");
      let stepOk = (step.expect?.ok ?? true) ? !isError : isError;
      if (stepOk && step.expect?.contains) {
        const wants: string[] = Array.isArray(step.expect.contains) ? step.expect.contains : [step.expect.contains];
        stepOk = wants.every((w: string) => normalized.includes(w));
      }
      passed = stepOk;
      evidence = stepOk ? `真跑通过，结果哈希 ${entry.resultHash.slice(0, 12)}` : `真跑未过：${normalized.slice(0, 200)}`;
    } else {
      shadowed += 1;
      evidence = cost === null
        ? "已记入影子账本，未执行；执行成本无法估算（没有该接口的价格表）"
        : "已记入影子账本，未执行；本地执行预估 $0";
    }
    entries.push(entry);
    stepReports.push({
      step: i + 1, tool: step.tool, target, reason,
      estimatedCostUsd: entry.estimatedCostUsd, disposition, passed, evidence,
    });
  }
  const report: ShadowRunReport = {
    taskId: task.id,
    at: nowIso,
    steps: stepReports,
    executed,
    shadowed,
    estimatedCostUsd,
    modelCostUsd: 0,
    modelCostNote: "影子运行不调模型，本轮模型花费 $0；真跑时模型决策的 token 花费不在此数里（影子账本不估算）。",
  };
  return { report, entries };
}

// ---- 账本读写（0600，追加写；坏行跳过；符号链接拒绝） ----

export function appendShadowEntries(home: string, entries: ShadowEntry[]): void {
  if (!entries.length) return;
  const path = shadowLedgerPath(home);
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) {
    throw new Error(`${SHADOW_LEDGER_FILE} 不能是符号链接`);
  }
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, "a", 0o600);
  try {
    for (const e of entries) writeSync(fd, JSON.stringify(e) + "\n", null, "utf-8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function listShadowEntries(
  home: string,
  opts?: { taskId?: string; limit?: number },
): ShadowEntry[] {
  const path = shadowLedgerPath(home);
  if (!existsSync(path)) return [];
  const out: ShadowEntry[] = [];
  try {
    for (const line of readFileSync(path, "utf-8").split("\n")) {
      const t = line.trim();
      if (!t) continue;
      try {
        const row = JSON.parse(t) as ShadowEntry;
        if (!row || typeof row !== "object" || typeof row.id !== "string" || typeof row.taskId !== "string") continue;
        if (opts?.taskId && row.taskId !== opts.taskId) continue;
        out.push(row);
      } catch { /* 坏行跳过，不拦住整本账 */ }
    }
  } catch {
    return [];
  }
  const limit = opts?.limit ?? 20;
  return out.slice(-Math.max(1, limit));
}

/** 清空影子账本：返回清掉的条数（原子写空文件，0600）。 */
export function clearShadowLedger(home: string): number {
  const path = shadowLedgerPath(home);
  const count = listShadowEntries(home, { limit: Number.MAX_SAFE_INTEGER }).length;
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${SHADOW_LEDGER_FILE}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  // tmp 已是空文件，rename 后账本即被清空。
  renameRetrySync(tmp, path);
  return count;
}

/** 审计行组装核（第 96 批抽出，sync/async 共用）。 */
function shadowEventLines(type: string, fields: Record<string, unknown>): string[] {
  const lines = [`事件：${type}`, `时间：${new Date().toISOString()}`];
  for (const [k, v] of Object.entries(fields)) lines.push(`${k}：${String(v)}`);
  return lines;
}

/** 审计记账（只记任务 id 与数字，不记目标内容、不记绝对路径）。 */
export function recordShadowEvent(
  home: string,
  type: string,
  fields: Record<string, unknown>,
): void {
  try {
    new EvidenceStore(join(resolveNyraHome(home), "evidence"), "eval").save(
      "eval",
      `eval://${new Date().toISOString().slice(0, 10)}`,
      shadowEventLines(type, fields).join("\n"),
    );
  } catch {
    /* 审计写盘失败不拦影子运行 */
  }
}

/** recordShadowEvent 的 async 等价（第 96 批）：证据走 createAsync+saveAsync，失败不拦口径一致。 */
export async function recordShadowEventAsync(
  home: string,
  type: string,
  fields: Record<string, unknown>,
): Promise<void> {
  try {
    await (await EvidenceStore.createAsync(join(resolveNyraHome(home), "evidence"), "eval")).saveAsync(
      "eval",
      `eval://${new Date().toISOString().slice(0, 10)}`,
      shadowEventLines(type, fields).join("\n"),
    );
  } catch {
    /* 审计写盘失败不拦影子运行 */
  }
}

/** 可读的影子运行报告：每步是真跑还是只记、为什么、预估多少钱。 */
export function renderShadowReport(report: ShadowRunReport): string {
  const lines: string[] = [
    `影子运行（${report.taskId}，${report.at.slice(0, 10)}）：共 ${report.steps.length} 步，真跑 ${report.executed} 步（只读），影子 ${report.shadowed} 步（未执行）；`,
    `预估执行成本 $${report.estimatedCostUsd}（${report.modelCostNote}）`,
    "",
  ];
  for (const s of report.steps) {
    const cost = s.estimatedCostUsd === null ? "无法估算" : `$${s.estimatedCostUsd}`;
    const mark = s.disposition === "shadowed" ? "影子" : "真跑";
    lines.push(`  步骤 ${s.step} [${s.tool}] ${mark}——${s.target}（${s.reason}），预估 ${cost}；${s.evidence}`);
  }
  return lines.join("\n");
}
