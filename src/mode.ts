// src/mode.ts — 具名模式（Ask/Autonomous）：ask→auto、autonomous→full（creator/readonly 归 ask）。与 Mika 分叉：不自动花钱/对外发/删改，常问集在 full 下也先问（fail-closed）；shell 不进常问集靠 denylist+致命三元组+策略网关。切换下一任务起生效，记录进 mode-history.jsonl（全局动作，不进运行 events）。
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { chmod as chmodAsync, mkdir as mkdirAsync, readFile as readFileAsync } from "node:fs/promises";
import { join } from "node:path";
import { scheduleCoalescedFsyncAsync } from "./fsyncCoalesce.ts";
import { appendLedgerLine, appendLedgerLineAsync } from "./resourceLimits.ts";

export type NamedMode = "ask" | "autonomous";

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

/** 记一次模式切换（0600 文件；写失败不抛错，调用方不因审计失败而停下）。
 * @deprecated 第 114 批登记：async 路径改用 appendModeHistoryAsync；同步版保留兼容。 */
export function appendModeHistory(home: string, entry: { from: string; to: string; at?: string }): ModeSwitch | null {
  const row: ModeSwitch = {
    type: "mode_override",
    from: entry.from,
    to: entry.to,
    at: entry.at ?? new Date().toISOString(),
  };
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    appendLedgerLine(modeHistoryPath(home), JSON.stringify(row)); // 第 56 批：分段轮转，只分段不删行
    void scheduleCoalescedFsyncAsync(modeHistoryPath(home));
    try { chmodSync(modeHistoryPath(home), 0o600); } catch { /* Windows 没有 POSIX 权限位 */ }
  } catch {
    return null;
  }
  return row;
}

/** appendModeHistory 的 async 等价（第 114 批）：0600/分段轮转/写失败回 null 口径逐字一致。 */
export async function appendModeHistoryAsync(home: string, entry: { from: string; to: string; at?: string }): Promise<ModeSwitch | null> {
  const row: ModeSwitch = {
    type: "mode_override",
    from: entry.from,
    to: entry.to,
    at: entry.at ?? new Date().toISOString(),
  };
  try {
    await mkdirAsync(home, { recursive: true, mode: 0o700 });
    await appendLedgerLineAsync(modeHistoryPath(home), JSON.stringify(row));
    void scheduleCoalescedFsyncAsync(modeHistoryPath(home));
    try { await chmodAsync(modeHistoryPath(home), 0o600); } catch { /* Windows 没有 POSIX 权限位 */ }
  } catch {
    return null;
  }
  return row;
}

/** 模式历史解码核（第 114 批抽出，sync/async 共用）：损坏行跳过。 */
function decodeModeHistory(text: string): ModeSwitch[] {
  const out: ModeSwitch[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as ModeSwitch;
      if (row && row.type === "mode_override" && typeof row.from === "string" && typeof row.to === "string" && typeof row.at === "string") out.push(row);
    } catch { /* 坏行跳过 */ }
  }
  return out;
}

/** 读当前段切换记录（第 56 批分段后归档段不在此读，近期口径；完整历史在归档段+清单里）；损坏行跳过。
 * @deprecated 第 114 批登记：async 路径改用 readModeHistoryAsync；同步版保留兼容。 */
export function readModeHistory(home: string): ModeSwitch[] {
  const file = modeHistoryPath(home);
  if (!existsSync(file)) return [];
  return decodeModeHistory(readFileSync(file, "utf-8"));
}

/** readModeHistory 的 async 等价（第 114 批）：不存在回空、解码核共用。 */
export async function readModeHistoryAsync(home: string): Promise<ModeSwitch[]> {
  try {
    return decodeModeHistory(await readFileAsync(modeHistoryPath(home), "utf-8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw err;
  }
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
