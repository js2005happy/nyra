// src/mcpCost.ts — 付费 MCP 工具的成本显示与上限（第 3 阶段，方案 2.3）。
// 规则：调用前先显示预估成本；上限由用户在 config.json 里设
// `mcp_cost_limit_usd`（数字，未设 = 不设上限）；预估价来自
// `mcp_tool_costs`（{"服务器.工具": 美元}）或服务器级 `cost_per_call_usd`，
// 未标价的工具预估为 0 并在显示里写明“未标价”。超上限时停手并报信，
// 绝不先调用再算账。花费记到 NYRA_HOME/mcp_spend.jsonl（只追加，不改写）。
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveNyraHome } from "./memory.ts";
import { scheduleCoalescedFsync } from "./fsyncCoalesce.ts";
import { warnAuditWriteFailure } from "./auditWarn.ts";

export interface McpSpendRecord {
  ts: string;
  server: string;
  tool: string;
  estimate_usd: number;
  status: "called" | "blocked_over_limit" | "failed";
  total_usd_after: number;
}

export function estimateToolCost(
  config: Record<string, unknown>,
  server: string,
  tool: string,
): { estimate_usd: number; priced: boolean; source: string } {
  const perTool = config.mcp_tool_costs as Record<string, unknown> | undefined;
  const key = `${server}.${tool}`;
  if (perTool && typeof perTool[key] === "number" && (perTool[key] as number) >= 0) {
    return { estimate_usd: perTool[key] as number, priced: true, source: `mcp_tool_costs["${key}"]` };
  }
  const servers = config.mcp_servers as Record<string, Record<string, unknown>> | undefined;
  const raw = servers?.[server];
  if (raw && typeof raw.cost_per_call_usd === "number" && (raw.cost_per_call_usd as number) >= 0) {
    return { estimate_usd: raw.cost_per_call_usd as number, priced: true, source: `mcp_servers["${server}"].cost_per_call_usd` };
  }
  return { estimate_usd: 0, priced: false, source: "未标价" };
}

export function costLimitUsd(config: Record<string, unknown>): number | null {
  const v = config.mcp_cost_limit_usd;
  if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
  return null;
}

export class McpCostTracker {
  home: string;
  file: string;
  constructor(home?: string) {
    this.home = resolveNyraHome(home);
    this.file = join(this.home, "mcp_spend.jsonl");
  }

  totalUsd(): number {
    return this.totalUsdWithMeta().totalUsd;
  }

  /**
   * 带坏行数的累计（第 44 批）：skipped>0 时 totalUsd 只是下界、
   * incomplete=true——坏行可能正是花掉的钱，判定处不能拿它放行。
   */
  totalUsdWithMeta(): { totalUsd: number; skipped: number; incomplete: boolean } {
    if (!existsSync(this.file)) return { totalUsd: 0, skipped: 0, incomplete: false };
    let total = 0;
    let skipped = 0;
    for (const line of readFileSync(this.file, "utf-8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line) as McpSpendRecord;
        if (!rec || typeof rec !== "object" || typeof rec.status !== "string") { skipped += 1; continue; }
        if (rec.status === "called") total += Number(rec.estimate_usd) || 0;
      } catch { skipped += 1; }
    }
    return { totalUsd: total, skipped, incomplete: skipped > 0 };
  }

  /** 某本地自然月（YYYY-MM）的 MCP 花费合计（只计 status=called 的）。 */
  monthTotalUsd(month: string): number {
    return this.monthTotalUsdWithMeta(month).totalUsd;
  }

