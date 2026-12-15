// tests/node/test-hub.test.ts — 第 3 批 Hub v1（nanoMuse 第 1 件 + Mika P13/P8/P9/P14）：
// 设备注册、task 信封（幂等、15 分钟上限、busy/stop）、审批回原设备、
// @设备名指派、Remote control 开关、设备租约、回起始 App、定时任务回原会话。
import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  acquireHubLease,
  createHubTask,
  decideHubApproval,
  findHubDeviceByName,
  finishHubTask,
  isDeviceBusy,
  isHubTaskExpired,
  parseDeviceMention,
  pendingHubApprovals,
  readHubDevices,
  registerHubDevice,
  releaseHubLease,
  requestHubApproval,
  resolveMentionedDevice,
  setDeviceRemoteControl,
  deviceInfoOnly,
  stopHubTask,
  HUB_TASK_TIMEOUT_MS,
} from "../../src/hub.ts";
import { readScheduleReturns, recordScheduleReturns, runDueTasks, validateTask } from "../../src/scheduler.ts";
import { handleHub } from "../../src/hubCli.ts";
import { RunStore } from "../../src/runs.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

// —— 设备注册 ——

test("H1 注册设备：同名只更新不重复建，名字是 @设备名 的键", () => {
  const home = tmpHome("hub-h1-");
  const d1 = registerHubDevice(home, { name: "家里电脑", kind: "computer", capabilities: ["screen"] });
  expect(d1.name).toBe("家里电脑");
  // 第 51 批：新设备 Remote control 默认关，须显式打开才接远程任务。
  expect(d1.remoteControl).toBe(false);
  const d2 = registerHubDevice(home, { name: "家里电脑", kind: "computer", capabilities: ["screen", "approve"] });
  expect(d2.id).toBe(d1.id);
  // 同名重新注册不擅自打开 Remote control（旧条目开关保持不变）。
  expect(d2.remoteControl).toBe(false);
  expect(readHubDevices(home)).toHaveLength(1);
  expect(readHubDevices(home)[0].capabilities).toEqual(["screen", "approve"]);
  expect(findHubDeviceByName(home, "家里电脑")?.id).toBe(d1.id);
  expect(findHubDeviceByName(home, "不存在的设备")).toBeNull();
});

test("H2 设备名不能为空", () => {
  const home = tmpHome("hub-h2-");
  expect(() => registerHubDevice(home, { name: "  " })).toThrow("设备名不能为空");
});

// —— @设备名 指派 ——

test("H3 @设备名 解析：开头与句中都能解析，没有返回 null", () => {
  expect(parseDeviceMention("@家里电脑 帮我看看")).toBe("家里电脑");
  expect(parseDeviceMention("把这个发给 @我的vivo")).toBe("我的vivo");
  expect(parseDeviceMention("没有设备名")).toBeNull();
});

test("H4 @设备名 指派：找得到就指派，找不到不猜、不默认发给别人", () => {
  const home = tmpHome("hub-h4-");
  registerHubDevice(home, { name: "家里电脑", kind: "computer" });
  expect(resolveMentionedDevice(home, "@家里电脑 帮我看看")?.kind).toBe("computer");
  expect(resolveMentionedDevice(home, "@不存在的设备 帮我看看")).toBeNull();
  expect(resolveMentionedDevice(home, "没有 @")).toBeNull();
});

// —— task 信封 ——

test("H5 task 信封：15 分钟上限，同一个 turn_id + 目标设备只建一条（幂等）", () => {
  const home = tmpHome("hub-h5-");
  const device = registerHubDevice(home, { name: "家里电脑", kind: "computer" });
  const now = Date.now();
  const t1 = createHubTask(home, {
    conversationId: "conv-1", turnId: "turn-1", targetDevice: device.id, text: "帮我看看", startApp: "微信", now,
  });
  expect(new Date(t1.deadlineAt).getTime() - now).toBe(HUB_TASK_TIMEOUT_MS);
  expect(t1.status).toBe("queued");
  const t2 = createHubTask(home, {
    conversationId: "conv-1", turnId: "turn-1", targetDevice: device.id, text: "帮我看看", now: now + 1000,
  });
  expect(t2.taskId).toBe(t1.taskId);
  const t3 = createHubTask(home, {
    conversationId: "conv-1", turnId: "turn-2", targetDevice: device.id, text: "另一件事", now,
  });
  expect(t3.taskId).not.toBe(t1.taskId);
});

