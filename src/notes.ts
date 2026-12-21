/**
 * 本地知识库（Obsidian 双向兼容，ChatClaw 对标序列第 3 件）。
 *
 * 笔记就是用户自选文件夹里的纯文本 Markdown 文件，Nyra 只读写整理，
 * 不锁进自己的数据库：空文件夹即新建库，已有 Obsidian 库直接读，
 * 不导入、不复制（与 `nyra kb` 不同：kb 会把内容复制进自己的 notes.jsonl
 * 库，复用它等于导入，违反这个决定，所以笔记搜索另做就地读文件搜索）。
 *
 * 注册表 `~/.nyra/notes.json`（0600、原子写），多库可挂、首个为默认库。
 * 搜索是确定性关键词计分（标题命中 +3、标签 +2、正文 +1），不做向量检索。
 * 标签 = frontmatter tags + 行内 #tag；链接 = [[目标]] / [[目标|别名]]，
 * 反向链接靠全库扫描算出来，不另建索引文件。
 */
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { renameRetrySync, renameRetryAsync } from "./leafLock.ts";
import { randomUUID } from "node:crypto";
import {
  appendFile as appendFileAsync, chmod as chmodAsync, mkdir as mkdirAsync,
  open as openAsync, readFile as readFileAsync, readdir as readdirAsync,
  realpath as realpathAsync, rm as rmAsync,
  stat as statAsync, writeFile as writeFileAsync,
} from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import {
  assertNotSymlink, assertNotSymlinkAsync,
  isWithinCanonical, isWithinCanonicalAsync,
} from "./pathGuard.ts";
import { limitFromEnv } from "./resourceLimits.ts";

/** 一个笔记库：名字 + 文件夹绝对路径。 */
export interface NoteLibrary {
  name: string;
  path: string;
  added_at: string;
}

export function notesRegistryPath(home: string): string {
  return join(home, ".nyra", "notes.json");
}

/** 注册表解码核（第 104 批抽出，sync/async 共用）：格式/坏条目文案逐字一致。 */
function decodeNoteLibraries(raw: unknown, path: string): NoteLibrary[] {
  const libs = (raw as { libraries?: unknown }).libraries;
  if (!Array.isArray(libs)) throw new Error(`笔记库注册表格式不对：${path}（须是 { libraries: [...] }）`);
  const out: NoteLibrary[] = [];
  for (const item of libs) {
    const rec = item as Record<string, unknown>;
    if (typeof rec["name"] !== "string" || !rec["name"].trim() || typeof rec["path"] !== "string" || !rec["path"].trim()) {
      throw new Error(`笔记库注册表里有坏条目：${path}（每条须有 name 与 path）`);
    }
    out.push({ name: rec["name"].trim(), path: rec["path"].trim(), added_at: typeof rec["added_at"] === "string" ? rec["added_at"] : "" });
  }
  return out;
}

/**
 * 读注册表：没有返回 []；文件损坏直接报错，不静默丢掉用户的挂接记录。
 * @deprecated 改用 loadNoteLibrariesAsync。
 */
export function loadNoteLibraries(home: string): NoteLibrary[] {
  const path = notesRegistryPath(home);
  if (!existsSync(path)) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf-8"));
  } catch (err: unknown) {
    throw new Error(`笔记库注册表读失败：${path}（${err instanceof Error ? err.message : String(err)}）`);
  }
  return decodeNoteLibraries(raw, path);
}

/** loadNoteLibraries 的 async 等价（第 104 批双生、第105批改导出）：
 * 不存在回 []、损坏报错文案逐字一致，解码核共用。 */
export async function loadNoteLibrariesAsync(home: string): Promise<NoteLibrary[]> {
  const path = notesRegistryPath(home);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFileAsync(path, "utf-8"));
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw new Error(`笔记库注册表读失败：${path}（${err instanceof Error ? err.message : String(err)}）`);
  }
  return decodeNoteLibraries(raw, path);
}

/**
 * 原子写注册表：先写临时文件再改名，0600。
 * @deprecated 改用 saveNoteLibrariesAsync。
 */
export function saveNoteLibraries(home: string, libs: NoteLibrary[]): void {
  const dir = join(home, ".nyra");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = notesRegistryPath(home);
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify({ libraries: libs }, null, 2), { encoding: "utf-8", mode: 0o600 });
  renameRetrySync(tmp, path);
}

/**
 * saveNoteLibraries 的 async 等价：原子写 0600 同口径；
 * tmp 名带随机后缀防撞——同进程并发 async 保存共用 tmp-${pid} 会互相
 * 覆盖/改名抢跑，唯一 tmp 也保证 0600 是新建文件时落的。失败清掉
 * 自己的 tmp 再原样抛错。
 */
export async function saveNoteLibrariesAsync(home: string, libs: NoteLibrary[]): Promise<void> {
  const dir = join(home, ".nyra");
  await mkdirAsync(dir, { recursive: true, mode: 0o700 });
  const path = notesRegistryPath(home);
  const tmp = `${path}.tmp-${process.pid}-${randomUUID()}`;
  try {
    await writeFileAsync(tmp, JSON.stringify({ libraries: libs }, null, 2), { encoding: "utf-8", mode: 0o600 });
    await chmodAsync(tmp, 0o600);
    await renameRetryAsync(tmp, path);
  } catch (err: unknown) {
    try { await rmAsync(tmp, { force: true }); } catch { /* 清理失败不盖住原错误 */ }
    throw err;
  }
}

function isValidLibraryName(name: string): boolean {
  return Boolean(name.trim()) && !name.includes("/") && !name.includes("\\") && name !== "." && name !== "..";
}

/** 挂接名核（共用核）：默认取文件夹名，文案逐字一致。 */
function attachLibraryName(real: string, name?: string): string {
  const libName = (name ?? basename(real)).trim();
  if (!isValidLibraryName(libName)) throw new Error(`笔记库名无效：${libName}（不能含 / 或 \\，不能为空）`);
  return libName;
}

