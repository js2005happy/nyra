// src/calendarEvents.ts — 日历事件输入（第 6 批，会前提醒的输入端）。
//
// 诚实边界：Nyra 没有日历连接器，读不到用户的 Google/Outlook 日程，
// 也不假装能读到。会前提醒的事件只从这里来，二选一、都是用户自己的数据：
//   1. 手动加：`nyra calendar add --title … --start "2026-12-10 15:00"`；
//   2. 导入 .ics：`nyra calendar import <文件.ics>`（从 Google/Outlook
//      导出的日历文件；只认 VEVENT，支持 UTC（Z）、浮动时间（本地时间）
//      与 TZID（用 Intl 换算，认不出的时区跳过、不猜）。
// 全天事件（VALUE=DATE）不参与会前提醒（没有“开始前 N 分钟”可言），
// 导入时计入 skippedAllDay。事件存在 ~/.nyra/event-sources/calendar.json
// （0600，原子写），与 Gmail 轮询的状态文件同目录。
import { randomBytes } from "node:crypto";
import { renameRetrySync, renameRetryAsync } from "./leafLock.ts";
import { copyCorruptIfUnchangedAsync, copyCorruptIfUnchangedSync, fileFingerprintAsync, fileFingerprintSync } from "./corruptBackup.ts";
import {
  closeSync, existsSync, fsyncSync, mkdirSync, openSync,
  readFileSync, writeSync,
} from "node:fs";
import {
  mkdir as mkdirAsync, open as openAsync,
  readFile as readFileAsync, rm as rmAsync,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { nyraHome } from "./tasks.ts";

export const CALENDAR_EVENTS_FILE = join("event-sources", "calendar.json");
/** 日历事件上限：超过时先清 7 天前的旧事件，再清最早的。 */
export const MAX_CALENDAR_EVENTS = 500;

export type CalendarEventSource = "manual" | "ics";

export interface CalendarEvent {
  id: string;
  /** .ics 里的 UID（去重用；手动加的没有）。 */
  uid?: string;
  title: string;
  /** 开始时间 ISO（含时区信息，已换算成绝对时间）。 */
  start: string;
  /** 结束时间 ISO（没有就是 null）。 */
  end: string | null;
  location?: string;
  source: CalendarEventSource;
  createdAt: string;
}

export interface CalendarEventsData {
  version: 1;
  events: CalendarEvent[];
}

export function calendarEventsPath(home: string): string {
  return join(nyraHome(home), CALENDAR_EVENTS_FILE);
}

function backupCorrupt(path: string, fp: string): void {
  try {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    copyCorruptIfUnchangedSync(path, `${path}.corrupt-${stamp}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp);
  } catch { /* ignore */ }
}

function atomicWriteJson0600(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${process.pid}-${randomBytes(4).toString("hex")}`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(data, null, 2), null, "utf-8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameRetrySync(tmp, path);
}

async function backupCorruptAsync(path: string, fp: string): Promise<void> {
  try {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    await copyCorruptIfUnchangedAsync(path, `${path}.corrupt-${stamp}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp);
  } catch { /* ignore */ }
}

async function atomicWriteJson0600Async(path: string, data: unknown): Promise<void> {
  await mkdirAsync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${process.pid}-${randomBytes(4).toString("hex")}`);
  const fh = await openAsync(tmp, "w", 0o600);
  try {
    await fh.writeFile(JSON.stringify(data, null, 2), "utf-8");
    await fh.sync();
  } finally {
    await fh.close();
  }
  try { await renameRetryAsync(tmp, path); } catch (err) { try { await rmAsync(tmp, { force: true }); } catch { /* ignore */ } throw err; }
}

/** 日历账本解码核（第 94 批抽出，sync/async 共用）：版本/形状不对回空、
 * 逐条过滤无效事件，口径与同步版逐字一致（顶层 null 时抛错走损坏备份）。 */
function decodeCalendarEvents(raw: Partial<CalendarEventsData>): CalendarEvent[] {
  if (raw.version !== 1 || !Array.isArray(raw.events)) return [];
  return raw.events.filter((e): e is CalendarEvent =>
    !!e && typeof e.id === "string" && typeof e.title === "string"
    && typeof e.start === "string" && !Number.isNaN(Date.parse(e.start)));
}

export function loadCalendarEvents(home: string): CalendarEvent[] {
  const p = calendarEventsPath(home);
  if (!existsSync(p)) return [];
  const fp = fileFingerprintSync(p); // 111：诊断读前指纹，备份复检防误标好版
  try {
    return decodeCalendarEvents(JSON.parse(readFileSync(p, "utf-8")) as Partial<CalendarEventsData>);
  } catch {
    backupCorrupt(p, fp);
    return [];
  }
}

/** loadCalendarEvents 的 async 等价（第 94 批）：不存在回空、损坏备份后回空。 */
export async function loadCalendarEventsAsync(home: string): Promise<CalendarEvent[]> {
  const p = calendarEventsPath(home);
  const fp = await fileFingerprintAsync(p); // 111：诊断读前指纹，备份复检防误标好版
  try {
    return decodeCalendarEvents(JSON.parse(await readFileAsync(p, "utf-8")) as Partial<CalendarEventsData>);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    await backupCorruptAsync(p, fp);
    return [];
  }
}

function pruneEvents(events: CalendarEvent[], now = Date.now()): CalendarEvent[] {
  if (events.length <= MAX_CALENDAR_EVENTS) return events;
  const sorted = [...events].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const old = sorted.filter((e) => Date.parse(e.start) < now - 7 * 86_400_000);
  const keep = new Set(sorted.slice(old.length).map((e) => e.id));
  const pruned = events.filter((e) => keep.has(e.id));
  return pruned.slice(-MAX_CALENDAR_EVENTS);
}

export function saveCalendarEvents(home: string, events: CalendarEvent[]): void {
  atomicWriteJson0600(calendarEventsPath(home), { version: 1, events: pruneEvents(events) } as CalendarEventsData);
}

/** saveCalendarEvents 的 async 等价（第 94 批）：剪枝核共用、原子写走 promises。 */
export async function saveCalendarEventsAsync(home: string, events: CalendarEvent[]): Promise<void> {
  await atomicWriteJson0600Async(calendarEventsPath(home), { version: 1, events: pruneEvents(events) } as CalendarEventsData);
}

function newEventId(): string {
  return randomBytes(8).toString("hex");
}

/**
 * 开始时间的严格解析（只认这几种，认不出返回 null、调用方报错，不猜）：
 *   "2026-12-10 15:00" / "2026-12-10T15:00"（本地时间）
 *   "2026-12-10T15:00:00Z" / 带 +08:00 这类偏移的 ISO（按偏移算）
 * 秒可写可不写；日期必须是真实日期（2026-02-30 这种返回 null）。
 */
export function parseCalendarStart(text: string): number | null {
  const t = (text || "").trim();
  if (!t) return null;
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*(Z|[+-]\d{2}:?\d{2})?$/.exec(t);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, zone] = m as unknown as [string, string, string, string, string, string, string | undefined, string | undefined];
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = s ? Number(s) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  // 真实日期校验（2 月 30 日这类要拦住）。
  const probe = new Date(year, month - 1, day);
  if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== day) return null;
  if (!zone) {
    return new Date(year, month - 1, day, hour, minute, second).getTime();
  }
  if (zone === "Z") return Date.UTC(year, month - 1, day, hour, minute, second);
  const zm = /^([+-])(\d{2}):?(\d{2})$/.exec(zone);
  if (!zm) return null;
  const sign = zm[1] === "+" ? 1 : -1;
  const offsetMs = sign * (Number(zm[2]) * 60 + Number(zm[3])) * 60_000;
  return Date.UTC(year, month - 1, day, hour, minute, second) - offsetMs;
}

export function addCalendarEvent(
  home: string,
  input: { title: string; startMs: number; endMs?: number | null; location?: string; source?: CalendarEventSource; uid?: string },
): CalendarEvent {
  const title = (input.title ?? "").trim();
  if (!title || title.length > 200) throw new Error("会议标题不能为空且不超过 200 字符");
  if (!Number.isFinite(input.startMs)) throw new Error("开始时间无效");
  if (input.endMs !== undefined && input.endMs !== null) {
    if (!Number.isFinite(input.endMs) || input.endMs <= input.startMs) throw new Error("结束时间必须晚于开始时间");
  }
  const location = (input.location ?? "").trim();
  if (location.length > 200) throw new Error("地点不超过 200 字符");
  const events = loadCalendarEvents(home);
  const event: CalendarEvent = {
    id: newEventId(),
    ...(input.uid ? { uid: input.uid } : {}),
    title,
    start: new Date(input.startMs).toISOString(),
    end: input.endMs ? new Date(input.endMs).toISOString() : null,
    ...(location ? { location } : {}),
    source: input.source ?? "manual",
    createdAt: new Date().toISOString(),
  };
  events.push(event);
  saveCalendarEvents(home, events);
  return event;
}

/** 按 id 前缀删（与预期回复的 id 前缀同款做法）；找不到返回 null。 */
export function removeCalendarEvent(home: string, idPrefix: string): CalendarEvent | null {
  const events = loadCalendarEvents(home);
  const it = events.find((e) => e.id === idPrefix || e.id.startsWith(idPrefix));
  if (!it) return null;
  saveCalendarEvents(home, events.filter((e) => e.id !== it.id));
  return it;
}

/** 按开始时间排序；默认只列未来的（--all 才列全部）。 */
export function listCalendarEvents(home: string, opts?: { all?: boolean; now?: number }): CalendarEvent[] {
  const now = opts?.now ?? Date.now();
  const events = loadCalendarEvents(home).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  if (opts?.all) return events;
  return events.filter((e) => Date.parse(e.end ?? e.start) >= now);
}

// ---- .ics 导入 ----

export interface ParsedIcsEvent {
  uid: string | null;
  title: string;
  startMs: number;
  endMs: number | null;
  location: string | null;
}

export interface ParseIcsResult {
  events: ParsedIcsEvent[];
  /** 全天事件（VALUE=DATE）：不参与会前提醒，跳过。 */
  skippedAllDay: number;
  /** 解析失败（时间格式不对、时区认不出、缺 DTSTART/SUMMARY）：跳过。 */
  skippedInvalid: number;
}

function unescapeIcsText(s: string): string {
  return s.replace(/\\n/gi, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\\\/g, "\\");
}

/**
 * 把“某时区的一堵墙上时间”换算成 UTC 毫秒。用 Intl 量偏移：先按墙上
 * 时间当 UTC 猜一次，再量该时刻在目标时区的偏移、修正；两轮收敛
 * （跨夏令时边界也够用）。时区名无效返回 null（调用方跳过、不猜）。
 */
export function zonedTimeToUtc(
  y: number, mo: number, d: number, h: number, mi: number, s: number, timeZone: string,
): number | null {
  try {
    const dtf = new Intl.DateTimeFormat("en-US", {
      timeZone, hour12: false,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    const guessUtc = Date.UTC(y, mo - 1, d, h, mi, s);
    let utc = guessUtc;
    for (let i = 0; i < 2; i++) {
      const parts = dtf.formatToParts(new Date(utc));
      const get = (t: string): number => {
        const v = parts.find((p) => p.type === t)?.value;
        return v === undefined ? NaN : Number(v);
      };
      let hour = get("hour");
      if (hour === 24) hour = 0;
      const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), hour, get("minute"), get("second"));
      if (Number.isNaN(asUtc)) return null;
      // 按残差修正当前估计（不是从猜测值重算，否则第二轮会把修正抹掉）。
      utc = utc + (guessUtc - asUtc);
    }
    return utc;
  } catch {
    return null;
  }
}

function parseIcsDateTime(value: string, tzid: string | null): number | null {
  // 全天：YYYYMMDD（没有时间部分）。
  if (/^\d{8}$/.test(value)) return null;
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/.exec(value);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m as unknown as [string, string, string, string, string, string, string, string | undefined];
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  if (z === "Z") return Date.UTC(year, month - 1, day, hour, minute, second);
  if (tzid) return zonedTimeToUtc(year, month, day, hour, minute, second, tzid);
  // 浮动时间：按本地时间算。
  return new Date(year, month - 1, day, hour, minute, second).getTime();
}

/**
 * 解析 .ics 文本：只认 VEVENT 块里的 UID / SUMMARY / DTSTART / DTEND /
 * LOCATION。折行（下一行以空格或 Tab 开头）先展开；其余属性忽略。
 * 认不出时间、缺标题、缺开始时间的 VEVENT 跳过（计入 skippedInvalid）。
 */
export function parseIcs(text: string): ParseIcsResult {
  const unfolded = text.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "").split(/\r?\n/);
  const events: ParsedIcsEvent[] = [];
  let skippedAllDay = 0;
  let skippedInvalid = 0;
  let inEvent = false;
  let props: Record<string, { params: string; value: string }> = {};
  const flush = (): void => {
    if (!inEvent) return;
    inEvent = false;
    const summary = props["SUMMARY"]?.value;
    const dtstart = props["DTSTART"]?.value;
    if (!summary || !dtstart) {
      skippedInvalid += 1;
      props = {};
      return;
    }
    if (/^\d{8}$/.test(dtstart)) {
      skippedAllDay += 1;
      props = {};
      return;
    }
    const startMs = parseIcsDateTime(dtstart, props["DTSTART"]?.params.includes("TZID=") ? (props["DTSTART"].params.split("TZID=")[1]!.split(";")[0] ?? null) : null);
    if (startMs === null) {
      skippedInvalid += 1;
      props = {};
      return;
    }
    let endMs: number | null = null;
    if (props["DTEND"]?.value && !/^\d{8}$/.test(props["DTEND"].value)) {
      endMs = parseIcsDateTime(props["DTEND"].value, props["DTEND"]?.params.includes("TZID=") ? (props["DTEND"].params.split("TZID=")[1]!.split(";")[0] ?? null) : null);
    }
    events.push({
      uid: props["UID"]?.value?.trim() ? props["UID"].value.trim() : null,
      title: unescapeIcsText(summary).trim().slice(0, 200),
      startMs,
      endMs,
      location: props["LOCATION"]?.value ? unescapeIcsText(props["LOCATION"].value).trim().slice(0, 200) : null,
    });
    props = {};
  };
  for (const rawLine of unfolded) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line === "BEGIN:VEVENT") {
      inEvent = true;
      props = {};
      continue;
    }
    if (line === "END:VEVENT") {
      flush();
      continue;
    }
    if (!inEvent) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const nameParams = line.slice(0, colon);
    const semi = nameParams.indexOf(";");
    const name = (semi >= 0 ? nameParams.slice(0, semi) : nameParams).toUpperCase();
    const params = semi >= 0 ? nameParams.slice(semi + 1) : "";
    if (["UID", "SUMMARY", "DTSTART", "DTEND", "LOCATION"].includes(name)) {
      props[name] = { params, value: line.slice(colon + 1) };
    }
  }
  // 文件尾没闭合的 VEVENT 也算一个（容错）。
  flush();
  return { events, skippedAllDay, skippedInvalid };
}

