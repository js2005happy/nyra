// src/semanticFacts.ts — 记忆语义层：事实抽取 + 矛盾处理（十年 AI 知识库调研前 10 清单第 2 项）。
//
// Mem0 的思路、自己实现，不引 Mem0 服务端：
//   - 抽取：小模型（默认 provider，默认就是 flash 级）在后台把会话提炼成原子事实，
//     进待审队列（memory-proposals.json，复用 G-P1-34 的队列与去重），由用户或
//     证据门确认后才入库；绝不静默写 MEMORY.md。
//   - 事实：确认进库的记忆同时记一条语义事实（semantic-facts.jsonl，append-only，
//     0600），带时间戳与有效期；矛盾事实新旧并存——新事实确认时，同一主题、
//     不同正文的旧事实标 superseded（被取代），两边都留着可查，不直接覆盖。
//   - 过期：事实带 validUntil（只有来源明确说了结束时间才有），到期自动失效
//     （Graphiti 的时态失效思路，轻量版：读时惰性过期 + 做梦代谢里定期扫）。
//   - 默认关：config.json 的 semantic_facts 一节，enabled false；抽取花了
//     多少进当月账本（月度限额已移除，不再先过月度上限）。
// 本模块不 import memoryProposals.ts / dream.ts（memoryProposals.ts 调它建事实；
// dream.ts 调它跑抽取与过期扫——反向 import 会成环）。队列插入由调用方
// （dream / memory extract）走 memoryProposals.ts 的 addProposalDrafts。

import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import {
  open as openAsync, readFile as readFileAsync, stat as statAsync,
} from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { loadConfigAsync, resolveHome, resolveProvider } from "./config.ts";
import { readCached } from "./readCache.ts";
import { trimMapFifo } from "./bounded.ts";
import { loadSessionAsync } from "./memory.ts";
import { tokenize, scoreBm25 } from "./bm25.ts";
import { estimateCost, resolvePricing } from "./cost.ts";
import { UsageLedger } from "./usageLedger.ts";
import { UsageTracker } from "./usage.ts";
import { Provider } from "./providers.ts";
import { FileLockError, withFileLock, withFileLockAsync } from "./fileLock.ts";
import {
  appendRevisionCas, appendRevisionCasAsync, readLatestRevisionRow,
  readLatestRevisionRowAsync, readRevisionHistoryRows,
} from "./revisionIndex.ts";
import { AgentGateBusyError, withGateSlot, type GateClass } from "./agentGate.ts";

/** 语义事实账本（append-only 0600，写失败不抛错、调用方自理）。 */
export const SEMANTIC_FACTS_FILE = "semantic-facts.jsonl";
/** 一次提炼最多新增几条事实候选（与规则抽取同款上限 5 条）。 */
export const SEMANTIC_FACT_MAX_PER_SESSION = 5;
/** 单条事实正文上限（与候选记忆同款 300 字）。 */
export const SEMANTIC_FACT_CONTENT_MAX_CHARS = 300;
/** 模型抽取的输入上限：用户回合拼起来最多这么多字（控成本）。 */
export const SEMANTIC_FACT_INPUT_MAX_CHARS = 6000;

export type SemanticFactCategory = "about_you" | "work" | "how_to";
export type SemanticFactStatus = "active" | "superseded" | "expired";

/** 一条语义事实：确认进库的记忆的原子化视图，带时间戳与有效期。 */
export interface SemanticFact {
  /** `fact_` + 12 位十六进制。 */
  id: string;
  subject: string;
  /** 原子事实正文（一句话，≤300 字）。 */
  content: string;
  category: SemanticFactCategory;
  /** 提炼自哪个会话。 */
  sourceSession: string;
  /** 关联的结构化记忆条目 id（memg_…）；没有时为 null。 */
  entryId: string | null;
  /** 依据：用户原话逐字摘抄（1–8 条）。 */
  evidenceQuotes: string[];
  status: SemanticFactStatus;
  revision: number;
  /** 生效时间（创建时间）；updatedAt 是最近一次状态变化的时间。 */
  createdAt: string;
  updatedAt: string;
  /** 有效期至（ISO 时间）；null = 不过期。被取代时记取代时间。 */
  validUntil: string | null;
  /** 本条取代的旧事实 id；没有时为 null。 */
  supersedes: string | null;
  /** 被哪条新事实取代；没有时为 null。 */
  supersededBy: string | null;
}

/** 事实的一版 = 事实本身 + 修订元数据（与记忆门 MemoryGateRevision 同款写法）。 */
export interface SemanticFactRevision extends SemanticFact {
  /** 写这版的是谁：dream（做梦代谢）/ cli（终端确认）/ agent（模型工具路径，暂不走这条）。 */
  actor: string;
}

/** 模型抽出的事实草稿（还没进待审队列，纯函数 parseFactDrafts 的返回值）。 */
export interface SemanticFactDraft {
  subject: string;
  content: string;
  category: SemanticFactCategory;
  evidenceQuotes: string[];
  /** 证据来源：包含第一条依据的整条用户消息（证据门确认时用来逐字校验）。 */
  evidenceSource: string;
  /** 只有来源明确说了结束时间才有；否则 null。 */
  validUntil: string | null;
}

export interface SemanticFactsConfig {
  enabled: boolean;
  /** 一次提炼最多新增几条候选（默认 5，上限 20）。 */
  maxPerSession: number;
}

export const DEFAULT_SEMANTIC_FACTS_CONFIG: SemanticFactsConfig = {
  enabled: false,
  maxPerSession: SEMANTIC_FACT_MAX_PER_SESSION,
};

/** 从整份 config 里读 semantic_facts 一节：形状不对就回默认值，不抛错。 */
export function semanticFactsConfig(config: Record<string, unknown>): SemanticFactsConfig {
  const raw = (config as Record<string, unknown>)["semantic_facts"];
  if (!raw || typeof raw !== "object") return { ...DEFAULT_SEMANTIC_FACTS_CONFIG };
  const d = raw as Record<string, unknown>;
  const max = typeof d["max_per_session"] === "number" && Number.isFinite(d["max_per_session"])
    ? Math.min(20, Math.max(1, Math.floor(d["max_per_session"])))
    : SEMANTIC_FACT_MAX_PER_SESSION;
  return { enabled: d["enabled"] === true, maxPerSession: max };
}

/** 去重用的规范化正文：去空白与句末标点（与 memoryProposals.ts 同款算法，各自一份，不成环）。 */
export function normalizeFactContent(content: string): string {
  return content.replace(/\s+/g, "").replace(/[。！？!?,，；;、.]+$/u, "");
}

function factsPath(home?: string): string {
  return join(resolveHome(home), SEMANTIC_FACTS_FILE);
}

