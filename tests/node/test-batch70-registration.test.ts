// tests/node/test-batch70-registration.test.ts — 第 70 批子任务 1。
// detached 拉起处批量登记信号转发：逐处源码指纹 + 明确不登记的
// 长驻/交互进程负断言 + MCP 长驻服务器被杀后懒重启行为。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MCPClient, MCPServerConfig } from "../../src/mcp.ts";
import { killTrackedProcessTrees, trackedProcessTrees } from "../../src/procTree.ts";
import { writeFakeMcpServer as fakeServerPath } from "./fake-mcp-server.ts";

const root = process.cwd();
const readSrc = (p: string) => readFileSync(join(root, "src", p), "utf-8");
const readRoot = (p: string) => readFileSync(join(root, p), "utf-8");

test("Batch70Registration.test_all_detached_sites_registered", () => {
  const expected: Array<[string, string]> = [
    ["sandbox.ts", '"bwrap"'],
    ["commandBackends.ts", '"command-backend"'],
    ["execDaemon.ts", '"exec-daemon"'],
    ["providers.ts", '"codex"'],
    ["knowledgeFetch.ts", '"knowledge-chrome"'],
    ["computer.ts", '"computer"'],
    ["windowsSandbox.ts", '"windows-sandbox"'],
    ["runs.ts", '"verify"'],
    ["editorBridge.ts", '"editor-ask"'],
    ["mcp.ts", '"mcp"'],
    ["optimizer.ts", '"optimizer-verify"'],
  ];
  for (const [file, label] of expected) {
    expect(readSrc(file)).toContain(`registerTrackedProcessTree(child, ${label})`);
  }
  // tools shell 两处（流式 + 非流式）。
  const tools = readSrc("tools.ts");
  expect(tools.match(/registerTrackedProcessTree\(child, "shell"\)/g)?.length).toBe(2);
  expect(tools).not.toContain('detached: process.platform !== "win32"');
  // eval live 两处 + apiProvider。
  const live = readSrc("eval/live.ts");
  expect(live).toContain('registerTrackedProcessTree(child, "eval-worker")');
  expect(live).toContain('registerTrackedProcessTree(child, "eval-browser")');
  const api = readSrc("eval/apiProvider.ts");
  expect(api).toContain('registerTrackedProcessTree(child, "eval-api")');
  expect(api).toContain('killProcessTree(child, "SIGKILL")');
  // eval 入口与 worker 都装转发器（不经 cli main；worker 是组长，
  // Chromium 另一组，父组杀不到，须 worker 自己转发）。
  expect(readRoot("scripts/eval.ts")).toContain("installTrackedProcessTreeSignalForwarding()");
  expect(readRoot("scripts/eval/worker.ts")).toContain("installTrackedProcessTreeSignalForwarding()");
});

test("Batch70Registration.test_long_lived_and_interactive_not_registered", () => {
  // 设计上活过父进程（跨命令停）或须留在前台进程组收 Ctrl+C 的，
  // 登记反而会误杀/抢信号：明确不登记。
  for (const file of ["computerGuard.ts", "openUrl.ts", "editorCli.ts"]) {
    expect(readSrc(file)).not.toContain("registerTrackedProcessTree");
  }
  // browserUse：第 73 批 which 探针（短命）登记，浏览器本体（长驻）仍不登记。
  const browserUse = readSrc("browserUse.ts");
  expect(browserUse).toContain('registerTrackedProcessTree(child, "browser-which")');
  expect(browserUse.match(/registerTrackedProcessTree\(/g)).toHaveLength(1);
});

test("Batch70Registration.test_mcp_server_lazy_restart_after_tracked_kill", async () => {
  const server = fakeServerPath();
  const client = new MCPClient(new MCPServerConfig("fake", "node", [server]), 10);
  try {
    client.start();
    const tools1 = await client.listTools();
    expect(tools1.map((t) => t.name)).toEqual(["echo", "add"]);
    expect(trackedProcessTrees().some((t) => t.label === "mcp")).toBe(true);
    // 模拟信号转发杀掉长驻服务器：manager 缓存的 client 不得永久失效。
    await killTrackedProcessTrees(500);
    const tools2 = await client.listTools();
    expect(tools2.map((t) => t.name)).toEqual(["echo", "add"]);
    const out = await client.callTool("echo", { x: 2 });
    expect(out).toContain("called echo");
  } finally {
    client.stop();
    await new Promise((r) => setTimeout(r, 300));
  }
}, 30000);
