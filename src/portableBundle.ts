// src/portableBundle.ts — 可迁移数字分身导出包（第 130 批）。
// 记忆/技能/规则/历史统一成可检查目录：manifest.json 清单 +
// files/<category>/<path> 原文（脱敏后），每文件 sha256+大小。
// 导入只做预检（版本/校验和/冲突/大小），不写任何目标文件——
// 真正落盘须机主确认冲突处置后另行执行，不假装跨平台已通。
import { createHash } from "node:crypto";
import {
  existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { isSecretKeyName, scrubSecretText } from "./secretScrub.ts";
import { VERSION } from "./version.ts";

export const PORTABLE_FORMAT = "nyra-portable-bundle";
export const PORTABLE_FORMAT_VERSION = 1;
export const PORTABLE_CATEGORIES = ["memory", "skills", "rules", "history"] as const;
export type PortableCategory = (typeof PORTABLE_CATEGORIES)[number];

export interface PortableEntryInput {
  category: PortableCategory;
  /** 包内相对路径（posix 分隔），如 MEMORY.md、notes/a.md。 */
  path: string;
  content: string;
}

export interface PortableFileRecord {
  category: PortableCategory;
  path: string;
  bytes: number;
  sha256: string;
  /** 脱敏删改计数（占位替换+整行删除），0 表示原文未动。 */
  redactions: number;
}

export interface PortableManifest {
  format: typeof PORTABLE_FORMAT;
  version: number;
  exported_at: string;
  nyra_version: string;
  files: PortableFileRecord[];
  total_bytes: number;
}

export class PortableBundleError extends Error {
  constructor(message: string) { super(message); this.name = "PortableBundleError"; }
}

export interface PortableLimits {
  maxEntries?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
}

const DEFAULT_LIMITS = { maxEntries: 1000, maxFileBytes: 8 * 1024 * 1024, maxTotalBytes: 64 * 1024 * 1024 };

function limits(opts?: PortableLimits): Required<PortableLimits> {
  return { ...DEFAULT_LIMITS, ...opts };
}

/** 包内路径校验：相对、posix、无穿越/空段/保留名。返回归一化路径。 */
export function validatePortablePath(path: string): string {
  const p = path.replace(/\\/g, "/");
  if (!p || p.startsWith("/") || /^[a-zA-Z]:/.test(p)) {
    throw new PortableBundleError(`包内路径必须是相对路径：${path}`);
  }
  const segments = p.split("/");
  if (segments.some((s) => !s || s === "." || s === "..")) {
    throw new PortableBundleError(`包内路径含空段或穿越段：${path}`);
  }
  if (segments.some((s) => s.includes("\0"))) {
    throw new PortableBundleError(`包内路径含非法字符：${path}`);
  }
  return segments.join("/");
}

const SECRET_LINE_RE =
  /(api[_-]?key|access[_-]?key|secret|password|passwd|token|authorization|cookie|credential|private[_-]?key)\s*[:=：]/i;

/** 脱敏：JSON 按键名递归剔除敏感字段；文本删凭据行 + scrubSecretText 占位。 */
export function redactPortableContent(path: string, content: string): { content: string; redactions: number } {
  if (/\.json$/i.test(path)) {
    try {
      const parsed: unknown = JSON.parse(content);
      let redactions = 0;
      const walk = (v: unknown, depth: number): unknown => {
        if (depth > 32) return v;
        if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
        if (typeof v === "string") {
          const s = scrubSecretText(v);
          if (s !== v) redactions += 1;
          return s;
        }
        if (v && typeof v === "object") {
          const out: Record<string, unknown> = {};
          for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
            if (isSecretKeyName(k)) { redactions += 1; continue; }
            out[k] = walk(val, depth + 1);
          }
          return out;
        }
        return v;
      };
      return { content: JSON.stringify(walk(parsed, 0), null, 2) + "\n", redactions };
    } catch { /* 非合法 JSON 走文本口径 */ }
  }
  let redactions = 0;
  const kept: string[] = [];
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(line)) {
      redactions += 1;
      while (i + 1 < lines.length) {
        i += 1;
        redactions += 1;
        if (/-----END [A-Z ]*PRIVATE KEY-----/i.test(lines[i]!)) break;
      }
      continue;
    }
    if (SECRET_LINE_RE.test(line)) { redactions += 1; continue; }
    const scrubbed = scrubSecretText(line);
    if (scrubbed !== line) redactions += 1;
    kept.push(scrubbed);
  }
  return { content: kept.join("\n"), redactions };
}

