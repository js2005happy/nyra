// src/plugins.ts — 最小插件市场（第 4 阶段，方案 2.3/4.4 + 2.6 第 6 条）。
//
// 插件 = 技能包：一个目录，含 plugin.json 清单 + skills/*.md。
// 信任模型（“装一个、信一个”，不追求数量）：
//  - 只装用户显式指定的来源（本地目录或 git URL）；绝不自动更新、绝不静默拉取。
//  - 装前验清单（名字、版本、技能列表与文件一致）；每个文件记 sha256 进锁定文件。
//  - 用户改过的技能文件不被重写（curator lock）：升级时只覆盖与锁定文件
//    哈希一致的文件，改过的文件原样保留并报告。
//  - 卸载只删哈希一致的文件；用户改过的文件留着并报告，全流程可逆、无残留
//    （除用户自己改过的文件外）。
// 技能生命周期：active → stale → archived；遥测写旁挂文件
// plugins/telemetry.jsonl，绝不写进 SKILL.md frontmatter；pinned 与状态正交；
// 内置技能硬保护，插件不得同名顶替。
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync,
  statSync, writeFileSync, copyFileSync,
} from "node:fs";
import { join, resolve, dirname, basename, sep } from "node:path";
import { tmpdir } from "node:os";
import { parseSkillFile } from "./skills.ts";
import { buildChildEnv } from "./childEnv.ts";
import {
  killProcessTree, killProcessTreeEscalating, registerTrackedProcessTree, treeSpawnOptions,
} from "./procTree.ts";
import { assertNotSymlink, isWithinCanonical } from "./pathGuard.ts";
import { isMetadataHostOrIp } from "./net.ts";
import { appendLedgerLine, readLedgerAllLines } from "./resourceLimits.ts";
import {
  decideCommitPin, decidePinnedFetch, normalizeCommitSha, normalizeSha256Hex, sanitizeSignaturePin,
  shortPin, treeHashOfFiles, type CommitPin, type SignaturePin,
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
  /**
   * 声明的工具白名单（Nyra 工具名，如 grep_search）；运行时调用仍走审批，
   * 白名单是给用户看的权限声明，不是执行时的豁免。创造模式生成的插件必须声明。
   */
  tools?: string[] | undefined;
  /** 声明的权限清单，如 network:none、fs:read-workspace、fs:write-workspace。 */
  permissions?: string[] | undefined;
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
  /**
   * 第 72 批：签名预留字段，只记形状不验不信（信任根须机主拍板，
   * 见 pluginPin.ts）；不得据它放宽 pin/哈希校验。
   */
  signature?: SignaturePin;
  installed_at: string;
  status: PluginStatus;
  pinned: boolean;
  /** 相对路径 -> sha256（plugin.json、skills/*.md 与 panel/*.html）。 */
  files: Record<string, string>;
  /** 升级时因用户改过而保留未覆盖的文件（verify 时不算篡改）。 */
  held_modified?: string[];
}

