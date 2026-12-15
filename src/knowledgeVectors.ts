// src/knowledgeVectors.ts — 知识库向量检索最小可用版（十年清单第 10 项，缺口 33）。
//
// 只对 knowledge 库做检索，不碰记忆的 embedding 召回（那是 src/memoryEmbeddings.ts）。
// 向量来源：本机 Ollama（复用 memoryEmbeddings 的 embedTexts：只认回环地址，
// 不调外部 embedding 服务、不联网出向量）。向量存本机 SQLite（每库一个
// vectors.sqlite，0600；node:sqlite DatabaseSync，与 conversations.ts 同款）。
// 检索：默认精确余弦扫描——本机没有 sqlite-vec 二进制，扩展路径配好且
// 能加载时才走 vec0 虚拟表做 ANN 候选，分数仍按存的向量算余弦（见
// KnowledgeVectorStore.searchCandidates）。扩展装不上时回落到扫描，
// 不是静默失败、也不是假装有向量；向量本身不可用（没建索引/服务没起）
// 时回落到现有 BM25/rerank，并在结果里写明是回落。
// 开关默认关（与第 4 批记忆语义召回同款口径）；开了才走向量，没开时
// search/ask/knowledge_search 的返回与原来完全一致。
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, basename } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  KB_VECTOR_DB_FILE,
  KnowledgeBase,
  noteMatchesMeta,
  normalizeSearchOptions,
  tokenize,
  type KnowledgeSearchOptions,
  type Note,
} from "./knowledge.ts";
import {
  DEFAULT_EMBED_BASE_URL,
  DEFAULT_EMBED_MODEL,
  cosineSimilarity,
  embedTexts,
  type FetchFn,
} from "./memoryEmbeddings.ts";
import { resolveNyraHome } from "./memory.ts";
import { EvidenceStore } from "./evidence.ts";

export const KB_VECTORS_CONFIG_NAME = "knowledge-vectors.json";
/** 一次调向量服务的批量大小（Ollama /api/embeddings 接数组输入，大库分批调）。 */
export const KB_VECTORS_BATCH_SIZE = 16;
/** rerank 候选数与 BM25 侧一致：先取 topK 的该倍数个向量候选再重排。 */
export const KB_VECTOR_RERANK_MULT = 3;

export interface KnowledgeVectorsConfig {
  enabled: boolean;
  model: string;
  baseUrl: string;
  /** sqlite-vec 扩展 .so 路径（可选；不配就不尝试加载扩展）。
   * 也可走环境变量 NYRA_SQLITE_VEC_PATH（环境变量优先于配置）。 */
  vecExtensionPath?: string;
}

export const DEFAULT_KB_VECTORS_CONFIG: KnowledgeVectorsConfig = {
  enabled: false,
  model: DEFAULT_EMBED_MODEL,
  baseUrl: DEFAULT_EMBED_BASE_URL,
};

function configPath(home: string): string {
  return join(resolveNyraHome(home), KB_VECTORS_CONFIG_NAME);
}

/** 原子写用的同目录 tmp 路径：文件名只取 basename，绝不把目标路径本身拼进去。
 *  Windows 路径用反斜杠，`path.split("/").pop()` 切不开整串绝对路径，
 *  会把 `C:\...` 嵌进 tmp 文件名（组件里带冒号），`writeFileSync` 报 ENOENT——
 *  Node CI #931（67428c8）只有 Windows 任务失败的根因；`basename` 两种
 *  分隔符都能处理，POSIX 上行为不变。`pathMod` 参数只为测试注入
 *  `node:path/win32`，生产调用一律用默认的本机 path。 */
export function kbAtomicTmpPath(
  targetPath: string,
  pathMod: Pick<typeof import("node:path"), "join" | "dirname" | "basename"> = { join, dirname, basename },
): string {
  return pathMod.join(
    pathMod.dirname(targetPath),
    `.${pathMod.basename(targetPath)}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`,
  );
}

