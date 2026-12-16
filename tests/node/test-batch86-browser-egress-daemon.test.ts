// tests/node/test-batch86-browser-egress-daemon.test.ts — 第 86 批子任务 C 守卫。
//
// 浏览器代理守护进程入口子命令：隐藏子命令分发（entry/cli 双拦截、
// 不进 SUBCOMMANDS/usage）、detached ensure 复用/新 spawn、端口/记录
// 文件、stop 控制通道自关防 pid 复用、被占 fail-closed、孤儿回收
// 判定、默认关（无记录 stop 不写文件不输出）。不真起浏览器。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createNetServer, type Server as NetServer } from "node:net";
import {
  BROWSER_EGRESS_PROXY_COMMAND,
  browserEgressDaemonRecordPath,
  browserEgressDaemonSpawnCommand,
  egressDaemonOrphaned,
  ensureBrowserEgressDaemon,
  isBrowserEgressProxyCommand,
  readBrowserEgressDaemonRecord,
  runBrowserEgressProxyDaemon,
  stopBrowserEgressDaemon,
  type BrowserEgressDaemonRecord,
} from "../../src/browserEgressDaemon.ts";
import { probeBrowserEgressProxy } from "../../src/browserEgressProxy.ts";
import { SUBCOMMANDS } from "../../src/subcommands.ts";
import { USAGE } from "../../src/cliArgs.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = () => mkdtempSync(join(tmpdir(), "nyra-egress-daemon-"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function occupyPort(): Promise<{ server: NetServer; port: number }> {
  const server = createNetServer((socket) => socket.end("not-a-proxy\n"));
  await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", () => resolvePromise()));
  const addr = server.address();
  return { server, port: addr && typeof addr !== "string" ? addr.port : 0 };
}

function writeRecord(home: string, rec: Partial<BrowserEgressDaemonRecord>): void {
  writeFileSync(browserEgressDaemonRecordPath(home), JSON.stringify({
    pid: process.pid,
    port: 1,
    control_port: 2,
    token: "x".repeat(32),
    started_at: new Date().toISOString(),
    ...rec,
  }));
}

test("隐藏子命令：不进 SUBCOMMANDS/usage，entry 与 cli 双拦截分发", () => {
  expect(BROWSER_EGRESS_PROXY_COMMAND).toBe("browser-egress-proxy");
  expect(SUBCOMMANDS).not.toContain(BROWSER_EGRESS_PROXY_COMMAND);
  expect(USAGE).not.toContain(BROWSER_EGRESS_PROXY_COMMAND);
  expect(isBrowserEgressProxyCommand(["browser-egress-proxy", "serve"])).toBe(true);
  expect(isBrowserEgressProxyCommand(["browser", "stop"])).toBe(false);
  expect(isBrowserEgressProxyCommand([])).toBe(false);
  const entry = read("src/entry.ts");
  expect(entry).toContain('argv[0] === "browser-egress-proxy"');
  expect(entry).toContain('import("./browserEgressDaemon.ts")');
  const cli = read("src/cli.ts");
  expect(cli).toContain('argv[0] === "browser-egress-proxy"');
  // browser stop 成功后顺带关守护进程；无记录不输出（默认关逐字不变）。
  expect(cli).toContain("stopBrowserEgressDaemon(home)");
  expect(cli).toContain('result.action !== "none"');
});

test("spawn 命令解析：bun 走 entry.ts、编译二进制走自身、NYRA_CLI_PATH 优先", () => {
  expect(browserEgressDaemonSpawnCommand({
    execPath: "/usr/local/bin/bun", env: {}, moduleDir: "/repo/src",
  })).toEqual({ cmd: "/usr/local/bin/bun", args: [join("/repo/src", "entry.ts")] });
  expect(browserEgressDaemonSpawnCommand({
    execPath: "/opt/nyra/nyra", argv1: "/$bunfs/root/entry", env: {},
  })).toEqual({ cmd: "/opt/nyra/nyra", args: [] });
  expect(browserEgressDaemonSpawnCommand({
    execPath: "/usr/bin/node", argv1: "/repo/dist/entry.js", env: {},
  })).toEqual({ cmd: "/usr/bin/node", args: ["/repo/dist/entry.js"] });
  expect(browserEgressDaemonSpawnCommand({
    execPath: "/usr/local/bin/bun", env: { NYRA_CLI_PATH: "/repo/src/cli.ts" },
  })).toEqual({ cmd: "/usr/local/bin/bun", args: ["/repo/src/cli.ts"] });
  expect(browserEgressDaemonSpawnCommand({
    execPath: "/usr/local/bin/bun", env: { NYRA_CLI_PATH: "/opt/nyra" },
  })).toEqual({ cmd: "/opt/nyra", args: [] });
});