export interface PluginLock {
  version: 1;
  plugins: Record<string, PluginRecord>;
  /**
   * H6：卸载墓碑——删掉的插件只留这一条（名字 + 卸载时间 + 删了哪些文件），
   * 锁定文件里不再有它的记录。重装/升级/缓存回写都不许悄悄复活它：
   * installPlugin 撞见墓碑时除非显式 --force 否则拒绝；setPluginStatus
   * 撞见墓碑时直接报错。显式重装是用户自己的决定，清掉墓碑继续装。
   */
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

/**
 * 读锁定文件。不存在回空锁；损坏（含形状不对、读错误）先复制备份再
 * 抛 PluginError（第 43 批：第 42 批口径，损坏不当空账回写）——旧口径
 * 回空锁后，下一次安装/卸载/改状态的 saveLock 会整表覆盖，全部插件
 * 记录与卸载墓碑一起丢。备份用固定名 .corrupt 覆盖复制（pluginSkillDirs
 * 每次建 agent 都读，带时间戳会刷出一堆备份）；原文件始终不动。
 */
export function loadLock(home: string): PluginLock {
  const path = lockPath(home);
  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { version: 1, plugins: {} };
    throw err;
  }
  try {
    const data = JSON.parse(raw) as PluginLock;
    if (data && data.version === 1 && data.plugins && typeof data.plugins === "object" && !Array.isArray(data.plugins)) {
      // 旧锁定文件里的文件键名可能是 Windows 反斜杠：读入时统一成正斜杠，
      // 否则升级/校验/卸载的键名比对会在跨平台后失效。
      for (const rec of Object.values(data.plugins)) {
        const norm: Record<string, string> = {};
        for (const [k, v] of Object.entries(rec.files ?? {})) {
          const rel = k.split(/[\\/]/).join("/");
          // 第 48 批：锁定文件键名白名单——篡改成 ../../x 时升级/卸载
          // 的 join+rm/copy 会越出插件目录。不合规键丢弃。
          if (rel === "plugin.json" || /^skills\/[A-Za-z0-9][A-Za-z0-9_.-]*\.md$/.test(rel)
            || /^panel\/[A-Za-z0-9][A-Za-z0-9_.-]*\.html$/.test(rel)) norm[rel] = v;
        }
        rec.files = norm;
        // 第 72 批：pin 相关字段读入时清洗——账本被改成畸形 commit/
        // 树哈希时不让它冒充 pin（清洗不掉就当没有 pin，安装时按
        // 无 pin 重新记录；签名预留字段 status 强制回 reserved）。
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
      }
      // H6：墓碑只认形状对的条目（坏行丢掉，不让它拖垮整个锁定文件）。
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
  } catch {
    const backup = `${path}.corrupt`;
    try { copyFileSync(path, backup); } catch { /* 备份写不进去也不拦抛错本身 */ }
    throw new PluginError(`插件锁定文件 installed.json 已损坏（已备份到 ${backup}，原文件保留），请检查后恢复或删除重建`);
  }
}

export function saveLock(home: string, lock: PluginLock): void {
  // 第 43 批：拒绝覆盖损坏原文件（saveConfig 同款守卫）——直写入口
  // 拿着别处来的锁也不能把损坏的 installed.json 静默抹掉。
  const path = lockPath(home);
  if (existsSync(path)) {
    try {
      const data = JSON.parse(readFileSync(path, "utf-8")) as PluginLock;
      if (!data || data.version !== 1 || !data.plugins || typeof data.plugins !== "object" || Array.isArray(data.plugins)) {
        throw new Error("plugin lock shape invalid");
      }
    } catch {
      const backup = `${path}.corrupt`;
      try { copyFileSync(path, backup); } catch { /* 备份写不进去也不拦抛错本身 */ }
      throw new PluginError(`插件锁定文件 installed.json 已损坏，拒绝覆盖保存（已备份到 ${backup}，原文件保留），请检查后恢复或删除重建`);
    }
  }
  const dir = pluginsDir(home);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.installed-${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(lock, null, 2) + "\n", "utf-8");
  renameSync(tmp, lockPath(home));
}

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function checkPluginName(name: string): void {
  if (!PLUGIN_NAME_RE.test(name)) {
    throw new PluginError(`插件名无效：${name}（只允许小写字母、数字、- 和 _，以字母或数字开头）`);
  }
}

export function readManifest(dir: string): PluginManifest {
  const path = join(dir, "plugin.json");
  // 第 46 批：plugin.json 本身也不许是符号链接、不过 1MB。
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
  if (!raw || typeof raw !== "object") throw new PluginError("plugin.json 格式错误：顶层必须是对象");
  const m = raw as Record<string, unknown>;
  const name = m.name;
  if (typeof name !== "string" || !name) throw new PluginError("plugin.json 缺少 name");
  checkPluginName(name);
  const version = m.version;
  if (typeof version !== "string" || !version) throw new PluginError("plugin.json 缺少 version");
  const skills = m.skills;
  if (!Array.isArray(skills) || !skills.length || skills.some((s) => typeof s !== "string" || !s)) {
    throw new PluginError("plugin.json 的 skills 必须是非空字符串数组");
  }
  // 第 46 批：技能名拼进 skills/<name>.md 前先验字符集，../ 之类直接拒。
  for (const s of skills as string[]) {
    if (!SKILL_NAME_RE.test(s) || s.includes("..")) {
      throw new PluginError(`技能名无效：${s}（只允许字母、数字、.、- 和 _，以字母或数字开头）`);
    }
  }
  const tools = m.tools;
  if (tools !== undefined && (!Array.isArray(tools) || tools.some((t) => typeof t !== "string" || !/^[a-z][a-z0-9_]*$/.test(t)))) {
    throw new PluginError("plugin.json 的 tools 必须是非空字符串数组（Nyra 工具名）");
  }
  const permissions = m.permissions;
  if (permissions !== undefined && (!Array.isArray(permissions) || permissions.some((p) => typeof p !== "string" || !p))) {
    throw new PluginError("plugin.json 的 permissions 必须是非空字符串数组");
  }
  return {
    name,
    version,
    description: typeof m.description === "string" ? m.description : undefined,
    author: typeof m.author === "string" ? m.author : undefined,
    license: typeof m.license === "string" ? m.license : undefined,
    homepage: typeof m.homepage === "string" ? m.homepage : undefined,
    skills: [...(skills as string[])],
    tools: tools === undefined ? undefined : [...(tools as string[])],
    permissions: permissions === undefined ? undefined : [...(permissions as string[])],
  };
}

/**
 * 第 46 批：收集文件前逐个 lstat——符号链接（文件与目录）一律拒绝，
 * realpath 必须落在源目录内，单文件 ≤1MB、总数 ≤200。旧代码 readdir
 * 后直接 copyFileSync，skills/x.md 软链到 ~/.ssh/id_rsa 也会照抄进
 * 插件目录并记哈希。
 */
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

function listPluginFiles(dir: string): string[] {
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
      // 锁定文件里的键名一律用正斜杠：join() 在 Windows 上会写反斜杠，
      // 跨平台比对（verify/uninstall/upgrade）与测试期望都会失败。
      if (!f.endsWith(ext)) continue;
      const rel = `${sub}/${f}`;
      checkCollectableFile(baseReal, join(subDir, f), rel);
      out.push(rel);
    }
  };
  collect("skills", ".md");
  // 面板资源（创造模式的番茄钟面板等）：仅允许自包含的 .html，随哈希锁定一起安装。
  collect("panel", ".html");
  if (out.length > MAX_PLUGIN_FILES) {
    throw new PluginError(`插件文件数 ${out.length} 超过上限 ${MAX_PLUGIN_FILES}，拒绝安装`);
  }
  return out;
}

function hashTree(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const rel of listPluginFiles(dir)) {
    files[rel] = sha256File(join(dir, rel));
  }
  return files;
}

