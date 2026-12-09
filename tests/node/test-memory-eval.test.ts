import { test, expect, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MEMORY_EVAL_ENTRIES,
  MEMORY_EVAL_QUERIES,
  renderMemoryEvalSection,
  runMemoryEval,
} from "../../src/eval/memoryEval.ts";

const dirs: string[] = [];
function tmpHome(): string {
  const p = mkdtempSync(join(tmpdir(), "nyra-memory-eval-test-"));
  dirs.push(p);
  return p;
}
afterEach(() => {
  for (const p of dirs.splice(0)) rmSync(p, { recursive: true, force: true });
});

test("样本集形状：17 条记忆、6 个查询，相关下标都在范围内", () => {
  expect(MEMORY_EVAL_ENTRIES.length).toBe(17);
  expect(MEMORY_EVAL_QUERIES.length).toBe(6);
  for (const q of MEMORY_EVAL_QUERIES) {
    expect(q.relevant.length).toBeGreaterThan(0);
    for (const i of q.relevant) {
      expect(i).toBeGreaterThanOrEqual(0);
      expect(i).toBeLessThan(MEMORY_EVAL_ENTRIES.length);
    }
  }
});

test("两路实测：Nyra 召回召回率不低于 BM25 基线，且至少捡回一条基线漏的", async () => {
  const r = await runMemoryEval(tmpHome(), { k: 3 });
  expect(r.k).toBe(3);
  expect(r.queries.length).toBe(6);
  expect(r.summary.pathA.meanRecall).toBeGreaterThanOrEqual(r.summary.pathB.meanRecall);
  expect(r.summary.pathA.totalMissed).toBeLessThanOrEqual(r.summary.pathB.totalMissed);
  // “淘宝”问法：相关条目在 BM25 里排第 4，基线 top-3 够不着，Nyra 召回靠更宽上限捡回来。
  const taobao = r.queries.find((q) => q.query === "淘宝")!;
  expect(taobao.pathB.recall).toBe(0);
  expect(taobao.pathB.missed).toEqual([9]);
  expect(taobao.pathA.recall).toBe(1);
  expect(taobao.pathA.missed).toEqual([]);
  // 同义词问法两路都漏：实测的缺口，不藏。
  const synonym = r.queries.find((q) => q.query === "开店押金交多少")!;
  expect(synonym.pathA.recall).toBe(0);
  expect(synonym.pathB.recall).toBe(0);
});

test("确定性：同一 home 两次跑数字一致（不调模型、不联网）", async () => {
  const home = tmpHome();
  const a = await runMemoryEval(home, { k: 3 });
  const b = await runMemoryEval(home, { k: 3 });
  expect(b).toEqual(a);
});

test("报告段落：数字与漏召回行都在", async () => {
  const r = await runMemoryEval(tmpHome(), { k: 3 });
  const text = renderMemoryEvalSection(r);
  expect(text).toContain("记忆评估（6 个查询，固定样本；Nyra 召回上限 quick 5 / deep 10，BM25 基线上限 3）");
  expect(text).toContain("Nyra 召回：平均召回 83%");
  expect(text).toContain("BM25 基线：平均召回 67%");
  expect(text).toContain("“淘宝”漏：Nyra 召回漏 0 条，BM25 漏 1 条。");
  expect(text).toContain("“开店押金交多少”漏：Nyra 召回漏 1 条，BM25 漏 1 条。");
});