function isValidRevision(raw: unknown): raw is SemanticFactRevision {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Record<string, unknown>;
  if (typeof r["id"] !== "string" || !/^fact_[0-9a-f]{12}$/.test(r["id"])) return false;
  if (typeof r["subject"] !== "string" || typeof r["content"] !== "string") return false;
  if (r["category"] !== "about_you" && r["category"] !== "work" && r["category"] !== "how_to") return false;
  if (typeof r["sourceSession"] !== "string") return false;
  if (!Array.isArray(r["evidenceQuotes"])) return false;
  if (r["status"] !== "active" && r["status"] !== "superseded" && r["status"] !== "expired") return false;
  if (typeof r["revision"] !== "number" || r["revision"] < 1) return false;
  return true;
}

const factTokenCache = new Map<string, { text: string; tokens: string[] }>();

/** 事实修订行解析核（第 95 批抽出，sync/async 共用）：坏行跳过。 */
function parseFactRevisions(text: string): SemanticFactRevision[] {
  const out: SemanticFactRevision[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const raw = JSON.parse(line) as unknown;
      if (isValidRevision(raw)) out.push(raw);
    } catch { /* 坏行跳过，不拖垮读取 */ }
  }
  return out;
}

/** readRevisions 的 async 等价（第 95 批）：不存在回空、坏行跳过口径一致。 */
async function readRevisionsAsync(home?: string): Promise<SemanticFactRevision[]> {
  try {
    return parseFactRevisions(await readFileAsync(factsPath(home), "utf-8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw err;
  }
}

function readRevisions(home?: string): SemanticFactRevision[] {
  const path = factsPath(home);
  if (!existsSync(path)) return [];
  // 第 38 批：解析结果按文件签名缓存；账本追加（size 变）后下一次
  // 即见新事实。返回拷贝，调用方改不坏缓存。第 62 批起 list 路径
  // 走下方最新版缓存，本函数只服务 getSemanticFact 的修订历史。
  const cached = readCached(path, () => parseFactRevisions(readFileSync(path, "utf-8")));
  return [...cached];
}

/**
 * 语义事实账本的跨进程写锁（第 59 批）：建事实（含取代旧事实）与过期扫
 * 整段读-改-写都在锁内，锁内重读最新版再算 revision+1。此前无锁且
 * appendRevision 撞同 id+revision 就原样返回假装成功——两写并发取代/
 * 过期同一条旧事实时后写被静默丢掉（旧事实状态没改、调用方还以为改了）。
 * 拿不到锁返回 null（与本模块「账本写失败返回 null、不抛错」口径一致，
 * 调用方据此知道没写成），绝不假装成功。
 */
function withFactsLock<T>(home: string | undefined, fn: () => T): T | null {
  try {
    return withFileLock(resolveHome(home), "semantic-facts", fn, { label: "语义事实账本" });
  } catch (err) {
    if (err instanceof FileLockError) return null;
    throw err;
  }
}

/** withFactsLock 的 async 等价（第 95 批）：拿不到锁回 null 口径一致。 */
async function withFactsLockAsync<T>(home: string | undefined, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await withFileLockAsync(resolveHome(home), "semantic-facts", fn, { label: "语义事实账本" });
  } catch (err) {
    if (err instanceof FileLockError) return null;
    throw err;
  }
}

/** appendRevision 的 async 等价（第 95 批）：CAS 走 async 面、裁决口径一致。 */
async function appendRevisionAsync(home: string | undefined, rev: SemanticFactRevision): Promise<SemanticFactRevision | null> {
  const path = join(resolveHome(home), SEMANTIC_FACTS_FILE);
  const verdict = await appendRevisionCasAsync(path, rev);
  return verdict !== null && verdict.kind !== "conflict" ? rev : null;
}

function appendRevision(home: string | undefined, rev: SemanticFactRevision): SemanticFactRevision | null {
  // 第 60 批：CAS 扫描走 revisionIndex 索引缓存（语义与旧全扫对齐）；
  // 撞号异内容/已有更高版返回 null 显式失败，绝不假装写成功。
  const path = join(resolveHome(home), SEMANTIC_FACTS_FILE);
  const verdict = appendRevisionCas(path, rev);
  return verdict !== null && verdict.kind !== "conflict" ? rev : null;
}

function toFact(rev: SemanticFactRevision): SemanticFact {
  return {
    id: rev.id,
    subject: rev.subject,
    content: rev.content,
    category: rev.category,
    sourceSession: rev.sourceSession,
    entryId: rev.entryId ?? null,
    evidenceQuotes: rev.evidenceQuotes,
    status: rev.status,
    revision: rev.revision,
    createdAt: rev.createdAt,
    updatedAt: rev.updatedAt,
    validUntil: rev.validUntil ?? null,
    supersedes: rev.supersedes ?? null,
    supersededBy: rev.supersededBy ?? null,
  };
}

/** 事实是否已过期：validUntil 到了就算过期（读时惰性判断，不依赖定期扫）。 */
export function isFactExpired(fact: SemanticFact, now = new Date()): boolean {
  if (!fact.validUntil) return false;
  const t = new Date(fact.validUntil).getTime();
  return !Number.isNaN(t) && t < now.getTime();
}

/**
 * 最新版缓存（第 62 批）：list 此前每次全量遍历全部修订行建 latest
 * Map（readCached 只省解析、不省遍历），且账本一追加签名失效、下一次
 * 全文件重解析——建事实去重/矛盾判定、过期扫、每回合检索都走它。
 * 本缓存进程内按文件签名（ino+size+mtimeMs，与 readCache 同口径）
 * 存「每 id 最新版」：
 * - 签名全等 → 直接用，不重遍历修订行；
 * - 同 ino 纯增长且尾窗哈希合 → 只解析增量行折入（追加后不全量
 *   重解析）；尾窗外深处改写后追加理论漏检，与 revisionIndex 同级
 *   残余，靠 append-only 契约兜底；
 * - 其余变化（截断/rename 替换/原地改写/半行尾巴后变化）→ 全量
 *   重建。半行尾巴（文件不以换行结尾）照旧折入当前版，但下一次
 *   任何变化都重建——追加会与尾行粘连成新行，旧折入无法撤销。
 * 最新版口径（第 63 批统一）：最大 revision、同号取文件序末条，
 * 与 getSemanticFact（稳定排序取末条）、revisionIndex 当前版定位
 * 逐字一致；此前 list 同号取先条，遗留撞号账本的 list/search
 * 读数自此改看末条（与 get 一直以来的读数对齐）。Map 插入序 = id 首次出现序，
 * 与旧 latest Map 同序（排序同键时次序不变）。坏行跳过、文件不
 * 存在回空、归档段不读、符号链接跟随——均与旧 readRevisions 同
 * 口径。内部事实对象永不外发，list 返回逐条拷贝（含 evidenceQuotes
 * 数组拷贝，旧 toFact 与 readCached 共享该数组、调用方 push 会污染
 * 缓存，本批一并隔离）。路径数与每账 id 数封顶，超限不缓存、
 * 每次现算，语义不变。
 */
interface LatestFactsEntry {
  ino: number;
  size: number;
  mtimeMs: number;
  /** size 之前最后 ≤64KiB 原始字节（增量增长校验窗）。 */
  tail: Buffer;
  partialTail: boolean;
  latest: Map<string, SemanticFact>;
  /** per-id 最新版规范化正文的 sha256（第 64 批）：create 去重/
   *  矛盾判定此前每次对全部最新版现算 normalizeFactContent，
   *  哈希随 fold 维护、判定只比哈希，哈希相等才回读原文复核
   *  （碰撞不改变语义）。与 latest 同生命周期、同封顶。 */
  normHashById: Map<string, string>;
  /** 按 updatedAt 降序排好的 latest 视图；undefined=未算，
   *  null=有非字符串 updatedAt（比较器非全序），走旧 filter→sort。 */
  sorted: SemanticFact[] | null | undefined;
}

const LATEST_CACHE_MAX_PATHS = 64;
const LATEST_CACHE_MAX_IDS = 200_000;
const LATEST_TAIL_WINDOW = 64 * 1024;
const latestFactsCache = new Map<string, LatestFactsEntry>();

let latestParsedLines = 0;
/** 测试钩子：最新版缓存路径累计解析行数（防优化悄悄退化回全扫）。 */
export function semanticLatestCacheStatsForTests(): { parsedLines: number; cachedPaths: number } {
  return { parsedLines: latestParsedLines, cachedPaths: latestFactsCache.size };
}
/** 测试隔离：清最新版缓存与计数。 */
export function resetSemanticLatestCacheForTests(): void {
  latestFactsCache.clear();
  latestParsedLines = 0;
}

/** 规范化正文哈希（第 64 批去重缓存键）：与 normalizeFactContent 同口径。 */
function normHashOf(content: string): string {
  return createHash("sha256").update(normalizeFactContent(content)).digest("hex");
}

/** 把一段账本字节逐行折入 latest（同号末条胜，与 get/索引同口径）；返回 latest 是否变了。 */
function foldFactLines(
  latest: Map<string, SemanticFact>, normHashById: Map<string, string>, buf: Buffer,
): boolean {
  let changed = false;
  let start = 0;
  while (start < buf.length) {
    const nl = buf.indexOf(0x0a, start);
    const end = nl === -1 ? buf.length : nl;
    const line = buf.subarray(start, end).toString("utf-8");
    if (line.trim()) {
      latestParsedLines += 1;
      try {
        const raw = JSON.parse(line) as unknown;
        if (isValidRevision(raw)) {
          const prev = latest.get(raw.id);
          if (!prev || raw.revision >= prev.revision) {
            const fact = toFact(raw);
            fact.evidenceQuotes = [...raw.evidenceQuotes];
            latest.set(raw.id, fact);
            normHashById.set(raw.id, normHashOf(raw.content));
            changed = true;
          }
        }
      } catch { /* 坏行跳过，与旧 readRevisions 同口径 */ }
    }
    if (nl === -1) break;
    start = nl + 1;
  }
  return changed;
}

function readFactRange(path: string, offset: number, length: number): Buffer {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(length);
    let done = 0;
    while (done < length) {
      const n = readSync(fd, buf, done, length - done, offset + done);
      if (n <= 0) break;
      done += n;
    }
    return buf.subarray(0, done);
  } finally {
    closeSync(fd);
  }
}

