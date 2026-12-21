// src/optimizer.ts — G-4 带人批的自优化环（缺口 43 第一批）。
//
//   proposer 只起草改指令建议（从回归用例的失败种类套模板，或人工手写），
//   须人批（approve）才生效；apply 改文件；verify 跑三数据集对应的测试，
//   只有 holdout 也通过才放行（released）；验证不过自动回滚、状态标 failed。
//
// 硬边界（诚实口径）：
//   - proposer 是确定性的模板起草，不调模型、不花 token、不自动改代码；
//   - 人批是硬门：draft 不能 apply，apply 过的才能 verify；
//   - 回滚是确定的文本还原（oldText ↔ newText 互换 / 追加的尾巴整段去掉），
//     文件中途被别人改动、还原对不上时不硬写、标 failed 等人工处理；
//   - 目标文件只限工作目录下的 .md 指令文档，不碰 MEMORY.md、不碰 .nyra/、不越界；
//   - 循环有硬上限：maxIterations（默认 3）、maxMinutes（默认 60）；
//   - 提议只记元数据与文本替换对，不调模型、不自动重跑、不自动改代码——
//     唯一的自动动作是 verify 失败后的回滚。
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { renameRetrySync, renameRetryAsync } from "./leafLock.ts";
import { copyCorruptIfUnchangedAsync, copyCorruptIfUnchangedSync, fileFingerprintAsync, fileFingerprintSync } from "./corruptBackup.ts";
import {
  lstat as lstatAsync, mkdir as mkdirAsync,
  open as openAsync, readFile as readFileAsync, rm as rmAsync, stat as statAsync, writeFile as writeFileAsync,
} from "node:fs/promises";
import { dirname, join, resolve, relative, basename, sep } from "node:path";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { resolveHome } from "./config.ts";
import { buildChildEnv } from "./childEnv.ts";
import { RunStore } from "./runs.ts";
import { loadRegressionStore, loadRegressionStoreAsync, type RegressionKind, type RegressionStore } from "./regression.ts";
import { appendGovernanceAudit, appendGovernanceAuditAsync } from "./governance.ts";
import { recordArmRewardAsync } from "./optimizerArms.ts";
// 第 96 批：审计与 UCB 臂账本 Async 双生迁回 governance.ts /
// optimizerArms.ts 叶模块单一实现；此处 re-export 保持 optimizer
// 对外 API 不变（判定口径不变，同步版在原模块标 @deprecated）。
export { appendGovernanceAuditAsync, recordArmRewardAsync };
export { ensureArmAsync, loadArmsLedgerAsync, recordLoopRunAsync } from "./optimizerArms.ts";
import { killProcessTree, killProcessTreeEscalating, registerTrackedProcessTree, treeSpawnOptions } from "./procTree.ts";

export class OptimizerError extends Error {}

const STORE_FILE = "optimization-proposals.json";

export type ProposalStatus = "draft" | "approved" | "rejected" | "applied" | "released" | "failed";
export type ProposalSourceKind = "regression-case" | "manual" | "eval-report";

export interface ProposalDatasets {
  train: string[];
  validation: string[];
  holdout: string[];
}

export interface ProposalTests {
  train: string[];
  validation: string[];
  holdout: string[];
}

export interface ProposalHistoryEntry {
  at: string;
  action: string;
  by: string;
  note: string;
}

