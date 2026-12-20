// src/learning.ts — O5：记忆/学习的产品化。
//
// 把三条已有的学习来源（对话提炼的候选记忆、运行沉淀的技能草稿、
// agent 声明）收进一个用户可见的学习队列：每人一个空间
// `~/.nyra/learning/<owner>.json`（owner 默认 "default"，登录后按账号 id），
// 提案 → 人工审核（记忆过证据门）→ 发布（记忆进库 / 技能安装 / 声明落盘）
// → 分享给组织。学习永远要人批：没有自动批准；队列里只记标题与来源，
// 不把用户原话全文写进审计与运行事件。
//
// 依赖：memoryProposals（候选记忆队列）、skillDrafts（技能草稿）、
// agentDecl（声明校验与落盘）、memoryGate（证据门）、orgs（分享目标组织）。
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { mkdir as mkdirAsync, readFile as readFileAsync } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { resolveNyraHome } from "./memory.ts";
import { RunStore } from "./runs.ts";
import { atomicWriteFileAsync, atomicWriteFileSync, scheduleCoalescedFsyncAsync } from "./fsyncCoalesce.ts";
import { hasReservedSegment } from "./pathGuard.ts";
import { warnAuditWriteFailure } from "./auditWarn.ts";
import { appendLedgerLine, appendLedgerLineAsync } from "./resourceLimits.ts";
import {
  approveMemoryProposal,
  approveMemoryProposalAsync,
  readMemoryProposals,
  readMemoryProposalsAsync,
} from "./memoryProposals.ts";
import {
  approveDraft,
  approveDraftAsync,
  verifyDraft,
  verifyDraftAsync,
  findDraft,
  findDraftAsync,
  listDrafts,
  listDraftsAsync,
} from "./skillDrafts.ts";
import { loadConfig, loadConfigAsync } from "./config.ts";
import { TOOL_SCHEMAS } from "./tools.ts";
import {
  parseAgentDeclText,
  saveAgentDecl,
  saveAgentDeclAsync,
} from "./agentDecl.ts";
import { validateOpts, validateOptsAsync } from "./agentDeclCli.ts";
import { verifyEvidenceQuotes } from "./memoryGate.ts";
import { loadOrgBook, loadOrgBookAsync } from "./orgs.ts";
import { fileFingerprintAsync, fileFingerprintSync, renameCorruptIfUnchangedAsync, renameCorruptIfUnchangedSync } from "./corruptBackup.ts";

export class LearningError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LearningError";
  }
}

export const LEARNING_DIR = "learning";
export const LEARNING_AUDIT_FILE = "learning-audit.jsonl";

export type LearningKind = "memory" | "skill" | "agent";
export type LearningStatus = "pending" | "approved" | "rejected" | "published";

export const LEARNING_KINDS: readonly LearningKind[] = ["memory", "skill", "agent"];
export const LEARNING_STATUSES: readonly LearningStatus[] = ["pending", "approved", "rejected", "published"];

export interface LearningProposal {
  /** `lrn_` + 12 位十六进制。 */
  id: string;
  kind: LearningKind;
  owner: string;
  title: string;
  summary: string;
  /** 来源：会话 id / 运行 id / 文件名。 */
  source: string;
  /** 依据：用户原话引用（记忆）或证据行， publish 前过证据门。 */
  evidence: string[];
  /** 底层引用：记忆候选 id（memp_…）/ 技能草稿名 / agent 声明名。 */
  ref: string;
  /** 按种类放的发布用料：记忆 {content, evidenceSource}；agent {text}；技能为空。 */
  payload: Record<string, unknown>;
  status: LearningStatus;
  created_at: string;
  decided_at: string | null;
  decision_reason: string | null;
  /** 发布后的落点：记忆条目 id / 技能安装路径 / 声明文件路径。 */
  published_ref: string | null;
  /** 分享给的组织 id 列表（状态不动，分享只记账）。 */
  shared_to: string[];
  shared_at: string | null;
}

export interface LearningBook {
  version: 1;
  owner: string;
  proposals: LearningProposal[];
}

export function learningDir(home: string): string {
  return join(resolveNyraHome(home), LEARNING_DIR);
}

/** owner 只认账号 id 形（字母数字 _ -，最长 64 字），其余一律回 default。 */
export function normalizeOwner(owner: unknown): string {
  if (typeof owner === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(owner) && !hasReservedSegment(owner)) return owner;
  return "default";
}

export function learningPath(home: string, owner: string): string {
  return join(learningDir(home), `${normalizeOwner(owner)}.json`);
}

