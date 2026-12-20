// src/bot/approvalBridge.ts — Bot 方向 Phase 2：聊天内审批闭环。
//
// Agent 想做写操作时，checkApproval 调 BotRunner 挂进来的 approveFn，
// approveFn 到这里建一条挂起审批、向会话发提示（附 approvalId、风险说明、
// 参数摘要，带四个按钮），然后等人的决定：
//   - 审批人回 /approve <id> 或 /reject <id>，或点按钮 → decide() 解决；
//   - 批准可带档位：一次（默认）、本次会话（session）、一直（always）。
//     session 档只在内存里、进程重启即失效；always 档持久化进
//     bot-approval-grants.json，可用 /grants 查看、/revoke-grant 撤销；
//     授权只认“工具 + 参数指纹”精确匹配，不泛化；红线 never 档与角色
//     白名单仍在授权之前查——授权永远绕不过红线。
//   - 没人批、TTL 到了 → 自动拒绝（fail-closed）；
//   - /stop 或队列超时把在跑的任务掐了 → cancelSession() 把同会话的挂起项
//     一并取消，免得人晚一步点的“批准”复活一个已经没了的任务。
// 只有 owner / admin 能批（白名单在 config 的 bot.owner / bot.admins 里）；
// 非白名单的人点批准无效，并记审计。审批放行不绕过配额：放行只决定这
// 一次工具调用能不能跑，花费照常进用量账本、单次硬顶照常由
// Agent 的 checkCost 在轮次里执行。
//
// 审计两路：每条结论写一行 ~/.nyra/bot-audit.jsonl（经注入的 audit 回调，
// 与主链路同一文件、同一口径，只记结论不记用户原文与参数原文）；同时
// 记运行事件 bot_approval_requested / bot_approval_decided（EVENT_FIELDS
// 已登记）：有对应运行目录时写它的 events.jsonl，没有时写
// evidence/bot/ 下的证据文件（与 recordReviewEvent 同款回落），两路都
// 失败时返回 "none"，调用方须在审计里写明、不能静默。
import { createHash, randomBytes } from "node:crypto";
import { warnAuditWriteFailure } from "../auditWarn.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EvidenceStore } from "../evidence.ts";
import { resolveNyraHome } from "../memory.ts";
import { scrubSecretText } from "../secretScrub.ts";
import { RunStore } from "../runs.ts";
import { atomicWriteJson, atomicWriteJsonAsync, withBotFileLock, withBotFileLockAsync } from "./dedupAndQuota.ts";
import { policyRoleFor, roleRank, type BotRole } from "./router.ts";
import type { BotPolicy } from "./types.ts";

export const BOT_APPROVALS_FILE = "bot-approvals.json";
/** 第 40 批：审批账本终态项保留上限（pending 不淘汰，见 pruneTerminal）。 */
export const BOT_APPROVAL_TERMINAL_KEEP = 1000;
/**
 * 审批 id 长度（12 位 hex）：第 66 批由 8 位加长，猜中概率再降
 * 16^4 倍；三渠道回调正则同批放宽为 `([0-9a-f]{8}|[0-9a-f]{12})`
 * （src/bot/channels/telegram|discord|slack.ts），升级前已发出的
 * 8 位旧卡按钮仍可点。注意交替顺序：8 位在前时正则引擎对 12 位
 * 输入会回溯改走 12 位分支（$ 锚定），不会截断成前 8 位。
 */
export const APPROVAL_ID_BYTES = 6;
/** 按钮回调数据前缀（Telegram callback_data 上限 64 字节，id 12 位，够用）。 */
export const APPROVAL_CALLBACK_PREFIX = "bot:";

export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired" | "cancelled";

/**
 * 审批决定档位（借鉴 Hermes HQ 的 Run once / session / always）：
 *   - once：只放行这一次调用（默认；与以前行为一致）；
 *   - session：本次会话里同一工具 + 同一参数指纹不再问（只在内存里，
 *     进程重启即失效）；
 *   - always：以后都不再问（持久化进 bot-approval-grants.json，可撤销）。
 * 授权只认“工具 + 参数指纹”精确匹配（比前缀规则更窄，不泛化）；红线
 * never 档与角色白名单仍在授权之前查——授权永远绕不过红线。
 */
export type ApprovalScope = "once" | "session" | "always";
export const BOT_APPROVAL_GRANTS_FILE = "bot-approval-grants.json";

export interface ApprovalGrant {
  /** 授权 id（grant_<12hex>，靠 grant_ 前缀与审批 id 区分开）。 */
  id: string;
  tool: string;
  argsHash: string;
  scope: "session" | "always";
  /** session 档绑定的会话；always 档为 null（全会话通用）。 */
  sessionKey: string | null;
  grantedBy: string;
  grantedAt: number;
  /**
   * 第 51 批：授权绑定的批准人档位与渠道。查授权时请求者角色须
   * ≥ grantedByRole 且渠道一致——admin 批的授权不能被 member 骑，
   * Telegram 批的授权不能在 Discord 用。旧账本没有这两项：按
   * owner 档 + telegram 渠道处理（最严口径，旧授权只剩机主在
   * Telegram 能骑，其余重新走审批生成新授权）。
   */
  grantedByRole?: BotRole;
  grantedChannel?: string;
  /**
   * 第 51 批：群 session 授权绑发起人——群会话 key 是全群共享的，
   * 不绑 sender 的话群里任何人同参数操作都能骑这条授权。私聊
   * session key 本来就按 sender 分，不设此项。
   */
  boundSenderId?: string;
}

/** 查授权时请求者的上下文（渠道/发信人/角色档；见 findGrant）。 */
export interface GrantLookupContext {
  channel?: string;
  senderId?: string;
  role?: BotRole;
}

export interface PendingApproval {
  id: string;
  sessionKey: string;
  chatId: string;
  threadId: string | null;
  tool: string;
  /** 风险说明（checkApproval 传来的 summary，截断后存；只给审批人看，不进审计与事件）。 */
  summary: string;
  /** 参数指纹（tool + command/fileTarget/cwd 的 sha256 前 12 位，不可还原原文）。 */
  argsHash: string;
  requestedBy: string;
  requestedByRole: BotRole;
  /** 发起渠道（第 51 批；旧账本没有，decide 默认按桥的渠道判定）。 */
  channel?: string;
  /** 提示消息的平台侧 id（决定后编辑这条消息写结论）。 */
  promptMessageId: string | null;
  /**
   * 提示实际送达的 chat（第 44 批）：投递目标发失败、回落发起会话补发
   * 成功时记发起会话，结论编辑/补发去那里；与 chatId 相同或没送达时
   * 为 null（按 chatId 处理）。chatId 本身不改——审批人判定仍按投递
   * 目标那张卡的口径。
   */
  promptChatId?: string | null;
  /** 回落补发时发起会话的 thread（结论补发用；其余情况为 null）。 */
  promptThreadId?: string | null;
  createdAt: number;
  expiresAt: number;
  status: ApprovalStatus;
  decidedBy?: string;
  decidedAt?: number;
  via?: "command" | "button" | "timeout" | "cancelled";
  /** 批准时带的档位（once 不记，session/always 记下来备查）。 */
  scope?: ApprovalScope;
  reason?: string;
}

