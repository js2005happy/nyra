// tests/node/test-batch95-optimizer-async2.test.ts — 第 95 批面 B 守卫。
//
// optimizer 残余 async 化：edit/decide/apply/revert 整表读写 Async
// 双生并切生产 async 调用方；审计/事件镜像/臂奖励、评测报告读与
// UCB 臂账本 Async 双生切 async 调用方。校验核共用、0600/符号链接
// 拒绝/损坏口径与同步版逐字一致，同步版标 @deprecated 保留不删。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expectPerms } from "./fsPerms.ts";
import { EVAL_TASKS, DEFAULT_EVAL_CONDITIONS } from "../../src/eval/catalog.ts";
import type { EvalReport, EvalResult } from "../../src/eval/runner.ts";
import {
  appendGovernanceAuditAsync, applyProposal, applyProposalAsync,
  decideProposalAsync, editProposal, editProposalAsync, ensureArmAsync,
  getProposalAsync, handleOptimize, loadArmsLedgerAsync,
  proposeOptimizationAsync, recordArmRewardAsync, recordLoopRunAsync,
  revertProposal, revertProposalAsync, verifyProposal, OptimizerError,
} from "../../src/optimizer.ts";
import { loadArmsLedger, OptimizerArmsError } from "../../src/optimizerArms.ts";
import {
  handleOptimizeLoopAsync, listRankedArms, listRankedArmsAsync,
  loadEvalReportForLoop, loadEvalReportForLoopAsync, runEvalLoopAsync,
  EvalLoopError,
} from "../../src/evalLoop.ts";
import { RunStore } from "../../src/runs.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (dir: string) => rmSync(dir, { recursive: true, force: true });
const ARMS = "optimizer-arms.json";
const AUDIT = "governance-audit.jsonl";

function tmpWorkdir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(dir, "docs"), { recursive: true });
  return dir;
}

function fakeResult(taskId: string, category: string, checkId: string): EvalResult {
  return {
    taskId,
    category,
    attempts: [{
      status: "failed", reason: "验收没过",
      checks: [{ id: checkId, passed: false, evidence: "x" }],
      spentUsd: 0, interventions: 0, modelCalls: 0, promptTokens: 0,
      completionTokens: 0, totalTokens: 0, taskId, attempt: 1,
      durationMs: 10, conditionsHash: "0123456789ab",
    }],
  };
}

function fakeReport(id: string, results: EvalResult[]): EvalReport {
  return {
    schemaVersion: 1, suite: "nyra-real-tasks-v1", id,
    createdAt: new Date().toISOString(),
    sourceRevision: "test", sourceHash: "test", harnessHash: "test",
    catalogHash: "test", conditions: { ...DEFAULT_EVAL_CONDITIONS },
    conditionsHash: "0123456789ab", environment: {}, wallDurationMs: 100,
    finishedAt: new Date().toISOString(), parentReport: null, results,
    summary: {
      total: results.length, passed: 0, failed: results.length, blocked: 0,
      executed: results.length, successRateAll: null,
      successRateExecuted: null, executionCoverage: null,
      recoveredOnRetry: 0, passes: 1, passK: 0, passKRate: null,
      passKRateAll: null, attempts: results.length, modelCalls: 0,
      unknownModelCallAttempts: 0, promptTokens: 0,
      unknownPromptTokenAttempts: 0, completionTokens: 0,
      unknownCompletionTokenAttempts: 0, totalTokens: 0,
      unknownTotalTokenAttempts: 0, knownSpentUsd: 0, spentUsd: 0,
      unknownCostAttempts: 0, durationMs: 100, interventions: 0,
      unknownInterventionAttempts: 0,
    },
  };
}

const codeTask = EVAL_TASKS.find((t) => t.category === "code")!;

function auditActions(home: string): string[] {
  const path = join(home, AUDIT);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf-8").trim().split("\n").filter(Boolean)
    .map((line) => JSON.parse(line).action as string);
}

