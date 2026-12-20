// src/costCli.ts — P2-1：`nyra cost` 子命令。
//
//   nyra cost --estimate "<task>" [--turns N] [--system-chars N] [--model M]
//   nyra cost --show                    当前定价配置
//
// 输出原则：给区间 + 明写假设。不打印"精确预估"这种骗人的数字。
import { estimateRunCost, resolvePricing, adjustEstimateForRecall, type Pricing } from "./cost.ts";
import { BudgetLedger, resolveStrictUnknownAmount } from "./budget.ts";
import { UsageLedger, monthKeyString, nextMonthlyResetDate, type DayTotal, type LedgerRecord } from "./usageLedger.ts";
import { McpCostTracker } from "./mcpCost.ts";
import { modelSwitchSummaryLine, modelSwitchSummaryLineAsync, summarizeModelSwitches, summarizeModelSwitchesAsync } from "./modelSwitch.ts";
import { t } from "./i18n.ts";

function parseFlags(argv: string[]): { estimate?: string | undefined; show: boolean; json: boolean; turns: number; systemChars: number; model?: string | undefined } {
  const out = { estimate: undefined as string | undefined, show: false, json: false, turns: 20, systemChars: 2000, model: undefined as string | undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const next = () => argv[++i];
      if (a === "--show") out.show = true;
      else if (a === "--json") out.json = true;
    else if (a === "--estimate") out.estimate = next();
    else if (a === "--turns") out.turns = parseInt(next() ?? "20", 10);
    else if (a === "--system-chars") out.systemChars = parseInt(next() ?? "2000", 10);
    else if (a === "--model") out.model = next();
    else if (!a.startsWith("-") && out.estimate === undefined) out.estimate = a;
  }
  return out;
}

interface PricingMonthlyView {
  spent: number; mcp: number; daily: [string, DayTotal][];
  byModel: ModelSpend[]; byRow: RowSpend[]; switchLine: string | null;
  activeReservedUsd: number; strict: boolean;
}

function printPricingTable(config: Record<string, unknown>, home?: string, view?: PricingMonthlyView): void {
  const table = config["pricing"];
  const entries = table && typeof table === "object" ? Object.entries(table as Record<string, unknown>) : [];
  if (entries.length === 0) {
    process.stdout.write(t("cost.pricingEmpty") + "\n");
    process.stdout.write(t("cost.pricingNoGuess") + "\n");
  } else {
    process.stdout.write(t("cost.pricingHead") + "\n");
    for (const [model, raw] of entries) {
      const p = resolvePricing({ [model]: raw }, model);
      if (!p) {
        process.stdout.write(`  ${model}：配置无效（已忽略）\n`);
        continue;
      }
      process.stdout.write(`  ${model}：输入 $${p.inputPer1M} / 输出 $${p.outputPer1M}\n`);
    }
  }
  const limit = typeof config["max_cost_usd"] === "number" ? config["max_cost_usd"] : null;
  process.stdout.write(t("cost.limitLine", { limit: limit === null ? t("cost.limitUnset") : "$" + limit.toFixed(2) }) + "\n");
  // 本月已花（记账展示，无月度上限；与 --max-cost 同口径的账本数）。
  if (home) {
    const v = view ?? gatherPricingMonthly(config, home);
    const { spent, mcp } = v;
    process.stdout.write(`本月已花：$${spent.toFixed(4)}（其中 MCP $${mcp.toFixed(4)}），${nextMonthlyResetDate()} 重置（仅记账，无月度上限）\n`);
    // Mika 想法批第 1 批：花费按天与按模型拆分（只读展示，账本数字不动）。
    // 按模型是现有字段（记录里只有 model，没有 provider 字段），不冒充 provider。
    const daily = v.daily;
    process.stdout.write(t("cost.dailyHead") + "\n");
    for (const [date, d] of daily) {
      process.stdout.write(t("cost.dailyLine", {
        date,
        spent: d.spent === null ? t("cost.dailyUnpriced") : `$${d.spent.toFixed(4)}`,
        tokens: d.total.toLocaleString(),
        calls: d.calls,
        note: d.incomplete ? t("cost.dailyPartial") : "",
      }) + "\n");
    }
    const byModel = v.byModel;
    if (byModel.length > 0) {
      process.stdout.write(t("cost.byModelHead") + "\n");
      for (const m of byModel) {
        process.stdout.write(t("cost.byModelLine", {
          model: m.model,
          spent: m.spentUsd === null ? t("cost.dailyUnpriced") : `$${m.spentUsd.toFixed(4)}`,
          tokens: m.totalTokens.toLocaleString(),
          calls: m.calls,
        }) + "\n");
      }
    }
    // 第 5 批：花费按模型行拆分（只汇总记了 row 的行，没记行的不归属、不猜）。
    const byRow = v.byRow;
    if (byRow.length > 0) {
      process.stdout.write(t("cost.byRowHead") + "\n");
      for (const r of byRow) {
        process.stdout.write(t("cost.byRowLine", {
          row: r.row,
          spent: r.spentUsd === null ? t("cost.dailyUnpriced") : `$${r.spentUsd.toFixed(4)}`,
          tokens: r.totalTokens.toLocaleString(),
          calls: r.calls,
        }) + "\n");
      }
    }
    // 备用模型切换通知：本月切过模型时，定价汇总里同样加一行切换统计。
    if (v.switchLine) process.stdout.write(v.switchLine + "\n");
    process.stdout.write(`在途预留：$${v.activeReservedUsd.toFixed(4)}；金额未知严格模式：${v.strict ? "开" : "关"}\n`);
  }
}

