// src/scheduleLoop.ts — 日程/会议闭环结构（第 143 批）。
//
// 审计现状：calendarEvents 只有手动加/.ics 导入与会前提醒输入，
// 无参会人/议程字段、无冲突检测、无空档查找；meeting 纪要的
// decisions/actions 只是字符串，无负责人/截止、无材料准备清单、
// 无承诺跟进。本模块补纯结构层（零依赖、不读盘、不调模型）：
// 冲突检测、可用时间查找、会议材料准备清单、纪要→结构化待办
// 提取、承诺跟进分桶。诚实边界：不真接 Google/Outlook 日历，
// 输入是调用方给的本地事件（手动/.ics 同形状）；相对日期只认
// 明天/后天且须给会议日期锚点，认不出不猜、明示为 null。
export class ScheduleLoopError extends Error {}

export interface ScheduleEventInput {
  id: string;
  title: string;
  /** 开始 ISO。 */
  start: string;
  /** 结束 ISO；null 时按 defaultDurationMinutes 估算并明示 assumedEnd。 */
  end: string | null;
  location?: string;
  attendees?: string[];
  agenda?: string[];
}

export interface BusyInterval {
  id: string;
  title: string;
  startMs: number;
  endMs: number;
  assumedEnd: boolean;
}

export const MAX_SCHEDULE_EVENTS = 2000;

function parseMs(iso: string, what: string): number {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) throw new ScheduleLoopError(`${what}时间无效：${iso}`);
  return ms;
}

/** 事件规范化为忙碌区间：坏时间/结束不晚于开始明示抛错，不静默丢。 */
export function busyIntervals(
  events: ScheduleEventInput[],
  opts?: { defaultDurationMinutes?: number },
): BusyInterval[] {
  if (events.length > MAX_SCHEDULE_EVENTS) {
    throw new ScheduleLoopError(`事件数超过上限 ${MAX_SCHEDULE_EVENTS}`);
  }
  const fallback = opts?.defaultDurationMinutes ?? 60;
  if (!Number.isFinite(fallback) || fallback <= 0 || fallback > 24 * 60) {
    throw new ScheduleLoopError("defaultDurationMinutes 须在 (0, 1440] 内");
  }
  const seen = new Set<string>();
  return events.map((e) => {
    if (!e.id?.trim() || !e.title?.trim()) throw new ScheduleLoopError("事件 id/标题不能为空");
    if (seen.has(e.id)) throw new ScheduleLoopError(`事件 id 重复：${e.id}`);
    seen.add(e.id);
    const startMs = parseMs(e.start, `事件 ${e.id} 开始`);
    const assumedEnd = e.end === null || e.end === undefined;
    const endMs = assumedEnd ? startMs + fallback * 60_000 : parseMs(e.end as string, `事件 ${e.id} 结束`);
    if (endMs <= startMs) throw new ScheduleLoopError(`事件 ${e.id} 结束必须晚于开始`);
    return { id: e.id, title: e.title, startMs, endMs, assumedEnd };
  }).sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}

export interface ScheduleConflict {
  aId: string;
  bId: string;
  overlapMinutes: number;
  /** 任一端结束时间为估算时明示，冲突结论带不确定性。 */
  assumedEnd: boolean;
}

export interface TightTransition {
  fromId: string;
  toId: string;
  gapMinutes: number;
}

/**
 * 冲突检测：真重叠报 conflict；不重叠但间隔小于 bufferMinutes
 * 报 tight（赶场提醒，不冒充冲突）。只报不自动改期。
 */
export function detectConflicts(
  events: ScheduleEventInput[],
  opts?: { bufferMinutes?: number; defaultDurationMinutes?: number },
): { conflicts: ScheduleConflict[]; tight: TightTransition[] } {
  const buffer = opts?.bufferMinutes ?? 0;
  if (!Number.isFinite(buffer) || buffer < 0 || buffer > 24 * 60) {
    throw new ScheduleLoopError("bufferMinutes 须在 [0, 1440] 内");
  }
  const busy = busyIntervals(events, opts);
  const conflicts: ScheduleConflict[] = [];
  const tight: TightTransition[] = [];
  for (let i = 0; i < busy.length; i++) {
    for (let j = i + 1; j < busy.length; j++) {
      const a = busy[i]!;
      const b = busy[j]!;
      if (b.startMs >= a.endMs + buffer * 60_000) break;
      if (b.startMs < a.endMs) {
        conflicts.push({
          aId: a.id, bId: b.id,
          overlapMinutes: Math.round((Math.min(a.endMs, b.endMs) - b.startMs) / 60_000),
          assumedEnd: a.assumedEnd || b.assumedEnd,
        });
      } else if (buffer > 0) {
        tight.push({ fromId: a.id, toId: b.id, gapMinutes: Math.round((b.startMs - a.endMs) / 60_000) });
      }
    }
  }
  return { conflicts, tight };
}

