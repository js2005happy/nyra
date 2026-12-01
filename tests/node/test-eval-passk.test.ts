// tests/node/test-eval-passk.test.ts — 金标评测常态化（十年清单第 7 项）：
//   pass^3（每题 3 轮全过才算过）、token 汇总、成本－质量表、CHANGELOG
//   记入、发版前门禁、超预算停止演练。全部用假 adapter / 假 provider，
//   不调真模型、不花钱。
import { test, expect, afterEach } from 'bun:test';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  readdirSync,
  existsSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { EVAL_TASKS, DEFAULT_EVAL_CONDITIONS } from '../../src/eval/catalog.ts';
import {
  runEvalSuite,
  summarizeEval,
  type EvalAdapter,
  type EvalOutcome,
  type EvalReport,
  type EvalResult,
} from '../../src/eval/runner.ts';
import { renderEvalPareto, paretoFilename } from '../../src/eval/pareto.ts';
import {
  buildEvalChangelogEntry,
  appendEvalChangelogEntry,
} from '../../src/eval/changelog.ts';
import { findReleaseEvalReport } from '../../src/eval/releaseGate.ts';
import { scenarioScorecard } from '../../src/eval/scenarios.ts';
import { executeLiveEvalTask } from '../../src/eval/live.ts';

const dirs: string[] = [];
function tmp() {
  const p = mkdtempSync(join(tmpdir(), 'nyra-eval-passk-'));
  dirs.push(p);
  return p;
}
afterEach(() => {
  for (const p of dirs.splice(0)) rmSync(p, { recursive: true, force: true });
});

const pass = (): EvalOutcome => ({
  status: 'passed',
  reason: null,
  checks: [{ id: 'state', passed: true, evidence: 'hash' }],
  spentUsd: 0,
  interventions: 0,
  modelCalls: 1,
  promptTokens: 120,
  completionTokens: 60,
  totalTokens: 180,
});
const fail = (): EvalOutcome => ({
  ...pass(),
  status: 'failed',
  reason: 'acceptance-failed',
  checks: [{ id: 'state', passed: false, evidence: 'hash' }],
});
const opts = (adapter: EvalAdapter) => ({
  root: tmp(),
  sourceRevision: 'baseline',
  harnessHash: 'harness',
  adapter,
});
const adapter = (
  execute: EvalAdapter['execute'],
  preflight: EvalAdapter['preflight'] = async () => null,
): EvalAdapter => ({ execute, preflight });

function attempt(
  taskId: string,
  n: number,
  status: 'passed' | 'failed' | 'blocked',
  tokens: number | null = 0,
) {
  return {
    status,
    reason: status === 'passed' ? null : 'acceptance-failed',
    checks: [{ id: 'x', passed: status === 'passed', evidence: 'h' }],
    spentUsd: 0,
    interventions: 0,
    modelCalls: 1,
    promptTokens: tokens,
    completionTokens: tokens,
    totalTokens: tokens === null ? null : tokens * 2,
    taskId,
    attempt: n,
    durationMs: 10,
    conditionsHash: '0123456789ab',
  };
}
function result(taskId: string, statuses: ('passed' | 'failed' | 'blocked')[]): EvalResult {
  return {
    taskId,
    category: 'code',
    attempts: statuses.map((s, i) => attempt(taskId, i + 1, s, 100)),
  };
}
function fakeReport(over: Partial<EvalReport> = {}): EvalReport {
  const results = over.results ?? [result('code-01', ['passed', 'passed', 'passed'])];
  const summary = summarizeEval(results, over.passes ?? 1);
  return {
    schemaVersion: 1,
    id: 'eval-test-report',
    suite: 'nyra-real-tasks-v1',
    conditions: { ...DEFAULT_EVAL_CONDITIONS },
    conditionsHash: '0123456789abcdef',
    sourceRevision: 'head-abc',
    harnessHash: 'harness',
    createdAt: '2026-12-01T10:00:00.000Z',
    finishedAt: '2026-12-01T10:05:00.000Z',
    wallDurationMs: 300000,
    results,
    summary,
    passes: over.passes ?? 1,
    ...over,
  };
}
function reportEvents(root: string, report: EvalReport): string {
  const eventFiles = join(root, report.id, 'runs');
  return readdirSync(eventFiles)
    .map((f) => readFileSync(join(eventFiles, f, 'events.jsonl'), 'utf8'))
    .join('\n');
}
function regressionCases(root: string, report: EvalReport) {
  // 全过时没有回归项，runner 也就不写 regression-cases.json。
  const path = join(root, report.id, 'regression-cases.json');
  if (!existsSync(path)) return [];
  return JSON.parse(readFileSync(path, 'utf8')).cases as {
    title: string;
    status: string;
  }[];
}

