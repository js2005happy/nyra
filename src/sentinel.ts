// src/sentinel.ts — Sentinel 加固（nanoMuse 第 8 件 + Poki 审批套件的地基）。
//
// 三件事，都是“审批不能被绕过去”的护栏：
//
// 1. 污点追踪（taint tracking）：本轮读过隐私数据（PRIVATE_DATA_TOOLS
//    命中的工具）后，对非白名单主机的对外发送一律先问，自动模式也不例外。
//    判定只看“目标主机在不在白名单”：http_post / web_fetch / shell（命令里
//    的 URL）/ gmail_send / slack_send / mcp 走这条；web_search 与
//    browser_navigate 不走——前者目的地是本机已配好的搜索服务，后者是用户
//    亲手指定的导航，都不是“把数据发到一个陌生主机”。
// 2. grant key：一次审批只绑定一个工具 + 一个目标，带作用域与过期；
//    敏感工具（ALWAYS_ASK_TOOLS）永远不用 grant key；警告一旦出现，
//    grant key 当次失效（见 checkApproval 里的用法）。
// 3. 敏感词：支付 / 转账 / 提交订单 / 发送 / 删除等动作，命中即敏感，
//    供审批绑定与 Hands 坐标信任共用。
import { ALWAYS_ASK_TOOLS } from "./mode.ts";
import { EXTERNAL_COMMS_TOOLS, PRIVATE_DATA_TOOLS } from "./lethalTrifecta.ts";

// ---------------------------------------------------------------- 污点追踪

/** 污点只跟本轮走：读过隐私数据的工具一执行就染色，下一轮 reset。 */
export class TaintTracker {
  private tainted = false;
  private taintSource: string | null = null;

  /** 工具执行成功后调用：隐私数据工具命中即染色。 */
  noteToolExecuted(tool: string): void {
    if (PRIVATE_DATA_TOOLS.has(tool)) {
      this.tainted = true;
      this.taintSource ??= tool;
    }
  }

  isTainted(): boolean {
    return this.tainted;
  }

  /** 染色的来源工具（第一个命中的），供审批文案与事件用。 */
  source(): string | null {
    return this.taintSource;
  }

  reset(): void {
    this.tainted = false;
    this.taintSource = null;
  }
}

/** 污点豁免白名单（默认）：搜索 / 维基 / GitHub / PyPI 一类公开只读源。 */
export const DEFAULT_TAINT_ALLOWLIST: string[] = [
  "github.com",
  "api.github.com",
  "raw.githubusercontent.com",
  "wikipedia.org",
  "pypi.org",
  "files.pythonhosted.org",
];

/** 主机匹配：精确命中，或 allowlist 项的子域名（foo.github.com 也放行）。 */
export function hostAllowed(host: string, allowlist: string[]): boolean {
  const h = (host || "").trim().toLowerCase().replace(/\.$/, "");
  if (!h) return false;
  for (const item of allowlist) {
    const a = item.trim().toLowerCase().replace(/\.$/, "");
    if (!a) continue;
    if (h === a || h.endsWith(`.${a}`)) return true;
  }
  return false;
}

/** 从一个 URL 或目标字符串里取主机名；解析失败返回 null。 */
export function extractHost(target: string): string | null {
  const text = (target || "").trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.hostname || null;
  } catch {
    return null;
  }
}

