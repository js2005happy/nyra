//信任模型（“装一个、信一个”，不追求数量）：   哈希一致的文件，改过的文件原样保留并报告。   （除用户自己改过的文件外）。技能生命周期：active → stale → archived；遥测写旁挂文件plugi
import { createHash, randomBytes } from "node:crypto";
import { copyCorruptIfUnchangedAsync, copyCorruptIfUnchangedSync, fileFingerprintAsync, fileFingerprintSync } from "./corruptBackup.ts";
import { spawn } from "node:child_process";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync,
  statSync, writeFileSync,
} from "node:fs";
import {
  copyFile as copyFileAsync, lstat as lstatAsync, mkdir as mkdirAsync,
  readFile as readFileAsync, readdir as readdirAsync, realpath as realpathAsync, rm as rmAsync, stat as statAsync, writeFile as writeFileAsync,
} from "node:fs/promises";
import { join, resolve, dirname, basename, sep } from "node:path";
import { tmpdir } from "node:os";
import { parseSkillFile, parseSkillFileAsync } from "./skills.ts";
import { renameRetrySync, renameRetryAsync } from "./leafLock.ts";
import { buildChildEnv } from "./childEnv.ts";
import {
  killProcessTree, killProcessTreeEscalating, registerTrackedProcessTree, treeSpawnOptions,
} from "./procTree.ts";
import {
  assertNotSymlinkAsync, isWithinCanonical, isWithinCanonicalAsync,
} from "./pathGuard.ts";
import { isMetadataHostOrIp } from "./net.ts";
import {
  appendLedgerLine, appendLedgerLineAsync, readLedgerAllLines, readLedgerAllLinesAsync,
} from "./resourceLimits.ts";
import {
  addedPermissions, decideCommitPin, decidePinnedFetch, installChainHash, normalizeCommitSha,
  normalizeSha256Hex, sanitizeSignaturePin, shortPin, treeHashOfFiles, validatePluginPermissions,
  type CommitPin, type SignaturePin,
} from "./pluginPin.ts";

export type { CommitPin, SignaturePin } from "./pluginPin.ts";

export const PLUGIN_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** 内置技能硬保护集：插件不得用这些名字顶替随仓库发布的技能。 */
export const PROTECTED_BUILTIN_SKILLS = [
  "debugging", "deep-thinking", "file-organizer", "verify-research", "web-research",
];
/** 多久没用过算 stale（天）。 */
export const STALE_AFTER_DAYS = 90;
/** 技能名拼路径前的字符集（第 46 批）：拒绝 ../、斜杠与前导点。 */
export const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** 收集文件上限（第 46 批）：单文件 1MB、总文件数 200。 */
export const MAX_PLUGIN_FILE_BYTES = 1024 * 1024;
export const MAX_PLUGIN_FILES = 200;

export class PluginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PluginError";
  }
}

export interface PluginManifest {
  name: string;
  version: string;
  description?: string | undefined;
  author?: string | undefined;
  license?: string | undefined;
  homepage?: string | undefined;
  skills: string[];
  /** 声明的工具白名单（Nyra 工具名，如 grep_search）；运行时调用仍走审批， */
  tools?: string[] | undefined;
  /** 声明的权限清单，如 network:none、fs:read-workspace、fs:write-workspace。 */
  permissions?: string[] | undefined;
  /** 第 138 批：manifest 自带签名（ed25519 对树哈希）；只记录不自动信任。 */
  signature?: SignaturePin | undefined;
}

/** 第 138 批：审核状态（安装落 unreviewed，人工 setPluginReview 改）。 */
export type PluginReviewStatus = "unreviewed" | "reviewed" | "rejected";

/** 第 138 批：上一版快照元数据（文件本体在 .rollback/<name>/）。 */
export interface PluginPreviousSnapshot {
  version: string;
  tree_hash?: string;
  chain_hash?: string;
  commit?: string | null;
  permissions?: string[];
  files: Record<string, string>;
}

export type PluginStatus = "active" | "disabled" | "stale" | "archived";

export interface PluginRecord {
  name: string;
  version: string;
  source: string;
  /** 第 72 批：commit pin 的 commit（与 pin.commit 同步；旧账本只有这个字段）。 */
  commit?: string | null;
  /** 第 72 批：commit pin 全记录（来源种类 + pin 时间）。 */
  pin?: CommitPin | null;
  /** 第 72 批：安装时文件哈希清单的树哈希（pluginTreeHash 口径）。 */
  tree_hash?: string;
  /** 第 72 批：签名预留字段，只记形状不验不信（信任根须机主拍板， */
  signature?: SignaturePin;
  installed_at: string;
  status: PluginStatus;
  pinned: boolean;
  /** 相对路径 -> sha256（plugin.json、skills/*.md 与 panel/*.html）。 */
  files: Record<string, string>;
  /** 升级时因用户改过而保留未覆盖的文件（verify 时不算篡改）。 */
  held_modified?: string[];
  /** 第 138 批：安装时声明的权限/工具（扩权门与审核面口径）。 */
  permissions?: string[];
  tools?: string[];
  review_status?: PluginReviewStatus;
  /** 第 138 批：安装哈希链头（installChainHash）。 */
  chain_hash?: string;
  previous?: PluginPreviousSnapshot;
}

export interface PluginLock {
  version: 1;
  plugins: Record<string, PluginRecord>;
  /**  */
  tombstones?: Record<string, { uninstalled_at: string; files_removed: string[] }>;
}

export interface RegistryEntry {
  name: string;
  version: string;
  description?: string;
  author?: string;
  source: string;
  /** 第 72 批口径：声明的内容树哈希（pluginTreeHash）；畸形值读入时丢弃。 */
  sha256?: string;
  /** 第 72 批：声明的来源 commit pin；畸形值读入时丢弃。 */
  commit?: string;
}

export function pluginsDir(home: string): string {
  return join(home, "plugins");
}

export function lockPath(home: string): string {
  return join(pluginsDir(home), "installed.json");
}

export function telemetryPath(home: string): string {
  return join(pluginsDir(home), "telemetry.jsonl");
}

export function pluginDir(home: string, name: string): string {
  return join(pluginsDir(home), name);
}

/**  */
/** 锁定文件解析/清洗核（第 98 批抽出，sync/async 共用）：形状校验、 */
function parsePluginLock(raw: string): PluginLock {
    const data = JSON.parse(raw) as PluginLock;
    if (data && data.version === 1 && data.plugins && typeof data.plugins === "object" && !Array.isArray(data.plugins)) {
      //旧锁定文件里的文件键名可能是 Windows 反斜杠：读入时统一成正斜杠，否则升级/校验/卸载的键名比对会在跨平台后失效。
      for (const rec of Object.values(data.plugins)) {
        const norm: Record<string, string> = {};
        for (const [k, v] of Object.entries(rec.files ?? {})) {
          const rel = k.split(/[\\/]/).join("/");
          //第 48 批：锁定文件键名白名单——篡改成 ../../x 时升级/卸载的 join+rm/copy 会越出插件目录。不合规键丢弃。
          if (rel === "plugin.json" || /^skills\/[A-Za-z0-9][A-Za-z0-9_.-]*\.md$/.test(rel)
            || /^panel\/[A-Za-z0-9][A-Za-z0-9_.-]*\.html$/.test(rel)) norm[rel] = v;
        }
        rec.files = norm;
        //第 72 批：pin 相关字段读入时清洗——账本被改成畸形 commit/树哈希时不让它冒充 pin（清洗不掉就当没有 pin，安装时按无 pin 重新记录；签名预留字段 status 强制回 res
        const commit = normalizeCommitSha(rec.commit ?? null);
        rec.commit = commit;
        const pinRaw = rec.pin && typeof rec.pin === "object" ? rec.pin : null;
        const pinCommit = normalizeCommitSha(pinRaw?.commit ?? null);
        if (pinRaw && pinCommit) {
          rec.pin = {
            commit: pinCommit,
            source_kind: pinRaw.source_kind === "local" ? "local" : "git",
            pinned_at: typeof pinRaw.pinned_at === "string" ? pinRaw.pinned_at : "",
          };
          rec.commit = pinCommit;
        } else {
          rec.pin = null;
        }
        const treeHash = normalizeSha256Hex(rec.tree_hash ?? null);
        if (treeHash) rec.tree_hash = treeHash;
        else delete rec.tree_hash;
        const sig = sanitizeSignaturePin(rec.signature);
        if (sig) rec.signature = sig;
        else delete rec.signature;
        //第 138 批：权限/审核/链/上一版快照读入清洗，畸形不冒充。
        const permVerdict = validatePluginPermissions(Array.isArray(rec.permissions) ? rec.permissions : undefined);
        if (Array.isArray(rec.permissions) && permVerdict.ok) rec.permissions = permVerdict.normalized;
        else delete rec.permissions;
        if (!Array.isArray(rec.tools) || rec.tools.some((t) => typeof t !== "string")) delete rec.tools;
        if (rec.review_status !== "reviewed" && rec.review_status !== "rejected") rec.review_status = "unreviewed";
        const chain = normalizeSha256Hex(rec.chain_hash ?? null);
        if (chain) rec.chain_hash = chain; else delete rec.chain_hash;
        const prev = rec.previous;
        if (!prev || typeof prev !== "object" || typeof prev.version !== "string" || !prev.files || typeof prev.files !== "object") {
          delete rec.previous;
        } else {
          const pf: Record<string, string> = {};
          for (const [k, v] of Object.entries(prev.files)) {
            const rel = k.split(/[\\/]/).join("/");
            if ((rel === "plugin.json" || /^skills\/[A-Za-z0-9][A-Za-z0-9_.-]*\.md$/.test(rel)
              || /^panel\/[A-Za-z0-9][A-Za-z0-9_.-]*\.html$/.test(rel)) && typeof v === "string") pf[rel] = v;
          }
          prev.files = pf;
          const pt = normalizeSha256Hex(prev.tree_hash ?? null);
          if (pt) prev.tree_hash = pt; else delete prev.tree_hash;
          const pc = normalizeSha256Hex(prev.chain_hash ?? null);
          if (pc) prev.chain_hash = pc; else delete prev.chain_hash;
          prev.commit = normalizeCommitSha(prev.commit ?? null);
          const pp = validatePluginPermissions(Array.isArray(prev.permissions) ? prev.permissions : undefined);
          if (Array.isArray(prev.permissions) && pp.ok) prev.permissions = pp.normalized; else delete prev.permissions;
        }
      }
      //H6：墓碑只认形状对的条目（坏行丢掉，不让它拖垮整个锁定文件）。
      if (data.tombstones && typeof data.tombstones === "object" && !Array.isArray(data.tombstones)) {
        const tombs: Record<string, { uninstalled_at: string; files_removed: string[] }> = {};
        for (const [name, t] of Object.entries(data.tombstones)) {
          if (!t || typeof t !== "object") continue;
          const ts = (t as { uninstalled_at?: unknown }).uninstalled_at;
          const files = (t as { files_removed?: unknown }).files_removed;
          if (typeof ts !== "string" || !Array.isArray(files)) continue;
          tombs[name] = { uninstalled_at: ts, files_removed: files.filter((f): f is string => typeof f === "string") };
        }
        data.tombstones = tombs;
      } else {
        delete (data as { tombstones?: unknown }).tombstones;
      }
      return data;
    }
    throw new Error("plugin lock shape invalid");
}

/** 锁定文件损坏报错核（sync/async 共用文案）。 */
function corruptLockError(path: string): PluginError {
  return new PluginError(`插件锁定文件 installed.json 已损坏（已备份到 ${path}.corrupt，原文件保留），请检查后恢复或删除重建`);
}