/** 重复挂接核（共用核）：同名/同文件夹文案逐字一致。 */
function assertLibraryAttachable(libs: NoteLibrary[], real: string, libName: string): void {
  if (libs.some((l) => l.name === libName)) throw new Error(`笔记库 ${libName} 已挂接（先 nyra notes detach ${libName} 再挂）`);
  if (libs.some((l) => resolve(l.path) === real)) throw new Error(`这个文件夹已挂接为 ${libs.find((l) => resolve(l.path) === real)?.name}，不用重复挂`);
}

/**
 * 挂上一个笔记库：文件夹必须已存在（空文件夹即新建库，已有 Obsidian 库
 * 直接读）。名字默认取文件夹名；同名或同一文件夹重复挂接都拒绝。
 * @deprecated 改用 attachNoteLibraryAsync。
 */
export function attachNoteLibrary(home: string, dir: string, name?: string): NoteLibrary {
  const abs = resolve(dir);
  let real: string;
  try {
    real = realpathSync(abs);
  } catch {
    throw new Error(`笔记库文件夹不存在：${dir}`);
  }
  if (!existsSync(real) || !statSync(real).isDirectory()) throw new Error(`笔记库须是一个文件夹：${dir}`);
  const libName = attachLibraryName(real, name);
  const libs = loadNoteLibraries(home);
  assertLibraryAttachable(libs, real, libName);
  const lib: NoteLibrary = { name: libName, path: real, added_at: new Date().toISOString() };
  libs.push(lib);
  saveNoteLibraries(home, libs);
  return lib;
}

/**
 * attachNoteLibrary 的 async 等价：realpath/stat/注册表
 * 读写全走 async 面，判定顺序与报错文案逐字一致。
 */
export async function attachNoteLibraryAsync(home: string, dir: string, name?: string): Promise<NoteLibrary> {
  const abs = resolve(dir);
  let real: string;
  try {
    real = await realpathAsync(abs);
  } catch {
    throw new Error(`笔记库文件夹不存在：${dir}`);
  }
  let isDirectory = false;
  try { isDirectory = (await statAsync(real)).isDirectory(); } catch { isDirectory = false; }
  if (!isDirectory) throw new Error(`笔记库须是一个文件夹：${dir}`);
  const libName = attachLibraryName(real, name);
  const libs = await loadNoteLibrariesAsync(home);
  assertLibraryAttachable(libs, real, libName);
  const lib: NoteLibrary = { name: libName, path: real, added_at: new Date().toISOString() };
  libs.push(lib);
  await saveNoteLibrariesAsync(home, libs);
  return lib;
}

/**
 * 取消挂接：只删注册表里的记录，文件夹里的笔记原样不动。
 * @deprecated 改用 detachNoteLibraryAsync。
 */
export function detachNoteLibrary(home: string, name: string): boolean {
  const libs = loadNoteLibraries(home);
  const next = libs.filter((l) => l.name !== name);
  if (next.length === libs.length) return false;
  saveNoteLibraries(home, next);
  return true;
}

/** detachNoteLibrary 的 async 等价：注册表读写走 async 面。 */
export async function detachNoteLibraryAsync(home: string, name: string): Promise<boolean> {
  const libs = await loadNoteLibrariesAsync(home);
  const next = libs.filter((l) => l.name !== name);
  if (next.length === libs.length) return false;
  await saveNoteLibrariesAsync(home, next);
  return true;
}

/** 默认库 = 注册表里的第一个；没挂任何库返回 null。 */
export function defaultNoteLibrary(home: string): NoteLibrary | null {
  return loadNoteLibraries(home)[0] ?? null;
}

/** 按名选库核（第 104 批抽出，sync/async 共用）：不给名用默认库。 */
function pickNoteLibrary(libs: NoteLibrary[], name?: string): NoteLibrary | null {
  if (!libs.length) return null;
  if (!name) return libs[0] ?? null;
  return libs.find((l) => l.name === name) ?? null;
}

/** 按名找库（不给名用默认库）；找不到返回 null。 */
export function resolveNoteLibrary(home: string, name?: string): NoteLibrary | null {
  return pickNoteLibrary(loadNoteLibraries(home), name);
}

/** resolveNoteLibrary 的 async 等价（第 104 批，内部用）。 */
async function resolveNoteLibraryAsync(home: string, name?: string): Promise<NoteLibrary | null> {
  return pickNoteLibrary(await loadNoteLibrariesAsync(home), name);
}

/** 一篇笔记：所属库 + 库内相对路径 + 绝对路径 + 标题。 */
export interface NoteFile {
  library: string;
  rel: string;
  abs: string;
  title: string;
}

function isWithin(base: string, target: string): boolean {
  // 第 103 批残余（第 104 批已结）：findNoteFile / resolveNoteWriteTarget /
  // @deprecated 保留兼容，本同步判定只供同步面，不再新增同步调用方。
  return isWithinCanonical(base, target);
}

/** isWithin 的 async 等价（第 104 批）：containment 走 pathGuard async 双生。 */
async function isWithinAsync(base: string, target: string): Promise<boolean> {
  return isWithinCanonicalAsync(base, target);
}

/** 库内相对路径一律用 /：Windows 的 relative() 会给 \，模型输出、CLI 显示与 [[链接]] 匹配都要用 /。 */
function toPosixRel(p: string): string {
  return p.split(sep).join("/");
}

/** 第 56 批：单篇笔记字节上限（读全文与扫描都用它）。 */
export function noteFileMaxBytes(): number {
  return limitFromEnv("NOTE_FILE_BYTES", 2 * 1024 * 1024, 1024, 256 * 1024 * 1024);
}

/** 只读文件头部（标题判定用，64KiB 足够 frontmatter + 一级标题）。 */
function readHeadText(abs: string, maxBytes = 64 * 1024): string {
  const fd = openSync(abs, "r");
  try {
    const size = statSync(abs).size;
    const len = Math.min(size, maxBytes);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, 0);
    return buf.toString("utf-8");
  } finally {
    closeSync(fd);
  }
}

