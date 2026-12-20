// src/activeMemory.ts — 主动记忆（G-P1-31，OpenClaw active-memory 借鉴）。
//
// OpenClaw 的做法：回复前先搜记忆，简单召回不够时升级用 recall agent
// 深挖；每会话可开关，跨会话记忆要显式开“Remember across conversations”。
// Nyra 的确定性版本：
//   - 两档召回：quick（MEMORY.md BM25 + 知识库 BM25）不够时升级 deep
//     （放宽上限 + 会话全文搜索 FTS5）；deep 是更宽的确定性搜索，不是
//     模型 agent，不调模型、不花 token。
//   - 第 4 批加了可选的第三档：语义召回（本地向量，默认关）。deep 之后，
//     若开了本地向量召回，把按意思召回、BM25 没命中的条目追加在后面
//     （附加档，不重排 BM25 的结果；关了或本机服务没起来时静默跳过，
//     不报错、不拦回复）。
//   - 开关：全局默认关；每个会话可单独开/关（会话开关优先于全局）；
//     跨会话（搜别的会话）默认关，须显式开 crossSession 才搜。
//   - 只读起步：只把召回结果注入提示词，不改记忆、不发消息、不花钱。
//   - 作用域口径：MEMORY.md 与知识库是本机的长期记忆，quick 档就搜；
//     会话历史是跨会话的部分，deep 档里 crossSession 关时只搜本会话，
//     开了才搜全部会话。
import { existsSync, readFileSync } from "node:fs";
import { readFile as readFileAsync } from "node:fs/promises";
import { join } from "node:path";
import { resolveNyraHome, searchMemoryEntriesAsync } from "./memory.ts";
import { KnowledgeBase } from "./knowledge.ts";
import { searchSessions, sanitizeForModel } from "./sessionSearch.ts";
import { recallByMeaning, loadMemoryEmbeddingsConfigAsync } from "./memoryEmbeddings.ts";
import { EvidenceStore } from "./evidence.ts";
import { atomicWriteFileAsync, atomicWriteFileSync } from "./fsyncCoalesce.ts";
import { canonicalPathKey, canonicalizePath } from "./pathGuard.ts";
import { withFileLock, withFileLockAsync } from "./fileLock.ts";
import { fileFingerprintAsync, fileFingerprintSync, renameCorruptIfUnchangedAsync, renameCorruptIfUnchangedSync } from "./corruptBackup.ts";

/** 语义召回审计行组装核（第 96 批抽出，sync/async 共用）。 */
function semanticRecallEventBody(hits: number, model: string): string {
  return [`事件：memory_recall_semantic`, `时间：${new Date().toISOString()}`, `hits：${hits}`, `model：${model}`].join("\n");
}

/** 语义召回命中时记一条审计（只记条数与模型，不记查询与正文）。同步版保留兼容，生产 async 链走 recordSemanticRecallEventAsync。 */
export function recordSemanticRecallEvent(home: string, hits: number, model: string): void {
  try {
    new EvidenceStore(join(resolveNyraHome(home), "evidence"), "memory").save(
      "memory",
      `memory://${new Date().toISOString().slice(0, 10)}`,
      semanticRecallEventBody(hits, model),
    );
  } catch { /* 审计写盘失败不拦召回 */ }
}

/** recordSemanticRecallEvent 的 async 等价（第 96 批）：证据走 createAsync+saveAsync，失败不拦口径一致。 */
async function recordSemanticRecallEventAsync(home: string, hits: number, model: string): Promise<void> {
  try {
    await (await EvidenceStore.createAsync(join(resolveNyraHome(home), "evidence"), "memory")).saveAsync(
      "memory",
      `memory://${new Date().toISOString().slice(0, 10)}`,
      semanticRecallEventBody(hits, model),
    );
  } catch { /* 审计写盘失败不拦召回 */ }
}

/** 主动记忆配置（`~/.nyra/active-memory.json`，0600 原子写）。 */
export interface ActiveMemoryConfig {
  /** 全局开关，默认关。 */
  enabled: boolean;
  /** 跨会话开关，默认关；开了 deep 档才搜别的会话。 */
  crossSession: boolean;
  /** 每会话开关，会话 id → 开/关；优先于全局。 */
  sessions: Record<string, boolean>;
}

