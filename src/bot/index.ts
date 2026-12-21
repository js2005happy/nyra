// src/bot/index.ts — Bot 方向 Phase 3：notifier 主动推送 + 附件处理。
//
// 主链路（Phase 3）：
//   验签与解析（适配器）→ 幂等去重 → 角色路由（router：owner/admin/member/
//   guest）→ 确定性指令优先（/approve、/reject 接真逻辑）→ 群聊 @ 过滤 →
//   配额（用户/天、群聊/分钟、当天预算）→ 附件处理
//   （文本文档提取进上下文，图片只记元信息）→ 会话排队 → 占位
//   “处理中…” → Agent 执行（画像定 mode：guest/member 只读，owner/
//   admin 的写操作逐次走 approvalBridge 聊天内审批）→ 分片回发。
//   另有一条不进主链路的推送线：notifier（Heartbeat 静默巡查 + Watch
//   文件变化 + 定时/队列任务结果），默认全关，见 notifier.ts。
//
// 取消与超时的诚实边界（可靠性打磨第 1 项第一批改后）：/stop 与超时
// 现在向 Agent 传取消信号——在途模型调用 abort、在途工具与子进程被掐
// 断，确认停下后才释放执行槽位（见 docs/cancellation.md）。Bot 侧仍
// 保留 Promise.race 作安全网（信号万一没接住，race 照样不等结果、不回
// 发），并保留取消清理：丢弃 Agent 实例、取消同会话挂起审批、按取消前
// 快照恢复会话文件。审批本身也有 TTL（默认 60 秒，可配），超时自动拒绝。
//
// 权限：角色只认 config 的 bot.owner / bot.admins / bot.members（见
// router.ts）；白名单两道门（Agent 的 disabledTools 不让工具进模型，
// approveFn 里再查一次 isToolAllowed）；审批默认关闭——owner/admin
// 都没配时谁也批不了，写操作一律拒绝。模型兜底链不进 Bot（单 provider，
// 绝不自动换模型）；单次硬顶走 Agent 自带的 checkCost。
//
// 证据：每条处理过的消息写一行 `~/.nyra/bot-audit.jsonl`（只记 channel、
// sessionKey、messageId、结论、字数、花费、错误原因，不记用户原文与
// token；与 mcp-server-audit.jsonl 同款做法）；审批结论另记运行事件
// bot_approval_requested / bot_approval_decided（有运行目录时写它的
// events.jsonl，没有时写 evidence/bot/ 下的证据文件，见 approvalBridge.ts
// 的 recordBotEvent）。
//
// 缺口 42 第二批（BotRunner 接线）：Bot 启动时按 config 的 bot.agent
// （默认 "nyra"）绑一台电脑（binding.ts：已有就用、有 Soul 没电脑就自动建、
// 没 Soul 就不接并提示）；Agent 的工作目录就是电脑的 workspace，消息到了
// 先唤醒电脑、跑完记一笔 task.run 活动，闲置到点的电脑 5 分钟扫一次休眠。
// 聊天里的 /computer-shell <id|own> <命令> 让机主/管理员在指定电脑上跑 shell：
// 跨电脑写操作走 checkComputerAccess（deny 拒绝、ask 走 approvalBridge 审批、
// allow 直接跑），--cred 把 Vault 凭证代填进沙箱环境变量，回显前脱敏。
//
// 缺口 27（常驻多渠道网关，见 src/channels/）：BotRunner 按绑定建——
// 绑定 id、沙箱档位、语音云端开关、mentionOnly 覆盖都经 BotRunnerOptions 传
// 进来；startServices/stopServices 从 startPolling/stopPolling 里抽出来，
// 供网关复用（网关只调 handleMessage，不调 startPolling）；语音附件经
// transcribeVoiceAttachment 转文字当任务（本地优先，云端须绑定显式开）。
// 路由决定本身由网关写 bot-audit.jsonl（outcome routed/dropped，带
// binding_id/rule/reason），本文件的 audit 闭包只给每条记录补 binding_id。
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { renameRetrySync } from "../leafLock.ts";
import { readFile as readFileAsync } from "node:fs/promises";
import { join } from "node:path";
import { Agent, type ApproveFn } from "../agent.ts";
import { loadConfig, loadConfigAsync, resolveHome, resolveProvider, resolveSandbox } from "../config.ts";
import { resolveEnforced } from "../enforcedConfig.ts";
import { getFileKey, getFileKeyAsync, maskKey } from "../keystore.ts";
import { getCredential, getCredentialAsync, getCredentials, getCredentialsAsync } from "../vault.ts";
import { resolvePricing } from "../cost.ts";
import { loadSession, resolveNyraHome, saveSession, sessionPath } from "../memory.ts";
import { buildProviderChain } from "../providers.ts";
import { resolveReviewerModel } from "../reviewer.ts";
import { monthKeyString, UsageLedger } from "../usageLedger.ts";
import { makeTieredCapCheckAsync, type TieredCtxHolder } from "../costCaps.ts";
import type { UsageSnapshot } from "../usage.ts";
// 缺口 27：语音入口（语音指挥）与绑定级沙箱档位。voice.ts 与 channels/bindings.ts
// 都不 import bot/index.ts，没有循环导入。
import { estimateSttCostUsd, httpEndpointOf, resolveVoiceConfig, sniffAudioKind, transcribeAudio } from "../voice.ts";
import { createHash } from "node:crypto";
import { configWithSandboxTier, type BindingSandboxTier } from "../channels/bindings.ts";
import { checkCircleInboundAsync } from "../circles.ts";
import { ApprovalBridge, approvalArgsHash } from "./approvalBridge.ts";
import { resolveBotComputer, resolveBotComputerAsync, type BotComputerBinding } from "./binding.ts";
import { clearDeliverHereAsync, getDeliverHere, setDeliverHereAsync } from "./delivery.ts";
import { recordTaskModelRowAsync, resolveModelRow } from "../modelRows.ts";
import { scheduleCoalescedFsyncAsync } from "../fsyncCoalesce.ts";
import { warnAuditWriteFailure } from "../auditWarn.ts";
import {
  bindTelegramChat,
  bindTelegramChatAsync,
  consumePairingCodeAsync,
  effectiveTelegramOwner,
  isTelegramChatAllowed,
  issuePairingCode,
  issuePairingCodeAsync,
  loadTelegramAllowlist,
  revokePairingCode,
  revokePairingCodeAsync,
  telegramApproverRole,
  telegramRoleFor,
  unbindTelegramChat,
  unbindTelegramChatAsync,
  PAIRING_CODE_TTL_MS,
  type AllowlistRole,
} from "./telegramPairing.ts";
import {
  describeTelegramToken,
  describeTelegramTokenAsync,
  resolveTelegramToken,
  resolveTelegramTokenAsync,
  TELEGRAM_TOKEN_ENV,
} from "./telegramToken.ts";
/** 对外保持原来的导入口径：channels/cli.ts 与 gateway 从这里拿 Telegram 解析。 */
export {
  describeTelegramToken,
  describeTelegramTokenAsync,
  resolveTelegramToken,
  resolveTelegramTokenAsync,
  telegramTokenSourceFromConfig,
  TELEGRAM_TOKEN_ENV,
  TELEGRAM_TOKEN_KEY,
} from "./telegramToken.ts";
import { formatBytes, processAttachments } from "./attachments.ts";
import { DedupStore, QuotaStore, type BudgetReservation } from "./dedupAndQuota.ts";
import { isPidAlive } from "../fileLock.ts";
import { trimMapFifo } from "../bounded.ts";
import { appendLedgerLine, limitFromEnv, pruneCorruptBackupsAsync } from "../resourceLimits.ts";
import { splitMessage } from "./formatter.ts";
import { scrubSecretText } from "../secretScrub.ts";
import { BotNotifier } from "./notifier.ts";
import {
  checkComputerAccessAsync,
  computerResourceSummary,
  computerResourceSummaryAsync,
  computerWorkspacePath,
  getComputerAsync,
  handleComputer,
  listComputers,
  listComputersAsync,
  recordComputerActivityAsync,
  runComputerShell,
  sleepDueComputers,
  sleepDueComputersAsync,
  touchComputerActivityAsync,
  validateComputerId,
  wakeComputerAsync,
  type BotComputer,
} from "./computer.ts";
import { botToolRedlineVerdict, handleBusinessRedlines } from "../businessRedlines.ts";
import { wrapUntrusted } from "../untrusted.ts";

/** 给 schedule daemon / task worker 共用（buildNotifierFromConfig 的返回类型）。 */
export { BotNotifier } from "./notifier.ts";
import { agentOptionsForProfile, isToolAllowed, ownerIdForChannel, policyHasBareIds, profileForRole, resolveRole, type BotProfile, type BotRole } from "./router.ts";
import { SessionQueue } from "./sessionQueue.ts";
import { TelegramAdapter } from "./channels/telegram.ts";
import { DiscordAdapter } from "./channels/discord.ts";
import { SlackAdapter } from "./channels/slack.ts";
import { WhatsAppAdapter } from "./channels/whatsapp.ts";
import {
  botPolicyFromConfig,
  memorySessionIdFor,
  sessionKeyFor,
  type BotPolicy,
  type ChannelAdapter,
  type InboundMessage,
} from "./types.ts";
import { getTeam, getTeamAsync, requireCharter, requireCharterAsync, type Team } from "../team.ts";

export const BOT_AUDIT_FILE = "bot-audit.jsonl";
/** 第 40 批：Bot 进程内缓存的会话 Agent 上限（超限淘汰最旧空闲会话）。 */
export const BOT_AGENTS_MAX = 200;
export const BOT_TELEGRAM_PID_FILE = "bot-telegram.pid";
export const BOT_DISCORD_PID_FILE = "bot-discord.pid";
export const BOT_SLACK_PID_FILE = "bot-slack.pid";
export const BOT_WHATSAPP_PID_FILE = "bot-whatsapp.pid";
export const DISCORD_TOKEN_ENV = "DISCORD_BOT_TOKEN";
export const SLACK_APP_TOKEN_ENV = "SLACK_APP_TOKEN";
export const SLACK_BOT_TOKEN_ENV = "SLACK_BOT_TOKEN";
export const WHATSAPP_TOKEN_ENV = "WHATSAPP_ACCESS_TOKEN";
export const WHATSAPP_PHONE_ID_ENV = "WHATSAPP_PHONE_NUMBER_ID";
export const WHATSAPP_APP_SECRET_ENV = "WHATSAPP_APP_SECRET";
/**
 * 密码箱/keys.json 里的条目名就是环境变量名（与 keystore 的口径一致：
 * `telegram-bot-token` 这种小写连字符名过不了 validEnvName，进不了
 * keys.json；webhook-secret 这类例外只走密码箱，不走 keys.json）。
 */
export const DISCORD_TOKEN_KEY = "DISCORD_BOT_TOKEN";
export const SLACK_APP_TOKEN_KEY = "SLACK_APP_TOKEN";
export const SLACK_BOT_TOKEN_KEY = "SLACK_BOT_TOKEN";
export const WHATSAPP_TOKEN_KEY = "WHATSAPP_ACCESS_TOKEN";
export const WHATSAPP_PHONE_ID_KEY = "WHATSAPP_PHONE_NUMBER_ID";
export const WHATSAPP_APP_SECRET_KEY = "WHATSAPP_APP_SECRET";

export interface AgentRunResult {
  text: string;
  promptTokens: number;
  completionTokens: number;
  spentUsd: number | null;
}

export type AgentRunFn = (sessionKey: string, text: string, signal: AbortSignal) => Promise<AgentRunResult>;

export interface BotRunnerOptions {
  home: string;
  workdir: string;
  config: Record<string, unknown>;
  adapter: ChannelAdapter;
  /** 注入的模型执行（测试用假 runner；不传用真 Agent）。 */
  agentRun?: AgentRunFn;
  /** 本 Bot 的 Soul 身份（测试里模拟不同 agent 用；不传读 config 的 bot.agent）。 */
  agent?: string;
  // 缺口 27：渠道网关（src/channels/gateway.ts）按绑定建 runner 时传。
  /** 这台 runner 归属的绑定 id（进 bot-audit.jsonl 的 binding_id，供路由回放关联）。 */
  bindingId?: string;
  /**
   * 第 5 批：Telegram 配对门——只在直接跑 `nyra bot telegram start` 时开
   * （handleBot 传 true）。网关按绑定建 runner 时不传，测试直接构造时也不传，
   * 默认不开：不然没配对的老测试与网关绑定都会被这道门拦住。门本身只认
   * Telegram 消息，其他渠道不受影响。
   */
  telegramPairingGate?: boolean;
  /** 绑定级沙箱档位（strict/standard/open；不传用全局 config 的沙箱设置）。 */
  sandboxOverride?: BindingSandboxTier;
  /** 语音消息是否允许走云端转写（默认只走本地 whisper.cpp；云端须绑定显式开）。 */
  voiceCloud?: boolean;
  /** 注入的语音转写（测试用假转写；不传走默认实现：下载 → 本地优先/云端）。 */
  voiceTranscribe?: VoiceTranscriber;
  /** 策略覆盖（目前只用 mentionOnly：绑定的 mentionOnly 优先于全局 config）。 */
  policyOverride?: { mentionOnly?: boolean };
}

/** 语音转写器：给一段语音字节与 mime 类型，返回转写文本与引擎名；转不了返回 null。 */
export type VoiceTranscriber = (bytes: Buffer, mimeType: string, fileName?: string) => Promise<{ text: string; engine: string } | null>;

export interface BotStatus {
  running: boolean;
  model: string | null;
  queueDepth: number;
  activeSessions: string[];
  todaySpentUsd: number;
  dedupSize: number;
  monthlySpentUsd: number | null;
  /** 当前挂起的审批数（/status 里能看到有没有等着批的）。 */
  pendingApprovals: number;
}

interface AuditRecord {
  ts: string;
  channel: string;
  session_key: string;
  message_id: string;
  outcome: string;
  chars?: number;
  spent_usd?: number | null;
  error?: string | undefined;
  /** 审批审计：审批 id、工具名、决定人、事件落点（events / evidence / none）。 */
  approval_id?: string | undefined;
  tool?: string | undefined;
  decided_by?: string | undefined;
  event_channel?: string | undefined;
  /** 缺口 27：路由审计——命中哪条绑定、哪条规则、为什么（dropped 时是丢弃原因）。 */
  binding_id?: string;
  rule?: string;
  reason?: string;
  /** 第 44 批投递失败审计：目标 chat、审批提示是否送达、分片送达数。 */
  target_chat_id?: string | undefined;
  prompt_delivered?: boolean | undefined;
  delivered_chunks?: number | undefined;
  total_chunks?: number | undefined;
}

/** 渠道审计写一行（网关写路由决定用；BotRunner 内部走私有的 appendAudit）。 */
export function appendBotAudit(home: string, rec: AuditRecord): void {
  appendAudit(home, rec);
}

function appendAudit(home: string, rec: AuditRecord): void {
  try {
    const dir = resolveNyraHome(home);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, BOT_AUDIT_FILE);
    appendLedgerLine(path, JSON.stringify(rec)); // 第 54 批：达阈值分段轮转，只分段不删行
    void scheduleCoalescedFsyncAsync(path);
    if (process.platform !== "win32") { try { chmodSync(path, 0o600); } catch { /* ignore */ } }
  } catch (err) { /* 审计写失败不破坏消息处理，但丢账要可见（第 44 批） */ warnAuditWriteFailure("bot-audit.jsonl", err); }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 解析行首的确定性指令：`/help`、`/help@BotName` 都认；正文里的 `/x` 不算。 */
export function parseBotCommand(text: string): { command: string; args: string } | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return null;
  const first = trimmed.split(/\s+/)[0] ?? "";
  const body = first.slice(1);
  if (!body) return null;
  const at = body.indexOf("@");
  const command = (at >= 0 ? body.slice(0, at) : body).toLowerCase();
  // 缺口 42 第二批：命令名允许连字符（/computer-shell）。连字符只出现在命令
  // 名里，参数部分不受影响；未知指令仍由 handleCommand 的 default 回“未知指令”。
  if (!/^[a-z][a-z0-9_-]*$/.test(command)) return null;
  return { command, args: trimmed.slice(first.length).trim() };
}

/** 第 51 批：裸 id 迁移提示每进程只打一次（网关多 runner 不刷屏）。 */
let barePolicyIdsWarned = false;

/** 策略解析共用核心（第 90 批）：同步构造器与 async 工厂同口径（含绑定级 mentionOnly 覆盖）。 */
function policyForOptions(opts: BotRunnerOptions): BotPolicy {
  return opts.policyOverride?.mentionOnly !== undefined
    ? { ...botPolicyFromConfig(opts.config), mentionOnly: opts.policyOverride.mentionOnly }
    : botPolicyFromConfig(opts.config);
}

/** 第 51 批裸 id 提示（构造器与工厂共用、每进程一次，提示时机都在绑定解析之前）。 */
function warnBarePolicyIds(policy: BotPolicy): void {
  if (barePolicyIdsWarned || !policyHasBareIds(policy)) return;
  barePolicyIdsWarned = true;
  process.stderr.write("提示：config 的 bot.owner/admins/members 里有裸 id，现在只在 Telegram 生效；其他渠道请写成 channel:id（例如 discord:123456）。\n");
}

/** 电脑绑定失败提示（构造器与工厂共用，文案一处）。 */
function warnBindingFailure(err: unknown): void {
  process.stderr.write(`Bot 电脑绑定失败（${err instanceof Error ? err.message : String(err)}）：先用启动目录跑任务。\n`);
}

/** 没接上持久电脑提示（构造器与工厂共用，文案一处）。 */
function warnNoBoundComputer(agent: string): void {
  process.stderr.write(`Bot 未接持久电脑（agent ${agent} 没有 Soul 或电脑建不出来）：任务在启动目录跑；跑 \`nyra soul init ${agent}\` 与 \`nyra bot computer create --agent ${agent}\` 接入持久电脑。\n`);
}

/**
 * 团队校验纯判定核心（第 90 批）：找不到 / 已解散 / 非参谋长非成员三道
 * fail-closed 抛错文案一处，同步构造器与 async 工厂共用；Charter 门在
 * 调用方按同步/async 面各走一遍（顺序都在本判定之后）。
 */
