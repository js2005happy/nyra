// src/bot/router.ts — Bot 方向 Phase 2：消息路由（角色与工具白名单）。
//
// 角色只认配置里的白名单（config.json 的 `bot` 一节：owner / admins /
// members），不认渠道上报的 senderRole——Telegram 适配器现在所有人都报
// member，且群身份要另外调 getChatMember 才拿得到，拿不到就不能当权限
// 依据。默认外部普通用户是 guest，只读。
//
// 两道门，缺一不可：
//   1. 白名单进模型：Agent 的 disabledTools 按角色的 allowedTools 算，
//      不在白名单的工具根本不出现在发给模型的 schema 里；
//   2. 审批层再拦一次：模型万一幻觉出一个白名单外的工具调用，BotRunner
//      的 approveFn 先查 isToolAllowed 再决定要不要建审批，不在白名单的
//      直接拒绝、不建审批、不发提示（见 index.ts 的 approveViaBridge）。
// 系统提示词走 Agent 的 systemInstructions（buildSystemPrompt 里
// “当前机器人的独立身份与目标”那一段）；每会话一个 Agent 实例，角色变
// 了就重建（BotRunner 按 sessionKey 缓存角色）。
import { MUTATING_TOOLS, READONLY_TOOLS, TOOL_SCHEMAS } from "../tools.ts";
import type { BotPolicy, BotProfileOverride, BotRole, InboundMessage } from "./types.ts";

export type { BotRole } from "./types.ts";

/** 角色画像：系统提示词、工具白名单、步数、超时、能不能发起/批准审批。 */
export interface BotProfile {
  role: BotRole;
  /** 系统提示词（进 Agent 的 systemInstructions；空 = 不加）。 */
  systemPrompt: string;
  /** 模型可见的工具白名单（不在里面的工具不进 schema）。 */
  allowedTools: string[];
  /** 每轮最大步数。 */
  maxTurns: number;
  /** 单条消息超时（毫秒；进会话队列的超时）。 */
  timeoutMs: number;
  /** 模型想做写操作时能不能走 approvalBridge 发起审批。 */
  canRequestApproval: boolean;
  /** 能不能批别人的审批（/approve、/reject、按钮）。 */
  canApprove: boolean;
}

/** Agent 侧的落点（纯函数，BotRunner.buildAgent 原样用，测试直接验）。 */
export interface BotAgentOptions {
  mode: "readonly" | "auto";
  interactive: boolean;
  disabledTools: string[];
  systemInstructions: string;
  maxTurns: number;
}

/** owner 也不给的工具前缀：桌面/浏览器自动化经聊天调用风险太高，Phase 2 不开放。 */
const OWNER_EXCLUDED_PREFIXES = ["browser_", "computer_"];

/** admin 除了只读工具外能用的写工具（仍要逐次审批；shell 不给）。 */
const ADMIN_WRITE_TOOLS = ["write_file", "edit_file", "plan", "memory_append"];

/** guest 的步数与超时收得更紧（外部陌生人默认只读、少烧钱）。 */
const GUEST_MAX_TURNS = 6;
const GUEST_TIMEOUT_MS = 60000;

/**
 * 第 51 批：guest 不给的只读工具——读本机文件、长期记忆、笔记与历史
 * 会话都是机主的私人数据，外部陌生人不该经聊天读到。
 * 第 52 批 C 区：member 与 guest 同口径排除——member 只是受信任的聊天
 * 用户，不是机主本人；群聊共享会话里 member 一旦能读私人数据，读到的
 * 内容会进共享上下文被全群看到（洗白）。admin/owner 不受影响。
 * 同口径清单另见 a2a.ts / aguiServer.ts / acp.ts / mcp.ts 的
 * PEER_PRIVATE_READ_TOOLS，改一处须同步其余几处。
 */
const PRIVATE_READ_EXCLUDED_TOOLS = new Set(["read_file", "memory_search", "notes_read", "session_search"]);

/** policy 里能写复合键的渠道名（channel:id）；其余带冒号的按裸 id 处理。 */
const KNOWN_CHANNELS = new Set(["telegram", "discord", "slack", "whatsapp"]);

/**
 * 第 51 批：policy 条目匹配（owner/admins/members 共用）。
 *   - 新配置 `channel:id`：只匹配该渠道的该 sender；
 *   - 旧配置裸 id：只匹配 telegram（兼容口径——旧配置本来就是按
 *     Telegram id 写的；裸 id 在其他渠道生效等于跨渠道冒认，Discord/
 *     Slack 的数字 id 与 Telegram id 撞上就能拿到机主档位）。
 * channel 没传时按 telegram 处理（旧调用方兼容）。
 */
export function policyEntryMatches(entry: string, channel: string | undefined, senderId: string): boolean {
  const e = entry.trim();
  if (!e) return false;
  const ch = channel ?? "telegram";
  const colon = e.indexOf(":");
  if (colon > 0 && KNOWN_CHANNELS.has(e.slice(0, colon))) {
    return e.slice(0, colon) === ch && e.slice(colon + 1) === senderId;
  }
  return ch === "telegram" && e === senderId;
}

/** 条目是不是裸 id（没写渠道前缀；启动时提示迁移用）。 */
export function isBarePolicyEntry(entry: string): boolean {
  const e = entry.trim();
  const colon = e.indexOf(":");
  return !(colon > 0 && KNOWN_CHANNELS.has(e.slice(0, colon)));
}

