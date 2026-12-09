// tests/node/test-knowledge-vectors.test.ts — 知识库向量检索最小可用版
// （十年清单第 10 项，缺口 33）：默认关、本地 Ollama（fake fetch）、
// SQLite 存向量、向量召回 + 现有 rerank、没建索引/服务不可用时回落 BM25
// 并写明、扩展装不上时走精确扫描。全部用注入的 fake fetch：不连真实
// Ollama、不发任何东西出去。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { join } from "node:path";
import { KnowledgeBase } from "../../src/knowledge.ts";
import {
  indexKnowledgeVectors,
  isKnowledgeVectorEnabled,
  kbAtomicTmpPath,
  KnowledgeVectorStore,
  loadKnowledgeVectorsConfig,
  normalizeVector,
  saveKnowledgeVectorsConfig,
  searchKnowledgeDetailed,
  vecExtensionProbe,
  vectorsDbPath,
} from "../../src/knowledgeVectors.ts";
import { knowledgeVectorsMain } from "../../src/knowledgeVectorsCli.ts";
import { knowledgeMain } from "../../src/knowledge.ts";
import { RunStore } from "../../src/runs.ts";
import type { FetchFn } from "../../src/memoryEmbeddings.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** 按文本内容给向量的 fake fetch：含 猫/喵 → [1,0,0]，含 狗/汪 → [0,1,0]，
 * 含 鸟/麻雀 → [0,0,1]，其余 → [0,0,0]（与谁都不像）。 */
function makeFakeFetch(counter: { calls: number; inputs: string[][] }): FetchFn {
  return async (_url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
    counter.calls += 1;
    const body = JSON.parse(init.body) as { model?: string; input?: string[] };
    const inputs = body.input ?? [];
    counter.inputs.push([...inputs]);
    const embeddings = inputs.map((text: string) => {
      if (text.includes("猫") || text.includes("喵")) return [1, 0, 0];
      if (text.includes("狗") || text.includes("汪")) return [0, 1, 0];
      if (text.includes("鸟") || text.includes("麻雀")) return [0, 0, 1];
      return [0, 0, 0];
    });
    return { ok: true, status: 200, json: async () => ({ embeddings }) };
  };
}

const downFetch: FetchFn = async () => {
  throw new Error("fetch failed");
};

/** 建一个带 3 条短笔记的库（每条一个父块、无子块，共 3 个评分单元）。 */
function setupKb(home: string, base = "kb1"): KnowledgeBase {
  const kb = new KnowledgeBase(join(home, "knowledge"));
  kb.create(base, "测试库");
  kb.addText(base, "猫喜欢晒太阳，猫是夜行动物，猫爱干净，猫会发出呼噜声。", "猫的习性", "cats.md");
  kb.addText(base, "狗喜欢散步，狗很忠诚，狗爱摇尾巴。", "狗的习性", "dogs.md");
  kb.addText(base, "麻雀在枝头叫，麻雀吃谷子。", "鸟类观察", "birds.md");
  return kb;
}

function enableVectors(home: string): void {
  const cfg = loadKnowledgeVectorsConfig(home);
  cfg.enabled = true;
  saveKnowledgeVectorsConfig(home, cfg);
}

