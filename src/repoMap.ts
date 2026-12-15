// src/repoMap.ts — 轻量 Repo Map（缺口 24 第一批）。
//
// 目标：给规划阶段的强推理模型一份"代码地图"——每个文件只抽函数/类签名，
// 不喂正文，让模型一眼看清项目结构、定位要改的文件，而不是靠瞎猜或整仓
// 扫描。这是省 token 的核心：一次规划要把整段上下文喂给强推理模型，正文
// 体积远大于签名，只留签名能把成本压到 ~1k token 以内。
//
// 设计纪律（与 Python 版对齐"不引重依赖、宁可少报不可错报"）：
//   - **不引 tree-sitter**：用语言感知的正则启发式抽签名。签名拿不准就跳过，
//     绝不做半截签名（宁可漏，不可错）。
//   - **默认 ~1000 token 预算**：按 4 字符 ≈ 1 token 的粗口径估算（与
//     agent.ts 的 estimated 口径一致），超了就按优先级裁剪（先砍注释，再砍
//     低信号文件的签名，最后截断单文件）。
//   - **纯函数 + 只读**：不 spawn、不联网、不改状态；文件系统访问由调用方
//     决定（可传入自定义 readFile，便于测试与后端隔离）。
//   - **尊重 .gitignore 级跳过**：node_modules/.git/构建产物等恒跳过。

import { closeSync, existsSync, lstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { isWithinCanonical } from "./pathGuard.ts";
import { limitFromEnv } from "./resourceLimits.ts";

/** 恒跳过的目录（无论语言）。 */
export const REPO_MAP_SKIP_DIRS = new Set([
  ".git", "node_modules", "dist", "build", "out", ".next", ".nuxt", ".cache",
  "__pycache__", ".venv", "venv", ".idea", ".vscode", ".nyra", "coverage",
  "target", ".gradle", "vendor", "bower_components",
]);

/** 参与 repo map 的文件扩展名（按语言分组）。 */
export const REPO_MAP_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".go", ".rs", ".java", ".kt", ".kts",
  ".c", ".h", ".cc", ".cpp", ".hpp", ".cs", ".rb", ".php",
]);

/** 单文件最大读取字节（超了只读前 N 字节，避免把大文件整个读进内存）。 */
export const REPO_MAP_MAX_FILE_BYTES = 256 * 1024;

/** 默认 token 预算（按 4 字符 ≈ 1 token 估算，约 4000 字符）。 */
export const REPO_MAP_DEFAULT_TOKEN_BUDGET = 1000;

/** 单文件最多保留的签名行数（签名太多时截断，避免单个大文件吃掉整个预算）。 */
export const REPO_MAP_MAX_SIGS_PER_FILE = 60;

const CHARS_PER_TOKEN = 4;

export interface RepoMapOptions {
  /** 工作目录（repo 根）。 */
  workdir: string;
  /** token 预算（默认 1000）。 */
  tokenBudget?: number;
  /** 额外要包含的目录（如 --add-dir），默认空。 */
  extraDirs?: string[];
  /** 是否包含文件头部的包/导入级注释（低信号，默认关）。 */
  includeComments?: boolean;
  /** 注入只读文件（测试/后端隔离用）；回调收到的是相对工作目录的路径（正斜杠）；不传走 node:fs。 */
  readFile?: (relPath: string) => string | null;
  /** 只列出这些文件（不递归扫描）；用于"只 map 特定文件"。路径相对工作目录（正斜杠）。 */
  files?: string[];
}

export interface RepoMapResult {
  /** 拼好的 repo map 文本（Markdown）。 */
  text: string;
  /** 估算 token 数（4 字符 ≈ 1 token）。 */
  estimatedTokens: number;
  /** 参与的文件数。 */
  fileCount: number;
  /** 抽到的签名总数。 */
  sigCount: number;
  /** 是否因预算被截断。 */
  truncated: boolean;
  /** 扫描是否因深度/条目/候选文件上限被截断（第 56 批，不静默）。 */
  scanTruncated: boolean;
  /** 扫描截断说明（scanTruncated 时给调用方拼进可见文本）。 */
  scanNote?: string;
}

/** listRepoMapFiles 的截断回传（out 参数，保持 string[] 返回兼容）。 */
export interface RepoMapScanInfo {
  truncated: boolean;
  note?: string;
}

