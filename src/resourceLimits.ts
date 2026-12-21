// src/resourceLimits.ts — 资源上限统一口径（54 批）：① NYRA_LIMIT_<名>
// 机主可调上限（全串解析、钳区间、写坏回默认）；② CappedText 流式
// 累积封顶；③ 审计账本分段轮转（只分段不删行，删段是机主决策）。
import { createHash } from "node:crypto";
import { renameRetryAsync, renameRetrySync } from "./leafLock.ts";
import { appendFileSync, existsSync, lstatSync, readFileSync, readdirSync, rmSync, statSync, statfsSync } from "node:fs";
import {
  access as accessAsync, appendFile as appendFileAsync, lstat as lstatAsync,
  readFile as readFileAsync, readdir as readdirAsync, rm as rmAsync, stat as statAsync, statfs as statfsAsync,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/** 机主可调上限：NYRA_LIMIT_<name> 全串整数、钳 [min,max]，未设/写坏回默认。防耗尽闸，非安全边界。 */
export function limitFromEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[`NYRA_LIMIT_${name}`];
  if (raw === undefined || raw.trim() === "") return fallback;
  if (!/^-?\d+$/.test(raw.trim())) return fallback;
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/** opt-in 上限（57 批）：未设/空白/写坏一律 null（不启用、默认不删），设了才钳 [min,max]。 */
export function optInLimitFromEnv(name: string, min: number, max: number): number | null {
  const raw = process.env[`NYRA_LIMIT_${name}`];
  if (raw === undefined || raw.trim() === "" || !/^-?\d+$/.test(raw.trim())) return null;
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value)) return null;
  return Math.min(max, Math.max(min, value));
}

/** 固定窗口速率闸（55 批）：窗口内最多 limit 次、到期整窗重置；时钟注入不断墙钟。 */
export class FixedWindowLimiter {
  private windowStartMs: number | null = null;
  private used = 0;
  constructor(
    readonly limit: number,
    readonly windowMs: number,
  ) {}
  /** 窗口内还有名额就占一个返回 true；满了返回 false（不占）。 */
  tryAcquire(nowMs: number): boolean {
    if (this.windowStartMs === null || nowMs - this.windowStartMs >= this.windowMs) {
      this.windowStartMs = nowMs;
      this.used = 0;
    }
    if (this.used >= this.limit) return false;
    this.used += 1;
    return true;
  }
  /** 本窗口已用次数（窗口已过期时为 0）。 */
  count(nowMs: number): number {
    if (this.windowStartMs === null || nowMs - this.windowStartMs >= this.windowMs) return 0;
    return this.used;
  }
  /** 距窗口重置还剩多少毫秒（未开窗/已过期为 0）；给 Retry-After 用。 */
  retryAfterMs(nowMs: number): number {
    if (this.windowStartMs === null) return 0;
    return Math.max(0, this.windowStartMs + this.windowMs - nowMs);
  }
}

/** 按键分桶固定窗口闸：键表封顶，超 maxKeys 先清过期桶、再按插入序淘汰最旧。 */
export class KeyedFixedWindowLimiter {
  private buckets = new Map<string, FixedWindowLimiter>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly maxKeys = 4096,
  ) {}
  tryAcquire(key: string, nowMs: number): boolean {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      if (this.buckets.size >= this.maxKeys) {
        for (const [k, b] of this.buckets) {
          if (b.count(nowMs) === 0) this.buckets.delete(k);
        }
        while (this.buckets.size >= this.maxKeys) {
          const oldest = this.buckets.keys().next().value;
          if (oldest === undefined) break;
          this.buckets.delete(oldest);
        }
      }
      bucket = new FixedWindowLimiter(this.limit, this.windowMs);
      this.buckets.set(key, bucket);
    }
    return bucket.tryAcquire(nowMs);
  }
}

