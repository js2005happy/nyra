// src/mode.ts — Mika 想法批第 1 批：具名模式（Ask / Autonomous）。
//
// 映射到 Nyra 已有的四档审批模式（config.ts VALID_MODES，默认 auto）：
//   ask        → auto（默认：花钱 / 对外发 / 删改先问，其余直接做）
//   autonomous → full（显式 opt-in：低风险步骤不问）
// creator 归到 ask（它会问）；readonly 也归到 ask（它比 ask 更严）。
//
// 与 Mika 的 Autonomous 不同（刻意分叉，用户 2026-12-08 排除项）：
// Nyra 在任何模式下都不自动花钱、自动对外发、自动删改。常问集
// （ALWAYS_ASK_TOOLS）里的工具在 full 下也先问，没人可问时拒绝
// （fail-closed，与致命三元组在 full 下的处理一致）。shell 不进常问集：
// 它是通用逃生口，靠 denylist + 致命三元组 + 策略网关管；Nyra 没有专用的
// 付钱工具，花钱经 shell / API 发生，这个边界在 docs/mode.md 里明写。
//
// 模式切换只改“没人拦时问不问”这一层：策略网关、红线、Soul invariant、
// 信任阶梯、团队门、致命三元组、成本硬顶、权限边界的优先级都不变。
// 切换下一任务起生效（进行中的任务从下一步起用新模式，与 Mika 一致）。
// 切换记录进 ~/.nyra/mode-history.jsonl（mode_override，from/to/at），
// 不进某个运行的 events.jsonl——模式切换是全局动作，不属于某一次运行。
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { scheduleCoalescedFsync } from "./fsyncCoalesce.ts";

export type NamedMode = "ask" | "autonomous";

export const NAMED_MODES: readonly NamedMode[] = ["ask", "autonomous"];

export const DEFAULT_NAMED_MODE: NamedMode = "ask";

/** 审批模式 → 具名模式。 */
export function resolveNamedMode(approvalMode: string | null | undefined): NamedMode {
  return approvalMode === "full" ? "autonomous" : "ask";
}

/**
 * 具名模式 → 审批模式。ask 归一化为 auto；creator 用户请用 --mode creator
 * 另行指定，不走具名开关（切 ask 会把 creator 归一化为 auto，见 docs/mode.md）。
 */
export function namedModeToApprovalMode(mode: NamedMode): "auto" | "full" {
  return mode === "autonomous" ? "full" : "auto";
}

/**
 * 常问集：任何模式下都先问的工具。花钱没有专用工具（见文件头），这里只列
 * 能按工具名认定的对外发与删改；http_post 算对外发（可提交订单）。
 */
export const ALWAYS_ASK_TOOLS: ReadonlySet<string> = new Set([
  "gmail_send",
  "slack_send",
  "http_post",
  "memory_forget",
  "memory_delete",
]);

export function isAlwaysAskTool(toolName: string): boolean {
  return ALWAYS_ASK_TOOLS.has(toolName);
}

/**
 * 后台任务在 ask 下跳过须问的步骤（Mika 口径：跳过并明说哪步没做）。
 * 只做判定；接线到任务队列是第 3 批（与定时任务回原对话一起）。
 */
export function shouldSkipAskStepInBackground(mode: NamedMode): boolean {
  return mode === "ask";
}

export interface ModeSwitch {
  type: "mode_override";
  from: string;
  to: string;
  at: string;
}

export function modeHistoryPath(home: string): string {
  return join(home, "mode-history.jsonl");
}

/** 记一次模式切换（0600 文件；写失败不抛错，调用方不因审计失败而停下）。 */
export function appendModeHistory(home: string, entry: { from: string; to: string; at?: string }): ModeSwitch | null {
  const row: ModeSwitch = {
    type: "mode_override",
    from: entry.from,
    to: entry.to,
    at: entry.at ?? new Date().toISOString(),
  };
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    appendFileSync(modeHistoryPath(home), JSON.stringify(row) + "\n", "utf-8");
    scheduleCoalescedFsync(modeHistoryPath(home));
    try { chmodSync(modeHistoryPath(home), 0o600); } catch { /* Windows 没有 POSIX 权限位 */ }
  } catch {
    return null;
  }
  return row;
}

/** 读全部切换记录；损坏行跳过。 */
export function readModeHistory(home: string): ModeSwitch[] {
  const file = modeHistoryPath(home);
  if (!existsSync(file)) return [];
  const out: ModeSwitch[] = [];
  for (const line of readFileSync(file, "utf-8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as ModeSwitch;
      if (row && row.type === "mode_override" && typeof row.from === "string" && typeof row.to === "string" && typeof row.at === "string") out.push(row);
    } catch { /* 坏行跳过 */ }
  }
  return out;
}

/** `nyra mode status` 的输出。纯函数，便于测试。 */
export function formatModeStatus(input: {
  approvalMode: string;
  namedMode: NamedMode;
  lastSwitch: ModeSwitch | null;
}): string {
  const lines = [
    `模式：${input.namedMode}（底层审批模式 ${input.approvalMode}）`,
    input.namedMode === "ask"
      ? "ask（默认）：花钱 / 对外发 / 删改先问，其余直接做。"
      : "autonomous（显式 opt-in）：低风险步骤不问；花钱 / 对外发 / 删改仍先问（常问护栏）。",
    `常问集（任何模式都先问）：${[...ALWAYS_ASK_TOOLS].join("、")}`,
    input.lastSwitch
      ? `上次切换：${input.lastSwitch.from} → ${input.lastSwitch.to}（${input.lastSwitch.at}）`
      : "上次切换：无记录",
  ];
  return lines.join("\n");
}
