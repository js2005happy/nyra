// src/bot/delivery.ts — Deliver here：第 5 批（nanoMuse N11）。
//
// 一个开关：后台结果、待批卡片、提问送到哪个 chat。
//
//   - 用户在某个 chat 里发 /deliver-here，那个 chat 就成为投递目标；
//     再发 /deliver-here off 取消。只认 owner/admin（与审批白名单同一
//     道门：配对绑定的 owner 同样认，见 telegramPairing.ts）。
//   - 生效范围：notifier 的主动推送（任务结果、Heartbeat、watch）与
//     审批卡片（approvalBridge 的提示）。没设时各走各的默认目标：
//     notifier 走 config 的 target_chat_id，审批卡走发起的会话。
//   - 存储：`~/.nyra/bot-delivery.json`（0600），只记 chat id、渠道与
//     时间，不记消息内容。设/清都记一条 bot_deliver_here_set /
//     bot_deliver_here_cleared 事件。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveNyraHome } from "../memory.ts";
import { atomicWriteJson } from "./dedupAndQuota.ts";
import { recordBotEvent } from "./approvalBridge.ts";
import type { BotChannel } from "./types.ts";

export const BOT_DELIVERY_FILE = "bot-delivery.json";

export interface DeliveryTarget {
  chatId: string;
  channel: BotChannel;
  /** 设定时间（毫秒时间戳）。 */
  setAt: number;
  /** 谁设的（sender id）。 */
  setBy: string;
}

/** 读当前的投递目标（没设、损坏都返回 null）。 */
export function getDeliverHere(home: string): DeliveryTarget | null {
  try {
    const raw = readFileSync(join(resolveNyraHome(home), BOT_DELIVERY_FILE), "utf-8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const t = parsed as DeliveryTarget;
    if (typeof t.chatId !== "string" || !t.chatId) return null;
    if (t.channel !== "telegram" && t.channel !== "discord" && t.channel !== "slack" && t.channel !== "whatsapp") {
      return null;
    }
    return t;
  } catch {
    return null;
  }
}

/** 设投递目标（覆盖旧的）。 */
export function setDeliverHere(
  home: string,
  chatId: string,
  channel: BotChannel,
  setBy: string,
  now: number = Date.now(),
): DeliveryTarget {
  const target: DeliveryTarget = { chatId, channel, setAt: now, setBy };
  atomicWriteJson(home, BOT_DELIVERY_FILE, target);
  recordBotEvent(home, null, "bot_deliver_here_set", { chat_id: chatId, channel });
  return target;
}

/** 清投递目标；原来没设返回 false。 */
export function clearDeliverHere(home: string): boolean {
  const current = getDeliverHere(home);
  if (!current) return false;
  atomicWriteJson(home, BOT_DELIVERY_FILE, {});
  recordBotEvent(home, null, "bot_deliver_here_cleared", { channel: current.channel });
  return true;
}
