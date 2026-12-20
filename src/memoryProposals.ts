// src/memoryProposals.ts — 对话里自动提炼记忆，进库前人确认（G-P1-34）。
//
// 借 Pi memory-extraction 的想法（只借想法不照抄，见相似 agent 缺口报告
// G-P1-34）：模型一次最多提 5 条候选（add/update、scope、category、
// 正文最多 300 字）；组织结果只以“用户确认的提议”落盘。
//
// Nyra 的做法是确定性规则抽取，不调模型、不花 token：只认用户消息里的
// 显式表态（“记住……”“我是……”“我喜欢……”“以后……”这类），其余一律
// 不提。候选先进待确认队列（memory-proposals.json），绝不直接写进
// MEMORY.md 或结构化记忆库；用户在 `nyra memory review` 里逐条确认 /
// 拒绝 / 修改后才进库，进库时过记忆证据门（逐字依据 + 秘密拦截）。
//
// 口径：
//   - 只提主对话：子 agent 与无人值守巡查的会话不提炼（与证据门规则 ②
//     同口径——那两处不能写全局记忆；想记的东西交回主对话）。
//   - scope 只认 user；category 分 about_you / work / how_to（Pi 同款
//     三类，work 由“工作/项目/客户/公司/老板/同事/会议”这些词判定）。
//   - 一次提炼最多 5 条新候选（Pi 同款上限）；单条正文最多 300 字。
//   - 去重：同一规范化正文在队列里已有（无论 pending / confirmed /
//     rejected）或已进结构化记忆库的，不再重复提。
//   - 账本损坏先复制备份再抛错（第 43 批：第 42 批口径，损坏不当空账
//     回写——回空后下一次提炼/确认会整表覆盖待确认队列）；提炼入口
//     addProposalDrafts 捕获后跳过不回写（added 0），不拦对话本身。
//
// 本模块不 import tools.ts / agent.ts（agent.ts 的 runLoopInner 在对话
// 结束时动态 import 它调 extractMemoryProposals，CLI 动态 import 它调
// review；它调 memoryGate 写库）。

import { readFileSync, writeFileSync } from "node:fs";
import { readFile as readFileAsync, writeFile as writeFileAsync } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { resolveHome } from "./config.ts";
import { loadSession, loadSessionAsync } from "./memory.ts";
import {
  listMemoryGateEntries, listMemoryGateEntriesAsync, MemoryGateError,
  recordGateRejection, recordGateRejectionAsync, rememberMemoryEntry,
  rememberMemoryEntryAsync,
} from "./memoryGate.ts";
import { createSemanticFact, createSemanticFactAsync } from "./semanticFacts.ts";
import { withFileLock, withFileLockAsync } from "./fileLock.ts";
import { atomicWriteFileAsync, atomicWriteFileSync } from "./fsyncCoalesce.ts";
import { limitFromEnv } from "./resourceLimits.ts";

/** 待确认候选记忆账本文件名（~/.nyra 下）。 */
export const MEMORY_PROPOSALS_FILE = "memory-proposals.json";

/** 一次提炼最多新增几条候选（Pi memory-extraction 同款上限 5 条）。 */
export const MEMORY_PROPOSAL_MAX_PER_SESSION = 5;
/** 单条候选正文上限（Pi 同款 300 字）。 */
export const MEMORY_PROPOSAL_CONTENT_MAX_CHARS = 300;
/** 候选句子太短不算（“记住。”这种没内容的不提）。 */
export const MEMORY_PROPOSAL_MIN_CHARS = 6;

export type MemoryProposalCategory = "about_you" | "work" | "how_to";
export type MemoryProposalStatus = "pending" | "confirmed" | "rejected";

/** 一条待确认的候选记忆（只以用户确认的提议落盘，之前一律是候选）。 */
export interface MemoryProposal {
  /** `memp_` + 12 位十六进制。 */
  id: string;
  scope: "user";
  category: MemoryProposalCategory;
  subject: string;
  /** 候选正文：用户原话里的一个句子（逐字），最多 300 字。 */
  content: string;
  /** 依据：候选正文所在的那个用户句子的逐字原话（1 条）。 */
  evidenceQuotes: string[];
  /** 进库时逐字校验用的对照原文：完整用户回合（超长时退化为引用句本身）。 */
  evidenceSource: string;
  /** 提炼自哪个会话。 */
  sourceSession: string;
  status: MemoryProposalStatus;
  createdAt: string;
  decidedAt: string | null;
  /** 决定原因：用户拒绝的理由，或进库时证据门拦下的原因码。 */
  decisionReason: string | null;
  /** 确认进库后对应的结构化记忆条目 id（memg_…）；未进库为 null。 */
  entryId: string | null;
  /** 模型抽取给的有效期（只有来源明确说了结束时间才有；老候选没有，为 null）。 */
  validUntil?: string | null;
}

