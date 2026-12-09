// tests/node/test-calendar-triggers.test.ts — 会前提醒（第 6 批，nanoMuse N9）。
//
// 全部本地：不连日历、不调模型；派发用真实 addTask（临时 home + 临时工作目录）。
// 诚实边界：Nyra 没有日历连接器，事件只从手动加或 .ics 导入来。
import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addCalendarEvent,
  importIcsEvents,
  listCalendarEvents,
  parseCalendarStart,
  parseIcs,
  removeCalendarEvent,
  zonedTimeToUtc,
} from "../../src/calendarEvents.ts";
import {
  EventTriggerError,
  eventTriggersPath,
  pollCalendarTriggers,
  resetEventDispatchRateLimit,
  saveEventTriggers,
  validateEventTrigger,
} from "../../src/eventTriggers.ts";
import { RunStore } from "../../src/runs.ts";
import { listTasks } from "../../src/tasks.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function tmpWorkdir(): string {
  return mkdtempSync(join(tmpdir(), "nyra-cal-wd-"));
}

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0); // 2026-12-09 12:00 UTC（固定时间点，窗口数学可算）

function saveCalendarTrigger(home: string, leadMinutes?: number, enabled = true, task = "会议将开始：{{event.summary}}"): void {
  saveEventTriggers({
    triggers: [validateEventTrigger({
      name: "会前提醒", source: "calendar", event: "calendar.meeting_soon",
      task,
      mode: "readonly", enabled, workdir: tmpWorkdir(), max_turns: 5,
      ...(leadMinutes !== undefined ? { lead_minutes: leadMinutes } : {}),
    })],
  }, eventTriggersPath(home));
}

test("时间解析：本地时间、Z、时区偏移都认；不存在的日期与垃圾不认", () => {
  const local = parseCalendarStart("2026-12-10 15:00");
  expect(local).toBe(new Date(2026, 11, 10, 15, 0).getTime());
  expect(parseCalendarStart("2026-12-10T15:00:00Z")).toBe(Date.UTC(2026, 11, 10, 15, 0, 0));
  expect(parseCalendarStart("2026-12-10T15:00:00+08:00")).toBe(Date.UTC(2026, 11, 10, 7, 0, 0));
  expect(parseCalendarStart("2026-12-10 15:00:30")).toBe(new Date(2026, 11, 10, 15, 0, 30).getTime());
  expect(parseCalendarStart("2026-02-30 10:00")).toBe(null);
  expect(parseCalendarStart("2026-13-01 10:00")).toBe(null);
  expect(parseCalendarStart("明天三点")).toBe(null);
  expect(parseCalendarStart("")).toBe(null);
  expect(parseCalendarStart("2026-12-10")).toBe(null);
});

test("时区换算：上海 +8、纽约 -5（12 月无夏令时）；无效时区不猜", () => {
  expect(zonedTimeToUtc(2026, 12, 10, 15, 0, 0, "Asia/Shanghai")).toBe(Date.UTC(2026, 11, 10, 7, 0, 0));
  expect(zonedTimeToUtc(2026, 12, 10, 15, 0, 0, "America/New_York")).toBe(Date.UTC(2026, 11, 10, 20, 0, 0));
  expect(zonedTimeToUtc(2026, 12, 10, 15, 0, 0, "火星/奥林匹斯")).toBe(null);
});

const ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "UID:evt-utc@example.com",
  "DTSTART:20261210T150000Z",
  "DTEND:20261210T160000Z",
  "SUMMARY:周会",
  "LOCATION:会议室 A",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:evt-shanghai@example.com",
  "DTSTART;TZID=Asia/Shanghai:20261210T150000",
  "SUMMARY:上海的会",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:evt-floating@example.com",
  "DTSTART:20261210T150000",
  "SUMMARY:浮动时间会",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:evt-long@example.com",
  "DTSTART:20261210T150000Z",
  "SUMMARY:很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长",
  "  很长很长很长很长很长很长很长的标题",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:evt-allday@example.com",
  "DTSTART;VALUE=DATE:20261211",
  "SUMMARY:全天假",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:evt-bad@example.com",
  "DTSTART:20261340T250000Z",
  "SUMMARY:时间不对的会",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:evt-notitle@example.com",
  "DTSTART:20261210T150000Z",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

