// src/modeCli.ts — `nyra mode` 子命令：具名模式开关（Mika 想法批第 1 批）。
//
//   nyra mode               当前模式
//   nyra mode status        当前模式
//   nyra mode ask           切到 ask（审批模式 auto）
//   nyra mode autonomous    切到 autonomous（审批模式 full，显式 opt-in）
//
// 切换写 config.json 的 mode 字段，下一任务起生效；同时记一行模式切换审计
// （~/.nyra/mode-history.jsonl，mode_override）。creator 用户请用
// --mode creator 另行指定，不走具名开关（切 ask 会把 creator 归一化为 auto）。
import { loadConfig, loadConfigAsync, saveConfig, saveConfigAsync } from "./config.ts";
import {
  appendModeHistory, appendModeHistoryAsync,
  formatModeStatus,
  namedModeToApprovalMode,
  readModeHistory, readModeHistoryAsync,
  resolveNamedMode,
  type NamedMode,
} from "./mode.ts";

/** @deprecated 第 114 批登记：async 路径改用 handleModeAsync；同步版保留兼容。 */
export function handleMode(argv: string[], home: string): number {
  const cfg = loadConfig(home);
  const approvalMode = typeof cfg["mode"] === "string" ? cfg["mode"] : "auto";
  const named = resolveNamedMode(approvalMode);
  const sub = argv[0] ?? "status";
  if (sub === "status" || sub === undefined) {
    const history = readModeHistory(home);
    process.stdout.write(formatModeStatus({
      approvalMode,
      namedMode: named,
      lastSwitch: history.length > 0 ? (history[history.length - 1] ?? null) : null,
    }) + "\n");
    return 0;
  }
  if (sub !== "ask" && sub !== "autonomous") {
    process.stderr.write("用法：nyra mode <status|ask|autonomous>\n");
    return 2;
  }
  const target = sub as NamedMode;
  if (target === named) {
    process.stdout.write(`已是 ${target} 模式，无需切换。\n`);
    return 0;
  }
  const to = namedModeToApprovalMode(target);
  // 第 98 批登记残余（114 已切 async 双生）：同步版保留兼容，生产走 handleModeAsync。
  saveConfig(home, { mode: to });
  appendModeHistory(home, { from: approvalMode, to });
  if (target === "autonomous") {
    process.stdout.write("已切到 autonomous 模式（底层审批模式 full）：低风险步骤不再询问。\n");
    process.stdout.write("注意：花钱 / 对外发 / 删改仍先问（常问护栏）；成本硬顶与权限边界不变。\n");
  } else {
    process.stdout.write("已切到 ask 模式（底层审批模式 auto）：花钱 / 对外发 / 删改先问，其余直接做。\n");
  }
  process.stdout.write(`模式切换已记录（${approvalMode} → ${to}）。\n`);
  return 0;
}

/** handleMode 的 async 等价（第 114 批，98 残余关闭）：文案/退出码逐字一致，config 与模式历史全走 async 面。 */
export async function handleModeAsync(argv: string[], home: string): Promise<number> {
  const cfg = await loadConfigAsync(home);
  const approvalMode = typeof cfg["mode"] === "string" ? cfg["mode"] : "auto";
  const named = resolveNamedMode(approvalMode);
  const sub = argv[0] ?? "status";
  if (sub === "status" || sub === undefined) {
    const history = await readModeHistoryAsync(home);
    process.stdout.write(formatModeStatus({
      approvalMode,
      namedMode: named,
      lastSwitch: history.length > 0 ? (history[history.length - 1] ?? null) : null,
    }) + "\n");
    return 0;
  }
  if (sub !== "ask" && sub !== "autonomous") {
    process.stderr.write("用法：nyra mode <status|ask|autonomous>\n");
    return 2;
  }
  const target = sub as NamedMode;
  if (target === named) {
    process.stdout.write(`已是 ${target} 模式，无需切换。\n`);
    return 0;
  }
  const to = namedModeToApprovalMode(target);
  await saveConfigAsync(home, { mode: to });
  await appendModeHistoryAsync(home, { from: approvalMode, to });
  if (target === "autonomous") {
    process.stdout.write("已切到 autonomous 模式（底层审批模式 full）：低风险步骤不再询问。\n");
    process.stdout.write("注意：花钱 / 对外发 / 删改仍先问（常问护栏）；成本硬顶与权限边界不变。\n");
  } else {
    process.stdout.write("已切到 ask 模式（底层审批模式 auto）：花钱 / 对外发 / 删改先问，其余直接做。\n");
  }
  process.stdout.write(`模式切换已记录（${approvalMode} → ${to}）。\n`);
  return 0;
}