test("H6 task 过期：过了 15 分钟算 timeout；做完回起始 App", () => {
  const home = tmpHome("hub-h6-");
  const device = registerHubDevice(home, { name: "家里电脑", kind: "computer" });
  const now = Date.now();
  const t = createHubTask(home, {
    conversationId: "conv-1", turnId: "turn-1", targetDevice: device.id, text: "帮我看看", startApp: "微信", now,
  });
  expect(isHubTaskExpired(t, now + HUB_TASK_TIMEOUT_MS - 1000)).toBe(false);
  expect(isHubTaskExpired(t, now + HUB_TASK_TIMEOUT_MS + 1000)).toBe(true);
  const done = finishHubTask(home, t.taskId, "看完了");
  expect(done?.status).toBe("done");
  expect(done?.returnTo).toBe("微信");
  expect(done?.resultSummary).toBe("看完了");
});

test("H7 设备正忙：已有未完成的任务时报 busy，不排队抢；停掉后不忙", () => {
  const home = tmpHome("hub-h7-");
  const device = registerHubDevice(home, { name: "家里电脑", kind: "computer" });
  expect(isDeviceBusy(home, device.id)).toBe(false);
  const t = createHubTask(home, { conversationId: "c", turnId: "t1", targetDevice: device.id, text: "做事" });
  expect(isDeviceBusy(home, device.id)).toBe(true);
  const stopped = stopHubTask(home, t.taskId, "用户叫停");
  expect(stopped?.status).toBe("stopped");
  expect(stopped?.resultSummary).toBe("用户叫停");
  expect(isDeviceBusy(home, device.id)).toBe(false);
});

// —— 审批回原设备 ——

test("H8 审批回原设备：提问设备记下来，决定后原设备可读到；已决定的不再改", () => {
  const home = tmpHome("hub-h8-");
  const a = requestHubApproval(home, {
    taskId: "task-1", conversationId: "conv-1", originDevice: "device-phone",
    tool: "http_post", summary: "发个请求", target: "https://example.com",
  });
  expect(a.status).toBe("pending");
  expect(pendingHubApprovals(home)).toHaveLength(1);
  const decided = decideHubApproval(home, a.approvalId, true);
  expect(decided?.status).toBe("approved");
  expect(decided?.originDevice).toBe("device-phone");
  expect(decided?.decidedAt).not.toBeNull();
  expect(pendingHubApprovals(home)).toHaveLength(0);
  expect(decideHubApproval(home, a.approvalId, false)).toBeNull();
  expect(decideHubApproval(home, "不存在的 id", true)).toBeNull();
});

// —— Remote control 开关 ——

test("H9 Remote control 关了的设备只回 info，不接任务", () => {
  const home = tmpHome("hub-h9-");
  const device = registerHubDevice(home, { name: "家里电脑", kind: "computer", remoteControl: false });
  expect(deviceInfoOnly(device)).toBe(true);
  const updated = setDeviceRemoteControl(home, device.id, true);
  expect(updated?.remoteControl).toBe(true);
  expect(deviceInfoOnly(updated!)).toBe(false);
  expect(setDeviceRemoteControl(home, "不存在的 id", true)).toBeNull();
});

// —— 设备租约 ——

