// src/unifiedIndex.ts — 跨源统一索引（第 142 批，叶模块，只引 bm25 与
// node 内置）。文件/邮件/聊天/文档四类条目规范化进同一索引：增量更新
// （内容哈希判变、整源快照删缺失）、来源权限标记（private/team/public
// + owner/allowed，检索按 principal 过滤、fail-closed）、检索结果带
// 引用溯源（来源/定位/作者/更新时间/哈希/修订号/片段）。
// 不真接云盘/邮箱/聊天账号——条目由调用方喂入；不做向量检索，
// 排序走既有 BM25（bm25.ts 同一套公式）。

import { createHash } from "node:crypto";
import { scoreBm25, tokenize } from "./bm25.ts";

export const INDEX_SOURCE_KINDS = ["file", "mail", "chat", "doc"] as const;
export type IndexSourceKind = (typeof INDEX_SOURCE_KINDS)[number];
export type IndexVisibility = "private" | "team" | "public";

export const MAX_INDEX_ENTRIES = 10_000;
export const MAX_ENTRY_BODY_CHARS = 200_000;
export const MAX_ENTRY_TITLE_CHARS = 500;

export class UnifiedIndexError extends Error {}

export interface IndexEntryInput {
  kind: IndexSourceKind;
  /** 来源内稳定 id（文件路径、邮件 message-id、聊天消息 id、文档 id）。 */
  sourceId: string;
  title: string;
  body: string;
  /** 定位：路径 / 邮箱文件夹+id / 会话+消息 / 文档链接，引用溯源用。 */
  locator: string;
  author?: string | undefined;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
  visibility?: IndexVisibility;
  owner?: string | undefined;
  allowed?: string[];
  tags?: string[];
}

export interface IndexEntry {
  id: string;
  kind: IndexSourceKind;
  sourceId: string;
  title: string;
  body: string;
  bodyTruncated: boolean;
  locator: string;
  author: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  visibility: IndexVisibility;
  owner: string | null;
  allowed: string[];
  tags: string[];
  contentHash: string;
  revision: number;
  indexedAt: string;
}

export interface IndexDeltaResult {
  added: number;
  updated: number;
  unchanged: number;
  deleted: number;
}

export interface IndexSearchHit {
  entryId: string;
  kind: IndexSourceKind;
  title: string;
  locator: string;
  author: string | null;
  updatedAt: string | null;
  visibility: IndexVisibility;
  contentHash: string;
  revision: number;
  score: number;
  snippet: string;
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function checkTime(value: string | undefined, field: string): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
    throw new UnifiedIndexError(`${field} 不是合法时间: ${String(value)}`);
  }
  return new Date(value).toISOString();
}

export function normalizeIndexEntry(
  input: IndexEntryInput,
  now: string,
  revision: number,
): IndexEntry {
  if (!INDEX_SOURCE_KINDS.includes(input.kind)) {
    throw new UnifiedIndexError(`未知来源类型: ${String(input.kind)}`);
  }
  const sourceId = (input.sourceId ?? "").trim();
  if (!sourceId) throw new UnifiedIndexError("sourceId 不能为空");
  if (sourceId.length > 500) throw new UnifiedIndexError("sourceId 过长");
  const title = (input.title ?? "").trim().slice(0, MAX_ENTRY_TITLE_CHARS);
  if (!title) throw new UnifiedIndexError("title 不能为空");
  const locator = (input.locator ?? "").trim();
  if (!locator) throw new UnifiedIndexError("locator 不能为空（引用溯源需要定位）");
  const rawBody = input.body ?? "";
  const bodyTruncated = rawBody.length > MAX_ENTRY_BODY_CHARS;
  const body = bodyTruncated ? rawBody.slice(0, MAX_ENTRY_BODY_CHARS) : rawBody;
  const visibility = input.visibility ?? "private";
  if (!["private", "team", "public"].includes(visibility)) {
    throw new UnifiedIndexError(`未知 visibility: ${String(visibility)}`);
  }
  const owner = input.owner?.trim() || null;
  if (visibility === "private" && !owner) {
    throw new UnifiedIndexError("private 条目必须标 owner（否则无人可见、疑似漏标权限）");
  }
  const allowed = [...new Set((input.allowed ?? []).map((a) => a.trim()).filter(Boolean))];
  const tags = [...new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean))].slice(0, 50);
  return {
    id: `${input.kind}:${sourceId}`,
    kind: input.kind,
    sourceId,
    title,
    body,
    bodyTruncated,
    locator,
    author: input.author?.trim() || null,
    createdAt: checkTime(input.createdAt, "createdAt"),
    updatedAt: checkTime(input.updatedAt, "updatedAt"),
    visibility,
    owner,
    allowed,
    tags,
    contentHash: sha256(`${title}\n${body}`),
    revision,
    indexedAt: now,
  };
}

