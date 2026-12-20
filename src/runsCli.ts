// src/runsCli.ts — `nyra runs` 子命令：运行记录查看（只读，Mika 想法批第 1 批）。
//
//   nyra runs list            列出最近 20 条运行
//   nyra runs show <运行 id>  步骤回放（工具、成败、耗时）+ 一行总结
//
// 回放只展示已有事件，不重建参数原文（事件里只有单向指纹）；耗时按事件
// 时间戳相减，是观测值不是精确计时。
import { join } from "node:path";
import { RunStore, runTranscriptText, runTranscriptTextAsync, type RunState } from "./runs.ts";

/** list 输出拼装核（第 100 批抽出，sync/async 共用）。 */
function printRunsList(runs: RunState[]): number {
  if (runs.length === 0) {
    process.stdout.write("暂无运行记录\n");
    return 0;
  }
  const sorted = [...runs]
    .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")))
    .slice(0, 20);
  for (const r of sorted) {
    process.stdout.write(`  ${r.run_id}  ${r.status}  ${r.created_at ?? ""}  ${String(r.task ?? "").slice(0, 50)}\n`);
  }
  if (runs.length > 20) process.stdout.write(`（共 ${runs.length} 条，只显示最近 20 条）\n`);
  return 0;
}

/** @deprecated 第 100 批登记：async 路径改用 handleRunsAsync；同步版保留兼容。 */
export function handleRuns(argv: string[], home: string): number {
  const store = new RunStore(join(home, "runs"));
  const sub = argv[0];
  if (sub === "list") {
    return printRunsList(store.list());
  }
  if (sub === "show") {
    const runId = argv[1];
    if (!runId) {
      process.stderr.write("用法：nyra runs show <运行 id>\n");
      return 2;
    }
    try {
      process.stdout.write(runTranscriptText(store, runId) + "\n");
    } catch {
      process.stderr.write(`找不到运行 ${runId}（用 nyra runs list 查看现有记录）\n`);
      return 2;
    }
    return 0;
  }
  process.stderr.write("用法：nyra runs <list|show <运行 id>>\n");
  return 2;
}

/** handleRuns 的 async 等价（第 100 批）：list 走 listAsync、show 走
 * runTranscriptTextAsync（readEventsAsync），文案/退出码一致。 */
export async function handleRunsAsync(argv: string[], home: string): Promise<number> {
  const store = new RunStore(join(home, "runs"));
  const sub = argv[0];
  if (sub === "list") {
    return printRunsList(await store.listAsync());
  }
  if (sub === "show") {
    const runId = argv[1];
    if (!runId) {
      process.stderr.write("用法：nyra runs show <运行 id>\n");
      return 2;
    }
    try {
      process.stdout.write(await runTranscriptTextAsync(store, runId) + "\n");
    } catch {
      process.stderr.write(`找不到运行 ${runId}（用 nyra runs list 查看现有记录）\n`);
      return 2;
    }
    return 0;
  }
  process.stderr.write("用法：nyra runs <list|show <运行 id>>\n");
  return 2;
}
