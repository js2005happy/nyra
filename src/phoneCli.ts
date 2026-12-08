// src/phoneCli.ts — `nyra phone` 子命令：手机操作（Mika 想法批第 1 批，地基）。
//
//   nyra phone               当前状态
//   nyra phone status        当前状态
//   nyra phone screen        读一次当前屏（M1 只读；未接通时报清原因）
//   nyra phone stop [原因]   一键全停
//   nyra phone stop clear    解除停机
//   nyra phone setup         打印用户侧配对清单
//
// 本批 CLI 用的桥永远报“未连接”：手机端操作通道（无障碍服务 + 内置助手）
// 还没有，真机联调是下一批。假桥只在测试里用，CLI 绝不拿假桥当真屏。
import { join } from "node:path";
import { readPhoneState, PHONE_PAIR_STATES, type PhonePairState } from "./phone.ts";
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
} from "./phoneScreen.ts";
import { RunStore } from "./runs.ts";

const PAIR_STATE_LABEL: Record<PhonePairState, string> = {
  "unpaired": "未配对",
  "code-shown": "已出配对码（等用户填码）",
  "paired": "已配对（助手未连）",
  "helper-connected": "助手已连（无障碍未开）",
  "accessibility-on": "无障碍已开",
  "ready": "就绪",
};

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
    const lines = [
      `手机操作：${state ? `${PAIR_STATE_LABEL[state.pairState]}${state.deviceModel ? `（${state.deviceModel}）` : ""}` : "未设置（操作通道还没配对，见 nyra phone setup）"}`,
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
    const bridge = new NotConnectedPhoneBridge();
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
      throw err;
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
  process.stderr.write("用法：nyra phone <status|screen|stop [原因]|stop clear|setup>\n");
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