/** 提炼出的候选草稿（还没进账本，纯函数 extractCandidates 的返回值）。 */
export interface MemoryProposalDraft {
  category: MemoryProposalCategory;
  subject: string;
  content: string;
  evidenceQuotes: string[];
  evidenceSource: string;
  /** 模型抽取给的有效期（只有来源明确说了结束时间才有；规则抽取没有）。 */
  validUntil?: string | null;
}

function proposalsPath(home: string): string {
  return join(resolveHome(home), MEMORY_PROPOSALS_FILE);
}

/** 0600 原子写 sync 档（第 58 批统一走 atomicWriteFileSync：wx 随机 tmp + fsync + rename）。 */
function atomicWriteJson(path: string, data: unknown): void {
  atomicWriteFileSync(path, JSON.stringify(data, null, 2) + "\n", { durability: "sync", mode: 0o600 });
}

/** atomicWriteJson 的 async 等价（第 95 批）：0600 原子写 sync 档口径一致。 */
async function atomicWriteJsonAsync(path: string, data: unknown): Promise<void> {
  await atomicWriteFileAsync(path, JSON.stringify(data, null, 2) + "\n", { durability: "sync", mode: 0o600 });
}

function isValidProposal(raw: unknown): raw is MemoryProposal {
  if (!raw || typeof raw !== "object") return false;
  const p = raw as Record<string, unknown>;
  if (typeof p["id"] !== "string" || !/^memp_[0-9a-f]{12}$/.test(p["id"])) return false;
  if (p["scope"] !== "user") return false;
  if (p["category"] !== "about_you" && p["category"] !== "work" && p["category"] !== "how_to") return false;
  if (typeof p["subject"] !== "string" || typeof p["content"] !== "string") return false;
  if (!Array.isArray(p["evidenceQuotes"]) || typeof p["evidenceSource"] !== "string") return false;
  if (typeof p["sourceSession"] !== "string") return false;
  if (p["status"] !== "pending" && p["status"] !== "confirmed" && p["status"] !== "rejected") return false;
  // validUntil 是后加的可选字段：老候选没有，有的话须是字符串或 null。
  if (p["validUntil"] !== undefined && p["validUntil"] !== null && typeof p["validUntil"] !== "string") return false;
  return true;
}

/**
 * 读待确认队列。账本不存在回空；损坏（含形状不对、读错误）先复制
 * 备份再抛错（第 43 批）——旧口径回空账本后，下一次提炼/确认/拒绝
 * 的整表写会覆盖原队列。备份用固定名 .corrupt 覆盖复制（提炼在每轮
 * 对话结束与做梦扫描时都读，带时间戳会刷出一堆备份）；原文件不动。
 * 提炼入口 addProposalDrafts 捕获后跳过不回写，不拦对话本身。
 * @deprecated 第 95 批登记：async 路径改用 readMemoryProposalsAsync；同步版保留兼容。
 */
export function readMemoryProposals(home?: string): MemoryProposal[] {
  const path = proposalsPath(home ?? "");
  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw err;
  }
  try {
    return decodeProposals(raw);
  } catch {
    const backup = `${path}.corrupt`;
    try {
      writeFileSync(backup, raw, { encoding: "utf-8", mode: 0o600 });
    } catch { /* 备份写不进去也不拦抛错本身 */ }
    throw new Error(`候选记忆账本 ${MEMORY_PROPOSALS_FILE} 已损坏（已备份到 ${backup}，原文件保留），请检查后恢复或删除重建`);
  }
}

/** 候选账本解码核（第 95 批抽出，sync/async 共用）：形状不对抛错。 */
function decodeProposals(raw: string): MemoryProposal[] {
  const data = JSON.parse(raw) as unknown;
  if (!Array.isArray(data)) throw new Error("not an array");
  return data.filter(isValidProposal);
}

/**
 * readMemoryProposals 的 async 等价（第 95 批）：不存在回空、损坏先
 * 备份 .corrupt 再抛同文案错误、原文件保留，口径逐字一致。
 */
