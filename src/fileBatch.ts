// src/fileBatch.ts — 第 146 批：大量文件计划式批处理
// （缺口第二梯队办公：批处理/重命名/归档/去重）。
//
// 此前只有单文件工具与工作树遍历，没有「先出计划、预览、
// 再执行、执行后复核」的批处理结构。本模块补：扫描（有界、
// 不跟随符号链接）→ 哈希去重分组 → 重命名/归档/隔离计划
// （纯计划，冲突明示）→ dry-run 预览（默认）→ 执行（有冲突
// 整单拒绝、源文件自计划后变化明示中止、不覆盖已存在目标）
// → 执行后逐项复核（目标存在+大小/哈希对账、源已移走）。
//
// 诚实边界：默认不真删——去重只支持报告与隔离移动，delete
// 动作明示拒绝（真删须机主另行拍板）；跨文件系统移动走
// 复制校验（临时文件+哈希对账后才删源，失败源不动）；
// 不接 CLI/工具/网关（core 先行）。
import { createHash, randomBytes } from "node:crypto";
import { renameRetrySync } from "./leafLock.ts";
import {
  chmodSync, closeSync, existsSync, fsyncSync, lstatSync, mkdirSync,
  openSync, readFileSync, readSync, readdirSync, statSync, unlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";

export const FILE_BATCH_MAX_FILES = 10_000;
export const FILE_BATCH_MAX_DEPTH = 16;
export const FILE_BATCH_MAX_PLAN_ITEMS = 10_000;

export interface ScannedFile {
  /** 相对 root 的路径（正斜杠）。 */
  rel: string;
  abs: string;
  size: number;
  mtimeMs: number;
  ext: string;
}

export interface ScanResult {
  root: string;
  files: ScannedFile[];
  skippedSymlinks: string[];
  truncated: boolean;
  totalBytes: number;
}

export function scanFiles(
  root: string,
  opts: { maxFiles?: number; maxDepth?: number; includeHidden?: boolean } = {},
): ScanResult {
  const absRoot = resolve(root);
  const st = statSync(absRoot);
  if (!st.isDirectory()) throw new Error(`扫描根不是目录：${root}`);
  const maxFiles = opts.maxFiles ?? FILE_BATCH_MAX_FILES;
  const maxDepth = opts.maxDepth ?? FILE_BATCH_MAX_DEPTH;
  const files: ScannedFile[] = [];
  const skippedSymlinks: string[] = [];
  let truncated = false;
  const walk = (dir: string, depth: number): void => {
    if (truncated) return;
    const names = readdirSync(dir).sort();
    for (const name of names) {
      if (!opts.includeHidden && name.startsWith(".")) continue;
      const abs = join(dir, name);
      const lst = lstatSync(abs);
      const rel = relative(absRoot, abs).split(sep).join("/");
      if (lst.isSymbolicLink()) { skippedSymlinks.push(rel); continue; }
      if (lst.isDirectory()) {
        if (depth < maxDepth) walk(abs, depth + 1);
        continue;
      }
      if (!lst.isFile()) continue;
      if (files.length >= maxFiles) { truncated = true; return; }
      files.push({
        rel, abs, size: lst.size, mtimeMs: lst.mtimeMs,
        ext: extname(name).slice(1).toLowerCase(),
      });
    }
  };
  walk(absRoot, 0);
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return {
    root: absRoot, files, skippedSymlinks, truncated,
    totalBytes: files.reduce((s, f) => s + f.size, 0),
  };
}

export function hashFileSync(abs: string): string {
  const hash = createHash("sha256");
  const fd = openSync(abs, "r");
  try {
    const buf = Buffer.alloc(64 * 1024);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      hash.update(buf.subarray(0, n));
    }
  } finally { closeSync(fd); }
  return hash.digest("hex");
}

export interface DuplicateGroup {
  sha256: string;
  size: number;
  /** 建议保留（路径最短、再按字典序，确定性）。 */
  keeper: ScannedFile;
  duplicates: ScannedFile[];
  wastedBytes: number;
}

