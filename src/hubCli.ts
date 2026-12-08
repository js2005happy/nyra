// src/hubCli.ts — `nyra hub` 子命令：跨设备 Hub v1（第 3 批）。
//
//   nyra hub                              状态（设备、待批、待办任务）
//   nyra hub status                       同上
//   nyra hub devices                      列出已注册设备
//   nyra hub register <名字> [kind]       注册一台设备
//   nyra hub task <@设备名|设备id> <内容>  给一台设备派个任务
//   nyra hub approve <审批 id> <allow|deny>  决定一张待批卡
//   nyra hub remote <设备名|id> <on|off>  Remote control 开关
//
// 诚实边界：跨设备传输（WebSocket 中继）不在本批，`nyra hub task` 只是
// 把任务记进本地账本（hub-tasks.jsonl），等传输层接通后再发；
// 命令会明说这一点，不假装任务已经发到对方设备上了。
import { randomUUID } from "node:crypto";
import {
  acquireHubLease,
  createHubTask,
  decideHubApproval,
  findHubDeviceByName,
  isDeviceBusy,
  parseDeviceMention,
  pendingHubApprovals,
  readHubDevices,
  readHubTasks,
  registerHubDevice,
  resolveMentionedDevice,
  setDeviceRemoteControl,
  deviceInfoOnly,
  type HubDeviceKind,
} from "./hub.ts";
import { decideApprovalCard, pendingApprovalCards } from "./approval.ts";

const HUB_KINDS: HubDeviceKind[] = ["phone", "computer", "browser", "other"];

