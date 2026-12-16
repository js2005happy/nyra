// tests/node/test-batch87-browser-daemon-ensure.test.ts — 第 87 批子任务 A 守卫。
//
// browserUse 自启/重连切守护进程 ensure（86 批登记关闭）+ ensure
// 跨进程文件锁：并发 ensure 只 spawn 一个、输家等锁复用赢家记录、
// 锁被占超时 fail-closed 不 spawn 不覆盖、stale 锁回收、serve 输家
// 自退不覆盖、opt-in 自启挂守护进程、重连按记录端口自愈、默认关
// 不 ensure 不写记录/锁、被占 fail-closed、stop 口径不变。
// 不真起浏览器；守护进程用假 spawn 同进程跑 serve 本体。
import { test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createNetServer, type Server as NetServer } from "node:net";
import {
  browserEgressDaemonEnsureLockPath,
  browserEgressDaemonRecordPath,
  ensureBrowserEgressDaemon,
  readBrowserEgressDaemonRecord,
  runBrowserEgressProxyDaemon,
  stopBrowserEgressDaemon,
} from "../../src/browserEgressDaemon.ts";
import { probeBrowserEgressProxy } from "../../src/browserEgressProxy.ts";
import {
  activeBrowserEgressProxyPorts,
  browserProfileDir,
  ensureBrowser,
  readBrowserLaunchRecord,
  shutdownBrowserEgressProxies,
  stopLaunchedBrowser,
  writeBrowserLaunchRecord,
} from "../../src/browserUse.ts";
import type { CDPTransport } from "../../src/cdpBrowser.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = () => mkdtempSync(join(tmpdir(), "nyra-egress87-"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 假 spawn：解析 --home/--port，同进程跑 serve 本体（pid 即本进程）。 */
function fakeDaemonSpawn(counter: { spawns: number; serving: Promise<number> | null }, delayMs = 0) {
  return (_cmd: string, args: string[]) => {
    counter.spawns += 1;
    const home = args[args.indexOf("--home") + 1]!;
    const port = Number(args[args.indexOf("--port") + 1] ?? 0);
    let exitListener: (() => void) | null = null;
    const start = () => {
      counter.serving = runBrowserEgressProxyDaemon(home, port, { env: {}, orphanCheckMs: 60_000 })
        .then((code) => { exitListener?.(); return code; });
    };
    if (delayMs > 0) setTimeout(start, delayMs);
    else start();
    return {
      pid: process.pid,
      unref: () => {},
      once: (_e: "exit", fn: () => void) => { exitListener = fn; },
    };
  };
}

async function occupyPort(): Promise<{ server: NetServer; port: number }> {
  const server = createNetServer((socket) => socket.end("not-a-proxy\n"));
  await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", () => resolvePromise()));
  const addr = server.address();
  return { server, port: addr && typeof addr !== "string" ? addr.port : 0 };
}

async function freePort(): Promise<number> {
  const { server, port } = await occupyPort();
  await new Promise<void>((r) => server.close(() => r()));
  return port;
}

test("并发 ensure 只 spawn 一个：输家等锁复用赢家记录，锁释放干净", async () => {
  const home = tmpHome();
  const counter = { spawns: 0, serving: null as Promise<number> | null };
  try {
    // 赢家 serve 延迟 150ms 就绪，输家必然撞锁等待。
    const spawnImpl = fakeDaemonSpawn(counter, 150);
    const [a, b] = await Promise.all([
      ensureBrowserEgressDaemon(home, { spawnImpl }),
      ensureBrowserEgressDaemon(home, { spawnImpl }),
    ]);
    expect(counter.spawns).toBe(1);
    expect(a.port).toBe(b.port);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    expect(existsSync(browserEgressDaemonEnsureLockPath(home))).toBe(false);
    expect(await probeBrowserEgressProxy(a.port)).toBe(true);
  } finally {
    await stopBrowserEgressDaemon(home).catch(() => {});
    if (counter.serving) expect(await counter.serving).toBe(0);
  }
});

