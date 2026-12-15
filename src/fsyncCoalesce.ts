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
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";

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

/**
 * 整写耐久档位（第 37 批统一口径，清单见 docs/governance.md「落盘口径」）：
 * - "sync"：tmp 写完先 fsync 再 rename——安全/授权/裁决状态与低频用户
 *   配置，丢一版的后果（放宽权限、丢审批、丢会话）远大于一次刷盘成本。
 * - "coalesced"：rename 后进 250ms 合并窗口——高频进度/检查点/可重建
 *   缓存，断电最多丢一个窗口，读者立刻可见、进程崩溃不丢。
 * - "none"：不刷盘——纯缓存且明确可重建才许用，须在调用处写明重建路径。
 * 新整写必须选档，不许再各写一份 tmp+rename 且不表态。
 */
export type WriteDurability = "sync" | "coalesced" | "none";

/**
 * 原子整写（同目录 tmp + rename），耐久按档位。tmp 名只取 basename
 * （Windows 路径教训同 memory.ts atomicTmpPath）。mode 缺省 0o600，
 * rename 后再 chmod 一次收紧既有宽权限文件（失败忽略，Windows 无
 * POSIX 权限位）；dirMode 给了才带 mode 建目录。
 */
export function atomicWriteFileSync(
  path: string,
  data: string | Buffer,
  opts: { durability?: WriteDurability; mode?: number | null; dirMode?: number; chmodAfter?: boolean } = {},
): void {
  const durability = opts.durability ?? "sync";
  // mode 缺省 0o600；显式给数 = 精确权限位（rename 前 chmod 到位，不被
  // umask 吃掉）；给 null = 不收紧，走创建默认（用户文件新写用）。
  const mode = opts.mode === undefined ? 0o600 : opts.mode;
  const dir = dirname(path);
  mkdirSync(dir, opts.dirMode === undefined ? { recursive: true } : { recursive: true, mode: opts.dirMode });
  // 第 47 批：tmp 用 "wx" 排他创建——"w" 会跟随预置的同名符号链接把
  // 内容写到链接目标（同机攻击者可预埋链接），wx 撞名直接 EEXIST，
  // 换个随机名重试（上限 8 次，撞满说明目录里全是预埋文件，抛错）。
  let tmp = "";
  let fd = -1;
  for (let attempt = 0; attempt < 8; attempt++) {
    tmp = join(dir, `.${basename(path)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
    try {
      fd = openSync(tmp, "wx", mode ?? 0o666);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST" || attempt === 7) throw err;
    }
  }
  try {
    if (typeof data === "string") writeSync(fd, data, null, "utf-8");
    else writeSync(fd, data);
    if (durability === "sync") fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  if (mode !== null) {
    try { chmodSync(tmp, mode); } catch { /* Windows 没有 POSIX 权限位 */ }
  }
  try {
    renameSync(tmp, path);
  } catch (err) {
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
  if (mode !== null && opts.chmodAfter !== false) {
    try { chmodSync(path, mode); } catch { /* Windows 没有 POSIX 权限位 */ }
  }
  if (durability === "coalesced") scheduleCoalescedFsync(path);
}
