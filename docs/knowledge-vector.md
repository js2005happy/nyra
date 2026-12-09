# 知识库向量检索（第 7 批最小可用版，十年清单第 10 项）

缺口 33 的最后一块短板：`knowledge.ts` 有分块＋rerank＋中文 PDF 抽取，
但检索一直只有 BM25（关键词重叠）。本批补上语义召回的最小可用版：
本地出向量、存本机 SQLite、只对 knowledge 库检索。不引 Qdrant 服务端，
不调外部模型、不联网出向量。

## 开关（默认关）

与第 4 批记忆语义召回同款口径：默认关，没开时 `search` / `ask` /
`knowledge_search` 的返回与原来完全一致。

```sh
nyra kb vectors on [--model <模型名>]   # 开（默认模型 nomic-embed-text）
nyra kb vectors off                    # 关；已建的索引留在本机，不删
nyra kb vectors status [库]            # 开关 + 扩展状态 + 各库索引覆盖
nyra kb vectors index <库>             # 建/更新索引（要先开）
nyra kb vectors clear <库> --yes       # 清掉该库的向量索引
```

配置存在 `~/.nyra/knowledge-vectors.json`（0600）：`enabled`、`model`、
`baseUrl`（默认 `http://127.0.0.1:11434`，只认回环地址）、可选的
`vecExtensionPath`。环境变量 `NYRA_SQLITE_VEC_PATH` 优先于配置文件里的
扩展路径。

## 入库：分块出向量，存 SQLite

建索引的单元与 BM25 是同一批评分单元（子块＋没有子块的父块，见
`docs/knowledge.md` 的 parent-child 一节），不另起一套分块。
每条单元嵌的文本是 `标题 + 正文`，指纹是该文本的 sha256。

- 只对新增、内容变了、模型换了的单元调向量服务；内容没变的跳过；
  库里已没有的单元清掉；换模型全量重编。
- 向量存在每库目录下的 `vectors.sqlite`（0600，与 `kb.json` /
  `notes.jsonl` 同目录、同生命周期；删库时一起删）。
  表结构：`vectors(unit_id, parent_id, title, model, dim, text_hash, vec, indexed_at)`，
  向量是 float32 小端 BLOB；建索引前先归一化（L2 单位化）。
- 向量服务是本机 Ollama 的 `/api/embeddings`（复用
  `src/memoryEmbeddings.ts` 的 `embedTexts`：只认回环地址）。
  Ollama 没起来、模型没拉下来时，建索引直接报错，不静默跳过。

## 检索：向量召回，接现有 rerank

向量开着时，`nyra kb search` / `ask` / `knowledge_search` 工具
先走向量召回，再接现有的确定性 rerank + 父块归并管线：

1. 查询出向量（本机 Ollama），与库里已索引的单元算余弦相似度，
   取 topK×3 个候选（只留正相似的，与 BM25 只留 `score > 0` 同款口径）；
2. 候选按现有 `rerankCandidates` 重排——底分是余弦相似度而不是 BM25，
   覆盖率加成与标题命中加成不变；
3. 子块命中后归并回父块、挂 `matchExcerpt`，取前 topK、过最低分。

**分数口径**：向量模式的分数是 `余弦相似度 ×（1 + 0.3 × 覆盖率 + 0.2 × 标题命中）`，
与 BM25 模式的分数不在同一量纲上，不要跨模式比分数。
`--min-score` 在向量模式下按余弦相似度过滤（默认 0，只留正相似的）。

`nyra kb search` 的 `--vector` / `--no-vector` 可单次强制走/不走向量；
`searchWithOptions`（同步接口）遇到 `vector: true` 直接报错，
因为向量检索是异步的（要调本机服务出查询向量）。

## 回落（写明，不假装）

| 情况 | 行为 |
|---|---|
| 向量没开 | 只走 BM25，与原来一致 |
| 开了但该库没建索引 / 索引是空的 | 回落 BM25，输出前写 `检索方式：BM25（回落：该库还没建向量索引…）` |
| 向量服务不可用（Ollama 没起来等） | 回落 BM25，写明原因 |
| 向量维度不一致（换了模型没重建索引） | 回落 BM25，提示重建索引 |
| 向量索引文件损坏、读不出来 | 回落 BM25，写明原因 |

回落时 `knowledge_search` 工具的结果末尾也会带一句
`（向量检索不可用，已回落到 BM25：…）`；向量正常召回时带一句
`（本次检索：向量召回）`。默认（向量关）时工具输出一个字都不变。

## 向量扩展（sqlite-vec）：优先用，装不上就走精确扫描

向量存在 plain 表里，不依赖扩展；扩展只是 ANN 候选加速：

- 扩展路径配好（`vecExtensionPath` 或 `NYRA_SQLITE_VEC_PATH`）
  且能加载时，建索引会同步维护一张 `vec_items` vec0 虚拟表，
  检索先用它取候选行；**分数仍按 plain 表里存的向量算余弦**，
  所以扩展开与不开、排名一致（扩展只影响速度，不影响结果）。
- 扩展没配、或加载失败时，走精确余弦扫描（`nyra kb vectors status`
  会写明原因），不是静默失败、也不是假装有向量。
- 扩展加载是探出来的：先在内存库里加载 `.so`、建 vec0 表、插一条、
  查一条，全过才算可用（与 `conversations.ts` 探 FTS5 同款口径）。

**诚实边界**：本机没有 sqlite-vec 二进制，vec0 那条分支没在本机跑通过
（探针只覆盖了“没配路径”和“路径不存在”两条回落分支）。
扩展只在用户自己配好 `.so` 路径的机器上才走，当前默认行为是精确扫描。

## 证据链

建索引与向量检索各记一个运行事件（`src/runs.ts` 的 EVENT_FIELDS 已注册，
只记元数据与计数，不记笔记正文、不记向量、不记绝对路径）：

- `kb_vector_indexed`：哪个库、新编几条、跳过几条、清掉几条、哪个模型；
- `kb_vector_search`：哪个库、走了向量还是回落 BM25（`via` 字段）、命中几条。

没有运行上下文时写 `evidence/knowledge-vectors/` 下的证据文件
（与 `knowledge_search` 的 `recordKnowledgeSearch` 同款双通道）。

## 还没做的

- 检索测试台（`nyra kb test`）仍只测 BM25；向量召回的批量对比还没接。
- 向量只按库内现有分块出，不做新的语义切块。
- 多知识库合并重排、数据集级 Knowledge API key（见 `docs/knowledge.md` 末节）。
- JS 渲染抓取（缺口 32）是下一批，不在本批。