/** 流式文本累积封顶：保留前 maxChars 字符，超限丢弃并计数，note() 给省略量。 */
export class CappedText {
  private kept = "";
  omittedChars = 0;
  totalChars = 0;
  constructor(private readonly maxChars: number) {}
  push(text: string): void {
    if (!text) return;
    this.totalChars += text.length;
    const room = this.maxChars - this.kept.length;
    if (room <= 0) {
      this.omittedChars += text.length;
      return;
    }
    if (text.length <= room) {
      this.kept += text;
    } else {
      this.kept += text.slice(0, room);
      this.omittedChars += text.length - room;
    }
  }
  text(): string {
    return this.kept;
  }
  /** 有省略时的一行说明（无省略返回空串）。 */
  note(): string {
    return this.omittedChars > 0
      ? `……（输出累积已达上限 ${this.maxChars} 字符，后续 ${this.omittedChars} 字符已丢弃；需要完整输出请重定向到文件再分段读）`
      : "";
  }
}

/** shell/子进程单流累积上限（字符）：默认 1Mi，机主可调。 */
export function shellOutputCapChars(): number {
  return limitFromEnv("SHELL_OUTPUT_CHARS", 1024 * 1024, 16 * 1024, 64 * 1024 * 1024);
}

/** inbox 未读上限（59 批）：默认 1000、钳 [10,1e7]；超限处置在 tasks.ts（明示拒绝+overflow 审计行）。 */
export function inboxUnreadMax(): number {
  return limitFromEnv("INBOX_UNREAD_MAX", 1000, 10, 10_000_000);
}

/** 锁屏审批 pending 存活上限（59 批）：默认 15 分钟、钳 [1000,7天] 同 Hub TTL；过期处置在 approval.ts。 */
export function approvalCardTtlMs(): number {
  return limitFromEnv("APPROVAL_CARD_TTL_MS", 15 * 60 * 1000, 1000, 7 * 24 * 60 * 60 * 1000);
}

/** 审计账本单段上限（字节）：默认 8MiB，机主可调。 */
export function ledgerSegmentMaxBytes(): number {
  return limitFromEnv("LEDGER_SEGMENT_BYTES", 8 * 1024 * 1024, 64 * 1024, 1024 * 1024 * 1024);
}

export interface LedgerSegmentInfo {
  segment: string;
  bytes: number;
  sha256: string;
  rotatedAt: string;
  prevManifestSha256: string | null;
}

function segmentSeq(name: string, base: string): number | null {
  // 归档段命名：<base>.<seq>（seq 从 1 起、零填充 6 位保字典序）。
  if (!name.startsWith(`${base}.`)) return null;
  const rest = name.slice(base.length + 1);
  if (!/^\d{6}$/.test(rest)) return null;
  return Number(rest);
}

/** 列出账本的归档段（按段号升序）与当前段路径。 */
export function ledgerSegmentPaths(path: string): { archived: string[]; current: string } {
  const dir = dirname(path);
  const base = basename(path);
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    names = [];
  }
  const archived = names
    .map((n) => ({ n, seq: segmentSeq(n, base) }))
    .filter((x): x is { n: string; seq: number } => x.seq !== null)
    .sort((a, b) => a.seq - b.seq)
    .map((x) => join(dir, x.n));
  return { archived, current: path };
}

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** 账本达阈值分段：当前段 rename 为 <path>.<seq>、清单追加哈希链；只分段永不删段，失败抛错不吞，并发靠 seq 探测+rename 原子性兜底。 */
export function rotateLedgerIfNeeded(path: string, maxBytes = ledgerSegmentMaxBytes()): boolean {
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    return false;
  }
  if (size < maxBytes) return false;
  const dir = dirname(path);
  const base = basename(path);
  const { archived } = ledgerSegmentPaths(path);
  let seq = archived.length === 0 ? 1 : (segmentSeq(basename(archived[archived.length - 1]!), base) ?? archived.length) + 1;
  let segmentPath = join(dir, `${base}.${String(seq).padStart(6, "0")}`);
  // 目标已被别的进程抢先占用（existsSync 后 rename 会覆盖 POSIX）：
  // 探测到空位再 rename，窗口内仍可能撞——撞上就顺延一位。
  for (let attempt = 0; attempt < 8 && existsSync(segmentPath); attempt++) {
    seq += 1;
    segmentPath = join(dir, `${base}.${String(seq).padStart(6, "0")}`);
  }
  if (existsSync(segmentPath)) return false;
  renameRetrySync(path, segmentPath);
  const manifestPath = `${path}.manifest.jsonl`;
  let prevManifestSha256: string | null = null;
  try {
    const prev = readFileSync(manifestPath, "utf-8").trimEnd().split("\n").filter(Boolean);
    const last = prev[prev.length - 1];
    if (last) prevManifestSha256 = createHash("sha256").update(last).digest("hex");
  } catch { /* 首段无清单 */ }
  const info: LedgerSegmentInfo = {
    segment: basename(segmentPath),
    bytes: statSync(segmentPath).size,
    sha256: sha256File(segmentPath),
    rotatedAt: new Date().toISOString(),
    prevManifestSha256,
  };
  appendFileSync(manifestPath, JSON.stringify(info) + "\n", { mode: 0o600 });
  return true;
}

