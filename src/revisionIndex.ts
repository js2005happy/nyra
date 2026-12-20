// src/revisionIndex.ts — 修订账本 CAS 追加的 record-high 索引缓存（第 60 批）。
//
// memory-entries / semantic-facts 两本账的 appendRevision 此前每次
// 成功追加都在跨进程文件锁内全文件读 + 逐行 JSON.parse（只为证明
// 「不存在同 id 且 revision >= 本次」的行），账本涨到万行级时锁内
// 扫描本身成了延迟与 stale 锁回收风险。本模块进程内缓存 per-id
// record-high 链（revision 严格递增的 {revision, offset, length}，
// 不存正文），锁内先验文件签名：
// - 签名（ino/size/mtime/ctime）全等 → 直接查链；
// - 同 ino 纯增长且尾窗哈希合 → 只解析增量行入链；
// - 其余一切可疑变化（截断/rename 替换/原地改写/半行尾巴/归档段
//   存在）→ 弃缓存全量重建或回落现行全扫算法，语义逐字对齐。
// 查询等价性：现行算法裁决行 = 文件序中同 id 第一条 revision >= q
// 的行，它之前的同 id 行全 < q，故它必是 record-high；链中首个
// >= q 者即同一行（含「同号逐字相同行在更高版之前 ⇒ 幂等成功」
// 的既有顺序语义）。同号时按 offset 回读那一行做逐字等价比较。
//
// 第 61 批锁内预读：同一索引再存 per-id 当前版定位 latest（最大
// revision、同号取文件序最后一条——与两本账 get 的「按 revision
// 升序稳定排序取末条」逐字同义），仍只存 {revision, offset,
// length} 不存正文，每 id 至多一条、受 MAX_INDEX_IDS 封顶，内存
// 界与既有 record-high 链同级。readLatestRevisionRow 按 offset
// 回读那一行交调用方做各自的形状校验；候选行校验不过（更高版
// 是坏行、真当前版在更早处）/半行尾巴/归档段/符号链接/索引超
// 上限等一切不确定情形回 fallback，调用方走旧全扫，语义不变。
// 残余风险与 readCache 同级：同 size+同 mtime+同 ctime 的原地改写、
// 尾窗外深处改写后追加，理论漏检；靠 append-only 契约兜底，
// 手工改账本是机主显式动作。调用方必须已持该账本的写锁。
//
// 第 110 批：索引缓存键改 canonicalPathKey，别名/硬链接路径
// 同条目（签名校验仍兜底）。
// 第 64 批历史回读：同一索引再存 per-id 全部修订行定位 history
// （文件序，含非 record-high 与同号行——get 的修订历史要全量），
// 供 getSemanticFact 不再全文件重解析。定位条数封顶
// MAX_HISTORY_ENTRIES，超限整表弃置并标 historyComplete=false，
// 历史回读回 fallback 走旧全扫，CAS/latest 不受影响。历史回读
// 是公开读路径、不持写锁：同进程同步函数不交错，跨进程追加只
// 增长不挪旧行 offset；截断/rename 替换会在签名校验或逐行
// id/revision 复核处对不上 → fallback，语义不变。
import { createHash } from "node:crypto";
import {
  closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, readSync, readdirSync, statSync, writeSync,
} from "node:fs";
import {
  lstat as lstatAsync, mkdir as mkdirAsync, open as openAsync,
  readFile as readFileAsync, readdir as readdirAsync, stat as statAsync,
} from "node:fs/promises";
import { basename, dirname } from "node:path";
import { canonicalPathKey } from "./pathGuard.ts";

export type RevisionCasVerdict =
  | { kind: "appended" }
  | { kind: "idempotent" }
  | { kind: "conflict"; existingRevision: number };

