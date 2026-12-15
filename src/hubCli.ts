// src/hubCli.ts — `nyra hub` 子命令：跨设备 Hub（第 3 批 v1 + 第 10 批传输层）。
//
//   nyra hub                              状态（设备、待批、待办任务、中继配置）
//   nyra hub status                       同上
//   nyra hub devices                      列出已注册设备
//   nyra hub register <名字> [kind]       注册一台设备
//   nyra hub task <@设备名|设备id> <内容>  给一台设备派个任务（配了中继就尝试发过去）
//   nyra hub send <任务 id>               重发一条留在账本里的任务
//   nyra hub result <任务 id> <done|failed|stopped> <结果摘要>  标记收到的任务已出结果
//   nyra hub approve <审批 id> <allow|deny>  决定一张待批卡
//   nyra hub card <审批 id> <allow|deny|stop>  决定一张锁屏审批卡
//   nyra hub remote <设备名|id> <on|off>  Remote control 开关
//   nyra hub relay [--port N] [--host 127.0.0.1|0.0.0.0]  起一个中继（前台，Ctrl+C 停）
//   nyra hub connect <ws://主机:端口> --as <设备名>  连上中继（前台，收任务、回结果）
//
// 诚实边界：任务先记本地账本；配了中继才尝试发，对方不在线或中继连不上
// 就明说、任务留在账本里（queued），不假装已送达。结果回传要靠请求方
// 那台设备正在跑 `nyra hub connect`——没连中继时结果回不来，账本里
// 的任务一直是 queued，`nyra hub status` 能看到。
import { randomUUID } from "node:crypto";
import {
  acquireHubLease,
  applyHubTaskResult,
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
import {
  HUB_DEFAULT_PORT,
  hubPlaintextWarning,
  HubRelay,
  HubSession,
  readHubRelayConfig,
  sendHubTaskOnce,
  writeHubRelayConfig,
} from "./hubTransport.ts";
import { handlePhoneSessionFrame } from "./phoneHub.ts";
import { decideApprovalCard, pendingApprovalCards } from "./approval.ts";

const HUB_KINDS: HubDeviceKind[] = ["phone", "computer", "browser", "other"];

function flagValue(argv: string[], name: string): string | null {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? (argv[i + 1] ?? null) : null;
}

function waitForSigint(): Promise<void> {
  return new Promise((resolvePromise) => {
    process.once("SIGINT", () => resolvePromise());
  });
}

export async function handleHub(argv: string[], home: string): Promise<number> {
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
    const relayCfg = readHubRelayConfig(home);
    if (relayCfg) {
      lines.push(`中继：已配 ${relayCfg.url}（本机设备 ${relayCfg.deviceName}）；任务发给在线设备，对方不在线时留在账本。`);
    } else {
      lines.push("中继：未配（nyra hub connect <ws://主机:端口> --as <设备名> 连一次后，任务才会尝试发过去）。");
    }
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
    process.stdout.write(`已注册设备 ${device.name}（${device.kind}，id ${device.id}，Remote control ${device.remoteControl ? "开" : "关"}）。\n`);
    // 第 51 批：token 明文只在这里打印一次（注册表只存哈希）。
    // 同名重新注册即轮换，旧 token 立即失效。
    process.stdout.write(`设备 token（只显示这一次，重新注册会换新的、旧的立即失效）：${device.token}\n`);
    process.stdout.write(`这台设备在别的机器上时，把 token 抄过去设环境变量 NYRA_HUB_TOKEN 再连中继；在本机连中继会自动读 hub-credentials.json，不用抄。\n`);
    if (!device.remoteControl) {
      process.stdout.write(`Remote control 默认关（只回 info 不接远程任务）；要接任务先 nyra hub remote ${device.name} on。\n`);
    }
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
    const relayCfg = readHubRelayConfig(home);
    if (!relayCfg) {
      process.stdout.write("中继未配：任务还没发到对方设备上（先 nyra hub connect <ws://主机:端口> --as <设备名> 连一次）。\n");
      return 0;
    }
    const self = findHubDeviceByName(home, relayCfg.deviceName);
    if (!self) {
      process.stdout.write(`本机设备 ${relayCfg.deviceName} 在本地账本里找不到了，任务还没发出去（先 nyra hub register ${relayCfg.deviceName}）。\n`);
      return 0;
    }
    const outcome = await sendHubTaskOnce(home, { url: relayCfg.url, device: self, task });
    if (outcome.delivered) {
      process.stdout.write(`任务已发到 ${device.name}，对方已确认收到。对方处理完后，结果会回传到正在跑 nyra hub connect 的本机。\n`);
    } else {
      process.stdout.write(`任务没发过去：${outcome.reason}。任务留在本地账本（queued），对方上线后用 nyra hub send ${task.taskId} 重发。\n`);
    }
    return 0;
  }
  if (sub === "send") {
    const taskId = argv[1];
    if (!taskId) {
      process.stderr.write("用法：nyra hub send <任务 id>\n");
      return 2;
    }
    const task = readHubTasks(home).find((t) => t.taskId === taskId);
    if (!task) {
      process.stderr.write(`找不到任务：${taskId}\n`);
      return 2;
    }
    if (task.status !== "queued" && task.status !== "running") {
      process.stdout.write(`任务已经是 ${task.status}，不用重发。\n`);
      return 0;
    }
    const relayCfg = readHubRelayConfig(home);
    if (!relayCfg) {
      process.stderr.write("中继未配：先 nyra hub connect <ws://主机:端口> --as <设备名> 连一次。\n");
      return 2;
    }
    const self = findHubDeviceByName(home, relayCfg.deviceName);
    if (!self) {
      process.stderr.write(`本机设备 ${relayCfg.deviceName} 在本地账本里找不到了（先 nyra hub register ${relayCfg.deviceName}）。\n`);
      return 2;
    }
    const outcome = await sendHubTaskOnce(home, { url: relayCfg.url, device: self, task });
    if (outcome.delivered) {
      process.stdout.write(`任务已发到对方设备，对方已确认收到。\n`);
    } else {
      process.stderr.write(`任务没发过去：${outcome.reason}。\n`);
      return 1;
    }
    return 0;
  }
  if (sub === "result") {
    const taskId = argv[1];
    const status = argv[2];
    const summary = argv.slice(3).join(" ").trim();
    if (!taskId || (status !== "done" && status !== "failed" && status !== "stopped") || !summary) {
      process.stderr.write("用法：nyra hub result <任务 id> <done|failed|stopped> <结果摘要>\n");
      return 2;
    }
    const updated = applyHubTaskResult(home, taskId, status, summary);
    if (!updated) {
      process.stderr.write(`找不到任务，或任务已经终态：${taskId}\n`);
      return 2;
    }
    process.stdout.write(`任务 ${taskId} 已记为 ${status}。正在跑 nyra hub connect 的话，结果会发回对方设备。\n`);
    return 0;
  }
  if (sub === "relay") {
    const portRaw = flagValue(argv, "--port");
    const host = flagValue(argv, "--host") ?? "127.0.0.1";
    const port = portRaw === null ? HUB_DEFAULT_PORT : Number(portRaw);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      process.stderr.write("端口不合法（1–65535）。\n");
      return 2;
    }
    if (host !== "127.0.0.1" && host !== "0.0.0.0" && host !== "localhost") {
      process.stderr.write(`主机只支持 127.0.0.1（本机）或 0.0.0.0（局域网）：${host}\n`);
      return 2;
    }
    // 第 66 批：与 connect 同一明文口径（hubPlaintextWarning）——
    // 绑 0.0.0.0 非回环才警告，绑回环不警告。
    const relayWarning = hubPlaintextWarning(`ws://${host}:${port}`);
    if (relayWarning) {
      process.stderr.write(`${relayWarning}中继绑 ${host} 会在局域网内暴露。旧注册（无 token 哈希）的设备在非回环绑定下会被拒绝，须先在本机重新 nyra hub register 生成 token。\n`);
    }
    let relay: HubRelay;
    try {
      relay = new HubRelay(home, { port, host });
    } catch (err: unknown) {
      process.stderr.write(`中继起不来：${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
    process.stdout.write(`中继已起：${relay.url}（按 Ctrl+C 停；设备须先在这台机器上 nyra hub register 注册）\n`);
    await waitForSigint();
    relay.stop();
    process.stdout.write("中继已停。\n");
    return 0;
  }
  if (sub === "connect") {
    const url = argv[1];
    const asName = flagValue(argv, "--as") ?? readHubRelayConfig(home)?.deviceName ?? null;
    if (!url || !asName) {
      process.stderr.write("用法：nyra hub connect <ws://主机:端口> --as <设备名>\n");
      return 2;
    }
    if (!url.startsWith("ws://") && !url.startsWith("wss://")) {
      process.stderr.write(`中继地址不对：${url}（应为 ws://主机:端口）\n`);
      return 2;
    }
    // 第 66 批：建 session 前先把明文风险说清（ws 非回环才警告）。
    const connectWarning = hubPlaintextWarning(url);
    if (connectWarning) process.stderr.write(`${connectWarning}\n`);
    let device = findHubDeviceByName(home, asName);
    if (!device) {
      const registered = registerHubDevice(home, { name: asName, kind: "computer" });
      device = registered;
      // 自动注册生成的 token 只对本机中继有效；连的是别台机器的中继
      // 时，须在那台机器上 register 同名设备拿 token 设 NYRA_HUB_TOKEN。
      process.stdout.write(`本机设备 ${asName} 已自动注册，token（只显示这一次）：${registered.token}\n`);
    }
    if (!device.remoteControl) {
      process.stdout.write(`注意：本机设备 ${asName} 的 Remote control 关着，入站任务会被拒绝（只回 info）；要接任务先 nyra hub remote ${asName} on。\n`);
    }
    const session = new HubSession(home, {
      url,
      device,
      onError: (message) => process.stderr.write(`${message}\n`),
      // 手机主动发来的帧（配对确认 / 交接 Done / 服务状态）在这里接：
      // 处理完把回帧发回手机，坏帧只回 ok:false，不拖垮会话。
      onPhoneRequest: (frame) => handlePhoneSessionFrame(home, frame, device.name),
    });
    try {
      await session.start();
    } catch (err: unknown) {
      process.stderr.write(`连不上中继：${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
    if (!argv.includes("--no-save")) {
      writeHubRelayConfig(home, { url, deviceName: asName, savedAt: new Date().toISOString() });
    }
    process.stdout.write(`已连上中继 ${url}（本机设备 ${asName}；按 Ctrl+C 断开）。收到的任务会记进本地账本，处理完用 nyra hub result 回结果。\n`);
    // 断开回调只在连上之后接：掉线或 Ctrl+C 时退出（先到的那条说了算）。
    await new Promise<void>((resolvePromise) => {
      let done = false;
      const onSigint = (): void => {
        session.stop();
        finish("已断开中继。");
      };
      const finish = (message: string): void => {
        if (done) return;
        done = true;
        // 断线先到时摘掉信号监听：不摘的话下一次 Ctrl+C 被旧连接吞掉。
        process.removeListener("SIGINT", onSigint);
        process.stdout.write(`${message}\n`);
        resolvePromise();
      };
      session.setOnClose((reason) => finish(`与中继断开：${reason}`));
      process.once("SIGINT", onSigint);
      if (!session.isConnected) finish("与中继断开：连接已断开");
    });
    return 0;
  }
  if (sub === "approve") {
    const approvalId = argv[1];
    const decision = argv[2];
    if (!approvalId || (decision !== "allow" && decision !== "deny")) {
      process.stderr.write("用法：nyra hub approve <审批 id> <allow|deny>\n");
      return 2;
    }
    // 第 51 批：账本记真实决定者——本机设备名（配过中继时），否则 local。
    const decided = decideHubApproval(home, approvalId, decision === "allow", readHubRelayConfig(home)?.deviceName ?? "local");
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
    if (!approvalId || !decision || !["allow", "deny", "stop"].includes(decision)) {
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
  process.stderr.write("用法：nyra hub <status|devices|register <名字> [kind]|task <@设备名|设备id> <内容>|send <任务 id>|result <任务 id> <done|failed|stopped> <结果摘要>|approve <审批 id> <allow|deny>|card <审批 id> <allow|deny|stop>|remote <设备名|id> <on|off>|relay [--port N] [--host 127.0.0.1|0.0.0.0]|connect <ws://主机:端口> --as <设备名>>\n");
  return 2;
}
