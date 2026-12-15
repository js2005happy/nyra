// Deliberately separate from normal CLI execution; no user configuration/account loading.
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_EVAL_CONDITIONS, EVAL_TASKS } from '../src/eval/catalog.ts';
import { paretoFilename, renderEvalPareto } from '../src/eval/pareto.ts';
import type { EvalReport } from '../src/eval/runner.ts';
import {
  resolveDeepSeekEvalPricing,
  resolveDeepSeekHelperPath,
} from '../src/eval/apiProvider.ts';
import {
  evalHash,
  readEvalJson,
  runEvalSuite,
  selectFailedEvalTasks,
  writeEvalJson,
} from '../src/eval/runner.ts';
import { makeLiveEvalAdapter } from '../src/eval/live.ts';
import {
  SCRIPTED_GOLDEN_DIR,
  SCRIPTED_SUITE,
  SCRIPTED_TASKS,
  ScriptedAdapter,
} from '../src/eval/scripted.ts';
import { resolveHome } from '../src/config.ts';
import { installTrackedProcessTreeSignalForwarding } from '../src/procTree.ts';
import {
  benchmarkTaskToEvalTask,
  loadBenchmark,
  loadRepoProbe,
} from '../src/eval/benchmarks.ts';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2),
  action = args[0];
function flag(name: string): string | null {
  const i = args.indexOf(name);
  if (i < 0) return null;
  if (!args[i + 1] || args[i + 1].startsWith('--'))
    throw new Error('选项缺值：' + name);
  return args[i + 1];
}
/** 报告 JSON 旁边写一份成本－质量表（固定格式），并把表打到 stderr。 */
function writePareto(out: string, report: EvalReport): void {
  const mdPath = paretoFilename(out);
  mkdirSync(dirname(resolve(mdPath)), { recursive: true, mode: 0o700 });
  const table = renderEvalPareto(report);
  writeFileSync(mdPath, table, { mode: 0o600 });
  process.stderr.write(`成本－质量表已写 ${mdPath}\n${table}`);
}
installTrackedProcessTreeSignalForwarding();
try {
  const knownFlags = new Set([
    '--out',
    '--from',
    '--model',
    '--retries',
    '--passes',
    '--provider',
    '--scenario',
    '--benchmark',
    '--probe',
    '--mode',
    '--task',
  ]);
  const seen = new Set<string>();
  for (let i = 1; i < args.length; i += 2) {
    if (
      !knownFlags.has(args[i]) ||
      seen.has(args[i]) ||
      !args[i + 1] ||
      args[i + 1].startsWith('--')
    )
      throw new Error('评测选项无效');
    seen.add(args[i]);
  }
  if (!action || action === '--help') {
    console.log(
      '用法：bun run scripts/eval.ts list [--scenario <code|browser|research|connector>|--benchmark <名>|--probe <名>] | run --out <报告.json> [--scenario <场景>|--benchmark <名>|--probe <名>] [--passes <1|3>] | rerun --from <报告.json> --out <新报告.json> | scripted [--mode <record|replay>] [--out <报告.json>] [--task <任务 id>]\n可选：--model <模型名> --retries <0–2> --provider <ollama|deepseek>（默认 ollama；deepseek 走连接器助手通道、模型默认 deepseek-flash、每尝试上限 $1）；--passes 3 是 pass^3（每题独立跑 3 轮全过才算过，轮内不重试，不能与 --retries 联用）；退出码 0 全部首次通过（pass 模式是 pass^3 全过），3 有失败或阻塞，2 用法错误。每次运行在报告旁边写一份成本－质量表 <报告名>-pareto.md（成功率＋调用＋token＋费用＋人工介入）。scripted 不带 --out 只列脚本化任务；不调模型、不花钱（详见 docs/eval.md）。',
    );
  } else if (action === 'list') {
    // 场景 / 基准集 / 探针的任务清单（不含 testBody，与内置目录同款口径）。
    const scenario = flag('--scenario');
    const benchmark = flag('--benchmark');
    const probe = flag('--probe');
    if ([scenario, benchmark, probe].filter(Boolean).length > 1)
      throw new Error('list 只能指定一个 --scenario/--benchmark/--probe');
    if (scenario) {
      if (!['code', 'browser', 'research', 'connector'].includes(scenario))
        throw new Error('场景须是 code/browser/research/connector 之一');
      console.log(
        JSON.stringify(
          {
            scenario,
            tasks: EVAL_TASKS.filter((t) => t.category === scenario).map(
              ({ solution, testBody, ...t }) => t,
            ),
          },
          null,
          2,
        ),
      );
    } else if (benchmark) {
      const set = loadBenchmark(resolveHome(), benchmark);
      console.log(
        JSON.stringify(
          {
            benchmark: set.name,
            version: set.version,
            source: set.source,
            tasks: set.tasks.map(({ testBody, ...t }) => t),
          },
          null,
          2,
        ),
      );
    } else if (probe) {
      const set = loadRepoProbe(probe);
      console.log(
        JSON.stringify(
          {
            probe: set.name,
            version: set.version,
            source: set.source,
            tasks: set.tasks.map(({ testBody, ...t }) => t),
          },
          null,
          2,
        ),
      );
    } else
      console.log(
        JSON.stringify(
          {
            conditions: DEFAULT_EVAL_CONDITIONS,
            tasks: EVAL_TASKS.map(({ solution, testBody, ...t }) => t),
          },
          null,
          2,
        ),
      );
  } else if (action === 'scripted') {
    // M5：脚本化行为评测（不调模型、不花钱的回放评测）。
    const mode = flag('--mode') ?? 'replay';
    if (!['record', 'replay'].includes(mode))
      throw new Error('--mode 须是 record 或 replay');
    const taskId = flag('--task');
    const tasks = taskId
      ? SCRIPTED_TASKS.filter((t) => t.id === taskId)
      : SCRIPTED_TASKS;
    if (taskId && !tasks.length)
      throw new Error('没有这个脚本化任务：' + taskId);
    const out = flag('--out');
    if (!out) {
      console.log(
        JSON.stringify(
          {
            suite: SCRIPTED_SUITE,
            tasks: tasks.map(({ solution, testBody, ...t }) => t),
          },
          null,
          2,
        ),
      );
    } else {
      const { existsSync } = await import('node:fs');
      if (existsSync(out)) throw new Error('报告已存在，请用新文件名');
      const revision = spawnSync('git', ['rev-parse', 'HEAD'], {
        cwd: root,
        encoding: 'utf8',
      });
      if (revision.status !== 0) throw new Error('无法确定源码版本');
      const sourceRevision = revision.stdout.trim();
      const tracked = spawnSync('git', ['ls-files', 'src'], {
        cwd: root,
        encoding: 'utf8',
      });
      if (tracked.status !== 0) throw new Error('无法确定核心源码摘要');
      const sourceHash = evalHash(
        tracked.stdout
          .trim()
          .split('\n')
          .filter((p) => Boolean(p) && !p.startsWith('src/eval/'))
          .sort()
          .map((p) => [p, readFileSync(join(root, p), 'utf8')]),
      );
      const harnessFiles = [
        ...readdirSync(join(root, 'src/eval'))
          .filter((x) => x.endsWith('.ts'))
          .map((x) => 'src/eval/' + x),
        'scripts/eval.ts',
        'scripts/eval/worker.ts',
      ];
      const harnessHash = evalHash(
        harnessFiles.sort().map((p) => [p, readFileSync(join(root, p), 'utf8')]),
      );
      const report = await runEvalSuite({
        root: join(dirname(resolve(out)), '.eval-runs'),
        sourceRevision,
        sourceHash,
        harnessHash,
        conditions: {
          ...DEFAULT_EVAL_CONDITIONS,
          provider: 'scripted',
          model: 'scripted-v1',
        },
        adapter: new ScriptedAdapter({
          goldenDir: join(root, SCRIPTED_GOLDEN_DIR),
          mode: mode as 'record' | 'replay',
        }),
        tasks,
        suite: SCRIPTED_SUITE,
        retries: 0,
        onProgress: (id, status) =>
          process.stderr.write(id + ' ' + status + '\n'),
      });
      writeEvalJson(out, report, process.cwd());
      writePareto(out, report);
      console.log(JSON.stringify(report.summary, null, 2));
      process.exitCode =
        report.summary.passed === report.summary.total &&
        report.summary.total > 0
          ? 0
          : 3;
    }
  } else if (action === 'run' || action === 'rerun') {
    const out = flag('--out');
    if (!out) throw new Error('必须指定 --out；不会覆盖旧基线');
    const { existsSync } = await import('node:fs');
    if (existsSync(out)) throw new Error('报告已存在，请用新文件名');
    const revision = spawnSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    });
    if (revision.status !== 0) throw new Error('无法确定源码版本');
    const sourceRevision = revision.stdout.trim();
    const tracked = spawnSync('git', ['ls-files', 'src'], {
      cwd: root,
      encoding: 'utf8',
    });
    if (tracked.status !== 0) throw new Error('无法确定核心源码摘要');
    const sourceHash = evalHash(
      tracked.stdout
        .trim()
        .split('\n')
        .filter((p) => Boolean(p) && !p.startsWith('src/eval/'))
        .sort()
        .map((p) => [p, readFileSync(join(root, p), 'utf8')]),
    );
    const harnessFiles = [
      ...readdirSync(join(root, 'src/eval'))
        .filter((x) => x.endsWith('.ts'))
        .map((x) => 'src/eval/' + x),
      'scripts/eval.ts',
      'scripts/eval/worker.ts',
    ];
    const harnessHash = evalHash(
      harnessFiles.sort().map((p) => [p, readFileSync(join(root, p), 'utf8')]),
    );
    const provider = flag('--provider') ?? DEFAULT_EVAL_CONDITIONS.provider;
    // pass^3：每题独立跑 3 轮全过才算过；轮内不重试，重跑也不支持。
    const passesFlag = flag('--passes');
    const passes = passesFlag === null ? 1 : Number(passesFlag);
    if (!Number.isInteger(passes) || (passes !== 1 && passes !== 3))
      throw new Error('--passes 须是 1 或 3');
    if (action === 'rerun' && passesFlag !== null)
      throw new Error('重跑不支持 --passes（重跑只补失败的题）');
    if (
      passes > 1 &&
      flag('--retries') !== null &&
      Number(flag('--retries')) !== 0
    )
      throw new Error('pass 模式下重试须为 0');
    let conditions = {
      ...DEFAULT_EVAL_CONDITIONS,
      provider,
      model:
        flag('--model') ??
        (provider === 'deepseek'
          ? 'deepseek-flash'
          : DEFAULT_EVAL_CONDITIONS.model),
    };
    if (provider === 'deepseek') {
      const pricing = resolveDeepSeekEvalPricing(conditions.model);
      if (!pricing)
        throw new Error('API 基线只支持 deepseek-flash 与 deepseek-v4-pro');
      conditions = {
        ...conditions,
        inputPer1M: pricing.inputPer1M,
        outputPer1M: pricing.outputPer1M,
        maxCostUsd: 1,
      };
    }
    // G-P1-30：按场景 / 外部基准集 / 仓内探针跑（三者互斥；rerun 不支持）。
    const scenario = flag('--scenario');
    const benchmark = flag('--benchmark');
    const probe = flag('--probe');
    if ([scenario, benchmark, probe].filter(Boolean).length > 1)
      throw new Error('只能指定一个 --scenario/--benchmark/--probe');
    if (action === 'rerun' && (scenario || benchmark || probe))
      throw new Error('重跑只支持内置套件报告，不能指定 --scenario/--benchmark/--probe');
    let tasksOverride;
    let suiteOverride: string | undefined;
    let taskIds: string[] | undefined,
      parentReport: string | undefined,
      requiredConditionsHash: string | undefined;
    if (scenario) {
      if (!['code', 'browser', 'research', 'connector'].includes(scenario))
        throw new Error('场景须是 code/browser/research/connector 之一');
      taskIds = EVAL_TASKS.filter((t) => t.category === scenario).map((t) => t.id);
    }
    if (benchmark) {
      const set = loadBenchmark(resolveHome(), benchmark);
      tasksOverride = set.tasks.map(benchmarkTaskToEvalTask);
      suiteOverride = 'nyra-benchmark:' + set.name;
    }
    if (probe) {
      const set = loadRepoProbe(probe);
      tasksOverride = set.tasks.map(benchmarkTaskToEvalTask);
      suiteOverride = 'nyra-probe:' + set.name;
    }
    if (action === 'rerun') {
      const from = flag('--from');
      if (!from) throw new Error('重跑须指定 --from');
      const previous = readEvalJson(from);
      taskIds = selectFailedEvalTasks(
        previous,
        sourceRevision,
        harnessHash,
        sourceHash,
      );
      if (!taskIds.length)
        throw new Error('没有失败的已执行任务；阻塞任务须补齐条件后新建基线');
      if (flag('--model') && flag('--model') !== previous.conditions.model)
        throw new Error('同条件重跑不能更换模型');
      if (
        flag('--provider') &&
        flag('--provider') !== previous.conditions.provider
      )
        throw new Error('同条件重跑不能更换 provider');
      conditions = previous.conditions;
      parentReport = previous.id;
      requiredConditionsHash = previous.conditionsHash;
    }
    const report = await runEvalSuite({
      root: join(dirname(resolve(out)), '.eval-runs'),
      sourceRevision,
      sourceHash,
      harnessHash,
      conditions,
      adapter: makeLiveEvalAdapter(
        conditions,
        conditions.provider === 'deepseek'
          ? resolveDeepSeekHelperPath()
          : undefined,
      ),
      taskIds,
      tasks: tasksOverride,
      suite: suiteOverride,
      parentReport,
      requiredConditionsHash,
      retries: passes > 1 ? 0 : Number(flag('--retries') ?? 1),
      passes,
      onProgress: (id, status) =>
        process.stderr.write(id + ' ' + status + '\n'),
    });
    writeEvalJson(out, report, process.cwd());
    writePareto(out, report);
    console.log(JSON.stringify(report.summary, null, 2));
    // pass 模式的退出码看 pass^3：3 轮全过才算过。
    process.exitCode =
      passes > 1
        ? report.summary.passK === report.summary.total &&
          report.summary.total > 0
          ? 0
          : 3
        : report.summary.passed === report.summary.total &&
            report.summary.total > 0
          ? 0
          : 3;
  } else throw new Error('未知评测子命令');
} catch (e) {
  process.stderr.write(
    '评测未启动：' +
      (e instanceof Error ? e.message : '参数、报告或版本无效') +
      '；请运行 --help 并检查输入。\n',
  );
  process.exitCode = 2;
}