test("KnowledgeVectorsTest.test_config_defaults_off", () => {
  const home = tmpHome("nyra-kbv-test-");
  try {
    const cfg = loadKnowledgeVectorsConfig(home);
    expect(cfg.enabled).toBe(false);
    expect(cfg.model).toBe("nomic-embed-text");
    expect(cfg.baseUrl).toBe("http://127.0.0.1:11434");
    expect(isKnowledgeVectorEnabled(home)).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("KnowledgeVectorsTest.test_normalize_vector", () => {
  expect(normalizeVector([3, 4])).toEqual([0.6, 0.8]);
  expect(normalizeVector([0, 0])).toEqual([0, 0]);
  expect(normalizeVector([1, 0, 0])).toEqual([1, 0, 0]);
});

test("KnowledgeVectorsTest.test_index_and_search_finds_what_bm25_misses", async () => {
  const home = tmpHome("nyra-kbv-test-");
  try {
    const kb = setupKb(home);
    enableVectors(home);
    const counter = { calls: 0, inputs: [] as string[][] };
    const fetchFn = makeFakeFetch(counter);
    const r = await indexKnowledgeVectors(kb, "kb1", { home, fetchFn });
    expect(r.enabled).toBe(true);
    expect(r.total).toBe(3);
    expect(r.indexed).toBe(3);
    expect(r.skipped).toBe(0);
    expect(r.dim).toBe(3);
    expect(r.extension.enabled).toBe(false);
    expect(counter.calls).toBe(1);
    // 向量库文件落盘、0600。
    const dbPath = vectorsDbPath(kb.dirOf("kb1"));
    expect(existsSync(dbPath)).toBe(true);
    if (process.platform !== "win32") {
      expect(statSync(dbPath).mode & 0o777).toBe(0o600);
    }
    // “喵星人”与任何笔记都没有关键词重叠，BM25 查不到；向量能召回猫那条。
    expect(kb.searchWithOptions("kb1", "喵星人")).toEqual([]);
    const detailed = await searchKnowledgeDetailed(kb, "kb1", "喵星人", { home, fetchFn });
    expect(detailed.via).toBe("vector");
    expect(detailed.results.length).toBe(1);
    expect(detailed.results[0][1].title).toBe("猫的习性");
    expect(detailed.results[0][0]).toBeCloseTo(1, 9);
    // searchAsync 同样走向量（ask 的路径）。
    const viaAsync = await kb.searchAsync("kb1", "喵星人", 5, { home, fetchFn });
    expect(viaAsync.length).toBe(1);
    expect(viaAsync[0][1].title).toBe("猫的习性");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("KnowledgeVectorsTest.test_index_is_idempotent_and_detects_changes", async () => {
  const home = tmpHome("nyra-kbv-test-");
  try {
    const kb = setupKb(home);
    enableVectors(home);
    const counter = { calls: 0, inputs: [] as string[][] };
    const fetchFn = makeFakeFetch(counter);
    const first = await indexKnowledgeVectors(kb, "kb1", { home, fetchFn });
    expect(first.indexed).toBe(3);
    // 第二遍内容没变：全跳过，不再调向量服务。
    const second = await indexKnowledgeVectors(kb, "kb1", { home, fetchFn });
    expect(second.indexed).toBe(0);
    expect(second.skipped).toBe(3);
    expect(counter.calls).toBe(1);
    // 加一条新笔记：只编新单元。
    kb.addText("kb1", "鱼在水里游，鱼用鳃呼吸。", "鱼的习性", "fish.md");
    const third = await indexKnowledgeVectors(kb, "kb1", { home, fetchFn });
    expect(third.indexed).toBe(1);
    expect(third.skipped).toBe(3);
    expect(counter.calls).toBe(2);
    expect(counter.inputs[1].length).toBe(1);
    expect(counter.inputs[1][0]).toContain("鱼");
    // 换模型：全量重编。
    const cfg = loadKnowledgeVectorsConfig(home);
    cfg.model = "other-model";
    saveKnowledgeVectorsConfig(home, cfg);
    const fourth = await indexKnowledgeVectors(kb, "kb1", { home, fetchFn });
    expect(fourth.indexed).toBe(4);
    expect(fourth.skipped).toBe(0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("KnowledgeVectorsTest.test_index_prunes_removed_units", async () => {
  const home = tmpHome("nyra-kbv-test-");
  try {
    const kb = setupKb(home);
    enableVectors(home);
    const counter = { calls: 0, inputs: [] as string[][] };
    await indexKnowledgeVectors(kb, "kb1", { home, fetchFn: makeFakeFetch(counter) });
    // 直接改 notes.jsonl 删掉狗那条（测试用的文件操作，模拟笔记被删）。
    const notesPath = join(kb.dirOf("kb1"), "notes.jsonl");
    const kept = readFileSync(notesPath, "utf-8").split("\n")
      .filter((l) => l.trim() && JSON.parse(l).title !== "狗的习性");
    writeFileSync(notesPath, kept.map((l) => l + "\n").join(""));
    const r = await indexKnowledgeVectors(kb, "kb1", { home, fetchFn: makeFakeFetch(counter) });
    expect(r.pruned).toBe(1);
    expect(r.total).toBe(2);
    const store = new KnowledgeVectorStore(vectorsDbPath(kb.dirOf("kb1")));
    try {
      store.openReadOnly();
      expect(store.count()).toBe(2);
    } finally {
      store.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("KnowledgeVectorsTest.test_fallback_when_not_indexed", async () => {
  const home = tmpHome("nyra-kbv-test-");
  try {
    const kb = setupKb(home);
    enableVectors(home);
    const counter = { calls: 0, inputs: [] as string[][] };
    // 没建索引：回落 BM25，写明原因；“猫喜欢”BM25 能命中。
    const detailed = await searchKnowledgeDetailed(kb, "kb1", "猫喜欢", { home, fetchFn: makeFakeFetch(counter) });
    expect(detailed.via).toBe("bm25-fallback");
    expect(detailed.reason ?? "").toContain("还没建向量索引");
    expect(detailed.results.length).toBeGreaterThan(0);
    expect(detailed.results[0][1].title).toBe("猫的习性");
    // 建了索引但服务挂了：同样回落，不抛错。
    await indexKnowledgeVectors(kb, "kb1", { home, fetchFn: makeFakeFetch(counter) });
    const down = await searchKnowledgeDetailed(kb, "kb1", "猫喜欢", { home, fetchFn: downFetch });
    expect(down.via).toBe("bm25-fallback");
    expect(down.reason ?? "").toContain("向量服务不可用");
    expect(down.results.length).toBeGreaterThan(0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("KnowledgeVectorsTest.test_disabled_matches_plain_bm25", async () => {
  const home = tmpHome("nyra-kbv-test-");
  try {
    const kb = setupKb(home);
    // 默认关：与 searchWithOptions 逐项一致。
    const counter = { calls: 0, inputs: [] as string[][] };
    const detailed = await searchKnowledgeDetailed(kb, "kb1", "猫喜欢", { home, fetchFn: makeFakeFetch(counter) });
    expect(detailed.via).toBe("bm25");
    const plain = kb.searchWithOptions("kb1", "猫喜欢");
    expect(detailed.results.map(([s, n]) => [s, n.id])).toEqual(plain.map(([s, n]) => [s, n.id]));
    expect(counter.calls).toBe(0);
    // 明确 --no-vector 也一样（配置开了也强制走 BM25）。
    enableVectors(home);
    const forced = await searchKnowledgeDetailed(kb, "kb1", "猫喜欢", { home, vector: false, fetchFn: makeFakeFetch(counter) });
    expect(forced.via).toBe("bm25");
    // 同步接口要求向量时直接报错，不静默回落。
    expect(() => kb.searchWithOptions("kb1", "猫喜欢", { vector: true })).toThrow("异步");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("KnowledgeVectorsTest.test_extension_missing_falls_back_to_scan", async () => {
  const home = tmpHome("nyra-kbv-test-");
  try {
    const kb = setupKb(home);
    enableVectors(home);
    const counter = { calls: 0, inputs: [] as string[][] };
    const fetchFn = makeFakeFetch(counter);
    // 没配扩展路径：探针说未配置，检索照样走精确扫描。
    expect(vecExtensionProbe("/nonexistent/vec0.so").enabled).toBe(false);
    await indexKnowledgeVectors(kb, "kb1", { home, fetchFn });
    const detailed = await searchKnowledgeDetailed(kb, "kb1", "喵星人", { home, fetchFn });
    expect(detailed.via).toBe("vector");
    expect(detailed.results[0][1].title).toBe("猫的习性");
    // 配了不存在的路径：同样回落扫描，不抛错。
    const cfg = loadKnowledgeVectorsConfig(home);
    cfg.vecExtensionPath = "/nonexistent/vec0.so";
    saveKnowledgeVectorsConfig(home, cfg);
    const r = await indexKnowledgeVectors(kb, "kb1", { home, fetchFn });
    expect(r.extension.enabled).toBe(false);
    expect(r.extension.reason).toContain("扩展加载失败");
    const again = await searchKnowledgeDetailed(kb, "kb1", "喵星人", { home, fetchFn });
    expect(again.via).toBe("vector");
    expect(again.results[0][1].title).toBe("猫的习性");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("KnowledgeVectorsTest.test_index_refuses_when_disabled", async () => {
  const home = tmpHome("nyra-kbv-test-");
  try {
    const kb = setupKb(home);
    const counter = { calls: 0, inputs: [] as string[][] };
    const r = await indexKnowledgeVectors(kb, "kb1", { home, fetchFn: makeFakeFetch(counter) });
    expect(r.enabled).toBe(false);
    expect(r.indexed).toBe(0);
    expect(counter.calls).toBe(0);
    expect(existsSync(vectorsDbPath(kb.dirOf("kb1")))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("KnowledgeVectorsTest.test_vector_events_registered_and_recorded", async () => {
  const home = tmpHome("nyra-kbv-test-");
  try {
    // 新事件已登记进 EVENT_FIELDS：appendEvent 认得，不抛错。
    const store = new RunStore(join(home, "runs"));
    const state = store.create("向量检索测试", "sess-1", home, "auto", 10);
    store.appendEvent(state.run_id, "kb_vector_indexed", { base: "kb1", indexed: 3, skipped: 0, pruned: 0, model: "nomic-embed-text" });
    store.appendEvent(state.run_id, "kb_vector_search", { base: "kb1", via: "vector", hits: 1 });
    const events = readFileSync(join(home, "runs", state.run_id, "events.jsonl"), "utf-8");
    expect(events).toContain("kb_vector_indexed");
    expect(events).toContain("kb_vector_search");
    // 建索引会写一条证据文件（无运行上下文时走证据通道）。
    const kb = setupKb(home);
    enableVectors(home);
    const counter = { calls: 0, inputs: [] as string[][] };
    await indexKnowledgeVectors(kb, "kb1", { home, fetchFn: makeFakeFetch(counter) });
    const evDir = join(home, "evidence", "knowledge-vectors");
    const files = existsSync(evDir) ? readdirSync(evDir) : [];
    expect(files.some((f) => f.includes("kb_vector_indexed"))).toBe(true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("KnowledgeVectorsTest.test_cli_on_off_status_index_clear", async () => {
  const home = tmpHome("nyra-kbv-test-");
  try {
    const kb = setupKb(home);
    const logs: string[] = [];
    const origOut = process.stdout.write.bind(process.stdout);
    const origErr = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((chunk: unknown) => { logs.push(String(chunk)); return true; }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: unknown) => { logs.push(String(chunk)); return true; }) as typeof process.stderr.write;
    try {
      expect(await knowledgeVectorsMain(["status", "kb1"], kb, home)).toBe(0);
      expect(logs.join("")).toContain("关（默认）");
      expect(logs.join("")).toContain("未建向量索引");
      logs.length = 0;
      expect(await knowledgeVectorsMain(["index", "kb1"], kb, home)).toBe(1);
      expect(logs.join("")).toContain("没开");
      logs.length = 0;
      expect(await knowledgeVectorsMain(["on"], kb, home)).toBe(0);
      expect(isKnowledgeVectorEnabled(home)).toBe(true);
      // 把向量服务地址指到一个死端口：CLI 的 index 不接 fake fetch，
      // 这样它一定连不上，只断言它如实报错、不静默成功。
      const deadCfg = loadKnowledgeVectorsConfig(home);
      deadCfg.baseUrl = "http://127.0.0.1:1";
      saveKnowledgeVectorsConfig(home, deadCfg);
      logs.length = 0;
      expect(await knowledgeVectorsMain(["status", "kb1"], kb, home)).toBe(0);
      expect(logs.join("")).toContain("开");
      logs.length = 0;
      const code = await knowledgeVectorsMain(["index", "kb1"], kb, home);
      expect(code).toBe(1);
      expect(logs.join("")).toContain("索引没建成");
      logs.length = 0;
      expect(await knowledgeVectorsMain(["off"], kb, home)).toBe(0);
      expect(isKnowledgeVectorEnabled(home)).toBe(false);
      logs.length = 0;
      expect(await knowledgeVectorsMain(["clear", "kb1"], kb, home)).toBe(1);
      expect(logs.join("")).toContain("--yes");
    } finally {
      process.stdout.write = origOut;
      process.stderr.write = origErr;
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("KnowledgeVectorsTest.test_cli_search_prints_retrieval_mode", async () => {
  const home = tmpHome("nyra-kbv-test-");
  try {
    const kb = setupKb(home);
    enableVectors(home);
    // 把向量服务地址指到一个死端口：CLI 的 search 不接 fake fetch，
    // 这样它一定连不上，只断言回落标记（不断言向量命中）。
    const deadCfg = loadKnowledgeVectorsConfig(home);
    deadCfg.baseUrl = "http://127.0.0.1:1";
    saveKnowledgeVectorsConfig(home, deadCfg);
    const counter = { calls: 0, inputs: [] as string[][] };
    await indexKnowledgeVectors(kb, "kb1", { home, fetchFn: makeFakeFetch(counter) });
    // knowledgeMain 的 search 走 searchDetailed：向量开着但 CLI 没接 fake
    // fetch，服务连不上 → 回落 BM25 并写明（不断言向量命中，只断言回落标记）。
    const logs: string[] = [];
    const origOut = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: unknown) => { logs.push(String(chunk)); return true; }) as typeof process.stdout.write;
    try {
      const code = await knowledgeMain(["search", "kb1", "猫喜欢"], join(home, "knowledge"));
      expect(code).toBe(0);
      expect(logs.join("")).toContain("检索方式：BM25（回落：");
      expect(logs.join("")).toContain("猫的习性");
    } finally {
      process.stdout.write = origOut;
    }
    // vectors 子命令能从 knowledgeMain 分发进去。
    const logs2: string[] = [];
    process.stdout.write = ((chunk: unknown) => { logs2.push(String(chunk)); return true; }) as typeof process.stdout.write;
    try {
      const code = await knowledgeMain(["vectors", "status", "kb1"], join(home, "knowledge"));
      expect(code).toBe(0);
      expect(logs2.join("")).toContain("已索引 3/3");
    } finally {
      process.stdout.write = origOut;
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// Windows 回归：原子写 tmp 路径曾用 `path.split("/").pop()` 取文件名，Windows
// 反斜杠切不开，tmp 文件名里嵌进整串绝对路径（带冒号），`writeFileSync` 报
// ENOENT——Node CI #931（67428c8）只有 Windows 任务失败、9 项全是本文件。
// 修复：`kbAtomicTmpPath` 用 `basename`。测试在 Linux 上跑，通过注入
// `node:path/win32` 断言 Windows 语义。
test("KnowledgeVectorsTest.test_win32_tmp_stays_in_same_dir_with_clean_name", () => {
  const winCfg = "C:\\Users\\x\\Temp\\d\\knowledge-vectors.json";
  const tmp = kbAtomicTmpPath(winCfg, path.win32);
  expect(path.win32.dirname(tmp)).toBe("C:\\Users\\x\\Temp\\d");
  const name = path.win32.basename(tmp);
  expect(name).toMatch(/^\.knowledge-vectors\.json\.\d+\.[0-9a-z]{6}\.tmp$/);
  expect(name).not.toContain("/");
  expect(name).not.toContain("\\");
  expect(name).not.toContain(":");
});

test("KnowledgeVectorsTest.test_posix_tmp_unchanged", () => {
  const tmp = kbAtomicTmpPath("/tmp/d/knowledge-vectors.json", path.posix);
  expect(path.posix.dirname(tmp)).toBe("/tmp/d");
  const name = path.posix.basename(tmp);
  expect(name).toMatch(/^\.knowledge-vectors\.json\.\d+\.[0-9a-z]{6}\.tmp$/);
  expect(name).not.toContain("/");
});
