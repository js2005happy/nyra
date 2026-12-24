// src/chiefGroup.ts — 总指挥 + 群聊（第 1 阶段，见 docs/chief.md）。
//
// 手机上一句话交给总指挥 → 出一张方案卡（成员 + 分工 + 权限）→ 用户增删成员、确认 → 建群（群聊成员只读）→
// 总指挥按成员逐个分派（在群里 @成员）→ 成员交回 → 总指挥汇总。代码标识沿用 chief（界面统一叫“总指挥”）。
//
// 第 1 阶段的边界（都写进文档，不假装做了）：
// - 成员权限默认“只读”。
// 第 2 阶段（本文件下半部分）：
// - 成员可以逐个改成“写入前先问”（群成员 mode auto）：写文件 / 跑命令前走网关审批桥，审批卡进群聊与“待你决定”，
//   沿用 checkApproval 的整条链（红线、Soul invariant、信任阶梯、团队门、策略网关都照旧），不绕过；“完全访问”不开放。
// - 每位成员的子任务可以：停止（真取消信号，已做完的不撤回）、改向（补一句指令：在跑的掐掉这一轮带着补充重派，
//   没轮到的等轮到时带上，已结束的重派一次）、验收通过 / 打回（带 submission_id，对不上 409；打回带说明重做，
//   最多打回 CHIEF_MAX_REVISIONS 次，再不过记失败）。验收人是用户本人（网关 token 持有人），成员不能自审。
// - 方案是确定性的：不调模型配人。候选成员 = 用户已建的团队成员（Soul + Charter，分工取 Charter 的 own）
//   + 群聊默认成员（src/groups.ts DEFAULT_BOTS，分工取 role）；默认勾选团队成员，没有团队时勾 3 个默认成员。
// - 分派是顺序的：一次只让一个成员回答（GroupStore.runOneBot），上一步出错不影响下一步，最后汇总写明谁没交回。
// - 汇总不编结论：每位成员一行，取他交回内容的第一句；没交回的写“没交回”。
//
// 账本：~/.nyra/chief-runs.json（原子写 0600）；群消息本身仍在群聊目录（src/groups.ts）。
import { renameRetrySync, renameRetryAsync } from "./leafLock.ts";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { copyCorruptIfUnchangedAsync, copyCorruptIfUnchangedSync, fileFingerprintAsync, fileFingerprintSync } from "./corruptBackup.ts";
import { appendFile, lstat, mkdir, open, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { resolveNyraHome } from "./memory.ts";
import { DEFAULT_BOTS, MAX_BOTS, GroupStore, type BotConfig, type RoomMessage } from "./groups.ts";
import { listTeams, getTeam, listTeamsAsync, getTeamAsync, type Team } from "./team.ts";
import { loadSoul, soulExists, loadSoulAsync, soulExistsAsync } from "./soul.ts";
import { assignMascots } from "./mascots.ts";
//第 85 批：GroupEventHub 在叶子模块，本模块再导出保持旧导入路径。
export { GroupEventHub, type GroupEvent } from "./groupEvents.ts";

export const CHIEF_RUNS_FILE = "chief-runs.json";
/** 手机端群成员上限：与群聊 MAX_BOTS 一致（团队模式最多 8 个成员，手机上统一按 6 个）。 */
export const CHIEF_MAX_MEMBERS = MAX_BOTS;
export const CHIEF_MIN_MEMBERS = 2;
/** 成员默认权限（第 1 阶段唯一的权限）。 */
export const CHIEF_PERMISSION = "readonly" as const;
/** 第 2 阶段：成员可选权限。ask = 写入前先问（群成员 mode auto，走审批）；不开放 full。 */
export const CHIEF_PERMISSIONS = ["readonly", "ask"] as const;
export type ChiefPermission = typeof CHIEF_PERMISSIONS[number];
/** 一个子任务最多打回几次；再不过记失败。 */
export const CHIEF_MAX_REVISIONS = 2;
const MAX_NOTE_CHARS = 500;
const MAX_TASK_CHARS = 2000;
const MAX_RUNS_KEPT = 200;
const EXCERPT_CHARS = 120;

export class ChiefError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChiefError";
  }
}

/** 状态对不上（过期的 submission_id、这一步现在不能验收 / 停止）：网关回 409。 */
export class ChiefConflictError extends ChiefError {
  constructor(message: string) {
    super(message);
    this.name = "ChiefConflictError";
  }
}

export interface ChiefCandidate {
  /** 群里的成员 id（@ 用这个）。 */
  id: string;
  name: string;
  /** 分工（团队成员取 Charter 的 own，默认成员取 role）。 */
  role: string;
  source: "team" | "default";
  /** 头像丸子 key（src/mascots.ts）。 */
  mascot: string;
}

export interface ChiefProposal {
  task: string;
  title: string;
  team: { id: string; name: string; chief: string } | null;
  members: (ChiefCandidate & { permission: typeof CHIEF_PERMISSION })[];
  candidates: ChiefCandidate[];
  max: number;
  min: number;
}

export type ChiefStepStatus = "pending" | "running" | "done" | "failed" | "stopped";
/** 交回后的验收：pending 交回待验收；accepted 验收通过；rejected 打回（重做中或到上限失败）。 */
export type ChiefReview = "pending" | "accepted" | "rejected";
export interface ChiefStep {
  id: string;
  member: string;
  title: string;
  status: ChiefStepStatus;
  started_at: string | null;
  finished_at: string | null;
  /** 成员交回内容的第一句（≤120 字）；失败时是错误说明。 */
  excerpt: string | null;
  /** 第 2 阶段字段（旧账本里没有，读时按 null / 0 处理）。 */
  review?: ChiefReview | null;
  /** 这次交回的编号（内容指纹）；验收 / 打回必须带当前这个。 */
  submission_id?: string | null;
  /** 打回次数。 */
  revisions?: number;
  /** 最近一次改向 / 打回的补充指令（下次派给这位成员时带上）。 */
  note?: string | null;
  /** 交回内容全文（≤6000 字，界面“成员产出”用）。 */
  output?: string | null;
}

