// tests/node/test-batch73-probe-async.test.ts — 第 73 批子任务 C。
// agent.ts worktree git 同步调用改 async；eigenflux / providers /
// browserUse / eval 版本探针同步调用清扫：async 链路改 async spawn
// + 进程组升级杀 + 信号登记，同步契约钉住的保留 + 超时封顶 +
// 备 async 变体。全部用临时目录与假脚本，不碰真 CLI / 真浏览器。
import { test, expect } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWorktreeGitAsync, WORKTREE_GIT_PROBE_TIMEOUT_MS } from "../../src/agent.ts";
import {
  defaultRunProbeAsync, doctorAsync, onboardingStepsAsync, homeForAgent,
} from "../../src/eigenflux.ts";
import {
  codexAvailable, codexAvailableAsync, resetCodexCache, runCodexProbeAsync,
} from "../../src/providers.ts";
import {
  defaultWhichAsync, findBrowserExecutable, findBrowserExecutableAsync,
} from "../../src/browserUse.ts";
import { runEvalProbeAsync } from "../../src/eval/live.ts";
import { DeepSeekConnectorProvider } from "../../src/eval/apiProvider.ts";

function tmpDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function gitSync(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} 失败：${r.stderr}`);
}

function writeScript(dir: string, name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`, "utf-8");
  chmodSync(path, 0o755);
  return path;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("Batch73.test_agent_worktree_git_async_real_repo", async () => {
  const repo = tmpDir("nyra-b73-repo-");
  const wt = tmpDir("nyra-b73-wt-");
  try {
    gitSync(repo, "init", "-q");
    gitSync(repo, "config", "user.email", "t@example.com");
    gitSync(repo, "config", "user.name", "t");
    writeFileSync(join(repo, "a.txt"), "base\n");
    gitSync(repo, "add", ".");
    gitSync(repo, "commit", "-qm", "init");

    const probe = await runWorktreeGitAsync(["rev-parse", "--git-dir"], repo, WORKTREE_GIT_PROBE_TIMEOUT_MS);
    expect(probe.status).toBe(0);
    const notRepo = await runWorktreeGitAsync(["rev-parse", "--git-dir"], wt, WORKTREE_GIT_PROBE_TIMEOUT_MS);
    expect(notRepo.status).not.toBe(0);

    const add = await runWorktreeGitAsync(["worktree", "add", "--detach", "--", wt, "HEAD"], repo, 120_000);
    expect(add.status).toBe(0);
    expect(existsSync(join(wt, "a.txt"))).toBe(true);
    writeFileSync(join(wt, "b.txt"), "new\n");
    const st = await runWorktreeGitAsync(["status", "--porcelain"], wt, 30_000);
    expect(st.status).toBe(0);
    expect(st.stdout).toContain("b.txt");
    const remove = await runWorktreeGitAsync(["worktree", "remove", "--force", "--", wt], repo, 60_000);
    expect(remove.status).toBe(0);
    expect(existsSync(wt)).toBe(false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(wt, { recursive: true, force: true });
  }
}, 30000);

test("Batch73.test_eigenflux_async_probe_doctor_onboarding", async () => {
  if (process.platform === "win32") return; // shebang 假脚本
  const root = tmpDir("nyra-b73-eigen-");
  try {
    const home = homeForAgent({ root });
    const fake = writeScript(root, "fake-eigenflux.sh", [
      'if [ "$3" = "version" ]; then echo "EigenFlux v2.3.4"; exit 0; fi',
      'echo "/somewhere/skills"',
      "exit 0",
    ].join("\n"));
    const probe = await defaultRunProbeAsync(fake, home, ["version"]);
    expect(probe.status).toBe("ok");
    expect(probe.version).toBe("2.3.4");
    // 白名单外与缺失二进制映射同同步版。
    expect((await defaultRunProbeAsync(fake, home, ["login"])).reason).toBe("ProbeNotAllowed");
    expect((await defaultRunProbeAsync("/nonexistent/eigenflux", home, ["version"])).reason).toBe("ENOENT");

    const report = await doctorAsync({ root, check: true }, { findCli: () => fake });
    expect(report.status).toBe("local_cli_verified");
    expect(report.diagnostics?.version.version).toBe("2.3.4");
    const steps = await onboardingStepsAsync({ root, check: true }, { findCli: () => fake });
    expect(steps.steps.find((s) => s.id === "skills_installed")?.status).toBe("ready");
    expect(steps.onboardingComplete).toBe(false);
    // 未 check 不碰 CLI。
    expect((await doctorAsync({ root }, { findCli: () => { throw new Error("不该调"); } })).status).toBe("not_checked");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test("Batch73.test_eigenflux_async_probe_timeout_kills_tree", async () => {
  if (process.platform === "win32") return; // 进程组语义
  const root = tmpDir("nyra-b73-eigen-timeout-");
  try {
    const home = homeForAgent({ root });
    const heartbeat = join(root, "heartbeat.txt");
    // 孙进程忽略 SIGTERM 每 50ms 写心跳：只杀直接子进程（旧
    // spawnSync）时它会活下来继续写；进程组升级杀应整组收掉。
    const fake = writeScript(root, "fake-eigenflux.sh", [
      `(trap '' TERM; while true; do echo x >> ${JSON.stringify(heartbeat)}; sleep 0.05; done) &`,
      "sleep 30",
    ].join("\n"));
    const started = Date.now();
    const probe = await defaultRunProbeAsync(fake, home, ["version"], 400);
    expect(probe.status).toBe("failed");
    expect(probe.reason).toBe("TimeoutExpired");
    expect(Date.now() - started).toBeLessThan(10000);
    await sleep(300);
    const size1 = existsSync(heartbeat) ? readFileSync(heartbeat, "utf-8").length : 0;
    await sleep(400);
    const size2 = existsSync(heartbeat) ? readFileSync(heartbeat, "utf-8").length : 0;
    expect(size2).toBe(size1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test("Batch73.test_codex_available_async_and_sync_share_cache", async () => {
  if (process.platform === "win32") return; // shebang 假脚本
  const dir = tmpDir("nyra-b73-codex-");
  try {
    const bin = writeScript(dir, "codex", [
      'if [ "$1" = "--version" ]; then echo "codex 0.200.0"; exit 0; fi',
      'if [ "$1" = "login" ]; then echo "Logged in"; exit 0; fi',
      "exit 1",
    ].join("\n"));
    resetCodexCache();
    expect(await codexAvailableAsync(bin)).toBe(true);
    // 同一 TTL 缓存：同步版直接命中，不再 spawn。
    expect(codexAvailable(bin)).toBe(true);
    const probe = await runCodexProbeAsync(bin, ["--version"]);
    expect(probe.status).toBe(0);
    expect(probe.stdout).toContain("0.200.0");
    // 超时封顶：假脚本睡 30 秒，注入 300ms 应快速回 status=null。
    const slow = writeScript(dir, "codex-slow", "sleep 30");
    const started = Date.now();
    const timed = await runCodexProbeAsync(slow, ["--version"], 300);
    expect(timed.status).toBeNull();
    expect(Date.now() - started).toBeLessThan(10000);
  } finally {
    resetCodexCache();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

test("Batch73.test_browser_which_async_and_find_async", async () => {
  // 白名单外名字直接 null，不 spawn。
  expect(await defaultWhichAsync("not-a-browser", process.platform)).toBeNull();
  // 白名单内：找到回路径、找不到回 null，都不抛。
  const found = await defaultWhichAsync("chromium", process.platform);
  expect(found === null || typeof found === "string").toBe(true);
  // async 版注入同步 which 照常工作；whichAsync 优先。
  const viaSync = await findBrowserExecutableAsync("chrome", {
    platform: "linux",
    pathExists: () => false,
    which: (name) => (name === "chromium" ? "/usr/bin/chromium" : null),
  });
  expect(viaSync).toBe("/usr/bin/chromium");
  const viaAsync = await findBrowserExecutableAsync("edge", {
    platform: "linux",
    pathExists: () => false,
    which: () => "/should/not/win",
    whichAsync: async (name) => (name === "microsoft-edge" ? "/usr/bin/microsoft-edge" : null),
  });
  expect(viaAsync).toBe("/usr/bin/microsoft-edge");
  // 同步契约保留：常规路径命中不走 which。
  expect(findBrowserExecutable("chrome", {
    platform: "darwin",
    pathExists: () => true,
    which: () => { throw new Error("不该调"); },
  })).toContain("Google Chrome");
}, 30000);

test("Batch73.test_eval_probe_async_timeout_and_overflow", async () => {
  const ok = await runEvalProbeAsync(process.execPath, ["--version"], { timeoutMs: 5000, maxBuffer: 64 * 1024 });
  expect(ok.error).toBe(false);
  expect(ok.status).toBe(0);
  expect(ok.stdout.trim().length).toBeGreaterThan(0);

  const started = Date.now();
  const timed = await runEvalProbeAsync(
    process.execPath,
    ["-e", "setTimeout(() => {}, 30000)"],
    { timeoutMs: 300, maxBuffer: 64 * 1024 },
  );
  expect(timed.error).toBe(true);
  expect(timed.status).toBeNull();
  expect(Date.now() - started).toBeLessThan(10000);

  const overflow = await runEvalProbeAsync(
    process.execPath,
    ["-e", "process.stdout.write('x'.repeat(100000))"],
    { timeoutMs: 5000, maxBuffer: 1024 },
  );
  expect(overflow.error).toBe(true);
  expect(overflow.status).toBeNull();

  const missing = await runEvalProbeAsync("/nonexistent/eval-probe-bin", ["--version"], { timeoutMs: 5000, maxBuffer: 1024 });
  expect(missing.error).toBe(true);
  expect(missing.status).toBeNull();
}, 30000);

test("Batch73.test_eval_api_provider_list_models_async", async () => {
  if (process.platform === "win32") return; // python3 助手脚本
  const dir = tmpDir("nyra-b73-api-");
  try {
    const helper = join(dir, "helper.py");
    writeFileSync(helper, [
      "import json, sys",
      "if sys.argv[1] == 'models':",
      "    print(json.dumps({'data': [{'id': 'deepseek-flash'}, {'id': 'deepseek-v4-pro'}]}))",
      "else:",
      "    sys.exit(1)",
      "",
    ].join("\n"), "utf-8");
    const provider = new DeepSeekConnectorProvider(helper, "deepseek-flash");
    expect(await provider.listModels()).toEqual(["deepseek-flash", "deepseek-v4-pro"]);
    const bad = new DeepSeekConnectorProvider(join(dir, "missing.py"), "deepseek-flash");
    await expect(bad.listModels(5)).rejects.toThrow("models 调用失败");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

test("Batch73.test_sync_calls_registered_and_async_wiring", () => {
  const read = (rel: string) => readFileSync(join(import.meta.dir, "../..", rel), "utf-8");
  // agent / eval：同步调用清零（只许注释提及，不许 import/调用）。
  for (const rel of ["src/agent.ts", "src/eval/live.ts", "src/eval/apiProvider.ts"]) {
    const src = read(rel);
    expect(src).not.toMatch(/import \{[^}]*spawnSync/);
    expect(src).not.toMatch(/=\s*spawnSync\(|await spawnSync\(|return spawnSync\(/);
  }
  // 保留的同步探针全部带超时封顶常量。
  expect(read("src/eigenflux.ts")).toContain("timeout: capProbeTimeoutMs(timeoutMs)");
  expect(read("src/providers.ts")).toContain("timeout: CODEX_PROBE_TIMEOUT_MS");
  expect(read("src/browserUse.ts")).toContain("timeout: WHICH_TIMEOUT_MS");
  // async 链路接线：chat / ensureBrowser 走 async 变体。
  expect(read("src/providers.ts")).toContain("await codexAvailableAsync()");
  expect(read("src/browserUse.ts")).toContain("await findBrowserExecutableAsync(kind, opts.discoveryDeps)");
  // 进程组升级杀 + 信号登记在每个新 async 探针里。
  for (const rel of ["src/agent.ts", "src/eigenflux.ts", "src/providers.ts", "src/browserUse.ts", "src/eval/live.ts", "src/eval/apiProvider.ts"]) {
    const src = read(rel);
    expect(src).toContain("killProcessTreeEscalating");
    expect(src).toContain("registerTrackedProcessTree");
    expect(src).toContain("treeSpawnOptions()");
  }
});
