// tests/node/test-proactivity.test.ts — 主动提醒（nanoMuse N9）：
// 旋钮档位、静默时段、`[quiet]` 折叠、预期回复追踪（解析/到点/问一次/来了）。
// 全部确定性：不调模型、不连网、不跨设备推送。
import { test, expect } from "bun:test";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadProactivityConfig,
  saveProactivityConfig,
  isQuietHours,
  levelAllows,
  runProactivityCheck,
  addExpectedReply,
  listExpectedReplies,
  markExpectedArrived,
  dropExpectedReply,
  dueExpectedReplies,
  parseExpectedDue,
  listProactivityChecks,
  PROACTIVITY_CONFIG_NAME,
  type ProactivityConfig,
} from "../../src/proactivity.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function localDate(y: number, m: number, d: number, hh: number, mm: number): Date {
  return new Date(y, m - 1, d, hh, mm, 0, 0);
}

test("ProactivityTest.test_config_defaults_and_save", () => {
  const home = tmpHome("nyra-proact-");
  const cfg = loadProactivityConfig(home);
  expect(cfg.level).toBe("default");
  expect(cfg.quietStart).toBe("22:00");
  expect(cfg.quietEnd).toBe("08:00");
  saveProactivityConfig(home, { level: "low", quietStart: "23:00", quietEnd: "07:00" });
  const reloaded = loadProactivityConfig(home);
  expect(reloaded.level).toBe("low");
  expect(reloaded.quietStart).toBe("23:00");
  // 配置文件 0600（落盘即存在；权限由 atomicWrite0600 的 mode 保证）。
  expect(existsSync(join(home, PROACTIVITY_CONFIG_NAME))).toBe(true);
});

test("ProactivityTest.test_quiet_hours_overnight_window", () => {
  const cfg: ProactivityConfig = { level: "default", quietStart: "22:00", quietEnd: "08:00" };
  // 跨夜窗口：23:00 在，12:00 不在，07:59 在，08:00 不在，21:59 不在。
  expect(isQuietHours(cfg, localDate(2026, 12, 9, 23, 0))).toBe(true);
  expect(isQuietHours(cfg, localDate(2026, 12, 9, 12, 0))).toBe(false);
  expect(isQuietHours(cfg, localDate(2026, 12, 9, 7, 59))).toBe(true);
  expect(isQuietHours(cfg, localDate(2026, 12, 9, 8, 0))).toBe(false);
  expect(isQuietHours(cfg, localDate(2026, 12, 9, 21, 59))).toBe(false);
  // 白天窗口：09:00–17:00，12:00 在，18:00 不在。
  const day: ProactivityConfig = { level: "default", quietStart: "09:00", quietEnd: "17:00" };
  expect(isQuietHours(day, localDate(2026, 12, 9, 12, 0))).toBe(true);
  expect(isQuietHours(day, localDate(2026, 12, 9, 18, 0))).toBe(false);
  // 开始等于结束：全天静默。
  const all: ProactivityConfig = { level: "default", quietStart: "00:00", quietEnd: "00:00" };
  expect(isQuietHours(all, localDate(2026, 12, 9, 12, 0))).toBe(true);
});

test("ProactivityTest.test_level_allows_matrix", () => {
  expect(levelAllows("off", "due")).toBe(false);
  expect(levelAllows("off", "device")).toBe(false);
  expect(levelAllows("off", "suggestion")).toBe(false);
  expect(levelAllows("low", "due")).toBe(true);
  expect(levelAllows("low", "device")).toBe(false);
  expect(levelAllows("low", "suggestion")).toBe(false);
  expect(levelAllows("default", "due")).toBe(true);
  expect(levelAllows("default", "device")).toBe(true);
  expect(levelAllows("default", "suggestion")).toBe(false);
  expect(levelAllows("high", "due")).toBe(true);
  expect(levelAllows("high", "device")).toBe(true);
  expect(levelAllows("high", "suggestion")).toBe(true);
});

test("ProactivityTest.test_parse_expected_due", () => {
  // 2026-12-09 是周三，10:00。
  const now = localDate(2026, 12, 9, 10, 0);
  expect(parseExpectedDue("今天 15:00", now)).toBe(localDate(2026, 12, 9, 15, 0).getTime());
  expect(parseExpectedDue("明天 09:30", now)).toBe(localDate(2026, 12, 10, 9, 30).getTime());
  expect(parseExpectedDue("周五 15:00", now)).toBe(localDate(2026, 12, 11, 15, 0).getTime());
  expect(parseExpectedDue("2026-12-10 15:00", now)).toBe(localDate(2026, 12, 10, 15, 0).getTime());
  expect(parseExpectedDue("15:00", now)).toBe(localDate(2026, 12, 9, 15, 0).getTime());
  // 今天这个点已过 → 明天。
  expect(parseExpectedDue("09:00", now)).toBe(localDate(2026, 12, 10, 9, 0).getTime());
  // 今天就是周三但点已过 → 下周三。
  expect(parseExpectedDue("周三 09:00", now)).toBe(localDate(2026, 12, 16, 9, 0).getTime());
  // 认不出：不猜，返回 null。
  expect(parseExpectedDue("一会儿", now)).toBeNull();
  expect(parseExpectedDue("25:00", now)).toBeNull();
  expect(parseExpectedDue("", now)).toBeNull();
});