/** 审计账本追加一行：达阈值先分段；只管轮转+追加，失败抛错不吞，fsync/权限口径归调用方。 */
export function appendLedgerLine(path: string, line: string): void {
  rotateLedgerIfNeeded(path);
  appendFileSync(path, line.endsWith("\n") ? line : line + "\n", { encoding: "utf-8", mode: 0o600 });
}

/** ledgerSegmentPaths 的 async 等价（第 95 批起导出供账本 async 面共用）。 */
export async function ledgerSegmentPathsAsync(path: string): Promise<{ archived: string[]; current: string }> {
  const dir = dirname(path);
  const base = basename(path);
  let names: string[] = [];
  try {
    names = await readdirAsync(dir);
  } catch {
    names = [];
  }
  const archived = names
    .map((n) => ({ n, seq: segmentSeq(n, base) }))
    .filter((x): x is { n: string; seq: number } => x.seq !== null)
    .sort((a, b) => a.seq - b.seq)
    .map((x) => join(dir, x.n));
  return { archived, current: path };
}

async function pathExistsAsync(path: string): Promise<boolean> {
  try {
    await accessAsync(path);
    return true;
  } catch {
    return false;
  }
}

/** rotateLedgerIfNeeded 的 async 等价（89 批）：口径同同步版，IO 走 fs/promises。 */
export async function rotateLedgerIfNeededAsync(path: string, maxBytes = ledgerSegmentMaxBytes()): Promise<boolean> {
  let size: number;
  try {
    size = (await statAsync(path)).size;
  } catch {
    return false;
  }
  if (size < maxBytes) return false;
  const dir = dirname(path);
  const base = basename(path);
  const { archived } = await ledgerSegmentPathsAsync(path);
  let seq = archived.length === 0 ? 1 : (segmentSeq(basename(archived[archived.length - 1]!), base) ?? archived.length) + 1;
  let segmentPath = join(dir, `${base}.${String(seq).padStart(6, "0")}`);
  for (let attempt = 0; attempt < 8 && (await pathExistsAsync(segmentPath)); attempt++) {
    seq += 1;
    segmentPath = join(dir, `${base}.${String(seq).padStart(6, "0")}`);
  }
  if (await pathExistsAsync(segmentPath)) return false;
  await renameRetryAsync(path, segmentPath);
  const manifestPath = `${path}.manifest.jsonl`;
  let prevManifestSha256: string | null = null;
  try {
    const prev = (await readFileAsync(manifestPath, "utf-8")).trimEnd().split("\n").filter(Boolean);
    const last = prev[prev.length - 1];
    if (last) prevManifestSha256 = createHash("sha256").update(last).digest("hex");
  } catch { /* 首段无清单 */ }
  const info: LedgerSegmentInfo = {
    segment: basename(segmentPath),
    bytes: (await statAsync(segmentPath)).size,
    sha256: createHash("sha256").update(await readFileAsync(segmentPath)).digest("hex"),
    rotatedAt: new Date().toISOString(),
    prevManifestSha256,
  };
  await appendFileAsync(manifestPath, JSON.stringify(info) + "\n", { mode: 0o600 });
  return true;
}

/** appendLedgerLine 的 async 等价（第 89 批）：轮转+追加口径同同步版。 */
export async function appendLedgerLineAsync(path: string, line: string): Promise<void> {
  await rotateLedgerIfNeededAsync(path);
  await appendFileAsync(path, line.endsWith("\n") ? line : line + "\n", { encoding: "utf-8", mode: 0o600 });
}

