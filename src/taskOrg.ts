//src/taskOrg.ts — 任务组织归属账本（缺口 49：租户隔离）：~/.nyra/task-orgs.json
// 原子写 0600，只记 run_id→org_id 不记原文；读不到按无归属，写失败抛错不静默。
import { existsSync, lstatSync, mkdirSync, openSync, closeSync, writeSync, readFileSync, rmSync } from "node:fs";
import { renameRetrySync, renameRetryAsync } from "./leafLock.ts";
import { copyCorruptIfUnchangedAsync, copyCorruptIfUnchangedSync, fileFingerprintAsync, fileFingerprintSync } from "./corruptBackup.ts";
import {
  lstat as lstatAsync, mkdir as mkdirAsync,
  open as openAsync, readFile as readFileAsync, rm as rmAsync,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { resolveNyraHome } from "./memory.ts";
import { withFileLock, withFileLockAsync } from "./fileLock.ts"; import { canonicalizePath } from "./pathGuard.ts";

export const TASK_ORGS_FILE = "task-orgs.json";
export const TASK_ORGS_MAX_ENTRIES = 500;

export interface TaskOrgStore {
  version: 1;
  orgs: Record<string, string>;
}

export class TaskOrgError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TaskOrgError";
  }
}

export function taskOrgsPath(home: string | null | undefined): string {
  return join(resolveNyraHome(home ?? undefined), TASK_ORGS_FILE);
}

function backupCorrupt(path: string, fp: string): void {
  try { copyCorruptIfUnchangedSync(path, `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp); } catch { /* ignore */ }
}

function loadTaskOrgs(home: string | null | undefined): TaskOrgStore {
  const path = taskOrgsPath(home);
  if (!existsSync(path)) return { version: 1, orgs: {} };
  if (lstatSync(path).isSymbolicLink()) throw new TaskOrgError("任务组织账本不能是符号链接");
  let raw: unknown;
  const fp = fileFingerprintSync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    backupCorrupt(path, fp);
    throw new TaskOrgError("任务组织账本损坏，已备份，请检查后恢复");
  }
  if (!isTaskOrgStore(raw)) {
    backupCorrupt(path, fp);
    throw new TaskOrgError("任务组织账本格式无效，已备份");
  }
  return raw;
}

function saveTaskOrgs(home: string | null | undefined, store: TaskOrgStore): void {
  const path = taskOrgsPath(home);
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new TaskOrgError("任务组织账本不能是符号链接");
  const tmp = join(dirname(path), `.task-orgs-${process.pid}-${Date.now()}`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(store, null, 2), null, "utf-8");
  } finally { closeSync(fd); }
  renameRetrySync(tmp, path);
  try { rmSync(tmp, { force: true }); } catch { /* already renamed */ }
}

/** 组织账本形状校验核（第 91 批同步/async 共用）。 */
function isTaskOrgStore(raw: unknown): raw is TaskOrgStore {
  return !!raw && typeof raw === "object" && (raw as TaskOrgStore).version === 1 &&
    !!(raw as TaskOrgStore).orgs && typeof (raw as TaskOrgStore).orgs === "object";
}

/** 记组织归属的变更核（第 91 批同步/async 共用）：写入 + 超上限删最旧。 */
function applyMarkTaskOrg(store: TaskOrgStore, runId: string, orgId: string): void {
  store.orgs[runId] = orgId;
  const keys = Object.keys(store.orgs);
  if (keys.length > TASK_ORGS_MAX_ENTRIES) {
    for (const k of keys.slice(0, keys.length - TASK_ORGS_MAX_ENTRIES)) delete store.orgs[k];
  }
}

/**
 * 记一次任务的组织归属（run_id → org_id）。条目超过上限时删最旧的。
 * @deprecated 第 91 批登记：async 路径改用 markTaskOrgAsync；同步版保留兼容。
 */
export function markTaskOrg(home: string | null | undefined, runId: string, orgId: string): void {
  // 112：读-改-写进跨进程锁（此前无锁丢更新），基目录 canonical，超时抛错。
  withFileLock(canonicalizePath(resolveNyraHome(home ?? undefined)), "task-orgs", () => { const st = loadTaskOrgs(home); applyMarkTaskOrg(st, runId, orgId); saveTaskOrgs(home, st); }, { label: "任务组织账本" });
}

async function backupCorruptAsync(path: string, fp: string): Promise<void> {
  try { await copyCorruptIfUnchangedAsync(path, `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp); } catch { /* ignore */ }
}