/** @deprecated 第 98 批登记：async 路径改用 loadLockAsync；同步版保留兼容。 */
export function loadLock(home: string): PluginLock {
  const path = lockPath(home);
  let raw: string;
  const fp = fileFingerprintSync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = readFileSync(path, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { version: 1, plugins: {} };
    throw err;
  }
  try {
    return parsePluginLock(raw);
  } catch {
    try { copyCorruptIfUnchangedSync(path, `${path}.corrupt`, fp); } catch { /* 备份写不进去也不拦抛错本身 */ }
    throw corruptLockError(path);
  }
}

/** loadLock 的 async 等价（第 98 批，Agent 构造器插件技能预加载用）： */
export async function loadLockAsync(home: string): Promise<PluginLock> {
  const path = lockPath(home);
  let raw: string;
  const fp = await fileFingerprintAsync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = await readFileAsync(path, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { version: 1, plugins: {} };
    throw err;
  }
  try {
    return parsePluginLock(raw);
  } catch {
    try { await copyCorruptIfUnchangedAsync(path, `${path}.corrupt`, fp); } catch { /* 备份写不进去也不拦抛错本身 */ }
    throw corruptLockError(path);
  }
}

/** saveLock 覆盖守卫的形状核（sync/async 共用）：只验 version/plugins */
function assertSaveableLockShape(raw: string): void {
  const data = JSON.parse(raw) as PluginLock;
  if (!data || data.version !== 1 || !data.plugins || typeof data.plugins !== "object" || Array.isArray(data.plugins)) {
    throw new Error("plugin lock shape invalid");
  }
}

/** saveLock 拒绝覆盖损坏原文件的报错核（sync/async 共用文案）。 */
function corruptSaveLockError(path: string): PluginError {
  return new PluginError(`插件锁定文件 installed.json 已损坏，拒绝覆盖保存（已备份到 ${path}.corrupt，原文件保留），请检查后恢复或删除重建`);
}

/** @deprecated 第 100 批登记：async 路径改用 saveLockAsync；同步版保留兼容。 */
export function saveLock(home: string, lock: PluginLock): void {
  //第 43 批：拒绝覆盖损坏原文件（saveConfig 同款守卫）——直写入口拿着别处来的锁也不能把损坏的 installed.json 静默抹掉。
  const path = lockPath(home);
  if (existsSync(path)) {
    const fp = fileFingerprintSync(path); // 111：诊断读前指纹，备份复检防误标好版
    try {
      assertSaveableLockShape(readFileSync(path, "utf-8"));
    } catch {
      try { copyCorruptIfUnchangedSync(path, `${path}.corrupt`, fp); } catch { /* 备份写不进去也不拦抛错本身 */ }
      throw corruptSaveLockError(path);
    }
  }
  const dir = pluginsDir(home);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.installed-${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(lock, null, 2) + "\n", "utf-8");
  renameRetrySync(tmp, lockPath(home));
}

/**  */
export async function saveLockAsync(home: string, lock: PluginLock): Promise<void> {
  const path = lockPath(home);
  let raw: string | null = null;
  const fp = await fileFingerprintAsync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = await readFileAsync(path, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      try { await copyCorruptIfUnchangedAsync(path, `${path}.corrupt`, fp); } catch { /* 备份写不进去也不拦抛错本身 */ }
      throw corruptSaveLockError(path);
    }
  }
  if (raw !== null) {
    try {
      assertSaveableLockShape(raw);
    } catch {
      try { await copyCorruptIfUnchangedAsync(path, `${path}.corrupt`, fp); } catch { /* 备份写不进去也不拦抛错本身 */ }
      throw corruptSaveLockError(path);
    }
  }
  const dir = pluginsDir(home);
  await mkdirAsync(dir, { recursive: true });
  const tmp = join(dir, `.installed-${process.pid}-${randomBytes(4).toString("hex")}.tmp`);
  await writeFileAsync(tmp, JSON.stringify(lock, null, 2) + "\n", "utf-8");
  await renameRetryAsync(tmp, lockPath(home));
}

/**  */
/** @deprecated 第 101 批登记：async 路径改用 sha256FileAsync（第 98 批已有）；同步版保留兼容。 */
export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** sha256File 的 async 等价（第 98 批）：哈希口径逐字一致。 */
export async function sha256FileAsync(path: string): Promise<string> {
  return createHash("sha256").update(await readFileAsync(path)).digest("hex");
}

/** existsSync 的 async 等价（第 102 批）：stat 跟随软链、悬空软链为假， */
async function existsAsync(path: string): Promise<boolean> {
  try { await statAsync(path); return true; } catch { return false; }
}

function checkPluginName(name: string): void {
  if (!PLUGIN_NAME_RE.test(name)) {
    throw new PluginError(`插件名无效：${name}（只允许小写字母、数字、- 和 _，以字母或数字开头）`);
  }
}

/** @deprecated 第 102 批登记：async 路径改用 readManifestAsync；同步版保留兼容。 */
export function readManifest(dir: string): PluginManifest {
  const path = join(dir, "plugin.json");
  //第 46 批：plugin.json 本身也不许是符号链接、不过 1MB。
  try {
    const st = lstatSync(path);
    if (st.isSymbolicLink() || !st.isFile()) throw new PluginError(`plugin.json 不是普通文件（符号链接拒绝）：${path}`);
    if (st.size > MAX_PLUGIN_FILE_BYTES) throw new PluginError(`plugin.json 超过单文件上限 ${MAX_PLUGIN_FILE_BYTES} 字节：${path}`);
  } catch (err) {
    if (err instanceof PluginError) throw err;
    throw new PluginError(`缺少可读的 plugin.json：${path}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf-8")) as unknown;
  } catch {
    throw new PluginError(`缺少可读的 plugin.json：${path}`);
  }
  return decodeManifest(raw);
}

/** readManifest 的 async 等价（第 102 批）：软链/大小/缺失/损坏文案与 */
export async function readManifestAsync(dir: string): Promise<PluginManifest> {
  const path = join(dir, "plugin.json");
  try {
    const st = await lstatAsync(path);
    if (st.isSymbolicLink() || !st.isFile()) throw new PluginError(`plugin.json 不是普通文件（符号链接拒绝）：${path}`);
    if (st.size > MAX_PLUGIN_FILE_BYTES) throw new PluginError(`plugin.json 超过单文件上限 ${MAX_PLUGIN_FILE_BYTES} 字节：${path}`);
  } catch (err) {
    if (err instanceof PluginError) throw err;
    throw new PluginError(`缺少可读的 plugin.json：${path}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(await readFileAsync(path, "utf-8")) as unknown;
  } catch {
    throw new PluginError(`缺少可读的 plugin.json：${path}`);
  }
  return decodeManifest(raw);
}

/** plugin.json 解码/校验核（第 102 批抽出，sync/async 共用）。 */
function decodeManifest(raw: unknown): PluginManifest {
  if (!raw || typeof raw !== "object") throw new PluginError("plugin.json 格式错误：顶层必须是对象");
  const m = raw as Record<string, unknown>;
  const name = m["name"];
  if (typeof name !== "string" || !name) throw new PluginError("plugin.json 缺少 name");
  checkPluginName(name);
  const version = m["version"];
  if (typeof version !== "string" || !version) throw new PluginError("plugin.json 缺少 version");
  const skills = m["skills"];
  if (!Array.isArray(skills) || !skills.length || skills.some((s) => typeof s !== "string" || !s)) {
    throw new PluginError("plugin.json 的 skills 必须是非空字符串数组");
  }
  //第 46 批：技能名拼进 skills/<name>.md 前先验字符集，../ 之类直接拒。
  for (const s of skills as string[]) {
    if (!SKILL_NAME_RE.test(s) || s.includes("..")) {
      throw new PluginError(`技能名无效：${s}（只允许字母、数字、.、- 和 _，以字母或数字开头）`);
    }
  }
  const tools = m["tools"];
  if (tools !== undefined && (!Array.isArray(tools) || tools.some((t) => typeof t !== "string" || !/^[a-z][a-z0-9_]*$/.test(t)))) {
    throw new PluginError("plugin.json 的 tools 必须是非空字符串数组（Nyra 工具名）");
  }
  const permissions = m["permissions"];
  if (permissions !== undefined && (!Array.isArray(permissions) || permissions.some((p) => typeof p !== "string" || !p))) {
    throw new PluginError("plugin.json 的 permissions 必须是非空字符串数组");
  }
  //第 138 批：权限词表校验——词表外/矛盾声明直接拒装，不当没声明。
  const permVerdict = validatePluginPermissions(permissions as string[] | undefined);
  if (!permVerdict.ok) throw new PluginError(`plugin.json 权限声明无效：${permVerdict.problems.join("；")}`);
  const signature = sanitizeSignaturePin(m["signature"]);
  return {
    name,
    version,
    description: typeof m["description"] === "string" ? m["description"] : undefined,
    author: typeof m["author"] === "string" ? m["author"] : undefined,
    license: typeof m["license"] === "string" ? m["license"] : undefined,
    homepage: typeof m["homepage"] === "string" ? m["homepage"] : undefined,
    skills: [...(skills as string[])],
    tools: tools === undefined ? undefined : [...(tools as string[])],
    permissions: permissions === undefined ? undefined : permVerdict.normalized,
    ...(signature ? { signature } : {}),
  };
}

/**  */
function checkCollectableFile(baseReal: string, absPath: string, rel: string): void {
  const st = lstatSync(absPath);
  if (st.isSymbolicLink()) throw new PluginError(`插件文件是符号链接，拒绝安装：${rel}`);
  if (!st.isFile()) throw new PluginError(`插件文件不是普通文件，拒绝安装：${rel}`);
  if (st.size > MAX_PLUGIN_FILE_BYTES) {
    throw new PluginError(`插件文件超过单文件上限 ${MAX_PLUGIN_FILE_BYTES} 字节：${rel}`);
  }
  const real = realpathSync(absPath);
  if (real !== baseReal && !real.startsWith(baseReal + sep)) {
    throw new PluginError(`插件文件 realpath 落在源目录之外，拒绝安装：${rel}`);
  }
}

/** @deprecated 第 102 批登记：async 路径改用 listPluginFilesAsync；同步版保留兼容。 */
export function listPluginFiles(dir: string): string[] {
  const baseReal = realpathSync(dir);
  const out: string[] = ["plugin.json"];
  checkCollectableFile(baseReal, join(dir, "plugin.json"), "plugin.json");
  const collect = (sub: string, ext: string): void => {
    const subDir = join(dir, sub);
    if (!existsSync(subDir)) return;
    const dirStat = lstatSync(subDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new PluginError(`插件目录 ${sub}/ 是符号链接或不是目录，拒绝安装`);
    }
    for (const f of readdirSync(subDir).sort()) {
      //锁定文件里的键名一律用正斜杠：join() 在 Windows 上会写反斜杠，跨平台比对（verify/uninstall/upgrade）与测试期望都会失败。
      if (!f.endsWith(ext)) continue;
      const rel = `${sub}/${f}`;
      checkCollectableFile(baseReal, join(subDir, f), rel);
      out.push(rel);
    }
  };
  collect("skills", ".md");
  //面板资源（创造模式的番茄钟面板等）：仅允许自包含的 .html，随哈希锁定一起安装。
  collect("panel", ".html");
  if (out.length > MAX_PLUGIN_FILES) {
    throw new PluginError(`插件文件数 ${out.length} 超过上限 ${MAX_PLUGIN_FILES}，拒绝安装`);
  }
  return out;
}

/** checkCollectableFile 的 async 等价（第 102 批）：软链/普通文件/大小/ */
async function checkCollectableFileAsync(baseReal: string, absPath: string, rel: string): Promise<void> {
  const st = await lstatAsync(absPath);
  if (st.isSymbolicLink()) throw new PluginError(`插件文件是符号链接，拒绝安装：${rel}`);
  if (!st.isFile()) throw new PluginError(`插件文件不是普通文件，拒绝安装：${rel}`);
  if (st.size > MAX_PLUGIN_FILE_BYTES) {
    throw new PluginError(`插件文件超过单文件上限 ${MAX_PLUGIN_FILE_BYTES} 字节：${rel}`);
  }
  const real = await realpathAsync(absPath);
  if (real !== baseReal && !real.startsWith(baseReal + sep)) {
    throw new PluginError(`插件文件 realpath 落在源目录之外，拒绝安装：${rel}`);
  }
}

/** listPluginFiles 的 async 等价（第 102 批）：收集顺序（plugin.json → */
export async function listPluginFilesAsync(dir: string): Promise<string[]> {
  const baseReal = await realpathAsync(dir);
  const out: string[] = ["plugin.json"];
  await checkCollectableFileAsync(baseReal, join(dir, "plugin.json"), "plugin.json");
  const collect = async (sub: string, ext: string): Promise<void> => {
    const subDir = join(dir, sub);
    try { await statAsync(subDir); } catch { return; }
    const dirStat = await lstatAsync(subDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new PluginError(`插件目录 ${sub}/ 是符号链接或不是目录，拒绝安装`);
    }
    for (const f of (await readdirAsync(subDir)).sort()) {
      if (!f.endsWith(ext)) continue;
      const rel = `${sub}/${f}`;
      await checkCollectableFileAsync(baseReal, join(subDir, f), rel);
      out.push(rel);
    }
  };
  await collect("skills", ".md");
  await collect("panel", ".html");
  if (out.length > MAX_PLUGIN_FILES) {
    throw new PluginError(`插件文件数 ${out.length} 超过上限 ${MAX_PLUGIN_FILES}，拒绝安装`);
  }
  return out;
}

/** 文件树哈希清单（第 101 批切 async，第 102 批文件收集亦切 async； */
async function hashTreeAsync(dir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const rel of await listPluginFilesAsync(dir)) {
    files[rel] = await sha256FileAsync(join(dir, rel));
  }
  return files;
}