function atomicWriteJson(path: string, data: unknown): void {
  atomicWriteFileSync(path, JSON.stringify(data, null, 2) + "\n", { durability: "coalesced", dirMode: 0o700 }); // 第 48 批 wx+随机
}

function newLearningId(): string {
  return "lrn_" + randomBytes(6).toString("hex");
}

function isLearningProposal(raw: unknown): raw is LearningProposal {
  if (!raw || typeof raw !== "object") return false;
  const p = raw as Record<string, unknown>;
  if (typeof p["id"] !== "string" || !/^lrn_[0-9a-f]{12}$/.test(p["id"])) return false;
  if (p["kind"] !== "memory" && p["kind"] !== "skill" && p["kind"] !== "agent") return false;
  if (typeof p["title"] !== "string" || typeof p["summary"] !== "string") return false;
  if (typeof p["source"] !== "string" || typeof p["ref"] !== "string") return false;
  if (!Array.isArray(p["evidence"]) || typeof p["payload"] !== "object" || p["payload"] === null) return false;
  if (p["status"] !== "pending" && p["status"] !== "approved" && p["status"] !== "rejected" && p["status"] !== "published") return false;
  return true;
}

/** @deprecated 第 97 批登记：async 路径改用 loadLearningBookAsync；同步版保留兼容。 */
export function loadLearningBook(home: string, owner: string): LearningBook {
  const who = normalizeOwner(owner);
  const path = learningPath(home, who);
  const fp = fileFingerprintSync(path);
  if (!existsSync(path)) return { version: 1, owner: who, proposals: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    const backup = `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    try { renameCorruptIfUnchangedSync(path, backup, fp); } catch { /* ignore */ }
    throw new LearningError(`学习队列已损坏，已备份到 ${backup}，请检查后再试`);
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as LearningBook).proposals)) {
    throw new LearningError("学习队列结构不对（须含 proposals 列表）");
  }
  return { version: 1, owner: who, proposals: (parsed as LearningBook).proposals.filter(isLearningProposal) };
}

function saveLearningBook(home: string, book: LearningBook): void {
  atomicWriteJson(learningPath(home, book.owner), book);
}

/** @deprecated 第 97 批登记：async 路径改用 listLearningAsync；同步版保留兼容。 */
export function listLearning(
  home: string,
  owner: string,
  opts?: { status?: LearningStatus; kind?: LearningKind; shared?: boolean },
): LearningProposal[] {
  let items = loadLearningBook(home, owner).proposals;
  if (opts?.status) items = items.filter((p) => p.status === opts.status);
  if (opts?.kind) items = items.filter((p) => p.kind === opts.kind);
  if (opts?.shared) items = items.filter((p) => p.shared_to.length > 0);
  return items;
}

/** @deprecated 第 97 批登记：async 路径改用 getLearningAsync；同步版保留兼容。 */
export function getLearning(home: string, owner: string, id: string): LearningProposal | null {
  return loadLearningBook(home, owner).proposals.find((p) => p.id === id) ?? null;
}

// ---- 审计与运行事件（只记 id 与种类，不记标题/正文）-----------------------

/** @deprecated 第 97 批登记：async 路径改用 appendLearningAuditAsync；同步版保留兼容。 */
export function appendLearningAudit(home: string, entry: Record<string, unknown>): void {
  // 第 44 批：审计写失败 stderr 警告、不抛错（与 appendPeerAudit 同款）。
  try {
    const dir = resolveNyraHome(home);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    appendLedgerLine(join(dir, LEARNING_AUDIT_FILE), JSON.stringify({ at: new Date().toISOString(), ...entry })); // 第 56 批：分段轮转，只分段不删行
    void scheduleCoalescedFsyncAsync(join(dir, LEARNING_AUDIT_FILE));
  } catch (err) {
    warnAuditWriteFailure(LEARNING_AUDIT_FILE, err);
  }
}

/** 学习变更单独建一条只记 learning_* 事件的运行（与组织同款做法）。 */
/** @deprecated 第 97 批登记：async 路径改用 recordLearningEventAsync；同步版保留兼容。 */
export function recordLearningEvent(home: string, type: string, fields: Record<string, unknown>): string | null {
  try {
    const store = new RunStore(join(resolveNyraHome(home), "runs"));
    const state = store.create(`学习：${type}`, "learning", process.cwd(), "readonly", 1, "running");
    store.appendEvent(state.run_id, type, fields);
    store.setStatus(state.run_id, "completed_unverified");
    return state.run_id;
  } catch {
    return null;
  }
}

function auditAndEvent(home: string, action: string, proposal: LearningProposal, extra?: Record<string, unknown>): void {
  appendLearningAudit(home, { action, learning_id: proposal.id, kind: proposal.kind, owner: proposal.owner, ...(extra ?? {}) });
  recordLearningEvent(home, action, { learning_id: proposal.id, kind: proposal.kind, ...(extra ?? {}) });
}

// ---- 提案 -----------------------------------------------------------------

export interface ProposeLearningInput {
  kind: LearningKind;
  title: string;
  summary: string;
  source: string;
  evidence?: string[];
  ref: string;
  payload?: Record<string, unknown>;
}

function cleanText(text: string, max: number, label: string): string {
  const t = text.trim();
  if (!t) throw new LearningError(`${label}不能为空`);
  if (t.length > max) throw new LearningError(`${label}太长（最多 ${max} 字）`);
  return t;
}

/** 提案校验与拼装核（第 97 批抽出，sync/async 共用）：文案与上限逐字一致。 */
function buildProposal(owner: string, input: ProposeLearningInput): LearningProposal {
  if (!LEARNING_KINDS.includes(input.kind)) throw new LearningError(`学习种类只认 memory / skill / agent，当前是 ${input.kind}`);
  const title = cleanText(input.title, 100, "标题");
  const summary = cleanText(input.summary, 500, "摘要");
  const source = cleanText(input.source, 200, "来源");
  const ref = cleanText(input.ref, 100, "引用");
  const evidence = (input.evidence ?? []).map((e) => e.trim()).filter(Boolean).slice(0, 10);
  for (const e of evidence) {
    if (e.length > 300) throw new LearningError("依据每条最多 300 字");
  }
  const payload = input.payload ?? {};
  if (input.kind === "memory") {
    if (typeof payload["content"] !== "string" || payload["content"].trim().length < 6) {
      throw new LearningError("记忆提案须带 content（至少 6 字）");
    }
  }
  if (input.kind === "agent") {
    if (typeof payload["text"] !== "string" || !payload["text"].trim()) {
      throw new LearningError("agent 提案须带声明正文 text");
    }
  }
  return {
    id: newLearningId(),
    kind: input.kind,
    owner: normalizeOwner(owner),
    title,
    summary,
    source,
    evidence,
    ref,
    payload,
    status: "pending",
    created_at: new Date().toISOString(),
    decided_at: null,
    decision_reason: null,
    published_ref: null,
    shared_to: [],
    shared_at: null,
  };
}

/** @deprecated 第 97 批登记：async 路径改用 proposeLearningAsync；同步版保留兼容。 */
export function proposeLearning(home: string, owner: string, input: ProposeLearningInput): LearningProposal {
  const proposal = buildProposal(owner, input);
  const book = loadLearningBook(home, owner);
  book.proposals.push(proposal);
  saveLearningBook(home, book);
  auditAndEvent(home, "learning_proposed", proposal);
  return proposal;
}

// ---- 扫描：把已有的两个队列收进学习队列（不重复收）------------------------

/** @deprecated 第 97 批登记：async 路径改用 scanLearningAsync；同步版保留兼容。 */
export function scanLearning(home: string, owner: string): { created: LearningProposal[]; skipped: number } {
  const book = loadLearningBook(home, owner);
  const queued = new Set(book.proposals.map((p) => `${p.kind}:${p.ref}`));
  const created: LearningProposal[] = [];
  let skipped = 0;
  for (const cand of readMemoryProposals(home)) {
    if (cand.status !== "pending") { skipped += 1; continue; }
    if (queued.has(`memory:${cand.id}`)) { skipped += 1; continue; }
    created.push(proposeLearning(home, owner, {
      kind: "memory",
      title: cand.subject,
      summary: cand.content.slice(0, 500),
      source: `会话 ${cand.sourceSession}`,
      evidence: cand.evidenceQuotes,
      ref: cand.id,
      payload: { content: cand.content, evidenceSource: cand.evidenceSource },
    }));
    queued.add(`memory:${cand.id}`);
  }
  for (const draft of listDrafts(home)) {
    if (draft.status !== "pending") { skipped += 1; continue; }
    if (queued.has(`skill:${draft.name}`)) { skipped += 1; continue; }
    created.push(proposeLearning(home, owner, {
      kind: "skill",
      title: draft.name,
      summary: `源运行 ${draft.source_run_id} 沉淀的技能草稿（${draft.tool_calls} 次工具调用，质量分 ${draft.quality.score}）`,
      source: `运行 ${draft.source_run_id}`,
      evidence: [],
      ref: draft.name,
      payload: {},
    }));
    queued.add(`skill:${draft.name}`);
  }
  return { created, skipped };
}

// ---- 审核与发布 ------------------------------------------------------------

/** 审核时按种类过门：记忆走证据门逐字对照；技能看草稿还在不在；agent 先解析校验。 */
/** @deprecated 第 97 批登记：async 路径改用 approveLearningAsync；同步版保留兼容。 */
export function approveLearning(
  home: string,
  owner: string,
  id: string,
): { ok: boolean; proposal: LearningProposal | null; reason?: string; message?: string } {
  const book = loadLearningBook(home, owner);
  const idx = book.proposals.findIndex((p) => p.id === id);
  if (idx < 0) return { ok: false, proposal: null, reason: "not-found", message: `找不到学习提案 ${id}` };
  const proposal = book.proposals[idx]!;
  if (proposal.status !== "pending") {
    return { ok: false, proposal, reason: "already-decided", message: `学习提案 ${id} 已是 ${proposal.status}，不能再批准` };
  }
  const fail = (reason: string, message: string) => {
    proposal.decision_reason = reason;
    book.proposals[idx] = proposal;
    saveLearningBook(home, book);
    return { ok: false, proposal, reason, message };
  };
  if (proposal.kind === "memory") {
    const source = typeof proposal.payload["evidenceSource"] === "string" ? proposal.payload["evidenceSource"] : "";
    const gate = verifyEvidenceQuotes(source, proposal.evidence);
    if (!gate.ok) return fail(gate.reason, `证据门拦下：${gate.reason}（依据须是用户原话逐字引用）`);
  }
  if (proposal.kind === "skill") {
    const draft = findDraft(home, proposal.ref);
    if (!draft) return fail("draft-missing", `技能草稿 ${proposal.ref} 不见了（先 nyra skills drafts 看看）`);
    if (draft.status !== "pending") return fail("draft-decided", `技能草稿 ${proposal.ref} 已是 ${draft.status}，不能再批准`);
  }
  if (proposal.kind === "agent") {
    try {
      parseAgentDeclText(String(proposal.payload["text"] ?? ""), `${proposal.ref}.yaml`, validateOpts(home));
    } catch (err) {
      return fail("decl-invalid", `声明校验失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }
  proposal.status = "approved";
  proposal.decided_at = new Date().toISOString();
  proposal.decision_reason = null;
  book.proposals[idx] = proposal;
  saveLearningBook(home, book);
  auditAndEvent(home, "learning_approved", proposal);
  return { ok: true, proposal };
}

