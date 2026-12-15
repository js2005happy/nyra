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
    const taskkill = `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\taskkill.exe`;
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
