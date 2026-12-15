// src/calendarCli.ts — nyra calendar（第 6 批，会前提醒的事件输入端）。
//
// 事件只从两个地方来：手动加，或从 .ics 文件导入。Nyra 没有日历连接器，
// 读不到用户的 Google/Outlook 日程——这条写进了 docs/calendar.md，
// 这里不重复造一个“已连接日历”的假象。
import { readFileSync } from "node:fs";
import {
  addCalendarEvent,
  importIcsEvents,
  listCalendarEvents,
  parseCalendarStart,
  removeCalendarEvent,
} from "./calendarEvents.ts";
import { pollCalendarTriggers } from "./eventTriggers.ts";
import { installProcessCancelSignal } from "./cancel.ts";

const USAGE = `用法：nyra calendar <add|list|remove|import|check> [选项]
  add --title <标题> --start "<YYYY-MM-DD HH:MM>" [--end "..."] [--location <地点>]
  list [--all]
  remove <id 前缀>
  import <file.ics>
  check    立即跑一次会前提醒轮询（不走守护进程）
事件只从你自己加的或导的 .ics 来；Nyra 读不到 Google/Outlook 日程（见 docs/calendar.md）。`;

function fmtStart(iso: string): string {
  return new Date(iso).toLocaleString("zh-CN", {
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  });
}

export async function handleCalendar(argv: string[], home: string): Promise<number> {
  const action = argv[0];
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (!action || action === "--help") {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (action === "add") {
    const title = get("--title");
    const startRaw = get("--start");
    const endRaw = get("--end");
    const location = get("--location");
    if (!title || !startRaw) {
      process.stderr.write("错误：calendar add 需要 --title 与 --start（格式：YYYY-MM-DD HH:MM，或带 Z/时区偏移的 ISO）\n");
      return 2;
    }
    const startMs = parseCalendarStart(startRaw);
    if (startMs === null) {
      process.stderr.write("错误：--start 格式不对（示例：2026-12-10 15:00）\n");
      return 2;
    }
    let endMs: number | null = null;
    if (endRaw) {
      endMs = parseCalendarStart(endRaw);
      if (endMs === null) {
        process.stderr.write("错误：--end 格式不对\n");
        return 2;
      }
    }
    try {
      const ev = addCalendarEvent(home, {
        title, startMs,
        ...(endMs !== null ? { endMs } : {}),
        ...(location ? { location } : {}),
      });
      process.stdout.write(`已添加日历事件：${ev.title}（${fmtStart(ev.start)}）\n`);
      return 0;
    } catch (err: unknown) {
      process.stderr.write(`错误：${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }
  if (action === "list") {
    const events = listCalendarEvents(home, { all: argv.includes("--all") });
    if (!events.length) {
      process.stdout.write("没有日历事件（用 nyra calendar add 加，或 nyra calendar import 导 .ics）\n");
      return 0;
    }
    for (const e of events) {
      process.stdout.write(`${e.id.slice(0, 8)}\t${fmtStart(e.start)}\t${e.title}${e.location ? ` @${e.location}` : ""}${e.source === "ics" ? "（导入）" : ""}\n`);
    }
    return 0;
  }
  if (action === "remove") {
    const id = argv[1];
    if (!id) {
      process.stderr.write("错误：calendar remove 需要 id 前缀\n");
      return 2;
    }
    const removed = removeCalendarEvent(home, id);
    if (!removed) {
      process.stderr.write(`错误：没有 id 以 ${id} 开头的事件\n`);
      return 2;
    }
    process.stdout.write(`已删除日历事件：${removed.title}\n`);
    return 0;
  }
  if (action === "import") {
    const file = argv[1];
    if (!file) {
      process.stderr.write("错误：calendar import 需要 <file.ics>\n");
      return 2;
    }
    let text: string;
    try {
      text = readFileSync(file, "utf-8");
    } catch {
      process.stderr.write(`错误：读不到 ${file}\n`);
      return 1;
    }
    const r = importIcsEvents(home, text);
    process.stdout.write(`导入 ${r.imported} 个事件（跳过全天事件 ${r.skippedAllDay} 个、无法解析 ${r.skippedInvalid} 个、重复 ${r.skippedDuplicate} 个）\n`);
    return 0;
  }
  if (action === "check") {
    const cancel = installProcessCancelSignal();
    try {
      const r = await pollCalendarTriggers({ home, signal: cancel.signal });
      process.stdout.write(`检查 ${r.checked} 个日历事件，触发 ${r.dispatched} 个任务${r.skipped ? `（跳过：${r.skipped}）` : ""}\n`);
      const fired = cancel.firedSignal();
      return fired ? (fired === "SIGINT" ? 130 : 143) : 0;
    } finally {
      cancel.dispose();
    }
  }
  process.stderr.write(`错误：未知子命令 calendar ${action}\n${USAGE}\n`);
  return 2;
}