export interface ModelSpend {
  model: string;
  spentUsd: number | null;
  totalTokens: number;
  calls: number;
}

/**
 * Mika 想法批第 1 批：按模型汇总某月的用量行（纯函数）。账本记录里只有
 * model，没有 provider 字段——按模型聚合，不冒充 provider。model 为空时
 * 记“（未知模型）”；一行都没计价时 spentUsd 为 null，不写 0 冒充。
 */
export function summarizeByModel(records: LedgerRecord[], month: string): ModelSpend[] {
  const by = new Map<string, ModelSpend>();
  for (const r of records) {
    if (r.month !== month) continue;
    const model = r.model ?? "(未知模型)";
    const row = by.get(model) ?? { model, spentUsd: null, totalTokens: 0, calls: 0 };
    row.totalTokens += r.total_tokens || 0;
    row.calls += r.calls || 0;
    if (typeof r.spent_usd === "number") row.spentUsd = (row.spentUsd ?? 0) + r.spent_usd;
    by.set(model, row);
  }
  return [...by.values()].sort((a, b) => (b.spentUsd ?? 0) - (a.spentUsd ?? 0) || b.totalTokens - a.totalTokens);
}

export interface RowSpend {
  row: string;
  spentUsd: number | null;
  totalTokens: number;
  calls: number;
}

/**
 * 第 5 批：按模型行汇总某月的用量行（纯函数）。只汇总记了 row 的行；
 * 没记行的用量不归属到任何行、不猜。行名按 modelRows.ts 的四行显示，
 * 未知行名原样显示（不静默丢掉）。
 */
export function summarizeByRow(records: LedgerRecord[], month: string): RowSpend[] {
  const by = new Map<string, RowSpend>();
  for (const r of records) {
    if (r.month !== month) continue;
    if (!r.row) continue;
    const row = by.get(r.row) ?? { row: r.row, spentUsd: null, totalTokens: 0, calls: 0 };
    row.totalTokens += r.total_tokens || 0;
    row.calls += r.calls || 0;
    if (typeof r.spent_usd === "number") row.spentUsd = (row.spentUsd ?? 0) + r.spent_usd;
    by.set(r.row, row);
  }
  return [...by.values()].sort((a, b) => (b.spentUsd ?? 0) - (a.spentUsd ?? 0) || b.totalTokens - a.totalTokens);
}

function gatherPricingMonthly(config: Record<string, unknown>, home: string): PricingMonthlyView {
  const month = monthKeyString();
  const ledger = new UsageLedger(home);
  const llm = ledger.monthTotal(month);
  const mcp = new McpCostTracker(home).monthTotalUsd(month);
  const records = ledger.readAll();
  const budgetLedger = new BudgetLedger(home);
  budgetLedger.pruneExpired();
  return {
    spent: llm.spentUsd + mcp, mcp,
    daily: [...ledger.dailyTotals(7).entries()].sort(([a], [b]) => a.localeCompare(b)),
    byModel: summarizeByModel(records, month), byRow: summarizeByRow(records, month),
    switchLine: modelSwitchSummaryLine(home),
    activeReservedUsd: budgetLedger.activeReservedUsd(),
    strict: resolveStrictUnknownAmount(config),
  };
}

/** gatherPricingMonthly async 双生（118）：账本/MCP/预算走 Async 面；
 * 119 起 modelSwitch 汇总走双生。 */