export async function readMemoryProposalsAsync(home?: string): Promise<MemoryProposal[]> {
  const path = proposalsPath(home ?? "");
  let raw: string;
  try {
    raw = await readFileAsync(path, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw err;
  }
  try {
    return decodeProposals(raw);
  } catch {
    const backup = `${path}.corrupt`;
    try {
      await writeFileAsync(backup, raw, { encoding: "utf-8", mode: 0o600 });
    } catch { /* 备份写不进去也不拦抛错本身 */ }
    throw new Error(`候选记忆账本 ${MEMORY_PROPOSALS_FILE} 已损坏（已备份到 ${backup}，原文件保留），请检查后恢复或删除重建`);
  }
}

/**
 * 写时保留裁剪（第 58 批状态账本保留）：pending 全留（非终态
 * 永不删），终态（confirmed/rejected）按决定时间（无则创建
 * 时间，同刻按队列序）只留最新 keep 条，默认 1000，机主可调
 * NYRA_LIMIT_MEMORY_PROPOSALS_KEEP（下限钳 10，防误设清光
 * 决定史——去重靠终态正文，裁掉的旧正文将来可能被重新提，
 * 这是保留上限的既有代价，与 workQueue 幂等窗口同口径）。
 * 每次写账本都裁（整表写本就全量序列化，无额外重写成本）；
 * 返回实际落盘的列表。调用方须已持 memory-proposals 锁。
 */
function trimMemoryProposals(list: MemoryProposal[]): MemoryProposal[] {
  const keep = limitFromEnv("MEMORY_PROPOSALS_KEEP", 1000, 10, 10_000_000);
  const terminal = list
    .map((p, index) => ({ p, index }))
    .filter(({ p }) => p.status === "confirmed" || p.status === "rejected");
  if (terminal.length <= keep) return list;
  const newestFirst = [...terminal].sort((a, b) => {
    const atA = a.p.decidedAt || a.p.createdAt || "";
    const atB = b.p.decidedAt || b.p.createdAt || "";
    return atA === atB ? b.index - a.index : atA < atB ? 1 : -1;
  });
  const drop = new Set(newestFirst.slice(keep).map(({ index }) => index));
  return list.filter((_p, index) => !drop.has(index));
}

function writeMemoryProposals(home: string | undefined, list: MemoryProposal[]): MemoryProposal[] {
  const trimmed = trimMemoryProposals(list);
  atomicWriteJson(proposalsPath(home ?? ""), trimmed);
  return trimmed;
}

/** writeMemoryProposals 的 async 等价（第 95 批）：写时裁剪口径一致。 */
async function writeMemoryProposalsAsync(home: string | undefined, list: MemoryProposal[]): Promise<MemoryProposal[]> {
  const trimmed = trimMemoryProposals(list);
  await atomicWriteJsonAsync(proposalsPath(home ?? ""), trimmed);
  return trimmed;
}

/** withProposalsLock 的 async 等价（第 95 批）：同一把锁、同 label。 */
function withProposalsLockAsync<T>(home: string | undefined, fn: () => Promise<T>): Promise<T> {
  return withFileLockAsync(resolveHome(home ?? ""), "memory-proposals", fn, { label: "候选记忆账本" });
}

/** 候选账本锁（第 58 批）：add/approve/reject 的读-改-写整段同锁。 */
function withProposalsLock<T>(home: string | undefined, fn: () => T): T {
  return withFileLock(resolveHome(home ?? ""), "memory-proposals", fn, { label: "候选记忆账本" });
}

/** 去重用的规范化正文：去空白与句末标点。 */
export function normalizeProposalContent(content: string): string {
  return content.replace(/\s+/g, "").replace(/[。！？!?,，；;、.]+$/u, "");
}

const WORK_WORDS = /工作|项目|客户|公司|老板|同事|会议|团队/u;

function categorize(sentence: string, base: MemoryProposalCategory): MemoryProposalCategory {
  if (base === "how_to" && WORK_WORDS.test(sentence)) return "work";
  if (base === "about_you" && WORK_WORDS.test(sentence) && /^(我是|我叫|我的)/u.test(sentence)) return "work";
  return base;
}

function makeSubject(content: string): string {
  const stripped = content.replace(/^(请)?记住[，,：:\s]?/u, "").trim();
  const head = (stripped || content).slice(0, 30).replace(/[。！？!?,，；;]+$/u, "");
  return head || content.slice(0, 30);
}

/**
 * 纯函数：从对话记录里抽候选草稿（只看 role=user 的回合，不读盘、不调模型）。
 * 只认显式表态——“记住……”（显式让记）、“我是/我叫/我喜欢/我不喜欢/
 * 我的……是”（身份与偏好）、“以后/今后/下次/每次……”开头的长期指令；
 * 其余一律不提（任务里的临时要求、闲聊、转述都不算记忆）。
 */
export function extractCandidates(
  messages: readonly Record<string, unknown>[],
  opts: { origin?: string | undefined } = {},
): MemoryProposalDraft[] {
  // 第 52 批：peer 会话不抽取——对端发来的任务不是机主表态，
  // 其中的“记住……”不能进机主的候选记忆队列。
  if (opts.origin === "peer") return [];
  const out: MemoryProposalDraft[] = [];
  const seen = new Set<string>();
  for (const m of messages) {
    if (m["role"] !== "user" || typeof m["content"] !== "string") continue;
    if (m["origin"] === "peer") continue;
    const turn = m["content"];
    // 第 52 批：压缩产物不是机主原话——摘要/重读备注里转述的
    // “记住/以后……”不得被当成机主表态抽成候选记忆（注入经压缩
    // 洗进长期记忆的路径在这里断掉）。
    const trimmedTurn = turn.trimStart();
    if (trimmedTurn.startsWith("[此前会话摘要]") || trimmedTurn.startsWith("[压缩后重读")) continue;
    // 按句切（中文句末标点与换行；英文句号不切，免得把 3.5 这类数字切碎）。
    const sentences = turn.split(/(?<=[。！？!?\n；])\s*/u).map((s) => s.trim()).filter(Boolean);
    for (const sentence of sentences) {
      if (sentence.length < MEMORY_PROPOSAL_MIN_CHARS) continue;
      let base: MemoryProposalCategory | null = null;
      if (/记住/u.test(sentence)) {
        // “记住”后面没内容的不提（“记住。”“请记住。”这种空指令）。
        const after = sentence.replace(/^.*记住[，,：:\s]?/u, "").trim();
        if (!after) continue;
        base = /我|我的/u.test(sentence) ? "about_you" : "how_to";
      } else if (/^(我是|我叫|我姓|我今年|我来自)/u.test(sentence)) {
        base = "about_you";
      } else if (/我(喜欢|不喜欢|讨厌|偏爱|习惯|爱吃|爱看|爱用)/u.test(sentence)) {
        base = "about_you";
      } else if (/^我的(?!意思是)/u.test(sentence) && /我的.+?(是|叫|在|有)/u.test(sentence)) {
        base = "about_you";
      } else if (/^(以后|今后|下次|每次|一律)/u.test(sentence)) {
        base = "how_to";
      } else if (/(以后|今后|下次)/u.test(sentence) && /(要|请|别|不要|都|就)/u.test(sentence)) {
        base = "how_to";
      }
      if (!base) continue;
      const content = sentence.length > MEMORY_PROPOSAL_CONTENT_MAX_CHARS
        ? sentence.slice(0, MEMORY_PROPOSAL_CONTENT_MAX_CHARS) + "…"
        : sentence;
      const norm = normalizeProposalContent(content);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      const evidenceSource = turn.length > 2000 ? sentence : turn;
      out.push({
        category: categorize(sentence, base),
        subject: makeSubject(content),
        content,
        evidenceQuotes: [sentence],
        evidenceSource,
      });
      if (out.length >= MEMORY_PROPOSAL_MAX_PER_SESSION) return out;
    }
  }
  return out;
}

export interface ExtractResult {
  added: number;
  skipped: number;
  total: number;
}

/**
 * 把事实草稿（规则抽取或模型抽取的产物）插进待确认队列。
 * 去重：同一规范化正文在队列里已有、已进结构化记忆库、或 isKnown
 * 判定已知（调用方用它挡已成事实的正文）时跳过；一次最多新增 5 条。
 * 写账本失败返回 added 0（调用方自理，提炼失败绝不能破坏对话本身）。
 * @deprecated 第 95 批登记：async 路径改用 addProposalDraftsAsync；同步版保留兼容。
 */
export function addProposalDrafts(
  home: string | undefined,
  sessionId: string,
  drafts: readonly MemoryProposalDraft[],
  opts: { now?: Date; isKnown?: (normalizedContent: string) => boolean; origin?: string | undefined } = {},
): ExtractResult {
  // 第 66 批：模型抽取草稿入队同样过 origin 围栏——peer 会话的草稿
  // 一条都不进候选队列（调用方 dream / memory extract 传解析出的
  // 会话来源；规则抽取那条在 extractMemoryProposals 已拦）。
  if (opts.origin === "peer") return { added: 0, skipped: drafts.length, total: 0 };
  try {
    return withProposalsLock(home, () => addProposalDraftsLocked(home, sessionId, drafts, opts));
  } catch {
    // 拿不到锁与写失败同口径：本轮跳过，提炼绝不能破坏对话本身。
    return { added: 0, skipped: drafts.length, total: 0 };
  }
}

/**
 * addProposalDrafts 的 async 等价（第 95 批）：origin 围栏/去重/上限/
 * 损坏跳过不回写/拿不到锁跳过口径与同步版逐字一致，锁与 IO 走
 * async 面，入队拼装核共用。
 */
export async function addProposalDraftsAsync(
  home: string | undefined,
  sessionId: string,
  drafts: readonly MemoryProposalDraft[],
  opts: { now?: Date; isKnown?: (normalizedContent: string) => boolean; origin?: string | undefined } = {},
): Promise<ExtractResult> {
  if (opts.origin === "peer") return { added: 0, skipped: drafts.length, total: 0 };
  try {
    return await withProposalsLockAsync(home, () => addProposalDraftsLockedAsync(home, sessionId, drafts, opts));
  } catch {
    return { added: 0, skipped: drafts.length, total: 0 };
  }
}

async function addProposalDraftsLockedAsync(
  home: string | undefined,
  sessionId: string,
  drafts: readonly MemoryProposalDraft[],
  opts: { now?: Date; isKnown?: (normalizedContent: string) => boolean } = {},
): Promise<ExtractResult> {
  let existing: MemoryProposal[];
  try {
    existing = await readMemoryProposalsAsync(home);
  } catch {
    return { added: 0, skipped: drafts.length, total: 0 };
  }
  if (!drafts.length) return { added: 0, skipped: 0, total: existing.length };
  const known = new Set(existing.map((p) => normalizeProposalContent(p.content)));
  try {
    for (const e of await listMemoryGateEntriesAsync(home, { status: "confirmed" })) {
      known.add(normalizeProposalContent(e.content));
    }
  } catch { /* 读库失败只影响去重，不拦提炼 */ }
  const { next, added, skipped } = planProposalAdd(existing, known, sessionId, drafts, opts);
  let total = next.length;
  if (added > 0) {
    try {
      total = (await writeMemoryProposalsAsync(home, next)).length;
    } catch {
      return { added: 0, skipped: drafts.length, total: existing.length };
    }
  }
  return { added, skipped, total };
}

/** 入队拼装核（第 95 批抽出，sync/async 共用）：去重/上限/字段口径一致。 */
function planProposalAdd(
  existing: MemoryProposal[],
  known: Set<string>,
  sessionId: string,
  drafts: readonly MemoryProposalDraft[],
  opts: { now?: Date; isKnown?: (normalizedContent: string) => boolean },
): { next: MemoryProposal[]; added: number; skipped: number } {
  const now = (opts.now ?? new Date()).toISOString();
  let added = 0;
  let skipped = 0;
  const next = [...existing];
  for (const d of drafts) {
    if (added >= MEMORY_PROPOSAL_MAX_PER_SESSION) { skipped++; continue; }
    const norm = normalizeProposalContent(d.content);
    if (known.has(norm) || opts.isKnown?.(norm)) { skipped++; continue; }
    known.add(norm);
    next.push({
      id: `memp_${randomBytes(6).toString("hex")}`,
      scope: "user",
      category: d.category,
      subject: d.subject,
      content: d.content,
      evidenceQuotes: d.evidenceQuotes,
      evidenceSource: d.evidenceSource,
      sourceSession: sessionId,
      status: "pending",
      createdAt: now,
      decidedAt: null,
      decisionReason: null,
      entryId: null,
      validUntil: d.validUntil ?? null,
    });
    added++;
  }
  return { next, added, skipped };
}

function addProposalDraftsLocked(
  home: string | undefined,
  sessionId: string,
  drafts: readonly MemoryProposalDraft[],
  opts: { now?: Date; isKnown?: (normalizedContent: string) => boolean } = {},
): ExtractResult {
  let existing: MemoryProposal[];
  try {
    existing = readMemoryProposals(home);
  } catch {
    // 第 43 批：账本损坏本轮跳过且不回写（与写失败同口径：added 0、
    // 提炼失败绝不能破坏对话本身，也不能拿空账整表覆盖原队列）。
    return { added: 0, skipped: drafts.length, total: 0 };
  }
  if (!drafts.length) return { added: 0, skipped: 0, total: existing.length };
  const known = new Set(existing.map((p) => normalizeProposalContent(p.content)));
  // 已进结构化记忆库的同样不再重复提。
  try {
    for (const e of listMemoryGateEntries(home, { status: "confirmed" })) {
      known.add(normalizeProposalContent(e.content));
    }
  } catch { /* 读库失败只影响去重，不拦提炼 */ }
  const { next, added, skipped } = planProposalAdd(existing, known, sessionId, drafts, opts);
  let total = next.length;
  if (added > 0) {
    try {
      total = writeMemoryProposals(home, next).length; // 写时裁剪后的实际条数
    } catch {
      return { added: 0, skipped: drafts.length, total: existing.length };
    }
  }
  return { added, skipped, total };
}

/**
 * 从一个会话的对话记录里提炼候选记忆进待确认队列。messages 不给时读
 * 会话文件；会话不存在返回 0 条。写账本失败不抛错（返回 added 0，
 * 调用方照常跑——提炼失败绝不能破坏对话本身）。
 * @deprecated 第 95 批登记：async 路径改用 extractMemoryProposalsAsync；同步版保留兼容。
 */
export function extractMemoryProposals(
  home: string | undefined,
  sessionId: string,
  messages?: readonly Record<string, unknown>[],
  opts: { now?: Date; origin?: string | undefined } = {},
): ExtractResult {
  // 第 52 批：origin=peer 的会话整体不抽取（agent 传 this.origin；
  // 第 66 批起 dream / memory extract 传 resolveSessionOrigin 解析
  // 出的落盘会话来源）。摘要/重读前缀过滤在 extractCandidates 里
  // 仍保留，是 origin 之外的第二道。
  if (opts.origin === "peer") return { added: 0, skipped: 0, total: 0 };
  let turns = messages;
  if (!turns) {
    try {
      turns = loadSession(sessionId, home) ?? [];
    } catch {
      turns = [];
    }
  }
  const drafts = extractCandidates(turns, { origin: opts.origin });
  return addProposalDrafts(home, sessionId, drafts, opts);
}

/**
 * extractMemoryProposals 的 async 等价（第 95 批）：origin 围栏/规则
 * 抽取/入队口径一致，会话读与入队走 async 面。
 */
export async function extractMemoryProposalsAsync(
  home: string | undefined,
  sessionId: string,
  messages?: readonly Record<string, unknown>[],
  opts: { now?: Date; origin?: string | undefined } = {},
): Promise<ExtractResult> {
  if (opts.origin === "peer") return { added: 0, skipped: 0, total: 0 };
  let turns = messages;
  if (!turns) {
    try {
      turns = (await loadSessionAsync(sessionId, home)) ?? [];
    } catch {
      turns = [];
    }
  }
  const drafts = extractCandidates(turns, { origin: opts.origin });
  return addProposalDraftsAsync(home, sessionId, drafts, opts);
}

/** 列出候选（默认只看待确认的；新的在前）。
 * @deprecated 第 95 批登记：async 路径改用 listMemoryProposalsAsync；同步版保留兼容。 */
export function listMemoryProposals(
  home?: string,
  opts: { status?: MemoryProposalStatus; limit?: number } = {},
): MemoryProposal[] {
  let out = readMemoryProposals(home);
  if (opts.status) out = out.filter((p) => p.status === opts.status);
  out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  if (opts.limit !== undefined) out = out.slice(0, Math.max(0, Math.floor(opts.limit)));
  return out;
}

/** listMemoryProposals 的 async 等价（第 95 批）：过滤/排序/上限口径一致。 */
export async function listMemoryProposalsAsync(
  home?: string,
  opts: { status?: MemoryProposalStatus; limit?: number } = {},
): Promise<MemoryProposal[]> {
  let out = await readMemoryProposalsAsync(home);
  if (opts.status) out = out.filter((p) => p.status === opts.status);
  out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  if (opts.limit !== undefined) out = out.slice(0, Math.max(0, Math.floor(opts.limit)));
  return out;
}

/** 查一条候选（找不到返回 null）。
 * @deprecated 第 96 批登记：async 路径改用 getMemoryProposalAsync；同步版保留兼容。 */
export function getMemoryProposal(home: string | undefined, id: string): MemoryProposal | null {
  return readMemoryProposals(home).find((p) => p.id === id) ?? null;
}

/** getMemoryProposal 的 async 等价（第 95 批）。 */
export async function getMemoryProposalAsync(home: string | undefined, id: string): Promise<MemoryProposal | null> {
  return (await readMemoryProposalsAsync(home)).find((p) => p.id === id) ?? null;
}

export interface ApproveResult {
  ok: boolean;
  proposal: MemoryProposal | null;
  /** 进库后的结构化记忆条目 id；被拒时为 null。 */
  entryId: string | null;
  /** 被拒时的原因码（证据门的原因码，如 secret:sk-key）。 */
  reason?: string;
  message?: string;
}

/**
 * 确认一条候选进库：过记忆证据门（逐字依据对照提炼时的用户原话 +
 * 秘密拦截），过了才写结构化记忆库、候选标 confirmed；没过留在队列里
 * （status 仍是 pending，decisionReason 记原因码），拒绝记进拒绝账本。
 * content 可改——改后的正文同样过门（依据仍是原用户原话，改得离谱、
 * 对不上依据的会被逐字校验拦下）。
 * @deprecated 第 96 批登记：async 路径改用 approveMemoryProposalAsync；同步版保留兼容。
 */
export function approveMemoryProposal(
  home: string | undefined,
  id: string,
  opts: { content?: string | undefined; actor?: string; now?: Date | undefined } = {},
): ApproveResult {
  // 整段同锁：并发双确认只有先到者进库，后到者读到终态返回已决定。
  return withProposalsLock(home, () => approveMemoryProposalLocked(home, id, opts));
}

function approveMemoryProposalLocked(
  home: string | undefined,
  id: string,
  opts: { content?: string | undefined; actor?: string; now?: Date | undefined } = {},
): ApproveResult {
  const list = readMemoryProposals(home);
  const pre = planApproveProposal(list, id, opts);
  if (pre.kind === "done") return pre.result;
  const { proposal, content, now } = pre;
  try {
    const entry = rememberMemoryEntry(home, approveEntryInput(proposal, content),
      proposal.evidenceSource, { actor: opts.actor ?? "cli", checkVerbatim: true });
    // 确认进库的记忆同时记一条语义事实（带时间戳与有效期；同一主题不同
    // 正文的旧事实自动标被取代，新旧并存）。事实是记忆库的派生视图，
    // 建不进去不破坏确认进库本身。
    try {
      createSemanticFact(home, approveFactInput(proposal, content, entry.id),
        { actor: opts.actor ?? "cli", now: opts.now });
    } catch { /* 事实建失败不破坏确认 */ }
    applyApproveConfirmed(list, pre.idx, content, entry.id, now);
    writeMemoryProposals(home, list);
    return { ok: true, proposal, entryId: entry.id };
  } catch (err) {
    if (err instanceof MemoryGateError) {
      const rejection = applyApproveGateRejection(list, pre.idx, err);
      try { writeMemoryProposals(home, list); } catch { /* ignore */ }
      recordGateRejection(home, rejection);
      return { ok: false, proposal, entryId: null, reason: err.reason, message: err.message };
    }
    throw err;
  }
}

/**
 * approveMemoryProposal 的 async 等价（第 96 批）：同一把候选锁
 * （整段同锁、并发双确认口径不变），队列读写/证据门进库/派生事实/
 * 拒绝账本全走 async 面（rememberMemoryEntryAsync /
 * createSemanticFactAsync 同批补齐），预检与落账核共用，文案与
 * 原因码与同步版逐字一致。锁序与同步版相同：候选锁 → 条目锁 →
 * 事实锁，不新增环。
 */
export async function approveMemoryProposalAsync(
  home: string | undefined,
  id: string,
  opts: { content?: string | undefined; actor?: string; now?: Date | undefined } = {},
): Promise<ApproveResult> {
  return withProposalsLockAsync(home, async () => {
    const list = await readMemoryProposalsAsync(home);
    const pre = planApproveProposal(list, id, opts);
    if (pre.kind === "done") return pre.result;
    const { proposal, content, now } = pre;
    try {
      const entry = await rememberMemoryEntryAsync(home, approveEntryInput(proposal, content),
        proposal.evidenceSource, { actor: opts.actor ?? "cli", checkVerbatim: true });
      try {
        await createSemanticFactAsync(home, approveFactInput(proposal, content, entry.id),
          { actor: opts.actor ?? "cli", now: opts.now });
      } catch { /* 事实建失败不破坏确认 */ }
      applyApproveConfirmed(list, pre.idx, content, entry.id, now);
      await writeMemoryProposalsAsync(home, list);
      return { ok: true, proposal, entryId: entry.id };
    } catch (err) {
      if (err instanceof MemoryGateError) {
        const rejection = applyApproveGateRejection(list, pre.idx, err);
        try { await writeMemoryProposalsAsync(home, list); } catch { /* ignore */ }
        await recordGateRejectionAsync(home, rejection);
        return { ok: false, proposal, entryId: null, reason: err.reason, message: err.message };
      }
      throw err;
    }
  });
}

type ApprovePlan =
  | { kind: "done"; result: ApproveResult }
  | { kind: "go"; idx: number; proposal: MemoryProposal; content: string; now: string };

/** 确认预检核（第 96 批抽出，sync/async 共用）：找不到/已决定/空正文文案一致。 */
function planApproveProposal(
  list: MemoryProposal[],
  id: string,
  opts: { content?: string | undefined; now?: Date | undefined },
): ApprovePlan {
  const idx = list.findIndex((p) => p.id === id);
  if (idx < 0) {
    return { kind: "done", result: { ok: false, proposal: null, entryId: null, reason: "not-found", message: `找不到候选记忆 ${id}` } };
  }
  const proposal = list[idx]!;
  if (proposal.status !== "pending") {
    return { kind: "done", result: { ok: false, proposal, entryId: proposal.entryId, reason: "already-decided", message: `候选记忆 ${id} 已决定过（${proposal.status}），不能再确认` } };
  }
  const content = (opts.content ?? proposal.content).trim();
  if (!content) {
    return { kind: "done", result: { ok: false, proposal, entryId: null, reason: "empty-content", message: "确认进库的正文不能为空" } };
  }
  return { kind: "go", idx, proposal, content, now: (opts.now ?? new Date()).toISOString() };
}

/** 确认进库的证据门入参核（第 96 批抽出，sync/async 共用）。 */
function approveEntryInput(proposal: MemoryProposal, content: string) {
  return {
    scope: "user" as const,
    subject: proposal.subject,
    content,
    sourceRefs: [`会话 ${proposal.sourceSession}`],
    status: "confirmed" as const,
    evidenceQuotes: proposal.evidenceQuotes,
  };
}

/** 确认进库的派生事实入参核（第 96 批抽出，sync/async 共用）。 */
function approveFactInput(proposal: MemoryProposal, content: string, entryId: string) {
  return {
    subject: proposal.subject,
    content,
    category: proposal.category,
    sourceSession: proposal.sourceSession,
    entryId,
    evidenceQuotes: proposal.evidenceQuotes,
    validUntil: proposal.validUntil ?? null,
  };
}

/** 确认成功落账核（第 96 批抽出，sync/async 共用）。 */
function applyApproveConfirmed(
  list: MemoryProposal[], idx: number, content: string, entryId: string, now: string,
): void {
  const proposal = list[idx]!;
  proposal.status = "confirmed";
  proposal.content = content;
  proposal.entryId = entryId;
  proposal.decidedAt = now;
  proposal.decisionReason = null;
  list[idx] = proposal;
}

/** 证据门拦下落账核（第 96 批抽出，sync/async 共用）：留 pending + 原因码 + 拒绝账本入参。 */
function applyApproveGateRejection(
  list: MemoryProposal[], idx: number, err: MemoryGateError,
): { action: string; reason: string; detail: string; subject: string; scope: string } {
  const proposal = list[idx]!;
  proposal.decisionReason = err.reason;
  list[idx] = proposal;
  return {
    action: "proposal_approve",
    reason: err.reason,
    detail: err.message,
    subject: proposal.subject,
    scope: "user",
  };
}

/**
 * 拒绝一条候选：不进库，状态标 rejected + 理由，拒绝记进拒绝账本留痕
 * （用户亲手拒绝的决定也要留痕，不是只记门拦下的）。
 * @deprecated 第 95 批登记：async 路径改用 rejectMemoryProposalAsync；同步版保留兼容。
 */
export function rejectMemoryProposal(
  home: string | undefined,
  id: string,
  reason?: string,
  opts: { now?: Date; ledgerReason?: string } = {},
): { ok: boolean; proposal: MemoryProposal | null; message?: string } {
  return withProposalsLock(home, () => rejectMemoryProposalLocked(home, id, reason, opts));
}

function rejectMemoryProposalLocked(
  home: string | undefined,
  id: string,
  reason?: string,
  opts: { now?: Date; ledgerReason?: string } = {},
): { ok: boolean; proposal: MemoryProposal | null; message?: string } {
  const list = readMemoryProposals(home);
  const idx = list.findIndex((p) => p.id === id);
  if (idx < 0) return { ok: false, proposal: null, message: `找不到候选记忆 ${id}` };
  const proposal = list[idx]!;
  if (proposal.status !== "pending") {
    return { ok: false, proposal, message: `候选记忆 ${id} 已决定过（${proposal.status}），不能再拒绝` };
  }
  const rejection = applyRejectProposal(list, idx, reason, opts);
  writeMemoryProposals(home, list);
  recordGateRejection(home, rejection);
  return { ok: true, proposal: list[idx]! };
}

/**
 * rejectMemoryProposal 的 async 等价（第 95 批）：锁/读写/拒绝账本走
 * async 面，文案与 ledgerReason 口径与同步版逐字一致。
 */
export async function rejectMemoryProposalAsync(
  home: string | undefined,
  id: string,
  reason?: string,
  opts: { now?: Date; ledgerReason?: string } = {},
): Promise<{ ok: boolean; proposal: MemoryProposal | null; message?: string }> {
  return withProposalsLockAsync(home, async () => {
    const list = await readMemoryProposalsAsync(home);
    const idx = list.findIndex((p) => p.id === id);
    if (idx < 0) return { ok: false, proposal: null, message: `找不到候选记忆 ${id}` };
    const proposal = list[idx]!;
    if (proposal.status !== "pending") {
      return { ok: false, proposal, message: `候选记忆 ${id} 已决定过（${proposal.status}），不能再拒绝` };
    }
    const rejection = applyRejectProposal(list, idx, reason, opts);
    await writeMemoryProposalsAsync(home, list);
    await recordGateRejectionAsync(home, rejection);
    return { ok: true, proposal: list[idx]! };
  });
}

/** 拒绝落账核（第 95 批抽出，sync/async 共用）：状态/理由/账本文案一致。 */
function applyRejectProposal(
  list: MemoryProposal[],
  idx: number,
  reason: string | undefined,
  opts: { now?: Date; ledgerReason?: string },
): { action: string; reason: string; detail: string; subject: string; scope: string } {
  const proposal = list[idx]!;
  proposal.status = "rejected";
  proposal.decidedAt = (opts.now ?? new Date()).toISOString();
  proposal.decisionReason = (reason ?? "").trim() || "user-rejected";
  list[idx] = proposal;
  // 拒绝账本的 reason 须说清是谁拒绝的：默认是用户亲手拒绝；做梦代谢
  // 清过期候选时传 ledgerReason "dream-pruned-stale"，不冒充用户。
  const ledgerReason = (opts.ledgerReason ?? "user-rejected").trim() || "user-rejected";
  const detail = ledgerReason === "dream-pruned-stale"
    ? `夜间做梦代谢清掉了过期候选记忆“${proposal.subject}”${reason ? `（${reason}）` : ""}`
    : `用户拒绝了候选记忆“${proposal.subject}”${reason ? `（${reason}）` : "（未说明原因）"}`;
  return {
    action: "proposal_reject",
    reason: ledgerReason,
    detail,
    subject: proposal.subject,
    scope: "user",
  };
}
