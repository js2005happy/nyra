// Opt-in evaluation runner. It never replays arbitrary production side effects.
import { createHash, randomBytes } from 'node:crypto';
import { renameRetrySync } from "../leafLock.ts";
import {
  chmodSync,
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { RunStore } from '../runs.ts';
import { resolveDeepSeekEvalPricing } from './apiProvider.ts';
import {
  addRegressionCasesAsync,
  loadRegressionStoreAsync,
  setRegressionCaseStatusAsync,
} from '../regression.ts';
import {
  DEFAULT_EVAL_CONDITIONS,
  EVAL_TASKS,
  type EvalConditions,
  type EvalTask,
} from './catalog.ts';
export type EvalStatus = 'passed' | 'failed' | 'blocked';
export interface EvalCheck {
  id: string;
  passed: boolean;
  evidence: string;
}
export interface EvalOutcome {
  status: EvalStatus;
  reason: string | null;
  checks: EvalCheck[];
  spentUsd: number | null;
  interventions: number | null;
  modelCalls: number | null;
  // 模型实报的 token 数（与 usage.snapshot() 同源）；没调模型时是 0，
  // 指标无法确认时是 null——未知不补 0。
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  runId?: string | null;
}
export interface EvalAttempt extends EvalOutcome {
  taskId: string;
  attempt: number;
  durationMs: number;
  conditionsHash: string;
}
export interface EvalResult {
  taskId: string;
  category: string;
  attempts: EvalAttempt[];
}
export interface EvalReport {
  schemaVersion: 1;
  // 内置固定任务是 nyra-real-tasks-v1；外部基准集是 nyra-benchmark:<名>；仓内探针是 nyra-probe:<名>。
  suite: string;
  id: string;
  createdAt: string;
  sourceRevision: string;
  sourceHash: string;
  harnessHash: string;
  catalogHash: string;
  conditions: EvalConditions;
  conditionsHash: string;
  environment: Record<string, string | null>;
  wallDurationMs: number;
  finishedAt: string | null;
  parentReport: string | null;
  // pass 轮数（1 = 单轮首轮口径，3 = pass^3）；旧报告缺省为 1。
  passes?: number;
  results: EvalResult[];
  summary: ReturnType<typeof summarizeEval>;
}
export interface EvalAdapter {
  environment?(): Promise<Record<string, string | null>>;
  preflight(task: EvalTask, conditions: EvalConditions): Promise<string | null>;
  execute(
    task: EvalTask,
    conditions: EvalConditions,
    context: { workdir: string; home: string; apiHelperPath?: string },
  ): Promise<EvalOutcome>;
}
export function evalHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
// Canonicalize a path for comparison only: resolve the nearest existing
// ancestor with realpath, then re-append the missing tail. The returned
// value is never used as the path that callers read or write.
function canonicalizePath(p: string): string {
  const abs = resolve(p);
  let cur = abs;
  const tail: string[] = [];
  for (;;) {
    try {
      const real = realpathSync(cur);
      return tail.length === 0 ? real : join(real, ...tail.reverse());
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      const parent = dirname(cur);
      if (parent === cur) return abs;
      tail.push(basename(cur));
      cur = parent;
    }
  }
}
export function safeEvalPath(root: string, name: string): string {
  if (
    !name ||
    name.includes('\\') ||
    name.split('/').some((p) => p === '..' || p === '.' || !p)
  )
    throw new Error('评测相对路径无效');
  const base = resolve(root),
    path = resolve(base, name);
  // System temp dirs can sit behind a symlink (macOS /var -> /private/var),
  // so ancestors above the root are out of scope: canonicalize the root and
  // only police components below it. The returned path is left as-is.
  const realBase = canonicalizePath(base),
    realPath = resolve(realBase, name);
  if (!realPath.startsWith(realBase + sep)) throw new Error('评测路径越界');
  let cursor = realBase;
  for (const part of name.split('/')) {
    cursor = join(cursor, part);
    try {
      if (lstatSync(cursor).isSymbolicLink())
        throw new Error('评测路径不能是符号链接');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  return path;
}
export function writeEvalJson(
  path: string,
  value: unknown,
  root?: string,
): void {
  // Trusted output location; refuse symlink components instead of following
  // them. Only components at or below the eval root are policed: ancestors
  // above it (macOS /var -> /private/var) are the system's business, not the
  // agent's. Without a root, only the file itself is checked.
  const abs = resolve(path),
    rawRoot = root === undefined ? dirname(abs) : resolve(root),
    rel = relative(rawRoot, abs),
    parts =
      rel !== '' && rel !== '..' && !rel.startsWith('..' + sep)
        ? rel.split(sep).filter((p) => p && p !== '.')
        : [];
  let cursor = rawRoot;
  for (const part of parts) {
    cursor = join(cursor, part);
    try {
      if (lstatSync(cursor).isSymbolicLink())
        throw new Error('评测输出不能经过符号链接');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  if (parts.length === 0) {
    try {
      if (lstatSync(abs).isSymbolicLink())
        throw new Error('评测输出不能经过符号链接');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + '.' + randomBytes(6).toString('hex') + '.tmp';
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    writeSync(fd, JSON.stringify(value, null, 2) + '\n');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameRetrySync(tmp, path);
    if (process.platform !== 'win32') chmodSync(path, 0o600);
  } finally {
    rmSync(tmp, { force: true });
  }
}
export function validateEvalConditions(c: EvalConditions): void {
  if (c.provider === 'scripted') {
    // M5 脚本化评测：不调模型、不花钱——model 钉死 scripted-v1，单价与上限须为 0。
    if (
      c.model !== 'scripted-v1' ||
      c.inputPer1M !== 0 ||
      c.outputPer1M !== 0 ||
      c.maxCostUsd !== 0
    )
      throw new Error('脚本化评测不调模型：model 须是 scripted-v1，单价与上限须为 0');
  } else if (c.provider === 'deepseek') {
    // API 通道（整合者增补）：只认峰时价表里的两个模型，单价须与表精确一致，
    // 每尝试上限须大于 0；digest 不存在，报告里记 null。
    const pricing = resolveDeepSeekEvalPricing(c.model);
    if (!pricing)
      throw new Error('API 基线只支持 deepseek-flash 与 deepseek-v4-pro');
    if (
      c.inputPer1M !== pricing.inputPer1M ||
      c.outputPer1M !== pricing.outputPer1M ||
      c.maxCostUsd <= 0
    )
      throw new Error('API 基线单价须与 DeepSeek 峰时价一致，且须设每尝试上限');
  } else if (
    c.provider !== 'ollama' ||
    !/^[A-Za-z0-9_.:/-]{1,120}$/.test(c.model) ||
    c.model.includes('..')
  )
    throw new Error('第一批只支持显式本地 Ollama 模型');
  else if (c.inputPer1M !== 0 || c.outputPer1M !== 0 || c.maxCostUsd !== 0)
    throw new Error('本地模型 API 预算必须为 0；硬件成本不计入美元账本');
  if (
    !Number.isInteger(c.maxTurns) ||
    c.maxTurns < 1 ||
    c.maxTurns > 20 ||
    !Number.isInteger(c.timeoutMs) ||
    c.timeoutMs < 1 ||
    c.timeoutMs > 600000
  )
    throw new Error('评测轮数或超时无效');
}
export function summarizeEval(results: EvalResult[], passes = 1) {
  const attempts = results.flatMap((r) => r.attempts);
  const initial = results
    .filter((r) => r.attempts.length)
    .map((r) => r.attempts[0]!);
  const passed = initial.filter((a) => a.status === 'passed').length;
  const failed = initial.filter((a) => a.status === 'failed').length;
  const blocked = initial.filter((a) => a.status === 'blocked').length;
  const executed = passed + failed;
  const unknownCostAttempts = attempts.filter(
    (a) => a.spentUsd === null,
  ).length;
  const unknownInterventionAttempts = attempts.filter(
    (a) => a.interventions === null,
  ).length;
  const knownSpentUsd = attempts.reduce((n, a) => n + (a.spentUsd ?? 0), 0);
  // pass^k：同一任务跑 k 轮全过才算过。轮数不足（阻塞只跑 1 轮）的不算。
  const passK = results.filter(
    (r) =>
      r.attempts.length === passes &&
      r.attempts.every((a) => a.status === 'passed'),
  ).length;
  // token 按字段分别汇总：任一尝试未知，该字段就是未知，不补 0。
  const sumTokens = (
    pick: (a: EvalAttempt) => number | null | undefined,
  ): { total: number | null; unknown: number } => {
    const unknown = attempts.filter((a) => pick(a) == null).length;
    return {
      total: unknown
        ? null
        : attempts.reduce((n, a) => n + (pick(a) ?? 0), 0),
      unknown,
    };
  };
  const prompt = sumTokens((a) => a.promptTokens);
  const completion = sumTokens((a) => a.completionTokens);
  const total = sumTokens((a) => a.totalTokens);
  return {
    total: results.length,
    passed,
    failed,
    blocked,
    executed,
    successRateAll: results.length ? passed / results.length : null,
    successRateExecuted: executed ? passed / executed : null,
    executionCoverage: results.length ? executed / results.length : null,
    recoveredOnRetry: results.filter(
      (r) =>
        r.attempts[0]?.status === 'failed' &&
        r.attempts.slice(1).some((a) => a.status === 'passed'),
    ).length,
    passes,
    passK,
    passKRate: executed ? passK / executed : null,
    passKRateAll: results.length ? passK / results.length : null,
    attempts: attempts.length,
    modelCalls: attempts.some((a) => a.modelCalls === null)
      ? null
      : attempts.reduce((n, a) => n + (a.modelCalls ?? 0), 0),
    unknownModelCallAttempts: attempts.filter((a) => a.modelCalls === null)
      .length,
    promptTokens: prompt.total,
    unknownPromptTokenAttempts: prompt.unknown,
    completionTokens: completion.total,
    unknownCompletionTokenAttempts: completion.unknown,
    totalTokens: total.total,
    unknownTotalTokenAttempts: total.unknown,
    knownSpentUsd,
    spentUsd: unknownCostAttempts ? null : knownSpentUsd,
    unknownCostAttempts,
    durationMs:
      Math.round(attempts.reduce((n, a) => n + a.durationMs, 0) * 1000) / 1000,
    interventions: unknownInterventionAttempts
      ? null
      : attempts.reduce((n, a) => n + (a.interventions ?? 0), 0),
    unknownInterventionAttempts,
  };
}
function validateOutcome(o: EvalOutcome): EvalOutcome {
  if (
    !['passed', 'failed', 'blocked'].includes(o.status) ||
    !Array.isArray(o.checks) ||
    o.checks.some(
      (c) =>
        typeof c.id !== 'string' ||
        typeof c.passed !== 'boolean' ||
        typeof c.evidence !== 'string',
    ) ||
    (o.modelCalls !== null &&
      (!Number.isInteger(o.modelCalls) || o.modelCalls < 0)) ||
    (o.spentUsd !== null && (!Number.isFinite(o.spentUsd) || o.spentUsd < 0)) ||
    (o.promptTokens !== null &&
      (!Number.isInteger(o.promptTokens) || o.promptTokens < 0)) ||
    (o.completionTokens !== null &&
      (!Number.isInteger(o.completionTokens) || o.completionTokens < 0)) ||
    (o.totalTokens !== null &&
      (!Number.isInteger(o.totalTokens) || o.totalTokens < 0)) ||
    (o.interventions !== null &&
      (!Number.isInteger(o.interventions) || o.interventions < 0))
  )
    throw new Error('评测适配器返回无效指标');
  if (
    o.status === 'passed' &&
    (!o.checks.length || o.checks.some((c) => !c.passed))
  )
    return { ...o, status: 'failed', reason: '验收项没有全部通过' };
  return o;
}
export function selectFailedEvalTasks(
  previous: EvalReport,
  sourceRevision: string,
  harnessHash: string,
  sourceHash: string = sourceRevision,
): string[] {
  if (
    previous.schemaVersion !== 1 ||
    previous.suite !== 'nyra-real-tasks-v1' ||
    previous.sourceRevision !== sourceRevision ||
    previous.sourceHash !== sourceHash ||
    previous.harnessHash !== harnessHash ||
    previous.catalogHash !== evalHash(EVAL_TASKS) ||
    !previous.finishedAt ||
    previous.conditionsHash !==
      evalHash({
        conditions: previous.conditions,
        environment: previous.environment,
      })
  )
    throw new Error('评测条件或版本已变化，请新建基线，不能冒充同条件重跑');
  validateEvalConditions(previous.conditions);
  if (
    !Array.isArray(previous.results) ||
    previous.results.some(
      (r) => !EVAL_TASKS.some((t) => t.id === r.taskId) || !r.attempts?.length,
    )
  )
    throw new Error('评测报告任务无效');
  return [
    ...new Set(
      previous.results
        .filter((r) => r.attempts[0]?.status === 'failed')
        .map((r) => r.taskId),
    ),
  ];
}
export async function runEvalSuite(options: {
  root: string;
  sourceRevision: string;
  sourceHash?: string;
  harnessHash: string;
  adapter: EvalAdapter;
  conditions?: EvalConditions;
  retries?: number;
  // pass^k 轮数（1 = 单轮首轮口径；3 = pass^3，每题独立跑 3 轮全过才算过）。
  // pass 模式下每轮只跑一次，不重试——重试会把偶然通过藏起来。
  passes?: number;
  taskIds?: string[];
  // 默认跑内置 20 题；传 tasks 可跑子集或外部基准集/探针的任务（须是
  // 同一套 EvalTask 形状，catalogHash 按实际跑的任务算）。
  tasks?: EvalTask[];
  // 默认 nyra-real-tasks-v1；外部基准集是 nyra-benchmark:<名>，探针是 nyra-probe:<名>。
  suite?: string;
  parentReport?: string;
  requiredConditionsHash?: string;
  onProgress?: (taskId: string, status: EvalStatus) => void;
}): Promise<EvalReport> {
  const wallStarted = performance.now();
  const conditions = structuredClone(
    options.conditions ?? DEFAULT_EVAL_CONDITIONS,
  );
  validateEvalConditions(conditions);
  const passes = options.passes ?? 1;
  if (passes !== 1 && passes !== 3)
    throw new Error('pass 轮数须为 1 或 3');
  // pass 模式每轮只跑一次（重试会把偶然通过藏起来），重试默认 0；
  // 显式传了非 0 重试就是混用，直接报错。
  const retries = options.retries ?? (passes > 1 ? 0 : 1);
  if (!Number.isInteger(retries) || retries < 0 || retries > 2)
    throw new Error('失败重跑次数须为 0–2');
  if (passes > 1 && options.retries !== undefined && options.retries !== 0)
    throw new Error('pass 模式下重试须为 0（每轮只跑一次，3 轮全过才算过）');
  const tasks = options.tasks ?? EVAL_TASKS;
  const suite = options.suite ?? 'nyra-real-tasks-v1';
  const ids = options.taskIds ?? tasks.map((t) => t.id);
  if (
    new Set(ids).size !== ids.length ||
    ids.some((id) => !tasks.some((t) => t.id === id))
  )
    throw new Error('评测任务 ID 无效');
  const environment = (await options.adapter.environment?.()) ?? {};
  const conditionsHash = evalHash({ conditions, environment });
  if (
    options.requiredConditionsHash &&
    options.requiredConditionsHash !== conditionsHash
  )
    throw new Error('模型或运行环境已变化，请新建基线');
  const id = 'ev-' + randomBytes(6).toString('hex');
  const suiteRoot = safeEvalPath(options.root, id);
  mkdirSync(suiteRoot, { recursive: true, mode: 0o700 });
  const store = new RunStore(join(suiteRoot, 'runs'));
  const suiteRun = store.create(
    suite === 'nyra-real-tasks-v1' ? '固定任务评测' : '基准集评测：' + suite,
    id,
    suiteRoot,
    'auto',
    1,
  );
  const report: EvalReport = {
    schemaVersion: 1,
    suite,
    id,
    createdAt: new Date().toISOString(),
    sourceRevision: options.sourceRevision,
    sourceHash: options.sourceHash ?? options.sourceRevision,
    harnessHash: options.harnessHash,
    catalogHash: evalHash(tasks),
    conditions,
    environment,
    conditionsHash,
    wallDurationMs: 0,
    finishedAt: null,
    parentReport: options.parentReport ?? null,
    passes,
    results: [],
    summary: summarizeEval([], passes),
  };
  const checkpoint = () => {
    report.summary = summarizeEval(report.results, report.passes ?? 1);
    writeEvalJson(join(suiteRoot, 'report.json'), report, suiteRoot);
  };
  checkpoint();
  for (const taskId of ids) {
    const task = tasks.find((t) => t.id === taskId)!;
    const result: EvalResult = {
      taskId,
      category: task.category,
      attempts: [],
    };
    report.results.push(result);
    // pass 模式每题跑 passes 轮（每轮 1 次尝试，不重试）；单轮模式跑 retries + 1 次尝试。
    const passMode = passes > 1;
    const rounds = passMode ? passes : retries + 1;
    for (let attempt = 1; attempt <= rounds; attempt++) {
      const started = performance.now();
      store.appendEvent(suiteRun.run_id, 'eval_attempt_started', {
        task_id: taskId,
        attempt,
        conditions_hash: report.conditionsHash.slice(0, 12),
      });
      const attemptRoot = safeEvalPath(suiteRoot, taskId + '/' + attempt);
      const workdir = join(attemptRoot, 'workspace'),
        home = join(attemptRoot, 'home');
      mkdirSync(workdir, { recursive: true, mode: 0o700 });
      mkdirSync(home, { mode: 0o700 });
      for (const [name, content] of Object.entries(task.fixture)) {
        const path = safeEvalPath(workdir, name);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content, { mode: 0o600 });
      }
      let outcome: EvalOutcome;
      try {
        const reason = await options.adapter.preflight(
          structuredClone(task),
          structuredClone(conditions),
        );
        outcome = reason
          ? {
              status: 'blocked',
              reason,
              checks: [],
              spentUsd: 0,
              interventions: 0,
              modelCalls: 0,
              promptTokens: 0,
              completionTokens: 0,
              totalTokens: 0,
            }
          : validateOutcome(
              await options.adapter.execute(
                structuredClone(task),
                structuredClone(conditions),
                { workdir, home },
              ),
            );
      } catch {
        // Uncertain side effects/usage are never represented as free successful calls.
        outcome = {
          status: 'failed',
          reason: '评测执行异常，指标未知',
          checks: [],
          spentUsd: null,
          interventions: null,
          modelCalls: null,
          promptTokens: null,
          completionTokens: null,
          totalTokens: null,
        };
      }
      result.attempts.push({
        ...outcome,
        taskId,
        attempt,
        durationMs: Math.round((performance.now() - started) * 1000) / 1000,
        conditionsHash: report.conditionsHash,
      });
      store.appendEvent(suiteRun.run_id, 'eval_attempt_finished', {
        task_id: taskId,
        attempt,
        status: outcome.status,
        spent_usd: outcome.spentUsd,
        duration_ms: result.attempts.at(-1)!.durationMs,
        interventions: outcome.interventions,
        prompt_tokens: outcome.promptTokens,
        completion_tokens: outcome.completionTokens,
        total_tokens: outcome.totalTokens,
        child_run_id: outcome.runId ?? null,
      });
      // Reuse the existing failure metadata store. Only fixed disposable tasks can be replayed.
      // 单轮模式按尝试记；pass 模式按题记一次（见循环后的 post-task 处理），
      // 免得同一题 3 轮各记一条、又在中途被另一轮 verified。
      const caseTitle =
        'eval:' + taskId + ':' + report.conditionsHash.slice(0, 12);
      if (!passMode) {
        if (outcome.status === 'failed')
          await addRegressionCasesAsync(suiteRoot, [
            {
              id: 'rg_' + randomBytes(6).toString('hex'),
              sourceRunId: suiteRun.run_id,
              kind: 'verdict-failed',
              title: caseTitle,
              detail: '固定任务产物验收或执行未通过',
              status: 'open',
              createdAt: new Date().toISOString(),
            },
          ]);
        if (outcome.status === 'passed')
          for (const c of (await loadRegressionStoreAsync(suiteRoot)).cases) {
            if (
              c.sourceRunId === suiteRun.run_id &&
              c.title === caseTitle &&
              c.status === 'open'
            )
              await setRegressionCaseStatusAsync(suiteRoot, c.id, 'verified');
          }
      }
      checkpoint();
      options.onProgress?.(taskId, outcome.status);
      if (passMode) {
        // 每轮独立：失败不重试（重试会把偶然通过藏起来）；阻塞没有下一轮的意义。
        if (outcome.status === 'blocked') break;
      } else {
        if (outcome.status !== 'failed') break;
        if (attempt <= retries)
          store.appendEvent(suiteRun.run_id, 'eval_retry_scheduled', {
            task_id: taskId,
            attempt: attempt + 1,
          });
      }
    }
    if (passMode) {
      // pass^3 的回归项按题记一次：有轮次失败就留一条 open，3 轮全过才 verified。
      const caseTitle =
        'eval:' + taskId + ':' + report.conditionsHash.slice(0, 12);
      const open = (await loadRegressionStoreAsync(suiteRoot)).cases.filter(
        (c) =>
          c.sourceRunId === suiteRun.run_id &&
          c.title === caseTitle &&
          c.status === 'open',
      );
      const allPassed =
        result.attempts.length === passes &&
        result.attempts.every((a) => a.status === 'passed');
      if (allPassed) {
        for (const c of open)
          await setRegressionCaseStatusAsync(suiteRoot, c.id, 'verified');
      } else if (
        result.attempts.some((a) => a.status === 'failed') &&
        open.length === 0
      ) {
        await addRegressionCasesAsync(suiteRoot, [
          {
            id: 'rg_' + randomBytes(6).toString('hex'),
            sourceRunId: suiteRun.run_id,
            kind: 'verdict-failed',
            title: caseTitle,
            detail: '固定任务 pass^3 未全过',
            status: 'open',
            createdAt: new Date().toISOString(),
          },
        ]);
      }
      store.appendEvent(suiteRun.run_id, 'eval_passk_finished', {
        task_id: taskId,
        passes,
        rounds_passed: result.attempts.filter((a) => a.status === 'passed')
          .length,
      });
      checkpoint();
    }
  }
  report.finishedAt = new Date().toISOString();
  report.wallDurationMs =
    Math.round((performance.now() - wallStarted) * 1000) / 1000;
  checkpoint();
  store.setStatus(
    suiteRun.run_id,
    passes > 1
      ? report.results.every(
          (r) =>
            r.attempts.length === passes &&
            r.attempts.every((a) => a.status === 'passed'),
        )
        ? 'verified'
        : 'incomplete'
      : report.results.every((r) => r.attempts[0]!.status === 'passed')
        ? 'verified'
        : 'incomplete',
  );
  return report;
}
export function readEvalJson(path: string): EvalReport {
  return JSON.parse(readFileSync(path, 'utf8'));
}
