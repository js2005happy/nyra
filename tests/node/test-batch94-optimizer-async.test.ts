// tests/node/test-batch94-optimizer-async.test.ts — 第 94 批子任务 B 守卫。
//
// optimizer 提案账本整表读写 async 双生（loadProposalStoreAsync /
// saveProposalStoreAsync，list/get async 面，propose/verify/handle 的
// 生产 async 调用方切 async）；evalLoop 同步 propose 面补 async 面
// （runEvalLoopAsync / handleOptimizeLoopAsync，cli 切 async）。
// 同步版保留 @deprecated，判定/文案/fail-closed 与同步版逐字一致。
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
  applyProposal, decideProposal, getProposal, getProposalAsync,
  handleOptimize, listProposals, listProposalsAsync, loadProposalStore,
  loadProposalStoreAsync, proposeOptimization, proposeOptimizationAsync,
  verifyProposal, OptimizerError,
} from "../../src/optimizer.ts";
import {
  handleOptimizeLoop, handleOptimizeLoopAsync, runEvalLoop,
  runEvalLoopAsync, EvalLoopError,
} from "../../src/evalLoop.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (dir: string) => rmSync(dir, { recursive: true, force: true });
const STORE = "optimization-proposals.json";

function tmpWorkdir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(dir, "docs"), { recursive: true });
  return dir;
}

