// src/eval/memoryEval.ts — 记忆召回质量评估（nanoMuse N13 的“记忆评测”，
// MemGUI-Bench 的思路：跨步骤/多尝试的记忆召回进评测集）。
//
// 固定样本：17 条记忆 + 6 个查询，每个查询标好相关的条目（按条目
// 下标，不按随机 id）。同一组查询跑两路，对照：
//   A 路（Nyra 召回）：recallBeforeReply——quick（MEMORY.md BM25 上限
//      5 + 知识库）不够 2 条再升级 deep（上限 10 + 会话 FTS5）；语义
//      召回默认关，本评估不走 Ollama、不联网。
//   B 路（BM25 基线）：searchMemoryEntries 单文件 BM25，上限 k（默认 3，
//      与 buildMemorySection 的单次上限同口径）。
// 对照不是同 k 比：A 路按生产上限跑（quick 5 / deep 10），B 路按单次
// 上限 3 跑；比的是两路按各自配置跑出来的召回与漏召回。指标：
// recall（相关条目找回的比例）、precision（找回里相关的比例）、
// 漏召回条数。结果进回放报告（renderMemoryEvalSection），也供
// nyra eval replay --json 输出。
//
// 样本是为测“召回”而写的夹具：有两路都命中的、有 A 路靠更宽上限
// 捡回来的（“淘宝”问法下相关条目在 BM25 里排第 4，基线 top-3 够不着）、
// 有两路都漏的（同义词问法）；数字是实测，不是断言。

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recallBeforeReply } from "../activeMemory.ts";
import {
  listMemoryEntries,
  searchMemoryEntries,
} from "../memory.ts";

/** 固定记忆样本（每行一条，行首带时间戳，与记忆文件同格式）。 */
export const MEMORY_EVAL_ENTRIES: readonly string[] = [
  "淘宝店名是纳文百货。",
  "京东店名是怪好看的衣柜。",
  "拼多多店名是暖绒集市。",
  "淘宝保证金是 1000 元。",
  "京东保证金是 500 元。",
  "拼多多保证金是 500 元。",
  "淘宝主营收纳用品。",
  "京东主营围巾。",
  "拼多多主营围巾。",
  "淘宝客服邮箱是 kefu@example.test。",
  "京东客服邮箱是 service@example.test。",
  "拼多多退货地址在浙江义乌。",
  "保证金不足会影响报名活动。",
  "保证金可以用保证金保险代替现金。",
  "淘宝保证金保险一年 30 元。",
  "淘宝店：纳文百货。",
  "淘宝发货地是浙江义乌。",
];

export interface MemoryEvalQuery {
  query: string;
  /** 相关的条目下标（见 MEMORY_EVAL_ENTRIES）。 */
  relevant: number[];
}

/** 固定查询样本（含同义词问法：押金=保证金，两路都应漏掉，见 missed）。 */
export const MEMORY_EVAL_QUERIES: readonly MemoryEvalQuery[] = [
  { query: "淘宝店叫什么名字", relevant: [0] },
  { query: "京东保证金多少", relevant: [4] },
  { query: "哪个店主营围巾", relevant: [7, 8] },
  { query: "淘宝保证金保险多少钱", relevant: [14] },
  { query: "淘宝", relevant: [9] },
  { query: "开店押金交多少", relevant: [3] },
];

export interface MemoryEvalQueryResult {
  query: string;
  relevant: number[];
  pathA: {
    retrieved: number[];
    recall: number;
    precision: number;
    missed: number[];
    /** A 路本轮的档位（quick 上限 5，deep 上限 10）。 */
    tier: string;
  };
  pathB: { retrieved: number[]; recall: number; precision: number; missed: number[] };
}

export interface MemoryEvalResult {
  /** B 路（BM25 基线）的上限；A 路上限是 quick 5 / deep 10（见各查询的 tier）。 */
  k: number;
  queries: MemoryEvalQueryResult[];
  summary: {
    pathA: { meanRecall: number; meanPrecision: number; totalMissed: number };
    pathB: { meanRecall: number; meanPrecision: number; totalMissed: number };
  };
}

function metrics(retrieved: number[], relevant: number[]) {
  const hit = retrieved.filter((i) => relevant.includes(i));
  return {
    retrieved,
    recall: relevant.length === 0 ? 1 : hit.length / relevant.length,
    precision: retrieved.length === 0 ? 0 : hit.length / retrieved.length,
    missed: relevant.filter((i) => !retrieved.includes(i)),
  };
}

