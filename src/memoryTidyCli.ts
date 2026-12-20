// src/memoryTidyCli.ts — nyra memory tidy/changes/undo/meaning/meaning-index。
//
//   nyra memory tidy [--dry-run|--apply]
//     拟一份整理清单（默认只拟、不动记忆）：重复条目留最新一条、其余标删除；
//     --apply 才执行。每轮最多删已确认条目的 1/5，超了的留到下一轮。
//   nyra memory changes [--limit N]   看改动账本（改了什么、改前改后、状态）
//   nyra memory undo <change-id>      撤回一条已执行的改动（旧条目按原内容恢复）
//   nyra memory meaning <一句话> [--limit N]
//     按意思召回（可选本地向量，默认关；没开或本机服务没起来时回落关键词搜索）
//   nyra memory meaning-index [--enable|--disable|--model <模型名>]
//     开/关本地向量召回并重建索引（只走本机 Ollama，不发出去）
import {
  proposeTidyAsync,
  tidyNowAsync,
  listTidyChangesAsync,
  undoTidyChangeAsync,
} from "./memoryTidy.ts";
import {
  loadMemoryEmbeddingsConfigAsync,
  saveMemoryEmbeddingsConfigAsync,
  indexMemoryEmbeddings,
  recallByMeaning,
} from "./memoryEmbeddings.ts";

function printTidyUsage(): void {
  process.stdout.write(
    "用法：nyra memory tidy [--dry-run|--apply]\n" +
      "  只拟清单（默认）：重复条目留最新一条、其余标删除；不动记忆。\n" +
      "  --apply：执行已拟好的清单。\n" +
      "  每轮最多删已确认条目的 1/5；合并后正文就是留下那条的原样，不拼新句子。\n" +
      "  看账本：nyra memory changes；撤回：nyra memory undo <change-id>。\n",
  );
}

export async function handleMemoryTidy(argv: string[], home: string): Promise<number> {
  const cmd = argv[0];
  if (cmd === "tidy") {
    const apply = argv.includes("--apply");
    if (apply) {
      const result = await tidyNowAsync(home, { by: "cli" });
      if (result.changes.length === 0) {
        process.stdout.write(`扫了 ${result.scanned} 条已确认记忆，没有重复可合并。\n`);
        return 0;
      }
      process.stdout.write(`已执行 ${result.applied} 条合并（跳过 ${result.skipped} 条）。\n`);
      for (const c of result.changes) {
        process.stdout.write(`- [${c.id.slice(0, 8)}] ${c.subject}：删旧条、留最新一条（原样，未改字）。\n`);
      }
      if (result.deferredGroups > 0) {
        process.stdout.write(`还有 ${result.deferredGroups} 组重复超了本轮 1/5 上限，留到下一轮。\n`);
      }
      process.stdout.write("撤回某条：nyra memory undo <change-id>。\n");
      return 0;
    }
    const proposal = await proposeTidyAsync(home, { by: "cli" });
    if (proposal.changes.length === 0) {
      process.stdout.write(`扫了 ${proposal.scanned} 条已确认记忆，没有重复可合并。\n`);
      return 0;
    }
    process.stdout.write(`拟了 ${proposal.changes.length} 条合并（只拟了清单，没动记忆）：\n`);
    for (const c of proposal.changes) {
      process.stdout.write(`- [${c.id.slice(0, 8)}] ${c.subject}\n`);
      process.stdout.write(`    删：${c.before.slice(0, 60)}${c.before.length > 60 ? "…" : ""}\n`);
      process.stdout.write(`    留：${c.after.slice(0, 60)}${c.after.length > 60 ? "…" : ""}（原样）\n`);
    }
    if (proposal.deferredGroups > 0) {
      process.stdout.write(`还有 ${proposal.deferredGroups} 组重复超了本轮 1/5 上限，留到下一轮。\n`);
    }
    process.stdout.write("执行：nyra memory tidy --apply；只看账本：nyra memory changes。\n");
    return 0;
  }

  if (cmd === "changes") {
    const limitIdx = argv.indexOf("--limit");
    const limit = limitIdx >= 0 ? parseInt(argv[limitIdx + 1] ?? "", 10) : 20;
    // 第 99 批：账本只读面切 Async 双生（handler 本就是 async）。
    const changes = await listTidyChangesAsync(home, Number.isFinite(limit) ? limit : 20);
    if (changes.length === 0) {
      process.stdout.write("改动账本是空的（还没整理过）。\n");
      return 0;
    }
    const statusText = (s: string): string => (s === "proposed" ? "已拟、未执行" : s === "applied" ? "已执行" : "已撤回");
    for (const c of changes) {
      process.stdout.write(`- [${c.id.slice(0, 8)}] ${c.subject}（${statusText(c.status)}，${c.at.slice(0, 19).replace("T", " ")}）\n`);
      process.stdout.write(`    删：${c.before.slice(0, 60)}${c.before.length > 60 ? "…" : ""}\n`);
      process.stdout.write(`    留：${c.after.slice(0, 60)}${c.after.length > 60 ? "…" : ""}\n`);
    }
    return 0;
  }

  if (cmd === "undo") {
    const id = argv[1];
    if (!id) {
      process.stderr.write("用法：nyra memory undo <change-id>（id 可只给前几位）。\n");
      return 2;
    }
    const undone = await undoTidyChangeAsync(home, id, { by: "cli" });
    if (!undone) {
      process.stderr.write(`找不到这条改动，或它不是已执行状态：${id}（只有 applied 的能撤回）。\n`);
      return 2;
    }
    process.stdout.write(`已撤回：${undone.subject}，旧条目已按原内容恢复（修订链可查）。\n`);
    return 0;
  }

  printTidyUsage();
  return 2;
}

