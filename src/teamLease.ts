// src/teamLease.ts — G-P1-3：租约 + 纪元 + lead 路由（借 Hermes 的
// lease/epoch 机制，只抄机制、不搬实现；隔离仍用每 Bot 一台电脑，
// 不学 Hermes 的共享运行时）。
//
// 一个团队同一时间只有一个 lead（参谋长）持有租约：
// - 租约：{ teamId, lead, epoch, holder, expiresAt }，TTL 默认 10 分钟，
//   账本 ~/.nyra/team-leases.json（原子写 0600）；
// - 纪元：每次换 lead 纪元 +1；带旧纪元的消息一律按过期拒绝
//   （stale epoch）——防“旧参谋长下线后、它的晚到指令又被执行”；
// - lead 路由：消息先问“现在谁是 lead、租约还活着吗”，没活租约时
//   fail-closed（拒绝路由，不猜一个 lead 出来）。
//
// 与单写者门（writeGate.ts）的区别：写者门管“谁能写某个文件”，
// 租约管“谁是这个团队当前的 lead、它的指令是第几纪元的”。两本账
// 分开，不共用 TTL（写者门 1 小时，lead 租约 10 分钟——lead 失联
// 要能快速换人，文件写一半换人则不行）。
import { copyFileSync, existsSync, lstatSync, mkdirSync, openSync, closeSync, writeSync, readFileSync, renameSync, rmSync } from "node:fs";
import {
  copyFile as copyFileAsync, lstat as lstatAsync, mkdir as mkdirAsync,
  open as openAsync, readFile as readFileAsync, rename as renameAsync,
  rm as rmAsync, stat as statAsync, writeFile as writeFileAsync,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { resolveNyraHome } from "./memory.ts";
import { getTeam, getTeamAsync } from "./team.ts";
import { RunStore } from "./runs.ts";
import { FileLockError, isPidAlive, withFileLock } from "./fileLock.ts";
import { resolveHome } from "./config.ts";

export const TEAM_LEASES_FILE = "team-leases.json";
/** lead 租约 TTL：10 分钟。失联的 lead 要能快速被换掉，过期即失效。 */
export const TEAM_LEASE_TTL_MS = 10 * 60 * 1000;

export interface TeamLease {
  teamId: string;
  /** 当前 lead（Soul agent 名，即参谋长）。 */
  lead: string;
  /** 纪元：每次换 lead +1；旧纪元的消息按过期拒绝。 */
  epoch: number;
  holder: string;
  grantedAt: string;
  expiresAt: string;
}

export interface TeamLeaseStore {
  version: 1;
  leases: TeamLease[];
}

export class TeamLeaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TeamLeaseError";
  }
}

export function teamLeasesPath(home: string): string {
  return join(resolveNyraHome(home), TEAM_LEASES_FILE);
}

function nowIso(): string {
  return new Date().toISOString();
}

function backupCorrupt(path: string): void {
  try { copyFileSync(path, `${path}.corrupt-${Date.now()}`); } catch { /* ignore */ }
}

export function loadTeamLeases(home: string): TeamLeaseStore {
  const path = teamLeasesPath(home);
  if (!existsSync(path)) return { version: 1, leases: [] };
  if (lstatSync(path).isSymbolicLink()) throw new TeamLeaseError("团队租约账本不能是符号链接");
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    backupCorrupt(path);
    throw new TeamLeaseError("团队租约账本损坏，已备份，请检查后恢复");
  }
  if (!raw || typeof raw !== "object" || (raw as TeamLeaseStore).version !== 1 ||
    !Array.isArray((raw as TeamLeaseStore).leases)) {
    backupCorrupt(path);
    throw new TeamLeaseError("团队租约账本格式无效，已备份");
  }
  return raw as TeamLeaseStore;
}

export function saveTeamLeases(home: string, store: TeamLeaseStore): void {
  const path = teamLeasesPath(home);
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new TeamLeaseError("团队租约账本不能是符号链接");
  const tmp = join(dirname(path), `.team-leases-${process.pid}-${Date.now()}`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(store, null, 2), null, "utf-8");
  } finally { closeSync(fd); }
  renameSync(tmp, path);
  try { rmSync(tmp, { force: true }); } catch { /* already renamed */ }
}

/** loadTeamLeases 的 async 等价（第 91 批）：符号链接拒绝、损坏先备份
 * 再抛错口径与同步版逐字一致，IO 走 fs/promises。 */