function seedMemoryFile(memoryPath: string): void {
  const lines = MEMORY_EVAL_ENTRIES.map(
    (text, i) => `- [2026-12-08 10:${String(i).padStart(2, "0")}] ${text}`,
  );
  writeFileSync(memoryPath, lines.join("\n") + "\n", { mode: 0o600 });
}

/**
 * 在给定 home 里跑记忆评估：先把固定样本写进 <home>/MEMORY.md，
 * 再对每个查询跑 A 路与 B 路。调用方负责 home 是临时目录（CLI 用
 * mkdtemp 建、用完删）；本函数不删 home、不联网、不调模型。
 */
export async function runMemoryEval(
  home: string,
  opts: { k?: number; memoryPath?: string } = {},
): Promise<MemoryEvalResult> {
  const k = Math.max(1, Math.floor(opts.k ?? 3));
  const memoryPath = opts.memoryPath ?? join(home, "MEMORY.md");
  seedMemoryFile(memoryPath);
  const entries = listMemoryEntries(memoryPath, home);
  const indexById = new Map(entries.map((e, i) => [e.id, i]));
  const queries: MemoryEvalQueryResult[] = [];
  for (const q of MEMORY_EVAL_QUERIES) {
    // A 路：Nyra 召回（quick 不够再 deep；语义默认关）。取回的全部
    // 记忆命中，不截到 k——A 路的上限就是 quick 5 / deep 10。
    const recall = await recallBeforeReply(home, q.query, { memoryPath });
    const retrievedA = recall.hits
      .filter((h) => h.source === "memory")
      .map((h) => indexById.get(h.ref))
      .filter((i): i is number => i !== undefined);
    // B 路：单文件 BM25 基线，上限 k。
    const retrievedB = searchMemoryEntries(memoryPath, q.query, { limit: k, home }).map(
      ({ entry }) => indexById.get(entry.id),
    ).filter((i): i is number => i !== undefined);
    queries.push({
      query: q.query,
      relevant: q.relevant,
      pathA: { ...metrics([...new Set(retrievedA)], q.relevant), tier: recall.tier },
      pathB: metrics([...new Set(retrievedB)], q.relevant),
    });
  }
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  return {
    k,
    queries,
    summary: {
      pathA: {
        meanRecall: mean(queries.map((q) => q.pathA.recall)),
        meanPrecision: mean(queries.map((q) => q.pathA.precision)),
        totalMissed: queries.reduce((n, q) => n + q.pathA.missed.length, 0),
      },
      pathB: {
        meanRecall: mean(queries.map((q) => q.pathB.recall)),
        meanPrecision: mean(queries.map((q) => q.pathB.precision)),
        totalMissed: queries.reduce((n, q) => n + q.pathB.missed.length, 0),
      },
    },
  };
}

/** 记忆评估的报告段落（进回放报告；数字是实测）。 */
export function renderMemoryEvalSection(result: MemoryEvalResult): string {
  const pct = (r: number) => `${(r * 100).toFixed(0)}%`;
  const lines = [
    `记忆评估（${result.queries.length} 个查询，固定样本；Nyra 召回上限 quick 5 / deep 10，BM25 基线上限 ${result.k}）：`,
    `  Nyra 召回：平均召回 ${pct(result.summary.pathA.meanRecall)}，平均精确 ${pct(result.summary.pathA.meanPrecision)}，漏 ${result.summary.pathA.totalMissed} 条；`,
    `  BM25 基线：平均召回 ${pct(result.summary.pathB.meanRecall)}，平均精确 ${pct(result.summary.pathB.meanPrecision)}，漏 ${result.summary.pathB.totalMissed} 条。`,
  ];
  for (const q of result.queries) {
    if (q.pathA.missed.length > 0 || q.pathB.missed.length > 0) {
      lines.push(
        `  “${q.query}”漏：Nyra 召回漏 ${q.pathA.missed.length} 条，BM25 漏 ${q.pathB.missed.length} 条。`,
      );
    }
  }
  return lines.join("\n");
}

/** 建一个临时 home 跑记忆评估、用完删掉（CLI 用；测试自己建 home）。 */
export async function runMemoryEvalInTempHome(opts: { k?: number } = {}): Promise<MemoryEvalResult> {
  const home = mkdtempSync(join(tmpdir(), "nyra-memory-eval-"));
  try {
    return await runMemoryEval(home, opts);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