function visibleTo(entry: IndexEntry, principal: string | undefined): boolean {
  if (entry.visibility === "public") return true;
  if (!principal) return false;
  if (entry.visibility === "team") return true;
  return entry.owner === principal || entry.allowed.includes(principal);
}

function snippetFor(entry: IndexEntry, queryTokens: string[]): string {
  const body = entry.body;
  const lower = body.toLowerCase();
  let at = -1;
  for (const token of queryTokens) {
    const i = lower.indexOf(token);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at < 0) return body.slice(0, 160);
  const start = Math.max(0, at - 60);
  const end = Math.min(body.length, at + 100);
  return `${start > 0 ? "…" : ""}${body.slice(start, end)}${end < body.length ? "…" : ""}`;
}

export class UnifiedIndex {
  private entries = new Map<string, IndexEntry>();
  private cursors = new Map<IndexSourceKind, string>();

  constructor(private nowFn: () => string = () => new Date().toISOString()) {}

  get size(): number {
    return this.entries.size;
  }

  get(id: string): IndexEntry | null {
    return this.entries.get(id) ?? null;
  }

  cursor(kind: IndexSourceKind): string | null {
    return this.cursors.get(kind) ?? null;
  }

  /** 增量喂入：同 id 内容哈希不变 = unchanged（不涨修订号）；
   * 变了 = updated（修订号 +1）；新 id = added。 */
  upsert(inputs: IndexEntryInput[]): IndexDeltaResult {
    const result: IndexDeltaResult = { added: 0, updated: 0, unchanged: 0, deleted: 0 };
    const now = this.nowFn();
    for (const input of inputs) {
      const id = `${input.kind}:${(input.sourceId ?? "").trim()}`;
      const existing = this.entries.get(id);
      const next = normalizeIndexEntry(input, now, existing ? existing.revision : 1);
      if (!existing) {
        if (this.entries.size >= MAX_INDEX_ENTRIES) {
          throw new UnifiedIndexError(`索引条目上限 ${MAX_INDEX_ENTRIES}，拒绝继续写入`);
        }
        this.entries.set(id, next);
        result.added++;
      } else if (
        existing.contentHash === next.contentHash &&
        existing.visibility === next.visibility &&
        existing.owner === next.owner &&
        existing.allowed.join("\n") === next.allowed.join("\n")
      ) {
        result.unchanged++;
      } else {
        next.revision = existing.revision + 1;
        this.entries.set(id, next);
        result.updated++;
      }
    }
    return result;
  }

  remove(ids: string[]): number {
    let deleted = 0;
    for (const id of ids) if (this.entries.delete(id)) deleted++;
    return deleted;
  }

  /** 整源同步：full=true 时该来源快照里没有的旧条目删除（源端已删）；
   * cursor 只进不退（字典序比较，调用方给单调游标如时间戳/序号）。 */
  syncSource(
    kind: IndexSourceKind,
    inputs: IndexEntryInput[],
    opts: { full?: boolean; cursor?: string } = {},
  ): IndexDeltaResult {
    for (const input of inputs) {
      if (input.kind !== kind) {
        throw new UnifiedIndexError(`syncSource(${kind}) 混入 ${input.kind} 条目`);
      }
    }
    if (opts.cursor !== undefined) {
      const prev = this.cursors.get(kind);
      if (prev !== undefined && opts.cursor < prev) {
        throw new UnifiedIndexError(`cursor 回退: ${opts.cursor} < ${prev}`);
      }
    }
    const result = this.upsert(inputs);
    if (opts.full) {
      const keep = new Set(inputs.map((i) => `${kind}:${i.sourceId.trim()}`));
      for (const entry of [...this.entries.values()]) {
        if (entry.kind === kind && !keep.has(entry.id)) {
          this.entries.delete(entry.id);
          result.deleted++;
        }
      }
    }
    if (opts.cursor !== undefined) this.cursors.set(kind, opts.cursor);
    return result;
  }