test('Eval pass^3 counts only tasks passing all three rounds', () => {
  const s = summarizeEval(
    [result('code-01', ['passed', 'passed', 'passed']), result('code-02', ['passed', 'failed', 'passed'])],
    3,
  );
  expect(s.passes).toBe(3);
  expect(s.passed).toBe(2);
  expect(s.passK).toBe(1);
  expect(s.passKRate).toBe(0.5);
  expect(s.passKRateAll).toBe(0.5);
  expect(s.successRateAll).toBe(1);
  // 首轮全过、pass^3 只有一半：抖动任务不能算过。
  const flaky = summarizeEval([result('code-01', ['passed', 'failed', 'passed'])], 3);
  expect(flaky.passed).toBe(1);
  expect(flaky.passK).toBe(0);
});

test('Eval pass^3 runs every task three full rounds even after a first failure', async () => {
  const config = opts(adapter(async () => fail()));
  const report = await runEvalSuite({ ...config, taskIds: ['code-01'], passes: 3 });
  expect(report.passes).toBe(3);
  expect(report.results[0].attempts.map((a) => a.status)).toEqual([
    'failed',
    'failed',
    'failed',
  ]);
  expect(report.summary.passK).toBe(0);
  expect(report.summary.failed).toBe(1);
  expect(reportEvents(config.root, report)).toContain('eval_passk_finished');
  expect(reportEvents(config.root, report)).not.toContain('eval_retry_scheduled');
  const cases = regressionCases(config.root, report);
  expect(cases).toHaveLength(1);
  expect(cases[0].status).toBe('open');
});

test('Eval pass^3 flaky task leaves exactly one open regression case', async () => {
  const seq = [pass(), fail(), pass()];
  let n = 0;
  const config = opts(adapter(async () => seq[n++]!));
  const report = await runEvalSuite({ ...config, taskIds: ['code-01'], passes: 3 });
  expect(report.results[0].attempts.map((a) => a.status)).toEqual([
    'passed',
    'failed',
    'passed',
  ]);
  expect(report.summary.passed).toBe(1);
  expect(report.summary.passK).toBe(0);
  const cases = regressionCases(config.root, report);
  expect(cases).toHaveLength(1);
  expect(cases[0].status).toBe('open');
});

test('Eval pass^3 all-pass task leaves no regression case and verifies the run', async () => {
  const config = opts(adapter(async () => pass()));
  const report = await runEvalSuite({ ...config, taskIds: ['code-01'], passes: 3 });
  expect(report.results[0].attempts).toHaveLength(3);
  expect(report.summary.passK).toBe(1);
  expect(report.summary.passKRateAll).toBe(1);
  expect(regressionCases(config.root, report)).toHaveLength(0);
  expect(reportEvents(config.root, report)).toContain('eval_passk_finished');
});

test('Eval pass^3 blocked task runs only one round', async () => {
  const config = opts(
    adapter(
      async () => pass(),
      async () => 'local-model-unavailable',
    ),
  );
  const report = await runEvalSuite({ ...config, taskIds: ['code-01'], passes: 3 });
  expect(report.results[0].attempts).toHaveLength(1);
  expect(report.results[0].attempts[0].status).toBe('blocked');
  expect(report.summary.blocked).toBe(1);
  expect(report.summary.passK).toBe(0);
});

test('Eval rejects invalid pass counts and pass-plus-retry mixes', async () => {
  await expect(
    runEvalSuite({ ...opts(adapter(async () => pass())), taskIds: ['code-01'], passes: 2 as 3 }),
  ).rejects.toThrow();
  await expect(
    runEvalSuite({
      ...opts(adapter(async () => pass())),
      taskIds: ['code-01'],
      passes: 3,
      retries: 1,
    }),
  ).rejects.toThrow();
  // 不传 retries 时 pass 模式默认不重试，能正常跑。
  const config = opts(adapter(async () => pass()));
  const report = await runEvalSuite({ ...config, taskIds: ['code-01'], passes: 3 });
  expect(report.results[0].attempts).toHaveLength(3);
});

test('Eval token totals sum per field and stay unknown when any attempt is unknown', () => {
  const r = result('code-01', ['passed', 'passed', 'passed']);
  r.attempts[0].promptTokens = 100;
  r.attempts[1].promptTokens = 200;
  r.attempts[2].promptTokens = null;
  r.attempts[0].completionTokens = 10;
  r.attempts[1].completionTokens = 20;
  r.attempts[2].completionTokens = 30;
  r.attempts[0].totalTokens = 110;
  r.attempts[1].totalTokens = 220;
  r.attempts[2].totalTokens = 330;
  const s = summarizeEval([r], 3);
  expect(s.promptTokens).toBeNull();
  expect(s.unknownPromptTokenAttempts).toBe(1);
  expect(s.completionTokens).toBe(60);
  expect(s.totalTokens).toBe(660);
  const ok = summarizeEval([result('code-01', ['passed', 'passed', 'passed'])], 3);
  expect(ok.promptTokens).toBe(300);
  expect(ok.completionTokens).toBe(300);
  expect(ok.totalTokens).toBe(600);
  expect(ok.unknownPromptTokenAttempts).toBe(0);
});

