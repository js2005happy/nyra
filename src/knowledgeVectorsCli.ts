// src/knowledgeVectorsCli.ts — nyra kb vectors <on|off|status|index|clear>。
//
// 向量检索的管理面（与第 4 批 `nyra memory meaning-index` 同款口径）：
// 开/关只改开关，不动索引；建索引要显式跑 index；清索引要 --yes。
// 开关默认关；没开时 index 直接说“先开”，不偷偷建。
import { existsSync, rmSync } from "node:fs";
import { KnowledgeBase } from "./knowledge.ts";
import {
  indexKnowledgeVectors,
  isKnowledgeVectorEnabled,
  loadKnowledgeVectorsConfig,
  resolveVecExtensionPath,
  saveKnowledgeVectorsConfig,
  vecExtensionProbe,
  vectorsDbPath,
  KnowledgeVectorStore,
} from "./knowledgeVectors.ts";

function printUsage(): void {
  process.stderr.write("用法：nyra kb vectors <on|off|status [库]|index <库>|clear <库> --yes>\n");
}

export async function knowledgeVectorsMain(argv: string[], kb: KnowledgeBase, home: string): Promise<number> {
  const cmd = argv[0];

  if (cmd === "on") {
    const cfg = loadKnowledgeVectorsConfig(home);
    const modelIdx = argv.indexOf("--model");
    const model = modelIdx >= 0 ? argv[modelIdx + 1] : undefined;
    if (model) cfg.model = model;
    cfg.enabled = true;
    saveKnowledgeVectorsConfig(home, cfg);
    process.stdout.write(`知识库向量检索已开（模型 ${cfg.model}，只走本机 ${cfg.baseUrl}）。建索引：nyra kb vectors index <库>。\n`);
    return 0;
  }

  if (cmd === "off") {
    const cfg = loadKnowledgeVectorsConfig(home);
    cfg.enabled = false;
    saveKnowledgeVectorsConfig(home, cfg);
    process.stdout.write("知识库向量检索已关（默认）。已建的索引留在本机，不删、不发出去。\n");
    return 0;
  }

  if (cmd === "status") {
    const cfg = loadKnowledgeVectorsConfig(home);
    process.stdout.write(`向量检索：${cfg.enabled ? "开" : "关（默认）"}，模型 ${cfg.model}，只走本机 ${cfg.baseUrl}\n`);
    const extPath = resolveVecExtensionPath(cfg);
    if (extPath) {
      const probe = vecExtensionProbe(extPath);
      process.stdout.write(`向量扩展：${probe.enabled ? "已加载" : `不可用（${probe.reason}），走精确扫描`}\n`);
    } else {
      process.stdout.write("向量扩展：未配置扩展路径，走精确扫描\n");
    }
    const bases = argv[1] ? [argv[1]] : kb.listBases().map((b) => String(b["name"] ?? ""));
    if (!bases.length) {
      process.stdout.write("还没有知识库，用 `nyra kb create <名>` 新建一个。\n");
      return 0;
    }
    for (const base of bases) {
      if (!kb.exists(base)) {
        process.stderr.write(`知识库不存在：${base}\n`);
        return 1;
      }
      const total = kb.listScoringUnits(base).length;
      const dbPath = vectorsDbPath(kb.dirOf(base));
      if (!existsSync(dbPath)) {
        process.stdout.write(`${base}：未建向量索引（共 ${total} 个评分单元），建：nyra kb vectors index ${base}\n`);
        continue;
      }
      const store = new KnowledgeVectorStore(dbPath);
      try {
        store.openReadOnly();
        const n = store.count();
        const model = store.getMeta("model") ?? "—";
        const dim = store.getMeta("dim") ?? "—";
        process.stdout.write(`${base}：已索引 ${n}/${total} 个评分单元（模型 ${model}，维度 ${dim}）\n`);
      } finally {
        store.close();
      }
    }
    return 0;
  }

  if (cmd === "index") {
    const base = argv[1];
    if (!base) {
      printUsage();
      return 2;
    }
    if (!kb.exists(base)) {
      process.stderr.write(`知识库不存在：${base}\n`);
      return 1;
    }
    if (!isKnowledgeVectorEnabled(home)) {
      process.stdout.write("向量检索没开（默认关）。先开：nyra kb vectors on，再建索引。\n");
      return 1;
    }
    const cfg = loadKnowledgeVectorsConfig(home);
    process.stdout.write(`正在给 ${base} 建向量索引（模型 ${cfg.model}，只走本机 ${cfg.baseUrl}）…\n`);
    try {
      const r = await indexKnowledgeVectors(kb, base, { home });
      process.stdout.write(
        `索引建好了：共 ${r.total} 个评分单元，新编 ${r.indexed} 条、跳过 ${r.skipped} 条、清掉 ${r.pruned} 条` +
        `（维度 ${r.dim}，扩展：${r.extension.enabled ? "已加载" : "不可用，走精确扫描"}）。\n`,
      );
    } catch (err: unknown) {
      process.stderr.write(`索引没建成：${err instanceof Error ? err.message : String(err)}\n`);
      process.stderr.write(`先确认本机 Ollama 在跑（ollama serve）且模型已拉下来（ollama pull ${cfg.model}）。\n`);
      return 1;
    }
    return 0;
  }

  if (cmd === "clear") {
    const base = argv[1];
    if (!base) {
      printUsage();
      return 2;
    }
    if (!kb.exists(base)) {
      process.stderr.write(`知识库不存在：${base}\n`);
      return 1;
    }
    if (!argv.includes("--yes")) {
      process.stderr.write("清索引须加 --yes 确认。\n");
      return 1;
    }
    const dbPath = vectorsDbPath(kb.dirOf(base));
    let n = 0;
    if (existsSync(dbPath)) {
      const store = new KnowledgeVectorStore(dbPath);
      try {
        store.openReadOnly();
        n = store.count();
      } catch { n = 0; }
      finally { store.close(); }
      rmSync(dbPath, { force: true });
    }
    process.stdout.write(`已清掉 ${base} 的向量索引（${n} 条）。\n`);
    return 0;
  }

  printUsage();
  return 2;
}