  search(
    query: string,
    opts: {
      principal?: string;
      kinds?: IndexSourceKind[];
      tags?: string[];
      since?: string;
      until?: string;
      limit?: number;
    } = {},
  ): IndexSearchHit[] {
    const queryTokens = tokenize(query);
    if (!queryTokens.length) return [];
    const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
    const since = opts.since ? checkTime(opts.since, "since") : null;
    const until = opts.until ? checkTime(opts.until, "until") : null;
    const pool = [...this.entries.values()].filter((e) => {
      if (!visibleTo(e, opts.principal)) return false;
      if (opts.kinds && !opts.kinds.includes(e.kind)) return false;
      if (opts.tags?.length && !opts.tags.every((t) => e.tags.includes(t))) return false;
      const at = e.updatedAt ?? e.createdAt;
      if (since && (!at || at < since)) return false;
      if (until && (!at || at > until)) return false;
      return true;
    });
    // 标题词重复一遍进文档词表 = 标题命中加权（BM25 公式不变）。
    const docTokens = pool.map((e) => [...tokenize(e.title), ...tokenize(e.title), ...tokenize(e.body)]);
    return scoreBm25(queryTokens, docTokens, limit).map(([score, i]) => {
      const e = pool[i]!;
      return {
        entryId: e.id,
        kind: e.kind,
        title: e.title,
        locator: e.locator,
        author: e.author,
        updatedAt: e.updatedAt,
        visibility: e.visibility,
        contentHash: e.contentHash,
        revision: e.revision,
        score,
        snippet: snippetFor(e, queryTokens),
      };
    });
  }

  stats(): Record<IndexSourceKind, number> & { total: number } {
    const out = { file: 0, mail: 0, chat: 0, doc: 0, total: this.entries.size };
    for (const e of this.entries.values()) out[e.kind]++;
    return out;
  }

  toState(): { version: 1; entries: IndexEntry[]; cursors: Record<string, string> } {
    return {
      version: 1,
      entries: [...this.entries.values()],
      cursors: Object.fromEntries(this.cursors),
    };
  }

  static fromState(state: unknown, nowFn?: () => string): UnifiedIndex {
    const s = state as { version?: unknown; entries?: unknown; cursors?: unknown };
    if (!s || s.version !== 1 || !Array.isArray(s.entries)) {
      throw new UnifiedIndexError("索引状态形状不对或版本不支持");
    }
    if (s.entries.length > MAX_INDEX_ENTRIES) {
      throw new UnifiedIndexError(`索引状态条目超上限 ${MAX_INDEX_ENTRIES}`);
    }
    const index = new UnifiedIndex(nowFn);
    for (const raw of s.entries as IndexEntry[]) {
      const entry = normalizeIndexEntry(
        {
          kind: raw.kind, sourceId: raw.sourceId, title: raw.title, body: raw.body,
          locator: raw.locator, author: raw.author ?? undefined,
          createdAt: raw.createdAt ?? undefined, updatedAt: raw.updatedAt ?? undefined,
          visibility: raw.visibility, owner: raw.owner ?? undefined,
          allowed: raw.allowed, tags: raw.tags,
        },
        raw.indexedAt,
        raw.revision,
      );
      if (entry.contentHash !== raw.contentHash) {
        throw new UnifiedIndexError(`条目 ${raw.id} 内容哈希对不上，状态已损坏或被改`);
      }
      if (index.entries.has(entry.id)) {
        throw new UnifiedIndexError(`条目 id 重复: ${entry.id}`);
      }
      index.entries.set(entry.id, entry);
    }
    if (s.cursors && typeof s.cursors === "object") {
      for (const [kind, cursor] of Object.entries(s.cursors as Record<string, unknown>)) {
        if (INDEX_SOURCE_KINDS.includes(kind as IndexSourceKind) && typeof cursor === "string") {
          index.cursors.set(kind as IndexSourceKind, cursor);
        }
      }
    }
    return index;
  }
}
