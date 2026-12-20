// 第 143 批守卫：日程/会议闭环结构（本地假日程，不真接 Google/Outlook）。
// 覆盖：冲突/赶场检测、空档查找+拟定预检、会议材料清单、
// 纪要待办提取（负责人/截止/相对日期）、承诺跟进分桶、校验拒绝。
import { describe, expect, test } from "bun:test";
import {
  ScheduleLoopError,
  buildMeetingPrep,
  checkProposedSlot,
  detectConflicts,
  exportScheduleSummary,
  extractMinutesActions,
  findFreeSlots,
  followUpCommitments,
  type ScheduleEventInput,
} from "../../src/scheduleLoop.ts";

const ev = (id: string, start: string, end: string | null, extra?: Partial<ScheduleEventInput>): ScheduleEventInput =>
  ({ id, title: `会议${id}`, start, end, ...extra });

const DAY: ScheduleEventInput[] = [
  ev("a", "2026-12-18T09:00:00Z", "2026-12-18T10:00:00Z"),
  ev("b", "2026-12-18T09:30:00Z", "2026-12-18T10:30:00Z"),
  ev("c", "2026-12-18T10:40:00Z", "2026-12-18T11:00:00Z"),
  ev("d", "2026-12-18T14:00:00Z", null),
];

describe("batch143 schedule loop", () => {
  test("冲突检测：重叠报分钟数、间隔过短报赶场、估算结束明示", () => {
    const { conflicts, tight } = detectConflicts(DAY, { bufferMinutes: 15 });
    expect(conflicts).toEqual([{ aId: "a", bId: "b", overlapMinutes: 30, assumedEnd: false }]);
    expect(tight).toEqual([{ fromId: "b", toId: "c", gapMinutes: 10 }]);
    const assumed = detectConflicts([
      ev("x", "2026-12-18T14:30:00Z", "2026-12-18T15:30:00Z"),
      ev("d", "2026-12-18T14:00:00Z", null),
    ]);
    expect(assumed.conflicts[0]).toMatchObject({ overlapMinutes: 30, assumedEnd: true });
    // 背靠背不算冲突
    expect(detectConflicts([
      ev("p", "2026-12-18T09:00:00Z", "2026-12-18T10:00:00Z"),
      ev("q", "2026-12-18T10:00:00Z", "2026-12-18T11:00:00Z"),
    ]).conflicts).toEqual([]);
  });

  test("空档查找：合并忙碌、步长对齐、buffer 膨胀、拟定预检", () => {
    const slots = findFreeSlots(DAY, {
      windowStart: "2026-12-18T08:00:00Z",
      windowEnd: "2026-12-18T18:00:00Z",
      durationMinutes: 60,
      stepMinutes: 30,
      maxSlots: 3,
    });
    expect(slots[0]).toEqual({ start: "2026-12-18T08:00:00.000Z", end: "2026-12-18T09:00:00.000Z", minutes: 60 });
    expect(slots.map((s) => s.start)).toContain("2026-12-18T11:00:00.000Z");
    expect(slots).toHaveLength(3);
    const buffered = findFreeSlots(DAY, {
      windowStart: "2026-12-18T08:00:00Z",
      windowEnd: "2026-12-18T12:00:00Z",
      durationMinutes: 60,
      bufferMinutes: 30,
      stepMinutes: 30,
    });
    expect(buffered.every((s) => s.start >= "2026-12-18T11:30:00.000Z" || s.end <= "2026-12-18T08:30:00.000Z")).toBe(true);
    const check = checkProposedSlot(DAY, { start: "2026-12-18T09:15:00Z", end: "2026-12-18T09:45:00Z" });
    expect(check.ok).toBe(false);
    expect(check.conflicts).toHaveLength(2);
    expect(checkProposedSlot(DAY, { start: "2026-12-18T16:00:00Z", end: "2026-12-18T17:00:00Z" }).ok).toBe(true);
  });

  test("会议材料清单：缺项明示、冲突进清单、不编造已备", () => {
    const prep = buildMeetingPrep(
      ev("m", "2026-12-18T09:15:00Z", "2026-12-18T10:15:00Z", { attendees: ["张三"], location: "3 楼" }),
      { materials: ["预算表.xlsx"], others: DAY },
    );
    expect(prep.missing).toEqual(["agenda", "decisions", "conflicts"]);
    expect(prep.items.find((i) => i.key === "materials")!.done).toBe(true);
    const ready = buildMeetingPrep(
      ev("m", "2026-12-18T16:00:00Z", "2026-12-18T17:00:00Z", {
        attendees: ["张三"], agenda: ["评审"], location: "https://meet.example/x",
      }),
      { materials: ["方案.pdf"], decisionsNeeded: ["是否上线"], others: DAY },
    );
    expect(ready.missing).toEqual([]);
  });

  test("纪要提取：决定/待办、@负责人、截止日期、相对日期须锚点", () => {
    const out = extractMinutesActions([
      { speaker: "张三", text: "决定：采用方案 B" },
      { speaker: "李四", text: "待办：@王五 整理评审记录，截止 2026-12-20" },
      { speaker: "张三", text: "TODO: @李四 明天发邀请" },
      "待办：跟进供应商报价",
      "普通发言不提取",
    ], { meetingDate: "2026-12-18T10:00:00Z" });
    expect(out.decisions).toEqual([{ text: "采用方案 B", speaker: "张三", sourceLine: "决定：采用方案 B" }]);
    expect(out.actions[0]).toMatchObject({ text: "整理评审记录", owner: "王五", due: "2026-12-20" });
    expect(out.actions[1]).toMatchObject({ text: "发邀请", owner: "李四", due: "2026-12-19" });
    expect(out.actions[2]).toMatchObject({ text: "跟进供应商报价", owner: null, due: null });
    expect(out.incompleteActions).toBe(1);
    // 无锚点时相对日期不猜
    const noAnchor = extractMinutesActions(["待办：@李四 明天发邀请"]);
    expect(noAnchor.actions[0]!.due).toBeNull();
  });

  test("承诺跟进分桶 + 汇总导出空节写无", () => {
    const { actions } = extractMinutesActions([
      "待办：@王五 旧事，截止 2026-12-10",
      "待办：@李四 近事，截止 2026-12-20",
      "待办：@张三 远事，截止 2027-01-20",
      "待办：无主事",
    ]);
    const follow = followUpCommitments(actions, { now: "2026-12-18T12:00:00Z" });
    expect(follow.overdue.map((a) => a.text)).toEqual(["旧事"]);
    expect(follow.dueSoon.map((a) => a.text)).toEqual(["近事"]);
    expect(follow.noDue.map((a) => a.text)).toEqual(["无主事"]);
    expect(follow.noOwner.map((a) => a.text)).toEqual(["无主事"]);
    const md = exportScheduleSummary({ conflicts: [], tight: [], followUp: follow });
    expect(md).toContain("## 时间冲突\n无");
    expect(md).toContain("超期 1 / 临期 1 / 无截止 1 / 无负责人 1");
  });

  test("校验拒绝：坏时间/重复 id/窗口与时长越界", () => {
    expect(() => detectConflicts([ev("a", "不是时间", null)])).toThrow(ScheduleLoopError);
    expect(() => detectConflicts([
      ev("a", "2026-12-18T09:00:00Z", "2026-12-18T08:00:00Z"),
    ])).toThrow("结束必须晚于开始");
    expect(() => detectConflicts([
      ev("a", "2026-12-18T09:00:00Z", null),
      ev("a", "2026-12-18T10:00:00Z", null),
    ])).toThrow("重复");
    expect(() => findFreeSlots([], {
      windowStart: "2026-12-18T10:00:00Z", windowEnd: "2026-12-18T09:00:00Z", durationMinutes: 30,
    })).toThrow(ScheduleLoopError);
    expect(() => findFreeSlots([], {
      windowStart: "2026-12-18T09:00:00Z", windowEnd: "2026-12-18T10:00:00Z", durationMinutes: 0,
    })).toThrow(ScheduleLoopError);
  });
});
