// src/bot/telegramPairing.ts — Telegram 入口：第 5 批（nanoMuse N11）。
//
// 配对码 + allowlist：只有绑定的 chat 才能用这个 Bot。
//
//   - 配对码：6 位字母数字（去掉了容易看错的 0/O/1/I/L），10 分钟有效，
//     一次性；`nyra bot telegram pair` 在电脑上生成，用户在 Telegram
//     私聊里把码发给 Bot 即完成绑定。同一时间只有一个有效的码，发新码
//     就作废旧码。
//   - allowlist：绑定的 chat 列表（`~/.nyra/telegram-allowlist.json`，
//     0600）。第一个绑定的 chat 在没配 bot.owner 时成为 owner，之后绑定
//     的是 member；CLI 也能直接放行一个 chat（例如群聊）。
//   - 门：直接跑 `nyra bot telegram start` 时才拦——没绑定的 chat 发来
//     的消息不进模型（私聊回一句配对提示、每小时最多一次，群聊静默丢
//     弃）。config 里已配的 owner/admins/members 本来就认，不用先配对。
//     网关（nyra channels start）下不拦，绑定的准入规则说了算。
//   - 角色：配对绑定的角色是动态层，不改 config——每次消息都现查账本，
//     配对完立刻生效，不用重启；审批白名单（canApprove）同样现查。
//
// 账本只记 chat id、角色与时间，不记用户原文与 token。
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveNyraHome } from "../memory.ts";
import { atomicWriteJson } from "./dedupAndQuota.ts";
import { withFileLock } from "../fileLock.ts";
import { recordBotEvent } from "./approvalBridge.ts";
import { ownerIdForChannel, policyRoleFor } from "./router.ts";
import type { BotPolicy, BotRole } from "./types.ts";

export const TELEGRAM_PAIRING_FILE = "telegram-pairing.json";
export const TELEGRAM_ALLOWLIST_FILE = "telegram-allowlist.json";
/** 配对码有效期（毫秒；nanoMuse 的口径是 10 分钟）。 */
export const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;
/** 配对码长度（nanoMuse 的口径是 6 位字母数字）。 */
export const PAIRING_CODE_LENGTH = 6;
/** 去掉 0/O/1/I/L 的字母数字表：手打不容易看错。 */
export const PAIRING_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export type AllowlistRole = "owner" | "admin" | "member";
export type AllowlistSource = "pair" | "cli";

export interface AllowlistEntry {
  chatId: string;
  role: AllowlistRole;
  source: AllowlistSource;
  /** 绑定时间（毫秒时间戳）。 */
  pairedAt: number;
  /** 谁绑的：配对时是发码的 sender id，CLI 放行时是 "cli"。 */
  pairedBy: string;
}

export interface AllowlistStore {
  version: number;
  chats: AllowlistEntry[];
}

export interface PendingPairingCode {
  code: string;
  createdAt: number;
  expiresAt: number;
  /**
   * 第 45 批：按 chat/sender 记的猜码失败次数（key=`chatId:senderId`）。
   * 任一 key 满 MAX_PAIRING_FAILURES 次整码作废；只记像码的文本
   * （6 位去歧义字母数字），普通聊天不计数。
   */
  failures?: Record<string, number>;
}

/** 同一 chat/sender 猜错多少次作废配对码（第 45 批）。 */
export const MAX_PAIRING_FAILURES = 5;

function emptyStore(): AllowlistStore {
  return { version: 1, chats: [] };
}

export function loadTelegramAllowlist(home: string): AllowlistStore {
  try {
    const raw = readFileSync(join(resolveNyraHome(home), TELEGRAM_ALLOWLIST_FILE), "utf-8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as AllowlistStore).chats)) {
      return emptyStore();
    }
    const chats = (parsed as AllowlistStore).chats.filter(
      (c): c is AllowlistEntry =>
        !!c &&
        typeof c === "object" &&
        typeof (c as AllowlistEntry).chatId === "string" &&
        ((c as AllowlistEntry).role === "owner" ||
          (c as AllowlistEntry).role === "admin" ||
          (c as AllowlistEntry).role === "member"),
    );
    return { version: 1, chats };
  } catch {
    return emptyStore();
  }
}

