// src/procTree.ts — 第 68 批：超时/取消时杀整棵进程树（统一 helper）。
//
// 此前各 spawn 点各写一份 killTree：有的只杀直接子进程（孙进程成孤儿、
// 占着 stdout 管道让 close 迟迟不来），有的 POSIX 组杀但 Windows 只单杀
// （cmd.exe 死了、它起的命令还活着）。本模块收口成一处：
//   - treeSpawnOptions()：spawn 时带上，POSIX 让子进程自成进程组
//     （detached），超时才能 kill(-pid) 整组；Windows 不 detached
//     （会另开控制台窗口、且 stdio 语义不同），靠 taskkill /T 杀树。
//   - killProcessTree()：POSIX 组杀、失败回退单杀；Windows 走
//     System32 绝对路径 taskkill /pid <pid> /T（SIGKILL 时加 /F），
//     taskkill 起不来/失败回退 child.kill 单杀。
//   - killProcessTreeEscalating()：先 SIGTERM 整组、宽限后 SIGKILL 整组，
//     给子进程留收尾机会（LSP 服务器、浏览器、桌面命令这类长驻/有状态的）。
//
// 诚实边界（别夸大）：
//   - 组杀只覆盖**同进程组**内的进程。子进程主动 setsid / setpgid
//     逃逸出进程组的，不在本 helper 射程内——那要靠沙箱的 pid namespace
//     （bwrap）或 Job Object（Windows）兜底，本模块不替代它们。
//   - detached 后终端 Ctrl+C 的 SIGINT 只到父进程、**不直达**子进程组：
//     调用方必须保证自己的 shutdown/close/abort/超时路径会调本 helper
//     收尸；父进程被 SIGKILL 硬杀时整组会成孤儿继续跑，本模块救不了。
//     第 69 批补登记表 + cli 信号转发（见文件尾）：登记过的在跑组在
//     SIGINT/SIGTERM/正常退出时由 cli 统一升级杀，不再只靠各调用点自律。
//   - Windows taskkill 是异步 spawn：killProcessTree 返回 true 只表示
//     已派发/信号已送达，不保证目标已退出；要确认退出仍等 close 事件。
//   - pid 复用竞态：目标退出后 pid 被系统复用给无关进程时，组杀可能
//     误伤——窗口极小且各调用点都在 close 前后紧挨着杀，接受此边界
//     （eval/live 在 close 后收尸正是靠这一点，见下）。
//
// 只依赖 node:child_process（叶模块，任何地方可静态导入不怕循环）。
import { spawn } from "node:child_process";

/** 可杀目标：ChildProcess（或同形状的假对象）或裸 pid（启动记录里只剩 pid 时）。 */
export interface ProcessTreeChild {
  pid?: number | undefined;
  kill(signal?: NodeJS.Signals): boolean;
  once?(event: "exit" | "close", listener: () => void): unknown;
}

export type ProcessTreeTarget = number | ProcessTreeChild;

/** spawn 选项：POSIX detached 自成进程组（组杀前提）；Windows 靠 taskkill /T，不 detached。 */
export function treeSpawnOptions(): { detached: boolean } {
  return { detached: process.platform !== "win32" };
}

function targetPid(target: ProcessTreeTarget): number | undefined {
  const pid = typeof target === "number" ? target : target.pid;
  return typeof pid === "number" && Number.isInteger(pid) && pid > 1 ? pid : undefined;
}