function validateSkillFiles(dir: string, manifest: PluginManifest): void {
  for (const skill of manifest.skills) {
    const path = join(dir, "skills", `${skill}.md`);
    if (!existsSync(path)) throw new PluginError(`清单声明的技能缺文件：skills/${skill}.md`);
    // 第 46 批：parseSkillFile 会跟随符号链接读，先 lstat 拦下。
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

/**
 * 第 46 批：git 来源只认两种全正则形态——https://host/path 与
 * git@host:path。旧判定 `\.git$` 让 `ext::sh -c ...#.git`、
 * `-oProxyCommand=...` 之类也能进 clone（ext 传输 = 任意命令执行）。
 * 以 - 开头、ext::/file: 等一律拒绝；clone 再加 `--` 分隔与
 * GIT_ALLOW_PROTOCOL=https:ssh 纵深防御。
 */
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
const GIT_KILL_GRACE_MS = 1000;
// 单流存储封顶与 execFileSync 默认 maxBuffer 同口径（1MiB）：超限
// 截断存储、继续排空管道（同步版超限直接抛错杀进程，async 版不因
// clone 进度输出多就误杀；截断事实附在 stderr 尾，不静默吞）。
const GIT_MAX_OUTPUT_BYTES = 1024 * 1024;

export interface GitRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/**
 * 第 74 批：async git 执行器（口径同第 72/73 批 foreignBranch /
 * shadowSnapshots）——async spawn 不阻塞事件循环，POSIX 自成进程组
 * 并登记信号转发（procTree），超时先 TERM 整组、宽限 1 秒后 KILL
 * 整组（传裸 pid，防 git 先退取消宽限放走忽略 TERM 的孙进程），
 * 杀后硬截止断管道不无限等占管道者。超时按失败计 status=null
 * （哪怕 git 抢在信号前以 0 退出也不当成功），stderr 附超时原因；
 * 启动失败（无 git 等）status=null 且错误信息进 stderr，不吞。
 * env 由调用方按既有口径传（buildChildEnv 白名单 + git 开关）。
 * command/label 只供测试注入假命令验超时杀树与登记，生产恒为
 * "git" / 调用方标签。marketplace 的 clone/rev-parse 共用本执行器。
 */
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

/**
 * 第 74 批：async clone 失败详情，形状对齐 execFileSync 抛错的
 * message（Command failed: git clone ... + stderr），调用方包裹的
 * 「git 拉取失败：<来源>（<详情>）」文案同步/async 不变，stderr
 * 与超时/截断原因不吞。
 */
export function gitCloneFailureDetail(args: string[], result: GitRunResult): string {
  const stderr = result.stderr.trim();
  return `Command failed: git ${args.join(" ")}${stderr ? `\n${stderr}` : ""}`;
}

/**
 * 第 77 批：git 子进程环境（白名单 + git 开关 + Windows 家目录）。
 * buildChildEnv 白名单只有 HOME；Windows 上 HOME 常未设置，git 靠
 * USERPROFILE / HOMEDRIVE+HOMEPATH 找家目录与全局配置（safe.directory
 * 等），全剥掉可能让 git 在 Windows 上找不到家目录而解析失败（第 72
 * 批 windows CI 实败：本地/git 来源 pin 一律 null）。这三个是非密钥的
 * 路径变量，显式补上（同 windowsSandbox 的 USERPROFILE 口径）；
 * 密钥类变量仍不进子进程。
 */
export function gitProcessEnv(extra?: Record<string, string | undefined>): Record<string, string> {
  return buildChildEnv({
    GIT_TERMINAL_PROMPT: "0",
    USERPROFILE: process.env.USERPROFILE,
    HOMEDRIVE: process.env.HOMEDRIVE,
    HOMEPATH: process.env.HOMEPATH,
    ...extra,
  });
}

/**
 * 第 77 批：判 `git rev-parse --is-inside-work-tree --show-prefix`
 * 的输出是否表示「目录本身就是仓库根」。根目录输出 "true\n\n"
 * （prefix 为空行），子目录 "true\nsub/\n"，裸仓库 "false\n\n"。
 * 此前用 --show-toplevel 与 realpathSync(dir) 做字符串相等比较：
 * Windows 上 git 输出正斜杠长名路径（C:/Users/runneradmin/...），
 * dir 却常是反斜杠 8.3 短名（C:\Users\RUNNER~1\...），realpath
 * 两侧拼写不保证归一，恒判不等 → pin 解析一律 null。改让 git
 * 自己报 prefix，不再比路径拼写，跨平台口径一致。输出形状不对
 * （缺行、非 true、prefix 非空）一律 false，fail-closed。
 * 行尾兼容 CRLF（Windows git 输出带 \r）。
 */
export function parseGitRepoRootProbe(stdout: string): boolean {
  const lines = stdout.split(/\r?\n/);
  // 完整输出恒为两行各带行尾（"true\n\n" 切出三段）；只有一行
  // （"true\n"）说明 prefix 行缺失/被截断，不猜，fail-closed。
  return lines[0]?.trim() === "true" && lines.length >= 3 && lines[1] === "";
}

/**
 * 第 72 批：解析目录当前 HEAD 的确切 commit（pin 用）。
 * 只认仓库根目录本身：插件目录是某仓库的子目录时，父仓库的 commit
 * 代表不了这个子目录的内容（还有未提交改动），不冒充 pin。
 * 解析不出/形状不对回 null，调用方按来源种类决定是否 fail-closed。
 * @deprecated 第 75 批登记：同步兼容版，两次 execFileSync rev-parse
 * 阻塞事件循环（各自上限 10 秒）。生产 async 链路一律用
 * gitHeadCommitAsync；本版仅供同步契约调用方与测试，且只被同步版
 * resolveSource / marketplace 同步兼容版内部使用。
 */
export function gitHeadCommit(dir: string): string | null {
  try {
    const probe = execFileSync("git", ["-C", dir, "rev-parse", "--is-inside-work-tree", "--show-prefix"], {
      encoding: "utf-8", timeout: GIT_REV_PARSE_TIMEOUT_MS, stdio: "pipe",
      env: gitProcessEnv(),
    });
    if (!parseGitRepoRootProbe(probe)) return null;
    const head = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], {
      encoding: "utf-8", timeout: GIT_REV_PARSE_TIMEOUT_MS, stdio: "pipe",
      env: gitProcessEnv(),
    });
    return normalizeCommitSha(head);
  } catch {
    return null;
  }
}

/** gitHeadCommit 的 async 版（第 74 批）：语义/env/超时同同步版，git 走进程组升级杀 + 信号登记。 */
export async function gitHeadCommitAsync(dir: string, label = "plugin-git"): Promise<string | null> {
  try {
    const env = gitProcessEnv();
    const probeRun = await runGitAsync(["-C", dir, "rev-parse", "--is-inside-work-tree", "--show-prefix"], {
      timeoutMs: GIT_REV_PARSE_TIMEOUT_MS, env, label,
    });
    if (probeRun.status !== 0 || !parseGitRepoRootProbe(probeRun.stdout)) return null;
    const headRun = await runGitAsync(["-C", dir, "rev-parse", "HEAD"], {
      timeoutMs: GIT_REV_PARSE_TIMEOUT_MS, env, label,
    });
    if (headRun.status !== 0) return null;
    return normalizeCommitSha(headRun.stdout);
  } catch {
    return null;
  }
}