/**
 * 第 45 批：配对码 + allowlist 共用一把锁。消费走锁内 CAS（读码 →
 * 比对 → 绑定 → 作废同临界区），并发双绑/双消费只有一个成功；
 * 失败计数同临界区落盘，并行猜测不稀释。锁不可重入，内部用
 * *Locked 版本，事件在锁外记。
 */
function withPairingLock<T>(home: string, fn: () => T): T {
  return withFileLock(resolveNyraHome(home), "telegram-pairing", fn, { label: "Telegram 配对账本" });
}

export function saveTelegramAllowlist(home: string, store: AllowlistStore): void {
  withPairingLock(home, () => atomicWriteJson(home, TELEGRAM_ALLOWLIST_FILE, store));
}

/** 生成一个配对码（密码学随机；只含去歧义的字母数字）。 */
export function generatePairingCode(): string {
  const bytes = randomBytes(PAIRING_CODE_LENGTH);
  let out = "";
  for (const b of bytes) out += PAIRING_CODE_ALPHABET[b % PAIRING_CODE_ALPHABET.length];
  return out;
}

/**
 * 发一个配对码：写进 telegram-pairing.json（旧码作废），记一条
 * telegram_pair_code_issued 事件（只记有效秒数，不记码本身——码只在
 * 生成它的终端上显示一次）。
 */
export function issuePairingCode(home: string, now: number = Date.now()): PendingPairingCode {
  const code = generatePairingCode();
  const rec: PendingPairingCode = { code, createdAt: now, expiresAt: now + PAIRING_CODE_TTL_MS, failures: {} };
  withPairingLock(home, () => atomicWriteJson(home, TELEGRAM_PAIRING_FILE, rec));
  recordBotEvent(home, null, "telegram_pair_code_issued", {
    expires_in_sec: Math.round(PAIRING_CODE_TTL_MS / 1000),
  });
  return rec;
}