/** 单杀回退：true=信号送达或目标已不在（ESRCH）；false=真失败（EPERM 等，可重试）。 */
function killSingle(target: ProcessTreeTarget, pid: number | undefined, signal: NodeJS.Signals): boolean {
  if (typeof target !== "number") {
    try {
      // child.kill 返回 false 多为「已退出」——没什么可杀的，按成功计；
      // 真失败（权限）走抛错或下面的 pid 路径区分不了，接受此口径。
      target.kill(signal);
      return true;
    } catch { /* 落到 pid 单杀再试 */ }
  }
  if (pid === undefined) return false;
  try {
    process.kill(pid, signal);
    return true;
  } catch (err) {
    // ESRCH：进程已不在，收尸目的已达成；其余（EPERM 等）是真失败。
    return (err as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/**
 * 杀整棵进程树。默认 SIGKILL 直发（超时/取消的既有语义）。
 * 返回 true 表示信号已送达整组（Windows 为 taskkill 已派发）或目标已不在；
 * false 表示真失败（如 EPERM），调用方据此保留记录重试。
 *
 * 注意：不做 exitCode/signalCode 守卫——直接子进程已退出（close 已到）
 * 时组里可能还留着孙进程，仍要组杀收尸（eval/live 的 close 后 kill
 * 就是这个用途）；组已空时 kill(-pid) 抛 ESRCH，吞掉即可。
 */
export function killProcessTree(target: ProcessTreeTarget, signal: NodeJS.Signals = "SIGKILL"): boolean {
  const pid = targetPid(target);
  if (pid === undefined) {
    // 没 pid（spawn 失败/假对象）：只能试 child.kill 单杀。
    return killSingle(target, undefined, signal);
  }
  if (process.platform === "win32") {
    // Windows：taskkill /T 才连带子孙进程；child.kill() 只杀直接子进程。
    // 用 System32 绝对路径，不裸名 spawn（Windows 会先搜当前目录，
    // cwd 里放 taskkill.exe 能顶替）；pid 是内部数字、argv 直传。
    // SIGTERM 时不加 /F（给目标收尾机会，宽限后 escalating 再 /F 强杀）；
    // 无窗口进程 taskkill 非 /F 会失败，close 非零时回退单杀。
    const taskkill = `${process.env["SystemRoot"] ?? "C:\\Windows"}\\System32\\taskkill.exe`;
    const args = ["/pid", String(pid), "/T", ...(signal === "SIGKILL" ? ["/F"] : [])];
    try {
      const killer = spawn(taskkill, args, { windowsHide: true, stdio: "ignore" });
      let fellBack = false;
      const fallback = (): void => {
        if (fellBack) return;
        fellBack = true;
        killSingle(target, pid, signal);
      };
      // spawn 的异步 error 也要接住，否则未处理 error 事件会把父进程炸掉
      // （try/catch 只接同步抛错）；失败回退单杀。
      killer.on("error", fallback);
      killer.on("close", (code) => { if (code !== 0) fallback(); });
      return true;
    } catch {
      return killSingle(target, pid, signal);
    }
  }
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    // 组不存在（未 detached 的子进程不在自己组里 / 组已空 ESRCH /
    // EPERM）：回退单杀，ESRCH 在 killSingle 里按已收尸计。
    return killSingle(target, pid, signal);
  }
}

/**
 * 升级杀：先 SIGTERM 整组，graceMs 后仍未退出再 SIGKILL 整组。
 * 子进程（对象形态）在宽限内退出则取消定时器；裸 pid 无 exit 事件可听，
 * 宽限到点直接组杀（组已空则 ESRCH 吞掉，顺带收掉忽略 TERM 的孙进程）。
 * 定时器 unref：不拖住父进程退出——代价是父进程在宽限内退出时 SIGKILL
 * 那步不会执行（一次性 CLI 调用方须知，见文件头边界）。
 * 返回 SIGTERM 那步是否送达（同 killProcessTree 口径）。
 */
export function killProcessTreeEscalating(target: ProcessTreeTarget, graceMs = 2000): boolean {
  const delivered = killProcessTree(target, "SIGTERM");
  const timer = setTimeout(() => {
    killProcessTree(target, "SIGKILL");
  }, Math.max(0, graceMs));
  timer.unref?.();
  if (typeof target !== "number" && typeof target.once === "function") {
    const cancel = (): void => clearTimeout(timer);
    try {
      target.once("exit", cancel);
      target.once("close", cancel);
    } catch { /* 假对象 once 抛错不影响已派发的 TERM 与定时器 */ }
  }
  return delivered;
}

// ---- 第 69 批：在跑子进程组登记表 + cli 信号转发 ----
//
// 背景：68 批 detached 后 Ctrl+C 不直达子组，REPL SIGINT 退出（exit 130）
// 或一次性任务被 SIGTERM 时，在跑的 hook/seatbelt/lsp 组没人收尸成孤儿。
// 登记口径：detached 拉起处 register，子进程 exit/close/error 自动注销
// （也可手动注销，幂等）；cli 入口 install 转发器后：
//   - SIGINT/SIGTERM 到达先对登记组升级杀（TERM→宽限→KILL，await 宽限）；
//   - 若另有 handler（REPL 的 SIGINT、gateway/bot 的双信号）拥有退出语义，
//     转发器只杀组、不抢退出；若只有转发器（一次性任务、REPL 的 SIGTERM），
//     杀完按原语义退出码 130/143 退出，信号不被吞；
//   - 宽限内再来一次信号 = 强退：同步 SIGKILL 登记组 + 立即按码退出，
//     与此前「第二次 Ctrl+C 走默认行为」等价且不留孤儿；
//   - process 'exit' 同步兜底：正常退出/被 exit() 时登记组同步 SIGKILL
//     （exit 事件里只能同步，宽限升级杀靠信号路径与 cli 退出前 await）。
// 诚实边界：直接子进程已退出、孙进程重定向 stdio 后仍在组里跑的，登记
// 已随 exit/close 注销，退出时收不到（登记后续）；父进程 SIGKILL 硬死
// 仍救不了；setsid 逃逸者同文件头边界。

interface TrackedEntry {
  target: ProcessTreeTarget;
  pid: number;
  label: string;
  exited: boolean;
  /** 正在进行的升级杀（并发 killTracked 合流到同一条，不重复发 TERM）。 */
  killing: Promise<void> | null;
}

const tracked = new Map<number, TrackedEntry>();

/**
 * 登记一个在跑子进程组（detached 拉起后立刻调）。pid 无效（spawn 失败）
 * 时静默不登记。返回注销函数（幂等）；子进程对象形态还会挂 exit/close/
 * error 自动注销。同一 pid 重复登记只保留首条（pid 复用窗口内防串条）。
 */
export function registerTrackedProcessTree(target: ProcessTreeTarget, label = ""): () => void {
  const pid = targetPid(target);
  if (pid === undefined) return () => { /* 无 pid 可登记 */ };
  const existing = tracked.get(pid);
  if (existing) return () => { if (tracked.get(pid) === existing) tracked.delete(pid); };
  const entry: TrackedEntry = { target, pid, label, exited: false, killing: null };
  tracked.set(pid, entry);
  const onChildGone = (): void => {
    entry.exited = true;
    // 升级杀进行中不注销：直接子进程先退、组里忽略 TERM 的孙进程还
    // 活着时，二次信号强退/'exit' 同步兜底还要靠这条登记 KILL 整组；
    // killEntryEscalating 收尾时删。无杀进行时照常注销（见节头边界）。
    if (!entry.killing && tracked.get(pid) === entry) tracked.delete(pid);
  };
  if (typeof target !== "number" && typeof target.once === "function") {
    try {
      target.once("exit", onChildGone);
      target.once("close", onChildGone);
      // error 事件不在 ProcessTreeChild 形状里（spawn 失败走它）：有就挂，
      // 挂不上也不影响 exit/close 注销与手动注销。
      (target as { once?: (e: string, l: () => void) => unknown }).once?.("error", onChildGone);
    } catch { /* 假对象 once 抛错：退化为手动注销 */ }
  }
  return () => { if (tracked.get(pid) === entry) tracked.delete(pid); };
}

/** 当前登记在跑组数（测试/诊断用）。 */
export function trackedProcessTreeCount(): number {
  return tracked.size;
}

/** 当前登记快照（pid+来源标签，测试/诊断用）。 */
export function trackedProcessTrees(): Array<{ pid: number; label: string }> {
  return [...tracked.values()].map((e) => ({ pid: e.pid, label: e.label }));
}

/** POSIX 进程组是否还有活成员（kill(-pid, 0) 探活；EPERM=活着但无权）。 */
function processGroupAlive(pid: number): boolean {
  if (process.platform === "win32") return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function killEntryEscalating(entry: TrackedEntry, graceMs: number): Promise<void> {
  // TERM 整组走既有升级杀派发；但它的 KILL 定时器在直接子进程退出时
  // 会被取消——组里忽略 TERM 的孙进程还活着时不能就此放过，所以下面
  // 宽限到点（或组已空）后由本函数亲自补 KILL 步，不依赖那个定时器。
  try { killProcessTreeEscalating(entry.target, graceMs); } catch { /* 派发失败宽限后 KILL 再试 */ }
  const deadline = Date.now() + Math.max(0, graceMs);
  for (;;) {
    const groupAlive = processGroupAlive(entry.pid);
    if (entry.exited && !groupAlive) break;
    if (Date.now() >= deadline) {
      if (!entry.exited || groupAlive) {
        try { killProcessTree(entry.target, "SIGKILL"); } catch { /* 已不在/无权：收尸到此为止 */ }
      }
      break;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  if (tracked.get(entry.pid) === entry) tracked.delete(entry.pid);
}

/**
 * 对全部登记在跑组升级杀（TERM→宽限→KILL）并等宽限走完/组全空。
 * 返回本次快照组数；空登记立即返回 0。并发调用合流：已在杀的条目
 * 不重复发 TERM，新登记条目被后一次调用覆盖。永不抛错。
 */
export async function killTrackedProcessTrees(graceMs = 2000): Promise<number> {
  const entries = [...tracked.values()];
  if (entries.length === 0) return 0;
  await Promise.all(entries.map((entry) => {
    entry.killing ??= killEntryEscalating(entry, graceMs).catch(() => { /* 单条失败不拖其余 */ });
    return entry.killing;
  }));
  return entries.length;
}

/**
 * 同步杀全部登记组（process 'exit' 兜底/二次信号强退用）：只能同步，
 * 默认 SIGKILL 整组、不给宽限。返回组数；空登记返回 0。永不抛错。
 */
export function killTrackedProcessTreesSync(signal: NodeJS.Signals = "SIGKILL"): number {
  const entries = [...tracked.values()];
  tracked.clear();
  for (const entry of entries) {
    try { killProcessTree(entry.target, signal); } catch { /* 同上 */ }
  }
  return entries.length;
}

export interface SignalForwardingOptions {
  /** TERM→KILL 宽限（毫秒），默认 2000。 */
  graceMs?: number;
  /** 无其他 handler 时杀完的退出动作（测试注入；默认 process.exit）。 */
  onExit?: (code: number) => void;
}

let forwardingInstalled: { refs: number; uninstall: () => void } | null = null;

/**
 * 安装 cli 信号转发（SIGINT/SIGTERM + 'exit' 同步兜底），幂等引用计数：
 * 重复安装只加计数，全部 uninstall 后才真摘监听。语义见本节头注释。
 * 返回本次的 uninstall（幂等）。
 */
export function installTrackedProcessTreeSignalForwarding(opts: SignalForwardingOptions = {}): () => void {
  if (forwardingInstalled) {
    forwardingInstalled.refs += 1;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      forwardingInstalled!.refs -= 1;
      if (forwardingInstalled!.refs <= 0) forwardingInstalled!.uninstall();
    };
  }
  const graceMs = opts.graceMs ?? 2000;
  const exit = opts.onExit ?? ((code: number): void => { process.exit(code); });
  let forwarding = false;
  const onSignal = (signal: "SIGINT" | "SIGTERM"): void => {
    const code = signal === "SIGINT" ? 130 : 143;
    if (forwarding) {
      // 宽限内二次信号：强退不被吞——同步 KILL 登记组后立即退出。
      killTrackedProcessTreesSync();
      exit(code);
      return;
    }
    forwarding = true;
    // 本 handler 之外还有 handler 时，退出语义归它（REPL/gateway/bot）：
    // 这里只杀组。没有其他 handler 时杀完自己按原退出码退，信号不被吞。
    const others = process.listenerCount(signal) - 1;
    void killTrackedProcessTrees(graceMs)
      .catch(() => { /* killTracked 本就不抛，兜底防未处理拒绝 */ })
      .then(() => {
        if (others <= 0) { exit(code); return; }
        // 有其他 handler 拥有退出：杀完复位，后续信号重新走一轮转发
        // （如语音会话 Ctrl+C 结束后回 REPL，再按 Ctrl+C 不被误判强退）。
        forwarding = false;
      });
  };
  const onSigint = (): void => onSignal("SIGINT");
  const onSigterm = (): void => onSignal("SIGTERM");
  const onExitSync = (): void => { killTrackedProcessTreesSync(); };
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  process.on("exit", onExitSync);
  const state = {
    refs: 1,
    uninstall: (): void => {
      process.removeListener("SIGINT", onSigint);
      process.removeListener("SIGTERM", onSigterm);
      process.removeListener("exit", onExitSync);
      if (forwardingInstalled === state) forwardingInstalled = null;
    },
  };
  forwardingInstalled = state;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    state.refs -= 1;
    if (state.refs <= 0) state.uninstall();
  };
}