test("并发 ensure 输家要求别的端口：等锁后 fail-closed 不一致、不双起", async () => {
  const home = tmpHome();
  const counter = { spawns: 0, serving: null as Promise<number> | null };
  try {
    const spawnImpl = fakeDaemonSpawn(counter, 100);
    const results = await Promise.allSettled([
      ensureBrowserEgressDaemon(home, { spawnImpl }),
      ensureBrowserEgressDaemon(home, { spawnImpl, port: 1 }),
    ]);
    expect(counter.spawns).toBe(1);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);
    expect(String((rejected[0] as PromiseRejectedResult).reason)).toContain("不一致");
  } finally {
    await stopBrowserEgressDaemon(home).catch(() => {});
    if (counter.serving) await counter.serving;
  }
});

test("ensure 锁被活进程占且超时：fail-closed 不 spawn、不碰记录", async () => {
  const home = tmpHome();
  writeFileSync(browserEgressDaemonRecordPath(home), JSON.stringify({
    pid: 4_194_303, port: 12345, control_port: 12346,
    token: "x".repeat(32), started_at: new Date().toISOString(),
  }));
  const before = readFileSync(browserEgressDaemonRecordPath(home), "utf-8");
  const lockDir = browserEgressDaemonEnsureLockPath(home);
  mkdirSync(lockDir);
  writeFileSync(join(lockDir, "owner.json"), JSON.stringify({
    pid: process.pid, token: "holder", created_at: Date.now(),
  }));
  let spawned = 0;
  await expect(ensureBrowserEgressDaemon(home, {
    lockTimeoutMs: 200,
    spawnImpl: () => { spawned += 1; return { pid: process.pid }; },
  })).rejects.toThrow("没拿到锁");
  expect(spawned).toBe(0);
  expect(readFileSync(browserEgressDaemonRecordPath(home), "utf-8")).toBe(before);
});

test("ensure stale 锁（持有者已死）回收后正常 spawn", async () => {
  const home = tmpHome();
  const lockDir = browserEgressDaemonEnsureLockPath(home);
  mkdirSync(lockDir);
  writeFileSync(join(lockDir, "owner.json"), JSON.stringify({
    pid: 4_194_303, token: "dead-holder", created_at: Date.now(),
  }));
  const counter = { spawns: 0, serving: null as Promise<number> | null };
  try {
    const ensured = await ensureBrowserEgressDaemon(home, { spawnImpl: fakeDaemonSpawn(counter) });
    expect(ensured.created).toBe(true);
    expect(counter.spawns).toBe(1);
    expect(existsSync(lockDir)).toBe(false);
  } finally {
    await stopBrowserEgressDaemon(home).catch(() => {});
    if (counter.serving) expect(await counter.serving).toBe(0);
  }
});

test("ensure 等待窗口赢家先就绪：输家复用赢家记录不覆盖", async () => {
  const home = tmpHome();
  const counter = { spawns: 0, serving: null as Promise<number> | null };
  try {
    // 假 spawn 真跑 serve 写记录，但回报的 pid 不是 serve 的 pid
    // （模拟自己 spawn 的子进程输给先就绪的赢家）：ensure 应复用
    // 记录里的赢家而非报启动失败。
    const inner = fakeDaemonSpawn(counter);
    const ensured = await ensureBrowserEgressDaemon(home, {
      spawnImpl: (cmd, args, env) => {
        inner(cmd, args);
        return { pid: 4_194_303, unref: () => {} };
      },
    });
    expect(ensured.created).toBe(false);
    expect(ensured.pid).toBe(process.pid);
    expect(ensured.port).toBe(readBrowserEgressDaemonRecord(home)?.port);
    expect(await probeBrowserEgressProxy(ensured.port)).toBe(true);
  } finally {
    await stopBrowserEgressDaemon(home).catch(() => {});
    if (counter.serving) expect(await counter.serving).toBe(0);
  }
});

test("serve 双开输家自退：退出非零、不覆盖赢家记录", async () => {
  const home = tmpHome();
  let readyPort = 0;
  const serving = runBrowserEgressProxyDaemon(home, 0, {
    env: {}, orphanCheckMs: 60_000, onReady: (rec) => { readyPort = rec.port; },
  });
  for (let i = 0; i < 100 && !readyPort; i++) await sleep(20);
  expect(readyPort).toBeGreaterThan(0);
  const before = readFileSync(browserEgressDaemonRecordPath(home), "utf-8");
  expect(await runBrowserEgressProxyDaemon(home, 0, { env: {}, orphanCheckMs: 60_000 })).toBe(1);
  expect(readFileSync(browserEgressDaemonRecordPath(home), "utf-8")).toBe(before);
  await stopBrowserEgressDaemon(home);
  expect(await serving).toBe(0);
});

