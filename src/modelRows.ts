// src/modelRows.ts — 每任务模型行：第 5 批（nanoMuse N12）。
//
// 四行，各自选模型（nanoMuse 的 Chat / Operating the screen /
// Making pictures / Making clips）：
//   - chat：对话（默认行，Bot 与 CLI 任务都走这行）；
//   - operating：操作屏幕（Hands / 手机操作；没单独配就回落到 chat 行）；
//   - pictures：作图；clips：剪片（这两行没配模型就是不可用，不硬凑）。
//
// 配置（config.json 的 `models.rows` 一节，值是 "provider:model"）：
//   { "models": { "rows": { "chat": "deepseek:deepseek-flash", "operating": "...", ... } } }
// 没配或配错的行按 Automatic 顺序回落：chat 行落到默认 provider；
// operating 行落到 chat 行；pictures/clips 行没有可落的——直接报不可用。
// Nyra 不做 nanoMuse 那种“失败一次就点一下换一家云再跑一次”的按钮
// （自动兜底默认关、只用户开），行只是选模型与归属，不换跑道。
//
// 归属（便于成本归属）：调用方在记账时把行传进
// UsageLedger.recordDelta 的第 8 个参数；`nyra cost --show` 按行汇总；
// 任务开始时也可记一条 task_model_row 运行事件（task_id、row、model）。
// 不知道行的调用方不传，记为未归属行，不事后猜。
import { existsSync } from "node:fs";
import { join } from "node:path";
import { resolveHome, resolveProvider } from "./config.ts";
import { EvidenceStore } from "./evidence.ts";
import { resolveNyraHome } from "./memory.ts";
import { RunStore } from "./runs.ts";

export type ModelRowId = "chat" | "operating" | "pictures" | "clips";
export const MODEL_ROW_IDS: ModelRowId[] = ["chat", "operating", "pictures", "clips"];

export function modelRowLabel(row: ModelRowId): string {
  return row === "chat" ? "对话" : row === "operating" ? "操作屏幕" : row === "pictures" ? "作图" : "剪片";
}

export interface ModelRowResolution {
  row: ModelRowId;
  provider: string | null;
  model: string | null;
  /** "config" = 行里配了；"auto" = 按顺序回落；"unavailable" = 没配也没得落。 */
  source: "config" | "auto" | "unavailable";
  /** 人看的说明（为什么是这个模型 / 为什么不可用）。 */
  reason: string;
}

/** "provider:model" 拆成两段；格式不对返回 null（调用方按没配处理，不抛错）。 */
export function parseModelRef(ref: unknown): { provider: string; model: string } | null {
  if (typeof ref !== "string") return null;
  const idx = ref.indexOf(":");
  if (idx <= 0) return null;
  const provider = ref.slice(0, idx).trim();
  const model = ref.slice(idx + 1).trim();
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(provider) || !model) return null;
  return { provider, model };
}

function rowsConfig(config: Record<string, unknown>): Record<string, unknown> {
  const raw = (config as Record<string, unknown>)["models"];
  const m = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const rows = m["rows"] && typeof m["rows"] === "object" && !Array.isArray(m["rows"])
    ? (m["rows"] as Record<string, unknown>)
    : {};
  return rows;
}

/**
 * 解一行：行里配了合法的 "provider:model" 就用它（source config）；
 * 否则按 Automatic 顺序回落——chat 行落默认 provider，operating 行落
 * chat 行；pictures/clips 行没有可落的，报 unavailable。
 * 默认 provider 拿不到（没配 provider）时 chat/operating 行同样报
 * unavailable，不编一个模型出来。
 */
export function resolveModelRow(
  row: ModelRowId,
  config: Record<string, unknown>,
  home?: string,
): ModelRowResolution {
  const rows = rowsConfig(config);
  const configured = parseModelRef(rows[row]);
  if (configured) {
    return {
      row,
      provider: configured.provider,
      model: configured.model,
      source: "config",
      reason: `models.rows.${row} 配了 ${configured.provider}:${configured.model}`,
    };
  }
  if (row === "chat" || row === "operating") {
    try {
      const primary = resolveProvider({ home: home ?? resolveHome(), config });
      const fallbackNote =
        row === "operating" ? "operating 行没配，回落到 chat 行的默认模型" : "chat 行没配，用默认 provider";
      return {
        row,
        provider: primary.name,
        model: primary.model,
        source: "auto",
        reason: `${fallbackNote}（${primary.name}:${primary.model}）`,
      };
    } catch {
      return {
        row,
        provider: null,
        model: null,
        source: "unavailable",
        reason: "没配默认 provider，行不可用（先配 provider 再用这行）",
      };
    }
  }
  return {
    row,
    provider: null,
    model: null,
    source: "unavailable",
    reason: `${modelRowLabel(row)}行没配模型（models.rows.${row} 配一个 "provider:model" 才可用）`,
  };
}

/** 四行一次解完（`nyra models rows` 用）。 */
export function listModelRows(
  config: Record<string, unknown>,
  home?: string,
): ModelRowResolution[] {
  return MODEL_ROW_IDS.map((row) => resolveModelRow(row, config, home));
}

/**
 * 记一笔“任务用的模型行”（task_model_row 事件）：有对应运行目录时写
 * 它的 events.jsonl，没有时写 evidence/model-rows/ 下的证据文件；两路
 * 都失败返回 "none"，调用方不得静默（与 recordBotEvent 同款回落）。
 */
export function recordTaskModelRow(
  home: string,
  runId: string | null,
  fields: { task_id: string; row: ModelRowId; model: string },
): "events" | "evidence" | "none" {
  const nyraHome = resolveNyraHome(home);
  if (runId) {
    for (const sub of ["runs", "tasks"]) {
      const base = join(nyraHome, sub);
      if (!existsSync(join(base, runId))) continue;
      try {
        new RunStore(base).appendEvent(runId, "task_model_row", fields);
        return "events";
      } catch { /* 该 store 写失败就试下一个；都失败再走证据文件 */ }
    }
  }
  try {
    new EvidenceStore(join(nyraHome, "evidence"), "model-rows").save(
      "task_model_row",
      `task-model-row://${fields.task_id}`,
      `task_model_row ${fields.task_id} ${fields.row} ${fields.model}`,
    );
    return "evidence";
  } catch {
    return "none";
  }
}

/**
 * recordTaskModelRow 的 async 等价（第 97 批）：双通道落点/回落顺序/
 * 返回通道口径逐字一致，events 走 appendEventAsync、证据走
 * createAsync+saveAsync；运行目录存在性仍 existsSync 探测（与
 * reviewQueue async 双通道同款登记）。同步版保留兼容。
 */
export async function recordTaskModelRowAsync(
  home: string,
  runId: string | null,
  fields: { task_id: string; row: ModelRowId; model: string },
): Promise<"events" | "evidence" | "none"> {
  const nyraHome = resolveNyraHome(home);
  if (runId) {
    for (const sub of ["runs", "tasks"]) {
      const base = join(nyraHome, sub);
      if (!existsSync(join(base, runId))) continue;
      try {
        await new RunStore(base).appendEventAsync(runId, "task_model_row", fields);
        return "events";
      } catch { /* 该 store 写失败就试下一个；都失败再走证据文件 */ }
    }
  }
  try {
    await (await EvidenceStore.createAsync(join(nyraHome, "evidence"), "model-rows")).saveAsync(
      "task_model_row",
      `task-model-row://${fields.task_id}`,
      `task_model_row ${fields.task_id} ${fields.row} ${fields.model}`,
    );
    return "evidence";
  } catch {
    return "none";
  }
}
