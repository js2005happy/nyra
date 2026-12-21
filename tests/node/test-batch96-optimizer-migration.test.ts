// tests/node/test-batch96-optimizer-migration.test.ts — 第 96 批面 A 守卫。
//
// 第 95 批暂居 optimizer.ts 的审计/UCB 臂账本 Async 双生迁回
// governance.ts / optimizerArms.ts 单一实现，optimizer 只
// import/re-export 保对外 API，evalLoop 改直引叶模块；判定/文案/
// fail-closed 口径逐字不变，同步版在原模块标 @deprecated 保留不删。
import { test, expect } from "bun:test";
import {
  mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expectPerms } from "./fsPerms.ts";
import {
  appendGovernanceAuditAsync as auditViaOptimizer,
  ensureArmAsync as ensureViaOptimizer,
  loadArmsLedgerAsync as loadViaOptimizer,
  recordArmRewardAsync as rewardViaOptimizer,
  recordLoopRunAsync as runViaOptimizer,
} from "../../src/optimizer.ts";
import { appendGovernanceAuditAsync } from "../../src/governance.ts";
import {
  ensureArmAsync, loadArmsLedgerAsync, recordArmRewardAsync,
  recordLoopRunAsync, OptimizerArmsError,
} from "../../src/optimizerArms.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (dir: string) => rmSync(dir, { recursive: true, force: true });

test("batch96: 审计/臂账本 Async 双生定义迁回叶模块、optimizer 只 re-export", () => {
  const governance = readSrc("src/governance.ts");
  expect(governance).toContain("export async function appendGovernanceAuditAsync");
  expect(governance).toContain("export function appendGovernanceAudit(");
  expect(governance).toContain(
    "@deprecated 第 96 批登记：async 路径改用 appendGovernanceAuditAsync",
  );

  const arms = readSrc("src/optimizerArms.ts");
  for (const name of [
    "loadArmsLedgerAsync", "ensureArmAsync", "recordArmRewardAsync",
    "recordLoopRunAsync",
  ]) {
    expect(arms).toContain(`export async function ${name}`);
    expect(arms).toContain(`async 路径改用 ${name}`);
  }
  // 同步版保留不删（loadArmsLedger/ensureArm/recordArmReward/recordLoopRun）。
  for (const name of [
    "loadArmsLedger", "ensureArm", "recordArmReward", "recordLoopRun",
  ]) {
    expect(arms).toContain(`export function ${name}(`);
  }

  const optimizer = readSrc("src/optimizer.ts");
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

  // evalLoop 改直引叶模块，不再经 optimizer 中转这两面。
  const evalLoop = readSrc("src/evalLoop.ts");
  expect(evalLoop).toContain('from "./optimizerArms.ts"');
  expect(evalLoop).toContain("ensureArmAsync");
  expect(evalLoop).toContain("loadArmsLedgerAsync");
  expect(evalLoop).toContain("recordLoopRunAsync");
  expect(evalLoop).toContain(
    'import { appendGovernanceAudit, appendGovernanceAuditAsync } from "./governance.ts";',
  );
  const optimizerImport = evalLoop.slice(
    evalLoop.indexOf('from "./optimizer.ts"') - 400,
    evalLoop.indexOf('from "./optimizer.ts"'),
  );
  expect(optimizerImport).not.toContain("appendGovernanceAuditAsync");
  expect(optimizerImport).not.toContain("ensureArmAsync");
  expect(optimizerImport).not.toContain("loadArmsLedgerAsync");
  expect(optimizerImport).not.toContain("recordLoopRunAsync");
});

test("batch96: optimizer re-export 与叶模块同一实现（函数同一性）", () => {
  expect(auditViaOptimizer).toBe(appendGovernanceAuditAsync);
  expect(loadViaOptimizer).toBe(loadArmsLedgerAsync);
  expect(ensureViaOptimizer).toBe(ensureArmAsync);
  expect(rewardViaOptimizer).toBe(recordArmRewardAsync);
  expect(runViaOptimizer).toBe(recordLoopRunAsync);
});

test("batch96: 迁回后审计/臂账本 Async 行为口径不变（落盘/拒绝/损坏）", async () => {
  const home = tmpHome("nyra-b96-mig-");
  try {
    expect(await appendGovernanceAuditAsync(home, { action: "b96_probe" })).toBe(true);
    expectPerms(join(home, "governance-audit.jsonl"), 0o600);
    const row = JSON.parse(readFileSync(join(home, "governance-audit.jsonl"), "utf-8").trim());
    expect(row.action).toBe("b96_probe");

    expect(await loadArmsLedgerAsync(home)).toEqual({ version: 1, arms: [], runs: [] });
    const arm = await ensureArmAsync(home, "code:artifact-json", {
      category: "code", checkId: "artifact-json",
    });
    expect(arm.pulls).toBe(0);
    expectPerms(join(home, "optimizer-arms.json"), 0o600);
    const rewarded = await recordArmRewardAsync(home, "code:artifact-json", 1);
    expect(rewarded.pulls).toBe(1);
    expect(rewarded.rewards).toBe(1);
    await recordLoopRunAsync(home, {
      id: "elr_b96", at: new Date().toISOString(), reportId: "ev-b96",
      clusters: [], drafted: [], reused: [], rankedArms: [],
    });
    expect((await loadArmsLedgerAsync(home)).runs[0]!.id).toBe("elr_b96");

    // 损坏仍先备份再抛 OptimizerArmsError，文案逐字不变。
    writeFileSync(join(home, "optimizer-arms.json"), "{broken", "utf-8");
    await expect(loadArmsLedgerAsync(home))
      .rejects.toThrow("optimizer-arms.json 损坏，已备份，请检查后恢复");
    await expect(loadArmsLedgerAsync(home)).rejects.toThrow(OptimizerArmsError);
  } finally {
    cleanup(home);
  }

  // 审计符号链接拒绝返回 false、不跟随写目标（口径同第 95 批）。
  const homeLink = tmpHome("nyra-b96-mig-link-");
  try {
    const target = join(homeLink, "elsewhere.jsonl");
    writeFileSync(target, "", "utf-8");
    try {
      symlinkSync(target, join(homeLink, "governance-audit.jsonl"));
    } catch {
      return; // 无符号链接权限的平台跳过（Windows CI）
    }
    const origWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = (() => true) as typeof process.stderr.write;
    try {
      expect(await appendGovernanceAuditAsync(homeLink, { action: "x" })).toBe(false);
    } finally {
      process.stderr.write = origWrite;
    }
    expect(readFileSync(target, "utf-8")).toBe("");
  } finally {
    cleanup(homeLink);
  }
});