/**
 * 抽一个文件里的函数/类/接口/类型签名（语言感知的正则启发式）。
 * 返回形如 `func name(params)` / `class Name` 的签名行；拿不准的跳过。
 */
export function extractSignatures(source: string, ext: string): string[] {
  // 去掉行内注释，避免把注释当成签名的一部分；保留行首缩进以判断层级。
  const stripComment = (l: string): string => {
    // 简单处理：去掉 // 之后的内容（不处理字符串里的 //，签名场景足够）。
    const i = l.indexOf("//");
    return i >= 0 ? l.slice(0, i) : l;
  };

  const isTsLike = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"].includes(ext);
  const isPython = ext === ".py";
  const isGoRust = [".go", ".rs"].includes(ext);
  const isJavaLike = [".java", ".kt", ".kts", ".cs"].includes(ext);

  if (isTsLike) return extractTsSignatures(source, stripComment);
  if (isPython) return extractPythonSignatures(source);
  if (isGoRust) return extractGoRustSignatures(source);
  if (isJavaLike) return extractJavaLikeSignatures(source);
  // C/C++/Ruby/PHP：退化为通用启发式（函数名 + 参数括号）。
  return extractGenericSignatures(source, stripComment);
}

function extractTsSignatures(source: string, stripComment: (l: string) => string): string[] {
  const out: string[] = [];
  const re = /^\s*(export\s+)?(default\s+)?(async\s+)?(function\s+)?([A-Za-z_$][\w$]*)\s*(<[^>]*>)?\s*\(([^)]*)\)\s*(:\s*[^{=]+)?\s*[{=]/;
  const classRe = /^\s*(export\s+)?(abstract\s+)?(class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/;
  const arrowRe = /^\s*(export\s+)?(const|let|var)\s+([A-Za-z_$][\w$]*)\s*(<[^>]*>)?\s*=\s*(async\s*)?\(([^)]*)\)\s*=>/;
  for (const raw of source.split("\n")) {
    const line = stripComment(raw).trim();
    if (!line) continue;
    let m = classRe.exec(raw);
    if (m) { out.push(`${m[1] ? "export " : ""}${m[2] ? "abstract " : ""}${m[3]} ${m[4]}`); continue; }
    m = arrowRe.exec(raw);
    if (m) { out.push(`${m[1] ? "export " : ""}${m[3]}(${m[6]})`); continue; }
    m = re.exec(raw);
    if (m) {
      const name = m[5]!;
      // 过滤控制流关键字（if/for/while/switch/catch 的括号误匹配）。
      if (["if", "for", "while", "switch", "catch", "with"].includes(name)) continue;
      out.push(`${m[1] ? "export " : ""}${m[3] ? "async " : ""}${name}(${m[7]!.trim()})`);
    }
  }
  return out;
}

function extractPythonSignatures(source: string): string[] {
  const out: string[] = [];
  const fnRe = /^\s*(async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/;
  const clsRe = /^\s*class\s+([A-Za-z_]\w*)/;
  for (const raw of source.split("\n")) {
    let m = clsRe.exec(raw);
    if (m) { out.push(`class ${m[1]}`); continue; }
    m = fnRe.exec(raw);
    if (m) out.push(`${m[1] ? "async " : ""}def ${m[2]}(${m[3]!.trim()})`);
  }
  return out;
}

function extractGoRustSignatures(source: string): string[] {
  const out: string[] = [];
  // Go: func (recv) Name(args)  /  func Name(args)
  const goFnRe = /^\s*func\s+(?:\(([^)]*)\)\s*)?([A-Za-z_]\w*)\s*\(([^)]*)\)/;
  // Rust: fn name(args) / pub fn name(args)
  const rustFnRe = /^\s*(pub\s+)?(async\s+)?fn\s+([A-Za-z_]\w*)\s*(<[^>]*>)?\s*\(([^)]*)\)/;
  const typeRe = /^\s*(pub\s+)?(type|struct|enum|trait|interface)\s+([A-Za-z_]\w*)/;
  for (const raw of source.split("\n")) {
    let m = typeRe.exec(raw);
    if (m) { out.push(`${m[1] ? "pub " : ""}${m[2]} ${m[3]}`); continue; }
    m = rustFnRe.exec(raw);
    if (m) { out.push(`${m[1] ? "pub " : ""}${m[2] ? "async " : ""}fn ${m[3]}(${m[5]!.trim()})`); continue; }
    m = goFnRe.exec(raw);
    if (m) out.push(`func ${m[2]}(${m[3]!.trim()})`);
  }
  return out;
}

