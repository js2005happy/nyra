// src/mcpCost.ts — 付费 MCP 工具的成本显示与上限（第 3 阶段，方案 2.3）。
// 规则：调用前先显示预估成本；上限由用户在 config.json 里设
// `mcp_cost_limit_usd`（数字，未设 = 不设上限）；预估价来自
// `mcp_tool_costs`（{"服务器.工具": 美元}）或服务器级 `cost_per_call_usd`，
// 未标价的工具预估为 0 并在显示里写明“未标价”。超上限时停手并报信，
// 绝不先调用再算账。花费记到 NYRA_HOME/mcp_spend.jsonl（只追加，不改写）。
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { resolveNyraHome } from "./memory.ts";
import { scheduleCoalescedFsync } from "./fsyncCoalesce.ts";
import { warnAuditWriteFailure } from "./auditWarn.ts";
import { withFileLock } from "./fileLock.ts";
import { appendLedgerLine, readLedgerAllLines } from "./resourceLimits.ts";

export interface McpSpendRecord {
  ts: string;
  server: string;
  tool: string;
  estimate_usd: number;
  /**
   * pending：第 45 批调用前预留行（锁内 check+append），计入累计占额度；
   * 成功补 called（同 id，替换 pending 只计一次），失败补 failed
   * （同 id，冲正 pending 不计）。无 id 的旧 failed 行不冲正任何行。
   */
  status: "called" | "blocked_over_limit" | "failed" | "pending";
  total_usd_after: number;
  /** 预留 id（pending/called/failed 三行配对用；旧行没有）。 */
  id?: string;
}

/** pending 预留的存活上限：进程崩在调用中途时不永久占额度（与 budget 预留同口径 1 小时）。 */
export const MCP_PENDING_TTL_MS = 3_600_000;

export function estimateToolCost(
  config: Record<string, unknown>,
  server: string,
  tool: string,
): { estimate_usd: number; priced: boolean; source: string } {
  const perTool = config["mcp_tool_costs"] as Record<string, unknown> | undefined;
  const key = `${server}.${tool}`;
  if (perTool && typeof perTool[key] === "number" && (perTool[key] as number) >= 0) {
    return { estimate_usd: perTool[key] as number, priced: true, source: `mcp_tool_costs["${key}"]` };
  }
  const servers = config["mcp_servers"] as Record<string, Record<string, unknown>> | undefined;
  const raw = servers?.[server];
  if (raw && typeof raw["cost_per_call_usd"] === "number" && (raw["cost_per_call_usd"] as number) >= 0) {
    return { estimate_usd: raw["cost_per_call_usd"] as number, priced: true, source: `mcp_servers["${server}"].cost_per_call_usd` };
  }
  return { estimate_usd: 0, priced: false, source: "未标价" };
}