// ---- browserUse 接线 ----

class FakeTransport implements CDPTransport {
  sendText(): void {}
  async recvText(): Promise<string> { throw new Error("no reply scripted"); }
  close(): void {}
}

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
}

function versionFetch(chromePorts: number[], edgePorts: number[]): typeof fetch {
  return (async (input: unknown) => {
    const url = String(input);
    const port = Number(/:(\d+)\//.exec(url)?.[1] ?? 0);
    if (url.includes("/json/version")) {
      if (edgePorts.includes(port)) return jsonResponse({ Browser: "Microsoft Edge/120.0.0.0 (Edg/120.0.0.0)" });
      if (chromePorts.includes(port)) return jsonResponse({ Browser: "Chrome/120.0.0.0" });
      throw new Error("fetch failed");
    }
    if (url.includes("/json")) {
      if (chromePorts.includes(port) || edgePorts.includes(port)) {
        return jsonResponse([{
          type: "page", id: "ABC", title: "测试页", url: "https://example.com/",
          webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/ABC`,
        }]);
      }
      throw new Error("fetch failed");
    }
    throw new Error(`no route: ${url}`);
  }) as unknown as typeof fetch;
}

async function withEgressEnv<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const prev = process.env["NYRA_BROWSER_EGRESS_PROXY"];
  if (value === undefined) delete process.env["NYRA_BROWSER_EGRESS_PROXY"];
  else process.env["NYRA_BROWSER_EGRESS_PROXY"] = value;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env["NYRA_BROWSER_EGRESS_PROXY"];
    else process.env["NYRA_BROWSER_EGRESS_PROXY"] = prev;
    await shutdownBrowserEgressProxies();
  }
}

function launchDeps(home: string, spawns: { cmd: string; args: string[] }[]) {
  return {
    home,
    browser: "chrome" as const,
    fetchImpl: versionFetch([9223], [9222]),
    transport: new FakeTransport(),
    portFreeImpl: async (p: number) => p === 9223,
    discoveryDeps: {
      platform: "linux",
      pathExists: () => false,
      which: (name: string) => (name === "google-chrome-stable" ? "/usr/bin/google-chrome-stable" : null),
    },
    spawnImpl: (cmd: string, args: string[]) => {
      spawns.push({ cmd, args });
      return { pid: 4242, unref: () => {} };
    },
    sleepMs: async () => {},
  };
}

test("opt-in 自启走守护进程 ensure：参数/记录/登记一致，shutdown 关守护进程", async () => {
  await withEgressEnv("1", async () => {
    const home = tmpHome();
    const counter = { spawns: 0, serving: null as Promise<number> | null };
    const spawns: { cmd: string; args: string[] }[] = [];
    const ensured = await ensureBrowser({
      ...launchDeps(home, spawns),
      egressDaemonDeps: { spawnImpl: fakeDaemonSpawn(counter) },
    });
    ensured.browser.close();
    expect(counter.spawns).toBe(1);
    const daemonRec = readBrowserEgressDaemonRecord(home);
    expect(daemonRec).not.toBeNull();
    expect(ensured.egressProxyPort).toBe(daemonRec!.port);
    expect(spawns[0]!.args).toContain(`--proxy-server=http://127.0.0.1:${daemonRec!.port}`);
    expect(readBrowserLaunchRecord(home)?.egress_proxy_port).toBe(daemonRec!.port);
    expect(activeBrowserEgressProxyPorts()).toEqual([daemonRec!.port]);
    expect(await probeBrowserEgressProxy(daemonRec!.port)).toBe(true);
    await shutdownBrowserEgressProxies();
    expect(activeBrowserEgressProxyPorts()).toEqual([]);
    if (counter.serving) expect(await counter.serving).toBe(0);
    expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(false);
  });
});

test("默认关自启逐字不变：不 ensure、不写守护进程记录/锁、无代理参数", async () => {
  await withEgressEnv(undefined, async () => {
    const home = tmpHome();
    const counter = { spawns: 0, serving: null as Promise<number> | null };
    const spawns: { cmd: string; args: string[] }[] = [];
    const ensured = await ensureBrowser({
      ...launchDeps(home, spawns),
      egressDaemonDeps: { spawnImpl: fakeDaemonSpawn(counter) },
    });
    ensured.browser.close();
    expect(counter.spawns).toBe(0);
    expect(spawns[0]!.args.some((a) => a.startsWith("--proxy"))).toBe(false);
    expect(ensured.egressProxyPort).toBeUndefined();
    expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(false);
    expect(existsSync(browserEgressDaemonEnsureLockPath(home))).toBe(false);
    expect(activeBrowserEgressProxyPorts()).toEqual([]);
  });
});

test("opt-in 自启守护进程起不来：fail-closed 浏览器不启动", async () => {
  await withEgressEnv("1", async () => {
    const home = tmpHome();
    const spawns: { cmd: string; args: string[] }[] = [];
    await expect(ensureBrowser({
      ...launchDeps(home, spawns),
      egressDaemonDeps: {
        spawnImpl: () => ({
          pid: 4_194_303,
          unref: () => {},
          once: (_e: "exit", fn: () => void) => { fn(); },
        }),
      },
    })).rejects.toThrow("浏览器出口代理起不来，浏览器未启动");
    expect(spawns.length).toBe(0);
    expect(activeBrowserEgressProxyPorts()).toEqual([]);
  });
});

test("重连按记录端口 ensure 守护进程自愈；stop 文案不变且关本进程新建守护进程", async () => {
  await withEgressEnv(undefined, async () => {
    const home = tmpHome();
    const deadProxyPort = await freePort();
    writeBrowserLaunchRecord(home, {
      browser: "chrome",
      port: 9222,
      egress_proxy_port: deadProxyPort,
      profile: browserProfileDir(home, "chrome"),
      started_at: new Date().toISOString(),
    });
    const counter = { spawns: 0, serving: null as Promise<number> | null };
    const ensured = await ensureBrowser({
      home,
      browser: "chrome",
      fetchImpl: versionFetch([9222], []),
      transport: new FakeTransport(),
      egressDaemonDeps: { spawnImpl: fakeDaemonSpawn(counter) },
    });
    ensured.browser.close();
    expect(ensured.launched).toBe(false);
    expect(ensured.egressProxyPort).toBe(deadProxyPort);
    expect(counter.spawns).toBe(1);
    expect(readBrowserEgressDaemonRecord(home)?.port).toBe(deadProxyPort);
    expect(await probeBrowserEgressProxy(deadProxyPort)).toBe(true);
    const out = stopLaunchedBrowser(home);
    expect(out).toContain("不是 Nyra 启动的");
    expect(activeBrowserEgressProxyPorts()).toEqual([]);
    // fire-and-forget 关守护进程：轮询探针直到不通（有界）。
    let alive = true;
    for (let i = 0; i < 100 && alive; i++) {
      await sleep(20);
      alive = await probeBrowserEgressProxy(deadProxyPort, 200);
    }
    expect(alive).toBe(false);
    if (counter.serving) expect(await counter.serving).toBe(0);
  });
});

test("重连记录端口被陌生程序占：fail-closed、不覆盖、不装没事", async () => {
  await withEgressEnv(undefined, async () => {
    const home = tmpHome();
    const { server, port: occupiedPort } = await occupyPort();
    try {
      writeBrowserLaunchRecord(home, {
        browser: "chrome",
        port: 9222,
        pid: 4242,
        egress_proxy_port: occupiedPort,
        profile: browserProfileDir(home, "chrome"),
        started_at: new Date().toISOString(),
      });
      const counter = { spawns: 0, serving: null as Promise<number> | null };
      await expect(ensureBrowser({
        home,
        browser: "chrome",
        fetchImpl: versionFetch([9222], []),
        transport: new FakeTransport(),
        egressDaemonDeps: { spawnImpl: fakeDaemonSpawn(counter) },
      })).rejects.toThrow("浏览器出口代理起不来");
      expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(false);
      expect(readBrowserLaunchRecord(home)?.egress_proxy_port).toBe(occupiedPort);
    } finally {
      server.close();
    }
  });
});

test("接线守卫：browserUse 只走 daemon ensure、不再进程内起代理", () => {
  const useSrc = read("src/browserUse.ts");
  expect(useSrc).toContain("ensureBrowserEgressDaemon");
  expect(useSrc).not.toContain("new BrowserEgressProxy");
  expect(useSrc).toContain("默认关时");
  const daemonSrc = read("src/browserEgressDaemon.ts");
  expect(daemonSrc).toContain("browserEgressDaemonEnsureLockPath");
  expect(daemonSrc).toContain("输家等锁后重读记录复用赢家");
});