test('Eval pareto report has the fixed cost-quality format and never fills unknowns with zero', () => {
  const table = renderEvalPareto(fakeReport({ passes: 3 }));
  expect(table).toContain('首轮通过率');
  expect(table).toContain('pass^3 通过率');
  expect(table).toContain('模型调用次数');
  expect(table).toContain('Token（prompt / completion / 合计）');
  expect(table).toContain('费用');
  expect(table).toContain('人工介入次数');
  expect(table).toContain('300 / 300 / 600');
  const unknown = fakeReport({ passes: 3 });
  unknown.results[0].attempts[0].promptTokens = null;
  unknown.summary = summarizeEval(unknown.results, 3);
  const table2 = renderEvalPareto(unknown);
  expect(table2).toContain('未知（1 项未知）');
  expect(paretoFilename('docs/eval-results/r1.json')).toBe(
    'docs/eval-results/r1-pareto.md',
  );
});

test('Eval changelog entry carries pass^3 and refuses unfinished or duplicate reports', () => {
  const entry = buildEvalChangelogEntry(fakeReport({ passes: 3 }), 'docs/eval-results/r1.json');
  expect(entry).toContain('pass^3 1/1');
  expect(entry).toContain('费用 $0');
  expect(entry).toContain('人工介入 0 次');
  expect(entry).toContain('报告 eval-test-report（docs/eval-results/r1.json）');
  const unfinished = fakeReport({ passes: 3 });
  unfinished.finishedAt = null;
  expect(() => buildEvalChangelogEntry(unfinished)).toThrow();
  const changelog = join(tmp(), 'CHANGELOG.md');
  writeFileSync(
    changelog,
    '# 更新日志\n\n## 未发布\n\n- 旧条目\n',
  );
  const written = appendEvalChangelogEntry(changelog, fakeReport({ passes: 3 }), 'docs/eval-results/r1.json');
  const text = readFileSync(changelog, 'utf8');
  expect(text).toContain(written);
  expect(text.indexOf(written)).toBeGreaterThan(text.indexOf('## 未发布'));
  expect(() =>
    appendEvalChangelogEntry(changelog, fakeReport({ passes: 3 }), 'docs/eval-results/r1.json'),
  ).toThrow();
  const noSection = join(tmp(), 'CHANGELOG.md');
  writeFileSync(noSection, '# 更新日志\n');
  expect(() =>
    appendEvalChangelogEntry(noSection, fakeReport({ passes: 3 })),
  ).toThrow();
});

test('Eval release gate only passes a fresh pass^3 all-pass report with a pareto table', () => {
  const dir = tmp();
  const good = fakeReport({ passes: 3, sourceRevision: 'head-abc' });
  writeFileSync(join(dir, 'r1.json'), JSON.stringify(good));
  writeFileSync(join(dir, 'r1-pareto.md'), renderEvalPareto(good));
  const ok = findReleaseEvalReport(dir, 'head-abc');
  expect(ok.ok).toBe(true);
  expect(ok.reportId).toBe('eval-test-report');
  // 代码改过：同一份报告不再新鲜。
  expect(findReleaseEvalReport(dir, 'head-def').ok).toBe(false);
  // 缺成本－质量表：全过报告也不放行。
  rmSync(join(dir, 'r1-pareto.md'));
  expect(findReleaseEvalReport(dir, 'head-abc').ok).toBe(false);
  writeFileSync(join(dir, 'r1-pareto.md'), renderEvalPareto(good));
  // 没全过：更新的一份 pass^3 报告里有一题抖动。
  const flaky = fakeReport({
    passes: 3,
    results: [result('code-01', ['passed', 'failed', 'passed'])],
    createdAt: '2026-12-01T11:00:00.000Z',
    finishedAt: '2026-12-01T11:05:00.000Z',
  });
  writeFileSync(join(dir, 'r2.json'), JSON.stringify(flaky));
  writeFileSync(join(dir, 'r2-pareto.md'), renderEvalPareto(flaky));
  expect(findReleaseEvalReport(dir, 'head-abc').ok).toBe(false);
  // 没有 pass^3 报告的目录不放行。
  const empty = tmp();
  writeFileSync(join(empty, 'r1.json'), JSON.stringify(fakeReport({ passes: 1 })));
  expect(findReleaseEvalReport(empty, 'head-abc').ok).toBe(false);
  expect(findReleaseEvalReport(join(tmp(), 'no-such-dir'), 'head-abc').ok).toBe(false);
});