export async function loadTeamLeasesAsync(home: string): Promise<TeamLeaseStore> {
  const path = teamLeasesPath(home);
  let st;
  try {
    st = await lstatAsync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { version: 1, leases: [] };
    throw err;
  }
  if (st.isSymbolicLink()) throw new TeamLeaseError("团队租约账本不能是符号链接");
  const backup = async (): Promise<void> => {
    try { await copyFileAsync(path, `${path}.corrupt-${Date.now()}`); } catch { /* ignore */ }
  };
  let raw: unknown;
  try {
    raw = JSON.parse(await readFileAsync(path, "utf-8"));
  } catch {
    await backup();
    throw new TeamLeaseError("团队租约账本损坏，已备份，请检查后恢复");
  }
  if (!raw || typeof raw !== "object" || (raw as TeamLeaseStore).version !== 1 ||
    !Array.isArray((raw as TeamLeaseStore).leases)) {
    await backup();
    throw new TeamLeaseError("团队租约账本格式无效，已备份");
  }
  return raw as TeamLeaseStore;
}

/** saveTeamLeases 的 async 等价（第 91 批）：原子写 0600 口径同同步版。 */
export async function saveTeamLeasesAsync(home: string, store: TeamLeaseStore): Promise<void> {
  const path = teamLeasesPath(home);
  await mkdirAsync(dirname(path), { recursive: true });
  try {
    if ((await lstatAsync(path)).isSymbolicLink()) throw new TeamLeaseError("团队租约账本不能是符号链接");
  } catch (err) {
    if (err instanceof TeamLeaseError) throw err;
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
  }
  const tmp = join(dirname(path), `.team-leases-${process.pid}-${Date.now()}`);
  const fh = await openAsync(tmp, "w", 0o600);
  try {
    await fh.writeFile(JSON.stringify(store, null, 2), "utf-8");
  } finally { await fh.close(); }
  await renameAsync(tmp, path);
  try { await rmAsync(tmp, { force: true }); } catch { /* already renamed */ }
}

/**
 * 租约账本锁（第 45 批）：申请/归还/移交的判定与落盘同临界区，
 * 多进程同时抢 lead 不再双双 granted、纪元不回退。锁不可重入：
 * 内部实现拆 *Locked 版；团队账本校验与事件记账在锁外做。
 */
function withLeaseLock<T>(home: string, fn: () => T): T {
  return withFileLock(resolveNyraHome(home), "team-leases-ledger", fn, { label: "团队租约账本" });
}

async function readLeaseLockOwnerAsync(dir: string): Promise<{ pid: number; createdAt: number; token: string } | null> {
  try {
    const raw = JSON.parse(await readFileAsync(join(dir, "owner.json"), "utf-8")) as Partial<{ pid: number; createdAt: number; token: string }>;
    if (typeof raw.pid !== "number" || typeof raw.createdAt !== "number") return null;
    return { pid: raw.pid, createdAt: raw.createdAt, token: typeof raw.token === "string" ? raw.token : "" };
  } catch {
    return null;
  }
}

/**
 * 拿租约账本锁（async 版，第 91 批）：与同步版同一把目录锁
 * （.team-leases-ledger.lock，owner/stale/超时文案逐字一致，语义同
 * fileLock.acquireFileLock、等待走定时器不阻塞事件循环）；返回
 * async 释放函数。同步/async 写者跨进程互斥，纪元不回退。
 */
