// tests/node/test-batch94-poller-internal-async.test.ts — 第 94 批子任务 D 守卫。
//
// 守护轮询器内部同步账本 IO 切 async：runProactivityCheck /
// checkDeviceOnlineTriggers 补 Async 双生，runDreamMetabolism、
// Gmail/日历/邮件轮询内部切已备 async 面；解码核共用、损坏口径与
// 文案逐字一致、同步版保留。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addExpectedReply, checkDeviceOnlineTriggersAsync, listExpectedReplies,
  listProactivityChecksAsync, runProactivityCheckAsync,
  saveProactivityConfig,
} from "../../src/proactivity.ts";
import {
  dispatchEventAsync, eventTriggersPath, gmailPollStatePath,
  loadGmailPollState, loadGmailPollStateAsync, pollCalendarTriggers,
  pollGmailTriggers, resetEventDispatchRateLimit, saveEventTriggers,
  saveGmailPollState, saveGmailPollStateAsync, validateEventTrigger,
} from "../../src/eventTriggers.ts";
import {
  calendarEventsPath, loadCalendarEvents, loadCalendarEventsAsync,
  saveCalendarEvents, saveCalendarEventsAsync,
} from "../../src/calendarEvents.ts";
import {
  loadMailInboxPollState, loadMailInboxPollStateAsync, loadMailInboxRuns,
  loadMailInboxRunsAsync, mailInboxPollStatePath, mailInboxRunsPath,
  pollMailInbox, saveMailInboxPollState, saveMailInboxPollStateAsync,
  saveMailInboxRunsAsync, saveMailInboxSettings,
} from "../../src/mailInbox.ts";
import { markDeviceSeen, readHubDevicesAsync, registerHubDevice } from "../../src/hub.ts";
import {
  addDreamTodo, analyzeHabitsAsync, dueDreamTodosAsync,
  listSuggestionCardsAsync, remindDueTodosAsync, saveSuggestionCardsAsync,
} from "../../src/dreamHabits.ts";
import { dreamRunsPath, readDreamState, runDreamMetabolism } from "../../src/dream.ts";
import type { GmailMessage, GmailTransport } from "../../src/connectors/gmail.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (home: string) => rmSync(home, { recursive: true, force: true });
const localDate = (y: number, m: number, d: number, hh: number, mm: number) =>
  new Date(y, m - 1, d, hh, mm, 0, 0);