/** 读账本全部行（归档段按序+当前段）；清单记了但文件不在的段计入 missingSegments 不静默。 */
export function readLedgerAllLines(path: string): { lines: string[]; missingSegments: string[] } {
  const { archived, current } = ledgerSegmentPaths(path);
  const lines: string[] = [];
  for (const seg of [...archived, current]) {
    try {
      const text = readFileSync(seg, "utf-8");
      for (const line of text.split("\n")) if (line.trim()) lines.push(line);
    } catch { /* 当前段不存在=空账；归档段缺失由清单核对报 */ }
  }
  const missingSegments: string[] = [];
  try {
    const manifest = readFileSync(`${path}.manifest.jsonl`, "utf-8");
    const present = new Set(archived.map((p) => basename(p)));
    for (const line of manifest.split("\n")) {
      if (!line.trim()) continue;
      try {
        const info = JSON.parse(line) as LedgerSegmentInfo;
        if (info.segment && !present.has(info.segment)) missingSegments.push(info.segment);
      } catch { /* 清单坏行：完整性核对另行报，这里不猜 */ }
    }
  } catch { /* 无清单=从未轮转 */ }
  return { lines, missingSegments };
}

/**
 * readLedgerAllLines 的 async 等价（第 95 批）：归档段按序 + 当前段、
 * 清单缺段计入 missingSegments，口径与同步版逐字一致。
 */
export async function readLedgerAllLinesAsync(path: string): Promise<{ lines: string[]; missingSegments: string[] }> {
  const { archived, current } = await ledgerSegmentPathsAsync(path);
  const lines: string[] = [];
  for (const seg of [...archived, current]) {
    try {
      const text = await readFileAsync(seg, "utf-8");
      for (const line of text.split("\n")) if (line.trim()) lines.push(line);
    } catch { /* 当前段不存在=空账；归档段缺失由清单核对报 */ }
  }
  const missingSegments: string[] = [];
  try {
    const manifest = await readFileAsync(`${path}.manifest.jsonl`, "utf-8");
    const present = new Set(archived.map((p) => basename(p)));
    for (const line of manifest.split("\n")) {
      if (!line.trim()) continue;
      try {
        const info = JSON.parse(line) as LedgerSegmentInfo;
        if (info.segment && !present.has(info.segment)) missingSegments.push(info.segment);
      } catch { /* 清单坏行：完整性核对另行报，这里不猜 */ }
    }
  } catch { /* 无清单=从未轮转 */ }
  return { lines, missingSegments };
}

/** corrupt 清扫有界（113 批）：home 为 0 层、最深进 3 层子目录，总条目封顶，超限停扫不报错。114 批 async lstat/删除有界并发。 */
export const CORRUPT_PRUNE_MAX_DEPTH = 3;
export const CORRUPT_PRUNE_MAX_ENTRIES = 20_000;
export const CORRUPT_PRUNE_CONCURRENCY = 16;
export interface CorruptPruneOptions {
  maxDepth?: number; maxEntries?: number; concurrency?: number;
  /** 仅测试用（114 批）：victim 选定后、指纹复检前回调，模拟扫描后换版。 */
  beforeDeleteForTests?: (path: string) => void;
}
interface CorruptItem { path: string; mtimeMs: number; ino: number; size: number }
type CorruptGroups = Map<string, CorruptItem[]>;

// 分组键含所在目录：同名源在不同目录分开计 keep；.bak 只认纯数字后缀（112）。
function corruptGroupKey(dir: string, name: string): string | null {
  const bak = /^(.*)\.bak-(\d+)$/.exec(name);
  const idx = bak ? (bak[1] as string).length : name.indexOf(".corrupt-");
  return idx <= 0 ? null : `${dir}\0${name.slice(0, idx)}${bak ? ".bak" : ".corrupt"}`;
}
function corruptBounds(opts: CorruptPruneOptions): { maxDepth: number; maxEntries: number; concurrency: number } {
  const b = (v: number | undefined, d: number) =>
    v !== undefined && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : d;
  return {
    maxDepth: b(opts.maxDepth, CORRUPT_PRUNE_MAX_DEPTH),
    maxEntries: b(opts.maxEntries, CORRUPT_PRUNE_MAX_ENTRIES),
    concurrency: Math.min(64, Math.max(1, b(opts.concurrency, CORRUPT_PRUNE_CONCURRENCY))),
  };
}
function corruptVictims(groups: CorruptGroups, keepPerFile: number): CorruptItem[] {
  const out: CorruptItem[] = [];
  for (const list of groups.values()) {
    if (list.length <= keepPerFile) continue;
    list.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.path < b.path ? -1 : 1));
    out.push(...list.slice(keepPerFile));
  }
  return out;
}
// 114 删前指纹复检：仍是普通文件且 ino/mtime/size 与扫描时一致才删，
// 扫描后被换版的普通文件不删（113 残余关闭；复检→rm 极小窗口仍在）。
function corruptUnchanged(item: CorruptItem, st: { isFile(): boolean; ino: number; mtimeMs: number; size: number }): boolean {
  return st.isFile() && st.ino === item.ino && st.mtimeMs === item.mtimeMs && st.size === item.size;
}