export interface FreeSlot {
  start: string;
  end: string;
  minutes: number;
}

/**
 * 可用时间查找：窗口内合并忙碌区间（含 buffer 膨胀），
 * 按 stepMinutes 对齐起点，只回够 duration 的空档，上限 maxSlots。
 * 工作时段由调用方用窗口表达，本函数不猜作息。
 */
export function findFreeSlots(
  events: ScheduleEventInput[],
  opts: {
    windowStart: string;
    windowEnd: string;
    durationMinutes: number;
    bufferMinutes?: number;
    stepMinutes?: number;
    maxSlots?: number;
    defaultDurationMinutes?: number;
  },
): FreeSlot[] {
  const winStart = parseMs(opts.windowStart, "窗口开始");
  const winEnd = parseMs(opts.windowEnd, "窗口结束");
  if (winEnd <= winStart) throw new ScheduleLoopError("窗口结束必须晚于开始");
  if (winEnd - winStart > 31 * 86_400_000) throw new ScheduleLoopError("查找窗口不超过 31 天");
  const duration = opts.durationMinutes;
  if (!Number.isFinite(duration) || duration <= 0 || duration > 24 * 60) {
    throw new ScheduleLoopError("durationMinutes 须在 (0, 1440] 内");
  }
  const step = opts.stepMinutes ?? 15;
  if (!Number.isInteger(step) || step <= 0 || step > 24 * 60) {
    throw new ScheduleLoopError("stepMinutes 须为 (0, 1440] 整数");
  }
  const maxSlots = Math.min(Math.max(opts.maxSlots ?? 10, 1), 100);
  const bufferMs = (opts.bufferMinutes ?? 0) * 60_000;
  if (!Number.isFinite(bufferMs) || bufferMs < 0) throw new ScheduleLoopError("bufferMinutes 无效");

  const merged: Array<[number, number]> = [];
  for (const b of busyIntervals(events, opts)) {
    const s = Math.max(b.startMs - bufferMs, winStart);
    const e = Math.min(b.endMs + bufferMs, winEnd);
    if (e <= winStart || s >= winEnd) continue;
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  const slots: FreeSlot[] = [];
  let cursor = winStart;
  const gaps: Array<[number, number]> = [];
  for (const [s, e] of merged) {
    if (s > cursor) gaps.push([cursor, s]);
    cursor = Math.max(cursor, e);
  }
  if (cursor < winEnd) gaps.push([cursor, winEnd]);
  for (const [gs, ge] of gaps) {
    // 起点按 step 对齐到窗口起点的步长网格。
    let start = gs;
    const offset = (gs - winStart) % (step * 60_000);
    if (offset !== 0) start = gs + (step * 60_000 - offset);
    while (start + duration * 60_000 <= ge && slots.length < maxSlots) {
      slots.push({
        start: new Date(start).toISOString(),
        end: new Date(start + duration * 60_000).toISOString(),
        minutes: duration,
      });
      start += step * 60_000;
    }
    if (slots.length >= maxSlots) break;
  }
  return slots;
}

/** 拟定时间预检：与现有事件冲突/赶场分别明示，不自动改期。 */
export function checkProposedSlot(
  events: ScheduleEventInput[],
  proposed: { start: string; end: string },
  opts?: { bufferMinutes?: number; defaultDurationMinutes?: number },
): { ok: boolean; conflicts: ScheduleConflict[]; tight: TightTransition[] } {
  const { conflicts, tight } = detectConflicts(
    [...events, { id: "__proposed__", title: "拟定", start: proposed.start, end: proposed.end }],
    opts,
  );
  const mine = conflicts.filter((c) => c.aId === "__proposed__" || c.bId === "__proposed__");
  const myTight = tight.filter((t) => t.fromId === "__proposed__" || t.toId === "__proposed__");
  return { ok: mine.length === 0, conflicts: mine, tight: myTight };
}

export interface PrepItem {
  key: string;
  label: string;
  done: boolean;
  detail: string;
}

export interface MeetingPrep {
  eventId: string;
  title: string;
  items: PrepItem[];
  /** 未就绪项的 key 列表（发送邀请/开会前交还机主确认）。 */
  missing: string[];
  conflicts: ScheduleConflict[];
}

/**
 * 会议材料准备清单：议程/参会人/材料/待决策/地点或链接/冲突预检。
 * 缺什么明示 missing，不编造材料已备好。
 */
export function buildMeetingPrep(
  event: ScheduleEventInput,
  opts?: {
    materials?: string[];
    decisionsNeeded?: string[];
    others?: ScheduleEventInput[];
    bufferMinutes?: number;
  },
): MeetingPrep {
  const attendees = (event.attendees ?? []).map((a) => a.trim()).filter(Boolean);
  const agenda = (event.agenda ?? []).map((a) => a.trim()).filter(Boolean);
  const materials = (opts?.materials ?? []).map((m) => m.trim()).filter(Boolean);
  const decisions = (opts?.decisionsNeeded ?? []).map((d) => d.trim()).filter(Boolean);
  const conflicts = opts?.others
    ? checkProposedSlot(opts.others, {
        start: event.start,
        end: event.end ?? new Date(parseMs(event.start, "会议开始") + 60 * 60_000).toISOString(),
      }, opts.bufferMinutes === undefined ? undefined : { bufferMinutes: opts.bufferMinutes }).conflicts
    : [];
  const items: PrepItem[] = [
    { key: "agenda", label: "议程", done: agenda.length > 0, detail: agenda.length ? agenda.join("；") : "未写议程" },
    { key: "attendees", label: "参会人", done: attendees.length > 0, detail: attendees.length ? attendees.join("、") : "未列参会人" },
    { key: "materials", label: "会议材料", done: materials.length > 0, detail: materials.length ? materials.join("；") : "未附材料" },
    { key: "decisions", label: "待决策事项", done: decisions.length > 0, detail: decisions.length ? decisions.join("；") : "未列待决策事项（无决策可忽略）" },
    { key: "location", label: "地点/链接", done: Boolean(event.location?.trim()), detail: event.location?.trim() || "未写地点或会议链接" },
    { key: "conflicts", label: "时间冲突预检", done: conflicts.length === 0, detail: conflicts.length ? `与 ${conflicts.length} 个事件重叠` : "无重叠" },
  ];
  return {
    eventId: event.id,
    title: event.title,
    items,
    missing: items.filter((i) => !i.done).map((i) => i.key),
    conflicts,
  };
}

export interface MinutesAction {
  text: string;
  owner: string | null;
  /** 截止 ISO 日期（YYYY-MM-DD）；认不出为 null，不猜。 */
  due: string | null;
  speaker: string | null;
  sourceLine: string;
}

export interface MinutesExtraction {
  decisions: Array<{ text: string; speaker: string | null; sourceLine: string }>;
  actions: MinutesAction[];
  /** 形似待办但解析不全（无负责人/无截止）的明示计数。 */
  incompleteActions: number;
}

const ACTION_RE = /^(待办|TODO|ACTION)[:：]\s*(.+)$/i;
const DECISION_RE = /^(决定|DECISION)[:：]\s*(.+)$/i;

/**
 * 纪要→待办提取：沿用 meeting 纪要的「待办:/决定:」行约定，
 * 另解析 @负责人 与截止（截止/期限/by + YYYY-MM-DD，或
 * 明天/后天 + 会议日期锚点）。解析不到的字段留 null 明示，
 * 不从上下文编造负责人与日期。
 */
export function extractMinutesActions(
  lines: Array<{ speaker?: string; text: string } | string>,
  opts?: { meetingDate?: string },
): MinutesExtraction {
  if (lines.length > 5000) throw new ScheduleLoopError("纪要行数超过上限 5000");
  const anchor = opts?.meetingDate ? parseMs(opts.meetingDate, "会议日期") : null;
  const decisions: MinutesExtraction["decisions"] = [];
  const actions: MinutesAction[] = [];
  for (const raw of lines) {
    const speaker = typeof raw === "string" ? null : (raw.speaker?.trim() || null);
    const text = (typeof raw === "string" ? raw : raw.text).trim();
    const dm = DECISION_RE.exec(text);
    if (dm) {
      decisions.push({ text: dm[2]!.trim(), speaker, sourceLine: text });
      continue;
    }
    const am = ACTION_RE.exec(text);
    if (!am) continue;
    let body = am[2]!.trim();
    let owner: string | null = null;
    const ownerMatch = /@([^\s@,，;；]+)/.exec(body);
    if (ownerMatch) {
      owner = ownerMatch[1]!;
      body = body.replace(ownerMatch[0], "").trim();
    }
    let due: string | null = null;
    const dueMatch = /(?:截止|期限|due|by)\s*[:：]?\s*(\d{4}-\d{2}-\d{2})/i.exec(body);
    if (dueMatch && Number.isFinite(Date.parse(dueMatch[1]!))) {
      due = dueMatch[1]!;
      body = body.replace(dueMatch[0], "").trim();
    } else if (anchor !== null) {
      const rel = /(明天|后天)/.exec(body);
      if (rel) {
        const days = rel[1] === "明天" ? 1 : 2;
        due = new Date(anchor + days * 86_400_000).toISOString().slice(0, 10);
        body = body.replace(rel[0], "").trim();
      }
    }
    body = body.replace(/[，,；;。\s]+$/, "").trim();
    if (!body) continue;
    actions.push({ text: body, owner, due, speaker, sourceLine: text });
  }
  return {
    decisions,
    actions,
    incompleteActions: actions.filter((a) => !a.owner || !a.due).length,
  };
}

export interface CommitmentFollowUp {
  overdue: MinutesAction[];
  dueSoon: MinutesAction[];
  noDue: MinutesAction[];
  noOwner: MinutesAction[];
}

/** 承诺跟进分桶：超期/临期（默认 3 天内）/无截止/无负责人，只明示不自动催办。 */
export function followUpCommitments(
  actions: MinutesAction[],
  opts: { now: string; dueSoonDays?: number },
): CommitmentFollowUp {
  const nowMs = parseMs(opts.now, "当前时间");
  const soonDays = opts.dueSoonDays ?? 3;
  if (!Number.isFinite(soonDays) || soonDays < 0 || soonDays > 365) {
    throw new ScheduleLoopError("dueSoonDays 须在 [0, 365] 内");
  }
  const out: CommitmentFollowUp = { overdue: [], dueSoon: [], noDue: [], noOwner: [] };
  for (const a of actions) {
    if (!a.owner) out.noOwner.push(a);
    if (!a.due) {
      out.noDue.push(a);
      continue;
    }
    const dueMs = Date.parse(`${a.due}T23:59:59.999Z`);
    if (!Number.isFinite(dueMs)) {
      out.noDue.push(a);
      continue;
    }
    if (dueMs < nowMs) out.overdue.push(a);
    else if (dueMs - nowMs <= soonDays * 86_400_000) out.dueSoon.push(a);
  }
  return out;
}

/** 日程汇总导出（Markdown）：冲突/赶场/空档/待跟进，空节写「无」。 */
export function exportScheduleSummary(input: {
  conflicts: ScheduleConflict[];
  tight: TightTransition[];
  freeSlots?: FreeSlot[];
  followUp?: CommitmentFollowUp;
}): string {
  const lines: string[] = ["# 日程汇总", ""];
  lines.push("## 时间冲突");
  lines.push(...(input.conflicts.length
    ? input.conflicts.map((c) => `- ${c.aId} × ${c.bId}：重叠 ${c.overlapMinutes} 分钟${c.assumedEnd ? "（结束时间为估算）" : ""}`)
    : ["无"]));
  lines.push("", "## 赶场（间隔过短）");
  lines.push(...(input.tight.length
    ? input.tight.map((t) => `- ${t.fromId} → ${t.toId}：间隔 ${t.gapMinutes} 分钟`)
    : ["无"]));
  if (input.freeSlots) {
    lines.push("", "## 可用空档");
    lines.push(...(input.freeSlots.length
      ? input.freeSlots.map((s) => `- ${s.start} ~ ${s.end}（${s.minutes} 分钟）`)
      : ["无"]));
  }
  if (input.followUp) {
    const f = input.followUp;
    lines.push("", "## 承诺跟进");
    lines.push(`- 超期 ${f.overdue.length} / 临期 ${f.dueSoon.length} / 无截止 ${f.noDue.length} / 无负责人 ${f.noOwner.length}`);
    lines.push(...f.overdue.map((a) => `- 超期：${a.text}（${a.owner ?? "无负责人"}，截止 ${a.due}）`));
  }
  return lines.join("\n") + "\n";
}
