// tests/node/test-dream-habits.test.ts — Dream 习惯识别、建议卡片、待办（Poki P7）：
// 习惯（同一 App + 动作、同一小时段、14 天内 ≥3 天）、建议卡片（只建议不执行）、
// 待办（记/到点/提醒一次/办完）。只用运行记录与活动账本：
// 本测试只放这两样输入——没有任何屏幕数据也能识别出习惯（不依赖屏幕观察）。
import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  analyzeHabits,
  buildSuggestionCards,
  addDreamTodo,
  listDreamTodos,
  completeDreamTodo,
  dueDreamTodos,
  remindDueTodos,
  listSuggestionCards,
  saveSuggestionCards,
  readHabits,
  saveHabits,
  HABIT_WINDOW_DAYS,
  HABIT_MIN_DAYS,
} from "../../src/dreamHabits.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeActivity(home: string, lines: { time: string; action: string; app: string; result?: string }[]): void {
  const path = join(home, "phone-activity.jsonl");
  writeFileSync(path, lines.map((l) => JSON.stringify({ result: "ok", ...l }) + "\n").join(""), { mode: 0o600 });
}

function appendActivity(home: string, line: { time: string; action: string; app: string; result?: string }): void {
  appendFileSync(join(home, "phone-activity.jsonl"), JSON.stringify({ result: "ok", ...line }) + "\n", { mode: 0o600 });
}

/** 2026-12-05 至 2026-12-09，每天 09:15 微信发消息（5 次 / 5 天，同一小时段）。 */
function fiveDaysOfWechat(): { time: string; action: string; app: string }[] {
  return [5, 6, 7, 8, 9].map((d) => ({
    time: new Date(2026, 11, d, 9, 15, 0).toISOString(),
    action: "发消息",
    app: "微信",
  }));
}

test("DreamHabitsTest.test_habit_from_activity_ledger", () => {
  const home = tmpHome("nyra-habits-");
  writeActivity(home, fiveDaysOfWechat());
  const habits = analyzeHabits(home, { now: new Date(2026, 11, 9, 12, 0).getTime() });
  expect(habits.length).toBe(1);
  const h = habits[0];
  expect(h.kind).toBe("phone");
  expect(h.app).toBe("微信");
  expect(h.action).toBe("发消息");
  expect(h.hourBucket).toBe(9);
  expect(h.count).toBe(5);
  expect(h.days).toBe(5);
});

test("DreamHabitsTest.test_habit_needs_three_distinct_days", () => {
  const home = tmpHome("nyra-habits-");
  // 同一天 5 次也不算习惯（要 ≥3 个不同天）。
  writeActivity(home, [5, 5, 5, 5, 5].map((d, i) => ({
    time: new Date(2026, 11, d, 9, 10 + i, 0).toISOString(),
    action: "发消息",
    app: "微信",
  })));
  expect(analyzeHabits(home, { now: new Date(2026, 11, 9, 12, 0).getTime() }).length).toBe(0);
  // 2 天也不够。
  const home2 = tmpHome("nyra-habits-");
  writeActivity(home2, [8, 9].map((d) => ({
    time: new Date(2026, 11, d, 9, 15, 0).toISOString(),
    action: "发消息",
    app: "微信",
  })));
  expect(analyzeHabits(home2, { now: new Date(2026, 11, 9, 12, 0).getTime() }).length).toBe(0);
});

test("DreamHabitsTest.test_habit_hour_bucket_and_window", () => {
  const home = tmpHome("nyra-habits-");
  // 同一动作但小时段不同（09:xx 与 21:xx 各 3 天）→ 两条习惯，不是一条。
  const lines = [5, 6, 7].flatMap((d) => [
    { time: new Date(2026, 11, d, 9, 15, 0).toISOString(), action: "发消息", app: "微信" },
    { time: new Date(2026, 11, d, 21, 15, 0).toISOString(), action: "发消息", app: "微信" },
  ]);
  writeActivity(home, lines);
  const habits = analyzeHabits(home, { now: new Date(2026, 11, 9, 12, 0).getTime() });
  expect(habits.length).toBe(2);
  expect(habits.map((h) => h.hourBucket).sort((a, b) => a - b)).toEqual([9, 21]);
  // 14 天窗口外的不算：11 月 20 日那条（19 天前）不计入。
  const home2 = tmpHome("nyra-habits-");
  writeActivity(home2, [
    { time: new Date(2026, 10, 20, 9, 15, 0).toISOString(), action: "发消息", app: "微信" },
    ...[7, 8, 9].map((d) => ({ time: new Date(2026, 11, d, 9, 15, 0).toISOString(), action: "发消息", app: "微信" })),
  ]);
  const habits2 = analyzeHabits(home2, { now: new Date(2026, 11, 9, 12, 0).getTime() });
  expect(habits2.length).toBe(1);
  expect(habits2[0].count).toBe(3);
  expect(HABIT_WINDOW_DAYS).toBe(14);
  expect(HABIT_MIN_DAYS).toBe(3);
});

