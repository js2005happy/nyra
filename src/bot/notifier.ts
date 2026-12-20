// src/bot/notifier.ts — Bot 方向 Phase 3：场景 B 主动推送。
//
// 场景 B（个人/业务自动化监控与任务 Bot）的主动推送：定时任务/队列任务
// 跑完推结果、Heartbeat 静默巡查（只在有异常时推，无异常不打扰）、
// Watch 文件变化监测（变了才推一次，只报“变了”，不含文件内容）。
//
// 三条硬边界：
//   - 默认全关：notifier.enabled 须显式开；且须配了 owner（只有机主能
//     开）与 target_chat_id（推去哪），缺一个就不推、不报错刷屏；
//   - 推送内容只写结论与数字，不含用户原文、文件内容与敏感信息；watch
//     只记哈希、不读内容进推送；
//   - 去重防刷屏：同一条件在冷却期内只推一次（状态落盘
//     `~/.nyra/bot-notify-state.json`，0600、原子写）；watch 第一次见
//     到文件只记基线、不推。
//
// 证据：每次推送记一行 bot-audit.jsonl（outcome `notify:<kind>`）与运行
// 事件 bot_notify_sent；发送失败记审计 `notify_failed:<kind>`（带目标
// 与错误）+ stderr，冷却与 watch 基线都不推进、下一轮重推（第 44 批）；
// watch 变化另记 bot_watch_changed（只记哈希）。
// 事件落点复用 approvalBridge.ts 的 recordBotEvent（有运行目录走
// events.jsonl，没有走 evidence/bot/）。
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { resolveNyraHome } from "../memory.ts";
import { scrubSecretText } from "../secretScrub.ts";
import { recordBotEventAsync } from "./approvalBridge.ts";
import { atomicWriteJsonAsync, withBotFileLockAsync } from "./dedupAndQuota.ts";
import type { BotNotifierPolicy } from "./types.ts";

export const BOT_NOTIFY_STATE_FILE = "bot-notify-state.json";

export interface NotifierState {
  /** 今日 token 花费。 */
  dailySpentUsd: number;
  /** 当天预算（null = 没配，不告警）。 */
  dailyBudgetUsd: number | null;
  /** 挂起审批数。 */
  pendingApprovals: number;
  /** 最老挂起审批已等多久（毫秒；null = 没有挂起）。 */
  oldestPendingApprovalMs: number | null;
  /** 会话队列深度。 */
  queueDepth: number;
}

export interface BotNotifierOptions {
  home: string;
  policy: BotNotifierPolicy;
  /** 机主 id（null = 没配，notifier 不开：只有 owner 能开）。 */
  owner: string | null;
  /** 发消息（BotRunner 传 adapter.sendText；daemon/worker 传新建的适配器）。 */
  send: (chatId: string, threadId: string | null, text: string) => Promise<string>;
  /** 审计回调（BotRunner 挂 bot-audit.jsonl；测试可记下来验）。 */
  audit?: (outcome: string, extra: Record<string, unknown>) => void;
  /** 推送事件要挂的运行 id（没有时为 null，走 evidence/bot/ 回落）。 */
  runId?: string | null;
  /** 读当前状态（BotRunner 传活的读数；daemon/worker 不传，tick 只跑 watch）。 */
  state?: () => NotifierState | null;
  now?: () => number;
  /**
   * 第 5 批：Deliver here——设了投递目标时推送改推到那个 chat，没设走
   * config 的 target_chat_id。返回 null 表示不改。
   */
  deliveryChatId?: () => string | null;
}

export interface TaskResultInput {
  name: string;
  status: string;
  summary: string;
}

interface NotifyStateFile {
  version: number;
  /** 每条件上次推送时间（毫秒时间戳）。 */
  lastNotifiedAt: Record<string, number>;
  /** 每条件上次推送时的值（watch 记哈希）：值没变就不重推。 */
  lastValue: Record<string, string>;
  /** watch 上次见到的文件哈希（"missing" = 文件不存在）。 */
  watchHash: Record<string, string>;
  /**
   * watch 基线推进时间（第 45 批新增，旧账本没有按 0）：多实例合并时
   * 按它判谁的基线新，没有时间戳就分不清新旧、只能整表覆盖。
   */
  watchHashAt: Record<string, number>;
}

