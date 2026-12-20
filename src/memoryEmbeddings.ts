// src/memoryEmbeddings.ts — 可选本地向量召回（nanoMuse 第 10 件）。
//
// 默认关。开了也只走本机 Ollama（http://127.0.0.1:11434/api/embeddings），
// 不调任何外部 embedding 服务、不把记忆发出去：
//   - 地址必须是回环（127.0.0.1 / localhost / ::1），非回环直接拒绝；
//   - 向量只存本机文件 `memory-embeddings-vectors.json`（0600）；
//   - 关了或 Ollama 没起来时返回 null，调用方回落到 BM25（activeMemory），
//     不报错、不拦回复。
// 向量来源：已确认的记忆条目（memoryGate），每条一条向量；
// 召回用余弦相似度，只返回高于阈值的条目（默认 0.5）。
import { existsSync, readFileSync } from "node:fs";
import { readFile as readFileAsync } from "node:fs/promises";
import { join } from "node:path";
import { resolveNyraHome } from "./memory.ts";
import { listMemoryGateEntriesAsync, type MemoryGateEntry } from "./memoryGate.ts";
import { atomicWriteFileAsync, atomicWriteFileSync, type WriteDurability } from "./fsyncCoalesce.ts";

export const MEMORY_EMBEDDINGS_CONFIG_NAME = "memory-embeddings.json";
export const MEMORY_EMBEDDINGS_VECTORS_NAME = "memory-embeddings-vectors.json";
export const DEFAULT_EMBED_MODEL = "nomic-embed-text";
export const DEFAULT_EMBED_BASE_URL = "http://127.0.0.1:11434";
/** 余弦相似度低于这个数的不返回（宁缺毋滥）。 */
export const SEMANTIC_RECALL_THRESHOLD = 0.5;

export interface MemoryEmbeddingsConfig {
  enabled: boolean;
  model: string;
  baseUrl: string;
}

export const DEFAULT_MEMORY_EMBEDDINGS_CONFIG: MemoryEmbeddingsConfig = {
  enabled: false,
  model: DEFAULT_EMBED_MODEL,
  baseUrl: DEFAULT_EMBED_BASE_URL,
};

function configPath(home: string): string {
  return join(resolveNyraHome(home), MEMORY_EMBEDDINGS_CONFIG_NAME);
}

function vectorsPath(home: string): string {
  return join(resolveNyraHome(home), MEMORY_EMBEDDINGS_VECTORS_NAME);
}

function atomicWrite0600(path: string, data: string, durability: WriteDurability): void {
  // 耐久档位由调用处选（第 37 批）：配置 sync（用户显式开关，低频）；向量缓存 coalesced（可由记忆原文重建）。
  atomicWriteFileSync(path, data, { durability, mode: 0o600 });
}

/** atomicWrite0600 的 async 等价（第 101 批）：同目录 tmp+rename 原子写、
 * 0600、耐久档口径与同步版一致，IO 走 fs/promises 不阻塞事件循环。 */
async function atomicWrite0600Async(path: string, data: string, durability: WriteDurability): Promise<void> {
  await atomicWriteFileAsync(path, data, { durability, mode: 0o600 });
}

/** 向量召回配置解码核（第 101 批抽出，sync/async 共用）：非法/缺失字段回默认值，
 * enabled 只认字面 true，model/baseUrl 去空白后为空回默认值。 */
function decodeMemoryEmbeddingsConfig(raw: Partial<MemoryEmbeddingsConfig>): MemoryEmbeddingsConfig {
  return {
    enabled: raw.enabled === true,
    model: typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : DEFAULT_EMBED_MODEL,
    baseUrl: typeof raw.baseUrl === "string" && raw.baseUrl.trim() ? raw.baseUrl.trim() : DEFAULT_EMBED_BASE_URL,
  };
}