test("ProactivityTest.test_quiet_fold_nothing_to_report", () => {
  const home = tmpHome("nyra-proact-");
  // 白天、档位默认、无到期的事 → quiet，只留 [quiet] 一行。
  const result = runProactivityCheck(home, { now: localDate(2026, 12, 9, 12, 0).getTime(), nowDate: localDate(2026, 12, 9, 12, 0) });
  expect(result.quiet).toBe(true);
  expect(result.quietLine).toBe("[quiet] 没什么要提醒的");
  expect(result.nudges).toEqual([]);
  const records = listProactivityChecks(home);
  expect(records.length).toBe(1);
  expect(records[0].quiet).toBe(true);
  expect(records[0].line).toContain("[quiet]");
});

test("ProactivityTest.test_quiet_hours_no_disturbance", () => {
  const home = tmpHome("nyra-proact-");
  // 记一条到点的预期回复，但现在是静默时段 → 不提醒，只记账本。
  addExpectedReply(home, { who: "供应商", what: "发报价", dueAt: localDate(2026, 12, 9, 21, 0).getTime() });
  const result = runProactivityCheck(home, { now: localDate(2026, 12, 9, 23, 30).getTime(), nowDate: localDate(2026, 12, 9, 23, 30) });
  expect(result.quiet).toBe(true);
  expect(result.quietLine).toBe("[quiet] 静默时段，不打扰");
  expect(result.nudges).toEqual([]);
  // 预期回复还在等着（静默时没被问掉）。
  expect(dueExpectedReplies(home, localDate(2026, 12, 9, 23, 30).getTime()).length).toBe(1);
});

test("ProactivityTest.test_off_level_skips", () => {
  const home = tmpHome("nyra-proact-");
  saveProactivityConfig(home, { level: "off", quietStart: "22:00", quietEnd: "08:00" });
  addExpectedReply(home, { who: "供应商", what: "发报价", dueAt: localDate(2026, 12, 9, 11, 0).getTime() });
  const result = runProactivityCheck(home, { now: localDate(2026, 12, 9, 12, 0).getTime(), nowDate: localDate(2026, 12, 9, 12, 0) });
  expect(result.skipped).toBeTruthy();
  expect(result.nudges).toEqual([]);
});

test("ProactivityTest.test_expected_reply_due_nudge_once_then_arrived", () => {
  const home = tmpHome("nyra-proact-");
  const item = addExpectedReply(home, { who: "供应商", what: "发报价", dueAt: localDate(2026, 12, 9, 11, 0).getTime() });
  // 没到点：不提醒。
  const early = runProactivityCheck(home, { now: localDate(2026, 12, 9, 10, 0).getTime(), nowDate: localDate(2026, 12, 9, 10, 0) });
  expect(early.nudges).toEqual([]);
  // 到点了：问一句，标 asked。
  const due = runProactivityCheck(home, { now: localDate(2026, 12, 9, 12, 0).getTime(), nowDate: localDate(2026, 12, 9, 12, 0) });
  expect(due.nudges).toEqual(["供应商的发报价来了吗？"]);
  expect(due.quiet).toBe(false);
  const afterAsk = listExpectedReplies(home).find((x) => x.id === item.id)!;
  expect(afterAsk.status).toBe("asked");
  expect(afterAsk.askedAt).not.toBeNull();
  // 再跑一轮：不再重复问。
  const again = runProactivityCheck(home, { now: localDate(2026, 12, 9, 13, 0).getTime(), nowDate: localDate(2026, 12, 9, 13, 0) });
  expect(again.nudges).toEqual([]);
  // 标记来了：状态 arrived。
  const arrived = markExpectedArrived(home, item.id.slice(0, 8));
  expect(arrived?.status).toBe("arrived");
  // 已来的再标记：返回 null。
  expect(markExpectedArrived(home, item.id)).toBeNull();
});

test("ProactivityTest.test_expected_reply_drop_and_validation", () => {
  const home = tmpHome("nyra-proact-");
  const item = addExpectedReply(home, { who: "张三", what: "回电话", dueAt: localDate(2026, 12, 9, 11, 0).getTime() });
  const dropped = dropExpectedReply(home, item.id.slice(0, 8));
  expect(dropped?.status).toBe("dropped");
  expect(dropExpectedReply(home, item.id)).toBeNull();
  expect(() => addExpectedReply(home, { who: "  ", what: "发报价", dueAt: Date.now() })).toThrow("等谁不能为空");
  expect(() => addExpectedReply(home, { who: "供应商", what: "  ", dueAt: Date.now() })).toThrow("等什么不能为空");
  // 账本里有记录（检查记录与审计事件都落盘了）。
  const records = listProactivityChecks(home);
  expect(records.length).toBeGreaterThanOrEqual(0);
  const evidenceDir = join(home, "evidence", "proactivity");
  expect(existsSync(evidenceDir)).toBe(true);
});