export type ChiefRunStatus = "running" | "done" | "failed" | "stopped";
export interface ChiefRun {
  id: string;
  room_id: string;
  title: string;
  task: string;
  team_id: string | null;
  members: { id: string; name: string; role: string; mascot: string; permission: ChiefPermission }[];
  steps: ChiefStep[];
  status: ChiefRunStatus;
  summary: { title: string; lines: { member: string; text: string; ok: boolean }[]; checks?: string[] } | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

interface ChiefRunStore {
  version: 1;
  runs: ChiefRun[];
}

const now = () => new Date().toISOString();

export function chiefRunsPath(home: string): string {
  return join(resolveNyraHome(home), CHIEF_RUNS_FILE);
}

function loadStore(home: string): ChiefRunStore {
  const path = chiefRunsPath(home);
  if (!existsSync(path)) return { version: 1, runs: [] };
  if (lstatSync(path).isSymbolicLink()) throw new ChiefError("总指挥账本不能是符号链接");
  const fp = fileFingerprintSync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    const raw = JSON.parse(readFileSync(path, "utf-8")) as ChiefRunStore;
    if (raw && raw.version === 1 && Array.isArray(raw.runs)) return raw;
  } catch { /* 下面备份 */ }
  try { copyCorruptIfUnchangedSync(path, `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp); } catch { /* ignore */ }
  return { version: 1, runs: [] };
}

function saveStore(home: string, store: ChiefRunStore): void {
  const path = chiefRunsPath(home);
  mkdirSync(dirname(path), { recursive: true });
  if (store.runs.length > MAX_RUNS_KEPT) store.runs = store.runs.slice(-MAX_RUNS_KEPT);
  const tmp = join(dirname(path), `.chief-runs-${process.pid}-${randomBytes(4).toString("hex")}`);
  const fd = openSync(tmp, "w", 0o600);
  try { writeSync(fd, JSON.stringify(store, null, 2), null, "utf-8"); } finally { closeSync(fd); }
  renameRetrySync(tmp, path);
  try { rmSync(tmp, { force: true }); } catch { /* already renamed */ }
}

export function listChiefRuns(home: string, roomId?: string): ChiefRun[] {
  const runs = loadStore(home).runs;
  return (roomId ? runs.filter((r) => r.room_id === roomId) : runs).slice().reverse();
}

export function getChiefRun(home: string, id: string): ChiefRun | null {
  return loadStore(home).runs.find((r) => r.id === id) ?? null;
}

//---- 第 84 批 async 双轨（副作用口径与上方同步版逐条对齐） ----

/**
 * loadStore 的 async 等价：文件不存在回空账本；符号链接抛
 * ChiefError（拒绝跟随，与同步版一致）；损坏先备份
 * .corrupt-<时间戳> 再回空账本。
 */
async function loadStoreAsync(home: string): Promise<ChiefRunStore> {
  const path = chiefRunsPath(home);
  let st;
  try {
    st = await lstat(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { version: 1, runs: [] };
    throw err;
  }
  if (st.isSymbolicLink()) throw new ChiefError("总指挥账本不能是符号链接");
  const fp = await fileFingerprintAsync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    const raw = JSON.parse(await readFile(path, "utf-8")) as ChiefRunStore;
    if (raw && raw.version === 1 && Array.isArray(raw.runs)) return raw;
  } catch { /* 下面备份 */ }
  try { await copyCorruptIfUnchangedAsync(path, `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp); } catch { /* ignore */ }
  return { version: 1, runs: [] };
}

/** listChiefRuns 的 async 等价（同排序、同 roomId 过滤、同副作用）。 */
export async function listChiefRunsAsync(home: string, roomId?: string): Promise<ChiefRun[]> {
  const runs = (await loadStoreAsync(home)).runs;
  return (roomId ? runs.filter((r) => r.room_id === roomId) : runs).slice().reverse();
}

/** getChiefRun 的 async 等价。 */
export async function getChiefRunAsync(home: string, id: string): Promise<ChiefRun | null> {
  return (await loadStoreAsync(home)).runs.find((r) => r.id === id) ?? null;
}

/** saveStore 的 async 等价（同上限截断、同 0600 临时文件 + rename）。 */
async function saveStoreAsync(home: string, store: ChiefRunStore): Promise<void> {
  const path = chiefRunsPath(home);
  await mkdir(dirname(path), { recursive: true });
  if (store.runs.length > MAX_RUNS_KEPT) store.runs = store.runs.slice(-MAX_RUNS_KEPT);
  const tmp = join(dirname(path), `.chief-runs-${process.pid}-${randomBytes(4).toString("hex")}`);
  const fh = await open(tmp, "w", 0o600);
  try { await fh.writeFile(JSON.stringify(store, null, 2), "utf-8"); } finally { await fh.close(); }
  await renameRetryAsync(tmp, path);
  try { await rm(tmp, { force: true }); } catch { /* already renamed */ }
}

/** 账本单条更新（第 85 批起只剩 async 版，runChiefGroup 用；错误文案与旧同步版逐字一致）。 */
async function updateRunAsync(home: string, id: string, fn: (run: ChiefRun) => void): Promise<ChiefRun> {
  const store = await loadStoreAsync(home);
  const run = store.runs.find((r) => r.id === id);
  if (!run) throw new ChiefError(`没有这个总指挥任务：${id}`);
  fn(run);
  run.updated_at = now();
  await saveStoreAsync(home, store);
  return run;
}

/** 总指挥第 2 阶段（停止 / 改向 / 验收）用的同步单条更新：账本很小，持锁时间可忽略。 */
function updateRun(home: string, id: string, fn: (run: ChiefRun) => void): ChiefRun {
  const store = loadStore(home);
  const run = store.runs.find((r) => r.id === id);
  if (!run) throw new ChiefError(`没有这个总指挥任务：${id}`);
  fn(run);
  run.updated_at = now();
  saveStore(home, store);
  return run;
}

/** Soul agent 名 → 群成员 id（群成员 id 只认小写字母开头的 [a-z0-9_-]{≤32}）。 */
export function memberIdFor(agent: string): string {
  let id = agent.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!/^[a-z]/.test(id)) id = `m-${id}`;
  return id.slice(0, 32) || "member";
}

function teamCandidate(agent: string, role: string): ChiefCandidate {
  return { id: memberIdFor(agent), name: agent.slice(0, 60), role: (role || "团队成员").replace(/\s+/g, " ").slice(0, 200), source: "team" as const, mascot: "" };
}