interface ChainEntry { revision: number; offset: number; length: number }
interface LedgerIndex {
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  indexedBytes: number;
  tail: Buffer; // indexedBytes 前最后 ≤64KiB 原始字节（增量校验窗）
  byId: Map<string, ChainEntry[]>;
  latest: Map<string, ChainEntry>; // per-id 当前版定位（最大 revision、同号文件序末条）
  history: Map<string, ChainEntry[]>; // per-id 全部修订行定位（文件序，第 64 批）
  historyEntries: number;
  historyComplete: boolean; // 超封顶弃表后为 false，历史回读回落全扫
}

const TAIL_WINDOW = 64 * 1024;
const MAX_CACHED_PATHS = 64;
const MAX_INDEX_IDS = 200_000;
const MAX_HISTORY_ENTRIES = 1_000_000;
const cache = new Map<string, LedgerIndex>();

let parsedLines = 0;
/** 测试钩子：本进程索引路径累计 JSON.parse 行数（防优化悄悄退化回全扫）。 */
export function revisionIndexStatsForTests(): { parsedLines: number; cachedPaths: number } {
  return { parsedLines, cachedPaths: cache.size };
}
export function resetRevisionIndexForTests(): void {
  cache.clear();
  parsedLines = 0;
}

function tailHash(tail: Buffer): string {
  return createHash("sha256").update(tail).digest("hex");
}

/** 把 buf（文件 [baseOffset, baseOffset+buf.length) 的完整行区）逐行入链。 */
function foldLines(index: LedgerIndex, buf: Buffer, baseOffset: number): void {
  let start = 0;
  while (start < buf.length) {
    const nl = buf.indexOf(0x0a, start);
    if (nl === -1) break; // 调用方保证只喂完整行区
    const line = buf.subarray(start, nl).toString("utf-8").trim();
    if (line) {
      parsedLines += 1;
      try {
        const raw = JSON.parse(line) as { id?: unknown; revision?: unknown };
        if (typeof raw.id === "string" && typeof raw.revision === "number") {
          const entry = { revision: raw.revision, offset: baseOffset + start, length: nl - start };
          const chain = index.byId.get(raw.id);
          if (!chain) {
            index.byId.set(raw.id, [entry]);
          } else if (raw.revision > chain[chain.length - 1]!.revision) {
            chain.push(entry);
          }
          const cur = index.latest.get(raw.id);
          if (!cur || raw.revision >= cur.revision) index.latest.set(raw.id, entry);
          if (index.historyComplete) {
            if (index.historyEntries >= MAX_HISTORY_ENTRIES) {
              index.history.clear();
              index.historyComplete = false;
            } else {
              const rows = index.history.get(raw.id);
              if (rows) rows.push(entry); else index.history.set(raw.id, [entry]);
              index.historyEntries += 1;
            }
          }
        }
      } catch { /* 坏行跳过，与现行全扫口径一致 */ }
    }
    start = nl + 1;
  }
}