/** 从一段文本里找出所有 http(s) URL 的主机名（shell 命令里嵌的 URL 也能找）。 */
export function extractHostsFromText(text: string): string[] {
  const hosts: string[] = [];
  const re = /https?:\/\/([^/:?\s#]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text || "")) !== null) {
    if (m[1]) hosts.push(m[1].toLowerCase());
  }
  return hosts;
}

/** 污点检查要看的工具：目的地能被明确识别的对外发送类工具。 */
export const TAINT_CHECK_TOOLS = new Set([
  "http_post",
  "web_fetch",
  "shell",
  "gmail_send",
  "slack_send",
  "mcp",
]);

export interface TaintCheckInput {
  tool: string;
  /** 目标：URL、命令、收件人等，越具体越好。 */
  targetText: string;
  tracker: TaintTracker;
  allowlist?: string[] | undefined;
}

export interface TaintCheckResult {
  blocked: boolean;
  /** 触发拦截的非白名单主机（无明确主机时为 null，如邮件/聊天发送）。 */
  host: string | null;
  reason: string;
}

/**
 * 污点拦截判定：本轮已染色 + 工具是对外发送类 + 目标不在白名单 → 先问。
 * 邮件 / 聊天发送没有“主机”可言，染色后一律先问；http(s) 目标在白名单里
 * 才放行；shell 命令里没出现 URL 时不拦截（没有可见的对外目的地）。
 */
export function taintCheck(input: TaintCheckInput): TaintCheckResult {
  const { tool, targetText, tracker } = input;
  const allowlist = input.allowlist ?? DEFAULT_TAINT_ALLOWLIST;
  if (!tracker.isTainted()) return { blocked: false, host: null, reason: "" };
  if (!EXTERNAL_COMMS_TOOLS.has(tool)) return { blocked: false, host: null, reason: "" };
  if (!TAINT_CHECK_TOOLS.has(tool)) return { blocked: false, host: null, reason: "" };
  const hosts = extractHostsFromText(targetText);
  if (hosts.length === 0) {
    if (tool === "gmail_send" || tool === "slack_send" || tool === "mcp") {
      return {
        blocked: true,
        host: null,
        reason: `本轮已读隐私数据（${tracker.source() ?? "隐私工具"}），对外发送须先问`,
      };
    }
    return { blocked: false, host: null, reason: "" };
  }
  const bad = hosts.find((h) => !hostAllowed(h, allowlist));
  if (bad) {
    return {
      blocked: true,
      host: bad,
      reason: `本轮已读隐私数据（${tracker.source() ?? "隐私工具"}），目标主机 ${bad} 不在白名单，须先问`,
    };
  }
  return { blocked: false, host: null, reason: "" };
}

// ---------------------------------------------------------------- grant key

/** grant key 作用域：once 只用一次；session / until-restart 到进程结束；24h 到期；always 不过期（仍可吊销）。 */
export type GrantScope = "once" | "session" | "until-restart" | "24h" | "always";

export const GRANT_SCOPES: GrantScope[] = ["once", "session", "until-restart", "24h", "always"];

export interface GrantKey {
  key: string;
  tool: string;
  target: string;
  scope: GrantScope;
  grantedAt: number;
  expiresAt: number | null;
  used: boolean;
}

const GRANT_KEY_MAX_LEN = 200;

/** grant key = 工具 + 归一化后的目标；目标截断到 200 字符，避免超长命令撑爆。 */
export function grantKeyFor(tool: string, target: string): string {
  const t = (target || "").trim().slice(0, GRANT_KEY_MAX_LEN);
  return `${tool}::${t}`;
}

/** 敏感工具永远不用 grant key：上次批过，这次仍要问（nanoMuse 第 8 件）。 */
export function canUseGrantKey(tool: string): boolean {
  return !ALWAYS_ASK_TOOLS.has(tool);
}

/** grant key 存放在 ToolContext 里（内存态，进程结束即失效；always 也不跨进程）。 */
export class GrantKeyStore {
  private grants = new Map<string, GrantKey>();

  grant(tool: string, target: string, scope: GrantScope, now = Date.now()): GrantKey {
    const key = grantKeyFor(tool, target);
    const expiresAt = scope === "24h" ? now + 24 * 60 * 60 * 1000 : null;
    const g: GrantKey = { key, tool, target, scope, grantedAt: now, expiresAt, used: false };
    this.grants.set(key, g);
    return g;
  }

  /** 是否有有效的 grant；once 用过的、过期的都算无效。 */
  has(tool: string, target: string, now = Date.now()): boolean {
    const g = this.grants.get(grantKeyFor(tool, target));
    if (!g) return false;
    if (g.expiresAt !== null && now >= g.expiresAt) {
      this.grants.delete(g.key);
      return false;
    }
    if (g.scope === "once" && g.used) return false;
    return true;
  }

  /** 消费一次 grant（once 用后失效；其余作用域不消耗）。返回用掉的 grant，没有返回 null。 */
  consume(tool: string, target: string, now = Date.now()): GrantKey | null {
    const g = this.grants.get(grantKeyFor(tool, target));
    if (!g || !this.has(tool, target, now)) return null;
    if (g.scope === "once") g.used = true;
    return g;
  }

  revoke(key: string): boolean {
    return this.grants.delete(key);
  }

  revokeAll(): void {
    this.grants.clear();
  }

  list(now = Date.now()): GrantKey[] {
    this.prune(now);
    return [...this.grants.values()];
  }

  prune(now = Date.now()): void {
    for (const [key, g] of this.grants) {
      if (g.expiresAt !== null && now >= g.expiresAt) this.grants.delete(key);
      if (g.scope === "once" && g.used) this.grants.delete(key);
    }
  }
}

// ---------------------------------------------------------------- 敏感词

/**
 * 敏感动作词（中英）：支付 / 转账 / 提交订单 / 发送 / 删除等。
 * 命中即敏感——审批绑定重问、Hands 坐标信任先问、grant key 不适用。
 * 只做“是否命中”的判定，不做语义理解；误判宁可多问一次。
 */
export const SENSITIVE_WORDS: string[] = [
  "支付", "付款", "转账", "汇款", "提交订单", "下单", "确认支付", "确认付款",
  "发送", "群发", "删除", "注销", "清仓", "退款", "提现", "充值",
  "pay", "payment", "transfer", "submit order", "place order", "confirm payment",
  "send", "delete", "refund", "withdraw", "recharge",
];

/** 返回命中的敏感词（无命中返回 null）。 */
export function containsSensitiveWord(text: string): string | null {
  const t = (text || "").toLowerCase();
  if (!t) return null;
  for (const w of SENSITIVE_WORDS) {
    if (t.includes(w.toLowerCase())) return w;
  }
  return null;
}