function atomicWrite0600(path: string, data: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = kbAtomicTmpPath(path);
  writeFileSync(tmp, data, { mode: 0o600 });
  try {
    renameSync(tmp, path);
  } catch (err) {
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

export function loadKnowledgeVectorsConfig(home: string): KnowledgeVectorsConfig {
  if (!existsSync(configPath(home))) return { ...DEFAULT_KB_VECTORS_CONFIG };
  try {
    const raw = JSON.parse(readFileSync(configPath(home), "utf-8")) as Partial<KnowledgeVectorsConfig>;
    return {
      enabled: raw.enabled === true,
      model: typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : DEFAULT_EMBED_MODEL,
      baseUrl: typeof raw.baseUrl === "string" && raw.baseUrl.trim() ? raw.baseUrl.trim() : DEFAULT_EMBED_BASE_URL,
      ...(typeof raw.vecExtensionPath === "string" && raw.vecExtensionPath.trim()
        ? { vecExtensionPath: raw.vecExtensionPath.trim() }
        : {}),
    };
  } catch {
    return { ...DEFAULT_KB_VECTORS_CONFIG };
  }
}

export function saveKnowledgeVectorsConfig(home: string, cfg: KnowledgeVectorsConfig): void {
  atomicWrite0600(configPath(home), JSON.stringify(cfg, null, 2) + "\n");
}

export function isKnowledgeVectorEnabled(home: string): boolean {
  return loadKnowledgeVectorsConfig(home).enabled;
}

/** 扩展路径：环境变量优先于配置文件；两边都没配就不尝试加载扩展。 */
export function resolveVecExtensionPath(cfg: KnowledgeVectorsConfig): string | undefined {
  const env = process.env.NYRA_SQLITE_VEC_PATH;
  if (typeof env === "string" && env.trim()) return env.trim();
  return cfg.vecExtensionPath;
}

/** 该 KnowledgeBase 实例对应的 home（知识库根目录的上级，即 ~/.nyra）。 */
export function homeOfKb(kb: KnowledgeBase): string {
  return dirname(kb.base);
}

/** 该库的向量库文件路径（与 kb.json / notes.jsonl 同目录、同生命周期）。 */
export function vectorsDbPath(kbDir: string): string {
  return join(kbDir, KB_VECTOR_DB_FILE);
}

/** 入库时嵌什么文本：标题 + 正文（标题帮向量分清主题）。 */
export function embedUnitText(title: string, text: string): string {
  return title ? `${title}\n${text}` : text;
}

/** 内容指纹：标题 + 正文的 sha256，模型换了另算（模型名单独存、单独比）。 */
export function unitTextHash(title: string, text: string): string {
  return createHash("sha256").update(embedUnitText(title, text), "utf-8").digest("hex");
}

function floatArrayToBlob(vec: number[]): Buffer {
  const buf = Buffer.alloc(vec.length * 4);
  for (let i = 0; i < vec.length; i++) buf.writeFloatLE(vec[i]!, i * 4);
  return buf;
}

function blobToFloatArray(blob: Buffer | Uint8Array): number[] {
  const buf = Buffer.isBuffer(blob) ? blob : Buffer.from(blob);
  const out: number[] = new Array(Math.floor(buf.length / 4));
  for (let i = 0; i < out.length; i++) out[i] = buf.readFloatLE(i * 4);
  return out;
}

/** L2 归一化（零向量原样返回，余弦相似度算出来是 0，不造假分）。 */
export function normalizeVector(vec: number[]): number[] {
  let n = 0;
  for (const v of vec) n += v * v;
  if (n === 0) return [...vec];
  const s = Math.sqrt(n);
  return vec.map((v) => v / s);
}

export interface VecExtensionStatus {
  enabled: boolean;
  reason: string;
}

/**
 * 探扩展能不能用（内存库里探，不碰真实文件；与 conversations.ts 的
 * fts5Supported() 同款口径）：加载 .so → 建 vec0 表 → 插一条 → 查一条。
 * 哪一步失败都返回 false + 原因，不抛错。
 */
export function vecExtensionProbe(path: string, dim = 8): VecExtensionStatus {
  let probe: DatabaseSync | null = null;
  try {
    probe = new DatabaseSync(":memory:", { allowExtension: true });
    probe.loadExtension(path);
    probe.exec(`CREATE VIRTUAL TABLE _vec_probe USING vec0(embedding float[${dim}])`);
    const v = new Float32Array(dim);
    v[0] = 1;
    const blob = JSON.stringify(Array.from(v));
    probe.prepare("INSERT INTO _vec_probe(rowid, embedding) VALUES (?, ?)").run(1, blob);
    const row = probe.prepare("SELECT rowid FROM _vec_probe WHERE embedding MATCH ? AND k = 1").get(blob) as { rowid: number } | undefined;
    if (!row || row.rowid !== 1) return { enabled: false, reason: "扩展加载成功，但 vec0 自检查询无结果" };
    return { enabled: true, reason: "已加载" };
  } catch (err) {
    return { enabled: false, reason: `扩展加载失败：${err instanceof Error ? err.message : String(err)}` };
  } finally {
    try { probe?.close(); } catch { /* ignore */ }
  }
}

export interface StoredKbVector {
  unitId: string;
  parentId: string | null;
  title: string;
  model: string;
  dim: number;
  textHash: string;
  vec: number[];
  indexedAt: string;
}

/** 每库一个 vectors.sqlite：plain 表存向量（BLOB，float32 小端）是事实源；
 * vec0 虚拟表（扩展可用时才建）只是 ANN 候选加速，分数一律按 plain 表里
 * 存的向量算余弦，所以扩展开与不开、排名一致（扩展只影响速度，不影响结果）。 */
export class KnowledgeVectorStore {
  readonly dbPath: string;
  private db: DatabaseSync | null = null;
  private vecPath: string | undefined;
  extension: VecExtensionStatus = { enabled: false, reason: "未配置扩展路径" };
  private vecDim: number | null = null;

  constructor(dbPath: string, opts?: { vecExtensionPath?: string | null | undefined }) {
    this.dbPath = dbPath;
    this.vecPath = opts?.vecExtensionPath ?? undefined;
  }

  private requireDb(): DatabaseSync {
    if (!this.db) throw new Error("向量库还没打开");
    return this.db;
  }

  /** 读写打开（建索引用）：先探扩展，探到了才给真实库开 allowExtension。 */
  open(): VecExtensionStatus {
    const created = !existsSync(this.dbPath);
    mkdirSync(dirname(this.dbPath), { recursive: true });
    let probe: VecExtensionStatus | null = null;
    if (this.vecPath) probe = vecExtensionProbe(this.vecPath);
    this.db = new DatabaseSync(this.dbPath, probe?.enabled ? { allowExtension: true } : {});
    if (created) {
      try { chmodSync(this.dbPath, 0o600); } catch { /* ignore */ }
    }
    if (probe?.enabled && this.vecPath) {
      try {
        this.db.loadExtension(this.vecPath);
        this.extension = { enabled: true, reason: "已加载" };
      } catch (err) {
        this.extension = { enabled: false, reason: `扩展加载失败：${err instanceof Error ? err.message : String(err)}` };
      }
    } else if (this.vecPath) {
      this.extension = { enabled: false, reason: probe?.reason ?? "扩展加载失败" };
    } else {
      this.extension = { enabled: false, reason: "未配置扩展路径（配置 vecExtensionPath 或环境变量 NYRA_SQLITE_VEC_PATH）" };
    }
    this.db.exec("CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT)");
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS vectors(" +
      "unit_id TEXT PRIMARY KEY, parent_id TEXT, title TEXT NOT NULL, " +
      "model TEXT NOT NULL, dim INTEGER NOT NULL, text_hash TEXT NOT NULL, " +
      "vec BLOB NOT NULL, indexed_at TEXT NOT NULL)",
    );
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_kb_vectors_parent ON vectors(parent_id)");
    const dimRow = this.getMeta("dim");
    this.vecDim = dimRow ? parseInt(dimRow, 10) : null;
    return this.extension;
  }

  /** 只读打开（检索/状态用）：不建表、不探扩展、不写盘，检索走精确扫描。 */
  openReadOnly(): VecExtensionStatus {
    this.db = new DatabaseSync(this.dbPath, { readOnly: true });
    this.extension = { enabled: false, reason: "只读打开，不加载扩展（检索走精确扫描）" };
    return this.extension;
  }

  close(): void {
    try { this.db?.close(); } catch { /* ignore */ }
    this.db = null;
  }

  getMeta(key: string): string | null {
    const row = this.requireDb().prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
    return row ? row.value : null;
  }

  setMeta(key: string, value: string): void {
    this.requireDb().prepare("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  count(): number {
    const row = this.requireDb().prepare("SELECT COUNT(*) AS n FROM vectors").get() as { n: number };
    return row.n;
  }

  listRows(): { unitId: string; parentId: string | null; title: string; model: string; dim: number; textHash: string; indexedAt: string }[] {
    const rows = this.requireDb().prepare("SELECT unit_id, parent_id, title, model, dim, text_hash, indexed_at FROM vectors").all() as {
      unit_id: string; parent_id: string | null; title: string; model: string; dim: number; text_hash: string; indexed_at: string;
    }[];
    return rows.map((r) => ({
      unitId: r.unit_id, parentId: r.parent_id, title: r.title,
      model: r.model, dim: r.dim, textHash: r.text_hash, indexedAt: r.indexed_at,
    }));
  }

  getAll(): StoredKbVector[] {
    const rows = this.requireDb().prepare("SELECT unit_id, parent_id, title, model, dim, text_hash, vec, indexed_at FROM vectors").all() as {
      unit_id: string; parent_id: string | null; title: string; model: string; dim: number; text_hash: string; vec: Buffer; indexed_at: string;
    }[];
    return rows.map((r) => ({
      unitId: r.unit_id, parentId: r.parent_id, title: r.title,
      model: r.model, dim: r.dim, textHash: r.text_hash,
      vec: blobToFloatArray(r.vec), indexedAt: r.indexed_at,
    }));
  }

  /** 扩展可用时建/换 vec0 镜像表（维度变了就重建；维度没变就不动）。 */
  private ensureVecTable(dim: number): void {
    const db = this.requireDb();
    if (!this.extension.enabled) return;
    if (this.vecDim !== null && this.vecDim !== dim) {
      db.exec("DROP TABLE IF EXISTS vec_items");
      this.vecDim = null;
    }
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS vec_items USING vec0(embedding float[${dim}])`);
    this.vecDim = dim;
  }

  private rowIdOf(unitId: string): number | null {
    const row = this.requireDb().prepare("SELECT rowid AS rid FROM vectors WHERE unit_id = ?").get(unitId) as { rid: number } | undefined;
    return row ? row.rid : null;
  }

  upsert(row: { unitId: string; parentId: string | null; title: string; model: string; dim: number; textHash: string; vec: number[] }): void {
    const db = this.requireDb();
    this.ensureVecTable(row.dim);
    db.prepare(
      "INSERT INTO vectors(unit_id, parent_id, title, model, dim, text_hash, vec, indexed_at) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(unit_id) DO UPDATE SET parent_id = excluded.parent_id, title = excluded.title, " +
      "model = excluded.model, dim = excluded.dim, text_hash = excluded.text_hash, " +
      "vec = excluded.vec, indexed_at = excluded.indexed_at",
    ).run(row.unitId, row.parentId, row.title, row.model, row.dim, row.textHash, floatArrayToBlob(row.vec), new Date().toISOString());
    if (this.extension.enabled) {
      const rid = this.rowIdOf(row.unitId);
      if (rid !== null) {
        db.prepare("DELETE FROM vec_items WHERE rowid = ?").run(rid);
        db.prepare("INSERT INTO vec_items(rowid, embedding) VALUES (?, ?)").run(rid, JSON.stringify(row.vec));
      }
    }
  }

  removeByIds(ids: string[]): void {
    const db = this.requireDb();
    for (const id of ids) {
      if (this.extension.enabled) {
        const rid = this.rowIdOf(id);
        if (rid !== null) db.prepare("DELETE FROM vec_items WHERE rowid = ?").run(rid);
      }
      db.prepare("DELETE FROM vectors WHERE unit_id = ?").run(id);
    }
  }

  /** 按查询向量召回候选：扩展可用时用 vec0 取候选行（ANN），否则精确扫描。
   * 两种路返回的分数都是按 plain 表存的向量算的余弦相似度（vec0 只定
   * 候选集，不定分数），所以扩展开与不开结果一致。vec0 查询失败时
   * 回落到精确扫描，不抛错。 */
  searchCandidates(qv: number[], topK: number): { unitId: string; score: number }[] {
    const db = this.requireDb();
    const n = Math.max(topK, 0);
    if (n === 0) return [];
    if (this.extension.enabled) {
      try {
        const rows = db.prepare("SELECT rowid FROM vec_items WHERE embedding MATCH ? AND k = ? ORDER BY distance").all(JSON.stringify(qv), n) as { rowid: number }[];
        if (rows.length) {
          const all = db.prepare("SELECT rowid AS rid, unit_id, vec FROM vectors").all() as { rid: number; unit_id: string; vec: Buffer }[];
          const byRowid = new Map(all.map((r) => [r.rid, r]));
          const out: { unitId: string; score: number }[] = [];
          for (const r of rows) {
            const hit = byRowid.get(r.rowid);
            if (hit) out.push({ unitId: hit.unit_id, score: cosineSimilarity(qv, blobToFloatArray(hit.vec)) });
          }
          out.sort((a, b) => b.score - a.score);
          return out;
        }
      } catch { /* vec0 查询失败就走下面的精确扫描 */ }
    }
    const scored = this.getAll().map((r) => ({ unitId: r.unitId, score: cosineSimilarity(qv, r.vec) }));
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, n);
  }

  clear(): void {
    const db = this.requireDb();
    db.exec("DELETE FROM vectors");
    try { db.exec("DELETE FROM vec_items"); } catch { /* vec0 表不存在时忽略 */ }
    db.exec("DELETE FROM meta");
    this.vecDim = null;
  }
}

/** 第 7 批：向量检索进证据链的双通道记录（与 knowledge.ts 的
 * recordKnowledgeSearch 同款口径：有运行上下文时写该运行的 events.jsonl，
 * 否则写 evidence/knowledge-vectors/ 下的证据文件；只记元数据与计数，
 * 不记笔记正文、不记向量、不记绝对路径）。 */
export async function recordKbVectorEvent(
  home: string | undefined,
  type: "kb_vector_indexed" | "kb_vector_search",
  fields: Record<string, string | number>,
  text: string,
  runId: string | null = null,
): Promise<{ channel: "events" | "evidence" | "none"; path?: string }> {
  const h = home ?? process.env.NYRA_HOME ?? join(process.env.HOME ?? "", ".nyra");
  if (runId) {
    for (const sub of ["runs", "tasks"]) {
      const baseDir = join(h, sub);
      if (!existsSync(join(baseDir, runId))) continue;
      try {
        const { RunStore } = await import("./runs.ts");
        new RunStore(baseDir).appendEvent(runId, type, fields);
        return { channel: "events" };
      } catch { /* 该 store 写失败就试下一个；都失败再走证据文件 */ }
    }
  }
  try {
    const path = new EvidenceStore(join(h, "evidence"), "knowledge-vectors").save(
      type, `knowledge://${String(fields.base ?? "")}`, text, null,
    );
    return { channel: "evidence", path };
  } catch {
    return { channel: "none" };
  }
}

export interface KbVectorIndexResult {
  enabled: boolean;
  indexed: number;
  skipped: number;
  pruned: number;
  total: number;
  model: string;
  dim: number;
  extension: VecExtensionStatus;
}

/**
 * 给一个知识库建向量索引：评分单元（子块 + 没有子块的父块，与 BM25 同一套）
 * 逐条出向量，只对新增/内容变了/模型换了的调服务；已在库里、内容没变的跳过；
 * 库里已没有的单元清掉。Ollama 没起来时抛错（调用方如实报，不静默跳过）。
 */
export async function indexKnowledgeVectors(
  kb: KnowledgeBase,
  name: string,
  opts?: { home?: string | undefined; fetchFn?: FetchFn | undefined },
): Promise<KbVectorIndexResult> {
  const home = opts?.home ?? homeOfKb(kb);
  const cfg = loadKnowledgeVectorsConfig(home);
  if (!cfg.enabled) {
    return {
      enabled: false, indexed: 0, skipped: 0, pruned: 0, total: 0,
      model: cfg.model, dim: 0,
      extension: { enabled: false, reason: "向量检索未开启" },
    };
  }
  const units = kb.listScoringUnits(name);
  const dir = kb.dirOf(name);
  const store = new KnowledgeVectorStore(vectorsDbPath(dir), { vecExtensionPath: resolveVecExtensionPath(cfg) });
  const extension = store.open();
  try {
    const existing = new Map(store.listRows().map((r) => [r.unitId, r]));
    let dim = Number(store.getMeta("dim") ?? 0) || 0;
    const toEmbed: Note[] = [];
    let skipped = 0;
    for (const u of units) {
      const old = existing.get(u.id);
      const hash = unitTextHash(u.title ?? "", u.text ?? "");
      if (old && old.textHash === hash && old.model === cfg.model) skipped++;
      else toEmbed.push(u);
    }
    let indexed = 0;
    for (let i = 0; i < toEmbed.length; i += KB_VECTORS_BATCH_SIZE) {
      const batch = toEmbed.slice(i, i + KB_VECTORS_BATCH_SIZE);
      const vectors = await embedTexts(cfg.baseUrl, cfg.model, batch.map((u) => embedUnitText(u.title ?? "", u.text ?? "")), opts?.fetchFn);
      if (!vectors.length) break;
      if (dim === 0) dim = vectors[0]!.length;
      for (let j = 0; j < batch.length; j++) {
        const v = vectors[j];
        if (!Array.isArray(v) || v.length !== dim) {
          throw new Error(`本地向量服务返回的向量维度不一致（期望 ${dim}，实际 ${Array.isArray(v) ? v.length : "?"})`);
        }
        const u = batch[j]!;
        store.upsert({
          unitId: u.id, parentId: u.parentId ?? null, title: u.title ?? "",
          model: cfg.model, dim, textHash: unitTextHash(u.title ?? "", u.text ?? ""),
          vec: normalizeVector(v),
        });
        indexed++;
      }
    }
    const liveIds = new Set(units.map((u) => u.id));
    const stale = [...existing.keys()].filter((id) => !liveIds.has(id));
    let pruned = 0;
    if (stale.length) {
      store.removeByIds(stale);
      pruned = stale.length;
    }
    store.setMeta("model", cfg.model);
    store.setMeta("dim", String(dim));
    store.setMeta("indexed_at", new Date().toISOString());
    const result: KbVectorIndexResult = {
      enabled: true, indexed, skipped, pruned, total: units.length,
      model: cfg.model, dim, extension,
    };
    await recordKbVectorEvent(home, "kb_vector_indexed",
      { base: name, indexed, skipped, pruned, model: cfg.model },
      `知识库：${name}\n建索引：共 ${units.length} 个评分单元，新编 ${indexed} 条、跳过 ${skipped} 条、清掉 ${pruned} 条（模型 ${cfg.model}，维度 ${dim}）`);
    return result;
  } finally {
    store.close();
  }
}

export type KbVectorVia = "vector" | "bm25" | "bm25-fallback";

export interface KbVectorSearchResult {
  via: KbVectorVia;
  reason: string | null;
  results: [number, Note][];
}

/**
 * 知识库检索的完整入口：向量开着（或本次明确要求）时先走向量召回，
 * 再接现有 rerank + 父块归并管线；向量不可用时回落到现有 BM25/rerank，
 * 并在结果里写明回落原因，不假装是向量结果。向量关着时与原来完全一致。
 *
 * 向量模式的分数是余弦相似度 ×（1 + 覆盖率加成 + 标题命中加成），
 * 与 BM25 模式的分数不在同一量纲上（见 docs/knowledge-vector.md）；
 * minScore 在向量模式下按余弦相似度过滤（默认 0，只留正相似的）。
 */
export async function searchKnowledgeDetailed(
  kb: KnowledgeBase,
  name: string,
  query: string,
  opts: KnowledgeSearchOptions & { home?: string | undefined; fetchFn?: FetchFn | undefined } = {},
): Promise<KbVectorSearchResult> {
  const home = opts.home ?? homeOfKb(kb);
  const { vector: _vectorOpt, home: _homeOpt, fetchFn: _fetchOpt, ...bm25Opts } = opts;
  const queryTokens = tokenize(query || "");
  if (!queryTokens.length) return { via: "bm25", reason: null, results: [] };
  const wantVector = opts.vector === true || (opts.vector !== false && isKnowledgeVectorEnabled(home));
  if (!wantVector) {
    return { via: "bm25", reason: null, results: kb.searchWithOptions(name, query, bm25Opts) };
  }
  const cfg = loadKnowledgeVectorsConfig(home);
  const fallback = async (reason: string): Promise<KbVectorSearchResult> => {
    const results = kb.searchWithOptions(name, query, bm25Opts);
    await recordKbVectorEvent(home, "kb_vector_search",
      { base: name, via: "bm25-fallback", hits: results.length },
      `知识库：${name}\n问题：${query}\n方式：BM25（回落：${reason}）\n命中：${results.length} 条`);
    return { via: "bm25-fallback", reason, results };
  };
  // 库不存在时 dirOf 抛错，与 BM25 路径一致（不包成回落）。
  const dbPath = vectorsDbPath(kb.dirOf(name));
  if (!existsSync(dbPath)) {
    return fallback(`该库还没建向量索引，先跑：nyra kb vectors index ${name}`);
  }
  const store = new KnowledgeVectorStore(dbPath, { vecExtensionPath: resolveVecExtensionPath(cfg) });
  try {
    store.openReadOnly();
    if (store.count() === 0) {
      return fallback(`该库的向量索引是空的，先跑：nyra kb vectors index ${name}`);
    }
    const dim = Number(store.getMeta("dim") ?? 0) || 0;
    let qv: number[];
    try {
      qv = normalizeVector((await embedTexts(cfg.baseUrl, cfg.model, [query.trim()], opts.fetchFn))[0]!);
    } catch (err) {
      return fallback(`向量服务不可用：${err instanceof Error ? err.message : String(err)}`);
    }
    if (!dim || qv.length !== dim) {
      return fallback(`向量维度不一致（可能换了模型），请重建索引：nyra kb vectors index ${name}`);
    }
    const { topK, minScore, dateFrom, dateTo, rerank } = normalizeSearchOptions(opts);
    const notes = kb.listNotes(name);
    const filtered = notes.filter((n) => noteMatchesMeta(n, { source: opts.source, dateFrom, dateTo }));
    if (!filtered.length) return { via: "vector", reason: null, results: [] };
    const units = kb.scoringUnits(filtered);
    const unitIds = new Set(units.map((u) => u.id));
    const candidates = store.searchCandidates(qv, Math.max(topK * KB_VECTOR_RERANK_MULT, topK))
      // 与 BM25 一致：只留正相似的候选（余弦为 0/负数的块与查询毫不相关，不返回）。
      .filter((c) => unitIds.has(c.unitId) && c.score > 0);
    const indexById = new Map(units.map((u, i) => [u.id, i] as [string, number]));
    const scored: [number, number][] = [];
    for (const c of candidates) {
      const i = indexById.get(c.unitId);
      if (i !== undefined) scored.push([c.score, i]);
    }
    const results = kb.rankNotes(filtered, queryTokens, scored, units, { topK, minScore, rerank });
    await recordKbVectorEvent(home, "kb_vector_search",
      { base: name, via: "vector", hits: results.length },
      `知识库：${name}\n问题：${query}\n方式：向量召回\n命中：${results.length} 条`);
    return { via: "vector", reason: null, results };
  } catch (err) {
    // 向量索引本身读不出来（文件损坏等）也回落 BM25，不拦检索。
    if (err instanceof Error && err.message.includes("知识库")) throw err;
    return fallback(`向量索引读不出来：${err instanceof Error ? err.message : String(err)}`);
  } finally {
    store.close();
  }
}