export interface BridgeDecision {
  approved: boolean;
  decidedBy: string | null;
  via: "command" | "button" | "timeout" | "cancelled";
  reason: string;
  /** 批准时带的档位（授权覆盖放行时由 recordGrantUse 另记事件，这里不填）。 */
  scope?: ApprovalScope;
}

export interface DecideResult {
  ok: boolean;
  /**
   * 失败一律 not-found（第 51 批 oracle 收口）：不存在 / 已处理 /
   * 已过期 / 决定人不在白名单对外同一种回答，不给探 id 的人区分
   * “这条存在但你批不了”和“根本没有”。真实原因只进审计。
   */
  reason?: string;
  decision?: BridgeDecision;
}

export type BotEventChannel = "events" | "evidence" | "none";

export interface ApprovalBridgeOptions {
  home: string;
  policy: BotPolicy;
  /** 发审批提示（返回平台侧消息 id）；按钮由调用方按 inlineKeyboard 传。 */
  send: (chatId: string, threadId: string | null, text: string, buttons?: { text: string; callbackData: string }[][]) => Promise<string>;
  /** 编辑提示消息写结论（没有时不编辑，只发新消息）。 */
  edit?: (chatId: string, messageId: string, text: string) => Promise<void>;
  /** 审计回调（BotRunner 挂 bot-audit.jsonl；测试可记下来验）。 */
  audit?: (outcome: string, extra: Record<string, unknown>) => void;
  /** 审批事件要挂的运行 id（Bot 不建运行记录时为 null，走 evidence/bot/ 回落）。 */
  runId?: string | null;
  /** 挂起 TTL（毫秒；默认取 policy.approvalTimeoutMs；测试可传很小的值）。 */
  ttlMs?: number;
  now?: () => number;
  /**
   * 第 5 批：动态审批人判定（配对绑定的 owner/admin）。不传时只认
   * policy 的 owner/admins。传了时先问它——它要认配对账本（见
   * telegramPairing.ts 的 telegramApproverRole）；返回 false/null 再
   * 回落到 policy 判定（不把配对账本当唯一依据）。
   * 第 51 批：只在 telegram 渠道咨询它（配对账本是 Telegram 的，
   * 其他渠道 runner 不该装、装了也不认）；返回档位字符串时授权
   * 绑定记该档位，只返回 true 时按 admin 档记（保守下限）。
   */
  isApprover?: ((senderId: string, chatId: string) => boolean | "owner" | "admin" | null) | undefined;
  /**
   * 第 51 批：本桥服务的渠道（BotRunner 按适配器传）。canApprove /
   * decide / requestApproval 没显式带渠道时按它判定 policy 复合键；
   * 不传默认 telegram（旧调用方与裸 id 配置的兼容口径）。
   */
  channel?: string;
  /**
   * 第 5 批：审批卡片改投递目标（Deliver here）。不传时卡片发到
   * policy.approvalChatId 或发起的会话；传了且返回一个 chatId 时卡片
   * 发到那里（threadId 置空）。返回 null 表示不改。
   */
  approvalChatOverride?: () => string | null;
}

/**
 * 审批事件落点（与 reviewQueue.ts 的 recordReviewEvent 同款回落）：
 * 有对应运行目录 → 该运行的 events.jsonl；没有 → evidence/bot/ 下的
 * 证据文件；两路都失败 → "none"（调用方把结果写进审计，不静默）。
 * @deprecated 第 97 批登记：async 路径改用 recordBotEventAsync；同步版保留兼容。
 */
export function recordBotEvent(home: string, runId: string | null, type: string, fields: Record<string, unknown>, evidenceKey?: string): BotEventChannel {
  const nyraHome = resolveNyraHome(home);
  if (runId) {
    for (const sub of ["runs", "tasks"]) {
      const base = join(nyraHome, sub);
      if (!existsSync(join(base, runId))) continue;
      try {
        new RunStore(base).appendEvent(runId, type, fields);
        return "events";
      } catch { /* 该 store 写失败就试下一个；都失败再走证据文件 */ }
    }
  }
  try {
    const id = String(fields["approval_id"] ?? "unknown");
    new EvidenceStore(join(nyraHome, "evidence"), "bot").save(
      type,
      evidenceKey ?? `bot-approval://${id}`,
      `${type} ${id} ${JSON.stringify(fields)}`,
    );
    return "evidence";
  } catch (err) {
    warnAuditWriteFailure("Bot 审批证据（events.jsonl 与 evidence/bot 都写不进去）", err);
    return "none";
  }
}

/**
 * recordBotEvent 的 async 等价（第 96 批）：双通道落点/回落顺序/
 * 返回通道/失败告警口径逐字一致，events 走 appendEventAsync、证据
 * 走 createAsync+saveAsync；运行目录存在性仍 existsSync 探测。
 */
export async function recordBotEventAsync(home: string, runId: string | null, type: string, fields: Record<string, unknown>, evidenceKey?: string): Promise<BotEventChannel> {
  const nyraHome = resolveNyraHome(home);
  if (runId) {
    for (const sub of ["runs", "tasks"]) {
      const base = join(nyraHome, sub);
      if (!existsSync(join(base, runId))) continue;
      try {
        await new RunStore(base).appendEventAsync(runId, type, fields);
        return "events";
      } catch { /* 该 store 写失败就试下一个；都失败再走证据文件 */ }
    }
  }
  try {
    const id = String(fields["approval_id"] ?? "unknown");
    await (await EvidenceStore.createAsync(join(nyraHome, "evidence"), "bot")).saveAsync(
      type,
      evidenceKey ?? `bot-approval://${id}`,
      `${type} ${id} ${JSON.stringify(fields)}`,
    );
    return "evidence";
  } catch (err) {
    warnAuditWriteFailure("Bot 审批证据（events.jsonl 与 evidence/bot 都写不进去）", err);
    return "none";
  }
}

/**
 * 稳定序列化（对象键排序、数组保序；undefined 记 null 与缺失区分不开
 * 无妨——指纹只要求“同参数同指纹、异参数异指纹”）。只喂哈希，不落盘。
 * 第 68 批：深度封顶 32——完整参数入指纹后参数可任意深嵌套（MCP
 * args、export_office 的 doc），超深对象截断为标记串，不递归到栈
 * 溢出抛错；32 层以内序列化结果与封顶前逐字一致，旧指纹不变。
 */
function stableSerialize(value: unknown, seen: Set<object>, depth = 0): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "bigint") return JSON.stringify(`bigint:${value.toString()}`);
  if (typeof value === "object") {
    if (depth >= 32) return JSON.stringify("[depth-truncated]");
    if (seen.has(value)) return JSON.stringify("[circular]");
    seen.add(value);
    try {
      if (Array.isArray(value)) return `[${value.map((v) => stableSerialize(v, seen, depth + 1)).join(",")}]`;
      const rec = value as Record<string, unknown>;
      const keys = Object.keys(rec).sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${stableSerialize(rec[k], seen, depth + 1)}`).join(",")}}`;
    } finally {
      seen.delete(value);
    }
  }
  return JSON.stringify(String(value));
}

