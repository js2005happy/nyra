// src/evalCli.ts — G-P1-30：nyra eval（场景评测台 + 外部基准集 + 仓内探针）。
//
//   只读命令（scenarios / scorecard / benchmarks / benchmark / probes /
//   manifest）+ 三处写盘：import（写 ~/.nyra/eval-benchmarks/）、
//   manifest --out（写一份 JSON 清单）、replay（写回放报告 --out 与
//   unknown 账本 ~/.nyra/eval-recorded/unknown-ledger.json）。不跑 live
//   评测、不调模型、不花 token；跑 live 评测走 scripts/eval.ts
//   （bun run scripts/eval.ts run --scenario / --benchmark / --probe），
//   与正常 CLI 执行刻意分开。replay 是离线回放（录制答案 + 记忆评估 +
//   few-shot 覆盖），同样不调模型、不联网，见 docs/eval-recorded-replay.md。
import { isAbsolute, join, relative, resolve } from "node:path";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { executeTool, newToolContext, READONLY_TOOLS } from "./tools.ts";
import { readEvalJson, writeEvalJson } from "./eval/runner.ts";
import { renderEvalPareto } from "./eval/pareto.ts";
import {
  appendEvalChangelogEntry,
  EvalChangelogError,
} from "./eval/changelog.ts";
import {
  SCRIPTED_TASKS,
  defaultGoldenDir,
  loadGoldenTrace,
} from "./eval/scripted.ts";
import {
  buildEvalManifest,
  EVAL_SCENARIOS,
  loadEvalReportForBench,
  scenarioScorecard,
} from "./eval/scenarios.ts";
import {
  importBenchmark,
  listBenchmarks,
  listRepoProbes,
  loadBenchmark,
  loadRepoProbe,
  removeBenchmark,
} from "./eval/benchmarks.ts";
import { RECORDED_TASKS } from "./eval/recordedTasks.ts";
import {
  loadUnknownLedger,
  recordEvalReplayEventAsync,
  renderRecordedReplayReport,
  runRecordedReplay,
  saveUnknownLedger,
  unknownLedgerPath,
} from "./eval/recordedReplay.ts";
import { checkFewshotCoverage, FEWSHOT_DEMOS, renderFewshotCoverageSection } from "./eval/fewshotDemos.ts";
import { compareEvalReports, recordEvalPipelineEntry } from "./reproducibility.ts";
import { renderMemoryEvalSection, runMemoryEvalInTempHome } from "./eval/memoryEval.ts";
import {
  appendShadowEntries,
  clearShadowLedger,
  listShadowEntries,
  recordShadowEventAsync,
  renderShadowReport,
  runShadowRun,
} from "./eval/shadowRun.ts";

export class EvalCliError extends Error {}

const USAGE =
  "用法：nyra eval <scenarios|scorecard <报告.json>|benchmarks|import <文件> [--name <名>]|benchmark <名>|remove <名> --yes|probes|probe <名>|manifest <报告.json> [--out <文件>]|compare <基线.json> <候选.json> [--record]|scripted [--task <id>]|replay [--task <id>] [--out <报告.json>] [--no-memory] [--json]|shadow <run [--task <id>] [--out <报告.json>] [--json]|list [--task <id>] [--limit <N>] [--json]|clear --yes>|pareto <报告.json>|changelog <报告.json> [--changelog <路径>]> [--json]（详见 docs/eval.md）";