function emptyStateFile(): NotifyStateFile {
  return { version: 1, lastNotifiedAt: {}, lastValue: {}, watchHash: {}, watchHashAt: {} };
}

function fileHash(path: string): string | null {
  try {
    if (!existsSync(path) || !statSync(path).isFile()) return "missing";
    const data = readFileSync(path);
    return createHash("sha256").update(data).digest("hex").slice(0, 12);
  } catch {
    return "missing";
  }
}

export class BotNotifier {
  readonly home: string;
  readonly policy: BotNotifierPolicy;
  private readonly owner: string | null;
  private readonly sendFn: BotNotifierOptions["send"];
  private readonly auditFn: BotNotifierOptions["audit"];
  private readonly runId: string | null;
  private readonly stateFn: BotNotifierOptions["state"];
  private readonly nowFn: () => number;
  /** 第 5 批：Deliver here 覆盖（见 BotNotifierOptions）。 */
  private readonly deliveryChatIdFn: BotNotifierOptions["deliveryChatId"];
  private stateFile: NotifyStateFile;

  constructor(opts: BotNotifierOptions) {
    this.home = opts.home;
    this.policy = opts.policy;
    this.owner = opts.owner;
    this.sendFn = opts.send;
    this.auditFn = opts.audit;
    this.runId = opts.runId ?? null;
    this.stateFn = opts.state;
    this.nowFn = opts.now ?? Date.now;
    this.deliveryChatIdFn = opts.deliveryChatId;
    this.stateFile = emptyStateFile();
    this.mergeFromDisk();
  }