/** @deprecated 第 101 批登记：async 路径改用 loadMemoryEmbeddingsConfigAsync；同步版保留兼容。 */
export function loadMemoryEmbeddingsConfig(home: string): MemoryEmbeddingsConfig {
  if (!existsSync(configPath(home))) return { ...DEFAULT_MEMORY_EMBEDDINGS_CONFIG };
  try {
    const raw = JSON.parse(readFileSync(configPath(home), "utf-8")) as Partial<MemoryEmbeddingsConfig>;
    return decodeMemoryEmbeddingsConfig(raw);
  } catch {
    return { ...DEFAULT_MEMORY_EMBEDDINGS_CONFIG };
  }
}

/** loadMemoryEmbeddingsConfig 的 async 等价（第 101 批）：文件不存在、读失败、
 * JSON 损坏或解码抛错一律回默认配置（与同步版逐字一致），不备份、不抛错。 */
export async function loadMemoryEmbeddingsConfigAsync(home: string): Promise<MemoryEmbeddingsConfig> {
  try {
    const raw = JSON.parse(await readFileAsync(configPath(home), "utf-8")) as Partial<MemoryEmbeddingsConfig>;
    return decodeMemoryEmbeddingsConfig(raw);
  } catch {
    return { ...DEFAULT_MEMORY_EMBEDDINGS_CONFIG };
  }
}

/** @deprecated 第 101 批登记：async 路径改用 saveMemoryEmbeddingsConfigAsync；同步版保留兼容。 */
export function saveMemoryEmbeddingsConfig(home: string, cfg: MemoryEmbeddingsConfig): void {
  atomicWrite0600(configPath(home), JSON.stringify(cfg, null, 2) + "\n", "sync");
}

/** saveMemoryEmbeddingsConfig 的 async 等价（第 101 批）：序列化口径一致，
 * 原子写 0600、sync 档（tmp 先 fsync 再 rename）。 */
export async function saveMemoryEmbeddingsConfigAsync(home: string, cfg: MemoryEmbeddingsConfig): Promise<void> {
  await atomicWrite0600Async(configPath(home), JSON.stringify(cfg, null, 2) + "\n", "sync");
}

/** 只认回环地址：127.0.0.1、localhost、::1（含带端口的写法）。 */
export function isLoopbackUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

export interface StoredVector {
  entryId: string;
  subject: string;
  content: string;
  model: string;
  vector: number[];
  indexedAt: string;
}

/** @deprecated 第 102 批登记：async 路径改用 readVectorsAsync；同步版保留兼容。 */
export function readVectors(home: string): StoredVector[] {
  try {
    if (!existsSync(vectorsPath(home))) return [];
    return JSON.parse(readFileSync(vectorsPath(home), "utf-8")) as StoredVector[];
  } catch {
    return [];
  }
}

/** readVectors 的 async 等价（第 102 批）：文件不存在/读失败/JSON 损坏
 * 一律回空数组，与同步版逐字一致。 */
export async function readVectorsAsync(home: string): Promise<StoredVector[]> {
  try {
    return JSON.parse(await readFileAsync(vectorsPath(home), "utf-8")) as StoredVector[];
  } catch {
    return [];
  }
}

/** @deprecated 第 102 批登记：async 路径改用 writeVectorsAsync；同步版保留兼容。 */
export function writeVectors(home: string, vectors: StoredVector[]): void {
  atomicWrite0600(vectorsPath(home), JSON.stringify(vectors, null, 2) + "\n", "coalesced");
}

/** writeVectors 的 async 等价（第 102 批）：序列化口径一致，原子写
 * 0600、coalesced 档（向量缓存可由记忆原文重建）。 */
export async function writeVectorsAsync(home: string, vectors: StoredVector[]): Promise<void> {
  await atomicWrite0600Async(vectorsPath(home), JSON.stringify(vectors, null, 2) + "\n", "coalesced");
}

export type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