export const ACTIVE_MEMORY_CONFIG_NAME = "active-memory.json";

export function defaultActiveMemoryConfig(): ActiveMemoryConfig {
  return { enabled: false, crossSession: false, sessions: {} };
}

function configPath(home: string): string {
  return join(resolveNyraHome(home), ACTIVE_MEMORY_CONFIG_NAME);
}

function atomicWrite0600(path: string, data: string): void {
  // 耐久档 sync（第 37 批）：用户显式配置，低频逐次刷盘，丢一版会静默回退开关。
  atomicWriteFileSync(path, data, { durability: "sync" });
}

/** 主动记忆配置解码核（第 102 批抽出，sync/async 共用）。 */
function decodeActiveMemoryConfig(parsed: Partial<ActiveMemoryConfig>): ActiveMemoryConfig {
  return {
    enabled: parsed.enabled === true,
    crossSession: parsed.crossSession === true,
    sessions: parsed.sessions && typeof parsed.sessions === "object" && !Array.isArray(parsed.sessions)
      ? Object.fromEntries(Object.entries(parsed.sessions).filter(([, v]) => typeof v === "boolean"))
      : {},
  };
}

/**
 * 读配置：文件不存在回默认值；损坏先备份（同名 .bak-<时间戳>）再回
 * 默认值，不拦运行。
 * @deprecated 第 102 批登记：async 路径改用 loadActiveMemoryConfigAsync；同步版保留兼容。
 */
export function loadActiveMemoryConfig(home: string): ActiveMemoryConfig {
  const path = configPath(home);
  if (!existsSync(path)) return defaultActiveMemoryConfig();
  const fp = fileFingerprintSync(path);
  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as Partial<ActiveMemoryConfig>;
    return decodeActiveMemoryConfig(parsed);
  } catch {
    try { renameCorruptIfUnchangedSync(path, `${path}.bak-${Date.now()}`, fp); }
    catch { /* 备份失败也不拦运行 */ }
    return defaultActiveMemoryConfig();
  }
}

/** loadActiveMemoryConfig 的 async 等价（第 102 批）：不存在回默认、
 * 损坏备份 .bak-<时间戳> 后回默认，口径逐字一致。 */
export async function loadActiveMemoryConfigAsync(home: string): Promise<ActiveMemoryConfig> {
  const path = configPath(home);
  const fp = await fileFingerprintAsync(path);
  if (!fp) return defaultActiveMemoryConfig();
  try {
    const parsed = JSON.parse(await readFileAsync(path, "utf-8")) as Partial<ActiveMemoryConfig>;
    return decodeActiveMemoryConfig(parsed);
  } catch {
    try { await renameCorruptIfUnchangedAsync(path, `${path}.bak-${Date.now()}`, fp); }
    catch { /* 备份失败也不拦运行 */ }
    return defaultActiveMemoryConfig();
  }
}

/** 锁内直写核（108）：防 set 自死锁。 */
function saveActiveMemoryConfigLocked(home: string, cfg: ActiveMemoryConfig): void {
  atomicWrite0600(configPath(home), JSON.stringify(cfg, null, 2) + "\n");
}
async function saveActiveMemoryConfigLockedAsync(home: string, cfg: ActiveMemoryConfig): Promise<void> {
  await atomicWriteFileAsync(configPath(home), JSON.stringify(cfg, null, 2) + "\n", { durability: "sync" });
}

/** 直写配置（108 入门）：与 set 同一把 active-memory 锁，超时明示抛错。
 * @deprecated 第 102 批登记：async 路径改用 saveActiveMemoryConfigAsync。 */
export function saveActiveMemoryConfig(home: string, cfg: ActiveMemoryConfig): void {
  withFileLock(canonicalizePath(resolveNyraHome(home)), "active-memory",
    () => saveActiveMemoryConfigLocked(home, cfg), { label: "主动记忆配置" });
}

/** saveActiveMemoryConfig async 等价（102/108）：串行链+同锁。 */
export function saveActiveMemoryConfigAsync(home: string, cfg: ActiveMemoryConfig): Promise<void> {
  return runActiveMemorySet(home, () =>
    withFileLockAsync(canonicalizePath(resolveNyraHome(home)), "active-memory",
      () => saveActiveMemoryConfigLockedAsync(home, cfg), { label: "主动记忆配置" }));
}

