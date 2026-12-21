// src/bot/dedupAndQuota.ts — Bot 方向 Phase 1：幂等去重 + 速率/预算配额。
//
// 去重为什么要落盘：平台超时重试会重发同一 messageId；进程重启后内存
// 里的已见集合一丢，同一条消息会再回一次。去重记录放
// `~/.nyra/bot-dedup.json`（0600、原子写，与其他账本同款写法），带 TTL
// 与上限，文件不会无限长。
//
// 配额为什么分三档：
//   - 单用户/天：防单个用户把 Bot 当免费 API 刷；
//   - 单群聊/分钟：防群聊洪峰（Webhook/轮询抖动、群友接力刷屏）；
//   - 每天 token 花费：与用量账本同口径（provider 实报 + 已配单价才算钱，
//     算不出时不挡人——与单次硬顶同一诚实边界）。
// 确定性指令（/help、/status、/new、/stop、/model）不走模型、不扣 token，
// 也不计入这三档配额——拦它们只会让用户连“停下”都喊不出来。
//
// 第 45 批并发竞态：同 home 多 BotRunner 实例（网关每绑定一个）与多进程
// （单渠道 Bot + 网关 + CLI）是常态。此前构造时 load 一次、整表 save 永不
// 重读，后写者把先写者的记录整表覆盖掉（去重丢条、配额计数回退、预算
// 花费丢失）。现在所有写路径都套 withFileLock，在锁内重读磁盘、合并、
// 改、写；读路径也重读合并，别的实例刚写的立刻可见。合并口径按账本分：
// 去重按 key 取较新时间戳（只增不减，合并安全）；配额以磁盘为准整表
// 采用（计数有退还、花费有预留增减，按 key 取大都会把已退还/已释放的
// 量复活，所以只能在锁内对磁盘现值做增量）。
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { renameRetrySync, renameRetryAsync } from "../leafLock.ts";
import {
  chmod as chmodAsync, mkdir as mkdirAsync, rm as rmAsync, writeFile as writeFileAsync,
} from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { FileLockError, withFileLock, withFileLockAsync } from "../fileLock.ts";
import { resolveNyraHome } from "../memory.ts";
import { localDateString } from "../usageLedger.ts";
import { scheduleCoalescedFsyncAsync } from "../fsyncCoalesce.ts";
import { trimMapFifo } from "../bounded.ts";

export const BOT_DEDUP_FILE = "bot-dedup.json";
export const BOT_QUOTA_FILE = "bot-quota.json";
/** 去重记录保留 24 小时（平台重试不会隔天还发同一条）。 */
export const DEDUP_TTL_MS = 24 * 60 * 60 * 1000;
/** 去重记录上限（超了先丢最旧的；文件本身很小，5000 条绰绰有余）。 */
export const DEDUP_MAX_ENTRIES = 5000;

/**
 * 原子写 JSON（0600；approvalBridge 的挂起审批账本共用同一写法）。
 * @deprecated 第 98 批登记：async 路径改用 atomicWriteJsonAsync；同步版保留兼容。
 */
