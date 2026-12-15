// tests/node/test-batch69-async-spawn-tree.test.ts — 第 69 批守卫（子任务 4/4）。
// runs 验证命令 spawnSync → async spawn + 进程组杀树：超时整组杀
// （含忽略 SIGTERM 的孙进程，宽限后 SIGKILL），且正常输出/退出码/
// 信号死亡/stdin EOF 语义与旧 spawnSync 一致。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runVerifyCommand } from "../../src/runs.ts";
import { newToolContext } from "../../src/tools.ts";

const POSIX = process.platform !== "win32";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("Batch69VerifyTreeTest.test_timeout_kills_grandchild_heartbeat", async () => {
  if (!POSIX) return; // Windows 走 taskkill /T，本心跳脚本按 POSIX shell 写
  const wd = mkdtempSync(join(tmpdir(), "nyra-verify-tree-"));
  // 孙进程忽略 SIGTERM、每 50ms 写心跳：只杀 shell（旧 spawnSync）
  // 或只发 TERM 都会让它活下来继续写。
  writeFileSync(
    join(wd, "grandchild.js"),
    [
      "const fs = require('fs');",
      "process.on('SIGTERM', () => {});",
      "const f = process.argv[2];",
      "const beat = () => { try { fs.writeFileSync(f, String(Date.now())); } catch {} };",
      "beat(); setInterval(beat, 50);",
    ].join("\n"),
  );
  const ctx = newToolContext({ workdir: wd, mode: "full", interactive: false });
  const started = Date.now();
  const result = await runVerifyCommand(ctx, "node grandchild.js heartbeat.txt & wait", 1);
  const elapsed = Date.now() - started;
  expect(result.timeout).toBe(true);
  expect(result.passed).toBe(false);
  expect(result.exit_code).toBeNull();
  // 1 秒超时 + 1 秒宽限后整组 SIGKILL 才收尾，不应拖到硬截止之后太久。
  expect(elapsed).toBeLessThan(4500);
  const heartbeat = join(wd, "heartbeat.txt");
  expect(existsSync(heartbeat)).toBe(true);
  const first = readFileSync(heartbeat, "utf-8");
  await sleep(500);
  expect(readFileSync(heartbeat, "utf-8")).toBe(first);
});

test("Batch69VerifyTreeTest.test_output_and_exit_code_unchanged", async () => {
  const ctx = newToolContext({ workdir: tmpdir(), mode: "full", interactive: false });
  const cmd = POSIX ? "echo out; echo err >&2; exit 3" : "echo out& echo err 1>&2& exit 3";
  const result = await runVerifyCommand(ctx, cmd, 30);
  expect(result.exit_code).toBe(3);
  expect(result.passed).toBe(false);
  expect(result.timeout).toBeUndefined();
  expect(result.output).toContain("out");
  expect(result.output).toContain("标准错误：");
  expect(result.output).toContain("err");
  const ok = await runVerifyCommand(ctx, "echo hi", 30);
  expect(ok.exit_code).toBe(0);
  expect(ok.passed).toBe(true);
  expect(ok.output).toContain("hi");
});

test("Batch69VerifyTreeTest.test_stdin_eof_and_signal_death", async () => {
  if (!POSIX) return;
  const ctx = newToolContext({ workdir: tmpdir(), mode: "full", interactive: false });
  // 旧 spawnSync 无 input 时 stdin 立得 EOF：cat 不应挂到超时。
  const cat = await runVerifyCommand(ctx, "cat; echo done", 10);
  expect(cat.exit_code).toBe(0);
  expect(cat.output).toContain("done");
  // 被信号杀死：exit_code null、未通过、不标超时。
  const sig = await runVerifyCommand(ctx, "kill -TERM $$", 10);
  expect(sig.exit_code).toBeNull();
  expect(sig.passed).toBe(false);
  expect(sig.timeout).toBeUndefined();
});

test("Batch69VerifyTreeTest.test_runs_no_longer_uses_spawn_sync", () => {
  const src = readFileSync(join(process.cwd(), "src", "runs.ts"), "utf-8");
  expect(src).not.toMatch(/import \{ spawnSync/);
  expect(src).not.toMatch(/=\s*spawnSync\(/);
  expect(src).toContain("killProcessTreeEscalating");
  expect(src).toContain("treeSpawnOptions()");
});
