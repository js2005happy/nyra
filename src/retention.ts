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
import { memorySizeWarning, pruneSessions } from "./memory.ts";
import { checkDiskWatermark } from "./resourceLimits.ts";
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
    const removed = new RunStore(join(home, "runs")).pruneTerminalRuns();
    if (removed > 0) {
      process.stderr.write(`runs 保留清扫：已删 ${removed} 个超保留期终态 run 目录（NYRA_LIMIT_RUNS_KEEP）。\n`);
    }
  } catch { /* 清扫失败不拦启动 */ }
}
