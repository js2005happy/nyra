// tests/node/test-session-hooks.test.ts — SessionStart/SessionEnd 会话钩子接线（调研报告第 1 项）。
// CLI REPL 与网关会话生命周期触发点；用临时 home + 假 .sh 钩子脚本记录调用，
// 禁止依赖真实用户 home。超时约定与 runHooks 一致：config.json hooks.timeout_ms
//（默认 10 秒，夹到 1–120 秒），fail-open，退出码 2 在这两个事件上只通知不拦截。
import { test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, writeFileSync, mkdirSync, chmodSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { Gateway } from "../../src/gateway.ts";
import { echoProvider } from "./fake-provider.ts";

const savedHooksEnv = process.env.NYRA_HOOKS;

beforeEach(() => {
  delete process.env.NYRA_HOOKS;
});

afterEach(() => {
  if (savedHooksEnv === undefined) delete process.env.NYRA_HOOKS;
  else process.env.NYRA_HOOKS = savedHooksEnv;
});

function tmpDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function waitFor(fn: () => boolean, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (fn()) return;
    if (Date.now() - start > timeoutMs) throw new Error("等待超时");
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function waitRunDone(run: { status: string }, timeoutMs = 10000): Promise<void> {
  await waitFor(() => run.status === "done" || run.status === "error", timeoutMs);
}

/** 在 <home>/hooks/<event>.d/ 下写一个可执行钩子脚本（路径可写死在脚本里）。 */
function writeHook(home: string, event: "SessionStart" | "SessionEnd", name: string, body: string): string {
  const dir = join(home, "hooks", `${event}.d`);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, body, "utf-8");
  chmodSync(path, 0o755);
  return path;
}

function markerLines(path: string): string[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf-8").split("\n").filter((l) => l.trim() !== "");
}

function makeGateway(home: string, workdir: string) {
  return new Gateway({
    home, workdir, mode: "full",
    providerFactory: () => echoProvider(),
    config: { mcp_enabled: false, fallback_enabled: false },
  });
}

test("网关会话钩子：新建会话触发 SessionStart，关停触发 SessionEnd", async () => {
  const home = tmpDir("nyra-gw-hooks-home-");
  const workdir = tmpDir("nyra-gw-hooks-wd-");
  const marker = join(workdir, "hooks.log");
  writeHook(home, "SessionStart", "log.sh", `#!/bin/sh\necho start >> "${marker}"\nexit 0\n`);
  writeHook(home, "SessionEnd", "log.sh", `#!/bin/sh\necho end >> "${marker}"\nexit 0\n`);
  const gw = makeGateway(home, workdir);
  gw.newSession();
  await waitFor(() => markerLines(marker).includes("start"));
  expect(markerLines(marker)).toEqual(["start"]);
  await gw.stop();
  expect(markerLines(marker)).toEqual(["start", "end"]);
});

test("网关会话钩子：同一会话多次 send 只触发一次 SessionStart", async () => {
  const home = tmpDir("nyra-gw-hooks-home-");
  const workdir = tmpDir("nyra-gw-hooks-wd-");
  const marker = join(workdir, "hooks.log");
  writeHook(home, "SessionStart", "log.sh", `#!/bin/sh\necho start >> "${marker}"\nexit 0\n`);
  const gw = makeGateway(home, workdir);
  const id = gw.newSession();
  const run1 = gw.send(id, "你好");
  await waitRunDone(run1);
  expect(run1.status).toBe("done");
  const run2 = gw.send(id, "再说一遍");
  await waitRunDone(run2);
  expect(run2.status).toBe("done");
  await waitFor(() => markerLines(marker).length >= 1);
  // 给 fire-and-forget 的钩子留半秒，确认没有第二遍。
  await new Promise((r) => setTimeout(r, 500));
  expect(markerLines(marker)).toEqual(["start"]);
  await gw.stop();
});

test("网关会话钩子：无钩子时新建、发送、关停都不阻塞", async () => {
  const home = tmpDir("nyra-gw-hooks-home-");
  const workdir = tmpDir("nyra-gw-hooks-wd-");
  const started = Date.now();
  const gw = makeGateway(home, workdir);
  const id = gw.newSession();
  const run = gw.send(id, "你好");
  await waitRunDone(run);
  expect(run.status).toBe("done");
  await gw.stop();
  expect(Date.now() - started).toBeLessThan(10000);
});

test("网关会话钩子：SessionStart 钩子超时不阻塞 send", async () => {
  const home = tmpDir("nyra-gw-hooks-home-");
  const workdir = tmpDir("nyra-gw-hooks-wd-");
  const marker = join(workdir, "hooks.log");
  // 先记 start 再睡 30 秒、睡完才记 end：主流程不等它睡完（timeout_ms=1000
  // 时杀掉）。原墙钟断言 <15000 是死守卫——waitRunDone 上限 10 秒、bunfig
  // 框架超时 15 秒都排在它前面，永远轮不到它判失败。改断言事件事实：
  // send 已完成时 marker 恰为 ["start"]（start 在 sleep 前写、end 在 30 秒
  // 后才写，send 完成时不可能已有 end；若主流程真等钩子睡完，end 必出现）。
  writeHook(home, "SessionStart", "slow.sh", `#!/bin/sh\necho start >> "${marker}"\nsleep 30\necho end >> "${marker}"\nexit 0\n`);
  writeFileSync(join(home, "config.json"), JSON.stringify({ hooks: { timeout_ms: 1000 } }), "utf-8");
  const gw = makeGateway(home, workdir);
  const id = gw.newSession();
  const run = gw.send(id, "你好");
  await waitRunDone(run);
  expect(run.status).toBe("done");
  // 钩子是异步触发的，send 完成时 start 可能还没落盘：先等它出现再断言
  // 恰为 ["start"]。waitFor 上限 10 秒远小于 sleep 的 30 秒，等的期间 end
  // 不可能出现，不引入新竞态。
  await waitFor(() => markerLines(marker).includes("start"));
  expect(markerLines(marker)).toEqual(["start"]);
  await gw.stop();
});

test("网关会话钩子：SessionEnd 钩子退出码 2 也不拦截关停", async () => {
  const home = tmpDir("nyra-gw-hooks-home-");
  const workdir = tmpDir("nyra-gw-hooks-wd-");
  const marker = join(workdir, "hooks.log");
  writeHook(home, "SessionStart", "log.sh", `#!/bin/sh\necho start >> "${marker}"\nexit 0\n`);
  writeHook(home, "SessionEnd", "nope.sh", `#!/bin/sh\necho end >> "${marker}"\nexit 2\n`);
  const gw = makeGateway(home, workdir);
  gw.newSession();
  await waitFor(() => markerLines(marker).includes("start"));
  const started = Date.now();
  await gw.stop();
  expect(markerLines(marker)).toEqual(["start", "end"]);
  expect(Date.now() - started).toBeLessThan(10000);
});

/** 以子进程跑一次 CLI REPL：管道喂 /exit，ollama provider 不需要真实凭证、不联网。 */
function runReplCli(home: string, workdir: string, input: string, timeoutMs = 60000) {
  const env: Record<string, string | undefined> = { ...process.env, HOME: home, NYRA_HOME: join(home, ".nyra") };
  delete env.NYRA_HOOKS;
  // 沙箱环境变量可能被外层带进来：REPL 钩子测试不关心沙箱，清掉避免 fail-closed 干扰。
  for (const k of ["NYRA_SANDBOX", "ANGEL_SANDBOX", "NYRA_SANDBOX_MODE", "ANGEL_SANDBOX_MODE"]) delete env[k];
  return spawnSync("bun", ["run", join(process.cwd(), "src/cli.ts"), "--provider", "ollama", "--workdir", workdir], {
    cwd: process.cwd(),
    env: env as Record<string, string>,
    input,
    encoding: "utf-8",
    timeout: timeoutMs,
  });
}

test("网关会话钩子：逐会话关闭触发 SessionEnd，关停时不再重复触发", async () => {
  const home = tmpDir("nyra-gw-hooks-home-");
  const workdir = tmpDir("nyra-gw-hooks-wd-");
  const marker = join(workdir, "hooks.log");
  writeHook(home, "SessionStart", "log.sh", `#!/bin/sh\necho start >> "${marker}"\nexit 0\n`);
  writeHook(home, "SessionEnd", "log.sh", `#!/bin/sh\necho end >> "${marker}"\nexit 0\n`);
  const gw = makeGateway(home, workdir);
  const id = gw.newSession();
  await waitFor(() => markerLines(marker).includes("start"));
  expect(await gw.closeSession(id)).toBe("closed");
  expect(markerLines(marker)).toEqual(["start", "end"]);
  // 已关闭的 live 会话从表里删掉；该会话从未落盘，再关就是“不存在”。
  expect(await gw.closeSession(id)).toBe("unknown");
  // 关停时不再为它重复触发 SessionEnd。
  await gw.stop();
  expect(markerLines(marker)).toEqual(["start", "end"]);
});

test("网关会话钩子：关闭不存在的会话返回 unknown，关闭运行中的会话返回 running", async () => {
  const home = tmpDir("nyra-gw-hooks-home-");
  const workdir = tmpDir("nyra-gw-hooks-wd-");
  const gw = makeGateway(home, workdir);
  expect(await gw.closeSession("doesnotexist123")).toBe("unknown");
  // 慢 provider：chat 睡 2 秒，让 send 处于 running 时去关。
  const slow = {
    name: "slow", model: "slow-1", baseUrl: "https://slow.example.com/v1",
    hasCredentials: () => true,
    async chat(): Promise<Record<string, unknown>> {
      await new Promise((r) => setTimeout(r, 2000));
      return { choices: [{ message: { role: "assistant", content: "好了" } }] };
    },
    async listModels(): Promise<string[]> { return ["slow-1"]; },
    redact: (t: string) => t,
  };
  const gw2 = new Gateway({
    home, workdir, mode: "full",
    providerFactory: () => slow,
    config: { mcp_enabled: false, fallback_enabled: false },
  });
  const id = gw2.newSession();
  const run = gw2.send(id, "你好");
  expect(run.status).toBe("running");
  expect(await gw2.closeSession(id)).toBe("running");
  await waitRunDone(run);
  expect(run.status).toBe("done");
  expect(await gw2.closeSession(id)).toBe("closed");
  await gw.stop();
  await gw2.stop();
});

/** 以子进程跑一次 CLI 一次性任务：ollama provider 不需要真实凭证、不联网。 */
function runOneShotCli(home: string, workdir: string, task: string, timeoutMs = 60000) {
  const env: Record<string, string | undefined> = { ...process.env, HOME: home, NYRA_HOME: join(home, ".nyra") };
  delete env.NYRA_HOOKS;
  // 沙箱环境变量可能被外层带进来：一次性钩子测试不关心沙箱，清掉避免 fail-closed 干扰。
  for (const k of ["NYRA_SANDBOX", "ANGEL_SANDBOX", "NYRA_SANDBOX_MODE", "ANGEL_SANDBOX_MODE"]) delete env[k];
  return spawnSync("bun", ["run", join(process.cwd(), "src/cli.ts"), "--provider", "ollama", "--workdir", workdir, task], {
    cwd: process.cwd(),
    env: env as Record<string, string>,
    input: "",
    encoding: "utf-8",
    timeout: timeoutMs,
  });
}

test("CLI 一次性任务会话钩子：任务开始触发 SessionStart，结束触发 SessionEnd", () => {
  const home = tmpDir("nyra-oneshot-hooks-home-");
  const nyraHome = join(home, ".nyra");
  const workdir = tmpDir("nyra-oneshot-hooks-wd-");
  const marker = join(workdir, "hooks.log");
  writeHook(nyraHome, "SessionStart", "log.sh", `#!/bin/sh\necho start >> "${marker}"\nexit 0\n`);
  writeHook(nyraHome, "SessionEnd", "log.sh", `#!/bin/sh\necho end >> "${marker}"\nexit 0\n`);
  // 本机无 ollama 服务，模型调用会失败，但会话钩子与任务成败无关：
  // 开始/结束各触发一次，退出码只反映任务本身的失败。
  const r = runOneShotCli(home, workdir, "说你好");
  expect(typeof r.status).toBe("number");
  expect(markerLines(marker)).toEqual(["start", "end"]);
}, 60000);

test("CLI REPL 会话钩子：启动触发 SessionStart，/exit 触发 SessionEnd", () => {
  const home = tmpDir("nyra-repl-hooks-home-");
  const nyraHome = join(home, ".nyra");
  const workdir = tmpDir("nyra-repl-hooks-wd-");
  const marker = join(workdir, "hooks.log");
  writeHook(nyraHome, "SessionStart", "log.sh", `#!/bin/sh\necho start >> "${marker}"\nexit 0\n`);
  writeHook(nyraHome, "SessionEnd", "log.sh", `#!/bin/sh\necho end >> "${marker}"\nexit 0\n`);
  const r = runReplCli(home, workdir, "/exit\n");
  expect(r.status).toBe(0);
  expect(markerLines(marker)).toEqual(["start", "end"]);
}, 30000);

test("CLI REPL 会话钩子：无钩子时 /exit 快速退出", () => {
  const home = tmpDir("nyra-repl-hooks-home-");
  const workdir = tmpDir("nyra-repl-hooks-wd-");
  const started = Date.now();
  const r = runReplCli(home, workdir, "/exit\n");
  expect(r.status).toBe(0);
  // 墙钟阈值 30 秒不变；用例显式超时放宽到 60 秒，与 runReplCli 的
  // spawnSync 超时（默认 60 秒）对齐——否则慢机器上框架 30 秒先判超时，
  // 掩盖子进程到底是慢还是真挂死。
  expect(Date.now() - started).toBeLessThan(30000);
}, 60000);

test("CLI REPL 会话钩子：会话钩子超时不阻塞启动与退出", () => {
  const home = tmpDir("nyra-repl-hooks-home-");
  const nyraHome = join(home, ".nyra");
  const workdir = tmpDir("nyra-repl-hooks-wd-");
  const marker = join(workdir, "hooks.log");
  writeHook(nyraHome, "SessionStart", "slow.sh", `#!/bin/sh\necho start >> "${marker}"\nsleep 30\nexit 0\n`);
  writeHook(nyraHome, "SessionEnd", "slow.sh", `#!/bin/sh\necho end >> "${marker}"\nsleep 30\nexit 0\n`);
  writeFileSync(join(nyraHome, "config.json"), JSON.stringify({ hooks: { timeout_ms: 1000 } }), "utf-8");
  const started = Date.now();
  const r = runReplCli(home, workdir, "/exit\n");
  expect(r.status).toBe(0);
  expect(markerLines(marker)).toEqual(["start", "end"]);
  // 两个钩子各睡 30 秒：若阻塞，主流程至少 60 秒；超时杀掉后只需约 3 秒。
  expect(Date.now() - started).toBeLessThan(20000);
}, 30000);