function tailHashOf(tail: Buffer): string {
  return createHash("sha256").update(tail).digest("hex");
}

/** 取与账本现状对齐的最新版条目；账本不存在回 null。IO 错误照旧抛出。 */
function latestFactsEntry(home?: string): LatestFactsEntry | null {
  const path = factsPath(home);
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(path);
  } catch {
    latestFactsCache.delete(path);
    return null; // 不存在/父目录不可达：与旧 existsSync 为假回空同口径
  }
  if (!st.isFile()) {
    // 目录/设备等非常规账本：不缓存，现读现算复现旧错误形态
    // （目录 readFileSync 抛错、设备读到什么算什么）。
    latestFactsCache.delete(path);
    const buf = readFileSync(path);
    const entry: LatestFactsEntry = {
      ino: st.ino, size: st.size, mtimeMs: st.mtimeMs,
      tail: buf.subarray(-LATEST_TAIL_WINDOW),
      partialTail: buf.length > 0 && buf[buf.length - 1] !== 0x0a,
      latest: new Map(), normHashById: new Map(), sorted: undefined,
    };
    foldFactLines(entry.latest, entry.normHashById, buf);
    return entry;
  }
  const cached = latestFactsCache.get(path);
  if (cached && cached.ino === st.ino && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
    latestFactsCache.delete(path);
    latestFactsCache.set(path, cached); // 命中刷新位置，淘汰按最近使用走
    return cached;
  }
  if (cached && !cached.partialTail && cached.ino === st.ino && st.size > cached.size) {
    // 纯增长：验尾窗未变后只解析增量行。
    try {
      const windowNow = readFactRange(path, cached.size - cached.tail.length, cached.tail.length);
      if (windowNow.length === cached.tail.length && tailHashOf(windowNow) === tailHashOf(cached.tail)) {
        const delta = readFactRange(path, cached.size, st.size - cached.size);
        if (delta.length === st.size - cached.size) {
          if (foldFactLines(cached.latest, cached.normHashById, delta)) cached.sorted = undefined;
          cached.tail = Buffer.concat([cached.tail, delta]).subarray(-LATEST_TAIL_WINDOW);
          cached.partialTail = delta.length > 0 && delta[delta.length - 1] !== 0x0a;
          cached.size = st.size;
          cached.mtimeMs = st.mtimeMs;
          latestFactsCache.delete(path);
          if (cached.latest.size <= LATEST_CACHE_MAX_IDS) {
            latestFactsCache.set(path, cached);
            trimMapFifo(latestFactsCache, LATEST_CACHE_MAX_PATHS);
          }
          return cached;
        }
      }
    } catch (err) {
      latestFactsCache.delete(path); // 读增量失败：弃缓存，错误照旧抛给调用方
      throw err;
    }
    latestFactsCache.delete(path); // 尾窗对不上/增量读不全：落到全量重建
  } else if (cached) {
    latestFactsCache.delete(path);
  }
  const buf = readFileSync(path);
  const entry: LatestFactsEntry = {
    ino: st.ino, size: st.size, mtimeMs: st.mtimeMs,
    tail: buf.subarray(-LATEST_TAIL_WINDOW),
    partialTail: buf.length > 0 && buf[buf.length - 1] !== 0x0a,
    latest: new Map(), normHashById: new Map(), sorted: undefined,
  };
  foldFactLines(entry.latest, entry.normHashById, buf);
  // 读期间文件又变了（长度对不上 stat）就不缓存，下一次重建对齐；
  // 本次结果与旧现读同为竞态下的一致快照近似。
  if (buf.length === st.size && entry.latest.size <= LATEST_CACHE_MAX_IDS) {
    latestFactsCache.set(path, entry);
    trimMapFifo(latestFactsCache, LATEST_CACHE_MAX_PATHS);
  }
  return entry;
}

