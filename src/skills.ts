// src/skills.ts — Markdown 技能加载/匹配/保存，与 Python 版 nyra/skills.py 同语义。
import { execSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { assertNotSymlink, hasReservedSegment } from "./pathGuard.ts";
import { join, posix } from "node:path";
import { readCached } from "./readCache.ts";
import { buildChildEnv } from "./childEnv.ts";

export interface Skill {
  name: string;
  description: string;
  when: string;
  keywords: string[];
  // 十年清单第 8 项：技能分层（SkillPyramid 三层）——原子能力 atomic（读文件、
  // 调 API）→ 组合流程 composite（发版、评测）→ 任务模式 pattern（Bot 上线）。
  // frontmatter 的 layer: 行声明；没写的旧技能默认按 atomic 计（最小单位，
  // 可被组合复用），人工可在文件里改。
  layer?: SkillLayer;
  // 调研报告第 2 项：技能渐进披露（学 Claude Code + OpenHands）——paths 触发。
  // 可选：逗号分隔的 glob（如 `src/**/*.ts, docs/*.md`，写在 frontmatter 的 paths: 行）。
  // agent 触碰到匹配的文件时，该技能全文才被确定性注入；平时只占索引里约 100 字。
  paths?: string[];
  // 学 Claude Code 的 allowed-tools：技能激活期间的工具白名单（逗号分隔）。
  // 语义是"声明"而非"强制"：声明的工具视为技能自带能力，未声明的高风险工具
  // 仍走常规审批。真正按技能放行工具留到权限规则层（S5）再做。
  allowedTools?: string[];
  // 学 Claude Code 的 model：该技能建议使用的模型（如便宜模型跑搜索类技能）。
  // 声明式字段：提示词里告知 agent，实际切换由调用方决定，不在这里偷偷改模型。
  model?: string;
  instructions: string;
  path: string;
}

export type SkillLayer = "atomic" | "composite" | "pattern";

export const SKILL_LAYERS: readonly SkillLayer[] = ["atomic", "composite", "pattern"];

const LAYER_RANK: Record<SkillLayer, number> = { atomic: 1, composite: 2, pattern: 3 };

/** 技能所在层：声明了 layer 的按声明，没声明的旧技能默认按 atomic 计。 */
export function layerOf(skill: Skill): SkillLayer {
  return skill.layer ?? "atomic";
}

// 调研报告第 2 项：技能渐进披露（学 Claude Code + OpenHands）——30 行内的小 glob 匹配器，无新依赖。
// 支持 `**`（跨任意多层目录，含 0 层）、`*`（单层内任意字符）、`?`（单层内单个字符）。
// 路径分隔符统一转 `/` 再匹配，Windows 的 `\` 路径同样能命中。
export function matchGlob(pattern: string, filePath: string): boolean {
  const norm = (s: string) => s.replace(/\\/g, "/");
  const pSegs = norm(pattern).split("/").filter((s) => s.length > 0);
  const fSegs = norm(filePath).split("/").filter((s) => s.length > 0);
  const segMatch = (pat: string, str: string): boolean => {
    let pi = 0, si = 0, star = -1, mark = 0;
    while (si < str.length) {
      if (pi < pat.length && (pat[pi] === "?" || pat[pi] === str[si])) { pi++; si++; }
      else if (pi < pat.length && pat[pi] === "*") { star = pi++; mark = si; }
      else if (star !== -1) { pi = star + 1; si = ++mark; }
      else return false;
    }
    while (pi < pat.length && pat[pi] === "*") pi++;
    return pi === pat.length;
  };
  const rec = (pi: number, si: number): boolean => {
    if (pi === pSegs.length) return si === fSegs.length;
    if (pSegs[pi] === "**") {
      for (let k = si; k <= fSegs.length; k++) if (rec(pi + 1, k)) return true;
      return false;
    }
    if (si >= fSegs.length) return false;
    const pSeg = pSegs[pi];
    const fSeg = fSegs[si];
    if (pSeg === undefined || fSeg === undefined) return false;
    return segMatch(pSeg, fSeg) && rec(pi + 1, si + 1);
  };
  return rec(0, 0);
}

export function parseSkillFile(path: string): Skill {
  return parseSkillText(readFileSync(path, "utf-8"), path);
}

/** 从文本解析技能（与 parseSkillFile 同格式；创造模式的内置技能由此加载）。 */
export function parseSkillText(text: string, path: string): Skill {
  // 先归一化换行：Windows 用户用记事本等工具写的技能文件常是 CRLF，
  // 不归一化时首行会变成 "---\r"，frontmatter 判定直接抛错。
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const formatError = `Skill 文件格式错误（缺少 frontmatter）: ${path}`;
  if (!lines.length || lines[0] !== "---") throw new Error(formatError);
  const closingIndex = lines.indexOf("---", 1);
  if (closingIndex === -1) throw new Error(formatError);
  const metadata: Record<string, string> = {};
  for (const line of lines.slice(1, closingIndex)) {
    const idx = line.indexOf(":");
    if (idx !== -1) {
      const key = line.slice(0, idx).trim();
      // 调研报告第 2 项：技能渐进披露——frontmatter 新增可选 paths 字段（逗号分隔的 glob）。
      // S3：新增 allowed-tools / allowed_tools（工具白名单）与 model（建议模型）。
      if (["name", "description", "when", "keywords", "paths", "allowed-tools", "allowed_tools", "model", "layer"].includes(key)) {
        metadata[key] = line.slice(idx + 1).trim();
      }
    }
  }
  const name = metadata.name ?? "";
  if (!name) throw new Error(`Skill 缺少 name: ${path}`);
  const keywords = (metadata.keywords ?? "")
    .replace(/、/g, ",")
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);
  // 调研报告第 2 项：技能渐进披露——paths 与 keywords 同样是逗号分隔；
  // 也接受 `[a, b]` 的括号写法与每项两侧的引号，写错格式只丢掉该项、不抛错。
  const paths = (metadata.paths ?? "")
    .split(",")
    .map((p) => p.trim().replace(/^\[/, "").replace(/\]$/, "").replace(/^["']|["']$/g, "").trim())
    .filter(Boolean);
  // 学 Claude Code：allowed-tools 与 paths 同样是逗号分隔，也接受 `[a, b]` 与引号。
  const allowedRaw = metadata["allowed-tools"] ?? metadata["allowed_tools"] ?? "";
  const allowedTools = allowedRaw
    .split(",")
    .map((t) => t.trim().replace(/^\[/, "").replace(/\]$/, "").replace(/^["']|["']$/g, "").trim())
    .filter(Boolean);
  const model = (metadata.model ?? "").trim() || undefined;
  // 十年清单第 8 项：layer 只认 atomic / composite / pattern 三个值，写错了
  // 当没写（默认 atomic），不抛错——技能文件坏了才抛错，层写错了只降级。
  const layerRaw = (metadata.layer ?? "").trim().toLowerCase();
  const layer: SkillLayer | undefined = (SKILL_LAYERS as readonly string[]).includes(layerRaw)
    ? (layerRaw as SkillLayer)
    : undefined;
  const bodyLines = lines.slice(closingIndex + 1);
  let start = 0;
  let end = bodyLines.length;
  while (start < end && !bodyLines[start]?.trim()) start++;
  while (end > start && !bodyLines[end - 1]?.trim()) end--;
  return {
    name,
    description: metadata.description ?? "",
    when: metadata.when ?? "",
    keywords,
    // 调研报告第 2 项：技能渐进披露——没写 paths 的旧技能保持 undefined，行为与以前一致。
    ...(paths.length ? { paths } : {}),
    ...(allowedTools.length ? { allowedTools } : {}),
    ...(model ? { model } : {}),
    ...(layer ? { layer } : {}),
    instructions: bodyLines.slice(start, end).join("\n"),
    path,
  };
}

// 技能顺序的唯一规范来源：分层加载顺序即规范顺序，与 Agent 提示词一致。
// 目录优先级（先出现者胜，同名只保留第一次出现）：项目 skills → 项目
// .nyra/skills → 全局 skills → 插件 skills（调用方把 pluginSkillDirs(home)
// 传进 pluginDirs）；同目录内按文件名排序（loadSkills 的 readdir 排序）。
// 不按技能名排序：字母序会打乱项目层覆盖全局层的优先级表达，提示词索引、
// --list-skills 与网关状态三处都以这个顺序为准。
export function canonicalSkillDirs(workdir: string, home: string, pluginDirs: string[] = []): string[] {
  // 目录一律归一化为 POSIX 形式（`/`）：join() 在 Windows 上产出 `\`，而
  // 技能路径在提示词、--list-skills、网关状态与 matchSkillsByPaths 里都按
  // `/` 做字符串比较与展示——不归一化，Windows 上同一条目录在三处会写成
  // 两种样子（Node CI #49 的 test-skill-order 失败就是这么来的）。
  // fs 操作本身两种分隔符都能接受，所以归一化不影响加载。
  const toPosix = (p: string): string => p.replace(/\\/g, "/");
  return [toPosix(join(workdir, "skills")), toPosix(join(workdir, ".nyra", "skills")), toPosix(join(home, "skills")), ...pluginDirs.map(toPosix)];
}

/** 把任意技能列表规范化为规范顺序：同名去重（先出现者胜），其余保持原顺序。 */
export function canonicalSkillOrder(skills: Skill[]): Skill[] {
  const seen = new Set<string>();
  const out: Skill[] = [];
  for (const skill of skills) {
    if (seen.has(skill.name)) continue;
    seen.add(skill.name);
    out.push(skill);
  }
  return out;
}

/**
 * config.skills.disabled：按名字关掉某些 skill（对齐 Codex 的 `[[skills.config]] enabled=false`）。
 * 名字大小写不敏感；被关掉的 skill 仍会被解析（文件坏了照样报错），只是不进结果集——
 * 「关掉」不等于「假装文件不存在」，否则配置写错了永远不会被发现。
 */
export function loadSkills(dirs: string[], opts: { disabled?: readonly string[] } = {}): Skill[] {
  const disabled = new Set((opts.disabled ?? []).map((n) => n.trim().toLowerCase()).filter(Boolean));
  const skills: Skill[] = [];
  const seen = new Set<string>();
  for (const directory of dirs) {
    if (!existsSync(directory)) continue;
    let files: string[] = [];
    try {
      files = readdirSync(directory).filter((f) => f.endsWith(".md")).sort().map((f) => join(directory, f));
    } catch {
      continue;
    }
    for (const path of files) {
      // 第 48 批：技能目录里的软链不跟随（内容会进模型上下文，
      // 与 knowledge addDir 同口径跳过）。
      try { if (lstatSync(path).isSymbolicLink()) continue; } catch { continue; }
      let skill: Skill;
      try {
        // 第 38 批：每个 Agent 构造都 loadSkills，解析结果按文件签名缓存；
        // 技能文件被改后下一次构造即见新内容。坏文件的报错不缓存、每次照报。
        skill = readCached(path, () => parseSkillFile(path));
      } catch (err: unknown) {
        console.error(`跳过无效 skill 文件 ${path}: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      if (disabled.has(skill.name.toLowerCase())) continue;
      if (!seen.has(skill.name)) {
        seen.add(skill.name);
        skills.push(skill);
      }
    }
  }
  return skills;
}

export function matchSkills(task: string, skills: Skill[], topN = 2): Skill[] {
  if (!task || !skills.length || topN <= 0) return [];
  const taskText = task.toLowerCase();
  const scored: [number, Skill][] = [];
  for (const skill of skills) {
    let score = 0;
    for (const keyword of skill.keywords) {
      if (keyword.toLowerCase() && taskText.includes(keyword.toLowerCase())) score += 1;
    }
    if (skill.name.toLowerCase() && taskText.includes(skill.name.toLowerCase())) score += 3;
    if (skill.description.split(/\s+/).some((w) => w.length > 1 && taskText.includes(w.toLowerCase()))) score += 1;
    if (score > 0) scored.push([score, skill]);
  }
  scored.sort((a, b) => (b[0] - a[0]) || a[1].name.localeCompare(b[1].name));
  return scored.slice(0, topN).map(([, s]) => s);
}

// ---- 十年清单第 8 项：检索复用（Voyager 式技能库）----
// 新任务开始前先检索技能库，有匹配的先用它。分数与 matchSkills 同款关键词分
// （名字 +3、关键词 +1、描述词 +1），再加用量加成（用过 +1、用过 ≥10 次再 +1，
// 上限 +2：越用越强，但不让老技能永远霸榜）；分数相同时按层 tiebreak，
// 任务模式 pattern > 组合流程 composite > 原子能力 atomic（整任务匹配的优先），
// 再按技能名排序。返回前 topN 个（默认 2，与提示词注入的上限一致）。
export function scoreSkillForTask(task: string, skill: Skill, uses = 0): number {
  if (!task) return 0;
  const taskText = task.toLowerCase();
  let score = 0;
  for (const keyword of skill.keywords) {
    if (keyword.toLowerCase() && taskText.includes(keyword.toLowerCase())) score += 1;
  }
  if (skill.name.toLowerCase() && taskText.includes(skill.name.toLowerCase())) score += 3;
  if (skill.description.split(/\s+/).some((w) => w.length > 1 && taskText.includes(w.toLowerCase()))) score += 1;
  // 用量加成只排已命中的技能：没命中关键词/名字/描述的技能不得分，不会因为
  // 用过就匹配所有任务（否则一个常用技能会污染每一次检索）。
  if (score === 0) return 0;
  if (uses > 0) score += 1;
  if (uses >= 10) score += 1;
  return score;
}

export function retrieveSkillsForTask(
  task: string,
  skills: Skill[],
  usage: Record<string, { uses: number }>,
  topN = 2,
): Skill[] {
  if (!task || !skills.length || topN <= 0) return [];
  const scored = skills
    .map((s) => ({ skill: s, score: scoreSkillForTask(task, s, usage[s.name]?.uses ?? 0) }))
    .filter((x) => x.score > 0);
  scored.sort((a, b) =>
    (b.score - a.score)
    || (LAYER_RANK[layerOf(b.skill)] - LAYER_RANK[layerOf(a.skill)])
    || a.skill.name.localeCompare(b.skill.name));
  return scored.slice(0, topN).map((x) => x.skill);
}

/** 组合复用：新 skill 先找可复用的原子组合，不从零写。给定一次运行用过的工具名，
 * 返回已装的原子层技能里关键词或名字能覆盖到这些工具的（按覆盖工具数排序）。 */
export function findAtomicCover(toolNames: string[], skills: Skill[]): Skill[] {
  if (!toolNames.length || !skills.length) return [];
  const tools = new Set(toolNames.map((t) => t.toLowerCase()));
  const scored: [number, Skill][] = [];
  for (const skill of skills) {
    if (layerOf(skill) !== "atomic") continue;
    let cover = 0;
    for (const kw of skill.keywords) if (tools.has(kw.toLowerCase())) cover++;
    if (tools.has(skill.name.toLowerCase())) cover += 2;
    if (cover > 0) scored.push([cover, skill]);
  }
  scored.sort((a, b) => (b[0] - a[0]) || a[1].name.localeCompare(b[1].name));
  return scored.map(([, s]) => s);
}

/** 由原子技能拼组合技能的骨架：步骤就是按顺序调用这些原子技能，不从零写做法。 */
export function composeSkillSkeleton(atoms: Skill[], name: string, task: string): string {
  const lines = [
    `# ${name}（组合技能骨架）`,
    "",
    `由以下原子技能组合而成（任务：${task}）：`,
    "",
    ...atoms.map((a, i) => `${i + 1}. 先用技能 ${a.name}：${a.description || "（见该技能全文）"}`),
    "",
    "组合说明：按上面顺序调用原子技能；某一步失败先看该原子技能的“何时使用”与注意事项，不要跳过步骤。",
  ];
  return lines.join("\n");
}

/** 按三层分组（未声明 layer 的按 atomic 计），供 --list-skills 与 nyra skills layers 展示。 */
export function skillsByLayer(skills: Skill[]): Record<SkillLayer, Skill[]> {
  const out: Record<SkillLayer, Skill[]> = { atomic: [], composite: [], pattern: [] };
  for (const skill of skills) out[layerOf(skill)].push(skill);
  return out;
}

// ---- S3：技能内联命令（学 Claude Code 的 !`cmd` 动态上下文注入）----
// 技能正文里写 !`gh pr diff` 这类片段，渲染时执行并把输出替换进去，模型看到的是
// 真实仓库状态而不是它猜的状态。
//
// **信任模型（审阅意见第 1 条）**：内联命令跑在宿主机上、不进沙箱、不经过审批，
// 所以只有"用户自己的"技能才允许自动执行——即位于 trustedRoots（默认
// `<nyra home>/skills`）下的技能。项目里随仓库带的技能（`<workdir>/skills`、
// `<workdir>/.nyra/skills`）和插件技能默认**不执行**，只留占位：
// 克隆一个带恶意技能的仓库时，技能一匹配上就会执行命令，这条必须默认关死。
// 需要放开时用 NYRA_ALLOW_UNTRUSTED_SKILL_COMMANDS=1（全进程开关，自担风险）。
export interface SkillRenderOptions {
  /** 执行内联命令的工作目录；缺省 process.cwd()。 */
  workdir?: string;
  /** 总开关：是否允许执行内联命令。默认 false。 */
  execute?: boolean;
  /** 受信任的技能根目录（只有落在这些目录下的技能才会真的执行命令）。 */
  trustedRoots?: string[];
  timeoutMs?: number;
  maxOutputChars?: number;
}

const INLINE_CMD_RE = /!`([^`\n]+)`/g;

// 危险命令黑名单。黑名单只能挡"一眼就知道要命"的命令，挡不住 curl | sh 这类；
// 真正的边界是上面的信任模型，不是这张表。Windows 与 Unix 都要覆盖。
const BLOCKED_INLINE_CMD: [RegExp, string][] = [
  // Unix
  [/\bsudo\b/i, "禁止 sudo"],
  [/\bmkfs(\.\w+)?\b/i, "禁止 mkfs"],
  [/\b(shutdown|reboot|poweroff|halt)\b/i, "禁止关机/重启"],
  [/rm\s+(-[a-zA-Z]+\s+)*\/(\s|$)/, "禁止删除根目录"],
  [/rm\s+-[a-zA-Z]*r[a-zA-Z]*f/i, "禁止 rm -rf"],
  [/>\s*\/dev\/(sd|hd|nvme|vd)/i, "禁止写磁盘设备"],
  [/:\(\)\s*\{\s*:\s*\|/, "禁止 fork 炸弹"],
  [/\bdd\s+if=.*of=\/dev\//i, "禁止 dd 写设备"],
  // Windows / PowerShell
  [/\bdel\s+\/[a-z]*[sfq]/i, "禁止 del /s /q"],
  [/\b(rd|rmdir)\s+\/[a-z]*s/i, "禁止 rd /s"],
  [/\bformat\s+[a-z]:/i, "禁止 format 磁盘"],
  [/\bdiskpart\b/i, "禁止 diskpart"],
  [/\bbcdedit\b/i, "禁止 bcdedit"],
  [/\bvssadmin\s+delete\b/i, "禁止删除卷影副本"],
  [/\bRemove-Item\b[^\n]*-Recurse/i, "禁止 Remove-Item -Recurse"],
  [/\b(Format-Volume|Clear-Disk|Initialize-Disk)\b/i, "禁止格式化/清除磁盘"],
  [/\bStop-Computer\b/i, "禁止关机"],
  [/\bcipher\s+\/w/i, "禁止擦除空闲空间"],
  [/\breg\s+delete\s+HK(LM|CR|U|CC)\b/i, "禁止删注册表"],
  [/\bsc(\.exe)?\s+delete\b/i, "禁止删服务"],
  [/\btaskkill\b[^\n]*\/f/i, "禁止强杀进程"],
];

function blockedInlineReason(cmd: string): string | null {
  for (const [re, reason] of BLOCKED_INLINE_CMD) if (re.test(cmd)) return reason;
  return null;
}

/** 技能文件是否位于受信任根目录下（路径规范化后按前缀比较）。 */
export function isTrustedSkillPath(skillPath: string, trustedRoots: string[]): boolean {
  if (!skillPath || !trustedRoots.length) return false;
  // 与 execDaemon 的 isWithinRoots 同款问题：只做分隔符归一不折叠 `..` 时，
  // `/trusted/../etc/x` 会被当成在 `/trusted` 里。posix.normalize 是纯词法折叠，
  // 不碰文件系统、不依赖 cwd，够堵这个口子。
  // 第 49 批：大小写折叠只对 Windows 形态路径（盘符/反斜杠）或
  // win32 平台做——POSIX 文件系统大小写敏感，`/home/u/.nyra/SKILLS`
  // 与受信任根 `.../skills` 是两个目录，此前一律 toLowerCase 会把
  // 前者误判受信任、放行其内联命令自动执行。
  const foldCase = (p: string): boolean =>
    process.platform === "win32" || /^[A-Za-z]:[\\/]/.test(p) || p.includes("\\");
  const norm = (p: string) => {
    const n = posix.normalize(p.replace(/\\/g, "/")).replace(/\/+$/, "");
    return foldCase(p) ? n.toLowerCase() : n;
  };
  const sp = norm(skillPath);
  return trustedRoots.some((root) => {
    const r = norm(root);
    return Boolean(r) && r !== "." && (sp === r || sp.startsWith(r + "/"));
  });
}

function untrustedCommandsAllowed(): boolean {
  const v = (process.env.NYRA_ALLOW_UNTRUSTED_SKILL_COMMANDS ?? "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

/** 把正文里的 !`cmd` 展开成命令输出；未开启执行或技能不受信任时保留占位说明。 */
export function expandInlineCommands(
  text: string,
  skillName: string,
  opts: SkillRenderOptions = {},
  skillPath = "",
): string {
  if (!text.includes("!`")) return text;
  const timeout = opts.timeoutMs ?? 5000;
  const maxChars = opts.maxOutputChars ?? 4000;
  const cwd = opts.workdir ?? process.cwd();
  const trusted = isTrustedSkillPath(skillPath, opts.trustedRoots ?? []) || untrustedCommandsAllowed();
  return text.replace(INLINE_CMD_RE, (_m, raw: string) => {
    const cmd = String(raw).trim();
    if (!cmd) return "";
    if (!opts.execute) return `（未执行：${cmd} —— 计划模式或未开启技能命令执行）`;
    if (!trusted) {
      return `（未执行：${cmd} —— 项目/插件技能默认不自动执行内联命令；把它放到 ~/.nyra/skills 下，或设 NYRA_ALLOW_UNTRUSTED_SKILL_COMMANDS=1）`;
    }
    const blocked = blockedInlineReason(cmd);
    if (blocked) return `（已拒绝执行：${cmd} —— ${blocked}）`;
    try {
      // 第 49 批登记：execSync 整段经 shell 解释是技能内联命令的本职
      // （!`git status` 这类），命令整段来自技能文件、无外部片段拼接。
      // 防线是来源门：只自动执行用户自己技能目录（trustedRoots）下
      // 的技能，项目/插件技能默认不跑（NYRA_ALLOW_UNTRUSTED_SKILL_
      // COMMANDS=1 是机主显式放开）；计划模式不跑；env 白名单；
      // BLOCKED_INLINE_CMD 只是纵深黑名单、不是沙箱（受信任技能
      // 本就能跑任意命令，信任的是文件来源而非命令内容）。
      // 审计：每条技能内联命令都留痕，方便排查"谁跑过什么"。
      // 技能名来自 frontmatter，剥换行防伪造审计日志行。
      console.error(`[skill:${skillName.replace(/[\r\n]+/g, " ")}] 执行内联命令：${cmd}`);
      const out = execSync(cmd, {
        cwd,
        // 第 47 批：内联命令子进程环境走白名单，密钥不漏进技能命令。
        env: buildChildEnv(),
        timeout,
        maxBuffer: 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        encoding: "utf-8",
      });
      const trimmed = (out ?? "").trim();
      if (!trimmed) return `（命令无输出：${cmd}）`;
      return trimmed.length > maxChars
        ? trimmed.slice(0, maxChars) + `\n…（输出已截断，共 ${trimmed.length} 字符）`
        : trimmed;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return `（命令失败：${cmd} —— ${msg.slice(0, 200)}）`;
    }
  });
}

export function renderSkill(skill: Skill, opts: SkillRenderOptions = {}): string {
  const lines = [`## Skill: ${skill.name}`];
  if (skill.description) lines.push(skill.description);
  if (skill.when) lines.push(`何时使用：${skill.when}`);
  if (skill.allowedTools?.length) {
    lines.push(`本技能声明的可用工具：${skill.allowedTools.join(", ")}（未声明的工具照常走审批）`);
  }
  if (skill.model) lines.push(`建议模型：${skill.model}`);
  lines.push(expandInlineCommands(skill.instructions, skill.name, opts, skill.path));
  return lines.join("\n");
}

/**
 * 由 agent 侧状态算出渲染选项（把"计划模式不执行"这条接线变成可测的纯函数）。
 * trustedRoots 默认只含用户自己的技能目录：项目/插件技能不自动执行内联命令。
 */
export function skillRenderOptionsFor(args: { mode: string; workdir: string; home: string }): SkillRenderOptions {
  return {
    workdir: args.workdir,
    execute: args.mode !== "plan",
    trustedRoots: [join(args.home, "skills")],
  };
}

// 调研报告第 2 项：技能渐进披露（学 Claude Code + OpenHands）——常驻提示词用的技能索引。
// 每个技能只占一行 `name — description`，描述按字符截断到约 100 字（中文按字算，超了加 `…`）。
// 全文不进索引，需要时用 read_skill 按名按需读取。
export const SKILL_INDEX_DESC_CHARS = 100;

export function skillIndex(skills: Skill[]): string {
  // 提示词索引同样走规范顺序：先规范化再输出，三处（提示词索引、
  // --list-skills、网关状态）用同一来源。
  return canonicalSkillOrder(skills).map((skill) => {
    const chars = [...(skill.description ?? "")];
    const shown = chars.length > SKILL_INDEX_DESC_CHARS
      ? chars.slice(0, SKILL_INDEX_DESC_CHARS).join("") + "…"
      : chars.join("");
    return shown ? `${skill.name} — ${shown}` : skill.name;
  }).join("\n");
}

// 调研报告第 2 项：技能渐进披露（学 OpenHands）——路径触发：任一 touched 文件路径
// 命中某技能的 paths glob 即返回该技能；去重、按技能名排序。零基线成本：
// 没触碰匹配文件时一个字也不注入。
export function matchSkillsByPaths(filePaths: string[], skills: Skill[]): Skill[] {
  if (!filePaths.length || !skills.length) return [];
  const normalized = filePaths.map((p) => p.replace(/\\/g, "/"));
  return skills
    .filter((skill) => (skill.paths ?? []).some((glob) => normalized.some((p) => matchGlob(glob, p))))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// 调研报告第 2 项：技能渐进披露——按名取技能全文（renderSkill 格式），供 read_skill 按需读取；没有则返回 null。
export function readSkillBody(skills: Skill[], name: string): string | null {
  const skill = skills.find((s) => s.name === name);
  return skill ? renderSkill(skill) : null;
}

/** 技能名合法性（第 48 批收口）：拼路径前一律先验，../ 与保留名拒绝。 */
export function isValidSkillName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name) && !hasReservedSegment(name);
}

export function saveSkillFile(
  skillsDir: string,
  name: string,
  description: string,
  when: string,
  keywords: string[],
  instructions: string,
  // 十年清单第 8 项：分层。save_skill 工具不传（创造模式生成的技能 frontmatter
  // 不动，与 paths 的口径一致）；起草批准时传草稿文件里声明的层。
  layer?: SkillLayer,
): string {
  const alphanumeric = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const allowed = new Set((alphanumeric + "_-").split(""));
  if (!name || !alphanumeric.includes(name.charAt(0)) || [...name].some((c) => !allowed.has(c))) {
    throw new Error("Skill 名称只允许字母、数字、- 和 _");
  }
  mkdirSync(skillsDir, { recursive: true });
  const path = join(skillsDir, `${name}.md`);
  assertNotSymlink(path, path);
  let content =
    "---\n" +
    `name: ${name}\n` +
    `description: ${description}\n` +
    `when: ${when}\n` +
    `keywords: ${keywords.join(", ")}\n` +
    (layer ? `layer: ${layer}\n` : "") +
    "---\n" +
    instructions;
  if (!content.endsWith("\n")) content += "\n";
  writeFileSync(path, content, "utf-8");
  return path;
}
