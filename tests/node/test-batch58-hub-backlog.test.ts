// tests/node/test-batch58-hub-backlog.test.ts — 第 58 批：Hub 非终态
// 积压上限守卫。准入闸（任务全局/单目标/单来源、审批全局/单 origin/
// 单 task）、过期收尾（任务 timeout、审批 expired、旧 pending 推导）、
// 终态不丢、幂等不占名额、入站时间钳制与 nack、pendingSends 上限
// 满时不推进标记、resultSummary 截断、拒绝事件只记计数/原因。
// 上限数值用 NYRA_LIMIT_HUB_* 环境变量调小后测逻辑，默认值单独断言。
import { test, expect } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyHubTaskResult,
  createHubTask,
  decideHubApproval,
  finishHubTask,
  hubBacklogLimits,
  HubBacklogLimitError,
  pendingHubApprovals,
  readHubApprovals,
  readHubTasks,
  registerHubDevice,
  requestHubApproval,
  setDeviceRemoteControl,
  sweepHubBacklog,
  HUB_APPROVAL_TTL_MS,
  HUB_TASK_TIMEOUT_MS,
} from "../../src/hub.ts";
import { HubSession, type HubFrame } from "../../src/hubTransport.ts";
import { RunStore } from "../../src/runs.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** 临时设 env 跑 fn，跑完恢复（上限现读 env，改完立即生效）。 */
function withEnv<T>(env: Record<string, string>, fn: () => T): T {
  const saved = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(env)) {
    saved.set(k, process.env[k]);
    process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function collectEvents(home: string): Record<string, unknown>[] {
  const store = new RunStore(join(home, "runs"));
  const out: Record<string, unknown>[] = [];
  for (const s of store.list()) out.push(...store.readEvents(s.run_id));
  return out;
}

test("B58 默认上限：任务 256/8/32、审批 128/32/8、审批 TTL 15 分钟", () => {
  const keys = [
    "NYRA_LIMIT_HUB_TASKS", "NYRA_LIMIT_HUB_TASKS_PER_TARGET", "NYRA_LIMIT_HUB_TASKS_PER_SOURCE",
    "NYRA_LIMIT_HUB_APPROVALS", "NYRA_LIMIT_HUB_APPROVALS_PER_ORIGIN", "NYRA_LIMIT_HUB_APPROVALS_PER_TASK",
    "NYRA_LIMIT_HUB_APPROVAL_TTL_MS",
  ];
  const saved = keys.map((k) => process.env[k]);
  for (const k of keys) delete process.env[k];
  try {
    expect(hubBacklogLimits()).toEqual({
      tasksGlobal: 256, tasksPerTarget: 8, tasksPerSource: 32,
      approvalsGlobal: 128, approvalsPerOrigin: 32, approvalsPerTask: 8,
      approvalTtlMs: HUB_APPROVAL_TTL_MS,
    });
  } finally {
    keys.forEach((k, i) => {
      if (saved[i] === undefined) delete process.env[k];
      else process.env[k] = saved[i];
    });
  }
});

test("B58 任务洪泛：单目标满抛类型化错误，已有条目不淘汰，幂等命中不占名额", () => {
  const home = tmpHome("hub58-task-target-");
  withEnv({ NYRA_LIMIT_HUB_TASKS_PER_TARGET: "3" }, () => {
    const made = [0, 1, 2].map((i) =>
      createHubTask(home, { conversationId: `c${i}`, turnId: `t${i}`, targetDevice: "dev-a", text: "做事" }));
    let caught: unknown = null;
    try {
      createHubTask(home, { conversationId: "c3", turnId: "t3", targetDevice: "dev-a", text: "做事" });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(HubBacklogLimitError);
    const e = caught as HubBacklogLimitError;
    expect(e.scope).toBe("target");
    expect(e.limit).toBe(3);
    expect(e.current).toBe(3);
    expect(e.message).toContain("NYRA_LIMIT_HUB_TASKS_PER_TARGET");
    // 已有条目一条不少、状态没被动过。
    const tasks = readHubTasks(home);
    expect(tasks).toHaveLength(3);
    expect(tasks.every((t) => t.status === "queued")).toBe(true);
    // 幂等命中（同 turn+目标）满额时照样返回已有条目，不抛、不新增。
    const again = createHubTask(home, { conversationId: "c0", turnId: "t0", targetDevice: "dev-a", text: "做事" });
    expect(again.taskId).toBe(made[0]!.taskId);
    expect(readHubTasks(home)).toHaveLength(3);
    // 换个目标不受单目标上限影响。
    createHubTask(home, { conversationId: "c9", turnId: "t9", targetDevice: "dev-b", text: "做事" });
    expect(readHubTasks(home)).toHaveLength(4);
  });
  // 拒绝事件只记计数/原因，不记正文。
  const rejected = collectEvents(home).filter((e) => e.type === "hub_task_rejected");
  expect(rejected).toHaveLength(1);
  expect(rejected[0]).toMatchObject({ scope: "target", limit: 3, current: 3 });
  expect(JSON.stringify(rejected[0])).not.toContain("做事");
});

test("B58 任务洪泛：全局与单来源上限各自生效", () => {
  const home = tmpHome("hub58-task-global-");
  withEnv({ NYRA_LIMIT_HUB_TASKS: "4", NYRA_LIMIT_HUB_TASKS_PER_TARGET: "100", NYRA_LIMIT_HUB_TASKS_PER_SOURCE: "100" }, () => {
    for (let i = 0; i < 4; i++) {
      createHubTask(home, { conversationId: `c${i}`, turnId: `t${i}`, targetDevice: `dev-${i}`, text: "x" });
    }
    expect(() => createHubTask(home, { conversationId: "cx", turnId: "tx", targetDevice: "dev-x", text: "x" }))
      .toThrow("NYRA_LIMIT_HUB_TASKS");
    expect(readHubTasks(home)).toHaveLength(4);
  });
  const home2 = tmpHome("hub58-task-source-");
  withEnv({ NYRA_LIMIT_HUB_TASKS_PER_SOURCE: "2", NYRA_LIMIT_HUB_TASKS_PER_TARGET: "100" }, () => {
    createHubTask(home2, { conversationId: "c1", turnId: "t1", targetDevice: "dev-a", text: "x", fromDevice: "手机" });
    createHubTask(home2, { conversationId: "c2", turnId: "t2", targetDevice: "dev-b", text: "x", fromDevice: "手机" });
    let caught: unknown = null;
    try {
      createHubTask(home2, { conversationId: "c3", turnId: "t3", targetDevice: "dev-c", text: "x", fromDevice: "手机" });
    } catch (err) {
      caught = err;
    }
    expect((caught as HubBacklogLimitError).scope).toBe("source");
    // 别的来源不受影响。
    createHubTask(home2, { conversationId: "c4", turnId: "t4", targetDevice: "dev-c", text: "x", fromDevice: "平板" });
  });
});

test("B58 审批洪泛：单 task/单 origin/全局上限，幂等 approvalId 不占名额", () => {
  const home = tmpHome("hub58-approval-");
  withEnv({ NYRA_LIMIT_HUB_APPROVALS_PER_TASK: "2" }, () => {
    const a1 = requestHubApproval(home, {
      approvalId: "ap-1", taskId: "task-1", conversationId: "c", originDevice: "dev-a", tool: "shell", summary: "跑命令",
    });
    expect(a1.expiresAt).toBeTruthy();
    expect(Date.parse(a1.expiresAt!) - Date.parse(a1.createdAt)).toBe(HUB_APPROVAL_TTL_MS);
    requestHubApproval(home, { taskId: "task-1", conversationId: "c", originDevice: "dev-b", tool: "shell", summary: "跑命令" });
    let caught: unknown = null;
    try {
      requestHubApproval(home, { taskId: "task-1", conversationId: "c", originDevice: "dev-c", tool: "shell", summary: "跑命令" });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(HubBacklogLimitError);
    expect((caught as HubBacklogLimitError).scope).toBe("task");
    expect((caught as HubBacklogLimitError).message).toContain("NYRA_LIMIT_HUB_APPROVALS_PER_TASK");
    expect(readHubApprovals(home)).toHaveLength(2);
    // 幂等命中满额时返回已有条目。
    const again = requestHubApproval(home, {
      approvalId: "ap-1", taskId: "task-1", conversationId: "c", originDevice: "dev-a", tool: "shell", summary: "跑命令",
    });
    expect(again.approvalId).toBe("ap-1");
    expect(readHubApprovals(home)).toHaveLength(2);
  });
  const rejected = collectEvents(home).filter((e) => e.type === "hub_approval_rejected");
  expect(rejected).toHaveLength(1);
  expect(rejected[0]).toMatchObject({ scope: "task", limit: 2, current: 2 });
  expect(JSON.stringify(rejected[0])).not.toContain("跑命令");

  const home2 = tmpHome("hub58-approval-origin-");
  withEnv({ NYRA_LIMIT_HUB_APPROVALS_PER_ORIGIN: "2", NYRA_LIMIT_HUB_APPROVALS: "3" }, () => {
    requestHubApproval(home2, { taskId: "t1", conversationId: "c", originDevice: "dev-a", tool: "x", summary: "s" });
    requestHubApproval(home2, { taskId: "t2", conversationId: "c", originDevice: "dev-a", tool: "x", summary: "s" });
    expect(() => requestHubApproval(home2, { taskId: "t3", conversationId: "c", originDevice: "dev-a", tool: "x", summary: "s" }))
      .toThrow("NYRA_LIMIT_HUB_APPROVALS_PER_ORIGIN");
    requestHubApproval(home2, { taskId: "t3", conversationId: "c", originDevice: "dev-b", tool: "x", summary: "s" });
    expect(() => requestHubApproval(home2, { taskId: "t4", conversationId: "c", originDevice: "dev-c", tool: "x", summary: "s" }))
      .toThrow("NYRA_LIMIT_HUB_APPROVALS");
    expect(pendingHubApprovals(home2)).toHaveLength(3);
  });
});

test("B58 过期收尾：任务 timeout、审批 expired，终态不丢不可迁出", () => {
  const home = tmpHome("hub58-sweep-");
  const t0 = Date.now() - HUB_TASK_TIMEOUT_MS - 1000;
  // 先建 fresh 再建过期任务：反过来建 fresh 时准入收尾会先把过期
  // 任务收掉（那条路径在「准入先收尾过期」用例里单独测）。
  const fresh = createHubTask(home, { conversationId: "c", turnId: "t2", targetDevice: "dev-a", text: "x" });
  const task = createHubTask(home, { conversationId: "c", turnId: "t1", targetDevice: "dev-a", text: "x", now: t0 });
  const approval = requestHubApproval(home, {
    taskId: task.taskId, conversationId: "c", originDevice: "dev-a", tool: "x", summary: "s",
    now: Date.now() - HUB_APPROVAL_TTL_MS - 1000,
  });
  const outcome = sweepHubBacklog(home);
  expect(outcome).toEqual({ tasksTimedOut: 1, approvalsExpired: 1 });
  const tasks = readHubTasks(home);
  expect(tasks.find((t) => t.taskId === task.taskId)?.status).toBe("timeout");
  expect(tasks.find((t) => t.taskId === fresh.taskId)?.status).toBe("queued");
  expect(readHubApprovals(home).find((a) => a.approvalId === approval.approvalId)?.status).toBe("expired");
  // 再 sweep 不重复收尾；终态任务 finish 盖不掉 timeout。
  expect(sweepHubBacklog(home)).toEqual({ tasksTimedOut: 0, approvalsExpired: 0 });
  const finished = finishHubTask(home, task.taskId, "迟到的结果");
  expect(finished?.status).toBe("timeout");
  expect(finished?.resultSummary).not.toBe("迟到的结果");
  // 过期审批 decide 不得批准。
  expect(decideHubApproval(home, approval.approvalId, true)).toBeNull();
  expect(readHubApprovals(home).find((a) => a.approvalId === approval.approvalId)?.status).toBe("expired");
});

test("B58 decide 过期 pending：先收尾 expired 再返回 null，不批准", () => {
  const home = tmpHome("hub58-decide-expired-");
  const approval = requestHubApproval(home, {
    taskId: "t1", conversationId: "c", originDevice: "dev-a", tool: "x", summary: "s",
  });
  const later = Date.now() + HUB_APPROVAL_TTL_MS + 1000;
  // 还没 sweep 时 pending 列表已不含它。
  expect(pendingHubApprovals(home, later)).toHaveLength(0);
  expect(decideHubApproval(home, approval.approvalId, true, "dev-b", later)).toBeNull();
  const after = readHubApprovals(home).find((a) => a.approvalId === approval.approvalId);
  expect(after?.status).toBe("expired");
  expect(after?.decidedAt).toBe(new Date(later).toISOString());
});

test("B58 旧 pending（无 expiresAt）按 createdAt+TTL 推导过期", () => {
  const home = tmpHome("hub58-legacy-approval-");
  mkdirSync(join(home, ".nyra"), { recursive: true });
  const old = {
    approvalId: "legacy-1", taskId: "t1", conversationId: "c", originDevice: "dev-a",
    tool: "x", summary: "s", target: null, status: "pending",
    createdAt: new Date(Date.now() - HUB_APPROVAL_TTL_MS - 5000).toISOString(),
    decidedAt: null, notifyDevice: null,
  };
  appendFileSync(join(home, ".nyra", "hub-approvals.jsonl"), JSON.stringify(old) + "\n");
  expect(pendingHubApprovals(home)).toHaveLength(0);
  expect(sweepHubBacklog(home).approvalsExpired).toBe(1);
  expect(readHubApprovals(home)[0]?.status).toBe("expired");
});

test("B58 准入先收尾过期：过期任务不占名额", () => {
  const home = tmpHome("hub58-admission-sweep-");
  withEnv({ NYRA_LIMIT_HUB_TASKS_PER_TARGET: "1" }, () => {
    const stale = createHubTask(home, {
      conversationId: "c", turnId: "t1", targetDevice: "dev-a", text: "x",
      now: Date.now() - HUB_TASK_TIMEOUT_MS - 1000,
    });
    // 单目标上限 1，但旧任务已过期：新任务准入时先收尾，不被拒。
    const next = createHubTask(home, { conversationId: "c", turnId: "t2", targetDevice: "dev-a", text: "x" });
    expect(next.status).toBe("queued");
    expect(readHubTasks(home).find((t) => t.taskId === stale.taskId)?.status).toBe("timeout");
  });
});

test("B58 resultSummary 落账截 20000 字（finish 与回传结果）", () => {
  const home = tmpHome("hub58-summary-");
  const t1 = createHubTask(home, { conversationId: "c", turnId: "t1", targetDevice: "dev-a", text: "x" });
  const done = finishHubTask(home, t1.taskId, "长".repeat(25000));
  expect(done?.resultSummary).toHaveLength(20000);
  const t2 = createHubTask(home, { conversationId: "c", turnId: "t2", targetDevice: "dev-a", text: "x" });
  const applied = applyHubTaskResult(home, t2.taskId, "done", "y".repeat(21000));
  expect(applied?.resultSummary).toHaveLength(20000);
  expect(readHubTasks(home).every((t) => (t.resultSummary?.length ?? 0) <= 20000)).toBe(true);
});

function makeSession(home: string, errors: string[]): { session: HubSession; selfId: string } {
  const self = registerHubDevice(home, { name: "本机", kind: "computer" });
  setDeviceRemoteControl(home, self.id, true);
  registerHubDevice(home, { name: "手机", kind: "phone" });
  const session = new HubSession(home, {
    url: "ws://127.0.0.1:1",
    device: { ...self, remoteControl: true },
    onError: (m) => errors.push(m),
  });
  return { session, selfId: self.id };
}

test("B58 入站时间钳制：created_at 钳进窗口，deadline 以接收时刻起算", () => {
  const home = tmpHome("hub58-clamp-");
  const errors: string[] = [];
  const { session } = makeSession(home, errors);
  const handle = (session as unknown as { handleFrameInner: (f: HubFrame) => void }).handleFrameInner.bind(session);
  const before = Date.now();
  // 发送方报 1 小时后：钳到接收+60 秒，deadline 仍是接收+15 分钟（不是 +1 小时）。
  handle({
    type: "task", from: "手机", to: "本机", task_id: "in-future", conversation_id: "c",
    turn_id: "turn-future", text: "x", start_app: null,
    created_at: new Date(before + 60 * 60 * 1000).toISOString(),
  });
  // 发送方报 1 小时前：钳到接收-15 分钟，deadline 仍从接收起算（不落地即超时）。
  handle({
    type: "task", from: "手机", to: "本机", task_id: "in-past", conversation_id: "c",
    turn_id: "turn-past", text: "x", start_app: null,
    created_at: new Date(before - 60 * 60 * 1000).toISOString(),
  });
  const after = Date.now();
  const tasks = readHubTasks(home);
  const future = tasks.find((t) => t.taskId === "in-future")!;
  expect(Date.parse(future.createdAt)).toBeGreaterThanOrEqual(before + 60_000 - 1000);
  expect(Date.parse(future.createdAt)).toBeLessThanOrEqual(after + 60_000);
  expect(Date.parse(future.deadlineAt)).toBeGreaterThanOrEqual(before + HUB_TASK_TIMEOUT_MS - 1000);
  expect(Date.parse(future.deadlineAt)).toBeLessThanOrEqual(after + HUB_TASK_TIMEOUT_MS);
  const past = tasks.find((t) => t.taskId === "in-past")!;
  expect(Date.parse(past.createdAt)).toBeGreaterThanOrEqual(before - HUB_TASK_TIMEOUT_MS - 1000);
  expect(Date.parse(past.createdAt)).toBeLessThanOrEqual(after - HUB_TASK_TIMEOUT_MS + 1000);
  expect(Date.parse(past.deadlineAt)).toBeGreaterThanOrEqual(before + HUB_TASK_TIMEOUT_MS - 1000);
  expect(past.status).toBe("queued");
  expect(errors).toEqual([]);
});

test("B58 入站洪泛拒绝走 nack 路径：不崩、不落账、onError 明示上限", () => {
  const home = tmpHome("hub58-inbound-flood-");
  const errors: string[] = [];
  const { session, selfId } = makeSession(home, errors);
  const handle = (session as unknown as { handleFrameInner: (f: HubFrame) => void }).handleFrameInner.bind(session);
  withEnv({ NYRA_LIMIT_HUB_TASKS_PER_TARGET: "2" }, () => {
    createHubTask(home, { conversationId: "c", turnId: "t1", targetDevice: selfId, text: "x", fromDevice: "手机" });
    createHubTask(home, { conversationId: "c", turnId: "t2", targetDevice: selfId, text: "x", fromDevice: "手机" });
    // 第三条入站超单目标上限：handleFrameInner 不抛（拒绝路径回 nack）。
    handle({
      type: "task", from: "手机", to: "本机", task_id: "in-3", conversation_id: "c",
      turn_id: "turn-3", text: "x", start_app: null, created_at: new Date().toISOString(),
    });
    expect(readHubTasks(home).some((t) => t.taskId === "in-3")).toBe(false);
    expect(readHubTasks(home)).toHaveLength(2);
    expect(errors.some((m) => m.includes("NYRA_LIMIT_HUB_TASKS_PER_TARGET"))).toBe(true);
  });
});

test("B58 pendingSends 满：不排队、tick 不推进标记、onError 明示", () => {
  const home = tmpHome("hub58-pending-sends-");
  const errors: string[] = [];
  const { session } = withEnv(
    { NYRA_LIMIT_HUB_PENDING_SENDS: "2", NYRA_LIMIT_HUB_PENDING_SENDS_PER_TARGET: "1" },
    () => makeSession(home, errors),
  );
  const inner = session as unknown as {
    queueSend: (key: string, frame: HubFrame) => boolean;
    tick: () => void;
    pendingSends: Map<string, unknown>;
    taskStatus: Map<string, string>;
  };
  // 先占满单目标（手机）名额。
  expect(inner.queueSend("prefill", {
    type: "task_result", from: "本机", to: "手机", task_id: "prefill", status: "done", summary: "",
  })).toBe(true);
  expect(inner.queueSend("overflow", {
    type: "task_result", from: "本机", to: "手机", task_id: "overflow", status: "done", summary: "",
  })).toBe(false);
  expect(inner.pendingSends.size).toBe(1);
  expect(errors.some((m) => m.includes("NYRA_LIMIT_HUB_PENDING_SENDS"))).toBe(true);

  // 一条从手机来的任务在本机终态：tick 想发结果回手机但队列满，
  // 标记必须停在 queued（下一 tick 重试），不能推进成 done。
  const task = createHubTask(home, {
    conversationId: "c", turnId: "t1", targetDevice: "dev-self", text: "x", fromDevice: "手机",
  });
  inner.taskStatus.set(task.taskId, "queued");
  finishHubTask(home, task.taskId, "做完了");
  inner.tick();
  expect(inner.taskStatus.get(task.taskId)).toBe("queued");
  expect(inner.pendingSends.has(`result:${task.taskId}`)).toBe(false);
  // 腾出名额后下一 tick 正常排队并推进标记。
  inner.pendingSends.delete("prefill");
  inner.tick();
  expect(inner.taskStatus.get(task.taskId)).toBe("done");
  expect(inner.pendingSends.has(`result:${task.taskId}`)).toBe(true);
});