/**
 * 参数指纹：只记单向哈希，原文（命令、文件路径、参数内容）绝不进
 * 审计与事件。
 * 第 51 批：带 args/summary 时把完整参数稳定序列化进哈希——此前只
 * 认 command/fileTarget/cwd，write_file 同一路径换内容、memory_append
 * 换文本都命中同一指纹，session/always 授权等于对该工具该目标全放行。
 * 不带 args/summary 时保持旧公式（旧授权与旧调用方的指纹不变）。
 * 第 68 批：checkApproval 把完整参数放进 details.args（见 tools.ts），
 * Bot 侧以 details 全量为 args 入哈希，摘要截断外的尾部差异也异指纹；
 * args 只进哈希，绝不落明文、绝不进审计与事件。
 */
export function approvalArgsHash(input: {
  tool: string;
  command?: unknown;
  fileTarget?: unknown;
  cwd?: unknown;
  /** 完整参数（approveFn 的 details 全量等）；只进哈希不落明文。 */
  args?: unknown;
  /** 审批摘要全文（常含内容预览）；只进哈希不落明文。 */
  summary?: unknown;
}): string {
  const h = createHash("sha256");
  if (input.args === undefined && input.summary === undefined) {
    h.update(JSON.stringify({ tool: input.tool, command: input.command ?? null, fileTarget: input.fileTarget ?? null, cwd: input.cwd ?? null }));
  } else {
    h.update(stableSerialize({
      tool: input.tool,
      command: input.command ?? null,
      fileTarget: input.fileTarget ?? null,
      cwd: input.cwd ?? null,
      args: input.args ?? null,
      summary: input.summary ?? null,
    }, new Set()));
  }
  return h.digest("hex").slice(0, 12);
}

interface ApprovalsFile {
  version: number;
  approvals: Record<string, PendingApproval>;
}

interface GrantsFile {
  version: number;
  grants: Record<string, ApprovalGrant>;
}

export class ApprovalBridge {
  readonly home: string;
  readonly policy: BotPolicy;
  private readonly ttlMs: number;
  private readonly sendFn: ApprovalBridgeOptions["send"];
  private readonly editFn: ApprovalBridgeOptions["edit"];
  private readonly auditFn: ApprovalBridgeOptions["audit"];
  private readonly runId: string | null;
  private readonly nowFn: () => number;
  /** 第 5 批：动态审批人判定与卡片改投（见 ApprovalBridgeOptions）。 */
  private readonly isApproverFn: ApprovalBridgeOptions["isApprover"];
  /** 第 51 批：本桥服务的渠道（默认 telegram，见 ApprovalBridgeOptions.channel）。 */
  readonly channel: string;
  private readonly approvalChatOverrideFn: ApprovalBridgeOptions["approvalChatOverride"];
  private items = new Map<string, PendingApproval>();
  private waiters = new Map<string, {
    resolve: (d: BridgeDecision) => void;
    timer: ReturnType<typeof setTimeout>;
    /** 第 45 批：跨实例/进程决定的轮询（决定可能落在别的 runner 上）。 */
    poll: ReturnType<typeof setInterval>;
  }>();
  /** session 档授权：只在内存里，进程重启即失效。 */
  private sessionGrants = new Map<string, ApprovalGrant>();
  /** always 档授权：持久化进 bot-approval-grants.json。 */
  private alwaysGrants = new Map<string, ApprovalGrant>();

  constructor(opts: ApprovalBridgeOptions) {
    this.home = opts.home;
    this.policy = opts.policy;
    this.ttlMs = opts.ttlMs ?? opts.policy.approvalTimeoutMs;
    this.sendFn = opts.send;
    this.editFn = opts.edit;
    this.auditFn = opts.audit;
    this.runId = opts.runId ?? null;
    this.nowFn = opts.now ?? Date.now;
    this.isApproverFn = opts.isApprover;
    this.channel = opts.channel ?? "telegram";
    this.approvalChatOverrideFn = opts.approvalChatOverride;
    this.mergeApprovalsFromDisk(true);
    this.refreshGrantsFromDisk();
  }

  /**
   * 同一条审批的合并规则（第 45 批）：终态永远压过 pending——别处已决定
   * 的审批不能被本实例的陈旧 pending 视图复活；两边都终态取决定较晚的；
   * 两边都 pending 以本实例为准、只补它缺的提示投递字段（提示可能由别
   * 的实例发出）。返回合并后应保留的那条。
   */
  private mergeApprovalItem(local: PendingApproval, disk: PendingApproval): PendingApproval {
    const fillPrompt = (keep: PendingApproval, from: PendingApproval): PendingApproval => {
      if (!keep.promptMessageId && from.promptMessageId) {
        keep.promptMessageId = from.promptMessageId;
        keep.promptChatId = from.promptChatId ?? null;
        keep.promptThreadId = from.promptThreadId ?? null;
      }
      return keep;
    };
    if (local.status !== "pending" && disk.status === "pending") return fillPrompt(local, disk);
    if (disk.status !== "pending" && local.status === "pending") return fillPrompt(disk, local);
    if (local.status !== "pending" && disk.status !== "pending") {
      return (disk.decidedAt ?? 0) > (local.decidedAt ?? 0) ? fillPrompt(disk, local) : fillPrompt(local, disk);
    }
    return fillPrompt(local, disk);
  }

  /**
   * 重读审批账本并按 id 合并（第 45 批）：别的实例/进程新建或决定的审批
   * 立刻可见，本实例的整表 save 不再把它们覆盖掉。只有构造时
   * （markExpired）把上个进程留下的过期 pending 标 expired（旧 load
   * 口径）；运行中合并绝不标——标了 sweep 的 expire 就看不到 pending，
   * 审计/事件/提示结论全丢。运行中的过期收尾归 expire/sweepExpired。
   */
  private mergeApprovalsFromDisk(markExpired = false): void {
    let data: ApprovalsFile | null = null;
    try {
      data = JSON.parse(readFileSync(join(resolveNyraHome(this.home), BOT_APPROVALS_FILE), "utf-8")) as ApprovalsFile;
    } catch { /* 没有账本或损坏都当空账本：挂起的审批本来就该过期失效 */ }
    if (!data || typeof data !== "object" || !data.approvals || typeof data.approvals !== "object") return;
    const now = this.nowFn();
    for (const item of Object.values(data.approvals)) {
      if (!item || typeof item !== "object" || typeof item.id !== "string") continue;
      if (markExpired && item.status === "pending" && item.expiresAt <= now) item.status = "expired";
      const local = this.items.get(item.id);
      this.items.set(item.id, local ? this.mergeApprovalItem(local, item) : item);
    }
  }