/**
 * 第 78 批：按 pin SHA 拉回旧版的请求校验。只认确切 commit SHA
 * （40/64 位 hex）；分支名/短 SHA/HEAD 是可变引用，拉到的不是 pin
 * 住的那一版，形状不对在拉取前就拒绝。未给 fetchCommit 回 null
 * （走既有 HEAD 口径）。
 */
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

/**
 * 第 78 批：把已 clone 的仓库 checkout 到确切 pin commit（同步版）。
 * HEAD 已是目标就直接过；远程来源先按 SHA fetch（--depth 1，多数
 * 托管支持按 SHA 拉），服务端不许按 SHA 拉时回落 fetch --unshallow
 * 拉全历史再 checkout；本地 clone 已含全部对象，只 checkout。
 * 任一步失败或 checkout 后 HEAD 与目标不符都抛错（fail-closed），
 * 绝不静默停在 HEAD 冒充旧版。SHA 已过 normalizeFetchCommit 的
 * hex 形状校验，进 git 参数无注入面。
 */
function checkoutPinnedCommitSync(repoDir: string, req: string, sourceLabel: string, remote: boolean): void {
  if (gitHeadCommit(repoDir) === req) return;
  const env = remote ? gitProcessEnv({ GIT_ALLOW_PROTOCOL: "https:ssh" }) : gitProcessEnv();
  const tryGit = (args: string[], timeoutMs: number): boolean => {
    try {
      execFileSync("git", args, { timeout: timeoutMs, stdio: "pipe", encoding: "utf-8", env });
      return true;
    } catch {
      return false;
    }
  };
  if (remote) {
    const fetched = tryGit(["-C", repoDir, "fetch", "--depth", "1", "origin", req], GIT_CLONE_TIMEOUT_MS)
      || tryGit(["-C", repoDir, "fetch", "--unshallow", "origin"], GIT_CLONE_TIMEOUT_MS);
    if (!fetched) throw pinnedFetchFailure(sourceLabel, req, "按 SHA fetch 与拉全历史都失败");
  }
  if (!tryGit(["-C", repoDir, "checkout", "-q", "--detach", req], GIT_CLONE_TIMEOUT_MS)) {
    throw pinnedFetchFailure(sourceLabel, req, "checkout 该 commit 失败");
  }
  const verdict = decidePinnedFetch(req, gitHeadCommit(repoDir));
  if (verdict.action === "reject") throw new PluginError(verdict.reason);
}

/** checkoutPinnedCommitSync 的 async 版（第 78 批）：git 走 runGitAsync，口径同同步版。 */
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

/** 来源分类（同步/async 共用，判定顺序与文案不变）：git 形态先认，其余协议形态拒绝，剩下按本地目录。 */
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

function resolveSource(source: string, fetchCommit?: string): ResolvedPluginSource {
  const req = normalizeFetchCommit(fetchCommit);
  const { trimmed, isGit } = classifyPluginSource(source);
  if (isGit) {
    let tmp = "";
    try {
      // 第 48 批不可预测；第 77 批回落 tmpdir() 而非写死 /tmp（Windows 无此目录）。
      tmp = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "nyra-plugin-"));
      execFileSync("git", ["clone", "--depth", "1", "--", trimmed, join(tmp, "repo")], {
        timeout: GIT_CLONE_TIMEOUT_MS, stdio: "pipe", encoding: "utf-8",
        // 第 47 批：git 子进程环境走白名单（HOME 在内，~/.ssh 密钥文件照常
        // 可用），只显式补非密钥的 git 开关与 Windows 家目录（第 77 批
        // gitProcessEnv）；密钥类 env 不进 clone。
        env: gitProcessEnv({ GIT_ALLOW_PROTOCOL: "https:ssh" }),
      });
    } catch (err: unknown) {
      try { if (tmp) rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
      throw new PluginError(`git 拉取失败：${trimmed}（${err instanceof Error ? err.message : String(err)}）`);
    }
    const repoDir = join(tmp, "repo");
    // 第 72 批：clone 完立刻解析确切 commit 做 pin；解析不出说明
    // 拉到的不是正常仓库，fail-closed 拒绝（旧口径记 commit=null
    // 静默放行，等于没 pin）。
    const headCommit = gitHeadCommit(repoDir);
    if (!headCommit) {
      try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
      throw new PluginError(`git 来源解析不出确切 commit，拒绝安装（无 pin 不装）：${trimmed}`);
    }
    // 第 78 批：给了 fetchCommit 就按确切 SHA 拉回 pin 住的旧版
    // （上游前进后 HEAD 已不是 pin）；拉不到/HEAD 不符拒绝，
    // 不静默改装 HEAD。
    if (req) {
      try {
        checkoutPinnedCommitSync(repoDir, req, trimmed, true);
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
    // 第 78 批：本地来源按 pin 拉旧版——绝不在用户自己的仓库里
    // checkout（会动他的工作树）；本地 clone 一份到临时目录再
    // checkout 确切 SHA。不是 git 仓库根就没有旧版可拉，拒绝，
    // 不拿当前目录内容冒充 pin 住的版本。
    if (!gitHeadCommit(dir)) {
      throw new PluginError(`按 pin 拉取只支持 git 来源：本地目录 ${dir} 不是 git 仓库根，拉不到确切 commit ${req}，拒绝改装当前目录内容`);
    }
    let tmp = "";
    try {
      tmp = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "nyra-plugin-"));
      // 本地路径 clone 走 file 传输，不带 GIT_ALLOW_PROTOCOL 白名单
      // （它会挡 file）；来源已校验为存在的本地目录，参数数组 + --
      // 分隔无注入面。--no-hardlinks 防与原仓库共享对象文件。
      execFileSync("git", ["clone", "-q", "--no-hardlinks", "--", dir, join(tmp, "repo")], {
        timeout: GIT_CLONE_TIMEOUT_MS, stdio: "pipe", encoding: "utf-8",
        env: gitProcessEnv(),
      });
      checkoutPinnedCommitSync(join(tmp, "repo"), req, dir, false);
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
  // 第 72 批：本地目录若本身是 git 仓库根，同样解析 commit 做 pin
  // （内容仍以文件哈希清单为准，commit 是来源钉子）；普通目录回 null。
  return { kind: "local", dir, commit: gitHeadCommit(dir) };
}

/**
 * resolveSource 的 async 版（第 74 批）：clone 与 rev-parse 走
 * runGitAsync（进程组升级杀 + 信号登记），超时/env/错误文案与
 * 同步版同口径。clone 落唯一 mkdtemp 目录，并发 async 解析互不
 * 踩；安装写盘段仍是同步段（见 installFromResolved），事件循环
 * 内天然串行，不另加锁。
 */
async function resolveSourceAsync(source: string, fetchCommit?: string): Promise<ResolvedPluginSource> {
  const req = normalizeFetchCommit(fetchCommit);
  const { trimmed, isGit } = classifyPluginSource(source);
  if (isGit) {
    let tmp = "";
    try {
      // 第 48 批不可预测；第 77 批回落 tmpdir() 而非写死 /tmp（Windows 无此目录）。
      tmp = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "nyra-plugin-"));
      const args = ["clone", "--depth", "1", "--", trimmed, join(tmp, "repo")];
      const run = await runGitAsync(args, {
        timeoutMs: GIT_CLONE_TIMEOUT_MS,
        // 第 47 批：git 子进程环境走白名单（HOME 在内，~/.ssh 密钥文件照常
        // 可用），只显式补非密钥的 git 开关与 Windows 家目录（第 77 批
        // gitProcessEnv）；密钥类 env 不进 clone。
        env: gitProcessEnv({ GIT_ALLOW_PROTOCOL: "https:ssh" }),
        label: "plugin-git-clone",
      });
      if (run.status !== 0) throw new Error(gitCloneFailureDetail(args, run));
    } catch (err: unknown) {
      try { if (tmp) rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
      throw new PluginError(`git 拉取失败：${trimmed}（${err instanceof Error ? err.message : String(err)}）`);
    }
    const repoDir = join(tmp, "repo");
    // 第 72 批：clone 完立刻解析确切 commit 做 pin，解析不出 fail-closed（同同步版）。
    const headCommit = await gitHeadCommitAsync(repoDir);
    if (!headCommit) {
      try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
      throw new PluginError(`git 来源解析不出确切 commit，拒绝安装（无 pin 不装）：${trimmed}`);
    }
    // 第 78 批：按确切 SHA 拉回 pin 住的旧版，拉不到拒绝（同同步版）。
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
    // 第 78 批：本地来源按 pin 拉旧版走临时 clone，不动用户工作树（同同步版）。
    if (!await gitHeadCommitAsync(dir)) {
      throw new PluginError(`按 pin 拉取只支持 git 来源：本地目录 ${dir} 不是 git 仓库根，拉不到确切 commit ${req}，拒绝改装当前目录内容`);
    }
    let tmp = "";
    try {
      tmp = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "nyra-plugin-"));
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

/** 第 53 批：文件树哈希（相对路径+内容哈希排序后摘要），预览与安装绑定同一内容。 */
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
  /** 第 72 批：确认安装会不会更新/清除现有 pin（摘要里须明示；没给 home 时为 null=未知）。 */
  pinWillUpdate: boolean | null;
  /** 第 78 批：本次按 pin 拉取的确切 commit（没要求按 pin 拉为 null/缺省）。 */
  fetchCommit?: string | null;
}

