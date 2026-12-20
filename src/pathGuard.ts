// 路径守卫共享口径（48）：containment、名字规范化、符号链接检查。
// 新入口一律走这里，勿各写词法校验（软链绕界、尾点/ADS 漏检）。
import { lstatSync, realpathSync, statSync } from "node:fs";
import { lstat as lstatAsync, realpath as realpathAsync } from "node:fs/promises";
import { basename, dirname, join, parse, resolve, sep } from "node:path";

/** 路径规范化到真实路径：存在时 realpath；不存在时 realpath 最近已存在的
 * 祖先再拼回剩余部分。只用于越界比较，不改写返回给调用方的拼写
 *（下游按字符串认文件，改写会认不出同一文件，CI #494）。
 * @deprecated 第 102 批登记：async 路径改用 canonicalizePathAsync；同步版保留兼容。 */
export function canonicalizePath(p: string): string {
  const abs = resolve(p);
  let cur = abs;
  const suffix: string[] = [];
  for (;;) {
    try {
      return suffix.length ? join(realpathSync(cur), ...suffix) : realpathSync(cur);
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return abs;
      suffix.unshift(basename(cur));
      cur = parent;
    }
  }
}

const CASE_INSENSITIVE_FS = process.platform === "win32" || process.platform === "darwin";

/** 路径键（107/108）：解符号链接别名、win/darwin 小写折叠；nlink>1
 * 改用 dev:ino 键使硬链接别名同键，单链路径键保原子替换后不漂移。 */
export function canonicalPathKey(p: string): string {
  const c = canonicalizePath(p);
  try {
    const st = statSync(c, { bigint: true });
    if (st.isFile() && st.nlink > 1n && st.ino !== 0n) return `ino:${st.dev}:${st.ino}`;
  } catch { /* 不存在/不可 stat：路径键 */ }
  return CASE_INSENSITIVE_FS ? c.toLowerCase() : c;
}

/** target（规范化后）是否在 root（规范化后）之内，含 root 本身。
 * 大小写不敏感文件系统上按小写比较，否则同一目录换个大小写拼写
 * 会被误判越界、或反过来绕过前缀判定。
 * @deprecated 第 102 批登记：async 路径改用 isWithinCanonicalAsync；同步版保留兼容。 */
export function isWithinCanonical(root: string, target: string): boolean {
  let r = canonicalizePath(root);
  let t = canonicalizePath(target);
  if (CASE_INSENSITIVE_FS) {
    r = r.toLowerCase();
    t = t.toLowerCase();
  }
  return t === r || t.startsWith(r + sep);
}

/** 名字匹配前的段规范化：剥 ADS 后缀（file.txt:stream、.env::$DATA）、
 * 剥段尾的点与空格（Windows 打开 .env. / ".env " 是同一个文件）、小写。
 * 只用于 deny/protected 一类名字判定，不改真实路径。 */
export function normalizeSegmentForMatch(segment: string): string {
  let s = segment;
  const colon = s.indexOf(":");
  if (colon > 0) s = s.slice(0, colon);
  s = s.replace(/[. ]+$/, "");
  return s.toLowerCase();
}

/** 相对路径规范化为可匹配形态（/ 分隔、逐段 normalizeSegmentForMatch）。
 * ".." 段保留原样，调用方靠它判越界。 */
export function normalizeRelForMatch(rel: string): string {
  return rel
    .replace(/\\/g, "/")
    .split("/")
    .map((seg) => (seg === ".." || seg === "." ? seg : normalizeSegmentForMatch(seg)))
    .join("/");
}

const WINDOWS_RESERVED = new Set([
  "con", "prn", "aux", "nul",
  "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9",
  "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
]);

/** 段是否为 Windows 保留设备名（CON/NUL/COM1…，带扩展名也算，如 con.md）。
 * Windows 上写 NUL 静默丢弃、读 CON 可能挂起；所有平台统一拒绝，
 * 免得同一路径在不同机器上行为分叉。 */
export function isWindowsReservedSegment(segment: string): boolean {
  const norm = normalizeSegmentForMatch(segment);
  const base = norm.split(".")[0] ?? norm;
  return WINDOWS_RESERVED.has(base);
}

/** 相对路径里是否有保留名段。 */
export function hasReservedSegment(rel: string): boolean {
  return rel
    .replace(/\\/g, "/")
    .split("/")
    .some((seg) => seg !== "" && seg !== "." && seg !== ".." && isWindowsReservedSegment(seg));
}

/** 路径的任一已存在组件（从根到目标，含目标本身）是否为符号链接。
 * includeFinal=false 时只查父链（目标本身允许是链接、由调用方另判）。
 * @deprecated 第 102 批登记：async 路径改用 hasSymlinkComponentAsync；同步版保留兼容。 */