test('Eval scorecard carries the pass^3 line only in pass mode', () => {
  const card = scenarioScorecard(fakeReport({ passes: 3 }));
  expect(card.overall.passK).toEqual({ passes: 3, passed: 1, total: 1, rate: 1 });
  const single = scenarioScorecard(fakeReport({ passes: 1 }));
  expect(single.overall.passK).toBeUndefined();
});

// --- 超预算停止演练（回归项）：假 provider、flash 峰值价、上限 $0.0001 ---
class ScriptProvider {
  name = 'fake';
  model = 'test-only';
  baseUrl = 'https://fake.invalid';
  index = 0;
  constructor(private replies: Record<string, unknown>[]) {}
  hasCredentials() {
    return true;
  }
  redact(s: string) {
    return s;
  }
  async listModels() {
    return ['test-only'];
  }
  async chat() {
    return this.replies[Math.min(this.index++, this.replies.length - 1)];
  }
}
function textReply() {
  return {
    usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    choices: [{ message: { content: '已完成', tool_calls: [] } }],
  };
}
async function liveMock(
  taskId: string,
  replies: Record<string, unknown>[],
  conditions: Partial<typeof DEFAULT_EVAL_CONDITIONS> = {},
) {
  const task = EVAL_TASKS.find((t) => t.id === taskId)!,
    base = tmp(),
    workdir = join(base, 'workspace'),
    home = join(base, 'home');
  mkdirSync(workdir);
  mkdirSync(home);
  for (const [p, v] of Object.entries(task.fixture)) {
    mkdirSync(join(workdir, p, '..'), { recursive: true });
    writeFileSync(join(workdir, p), v);
  }
  return executeLiveEvalTask(
    task,
    { ...DEFAULT_EVAL_CONDITIONS, ...conditions },
    { workdir, home },
    new ScriptProvider(replies),
  );
}

test('Eval over-budget stop drill: $0.0001 cap makes zero model calls', async () => {
  // 用 research 题而不是 code 题：演练测的是超预算停止（与题型无关），
  // code 题的验收要跑 node（src/eval/live.ts 里 findExecutable('node')，
  // cleanEvalEnv 不带 PATH，Windows 上找不到），而 live 评测的 code 题
  // 本来就是 Linux-only（preflight 有 live-eval-linux-only 一档）。
  const out = await liveMock('research-01', [textReply()], {
    provider: 'deepseek',
    model: 'deepseek-flash',
    inputPer1M: 0.3,
    outputPer1M: 1.2,
    maxCostUsd: 0.0001,
  });
  expect(out.modelCalls).toBe(0);
  expect(out.status).toBe('failed');
}, 30000);

// --- CLI 接线：--passes 校验与重跑混用（只做参数校验，不跑真评测） ---
const repoRoot = resolve(import.meta.dir, '../..');
function runEvalCli(...cliArgs: string[]) {
  return spawnSync('bun', ['scripts/eval.ts', ...cliArgs], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 60000,
  });
}

test('Eval CLI rejects invalid --passes and pass-plus-retry mixes', () => {
  const bad = runEvalCli('run', '--out', join(tmp(), 'r.json'), '--passes', '2');
  expect(bad.status).toBe(2);
  expect(bad.stderr).toContain('--passes 须是 1 或 3');
  const mixed = runEvalCli(
    'run',
    '--out',
    join(tmp(), 'r.json'),
    '--passes',
    '3',
    '--retries',
    '1',
  );
  expect(mixed.status).toBe(2);
  expect(mixed.stderr).toContain('pass 模式下重试须为 0');
  const rerun = runEvalCli(
    'rerun',
    '--from',
    join(tmp(), 'r.json'),
    '--out',
    join(tmp(), 'r2.json'),
    '--passes',
    '3',
  );
  expect(rerun.status).toBe(2);
  expect(rerun.stderr).toContain('重跑不支持 --passes');
});

test('Eval CLI scripted run writes a pareto table next to the report', () => {
  const out = join(tmp(), 'scripted.json');
  const res = runEvalCli('scripted', '--out', out);
  expect(res.status).toBe(0);
  expect(existsSync(out)).toBe(true);
  const mdPath = paretoFilename(out);
  expect(existsSync(mdPath)).toBe(true);
  expect(readFileSync(mdPath, 'utf8')).toContain('成本－质量报告');
  expect(res.stderr).toContain('成本－质量表已写');
});