/** 第 78 批：预览选项。fetchCommit 给确切 SHA 时预览拉的是 pin 住的旧版，不是来源 HEAD。 */
export interface PreviewPluginInstallOptions {
  fetchCommit?: string;
}

/** 第 53 批：直装预览——只读解析来源与清单，不写盘。CLI 先展示摘要、
 * 用户确认后把 treeHash 传回 installPlugin 复核，确认后内容被换即拒绝。
 * @deprecated 第 75 批登记：同步兼容版，git 来源同步 clone（上限
 * 60 秒）+ rev-parse 阻塞事件循环。生产 async 链路（CLI）已用
 * previewPluginInstallAsync；本版仅供同步契约调用方与测试。
 */
export function previewPluginInstall(source: string, home?: string, opts?: PreviewPluginInstallOptions): PluginInstallPreview {
  return previewFromResolved(source, home, resolveSource(source, opts?.fetchCommit), opts?.fetchCommit);
}

/** previewPluginInstall 的 async 版（第 74 批）：git 来源 clone/rev-parse 不阻塞事件循环，语义同同步版。 */
export async function previewPluginInstallAsync(source: string, home?: string, opts?: PreviewPluginInstallOptions): Promise<PluginInstallPreview> {
  return previewFromResolved(source, home, await resolveSourceAsync(source, opts?.fetchCommit), opts?.fetchCommit);
}