function extractJavaLikeSignatures(source: string): string[] {
  const out: string[] = [];
  const re = /^\s*(public|private|protected|internal|static|final|abstract|@\w+[\s\S]*?)*\s*(?:[\w<>\[\],\s]+\s+)?([A-Za-z_]\w*)\s*\(([^)]*)\)\s*\{?/;
  const clsRe = /^\s*(public\s+|private\s+)?(class|interface|enum|record)\s+([A-Za-z_]\w*)/;
  for (const raw of source.split("\n")) {
    const m = clsRe.exec(raw);
    if (m) { out.push(`${m[1] ?? ""}${m[2]} ${m[3]}`); continue; }
    const fm = re.exec(raw);
    if (fm && fm[2]) {
      const name = fm[2];
      if (["if", "for", "while", "switch", "catch", "return", "new", "synchronized"].includes(name)) continue;
      out.push(`${name}(${fm[3]!.trim()})`);
    }
  }
  return out;
}

function extractGenericSignatures(source: string, stripComment: (l: string) => string): string[] {
  const out: string[] = [];
  const fnRe = /^\s*([\w:]+\s+)?([*&]?\w+)\s*\(([^;{]*)\)\s*[{=]/;
  for (const raw of source.split("\n")) {
    const line = stripComment(raw).trim();
    if (!line) continue;
    const m = fnRe.exec(raw);
    if (m && m[2]) {
      const name = m[2].replace(/^[*&]/, "");
      if (["if", "for", "while", "switch", "return"].includes(name)) continue;
      out.push(`${name}(${m[3]!.trim()})`);
    }
  }
  return out;
}

/** 判断一个路径是否应参与 repo map（按扩展名 + 跳过目录）。 */
export function isRepoMapCandidate(rel: string): boolean {
  const parts = rel.split(/[\\/]/);
  if (parts.some((p) => REPO_MAP_SKIP_DIRS.has(p))) return false;
  const dot = rel.lastIndexOf(".");
  if (dot < 0) return false;
  const ext = rel.slice(dot).toLowerCase();
  return REPO_MAP_EXTENSIONS.has(ext);
}

/**
 * 递归列出 repo 下参与 map 的文件（相对路径）。跳过隐藏目录与跳过目录。
 * 第 56 批：lstat 不跟软链（此前 statSync 跟随，自指软链环扫不完、
 * 软链还能逃逸 workdir 读区外签名）——软链目录不递归，软链文件仅
 * canonical 仍在所属 root 内才收（与 tools grep 同口径）；深度/条目/
 * 候选文件三闸封顶，超限停扫并经 out 明示，不静默。
 */
export function listRepoMapFiles(workdir: string, extraDirs: string[] = [], scan?: RepoMapScanInfo): string[] {
  const maxDepth = limitFromEnv("REPO_MAP_DEPTH", 32, 1, 128);
  const maxEntries = limitFromEnv("REPO_MAP_ENTRIES", 50000, 100, 10_000_000);
  const maxFiles = limitFromEnv("REPO_MAP_FILES", 5000, 10, 1_000_000);
  const out: string[] = [];
  const roots = [workdir, ...extraDirs.filter((d) => d && d !== workdir)];
  const seen = new Set<string>();
  let entriesSeen = 0;
  let truncated = false;
  const walk = (dir: string, base: string, root: string, depth: number): void => {
    if (truncated) return;
    if (depth > maxDepth) { truncated = true; return; }
    let entries: string[];
    try {
      entries = readdirSync(dir).sort();
    } catch {
      return; // 无权限/不存在：跳过
    }
    for (const entry of entries) {
      if (truncated) return;
      entriesSeen += 1;
      if (entriesSeen > maxEntries) { truncated = true; return; }
      if (entry.startsWith(".")) continue; // 隐藏文件/目录
      const full = join(dir, entry);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) {
        // 软链目录不递归；软链文件 canonical 在 root 内才收。
        if (!isWithinCanonical(root, full)) continue;
        try {
          if (!statSync(full).isFile()) continue;
        } catch { continue; }
      } else if (st.isDirectory()) {
        if (REPO_MAP_SKIP_DIRS.has(entry)) continue;
        walk(full, base, root, depth + 1);
        continue;
      } else if (!st.isFile()) {
        continue;
      }
      const rel = relative(base, full).split(sep).join("/");
      if (!isRepoMapCandidate(rel)) continue;
      if (seen.has(rel)) continue;
      if (out.length >= maxFiles) { truncated = true; return; }
      seen.add(rel);
      out.push(rel);
    }
  };
  for (const root of roots) {
    if (truncated) break;
    if (!existsSync(root)) continue;
    walk(root, workdir, root, 0);
  }
  if (scan) {
    scan.truncated = truncated;
    if (truncated) {
      scan.note = `Repo Map 扫描已达上限（深度 ${maxDepth} / 条目 ${maxEntries} / 候选文件 ${maxFiles}，可用 NYRA_LIMIT_REPO_MAP_* 放宽），地图可能不完整。`;
    }
  }
  return out.sort();
}

/** 估算文本的 token 数（4 字符 ≈ 1 token，与 agent.ts 的 estimated 口径一致）。 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/**
 * 生成 repo map 文本。核心：每个文件一个 `### 路径` 头 + 若干签名行，
 * 预算内按文件优先级（有签名的文件优先、签名多的文件优先）保留。
 */
export function buildRepoMap(opts: RepoMapOptions): RepoMapResult {
  const workdir = opts.workdir;
  const budget = opts.tokenBudget ?? REPO_MAP_DEFAULT_TOKEN_BUDGET;
  // 第 56 批：默认读只读头部（此前全量 readFile 后才 slice，大文件
  // 整份进内存）。stat 定读量、fd 分段读满上限即停。
  const maxFileBytes = limitFromEnv("REPO_MAP_FILE_BYTES", 256 * 1024, 16 * 1024, 16 * 1024 * 1024);
  const read = opts.readFile ?? ((relPath: string) => {
    let fd: number | null = null;
    try {
      const full = join(workdir, relPath);
      const size = statSync(full).size;
      const want = Math.min(size, maxFileBytes);
      fd = openSync(full, "r");
      const buf = Buffer.alloc(want);
      let got = 0;
      while (got < want) {
        const n = readSync(fd, buf, got, want - got, got);
        if (n <= 0) break;
        got += n;
      }
      return buf.subarray(0, got).toString("utf-8");
    } catch {
      return null;
    } finally {
      if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } }
    }
  });

  const scan: RepoMapScanInfo = { truncated: false };
  let files: string[];
  if (opts.files) {
    // 注入文件同样过候选文件数闸，超限截断并明示。
    const maxFiles = limitFromEnv("REPO_MAP_FILES", 5000, 10, 1_000_000);
    files = opts.files.map((r) => r.split("\\").join("/"));
    if (files.length > maxFiles) {
      files = files.slice(0, maxFiles);
      scan.truncated = true;
      scan.note = `Repo Map 候选文件已达上限 ${maxFiles}（可用 NYRA_LIMIT_REPO_MAP_FILES 放宽），地图可能不完整。`;
    }
  } else {
    files = listRepoMapFiles(workdir, opts.extraDirs ?? [], scan);
  }
  const perFile: { rel: string; sigs: string[] }[] = [];

  for (const rel of files) {
    const dot = rel.lastIndexOf(".");
    const ext = dot >= 0 ? rel.slice(dot).toLowerCase() : "";
    const raw = read(rel);
    if (raw == null) continue;
    const sigs = extractSignatures(raw.slice(0, maxFileBytes), ext)
      .slice(0, REPO_MAP_MAX_SIGS_PER_FILE);
    if (sigs.length) perFile.push({ rel, sigs });
  }

  // 按签名数降序：签名多的文件信号更强，优先保留。
  perFile.sort((a, b) => b.sigs.length - a.sigs.length || a.rel.localeCompare(b.rel));

  // 预算裁剪：逐文件累加，超预算就停。
  const budgetChars = budget * CHARS_PER_TOKEN;
  const sections: string[] = [];
  let used = 0;
  let truncated = false;
  let sigCount = 0;
  const included: typeof perFile = [];

  for (const f of perFile) {
    const block = `### ${f.rel}\n${f.sigs.join("\n")}\n`;
    const cost = block.length;
    if (used + cost > budgetChars && sections.length > 0) {
      truncated = true;
      break;
    }
    sections.push(block);
    used += cost;
    sigCount += f.sigs.length;
    included.push(f);
  }

  // 一个文件都放不下（极窄预算）：至少保留第一个文件的头部签名。
  if (!sections.length && perFile.length) {
    const f = perFile[0]!;
    const head = `### ${f.rel}\n${f.sigs.slice(0, Math.max(1, Math.floor(budgetChars / 8))).join("\n")}\n`;
    sections.push(head);
    sigCount += f.sigs.length;
    truncated = true;
  }

  const body = sections.join("\n");
  const text = body.length
    ? `# Repo Map（函数/类签名，约 ${budget} token 预算）\n\n${body}`
    : "";
  return {
    text,
    estimatedTokens: estimateTokens(text),
    fileCount: included.length,
    sigCount,
    truncated,
    scanTruncated: scan.truncated,
    ...(scan.note ? { scanNote: scan.note } : {}),
  };
}