async function acquireLeaseLockAsync(home: string): Promise<() => Promise<void>> {
  const base = resolveHome(resolveNyraHome(home));
  await mkdirAsync(base, { recursive: true });
  const dir = join(base, ".team-leases-ledger.lock");
  const me = { pid: process.pid, createdAt: Date.now(), token: randomBytes(6).toString("hex") };
  const timeoutMs = 10_000;
  const staleMs = 30_000;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await mkdirAsync(dir);
      try {
        await writeFileAsync(join(dir, "owner.json"), JSON.stringify(me), "utf-8");
      } catch { /* owner 写不上不影响锁本身，stale 判断回落到目录 mtime */ }
      let released = false;
      return async () => {
        if (released) return;
        released = true;
        const grave = `${dir}.rel-${process.pid}-${me.token}`;
        try {
          await renameAsync(dir, grave);
        } catch {
          return; // 锁已被回收/不存在，无事可做
        }
        const cur = await readLeaseLockOwnerAsync(grave);
        if (cur && cur.pid === me.pid && cur.token === me.token) {
          try { await rmAsync(grave, { recursive: true, force: true }); } catch { /* ignore */ }
        } else {
          try { await renameAsync(grave, dir); } catch {
            try { await rmAsync(grave, { recursive: true, force: true }); } catch { /* ignore */ }
          }
        }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
      const owner = await readLeaseLockOwnerAsync(dir);
      let ageMs = owner ? Date.now() - owner.createdAt : 0;
      if (!owner) {
        try { ageMs = Date.now() - (await statAsync(dir)).mtimeMs; } catch { ageMs = 0; }
      }
      const stale = (owner !== null && (!isPidAlive(owner.pid) || Date.now() - owner.createdAt > staleMs)) ||
        (owner === null && ageMs > staleMs);
      if (stale) {
        const grave = `${dir}.stale-${process.pid}-${randomBytes(4).toString("hex")}`;
        try {
          await renameAsync(dir, grave);
        } catch {
          continue;
        }
        const cur = await readLeaseLockOwnerAsync(grave);
        let curAgeMs = cur ? Date.now() - cur.createdAt : 0;
        if (!cur) {
          try { curAgeMs = Date.now() - (await statAsync(grave)).mtimeMs; } catch { curAgeMs = 0; }
        }
        const stillStale = (cur !== null && (!isPidAlive(cur.pid) || Date.now() - cur.createdAt > staleMs)) ||
          (cur === null && curAgeMs > staleMs);
        if (stillStale) {
          try { await rmAsync(grave, { recursive: true, force: true }); } catch { /* ignore */ }
        } else {
          try { await renameAsync(grave, dir); } catch {
            try { await rmAsync(grave, { recursive: true, force: true }); } catch { /* ignore */ }
          }
        }
        continue;
      }
      if (Date.now() > deadline) {
        throw new FileLockError(`团队租约账本正被另一进程占用（.team-leases-ledger.lock），${timeoutMs / 1000} 秒内没拿到锁；稍后重试，不要手动删锁目录（stale 锁会自动回收）。`);
      }
      await new Promise((r) => setTimeout(r, 10));
    }
  }
}

async function withLeaseLockAsync<T>(home: string, fn: () => Promise<T>): Promise<T> {
  const release = await acquireLeaseLockAsync(home);
  try {
    return await fn();
  } finally {
    await release();
  }
}

function recordLeaseEvent(home: string, type: string, fields: Record<string, unknown>): void {
  try {
    const store = new RunStore(join(resolveNyraHome(home), "runs"));
    const state = store.create(`团队租约：${type}`, "team-lease", process.cwd(), "readonly", 1, "running");
    store.appendEvent(state.run_id, type, fields);
    store.setStatus(state.run_id, "completed_unverified");
  } catch { /* 证据写失败不破坏租约本身 */ }
}

/** recordLeaseEvent 的 async 等价（第 91 批）：证据运行走 RunStore
 * async 面，写失败不破坏租约本身口径同同步版。 */
async function recordLeaseEventAsync(home: string, type: string, fields: Record<string, unknown>): Promise<void> {
  try {
    const store = new RunStore(join(resolveNyraHome(home), "runs"));
    const state = await store.createAsync(`团队租约：${type}`, "team-lease", process.cwd(), "readonly", 1, "running");
    await store.appendEventAsync(state.run_id, type, fields);
    await store.setStatusAsync(state.run_id, "completed_unverified");
  } catch { /* 证据写失败不破坏租约本身 */ }
}

function findLease(store: TeamLeaseStore, teamId: string): TeamLease | undefined {
  return store.leases.find((l) => l.teamId === teamId);
}

function isLive(lease: TeamLease): boolean {
  return Date.parse(lease.expiresAt) > Date.now();
}

/** 读一个团队当前的 lead 租约（过期租约返回 null，不自动续）。
 * @deprecated 第 92 批登记：async 路径改用 getTeamLeaseAsync；
 * 同步版保留兼容（同步调用方未切，登记残余）。 */
export function getTeamLease(home: string, teamId: string): TeamLease | null {
  const store = loadTeamLeases(home);
  const lease = findLease(store, teamId);
  if (!lease || !isLive(lease)) return null;
  return lease;
}

/** getTeamLease 的 async 等价（第 92 批）：账本读走
 * loadTeamLeasesAsync，过期返回 null 口径同同步版。 */
export async function getTeamLeaseAsync(home: string, teamId: string): Promise<TeamLease | null> {
  const store = await loadTeamLeasesAsync(home);
  const lease = findLease(store, teamId);
  if (!lease || !isLive(lease)) return null;
  return lease;
}

