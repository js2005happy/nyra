// tests/node/test-batch45-concurrency.test.ts — 第 45 批并发竞态守卫。
// 受控交错、计数断言，不断墙钟：锁互斥与 stale 回收、释放不删他人锁、
// 预留截断不淘汰在途行。各实施组补的守卫在文件末尾追加。
import { test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireFileLock, withFileLock } from "../../src/fileLock.ts";
import { BudgetLedger, loadBudgetLedger } from "../../src/budget.ts";

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

test("fileLock: held lock blocks second acquire until release", () => {
  const home = tmp("nyra-b45-lock-");
  const release = acquireFileLock(home, "demo", { label: "演示账本" });
  expect(() => acquireFileLock(home, "demo", { timeoutMs: 200, label: "演示账本" })).toThrow("正被另一进程占用");
  release();
  const release2 = acquireFileLock(home, "demo", { timeoutMs: 200 });
  release2();
  release2(); // 幂等
  expect(existsSync(join(home, ".demo.lock"))).toBe(false);
});

test("fileLock: stale lock from dead pid is reclaimed via rename", () => {
  const home = tmp("nyra-b45-stale-");
  const dir = join(home, ".demo.lock");
  mkdirSync(dir, { recursive: true });
  // pid 999999 大概率不存在；createdAt 很旧双保险触发 stale。
  writeFileSync(join(dir, "owner.json"), JSON.stringify({ pid: 999999, createdAt: Date.now() - 120_000, token: "old" }));
  const release = acquireFileLock(home, "demo", { timeoutMs: 1000 });
  const owner = JSON.parse(readFileSync(join(dir, "owner.json"), "utf-8")) as { pid: number; token: string };
  expect(owner.pid).toBe(process.pid);
  expect(owner.token).not.toBe("old");
  release();
  // 回收不留 grave 残骸
  expect(readdirSync(home).filter((f) => f.includes(".stale-") || f.includes(".rel-"))).toEqual([]);
});

test("fileLock: release does not delete a lock now owned by someone else", () => {
  const home = tmp("nyra-b45-rel-");
  const release = acquireFileLock(home, "demo");
  // 模拟自己的锁被 stale 回收、别人已建新锁：owner 换成别人。
  const dir = join(home, ".demo.lock");
  writeFileSync(join(dir, "owner.json"), JSON.stringify({ pid: process.pid, createdAt: Date.now(), token: "someone-else" }));
  release();
  expect(existsSync(dir)).toBe(true);
  const owner = JSON.parse(readFileSync(join(dir, "owner.json"), "utf-8")) as { token: string };
  expect(owner.token).toBe("someone-else");
});

test("fileLock: withFileLock returns value and releases on throw", () => {
  const home = tmp("nyra-b45-with-");
  expect(withFileLock(home, "demo", () => 42)).toBe(42);
  expect(() => withFileLock(home, "demo", () => { throw new Error("boom"); })).toThrow("boom");
  expect(existsSync(join(home, ".demo.lock"))).toBe(false);
});

test("budget: truncation never evicts in-flight reservations", () => {
  const home = tmp("nyra-b45-budget-");
  const ledger = new BudgetLedger(home);
  // 210 笔在途预留（超过 MAX_HISTORY=200）：最旧的也不能被挤掉放额度。
  for (let i = 0; i < 210; i++) {
    const r = ledger.reserve(`run-${i}`, 0.01, { reason: "manual" });
    expect(r.ok).toBe(true);
  }
  const store = loadBudgetLedger(home);
  expect(store.reservations.filter((r) => r.status === "reserved").length).toBe(210);
}, 30_000);

import { addScheduleTask, claimDueScheduleTasks, loadSchedule, mergeScheduleResults, saveSchedule } from "../../src/scheduler.ts";
import { DedupStore } from "../../src/bot/dedupAndQuota.ts";
import { createHubTask, finishHubTask, readHubTasks, stopHubTask } from "../../src/hub.ts";

test("scheduler: claim prevents re-dispatch and merge keeps concurrent edits", () => {
  const home = tmp("nyra-b45-sched-");
  const path = join(home, "schedule.json");
  const data = loadSchedule(path);
  addScheduleTask(data, { name: "a", prompt: "p", every_seconds: 60 });
  saveSchedule(data, path);
  const now = new Date(Date.now() + 120_000);
  const claimed = claimDueScheduleTasks(path, now);
  expect(claimed.length).toBe(1);
  // 活认领期间即使再到期也不重派。
  expect(claimDueScheduleTasks(path, new Date(now.getTime() + 120_000)).length).toBe(0);
  // 执行期间别人新增任务：合并结果不能整表抹掉。
  const cur = loadSchedule(path);
  addScheduleTask(cur, { name: "b", prompt: "q", every_seconds: 60 });
  saveSchedule(cur, path);
  const merged = mergeScheduleResults(path, [{
    name: "a", status: "ok", summary: "done", last_run: now.toISOString(),
    claim_token: claimed[0]!.claim_token,
  }]);
  expect(merged).toBe(1);
  const after = loadSchedule(path);
  expect(after.tasks.map((t) => t.name).sort()).toEqual(["a", "b"]);
  expect(after.tasks.find((t) => t.name === "a")?.last_status).toBe("ok");
});

test("dedup: two instances same home, second sees first's mark", () => {
  const home = tmp("nyra-b45-dedup-");
  const a = new DedupStore(home);
  const b = new DedupStore(home);
  expect(a.checkAndMark("chat:1")).toBe(false); // 首次：记成功
  expect(b.checkAndMark("chat:1")).toBe(true); // 第二实例判重复
});

test("hub: terminal task cannot be moved out by stop", () => {
  const home = tmp("nyra-b45-hub-");
  const task = createHubTask(home, { conversationId: "c", turnId: "t1", targetDevice: "d", text: "x" });
  finishHubTask(home, task.taskId, "done-result");
  stopHubTask(home, task.taskId);
  expect(readHubTasks(home).find((t) => t.taskId === task.taskId)?.status).toBe("done");
});
