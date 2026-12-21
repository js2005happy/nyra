//src/taskOrigin.ts — 任务来源账本（G-P1-10）：~/.nyra/task-origins.json 原子写
// 0600，只记 run_id→peer/local；peer 任务工具层走提议门。fail-closed：账本
// 不存在/没记过回 null（按 local），损坏/格式无效/软链/值不认按 peer；写失败抛错。
import { existsSync, lstatSync, mkdirSync, openSync, closeSync, writeSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { renameRetrySync, renameRetryAsync } from "./leafLock.ts";
import { copyCorruptIfUnchangedAsync, copyCorruptIfUnchangedSync, fileFingerprintAsync, fileFingerprintSync } from "./corruptBackup.ts";
import {
  lstat as lstatAsync, mkdir as mkdirAsync,
  open as openAsync, readFile as readFileAsync, readdir as readdirAsync, rm as rmAsync,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { resolveNyraHome } from "./memory.ts";
import { withFileLock, withFileLockAsync } from "./fileLock.ts"; import { canonicalizePath } from "./pathGuard.ts";
import type { TaskOrigin } from "./contentLabels.ts";

export const TASK_ORIGINS_FILE = "task-origins.json";
export const TASK_ORIGINS_MAX_ENTRIES = 500;

export interface TaskOriginStore {
  version: 1;
  origins: Record<string, TaskOrigin>;
}

export class TaskOriginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TaskOriginError";
  }
}

export function taskOriginsPath(home: string | null | undefined): string {
  return join(resolveNyraHome(home ?? undefined), TASK_ORIGINS_FILE);
}

function backupCorrupt(path: string, fp: string): void {
  try { copyCorruptIfUnchangedSync(path, `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp); } catch { /* ignore */ }
}

function loadTaskOrigins(home: string | null | undefined): TaskOriginStore {
  const path = taskOriginsPath(home);
  if (!existsSync(path)) return { version: 1, origins: {} };
  if (lstatSync(path).isSymbolicLink()) throw new TaskOriginError("任务来源账本不能是符号链接");
  let raw: unknown;
  const fp = fileFingerprintSync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    backupCorrupt(path, fp);
    throw new TaskOriginError("任务来源账本损坏，已备份，请检查后恢复");
  }
  if (!isTaskOriginStore(raw)) {
    backupCorrupt(path, fp);
    throw new TaskOriginError("任务来源账本格式无效，已备份");
  }
  return raw;
}

function saveTaskOrigins(home: string | null | undefined, store: TaskOriginStore): void {
  const path = taskOriginsPath(home);
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new TaskOriginError("任务来源账本不能是符号链接");
  const tmp = join(dirname(path), `.task-origins-${process.pid}-${Date.now()}`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(store, null, 2), null, "utf-8");
  } finally { closeSync(fd); }
  renameRetrySync(tmp, path);
  try { rmSync(tmp, { force: true }); } catch { /* already renamed */ }
}

/** 来源账本形状校验核（第 91 批同步/async 共用）。 */
function isTaskOriginStore(raw: unknown): raw is TaskOriginStore {
  return !!raw && typeof raw === "object" && (raw as TaskOriginStore).version === 1 &&
    !!((raw as TaskOriginStore).origins) && typeof (raw as TaskOriginStore).origins === "object";
}

/** 记来源的变更核（第 91 批同步/async 共用）：写入 + 超上限删最旧。 */
function applyMarkTaskOrigin(store: TaskOriginStore, runId: string, origin: TaskOrigin): void {
  store.origins[runId] = origin;
  const keys = Object.keys(store.origins);
  if (keys.length > TASK_ORIGINS_MAX_ENTRIES) {
    for (const k of keys.slice(0, keys.length - TASK_ORIGINS_MAX_ENTRIES)) delete store.origins[k];
  }
}

/**
 * 记一次任务的来源（run_id → origin）。条目超过上限时删最旧的。
 * @deprecated 第 91 批登记：async 路径改用 markTaskOriginAsync；同步版保留兼容。
 */
export function markTaskOrigin(home: string | null | undefined, runId: string, origin: TaskOrigin): void {
  // 112：读-改-写进跨进程锁（此前无锁丢更新），基目录 canonical，超时抛错。
  withFileLock(canonicalizePath(resolveNyraHome(home ?? undefined)), "task-origins", () => { const st = loadTaskOrigins(home); applyMarkTaskOrigin(st, runId, origin); saveTaskOrigins(home, st); }, { label: "任务来源账本" });
}

async function backupCorruptAsync(path: string, fp: string): Promise<void> {
  try { await copyCorruptIfUnchangedAsync(path, `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp); } catch { /* ignore */ }
}

