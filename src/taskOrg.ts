// src/taskOrg.ts — 任务的组织归属账本（缺口 49 第二批：租户隔离）。
//
// 任务本身是 RunStore 里的运行（src/tasks.ts 的 addTask 建）；组织归属
// 只是执行时的隔离标记，按 run_id 记：~/.nyra/task-orgs.json（原子写
// 0600，只记 run_id 与 org_id 两个字段，不记任务原文）。
//
// 为什么不用 RunState 加字段：RunState 的字段要在 validate allowed 集、
// create() 状态字面量、update() mutable 集三处同步加，改动面大；组织归属
// 只是隔离时的路由标记，单列一本小账本更稳——与任务来源账本
// （taskOrigin.ts，G-P1-10）同款做法。账本丢了也不致命：读不到时按
// “无组织归属”（全局任务）处理；但 addTask 传了 orgId 时一定会写，写
// 失败直接让派发报错，不静默把组织任务当全局任务跑。
import { copyFileSync, existsSync, lstatSync, mkdirSync, openSync, closeSync, writeSync, readFileSync, renameSync, rmSync } from "node:fs";
import {
  copyFile as copyFileAsync, lstat as lstatAsync, mkdir as mkdirAsync,
  open as openAsync, readFile as readFileAsync, rename as renameAsync, rm as rmAsync,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { resolveNyraHome } from "./memory.ts";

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

function backupCorrupt(path: string): void {
  try { copyFileSync(path, `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`); } catch { /* ignore */ }
}

function loadTaskOrgs(home: string | null | undefined): TaskOrgStore {
  const path = taskOrgsPath(home);
  if (!existsSync(path)) return { version: 1, orgs: {} };
  if (lstatSync(path).isSymbolicLink()) throw new TaskOrgError("任务组织账本不能是符号链接");
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    backupCorrupt(path);
    throw new TaskOrgError("任务组织账本损坏，已备份，请检查后恢复");
  }
  if (!isTaskOrgStore(raw)) {
    backupCorrupt(path);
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
  renameSync(tmp, path);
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
  const store = loadTaskOrgs(home);
  applyMarkTaskOrg(store, runId, orgId);
  saveTaskOrgs(home, store);
}

async function backupCorruptAsync(path: string): Promise<void> {
  try { await copyFileAsync(path, `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`); } catch { /* ignore */ }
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
  try {
    raw = JSON.parse(await readFileAsync(path, "utf-8"));
  } catch {
    await backupCorruptAsync(path);
    throw new TaskOrgError("任务组织账本损坏，已备份，请检查后恢复");
  }
  if (!isTaskOrgStore(raw)) {
    await backupCorruptAsync(path);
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
  await renameAsync(tmp, path);
  try { await rmAsync(tmp, { force: true }); } catch { /* already renamed */ }
}

/** markTaskOrg 的 async 等价（第 91 批）：文案/损坏备份/软链拒绝逐字一致。 */
export async function markTaskOrgAsync(home: string | null | undefined, runId: string, orgId: string): Promise<void> {
  const store = await loadTaskOrgsAsync(home);
  applyMarkTaskOrg(store, runId, orgId);
  await saveTaskOrgsAsync(home, store);
}

/** 读一次任务的组织归属：没记过返回 null（调用方按全局任务处理）。账本损坏时同样返回 null，不拦读取。 */
export function readTaskOrg(home: string | null | undefined, runId: string): string | null {
  try {
    const store = loadTaskOrgs(home);
    return store.orgs[runId] ?? null;
  } catch {
    return null;
  }
}

/** 列出某个组织全部有归属的任务 run_id（账本损坏时为空数组）。 */
export function listTaskIdsByOrg(home: string | null | undefined, orgId: string): string[] {
  try {
    const store = loadTaskOrgs(home);
    return Object.entries(store.orgs).filter(([, o]) => o === orgId).map(([runId]) => runId);
  } catch {
    return [];
  }
}