function hasArchiveSegments(path: string): boolean {
  try {
    const base = basename(path);
    return readdirSync(dirname(path)).some((n) => new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.\\d{6}$`).test(n));
  } catch {
    return false;
  }
}

/** 现行全扫算法（回落路径）：只裁决不追加，返回裁决行信息。 */
function fullScanVerdict(
  path: string, rev: { id: string; revision: number },
): { kind: "append" } | { kind: "idempotent" } | { kind: "conflict"; existingRevision: number } {
  if (!existsSync(path)) return { kind: "append" };
  for (const line of readFileSync(path, "utf-8").split("\n")) {
    if (!line.trim()) continue;
    parsedLines += 1;
    try {
      const raw = JSON.parse(line) as { id?: unknown; revision?: unknown };
      if (raw.id !== rev.id || typeof raw.revision !== "number") continue;
      if (raw.revision === rev.revision) {
        return JSON.stringify(raw) === JSON.stringify(rev)
          ? { kind: "idempotent" }
          : { kind: "conflict", existingRevision: raw.revision };
      }
      if (raw.revision > rev.revision) return { kind: "conflict", existingRevision: raw.revision };
    } catch { continue; }
  }
  return { kind: "append" };
}

function readRange(path: string, offset: number, length: number): Buffer {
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

/**
 * 取与文件现状对齐的索引：签名全等直用、同 ino 纯增长只解析增量、
 * 其余全量重建。文件不存在/有归档段/半行尾巴/id 数超上限时回
 * null（调用方回落全扫）；IO 错误照旧抛出，由调用方按各自口径
 * 处理（CAS 追加转 null 显式失败、预读回落旧全扫复现错误形态）。
 * 调用方须已持账本写锁，且已排除符号链接账本。
 */
function ensureIndex(path: string): LedgerIndex | null {
  if (!existsSync(path) || hasArchiveSegments(path)) {
    cache.delete(canonicalPathKey(path)); // 账本消失/出现归档段：旧索引不再代表文件事实
    return null;
  }
  let index: LedgerIndex | null = null;
  const st = statSync(path);
  const cached = cache.get(canonicalPathKey(path));
  if (cached && cached.ino === st.ino && cached.size === st.size
    && cached.mtimeMs === st.mtimeMs && cached.ctimeMs === st.ctimeMs) {
    index = cached;
  } else if (cached && cached.ino === st.ino && st.size > cached.size
    && cached.indexedBytes === cached.size) {
    // 纯增长：验尾窗未变后只解析增量。
    const windowStart = cached.indexedBytes - cached.tail.length;
    const windowNow = readRange(path, windowStart, cached.tail.length);
    if (tailHash(windowNow) === tailHash(cached.tail)) {
      const delta = readRange(path, cached.indexedBytes, st.size - cached.indexedBytes);
      if (delta.length === st.size - cached.indexedBytes
        && (delta.length === 0 || delta[delta.length - 1] === 0x0a)) {
        foldLines(cached, delta, cached.indexedBytes);
        cached.indexedBytes = st.size;
        cached.size = st.size;
        cached.mtimeMs = st.mtimeMs;
        cached.ctimeMs = st.ctimeMs;
        cached.tail = Buffer.concat([cached.tail, delta]).subarray(-TAIL_WINDOW);
        index = cached;
      }
    }
    if (!index) cache.delete(canonicalPathKey(path));
  } else if (cached) {
    cache.delete(canonicalPathKey(path));
  }
  if (!index) {
    // 全量重建（冷启动/可疑变化）。半行尾巴不建索引、回落全扫：
    // 现行行为新行与半行粘连成坏行，索引记账会与文件事实分叉。
    const buf = readFileSync(path);
    if (buf.length === st.size && (buf.length === 0 || buf[buf.length - 1] === 0x0a)) {
      index = {
        ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs,
        indexedBytes: buf.length, tail: buf.subarray(-TAIL_WINDOW),
        byId: new Map(), latest: new Map(),
        history: new Map(), historyEntries: 0, historyComplete: true,
      };
      foldLines(index, buf, 0);
      if (index.byId.size > MAX_INDEX_IDS) index = null;
      else {
        if (cache.size >= MAX_CACHED_PATHS) cache.delete(cache.keys().next().value!);
        cache.set(canonicalPathKey(path), index);
      }
    }
  }
  return index;
}

export type LatestRevisionRow =
  | { kind: "row"; revision: number; raw: unknown }
  | { kind: "none" }
  | { kind: "fallback" };

/**
 * 锁内预读某 id 的当前版行（最大 revision、同号文件序末条，与
 * 两本账 get 取末条同义）。调用方须已持账本写锁。
 * - row：按定位回读解析出的原始行，形状校验归调用方；校验不过
 *   说明更高版是坏行、真当前版在更早处，调用方须回落旧全扫。
 * - none：索引确证账本里没有该 id（或账本不存在）。
 * - fallback：符号链接/归档段/半行尾巴/超上限/IO 错误等一切
 *   不确定情形，调用方走旧全扫复现原语义与错误形态。
 */
export function readLatestRevisionRow(path: string, id: string): LatestRevisionRow {
  try {
    if (!existsSync(path)) {
      cache.delete(canonicalPathKey(path));
      return { kind: "none" };
    }
    if (lstatSync(path).isSymbolicLink()) {
      cache.delete(canonicalPathKey(path));
      return { kind: "fallback" };
    }
    const index = ensureIndex(path);
    if (!index) return { kind: "fallback" };
    const entry = index.latest.get(id);
    if (!entry) return { kind: "none" };
    const buf = readRange(path, entry.offset, entry.length);
    if (buf.length !== entry.length) return { kind: "fallback" };
    parsedLines += 1;
    const raw = JSON.parse(buf.toString("utf-8")) as { id?: unknown; revision?: unknown };
    if (!raw || typeof raw !== "object" || raw.id !== id || raw.revision !== entry.revision) {
      return { kind: "fallback" };
    }
    return { kind: "row", revision: entry.revision, raw };
  } catch {
    return { kind: "fallback" };
  }
}

export type RevisionHistoryRows =
  | { kind: "rows"; raws: unknown[] }
  | { kind: "none" }
  | { kind: "fallback" };

/**
 * 回读某 id 的全部修订行（文件序，含同号与非 record-high 行，
 * 第 64 批）。公开读路径、不要求持锁（见文件头口径）。
 * - rows：按定位逐行回读解析出的原始行，形状校验归调用方
 *   （坏形状行由调用方与旧全扫同口径过滤）。
 * - none：索引确证账本里没有该 id（或账本不存在）。
 * - fallback：符号链接/归档段/半行尾巴/历史表超封顶/逐行复核
 *   对不上/IO 错误等一切不确定情形，调用方走旧全扫。
 */
export function readRevisionHistoryRows(path: string, id: string): RevisionHistoryRows {
  try {
    if (!existsSync(path)) {
      cache.delete(canonicalPathKey(path));
      return { kind: "none" };
    }
    if (lstatSync(path).isSymbolicLink()) {
      cache.delete(canonicalPathKey(path));
      return { kind: "fallback" };
    }
    const index = ensureIndex(path);
    if (!index || !index.historyComplete) return { kind: "fallback" };
    const rows = index.history.get(id);
    if (!rows || rows.length === 0) return { kind: "none" };
    const raws: unknown[] = [];
    for (const entry of rows) {
      const buf = readRange(path, entry.offset, entry.length);
      if (buf.length !== entry.length) return { kind: "fallback" };
      parsedLines += 1;
      const raw = JSON.parse(buf.toString("utf-8")) as { id?: unknown; revision?: unknown };
      if (!raw || typeof raw !== "object" || raw.id !== id || raw.revision !== entry.revision) {
        return { kind: "fallback" };
      }
      raws.push(raw);
    }
    return { kind: "rows", raws };
  } catch {
    return { kind: "fallback" };
  }
}

/**
 * CAS 追加一行修订。调用方须已持账本写锁。
 * 返回 null = IO 失败/符号链接账本（与旧口径一致，调用方显式失败）；
 * conflict 带已有 revision 号供报错文案。
 */
export function appendRevisionCas(
  path: string, rev: { id: string; revision: number },
): RevisionCasVerdict | null {
  try {
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(path) && lstatSync(path).isSymbolicLink()) {
      cache.delete(canonicalPathKey(path));
      return null;
    }

    let verdict: ReturnType<typeof fullScanVerdict> | null = null;
    const index = ensureIndex(path);

    if (index) {
      const chain = index.byId.get(rev.id) ?? [];
      const hit = chain.find((e) => e.revision >= rev.revision);
      if (!hit) verdict = { kind: "append" };
      else if (hit.revision > rev.revision) verdict = { kind: "conflict", existingRevision: hit.revision };
      else {
        const line = readRange(path, hit.offset, hit.length).toString("utf-8");
        parsedLines += 1;
        let same = false;
        try { same = JSON.stringify(JSON.parse(line)) === JSON.stringify(rev); } catch { same = false; }
        verdict = same ? { kind: "idempotent" } : { kind: "conflict", existingRevision: hit.revision };
      }
    } else {
      verdict = fullScanVerdict(path, rev);
    }
    if (verdict.kind !== "append") return verdict;

    const lineBuf = Buffer.from(JSON.stringify(rev) + "\n", "utf-8");
    const fd = openSync(path, "a", 0o600);
    try {
      let done = 0;
      while (done < lineBuf.length) done += writeSync(fd, lineBuf, done, lineBuf.length - done);
      fsyncSync(fd);
    } catch (err) {
      cache.delete(canonicalPathKey(path)); // 写一半失败：文件事实不明，弃索引
      throw err;
    } finally {
      closeSync(fd);
    }
    if (index) {
      const chain = index.byId.get(rev.id);
      const entry = { revision: rev.revision, offset: index.indexedBytes, length: lineBuf.length - 1 };
      if (chain) chain.push(entry); else index.byId.set(rev.id, [entry]);
      // CAS 已确证无同 id 且 revision >= 本次的行，本行即新当前版。
      index.latest.set(rev.id, entry);
      if (index.historyComplete) {
        if (index.historyEntries >= MAX_HISTORY_ENTRIES) {
          index.history.clear();
          index.historyComplete = false;
        } else {
          const rows = index.history.get(rev.id);
          if (rows) rows.push(entry); else index.history.set(rev.id, [entry]);
          index.historyEntries += 1;
        }
      }
      index.indexedBytes += lineBuf.length;
      index.tail = Buffer.concat([index.tail, lineBuf]).subarray(-TAIL_WINDOW);
      const st = statSync(path);
      index.ino = st.ino; index.size = st.size; index.mtimeMs = st.mtimeMs; index.ctimeMs = st.ctimeMs;
      if (index.size !== index.indexedBytes) cache.delete(canonicalPathKey(path)); // 有不走锁的写者抢写
    }
    return { kind: "appended" };
  } catch {
    return null;
  }
}

// 95 async 双生：口径与同步版逐字一致，缓存共用；async 按路径
// 串行，await 后折入缓存前同 tick 复核，防增量折两次。109 别名同链。

const asyncIndexChains = new Map<string, Promise<unknown>>();

function withAsyncIndexChain<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const key = canonicalPathKey(path);
  const prev = asyncIndexChains.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.then(() => undefined, () => undefined);
  asyncIndexChains.set(key, tail);
  void tail.then(() => {
    if (asyncIndexChains.get(key) === tail) asyncIndexChains.delete(key);
  });
  return run;
}

async function hasArchiveSegmentsAsync(path: string): Promise<boolean> {
  try {
    const base = basename(path);
    return (await readdirAsync(dirname(path))).some((n) => new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.\\d{6}$`).test(n));
  } catch {
    return false;
  }
}