export type LeaseResult =
  | { granted: true; lease: TeamLease }
  | { granted: false; holder: string | null; reason: string };

/** 团队校验判定核心（双生共用）：找不到/已解散抛错，非参谋长拒绝文案逐字一致。 */
function acquireTeamCheck(
  team: { name: string; status: string; chief: string } | null,
  teamId: string,
  holder: string,
): LeaseResult | null {
  if (!team) throw new TeamLeaseError(`找不到团队 ${teamId}`);
  if (team.status !== "active") throw new TeamLeaseError(`团队 ${team.name} 已解散，不能拿 lead 租约`);
  if (team.chief !== holder) {
    return { granted: false, holder: team.chief, reason: `lead 租约只给参谋长 ${team.chief}，${holder} 不是参谋长` };
  }
  return null;
}

/**
 * 锁内申请判定核心（第 91 批抽出，同步/async 双生共用）：改 store
 * 并报是否须落盘；续期纪元不变、别人持有拒绝文案、换人纪元 +1
 * 口径逐字不变。落盘由双生各自走同步/async 写面。
 */
function acquireLeaseCore(
  store: TeamLeaseStore,
  teamId: string,
  holder: string,
): { result: LeaseResult; acquiredEpoch: number | null; dirty: boolean } {
  const existing = findLease(store, teamId);
  if (existing && isLive(existing)) {
    if (existing.holder === holder) {
      existing.expiresAt = new Date(Date.now() + TEAM_LEASE_TTL_MS).toISOString();
      return { result: { granted: true, lease: existing }, acquiredEpoch: null, dirty: true };
    }
    return { result: { granted: false, holder: existing.holder, reason: `团队 ${teamId} 的 lead 租约在 ${existing.holder} 手里（纪元 ${existing.epoch}）` }, acquiredEpoch: null, dirty: false };
  }
  const lease: TeamLease = {
    teamId,
    lead: holder,
    epoch: existing ? existing.epoch + 1 : 1,
    holder,
    grantedAt: nowIso(),
    expiresAt: new Date(Date.now() + TEAM_LEASE_TTL_MS).toISOString(),
  };
  if (existing) store.leases = store.leases.filter((l) => l !== existing);
  store.leases.push(lease);
  return { result: { granted: true, lease }, acquiredEpoch: lease.epoch, dirty: true };
}

/**
 * 申请 lead 租约：没人持有（或已过期）就给，纪元从 1 起；自己已持有
 * 就续期（纪元不变）；别人持有就拒绝并报出持有者与纪元。
 * 只有团队参谋长能拿 lead 租约（团队账本里认 chief）。
 * @deprecated 第 91 批登记：async 路径改用 acquireTeamLeaseAsync；
 * 同步版保留作公开兼容面（同步调用方未切，登记残余）。
 */
export function acquireTeamLease(home: string, teamId: string, holder: string): LeaseResult {
  const denied = acquireTeamCheck(getTeam(home, teamId), teamId, holder);
  if (denied) return denied;
  const { result, acquiredEpoch } = withLeaseLock(home, () => acquireTeamLeaseLocked(home, teamId, holder));
  if (acquiredEpoch !== null) {
    recordLeaseEvent(home, "team_lease_acquired", { team_id: teamId, lead: holder, epoch: acquiredEpoch });
  }
  return result;
}

function acquireTeamLeaseLocked(home: string, teamId: string, holder: string): { result: LeaseResult; acquiredEpoch: number | null } {
  const store = loadTeamLeases(home);
  const { result, acquiredEpoch, dirty } = acquireLeaseCore(store, teamId, holder);
  if (dirty) saveTeamLeases(home, store);
  return { result, acquiredEpoch };
}

/**
 * acquireTeamLease 的 async 等价（第 91 批，90 批登记收口）：团队
 * 校验走 getTeamAsync、账本读写与证据事件走 fs/promises、临界区与
 * 同步版同一把目录锁，判定核心/文案/fail-closed 口径逐字一致。
 * （release/transfer/get 的 async 双生第 92 批补齐。）
 */