  /**
   * 锁内重读合并后整表写（第 45 批）。alwaysWrite 为 false 时只在终态
   * 淘汰真的删了东西才写（sweep 定期调，不为没变化的账本反复写盘）。
   * 淘汰在每次写前都做：别的实例合并回来的旧终态项当场再淘汰，不会
   * 在账本里越积越多。
   */
  // 第 100 批登记：同步 save 只剩同步契约（cancelSession 同步版、
  // sweepExpired 定时器 pruneTerminal）在用，async 路径走 saveAsync。
  private save(alwaysWrite = true): void {
    withBotFileLock(this.home, "bot-approvals", "审批账本", () => {
      this.mergeApprovalsFromDisk();
      const pruned = this.pruneTerminalInMemory();
      if (!alwaysWrite && !pruned) return;
      try {
        atomicWriteJson(this.home, BOT_APPROVALS_FILE, { version: 1, approvals: Object.fromEntries(this.items) });
      } catch { /* 账本写盘失败不破坏审批流程：最坏是重启后挂起项丢失，超时自动拒绝兜底 */ }
    });
  }

  /** save 的 async 等价（第 100 批）：同一把审批锁、合并/淘汰口径
   * 一致，落盘走 atomicWriteJsonAsync 且全程在锁内。 */
  private async saveAsync(alwaysWrite = true): Promise<void> {
    await withBotFileLockAsync(this.home, "bot-approvals", "审批账本", async () => {
      this.mergeApprovalsFromDisk();
      const pruned = this.pruneTerminalInMemory();
      if (!alwaysWrite && !pruned) return;
      try {
        await atomicWriteJsonAsync(this.home, BOT_APPROVALS_FILE, { version: 1, approvals: Object.fromEntries(this.items) });
      } catch { /* 同同步版：写盘失败不破坏审批流程 */ }
    });
  }

  /**
   * always 档授权以磁盘为准（第 45 批语义）：每次查/列/撤销都重读磁盘
   * 整表采用，不做并集合并——CLI `nyra bot approvals revoke` 删掉的那条
   * 对运行中的 Bot 立刻生效，本实例后续任何 save 都不会把它复活（旧写
   * 法构造时 load 一次，撤销后 Bot 下一次 saveGrants 就把授权写回来，
   * 且 findGrant 永远查内存、撤销根本不生效）。代价：写盘失败的 always
   * 授权在下次重读时消失（fail-closed，下次多问一次，不会误放行）。
   * 损坏或缺失都当空账本；session 档本来就不落盘。
   */
  private refreshGrantsFromDisk(): void {
    let data: GrantsFile | null = null;
    try {
      data = JSON.parse(readFileSync(join(resolveNyraHome(this.home), BOT_APPROVAL_GRANTS_FILE), "utf-8")) as GrantsFile;
    } catch { /* 没有账本或损坏都当空账本 */ }
    const next = new Map<string, ApprovalGrant>();
    if (data && typeof data === "object" && data.grants && typeof data.grants === "object") {
      for (const g of Object.values(data.grants)) {
        if (!g || typeof g !== "object" || typeof g.id !== "string" || g.scope !== "always") continue;
        if (typeof g.tool !== "string" || typeof g.argsHash !== "string") continue;
        next.set(g.id, g);
      }
    }
    this.alwaysGrants = next;
  }

  // 第 100 批登记：同步写只剩同步 revokeGrant/addAlwaysGrant 契约
  // 在用，async 路径走 writeGrantsDiskAsync。
  private writeGrantsDisk(): void {
    try {
      atomicWriteJson(this.home, BOT_APPROVAL_GRANTS_FILE, { version: 1, grants: Object.fromEntries(this.alwaysGrants) });
    } catch { /* 授权写盘失败不破坏审批流程：最坏是下次重读时该授权消失、多问一次 */ }
  }

  private async writeGrantsDiskAsync(): Promise<void> {
    try {
      await atomicWriteJsonAsync(this.home, BOT_APPROVAL_GRANTS_FILE, { version: 1, grants: Object.fromEntries(this.alwaysGrants) });
    } catch { /* 同同步版：写盘失败不破坏审批流程 */ }
  }

  /** 锁内加授权判定核（第 100 批抽出，sync/async 共用）：须在授权
   * 锁内调，重读磁盘、撞 id 换 id、入内存表，落盘交调用方。 */
  private planAddAlwaysGrant(grant: ApprovalGrant): ApprovalGrant {
    this.refreshGrantsFromDisk();
    while (this.alwaysGrants.has(grant.id) || this.sessionGrants.has(grant.id)) {
      grant = { ...grant, id: `grant_${randomBytes(6).toString("hex")}` };
    }
    this.alwaysGrants.set(grant.id, grant);
    return grant;
  }

  /**
   * 锁内重读磁盘后加一条 always 授权并落盘（id 与磁盘已有撞了就换一个，
   * 返回最终落盘的那条）。别的实例同时加的授权不会被整表覆盖。
   * 第 100 批：同步私有版已无调用方、退役删除，只剩 async 版。
   */
  private async addAlwaysGrantAsync(grant: ApprovalGrant): Promise<ApprovalGrant> {
    return withBotFileLockAsync(this.home, "bot-approval-grants", "审批授权账本", async () => {
      const planned = this.planAddAlwaysGrant(grant);
      await this.writeGrantsDiskAsync();
      return planned;
    });
  }

  private newGrantId(): string {
    let id = `grant_${randomBytes(6).toString("hex")}`;
    while (this.sessionGrants.has(id) || this.alwaysGrants.has(id)) id = `grant_${randomBytes(6).toString("hex")}`;
    return id;
  }

  /**
   * 第 51 批：授权绑定校验——渠道须与批准时一致（旧授权按 telegram），
   * 请求者角色须 ≥ 批准人档位（旧授权按 owner），群 session 授权须
   * 同一发起人。ctx 没带渠道时从 sessionKey 前缀推（私聊/群聊 key 都
   * 以 channel: 开头）；没带角色时不查档位（旧直调兼容，BotRunner
   * 恒带角色）；群授权没带 senderId 时不命中（查不了就不放行）。
   */
  private grantBindingMatches(g: ApprovalGrant, sessionKey: string, ctx?: GrantLookupContext): boolean {
    const channel = ctx?.channel ?? sessionKey.split(":")[0] ?? this.channel;
    if ((g.grantedChannel ?? "telegram") !== channel) return false;
    if (ctx?.role !== undefined && roleRank(ctx.role) < roleRank(g.grantedByRole ?? "owner")) return false;
    if (g.boundSenderId !== undefined && ctx?.senderId !== g.boundSenderId) return false;
    return true;
  }

  /**
   * 查有没有覆盖这次调用的授权：先查本次会话的 session 档，再查 always 档。
   * 只做精确匹配（工具 + 参数指纹全等），不泛化。调用方须先查红线与角色
   * 白名单——授权查到也不绕过那两道门（见 BotRunner.approveViaBridge）。
   */
  findGrant(tool: string, argsHash: string, sessionKey: string, ctx?: GrantLookupContext): ApprovalGrant | null {
    // 第 45 批：always 档每次重读磁盘——CLI 撤销对运行中的 Bot 立刻生效。
    this.refreshGrantsFromDisk();
    for (const g of this.sessionGrants.values()) {
      if (g.tool === tool && g.argsHash === argsHash && g.sessionKey === sessionKey && this.grantBindingMatches(g, sessionKey, ctx)) return g;
    }
    for (const g of this.alwaysGrants.values()) {
      if (g.tool === tool && g.argsHash === argsHash && this.grantBindingMatches(g, sessionKey, ctx)) return g;
    }
    return null;
  }