test("H10 设备租约：一个设备同时只租给一个会话；过期自动释放", () => {
  const home = tmpHome("hub-h10-");
  const device = registerHubDevice(home, { name: "家里电脑", kind: "computer" });
  const now = Date.now();
  const lease = acquireHubLease(home, device.id, "session-a", now);
  expect(lease).not.toBeNull();
  expect(acquireHubLease(home, device.id, "session-a", now + 1000)).toEqual(lease);
  expect(acquireHubLease(home, device.id, "session-b", now + 1000)).toBeNull();
  expect(releaseHubLease(home, device.id, "session-b")).toBe(false);
  expect(releaseHubLease(home, device.id, "session-a")).toBe(true);
  expect(acquireHubLease(home, device.id, "session-b", now + 2000)).not.toBeNull();
  // 过期租约自动释放：16 分钟后，别人能拿。
  expect(acquireHubLease(home, device.id, "session-c", now + 2000 + 16 * 60 * 1000)).not.toBeNull();
});

// —— Mika P8：定时任务回原会话 ——

test("H11 定时任务 conversation_id：校验通过才收，跑完结果带回会话 id", async () => {
  const task = validateTask({
    name: "早报", prompt: "汇总", every_seconds: 3600, conversation_id: "conv-abc",
  });
  expect(task.conversation_id).toBe("conv-abc");
  const noConv = validateTask({ name: "早报", prompt: "汇总", every_seconds: 3600 });
  expect(noConv.conversation_id).toBeNull();
  expect(() => validateTask({
    name: "早报", prompt: "汇总", every_seconds: 3600, conversation_id: "x".repeat(201),
  })).toThrow();
  const results = await runDueTasks(
    { tasks: [{ name: "早报", prompt: "汇总", every_seconds: 60, enabled: true, conversation_id: "conv-abc" }] },
    async () => "汇总完了",
    new Date(),
  );
  expect(results).toHaveLength(1);
  expect(results[0].conversation_id).toBe("conv-abc");
  expect(results[0].status).toBe("ok");
});

test("H12 定时任务回执：带 conversation_id 的才记账，没带的不记", () => {
  const home = tmpHome("hub-h12-");
  const receipts = recordScheduleReturns(home, [
    { name: "早报", status: "ok", summary: "汇总完了", conversation_id: "conv-abc" },
    { name: "巡店", status: "ok", summary: "无变化", conversation_id: null },
  ]);
  expect(receipts).toHaveLength(1);
  expect(receipts[0].task).toBe("早报");
  expect(receipts[0].conversation_id).toBe("conv-abc");
  const saved = readScheduleReturns(home);
  expect(saved).toHaveLength(1);
  expect(saved[0].summary).toBe("汇总完了");
  expect(recordScheduleReturns(home, [])).toHaveLength(0);
});

// —— 新运行事件注册 ——