async function loadTaskOriginsAsync(home: string | null | undefined): Promise<TaskOriginStore> {
  const path = taskOriginsPath(home);
  try {
    if ((await lstatAsync(path)).isSymbolicLink()) throw new TaskOriginError("任务来源账本不能是符号链接");
  } catch (err) {
    if (err instanceof TaskOriginError) throw err;
    return { version: 1, origins: {} };
  }
  let raw: unknown;
  const fp = await fileFingerprintAsync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(await readFileAsync(path, "utf-8"));
  } catch {
    await backupCorruptAsync(path, fp);
    throw new TaskOriginError("任务来源账本损坏，已备份，请检查后恢复");
  }
  if (!isTaskOriginStore(raw)) {
    await backupCorruptAsync(path, fp);
    throw new TaskOriginError("任务来源账本格式无效，已备份");
  }
  return raw;
}

async function saveTaskOriginsAsync(home: string | null | undefined, store: TaskOriginStore): Promise<void> {
  const path = taskOriginsPath(home);
  await mkdirAsync(dirname(path), { recursive: true });
  try {
    if ((await lstatAsync(path)).isSymbolicLink()) throw new TaskOriginError("任务来源账本不能是符号链接");
  } catch (err) {
    if (err instanceof TaskOriginError) throw err;
    /* 不存在：正常首写 */
  }
  const tmp = join(dirname(path), `.task-origins-${process.pid}-${Date.now()}`);
  const fh = await openAsync(tmp, "w", 0o600);
  try {
    await fh.writeFile(JSON.stringify(store, null, 2), "utf-8");
  } finally { await fh.close(); }
  await renameRetryAsync(tmp, path);
  try { await rmAsync(tmp, { force: true }); } catch { /* already renamed */ }
}

/** markTaskOrigin 的 async 等价（第 91 批）：文案/损坏备份/软链拒绝逐字一致。 */
export async function markTaskOriginAsync(home: string | null | undefined, runId: string, origin: TaskOrigin): Promise<void> {
  await withFileLockAsync(canonicalizePath(resolveNyraHome(home ?? undefined)), "task-origins", async () => { const st = await loadTaskOriginsAsync(home); applyMarkTaskOrigin(st, runId, origin); await saveTaskOriginsAsync(home, st); }, { label: "任务来源账本" });
}

/**
 * 读一次任务的来源：没记过返回 null（调用方按 local 处理）；
 * 账本读失败或值不认时 fail-closed 返回 "peer"（见文件头注释）。
 */
export function readTaskOrigin(home: string | null | undefined, runId: string): TaskOrigin | null {
  try {
    const store = loadTaskOrigins(home);
    const origin = store.origins[runId];
    if (origin === undefined) return null;
    return origin === "local" || origin === "peer" ? origin : "peer";
  } catch {
    return "peer";
  }
}

//---------------------------------------------------------------------------第 66 批：会话来源解析（记忆抽取围栏用）。第 52 批的 origin 围栏只接了 agent 对话结束那一条抽取路径；dream 夜间扫盘与 `nyra memory extract` 手动提炼读的是落盘会话，手里没有 origin，此前只靠摘要/重读前缀过滤——对端任务（邮件/事件/MCP 派发、a2a 服务端、Bot 访客）的会话文件同样躺在 sessions/ 里，其中的“记住……”会被当成机主表态抽进候选队列。这里把会话来源补齐，三路证据任一命中 peer 即整会话按 peer（与 52 批“peer 会话整体不抽取”同口径）：  1. 会话 id 以 a2a- 开头（a2a 服务端会话的命名约定）；  2. 任一用户回合带 origin:"peer" 标注；  3. tasks/runs 运行记录的 session_id 对上本会话，且该 run 在任务     来源账本里记的是 peer（账本损坏时与 readTaskOrigin 同口径，     对得上的 run 一律按 peer，不洗白）。三路都无证据时按 local（老会话与本机主对话的正常口径，与readTaskOrigin 没记过返回 null、调用方按 local 一致）。---------------------------------------------------------------------------

/** 扫运行记录建会话来源表时每个目录最多看多少个 run（新在前）。 */
export const SESSION_ORIGIN_SCAN_MAX = 5000;

/** 纯函数：只看会话 id 与消息标注判来源（不读盘）。 */
export function sessionOriginFromMessages(
  sessionId: string,
  messages?: readonly Record<string, unknown>[] | null,
): TaskOrigin {
  if (sessionId.startsWith("a2a-")) return "peer";
  if (messages) {
    for (const m of messages) {
      if (m["role"] === "user" && m["origin"] === "peer") return "peer";
    }
  }
  return "local";
}