export async function acquireTeamLeaseAsync(home: string, teamId: string, holder: string): Promise<LeaseResult> {
  const denied = acquireTeamCheck(await getTeamAsync(home, teamId), teamId, holder);
  if (denied) return denied;
  const { result, acquiredEpoch } = await withLeaseLockAsync(home, async () => {
    const store = await loadTeamLeasesAsync(home);
    const core = acquireLeaseCore(store, teamId, holder);
    if (core.dirty) await saveTeamLeasesAsync(home, store);
    return core;
  });
  if (acquiredEpoch !== null) {
    await recordLeaseEventAsync(home, "team_lease_acquired", { team_id: teamId, lead: holder, epoch: acquiredEpoch });
  }
  return result;
}

/** 归还判定核心（第 92 批抽出，同步/async 双生共用）：改 store 并报
 * 归还纪元与是否须落盘；没活租约/非持有者返回 null 不落盘。 */
function releaseLeaseCore(
  store: TeamLeaseStore, teamId: string, holder: string,
): { releasedEpoch: number | null; dirty: boolean } {
  const existing = findLease(store, teamId);
  if (!existing || !isLive(existing)) return { releasedEpoch: null, dirty: false };
  if (existing.holder !== holder) return { releasedEpoch: null, dirty: false };
  store.leases = store.leases.filter((l) => l !== existing);
  return { releasedEpoch: existing.epoch, dirty: true };
}

/** 归还 lead 租约：只有持有者本人或参谋长能还；没活租约返回 false。
 * @deprecated 第 92 批登记：async 路径改用 releaseTeamLeaseAsync；
 * 同步版保留兼容。 */
export function releaseTeamLease(home: string, teamId: string, holder: string): boolean {
  const releasedEpoch = withLeaseLock(home, () => {
    const store = loadTeamLeases(home);
    const core = releaseLeaseCore(store, teamId, holder);
    if (core.dirty) saveTeamLeases(home, store);
    return core.releasedEpoch;
  });
  if (releasedEpoch === null) return false;
  recordLeaseEvent(home, "team_lease_released", { team_id: teamId, lead: holder, epoch: releasedEpoch });
  return true;
}

/**
 * releaseTeamLease 的 async 等价（第 92 批）：账本读写与证据事件走
 * fs/promises、临界区与同步版同一把目录锁，判定核心共用，
 * 文案/fail-closed 口径逐字一致。
 */
export async function releaseTeamLeaseAsync(home: string, teamId: string, holder: string): Promise<boolean> {
  const releasedEpoch = await withLeaseLockAsync(home, async () => {
    const store = await loadTeamLeasesAsync(home);
    const core = releaseLeaseCore(store, teamId, holder);
    if (core.dirty) await saveTeamLeasesAsync(home, store);
    return core.releasedEpoch;
  });
  if (releasedEpoch === null) return false;
  await recordLeaseEventAsync(home, "team_lease_released", { team_id: teamId, lead: holder, epoch: releasedEpoch });
  return true;
}

/**
 * 移交 lead（换人）：只有现任 lead 能移交；纪元 +1（旧纪元的消息从此
 * 按过期拒绝）。新 lead 必须是团队成员（不要求是参谋长——换 lead
 * 本身就是换参谋长，团队账本的 chief 字段由调用方另行改，这里只管租约）。
 */
/** 移交团队校验判定核心（第 92 批抽出，双生共用）：找不到抛错、
 * 非成员拒绝文案逐字一致。 */
function transferTeamCheck(
  team: { name: string; chief: string; members: string[] } | null,
  teamId: string,
  from: string,
  to: string,
): LeaseResult | null {
  if (!team) throw new TeamLeaseError(`找不到团队 ${teamId}`);
  if (!team.members.includes(to) && team.chief !== to) {
    return { granted: false, holder: from, reason: `${to} 不是团队 ${team.name} 的成员，接不了 lead` };
  }
  return null;
}

/** @deprecated 第 92 批登记：async 路径改用 transferTeamLeadAsync；
 * 同步版保留兼容。 */
export function transferTeamLead(home: string, teamId: string, from: string, to: string): LeaseResult {
  const denied = transferTeamCheck(getTeam(home, teamId), teamId, from, to);
  if (denied) return denied;
  const result = withLeaseLock(home, () => transferTeamLeadLocked(home, teamId, from, to));
  if (result.granted) {
    recordLeaseEvent(home, "team_lease_transferred", { team_id: teamId, from, to, epoch: result.lease.epoch });
  }
  return result;
}

/**
 * transferTeamLead 的 async 等价（第 92 批）：团队校验走 getTeamAsync、
 * 账本读写与证据事件走 fs/promises、临界区与同步版同一把目录锁，
 * 判定核心/文案/fail-closed 口径逐字一致。
 */