/** 读当前待用的配对码（没有或过期返回 null；过期码不删除，只当不存在）。 */
export function readPendingPairingCode(home: string, now: number = Date.now()): PendingPairingCode | null {
  try {
    const raw = readFileSync(join(resolveNyraHome(home), TELEGRAM_PAIRING_FILE), "utf-8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const rec = parsed as PendingPairingCode;
    if (typeof rec.code !== "string" || typeof rec.expiresAt !== "number") return null;
    if (rec.expiresAt <= now) return null;
    return rec;
  } catch {
    return null;
  }
}

/** 作废当前配对码（发新码时由 issue 覆盖；CLI 显式撤销时调这个）。 */
export function revokePairingCode(home: string): void {
  try {
    withPairingLock(home, () => revokePairingCodeLocked(home));
  } catch { /* 账本写失败不破坏流程：旧码过期即失效 */ }
}

function revokePairingCodeLocked(home: string): void {
  atomicWriteJson(home, TELEGRAM_PAIRING_FILE, { code: "", createdAt: 0, expiresAt: 0, failures: {} });
}

/**
 * 绑定一个 chat（配对成功或 CLI 放行共用这个入口）。同 chat 重复绑定
 * 只更新角色与来源，不重复记。返回绑定后的条目。
 */
export function bindTelegramChat(
  home: string,
  chatId: string,
  role: AllowlistRole,
  source: AllowlistSource,
  pairedBy: string,
  now: number = Date.now(),
): AllowlistEntry {
  return withPairingLock(home, () => bindTelegramChatLocked(home, chatId, role, source, pairedBy, now));
}

function bindTelegramChatLocked(
  home: string,
  chatId: string,
  role: AllowlistRole,
  source: AllowlistSource,
  pairedBy: string,
  now: number,
): AllowlistEntry {
  const store = loadTelegramAllowlist(home);
  const existing = store.chats.find((c) => c.chatId === chatId);
  if (existing) {
    existing.role = role;
    existing.source = source;
    existing.pairedAt = now;
    existing.pairedBy = pairedBy;
    atomicWriteJson(home, TELEGRAM_ALLOWLIST_FILE, store);
    return existing;
  }
  const entry: AllowlistEntry = { chatId, role, source, pairedAt: now, pairedBy };
  store.chats.push(entry);
  atomicWriteJson(home, TELEGRAM_ALLOWLIST_FILE, store);
  return entry;
}

/** 解绑一个 chat；原来没绑返回 false。 */
export function unbindTelegramChat(home: string, chatId: string): boolean {
  const removed = withPairingLock(home, () => {
    const store = loadTelegramAllowlist(home);
    const idx = store.chats.findIndex((c) => c.chatId === chatId);
    if (idx < 0) return false;
    store.chats.splice(idx, 1);
    atomicWriteJson(home, TELEGRAM_ALLOWLIST_FILE, store);
    return true;
  });
  if (removed) recordBotEvent(home, null, "telegram_unbound", { chat_id: chatId });
  return removed;
}

/**
 * 这个 chat 有没有绑定的 owner 角色（第一个配对的 owner 判定用）。
 * 第 51 批：群绑定封顶 member（见 telegramRoleFor），群 chat（负数 id）
 * 绑了 owner 也不算数、不挡第一个私聊配对成为 owner。
 */
export function hasBoundOwner(home: string): boolean {
  return loadTelegramAllowlist(home).chats.some((c) => c.role === "owner" && !c.chatId.startsWith("-"));
}

/**
 * 消费一个配对码：私聊里发来的正文与待用码一致（去首尾空白、不分大小
 * 写）就绑定。第一个绑定的 chat 在没配 bot.owner 且账本里还没有 owner
 * 时成为 owner，否则是 member。成功时码作废、记 telegram_paired 事件；
 * 失败返回原因（no-code / expired / mismatch），不绑定。
 */
export function consumePairingCode(
  home: string,
  text: string,
  chatId: string,
  senderId: string,
  policy: BotPolicy,
  now: number = Date.now(),
): { ok: true; role: AllowlistRole } | { ok: false; reason: "no-code" | "expired" | "mismatch" } {
  // 第 45 批：锁内 CAS——读码、比对、失败计数、绑定、作废同临界区，
  // 并发双消费只有一个绑上，猜码计数不被并行稀释。
  const outcome = withPairingLock(home, (): { ok: true; role: AllowlistRole } | { ok: false; reason: "no-code" | "expired" | "mismatch" } => {
    const pending = readPendingPairingCode(home, now);
    if (!pending) {
      // 区分“从来没发过码”和“码过期了”：调用方给过期一个更准的提示。
      try {
        const raw = readFileSync(join(resolveNyraHome(home), TELEGRAM_PAIRING_FILE), "utf-8");
        const parsed = JSON.parse(raw) as unknown;
        if (
          parsed &&
          typeof parsed === "object" &&
          typeof (parsed as PendingPairingCode).code === "string" &&
          (parsed as PendingPairingCode).code !== "" &&
          typeof (parsed as PendingPairingCode).expiresAt === "number" &&
          (parsed as PendingPairingCode).expiresAt <= now
        ) {
          return { ok: false, reason: "expired" };
        }
      } catch { /* 读不到就按 no-code 处理 */ }
      return { ok: false, reason: "no-code" };
    }
    const normalized = text.trim().toUpperCase();
    if (normalized !== pending.code) {
      // 只记像码的猜测：普通聊天文本不计数、不作废码。
      const looksLikeCode = normalized.length === PAIRING_CODE_LENGTH &&
        [...normalized].every((c) => PAIRING_CODE_ALPHABET.includes(c));
      if (looksLikeCode) {
        const key = `${chatId}:${senderId}`;
        const failures = { ...(pending.failures ?? {}) };
        failures[key] = (failures[key] ?? 0) + 1;
        if (failures[key] >= MAX_PAIRING_FAILURES) {
          revokePairingCodeLocked(home); // 猜满 5 次整码作废，须重新发码
        } else {
          atomicWriteJson(home, TELEGRAM_PAIRING_FILE, { ...pending, failures });
        }
      }
      return { ok: false, reason: "mismatch" };
    }
    // 第 51 批：policy.owner 写了别的渠道（discord:…）不挡 Telegram
    // 第一个配对成为机主；裸 id / telegram: 前缀才算已配 Telegram 机主。
    const role: AllowlistRole =
      ownerIdForChannel(policy, "telegram") === null && !hasBoundOwner(home) ? "owner" : "member";
    bindTelegramChatLocked(home, chatId, role, "pair", senderId, now);
    revokePairingCodeLocked(home);
    return { ok: true, role };
  });
  if (outcome.ok) recordBotEvent(home, null, "telegram_paired", { chat_id: chatId, role: outcome.role });
  return outcome;
}

/**
 * 这个 chat 允不允许用 Bot（Telegram 入口的门）：账本里绑了这个 chat，
 * 或发信人在 config 的 owner/admins/members 里。非 Telegram 渠道不走
 * 这道门，调用方只在 telegram 时调。
 */
export function isTelegramChatAllowed(
  home: string,
  chatId: string,
  senderId: string,
  policy: BotPolicy,
): boolean {
  // 第 51 批：policy 按 telegram 渠道匹配（裸 id / telegram:id 才算，
  // 别渠道的复合键不放行 Telegram 消息）。
  if (policyRoleFor("telegram", senderId, policy) !== "guest") return true;
  return loadTelegramAllowlist(home).chats.some((c) => c.chatId === chatId);
}

/**
 * 这条消息的角色（动态层）：config 的 owner/admins/members 优先（按
 * 发信人 id、telegram 渠道匹配），再看账本里这个 chat 绑的角色，都没
 * 有是 guest。第 51 批：账本绑定只对私聊（chatId === senderId）给
 * owner/admin；群聊里账本角色封顶 member——群被放行（哪怕 CLI 给群绑
 * 了 owner）不等于群里任何人都是机主，群里没配 config 角色的人最多
 * 是 member。
 */
export function telegramRoleFor(
  home: string,
  chatId: string,
  senderId: string,
  policy: BotPolicy,
): BotRole {
  const configRole = policyRoleFor("telegram", senderId, policy);
  if (configRole !== "guest") return configRole;
  const bound = loadTelegramAllowlist(home).chats.find((c) => c.chatId === chatId);
  if (!bound) return "guest";
  if (chatId !== senderId) return "member";
  return bound.role;
}

/**
 * 审批人档位（动态层）：config 的 owner/admin，或私聊里绑了 owner/admin
 * 角色的 chat（私聊里 chatId 即 senderId）。群聊不认账本角色——群被放
 * 行不等于群里任何人都能批，群里批只能走 config 的 owner/admins。
 * 返回档位供授权绑定记 grantedBy 角色（第 51 批）；不能批返回 null。
 */
export function telegramApproverRole(
  home: string,
  senderId: string,
  chatId: string,
  policy: BotPolicy,
): "owner" | "admin" | null {
  const configRole = policyRoleFor("telegram", senderId, policy);
  if (configRole === "owner" || configRole === "admin") return configRole;
  if (chatId !== senderId) return null;
  const bound = loadTelegramAllowlist(home).chats.find((c) => c.chatId === chatId);
  return bound?.role === "owner" || bound?.role === "admin" ? bound.role : null;
}

export function telegramCanApprove(
  home: string,
  senderId: string,
  chatId: string,
  policy: BotPolicy,
): boolean {
  return telegramApproverRole(home, senderId, chatId, policy) !== null;
}

/**
 * 生效的 owner（notifier 用）：config 的 Telegram 机主优先（裸 id 或
 * telegram:id，剥前缀），否则取账本里绑定的 owner 私聊 chat（群绑定
 * 封顶 member，不算机主）。
 */
export function effectiveTelegramOwner(home: string, policy: BotPolicy): string | null {
  const configOwner = ownerIdForChannel(policy, "telegram");
  if (configOwner !== null) return configOwner;
  return loadTelegramAllowlist(home).chats.find((c) => c.role === "owner" && !c.chatId.startsWith("-"))?.chatId ?? null;
}