/** @deprecated 第 102 批登记：async 路径改用 validateSkillFilesAsync；同步版保留兼容。 */
export function validateSkillFiles(dir: string, manifest: PluginManifest): void {
  for (const skill of manifest.skills) {
    const path = join(dir, "skills", `${skill}.md`);
    if (!existsSync(path)) throw new PluginError(`清单声明的技能缺文件：skills/${skill}.md`);
    //第 46 批：parseSkillFile 会跟随符号链接读，先 lstat 拦下。
    const st = lstatSync(path);
    if (st.isSymbolicLink() || !st.isFile()) throw new PluginError(`技能文件是符号链接或不是普通文件，拒绝安装：skills/${skill}.md`);
    if (st.size > MAX_PLUGIN_FILE_BYTES) throw new PluginError(`技能文件超过单文件上限 ${MAX_PLUGIN_FILE_BYTES} 字节：skills/${skill}.md`);
    const parsed = parseSkillFile(path);
    if (parsed.name !== skill) {
      throw new PluginError(`技能文件 ${skill}.md 的 name 是 ${parsed.name}，与清单不一致`);
    }
    if (PROTECTED_BUILTIN_SKILLS.includes(skill)) {
      throw new PluginError(`技能名 ${skill} 是内置技能，插件不得顶替`);
    }
  }
  const listed = new Set(manifest.skills);
  for (const rel of listPluginFiles(dir)) {
    if (!rel.startsWith("skills/")) continue;
    const name = basename(rel, ".md");
    if (!listed.has(name)) throw new PluginError(`skills/${name}.md 未在清单的 skills 里声明`);
  }
}

/** validateSkillFiles 的 async 等价（第 102 批）：缺文件（stat 失败，含 */
export async function validateSkillFilesAsync(dir: string, manifest: PluginManifest): Promise<void> {
  for (const skill of manifest.skills) {
    const path = join(dir, "skills", `${skill}.md`);
    try { await statAsync(path); } catch { throw new PluginError(`清单声明的技能缺文件：skills/${skill}.md`); }
    const st = await lstatAsync(path);
    if (st.isSymbolicLink() || !st.isFile()) throw new PluginError(`技能文件是符号链接或不是普通文件，拒绝安装：skills/${skill}.md`);
    if (st.size > MAX_PLUGIN_FILE_BYTES) throw new PluginError(`技能文件超过单文件上限 ${MAX_PLUGIN_FILE_BYTES} 字节：skills/${skill}.md`);
    const parsed = await parseSkillFileAsync(path);
    if (parsed.name !== skill) {
      throw new PluginError(`技能文件 ${skill}.md 的 name 是 ${parsed.name}，与清单不一致`);
    }
    if (PROTECTED_BUILTIN_SKILLS.includes(skill)) {
      throw new PluginError(`技能名 ${skill} 是内置技能，插件不得顶替`);
    }
  }
  const listed = new Set(manifest.skills);
  for (const rel of await listPluginFilesAsync(dir)) {
    if (!rel.startsWith("skills/")) continue;
    const name = basename(rel, ".md");
    if (!listed.has(name)) throw new PluginError(`skills/${name}.md 未在清单的 skills 里声明`);
  }
}

/**  */
export const GIT_HTTPS_SOURCE_RE = /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:\/[^\s\\?#]*)?$/; // 第 53 批：拒查询串/片段（token 不落盘）
export const GIT_SSH_SOURCE_RE = /^git@[A-Za-z0-9.-]+:[A-Za-z0-9~][A-Za-z0-9._~/-]*$/;

/** 第 50 批：git 来源的主机（https/git@ 两种形态）；解析不出返回空串。 */
export function gitSourceHost(source: string): string {
  const t = source.trim();
  const https = /^https:\/\/([A-Za-z0-9.-]+)(?::\d+)?(?:\/|$)/.exec(t);
  if (https) return https[1]!.toLowerCase();
  const ssh = /^git@([A-Za-z0-9.-]+):/.exec(t);
  return ssh ? ssh[1]!.toLowerCase() : "";
}

/** 机主点名的私网 git 主机是合法场景，但云元数据/链路本地永不 clone。 */
export function assertGitSourceNotMetadata(source: string): void {
  const host = gitSourceHost(source);
  if (host && isMetadataHostOrIp(host)) {
    throw new PluginError(`git 来源指向云元数据/链路本地地址，拒绝拉取：${source.trim()}`);
  }
}

/** git rev-parse 超时（同步/async 同口径，第 74 批）。 */
export const GIT_REV_PARSE_TIMEOUT_MS = 10000;
/** git clone 超时（同步/async 同口径，第 74 批）。 */
export const GIT_CLONE_TIMEOUT_MS = 60000;
/**  */
export const GIT_NO_EOL_CONVERSION_ENV: Readonly<Record<string, string>> = {
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: "core.autocrlf",
  GIT_CONFIG_VALUE_0: "false",
  GIT_CONFIG_KEY_1: "core.eol",
  GIT_CONFIG_VALUE_1: "lf",
};
const GIT_KILL_GRACE_MS = 1000;
//单流存储封顶与同步子进程默认 maxBuffer 同口径（1MiB）：超限截断存储、继续排空管道（async 版不因clone 进度输出多就误杀；截断事实附在 stderr 尾，不静默吞）。
const GIT_MAX_OUTPUT_BYTES = 1024 * 1024;

export interface GitRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/**  */
export function runGitAsync(
  args: string[],
  opts: {
    timeoutMs: number;
    env: Record<string, string>;
    label?: string;
    command?: string;
  },
): Promise<GitRunResult> {
  const timeoutMs = opts.timeoutMs;
  return new Promise((resolvePromise) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(opts.command ?? "git", args, {
        windowsHide: true, env: opts.env, ...treeSpawnOptions(),
      });
    } catch (err: unknown) {
      resolvePromise({ status: null, stdout: "", stderr: err instanceof Error ? err.message : String(err) });
      return;
    }
    registerTrackedProcessTree(child, opts.label ?? "plugin-git");
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let truncated = false;
    let spawnError = "";
    let settled = false;
    let timedOut = false;
    let hardTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (status: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (hardTimer) clearTimeout(hardTimer);
      let stderr = Buffer.concat(errChunks).toString("utf-8");
      if (spawnError) stderr = `${stderr}${stderr ? "\n" : ""}${spawnError}`;
      if (truncated) stderr = `${stderr}${stderr ? "\n" : ""}git 输出超过 ${GIT_MAX_OUTPUT_BYTES} 字节存储上限，已截断`;
      if (timedOut) stderr = `${stderr}${stderr ? "\n" : ""}git 调用超时（${timeoutMs} 毫秒）`;
      resolvePromise({
        status: timedOut ? null : status,
        stdout: Buffer.concat(outChunks).toString("utf-8"),
        stderr,
      });
    };
    const timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      if (typeof child.pid === "number") killProcessTreeEscalating(child.pid, GIT_KILL_GRACE_MS);
      else killProcessTreeEscalating(child, GIT_KILL_GRACE_MS);
      hardTimer = setTimeout(() => {
        try { child.stdout?.destroy(); } catch { /* 管道已断 */ }
        try { child.stderr?.destroy(); } catch { /* 管道已断 */ }
        if (typeof child.pid === "number") killProcessTree(child.pid, "SIGKILL");
        finish(null);
      }, GIT_KILL_GRACE_MS + 1000);
    }, timeoutMs);
    const onData = (chunks: Buffer[], isErr: boolean) => (chunk: Buffer): void => {
      const prev = isErr ? errBytes : outBytes;
      if (isErr) errBytes += chunk.length; else outBytes += chunk.length;
      if (prev >= GIT_MAX_OUTPUT_BYTES) { truncated = true; return; } // 截断存储，继续排空
      if (chunk.length > GIT_MAX_OUTPUT_BYTES - prev) truncated = true;
      chunks.push(chunk.subarray(0, GIT_MAX_OUTPUT_BYTES - prev));
    };
    child.stdout?.on("data", onData(outChunks, false));
    child.stderr?.on("data", onData(errChunks, true));
    child.stdin?.on("error", () => { /* 子进程先退时 EPIPE 不算失败 */ });
    child.stdin?.end();
    child.on("error", (err) => {
      spawnError = err instanceof Error ? err.message : String(err);
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
}

/**  */
export function gitCloneFailureDetail(args: string[], result: GitRunResult): string {
  const stderr = result.stderr.trim();
  return `Command failed: git ${args.join(" ")}${stderr ? `\n${stderr}` : ""}`;
}

/**  */
export function gitProcessEnv(extra?: Record<string, string | undefined>): Record<string, string> {
  return buildChildEnv({
    GIT_TERMINAL_PROMPT: "0",
    USERPROFILE: process.env["USERPROFILE"],
    // macOS /usr/bin/git 是 xcrun 垫片：CI/机主用 DEVELOPER_DIR
    // 指定 Xcode 时剥掉它垫片可能落到未装的 CLT 而失败
    // （第 449 批 mac CI pin 解析为 null），透传该非密钥变量。
    DEVELOPER_DIR: process.env["DEVELOPER_DIR"],
    HOMEDRIVE: process.env["HOMEDRIVE"],
    HOMEPATH: process.env["HOMEPATH"],
    ...extra,
    //第 83 批：行尾转换关死（见 GIT_NO_EOL_CONVERSION_ENV），放 extra 之后，调用方不得覆盖。
    ...GIT_NO_EOL_CONVERSION_ENV,
  });
}

/**  */
export function parseGitRepoRootProbe(stdout: string): boolean {
  const lines = stdout.split(/\r?\n/);
  //完整输出恒为两行各带行尾（"true\n\n" 切出三段）；只有一行（"true\n"）说明 prefix 行缺失/被截断，不猜，fail-closed。
  return lines[0]?.trim() === "true" && lines.length >= 3 && lines[1] === "";
}

/** 目录 HEAD commit 解析（第 72/74 批 async 版）：只认仓库根目录 */
export async function gitHeadCommitAsync(dir: string, label = "plugin-git"): Promise<string | null> {
  try {
    const env = gitProcessEnv();
    // 瞬时失败（status null：超时/拉起失败，mac CI 并行
    // 负载下见过）重试一次；确定性非零（非仓库/子目录）
    // 不重试，fail-closed 口径不变（第 449 批）。
    const runRevParse = async (args: string[]) => {
      const first = await runGitAsync(args, {
        timeoutMs: GIT_REV_PARSE_TIMEOUT_MS, env, label,
      });
      if (first.status !== null) return first;
      return runGitAsync(args, {
        timeoutMs: GIT_REV_PARSE_TIMEOUT_MS, env, label,
      });
    };
    const probeRun = await runRevParse(
      ["-C", dir, "rev-parse", "--is-inside-work-tree", "--show-prefix"]);
    if (probeRun.status !== 0 || !parseGitRepoRootProbe(probeRun.stdout)) return null;
    const headRun = await runRevParse(["-C", dir, "rev-parse", "HEAD"]);
    if (headRun.status !== 0) return null;
    return normalizeCommitSha(headRun.stdout);
  } catch {
    return null;
  }
}

/** 第 78 批：按 pin SHA 拉回旧版的请求校验。只认确切 commit SHA */
function normalizeFetchCommit(fetchCommit: string | undefined): string | null {
  if (fetchCommit === undefined) return null;
  const verdict = decidePinnedFetch(fetchCommit, fetchCommit);
  if (verdict.action === "reject") throw new PluginError(verdict.reason);
  return verdict.commit;
}

function pinnedFetchFailure(sourceLabel: string, req: string, detail: string): PluginError {
  return new PluginError(
    `按 pin 拉取失败：来源 ${sourceLabel} 拉不到确切 commit ${req}（${detail}），拒绝改装来源最新版；` +
    `确认该 commit 仍在来源仓库里，或走预览确认流程显式更新 pin`,
  );
}

/** 按 pin checkout（第 78 批 async 版）：git 走 runGitAsync，口径不变。 */
async function checkoutPinnedCommitAsync(repoDir: string, req: string, sourceLabel: string, remote: boolean): Promise<void> {
  if (await gitHeadCommitAsync(repoDir) === req) return;
  const env = remote ? gitProcessEnv({ GIT_ALLOW_PROTOCOL: "https:ssh" }) : gitProcessEnv();
  const tryGit = async (args: string[], timeoutMs: number): Promise<boolean> => {
    const run = await runGitAsync(args, { timeoutMs, env, label: "plugin-git-pinned" });
    return run.status === 0;
  };
  if (remote) {
    const fetched = await tryGit(["-C", repoDir, "fetch", "--depth", "1", "origin", req], GIT_CLONE_TIMEOUT_MS)
      || await tryGit(["-C", repoDir, "fetch", "--unshallow", "origin"], GIT_CLONE_TIMEOUT_MS);
    if (!fetched) throw pinnedFetchFailure(sourceLabel, req, "按 SHA fetch 与拉全历史都失败");
  }
  if (!await tryGit(["-C", repoDir, "checkout", "-q", "--detach", req], GIT_CLONE_TIMEOUT_MS)) {
    throw pinnedFetchFailure(sourceLabel, req, "checkout 该 commit 失败");
  }
  const verdict = decidePinnedFetch(req, await gitHeadCommitAsync(repoDir));
  if (verdict.action === "reject") throw new PluginError(verdict.reason);
}

type ResolvedPluginSource = { kind: "local" | "git"; dir: string; commit: string | null; cleanup?: () => void };

/**  */
function classifyPluginSource(source: string): { trimmed: string; isGit: boolean } {
  const trimmed = source.trim();
  if (!trimmed) throw new PluginError("来源不能为空");
  if (trimmed.startsWith("-")) {
    throw new PluginError(`来源无效：${trimmed}（不接受以 - 开头的来源）`);
  }
  if (GIT_HTTPS_SOURCE_RE.test(trimmed) || GIT_SSH_SOURCE_RE.test(trimmed)) {
    assertGitSourceNotMetadata(trimmed);
    return { trimmed, isGit: true };
  }
  if (/^http:\/\//i.test(trimmed)) {
    throw new PluginError("只接受 https 或 git@ 来源，不接受明文 http");
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*::/.test(trimmed) || /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(trimmed) || /^git@/.test(trimmed)) {
    throw new PluginError(`来源无效：${trimmed}（git 来源只接受 https://host/path 或 git@host:path）`);
  }
  return { trimmed, isGit: false };
}

function assertLocalSourceDir(trimmed: string): string {
  const dir = resolve(trimmed);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw new PluginError(`本地来源不存在或不是目录：${dir}`);
  }
  return dir;
}