export interface OptimizationProposal {
  id: string;
  source: { kind: ProposalSourceKind; ref: string };
  /** G-P1-29：所属 UCB 臂（评测失败簇键，如 code:artifact-json），无则不填。 */
  armKey?: string | undefined;
  target: string;
  oldText: string;
  newText: string;
  rationale: string;
  /** apply 时实际追加的尾巴（oldText 为空时）；回滚时原样去掉。null 表示替换式改动。 */
  appliedSuffix: string | null;
  datasets: ProposalDatasets;
  tests: ProposalTests;
  status: ProposalStatus;
  caps: { maxIterations: number; maxCostUsd: number | null; maxMinutes: number };
  iterations: number;
  costUsd: number;
  history: ProposalHistoryEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface ProposalStore {
  version: 1;
  proposals: OptimizationProposal[];
}

/** verify 的测试运行器：默认走本机 bun test；测试里可注入假 runner。 */
export interface VerifyRunner {
  (files: string[], timeoutMs: number, workdir: string): Promise<{ ok: boolean; output: string }>;
}

function nowIso(): string {
  return new Date().toISOString().replace(/\+00:00$/, "Z");
}

function newProposalId(): string {
  return `op_${randomBytes(6).toString("hex")}`;
}

function backupCorrupt(path: string, fp: string): void {
  try {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    copyCorruptIfUnchangedSync(path, `${path}.corrupt-${stamp}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp);
  } catch { /* ignore */ }
}

function saveJsonAtomic(home: string, file: string, data: unknown): void {
  const path = join(resolveHome(home), file);
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) {
    throw new OptimizerError(`${file} 不能是符号链接`);
  }
  const tmp = join(dirname(path), `.${file}-${process.pid}-${randomBytes(4).toString("hex")}`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(data, null, 2) + "\n", null, "utf-8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameRetrySync(tmp, path);
}

/** 提案账本整表校验（第 94 批抽出，同步/async 双生共用判定核心）：
 * 版本须为 1 且 proposals 须为数组，口径逐字不变。 */
function isProposalStore(raw: unknown): raw is ProposalStore {
  return !!raw && typeof raw === "object" && (raw as ProposalStore).version === 1 &&
    Array.isArray((raw as ProposalStore).proposals);
}

/**
 * 读提案账本整表；不存在返回空账，符号链接拒绝，损坏/格式无效先备份
 * 再抛错（不静默重建）。
 * @deprecated 第 94 批登记：async 路径改用 loadProposalStoreAsync；
 * 同步版保留兼容。
 */
export function loadProposalStore(home: string): ProposalStore {
  const path = join(resolveHome(home), STORE_FILE);
  if (!existsSync(path)) return { version: 1, proposals: [] };
  if (lstatSync(path).isSymbolicLink()) throw new OptimizerError(`${STORE_FILE} 不能是符号链接`);
  let raw: unknown;
  const fp = fileFingerprintSync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    backupCorrupt(path, fp);
    throw new OptimizerError(`${STORE_FILE} 损坏，已备份，请检查后恢复`);
  }
  if (!isProposalStore(raw)) {
    backupCorrupt(path, fp);
    throw new OptimizerError(`${STORE_FILE} 格式无效，已备份`);
  }
  return raw;
}

/** @deprecated 第 94 批登记：async 路径改用 saveProposalStoreAsync；
 * 同步版保留兼容。 */
function saveProposalStore(home: string, store: ProposalStore): void {
  saveJsonAtomic(home, STORE_FILE, store);
}

// ---- 第 94 批：提案账本整表读写 async 双生（93 批登记残余收口）----
// 整表读写走 fs/promises 真 async IO；校验判定与同步版共用
// isProposalStore，文案/fail-closed 口径逐字一致（不存在回空账、
// 符号链接拒绝、损坏/格式无效先备份再抛错、原子写 0600）。同步面
// 保留兼容；edit/decide/apply/revert 等残余面第 95 批补 Async 双生。

async function backupCorruptAsync(path: string, fp: string): Promise<void> {
  try {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    await copyCorruptIfUnchangedAsync(path, `${path}.corrupt-${stamp}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp);
  } catch { /* ignore */ }
}

/** saveJsonAtomic 的 async 等价（第 94 批）：原子写 0600、符号链接拒绝口径一致。
 * 第 96 批：臂账本 Async 双生迁回 optimizerArms.ts 后，本函数只服务
 * 提案账本，错误类恒 OptimizerError（口径不变）。 */
async function saveJsonAtomicAsync(
  home: string, file: string, data: unknown,
): Promise<void> {
  const path = join(resolveHome(home), file);
  await mkdirAsync(dirname(path), { recursive: true });
  let symlinkError: Error | null = null;
  try {
    if ((await lstatAsync(path)).isSymbolicLink()) {
      symlinkError = new OptimizerError(`${file} 不能是符号链接`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
  }
  if (symlinkError) throw symlinkError;
  const tmp = join(dirname(path), `.${file}-${process.pid}-${randomBytes(4).toString("hex")}`);
  const fh = await openAsync(tmp, "w", 0o600);
  try {
    await fh.writeFile(JSON.stringify(data, null, 2) + "\n", "utf-8");
    await fh.sync();
  } finally {
    await fh.close();
  }
  try {
    await renameRetryAsync(tmp, path);
  } catch (err) {
    try { await rmAsync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

/** loadProposalStore 的 async 等价（第 94 批）：不存在返回空账；符号
 * 链接拒绝；损坏/格式无效先备份再抛错，文案与同步版逐字一致。 */
export async function loadProposalStoreAsync(home: string): Promise<ProposalStore> {
  const path = join(resolveHome(home), STORE_FILE);
  let st;
  try {
    st = await lstatAsync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { version: 1, proposals: [] };
    }
    throw err;
  }
  if (st.isSymbolicLink()) throw new OptimizerError(`${STORE_FILE} 不能是符号链接`);
  let raw: unknown;
  const fp = await fileFingerprintAsync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(await readFileAsync(path, "utf-8"));
  } catch {
    await backupCorruptAsync(path, fp);
    throw new OptimizerError(`${STORE_FILE} 损坏，已备份，请检查后恢复`);
  }
  if (!isProposalStore(raw)) {
    await backupCorruptAsync(path, fp);
    throw new OptimizerError(`${STORE_FILE} 格式无效，已备份`);
  }
  return raw;
}

/** saveProposalStore 的 async 等价（第 94 批）：整表原子写 0600 口径同同步版。 */
async function saveProposalStoreAsync(home: string, store: ProposalStore): Promise<void> {
  await saveJsonAtomicAsync(home, STORE_FILE, store);
}

// ---- 第 96 批：UCB 臂账本与治理审计 Async 双生已迁回叶模块 ----
// 臂账本（loadArmsLedgerAsync/ensureArmAsync/recordArmRewardAsync/
// recordLoopRunAsync）迁回 optimizerArms.ts，审计
// （appendGovernanceAuditAsync）迁回 governance.ts；本文件顶部
// re-export 保持 API 不变，判定口径不变。

/** @deprecated 第 95 批登记：async 路径改用 mirrorEventAsync；同步版
 * 保留给同步双生（propose/decide/apply/revert 同步版）。 */
function mirrorEvent(home: string, runId: string | null, type: string, fields: Record<string, unknown>): void {
  if (!runId) return;
  for (const dir of ["tasks", "runs"]) {
    try {
      const store = new RunStore(join(home, dir));
      store.load(runId);
      store.appendEvent(runId, type, fields);
      return;
    } catch { /* 不在这个目录，换下一个 */ }
  }
}

/** mirrorEvent 的 async 等价（第 95 批）：运行事件镜像走 RunStore
 * async 面，目录探测顺序（tasks 优先）与吞错口径同同步版。 */
async function mirrorEventAsync(
  home: string, runId: string | null, type: string, fields: Record<string, unknown>,
): Promise<void> {
  if (!runId) return;
  for (const dir of ["tasks", "runs"]) {
    try {
      const store = new RunStore(join(home, dir));
      await store.loadAsync(runId);
      await store.appendEventAsync(runId, type, fields);
      return;
    } catch { /* 不在这个目录，换下一个 */ }
  }
}

/** @deprecated 第 95 批登记：async 路径改用 auditAsync；同步版保留给
 * 同步双生（propose/decide/apply 同步版）。 */
function audit(home: string, action: string, proposalId: string, extra: Record<string, unknown> = {}): void {
  appendGovernanceAudit(home, { action, proposal_id: proposalId, ...extra });
}

/** audit 的 async 等价（第 95 批）：治理审计走 appendGovernanceAuditAsync，
 * 字段组装口径同同步版。 */
async function auditAsync(
  home: string, action: string, proposalId: string, extra: Record<string, unknown> = {},
): Promise<void> {
  await appendGovernanceAuditAsync(home, { action, proposal_id: proposalId, ...extra });
}

/** 目标文件只限工作目录下的 .md 指令文档：相对路径、.md 结尾、不碰 MEMORY.md 与 .nyra/。 */
export function resolveTargetPath(workdir: string, target: string): string {
  const rel = (target ?? "").trim();
  if (!rel) throw new OptimizerError("提议须写目标文件（--target，例如 docs/AGENTS.md）");
  if (rel.startsWith("/") || /^[A-Za-z]:[\\/]/.test(rel)) throw new OptimizerError("目标文件须是工作目录下的相对路径");
  if (!rel.endsWith(".md")) throw new OptimizerError("目标文件只限 .md 指令文档");
  if (basename(rel) === "MEMORY.md") throw new OptimizerError("目标文件不能是 MEMORY.md");
  const resolved = resolve(workdir, rel);
  const relOut = relative(resolve(workdir), resolved);
  if (relOut.startsWith("..") || relOut.startsWith(sep) || relOut === "") {
    throw new OptimizerError("目标文件不能越出工作目录");
  }
  if (relOut.split(sep).includes(".nyra")) throw new OptimizerError("目标文件不能在 .nyra/ 里");
  return resolved;
}

function validateTestFiles(files: string[]): void {
  for (const f of files) {
    const rel = (f ?? "").trim();
    if (!rel.startsWith("tests/node/") || !rel.endsWith(".test.ts")) {
      throw new OptimizerError(`验证测试只限 tests/node/ 下的 .test.ts 文件：${f}`);
    }
    if (rel.includes("..")) throw new OptimizerError(`验证测试路径不能含 ..：${f}`);
  }
}

function validateCaseIds(home: string, ids: string[], preloaded?: RegressionStore): void {
  if (ids.length === 0) return;
  const store = preloaded ?? loadRegressionStore(home);
  const known = new Set(store.cases.map((c) => c.id));
  for (const id of ids) {
    if (!known.has(id)) throw new OptimizerError(`回归用例不存在：${id}`);
  }
}

/** 从回归用例的失败种类套模板，起草一条追加到指令文档末尾的教训。 */
export function draftFromRegressionCase(kind: RegressionKind, title: string): string {
  const t = (title ?? "").trim().slice(0, 100) || "未命名失败";
  switch (kind) {
    case "tool-failed":
      return `注意：工具“${t}”曾失败——调用前先校验输入与目标存在，重试上限 3 次，失败先记回归用例再换做法，不要静默重试。`;
    case "delegate-failed":
      return `注意：委派“${t}”曾失败——委派前先确认子 agent 的输入完整、超时与重试上限已设，失败时把失败步骤沉淀为回归用例。`;
    case "verdict-failed":
      return `注意：验收“${t}”曾不通过——改完先自查验收清单（草稿标未完成、界面改动附 before 对比），再提交验收。`;
    case "llm-failed":
      return `注意：模型调用“${t}”曾失败——先确认模型与用量（单次硬顶未触顶），失败重试上限 3 次，超了停下等用户。`;
    case "run-error":
      return `注意：运行“${t}”曾出错——跑之前先看上次的失败记录，同类错误不要换个说法再跑一遍。`;
  }
}

/** 按 id 取提议的判定核心（第 94 批抽出，同步/async 双生共用）。 */
function findProposal(store: ProposalStore, id: string): OptimizationProposal {
  const proposal = store.proposals.find((p) => p.id === id);
  if (!proposal) throw new OptimizerError(`找不到提议 ${id}`);
  return proposal;
}

/** 列表过滤/排序核心（第 94 批抽出，同步/async 双生共用）。 */
function filterProposals(
  store: ProposalStore,
  filter?: { status?: ProposalStatus },
): OptimizationProposal[] {
  return store.proposals
    .filter((p) => !filter?.status || p.status === filter.status)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** @deprecated 第 94 批登记：async 路径改用 getProposalAsync；同步版保留兼容。 */
export function getProposal(home: string, id: string): OptimizationProposal {
  return findProposal(loadProposalStore(home), id);
}

/** getProposal 的 async 等价（第 94 批）：账本走 loadProposalStoreAsync。 */
export async function getProposalAsync(home: string, id: string): Promise<OptimizationProposal> {
  return findProposal(await loadProposalStoreAsync(home), id);
}

/** @deprecated 第 94 批登记：async 路径改用 listProposalsAsync；同步版保留兼容。 */
export function listProposals(home: string, filter?: { status?: ProposalStatus }): OptimizationProposal[] {
  return filterProposals(loadProposalStore(home), filter);
}

/** listProposals 的 async 等价（第 94 批）：账本走 loadProposalStoreAsync，
 * 过滤/排序口径与同步版逐字一致。 */
export async function listProposalsAsync(
  home: string,
  filter?: { status?: ProposalStatus },
): Promise<OptimizationProposal[]> {
  return filterProposals(await loadProposalStoreAsync(home), filter);
}

export interface ProposeOptimizationOpts {
  target: string;
  oldText?: string | undefined;
  newText?: string | undefined;
  rationale?: string | undefined;
  fromRegression?: string | undefined;
  sourceKind?: "eval-report";
  sourceRef?: string;
  armKey?: string;
  trainCases?: string[];
  validationCases?: string[];
  holdoutCases?: string[];
  trainTests?: string[];
  validationTests?: string[];
  holdoutTests?: string[];
  maxIterations?: number | undefined;
  maxMinutes?: number | undefined;
  by?: string;
  runId?: string | null;
}

/**
 * 起草提议。
 * @deprecated 第 93 批登记、第 94 批补标：async 路径改用
 * proposeOptimizationAsync；同步版保留兼容。
 */
export function proposeOptimization(
  home: string,
  opts: ProposeOptimizationOpts,
): OptimizationProposal {
  const { proposal, source } = buildProposal(home, opts, undefined);
  const store = loadProposalStore(home);
  store.proposals.unshift(proposal);
  saveProposalStore(home, store);
  audit(home, "proposal_created", proposal.id, { source: source.kind });
  mirrorEvent(home, opts.runId ?? null, "proposal_created", { proposal_id: proposal.id, source: source.kind });
  return proposal;
}

/** proposeOptimization 的 async 等价（第 93 批回归账本 async 读、
 * 第 94 批提案账本整表读写 async）：回归账本走 loadRegressionStoreAsync
 * 真 async 读（只在给了用例 id/fromRegression 时读），提案账本走
 * loadProposalStoreAsync/saveProposalStoreAsync；校验/文案/fail-closed
 * 口径与同步版逐字一致。第 95 批审计 append 与事件镜像切 Async 双生。 */
export async function proposeOptimizationAsync(
  home: string,
  opts: ProposeOptimizationOpts,
): Promise<OptimizationProposal> {
  const needStore = Boolean(opts.fromRegression) ||
    (opts.trainCases?.length ?? 0) + (opts.validationCases?.length ?? 0) +
    (opts.holdoutCases?.length ?? 0) > 0;
  const preloaded = needStore ? await loadRegressionStoreAsync(home) : undefined;
  const { proposal, source } = buildProposal(home, opts, preloaded);
  const store = await loadProposalStoreAsync(home);
  store.proposals.unshift(proposal);
  await saveProposalStoreAsync(home, store);
  await auditAsync(home, "proposal_created", proposal.id, { source: source.kind });
  await mirrorEventAsync(home, opts.runId ?? null, "proposal_created", { proposal_id: proposal.id, source: source.kind });
  return proposal;
}

/** 起草校验/组装核心（第 94 批抽出，同步/async 双生共用）：只校验并
 * 组装提议对象，不读/写提案账本；落盘由双生各自走整表读写。 */
function buildProposal(
  home: string,
  opts: ProposeOptimizationOpts,
  preloadedRegression: RegressionStore | undefined,
): { proposal: OptimizationProposal; source: { kind: ProposalSourceKind; ref: string } } {
  const target = (opts.target ?? "").trim();
  if (!target) throw new OptimizerError("提议须写目标文件（--target）");
  const maxIterations = opts.maxIterations ?? 3;
  if (!Number.isInteger(maxIterations) || maxIterations < 1 || maxIterations > 10) {
    throw new OptimizerError("--max-iterations 必须是 1 到 10 的整数");
  }
  const maxMinutes = opts.maxMinutes ?? 60;
  if (!Number.isInteger(maxMinutes) || maxMinutes < 5 || maxMinutes > 600) {
    throw new OptimizerError("--max-minutes 必须是 5 到 600 的整数");
  }
  const trainTests = opts.trainTests ?? [];
  const validationTests = opts.validationTests ?? [];
  const holdoutTests = opts.holdoutTests ?? [];
  validateTestFiles([...trainTests, ...validationTests, ...holdoutTests]);
  const trainCases = opts.trainCases ?? [];
  const validationCases = opts.validationCases ?? [];
  const holdoutCases = opts.holdoutCases ?? [];
  validateCaseIds(home, [...trainCases, ...validationCases, ...holdoutCases], preloadedRegression);

  let source: { kind: ProposalSourceKind; ref: string };
  let oldText = (opts.oldText ?? "").trim();
  let newText = (opts.newText ?? "").trim();
  let rationale = (opts.rationale ?? "").trim();
  if (opts.fromRegression) {
    const store = preloadedRegression ?? loadRegressionStore(home);
    const c = store.cases.find((x) => x.id === opts.fromRegression);
    if (!c) throw new OptimizerError(`回归用例不存在：${opts.fromRegression}`);
    source = { kind: "regression-case", ref: c.id };
    if (!newText) newText = draftFromRegressionCase(c.kind, c.title);
    if (!rationale) rationale = `回归用例 ${c.id}（${c.kind}：${c.title}）的教训，起草为指令文档追加行。`;
    if (trainCases.length === 0) trainCases.push(c.id);
  } else if (opts.sourceKind === "eval-report") {
    source = { kind: "eval-report", ref: (opts.sourceRef ?? "").trim().slice(0, 200) };
    if (!newText) throw new OptimizerError("评测提议须写 --new-text（loop 自动起草时由模板生成）");
  } else {
    source = { kind: "manual", ref: "" };
    if (!newText) throw new OptimizerError("人工提议须写 --new-text（要换成的新文本；oldText 为空表示追加到文件末尾）");
  }
  if (!rationale) rationale = "人工提议（未写理由）";
  if (rationale.length > 500) throw new OptimizerError("理由过长（超过 500 字符）");
  const armKey = (opts.armKey ?? "").trim();
  if (armKey && (!/^[A-Za-z0-9_:.\-]+$/.test(armKey) || armKey.length > 120)) {
    throw new OptimizerError("armKey 格式不对（只限字母、数字与 _ : . -，不超过 120 字符）");
  }

  const proposal: OptimizationProposal = {
    id: newProposalId(),
    source,
    armKey: armKey || undefined,
    target,
    oldText,
    newText,
    rationale,
    appliedSuffix: null,
    datasets: { train: trainCases, validation: validationCases, holdout: holdoutCases },
    tests: { train: trainTests, validation: validationTests, holdout: holdoutTests },
    status: "draft",
    caps: { maxIterations, maxCostUsd: null, maxMinutes },
    iterations: 0,
    costUsd: 0,
    history: [{ at: nowIso(), action: "created", by: (opts.by ?? "cli").trim() || "cli", note: rationale.slice(0, 200) }],
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  return { proposal, source };
}

type EditProposalOpts = { oldText?: string | undefined; newText?: string | undefined; rationale?: string | undefined; by?: string };

/** edit 校验/修订核心（第 95 批抽出，同步/async 双生共用）：只改
 * 提议对象，不读/写账本；判定顺序与文案逐字不变。 */
function applyEditProposal(proposal: OptimizationProposal, id: string, opts: EditProposalOpts): void {
  if (proposal.status !== "draft" && proposal.status !== "failed") throw new OptimizerError(`提议 ${id} 已是 ${proposal.status}，不能再改（想改请重新起草）`);
  if (proposal.status === "failed") proposal.status = "draft";
  if (opts.oldText !== undefined) proposal.oldText = opts.oldText.trim();
  if (opts.newText !== undefined) {
    if (!opts.newText.trim()) throw new OptimizerError("新文本不能为空");
    proposal.newText = opts.newText.trim();
  }
  if (opts.rationale !== undefined) {
    if (opts.rationale.trim().length > 500) throw new OptimizerError("理由过长（超过 500 字符）");
    proposal.rationale = opts.rationale.trim();
  }
  proposal.updatedAt = nowIso();
  proposal.history.push({ at: nowIso(), action: "edited", by: (opts.by ?? "cli").trim() || "cli", note: "人工修订提议文本" });
}

/** @deprecated 第 95 批登记：async 路径改用 editProposalAsync；同步版保留兼容。 */
export function editProposal(
  home: string,
  id: string,
  opts: EditProposalOpts,
): OptimizationProposal {
  const store = loadProposalStore(home);
  const proposal = findProposal(store, id);
  applyEditProposal(proposal, id, opts);
  saveProposalStore(home, store);
  return proposal;
}

/** editProposal 的 async 等价（第 95 批）：账本整表读写走 Async 双生，
 * 校验核共用，文案/fail-closed 口径与同步版逐字一致。 */
export async function editProposalAsync(
  home: string,
  id: string,
  opts: EditProposalOpts,
): Promise<OptimizationProposal> {
  const store = await loadProposalStoreAsync(home);
  const proposal = findProposal(store, id);
  applyEditProposal(proposal, id, opts);
  await saveProposalStoreAsync(home, store);
  return proposal;
}

/** decide 校验/落定核心（第 95 批抽出，同步/async 双生共用）：只改
 * 提议对象并返回落定人，不读/写账本；判定与文案逐字不变。 */
function applyDecideProposal(
  proposal: OptimizationProposal,
  id: string,
  decision: "approved" | "rejected",
  by: string,
  opts?: { note?: string | undefined; runId?: string | null },
): string {
  if (proposal.status !== "draft") throw new OptimizerError(`提议 ${id} 已是 ${proposal.status}，不能再定`);
  proposal.status = decision;
  proposal.updatedAt = nowIso();
  proposal.history.push({ at: nowIso(), action: decision, by: (by ?? "cli").trim() || "cli", note: (opts?.note ?? "").trim().slice(0, 200) });
  return proposal.history[proposal.history.length - 1]!.by;
}

/** @deprecated 第 95 批登记：async 路径改用 decideProposalAsync；同步版保留兼容。 */
export function decideProposal(
  home: string,
  id: string,
  decision: "approved" | "rejected",
  by: string,
  opts?: { note?: string | undefined; runId?: string | null },
): OptimizationProposal {
  const store = loadProposalStore(home);
  const proposal = findProposal(store, id);
  const decidedBy = applyDecideProposal(proposal, id, decision, by, opts);
  saveProposalStore(home, store);
  audit(home, "proposal_decided", id, { decision, by: decidedBy });
  mirrorEvent(home, opts?.runId ?? null, "proposal_decided", { proposal_id: id, decision });
  return proposal;
}

/** decideProposal 的 async 等价（第 95 批）：账本整表读写、审计与
 * 事件镜像走 Async 双生，校验核共用，文案与同步版逐字一致。 */
export async function decideProposalAsync(
  home: string,
  id: string,
  decision: "approved" | "rejected",
  by: string,
  opts?: { note?: string | undefined; runId?: string | null },
): Promise<OptimizationProposal> {
  const store = await loadProposalStoreAsync(home);
  const proposal = findProposal(store, id);
  const decidedBy = applyDecideProposal(proposal, id, decision, by, opts);
  await saveProposalStoreAsync(home, store);
  await auditAsync(home, "proposal_decided", id, { decision, by: decidedBy });
  await mirrorEventAsync(home, opts?.runId ?? null, "proposal_decided", { proposal_id: id, decision });
  return proposal;
}

// ---------------------------------------------------------------------------
// apply / verify / revert
// ---------------------------------------------------------------------------

function writeFileKeepMode(path: string, content: string): void {
  writeFileSync(path, content, "utf-8");
}

/** writeFileKeepMode 的 async 等价（第 95 批）：整写目标文件，
 * 已存在文件权限保留口径同同步版。 */
async function writeFileKeepModeAsync(path: string, content: string): Promise<void> {
  await writeFileAsync(path, content, "utf-8");
}

/** apply 前置校验核（第 95 批抽出，同步/async 双生共用）。 */
function assertApplyable(proposal: OptimizationProposal, id: string): void {
  if (proposal.status !== "approved") throw new OptimizerError(`提议 ${id} 是 ${proposal.status}，须先人批（approve）才能改文件`);
  if (proposal.iterations >= proposal.caps.maxIterations) {
    throw new OptimizerError(`提议 ${id} 已达循环上限（${proposal.caps.maxIterations} 次），不能再改`);
  }
}

/** apply 文本变换核（第 95 批抽出，同步/async 双生共用）：追加记
 * appliedSuffix、替换须 oldText 恰好出现一次，文案逐字不变。 */
function computeApply(
  content: string, proposal: OptimizationProposal,
): { next: string; appliedSuffix: string | null } {
  if (!proposal.oldText) {
    const suffix = (content.endsWith("\n") || content.length === 0 ? "" : "\n") + proposal.newText + "\n";
    return { next: content + suffix, appliedSuffix: suffix };
  }
  const parts = content.split(proposal.oldText);
  if (parts.length - 1 !== 1) {
    throw new OptimizerError(`目标文件里 oldText 出现 ${parts.length - 1} 次（须恰好 1 次），拒绝改文件`);
  }
  return { next: content.replace(proposal.oldText, proposal.newText), appliedSuffix: null };
}

/** apply 落定核（第 95 批抽出，同步/async 双生共用）：目标文件已写
 * 完后回填提议状态/历史，口径逐字不变。 */
function markApplied(
  proposal: OptimizationProposal, appliedSuffix: string | null,
  opts?: { by?: string; runId?: string | null },
): void {
  proposal.appliedSuffix = appliedSuffix;
  proposal.iterations += 1;
  proposal.status = "applied";
  proposal.updatedAt = nowIso();
  proposal.history.push({ at: nowIso(), action: "applied", by: (opts?.by ?? "cli").trim() || "cli", note: `第 ${proposal.iterations} 次改动，目标 ${proposal.target}` });
}

/**
 * 把提议的改动写进目标文件（须先人批）。
 *   - oldText 为空 → 把 newText 追加到文件末尾；
 *   - oldText 非空 → 必须在文件里恰好出现一次，替换成 newText。
 * 追加时记下 appliedSuffix，供回滚时原样去掉。
 * @deprecated 第 95 批登记：async 路径改用 applyProposalAsync；同步版保留兼容。
 */
export function applyProposal(home: string, id: string, workdir: string, opts?: { by?: string; runId?: string | null }): OptimizationProposal {
  const store = loadProposalStore(home);
  const proposal = findProposal(store, id);
  assertApplyable(proposal, id);
  const path = resolveTargetPath(workdir, proposal.target);
  if (!existsSync(path)) throw new OptimizerError(`目标文件不存在：${proposal.target}`);
  const { next, appliedSuffix } = computeApply(readFileSync(path, "utf-8"), proposal);
  writeFileKeepMode(path, next);
  markApplied(proposal, appliedSuffix, opts);
  saveProposalStore(home, store);
  audit(home, "proposal_applied", id, { target: proposal.target, iteration: proposal.iterations });
  mirrorEvent(home, opts?.runId ?? null, "proposal_applied", { proposal_id: id, target: proposal.target });
  return proposal;
}

/** applyProposal 的 async 等价（第 95 批）：账本整表读写、目标文件
 * 读写、审计与事件镜像走 Async 双生；校验核共用，目标不存在/
 * oldText 次数文案与同步版逐字一致。目标存在性走 stat（跟随符号
 * 链接，同 existsSync 口径），读失败原样抛（同同步版）。 */
export async function applyProposalAsync(
  home: string, id: string, workdir: string, opts?: { by?: string; runId?: string | null },
): Promise<OptimizationProposal> {
  const store = await loadProposalStoreAsync(home);
  const proposal = findProposal(store, id);
  assertApplyable(proposal, id);
  const path = resolveTargetPath(workdir, proposal.target);
  try {
    await statAsync(path);
  } catch {
    throw new OptimizerError(`目标文件不存在：${proposal.target}`);
  }
  const { next, appliedSuffix } = computeApply(await readFileAsync(path, "utf-8"), proposal);
  await writeFileKeepModeAsync(path, next);
  markApplied(proposal, appliedSuffix, opts);
  await saveProposalStoreAsync(home, store);
  await auditAsync(home, "proposal_applied", id, { target: proposal.target, iteration: proposal.iterations });
  await mirrorEventAsync(home, opts?.runId ?? null, "proposal_applied", { proposal_id: id, target: proposal.target });
  return proposal;
}

/** 回滚文本变换核（第 95 批抽出，同步/async 双生共用）：确定性
 * 文本还原，对不上不硬写，reason 文案逐字不变。 */
function computeRevert(
  content: string, proposal: OptimizationProposal,
): { ok: boolean; reason: string; next: string | null } {
  if (proposal.appliedSuffix !== null) {
    if (!content.endsWith(proposal.appliedSuffix)) {
      return { ok: false, reason: "目标文件末尾已不是提议追加的内容（可能被改动过），拒绝回滚", next: null };
    }
    return { ok: true, reason: "", next: content.slice(0, content.length - proposal.appliedSuffix.length) };
  }
  if (proposal.oldText) {
    const parts = content.split(proposal.newText);
    if (parts.length - 1 !== 1) {
      return { ok: false, reason: `目标文件里 newText 出现 ${parts.length - 1} 次（须恰好 1 次），拒绝回滚`, next: null };
    }
    return { ok: true, reason: "", next: content.replace(proposal.newText, proposal.oldText) };
  }
  return { ok: false, reason: "无法确定回滚方式（既无追加尾巴也无 oldText）", next: null };
}

/** 把一次已应用的改动还原（确定性文本还原，不硬写）。
 * @deprecated 第 95 批登记：async 路径改用 revertChangeAsync；同步版
 * 保留给 revertProposal 同步版。 */
function revertChange(workdir: string, proposal: OptimizationProposal): { ok: boolean; reason: string } {
  const path = resolveTargetPath(workdir, proposal.target);
  if (!existsSync(path)) return { ok: false, reason: `目标文件不存在：${proposal.target}` };
  const { ok, reason, next } = computeRevert(readFileSync(path, "utf-8"), proposal);
  if (!ok || next === null) return { ok: false, reason };
  writeFileKeepMode(path, next);
  return { ok: true, reason: "" };
}

/** revertChange 的 async 等价（第 95 批）：目标文件读写走 Async 面，
 * 变换核共用；目标不存在（stat 跟随符号链接，同 existsSync 口径）
 * 与拒绝回滚 reason 文案与同步版逐字一致，读失败原样抛。 */
async function revertChangeAsync(
  workdir: string, proposal: OptimizationProposal,
): Promise<{ ok: boolean; reason: string }> {
  const path = resolveTargetPath(workdir, proposal.target);
  try {
    await statAsync(path);
  } catch {
    return { ok: false, reason: `目标文件不存在：${proposal.target}` };
  }
  const { ok, reason, next } = computeRevert(await readFileAsync(path, "utf-8"), proposal);
  if (!ok || next === null) return { ok: false, reason };
  await writeFileKeepModeAsync(path, next);
  return { ok: true, reason: "" };
}

const VERIFY_MAX_BUFFER = 16 * 1024 * 1024;
const VERIFY_KILL_GRACE_MS = 1000;

/**
 * 第 70 批：optimizer 验证由 spawnSync 改 async spawn + 进程组杀树。
 * 此前超时只杀直接子进程 bun，测试起的孙进程成孤儿，且最长同步阻塞
 * 事件循环 600 分钟×2。旧语义逐项对齐：空 files 跳过、执行前复验、
 * stdout/stderr 分开捕获后以单个换行连接取尾 4000 字符、单流 16MB
 * 超限 ok:false 且无超时前缀、信号死亡/启动失败 ok:false 不透出启动
 * 文案、stdin 立即 EOF、timeoutMs<=0 不设超时。超时/超限传裸 pid
 * 升级杀，防 bun 先退取消宽限放走忽略 TERM 的孙进程；杀后硬截止断
 * 管道，不无限等占管道者。spawn 后登记信号转发；库直调且宿主未装
 * 转发器时，父进程被信号杀仍可能留组（cli 入口已装，见 governance）。
 */
export async function defaultVerifyRunner(
  files: string[],
  timeoutMs: number,
  workdir: string,
): Promise<{ ok: boolean; output: string }> {
  if (files.length === 0) return { ok: true, output: "（无测试文件，跳过）" };
  // 第 49 批：执行前复验（账本里的 tests 可被改成 --preload=… 之类
  // bun 选项，建提议时的校验挡不住）；-- 再隔一层，文件只当路径。
  validateTestFiles(files);
  return await new Promise((resolvePromise) => {
    let child: ReturnType<typeof spawn>;
    try {
      // env 白名单 + 输出上限：验证测试是任意代码执行面，密钥不进
      // 测试进程；maxBuffer 语义由下面单流字节计数复刻。
      child = spawn("bun", ["test", "--", ...files], {
        cwd: workdir,
        env: buildChildEnv(),
        windowsHide: true,
        ...treeSpawnOptions(),
      });
    } catch {
      resolvePromise({ ok: false, output: "\n" });
      return;
    }
    registerTrackedProcessTree(child, "optimizer-verify");
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let timedOut = false;
    let overflow = false;
    let spawnFailed = false;
    let settled = false;
    let hardTimer: ReturnType<typeof setTimeout> | null = null;
    let killDeadline = 0;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    const captured = (): string =>
      [Buffer.concat(outChunks).toString("utf-8"), Buffer.concat(errChunks).toString("utf-8")]
        .join("\n")
        .slice(-4000);
    const groupAlive = (): boolean => {
      if (process.platform === "win32" || typeof child.pid !== "number") return true;
      try {
        process.kill(-child.pid, 0);
        return true;
      } catch (err) {
        return (err as NodeJS.ErrnoException).code === "EPERM";
      }
    };
    const finish = (status: number | null, force = false): void => {
      if (settled) return;
      // 直接子进程可能在宽限内先退、close 先到，但忽略 TERM 且重定向
      // stdio 的孙进程仍在组里。此时不能提前返回：等宽限到点补 SIGKILL
      // 整组后再收尾，否则调用方随即退出会把孙进程留成孤儿。组已空则
      // 立即收尾，不白等宽限。
      if (!force && (timedOut || overflow) && killDeadline > Date.now() && groupAlive()) {
        if (!graceTimer) {
          graceTimer = setTimeout(() => {
            if (typeof child.pid === "number") killProcessTree(child.pid, "SIGKILL");
            finish(status, true);
          }, Math.max(0, killDeadline - Date.now()));
        }
        return;
      }
      settled = true;
      if (timer) clearTimeout(timer);
      if (hardTimer) clearTimeout(hardTimer);
      if (graceTimer) clearTimeout(graceTimer);
      const output = captured();
      if (timedOut) {
        resolvePromise({ ok: false, output: `验证超时（${timeoutMs / 1000} 秒）\n${output}` });
      } else {
        resolvePromise({ ok: !overflow && !spawnFailed && status === 0, output });
      }
    };
    const killTree = (): void => {
      killDeadline = Date.now() + VERIFY_KILL_GRACE_MS;
      if (typeof child.pid === "number") killProcessTreeEscalating(child.pid, VERIFY_KILL_GRACE_MS);
      else killProcessTreeEscalating(child, VERIFY_KILL_GRACE_MS);
    };
    const armHardDeadline = (): void => {
      if (hardTimer || settled) return;
      hardTimer = setTimeout(() => {
        try { child.stdout?.destroy(); } catch { /* 管道已断 */ }
        try { child.stderr?.destroy(); } catch { /* 管道已断 */ }
        if (typeof child.pid === "number") killProcessTree(child.pid, "SIGKILL");
        finish(null);
      }, VERIFY_KILL_GRACE_MS + 1000);
    };
    const timer: ReturnType<typeof setTimeout> | undefined =
      timeoutMs > 0
        ? setTimeout(() => {
            if (settled || overflow) return;
            timedOut = true;
            killTree();
            armHardDeadline();
          }, timeoutMs)
        : undefined;
    const onData = (chunks: Buffer[], isErr: boolean) => (chunk: Buffer): void => {
      if (isErr) errBytes += chunk.length;
      else outBytes += chunk.length;
      const total = isErr ? errBytes : outBytes;
      if (total <= VERIFY_MAX_BUFFER) {
        chunks.push(chunk);
        return;
      }
      const prev = total - chunk.length;
      if (prev < VERIFY_MAX_BUFFER) chunks.push(chunk.subarray(0, VERIFY_MAX_BUFFER - prev));
      if (!overflow && !timedOut && !settled) {
        overflow = true;
        killTree();
        armHardDeadline();
      }
    };
    child.stdout?.on("data", onData(outChunks, false));
    child.stderr?.on("data", onData(errChunks, true));
    child.stdin?.on("error", () => { /* 子进程先退时 EPIPE 不算失败 */ });
    child.stdin?.end();
    child.on("error", () => {
      spawnFailed = true;
      armHardDeadline();
    });
    child.on("close", (code) => finish(code));
  });
}

export interface VerifyOutcome {
  proposal: OptimizationProposal;
  validation: { ran: boolean; ok: boolean; output: string };
  holdout: { ran: boolean; ok: boolean; output: string };
  reverted: boolean;
  revertError: string | null;
}

/**
 * 验证已应用的提议：先跑 validation 测试，再跑 holdout 测试。
 *   - 两者都过 → released（放行）；
 *   - 任一不过 → 自动回滚文件，状态标 failed（回滚失败也标 failed，等人工处理）。
 */
const verifyingProposals = new Set<string>();

export async function verifyProposal(
  home: string,
  id: string,
  workdir: string,
  opts?: { runner?: VerifyRunner; by?: string; runId?: string | null },
): Promise<VerifyOutcome> {
  // async 后同进程可交错：同提议重入会双跑测试、双回滚、双回填奖励。
  // 同步版不可能发生的新面当场关上；不同提议/跨进程竞态仍是既有边界。
  const key = `${resolveHome(home)}\0${id}`;
  if (verifyingProposals.has(key)) throw new OptimizerError(`提议 ${id} 正在验证，不能重复验证`);
  verifyingProposals.add(key);
  try {
    return await verifyProposalInner(home, id, workdir, opts);
  } finally {
    verifyingProposals.delete(key);
  }
}

async function verifyProposalInner(
  home: string,
  id: string,
  workdir: string,
  opts?: { runner?: VerifyRunner; by?: string; runId?: string | null },
): Promise<VerifyOutcome> {
  // 第 94 批：verify 本就是 async 面，提案账本整表读写切 Async 双生；
  // 第 95 批目标文件回滚、审计 append、事件镜像与臂奖励回填切 Async 双生。
  const store = await loadProposalStoreAsync(home);
  const proposal = findProposal(store, id);
  if (proposal.status !== "applied") throw new OptimizerError(`提议 ${id} 是 ${proposal.status}，只有 applied 的提议才能验证`);
  const runner = opts?.runner ?? defaultVerifyRunner;
  const timeoutMs = proposal.caps.maxMinutes * 60 * 1000;
  const validation = { ran: proposal.tests.validation.length > 0, ok: true, output: "" };
  if (validation.ran) {
    const r = await runner(proposal.tests.validation, timeoutMs, workdir);
    validation.ok = r.ok;
    validation.output = r.output;
  }
  let holdout = { ran: false, ok: true, output: "" };
  if (validation.ok) {
    holdout = { ran: proposal.tests.holdout.length > 0, ok: true, output: "" };
    if (holdout.ran) {
      const r = await runner(proposal.tests.holdout, timeoutMs, workdir);
      holdout.ok = r.ok;
      holdout.output = r.output;
    }
  }
  const by = (opts?.by ?? "cli").trim() || "cli";
  let reverted = false;
  let revertError: string | null = null;
  if (validation.ok && holdout.ok) {
    proposal.status = "released";
    proposal.updatedAt = nowIso();
    proposal.history.push({ at: nowIso(), action: "released", by, note: `validation ${validation.ran ? "通过" : "无测试"}，holdout ${holdout.ran ? "通过" : "无测试"}，放行` });
    await saveProposalStoreAsync(home, store);
    await auditAsync(home, "proposal_released", id, { holdout_passed: true });
    await mirrorEventAsync(home, opts?.runId ?? null, "proposal_released", { proposal_id: id, holdout_passed: true });
  } else {
    const reason = !validation.ok ? "validation 未通过" : "holdout 未通过";
    const revertedResult = await revertChangeAsync(workdir, proposal);
    reverted = revertedResult.ok;
    revertError = revertedResult.ok ? null : revertedResult.reason;
    proposal.status = "failed";
    proposal.updatedAt = nowIso();
    proposal.history.push({
      at: nowIso(),
      action: "failed",
      by,
      note: `${reason}，已自动回滚${reverted ? "" : "（回滚失败：" + (revertError ?? "") + "，须人工恢复）"}`.slice(0, 500),
    });
    await saveProposalStoreAsync(home, store);
    await auditAsync(home, "proposal_failed", id, { reason });
    await mirrorEventAsync(home, opts?.runId ?? null, "proposal_failed", { proposal_id: id, reason });
    if (reverted) {
      proposal.appliedSuffix = null;
      await saveProposalStoreAsync(home, store);
      await mirrorEventAsync(home, opts?.runId ?? null, "proposal_reverted", { proposal_id: id, target: proposal.target });
    }
  }
  if (proposal.armKey) {
    // G-P1-29：verify 结果回填 UCB 臂账本（放行记 1、失败记 0），下一轮 loop 重排。
    await recordArmRewardAsync(home, proposal.armKey, proposal.status === "released" ? 1 : 0);
  }
  return { proposal, validation, holdout, reverted, revertError };
}

/** revert 前置校验核（第 95 批抽出，同步/async 双生共用）。 */
function assertRevertable(proposal: OptimizationProposal, id: string): void {
  if (proposal.status !== "applied" && proposal.status !== "failed") {
    throw new OptimizerError(`提议 ${id} 是 ${proposal.status}，只有 applied 或 failed 的提议才能回滚`);
  }
}

/** revert 落定核（第 95 批抽出，同步/async 双生共用）：目标文件已
 * 还原后回填提议状态/历史，口径逐字不变。 */
function markReverted(
  proposal: OptimizationProposal, opts?: { by?: string; runId?: string | null },
): void {
  proposal.appliedSuffix = null;
  proposal.status = "draft";
  proposal.updatedAt = nowIso();
  proposal.history.push({ at: nowIso(), action: "reverted", by: (opts?.by ?? "cli").trim() || "cli", note: `人工回滚 ${proposal.target}，回到 draft` });
}

/** 人工回滚一次已应用（或验证失败）的提议，回滚后回到 draft，可修订再批。
 * @deprecated 第 95 批登记：async 路径改用 revertProposalAsync；同步版保留兼容。 */
export function revertProposal(home: string, id: string, workdir: string, opts?: { by?: string; runId?: string | null }): OptimizationProposal {
  const store = loadProposalStore(home);
  const proposal = findProposal(store, id);
  assertRevertable(proposal, id);
  const result = revertChange(workdir, proposal);
  if (!result.ok) throw new OptimizerError(`回滚失败：${result.reason}`);
  markReverted(proposal, opts);
  saveProposalStore(home, store);
  mirrorEvent(home, opts?.runId ?? null, "proposal_reverted", { proposal_id: id, target: proposal.target });
  return proposal;
}

/** revertProposal 的 async 等价（第 95 批）：账本整表读写、目标
 * 文件回滚与事件镜像走 Async 双生；校验核共用，文案与同步版逐字一致。 */
export async function revertProposalAsync(
  home: string, id: string, workdir: string, opts?: { by?: string; runId?: string | null },
): Promise<OptimizationProposal> {
  const store = await loadProposalStoreAsync(home);
  const proposal = findProposal(store, id);
  assertRevertable(proposal, id);
  const result = await revertChangeAsync(workdir, proposal);
  if (!result.ok) throw new OptimizerError(`回滚失败：${result.reason}`);
  markReverted(proposal, opts);
  await saveProposalStoreAsync(home, store);
  await mirrorEventAsync(home, opts?.runId ?? null, "proposal_reverted", { proposal_id: id, target: proposal.target });
  return proposal;
}

// ---------------------------------------------------------------------------
// CLI：nyra optimize <propose|list|show|edit|approve|reject|apply|verify|revert>
// ---------------------------------------------------------------------------

function getFlag(args: string[], name: string): string | null {
  const i = args.indexOf(name);
  if (i === -1 || i + 1 >= args.length) return null;
  return args[i + 1] ?? null;
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

function splitCsv(value: string | null | undefined): string[] {
  if (!value) return [];
  return value.split(",").map((s) => s.trim()).filter((s) => s.length > 0);
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function printProposal(p: OptimizationProposal): void {
  console.log(`提议 ${p.id}（${p.status}）`);
  console.log(`  来源：${p.source.kind}${p.source.ref ? ` ${p.source.ref}` : ""}`);
  if (p.armKey) console.log(`  UCB 臂：${p.armKey}`);
  console.log(`  目标：${p.target}`);
  console.log(`  理由：${p.rationale}`);
  console.log(`  旧文本：${p.oldText ? p.oldText.slice(0, 200) : "（空 = 追加到文件末尾）"}`);
  console.log(`  新文本：${p.newText.slice(0, 200)}`);
  console.log(`  数据集：train ${p.datasets.train.length} / validation ${p.datasets.validation.length} / holdout ${p.datasets.holdout.length}`);
  console.log(`  测试：train ${p.tests.train.length} / validation ${p.tests.validation.length} / holdout ${p.tests.holdout.length}`);
  console.log(`  上限：循环 ${p.caps.maxIterations} 次，单次验证 ${p.caps.maxMinutes} 分钟；已改 ${p.iterations} 次，花费 $${p.costUsd}`);
  console.log(`  创建：${p.createdAt}，更新：${p.updatedAt}`);
  for (const h of p.history) console.log(`    ${h.at} ${h.action} ${h.by} ${h.note}`);
}

export async function handleOptimize(args: string[], home: string, workdir: string): Promise<number> {
  const [sub, ...rest] = args;
  const json = hasFlag(args, "--json");
  if (!sub) {
    console.log("用法：nyra optimize <propose|list|show|edit|approve|reject|apply|verify|revert|loop|arms> ...（loop/arms 详见 docs/governance.md）");
    return 0;
  }
  if (sub === "propose") {
    const target = getFlag(rest, "--target");
    if (!target) throw new OptimizerError("用法：nyra optimize propose --target <文件> [--from-regression <用例 id> | --new-text <文本>] ...");
    const proposal = await proposeOptimizationAsync(home, {
      target,
      oldText: getFlag(rest, "--old-text") ?? undefined,
      newText: getFlag(rest, "--new-text") ?? undefined,
      rationale: getFlag(rest, "--rationale") ?? undefined,
      fromRegression: getFlag(rest, "--from-regression") ?? undefined,
      trainCases: splitCsv(getFlag(rest, "--train-cases")),
      validationCases: splitCsv(getFlag(rest, "--validation-cases")),
      holdoutCases: splitCsv(getFlag(rest, "--holdout-cases")),
      trainTests: splitCsv(getFlag(rest, "--train-tests")),
      validationTests: splitCsv(getFlag(rest, "--validation-tests")),
      holdoutTests: splitCsv(getFlag(rest, "--holdout-tests")),
      maxIterations: getFlag(rest, "--max-iterations") ? Number(getFlag(rest, "--max-iterations")) : undefined,
      maxMinutes: getFlag(rest, "--max-minutes") ? Number(getFlag(rest, "--max-minutes")) : undefined,
    });
    console.log(`提议已起草 ${proposal.id}（draft，须人批才生效）`);
    console.log(`  目标：${proposal.target}`);
    console.log(`  新文本：${proposal.newText.slice(0, 200)}`);
    return 0;
  }
  if (sub === "list") {
    const status = getFlag(rest, "--status") as ProposalStatus | null;
    const rows = await listProposalsAsync(home, status ? { status } : undefined);
    if (json) {
      printJson(rows);
    } else if (rows.length === 0) {
      console.log("没有提议");
    } else {
      for (const p of rows) console.log(`${p.id} ${p.status} ${p.target}（${p.source.kind}${p.source.ref ? ` ${p.source.ref}` : ""}，已改 ${p.iterations}/${p.caps.maxIterations} 次）${p.createdAt}`);
    }
    return 0;
  }
  if (sub === "show") {
    const id = rest[0];
    if (!id) throw new OptimizerError("用法：nyra optimize show <提议 id>");
    const proposal = await getProposalAsync(home, id);
    if (json) printJson(proposal);
    else printProposal(proposal);
    return 0;
  }
  if (sub === "edit") {
    const id = rest[0];
    if (!id) throw new OptimizerError("用法：nyra optimize edit <提议 id> [--old-text <文本>] [--new-text <文本>] [--rationale <理由>]");
    const proposal = await editProposalAsync(home, id, {
      oldText: getFlag(rest, "--old-text") ?? undefined,
      newText: getFlag(rest, "--new-text") ?? undefined,
      rationale: getFlag(rest, "--rationale") ?? undefined,
    });
    console.log(`提议 ${proposal.id} 已修订（${proposal.status}）`);
    return 0;
  }
  if (sub === "approve" || sub === "reject") {
    const id = rest[0];
    if (!id) throw new OptimizerError(`用法：nyra optimize ${sub} <提议 id> [--yes]`);
    if (!hasFlag(rest, "--yes")) {
      console.log(`这一步是人批：${sub === "approve" ? "批准提议生效（之后 apply 才会改文件）" : "拒绝提议"}。确认请加 --yes。`);
      return 2;
    }
    const proposal = await decideProposalAsync(home, id, sub === "approve" ? "approved" : "rejected", "cli", { note: getFlag(rest, "--note") ?? undefined });
    console.log(`提议 ${proposal.id} 已标为 ${proposal.status}`);
    return 0;
  }
  if (sub === "apply") {
    const id = rest[0];
    if (!id) throw new OptimizerError("用法：nyra optimize apply <提议 id> [--yes]");
    if (!hasFlag(rest, "--yes")) {
      console.log("apply 会真的改目标文件。确认请加 --yes。");
      return 2;
    }
    const proposal = await applyProposalAsync(home, id, workdir);
    console.log(`提议 ${proposal.id} 已改进 ${proposal.target}（第 ${proposal.iterations} 次），状态 applied；下一步 verify。`);
    return 0;
  }
  if (sub === "verify") {
    const id = rest[0];
    if (!id) throw new OptimizerError("用法：nyra optimize verify <提议 id>");
    const outcome = await verifyProposal(home, id, workdir);
    const v = outcome.validation;
    const h = outcome.holdout;
    console.log(`validation：${v.ran ? (v.ok ? "通过" : "未通过") : "无测试（跳过）"}`);
    console.log(`holdout：${h.ran ? (h.ok ? "通过" : "未通过") : "无测试（跳过）"}`);
    if (outcome.proposal.status === "released") {
      console.log(`提议 ${id} 已放行（released）`);
    } else {
      console.log(`提议 ${id} 验证未通过，已自动回滚${outcome.reverted ? "" : "（回滚失败：" + (outcome.revertError ?? "") + "，须人工恢复）"}，状态 failed`);
      if (!v.ok && v.output) console.log(v.output.slice(-2000));
      if (!h.ok && h.output) console.log(h.output.slice(-2000));
    }
    return 0;
  }
  if (sub === "revert") {
    const id = rest[0];
    if (!id) throw new OptimizerError("用法：nyra optimize revert <提议 id> [--yes]");
    if (!hasFlag(rest, "--yes")) {
      console.log("revert 会把目标文件改回提议之前的状态，提议回到 draft。确认请加 --yes。");
      return 2;
    }
    const proposal = await revertProposalAsync(home, id, workdir);
    console.log(`提议 ${proposal.id} 已回滚，回到 draft，可修订再批`);
    return 0;
  }
  throw new OptimizerError("用法：nyra optimize <propose|list|show|edit|approve|reject|apply|verify|revert|loop|arms> ...（loop/arms 详见 docs/governance.md）");
}