/**
 * 缺口 24 第二批：判断一个任务是否"代码相关"，决定要不要注入 repo map。
 *
 * 为什么：repo map 是给"改代码/定位代码"的任务用的。纯问答、闲聊、写文章、
 * 翻译这类任务注入一份签名地图是纯浪费 token（还干扰模型注意力）。用轻量
 * 信号判断——宁可多注入（代码任务漏判比闲聊多注入更糟），不可错杀。
 *
 * 信号（命中任一即判为代码相关）：
 *   - 含代码修改/排障关键词（改/写/修/加/删/实现/重构/函数/类/接口/bug/编译/类型/导入/模块/重构/debug/fix/implement/refactor 等）
 *   - 含代码文件路径或扩展名（.ts/.py/.go/.rs 等，或 src/ 等源码目录）
 *
 * 纯函数，便于单测。
 */
const CODE_TASK_KEYWORDS = [
  // 中文：双字及以上的明确动作/对象（避免单字"写/改/加"误判"写诗/改文章"这类闲聊）
  "修改", "实现", "重构", "函数", "类", "接口", "修复", "新增", "移除", "优化",
  "排查", "编译", "类型", "导入", "模块", "代码", "文件", "测试", "报错",
  "漏洞", "依赖", "配置", "脚本", "命令行", "调试", "重构",
  // 英文
  "bug", "debug", "fix", "implement", "refactor", "function", "class", "interface",
  "import", "module", "type", "error", "build", "test", "code", "dep", "compile",
];

