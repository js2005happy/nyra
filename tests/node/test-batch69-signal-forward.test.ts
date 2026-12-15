// tests/node/test-batch69-signal-forward.test.ts — 第 69 批守卫（子任务 2/4）。
// cli 信号转发：detached 的 hook/seatbelt/lsp 在跑组登记到 procTree，
// SIGINT/SIGTERM/正常退出时统一升级杀（TERM→宽限→KILL），不再成孤儿；
// 原退出语义（130/143、二次 Ctrl-C 强退、有其他 handler 时不抢退出）不被吞。
import { test, expect } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  installTrackedProcessTreeSignalForwarding, killProcessTree, killTrackedProcessTrees,
  killTrackedProcessTreesSync, registerTrackedProcessTree, trackedProcessTreeCount,
  trackedProcessTrees, treeSpawnOptions,
} from "../../src/procTree";

const SRC = join(process.cwd(), "src");
const read = (p: string) => readFileSync(join(SRC, p), "utf-8");
const posixOnly = process.platform === "win32" ? test.skip : test;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(fn: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error("until 超时");
    await sleep(25);
  }
}

/** 心跳孙进程：sh（组长）后台起 node 每 50ms 写一字节，sh wait。 */
function spawnHeartbeat(ignoreTerm: boolean): { child: ChildProcess; beat: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b69-beat-"));
  const beat = join(dir, "beat.txt");
  writeFileSync(beat, "");
  const script = `const fs=require("fs");${ignoreTerm ? 'process.on("SIGTERM",()=>{});' : ""}`
    + `setInterval(()=>fs.appendFileSync(${JSON.stringify(beat)},"x"),50);`;
  const child = spawn("sh", ["-c", `node -e '${script}' & wait`], { ...treeSpawnOptions(), stdio: "ignore" });
  return { child, beat, dir };
}

async function expectHeartbeatStopped(beat: string): Promise<void> {
  await sleep(300);
  const size1 = statSync(beat).size;
  await sleep(600);
  expect(statSync(beat).size).toBe(size1);
}

test("Batch69SignalTest.test_registry_register_unregister_fake_child", () => {
  const listeners = new Map<string, () => void>();
  const fake = {
    pid: 987654,
    kill: () => true,
    once: (event: string, listener: () => void) => { listeners.set(event, listener); },
  };
  const before = trackedProcessTreeCount();
  const unregister = registerTrackedProcessTree(fake, "fake");
  expect(trackedProcessTreeCount()).toBe(before + 1);
  expect(trackedProcessTrees()).toContainEqual({ pid: 987654, label: "fake" });
  // 同 pid 重复登记不叠条。
  registerTrackedProcessTree(fake, "fake2");
  expect(trackedProcessTreeCount()).toBe(before + 1);
  // exit 自动注销；手动注销幂等。
  listeners.get("exit")!();
  expect(trackedProcessTreeCount()).toBe(before);
  unregister();
  unregister();
  expect(trackedProcessTreeCount()).toBe(before);
  // 无 pid（spawn 失败形状）静默不登记。
  const noop = registerTrackedProcessTree({ pid: undefined, kill: () => false }, "nopid");
  expect(trackedProcessTreeCount()).toBe(before);
  noop();
});

test("Batch69SignalTest.test_empty_registry_kill_no_error", async () => {
  expect(await killTrackedProcessTrees(10)).toBe(0);
  expect(killTrackedProcessTreesSync()).toBe(0);
});

test("Batch69SignalTest.test_install_uninstall_listener_counts", () => {
  const sigintBefore = process.listenerCount("SIGINT");
  const sigtermBefore = process.listenerCount("SIGTERM");
  const exitBefore = process.listenerCount("exit");
  const uninstall1 = installTrackedProcessTreeSignalForwarding();
  const uninstall2 = installTrackedProcessTreeSignalForwarding();
  // 幂等引用计数：装两次只加一份监听。
  expect(process.listenerCount("SIGINT")).toBe(sigintBefore + 1);
  expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore + 1);
  expect(process.listenerCount("exit")).toBe(exitBefore + 1);
  uninstall1();
  expect(process.listenerCount("SIGINT")).toBe(sigintBefore + 1);
  uninstall2();
  uninstall2();
  expect(process.listenerCount("SIGINT")).toBe(sigintBefore);
  expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore);
  expect(process.listenerCount("exit")).toBe(exitBefore);
});