async function readFactRangeAsync(path: string, offset: number, length: number): Promise<Buffer> {
  const fh = await openAsync(path, "r");
  try {
    const buf = Buffer.alloc(length);
    let done = 0;
    while (done < length) {
      const { bytesRead } = await fh.read(buf, done, length - done, offset + done);
      if (bytesRead <= 0) break;
      done += bytesRead;
    }
    return buf.subarray(0, done);
  } finally {
    await fh.close();
  }
}

/**
 * latestFactsEntry 的 async 等价（第 95 批）：签名命中/纯增长增量折入/
 * 全量重建/非常规账本现算/封顶不缓存，口径与同步版逐字一致且共用
 * 同一最新版缓存。await 后、折入前复核缓存未被同步路径推进，复核
 * 不过重走对齐，绝不把同一增量折两次。
 */
async function latestFactsEntryAsync(home?: string): Promise<LatestFactsEntry | null> {
  const path = factsPath(home);
  for (let round = 0; round < 4; round++) {
    let st: Awaited<ReturnType<typeof statAsync>>;
    try {
      st = await statAsync(path);
    } catch {
      latestFactsCache.delete(path);
      return null;
    }
    if (!st.isFile()) {
      latestFactsCache.delete(path);
      const buf = await readFileAsync(path);
      const entry: LatestFactsEntry = {
        ino: st.ino, size: st.size, mtimeMs: st.mtimeMs,
        tail: buf.subarray(-LATEST_TAIL_WINDOW),
        partialTail: buf.length > 0 && buf[buf.length - 1] !== 0x0a,
        latest: new Map(), normHashById: new Map(), sorted: undefined,
      };
      foldFactLines(entry.latest, entry.normHashById, buf);
      return entry;
    }
    const cached = latestFactsCache.get(path);
    if (cached && cached.ino === st.ino && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
      latestFactsCache.delete(path);
      latestFactsCache.set(path, cached);
      return cached;
    }
    if (cached && !cached.partialTail && cached.ino === st.ino && st.size > cached.size) {
      try {
        const windowNow = await readFactRangeAsync(path, cached.size - cached.tail.length, cached.tail.length);
        if (windowNow.length === cached.tail.length && tailHashOf(windowNow) === tailHashOf(cached.tail)) {
          const delta = await readFactRangeAsync(path, cached.size, st.size - cached.size);
          if (latestFactsCache.get(path) !== cached || cached.size !== st.size - delta.length) continue;
          if (delta.length === st.size - cached.size) {
            if (foldFactLines(cached.latest, cached.normHashById, delta)) cached.sorted = undefined;
            cached.tail = Buffer.concat([cached.tail, delta]).subarray(-LATEST_TAIL_WINDOW);
            cached.partialTail = delta.length > 0 && delta[delta.length - 1] !== 0x0a;
            cached.size = st.size;
            cached.mtimeMs = st.mtimeMs;
            latestFactsCache.delete(path);
            if (cached.latest.size <= LATEST_CACHE_MAX_IDS) {
              latestFactsCache.set(path, cached);
              trimMapFifo(latestFactsCache, LATEST_CACHE_MAX_PATHS);
            }
            return cached;
          }
        }
      } catch (err) {
        latestFactsCache.delete(path);
        throw err;
      }
      if (latestFactsCache.get(path) === cached) latestFactsCache.delete(path);
      continue;
    }
    if (cached && latestFactsCache.get(path) === cached) latestFactsCache.delete(path);
    const buf = await readFileAsync(path);
    const nowCached = latestFactsCache.get(path);
    if (nowCached && nowCached.ino === st.ino && nowCached.size === st.size && nowCached.mtimeMs === st.mtimeMs) {
      return nowCached;
    }
    const entry: LatestFactsEntry = {
      ino: st.ino, size: st.size, mtimeMs: st.mtimeMs,
      tail: buf.subarray(-LATEST_TAIL_WINDOW),
      partialTail: buf.length > 0 && buf[buf.length - 1] !== 0x0a,
      latest: new Map(), normHashById: new Map(), sorted: undefined,
    };
    foldFactLines(entry.latest, entry.normHashById, buf);
    if (buf.length === st.size && entry.latest.size <= LATEST_CACHE_MAX_IDS) {
      latestFactsCache.set(path, entry);
      trimMapFifo(latestFactsCache, LATEST_CACHE_MAX_PATHS);
    }
    return entry;
  }
  return null;
}

function copyFact(fact: SemanticFact): SemanticFact {
  return { ...fact, evidenceQuotes: [...fact.evidenceQuotes] };
}

/**
 * 列出事实（默认只看生效中的；最新 revision 为准）。
 * includeSuperseded / includeExpired 为 true 时才分别带上被取代的与已过期的。
 * @deprecated 第 95 批登记：async 路径改用 listSemanticFactsAsync；同步版保留兼容。
 */
export function listSemanticFacts(
  home?: string,
  opts: { status?: SemanticFactStatus | undefined; includeSuperseded?: boolean | undefined; includeExpired?: boolean | undefined; limit?: number; now?: Date } = {},
): SemanticFact[] {
  const entry = latestFactsEntry(home);
  if (!entry) return [];
  return listFromLatestEntry(entry, opts);
}

/**
 * listSemanticFacts 的 async 等价（第 95 批）：最新版缓存/惰性过期/
 * 排序与拷贝隔离口径与同步版逐字一致，读盘走 async 面。
 */
export async function listSemanticFactsAsync(
  home?: string,
  opts: { status?: SemanticFactStatus | undefined; includeSuperseded?: boolean | undefined; includeExpired?: boolean | undefined; limit?: number; now?: Date } = {},
): Promise<SemanticFact[]> {
  const entry = await latestFactsEntryAsync(home);
  if (!entry) return [];
  return listFromLatestEntry(entry, opts);
}

/**
 * 从同一最新版条目快照列事实（第 64 批抽出）：create 去重由同一
 * entry 派生 existing 并读它的 normHashById，快照耦合——两次分开
 * 取 entry 之间外部追加会让哈希与 existing 拷贝错位假阴性。
 */