function noteTitleFromFile(abs: string, fallback: string): string {
  try {
    return noteTitle(readHeadText(abs), fallback);
  } catch {
    return fallback;
  }
}

/** readHeadText 的 async 等价（第 104 批）：只读头部 64KiB 口径一致。 */
async function readHeadTextAsync(abs: string, maxBytes = 64 * 1024): Promise<string> {
  const fh = await openAsync(abs, "r");
  try {
    const size = (await fh.stat()).size;
    const len = Math.min(size, maxBytes);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, 0);
    return buf.toString("utf-8");
  } finally {
    await fh.close();
  }
}

/** noteTitleFromFile 的 async 等价（第 104 批）：读失败回落文件名。 */
async function noteTitleFromFileAsync(abs: string, fallback: string): Promise<string> {
  try {
    return noteTitle(await readHeadTextAsync(abs), fallback);
  } catch {
    return fallback;
  }
}

/** 单篇超限核（共用核）：报错文案逐字一致。 */
function assertNoteWithinLimit(abs: string, size: number): void {
  const maxBytes = noteFileMaxBytes();
  if (size > maxBytes) {
    throw new Error(`笔记太大（${size} 字节，超过上限 ${maxBytes} 字节，NYRA_LIMIT_NOTE_FILE_BYTES 可调）：请用 read_file 分段读 ${abs}`);
  }
}

/**
 * 读一篇笔记全文：stat 先行，超上限报错并指路 read_file 分段读，
 * 不整文件进内存。notes_read 工具与 CLI read 共用。
 * @deprecated 改用 readNoteTextAsync。
 */
export function readNoteText(abs: string): string {
  assertNoteWithinLimit(abs, statSync(abs).size);
  return readFileSync(abs, "utf-8");
}

/** readNoteText 的 async 等价：stat 先行、超限文案逐字一致。 */
export async function readNoteTextAsync(abs: string): Promise<string> {
  assertNoteWithinLimit(abs, (await statAsync(abs)).size);
  return readFileAsync(abs, "utf-8");
}

/**
 * 递归列出库里全部 .md 笔记（跳过隐藏目录如 .obsidian / .git 与
 * node_modules）；按相对路径排好序。第 56 批：扫描文件数/累计字节/
 * 单文件字节封顶，walk 时 stat 累计，超限跳过并计数明示（stderr），
 * 标题只读头部 64KiB。
 */
function listNoteFilesCapped(lib: NoteLibrary): { files: NoteFile[]; skipped: number } {
  const maxFiles = limitFromEnv("NOTES_SCAN_FILES", 5000, 1, 1000000);
  const maxBytes = limitFromEnv("NOTES_SCAN_BYTES", 32 * 1024 * 1024, 1024, 4 * 1024 * 1024 * 1024);
  const maxFileBytes = noteFileMaxBytes();
  const out: NoteFile[] = [];
  let scannedBytes = 0;
  let skipped = 0;
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
        walk(abs);
      } else if (entry.isFile() && extname(entry.name).toLowerCase() === ".md") {
        let size = 0;
        try { size = statSync(abs).size; } catch { skipped += 1; continue; }
        if (out.length >= maxFiles || size > maxFileBytes || scannedBytes + size > maxBytes) {
          skipped += 1;
          continue;
        }
        scannedBytes += size;
        const rel = toPosixRel(relative(lib.path, abs));
        const title = noteTitleFromFile(abs, basename(entry.name, extname(entry.name)));
        out.push({ library: lib.name, rel, abs, title });
      }
    }
  };
  walk(lib.path);
  return { files: out, skipped };
}

/** 扫描超限明示（第 104 批抽出，sync/async 共用）：文案逐字一致。 */
function warnSkippedNoteFiles(lib: NoteLibrary, skipped: number): void {
  if (skipped > 0) {
    console.error(`笔记库 ${lib.name} 扫描已达上限（文件数/累计字节/单文件大小，NYRA_LIMIT_NOTES_SCAN_FILES / NYRA_LIMIT_NOTES_SCAN_BYTES / NYRA_LIMIT_NOTE_FILE_BYTES 可调），另有 ${skipped} 篇笔记未列入`);
  }
}

/**
 * 列出库里全部 .md 笔记（扫描封顶与超限明示见 listNoteFilesCapped）。
 * @deprecated 改用 listNoteFilesAsync。
 */
export function listNoteFiles(lib: NoteLibrary): NoteFile[] {
  const { files, skipped } = listNoteFilesCapped(lib);
  warnSkippedNoteFiles(lib, skipped);
  return files;
}

/** listNoteFilesCapped 的 async 等价（第 104 批）：跳过规则、封顶计数、
 * 排序与标题头部读口径逐字一致，walk 顺序串行与同步版相同。 */
async function listNoteFilesCappedAsync(lib: NoteLibrary): Promise<{ files: NoteFile[]; skipped: number }> {
  const maxFiles = limitFromEnv("NOTES_SCAN_FILES", 5000, 1, 1000000);
  const maxBytes = limitFromEnv("NOTES_SCAN_BYTES", 32 * 1024 * 1024, 1024, 4 * 1024 * 1024 * 1024);
  const maxFileBytes = noteFileMaxBytes();
  const out: NoteFile[] = [];
  let scannedBytes = 0;
  let skipped = 0;
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdirAsync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
        await walk(abs);
      } else if (entry.isFile() && extname(entry.name).toLowerCase() === ".md") {
        let size = 0;
        try { size = (await statAsync(abs)).size; } catch { skipped += 1; continue; }
        if (out.length >= maxFiles || size > maxFileBytes || scannedBytes + size > maxBytes) {
          skipped += 1;
          continue;
        }
        scannedBytes += size;
        const rel = toPosixRel(relative(lib.path, abs));
        const title = await noteTitleFromFileAsync(abs, basename(entry.name, extname(entry.name)));
        out.push({ library: lib.name, rel, abs, title });
      }
    }
  };
  await walk(lib.path);
  return { files: out, skipped };
}

