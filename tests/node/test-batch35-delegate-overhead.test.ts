// tests/node/test-batch35-delegate-overhead.test.ts — 第 35 批：delegate
// 固定开销削减的计数守卫（不断墙钟，遵第 33 批计时纪律）。
//
// 剖析结论（docs/parallel-delegate.md「固定开销」）：每子任务固定开销
// 几乎全是同步 fsync（慢盘约 15–20ms/次且阻塞事件循环，并行摊不掉）：
// 注册表注册、子会话首写、注册表 finish 各一次。修法：注册/心跳与
// 会话首写改 fsync 合并窗口（存活信号/无旧文件可护），finish 等
// 裁决类写保持逐次 fsync。本文件用待刷计数断言这条分界不回退：
// 合并档写完必有一次待刷登记，逐次档写完必无。
import { test, expect, beforeEach } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  registerSubagentRun, heartbeatSubagent, finishSubagentRun,
  requestSubagentStop, subagentRegistryPath, getSubagentRun,
} from "../../src/resume.ts";
import { saveSession, loadSession, sessionPath, clearSessionWriteState } from "../../src/memory.ts";
import { flushCoalescedFsync } from "../../src/fsyncCoalesce.ts";

function tmpHome(): string {
  return mkdtempSync(join(tmpdir(), "nyra-b35-"));
}

beforeEach(() => {
  flushCoalescedFsync();
  clearSessionWriteState();
});

test("注册与心跳走合并 fsync：写完有待刷登记，数据立刻可读", () => {
  const home = tmpHome();
  const path = subagentRegistryPath(home);
  registerSubagentRun(home, { runId: "t1", agent: "nyra", workdir: home, mode: "auto", delegateDepth: 1 });
  // 合并档：恰好一次待刷登记（窗口内多次写共用一次）。
  expect(flushCoalescedFsync(path)).toBe(1);
  // 数据同步 rename 落盘：同机读者立刻看得到，不等刷盘。
  expect(getSubagentRun(home, "t1").status).toBe("running");
  heartbeatSubagent(home, "t1", "第 1 轮：shell");
  expect(flushCoalescedFsync(path)).toBe(1);
  expect(getSubagentRun(home, "t1").lastStep).toBe("第 1 轮：shell");
});

test("finish 与停止请求保持逐次 fsync：写完无待刷登记", () => {
  const home = tmpHome();
  const path = subagentRegistryPath(home);
  registerSubagentRun(home, { runId: "t2", agent: "nyra", workdir: home, mode: "auto", delegateDepth: 1 });
  flushCoalescedFsync(path);
  // 停止请求是裁决：逐次 fsync，不进合并窗口。
  requestSubagentStop(home, "t2", { by: "test" });
  expect(flushCoalescedFsync(path)).toBe(0);
  // 终态是裁决：同上（丢了会把已完成当崩溃续跑）。
  finishSubagentRun(home, "t2", "completed");
  expect(flushCoalescedFsync(path)).toBe(0);
  expect(getSubagentRun(home, "t2").status).toBe("completed");
});

test("会话首写走合并 fsync 且内容完整；改写仍原子整写逐次 fsync", () => {
  const home = tmpHome();
  const msgs: Record<string, unknown>[] = [{ role: "user", content: "你好" }];
  const path = saveSession("b35s1", msgs, home);
  expect(path).toBe(sessionPath("b35s1", home));
  expect(flushCoalescedFsync(path)).toBe(1);
  expect(loadSession("b35s1", home)).toEqual(msgs);
  // 末尾追加仍是合并档（第 16 批口径不变）。
  msgs.push({ role: "assistant", content: "收到" });
  saveSession("b35s1", msgs, home);
  expect(flushCoalescedFsync(path)).toBe(1);
  expect(loadSession("b35s1", home)).toEqual(msgs);
  // 中间改写退回原子整写：逐次 fsync，无待刷登记，内容正确。
  msgs[0] = { role: "user", content: "改过" };
  saveSession("b35s1", msgs, home);
  expect(flushCoalescedFsync(path)).toBe(0);
  expect(loadSession("b35s1", home)).toEqual(msgs);
  expect(readFileSync(path, "utf-8")).toBe(msgs.map((m) => JSON.stringify(m)).join("\n") + "\n");
});