function listFromLatestEntry(
  entry: LatestFactsEntry,
  opts: { status?: SemanticFactStatus | undefined; includeSuperseded?: boolean | undefined; includeExpired?: boolean | undefined; limit?: number; now?: Date } = {},
): SemanticFact[] {
  const now = opts.now ?? new Date();
  const keep = (f: SemanticFact): boolean => {
    if (opts.status) return f.status === opts.status;
    if (!opts.includeSuperseded && f.status === "superseded") return false;
    // 惰性过期只挡生效中的事实：被取代的事实的 validUntil 是取代时间，
    // 它本身不是“到期”，含被取代时照常列出（不删记录才能审计）。
    if (!opts.includeExpired
      && (f.status === "expired" || (f.status === "active" && isFactExpired(f, now)))) return false;
    return true;
  };
  const byUpdatedDesc = (a: SemanticFact, b: SemanticFact): number =>
    (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0);
  const limit = opts.limit === undefined ? undefined : Math.max(0, Math.floor(opts.limit));
  if (limit !== undefined && !(limit > 0)) return []; // 含 NaN：旧 slice(0, NaN) 同样回空
  if (entry.sorted === undefined) {
    // updatedAt 全是字符串时比较器是全序，sort→filter 与旧
    // filter→sort 逐字等价（稳定排序同键保插入序），排序结果
    // 可缓存复用；有非字符串 updatedAt 的畸形行时不走这条。
    entry.sorted = [...entry.latest.values()].every((f) => typeof f.updatedAt === "string")
      ? [...entry.latest.values()].sort(byUpdatedDesc)
      : null;
  }
  if (entry.sorted) {
    const out: SemanticFact[] = [];
    for (const fact of entry.sorted) {
      if (!keep(fact)) continue;
      out.push(copyFact(fact));
      if (limit !== undefined && out.length >= limit) break;
    }
    return out;
  }
  let out = [...entry.latest.values()].filter(keep).sort(byUpdatedDesc);
  if (limit !== undefined) out = out.slice(0, limit);
  return out.map(copyFact);
}

/**
 * 查一条事实 + 它的全部修订历史（按 revision 升序稳定排序，同号
 * 当前版取文件序末条，与 list 同口径；找不到返回 null）。
 * 第 64 批：历史行走 revisionIndex 定位回读（此前 readRevisions
 * 全文件重解析、只为筛一个 id）；索引不确定（符号链接/归档段/
 * 半行尾巴/历史表超封顶）回落旧全扫，坏形状行过滤口径不变。
 */
export function getSemanticFact(
  home: string | undefined,
  id: string,
): { fact: SemanticFact; history: SemanticFactRevision[] } | null {
  const rows = readRevisionHistoryRows(factsPath(home), id);
  if (rows.kind === "none") return null;
  const history = (rows.kind === "rows"
    ? rows.raws.filter(isValidRevision)
    : readRevisions(home).filter((r) => r.id === id)
  ).sort((a, b) => a.revision - b.revision);
  if (!history.length) return null;
  return { fact: toFact(history[history.length - 1]!), history };
}

/**
 * 锁内预读当前版（第 61 批）：取代/过期链此前每轮 getSemanticFact，
 * 而追加刚改过文件、readCached 签名失效，等于每条旧事实全文件
 * 重解析。改走 revisionIndex 当前版定位回读一行，取行口径与
 * getSemanticFact 逐字同义（最大 revision、同号文件序末条）；
 * 候选行校验不过（更高版是坏行）或索引不确定时回落
 * getSemanticFact 全扫，撞号重试与失败形态不变。调用方须已持锁。
 */
function currentFactRevisionLocked(
  home: string | undefined, id: string,
): SemanticFactRevision | null {
  const row = readLatestRevisionRow(factsPath(home), id);
  if (row.kind === "none") return null;
  if (row.kind === "row" && isValidRevision(row.raw) && row.raw.id === id) return row.raw;
  return getSemanticFact(home, id)?.history.at(-1) ?? null;
}

/** currentFactRevisionLocked 的 async 等价（第 95 批）：预读走 async
 * 面、校验不过回落 async 全扫，取行口径一致。调用方须已持锁。 */
async function currentFactRevisionLockedAsync(
  home: string | undefined, id: string,
): Promise<SemanticFactRevision | null> {
  const row = await readLatestRevisionRowAsync(factsPath(home), id);
  if (row.kind === "none") return null;
  if (row.kind === "row" && isValidRevision(row.raw) && row.raw.id === id) return row.raw;
  const history = (await readRevisionsAsync(home)).filter((r) => r.id === id)
    .sort((a, b) => a.revision - b.revision);
  return history.at(-1) ?? null;
}

export interface CreateSemanticFactInput {
  subject: string;
  content: string;
  category: SemanticFactCategory;
  sourceSession: string;
  entryId: string | null;
  evidenceQuotes: string[];
  validUntil?: string | null;
}

/**
 * 确认进库的记忆同时记一条语义事实（首版 revision=1）。
 * 矛盾处理：同一主题、不同正文的生效中旧事实会被取代——旧事实追加一版
 * （status superseded、supersededBy 指新事实、validUntil 记取代时间），
 * 新旧两边都留着可查，不直接覆盖。同一正文已有一条生效事实时直接返回
 * 它（幂等，不重复建）。账本写失败返回 null（事实是记忆库的派生视图，
 * 写不进去不破坏确认进库本身，调用方不得因此抛错）。
 * @deprecated 第 96 批登记：async 路径改用 createSemanticFactAsync；同步版保留兼容。
 */
export function createSemanticFact(
  home: string | undefined,
  input: CreateSemanticFactInput,
  opts: { actor?: string; now?: Date | undefined } = {},
): SemanticFact | null {
  return withFactsLock(home, () => createSemanticFactLocked(home, input, opts)) ?? null;
}

function createSemanticFactLocked(
  home: string | undefined,
  input: CreateSemanticFactInput,
  opts: { actor?: string; now?: Date | undefined } = {},
): SemanticFact | null {
  const entry = latestFactsEntry(home);
  const plan = planCreateSemanticFact(input, opts, entry);
  if (plan.kind !== "create") return plan.kind === "dup" ? plan.fact : null;
  const saved = appendRevision(home, plan.rev);
  if (!saved) return null;
  for (const old of plan.contradicted) {
    // 取代追加撞号（不走锁的旧写者抢先写了同一 revision）时重读最新版
    // 顺延重试，不静默放弃——放弃会留下两条同主题生效事实互相矛盾。
    for (let attempt = 0; attempt < 3; attempt++) {
      const oldRev = currentFactRevisionLocked(home, old.id);
      if (!oldRev || oldRev.status !== "active") break;
      const savedOld = appendRevision(home, supersededRevision(oldRev, plan, opts));
      if (savedOld) break;
    }
  }
  return toFact(plan.rev);
}

/**
 * createSemanticFact 的 async 等价（第 96 批）：同一把事实锁、校验/
 * 去重/矛盾判定/拼版核共用，最新版预读与 CAS 追加走 async 面，
 * 幂等与写失败回 null 口径与同步版逐字一致。补齐
 * approveMemoryProposalAsync 的派生事实段。
 */
export async function createSemanticFactAsync(
  home: string | undefined,
  input: CreateSemanticFactInput,
  opts: { actor?: string; now?: Date | undefined } = {},
): Promise<SemanticFact | null> {
  return (await withFactsLockAsync(home, async () => {
    const entry = await latestFactsEntryAsync(home);
    const plan = planCreateSemanticFact(input, opts, entry);
    if (plan.kind !== "create") return plan.kind === "dup" ? plan.fact : null;
    const saved = await appendRevisionAsync(home, plan.rev);
    if (!saved) return null;
    for (const old of plan.contradicted) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const oldRev = await currentFactRevisionLockedAsync(home, old.id);
        if (!oldRev || oldRev.status !== "active") break;
        const savedOld = await appendRevisionAsync(home, supersededRevision(oldRev, plan, opts));
        if (savedOld) break;
      }
    }
    return toFact(plan.rev);
  })) ?? null;
}