function teamCandidates(home: string, team: Team): ChiefCandidate[] {
  return team.members.map((agent) => {
    let role = "";
    try { if (soulExists(home, agent)) role = loadSoul(home, agent).charter?.own ?? ""; } catch { role = ""; }
    return teamCandidate(agent, role);
  });
}

/** teamCandidates 的 async 等价（第 86 批）：soul 读失败同样回落空分工，不抛错。 */
async function teamCandidatesAsync(home: string, team: Team): Promise<ChiefCandidate[]> {
  const out: ChiefCandidate[] = [];
  for (const agent of team.members) {
    let role = "";
    try { if (await soulExistsAsync(home, agent)) role = (await loadSoulAsync(home, agent)).charter?.own ?? ""; } catch { role = ""; }
    out.push(teamCandidate(agent, role));
  }
  return out;
}

/** 候选组装（同步/async 共用）：团队成员 + 默认成员（去掉“组长”）+ 头像丸子。 */
function assembleCandidates(team: Team | null, fromTeam: ChiefCandidate[]): { team: Team | null; candidates: ChiefCandidate[] } {
  const out: ChiefCandidate[] = [...fromTeam];
  for (const b of DEFAULT_BOTS) {
    if (b.id === "lead") continue;
    if (out.some((c) => c.id === b.id)) continue;
    out.push({ id: b.id, name: b.name, role: b.role, source: "default", mascot: "" });
  }
  const keys = assignMascots(out.map((c) => c.id));
  for (const c of out) c.mascot = keys[c.id]!;
  return { team, candidates: out };
}

/**
 * 候选成员：指定团队（没指定时第一个 active 团队）的成员 + 群聊默认成员（去掉“组长”，带队的是总指挥）。
 * @deprecated 第 86 批登记：生产路径改用 chiefCandidatesAsync。
 */
export function chiefCandidates(home: string, teamIdOrName?: string | null): { team: Team | null; candidates: ChiefCandidate[] } {
  let team: Team | null = null;
  try {
    team = teamIdOrName ? getTeam(home, teamIdOrName) : (listTeams(home)[0] ?? null);
  } catch { team = null; }
  if (team && team.status !== "active") team = null;
  return assembleCandidates(team, team ? teamCandidates(home, team) : []);
}

/**
 * chiefCandidates 的 async 等价面（第 86 批全链 async）：team/soul
 * 走 async 读面；账本损坏等读失败同样回落无团队（只剩默认成员），
 * 非 active 团队同样丢弃，组装与同步版同一份代码。gateway chief
 * 路由已切本入口。
 */
export async function chiefCandidatesAsync(home: string, teamIdOrName?: string | null): Promise<{ team: Team | null; candidates: ChiefCandidate[] }> {
  let team: Team | null = null;
  try {
    team = teamIdOrName ? await getTeamAsync(home, teamIdOrName) : ((await listTeamsAsync(home))[0] ?? null);
  } catch { team = null; }
  if (team && team.status !== "active") team = null;
  return assembleCandidates(team, team ? await teamCandidatesAsync(home, team) : []);
}

function cleanTask(task: unknown): string {
  const text = String(task ?? "").trim();
  if (!text) throw new ChiefError("先说要做什么");
  if (text.length > MAX_TASK_CHARS) throw new ChiefError(`任务最长 ${MAX_TASK_CHARS} 字`);
  return text;
}

export function titleFor(task: string): string {
  const first = task.split(/[\n。！？!?]/)[0]!.trim() || task.trim();
  const short = first.split(/[：:，,]/)[0]!.trim() || first;
  return short.length > 24 ? short.slice(0, 24) + "…" : short;
}

/** 出方案（确定性，不调模型）：默认勾团队成员（≤6），没有团队时勾前 3 个默认成员。 */
function buildProposal(text: string, team: Team | null, candidates: ChiefCandidate[]): ChiefProposal {
  const fromTeam = candidates.filter((c) => c.source === "team");
  const picked = (fromTeam.length >= CHIEF_MIN_MEMBERS ? fromTeam : candidates).slice(0, fromTeam.length >= CHIEF_MIN_MEMBERS ? CHIEF_MAX_MEMBERS : 3);
  return {
    task: text,
    title: titleFor(text),
    team: team ? { id: team.id, name: team.name, chief: team.chief } : null,
    members: picked.map((c) => ({ ...c, permission: CHIEF_PERMISSION })),
    candidates,
    max: CHIEF_MAX_MEMBERS,
    min: CHIEF_MIN_MEMBERS,
  };
}

/**
 * @deprecated 第 86 批登记：生产路径改用 proposeChiefGroupAsync。
 */
export function proposeChiefGroup(home: string, task: unknown, opts: { team?: string | null } = {}): ChiefProposal {
  const text = cleanTask(task);
  const { team, candidates } = chiefCandidates(home, opts.team ?? null);
  return buildProposal(text, team, candidates);
}

/** proposeChiefGroup 的 async 等价面（第 86 批起候选全链 async）。 */
export async function proposeChiefGroupAsync(home: string, task: unknown, opts: { team?: string | null } = {}): Promise<ChiefProposal> {
  const text = cleanTask(task);
  const { team, candidates } = await chiefCandidatesAsync(home, opts.team ?? null);
  return buildProposal(text, team, candidates);
}

function excerptOf(text: string): string {
  const flat = String(text ?? "").replace(/```[\s\S]*?```/g, " ").replace(/[#>*`_]/g, "").replace(/\s+/g, " ").trim();
  const first = /^(.+?[。！？!?；;])/.exec(flat)?.[1] ?? flat;
  return first.length > EXCERPT_CHARS ? first.slice(0, EXCERPT_CHARS) + "…" : first;
}

export function dispatchText(member: { id: string; role: string; permission?: ChiefPermission }, task: string, note?: string | null): string {
  const access = member.permission === "ask"
    ? "你可以改文件、跑命令，但每一次写入或执行前都会先请用户批准；被拒绝就换办法或说明原因。"
    : "这一阶段群成员都是只读：只看、只分析，不改文件、不跑会改东西的命令。";
  const extra = note ? `\n补充指令（优先照这个来）：${note}` : "";
  return `@${member.id} 你负责：${member.role}。整件事是：${task}\n${access}做完把结果交回给我，第一句写结论。${extra}`;
}

export interface CreateChiefGroupInput {
  task: unknown;
  members: unknown;
  team?: string | null;
  title?: unknown;
  /** 第 2 阶段：成员 id → "readonly" | "ask"；没给的按只读。 */
  permissions?: unknown;
}

function parsePermissions(raw: unknown, ids: string[]): Record<string, ChiefPermission> {
  const out: Record<string, ChiefPermission> = {};
  for (const id of ids) out[id] = CHIEF_PERMISSION;
  if (raw === undefined || raw === null) return out;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new ChiefError("permissions 要是 成员 id → 权限 的对象");
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!ids.includes(id)) throw new ChiefError(`permissions 里有不在方案里的成员：${id}`);
    if (!(CHIEF_PERMISSIONS as readonly string[]).includes(String(v))) throw new ChiefError(`成员权限只能是 ${CHIEF_PERMISSIONS.join(" / ")}（群聊不开放完全访问）`);
    out[id] = String(v) as ChiefPermission;
  }
  return out;
}