/**  */
async function resolveSourceAsync(source: string, fetchCommit?: string): Promise<ResolvedPluginSource> {
  const req = normalizeFetchCommit(fetchCommit);
  const { trimmed, isGit } = classifyPluginSource(source);
  if (isGit) {
    let tmp = "";
    try {
      //第 48 批不可预测；第 77 批回落 tmpdir() 而非写死 /tmp（Windows 无此目录）。
      tmp = mkdtempSync(join(process.env["TMPDIR"] || tmpdir(), "nyra-plugin-"));
      const args = ["clone", "--depth", "1", "--", trimmed, join(tmp, "repo")];
      const run = await runGitAsync(args, {
        timeoutMs: GIT_CLONE_TIMEOUT_MS,
        //第 47 批：git 子进程环境走白名单（HOME 在内，~/.ssh 密钥文件照常可用），只显式补非密钥的 git 开关与 Windows 家目录（第 77 批gitProcessEnv）；密钥类 
        env: gitProcessEnv({ GIT_ALLOW_PROTOCOL: "https:ssh" }),
        label: "plugin-git-clone",
      });
      if (run.status !== 0) throw new Error(gitCloneFailureDetail(args, run));
    } catch (err: unknown) {
      try { if (tmp) rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
      throw new PluginError(`git 拉取失败：${trimmed}（${err instanceof Error ? err.message : String(err)}）`);
    }
    const repoDir = join(tmp, "repo");
    //第 72 批：clone 完立刻解析确切 commit 做 pin，解析不出 fail-closed。
    const headCommit = await gitHeadCommitAsync(repoDir);
    if (!headCommit) {
      try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
      throw new PluginError(`git 来源解析不出确切 commit，拒绝安装（无 pin 不装）：${trimmed}`);
    }
    //第 78 批：按确切 SHA 拉回 pin 住的旧版，拉不到拒绝。
    if (req) {
      try {
        await checkoutPinnedCommitAsync(repoDir, req, trimmed, true);
      } catch (err: unknown) {
        try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
        throw err;
      }
    }
    return {
      kind: "git",
      dir: repoDir,
      commit: req ?? headCommit,
      cleanup: () => { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } },
    };
  }
  const dir = assertLocalSourceDir(trimmed);
  if (req) {
    //第 78 批：本地来源按 pin 拉旧版走临时 clone，不动用户工作树。
    if (!await gitHeadCommitAsync(dir)) {
      throw new PluginError(`按 pin 拉取只支持 git 来源：本地目录 ${dir} 不是 git 仓库根，拉不到确切 commit ${req}，拒绝改装当前目录内容`);
    }
    let tmp = "";
    try {
      tmp = mkdtempSync(join(process.env["TMPDIR"] || tmpdir(), "nyra-plugin-"));
      const args = ["clone", "-q", "--no-hardlinks", "--", dir, join(tmp, "repo")];
      const run = await runGitAsync(args, {
        timeoutMs: GIT_CLONE_TIMEOUT_MS,
        env: gitProcessEnv(),
        label: "plugin-git-pinned",
      });
      if (run.status !== 0) throw new Error(gitCloneFailureDetail(args, run));
      await checkoutPinnedCommitAsync(join(tmp, "repo"), req, dir, false);
    } catch (err: unknown) {
      try { if (tmp) rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
      if (err instanceof PluginError) throw err;
      throw pinnedFetchFailure(dir, req, err instanceof Error ? err.message : String(err));
    }
    return {
      kind: "local",
      dir: join(tmp, "repo"),
      commit: req,
      cleanup: () => { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } },
    };
  }
  return { kind: "local", dir, commit: await gitHeadCommitAsync(dir) };
}

export interface InstallResult {
  name: string;
  version: string;
  upgraded: boolean;
  /** 升级时因用户改过而保留未覆盖的文件。 */
  keptModified: string[];
  files: string[];
  /** 第 72 批：本次 pin 住的 commit（本地非 git 来源为 null）。 */
  commit: string | null;
  /** 第 72 批：pin 是否相对旧记录更新/清除过（首次记录不算更新）。 */
  pinUpdated: boolean;
  /** 第 72 批：安装内容文件哈希清单的树哈希。 */
  treeHash: string;
}

/**  */
export function pluginTreeHash(files: Record<string, string>): string {
  return treeHashOfFiles(files);
}

export interface PluginInstallPreview {
  name: string; version: string; description?: string | undefined;
  skills: string[]; tools: string[]; permissions: string[];
  source: string; treeHash: string; fileCount: number;
  /** 第 72 批：来源解析到的确切 commit（本地非 git 来源为 null）。 */
  commit: string | null;
  /** 第 72 批：已安装记录现有的 pin commit（没装过/没 pin/没给 home 为 null）。 */
  pinnedCommit: string | null;
  /**  */
  pinWillUpdate: boolean | null;
  /** 第 78 批：本次按 pin 拉取的确切 commit（没要求按 pin 拉为 null/缺省）。 */
  fetchCommit?: string | null;
}

/** 第 78 批：预览选项。fetchCommit 给确切 SHA 时预览拉的是 pin 住的旧版，不是来源 HEAD。 */
export interface PreviewPluginInstallOptions {
  fetchCommit?: string;
}

/**  */
/** 退役同步兼容版 previewPluginInstall（第 81 批）：只保留 async 版。 */
export async function previewPluginInstallAsync(source: string, home?: string, opts?: PreviewPluginInstallOptions): Promise<PluginInstallPreview> {
  return previewFromResolvedAsync(source, home, await resolveSourceAsync(source, opts?.fetchCommit), opts?.fetchCommit);
}