export function handleHub(argv: string[], home: string): number {
  const sub = argv[0] ?? "status";
  if (sub === "status") {
    const devices = readHubDevices(home);
    const approvals = pendingHubApprovals(home);
    const cards = pendingApprovalCards(home);
    const tasks = readHubTasks(home).filter((t) => t.status === "queued" || t.status === "running");
    const lines = ["跨设备 Hub："];
    if (devices.length === 0) {
      lines.push("  设备：未注册（nyra hub register <名字> 注册一台）");
    } else {
      for (const d of devices) {
        lines.push(`  设备：${d.name}（${d.kind}，${d.online ? "在线" : "离线"}，Remote control ${d.remoteControl ? "开" : "关（只回 info）"}）`);
      }
    }
    lines.push(`待批：${approvals.length} 张（hub 审批）/ ${cards.length} 张（锁屏卡）`);
    lines.push(`待办任务：${tasks.length} 条`);
    for (const t of tasks) {
      lines.push(`  ${t.taskId.slice(0, 8)} → ${t.targetDevice.slice(0, 8)} ${t.status}（截止 ${t.deadlineAt}）`);
    }
    lines.push("传输层未接通：任务先记进本地账本，等中继接通后再发。");
    process.stdout.write(lines.join("\n") + "\n");
    return 0;
  }
  if (sub === "devices") {
    const devices = readHubDevices(home);
    if (devices.length === 0) {
      process.stdout.write("未注册设备。\n");
      return 0;
    }
    for (const d of devices) {
      process.stdout.write(`${d.name}  ${d.kind}  ${d.online ? "在线" : "离线"}  Remote control ${d.remoteControl ? "开" : "关"}  能力：${d.capabilities.join(", ") || "无"}  id：${d.id}\n`);
    }
    return 0;
  }
  if (sub === "register") {
    const name = argv[1];
    if (!name) {
      process.stderr.write("用法：nyra hub register <名字> [phone|computer|browser|other]\n");
      return 2;
    }
    const kind = (argv[2] ?? "other") as HubDeviceKind;
    if (!HUB_KINDS.includes(kind)) {
      process.stderr.write(`设备类型不对：${kind}（可选 phone|computer|browser|other）\n`);
      return 2;
    }
    const device = registerHubDevice(home, { name, kind });
    process.stdout.write(`已注册设备 ${device.name}（${device.kind}，id ${device.id}）。\n`);
    return 0;
  }
  if (sub === "task") {
    const target = argv[1];
    const text = argv.slice(2).join(" ").trim();
    if (!target || !text) {
      process.stderr.write("用法：nyra hub task <@设备名|设备id> <内容>\n");
      return 2;
    }
    const mentioned = parseDeviceMention(target);
    const device = mentioned
      ? resolveMentionedDevice(home, target)
      : readHubDevices(home).find((d) => d.id === target) ?? null;
    if (!device) {
      process.stderr.write(`找不到设备：${target}（先 nyra hub register 注册，或用 @设备名）\n`);
      return 2;
    }
    if (deviceInfoOnly(device)) {
      process.stderr.write(`设备 ${device.name} 的 Remote control 关着，只回 info，不接任务。先 nyra hub remote ${device.name} on 打开。\n`);
      return 2;
    }
    if (isDeviceBusy(home, device.id)) {
      process.stderr.write(`设备 ${device.name} 正忙（已有未完成的任务），这次不排队。\n`);
      return 2;
    }
    const lease = acquireHubLease(home, device.id, randomUUID());
    if (!lease) {
      process.stderr.write(`设备 ${device.name} 已被别的会话租用，这次不抢。\n`);
      return 2;
    }
    const task = createHubTask(home, {
      conversationId: "cli",
      turnId: randomUUID(),
      targetDevice: device.id,
      text,
    });
    process.stdout.write(`任务已记进本地账本（${task.taskId}，15 分钟内有效）。\n`);
    process.stdout.write("传输层未接通：任务还没发到对方设备上，等中继接通后再发。\n");
    return 0;
  }
  if (sub === "approve") {
    const approvalId = argv[1];
    const decision = argv[2];
    if (!approvalId || (decision !== "allow" && decision !== "deny")) {
      process.stderr.write("用法：nyra hub approve <审批 id> <allow|deny>\n");
      return 2;
    }
    const decided = decideHubApproval(home, approvalId, decision === "allow");
    if (!decided) {
      process.stderr.write(`找不到待批的审批：${approvalId}（可能已决定或不存在）\n`);
      return 2;
    }
    process.stdout.write(`审批 ${approvalId} 已${decision === "allow" ? "批准" : "拒绝"}，决定回到提问的设备上。\n`);
    return 0;
  }
  if (sub === "card") {
    const approvalId = argv[1];
    const decision = argv[2];
    if (!approvalId || !["allow", "deny", "stop"].includes(decision)) {
      process.stderr.write("用法：nyra hub card <审批 id> <allow|deny|stop>\n");
      return 2;
    }
    const decided = decideApprovalCard(home, approvalId, decision === "allow" ? "allowed" : decision === "deny" ? "denied" : "stopped");
    if (!decided) {
      process.stderr.write(`找不到待批的锁屏卡：${approvalId}（可能已决定或不存在）\n`);
      return 2;
    }
    process.stdout.write(`锁屏卡 ${approvalId} 已${decision === "allow" ? "批准" : decision === "deny" ? "拒绝" : "停止"}。\n`);
    return 0;
  }
  if (sub === "remote") {
    const name = argv[1];
    const on = argv[2];
    if (!name || (on !== "on" && on !== "off")) {
      process.stderr.write("用法：nyra hub remote <设备名|id> <on|off>\n");
      return 2;
    }
    const device = findHubDeviceByName(home, name) ?? readHubDevices(home).find((d) => d.id === name) ?? null;
    if (!device) {
      process.stderr.write(`找不到设备：${name}\n`);
      return 2;
    }
    const updated = setDeviceRemoteControl(home, device.id, on === "on");
    process.stdout.write(`设备 ${device.name} 的 Remote control 已${on === "on" ? "打开" : "关闭（只回 info，不接任务）"}。\n`);
    return updated ? 0 : 2;
  }
  process.stderr.write("用法：nyra hub <status|devices|register <名字> [kind]|task <@设备名|设备id> <内容>|approve <审批 id> <allow|deny>|card <审批 id> <allow|deny|stop>|remote <设备名|id> <on|off>>\n");
  return 2;
}