/** corrupt 备份清扫（54/112/113/114）：同目录同源同类留最新 keepPerFile（默认 3），递归有界、不跟随软链、只删普通文件且删前指纹复检（ino/mtime/size 一致才删），条目超限未扫完目录整组不清理，失败静默不拦启动。
 * @deprecated 启动改用 pruneCorruptBackupsAsync（113）；同步版保留兼容。 */
export function pruneCorruptBackups(
  homeDir: string,
  keepPerFile = limitFromEnv("CORRUPT_BACKUPS", 3, 1, 1000),
  opts: CorruptPruneOptions = {},
): number {
  let removed = 0;
  try {
    const { maxDepth, maxEntries } = corruptBounds(opts);
    const groups: CorruptGroups = new Map();
    let seen = 0;
    const stack = [{ dir: homeDir, depth: 0 }];
    while (stack.length > 0) {
      const { dir, depth } = stack.pop() as { dir: string; depth: number };
      let names: string[];
      try { names = readdirSync(dir); } catch { continue; }
      const local: [string, CorruptItem][] = [];
      const subdirs: { dir: string; depth: number }[] = [];
      let truncated = false;
      for (const name of names) {
        if (++seen > maxEntries) { truncated = true; break; }
        const path = join(dir, name);
        let st;
        try { st = lstatSync(path); } catch { continue; }
        if (st.isDirectory()) {
          if (depth < maxDepth) subdirs.push({ dir: path, depth: depth + 1 });
        } else if (st.isFile()) {
          const key = corruptGroupKey(dir, name);
          if (key) local.push([key, { path, mtimeMs: st.mtimeMs, ino: st.ino, size: st.size }]);
        } // 软链/特殊文件：不进、不删
      }
      if (truncated) break; // 本目录未扫完：其分组不清理，后续也不再扫
      for (const [key, item] of local) {
        const list = groups.get(key) ?? [];
        list.push(item);
        groups.set(key, list);
      }
      stack.push(...subdirs);
    }
    for (const item of corruptVictims(groups, keepPerFile)) {
      try {
        opts.beforeDeleteForTests?.(item.path);
        if (!corruptUnchanged(item, lstatSync(item.path))) continue; // 换版/软链/目录不碰
        rmSync(item.path, { force: true });
        removed += 1;
      } catch { /* 单个删失败不拦 */ }
    }
  } catch { /* home 不存在等：清扫不拦启动 */ }
  return removed;
}