  /**
   * 记一笔“授权覆盖放行”：不建挂起审批，但结论一样进审计与运行事件
   *（bot_approval_decided，decision approved，via grant-session /
   * grant-always，approval_id 记授权 id），证据链里看得出这次调用是
   * 靠授权放行的、不是新批的。
   */
  /** @deprecated 第 97 批登记：async 路径改用 recordGrantUseAsync；同步版保留兼容。 */
  recordGrantUse(grant: ApprovalGrant, sessionKey: string): void {
    const via = grant.scope === "session" ? "grant-session" : "grant-always";
    const channel = this.record("bot_approval_decided", {
      approval_id: grant.id, decision: "approved", decided_by: grant.grantedBy, via,
      scope: grant.scope, reason: grant.scope === "session" ? "本次会话授权覆盖" : "一直批准授权覆盖",
    });
    this.audit("approval:grant-used", {
      approval_id: grant.id, session_key: sessionKey, tool: grant.tool,
      scope: grant.scope, granted_by: grant.grantedBy, event_channel: channel,
    });
  }

  /** recordGrantUse 的 async 等价（第 97 批）：事件走 recordBotEventAsync，审计字段口径一致。 */
  async recordGrantUseAsync(grant: ApprovalGrant, sessionKey: string): Promise<void> {
    const via = grant.scope === "session" ? "grant-session" : "grant-always";
    const channel = await this.recordAsync("bot_approval_decided", {
      approval_id: grant.id, decision: "approved", decided_by: grant.grantedBy, via,
      scope: grant.scope, reason: grant.scope === "session" ? "本次会话授权覆盖" : "一直批准授权覆盖",
    });
    this.audit("approval:grant-used", {
      approval_id: grant.id, session_key: sessionKey, tool: grant.tool,
      scope: grant.scope, granted_by: grant.grantedBy, event_channel: channel,
    });
  }

  /**
   * 授权覆盖放行（供 BotRunner.approveViaBridge 调）：同一工具 + 同一参数
   * 指纹已有 session/always 授权时记一笔授权使用（审计 + 事件）并返回
   * true；没有授权返回 false，调用方继续走正常审批链。红线与角色白名单
   * 由调用方在调这里之前查——授权绕不过那两道门。
   */
  /** @deprecated 第 97 批登记：async 路径改用 tryGrantAsync；同步版保留兼容。 */
  tryGrant(tool: string, argsHash: string, sessionKey: string, ctx?: GrantLookupContext): boolean {
    const grant = this.findGrant(tool, argsHash, sessionKey, ctx);
    if (!grant) return false;
    this.recordGrantUse(grant, sessionKey);
    return true;
  }

  /** tryGrant 的 async 等价（第 97 批）：授权使用事件走 recordBotEventAsync，判定口径一致。 */
  async tryGrantAsync(tool: string, argsHash: string, sessionKey: string, ctx?: GrantLookupContext): Promise<boolean> {
    const grant = this.findGrant(tool, argsHash, sessionKey, ctx);
    if (!grant) return false;
    await this.recordGrantUseAsync(grant, sessionKey);
    return true;
  }

  /** 列出全部授权（session 档在前、always 档在后，各按授权时间排；always 档重读磁盘）。 */
  listGrants(): ApprovalGrant[] {
    this.refreshGrantsFromDisk();
    const all = [...this.sessionGrants.values(), ...this.alwaysGrants.values()];
    return all.sort((a, b) => a.grantedAt - b.grantedAt);
  }

  /**
   * 撤销一条授权（session 档只清内存，always 档锁内重读磁盘后删除落盘，
   * 别的实例同时加的授权不被覆盖）。不存在返回 false。只在本实例内存里
   * 有、磁盘上没有的（写盘曾失败）也算撤销成功并清掉。
   */
  /** @deprecated 第 100 批登记：async 路径改用 revokeGrantAsync；同步版
   * 保留兼容（同步 CLI handleApprovals 仍在用）。 */
  revokeGrant(id: string): boolean {
    if (this.sessionGrants.delete(id)) return true;
    const inMemory = this.alwaysGrants.has(id);
    return withBotFileLock(this.home, "bot-approval-grants", "审批授权账本", () => {
      this.refreshGrantsFromDisk();
      const onDisk = this.alwaysGrants.delete(id);
      if (onDisk) this.writeGrantsDisk();
      return onDisk || inMemory;
    });
  }

  /** revokeGrant 的 async 等价（第 100 批）：同一把授权锁整段。 */
  async revokeGrantAsync(id: string): Promise<boolean> {
    if (this.sessionGrants.delete(id)) return true;
    const inMemory = this.alwaysGrants.has(id);
    return withBotFileLockAsync(this.home, "bot-approval-grants", "审批授权账本", async () => {
      this.refreshGrantsFromDisk();
      const onDisk = this.alwaysGrants.delete(id);
      if (onDisk) await this.writeGrantsDiskAsync();
      return onDisk || inMemory;
    });
  }

  private audit(outcome: string, extra: Record<string, unknown>): void {
    try { this.auditFn?.(outcome, extra); } catch { /* 审计回调故障不改变审批语义 */ }
  }

  /** @deprecated 第 97 批登记：async 路径改用 recordAsync；同步版保留兼容。 */
  private record(type: "bot_approval_requested" | "bot_approval_decided", fields: Record<string, unknown>): BotEventChannel {
    return recordBotEvent(this.home, this.runId, type, fields);
  }

  /** record 的 async 等价（第 97 批）：事件走 recordBotEventAsync（createAsync+saveAsync）。 */
  private async recordAsync(type: "bot_approval_requested" | "bot_approval_decided", fields: Record<string, unknown>): Promise<BotEventChannel> {
    return recordBotEventAsync(this.home, this.runId, type, fields);
  }

  private newId(): string {
    let id = randomBytes(APPROVAL_ID_BYTES).toString("hex");
    while (this.items.has(id)) id = randomBytes(APPROVAL_ID_BYTES).toString("hex");
    return id;
  }

  /**
   * 审批人档位：只有 owner / admin 能批（member / guest 点了也无效），
   * 不能批返回 null。第 51 批：判定带渠道——policy 按 channel:id /
   * 裸 id 只认 telegram 匹配（见 router.policyEntryMatches），动态
   * 配对判定只在 telegram 渠道咨询（其他渠道的同数字 id 冒认不了
   * Telegram 配对绑定的机主）。channel 没传按本桥渠道。
   * 第 5 批：传了 chatId 且配了 isApprover 时先问动态判定；动态判定
   * 说不是再回落到 policy。不传 chatId 时只走 policy。
   */
  approverRole(senderId: string, chatId?: string, channel?: string): "owner" | "admin" | null {
    const ch = channel ?? this.channel;
    const policyRole = policyRoleFor(ch, senderId, this.policy);
    let best: "owner" | "admin" | null =
      policyRole === "owner" || policyRole === "admin" ? policyRole : null;
    if (ch === "telegram" && chatId !== undefined && this.isApproverFn) {
      try {
        const dyn = this.isApproverFn(senderId, chatId);
        const dynRole = dyn === "owner" || dyn === "admin" ? dyn : dyn === true ? "admin" : null;
        if (dynRole !== null && (best === null || roleRank(dynRole) > roleRank(best))) best = dynRole;
      } catch { /* 动态判定故障时回落到 policy，不直接放行也不直接拒绝 */ }
    }
    return best;
  }