/** @deprecated 第 97 批登记：async 路径改用 rejectLearningAsync；同步版保留兼容。 */
export function rejectLearning(
  home: string,
  owner: string,
  id: string,
  reason?: string,
): { ok: boolean; proposal: LearningProposal | null; message?: string } {
  const book = loadLearningBook(home, owner);
  const idx = book.proposals.findIndex((p) => p.id === id);
  if (idx < 0) return { ok: false, proposal: null, message: `找不到学习提案 ${id}` };
  const proposal = book.proposals[idx]!;
  if (proposal.status !== "pending" && proposal.status !== "approved") {
    return { ok: false, proposal, message: `学习提案 ${id} 已是 ${proposal.status}，不能再拒绝` };
  }
  proposal.status = "rejected";
  proposal.decided_at = new Date().toISOString();
  proposal.decision_reason = (reason ?? "").trim() || "user-rejected";
  book.proposals[idx] = proposal;
  saveLearningBook(home, book);
  auditAndEvent(home, "learning_rejected", proposal);
  return { ok: true, proposal };
}

/** 发布：只有 approved 能发布；记忆进库 / 技能安装 / 声明落盘，底层失败时状态不动。 */
/** @deprecated 第 97 批登记：async 路径改用 publishLearningAsync；同步版保留兼容。 */
export function publishLearning(
  home: string,
  owner: string,
  id: string,
): { ok: boolean; proposal: LearningProposal | null; reason?: string; message?: string } {
  const book = loadLearningBook(home, owner);
  const idx = book.proposals.findIndex((p) => p.id === id);
  if (idx < 0) return { ok: false, proposal: null, reason: "not-found", message: `找不到学习提案 ${id}` };
  const proposal = book.proposals[idx]!;
  if (proposal.status !== "approved") {
    return { ok: false, proposal, reason: "not-approved", message: `学习提案 ${id} 还没批准（当前 ${proposal.status}），先 approve 再发布` };
  }
  try {
    let publishedRef: string;
    if (proposal.kind === "memory") {
      const result = approveMemoryProposal(home, proposal.ref, {
        content: typeof proposal.payload["content"] === "string" ? proposal.payload["content"] : undefined,
      });
      if (!result.ok || !result.entryId) {
        return { ok: false, proposal, reason: result.reason ?? "memory-publish-failed", message: result.message ?? "记忆进库失败" };
      }
      publishedRef = result.entryId;
    } else if (proposal.kind === "skill") {
      const store = new RunStore(join(resolveNyraHome(home), "runs"));
      // 十年清单第 8 项：学习队列里的人工批准是第二道门，发布时先走第一道验证门
      // （技术检查，不调模型）；验证不过发布失败、提案状态不动。
      const knownTools = TOOL_SCHEMAS.map((s) => (s["function"] as Record<string, unknown>)["name"] as string);
      verifyDraft(home, proposal.ref, store, { knownTools });
      const { installedPath } = approveDraft(home, proposal.ref, store, { config: loadConfig(home) });
      publishedRef = installedPath;
    } else {
      const text = String(proposal.payload["text"] ?? "");
      const decl = parseAgentDeclText(text, `${proposal.ref}.yaml`, validateOpts(home));
      publishedRef = saveAgentDecl(home, decl, text, `${proposal.ref}.yaml`, false);
    }
    proposal.status = "published";
    proposal.published_ref = publishedRef;
    book.proposals[idx] = proposal;
    saveLearningBook(home, book);
    auditAndEvent(home, "learning_published", proposal);
    return { ok: true, proposal };
  } catch (err) {
    return { ok: false, proposal, reason: "publish-failed", message: err instanceof Error ? err.message : String(err) };
  }
}

