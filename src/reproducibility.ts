// src/reproducibility.ts — 第 134 批：可复现 run 清单 + eval 回归对比 +
// 流水线账本 + 可观测导出汇总（第五梯队工程缺口）。
//
// 审计现状：eval 报告已有 conditions/environment/三哈希与 manifest
// （eval/scenarios.ts），telemetry 已有 Prometheus 文本与 OTLP/JSON
// 导出；缺的是 (1) 通用 run（非 eval）把模型/参数/工具/环境钉成
// 一份可校验清单，(2) 两份 eval 报告的逐题回归对比与流水线记录，
// (3) metrics+trace 一次导出的汇总形状。本模块只做本地确定性
// 拼装与校验：不调模型、不联网、不假装 OTel SDK/collector 已接
// （OTLP 载荷仍走 telemetry.buildOtlpPayload 的既有形状）。
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scrubSecretText } from "./secretScrub.ts";
import {
  buildOtlpPayload, TelemetryMetrics,
  type MetricsSnapshot, type TelemetrySpan,
} from "./telemetry.ts";
import type { EvalReport, EvalStatus } from "./eval/runner.ts";
import { appendLedgerLine, readLedgerAllLines } from "./resourceLimits.ts";

export class ReproducibilityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReproducibilityError";
  }
}

/** 稳定 JSON：对象键递归排序，数组保序；undefined 丢弃（同 JSON）。 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function fingerprintOf(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

const SECRET_KEY_RE = /(key|token|secret|password|passwd|auth|credential|cookie)/i;
const MAX_TOOLS = 512;
const MAX_ENV_KEYS = 128;

/** 参数/环境消毒：密钥类键或疑似密钥值 fail-closed 拒绝入清单
 * （清单是要能贴出来比对的，宁可拒绝也不脱敏后假装完整）。 */
function assertNoSecrets(obj: Record<string, unknown>, where: string): void {
  for (const [k, v] of Object.entries(obj)) {
    if (SECRET_KEY_RE.test(k)) {
      throw new ReproducibilityError(`${where} 含密钥类键「${k}」，拒绝写入可复现清单`);
    }
    if (typeof v === "string" && scrubSecretText(v) !== v) {
      throw new ReproducibilityError(`${where} 键「${k}」的值疑似密钥，拒绝写入可复现清单`);
    }
    if (v && typeof v === "object" && !Array.isArray(v)) {
      assertNoSecrets(v as Record<string, unknown>, where);
    }
  }
}

export interface RunToolPin {
  name: string;
  /** 工具版本或 schema 摘要；未知写 null，不编。 */
  version: string | null;
}

export interface RunManifestInput {
  model: { provider: string; id: string; digest?: string | null };
  /** 采样/上限等参数（temperature、maxTurns、seed…），原样钉住。 */
  params?: Record<string, unknown>;
  tools?: RunToolPin[];
  /** 环境指纹原料（node/bun 版本、平台、沙箱后端…），只记声明值。 */
  environment?: Record<string, string | null>;
  sourceRevision?: string | null;
}

export interface RunManifest {
  manifestVersion: 1;
  model: { provider: string; id: string; digest: string | null };
  params: Record<string, unknown>;
  tools: RunToolPin[];
  environment: Record<string, string | null>;
  sourceRevision: string | null;
  /** 对上面五项的 sha256（不含 createdAt，同一配置恒同指纹）。 */
  fingerprint: string;
  createdAt: string;
}

export function buildRunManifest(input: RunManifestInput, now = new Date()): RunManifest {
  if (!input.model?.provider?.trim() || !input.model?.id?.trim()) {
    throw new ReproducibilityError("run 清单须写明模型 provider 与 id");
  }
  const params = input.params ?? {};
  const environment = input.environment ?? {};
  assertNoSecrets(params, "params");
  assertNoSecrets(environment as Record<string, unknown>, "environment");
  if (Object.keys(environment).length > MAX_ENV_KEYS) {
    throw new ReproducibilityError(`environment 键数超上限 ${MAX_ENV_KEYS}`);
  }
  const seen = new Set<string>();
  const tools: RunToolPin[] = [];
  for (const t of input.tools ?? []) {
    if (!t.name?.trim()) throw new ReproducibilityError("工具钉版须有 name");
    if (seen.has(t.name)) throw new ReproducibilityError(`工具重复钉版：${t.name}`);
    seen.add(t.name);
    tools.push({ name: t.name, version: t.version ?? null });
  }
  if (tools.length > MAX_TOOLS) throw new ReproducibilityError(`工具数超上限 ${MAX_TOOLS}`);
  tools.sort((a, b) => (a.name < b.name ? -1 : 1));
  const core = {
    manifestVersion: 1 as const,
    model: {
      provider: input.model.provider,
      id: input.model.id,
      digest: input.model.digest ?? null,
    },
    params,
    tools,
    environment,
    sourceRevision: input.sourceRevision ?? null,
  };
  return { ...core, fingerprint: fingerprintOf(core), createdAt: now.toISOString() };
}