/** 会话开关判定核（第 102 批抽出，sync/async 共用）。 */
function activeMemoryEnabledOf(cfg: ActiveMemoryConfig, sessionId?: string | null): boolean {
  if (sessionId && typeof cfg.sessions[sessionId] === "boolean") return cfg.sessions[sessionId];
  return cfg.enabled;
}

/** 会话开关优先于全局；都没有时默认关。
 * @deprecated 第 102 批登记：async 路径改用 isActiveMemoryEnabledAsync；同步版保留兼容。 */
export function isActiveMemoryEnabled(home: string, sessionId?: string | null): boolean {
  return activeMemoryEnabledOf(loadActiveMemoryConfig(home), sessionId);
}

/** isActiveMemoryEnabled 的 async 等价（第 102 批）。 */
export async function isActiveMemoryEnabledAsync(home: string, sessionId?: string | null): Promise<boolean> {
  return activeMemoryEnabledOf(await loadActiveMemoryConfigAsync(home), sessionId);
}

/** 开/关：有会话 id 只改该会话的开关，否则改全局。
 * @deprecated 第 102 批登记：async 路径改用 setActiveMemoryEnabledAsync；同步版保留兼容。 */
export function setActiveMemoryEnabled(home: string, on: boolean, sessionId?: string | null): ActiveMemoryConfig {
  // 107：跨进程锁（与 async 同锁，别名 home 同址）。
  return withFileLock(canonicalizePath(resolveNyraHome(home)), "active-memory", () => {
    const cfg = loadActiveMemoryConfig(home);
    if (sessionId) cfg.sessions[sessionId] = on;
    else cfg.enabled = on;
    saveActiveMemoryConfigLocked(home, cfg);
    return cfg;
  }, { label: "主动记忆配置" });
}

// 106/107：async set 串行链+跨进程锁。
const setChains = new Map<string, Promise<void>>();
function runActiveMemorySet<T>(home: string, fn: () => Promise<T>): Promise<T> {
  const key = canonicalPathKey(configPath(home));
  const prev = setChains.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.then(() => undefined, () => undefined);
  setChains.set(key, tail);
  void tail.then(() => { if (setChains.get(key) === tail) setChains.delete(key); }); 
  return run;
}

/** setActiveMemoryEnabled async 等价（102/106）。 */
export function setActiveMemoryEnabledAsync(home: string, on: boolean, sessionId?: string | null): Promise<ActiveMemoryConfig> {
  return runActiveMemorySet(home, () =>
    withFileLockAsync(canonicalizePath(resolveNyraHome(home)), "active-memory", async () => {
      const cfg = await loadActiveMemoryConfigAsync(home);
      if (sessionId) cfg.sessions[sessionId] = on;
      else cfg.enabled = on;
      await saveActiveMemoryConfigLockedAsync(home, cfg);
      return cfg;
    }, { label: "主动记忆配置" }));
}

/** 跨会话开关：显式开才搜别的会话。
 * @deprecated 第 102 批登记：async 路径改用 setActiveMemoryCrossSessionAsync；同步版保留兼容。 */
export function setActiveMemoryCrossSession(home: string, on: boolean): ActiveMemoryConfig {
  return withFileLock(canonicalizePath(resolveNyraHome(home)), "active-memory", () => {
    const cfg = loadActiveMemoryConfig(home);
    cfg.crossSession = on;
    saveActiveMemoryConfigLocked(home, cfg);
    return cfg;
  }, { label: "主动记忆配置" });
}

/** setActiveMemoryCrossSession async 等价（102/106）。 */
export function setActiveMemoryCrossSessionAsync(home: string, on: boolean): Promise<ActiveMemoryConfig> {
  return runActiveMemorySet(home, () =>
    withFileLockAsync(canonicalizePath(resolveNyraHome(home)), "active-memory", async () => {
      const cfg = await loadActiveMemoryConfigAsync(home);
      cfg.crossSession = on;
      await saveActiveMemoryConfigLockedAsync(home, cfg);
      return cfg;
    }, { label: "主动记忆配置" }));
}