test(".ics 解析：Z / TZID / 浮动时间都认；折行展开；全天与坏数据跳过", () => {
  const r = parseIcs(ICS);
  expect(r.events.length).toBe(4);
  expect(r.skippedAllDay).toBe(1);
  expect(r.skippedInvalid).toBe(2);
  const utc = r.events.find((e) => e.uid === "evt-utc@example.com")!;
  expect(utc.startMs).toBe(Date.UTC(2026, 11, 10, 15, 0, 0));
  expect(utc.endMs).toBe(Date.UTC(2026, 11, 10, 16, 0, 0));
  expect(utc.title).toBe("周会");
  expect(utc.location).toBe("会议室 A");
  const sh = r.events.find((e) => e.uid === "evt-shanghai@example.com")!;
  expect(sh.startMs).toBe(Date.UTC(2026, 11, 10, 7, 0, 0));
  const fl = r.events.find((e) => e.uid === "evt-floating@example.com")!;
  expect(fl.startMs).toBe(new Date(2026, 11, 10, 15, 0, 0).getTime());
  const long = r.events.find((e) => e.uid === "evt-long@example.com")!;
  expect(long.title).toContain("很长");
  expect(long.title).not.toContain("\n");
});

test(".ics 导入：同一 UID 导两次只留一份", () => {
  const home = tmpHome("nyra-cal-");
  const first = importIcsEvents(home, ICS);
  expect(first.imported).toBe(4);
  expect(first.skippedAllDay).toBe(1);
  expect(first.skippedInvalid).toBe(2);
  expect(first.skippedDuplicate).toBe(0);
  const second = importIcsEvents(home, ICS);
  expect(second.imported).toBe(0);
  expect(second.skippedDuplicate).toBe(4);
  expect(listCalendarEvents(home, { all: true }).length).toBe(4);
});

test("手动加事件：校验标题/结束时间；列表按开始排序、默认只列未来；按 id 前缀删", () => {
  const home = tmpHome("nyra-cal-");
  expect(() => addCalendarEvent(home, { title: "", startMs: NOW + 60_000 })).toThrow("标题");
  expect(() => addCalendarEvent(home, { title: "会", startMs: NOW + 60_000, endMs: NOW })).toThrow("结束时间");
  const past = addCalendarEvent(home, { title: "过去的会", startMs: NOW - 3_600_000 });
  const later = addCalendarEvent(home, { title: "晚点的会", startMs: NOW + 3_600_000, location: "线上" });
  const sooner = addCalendarEvent(home, { title: "早点的会", startMs: NOW + 600_000 });
  const upcoming = listCalendarEvents(home, { now: NOW });
  expect(upcoming.map((e) => e.title)).toEqual(["早点的会", "晚点的会"]);
  expect(listCalendarEvents(home, { all: true, now: NOW }).length).toBe(3);
  const removed = removeCalendarEvent(home, later.id.slice(0, 6));
  expect(removed?.title).toBe("晚点的会");
  expect(removeCalendarEvent(home, "deadbeef")).toBe(null);
  expect(listCalendarEvents(home, { all: true }).map((e) => e.title)).toContain("过去的会");
  expect(past.id).toMatch(/^[0-9a-f]{16}$/);
});

test("触发器校验：日历只能用 calendar.meeting_soon；提前量 1–1440 分钟；非日历的 lead_minutes 不留", () => {
  expect(() => validateEventTrigger({ name: "a", source: "calendar", event: "gmail.new_mail", task: "t" })).toThrow(EventTriggerError);
  expect(() => validateEventTrigger({ name: "a", source: "calendar", event: "calendar.meeting_soon", task: "t", lead_minutes: 0 })).toThrow(EventTriggerError);
  expect(() => validateEventTrigger({ name: "a", source: "calendar", event: "calendar.meeting_soon", task: "t", lead_minutes: 1441 })).toThrow(EventTriggerError);
  expect(() => validateEventTrigger({ name: "a", source: "calendar", event: "calendar.meeting_soon", task: "t", lead_minutes: 7.5 })).toThrow(EventTriggerError);
  const t = validateEventTrigger({ name: "a", source: "calendar", event: "calendar.meeting_soon", task: "t", lead_minutes: 30 });
  expect(t.lead_minutes).toBe(30);
  const def = validateEventTrigger({ name: "a", source: "calendar", event: "calendar.meeting_soon", task: "t" });
  expect(def.lead_minutes).toBeUndefined();
  const web = validateEventTrigger({ name: "a", source: "webhook", event: "x", task: "t", lead_minutes: 30 });
  expect(web.lead_minutes).toBeUndefined();
});