export function atomicWriteJson(home: string, filename: string, data: unknown): void {
  const dir = resolveNyraHome(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = join(dir, filename);
  const tmp = join(dir, `.${filename}-${process.pid}-${randomBytes(4).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { encoding: "utf-8", mode: 0o600 });
    if (process.platform !== "win32") { try { chmodSync(tmp, 0o600); } catch { /* ignore */ } }
    renameRetrySync(tmp, target);
    if (process.platform !== "win32") { try { chmodSync(target, 0o600); } catch { /* ignore */ } }
    // 第 36 批审计：此前完全不 fsync（断电丢尾窗口无界）。去重/配额/
    // 审批挂起/投递目标等共用此写法的账本统一升 250ms 合并窗口：
    // 不加同步刷盘成本，断电最多丢一个窗口（去重丢一条最坏重复回一次，
    // 与 save() 既有失败口径一致；裁决耐久不靠这一层承诺）。
    void scheduleCoalescedFsyncAsync(target);
  } finally {
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
  }
}

/**
 * atomicWriteJson 的 async 等价（第 98 批）：同目录 tmp 0600 + rename、
 * 合并 fsync 登记口径与同步版逐字一致，IO 走 fs/promises。
 * 补齐 voiceBridge 凭证账本的 async 落盘段。
 */
export async function atomicWriteJsonAsync(home: string, filename: string, data: unknown): Promise<void> {
  const dir = resolveNyraHome(home);
  await mkdirAsync(dir, { recursive: true, mode: 0o700 });
  const target = join(dir, filename);
  const tmp = join(dir, `.${filename}-${process.pid}-${randomBytes(4).toString("hex")}.tmp`);
  try {
    await writeFileAsync(tmp, JSON.stringify(data, null, 2) + "\n", { encoding: "utf-8", mode: 0o600 });
    if (process.platform !== "win32") { try { await chmodAsync(tmp, 0o600); } catch { /* ignore */ } }
    await renameRetryAsync(tmp, target);
    if (process.platform !== "win32") { try { await chmodAsync(target, 0o600); } catch { /* ignore */ } }
    void scheduleCoalescedFsyncAsync(target);
  } finally {
    try { await rmAsync(tmp, { force: true }); } catch { /* ignore */ }
  }
}

function readJsonFile<T>(home: string, filename: string): T | null {
  try {
    const raw = readFileSync(join(resolveNyraHome(home), filename), "utf-8");
    const parsed = JSON.parse(raw) as unknown;
    return parsed as T;
  } catch {
    return null;
  }
}

/**
 * Bot 账本的写锁（第 45 批）：临界区是同步的重读-合并-改-写，毫秒级；
 * 2 秒拿不到说明持锁进程卡死（stale 锁 30 秒自动回收），这时回落到
 * 无锁的重读合并写——可用性优先，竞态窗口缩回「读与写之间」的毫秒级、
 * 且合并语义仍在，不再是整表覆盖。回落是明示边界，不是假装拿到了锁。
 * 临界区内不许再套任何 Bot 账本锁（同进程重入会等到超时回落，跨进程
 * 嵌套不同锁有死锁序问题）：各账本的写路径都是单层锁、顺序调用。
 */
export function withBotFileLock<T>(home: string, name: string, label: string, fn: () => T): T {
  try {
    return withFileLock(resolveNyraHome(home), name, fn, { timeoutMs: 2000, label });
  } catch (err) {
    if (err instanceof FileLockError) return fn();
    throw err;
  }
}

/**
 * withBotFileLock 的 async 等价（第 100 批）：同一把目录锁、同一
 * 2 秒超时回落无锁口径，临界区可 await atomicWriteJsonAsync——
 * async 写全程在锁内完成才释放，不弱化第 45 批锁语义。
 */
export async function withBotFileLockAsync<T>(home: string, name: string, label: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await withFileLockAsync(resolveNyraHome(home), name, fn, { timeoutMs: 2000, label });
  } catch (err) {
    if (err instanceof FileLockError) return fn();
    throw err;
  }
}

/** 消息幂等去重：key 形如 `telegram:<chatId>:<messageId>`（messageId 只在单个聊天内唯一，须带 chatId；空 messageId 调用方跳过去重）。 */
export class DedupStore {
  private entries = new Map<string, number>();
  private readonly home: string;
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(home: string, opts?: { ttlMs?: number; maxEntries?: number }) {
    this.home = home;
    this.ttlMs = opts?.ttlMs ?? DEDUP_TTL_MS;
    this.maxEntries = opts?.maxEntries ?? DEDUP_MAX_ENTRIES;
    this.mergeFromDisk();
  }

  /**
   * 重读磁盘并合并（第 45 批）：同 key 取较新的时间戳，过期项两边都清。
   * 去重只增不减（删除只有 TTL 与上限淘汰），合并不会复活不该在的记录；
   * 被上限淘汰的旧条被别的实例合并回来也只是再被淘汰一次，无害。
   */
  private mergeFromDisk(): void {
    const now = Date.now();
    for (const [k, v] of this.entries) {
      if (now - v >= this.ttlMs) this.entries.delete(k);
    }
    const data = readJsonFile<{ version?: number; entries?: Record<string, number> }>(this.home, BOT_DEDUP_FILE);
    const raw = data?.entries;
    if (raw && typeof raw === "object") {
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v !== "number" || !Number.isFinite(v) || now - v >= this.ttlMs) continue;
        const cur = this.entries.get(k);
        if (cur === undefined || v > cur) this.entries.set(k, v);
      }
    }
    this.enforceCap();
  }

  private enforceCap(): void {
    if (this.entries.size <= this.maxEntries) return;
    const sorted = [...this.entries.entries()].sort((a, b) => a[1] - b[1]);
    for (const [k] of sorted.slice(0, this.entries.size - this.maxEntries)) this.entries.delete(k);
  }

  // 第 100 批登记：同步写只剩同步 checkAndMark 契约在用，async 路径
  // 走 writeDiskAsync（atomicWriteJsonAsync），同步版保留兼容。
  private writeDisk(): void {
    try {
      atomicWriteJson(this.home, BOT_DEDUP_FILE, { version: 1, entries: Object.fromEntries(this.entries) });
    } catch { /* 去重写盘失败不破坏消息处理：最坏是重启后重复回一次 */ }
  }

  private async writeDiskAsync(): Promise<void> {
    try {
      await atomicWriteJsonAsync(this.home, BOT_DEDUP_FILE, { version: 1, entries: Object.fromEntries(this.entries) });
    } catch { /* 同同步版：写盘失败不破坏消息处理 */ }
  }

  /** 查与记判定核（第 100 批抽出，sync/async 共用）：须在去重锁内调，
   * 返回是否重复与是否须落盘。 */
  private planCheckAndMark(key: string): { duplicate: boolean; write: boolean } {
    this.mergeFromDisk();
    const now = Date.now();
    const seenAt = this.entries.get(key);
    if (typeof seenAt === "number" && now - seenAt < this.ttlMs) return { duplicate: true, write: false };
    this.entries.set(key, now);
    this.enforceCap();
    return { duplicate: false, write: true };
  }

  /**
   * 见过这个 key 就返回 true（重复）；没见过就记下来返回 false。
   * 查与记在同一把锁内重读合并后完成：两个实例/进程同时收到平台重发的
   * 同一条消息，只有一个能记成功、另一个必判重复。
   * @deprecated 第 100 批登记：async 路径改用 checkAndMarkAsync；同步版保留兼容。
   */
  checkAndMark(key: string): boolean {
    return withBotFileLock(this.home, "bot-dedup", "去重账本", () => {
      const plan = this.planCheckAndMark(key);
      if (plan.write) this.writeDisk();
      return plan.duplicate;
    });
  }

  /** checkAndMark 的 async 等价（第 100 批）：判定核共用，锁与落盘走
   * Async 面，整段临界区不释放锁。 */
  async checkAndMarkAsync(key: string): Promise<boolean> {
    return withBotFileLockAsync(this.home, "bot-dedup", "去重账本", async () => {
      const plan = this.planCheckAndMark(key);
      if (plan.write) await this.writeDiskAsync();
      return plan.duplicate;
    });
  }

  has(key: string): boolean {
    this.mergeFromDisk();
    const seenAt = this.entries.get(key);
    return typeof seenAt === "number" && Date.now() - seenAt < this.ttlMs;
  }

  size(): number {
    this.mergeFromDisk();
    return this.entries.size;
  }
}

/** 一笔在途预算预留（落盘，跨实例/进程都算数；过期自动失效防崩溃泄漏）。 */
interface BudgetReservationRecord {
  id: string;
  usd: number;
  expiresAt: number;
}

interface QuotaState {
  version: number;
  /** 每天计数归属的本地日期（YYYY-MM-DD）；换天即清零。 */
  date: string;
  perUser: Record<string, number>;
  /** 当天 token 花费（美元；未计价的调用不进这里）。 */
  spentUsd: number;
  /** 当天已计价调用数（预留估算取平均花费用；旧账本没有此字段按 0）。 */
  spentCalls: number;
  /** 在途预算预留（第 45 批；旧账本没有此字段按空）。 */
  reservations: BudgetReservationRecord[];
}

/** 一笔预算预留的句柄（id 为 null = 没设预算、无需预留，结算照常记花费）。 */
export interface BudgetReservation {
  id: string | null;
  reservedUsd: number;
}

/** 没有历史平均可参考时的单条预留估算（美元）：名义值，见 tryReserveBudget 的边界说明。 */
export const DEFAULT_BUDGET_ESTIMATE_USD = 0.05;
/** 预留默认有效期：够一条消息排队+跑完；崩溃泄漏的预留到点自动失效。 */
export const DEFAULT_BUDGET_RESERVATION_TTL_MS = 10 * 60 * 1000;
/** 预留表上限（超了丢最旧的，等于提前释放；正常在途量远小于此）。 */
const BUDGET_RESERVATION_MAX = 1000;

/**
 * 群聊/分钟窗口的进程内共享表（第 45 批）：按 home 分桶，同进程多个
 * BotRunner 实例（网关每绑定一个）共用同一窗口，同一群聊的每分钟上限
 * 不再按实例数倍增。跨进程仍各算各的、重启清零——落盘要为每条消息
 * 整表重写且窗口表可达上万条，成本不值；最坏是多进程同跑时 1 分钟内
 * 多放几条（与重启清零同一量级，明示边界）。
 */
const chatMinuteByHome = new Map<string, Map<string, { windowStart: number; count: number }>>();

/** 速率与预算配额：单用户/天、单群聊/分钟、当天 token 花费三档。 */
export class QuotaStore {
  private readonly home: string;
  private state: QuotaState;
  private readonly chatMinute: Map<string, { windowStart: number; count: number }>;

  constructor(home: string) {
    this.home = home;
    this.state = this.freshState();
    this.refreshFromDisk();
    const key = resolveNyraHome(home);
    let windows = chatMinuteByHome.get(key);
    if (!windows) {
      windows = new Map();
      chatMinuteByHome.set(key, windows);
    }
    this.chatMinute = windows;
  }

  private freshState(): QuotaState {
    return { version: 1, date: localDateString(), perUser: {}, spentUsd: 0, spentCalls: 0, reservations: [] };
  }

  /** 读磁盘现值并规范化；没有/损坏/版本不对返回 null。 */
  private loadFromDisk(): QuotaState | null {
    const data = readJsonFile<Partial<QuotaState>>(this.home, BOT_QUOTA_FILE);
    if (!data || typeof data !== "object" || data.version !== 1 || typeof data.date !== "string") return null;
    const perUser: Record<string, number> = {};
    if (data.perUser && typeof data.perUser === "object") {
      for (const [k, v] of Object.entries(data.perUser)) {
        if (typeof v === "number" && Number.isFinite(v) && v >= 0) perUser[k] = v;
      }
    }
    const reservations: BudgetReservationRecord[] = [];
    if (Array.isArray(data.reservations)) {
      for (const r of data.reservations) {
        if (r && typeof r.id === "string" && typeof r.usd === "number" && Number.isFinite(r.usd) && r.usd > 0
          && typeof r.expiresAt === "number" && Number.isFinite(r.expiresAt)) {
          reservations.push({ id: r.id, usd: r.usd, expiresAt: r.expiresAt });
        }
      }
    }
    return {
      version: 1,
      date: data.date,
      perUser,
      spentUsd: typeof data.spentUsd === "number" && Number.isFinite(data.spentUsd) && data.spentUsd >= 0 ? data.spentUsd : 0,
      spentCalls: typeof data.spentCalls === "number" && Number.isFinite(data.spentCalls) && data.spentCalls >= 0 ? Math.floor(data.spentCalls) : 0,
      reservations,
    };
  }

  /**
   * 以磁盘为准刷新内存（第 45 批）：磁盘是今天的就整表采用——计数有退还、
   * 预留有释放，按 key 取大合并会把已退还/已释放的量复活，所以配额不做
   * 合并、只做锁内增量。代价：上次写盘失败的那笔增量在下次刷新时丢失
   * （与「写盘失败最坏重启后丢失」同一口径，只是提前）。磁盘不是今天的
   * （换天/旧账本）且内存也不是今天的，才清零重开。
   */
  private refreshFromDisk(): void {
    const disk = this.loadFromDisk();
    const today = localDateString();
    if (disk && disk.date === today) {
      this.state = disk;
    } else if (this.state.date !== today) {
      this.state = this.freshState();
    }
  }

  // 第 100 批登记：同步写只剩同步配额契约在用，async 路径走
  // writeDiskAsync（atomicWriteJsonAsync），同步版保留兼容。
  private writeDisk(): void {
    try {
      atomicWriteJson(this.home, BOT_QUOTA_FILE, this.state);
    } catch { /* 配额写盘失败不破坏消息处理 */ }
  }

  private async writeDiskAsync(): Promise<void> {
    try {
      await atomicWriteJsonAsync(this.home, BOT_QUOTA_FILE, this.state);
    } catch { /* 同同步版：写盘失败不破坏消息处理 */ }
  }

  /**
   * 锁内读-改-写：先以磁盘为准刷新，再让 fn 对现值做增量，fn 说要写才落盘。
   * 所有配额变更（消费/退还/记花费/预留/结算）都走这里，多实例与多进程
   * 的增量不会互相覆盖。
   */
  private transact<T>(fn: (state: QuotaState) => { result: T; write: boolean }): T {
    return withBotFileLock(this.home, "bot-quota", "配额账本", () => {
      this.refreshFromDisk();
      const { result, write } = fn(this.state);
      if (write) this.writeDisk();
      return result;
    });
  }

  /** transact 的 async 等价（第 100 批）：判定闭包共用，锁与落盘走
   * Async 面，整段临界区不释放锁。 */
  private async transactAsync<T>(fn: (state: QuotaState) => { result: T; write: boolean }): Promise<T> {
    return withBotFileLockAsync(this.home, "bot-quota", "配额账本", async () => {
      this.refreshFromDisk();
      const { result, write } = fn(this.state);
      if (write) await this.writeDiskAsync();
      return result;
    });
  }

  /** 清掉过期预留，返回是否清掉了东西。 */
  private pruneReservations(state: QuotaState, now = Date.now()): boolean {
    const before = state.reservations.length;
    state.reservations = state.reservations.filter((r) => r.expiresAt > now);
    return state.reservations.length !== before;
  }

  private reservedTotal(state: QuotaState, now = Date.now()): number {
    let total = 0;
    for (const r of state.reservations) if (r.expiresAt > now) total += r.usd;
    return total;
  }

  /** 今天（本地日期）。 */
  today(): string {
    this.refreshFromDisk();
    return this.state.date;
  }

  /** 单用户当天已用条数（换天自动归零；读前重读磁盘，别的实例记的立刻可见）。 */
  userCount(senderKey: string): number {
    this.refreshFromDisk();
    return this.state.perUser[senderKey] ?? 0;
  }

  /** 单用户当天是否还有额度（limit <= 0 = 不限制）。只查不记；入口请用 tryConsumeUser。 */
  userAllowed(senderKey: string, limit: number): boolean {
    if (!(limit > 0)) return true;
    return this.userCount(senderKey) < limit;
  }

  /**
   * 入口原子消费（第 45 批）：查额度与记一条在同一临界区完成，并发消息
   * 不会都看到「还剩一条」一起穿透上限。limit <= 0 = 不限制但照常计数
   * （与旧 recordUser 口径一致，status 读数不变）。返回 false = 已达上限、
   * 没记。记了之后消息没进模型（附件为空、转写失败、排队被取消等）由
   * 调用方 refundUser 退还；进了模型之后失败/取消不退（已实际处理）。
   */
  /** @deprecated 第 100 批登记：async 路径改用 tryConsumeUserAsync；同步版保留兼容。 */
  tryConsumeUser(senderKey: string, limit: number): boolean {
    return this.transact(this.consumeUserTx(senderKey, limit));
  }

  /** tryConsumeUser 的 async 等价（第 100 批）：判定闭包共用。 */
  async tryConsumeUserAsync(senderKey: string, limit: number): Promise<boolean> {
    return this.transactAsync(this.consumeUserTx(senderKey, limit));
  }

  private consumeUserTx(senderKey: string, limit: number): (state: QuotaState) => { result: boolean; write: boolean } {
    return (state) => {
      const used = state.perUser[senderKey] ?? 0;
      if (limit > 0 && used >= limit) return { result: false, write: false };
      state.perUser[senderKey] = used + 1;
      return { result: true, write: true };
    };
  }

  /** 退还一条已消费的用户额度（消息没进模型时调；不低于 0）。
   * @deprecated 第 100 批登记：async 路径改用 refundUserAsync；同步版保留兼容。 */
  refundUser(senderKey: string): void {
    this.transact(this.refundUserTx(senderKey));
  }

  /** refundUser 的 async 等价（第 100 批）。 */
  async refundUserAsync(senderKey: string): Promise<void> {
    await this.transactAsync(this.refundUserTx(senderKey));
  }

  private refundUserTx(senderKey: string): (state: QuotaState) => { result: undefined; write: boolean } {
    return (state) => {
      const used = state.perUser[senderKey] ?? 0;
      if (used <= 0) return { result: undefined, write: false };
      if (used === 1) delete state.perUser[senderKey];
      else state.perUser[senderKey] = used - 1;
      return { result: undefined, write: true };
    };
  }

  /** 记一条用户消息（不查上限；入口请用 tryConsumeUser，这里留给兼容调用）。
   * @deprecated 第 100 批登记：async 路径改用 recordUserAsync；同步版保留兼容。 */
  recordUser(senderKey: string): void {
    this.transact(this.recordUserTx(senderKey));
  }

  /** recordUser 的 async 等价（第 100 批）。 */
  async recordUserAsync(senderKey: string): Promise<void> {
    await this.transactAsync(this.recordUserTx(senderKey));
  }

  private recordUserTx(senderKey: string): (state: QuotaState) => { result: undefined; write: boolean } {
    return (state) => {
      state.perUser[senderKey] = (state.perUser[senderKey] ?? 0) + 1;
      return { result: undefined, write: true };
    };
  }

  /** 单群聊本分钟是否还有额度（limit <= 0 = 不限制）；通过时自动计数。 */
  chatMinuteAllowed(chatKey: string, limit: number): boolean {
    if (!(limit > 0)) return true;
    const now = Date.now();
    // 第 40 批：窗口表按聊天索引、只进不出会无界增长。超 10000 条时先清
    // 过期窗口，再 FIFO 淘汰到 9000（滞回，免得每条消息都全表扫）；
    // 被淘汰的聊天本分钟计数清零，最坏多放行一个窗口的量。
    if (this.chatMinute.size > 10_000) {
      for (const [k, w] of this.chatMinute) {
        if (now - w.windowStart >= 60_000) this.chatMinute.delete(k);
      }
      trimMapFifo(this.chatMinute, 9_000);
    }
    const win = this.chatMinute.get(chatKey);
    if (!win || now - win.windowStart >= 60_000) {
      this.chatMinute.set(chatKey, { windowStart: now, count: 1 });
      return true;
    }
    if (win.count >= limit) return false;
    win.count += 1;
    return true;
  }

  /** 当天已花 token 费用（美元；未计价的调用不计入；不含在途预留）。 */
  dailySpentUsd(): number {
    this.refreshFromDisk();
    return this.state.spentUsd;
  }

  /** 当前在途预留总额（美元；已过期的不算）。 */
  activeReservedUsd(): number {
    this.refreshFromDisk();
    return this.reservedTotal(this.state);
  }

  /**
   * 当天预算是否还有余量（budget 为 null = 不设预算）。已花 + 在途预留
   * >= 预算即拦——在途的还没结算也先占位，并发消息不能拿同一份余量
   * 一起穿透。只查不预留；入口请用 tryReserveBudget。
   */
  budgetAllowed(budgetUsd: number | null): boolean {
    if (budgetUsd === null || !(budgetUsd >= 0)) return true;
    this.refreshFromDisk();
    return this.state.spentUsd + this.reservedTotal(this.state) < budgetUsd;
  }

  /**
   * 入口预算预留（第 45 批）：查余量与占位在同一临界区完成，预留落盘、
   * 跨实例/进程都算数。返回 null = 余量已被已花+在途预留占满、拦下；
   * 没设预算返回 id 为 null 的空预留（不落盘，结算照常记花费）。
   *
   * 估算口径与边界：单条消息实际花费事前不知道，预留额取「今天已计价
   * 调用的平均花费」（没历史时取 DEFAULT_BUDGET_ESTIMATE_USD 名义值），
   * 且不超过当前余量。这防的是 N 条并发各自看到同一份余量一起放行；
   * 单条实际花费超过估算的部分仍会让当天总额越过预算（越过量 <= 在途
   * 条数 × 单条超出量），未计价调用（spentUsd 为 null）结算记 0、完全
   * 不占预算——与既有「算不出钱不挡人」同一诚实边界。预留带有效期：
   * 进程崩溃泄漏的预留到点失效；跑超过有效期的任务结算时照常记实际
   * 花费，只是它在过期后不再挡别人。
   */
  /** @deprecated 第 100 批登记：async 路径改用 tryReserveBudgetAsync；同步版保留兼容。 */
  tryReserveBudget(
    budgetUsd: number | null,
    opts?: { estimateUsd?: number; ttlMs?: number },
  ): BudgetReservation | null {
    if (budgetUsd === null || !(budgetUsd >= 0)) return { id: null, reservedUsd: 0 };
    return this.transact(this.reserveBudgetTx(budgetUsd, opts));
  }

  /** tryReserveBudget 的 async 等价（第 100 批）：判定闭包共用。 */
  async tryReserveBudgetAsync(
    budgetUsd: number | null,
    opts?: { estimateUsd?: number; ttlMs?: number },
  ): Promise<BudgetReservation | null> {
    if (budgetUsd === null || !(budgetUsd >= 0)) return { id: null, reservedUsd: 0 };
    return this.transactAsync(this.reserveBudgetTx(budgetUsd, opts));
  }

  private reserveBudgetTx(
    budgetUsd: number,
    opts?: { estimateUsd?: number; ttlMs?: number },
  ): (state: QuotaState) => { result: BudgetReservation | null; write: boolean } {
    return (state) => {
      const pruned = this.pruneReservations(state);
      const remaining = budgetUsd - state.spentUsd - this.reservedTotal(state);
      if (!(remaining > 0)) return { result: null, write: pruned };
      const estimate = typeof opts?.estimateUsd === "number" && Number.isFinite(opts.estimateUsd) && opts.estimateUsd > 0
        ? opts.estimateUsd
        : state.spentCalls > 0 && state.spentUsd > 0
          ? state.spentUsd / state.spentCalls
          : DEFAULT_BUDGET_ESTIMATE_USD;
      const reservedUsd = Math.min(estimate, remaining);
      const ttlMs = typeof opts?.ttlMs === "number" && Number.isFinite(opts.ttlMs) && opts.ttlMs > 0
        ? opts.ttlMs
        : DEFAULT_BUDGET_RESERVATION_TTL_MS;
      const id = randomBytes(6).toString("hex");
      state.reservations.push({ id, usd: reservedUsd, expiresAt: Date.now() + ttlMs });
      if (state.reservations.length > BUDGET_RESERVATION_MAX) {
        state.reservations.splice(0, state.reservations.length - BUDGET_RESERVATION_MAX);
      }
      return { result: { id, reservedUsd }, write: true };
    };
  }

  /**
   * 结算一笔预留：摘掉预留、把实际花费记进当天总额（actualUsd 为 null =
   * 未计价/失败未知，只摘预留不记花费——与旧 recordSpent 只在成功后记
   * 的口径一致）。预留已过期/已被清掉也照常记花费。同一句柄只应结算
   * 一次，重复结算会重复记花费，调用方用一次性标志守。
   */
  /** @deprecated 第 100 批登记：async 路径改用 settleBudgetAsync；同步版保留兼容。 */
  settleBudget(reservation: BudgetReservation, actualUsd: number | null): void {
    this.transact(this.settleBudgetTx(reservation, actualUsd));
  }

  /** settleBudget 的 async 等价（第 100 批）：判定闭包共用。 */
  async settleBudgetAsync(reservation: BudgetReservation, actualUsd: number | null): Promise<void> {
    await this.transactAsync(this.settleBudgetTx(reservation, actualUsd));
  }

  private settleBudgetTx(reservation: BudgetReservation, actualUsd: number | null): (state: QuotaState) => { result: undefined; write: boolean } {
    return (state) => {
      let write = this.pruneReservations(state);
      if (reservation.id !== null) {
        const before = state.reservations.length;
        state.reservations = state.reservations.filter((r) => r.id !== reservation.id);
        if (state.reservations.length !== before) write = true;
      }
      if (actualUsd !== null && Number.isFinite(actualUsd) && actualUsd > 0) {
        state.spentUsd += actualUsd;
        state.spentCalls += 1;
        write = true;
      }
      return { result: undefined, write };
    };
  }

  /** 释放一笔预留（消息没进模型时调；不记花费）。
   * @deprecated 第 100 批登记：async 路径改用 releaseBudgetAsync；同步版保留兼容。 */
  releaseBudget(reservation: BudgetReservation): void {
    if (reservation.id === null) return;
    this.settleBudget(reservation, null);
  }

  /** releaseBudget 的 async 等价（第 100 批）。 */
  async releaseBudgetAsync(reservation: BudgetReservation): Promise<void> {
    if (reservation.id === null) return;
    await this.settleBudgetAsync(reservation, null);
  }

  /** 记一笔 token 花费（spentUsd 为 null = 未计价，不记）。语音转写等预留外花费走这里。
   * @deprecated 第 100 批登记：async 路径改用 recordSpentAsync；同步版保留兼容。 */
  recordSpent(spentUsd: number | null): void {
    if (spentUsd === null || !Number.isFinite(spentUsd) || spentUsd <= 0) return;
    this.transact(this.recordSpentTx(spentUsd));
  }

  /** recordSpent 的 async 等价（第 100 批）。 */
  async recordSpentAsync(spentUsd: number | null): Promise<void> {
    if (spentUsd === null || !Number.isFinite(spentUsd) || spentUsd <= 0) return;
    await this.transactAsync(this.recordSpentTx(spentUsd));
  }

  private recordSpentTx(spentUsd: number): (state: QuotaState) => { result: undefined; write: boolean } {
    return (state) => {
      state.spentUsd += spentUsd;
      state.spentCalls += 1;
      return { result: undefined, write: true };
    };
  }
}
