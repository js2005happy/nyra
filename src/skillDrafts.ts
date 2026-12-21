// src/skillDrafts.ts — 技能自沉淀闭环（缺口 11，学 OpenClaw Skill Workshop /
// Hermes 自写技能 / MiniMax Skills 演化 / Grok Bot Teach by showing）。
//
// 做完一次成功任务 → 自动起草技能草稿（Markdown + frontmatter）→ 人工批准后
// 才安装（与创造模式“先验证、确认后安装”同规则）；低质技能自动归档，不污染
// 技能库。草稿附来源（哪次运行、哪几步、可复现性），与证据链同口径。
//
// 与别家不同的三点：
//   1. 起草是确定性的（只从运行记录提取，不调模型、不花 token、不联网），
//      草稿是骨架、不是成品——批准前人要通读一遍，改掉不对的地方。
//   2. 安装永远要人批准：自动起草 ≠ 自动安装；`enabled` 默认关闭（显式 opt-in），
//      队列与定时任务里同样只起草、不自动批准（RunRecorder 收尾钩子只调
//      maybeAutoDraft，批准只走 `nyra skills approve`）。
//   3. 低质自动归档有两条线：起草时质量分不够直接进 archived；已装技能超过
//      auto_archive_days 天没人用，`nyra skills sweep` 把它移出技能库、进归档。
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync,
  openSync, writeSync, fsyncSync, closeSync, rmSync,
} from "node:fs";
import { renameRetrySync, renameRetryAsync } from "./leafLock.ts";
import { join, dirname } from "node:path";
import {
  access as accessAsync, mkdir as mkdirAsync, open as openAsync,
  readFile as readFileAsync, readdir as readdirAsync, rm as rmAsync, stat as statAsync, writeFile as writeFileAsync,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { parseSkillText, saveSkillFile, saveSkillFileAsync, loadSkills, loadSkillsAsync, canonicalSkillDirs, findAtomicCover, isValidSkillName, listInlineCommands, type Skill, type SkillLayer } from "./skills.ts";
import { suspiciousLabels } from "./untrusted.ts";
import { loadSkillUsage, loadSkillUsageAsync } from "./skillUsage.ts";
import { appendLedgerLine, appendLedgerLineAsync } from "./resourceLimits.ts";
import { type RunStore } from "./runs.ts";
import { fileFingerprintAsync, fileFingerprintSync, renameCorruptIfUnchangedAsync, renameCorruptIfUnchangedSync } from "./corruptBackup.ts";

export class SkillDraftError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillDraftError";
  }
}

/** 缺口 11 的配置（config.json 的 `skill_sedimentation` 一节）。 */
export interface SkillSedimentationConfig {
  /** 总开关：默认 false（显式 opt-in）；开后成功运行收尾时自动起草草稿。 */
  enabled: boolean;
  /** 起草门槛：一次运行至少要有这么多次工具调用才值得沉淀（默认 3）。 */
  min_steps: number;
  /** 已装技能多久没人用就归档（天，默认 30；`nyra skills sweep` 用）。 */
  auto_archive_days: number;
  /** 只让已验证（verified）的运行沉淀（默认 false：completed_unverified 也能沉淀，但质量分更低）。 */
  require_verified: boolean;
  /** 每天入库上限（默认 5）：批准安装数达到上限后当天不再批准，须等明天。 */
  max_admits_per_day: number;
}

/** 质量分低于这个值时，草稿出生即归档（不进待批准，见 draftSkillFromRun）。 */
export const DRAFT_QUALITY_ARCHIVE_BELOW = 2;

/** 从 config.json 读沉淀配置：类型不对时回落默认值，不抛错。 */
export function skillSedimentationConfig(config: Record<string, unknown>): SkillSedimentationConfig {
  const raw = (config?.["skill_sedimentation"] ?? {}) as Record<string, unknown>;
  const minSteps = raw["min_steps"];
  const archiveDays = raw["auto_archive_days"];
  const maxAdmits = raw["max_admits_per_day"];
  return {
    enabled: raw["enabled"] === true,
    min_steps: typeof minSteps === "number" && Number.isInteger(minSteps) && minSteps >= 1 ? minSteps : 3,
    auto_archive_days: typeof archiveDays === "number" && Number.isInteger(archiveDays) && archiveDays >= 1 ? archiveDays : 30,
    require_verified: raw["require_verified"] === true,
    max_admits_per_day: typeof maxAdmits === "number" && Number.isInteger(maxAdmits) && maxAdmits >= 1 ? maxAdmits : 5,
  };
}

export type SkillDraftStatus = "pending" | "approved" | "rejected" | "archived" | "installed";

export interface SkillDraftQuality {
  score: number;
  reasons: string[];
}

export interface SkillDraft {
  name: string;
  status: SkillDraftStatus;
  source_run_id: string;
  source_task: string;
  tool_names: string[];
  tool_calls: number;
  tool_failures: number;
  changed_files: string[];
  quality: SkillDraftQuality;
  created_at: string;
  updated_at: string;
  archive_reason?: string;
  installed_path?: string;
  /** 十年清单第 8 项：三层。单工具起草为 atomic；复用了原子技能或用了 ≥2 个
   * 工具的为 composite；pattern 只由人工定（起草不自动升层）。 */
  layer: SkillLayer;
  /** 起草时覆盖到的已装原子技能名（组合复用的依据；没有时为空数组）。 */
  atom_skills: string[];
  /** 验证门（入库第一道门）：验证通过的时间、方法与查过的工具数；没验证的
   * 草稿不能批准。run_verified 是源运行当时有没有通过验证命令（null = 没配）。 */
  verified_at?: string;
  verified_by?: string;
  verification_method?: string;
  tools_checked?: number;
  run_verified?: boolean | null;
  /** 第 52 批：验证时草稿文件的 sha256。批准时校验一致——验证后改过
   * 的草稿（哪怕只加一条内联命令）必须重新验证，不能拿旧验证放行。 */
  verified_sha256?: string;
  /** 第 52 批：验证时扫出的内联命令清单（批准进受信任区后会
   * 自动执行，清单记账备查）。 */
  verified_inline_commands?: string[];
  /** 第 52 批：验证时 suspiciousLabels 扫出的全部标签（记账备查；
   * 其中注入类标签会直接拦下验证，见 BLOCKING_SUSPICIOUS_LABELS）。 */
  verified_suspicious_labels?: string[];
}

/**
 * 第 52 批：草稿验证的拦截标签。技能正文合法地会写“运行测试命令 /
 * 删除临时文件”，run command 类标签只记账不拦截（草稿模板自己的
 * “源运行的验证命令”就会命中）；注入类（忽略指令、改身份、泄露
 * 密钥、绕过安全）命中即验证不通过——批准进受信任区前必须改掉。
 */
const BLOCKING_SUSPICIOUS_LABELS: ReadonlySet<string> = new Set([
  "ignore/disregard instructions",
  "override system prompt",
  "new instructions / system prompt",
  "identity rewrite",
  "reveal secret",
  "bypass safety",
  "exfiltrate",
  "中文：忽略/无视指令",
  "中文：身份改写",
  "中文：覆盖指令",
  "中文：泄露机密",
]);

function blockingSuspiciousLabels(text: string): string[] {
  return suspiciousLabels(text).filter((l) => BLOCKING_SUSPICIOUS_LABELS.has(l));
}

interface DraftLedger {
  version: 1;
  drafts: SkillDraft[];
}

export function skillDraftsDir(home: string): string {
  return join(home, "skill-drafts");
}

export function skillDraftLedgerPath(home: string): string {
  return join(home, "skill-drafts.json");
}