/** policy 里有没有裸 id（owner/admins/members 任一）。 */
export function policyHasBareIds(policy: BotPolicy): boolean {
  const all = [...(policy.owner !== null ? [policy.owner] : []), ...policy.admins, ...policy.members];
  return all.some(isBarePolicyEntry);
}

/** 某渠道下 policy 认的角色（只看 config，不看配对账本）。 */
export function policyRoleFor(channel: string | undefined, senderId: string, policy: BotPolicy): BotRole {
  if (policy.owner !== null && policyEntryMatches(policy.owner, channel, senderId)) return "owner";
  if (policy.admins.some((e) => policyEntryMatches(e, channel, senderId))) return "admin";
  if (policy.members.some((e) => policyEntryMatches(e, channel, senderId))) return "member";
  return "guest";
}

/** 某渠道的机主 id（复合键剥掉前缀；裸 id 只在 telegram 下算；没配返回 null）。 */
export function ownerIdForChannel(policy: BotPolicy, channel: string): string | null {
  if (policy.owner === null) return null;
  const e = policy.owner.trim();
  const colon = e.indexOf(":");
  if (colon > 0 && KNOWN_CHANNELS.has(e.slice(0, colon))) {
    return e.slice(0, colon) === channel ? e.slice(colon + 1) : null;
  }
  return channel === "telegram" ? e : null;
}

/** 角色档位序（授权绑定查“请求者角色须 ≥ 授权角色”用）。 */
export function roleRank(role: BotRole): number {
  return role === "owner" ? 3 : role === "admin" ? 2 : role === "member" ? 1 : 0;
}

/** TOOL_SCHEMAS 里的全部工具名（白名单的宇宙；动态加的 search_tools 等不在内）。 */
export function allToolNames(): string[] {
  const names: string[] = [];
  for (const s of TOOL_SCHEMAS) {
    const fn = (s as Record<string, unknown>)["function"] as Record<string, unknown> | undefined;
    if (typeof fn?.["name"] === "string" && fn["name"]) names.push(fn["name"]);
  }
  return names;
}

/** 某角色的工具白名单（代码定死，配置只能改步数/超时/提示词，不能改白名单——白名单是安全边界）。 */
export function toolsForRole(role: BotRole): string[] {
  const readonly = [...READONLY_TOOLS];
  switch (role) {
    case "owner":
      return allToolNames().filter((n) => !OWNER_EXCLUDED_PREFIXES.some((p) => n.startsWith(p)));
    case "admin":
      return [...new Set([...readonly, ...ADMIN_WRITE_TOOLS])];
    case "member":
    case "guest":
      // 第 51 批 guest、第 52 批 C 区 member：都去掉读私人数据的只读
      // 工具（见 PRIVATE_READ_EXCLUDED_TOOLS）。
      return readonly.filter((t) => !PRIVATE_READ_EXCLUDED_TOOLS.has(t));
  }
}

/**
 * 按 channel + senderId 认角色：owner > admins > members > 默认 guest。
 * 第 51 批：policy 条目支持 channel:id 复合键，裸 id 只在 telegram 生效
 * （见 policyEntryMatches）；msg 没带 channel 时按 telegram（旧调用方）。
 */
export function resolveRole(
  msg: Pick<InboundMessage, "senderId"> & { channel?: string },
  policy: BotPolicy,
): BotRole {
  return policyRoleFor(msg.channel, msg.senderId, policy);
}

/** 角色画像：步数/超时/提示词可被配置覆盖；能不能发起/批准审批是硬边界、配置改不了。 */
export function profileForRole(role: BotRole, policy: BotPolicy, chatId?: string | null): BotProfile {
  const over: BotProfileOverride = policy.profiles?.[role] ?? {};
  const baseMaxTurns = role === "guest" ? Math.min(policy.maxTurns, GUEST_MAX_TURNS) : policy.maxTurns;
  const baseTimeoutMs = role === "guest" ? Math.min(policy.timeoutMs, GUEST_TIMEOUT_MS) : policy.timeoutMs;
  let systemPrompt = over.systemPrompt ?? "";
  // 按 chatId 的提示词覆盖优先于按角色的（特定群聊可以有自己的 Bot 人设）。
  if (chatId && policy.chatSystemPrompts[chatId]) systemPrompt = policy.chatSystemPrompts[chatId];
  return {
    role,
    systemPrompt,
    allowedTools: toolsForRole(role),
    maxTurns: over.maxTurns ?? baseMaxTurns,
    timeoutMs: over.timeoutMs ?? baseTimeoutMs,
    canRequestApproval: role === "owner" || role === "admin",
    canApprove: role === "owner" || role === "admin",
  };
}

/** 工具在不在该角色的白名单里（审批层第二道门用）。 */
export function isToolAllowed(profile: BotProfile, tool: string): boolean {
  return profile.allowedTools.includes(tool);
}

/** 画像 → Agent 构造参数。写工具一个没有时 mode 只能是 readonly（interactive 也不开，approveFn 够不着）；有写工具且能发起审批时才开 auto + interactive + approveFn。 */
export function agentOptionsForProfile(profile: BotProfile): BotAgentOptions {
  const canWrite = profile.allowedTools.some((t) => MUTATING_TOOLS.has(t));
  const writable = canWrite && profile.canRequestApproval;
  return {
    mode: writable ? "auto" : "readonly",
    interactive: writable,
    disabledTools: allToolNames().filter((n) => !profile.allowedTools.includes(n)),
    systemInstructions: profile.systemPrompt,
    maxTurns: profile.maxTurns,
  };
}