/** pruneCorruptBackups 的 async 等价（113 批，114 有界并发）：同口径同有界，目录内 lstat 与删除按 concurrency（默认 16）分批并行，结果与顺序版一致。 */
export async function pruneCorruptBackupsAsync(
  homeDir: string,
  keepPerFile = limitFromEnv("CORRUPT_BACKUPS", 3, 1, 1000),
  opts: CorruptPruneOptions = {},
): Promise<number> {
  let removed = 0;
  try {
    const { maxDepth, maxEntries, concurrency } = corruptBounds(opts);
    const groups: CorruptGroups = new Map();
    let seen = 0;
    const stack = [{ dir: homeDir, depth: 0 }];
    while (stack.length > 0) {
      const { dir, depth } = stack.pop() as { dir: string; depth: number };
      let names: string[];
      try { names = await readdirAsync(dir); } catch { continue; }
      // 条目超限：本目录整组不清理（同同步版），不必再 lstat。
      if (seen + names.length > maxEntries) break;
      seen += names.length;
      const local: [string, CorruptItem][] = [];
      const subdirs: { dir: string; depth: number }[] = [];
      for (let i = 0; i < names.length; i += concurrency) {
        const stats = await Promise.all(names.slice(i, i + concurrency).map(async (name) => {
          try { return await lstatAsync(join(dir, name)); } catch { return null; }
        }));
        for (let j = 0; j < stats.length; j++) {
          const st = stats[j];
          if (!st) continue;
          const name = names[i + j] as string;
          const path = join(dir, name);
          if (st.isDirectory()) {
            if (depth < maxDepth) subdirs.push({ dir: path, depth: depth + 1 });
          } else if (st.isFile()) {
            const key = corruptGroupKey(dir, name);
            if (key) local.push([key, { path, mtimeMs: st.mtimeMs, ino: st.ino, size: st.size }]);
          }
        }
      }
      for (const [key, item] of local) {
        const list = groups.get(key) ?? [];
        list.push(item);
        groups.set(key, list);
      }
      stack.push(...subdirs);
    }
    const victims = corruptVictims(groups, keepPerFile);
    for (let i = 0; i < victims.length; i += concurrency) {
      const done = await Promise.all(victims.slice(i, i + concurrency).map(async (item): Promise<number> => {
        try {
          opts.beforeDeleteForTests?.(item.path);
          if (!corruptUnchanged(item, await lstatAsync(item.path))) return 0;
          await rmAsync(item.path, { force: true });
          return 1;
        } catch { return 0; /* 单个删失败不拦 */ }
      }));
      removed += done.reduce((a, b) => a + b, 0);
    }
  } catch { /* 清扫不拦启动 */ }
  return removed;
}

/** 磁盘剩余（57 批）：statfs bavail×bsize，读不到回 null 不误拦；60 秒缓存按 home 分键。freeBytes 注入供测试。 */
const DISK_FREE_CACHE = new Map<string, { atMs: number; freeBytes: number | null; totalBytes: number | null }>();

function diskStat(home: string): { freeBytes: number | null; totalBytes: number | null } {
  const nowMs = Date.now();
  const hit = DISK_FREE_CACHE.get(home);
  if (hit && nowMs - hit.atMs < 60_000) return hit;
  let freeBytes: number | null = null;
  let totalBytes: number | null = null;
  try {
    const st = statfsSync(home);
    const free = Number(st.bavail) * Number(st.bsize);
    const total = Number(st.blocks) * Number(st.bsize);
    freeBytes = Number.isFinite(free) && free >= 0 ? free : null;
    totalBytes = Number.isFinite(total) && total > 0 ? total : null;
  } catch { /* 读不到双 null */ }
  if (DISK_FREE_CACHE.size >= 64) DISK_FREE_CACHE.clear();
  const entry = { atMs: nowMs, freeBytes, totalBytes };
  DISK_FREE_CACHE.set(home, entry);
  return entry;
}

export function diskFreeBytes(home: string, freeBytes?: number | null): number | null {
  if (freeBytes !== undefined) return freeBytes;
  return diskStat(home).freeBytes;
}

/** diskStat 的 async 等价（第 100 批）：同一 60 秒缓存、同一读不到双 null 口径。 */
async function diskStatAsync(home: string): Promise<{ freeBytes: number | null; totalBytes: number | null }> {
  const nowMs = Date.now();
  const hit = DISK_FREE_CACHE.get(home);
  if (hit && nowMs - hit.atMs < 60_000) return hit;
  let freeBytes: number | null = null;
  let totalBytes: number | null = null;
  try {
    const st = await statfsAsync(home);
    const free = Number(st.bavail) * Number(st.bsize);
    const total = Number(st.blocks) * Number(st.bsize);
    freeBytes = Number.isFinite(free) && free >= 0 ? free : null;
    totalBytes = Number.isFinite(total) && total > 0 ? total : null;
  } catch { /* 读不到双 null */ }
  if (DISK_FREE_CACHE.size >= 64) DISK_FREE_CACHE.clear();
  const entry = { atMs: nowMs, freeBytes, totalBytes };
  DISK_FREE_CACHE.set(home, entry);
  return entry;
}