/** 先按大小分组、只对同大小文件算哈希（省 IO）；空文件不算重复。 */
export function findDuplicates(files: ScannedFile[]): DuplicateGroup[] {
  const bySize = new Map<number, ScannedFile[]>();
  for (const f of files) {
    if (f.size === 0) continue;
    const list = bySize.get(f.size) ?? [];
    list.push(f);
    bySize.set(f.size, list);
  }
  const groups: DuplicateGroup[] = [];
  for (const [size, sameSize] of bySize) {
    if (sameSize.length < 2) continue;
    const byHash = new Map<string, ScannedFile[]>();
    for (const f of sameSize) {
      const h = hashFileSync(f.abs);
      const list = byHash.get(h) ?? [];
      list.push(f);
      byHash.set(h, list);
    }
    for (const [sha256, same] of byHash) {
      if (same.length < 2) continue;
      const sorted = [...same].sort((a, b) =>
        a.rel.length - b.rel.length || a.rel.localeCompare(b.rel));
      const keeper = sorted[0] as ScannedFile;
      const duplicates = sorted.slice(1);
      groups.push({
        sha256, size, keeper, duplicates,
        wastedBytes: size * duplicates.length,
      });
    }
  }
  groups.sort((a, b) => b.wastedBytes - a.wastedBytes || a.sha256.localeCompare(b.sha256));
  return groups;
}

export interface NearDuplicatePair {
  a: ScannedFile;
  b: ScannedFile;
  /** shingle 集合 Jaccard 相似度，0..1。 */
  similarity: number;
  /** 字节完全相同（findDuplicates 也会报）。 */
  exact: boolean;
}

export interface NearDuplicateGroup {
  files: ScannedFile[];
  pairs: NearDuplicatePair[];
  /** 组内最低成对相似度（链式并组时可能低于阈值，明示）。 */
  minSimilarity: number;
}

export interface NearDuplicateResult {
  groups: NearDuplicateGroup[];
  /** 未参与比对的文件与原因（过大/疑似二进制/词太少），明示不静默。 */
  skipped: Array<{ rel: string; reason: string }>;
  comparedFiles: number;
  threshold: number;
}

const NEAR_DUP_MAX_FILES = 2_000;
const NEAR_DUP_MAX_BYTES = 1024 * 1024;
const NEAR_DUP_SHINGLE = 4;

/** 文本规范化分词：小写、字母数字串为词、CJK 单字为词。 */
function nearDupTokens(text: string): string[] {
  const tokens: string[] = [];
  for (const m of text.toLowerCase().matchAll(/[a-z0-9]+|[㐀-鿿぀-ヿ가-힯]/g)) {
    tokens.push(m[0]);
  }
  return tokens;
}

function nearDupShingles(tokens: string[]): Set<string> {
  const set = new Set<string>();
  for (let i = 0; i + NEAR_DUP_SHINGLE <= tokens.length; i++) {
    set.add(tokens.slice(i, i + NEAR_DUP_SHINGLE).join(" "));
  }
  return set;
}

/**
 * 内容级近似去重（第 163 批）：文本文件按 4 词 shingle 的
 * Jaccard 相似度找「改了几处」的近似副本，只报告分组，
 * 不出处置计划（近似≠可删，处置须机主逐组确认）。
 * 有界：参与文件 ≤2000、单文件 ≤1MiB；过大/含 NUL 疑似
 * 二进制/词数不足一个 shingle 的文件进 skipped 明示。
 * 二进制走 findBinaryNearDuplicates（第 165 批）。
 */