/** 分享给组织：状态不动，只记 shared_to + shared_at + 审计/事件（组织须存在）。 */
/** @deprecated 第 97 批登记：async 路径改用 shareLearningAsync；同步版保留兼容。 */
export function shareLearning(
  home: string,
  owner: string,
  id: string,
  orgRef: string,
): { ok: boolean; proposal: LearningProposal | null; message?: string } {
  const book = loadLearningBook(home, owner);
  const idx = book.proposals.findIndex((p) => p.id === id);
  if (idx < 0) return { ok: false, proposal: null, message: `找不到学习提案 ${id}` };
  const proposal = book.proposals[idx]!;
  if (proposal.status !== "approved" && proposal.status !== "published") {
    return { ok: false, proposal, message: `学习提案 ${id} 还没批准（当前 ${proposal.status}），先 approve 再分享` };
  }
  const orgBook = loadOrgBook(home);
  const org = orgBook.orgs.find((o) => o.id === orgRef) ?? orgBook.orgs.find((o) => o.name === orgRef);
  if (!org) return { ok: false, proposal, message: `没有这个组织：${orgRef}` };
  if (!proposal.shared_to.includes(org.id)) proposal.shared_to.push(org.id);
  proposal.shared_at = new Date().toISOString();
  book.proposals[idx] = proposal;
  saveLearningBook(home, book);
  auditAndEvent(home, "learning_shared", proposal, { org_id: org.id });
  return { ok: true, proposal };
}

