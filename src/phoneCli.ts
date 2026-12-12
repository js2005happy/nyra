// src/phoneCli.ts — `nyra phone` 子命令：手机操作（Mika 想法批第 1 批，地基；第 11 批接线）。
//
//   nyra phone               当前状态
//   nyra phone status        当前状态
//   nyra phone screen        读一次当前屏（中继已配 + 手机已注册时走 hub 桥，否则报未连接）
//   nyra phone pair          出 6 位配对码，等手机在 App 里填码确认（5 分钟）
//   nyra phone action ...    对手机做一个动作（须 --confirm 才真执行；不加只演练）
//   nyra phone run-skill ... 跑一条已存技能（多步循环；须 --confirm 才真执行）
//   nyra phone keepalive     vivo 保活四项核对（服务活没活看心跳，其余三项用户自认）
//   nyra phone selfcheck     兼容性自检（只动自己的测试页 + 系统设置）
//   nyra phone stop [原因]   一键全停
//   nyra phone stop clear    解除停机
//   nyra phone setup         打印用户侧配对清单
//
// screen / action 走 HubPhoneBridge（第 10 批中继 + 第 11 批手机端）；
// 中继没配或手机没注册时，screen 仍报“未连接”，不编造屏幕。假桥只在
// 测试里用，CLI 绝不拿假桥当真屏。
import { join } from "node:path";
import { issuePhonePairCode, readPhoneState, PHONE_PAIR_STATES, validateActionIntent, type PhonePairState } from "./phone.ts";
import {
  clearPhoneStop,
  isPhoneStopped,
  listPhoneActivity,
  readPhoneGuardConfig,
  readPhoneStop,
  setPhoneStop,
  PhoneGuardError,
} from "./phoneGuard.ts";
import {
  formatPhoneScreen,
  NotConnectedPhoneBridge,
  readPhoneScreen,
  PhoneNotConnectedError,
  type PhoneBridge,
} from "./phoneScreen.ts";
import { HubPhoneBridge, ownHubDevice, resolvePhoneTargetName, runPhoneAction, waitForPhonePair } from "./phoneHub.ts";
import { preflightPhoneSkill, runPhoneSkill } from "./phoneTaskLoop.ts";
import { readPhoneSkills } from "./phoneSkills.ts";
import { askApproval } from "./approvalUi.ts";
import { readHubRelayConfig } from "./hubTransport.ts";
import { checkPhoneKeepalive, confirmKeepaliveItem, formatKeepaliveCheck, VIVO_KEEPALIVE_ITEMS } from "./phoneKeepalive.ts";
import { formatSelfcheckResult, runPhoneSelfcheck } from "./phoneSelfcheck.ts";
import { RunStore } from "./runs.ts";

const PAIR_STATE_LABEL: Record<PhonePairState, string> = {
  "unpaired": "未配对",
  "code-shown": "已出配对码（等用户填码）",
  "paired": "已配对（助手未连）",
  "helper-connected": "助手已连（无障碍未开）",
  "accessibility-on": "无障碍已开",
  "ready": "就绪",
};

function flagValue(argv: string[], name: string): string | null {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}