export function findNearDuplicates(
  files: ScannedFile[],
  opts: { threshold?: number; maxFiles?: number; maxBytes?: number } = {},
): NearDuplicateResult {
  const threshold = opts.threshold ?? 0.8;
  if (!(threshold > 0 && threshold <= 1)) {
    throw new Error(`近似去重阈值须在 (0,1]：${threshold}`);
  }
  const maxFiles = opts.maxFiles ?? NEAR_DUP_MAX_FILES;
  const maxBytes = opts.maxBytes ?? NEAR_DUP_MAX_BYTES;
  const skipped: NearDuplicateResult["skipped"] = [];
  const docs: Array<{ file: ScannedFile; shingles: Set<string>; sha256: string }> = [];
  for (const file of files) {
    if (docs.length >= maxFiles) {
      skipped.push({ rel: file.rel, reason: `参与上限 ${maxFiles} 已满` });
      continue;
    }
    if (file.size === 0 || file.size > maxBytes) {
      skipped.push({ rel: file.rel, reason: file.size === 0 ? "空文件" : `超过 ${maxBytes} 字节上限` });
      continue;
    }
    const buf = readFileSync(file.abs);
    if (buf.includes(0)) {
      skipped.push({ rel: file.rel, reason: "含 NUL，疑似二进制" });
      continue;
    }
    const tokens = nearDupTokens(buf.toString("utf8"));
    if (tokens.length < NEAR_DUP_SHINGLE) {
      skipped.push({ rel: file.rel, reason: "词数不足，无法比对" });
      continue;
    }
    docs.push({
      file,
      shingles: nearDupShingles(tokens),
      sha256: createHash("sha256").update(buf).digest("hex"),
    });
  }
  // 倒排索引只比对共享 shingle 的候选对，避免全对比较；
  // 大小比先行剪枝（Jaccard 上限即集合大小比）。
  const pairs: NearDuplicatePair[] = [];
  const seenPair = new Set<string>();
  const byShingle = new Map<string, number[]>();
  docs.forEach((doc, i) => {
    for (const s of doc.shingles) {
      const list = byShingle.get(s) ?? [];
      list.push(i);
      byShingle.set(s, list);
    }
  });
  for (const idxs of byShingle.values()) {
    for (let x = 0; x < idxs.length; x++) {
      for (let y = x + 1; y < idxs.length; y++) {
        const i = idxs[x] as number;
        const j = idxs[y] as number;
        const key = `${i}:${j}`;
        if (seenPair.has(key)) continue;
        seenPair.add(key);
        const da = docs[i] as (typeof docs)[number];
        const db = docs[j] as (typeof docs)[number];
        const [small, big] = da.shingles.size <= db.shingles.size
          ? [da.shingles, db.shingles] : [db.shingles, da.shingles];
        if (small.size / big.size < threshold) continue;
        let inter = 0;
        for (const s of small) if (big.has(s)) inter++;
        const similarity = inter / (da.shingles.size + db.shingles.size - inter);
        if (similarity < threshold) continue;
        pairs.push({
          a: da.file, b: db.file, similarity,
          exact: da.sha256 === db.sha256,
        });
      }
    }
  }
  return { groups: groupNearPairs(docs.map((d) => d.file), pairs), skipped, comparedFiles: docs.length, threshold };
}

/** 成对相似度并组（文本/二进制共用）：链式并组最低相似度明示。 */
function groupNearPairs(files: ScannedFile[], pairs: NearDuplicatePair[]): NearDuplicateGroup[] {
  pairs.sort((p, q) =>
    q.similarity - p.similarity
    || p.a.rel.localeCompare(q.a.rel) || p.b.rel.localeCompare(q.b.rel));
  const parent = new Map<string, string>();
  const find = (r: string): string => {
    let root = r;
    while (parent.get(root) !== root) root = parent.get(root) as string;
    return root;
  };
  const fileByRel = new Map(files.map((f) => [f.rel, f]));
  for (const p of pairs) {
    for (const f of [p.a, p.b]) if (!parent.has(f.rel)) parent.set(f.rel, f.rel);
    const ra = find(p.a.rel);
    const rb = find(p.b.rel);
    if (ra !== rb) parent.set(ra, rb);
  }
  const groupMap = new Map<string, NearDuplicateGroup>();
  for (const p of pairs) {
    const root = find(p.a.rel);
    const group = groupMap.get(root) ?? { files: [], pairs: [], minSimilarity: 1 };
    group.pairs.push(p);
    group.minSimilarity = Math.min(group.minSimilarity, p.similarity);
    groupMap.set(root, group);
  }
  for (const rel of parent.keys()) {
    const group = groupMap.get(find(rel)) as NearDuplicateGroup;
    group.files.push(fileByRel.get(rel) as ScannedFile);
  }
  const groups = [...groupMap.values()];
  for (const g of groups) g.files.sort((a, b) => a.rel.localeCompare(b.rel));
  groups.sort((a, b) =>
    (a.files[0] as ScannedFile).rel.localeCompare((b.files[0] as ScannedFile).rel));
  return groups;
}