/** listNoteFiles 的 async 等价（第 104 批双生、第105批改导出）：超限明示同口径。 */
export async function listNoteFilesAsync(lib: NoteLibrary): Promise<NoteFile[]> {
  const { files, skipped } = await listNoteFilesCappedAsync(lib);
  warnSkippedNoteFiles(lib, skipped);
  return files;
}

export interface NoteFrontmatter {
  title?: string | undefined;
  tags: string[];
}

/** 只解析 frontmatter 里的 title 与 tags（`---` 块；tags 支持 `[a, b]`、逗号分隔与 `- ` 列表）。 */
export function parseNoteFrontmatter(text: string): NoteFrontmatter {
  const tags: string[] = [];
  let title: string | undefined;
  if (!text.startsWith("---\n") && !text.startsWith("---\r\n")) return { tags };
  const end = text.indexOf("\n---", 3);
  if (end === -1) return { tags };
  const block = text.slice(4, end);
  const lines = block.split("\n");
  let inTagList = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (inTagList) {
      const item = line.match(/^-\s+(.+)$/);
      if (item) {
        const tag = item[1]!.trim().replace(/^["']|["']$/g, "");
        if (tag) tags.push(tag);
        continue;
      }
      inTagList = false;
    }
    const kv = line.match(/^([A-Za-z_-]+):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1]!.toLowerCase();
    const value = kv[2]!.trim();
    if (key === "title" && value) {
      title = value.replace(/^["']|["']$/g, "").trim();
    } else if (key === "tags") {
      if (!value) {
        inTagList = true;
      } else {
        const inner = value.replace(/^\[|\]$/g, "");
        for (const part of inner.split(",")) {
          const tag = part.trim().replace(/^["']|["']$/g, "");
          if (tag) tags.push(tag);
        }
      }
    }
  }
  return { title, tags };
}

/** 去掉开头的 frontmatter 块（`---` … `---`）；没有则原样返回。 */
export function stripNoteFrontmatter(text: string): string {
  if (!text.startsWith("---\n") && !text.startsWith("---\r\n")) return text;
  const end = text.indexOf("\n---", 3);
  if (end === -1) return text;
  const after = text.indexOf("\n", end + 4);
  return after === -1 ? "" : text.slice(after + 1);
}

/** 笔记标题：frontmatter title → 第一个一级标题 → 文件名。 */
export function noteTitle(text: string, fallback: string): string {
  const fm = parseNoteFrontmatter(text);
  if (fm.title) return fm.title;
  for (const line of text.split("\n")) {
    const m = line.match(/^#\s+(.+)$/);
    if (m) return m[1]!.trim();
  }
  return fallback;
}

function stripFencedCode(text: string): string {
  return text.replace(/```[\s\S]*?```/g, "").replace(/~~~[\s\S]*?~~~/g, "");
}

/** 标签：frontmatter tags + 行内 #tag（围栏代码块里的不算，`# ` 标题不算）。 */
export function extractNoteTags(text: string): string[] {
  const seen = new Set<string>();
  for (const tag of parseNoteFrontmatter(text).tags) seen.add(tag);
  const body = stripFencedCode(stripNoteFrontmatter(text));
  for (const m of body.matchAll(/(?:^|[^\p{L}\p{N}_-])#([\p{L}\p{N}_-]+)/gu)) {
    const tag = m[1];
    if (tag) seen.add(tag);
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}

/** 双向链接目标：[[目标]] 与 [[目标|别名]] 都只取目标部分。 */
export function extractNoteLinks(text: string): string[] {
  const out: string[] = [];
  for (const m of stripFencedCode(text).matchAll(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)) {
    const target = (m[1] ?? "").trim();
    if (target) out.push(target);
  }
  return [...new Set(out)];
}

export interface NoteHit {
  library: string;
  rel: string;
  title: string;
  score: number;
  excerpt: string;
}

function excerptFor(text: string, keywords: string[]): string {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const lower = keywords.map((k) => k.toLowerCase());
  for (const line of lines) {
    const l = line.toLowerCase();
    if (lower.some((k) => l.includes(k))) {
      const clean = line.replace(/^#+\s*/, "").replace(/^[-*]\s*/, "");
      return clean.length > 120 ? `${clean.slice(0, 120)}…` : clean;
    }
  }
  const first = lines.find((l) => !l.startsWith("#")) ?? lines[0] ?? "";
  const clean = first.replace(/^[-*]\s*/, "");
  return clean.length > 120 ? `${clean.slice(0, 120)}…` : clean;
}

/** 搜索关键词核（共用核）：空关键词文案逐字一致。 */
function parseSearchKeywords(query: string): string[] {
  const keywords = query.split(/\s+/).map((k) => k.trim()).filter(Boolean);
  if (!keywords.length) throw new Error("搜索关键词不能为空");
  return keywords;
}

/** 计分核（共用核）：标题 +3、标签 +2、正文 +1，
 * 每关键词每栏只计一次；零分回 null。 */
function scoreNoteHit(lib: NoteLibrary, file: NoteFile, text: string, keywords: string[]): NoteHit | null {
  const titleLower = file.title.toLowerCase();
  const tags = extractNoteTags(text).map((t) => t.toLowerCase());
  const bodyLower = stripNoteFrontmatter(text).toLowerCase();
  let score = 0;
  for (const kw of keywords) {
    const k = kw.toLowerCase();
    if (titleLower.includes(k)) score += 3;
    if (tags.some((t) => t.includes(k))) score += 2;
    if (bodyLower.includes(k)) score += 1;
  }
  if (score <= 0) return null;
  return { library: lib.name, rel: file.rel, title: file.title, score, excerpt: excerptFor(text, keywords) };
}

/** 搜索扫描超限明示（共用核）：stderr 文案逐字一致。 */
function warnSkippedSearchFiles(skippedTotal: number): void {
  if (skippedTotal > 0) {
    console.error(`笔记搜索扫描已达上限（NYRA_LIMIT_NOTES_SCAN_FILES / NYRA_LIMIT_NOTES_SCAN_BYTES / NYRA_LIMIT_NOTE_FILE_BYTES 可调），另有 ${skippedTotal} 篇笔记未搜索`);
  }
}

/** 搜索收尾核（共用核）：分数降序、同分按库名与
 * 路径排，limit 夹在 1..20（默认 10）。 */
function finishSearchHits(hits: NoteHit[], limitOpt?: number): NoteHit[] {
  const limit = Math.min(Math.max(limitOpt ?? 10, 1), 20);
  hits.sort((a, b) => b.score - a.score || a.library.localeCompare(b.library) || a.rel.localeCompare(b.rel));
  return hits.slice(0, limit);
}

/**
 * 就地搜笔记：按关键词计分（标题命中 +3、标签 +2、正文 +1，每关键词每栏
 * 只计一次），分数高的在前，同分按库名与路径排。默认最多 10 条，上限 20。
 * @deprecated 改用 searchNotesAsync。
 */
export function searchNotes(home: string, query: string, opts?: { library?: string | undefined; limit?: number | undefined }): NoteHit[] {
  const keywords = parseSearchKeywords(query);
  const libs = selectNoteLibraries(loadNoteLibraries(home), opts?.library);
  const hits: NoteHit[] = [];
  let skippedTotal = 0;
  for (const lib of libs) {
    const { files, skipped } = listNoteFilesCapped(lib);
    skippedTotal += skipped;
    for (const file of files) {
      let text: string;
      try {
        text = readNoteText(file.abs);
      } catch {
        continue;
      }
      const hit = scoreNoteHit(lib, file, text, keywords);
      if (hit) hits.push(hit);
    }
  }
  warnSkippedSearchFiles(skippedTotal);
  return finishSearchHits(hits, opts?.limit);
}

/**
 * searchNotes 的 async 等价：注册表读、扫描与逐篇读全走
 * async 面；计分/选库/超限明示/排序收尾共用核，文案逐字一致，扫描
 * 顺序串行与同步版相同（同分排序与 skipped 计数口径不变）。
 */
export async function searchNotesAsync(home: string, query: string, opts?: { library?: string | undefined; limit?: number | undefined }): Promise<NoteHit[]> {
  const keywords = parseSearchKeywords(query);
  const libs = selectNoteLibraries(await loadNoteLibrariesAsync(home), opts?.library);
  const hits: NoteHit[] = [];
  let skippedTotal = 0;
  for (const lib of libs) {
    const { files, skipped } = await listNoteFilesCappedAsync(lib);
    skippedTotal += skipped;
    for (const file of files) {
      let text: string;
      try {
        text = await readNoteTextAsync(file.abs);
      } catch {
        continue;
      }
      const hit = scoreNoteHit(lib, file, text, keywords);
      if (hit) hits.push(hit);
    }
  }
  warnSkippedSearchFiles(skippedTotal);
  return finishSearchHits(hits, opts?.limit);
}

/** 按名收窄库清单核（第 104 批抽出，sync/async 共用）：报错文案逐字一致。 */
function selectNoteLibraries(libs: NoteLibrary[], libraryName?: string): NoteLibrary[] {
  if (libraryName) {
    const lib = libs.find((l) => l.name === libraryName);
    if (!lib) throw new Error(`没有名为 ${libraryName} 的笔记库（先 nyra notes list 看看）`);
    return [lib];
  }
  if (!libs.length) throw new Error("还没挂任何笔记库（先 nyra notes attach <文件夹> 挂一个）");
  return libs;
}

/** 标题命中收尾核（第 104 批抽出，sync/async 共用）：重名报错文案逐字一致。 */
function finishTitleMatch(matches: NoteFile[], trimmed: string): NoteFile | null {
  if (matches.length > 1) {
    throw new Error(`标题 ${trimmed} 有 ${matches.length} 篇同名笔记：${matches.map((m) => `${m.library}/${m.rel}`).join("、")}（用路径指明是哪一篇）`);
  }
  return matches[0] ?? null;
}

/** ref 是否按库内相对路径找（第 104 批抽出，sync/async 共用）。 */
function isNotePathRef(trimmed: string): boolean {
  return trimmed.includes("/") || trimmed.includes("\\") || trimmed.toLowerCase().endsWith(".md");
}

/**
 * 按路径或标题找一篇笔记：含 `/` 或以 .md 结尾按库内相对路径找；否则按
 * 标题或文件名找。标题重名时报错并列出候选，不瞎猜。
 * @deprecated 第 104 批登记：async 路径改用 findNoteFileAsync。
 */
export function findNoteFile(home: string, ref: string, libraryName?: string): NoteFile | null {
  const trimmed = ref.trim();
  if (!trimmed) throw new Error("须给笔记路径或标题");
  const libs = selectNoteLibraries(loadNoteLibraries(home), libraryName);
  if (isNotePathRef(trimmed)) {
    const rel = trimmed.replace(/\\/g, "/");
    for (const lib of libs) {
      const abs = resolve(lib.path, rel);
      if (!isWithin(lib.path, abs)) continue;
      if (existsSync(abs) && statSync(abs).isFile()) {
        const title = noteTitleFromFile(abs, basename(abs, extname(abs)));
        return { library: lib.name, rel: toPosixRel(relative(lib.path, abs)), abs, title };
      }
    }
    return null;
  }
  const lower = trimmed.toLowerCase();
  const matches: NoteFile[] = [];
  for (const lib of libs) {
    for (const file of listNoteFiles(lib)) {
      if (file.title.toLowerCase() === lower || basename(file.rel, ".md").toLowerCase() === lower) {
        matches.push(file);
      }
    }
  }
  return finishTitleMatch(matches, trimmed);
}

/**
 * findNoteFile 的 async 等价（第 104 批）：注册表读、containment
 * （isWithinCanonicalAsync）、扫描与标题读全走 async 面；路径/标题
 * 判定与报错文案逐字一致。
 */
export async function findNoteFileAsync(home: string, ref: string, libraryName?: string): Promise<NoteFile | null> {
  const trimmed = ref.trim();
  if (!trimmed) throw new Error("须给笔记路径或标题");
  const libs = selectNoteLibraries(await loadNoteLibrariesAsync(home), libraryName);
  if (isNotePathRef(trimmed)) {
    const rel = trimmed.replace(/\\/g, "/");
    for (const lib of libs) {
      const abs = resolve(lib.path, rel);
      if (!(await isWithinAsync(lib.path, abs))) continue;
      let isFile = false;
      try { isFile = (await statAsync(abs)).isFile(); } catch { isFile = false; }
      if (isFile) {
        const title = await noteTitleFromFileAsync(abs, basename(abs, extname(abs)));
        return { library: lib.name, rel: toPosixRel(relative(lib.path, abs)), abs, title };
      }
    }
    return null;
  }
  const lower = trimmed.toLowerCase();
  const matches: NoteFile[] = [];
  for (const lib of libs) {
    for (const file of await listNoteFilesAsync(lib)) {
      if (file.title.toLowerCase() === lower || basename(file.rel, ".md").toLowerCase() === lower) {
        matches.push(file);
      }
    }
  }
  return finishTitleMatch(matches, trimmed);
}

/** 标题转文件名：禁 /\\:*?"<>| 与控制字符，禁 . 与 ..，超长截断；转完为空直接报错。 */
export function sanitizeNoteFilename(title: string): string {
  let name = title.trim().replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "");
  if (name === "." || name === ".." || !name) throw new Error(`标题 ${title} 转不成文件名（禁 / \\ : * ? " < > | 与控制字符）`);
  if (name.length > 100) name = name.slice(0, 100).replace(/-+$/, "");
  return `${name}.md`;
}

/**
 * 写目标词法计划核（第 104 批抽出，sync/async 共用）：只算 abs 与是否
 * 须做 containment 判定；相对路径/缺目标报错文案逐字一致，越界判定
 * 本身由调用方走同步/async 守卫、文案同为「笔记路径越出笔记库：<path>」。
 */
function planNoteWriteTarget(
  lib: NoteLibrary,
  opts: { title?: string | undefined; path?: string | undefined },
): { abs: string; checkWithin: boolean } {
  if (opts.path) {
    const rel = opts.path.trim().replace(/\\/g, "/");
    if (rel.startsWith("/") || /^[A-Za-z]:/.test(rel)) throw new Error(`笔记路径须是库内相对路径：${opts.path}`);
    const withExt = rel.toLowerCase().endsWith(".md") ? rel : `${rel}.md`;
    return { abs: resolve(lib.path, withExt), checkWithin: true };
  }
  if (opts.title) {
    return { abs: join(lib.path, sanitizeNoteFilename(opts.title)), checkWithin: false };
  }
  throw new Error("写笔记须给 title（标题）或 path（库内相对路径）之一");
}

/**
 * 写笔记的目标解析（只算路径、不写文件）：供模型工具先校验、再审批、再写，
 * 避免批了一个写不成的目标。路径规则与 writeNoteFile 同一份。
 * @deprecated 第 104 批登记：async 路径改用 resolveNoteWriteTargetAsync。
 */
export function resolveNoteWriteTarget(
  home: string,
  opts: { library?: string | undefined; title?: string | undefined; path?: string | undefined },
): { library: NoteLibrary; abs: string } {
  const lib = resolveNoteLibrary(home, opts.library);
  if (!lib) throw new Error("还没挂任何笔记库（先 nyra notes attach <文件夹> 挂一个）");
  const { abs, checkWithin } = planNoteWriteTarget(lib, opts);
  if (checkWithin && !isWithin(lib.path, abs)) throw new Error(`笔记路径越出笔记库：${opts.path}`);
  return { library: lib, abs };
}

/**
 * resolveNoteWriteTarget 的 async 等价（第 104 批）：注册表读与
 * containment（isWithinCanonicalAsync）走 async 面，判定文案逐字一致。
 */
export async function resolveNoteWriteTargetAsync(
  home: string,
  opts: { library?: string | undefined; title?: string | undefined; path?: string | undefined },
): Promise<{ library: NoteLibrary; abs: string }> {
  const lib = await resolveNoteLibraryAsync(home, opts.library);
  if (!lib) throw new Error("还没挂任何笔记库（先 nyra notes attach <文件夹> 挂一个）");
  const { abs, checkWithin } = planNoteWriteTarget(lib, opts);
  if (checkWithin && !(await isWithinAsync(lib.path, abs))) throw new Error(`笔记路径越出笔记库：${opts.path}`);
  return { library: lib, abs };
}

/**
 * 写一篇笔记：给 path 就写库内指定路径（须在库里，.md 后缀可省），给 title
 * 就写库根目录下 `<标题>.md`；两者都不给报错。append=true 时追加到已有文件
 * 末尾（不存在则新建）；默认覆盖整篇。只写进笔记库，不写库外。
 * @deprecated 第 104 批登记：async 路径改用 writeNoteFileAsync。
 */
export function writeNoteFile(
  home: string,
  opts: { library?: string | undefined; title?: string | undefined; path?: string | undefined; content: string; append?: boolean },
): { file: NoteFile; created: boolean } {
  if (!opts.content.trim()) throw new Error("笔记内容不能为空");
  const { library: lib, abs } = resolveNoteWriteTarget(home, opts);
  const existed = existsSync(abs) && statSync(abs).isFile();
  mkdirSync(dirname(abs), { recursive: true });
  if (!isWithin(lib.path, abs)) throw new Error(`笔记路径越出笔记库：${abs}`);
  // 第 103 批残余（第 104 批已结）：writeNoteFileAsync 已落地并走
  // assertNotSymlinkAsync；同步版 @deprecated 保留兼容，此处同步守卫
  assertNotSymlink(abs, abs);
  if (opts.append && existed) {
    const size = statSync(abs).size;
    let sepText = "\n\n";
    if (size > 0) {
      const fd = openSync(abs, "r");
      try {
        const last = Buffer.alloc(1);
        readSync(fd, last, 0, 1, size - 1);
        sepText = last[0] === 0x0a ? "\n" : "\n\n";
      } finally {
        closeSync(fd);
      }
    } else {
      sepText = "";
    }
    appendFileSync(abs, `${sepText}${opts.content.trim()}\n`, "utf-8");
  } else {
    writeFileSync(abs, `${opts.content.trim()}\n`, { encoding: "utf-8", mode: 0o600 });
  }
  const title = noteTitleFromFile(abs, basename(abs, ".md"));
  return { file: { library: lib.name, rel: toPosixRel(relative(lib.path, abs)), abs, title }, created: !existed };
}

/**
 * writeNoteFile 的 async 等价（第 104 批）：目标解析、落盘前 containment
 * 复验（isWithinCanonicalAsync）、末段软链拒绝（assertNotSymlinkAsync，
 * 悬空链接同拒）、追加尾字节判定与写入全走 async 面；判定顺序与
 * 报错文案逐字一致。
 */
export async function writeNoteFileAsync(
  home: string,
  opts: { library?: string | undefined; title?: string | undefined; path?: string | undefined; content: string; append?: boolean },
): Promise<{ file: NoteFile; created: boolean }> {
  if (!opts.content.trim()) throw new Error("笔记内容不能为空");
  const { library: lib, abs } = await resolveNoteWriteTargetAsync(home, opts);
  let existed = false;
  try { existed = (await statAsync(abs)).isFile(); } catch { existed = false; }
  await mkdirAsync(dirname(abs), { recursive: true });
  if (!(await isWithinAsync(lib.path, abs))) throw new Error(`笔记路径越出笔记库：${abs}`);
  await assertNotSymlinkAsync(abs, abs);
  if (opts.append && existed) {
    const size = (await statAsync(abs)).size;
    let sepText = "\n\n";
    if (size > 0) {
      const fh = await openAsync(abs, "r");
      try {
        const last = Buffer.alloc(1);
        await fh.read(last, 0, 1, size - 1);
        sepText = last[0] === 0x0a ? "\n" : "\n\n";
      } finally {
        await fh.close();
      }
    } else {
      sepText = "";
    }
    await appendFileAsync(abs, `${sepText}${opts.content.trim()}\n`, "utf-8");
  } else {
    await writeFileAsync(abs, `${opts.content.trim()}\n`, { encoding: "utf-8", mode: 0o600 });
  }
  const title = await noteTitleFromFileAsync(abs, basename(abs, ".md"));
  return { file: { library: lib.name, rel: toPosixRel(relative(lib.path, abs)), abs, title }, created: !existed };
}

/** 反向链接目标键核（共用核）：文件名、库内
 * 相对路径（带/不带 .md）与标题任一命中即算指向目标。 */
function backlinkTargetKeys(target: NoteFile): string[] {
  return [basename(target.rel, ".md"), target.rel.replace(/\.md$/i, ""), target.rel, target.title];
}

/** 链接命中核（共用核）。 */
function textLinksToTarget(text: string, keys: string[]): boolean {
  return extractNoteLinks(text).some((l) => keys.includes(l));
}

/**
 * 反向链接：全库扫描，找出所有 [[链接]] 指向这篇笔记的笔记。
 * @deprecated 改用 noteBacklinksAsync。
 */
export function noteBacklinks(home: string, ref: string, libraryName?: string): NoteFile[] {
  const target = findNoteFile(home, ref, libraryName);
  if (!target) return [];
  const keys = backlinkTargetKeys(target);
  const out: NoteFile[] = [];
  for (const lib of loadNoteLibraries(home)) {
    for (const file of listNoteFiles(lib)) {
      if (file.abs === target.abs) continue;
      let text: string;
      try {
        text = readNoteText(file.abs);
      } catch {
        continue;
      }
      if (textLinksToTarget(text, keys)) out.push(file);
    }
  }
  return out;
}

/**
 * noteBacklinks 的 async 等价：目标查找、注册表读、扫描
 * （含超限 stderr 明示）与逐篇读全走 async 面，链接命中核共用，
 * 扫描顺序串行与同步版相同。
 */
export async function noteBacklinksAsync(home: string, ref: string, libraryName?: string): Promise<NoteFile[]> {
  const target = await findNoteFileAsync(home, ref, libraryName);
  if (!target) return [];
  const keys = backlinkTargetKeys(target);
  const out: NoteFile[] = [];
  for (const lib of await loadNoteLibrariesAsync(home)) {
    for (const file of await listNoteFilesAsync(lib)) {
      if (file.abs === target.abs) continue;
      let text: string;
      try {
        text = await readNoteTextAsync(file.abs);
      } catch {
        continue;
      }
      if (textLinksToTarget(text, keys)) out.push(file);
    }
  }
  return out;
}


function flagValue(argv: string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  return idx !== -1 ? argv[idx + 1] : undefined;
}

function notesUsage(): string {
  return [
    "用法：nyra notes <attach|list|detach|search|read|new|write|tags|links> [选项]",
    "  attach <文件夹> [--name <名>]   挂上一个笔记库（空文件夹即新建库，已有 Obsidian 库直接读，不导入、不复制）",
    "  list                            列出已挂的笔记库",
    "  detach <名>                     取消挂接（只删注册记录，文件夹里的笔记不动）",
    "  search <关键词> [--library <名>] [--limit <n>]   就地搜笔记（标题 +3、标签 +2、正文 +1）",
    "  read <路径或标题> [--library <名>]               读一篇笔记全文",
    "  new <标题> [--library <名>]                     新建一篇空笔记（只有一级标题）",
    "  write <标题或路径> --content <内容> [--library <名>] [--append]   写一篇笔记（标题进库根目录，路径可带子目录；--append 追加）",
    "  tags [--library <名>]           列出标签与篇数",
    "  links <路径或标题> [--library <名>]              列出这篇笔记的出链与反向链接",
  ].join("\n");
}

export async function notesMain(argv: string[], home: string): Promise<number> {
  const cmd = argv[0];
  try {
    if (!cmd) {
      process.stdout.write(`${notesUsage()}\n`);
      return 2;
    }
    if (cmd === "attach") {
      const dir = argv[1];
      if (!dir) {
        process.stderr.write("错误：用法：nyra notes attach <文件夹> [--name <名>]\n");
        return 2;
      }
      const lib = await attachNoteLibraryAsync(home, dir, flagValue(argv, "--name"));
      const count = (await listNoteFilesAsync(lib)).length;
      process.stdout.write(`已挂上笔记库 ${lib.name}：${lib.path}${count ? `（已有 ${count} 篇笔记）` : "（空文件夹，已当作新建库）"}\n`);
      return 0;
    }
    if (cmd === "list") {
      const libs = await loadNoteLibrariesAsync(home);
      if (!libs.length) {
        process.stdout.write("还没有笔记库，用 `nyra notes attach <文件夹>` 挂一个。\n");
        return 0;
      }
      for (const lib of libs) {
        const count = (await listNoteFilesAsync(lib)).length;
        process.stdout.write(`- ${lib.name}\t${lib.path}\t${count} 篇笔记${lib === libs[0] ? "\t（默认库）" : ""}\n`);
      }
      return 0;
    }
    if (cmd === "detach") {
      const name = argv[1];
      if (!name) {
        process.stderr.write("错误：用法：nyra notes detach <名>\n");
        return 2;
      }
      if (!(await detachNoteLibraryAsync(home, name))) {
        process.stderr.write(`错误：没有名为 ${name} 的笔记库\n`);
        return 1;
      }
      process.stdout.write(`已取消挂接 ${name}（文件夹里的笔记没动）\n`);
      return 0;
    }
    if (cmd === "search") {
      const query = argv[1];
      if (!query) {
        process.stderr.write("错误：用法：nyra notes search <关键词> [--library <名>] [--limit <n>]\n");
        return 2;
      }
      const limitRaw = flagValue(argv, "--limit");
      const limit = limitRaw ? Number(limitRaw) : undefined;
      if (limitRaw && (!Number.isInteger(limit) || (limit as number) < 1)) {
        process.stderr.write("错误：--limit 须是正整数\n");
        return 2;
      }
      const hits = await searchNotesAsync(home, query, { library: flagValue(argv, "--library"), limit });
      if (!hits.length) {
        process.stdout.write(`没有命中 ${query} 的笔记\n`);
        return 0;
      }
      for (const hit of hits) {
        process.stdout.write(`- [${hit.library}] ${hit.rel}（${hit.title}，${hit.score} 分）：${hit.excerpt}\n`);
      }
      return 0;
    }
    if (cmd === "read") {
      const ref = argv[1];
      if (!ref) {
        process.stderr.write("错误：用法：nyra notes read <路径或标题> [--library <名>]\n");
        return 2;
      }
      const file = await findNoteFileAsync(home, ref, flagValue(argv, "--library"));
      if (!file) {
        process.stderr.write(`错误：找不到笔记 ${ref}\n`);
        return 1;
      }
      process.stdout.write(await readNoteTextAsync(file.abs));
      return 0;
    }
    if (cmd === "new") {
      const title = argv[1];
      if (!title) {
        process.stderr.write("错误：用法：nyra notes new <标题> [--library <名>]\n");
        return 2;
      }
      const { file } = await writeNoteFileAsync(home, { library: flagValue(argv, "--library"), title, content: `# ${title}` });
      process.stdout.write(`已新建笔记：[${file.library}] ${file.rel}\n`);
      return 0;
    }
    if (cmd === "write") {
      const ref = argv[1];
      const content = flagValue(argv, "--content");
      if (!ref || content === undefined) {
        process.stderr.write("错误：用法：nyra notes write <标题或路径> --content <内容> [--library <名>] [--append]\n");
        return 2;
      }
      const isPath = ref.includes("/") || ref.includes("\\") || ref.toLowerCase().endsWith(".md");
      const { file, created } = await writeNoteFileAsync(home, {
        library: flagValue(argv, "--library"),
        ...(isPath ? { path: ref } : { title: ref }),
        content,
        append: argv.includes("--append"),
      });
      process.stdout.write(`${created ? "已新建" : argv.includes("--append") ? "已追加到" : "已覆盖"}笔记：[${file.library}] ${file.rel}\n`);
      return 0;
    }
    if (cmd === "tags") {
      const libName = flagValue(argv, "--library");
      const libs = selectNoteLibraries(await loadNoteLibrariesAsync(home), libName);
      const counts = new Map<string, number>();
      for (const lib of libs) {
        for (const file of await listNoteFilesAsync(lib)) {
          let text: string;
          try {
            text = await readNoteTextAsync(file.abs);
          } catch {
            continue;
          }
          for (const tag of extractNoteTags(text)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
        }
      }
      if (!counts.size) {
        process.stdout.write("还没有任何标签\n");
        return 0;
      }
      for (const [tag, count] of [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
        process.stdout.write(`- #${tag}\t${count} 篇\n`);
      }
      return 0;
    }
    if (cmd === "links") {
      const ref = argv[1];
      if (!ref) {
        process.stderr.write("错误：用法：nyra notes links <路径或标题> [--library <名>]\n");
        return 2;
      }
      const libName = flagValue(argv, "--library");
      const file = await findNoteFileAsync(home, ref, libName);
      if (!file) {
        process.stderr.write(`错误：找不到笔记 ${ref}\n`);
        return 1;
      }
      const text = await readNoteTextAsync(file.abs);
      const outgoing = extractNoteLinks(text);
      const incoming = await noteBacklinksAsync(home, ref, libName);
      process.stdout.write(`[${file.library}] ${file.rel}（${file.title}）\n`);
      process.stdout.write(`出链：${outgoing.length ? outgoing.join("、") : "无"}\n`);
      process.stdout.write(`反向链接：${incoming.length ? incoming.map((f) => `[${f.library}] ${f.rel}`).join("、") : "无"}\n`);
      return 0;
    }
    process.stderr.write(`错误：未知子命令 ${cmd}\n${notesUsage()}\n`);
    return 2;
  } catch (err: unknown) {
    process.stderr.write(`错误：${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}