/**
 * 导入 .ics：已在账本里的 UID 跳过（不重复导）；其余写入账本。
 * 返回导入/跳过计数（调用方打出来，不静默丢数据）。
 */
export function importIcsEvents(home: string, text: string): {
  imported: number;
  skippedAllDay: number;
  skippedInvalid: number;
  skippedDuplicate: number;
} {
  const parsed = parseIcs(text);
  const existing = loadCalendarEvents(home);
  const existingUids = new Set(existing.map((e) => e.uid).filter((u): u is string => !!u));
  let imported = 0;
  let skippedDuplicate = 0;
  for (const ev of parsed.events) {
    if (ev.uid && existingUids.has(ev.uid)) {
      skippedDuplicate += 1;
      continue;
    }
    const event: CalendarEvent = {
      id: newEventId(),
      ...(ev.uid ? { uid: ev.uid } : {}),
      title: ev.title,
      start: new Date(ev.startMs).toISOString(),
      end: ev.endMs ? new Date(ev.endMs).toISOString() : null,
      ...(ev.location ? { location: ev.location } : {}),
      source: "ics",
      createdAt: new Date().toISOString(),
    };
    existing.push(event);
    if (ev.uid) existingUids.add(ev.uid);
    imported += 1;
  }
  saveCalendarEvents(home, existing);
  return { imported, skippedAllDay: parsed.skippedAllDay, skippedInvalid: parsed.skippedInvalid, skippedDuplicate };
}