export function skillArchiveDir(home: string): string {
  return join(home, "skills-archive");
}

export function skillArchiveLogPath(home: string): string {
  return join(home, "skills-archive.jsonl");
}

function atomicWriteJson(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(data, null, 2) + "\n", null, "utf-8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameRetrySync(tmp, path);
  } catch (err: unknown) {
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

/**
* 读草稿账本；不存在返回空账本；损坏时先备份再抛错（fail-closed：
* 草稿状态丢了不能悄悄重建，否则已批准的草稿会被重复安装）。
*/
/** @deprecated 第 97 批登记：async 路径改用 loadDraftLedgerAsync；同步版保留兼容。 */
export function loadDraftLedger(home: string): DraftLedger {
  const path = skillDraftLedgerPath(home);
  const fp = fileFingerprintSync(path);
  if (!existsSync(path)) return { version: 1, drafts: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf-8"));
  } catch (err: unknown) {
    const backup = `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    try { renameCorruptIfUnchangedSync(path, backup, fp); } catch { /* ignore */ }
    throw new SkillDraftError(`草稿账本损坏，已备份到 ${backup}，请检查后再试：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Array.isArray((raw as DraftLedger).drafts)) {
    const backup = `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    try { renameCorruptIfUnchangedSync(path, backup, fp); } catch { /* ignore */ }
    throw new SkillDraftError(`草稿账本格式无效，已备份到 ${backup}`);
  }
  return raw as DraftLedger;
}

/** @deprecated 第 97 批登记：async 路径改用 saveDraftLedgerAsync；同步版保留兼容。 */
export function saveDraftLedger(home: string, ledger: DraftLedger): void {
  atomicWriteJson(skillDraftLedgerPath(home), ledger);
}

/** @deprecated 第 97 批登记：async 路径改用 listDraftsAsync；同步版保留兼容。 */
export function listDrafts(home: string): SkillDraft[] {
  return loadDraftLedger(home).drafts;
}

/** @deprecated 第 97 批登记：async 路径改用 findDraftAsync；同步版保留兼容。 */
export function findDraft(home: string, name: string): SkillDraft | null {
  return loadDraftLedger(home).drafts.find((d) => d.name === name) ?? null;
}

function updateDraft(home: string, name: string, patch: Partial<SkillDraft>): SkillDraft {
  const ledger = loadDraftLedger(home);
  const idx = ledger.drafts.findIndex((d) => d.name === name);
  if (idx === -1) throw new SkillDraftError(`没有名为 ${name} 的技能草稿（先 nyra skills drafts 看看）`);
  const next: SkillDraft = { ...ledger.drafts[idx]!, ...patch, updated_at: new Date().toISOString() };
  ledger.drafts[idx] = next;
  saveDraftLedger(home, ledger);
  return next;
}

/** 草稿事件写进源运行的 events.jsonl（证据链审计副本）；运行目录没了也不破坏主流程。 */
function recordDraftEvent(store: RunStore, runId: string, type: string, fields: Record<string, unknown>): void {
  try {
    store.appendEvent(runId, type, fields);
  } catch { /* 源运行已删时只丢审计副本，不破坏起草/批准本身 */ }
}

/** 任务文本 → 技能名 slug：只取 ASCII 词（saveSkillFile 只允许字母数字 - _）；中文任务取不到词时用运行 id 后缀兜底。
 * 上限 24 字：事件字段过 appendEvent 的 redact（≥32 字的连续词串会被当成疑似密钥
 * 掩掉），24 字 + "-999" 后缀也才 28 字，草稿名在证据链里不会被掩掉。 */
export function slugFromTask(task: string, runId: string): string {
  const words = (task ?? "").toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const base = words.join("-").replace(/-+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24).replace(/-+$/, "");
  if (base) return base;
  return `run-${runId.replace(/[^a-z0-9]/gi, "").slice(-6) || "skill"}`;
}

/** 名字去重：与已装技能、已有草稿重名时加 -2、-3 后缀。 */
/** @deprecated 第 98 批登记：async 路径改用 uniqueDraftNameAsync；同步版保留兼容。 */
export function uniqueDraftName(home: string, workdir: string, base: string): string {
  const taken = new Set<string>();
  try {
    for (const s of loadSkills(canonicalSkillDirs(workdir, home))) taken.add(s.name);
  } catch { /* 技能目录读失败时只按草稿去重，不拦起草 */ }
  for (const d of listDrafts(home)) taken.add(d.name);
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${Date.now()}`;
}

/** frontmatter 字段清洗：去换行（防任务文本里的 `name:` 之类行注入 frontmatter）、截断。 */
function cleanField(text: string, maxChars: number): string {
  return (text ?? "").replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, maxChars);
}

export interface DraftExtraction {
  toolNames: string[];
  toolCalls: number;
  toolFailures: number;
  changedFiles: string[];
  verifyPassed: boolean | null;
  verifyCommand: string | null;
}

// 第 100 批登记：同步版保留兼容，内部 readEvents 同步残余不切；
// async 路径走 extractFromRunAsync（readEventsAsync）。
function extractFromRun(store: RunStore, runId: string): DraftExtraction {
  const state = store.load(runId);
  const toolNames: string[] = [];
  const seen = new Set<string>();
  let toolCalls = 0;
  let toolFailures = 0;
  for (const ev of store.readEvents(runId)) {
    if (ev["type"] !== "tool_result") continue;
    toolCalls++;
    if (ev["ok"] === false) toolFailures++;
    if (typeof ev["name"] === "string" && ev["name"] && !seen.has(ev["name"])) {
      seen.add(ev["name"]);
      toolNames.push(ev["name"]);
    }
  }
  const verify = (state.verify_result ?? null) as Record<string, unknown> | null;
  return {
    toolNames,
    toolCalls,
    toolFailures,
    changedFiles: [...(state.changed_files ?? [])],
    verifyPassed: typeof verify?.["passed"] === "boolean" ? (verify["passed"] as boolean) : null,
    verifyCommand: typeof state.verify_cmd === "string" ? state.verify_cmd : null,
  };
}

/**
* 质量分（确定性、可复现；规则写进文档）：
* verified +2 / completed_unverified +1；工具调用 ≥5 次 +1；改过文件 +1；
* 每次失败调用 -1（最多 -2）。低于 2 分的草稿出生即归档，不进待批准。
*/
export function scoreDraft(status: string, ext: DraftExtraction): SkillDraftQuality {
  const reasons: string[] = [];
  let score = 0;
  if (status === "verified") {
    score += 2;
    reasons.push("运行已验证（verified）+2");
  } else {
    score += 1;
    reasons.push("运行未验证（completed_unverified）+1");
  }
  if (ext.toolCalls >= 5) {
    score += 1;
    reasons.push(`工具调用 ${ext.toolCalls} 次（≥5）+1`);
  }
  if (ext.changedFiles.length > 0) {
    score += 1;
    reasons.push(`改动 ${ext.changedFiles.length} 个文件 +1`);
  }
  if (ext.toolFailures > 0) {
    const penalty = Math.min(2, ext.toolFailures);
    score -= penalty;
    reasons.push(`失败调用 ${ext.toolFailures} 次 -${penalty}`);
  }
  return { score, reasons };
}

/** 草稿 Markdown：frontmatter + 做法骨架。工具参数原文不在运行记录里（只存单向指纹），步骤只列工具顺序，具体参数须批准前补齐——正文里写明了这一点，不假装可复现。 */
export function renderDraftMarkdown(draft: SkillDraft, ext: DraftExtraction, verifyCommand: string | null, atoms: Skill[] = []): string {
  const task = cleanField(draft.source_task, 500);
  const keywords = draft.tool_names.slice(0, 8).join(", ");
  const steps = draft.tool_names.map((t, i) => `${i + 1}. 用 ${t} 做对应的那一步。`).join("\n");
  const files = draft.changed_files.length
  ? draft.changed_files.map((f) => `- ${f}`).join("\n")
  : "- （本次运行没有改动文件）";
  const atomsSection = atoms.length
    ? atoms.map((a) => `- ${a.name}：${cleanField(a.description, 120) || "（见该技能全文）"}`).join("\n")
    : "- （本次运行没有覆盖到已装的原子技能）";
  const lines = [
    "---",
    `name: ${draft.name}`,
    `description: ${cleanField(draft.source_task, 120)}`,
    `when: 用户要做与“${cleanField(draft.source_task, 60)}”类似的事`,
    `keywords: ${keywords}`,
    `layer: ${draft.layer}`,
    "---",
    "",
    `# ${draft.name}（草稿）`,
    "",
    "## 来源",
    "",
    `- 运行：${draft.source_run_id}（任务原文见下）`,
    `- 任务：${task}`,
    `- 工具调用：${draft.tool_calls} 次（成功 ${draft.tool_calls - draft.tool_failures} 次，失败 ${draft.tool_failures} 次）`,
    `- 验证：${ext.verifyPassed === null ? "未配置验证命令" : ext.verifyPassed ? "通过" : "未通过"}`,
    `- 质量分：${draft.quality.score}（${draft.quality.reasons.join("；")}）`,
    `- 分层：${draft.layer === "atomic" ? "原子能力（单工具）" : "组合流程（复用原子技能或多工具）"}`,
    "",
    "## 做法",
    "",
    steps || "（本次运行没有工具调用记录）",
    "",
    "## 可复用的原子技能",
    "",
    atomsSection,
    "",
    "## 改动过的文件",
    "",
    files,
    "",
    "## 复现要点",
    "",
    verifyCommand ? `- 验证命令：\`${verifyCommand}\`` : "- 本次运行没有配置验证命令。",
    `- 源运行：\`nyra evidence verify ${draft.source_run_id}\` 可复核证据链。`,
    "",
    "## 注意（批准前必读）",
    "",
    "- 本草稿由 Nyra 自动起草，是骨架、不是成品：工具参数原文不在运行记录里（只存了单向指纹），步骤只列了工具顺序，具体参数、判断条件与例外情况请对照源运行与会话记录补齐，改掉不对的地方再批准。",
    "- 入库要过两道门：先验证（`nyra skills verify <草稿名>`：解析 + 做法非空 + 引用的工具都在工具表里 + 源运行的验证命令如果配了须通过），再人工批准；每天入库有上限，超了等明天。",
    "- 批准即安装到 `~/.nyra/skills/`，下次同类任务会自动匹配；不想要就拒绝或归档，不要留着占技能索引。",
    "",
  ];
  return lines.join("\n");
}

export interface DraftResult {
  draft: SkillDraft | null;
  /** 起草不成时的原因（人看的；自动钩子只跳过不报错）。 */
  reason: string;
}

/**
* 从一次已完成的运行起草技能草稿。
* 不合资格的运行返回 { draft: null, reason }（不抛错、不写盘）；
* 低质草稿会写盘，但状态直接是 archived（自动归档，不进待批准）。
*/
/** @deprecated 第 98 批登记：async 路径改用 draftSkillFromRunAsync；同步版保留兼容。 */
export function draftSkillFromRun(
  store: RunStore,
  runId: string,
  opts: { home: string; config?: Record<string, unknown> },
): DraftResult {
  const home = opts.home;
  const cfg = skillSedimentationConfig(opts.config ?? {});
  let state;
  try {
    state = store.load(runId);
  } catch (err: unknown) {
    return { draft: null, reason: `找不到运行 ${runId}：${err instanceof Error ? err.message : String(err)}` };
  }
  const eligible = cfg.require_verified ? state.status === "verified" : ["verified", "completed_unverified"].includes(state.status);
  if (!eligible) {
    return {
      draft: null,
      reason: cfg.require_verified
      ? `运行状态是 ${state.status}，require_verified 开启时只有 verified 的运行才能沉淀技能`
      : `运行状态是 ${state.status}，只有成功（verified / completed_unverified）的运行才能沉淀技能`,
    };
  }
  const ext = extractFromRun(store, runId);
  if (ext.toolCalls < cfg.min_steps) {
    return { draft: null, reason: `工具调用只有 ${ext.toolCalls} 次，少于最少 ${cfg.min_steps} 次，不值得沉淀为技能` };
  }
  const quality = scoreDraft(state.status, ext);
  const base = slugFromTask(state.task, runId);
  const name = uniqueDraftName(home, state.workdir, base);
  // 十年清单第 8 项：起草时先找可复用的原子组合，不从零写。复用了原子技能、
  // 或用了 ≥2 个工具的起草为组合流程层；单工具的为原子能力层；任务模式层
  // 只由人工定，起草不自动升层。
  let installed: Skill[] = [];
  try {
    installed = loadSkills(canonicalSkillDirs(state.workdir, home));
  } catch { installed = []; }
  const atoms = findAtomicCover(ext.toolNames, installed);
  const layer: SkillLayer = atoms.length > 0 || ext.toolNames.length >= 2 ? "composite" : "atomic";
  const archived = quality.score < DRAFT_QUALITY_ARCHIVE_BELOW;
  const now = new Date().toISOString();
  const draft: SkillDraft = {
    name,
    status: archived ? "archived" : "pending",
    source_run_id: runId,
    source_task: state.task,
    tool_names: ext.toolNames,
    tool_calls: ext.toolCalls,
    tool_failures: ext.toolFailures,
    changed_files: ext.changedFiles,
    quality,
    layer,
    atom_skills: atoms.map((a) => a.name),
    created_at: now,
    updated_at: now,
    ...(archived ? { archive_reason: `质量分 ${quality.score}（< ${DRAFT_QUALITY_ARCHIVE_BELOW}）：${quality.reasons.join("；")}` } : {}),
  };
  const dir = skillDraftsDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, `${name}.md`), renderDraftMarkdown(draft, ext, ext.verifyCommand, atoms), "utf-8");
  const ledger = loadDraftLedger(home);
  ledger.drafts.push(draft);
  saveDraftLedger(home, ledger);
  recordDraftEvent(store, runId, "skill_draft_created", {
      draft_name: name,
      run_id: runId,
      quality: quality.score,
      status: draft.status,
    });
  return { draft, reason: archived ? `草稿已自动归档（${draft.archive_reason ?? ""}）` : "" };
}