function sha256Hex(data: string): string {
  return createHash("sha256").update(data, "utf-8").digest("hex");
}

/**
 * 导出到目录（须不存在或为空目录，拒绝覆盖已有内容）。
 * 结构：manifest.json + files/<category>/<path>，目录 0700、文件 0600。
 */
export function exportPortableBundle(
  dir: string,
  entries: readonly PortableEntryInput[],
  opts: PortableLimits & { now?: string } = {},
): PortableManifest {
  const lim = limits(opts);
  if (!entries.length) throw new PortableBundleError("没有可导出的条目");
  if (entries.length > lim.maxEntries) {
    throw new PortableBundleError(`条目太多（${entries.length}，上限 ${lim.maxEntries}）`);
  }
  if (existsSync(dir)) {
    const st = lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new PortableBundleError(`导出目标不是普通目录：${dir}`);
    }
    if (readdirSync(dir).length) {
      throw new PortableBundleError(`导出目标目录非空，拒绝覆盖：${dir}`);
    }
  }
  const seen = new Set<string>();
  const prepared: Array<{ record: PortableFileRecord; content: string }> = [];
  let total = 0;
  for (const entry of entries) {
    if (!PORTABLE_CATEGORIES.includes(entry.category)) {
      throw new PortableBundleError(`未知类别：${String(entry.category)}`);
    }
    const path = validatePortablePath(entry.path);
    const key = `${entry.category}/${path}`;
    if (seen.has(key)) throw new PortableBundleError(`条目重复：${key}`);
    seen.add(key);
    const { content, redactions } = redactPortableContent(path, entry.content);
    const bytes = Buffer.byteLength(content, "utf-8");
    if (bytes > lim.maxFileBytes) {
      throw new PortableBundleError(`单文件太大：${key}（${bytes} 字节，上限 ${lim.maxFileBytes}）`);
    }
    total += bytes;
    if (total > lim.maxTotalBytes) {
      throw new PortableBundleError(`导出包总大小超限（上限 ${lim.maxTotalBytes} 字节）`);
    }
    prepared.push({
      record: { category: entry.category, path, bytes, sha256: sha256Hex(content), redactions },
      content,
    });
  }
  prepared.sort((a, b) =>
    `${a.record.category}/${a.record.path}`.localeCompare(`${b.record.category}/${b.record.path}`));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const { record, content } of prepared) {
    const target = join(dir, "files", record.category, ...record.path.split("/"));
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, content, { encoding: "utf-8", mode: 0o600, flag: "wx" });
  }
  const manifest: PortableManifest = {
    format: PORTABLE_FORMAT,
    version: PORTABLE_FORMAT_VERSION,
    exported_at: opts.now ?? new Date().toISOString(),
    nyra_version: VERSION,
    files: prepared.map((p) => p.record),
    total_bytes: total,
  };
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", {
    encoding: "utf-8", mode: 0o600, flag: "wx",
  });
  return manifest;
}

export interface PortableInspectResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  manifest: PortableManifest | null;
  /** 清单外多出的文件（相对 files/），只警告不自动删。 */
  extraFiles: string[];
}

function listFilesRecursive(root: string, prefix: string, out: string[], depth: number): void {
  if (depth > 16 || out.length > 10000) return;
  let names: string[];
  try { names = readdirSync(root).sort(); } catch { return; }
  for (const name of names) {
    const p = join(root, name);
    let st;
    try { st = lstatSync(p); } catch { continue; }
    const rel = prefix ? `${prefix}/${name}` : name;
    if (st.isSymbolicLink()) { out.push(`${rel}（符号链接）`); continue; }
    if (st.isDirectory()) listFilesRecursive(p, rel, out, depth + 1);
    else if (st.isFile()) out.push(rel);
  }
}