type PreparedChiefGroup = {
  task: string; title: string; team: Team | null; chosen: ChiefCandidate[]; bots: BotConfig[]; roomId: string; perms: Record<string, ChiefPermission>;
};

/** 建群输入校验（同步/async 共用，校验顺序与错误文案逐字一致；候选读取在校验之后）。 */
function validateChiefGroupInput(input: CreateChiefGroupInput): { task: string; ids: string[] } {
  const task = cleanTask(input.task);
  if (!Array.isArray(input.members)) throw new ChiefError("成员要是一个列表");
  const ids = [...new Set((input.members as unknown[]).map((m) => String(m ?? "").trim()).filter(Boolean))];
  if (ids.length < CHIEF_MIN_MEMBERS) throw new ChiefError(`至少选 ${CHIEF_MIN_MEMBERS} 个成员`);
  if (ids.length > CHIEF_MAX_MEMBERS) throw new ChiefError(`手机上一个群最多 ${CHIEF_MAX_MEMBERS} 个成员`);
  return { task, ids };
}

/** createChiefGroup/createChiefGroupAsync 共用的组装（错误文案逐字一致）。 */
function assembleChiefGroup(input: CreateChiefGroupInput, task: string, ids: string[], team: Team | null, candidates: ChiefCandidate[]): PreparedChiefGroup {
  const chosen = ids.map((id) => {
    const c = candidates.find((x) => x.id === id);
    if (!c) throw new ChiefError(`不认识这个成员：${id}`);
    return c;
  });
  const title = typeof input.title === "string" && input.title.trim() ? input.title.trim().slice(0, 60) : titleFor(task);
  const perms = parsePermissions(input.permissions, chosen.map((c) => c.id));
  const bots: BotConfig[] = chosen.map((c) => {
    const def = DEFAULT_BOTS.find((b) => b.id === c.id);
    const ask = perms[c.id] === "ask";
    return {
      id: c.id,
      name: c.name,
      role: c.role,
      instructions: ask
        ? "按你的分工独立完成，交回时第一句写结论；需要改文件或跑命令时直接调用工具，系统会先请用户批准。"
        : (def?.instructions ?? "按你的分工独立完成，交回时第一句写结论；只读，不改文件。"),
      mode: ask ? "auto" : CHIEF_PERMISSION,
    };
  });
  const roomId = `chief-${randomBytes(4).toString("hex")}`;
  return { task, title, team, chosen, bots, roomId, perms };
}

function prepareChiefGroup(home: string, input: CreateChiefGroupInput): PreparedChiefGroup {
  const { task, ids } = validateChiefGroupInput(input);
  const { team, candidates } = chiefCandidates(home, input.team ?? null);
  return assembleChiefGroup(input, task, ids, team, candidates);
}

/** prepareChiefGroup 的 async 等价（第 86 批）：候选走 chiefCandidatesAsync 全链 async。 */
async function prepareChiefGroupAsync(home: string, input: CreateChiefGroupInput): Promise<PreparedChiefGroup> {
  const { task, ids } = validateChiefGroupInput(input);
  const { team, candidates } = await chiefCandidatesAsync(home, input.team ?? null);
  return assembleChiefGroup(input, task, ids, team, candidates);
}

function buildChiefRun(prep: PreparedChiefGroup): ChiefRun {
  return {
    id: `chief_${randomBytes(6).toString("hex")}`,
    room_id: prep.roomId,
    title: prep.title,
    task: prep.task,
    team_id: prep.team?.id ?? null,
    members: prep.chosen.map((c) => ({ id: c.id, name: c.name, role: c.role, mascot: c.mascot, permission: prep.perms[c.id] ?? CHIEF_PERMISSION })),
    steps: prep.chosen.map((c) => ({
      id: `cs_${randomBytes(4).toString("hex")}`,
      member: c.id,
      title: c.role,
      status: "pending" as ChiefStepStatus,
      started_at: null,
      finished_at: null,
      excerpt: null,
      review: null,
      submission_id: null,
      revisions: 0,
      note: null,
      output: null,
    })),
    status: "running",
    summary: null,
    error: null,
    created_at: now(),
    updated_at: now(),
  };
}

/**
 * 确认创建：建群（成员只读）+ 记一条总指挥任务（步骤 = 每位成员一步）。不在这里跑；跑用 runChiefGroup。
 * @deprecated 第 86 批登记：生产路径改用 createChiefGroupAsync。
 */
export function createChiefGroup(home: string, groups: GroupStore, input: CreateChiefGroupInput): { run: ChiefRun; room: ReturnType<GroupStore["get"]> } {
  const prep = prepareChiefGroup(home, input);
  const room = groups.create(prep.roomId, prep.title, prep.bots, { allowAsk: true });
  const run = buildChiefRun(prep);
  const store = loadStore(home);
  store.runs.push(run);
  saveStore(home, store);
  return { run, room };
}

/**
 * createChiefGroup 的 async 等价（第 86 批全链 async）：候选走
 * chiefCandidatesAsync、建群走 groups.createAsync、账本走
 * loadStoreAsync/saveStoreAsync；校验与错误文案与同步版共用
 * validateChiefGroupInput/assembleChiefGroup。gateway chief
 * 建群路由已切本入口。
 */
