// src/fsyncCoalesce.ts — 追加写路径的 fsync 合并（第 16 批）。
//
// 背景：会话增量追加、cron 事故账这类 append-only 文件，每追加一行就
// fsync 一次，在慢盘上一次约 20ms，长会话 400 轮保存 / 事故账 505 条
// 就是 8–10 秒（实测 400 次 append+fsync 8033ms，去掉 fsync 4ms；
// fdatasync 也要 6842ms，换同步方式救不了）。
//
// 口径：数据照常 writeSync 立刻落进页缓存——同机读者立刻看得到，
// 进程崩溃不丢；fsync 合并到 250ms 窗口内只做一次（group commit
// 同款做法），窗口内多次追加共用一次刷盘。代价写明：整机断电 /
// 内核崩溃时，最近一个窗口（≤250ms）内追加的行可能丢；读取端
// 本来就跳过半行/坏行（loadSession、listCronIncidents），丢尾行
// 不破坏整份。原子整写（tmp+fsync+rename）不走这里，仍逐次 fsync。
// 进程正常退出前 beforeExit 把待刷的全部刷掉；定时器 unref，
// 不拖住短命 CLI 进程。
import { closeSync, fsyncSync, openSync } from "node:fs";

export const FSYNC_COALESCE_MS = 250;

const pending = new Map<string, ReturnType<typeof setTimeout>>();
let exitHookInstalled = false;

function fsyncPath(path: string): void {
  try {
    const fd = openSync(path, "a", 0o600);
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch { /* 文件被删/改名：整写路径自己已 fsync，这里刷不到不报错 */ }
}

/** 追加写完后调：窗口内同一文件只排一次 fsync。 */
export function scheduleCoalescedFsync(path: string): void {
  if (pending.has(path)) return;
  const timer = setTimeout(() => {
    pending.delete(path);
    fsyncPath(path);
  }, FSYNC_COALESCE_MS);
  timer.unref?.();
  pending.set(path, timer);
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.once("beforeExit", () => flushCoalescedFsync());
  }
}

/** 立刻刷掉待刷的 fsync（给路径只刷那个，不给刷全部）；返回刷了几个。 */
export function flushCoalescedFsync(path?: string): number {
  let flushed = 0;
  for (const [p, timer] of [...pending]) {
    if (path !== undefined && p !== path) continue;
    clearTimeout(timer);
    pending.delete(p);
    fsyncPath(p);
    flushed++;
  }
  return flushed;
}

/** 待刷文件数（测试/诊断用）。 */
export function pendingCoalescedFsyncCount(): number {
  return pending.size;
}