async function loadTaskOrgsAsync(home: string | null | undefined): Promise<TaskOrgStore> {
  const path = taskOrgsPath(home);
  try {
    if ((await lstatAsync(path)).isSymbolicLink()) throw new TaskOrgError("任务组织账本不能是符号链接");
  } catch (err) {
    if (err instanceof TaskOrgError) throw err;
    return { version: 1, orgs: {} };
  }
  let raw: unknown;
  const fp = await fileFingerprintAsync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(await readFileAsync(path, "utf-8"));
  } catch {
    await backupCorruptAsync(path, fp);
    throw new TaskOrgError("任务组织账本损坏，已备份，请检查后恢复");
  }
  if (!isTaskOrgStore(raw)) {
    await backupCorruptAsync(path, fp);
    throw new TaskOrgError("任务组织账本格式无效，已备份");
  }
  return raw;
}

async function saveTaskOrgsAsync(home: string | null | undefined, store: TaskOrgStore): Promise<void> {
  const path = taskOrgsPath(home);
  await mkdirAsync(dirname(path), { recursive: true });
  try {
    if ((await lstatAsync(path)).isSymbolicLink()) throw new TaskOrgError("任务组织账本不能是符号链接");
  } catch (err) {
    if (err instanceof TaskOrgError) throw err;
    /* 不存在：正常首写 */
  }
  const tmp = join(dirname(path), `.task-orgs-${process.pid}-${Date.now()}`);
  const fh = await openAsync(tmp, "w", 0o600);
  try {
    await fh.writeFile(JSON.stringify(store, null, 2), "utf-8");
  } finally { await fh.close(); }
  await renameRetryAsync(tmp, path);
  try { await rmAsync(tmp, { force: true }); } catch { /* already renamed */ }
}

/** markTaskOrg 的 async 等价（第 91 批）：文案/损坏备份/软链拒绝逐字一致。 */
export async function markTaskOrgAsync(home: string | null | undefined, runId: string, orgId: string): Promise<void> {
  await withFileLockAsync(canonicalizePath(resolveNyraHome(home ?? undefined)), "task-orgs", async () => { const st = await loadTaskOrgsAsync(home); applyMarkTaskOrg(st, runId, orgId); await saveTaskOrgsAsync(home, st); }, { label: "任务组织账本" });
}

/** 读归属的取值核（第 101 批同步/async 共用）：没记过返回 null。 */
function pickTaskOrg(store: TaskOrgStore, runId: string): string | null {
  return store.orgs[runId] ?? null;
}

/** 按组织列 run_id 的筛选核（第 101 批同步/async 共用）：账本顺序不变。 */
function filterTaskIdsByOrg(store: TaskOrgStore, orgId: string): string[] {
  return Object.entries(store.orgs).filter(([, o]) => o === orgId).map(([runId]) => runId);
}

/**
 * 读一次任务的组织归属：没记过返回 null（调用方按全局任务处理）。账本损坏时同样返回 null，不拦读取。
 * @deprecated 第 101 批登记：async 路径改用 readTaskOrgAsync；同步版保留兼容。
 */
export function readTaskOrg(home: string | null | undefined, runId: string): string | null {
  try {
    return pickTaskOrg(loadTaskOrgs(home), runId);
  } catch {
    return null;
  }
}

/** readTaskOrg 的 async 等价（第 101 批）：取值核共用，损坏/软链同样吞错返回 null，不拦读取。 */
export async function readTaskOrgAsync(home: string | null | undefined, runId: string): Promise<string | null> {
  try {
    return pickTaskOrg(await loadTaskOrgsAsync(home), runId);
  } catch {
    return null;
  }
}

/**
 * 列出某个组织全部有归属的任务 run_id（账本损坏时为空数组）。
 * @deprecated 第 101 批登记：async 路径改用 listTaskIdsByOrgAsync；同步版保留兼容。
 */
export function listTaskIdsByOrg(home: string | null | undefined, orgId: string): string[] {
  try {
    return filterTaskIdsByOrg(loadTaskOrgs(home), orgId);
  } catch {
    return [];
  }
}

/** listTaskIdsByOrg 的 async 等价（第 101 批）：筛选核共用，损坏/软链同样吞错返回空数组。 */
export async function listTaskIdsByOrgAsync(home: string | null | undefined, orgId: string): Promise<string[]> {
  try {
    return filterTaskIdsByOrg(await loadTaskOrgsAsync(home), orgId);
  } catch {
    return [];
  }
}
