// src/retention.ts — 启动保留清扫编排（第 57 批）。
//
// gateway.start 与 bot.startPolling 启动时（pruneCorruptBackups 同
// 位置）各调一次，五件事：① 磁盘水位低于线只 stderr 警告一行
// （启动不因水位拒绝，会话/记忆/审计写永远不 gate）；② sessions
// opt-in 保留清扫（memory.pruneSessions，未设 env 不删）；③ 记忆
// 总量只警告不删；④ video spool 孤儿 + 整目录 opt-in 保留
// （videoCall.sweepVideoRetention）；⑤ 终态 run 目录保留
// （RunStore.pruneTerminalRuns，第 58 批挂启动——此前只在
// recordStandaloneEvent 顺手跑，纯网关/Bot 长驻不记独立事件时
// runs 只涨不删；keep 口径不变 NYRA_LIMIT_RUNS_KEEP 默认 1000，
// 非终态永不删）。每件独立 try，清扫失败绝不拦启动；删了东西
// 才报数，没删不刷屏。
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { memorySizeWarning, pruneSessions } from "./memory.ts";
import { checkDiskWatermark, limitFromEnv, optInLimitFromEnv } from "./resourceLimits.ts";
import { tidyRetentionSweep } from "./memoryTidy.ts";
import { RunStore } from "./runs.ts";
import { sweepVideoRetention } from "./videoCall.ts";

export function retentionStartupSweep(home: string, activeSessionIds?: Iterable<string>): void {
  try {
    const watermark = checkDiskWatermark(home);
    if (!watermark.ok) process.stderr.write(`警告：${watermark.problem}\n`);
  } catch { /* 水位探活失败不拦启动 */ }
  try {
    const removed = pruneSessions(home, activeSessionIds ? { activeIds: activeSessionIds } : undefined);
    if (removed > 0) {
      process.stderr.write(`sessions 保留清扫：已删 ${removed} 份超保留期会话（NYRA_LIMIT_SESSIONS_KEEP）。\n`);
    }
  } catch { /* 清扫失败不拦启动 */ }
  try {
    const warning = memorySizeWarning(home);
    if (warning) process.stderr.write(`警告：${warning}\n`);
  } catch { /* 记忆总量探活失败不拦启动 */ }
  try {
    const { spoolRemoved, callsRemoved } = sweepVideoRetention(home);
    if (spoolRemoved > 0 || callsRemoved > 0) {
      process.stderr.write(`video 落盘清扫：删 spool 孤儿帧 ${spoolRemoved} 份、超保留期通话目录 ${callsRemoved} 个。\n`);
    }
  } catch { /* 清扫失败不拦启动 */ }
  try {
    // 第 60 批：tidy 账本默认不删只警告，opt-in 才裁 applied。
    const { removed, warning } = tidyRetentionSweep(home);
    if (removed > 0) {
      process.stderr.write(`memory-tidy 保留清扫：已裁 ${removed} 条最旧 applied 改动（NYRA_LIMIT_MEMORY_TIDY_APPLIED_KEEP），对应 undo 已永久失效。\n`);
    }
    if (warning) process.stderr.write(`警告：${warning}\n`);
  } catch { /* 清扫失败不拦启动 */ }
  try {
    tasksRetentionSweep(home);
  } catch { /* 清扫失败不拦启动 */ }
  try {
    const removed = new RunStore(join(home, "runs")).pruneTerminalRuns();
    if (removed > 0) {
      process.stderr.write(`runs 保留清扫：已删 ${removed} 个超保留期终态 run 目录（NYRA_LIMIT_RUNS_KEEP）。\n`);
    }
  } catch { /* 清扫失败不拦启动 */ }
}

/**
 * tasks/ 保留清扫（第 60 批，机主口径保守默认）：任务目录此前从未
 * 被任何清扫扫过（pruneTerminalRuns 只扫 runs/），自动派发
 * （heartbeat/watch/邮件/看板）下持续增长，且 worker 每轮全量读
 * state.json。默认不删：终态目录数超 NYRA_LIMIT_TASKS_WARN_COUNT
 * （默认 1000，0 禁用）只 stderr 警告；机主设
 * NYRA_LIMIT_TASKS_KEEP 才裁最旧终态目录（非终态/读不了永不删，
 * pruneTerminalRuns 既有保护；显式传 keep，不借 runs 的 env）。
 * worker.lock 被活进程持有时整轮跳过，免与 worker 认领竞态。
 */
export function tasksRetentionSweep(home: string): { removed: number; warned: boolean } {
  const dir = join(home, "tasks");
  try {
    const pidRaw = readFileSync(join(dir, "worker.lock"), "utf-8").trim();
    if (/^\d+$/.test(pidRaw)) {
      const pid = parseInt(pidRaw, 10);
      if (pid !== process.pid) {
        try { process.kill(pid, 0); return { removed: 0, warned: false }; } catch { /* 死 pid 不拦 */ }
      }
    }
  } catch { /* 无锁文件不拦 */ }
  const keep = optInLimitFromEnv("TASKS_KEEP", 10, 10_000_000);
  if (keep !== null) {
    const removed = new RunStore(dir).pruneTerminalRuns(keep);
    if (removed > 0) {
      process.stderr.write(`tasks 保留清扫：已删 ${removed} 个超保留期终态任务目录（NYRA_LIMIT_TASKS_KEEP）。\n`);
    }
    return { removed, warned: false };
  }
  const warnCount = limitFromEnv("TASKS_WARN_COUNT", 1000, 0, 10_000_000);
  if (warnCount === 0) return { removed: 0, warned: false };
  const terminal = new Set(["completed_unverified", "verified", "verify_failed", "failed", "incomplete"]);
  let count = 0;
  try {
    for (const st of new RunStore(dir).list()) if (terminal.has(st.status)) count += 1;
  } catch { return { removed: 0, warned: false }; }
  if (count <= warnCount) return { removed: 0, warned: false };
  process.stderr.write(
    `警告：tasks/ 终态任务目录 ${count} 个，超过警告线 ${warnCount}（NYRA_LIMIT_TASKS_WARN_COUNT，0 为禁用）。默认不删；机主可设 NYRA_LIMIT_TASKS_KEEP=<保留数> 裁最旧终态目录（task show/resume 对被裁任务将查不到）。\n`);
  return { removed: 0, warned: true };
}