function previewFromResolved(source: string, home: string | undefined, resolved: ResolvedPluginSource, fetchCommit?: string): PluginInstallPreview {
  try {
    const manifest = readManifest(resolved.dir);
    validateSkillFiles(resolved.dir, manifest);
    const files = hashTree(resolved.dir);
    // 第 72 批：给了 home 就把现有 pin 一并预览——pin 会变必须在
    // 确认前明示，确认后 installPlugin 才允许更新 pin。
    let pinnedCommit: string | null = null;
    let pinWillUpdate: boolean | null = null;
    if (home) {
      pinnedCommit = normalizeCommitSha(loadLock(home).plugins[manifest.name]?.commit ?? null);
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

/**
 * 第 73 批：插件直装预览摘要文案（CLI 确认前展示，唯一出处）。
 * 第 72 批 pin 已落账本、预览数据也带 commit/pinnedCommit/
 * pinWillUpdate，但 CLI 摘要没展示、也没把 home 传进来查现有 pin，
 * 用户确认时看不到装的是哪个 commit、pin 会不会被更新/清除。
 * 这里补齐：来源 commit 与内容树哈希 tree_hash 都按第 72 批事件
 * 同口径短显（shortPin 前 12 位，全长在账本）；pin 变化（更新或
 * 清除）在确认前明示。确认后 installPlugin 以 expectedCommit +
 * expectedTreeHash 双绑定复核，来源被换即拒绝。
 */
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
  // 第 78 批：按 pin 拉旧版必须在确认前明示——装的不是来源最新版，
  // 拉不到或内容哈希与 pin 记录不符会拒绝，不静默换版。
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
  /**
   * 第 78 批：按确切 commit SHA 拉回 pin 住的旧版（不拉来源 HEAD）。
   * 拉不到、checkout 后 HEAD 不符、或内容树哈希与该 pin 的账本记录
   * 不符都拒绝，不静默换版。它不豁免墓碑/换源/降级守卫——回滚到
   * 更旧版本仍须 --force 显式决定。
   */
  fetchCommit?: string;
}

/**
 * @deprecated 第 75 批登记：同步兼容版，git 来源同步 clone（上限
 * 60 秒）、本地来源同步 rev-parse，阻塞事件循环。生产 async 链路
 * （CLI、marketplace/creator 的 async 版）一律用
 * installPluginAsync；本版仅供同步契约调用方与测试，且只被各
 * 同步兼容版内部使用。写盘段与 async 版共用 installFromResolved。
 */
export function installPlugin(
  home: string,
  source: string,
  opts?: InstallPluginOptions,
): InstallResult {
  return installFromResolved(home, source, opts, resolveSource(source, opts?.fetchCommit));
}

/**
 * installPlugin 的 async 版（第 74 批）：git 来源 clone 与本地
 * rev-parse 走 async（进程组升级杀 + 信号登记），语义/文案同
 * 同步版。写盘段 installFromResolved 是同步段、读锁也在段内，
 * 并发 async 安装在写盘处天然串行（后到者读到先到者的锁）。
 */
export async function installPluginAsync(
  home: string,
  source: string,
  opts?: InstallPluginOptions,
): Promise<InstallResult> {
  return installFromResolved(home, source, opts, await resolveSourceAsync(source, opts?.fetchCommit));
}

function installFromResolved(
  home: string,
  source: string,
  opts: InstallPluginOptions | undefined,
  resolved: ResolvedPluginSource,
): InstallResult {
  try {
    const manifest = readManifest(resolved.dir);
    validateSkillFiles(resolved.dir, manifest);
    const lock = loadLock(home);
    const existing = lock.plugins[manifest.name];
    // H6：撞见卸载墓碑时拒绝重装——删了的东西不许被重装/升级悄悄复活。
    // 显式重装（--force / nyra market install）是用户自己的决定：清掉
    // 墓碑继续装。市场安装走同一入口，见 marketplace.ts 的调用处。
    const tomb = lock.tombstones?.[manifest.name];
    if (tomb && !opts?.force) {
      throw new PluginError(`插件 ${manifest.name} 已于 ${tomb.uninstalled_at} 卸载（墓碑）：重装请加 --force（显式重装会清掉墓碑）`);
    }
    // 第 53 批：同名换 git 来源 / 降级不静默覆盖（供应链回滚与换源
    // 冒充）；本地目录升级路径不同是常态，只拦 git 来源变化。显式
    // --force 是用户自己的决定，放行。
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
    // 第 72 批：commit pin 判定（fail-closed）。已有 pin 且实际
    // commit 不一致（含新来源解析不出 commit、pin 会被清掉）时，
    // 只有显式路径放行：--force、updatePin，或预览/确认绑定
    // （expectedTreeHash 在下面写盘前复核，确认的是确切内容）。
    // expectedCommit 与实际不一致无论如何拒绝（确认后来源被换）。
    const pinVerdict = decideCommitPin(existing?.commit ?? null, resolved.commit, {
      force: opts?.force,
      updatePin: opts?.updatePin,
      previewConfirmed: Boolean(opts?.expectedTreeHash),
      ...(opts?.expectedCommit !== undefined ? { expectedCommit: opts.expectedCommit } : {}),
    });
    if (pinVerdict.action === "reject") {
      throw new PluginError(`插件 ${manifest.name} ${pinVerdict.reason}`);
    }
    // 第 78 批：按 pin 拉取的兜底复核——resolve 段已 checkout 并验
    // HEAD，这里再判一次，任何解析路径漏验都不许把别的版本装进来。
    if (opts?.fetchCommit !== undefined) {
      const fetchVerdict = decidePinnedFetch(opts.fetchCommit, resolved.commit);
      if (fetchVerdict.action === "reject") {
        throw new PluginError(`插件 ${manifest.name} ${fetchVerdict.reason}`);
      }
    }
    // 跨插件技能名冲突：不顶替、不合并。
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
    // 第 48 批：目标侧预埋软链（dest/skills -> 区外）此前 copy 跟随写出。
    assertNotSymlink(dest, manifest.name);
    assertNotSymlink(join(dest, "skills"), manifest.name);
    assertNotSymlink(join(dest, "panel"), manifest.name);
    const keptModified: string[] = [];
    const newFiles = hashTree(resolved.dir);
    if (opts?.expectedTreeHash && pluginTreeHash(newFiles) !== opts.expectedTreeHash) {
      throw new PluginError("插件内容与确认预览时不一致（来源在确认后被改动），拒绝安装；请重新预览确认");
    }
    // 第 78 批：按 pin 拉回的旧版，内容树哈希必须与 pin 时落账本的
    // tree_hash 一致——同 SHA 拉回不同内容（来源仓库被重写/哈希
    // 碰撞/账本被改）即拒绝，不静默接受。账本没记 tree_hash 的旧
    // 记录无从比对，靠预览确认绑定（expectedTreeHash）兜底。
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
    if (existing) {
      // 升级：只覆盖与锁定文件哈希一致的文件（curator lock）。
      for (const [rel] of Object.entries(newFiles)) {
        const target = join(dest, rel);
        const oldHash = existing.files[rel];
        if (oldHash && existsSync(target) && sha256File(target) !== oldHash) {
          keptModified.push(rel);
          continue;
        }
        mkdirSync(dirname(target), { recursive: true });
        assertNotSymlink(target, rel);
        if (!isWithinCanonical(dest, target)) throw new PluginError(`插件目标越出安装目录：${rel}`);
        copyFileSync(join(resolved.dir, rel), target);
      }
      // 旧版有、新版没有的文件：未改过才删，改过则保留。
      for (const rel of Object.keys(existing.files)) {
        if (rel in newFiles) continue;
        const target = join(dest, rel);
        if (!existsSync(target)) continue;
        if (sha256File(target) === existing.files[rel]) {
          try { rmSync(target, { force: true }); } catch { /* ignore */ }
        } else {
          keptModified.push(rel);
        }
      }
    } else {
      mkdirSync(join(dest, "skills"), { recursive: true });
      for (const rel of Object.keys(newFiles)) {
        const target = join(dest, rel);
        mkdirSync(dirname(target), { recursive: true });
        assertNotSymlink(target, rel);
        if (!isWithinCanonical(dest, target)) throw new PluginError(`插件目标越出安装目录：${rel}`);
        copyFileSync(join(resolved.dir, rel), target);
      }
    }
    const held = new Set([...(existing?.held_modified ?? []), ...keptModified]);
    // 被保留的文件在锁定文件里仍记旧哈希（verify 时按 held 处理，不算篡改）。
    const files: Record<string, string> = {};
    for (const [rel, hash] of Object.entries(newFiles)) {
      if (keptModified.includes(rel) && existing) files[rel] = existing.files[rel] ?? hash;
      else files[rel] = hash;
    }
    for (const rel of Object.keys(existing?.files ?? {})) {
      if (!(rel in files) && keptModified.includes(rel)) files[rel] = (existing as PluginRecord).files[rel]!;
    }
    // 第 72 批：pin 与内容树哈希落账本。tree_hash 记的是新来源内容
    // 的清单哈希（keptModified 保留文件在 files 里仍记旧哈希，verify
    // 按 held 处理；tree_hash 是「这次确认安装的内容」指纹）。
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
      // 签名只预留：沿用旧记录的预留字段（若有），不验不信。
      ...(existing?.signature ? { signature: existing.signature } : {}),
      installed_at: new Date().toISOString(),
      // H6：停用的插件重装/升级也不许悄悄打开（Hermes：已关闭的插件在
      // 安装程序中保持关闭）。stale/archived 不是用户意图，显式重装回 active。
      status: existing?.status === "disabled" ? "disabled" : "active",
      pinned: existing?.pinned ?? false,
      files,
      ...(held.size ? { held_modified: [...held] } : {}),
    };
    // H6：显式重装清掉墓碑（墓碑只拦悄悄复活，不拦用户自己的决定）。
    if (tomb) {
      delete lock.tombstones![manifest.name];
      if (!Object.keys(lock.tombstones!).length) delete lock.tombstones;
    }
    saveLock(home, lock);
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
    // 旧锁定文件里的键名可能是 Windows 反斜杠：统一成正斜杠再用，
    // 否则 removed/keptModified/missing 里会出现 "skills\\x.md"。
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
  // 目录空了才删；留有用户改过的文件时保留目录并报告。
  try {
    if (existsSync(dest) && readdirSync(dest).length === 0) rmSync(dest, { recursive: true, force: true });
    else if (existsSync(join(dest, "skills")) && readdirSync(join(dest, "skills")).length === 0) {
      try { rmSync(join(dest, "skills"), { recursive: true, force: true }); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  delete lock.plugins[name];
  // H6：卸载写墓碑——锁定文件里不再有这条记录，但“删过”这个事实留下来。
  // 重装/升级/缓存回写撞见墓碑时拒绝（除非显式 --force）；setPluginStatus
  // 撞见墓碑时也拒绝。用户改过而保留的文件不进墓碑（还在磁盘上，不算删了）。
  if (!lock.tombstones) lock.tombstones = {};
  lock.tombstones[name] = { uninstalled_at: new Date().toISOString(), files_removed: removed };
  saveLock(home, lock);
  return { name, removed, keptModified, missing };
}

/** 已卸载的插件墓碑（名字 → 卸载时间 + 删了哪些文件），供 list 与测试查。 */
export function listPluginTombstones(home: string): { name: string; uninstalled_at: string; files_removed: string[] }[] {
  const lock = loadLock(home);
  return Object.entries(lock.tombstones ?? {}).map(([name, t]) => ({ name, uninstalled_at: t.uninstalled_at, files_removed: t.files_removed }));
}

export function setPluginStatus(home: string, name: string, status: PluginStatus): PluginRecord {
  checkPluginName(name);
  const lock = loadLock(home);
  const rec = lock.plugins[name];
  // H6：已卸载的插件改状态也没有意义——墓碑在，先重装再说。
  if (!rec && lock.tombstones?.[name]) throw new PluginError(`插件 ${name} 已卸载（墓碑 ${lock.tombstones[name].uninstalled_at}）：先重装再改状态`);
  if (!rec) throw new PluginError(`未安装插件：${name}`);
  // 第 72 批：启用前复检内容哈希清单——被篡改的插件不许启用
  // （fail-closed）；停用/归档永远放行，关掉坏东西不该被拦。
  if (status === "active") {
    const v = verifyRecord(home, rec);
    if (!v.ok) {
      recordIntegrityReject(home, rec.name, v);
      const bad = v.files.filter((f) => f.state !== "ok" && f.state !== "held")
        .map((f) => `${f.rel}:${f.state}`).join("、");
      throw new PluginError(`插件 ${name} 内容完整性复检不过，拒绝启用（${bad}）；请重新安装或先卸载`);
    }
  }
  rec.status = status;
  saveLock(home, lock);
  return rec;
}

export function setPluginPinned(home: string, name: string, pinned: boolean): PluginRecord {
  checkPluginName(name);
  const lock = loadLock(home);
  const rec = lock.plugins[name];
  if (!rec) throw new PluginError(`未安装插件：${name}`);
  rec.pinned = pinned;
  saveLock(home, lock);
  return rec;
}

export function listPlugins(home: string): PluginRecord[] {
  return Object.values(loadLock(home).plugins).sort((a, b) => a.name.localeCompare(b.name));
}

/** 启用中插件的 skills 目录（供 loadSkills 追加；只含 active）。
 * 第 72 批：加载前逐个复检内容哈希清单——被篡改/缺失/多出未登记
 * 文件的插件本次不加载（fail-closed），stderr 明示并写遥测审计；
 * 其余插件不受影响。held（用户改过而保留）不算篡改，照常加载。 */
export function pluginSkillDirs(home: string): string[] {
  try {
    const dirs: string[] = [];
    for (const p of listPlugins(home)) {
      if (p.status !== "active") continue;
      const v = verifyRecord(home, p);
      if (!v.ok) {
        recordIntegrityReject(home, p.name, v);
        const bad = v.files.filter((f) => f.state !== "ok" && f.state !== "held")
          .map((f) => `${f.rel}:${f.state}`).join("、");
        process.stderr.write(`警告：插件 ${p.name} 内容完整性复检不过（${bad}），本次不加载其技能；请重新安装或卸载\n`);
        continue;
      }
      dirs.push(join(pluginDir(home, p.name), "skills"));
    }
    return dirs;
  } catch (err) {
    // 第 43 批：锁定文件损坏时只降级插件技能（不回写、不拖垮 agent
    // 启动），stderr 明示；安装/卸载/改状态等写路径仍由 loadLock 抛错拦下。
    process.stderr.write(`警告：${err instanceof Error ? err.message : String(err)}；本次不加载插件技能\n`);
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

/**
 * 内容完整性复检（第 72 批强化）：清单内文件逐个比 sha256
 * （软链一律算 modified——内容对了也不许借道读区外文件）；
 * skills/*.md 与 panel/*.html 里多出未登记文件算 extra（从未
 * 预览确认过的内容不许混进加载面；根目录 bot.json 等市场文件
 * 不在插件清单内，不查）。held 文件内容不比，但软链仍拦。
 */
function verifyRecord(home: string, rec: PluginRecord): VerifyResult {
  const held = new Set(rec.held_modified ?? []);
  const files: VerifyFileResult[] = [];
  const dest = pluginDir(home, rec.name);
  for (const [rel, hash] of Object.entries(rec.files)) {
    const target = join(dest, rel);
    let st;
    try { st = lstatSync(target); } catch { files.push({ rel, state: "missing" }); continue; }
    if (st.isSymbolicLink() || !st.isFile()) files.push({ rel, state: "modified" });
    else if (held.has(rel)) files.push({ rel, state: "held" });
    else if (sha256File(target) === hash) files.push({ rel, state: "ok" });
    else files.push({ rel, state: "modified" });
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
    for (const f of entries) {
      if (!f.endsWith(ext)) continue;
      const rel = `${sub}/${f}`;
      if (!(rel in rec.files)) files.push({ rel, state: "extra" });
    }
  }
  return { name: rec.name, files, ok: files.every((f) => f.state === "ok" || f.state === "held") };
}

export function verifyPlugin(home: string, name: string): VerifyResult {
  checkPluginName(name);
  const rec = loadLock(home).plugins[name];
  if (!rec) throw new PluginError(`未安装插件：${name}`);
  return verifyRecord(home, rec);
}

/**
 * 第 72 批：完整性拒绝写遥测审计（plugins/telemetry.jsonl，
 * action=integrity_reject）。pluginSkillDirs 每次建 agent 都可能
 * 命中，进程内按「插件+坏文件清单」去重，同一篡改只记一条；
 * 内容再变（清单不同）会再记。写失败不影响拒绝本身。
 */
const integrityRejectSeen = new Set<string>();
function recordIntegrityReject(home: string, pluginName: string, v: VerifyResult): void {
  const bad = v.files.filter((f) => f.state !== "ok" && f.state !== "held")
    .map((f) => `${f.rel}:${f.state}`);
  const key = `${home}\0${pluginName}\0${bad.join(",")}`;
  if (integrityRejectSeen.has(key)) return;
  integrityRejectSeen.add(key);
  try {
    mkdirSync(pluginsDir(home), { recursive: true });
    appendLedgerLine(
      telemetryPath(home),
      JSON.stringify({ ts: new Date().toISOString(), plugin: pluginName, action: "integrity_reject", files: bad }),
    );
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

function lastUsedAt(home: string, pluginName: string): number | null {
  try {
    let last: number | null = null;
    // 第 56 批：分段后读全部段（当前段不存在时归档段仍要读）。
    for (const line of readLedgerAllLines(telemetryPath(home)).lines) {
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
  } catch {
    return null;
  }
}

/** 生命周期刷新：active 且超过 STALE_AFTER_DAYS 没用过 → stale（pinned 不豁免，
 * 但 archived/disabled 不动）。返回被降级的名字。 */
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

export interface AuditResult {
  staleNow: string[];
  verified: VerifyResult[];
}

export function auditPlugins(home: string): AuditResult {
  const staleNow = refreshLifecycle(home);
  const verified = listPlugins(home).map((p) => verifyPlugin(home, p.name));
  return { staleNow, verified };
}

export function loadRegistry(home: string): RegistryEntry[] {
  const seen = new Set<string>();
  const out: RegistryEntry[] = [];
  const candidates = [
    join(process.cwd(), "plugins", "registry.json"),
    join(pluginsDir(home), "registry.json"),
  ];
  for (const path of candidates) {
    try {
      const data = JSON.parse(readFileSync(path, "utf-8")) as { plugins?: RegistryEntry[] };
      const list = Array.isArray(data?.plugins) ? data.plugins : [];
      for (const e of list) {
        if (!e || typeof e.name !== "string" || seen.has(e.name)) continue;
        seen.add(e.name);
        // 第 72 批：声明的 sha256/commit 形状不对就丢字段（不让畸形
        // 声明冒充 pin；条目本身照常可搜，安装时以实际内容为准）。
        const sha = normalizeSha256Hex(e.sha256 ?? null);
        if (sha) e.sha256 = sha;
        else delete e.sha256;
        const commit = normalizeCommitSha(e.commit ?? null);
        if (commit) e.commit = commit;
        else delete e.commit;
        out.push(e);
      }
    } catch { /* 没有登记文件是正常情况 */ }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function searchRegistry(home: string, query?: string): RegistryEntry[] {
  const q = (query ?? "").trim().toLowerCase();
  return loadRegistry(home).filter((e) => {
    if (!q) return true;
    return e.name.toLowerCase().includes(q)
      || (e.description ?? "").toLowerCase().includes(q);
  });
}