test("H14 第 3 批 24 个新事件已注册进 EVENT_FIELDS：appendEvent 不抛错", () => {
  const home = tmpHome("hub-h14-");
  const store = new RunStore(join(home, "runs"));
  const runId = store.create("Hub 事件测试", "sess-1", home, "normal", 10).run_id;
  const events: Array<[string, Record<string, unknown>]> = [
    ["hub_device_registered", { device_id: "d1", kind: "phone" }],
    ["hub_task_created", { task_id: "t1", conversation_id: "c1", turn_id: "turn-1", device_id: "d1" }],
    ["hub_task_finished", { task_id: "t1", status: "done", device_id: "d1" }],
    ["hub_approval_requested", { approval_id: "a1", task_id: "t1", device_id: "d1" }],
    ["hub_approval_decided", { approval_id: "a1", approved: true, device_id: "d1" }],
    ["hub_lease_acquired", { device_id: "d1", session_id: "s1" }],
    ["hub_lease_released", { device_id: "d1", session_id: "s1" }],
    ["schedule_returned", { task: "早报", conversation_id: "c1", status: "ok" }],
    ["sentinel_taint_set", { tool: "read_file" }],
    ["sentinel_taint_blocked", { tool: "http_post", host: "evil.com" }],
    ["sentinel_grant_used", { tool: "write_file", target: "notes.md", scope: "session" }],
    ["sentinel_grant_revoked", { key: "write_file::notes.md" }],
    ["approval_bound", { approval_id: "a1", tool: "phone_tap", app: "微信" }],
    ["approval_recheck_failed", { approval_id: "a1", reason: "App 变了" }],
    ["classifier_decided", { tool: "write_file", tier: "balanced", decision: "allow" }],
    ["handover_done", { handover_id: "h1", app: "微信" }],
    ["handover_timeout", { handover_id: "h1", app: "微信" }],
    ["approval_card_decided", { approval_id: "a1", decision: "allowed" }],
    ["phone_skill_saved", { skill_id: "k1", app: "微信", steps: 3 }],
    ["phone_skill_stale", { skill_id: "k1", stalls: 2 }],
    ["decider_used", { option_id: "btn-next", confidence: 0.85, source: "model" }],
    ["decider_fix_saved", { skill_id: "k1", option_id: "btn-next" }],
    ["hands_rung_used", { rung: "screen", reason: "前面三档都走不通" }],
    ["hands_tap_refused", { reason: "没有元素支撑", app: "微信" }],
  ];
  expect(events).toHaveLength(24);
  for (const [type, data] of events) {
    expect(() => store.appendEvent(runId, type, data)).not.toThrow();
  }
  const types = store.readEvents(runId).map((e) => (e as { type: string }).type);
  for (const [type] of events) {
    expect(types).toContain(type);
  }
});

test("H13 nyra hub CLI：注册、派任务、Remote control 开关、批审批、错用法返回 2", async () => {
  const home = tmpHome("hub-h13-");
  expect(await handleHub([], home)).toBe(0);
  expect(await handleHub(["status"], home)).toBe(0);
  expect(await handleHub(["devices"], home)).toBe(0);
  expect(await handleHub(["register", "家里电脑", "computer"], home)).toBe(0);
  expect(await handleHub(["register"], home)).toBe(2);
  expect(await handleHub(["register", "x", "bogus-kind"], home)).toBe(2);
  // 第 51 批：注册后 Remote control 默认关，派任务先被拒；打开后才接。
  expect(await handleHub(["task", "@家里电脑", "帮我看看"], home)).toBe(2);
  expect(await handleHub(["remote", "家里电脑", "on"], home)).toBe(0);
  // 派任务：记进本地账本（没配中继，明说还没发过去）。
  expect(await handleHub(["task", "@家里电脑", "帮我看看"], home)).toBe(0);
  expect(await handleHub(["task", "@不存在的设备", "帮我看看"], home)).toBe(2);
  expect(await handleHub(["task", "@家里电脑"], home)).toBe(2);
  // Remote control 关了：不接任务。
  expect(await handleHub(["remote", "家里电脑", "off"], home)).toBe(0);
  expect(await handleHub(["task", "@家里电脑", "再帮我看看"], home)).toBe(2);
  expect(await handleHub(["remote", "家里电脑", "on"], home)).toBe(0);
  expect(await handleHub(["remote", "不存在的设备", "on"], home)).toBe(2);
  expect(await handleHub(["remote", "家里电脑"], home)).toBe(2);
  // 批审批：不存在的 id 返回 2。
  expect(await handleHub(["approve", "不存在的 id", "allow"], home)).toBe(2);
  expect(await handleHub(["approve", "x"], home)).toBe(2);
  expect(await handleHub(["card", "不存在的 id", "allow"], home)).toBe(2);
  expect(await handleHub(["bogus"], home)).toBe(2);
  // 真批一张：先建一张审批，再批掉。
  const a = requestHubApproval(home, {
    taskId: "task-1", conversationId: "conv-1", originDevice: "device-phone",
    tool: "http_post", summary: "发个请求",
  });
  expect(await handleHub(["approve", a.approvalId, "allow"], home)).toBe(0);
  expect(await handleHub(["approve", a.approvalId, "allow"], home)).toBe(2);
});