export function costLimitUsd(config: Record<string, unknown>): number | null {
  const v = config["mcp_cost_limit_usd"];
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
  /**
   * 有效计费行：called 行 + 未冲正未过期的 pending 预留行。
   * called/failed 带 id 时先消掉同 id 的 pending（成功只计 called
   * 一次、失败冲正为零），无 id 的旧行按旧口径（called 计、failed 不计）。
   */
  private effectiveRows(): { rows: { amount: number; ts: string }[]; skipped: number } {
    const rows: { amount: number; ts: string }[] = [];
    const pendingById = new Map<string, { amount: number; ts: string }>();
    // 第 54 批：账本分段轮转后累计须读全部段；缺段计入 skipped
    // （累计只是下界，fail-closed 口径不变）。
    const { lines, missingSegments } = readLedgerAllLines(this.file);
    let skipped = missingSegments.length;
    for (const line of lines) {
      try {
        const rec = JSON.parse(line) as McpSpendRecord;
        if (!rec || typeof rec !== "object" || typeof rec.status !== "string") { skipped += 1; continue; }
        const amount = Number(rec.estimate_usd) || 0;
        if (rec.status === "pending") {
          if (typeof rec.id === "string" && rec.id) pendingById.set(rec.id, { amount, ts: rec.ts });
          else rows.push({ amount, ts: rec.ts });
        } else if (rec.status === "called") {
          if (typeof rec.id === "string") pendingById.delete(rec.id);
          rows.push({ amount, ts: rec.ts });
        } else if (rec.status === "failed") {
          if (typeof rec.id === "string") pendingById.delete(rec.id);
        }
      } catch { skipped += 1; }
    }
    const now = Date.now();
    for (const p of pendingById.values()) {
      const t = Date.parse(p.ts);
      // 过期 pending（进程崩在调用中途）不再占额度；时间解析不了的保守计入。
      if (Number.isFinite(t) && now - t > MCP_PENDING_TTL_MS) continue;
      rows.push(p);
    }
    return { rows, skipped };
  }

  totalUsdWithMeta(): { totalUsd: number; skipped: number; incomplete: boolean } {
    const { rows, skipped } = this.effectiveRows();
    const total = rows.reduce((s, r) => s + r.amount, 0);
    return { totalUsd: total, skipped, incomplete: skipped > 0 };
  }

  /** 某本地自然月（YYYY-MM）的 MCP 花费合计（只计 status=called 的）。 */
  monthTotalUsd(month: string): number {
    return this.monthTotalUsdWithMeta(month).totalUsd;
  }

  /** 带坏行数的月合计（第 44 批）：坏行月份不明，skipped>0 即 incomplete。 */
  monthTotalUsdWithMeta(month: string): { totalUsd: number; skipped: number; incomplete: boolean } {
    const { rows, skipped: badLines } = this.effectiveRows();
    let total = 0;
    let skipped = badLines;
    for (const r of rows) {
      const d = new Date(r.ts);
      if (Number.isNaN(d.getTime())) { skipped += 1; continue; }
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      if (key === month) total += r.amount;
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

  /** 追加一行（调用方须已持 mcp-spend 锁；total 按追加后的有效累计算）。 */
  private appendLocked(server: string, tool: string, estimateUsd: number, status: McpSpendRecord["status"], id?: string): McpSpendRecord {
    const rec: McpSpendRecord = {
      ts: new Date().toISOString(), server, tool, estimate_usd: estimateUsd, status, total_usd_after: 0,
      ...(id ? { id } : {}),
    };
    try {
      mkdirSync(this.home, { recursive: true, mode: 0o700 });
      appendLedgerLine(this.file, JSON.stringify(rec)); // 第 54 批：分段轮转
      scheduleCoalescedFsync(this.file);
    } catch (err) { /* 记账失败不阻塞调用本身，但丢账要可见（第 44 批） */ warnAuditWriteFailure("mcp_spend.jsonl", err); }
    rec.total_usd_after = this.totalUsd();
    return rec;
  }

  record(server: string, tool: string, estimateUsd: number, status: McpSpendRecord["status"]): McpSpendRecord {
    return withFileLock(this.home, "mcp-spend", () => this.appendLocked(server, tool, estimateUsd, status), { label: "MCP 花费账本" });
  }

  /**
   * 第 45 批：调用前锁内 check + append pending 预留行。旧口径
   * check 与 record 分离，并发调用各自 check 通过、一起穿透
   * mcp_cost_limit_usd；现在 pending 行立刻占额度，后到者在锁内
   * 读到含预留的累计。blocked 时同临界区记 blocked_over_limit 行。
   * 返回 reservationId，调用后必须 settleReservation 补 called/failed。
   */
  reserveBeforeCall(config: Record<string, unknown>, server: string, tool: string): {
    estimate_usd: number; priced: boolean; source: string;
    blocked: string | null; incomplete: boolean; skipped: number;
    reservationId: string | null;
  } {
    return withFileLock(this.home, "mcp-spend", () => {
      const check = this.checkBeforeCall(config, server, tool);
      if (check.blocked) {
        this.appendLocked(server, tool, check.estimate_usd, "blocked_over_limit");
        return { ...check, reservationId: null };
      }
      const id = `mcp_${randomBytes(6).toString("hex")}`;
      this.appendLocked(server, tool, check.estimate_usd, "pending", id);
      return { ...check, reservationId: id };
    }, { label: "MCP 花费账本" });
  }

  /**
   * 结算一笔 pending 预留：成功补 called（替换 pending 只计一次），
   * 失败补 failed 冲正（pending 不再占额度）。reservationId 为 null
   * （旧调用路径）时按普通 record 记。
   */
  settleReservation(reservationId: string | null, server: string, tool: string, estimateUsd: number, failed: boolean): McpSpendRecord {
    return withFileLock(this.home, "mcp-spend", () =>
      this.appendLocked(server, tool, estimateUsd, failed ? "failed" : "called", reservationId ?? undefined),
    { label: "MCP 花费账本" });
  }
}