/** 检查导出包：清单形状/版本、每文件存在+大小+sha256、多余文件。 */
export function inspectPortableBundle(dir: string, opts: PortableLimits = {}): PortableInspectResult {
  const lim = limits(opts);
  const errors: string[] = [];
  const warnings: string[] = [];
  const manifestPath = join(dir, "manifest.json");
  if (!existsSync(manifestPath)) {
    return { ok: false, errors: [`缺少 manifest.json：${dir}`], warnings, manifest: null, extraFiles: [] };
  }
  let manifest: PortableManifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as PortableManifest;
  } catch {
    return { ok: false, errors: ["manifest.json 解析失败"], warnings, manifest: null, extraFiles: [] };
  }
  if (manifest.format !== PORTABLE_FORMAT) {
    errors.push(`不是 Nyra 可迁移导出包（format=${String(manifest.format)}）`);
  }
  if (typeof manifest.version !== "number" || manifest.version > PORTABLE_FORMAT_VERSION) {
    errors.push(`导出包版本 ${String(manifest.version)} 高于本程序支持的 ${PORTABLE_FORMAT_VERSION}，请升级 Nyra`);
  }
  if (!Array.isArray(manifest.files)) {
    return { ok: false, errors: [...errors, "manifest.files 缺失或不是数组"], warnings, manifest: null, extraFiles: [] };
  }
  if (manifest.files.length > lim.maxEntries) {
    errors.push(`条目太多（${manifest.files.length}，上限 ${lim.maxEntries}）`);
  }
  const listed = new Set<string>();
  let total = 0;
  for (const file of manifest.files) {
    const key = `${String(file.category)}/${String(file.path)}`;
    if (!PORTABLE_CATEGORIES.includes(file.category)) {
      errors.push(`未知类别：${key}`);
      continue;
    }
    let path: string;
    try { path = validatePortablePath(file.path); } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
      continue;
    }
    if (listed.has(key)) errors.push(`清单条目重复：${key}`);
    listed.add(key);
    if (typeof file.bytes !== "number" || file.bytes > lim.maxFileBytes) {
      errors.push(`单文件大小超限或清单损坏：${key}`);
      continue;
    }
    total += file.bytes;
    const target = join(dir, "files", file.category, ...path.split("/"));
    if (!existsSync(target)) { errors.push(`文件缺失：${key}`); continue; }
    const st = lstatSync(target);
    if (st.isSymbolicLink() || !st.isFile()) { errors.push(`不是普通文件：${key}`); continue; }
    const content = readFileSync(target, "utf-8");
    if (Buffer.byteLength(content, "utf-8") !== file.bytes) {
      errors.push(`大小与清单不符：${key}`);
      continue;
    }
    if (sha256Hex(content) !== file.sha256) errors.push(`校验和不符（文件被改过或损坏）：${key}`);
    if (file.redactions > 0) warnings.push(`${key} 导出时已脱敏 ${file.redactions} 处`);
  }
  if (total > lim.maxTotalBytes) errors.push(`导出包总大小超限（${total} 字节，上限 ${lim.maxTotalBytes}）`);
  if (typeof manifest.total_bytes === "number" && manifest.total_bytes !== total) {
    warnings.push(`manifest.total_bytes（${manifest.total_bytes}）与清单合计（${total}）不一致`);
  }
  const onDisk: string[] = [];
  listFilesRecursive(join(dir, "files"), "", onDisk, 0);
  const extraFiles = onDisk.filter((f) => !listed.has(f.replace(/（符号链接）$/, "")));
  for (const extra of extraFiles) warnings.push(`清单外多出的文件（导入预检不会处理）：${extra}`);
  return { ok: errors.length === 0, errors, warnings, manifest, extraFiles };
}

export interface PortableImportPreview {
  ok: boolean;
  errors: string[];
  warnings: string[];
  /** 目标不存在、将新增的 key（category/path）。 */
  willAdd: string[];
  /** 目标已存在且内容不同、需机主决定处置的 key。 */
  conflicts: string[];
  /** 目标已存在且校验和相同、无需动作的 key。 */
  identical: string[];
  totalBytes: number;
}