const CODE_TASK_EXT_RE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|kts|c|h|cc|cpp|hpp|cs|rb|php)\b/i;
const CODE_TASK_PATH_RE = /\b(src|lib|packages|app|components|utils|models|services)\//i;

export function isCodeRelatedTask(task: string): boolean {
  const t = task ?? "";
  if (!t.trim()) return false;
  const lower = t.toLowerCase();
  for (const kw of CODE_TASK_KEYWORDS) {
    if (lower.includes(kw)) return true;
  }
  if (CODE_TASK_EXT_RE.test(t)) return true;
  if (CODE_TASK_PATH_RE.test(t)) return true;
  return false;
}

/**
 * 缺口 24 第二批：repo map 的带 mtime 失效的缓存。
 *
 * 为什么：buildRepoMap 每次都要递归扫文件系统 + 读文件 + 抽签名。同一
 * 工作目录在一次会话里通常不变，逐轮重扫是浪费 CPU。缓存按"文件列表 +
 * 每个文件的 mtime + 大小"做指纹，变了才重算。
 */
export interface RepoMapCache {
  key: string;
  text: string;
  result: RepoMapResult;
  /** 缓存时的文件指纹（rel → mtimeMs:size）。 */
  fingerprint: string;
  builtAt: number;
}

/** 算一份文件指纹（rel → mtimeMs:size，排序后拼接）。 */
export function computeFingerprint(workdir: string, files: string[]): string {
  const fs = require("node:fs") as typeof import("node:fs");
  const parts: string[] = [];
  for (const rel of files.slice().sort()) {
    try {
      const st = fs.statSync(join(workdir, rel));
      parts.push(`${rel}:${Math.floor(st.mtimeMs)}:${st.size}`);
    } catch {
      parts.push(`${rel}:missing`);
    }
  }
  return parts.join("|");
}