/**
 * 一次扫 tasks/runs 两个运行目录，建 session_id → origin 表（dream
 * 扫多个会话时建一次复用）。同一会话对上多个 run 时 peer 优先，
 * 不被后读到的 local 覆盖。读不出的运行记录跳过，不抛错。
 * @deprecated 第 95 批登记：async 路径改用 buildSessionOriginMapAsync；同步版保留兼容。
 */
export function buildSessionOriginMap(home: string | null | undefined): Map<string, TaskOrigin> {
  const out = new Map<string, TaskOrigin>();
  let store: TaskOriginStore | null = null;
  let ledgerCorrupt = false;
  try {
    store = loadTaskOrigins(home);
  } catch {
    ledgerCorrupt = true;
  }
  const base = resolveNyraHome(home ?? undefined);
  for (const dir of ["tasks", "runs"]) {
    const root = join(base, dir);
    let names: string[];
    try {
      if (!existsSync(root) || lstatSync(root).isSymbolicLink()) continue;
      //run id 带时间戳前缀，字典序即新旧序；只看最新的一批，防无界扫盘。
      names = readdirSync(root).sort().reverse().slice(0, SESSION_ORIGIN_SCAN_MAX);
    } catch {
      continue;
    }
    for (const name of names) {
      try {
        const statePath = join(root, name, "state.json");
        if (!existsSync(statePath) || lstatSync(statePath).isSymbolicLink()) continue;
        const state = JSON.parse(readFileSync(statePath, "utf-8")) as Record<string, unknown>;
        const sessionId = typeof state["session_id"] === "string" ? state["session_id"] : null;
        const runId = typeof state["run_id"] === "string" ? state["run_id"] : name;
        if (!sessionId) continue;
        const recorded = store?.origins[runId];
        const origin: TaskOrigin = ledgerCorrupt || (recorded !== undefined && recorded !== "local")
          ? "peer"
          : "local";
        if (origin === "peer" || !out.has(sessionId)) out.set(sessionId, origin);
      } catch { /* 单个运行记录读不出就跳过，不拦整表 */ }
    }
  }
  return out;
}

/**
 * 判一个落盘会话的来源：先看 id/消息标注，再对运行记录表。
 * originMap 给了就复用（dream 批量扫），没给就现建一张。
 */
export function resolveSessionOrigin(
  home: string | null | undefined,
  sessionId: string,
  messages?: readonly Record<string, unknown>[] | null,
  originMap?: Map<string, TaskOrigin>,
): TaskOrigin {
  if (sessionOriginFromMessages(sessionId, messages) === "peer") return "peer";
  const map = originMap ?? buildSessionOriginMap(home);
  return map.get(sessionId) === "peer" ? "peer" : "local";
}

/**
 * buildSessionOriginMap 的 async 等价（第 95 批）：扫描上限、peer
 * 优先、账本损坏 fail-closed、单记录读不出跳过，口径与同步版逐字
 * 一致，IO 走 fs/promises。
 */
export async function buildSessionOriginMapAsync(home: string | null | undefined): Promise<Map<string, TaskOrigin>> {
  const out = new Map<string, TaskOrigin>();
  let store: TaskOriginStore | null = null;
  let ledgerCorrupt = false;
  try {
    store = await loadTaskOriginsAsync(home);
  } catch {
    ledgerCorrupt = true;
  }
  const base = resolveNyraHome(home ?? undefined);
  for (const dir of ["tasks", "runs"]) {
    const root = join(base, dir);
    let names: string[];
    try {
      if ((await lstatAsync(root)).isSymbolicLink()) continue;
      names = (await readdirAsync(root)).sort().reverse().slice(0, SESSION_ORIGIN_SCAN_MAX);
    } catch {
      continue;
    }
    for (const name of names) {
      try {
        const statePath = join(root, name, "state.json");
        if ((await lstatAsync(statePath)).isSymbolicLink()) continue;
        const state = JSON.parse(await readFileAsync(statePath, "utf-8")) as Record<string, unknown>;
        const sessionId = typeof state["session_id"] === "string" ? state["session_id"] : null;
        const runId = typeof state["run_id"] === "string" ? state["run_id"] : name;
        if (!sessionId) continue;
        const recorded = store?.origins[runId];
        const origin: TaskOrigin = ledgerCorrupt || (recorded !== undefined && recorded !== "local")
          ? "peer"
          : "local";
        if (origin === "peer" || !out.has(sessionId)) out.set(sessionId, origin);
      } catch { /* 单个运行记录读不出就跳过，不拦整表 */ }
    }
  }
  return out;
}