  canApprove(senderId: string, chatId?: string, channel?: string): boolean {
    return this.approverRole(senderId, chatId, channel) !== null;
  }

  pending(id: string): PendingApproval | undefined {
    this.mergeApprovalsFromDisk();
    return this.items.get(id);
  }

  pendingForSession(sessionKey: string): PendingApproval[] {
    this.mergeApprovalsFromDisk();
    return [...this.items.values()].filter((i) => i.sessionKey === sessionKey && i.status === "pending");
  }

  pendingCount(): number {
    this.mergeApprovalsFromDisk();
    let n = 0;
    for (const i of this.items.values()) if (i.status === "pending") n++;
    return n;
  }

  /** 最老挂起审批已等多久（毫秒；没有挂起时为 null；Phase 3 的 Heartbeat 提醒用）。 */
  oldestPendingAgeMs(now: number = Date.now()): number | null {
    this.mergeApprovalsFromDisk();
    let oldest: number | null = null;
    for (const i of this.items.values()) {
      if (i.status !== "pending") continue;
      if (oldest === null || i.createdAt < oldest) oldest = i.createdAt;
    }
    return oldest === null ? null : Math.max(0, now - oldest);
  }

  private promptText(item: PendingApproval): string {
    const seconds = Math.max(1, Math.round((item.expiresAt - item.createdAt) / 1000));
    return [
      `⏳ 需要审批（id：${item.id}）`,
      `工具：${item.tool}`,
      `说明：${scrubSecretText(item.summary).slice(0, 500)}`,
      `发起：${item.requestedBy}（${item.requestedByRole}）`,
      `${seconds} 秒内有效；管理员回复 /approve ${item.id} 或 /reject ${item.id}，或点下面的按钮。`,
      `“本次会话都批准”：这次会话里同样的操作不再问；“一直批准”：以后都不再问（只认这一次的工具与参数，可用 /grants 查看与撤销）。`,
      `超时没人批会自动拒绝。`,
    ].join("\n");
  }

  private outcomeText(item: PendingApproval): string {
    const mark = item.status === "approved" ? "✅ 已批准" : item.status === "rejected" ? "❌ 已拒绝" : item.status === "expired" ? "⌛ 已超时自动拒绝" : "🚫 已取消";
    const scopeNote = item.status === "approved" && item.scope === "session"
      ? "（本次会话里同样的操作不再问）"
      : item.status === "approved" && item.scope === "always"
        ? "（以后都不再问，可用 /grants 撤销）"
        : "";
    return [
      `${mark}${scopeNote}（id：${item.id}）`,
      `工具：${item.tool}`,
      item.decidedBy ? `决定人：${item.decidedBy}${item.via ? `（${item.via === "button" ? "按钮" : item.via === "command" ? "指令" : item.via}）` : ""}` : "",
      item.reason ? `原因：${scrubSecretText(item.reason)}` : "",
    ].filter(Boolean).join("\n");
  }