export async function transferTeamLeadAsync(
  home: string, teamId: string, from: string, to: string,
): Promise<LeaseResult> {
  const denied = transferTeamCheck(await getTeamAsync(home, teamId), teamId, from, to);
  if (denied) return denied;
  const result = await withLeaseLockAsync(home, async () => {
    const store = await loadTeamLeasesAsync(home);
    const core = transferLeaseCore(store, teamId, from, to);
    if (core.dirty) await saveTeamLeasesAsync(home, store);
    return core.result;
  });
  if (result.granted) {
    await recordLeaseEventAsync(home, "team_lease_transferred", { team_id: teamId, from, to, epoch: result.lease.epoch });
  }
  return result;
}

/** 锁内移交判定核心（第 92 批抽出，双生共用）：改 store 并报结果与
 * 是否须落盘；纪元 +1 与拒绝文案口径逐字不变。 */
function transferLeaseCore(
  store: TeamLeaseStore, teamId: string, from: string, to: string,
): { result: LeaseResult; dirty: boolean } {
  const existing = findLease(store, teamId);
  if (!existing || !isLive(existing)) {
    return { result: { granted: false, holder: null, reason: `团队 ${teamId} 现在没有活的 lead 租约，先拿租约再移交` }, dirty: false };
  }
  if (existing.holder !== from) {
    return { result: { granted: false, holder: existing.holder, reason: `lead 现在在 ${existing.holder} 手里，${from} 移交不了` }, dirty: false };
  }
  const lease: TeamLease = {
    teamId,
    lead: to,
    epoch: existing.epoch + 1,
    holder: to,
    grantedAt: nowIso(),
    expiresAt: new Date(Date.now() + TEAM_LEASE_TTL_MS).toISOString(),
  };
  store.leases = store.leases.filter((l) => l !== existing);
  store.leases.push(lease);
  return { result: { granted: true, lease }, dirty: true };
}

function transferTeamLeadLocked(home: string, teamId: string, from: string, to: string): LeaseResult {
  const store = loadTeamLeases(home);
  const core = transferLeaseCore(store, teamId, from, to);
  if (core.dirty) saveTeamLeases(home, store);
  return core.result;
}

export type EpochCheck =
  | { ok: true; lease: TeamLease }
  | { ok: false; reason: string };

/**
 * 纪元校验：委派/路由带过来的纪元必须等于当前活租约的纪元；对不上
 * 一律按过期拒绝（旧参谋长下线后、它的晚到指令不能再被执行）。
 * 没活租约时也拒绝（fail-closed：没 lead 就不路由，不猜一个出来）。
 * 传了 holder 时还要核对调用方就是当前 lead（旧 lead 拿着新纪元号
 * 也不能冒充现任 lead 派活）。
 */
export function checkTeamEpoch(home: string, teamId: string, epoch: number, holder?: string): EpochCheck {
  const lease = getTeamLease(home, teamId);
  if (!lease) {
    recordLeaseEvent(home, "team_stale_epoch_rejected", { team_id: teamId, epoch, expected_epoch: 0 });
    return { ok: false, reason: `团队 ${teamId} 现在没有活的 lead 租约，纪元 ${epoch} 的指令不路由` };
  }
  if (holder && lease.lead !== holder) {
    recordLeaseEvent(home, "team_stale_epoch_rejected", { team_id: teamId, epoch, expected_epoch: lease.epoch });
    return { ok: false, reason: `你不是团队 ${teamId} 的当前 lead（现在是 ${lease.lead}），纪元 ${epoch} 的指令不路由` };
  }
  if (lease.epoch !== epoch) {
    recordLeaseEvent(home, "team_stale_epoch_rejected", { team_id: teamId, epoch, expected_epoch: lease.epoch });
    return { ok: false, reason: `纪元过期：这条指令是纪元 ${epoch} 的，当前 lead 纪元是 ${lease.epoch}（lead 已换人）` };
  }
  return { ok: true, lease };
}

/**
 * lead 路由：把一条消息路由给当前 lead。没活租约时拒绝（不猜 lead）；
 * 租约过期时同样拒绝。返回 lead 的 Soul 名，调用方按它投递。
 */
export function routeToLead(home: string, teamId: string): { lead: string; epoch: number } {
  const lease = getTeamLease(home, teamId);
  if (!lease) throw new TeamLeaseError(`团队 ${teamId} 现在没有活的 lead 租约，消息不路由（先拿租约：nyra team lead acquire）`);
  return { lead: lease.lead, epoch: lease.epoch };
}