/** diskFreeBytes 的 async 等价（第 100 批）：注入参原样返回、不查盘不走缓存。 */
export async function diskFreeBytesAsync(home: string, freeBytes?: number | null): Promise<number | null> {
  if (freeBytes !== undefined) return freeBytes;
  return (await diskStatAsync(home)).freeBytes;
}

/** 仅测试用：清磁盘剩余缓存（env 注入测试间互不串）。 */
export function clearDiskFreeCacheForTests(): void { DISK_FREE_CACHE.clear(); }

export interface DiskWatermark {
  ok: boolean;
  freeBytes: number | null;
  minBytes: number;
  /** 不 ok 时的用户可见说明：剩余量 + 调法。ok 时为 null。 */
  problem: string | null;
}

/** 磁盘水位（57 批）：剩余低于 NYRA_LIMIT_DISK_FREE_MIN_MB（默认 512MiB、0=禁用）即不 ok；只 gate 可选大落盘，读不到视为 ok，默认值另钳整盘 10%。 */
export function checkDiskWatermark(home: string, freeBytes?: number | null): DiskWatermark {
  const raw = process.env["NYRA_LIMIT_DISK_FREE_MIN_MB"];
  const explicit = raw !== undefined && /^-?\d+$/.test(raw.trim());
  let minMb = limitFromEnv("DISK_FREE_MIN_MB", 512, 0, 1_000_000);
  const free = diskFreeBytes(home, freeBytes);
  if (!explicit && freeBytes === undefined) {
    const total = diskStat(home).totalBytes;
    if (total !== null) minMb = Math.min(minMb, Math.floor(total / 10 / (1024 * 1024)));
  }
  const minBytes = minMb * 1024 * 1024;
  if (minMb === 0 || free === null || free >= minBytes) {
    return { ok: true, freeBytes: free, minBytes, problem: null };
  }
  const freeMb = Math.floor(free / (1024 * 1024));
  return {
    ok: false, freeBytes: free, minBytes,
    problem: `磁盘剩余空间不足：只剩约 ${freeMb} MiB，低于水位 ${minMb} MiB，已拒绝这次可选落盘（会话/记忆/审计写不受影响）。清理磁盘，或调低/禁用水位：NYRA_LIMIT_DISK_FREE_MIN_MB=<MiB 数，0 为禁用>`,
  };
}

/** checkDiskWatermark 的 async 等价（100 批）：口径/文案逐字一致，free 与 total 取同一次 diskStatAsync。 */
export async function checkDiskWatermarkAsync(home: string, freeBytes?: number | null): Promise<DiskWatermark> {
  const raw = process.env["NYRA_LIMIT_DISK_FREE_MIN_MB"];
  const explicit = raw !== undefined && /^-?\d+$/.test(raw.trim());
  let minMb = limitFromEnv("DISK_FREE_MIN_MB", 512, 0, 1_000_000);
  let free: number | null;
  if (freeBytes !== undefined) {
    free = freeBytes;
  } else {
    const stat = await diskStatAsync(home);
    free = stat.freeBytes;
    if (!explicit && stat.totalBytes !== null) {
      minMb = Math.min(minMb, Math.floor(stat.totalBytes / 10 / (1024 * 1024)));
    }
  }
  const minBytes = minMb * 1024 * 1024;
  if (minMb === 0 || free === null || free >= minBytes) {
    return { ok: true, freeBytes: free, minBytes, problem: null };
  }
  const freeMb = Math.floor(free / (1024 * 1024));
  return {
    ok: false, freeBytes: free, minBytes,
    problem: `磁盘剩余空间不足：只剩约 ${freeMb} MiB，低于水位 ${minMb} MiB，已拒绝这次可选落盘（会话/记忆/审计写不受影响）。清理磁盘，或调低/禁用水位：NYRA_LIMIT_DISK_FREE_MIN_MB=<MiB 数，0 为禁用>`,
  };
}

/**
 * 通用旧文件清扫（57 批）：match 命中的普通文件留最新 keep 个。lstat 非
 * 软链才碰、不递归、protectRecentMs（默认 1 小时）内与 protectNames 永不
 * 删、单删失败不拦。目录不存在回 0；nowMs 注入供测试。
 */