function getFlag(args: string[], name: string): string | null {
  const i = args.indexOf(name);
  if (i === -1 || i + 1 >= args.length) return null;
  return args[i + 1] ?? null;
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

function pct(rate: number | null): string {
  return rate === null ? "—" : `${(rate * 100).toFixed(1)}%`;
}

export async function handleEval(args: string[], home: string, workdir: string): Promise<number> {
  const [sub, ...rest] = args;
  const json = hasFlag(args, "--json");
  if (!sub || sub === "--help") {
    console.log(USAGE);
    return 0;
  }
  if (sub === "scenarios") {
    const rows = EVAL_SCENARIOS.map((s) => ({
      id: s.id,
      name: s.name,
      nameEn: s.nameEn,
      description: s.description,
      tasks: s.taskIds.length,
      taskIds: s.taskIds,
    }));
    if (json) console.log(JSON.stringify(rows, null, 2));
    else {
      for (const r of rows) {
        console.log(`${r.id}（${r.name}）：${r.tasks} 题——${r.description}`);
      }
    }
    return 0;
  }
  if (sub === "scorecard") {
    const reportPath = rest.find((a) => !a.startsWith("--"));
    if (!reportPath) throw new EvalCliError("用法：nyra eval scorecard <报告.json> [--json]");
    const card = scenarioScorecard(loadEvalReportForBench(reportPath));
    if (json) {
      console.log(JSON.stringify(card, null, 2));
      return 0;
    }
    console.log(`评测报告 ${card.reportId}（${card.suite}）`);
    for (const s of card.scenarios) {
      console.log(
        `  ${s.scenario}（${s.name}）：${s.passed}/${s.total} 过（首轮通过率 ${pct(s.firstAttemptPassRate)}，失败 ${s.failed}，阻塞 ${s.blocked}，重试挽回 ${s.retryRecovery}）成熟度 ${s.maturity.level === null ? "未评测" : `${s.maturity.level} 级 ${s.maturity.label}`}`,
      );
    }
    const o = card.overall;
    console.log(
      `  合计：${o.passed}/${o.total} 过（首轮通过率 ${pct(o.firstAttemptPassRate)}，失败 ${o.failed}，阻塞 ${o.blocked}，重试挽回 ${o.retryRecovery}）成熟度 ${o.maturity.level === null ? "未评测" : `${o.maturity.level} 级 ${o.maturity.label}`}`,
    );
    if (o.passK) {
      console.log(
        `  pass^${o.passK.passes}：${o.passK.passed}/${o.passK.total} 全过（${pct(o.passK.rate)}）`,
      );
    }
    return 0;
  }
  if (sub === "benchmarks") {
    const rows = listBenchmarks(home);
    if (json) {
      console.log(JSON.stringify(rows, null, 2));
      return 0;
    }
    if (rows.length === 0) {
      console.log("暂无已导入的基准集（nyra eval import <文件>）");
      return 0;
    }
    for (const r of rows) {
      console.log(
        r.valid
          ? `${r.name} v${r.version}（${r.tasks} 题，来源 ${r.source}）`
          : `${r.name}（无效：${r.error}）`,
      );
    }
    return 0;
  }
  if (sub === "import") {
    const file = rest.find((a) => !a.startsWith("--"));
    const name = getFlag(rest, "--name");
    if (!file) throw new EvalCliError("用法：nyra eval import <文件> [--name <名>]");
    const set = importBenchmark(home, file, name ?? undefined);
    if (json) console.log(JSON.stringify({ name: set.name, version: set.version, tasks: set.tasks.length }, null, 2));
    else console.log(`已导入基准集 ${set.name} v${set.version}（${set.tasks.length} 题）`);
    return 0;
  }
  if (sub === "benchmark") {
    const name = rest.find((a) => !a.startsWith("--"));
    if (!name) throw new EvalCliError("用法：nyra eval benchmark <名> [--json]");
    const set = loadBenchmark(home, name);
    if (json) {
      console.log(JSON.stringify(set, null, 2));
      return 0;
    }
    console.log(`基准集 ${set.name} v${set.version}（来源 ${set.source}，${set.tasks.length} 题）`);
    for (const t of set.tasks) {
      console.log(`  ${t.id} [${t.category}] ${t.checks.length} 个验收项`);
    }
    return 0;
  }
  if (sub === "remove") {
    const name = rest.find((a) => !a.startsWith("--"));
    if (!name || !hasFlag(rest, "--yes")) {
      throw new EvalCliError("用法：nyra eval remove <名> --yes（删掉已导入的基准集，不可恢复）");
    }
    removeBenchmark(home, name);
    console.log(`已删除基准集 ${name}`);
    return 0;
  }
  if (sub === "probes") {
    const { dir, available, probes } = listRepoProbes();
    if (json) {
      console.log(JSON.stringify({ dir, available, probes }, null, 2));
      return 0;
    }
    if (!available) {
      console.log(`仓内探针不可用（当前安装不含 evals/probes 目录：${dir}）`);
      return 0;
    }
    if (probes.length === 0) {
      console.log("仓内暂无探针");
      return 0;
    }
    for (const p of probes) {
      console.log(
        p.valid
          ? `${p.name} v${p.version}（${p.tasks} 题，来源 ${p.source}）`
          : `${p.name}（无效：${p.error}）`,
      );
    }
    return 0;
  }
  if (sub === "manifest") {
    const reportPath = rest.find((a) => !a.startsWith("--"));
    const out = getFlag(rest, "--out");
    if (!reportPath) throw new EvalCliError("用法：nyra eval manifest <报告.json> [--out <文件>] [--json]");
    const manifest = buildEvalManifest(loadEvalReportForBench(reportPath));
    if (out) {
      writeEvalJson(out, manifest);
      console.log(`可复现清单已写 ${out}（结果哈希 ${manifest.resultsHash.slice(0, 12)}）`);
      return 0;
    }
    console.log(JSON.stringify(manifest, null, 2));
    return 0;
  }
  if (sub === "compare") {
    // 第 134 批：两份报告逐题回归对比；--record 记流水线账本。
    // verdict fail/incomparable 退出码 1（CI 可直接当门禁）。
    const paths = rest.filter((a) => !a.startsWith("--"));
    if (paths.length !== 2) {
      throw new EvalCliError("用法：nyra eval compare <基线.json> <候选.json> [--record] [--json]");
    }
    const baseline = loadEvalReportForBench(paths[0]!);
    const candidate = loadEvalReportForBench(paths[1]!);
    const cmp = compareEvalReports(baseline, candidate);
    if (rest.includes("--record")) recordEvalPipelineEntry(home, candidate, { comparison: cmp });
    if (json) {
      console.log(JSON.stringify(cmp, null, 2));
    } else if (!cmp.comparable) {
      console.log(`不可比：${cmp.incomparableReasons.join("；")}`);
    } else {
      console.log(
        `对比 ${cmp.baselineId} → ${cmp.candidateId}：回归 ${cmp.regressions.length}、改进 ${cmp.improvements.length}、不变 ${cmp.unchanged}，判定 ${cmp.verdict}`,
      );
      for (const r of cmp.regressions) console.log(`  回归 ${r.taskId}：${r.from} → ${r.to}`);
      for (const r of cmp.improvements) console.log(`  改进 ${r.taskId}：${r.from} → ${r.to}`);
    }
    return cmp.verdict === "pass" ? 0 : 1;
  }
  if (sub === "pareto") {
    // 成本－质量表：未跑完的报告也能看（只看已跑的部分），不走
    // loadEvalReportForBench 的“须跑完”校验。
    const reportPath = rest.find((a) => !a.startsWith("--"));
    if (!reportPath) throw new EvalCliError("用法：nyra eval pareto <报告.json>");
    let report;
    try {
      report = readEvalJson(reportPath);
    } catch {
      throw new EvalCliError(`评测报告读不出来：${reportPath}`);
    }
    if (!report || report.schemaVersion !== 1 || !report.summary || !Array.isArray(report.results))
      throw new EvalCliError("评测报告格式不对（须是 schemaVersion 1 的报告）");
    console.log(renderEvalPareto(report));
    return 0;
  }
  if (sub === "changelog") {
    const reportPath = rest.find((a) => !a.startsWith("--"));
    if (!reportPath)
      throw new EvalCliError("用法：nyra eval changelog <报告.json> [--changelog <路径>]");
    const changelogFlag = getFlag(rest, "--changelog");
    const changelogPath = changelogFlag
      ? isAbsolute(changelogFlag)
        ? changelogFlag
        : join(workdir, changelogFlag)
      : join(workdir, "CHANGELOG.md");
    const report = loadEvalReportForBench(reportPath);
    const rel = relative(workdir, resolve(reportPath));
    const reportRelPath = rel.startsWith("..") ? undefined : rel;
    try {
      const entry = appendEvalChangelogEntry(changelogPath, report, reportRelPath);
      console.log(`已记进 CHANGELOG：${entry}`);
    } catch (e) {
      if (e instanceof EvalChangelogError) throw new EvalCliError(e.message);
      throw e;
    }
    return 0;
  }
  if (sub === "probe") {
    // 探针详情是 benchmark 的同款形状：nyra eval probe <名> 与 benchmark <名> 分开，
    // 免得仓内探针与已导入基准集重名时读错地方。
    const name = rest.find((a) => !a.startsWith("--"));
    if (!name) throw new EvalCliError("用法：nyra eval probe <名> [--json]");
    const set = loadRepoProbe(name);
    if (json) {
      console.log(JSON.stringify(set, null, 2));
      return 0;
    }
    console.log(`仓内探针 ${set.name} v${set.version}（来源 ${set.source}，${set.tasks.length} 题）`);
    for (const t of set.tasks) {
      console.log(`  ${t.id} [${t.category}] ${t.checks.length} 个验收项`);
    }
    return 0;
  }
  if (sub === "scripted") {
    // M5：只列脚本化任务与金标状态（只读）。跑评测走
    // bun run scripts/eval.ts scripted --mode <record|replay> --out <报告.json>，
    // 与真模型基线一样刻意与正常 CLI 执行分开。
    const taskId = getFlag(rest, "--task");
    const tasks = taskId ? SCRIPTED_TASKS.filter((t) => t.id === taskId) : SCRIPTED_TASKS;
    if (taskId && !tasks.length) throw new EvalCliError(`没有这个脚本化任务：${taskId}`);
    const rows = tasks.map((t) => {
      let golden: { steps: number; recordedAt: string } | null = null;
      try {
        const g = loadGoldenTrace(defaultGoldenDir(), t.id);
        golden = { steps: g.steps.length, recordedAt: g.recordedAt };
      } catch {
        golden = null;
      }
      return { id: t.id, description: t.description, steps: t.script?.length ?? 0, golden };
    });
    if (json) {
      console.log(JSON.stringify(rows, null, 2));
      return 0;
    }
    for (const r of rows) {
      console.log(
        `${r.id}（${r.description}）：${r.steps} 步——金标${r.golden ? `已录（${r.golden.steps} 步，${r.golden.recordedAt}）` : "未录，先跑 bun run scripts/eval.ts scripted --mode record --out <报告.json>"}`,
      );
    }
    return 0;
  }
  if (sub === "replay") {
    // 评估线：录制答案离线回放 + 记忆评估 + few-shot 覆盖。不调模型、
    // 不联网、不花钱；只写两处：--out 的报告文件与 unknown 账本。
    const taskId = getFlag(rest, "--task");
    const out = getFlag(rest, "--out");
    const skipMemory = hasFlag(rest, "--no-memory");
    const records = taskId ? RECORDED_TASKS.filter((t) => t.taskId === taskId) : [...RECORDED_TASKS];
    if (taskId && records.length === 0) throw new EvalCliError(`没有这个录制任务：${taskId}`);
    const ledgerPath = unknownLedgerPath(home);
    const ledger = loadUnknownLedger(ledgerPath);
    const { report, ledger: nextLedger } = runRecordedReplay(records, { ledger });
    saveUnknownLedger(ledgerPath, nextLedger);
    const coverage = checkFewshotCoverage(
      FEWSHOT_DEMOS,
      records.map((r) => r.taskId),
    );
    let memoryEvalText: string | undefined;
    let memoryEvalJson: unknown = null;
    if (!skipMemory) {
      const memoryEval = await runMemoryEvalInTempHome();
      memoryEvalText = renderMemoryEvalSection(memoryEval);
      memoryEvalJson = memoryEval;
      await recordEvalReplayEventAsync(home, "eval_memory_measured", {
        queries: memoryEval.queries.length,
        recall_a: memoryEval.summary.pathA.meanRecall.toFixed(2),
        recall_b: memoryEval.summary.pathB.meanRecall.toFixed(2),
      });
    }
    const fewshotText = renderFewshotCoverageSection(coverage);
    await recordEvalReplayEventAsync(home, "eval_recorded_replayed", {
      suite: report.suite,
      passed: report.summary.passed,
      failed: report.summary.failed,
      unknown: report.summary.unknown,
      contradicted: report.summary.contradicted,
    });
    for (const r of report.results) {
      if (r.tier1 === "contradicted") {
        const bad = r.tier1Standards.filter((s) => !s.passed).map((s) => s.id).join(",");
        await recordEvalReplayEventAsync(home, "eval_tier1_contradicted", { task_id: r.taskId, standard: bad });
      }
      if (r.escalate) {
        await recordEvalReplayEventAsync(home, "eval_unknown_escalated", {
          task_id: r.taskId,
          consecutive: 3,
        });
      }
    }
    const text = renderRecordedReplayReport(report, { memoryEvalText, fewshotText });
    const exitCode = report.summary.failed + report.summary.contradicted > 0 ? 3 : 0;
    if (out) {
      const outPath = isAbsolute(out) ? out : join(workdir, out);
      writeEvalJson(outPath, { ...report, memoryEval: memoryEvalJson, fewshotCoverage: coverage }, workdir);
      console.log(`回放报告已写 ${outPath}`);
    }
    if (json) {
      console.log(JSON.stringify({ ...report, memoryEval: memoryEvalJson, fewshotCoverage: coverage }, null, 2));
      return exitCode;
    }
    console.log(text);
    return exitCode;
  }
  if (sub === "shadow") {
    // 第 6 批：影子运行账本（nanoMuse N13，默认关）。run 只在显式触发时
    // 跑：脚本化任务的决策流走一遍，只读步骤在一次性临时目录里真跑，
    // 有外部效应的步骤只记进 ~/.nyra/shadow-runs.jsonl、不执行；
    // 不调模型、不联网。list 查账本，clear 清账本（须 --yes）。
    const action = rest[0] ?? "run";
    if (action === "list") {
      const taskId = getFlag(rest, "--task");
      const limitRaw = getFlag(rest, "--limit");
      const limit = limitRaw ? parseInt(limitRaw, 10) : 20;
      const entries = listShadowEntries(home, {
        ...(taskId ? { taskId } : {}),
        limit: Number.isFinite(limit) && limit > 0 ? limit : 20,
      });
      if (json) {
        console.log(JSON.stringify(entries, null, 2));
        return 0;
      }
      if (!entries.length) {
        console.log("影子账本是空的（还没跑过影子运行）");
        return 0;
      }
      for (const e of entries) {
        const cost = e.estimatedCostUsd === null ? "无法估算" : `$${e.estimatedCostUsd}`;
        const mark = e.disposition === "shadowed" ? "影子" : "真跑";
        console.log(`  ${e.at.slice(0, 19).replace("T", " ")} ${e.taskId} 步骤 ${e.step} [${e.tool}] ${mark}——${e.target}（${e.reason}），预估 ${cost}`);
      }
      return 0;
    }
    if (action === "clear") {
      if (!hasFlag(rest, "--yes")) {
        throw new EvalCliError("用法：nyra eval shadow clear --yes（清空影子账本，不可恢复）");
      }
      const count = clearShadowLedger(home);
      await recordShadowEventAsync(home, "shadow_ledger_cleared", { count });
      console.log(`影子账本已清空（清掉 ${count} 条）`);
      return 0;
    }
    if (action !== "run") {
      throw new EvalCliError("用法：nyra eval shadow <run [--task <id>] [--out <报告.json>] [--json]|list [--task <id>] [--limit <N>] [--json]|clear --yes>");
    }
    const taskId = getFlag(rest, "--task");
    const out = getFlag(rest, "--out");
    const tasks = taskId ? SCRIPTED_TASKS.filter((t) => t.id === taskId) : [...SCRIPTED_TASKS];
    if (taskId && !tasks.length) throw new EvalCliError(`没有这个脚本化任务：${taskId}`);
    const reports: string[] = [];
    const jsonReports: unknown[] = [];
    let anyFailed = false;
    for (const task of tasks) {
      const execHome = mkdtempSync(join(tmpdir(), "nyra-shadow-home-"));
      const execWorkdir = mkdtempSync(join(tmpdir(), "nyra-shadow-work-"));
      try {
        // 夹具写进临时 workdir（只认相对路径、不越界，与评测 runner 同款）。
        for (const [name, content] of Object.entries(task.fixture ?? {})) {
          if (isAbsolute(name) || name.split("/").includes("..")) {
            throw new EvalCliError(`夹具路径无效：${name}`);
          }
          const p = join(execWorkdir, name);
          mkdirSync(join(execWorkdir, name.split("/").slice(0, -1).join("/")), { recursive: true });
          writeFileSync(p, content, { mode: 0o600 });
        }
        // 只读步骤的执行上下文：与脚本化评测同款（full + 非交互 +
        // 临时 home），但放行函数只放只读工具——影子步骤根本到不了这里，
        // 这是第二道门。
        const ctx = newToolContext({
          workdir: execWorkdir,
          mode: "full",
          interactive: false,
          home: execHome,
          memoryPath: join(execHome, "memory.md"),
          skillsDir: join(execHome, "skills"),
          approveFn: async (tool: string) => READONLY_TOOLS.has(tool),
        });
        const { report, entries } = await runShadowRun(task, {
          workdir: execWorkdir,
          home: execHome,
          executeReadOnly: (tool, args) => executeTool(tool, args, ctx),
        });
        // 账本写进真正的 home（执行用的是临时 home，与回放的 unknown 账本同款分法）。
        appendShadowEntries(home, entries);
        await recordShadowEventAsync(home, "shadow_run_finished", {
          task_id: report.taskId,
          executed: report.executed,
          shadowed: report.shadowed,
          estimated_cost_usd: report.estimatedCostUsd,
        });
        reports.push(renderShadowReport(report));
        jsonReports.push(report);
        if (report.steps.some((s) => !s.passed)) anyFailed = true;
      } finally {
        rmSync(execHome, { recursive: true, force: true });
        rmSync(execWorkdir, { recursive: true, force: true });
      }
    }
    const exitCode = anyFailed ? 3 : 0;
    if (out) {
      const outPath = isAbsolute(out) ? out : join(workdir, out);
      writeEvalJson(outPath, { reports: jsonReports }, workdir);
      console.log(`影子运行报告已写 ${outPath}`);
    }
    if (json) {
      console.log(JSON.stringify({ reports: jsonReports }, null, 2));
      return exitCode;
    }
    console.log(reports.join("\n\n"));
    return exitCode;
  }
  throw new EvalCliError(USAGE);
}