/**
 * 导入预检（不写文件）：先 inspect，再与目标现有内容比对。
 * existing 为 key（category/path）→ 现有内容 sha256 的映射。
 */
export function previewPortableImport(
  dir: string,
  existing: ReadonlyMap<string, string>,
  opts: PortableLimits = {},
): PortableImportPreview {
  const inspected = inspectPortableBundle(dir, opts);
  const preview: PortableImportPreview = {
    ok: inspected.ok,
    errors: inspected.errors,
    warnings: inspected.warnings,
    willAdd: [], conflicts: [], identical: [],
    totalBytes: inspected.manifest?.total_bytes ?? 0,
  };
  if (!inspected.manifest) return preview;
  for (const file of inspected.manifest.files) {
    const key = `${file.category}/${file.path}`;
    const current = existing.get(key);
    if (current === undefined) preview.willAdd.push(key);
    else if (current === file.sha256) preview.identical.push(key);
    else preview.conflicts.push(key);
  }
  return preview;
}

/** 人类可读摘要（清单目录结构一眼可查）。 */
export function formatPortableSummary(manifest: PortableManifest): string {
  const lines = [
    `Nyra 可迁移导出包（格式 v${manifest.version}，Nyra ${manifest.nyra_version}，${manifest.exported_at}）`,
    `共 ${manifest.files.length} 个文件，${manifest.total_bytes} 字节`,
  ];
  for (const category of PORTABLE_CATEGORIES) {
    const files = manifest.files.filter((f) => f.category === category);
    if (!files.length) continue;
    lines.push(`${category}/（${files.length}）`);
    for (const f of files) {
      lines.push(`  ${f.path}  ${f.bytes}B  sha256:${f.sha256.slice(0, 12)}…${f.redactions ? `  已脱敏 ${f.redactions} 处` : ""}`);
    }
  }
  return lines.join("\n");
}

/**
 * 从 Nyra home 收集可迁移条目（有界、跳符号链接、只读）。
 * memory: MEMORY.md + memory/*.md；skills: skills/**.md；
 * rules: SOUL.md + rules/*.md；history: history/*.{md,jsonl}。
 * 配置与凭据不收集（配置走 configTransfer，凭据永不导出）。
 */
export function collectPortableEntries(home: string, opts: PortableLimits = {}): PortableEntryInput[] {
  const lim = limits(opts);
  const entries: PortableEntryInput[] = [];
  let total = 0;
  const addFile = (category: PortableCategory, absPath: string, relPath: string): void => {
    if (entries.length >= lim.maxEntries) return;
    let st;
    try { st = lstatSync(absPath); } catch { return; }
    if (st.isSymbolicLink() || !st.isFile() || st.size > lim.maxFileBytes) return;
    if (total + st.size > lim.maxTotalBytes) return;
    total += st.size;
    entries.push({ category, path: relPath, content: readFileSync(absPath, "utf-8") });
  };
  const addDir = (category: PortableCategory, absDir: string, relPrefix: string, exts: RegExp, depth: number): void => {
    if (depth > 8 || entries.length >= lim.maxEntries) return;
    let names: string[];
    try { names = readdirSync(absDir).sort(); } catch { return; }
    for (const name of names) {
      const p = join(absDir, name);
      let st;
      try { st = lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      const rel = relPrefix ? `${relPrefix}/${name}` : name;
      if (st.isDirectory()) addDir(category, p, rel, exts, depth + 1);
      else if (st.isFile() && exts.test(name)) addFile(category, p, rel);
    }
  };
  addFile("memory", join(home, "MEMORY.md"), "MEMORY.md");
  addDir("memory", join(home, "memory"), "memory", /\.md$/i, 0);
  addDir("skills", join(home, "skills"), "", /\.md$/i, 0);
  addFile("rules", join(home, "SOUL.md"), "SOUL.md");
  addDir("rules", join(home, "rules"), "rules", /\.md$/i, 0);
  addDir("history", join(home, "history"), "", /\.(md|jsonl)$/i, 0);
  return entries;
}