test("batch95: 生产 async 调用方已切 async（源码守卫）", () => {
  const optimizer = readSrc("src/optimizer.ts");
  for (const name of [
    "editProposalAsync", "decideProposalAsync", "applyProposalAsync",
    "revertProposalAsync",
  ]) {
    expect(optimizer).toContain(`export async function ${name}`);
  }
  // 第 96 批：审计/臂账本 Async 双生迁回 governance/optimizerArms
  // 单一实现，optimizer 只 re-export 保 API，不再暂居定义。
  for (const name of [
    "loadArmsLedgerAsync", "ensureArmAsync", "recordArmRewardAsync",
    "recordLoopRunAsync", "appendGovernanceAuditAsync",
  ]) {
    expect(optimizer).not.toContain(`export async function ${name}`);
  }
  expect(optimizer).toContain("export { appendGovernanceAuditAsync, recordArmRewardAsync };");
  expect(optimizer).toContain(
    'export { ensureArmAsync, loadArmsLedgerAsync, recordLoopRunAsync } from "./optimizerArms.ts";',
  );
  expect(readSrc("src/governance.ts"))
    .toContain("export async function appendGovernanceAuditAsync");
  const arms = readSrc("src/optimizerArms.ts");
  for (const name of [
    "loadArmsLedgerAsync", "ensureArmAsync", "recordArmRewardAsync",
    "recordLoopRunAsync",
  ]) {
    expect(arms).toContain(`export async function ${name}`);
  }
  expect(optimizer).toContain("await editProposalAsync(home, id, {");
  expect(optimizer).toContain("await decideProposalAsync(home, id,");
  expect(optimizer).toContain("await applyProposalAsync(home, id, workdir)");
  expect(optimizer).toContain("await revertProposalAsync(home, id, workdir)");
  expect(optimizer).toContain("await recordArmRewardAsync(home, proposal.armKey,");
  expect(optimizer).toContain("await revertChangeAsync(workdir, proposal)");
  expect(optimizer).toContain("await auditAsync(home,");
  expect(optimizer).toContain("await mirrorEventAsync(home,");
  // 同步版保留并标 deprecated，不删。
  expect(optimizer).toContain("export function editProposal(");
  expect(optimizer).toContain("export function decideProposal(");
  expect(optimizer).toContain("export function applyProposal(");
  expect(optimizer).toContain("export function revertProposal(");
  expect(optimizer).toContain("@deprecated 第 95 批登记：async 路径改用 editProposalAsync");
  expect(optimizer).toContain("@deprecated 第 95 批登记：async 路径改用 applyProposalAsync");

  const evalLoop = readSrc("src/evalLoop.ts");
  expect(evalLoop).toContain("export async function loadEvalReportForLoopAsync");
  expect(evalLoop).toContain("export async function listRankedArmsAsync");
  expect(evalLoop).toContain("await loadEvalReportForLoopAsync(opts.reportPath)");
  expect(evalLoop).toContain("await ensureArmAsync(home, cluster.key,");
  expect(evalLoop).toContain("await rankedArmKeysAsync(home)");
  expect(evalLoop).toContain("await recordLoopOutcomeAsync(home,");
  expect(evalLoop).toContain("await listRankedArmsAsync(home)");
  expect(evalLoop).toContain("export function loadEvalReportForLoop(");
  expect(evalLoop).toContain("export function listRankedArms(");
  expect(evalLoop).toContain("@deprecated 第 95 批登记：async 路径改用 loadEvalReportForLoopAsync");
  // async 路径不再残留同步残余面调用（同步版函数体内的除外由上方
  // 逐项 await 钉死，这里只钉 evalLoop async 段无裸同步调用）。
  const asyncStart = evalLoop.indexOf("export async function runEvalLoopAsync");
  const asyncSection = evalLoop.slice(
    asyncStart, evalLoop.indexOf("export interface RankedArmRow", asyncStart),
  );
  expect(asyncSection).not.toMatch(/(?<![A-Za-z])ensureArm\(/);
  expect(asyncSection).not.toMatch(/(?<![A-Za-z])recordLoopRun\(/);
  expect(asyncSection).not.toMatch(/(?<![A-Za-z])appendGovernanceAudit\(/);
  expect(asyncSection).not.toMatch(/(?<![A-Za-z])loadArmsLedger\(/);
  expect(asyncSection).not.toMatch(/(?<![A-Za-z])listRankedArms\(/);
});

test("batch95: edit/decide Async 双生校验文案同同步版且落盘", async () => {
  const home = tmpHome("nyra-b95-edit-");
  try {
    const p = await proposeOptimizationAsync(home, {
      target: "docs/notes.md", newText: "第一版", rationale: "测试",
    });
    const edited = await editProposalAsync(home, p.id, { newText: "第二版" });
    expect(edited.newText).toBe("第二版");
    expect((await getProposalAsync(home, p.id)).newText).toBe("第二版");
    await expect(editProposalAsync(home, p.id, { newText: "  " }))
      .rejects.toThrow("新文本不能为空");
    await expect(editProposalAsync(home, p.id, { rationale: "长".repeat(501) }))
      .rejects.toThrow("理由过长（超过 500 字符）");
    await expect(editProposalAsync(home, "op_nope", { newText: "x" }))
      .rejects.toThrow("找不到提议 op_nope");

    const decided = await decideProposalAsync(home, p.id, "approved", "owner");
    expect(decided.status).toBe("approved");
    await expect(editProposalAsync(home, p.id, { newText: "第三版" }))
      .rejects.toThrow("不能再改（想改请重新起草）");
    await expect(decideProposalAsync(home, p.id, "rejected", "owner"))
      .rejects.toThrow("不能再定");
    await expect(decideProposalAsync(home, "op_nope", "approved", "owner"))
      .rejects.toThrow("找不到提议 op_nope");
    // 同步版读同一账本、同一判定（双生共用核）。
    expect(() => editProposal(home, p.id, { newText: "x" })).toThrow("不能再改");
    expect(auditActions(home)).toContain("proposal_decided");
  } finally {
    cleanup(home);
  }
});

test("batch95: apply/revert Async 双生追加/替换/拒绝口径同同步版", async () => {
  const home = tmpHome("nyra-b95-apply-");
  const wd = tmpWorkdir("nyra-b95-apply-wd-");
  try {
    writeFileSync(join(wd, "docs", "notes.md"), "# 笔记\n旧行\n", "utf-8");
    const append = await proposeOptimizationAsync(home, {
      target: "docs/notes.md", newText: "追加的一行。", rationale: "测试",
    });
    // 未人批不能 apply，文案同同步版。
    await expect(applyProposalAsync(home, append.id, wd)).rejects.toThrow("须先人批");
    expect(() => applyProposal(home, append.id, wd)).toThrow("须先人批");
    await decideProposalAsync(home, append.id, "approved", "owner");
    const applied = await applyProposalAsync(home, append.id, wd);
    expect(applied.status).toBe("applied");
    expect(applied.iterations).toBe(1);
    expect(readFileSync(join(wd, "docs", "notes.md"), "utf-8"))
      .toBe("# 笔记\n旧行\n追加的一行。\n");
    expect(auditActions(home)).toContain("proposal_applied");

    const reverted = await revertProposalAsync(home, append.id, wd);
    expect(reverted.status).toBe("draft");
    expect(reverted.appliedSuffix).toBeNull();
    expect(readFileSync(join(wd, "docs", "notes.md"), "utf-8")).toBe("# 笔记\n旧行\n");
    await expect(revertProposalAsync(home, append.id, wd))
      .rejects.toThrow("只有 applied 或 failed 的提议才能回滚");
    expect(() => revertProposal(home, append.id, wd))
      .toThrow("只有 applied 或 failed 的提议才能回滚");

    // 替换式：oldText 恰好一次才改，多次/零次拒绝且不写文件。
    const replace = await proposeOptimizationAsync(home, {
      target: "docs/notes.md", oldText: "旧行", newText: "新行", rationale: "测试",
    });
    await decideProposalAsync(home, replace.id, "approved", "owner");
    await applyProposalAsync(home, replace.id, wd);
    expect(readFileSync(join(wd, "docs", "notes.md"), "utf-8")).toBe("# 笔记\n新行\n");
    await revertProposalAsync(home, replace.id, wd);
    expect(readFileSync(join(wd, "docs", "notes.md"), "utf-8")).toBe("# 笔记\n旧行\n");

    writeFileSync(join(wd, "docs", "notes.md"), "旧行\n旧行\n", "utf-8");
    await decideProposalAsync(home, replace.id, "approved", "owner");
    await expect(applyProposalAsync(home, replace.id, wd))
      .rejects.toThrow("目标文件里 oldText 出现 2 次（须恰好 1 次），拒绝改文件");
    expect(readFileSync(join(wd, "docs", "notes.md"), "utf-8")).toBe("旧行\n旧行\n");

    // 目标不存在文案同同步版。
    const missing = await proposeOptimizationAsync(home, {
      target: "docs/missing.md", newText: "x", rationale: "测试",
    });
    await decideProposalAsync(home, missing.id, "approved", "owner");
    await expect(applyProposalAsync(home, missing.id, wd))
      .rejects.toThrow("目标文件不存在：docs/missing.md");
    expect(() => applyProposal(home, missing.id, wd))
      .toThrow("目标文件不存在：docs/missing.md");
  } finally {
    cleanup(home);
    cleanup(wd);
  }
});

test("batch95: revert Async 拒绝硬写（文件被改动后 reason 同同步版）", async () => {
  const home = tmpHome("nyra-b95-revert-refuse-");
  const wd = tmpWorkdir("nyra-b95-revert-refuse-wd-");
  try {
    writeFileSync(join(wd, "docs", "notes.md"), "# 笔记\n", "utf-8");
    const p = await proposeOptimizationAsync(home, {
      target: "docs/notes.md", newText: "追加的一行。", rationale: "测试",
    });
    await decideProposalAsync(home, p.id, "approved", "owner");
    await applyProposalAsync(home, p.id, wd);
    writeFileSync(join(wd, "docs", "notes.md"), "# 笔记\n被人改过\n", "utf-8");
    await expect(revertProposalAsync(home, p.id, wd))
      .rejects.toThrow("回滚失败：目标文件末尾已不是提议追加的内容（可能被改动过），拒绝回滚");
    expect((await getProposalAsync(home, p.id)).status).toBe("applied");
    expect(readFileSync(join(wd, "docs", "notes.md"), "utf-8")).toBe("# 笔记\n被人改过\n");
  } finally {
    cleanup(home);
    cleanup(wd);
  }
});

test("batch95: 审计 Async 双生 0600 落盘 + 符号链接拒绝返回 false", async () => {
  const home = tmpHome("nyra-b95-audit-");
  try {
    expect(await appendGovernanceAuditAsync(home, { action: "proposal_created", proposal_id: "op_x" }))
      .toBe(true);
    expect(auditActions(home)).toEqual(["proposal_created"]);
    expectPerms(join(home, AUDIT), 0o600);
    const row = JSON.parse(readFileSync(join(home, AUDIT), "utf-8").trim());
    expect(row.proposal_id).toBe("op_x");
    expect(typeof row.at).toBe("string");
  } finally {
    cleanup(home);
  }

  const homeLink = tmpHome("nyra-b95-audit-link-");
  try {
    const target = join(homeLink, "elsewhere.jsonl");
    writeFileSync(target, "", "utf-8");
    try {
      symlinkSync(target, join(homeLink, AUDIT));
    } catch {
      return; // 无符号链接权限的平台跳过（Windows CI）
    }
    const origWrite = process.stderr.write.bind(process.stderr);
    let errOut = "";
    process.stderr.write = ((chunk: string) => { errOut += chunk; return true; }) as typeof process.stderr.write;
    try {
      expect(await appendGovernanceAuditAsync(homeLink, { action: "x" })).toBe(false);
    } finally {
      process.stderr.write = origWrite;
    }
    expect(errOut).toContain("审计写入失败（governance-audit.jsonl）");
    expect(readFileSync(target, "utf-8")).toBe("");
  } finally {
    cleanup(homeLink);
  }
});

test("batch95: 事件镜像 Async 双生（propose/decide/apply 镜像进运行事件）", async () => {
  const home = tmpHome("nyra-b95-mirror-");
  const wd = tmpWorkdir("nyra-b95-mirror-wd-");
  try {
    writeFileSync(join(wd, "docs", "notes.md"), "# 笔记\n", "utf-8");
    const store = new RunStore(join(home, "tasks"));
    const run = await store.createAsync("镜像测试", "s1", wd, "cli", 3);
    const p = await proposeOptimizationAsync(home, {
      target: "docs/notes.md", newText: "镜像的一行。", rationale: "测试",
      runId: run.run_id,
    });
    await decideProposalAsync(home, p.id, "approved", "owner", { runId: run.run_id });
    await applyProposalAsync(home, p.id, wd, { runId: run.run_id });
    const events = readFileSync(join(home, "tasks", run.run_id, "events.jsonl"), "utf-8");
    expect(events).toContain("proposal_created");
    expect(events).toContain("proposal_decided");
    expect(events).toContain("proposal_applied");
    expect(events).toContain(p.id);
    // 不存在的 runId 静默跳过（同同步版吞错口径），正事照常。
    const p2 = await proposeOptimizationAsync(home, {
      target: "docs/notes.md", newText: "无镜像。", rationale: "测试",
      runId: "20260101-000000-abcdef",
    });
    expect(p2.status).toBe("draft");
  } finally {
    cleanup(home);
    cleanup(wd);
  }
});

test("batch95: UCB 臂账本 Async 双生整表读写/建臂/奖励/运行记录", async () => {
  const home = tmpHome("nyra-b95-arms-");
  try {
    expect(await loadArmsLedgerAsync(home)).toEqual({ version: 1, arms: [], runs: [] });
    const arm = await ensureArmAsync(home, "code:artifact-json", {
      category: "code", checkId: "artifact-json",
    });
    expect(arm.pulls).toBe(0);
    expectPerms(join(home, ARMS), 0o600);
    // 已存在不重复建。
    await ensureArmAsync(home, "code:artifact-json", {
      category: "code", checkId: "artifact-json",
    });
    expect((await loadArmsLedgerAsync(home)).arms.length).toBe(1);

    const rewarded = await recordArmRewardAsync(home, "code:artifact-json", 1);
    expect(rewarded.pulls).toBe(1);
    expect(rewarded.rewards).toBe(1);
    expect(rewarded.lastTriedAt).not.toBeNull();
    // 臂不存在先建，类别/验收项从 key 拆（同同步版）。
    const fresh = await recordArmRewardAsync(home, "browser:dom-readback", 0);
    expect(fresh.category).toBe("browser");
    expect(fresh.checkId).toBe("dom-readback");
    expect(fresh.pulls).toBe(1);
    expect(fresh.rewards).toBe(0);

    for (let i = 0; i < 22; i++) {
      await recordLoopRunAsync(home, {
        id: `elr_${i}`, at: new Date().toISOString(), reportId: "ev-x",
        clusters: [], drafted: [], reused: [], rankedArms: [],
      });
    }
    const ledger = await loadArmsLedgerAsync(home);
    expect(ledger.runs.length).toBe(20);
    expect(ledger.runs[0]!.id).toBe("elr_21");
    // 同步版读同一账本，内容一致。
    expect(loadArmsLedger(home).arms.map((a) => a.key).sort())
      .toEqual(ledger.arms.map((a) => a.key).sort());
    expect(readdirSync(home).filter((f) => f.startsWith(`.${ARMS}-`))).toEqual([]);
  } finally {
    cleanup(home);
  }
});

test("batch95: UCB 臂账本 Async 损坏/格式无效/符号链接口径同同步版", async () => {
  const home = tmpHome("nyra-b95-arms-corrupt-");
  try {
    writeFileSync(join(home, ARMS), "{broken", "utf-8");
    await expect(loadArmsLedgerAsync(home))
      .rejects.toThrow(`${ARMS} 损坏，已备份，请检查后恢复`);
    await expect(loadArmsLedgerAsync(home)).rejects.toThrow(OptimizerArmsError);
    expect(readdirSync(home).filter((f) => f.startsWith(`${ARMS}.corrupt-`)).length)
      .toBeGreaterThanOrEqual(1);
    expect(readFileSync(join(home, ARMS), "utf-8")).toBe("{broken");

    writeFileSync(join(home, ARMS), JSON.stringify({ version: 1, arms: [], runs: {} }), "utf-8");
    await expect(loadArmsLedgerAsync(home)).rejects.toThrow(`${ARMS} 格式无效，已备份`);
    expect(() => loadArmsLedger(home)).toThrow(`${ARMS} 格式无效，已备份`);
  } finally {
    cleanup(home);
  }

  const homeLink = tmpHome("nyra-b95-arms-link-");
  try {
    const target = join(homeLink, "elsewhere.json");
    writeFileSync(target, JSON.stringify({ version: 1, arms: [], runs: [] }), "utf-8");
    try {
      symlinkSync(target, join(homeLink, ARMS));
    } catch {
      return;
    }
    await expect(loadArmsLedgerAsync(homeLink)).rejects.toThrow(`${ARMS} 不能是符号链接`);
    await expect(loadArmsLedgerAsync(homeLink)).rejects.toThrow(OptimizerArmsError);
    await expect(ensureArmAsync(homeLink, "code:x", { category: "code", checkId: "x" }))
      .rejects.toThrow(`${ARMS} 不能是符号链接`);
    expect(JSON.parse(readFileSync(target, "utf-8")).arms).toEqual([]);
  } finally {
    cleanup(homeLink);
  }
});

test("batch95: verify 臂奖励 Async 回填 + 失败回滚/审计落盘", async () => {
  const home = tmpHome("nyra-b95-verify-arm-");
  const wd = tmpWorkdir("nyra-b95-verify-arm-wd-");
  try {
    writeFileSync(join(wd, "docs", "notes.md"), "# 笔记\n", "utf-8");
    const pass = await proposeOptimizationAsync(home, {
      target: "docs/notes.md", newText: "放行的一行。", rationale: "测试",
      sourceKind: "eval-report", sourceRef: "ev-x:code:artifact-json",
      armKey: "code:artifact-json",
    });
    await decideProposalAsync(home, pass.id, "approved", "owner");
    await applyProposalAsync(home, pass.id, wd);
    const v1 = await verifyProposal(home, pass.id, wd, {
      runner: async () => ({ ok: true, output: "1 pass" }),
    });
    expect(v1.proposal.status).toBe("released");
    let ledger = await loadArmsLedgerAsync(home);
    expect(ledger.arms.find((a) => a.key === "code:artifact-json")?.pulls).toBe(1);
    expect(ledger.arms.find((a) => a.key === "code:artifact-json")?.rewards).toBe(1);
    expect(auditActions(home)).toContain("proposal_released");

    const fail = await proposeOptimizationAsync(home, {
      target: "docs/notes.md", newText: "回滚的一行。", rationale: "测试",
      sourceKind: "eval-report", sourceRef: "ev-x:code:artifact-json",
      armKey: "code:artifact-json",
      validationTests: ["tests/node/test-optimizer.test.ts"],
    });
    await decideProposalAsync(home, fail.id, "approved", "owner");
    await applyProposalAsync(home, fail.id, wd);
    const v2 = await verifyProposal(home, fail.id, wd, {
      runner: async () => ({ ok: false, output: "1 fail" }),
    });
    expect(v2.proposal.status).toBe("failed");
    expect(v2.reverted).toBe(true);
    expect(readFileSync(join(wd, "docs", "notes.md"), "utf-8")).toBe("# 笔记\n放行的一行。\n");
    ledger = await loadArmsLedgerAsync(home);
    expect(ledger.arms.find((a) => a.key === "code:artifact-json")?.pulls).toBe(2);
    expect(ledger.arms.find((a) => a.key === "code:artifact-json")?.rewards).toBe(1);
    expect(auditActions(home)).toContain("proposal_failed");
  } finally {
    cleanup(home);
    cleanup(wd);
  }
});

test("batch95: 评测报告 Async 读校验文案同同步版", async () => {
  const wd = tmpWorkdir("nyra-b95-report-wd-");
  try {
    const good = join(wd, "ev-good.json");
    writeFileSync(good, JSON.stringify(fakeReport("ev-b95", [
      fakeResult(codeTask.id, "code", "artifact-json"),
    ])), "utf-8");
    expect((await loadEvalReportForLoopAsync(good)).id).toBe("ev-b95");
    expect(loadEvalReportForLoop(good).id).toBe("ev-b95");

    const missing = join(wd, "nope.json");
    await expect(loadEvalReportForLoopAsync(missing))
      .rejects.toThrow(`评测报告不存在或不是文件：${missing}`);
    expect(() => loadEvalReportForLoop(missing))
      .toThrow(`评测报告不存在或不是文件：${missing}`);
    await expect(loadEvalReportForLoopAsync(wd))
      .rejects.toThrow("评测报告不存在或不是文件");
    await expect(loadEvalReportForLoopAsync("")).rejects.toThrow(EvalLoopError);

    const badJson = join(wd, "bad.json");
    writeFileSync(badJson, "{broken", "utf-8");
    await expect(loadEvalReportForLoopAsync(badJson))
      .rejects.toThrow(`评测报告不是有效 JSON：${badJson}`);

    const wrongSuite = join(wd, "wrong.json");
    writeFileSync(wrongSuite, JSON.stringify({ schemaVersion: 1, suite: "other" }), "utf-8");
    await expect(loadEvalReportForLoopAsync(wrongSuite)).rejects.toThrow("评测报告格式不对");

    const unfinished = fakeReport("ev-unfinished", []);
    unfinished.finishedAt = null;
    const unfinishedPath = join(wd, "unfinished.json");
    writeFileSync(unfinishedPath, JSON.stringify(unfinished), "utf-8");
    await expect(loadEvalReportForLoopAsync(unfinishedPath)).rejects.toThrow("还没跑完");

    const unknownPath = join(wd, "unknown.json");
    writeFileSync(unknownPath, JSON.stringify(fakeReport("ev-unknown", [
      fakeResult("no-such-task", "code", "artifact-json"),
    ])), "utf-8");
    await expect(loadEvalReportForLoopAsync(unknownPath)).rejects.toThrow("目录外的任务 id");

    // 符号链接报告拒绝（lstat 口径同同步版）。
    const link = join(wd, "link.json");
    try {
      symlinkSync(good, link);
    } catch {
      return;
    }
    await expect(loadEvalReportForLoopAsync(link))
      .rejects.toThrow(`评测报告不存在或不是文件：${link}`);
    expect(() => loadEvalReportForLoop(link))
      .toThrow(`评测报告不存在或不是文件：${link}`);
  } finally {
    cleanup(wd);
  }
});

test("batch95: runEvalLoopAsync 臂账本/审计 Async 落盘 + arms 一览等价", async () => {
  const home = tmpHome("nyra-b95-loop-");
  const wd = tmpWorkdir("nyra-b95-loop-wd-");
  try {
    const reportPath = join(wd, "ev-loop.json");
    writeFileSync(reportPath, JSON.stringify(fakeReport("ev-b95-loop", [
      fakeResult(codeTask.id, "code", "artifact-json"),
    ])), "utf-8");
    const outcome = await runEvalLoopAsync(home, wd, {
      reportPath, target: "docs/notes.md",
    });
    expect(outcome.drafted.length).toBe(1);
    expect(outcome.rankedArms).toEqual(["code:artifact-json"]);
    const ledger = await loadArmsLedgerAsync(home);
    expect(ledger.arms.map((a) => a.key)).toEqual(["code:artifact-json"]);
    expect(ledger.runs.length).toBe(1);
    expect(ledger.runs[0]!.reportId).toBe("ev-b95-loop");
    expect(auditActions(home)).toContain("optimizer_loop_run");
    expectPerms(join(home, ARMS), 0o600);

    const rowsAsync = await listRankedArmsAsync(home);
    expect(rowsAsync).toEqual(listRankedArms(home));
    expect(rowsAsync[0]!.key).toBe("code:artifact-json");
    expect(rowsAsync[0]!.score).toBe(Number.POSITIVE_INFINITY);

    const origLog = console.log;
    let out = "";
    console.log = (...args: unknown[]) => { out += args.join(" ") + "\n"; };
    try {
      expect(await handleOptimizeLoopAsync(["arms"], home, wd)).toBe(0);
      expect(out).toContain("code:artifact-json 分数 ∞（未试过） 拉动 0 奖励 0");
    } finally {
      console.log = origLog;
    }
  } finally {
    cleanup(home);
    cleanup(wd);
  }
});

test("batch95: handleOptimize edit/approve/apply/revert 走 Async 面", async () => {
  const home = tmpHome("nyra-b95-handle-");
  const wd = tmpWorkdir("nyra-b95-handle-wd-");
  const origLog = console.log;
  let out = "";
  console.log = (...args: unknown[]) => { out += args.join(" ") + "\n"; };
  try {
    writeFileSync(join(wd, "docs", "notes.md"), "# 笔记\n", "utf-8");
    const p = await proposeOptimizationAsync(home, {
      target: "docs/notes.md", newText: "句柄第一版", rationale: "测试",
    });
    expect(await handleOptimize(["edit", p.id, "--new-text", "句柄第二版"], home, wd)).toBe(0);
    expect(out).toContain(`提议 ${p.id} 已修订（draft）`);
    expect(await handleOptimize(["approve", p.id, "--yes"], home, wd)).toBe(0);
    expect(out).toContain(`提议 ${p.id} 已标为 approved`);
    expect(await handleOptimize(["apply", p.id, "--yes"], home, wd)).toBe(0);
    expect(readFileSync(join(wd, "docs", "notes.md"), "utf-8"))
      .toBe("# 笔记\n句柄第二版\n");
    expect(await handleOptimize(["revert", p.id, "--yes"], home, wd)).toBe(0);
    expect(out).toContain(`提议 ${p.id} 已回滚，回到 draft`);
    expect(readFileSync(join(wd, "docs", "notes.md"), "utf-8")).toBe("# 笔记\n");
    await expect(handleOptimize(["edit", "op_nope", "--new-text", "x"], home, wd))
      .rejects.toThrow(OptimizerError);
  } finally {
    console.log = origLog;
    cleanup(home);
    cleanup(wd);
  }
});