test("batch94: 轮询器内部切 async 面（源码守卫）", () => {
  const et = readSrc("src/eventTriggers.ts");
  const gmailPoll = et.slice(et.indexOf("export async function pollGmailTriggers"));
  expect(gmailPoll).toContain("loadEventTriggersAsync");
  expect(gmailPoll).toContain("loadGmailPollStateAsync");
  expect(gmailPoll).toContain("saveGmailPollStateAsync");
  expect(gmailPoll).toContain("loadCalendarEventsAsync");
  expect(gmailPoll).toContain("dispatchEventAsync");
  expect(gmailPoll).not.toMatch(/\bloadEventTriggers\(/);
  expect(gmailPoll).not.toMatch(/\bloadGmailPollState\(/);
  expect(gmailPoll).not.toMatch(/\bsaveGmailPollState\(/);
  expect(gmailPoll).not.toMatch(/\bloadCalendarEvents\(/);
  expect(gmailPoll).not.toMatch(/\bdispatchEvent\(/);

  const mail = readSrc("src/mailInbox.ts");
  const mailPoll = mail.slice(mail.indexOf("export async function pollMailInbox"));
  for (const name of [
    "loadMailInboxSettingsAsync", "loadMailInboxPollStateAsync",
    "saveMailInboxPollStateAsync", "loadMailInboxRunsAsync",
    "saveMailInboxRunsAsync", "addTaskAsync", "appendEventAsync",
  ]) expect(mailPoll).toContain(name);
  expect(mailPoll).not.toMatch(/\bloadMailInboxSettings\(/);
  expect(mailPoll).not.toMatch(/\bloadMailInboxPollState\(/);
  expect(mailPoll).not.toMatch(/\bsaveMailInboxPollState\(/);
  expect(mailPoll).not.toMatch(/\bloadMailInboxRuns\(/);
  expect(mailPoll).not.toMatch(/\bsaveMailInboxRuns\(/);
  expect(mailPoll).not.toMatch(/\baddTask\(/);

  const dream = readSrc("src/dream.ts");
  const metabolism = dream.slice(dream.indexOf("export async function runDreamMetabolism"));
  for (const name of [
    "loadConfigAsync", "readDreamStateAsync", "statAsync",
    "analyzeHabitsAsync", "saveHabitsAsync", "buildSuggestionCardsAsync",
    "saveSuggestionCardsAsync", "remindDueTodosAsync",
    "writeDreamStateAsync", "appendDreamRunAsync",
  ]) expect(metabolism).toContain(name);
  expect(metabolism).not.toMatch(/\bloadConfig\(/);
  expect(metabolism).not.toMatch(/\breadDreamState\(/);
  expect(metabolism).not.toMatch(/\bstatSync\(/);

  const cli = readSrc("src/cli.ts");
  expect(cli).toContain("runProactivityCheckAsync");
  expect(cli).toContain("checkDeviceOnlineTriggersAsync");
  expect(cli).not.toMatch(/\brunProactivityCheck\(/);
  expect(cli).not.toMatch(/\bcheckDeviceOnlineTriggers\(/);
});

test("batch94: 日历账本 Async 等价（不存在/形状无效回空、损坏备份回空）", async () => {
  const home = tmpHome("nyra-b94-cal-");
  try {
    expect(await loadCalendarEventsAsync(home)).toEqual([]);
    const ev = {
      id: "e1", title: "周会", start: "2026-12-10T07:00:00.000Z",
      end: null, source: "manual" as const, createdAt: "2026-12-09T00:00:00.000Z",
    };
    await saveCalendarEventsAsync(home, [ev, { ...ev, id: "bad", start: "不是时间" }]);
    expect(await loadCalendarEventsAsync(home)).toEqual([ev]);
    expect(loadCalendarEvents(home)).toEqual([ev]);
    // 形状无效：回空且不备份（与同步版同口径）。
    writeFileSync(calendarEventsPath(home), JSON.stringify({ version: 2, events: [] }), "utf-8");
    expect(await loadCalendarEventsAsync(home)).toEqual([]);
    expect(readdirSync(join(calendarEventsPath(home), "..")).some((f) => f.includes(".corrupt-"))).toBe(false);
    // 损坏 JSON：备份后回空。
    writeFileSync(calendarEventsPath(home), "{bad", "utf-8");
    expect(await loadCalendarEventsAsync(home)).toEqual([]);
    expect(readdirSync(join(calendarEventsPath(home), "..")).some((f) => f.includes(".corrupt-"))).toBe(true);
    saveCalendarEvents(home, [ev]);
    expect(await loadCalendarEventsAsync(home)).toEqual([ev]);
  } finally { cleanup(home); }
});

test("batch94: Gmail/邮件轮询状态 Async 合并只进不退 + 损坏备份回空", async () => {
  const home = tmpHome("nyra-b94-pollstate-");
  try {
    expect(await loadGmailPollStateAsync(home)).toEqual({ lastPollAt: null, seenIds: [] });
    saveGmailPollState(home, { lastPollAt: "2026-12-09T12:00:00.000Z", seenIds: ["a"] });
    await saveGmailPollStateAsync(home, { lastPollAt: "2026-12-09T11:00:00.000Z", seenIds: ["b"] });
    expect(await loadGmailPollStateAsync(home))
      .toEqual({ lastPollAt: "2026-12-09T12:00:00.000Z", seenIds: ["a", "b"] });
    expect(loadGmailPollState(home).seenIds).toEqual(["a", "b"]);
    writeFileSync(gmailPollStatePath(home), "{bad", "utf-8");
    expect(await loadGmailPollStateAsync(home)).toEqual({ lastPollAt: null, seenIds: [] });
    expect(readdirSync(join(gmailPollStatePath(home), "..")).some((f) => f.includes(".corrupt-"))).toBe(true);

    saveMailInboxPollState(home, { lastPollAt: "2026-12-09T12:00:00.000Z", seenIds: ["x"] });
    await saveMailInboxPollStateAsync(home, { lastPollAt: "2026-12-09T13:00:00.000Z", seenIds: ["y", 1 as unknown as string] });
    expect(await loadMailInboxPollStateAsync(home))
      .toEqual({ lastPollAt: "2026-12-09T13:00:00.000Z", seenIds: ["x", "y"] });
    expect(loadMailInboxPollState(home).seenIds).toEqual(["x", "y"]);
    writeFileSync(mailInboxPollStatePath(home), "{bad", "utf-8");
    expect(await loadMailInboxPollStateAsync(home)).toEqual({ lastPollAt: null, seenIds: [] });
  } finally { cleanup(home); }
});

test("batch94: 邮件入队账本 Async 往返 + 损坏备份回空", async () => {
  const home = tmpHome("nyra-b94-mailruns-");
  try {
    expect(await loadMailInboxRunsAsync(home)).toEqual([]);
    await saveMailInboxRunsAsync(home, [{
      messageId: "m1", threadId: "t1", from: "boss@company.com",
      subject: "报价", runId: "r1", at: "2026-12-09T12:00:00.000Z", replied: false,
    }]);
    expect((await loadMailInboxRunsAsync(home)).length).toBe(1);
    expect(loadMailInboxRuns(home)[0]?.messageId).toBe("m1");
    writeFileSync(mailInboxRunsPath(home), "{bad", "utf-8");
    expect(await loadMailInboxRunsAsync(home)).toEqual([]);
    expect(readdirSync(home).some((f) => f.includes(".corrupt-"))).toBe(true);
  } finally { cleanup(home); }
});

test("batch94: runProactivityCheckAsync 到期提醒一次 + 静默/关档文案一致", async () => {
  const home = tmpHome("nyra-b94-proact-");
  try {
    const item = addExpectedReply(home, {
      who: "供应商", what: "发报价", dueAt: localDate(2026, 12, 9, 11, 0).getTime(),
    });
    const due = await runProactivityCheckAsync(home, {
      now: localDate(2026, 12, 9, 12, 0).getTime(),
      nowDate: localDate(2026, 12, 9, 12, 0),
    });
    expect(due.nudges).toEqual(["供应商的发报价来了吗？"]);
    expect(listExpectedReplies(home).find((x) => x.id === item.id)?.status).toBe("asked");
    const again = await runProactivityCheckAsync(home, {
      now: localDate(2026, 12, 9, 13, 0).getTime(),
      nowDate: localDate(2026, 12, 9, 13, 0),
    });
    expect(again.nudges).toEqual([]);
    expect(again.quietLine).toBe("[quiet] 没什么要提醒的");
    expect((await listProactivityChecksAsync(home)).length).toBe(2);
    const quiet = await runProactivityCheckAsync(home, {
      now: localDate(2026, 12, 9, 23, 30).getTime(),
      nowDate: localDate(2026, 12, 9, 23, 30),
    });
    expect(quiet.quietLine).toBe("[quiet] 静默时段，不打扰");
    saveProactivityConfig(home, { level: "off", quietStart: "22:00", quietEnd: "08:00" });
    const off = await runProactivityCheckAsync(home, {
      now: localDate(2026, 12, 9, 12, 0).getTime(),
      nowDate: localDate(2026, 12, 9, 12, 0),
    });
    expect(off.skipped).toBe("主动提醒已关（off）");
    expect(off.quietLine).toBe("[quiet] 主动提醒已关");
  } finally { cleanup(home); }
});

test("batch94: checkDeviceOnlineTriggersAsync 派发一次 + hub 损坏抛错文案一致", async () => {
  const home = tmpHome("nyra-b94-device-");
  const workdir = tmpHome("nyra-b94-wd-");
  try {
    resetEventDispatchRateLimit();
    saveEventTriggers({
      triggers: [validateEventTrigger({
        name: "设备上线提醒", source: "device", event: "device.online",
        task: "设备上线了", mode: "readonly", enabled: true, workdir, max_turns: 5,
      })],
    }, eventTriggersPath(home));
    const device = registerHubDevice(home, { name: "家里电脑", kind: "computer" });
    expect((await checkDeviceOnlineTriggersAsync(home)).dispatched.length).toBe(0);
    markDeviceSeen(home, device.id);
    const first = await checkDeviceOnlineTriggersAsync(home);
    expect(first.checked).toBe(1);
    expect(first.dispatched.length).toBe(1);
    expect(first.dispatched[0]?.deviceId).toBe(device.id);
    const second = await checkDeviceOnlineTriggersAsync(home);
    expect(second.dispatched.length).toBe(0);
    expect(second.skipped).toBe(1);
    // hub 注册表损坏：备份后抛错，不当空账。
    writeFileSync(join(home, ".nyra", "hub-devices.json"), "{bad", "utf-8");
    await expect(readHubDevicesAsync(home)).rejects.toThrow("Hub 账本损坏（");
    expect(readdirSync(join(home, ".nyra")).some((f) => f.includes("hub-devices.json.corrupt-"))).toBe(true);
  } finally { cleanup(home); cleanup(workdir); }
});

test("batch94: dispatchEventAsync 幂等 duplicate", async () => {
  const home = tmpHome("nyra-b94-dispatch-");
  const workdir = tmpHome("nyra-b94-wd-");
  try {
    resetEventDispatchRateLimit();
    saveEventTriggers({
      triggers: [validateEventTrigger({
        name: "设备上线提醒", source: "device", event: "device.online",
        task: "设备上线了", mode: "readonly", enabled: true, workdir, max_turns: 5,
      })],
    }, eventTriggersPath(home));
    const event = {
      source: "device" as const, eventType: "device.online",
      eventId: "device-online:dev-1:2026-12-09T12:00",
      receivedAt: new Date().toISOString(), actor: "家里电脑",
      summary: "设备上线：家里电脑（computer）",
      payload: { device_id: "dev-1" }, auth: "none",
    };
    const first = await dispatchEventAsync(event, { home });
    expect(first.dispatched.length).toBe(1);
    const second = await dispatchEventAsync(event, { home });
    expect(second.dispatched.length).toBe(0);
    expect(second.skipped[0]?.reason).toBe("duplicate");
    expect(second.skipped[0]?.runId).toBe(first.dispatched[0]?.runId);
  } finally { cleanup(home); cleanup(workdir); }
});

test("batch94: Gmail/日历轮询走 async 账本派发", async () => {
  const home = tmpHome("nyra-b94-gmailpoll-");
  const workdir = tmpHome("nyra-b94-wd-");
  try {
    resetEventDispatchRateLimit();
    saveEventTriggers({
      triggers: [
        validateEventTrigger({
          name: "新邮件", source: "gmail", event: "gmail.new_mail",
          task: "处理新邮件 {{event.summary}}", mode: "readonly",
          enabled: true, workdir, max_turns: 5,
        }),
        validateEventTrigger({
          name: "会前提醒", source: "calendar", event: "calendar.meeting_soon",
          task: "会议将开始", mode: "readonly", enabled: true,
          workdir, max_turns: 5, lead_minutes: 15,
        }),
      ],
    }, eventTriggersPath(home));
    const msg: GmailMessage = {
      id: "m1", threadId: "t1", from: "boss@company.com", to: "me@example.com",
      subject: "报价", date: "2026-12-09T12:00:00Z", snippet: "请看", bodyText: "正文",
    };
    const transport: GmailTransport = {
      search: async () => ({ messages: [msg] }),
      get: async () => msg,
      send: async () => ({ id: "sent-1" }),
    } as unknown as GmailTransport;
    // 首轮建基线，第二轮新邮件派发（基线后换一封）。
    const base = await pollGmailTriggers(transport, { home, force: true });
    expect(base.skipped).toBe("first-run-baseline");
    const msg2 = { ...msg, id: "m2" };
    const transport2 = {
      ...transport,
      search: async () => ({ messages: [msg2] }),
      get: async () => msg2,
    } as unknown as GmailTransport;
    const polled = await pollGmailTriggers(transport2, { home, force: true });
    expect(polled.dispatched).toBe(1);
    expect((await loadGmailPollStateAsync(home)).seenIds).toContain("m2");

    const now = Date.now();
    await saveCalendarEventsAsync(home, [{
      id: "e1", title: "周会", start: new Date(now + 10 * 60_000).toISOString(),
      end: null, source: "manual", createdAt: new Date(now).toISOString(),
    }]);
    const cal = await pollCalendarTriggers({ home, now });
    expect(cal.checked).toBe(1);
    expect(cal.dispatched).toBe(1);
    const calAgain = await pollCalendarTriggers({ home, now });
    expect(calAgain.dispatched).toBe(0);
  } finally { cleanup(home); cleanup(workdir); }
});

test("batch94: 邮件轮询走 async 账本入队", async () => {
  const home = tmpHome("nyra-b94-mailpoll-");
  try {
    saveMailInboxSettings({
      enabled: true, allowlist: ["boss@company.com"], reply_results: true,
      mode: "auto", max_body_chars: 4000,
    }, home);
    const msg: GmailMessage = {
      id: "m1", threadId: "t1", from: "boss@company.com", to: "me@example.com",
      subject: "整理报价", date: "2026-12-09T12:00:00Z", snippet: "请看", bodyText: "把报价整理成表格",
    };
    const transport = {
      search: async () => ({ messages: [msg] }),
      get: async () => msg,
      send: async () => ({ id: "sent-1" }),
    } as unknown as GmailTransport;
    const base = await pollMailInbox(transport, { home, force: true });
    expect(base.skipped).toBe("first-run-baseline");
    const msg2 = { ...msg, id: "m2" };
    const transport2 = {
      search: async () => ({ messages: [msg2] }),
      get: async () => msg2,
      send: async () => ({ id: "sent-1" }),
    } as unknown as GmailTransport;
    const polled = await pollMailInbox(transport2, { home, force: true });
    expect(polled.enqueued).toBe(1);
    expect((await loadMailInboxRunsAsync(home))[0]?.messageId).toBe("m2");
    expect((await loadMailInboxPollStateAsync(home)).seenIds).toContain("m2");
  } finally { cleanup(home); }
});

test("batch94: dreamHabits Async 待办/卡片/习惯信号", async () => {
  const home = tmpHome("nyra-b94-habits-");
  try {
    const now = localDate(2026, 12, 9, 12, 0).getTime();
    addDreamTodo(home, { text: "交报告", dueAt: now - 60_000 });
    expect((await dueDreamTodosAsync(home, now)).length).toBe(1);
    const reminded = await remindDueTodosAsync(home, now);
    expect(reminded.length).toBe(1);
    expect((await dueDreamTodosAsync(home, now)).length).toBe(0);
    await saveSuggestionCardsAsync(home, [{
      id: "c1", title: "建议一", why: "因为", source: "habit:x",
      createdAt: new Date(now).toISOString(),
    }]);
    expect((await listSuggestionCardsAsync(home))[0]?.title).toBe("建议一");
    // 手机活动信号：3 个不同天同一小时段 → 一条习惯。
    const lines = [7, 8, 9].map((d) => JSON.stringify({
      time: localDate(2026, 12, d, 9, 30).toISOString(),
      action: "打开", app: "微信", result: "ok",
    }));
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "phone-activity.jsonl"), lines.join("\n") + "\n", "utf-8");
    const habits = await analyzeHabitsAsync(home, { now });
    expect(habits.length).toBe(1);
    expect(habits[0]?.app).toBe("微信");
    expect(habits[0]?.count).toBe(3);
  } finally { cleanup(home); }
});

test("batch94: runDreamMetabolism async 落盘状态与运行账本", async () => {
  const home = tmpHome("nyra-b94-dream-");
  try {
    const result = await runDreamMetabolism(home, { now: localDate(2026, 12, 9, 3, 0) });
    expect(result.ran).toBe(true);
    expect(readDreamState(home)?.last_run_ok).toBe(true);
    expect(existsSync(dreamRunsPath(home))).toBe(true);
    expect(readFileSync(dreamRunsPath(home), "utf-8").trim().split("\n").length).toBe(1);
    const again = await runDreamMetabolism(home, { now: localDate(2026, 12, 10, 3, 0) });
    expect(again.ran).toBe(true);
    expect(readFileSync(dreamRunsPath(home), "utf-8").trim().split("\n").length).toBe(2);
  } finally { cleanup(home); }
});
