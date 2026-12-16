// src/circles.ts — 缺口 34：Circles 信任圈与跨实例准入（扩展缺口 12）。
//
// 默认全封闭：只有被引入信任圈的身份能给 agent 发任务。准入即能力——
// 圈外消息在网关层直接丢弃，不进 agent 上下文、不耗 token（对方是
// “收到后拒绝”，Nyra 是“看不见”）。
//
// 与缺口 38 的关系（不要混淆）：
// - 缺口 38 的圈是“分组圈”（friends.json 里的 circles 列表 + 每好友
//   一个 circle 字段）：决定“我主动发给谁、共享给谁”，不决定谁能发任务。
// - 本批的圈是“准入圈”（circles.json）：决定“谁有资格发任务”。成员
//   只记好友名（friends.json 里已有的身份），不另起一套身份体系；
//   入圈的前提是已批准、未拉黑的好友（双向握手已过）。
// - 分组圈 default 不是准入圈：刚加的好友只在 default 分组里，不自动
//   获得发任务资格，须另行引进信任圈。
//
// 团队规则：团队成员是本机内部 agent（Soul agent id），走参谋长分派，
// 不经过网关准入；圈只管外部来信（渠道消息、对端呼叫、邮件）。
// 邮件入口（缺口 22）不归圈管：它有自己的白名单发件人 + 审批双保险，
// 本批只核对已落地、写进文档，不重做。
//
// 安全边界：
// - 账本 ~/.nyra/circles.json 原子写 0600，损坏先备份再抛错；
// - 引入只能由机主或已在该圈里的成员发起，引入/撤销都进证据链与
//   peer-audit.jsonl（谁引入的、何时、通过什么渠道）；
// - 撤销后该身份立即失去准入：网关丢弃其消息、互问/交接/分享拒绝；
//   历史证据与审计不删（不可变审计），但不再向该身份提供新上下文；
// - 热路径（网关预过滤、互问/交接门）上的账本读失败一律按“不准入”
//   处理（fail-closed），不抛错、不放行。
//
// 第 88 批：同步读写面补 Async 双生（87 批登记 circles 无 async 面）。
// 判定/校验/组装抽成共用核心，文案、损坏备份、fail-closed 口径逐字
// 一致；写临界区（读-改-写）同步与 async 共用同一把目录锁
// （.circles-ledger.lock，owner/stale/超时口径同 fileLock）跨进程
// 互斥——此前账本无锁、多进程 last-writer-wins，本批同步面一并进锁
// （拿不到锁 10 秒超时抛错，fail-closed，不假装写成功）。读侧不加锁
// （rename 原子写读不到撕裂）。同步面登记 @deprecated 保留兼容，
// 生产调用方切换另批（登记残余）。
// 第 89 批：生产 async 调用方全切 Async 双生（网关/Bot 入站预过滤、
// peer/agui/sessionSearch/hitlCli/peerCard 分享准入、groupSession
// async 面、session 委派、本文件 CLI handler）；依赖面补 Async 双生
// 并在双生内改调（loadFriendBookAsync/appendPeerAuditAsync/
// recordAdmissionAsync/RunStore.createAsync+appendEventAsync+
// setStatusAsync）。残余（同步上下文保留，守卫钉死）：本文件同步
// 定义内部互调、botScreen/botTakeover/session/groupSession 同步
// 公开定义内部互调——同步签名无法 await，删/翻须先确认无外部同步
// 调用方。
import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import {
  chmod as chmodAsync, mkdir as mkdirAsync, open as openAsync,
  readFile as readFileAsync, rename as renameAsync, rm as rmAsync,
  stat as statAsync, writeFile as writeFileAsync,
} from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { resolveNyraHome } from "./memory.ts";
import { resolveHome } from "./version.ts";
import { FileLockError, isPidAlive, withFileLock } from "./fileLock.ts";
import { RunStore } from "./runs.ts";
import { appendPeerAudit, appendPeerAuditAsync } from "./peer.ts";
import { recordAdmission, recordAdmissionAsync } from "./admission.ts";
import { CIRCLE_NAME_RE, findFriend, isFriend, loadFriendBook, loadFriendBookAsync } from "./peerCard.ts";

export const CIRCLES_FILE = "circles.json";
export const OWNER_IDENTITY = "owner";
export const GROUP_DEFAULT_CIRCLE = "default";
export const CIRCLE_CHANNELS = ["telegram", "discord", "slack", "whatsapp"] as const;

export class CircleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CircleError";
  }
}

export interface CircleMember {
  /** 好友名（friends.json 里的身份，不另存名片与地址）。 */
  identity: string;
  kind: "friend";
  invited_by: string;
  invited_at: string;
  /** 引入渠道：cli / telegram / discord / slack / whatsapp / mail。 */
  channel: string;
}

export interface TrustCircle {
  name: string;
  description: string;
  created_at: string;
  created_by: string;
  members: CircleMember[];
}

export interface ChannelBinding {
  channel: string;
  /** 平台侧发件人 id（Telegram 用户 id、Discord 用户 id 等）。 */
  sender: string;
  /** 绑到的身份：好友名，或 "owner"（机主本人）。 */
  identity: string;
  bound_at: string;
  bound_by: string;
}

export interface CircleBook {
  version: 1;
  circles: TrustCircle[];
  bindings: ChannelBinding[];
  /**
   * H6：删圈墓碑——删掉的圈只留这一条（名字 + 删除时间 + 谁删的）。
   * 建同名圈是用户显式决定：清掉墓碑继续建，并记 circle_recreated 审计；
   * 任何重扫/同步都不许悄悄把删掉的圈建回来。
   */
  deleted?: { name: string; deleted_at: string; by: string }[];
}

function circlesPath(home: string): string {
  return join(resolveNyraHome(home), CIRCLES_FILE);
}

function ensureHomeDir(home: string): string {
  const dir = resolveNyraHome(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    try { chmodSync(dir, 0o700); } catch { /* ignore */ }
  }
  return dir;
}