function teamVerdict(team: Team | null, teamRef: string, agent: string): { teamId: string; teamRole: "chief" | "member" } {
  if (!team) throw new Error(`Bot 团队模式启动失败：找不到团队 ${teamRef}（先跑 nyra team create 建团队，或把 config.json 的 bot.team 清掉）`);
  if (team.status !== "active") throw new Error(`Bot 团队模式启动失败：团队 ${team.name} 已解散`);
  if (agent !== team.chief && !team.members.includes(agent)) {
    throw new Error(`Bot 团队模式启动失败：agent ${agent} 不是团队 ${team.name} 的参谋长也不是成员（参谋长 ${team.chief}，成员 ${team.members.join("、")}）`);
  }
  return { teamId: team.id, teamRole: agent === team.chief ? "chief" : "member" };
}

/** Charter 门失败的包装文案（构造器与工厂共用，文案一处）。 */
function charterFailure(err: unknown): Error {
  return new Error(`Bot 团队模式启动失败：${err instanceof Error ? err.message : String(err)}`);
}

/**
 * 第 90 批 async 工厂预载结果：电脑绑定与团队判定在工厂里 async 解析完，
 * 经此符号键交给构造器，构造器不再重走同步三件。符号不导出——外部调用方
 * 无法伪造预载结果绕过团队校验（普通同名字段一律忽略，仍走全校验）。
 */
const BOT_RUNNER_PRELOADED = Symbol("BotRunner.preloaded");

interface BotRunnerPreloaded {
  binding: BotComputerBinding | null;
  teamId: string | null;
  teamRole: "chief" | "member" | null;
}

type BotRunnerOptionsInternal = BotRunnerOptions & { [BOT_RUNNER_PRELOADED]?: BotRunnerPreloaded };

export class BotRunner {
  readonly home: string;
  readonly workdir: string;
  readonly config: Record<string, unknown>;
  readonly policy: BotPolicy;
  readonly adapter: ChannelAdapter;
  /** 本 Bot 的 Soul 身份（config 的 bot.agent，默认 "nyra"；电脑挂在这个身份下）。 */
  readonly agent: string;
  /** GROK-1：本 Bot 跑在哪个团队里（config 的 bot.team；null = 不在团队里）。 */
  readonly teamId: string | null;
  /** GROK-1：本 Bot 在团队里的角色（chief = 参谋长；member = 成员；null = 不在团队里）。 */
  readonly teamRole: "chief" | "member" | null;
  /** 绑上的电脑（缺口 42 第二批；没接上时为 null，任务仍在启动目录跑）。 */
  readonly boundComputer: BotComputer | null;
  /** Agent 实际的工作目录：接上电脑时是电脑的 workspace，否则是启动目录。 */
  readonly agentWorkdir: string;
  readonly queue = new SessionQueue();
  readonly dedup: DedupStore;
  readonly quota: QuotaStore;
  readonly bridge: ApprovalBridge;
  /** 场景 B 主动推送（Phase 3）：Heartbeat + Watch + 任务结果推送。 */
  readonly notifier: BotNotifier;
  readonly modelName: string | null;
  private readonly agentRunFn: AgentRunFn;
  /** 缺口 27：渠道网关按绑定建 runner 时传（见 BotRunnerOptions）。 */
  readonly bindingId: string | null;
  /** 第 5 批：Telegram 配对门开关（只直接启动时开，见 BotRunnerOptions）。 */
  private readonly telegramPairingGate: boolean;
  readonly sandboxOverride: BindingSandboxTier | null;
  readonly voiceCloud: boolean;
  private readonly voiceTranscribeFn: VoiceTranscriber | null;
  /** 云端转写用的 provider endpoint（懒建、建一次；建不出来记 null，不再重试）。 */
  private voiceEndpointCache: { done: boolean; endpoint: { baseUrl: string; apiKey: string } | null } = { done: false, endpoint: null };
  /** 每会话一个 Agent 实例；角色变了就重建（画像、mode、白名单都跟着角色走）。
   *  第 40 批：长驻 Bot 按会话索引的表都要有上限——agents 超限淘汰最旧的
   *  空闲会话（会话文件在盘上，下条消息重建 Agent 续上；用量快照一并删，
   *  免得新 Agent 的累计值与旧快照做 delta 丢计数）。 */
  private agents = new Map<string, { agent: Agent; role: BotRole }>();
  /** 第 97 批：buildAgent 切 async 后同会话并发首建的在途 Promise——
   *  同步版靠原子执行防双建，async 版靠这张表收敛到同一个 Agent。 */
  private agentBuilds = new Map<string, Promise<Agent>>();
  /** 每会话上次 flush 的用量快照（delta 制记账，与 CLI 的 makeUsageFlusher 同口径）。 */
  private lastSnap = new Map<string, UsageSnapshot>();
  private lastSpent = new Map<string, number | null>();
  private ledger: UsageLedger;
  /** 取消过的会话（后台调用结束后的恢复守门：epoch 变了说明已有新任务，不恢复）。
   *  epoch 取全局递增号（不按会话从 1 数）：表超限淘汰旧会话后，新任务的
   *  epoch 也不会与淘汰前挂着的旧闭包撞号。 */
  private abortEpochs = new Map<string, number>();
  private epochCounter = 0;
  /** 本次排队任务的请求上下文（chatId/threadId/发信人/画像；approveFn 靠它找审批提示该发去哪）。 */
  private sessionCtx = new Map<string, { chatId: string; threadId: string | null; senderId: string; profile: BotProfile }>();
  /** 审批过期扫荡的定时器（startPolling 起、stopPolling 停）。 */
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  /** 电脑闲置休眠扫荡的定时器（缺口 42 第二批；startPolling 起、stopPolling 停）。 */
  private computerSweepTimer: ReturnType<typeof setInterval> | null = null;
  /** 主动推送的巡查定时器（startPolling 起、stopPolling 停；notifier 没开时不建）。 */
  private notifyTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private stopController: AbortController | null = null;
  /** 未绑定私聊的配对提示冷却（chatId → 上次提示时间；每小时最多一次，防刷屏）。 */
  private pairHintCooldown = new Map<string, number>();
  /** 第 55 批：附件下载+语音转写预处理并发计数（入队前；超限明示拒绝不等待）。 */
  private preprocessActive = 0;

  /** 未绑定私聊该不该回配对提示（每小时最多一次）。 */
  private shouldHintPairing(chatId: string): boolean {
    const now = Date.now();
    const last = this.pairHintCooldown.get(chatId) ?? 0;
    if (now - last < 3600000) return false;
    this.pairHintCooldown.set(chatId, now);
    // 超限淘汰最旧的冷却记录：被淘汰的聊天最多多收一次配对提示，无害。
    trimMapFifo(this.pairHintCooldown, 1000);
    return true;
  }

  /**
   * 第 90 批 async 工厂（生产调用方走此面）：电脑绑定与团队校验在构造前
   * async 预载——resolveBotComputerAsync / getTeamAsync /
   * requireCharterAsync，校验顺序（裸 id 提示 → 电脑绑定（失败降级提示、
   * 不拒绝启动）→ 团队存在/状态/成员 → Charter 门）与抛错/提示文案和
   * 同步构造器逐字一致，团队任一不满足照样 fail-closed 拒绝启动（只是
   * 改为 reject）。预载结果经不导出的符号键交给构造器，构造器不再重走
   * 同步三件、也不重复打绑定提示。
   */
  static async create(opts: BotRunnerOptions): Promise<BotRunner> {
    const policy = policyForOptions(opts);
    warnBarePolicyIds(policy);
    const agent = opts.agent ?? policy.agent;
    let binding: BotComputerBinding | null = null;
    try {
      binding = await resolveBotComputerAsync(opts.home, agent);
    } catch (err) {
      warnBindingFailure(err);
    }
    if (!binding) warnNoBoundComputer(agent);
    let teamId: string | null = null;
    let teamRole: "chief" | "member" | null = null;
    if (policy.team) {
      const verdict = teamVerdict(await getTeamAsync(opts.home, policy.team), policy.team, agent);
      try {
        await requireCharterAsync(opts.home, agent, "Bot 团队模式");
      } catch (err: unknown) {
        throw charterFailure(err);
      }
      teamId = verdict.teamId;
      teamRole = verdict.teamRole;
    }
    return new BotRunner({ ...opts, [BOT_RUNNER_PRELOADED]: { binding, teamId, teamRole } } as BotRunnerOptions);
  }

  /**
   * @deprecated 第 90 批登记：async 上下文改用 BotRunner.create（电脑绑定/
   * 团队校验 async 预载）；同步构造器保留兼容——同步调用方与既有测试仍
   * 走此面，绑定构造时定死、团队校验同步 fail-closed 抛错，顺序/文案与
   * 工厂逐字一致。工厂经符号键传预载时本构造器跳过同步三件。
   */
  constructor(opts: BotRunnerOptions) {
    this.home = opts.home;
    this.workdir = opts.workdir;
    this.config = opts.config;
    // 缺口 27：绑定级 mentionOnly 覆盖全局 config（绑定的口径优先于全局；
    // 不传覆盖时行为与以前一致）。
    this.policy = policyForOptions(opts);
    this.bindingId = opts.bindingId ?? null;
    // 第 51 批：policy 裸 id 只在 Telegram 生效（兼容旧配置）；其他
    // 渠道要写 channel:id。配了裸 id 就提示迁移，每进程一次（工厂预载
    // 时已在绑定解析前打过，此处靠每进程一次的标记不重复打）。
    warnBarePolicyIds(this.policy);
    this.telegramPairingGate = opts.telegramPairingGate ?? false;
    this.sandboxOverride = opts.sandboxOverride ?? null;
    this.voiceCloud = opts.voiceCloud ?? false;
    this.voiceTranscribeFn = opts.voiceTranscribe ?? null;
    this.adapter = opts.adapter;
    // 缺口 42 第二批：BotRunner 接电脑。构造时定死绑定（运行中换电脑要重启）；
    // 没接上（没 Soul 或建电脑失败）时任务仍在启动目录跑，并打一条提示——
    // 没电脑的 Bot 在第一批之前就是这么跑的，不因电脑接不上而拒绝启动。
    this.agent = opts.agent ?? this.policy.agent;
    // 第 89 批登记：构造器不能 await，此处 resolveBotComputer 与下方
    // getTeam/requireCharter 同步面保留（绑定构造时定死、团队校验须同步
    // fail-closed 抛错）；async 双生 resolveBotComputerAsync/getTeamAsync
    // 供 async 上下文。第 90 批已加 BotRunner.create 工厂 async 预载三件
    // 并切生产调用方，同步面只剩本构造器兼容路径（预载在场时跳过）。
    const preloaded = (opts as BotRunnerOptionsInternal)[BOT_RUNNER_PRELOADED];
    let binding: BotComputerBinding | null = null;
    if (preloaded) {
      binding = preloaded.binding;
    } else {
      try {
        binding = resolveBotComputer(opts.home, this.agent);
      } catch (err) {
        warnBindingFailure(err);
      }
    }
    this.boundComputer = binding?.computer ?? null;
    this.agentWorkdir = binding?.workdir ?? opts.workdir;
    // 工厂预载时未接电脑提示已在预载阶段打过，此处不重复打。
    if (!binding && !preloaded) warnNoBoundComputer(this.agent);
    // GROK-1：团队模式——配了 bot.team 时 Bot 只能是该团队的参谋长或成员，
    // 且须有完整 Charter 才能接单；三者任一不满足直接拒绝启动（fail-closed，
    // 不静默跑成单机 Bot）。没配团队时 teamId/teamRole 都是 null，行为不变。
    // 工厂预载时判定已 async 做完（判定/文案共用 teamVerdict 与
    // charterFailure），此处直接用预载结论。
    if (preloaded) {
      this.teamId = preloaded.teamId;
      this.teamRole = preloaded.teamRole;
    } else if (this.policy.team) {
      const verdict = teamVerdict(getTeam(opts.home, this.policy.team), this.policy.team, this.agent);
      try {
        requireCharter(opts.home, this.agent, "Bot 团队模式");
      } catch (err: unknown) {
        throw charterFailure(err);
      }
      this.teamId = verdict.teamId;
      this.teamRole = verdict.teamRole;
    } else {
      this.teamId = null;
      this.teamRole = null;
    }
    this.dedup = new DedupStore(opts.home);
    this.quota = new QuotaStore(opts.home);
    this.bridge = new ApprovalBridge({
      home: opts.home,
      policy: this.policy,
      // 第 51 批：桥带本 runner 的渠道，policy 复合键按渠道判定。
      channel: this.adapter.channel,
      send: (chatId, threadId, text, buttons) =>
        this.adapter.sendText({ chatId, threadId, text, inlineKeyboard: buttons }),
      edit: (chatId, messageId, text) => this.adapter.editText(chatId, messageId, text),
      // 第 5 批：配对绑定的 owner/admin 也能批（动态层；policy 的
      // owner/admins 仍认，回落见 approvalBridge.ts 的 canApprove）。
      // 第 51 批：只有 Telegram runner 装配对判定——配对账本是
      // Telegram 的，其他渠道同数字 id 不能冒认配对绑定的机主；
      // 其他渠道只走各自 policy（channel:id）判定。
      isApprover: this.adapter.channel === "telegram"
        ? (senderId, chatId) => telegramApproverRole(opts.home, senderId, chatId, this.policy)
        : undefined,
      // 第 5 批：Deliver here——设了投递目标时审批卡片改发到那个 chat。
      approvalChatOverride: () => {
        const d = getDeliverHere(opts.home);
        return d && d.channel === this.adapter.channel ? d.chatId : null;
      },
      audit: (outcome, extra) => {
        appendAudit(this.home, {
          ts: new Date().toISOString(),
          channel: this.adapter.channel,
          session_key: typeof extra["session_key"] === "string" ? extra["session_key"] : "",
          message_id: typeof extra["approval_id"] === "string" ? extra["approval_id"] : "",
          outcome,
          approval_id: typeof extra["approval_id"] === "string" ? extra["approval_id"] : undefined,
          tool: typeof extra["tool"] === "string" ? extra["tool"] : undefined,
          decided_by: typeof extra["decided_by"] === "string" ? extra["decided_by"] : undefined,
          event_channel: typeof extra["event_channel"] === "string" ? extra["event_channel"] : undefined,
          // 第 44 批：提示/结论投递失败的 error 与目标透传进审计，别在映射层丢掉。
          error: typeof extra["error"] === "string" ? extra["error"] : undefined,
          target_chat_id: typeof extra["target_chat_id"] === "string" ? extra["target_chat_id"] : undefined,
          prompt_delivered: typeof extra["prompt_delivered"] === "boolean" ? extra["prompt_delivered"] : undefined,
          ...(this.bindingId ? { binding_id: this.bindingId } : {}),
        });
      },
    });
    this.ledger = new UsageLedger(opts.home);
    // Phase 3：主动推送（Heartbeat + Watch + 任务结果）。notifier 自己
    // 认 enabled / owner / target_chat_id 三个开的条件，缺一个就不推。
    this.notifier = new BotNotifier({
      home: opts.home,
      policy: this.policy.notifier,
      // 第 5 批：Telegram 时 owner 取生效值（config 没配时取第一个配对
      // 绑定的 owner chat）；其他渠道仍只认 config 的 owner。
      owner: this.adapter.channel === "telegram"
        ? effectiveTelegramOwner(opts.home, this.policy)
        : ownerIdForChannel(this.policy, this.adapter.channel),
      send: (chatId, threadId, text) => this.adapter.sendText({ chatId, threadId, text }),
      // 第 5 批：Deliver here——设了投递目标时推送改推到那个 chat。
      deliveryChatId: () => {
        const d = getDeliverHere(opts.home);
        return d && d.channel === this.adapter.channel ? d.chatId : null;
      },
      audit: (outcome, extra) => {
        appendAudit(this.home, {
          ts: new Date().toISOString(),
          channel: this.adapter.channel,
          session_key: typeof extra["session_key"] === "string" ? extra["session_key"] : "",
          message_id: "",
          outcome,
          // 第 44 批：notify_failed 的 error 与目标透传进审计。
          error: typeof extra["error"] === "string" ? extra["error"] : undefined,
          target_chat_id: typeof extra["target_chat_id"] === "string" ? extra["target_chat_id"] : undefined,
          ...(this.bindingId ? { binding_id: this.bindingId } : {}),
        });
      },
      state: () => {
        return {
          dailySpentUsd: this.quota.dailySpentUsd(),
          dailyBudgetUsd: this.policy.dailyTokenBudgetUsd,
          pendingApprovals: this.bridge.pendingCount(),
          oldestPendingApprovalMs: this.bridge.oldestPendingAgeMs(),
          queueDepth: this.queue.totalDepth(),
        };
      },
    });
    let model: string | null = null;
    try {
      const cfg = resolveProvider({ home: opts.home, config: opts.config });
      model = `${cfg.name}:${cfg.model}`;
    } catch { /* 模型名拿不到时 /model 如实说未配置 */ }
    this.modelName = model;
    this.agentRunFn = opts.agentRun ?? ((k, t, s) => this.runRealAgent(k, t, s));
  }

  // -- Agent 执行（复用 agent.ts / tools.ts 的执行路径，不另起执行器） ----