export async function createChiefGroupAsync(home: string, groups: GroupStore, input: CreateChiefGroupInput): Promise<{ run: ChiefRun; room: ReturnType<GroupStore["get"]> }> {
  const prep = await prepareChiefGroupAsync(home, input);
  const room = await groups.createAsync(prep.roomId, prep.title, prep.bots, { allowAsk: true });
  const run = buildChiefRun(prep);
  const store = await loadStoreAsync(home);
  store.runs.push(run);
  await saveStoreAsync(home, store);
  return { run, room };
}

export type ChiefEventSink = (type: string, data: Record<string, unknown>) => void;

// ------------------------------------------------------- 运行控制（进程内） ---
// 每个在跑的总指挥任务一份：在跑那一步的取消器（带“为什么停”）、待跑队列、整群停止标记。
// 进程重启后丢失：账本里 running 的步骤会被下一次 stop / 改向 / 验收按“没在跑”处理。
interface LiveSlot { ctrl: AbortController; reason: "stop" | "redirect" | null }
interface LiveRun {
  aborts: Map<string, LiveSlot>;
  queue: string[];
  stopAll: boolean;
  driving: boolean;
  groups: GroupStore;
  emit: ChiefEventSink;
}
const LIVE = new Map<string, LiveRun>();

function liveFor(runId: string, groups: GroupStore, emit: ChiefEventSink): LiveRun {
  let live = LIVE.get(runId);
  if (!live) {
    live = { aborts: new Map(), queue: [], stopAll: false, driving: false, groups, emit };
    LIVE.set(runId, live);
  } else {
    live.groups = groups;
    live.emit = emit;
  }
  return live;
}

function safeSink(emit: ChiefEventSink): ChiefEventSink {
  return (t, d) => { try { emit(t, d); } catch { /* 观察器故障不影响分派 */ } };
}

function submissionIdOf(stepId: string, content: string): string {
  return "sub_" + createHash("sha256").update(`${stepId}\n${Date.now()}\n${content}`).digest("hex").slice(0, 12);
}

// ── 打回说明沉淀（Reflexion, 2023：语言反思存进情景记忆，下一轮带着重试）──
// 验收打回的说明按成员记进 chief-reflections.jsonl（0600，只留最近 REFLECTION_KEEP 条读取），
// 之后总指挥再派这位成员时把最近几条带进分工，别重犯。只记用户亲自写的打回说明，不记模型输出。
const REFLECTION_KEEP = 200;
const REFLECTION_SHOW = 3;
const REFLECTION_CHARS = 160;
export interface ChiefReflection { member: string; task: string; reason: string; time: string }

function reflectionPath(home: string): string { return join(resolveNyraHome(home), "chief-reflections.jsonl"); }

export async function recordChiefReflectionAsync(home: string, member: string, task: string, reason: string): Promise<void> {
  const row: ChiefReflection = { member, task: task.replace(/\s+/g, " ").slice(0, 120), reason: reason.replace(/\s+/g, " ").slice(0, REFLECTION_CHARS), time: now() };
  const p = reflectionPath(home);
  await mkdir(dirname(p), { recursive: true });
  await appendFile(p, JSON.stringify(row) + "\n", { mode: 0o600 });
}

export async function recentChiefReflectionsAsync(home: string, member: string, limit = REFLECTION_SHOW): Promise<ChiefReflection[]> {
  let raw = "";
  try { raw = await readFile(reflectionPath(home), "utf-8"); } catch { return []; }
  const out: ChiefReflection[] = [];
  for (const line of raw.split("\n").slice(-REFLECTION_KEEP)) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as ChiefReflection;
      if (r && r.member === member && typeof r.reason === "string") out.push(r);
    } catch { /* 坏行跳过 */ }
  }
  return out.slice(-limit);
}

/** 首次派发（没有打回/改向说明）时，把这位成员最近的打回教训拼成一句带进分工。 */
export function reflectionNote(items: ChiefReflection[]): string | null {
  if (!items.length) return null;
  return "过往被打回的教训（别重犯）：" + items.map((r) => r.reason).join("；");
}

// ── 验收通过的做法沉淀（Voyager, 2023：可检索的技能库，成功经验下次复用）──
// 验收通过的交回摘要按成员记进 chief-wins.jsonl（0600），下次派这位成员时带最近 1 条“上次被收下的做法”。
// 只记成员产出的开头一小段摘要，不记密钥；读取只看最近 WIN_KEEP 行。
const WIN_KEEP = 200;
const WIN_CHARS = 140;
export interface ChiefWin { member: string; task: string; excerpt: string; time: string }
function winPath(home: string): string { return join(resolveNyraHome(home), "chief-wins.jsonl"); }

export async function recordChiefWinAsync(home: string, member: string, task: string, excerpt: string): Promise<void> {
  const ex = excerpt.replace(/\s+/g, " ").trim().slice(0, WIN_CHARS);
  if (!ex) return;
  const row: ChiefWin = { member, task: task.replace(/\s+/g, " ").slice(0, 120), excerpt: ex, time: now() };
  const p = winPath(home);
  await mkdir(dirname(p), { recursive: true });
  await appendFile(p, JSON.stringify(row) + "\n", { mode: 0o600 });
}

export async function recentChiefWinsAsync(home: string, member: string, limit = 1): Promise<ChiefWin[]> {
  let raw = "";
  try { raw = await readFile(winPath(home), "utf-8"); } catch { return []; }
  const out: ChiefWin[] = [];
  for (const line of raw.split("\n").slice(-WIN_KEEP)) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as ChiefWin;
      if (r && r.member === member && typeof r.excerpt === "string") out.push(r);
    } catch { /* 坏行跳过 */ }
  }
  return out.slice(-limit);
}

export function winNote(items: ChiefWin[]): string | null {
  if (!items.length) return null;
  return "上次被收下的做法（可参考）：" + items.map((w) => w.excerpt).join("；");
}