test("DreamHabitsTest.test_refused_activity_not_a_habit", () => {
  const home = tmpHome("nyra-habits-");
  // 被拒的尝试不算习惯：3 天里每天一次 ok + 一次 refused → 只计 3 次 ok。
  const lines = [7, 8, 9].flatMap((d) => [
    { time: new Date(2026, 11, d, 9, 15, 0).toISOString(), action: "发消息", app: "微信" },
    { time: new Date(2026, 11, d, 9, 16, 0).toISOString(), action: "发消息", app: "微信", result: "refused" },
  ]);
  writeActivity(home, lines);
  const habits = analyzeHabits(home, { now: new Date(2026, 11, 9, 12, 0).getTime() });
  expect(habits.length).toBe(1);
  expect(habits[0].count).toBe(3);
});

test("DreamHabitsTest.test_habit_from_run_records", () => {
  const home = tmpHome("nyra-habits-");
  // 运行记录：同一工具在同一小时段、3 个不同天 → 一条 run 习惯。
  const runDir = join(home, "runs", "aaaaaaaa-1111-2222-3333-444444444444");
  mkdirSync(runDir, { recursive: true });
  const events = [5, 6, 7].map((d) => JSON.stringify({
    at: new Date(2026, 11, d, 14, 30, 0).toISOString(),
    type: "tool_start",
    name: "web_search",
  })).join("\n") + "\n";
  writeFileSync(join(runDir, "events.jsonl"), events, { mode: 0o600 });
  const habits = analyzeHabits(home, { now: new Date(2026, 11, 9, 12, 0).getTime() });
  expect(habits.length).toBe(1);
  expect(habits[0].kind).toBe("run");
  expect(habits[0].app).toBe("agent");
  expect(habits[0].action).toBe("web_search");
  expect(habits[0].hourBucket).toBe(14);
});

test("DreamHabitsTest.test_suggestion_cards_from_habits", () => {
  const home = tmpHome("nyra-habits-");
  writeActivity(home, fiveDaysOfWechat());
  const habits = analyzeHabits(home, { now: new Date(2026, 11, 9, 12, 0).getTime() });
  const cards = buildSuggestionCards(home, habits);
  // 5 次的习惯 → “存成技能”卡片。
  expect(cards.length).toBe(1);
  expect(cards[0].title).toContain("存成技能");
  expect(cards[0].title).toContain("微信");
  expect(cards[0].source).toContain("habit:");
  // 3 次的习惯不够 5 次 → 不出卡片。
  const home2 = tmpHome("nyra-habits-");
  writeActivity(home2, [7, 8, 9].map((d) => ({
    time: new Date(2026, 11, d, 9, 15, 0).toISOString(), action: "发消息", app: "微信",
  })));
  const habits2 = analyzeHabits(home2, { now: new Date(2026, 11, 9, 12, 0).getTime() });
  expect(buildSuggestionCards(home2, habits2).length).toBe(0);
  // 卡片落盘可读。
  saveHabits(home, habits);
  saveSuggestionCards(home, cards);
  expect(readHabits(home).length).toBe(1);
  expect(listSuggestionCards(home).length).toBe(1);
});

test("DreamHabitsTest.test_todo_add_due_remind_once_done", () => {
  const home = tmpHome("nyra-habits-");
  const todo = addDreamTodo(home, {
    text: "给供应商回电话",
    dueAt: new Date(2026, 11, 9, 15, 0).getTime(),
    sourceApp: "微信",
  });
  expect(todo.status).toBe("pending");
  expect(todo.sourceApp).toBe("微信");
  expect(listDreamTodos(home).length).toBe(1);
  // 没到点：不提醒。
  expect(dueDreamTodos(home, new Date(2026, 11, 9, 14, 0).getTime()).length).toBe(0);
  // 到点了：提醒一次，标 reminded；再问一次就不提醒了。
  const due = remindDueTodos(home, new Date(2026, 11, 9, 15, 0).getTime());
  expect(due.length).toBe(1);
  expect(due[0].id).toBe(todo.id);
  expect(remindDueTodos(home, new Date(2026, 11, 9, 16, 0).getTime()).length).toBe(0);
  // 办完：状态 done；再办一次返回 null。
  const done = completeDreamTodo(home, todo.id.slice(0, 8));
  expect(done?.status).toBe("done");
  expect(completeDreamTodo(home, todo.id)).toBeNull();
  // 空内容拒绝。
  expect(() => addDreamTodo(home, { text: "  ", dueAt: Date.now() })).toThrow("待办内容不能为空");
});

test("DreamHabitsTest.test_no_screen_data_needed", () => {
  // 本测试只放活动账本（没有截图、没有屏幕数据、没有 runs 目录），
  // 习惯照样识别出来：习惯识别不依赖屏幕观察。
  const home = tmpHome("nyra-habits-");
  writeActivity(home, fiveDaysOfWechat());
  const habits = analyzeHabits(home, { now: new Date(2026, 11, 9, 12, 0).getTime() });
  expect(habits.length).toBe(1);
  // 追加一条新活动：分析结果跟着变（读的是账本，不是别的数据源）。
  appendActivity(home, {
    time: new Date(2026, 11, 10, 9, 20, 0).toISOString(),
    action: "发消息",
    app: "微信",
  });
  const habits2 = analyzeHabits(home, { now: new Date(2026, 11, 10, 12, 0).getTime() });
  expect(habits2[0].count).toBe(6);
  expect(habits2[0].days).toBe(6);
});