test("记录文件校验：字段不合规一律 null，不猜", () => {
  const home = tmpHome();
  expect(readBrowserEgressDaemonRecord(home)).toBeNull();
  writeRecord(home, { port: 0 });
  expect(readBrowserEgressDaemonRecord(home)).toBeNull();
  writeRecord(home, { port: 70000 });
  expect(readBrowserEgressDaemonRecord(home)).toBeNull();
  writeRecord(home, { token: "short" });
  expect(readBrowserEgressDaemonRecord(home)).toBeNull();
  writeRecord(home, { pid: 1 });
  expect(readBrowserEgressDaemonRecord(home)).toBeNull();
  writeFileSync(browserEgressDaemonRecordPath(home), "{坏 json");
  expect(readBrowserEgressDaemonRecord(home)).toBeNull();
  writeRecord(home, { port: 12345, control_port: 12346 });
  expect(readBrowserEgressDaemonRecord(home)?.port).toBe(12345);
});

test("serve 全程：写记录(0600)+探针通，stop 控制通道自关并清记录", async () => {
  const home = tmpHome();
  let ready: BrowserEgressDaemonRecord | null = null;
  const serving = runBrowserEgressProxyDaemon(home, 0, {
    env: {},
    orphanCheckMs: 60_000,
    onReady: (rec) => { ready = rec; },
  });
  for (let i = 0; i < 100 && !ready; i++) await sleep(20);
  expect(ready).not.toBeNull();
  const rec = ready!;
  expect(rec.pid).toBe(process.pid);
  expect(await probeBrowserEgressProxy(rec.port)).toBe(true);
  expect(readBrowserEgressDaemonRecord(home)?.token).toBe(rec.token);
  if (process.platform !== "win32") {
    expect(statSync(browserEgressDaemonRecordPath(home)).mode & 0o777).toBe(0o600);
  }
  const result = await stopBrowserEgressDaemon(home);
  expect(result.action).toBe("stopped");
  expect(result.port).toBe(rec.port);
  expect(await serving).toBe(0);
  expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(false);
  expect(await probeBrowserEgressProxy(rec.port, 300)).toBe(false);
});

test("serve 端口被占 fail-closed：退出非零、不碰已有记录", async () => {
  const home = tmpHome();
  const { server, port } = await occupyPort();
  try {
    writeRecord(home, { pid: 4_194_303, port, control_port: port });
    const before = readFileSync(browserEgressDaemonRecordPath(home), "utf-8");
    // 记录 pid 已死 → 过得了已有守护进程检查，撞监听被占。
    expect(await runBrowserEgressProxyDaemon(home, port, { env: {} })).toBe(1);
    expect(readFileSync(browserEgressDaemonRecordPath(home), "utf-8")).toBe(before);
  } finally {
    server.close();
  }
});

test("ensure 已有活守护进程复用不 spawn，要求别的端口 fail-closed", async () => {
  const home = tmpHome();
  let ready: BrowserEgressDaemonRecord | null = null;
  const serving = runBrowserEgressProxyDaemon(home, 0, {
    env: {}, orphanCheckMs: 60_000, onReady: (rec) => { ready = rec; },
  });
  for (let i = 0; i < 100 && !ready; i++) await sleep(20);
  const rec = readBrowserEgressDaemonRecord(home)!;
  let spawned = 0;
  const ensured = await ensureBrowserEgressDaemon(home, {
    spawnImpl: () => { spawned++; return { pid: 424242 }; },
  });
  expect(spawned).toBe(0);
  expect(ensured.created).toBe(false);
  expect(ensured.port).toBe(rec.port);
  // 要求别的端口 → fail-closed，不静默换端口。
  await expect(ensureBrowserEgressDaemon(home, { port: rec.port === 1 ? 2 : 1 })).rejects.toThrow("不一致");
  await stopBrowserEgressDaemon(home);
  expect(await serving).toBe(0);
});

test("ensure 新 spawn：参数带子命令/home/端口不带 token，记录+探针双确认后返回", async () => {
  const home = tmpHome();
  const calls: { cmd: string; args: string[] }[] = [];
  let serving: Promise<number> | null = null;
  const ensured = await ensureBrowserEgressDaemon(home, {
    spawnImpl: (cmd, args) => {
      calls.push({ cmd, args });
      // 假 spawn：同进程跑 serve 本体（pid 即本进程，记录口径一致）。
      serving = runBrowserEgressProxyDaemon(home, 0, { env: {}, orphanCheckMs: 60_000 });
      return { pid: process.pid, unref: () => {} };
    },
  });
  expect(ensured.created).toBe(true);
  expect(ensured.port).toBeGreaterThan(0);
  expect(ensured.url).toBe(`http://127.0.0.1:${ensured.port}`);
  expect(calls.length).toBe(1);
  expect(calls[0]!.args).toContain("browser-egress-proxy");
  expect(calls[0]!.args).toContain("serve");
  expect(calls[0]!.args).toContain(home);
  const rec = readBrowserEgressDaemonRecord(home)!;
  expect(calls[0]!.args.join(" ")).not.toContain(rec.token);
  await stopBrowserEgressDaemon(home);
  expect(await serving!).toBe(0);
});