/** 跑一位成员的一步（含改向后的重跑）。 */
async function runStep(home: string, live: LiveRun, run: ChiefRun, stepId: string): Promise<void> {
  const emit = safeSink(live.emit);
  for (;;) {
    const cur = getChiefRun(home, run.id)!;
    const step = cur.steps.find((x) => x.id === stepId)!;
    const member = cur.members.find((m) => m.id === step.member)!;
    if (live.stopAll) {
      updateRun(home, run.id, (r) => { const s = r.steps.find((x) => x.id === stepId)!; s.status = "stopped"; s.finished_at = now(); s.excerpt = s.excerpt ?? "没跑到（已停止）"; });
      return;
    }
    const note = step.note ?? null;
    const lessons = note ? null : [reflectionNote(await recentChiefReflectionsAsync(home, step.member)), winNote(await recentChiefWinsAsync(home, step.member))].filter(Boolean).join("\n") || null;
    updateRun(home, run.id, (r) => {
      const s = r.steps.find((x) => x.id === stepId)!;
      s.status = "running";
      s.started_at = now();
      s.finished_at = null;
      s.review = null;
      s.submission_id = null;
    });
    await live.groups.appendTranscript(run.room_id, [{ sender: "chief", content: dispatchText(member, cur.task, note ?? lessons), time: now() }]);
    emit("chief_step_started", { run_id: run.id, step_id: stepId, member: step.member, ...(note ? { note } : {}) });
    const slot: LiveSlot = { ctrl: new AbortController(), reason: null };
    live.aborts.set(stepId, slot);
    let entry: RoomMessage;
    try {
      entry = await live.groups.runOneBot(run.room_id, step.member, { signal: slot.ctrl.signal });
    } catch (err) {
      entry = slot.ctrl.signal.aborted
        ? { sender: step.member, content: "（已停止）", time: now(), error: true, stopped: true }
        : { sender: step.member, content: `机器人执行失败：${err instanceof Error ? err.message : String(err)}`, time: now(), error: true };
    } finally {
      live.aborts.delete(stepId);
    }
    if (slot.reason === "redirect" && !live.stopAll) {
      emit("chief_step_redirected", { run_id: run.id, step_id: stepId, member: step.member });
      continue; // 带着新的补充指令再派一次
    }
    if (slot.reason === "stop" || live.stopAll || entry.stopped) {
      updateRun(home, run.id, (r) => { const s = r.steps.find((x) => x.id === stepId)!; s.status = "stopped"; s.finished_at = now(); s.excerpt = "已停止"; });
      await live.groups.appendTranscript(run.room_id, [{ sender: "chief", content: `@${step.member} 已停下。已经做完的改动会留着，不会自动撤回。`, time: now() }]);
      emit("chief_step_stopped", { run_id: run.id, step_id: stepId, member: step.member });
      return;
    }
    const ok = !entry.error && Boolean(String(entry.content ?? "").trim());
    const sub = ok ? submissionIdOf(stepId, entry.content) : null;
    updateRun(home, run.id, (r) => {
      const s = r.steps.find((x) => x.id === stepId)!;
      s.status = ok ? "done" : "failed";
      s.finished_at = now();
      s.excerpt = excerptOf(entry.content);
      s.output = String(entry.content ?? "").slice(0, 6000);
      s.review = ok ? "pending" : null;
      s.submission_id = sub;
    });
    emit(ok ? "chief_step_returned" : "chief_step_failed", { run_id: run.id, step_id: stepId, member: step.member, excerpt: excerptOf(entry.content), ...(sub ? { submission_id: sub } : {}) });
    return;
  }
}

function summaryOf(run: ChiefRun): { title: string; lines: { member: string; text: string; ok: boolean }[]; okCount: number } {
  const lines = run.steps.map((s) => {
    const text = s.status === "done" ? (s.excerpt ?? "")
      : s.status === "stopped" ? "已停止"
      : `没交回（${s.excerpt ?? "出错了"}）`;
    return { member: s.member, ok: s.status === "done", text };
  });
  const okCount = lines.filter((l) => l.ok).length;
  const title = okCount === lines.length ? `${run.title}：${lines.length} 块都交回了` : `${run.title}：交回 ${okCount} / ${lines.length}`;
  return { title, lines, okCount };
}

/**
 * 汇总自检（借鉴 Self-Refine 2023 的“先自评再定稿”，纯规则、不再花模型调用）：
 * 对照各步产出查：没交回 / 已停止、交回内容为空、两位成员交回一字不差（疑似串稿）、交回后还没验收、被打回。
 * 返回问题清单，空数组表示自检通过；汇总稿末尾会写“自检：…”，不编结论。
 */
export function summaryChecks(run: ChiefRun): string[] {
  const name = (id: string) => run.members.find((m) => m.id === id)?.name ?? id;
  const out: string[] = [];
  const seen = new Map<string, string>();
  for (const s of run.steps) {
    const who = name(s.member);
    if (s.status === "failed") { out.push(`${who} 没交回`); continue; }
    if (s.status === "stopped") { out.push(`${who} 已停止`); continue; }
    if (s.status !== "done") continue;
    const text = String(s.output ?? s.excerpt ?? "").replace(/\s+/g, " ").trim();
    if (!text) { out.push(`${who} 交回的内容为空`); continue; }
    const prev = seen.get(text);
    if (prev) out.push(`${who} 与 ${prev} 交回的内容一字不差`); else seen.set(text, who);
    if (s.review === "rejected") out.push(`${who} 的产出被打回`);
    else if (s.review === "pending") out.push(`${who} 的产出待你验收`);
  }
  return out;
}

/** 把队列跑空，再汇总（第一次写“汇总：”，之后重派 / 打回再汇总写“汇总（更新）：”）。 */
async function drive(home: string, live: LiveRun, runId: string): Promise<ChiefRun> {
  const emit = safeSink(live.emit);
  if (live.driving) return getChiefRun(home, runId)!;
  live.driving = true;
  try {
    for (;;) {
      updateRun(home, runId, (r) => { r.status = "running"; });
      while (live.queue.length) {
        const stepId = live.queue.shift()!;
        await runStep(home, live, getChiefRun(home, runId)!, stepId);
      }
      const done = getChiefRun(home, runId)!;
      const { title, lines, okCount } = summaryOf(done);
      const first = done.summary === null;
      const head = first ? "汇总：" : "汇总（更新）：";
      let summaryText = `${head}${title}\n` + lines.map((l) => `- ${done.members.find((m) => m.id === l.member)!.name}：${l.text}`).join("\n");
      const issues = summaryChecks(done);
      summaryText += issues.length ? `\n自检：${issues.join("；")}。` : "\n自检：通过。";
      await live.groups.appendTranscript(done.room_id, [{ sender: "chief", content: summaryText, time: now() }]);
      const status: ChiefRunStatus = live.stopAll ? "stopped" : okCount === lines.length ? "done" : "failed";
      const final = updateRun(home, runId, (r) => { r.summary = { title, lines, checks: issues }; r.status = status; });
      if (live.queue.length) continue; // 汇总时又有人被改向 / 打回：接着跑
      emit("chief_summary", { run_id: runId, status: final.status, title, returned: okCount, total: lines.length, ...(first ? {} : { updated: true }) });
      return final;
    }
  } finally {
    live.driving = false;
    live.stopAll = false;
  }
}