export async function handleMemoryMeaning(argv: string[], home: string): Promise<number> {
  const cmd = argv[0];
  if (cmd === "meaning-index") {
    // 第 101 批：embeddings 配置读写切 Async 双生（handler 本就是 async）。
    const cfg = await loadMemoryEmbeddingsConfigAsync(home);
    if (argv.includes("--enable")) cfg.enabled = true;
    if (argv.includes("--disable")) cfg.enabled = false;
    const modelIdx = argv.indexOf("--model");
    const model = modelIdx >= 0 ? argv[modelIdx + 1] : undefined;
    if (model) cfg.model = model;
    await saveMemoryEmbeddingsConfigAsync(home, cfg);
    if (!cfg.enabled) {
      process.stdout.write("本地向量召回已关（默认）。已建的索引留在本机文件里，不删、不发出去。\n");
      return 0;
    }
    process.stdout.write(`本地向量召回已开（模型 ${cfg.model}，只走本机 ${cfg.baseUrl}）。正在建索引…\n`);
    try {
      const result = await indexMemoryEmbeddings(home);
      process.stdout.write(`索引建好了：共 ${result.total} 条已确认记忆，新编 ${result.indexed} 条、跳过 ${result.skipped} 条（内容没变）。\n`);
    } catch (err: unknown) {
      process.stderr.write(`索引没建成：${err instanceof Error ? err.message : String(err)}\n`);
      process.stderr.write("先确认本机 Ollama 在跑（ollama serve）且模型已拉下来（ollama pull " + cfg.model + "）。\n");
      return 1;
    }
    return 0;
  }

  if (cmd === "meaning") {
    const rest = argv.slice(1);
    const limitIdx = rest.indexOf("--limit");
    const limit = limitIdx >= 0 ? parseInt(rest[limitIdx + 1] ?? "", 10) : 5;
    const query = rest.filter((a, i) => a !== "--limit" && !(limitIdx >= 0 && i === limitIdx + 1)).join(" ").trim();
    if (!query) {
      process.stderr.write("用法：nyra memory meaning <一句话> [--limit N]\n");
      return 2;
    }
    const cfg = await loadMemoryEmbeddingsConfigAsync(home);
    if (!cfg.enabled) {
      process.stdout.write("语义召回没开（默认关）。开：nyra memory meaning-index --enable；或用关键词：nyra memory search <关键词>。\n");
      return 0;
    }
    const hits = await recallByMeaning(home, query, { limit: Number.isFinite(limit) ? limit : 5 });
    if (!hits || hits.length === 0) {
      process.stdout.write("按意思没召回相关记忆（可能没建索引，或本机向量服务没起来）。关键词搜索：nyra memory search <关键词>。\n");
      return 0;
    }
    for (const h of hits) {
      process.stdout.write(`- [${h.entryId.slice(0, 8)}] ${h.subject}（相似度 ${h.score.toFixed(2)}）：${h.content.slice(0, 80)}${h.content.length > 80 ? "…" : ""}\n`);
    }
    return 0;
  }

  process.stderr.write("用法：nyra memory meaning <一句话> [--limit N] / nyra memory meaning-index [--enable|--disable|--model <模型名>]\n");
  return 2;
}
