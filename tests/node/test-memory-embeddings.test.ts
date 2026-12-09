// tests/node/test-memory-embeddings.test.ts — 可选本地向量召回（nanoMuse N10）：
// 回环地址强制、余弦相似度、索引去重、按意思召回、关了/服务没起来时回落 null。
// 全部用注入的 fake fetch：不连真实 Ollama、不发任何东西出去。
import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rememberMemoryEntry } from "../../src/memoryGate.ts";
import {
  isLoopbackUrl,
  cosineSimilarity,
  embedTexts,
  indexMemoryEmbeddings,
  recallByMeaning,
  loadMemoryEmbeddingsConfig,
  saveMemoryEmbeddingsConfig,
  type FetchFn,
} from "../../src/memoryEmbeddings.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** 按文本内容给向量的 fake fetch：含“苹果”→[1,0]，含“开车”→[0,1]，其余→[0,0]（与谁都不像）。 */
function makeFakeFetch(counter: { calls: number }): FetchFn {
  return async (url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
    counter.calls += 1;
    const body = JSON.parse(init.body) as { model?: string; input?: string[] };
    const embeddings = (body.input ?? []).map((text: string) => {
      if (text.includes("苹果")) return [1, 0];
      if (text.includes("开车")) return [0, 1];
      return [0, 0];
    });
    return { ok: true, status: 200, json: async () => ({ embeddings }) };
  };
}

function addEntry(home: string, subject: string, content: string) {
  return rememberMemoryEntry(home, {
    scope: "user",
    subject,
    content,
    sourceRefs: ["MEMORY.md"],
    status: "confirmed",
    evidenceQuotes: [content],
  }, `请记住：${content}`, { actor: "cli" });
}

test("MemoryEmbeddingsTest.test_is_loopback_url", () => {
  expect(isLoopbackUrl("http://127.0.0.1:11434")).toBe(true);
  expect(isLoopbackUrl("http://localhost:11434/api/embeddings")).toBe(true);
  expect(isLoopbackUrl("http://[::1]:11434")).toBe(true);
  expect(isLoopbackUrl("http://192.168.1.10:11434")).toBe(false);
  expect(isLoopbackUrl("https://api.example.com/v1/embeddings")).toBe(false);
  expect(isLoopbackUrl("not a url")).toBe(false);
  expect(isLoopbackUrl("")).toBe(false);
});

test("MemoryEmbeddingsTest.test_cosine_similarity", () => {
  expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1, 9);
  expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 9);
  expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1, 9);
  expect(cosineSimilarity([1, 1], [1, 0])).toBeCloseTo(Math.SQRT1_2, 9);
  expect(cosineSimilarity([0, 0], [1, 0])).toBe(0);
  expect(cosineSimilarity([], [1, 0])).toBe(0);
  expect(cosineSimilarity([1], [1, 0])).toBe(0);
});

test("MemoryEmbeddingsTest.test_embed_texts_rejects_non_loopback_without_calling_fetch", async () => {
  let called = 0;
  const fetchFn: FetchFn = async () => {
    called += 1;
    return { ok: true, status: 200, json: async () => ({ embeddings: [[1, 0]] }) };
  };
  await expect(embedTexts("https://api.example.com", "nomic-embed-text", ["hello"], fetchFn)).rejects.toThrow("只允许本机地址");
  expect(called).toBe(0);
  await expect(embedTexts("http://192.168.1.10:11434", "nomic-embed-text", ["hello"], fetchFn)).rejects.toThrow("只允许本机地址");
  expect(called).toBe(0);
});

test("MemoryEmbeddingsTest.test_embed_texts_rejects_bad_response", async () => {
  const badFetch: FetchFn = async () => ({ ok: false, status: 500, json: async () => ({}) });
  await expect(embedTexts("http://127.0.0.1:11434", "nomic-embed-text", ["hello"], badFetch)).rejects.toThrow("500");
  const wrongShape: FetchFn = async () => ({ ok: true, status: 200, json: async () => ({ vectors: [] }) });
  await expect(embedTexts("http://127.0.0.1:11434", "nomic-embed-text", ["hello"], wrongShape)).rejects.toThrow("格式不对");
});

test("MemoryEmbeddingsTest.test_recall_disabled_returns_null", async () => {
  const home = tmpHome("nyra-emb-");
  // 默认关：不开就返回 null（调用方回落 BM25）。
  expect(loadMemoryEmbeddingsConfig(home).enabled).toBe(false);
  const counter = { calls: 0 };
  expect(await recallByMeaning(home, "苹果", { fetchFn: makeFakeFetch(counter) })).toBeNull();
  expect(counter.calls).toBe(0);
  // 开了但没索引：同样返回 null，不调服务。
  saveMemoryEmbeddingsConfig(home, { enabled: true, model: "nomic-embed-text", baseUrl: "http://127.0.0.1:11434" });
  expect(await recallByMeaning(home, "苹果", { fetchFn: makeFakeFetch(counter) })).toBeNull();
  expect(counter.calls).toBe(0);
});

test("MemoryEmbeddingsTest.test_index_and_recall_by_meaning", async () => {
  const home = tmpHome("nyra-emb-");
  saveMemoryEmbeddingsConfig(home, { enabled: true, model: "nomic-embed-text", baseUrl: "http://127.0.0.1:11434" });
  const apple = addEntry(home, "喜好", "喜欢吃苹果");
  addEntry(home, "喜好", "喜欢开车去兜风");
  const counter = { calls: 0 };
  const fetchFn = makeFakeFetch(counter);
  const first = await indexMemoryEmbeddings(home, { fetchFn });
  expect(first).toEqual({ indexed: 2, skipped: 0, total: 2 });
  expect(counter.calls).toBe(1);
  // 第二次索引：内容没变，全跳过，不再调服务。
  const second = await indexMemoryEmbeddings(home, { fetchFn });
  expect(second).toEqual({ indexed: 0, skipped: 2, total: 2 });
  expect(counter.calls).toBe(1);
  // 按意思召回“苹果好吃”：只命中苹果那条（相似度 1.0），开车那条 0.0 被阈值挡掉。
  const hits = await recallByMeaning(home, "苹果好吃", { fetchFn });
  expect(hits).not.toBeNull();
  expect(hits!.length).toBe(1);
  expect(hits![0].entryId).toBe(apple.id);
  expect(hits![0].score).toBeCloseTo(1, 9);
  // 问个不沾边的：阈值以下，返回空数组（不是 null——索引与服务都在，只是没命中）。
  const none = await recallByMeaning(home, "今天天气怎么样", { fetchFn });
  expect(none).not.toBeNull();
  expect(none!.length).toBe(0);
  // 服务挂了：返回 null（调用方回落 BM25），不抛错。
  const downFetch: FetchFn = async () => { throw new Error("ECONNREFUSED"); };
  expect(await recallByMeaning(home, "苹果", { fetchFn: downFetch })).toBeNull();
});

test("MemoryEmbeddingsTest.test_index_disabled_is_noop", async () => {
  const home = tmpHome("nyra-emb-");
  addEntry(home, "喜好", "喜欢吃苹果");
  const counter = { calls: 0 };
  const result = await indexMemoryEmbeddings(home, { fetchFn: makeFakeFetch(counter) });
  expect(result).toEqual({ indexed: 0, skipped: 0, total: 0 });
  expect(counter.calls).toBe(0);
});