  /**
   * 重读状态文件并按 key 合并（第 45 批）：冷却按 lastNotifiedAt 取较新
   * 的那次（值跟着时间走），watch 基线按 watchHashAt 取较新的。别的
   * 实例/进程刚推过的冷却与刚推进的基线立刻可见，本实例整表 save 不再
   * 把它们覆盖回旧值（旧写法会让冷却失效重复推、基线回退重复报变化）。
   * 推送本身不是原子的：两个实例同一 tick 都判 due、都发出，仍可能
   * 重复推一次——合并保证的是状态不回退、重复至多这一轮，不假装能
   * 跨进程恰好一次。
   */
  private mergeFromDisk(): void {
    let disk: NotifyStateFile | null = null;
    try {
      const parsed = JSON.parse(readFileSync(join(resolveNyraHome(this.home), BOT_NOTIFY_STATE_FILE), "utf-8")) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const p = parsed as Partial<NotifyStateFile>;
        disk = emptyStateFile();
        if (p.lastNotifiedAt && typeof p.lastNotifiedAt === "object") disk.lastNotifiedAt = p.lastNotifiedAt;
        if (p.lastValue && typeof p.lastValue === "object") disk.lastValue = p.lastValue;
        if (p.watchHash && typeof p.watchHash === "object") disk.watchHash = p.watchHash;
        if (p.watchHashAt && typeof p.watchHashAt === "object") disk.watchHashAt = p.watchHashAt;
      }
    } catch { /* 没有或损坏都当空状态：最坏是多推一次，不丢告警 */ }
    if (!disk) return;
    const local = this.stateFile;
    for (const [k, at] of Object.entries(disk.lastNotifiedAt)) {
      if (typeof at !== "number" || !Number.isFinite(at)) continue;
      if (at > (local.lastNotifiedAt[k] ?? -Infinity)) {
        local.lastNotifiedAt[k] = at;
        if (typeof disk.lastValue[k] === "string") local.lastValue[k] = disk.lastValue[k];
      }
    }
    for (const [k, v] of Object.entries(disk.lastValue)) {
      if (typeof v === "string" && local.lastValue[k] === undefined) local.lastValue[k] = v;
    }
    for (const [k, hash] of Object.entries(disk.watchHash)) {
      if (typeof hash !== "string") continue;
      const diskAt = typeof disk.watchHashAt[k] === "number" && Number.isFinite(disk.watchHashAt[k]) ? disk.watchHashAt[k] : 0;
      const localAt = local.watchHashAt[k] ?? 0;
      if (diskAt > localAt || (diskAt === localAt && local.watchHash[k] === undefined)) {
        local.watchHash[k] = hash;
        local.watchHashAt[k] = diskAt;
      }
    }
  }

  /** 开的条件：显式开 + 配了 owner + 配了目标会话（config 或 Deliver here）；缺一个就不推。 */
  enabled(): boolean {
    return this.policy.enabled === true && this.owner !== null && this.deliveryTarget() !== null;
  }

  /**
   * 第 5 批：推送目标——Deliver here 优先（设了就推到那个 chat），没设
   * 走 config 的 target_chat_id。两者都没设返回 null。
   */
  deliveryTarget(): string | null {
    try {
      const override = this.deliveryChatIdFn?.() ?? null;
      if (override !== null) return override;
    } catch { /* 覆盖判定故障时回落到 config 目标 */ }
    return this.policy.targetChatId;
  }

  /** 锁内重读合并后整表写（第 45 批）：本地刚提交的冷却/基线时间戳最新，合并不会被磁盘旧值盖掉。
   * 第 100 批：生产 tick 已全切本 async 版，同步私有版退役删除。 */
  private async saveAsync(): Promise<void> {
    await withBotFileLockAsync(this.home, "bot-notify-state", "推送状态账本", async () => {
      this.mergeFromDisk();
      try {
        await atomicWriteJsonAsync(this.home, BOT_NOTIFY_STATE_FILE, this.stateFile);
      } catch { /* 同同步版：状态写盘失败不破坏推送 */ }
    });
  }

  /** 推进 watch 基线（带时间戳，合并时判新旧）。 */
  private setWatchBaseline(id: string, hash: string): void {
    this.stateFile.watchHash[id] = hash;
    this.stateFile.watchHashAt[id] = this.nowFn();
  }

  private audit(outcome: string, extra: Record<string, unknown>): void {
    try { this.auditFn?.(outcome, extra); } catch { /* 审计回调故障不改变推送语义 */ }
  }

  /**
   * 同一条件在冷却期内只推一次（第 44 批拆 check/commit）：这里只判
   * 「该不该推」——值没变且没过冷却就不推；值变了立刻再推，不用等
   * 冷却过。判定本身不写状态：冷却要等 push 成功后 commitNotify 才
   * 落盘，此前先记冷却再发，发送失败也把冷却消费掉，告警静默丢一轮。
   */
  private notifyDue(key: string, value: string): boolean {
    // 第 45 批：判定前重读合并，别的实例刚推过的冷却立刻算数。
    this.mergeFromDisk();
    const lastAt = this.stateFile.lastNotifiedAt[key];
    const lastVal = this.stateFile.lastValue[key];
    return !(lastVal === value && typeof lastAt === "number" && this.nowFn() - lastAt < this.policy.notifyCooldownMs);
  }

  /** push 成功后才记冷却（时间 + 值落盘）；失败不调用，下一轮照样推。
   * 第 100 批：同步私有版退役删除，只剩 async 版。 */
  private async commitNotifyAsync(key: string, value: string): Promise<void> {
    this.stateFile.lastNotifiedAt[key] = this.nowFn();
    this.stateFile.lastValue[key] = value;
    await this.saveAsync();
  }

  /**
   * 发一条推送：成功记审计 + 运行事件；发送失败记审计
   * notify_failed:<kind>（带 target + error）+ stderr 并返回 false
   * （第 44 批：此前失败静默返回，告警丢了没人知道）。调用方据 false
   * 不推进冷却/watch 基线，下一轮重推。
   */
  private async push(kind: string, rawText: string): Promise<boolean> {
    const target = this.deliveryTarget();
    if (target === null) return false;
    // 第 47 批：推送出口中央脱敏——任务摘要里可能带密钥形态文本，
    // 发送与事件摘要都用脱敏版。
    const text = scrubSecretText(rawText);
    try {
      await this.sendFn(target, null, text);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.audit(`notify_failed:${kind}`, { target_chat_id: target, error });
      process.stderr.write(`Bot 主动推送失败（${kind} → ${target}）：${error}\n`);
      return false;
    }
    this.audit(`notify:${kind}`, { target_chat_id: target });
    try {
      await recordBotEventAsync(this.home, this.runId, "bot_notify_sent", { kind, target_chat_id: target, summary: text.slice(0, 100) }, `bot-notify://${kind}`);
    } catch { /* 事件写失败不改变推送结果 */ }
    return true;
  }

  /**
   * 定时/队列任务完成推送：notify_tasks = failures（默认）只推失败，
   * all 成功也推，none 不推。summary 只取前 200 字（调用方已截断过，
   * 这里再截一次防超长）。
   */
  async notifyTaskResult(result: TaskResultInput): Promise<boolean> {
    if (!this.enabled()) return false;
    const mode = this.policy.notifyTasks;
    if (mode === "none") return false;
    const ok = result.status === "ok";
    if (mode === "failures" && ok) return false;
    const summary = result.summary.slice(0, 200);
    const text = ok
      ? `定时任务「${result.name}」已完成：${summary}`
      : `定时任务「${result.name}」失败：${summary}`;
    return this.push("task_result", text);
  }

  /**
   * Heartbeat 巡查 + Watch：一轮检查，返回推出的文案（没异常返回空
   * 数组，不打扰）。state 读不到（daemon/worker 进程没传 state）时只
   * 跑 watch，heartbeat 检查跳过。
   */
  async tick(): Promise<string[]> {
    if (!this.enabled()) return [];
    const pushed: string[] = [];
    const st = this.stateFn ? this.stateFn() : null;
    if (st) {
      // 当天预算用完（冷却 push 成功后才记，失败下一轮重推）。
      if (st.dailyBudgetUsd !== null && st.dailySpentUsd >= st.dailyBudgetUsd && this.notifyDue("daily-budget", "over")) {
        const text = `今天的 token 预算已用完（已花 $${st.dailySpentUsd.toFixed(4)}），今天不再进模型。`;
        if (await this.push("heartbeat", text)) { await this.commitNotifyAsync("daily-budget", "over"); pushed.push(text); }
      }
      // 会话队列积压。
      if (st.queueDepth > this.policy.queueDepthWarn && this.notifyDue("queue", "over")) {
        const text = `会话队列积压：${st.queueDepth} 条消息在排队（超过 ${this.policy.queueDepthWarn} 条的告警线）。`;
        if (await this.push("heartbeat", text)) { await this.commitNotifyAsync("queue", "over"); pushed.push(text); }
      }
      // 挂起审批没人批。
      if (st.pendingApprovals > 0 && st.oldestPendingApprovalMs !== null
        && st.oldestPendingApprovalMs >= this.policy.pendingApprovalWarnMinutes * 60000
        && this.notifyDue("pending-approval", "waiting")) {
        const minutes = Math.floor(st.oldestPendingApprovalMs / 60000);
        const text = `有 ${st.pendingApprovals} 条审批等了超过 ${minutes} 分钟没人批（/status 可看列表）。`;
        if (await this.push("heartbeat", text)) { await this.commitNotifyAsync("pending-approval", "waiting"); pushed.push(text); }
      }
    }
    // Watch：文件哈希变了才推一次，只报“变了”，不含文件内容。
    for (const w of this.policy.watches) {
      const hash = fileHash(w.file) ?? "missing";
      // 第 45 批：读基线前重读合并，别的实例已推进的基线不重复报。
      this.mergeFromDisk();
      const prev = this.stateFile.watchHash[w.id];
      if (prev === undefined) {
        // 第一次见到：只记基线，不推。
        this.setWatchBaseline(w.id, hash);
        await this.saveAsync();
        continue;
      }
      if (prev === hash) continue;
      if (!this.notifyDue(`watch:${w.id}`, hash)) {
        // 同一哈希冷却期内已成功推过（值又变回来了）：基线推进即可，
        // 不重推。此分支只在 commitNotify 已落盘时成立，不会吞告警。
        this.setWatchBaseline(w.id, hash);
        await this.saveAsync();
        continue;
      }
      const text = `监控目标「${w.label}」发生了变化。`;
      // 第 44 批：基线与冷却都等 push 成功后才推进；失败时两者都不动，
      // 下一 tick 哈希仍与基线不同，照样重推（此前先推进再发，失败
      // 就把这次变化静默吞了）。
      if (await this.push("watch", text)) {
        this.setWatchBaseline(w.id, hash);
        await this.commitNotifyAsync(`watch:${w.id}`, hash);
        pushed.push(text);
        try {
          await recordBotEventAsync(this.home, this.runId, "bot_watch_changed", { watch_id: w.id, label: w.label, from_hash: prev, to_hash: hash }, `bot-watch://${w.id}`);
        } catch { /* ignore */ }
      }
    }
    return pushed;
  }
}
