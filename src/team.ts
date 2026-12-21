// src/team.ts — GROK 批（新缺口 52 常驻参谋长 + GROK-2/3/4）：常驻角色化团队的最小落地。报告（workspace/research_notes/nyra-hermes-subagents-grokbot-team-20261121.md§3.3）要的四件东西，只借机制、不搬文字与叫法：  GROK-2 Charter 角色契约（Soul 里，见 soul.ts 的 SoulCharter）：负责    什么（Own）、信息来源（Sources）、输出格式（Output）、审批门    （Approval）、停下条件（Stop），与 Tenet 并列；建 agent 接单须有    完整 Charter（requireCharter），交付配 verifier 抽查    （verifyCharterCompliance）。  GROK-4 文件交接（inb
// ox / outbox / changelog）：团队成员之间用约定    结构交接，不靠聊天记录复制粘贴；交接目录落在各 agent 自己的电脑    workspace 内（缺口 42 一 Bot 一台电脑），绝不为“方便”退回共享    一台电脑。（实现第 77 批迁 teamHandover.ts，本文件只动态 import。）  GROK-1 常驻参谋长 1+N 星型枢纽（新缺口 52）：一个常驻 primary agent    （Soul 身份“参谋长”）独占入口，只拆解、分派、汇总，不写业务代码；    下游专职 agent 各做执行，只回简报；下游之间不直接互发指令，只通过    参谋长或 beads 交接。  GROK-3 外发审批门进团队模式（接线活，不是新建）：团队模式下，任何    子代理 / 下游 Bot 的对外通信、采购、删除、发布，一律回主 agent / 
//    人批，不由子代理自批；审批卡上写清“谁替谁申请、为什么”。诚实边界（已写进 docs/team.md）：  - 参谋长是单点瓶颈与单点故障：拆错了全队白跑；只收摘要不收全文，    上下文本身会成为瓶颈；参谋长自己同样受分层每日上限约束（接单前先过    checkAutoAllowed，触顶不接单）。  - Charter 写得再好模型也可能不遵守：抽查是确定性启发式检查（只核    说法不验语义），内容对错仍由 verifier + 人批负责；不要拿“有合同”    当“守合同”。  - 文件交接不管内容对错；交接包只含小文本文件的原文（≤ 8 KiB、最多    5 个），大文件与二进制只记指纹、不复制内容。  - 团队审批门只拦“对外动作”（业务动作映射 + 对外工具表），不拦本地    读写与 shell；门本身不判断对错，只拦住等人看。  - 真实多 agent 场景只在
// 假 provider 上验过；模型调用的取消已接通    （可靠性打磨第 1 项第一批：/stop、超时、预算触顶都发取消信号，    见 docs/cancellation.md）；Windows/macOS 真机未验证。存储口径（与本仓其他账本一致）：团队账本 ~/.nyra/teams.json 原子写0600、损坏先备份再抛错；交接包落在各 agent 电脑 workspace 的handover/ 下（inbox/outbox/changelog.md）；审计进 team-audit.jsonl。事件只记元数据（id 与 12 位指纹），不记任务正文、不记绝对路径。
import {
  existsSync, mkdirSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { renameRetrySync, renameRetryAsync } from "./leafLock.ts";
import {
  access as accessAsync, mkdir as mkdirAsync, readFile as readFileAsync, rm as rmAsync, writeFile as writeFileAsync,
} from "node:fs/promises";
import { join, basename } from "node:path";
import { randomBytes } from "node:crypto";
import { scheduleCoalescedFsync, scheduleCoalescedFsyncAsync } from "./fsyncCoalesce.ts";
import { warnAuditWriteFailure } from "./auditWarn.ts";
import { appendLedgerLine, appendLedgerLineAsync } from "./resourceLimits.ts";
import {
  loadSoul, soulExists, loadSoulAsync, soulExistsAsync, validateSoulAgentId, charterComplete, validateCharter,
  SOUL_AGENT_ID_RE, type SoulCharter,
} from "./soul.ts";
import { checkAutoAllowed, checkAutoAllowedAsync } from "./governance.ts";
import { businessActionForTool, BUSINESS_ACTION_LABELS } from "./businessRedlines.ts";
import { resolveNyraHome } from "./memory.ts";
import { listWriteLeasesAsync, normalizeGateFile, releaseWriteLeaseAsync, transferWriteLeaseAsync } from "./writeGate.ts";
import { fileFingerprintAsync, fileFingerprintSync, renameCorruptIfUnchangedAsync, renameCorruptIfUnchangedSync } from "./corruptBackup.ts";

export class TeamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TeamError";
  }
}

export const TEAMS_FILE = "teams.json";
export const TEAM_AUDIT_FILE = "team-audit.jsonl";
export const TEAM_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9 _-]{0,47}$/;
export const TEAM_ID_RE = /^team_[0-9a-f]{12}$/;
export const TEAM_MAX_MEMBERS = 8;

export type TeamStatus = "active" | "dissolved";

export interface Team {
  /** 稳定 id：`team_` + 12 位十六进制。 */
  id: string;
  /** 团队名（同一时间只一个同名 active 团队）。 */
  name: string;
  /** 参谋长（Soul 身份，独占入口，只拆解、分派、汇总，不写业务代码）。 */
  chief: string;
  /** 下游专职 agent（Soul 身份，各做执行）。 */
  members: string[];
  created_at: string;
  /** 建团队的人（终端操作记 "cli"，程序调用方可传调用方）。 */
  created_by: string;
  status: TeamStatus;
}

export interface TeamStore {
  version: 1;
  teams: Team[];
}

export function teamsPath(home: string): string {
  return join(resolveNyraHome(home), TEAMS_FILE);
}