/** 复核清单指纹：改任一钉住项（或指纹本身）都验不过。 */
export function verifyRunManifest(m: RunManifest): boolean {
  if (!m || m.manifestVersion !== 1 || typeof m.fingerprint !== "string") return false;
  const { fingerprint: _f, createdAt: _c, ...core } = m;
  return fingerprintOf(core) === m.fingerprint;
}

export interface RunManifestDiff {
  sameFingerprint: boolean;
  modelChanged: boolean;
  paramsChangedKeys: string[];
  toolsAdded: string[];
  toolsRemoved: string[];
  toolsVersionChanged: string[];
  environmentChangedKeys: string[];
  sourceRevisionChanged: boolean;
}

function changedKeys(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((k) => canonicalJson(a[k]) !== canonicalJson(b[k])).sort();
}

export function diffRunManifests(a: RunManifest, b: RunManifest): RunManifestDiff {
  const aTools = new Map(a.tools.map((t) => [t.name, t.version]));
  const bTools = new Map(b.tools.map((t) => [t.name, t.version]));
  return {
    sameFingerprint: a.fingerprint === b.fingerprint,
    modelChanged: canonicalJson(a.model) !== canonicalJson(b.model),
    paramsChangedKeys: changedKeys(a.params, b.params),
    toolsAdded: [...bTools.keys()].filter((n) => !aTools.has(n)).sort(),
    toolsRemoved: [...aTools.keys()].filter((n) => !bTools.has(n)).sort(),
    toolsVersionChanged: [...aTools.keys()]
      .filter((n) => bTools.has(n) && aTools.get(n) !== bTools.get(n)).sort(),
    environmentChangedKeys: changedKeys(
      a.environment as Record<string, unknown>, b.environment as Record<string, unknown>),
    sourceRevisionChanged: a.sourceRevision !== b.sourceRevision,
  };
}

// ---- eval 回归对比 ----

export interface EvalTaskTransition {
  taskId: string;
  from: EvalStatus | "missing";
  to: EvalStatus | "missing";
}

export interface EvalComparison {
  baselineId: string;
  candidateId: string;
  suite: string;
  /** suite/conditions 不同则不可直接比，verdict 必为 incomparable。 */
  comparable: boolean;
  incomparableReasons: string[];
  regressions: EvalTaskTransition[];
  improvements: EvalTaskTransition[];
  unchanged: number;
  newTasks: string[];
  removedTasks: string[];
  successRateDelta: number | null;
  /** 任一回归、或通过率跌幅超阈值（默认 0）即 fail。 */
  verdict: "pass" | "fail" | "incomparable";
}

function firstStatus(report: EvalReport): Map<string, EvalStatus | "missing"> {
  const out = new Map<string, EvalStatus | "missing">();
  for (const r of report.results) out.set(r.taskId, r.attempts[0]?.status ?? "missing");
  return out;
}

