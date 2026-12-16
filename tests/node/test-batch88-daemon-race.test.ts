// tests/node/test-batch88-daemon-race.test.ts — 第 88 批子任务 C 守卫。
//
// 浏览器出口代理守护进程 stop/ensure 并发与 serve 双开毫秒窗口
// 收口（87 批登记残余）：stop 与 ensure 共用跨进程锁线性化
// （ensure 中 stop 关新建的、不误报 none 后复活；stop 中 ensure
// 等关完再新建、不复用正在死的），serve 发布/清记录共用记录锁
// （双开输家发布点确定性自退、不覆盖赢家；清旧记录不删新记
// 录），等锁超时 fail-closed，默认关快路径零写入逐字不变。
// 真跨进程构造走 entry.ts 隐藏子命令子进程；精确时序构造用同
// 进程假 spawn 跑 serve 本体。不真起浏览器。
import { test, expect } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  browserEgressDaemonEnsureLockPath,
  browserEgressDaemonRecordLockPath,
  browserEgressDaemonRecordPath,
  ensureBrowserEgressDaemon,
  readBrowserEgressDaemonRecord,
  runBrowserEgressProxyDaemon,
  stopBrowserEgressDaemon,
} from "../../src/browserEgressDaemon.ts";
import { probeBrowserEgressProxy } from "../../src/browserEgressProxy.ts";