/** 从队列里删：只删 pending / rejected 的提案（已批准/已发布的走 reject 或留痕，不静默删）。 */
/** @deprecated 第 97 批登记：async 路径改用 removeLearningAsync；同步版保留兼容。 */
export function removeLearning(
  home: string,
  owner: string,
  id: string,
): { ok: boolean; proposal: LearningProposal | null; message?: string } {
  const book = loadLearningBook(home, owner);
  const idx = book.proposals.findIndex((p) => p.id === id);
  if (idx < 0) return { ok: false, proposal: null, message: `找不到学习提案 ${id}` };
  const proposal = book.proposals[idx]!;
  if (proposal.status !== "pending" && proposal.status !== "rejected") {
    return { ok: false, proposal, message: `学习提案 ${id} 已是 ${proposal.status}，不能从队列里删（先 reject 再删，或留着备查）` };
  }
  book.proposals.splice(idx, 1);
  saveLearningBook(home, book);
  appendLearningAudit(home, { action: "learning_removed", learning_id: proposal.id, kind: proposal.kind, owner: proposal.owner });
  return { ok: true, proposal };
}

// ---- Async 双生（第 97 批）------------------------------------------------
// 同步版全部保留兼容（@deprecated 登记）；async 生产入口（learningCli、
// gateway 学习只读面）切本面。校验/状态机/文案/审计字段与同步版逐字
// 一致，下游一律走 Async 面（memoryProposals/skillDrafts/agentDecl/
// orgs/config/RunStore/账本追加），不留同步 IO 中介。

/**
 * loadLearningBook 的 async 等价：不存在回空队列；损坏先备份
 * （rename 移走，同同步版）再抛错、结构校验文案逐字一致。
 * 损坏 fail-closed：读不了（非 ENOENT）不伪装成空队列。
 */
