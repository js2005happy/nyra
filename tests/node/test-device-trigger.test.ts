// tests/node/test-device-trigger.test.ts — 设备上线触发（nanoMuse N9）：
// device 来源校验、device.online 派发（入队 + 幂等 + 限流复用 dispatchEvent）、
// hub 设备刚上线才派发、同一 lastSeen 只派发一次（防抖动刷屏）、没配触发器时静默。
// 全部 mock-only：不连真实设备，派发用真实 addTask（临时 home + 临时工作目录）。
import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EventTriggerError, validateEventTrigger, saveEventTriggers, addEventTrigger,
  dispatchEvent, resetEventDispatchRateLimit, eventTriggersPath,
  type EventTrigger, type IncomingEvent,
} from "../../src/eventTriggers.ts";
import { registerHubDevice, markDeviceSeen, readHubDevices, writeHubDevices } from "../../src/hub.ts";
import { checkDeviceOnlineTriggers } from "../../src/proactivity.ts";
import { listTasks } from "../../src/tasks.ts";
import { RunStore } from "../../src/runs.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function tmpWorkdir(): string {
  return mkdtempSync(join(tmpdir(), "nyra-dev-wd-"));
}

function makeDeviceTrigger(workdir: string): EventTrigger {
  return validateEventTrigger({
    name: "设备上线提醒", source: "device", event: "device.online",
    task: "设备 {{event.payload.device_name}} 上线了，看看要不要同步点东西",
    mode: "readonly", enabled: true, workdir, max_turns: 5,
  });
}

test("DeviceTriggerTest.test_validate_accepts_device_rejects_others", () => {
  const t = validateEventTrigger({ name: "a", source: "device", event: "device.online", task: "t" });
  expect(t.source).toBe("device");
  expect(t.event).toBe("device.online");
  expect(() => validateEventTrigger({ name: "a", source: "slack", event: "x", task: "t" })).toThrow(EventTriggerError);
  expect(() => validateEventTrigger({ name: "a", source: "phone", event: "x", task: "t" })).toThrow(EventTriggerError);
});

test("DeviceTriggerTest.test_dispatch_device_online_idempotent", () => {
  const home = tmpHome("nyra-dev-");
  const workdir = tmpWorkdir();
  resetEventDispatchRateLimit();
  saveEventTriggers({ triggers: [makeDeviceTrigger(workdir)] }, eventTriggersPath(home));
  const event: IncomingEvent = {
    source: "device", eventType: "device.online", eventId: "device-online:dev-1:2026-12-09T12:00",
    receivedAt: new Date().toISOString(), actor: "家里电脑", summary: "设备上线：家里电脑（computer）",
    payload: { device_id: "dev-1", device_name: "家里电脑", kind: "computer" }, auth: "none",
  };
  const first = dispatchEvent(event, { home });
  expect(first.dispatched.length).toBe(1);
  expect(first.dispatched[0].runId).toBeTruthy();
  // 同一 eventId 再派发：幂等，跳过 duplicate，不重复入队。
  const second = dispatchEvent(event, { home });
  expect(second.dispatched.length).toBe(0);
  expect(second.skipped.length).toBe(1);
  expect(second.skipped[0].reason).toBe("duplicate");
  // 只入队了一个任务。
  expect(listTasks(new RunStore(join(home, "tasks"))).length).toBe(1);
});

test("DeviceTriggerTest.test_check_device_online_dispatches_once_per_lastseen", () => {
  const home = tmpHome("nyra-dev-");
  const workdir = tmpWorkdir();
  resetEventDispatchRateLimit();
  saveEventTriggers({ triggers: [makeDeviceTrigger(workdir)] }, eventTriggersPath(home));
  const device = registerHubDevice(home, { name: "家里电脑", kind: "computer" });
  // 没上线：不派发。
  const offline = checkDeviceOnlineTriggers(home);
  expect(offline.dispatched.length).toBe(0);
  // 上线：派发一次。
  markDeviceSeen(home, device.id);
  const first = checkDeviceOnlineTriggers(home);
  expect(first.checked).toBe(1);
  expect(first.dispatched.length).toBe(1);
  expect(first.dispatched[0].deviceId).toBe(device.id);
  // 同一 lastSeen 再查：不重复派发（防上下线抖动刷屏）。
  const second = checkDeviceOnlineTriggers(home);
  expect(second.dispatched.length).toBe(0);
  expect(second.skipped).toBe(1);
  // lastSeen 变了（2 分钟后重新上线，分钟桶也变了）：再派发一次。
  const devices = readHubDevices(home);
  const d = devices.find((x) => x.id === device.id)!;
  d.lastSeen = new Date(Date.now() + 2 * 60 * 1000).toISOString();
  d.online = true;
  writeHubDevices(home, devices);
  const third = checkDeviceOnlineTriggers(home, { now: Date.now() + 2 * 60 * 1000 });
  expect(third.dispatched.length).toBe(1);
  expect(listTasks(new RunStore(join(home, "tasks"))).length).toBe(2);
});

test("DeviceTriggerTest.test_check_device_online_no_trigger_is_quiet", () => {
  const home = tmpHome("nyra-dev-");
  const device = registerHubDevice(home, { name: "家里电脑", kind: "computer" });
  markDeviceSeen(home, device.id);
  // 没配 device.online 触发器：静默返回，不报错、不入队。
  const result = checkDeviceOnlineTriggers(home);
  expect(result.dispatched.length).toBe(0);
  expect(listTasks(new RunStore(join(home, "tasks"))).length).toBe(0);
});

test("DeviceTriggerTest.test_offline_device_outside_window_not_dispatched", () => {
  const home = tmpHome("nyra-dev-");
  const workdir = tmpWorkdir();
  resetEventDispatchRateLimit();
  saveEventTriggers({ triggers: [makeDeviceTrigger(workdir)] }, eventTriggersPath(home));
  const device = registerHubDevice(home, { name: "家里电脑", kind: "computer" });
  markDeviceSeen(home, device.id);
  // 11 分钟后再查：lastSeen 超过 10 分钟窗口，不补派发。
  const result = checkDeviceOnlineTriggers(home, { now: Date.now() + 11 * 60 * 1000 });
  expect(result.dispatched.length).toBe(0);
  expect(result.skipped).toBe(1);
  expect(listTasks(new RunStore(join(home, "tasks"))).length).toBe(0);
});
