// src/bm25.ts — BM25 分词与评分（第 62 批从 knowledge.ts 逐字抽出的叶模块，
// 只引 node 内置都不需要：纯函数）。memory.ts 的同步记忆检索只需要这两个
// 函数，此前静态 import knowledge.ts 把整个知识库（63KB+toolPool+
// knowledgeFetch）拉进 gateway 静态图；抽出后 memory 只引本文件。
// knowledge.ts 再导出同名函数，旧 import 路径与语义不变。

export function tokenize(text: string): string[] {
  const lower = (text || "").toLowerCase();
  const tokens: string[] = lower.match(/[a-z0-9]+/g) ?? [];
  for (const run of lower.match(/[\u4e00-\u9fff]+/g) ?? []) {
    for (const ch of run) tokens.push(ch);
    for (let i = 0; i < run.length - 1; i++) tokens.push(run.slice(i, i + 2));
  }
  return tokens;
}

/** 纯 BM25 评分（与 KnowledgeBase.search 同一套公式），供 worker 池调用。
 * 返回 [分数, 文档下标][]（分数 > 0，按分数降序，取前 topK）。 */
export function scoreBm25(queryTokens: string[], docTokens: string[][], topK: number): [number, number][] {
  if (!docTokens.length || !queryTokens.length) return [];
  const docLen = docTokens.map((t) => t.length);
  const avgLen = docLen.reduce((a, b) => a + b, 0) / docLen.length || 1.0;
  const docCount = docTokens.length;
  // 第 38 批：只有查询词参与评分——df 与 tf 都只数查询词，
  // 不再为每篇文档建全词频表（公式与结果逐字不变）。
  const querySet = new Set(queryTokens);
  const docFreq = new Map<string, number>();
  const termFreq: Map<string, number>[] = new Array(docCount);
  for (let i = 0; i < docCount; i++) {
    const counts = new Map<string, number>();
    for (const t of docTokens[i]!) {
      if (querySet.has(t)) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    termFreq[i] = counts;
    for (const t of counts.keys()) docFreq.set(t, (docFreq.get(t) ?? 0) + 1);
  }
  const k1 = 1.5; const b = 0.75;
  const idfByToken = new Map<string, number>();
  for (const token of querySet) {
    const df = docFreq.get(token) ?? 0;
    if (df) idfByToken.set(token, Math.log(1 + (docCount - df + 0.5) / (df + 0.5)));
  }
  const scored: [number, number][] = [];
  for (let i = 0; i < docCount; i++) {
    const counts = termFreq[i]!;
    if (!counts.size) continue;
    let score = 0;
    for (const [token, tf] of counts) {
      const idf = idfByToken.get(token)!;
      score += idf * tf * (k1 + 1) / (tf + k1 * (1 - b + b * docLen[i]! / avgLen));
    }
    if (score > 0) scored.push([score, i]);
  }
  scored.sort((a, b) => b[0] - a[0]);
  return scored.slice(0, Math.max(topK, 0));
}