async function gatherPricingMonthlyAsync(config: Record<string, unknown>, home: string): Promise<PricingMonthlyView> {
  const month = monthKeyString();
  const ledger = new UsageLedger(home);
  const llm = await ledger.monthTotalAsync(month);
  const mcp = await new McpCostTracker(home).monthTotalUsdAsync(month);
  const records = await ledger.readAllAsync();
  const budgetLedger = new BudgetLedger(home);
  await budgetLedger.pruneExpiredAsync();
  return {
    spent: llm.spentUsd + mcp, mcp,
    daily: [...(await ledger.dailyTotalsAsync(7)).entries()].sort(([a], [b]) => a.localeCompare(b)),
    byModel: summarizeByModel(records, month), byRow: summarizeByRow(records, month),
    switchLine: await modelSwitchSummaryLineAsync(home),
    activeReservedUsd: await budgetLedger.activeReservedUsdAsync(),
    strict: resolveStrictUnknownAmount(config),
  };
}

type CostFlags = ReturnType<typeof parseFlags>;
type CostOpts = { recalledCount?: number | undefined; home?: string };

/** @deprecated 第 118 批登记：async 路径改用 handleCostAsync；同步版保留兼容。 */
export function handleCost(argv: string[], config: Record<string, unknown>, model: string | null, opts?: { recalledCount?: number | undefined; home?: string }): number {
  const flags = parseFlags(argv);
  if (flags.show || (!flags.estimate && !flags.show)) {
    // --json：给 CI / 看板用（人看表格，机器拿结构）；契约同 savings/verdict。
    if (flags.json) {
      const monthly = opts?.home
        ? (() => {
          const month = monthKeyString();
          const ledger = new UsageLedger(opts.home!);
          const llm = ledger.monthTotal(month);
          const mcp = new McpCostTracker(opts.home!).monthTotalUsd(month);
          const daily = [...ledger.dailyTotals(7).entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, d]) => ({
            date, prompt_tokens: d.prompt, completion_tokens: d.completion, total_tokens: d.total,
            calls: d.calls, spent_usd: d.spent, incomplete: d.incomplete,
          }));
          return { spentUsd: llm.spentUsd + mcp, mcpUsd: mcp, month, resetAt: nextMonthlyResetDate(), modelSwitches: summarizeModelSwitches(opts.home!, month), daily, byModel: summarizeByModel(ledger.readAll(), month), byRow: summarizeByRow(ledger.readAll(), month) };
        })()
        : null;
      process.stdout.write(JSON.stringify(buildCostJson({
        model: flags.model ?? model, config,
        // 并发预算预留（可靠性打磨第 2 项第一批）：在途预留 + 严格模式。
        budget: opts?.home
          ? (() => {
            const ledger = new BudgetLedger(opts.home!);
            ledger.pruneExpired();
            return { activeReservedUsd: ledger.activeReservedUsd(), strictUnknownAmount: resolveStrictUnknownAmount(config) };
          })()
          : null,
        monthly,
      })) + "\n");
      if (!flags.estimate) return 0;
    } else {
      printPricingTable(config, opts?.home);
      if (!flags.estimate) return 0;
    }
  }

  return printEstimate(flags, config, model, opts);
}

