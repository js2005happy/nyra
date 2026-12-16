// tests/node/test-batch91-kanban-callers.test.ts — 第 91 批子任务 A 守卫。
//
// 外部 kanban 同步调用方切 async（90 批登记残余）：agent/fanout/goal/
// heartbeat/reconciler/resume/roster/costCaps/governance 在 async 上下文
// 走 kanban Async 双生；同步上下文（同步公开定义、同步 CLI handler、
// 同步回调）保留并登记，本守卫钉死残留同步调用清单，防 async 回潮。
// 文案/判定/fail-closed 与同步版逐字一致（共用核）。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  blockKanbanTask, createKanbanTask, getKanbanTask, removeKanbanTask, startKanbanTask,
} from "../../src/kanban.ts";
import { createFanout, recoverFanoutsAsync } from "../../src/fanout.ts";
import {
  createGoal, linkChecklistItemAsync, pauseGoal, resumeGoalAsync, splitChecklistItemAsync,
  verifyChecklistItem,
} from "../../src/goal.ts";
import { runChecks, runChecksAsync } from "../../src/heartbeat.ts";
import {
  reconcileOneAsync, resolveReconcilerSettings, runDueReconciliationsAsync,
  scanReconcilerAsync, settleReconcilerRunAsync,
} from "../../src/reconciler.ts";
import { registerSubagentRun, requestSubagentStopAsync } from "../../src/resume.ts";
import { buildRoster, buildRosterAsync, getRosterDetailAsync } from "../../src/roster.ts";
import {
  evaluateTieredCaps, pauseForCapAsync, pauseForUnknownAmountAsync, resumePauseAsync,
} from "../../src/costCaps.ts";
import { publishPolicyAsync } from "../../src/governance.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const count = (s: string, name: string) => s.match(new RegExp(`\\b${name}\\s*\\(`, "g"))?.length ?? 0;

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}
function cleanup(home: string): void {
  rmSync(home, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Async 双生行为
// ---------------------------------------------------------------------------

test("recoverFanoutsAsync：running 扇出标 interrupted、任务板行 fail 回队列", async () => {
  const home = tmpHome("nyra-b91-fanout-");
  try {
    const task = createKanbanTask(home, { title: "后台委派", kind: "delegate" });
    startKanbanTask(home, task.id);
    const record = createFanout(home, { title: "扇出", tasksCount: 2, kanbanTaskId: task.id });
    const report = await recoverFanoutsAsync(home);
    expect(report.interrupted).toEqual([record.id]);
    expect(report.notified).toEqual([record.id]);
    const after = getKanbanTask(home, task.id);
    expect(after.status).toBe("queued");
    expect(after.attempts).toBe(1);
    // 幂等：再回收无 running，不重复 fail。
    expect((await recoverFanoutsAsync(home)).interrupted).toEqual([]);
    expect(getKanbanTask(home, task.id).attempts).toBe(1);
  } finally {
    cleanup(home);
  }
});

test("goal Async 三件：split 建任务板行、link 拒绝幽灵关联、resume 重核退回失效项", async () => {
  const home = tmpHome("nyra-b91-goal-");
  try {
    const goal = createGoal(home, { statement: "目标", items: ["第一项", "第二项"] });
    const [first, second] = goal.checklist;
    const { item, task } = await splitChecklistItemAsync(home, goal.id, first!.id, "拆出的任务");
    expect(item.kanbanTaskId).toBe(task.id);
    expect(getKanbanTask(home, task.id).kind).toBe("task");
    await expect(linkChecklistItemAsync(home, goal.id, second!.id, "no-such-task"))
      .rejects.toThrow("找不到任务板任务");
    const linked = await linkChecklistItemAsync(home, goal.id, second!.id, task.id);
    expect(linked.kanbanTaskId).toBe(task.id);
    // 验证第一项后删掉任务板行，resume 重核应把第一项退回待做。
    verifyChecklistItem(home, goal.id, first!.id, { method: "manual", summary: "过了", passed: true });
    pauseGoal(home, goal.id);
    removeKanbanTask(home, task.id);
    const { goal: resumed, resetItems } = await resumeGoalAsync(home, goal.id);
    expect(resumed.status).toBe("active");
    expect(resetItems).toEqual(["第一项"]);
    await expect(resumeGoalAsync(home, goal.id)).rejects.toThrow("只能恢复已暂停的目标");
  } finally {
    cleanup(home);
  }
});

test("runChecksAsync：kanban_blocked 发现与同步版逐字一致", async () => {
  const home = tmpHome("nyra-b91-heartbeat-");
  try {
    const task = createKanbanTask(home, { title: "熔断任务" });
    startKanbanTask(home, task.id);
    blockKanbanTask(home, task.id, "停下等人");
    const asyncFindings = await runChecksAsync(home, ["kanban_blocked", "resume_pending"]);
    expect(asyncFindings).toEqual(runChecks(home, ["kanban_blocked", "resume_pending"]));
    expect(asyncFindings[0]!.summary).toContain(task.id);
  } finally {
    cleanup(home);
  }
});

test("reconciler Async：scan 标卡住、settle 调和、runDue 未启用跳过文案不变", async () => {
  const home = tmpHome("nyra-b91-reconciler-");
  try {
    const settings = resolveReconcilerSettings({ reconciler: { enabled: true, stuck_after_seconds: 60, max_retries: 2, scan_interval_seconds: 60 } });
    const task = createKanbanTask(home, { title: "卡住的任务" });
    startKanbanTask(home, task.id, "run-b91");
    const later = new Date(Date.now() + 3600_000);
    const providers = { now: later, runStatus: () => "running", runProgressAt: () => null, subagentHeartbeatAt: () => null };
    const report = await scanReconcilerAsync(home, { settings, providers });
    expect(report.scanned).toBe(1);
    expect(report.flagged).toEqual([task.id]);
    expect(getKanbanTask(home, task.id).stuckAt).not.toBeNull();
    // 再扫：已标记且仍卡住 -> 自动重排回队列。
    const report2 = await scanReconcilerAsync(home, { settings, providers });
    expect(report2.retried).toEqual([task.id]);
    expect(getKanbanTask(home, task.id).status).toBe("queued");
    // settle：没绑 working 任务时 found false 不报错。
    expect(await settleReconcilerRunAsync(home, "run-b91", { settings, providers }))
      .toEqual({ found: false, result: null });
    // reconcileOneAsync 非 working 直接 ok。
    const queued = getKanbanTask(home, task.id);
    expect((await reconcileOneAsync(home, queued, settings, providers)).detail)
      .toBe("不是 working 状态，看门狗不管");
    // runDue 未启用跳过（默认配置）。
    const home2 = tmpHome("nyra-b91-reconciler-off-");
    try {
      const skipped = await runDueReconciliationsAsync(home2);
      expect(skipped.skipped).toContain("看门狗未启用");
    } finally {
      cleanup(home2);
    }
  } finally {
    cleanup(home);
  }
});

test("requestSubagentStopAsync：记请求并把绑定的 working 任务送 review", async () => {
  const home = tmpHome("nyra-b91-resume-");
  try {
    registerSubagentRun(home, { runId: "run-b91-stop" });
    const task = createKanbanTask(home, { title: "子任务" });
    startKanbanTask(home, task.id, "run-b91-stop");
    const report = await requestSubagentStopAsync(home, "run-b91-stop", { by: "tester", reason: "跑偏了" });
    expect(report.requested).toEqual(["run-b91-stop"]);
    expect(getKanbanTask(home, task.id).status).toBe("review");
    // 幂等：再请求记 alreadyRequested，不重复送审。
    const again = await requestSubagentStopAsync(home, "run-b91-stop", { by: "tester" });
    expect(again.alreadyRequested).toEqual(["run-b91-stop"]);
    const missing = await requestSubagentStopAsync(home, "run-missing", { by: "tester" });
    expect(missing.skipped[0]!.reason).toContain("没有这个运行");
  } finally {
    cleanup(home);
  }
});

test("buildRosterAsync/getRosterDetailAsync：delegate 任务成行且与同步版一致", async () => {
  const home = tmpHome("nyra-b91-roster-");
  try {
    const task = createKanbanTask(home, { title: "委派任务", kind: "delegate" });
    startKanbanTask(home, task.id);
    const now = new Date();
    const asyncRows = await buildRosterAsync(home, { now });
    expect(asyncRows).toEqual(buildRoster(home, { now }));
    expect(asyncRows.map((r) => r.id)).toContain(task.id);
    const detail = await getRosterDetailAsync(home, task.id);
    expect(detail.row.kanbanTaskId).toBe(task.id);
    await expect(getRosterDetailAsync(home, "no-such-row")).rejects.toThrow("花名册里没有");
  } finally {
    cleanup(home);
  }
});

test("costCaps Async 三件：pause 任务板进 paused、resume 回队列、金额未知暂停", async () => {
  const home = tmpHome("nyra-b91-caps-");
  try {
    const task = createKanbanTask(home, { title: "成本任务" });
    startKanbanTask(home, task.id);
    const ev = evaluateTieredCaps(home, { agent: "nyra" });
    const pause = await pauseForCapAsync(home, ev, { taskId: task.id });
    expect(pause.status).toBe("paused");
    expect(getKanbanTask(home, task.id).status).toBe("paused");
    // 去重：同 agent 同 scope 同日再 pause 返回同一条。
    const again = await pauseForCapAsync(home, ev, { taskId: task.id });
    expect(again.id).toBe(pause.id);
    const resumed = await resumePauseAsync(home, pause.id, "tester");
    expect(resumed.status).toBe("resumed");
    expect(getKanbanTask(home, task.id).status).toBe("queued");
    await expect(resumePauseAsync(home, pause.id, "tester")).rejects.toThrow("不能再恢复");
    // 金额未知暂停：任务 queued 也进 paused。
    const unknown = await pauseForUnknownAmountAsync(home, {
      agent: "nyra", detail: "no-pricing:test-model", taskId: task.id,
    });
    expect(unknown.scope).toBe("unknown-amount");
    expect(getKanbanTask(home, task.id).status).toBe("paused");
    await expect(pauseForUnknownAmountAsync(home, { agent: "nyra", detail: "" }))
      .rejects.toThrow("金额未知暂停须给原因");
  } finally {
    cleanup(home);
  }
});

test("publishPolicyAsync：发布落账、原因必填 fail-closed 文案不变", async () => {
  const home = tmpHome("nyra-b91-governance-");
  try {
    await expect(publishPolicyAsync(home, { reason: "" })).rejects.toThrow("发布策略须写原因");
    const task = createKanbanTask(home, { title: "在跑任务" });
    startKanbanTask(home, task.id);
    const result = await publishPolicyAsync(home, { reason: "收紧策略" });
    expect(result.policy.version).toBe(1);
    expect(result.affectedMandates).toEqual([]);
    expect(result.affectedTasks).toEqual([]);
    expect(result.notifyError).toBeNull();
    const second = await publishPolicyAsync(home, { reason: "再发布" });
    expect(second.policy.version).toBe(2);
  } finally {
    cleanup(home);
  }
});

// ---------------------------------------------------------------------------
// 静态守卫：async 上下文已切、残留同步调用清单钉死
// ---------------------------------------------------------------------------

test("静态守卫：agent 后台扇出全走 kanban Async 面", () => {
  const agent = readSrc("src/agent.ts");
  for (const name of ["createKanbanTaskAsync", "startKanbanTaskAsync", "verifyKanbanTaskAsync",
    "completeKanbanTaskAsync", "failKanbanTaskAsync"]) {
    expect(agent, name).toContain(name);
  }
  for (const name of ["createKanbanTask", "startKanbanTask", "verifyKanbanTask",
    "completeKanbanTask", "failKanbanTask", "getKanbanTask", "listKanbanTasks"]) {
    expect(count(agent, name), name).toBe(0);
  }
});

test("静态守卫：heartbeat/resume 的 async 入口已切 Async 双生", () => {
  const heartbeat = readSrc("src/heartbeat.ts");
  expect(heartbeat).toContain("await runChecksAsync(home, gate.monitor.checks)");
  expect(heartbeat).toContain("await prepareHeartbeatRunAsync(home, agent, opts)");
  const resume = readSrc("src/resume.ts");
  expect(resume).toContain("await requestSubagentStopAsync(resolvedHome, runId");
  expect(count(resume, "requestSubagentStop")).toBe(1); // 只剩同步定义本身
});

test("静态守卫：Async 双生清单存在", () => {
  const twins: Array<[string, string[]]> = [
    ["src/fanout.ts", ["recoverFanoutsAsync"]],
    ["src/goal.ts", ["resumeGoalAsync", "linkChecklistItemAsync", "splitChecklistItemAsync"]],
    ["src/heartbeat.ts", ["runChecksAsync"]],
    ["src/reconciler.ts", ["reconcileOneAsync", "scanReconcilerAsync", "runDueReconciliationsAsync", "settleReconcilerRunAsync"]],
    ["src/resume.ts", ["requestSubagentStopAsync"]],
    ["src/roster.ts", ["buildRosterAsync", "getRosterDetailAsync"]],
    ["src/costCaps.ts", ["pauseForCapAsync", "pauseForUnknownAmountAsync", "resumePauseAsync"]],
    ["src/governance.ts", ["publishPolicyAsync"]],
  ];
  for (const [path, names] of twins) {
    const src = readSrc(path);
    for (const name of names) {
      expect(src, `${path} ${name}`).toContain(`export async function ${name}(`);
    }
  }
});

test("静态守卫：残留同步 kanban 调用清单钉死（同步定义/handler/回调）", () => {
  // 每文件残留 = 同步公开定义内部互调 + 同步 CLI handler 显示读，逐项钉数。
  const residual: Array<[string, Record<string, number>]> = [
    // recoverFanouts 同步定义内部 get+fail 各 1。
    ["src/fanout.ts", { getKanbanTask: 1, failKanbanTask: 1 }],
    // resumeGoal/link/split 同步定义内部各 1。
    ["src/goal.ts", { loadKanbanStore: 1, getKanbanTask: 1, createKanbanTask: 1 }],
    // runChecks 同步定义内部 1。
    ["src/heartbeat.ts", { listKanbanTasks: 1 }],
    // set/clear/bump 同步小段 load+save 各 3；reconcileOne 同步执行器 fail 2/block 1；
    // scan/settle 同步定义 list 各 1 + handleReconciler status 显示读 2。
    ["src/reconciler.ts", { loadKanbanStore: 3, saveKanbanStore: 3, failKanbanTask: 2, blockKanbanTask: 1, listKanbanTasks: 4 }],
    // routeKanbanTaskToReview 同步定义内部 list+request 各 1。
    ["src/resume.ts", { listKanbanTasks: 1, requestKanbanReview: 1 }],
    // buildRoster 同步定义内部 1。
    ["src/roster.ts", { listKanbanTasks: 1 }],
    // pause/unknown/resume 同步锁定段 get 3、pause 2、resume 1。
    ["src/costCaps.ts", { getKanbanTask: 3, pauseKanbanTask: 2, resumeKanbanTask: 1 }],
    // publishPolicy 同步通知读 1。
    ["src/governance.ts", { listKanbanTasks: 1 }],
  ];
  const allSync = ["createKanbanTask", "startKanbanTask", "verifyKanbanTask", "completeKanbanTask",
    "failKanbanTask", "getKanbanTask", "loadKanbanStore", "saveKanbanStore", "listKanbanTasks",
    "blockKanbanTask", "pauseKanbanTask", "resumeKanbanTask", "requestKanbanReview",
    "decideKanbanReview", "resetKanbanTask", "removeKanbanTask", "kanbanTick", "sweepStaleWorking"];
  for (const [path, expected] of residual) {
    const src = readSrc(path);
    for (const name of allSync) {
      expect(count(src, name), `${path} ${name}`).toBe(expected[name] ?? 0);
    }
    // 新改文件用户可见文字不含 angel 子串。
    expect(src.toLowerCase(), path).not.toContain("angel");
  }
  expect(readSrc("src/agent.ts").toLowerCase()).not.toContain("angel");
});