export type ActiveMemoryHitSource = "memory" | "knowledge" | "session";

export interface ActiveMemoryHit {
  source: ActiveMemoryHitSource;
  /** 来源定位：记忆 id / 知识库名:笔记标题 / 会话 id。 */
  ref: string;
  text: string;
  score: number;
}

export interface ActiveMemoryRecall {
  tier: "quick" | "deep";
  escalated: boolean;
  hits: ActiveMemoryHit[];
  /** 注入提示词的段落；无命中时为空字符串。 */
  text: string;
}

/** 升级门槛：quick 档命中少于这么多条就升级 deep。 */
export const ACTIVE_MEMORY_ESCALATE_MIN_HITS = 2;
/** 单条命中最多字数；整段最多字数。 */
export const ACTIVE_MEMORY_HIT_MAX_CHARS = 300;
export const ACTIVE_MEMORY_MAX_CHARS = 2000;

function clip(text: string, max: number): string {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

function dedupeHits(hits: ActiveMemoryHit[]): ActiveMemoryHit[] {
  const seen = new Set<string>();
  const out: ActiveMemoryHit[] = [];
  for (const h of hits) {
    const key = `${h.source}:${clip(h.text, 120)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(h);
  }
  return out;
}

/** quick 档：MEMORY.md BM25（5 条）+ 各知识库 BM25（每库 3 条）。 */
async function quickRecallAsync(home: string, query: string, memoryPath: string): Promise<ActiveMemoryHit[]> {
  const hits: ActiveMemoryHit[] = [];
  try {
    for (const { score, entry } of await searchMemoryEntriesAsync(memoryPath, query, { limit: 5, home })) {
      hits.push({ source: "memory", ref: entry.id, text: clip(entry.text, ACTIVE_MEMORY_HIT_MAX_CHARS), score });
    }
  } catch { /* 记忆读失败不拦召回 */ }
  try {
    const kb = new KnowledgeBase(join(resolveNyraHome(home), "knowledge"));
    for (const base of await kb.listBasesAsync()) {
      const name = String((base as { name?: unknown }).name ?? "");
      if (!name) continue;
      try {
        for (const [score, note] of await kb.searchWithOptionsAsync(name, query, { topK: 3 })) {
          hits.push({ source: "knowledge", ref: `${name}:${note.title ?? ""}`, text: clip(note.text ?? "", ACTIVE_MEMORY_HIT_MAX_CHARS), score });
        }
      } catch { /* 单个库坏了跳过，不拦别的库 */ }
    }
  } catch { /* 知识库不存在不拦召回 */ }
  return dedupeHits(hits.sort((a, b) => b.score - a.score));
}

/**
 * deep 档：放宽上限再扫一遍 + 会话全文搜索。crossSession 关时只搜本
 * 会话，开了才搜全部会话。会话片段进模型前过 sanitizeForModel 脱敏。
 */
async function deepRecall(
  home: string,
  query: string,
  memoryPath: string,
  opts: { sessionId?: string | null | undefined; crossSession: boolean },
): Promise<ActiveMemoryHit[]> {
  const hits: ActiveMemoryHit[] = [];
  try {
    for (const { score, entry } of await searchMemoryEntriesAsync(memoryPath, query, { limit: 10, home })) {
      hits.push({ source: "memory", ref: entry.id, text: clip(entry.text, ACTIVE_MEMORY_HIT_MAX_CHARS), score });
    }
  } catch { /* ignore */ }
  try {
    const kb = new KnowledgeBase(join(resolveNyraHome(home), "knowledge"));
    for (const base of await kb.listBasesAsync()) {
      const name = String((base as { name?: unknown }).name ?? "");
      if (!name) continue;
      try {
        for (const [score, note] of await kb.searchWithOptionsAsync(name, query, { topK: 10, rerank: false })) {
          hits.push({ source: "knowledge", ref: `${name}:${note.title ?? ""}`, text: clip(note.text ?? "", ACTIVE_MEMORY_HIT_MAX_CHARS), score });
        }
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  // 跨会话关且没有本会话 id 时不搜会话历史（没有作用域可守，宁可不搜）。
  if (opts.crossSession || opts.sessionId) {
    try {
      const out = await searchSessions(home, {
        query,
        limit: 5,
        snippetsPerSession: 2,
        // 跨会话关时只传本会话 id（sessionId 本身就是作用域，不过 project
        // 的 cwd 过滤——会话的工作目录未必等于当前 cwd）；开了才不传 id 搜全部。
        sessionId: opts.crossSession ? undefined : (opts.sessionId ?? null),
        scope: "all",
      });
      for (const group of out.results) {
        for (const hit of group.hits) {
          hits.push({
            source: "session",
            ref: group.session_id,
            text: clip(sanitizeForModel(hit.snippet ?? ""), ACTIVE_MEMORY_HIT_MAX_CHARS),
            score: 1,
          });
        }
      }
    } catch { /* 会话库不存在或搜失败不拦召回 */ }
  }
  return dedupeHits(hits.sort((a, b) => b.score - a.score));
}

/** 召回段落：附来源与“历史，需复核”标注；无命中返回空字符串。 */
export function formatActiveMemorySection(recall: ActiveMemoryRecall): string {
  if (!recall.hits.length) return "";
  const tierName = recall.tier === "deep" ? "深挖" : "快速召回";
  const lines = recall.hits.map((h) => {
    const label = h.source === "memory" ? "长期记忆" : h.source === "knowledge" ? "知识库" : "历史会话";
    return `- [${label} ${h.ref}] ${h.text}`;
  });
  const body = `## 主动记忆（${tierName}：回复前按当前任务召回，每条附来源；历史内容，需复核是否仍然成立，引用前先核实原文）\n${lines.join("\n")}`;
  return body.length > ACTIVE_MEMORY_MAX_CHARS ? body.slice(0, ACTIVE_MEMORY_MAX_CHARS) + "\n…（已截断）" : body;
}

/**
 * 回复前召回：先 quick，不够（少于 2 条）再升级 deep。纯只读：不改
 * 记忆、不发消息、不调模型。调用方先用 isActiveMemoryEnabled 判断
 * 开关；这里本身不查开关，CLI `test` 不开也能试跑。
 */
export async function recallBeforeReply(
  home: string,
  query: string,
  opts: { sessionId?: string | null | undefined; memoryPath?: string } = {},
): Promise<ActiveMemoryRecall> {
  const memoryPath = opts.memoryPath ?? join(resolveNyraHome(home), "MEMORY.md");
  const cfg = await loadActiveMemoryConfigAsync(home);
  const quick = await quickRecallAsync(home, query, memoryPath);
  if (quick.length >= ACTIVE_MEMORY_ESCALATE_MIN_HITS) {
    const recall: ActiveMemoryRecall = { tier: "quick", escalated: false, hits: quick, text: "" };
    recall.text = formatActiveMemorySection(recall);
    return recall;
  }
  const deep = await deepRecall(home, query, memoryPath, { sessionId: opts.sessionId, crossSession: cfg.crossSession });
  // deep 档包含 quick 的结果：按分数合并去重，quick 命中不丢。
  const merged = dedupeHits([...deep, ...quick].sort((a, b) => b.score - a.score));
  // 第 4 批：可选语义召回（本地向量，默认关）——只追加 BM25 没命中的条目，
  // 不重排；关了或本机服务没起来时 recallByMeaning 返回 null，静默跳过。
  try {
    const semantic = await recallByMeaning(home, query, { limit: 3 });
    if (semantic && semantic.length > 0) {
      const seenTexts = new Set(merged.map((h) => clip(h.text, 120)));
      const extra: ActiveMemoryHit[] = [];
      for (const s of semantic) {
        if (seenTexts.has(clip(s.content, 120))) continue;
        extra.push({ source: "memory", ref: s.entryId.slice(0, 8), text: clip(s.content, ACTIVE_MEMORY_HIT_MAX_CHARS), score: s.score });
      }
      if (extra.length > 0) {
        merged.push(...extra);
        await recordSemanticRecallEventAsync(home, extra.length, (await loadMemoryEmbeddingsConfigAsync(home)).model);
      }
    }
  } catch { /* 语义召回任何失败都不拦回复 */ }
  const recall: ActiveMemoryRecall = { tier: "deep", escalated: true, hits: merged, text: "" };
  recall.text = formatActiveMemorySection(recall);
  return recall;
}