test("ensure 记录在但探针不通：fail-closed 不 spawn 不覆盖", async () => {
  const home = tmpHome();
  const { server, port } = await occupyPort();
  try {
    writeRecord(home, { pid: process.pid, port, control_port: port });
    let spawned = 0;
    await expect(ensureBrowserEgressDaemon(home, {
      timeoutMs: 300,
      spawnImpl: () => { spawned++; return { pid: 424242 }; },
    })).rejects.toThrow("探针不通");
    expect(spawned).toBe(0);
    expect(readBrowserEgressDaemonRecord(home)?.port).toBe(port);
  } finally {
    server.close();
  }
});

test("ensure 指定端口被占：守护进程起不来即抛错、无记录残留", async () => {
  const home = tmpHome();
  const { server, port } = await occupyPort();
  try {
    await expect(ensureBrowserEgressDaemon(home, {
      port,
      timeoutMs: 3_000,
      spawnImpl: () => {
        // 假 spawn 真跑 serve 撞被占端口后退出（exit 事件口径）。
        let exitListener: (() => void) | null = null;
        void runBrowserEgressProxyDaemon(home, port, { env: {} }).then(() => exitListener?.());
        return { pid: process.pid, once: (_e: "exit", fn: () => void) => { exitListener = fn; } };
      },
    })).rejects.toThrow("启动失败");
    expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(false);
  } finally {
    server.close();
  }
});

test("stop 无记录：action none、不写任何文件（默认关逐字不变）", async () => {
  const home = tmpHome();
  const result = await stopBrowserEgressDaemon(home);
  expect(result.action).toBe("none");
  expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(false);
});

test("stop 陈旧记录：pid 已死只清记录", async () => {
  const home = tmpHome();
  writeRecord(home, { pid: 4_194_303, port: 12345, control_port: 12346 });
  const result = await stopBrowserEgressDaemon(home);
  expect(result.action).toBe("stale-cleared");
  expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(false);
});

test("stop pid 复用：控制不通时不裸杀（Linux 核 cmdline 清陈旧，其余平台拒绝保留）", async () => {
  const home = tmpHome();
  const { server, port } = await occupyPort();
  try {
    // 记录 pid = 本测试进程（活着但不是守护进程），控制端口指向
    // 陌生服务（回 not-a-proxy，不是 ok）。
    writeRecord(home, { pid: process.pid, port, control_port: port });
    if (process.platform === "linux") {
      const result = await stopBrowserEgressDaemon(home);
      expect(result.action).toBe("stale-cleared");
      expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(false);
    } else {
      await expect(stopBrowserEgressDaemon(home)).rejects.toThrow("拒绝按 pid 裸杀");
      expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(true);
    }
  } finally {
    server.close();
  }
});

test("孤儿判定：浏览器记录指向自己且活着才不孤儿", () => {
  expect(egressDaemonOrphaned({ daemonPort: 100, browserRecord: null, browserPidAlive: false })).toBe(true);
  expect(egressDaemonOrphaned({
    daemonPort: 100, browserRecord: { egress_proxy_port: 101, pid: 5 }, browserPidAlive: true,
  })).toBe(true);
  expect(egressDaemonOrphaned({
    daemonPort: 100, browserRecord: { egress_proxy_port: 100, pid: 5 }, browserPidAlive: false,
  })).toBe(true);
  expect(egressDaemonOrphaned({
    daemonPort: 100, browserRecord: { egress_proxy_port: 100, pid: 5 }, browserPidAlive: true,
  })).toBe(false);
  expect(egressDaemonOrphaned({
    daemonPort: 100, browserRecord: { egress_proxy_port: 100 }, browserPidAlive: false,
  })).toBe(false);
});

test("孤儿回收实跑：无浏览器记录超宽限自退并清记录", async () => {
  const home = tmpHome();
  const code = await runBrowserEgressProxyDaemon(home, 0, {
    env: {}, orphanCheckMs: 30, orphanGraceMs: 60,
  });
  expect(code).toBe(0);
  expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(false);
});

test("孤儿回收不误退：浏览器记录指向自己时不退，stop 正常关", async () => {
  const home = tmpHome();
  let ready: BrowserEgressDaemonRecord | null = null;
  const serving = runBrowserEgressProxyDaemon(home, 0, {
    env: {}, orphanCheckMs: 30, orphanGraceMs: 60,
    onReady: (rec) => { ready = rec; },
  });
  for (let i = 0; i < 100 && !ready; i++) await sleep(20);
  writeFileSync(join(home, "browser-launched.json"), JSON.stringify({
    browser: "chrome", port: 9222, pid: process.pid,
    egress_proxy_port: ready!.port, profile: home, started_at: new Date().toISOString(),
  }));
  await sleep(250); // 多个核对周期 + 超宽限，仍应活着
  expect(await probeBrowserEgressProxy(ready!.port)).toBe(true);
  await stopBrowserEgressDaemon(home);
  expect(await serving).toBe(0);
});