/** estimate 尾段核（118 抽出，sync/async 共用）：纯计算+打印，文案逐字不变。 */
function printEstimate(flags: CostFlags, config: Record<string, unknown>, model: string | null, opts?: CostOpts): number {
  const task = flags.estimate ?? "";
  if (!task.trim()) {
    process.stderr.write("用法：nyra cost --estimate \"<任务>\"; nyra cost --show\n");
    return 2;
  }

  const useModel = flags.model ?? model;
  const pricing: Pricing | null = resolvePricing(config["pricing"], useModel);
  if (!pricing) {
    process.stdout.write(t("cost.cannotEstimate", { model: useModel ?? "(未配置)" }) + "\n");
    process.stdout.write(t("cost.pricingExample") + "\n");
    return 0;
  }

  const est = estimateRunCost({
    taskChars: [...task].length,
    systemChars: flags.systemChars,
    turns: Number.isFinite(flags.turns) && flags.turns > 0 ? flags.turns : 20,
    pricing,
  });

  const money = (v: number) => `$${v.toFixed(4)}`;
  process.stdout.write(t("cost.title", { model: useModel ?? "", in: pricing.inputPer1M, out: pricing.outputPer1M }) + "\n");
  process.stdout.write(t("cost.taskLen", { chars: [...task].length, sys: flags.systemChars }) + "\n");
  process.stdout.write(t("cost.optimistic", { turns: Math.min(2, flags.turns), usd: money(est.optimisticUsd) }) + "\n");
  process.stdout.write(t("cost.typical", { turns: Math.max(1, Math.ceil(flags.turns / 2)), usd: money(est.typicalUsd) }) + "\n");
  process.stdout.write(t("cost.pessimistic", { turns: flags.turns, usd: money(est.pessimisticUsd) }) + "\n");
  process.stdout.write(t("cost.tokens", { prompt: est.tokens.prompt.toLocaleString(), completion: est.tokens.completion.toLocaleString() }) + "\n");
  process.stdout.write("\n" + t("cost.assumptions") + "\n");
  for (const a of est.assumptions) process.stdout.write(`  - ${a}\n`);
  // 回忆感知：有历史可复用时给出下调后的投影（假设写死在 adjustEstimateForRecall 里）
  if (typeof opts?.recalledCount === "number") {
    const adj = adjustEstimateForRecall(est, opts.recalledCount, { turns: flags.turns, pricing });
    process.stdout.write("\n" + adj.note + "\n");
    if (adj.savedTurns > 0) {
      process.stdout.write(t("cost.recallAdjusted", {
        before: est.pessimisticUsd.toFixed(4),
        after: adj.pessimisticUsd.toFixed(4),
      }) + "\n");
    }
  }
  process.stdout.write("\n" + t("cost.suggest", { usd: est.pessimisticUsd.toFixed(2) }) + "\n");
  return 0;
}

/** handleCost async 双生（118）：--show/--json 账本面走 Async 双生，
 * estimate 尾段共用核；文案/退出码/JSON 契约逐字一致。 */
export async function handleCostAsync(argv: string[], config: Record<string, unknown>, model: string | null, opts?: CostOpts): Promise<number> {
  const flags = parseFlags(argv);
  if (flags.show || (!flags.estimate && !flags.show)) {
    if (flags.json) {
      let monthly = null;
      let budget = null;
      if (opts?.home) {
        const home = opts.home;
        const month = monthKeyString();
        const ledger = new UsageLedger(home);
        const llm = await ledger.monthTotalAsync(month);
        const mcp = await new McpCostTracker(home).monthTotalUsdAsync(month);
        const daily = [...(await ledger.dailyTotalsAsync(7)).entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, d]) => ({
          date, prompt_tokens: d.prompt, completion_tokens: d.completion, total_tokens: d.total,
          calls: d.calls, spent_usd: d.spent, incomplete: d.incomplete,
        }));
        const records = await ledger.readAllAsync();
        monthly = { spentUsd: llm.spentUsd + mcp, mcpUsd: mcp, month, resetAt: nextMonthlyResetDate(), modelSwitches: await summarizeModelSwitchesAsync(home, month), daily, byModel: summarizeByModel(records, month), byRow: summarizeByRow(records, month) };
        const budgetLedger = new BudgetLedger(home);
        await budgetLedger.pruneExpiredAsync();
        budget = { activeReservedUsd: await budgetLedger.activeReservedUsdAsync(), strictUnknownAmount: resolveStrictUnknownAmount(config) };
      }
      process.stdout.write(JSON.stringify(buildCostJson({ model: flags.model ?? model, config, budget, monthly })) + "\n");
      if (!flags.estimate) return 0;
    } else {
      printPricingTable(config, opts?.home, opts?.home ? await gatherPricingMonthlyAsync(config, opts.home) : undefined);
      if (!flags.estimate) return 0;
    }
  }
  return printEstimate(flags, config, model, opts);
}

/** 供 doctor/自检复用：把一次已结束运行的成本摘要成一行。 */

// ---- 机器可读（nyra cost --show --json）----
// 与 `savings --json` / `verdict --json` 同一套契约纪律：只加字段、不改名、不删字段。
// 数字型字段用 null 表示"没配/算不出"，不用 0 冒充——CI 里 `cap === null` 才该报警，
// 写成 0 会变成"上限是 0 美元"，含义完全相反。

export const COST_JSON_SCHEMA = 1;