/** 预览核（第 101 批切 async，第 102 批清单/技能校验亦切 Async 双生）： */
async function previewFromResolvedAsync(source: string, home: string | undefined, resolved: ResolvedPluginSource, fetchCommit?: string): Promise<PluginInstallPreview> {
  try {
    const manifest = await readManifestAsync(resolved.dir);
    await validateSkillFilesAsync(resolved.dir, manifest);
    const files = await hashTreeAsync(resolved.dir);
    //第 72 批：给了 home 就把现有 pin 一并预览——pin 会变必须在确认前明示，确认后 installPluginAsync 才允许更新 pin。
    let pinnedCommit: string | null = null;
    let pinWillUpdate: boolean | null = null;
    if (home) {
      pinnedCommit = normalizeCommitSha((await loadLockAsync(home)).plugins[manifest.name]?.commit ?? null);
      pinWillUpdate = pinnedCommit !== null && pinnedCommit !== resolved.commit;
    }
    return {
      name: manifest.name, version: manifest.version, description: manifest.description,
      skills: [...manifest.skills], tools: [...(manifest.tools ?? [])],
      permissions: [...(manifest.permissions ?? [])],
      source, treeHash: pluginTreeHash(files), fileCount: Object.keys(files).length,
      commit: resolved.commit, pinnedCommit, pinWillUpdate,
      fetchCommit: normalizeFetchCommit(fetchCommit),
    };
  } finally {
    resolved.cleanup?.();
  }
}

/**  */
export function formatPluginInstallPreview(preview: PluginInstallPreview): string {
  let commitLine: string;
  if (preview.commit) {
    if (preview.pinnedCommit === preview.commit) {
      commitLine = `来源 commit：${shortPin(preview.commit)}（与现有 pin 一致）`;
    } else if (preview.pinWillUpdate) {
      commitLine = `来源 commit：${shortPin(preview.commit)}（现有 pin ${shortPin(preview.pinnedCommit)}，确认后更新 pin）`;
    } else if (preview.pinWillUpdate === null) {
      commitLine = `来源 commit：${shortPin(preview.commit)}（未查现有 pin，确认后按此 pin 记录）`;
    } else {
      commitLine = `来源 commit：${shortPin(preview.commit)}（确认后按此 pin 记录）`;
    }
  } else if (preview.pinWillUpdate) {
    commitLine = `来源 commit：无（本地非 git 来源；现有 pin ${shortPin(preview.pinnedCommit)}，确认后将清除 pin）`;
  } else if (preview.pinWillUpdate === null) {
    commitLine = "来源 commit：无（本地非 git 来源；未查现有 pin，内容以树哈希绑定）";
  } else {
    commitLine = "来源 commit：无（本地非 git 来源，不记 pin；内容以树哈希绑定）";
  }
  //第 78 批：按 pin 拉旧版必须在确认前明示——装的不是来源最新版，拉不到或内容哈希与 pin 记录不符会拒绝，不静默换版。
  const pinnedLine = preview.fetchCommit
    ? `按 pin 拉取：确切 commit ${shortPin(preview.fetchCommit)}（不是来源最新版；拉不到或哈希不符即拒绝，不静默换版）\n`
    : "";
  return (
    `插件：${preview.name} v${preview.version}${preview.description ? ` — ${preview.description}` : ""}\n` +
    `来源：${preview.source}（${preview.fileCount} 个文件）\n` +
    `${commitLine}\n` +
    pinnedLine +
    `内容树哈希 tree_hash：${shortPin(preview.treeHash)}（确认后按此哈希复核，内容被换即拒绝）\n` +
    `技能：${preview.skills.join("、") || "无"}\n` +
    `声明的工具：${preview.tools.join("、") || "未声明"}\n` +
    `声明的权限：${preview.permissions.join("、") || "未声明"}\n`
  );
}