type CreateSemanticFactPlan =
  | { kind: "invalid" }
  | { kind: "dup"; fact: SemanticFact }
  | { kind: "create"; rev: SemanticFactRevision; contradicted: SemanticFact[]; now: string };

/** 被取代旧事实的下一版拼版核（第 96 批抽出，sync/async 共用）。 */
function supersededRevision(
  oldRev: SemanticFactRevision,
  plan: Extract<CreateSemanticFactPlan, { kind: "create" }>,
  opts: { actor?: string },
): SemanticFactRevision {
  return {
    ...oldRev,
    status: "superseded",
    revision: oldRev.revision + 1,
    updatedAt: plan.now,
    validUntil: plan.now,
    supersededBy: plan.rev.id,
    actor: opts.actor ?? "cli",
  };
}

/**
 * 建事实校验 + 去重/矛盾判定 + 拼首版核（第 96 批抽出，sync/async
 * 共用）：existing 与 normHashById 须来自同一最新版 entry 快照
 * （第 64 批快照耦合），调用方在锁内取 entry 后传入。
 */
function planCreateSemanticFact(
  input: CreateSemanticFactInput,
  opts: { actor?: string; now?: Date | undefined },
  entry: LatestFactsEntry | null,
): CreateSemanticFactPlan {
  const subject = typeof input.subject === "string" ? input.subject.trim() : "";
  const content = typeof input.content === "string" ? input.content.trim() : "";
  if (!subject || subject.length > 120) return { kind: "invalid" };
  if (!content || content.length > SEMANTIC_FACT_CONTENT_MAX_CHARS) return { kind: "invalid" };
  if (input.category !== "about_you" && input.category !== "work" && input.category !== "how_to") return { kind: "invalid" };
  const quotes = Array.isArray(input.evidenceQuotes) ? input.evidenceQuotes.filter((q) => typeof q === "string" && q.trim()) : [];
  if (!quotes.length || quotes.length > 8) return { kind: "invalid" };
  const now = (opts.now ?? new Date()).toISOString();
  const norm = normalizeFactContent(content);
  const normHash = normHashOf(content);
  // 同一正文已有效：幂等返回，不重复建。第 64 批：判定先比最新版
  // 缓存里的规范化哈希（此前每次 create 对全部最新版现算规范化），
  // 哈希相等才回读原文复核、碰撞不改变语义；缓存缺该 id（账本
  // 不存在/非常规路径现算条目已含哈希，此为兜底）回落现算。
  const existing = entry ? listFromLatestEntry(entry, { includeExpired: true }) : [];
  const normHashById = entry?.normHashById;
  const sameNorm = (f: SemanticFact): boolean => {
    const h = normHashById?.get(f.id);
    if (h !== undefined && h !== normHash) return false;
    return normalizeFactContent(f.content) === norm;
  };
  const dup = existing.find((f) => f.status === "active" && sameNorm(f));
  if (dup) return { kind: "dup", fact: dup };
  const id = `fact_${randomBytes(6).toString("hex")}`;
  // 同一主题、不同正文的生效中旧事实：全部标被取代（新旧并存，只改状态）。
  const contradicted = existing.filter(
    (f) => f.status === "active" && f.subject.trim() === subject && !sameNorm(f),
  );
  const rev: SemanticFactRevision = {
    id,
    subject,
    content,
    category: input.category,
    sourceSession: input.sourceSession,
    entryId: input.entryId ?? null,
    evidenceQuotes: quotes.map((q) => q.trim()),
    status: "active",
    revision: 1,
    createdAt: now,
    updatedAt: now,
    validUntil: input.validUntil ?? null,
    supersedes: contradicted.length ? contradicted.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))[0]!.id : null,
    supersededBy: null,
    actor: opts.actor ?? "cli",
  };
  return { kind: "create", rev, contradicted, now };
}

/**
 * 到期扫：validUntil 已过的生效中事实标 expired（只标过期，不删除；
 * 修订历史保留，可审计）。返回被标过期的事实 id。
 * @deprecated 第 95 批登记：async 路径改用 expireStaleFactsAsync；同步版保留兼容。
 */
export function expireStaleFacts(home: string | undefined, now = new Date()): { expired: string[] } {
  return withFactsLock(home, () => expireStaleFactsLocked(home, now)) ?? { expired: [] };
}

function expireStaleFactsLocked(home: string | undefined, now: Date): { expired: string[] } {
  const expired: string[] = [];
  const at = now.toISOString();
  for (const fact of listSemanticFacts(home, { includeExpired: true })) {
    if (fact.status !== "active" || !isFactExpired(fact, now)) continue;
    // 撞号重试同 createSemanticFact：重读最新版顺延 revision 再追加；
    // 最新版已不是生效中（被并发取代/过期）就不再标，也不谎报已过期。
    for (let attempt = 0; attempt < 3; attempt++) {
      const last = currentFactRevisionLocked(home, fact.id);
      if (!last || last.status !== "active") break;
      const saved = appendRevision(home, {
        ...last,
        status: "expired",
        revision: last.revision + 1,
        updatedAt: at,
        actor: "dream",
      });
      if (saved) {
        expired.push(fact.id);
        break;
      }
    }
  }
  return { expired };
}

/**
 * expireStaleFacts 的 async 等价（第 95 批）：锁/列事实/锁内预读/CAS
 * 追加走 async 面，撞号重试与不谎报口径与同步版逐字一致。
 */
export async function expireStaleFactsAsync(home: string | undefined, now = new Date()): Promise<{ expired: string[] }> {
  return (await withFactsLockAsync(home, async () => {
    const expired: string[] = [];
    const at = now.toISOString();
    for (const fact of await listSemanticFactsAsync(home, { includeExpired: true })) {
      if (fact.status !== "active" || !isFactExpired(fact, now)) continue;
      for (let attempt = 0; attempt < 3; attempt++) {
        const last = await currentFactRevisionLockedAsync(home, fact.id);
        if (!last || last.status !== "active") break;
        const saved = await appendRevisionAsync(home, {
          ...last,
          status: "expired",
          revision: last.revision + 1,
          updatedAt: at,
          actor: "dream",
        });
        if (saved) {
          expired.push(fact.id);
          break;
        }
      }
    }
    return { expired };
  })) ?? { expired: [] };
}

/** 矛盾分组：同一主题下正文不同的生效中事实（纯函数）。 */
export function findFactContradictions(
  facts: readonly SemanticFact[],
): { subject: string; factIds: string[] }[] {
  const bySubject = new Map<string, Map<string, string[]>>();
  for (const f of facts) {
    if (f.status !== "active") continue;
    const key = f.subject.trim();
    const group = bySubject.get(key) ?? new Map<string, string[]>();
    const norm = normalizeFactContent(f.content);
    const ids = group.get(norm) ?? [];
    ids.push(f.id);
    group.set(norm, ids);
    bySubject.set(key, group);
  }
  const out: { subject: string; factIds: string[] }[] = [];
  for (const [subject, byContent] of bySubject) {
    if (byContent.size < 2) continue;
    out.push({ subject, factIds: [...byContent.values()].flat() });
  }
  return out;
}