export function newTeamId(): string {
  return `team_${randomBytes(6).toString("hex")}`;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function parseTeam(raw: unknown): Team {
  if (!isRecord(raw)) throw new TeamError("团队记录不是一个对象");
  if (typeof raw["id"] !== "string" || !TEAM_ID_RE.test(raw["id"])) throw new TeamError("团队 id 格式不对");
  if (typeof raw["name"] !== "string" || !TEAM_NAME_RE.test(raw["name"])) throw new TeamError("团队名只认字母数字开头、最长 48 字（字母、数字、空格、下划线、连字符）");
  if (typeof raw["chief"] !== "string" || !SOUL_AGENT_ID_RE.test(raw["chief"])) throw new TeamError("参谋长的 agent 名格式不对");
  if (!Array.isArray(raw["members"]) || raw["members"].some((m) => typeof m !== "string" || !SOUL_AGENT_ID_RE.test(m))) {
    throw new TeamError("团队成员名单格式不对");
  }
  if (raw["status"] !== "active" && raw["status"] !== "dissolved") throw new TeamError("团队状态只认 active / dissolved");
  return {
    id: raw["id"],
    name: raw["name"],
    chief: raw["chief"],
    members: [...(raw["members"] as string[])],
    created_at: typeof raw["created_at"] === "string" ? raw["created_at"] : "",
    created_by: typeof raw["created_by"] === "string" ? raw["created_by"] : "",
    status: raw["status"],
  };
}

/**
 * 读团队账本；不存在返回空账本；损坏先备份再抛错（不静默重建）。
 * @deprecated 第 86 批登记：async 路径改用 loadTeamStoreAsync；
 * 同步版保留给同步调用方（cli/bot/writeGate 等同步面）。
 */
export function loadTeamStore(home: string): TeamStore {
  const path = teamsPath(home);
  const fp = fileFingerprintSync(path);
  if (!existsSync(path)) return { version: 1, teams: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch (err: unknown) {
    const backup = `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    try { renameCorruptIfUnchangedSync(path, backup, fp); } catch { /* ignore */ }
    throw new TeamError(`团队账本损坏，已备份到 ${basename(backup)}，请检查后再试：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isRecord(parsed) || parsed["version"] !== 1 || !Array.isArray(parsed["teams"])) {
    const backup = `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    try { renameCorruptIfUnchangedSync(path, backup, fp); } catch { /* ignore */ }
    throw new TeamError(`团队账本结构不对，已备份到 ${basename(backup)}`);
  }
  return { version: 1, teams: (parsed["teams"] as unknown[]).map(parseTeam) };
}

/**
 * loadTeamStore 的 async 等价（第 86 批，chief 候选生产路径用）：
 * 不存在返回空账本；损坏（读失败/JSON 解析失败/结构不对）先备份
 * .corrupt-<时间戳> 再抛错，错误文案与同步版逐字一致，不静默重建。
 */
export async function loadTeamStoreAsync(home: string): Promise<TeamStore> {
  const path = teamsPath(home);
  const fp = await fileFingerprintAsync(path);
  try {
    await accessAsync(path);
  } catch {
    return { version: 1, teams: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFileAsync(path, "utf-8"));
  } catch (err: unknown) {
    const backup = `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    try { await renameCorruptIfUnchangedAsync(path, backup, fp); } catch { /* ignore */ }
    throw new TeamError(`团队账本损坏，已备份到 ${basename(backup)}，请检查后再试：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isRecord(parsed) || parsed["version"] !== 1 || !Array.isArray(parsed["teams"])) {
    const backup = `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    try { await renameCorruptIfUnchangedAsync(path, backup, fp); } catch { /* ignore */ }
    throw new TeamError(`团队账本结构不对，已备份到 ${basename(backup)}`);
  }
  return { version: 1, teams: (parsed["teams"] as unknown[]).map(parseTeam) };
}

/**
 * 原子写团队账本（同目录 tmp 0600 + rename；损坏先备份再抛错在 load 里）。
 * @deprecated 第 89 批登记：async 路径改用 saveTeamStoreAsync；
 * 同步版只剩同步定义内部互调（create/add/remove/dissolve 同步版）。
 */
export function saveTeamStore(home: string, store: TeamStore): void {
  const dir = resolveNyraHome(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = teamsPath(home);
  const data = JSON.stringify(store, null, 2) + "\n";
  const tmp = join(dir, `.teams.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  writeFileSync(tmp, data, { mode: 0o600 });
  try {
    renameRetrySync(tmp, path);
  } catch (err: unknown) {
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

/**
 * saveTeamStore 的 async 等价（第 89 批，88 批残余收口）：同目录
 * tmp 0600 + rename 原子写、失败清 tmp 后原样抛错，口径与同步版
 * 逐字一致；账本仍无锁（与 groups createAsync 同款登记：并发写
 * 靠调用方串行）。create/add/remove/dissolve 的 async 双生改走
 * 本函数，不再同步落盘。
 */
export async function saveTeamStoreAsync(home: string, store: TeamStore): Promise<void> {
  const dir = resolveNyraHome(home);
  await mkdirAsync(dir, { recursive: true, mode: 0o700 });
  const path = teamsPath(home);
  const data = JSON.stringify(store, null, 2) + "\n";
  const tmp = join(dir, `.teams.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  await writeFileAsync(tmp, data, { mode: 0o600 });
  try {
    await renameRetryAsync(tmp, path);
  } catch (err: unknown) {
    try { await rmAsync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

/** 团队审计账本路径与行格式（同步/async 双生共用，只记元数据与 id）。 */
function teamAuditPath(home: string): string {
  return join(resolveNyraHome(home), TEAM_AUDIT_FILE);
}

function teamAuditLine(entry: Record<string, unknown>): string {
  return JSON.stringify({ at: new Date().toISOString(), ...entry });
}

/**
 * 团队审计行（只记元数据与 id，不记任务正文、不记绝对路径）。
 * 第 89 批登记时 appendLedgerLine（分段轮转）无 async 原语，
 * 89 批账本层已补 appendLedgerLineAsync；第 90 批补 async 双生，
 * async 调用方切走，同步版保留给同步定义内部互调与同步调用方。
 */
export function appendTeamAudit(home: string, entry: Record<string, unknown>): void {
  // 第 44 批：审计写失败 stderr 警告、不抛错（与 appendPeerAudit 同款）。
  try {
    mkdirSync(resolveNyraHome(home), { recursive: true, mode: 0o700 });
    appendLedgerLine(teamAuditPath(home), teamAuditLine(entry)); // 第 56 批：分段轮转，只分段不删行
    scheduleCoalescedFsync(teamAuditPath(home));
  } catch (err) {
    warnAuditWriteFailure(TEAM_AUDIT_FILE, err);
  }
}

/**
 * appendTeamAudit 的 async 等价（第 90 批）：建目录与分段轮转追加
 * 走 fs/promises 真 async IO；行格式、fsync 合并（第 94 批起 Async
 * 登记/刷盘，不 await、失败 stderr 明示）、写失败 stderr
 * 警告不抛错的口径与同步版逐字一致。
 */
export async function appendTeamAuditAsync(home: string, entry: Record<string, unknown>): Promise<void> {
  try {
    await mkdirAsync(resolveNyraHome(home), { recursive: true, mode: 0o700 });
    await appendLedgerLineAsync(teamAuditPath(home), teamAuditLine(entry)); // 第 56 批：分段轮转，只分段不删行
    void scheduleCoalescedFsyncAsync(teamAuditPath(home));
  } catch (err) {
    warnAuditWriteFailure(TEAM_AUDIT_FILE, err);
  }
}

// ---- GROK-2：Charter 门——接单须有完整 Charter ----

/**
 * 接单门：该 agent 必须有 Soul 文件且 Charter 五项齐全有效，否则拒绝接单。
 * 参谋长与每个成员建团队、加成员、接分派时都要过这道门（delegateDetailed
 * 里分派时再验一次，纵深防御）。没有 Soul = 没身份，没 Charter = 没合同，
 * 都不接单——不静默放行。
 * @deprecated 第 89 批登记：async 路径改用 requireCharterAsync；
 * 同步版只剩同步定义互调与 BotRunner 构造器一处同步调用。
 */
export function requireCharter(home: string, agent: string, what: string): SoulCharter {
  validateSoulAgentId(agent);
  if (!soulExists(home, agent)) {
    throw new TeamError(`${what}：${agent} 还没有 Soul（先跑 nyra soul init ${agent}，再写 Charter）`);
  }
  const soul = loadSoul(home, agent);
  if (!soul.charter || !charterComplete(soul)) {
    throw new TeamError(`${what}：${agent} 的角色契约（Charter）不完整（先跑 nyra soul charter set ${agent} 写一份五项齐全的契约）`);
  }
  return soul.charter;
}

/** requireCharter 的 async 等价（第 86 批）：拒绝文案与 fail-closed 口径逐字一致。 */
export async function requireCharterAsync(home: string, agent: string, what: string): Promise<SoulCharter> {
  validateSoulAgentId(agent);
  if (!(await soulExistsAsync(home, agent))) {
    throw new TeamError(`${what}：${agent} 还没有 Soul（先跑 nyra soul init ${agent}，再写 Charter）`);
  }
  const soul = await loadSoulAsync(home, agent);
  if (!soul.charter || !charterComplete(soul)) {
    throw new TeamError(`${what}：${agent} 的角色契约（Charter）不完整（先跑 nyra soul charter set ${agent} 写一份五项齐全的契约）`);
  }
  return soul.charter;
}

// ---- GROK-1：团队账本 ----

export interface CreateTeamInput {
  name: string;
  chief: string;
  members: string[];
  by?: string;
}

/**
 * 建团队：参谋长与每个成员都要有 Soul + 完整 Charter；成员 1–8 个；参谋长不能同时是成员；同名 active 团队不能重复。
 * @deprecated 第 89 批登记：async 路径改用 createTeamAsync；同步版
 * 生产调用方已清零，只剩同步定义内部互调，保留作公开兼容面。
 */
export function createTeam(home: string, input: CreateTeamInput): Team {
  const name = input.name.trim();
  if (!TEAM_NAME_RE.test(name)) throw new TeamError("团队名只认字母数字开头、最长 48 字（字母、数字、空格、下划线、连字符）");
  validateSoulAgentId(input.chief);
  const members = [...new Set(input.members.map((m) => m.trim()))].filter(Boolean);
  if (!members.length) throw new TeamError("团队至少要有一个下游成员（参谋长只拆解、分派、汇总，不写业务代码）");
  if (members.length > TEAM_MAX_MEMBERS) throw new TeamError(`团队成员最多 ${TEAM_MAX_MEMBERS} 个（参谋长只收摘要，成员再多上下文就装不下了）`);
  if (members.includes(input.chief)) throw new TeamError("参谋长不能同时是自己的下游成员");
  for (const m of members) validateSoulAgentId(m);
  // 接单门：参谋长与每个成员都要有完整 Charter。
  requireCharter(home, input.chief, "建团队");
  for (const m of members) requireCharter(home, m, "建团队");
  const store = loadTeamStore(home);
  if (store.teams.some((t) => t.status === "active" && t.name === name)) {
    throw new TeamError(`已有同名 active 团队 ${name}（先解散它，或换个名字）`);
  }
  const team: Team = {
    id: newTeamId(),
    name,
    chief: input.chief,
    members,
    created_at: new Date().toISOString(),
    created_by: input.by ?? "cli",
    status: "active",
  };
  store.teams.push(team);
  saveTeamStore(home, store);
  appendTeamAudit(home, { kind: "created", team_id: team.id, name, chief: team.chief, members: team.members });
  return team;
}

/**
 * createTeam 的 async 等价（第 88 批，handleTeam 用）：Charter 门与
 * 账本读走 async 面，校验顺序/文案/fail-closed 口径与同步版逐字一致；
 * 落盘走 saveTeamStoreAsync 原子写（第 89 批；账本无锁，与 groups createAsync
 * 同款登记：并发建同名团队靠调用方串行，CLI 单进程天然串行）。
 */
export async function createTeamAsync(home: string, input: CreateTeamInput): Promise<Team> {
  const name = input.name.trim();
  if (!TEAM_NAME_RE.test(name)) throw new TeamError("团队名只认字母数字开头、最长 48 字（字母、数字、空格、下划线、连字符）");
  validateSoulAgentId(input.chief);
  const members = [...new Set(input.members.map((m) => m.trim()))].filter(Boolean);
  if (!members.length) throw new TeamError("团队至少要有一个下游成员（参谋长只拆解、分派、汇总，不写业务代码）");
  if (members.length > TEAM_MAX_MEMBERS) throw new TeamError(`团队成员最多 ${TEAM_MAX_MEMBERS} 个（参谋长只收摘要，成员再多上下文就装不下了）`);
  if (members.includes(input.chief)) throw new TeamError("参谋长不能同时是自己的下游成员");
  for (const m of members) validateSoulAgentId(m);
  await requireCharterAsync(home, input.chief, "建团队");
  for (const m of members) await requireCharterAsync(home, m, "建团队");
  const store = await loadTeamStoreAsync(home);
  if (store.teams.some((t) => t.status === "active" && t.name === name)) {
    throw new TeamError(`已有同名 active 团队 ${name}（先解散它，或换个名字）`);
  }
  const team: Team = {
    id: newTeamId(),
    name,
    chief: input.chief,
    members,
    created_at: new Date().toISOString(),
    created_by: input.by ?? "cli",
    status: "active",
  };
  store.teams.push(team);
  await saveTeamStoreAsync(home, store);
  await appendTeamAuditAsync(home, { kind: "created", team_id: team.id, name, chief: team.chief, members: team.members });
  return team;
}

/**
 * 列出团队（默认只列 active；all=true 时把已解散的也列出来）。
 * @deprecated 第 86 批登记：async 路径改用 listTeamsAsync。
 */
export function listTeams(home: string, all = false): Team[] {
  const store = loadTeamStore(home);
  return store.teams.filter((t) => all || t.status === "active");
}

/** listTeams 的 async 等价（第 86 批，同过滤口径）。 */
export async function listTeamsAsync(home: string, all = false): Promise<Team[]> {
  const store = await loadTeamStoreAsync(home);
  return store.teams.filter((t) => all || t.status === "active");
}

/**
 * 按 id 或名字找团队；找不到返回 null（调用方决定报错文案）。
 * @deprecated 第 86 批登记：async 路径改用 getTeamAsync。
 */
export function getTeam(home: string, idOrName: string): Team | null {
  const store = loadTeamStore(home);
  return store.teams.find((t) => t.id === idOrName || t.name === idOrName) ?? null;
}

/** getTeam 的 async 等价（第 86 批，找不到同样回 null）。 */
export async function getTeamAsync(home: string, idOrName: string): Promise<Team | null> {
  const store = await loadTeamStoreAsync(home);
  return store.teams.find((t) => t.id === idOrName || t.name === idOrName) ?? null;
}

/**
 * 加成员：须是 active 团队、新成员须有完整 Charter、不能重复、不能加参谋长、总数不超 8 个。
 * @deprecated 第 89 批登记：async 路径改用 addTeamMemberAsync；同步版保留作公开兼容面。
 */
export function addTeamMember(home: string, idOrName: string, agent: string): Team {
  validateSoulAgentId(agent);
  const store = loadTeamStore(home);
  const team = store.teams.find((t) => t.id === idOrName || t.name === idOrName);
  if (!team) throw new TeamError(`找不到团队 ${idOrName}`);
  if (team.status !== "active") throw new TeamError(`团队 ${team.name} 已解散，不能加成员`);
  if (agent === team.chief) throw new TeamError("参谋长不能同时是自己的下游成员");
  if (team.members.includes(agent)) throw new TeamError(`${agent} 已经是团队 ${team.name} 的成员`);
  if (team.members.length >= TEAM_MAX_MEMBERS) throw new TeamError(`团队成员最多 ${TEAM_MAX_MEMBERS} 个`);
  requireCharter(home, agent, "加成员");
  team.members.push(agent);
  saveTeamStore(home, store);
  appendTeamAudit(home, { kind: "member_added", team_id: team.id, agent });
  return team;
}

/**
 * 移除成员：须是 active 团队；成员不能减到 0（参谋长一个人成不了团队）。
 * @deprecated 第 89 批登记：async 路径改用 removeTeamMemberAsync；同步版保留作公开兼容面。
 */
export function removeTeamMember(home: string, idOrName: string, agent: string): Team {
  const store = loadTeamStore(home);
  const team = store.teams.find((t) => t.id === idOrName || t.name === idOrName);
  if (!team) throw new TeamError(`找不到团队 ${idOrName}`);
  if (team.status !== "active") throw new TeamError(`团队 ${team.name} 已解散`);
  const idx = team.members.indexOf(agent);
  if (idx < 0) throw new TeamError(`${agent} 不是团队 ${team.name} 的成员`);
  if (team.members.length <= 1) throw new TeamError("团队至少要留一个成员（参谋长一个人成不了团队，想散伙用 nyra team dissolve）");
  team.members.splice(idx, 1);
  saveTeamStore(home, store);
  appendTeamAudit(home, { kind: "member_removed", team_id: team.id, agent });
  return team;
}

/**
 * 解散团队（终态，不可恢复；已解散的再解散直接返回，不重复记账）。
 * @deprecated 第 89 批登记：async 路径改用 dissolveTeamAsync；同步版保留作公开兼容面。
 */
export function dissolveTeam(home: string, idOrName: string): Team {
  const store = loadTeamStore(home);
  const team = store.teams.find((t) => t.id === idOrName || t.name === idOrName);
  if (!team) throw new TeamError(`找不到团队 ${idOrName}`);
  if (team.status === "dissolved") return team;
  team.status = "dissolved";
  saveTeamStore(home, store);
  appendTeamAudit(home, { kind: "dissolved", team_id: team.id, name: team.name });
  return team;
}

/** addTeamMember 的 async 等价（第 88 批）：校验顺序/文案与同步版逐字一致，落盘口径同 createTeamAsync。 */
export async function addTeamMemberAsync(home: string, idOrName: string, agent: string): Promise<Team> {
  validateSoulAgentId(agent);
  const store = await loadTeamStoreAsync(home);
  const team = store.teams.find((t) => t.id === idOrName || t.name === idOrName);
  if (!team) throw new TeamError(`找不到团队 ${idOrName}`);
  if (team.status !== "active") throw new TeamError(`团队 ${team.name} 已解散，不能加成员`);
  if (agent === team.chief) throw new TeamError("参谋长不能同时是自己的下游成员");
  if (team.members.includes(agent)) throw new TeamError(`${agent} 已经是团队 ${team.name} 的成员`);
  if (team.members.length >= TEAM_MAX_MEMBERS) throw new TeamError(`团队成员最多 ${TEAM_MAX_MEMBERS} 个`);
  await requireCharterAsync(home, agent, "加成员");
  team.members.push(agent);
  await saveTeamStoreAsync(home, store);
  await appendTeamAuditAsync(home, { kind: "member_added", team_id: team.id, agent });
  return team;
}

/** removeTeamMember 的 async 等价（第 88 批）：校验顺序/文案与同步版逐字一致。 */
export async function removeTeamMemberAsync(home: string, idOrName: string, agent: string): Promise<Team> {
  const store = await loadTeamStoreAsync(home);
  const team = store.teams.find((t) => t.id === idOrName || t.name === idOrName);
  if (!team) throw new TeamError(`找不到团队 ${idOrName}`);
  if (team.status !== "active") throw new TeamError(`团队 ${team.name} 已解散`);
  const idx = team.members.indexOf(agent);
  if (idx < 0) throw new TeamError(`${agent} 不是团队 ${team.name} 的成员`);
  if (team.members.length <= 1) throw new TeamError("团队至少要留一个成员（参谋长一个人成不了团队，想散伙用 nyra team dissolve）");
  team.members.splice(idx, 1);
  await saveTeamStoreAsync(home, store);
  await appendTeamAuditAsync(home, { kind: "member_removed", team_id: team.id, agent });
  return team;
}

/** dissolveTeam 的 async 等价（第 88 批）：已解散直接返回、不重复记账，口径与同步版逐字一致。 */
export async function dissolveTeamAsync(home: string, idOrName: string): Promise<Team> {
  const store = await loadTeamStoreAsync(home);
  const team = store.teams.find((t) => t.id === idOrName || t.name === idOrName);
  if (!team) throw new TeamError(`找不到团队 ${idOrName}`);
  if (team.status === "dissolved") return team;
  team.status = "dissolved";
  await saveTeamStoreAsync(home, store);
  await appendTeamAuditAsync(home, { kind: "dissolved", team_id: team.id, name: team.name });
  return team;
}

// ---- GROK-2：Charter 交付抽查（verifier 抽查，确定性启发式检查） ----

export interface CharterCheck {
  id: string;
  label: string;
  passed: boolean;
  /** 检查没跑（比如 Charter 没声明标记）时为 true，不算通过也不算失败。 */
  skipped: boolean;
}

export interface CharterCompliance {
  agent: string;
  passed: boolean;
  checks: CharterCheck[];
}

/**
 * 交付时对着成员的 Charter 抽查（确定性检查，只核说法不验语义）：
 *   charter_present —— 成员有 Charter；
 *   charter_complete —— Charter 五项齐全有效；
 *   deliverable_nonempty —— 交付物非空；
 *   output_marker —— 只有 Charter 的 output 里用反引号声明了标记
 *     （如“以 `## 结论` 开头”）时才查：交付物里须出现该标记；没声明
 *     就跳过（skipped，不算通过也不算失败）。
 * 合同写得再好模型也可能不遵守：抽查过了不等于守合同了，内容对错仍由
 * verifier + 人批负责；不要拿“抽查过了”当“交付物对了”。
 * @deprecated 第 89 批登记：async 路径改用 verifyCharterComplianceAsync；同步版保留作公开兼容面。
 */
export function verifyCharterCompliance(home: string, agent: string, deliverable: string): CharterCompliance {
  let charter: SoulCharter | null = null;
  try {
    if (soulExists(home, agent)) {
      const soul = loadSoul(home, agent);
      charter = soul.charter ?? null;
    }
  } catch {
    charter = null;
  }
  return charterComplianceFrom(charter, agent, deliverable);
}

/** verifyCharterCompliance 的 async 等价（第 88 批）：Soul 走 async 面，抽查口径与同步版逐字一致。 */
export async function verifyCharterComplianceAsync(home: string, agent: string, deliverable: string): Promise<CharterCompliance> {
  let charter: SoulCharter | null = null;
  try {
    if (await soulExistsAsync(home, agent)) {
      const soul = await loadSoulAsync(home, agent);
      charter = soul.charter ?? null;
    }
  } catch {
    charter = null;
  }
  return charterComplianceFrom(charter, agent, deliverable);
}

function charterComplianceFrom(charter: SoulCharter | null, agent: string, deliverable: string): CharterCompliance {
  const checks: CharterCheck[] = [];
  checks.push({ id: "charter_present", label: "成员有角色契约（Charter）", passed: charter !== null, skipped: false });
  checks.push({ id: "charter_complete", label: "Charter 五项齐全有效", passed: charter !== null && validateCharter(charter) === null, skipped: false });
  const text = typeof deliverable === "string" ? deliverable : "";
  checks.push({ id: "deliverable_nonempty", label: "交付物非空", passed: text.trim().length > 0, skipped: false });
  // output 里反引号声明的标记（如 `## 结论`）：有声明就查，没声明就跳过。
  const markers = charter ? [...charter.output.matchAll(/`([^`]+)`/g)].map((m) => m[1]!.trim()).filter(Boolean) : [];
  if (!markers.length) {
    checks.push({ id: "output_marker", label: "输出格式标记（Charter 没声明标记，跳过）", passed: false, skipped: true });
  } else {
    const missing = markers.filter((m) => !text.includes(m));
    checks.push({
      id: "output_marker",
      label: missing.length ? `输出格式标记缺失：${missing.join("、")}` : "输出格式标记齐全",
      passed: missing.length === 0,
      skipped: false,
    });
  }
  const failed = checks.filter((c) => !c.skipped && !c.passed);
  return { agent, passed: failed.length === 0, checks };
}

/** 交付物结论行（贴在 delegate 交回文本末尾，与 H-4 的 schema_valid 行同款口径）。 */
export function formatCharterCheckLine(result: CharterCompliance): string {
  const failed = result.checks.filter((c) => !c.skipped && !c.passed).map((c) => c.id);
  const skipped = result.checks.filter((c) => c.skipped).map((c) => c.id);
  return `charter_valid: ${result.passed}${failed.length ? `（未通过：${failed.join("、")}）` : ""}${skipped.length ? `（跳过：${skipped.join("、")}）` : ""}`;
}

// ---- GROK-4 文件交接在 teamHandover.ts（第 77 批迁出，见该文件头） ----

// ---- GROK-3：团队审批门（接线活，不是新建） ----

/**
* 团队模式下须回主 agent / 人批的对外工具（GROK-3：对外通信、采购、
* 删除、发布）。业务动作映射到的工具（目前是 gmail_send → send_message）
* 天然在内；再加一组按工具名直接认的对外动作：对外发消息、对外发布、
* 浏览器对外操作、对外 HTTP 调用。本地读写与 shell 不在内——门只拦
* “对外”，不管本地活；门本身不判断对错，只拦住等人看。
*/
export const TEAM_GATED_TOOLS: ReadonlySet<string> = new Set([
"gmail_send",
"slack_send",
"http_post",
"browser_navigate",
"browser_click",
"browser_screenshot",
"browser_type",
"browser_tabs",
"computer_screenshot",
"computer_click",
"computer_type",
"computer_key",
"computer_scroll",
"computer_select_window",
"computer_run_task",
// computer_emergency_stop 刻意不进门控：刹车要随时刹得住，不能等审批。computer_windows / computer_list_apps / computer_get_status 只读，跟computer_windows 前例一样不进门控。
]);

export interface TeamGate {
team: Team;
/** 替谁申请（下游 agent）。 */
agent: string;
/** 参谋长（审批回他 / 人那里）。 */
chief: string;
tool: string;
/** 业务动作中文名（映射到的才有；工具名直认的为空）。 */
actionLabel: string | null;
}

/**
* 团队审批门判定（纯函数，checkApproval 与 Bot 审批桥共用）：
* - 没进团队模式（teamId 为空）→ null（正常流程）；
* - 找不到团队 / 团队已解散 → null（fail-open 到正常流程：团队都没了，
* 门无从谈起；审批本身仍按正常流程走，不静默放行到无审批）；
* - 行为人是参谋长本人 → null（参谋长是入口，审批门只有一道，门后
* 是他与人；他自己的对外动作仍走正常审批链）；
* - 工具不是对外动作 → null（本地活不拦）；
* - 其余（下游成员调对外工具）→ 返回门（含参谋长与动作名）。
* 注意：never 档红线在 checkApproval 里比这道门更前——红线拦住的，
* 到不了这里。
* @deprecated 第 89 批登记：async 路径改用 teamApprovalRequiredAsync；同步版保留作公开兼容面。
*/
export function teamApprovalRequired(
home: string | null,
teamId: string | null | undefined,
actorAgent: string,
tool: string,
): TeamGate | null {
if (!teamId || home === null) return null;
let team: Team | null;
try {
team = getTeam(home, teamId);
} catch {
return null;
}
return teamGateFrom(team, actorAgent, tool);
}

/** teamApprovalRequired 的 async 等价（第 88 批）：团队账本走 getTeamAsync，判定/fail-open 口径逐字一致。 */
export async function teamApprovalRequiredAsync(
home: string | null,
teamId: string | null | undefined,
actorAgent: string,
tool: string,
): Promise<TeamGate | null> {
if (!teamId || home === null) return null;
let team: Team | null;
try {
team = await getTeamAsync(home, teamId);
} catch {
return null;
}
return teamGateFrom(team, actorAgent, tool);
}

function teamGateFrom(team: Team | null, actorAgent: string, tool: string): TeamGate | null {
if (!team || team.status!== "active") return null;
if (actorAgent === team.chief) return null;
if (!team.members.includes(actorAgent)) return null;
const mapped = businessActionForTool(tool);
const gated = mapped!== null || TEAM_GATED_TOOLS.has(tool);
if (!gated) return null;
return {
team,
agent: actorAgent,
chief: team.chief,
tool,
actionLabel: mapped? BUSINESS_ACTION_LABELS[mapped.action]: null,
};
}

/** 审批卡上的团队前缀（写清“谁替谁申请、为什么”）。 */
export function teamApprovalSummary(gate: TeamGate, summary: string): string {
const action = gate.actionLabel? `（${gate.actionLabel}）`: "（对外动作）";
return `${gate.agent} 替团队 ${gate.team.name} 申请 ${gate.tool}${action}：${summary} —— 团队模式下对外动作一律回参谋长 ${gate.chief} / 人批，不由子代理自批。`;
}

// ---- GROK-1：参谋长分派（计划 + 任务文本；执行走 Agent 的 delegate） ----

export interface TeamDispatchPlan {
team: Team;
chief: string;
members: string[];
task: string;
/** 接单前分层每日上限检查（checkAutoAllowed）：触顶不接单。 */
cap: { allowed: boolean; reason: string};
/** 第 2 批 G-P1-3：本次分派的纪元（dispatch 处理里拿租约后填；没填时
 * chief Agent 不校验纪元——老调用方与 dry-run 不受影响）。 */
epoch?: number;
}

/**
* 分派前计划（确定性部分，不调模型、不花 token）：团队须 active、参谋长
* 与每个成员的 Charter 须完整、分层每日上限须没触顶。
* 计划过了才建 chief run；不过直接拒绝，连 chief 都不起。
* @deprecated 第 89 批登记：async 路径改用 planTeamDispatchAsync；同步版保留作公开兼容面。
*/
export function planTeamDispatch(home: string, idOrName: string, task: string): TeamDispatchPlan {
const trimmed = task.trim();
if (!trimmed) throw new TeamError("分派须给一句话任务");
if (trimmed.length > 4000) throw new TeamError("分派任务最长 4000 字");
const team = getTeam(home, idOrName);
if (!team) throw new TeamError(`找不到团队 ${idOrName}`);
if (team.status!== "active") throw new TeamError(`团队 ${team.name} 已解散，不能分派`);
requireCharter(home, team.chief, "分派");
for (const m of team.members) requireCharter(home, m, "分派");
const cap = checkAutoAllowed(home, team.chief);
if (!cap.allowed) throw new TeamError(`分派被分层上限拦住：${cap.reason}`);
return { team, chief: team.chief, members: [...team.members], task: trimmed, cap};
}

/**
 * planTeamDispatch 的 async 等价（第 86 批，gateway 分派路由用）：
 * 团队/Charter 走 async 读面，校验顺序与文案逐字一致；
 * 第 90 批接单门改走 checkAutoAllowedAsync（89 批登记残余收口；
 * 第 91 批分层判定亦走 async 面，整链无同步小段）。
 */
export async function planTeamDispatchAsync(home: string, idOrName: string, task: string): Promise<TeamDispatchPlan> {
  const trimmed = task.trim();
  if (!trimmed) throw new TeamError("分派须给一句话任务");
  if (trimmed.length > 4000) throw new TeamError("分派任务最长 4000 字");
  const team = await getTeamAsync(home, idOrName);
  if (!team) throw new TeamError(`找不到团队 ${idOrName}`);
  if (team.status !== "active") throw new TeamError(`团队 ${team.name} 已解散，不能分派`);
  await requireCharterAsync(home, team.chief, "分派");
  for (const m of team.members) await requireCharterAsync(home, m, "分派");
  const cap = await checkAutoAllowedAsync(home, team.chief);
  if (!cap.allowed) throw new TeamError(`分派被分层上限拦住：${cap.reason}`);
  return { team, chief: team.chief, members: [...team.members], task: trimmed, cap };
}

/**
* 参谋长的任务文本（CLI dispatch 时作为 chief run 的任务）：
* 只拆解、分派、汇总，不写业务代码；每个子任务用 delegate 工具交给指定
* 成员（agent 参数只认团队成员）；只收各成员的简报（不收全文——参谋长
* 上下文是瓶颈）；最后合成为一份汇总（各成员结论 + 谁负责的部分 + 未完
* 成的缺口）；成员交付须对着各自 Charter 的输出格式抽查（charter_valid
* 行会贴在交回文本末尾）。
*/
/**
 * 第 1 批 G-P0-5：零工具编排者——参谋长/lead 角色从工具层面只剩这
 * 两个工具。agent.ts 构造 chief Agent 时按这份名单过滤（其余全部
 * 禁用，MCP 与 Poppy 只读工具也不发）；提示词里写“不写代码”只是
 * 第二道防线，不靠它。
 */
export const ORCHESTRATOR_TOOLS: string[] = ["delegate", "delegate_parallel"];

export function buildChiefTask(plan: TeamDispatchPlan): string {
const memberLines = plan.members.map((m) => `- ${m}（Soul 身份，Charter 见其 Soul 文件）`).join("\n");
return [
`你是团队 ${plan.team.name} 的参谋长（${plan.chief}），独占入口：只拆解、分派、汇总，不写业务代码。`,
`团队成员（只把子任务交给下面这些人，agent 参数只认这些名字，别的 agent 不许派）：`,
memberLines,
`任务：${plan.task}`,
...(plan.epoch !== undefined ? [`分派纪元：${plan.epoch}——你这次分派的纪元号；lead 换人后旧纪元的分派会被直接拒绝（不用再问为什么）。`] : []),
`做法：`,
`1. 把任务拆成互不依赖的子任务，每件交给最合适的成员（delegate 工具，agent 填成员名，output_schema 能给就给）；`,
`2. 要让成员写某个文件，分派时把文件列进 delegate 的 write_files（写者名额就从你这里移交给成员，子任务结束时自动还回来）；不给 write_files，成员第一次写该文件会被单写者门拦下；`,
`3. 下游之间不直接互发指令——成员之间要交接只通过你或 beads 交接，成员自己调 delegate 默认会被拒绝（flat）；只有被授予 orchestrator 角色的成员才能再往下分派（H-7 嵌套编排 opt-in，分派时传 orchestrator: true 显式开启）；`,
`4. 只收各成员的简报，不要全文（你的上下文是瓶颈）；`,
`5. 最后合成为一份汇总：各成员的结论、谁负责了哪部分、没完成/没把握的缺口写清楚，不要编造没发生的结论；`,
`6. 成员的对外动作（发消息、采购、删除、发布）会自动回你/人批，不要替成员绕过审批；`,
`7. 拆错了全队白跑：拆之前先想一步——这件任务是不是真的能拆？不能拆就直接说，不要硬拆。`,
].join("\n");
}

/**
 * 真跑分派之前的共用一步（CLI `nyra team dispatch` 与网关 `POST /api/teams/:id/dispatch` 共用）：
 * 过三道门（planTeamDispatch）→ 参谋长拿 lead 租约（拿不到直接拒绝，不抢）→ 纪元写进计划 →
 * 生成参谋长任务文本 → 记一条 dispatched 审计。返回计划与任务文本，调用方负责起 chief Agent。
 */
export async function prepareTeamDispatch(home: string, idOrName: string, task: string): Promise<{ plan: TeamDispatchPlan; chiefTask: string }> {
// 第 88 批：本函数本就是 async，计划改走 planTeamDispatchAsync（与 prepareTeamDispatchAsync 同口径；同步 planTeamDispatch 保留兼容）。
const plan = await planTeamDispatchAsync(home, idOrName, task);
// 动态 import（teamLease → team，静态 import 会循环）。
const { acquireTeamLeaseAsync } = await import("./teamLease.ts");
const leaseRes = await acquireTeamLeaseAsync(home, plan.team.id, plan.chief);
if (!leaseRes.granted) throw new TeamError(`分派被拒：${leaseRes.reason}`);
plan.epoch = leaseRes.lease.epoch;
const chiefTask = buildChiefTask(plan);
await appendTeamAuditAsync(home, { kind: "dispatched", team_id: plan.team.id, chief: plan.chief, members: plan.members.length});
return { plan, chiefTask };
}

/**
 * prepareTeamDispatch 的 async 等价（第 86 批，gateway 已切）：
 * 计划走 planTeamDispatchAsync、审计走 appendTeamAuditAsync
 * （第 90 批）、租约走 acquireTeamLeaseAsync（第 91 批，整链无同步小段）。
 */
export async function prepareTeamDispatchAsync(home: string, idOrName: string, task: string): Promise<{ plan: TeamDispatchPlan; chiefTask: string }> {
  const plan = await planTeamDispatchAsync(home, idOrName, task);
  const { acquireTeamLeaseAsync } = await import("./teamLease.ts");
  const leaseRes = await acquireTeamLeaseAsync(home, plan.team.id, plan.chief);
  if (!leaseRes.granted) throw new TeamError(`分派被拒：${leaseRes.reason}`);
  plan.epoch = leaseRes.lease.epoch;
  const chiefTask = buildChiefTask(plan);
  await appendTeamAuditAsync(home, { kind: "dispatched", team_id: plan.team.id, chief: plan.chief, members: plan.members.length });
  return { plan, chiefTask };
}

/** 对外（网关 / 手机）展示的团队：不含审计与内部字段。 */
export function publicTeam(team: Team): { id: string; name: string; chief: string; members: string[]; status: TeamStatus; created_at: string } {
return { id: team.id, name: team.name, chief: team.chief, members: [...team.members], status: team.status, created_at: team.created_at };
}

// ---- CLI：`nyra team <create|list|show|add|remove|dispatch|dissolve|handover>` ----

export interface TeamCliInput {
onEvent?: (type: string, data: Record<string, unknown>) => void;
}

const TEAM_USAGE = "用法：\n"
+ " nyra team create <团队名> --chief <参谋长> --members <成员1,成员2,...> 建团队（参谋长与每个成员都要有 Soul + 完整 Charter）\n"
+ " nyra team list [--all] 列出团队（默认只列 active）\n"
+ " nyra team show <团队名或 id> 看一个团队（参谋长、成员、状态）\n"
+ " nyra team add <团队名或 id> <成员> 加成员（须有完整 Charter）\n"
+ " nyra team remove <团队名或 id> <成员> 移除成员（至少留一个）\n"
+ " nyra team dissolve <团队名或 id> [--yes] 解散团队（终态）\n"
+ " nyra team dispatch <团队名或 id> \"<任务>\" [--dry-run] 参谋长分派：拆解、分派、汇总（--dry-run 只出计划，不跑模型）\n"
+ " nyra team writer status <团队名或 id> 看谁拿着写者名额（单写者门）\n"
+ " nyra team writer transfer <团队名或 id> <文件> <成员> 参谋长把某文件的写者名额移交给成员\n"
+ " nyra team writer release <团队名或 id> <文件> [--by <agent>] 把某文件的写者名额还回去（默认参谋长收回；--by 填持有者本人）\n"
+ " nyra team lead status <团队名或 id> 看谁是当前 lead、纪元几、租约到什么时候过期\n"
+ " nyra team lead acquire <团队名或 id> [--as <agent>] 拿 lead 租约（10 分钟；已有 lead 在任时拒绝，不抢）\n"
+ " nyra team lead release <团队名或 id> [--as <agent>] 还 lead 租约（默认参谋长还；--as 填持有者本人）\n"
+ " nyra team lead transfer <团队名或 id> <新 lead> 把 lead 交给别人（纪元 +1，旧 lead 的分派立刻失效）\n"
+ " nyra team handover send --from <agent> --to <agent> --task \"一句话\" [--note \"备注\"] [--file <相对路径>...] [--contract <契约 id>] 文件交接（落对方电脑 workspace 的 inbox；挂契约时对方 ack 先程序验收）\n"
+ " nyra team handover list <agent> [--box inbox|outbox] 列出某 agent 的收件/发件箱\n"
+ " nyra team handover show <agent> <id> 看一个交接包\n"
+ " nyra team handover ack <agent> <id> [--workdir <目录>] 接收方确认接下（挂了契约的包先程序验收，过了才接下）\n"
+ "团队形态：参谋长独占入口，只拆解、分派、汇总，不写业务代码；下游各做执行，只回简报；\n"
+ "下游之间不直接互发指令；对外动作一律回参谋长/人批；交接走 inbox/outbox/changelog，不靠聊天记录复制粘贴。\n"
+ "详见 docs/team.md";

function flagValue(argv: string[], name: string): string | undefined {
const idx = argv.indexOf(name);
return idx >= 0 && argv[idx + 1]!== undefined? argv[idx + 1]: undefined;
}

function formatTeam(team: Team): string {
return [
`团队：${team.name}（${team.id}，${team.status === "active"? "active": "已解散"}）`,
` 参谋长：${team.chief}（独占入口，只拆解、分派、汇总）`,
` 成员（${team.members.length} 个）：${team.members.join("、")}`,
` 创建：${team.created_at || "未记录"}（${team.created_by || "未记录"}）`,
].join("\n");
}

function emitTeamEvent(input: TeamCliInput | undefined, type: string, data: Record<string, unknown>): void {
try {
input?.onEvent?.(type, data);
} catch { /* 观察器故障不破坏团队操作本身 */}
}

export async function handleTeam(argv: string[], home: string, input?: TeamCliInput & {
/** dispatch 真跑时用的回调（CLI 注入：建 chief Agent 跑 chief 任务；测试可注入假实现）。 */
runChief?: (plan: TeamDispatchPlan, task: string) => Promise<string>;
}): Promise<number> {
const cmd = argv[0];
try {
if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
process.stdout.write(TEAM_USAGE + "\n");
return 0;
}
if (cmd === "create") {
const name = argv[1];
const chief = flagValue(argv, "--chief");
const membersRaw = flagValue(argv, "--members")?? "";
if (!name ||!chief ||!membersRaw) {
process.stderr.write("用法：nyra team create <团队名> --chief <参谋长> --members <成员1,成员2,...>\n");
return 2;
}
const members = membersRaw.split(/[,、]/).map((m) => m.trim()).filter(Boolean);
const team = await createTeamAsync(home, { name, chief, members});
emitTeamEvent(input, "team_created", { team_id: team.id, chief: team.chief, members: team.members.length});
process.stdout.write(`已建团队 ${team.name}（${team.id}）：参谋长 ${team.chief}，成员 ${team.members.join("、")}。\n`);
return 0;
}
if (cmd === "list") {
const all = argv.includes("--all");
const teams = await listTeamsAsync(home, all);
if (!teams.length) {
process.stdout.write("还没有团队（nyra team create 建一个）。\n");
return 0;
}
for (const t of teams) {
process.stdout.write(`${t.name}（${t.id}）：参谋长 ${t.chief}，成员 ${t.members.join("、")}${t.status === "active"? "": "（已解散）"}\n`);
}
return 0;
}
if (cmd === "show") {
const idOrName = argv[1];
if (!idOrName) { process.stderr.write("用法：nyra team show <团队名或 id>\n"); return 2;}
const team = await getTeamAsync(home, idOrName);
if (!team) { process.stderr.write(`找不到团队 ${idOrName}\n`); return 1;}
process.stdout.write(formatTeam(team) + "\n");
return 0;
}
if (cmd === "add") {
const idOrName = argv[1];
const agent = argv[2];
if (!idOrName ||!agent) { process.stderr.write("用法：nyra team add <团队名或 id> <成员>\n"); return 2;}
const team = await addTeamMemberAsync(home, idOrName, agent);
emitTeamEvent(input, "team_member_added", { team_id: team.id, agent});
process.stdout.write(`已把 ${agent} 加进团队 ${team.name}（现在 ${team.members.length} 个成员）。\n`);
return 0;
}
if (cmd === "remove") {
const idOrName = argv[1];
const agent = argv[2];
if (!idOrName ||!agent) { process.stderr.write("用法：nyra team remove <团队名或 id> <成员>\n"); return 2;}
const team = await removeTeamMemberAsync(home, idOrName, agent);
emitTeamEvent(input, "team_member_removed", { team_id: team.id, agent});
process.stdout.write(`已把 ${agent} 移出团队 ${team.name}（现在 ${team.members.length} 个成员）。\n`);
return 0;
}
if (cmd === "dissolve") {
const idOrName = argv[1];
const yes = argv.includes("--yes");
if (!idOrName) { process.stderr.write("用法：nyra team dissolve <团队名或 id> [--yes]\n"); return 2;}
const team = await getTeamAsync(home, idOrName);
if (!team) { process.stderr.write(`找不到团队 ${idOrName}\n`); return 1;}
if (team.status === "dissolved") {
process.stdout.write(`团队 ${team.name} 已经解散了。\n`);
return 0;
}
if (!yes) {
const { askApproval} = await import("./approvalUi.ts");
process.stdout.write(`将解散团队 ${team.name}（参谋长 ${team.chief}，成员 ${team.members.join("、")}；解散是终态，交接记录与审计留着，团队不能再分派）。\n`);
const choice = await askApproval("确认解散这个团队吗？");
if (choice!== "yes") { process.stdout.write("已取消，未解散。\n"); return 0;}
}
await dissolveTeamAsync(home, idOrName);
emitTeamEvent(input, "team_dissolved", { team_id: team.id});
process.stdout.write(`已解散团队 ${team.name}。\n`);
return 0;
}
if (cmd === "dispatch") {
const idOrName = argv[1];
const task = argv[2];
const dryRun = argv.includes("--dry-run");
if (!idOrName ||!task) {
process.stderr.write("用法：nyra team dispatch <团队名或 id> \"<任务>\" [--dry-run]\n");
return 2;
}
const plan = await planTeamDispatchAsync(home, idOrName, task);
if (dryRun) {
process.stdout.write(
`分派计划（只出计划，没跑模型）：\n`
+ ` 团队：${plan.team.name}（${plan.team.id}）\n`
+ ` 参谋长：${plan.chief}（独占入口，只拆解、分派、汇总）\n`
+ ` 成员：${plan.members.join("、")}\n`
+ ` 分层上限：${plan.cap.reason}\n`
+ ` 任务：${plan.task}\n`,
);
return 0;
}
if (!input?.runChief) {
process.stderr.write("分派需要跑 chief 模型（本命令须在 agent 运行时里调，见 docs/team.md）。\n");
return 1;
}
// 第 2 批 G-P1-3：真跑之前参谋长拿 lead 租约（10 分钟；拿不到 = 已有别的 lead 在任，直接拒绝，不抢）；纪元写进计划与任务文本（prepareTeamDispatch，与网关分派共用）。dry-run 不拿租约。
let prepared: { plan: TeamDispatchPlan; chiefTask: string };
try { prepared = await prepareTeamDispatchAsync(home, idOrName, task); }
catch (err) { process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`); return 1; }
const chiefTask = prepared.chiefTask;
emitTeamEvent(input, "team_dispatched", { team_id: prepared.plan.team.id, chief: prepared.plan.chief, members: prepared.plan.members.length});
const output = await input.runChief(prepared.plan, chiefTask);
process.stdout.write(output + "\n");
return 0;
}
if (cmd === "writer") {
const sub = argv[1];
const idOrName = argv[2];
if (sub !== "status" && sub !== "transfer" && sub !== "release") {
process.stderr.write("用法：nyra team writer <status|transfer|release> <团队名或 id> [<文件> <成员>] [--by <agent>]\n");
return 2;
}
if (!idOrName) { process.stderr.write("用法：nyra team writer " + sub + " <团队名或 id> ...\n"); return 2; }
const team = await getTeamAsync(home, idOrName);
if (!team) { process.stderr.write(`找不到团队 ${idOrName}\n`); return 1; }
if (sub === "status") {
const leases = await listWriteLeasesAsync(home, team.id);
if (!leases.length) { process.stdout.write(`团队 ${team.name}：现在没有人拿着写者名额。\n`); return 0; }
process.stdout.write(`团队 ${team.name} 的写者名额（${leases.length} 个）：\n` + leases.map((l) => ` ${l.file} ← ${l.holder}（${l.grantedAt} 拿的）`).join("\n") + "\n");
return 0;
}
const file = argv[3];
if (!file) { process.stderr.write(`用法：nyra team writer ${sub} <团队名或 id> <文件>${sub === "transfer" ? " <成员>" : " [--by <agent>]"}\n`); return 2; }
const key = normalizeGateFile(file);
if (!key) { process.stderr.write(`文件 ${file} 不在工作区内（写者名额只认 workspace 相对路径）。\n`); return 2; }
if (sub === "transfer") {
const to = argv[4];
if (!to) { process.stderr.write("用法：nyra team writer transfer <团队名或 id> <文件> <成员>\n"); return 2; }
if (!team.members.includes(to) && to !== team.chief) { process.stderr.write(`${to} 不是团队 ${team.name} 的成员（参谋长 ${team.chief}，成员 ${team.members.join("、")}）。\n`); return 1; }
const res = await transferWriteLeaseAsync(home, team.id, key, team.chief, to, team.chief);
if (!res.granted) { process.stderr.write(res.reason + "\n"); return 1; }
emitTeamEvent(input, "write_gate_transferred", { team_id: team.id, file: key, from: team.chief, to });
process.stdout.write(`已把 ${key} 的写者名额移交给 ${to}。\n`);
return 0;
}
const by = flagValue(argv, "--by") ?? team.chief;
const released = await releaseWriteLeaseAsync(home, team.id, key, by);
if (!released) { process.stderr.write(`${key} 现在没有租约（或 ${by} 不是持有者也不是参谋长）。\n`); return 1; }
emitTeamEvent(input, "write_gate_released", { team_id: team.id, file: key, by });
process.stdout.write(`已把 ${key} 的写者名额还回去。\n`);
return 0;
}
if (cmd === "lead") {
const sub = argv[1];
const idOrName = argv[2];
if (sub !== "status" && sub !== "acquire" && sub !== "release" && sub !== "transfer") {
process.stderr.write("用法：nyra team lead <status|acquire|release|transfer> <团队名或 id> [<新 lead>] [--as <agent>]\n");
return 2;
}
if (!idOrName) { process.stderr.write("用法：nyra team lead " + sub + " <团队名或 id> ...\n"); return 2; }
const team = await getTeamAsync(home, idOrName);
if (!team) { process.stderr.write(`找不到团队 ${idOrName}\n`); return 1; }
const { acquireTeamLeaseAsync, releaseTeamLeaseAsync, transferTeamLeadAsync, getTeamLeaseAsync } = await import("./teamLease.ts");
if (sub === "status") {
const lease = await getTeamLeaseAsync(home, team.id);
if (!lease) { process.stdout.write(`团队 ${team.name}：现在没有 lead（没有活租约）。\n`); return 0; }
process.stdout.write(`团队 ${team.name}：lead 是 ${lease.lead}，纪元 ${lease.epoch}，租约到 ${lease.expiresAt} 过期。\n`);
return 0;
}
const as = flagValue(argv, "--as") ?? team.chief;
if (sub === "acquire") {
const res = await acquireTeamLeaseAsync(home, team.id, as);
if (!res.granted) { process.stderr.write(res.reason + "\n"); return 1; }
emitTeamEvent(input, "team_lease_acquired", { team_id: team.id, lead: as, epoch: res.lease.epoch });
process.stdout.write(`已拿 lead 租约：${as}，纪元 ${res.lease.epoch}，到 ${res.lease.expiresAt} 过期（10 分钟）。\n`);
return 0;
}
if (sub === "release") {
const before = await getTeamLeaseAsync(home, team.id);
const released = await releaseTeamLeaseAsync(home, team.id, as);
if (!released) { process.stderr.write(`${as} 现在不是团队 ${team.name} 的 lead（或没有活租约）。\n`); return 1; }
emitTeamEvent(input, "team_lease_released", { team_id: team.id, lead: as, epoch: before?.epoch ?? 0 });
process.stdout.write(`已还 lead 租约：${as}（纪元 ${before?.epoch ?? "?"}）。\n`);
return 0;
}
const to = argv[3];
if (!to) { process.stderr.write("用法：nyra team lead transfer <团队名或 id> <新 lead>\n"); return 2; }
if (!team.members.includes(to) && to !== team.chief) { process.stderr.write(`${to} 不是团队 ${team.name} 的成员（参谋长 ${team.chief}，成员 ${team.members.join("、")}）。\n`); return 1; }
const transferred = await transferTeamLeadAsync(home, team.id, as, to);
if (!transferred.granted) { process.stderr.write(transferred.reason + "\n"); return 1; }
emitTeamEvent(input, "team_lease_transferred", { team_id: team.id, from: as, to, epoch: transferred.lease.epoch });
process.stdout.write(`已把 lead 从 ${as} 交给 ${to}，纪元 ${transferred.lease.epoch}（旧 lead 的分派立刻失效）。\n`);
return 0;
}
if (cmd === "handover") {
// 第 77 批：交接链迁 teamHandover.ts，动态 import（静态边会把bot/computer+binding、handoverContract、beads 拉回 gateway 闭包）。
const { handleTeamHandover } = await import("./teamHandover.ts");
return handleTeamHandover(argv.slice(1), home, input);
}
process.stderr.write(TEAM_USAGE + "\n");
return 2;
} catch (err: unknown) {
process.stderr.write(`${err instanceof Error? err.message: String(err)}\n`);
return 1;
}
}