export function pruneOldestFiles(
  dir: string,
  opts: {
    keep: number;
    match: (name: string) => boolean;
    protectRecentMs?: number;
    protectNames?: ReadonlySet<string> | readonly string[];
    nowMs?: number;
  },
): number {
  const protectRecentMs = opts.protectRecentMs ?? 60 * 60 * 1000;
  const protectNames = new Set(opts.protectNames ?? []);
  const nowMs = opts.nowMs ?? Date.now();
  let names: string[];
  try { names = readdirSync(dir); } catch { return 0; }
  const files: { name: string; mtimeMs: number }[] = [];
  for (const name of names) {
    if (!opts.match(name)) continue;
    try {
      const st = lstatSync(join(dir, name));
      if (st.isSymbolicLink() || !st.isFile()) continue;
      files.push({ name, mtimeMs: st.mtimeMs });
    } catch { /* 读不到就跳过，不猜 */ }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? 1 : -1));
  let removed = 0;
  for (const old of files.slice(Math.max(0, opts.keep))) {
    if (protectNames.has(old.name)) continue;
    if (nowMs - old.mtimeMs < protectRecentMs) continue;
    try { rmSync(join(dir, old.name), { force: true }); removed += 1; } catch { /* 单删失败不拦 */ }
  }
  return removed;
}

/** voice mp3 清扫（57 批）：speak-/call-*.mp3 合计留最新 NYRA_LIMIT_VOICE_FILES 份（默认 200），protectName 点名保护刚写的那份。 */
export function pruneVoiceFiles(home: string, protectName?: string): number {
  return pruneOldestFiles(join(home, "voice"), {
    keep: limitFromEnv("VOICE_FILES", 200, 10, 100_000),
    match: (name) => /^(?:speak|call)-.*\.mp3$/.test(name),
    protectNames: protectName ? [protectName] : [],
  });
}

/** JSON 形状预检（56 批）：迭代查深度/节点数、计数即 bail，须在下游递归前跑。null=通过。 */
export function jsonShapeProblem(value: unknown, maxDepth: number, maxNodes: number): string | null {
  let nodes = 0;
  const stack: { v: unknown; depth: number }[] = [{ v: value, depth: 1 }];
  while (stack.length > 0) {
    const { v, depth } = stack.pop()!;
    nodes += 1;
    if (nodes > maxNodes) return `节点数超过上限 ${maxNodes}`;
    if (depth > maxDepth) return `嵌套深度超过上限 ${maxDepth}`;
    if (Array.isArray(v)) {
      for (const item of v) stack.push({ v: item, depth: depth + 1 });
    } else if (v !== null && typeof v === "object") {
      for (const item of Object.values(v)) stack.push({ v: item, depth: depth + 1 });
    }
  }
  return null;
}

/**
 * 正则复杂度启发式（56 批）：拒绝反向引用、嵌套量词、量词组内交替三类
 * 高危形态；会误伤个别合法 pattern，报错明示可改写。非完备 ReDoS 判定。
 */
export function regexPatternProblem(pattern: string): string | null {
  if (/\\[1-9]/.test(pattern)) return "正则含反向引用（回溯风险），请改写";
  // 扫描组栈：记录每组内是否出现量词/交替；组关闭后紧跟量词且
  // 组内有量词或交替 → 嵌套量词高危。
  const stack: { quantifier: boolean; alternation: boolean }[] = [];
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === "\\") { i += 1; continue; }
    if (inClass) { if (c === "]") inClass = false; continue; }
    if (c === "[") { inClass = true; continue; }
    if (c === "(") { stack.push({ quantifier: false, alternation: false }); continue; }
    if (c === ")") {
      const group = stack.pop();
      const next = pattern[i + 1];
      if (group && (next === "+" || next === "*" || next === "{") && (group.quantifier || group.alternation)) {
        return "正则含嵌套量词组（灾难性回溯风险，如 (a+)+），请改写";
      }
      // 组本身被量词修饰时，父组视为含量词。
      if (stack.length > 0 && (next === "+" || next === "*" || next === "{" || next === "?")) {
        stack[stack.length - 1]!.quantifier = true;
      }
      continue;
    }
    if (stack.length > 0) {
      if (c === "+" || c === "*" || c === "{") stack[stack.length - 1]!.quantifier = true;
      if (c === "|") stack[stack.length - 1]!.alternation = true;
    }
  }
  return null;
}