/**
 * 跑一次总指挥分派：先在群里发分派总览，再逐个 @成员 让他回答（一次一个），记交回，最后汇总。
 * 每一步都写账本并发事件（网关转成群事件流）。出错的成员记 failed，不影响后面的人。
 */
export async function runChiefGroup(home: string, groups: GroupStore, runId: string, emit: ChiefEventSink = () => {}): Promise<ChiefRun> {
  const run = await getChiefRunAsync(home, runId);
  if (!run) throw new ChiefError(`没有这个总指挥任务：${runId}`);
  const live = liveFor(run.id, groups, emit);
  const safeEmit = safeSink(emit);
  try {
    const overview = `分成 ${run.steps.length} 步，每位成员一步，做完交回给我，我汇总后给你：\n` +
      run.steps.map((s, i) => `${i + 1}. @${s.member} ${s.title}`).join("\n");
    await groups.appendTranscript(run.room_id, [{ sender: "chief", content: overview, time: now() }]);
    safeEmit("chief_dispatched", { run_id: run.id, steps: run.steps.map((s) => ({ id: s.id, member: s.member, title: s.title })) });
    for (const s of run.steps) if (s.status === "pending" && !live.queue.includes(s.id)) live.queue.push(s.id);
    return await drive(home, live, run.id);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const failed = await updateRunAsync(home, run.id, (r) => {
      r.status = "failed";
      r.error = message.slice(0, 300);
      for (const s of r.steps) if (s.status === "running" || s.status === "pending") { s.status = "failed"; s.finished_at = now(); s.excerpt = s.excerpt ?? "没跑到"; }
    });
    safeEmit("chief_failed", { run_id: run.id, error: failed.error });
    return failed;
  } finally {
    if (!live.driving && !live.queue.length) LIVE.delete(run.id);
  }
}

function requireStep(home: string, runId: string, stepId: string): { run: ChiefRun; step: ChiefStep } {
  const run = getChiefRun(home, runId);
  if (!run) throw new ChiefError(`没有这个总指挥任务：${runId}`);
  const step = run.steps.find((s) => s.id === stepId);
  if (!step) throw new ChiefError(`没有这一步：${stepId}`);
  return { run, step };
}

/** 后台重跑：已在跑就只排队，否则起一个 drive（不等它跑完）。 */
function kick(home: string, live: LiveRun, runId: string): void {
  if (live.driving) return;
  void drive(home, live, runId)
    .catch((err) => { safeSink(live.emit)("chief_failed", { run_id: runId, error: err instanceof Error ? err.message : String(err) }); })
    .finally(() => { if (!live.driving && !live.queue.length) LIVE.delete(runId); });
}

export type ChiefControlState = "stopping" | "stopped" | "queued" | "redirecting" | "accepted" | "rejected" | "failed" | "idle";

/**
 * 停止：给 stepId 只停这一位；不给就整群停（没轮到的不再派，在跑的发取消信号）。
 * 幂等：已经结束的返回 idle。在跑的先回 stopping，底层停稳后推 chief_step_stopped。
 */
export function stopChiefRun(home: string, groups: GroupStore, runId: string, stepId: string | null, emit: ChiefEventSink = () => {}): { run: ChiefRun; state: ChiefControlState } {
  const run = getChiefRun(home, runId);
  if (!run) throw new ChiefError(`没有这个总指挥任务：${runId}`);
  const sink = safeSink(emit);
  const live = LIVE.get(runId);
  if (stepId) {
    const { step } = requireStep(home, runId, stepId);
    if (live && live.queue.includes(stepId)) {
      live.queue = live.queue.filter((x) => x !== stepId);
      const out = updateRun(home, runId, (r) => { const s = r.steps.find((x) => x.id === stepId)!; s.status = "stopped"; s.finished_at = now(); s.excerpt = "没跑到（已停止）"; });
      sink("chief_step_stopped", { run_id: runId, step_id: stepId, member: step.member });
      return { run: out, state: "stopped" };
    }
    const slot = live?.aborts.get(stepId);
    if (slot) {
      slot.reason = "stop";
      slot.ctrl.abort();
      sink("chief_step_stopping", { run_id: runId, step_id: stepId, member: step.member });
      return { run: getChiefRun(home, runId)!, state: "stopping" };
    }
    if (step.status === "running" || step.status === "pending") {
      // 进程重启后的遗留：账本说在跑，其实没人在跑——按已停止落账。
      const out = updateRun(home, runId, (r) => { const s = r.steps.find((x) => x.id === stepId)!; s.status = "stopped"; s.finished_at = now(); s.excerpt = "已停止"; });
      sink("chief_step_stopped", { run_id: runId, step_id: stepId, member: step.member });
      return { run: out, state: "stopped" };
    }
    return { run, state: "idle" };
  }
  if (!live || (!live.driving && !live.queue.length)) {
    if (run.status === "running") {
      const out = updateRun(home, runId, (r) => {
        r.status = "stopped";
        for (const s of r.steps) if (s.status === "running" || s.status === "pending") { s.status = "stopped"; s.finished_at = now(); s.excerpt = "已停止"; }
      });
      sink("chief_run_stopped", { run_id: runId });
      return { run: out, state: "stopped" };
    }
    return { run, state: "idle" };
  }
  live.stopAll = true;
  const skipped = live.queue.splice(0);
  if (skipped.length) {
    updateRun(home, runId, (r) => { for (const s of r.steps) if (skipped.includes(s.id)) { s.status = "stopped"; s.finished_at = now(); s.excerpt = "没跑到（已停止）"; } });
    for (const id of skipped) sink("chief_step_stopped", { run_id: runId, step_id: id, member: run.steps.find((s) => s.id === id)!.member });
  }
  for (const slot of live.aborts.values()) { slot.reason = "stop"; slot.ctrl.abort(); }
  sink("chief_run_stopping", { run_id: runId });
  void groups;
  return { run: getChiefRun(home, runId)!, state: "stopping" };
}