function comparePluginVersions(a: string, b: string): number | null {
  const pa = a.split(".").map((x) => /^\d+$/.test(x) ? Number(x) : NaN);
  const pb = b.split(".").map((x) => /^\d+$/.test(x) ? Number(x) : NaN);
  if (pa.some(Number.isNaN) || pb.some(Number.isNaN)) return null;
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

export interface InstallPluginOptions {
  force?: boolean;
  expectedTreeHash?: string;
  /** 第 72 批：预览时看到的 commit，实际不一致即拒绝（确认后来源被换）。 */
  expectedCommit?: string | null;
  /** 第 72 批：显式更新 commit pin（调用方已向用户确认过新 commit）。 */
  updatePin?: boolean;
  /** 第 78 批：按确切 commit SHA 拉回 pin 住的旧版（不拉来源 HEAD）。 */
  fetchCommit?: string;
}

/**  */
let installChain: Promise<void> = Promise.resolve();
function serializeInstall<T>(fn: () => Promise<T>): Promise<T> {
  const run = installChain.then(fn);
  installChain = run.then(() => undefined, () => undefined);
  return run;
}

export async function installPluginAsync(
  home: string,
  source: string,
  opts?: InstallPluginOptions,
): Promise<InstallResult> {
  const resolved = await resolveSourceAsync(source, opts?.fetchCommit);
  return serializeInstall(() => installFromResolvedAsync(home, source, opts, resolved));
}

async function installFromResolvedAsync(
  home: string,
  source: string,
  opts: InstallPluginOptions | undefined,
  resolved: ResolvedPluginSource,
): Promise<InstallResult> {
  try {
    const manifest = await readManifestAsync(resolved.dir);
    await validateSkillFilesAsync(resolved.dir, manifest);
    const lock = await loadLockAsync(home);
    const existing = lock.plugins[manifest.name];
    //H6：撞见卸载墓碑时拒绝重装——删了的东西不许被重装/升级悄悄复活。显式重装（--force / nyra market install）是用户自己的决定：清掉墓碑继续装。市场安装走同一入口，见 market
    const tomb = lock.tombstones?.[manifest.name];
    if (tomb && !opts?.force) {
      throw new PluginError(`插件 ${manifest.name} 已于 ${tomb.uninstalled_at} 卸载（墓碑）：重装请加 --force（显式重装会清掉墓碑）`);
    }
    //第 53 批：同名换 git 来源 / 降级不静默覆盖（供应链回滚与换源冒充）；本地目录升级路径不同是常态，只拦 git 来源变化。显式--force 是用户自己的决定，放行。
    if (existing && !opts?.force) {
      const wasGit = GIT_HTTPS_SOURCE_RE.test(existing.source.trim()) || GIT_SSH_SOURCE_RE.test(existing.source.trim());
      const isGit = resolved.kind === "git";
      if (wasGit && isGit && existing.source.trim() !== source.trim()) {
        throw new PluginError(`插件 ${manifest.name} 已从 ${existing.source} 安装，新来源 ${source} 不同：换源重装请加 --force`);
      }
      const cmp = comparePluginVersions(manifest.version, existing.version);
      if (cmp !== null && cmp < 0) {
        throw new PluginError(`插件 ${manifest.name} 已安装 v${existing.version}，新来源是更旧的 v${manifest.version}：降级请加 --force`);
      }
    }
    //第 72 批：commit pin 判定（fail-closed）。已有 pin 且实际commit 不一致（含新来源解析不出 commit、pin 会被清掉）时，只有显式路径放行：--force、updat
    const pinVerdict = decideCommitPin(existing?.commit ?? null, resolved.commit, {
      force: opts?.force,
      updatePin: opts?.updatePin,
      previewConfirmed: Boolean(opts?.expectedTreeHash),
      ...(opts?.expectedCommit !== undefined ? { expectedCommit: opts.expectedCommit } : {}),
    });
    if (pinVerdict.action === "reject") {
      throw new PluginError(`插件 ${manifest.name} ${pinVerdict.reason}`);
    }
    //第 138 批：升级扩权门——新版声明旧版没有的权限，须显式确认
    //（--force 或预览确认绑定），不静默扩权。旧账本无权限记录时
    //不追溯（首次记录口径），新装即落账本、之后扩权必过门。
    if (existing?.permissions) {
      const added = addedPermissions(existing.permissions, manifest.permissions);
      if (added.length && !opts?.force && !opts?.expectedTreeHash) {
        throw new PluginError(
          `插件 ${manifest.name} 新版新增权限声明：${added.join("、")}，拒绝静默扩权；确认请走预览确认流程，或加 --force`);
      }
    }
    //第 78 批：按 pin 拉取的兜底复核——resolve 段已 checkout 并验HEAD，这里再判一次，任何解析路径漏验都不许把别的版本装进来。
    if (opts?.fetchCommit !== undefined) {
      const fetchVerdict = decidePinnedFetch(opts.fetchCommit, resolved.commit);
      if (fetchVerdict.action === "reject") {
        throw new PluginError(`插件 ${manifest.name} ${fetchVerdict.reason}`);
      }
    }
    //跨插件技能名冲突：不顶替、不合并。
    for (const [otherName, rec] of Object.entries(lock.plugins)) {
      if (otherName === manifest.name) continue;
      const otherSkills = Object.keys(rec.files)
        .filter((f) => f.startsWith("skills/"))
        .map((f) => basename(f, ".md"));
      for (const skill of manifest.skills) {
        if (otherSkills.includes(skill)) {
          throw new PluginError(`技能名 ${skill} 已被插件 ${otherName} 提供，拒绝安装（不顶替、不合并）`);
        }
      }
    }
    const dest = pluginDir(home, manifest.name);
    //第 48 批：目标侧预埋软链（dest/skills -> 区外）此前 copy 跟随写出。
    await assertNotSymlinkAsync(dest, manifest.name);
    await assertNotSymlinkAsync(join(dest, "skills"), manifest.name);
    await assertNotSymlinkAsync(join(dest, "panel"), manifest.name);
    const keptModified: string[] = [];
    const newFiles = await hashTreeAsync(resolved.dir);
    if (opts?.expectedTreeHash && pluginTreeHash(newFiles) !== opts.expectedTreeHash) {
      throw new PluginError("插件内容与确认预览时不一致（来源在确认后被改动），拒绝安装；请重新预览确认");
    }
    //第 78 批：按 pin 拉回的旧版，内容树哈希必须与 pin 时落账本的tree_hash 一致——同 SHA 拉回不同内容（来源仓库被重写/哈希碰撞/账本被改）即拒绝，不静默接受。账本没记 tree_ha
    if (
      opts?.fetchCommit !== undefined && existing?.tree_hash
      && normalizeCommitSha(existing.commit ?? null) === normalizeCommitSha(opts.fetchCommit)
      && pluginTreeHash(newFiles) !== existing.tree_hash
    ) {
      throw new PluginError(
        `插件 ${manifest.name} 按 pin 拉回的 commit ${shortPin(opts.fetchCommit)} 内容树哈希与 pin 记录不一致` +
        `（记录 ${shortPin(existing.tree_hash)}，实际 ${shortPin(pluginTreeHash(newFiles))}），拒绝安装，不静默换版`,
      );
    }
    //第 138 批：升级前把当前版文件快照到 .rollback/<name>/（回滚
    //本体），元数据随新记录 previous 落账本。快照失败即拒装，
    //不装一个回不去的新版。用户改过的文件按现状快照（哈希对不上
    //账本时回滚会明示拒绝，不冒充原版）。
    if (existing) {
      const snapDir = rollbackDir(home, manifest.name);
      await assertNotSymlinkAsync(snapDir, manifest.name);
      await rmAsync(snapDir, { recursive: true, force: true });
      for (const rel of Object.keys(existing.files)) {
        const srcFile = join(dest, rel);
        if (!(await existsAsync(srcFile))) continue;
        const snapFile = join(snapDir, rel);
        await mkdirAsync(dirname(snapFile), { recursive: true });
        await copyFileAsync(srcFile, snapFile);
      }
    }
    if (existing) {
      //升级：只覆盖与锁定文件哈希一致的文件（curator lock）。
      for (const [rel] of Object.entries(newFiles)) {
        const target = join(dest, rel);
        const oldHash = existing.files[rel];
        if (oldHash && (await existsAsync(target)) && (await sha256FileAsync(target)) !== oldHash) {
          keptModified.push(rel);
          continue;
        }
        await mkdirAsync(dirname(target), { recursive: true });
        await assertNotSymlinkAsync(target, rel);
        if (!(await isWithinCanonicalAsync(dest, target))) throw new PluginError(`插件目标越出安装目录：${rel}`);
        await copyFileAsync(join(resolved.dir, rel), target);
      }
      //旧版有、新版没有的文件：未改过才删，改过则保留。
      for (const rel of Object.keys(existing.files)) {
        if (rel in newFiles) continue;
        const target = join(dest, rel);
        if (!(await existsAsync(target))) continue;
        if ((await sha256FileAsync(target)) === existing.files[rel]) {
          try { await rmAsync(target, { force: true }); } catch { /* ignore */ }
        } else {
          keptModified.push(rel);
        }
      }
    } else {
      await mkdirAsync(join(dest, "skills"), { recursive: true });
      for (const rel of Object.keys(newFiles)) {
        const target = join(dest, rel);
        await mkdirAsync(dirname(target), { recursive: true });
        await assertNotSymlinkAsync(target, rel);
        if (!(await isWithinCanonicalAsync(dest, target))) throw new PluginError(`插件目标越出安装目录：${rel}`);
        await copyFileAsync(join(resolved.dir, rel), target);
      }
    }
    const held = new Set([...(existing?.held_modified ?? []), ...keptModified]);
    //被保留的文件在锁定文件里仍记旧哈希（verify 时按 held 处理，不算篡改）。
    const files: Record<string, string> = {};
    for (const [rel, hash] of Object.entries(newFiles)) {
      if (keptModified.includes(rel) && existing) files[rel] = existing.files[rel] ?? hash;
      else files[rel] = hash;
    }
    for (const rel of Object.keys(existing?.files ?? {})) {
      if (!(rel in files) && keptModified.includes(rel)) files[rel] = (existing as PluginRecord).files[rel]!;
    }
    //第 72 批：pin 与内容树哈希落账本。tree_hash 记的是新来源内容的清单哈希（keptModified 保留文件在 files 里仍记旧哈希，verify按 held 处理；tree_hash 是
    const commit = resolved.commit;
    const treeHash = pluginTreeHash(newFiles);
    lock.plugins[manifest.name] = {
      name: manifest.name,
      version: manifest.version,
      source,
      commit,
      pin: commit
        ? { commit, source_kind: resolved.kind, pinned_at: new Date().toISOString() }
        : null,
      tree_hash: treeHash,
      //第 138 批：签名优先 manifest 自带（只记录、status 恒预留
      //未验），否则沿用旧记录；任何路径不据它放行。
      ...(manifest.signature ? { signature: manifest.signature }
        : existing?.signature ? { signature: existing.signature } : {}),
      permissions: manifest.permissions ?? [],
      tools: manifest.tools ?? [],
      //新版未审：升级不继承旧版审核结论（内容已变）。
      review_status: "unreviewed" as PluginReviewStatus,
      chain_hash: installChainHash(existing?.chain_hash, manifest.version, treeHash),
      ...(existing ? {
        previous: {
          version: existing.version,
          ...(existing.tree_hash ? { tree_hash: existing.tree_hash } : {}),
          ...(existing.chain_hash ? { chain_hash: existing.chain_hash } : {}),
          commit: existing.commit ?? null,
          ...(existing.permissions ? { permissions: existing.permissions } : {}),
          files: { ...existing.files },
        },
      } : {}),
      installed_at: new Date().toISOString(),
      //H6：停用的插件重装/升级也不许悄悄打开（Hermes：已关闭的插件在安装程序中保持关闭）。stale/archived 不是用户意图，显式重装回 active。
      status: existing?.status === "disabled" ? "disabled" : "active",
      pinned: existing?.pinned ?? false,
      files,
      ...(held.size ? { held_modified: [...held] } : {}),
    };
    //H6：显式重装清掉墓碑（墓碑只拦悄悄复活，不拦用户自己的决定）。
    if (tomb) {
      delete lock.tombstones![manifest.name];
      if (!Object.keys(lock.tombstones!).length) delete lock.tombstones;
    }
    await saveLockAsync(home, lock);
    return {
      name: manifest.name,
      version: manifest.version,
      upgraded: Boolean(existing),
      keptModified,
      files: Object.keys(files),
      commit,
      pinUpdated: pinVerdict.action === "update",
      treeHash,
    };
  } finally {
    resolved.cleanup?.();
  }
}

export interface UninstallResult {
  name: string;
  removed: string[];
  /** 用户改过而保留未删的文件。 */
  keptModified: string[];
  missing: string[];
}

/** @deprecated 第 102 批登记：async 路径改用 uninstallPluginAsync；同步版保留兼容。 */
export function uninstallPlugin(home: string, name: string): UninstallResult {
  checkPluginName(name);
  const lock = loadLock(home);
  const rec = lock.plugins[name];
  if (!rec) throw new PluginError(`未安装插件：${name}`);
  const dest = pluginDir(home, name);
  const removed: string[] = [];
  const keptModified: string[] = [];
  const missing: string[] = [];
  for (const [rawRel, hash] of Object.entries(rec.files)) {
    //旧锁定文件里的键名可能是 Windows 反斜杠：统一成正斜杠再用，否则 removed/keptModified/missing 里会出现 "skills\\x.md"。
    const rel = rawRel.split(/[\\/]/).join("/");
    const target = join(dest, ...rel.split("/"));
    if (!isWithinCanonical(dest, target)) { missing.push(rel); continue; } // 第 48 批
    try { if (lstatSync(target).isSymbolicLink()) { keptModified.push(rel); continue; } } catch { missing.push(rel); continue; }
    if (!existsSync(target)) { missing.push(rel); continue; }
    if (sha256File(target) === hash) {
      try { rmSync(target, { force: true }); removed.push(rel); } catch { /* ignore */ }
    } else {
      keptModified.push(rel);
    }
  }
  //目录空了才删；留有用户改过的文件时保留目录并报告。
  try {
    if (existsSync(dest) && readdirSync(dest).length === 0) rmSync(dest, { recursive: true, force: true });
    else if (existsSync(join(dest, "skills")) && readdirSync(join(dest, "skills")).length === 0) {
      try { rmSync(join(dest, "skills"), { recursive: true, force: true }); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  delete lock.plugins[name];
  //H6：卸载写墓碑——锁定文件里不再有这条记录，但“删过”这个事实留下来。重装/升级/缓存回写撞见墓碑时拒绝（除非显式 --force）；setPluginStatus撞见墓碑时也拒绝。用户改过而保留的文件不进墓碑
  if (!lock.tombstones) lock.tombstones = {};
  lock.tombstones[name] = { uninstalled_at: new Date().toISOString(), files_removed: removed };
  saveLock(home, lock);
  return { name, removed, keptModified, missing };
}

/**  */
export function uninstallPluginAsync(home: string, name: string): Promise<UninstallResult> {
  return serializeInstall(async () => {
    checkPluginName(name);
    const lock = await loadLockAsync(home);
    const rec = lock.plugins[name];
    if (!rec) throw new PluginError(`未安装插件：${name}`);
    const dest = pluginDir(home, name);
    const removed: string[] = [];
    const keptModified: string[] = [];
    const missing: string[] = [];
    for (const [rawRel, hash] of Object.entries(rec.files)) {
      const rel = rawRel.split(/[\\/]/).join("/");
      const target = join(dest, ...rel.split("/"));
      if (!(await isWithinCanonicalAsync(dest, target))) { missing.push(rel); continue; }
      try { if ((await lstatAsync(target)).isSymbolicLink()) { keptModified.push(rel); continue; } } catch { missing.push(rel); continue; }
      if (!(await existsAsync(target))) { missing.push(rel); continue; }
      if ((await sha256FileAsync(target)) === hash) {
        try { await rmAsync(target, { force: true }); removed.push(rel); } catch { /* ignore */ }
      } else {
        keptModified.push(rel);
      }
    }
    try {
      if ((await existsAsync(dest)) && (await readdirAsync(dest)).length === 0) await rmAsync(dest, { recursive: true, force: true });
      else if ((await existsAsync(join(dest, "skills"))) && (await readdirAsync(join(dest, "skills"))).length === 0) {
        try { await rmAsync(join(dest, "skills"), { recursive: true, force: true }); } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    delete lock.plugins[name];
    if (!lock.tombstones) lock.tombstones = {};
    lock.tombstones[name] = { uninstalled_at: new Date().toISOString(), files_removed: removed };
    await saveLockAsync(home, lock);
    return { name, removed, keptModified, missing };
  });
}

/** 墓碑清单映射核（第 103 批抽出，sync/async 共用）：锁定文件里的 */
function tombstoneList(lock: PluginLock): { name: string; uninstalled_at: string; files_removed: string[] }[] {
  return Object.entries(lock.tombstones ?? {}).map(([name, t]) => ({ name, uninstalled_at: t.uninstalled_at, files_removed: t.files_removed }));
}

/**  */
/** 第 138 批：回滚快照目录（升级前当前版文件本体）。 */
export function rollbackDir(home: string, name: string): string {
  return join(pluginsDir(home), ".rollback", name);
}

export interface RollbackResult {
  name: string;
  fromVersion: string;
  toVersion: string;
  chainHash: string;
}

/**  */
export function rollbackPluginAsync(home: string, name: string): Promise<RollbackResult> {
  return serializeInstall(async () => {
    checkPluginName(name);
    const lock = await loadLockAsync(home);
    const rec = lock.plugins[name];
    if (!rec) throw new PluginError(`未安装插件：${name}`);
    const prev = rec.previous;
    if (!prev) throw new PluginError(`插件 ${name} 没有上一版快照，无法回滚（首次安装无 previous）`);
    const snapDir = rollbackDir(home, name);
    for (const [rel, hash] of Object.entries(prev.files)) {
      const snapFile = join(snapDir, ...rel.split("/"));
      if (!(await existsAsync(snapFile)) || (await sha256FileAsync(snapFile)) !== hash) {
        throw new PluginError(`插件 ${name} 回滚快照不完整或已被改动：${rel}，拒绝回滚`);
      }
    }
    const dest = pluginDir(home, name);
    await assertNotSymlinkAsync(dest, name);
    // 当前版快照到临时目录，恢复成功后与 .rollback 互换。
    const curSnap = join(pluginsDir(home), ".rollback", `.cur-${name}`);
    await rmAsync(curSnap, { recursive: true, force: true });
    for (const rel of Object.keys(rec.files)) {
      const srcFile = join(dest, ...rel.split("/"));
      if (!(await existsAsync(srcFile))) continue;
      const snapFile = join(curSnap, ...rel.split("/"));
      await mkdirAsync(dirname(snapFile), { recursive: true });
      await copyFileAsync(srcFile, snapFile);
    }
    // 删当前版独有且未改过的文件，再恢复上一版文件。
    for (const [rel, hash] of Object.entries(rec.files)) {
      if (rel in prev.files) continue;
      const target = join(dest, ...rel.split("/"));
      if ((await existsAsync(target)) && (await sha256FileAsync(target)) === hash) {
        await rmAsync(target, { force: true });
      }
    }
    for (const rel of Object.keys(prev.files)) {
      const target = join(dest, ...rel.split("/"));
      await mkdirAsync(dirname(target), { recursive: true });
      await assertNotSymlinkAsync(target, rel);
      if (!(await isWithinCanonicalAsync(dest, target))) throw new PluginError(`插件目标越出安装目录：${rel}`);
      await copyFileAsync(join(snapDir, ...rel.split("/")), target);
    }
    await rmAsync(snapDir, { recursive: true, force: true });
    await renameRetryAsync(curSnap, snapDir);
    const treeHash = prev.tree_hash ?? pluginTreeHash(prev.files);
    const chainHash = installChainHash(rec.chain_hash, prev.version, treeHash);
    lock.plugins[name] = {
      ...rec,
      version: prev.version,
      commit: prev.commit ?? null,
      pin: prev.commit ? { commit: prev.commit, source_kind: rec.pin?.source_kind ?? "local", pinned_at: new Date().toISOString() } : null,
      tree_hash: treeHash,
      permissions: prev.permissions ?? [],
      review_status: "unreviewed",
      chain_hash: chainHash,
      files: { ...prev.files },
      previous: {
        version: rec.version,
        ...(rec.tree_hash ? { tree_hash: rec.tree_hash } : {}),
        ...(rec.chain_hash ? { chain_hash: rec.chain_hash } : {}),
        commit: rec.commit ?? null,
        ...(rec.permissions ? { permissions: rec.permissions } : {}),
        files: { ...rec.files },
      },
    };
    delete lock.plugins[name]!.held_modified;
    await saveLockAsync(home, lock);
    return { name, fromVersion: rec.version, toVersion: prev.version, chainHash };
  });
}

/** 第 138 批：人工审核状态落账本（不自动放行/拦截加载，audit 明示）。 */
export function setPluginReview(home: string, name: string, status: PluginReviewStatus): PluginRecord {
  checkPluginName(name);
  const lock = loadLock(home);
  const rec = lock.plugins[name];
  if (!rec) throw new PluginError(`未安装插件：${name}`);
  rec.review_status = status;
  saveLock(home, lock);
  return rec;
}

export function setPluginReviewAsync(home: string, name: string, status: PluginReviewStatus): Promise<PluginRecord> {
  return serializeInstall(async () => {
    checkPluginName(name);
    const lock = await loadLockAsync(home);
    const rec = lock.plugins[name];
    if (!rec) throw new PluginError(`未安装插件：${name}`);
    rec.review_status = status;
    await saveLockAsync(home, lock);
    return rec;
  });
}

/** @deprecated 第 103 批登记：async 路径改用 listPluginTombstonesAsync；同步版保留兼容。 */
export function listPluginTombstones(home: string): { name: string; uninstalled_at: string; files_removed: string[] }[] {
  return tombstoneList(loadLock(home));
}

/** listPluginTombstones 的 async 等价（第 103 批）：映射核共用， */
export async function listPluginTombstonesAsync(home: string): Promise<{ name: string; uninstalled_at: string; files_removed: string[] }[]> {
  return tombstoneList(await loadLockAsync(home));
}

/** 改状态目标判定核（第 103 批抽出，sync/async 共用）：墓碑/未安装 */
function resolveStatusTarget(lock: PluginLock, name: string): PluginRecord {
  const rec = lock.plugins[name];
  if (!rec && lock.tombstones?.[name]) throw new PluginError(`插件 ${name} 已卸载（墓碑 ${lock.tombstones[name].uninstalled_at}）：先重装再改状态`);
  if (!rec) throw new PluginError(`未安装插件：${name}`);
  return rec;
}

/** 改固定目标判定核（第 103 批抽出，sync/async 共用）：只认已安装 */
function resolvePinnedTarget(lock: PluginLock, name: string): PluginRecord {
  const rec = lock.plugins[name];
  if (!rec) throw new PluginError(`未安装插件：${name}`);
  return rec;
}

/** 启用被完整性复检拒绝的报错核（第 103 批抽出，sync/async 共用文案）。 */
function integrityRejectEnableError(name: string, v: VerifyResult): PluginError {
  const bad = v.files.filter((f) => f.state !== "ok" && f.state !== "held")
    .map((f) => `${f.rel}:${f.state}`).join("、");
  return new PluginError(`插件 ${name} 内容完整性复检不过，拒绝启用（${bad}）；请重新安装或先卸载`);
}

/** @deprecated 第 103 批登记：async 路径改用 setPluginStatusAsync；同步版保留兼容。 */
export function setPluginStatus(home: string, name: string, status: PluginStatus): PluginRecord {
  checkPluginName(name);
  const lock = loadLock(home);
  const rec = resolveStatusTarget(lock, name);
  //第 72 批：启用前复检内容哈希清单——被篡改的插件不许启用（fail-closed）；停用/归档永远放行，关掉坏东西不该被拦。
  if (status === "active") {
    const v = verifyRecord(home, rec);
    if (!v.ok) {
      recordIntegrityReject(home, rec.name, v);
      throw integrityRejectEnableError(name, v);
    }
  }
  rec.status = status;
  saveLock(home, lock);
  return rec;
}

/** setPluginStatus 的 async 等价（第 103 批）：目标判定/启用复检拒绝 */
export function setPluginStatusAsync(home: string, name: string, status: PluginStatus): Promise<PluginRecord> {
  return serializeInstall(async () => {
    checkPluginName(name);
    const lock = await loadLockAsync(home);
    const rec = resolveStatusTarget(lock, name);
    //第 72 批：启用前复检内容哈希清单——被篡改的插件不许启用（fail-closed）；停用/归档永远放行，关掉坏东西不该被拦。
    if (status === "active") {
      const v = await verifyRecordAsync(home, rec);
      if (!v.ok) {
        await recordIntegrityRejectAsync(home, rec.name, v);
        throw integrityRejectEnableError(name, v);
      }
    }
    rec.status = status;
    await saveLockAsync(home, lock);
    return rec;
  });
}

/** @deprecated 第 103 批登记：async 路径改用 setPluginPinnedAsync；同步版保留兼容。 */
export function setPluginPinned(home: string, name: string, pinned: boolean): PluginRecord {
  checkPluginName(name);
  const lock = loadLock(home);
  const rec = resolvePinnedTarget(lock, name);
  rec.pinned = pinned;
  saveLock(home, lock);
  return rec;
}

/** setPluginPinned 的 async 等价（第 103 批）：目标判定文案核共用， */
export function setPluginPinnedAsync(home: string, name: string, pinned: boolean): Promise<PluginRecord> {
  return serializeInstall(async () => {
    checkPluginName(name);
    const lock = await loadLockAsync(home);
    const rec = resolvePinnedTarget(lock, name);
    rec.pinned = pinned;
    await saveLockAsync(home, lock);
    return rec;
  });
}

/** 插件清单排序核（sync/async 共用）。 */
function sortedPlugins(lock: PluginLock): PluginRecord[] {
  return Object.values(lock.plugins).sort((a, b) => a.name.localeCompare(b.name));
}

/**  */
/** @deprecated 第 101 批登记：async 路径改用 listPluginsAsync（第 98 批已有）；同步版保留兼容。 */
export function listPlugins(home: string): PluginRecord[] {
  return sortedPlugins(loadLock(home));
}

/** listPlugins 的 async 等价（第 98 批）：排序口径逐字一致。 */
export async function listPluginsAsync(home: string): Promise<PluginRecord[]> {
  return sortedPlugins(await loadLockAsync(home));
}

/** 完整性复检不过的 stderr 警告核（sync/async 共用文案）。 */
function integrityRejectWarning(pluginName: string, v: VerifyResult): string {
  const bad = v.files.filter((f) => f.state !== "ok" && f.state !== "held")
    .map((f) => `${f.rel}:${f.state}`).join("、");
  return `警告：插件 ${pluginName} 内容完整性复检不过（${bad}），本次不加载其技能；请重新安装或卸载\n`;
}

/** 锁定文件损坏时降级插件技能的 stderr 警告核（sync/async 共用文案）。 */
function pluginSkillsDegradeWarning(err: unknown): string {
  return `警告：${err instanceof Error ? err.message : String(err)}；本次不加载插件技能\n`;
}

/**  */
/** @deprecated 第 98 批登记：async 路径改用 pluginSkillDirsAsync；同步版保留兼容。 */
export function pluginSkillDirs(home: string): string[] {
  try {
    const dirs: string[] = [];
    for (const p of listPlugins(home)) {
      if (p.status !== "active") continue;
      const v = verifyRecord(home, p);
      if (!v.ok) {
        recordIntegrityReject(home, p.name, v);
        process.stderr.write(integrityRejectWarning(p.name, v));
        continue;
      }
      dirs.push(join(pluginDir(home, p.name), "skills"));
    }
    return dirs;
  } catch (err) {
    //第 43 批：锁定文件损坏时只降级插件技能（不回写、不拖垮 agent启动），stderr 明示；安装/卸载/改状态等写路径仍由 loadLock 抛错拦下。
    process.stderr.write(pluginSkillsDegradeWarning(err));
    return [];
  }
}

/** pluginSkillDirs 的 async 等价（第 98 批）：active 筛选、逐个顺序 */
export async function pluginSkillDirsAsync(home: string): Promise<string[]> {
  try {
    const dirs: string[] = [];
    for (const p of await listPluginsAsync(home)) {
      if (p.status !== "active") continue;
      const v = await verifyRecordAsync(home, p);
      if (!v.ok) {
        await recordIntegrityRejectAsync(home, p.name, v);
        process.stderr.write(integrityRejectWarning(p.name, v));
        continue;
      }
      dirs.push(join(pluginDir(home, p.name), "skills"));
    }
    return dirs;
  } catch (err) {
    process.stderr.write(pluginSkillsDegradeWarning(err));
    return [];
  }
}

export interface VerifyFileResult {
  rel: string;
  /** extra：第 72 批新增——安装目录里多出未登记在哈希清单的文件。 */
  state: "ok" | "modified" | "missing" | "held" | "extra";
}

export interface VerifyResult {
  name: string;
  files: VerifyFileResult[];
  ok: boolean;
}

/**  */
/** 复检判定核（第 98 批抽出，sync/async 共用）：比哈希前的状态判定—— */
function verifyPreHashState(
  st: { isSymbolicLink(): boolean; isFile(): boolean } | null,
  held: boolean,
): VerifyFileResult["state"] | null {
  if (st === null) return "missing";
  if (st.isSymbolicLink() || !st.isFile()) return "modified";
  if (held) return "held";
  return null;
}

/** 未登记文件（extra）判定核（sync/async 共用）。 */
function verifyExtraFiles(
  rec: PluginRecord, sub: string, ext: string, entries: string[],
): VerifyFileResult[] {
  const out: VerifyFileResult[] = [];
  for (const f of entries) {
    if (!f.endsWith(ext)) continue;
    const rel = `${sub}/${f}`;
    if (!(rel in rec.files)) out.push({ rel, state: "extra" });
  }
  return out;
}

/** 复检结论核（sync/async 共用）。 */
function verifyResultOf(rec: PluginRecord, files: VerifyFileResult[]): VerifyResult {
  return { name: rec.name, files, ok: files.every((f) => f.state === "ok" || f.state === "held") };
}

function verifyRecord(home: string, rec: PluginRecord): VerifyResult {
  const held = new Set(rec.held_modified ?? []);
  const files: VerifyFileResult[] = [];
  const dest = pluginDir(home, rec.name);
  for (const [rel, hash] of Object.entries(rec.files)) {
    const target = join(dest, rel);
    let st = null;
    try { st = lstatSync(target); } catch { /* 不存在：missing */ }
    const pre = verifyPreHashState(st, held.has(rel));
    if (pre !== null) files.push({ rel, state: pre });
    else files.push({ rel, state: sha256File(target) === hash ? "ok" : "modified" });
  }
  for (const [sub, ext] of [["skills", ".md"], ["panel", ".html"]] as const) {
    const subDir = join(dest, sub);
    let entries: string[];
    try {
      if (lstatSync(subDir).isSymbolicLink()) {
        files.push({ rel: `${sub}/`, state: "modified" });
        continue;
      }
      entries = readdirSync(subDir).sort();
    } catch { continue; }
    files.push(...verifyExtraFiles(rec, sub, ext, entries));
  }
  return verifyResultOf(rec, files);
}

/** verifyRecord 的 async 等价（第 98 批）：判定核共用、逐文件顺序 */
async function verifyRecordAsync(home: string, rec: PluginRecord): Promise<VerifyResult> {
  const held = new Set(rec.held_modified ?? []);
  const files: VerifyFileResult[] = [];
  const dest = pluginDir(home, rec.name);
  for (const [rel, hash] of Object.entries(rec.files)) {
    const target = join(dest, rel);
    let st = null;
    try { st = await lstatAsync(target); } catch { /* 不存在：missing */ }
    const pre = verifyPreHashState(st, held.has(rel));
    if (pre !== null) files.push({ rel, state: pre });
    else files.push({ rel, state: (await sha256FileAsync(target)) === hash ? "ok" : "modified" });
  }
  for (const [sub, ext] of [["skills", ".md"], ["panel", ".html"]] as const) {
    const subDir = join(dest, sub);
    let entries: string[];
    try {
      if ((await lstatAsync(subDir)).isSymbolicLink()) {
        files.push({ rel: `${sub}/`, state: "modified" });
        continue;
      }
      entries = (await readdirAsync(subDir)).sort();
    } catch { continue; }
    files.push(...verifyExtraFiles(rec, sub, ext, entries));
  }
  return verifyResultOf(rec, files);
}

/** @deprecated 第 99 批登记：async 路径改用 verifyPluginAsync；同步版保留兼容。 */
export function verifyPlugin(home: string, name: string): VerifyResult {
  checkPluginName(name);
  const rec = loadLock(home).plugins[name];
  if (!rec) throw new PluginError(`未安装插件：${name}`);
  return verifyRecord(home, rec);
}

/** verifyPlugin 的 async 等价（第 99 批）：名字校验、未安装文案与 */
export async function verifyPluginAsync(home: string, name: string): Promise<VerifyResult> {
  checkPluginName(name);
  const rec = (await loadLockAsync(home)).plugins[name];
  if (!rec) throw new PluginError(`未安装插件：${name}`);
  return verifyRecordAsync(home, rec);
}

/**  */
const integrityRejectSeen = new Set<string>();

/** 拒绝审计去重核（sync/async 共用同一张表）：首次命中回坏文件清单 */
function claimIntegrityReject(home: string, pluginName: string, v: VerifyResult): string[] | null {
  const bad = v.files.filter((f) => f.state !== "ok" && f.state !== "held")
    .map((f) => `${f.rel}:${f.state}`);
  const key = `${home}\0${pluginName}\0${bad.join(",")}`;
  if (integrityRejectSeen.has(key)) return null;
  integrityRejectSeen.add(key);
  return bad;
}

/** 拒绝审计行拼装核（sync/async 共用）。 */
function integrityRejectLine(pluginName: string, bad: string[]): string {
  return JSON.stringify({ ts: new Date().toISOString(), plugin: pluginName, action: "integrity_reject", files: bad });
}

function recordIntegrityReject(home: string, pluginName: string, v: VerifyResult): void {
  const bad = claimIntegrityReject(home, pluginName, v);
  if (bad === null) return;
  try {
    mkdirSync(pluginsDir(home), { recursive: true });
    appendLedgerLine(telemetryPath(home), integrityRejectLine(pluginName, bad));
  } catch { /* 审计写失败不影响拒绝本身 */ }
}

/** recordIntegrityReject 的 async 等价（第 98 批）：去重表与审计行 */
async function recordIntegrityRejectAsync(home: string, pluginName: string, v: VerifyResult): Promise<void> {
  const bad = claimIntegrityReject(home, pluginName, v);
  if (bad === null) return;
  try {
    await mkdirAsync(pluginsDir(home), { recursive: true });
    await appendLedgerLineAsync(telemetryPath(home), integrityRejectLine(pluginName, bad));
  } catch { /* 审计写失败不影响拒绝本身 */ }
}

export function recordUse(home: string, pluginName: string, skillName: string): void {
  try {
    mkdirSync(pluginsDir(home), { recursive: true });
    appendLedgerLine(
      telemetryPath(home),
      JSON.stringify({ ts: new Date().toISOString(), plugin: pluginName, skill: skillName, action: "use" }),
    ); // 第 56 批：分段轮转，只分段不删行
  } catch { /* 遥测写失败不影响主流程 */ }
}

/** 遥测行里某插件的最后使用时间核（sync/async 共用）：坏行跳过、 */
function lastUsedFromLines(lines: string[], pluginName: string): number | null {
  let last: number | null = null;
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as { ts?: string; plugin?: string };
      if (e.plugin === pluginName && typeof e.ts === "string") {
        const t = Date.parse(e.ts);
        if (Number.isFinite(t) && (last === null || t > last)) last = t;
      }
    } catch { /* 跳过坏行 */ }
  }
  return last;
}

function lastUsedAt(home: string, pluginName: string): number | null {
  try {
    //第 56 批：分段后读全部段（当前段不存在时归档段仍要读）。
    return lastUsedFromLines(readLedgerAllLines(telemetryPath(home)).lines, pluginName);
  } catch {
    return null;
  }
}

/** lastUsedAt 的 async 等价（第 100 批）：分段全读走 */
async function lastUsedAtAsync(home: string, pluginName: string): Promise<number | null> {
  try {
    return lastUsedFromLines((await readLedgerAllLinesAsync(telemetryPath(home))).lines, pluginName);
  } catch {
    return null;
  }
}

/** 生命周期刷新：active 且超过 STALE_AFTER_DAYS 没用过 → stale（pinned 不豁免， */
/** @deprecated 第 100 批登记：async 路径改用 refreshLifecycleAsync；同步版保留兼容。 */
export function refreshLifecycle(home: string, nowMs: number = Date.now()): string[] {
  const lock = loadLock(home);
  const changed: string[] = [];
  const cutoff = nowMs - STALE_AFTER_DAYS * 24 * 3600 * 1000;
  for (const rec of Object.values(lock.plugins)) {
    if (rec.status !== "active") continue;
    const last = lastUsedAt(home, rec.name);
    const installed = Date.parse(rec.installed_at);
    const ref = last ?? (Number.isFinite(installed) ? installed : nowMs);
    if (ref < cutoff) {
      rec.status = "stale";
      changed.push(rec.name);
    }
  }
  if (changed.length) saveLock(home, lock);
  return changed;
}

/** refreshLifecycle 的 async 等价（第 100 批）：loadLockAsync 读锁、 */
export async function refreshLifecycleAsync(home: string, nowMs: number = Date.now()): Promise<string[]> {
  const lock = await loadLockAsync(home);
  const changed: string[] = [];
  const cutoff = nowMs - STALE_AFTER_DAYS * 24 * 3600 * 1000;
  for (const rec of Object.values(lock.plugins)) {
    if (rec.status !== "active") continue;
    const last = await lastUsedAtAsync(home, rec.name);
    const installed = Date.parse(rec.installed_at);
    const ref = last ?? (Number.isFinite(installed) ? installed : nowMs);
    if (ref < cutoff) {
      rec.status = "stale";
      changed.push(rec.name);
    }
  }
  if (changed.length) await saveLockAsync(home, lock);
  return changed;
}

export interface AuditResult {
  staleNow: string[];
  verified: VerifyResult[];
  /** 第 138 批：未审核插件名（明示，不自动拦截）。 */
  unreviewed: string[];
}

/** @deprecated 第 99 批登记：async 路径改用 auditPluginsAsync；同步版保留兼容。 */
export function auditPlugins(home: string): AuditResult {
  const staleNow = refreshLifecycle(home);
  const plugins = listPlugins(home);
  const verified = plugins.map((p) => verifyPlugin(home, p.name));
  return { staleNow, verified, unreviewed: plugins.filter((p) => p.review_status !== "reviewed").map((p) => p.name) };
}

/** auditPlugins 的 async 等价（第 99 批）：先 refreshLifecycleAsync */
export async function auditPluginsAsync(home: string): Promise<AuditResult> {
  const staleNow = await refreshLifecycleAsync(home);
  const verified: VerifyResult[] = [];
  const plugins = await listPluginsAsync(home);
  for (const p of plugins) {
    verified.push(await verifyPluginAsync(home, p.name));
  }
  return { staleNow, verified, unreviewed: plugins.filter((p) => p.review_status !== "reviewed").map((p) => p.name) };
}

/** 登记表双候选路径（第 103 批抽出，sync/async 共用）：当前目录的 */
function registryCandidates(home: string): string[] {
  return [
    join(process.cwd(), "plugins", "registry.json"),
    join(pluginsDir(home), "registry.json"),
  ];
}

/** 登记表条目清洗/去重核（第 103 批抽出，sync/async 共用）：无 name */
function collectRegistryEntries(data: unknown, seen: Set<string>, out: RegistryEntry[]): void {
  const list = Array.isArray((data as { plugins?: RegistryEntry[] } | null)?.plugins)
    ? (data as { plugins: RegistryEntry[] }).plugins : [];
  for (const e of list) {
    if (!e || typeof e.name !== "string" || seen.has(e.name)) continue;
    seen.add(e.name);
    const sha = normalizeSha256Hex(e.sha256 ?? null);
    if (sha) e.sha256 = sha;
    else delete e.sha256;
    const commit = normalizeCommitSha(e.commit ?? null);
    if (commit) e.commit = commit;
    else delete e.commit;
    out.push(e);
  }
}

/** 登记表排序核（sync/async 共用）：按名字 localeCompare。 */
function sortedRegistry(out: RegistryEntry[]): RegistryEntry[] {
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** @deprecated 第 103 批登记：async 路径改用 loadRegistryAsync；同步版保留兼容。 */
export function loadRegistry(home: string): RegistryEntry[] {
  const seen = new Set<string>();
  const out: RegistryEntry[] = [];
  for (const path of registryCandidates(home)) {
    try {
      collectRegistryEntries(JSON.parse(readFileSync(path, "utf-8")) as unknown, seen, out);
    } catch { /* 没有登记文件是正常情况 */ }
  }
  return sortedRegistry(out);
}

/** loadRegistry 的 async 等价（第 103 批）：双候选顺序、去重、条目 */
export async function loadRegistryAsync(home: string): Promise<RegistryEntry[]> {
  const seen = new Set<string>();
  const out: RegistryEntry[] = [];
  for (const path of registryCandidates(home)) {
    try {
      collectRegistryEntries(JSON.parse(await readFileAsync(path, "utf-8")) as unknown, seen, out);
    } catch { /* 没有登记文件是正常情况 */ }
  }
  return sortedRegistry(out);
}

/** 登记表搜索过滤核（第 103 批抽出，sync/async 共用）：空查询全回， */
function filterRegistry(entries: RegistryEntry[], query?: string): RegistryEntry[] {
  const q = (query ?? "").trim().toLowerCase();
  return entries.filter((e) => {
    if (!q) return true;
    return e.name.toLowerCase().includes(q)
      || (e.description ?? "").toLowerCase().includes(q);
  });
}

/** @deprecated 第 103 批登记：async 路径改用 searchRegistryAsync；同步版保留兼容。 */
export function searchRegistry(home: string, query?: string): RegistryEntry[] {
  return filterRegistry(loadRegistry(home), query);
}

/** searchRegistry 的 async 等价（第 103 批）：过滤核共用，登记表走 */
export async function searchRegistryAsync(home: string, query?: string): Promise<RegistryEntry[]> {
  return filterRegistry(await loadRegistryAsync(home), query);
}
