// tests/node/test-batch70-optimizer-async-tree.test.ts — 第 70 批子任务 2。
// optimizer 同步 verify runner 改 async 杀树：超时整组杀（含忽略
// SIGTERM 的孙进程）、输出封顶、stdin EOF、顺序/短路、重入守卫。
import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  proposeOptimization, decideProposal, applyProposal, verifyProposal,
  getProposal, defaultVerifyRunner, OptimizerError,
} from "../../src/optimizer.ts";

function tmpWorkdir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nyra-opt70-wd-"));
  mkdirSync(join(dir, "docs"), { recursive: true });
  mkdirSync(join(dir, "tests", "node"), { recursive: true });
  writeFileSync(join(dir, "docs", "notes.md"), "# 笔记\n", "utf-8");
  return dir;
}

function appliedProposal(home: string, wd: string, extra: Record<string, unknown> = {}) {
  const p = proposeOptimization(home, {
    target: "docs/notes.md", newText: "追加。", rationale: "测试",
    validationTests: ["tests/node/test-a.test.ts"],
    ...extra,
  } as never);
  decideProposal(home, p.id, "approved", "owner");
  applyProposal(home, p.id, wd);
  return p;
}

test("Batch70Optimizer.test_timeout_kills_term_ignoring_grandchild", async () => {
  if (process.platform === "win32") return;
  const wd = tmpWorkdir();
  writeFileSync(join(wd, "tests", "node", "test-hang.test.ts"), [
    'import { test, expect } from "bun:test";',
    'import { spawn } from "node:child_process";',
    'test("hang", async () => {',
    '  const script = "process.on(\'SIGTERM\',()=>{}); const fs=require(\'node:fs\'); setInterval(()=>fs.appendFileSync(\'heartbeat.txt\',\'x\\\\n\'),50);";',
    '  spawn(process.execPath, ["-e", script], { stdio: "ignore" });',
    '  await new Promise((r) => setTimeout(r, 30000));',
    '  expect(true).toBe(true);',
    '}, 60000);',
    "",
  ].join("\n"), "utf-8");
  const started = performance.now();
  const result = await defaultVerifyRunner(["tests/node/test-hang.test.ts"], 1200, wd);
  const elapsed = performance.now() - started;
  expect(result.ok).toBe(false);
  expect(result.output).toContain("验证超时");
  expect(elapsed).toBeLessThan(4500);
  const heartbeat = join(wd, "heartbeat.txt");
  expect(existsSync(heartbeat)).toBe(true);
  const size1 = statSync(heartbeat).size;
  await new Promise((r) => setTimeout(r, 700));
  expect(statSync(heartbeat).size).toBe(size1);
}, 30000);

test("Batch70Optimizer.test_real_pass_fail_and_stdin_eof", async () => {
  const wd = tmpWorkdir();
  writeFileSync(join(wd, "tests", "node", "test-pass.test.ts"), [
    'import { test, expect } from "bun:test";',
    'test("pass", async () => {',
    '  const chunks: Buffer[] = [];',
    '  for await (const c of process.stdin) chunks.push(c as Buffer);',
    '  expect(chunks.length).toBe(0);',
    '  expect(1).toBe(1);',
    '});',
    "",
  ].join("\n"), "utf-8");
  writeFileSync(join(wd, "tests", "node", "test-fail.test.ts"), [
    'import { test, expect } from "bun:test";',
    'test("fail", () => { expect(1).toBe(2); });',
    "",
  ].join("\n"), "utf-8");
  expect((await defaultVerifyRunner(["tests/node/test-pass.test.ts"], 30000, wd)).ok).toBe(true);
  expect((await defaultVerifyRunner(["tests/node/test-fail.test.ts"], 30000, wd)).ok).toBe(false);
  expect(await defaultVerifyRunner([], 30000, wd)).toEqual({ ok: true, output: "（无测试文件，跳过）" });
}, 60000);

test("Batch70Optimizer.test_output_cap_and_bad_workdir", async () => {
  const wd = tmpWorkdir();
  writeFileSync(join(wd, "tests", "node", "test-loud.test.ts"), [
    'import { test, expect } from "bun:test";',
    'test("loud", () => { console.log("x".repeat(17 * 1024 * 1024)); expect(true).toBe(true); });',
    "",
  ].join("\n"), "utf-8");
  const loud = await defaultVerifyRunner(["tests/node/test-loud.test.ts"], 30000, wd);
  expect(loud.ok).toBe(false);
  expect(loud.output).not.toContain("验证超时");
  expect(loud.output.length).toBeLessThanOrEqual(4000);
  const bad = await defaultVerifyRunner(["tests/node/test-loud.test.ts"], 30000, join(wd, "missing-dir"));
  expect(bad.ok).toBe(false);
}, 60000);

test("Batch70Optimizer.test_order_short_circuit_and_runner_reject", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-opt70-"));
  const wd = tmpWorkdir();
  const p = appliedProposal(home, wd, { holdoutTests: ["tests/node/test-b.test.ts"] });
  const calls: string[] = [];
  const v = await verifyProposal(home, p.id, wd, {
    runner: async (files) => { calls.push(files[0]!); return { ok: false, output: "fail" }; },
  });
  expect(calls).toEqual(["tests/node/test-a.test.ts"]);
  expect(v.holdout.ran).toBe(false);

  const p2 = appliedProposal(home, wd);
  let thrown: unknown = null;
  try {
    await verifyProposal(home, p2.id, wd, {
      runner: async () => { throw new Error("runner exploded"); },
    });
  } catch (err) { thrown = err; }
  expect((thrown as Error).message).toContain("runner exploded");
  // runner 抛错不回滚、不标 failed：提议保持 applied 等人工处理。
  expect(getProposal(home, p2.id).status).toBe("applied");
  expect(readFileSync(join(wd, "docs", "notes.md"), "utf-8")).toContain("追加。");
});

test("Batch70Optimizer.test_same_proposal_reentrancy_guard", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-opt70-"));
  const wd = tmpWorkdir();
  const p = appliedProposal(home, wd);
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const first = verifyProposal(home, p.id, wd, {
    runner: async () => { await gate; return { ok: true, output: "ok" }; },
  });
  let thrown: unknown = null;
  try {
    await verifyProposal(home, p.id, wd, { runner: async () => ({ ok: true, output: "ok" }) });
  } catch (err) { thrown = err; }
  expect(thrown).toBeInstanceOf(OptimizerError);
  expect((thrown as Error).message).toContain("正在验证");
  release();
  const v = await first;
  expect(v.proposal.status).toBe("released");
});

test("Batch70Optimizer.test_no_spawn_sync_left", () => {
  const src = readFileSync(join(process.cwd(), "src", "optimizer.ts"), "utf-8");
  expect(src).not.toContain("spawnSync(");
  expect(src).not.toMatch(/import \{[^}]*spawnSync/);
  expect(src).toContain("treeSpawnOptions()");
  expect(src).toContain("killProcessTreeEscalating(child.pid");
});