  /** 带坏行数的月合计（第 44 批）：坏行月份不明，skipped>0 即 incomplete。 */
  monthTotalUsdWithMeta(month: string): { totalUsd: number; skipped: number; incomplete: boolean } {
    if (!existsSync(this.file)) return { totalUsd: 0, skipped: 0, incomplete: false };
    let total = 0;
    let skipped = 0;
    for (const line of readFileSync(this.file, "utf-8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line) as McpSpendRecord;
        if (!rec || typeof rec !== "object" || typeof rec.status !== "string") { skipped += 1; continue; }
        if (rec.status !== "called") continue;
        const d = new Date(rec.ts);
        if (Number.isNaN(d.getTime())) { skipped += 1; continue; }
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
        if (key === month) total += Number(rec.estimate_usd) || 0;
      } catch { skipped += 1; }
    }
    return { totalUsd: total, skipped, incomplete: skipped > 0 };
  }

  /** 调用前检查：返回 null 表示可调用；返回字符串表示停手原因。 */
  checkBeforeCall(config: Record<string, unknown>, server: string, tool: string): { estimate_usd: number; priced: boolean; source: string; blocked: string | null; incomplete: boolean; skipped: number } {
    const est = estimateToolCost(config, server, tool);
    const limit = costLimitUsd(config);
    const { totalUsd, skipped, incomplete } = this.totalUsdWithMeta();
    // 第 44 批 fail-closed：设了上限但账本有坏行时，累计只是下界，
    // 无法证明没超上限——不放行，先修账本。没设上限时照常调用，
    // 但 stderr 警告账本不完整，不静默。
    if (limit !== null && incomplete) {
      return {
        ...est, incomplete, skipped,
        blocked: `MCP 花费账本有 ${skipped} 行损坏，累计 $${totalUsd.toFixed(4)} 只是下界，无法证明没超上限 $${limit.toFixed(4)}；已停手，未调用 ${server}.${tool}。请检查 mcp_spend.jsonl 的坏行。`,
      };
    }
    if (incomplete) {
      process.stderr.write(`警告：MCP 花费账本有 ${skipped} 行损坏，累计只是下界（未设上限，本次照常调用）。\n`);
    }
    if (limit !== null && totalUsd + est.estimate_usd > limit) {
      return {
        ...est, incomplete, skipped,
        blocked: `MCP 成本上限已到：本次预估 $${est.estimate_usd.toFixed(4)}，累计 $${totalUsd.toFixed(4)}，上限 $${limit.toFixed(4)}；已停手，未调用 ${server}.${tool}。请在设置里调高 mcp_cost_limit_usd 后再试。`,
      };
    }
    return { ...est, blocked: null, incomplete, skipped };
  }

  /** 调用前显示给用户的一行预估（调用前出现，见 gateway / api/mcp/call）。 */
  estimateLine(config: Record<string, unknown>, server: string, tool: string): string {
    const est = estimateToolCost(config, server, tool);
    const limit = costLimitUsd(config);
    const priced = est.priced ? `预估 $${est.estimate_usd.toFixed(4)}` : "未标价（预估 $0.0000）";
    const { totalUsd, skipped } = this.totalUsdWithMeta();
    const limitText = limit === null ? "未设上限" : `上限 $${limit.toFixed(4)}，已用 $${totalUsd.toFixed(4)}`;
    const badNote = skipped > 0 ? `（账本有 ${skipped} 行损坏，累计为下界）` : "";
    return `MCP 调用 ${server}.${tool}：${priced}（${est.source}）；${limitText}${badNote}。`;
  }

  record(server: string, tool: string, estimateUsd: number, status: McpSpendRecord["status"]): McpSpendRecord {
    const total = this.totalUsd() + (status === "called" ? estimateUsd : 0);
    const rec: McpSpendRecord = {
      ts: new Date().toISOString(), server, tool, estimate_usd: estimateUsd, status, total_usd_after: total,
    };
    try {
      mkdirSync(this.home, { recursive: true, mode: 0o700 });
      appendFileSync(this.file, JSON.stringify(rec) + "\n", "utf-8");
      scheduleCoalescedFsync(this.file);
    } catch (err) { /* 记账失败不阻塞调用本身，但丢账要可见（第 44 批） */ warnAuditWriteFailure("mcp_spend.jsonl", err); }
    return rec;
  }
}