  /**
   * Agent 的审批回调（checkApproval 经 approveFn 调到这里）：
   * 白名单外的工具直接拒绝、不建审批（第二道门）；白名单内的写操作建挂
   * 起审批、等聊天里的决定。放行只决定这一次调用能不能跑——花费照常
   * 进账本、单次硬顶照常由 checkCost 在轮次里执行，审批绕不过配额。
   */
  private approveViaBridge(sessionKey: string, profile: BotProfile): ApproveFn {
    return async (tool, summary, details) => {
      // 缺口 51：业务动作硬红线——never 档直接拒绝、不建挂起审批（不浪费一次
      // 人工审批；即使已批准也不放行）。approve 档走下面的正常审批链。
      const redline = botToolRedlineVerdict(this.home, tool);
      if (redline?.blocked) {
        return { approved: false, feedback: `业务动作红线拦截：${redline.reason}` };
      }
      if (!isToolAllowed(profile, tool)) {
        return { approved: false, feedback: `工具 ${tool} 不在你的角色（${profile.role}）白名单里，不能执行。` };
      }
      if (!profile.canRequestApproval) {
        return { approved: false, feedback: "你的角色不能发起审批。" };
      }
      const ctx = this.sessionCtx.get(sessionKey);
      if (!ctx) {
        return { approved: false, feedback: "会话上下文丢失，无法发起审批。" };
      }
      // 第 51 批：指纹纳入完整参数（details 全量 + 摘要全文，只进
      // 哈希不落明文）——同路径换内容、同工具换文本不再命中旧授权。
      const argsHash = approvalArgsHash({
        tool,
        command: (details as Record<string, unknown> | undefined)?.["command"],
        fileTarget: (details as Record<string, unknown> | undefined)?.["fileTarget"],
        cwd: (details as Record<string, unknown> | undefined)?.["cwd"],
        args: details ?? {},
        summary,
      });
      // 授权覆盖：同一工具 + 同一参数指纹已有 session/always 授权时直接放行，
      // 不建挂起审批；红线与角色白名单已在上面查过——授权绕不过那两道门。
      // 第 51 批：查授权带渠道/发信人/角色，绑定校验见 approvalBridge。
      if (await this.bridge.tryGrantAsync(tool, argsHash, sessionKey, {
        channel: this.adapter.channel,
        senderId: ctx.senderId,
        role: profile.role,
      })) return true;
      const approval = await this.bridge.requestApproval({
        sessionKey,
        chatId: ctx.chatId,
        threadId: ctx.threadId,
        tool,
        summary,
        argsHash,
        requestedBy: ctx.senderId,
        requestedByRole: profile.role,
        channel: this.adapter.channel,
      });
      const decision = await this.bridge.waitForDecision(approval.id);
      if (decision.approved) return true;
      return { approved: false, feedback: decision.reason || "审批未通过。" };
    };
  }

  private async buildAgent(sessionKey: string, profile: BotProfile): Promise<Agent> {
    const sessionId = memorySessionIdFor(sessionKey);
    const primaryCfg = resolveProvider({ home: this.home, config: this.config });
    const provider = buildProviderChain(primaryCfg, [primaryCfg.name], null, {
      resolver: (name: string) => resolveProvider({ home: this.home, config: this.config, providerName: name }),
    });
    const hasCredentials = (provider as unknown as { hasCredentials?: () => boolean }).hasCredentials;
    if (typeof hasCredentials === "function" && !hasCredentials.call(provider)) {
      throw new Error("未找到可用的模型 API 凭据：请先配好 provider 的 Key");
    }
    // 缺口 27：绑定级沙箱档位覆盖全局 config（NYRA_SANDBOX* 环境变量仍
    // 最高，见 resolveSandbox；没绑定档位时行为与以前一致）。
    const agentConfig = this.sandboxOverride ? configWithSandboxTier(this.config, this.sandboxOverride) : this.config;
    const sandbox = resolveSandbox(agentConfig);
    // 缺口 43 第三批：分层成本上限——Bot 的 agent id 就是 this.agent（BotRunner
    // 构造时定死），回调收本次运行进行中的花费、超了先建暂停记录再抛错中止。
    // 暂停记录没运行 id 时不带 taskId（Bot 任务不在任务板上时没有 taskId）。
    const tieredCtx: TieredCtxHolder = {};
    // 第 92 批：分层回调切 async 版（判定/暂停/预留层全走 Async 面，
    // Agent 侧 await；文案与 fail-closed 口径与同步版逐字一致）。
    const tieredCapCheck = makeTieredCapCheckAsync(this.home, this.agent, tieredCtx);
    // 画像定 Agent：mode / interactive / 白名单 / 系统提示词 / 步数都跟着角色走
    //（guest/member 只读；owner/admin 的写操作逐次走 approvalBridge）。
    // 工作目录是 Bot 那台电脑的 workspace（缺口 42 第二批；没接电脑时是启动目录）。
    const ao = agentOptionsForProfile(profile);
    // 第 97 批：证据存储 async 初始化（Agent.createAsync），不再构造期同步 IO。
    return Agent.createAsync(provider, {
      workdir: this.agentWorkdir,
      mode: ao.mode,
      maxTurns: ao.maxTurns,
      sessionId,
      interactive: ao.interactive,
      approveFn: ao.interactive ? this.approveViaBridge(sessionKey, profile) : null,
      disabledTools: ao.disabledTools,
      // 第 52 批 C 区：来源按角色定——guest/member 是对端（peer，写
      // 操作进提议门、私人读工具已在 router 白名单里排除）；owner 与
      // admin 保持 local（admin 的写操作本来就逐次走 approvalBridge
      // 审批，改成 peer 会改变既有语义，故注明保留）。
      origin: profile.role === "guest" || profile.role === "member" ? "peer" : "local",
      // 第 55 批全局闸类别：owner 私聊是机主交互（保留格），admin
      // 后台，guest/member 对端（不排队、满格直接拒）。
      gateClass: profile.role === "owner" ? "owner" : profile.role === "admin" ? "background" : "peer",
      systemInstructions: ao.systemInstructions,
      messages: loadSession(sessionId, this.home),
      channel: this.adapter.channel,
      home: this.home,
      maxCostUsd: (() => {
        const enf = resolveEnforced(this.config).values;
        if (typeof enf["max_cost_usd"] === "number") return enf["max_cost_usd"];
        return typeof this.config["max_cost_usd"] === "number" ? (this.config["max_cost_usd"] as number) : null;
      })(),
      pricing: resolvePricing(this.config["pricing"], primaryCfg.model),
      // 缺口 43 第三批：分层成本上限（与单次硬顶同级硬停）。
      tieredCapCheck,
      // GROK-1：团队模式（config bot.team 配了时）——Bot 跑参谋长/成员的 Soul，
      // 团队审批门（GROK-3）按 teamId 判定；没配团队时不传，行为与以前一致。
      ...(this.teamId ? { soulAgent: this.agent, teamId: this.teamId, teamRole: this.teamRole } : {}),
      reviewerModel: resolveReviewerModel(this.config).model,
      sandbox: { backend: sandbox.backend, mode: sandbox.mode as "read-only" | "workspace-write" | "danger-full-access", allowNet: sandbox.allowNet },
    });
  }

  private async getAgent(sessionKey: string, profile: BotProfile): Promise<Agent> {
    const cached = this.agents.get(sessionKey);
    if (cached && cached.role === profile.role) {
      // 命中刷新位置：淘汰按最近使用走，活跃会话不被先淘汰。
      this.agents.delete(sessionKey);
      this.agents.set(sessionKey, cached);
      return cached.agent;
    }
    // 第 97 批：同会话已有在途首建时等它落地再复查缓存（角色可能
    // 已变，复查后该重建仍重建），不并发双建两个 Agent 抢同一会话。
    const pending = this.agentBuilds.get(sessionKey);
    if (pending) {
      await pending.catch(() => null);
      return this.getAgent(sessionKey, profile);
    }
    const build = (async (): Promise<Agent> => {
      const agent = await this.buildAgent(sessionKey, profile);
      this.agents.set(sessionKey, { agent, role: profile.role });
      // 超限淘汰最旧的空闲会话（正在跑的不淘汰）；连带删用量快照（见 agents 注释）。
      if (this.agents.size > BOT_AGENTS_MAX) {
        for (const key of [...this.agents.keys()]) {
          if (this.agents.size <= BOT_AGENTS_MAX) break;
          if (key === sessionKey || this.queue.isActive(key)) continue;
          this.agents.delete(key);
          this.lastSnap.delete(key);
          this.lastSpent.delete(key);
        }
      }
      return agent;
    })();
    this.agentBuilds.set(sessionKey, build);
    try {
      return await build;
    } finally {
      if (this.agentBuilds.get(sessionKey) === build) this.agentBuilds.delete(sessionKey);
    }
  }

  private flushUsage(sessionKey: string, agent: Agent): void {
    try {
      const snap = agent.usage.snapshot();
      const spent = agent.lastCost?.status === "priced" ? agent.lastCost.spentUsd : null;
      // 第 5 批：Bot 的用量记到 chat 模型行（便于按行归属成本）。
      // 第 44 批：写失败（undefined）不推进水位，下次 flush 补记这笔增量。
      const rec = this.ledger.recordDelta(snap, this.lastSnap.get(sessionKey) ?? null, spent, this.lastSpent.get(sessionKey) ?? null, agent.provider.model, undefined, this.agent, "chat");
      if (rec !== undefined) {
        this.lastSnap.set(sessionKey, snap);
        this.lastSpent.set(sessionKey, spent);
      }
    } catch { /* 账本写失败不破坏回复 */ }
  }

  /**
   * 缺口 27：云端转写用的 provider endpoint（懒建、建一次）。
   * 第 39 批：负结果不缓存——用户后来补上凭据，下条语音就该能走云端，
   * 不必重启 Bot；没凭据时本地转写仍可走，不挡本地路。重试只发生在
   * 收到语音附件时，频率低。建成的 endpoint 按 Bot 配置快照口径缓存。
   */
  private voiceEndpoint(): { baseUrl: string; apiKey: string } | null {
    if (this.voiceEndpointCache.done) return this.voiceEndpointCache.endpoint;
    try {
      const primaryCfg = resolveProvider({ home: this.home, config: this.config });
      const provider = buildProviderChain(primaryCfg, [primaryCfg.name], null, {
        resolver: (name: string) => resolveProvider({ home: this.home, config: this.config, providerName: name }),
      });
      const endpoint = httpEndpointOf(provider);
      if (endpoint) {
        this.voiceEndpointCache.done = true;
        this.voiceEndpointCache.endpoint = endpoint;
      }
      return endpoint;
    } catch {
      return null;
    }
  }

  /** 第 55 批：转写文本进上下文前截断（默认 20000 字），截了明示，不静默丢尾巴。 */
  private truncateTranscript(text: string): { text: string; notice?: string } {
    const cap = limitFromEnv("BOT_VOICE_TRANSCRIPT_CHARS", 20000, 1000, 100_000);
    if (text.length <= cap) return { text };
    return { text: text.slice(0, cap), notice: `语音转写过长（共 ${text.length} 字），只取前 ${cap} 字。` };
  }