export interface CostJson {
  schema_version: number;
  /** 当前模型名（没配置时为 null）。 */
  model: string | null;
  pricing: { model: string; input_per_1m: number; output_per_1m: number }[];
  /** 配置里存在但解析失败的模型名（能被静默忽略才是真问题）。 */
  invalid_pricing: string[];
  max_cost_usd: number | null;
  monthly: {
    spent_usd: number;
    mcp_usd: number;
    month: string;
    reset_at: string | null;
    /** 本月模型切换统计（次数、触发原因分布、最近一次）；0 次时 count 为 0、last 为 null。 */
    model_switches: {
      count: number;
      by_trigger: Record<string, number>;
      last: { from: string; to: string; trigger: string; at: string } | null;
    };
    /** 近 7 天每日（只在调用方传入时出现；不传时字段不存在，旧契约不变）。 */
    daily?: {
      date: string;
      prompt_tokens: number;
      completion_tokens: number;
      total_tokens: number;
      calls: number;
      spent_usd: number | null;
      incomplete: boolean;
    }[];
    /** 按模型汇总（本月；只在调用方传入时出现）。 */
    by_model?: { model: string; spent_usd: number | null; total_tokens: number; calls: number }[];
    /** 按模型行汇总（本月；只在调用方传入时出现，只含记了 row 的行）。 */
    by_row?: { row: string; spent_usd: number | null; total_tokens: number; calls: number }[];
  } | null;
  /** 并发预算预留（可靠性打磨第 2 项第一批）：在途预留 + 金额未知严格模式。 */
  budget: {
    active_reserved_usd: number;
    strict_unknown_amount: boolean;
  } | null;
}

/** 把 `--show` 要显示的东西整理成结构。纯函数之外的部分（账本）由调用方算好传入。 */
export function buildCostJson(input: {
  model: string | null;
  config: Record<string, unknown>;
  budget?: {
    activeReservedUsd: number; strictUnknownAmount: boolean;
  } | null;
  monthly: {
    spentUsd: number; mcpUsd: number; month: string; resetAt: string | null;
    modelSwitches?: { count: number; byTrigger: Record<string, number>; last: { from: string; to: string; trigger: string; at: string } | null };
    daily?: {
      date: string;
      prompt_tokens: number;
      completion_tokens: number;
      total_tokens: number;
      calls: number;
      spent_usd: number | null;
      incomplete: boolean;
    }[];
    byModel?: { model: string; spentUsd: number | null; totalTokens: number; calls: number }[];
    byRow?: { row: string; spentUsd: number | null; totalTokens: number; calls: number }[];
  } | null;
}): CostJson {
  const table = input.config["pricing"];
  const entries = table && typeof table === "object" ? Object.entries(table as Record<string, unknown>) : [];
  const pricing: CostJson["pricing"] = [];
  const invalid: string[] = [];
  for (const [name, raw] of entries) {
    const p = resolvePricing({ [name]: raw }, name);
    if (!p) { invalid.push(name); continue; }
    pricing.push({ model: name, input_per_1m: p.inputPer1M, output_per_1m: p.outputPer1M });
  }
  return {
    schema_version: COST_JSON_SCHEMA,
    model: input.model,
    pricing,
    invalid_pricing: invalid,
    max_cost_usd: typeof input.config["max_cost_usd"] === "number" ? input.config["max_cost_usd"] : null,
    monthly: input.monthly
      ? (() => {
        const m: NonNullable<CostJson["monthly"]> = {
          spent_usd: input.monthly.spentUsd,
          mcp_usd: input.monthly.mcpUsd,
          month: input.monthly.month,
          reset_at: input.monthly.resetAt,
          model_switches: {
            count: input.monthly.modelSwitches?.count ?? 0,
            by_trigger: input.monthly.modelSwitches?.byTrigger ?? {},
            last: input.monthly.modelSwitches?.last
              ? { from: input.monthly.modelSwitches.last.from, to: input.monthly.modelSwitches.last.to, trigger: input.monthly.modelSwitches.last.trigger, at: input.monthly.modelSwitches.last.at }
              : null,
          },
        };
        // 只加字段：不传时字段不存在，旧契约（C5 的 toEqual）不变。
        if (input.monthly.daily !== undefined) m.daily = input.monthly.daily;
        if (input.monthly.byModel !== undefined) {
          m.by_model = input.monthly.byModel.map((b) => ({
            model: b.model, spent_usd: b.spentUsd, total_tokens: b.totalTokens, calls: b.calls,
          }));
        }
        if (input.monthly.byRow !== undefined) {
          m.by_row = input.monthly.byRow.map((b) => ({
            row: b.row, spent_usd: b.spentUsd, total_tokens: b.totalTokens, calls: b.calls,
          }));
        }
        return m;
      })()
      : null,
    budget: input.budget
      ? { active_reserved_usd: input.budget.activeReservedUsd, strict_unknown_amount: input.budget.strictUnknownAmount }
      : null,
  };
}