function cleanNote(text: unknown, what: string): string {
  const note = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!note) throw new ChiefError(`${what}不能为空`);
  if (note.length > MAX_NOTE_CHARS) throw new ChiefError(`${what}最长 ${MAX_NOTE_CHARS} 字`);
  return note;
}

/**
 * 改向：给某位成员补一句指令。在跑的掐掉这一轮、带着补充重派；没轮到的等轮到时带上；
 * 已结束（交回 / 失败 / 停止）的带着补充重派一次（交回待验收的作废，换新的 submission_id）。
 */
export function redirectChiefStep(home: string, groups: GroupStore, runId: string, stepId: string, text: unknown, emit: ChiefEventSink = () => {}): { run: ChiefRun; state: ChiefControlState } {
  const note = cleanNote(text, "补充指令");
  const { step } = requireStep(home, runId, stepId);
  const sink = safeSink(emit);
  if (step.review === "accepted") throw new ChiefConflictError("这一步已经验收通过，不能再改向");
  const live = liveFor(runId, groups, emit);
  updateRun(home, runId, (r) => { const s = r.steps.find((x) => x.id === stepId)!; s.note = note; });
  void groups.appendTranscript(getChiefRun(home, runId)!.room_id, [{ sender: "user", content: `@${step.member} 改向：${note}`, time: now() }]);
  const slot = live.aborts.get(stepId);
  if (slot) {
    slot.reason = "redirect";
    slot.ctrl.abort();
    sink("chief_step_redirecting", { run_id: runId, step_id: stepId, member: step.member, note });
    return { run: getChiefRun(home, runId)!, state: "redirecting" };
  }
  if (live.queue.includes(stepId)) {
    sink("chief_step_redirected", { run_id: runId, step_id: stepId, member: step.member, note });
    return { run: getChiefRun(home, runId)!, state: "queued" };
  }
  updateRun(home, runId, (r) => { const s = r.steps.find((x) => x.id === stepId)!; s.status = "pending"; s.review = null; s.submission_id = null; });
  live.queue.push(stepId);
  sink("chief_step_redirected", { run_id: runId, step_id: stepId, member: step.member, note });
  kick(home, live, runId);
  return { run: getChiefRun(home, runId)!, state: "queued" };
}

/**
 * 验收：accept=true 通过；false 打回（带说明重做，到上限记失败）。
 * 必须带当前 submission_id（防止拿旧结果验收）；只有“交回待验收”的步骤能验收。
 */
export function reviewChiefStep(
  home: string, groups: GroupStore, runId: string, stepId: string,
  input: { accept: unknown; submission_id: unknown; note?: unknown },
  emit: ChiefEventSink = () => {},
): { run: ChiefRun; state: ChiefControlState } {
  if (typeof input.accept !== "boolean") throw new ChiefError("accept 要是 true 或 false");
  const { run, step } = requireStep(home, runId, stepId);
  const sink = safeSink(emit);
  if (step.status !== "done" || step.review !== "pending") throw new ChiefConflictError("这一步现在没有待验收的交回");
  if (String(input.submission_id ?? "") !== step.submission_id) throw new ChiefConflictError("交回已经更新，请刷新后再验收");
  const member = run.members.find((m) => m.id === step.member)!;
  if (input.accept) {
    const out = updateRun(home, runId, (r) => { const s = r.steps.find((x) => x.id === stepId)!; s.review = "accepted"; });
    void recordChiefWinAsync(home, step.member, run.task, step.excerpt ?? "").catch(() => {});
    void groups.appendTranscript(run.room_id, [{ sender: "chief", content: `验收通过：@${step.member}（${member.name}）这一块收下了。`, time: now() }]);
    sink("chief_step_accepted", { run_id: runId, step_id: stepId, member: step.member });
    return { run: out, state: "accepted" };
  }
  const reason = input.note === undefined || input.note === null || String(input.note).trim() === "" ? "没达到要求，请对照分工重做" : cleanNote(input.note, "打回说明");
  const revisions = (step.revisions ?? 0) + 1;
  void recordChiefReflectionAsync(home, step.member, run.task, reason).catch(() => {});
  if (revisions > CHIEF_MAX_REVISIONS) {
    const out = updateRun(home, runId, (r) => {
      const s = r.steps.find((x) => x.id === stepId)!;
      s.revisions = revisions; s.review = "rejected"; s.status = "failed"; s.excerpt = `打回 ${CHIEF_MAX_REVISIONS} 次仍未通过`;
      const sum = summaryOf(r); r.summary = { title: sum.title, lines: sum.lines, checks: summaryChecks(r) }; r.status = sum.okCount === sum.lines.length ? "done" : "failed";
    });
    void groups.appendTranscript(run.room_id, [{ sender: "chief", content: `@${step.member} 打回 ${CHIEF_MAX_REVISIONS} 次仍未通过，这一块记为失败。`, time: now() }]);
    sink("chief_step_rejected", { run_id: runId, step_id: stepId, member: step.member, final: true });
    return { run: out, state: "failed" };
  }
  const live = liveFor(runId, groups, emit);
  updateRun(home, runId, (r) => {
    const s = r.steps.find((x) => x.id === stepId)!;
    s.revisions = revisions; s.review = "rejected"; s.note = `打回重做（第 ${revisions} 次）：${reason}`; s.status = "pending"; s.submission_id = null;
  });
  void groups.appendTranscript(run.room_id, [{ sender: "user", content: `@${step.member} 打回重做：${reason}`, time: now() }]);
  live.queue.push(stepId);
  sink("chief_step_rejected", { run_id: runId, step_id: stepId, member: step.member, revisions });
  kick(home, live, runId);
  return { run: getChiefRun(home, runId)!, state: "rejected" };
}

/** 测试 / 网关关停用：这个任务此刻是否还有人在跑。 */
export function chiefRunLive(runId: string): boolean {
  const live = LIVE.get(runId);
  return Boolean(live && (live.driving || live.queue.length || live.aborts.size));
}

//---------------------------------------------------------------- 群事件 ---第 85 批：GroupEvent/GroupEventHub 已抽到零 import 叶子src/groupEvents.ts，本模块文件头再导出，旧导入路径不变。