/**
* 自动起草钩子（RunRecorder 收尾时调）：只起草、不批准；任何失败都吞掉、
* 永不破坏运行本身。沉淀未开启时直接返回 null（连运行记录都不读）。
*/
/** @deprecated 第 98 批登记：async 路径改用 maybeAutoDraftAsync；同步版保留兼容。 */
export function maybeAutoDraft(
  home: string,
  config: Record<string, unknown>,
  store: RunStore,
  runId: string,
): SkillDraft | null {
  try {
    if (!skillSedimentationConfig(config).enabled) return null;
    const { draft } = draftSkillFromRun(store, runId, { home, config });
    return draft;
  } catch {
    return null;
  }
}

export interface DraftVerification {
  draft: SkillDraft;
  /** 验证方法：tools-resolved（工具都存在）或 tools-resolved+run-verified（源运行的验证命令也通过了）。 */
  method: string;
  toolsChecked: number;
  /** 源运行当时有没有通过验证命令（null = 源运行没配验证命令）。 */
  runVerified: boolean | null;
  /** 第 52 批：验证时草稿文件的 sha256（批准时校验一致）。 */
  sha256: string;
  /** 第 52 批：草稿正文里的内联命令清单（不执行，只列出）。 */
  inlineCommands: string[];
  /** 第 52 批：suspiciousLabels 扫出的全部标签（注入类已拦截，
   * 这里剩下的是记账备查的，如运行命令类）。 */
  suspiciousLabels: string[];
}