export function compareEvalReports(
  baseline: EvalReport,
  candidate: EvalReport,
  opts: { maxSuccessRateDrop?: number } = {},
): EvalComparison {
  const reasons: string[] = [];
  if (baseline.suite !== candidate.suite) {
    reasons.push(`suite 不同（${baseline.suite} vs ${candidate.suite}）`);
  }
  if (baseline.conditionsHash !== candidate.conditionsHash) {
    reasons.push("conditionsHash 不同（模型/条件已变，分数不可直接比）");
  }
  if (baseline.catalogHash !== candidate.catalogHash) {
    reasons.push("catalogHash 不同（任务目录已变）");
  }
  const a = firstStatus(baseline);
  const b = firstStatus(candidate);
  const regressions: EvalTaskTransition[] = [];
  const improvements: EvalTaskTransition[] = [];
  let unchanged = 0;
  for (const [taskId, from] of a) {
    const to = b.get(taskId) ?? "missing";
    if (from === to) { unchanged += 1; continue; }
    const t = { taskId, from, to };
    if (from === "passed") regressions.push(t);
    else if (to === "passed") improvements.push(t);
    else regressions.push(t); // failed↔blocked/missing 互变也算退化面，明示
  }
  const newTasks = [...b.keys()].filter((id) => !a.has(id)).sort();
  const removedTasks = [...a.keys()].filter((id) => !b.has(id)).sort();
  const rateA = baseline.summary.successRateAll;
  const rateB = candidate.summary.successRateAll;
  const delta = rateA === null || rateB === null ? null : rateB - rateA;
  const comparable = reasons.length === 0;
  const maxDrop = opts.maxSuccessRateDrop ?? 0;
  const verdict = !comparable
    ? "incomparable"
    : regressions.length > 0 || (delta !== null && delta < -maxDrop)
      ? "fail"
      : "pass";
  const byId = (x: EvalTaskTransition, y: EvalTaskTransition) =>
    (x.taskId < y.taskId ? -1 : 1);
  return {
    baselineId: baseline.id,
    candidateId: candidate.id,
    suite: candidate.suite,
    comparable,
    incomparableReasons: reasons,
    regressions: regressions.sort(byId),
    improvements: improvements.sort(byId),
    unchanged,
    newTasks,
    removedTasks,
    successRateDelta: delta,
    verdict,
  };
}

// ---- eval 流水线账本 ----

export const EVAL_PIPELINE_FILE = "eval-pipeline.jsonl";
export const EVAL_PIPELINE_MAX_READ = 1000;

export interface EvalPipelineEntry {
  at: string;
  reportId: string;
  suite: string;
  sourceRevision: string;
  conditionsHash: string;
  manifestFingerprint: string | null;
  passed: number;
  failed: number;
  blocked: number;
  successRateAll: number | null;
  baselineId: string | null;
  verdict: EvalComparison["verdict"] | null;
  regressions: string[];
}

export function evalPipelinePath(home: string): string {
  return join(home, EVAL_PIPELINE_FILE);
}

/** 追加一条流水线记录（0600 append；只记摘要，不记题目内容）。 */
export function recordEvalPipelineEntry(
  home: string,
  report: EvalReport,
  opts: { manifest?: RunManifest; comparison?: EvalComparison; now?: Date } = {},
): EvalPipelineEntry {
  const entry: EvalPipelineEntry = {
    at: (opts.now ?? new Date()).toISOString(),
    reportId: report.id,
    suite: report.suite,
    sourceRevision: report.sourceRevision,
    conditionsHash: report.conditionsHash,
    manifestFingerprint: opts.manifest?.fingerprint ?? null,
    passed: report.summary.passed,
    failed: report.summary.failed,
    blocked: report.summary.blocked,
    successRateAll: report.summary.successRateAll,
    baselineId: opts.comparison?.baselineId ?? null,
    verdict: opts.comparison?.verdict ?? null,
    regressions: opts.comparison?.regressions.map((r) => r.taskId) ?? [],
  };
  mkdirSync(home, { recursive: true });
  const path = evalPipelinePath(home);
  appendLedgerLine(path, JSON.stringify(entry)); // 151 批：分段轮转，只分段不删段
  try { chmodSync(path, 0o600); } catch { /* ignore */ }
  if (opts.manifest) persistRunManifest(home, opts.manifest); // 默认关，env 显式开才落盘
  return entry;
}

/** 读流水线账本尾部（坏行跳过并计数，不静默当没事）。 */
export function readEvalPipeline(
  home: string,
  limit = 50,
): { entries: EvalPipelineEntry[]; corruptLines: number; missingSegments: number } {
  const path = evalPipelinePath(home);
  const { lines, missingSegments } = readLedgerAllLines(path); // 151 批：跨段读
  const entries: EvalPipelineEntry[] = [];
  let corruptLines = 0;
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    try {
      const e = JSON.parse(t) as EvalPipelineEntry;
      if (e && typeof e.reportId === "string" && typeof e.suite === "string") entries.push(e);
      else corruptLines += 1;
    } catch { corruptLines += 1; }
  }
  const cap = Math.max(1, Math.min(limit, EVAL_PIPELINE_MAX_READ));
  return { entries: entries.slice(-cap), corruptLines, missingSegments: missingSegments.length };
}