async function readRangeAsync(path: string, offset: number, length: number): Promise<Buffer> {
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

async function fullScanVerdictAsync(
  path: string, rev: { id: string; revision: number },
): Promise<{ kind: "append" } | { kind: "idempotent" } | { kind: "conflict"; existingRevision: number }> {
  let text: string;
  try {
    text = await readFileAsync(path, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { kind: "append" };
    throw err;
  }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    parsedLines += 1;
    try {
      const raw = JSON.parse(line) as { id?: unknown; revision?: unknown };
      if (raw.id !== rev.id || typeof raw.revision !== "number") continue;
      if (raw.revision === rev.revision) {
        return JSON.stringify(raw) === JSON.stringify(rev)
          ? { kind: "idempotent" }
          : { kind: "conflict", existingRevision: raw.revision };
      }
      if (raw.revision > rev.revision) return { kind: "conflict", existingRevision: raw.revision };
    } catch { continue; }
  }
  return { kind: "append" };
}

/** ensureIndex 的 async 等价（第 95 批）：签名/增量/重建/回落口径一致。 */
async function ensureIndexAsync(path: string): Promise<LedgerIndex | null> {
  for (let round = 0; round < 4; round++) {
    let st: Awaited<ReturnType<typeof statAsync>>;
    try {
      st = await statAsync(path);
    } catch {
      cache.delete(canonicalPathKey(path));
      return null;
    }
    if (await hasArchiveSegmentsAsync(path)) {
      cache.delete(canonicalPathKey(path));
      return null;
    }
    const cached = cache.get(canonicalPathKey(path));
    if (cached && cached.ino === st.ino && cached.size === st.size
      && cached.mtimeMs === st.mtimeMs && cached.ctimeMs === st.ctimeMs) {
      return cached;
    }
    if (cached && cached.ino === st.ino && st.size > cached.size
      && cached.indexedBytes === cached.size) {
      const windowStart = cached.indexedBytes - cached.tail.length;
      const windowNow = await readRangeAsync(path, windowStart, cached.tail.length);
      if (tailHash(windowNow) === tailHash(cached.tail)) {
        const delta = await readRangeAsync(path, cached.indexedBytes, st.size - cached.indexedBytes);
        // await 期间同步路径可能已推进同一缓存：复核不过重走对齐。
        if (cache.get(canonicalPathKey(path)) !== cached || cached.indexedBytes !== st.size - delta.length) continue;
        if (delta.length === st.size - cached.indexedBytes
          && (delta.length === 0 || delta[delta.length - 1] === 0x0a)) {
          foldLines(cached, delta, cached.indexedBytes);
          cached.indexedBytes = st.size;
          cached.size = st.size;
          cached.mtimeMs = st.mtimeMs;
          cached.ctimeMs = st.ctimeMs;
          cached.tail = Buffer.concat([cached.tail, delta]).subarray(-TAIL_WINDOW);
          return cached;
        }
      }
      if (cache.get(canonicalPathKey(path)) === cached) cache.delete(canonicalPathKey(path));
      continue;
    }
    if (cached && cache.get(canonicalPathKey(path)) === cached) cache.delete(canonicalPathKey(path));
    const buf = await readFileAsync(path);
    // 读期间同步路径已建好对齐索引就用它的，不覆盖。
    const nowCached = cache.get(canonicalPathKey(path));
    if (nowCached && nowCached.ino === st.ino && nowCached.size === st.size
      && nowCached.mtimeMs === st.mtimeMs && nowCached.ctimeMs === st.ctimeMs) {
      return nowCached;
    }
    if (buf.length === st.size && (buf.length === 0 || buf[buf.length - 1] === 0x0a)) {
      const index: LedgerIndex = {
        ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs,
        indexedBytes: buf.length, tail: buf.subarray(-TAIL_WINDOW),
        byId: new Map(), latest: new Map(),
        history: new Map(), historyEntries: 0, historyComplete: true,
      };
      foldLines(index, buf, 0);
      if (index.byId.size > MAX_INDEX_IDS) return null;
      if (cache.size >= MAX_CACHED_PATHS && !cache.has(canonicalPathKey(path))) cache.delete(cache.keys().next().value!);
      cache.set(canonicalPathKey(path), index);
      return index;
    }
    return null;
  }
  return null;
}

/** readLatestRevisionRow 的 async 等价（第 95 批）：row/none/fallback 口径一致。 */
export function readLatestRevisionRowAsync(path: string, id: string): Promise<LatestRevisionRow> {
  return withAsyncIndexChain(path, async (): Promise<LatestRevisionRow> => {
    try {
      try {
        if ((await lstatAsync(path)).isSymbolicLink()) {
          cache.delete(canonicalPathKey(path));
          return { kind: "fallback" };
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
          cache.delete(canonicalPathKey(path));
          return { kind: "none" };
        }
        throw err;
      }
      const index = await ensureIndexAsync(path);
      if (!index) return { kind: "fallback" };
      const entry = index.latest.get(id);
      if (!entry) return { kind: "none" };
      const buf = await readRangeAsync(path, entry.offset, entry.length);
      if (buf.length !== entry.length) return { kind: "fallback" };
      parsedLines += 1;
      const raw = JSON.parse(buf.toString("utf-8")) as { id?: unknown; revision?: unknown };
      if (!raw || typeof raw !== "object" || raw.id !== id || raw.revision !== entry.revision) {
        return { kind: "fallback" };
      }
      return { kind: "row", revision: entry.revision, raw };
    } catch {
      return { kind: "fallback" };
    }
  });
}

/**
 * appendRevisionCas 的 async 等价（第 95 批）：裁决/幂等/冲突/符号链接
 * 回 null/追加后 fsync 口径与同步版逐字一致。调用方须已持账本写锁。
 */
export function appendRevisionCasAsync(
  path: string, rev: { id: string; revision: number },
): Promise<RevisionCasVerdict | null> {
  return withAsyncIndexChain(path, async (): Promise<RevisionCasVerdict | null> => {
    try {
      await mkdirAsync(dirname(path), { recursive: true });
      try {
        if ((await lstatAsync(path)).isSymbolicLink()) {
          cache.delete(canonicalPathKey(path));
          return null;
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
      }
      let verdict: Awaited<ReturnType<typeof fullScanVerdictAsync>> | null = null;
      const index = await ensureIndexAsync(path);
      if (index) {
        const chain = index.byId.get(rev.id) ?? [];
        const hit = chain.find((e) => e.revision >= rev.revision);
        if (!hit) verdict = { kind: "append" };
        else if (hit.revision > rev.revision) verdict = { kind: "conflict", existingRevision: hit.revision };
        else {
          const line = (await readRangeAsync(path, hit.offset, hit.length)).toString("utf-8");
          parsedLines += 1;
          let same = false;
          try { same = JSON.stringify(JSON.parse(line)) === JSON.stringify(rev); } catch { same = false; }
          verdict = same ? { kind: "idempotent" } : { kind: "conflict", existingRevision: hit.revision };
        }
      } else {
        verdict = await fullScanVerdictAsync(path, rev);
      }
      if (verdict.kind !== "append") return verdict;
      const lineBuf = Buffer.from(JSON.stringify(rev) + "\n", "utf-8");
      const fh = await openAsync(path, "a", 0o600);
      try {
        let done = 0;
        while (done < lineBuf.length) {
          const { bytesWritten } = await fh.write(lineBuf, done, lineBuf.length - done);
          done += bytesWritten;
        }
        await fh.sync();
      } catch (err) {
        cache.delete(canonicalPathKey(path));
        throw err;
      } finally {
        await fh.close();
      }
      if (index) {
        if (cache.get(canonicalPathKey(path)) !== index) {
          // await 期间缓存已被同步路径换掉：弃置对齐，下次重建。
          cache.delete(canonicalPathKey(path));
        } else {
          const chain = index.byId.get(rev.id);
          const entry = { revision: rev.revision, offset: index.indexedBytes, length: lineBuf.length - 1 };
          if (chain) chain.push(entry); else index.byId.set(rev.id, [entry]);
          index.latest.set(rev.id, entry);
          if (index.historyComplete) {
            if (index.historyEntries >= MAX_HISTORY_ENTRIES) {
              index.history.clear();
              index.historyComplete = false;
            } else {
              const rows = index.history.get(rev.id);
              if (rows) rows.push(entry); else index.history.set(rev.id, [entry]);
              index.historyEntries += 1;
            }
          }
          index.indexedBytes += lineBuf.length;
          index.tail = Buffer.concat([index.tail, lineBuf]).subarray(-TAIL_WINDOW);
          const st = await statAsync(path);
          index.ino = st.ino; index.size = st.size; index.mtimeMs = st.mtimeMs; index.ctimeMs = st.ctimeMs;
          if (index.size !== index.indexedBytes) cache.delete(canonicalPathKey(path));
        }
      }
      return { kind: "appended" };
    } catch {
      return null;
    }
  });
}