export function hasSymlinkComponent(path: string, includeFinal = true): boolean {
  const abs = resolve(path);
  const root = parse(abs).root;
  const parts = abs.slice(root.length).split(sep).filter(Boolean);
  let cur = root;
  const limit = includeFinal ? parts.length : parts.length - 1;
  for (let i = 0; i < limit; i++) {
    cur = join(cur, parts[i]!);
    try {
      if (lstatSync(cur).isSymbolicLink()) return true;
    } catch {
      return false; // 不存在的组件之后不会有已存在的子组件
    }
  }
  return false;
}

/** 目标本身是符号链接（含悬空链接）时抛错；不存在则放行。
 * 写路径用：existsSync 对悬空链接为假，随后 writeFileSync 跟随链接
 * 在区外建文件——先 lstat 才能看见它。
 * @deprecated 第 102 批登记：async 路径改用 assertNotSymlinkAsync；同步版保留兼容。 */
export function assertNotSymlink(path: string, label: string): void {
  try {
    if (lstatSync(path).isSymbolicLink()) {
      throw new Error(`拒绝操作符号链接路径：${label}`);
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("拒绝操作符号链接")) throw err;
    // 不存在：放行
  }
}

/** canonicalizePath 的 async 等价（第 98 批）：祖先回溯/拼回口径逐字一致。 */
export async function canonicalizePathAsync(p: string): Promise<string> {
  const abs = resolve(p);
  let cur = abs;
  const suffix: string[] = [];
  for (;;) {
    try {
      const real = await realpathAsync(cur);
      return suffix.length ? join(real, ...suffix) : real;
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return abs;
      suffix.unshift(basename(cur));
      cur = parent;
    }
  }
}

/** isWithinCanonical 的 async 等价（第 98 批）：大小写口径与同步版一致。 */
export async function isWithinCanonicalAsync(root: string, target: string): Promise<boolean> {
  let r = await canonicalizePathAsync(root);
  let t = await canonicalizePathAsync(target);
  if (CASE_INSENSITIVE_FS) {
    r = r.toLowerCase();
    t = t.toLowerCase();
  }
  return t === r || t.startsWith(r + sep);
}

/** assertNotSymlink 的 async 等价（第 98 批）：悬空链接同样拒绝、不存在放行。 */
export async function assertNotSymlinkAsync(path: string, label: string): Promise<void> {
  try {
    if ((await lstatAsync(path)).isSymbolicLink()) {
      throw new Error(`拒绝操作符号链接路径：${label}`);
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("拒绝操作符号链接")) throw err;
    // 不存在：放行
  }
}

/** 受保护写路径（agent 指令来源与回滚底线），与 tools.ts 同一份名单。 */
/** hasSymlinkComponent 的 async 等价（第 102 批）：逐组件 lstat、不存在
 * 组件即停口径与同步版一致。 */
export async function hasSymlinkComponentAsync(path: string, includeFinal = true): Promise<boolean> {
  const abs = resolve(path);
  const root = parse(abs).root;
  const parts = abs.slice(root.length).split(sep).filter(Boolean);
  let cur = root;
  const limit = includeFinal ? parts.length : parts.length - 1;
  for (let i = 0; i < limit; i++) {
    cur = join(cur, parts[i]!);
    try {
      if ((await lstatAsync(cur)).isSymbolicLink()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

export const PROTECTED_WRITE_DIRS: readonly string[] = [".git", ".nyra", "commands", "skills"];
export const PROTECTED_WRITE_FILES: readonly string[] = ["AGENTS.md", "CLAUDE.md", "nyra.json", ".nyra.json"];

/** 相对路径是否受保护（匹配前规范化：大小写/尾点/ADS 形态同命中）。 */
export function isProtectedRelPath(relPath: string): boolean {
  const rel = normalizeRelForMatch(relPath).replace(/^\.\//, "");
  if (!rel || rel === "." || rel.startsWith("../")) return false;
  const segments = rel.split("/").filter(Boolean);
  if (PROTECTED_WRITE_DIRS.includes(segments[0] ?? "")) return true;
  const base = segments[segments.length - 1] ?? "";
  return segments.length === 1 && PROTECTED_WRITE_FILES.some((f) => f.toLowerCase() === base);
}

/** 读侧禁读清单默认值（config.ts 转出，tools/editorBridge 共用）。 */
export const DEFAULT_DENY_READ_GLOBS: readonly string[] = [
  "**/.env", "**/.env.*", "**/.ssh/id_*", "**/*.pem", "**/*.key",
  "**/credentials*", "**/secrets/**", "**/.aws/**",
  "**/.npmrc", "**/.netrc", "**/*.p12", "**/*.pfx",
  // 第 48 批补：常见敏感路径此前不在清单内。
  "**/.envrc", "**/.gnupg/**", "**/.kube/config", "**/.docker/config.json", "**/.pypirc",
];
