// tests/node/test-batch16-fsync-coalesce.test.ts — 第 16 批：追加路径
// fsync 合并。根因：会话增量追加与 cron 事故账逐条 fsync，慢盘上
// 约 20ms/次，400 轮保存 8 秒多、事故账 505 条 9 秒多（全量读截断
// 只占零头）。修法：数据照常立刻写进页缓存，fsync 在 250ms 窗口内
// 合并成一次；原子整写仍逐次 fsync。文件格式没变，旧文件照常可读。
import { test, expect, beforeEach } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  flushCoalescedFsync, pendingCoalescedFsyncCount, scheduleCoalescedFsync,
} from "../../src/fsyncCoalesce.ts";
import { saveSession, loadSession, clearSessionWriteState } from "../../src/memory.ts";
import { appendCronIncident, listCronIncidents } from "../../src/cronMaturity.ts";

beforeEach(() => {
  flushCoalescedFsync();
  clearSessionWriteState();
});

test("同一文件窗口内多次排队只待刷一次，flush 后清零", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-fsync-"));
  const path = join(home, "a.jsonl");
  writeFileSync(path, "{}\n");
  for (let i = 0; i < 50; i++) scheduleCoalescedFsync(path);
  expect(pendingCoalescedFsyncCount()).toBe(1);
  expect(flushCoalescedFsync(path)).toBe(1);
  expect(pendingCoalescedFsyncCount()).toBe(0);
  expect(flushCoalescedFsync(path)).toBe(0);
});

test("长会话 400 轮逐轮保存：只待刷一个文件，内容与整写一致", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-fsync-sess-"));
  const live: Record<string, unknown>[] = [];
  for (let i = 0; i < 400; i++) {
    live.push({ role: "assistant", content: `轮 ${i} ` + "y".repeat(200) });
    saveSession("s16", live, home);
  }
  // 首次整写逐次 fsync，之后 399 次追加合并成一个待刷项。
  expect(pendingCoalescedFsyncCount()).toBe(1);
  expect(flushCoalescedFsync()).toBe(1);
  expect(loadSession("s16", home)).toEqual(live);
});

test("事故账 505 条：第 56 批起不截断（分段轮转只分段不删行）、顺序不变，追加合并待刷", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-fsync-cron-"));
  for (let i = 0; i < 505; i++) {
    appendCronIncident(home, { kind: "missed", source: "workflow", workflow: `w${i}`, count: 1 });
  }
  const raw = readFileSync(join(home, "cron-incidents.jsonl"), "utf-8").split("\n").filter(Boolean);
  expect(raw.length).toBe(505);
  expect(JSON.parse(raw[0]).workflow).toBe("w0");
  expect(JSON.parse(raw[raw.length - 1]).workflow).toBe("w504");
  expect(listCronIncidents(home, { limit: 1 })[0].workflow).toBe("w504");
  expect(pendingCoalescedFsyncCount()).toBe(1);
  flushCoalescedFsync();
});

test("旧格式文件照常可读可追加（格式未变）", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-fsync-old-"));
  mkdirSync(join(home, "sessions"), { recursive: true });
  const old = [{ role: "user", content: "旧会话" }, { role: "assistant", content: "旧回复" }];
  writeFileSync(join(home, "sessions", "old.jsonl"), old.map((m) => JSON.stringify(m)).join("\n") + "\n");
  expect(loadSession("old", home)).toEqual(old);
  const next = [...old, { role: "user", content: "新一轮" }];
  saveSession("old", next, home);
  expect(loadSession("old", home)).toEqual(next);
  writeFileSync(join(home, "cron-incidents.jsonl"),
    JSON.stringify({ at: "2026-01-01T00:00:00.000Z", kind: "missed", source: "workflow", workflow: "old-w", count: 2 }) + "\n");
  appendCronIncident(home, { kind: "failed", source: "workflow", workflow: "new-w", count: 1 });
  const rows = listCronIncidents(home);
  expect(rows.map((r) => r.workflow)).toEqual(["new-w", "old-w"]);
  flushCoalescedFsync();
});