const SETUP_CHECKLIST: string[] = [
  "1. 真机装 Nyra 手机端 0.5.15 并跑通局域网连接（APK 从没在真机上装过；先装上、连上家里电脑，同 Wi-Fi + 8765 + 6 位配对码，走不通就先停下来修这个）——须在手机上做",
  "2. 开开发者选项：设置 › 关于手机 › 连点“版本号”7 次——须在手机上做",
  "3. 开 USB 调试：开发者选项里打开；弹“允许 USB 调试吗？”点确定——须在手机上做",
  "4. 开无线调试：开发者选项里打开；弹框勾“始终允许使用此网络”再点允许（新 Wi-Fi 上首次要亲手做一次）——须在手机上做",
  "5. 配对（6 位码）：无线调试 › 使用配对码配对设备；配对窗口开着时码才有效，别切 App、别按返回、别锁屏——须在手机上做",
  "6. 开 Nyra 无障碍服务：配对后助手自己开；自己手动开时，侧载 APK 会撞“受限制的设置”灰开关，要先去应用信息页右上角 ⋮ › 允许受限制的设置——须在手机上做",
  "7. vivo 保活四件套：后台耗电管理设“允许后台高耗电”、开自启动、最近任务里锁定 Nyra、别手滑点 i 管家清理——须在手机上做",
  "8. 银行类 App 冲突实测：开着无障碍服务时，手机上的银行类 App 会不会拒绝运行；有冲突的先定：用时手动关服务，或加进禁碰名单——须在手机上做",
  "9. （可选）装 Shizuku：无线调试配对走不通时的备用启动方式；重启后要先打开 Shizuku 再由 Nyra 重连——须在手机上做",
  "10. （明确不做）Root：vivo 官方不给解锁，不做。",
];