test("轮询：窗口内（15 分钟）提醒、窗口外不提醒、已开始的不补", async () => {
  const home = tmpHome("nyra-cal-");
  resetEventDispatchRateLimit();
  saveCalendarTrigger(home);
  addCalendarEvent(home, { title: "10 分钟后的会", startMs: NOW + 10 * 60_000 });
  addCalendarEvent(home, { title: "20 分钟后的会", startMs: NOW + 20 * 60_000 });
  addCalendarEvent(home, { title: "已经开始的会", startMs: NOW - 60_000 });
  addCalendarEvent(home, { title: "正好 15 分钟后的会", startMs: NOW + 15 * 60_000 });
  const r = await pollCalendarTriggers({ home, now: NOW });
  expect(r.checked).toBe(4);
  expect(r.dispatched).toBe(2);
  expect(r.skipped).toBe(null);
  const tasks = listTasks(new RunStore(join(home, "tasks")));
  expect(tasks.length).toBe(2);
  expect(tasks.every((t) => t.status === "queued")).toBe(true);
});

test("轮询幂等：同一事件 + 同一提前量只提醒一次；改提前量会重新提醒", async () => {
  const home = tmpHome("nyra-cal-");
  resetEventDispatchRateLimit();
  saveCalendarTrigger(home, 15);
  addCalendarEvent(home, { title: "10 分钟后的会", startMs: NOW + 10 * 60_000 });
  const first = await pollCalendarTriggers({ home, now: NOW });
  expect(first.dispatched).toBe(1);
  const second = await pollCalendarTriggers({ home, now: NOW + 60_000 });
  expect(second.dispatched).toBe(0);
  // 提前量改成 30 分钟：事件 id 变了，重新提醒一次。
  saveCalendarTrigger(home, 30);
  const third = await pollCalendarTriggers({ home, now: NOW + 60_000 });
  expect(third.dispatched).toBe(1);
  expect(listTasks(new RunStore(join(home, "tasks"))).length).toBe(2);
});

test("轮询：没有启用的日历触发器时不扫；禁用的触发器不提醒", async () => {
  const home = tmpHome("nyra-cal-");
  addCalendarEvent(home, { title: "10 分钟后的会", startMs: NOW + 10 * 60_000 });
  const none = await pollCalendarTriggers({ home, now: NOW });
  expect(none).toEqual({ checked: 0, dispatched: 0, skipped: "no-enabled-calendar-trigger" });
  saveCalendarTrigger(home, 15, false);
  const disabled = await pollCalendarTriggers({ home, now: NOW });
  expect(disabled).toEqual({ checked: 0, dispatched: 0, skipped: "no-enabled-calendar-trigger" });
  expect(listTasks(new RunStore(join(home, "tasks")))).toEqual([]);
});

test("轮询派发的任务里带会议标题、开始时间与提前量", async () => {
  const home = tmpHome("nyra-cal-");
  resetEventDispatchRateLimit();
  saveCalendarTrigger(home, 15, true, "会议将开始：{{event.summary}}，数据 {{event.payload}}");
  addCalendarEvent(home, { title: "需求评审", startMs: NOW + 5 * 60_000, location: "3 楼" });
  const r = await pollCalendarTriggers({ home, now: NOW });
  expect(r.dispatched).toBe(1);
  const tasks = listTasks(new RunStore(join(home, "tasks")));
  const prompt = tasks[0]!.task;
  expect(prompt).toContain("需求评审");
  expect(prompt).toContain("lead_minutes");
  const events = new RunStore(join(home, "tasks")).readEvents(tasks[0]!.run_id);
  const ev = events.find((e) => e.type === "event_triggered") as Record<string, unknown> | undefined;
  expect(ev).toBeDefined();
  expect(ev!.event_type).toBe("calendar.meeting_soon");
});
