// tests/node/test-batch62-core-lazy-semantic-cache.test.ts — 第 62 批守卫：
// agent/tools 核心图低频实现动态 import（schema 常驻、实现首用才载），
// gateway 静态图不许回涨；semantic listSemanticFacts 走最新版缓存，
// 文件不变不重解析、追加只折增量。61 批静态图 155 模块/4254KB、
// RSS 53.6MB；本批 129 模块/3437KiB。
import { test, expect } from "bun:test";
import { readFileSync, existsSync, statSync, mkdtempSync, rmSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, normalize } from "node:path";
import { TOOL_SCHEMAS } from "../../src/tools.ts";
import {
  createSemanticFact, listSemanticFacts,
  semanticLatestCacheStatsForTests, resetSemanticLatestCacheForTests,
  SEMANTIC_FACTS_FILE,
} from "../../src/semanticFacts.ts";

const ROOT = join(import.meta.dir, "../..");
const SRC = join(ROOT, "src");

// 已懒模块：不得出现在 gateway 静态传递闭包里。
const LAZY = [
  "office", "computer", "computerTask", "poppy", "mediaIngest",
  "mediaScopes", "bughunt", "cdpBrowser", "browserUse", "lsp",
  "vision", "sessionSearch", "multiModel", "notes", "activeMemory",
  "memoryEmbeddings", "knowledge", "toolPool", "knowledgeFetch",
  "connectors/gmail", "connectors/shopify", "connectors/slack",
  "connectors/registry", "connectors/directory",
];

function staticGraph(entry: string): Map<string, number> {
  const seen = new Map<string, number>();
  const walk = (p: string) => {
    if (seen.has(p) || !existsSync(p)) return;
    seen.set(p, statSync(p).size);
    let s: string;
    try { s = readFileSync(p, "utf-8"); } catch { return; }
    const code = s.replace(/^import\s+type\b[^;]*;$/gm, "");
    for (const m of code.matchAll(/^import\s[^;]*?from\s+"(\.[^"]+)";/gm)) {
      walk(normalize(join(dirname(p), m[1]!)));
    }
    for (const m of s.matchAll(/^import\s+"(\.[^"]+)";/gm)) {
      walk(normalize(join(dirname(p), m[1]!)));
    }
    for (const m of code.matchAll(/^export\s[^;]*?from\s+"(\.[^"]+)";/gm)) {
      walk(normalize(join(dirname(p), m[1]!)));
    }
  };
  walk(entry);
  return seen;
}

test("Batch62.test_core_lazy_modules_exit_gateway_graph", () => {
  const graph = staticGraph(join(SRC, "gateway.ts"));
  const bytes = [...graph.values()].reduce((a, b) => a + b, 0);
  // 62 批实测 129 模块 / 3437KiB；上限留约 8% 余量。
  expect(graph.size).toBeLessThanOrEqual(140);
  expect(bytes).toBeLessThanOrEqual(3750 * 1024);
  for (const mod of LAZY) {
    expect(graph.has(join(SRC, `${mod}.ts`))).toBe(false);
  }
  // bm25 叶模块常驻（tokenize/scoreBm25），knowledge 本体已退出。
  expect(graph.has(join(SRC, "bm25.ts"))).toBe(true);
});

test("Batch62.test_no_static_from_lazy_in_core_entries", () => {
  for (const entry of ["tools.ts", "agent.ts", "gateway.ts"]) {
    const src = readFileSync(join(SRC, entry), "utf-8");
    const code = src.replace(/^import\s+type\b[^;]*;$/gm, "");
    for (const mod of LAZY) {
      expect(code).not.toContain(`from "./${mod}.ts"`);
    }
  }
  // semanticFacts 改引 bm25 叶模块，不再拉 knowledge 本体。
  const sem = readFileSync(join(SRC, "semanticFacts.ts"), "utf-8");
  expect(sem).not.toContain('from "./knowledge.ts"');
  expect(sem).toContain('from "./bm25.ts"');
});

test("Batch62.test_tool_schemas_still_66", () => {
  expect(TOOL_SCHEMAS.length).toBe(66);
});

test("Batch62.test_semantic_list_cache_no_reparse", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b62-"));
  try {
    resetSemanticLatestCacheForTests();
    for (let i = 0; i < 30; i++) {
      const f = createSemanticFact(home, {
        subject: `主题${i}`, content: `事实正文第${i}条`, category: "about_you",
        sourceSession: "s1", entryId: null, evidenceQuotes: [`事实正文第${i}条`],
      });
      expect(f).not.toBeNull();
    }
    const first = listSemanticFacts(home);
    expect(first.length).toBe(30);
    const afterFirst = semanticLatestCacheStatsForTests().parsedLines;
    // 文件不变连跑多次：零新增解析，结果逐字一致。
    for (let i = 0; i < 10; i++) {
      expect(JSON.stringify(listSemanticFacts(home))).toBe(JSON.stringify(first));
    }
    expect(semanticLatestCacheStatsForTests().parsedLines).toBe(afterFirst);
    // 返回隔离：改返回值不污染缓存。
    first[0]!.evidenceQuotes.push("污染");
    expect(listSemanticFacts(home)[0]!.evidenceQuotes).not.toContain("污染");
    // 外部追加一行：只折增量（解析行数增量远小于全量 31）。
    const extra = {
      id: "fact_0123456789ab", subject: "外部主题", content: "外部追加事实",
      category: "about_you", sourceSession: "s2", entryId: null,
      evidenceQuotes: ["外部追加事实"], status: "active", revision: 1,
      createdAt: "2026-12-16T00:00:00.000Z", updatedAt: "2026-12-16T00:00:00.000Z",
      validUntil: null, supersedes: null, supersededBy: null, actor: "cli",
    };
    appendFileSync(join(home, SEMANTIC_FACTS_FILE), JSON.stringify(extra) + "\n");
    const grown = listSemanticFacts(home);
    expect(grown.some((f) => f.id === extra.id)).toBe(true);
    const delta = semanticLatestCacheStatsForTests().parsedLines - afterFirst;
    expect(delta).toBeLessThanOrEqual(2);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