const BIN_NEAR_MAX_BYTES = 8 * 1024 * 1024;
const BIN_NEAR_MIN_BYTES = 64;
const BIN_NEAR_SHINGLE = 8;
const BIN_NEAR_MAX_SHINGLES = 200_000;

/** 8 字节窗口 FNV-1a 哈希集合；窗口过多时加大步长采样（明示口径）。 */
function binaryShingles(buf: Buffer): Set<number> {
  const windows = buf.length - BIN_NEAR_SHINGLE + 1;
  const stride = Math.max(1, Math.ceil(windows / BIN_NEAR_MAX_SHINGLES));
  const set = new Set<number>();
  for (let i = 0; i + BIN_NEAR_SHINGLE <= buf.length; i += stride) {
    let h = 0x811c9dc5;
    for (let k = 0; k < BIN_NEAR_SHINGLE; k++) {
      h ^= buf[i + k] as number;
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    set.add(h);
  }
  return set;
}

/**
 * 二进制近似去重（第 165 批）：8 字节 shingle 哈希集合的
 * Jaccard 相似度找「改了几处字节」的近似副本（图片/压缩包
 * 等二进制也按字节比对，不是感知哈希：重编码/缩放后的
 * 图片查不出来，明示）。只报告分组，不出处置计划。
 * 有界：参与 ≤2000、单文件 64B..8MiB，超限进 skipped。
 */
export function findBinaryNearDuplicates(
  files: ScannedFile[],
  opts: { threshold?: number; maxFiles?: number; maxBytes?: number } = {},
): NearDuplicateResult {
  const threshold = opts.threshold ?? 0.8;
  if (!(threshold > 0 && threshold <= 1)) {
    throw new Error(`二进制近似去重阈值须在 (0,1]：${threshold}`);
  }
  const maxFiles = opts.maxFiles ?? NEAR_DUP_MAX_FILES;
  const maxBytes = opts.maxBytes ?? BIN_NEAR_MAX_BYTES;
  const skipped: NearDuplicateResult["skipped"] = [];
  const docs: Array<{ file: ScannedFile; shingles: Set<number>; sha256: string }> = [];
  for (const file of files) {
    if (docs.length >= maxFiles) {
      skipped.push({ rel: file.rel, reason: `参与上限 ${maxFiles} 已满` });
      continue;
    }
    if (file.size < BIN_NEAR_MIN_BYTES || file.size > maxBytes) {
      skipped.push({ rel: file.rel, reason: file.size < BIN_NEAR_MIN_BYTES ? `小于 ${BIN_NEAR_MIN_BYTES} 字节，无法比对` : `超过 ${maxBytes} 字节上限` });
      continue;
    }
    const buf = readFileSync(file.abs);
    docs.push({
      file,
      shingles: binaryShingles(buf),
      sha256: createHash("sha256").update(buf).digest("hex"),
    });
  }
  const pairs: NearDuplicatePair[] = [];
  const seenPair = new Set<string>();
  const byShingle = new Map<number, number[]>();
  docs.forEach((doc, i) => {
    for (const sh of doc.shingles) {
      const list = byShingle.get(sh) ?? [];
      list.push(i);
      byShingle.set(sh, list);
    }
  });
  for (const idxs of byShingle.values()) {
    for (let x = 0; x < idxs.length; x++) {
      for (let y = x + 1; y < idxs.length; y++) {
        const i = idxs[x] as number;
        const j = idxs[y] as number;
        const key = `${i}:${j}`;
        if (seenPair.has(key)) continue;
        seenPair.add(key);
        const da = docs[i] as (typeof docs)[number];
        const db = docs[j] as (typeof docs)[number];
        const [small, big] = da.shingles.size <= db.shingles.size
          ? [da.shingles, db.shingles] : [db.shingles, da.shingles];
        if (small.size / big.size < threshold) continue;
        let inter = 0;
        for (const sh of small) if (big.has(sh)) inter++;
        const similarity = inter / (da.shingles.size + db.shingles.size - inter);
        if (similarity < threshold) continue;
        pairs.push({ a: da.file, b: db.file, similarity, exact: da.sha256 === db.sha256 });
      }
    }
  }
  return { groups: groupNearPairs(docs.map((d) => d.file), pairs), skipped, comparedFiles: docs.length, threshold };
}

export function previewNearDuplicatesMarkdown(result: NearDuplicateResult): string {
  const lines = [
    `# 近似重复报告（阈值 ${result.threshold}，比对 ${result.comparedFiles} 个文件）`,
    "",
  ];
  if (result.groups.length === 0) lines.push("无近似重复组。");
  result.groups.forEach((g, i) => {
    lines.push(`## 组 ${i + 1}（最低相似度 ${g.minSimilarity.toFixed(3)}）`);
    for (const f of g.files) lines.push(`- ${f.rel}（${f.size} 字节）`);
    for (const p of g.pairs) {
      lines.push(`  - ${p.a.rel} ~ ${p.b.rel}：${p.similarity.toFixed(3)}${p.exact ? "（字节完全相同）" : ""}`);
    }
    lines.push("");
  });
  if (result.skipped.length > 0) {
    lines.push("## 未参与比对");
    for (const s of result.skipped) lines.push(`- ${s.rel}：${s.reason}`);
  }
  lines.push("", "仅报告，不自动删除或隔离；处置须逐组确认。");
  return lines.join("\n");
}

export type BatchItemKind = "rename" | "archive" | "quarantine";

export interface BatchPlanItem {
  kind: BatchItemKind;
  from: string;
  to: string;
  size: number;
  sha256?: string;
}

export interface BatchConflict {
  from: string;
  to: string;
  reason: string;
}

export interface BatchPlan {
  root: string;
  createdAt: string;
  items: BatchPlanItem[];
  conflicts: BatchConflict[];
  /** 计划指纹（条目+冲突的 sha256），预览与执行对同一计划。 */
  fingerprint: string;
}

function planFingerprint(items: BatchPlanItem[], conflicts: BatchConflict[]): string {
  return createHash("sha256")
    .update(JSON.stringify({ items, conflicts }))
    .digest("hex");
}

function finishPlan(
  root: string, items: BatchPlanItem[], conflicts: BatchConflict[],
  existingAbs: Set<string>,
): BatchPlan {
  if (items.length > FILE_BATCH_MAX_PLAN_ITEMS) {
    throw new Error(`计划条目超上限 ${FILE_BATCH_MAX_PLAN_ITEMS}：${items.length}`);
  }
  // 目标互撞与目标已存在一律冲突明示（链式改名不做排序
  // 冒充，先冲突后由机主分两步）。
  const seenTargets = new Map<string, string>();
  const kept: BatchPlanItem[] = [];
  for (const item of items) {
    const toAbs = resolve(item.to);
    const prior = seenTargets.get(toAbs);
    if (prior !== undefined) {
      conflicts.push({ from: item.from, to: item.to, reason: `目标与另一条计划互撞（${prior}）` });
      continue;
    }
    seenTargets.set(toAbs, item.from);
    if (existingAbs.has(toAbs)) {
      conflicts.push({ from: item.from, to: item.to, reason: "目标已存在，不覆盖" });
      continue;
    }
    kept.push(item);
  }
  return {
    root, createdAt: new Date().toISOString(),
    items: kept, conflicts,
    fingerprint: planFingerprint(kept, conflicts),
  };
}

export interface RenameRule {
  find?: string;
  replace?: string;
  prefix?: string;
  suffix?: string;
  /** 序号重命名：basename 改为 <sequencePrefix><序号>，保留扩展名。 */
  sequencePrefix?: string;
  sequencePad?: number;
  lowerCaseExt?: boolean;
}

function invalidName(name: string): string | null {
  if (!name || name === "." || name === "..") return "新名为空或为 . / ..";
  if (name.includes("/") || name.includes("\\") || name.includes("\0")) {
    return "新名含路径分隔符";
  }
  return null;
}

/** 重命名计划：同目录内改名；无变化条目不进计划（计数明示）。 */
export function planRename(
  scan: ScanResult, rule: RenameRule,
): BatchPlan & { unchanged: number } {
  const items: BatchPlanItem[] = [];
  const conflicts: BatchConflict[] = [];
  let unchanged = 0;
  const existingAbs = new Set(scan.files.map((f) => resolve(f.abs)));
  scan.files.forEach((f, idx) => {
    const name = basename(f.abs);
    const ext = extname(name);
    let stem = ext ? name.slice(0, -ext.length) : name;
    let outExt = ext;
    if (rule.sequencePrefix !== undefined) {
      const pad = rule.sequencePad ?? 3;
      stem = `${rule.sequencePrefix}${String(idx + 1).padStart(pad, "0")}`;
    } else {
      if (rule.find !== undefined) stem = stem.split(rule.find).join(rule.replace ?? "");
      if (rule.prefix) stem = rule.prefix + stem;
      if (rule.suffix) stem = stem + rule.suffix;
    }
    if (rule.lowerCaseExt) outExt = ext.toLowerCase();
    const newName = stem + outExt;
    if (newName === name) { unchanged++; return; }
    const bad = invalidName(newName);
    const to = join(dirname(f.abs), newName);
    if (bad) { conflicts.push({ from: f.abs, to, reason: bad }); return; }
    items.push({ kind: "rename", from: f.abs, to, size: f.size });
  });
  return { ...finishPlan(scan.root, items, conflicts, existingAbs), unchanged };
}

export type ArchiveBy = "ext" | "month" | "size";

function archiveBucket(f: ScannedFile, by: ArchiveBy): string {
  if (by === "ext") return f.ext || "no-ext";
  if (by === "month") {
    const d = new Date(f.mtimeMs);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  }
  if (f.size < 1024 * 1024) return "small";
  if (f.size < 100 * 1024 * 1024) return "medium";
  return "large";
}

/** 归档计划：移到 destDir/<分桶>/<原名>，不改名。 */
export function planArchive(
  scan: ScanResult, opts: { by: ArchiveBy; destDir: string },
): BatchPlan {
  const dest = resolve(opts.destDir);
  const existingAbs = new Set(scan.files.map((f) => resolve(f.abs)));
  const items: BatchPlanItem[] = [];
  const conflicts: BatchConflict[] = [];
  for (const f of scan.files) {
    const to = join(dest, archiveBucket(f, opts.by), basename(f.abs));
    if (resolve(to) === resolve(f.abs)) continue;
    if (existsSync(to)) {
      conflicts.push({ from: f.abs, to, reason: "目标已存在，不覆盖" });
      continue;
    }
    items.push({ kind: "archive", from: f.abs, to, size: f.size });
  }
  return finishPlan(scan.root, items, conflicts, existingAbs);
}

/**
 * 去重计划：默认只报告（report，不产生条目）；quarantine 把
 * 非保留副本移入隔离目录（保留相对路径防互撞）。delete 明示
 * 拒绝——默认不真删。
 */
export function planDedup(
  scan: ScanResult, groups: DuplicateGroup[],
  opts: { action: "report" | "quarantine" | "delete"; quarantineDir?: string },
): BatchPlan & { wastedBytes: number } {
  if (opts.action === "delete") {
    throw new Error("去重不支持 delete 动作（默认不真删）；请用 report 或 quarantine");
  }
  const wastedBytes = groups.reduce((s, g) => s + g.wastedBytes, 0);
  if (opts.action === "report") {
    return { ...finishPlan(scan.root, [], [], new Set()), wastedBytes };
  }
  if (!opts.quarantineDir) throw new Error("quarantine 动作须给 quarantineDir");
  const qdir = resolve(opts.quarantineDir);
  const items: BatchPlanItem[] = [];
  const conflicts: BatchConflict[] = [];
  for (const g of groups) {
    for (const dup of g.duplicates) {
      const to = join(qdir, dup.rel);
      if (existsSync(to)) {
        conflicts.push({ from: dup.abs, to, reason: "隔离目标已存在，不覆盖" });
        continue;
      }
      items.push({
        kind: "quarantine", from: dup.abs, to,
        size: dup.size, sha256: g.sha256,
      });
    }
  }
  return { ...finishPlan(scan.root, items, conflicts, new Set()), wastedBytes };
}

/** dry-run 预览文本：条目/冲突/总量明示，不执行任何改动。 */
export function previewPlanMarkdown(plan: BatchPlan): string {
  const lines = [
    `# 批处理计划预览（dry-run，未执行）`,
    ``,
    `- 根目录：${plan.root}`,
    `- 指纹：${plan.fingerprint}`,
    `- 条目：${plan.items.length}（${plan.items.reduce((s, i) => s + i.size, 0)} 字节）`,
    `- 冲突：${plan.conflicts.length}`,
    ``,
    `## 条目`,
  ];
  if (plan.items.length === 0) lines.push("- 无");
  for (const i of plan.items) lines.push(`- [${i.kind}] ${i.from} -> ${i.to}`);
  lines.push(``, `## 冲突`);
  if (plan.conflicts.length === 0) lines.push("- 无");
  for (const c of plan.conflicts) lines.push(`- ${c.from} -> ${c.to}：${c.reason}`);
  return lines.join("\n") + "\n";
}

export interface ExecuteItemResult {
  from: string;
  to: string;
  status: "done" | "failed" | "skipped";
  detail: string;
}

export interface ExecuteReport {
  dryRun: boolean;
  fingerprint: string;
  results: ExecuteItemResult[];
  /** 执行后复核：done 条目目标存在且大小（有哈希则哈希）对账、源已移走。 */
  verified: number;
  verifyFailures: string[];
}

/**
 * 跨文件系统移动（第 162 批）：复制到目标目录内独占临时文件
 * （0600 起步、完成后按源权限位），fsync 后哈希与源对账，
 * 一致才 rename 落位、最后删源。任一步失败清临时文件且源
 * 不动；落位后删源失败明示「两处都在」不假装移动完成。
 * 返回 true 表示走了复制校验路径。
 */
function copyVerifiedMove(item: BatchPlanItem): void {
  const srcHash = hashFileSync(item.from);
  if (item.sha256 && srcHash !== item.sha256) {
    throw new Error("源哈希自计划后变化，中止该项");
  }
  const dir = dirname(item.to);
  const tmp = join(dir, `.nyra-move-${process.pid}-${randomBytes(6).toString("hex")}.tmp`);
  let landed = false;
  try {
    const inFd = openSync(item.from, "r");
    try {
      const outFd = openSync(tmp, "wx", 0o600);
      try {
        const buf = Buffer.alloc(64 * 1024);
        for (;;) {
          const n = readSync(inFd, buf, 0, buf.length, null);
          if (n === 0) break;
          let off = 0;
          while (off < n) off += writeSync(outFd, buf, off, n - off);
        }
        fsyncSync(outFd);
      } finally { closeSync(outFd); }
    } finally { closeSync(inFd); }
    if (hashFileSync(tmp) !== srcHash) {
      throw new Error("跨盘复制哈希对账不一致，源文件未动");
    }
    chmodSync(tmp, statSync(item.from).mode & 0o777);
    if (existsSync(item.to)) throw new Error("目标已存在，不覆盖");
    renameRetrySync(tmp, item.to);
    landed = true;
    try {
      unlinkSync(item.from);
    } catch (err) {
      throw new Error(
        `已复制校验落位但删源失败，两处都在（${item.from} 与 ${item.to}）：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  } catch (err) {
    if (!landed) { try { unlinkSync(tmp); } catch { /* 临时文件可能未建 */ } }
    throw err;
  }
}

/**
 * 执行计划。默认 dryRun（只预览不改动）。真执行时：有冲突
 * 整单拒绝；逐项执行前复核源存在/大小/哈希（计划后变化明示
 * 中止该项）、目标不存在（不覆盖）；移动后复核对账。跨文件
 * 系统（EXDEV，或 opts.forceCopyVerify 强制）走 copyVerifiedMove
 * 复制校验，不再明示失败了事。
 */
export function executePlan(
  plan: BatchPlan,
  opts: { dryRun?: boolean; forceCopyVerify?: boolean } = {},
): ExecuteReport {
  const dryRun = opts.dryRun ?? true;
  if (dryRun) {
    return {
      dryRun: true, fingerprint: plan.fingerprint,
      results: plan.items.map((i) => ({
        from: i.from, to: i.to, status: "skipped" as const,
        detail: "dry-run，未执行",
      })),
      verified: 0, verifyFailures: [],
    };
  }
  if (plan.conflicts.length > 0) {
    throw new Error(
      `计划有 ${plan.conflicts.length} 处冲突，整单拒绝执行；先处理冲突再重新出计划`,
    );
  }
  const results: ExecuteItemResult[] = [];
  const verifyFailures: string[] = [];
  let verified = 0;
  for (const item of plan.items) {
    try {
      const st = statSync(item.from);
      if (!st.isFile()) throw new Error("源不是普通文件");
      if (st.size !== item.size) {
        throw new Error(`源大小自计划后变化（计划 ${item.size}，现 ${st.size}），中止该项`);
      }
      if (item.sha256 && hashFileSync(item.from) !== item.sha256) {
        throw new Error("源哈希自计划后变化，中止该项");
      }
      if (existsSync(item.to)) throw new Error("目标已存在，不覆盖");
      mkdirSync(dirname(item.to), { recursive: true });
      let copied = false;
      if (opts.forceCopyVerify) {
        copyVerifiedMove(item);
        copied = true;
      } else {
        try {
          renameRetrySync(item.from, item.to);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
          copyVerifiedMove(item);
          copied = true;
        }
      }
      // 执行后复核
      const dst = statSync(item.to);
      const okSize = dst.size === item.size;
      const okHash = !item.sha256 || hashFileSync(item.to) === item.sha256;
      const srcGone = !existsSync(item.from);
      if (okSize && okHash && srcGone) {
        verified++;
        results.push({ from: item.from, to: item.to, status: "done", detail: copied ? "已跨盘复制校验移动并复核通过" : "已移动并复核通过" });
      } else {
        verifyFailures.push(
          `${item.to}：大小${okSize ? "对" : "不对"}/哈希${okHash ? "对" : "不对"}/源${srcGone ? "已移走" : "仍在"}`,
        );
        results.push({ from: item.from, to: item.to, status: "failed", detail: "已移动但复核未通过" });
      }
    } catch (err) {
      results.push({
        from: item.from, to: item.to, status: "failed",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { dryRun: false, fingerprint: plan.fingerprint, results, verified, verifyFailures };
}