function writeJsonAtomic(home: string, filename: string, data: string): void {
  const dir = ensureHomeDir(home);
  const path = join(dir, filename);
  const tmp = join(dir, `.${filename}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, data, null, "utf-8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(tmp, path);
  } catch (err) {
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

async function ensureHomeDirAsync(home: string): Promise<string> {
  const dir = resolveNyraHome(home);
  await mkdirAsync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    try { await chmodAsync(dir, 0o700); } catch { /* ignore */ }
  }
  return dir;
}

/** writeJsonAtomic 的 async 等价（第 88 批）：tmp 0600 + fsync + rename，口径同同步版。 */
async function writeJsonAtomicAsync(home: string, filename: string, data: string): Promise<void> {
  const dir = await ensureHomeDirAsync(home);
  const path = join(dir, filename);
  const tmp = join(dir, `.${filename}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  const fh = await openAsync(tmp, "w", 0o600);
  try {
    await fh.writeFile(data, "utf-8");
    await fh.sync();
  } finally {
    await fh.close();
  }
  try {
    await renameAsync(tmp, path);
  } catch (err) {
    try { await rmAsync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// 账本写锁（第 88 批）：同步与 async 共用同一把目录锁 .circles-ledger.lock，
// 护「读-改-写」临界区；owner/stale/超时口径同 fileLock.acquireFileLock，
// async 版轮询不阻塞事件循环。读侧不加锁（rename 原子写读不到撕裂）。
// ---------------------------------------------------------------------------

const CIRCLES_LOCK_NAME = "circles-ledger";
const CIRCLES_LOCK_LABEL = "信任圈账本";

function withCirclesLock<T>(home: string, fn: () => T): T {
  return withFileLock(resolveNyraHome(home), CIRCLES_LOCK_NAME, fn, { label: CIRCLES_LOCK_LABEL });
}

async function readCirclesLockOwnerAsync(dir: string): Promise<{ pid: number; createdAt: number; token: string } | null> {
  try {
    const raw = JSON.parse(await readFileAsync(join(dir, "owner.json"), "utf-8")) as Partial<{ pid: number; createdAt: number; token: string }>;
    if (typeof raw.pid !== "number" || typeof raw.createdAt !== "number") return null;
    return { pid: raw.pid, createdAt: raw.createdAt, token: typeof raw.token === "string" ? raw.token : "" };
  } catch {
    return null;
  }
}

/** 拿信任圈账本锁（async 版，语义同 fileLock.acquireFileLock、与同步版同一把锁）；返回 async 释放函数。 */
async function acquireCirclesLockAsync(home: string): Promise<() => Promise<void>> {
  const base = resolveHome(resolveNyraHome(home));
  await mkdirAsync(base, { recursive: true });
  const dir = join(base, `.${CIRCLES_LOCK_NAME}.lock`);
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
        const cur = await readCirclesLockOwnerAsync(grave);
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
      const owner = await readCirclesLockOwnerAsync(dir);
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
        const cur = await readCirclesLockOwnerAsync(grave);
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
        throw new FileLockError(`${CIRCLES_LOCK_LABEL}正被另一进程占用（.${CIRCLES_LOCK_NAME}.lock），${timeoutMs / 1000} 秒内没拿到锁；稍后重试，不要手动删锁目录（stale 锁会自动回收）。`);
      }
      await new Promise((r) => setTimeout(r, 10));
    }
  }
}

async function withCirclesLockAsync<T>(home: string, fn: () => Promise<T>): Promise<T> {
  const release = await acquireCirclesLockAsync(home);
  try {
    return await fn();
  } finally {
    await release();
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function nowIso(): string {
  return new Date().toISOString();
}

/** 账本 JSON 损坏标记：调用方先把原文件备份到 backup 再抛 CircleError（结构不对不备份，口径同旧版）。 */
class CorruptCircleBook extends Error {
  constructor(readonly backup: string, message: string) {
    super(message);
    this.name = "CorruptCircleBook";
  }
}

/** 解圈账本文本（同步/async 共用核心）：损坏/结构不对的文案逐字同旧版。 */
function decodeCircleBook(text: string, path: string): CircleBook {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    const backup = `${path}.corrupt-${Date.now()}`;
    throw new CorruptCircleBook(backup, `${CIRCLES_FILE} 已损坏，已备份到 ${backup}，请检查后再试：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isPlainObject(parsed) || !Array.isArray(parsed["circles"]) || !Array.isArray(parsed["bindings"])) {
    throw new CircleError(`${CIRCLES_FILE} 结构不对（须含 circles 与 bindings 两个列表）`);
  }
  // H6：删圈墓碑跟着账本走——形状不对的墓碑行丢掉，不拖垮整个账本。
  let deleted: { name: string; deleted_at: string; by: string }[] | undefined;
  if (Array.isArray(parsed["deleted"])) {
    const kept = (parsed["deleted"] as unknown[]).filter((d): d is { name: string; deleted_at: string; by: string } => {
      return !!d && typeof d === "object" &&
        typeof (d as { name?: unknown }).name === "string" &&
        typeof (d as { deleted_at?: unknown }).deleted_at === "string" &&
        typeof (d as { by?: unknown }).by === "string";
    });
    if (kept.length) deleted = kept;
  }
  return { version: 1, circles: parsed["circles"] as TrustCircle[], bindings: parsed["bindings"] as ChannelBinding[], ...(deleted ? { deleted } : {}) };
}

/**
 * 读圈账本：没有返回空账本；损坏先备份再抛错（不静默重建）。
 * @deprecated 第 88 批登记：async 路径改用 loadCircleBookAsync；同步版保留兼容。
 */
export function loadCircleBook(home: string): CircleBook {
  const path = circlesPath(home);
  if (!existsSync(path)) return { version: 1, circles: [], bindings: [] };
  try {
    return decodeCircleBook(readFileSync(path, "utf-8"), path);
  } catch (err) {
    if (err instanceof CorruptCircleBook) {
      try { renameSync(path, err.backup); } catch { /* ignore */ }
      throw new CircleError(err.message);
    }
    throw err;
  }
}

/** loadCircleBook 的 async 等价（第 88 批）：损坏备份/文案口径同同步版。 */
export async function loadCircleBookAsync(home: string): Promise<CircleBook> {
  const path = circlesPath(home);
  let text: string;
  try {
    text = await readFileAsync(path, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { version: 1, circles: [], bindings: [] };
    throw err;
  }
  try {
    return decodeCircleBook(text, path);
  } catch (err) {
    if (err instanceof CorruptCircleBook) {
      try { await renameAsync(path, err.backup); } catch { /* ignore */ }
      throw new CircleError(err.message);
    }
    throw err;
  }
}

/** @deprecated 第 88 批登记：async 路径改用 saveCircleBookAsync；同步版保留兼容。 */
export function saveCircleBook(home: string, book: CircleBook): void {
  writeJsonAtomic(home, CIRCLES_FILE, JSON.stringify(book, null, 2) + "\n");
}

/** saveCircleBook 的 async 等价（第 88 批）：原子写 0600，口径同同步版。 */
export async function saveCircleBookAsync(home: string, book: CircleBook): Promise<void> {
  await writeJsonAtomicAsync(home, CIRCLES_FILE, JSON.stringify(book, null, 2) + "\n");
}

export function findCircle(book: CircleBook, name: string): TrustCircle | null {
  return book.circles.find((c) => c.name === name) ?? null;
}

function validateCircleName(name: string): void {
  if (!CIRCLE_NAME_RE.test(name)) throw new CircleError(`圈名只认字母数字、下划线或连字符（最多 32 字），当前是 ${JSON.stringify(name)}`);
  if (name === GROUP_DEFAULT_CIRCLE) throw new CircleError("default 是分组默认圈，不是准入圈：信任圈须另建一个名字（刚加的好友不自动获得发任务资格）");
}

/**
 * 写操作落盘后的副作用清单（第 88 批共用核心）：核心只算清单，同步/async
 * 包装在释放账本锁后按同一顺序执行（第 89 批 async 包装走依赖 Async 面）。
 */
type CircleEffect =
  | { kind: "audit"; entry: Record<string, unknown> }
  | { kind: "event"; type: string; fields: Record<string, unknown> }
  | { kind: "admission"; input: Parameters<typeof recordAdmission>[1] };

function runCircleEffects(home: string, effects: CircleEffect[]): void {
  for (const effect of effects) {
    if (effect.kind === "audit") appendPeerAudit(home, effect.entry);
    else if (effect.kind === "event") recordCircleEvent(home, effect.type, effect.fields);
    else recordAdmission(home, effect.input);
  }
}

/** runCircleEffects 的 async 等价（第 89 批）：顺序同同步版，依赖走 Async 面。 */
async function runCircleEffectsAsync(home: string, effects: CircleEffect[]): Promise<void> {
  for (const effect of effects) {
    if (effect.kind === "audit") await appendPeerAuditAsync(home, effect.entry);
    else if (effect.kind === "event") await recordCircleEventAsync(home, effect.type, effect.fields);
    else await recordAdmissionAsync(home, effect.input);
  }
}

/** 圈操作单独建一条只记 circle_* 事件的运行（与好友事件同款做法）。 */
function recordCircleEvent(home: string, type: string, fields: Record<string, unknown>): string | null {
  try {
    const store = new RunStore(join(resolveNyraHome(home), "runs"));
    const state = store.create(`信任圈：${type}`, "circle", process.cwd(), "readonly", 1, "running");
    store.appendEvent(state.run_id, type, fields);
    store.setStatus(state.run_id, "completed_unverified");
    return state.run_id;
  } catch {
    return null;
  }
}

/** recordCircleEvent 的 async 等价（第 89 批）：失败回 null 口径同同步版。 */
async function recordCircleEventAsync(home: string, type: string, fields: Record<string, unknown>): Promise<string | null> {
  try {
    const store = new RunStore(join(resolveNyraHome(home), "runs"));
    const state = await store.createAsync(`信任圈：${type}`, "circle", process.cwd(), "readonly", 1, "running");
    await store.appendEventAsync(state.run_id, type, fields);
    await store.setStatusAsync(state.run_id, "completed_unverified");
    return state.run_id;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 圈的创建 / 删除 / 列出
// ---------------------------------------------------------------------------

/** 建圈核心（第 88 批共用）：只改内存账本并算副作用清单，落盘由包装做。 */
function createCircleInBook(book: CircleBook, name: string, opts?: { description?: string | undefined; by?: string }): { circle: TrustCircle; effects: CircleEffect[] } {
  validateCircleName(name);
  const by = opts?.by ?? OWNER_IDENTITY;
  if (findCircle(book, name)) throw new CircleError(`圈 ${name} 已存在`);
  // H6：同名圈有墓碑时，建圈是用户显式决定：清掉墓碑继续建，并记审计。
  const tombIdx = (book.deleted ?? []).findIndex((d) => d.name === name);
  if (tombIdx >= 0) {
    book.deleted!.splice(tombIdx, 1);
    if (!book.deleted!.length) delete book.deleted;
  }
  const circle: TrustCircle = {
    name,
    description: (opts?.description ?? "").slice(0, 200),
    created_at: nowIso(),
    created_by: by,
    members: [],
  };
  book.circles.push(circle);
  const effects: CircleEffect[] = [
    { kind: "audit", entry: { action: "circle_created", circle: name, by } },
    { kind: "event", type: "circle_created", fields: { circle: name, by } },
  ];
  if (tombIdx >= 0) {
    effects.push(
      { kind: "audit", entry: { action: "circle_recreated", circle: name, by } },
      { kind: "event", type: "circle_recreated", fields: { circle: name, by } },
    );
  }
  return { circle, effects };
}

/**
 * 建信任圈（机主操作；分组圈 default 不可建为准入圈）。
 * @deprecated 第 88 批登记：async 路径改用 createCircleAsync；同步版保留兼容。
 */
export function createCircle(home: string, name: string, opts?: { description?: string | undefined; by?: string }): TrustCircle {
  validateCircleName(name);
  const { circle, effects } = withCirclesLock(home, () => {
    const book = loadCircleBook(home);
    const made = createCircleInBook(book, name, opts);
    saveCircleBook(home, book);
    return made;
  });
  runCircleEffects(home, effects);
  return circle;
}

/** createCircle 的 async 等价（第 88 批）：与同步版同一把账本锁、同一核心。 */
export async function createCircleAsync(home: string, name: string, opts?: { description?: string | undefined; by?: string }): Promise<TrustCircle> {
  validateCircleName(name);
  const { circle, effects } = await withCirclesLockAsync(home, async () => {
    const book = await loadCircleBookAsync(home);
    const made = createCircleInBook(book, name, opts);
    await saveCircleBookAsync(home, book);
    return made;
  });
  await runCircleEffectsAsync(home, effects);
  return circle;
}

/** 删圈核心（第 88 批共用）：只改内存账本并算副作用清单。 */
function deleteCircleFromBook(book: CircleBook, name: string, by?: string): CircleEffect[] {
  const who = by ?? OWNER_IDENTITY;
  const circle = findCircle(book, name);
  if (!circle) throw new CircleError(`没有这个圈：${name}`);
  if (circle.members.length) {
    throw new CircleError(`圈 ${name} 里还有成员：先把他们撤销（nyra circle revoke ${name} <好友名> --yes）再删`);
  }
  book.circles = book.circles.filter((c) => c.name !== name);
  // H6：删圈写墓碑——账本里不再有这个圈，但“删过”这个事实留下来。
  // 同名重建是用户显式决定（createCircle 里清墓碑 + 记 circle_recreated）；
  // 任何重扫/同步都不许悄悄把删掉的圈建回来。
  if (!book.deleted) book.deleted = [];
  book.deleted = book.deleted.filter((d) => d.name !== name);
  book.deleted.push({ name, deleted_at: nowIso(), by: who });
  return [
    { kind: "audit", entry: { action: "circle_deleted", circle: name, by: who } },
    { kind: "event", type: "circle_deleted", fields: { circle: name, by: who } },
  ];
}

/**
 * 删信任圈（须先移空成员；分组圈不受影响，仍可另行删除）。
 * @deprecated 第 88 批登记：async 路径改用 deleteCircleAsync；同步版保留兼容。
 */
export function deleteCircle(home: string, name: string, by?: string): void {
  const effects = withCirclesLock(home, () => {
    const book = loadCircleBook(home);
    const made = deleteCircleFromBook(book, name, by);
    saveCircleBook(home, book);
    return made;
  });
  runCircleEffects(home, effects);
}

/** deleteCircle 的 async 等价（第 88 批）：与同步版同一把账本锁、同一核心。 */
export async function deleteCircleAsync(home: string, name: string, by?: string): Promise<void> {
  const effects = await withCirclesLockAsync(home, async () => {
    const book = await loadCircleBookAsync(home);
    const made = deleteCircleFromBook(book, name, by);
    await saveCircleBookAsync(home, book);
    return made;
  });
  await runCircleEffectsAsync(home, effects);
}

/** @deprecated 第 88 批登记：async 路径改用 listCirclesAsync；同步版保留兼容。 */
export function listCircles(home: string): TrustCircle[] {
  return loadCircleBook(home).circles;
}

/** listCircles 的 async 等价（第 88 批）。 */
export async function listCirclesAsync(home: string): Promise<TrustCircle[]> {
  return (await loadCircleBookAsync(home)).circles;
}

// ---------------------------------------------------------------------------
// 引入 / 撤销：准入只能由机主或已在该圈里的成员发起
// ---------------------------------------------------------------------------

/** 引入核心（第 88 批共用）：好友账本经 loadFriends 惰性读入（惰性保报错先后与旧版一致；async 包装预检后预载）。 */
function inviteToCircleInBook(
  book: CircleBook,
  loadFriends: () => ReturnType<typeof loadFriendBook>,
  opts: { circle: string; identity: string; by?: string | undefined; channel?: string | undefined },
): { member: CircleMember; effects: CircleEffect[] } {
  const by = opts.by ?? OWNER_IDENTITY;
  const channel = opts.channel ?? "cli";
  const circle = findCircle(book, opts.circle);
  if (!circle) throw new CircleError(`没有这个圈：${opts.circle}（先跑 nyra circle create ${opts.circle}）`);
  if (by !== OWNER_IDENTITY) {
    const inviter = circle.members.find((m) => m.identity === by);
    if (!inviter) throw new CircleError(`${by} 不在 ${opts.circle} 圈里：引入只能由机主或已在该圈里的成员发起`);
  }
  const entry = findFriend(loadFriends(), opts.identity);
  if (!entry) throw new CircleError(`好友账本里没有 ${opts.identity}：先加好友（nyra peer add / request + accept）再引进圈`);
  if (!isFriend(entry)) {
    const state = entry.blocked ? "已拉黑" : "还不是好友（须先批准对方的请求）";
    throw new CircleError(`${opts.identity} ${state}：入圈的前提是已批准、未拉黑的好友`);
  }
  if (circle.members.some((m) => m.identity === opts.identity)) {
    throw new CircleError(`${opts.identity} 已在 ${opts.circle} 圈里`);
  }
  const member: CircleMember = {
    identity: opts.identity,
    kind: "friend",
    invited_by: by,
    invited_at: nowIso(),
    channel,
  };
  circle.members.push(member);
  return {
    member,
    effects: [
      { kind: "audit", entry: { action: "circle_invited", circle: opts.circle, peer: opts.identity, by, channel } },
      { kind: "event", type: "circle_invited", fields: { circle: opts.circle, peer: opts.identity, by, channel } },
      // G-P2-2：进圈记进统一准入账本（写失败不破坏入圈本身）。
      { kind: "admission", input: { kind: "member_joined", actor: by, subject: opts.identity, circle: opts.circle, role: "friend", detail: `channel ${channel}` } },
    ],
  };
}

/**
 * 引入一名已批准、未拉黑的好友进圈（成员只记好友名，不另存身份）。
 * @deprecated 第 88 批登记：async 路径改用 inviteToCircleAsync；同步版保留兼容。
 */
export function inviteToCircle(home: string, opts: { circle: string; identity: string; by?: string | undefined; channel?: string | undefined }): CircleMember {
  const { member, effects } = withCirclesLock(home, () => {
    const book = loadCircleBook(home);
    const made = inviteToCircleInBook(book, () => loadFriendBook(home), opts);
    saveCircleBook(home, book);
    return made;
  });
  runCircleEffects(home, effects);
  return member;
}

/** inviteToCircle 的 async 等价（第 88 批）：与同步版同一把账本锁、同一核心；第 89 批好友账本走 loadFriendBookAsync（圈/引入者预检先行，保报错先后）。 */
export async function inviteToCircleAsync(home: string, opts: { circle: string; identity: string; by?: string | undefined; channel?: string | undefined }): Promise<CircleMember> {
  const { member, effects } = await withCirclesLockAsync(home, async () => {
    const book = await loadCircleBookAsync(home);
    const by = opts.by ?? OWNER_IDENTITY;
    const circle = findCircle(book, opts.circle);
    if (!circle) throw new CircleError(`没有这个圈：${opts.circle}（先跑 nyra circle create ${opts.circle}）`);
    if (by !== OWNER_IDENTITY && !circle.members.some((m) => m.identity === by)) {
      throw new CircleError(`${by} 不在 ${opts.circle} 圈里：引入只能由机主或已在该圈里的成员发起`);
    }
    const friendBook = await loadFriendBookAsync(home);
    const made = inviteToCircleInBook(book, () => friendBook, opts);
    await saveCircleBookAsync(home, book);
    return made;
  });
  await runCircleEffectsAsync(home, effects);
  return member;
}

/** 撤销核心（第 88 批共用）：只改内存账本并算副作用清单。 */
function revokeFromCircleInBook(book: CircleBook, circleName: string, identity: string, by?: string): CircleEffect[] {
  const who = by ?? OWNER_IDENTITY;
  const circle = findCircle(book, circleName);
  if (!circle) throw new CircleError(`没有这个圈：${circleName}`);
  const idx = circle.members.findIndex((m) => m.identity === identity);
  if (idx < 0) throw new CircleError(`${identity} 不在 ${circleName} 圈里`);
  circle.members.splice(idx, 1);
  return [
    { kind: "audit", entry: { action: "circle_revoked", circle: circleName, peer: identity, by: who } },
    { kind: "event", type: "circle_revoked", fields: { circle: circleName, peer: identity, by: who } },
    // G-P2-2：离圈记进统一准入账本（写失败不破坏撤销本身）。
    { kind: "admission", input: { kind: "member_left", actor: who, subject: identity, circle: circleName } },
  ];
}

/**
 * 撤销一名成员（撤销后立即失去准入；历史证据与审计不删）。
 * @deprecated 第 88 批登记：async 路径改用 revokeFromCircleAsync；同步版保留兼容。
 */
export function revokeFromCircle(home: string, circleName: string, identity: string, by?: string): void {
  const effects = withCirclesLock(home, () => {
    const book = loadCircleBook(home);
    const made = revokeFromCircleInBook(book, circleName, identity, by);
    saveCircleBook(home, book);
    return made;
  });
  runCircleEffects(home, effects);
}

/** revokeFromCircle 的 async 等价（第 88 批）：与同步版同一把账本锁、同一核心。 */
export async function revokeFromCircleAsync(home: string, circleName: string, identity: string, by?: string): Promise<void> {
  const effects = await withCirclesLockAsync(home, async () => {
    const book = await loadCircleBookAsync(home);
    const made = revokeFromCircleInBook(book, circleName, identity, by);
    await saveCircleBookAsync(home, book);
    return made;
  });
  await runCircleEffectsAsync(home, effects);
}

function memberCirclesInBook(book: CircleBook, identity: string): string[] {
  return book.circles.filter((c) => c.members.some((m) => m.identity === identity)).map((c) => c.name);
}

/**
 * 该身份在哪些圈里（机主不在任何圈里也照样准入，见 isAdmitted）。
 * @deprecated 第 88 批登记：async 路径改用 memberCirclesAsync；同步版保留兼容。
 */
export function memberCircles(home: string, identity: string): string[] {
  return memberCirclesInBook(loadCircleBook(home), identity);
}

/** memberCircles 的 async 等价（第 88 批）。 */
export async function memberCirclesAsync(home: string, identity: string): Promise<string[]> {
  return memberCirclesInBook(await loadCircleBookAsync(home), identity);
}

// ---------------------------------------------------------------------------
// 准入判定（热路径：账本读失败一律按“不准入”处理，不抛错）
// ---------------------------------------------------------------------------

/**
 * 身份有没有发任务的资格：机主永远有；好友须已批准、未拉黑且在任一圈里。
 * @deprecated 第 88 批登记：async 路径改用 isAdmittedAsync；同步版保留兼容。
 */
export function isAdmitted(home: string, identity: string): boolean {
  try {
    if (identity === OWNER_IDENTITY) return true;
    const friendBook = loadFriendBook(home);
    const entry = findFriend(friendBook, identity);
    if (!entry || !isFriend(entry)) return false;
    return memberCircles(home, identity).length > 0;
  } catch {
    return false;
  }
}

/** isAdmitted 的 async 等价（第 88 批）：热路径 fail-closed 口径同同步版；第 89 批好友账本走 loadFriendBookAsync。 */
export async function isAdmittedAsync(home: string, identity: string): Promise<boolean> {
  try {
    if (identity === OWNER_IDENTITY) return true;
    const friendBook = await loadFriendBookAsync(home);
    const entry = findFriend(friendBook, identity);
    if (!entry || !isFriend(entry)) return false;
    return (await memberCirclesAsync(home, identity)).length > 0;
  } catch {
    return false;
  }
}

/** 准入详情核心（第 88 批共用）：圈账本经 loadBook 惰性读入，保报错先后与旧版一致。 */
function admissionDetailCore(
  friendBook: ReturnType<typeof loadFriendBook>,
  loadBook: () => CircleBook,
  identity: string,
): { admitted: boolean; reason: string; circles: string[] } {
  if (identity === OWNER_IDENTITY) {
    return { admitted: true, reason: "机主本人，永远准入", circles: [] };
  }
  const entry = findFriend(friendBook, identity);
  if (!entry) return { admitted: false, reason: `好友账本里没有 ${identity}`, circles: [] };
  if (entry.blocked) return { admitted: false, reason: `${identity} 已拉黑`, circles: [] };
  if (!isFriend(entry)) return { admitted: false, reason: `${identity} 还不是好友（须先批准对方的请求）`, circles: [] };
  const circles = memberCirclesInBook(loadBook(), identity);
  if (!circles.length) return { admitted: false, reason: `${identity} 不在任何信任圈里（先跑 nyra circle invite <圈名> ${identity}）`, circles: [] };
  return { admitted: true, reason: `在信任圈里：${circles.join("、")}`, circles };
}

/**
 * 准入详情（CLI check 用：账本损坏时抛错，不静默当成“不准入”）。
 * @deprecated 第 88 批登记：async 路径改用 admissionDetailAsync；同步版保留兼容。
 */
export function admissionDetail(home: string, identity: string): { admitted: boolean; reason: string; circles: string[] } {
  if (identity === OWNER_IDENTITY) {
    return { admitted: true, reason: "机主本人，永远准入", circles: [] };
  }
  return admissionDetailCore(loadFriendBook(home), () => loadCircleBook(home), identity);
}

/** admissionDetail 的 async 等价（第 88 批）：账本损坏照样抛错；第 89 批好友账本走 loadFriendBookAsync。 */
export async function admissionDetailAsync(home: string, identity: string): Promise<{ admitted: boolean; reason: string; circles: string[] }> {
  if (identity === OWNER_IDENTITY) {
    return { admitted: true, reason: "机主本人，永远准入", circles: [] };
  }
  const friendBook = await loadFriendBookAsync(home);
  const entry = findFriend(friendBook, identity);
  // 圈账本只在好友校验全过后才读（同 admissionDetailCore 的惰性口径）。
  const book = entry && !entry.blocked && isFriend(entry) ? await loadCircleBookAsync(home) : null;
  return admissionDetailCore(friendBook, () => book!, identity);
}

// ---------------------------------------------------------------------------
// 渠道发件人 → 身份绑定（网关预过滤认发件人 id，不认名字）
// ---------------------------------------------------------------------------

function validateChannel(channel: string): void {
  if (!(CIRCLE_CHANNELS as readonly string[]).includes(channel)) {
    throw new CircleError(`渠道只认 telegram / discord / slack / whatsapp，当前是 ${JSON.stringify(channel)}`);
  }
}

function validateSender(sender: string): void {
  if (!sender.trim()) throw new CircleError("发件人 id 不能为空");
  if (sender.length > 128) throw new CircleError("发件人 id 太长（最多 128 字）");
}

/** 绑定前校验核心（第 88 批共用）：渠道/发件人/好友身份，报错先后与旧版一致。 */
function validateBindTargetCore(opts: { channel: string; sender: string; identity: string; by?: string }, friendBook: ReturnType<typeof loadFriendBook> | null): void {
  validateChannel(opts.channel);
  validateSender(opts.sender);
  if (opts.identity !== OWNER_IDENTITY) {
    const entry = findFriend(friendBook!, opts.identity);
    if (!entry) throw new CircleError(`好友账本里没有 ${opts.identity}：先加好友再绑定`);
    if (!isFriend(entry)) throw new CircleError(`${opts.identity} 还不是好友（须先批准对方的请求）：绑定只认已批准、未拉黑的好友`);
  }
}

function validateBindTarget(home: string, opts: { channel: string; sender: string; identity: string; by?: string }): void {
  validateChannel(opts.channel);
  validateSender(opts.sender);
  validateBindTargetCore(opts, opts.identity === OWNER_IDENTITY ? null : loadFriendBook(home));
}

/** validateBindTarget 的 async 等价（第 89 批）：好友账本走 loadFriendBookAsync，报错先后同同步版。 */
async function validateBindTargetAsync(home: string, opts: { channel: string; sender: string; identity: string; by?: string }): Promise<void> {
  validateChannel(opts.channel);
  validateSender(opts.sender);
  validateBindTargetCore(opts, opts.identity === OWNER_IDENTITY ? null : await loadFriendBookAsync(home));
}

/** 绑定核心（第 88 批共用）：只改内存账本并算副作用清单。 */
function bindChannelSenderInBook(book: CircleBook, opts: { channel: string; sender: string; identity: string; by?: string }): { binding: ChannelBinding; effects: CircleEffect[] } {
  const by = opts.by ?? OWNER_IDENTITY;
  const sender = opts.sender.trim();
  const existing = book.bindings.find((b) => b.channel === opts.channel && b.sender === sender);
  if (existing) {
    existing.identity = opts.identity;
    existing.bound_at = nowIso();
    existing.bound_by = by;
  } else {
    book.bindings.push({ channel: opts.channel, sender, identity: opts.identity, bound_at: nowIso(), bound_by: by });
  }
  return {
    binding: book.bindings.find((b) => b.channel === opts.channel && b.sender === sender)!,
    effects: [
      { kind: "audit", entry: { action: "circle_binding_set", channel: opts.channel, sender, identity: opts.identity, by } },
      { kind: "event", type: "circle_binding_set", fields: { channel: opts.channel, sender, identity: opts.identity } },
    ],
  };
}

/**
 * 绑定一个渠道发件人到身份（好友名或 "owner"；同一渠道+发件人重复绑定会覆盖）。
 * @deprecated 第 88 批登记：async 路径改用 bindChannelSenderAsync；同步版保留兼容。
 */
export function bindChannelSender(home: string, opts: { channel: string; sender: string; identity: string; by?: string }): ChannelBinding {
  validateBindTarget(home, opts);
  const { binding, effects } = withCirclesLock(home, () => {
    const book = loadCircleBook(home);
    const made = bindChannelSenderInBook(book, opts);
    saveCircleBook(home, book);
    return made;
  });
  runCircleEffects(home, effects);
  return binding;
}

/** bindChannelSender 的 async 等价（第 88 批）：与同步版同一把账本锁、同一核心。 */
export async function bindChannelSenderAsync(home: string, opts: { channel: string; sender: string; identity: string; by?: string }): Promise<ChannelBinding> {
  await validateBindTargetAsync(home, opts);
  const { binding, effects } = await withCirclesLockAsync(home, async () => {
    const book = await loadCircleBookAsync(home);
    const made = bindChannelSenderInBook(book, opts);
    await saveCircleBookAsync(home, book);
    return made;
  });
  await runCircleEffectsAsync(home, effects);
  return binding;
}

/** 解绑核心（第 88 批共用）：只改内存账本并算副作用清单。 */
function unbindChannelSenderInBook(book: CircleBook, channel: string, sender: string): CircleEffect[] {
  const idx = book.bindings.findIndex((b) => b.channel === channel && b.sender === sender.trim());
  if (idx < 0) throw new CircleError(`没有这条绑定：${channel} / ${sender}`);
  book.bindings.splice(idx, 1);
  return [{ kind: "audit", entry: { action: "circle_binding_removed", channel, sender: sender.trim() } }];
}

/**
 * 解绑一个渠道发件人（没有这条绑定直接报错，不静默成功）。
 * @deprecated 第 88 批登记：async 路径改用 unbindChannelSenderAsync；同步版保留兼容。
 */
export function unbindChannelSender(home: string, channel: string, sender: string): void {
  validateChannel(channel);
  const effects = withCirclesLock(home, () => {
    const book = loadCircleBook(home);
    const made = unbindChannelSenderInBook(book, channel, sender);
    saveCircleBook(home, book);
    return made;
  });
  runCircleEffects(home, effects);
}

/** unbindChannelSender 的 async 等价（第 88 批）：与同步版同一把账本锁、同一核心。 */
export async function unbindChannelSenderAsync(home: string, channel: string, sender: string): Promise<void> {
  validateChannel(channel);
  const effects = await withCirclesLockAsync(home, async () => {
    const book = await loadCircleBookAsync(home);
    const made = unbindChannelSenderInBook(book, channel, sender);
    await saveCircleBookAsync(home, book);
    return made;
  });
  await runCircleEffectsAsync(home, effects);
}

function resolveSenderIdentityInBook(book: CircleBook, channel: string, sender: string): string | null {
  return book.bindings.find((b) => b.channel === channel && b.sender === sender)?.identity ?? null;
}

/**
 * 渠道发件人绑到的身份：好友名 / "owner" / null（未绑定）。
 * @deprecated 第 88 批登记：async 路径改用 resolveSenderIdentityAsync；同步版保留兼容。
 */
export function resolveSenderIdentity(home: string, channel: string, sender: string): string | null {
  try {
    return resolveSenderIdentityInBook(loadCircleBook(home), channel, sender);
  } catch {
    return null;
  }
}

/** resolveSenderIdentity 的 async 等价（第 88 批）：账本读失败回 null，fail-closed 口径同同步版。 */
export async function resolveSenderIdentityAsync(home: string, channel: string, sender: string): Promise<string | null> {
  try {
    return resolveSenderIdentityInBook(await loadCircleBookAsync(home), channel, sender);
  } catch {
    return null;
  }
}

/** @deprecated 第 88 批登记：async 路径改用 listBindingsAsync；同步版保留兼容。 */
export function listBindings(home: string): ChannelBinding[] {
  return loadCircleBook(home).bindings;
}

/** listBindings 的 async 等价（第 88 批）。 */
export async function listBindingsAsync(home: string): Promise<ChannelBinding[]> {
  return (await loadCircleBookAsync(home)).bindings;
}

export interface CircleAdmission {
  admitted: boolean;
  /** 认出的身份：好友名 / "owner" / null（未绑定）。 */
  identity: string | null;
  reason: string;
}

/** 入站判定核心（第 88 批共用）：身份已认出后组装结论，文案逐字同旧版。 */
function circleInboundVerdict(channel: string, sender: string, identity: string | null, detail: { admitted: boolean; reason: string } | null): CircleAdmission {
  if (identity === null) {
    return {
      admitted: false,
      identity: null,
      reason: `发件人未绑定身份（${channel} / ${sender}）：圈外消息默认丢弃；先跑 nyra circle bind 绑定好友，或 nyra circle owner 登记机主`,
    };
  }
  if (identity === OWNER_IDENTITY) return { admitted: true, identity, reason: "机主本人" };
  const settled = detail ?? { admitted: false, reason: "账本读失败，按不准入处理" };
  return { admitted: settled.admitted, identity, reason: settled.reason };
}

/**
 * 网关预过滤的判定（纯判定，不写审计、不调模型、不抛错）：
 * @deprecated 第 88 批登记：async 路径改用 checkCircleInboundAsync；同步版保留兼容。
 */
export function checkCircleInbound(home: string, channel: string, sender: string): CircleAdmission {
  const identity = resolveSenderIdentity(home, channel, sender);
  if (identity === null || identity === OWNER_IDENTITY) {
    return circleInboundVerdict(channel, sender, identity, null);
  }
  const detail = (() => {
    try {
      return admissionDetail(home, identity);
    } catch {
      return null;
    }
  })();
  return circleInboundVerdict(channel, sender, identity, detail);
}

/** checkCircleInbound 的 async 等价（第 88 批）：fail-closed 口径同同步版。 */
export async function checkCircleInboundAsync(home: string, channel: string, sender: string): Promise<CircleAdmission> {
  const identity = await resolveSenderIdentityAsync(home, channel, sender);
  if (identity === null || identity === OWNER_IDENTITY) {
    return circleInboundVerdict(channel, sender, identity, null);
  }
  let detail: { admitted: boolean; reason: string } | null;
  try {
    detail = await admissionDetailAsync(home, identity);
  } catch {
    detail = null;
  }
  return circleInboundVerdict(channel, sender, identity, detail);
}

// ---------------------------------------------------------------------------
// CLI：nyra circle <create|list|show|invite|revoke|delete|bind|unbind|
//   owner|check|bindings>
// ---------------------------------------------------------------------------

const CIRCLE_USAGE = "用法：\n"
  + " nyra circle create <圈名> [--desc <描述>]       建信任圈（默认全封闭：没圈 = 谁也进不来，机主除外）\n"
  + " nyra circle list                              列出信任圈（成员数）与绑定数\n"
  + " nyra circle show <圈名>                       看一个圈的成员（谁引进的、何时、通过什么渠道）\n"
  + " nyra circle invite <圈名> <好友名> [--by <引入者>] [--channel <渠道>]   引入好友进圈（引入者须是机主或已在该圈里的成员）\n"
  + " nyra circle revoke <圈名> <好友名> --yes      撤销成员（立即失去准入；历史证据与审计不删）\n"
  + " nyra circle delete <圈名> --yes               删圈（须先移空成员）\n"
  + " nyra circle bind --channel <渠道> --sender <发件人id> --friend <好友名>   绑定渠道发件人到好友（网关按发件人 id 认人）\n"
  + " nyra circle unbind --channel <渠道> --sender <发件人id>   解绑\n"
  + " nyra circle owner --channel <渠道> --sender <发件人id>   登记机主的渠道身份（机主永远准入，但网关要先认出你是谁）\n"
  + " nyra circle check <好友名|owner>              看一个身份有没有发任务的资格\n"
  + " nyra circle bindings                          列出全部渠道发件人绑定\n"
  + "信任圈只决定“谁有资格发任务”；分组圈（nyra peer circle）只决定“我主动发给谁、共享给谁”，两者名字可以相同、账本分开。\n"
  + "刚加的好友只在 default 分组里，不自动获得发任务资格，须另行引进信任圈。详见 docs/circles.md";

export async function handleCircle(argv: string[], home: string): Promise<number> {
  const cmd = argv[0];
  const flagValue = (name: string): string | undefined => {
    const idx = argv.indexOf(name);
    return idx >= 0 && argv[idx + 1] !== undefined ? argv[idx + 1] : undefined;
  };
  const has = (name: string): boolean => argv.includes(name);
  const err = (msg: string): number => {
    process.stderr.write(`错误：${msg}\n`);
    return 1;
  };
  try {
    if (!cmd || cmd === "list") {
      const book = await loadCircleBookAsync(home);
      if (!book.circles.length) {
        process.stdout.write("还没有信任圈：先跑 nyra circle create <圈名> 建一个（默认全封闭，没圈 = 谁也进不来，机主除外）。\n");
        process.stdout.write(`渠道发件人绑定：${book.bindings.length} 条（看：nyra circle bindings）\n`);
        return 0;
      }
      for (const c of book.circles) {
        process.stdout.write(`${c.name}\t${c.members.length} 位成员${c.description ? `\t${c.description}` : ""}\n`);
      }
      process.stdout.write(`渠道发件人绑定：${book.bindings.length} 条（看：nyra circle bindings）\n`);
      return 0;
    }
    if (cmd === "create") {
      const name = argv[1];
      if (!name) {
        process.stderr.write("用法：nyra circle create <圈名> [--desc <描述>]\n");
        return 2;
      }
      const circle = await createCircleAsync(home, name, { description: flagValue("--desc") });
      process.stdout.write(`信任圈 ${circle.name} 已建（默认全封闭：成员须你引进才有发任务资格）\n`);
      process.stdout.write(`引进好友：nyra circle invite ${circle.name} <好友名>\n`);
      return 0;
    }
    if (cmd === "show") {
      const name = argv[1];
      if (!name) {
        process.stderr.write("用法：nyra circle show <圈名>\n");
        return 2;
      }
      const book = await loadCircleBookAsync(home);
      const circle = findCircle(book, name);
      if (!circle) return err(`没有这个圈：${name}`);
      process.stdout.write(`${circle.name}${circle.description ? ` — ${circle.description}` : ""}\n`);
      process.stdout.write(`建于：${circle.created_at}（${circle.created_by}）\n`);
      if (!circle.members.length) {
        process.stdout.write("成员：无（引进：nyra circle invite " + name + " <好友名>）\n");
        return 0;
      }
      process.stdout.write("成员：\n");
      for (const m of circle.members) {
        process.stdout.write(` ${m.identity}\t由 ${m.invited_by} 经 ${m.channel} 引进\t${m.invited_at}\n`);
      }
      return 0;
    }
    if (cmd === "invite") {
      const circle = argv[1];
      const identity = argv[2];
      if (!circle || !identity) {
        process.stderr.write("用法：nyra circle invite <圈名> <好友名> [--by <引入者>] [--channel <渠道>]\n");
        return 2;
      }
      const member = await inviteToCircleAsync(home, { circle, identity, by: flagValue("--by"), channel: flagValue("--channel") });
      process.stdout.write(`${member.identity} 已引进 ${circle} 圈（由 ${member.invited_by} 经 ${member.channel} 引进）：现在起它的消息能进网关、能发任务。\n`);
      return 0;
    }
    if (cmd === "revoke") {
      const circle = argv[1];
      const identity = argv[2];
      if (!circle || !identity) {
        process.stderr.write("用法：nyra circle revoke <圈名> <好友名> --yes\n");
        return 2;
      }
      if (!has("--yes")) {
        process.stderr.write("撤销成员须加 --yes 确认（撤销后对方立即失去准入）\n");
        return 2;
      }
      await revokeFromCircleAsync(home, circle, identity);
      process.stdout.write(`${identity} 已从 ${circle} 圈撤销（立即失去准入；历史证据与审计不删）\n`);
      return 0;
    }
    if (cmd === "delete") {
      const name = argv[1];
      if (!name) {
        process.stderr.write("用法：nyra circle delete <圈名> --yes\n");
        return 2;
      }
      if (!has("--yes")) {
        process.stderr.write("删圈须加 --yes 确认\n");
        return 2;
      }
      await deleteCircleAsync(home, name);
      process.stdout.write(`信任圈 ${name} 已删\n`);
      return 0;
    }
    if (cmd === "bind" || cmd === "owner") {
      const channel = flagValue("--channel");
      const sender = flagValue("--sender");
      if (!channel || !sender) {
        process.stderr.write(`用法：nyra circle ${cmd} --channel <渠道> --sender <发件人id>${cmd === "bind" ? " --friend <好友名>" : ""}\n`);
        return 2;
      }
      if (cmd === "owner") {
        await bindChannelSenderAsync(home, { channel, sender, identity: OWNER_IDENTITY });
        process.stdout.write(`机主身份已登记：${channel} / ${sender}（网关认出你后，你的消息照常进）\n`);
        return 0;
      }
      const friend = flagValue("--friend");
      if (!friend) {
        process.stderr.write("用法：nyra circle bind --channel <渠道> --sender <发件人id> --friend <好友名>\n");
        return 2;
      }
      await bindChannelSenderAsync(home, { channel, sender, identity: friend });
      process.stdout.write(`${channel} / ${sender} 已绑定到好友 ${friend}（网关按发件人 id 认人）\n`);
      return 0;
    }
    if (cmd === "unbind") {
      const channel = flagValue("--channel");
      const sender = flagValue("--sender");
      if (!channel || !sender) {
        process.stderr.write("用法：nyra circle unbind --channel <渠道> --sender <发件人id>\n");
        return 2;
      }
      await unbindChannelSenderAsync(home, channel, sender);
      process.stdout.write(`${channel} / ${sender} 的绑定已解（该发件人的消息此后按圈外丢弃）\n`);
      return 0;
    }
    if (cmd === "check") {
      const identity = argv[1];
      if (!identity) {
        process.stderr.write("用法：nyra circle check <好友名|owner>\n");
        return 2;
      }
      const detail = await admissionDetailAsync(home, identity);
      process.stdout.write(`${identity}：${detail.admitted ? "准入" : "不准入"}（${detail.reason}）\n`);
      return detail.admitted ? 0 : 1;
    }
    if (cmd === "bindings") {
      const bindings = await listBindingsAsync(home);
      if (!bindings.length) {
        process.stdout.write("还没有渠道发件人绑定：先跑 nyra circle owner 登记机主、nyra circle bind 绑定好友（网关按发件人 id 认人，没绑定的发件人一律丢弃）。\n");
        return 0;
      }
      for (const b of bindings) {
        process.stdout.write(`${b.channel}\t${b.sender}\t-> ${b.identity}\t${b.bound_at}\n`);
      }
      return 0;
    }
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
  process.stderr.write(CIRCLE_USAGE + "\n");
  return 2;
}