export async function loadLearningBookAsync(home: string, owner: string): Promise<LearningBook> {
  const who = normalizeOwner(owner);
  const path = learningPath(home, who);
  const fp = await fileFingerprintAsync(path);
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFileAsync(path, "utf-8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { version: 1, owner: who, proposals: [] };
    }
    const backup = `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    try { await renameCorruptIfUnchangedAsync(path, backup, fp); } catch { /* ignore */ }
    throw new LearningError(`学习队列已损坏，已备份到 ${backup}，请检查后再试`);
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as LearningBook).proposals)) {
    throw new LearningError("学习队列结构不对（须含 proposals 列表）");
  }
  return { version: 1, owner: who, proposals: (parsed as LearningBook).proposals.filter(isLearningProposal) };
}

async function saveLearningBookAsync(home: string, book: LearningBook): Promise<void> {
  await atomicWriteFileAsync(
    learningPath(home, book.owner),
    JSON.stringify(book, null, 2) + "\n",
    { durability: "coalesced", dirMode: 0o700 },
  );
}

/** listLearning 的 async 等价：过滤口径一致。 */
export async function listLearningAsync(
  home: string,
  owner: string,
  opts?: { status?: LearningStatus; kind?: LearningKind; shared?: boolean },
): Promise<LearningProposal[]> {
  let items = (await loadLearningBookAsync(home, owner)).proposals;
  if (opts?.status) items = items.filter((p) => p.status === opts.status);
  if (opts?.kind) items = items.filter((p) => p.kind === opts.kind);
  if (opts?.shared) items = items.filter((p) => p.shared_to.length > 0);
  return items;
}

/** getLearning 的 async 等价。 */
export async function getLearningAsync(home: string, owner: string, id: string): Promise<LearningProposal | null> {
  return (await loadLearningBookAsync(home, owner)).proposals.find((p) => p.id === id) ?? null;
}

/** appendLearningAudit 的 async 等价：写失败警告不抛错口径一致。 */
export async function appendLearningAuditAsync(home: string, entry: Record<string, unknown>): Promise<void> {
  try {
    const dir = resolveNyraHome(home);
    await mkdirAsync(dir, { recursive: true, mode: 0o700 });
    await appendLedgerLineAsync(join(dir, LEARNING_AUDIT_FILE), JSON.stringify({ at: new Date().toISOString(), ...entry }));
    void scheduleCoalescedFsyncAsync(join(dir, LEARNING_AUDIT_FILE));
  } catch (err) {
    warnAuditWriteFailure(LEARNING_AUDIT_FILE, err);
  }
}

/** recordLearningEvent 的 async 等价：RunStore 全走 Async 面，失败回 null。 */
export async function recordLearningEventAsync(home: string, type: string, fields: Record<string, unknown>): Promise<string | null> {
  try {
    const store = new RunStore(join(resolveNyraHome(home), "runs"));
    const state = await store.createAsync(`学习：${type}`, "learning", process.cwd(), "readonly", 1, "running");
    await store.appendEventAsync(state.run_id, type, fields);
    await store.setStatusAsync(state.run_id, "completed_unverified");
    return state.run_id;
  } catch {
    return null;
  }
}

async function auditAndEventAsync(home: string, action: string, proposal: LearningProposal, extra?: Record<string, unknown>): Promise<void> {
  await appendLearningAuditAsync(home, { action, learning_id: proposal.id, kind: proposal.kind, owner: proposal.owner, ...(extra ?? {}) });
  await recordLearningEventAsync(home, action, { learning_id: proposal.id, kind: proposal.kind, ...(extra ?? {}) });
}

/** proposeLearning 的 async 等价：拼装核共用。 */
export async function proposeLearningAsync(home: string, owner: string, input: ProposeLearningInput): Promise<LearningProposal> {
  const proposal = buildProposal(owner, input);
  const book = await loadLearningBookAsync(home, owner);
  book.proposals.push(proposal);
  await saveLearningBookAsync(home, book);
  await auditAndEventAsync(home, "learning_proposed", proposal);
  return proposal;
}

/** scanLearning 的 async 等价：候选记忆/技能草稿走 Async 读面，逐条 await 提案（顺序与同步版一致）。 */
export async function scanLearningAsync(home: string, owner: string): Promise<{ created: LearningProposal[]; skipped: number }> {
  const book = await loadLearningBookAsync(home, owner);
  const queued = new Set(book.proposals.map((p) => `${p.kind}:${p.ref}`));
  const created: LearningProposal[] = [];
  let skipped = 0;
  for (const cand of await readMemoryProposalsAsync(home)) {
    if (cand.status !== "pending") { skipped += 1; continue; }
    if (queued.has(`memory:${cand.id}`)) { skipped += 1; continue; }
    created.push(await proposeLearningAsync(home, owner, {
      kind: "memory",
      title: cand.subject,
      summary: cand.content.slice(0, 500),
      source: `会话 ${cand.sourceSession}`,
      evidence: cand.evidenceQuotes,
      ref: cand.id,
      payload: { content: cand.content, evidenceSource: cand.evidenceSource },
    }));
    queued.add(`memory:${cand.id}`);
  }
  for (const draft of await listDraftsAsync(home)) {
    if (draft.status !== "pending") { skipped += 1; continue; }
    if (queued.has(`skill:${draft.name}`)) { skipped += 1; continue; }
    created.push(await proposeLearningAsync(home, owner, {
      kind: "skill",
      title: draft.name,
      summary: `源运行 ${draft.source_run_id} 沉淀的技能草稿（${draft.tool_calls} 次工具调用，质量分 ${draft.quality.score}）`,
      source: `运行 ${draft.source_run_id}`,
      evidence: [],
      ref: draft.name,
      payload: {},
    }));
    queued.add(`skill:${draft.name}`);
  }
  return { created, skipped };
}

/** approveLearning 的 async 等价：证据门/草稿/声明校验口径与文案逐字一致。 */
export async function approveLearningAsync(
  home: string,
  owner: string,
  id: string,
): Promise<{ ok: boolean; proposal: LearningProposal | null; reason?: string; message?: string }> {
  const book = await loadLearningBookAsync(home, owner);
  const idx = book.proposals.findIndex((p) => p.id === id);
  if (idx < 0) return { ok: false, proposal: null, reason: "not-found", message: `找不到学习提案 ${id}` };
  const proposal = book.proposals[idx]!;
  if (proposal.status !== "pending") {
    return { ok: false, proposal, reason: "already-decided", message: `学习提案 ${id} 已是 ${proposal.status}，不能再批准` };
  }
  const fail = async (reason: string, message: string) => {
    proposal.decision_reason = reason;
    book.proposals[idx] = proposal;
    await saveLearningBookAsync(home, book);
    return { ok: false, proposal, reason, message };
  };
  if (proposal.kind === "memory") {
    const source = typeof proposal.payload["evidenceSource"] === "string" ? proposal.payload["evidenceSource"] : "";
    const gate = verifyEvidenceQuotes(source, proposal.evidence);
    if (!gate.ok) return fail(gate.reason, `证据门拦下：${gate.reason}（依据须是用户原话逐字引用）`);
  }
  if (proposal.kind === "skill") {
    const draft = await findDraftAsync(home, proposal.ref);
    if (!draft) return fail("draft-missing", `技能草稿 ${proposal.ref} 不见了（先 nyra skills drafts 看看）`);
    if (draft.status !== "pending") return fail("draft-decided", `技能草稿 ${proposal.ref} 已是 ${draft.status}，不能再批准`);
  }
  if (proposal.kind === "agent") {
    try {
      parseAgentDeclText(String(proposal.payload["text"] ?? ""), `${proposal.ref}.yaml`, await validateOptsAsync(home));
    } catch (err) {
      return fail("decl-invalid", `声明校验失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }
  proposal.status = "approved";
  proposal.decided_at = new Date().toISOString();
  proposal.decision_reason = null;
  book.proposals[idx] = proposal;
  await saveLearningBookAsync(home, book);
  await auditAndEventAsync(home, "learning_approved", proposal);
  return { ok: true, proposal };
}