function fakeResult(
  taskId: string,
  category: string,
  checkId: string,
  reason: string,
): EvalResult {
  return {
    taskId,
    category,
    attempts: [{
      status: "failed", reason,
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
const browserTask = EVAL_TASKS.find((t) => t.category === "browser")!;

function writeLoopReport(dir: string): string {
  const path = join(dir, "ev-batch94.json");
  writeFileSync(path, JSON.stringify(fakeReport("ev-batch94", [
    fakeResult(codeTask.id, "code", "artifact-json", "验收没过"),
    fakeResult(browserTask.id, "browser", "browser-dom-readback", "页面读不到"),
  ]), null, 2) + "\n", "utf-8");
  return path;
}

test("batch94: 生产 async 调用方已切 async（源码守卫）", () => {
  const optimizer = readSrc("src/optimizer.ts");
  expect(optimizer).toContain("export async function loadProposalStoreAsync");
  expect(optimizer).toContain("async function saveProposalStoreAsync");
  expect(optimizer).toContain("export async function listProposalsAsync");
  expect(optimizer).toContain("export async function getProposalAsync");
  expect(optimizer).toContain("await loadProposalStoreAsync(home)");
  expect(optimizer).toContain("await saveProposalStoreAsync(home, store)");
  expect(optimizer).toContain("await listProposalsAsync(home");
  expect(optimizer).toContain("await getProposalAsync(home, id)");
  expect(optimizer).toContain("@deprecated");

  const evalLoop = readSrc("src/evalLoop.ts");
  expect(evalLoop).toContain("export async function runEvalLoopAsync");
  expect(evalLoop).toContain("export async function handleOptimizeLoopAsync");
  expect(evalLoop).toContain("await proposeOptimizationAsync(home");
  expect(evalLoop).toContain("await listProposalsAsync(home)");
  expect(evalLoop).toContain("@deprecated");

  const cli = readSrc("src/cli.ts");
  expect(cli).toContain("await handleOptimizeLoopAsync(subArgs");
  expect(cli).not.toMatch(/\bhandleOptimizeLoop\(/);
});

test("batch94: loadProposalStoreAsync 不存在回空账 + proposeAsync 整表落盘", async () => {
  const home = tmpHome("nyra-b94-store-");
  try {
    expect(await loadProposalStoreAsync(home)).toEqual({ version: 1, proposals: [] });
    const p = await proposeOptimizationAsync(home, {
      target: "docs/notes.md", newText: "追加的一行。", rationale: "测试",
    });
    expect(p.status).toBe("draft");
    const store = await loadProposalStoreAsync(home);
    expect(store.proposals.map((x) => x.id)).toEqual([p.id]);
    // 同步版读同一账本，内容一致（双生共用同一文件口径）。
    expect(loadProposalStore(home).proposals.map((x) => x.id)).toEqual([p.id]);
    const raw = readFileSync(join(home, STORE), "utf-8");
    expect(raw.endsWith("\n")).toBe(true);
    expect(JSON.parse(raw).proposals[0].id).toBe(p.id);
    expectPerms(join(home, STORE), 0o600);
    // 原子写不留临时文件。
    expect(readdirSync(home).filter((f) => f.startsWith(`.${STORE}-`))).toEqual([]);
  } finally {
    cleanup(home);
  }
});

test("batch94: loadProposalStoreAsync 损坏/格式无效先备份再抛，文案同同步版", async () => {
  const home = tmpHome("nyra-b94-corrupt-");
  try {
    writeFileSync(join(home, STORE), "{broken", "utf-8");
    await expect(loadProposalStoreAsync(home))
      .rejects.toThrow(`${STORE} 损坏，已备份，请检查后恢复`);
    expect(readdirSync(home).filter((f) => f.startsWith(`${STORE}.corrupt-`)).length).toBe(1);
    // 原文件不被静默重建。
    expect(readFileSync(join(home, STORE), "utf-8")).toBe("{broken");

    writeFileSync(join(home, STORE), JSON.stringify({ version: 2, proposals: [] }), "utf-8");
    await expect(loadProposalStoreAsync(home))
      .rejects.toThrow(`${STORE} 格式无效，已备份`);
    expect(readdirSync(home).filter((f) => f.startsWith(`${STORE}.corrupt-`)).length).toBe(2);

    writeFileSync(join(home, STORE), JSON.stringify({ version: 1, proposals: {} }), "utf-8");
    await expect(loadProposalStoreAsync(home)).rejects.toThrow(OptimizerError);
  } finally {
    cleanup(home);
  }
});

test("batch94: loadProposalStoreAsync 符号链接拒绝（fail-closed 同同步版）", async () => {
  const home = tmpHome("nyra-b94-link-");
  try {
    const target = join(home, "elsewhere.json");
    writeFileSync(target, JSON.stringify({ version: 1, proposals: [] }), "utf-8");
    try {
      symlinkSync(target, join(home, STORE));
    } catch {
      return; // 无符号链接权限的平台跳过（Windows CI）
    }
    await expect(loadProposalStoreAsync(home))
      .rejects.toThrow(`${STORE} 不能是符号链接`);
    expect(() => loadProposalStore(home)).toThrow(`${STORE} 不能是符号链接`);
    // proposeAsync 也不得绕过符号链接账本落盘。
    await expect(proposeOptimizationAsync(home, {
      target: "docs/notes.md", newText: "x",
    })).rejects.toThrow(`${STORE} 不能是符号链接`);
    expect(JSON.parse(readFileSync(target, "utf-8")).proposals).toEqual([]);
  } finally {
    cleanup(home);
  }
});

test("batch94: proposeOptimizationAsync 校验文案同同步版且失败不落盘", async () => {
  const home = tmpHome("nyra-b94-validate-");
  try {
    await expect(proposeOptimizationAsync(home, { target: "docs/notes.md" }))
      .rejects.toThrow("人工提议须写 --new-text");
    await expect(proposeOptimizationAsync(home, {
      target: "docs/notes.md", newText: "x", maxIterations: 0,
    })).rejects.toThrow("--max-iterations 必须是 1 到 10 的整数");
    await expect(proposeOptimizationAsync(home, {
      target: "docs/notes.md", newText: "x", maxMinutes: 1,
    })).rejects.toThrow("--max-minutes 必须是 5 到 600 的整数");
    await expect(proposeOptimizationAsync(home, {
      target: "docs/notes.md", newText: "x", armKey: "bad key!",
    })).rejects.toThrow("armKey 格式不对");
    await expect(proposeOptimizationAsync(home, {
      target: "docs/notes.md", newText: "x", rationale: "长".repeat(501),
    })).rejects.toThrow("理由过长（超过 500 字符）");
    await expect(proposeOptimizationAsync(home, {
      target: "", newText: "x",
    })).rejects.toThrow("提议须写目标文件（--target）");
    expect(existsSync(join(home, STORE))).toBe(false);
  } finally {
    cleanup(home);
  }
});

test("batch94: list/get async 过滤排序与找不到文案同同步版", async () => {
  const home = tmpHome("nyra-b94-list-");
  try {
    const p1 = await proposeOptimizationAsync(home, {
      target: "docs/notes.md", newText: "第一条", rationale: "测试",
    });
    const p2 = proposeOptimization(home, {
      target: "docs/notes.md", newText: "第二条", rationale: "测试",
    });
    decideProposal(home, p2.id, "rejected", "owner");
    // 人工拉开 createdAt，钉排序口径（新→旧）。
    const store = JSON.parse(readFileSync(join(home, STORE), "utf-8"));
    for (const p of store.proposals) {
      p.createdAt = p.id === p1.id ? "2026-01-01T00:00:00Z" : "2026-01-02T00:00:00Z";
    }
    writeFileSync(join(home, STORE), JSON.stringify(store, null, 2) + "\n", "utf-8");

    expect((await listProposalsAsync(home)).map((p) => p.id)).toEqual([p2.id, p1.id]);
    expect((await listProposalsAsync(home, { status: "draft" })).map((p) => p.id))
      .toEqual([p1.id]);
    expect(listProposals(home).map((p) => p.id)).toEqual([p2.id, p1.id]);
    expect((await getProposalAsync(home, p1.id)).newText).toBe("第一条");
    expect(getProposal(home, p1.id).newText).toBe("第一条");
    await expect(getProposalAsync(home, "op_nope")).rejects.toThrow("找不到提议 op_nope");
  } finally {
    cleanup(home);
  }
});

test("batch94: verifyProposal 账本 async 读写（放行/失败回滚都落盘）", async () => {
  const home = tmpHome("nyra-b94-verify-");
  const wd = tmpWorkdir("nyra-b94-verify-wd-");
  try {
    writeFileSync(join(wd, "docs", "notes.md"), "# 笔记\n", "utf-8");
    const pass = await proposeOptimizationAsync(home, {
      target: "docs/notes.md", newText: "放行的一行。", rationale: "测试",
    });
    decideProposal(home, pass.id, "approved", "owner");
    applyProposal(home, pass.id, wd);
    const v1 = await verifyProposal(home, pass.id, wd, {
      runner: async () => ({ ok: true, output: "1 pass" }),
    });
    expect(v1.proposal.status).toBe("released");
    expect((await getProposalAsync(home, pass.id)).status).toBe("released");

    const fail = await proposeOptimizationAsync(home, {
      target: "docs/notes.md", newText: "回滚的一行。", rationale: "测试",
      validationTests: ["tests/node/test-optimizer.test.ts"],
    });
    decideProposal(home, fail.id, "approved", "owner");
    applyProposal(home, fail.id, wd);
    const v2 = await verifyProposal(home, fail.id, wd, {
      runner: async () => ({ ok: false, output: "1 fail" }),
    });
    expect(v2.proposal.status).toBe("failed");
    expect(v2.reverted).toBe(true);
    const persisted = await getProposalAsync(home, fail.id);
    expect(persisted.status).toBe("failed");
    expect(persisted.appliedSuffix).toBeNull();
    expect(readFileSync(join(wd, "docs", "notes.md"), "utf-8"))
      .toBe("# 笔记\n放行的一行。\n");
  } finally {
    cleanup(home);
    cleanup(wd);
  }
});

test("batch94: handleOptimize list/show 走 async 账本面", async () => {
  const home = tmpHome("nyra-b94-handle-");
  const wd = tmpWorkdir("nyra-b94-handle-wd-");
  const origLog = console.log;
  let out = "";
  console.log = (...args: unknown[]) => { out += args.join(" ") + "\n"; };
  try {
    const p = await proposeOptimizationAsync(home, {
      target: "docs/notes.md", newText: "句柄测试", rationale: "测试",
    });
    expect(await handleOptimize(["list"], home, wd)).toBe(0);
    expect(out).toContain(p.id);
    out = "";
    expect(await handleOptimize(["show", p.id], home, wd)).toBe(0);
    expect(out).toContain("句柄测试");
    await expect(handleOptimize(["show", "op_nope"], home, wd))
      .rejects.toThrow("找不到提议 op_nope");
  } finally {
    console.log = origLog;
    cleanup(home);
    cleanup(wd);
  }
});

test("batch94: runEvalLoopAsync 起草/复用/排队与同步版等价", async () => {
  const homeAsync = tmpHome("nyra-b94-loop-async-");
  const homeSync = tmpHome("nyra-b94-loop-sync-");
  const wd = tmpWorkdir("nyra-b94-loop-wd-");
  try {
    const reportPath = writeLoopReport(wd);
    const first = await runEvalLoopAsync(homeAsync, wd, {
      reportPath, target: "docs/notes.md",
    });
    expect(first.reportId).toBe("ev-batch94");
    expect(first.clusters.map((c) => c.key))
      .toEqual(["browser:browser-dom-readback", "code:artifact-json"]);
    expect(first.drafted.length).toBe(2);
    expect(first.reused).toEqual([]);
    expect(first.rankedArms)
      .toEqual(["browser:browser-dom-readback", "code:artifact-json"]);
    const drafted = await listProposalsAsync(homeAsync);
    expect(drafted.length).toBe(2);
    for (const p of drafted) {
      expect(p.source.kind).toBe("eval-report");
      expect(p.source.ref).toContain("ev-batch94:");
      expect(p.status).toBe("draft");
      expect(p.target).toBe("docs/notes.md");
    }
    const recommended = drafted.find((p) => p.id === first.recommendedProposalId);
    expect(recommended?.armKey).toBe("browser:browser-dom-readback");
    // loop 只起草、不改目标文件。
    expect(existsSync(join(wd, "docs", "notes.md"))).toBe(false);

    // 同一份报告再跑：全部复用，不新起草。
    const second = await runEvalLoopAsync(homeAsync, wd, {
      reportPath, target: "docs/notes.md",
    });
    expect(second.drafted).toEqual([]);
    expect(second.reused.length).toBe(2);
    expect((await listProposalsAsync(homeAsync)).length).toBe(2);

    // 同步版在另一 home 上结果等价（簇/排队/起草数逐项一致）。
    const syncFirst = runEvalLoop(homeSync, wd, {
      reportPath, target: "docs/notes.md",
    });
    expect(syncFirst.clusters).toEqual(first.clusters);
    expect(syncFirst.rankedArms).toEqual(first.rankedArms);
    expect(syncFirst.drafted.length).toBe(first.drafted.length);
    expect(syncFirst.reused).toEqual(first.reused);
  } finally {
    cleanup(homeAsync);
    cleanup(homeSync);
    cleanup(wd);
  }
});

test("batch94: runEvalLoopAsync 坏目标文案同同步版", async () => {
  const home = tmpHome("nyra-b94-loop-target-");
  const wd = tmpWorkdir("nyra-b94-loop-target-wd-");
  try {
    const reportPath = writeLoopReport(wd);
    await expect(runEvalLoopAsync(home, wd, { reportPath, target: "MEMORY.md" }))
      .rejects.toThrow(/MEMORY\.md/);
    await expect(runEvalLoopAsync(home, wd, { reportPath, target: "/abs/path.md" }))
      .rejects.toThrow(/相对路径/);
    await expect(runEvalLoopAsync(home, wd, { reportPath, target: "docs/notes.txt" }))
      .rejects.toThrow(/\.md/);
    await expect(runEvalLoopAsync(home, wd, { reportPath, target: "" }))
      .rejects.toThrow(EvalLoopError);
    expect(() => runEvalLoop(home, wd, { reportPath, target: "MEMORY.md" }))
      .toThrow(/MEMORY\.md/);
  } finally {
    cleanup(home);
    cleanup(wd);
  }
});

test("batch94: handleOptimizeLoopAsync loop/arms/用法文案与同步版等价", async () => {
  const home = tmpHome("nyra-b94-loop-cli-");
  const wd = tmpWorkdir("nyra-b94-loop-cli-wd-");
  const origLog = console.log;
  let out = "";
  console.log = (...args: unknown[]) => { out += args.join(" ") + "\n"; };
  try {
    expect(await handleOptimizeLoopAsync(["arms"], home, wd)).toBe(0);
    expect(out).toContain("暂无 UCB 臂");
    out = "";
    const reportPath = writeLoopReport(wd);
    expect(await handleOptimizeLoopAsync(
      ["loop", "--eval-report", reportPath, "--target", "docs/notes.md"],
      home, wd,
    )).toBe(0);
    expect(out).toContain("评测报告 ev-batch94：2 个失败簇");
    expect(out).toContain("新起草提议 2 条");
    expect(out).toContain("下一步最值得批");
    expect(out).toContain("只起草、不改文件");
    out = "";
    expect(await handleOptimizeLoopAsync(["arms", "--json"], home, wd)).toBe(0);
    expect(out).toContain("code:artifact-json");
    // 同步版保留可用（arms 只读）。
    expect(handleOptimizeLoop(["arms"], home, wd)).toBe(0);
    await expect(handleOptimizeLoopAsync(["loop", "--target", "docs/notes.md"], home, wd))
      .rejects.toThrow("--eval-report");
    await expect(handleOptimizeLoopAsync(["bogus"], home, wd))
      .rejects.toThrow("用法：nyra optimize <loop|arms>");
    expect(() => handleOptimizeLoop(["bogus"], home, wd))
      .toThrow("用法：nyra optimize <loop|arms>");
  } finally {
    console.log = origLog;
    cleanup(home);
    cleanup(wd);
  }
});
