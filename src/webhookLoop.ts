// src/webhookLoop.ts — 第 128 批：webhook 重放账本与投递回查。
// 独立叶模块、网关动态载入：不进 cli/gateway 静态图（静态图上限）。
// 重放账本与投递去重互补：无命中触发器时投递账本无记录，重投靠
// 本账本拦住（不重复触发工作流）；速率上限挡下的不记账可重试。
import { randomBytes } from "node:crypto";
import { renameRetryAsync } from "./leafLock.ts";
import { mkdir, open, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { copyCorruptIfUnchangedAsync, fileFingerprintAsync } from "./corruptBackup.ts";
import {
  loadDeliveriesAsync, loadEventTriggersAsync, eventTriggersPath, shortEventId,
  type DispatchEntry,
} from "./eventTriggers.ts";
import { nyraHome } from "./tasks.ts";
import { withFileLockAsync } from "./fileLock.ts";

export const WEBHOOK_SEEN_FILE = "webhook-seen.json";
const WEBHOOK_SEEN_KEEP = 1000;
const WEBHOOK_SEEN_TTL_MS = 24 * 60 * 60 * 1000;

interface WebhookSeenRecord { source: string; eventId: string; at: string; }

function webhookSeenPath(home: string): string {
  return join(nyraHome(home), WEBHOOK_SEEN_FILE);
}

async function loadWebhookSeenAsync(home: string): Promise<WebhookSeenRecord[]> {
  const p = webhookSeenPath(home);
  const fp = await fileFingerprintAsync(p);
  try {
    const raw = JSON.parse(await readFile(p, "utf-8")) as { seen?: unknown };
    if (!raw || !Array.isArray(raw.seen)) return [];
    return (raw.seen as WebhookSeenRecord[]).filter(
      (d) => d && typeof d.source === "string" && typeof d.eventId === "string" && typeof d.at === "string",
    );
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    // 与投递账本同口径：损坏备份后从空开始；派发去重仍挡住重复入队。
    try {
      const d = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
      await copyCorruptIfUnchangedAsync(p, `${p}.corrupt-${stamp}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp);
    } catch { /* ignore */ }
    return [];
  }
}

async function atomicWriteJsonAsync(path: string, data: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${process.pid}-${randomBytes(4).toString("hex")}`);
  const fh = await open(tmp, "w", 0o600);
  try {
    await fh.writeFile(JSON.stringify(data, null, 2), "utf-8");
    await fh.sync();
  } finally { await fh.close(); }
  try { await renameRetryAsync(tmp, path); } catch (err) { try { await rm(tmp, { force: true }); } catch { /* ignore */ } throw err; }
}

/** 该 webhook 事件是否已接受过（重放）：TTL 内的同来源同 id 算重放。 */
export async function isWebhookReplayAsync(home: string, source: string, eventId: string, nowMs = Date.now()): Promise<boolean> {
  const seen = await loadWebhookSeenAsync(home);
  return seen.some((d) => d.source === source && d.eventId === eventId
    && nowMs - Date.parse(d.at) < WEBHOOK_SEEN_TTL_MS);
}

/** 记一笔已接受的 webhook 事件（锁内读改写、TTL 清理、只留最近
 * WEBHOOK_SEEN_KEEP 条）。网关在派发后调用。 */
export async function recordWebhookSeenAsync(home: string, source: string, eventId: string, nowMs = Date.now()): Promise<void> {
  await withFileLockAsync(nyraHome(home), "event-triggers", async () => {
    const seen = (await loadWebhookSeenAsync(home))
      .filter((d) => nowMs - Date.parse(d.at) < WEBHOOK_SEEN_TTL_MS
        && !(d.source === source && d.eventId === eventId));
    seen.push({ source, eventId, at: new Date(nowMs).toISOString() });
    await atomicWriteJsonAsync(webhookSeenPath(home), { seen: seen.slice(-WEBHOOK_SEEN_KEEP) });
  }, { label: "事件触发器账本" });
}

export interface PublicDelivery {
  source: string;
  event_id: string;
  trigger_id: string;
  run_id: string;
  at: string;
}

/** 投递状态回查（供网关 GET /api/event-deliveries）：最近在前，event id
 * 长时只给指纹，不含任务提示词/payload。limit 钳 [1,200]。 */
export async function listEventDeliveriesPublicAsync(home: string, limit = 50): Promise<PublicDelivery[]> {
  const n = Math.min(200, Math.max(1, Math.floor(limit) || 50));
  const deliveries = await loadDeliveriesAsync(home);
  return deliveries.slice(-n).reverse().map((d) => ({
    source: d.source, event_id: shortEventId(d.eventId), trigger_id: d.triggerId, run_id: d.runId, at: d.at,
  }));
}

/** 某事件既有投递拼 duplicate skipped（重放响应与派发去重同形状）。 */
export async function duplicateSkipsForEventAsync(home: string, eventId: string): Promise<DispatchEntry[]> {
  const deliveries = (await loadDeliveriesAsync(home)).filter((d) => d.eventId === eventId);
  if (!deliveries.length) return [];
  let names = new Map<string, string>();
  try {
    names = new Map((await loadEventTriggersAsync(eventTriggersPath(home))).triggers.map((t) => [t.id, t.name]));
  } catch { /* 触发器表读不了时名字回退 id，不拦重放响应 */ }
  return deliveries.map((d) => ({
    triggerId: d.triggerId, triggerName: names.get(d.triggerId) ?? d.triggerId, runId: d.runId, reason: "duplicate",
  }));
}
