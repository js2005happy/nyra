//src/chiefGroup.ts — 总指挥 + 群聊（第 1 阶段，见 docs/chief.md）。手机上一句话交给总指挥 → 出一张方案卡（成员 + 分工 + 权限）→ 用户增删成员、确认 → 建群（群聊成员只读）→总指挥按成员逐个分派（在群里 @成员）→ 成员交回 → 总指挥汇总。代码标识沿用 chief（界面统一叫“总指挥”）。第 1 阶段的边界（都写进文档，不假装做了）：- 成员权限只有“只读”：群聊建群时本来就只许 readonly（src/groups.ts），这里不放开；  “写入前先问 / 完全访问”、群内审批、验收打回、停止与改向属于第 2 阶段，不做也不在界面上出现。- 方案是确定性的：不调模型配人。候选成员 = 用户已建的团队成员（Soul + Charter，分工取 Charter 的 own）  + 群聊默认成员（src/groups.ts DEFAULT_BOTS，分工取 role）；默认勾选团队成员，没有团队时勾 3 个默认成员。- 分派是顺序的：一次只让一个成员回答（GroupStore.runOneBot），上一步出错不影响下一步，最后汇总写明谁没交回。- 汇总不编结论：每位成员一行，取他交回内容的第一句；没交回的写“没交回”。账本：~/.nyra/chief-runs.json（原子写 0600）；群消息本身仍在群聊目录（src/groups.ts）。同步契约（第 83 批复核登记）：gateway 对本模块保持静态 import——sessionsView() 同步读 listChiefRuns（带符号链接拒绝与损坏备份副作用，不可内联复制）、groupEvents 字段初始化 new GroupEventHub。chief 路由虽可动态载，静态边因这两处拆不掉；单抽 GroupEventHub叶子零闭包收益。第 84 批双轨：新增 listChiefRunsAsync / getChiefRunAsync，副作用口径与同步版逐条对齐（符号链接拒绝抛 ChiefError、损坏先备份.corrupt-<时间戳> 再回空账本）；gateway async 调用方已切sessionsViewAsync 与各 chief 路由，同步面只剩公开 API 兼容。第 85 批：GroupEventHub 抽到零 import 叶子 src/groupEvents.ts（本模块再导出，旧导入路径不变），gateway 字段初始化不再因它同步拉本模块；chiefCandidates/proposeChiefGroup/createChiefGroup加 async 等价面（建群走 groups.createAsync、账本走 async 读写），runChiefGroup 内部账本读写切 async。第 86 批：team/soul 补 async 读面（loadTeamStoreAsync/listTeamsAsync/getTeamAsync、loadSoulAsync/soulExistsAsync），chiefCandidatesAsync/proposeChiefGroupAsync/createChiefGroupAsync全链 async，不再回落同步读；同步三件登记 @deprecated 保留兼容（生产 gateway 已全切 async，真拆前须确认无外部同步调用方）。
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { renameRetrySync, renameRetryAsync } from "./leafLock.ts";
import { copyCorruptIfUnchangedAsync, copyCorruptIfUnchangedSync, fileFingerprintAsync, fileFingerprintSync } from "./corruptBackup.ts";
import { lstat, mkdir, open, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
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
/** 第 1 阶段唯一的成员权限。 */
export const CHIEF_PERMISSION = "readonly" as const;
const MAX_TASK_CHARS = 2000;
const MAX_RUNS_KEPT = 200;
const EXCERPT_CHARS = 120;

export class ChiefError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChiefError";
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

export type ChiefStepStatus = "pending" | "running" | "done" | "failed";
export interface ChiefStep {
  id: string;
  member: string;
  title: string;
  status: ChiefStepStatus;
  started_at: string | null;
  finished_at: string | null;
  /** 成员交回内容的第一句（≤120 字）；失败时是错误说明。 */
  excerpt: string | null;
}

export type ChiefRunStatus = "running" | "done" | "failed";
export interface ChiefRun {
  id: string;
  room_id: string;
  title: string;
  task: string;
  team_id: string | null;
  members: { id: string; name: string; role: string; mascot: string; permission: typeof CHIEF_PERMISSION }[];
  steps: ChiefStep[];
  status: ChiefRunStatus;
  summary: { title: string; lines: { member: string; text: string; ok: boolean }[] } | null;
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

export function dispatchText(member: { id: string; role: string }, task: string): string {
  return `@${member.id} 你负责：${member.role}。整件事是：${task}\n这一阶段群成员都是只读：只看、只分析，不改文件、不跑会改东西的命令。做完把结果交回给我，第一句写结论。`;
}

export interface CreateChiefGroupInput {
  task: unknown;
  members: unknown;
  team?: string | null;
  title?: unknown;
}

type PreparedChiefGroup = {
  task: string; title: string; team: Team | null; chosen: ChiefCandidate[]; bots: BotConfig[]; roomId: string;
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
  const bots: BotConfig[] = chosen.map((c) => {
    const def = DEFAULT_BOTS.find((b) => b.id === c.id);
    return {
      id: c.id,
      name: c.name,
      role: c.role,
      instructions: def?.instructions ?? "按你的分工独立完成，交回时第一句写结论；只读，不改文件。",
      mode: CHIEF_PERMISSION,
    };
  });
  const roomId = `chief-${randomBytes(4).toString("hex")}`;
  return { task, title, team, chosen, bots, roomId };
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
    members: prep.chosen.map((c) => ({ id: c.id, name: c.name, role: c.role, mascot: c.mascot, permission: CHIEF_PERMISSION })),
    steps: prep.chosen.map((c) => ({
      id: `cs_${randomBytes(4).toString("hex")}`,
      member: c.id,
      title: c.role,
      status: "pending" as ChiefStepStatus,
      started_at: null,
      finished_at: null,
      excerpt: null,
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
  const room = groups.create(prep.roomId, prep.title, prep.bots);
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
  const room = await groups.createAsync(prep.roomId, prep.title, prep.bots);
  const run = buildChiefRun(prep);
  const store = await loadStoreAsync(home);
  store.runs.push(run);
  await saveStoreAsync(home, store);
  return { run, room };
}

export type ChiefEventSink = (type: string, data: Record<string, unknown>) => void;

/**
 * 跑一次总指挥分派：先在群里发分派总览，再逐个 @成员 让他回答（一次一个），记交回，最后汇总。
 * 每一步都写账本并发事件（网关转成群事件流）。出错的成员记 failed，不影响后面的人。
 */
export async function runChiefGroup(home: string, groups: GroupStore, runId: string, emit: ChiefEventSink = () => {}): Promise<ChiefRun> {
  const run = await getChiefRunAsync(home, runId);
  if (!run) throw new ChiefError(`没有这个总指挥任务：${runId}`);
  const safeEmit: ChiefEventSink = (t, d) => { try { emit(t, d); } catch { /* 观察器故障不影响分派 */ } };
  try {
    const overview = `分成 ${run.steps.length} 步，每位成员一步，做完交回给我，我汇总后给你：\n` +
      run.steps.map((s, i) => `${i + 1}. @${s.member} ${s.title}`).join("\n");
    await groups.appendTranscript(run.room_id, [{ sender: "chief", content: overview, time: now() }]);
    safeEmit("chief_dispatched", { run_id: run.id, steps: run.steps.map((s) => ({ id: s.id, member: s.member, title: s.title })) });
    for (const step of run.steps) {
      const member = run.members.find((m) => m.id === step.member)!;
      await updateRunAsync(home, run.id, (r) => {
        const s = r.steps.find((x) => x.id === step.id)!;
        s.status = "running";
        s.started_at = now();
      });
      await groups.appendTranscript(run.room_id, [{ sender: "chief", content: dispatchText(member, run.task), time: now() }]);
      safeEmit("chief_step_started", { run_id: run.id, step_id: step.id, member: step.member });
      let entry: RoomMessage;
      try {
        entry = await groups.runOneBot(run.room_id, step.member);
      } catch (err) {
        entry = { sender: step.member, content: `机器人执行失败：${err instanceof Error ? err.message : String(err)}`, time: now(), error: true };
      }
      const ok = !entry.error && Boolean(String(entry.content ?? "").trim());
      await updateRunAsync(home, run.id, (r) => {
        const s = r.steps.find((x) => x.id === step.id)!;
        s.status = ok ? "done" : "failed";
        s.finished_at = now();
        s.excerpt = excerptOf(entry.content);
      });
      safeEmit(ok ? "chief_step_returned" : "chief_step_failed", { run_id: run.id, step_id: step.id, member: step.member, excerpt: excerptOf(entry.content) });
    }
    const done = (await getChiefRunAsync(home, run.id))!;
    const lines = done.steps.map((s) => {
      return { member: s.member, ok: s.status === "done", text: s.status === "done" ? (s.excerpt ?? "") : `没交回（${s.excerpt ?? "出错了"}）` };
    });
    const okCount = lines.filter((l) => l.ok).length;
    const summaryTitle = okCount === lines.length ? `${done.title}：${lines.length} 块都交回了` : `${done.title}：交回 ${okCount} / ${lines.length}`;
    const summaryText = `汇总：${summaryTitle}\n` + lines.map((l) => `- ${done.members.find((m) => m.id === l.member)!.name}：${l.text}`).join("\n");
    await groups.appendTranscript(run.room_id, [{ sender: "chief", content: summaryText, time: now() }]);
    const final = await updateRunAsync(home, run.id, (r) => {
      r.summary = { title: summaryTitle, lines };
      r.status = okCount === lines.length ? "done" : "failed";
    });
    safeEmit("chief_summary", { run_id: run.id, status: final.status, title: summaryTitle, returned: okCount, total: lines.length });
    return final;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const failed = await updateRunAsync(home, run.id, (r) => {
      r.status = "failed";
      r.error = message.slice(0, 300);
      for (const s of r.steps) if (s.status === "running" || s.status === "pending") { s.status = "failed"; s.finished_at = now(); s.excerpt = s.excerpt ?? "没跑到"; }
    });
    safeEmit("chief_failed", { run_id: run.id, error: failed.error });
    return failed;
  }
}

//---------------------------------------------------------------- 群事件 ---第 85 批：GroupEvent/GroupEventHub 已抽到零 import 叶子src/groupEvents.ts，本模块文件头再导出，旧导入路径不变。