export interface SemanticFactSearchHit {
  score: number;
  fact: SemanticFact;
}

/** BM25 检索语义事实（复用 knowledge.ts 的 tokenize + scoreBm25，与记忆检索同一套公式）。 */
export function searchSemanticFacts(
  home: string | undefined,
  query: string,
  opts: { limit?: number; includeSuperseded?: boolean; includeExpired?: boolean } = {},
): SemanticFactSearchHit[] {
  const facts = listSemanticFacts(home, {
    includeSuperseded: opts.includeSuperseded,
    includeExpired: opts.includeExpired,
  });
  const limit = Math.max(1, Math.floor(opts.limit ?? 5));
  const queryTokens = tokenize(query || "");
  if (!facts.length || !queryTokens.length) return [];
  // 第 38 批：与记忆检索同款——按事实 id+revision 缓存分词，不每轮全量分词。
  const docTokens = facts.map((f) => {
    const key = `${f.id}:${f.revision}`;
    const text = `${f.subject} ${f.content}`;
    const hit = factTokenCache.get(key);
    if (hit && hit.text === text) return hit.tokens;
    const tokens = tokenize(text);
    if (factTokenCache.size > 10000) factTokenCache.clear();
    factTokenCache.set(key, { text, tokens });
    return tokens;
  });
  return scoreBm25(queryTokens, docTokens, limit).map(([score, i]) => ({ score, fact: facts[i]! }));
}

/** 每条检索结果附来源（事实 id、关联记忆条目、来源会话、生效与有效期），与记忆检索同口径。 */
export function formatSemanticFactResults(results: readonly SemanticFactSearchHit[]): string {
  const lines = results.map(({ score, fact }) => {
    const text = fact.content.length > 200 ? fact.content.slice(0, 200) + "…" : fact.content;
    const until = fact.validUntil ? `有效期至 ${fact.validUntil.slice(0, 10)}` : "无有效期";
    const entry = fact.entryId ? `记忆 ${fact.entryId}` : "未关联记忆条目";
    return `- [${fact.id}] ${text}\n  来源：${entry}；会话 ${fact.sourceSession}；${fact.createdAt.slice(0, 10)} 起生效，${until}；相关度 ${score.toFixed(2)}`;
  });
  return lines.join("\n");
}

const SEMANTIC_FACTS_SECTION_MAX_CHARS = 1000;

/**
 * 主循环提示词里的语义事实段——按需检索生效中的事实（附来源与有效期），
 * 没有事实时返回 ""（零影响）。与 buildMemorySection 的 MEMORY.md 检索
 * 互补：这里是去重后的原子事实，不是全文。
 */
export function buildSemanticFactsSection(home: string | undefined, task: string): string {
  let hits: SemanticFactSearchHit[] = [];
  try {
    hits = searchSemanticFacts(home, task, { limit: 5 });
  } catch {
    hits = [];
  }
  if (!hits.length) return "";
  const body = formatSemanticFactResults(hits);
  const text = "## 语义事实（已确认的原子事实，带时间戳与有效期；过期或被取代的不在此列，需复核是否仍然成立）\n" + body;
  return text.length > SEMANTIC_FACTS_SECTION_MAX_CHARS ? text.slice(0, SEMANTIC_FACTS_SECTION_MAX_CHARS) + "\n…（已截断）" : text;
}

/** 模型抽出的事实草稿校验：subject/content/category/依据/有效期，逐条过。 */
export function parseFactDrafts(text: string, userTurns: readonly string[]): SemanticFactDraft[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const m = /\{[\s\S]*\}/.exec(text);
    if (!m) return [];
    try {
      parsed = JSON.parse(m[0]);
    } catch {
      return [];
    }
  }
  const items: unknown[] = Array.isArray(parsed)
    ? parsed
    : (parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>)["facts"])
      ? ((parsed as Record<string, unknown>)["facts"] as unknown[])
      : []);
  const out: SemanticFactDraft[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const subject = typeof r["subject"] === "string" ? r["subject"].trim() : "";
    const content = typeof r["content"] === "string" ? r["content"].trim() : "";
    const category = r["category"];
    if (!subject || subject.length > 120) continue;
    if (!content || content.length > SEMANTIC_FACT_CONTENT_MAX_CHARS) continue;
    if (category !== "about_you" && category !== "work" && category !== "how_to") continue;
    const quotesRaw = r["evidenceQuote"] !== undefined ? [r["evidenceQuote"]] : r["evidenceQuotes"];
    const quotes = (Array.isArray(quotesRaw) ? quotesRaw : [])
      .filter((q): q is string => typeof q === "string" && q.trim().length >= 2 && q.trim().length <= 500)
      .map((q) => q.trim());
    if (!quotes.length || quotes.length > 8) continue;
    // 依据须是某条用户消息里的逐字原话——模型编造的引用进不了队列。
    const verbatim = quotes.every((q) => userTurns.some((t) => t.includes(q)));
    if (!verbatim) continue;
    let validUntil: string | null = null;
    if (typeof r["validUntil"] === "string" && r["validUntil"].trim()) {
      const t = new Date(r["validUntil"].trim()).getTime();
      if (!Number.isNaN(t)) validUntil = r["validUntil"].trim();
    }
    const norm = normalizeFactContent(content);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    const firstQuote = quotes[0]!;
    const evidenceSource = userTurns.find((t) => t.includes(firstQuote)) ?? firstQuote;
    out.push({ subject, content, category, evidenceQuotes: quotes, evidenceSource, validUntil });
    if (out.length >= SEMANTIC_FACT_MAX_PER_SESSION) break;
  }
  return out;
}

/** 事实抽取的提示词：只提用户消息里明确说出来的长期信息，不推测、不补全。 */
export function buildFactExtractionPrompt(userTurns: readonly string[]): string {
  return [
    "你是记忆提炼器。只根据下面【用户消息】提炼原子事实：每条事实是关于用户的一条独立、可验证的长期信息（身份、偏好、决定、计划、习惯、关系、拥有的东西、正在用的工具或套餐等）。",
    "规则：",
    "- 只提用户消息里明确说出来的事，不推测、不补全、不把问题当事实。",
    "- 每条事实一句话，不超过 100 字；subject 是主题，不超过 30 字；evidenceQuote 必须是某条用户消息里的逐字原话。",
    "- validUntil 只有当用户消息明确说了结束时间才给（YYYY-MM-DD），否则 null。",
    "- 最多 5 条；没有可提炼的事实时回 []。",
    "只回 JSON，不要其他文字。格式：{\"facts\":[{\"subject\":\"…\",\"content\":\"…\",\"category\":\"about_you|work|how_to\",\"evidenceQuote\":\"…\",\"validUntil\":null}]}",
    "",
    "【用户消息】",
    ...userTurns,
  ].join("\n");
}