  /**
   * 结论落到提示消息上（第 44 批）：编辑失败不再静默——记审计
   * approval:prompt-edit-failed（带目标 + error），再用 sendFn 补发
   * 结论一次；补发也失败记 approval:conclusion-failed。提示当初就没
   * 送达（promptMessageId 为空）时同样补发结论，免得结论也跟着丢。
   * 没配 editFn 的调用方保持旧行为（不编辑也不补发，结论由调用方
   * 自己回）。任何失败都不改变审批结论本身（fail-closed 不受影响）。
   */
  private async editPrompt(item: PendingApproval): Promise<void> {
    if (!this.editFn) return;
    const chatId = item.promptChatId ?? item.chatId;
    if (item.promptMessageId) {
      try {
        await this.editFn(chatId, item.promptMessageId, this.outcomeText(item));
        return;
      } catch (err) {
        this.audit("approval:prompt-edit-failed", {
          approval_id: item.id, session_key: item.sessionKey, tool: item.tool,
          target_chat_id: chatId, error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    try {
      await this.sendFn(chatId, item.promptChatId ? (item.promptThreadId ?? null) : item.threadId, this.outcomeText(item));
    } catch (err) {
      this.audit("approval:conclusion-failed", {
        approval_id: item.id, session_key: item.sessionKey, tool: item.tool,
        target_chat_id: chatId, error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * 建一条挂起审批并向会话发提示。同一会话里同一工具 + 同一参数指纹已有
   * 挂起项时直接复用它（模型重试循环里重复问同一件事不会刷屏）。
   */
  async requestApproval(input: {
    sessionKey: string;
    chatId: string;
    threadId: string | null;
    tool: string;
    summary: string;
    argsHash: string;
    requestedBy: string;
    requestedByRole: BotRole;
    /** 发起渠道（第 51 批；不传按本桥渠道）。 */
    channel?: string;
  }): Promise<PendingApproval> {
    // 第 45 批：先合并别的实例新建的挂起项，同会话同调用的复用判定
    // 与 id 生成都以合并后的账本为准，不重复发提示、不撞 id。
    this.mergeApprovalsFromDisk();
    const existing = [...this.items.values()].find(
      (i) => i.status === "pending" && i.sessionKey === input.sessionKey && i.tool === input.tool && i.argsHash === input.argsHash,
    );
    // 第 51 批：已过期的挂起项不复用——复用等于把新调用绑到一条
    // 马上自动拒绝的审批上；先把它过期收尾，再建新的。
    if (existing && existing.expiresAt > this.nowFn()) return existing;
    if (existing) await this.expire(existing.id, "审批超时（无人审批），已自动拒绝。");
    const now = this.nowFn();
    // 第 5 批：Deliver here 优先——设了投递目标时卡片发到那里（thread 置
    // 空）；没设时走 config 的 approvalChatId；都没设发到发起的会话。
    let overrideChatId: string | null = null;
    try {
      overrideChatId = this.approvalChatOverrideFn?.() ?? null;
    } catch { /* 覆盖判定故障时不改投递目标 */ }
    const item: PendingApproval = {
      id: this.newId(),
      sessionKey: input.sessionKey,
      chatId: overrideChatId ?? this.policy.approvalChatId ?? input.chatId,
      threadId: overrideChatId !== null ? null : this.policy.approvalChatId !== null ? null : input.threadId,
      tool: input.tool,
      // 第 47 批：账本摘要落盘前脱敏（checkApproval 已扫一遍，这里
      // 兜住直调 requestApproval 的路径，如 /computer-shell）。
      summary: scrubSecretText(input.summary).slice(0, 500),
      argsHash: input.argsHash,
      requestedBy: input.requestedBy,
      requestedByRole: input.requestedByRole,
      channel: input.channel ?? this.channel,
      promptMessageId: null,
      createdAt: now,
      expiresAt: now + this.ttlMs,
      status: "pending",
    };
    this.items.set(item.id, item);
    await this.saveAsync();
    const buttons = [
      [
        { text: "✅ 批准一次", callbackData: `${APPROVAL_CALLBACK_PREFIX}approve-once:${item.id}` },
        { text: "❌ 拒绝", callbackData: `${APPROVAL_CALLBACK_PREFIX}reject:${item.id}` },
      ],
      [
        { text: "✅ 本次会话都批准", callbackData: `${APPROVAL_CALLBACK_PREFIX}approve-session:${item.id}` },
        { text: "✅ 一直批准", callbackData: `${APPROVAL_CALLBACK_PREFIX}approve-always:${item.id}` },
      ],
    ];
    // 第 44 批：提示发送失败不再静默——记审计 approval:prompt-failed
    // （带目标 + error）；投递目标不是发起会话时，回落发起会话补发一
    // 条纯文本（带 id 与 /approve 用法），免得审批人根本不知道有这条
    // 挂起项、只能等超时自动拒绝。挂起项本身照常建、照常 fail-closed。
    let promptDelivered = false;
    try {
      item.promptMessageId = await this.sendFn(item.chatId, item.threadId, this.promptText(item), buttons);
      promptDelivered = true;
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      let fallbackDelivered = false;
      if (item.chatId !== input.chatId) {
        try {
          item.promptMessageId = await this.sendFn(
            input.chatId,
            input.threadId,
            `⏳ 需要审批（id：${item.id}），但审批提示没能发到投递目标。工具：${item.tool}。管理员回复 /approve ${item.id} 或 /reject ${item.id} 决定，超时没人批会自动拒绝。`,
          );
          item.promptChatId = input.chatId;
          item.promptThreadId = input.threadId;
          fallbackDelivered = true;
          promptDelivered = true;
        } catch { /* 回落也失败：prompt_delivered 如实记 false，下面审计带明 */ }
      }
      this.audit("approval:prompt-failed", {
        approval_id: item.id, session_key: item.sessionKey, tool: item.tool,
        target_chat_id: item.chatId, error, prompt_delivered: promptDelivered,
        fallback_delivered: fallbackDelivered,
      });
    }
    await this.saveAsync();
    const channel = await this.recordAsync("bot_approval_requested", {
      approval_id: item.id, tool: item.tool, args_hash: item.argsHash,
      session_key: item.sessionKey, requested_by: item.requestedBy, role: item.requestedByRole,
      prompt_delivered: promptDelivered,
    });
    this.audit("approval:requested", { approval_id: item.id, session_key: item.sessionKey, tool: item.tool, event_channel: channel, prompt_delivered: promptDelivered });
    return item;
  }

  /**
   * 等一条审批的决定。TTL 到了自动拒绝（fail-closed）；调用方取消等待
   * 时（任务已停止/超时）用 cancelSession 解决，不要直接丢弃 promise。
   */
  /** 从已终态的账本项还原决定（跨实例决定、重复 decide 时用）。 */
  private decisionFromItem(item: PendingApproval): BridgeDecision {
    return {
      approved: item.status === "approved",
      decidedBy: item.decidedBy ?? null,
      via: item.via ?? "cancelled",
      reason: item.reason ?? "",
      scope: item.scope ?? "once",
    };
  }

  waitForDecision(id: string): Promise<BridgeDecision> {
    this.mergeApprovalsFromDisk();
    const item = this.items.get(id);
    if (!item) {
      return Promise.resolve({ approved: false, decidedBy: null, via: "cancelled", reason: "审批不存在（可能已被清理）。" });
    }
    if (item.status !== "pending") {
      return Promise.resolve(this.decisionFromItem(item));
    }
    return new Promise<BridgeDecision>((resolve) => {
      const timer = setTimeout(() => {
        void this.expire(id, "审批超时（无人审批），已自动拒绝。");
      }, Math.max(0, item.expiresAt - this.nowFn()));
      // 第 45 批：决定可能落在别的 runner/进程上（/approve 被路由到
      // 另一个绑定、或另一个 Bot 进程），等待者不在那边，resolveWaiter
      // 够不着这里。轮询账本合并，看到终态就按账本决定兑现——否则明明
      // 批了也要等 TTL 超时自动拒绝。500ms 一读小账本，成本可忽略；
      // 账本里查不到（被终态淘汰）就继续等到 TTL，fail-closed 不变。
      const poll = setInterval(() => {
        this.mergeApprovalsFromDisk();
        const cur = this.items.get(id);
        if (cur && cur.status !== "pending") this.resolveWaiter(id, this.decisionFromItem(cur));
      }, 500);
      for (const t of [timer, poll]) {
        if (typeof (t as unknown as { unref?: unknown }).unref === "function") {
          (t as unknown as { unref: () => void }).unref();
        }
      }
      this.waiters.set(id, { resolve, timer, poll });
    });
  }

  private resolveWaiter(id: string, decision: BridgeDecision): void {
    const waiter = this.waiters.get(id);
    if (!waiter) return;
    this.waiters.delete(id);
    clearTimeout(waiter.timer);
    clearInterval(waiter.poll);
    waiter.resolve(decision);
  }

  private async expire(id: string, reason: string): Promise<void> {
    // 第 45 批：先合并——别处刚决定的不能被这里的超时标成 expired 覆盖，
    // 等待者按账本里的真实决定兑现。
    this.mergeApprovalsFromDisk();
    const item = this.items.get(id);
    if (!item) {
      this.resolveWaiter(id, { approved: false, decidedBy: null, via: "timeout", reason });
      return;
    }
    if (item.status !== "pending") {
      this.resolveWaiter(id, this.decisionFromItem(item));
      return;
    }
    item.status = "expired";
    item.reason = reason;
    item.via = "timeout";
    item.decidedAt = this.nowFn();
    await this.saveAsync();
    const channel = await this.recordAsync("bot_approval_decided", {
      approval_id: item.id, decision: "expired", decided_by: "", via: "timeout", reason,
    });
    this.audit("approval:expired", { approval_id: item.id, session_key: item.sessionKey, tool: item.tool, event_channel: channel });
    this.resolveWaiter(id, { approved: false, decidedBy: null, via: "timeout", reason });
    await this.editPrompt(item);
  }

  /** 过期扫荡（轮询循环定期调）：把到期的挂起项标 expired 并改提示文案。 */
  sweepExpired(now = this.nowFn()): void {
    this.mergeApprovalsFromDisk();
    for (const item of [...this.items.values()]) {
      if (item.status === "pending" && item.expiresAt <= now && !this.waiters.has(item.id)) {
        void this.expire(item.id, "审批超时（无人审批），已自动拒绝。");
      }
    }
    this.pruneTerminal();
  }

  /**
   * 第 40 批：审批账本只进不出会无界增长（每条决定都整文件重写，越写越慢）。
   * 终态项只留最新 1000 条，pending 永不淘汰。被淘汰的旧决定在账本文件里
   * 查不到，但 bot 审计与 bot_approval_decided 事件里仍有记录。
   * decide() 对被淘汰的 id 返回 not-found（与从没存在过同口径）。
   */
  /** 内存里淘汰超限终态项，返回是否删了东西（落盘由 save 统一做）。 */
  private pruneTerminalInMemory(): boolean {
    const terminal = [...this.items.values()].filter((i) => i.status !== "pending");
    if (terminal.length <= BOT_APPROVAL_TERMINAL_KEEP) return false;
    terminal.sort((a, b) => (a.decidedAt ?? 0) - (b.decidedAt ?? 0));
    for (const item of terminal.slice(0, terminal.length - BOT_APPROVAL_TERMINAL_KEEP)) {
      this.items.delete(item.id);
    }
    return true;
  }

  // 第 100 批登记：sweepExpired 定时器同步契约，save(false) 同步
  // 残余不切；async 路径的 saveAsync 已含同一淘汰。
  private pruneTerminal(): void {
    this.save(false);
  }

  /**
   * 解决一条挂起审批（/approve、/reject、按钮回调共用这个入口）。
   * 第 51 批 oracle 收口：不存在 / 已处理 / 已过期 / 决定人不在白名单
   * 对外一律 not-found（真实原因只进审计），探 id 区分不出存在性与
   * 权限。已过期的先过期收尾（等待者收到超时拒绝）再返回。批准时
   * scope 带 session/always 会顺手记一条授权（精确匹配工具 + 参数
   * 指纹，绑定批准人档位与渠道，群 session 另绑发起人；拒绝不记）。
   * decidedChannel 是决定人所在渠道（BotRunner 传 msg.channel）；
   * 没传按审批项的发起渠道、再没按本桥渠道（旧调用方兼容）。
   */
  async decide(
    id: string,
    approved: boolean,
    decidedBy: string,
    via: "command" | "button",
    scope: ApprovalScope = "once",
    decidedChannel?: string,
  ): Promise<DecideResult> {
    // 第 45 批：先合并——别的实例新建的挂起项这里能批，别处已决定的
    // 这里按账本决定兑现等待者。
    this.mergeApprovalsFromDisk();
    const item = this.items.get(id);
    if (!item) return { ok: false, reason: "not-found" };
    if (item.status !== "pending") {
      this.resolveWaiter(id, this.decisionFromItem(item));
      return { ok: false, reason: "not-found" };
    }
    // 第 51 批：过期查 expiresAt——TTL 到了还没被 sweep 的挂起项，
    // 晚到的批准不能复活它。
    if (item.expiresAt <= this.nowFn()) {
      await this.expire(id, "审批超时（无人审批），已自动拒绝。");
      return { ok: false, reason: "not-found" };
    }
    // 第 5 批：审批人判定带上卡片所在的 chat（配对绑定的 owner/admin 只
    // 在私聊卡片上认；群聊卡片只认 config 的 owner/admins）。
    // 第 51 批：判定带决定人渠道（policy 复合键 / 裸 id 只认 telegram）。
    const effectiveChannel = decidedChannel ?? item.channel ?? this.channel;
    const approverRole = this.approverRole(decidedBy, item.chatId, effectiveChannel);
    if (approverRole === null) {
      this.audit("approval:denied-not-approver", { approval_id: id, session_key: item.sessionKey, tool: item.tool, decided_by: decidedBy });
      return { ok: false, reason: "not-found" };
    }
    const scopeNorm: ApprovalScope = scope === "session" || scope === "always" ? scope : "once";
    item.status = approved ? "approved" : "rejected";
    item.decidedBy = decidedBy;
    item.decidedAt = this.nowFn();
    item.via = via;
    item.scope = scopeNorm;
    item.reason = approved ? "" : "审批人拒绝执行。";
    let grant: ApprovalGrant | null = null;
    if (approved && scopeNorm !== "once") {
      grant = {
        id: this.newGrantId(),
        tool: item.tool,
        argsHash: item.argsHash,
        scope: scopeNorm,
        sessionKey: scopeNorm === "session" ? item.sessionKey : null,
        grantedBy: decidedBy,
        grantedAt: this.nowFn(),
        // 第 51 批：绑定批准人档位与渠道；群 session（key 三段
        // channel:chatId:threadId）另绑发起人，群里别人骑不了。
        grantedByRole: approverRole,
        grantedChannel: effectiveChannel,
        ...(scopeNorm === "session" && item.sessionKey.split(":").length >= 3
          ? { boundSenderId: item.requestedBy }
          : {}),
      };
      if (scopeNorm === "session") this.sessionGrants.set(grant.id, grant);
      else grant = await this.addAlwaysGrantAsync(grant);
    }
    await this.saveAsync();
    const decision: BridgeDecision = {
      approved,
      decidedBy,
      via,
      reason: item.reason ?? "",
      scope: scopeNorm,
    };
    const channel = await this.recordAsync("bot_approval_decided", {
      approval_id: item.id, decision: approved ? "approved" : "rejected", decided_by: decidedBy, via,
      scope: scopeNorm, grant_id: grant?.id ?? "", reason: item.reason ?? "",
    });
    this.audit(approved ? "approval:approved" : "approval:rejected", {
      approval_id: item.id, session_key: item.sessionKey, tool: item.tool, decided_by: decidedBy,
      scope: scopeNorm, grant_id: grant?.id ?? "", event_channel: channel,
    });
    this.resolveWaiter(id, decision);
    await this.editPrompt(item);
    return { ok: true, decision };
  }

  /**
   * 取消某会话的全部挂起项（/stop、队列超时时调；已解决的等待者收到“已取消”）。
   * @deprecated 第 97 批登记：async 路径改用 cancelSessionAsync；同步版保留兼容。
   */
  cancelSession(sessionKey: string, reason: string): void {
    this.mergeApprovalsFromDisk();
    for (const item of [...this.items.values()]) {
      if (item.sessionKey !== sessionKey || item.status !== "pending") continue;
      item.status = "cancelled";
      item.reason = reason;
      item.via = "cancelled";
      item.decidedAt = this.nowFn();
      this.save();
      const channel = this.record("bot_approval_decided", {
        approval_id: item.id, decision: "cancelled", decided_by: "", via: "cancelled", reason,
      });
      this.audit("approval:cancelled", { approval_id: item.id, session_key: item.sessionKey, tool: item.tool, event_channel: channel });
      this.resolveWaiter(item.id, { approved: false, decidedBy: null, via: "cancelled", reason });
      void this.editPrompt(item);
    }
  }

  /** cancelSession 的 async 等价（第 97 批）：取消事件走 recordBotEventAsync，逐项顺序/审计口径一致。 */
  async cancelSessionAsync(sessionKey: string, reason: string): Promise<void> {
    this.mergeApprovalsFromDisk();
    for (const item of [...this.items.values()]) {
      if (item.sessionKey !== sessionKey || item.status !== "pending") continue;
      item.status = "cancelled";
      item.reason = reason;
      item.via = "cancelled";
      item.decidedAt = this.nowFn();
      await this.saveAsync();
      const channel = await this.recordAsync("bot_approval_decided", {
        approval_id: item.id, decision: "cancelled", decided_by: "", via: "cancelled", reason,
      });
      this.audit("approval:cancelled", { approval_id: item.id, session_key: item.sessionKey, tool: item.tool, event_channel: channel });
      this.resolveWaiter(item.id, { approved: false, decidedBy: null, via: "cancelled", reason });
      void this.editPrompt(item);
    }
  }
}