// ---- run 清单落盘（151 批）：默认关，opts/env 显式开才写
// run-manifests/<指纹>.json（0600、去重、同名异内容拒覆盖）+
// 索引账本轮转；agent/gateway 自动落盘口径待机主定。

export const RUN_MANIFEST_DIR = "run-manifests";
export const RUN_MANIFEST_INDEX_FILE = "run-manifests.jsonl";

export interface PersistRunManifestResult {
  persisted: boolean;
  reason: string | null;
  /** 已存在同指纹清单、去重未重写。 */
  deduplicated: boolean;
  path: string | null;
}

export function runManifestPersistEnabled(opts: { enabled?: boolean } = {}): boolean {
  if (opts.enabled !== undefined) return opts.enabled;
  return process.env["NYRA_RUN_MANIFEST_PERSIST"] === "1";
}

export function persistRunManifest(
  home: string,
  manifest: RunManifest,
  opts: { enabled?: boolean; now?: Date } = {},
): PersistRunManifestResult {
  if (!runManifestPersistEnabled(opts)) {
    return { persisted: false, reason: "run 清单落盘默认关（NYRA_RUN_MANIFEST_PERSIST=1 显式开）", deduplicated: false, path: null };
  }
  if (!verifyRunManifest(manifest)) {
    throw new ReproducibilityError("run 清单指纹验不过，拒绝落盘");
  }
  const dir = join(home, RUN_MANIFEST_DIR);
  if (existsSync(dir) && lstatSync(dir).isSymbolicLink()) {
    throw new ReproducibilityError(`run 清单目录是符号链接，拒绝写入：${dir}`);
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${manifest.fingerprint}.json`);
  if (existsSync(path)) {
    const existing = JSON.parse(readFileSync(path, "utf-8")) as RunManifest;
    if (!verifyRunManifest(existing) || existing.fingerprint !== manifest.fingerprint) {
      throw new ReproducibilityError(`同名 run 清单内容对不上指纹，拒绝覆盖：${path}`);
    }
    return { persisted: true, reason: null, deduplicated: true, path };
  }
  writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  appendLedgerLine(join(home, RUN_MANIFEST_INDEX_FILE), JSON.stringify({
    fingerprint: manifest.fingerprint,
    at: (opts.now ?? new Date()).toISOString(),
    sourceRevision: manifest.sourceRevision,
  }));
  return { persisted: true, reason: null, deduplicated: false, path };
}

/** 按指纹读回清单并复核；指纹形状非法/文件不在/验不过一律明示。 */
export function readRunManifest(home: string, fingerprint: string): RunManifest {
  if (!/^[0-9a-f]{64}$/.test(fingerprint)) {
    throw new ReproducibilityError("run 清单指纹必须是 64 位小写 hex");
  }
  const path = join(home, RUN_MANIFEST_DIR, `${fingerprint}.json`);
  if (!existsSync(path)) throw new ReproducibilityError(`run 清单不存在：${fingerprint}`);
  if (lstatSync(path).isSymbolicLink()) throw new ReproducibilityError(`run 清单是符号链接，拒绝读取：${path}`);
  const manifest = JSON.parse(readFileSync(path, "utf-8")) as RunManifest;
  if (!verifyRunManifest(manifest) || manifest.fingerprint !== fingerprint) {
    throw new ReproducibilityError(`run 清单内容与指纹对不上（被改过）：${fingerprint}`);
  }
  return manifest;
}

// ---- 可观测导出汇总 ----

export interface ObservabilityExport {
  /** Prometheus 文本（telemetry 既有格式）。 */
  prometheus: string;
  /** OTLP/JSON resourceSpans（telemetry 既有形状，未接 SDK）。 */
  otlp: Record<string, unknown>;
  traceIds: string[];
  spanCount: number;
  errorSpanCount: number;
}

export function exportObservability(
  spans: TelemetrySpan[],
  metrics: MetricsSnapshot,
  serviceVersion = "",
): ObservabilityExport {
  const m = new TelemetryMetrics();
  m.restore(metrics);
  return {
    prometheus: m.toPrometheus(),
    otlp: buildOtlpPayload(spans, "nyra", serviceVersion),
    traceIds: [...new Set(spans.map((s) => s.traceId))].sort(),
    spanCount: spans.length,
    errorSpanCount: spans.filter((s) => s.status.code === "error").length,
  };
}