/** 模型抽取注入点：测试传假 runner，真跑走默认的 Provider.chat。 */
export type SemanticModelRunner = (prompt: string) => Promise<{
  text: string;
  usage?: { prompt_tokens?: number | undefined; completion_tokens?: number | undefined; total_tokens?: number | undefined } | null;
}>;

/** 默认的模型抽取：一次 Provider.chat（60 秒超时，不带工具），失败抛错由调用方兜底。 */
function defaultFactModelRunner(provider: Provider): SemanticModelRunner {
  return async (prompt: string) => {
    const result = await provider.chat([{ role: "user", content: prompt }], null, 60);
    const choices = (result as Record<string, unknown>)["choices"] as Array<Record<string, unknown>> | undefined;
    const message = choices?.[0]?.["message"] as Record<string, unknown> | undefined;
    const text = typeof message?.["content"] === "string" ? (message["content"] as string) : "";
    const usage = (result as Record<string, unknown>)["usage"] as Record<string, unknown> | undefined;
    return {
      text,
      usage: usage ? {
        prompt_tokens: typeof usage["prompt_tokens"] === "number" ? usage["prompt_tokens"] : undefined,
        completion_tokens: typeof usage["completion_tokens"] === "number" ? usage["completion_tokens"] : undefined,
        total_tokens: typeof usage["total_tokens"] === "number" ? usage["total_tokens"] : undefined,
      } : null,
    };
  };
}

export interface ModelExtractionResult {
  /** 提炼出的事实草稿（还没进待审队列，调用方走 addProposalDrafts 入队）。 */
  drafts: SemanticFactDraft[];
  /** 本次抽取花掉的钱（没上报 usage 或没调模型时为 null）。 */
  spentUsd: number | null;
  /** 没跑的原因：no-credentials / model-failed / no-user-turns / peer-origin / gate-busy。 */
  skippedReason?: string;
}

/** 抽取花了多少如实记进当月账本（与 dream.ts 的模型润色记账同款写法；第 95 批切 async 记账）。 */
async function recordFactSpendAsync(
  home: string,
  config: Record<string, unknown>,
  provider: Provider,
  usage: { prompt_tokens?: number | undefined; completion_tokens?: number | undefined; total_tokens?: number | undefined } | null | undefined,
  now: Date,
): Promise<number | null> {
  try {
    const tracker = new UsageTracker();
    tracker.record({ usage: usage ?? null });
    const snap = tracker.snapshot();
    const pricing = resolvePricing(config["pricing"], provider.model ?? null);
    const est = estimateCost(snap, pricing, null);
    if (est.status === "priced" && est.spentUsd !== null) {
      await new UsageLedger(home).recordDeltaAsync(snap, null, est.spentUsd, null, provider.model ?? null, now);
      return est.spentUsd;
    }
  } catch { /* 记账失败不破坏抽取 */ }
  return null;
}

/**
 * 用小模型跑一次事实抽取（不进待审队列、不写记忆，只返回草稿与花费）。
 * - 没凭证 / 模型调用失败时返回空草稿 + skippedReason，不抛错。
 * - 开关（semantic_facts.enabled）由调用方判断（做梦代谢里判断；终端手动
 *   提炼是用户亲手点的，不拦），本函数只负责跑一次抽取。
 */
export async function runModelExtraction(
  home: string,
  sessionId: string,
  opts: { now?: Date; messages?: readonly Record<string, unknown>[]; modelRunner?: SemanticModelRunner | undefined; origin?: string | undefined; /** 第 68 批：闸格类别——夜间抽取默认 background，终端手动提炼传 owner。 */ gateClass?: GateClass | undefined } = {},
): Promise<ModelExtractionResult> {
  // 第 66 批：origin 围栏与规则抽取同口径（第 52 批）——peer 会话
  // 整体不抽取，连模型都不调；调用方传解析出的会话来源。
  if (opts.origin === "peer") return { drafts: [], spentUsd: null, skippedReason: "peer-origin" };
  const now = opts.now ?? new Date();
  const config = await loadConfigAsync(home);
  let turns = opts.messages;
  if (!turns) {
    try {
      turns = (await loadSessionAsync(sessionId, home)) ?? [];
    } catch {
      turns = [];
    }
  }
  const userTurns: string[] = [];
  for (const m of turns) {
    if (m["role"] !== "user" || typeof m["content"] !== "string" || !m["content"].trim()) continue;
    // 第 66 批：逐回合过滤与 extractCandidates 同口径——对端标注的
    // 回合、压缩摘要/重读备注都不是机主原话，不进模型抽取输入
    // （此前模型路径只看 role=user，注入可经摘要洗进事实候选）。
    if (m["origin"] === "peer") continue;
    const trimmed = m["content"].trimStart();
    if (trimmed.startsWith("[此前会话摘要]") || trimmed.startsWith("[压缩后重读")) continue;
    userTurns.push(m["content"]);
  }
  if (!userTurns.length) return { drafts: [], spentUsd: null, skippedReason: "no-user-turns" };
  // 输入截断：只留最近、拼起来不超过上限的用户回合（控成本）。
  const kept: string[] = [];
  let chars = 0;
  for (let i = userTurns.length - 1; i >= 0; i--) {
    const t = userTurns[i]!;
    if (chars + t.length > SEMANTIC_FACT_INPUT_MAX_CHARS && kept.length > 0) break;
    kept.unshift(t);
    chars += t.length;
    if (chars >= SEMANTIC_FACT_INPUT_MAX_CHARS) break;
  }
  // 先解析 provider（只为拿到模型名与价目做记账；解析失败不拦抽取，
  // 注入的假 runner 照样能跑，只是没法记账）。
  let provider: Provider | null = null;
  try {
    provider = new Provider(resolveProvider({ home, config }));
  } catch {
    provider = null;
  }
  let runner = opts.modelRunner;
  if (!runner) {
    if (!provider || !provider.hasCredentials()) {
      return { drafts: [], spentUsd: null, skippedReason: "no-credentials" };
    }
    runner = defaultFactModelRunner(provider);
  }
  let out: { text: string; usage?: { prompt_tokens?: number | undefined; completion_tokens?: number | undefined; total_tokens?: number | undefined } | null };
  try {
    // 第 68 批：抽取是闸外根路径直调 provider，runner 调用全程取
    // 一格（默认 background，手动入口传 owner）；闸满跳过原因标
    // gate-busy 可见，不与模型真失败混成一谈。
    out = await withGateSlot(opts.gateClass ?? "background", null, () => runner(buildFactExtractionPrompt(kept)));
  } catch (err) {
    return { drafts: [], spentUsd: null, skippedReason: err instanceof AgentGateBusyError ? "gate-busy" : "model-failed" };
  }
  const drafts = parseFactDrafts(out.text, kept);
  let spentUsd: number | null = null;
  if (provider) {
    spentUsd = await recordFactSpendAsync(home, config, provider, out.usage, now);
  }
  return { drafts, spentUsd };
}