/**
* 验证门（入库第一道门）：候选 skill 实际跑通一次的确定性检查——草稿解析通过、
* 做法非空、引用的工具都在当前工具表里、源运行的验证命令（如果配了）当时是
* 通过的。只做静态检查：不调模型、不联网、不重跑原步骤（工具参数原文不在运行
* 记录里，重跑不了）；检查的是“这份技能文件能不能用”，不是“原任务能不能
* 重做一遍”。通过后在账本上记 verified_at，批准时认这条记录；没验证的草稿
* 不能批准。重复验证会刷新 verified_at（重新记一条验证事件）。
*/
/** @deprecated 第 97 批登记：async 路径改用 verifyDraftAsync；同步版保留兼容。 */
export function verifyDraft(
  home: string,
  name: string,
  store: RunStore,
  opts: { knownTools: readonly string[] },
): DraftVerification {
  const ledger = loadDraftLedger(home);
  const found = ledger.drafts.find((d) => d.name === name);
  if (!found) throw new SkillDraftError(`没有名为 ${name} 的技能草稿（先 nyra skills drafts 看看）`);
  if (found.status !== "pending") {
    throw new SkillDraftError(`草稿 ${name} 当前状态是 ${found.status}，只有 pending 的草稿能验证`);
  }
  const draftPath = join(skillDraftsDir(home), `${name}.md`);
  if (!existsSync(draftPath)) throw new SkillDraftError(`草稿文件丢了：${draftPath}`);
  const rawDraft = readFileSync(draftPath, "utf-8");
  let parsed;
  try {
    parsed = parseSkillText(rawDraft, draftPath);
  } catch (err: unknown) {
    throw new SkillDraftError(`草稿 ${name} 解析失败，验证不通过：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!parsed.instructions.trim()) throw new SkillDraftError(`草稿 ${name} 没有写做法（instructions 为空），验证不通过`);
  // 第 52 批：批准即进受信任区（~/.nyra/skills，内联命令自动执行），
  // 草稿全文先过注入扫描——源任务文本会被起草进正文，任务里混进的
  // “忽略指令/泄露密钥”类文字不能靠批准洗成受信任技能。命中即
  // 验证不通过（fail-closed），人改掉后重新验证。
  const suspicious = suspiciousLabels(rawDraft);
  const blocking = suspicious.filter((l) => BLOCKING_SUSPICIOUS_LABELS.has(l));
  if (blocking.length) {
    throw new SkillDraftError(`草稿 ${name} 命中可疑指令模式（${blocking.join("、")}），验证不通过：批准后会进受信任技能区，请先通读草稿、改掉这些文字再验证`);
  }
  const inlineCommands = listInlineCommands(rawDraft);
  const sha256 = createHash("sha256").update(rawDraft, "utf-8").digest("hex");
  const known = new Set(opts.knownTools.map((t) => String(t).trim()).filter(Boolean));
  const unknown = found.tool_names.filter((t) => !known.has(t));
  if (unknown.length) {
    throw new SkillDraftError(`草稿 ${name} 引用的工具不存在：${unknown.join("、")}（工具表里没有，装了也跑不起来；先把草稿里的工具名改对再验证）`);
  }
  // 源运行的验证命令：如果配了且当时没通过，验证不通过（fail-closed）；
  // 没配验证命令时只认工具解析这一档，方法里写清楚。
  let runVerified: boolean | null = null;
  try {
    const state = store.load(found.source_run_id);
    const verify = (state.verify_result ?? null) as Record<string, unknown> | null;
    runVerified = typeof verify?.["passed"] === "boolean" ? (verify["passed"] as boolean) : null;
  } catch { runVerified = null; }
  if (runVerified === false) {
    throw new SkillDraftError(`草稿 ${name} 的源运行验证命令没通过，验证不通过（先修好源运行的问题再起草）`);
  }
  const method = runVerified === true ? "tools-resolved+run-verified" : "tools-resolved";
  const draft = updateDraft(home, name, {
    verified_at: new Date().toISOString(),
    verified_by: "skills-verify",
    verification_method: method,
    tools_checked: found.tool_names.length,
    run_verified: runVerified,
    // 第 52 批：记验证时的文件哈希与内联命令清单，批准时校验一致。
    verified_sha256: sha256,
    verified_inline_commands: inlineCommands,
    verified_suspicious_labels: suspicious,
  });
  recordDraftEvent(store, found.source_run_id, "skill_draft_verified", {
      draft_name: name,
      run_id: found.source_run_id,
      method,
      tools_checked: found.tool_names.length,
    });
  return { draft, method, toolsChecked: found.tool_names.length, runVerified, sha256, inlineCommands, suspiciousLabels: suspicious };
}

/** 今天已入库几个（按账本 updated_at 的日期算，与安装时刷新的时间同一口径）。 */
/** @deprecated 第 97 批登记：async 路径改用 admittedTodayCountAsync；同步版保留兼容。 */
export function admittedTodayCount(home: string, today = new Date().toISOString().slice(0, 10)): number {
  return loadDraftLedger(home).drafts.filter(
    (d) => d.status === "installed" && (d.updated_at ?? "").slice(0, 10) === today,
  ).length;
}

/**
* 批准草稿 → 安装到 `~/.nyra/skills/`。
* 入库第二道门（人工确认）+ 两道硬约束：没验证的草稿不能批准（先
* `nyra skills verify`）；今天已入库数达到 `max_admits_per_day` 时拒绝，
* 明天再批（超限记一条 skill_admit_capped 事件再抛错）。
* 安装前用创造模式同款验证（frontmatter 解析 + 做法非空）；同名技能已存在时
* 拒绝安装（fail-closed，不覆盖别人的技能）。草稿文件里的 frontmatter 是准——
* 人可以直接改草稿文件（包括改名、改层），以文件内容为准；第 52 批起
* 改完须重新 verify（批准校验验证时记的 sha256 一致）。
*/
/** @deprecated 第 97 批登记：async 路径改用 approveDraftAsync；同步版保留兼容。 */
export function approveDraft(
  home: string,
  name: string,
  store: RunStore,
  opts: { config?: Record<string, unknown> } = {},
): { draft: SkillDraft; installedPath: string } {
  const ledger = loadDraftLedger(home);
  const found = ledger.drafts.find((d) => d.name === name);
  if (!found) throw new SkillDraftError(`没有名为 ${name} 的技能草稿（先 nyra skills drafts 看看）`);
  if (found.status !== "pending") {
    throw new SkillDraftError(`草稿 ${name} 当前状态是 ${found.status}，只有 pending 的草稿能批准`);
  }
  if (!found.verified_at) {
    throw new SkillDraftError(`草稿 ${name} 还没验证（先 nyra skills verify ${name} 跑通一次再批准）`);
  }
  const cfg = skillSedimentationConfig(opts.config ?? {});
  const today = new Date().toISOString().slice(0, 10);
  const admittedToday = admittedTodayCount(home, today);
  if (admittedToday >= cfg.max_admits_per_day) {
    recordDraftEvent(store, found.source_run_id, "skill_admit_capped", {
        draft_name: name,
        limit: cfg.max_admits_per_day,
        admitted_today: admittedToday,
      });
    throw new SkillDraftError(`今天已入库 ${admittedToday} 个技能，达到每天上限 ${cfg.max_admits_per_day} 个，明天再批准`);
  }
  const draftPath = join(skillDraftsDir(home), `${name}.md`);
  if (!existsSync(draftPath)) throw new SkillDraftError(`草稿文件丢了：${draftPath}`);
  const rawDraft = readFileSync(draftPath, "utf-8");
  // 第 52 批：批准校验验证时记的 sha256 一致。验证后改过的草稿
  // （含第 52 批之前验证、没记哈希的）一律重新验证，不拿旧验证
  // 放行新内容；同时复扫可疑模式（账本被改也不能绕过）。
  const sha256 = createHash("sha256").update(rawDraft, "utf-8").digest("hex");
  if (!found.verified_sha256 || found.verified_sha256 !== sha256) {
    throw new SkillDraftError(`草稿 ${name} 在验证后被改过（或验证记录没有文件哈希），拒绝安装：先 nyra skills verify ${name} 重新验证再批准`);
  }
  const blocking = blockingSuspiciousLabels(rawDraft);
  if (blocking.length) {
    throw new SkillDraftError(`草稿 ${name} 命中可疑指令模式（${blocking.join("、")}），拒绝安装进受信任技能区`);
  }
  let parsed;
  try {
    parsed = parseSkillText(rawDraft, draftPath);
  } catch (err: unknown) {
    throw new SkillDraftError(`草稿 ${name} 解析失败，拒绝安装：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!parsed.instructions.trim()) throw new SkillDraftError(`草稿 ${name} 没有写做法（instructions 为空），拒绝安装`);
  const skillsDir = join(home, "skills");
  if (existsSync(join(skillsDir, `${parsed.name}.md`))) {
    throw new SkillDraftError(`技能 ${parsed.name} 已安装在 ${skillsDir}，拒绝覆盖（先删掉旧技能，或改草稿里的 name 再批准）`);
  }
  const installedPath = saveSkillFile(skillsDir, parsed.name, parsed.description, parsed.when, parsed.keywords, parsed.instructions, parsed.layer);
  const draft = updateDraft(home, name, { status: "installed", installed_path: installedPath });
  // 事件里只记名字与源运行，不记 installed_path：绝对路径过 appendEvent 的
  // redact 会被当成 ≥32 字词串掩掉（见测试），安装路径在账本里（installed_path 字段）。
  recordDraftEvent(store, found.source_run_id, "skill_draft_approved", {
      draft_name: name,
      run_id: found.source_run_id,
    });
  return { draft, installedPath };
}


/** atomicWriteJson 的 async 等价（第 97 批）：tmp+fsync+rename、0600 口径一致。 */
async function atomicWriteJsonAsync(path: string, data: unknown): Promise<void> {
  await mkdirAsync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  const fh = await openAsync(tmp, "w", 0o600);
  try {
    await fh.writeFile(JSON.stringify(data, null, 2) + "\n", "utf-8");
    await fh.sync();
  } finally {
    await fh.close();
  }
  try {
    await renameRetryAsync(tmp, path);
  } catch (err: unknown) {
    try { await rmAsync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

/**
 * loadDraftLedger 的 async 等价（第 97 批）：不存在回空账本；损坏/
 * 格式无效先备份（rename 移走，同同步版）再抛错，文案逐字一致。
 * 同步版保留兼容。
 */
export async function loadDraftLedgerAsync(home: string): Promise<DraftLedger> {
  const path = skillDraftLedgerPath(home);
  const fp = await fileFingerprintAsync(path);
  let rawText: string;
  try {
    rawText = await readFileAsync(path, "utf-8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { version: 1, drafts: [] };
    const backup = `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    try { await renameCorruptIfUnchangedAsync(path, backup, fp); } catch { /* ignore */ }
    throw new SkillDraftError(`草稿账本损坏，已备份到 ${backup}，请检查后再试：${err instanceof Error ? err.message : String(err)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch (err: unknown) {
    const backup = `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    try { await renameCorruptIfUnchangedAsync(path, backup, fp); } catch { /* ignore */ }
    throw new SkillDraftError(`草稿账本损坏，已备份到 ${backup}，请检查后再试：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Array.isArray((raw as DraftLedger).drafts)) {
    const backup = `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    try { await renameCorruptIfUnchangedAsync(path, backup, fp); } catch { /* ignore */ }
    throw new SkillDraftError(`草稿账本格式无效，已备份到 ${backup}`);
  }
  return raw as DraftLedger;
}

/** saveDraftLedger 的 async 等价（第 97 批）。同步版保留兼容。 */
export async function saveDraftLedgerAsync(home: string, ledger: DraftLedger): Promise<void> {
  await atomicWriteJsonAsync(skillDraftLedgerPath(home), ledger);
}

/** listDrafts 的 async 等价（第 97 批）。同步版保留兼容。 */
export async function listDraftsAsync(home: string): Promise<SkillDraft[]> {
  return (await loadDraftLedgerAsync(home)).drafts;
}

/** findDraft 的 async 等价（第 97 批）。同步版保留兼容。 */
export async function findDraftAsync(home: string, name: string): Promise<SkillDraft | null> {
  return (await loadDraftLedgerAsync(home)).drafts.find((d) => d.name === name) ?? null;
}

async function updateDraftAsync(home: string, name: string, patch: Partial<SkillDraft>): Promise<SkillDraft> {
  const ledger = await loadDraftLedgerAsync(home);
  const idx = ledger.drafts.findIndex((d) => d.name === name);
  if (idx === -1) throw new SkillDraftError(`没有名为 ${name} 的技能草稿（先 nyra skills drafts 看看）`);
  const next: SkillDraft = { ...ledger.drafts[idx]!, ...patch, updated_at: new Date().toISOString() };
  ledger.drafts[idx] = next;
  await saveDraftLedgerAsync(home, ledger);
  return next;
}

async function recordDraftEventAsync(store: RunStore, runId: string, type: string, fields: Record<string, unknown>): Promise<void> {
  try {
    await store.appendEventAsync(runId, type, fields);
  } catch { /* 源运行已删时只丢审计副本，不破坏起草/批准本身 */ }
}

/** admittedTodayCount 的 async 等价（第 97 批）。同步版保留兼容。 */
export async function admittedTodayCountAsync(home: string, today = new Date().toISOString().slice(0, 10)): Promise<number> {
  return (await loadDraftLedgerAsync(home)).drafts.filter(
    (d) => d.status === "installed" && (d.updated_at ?? "").slice(0, 10) === today,
  ).length;
}

/**
 * verifyDraft 的 async 等价（第 97 批）：静态检查/注入扫描/工具解析/
 * 源运行验证/哈希记录口径与文案与同步版逐字一致，账本与草稿文件
 * IO 走 fs/promises、源运行状态走 loadAsync、事件走 appendEventAsync。
 * 同步版保留兼容。
 */
export async function verifyDraftAsync(
  home: string,
  name: string,
  store: RunStore,
  opts: { knownTools: readonly string[] },
): Promise<DraftVerification> {
  const ledger = await loadDraftLedgerAsync(home);
  const found = ledger.drafts.find((d) => d.name === name);
  if (!found) throw new SkillDraftError(`没有名为 ${name} 的技能草稿（先 nyra skills drafts 看看）`);
  if (found.status !== "pending") {
    throw new SkillDraftError(`草稿 ${name} 当前状态是 ${found.status}，只有 pending 的草稿能验证`);
  }
  const draftPath = join(skillDraftsDir(home), `${name}.md`);
  let rawDraft: string;
  try {
    rawDraft = await readFileAsync(draftPath, "utf-8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      throw new SkillDraftError(`草稿文件丢了：${draftPath}`);
    }
    throw err;
  }
  let parsed;
  try {
    parsed = parseSkillText(rawDraft, draftPath);
  } catch (err: unknown) {
    throw new SkillDraftError(`草稿 ${name} 解析失败，验证不通过：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!parsed.instructions.trim()) throw new SkillDraftError(`草稿 ${name} 没有写做法（instructions 为空），验证不通过`);
  const suspicious = suspiciousLabels(rawDraft);
  const blocking = suspicious.filter((l) => BLOCKING_SUSPICIOUS_LABELS.has(l));
  if (blocking.length) {
    throw new SkillDraftError(`草稿 ${name} 命中可疑指令模式（${blocking.join("、")}），验证不通过：批准后会进受信任技能区，请先通读草稿、改掉这些文字再验证`);
  }
  const inlineCommands = listInlineCommands(rawDraft);
  const sha256 = createHash("sha256").update(rawDraft, "utf-8").digest("hex");
  const known = new Set(opts.knownTools.map((t) => String(t).trim()).filter(Boolean));
  const unknown = found.tool_names.filter((t) => !known.has(t));
  if (unknown.length) {
    throw new SkillDraftError(`草稿 ${name} 引用的工具不存在：${unknown.join("、")}（工具表里没有，装了也跑不起来；先把草稿里的工具名改对再验证）`);
  }
  let runVerified: boolean | null = null;
  try {
    const state = await store.loadAsync(found.source_run_id);
    const verify = (state.verify_result ?? null) as Record<string, unknown> | null;
    runVerified = typeof verify?.["passed"] === "boolean" ? (verify["passed"] as boolean) : null;
  } catch { runVerified = null; }
  if (runVerified === false) {
    throw new SkillDraftError(`草稿 ${name} 的源运行验证命令没通过，验证不通过（先修好源运行的问题再起草）`);
  }
  const method = runVerified === true ? "tools-resolved+run-verified" : "tools-resolved";
  const draft = await updateDraftAsync(home, name, {
    verified_at: new Date().toISOString(),
    verified_by: "skills-verify",
    verification_method: method,
    tools_checked: found.tool_names.length,
    run_verified: runVerified,
    verified_sha256: sha256,
    verified_inline_commands: inlineCommands,
    verified_suspicious_labels: suspicious,
  });
  await recordDraftEventAsync(store, found.source_run_id, "skill_draft_verified", {
      draft_name: name,
      run_id: found.source_run_id,
      method,
      tools_checked: found.tool_names.length,
    });
  return { draft, method, toolsChecked: found.tool_names.length, runVerified, sha256, inlineCommands, suspiciousLabels: suspicious };
}

/**
 * approveDraft 的 async 等价（第 97 批）：验证门/每日上限/哈希一致/
 * 注入复扫/同名拒绝口径与文案与同步版逐字一致，安装走
 * saveSkillFileAsync。同步版保留兼容。
 */
export async function approveDraftAsync(
  home: string,
  name: string,
  store: RunStore,
  opts: { config?: Record<string, unknown> } = {},
): Promise<{ draft: SkillDraft; installedPath: string }> {
  const ledger = await loadDraftLedgerAsync(home);
  const found = ledger.drafts.find((d) => d.name === name);
  if (!found) throw new SkillDraftError(`没有名为 ${name} 的技能草稿（先 nyra skills drafts 看看）`);
  if (found.status !== "pending") {
    throw new SkillDraftError(`草稿 ${name} 当前状态是 ${found.status}，只有 pending 的草稿能批准`);
  }
  if (!found.verified_at) {
    throw new SkillDraftError(`草稿 ${name} 还没验证（先 nyra skills verify ${name} 跑通一次再批准）`);
  }
  const cfg = skillSedimentationConfig(opts.config ?? {});
  const today = new Date().toISOString().slice(0, 10);
  const admittedToday = await admittedTodayCountAsync(home, today);
  if (admittedToday >= cfg.max_admits_per_day) {
    await recordDraftEventAsync(store, found.source_run_id, "skill_admit_capped", {
        draft_name: name,
        limit: cfg.max_admits_per_day,
        admitted_today: admittedToday,
      });
    throw new SkillDraftError(`今天已入库 ${admittedToday} 个技能，达到每天上限 ${cfg.max_admits_per_day} 个，明天再批准`);
  }
  const draftPath = join(skillDraftsDir(home), `${name}.md`);
  let rawDraft: string;
  try {
    rawDraft = await readFileAsync(draftPath, "utf-8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      throw new SkillDraftError(`草稿文件丢了：${draftPath}`);
    }
    throw err;
  }
  const sha256 = createHash("sha256").update(rawDraft, "utf-8").digest("hex");
  if (!found.verified_sha256 || found.verified_sha256 !== sha256) {
    throw new SkillDraftError(`草稿 ${name} 在验证后被改过（或验证记录没有文件哈希），拒绝安装：先 nyra skills verify ${name} 重新验证再批准`);
  }
  const blocking = blockingSuspiciousLabels(rawDraft);
  if (blocking.length) {
    throw new SkillDraftError(`草稿 ${name} 命中可疑指令模式（${blocking.join("、")}），拒绝安装进受信任技能区`);
  }
  let parsed;
  try {
    parsed = parseSkillText(rawDraft, draftPath);
  } catch (err: unknown) {
    throw new SkillDraftError(`草稿 ${name} 解析失败，拒绝安装：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!parsed.instructions.trim()) throw new SkillDraftError(`草稿 ${name} 没有写做法（instructions 为空），拒绝安装`);
  const skillsDir = join(home, "skills");
  let alreadyInstalled = true;
  try {
    await accessAsync(join(skillsDir, `${parsed.name}.md`));
  } catch {
    alreadyInstalled = false;
  }
  if (alreadyInstalled) {
    throw new SkillDraftError(`技能 ${parsed.name} 已安装在 ${skillsDir}，拒绝覆盖（先删掉旧技能，或改草稿里的 name 再批准）`);
  }
  const installedPath = await saveSkillFileAsync(skillsDir, parsed.name, parsed.description, parsed.when, parsed.keywords, parsed.instructions, parsed.layer);
  const draft = await updateDraftAsync(home, name, { status: "installed", installed_path: installedPath });
  await recordDraftEventAsync(store, found.source_run_id, "skill_draft_approved", {
      draft_name: name,
      run_id: found.source_run_id,
    });
  return { draft, installedPath };
}

/** 拒绝草稿（文件保留备查，状态 rejected；不删文件，免得误删人的修改）。 */
/** @deprecated 第 98 批登记：async 路径改用 rejectDraftAsync；同步版保留兼容。 */
export function rejectDraft(home: string, name: string, store: RunStore): SkillDraft {
  const found = findDraft(home, name);
  if (!found) throw new SkillDraftError(`没有名为 ${name} 的技能草稿（先 nyra skills drafts 看看）`);
  if (found.status !== "pending") {
    throw new SkillDraftError(`草稿 ${name} 当前状态是 ${found.status}，只有 pending 的草稿能拒绝`);
  }
  const draft = updateDraft(home, name, { status: "rejected" });
  recordDraftEvent(store, found.source_run_id, "skill_draft_rejected", {
      draft_name: name,
      run_id: found.source_run_id,
    });
  return draft;
}

/** 手动归档草稿（pending / rejected → archived；已安装的不走这里，走 sweep）。 */
/** @deprecated 第 98 批登记：async 路径改用 archiveDraftAsync；同步版保留兼容。 */
export function archiveDraft(home: string, name: string, reason: string, store: RunStore): SkillDraft {
  const found = findDraft(home, name);
  if (!found) throw new SkillDraftError(`没有名为 ${name} 的技能草稿（先 nyra skills drafts 看看）`);
  if (found.status !== "pending" && found.status !== "rejected") {
    throw new SkillDraftError(`草稿 ${name} 当前状态是 ${found.status}，不能归档`);
  }
  const draft = updateDraft(home, name, { status: "archived", archive_reason: reason || "人工归档" });
  recordDraftEvent(store, found.source_run_id, "skill_archived", {
      draft_name: name,
      reason: draft.archive_reason ?? "",
      source: "manual",
    });
  return draft;
}

export interface SweepResult {
  archived: { name: string; from: string; to: string; reason: string }[];
  kept: number;
  dryRun: boolean;
}

/**
* 归档长期没人用的已装技能（只动用户自己的 `~/.nyra/skills/`，项目技能与
* 插件技能不动——那些是协作资产，不是个人沉淀）。
* 判定：用量账本有 last_used_at 就用它；没记录的技能用文件 mtime 兜底
* （用量统计从本批才开始，老技能没有使用记录，直接按 mtime 算会误删“一直
* 在用但没记上”的技能吗——不会：没记录 + 文件又老，说明它在统计开始前就
* 已经长期没动过；刚装的技能 mtime 是新的，不会被扫走）。
* 归档 = 文件移进 `~/.nyra/skills-archive/` + 审计行写进 `skills-archive.jsonl`
* （没有运行上下文可写事件，jsonl 就是审计账本）。
*/
/** @deprecated 第 98 批登记：async 路径改用 sweepStaleSkillsAsync；同步版保留兼容。 */
export function sweepStaleSkills(
  home: string,
  opts: { config?: Record<string, unknown>; dryRun?: boolean; now?: Date } = {},
): SweepResult {
  const cfg = skillSedimentationConfig(opts.config ?? {});
  const now = opts.now ?? new Date();
  const dryRun = opts.dryRun === true;
  const thresholdMs = cfg.auto_archive_days * 24 * 60 * 60 * 1000;
  const usage = loadSkillUsage(home);
  const skillsDir = join(home, "skills");
  const archived: SweepResult["archived"] = [];
  let kept = 0;
  if (!existsSync(skillsDir)) return { archived, kept, dryRun };
  const archiveDir = skillArchiveDir(home);
  for (const file of readdirSync(skillsDir).filter((f) => f.endsWith(".md")).sort()) {
    const from = join(skillsDir, file);
    let skillName: string;
    try {
      skillName = parseSkillText(readFileSync(from, "utf-8"), from).name;
    } catch {
      kept++;
      continue;
    }
    // 第 48 批：frontmatter name 未验即拼 rename 目标，../../x 可把
    // 文件移出归档目录并覆盖目标；非法名保留不归档。
    if (!isValidSkillName(skillName)) {
      kept++;
      continue;
    }
    const lastUsed = usage[skillName]?.last_used_at;
    const refMs = lastUsed ? Date.parse(lastUsed) : statSync(from).mtimeMs;
    if (Number.isNaN(refMs) || now.getTime() - refMs < thresholdMs) {
      kept++;
      continue;
    }
    const reason = lastUsed
    ? `超过 ${cfg.auto_archive_days} 天没人用（最后使用 ${lastUsed.slice(0, 10)}）`
    : `无使用记录，且文件超过 ${cfg.auto_archive_days} 天没动过（最后修改 ${new Date(refMs).toISOString().slice(0, 10)}）`;
    let to = join(archiveDir, `${skillName}.md`);
    if (existsSync(to)) to = join(archiveDir, `${skillName}-${now.toISOString().replace(/[:.]/g, "-")}.md`);
    if (!dryRun) {
      mkdirSync(archiveDir, { recursive: true, mode: 0o700 });
      renameRetrySync(from, to);
      appendLedgerLine(
        skillArchiveLogPath(home),
        JSON.stringify({ at: now.toISOString(), name: skillName, reason, from, to }),
      ); // 第 56 批：分段轮转，只分段不删行
    }
    archived.push({ name: skillName, from, to, reason });
  }
  return { archived, kept, dryRun };
}

// ---- Async 双生（第 98 批，97 批残余收口）----------------------------------
// draft/maybeAuto/reject/archive/sweep/unique 的 async 等价：判定/状态机/
// 文案/质量分/归档线与同步版逐字一致，账本与草稿文件 IO 走 fs/promises、
// 运行状态走 loadAsync、事件走 appendEventAsync。第 99 批收口残余
// 同步小段：已装技能走 loadSkillsAsync、用量走 loadSkillUsageAsync、
// 事件读走 RunStore.readEventsAsync。同步版 @deprecated 保留不删。

/** uniqueDraftName 的 async 等价（第 98 批）：草稿去重走 listDraftsAsync；
 * 已装技能去重第 99 批切 loadSkillsAsync，判定与顺序不变。 */
export async function uniqueDraftNameAsync(home: string, workdir: string, base: string): Promise<string> {
  const taken = new Set<string>();
  try {
    for (const s of await loadSkillsAsync(canonicalSkillDirs(workdir, home))) taken.add(s.name);
  } catch { /* 技能目录读失败时只按草稿去重，不拦起草 */ }
  for (const d of await listDraftsAsync(home)) taken.add(d.name);
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${Date.now()}`;
}

async function extractFromRunAsync(store: RunStore, runId: string): Promise<DraftExtraction> {
  const state = await store.loadAsync(runId);
  const toolNames: string[] = [];
  const seen = new Set<string>();
  let toolCalls = 0;
  let toolFailures = 0;
  // 第 99 批：事件读切 readEventsAsync（missing/坏行/符号链接口径同同步版）。
  for (const ev of await store.readEventsAsync(runId)) {
    if (ev["type"] !== "tool_result") continue;
    toolCalls++;
    if (ev["ok"] === false) toolFailures++;
    if (typeof ev["name"] === "string" && ev["name"] && !seen.has(ev["name"])) {
      seen.add(ev["name"]);
      toolNames.push(ev["name"]);
    }
  }
  const verify = (state.verify_result ?? null) as Record<string, unknown> | null;
  return {
    toolNames,
    toolCalls,
    toolFailures,
    changedFiles: [...(state.changed_files ?? [])],
    verifyPassed: typeof verify?.["passed"] === "boolean" ? (verify["passed"] as boolean) : null,
    verifyCommand: typeof state.verify_cmd === "string" ? state.verify_cmd : null,
  };
}

/**
 * draftSkillFromRun 的 async 等价（第 98 批）：资格/质量分/低质自动
 * 归档/分层口径与文案与同步版逐字一致。同步版保留兼容。
 */
export async function draftSkillFromRunAsync(
  store: RunStore,
  runId: string,
  opts: { home: string; config?: Record<string, unknown> },
): Promise<DraftResult> {
  const home = opts.home;
  const cfg = skillSedimentationConfig(opts.config ?? {});
  let state;
  try {
    state = await store.loadAsync(runId);
  } catch (err: unknown) {
    return { draft: null, reason: `找不到运行 ${runId}：${err instanceof Error ? err.message : String(err)}` };
  }
  const eligible = cfg.require_verified ? state.status === "verified" : ["verified", "completed_unverified"].includes(state.status);
  if (!eligible) {
    return {
      draft: null,
      reason: cfg.require_verified
      ? `运行状态是 ${state.status}，require_verified 开启时只有 verified 的运行才能沉淀技能`
      : `运行状态是 ${state.status}，只有成功（verified / completed_unverified）的运行才能沉淀技能`,
    };
  }
  const ext = await extractFromRunAsync(store, runId);
  if (ext.toolCalls < cfg.min_steps) {
    return { draft: null, reason: `工具调用只有 ${ext.toolCalls} 次，少于最少 ${cfg.min_steps} 次，不值得沉淀为技能` };
  }
  const quality = scoreDraft(state.status, ext);
  const base = slugFromTask(state.task, runId);
  const name = await uniqueDraftNameAsync(home, state.workdir, base);
  let installed: Skill[] = [];
  try {
    installed = await loadSkillsAsync(canonicalSkillDirs(state.workdir, home));
  } catch { installed = []; }
  const atoms = findAtomicCover(ext.toolNames, installed);
  const layer: SkillLayer = atoms.length > 0 || ext.toolNames.length >= 2 ? "composite" : "atomic";
  const archived = quality.score < DRAFT_QUALITY_ARCHIVE_BELOW;
  const now = new Date().toISOString();
  const draft: SkillDraft = {
    name,
    status: archived ? "archived" : "pending",
    source_run_id: runId,
    source_task: state.task,
    tool_names: ext.toolNames,
    tool_calls: ext.toolCalls,
    tool_failures: ext.toolFailures,
    changed_files: ext.changedFiles,
    quality,
    layer,
    atom_skills: atoms.map((a) => a.name),
    created_at: now,
    updated_at: now,
    ...(archived ? { archive_reason: `质量分 ${quality.score}（< ${DRAFT_QUALITY_ARCHIVE_BELOW}）：${quality.reasons.join("；")}` } : {}),
  };
  const dir = skillDraftsDir(home);
  await mkdirAsync(dir, { recursive: true, mode: 0o700 });
  await writeFileAsync(join(dir, `${name}.md`), renderDraftMarkdown(draft, ext, ext.verifyCommand, atoms), "utf-8");
  const ledger = await loadDraftLedgerAsync(home);
  ledger.drafts.push(draft);
  await saveDraftLedgerAsync(home, ledger);
  await recordDraftEventAsync(store, runId, "skill_draft_created", {
      draft_name: name,
      run_id: runId,
      quality: quality.score,
      status: draft.status,
    });
  return { draft, reason: archived ? `草稿已自动归档（${draft.archive_reason ?? ""}）` : "" };
}

/**
 * maybeAutoDraft 的 async 等价（第 98 批）：只起草、不批准，任何失败
 * 都吞掉、永不破坏运行本身；未开启直接回 null。同步版保留兼容。
 */
export async function maybeAutoDraftAsync(
  home: string,
  config: Record<string, unknown>,
  store: RunStore,
  runId: string,
): Promise<SkillDraft | null> {
  try {
    if (!skillSedimentationConfig(config).enabled) return null;
    const { draft } = await draftSkillFromRunAsync(store, runId, { home, config });
    return draft;
  } catch {
    return null;
  }
}

/** rejectDraft 的 async 等价（第 98 批）：状态机/文案一致。同步版保留兼容。 */
export async function rejectDraftAsync(home: string, name: string, store: RunStore): Promise<SkillDraft> {
  const found = await findDraftAsync(home, name);
  if (!found) throw new SkillDraftError(`没有名为 ${name} 的技能草稿（先 nyra skills drafts 看看）`);
  if (found.status !== "pending") {
    throw new SkillDraftError(`草稿 ${name} 当前状态是 ${found.status}，只有 pending 的草稿能拒绝`);
  }
  const draft = await updateDraftAsync(home, name, { status: "rejected" });
  await recordDraftEventAsync(store, found.source_run_id, "skill_draft_rejected", {
      draft_name: name,
      run_id: found.source_run_id,
    });
  return draft;
}

/** archiveDraft 的 async 等价（第 98 批）：状态机/文案一致。同步版保留兼容。 */
export async function archiveDraftAsync(home: string, name: string, reason: string, store: RunStore): Promise<SkillDraft> {
  const found = await findDraftAsync(home, name);
  if (!found) throw new SkillDraftError(`没有名为 ${name} 的技能草稿（先 nyra skills drafts 看看）`);
  if (found.status !== "pending" && found.status !== "rejected") {
    throw new SkillDraftError(`草稿 ${name} 当前状态是 ${found.status}，不能归档`);
  }
  const draft = await updateDraftAsync(home, name, { status: "archived", archive_reason: reason || "人工归档" });
  await recordDraftEventAsync(store, found.source_run_id, "skill_archived", {
      draft_name: name,
      reason: draft.archive_reason ?? "",
      source: "manual",
    });
  return draft;
}

async function pathExistsAsync(path: string): Promise<boolean> {
  try {
    await accessAsync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * sweepStaleSkills 的 async 等价（第 98 批）：判定（last_used_at 优先、
 * mtime 兜底、非法名保留、dryRun 不动盘）与归档审计口径与同步版
 * 逐字一致；用量读第 99 批切 loadSkillUsageAsync。同步版保留兼容。
 */
export async function sweepStaleSkillsAsync(
  home: string,
  opts: { config?: Record<string, unknown>; dryRun?: boolean; now?: Date } = {},
): Promise<SweepResult> {
  const cfg = skillSedimentationConfig(opts.config ?? {});
  const now = opts.now ?? new Date();
  const dryRun = opts.dryRun === true;
  const thresholdMs = cfg.auto_archive_days * 24 * 60 * 60 * 1000;
  const usage = await loadSkillUsageAsync(home);
  const skillsDir = join(home, "skills");
  const archived: SweepResult["archived"] = [];
  let kept = 0;
  if (!(await pathExistsAsync(skillsDir))) return { archived, kept, dryRun };
  const archiveDir = skillArchiveDir(home);
  for (const file of (await readdirAsync(skillsDir)).filter((f) => f.endsWith(".md")).sort()) {
    const from = join(skillsDir, file);
    let skillName: string;
    try {
      skillName = parseSkillText(await readFileAsync(from, "utf-8"), from).name;
    } catch {
      kept++;
      continue;
    }
    if (!isValidSkillName(skillName)) {
      kept++;
      continue;
    }
    const lastUsed = usage[skillName]?.last_used_at;
    const refMs = lastUsed ? Date.parse(lastUsed) : (await statAsync(from)).mtimeMs;
    if (Number.isNaN(refMs) || now.getTime() - refMs < thresholdMs) {
      kept++;
      continue;
    }
    const reason = lastUsed
    ? `超过 ${cfg.auto_archive_days} 天没人用（最后使用 ${lastUsed.slice(0, 10)}）`
    : `无使用记录，且文件超过 ${cfg.auto_archive_days} 天没动过（最后修改 ${new Date(refMs).toISOString().slice(0, 10)}）`;
    let to = join(archiveDir, `${skillName}.md`);
    if (await pathExistsAsync(to)) to = join(archiveDir, `${skillName}-${now.toISOString().replace(/[:.]/g, "-")}.md`);
    if (!dryRun) {
      await mkdirAsync(archiveDir, { recursive: true, mode: 0o700 });
      await renameRetryAsync(from, to);
      await appendLedgerLineAsync(
        skillArchiveLogPath(home),
        JSON.stringify({ at: now.toISOString(), name: skillName, reason, from, to }),
      );
    }
    archived.push({ name: skillName, from, to, reason });
  }
  return { archived, kept, dryRun };
}