posixOnly("Batch69SignalTest.test_kill_tracked_takes_heartbeat_grandchild", async () => {
  const { child, beat, dir } = spawnHeartbeat(false);
  try {
    registerTrackedProcessTree(child, "test-heartbeat");
    await until(() => statSync(beat).size > 0);
    expect(await killTrackedProcessTrees(500)).toBe(1);
    expect(trackedProcessTreeCount()).toBe(0);
    await expectHeartbeatStopped(beat);
  } finally {
    try { killProcessTree(child); } catch { /* 已死 */ }
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);

posixOnly("Batch69SignalTest.test_kill_tracked_escalates_past_term_ignoring_grandchild", async () => {
  // 孙进程忽略 TERM、组长 sh 被 TERM 杀掉先退：宽限到点仍须 KILL 整组，
  // 不能因直接子进程退出就取消（killProcessTreeEscalating 的定时器会取消，
  // 登记表升级杀亲自补 KILL 步）。
  const { child, beat, dir } = spawnHeartbeat(true);
  try {
    registerTrackedProcessTree(child, "test-term-ignorer");
    await until(() => statSync(beat).size > 0);
    expect(await killTrackedProcessTrees(400)).toBe(1);
    await expectHeartbeatStopped(beat);
  } finally {
    try { killProcessTree(child); } catch { /* 已死 */ }
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);

/** 临时摘掉某信号的既有监听（测完恢复），让转发器的「有无其他 handler」判定确定。 */
function isolateSignal(signal: "SIGINT" | "SIGTERM"): () => void {
  const saved = process.listeners(signal) as Array<(...args: unknown[]) => void>;
  process.removeAllListeners(signal);
  return () => { for (const listener of saved) process.on(signal, listener as never); };
}

posixOnly("Batch69SignalTest.test_signal_no_other_handler_kills_and_exits_143", async () => {
  const restore = isolateSignal("SIGTERM");
  const exits: number[] = [];
  const uninstall = installTrackedProcessTreeSignalForwarding({
    graceMs: 500,
    onExit: (code) => { exits.push(code); },
  });
  const { child, beat, dir } = spawnHeartbeat(false);
  try {
    registerTrackedProcessTree(child, "test-sigterm");
    await until(() => statSync(beat).size > 0);
    process.emit("SIGTERM");
    await until(() => exits.length > 0);
    expect(exits).toEqual([143]);
    await expectHeartbeatStopped(beat);
  } finally {
    uninstall();
    restore();
    try { killProcessTree(child); } catch { /* 已死 */ }
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);

posixOnly("Batch69SignalTest.test_signal_with_other_handler_kills_without_stealing_exit", async () => {
  const restore = isolateSignal("SIGINT");
  const exits: number[] = [];
  let otherCalls = 0;
  const other = (): void => { otherCalls += 1; };
  process.on("SIGINT", other);
  const uninstall = installTrackedProcessTreeSignalForwarding({
    graceMs: 500,
    onExit: (code) => { exits.push(code); },
  });
  const { child, beat, dir } = spawnHeartbeat(false);
  try {
    registerTrackedProcessTree(child, "test-sigint-other");
    await until(() => statSync(beat).size > 0);
    process.emit("SIGINT");
    await until(() => trackedProcessTreeCount() === 0);
    await sleep(100);
    // 退出语义归其他 handler：转发器只杀组、不 exit；复位后第二次信号
    // 仍走正常转发（不误判强退）。
    expect(otherCalls).toBe(1);
    expect(exits).toEqual([]);
    process.emit("SIGINT");
    await sleep(100);
    expect(otherCalls).toBe(2);
    expect(exits).toEqual([]);
    await expectHeartbeatStopped(beat);
  } finally {
    uninstall();
    process.removeListener("SIGINT", other);
    restore();
    try { killProcessTree(child); } catch { /* 已死 */ }
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);

posixOnly("Batch69SignalTest.test_second_signal_force_kills_and_exits_130", async () => {
  const restore = isolateSignal("SIGINT");
  const exits: number[] = [];
  const uninstall = installTrackedProcessTreeSignalForwarding({
    graceMs: 5000,
    onExit: (code) => { exits.push(code); },
  });
  const { child, beat, dir } = spawnHeartbeat(true);
  try {
    registerTrackedProcessTree(child, "test-second-signal");
    await until(() => statSync(beat).size > 0);
    process.emit("SIGINT");
    // 等 TERM 派发、组长退出而忽略 TERM 的孙进程还活着（宽限 5 秒未到）。
    await sleep(400);
    expect(exits).toEqual([]);
    process.emit("SIGINT");
    // 二次信号不被吞：同步强杀 + 立即 130，不等满宽限。
    expect(exits).toEqual([130]);
    await expectHeartbeatStopped(beat);
  } finally {
    uninstall();
    restore();
    try { killProcessTree(child); } catch { /* 已死 */ }
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);

test("Batch69SignalTest.test_call_sites_registered_and_cli_wired", () => {
  // 三处 detached 拉起登记（hook/seatbelt/lsp）。
  expect(read("hooks.ts")).toContain('registerTrackedProcessTree(child, "hook")');
  expect(read("seatbelt.ts")).toContain('registerTrackedProcessTree(child, "seatbelt")');
  expect(read("lsp.ts")).toContain('registerTrackedProcessTree(child, "lsp")');
  // cli：main 安装转发器，REPL SIGINT/正常退出与 gateway 停机前杀登记组。
  const cli = read("cli.ts");
  expect(cli).toContain("installTrackedProcessTreeSignalForwarding()");
  expect(cli.match(/killTrackedProcessTrees\(2000\)/g)?.length).toBeGreaterThanOrEqual(3);
});