const root = join(import.meta.dir, "..", "..");
const tmpHome = () => mkdtempSync(join(tmpdir(), "nyra-egress88-"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function waitFor(cond: () => boolean, timeoutMs = 8_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (cond()) return true;
    await sleep(20);
  }
  return cond();
}

interface ChildRun {
  child: ChildProcess;
  pid: number;
  exited: () => boolean;
  done: Promise<{ code: number | null; stdout: string; stderr: string }>;
}

/** 真子进程跑隐藏子命令（entry.ts 分发，与编译二进制同口径）。 */
function runDaemonCli(home: string, args: string[], env: NodeJS.ProcessEnv = {}): ChildRun {
  const child = spawn(process.execPath, [join(root, "src/entry.ts"), "browser-egress-proxy", ...args], {
    env: { ...process.env, NYRA_HOME: home, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  let hasExited = false;
  child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf-8"); });
  child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf-8"); });
  const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolvePromise) => {
    child.once("exit", (code) => {
      hasExited = true;
      resolvePromise({ code, stdout, stderr });
    });
  });
  return { child, pid: child.pid ?? -1, exited: () => hasExited, done };
}

async function waitExit(run: ChildRun, timeoutMs = 10_000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const result = await Promise.race([run.done, sleep(timeoutMs).then(() => null)]);
  if (!result) throw new Error(`子进程 pid ${run.pid} ${timeoutMs}ms 内没退出`);
  return result;
}

function killIfAlive(run: ChildRun): void {
  if (!run.exited() && run.pid > 1 && isAlive(run.pid)) {
    try { process.kill(run.pid, "SIGKILL"); } catch { /* 忽略 */ }
  }
}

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

async function startInProcessDaemon(home: string): Promise<{ serving: Promise<number>; port: number; token: string }> {
  let readyPort = 0;
  const serving = runBrowserEgressProxyDaemon(home, 0, {
    env: {}, orphanCheckMs: 60_000, onReady: (rec) => { readyPort = rec.port; },
  });
  expect(await waitFor(() => readyPort > 0)).toBe(true);
  return { serving, port: readyPort, token: readBrowserEgressDaemonRecord(home)!.token };
}

function expectNoLocks(home: string): void {
  expect(existsSync(browserEgressDaemonEnsureLockPath(home))).toBe(false);
  expect(existsSync(browserEgressDaemonRecordLockPath(home))).toBe(false);
}

test("双开 serve 真跨进程：恰一个存活，输家确定性退出非零不覆盖赢家记录（3 轮）", async () => {
  for (let round = 0; round < 3; round++) {
    const home = tmpHome();
    const a = runDaemonCli(home, ["serve", "--home", home, "--port", "0"]);
    const b = runDaemonCli(home, ["serve", "--home", home, "--port", "0"]);
    try {
      expect(await waitFor(() => a.exited() || b.exited())).toBe(true);
      const loser = a.exited() ? a : b;
      const winner = a.exited() ? b : a;
      expect((await waitExit(loser)).code).toBe(1);
      expect(winner.exited()).toBe(false);
      const rec = readBrowserEgressDaemonRecord(home);
      expect(rec?.pid).toBe(winner.pid);
      const before = readFileSync(browserEgressDaemonRecordPath(home), "utf-8");
      await sleep(300); // 输家若靠孤儿周期兜底会在此期间还活着/改记录
      expect(readFileSync(browserEgressDaemonRecordPath(home), "utf-8")).toBe(before);
      expect(await probeBrowserEgressProxy(rec!.port)).toBe(true);
      const stopped = await stopBrowserEgressDaemon(home);
      expect(stopped.action).toBe("stopped");
      expect(stopped.pid).toBe(winner.pid);
      expect((await waitExit(winner)).code).toBe(0);
      expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(false);
      expectNoLocks(home);
    } finally {
      killIfAlive(a);
      killIfAlive(b);
    }
  }
});

test("ensure 中 stop 真跨进程：stop 等 ensure 建完再关，不误报 none 后复活", async () => {
  const home = tmpHome();
  // 延迟 wrapper：ensure spawn 的 serve 700ms 后才发布记录，窗口
  // 里 stop 必然撞上「锁在、记录还没」——旧口径 stop 回 none、
  // 守护进程随后活过来；新口径 stop 等锁后关掉新建的那个。
  const wrapper = join(home, "delayed-serve.ts");
  writeFileSync(wrapper, [
    `import { runBrowserEgressProxyDaemon } from ${JSON.stringify(join(root, "src/browserEgressDaemon.ts"))};`,
    "const args = process.argv.slice(2);",
    'const home = args[args.indexOf("--home") + 1]!;',
    'const port = Number(args[args.indexOf("--port") + 1] ?? 0);',
    "await new Promise((r) => setTimeout(r, 700));",
    "process.exit(await runBrowserEgressProxyDaemon(home, port, { env: process.env }));",
    "",
  ].join("\n"));
  const start = runDaemonCli(home, ["start", "--home", home], { NYRA_CLI_PATH: wrapper });
  let stop: ChildRun | null = null;
  try {
    expect(await waitFor(() => existsSync(browserEgressDaemonEnsureLockPath(home)))).toBe(true);
    stop = runDaemonCli(home, ["stop", "--home", home]);
    const startResult = await waitExit(start);
    const stopResult = await waitExit(stop);
    expect(startResult.code).toBe(0);
    expect(startResult.stdout).toContain("已启动");
    expect(stopResult.code).toBe(0);
    expect(stopResult.stdout).toContain("已关闭");
    expect(stopResult.stdout).not.toContain("没有");
    const pid = Number(/pid (\d+)/.exec(stopResult.stdout)?.[1] ?? 0);
    expect(pid).toBeGreaterThan(1);
    expect(await waitFor(() => !isAlive(pid))).toBe(true);
    expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(false);
    expectNoLocks(home);
  } finally {
    killIfAlive(start);
    if (stop) killIfAlive(stop);
    await stopBrowserEgressDaemon(home).catch(() => {});
  }
});

test("start/stop 真跨进程同时竞态：结果与最终状态一致，无孤儿（3 轮）", async () => {
  for (let round = 0; round < 3; round++) {
    const home = tmpHome();
    const start = runDaemonCli(home, ["start", "--home", home]);
    const stop = runDaemonCli(home, ["stop", "--home", home]);
    try {
      const [startResult, stopResult] = await Promise.all([waitExit(start), waitExit(stop)]);
      expect(startResult.code).toBe(0);
      expect(stopResult.code).toBe(0);
      if (stopResult.stdout.includes("已关闭")) {
        // stop 排在 ensure 后：建完又被关，最终无守护进程。
        expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(false);
      } else {
        // stop 排在 ensure 前：回 none，ensure 随后新建且存活。
        expect(stopResult.stdout).toContain("没有浏览器出口代理守护进程在跑");
        const rec = readBrowserEgressDaemonRecord(home);
        expect(rec).not.toBeNull();
        expect(isAlive(rec!.pid)).toBe(true);
        expect(await probeBrowserEgressProxy(rec!.port)).toBe(true);
        await stopBrowserEgressDaemon(home);
        expect(await waitFor(() => !isAlive(rec!.pid))).toBe(true);
        expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(false);
      }
      expectNoLocks(home);
    } finally {
      killIfAlive(start);
      killIfAlive(stop);
      await stopBrowserEgressDaemon(home).catch(() => {});
    }
  }
});

test("ensure 中 stop（同进程精确时序）：stop 关掉 ensure 新建的那个", async () => {
  const home = tmpHome();
  const counter = { spawns: 0, serving: null as Promise<number> | null };
  try {
    const ensurePromise = ensureBrowserEgressDaemon(home, { spawnImpl: fakeDaemonSpawn(counter, 250) });
    // ensure 已同步拿锁、serve 还没发布记录时 stop 进场。
    const stopPromise = stopBrowserEgressDaemon(home);
    const [ensured, stopped] = await Promise.all([ensurePromise, stopPromise]);
    expect(ensured.created).toBe(true);
    expect(stopped.action).toBe("stopped");
    expect(stopped.port).toBe(ensured.port);
    expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(false);
    expect(await probeBrowserEgressProxy(ensured.port, 200)).toBe(false);
    if (counter.serving) expect(await counter.serving).toBe(0);
    expectNoLocks(home);
  } finally {
    await stopBrowserEgressDaemon(home).catch(() => {});
    if (counter.serving) await counter.serving.catch(() => {});
  }
});

test("ensure 先行 stop 后到：ensure 复用，stop 随后关掉，不留孤儿", async () => {
  const home = tmpHome();
  const { serving, port } = await startInProcessDaemon(home);
  const counter = { spawns: 0, serving: null as Promise<number> | null };
  try {
    const ensurePromise = ensureBrowserEgressDaemon(home, { spawnImpl: fakeDaemonSpawn(counter) });
    const stopPromise = stopBrowserEgressDaemon(home);
    const [ensured, stopped] = await Promise.all([ensurePromise, stopPromise]);
    expect(ensured.created).toBe(false);
    expect(ensured.port).toBe(port);
    expect(counter.spawns).toBe(0);
    expect(stopped.action).toBe("stopped");
    expect(stopped.port).toBe(port);
    expect(await serving).toBe(0);
    expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(false);
    expect(await probeBrowserEgressProxy(port, 200)).toBe(false);
    expectNoLocks(home);
  } finally {
    await stopBrowserEgressDaemon(home).catch(() => {});
    await serving.catch(() => {});
  }
});

test("stop 先行 ensure 后到：ensure 等关完再新建，不复活旧守护进程", async () => {
  const home = tmpHome();
  const first = await startInProcessDaemon(home);
  const counter = { spawns: 0, serving: null as Promise<number> | null };
  try {
    const stopPromise = stopBrowserEgressDaemon(home);
    const ensurePromise = ensureBrowserEgressDaemon(home, { spawnImpl: fakeDaemonSpawn(counter, 50) });
    const [stopped, ensured] = await Promise.all([stopPromise, ensurePromise]);
    expect(stopped.action).toBe("stopped");
    expect(stopped.port).toBe(first.port);
    expect(await first.serving).toBe(0);
    expect(ensured.created).toBe(true);
    expect(counter.spawns).toBe(1);
    const rec = readBrowserEgressDaemonRecord(home);
    expect(rec?.port).toBe(ensured.port);
    expect(rec?.token).not.toBe(first.token);
    expect(await probeBrowserEgressProxy(ensured.port)).toBe(true);
    await stopBrowserEgressDaemon(home);
    if (counter.serving) expect(await counter.serving).toBe(0);
    expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(false);
    expectNoLocks(home);
  } finally {
    await stopBrowserEgressDaemon(home).catch(() => {});
    await first.serving.catch(() => {});
    if (counter.serving) await counter.serving.catch(() => {});
  }
});

test("stop 等锁超时 fail-closed：不裸停、不碰记录，锁释放后可停", async () => {
  const home = tmpHome();
  const { serving, port } = await startInProcessDaemon(home);
  const lockDir = browserEgressDaemonEnsureLockPath(home);
  mkdirSync(lockDir);
  writeFileSync(join(lockDir, "owner.json"), JSON.stringify({
    pid: process.pid, token: "holder", created_at: Date.now(), stale_at: Date.now() + 60_000,
  }));
  try {
    const before = readFileSync(browserEgressDaemonRecordPath(home), "utf-8");
    await expect(stopBrowserEgressDaemon(home, { lockTimeoutMs: 250 })).rejects.toThrow("没拿到锁");
    expect(readFileSync(browserEgressDaemonRecordPath(home), "utf-8")).toBe(before);
    expect(await probeBrowserEgressProxy(port)).toBe(true);
  } finally {
    rmSync(lockDir, { recursive: true, force: true });
  }
  const stopped = await stopBrowserEgressDaemon(home);
  expect(stopped.action).toBe("stopped");
  expect(await serving).toBe(0);
  expectNoLocks(home);
});

test("记录锁互斥：serve 发布与 stop 清记录都等记录锁，不抢写不误删", async () => {
  const home = tmpHome();
  const recordLock = browserEgressDaemonRecordLockPath(home);
  const holdRecordLock = () => {
    mkdirSync(recordLock);
    writeFileSync(join(recordLock, "owner.json"), JSON.stringify({
      pid: process.pid, token: "holder", created_at: Date.now(), stale_at: Date.now() + 60_000,
    }));
  };
  // 发布侧：记录锁被占时 serve 不写记录，释放后才发布。
  holdRecordLock();
  let readyPort = 0;
  const serving = runBrowserEgressProxyDaemon(home, 0, {
    env: {}, orphanCheckMs: 60_000, onReady: (rec) => { readyPort = rec.port; },
  });
  try {
    await sleep(300);
    expect(readyPort).toBe(0);
    expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(false);
    rmSync(recordLock, { recursive: true, force: true });
    expect(await waitFor(() => readyPort > 0)).toBe(true);
    expect(readBrowserEgressDaemonRecord(home)?.port).toBe(readyPort);
    // 清理侧：记录锁被占时 stop 不删记录，释放后清干净。
    holdRecordLock();
    const stopPromise = stopBrowserEgressDaemon(home);
    await sleep(300);
    expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(true);
    rmSync(recordLock, { recursive: true, force: true });
    const stopped = await stopPromise;
    expect(stopped.action).toBe("stopped");
    expect(await serving).toBe(0);
    expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(false);
    expectNoLocks(home);
  } finally {
    rmSync(recordLock, { recursive: true, force: true });
    await stopBrowserEgressDaemon(home).catch(() => {});
    await serving.catch(() => {});
  }
});

test("stop 与手动 serve 并发：新守护进程要么确定性自退，要么记录完整存活", async () => {
  const home = tmpHome();
  const first = await startInProcessDaemon(home);
  const manual = runDaemonCli(home, ["serve", "--home", home, "--port", "0"]);
  try {
    const stopped = await stopBrowserEgressDaemon(home);
    expect(stopped.action).toBe("stopped");
    expect(await first.serving).toBe(0);
    const settled = await waitFor(() => manual.exited() || readBrowserEgressDaemonRecord(home)?.pid === manual.pid);
    expect(settled).toBe(true);
    if (manual.exited()) {
      expect((await waitExit(manual)).code).toBe(1);
      expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(false);
    } else {
      // stop 清旧记录没误删新发布的记录：新守护进程完整存活。
      const rec = readBrowserEgressDaemonRecord(home)!;
      expect(rec.pid).toBe(manual.pid);
      expect(await probeBrowserEgressProxy(rec.port)).toBe(true);
      const stoppedManual = await stopBrowserEgressDaemon(home);
      expect(stoppedManual.action).toBe("stopped");
      expect(stoppedManual.pid).toBe(manual.pid);
      expect((await waitExit(manual)).code).toBe(0);
      expect(existsSync(browserEgressDaemonRecordPath(home))).toBe(false);
    }
    expectNoLocks(home);
  } finally {
    killIfAlive(manual);
    await stopBrowserEgressDaemon(home).catch(() => {});
    await first.serving.catch(() => {});
  }
});

test("ensure 输给赢家且端口不一致：先收掉自己 spawn 的子进程再抛，不留孤儿", async () => {
  const home = tmpHome();
  const freePort = async (): Promise<number> => {
    const server = createNetServer();
    await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", () => resolvePromise()));
    const addr = server.address();
    const port = addr && typeof addr !== "string" ? addr.port : 0;
    await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    return port;
  };
  const requestedPort = await freePort();
  let winnerPort = await freePort();
  while (winnerPort === requestedPort) winnerPort = await freePort();
  const sleeper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  const counter = { spawns: 0, serving: null as Promise<number> | null };
  try {
    await expect(ensureBrowserEgressDaemon(home, {
      port: requestedPort,
      spawnImpl: (_cmd, args) => {
        counter.spawns += 1;
        const spawnHome = args[args.indexOf("--home") + 1]!;
        counter.serving = runBrowserEgressProxyDaemon(spawnHome, winnerPort, { env: {}, orphanCheckMs: 60_000 });
        return { pid: sleeper.pid, unref: () => {}, once: () => {} };
      },
    })).rejects.toThrow("不一致");
    expect(sleeper.pid).toBeGreaterThan(1);
    expect(await waitFor(() => !isAlive(sleeper.pid!))).toBe(true);
    // 赢家记录完整保留、仍可达。
    expect(readBrowserEgressDaemonRecord(home)?.port).toBe(winnerPort);
    expect(await probeBrowserEgressProxy(winnerPort)).toBe(true);
    await stopBrowserEgressDaemon(home);
    if (counter.serving) expect(await counter.serving).toBe(0);
    expectNoLocks(home);
  } finally {
    if (sleeper.pid && isAlive(sleeper.pid)) {
      try { process.kill(sleeper.pid, "SIGKILL"); } catch { /* 忽略 */ }
    }
    await stopBrowserEgressDaemon(home).catch(() => {});
    if (counter.serving) await counter.serving.catch(() => {});
  }
});

test("默认关快路径零写入：无记录无锁 stop 回 none，不建 home 不写文件", async () => {
  const missingHome = join(tmpHome(), "not-created");
  const missing = await stopBrowserEgressDaemon(missingHome);
  expect(missing.action).toBe("none");
  expect(missing.message).toBe("没有浏览器出口代理守护进程在跑（没有记录）");
  expect(existsSync(missingHome)).toBe(false);
  const emptyHome = tmpHome();
  const empty = await stopBrowserEgressDaemon(emptyHome);
  expect(empty.action).toBe("none");
  expect(readdirSync(emptyHome)).toEqual([]);
});

test("源码守卫：88 批共锁与记录锁口径在册", () => {
  const daemonSrc = readFileSync(join(root, "src/browserEgressDaemon.ts"), "utf-8");
  expect(daemonSrc).toContain("第 88 批收口上述残余");
  expect(daemonSrc).toContain("browserEgressDaemonRecordLockPath");
  expect(daemonSrc).toContain("输家在");
  expect(daemonSrc).toContain("发布点看见赢家活记录就确定性自退");
  expect(daemonSrc).toContain("无记录且无锁");
});