/** 调一次本地 Ollama /api/embeddings，返回一组向量；失败抛错（调用方接住回落）。 */
export async function embedTexts(
  baseUrl: string,
  model: string,
  texts: string[],
  fetchFn: FetchFn = fetch as unknown as FetchFn,
): Promise<number[][]> {
  if (!isLoopbackUrl(baseUrl)) {
    throw new Error(`向量服务只允许本机地址（127.0.0.1/localhost），当前是 ${baseUrl}`);
  }
  if (texts.length === 0) return [];
  const url = `${baseUrl.replace(/\/$/, "")}/api/embeddings`;
  const res = await fetchFn(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, input: texts }),
  });
  if (!res.ok) {
    throw new Error(`本地向量服务返回 ${res.status}（模型 ${model} 可能没拉下来：ollama pull ${model}）`);
  }
  const data = (await res.json()) as { embeddings?: number[][] };
  if (!Array.isArray(data.embeddings) || data.embeddings.length !== texts.length) {
    throw new Error("本地向量服务返回格式不对（缺 embeddings）");
  }
  return data.embeddings;
}

/** 余弦相似度（-1..1；零向量返回 0）。 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const ai = a[i]!;
    const bi = b[i]!;
    dot += ai * bi;
    na += ai * ai;
    nb += bi * bi;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/**
 * 给已确认的记忆条目建索引（只对没索引过、或内容变了的条目调向量服务）。
 * 返回 { indexed, skipped, total }；Ollama 没起来时抛错（CLI 如实报，调用方回落）。
 */
export async function indexMemoryEmbeddings(
  home: string,
  opts?: { fetchFn?: FetchFn | undefined },
): Promise<{ indexed: number; skipped: number; total: number }> {
  const cfg = await loadMemoryEmbeddingsConfigAsync(home);
  if (!cfg.enabled) return { indexed: 0, skipped: 0, total: 0 };
  const entries = await listMemoryGateEntriesAsync(home, { status: "confirmed" });
  const stored = await readVectorsAsync(home);
  const byId = new Map(stored.map((s) => [s.entryId, s]));
  const toEmbed: MemoryGateEntry[] = [];
  for (const e of entries) {
    const old = byId.get(e.id);
    if (old && old.content === e.content && old.model === cfg.model) continue;
    toEmbed.push(e);
  }
  let indexed = 0;
  if (toEmbed.length > 0) {
    const vectors = await embedTexts(cfg.baseUrl, cfg.model, toEmbed.map((e) => e.content), opts?.fetchFn);
    const now = new Date().toISOString();
    for (let i = 0; i < toEmbed.length; i++) {
      const entry = toEmbed[i]!;
      byId.set(entry.id, {
        entryId: entry.id,
        subject: entry.subject,
        content: entry.content,
        model: cfg.model,
        vector: vectors[i]!,
        indexedAt: now,
      });
      indexed += 1;
    }
    await writeVectorsAsync(home, [...byId.values()]);
  }
  return { indexed, skipped: entries.length - toEmbed.length, total: entries.length };
}

export interface SemanticHit {
  entryId: string;
  subject: string;
  content: string;
  score: number;
}

/**
 * 按意思召回：把查询向量化后与已索引的向量算余弦相似度，返回高于阈值的条目。
 * 关了、没索引、Ollama 没起来、查不到 → 返回 null（调用方回落 BM25），
 * 不抛错、不拦回复。
 */
export async function recallByMeaning(
  home: string,
  query: string,
  opts?: { limit?: number; fetchFn?: FetchFn | undefined },
): Promise<SemanticHit[] | null> {
  const cfg = await loadMemoryEmbeddingsConfigAsync(home);
  if (!cfg.enabled) return null;
  const stored = await readVectorsAsync(home);
  if (stored.length === 0) return null;
  let qv: number[];
  try {
    qv = (await embedTexts(cfg.baseUrl, cfg.model, [query.trim()], opts?.fetchFn))[0]!;
  } catch {
    return null;
  }
  const hits: SemanticHit[] = [];
  for (const s of stored) {
    const score = cosineSimilarity(qv, s.vector);
    if (score >= SEMANTIC_RECALL_THRESHOLD) {
      hits.push({ entryId: s.entryId, subject: s.subject, content: s.content, score });
    }
  }
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, Math.max(1, opts?.limit ?? 5));
}