export async function handlePhone(argv: string[], home: string): Promise<number> {
  const sub = argv[0] ?? "status";
  if (sub === "status") {
    const state = readPhoneState(home);
    const stopped = isPhoneStopped(home);
    const stop = readPhoneStop(home);
    const guard = readPhoneGuardConfig(home);
    const relay = readHubRelayConfig(home);
    const phoneTarget = relay ? resolvePhoneTargetName(home) : null;
    const lines = [
      `手机操作：${state ? `${PAIR_STATE_LABEL[state.pairState]}${state.deviceModel ? `（${state.deviceModel}）` : ""}` : "未设置（操作通道还没配对，见 nyra phone setup）"}`,
      `操作通道：${relay ? `中继已配（${relay.url}，目标手机 ${phoneTarget ?? "未定：账本里没有唯一一台手机，先 nyra hub register <手机名> phone 注册"}）` : "中继未配（nyra phone screen 还报未连接；先 nyra hub connect 连上中继）"}`,
      `总开关：${stopped ? `已停止${stop?.reason ? `（${stop.reason}）` : ""}，解除：nyra phone stop clear` : "正常"}`,
      `守卫：禁碰 App ${guard.blocked_apps.length} 项、禁碰页 ${guard.blocked_titles.length} 项、禁做动作 ${guard.blocked_actions.length} 项、限流 ${guard.max_actions_per_minute} 次/分钟`,
    ];
    const recent = listPhoneActivity(home, 5);
    if (recent.length === 0) {
      lines.push("最近活动：无");
    } else {
      lines.push("最近活动：");
      for (const e of recent) {
        lines.push(`  ${e.time} ${e.action} ${e.app} ${e.result}${e.reason ? `（${e.reason}）` : ""}`);
      }
    }
    process.stdout.write(lines.join("\n") + "\n");
    return 0;
  }
  if (sub === "screen") {
    // 中继已配就走 hub 桥读真屏；没配就报未连接，不编造屏幕。
    const bridge: PhoneBridge = readHubRelayConfig(home)
      ? new HubPhoneBridge(home, { targetName: flagValue(argv, "--phone") ?? undefined })
      : new NotConnectedPhoneBridge();
    try {
      const res = await readPhoneScreen({ home, bridge });
      if (res.kind === "handover") {
        process.stdout.write(`须用户接手：${res.handover.detail}\n复核点：${res.handover.resumeCheckpoint}\n`);
        return 0;
      }
      process.stdout.write(formatPhoneScreen(res.snapshot) + "\n");
      if (res.redacted.length > 0) process.stdout.write(`（已打码：${res.redacted.join("、")}）\n`);
      return 0;
    } catch (err) {
      if (err instanceof PhoneNotConnectedError) {
        process.stderr.write(`${err.message}\n`);
        return 2;
      }
      if (err instanceof PhoneGuardError) {
        process.stderr.write(`${err.message}\n`);
        return 2;
      }
      // hub 桥的错（中继连不上、手机不回）：打印人话，不抛堆栈。
      process.stderr.write(`读屏失败：${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }
  if (sub === "pair") {
    const cfg = readHubRelayConfig(home);
    if (!cfg) {
      process.stderr.write("中继未配：先跑 nyra hub connect <ws://主机:端口> --as <设备名> 连一次（配对码要走中继发给手机）。\n");
      return 2;
    }
    const device = ownHubDevice(home);
    if (!device) {
      process.stderr.write(`电脑设备“${cfg.deviceName}”在本地账本里找不到（先 nyra hub register 注册）。\n`);
      return 2;
    }
    const code = issuePhonePairCode(home);
    process.stdout.write(`配对码：${code}（5 分钟内有效，一次用完；码本身不存盘，只存 hash）\n在手机 Nyra App 里打开“手机操作”，填这 6 位码确认。手机上目标设备名须填“${device.name}”。\n等手机确认中（最长 5 分钟，可按 Ctrl+C 取消）…\n`);
    try {
      const res = await waitForPhonePair(home, { url: cfg.url, device });
      if (res.outcome === "paired") {
        process.stdout.write(`已配对：${res.device ?? "手机"}${res.model ? `（${res.model}）` : ""}。下一步：在手机上开 Nyra 无障碍服务（配对后服务自己开，或按 nyra phone setup 清单第 6 项手动开）；再跑 nyra phone selfcheck 验一遍。\n`);
        return 0;
      }
      process.stderr.write("5 分钟内没收到手机确认，码已过期。重跑 nyra phone pair 出新码。\n");
      return 2;
    } catch (err: unknown) {
      process.stderr.write(`等手机确认时断了：${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }
  if (sub === "action") {
    const kind = argv[1];
    if (!kind || !["tap", "swipe", "type", "key", "open-app", "screenshot"].includes(kind)) {
      process.stderr.write("用法：nyra phone action <tap|swipe|type|key|open-app|screenshot> --app <包名> [--element <元素id>|--x <n> --y <n>] [--text <文字>] [--key <back|home|recent|volume-up|volume-down>] [--direction <up|down|left|right>] [--phone <名字>] [--confirm]\n");
      return 2;
    }
    const app = flagValue(argv, "--app");
    if (!app) {
      process.stderr.write("缺 --app <包名>：动作必须指明目标 App。\n");
      return 2;
    }
    const text = flagValue(argv, "--text");
    if (kind !== "type" && text !== null) {
      process.stderr.write("只有 type 动作能带 --text。\n");
      return 2;
    }
    if (kind === "type" && text === null) {
      process.stderr.write("type 动作须带 --text <文字>（别在这输密码：密码框会自动变交接）。\n");
      return 2;
    }
    const elementId = flagValue(argv, "--element");
    const xRaw = flagValue(argv, "--x");
    const yRaw = flagValue(argv, "--y");
    const target = elementId !== null
      ? { element_id: elementId }
      : xRaw !== null && yRaw !== null
        ? { x: Number(xRaw), y: Number(yRaw) }
        : undefined;
    if (kind === "tap" && !target) {
      process.stderr.write("tap 须给 --element <元素id> 或 --x <n> --y <n>（坐标必须来自快照，不凭空猜）。\n");
      return 2;
    }
    const intent = {
      action_id: `cli-${Date.now().toString(36)}`,
      kind: kind as "tap" | "swipe" | "type" | "key" | "open-app" | "screenshot",
      app,
      ...(target ? { target } : {}),
      ...(kind === "type" ? { textLength: [...(text ?? "")].length } : {}),
      ...(kind === "key" ? { key: flagValue(argv, "--key") ?? "" } : {}),
      ...(kind === "swipe" ? { direction: flagValue(argv, "--direction") ?? "" } : {}),
    };
    const validated = validateActionIntent(intent);
    if (!validated.ok) {
      process.stderr.write(`动作意向不合法：${validated.errors.join("；")}\n`);
      return 2;
    }
    const confirm = argv.includes("--confirm");
    if (!confirm) {
      process.stdout.write(`只演练，不执行：${kind} → ${app}${elementId ? `（元素 ${elementId}）` : ""}${kind === "type" ? `（输 ${intent.textLength} 字）` : ""}。确认执行加 --confirm。\n`);
      return 0;
    }
    const bridge = new HubPhoneBridge(home, { targetName: flagValue(argv, "--phone") ?? undefined });
    try {
      // 敏感动作先问用户：复用终端审批选择器（TTY 菜单 / 行输入回退，
      // EOF 与出错都按拒绝；只认“是”，不认“始终允许”）。
      const res = await runPhoneAction(home, validated.intent, {
        bridge,
        text: text ?? undefined,
        approvePhoneAction: async (req) => {
          const choice = await askApproval(`手机操作审批：${req.summary}，批吗？`);
          return choice === "yes";
        },
      });
      if (res.kind === "done") {
        process.stdout.write(`已执行：${res.summary}\n`);
        return 0;
      }
      if (res.kind === "handover") {
        process.stdout.write(`须用户接手：${res.handover.detail}\n复核点：${res.handover.resumeCheckpoint}\n`);
        return 0;
      }
      process.stderr.write(`${res.kind === "refused" ? "拒绝执行" : "执行失败"}：${res.reason}\n`);
      return res.kind === "refused" ? 2 : 1;
    } catch (err: unknown) {
      process.stderr.write(`执行失败：${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }
  if (sub === "run-skill") {
    const ref = argv[1];
    if (!ref || ref.startsWith("--")) {
      process.stderr.write("用法：nyra phone run-skill <技能id或名字> [--text-1 <值> ...] [--phone <名字>] [--confirm]\n");
      return 2;
    }
    const skill = readPhoneSkills(home).find((s) => s.id === ref || s.name === ref) ?? null;
    if (!skill) {
      process.stderr.write(`找不到技能“${ref}”（按 id 或名字找；技能文件 ~/.nyra/phone-skills.json）。\n`);
      return 2;
    }
    // 参数显式传参：技能参数 text_1 对应 --text-1；值只进帧，不打印。
    const params: Record<string, string> = {};
    for (const p of skill.params) {
      const v = flagValue(argv, `--${p.replace(/_/g, "-")}`);
      if (v !== null) params[p] = v;
    }
    const preflight = preflightPhoneSkill(skill, params);
    if (!argv.includes("--confirm")) {
      const lines = [`只演练，不执行：技能“${skill.name}”（${skill.app}，${skill.steps.length} 步）`];
      skill.steps.forEach((s, i) => {
        lines.push(`  ${i + 1}. ${s.action}“${s.label || s.identifier}”${s.param ? `（参数 ${s.param}）` : ""}`);
      });
      if (skill.params.length > 0) {
        lines.push(`参数：${skill.params.map((p) => `${p}${params[p] === undefined ? "（未给值）" : "（已给值）"}`).join("、")}`);
      }
      if (preflight) lines.push(`现在还跑不了：${preflight}`);
      lines.push("确认执行加 --confirm（卡住时会调本地决策器，决策不够格就停下来问你，不猜）。");
      process.stdout.write(lines.join("\n") + "\n");
      return preflight ? 2 : 0;
    }
    if (preflight) {
      process.stderr.write(`拒绝执行：${preflight}\n`);
      return 2;
    }
    const bridge = new HubPhoneBridge(home, { targetName: flagValue(argv, "--phone") ?? undefined });
    try {
      const res = await runPhoneSkill(home, skill, {
        bridge,
        params,
        approvePhoneAction: async (req) => {
          const choice = await askApproval(`手机操作审批：${req.summary}，批吗？`);
          return choice === "yes";
        },
      });
      for (const note of res.notes) process.stdout.write(`注：${note}\n`);
      if (res.kind === "done") {
        process.stdout.write(`已跑完：${res.summary}\n`);
        return 0;
      }
      process.stderr.write(`${res.kind === "refused" ? "拒绝执行" : "停下了"}：${res.reason}\n`);
      if (res.kind === "stopped" && res.options.length > 0) {
        process.stderr.write("当时屏幕上的选项：\n");
        for (const o of res.options) process.stderr.write(`  - ${o.label}（${o.id}）\n`);
      }
      return res.kind === "refused" ? 2 : 1;
    } catch (err: unknown) {
      process.stderr.write(`执行失败：${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }
  if (sub === "keepalive") {
    if (argv[1] === "confirm") {
      const itemId = argv[2] ?? "";
      if (!VIVO_KEEPALIVE_ITEMS.some((i) => i.id === itemId)) {
        process.stderr.write(`未知的保活项：${itemId}（四项：${VIVO_KEEPALIVE_ITEMS.map((i) => i.id).join("、")}）\n`);
        return 2;
      }
      const ok = confirmKeepaliveItem(home, itemId);
      process.stdout.write(ok ? `已认领：${itemId}（你亲手确认已设置）。\n` : "认领失败：配对状态文件还没建（先跑 nyra phone pair）。\n");
      return ok ? 0 : 2;
    }
    const result = checkPhoneKeepalive(home);
    process.stdout.write(formatKeepaliveCheck(result) + "\n");
    return 0;
  }
  if (sub === "selfcheck") {
    const bridge = new HubPhoneBridge(home, { targetName: flagValue(argv, "--phone") ?? undefined });
    try {
      const result = await runPhoneSelfcheck(home, bridge);
      process.stdout.write(formatSelfcheckResult(result) + "\n");
      return result.passed === result.total ? 0 : 1;
    } catch (err: unknown) {
      process.stderr.write(`自检失败：${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }
  if (sub === "stop") {
    if (argv[1] === "clear") {
      const cleared = clearPhoneStop(home);
      process.stdout.write(cleared ? "已解除手机操作停机。\n" : "本来就没停。\n");
      return 0;
    }
    const reason = argv.slice(1).join(" ") || undefined;
    setPhoneStop(home, { reason });
    process.stdout.write(`手机操作已停止${reason ? `（${reason}）` : ""}：待执行的动作全部作废，不排队、不续跑。解除：nyra phone stop clear\n`);
    return 0;
  }
  if (sub === "setup") {
    const state = readPhoneState(home);
    process.stdout.write("手机操作配对清单（做完一项打勾一项；本批不做真机联调，没做的项就明说）：\n");
    process.stdout.write(`当前状态：${state ? PAIR_STATE_LABEL[state.pairState] : "未设置"}\n`);
    for (const line of SETUP_CHECKLIST) process.stdout.write(`${line}\n`);
    process.stdout.write("配对状态分六档：" + PHONE_PAIR_STATES.map((s) => PAIR_STATE_LABEL[s]).join(" → ") + "\n");
    return 0;
  }
  process.stderr.write("用法：nyra phone <status|screen [--phone <名字>]|pair|action <种类> --app <包名> [--confirm]|run-skill <技能id或名字> [--text-1 <值>] [--confirm]|keepalive [confirm <项>]|selfcheck|stop [原因]|stop clear|setup>\n");
  return 2;
}

// 供测试与后续接线：runId 接上后，读屏进该运行的证据链。
export async function readPhoneScreenForRun(home: string, runId: string): Promise<number> {
  const store = new RunStore(join(home, "runs"));
  const bridge = new NotConnectedPhoneBridge();
  const res = await readPhoneScreen({ home, bridge, runStore: store, runId });
  if (res.kind === "handover") {
    process.stdout.write(`须用户接手：${res.handover.detail}\n`);
    return 0;
  }
  process.stdout.write(formatPhoneScreen(res.snapshot) + "\n");
  return 0;
}