/** rejectLearning 的 async 等价。 */
export async function rejectLearningAsync(
  home: string,
  owner: string,
  id: string,
  reason?: string,
): Promise<{ ok: boolean; proposal: LearningProposal | null; message?: string }> {
  const book = await loadLearningBookAsync(home, owner);
  const idx = book.proposals.findIndex((p) => p.id === id);
  if (idx < 0) return { ok: false, proposal: null, message: `找不到学习提案 ${id}` };
  const proposal = book.proposals[idx]!;
  if (proposal.status !== "pending" && proposal.status !== "approved") {
    return { ok: false, proposal, message: `学习提案 ${id} 已是 ${proposal.status}，不能再拒绝` };
  }
  proposal.status = "rejected";
  proposal.decided_at = new Date().toISOString();
  proposal.decision_reason = (reason ?? "").trim() || "user-rejected";
  book.proposals[idx] = proposal;
  await saveLearningBookAsync(home, book);
  await auditAndEventAsync(home, "learning_rejected", proposal);
  return { ok: true, proposal };
}

/** publishLearning 的 async 等价：底层发布全走 Async 面，失败状态不动口径一致。 */
export async function publishLearningAsync(
  home: string,
  owner: string,
  id: string,
): Promise<{ ok: boolean; proposal: LearningProposal | null; reason?: string; message?: string }> {
  const book = await loadLearningBookAsync(home, owner);
  const idx = book.proposals.findIndex((p) => p.id === id);
  if (idx < 0) return { ok: false, proposal: null, reason: "not-found", message: `找不到学习提案 ${id}` };
  const proposal = book.proposals[idx]!;
  if (proposal.status !== "approved") {
    return { ok: false, proposal, reason: "not-approved", message: `学习提案 ${id} 还没批准（当前 ${proposal.status}），先 approve 再发布` };
  }
  try {
    let publishedRef: string;
    if (proposal.kind === "memory") {
      const result = await approveMemoryProposalAsync(home, proposal.ref, {
        content: typeof proposal.payload["content"] === "string" ? proposal.payload["content"] : undefined,
      });
      if (!result.ok || !result.entryId) {
        return { ok: false, proposal, reason: result.reason ?? "memory-publish-failed", message: result.message ?? "记忆进库失败" };
      }
      publishedRef = result.entryId;
    } else if (proposal.kind === "skill") {
      const store = new RunStore(join(resolveNyraHome(home), "runs"));
      const knownTools = TOOL_SCHEMAS.map((s) => (s["function"] as Record<string, unknown>)["name"] as string);
      await verifyDraftAsync(home, proposal.ref, store, { knownTools });
      const { installedPath } = await approveDraftAsync(home, proposal.ref, store, { config: await loadConfigAsync(home) });
      publishedRef = installedPath;
    } else {
      const text = String(proposal.payload["text"] ?? "");
      const decl = parseAgentDeclText(text, `${proposal.ref}.yaml`, await validateOptsAsync(home));
      publishedRef = await saveAgentDeclAsync(home, decl, text, `${proposal.ref}.yaml`, false);
    }
    proposal.status = "published";
    proposal.published_ref = publishedRef;
    book.proposals[idx] = proposal;
    await saveLearningBookAsync(home, book);
    await auditAndEventAsync(home, "learning_published", proposal);
    return { ok: true, proposal };
  } catch (err) {
    return { ok: false, proposal, reason: "publish-failed", message: err instanceof Error ? err.message : String(err) };
  }
}