  /**
   * 缺口 27：转写一条语音附件。注入的转写器优先（测试用）；默认实现下载
   * 音频后走 transcribeAudio（本地 whisper.cpp 优先，云端只在绑定显式开
   * voiceCloud 时走）。返回 ok:false 时调用方直接回说明、不进模型。
   */
  private async transcribeVoiceAttachment(
    att: InboundMessage["attachments"][number],
  ): Promise<{ ok: true; text: string; engine: string; costUsd: number | null; notice?: string } | { ok: false; error: string }> {
    try {
      // downloadFile 是可选方法：这个渠道的适配器没实现就直说不支持。
      if (typeof this.adapter.downloadFile !== "function") {
        return { ok: false, error: "这个渠道不支持下载语音文件" };
      }
      // 第 55 批：平台报了时长就下载前预检——超长语音不下载、不转写。
      const maxSeconds = limitFromEnv("BOT_VOICE_MAX_SECONDS", 600, 10, 3600);
      if (typeof att.durationSeconds === "number" && Number.isFinite(att.durationSeconds) && att.durationSeconds > maxSeconds) {
        return { ok: false, error: `语音太长（约 ${Math.round(att.durationSeconds)} 秒，超过 ${maxSeconds} 秒上限），已跳过，请分段发` };
      }
      // 第 46 批：语音同附件口径——平台已报大小超上限先拒，不下载；
      // 下载本身也把上限下沉给适配器流式封顶。
      if (typeof att.sizeBytes === "number" && Number.isFinite(att.sizeBytes) && att.sizeBytes > this.policy.attachmentMaxBytes) {
        return { ok: false, error: `语音文件太大（超过 ${Math.round(this.policy.attachmentMaxBytes / (1024 * 1024))} MB 上限），已跳过` };
      }
      const downloaded = await this.adapter.downloadFile(att.fileId, this.policy.attachmentMaxBytes);
      if (downloaded.bytes.length > this.policy.attachmentMaxBytes) {
        return { ok: false, error: "语音文件太大，已跳过" };
      }
      const mimeType = att.mimeType ?? downloaded.mimeType ?? "audio/ogg";
      if (this.voiceTranscribeFn) {
        const res = await this.voiceTranscribeFn(downloaded.bytes, mimeType, att.name ?? downloaded.fileName);
        if (!res) return { ok: false, error: "语音转写不可用（转写器返回空）" };
        const cut = this.truncateTranscript(res.text);
        return { ok: true, text: cut.text, engine: res.engine, costUsd: null, ...(cut.notice ? { notice: cut.notice } : {}) };
      }
      const voiceConfig = resolveVoiceConfig(this.config);
      const sniffed = sniffAudioKind(downloaded.bytes);
      const kind = sniffed ?? (mimeType === "audio/mpeg" || mimeType === "audio/mp3" ? "mp3" : mimeType === "audio/wav" || mimeType === "audio/x-wav" ? "wav" : "ogg");
      const endpoint = this.voiceCloud ? this.voiceEndpoint() : null;
      const transcription = await transcribeAudio({
        input: {
          bytes: downloaded.bytes,
          kind,
          sha256: createHash("sha256").update(downloaded.bytes).digest("hex"),
          source: att.name ?? downloaded.fileName ?? "语音消息",
          durationSeconds: typeof att.durationSeconds === "number" ? att.durationSeconds : null,
        },
        config: voiceConfig,
        endpoint,
      });
      const costUsd = transcription.engine.startsWith("cloud:")
        ? estimateSttCostUsd(transcription.seconds, voiceConfig)
        : null;
      const cut = this.truncateTranscript(transcription.text);
      return { ok: true, text: cut.text, engine: transcription.engine, costUsd, ...(cut.notice ? { notice: cut.notice } : {}) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * 真 Agent 执行：取消信号与 agent.run race；取消后丢弃结果、丢弃 Agent
   * 实例、恢复取消前的会话快照（恢复守门见 runAgent 的 epoch 逻辑）。
   */
  private async runRealAgent(sessionKey: string, text: string, signal: AbortSignal): Promise<AgentRunResult> {
    const sessionId = memorySessionIdFor(sessionKey);
    const snapshotBefore = loadSession(sessionId, this.home);
    const epoch = ++this.epochCounter;
    this.abortEpochs.delete(sessionKey);
    this.abortEpochs.set(sessionKey, epoch);
    trimMapFifo(this.abortEpochs, 1000, (key) => this.queue.isActive(key));
    const profile = this.sessionCtx.get(sessionKey)?.profile ?? profileForRole("guest", this.policy);
    const agent = await this.getAgent(sessionKey, profile);
    const beforeSnap = agent.usage.snapshot();
    const beforeSpent = agent.lastCost?.status === "priced" ? agent.lastCost.spentUsd : null;
    // 第 5 批：任务开始记一行 task_model_row（chat 行），成本归属用。
    // 行解不出来（没配模型）就不记，不编模型；记账失败不挡任务。
    try {
      const chatRow = resolveModelRow("chat", this.config, this.home);
      if (chatRow.model) {
        await recordTaskModelRowAsync(this.home, null, {
          task_id: `bot-${sessionKey}-${epoch}`,
          row: "chat",
          model: `${chatRow.provider}:${chatRow.model}`,
        });
      }
    } catch { /* ignore */ }
    const runPromise = agent.run(text, { signal });
    let onAbort: (() => void) | null = null;
    const aborted = new Promise<never>((_resolve, reject) => {
      if (signal.aborted) reject(new Error("已取消"));
      else {
        onAbort = () => reject(new Error("已取消"));
        signal.addEventListener("abort", onAbort, { once: true });
      }
    });
    // 取消清理：丢弃 Agent 实例；同会话的挂起审批一并取消（免得晚一步点
    // 的“批准”复活已经没了的任务）；恢复取消前快照。
    const cancelCleanup = async (): Promise<void> => {
      this.agents.delete(sessionKey);
      await this.bridge.cancelSessionAsync(sessionKey, this.queue.abortReason(sessionKey) === "timeout" ? "处理超时，审批已取消。" : "任务已停止，审批已取消。");
      try { saveSession(sessionId, snapshotBefore ?? [], this.home); } catch { /* ignore */ }
    };
    let resultText: string;
    try {
      resultText = await Promise.race([runPromise, aborted]);
    } catch (err) {
      if (onAbort) signal.removeEventListener("abort", onAbort);
      await cancelCleanup();
      // 后台调用结束后再恢复一次快照（epoch 没变才恢复）。
      void runPromise.then(
        () => { if (this.abortEpochs.get(sessionKey) === epoch) { try { saveSession(sessionId, snapshotBefore ?? [], this.home); } catch { /* ignore */ } } },
        () => {},
      );
      throw err;
    }
    if (onAbort) signal.removeEventListener("abort", onAbort);
    if (signal.aborted) {
      // 可靠性打磨第 1 项第一批：信号已 abort，但 runPromise 先回来了
      // （它已按取消收敛成“已取消”文本）——仍按取消处理，不把“已取消”
      // 当正常结果回发。
      await cancelCleanup();
      throw new Error("已取消");
    }
    this.flushUsage(sessionKey, agent);
    const snap = agent.usage.snapshot();
    const spent = agent.lastCost?.status === "priced" ? agent.lastCost.spentUsd : null;
    return {
      text: resultText,
      promptTokens: Math.max(0, (snap.prompt_tokens ?? 0) - (beforeSnap.prompt_tokens ?? 0)),
      completionTokens: Math.max(0, (snap.completion_tokens ?? 0) - (beforeSnap.completion_tokens ?? 0)),
      spentUsd: spent !== null && beforeSpent !== null ? Math.max(0, spent - beforeSpent) : spent,
    };
  }

  private restoreSession(sessionKey: string): void {
    const sessionId = memorySessionIdFor(sessionKey);
    try {
      const path = sessionPath(sessionId, this.home);
      if (existsSync(path)) rmSync(path);
    } catch { /* ignore */ }
    this.agents.delete(sessionKey);
    this.lastSnap.delete(sessionKey);
    this.lastSpent.delete(sessionKey);
  }

  /**
   * Bot 在电脑里跑完一次消息任务，记一笔 task.run 活动（只记会话 key、花费
   * 与成败，不记用户原文；没接电脑时不记）。目标是会话 key（telegram:7 这
   * 种），不是文件路径，不含隐私。
   */
  private async recordTaskActivity(sessionKey: string, ok: boolean, spentUsd: number | null): Promise<void> {
    if (!this.boundComputer) return;
    try {
      await recordComputerActivityAsync(this.home, {
        computerId: this.boundComputer.id,
        kind: "task",
        action: "task.run",
        target: sessionKey,
        ok,
        spentUsd,
        detail: ok ? "完成" : "失败",
      });
    } catch { /* 活动记失败不破坏回复 */ }
  }

  /** 消息到了就是一次活动：休眠的电脑先唤醒，并把闲置计时拨回现在（免得
   * 扫荡把正在干活的电脑睡了）。唤醒失败不挡任务——workspace 目录本身还在。 */
  private async wakeBoundComputer(): Promise<void> {
    if (!this.boundComputer) return;
    try {
      const current = await getComputerAsync(this.home, this.boundComputer.id);
      if (current.state === "sleeping") await wakeComputerAsync(this.home, current.id);
      await touchComputerActivityAsync(this.home, current.id);
    } catch { /* ignore */ }
  }

  /** 闲置到点的电脑全部休眠（nyra bot computer sleep-due 的同款逻辑；Bot
   * 自己的电脑闲置够久也会睡，下一条消息再唤醒）。startPolling 每 5 分钟
   * 调一次；测试直接调这个方法，不用等定时器。 */
  sweepSleepDue(): void {
    try {
      sleepDueComputers(this.home);
    } catch { /* 扫荡失败不破坏轮询 */ }
  }

  /** sweepSleepDue 的 async 等价（第 89 批）：生产定时器/启动扫荡走此面，同步版保留兼容。 */
  async sweepSleepDueAsync(): Promise<void> {
    try {
      await sleepDueComputersAsync(this.home);
    } catch { /* 扫荡失败不破坏轮询 */ }
  }

  // -- 确定性指令（不走模型、不扣 token、不计配额） ----

  private helpText(profile: BotProfile): string {
    const roleDesc = { owner: "机主（全权）", admin: "管理员", member: "受信任用户", guest: "普通用户（只读）" }[profile.role];
    return [
      `Nyra Bot（Phase 3）：你的角色是${roleDesc}。`,
      "命令：",
      "/help — 本帮助",
      "/status — 运行状态、队列深度、今日花费、挂起审批",
      "/new — 开新会话（清除当前会话历史）",
      "/stop — 停止当前正在处理的任务",
      "/model — 当前用的模型",
      "/approve <id> [once|session|always]、/reject <id> — 批准/拒绝一条挂起的审批（只有 owner/admin 能批；也可以点审批提示下的按钮；session 本次会话不再问，always 以后都不再问）",
      "/grants — 列出已记的授权；/revoke-grant <授权 id> — 撤销一条授权（只有 owner/admin）",
      "/computer-shell <电脑 id|own> <命令...> [--cred <账号> ...] — 在一台电脑上跑 shell（只机主本人；own 是 Bot 自己那台电脑；跨电脑写操作须审批；--cred 把 Vault 里的凭证代填进环境变量）",
      "/deliver-here — 把后台结果与审批卡片投递到这个对话（只机主/管理员私聊；/deliver-here off 取消）",
      "群聊里只有 @ 我时才回复；私聊直接发消息就行。",
      "附件：图片只记元信息（本批暂不支持看图），纯文本文档（.txt/.md 等）会提取内容一起处理。",
    ].join("\n");
  }

  private statusText(): string {
    const st = this.status();
    const lines = [
      "Nyra Bot 运行状态：",
      `模型：${st.model ?? "未配置"}`,
      `队列深度：共 ${st.queueDepth}（进行中会话：${st.activeSessions.length ? st.activeSessions.join("、") : "无"}）`,
      `今日 token 花费：${st.todaySpentUsd > 0 ? `$${st.todaySpentUsd.toFixed(4)}` : "无"}`,
      `本月已花：${st.monthlySpentUsd !== null ? `$${st.monthlySpentUsd.toFixed(4)}` : "未知（未计价）"}（仅记账，无月度上限）`,
      `挂起审批：${st.pendingApprovals} 条`,
      `去重记录：${st.dedupSize} 条`,
    ];
    return lines.join("\n");
  }

  private async handleCommand(msg: InboundMessage, command: string, args: string, profile: BotProfile): Promise<void> {
    const key = sessionKeyFor(msg);
    // 第 44 批：指令回复发失败先记审计 error:reply 再抛——此前抛错
    // 直接穿过末尾的 outcome 审计，指令处理过没有、回没回成都无账。
    // 第 47 批：指令回复（含错误消息）发送前统一脱敏。
    let replyAudited = false;
    const reply = async (text: string): Promise<void> => {
      try {
        await this.adapter.sendText({ chatId: msg.chatId, threadId: msg.threadId, text: scrubSecretText(text) });
      } catch (err) {
        replyAudited = true;
        appendAudit(this.home, {
          ts: new Date().toISOString(), channel: msg.channel, session_key: key,
          message_id: msg.messageId, outcome: "error:reply",
          error: err instanceof Error ? err.message : String(err),
          ...(this.bindingId ? { binding_id: this.bindingId } : {}),
        });
        throw err;
      }
    };
    let outcome = `command:${command}`;
    // 第 65 批：非 reply 路径抛错（statusText/restoreSession/
    // queue.cancel/bridge.decide/setDeliverHere/listGrants 等）
    // 此前穿过末尾 outcome 审计、无账（44 批留档）。整段 switch
    // 兜底记 error:command 再抛；reply 已记 error:reply 的不重复记。
    try {
    switch (command) {
      case "help":
        await reply(this.helpText(profile));
        break;
      case "status":
        await reply(this.statusText());
        break;
      case "new": {
        // 第 52 批 C 区：/new 清的是共享会话历史，/stop 停的是共享
        // 队列里的任务——群里 member/guest 不能清掉/停掉别人的上下文
        // 与任务，只许 owner/admin。
        if (profile.role !== "owner" && profile.role !== "admin") {
          await reply("只有机主/管理员能开新会话。");
          outcome = "command:new-denied-role";
          break;
        }
        this.restoreSession(key);
        await reply("已开启新会话，之前的内容已清除。");
        break;
      }
      case "stop": {
        if (profile.role !== "owner" && profile.role !== "admin") {
          await reply("只有机主/管理员能停止当前任务。");
          outcome = "command:stop-denied-role";
          break;
        }
        const { cancelledActive, cancelledQueued } = this.queue.cancel(key);
        if (!cancelledActive && cancelledQueued === 0) {
          await reply("没有正在处理的任务。");
        } else {
          await reply("已停止当前任务。");
        }
        outcome = "command:stop";
        break;
      }
      case "model":
        await reply(`当前模型：${this.modelName ?? "未配置"}`);
        break;
      case "computer-shell": {
        outcome = await this.handleComputerShellCommand(msg, profile, args);
        break;
      }
      case "approve":
      case "reject": {
        const parts = args.split(/\s+/).filter(Boolean);
        const id = parts[0] ?? "";
        if (!id) {
          await reply("用法：/approve <审批 id> [once|session|always] 或 /reject <审批 id>（审批提示里有 id）。");
          outcome = "approval:missing-id";
          break;
        }
        const scopeArg = parts[1] ?? "once";
        if (command === "approve" && scopeArg !== "once" && scopeArg !== "session" && scopeArg !== "always") {
          await reply("用法：/approve <审批 id> [once|session|always]（once 只放行这一次，session 本次会话不再问，always 以后都不再问）。");
          outcome = "approval:bad-scope";
          break;
        }
        const scope = command === "approve" ? (scopeArg as "once" | "session" | "always") : "once";
        // 第 51 批：decide 带决定人渠道；失败一律 not-found（oracle
        // 收口），回复不区分不存在/已处理/没权限，真实原因在审计里。
        const res = await this.bridge.decide(id, command === "approve", msg.senderId, msg.viaCallback ? "button" : "command", scope, msg.channel);
        if (!res.ok) {
          await reply(`没找到审批 ${id}（可能已处理、已过期或已被清理）。`);
          outcome = "approval:not-found";
        } else {
          const scopeNote = res.decision?.approved && res.decision?.scope === "session"
            ? "（本次会话里同样的操作不再问）"
            : res.decision?.approved && res.decision?.scope === "always"
              ? "（以后都不再问，可用 /grants 撤销）"
              : "";
          await reply(res.decision?.approved ? `已批准 ${id}。${scopeNote}` : `已拒绝 ${id}。`);
          outcome = res.decision?.approved ? "approval:approved" : "approval:rejected";
        }
        if (msg.viaCallback && msg.callbackId) {
          try {
            await this.adapter.answerCallback?.(msg.callbackId, res.ok ? (res.decision?.approved ? "已批准" : "已拒绝") : "处理失败");
          } catch (err) {
            // 回 ack 失败不改变审批结论，但要可见（第 44 批：Slack ack
            // 此前静默吞，客户端一直转圈没人知道为什么）。
            process.stderr.write(`Bot 回应按钮点击失败：${err instanceof Error ? err.message : String(err)}\n`);
          }
        }
        break;
      }
      case "deliver-here": {
        // 第 5 批：Deliver here——后台结果与审批卡片投递到这个对话。
        // 第 51 批：改走 canApprove（带渠道，认配对绑定与复合键）且
        // 要求私聊——投递目标决定审批卡片与后台结果去哪，群聊里设
        // 等于把卡片广播给全群，群继承的角色也不能设。
        if (msg.chatType !== "private" || !this.bridge.canApprove(msg.senderId, msg.chatId, msg.channel)) {
          await reply("只有机主/管理员能在私聊里设投递目标。");
          outcome = "command:deliver-here-denied-role";
          break;
        }
        if (args.trim() === "off") {
          if (await clearDeliverHereAsync(this.home)) {
            await reply("已取消 Deliver here：后台结果与审批卡片恢复走原来的目标。");
            outcome = "command:deliver-here-cleared";
          } else {
            await reply("本来就没设 Deliver here。");
            outcome = "command:deliver-here-none";
          }
          break;
        }
        await setDeliverHereAsync(this.home, msg.chatId, msg.channel, msg.senderId);
        await reply("已设 Deliver here：后台结果、待批卡片与提问都会送到这个对话。取消发 /deliver-here off。");
        outcome = "command:deliver-here-set";
        break;
      }
      case "grants": {
        if (!this.bridge.canApprove(msg.senderId, msg.chatId, msg.channel)) {
          await reply("只有管理员（owner/admin）能查看授权。");
          outcome = "approval:denied-not-approver";
          break;
        }
        const grants = this.bridge.listGrants();
        if (!grants.length) {
          await reply("暂无授权（批准时选“本次会话都批准”或“一直批准”会记一条授权；session 档只在内存里，重启即失效）。");
        } else {
          const lines = grants.map((g) => {
            const scope = g.scope === "session" ? `本次会话（${g.sessionKey}）` : "一直";
            return `- ${g.id}｜${scope}｜${g.tool}｜${g.argsHash}｜${g.grantedBy}｜${new Date(g.grantedAt).toLocaleString()}`;
          });
          await reply(`授权共 ${grants.length} 条（只认工具 + 参数指纹精确匹配）：\n${lines.join("\n")}\n撤销：/revoke-grant <授权 id>`);
        }
        outcome = "approval:grants-listed";
        break;
      }
      case "revoke-grant": {
        if (!this.bridge.canApprove(msg.senderId, msg.chatId, msg.channel)) {
          await reply("只有管理员（owner/admin）能撤销授权。");
          outcome = "approval:denied-not-approver";
          break;
        }
        const grantId = args.split(/\s+/).filter(Boolean)[0] ?? "";
        if (!grantId) {
          await reply("用法：/revoke-grant <授权 id>（先发 /grants 看 id）。");
          outcome = "approval:missing-id";
          break;
        }
        if (await this.bridge.revokeGrantAsync(grantId)) {
          await reply(`已撤销授权 ${grantId}，之后同样的操作会重新问。`);
          outcome = "approval:grant-revoked";
        } else {
          await reply(`没找到授权 ${grantId}。`);
          outcome = "approval:grant-not-found";
        }
        break;
      }
      default:
        // 未知指令不进模型、不报错刷屏：只回一句帮助入口。
        await reply("未知指令。发 /help 看能用的命令。");
        outcome = "command:unknown";
        break;
    }
    } catch (err) {
      if (!replyAudited) {
        appendAudit(this.home, {
          ts: new Date().toISOString(), channel: msg.channel, session_key: key,
          message_id: msg.messageId, outcome: "error:command",
          error: err instanceof Error ? err.message : String(err),
          ...(this.bindingId ? { binding_id: this.bindingId } : {}),
        });
      }
      throw err;
    }
    appendAudit(this.home, { ts: new Date().toISOString(), channel: msg.channel, session_key: key, message_id: msg.messageId, outcome });
  }

  /**
   * /computer-shell <电脑 id|own> <命令...> [--cred <账号> ...]（缺口 42 第二批）：
   * 机主本人在聊天里让 Bot 在一台电脑上跑 shell（第 51 批：admin 不给）。own = Bot 自己那台电脑。
   * 跨电脑写操作走 checkComputerAccess：deny 直接拒绝；ask 走 approvalBridge
   * 审批（批了才跑，批的人记进 shell.run 活动的 approvedBy）；allow 直接跑。
   * --cred 把 Vault 里该账号的凭证代填进沙箱环境变量 NYRA_CRED_<账号>；
   * 回显前把代填的明文脱敏成 ***，绝不把明文发回聊天（群聊里其他人也看不到）。
   * 返回值是这次指令的审计 outcome（handleCommand 记进 bot-audit.jsonl）。
   */
  private async handleComputerShellCommand(msg: InboundMessage, _profile: BotProfile, args: string): Promise<string> {
    // 第 44 批：同 handleCommand——回复发失败记审计 error:reply 再抛。
    // 第 47 批：同 handleCommand，发送前统一脱敏。
    const reply = async (text: string): Promise<void> => {
      try {
        await this.adapter.sendText({ chatId: msg.chatId, threadId: msg.threadId, text: scrubSecretText(text) });
      } catch (err) {
        appendAudit(this.home, {
          ts: new Date().toISOString(), channel: msg.channel, session_key: sessionKeyFor(msg),
          message_id: msg.messageId, outcome: "error:reply",
          error: err instanceof Error ? err.message : String(err),
          ...(this.bindingId ? { binding_id: this.bindingId } : {}),
        });
        throw err;
      }
    };
    // 第 51 批：只认 sender 本人 owner——角色现查（带渠道；Telegram
    // 账本绑定只对私聊给 owner，群绑定封顶 member；其他渠道按
    // channel:id），不认 profile 的群继承档位，admin 也不给。
    // --cred 代填凭证随之只 owner 能用。
    const senderRole = msg.channel === "telegram"
      ? telegramRoleFor(this.home, msg.chatId, msg.senderId, this.policy)
      : resolveRole(msg, this.policy);
    if (senderRole !== "owner") {
      await reply("只有机主本人能用 /computer-shell。");
      return "command:computer-shell-denied-role";
    }
    const parts = args.split(/\s+/).filter(Boolean);
    const creds: string[] = [];
    const rest: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (part === "--cred" && i + 1 < parts.length) { creds.push(parts[++i]!); continue; }
      rest.push(part);
    }
    const target = rest[0] ?? "";
    const command = rest.slice(1).join(" ").trim();
    if (!target || !command) {
      await reply("用法：/computer-shell <电脑 id|own> <命令...> [--cred <账号> ...]");
      return "command:computer-shell-usage";
    }
    let computerId: string;
    try {
      if (target === "own" || target === "me" || target === "mine") {
        if (!this.boundComputer) {
          await reply(`这台 Bot 还没接电脑（agent ${this.agent} 没有 Soul 或电脑建不出来）：先跑 nyra soul init ${this.agent} 与 nyra bot computer create --agent ${this.agent}。`);
          return "command:computer-shell-no-computer";
        }
        computerId = this.boundComputer.id;
      } else {
        validateComputerId(target);
        computerId = target;
      }
    } catch (err) {
      await reply(`电脑 id 不对：${err instanceof Error ? err.message : String(err)}`);
      return "command:computer-shell-bad-id";
    }
    const key = sessionKeyFor(msg);
    let access;
    try {
      access = await checkComputerAccessAsync(this.home, computerId, this.agent, "write");
    } catch (err) {
      await reply(`跑不了：${err instanceof Error ? err.message : String(err)}`);
      return "command:computer-shell-denied";
    }
    if (access.decision === "deny") {
      await reply(`跑不了：${access.reason}`);
      return "command:computer-shell-denied";
    }
    let approvedBy: string | null = null;
    if (access.decision === "ask") {
      const computer = await getComputerAsync(this.home, computerId);
      const approval = await this.bridge.requestApproval({
        sessionKey: key,
        chatId: msg.chatId,
        threadId: msg.threadId,
        tool: "computer-shell",
        summary: `在电脑 ${computerId}（${computer.agent} 的电脑）上跑 shell：${command}`,
        // 第 51 批：指纹带全量参数（目标电脑 + 命令 + 凭证账号名），
        // 换电脑/换凭证不再命中同一指纹。
        argsHash: approvalArgsHash({
          tool: "computer-shell",
          command,
          cwd: computerWorkspacePath(this.home, computer),
          args: { computerId, command, creds },
        }),
        requestedBy: msg.senderId,
        requestedByRole: senderRole,
        channel: msg.channel,
      });
      const decision = await this.bridge.waitForDecision(approval.id);
      if (!decision.approved) {
        await reply(`审批未通过：${decision.reason || "已拒绝"}`);
        return "command:computer-shell-rejected";
      }
      approvedBy = decision.decidedBy;
    }
    let result;
    try {
      result = await runComputerShell(this.home, computerId, command, {
        agent: this.agent, credentials: creds, approvedBy,
      });
    } catch (err) {
      await reply(`执行失败：${err instanceof Error ? err.message : String(err)}`);
      return "command:computer-shell-error";
    }
    // 回显脱敏：代填进去的凭证明文一律替换成 ***（命令本身 echo 了凭证也一样）。
    // 第 47 批：精确值替换后再过 scrubSecretText，兜住输出里其他
    // 密钥形态文本（命令自己打印的 token 等）。
    const redact = (text: string): string => {
      let out = text;
      for (const v of result.filledValues) {
        if (v) out = out.split(v).join("***");
      }
      return scrubSecretText(out);
    };
    const output = redact(`${result.stdout}${result.stderr ? `\n${result.stderr}` : ""}`.trim());
    const full = `退出码 ${result.code}${output ? `\n${output}` : ""}`;
    const chunks = splitMessage(full);
    await reply(chunks[0] ?? "");
    for (const chunk of chunks.slice(1)) {
      await reply(chunk);
    }
    return "command:computer-shell";
  }

  // -- 主链路 ----

  status(): BotStatus {
    let monthlySpent: number | null = null;
    try {
      monthlySpent = this.ledger.monthTotal(monthKeyString()).spentUsd;
    } catch { /* ignore */ }
    return {
      running: this.running,
      model: this.modelName,
      queueDepth: this.queue.totalDepth(),
      activeSessions: this.queue.activeKeys(),
      todaySpentUsd: this.quota.dailySpentUsd(),
      dedupSize: this.dedup.size(),
      monthlySpentUsd: monthlySpent,
      pendingApprovals: this.bridge.pendingCount(),
    };
  }

  async handleMessage(msg: InboundMessage): Promise<void> {
    // 第 443 批：入口同步取号保序——准备段 async 时序不再决定
    // 执行顺序；没走到入队就返回的路径在 finally 放号。
    const key = sessionKeyFor(msg);
    const ticket = { seq: this.queue.reserve(key), enqueued: false };
    try {
      await this.handleMessageInner(msg, key, ticket);
    } finally {
      if (!ticket.enqueued) this.queue.releaseTicket(key, ticket.seq);
    }
  }

  private async handleMessageInner(
    msg: InboundMessage,
    key: string,
    ticket: { seq: number; enqueued: boolean },
  ): Promise<void> {
    // 第 44 批：去重键带 chatId——平台 messageId 只在单个聊天内唯一，
    // 此前 channel:messageId 会把不同聊天里同 id 的消息误判重复丢掉。
    // messageId 为空（平台没给 id）跳过去重：空 id 不是同一条消息的
    // 证据，拿它去重会把后续所有无 id 消息全吞掉。
    const dedupKey = `${msg.channel}:${msg.chatId}:${msg.messageId}`;
    if (msg.messageId && await this.dedup.checkAndMarkAsync(dedupKey)) {
      appendAudit(this.home, { ts: new Date().toISOString(), channel: msg.channel, session_key: key, message_id: msg.messageId, outcome: "duplicate" });
      return;
    }
    const audit = (outcome: string, extra?: Partial<AuditRecord>): void => {
      appendAudit(this.home, { ts: new Date().toISOString(), channel: msg.channel, session_key: key, message_id: msg.messageId, outcome, ...(this.bindingId ? { binding_id: this.bindingId } : {}), ...extra });
    };
    // 第 5 批：Telegram 入口——配对码与 allowlist（只在直接跑
    // `nyra bot telegram start` 时拦，handleBot 开 telegramPairingGate；
    // 网关下绑定的准入规则说了算，测试直接构造的 runner 默认不开）。
    if (msg.channel === "telegram" && this.telegramPairingGate) {
      // 配对码：私聊里发来的 6 位码（去首尾空白、不分大小写）。对上了就
      // 绑定这个对话，回一句确认，不进模型、不计配额。
      if (msg.chatType === "private" && msg.text.trim()) {
        const pair = await consumePairingCodeAsync(this.home, msg.text, msg.chatId, msg.senderId, this.policy);
        if (pair.ok) {
          audit("telegram:paired");
          try {
            await this.adapter.sendText({
              chatId: msg.chatId,
              threadId: msg.threadId,
              text: `已绑定这个对话（角色：${pair.role === "owner" ? "机主" : "成员"}）。直接发消息就能用；发 /help 看能用的命令。`,
            });
          } catch { /* 绑定成功的确认发不出去不影响绑定本身 */ }
          return;
        }
      }
      // allowlist 门：没绑定的 chat 不进模型。config 里已配的
      // owner/admins/members 本来就认，不用先配对。
      if (!isTelegramChatAllowed(this.home, msg.chatId, msg.senderId, this.policy)) {
        audit("telegram:not-allowlisted");
        if (msg.chatType === "private" && this.shouldHintPairing(msg.chatId)) {
          try {
            await this.adapter.sendText({
              chatId: msg.chatId,
              threadId: msg.threadId,
              text: "这个 Bot 只服务已绑定的对话。在电脑上跑 nyra bot telegram pair，拿到 6 位配对码发给我即可绑定。",
            });
          } catch { /* 提示发不出去就静默丢弃 */ }
        }
        return;
      }
    }
    // 角色路由（Phase 2）：画像跟着发信人走，guest 默认只读。
    // 第 5 批：Telegram 时角色走动态层（config 优先，再看配对账本）。
    const role = msg.channel === "telegram"
      ? telegramRoleFor(this.home, msg.chatId, msg.senderId, this.policy)
      : resolveRole(msg, this.policy);
    const profile = profileForRole(role, this.policy, msg.chatId);
    // 群聊 @ 过滤（mentionOnly 默认开；私聊不受影响）——缺口 42 第三批：
    // 这道门对确定性指令同样适用（docs/bot.md 一直这么写，之前代码把指令
    // 放在门前是漏的：/new、/stop 没做角色限制，群里任何人不用 @ 就能清会
    // 话、停任务）。审批按钮回调不受影响（Telegram 回调统一置 isMentioned）。
    if ((msg.chatType === "group" || msg.chatType === "supergroup") && this.policy.mentionOnly && !msg.isMentioned) {
      audit("ignored:not-mentioned");
      return;
    }
    // 确定性指令优先：不走模型、不扣 token、不计配额。
    const cmd = parseBotCommand(msg.text);
    if (cmd) {
      await this.handleCommand(msg, cmd.command, cmd.args, profile);
      return;
    }
    // 空消息（没正文也没附件）直接忽略。
    if (!msg.text.trim() && msg.attachments.length === 0) {
      audit("ignored:empty");
      return;
    }
    // 配额三档（用户/天、群聊/分钟、当天 token 预算）。
    // 第 45 批：入口同步原子消费——用户额度查+记同一临界区、预算查+预留
    // 同一临界区，不再「入口查、多个 await 后才记」，并发消息穿透不了
    // 上限。退还口径：消费/预留之后、进模型之前没处理成的（群聊限流、
    // 预算拦、附件为空、语音转写失败/为空、占位发不出、排队被取消/队列
    // 满）退还用户额度并释放预留；进了模型之后失败/超时/取消不退（已
    // 实际处理，与旧 recordUser 在占位后记的口径一致），预算按实际花费
    // 结算、失败未知花费只释放预留不记（旧口径同样不记）。
    const senderKey = `${msg.channel}:${msg.senderId}`;
    // 第 100 批：配额消费/预留/退还/结算切 Async 双生（锁与落盘
    // async，判定闭包共用）；一次性标志先置位再 await，防并发双退。
    if (!await this.quota.tryConsumeUserAsync(senderKey, this.policy.perUserDailyLimit)) {
      await this.adapter.sendText({ chatId: msg.chatId, threadId: msg.threadId, text: `今天的消息额度已用完（每人每天 ${this.policy.perUserDailyLimit} 条），明天再来。` });
      audit("blocked:quota-user");
      return;
    }
    if (!this.quota.chatMinuteAllowed(key, this.policy.perChatPerMinuteLimit)) {
      await this.quota.refundUserAsync(senderKey);
      audit("blocked:quota-chat");
      return;
    }
    // 预留有效期盖住排队+执行（profile.timeoutMs 是入队到出结果的上限，
    // 再留 5 分钟给附件/占位阶段）；过期只影响挡不挡别人，结算照常记。
    const budgetReservation: BudgetReservation | null = await this.quota.tryReserveBudgetAsync(
      this.policy.dailyTokenBudgetUsd,
      { ttlMs: profile.timeoutMs + 5 * 60 * 1000 },
    );
    if (budgetReservation === null) {
      await this.quota.refundUserAsync(senderKey);
      await this.adapter.sendText({ chatId: msg.chatId, threadId: msg.threadId, text: "今天的 token 预算已用完，明天再来。" });
      audit("blocked:quota-budget");
      return;
    }
    // 没进模型就退还+释放的一次性收尾（各提前返回路径共用）。
    let quotaSettled = false;
    const refundQuota = async (): Promise<void> => {
      if (quotaSettled) return;
      quotaSettled = true;
      await this.quota.refundUserAsync(senderKey);
      await this.quota.releaseBudgetAsync(budgetReservation);
    };
    // 进了模型后的预算结算（只结算一次；用户额度不退）。
    const settleQuota = async (actualUsd: number | null): Promise<void> => {
      if (quotaSettled) return;
      quotaSettled = true;
      await this.quota.settleBudgetAsync(budgetReservation, actualUsd);
    };
    // Phase 3：附件处理（配额之后——附件下载也要受配额约束，
    // 否则光发附件就能绕过限额刷下载）。文本文档提取进上下文，图片只
    // 记元信息；没正文、又没提取出可用内容时只回说明，不进模型。
    // 语音附件不进 processAttachments（它是“语音指挥”入口，见下）。
    // 第 52 批 C 区：正文（含语音转写）与附件提取文本分开收集，最后
    // 统一组装 effectiveText（见下方组装处）——共享会话里每条消息都
    // 要带确定性发言者前缀，非 owner 的正文还要进不可信围栏，不能再
    // 把各路文本裸拼成一段分不清谁说的上下文。
    let bodyText = msg.text;
    let attachmentText = "";
    let attachmentNotices: string[] = [];
    // 第 55 批：每条消息附件总数含语音一起封顶（默认 5），超出的不下载、
    // 明示跳过——语音排在上限之外同样跳过，不因是语音指挥就绕过总数。
    const attCountCap = limitFromEnv("BOT_ATTACHMENTS_PER_MESSAGE", 5, 1, 20);
    const cappedAtts = msg.attachments.slice(0, attCountCap);
    if (msg.attachments.length > attCountCap) {
      attachmentNotices.push(`附件太多，只处理了前 ${attCountCap} 个（每条消息上限 ${attCountCap} 个，含语音），其余 ${msg.attachments.length - attCountCap} 个已跳过。`);
    }
    const voiceAtts = cappedAtts.filter((a) => a.kind === "voice");
    const otherAtts = cappedAtts.filter((a) => a.kind !== "voice");
    // 第 55 批预处理并发封顶：附件下载+语音转写在入队前跑，此前无界
    // 并发（刷附件消息能同时开任意多下载/转写）。超限不等待、明示拒绝
    // 并退还配额；信号量只罩预处理段，进队列前释放。
    const preprocessCap = limitFromEnv("BOT_PREPROCESS_CONCURRENCY", 4, 1, 64);
    let preprocessHeld = false;
    if (cappedAtts.length > 0) {
      if (this.preprocessActive >= preprocessCap) {
        await refundQuota();
        await this.adapter.sendText({ chatId: msg.chatId, threadId: msg.threadId, text: `附件处理排队已满（同时最多处理 ${preprocessCap} 条带附件的消息），请稍后再发。` });
        audit("blocked:preprocess-full");
        return;
      }
      this.preprocessActive += 1;
      preprocessHeld = true;
    }
    let attachmentTotalBytes = 0;
    try {
      if (otherAtts.length > 0) {
        let attRes;
        try {
          attRes = await processAttachments(this.adapter, otherAtts, {
            maxBytes: this.policy.attachmentMaxBytes,
            textChars: this.policy.attachmentTextChars,
          });
        } catch (err) {
          await refundQuota();
          throw err;
        }
        attachmentNotices = [...attachmentNotices, ...attRes.notices];
        attachmentTotalBytes = attRes.totalBytes;
        // 附件提取文本已在 processAttachments 里逐个进围栏（kind=file）。
        if (attRes.extractedText) attachmentText = attRes.extractedText;
      }
      // 缺口 27：语音入口——“语音指挥”（说一句话、干完回文字汇报）。只转写
      // 第一条语音（多条时其余忽略并说明）；转写失败直接回说明，不进模型；
      // 转写出的文字就是任务文本。语音不碰支付与对外发送（缺口 15 的边界，
      // 沿用至今：那两类动作在 Agent 层同样要过审批门，这里不另开口子）。
      // 转写原文不进审计（只记引擎与花费），与转写账本同口径。
      // 第 55 批：语音字节也计入每条消息附件总字节——其他附件已把额度
      // 用满时语音明示跳过（不下载），正文照常进模型，不整条拒绝。
      const attTotalCap = limitFromEnv("BOT_ATTACHMENT_TOTAL_BYTES", 20 * 1024 * 1024, 1024 * 1024, 200 * 1024 * 1024);
      const voiceDeclared = voiceAtts[0]?.sizeBytes;
      if (voiceAtts.length > 0 && typeof voiceDeclared === "number" && Number.isFinite(voiceDeclared)
        && attachmentTotalBytes + voiceDeclared > attTotalCap) {
        attachmentNotices.push(`附件总大小将超过每条消息 ${formatBytes(attTotalCap)} 上限，语音已跳过。`);
      } else if (voiceAtts.length > 0) {
        const voice = await this.transcribeVoiceAttachment(voiceAtts[0]!);
        if (!voice.ok) {
          await refundQuota();
          await this.adapter.sendText({ chatId: msg.chatId, threadId: msg.threadId, text: scrubSecretText(`语音转写失败：${voice.error}`) });
          audit("error:voice-transcribe", { error: voice.error });
          return;
        }
        if (!voice.text.trim()) {
          await refundQuota();
          await this.adapter.sendText({ chatId: msg.chatId, threadId: msg.threadId, text: "语音里没识别出文字，请再说一次。" });
          audit("notice:voice-empty");
          return;
        }
        if (voice.notice) attachmentNotices.unshift(voice.notice);
        attachmentNotices.unshift(`已把语音转成文字（${voice.engine}）`);
        if (voiceAtts.length > 1) attachmentNotices.unshift("只转写了第一条语音，其余忽略。");
        // 语音转写是发信人本人的话，与正文同口径（非 owner 一起进围栏）。
        bodyText = bodyText.trim() ? `${bodyText}\n\n${voice.text}` : voice.text;
        // 转写花费已实际发生，立刻记账；与在途预留并存期间预算口径偏保守
        // （预留+转写费双算到结算为止），只会多挡、不会穿透。
        if (voice.costUsd !== null) await this.quota.recordSpentAsync(voice.costUsd);
      }
      if (!bodyText.trim() && !attachmentText.trim()) {
        await refundQuota();
        await this.adapter.sendText({ chatId: msg.chatId, threadId: msg.threadId, text: attachmentNotices.join("\n") });
        audit("notice:attachment");
        return;
      }
    } finally {
      if (preprocessHeld) this.preprocessActive -= 1;
    }
    // 第 52 批 C 区组装：每条消息先加确定性前缀 [发言者 <id> 角色
    // <role>]（id 里的括号/换行先剥掉，免得前缀被撑破伪造）；非
    // owner 的正文再 wrapUntrusted（kind=chat）——共享会话历史里
    // guest/member 的话不能洗白成机主指令；owner 正文不围栏（是机主
    // 本人指令），但同样带前缀标明身份。附件段已自带围栏，原样接在
    // 后面（与角色无关）。
    const senderLabel = msg.senderId.replace(/[\[\]\r\n]/g, "").trim() || "未知";
    const parts: string[] = [`[发言者 ${senderLabel} 角色 ${profile.role}]`];
    if (bodyText.trim()) {
      parts.push(profile.role === "owner" ? bodyText : wrapUntrusted(bodyText, "群聊发言"));
    }
    if (attachmentText.trim()) parts.push(attachmentText);
    const effectiveText = parts.join("\n");
    // 先发占位，再排队（排队久的用户也知道 Bot 收到了）。
    let placeholderId: string;
    try {
      placeholderId = await this.adapter.sendText({ chatId: msg.chatId, threadId: msg.threadId, text: "处理中…" });
    } catch (err) {
      await refundQuota();
      audit("error:placeholder", { error: err instanceof Error ? err.message : String(err) });
      return;
    }
    const replied = { done: false };
    // 第 44 批：结论句投递——先编辑占位，编辑失败用 sendText 补发同一
    // 句；补发也失败记审计 error:deliver + stderr，不静默（取消/失败/
    // 排队取消三处共用，此前三处都是 edit 失败直接吞、占位挂死）。
    const editOrSend = async (rawText: string): Promise<void> => {
      // 第 47 批：结论/错误消息发送前脱敏（处理失败原因可能带密钥）。
      const text = scrubSecretText(rawText);
      try {
        await this.adapter.editText(msg.chatId, placeholderId, text);
      } catch {
        try {
          await this.adapter.sendText({ chatId: msg.chatId, threadId: msg.threadId, text });
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          audit("error:deliver", { error, delivered_chunks: 0, total_chunks: 1 });
          process.stderr.write(`Bot 结论投递失败（${msg.chatId}）：${error}\n`);
        }
      }
    };
    // 请求上下文只在本次任务跑的时候挂在会话上（approveFn 靠它发审批提示）；
    // 同一会话的任务串行，任务开始时挂、结束时摘，不会被后一条消息提前覆盖。
    const ctx = { chatId: msg.chatId, threadId: msg.threadId, senderId: msg.senderId, profile };
    let taskStarted = false;
    ticket.enqueued = true;
    const result = await this.queue.enqueue(key, async (signal) => {
      taskStarted = true;
      this.sessionCtx.set(key, ctx);
      try {
        // 缺口 42 第二批：消息到了就唤醒 Bot 的电脑（休眠只是状态位，workspace
        // 一直在），任务落在电脑的 workspace 里跑（Agent 的 workdir 已绑过去）。
        await this.wakeBoundComputer();
        const res = await this.agentRunFn(key, effectiveText, signal);
        if (signal.aborted) return;
        await this.recordTaskActivity(key, true, res.spentUsd);
        await settleQuota(res.spentUsd);
        // 附件说明贴在回复前面（“已读取文档 X”“图片暂不支持看图”这类
        // 提示用户要看到；没附件时 notices 为空，回复原样不变）。
        // 第 47 批：最终回复发送前脱敏（分片前整段过一遍）。
        const replyText = scrubSecretText(attachmentNotices.length
          ? `${attachmentNotices.join("\n")}\n\n${res.text || "（没有返回内容）"}`
          : (res.text || "（没有返回内容）"));
        const chunks = splitMessage(replyText);
        // 第 44 批：投递拆独立 try——此前投递失败落进下面的 catch 被
        // 误报成 agent 失败，还会拿「处理失败」编辑覆盖已送达分片。
        // edit 失败回落 sendText 发全部 chunks；分片中途失败记审计
        // error:deliver（带已送达片数）+ stderr，已送达的不覆盖。
        let delivered = 0;
        try {
          let editedOk = false;
          try {
            await this.adapter.editText(msg.chatId, placeholderId, chunks[0] ?? "");
            delivered = 1;
            editedOk = true;
          } catch {
            for (const chunk of chunks) {
              await this.adapter.sendText({ chatId: msg.chatId, threadId: msg.threadId, text: chunk });
              delivered += 1;
            }
          }
          if (editedOk) {
            for (const chunk of chunks.slice(1)) {
              await this.adapter.sendText({ chatId: msg.chatId, threadId: msg.threadId, text: chunk });
              delivered += 1;
            }
          }
          replied.done = true;
          audit("ok", { chars: res.text.length, spent_usd: res.spentUsd });
        } catch (err) {
          replied.done = true;
          const error = err instanceof Error ? err.message : String(err);
          audit("error:deliver", { error, delivered_chunks: delivered, total_chunks: chunks.length });
          process.stderr.write(`Bot 回复投递失败（${msg.chatId}，已送达 ${delivered}/${chunks.length} 片）：${error}\n`);
          if (delivered === 0) {
            // 一片都没送达：占位还挂着「处理中…」，尽力改成失败说明
            // （编辑本身可能就是故障源，失败也无妨，审计已记）。
            try { await this.adapter.editText(msg.chatId, placeholderId, "回复发送失败，请重试。"); } catch { /* 审计已记 */ }
          }
        }
      } catch (err) {
        const reason = this.queue.abortReason(key);
        if (signal.aborted || reason) {
          const text = reason === "timeout" ? "处理超时，已取消。" : "已停止。";
          await editOrSend(text);
          replied.done = true;
          audit("cancelled", { error: reason ?? "aborted" });
          return;
        }
        await this.recordTaskActivity(key, false, null);
        const message = err instanceof Error ? err.message : String(err);
        await editOrSend(`处理失败：${message}`);
        replied.done = true;
        audit("error:agent", { error: message });
      } finally {
        // 失败/取消/中途 abort 没结算过的，在这里只释放预留（花费未知不记）。
        await settleQuota(null);
        if (this.sessionCtx.get(key) === ctx) this.sessionCtx.delete(key);
      }
    }, { timeoutMs: profile.timeoutMs, seq: ticket.seq });
    if ((result === "cancelled" || result === "full") && !taskStarted) {
      // 排队被取消/排队已满：任务函数没跑过、没进模型，退还额度并释放预留。
      await refundQuota();
    }
    if (result === "full" && !replied.done) {
      // 第 55 批：排队到顶与用户取消分开回话——明示已满、请稍后再发。
      await editOrSend("排队已满，请稍后再发。");
      audit("blocked:queue-full");
    }
    if (result === "cancelled" && !replied.done) {
      // 排队时被 /stop 取消：任务函数没跑过，占位还挂着，这里收尾
      // （edit 失败 sendText 补发，见 editOrSend）。
      await editOrSend("已取消。");
      audit("cancelled:queued");
    }
  }

  // -- 轮询循环 ----

  /**
   * 缺口 27：启动后台服务（审批过期扫荡 + 电脑休眠扫荡 + 主动推送巡查）。
   * startPolling 调它（notifier 默认开）；渠道网关按绑定建 runner 时也调它，
   * 但 notifier 只在默认绑定的 runner 上开——同一渠道多个 runner 各起一个
   * 推送巡查会重复推送（notifier 的状态文件有冷却，但两个进程/实例会竞写）。
   */
  startServices(opts?: { notifier?: boolean }): void {
    // 过期扫荡：把没人等、到期的挂起审批标 expired（等人的那个由 waitForDecision 自己的定时器处理）。
    this.bridge.sweepExpired();
    if (!this.sweepTimer) {
      this.sweepTimer = setInterval(() => { this.bridge.sweepExpired(); }, 30000);
      if (typeof this.sweepTimer.unref === "function") this.sweepTimer.unref();
    }
    // Phase 3：主动推送巡查（notifier 没开时不建定时器；tick 内部还会再
    // 认一次 enabled / owner / target，缺一个就不推）。
    if (this.policy.notifier.enabled && opts?.notifier !== false && !this.notifyTimer) {
      this.notifyTimer = setInterval(() => {
        void this.notifier.tick().catch((err) => {
          process.stderr.write(`Bot 推送巡查失败：${err instanceof Error ? err.message : String(err)}\n`);
        });
      }, this.policy.notifier.heartbeatIntervalMs);
      if (typeof this.notifyTimer.unref === "function") this.notifyTimer.unref();
    }
    // 缺口 42 第二批：电脑闲置休眠扫荡（5 分钟一次；先扫一次再起定时器）。
    void this.sweepSleepDueAsync();
    if (!this.computerSweepTimer) {
      this.computerSweepTimer = setInterval(() => { void this.sweepSleepDueAsync(); }, 5 * 60 * 1000);
      if (typeof this.computerSweepTimer.unref === "function") this.computerSweepTimer.unref();
    }
  }

  /** 停掉 startServices 起的三个定时器（stopPolling 与渠道网关共用）。 */
  stopServices(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    if (this.notifyTimer) {
      clearInterval(this.notifyTimer);
      this.notifyTimer = null;
    }
    if (this.computerSweepTimer) {
      clearInterval(this.computerSweepTimer);
      this.computerSweepTimer = null;
    }
  }

  async startPolling(): Promise<void> {
    if (this.running) return;
    this.running = true;
    void pruneCorruptBackupsAsync(this.home).catch(() => {}); // 113：corrupt 清扫 fire-and-forget
    void import("../retention.ts")
      .then((m) => m.retentionStartupSweepAsync(this.home))
      .catch(() => { /* 清扫失败不拦启动 */ });
    this.stopController = new AbortController();
    this.startServices();
    try {
      await this.adapter.getMe?.();
    } catch { /* username 拿不到不影响运行：@ 判定退化为看文本里的 @ */ }
    let backoffMs = 1000;
    while (this.running) {
      try {
        const msgs = await this.adapter.pollOnce(this.stopController.signal);
        backoffMs = 1000;
        // 第 54 批：非 Telegram 渠道 pollOnce 是出队即返，空批不睡
        // 就是忙等烧 CPU（Discord/Slack/WhatsApp 无消息时每秒空转
        // 数万次）。空批短睡 250ms；Telegram 长轮询本就等满超时，
        // 多睡一小段无感。
        if (msgs.length === 0) await sleep(250);
        for (const m of msgs) {
          // 缺口 34：信任圈预过滤（与网关同款口径）——单渠道 Bot 也要过圈，
          // 否则绕过网关就等于绕过准入。圈外消息直接丢弃，只记审计。
          const admission = await checkCircleInboundAsync(this.home, m.channel, m.senderId);
          if (!admission.admitted) {
            appendAudit(this.home, {
              ts: new Date().toISOString(),
              channel: m.channel,
              session_key: `${m.channel}:${m.chatId}`,
              message_id: m.messageId,
              outcome: "dropped:circle",
              ...(this.bindingId ? { binding_id: this.bindingId } : {}),
              rule: "circle:admission",
              reason: admission.reason,
            });
            continue;
          }
          void this.handleMessage(m).catch((err) => {
            process.stderr.write(`Bot 处理消息失败：${err instanceof Error ? err.message : String(err)}\n`);
          });
        }
      } catch (err) {
        if (!this.running) break;
        process.stderr.write(`Bot 轮询失败（${backoffMs}ms 后重试）：${err instanceof Error ? err.message : String(err)}\n`);
        await sleep(backoffMs);
        backoffMs = Math.min(backoffMs * 2, 30000);
      }
    }
  }

  stopPolling(): void {
    this.running = false;
    this.stopServices();
    this.stopController?.abort();
    this.stopController = null;
  }
}

// -- Token 解析（环境变量 > 密码箱 > keys.json；绝不硬编码、不记日志） ----

/**
 * Phase 3：给定时任务守护进程（`nyra schedule daemon`）与任务 worker
 * （`nyra task worker`）用的 notifier。notifier 开的条件（显式开 +
 * 配了 owner + 配了目标会话 + token 能拿到）缺一个就返回 null，调用
 * 方不推、不报错。daemon/worker 进程里没有 BotRunner 的活状态，tick
 * 只跑 watch；任务结果推送走 notifyTaskResult。
 */
export function buildNotifierFromConfig(home: string, config: Record<string, unknown>): BotNotifier | null {
  const policy = botPolicyFromConfig(config);
  // 第 51 批：owner 按 Telegram 口径取（裸 id / telegram:id / 配对
  // 绑定私聊），别渠道的复合键不算 Telegram 机主。
  const owner = effectiveTelegramOwner(home, policy);
  if (!policy.notifier.enabled || owner === null || policy.notifier.targetChatId === null) return null;
  const token = resolveTelegramToken(home);
  if (!token.token) return null;
  const adapter = new TelegramAdapter({ token: token.token });
  return new BotNotifier({
    home,
    policy: policy.notifier,
    owner,
    send: (chatId, threadId, text) => adapter.sendText({ chatId, threadId, text }),
    // 第 5 批：Deliver here——设了投递目标时推送改推到那个 chat。
    deliveryChatId: () => {
      const d = getDeliverHere(home);
      return d && d.channel === "telegram" ? d.chatId : null;
    },
    audit: (outcome, extra) => {
      // 第 44 批：notify_failed 的 error 与目标透传进审计（此前只记 outcome）。
      appendAudit(home, {
        ts: new Date().toISOString(), channel: "telegram", session_key: "", message_id: "", outcome,
        error: typeof extra["error"] === "string" ? extra["error"] : undefined,
        target_chat_id: typeof extra["target_chat_id"] === "string" ? extra["target_chat_id"] : undefined,
      });
    },
  });
}

/**
 * buildNotifierFromConfig 的 async 等价（第 87 批）：token 三来源走
 * resolveTelegramTokenAsync 的非连接器路（不传 config——daemon/worker
 * notifier 仍不用连接器来源，口径与同步版逐字一致）；同步版保留兼容
 * （tasks 同步调用方未切，登记残余）。
 */
export async function buildNotifierFromConfigAsync(home: string, config: Record<string, unknown>): Promise<BotNotifier | null> {
  const policy = botPolicyFromConfig(config);
  const owner = effectiveTelegramOwner(home, policy);
  if (!policy.notifier.enabled || owner === null || policy.notifier.targetChatId === null) return null;
  const token = await resolveTelegramTokenAsync(home);
  if (!token.token) return null;
  const adapter = new TelegramAdapter({ token: token.token });
  return new BotNotifier({
    home,
    policy: policy.notifier,
    owner,
    send: (chatId, threadId, text) => adapter.sendText({ chatId, threadId, text }),
    deliveryChatId: () => {
      const d = getDeliverHere(home);
      return d && d.channel === "telegram" ? d.chatId : null;
    },
    audit: (outcome, extra) => {
      appendAudit(home, {
        ts: new Date().toISOString(), channel: "telegram", session_key: "", message_id: "", outcome,
        error: typeof extra["error"] === "string" ? extra["error"] : undefined,
        target_chat_id: typeof extra["target_chat_id"] === "string" ? extra["target_chat_id"] : undefined,
      });
    },
  });
}

export function resolveDiscordToken(home: string): { token: string | null; source: "env" | "vault" | "file" | "missing" } {
  const env = process.env[DISCORD_TOKEN_ENV];
  if (env && env.trim()) return { token: env.trim(), source: "env" };
  const vaultToken = getCredential(DISCORD_TOKEN_KEY, home);
  if (vaultToken) return { token: vaultToken, source: "vault" };
  const file = getFileKey(DISCORD_TOKEN_KEY, home);
  if (file) return { token: file, source: "file" };
  return { token: null, source: "missing" };
}

/** Slack 凭证解析：两个 token 各三来源（环境变量 → 密码箱 → 文件），同款口径。 */
export function resolveSlackTokens(home: string): {
  appToken: string | null;
  botToken: string | null;
  source: "env" | "vault" | "file" | "missing";
} {
  const appEnv = process.env[SLACK_APP_TOKEN_ENV];
  const botEnv = process.env[SLACK_BOT_TOKEN_ENV];
  // 两个 token 都从环境变量来才算 env 来源（缺一个降级到 vault/file 补）。
  if (appEnv && appEnv.trim() && botEnv && botEnv.trim()) {
    return { appToken: appEnv.trim(), botToken: botEnv.trim(), source: "env" };
  }
  // 两条一次解锁批量读（第 22 批 getCredentials），不逐条重算 PBKDF2。
  const [appVault, botVault] = getCredentials([SLACK_APP_TOKEN_KEY, SLACK_BOT_TOKEN_KEY], home);
  if (appVault && botVault) return { appToken: appVault, botToken: botVault, source: "vault" };
  const appFile = getFileKey(SLACK_APP_TOKEN_KEY, home);
  const botFile = getFileKey(SLACK_BOT_TOKEN_KEY, home);
  if (appFile && botFile) return { appToken: appFile, botToken: botFile, source: "file" };
  // 三来源都凑不齐两个 token：能拼一个算一个（start 会再判空拒绝）。
  const app = appEnv?.trim() || appVault || appFile || null;
  const bot = botEnv?.trim() || botVault || botFile || null;
  return { appToken: app, botToken: bot, source: "missing" };
}

/** WhatsApp 凭证解析：access token + 号码 id 各三来源，同款口径。
 * 第 46 批：app secret（WHATSAPP_APP_SECRET，webhook 验签用）独立按
 * env > vault > file 解析并随凭证返回，生产构造必须传给适配器——
 * 没配时适配器 handleWebhook fail-closed，不再跳过验签。 */
export function resolveWhatsAppCredentials(home: string): {
  token: string | null;
  phoneNumberId: string | null;
  appSecret: string | null;
  source: "env" | "vault" | "file" | "missing";
} {
  const tokenEnv = process.env[WHATSAPP_TOKEN_ENV];
  const phoneEnv = process.env[WHATSAPP_PHONE_ID_ENV];
  const secretEnv = process.env[WHATSAPP_APP_SECRET_ENV]?.trim() || null;
  const [tokenVault, phoneVault, secretVault] = getCredentials(
    [WHATSAPP_TOKEN_KEY, WHATSAPP_PHONE_ID_KEY, WHATSAPP_APP_SECRET_KEY], home);
  const appSecret = secretEnv || secretVault || getFileKey(WHATSAPP_APP_SECRET_KEY, home) || null;
  if (tokenEnv && tokenEnv.trim() && phoneEnv && phoneEnv.trim()) {
    return { token: tokenEnv.trim(), phoneNumberId: phoneEnv.trim(), appSecret, source: "env" };
  }
  if (tokenVault && phoneVault) return { token: tokenVault, phoneNumberId: phoneVault, appSecret, source: "vault" };
  const tokenFile = getFileKey(WHATSAPP_TOKEN_KEY, home);
  const phoneFile = getFileKey(WHATSAPP_PHONE_ID_KEY, home);
  if (tokenFile && phoneFile) return { token: tokenFile, phoneNumberId: phoneFile, appSecret, source: "file" };
  const token = tokenEnv?.trim() || tokenVault || tokenFile || null;
  const phoneNumberId = phoneEnv?.trim() || phoneVault || phoneFile || null;
  return { token, phoneNumberId, appSecret, source: "missing" };
}

/**
 * resolveDiscordToken 的 async 等价（第 87 批）：三来源顺序/口径逐字
 * 一致，密码箱走 getCredentialAsync、文件走 getFileKeyAsync（第 92 批）；
 * 同步版保留兼容（第 90 批起
 * handleBotStatus 生产路径已切 handleBotStatusAsync，同步版只剩
 * 公开兼容面与 channels 同步 buildChannelAdapter 内部）。
 */
export async function resolveDiscordTokenAsync(home: string): Promise<{ token: string | null; source: "env" | "vault" | "file" | "missing" }> {
  const env = process.env[DISCORD_TOKEN_ENV];
  if (env && env.trim()) return { token: env.trim(), source: "env" };
  const vaultToken = await getCredentialAsync(DISCORD_TOKEN_KEY, home);
  if (vaultToken) return { token: vaultToken, source: "vault" };
  const file = await getFileKeyAsync(DISCORD_TOKEN_KEY, home);
  if (file) return { token: file, source: "file" };
  return { token: null, source: "missing" };
}

/** resolveSlackTokens 的 async 等价（第 87 批）：口径同同步版；
 * 第 92 批文件来源切 getFileKeyAsync（两条顺序读，口径不变）。 */
export async function resolveSlackTokensAsync(home: string): Promise<{
  appToken: string | null;
  botToken: string | null;
  source: "env" | "vault" | "file" | "missing";
}> {
  const appEnv = process.env[SLACK_APP_TOKEN_ENV];
  const botEnv = process.env[SLACK_BOT_TOKEN_ENV];
  if (appEnv && appEnv.trim() && botEnv && botEnv.trim()) {
    return { appToken: appEnv.trim(), botToken: botEnv.trim(), source: "env" };
  }
  const [appVault, botVault] = await getCredentialsAsync([SLACK_APP_TOKEN_KEY, SLACK_BOT_TOKEN_KEY], home);
  if (appVault && botVault) return { appToken: appVault, botToken: botVault, source: "vault" };
  const appFile = await getFileKeyAsync(SLACK_APP_TOKEN_KEY, home);
  const botFile = await getFileKeyAsync(SLACK_BOT_TOKEN_KEY, home);
  if (appFile && botFile) return { appToken: appFile, botToken: botFile, source: "file" };
  const app = appEnv?.trim() || appVault || appFile || null;
  const bot = botEnv?.trim() || botVault || botFile || null;
  return { appToken: app, botToken: bot, source: "missing" };
}

/** resolveWhatsAppCredentials 的 async 等价（第 87 批）：口径同同步版；
 * 第 92 批文件来源（app secret/token/号码 id）切 getFileKeyAsync，
 * app secret 仍急切解析（env/vault 缺失时先读文件再判 token 来源）。 */
export async function resolveWhatsAppCredentialsAsync(home: string): Promise<{
  token: string | null;
  phoneNumberId: string | null;
  appSecret: string | null;
  source: "env" | "vault" | "file" | "missing";
}> {
  const tokenEnv = process.env[WHATSAPP_TOKEN_ENV];
  const phoneEnv = process.env[WHATSAPP_PHONE_ID_ENV];
  const secretEnv = process.env[WHATSAPP_APP_SECRET_ENV]?.trim() || null;
  const [tokenVault, phoneVault, secretVault] = await getCredentialsAsync(
    [WHATSAPP_TOKEN_KEY, WHATSAPP_PHONE_ID_KEY, WHATSAPP_APP_SECRET_KEY], home);
  const appSecret = secretEnv || secretVault || (await getFileKeyAsync(WHATSAPP_APP_SECRET_KEY, home)) || null;
  if (tokenEnv && tokenEnv.trim() && phoneEnv && phoneEnv.trim()) {
    return { token: tokenEnv.trim(), phoneNumberId: phoneEnv.trim(), appSecret, source: "env" };
  }
  if (tokenVault && phoneVault) return { token: tokenVault, phoneNumberId: phoneVault, appSecret, source: "vault" };
  const tokenFile = await getFileKeyAsync(WHATSAPP_TOKEN_KEY, home);
  const phoneFile = await getFileKeyAsync(WHATSAPP_PHONE_ID_KEY, home);
  if (tokenFile && phoneFile) return { token: tokenFile, phoneNumberId: phoneFile, appSecret, source: "file" };
  const token = tokenEnv?.trim() || tokenVault || tokenFile || null;
  const phoneNumberId = phoneEnv?.trim() || phoneVault || phoneFile || null;
  return { token, phoneNumberId, appSecret, source: "missing" };
}

type BotChannelName = "telegram" | "discord" | "slack" | "whatsapp";

function pidPath(home: string, channel: BotChannelName): string {
  const file = channel === "telegram" ? BOT_TELEGRAM_PID_FILE
    : channel === "discord" ? BOT_DISCORD_PID_FILE
    : channel === "slack" ? BOT_SLACK_PID_FILE
    : BOT_WHATSAPP_PID_FILE;
  return join(resolveNyraHome(home), file);
}

/** pidfile 内容解析核（第 91 批同步/async 共用）：正整数才算 pid，损坏回 null。 */
function parsePid(raw: string): number | null {
  const pid = Number(raw.trim());
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

function readPid(home: string, channel: BotChannelName): number | null {
  try {
    return parsePid(readFileSync(pidPath(home, channel), "utf-8"));
  } catch {
    return null;
  }
}

/** readPid 的 async 等价（第 91 批）：解析核共用，缺失/损坏回 null 口径一致。 */
async function readPidAsync(home: string, channel: BotChannelName): Promise<number | null> {
  try {
    return parsePid(await readFileAsync(pidPath(home, channel), "utf-8"));
  } catch {
    return null;
  }
}

function pidAlive(pid: number): boolean {
  return isPidAlive(pid);
}

/**
 * pidfile 原子占位（第 45 批）：启动第一步用 wx 独占创建写自己的 pid，
 * 创建成功才算占住。旧写法先查存活、隔着 token 解析等一堆 await 才
 * writeFileSync 覆盖写，两个 start 并发都能通过检查、同 token 双跑。
 * EEXIST 时读现有 pid 验存活：活着（包括 pid 被无关进程复用——保守
 * 拒绝，报错里带 pid 供人核对）就报占用；死了/内容损坏走 stale 回收：
 * rename 抢占后校验内容与刚才读到的一致才删，校验发现换成了新占位
 * 就 rename 放回去，不误删别人的占位（放回时原位已被第三者占用的
 * 毫秒级三方竞态与 fileLock 同款边界，被误抢的占位只能删、其持有者
 * 退出时校验 pid 不是文件现值而不误删）。内容为空/不可解析可能是
 * 占位者刚 wx 建文件还没写完，文件够新就等一等重读，不当 stale 抢。
 * 网关（channels/gateway.ts）共用同一套。
 */
export function claimPidFile(path: string): { claimed: true } | { claimed: false; pid: number | null } {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      writeFileSync(path, `${process.pid}\n`, { encoding: "utf-8", mode: 0o600, flag: "wx" });
      return { claimed: true };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
    }
    let raw: string;
    try {
      raw = readFileSync(path, "utf-8");
    } catch {
      continue; // 刚被释放，重试占位
    }
    const pid = Number(raw.trim());
    if (Number.isInteger(pid) && pid > 0 && isPidAlive(pid)) {
      return { claimed: false, pid };
    }
    if (!(Number.isInteger(pid) && pid > 0)) {
      // 内容不可解析：可能是占位者写一半。文件还新就等它写完重读。
      try {
        if (Date.now() - statSync(path).mtimeMs < 2000) {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
          continue;
        }
      } catch { continue; }
    }
    // stale 回收：rename 抢占，校验内容没变才删。
    const grave = `${path}.stale-${process.pid}-${Date.now()}-${attempt}`;
    try {
      renameRetrySync(path, grave);
    } catch {
      continue; // 别人先回收了，重走循环
    }
    let graveRaw: string | null = null;
    try { graveRaw = readFileSync(grave, "utf-8"); } catch { /* 读不到按已变处理 */ }
    if (graveRaw === raw) {
      try { rmSync(grave, { force: true }); } catch { /* ignore */ }
    } else {
      // 误抢了新占位：放回去；原位已被占的极端竞态只能删（见上边界）。
      try { renameRetrySync(grave, path); } catch {
        try { rmSync(grave, { force: true }); } catch { /* ignore */ }
      }
    }
  }
  // 反复竞态没占上：报当前占用者（读不到就 null），不假装占住。
  let pid: number | null = null;
  try {
    const n = Number(readFileSync(path, "utf-8").trim());
    if (Number.isInteger(n) && n > 0) pid = n;
  } catch { /* ignore */ }
  return { claimed: false, pid };
}

/**
 * 删 pidfile 前校验（第 45 批）：文件现值是 expectedPid 才删。rename
 * 抢占后校验、不是就放回去，校验与删除之间不会被换成别人的占位。
 * shutdown 传自己的 pid（只删自己的）；stop 传被停进程的 pid（它自己
 * 退出时也会删，谁先谁删、后到的看到现值已变就放手）。
 */
export function releasePidFile(path: string, expectedPid: number = process.pid): void {
  const grave = `${path}.rel-${process.pid}-${Date.now()}`;
  try {
    renameRetrySync(path, grave);
  } catch {
    return; // 没有 pidfile，无事可做
  }
  let pid: number | null = null;
  try {
    const n = Number(readFileSync(grave, "utf-8").trim());
    if (Number.isInteger(n) && n > 0) pid = n;
  } catch { /* 内容损坏：不是可校验的占位，放回去不删 */ }
  if (pid === expectedPid) {
    try { rmSync(grave, { force: true }); } catch { /* ignore */ }
  } else {
    try { renameRetrySync(grave, path); } catch {
      try { rmSync(grave, { force: true }); } catch { /* ignore */ }
    }
  }
}

// -- CLI：nyra bot telegram <start|stop|status> ----

/**
 * `nyra bot status`：渠道（Telegram/Discord/Slack/WhatsApp 运行态 + token 配置）+ 电脑总览（数量、醒/休眠、已声明内存）。
 * 第 90 批：async 双生 handleBotStatusAsync 已补、生产路径（handleBot
 * 的 status 分支）已切 async；同步版保留作公开兼容面，内部四渠道
 * 同步解析 + computerResourceSummary/listComputers 同步读是该契约
 * 组成，删除须先确认无外部同步调用方。
 * @deprecated 第 90 批登记：async 路径改用 handleBotStatusAsync。
 */
export function handleBotStatus(home: string): number {
  const resolvedHome = home || resolveHome();
  const config = loadConfig(resolvedHome);
  const channelMeta: { channel: BotChannelName; label: string; tokenDesc: string }[] = [
    { channel: "telegram", label: "Telegram", tokenDesc: "" },
    { channel: "discord", label: "Discord", tokenDesc: "" },
    { channel: "slack", label: "Slack", tokenDesc: "" },
    { channel: "whatsapp", label: "WhatsApp", tokenDesc: "" },
  ];
  for (const meta of channelMeta) {
    const pid = readPid(resolvedHome, meta.channel);
    const alive = pid !== null && pidAlive(pid);
    let tokenLine: string;
    if (meta.channel === "slack") {
      const tokens = resolveSlackTokens(resolvedHome);
      tokenLine = tokens.appToken && tokens.botToken
        ? `已配置（${tokens.source}，${maskKey(tokens.appToken)} / ${maskKey(tokens.botToken)}）`
        : "未配置（需 app token + bot token）";
    } else if (meta.channel === "whatsapp") {
      const creds = resolveWhatsAppCredentials(resolvedHome);
      tokenLine = creds.token && creds.phoneNumberId
        ? `已配置（${creds.source}，${maskKey(creds.token)} / 号码 ${creds.phoneNumberId}）`
        : "未配置（需 access token + 号码 id）";
    } else if (meta.channel === "telegram") {
      // 第 5 批：连接器来源时只说“已配置（连接器，启动时交换）”，不去拿
      // surrogate、不回显任何凭证值。
      tokenLine = describeTelegramToken(resolvedHome, config).detail;
    } else {
      const token = resolveDiscordToken(resolvedHome);
      tokenLine = token.token ? `已配置（${token.source}，${maskKey(token.token)}）` : "未配置";
    }
    process.stdout.write(`${meta.label} Bot：${alive ? `运行中（pid ${pid}）` : "未运行"}，Token：${tokenLine}\n`);
  }
  // 缺口 27：渠道网关运行态（只读 pidfile，不 import channels/gateway.ts——
  // 那边 import bot/index.ts，反向 import 会成循环导入）。
  let gwPid: number | null = null;
  try {
    const raw = Number(readFileSync(join(resolveNyraHome(resolvedHome), "channel-gateway.pid"), "utf-8").trim());
    if (Number.isInteger(raw) && raw > 0 && isPidAlive(raw)) gwPid = raw;
  } catch { /* 没有 pidfile */ }
  process.stdout.write(`渠道网关：${gwPid !== null ? `运行中（pid ${gwPid}）` : "未运行"}（nyra channels status 看详情）\n`);
  const summary = computerResourceSummary(resolvedHome);
  process.stdout.write(`电脑：${summary.computers} 台（醒着 ${summary.active}，休眠 ${summary.sleeping}），已声明内存 ${summary.declaredMemoryMb} MB / 上限 ${summary.memoryCapMb} MB（系统 ${summary.systemMemoryMb} MB 的 80%）\n`);
  if (summary.cpuOverSubscribed) {
    process.stdout.write(`注意：CPU 已超配（醒着的电脑共声明 ${summary.declaredCpuPercent}%，${summary.cpuCores} 核共 ${100 * summary.cpuCores}%），跑满时会互相抢。\n`);
  }
  const computers = listComputers(resolvedHome);
  // 缺口 42 第二批：标出本 Bot（config 的 bot.agent）那台电脑。
  const botAgent = botPolicyFromConfig(config).agent;
  for (const c of computers) {
    process.stdout.write(`- ${c.id}（${c.name}，agent ${c.agent}）— ${c.state === "active" ? "醒着" : "休眠"}，${c.isolation === "dedicated" ? "独占" : "共享"}${c.agent === botAgent ? "（本 Bot 的电脑）" : ""}\n`);
  }
  process.stdout.write("详情见 docs/bot.md 与 docs/bot-computer.md。\n");
  return 0;
}

/**
 * handleBotStatus 的 async 等价（第 90 批，89 批登记收口）：四渠道
 * token 解析走各自 async 双生（describeTelegramTokenAsync /
 * resolveDiscordTokenAsync / resolveSlackTokensAsync /
 * resolveWhatsAppCredentialsAsync，密码箱走 getCredentialAsync），
 * 电脑账本走 computerResourceSummaryAsync / listComputersAsync；
 * 输出文案与同步版逐字一致。第 91 批 loadConfig（loadConfigAsync）
 * 与 pidfile（readPidAsync + 网关 pidfile 异步读）亦切 async，
 * 整链无同步小读。`nyra bot status` 生产路径走本入口；
 * 同步 handleBotStatus 保留作公开兼容面。
 */
export async function handleBotStatusAsync(home: string): Promise<number> {
  const resolvedHome = home || resolveHome();
  const config = await loadConfigAsync(resolvedHome);
  const channelMeta: { channel: BotChannelName; label: string; tokenDesc: string }[] = [
    { channel: "telegram", label: "Telegram", tokenDesc: "" },
    { channel: "discord", label: "Discord", tokenDesc: "" },
    { channel: "slack", label: "Slack", tokenDesc: "" },
    { channel: "whatsapp", label: "WhatsApp", tokenDesc: "" },
  ];
  for (const meta of channelMeta) {
    const pid = await readPidAsync(resolvedHome, meta.channel);
    const alive = pid !== null && pidAlive(pid);
    let tokenLine: string;
    if (meta.channel === "slack") {
      const tokens = await resolveSlackTokensAsync(resolvedHome);
      tokenLine = tokens.appToken && tokens.botToken
        ? `已配置（${tokens.source}，${maskKey(tokens.appToken)} / ${maskKey(tokens.botToken)}）`
        : "未配置（需 app token + bot token）";
    } else if (meta.channel === "whatsapp") {
      const creds = await resolveWhatsAppCredentialsAsync(resolvedHome);
      tokenLine = creds.token && creds.phoneNumberId
        ? `已配置（${creds.source}，${maskKey(creds.token)} / 号码 ${creds.phoneNumberId}）`
        : "未配置（需 access token + 号码 id）";
    } else if (meta.channel === "telegram") {
      // 第 5 批：连接器来源时只说“已配置（连接器，启动时交换）”，不去拿
      // surrogate、不回显任何凭证值。
      tokenLine = (await describeTelegramTokenAsync(resolvedHome, config)).detail;
    } else {
      const token = await resolveDiscordTokenAsync(resolvedHome);
      tokenLine = token.token ? `已配置（${token.source}，${maskKey(token.token)}）` : "未配置";
    }
    process.stdout.write(`${meta.label} Bot：${alive ? `运行中（pid ${pid}）` : "未运行"}，Token：${tokenLine}\n`);
  }
  // 缺口 27：渠道网关运行态（只读 pidfile，不 import channels/gateway.ts——
  // 那边 import bot/index.ts，反向 import 会成循环导入）。
  let gwPid: number | null = null;
  try {
    const raw = Number((await readFileAsync(join(resolveNyraHome(resolvedHome), "channel-gateway.pid"), "utf-8")).trim());
    if (Number.isInteger(raw) && raw > 0 && isPidAlive(raw)) gwPid = raw;
  } catch { /* 没有 pidfile */ }
  process.stdout.write(`渠道网关：${gwPid !== null ? `运行中（pid ${gwPid}）` : "未运行"}（nyra channels status 看详情）\n`);
  const summary = await computerResourceSummaryAsync(resolvedHome);
  process.stdout.write(`电脑：${summary.computers} 台（醒着 ${summary.active}，休眠 ${summary.sleeping}），已声明内存 ${summary.declaredMemoryMb} MB / 上限 ${summary.memoryCapMb} MB（系统 ${summary.systemMemoryMb} MB 的 80%）\n`);
  if (summary.cpuOverSubscribed) {
    process.stdout.write(`注意：CPU 已超配（醒着的电脑共声明 ${summary.declaredCpuPercent}%，${summary.cpuCores} 核共 ${100 * summary.cpuCores}%），跑满时会互相抢。\n`);
  }
  const computers = await listComputersAsync(resolvedHome);
  // 缺口 42 第二批：标出本 Bot（config 的 bot.agent）那台电脑。
  const botAgent = botPolicyFromConfig(config).agent;
  for (const c of computers) {
    process.stdout.write(`- ${c.id}（${c.name}，agent ${c.agent}）— ${c.state === "active" ? "醒着" : "休眠"}，${c.isolation === "dedicated" ? "独占" : "共享"}${c.agent === botAgent ? "（本 Bot 的电脑）" : ""}\n`);
  }
  process.stdout.write("详情见 docs/bot.md 与 docs/bot-computer.md。\n");
  return 0;
}

/**
 * Hermes HQ 借鉴第 1 批：`nyra bot approvals <list|revoke <授权 id>>`。
 * CLI 跑在本机上，等同机主身份（与 `nyra bot redlines` 同款信任模型）。
 * session 档授权只在 Bot 进程内存里，CLI 新进程看不到——list 只列 always
 * 档，并明说这一点；revoke 只删 always 档（session 档随进程重启消失）。
 */
// 第 100 批登记：同步 CLI 契约，revokeGrant 同步残余不切；Bot 内
// /revoke-grant async 路径已切 revokeGrantAsync。
export function handleApprovals(argv: string[], home: string): number {
  const resolvedHome = home || resolveHome();
  const config = loadConfig(resolvedHome);
  const bridge = new ApprovalBridge({
    home: resolvedHome,
    policy: botPolicyFromConfig(config),
    send: async () => { throw new Error("CLI 不发审批提示"); },
  });
  const action = argv[0];
  if (action === "list") {
    const grants = bridge.listGrants().filter((g) => g.scope === "always");
    if (!grants.length) {
      process.stdout.write("暂无“一直批准”的授权（本次会话的授权只在 Bot 进程内存里，重启即失效，CLI 看不到）。\n");
      return 0;
    }
    for (const g of grants) {
      process.stdout.write(`- ${g.id}｜${g.tool}｜${g.argsHash}｜${g.grantedBy}｜${new Date(g.grantedAt).toLocaleString()}\n`);
    }
    return 0;
  }
  if (action === "revoke") {
    const id = argv[1] ?? "";
    if (!id) {
      process.stdout.write("用法：nyra bot approvals revoke <授权 id>\n");
      return 2;
    }
    if (bridge.revokeGrant(id)) {
      process.stdout.write(`已撤销授权 ${id}，之后同样的操作会重新问。\n`);
      return 0;
    }
    process.stdout.write(`没找到授权 ${id}。\n`);
    return 1;
  }
  process.stdout.write("用法：nyra bot approvals <list|revoke <授权 id>>\n");
  return 2;
}

/**
 * 第 5 批：`nyra bot telegram pair|allowlist|allow|unbind`——配对码与
 * allowlist 的本机管理（CLI 跑在本机上，等同机主身份，与
 * `nyra bot approvals` 同款信任模型）。
 */
/** handleTelegramEntry 核（第 97 批抽出，sync/async 共用）：发码/解绑
 * 交调用方注入 sync/async 双生，文案/退出码一致。第 100 批：作废/
 * 放行同样注入双生，async 入口落盘全走 Async 面。 */
function handleTelegramEntryCore(
  argv: string[],
  home: string,
  ops: {
    issue: (home: string) => ReturnType<typeof issuePairingCode> | Promise<ReturnType<typeof issuePairingCode>>;
    unbind: (home: string, chatId: string) => boolean | Promise<boolean>;
    revoke: (home: string) => void | Promise<void>;
    bind: (home: string, chatId: string, role: AllowlistRole, source: "cli", pairedBy: string) => unknown;
  },
): number | Promise<number> {
  const resolvedHome = home || resolveHome();
  const action = argv[0];
  if (action === "pair") {
    if (argv[1] === "--revoke") {
      const printRevoke = (): number => {
        process.stdout.write("已作废当前配对码。\n");
        return 0;
      };
      const revoked = ops.revoke(resolvedHome);
      return revoked instanceof Promise ? revoked.then(printRevoke) : printRevoke();
    }
    const printPair = (rec: ReturnType<typeof issuePairingCode>): number => {
      const minutes = Math.round(PAIRING_CODE_TTL_MS / 60000);
      process.stdout.write(`配对码：${rec.code}（${minutes} 分钟内有效，一次性）。\n`);
      process.stdout.write("在 Telegram 私聊里把这个码发给 Bot 即可绑定这个对话（第一个绑定的对话成为机主）。\n");
      process.stdout.write("作废：nyra bot telegram pair --revoke；查看已绑定的对话：nyra bot telegram allowlist。\n");
      return 0;
    };
    const issued = ops.issue(resolvedHome);
    return issued instanceof Promise ? issued.then(printPair) : printPair(issued);
  }
  if (action === "allowlist") {
    const store = loadTelegramAllowlist(resolvedHome);
    if (!store.chats.length) {
      process.stdout.write("还没有绑定的对话。发 nyra bot telegram pair 拿配对码，在 Telegram 私聊里发给 Bot 即可绑定。\n");
      return 0;
    }
    for (const c of store.chats) {
      process.stdout.write(`- ${c.chatId}｜${c.role === "owner" ? "机主" : c.role === "admin" ? "管理员" : "成员"}｜${c.source === "pair" ? "配对" : "CLI 放行"}｜${new Date(c.pairedAt).toLocaleString()}\n`);
    }
    return 0;
  }
  if (action === "allow") {
    const chatId = argv[1] ?? "";
    if (!/^-?\d+$/.test(chatId)) {
      process.stderr.write("用法：nyra bot telegram allow <chat id> [--role member|admin|owner]（chat id 是 Telegram 的数字 id，群 id 是负数）\n");
      return 2;
    }
    let role: AllowlistRole = "member";
    const roleIdx = argv.indexOf("--role");
    if (roleIdx >= 0 && argv[roleIdx + 1]) {
      const r = argv[roleIdx + 1];
      if (r !== "member" && r !== "admin" && r !== "owner") {
        process.stderr.write("角色只认 member、admin、owner。\n");
        return 2;
      }
      role = r;
    }
    const printAllow = (): number => {
      process.stdout.write(`已放行对话 ${chatId}（角色：${role === "owner" ? "机主" : role === "admin" ? "管理员" : "成员"}）。\n`);
      return 0;
    };
    const bound = ops.bind(resolvedHome, chatId, role, "cli", "cli");
    return bound instanceof Promise ? bound.then(printAllow) : printAllow();
  }
  if (action === "unbind") {
    const chatId = argv[1] ?? "";
    if (!chatId) {
      process.stderr.write("用法：nyra bot telegram unbind <chat id>\n");
      return 2;
    }
    const printUnbind = (removed: boolean): number => {
      if (removed) {
        process.stdout.write(`已解绑对话 ${chatId}（之后它的消息不再进模型）。\n`);
        return 0;
      }
      process.stdout.write(`对话 ${chatId} 本来就没绑定。\n`);
      return 1;
    };
    const unbound = ops.unbind(resolvedHome, chatId);
    return unbound instanceof Promise ? unbound.then(printUnbind) : printUnbind(unbound);
  }
  process.stdout.write(
    "用法：nyra bot telegram <start|stop|status|pair|allowlist|allow|unbind>\n" +
    "  pair                  生成一个 6 位配对码（10 分钟有效）\n" +
    "  pair --revoke         作废当前配对码\n" +
    "  allowlist             列出已绑定的对话\n" +
    "  allow <chat id> [--role member|admin|owner]   直接放行一个对话\n" +
    "  unbind <chat id>      解绑一个对话\n",
  );
  return 2;
}

/** @deprecated 第 97 批登记：async 路径改用 handleTelegramEntryAsync；同步版保留兼容。 */
export function handleTelegramEntry(argv: string[], home: string): number {
  return handleTelegramEntryCore(argv, home, {
    issue: issuePairingCode, unbind: unbindTelegramChat,
    revoke: revokePairingCode, bind: bindTelegramChat,
  }) as number;
}

/** handleTelegramEntry 的 async 等价（第 97 批事件、第 100 批落盘）：发码/解绑/作废/放行全走 Async 双生，文案/退出码一致。 */
export async function handleTelegramEntryAsync(argv: string[], home: string): Promise<number> {
  return handleTelegramEntryCore(argv, home, {
    issue: issuePairingCodeAsync, unbind: unbindTelegramChatAsync,
    revoke: revokePairingCodeAsync, bind: bindTelegramChatAsync,
  });
}

export async function handleBot(argv: string[], home: string): Promise<number> {
  const resolvedHome = home || resolveHome();
  const channel = argv[0];
  // 缺口 51：业务动作硬红线表（`nyra bot redlines ...`；`nyra redlines` 是
  // 另一条命令——上线红线自检，不要混用）。
  if (channel === "redlines") {
    return handleBusinessRedlines(argv.slice(1), resolvedHome);
  }
  // 缺口 42 第一批：每 Bot 一台持久电脑（`nyra bot computer ...`）。
  if (channel === "computer") {
    return handleComputer(argv.slice(1), resolvedHome);
  }
  // 缺口 42 第一批：`nyra bot status`——渠道 + 电脑总览。
  if (channel === "status") {
    return handleBotStatusAsync(resolvedHome);
  }
  // Hermes HQ 借鉴第 1 批：审批授权管理（`nyra bot approvals ...`）。
  if (channel === "approvals") {
    return handleApprovals(argv.slice(1), resolvedHome);
  }
  const action = argv[1];
  if (channel !== "telegram" && channel !== "discord" && channel !== "slack" && channel !== "whatsapp") {
    process.stdout.write("用法：nyra bot telegram <start|stop|status|pair|allowlist|allow|unbind>\n       nyra bot discord <start|stop|status>\n       nyra bot slack <start|stop|status>\n       nyra bot whatsapp <start|stop|status>\n       nyra bot computer <create|list|status|sleep|wake|remove|credential|shell|sleep-due>\n       nyra bot status\n       nyra bot approvals <list|revoke <授权 id>>\n       nyra bot redlines <status|list|show|tighten|loosen|set>\n");
    return 2;
  }
  if (!action) {
    process.stdout.write(`用法：nyra bot ${channel} <start|stop|status>\n`);
    return 2;
  }
  // 第 5 批：Telegram 入口管理（配对码与 allowlist；不走 start/stop/status）。
  if (channel === "telegram" && (action === "pair" || action === "allowlist" || action === "allow" || action === "unbind")) {
    return handleTelegramEntryAsync(argv.slice(1), resolvedHome);
  }
  const label = channel === "telegram" ? "Telegram" : channel === "discord" ? "Discord" : channel === "slack" ? "Slack" : "WhatsApp";
  const cn: BotChannelName = channel;

  if (action === "stop") {
    const pid = readPid(resolvedHome, cn);
    if (pid === null || !pidAlive(pid)) {
      // stale pidfile 只在现值仍是这个死 pid 时清，不误删刚占位的新进程。
      if (pid !== null) releasePidFile(pidPath(resolvedHome, cn), pid);
      process.stdout.write(`${label} Bot 未在运行。\n`);
      return 0;
    }
    try {
      process.kill(pid, "SIGTERM");
    } catch (err) {
      process.stderr.write(`停止失败：${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
    // 第 45 批：等它真退出再删 pidfile——旧写法发完信号立刻删，用户
    // 马上 start 会与还没退干净的旧进程同 token 双跑。5 秒没退就留着
    // pidfile 如实报（它自己退出时 shutdown 也会校验删除）。
    for (let waited = 0; waited < 5000 && pidAlive(pid); waited += 100) {
      await new Promise((r) => setTimeout(r, 100));
    }
    if (pidAlive(pid)) {
      process.stderr.write(`已向 ${label} Bot（pid ${pid}）发停止信号，但 5 秒内还没退出；pidfile 先留着，确认退出后再启动。\n`);
      return 1;
    }
    releasePidFile(pidPath(resolvedHome, cn), pid);
    process.stdout.write(`已停止 ${label} Bot（pid ${pid}）。\n`);
    return 0;
  }
  if (action === "status") {
    const pid = readPid(resolvedHome, cn);
    const alive = pid !== null && pidAlive(pid);
    const config = loadConfig(resolvedHome);
    const quota = new QuotaStore(resolvedHome);
    const dedup = new DedupStore(resolvedHome);
    let monthlySpent: number | null = null;
    try {
      monthlySpent = new UsageLedger(resolvedHome).monthTotal(monthKeyString()).spentUsd;
    } catch { /* ignore */ }
    process.stdout.write(`${label} Bot：${alive ? `运行中（pid ${pid}）` : "未运行"}\n`);
    if (cn === "slack") {
      const tokens = await resolveSlackTokensAsync(resolvedHome);
      process.stdout.write(`Token：${tokens.appToken && tokens.botToken ? `已配置（${tokens.source}，${maskKey(tokens.appToken)} / ${maskKey(tokens.botToken)}）` : `未配置（需 app token ${SLACK_APP_TOKEN_ENV} + bot token ${SLACK_BOT_TOKEN_ENV}，或 nyra vault add 分别存）`}\n`);
    } else if (cn === "whatsapp") {
      const creds = await resolveWhatsAppCredentialsAsync(resolvedHome);
      process.stdout.write(`Token：${creds.token && creds.phoneNumberId ? `已配置（${creds.source}，${maskKey(creds.token)} / 号码 ${creds.phoneNumberId}）` : `未配置（需 access token ${WHATSAPP_TOKEN_ENV} + 号码 id ${WHATSAPP_PHONE_ID_ENV}，或 nyra vault add 分别存）`}\n`);
    } else if (cn === "telegram") {
      // 第 5 批：连接器来源时启动时才交换 surrogate（describe 只显示状态，
      // 不做网络请求；见 telegramToken.ts）。
      const desc = await describeTelegramTokenAsync(resolvedHome, config);
      process.stdout.write(`Token：${desc.present ? desc.detail : `未配置（环境变量 ${TELEGRAM_TOKEN_ENV}，或 nyra vault add ${TELEGRAM_TOKEN_ENV}，或连接器 custom.telegram + config bot.telegram.token_source="connector"）`}\n`);
    } else {
      const token = await resolveDiscordTokenAsync(resolvedHome);
      process.stdout.write(`Token：${token.token ? `已配置（${token.source}，${maskKey(token.token)}）` : `未配置（环境变量 ${DISCORD_TOKEN_ENV}，或 nyra vault add ${DISCORD_TOKEN_ENV}）`}\n`);
    }
    process.stdout.write(`今日 token 花费：${quota.dailySpentUsd() > 0 ? `$${quota.dailySpentUsd().toFixed(4)}` : "无"}\n`);
    process.stdout.write(`本月已花：${monthlySpent !== null ? `$${monthlySpent.toFixed(4)}` : "未知（未计价）"}\n`);
    process.stdout.write(`去重记录：${dedup.size()} 条\n`);
    process.stdout.write(`详情见 docs/bot.md。\n`);
    return 0;
  }
  if (action === "start") {
    // 第 45 批：启动第一步原子占位 pidfile，之后任何失败都释放占位；
    // 占位后再查渠道网关 pidfile——网关也在跑同一渠道 token 会双跑。
    // 网关侧对称地先占自己的 pidfile 再查各渠道 pidfile：谁后占位谁
    // 的检查必看到对方并退让，不存在两边都查过、都启动的窗口。
    const claim = claimPidFile(pidPath(resolvedHome, cn));
    if (!claim.claimed) {
      process.stderr.write(`${label} Bot 已在运行（pid ${claim.pid ?? "未知"}），先 nyra bot ${channel} stop 再启动。\n`);
      return 1;
    }
    const releaseClaim = (): void => releasePidFile(pidPath(resolvedHome, cn), process.pid);
    let gwPid: number | null = null;
    try {
      const raw = Number(readFileSync(join(resolveNyraHome(resolvedHome), "channel-gateway.pid"), "utf-8").trim());
      if (Number.isInteger(raw) && raw > 0 && raw !== process.pid && isPidAlive(raw)) gwPid = raw;
    } catch { /* 没有网关 pidfile */ }
    if (gwPid !== null) {
      releaseClaim();
      process.stderr.write(`渠道网关正在运行（pid ${gwPid}），它可能已在跑 ${label} 渠道；先 nyra channels stop 停掉网关，再单独启动 ${label} Bot，避免同 token 双跑。\n`);
      return 1;
    }
    const config = loadConfig(resolvedHome);
    let adapter: ChannelAdapter;
    if (cn === "slack") {
      const tokens = await resolveSlackTokensAsync(resolvedHome);
      if (!tokens.appToken || !tokens.botToken) {
        const hint = "先在 Slack 后台（api.slack.com/apps）建 app，开 Socket Mode（拿 app-level token xapp-…）+ Bot User（拿 bot token xoxb-…）";
        process.stderr.write(`未找到 ${label} token：${hint}，再用环境变量 ${SLACK_APP_TOKEN_ENV} 与 ${SLACK_BOT_TOKEN_ENV}（或 nyra vault add 分别存）存两个 token（详见 docs/bot.md）。\n`);
        releaseClaim();
        return 1;
      }
      adapter = new SlackAdapter({ appToken: tokens.appToken, botToken: tokens.botToken });
    } else if (cn === "whatsapp") {
      const creds = await resolveWhatsAppCredentialsAsync(resolvedHome);
      if (!creds.token || !creds.phoneNumberId) {
        const hint = "先在 Meta 开发者后台（developers.facebook.com）建 WhatsApp 应用，拿 system user access token + 号码 id（Phone Number ID）";
        process.stderr.write(`未找到 ${label} 凭证：${hint}，再用环境变量 ${WHATSAPP_TOKEN_ENV} 与 ${WHATSAPP_PHONE_ID_ENV}（或 nyra vault add 分别存）（详见 docs/bot.md）。\n`);
        releaseClaim();
        return 1;
      }
      adapter = new WhatsAppAdapter({ token: creds.token, phoneNumberId: creds.phoneNumberId, ...(creds.appSecret ? { appSecret: creds.appSecret } : {}) });
    } else if (cn === "telegram") {
      // 第 5 批：异步解析——config 配了 token_source="connector" 时启动
      // 时才走 authd 交换 surrogate（只在内存里，不落盘）。
      let token: { token: string | null; source: string };
      try {
        token = await resolveTelegramTokenAsync(resolvedHome, config);
      } catch (err) {
        process.stderr.write(`拿 Telegram token 失败：${err instanceof Error ? err.message : String(err)}\n`);
        releaseClaim();
        return 1;
      }
      if (!token.token) {
        process.stderr.write(`未找到 Telegram Bot token：先在 @BotFather 建机器人，再用环境变量 ${TELEGRAM_TOKEN_ENV} 或 nyra vault add ${TELEGRAM_TOKEN_ENV} 存 token；或把 token 存进连接器 custom.telegram 并在 config 里配 bot.telegram.token_source="connector"（详见 docs/telegram-entry.md）。\n`);
        releaseClaim();
        return 1;
      }
      adapter = new TelegramAdapter({ token: token.token });
    } else {
      const token = await resolveDiscordTokenAsync(resolvedHome);
      if (!token.token) {
        process.stderr.write(`未找到 ${label} Bot token：先在 Discord 开发者门户（discord.com/developers）建应用 + Bot，并开启 Message Content Intent，再用环境变量 ${DISCORD_TOKEN_ENV} 或 nyra vault add ${DISCORD_TOKEN_ENV} 存 token（详见 docs/bot.md）。\n`);
        releaseClaim();
        return 1;
      }
      adapter = new DiscordAdapter({ token: token.token });
    }
    let runner: BotRunner;
    try {
      // 第 90 批：生产启动走 async 工厂（电脑绑定/团队校验预载，文案不变）。
      runner = await BotRunner.create({
        home: resolvedHome,
        workdir: process.cwd(),
        config,
        adapter,
        // 第 5 批：直接启动 Telegram 时才开配对门（其他渠道的 cn 不是 telegram，门不生效）。
        telegramPairingGate: cn === "telegram",
      });
    } catch (err) {
      releaseClaim();
      throw err;
    }
    process.stdout.write(`${label} Bot 已启动（pid ${process.pid}，模型：${runner.modelName ?? "未配置"}，电脑：${runner.boundComputer ? `${runner.boundComputer.id}（${runner.boundComputer.name}）` : "未接"}）。Ctrl+C 停止，或 nyra bot ${channel} stop。\n`);
    const shutdown = (): void => {
      runner.stopPolling();
      releaseClaim();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    try {
      await runner.startPolling();
    } finally {
      // 轮询自己结束（非信号）时摘监听：不摘的话同进程再起 Bot 会叠一层，
      // 且下一次 Ctrl+C 先被旧 runner 的 shutdown 吞掉。
      process.removeListener("SIGINT", shutdown);
      process.removeListener("SIGTERM", shutdown);
      releaseClaim();
    }
    return 0;
  }
  process.stdout.write(`用法：nyra bot ${channel} <start|stop|status>\n`);
  return 2;
}