/** shareLearning 的 async 等价：组织账本走 Async 读面。 */
export async function shareLearningAsync(
  home: string,
  owner: string,
  id: string,
  orgRef: string,
): Promise<{ ok: boolean; proposal: LearningProposal | null; message?: string }> {
  const book = await loadLearningBookAsync(home, owner);
  const idx = book.proposals.findIndex((p) => p.id === id);
  if (idx < 0) return { ok: false, proposal: null, message: `找不到学习提案 ${id}` };
  const proposal = book.proposals[idx]!;
  if (proposal.status !== "approved" && proposal.status !== "published") {
    return { ok: false, proposal, message: `学习提案 ${id} 还没批准（当前 ${proposal.status}），先 approve 再分享` };
  }
  const orgBook = await loadOrgBookAsync(home);
  const org = orgBook.orgs.find((o) => o.id === orgRef) ?? orgBook.orgs.find((o) => o.name === orgRef);
  if (!org) return { ok: false, proposal, message: `没有这个组织：${orgRef}` };
  if (!proposal.shared_to.includes(org.id)) proposal.shared_to.push(org.id);
  proposal.shared_at = new Date().toISOString();
  book.proposals[idx] = proposal;
  await saveLearningBookAsync(home, book);
  await auditAndEventAsync(home, "learning_shared", proposal, { org_id: org.id });
  return { ok: true, proposal };
}

/** removeLearning 的 async 等价。 */
export async function removeLearningAsync(
  home: string,
  owner: string,
  id: string,
): Promise<{ ok: boolean; proposal: LearningProposal | null; message?: string }> {
  const book = await loadLearningBookAsync(home, owner);
  const idx = book.proposals.findIndex((p) => p.id === id);
  if (idx < 0) return { ok: false, proposal: null, message: `找不到学习提案 ${id}` };
  const proposal = book.proposals[idx]!;
  if (proposal.status !== "pending" && proposal.status !== "rejected") {
    return { ok: false, proposal, message: `学习提案 ${id} 已是 ${proposal.status}，不能从队列里删（先 reject 再删，或留着备查）` };
  }
  book.proposals.splice(idx, 1);
  await saveLearningBookAsync(home, book);
  await appendLearningAuditAsync(home, { action: "learning_removed", learning_id: proposal.id, kind: proposal.kind, owner: proposal.owner });
  return { ok: true, proposal };
}
