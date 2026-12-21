// src/optimizerArms.ts — G-P1-29：UCB 臂账本（叶模块）。
//
//   评测驱动的优化闭环里，臂（arm）= 一类评测失败（类别 + 首个未通过的
//   验收项）。每条臂记拉动次数（pulls，提议走到 verify 的次数）与奖励
//   和（rewards，verify 放行记 1、失败记 0），用 UCB1 选下一条最值得
//   试的臂：score = 均值 + C·sqrt(ln(总拉动 + 1) / 拉动)，没拉过的臂
//   优先（+Infinity）。纯算术，不调模型、不花 token。
//
//   本文件只引 node 内置 + config，不引 optimizer.ts / evalLoop.ts，
//   两边都能引它而不成环。第 96 批：第 95 批暂居 optimizer.ts 的
//   Async 双生迁回本叶模块（判定口径不变），optimizer.ts 只
//   import/re-export 保持 API 不变；同步版保留兼容并标 @deprecated。
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { renameRetrySync, renameRetryAsync } from "./leafLock.ts";
import { copyCorruptIfUnchangedAsync, copyCorruptIfUnchangedSync, fileFingerprintAsync, fileFingerprintSync } from "./corruptBackup.ts";
import {
  lstat as lstatAsync, mkdir as mkdirAsync,
  open as openAsync, readFile as readFileAsync, rm as rmAsync,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { resolveHome } from "./config.ts";

export class OptimizerArmsError extends Error {}

const ARMS_FILE = "optimizer-arms.json";
const MAX_RUNS_KEPT = 20;

/** 一条臂：一类评测失败（类别 + 首个未通过的验收项 id）。 */
export interface OptimizerArm {
  key: string;
  category: string;
  checkId: string;
  pulls: number;
  rewards: number;
  createdAt: string;
  lastTriedAt: string | null;
}

export interface EvalLoopRunRecord {
  id: string;
  at: string;
  reportId: string;
  clusters: string[];
  drafted: string[];
  reused: string[];
  rankedArms: string[];
}

export interface ArmsLedger {
  version: 1;
  arms: OptimizerArm[];
  runs: EvalLoopRunRecord[];
}

/** UCB 探索系数（UCB1 经典值 sqrt(2)）。 */
export const UCB_EXPLORATION = Math.SQRT2;

function nowIso(): string {
  return new Date().toISOString().replace(/\+00:00$/, "Z");
}

function backupCorrupt(path: string, fp: string): void {
  try {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    copyCorruptIfUnchangedSync(path, `${path}.corrupt-${stamp}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp);
  } catch { /* ignore */ }
}

function saveJsonAtomic(home: string, file: string, data: unknown): void {
  const path = join(resolveHome(home), file);
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) {
    throw new OptimizerArmsError(`${file} 不能是符号链接`);
  }
  const tmp = join(dirname(path), `.${file}-${process.pid}-${randomBytes(4).toString("hex")}`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(data, null, 2) + "\n", null, "utf-8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameRetrySync(tmp, path);
}

/** 臂账本整表校验（第 96 批抽出，同步/async 双生共用判定核心）：
 * 版本须为 1 且 arms/runs 须为数组，口径逐字不变。 */
function isArmsLedger(raw: unknown): raw is ArmsLedger {
  const ledger = raw as ArmsLedger;
  return !!ledger && typeof ledger === "object" && ledger.version === 1 &&
    Array.isArray(ledger.arms) && Array.isArray(ledger.runs);
}

/** @deprecated 第 96 批登记：async 路径改用 loadArmsLedgerAsync；
 * 同步版保留兼容。 */
export function loadArmsLedger(home: string): ArmsLedger {
  const path = join(resolveHome(home), ARMS_FILE);
  if (!existsSync(path)) return { version: 1, arms: [], runs: [] };
  if (lstatSync(path).isSymbolicLink()) throw new OptimizerArmsError(`${ARMS_FILE} 不能是符号链接`);
  let raw: unknown;
  const fp = fileFingerprintSync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    backupCorrupt(path, fp);
    throw new OptimizerArmsError(`${ARMS_FILE} 损坏，已备份，请检查后恢复`);
  }
  if (!isArmsLedger(raw)) {
    backupCorrupt(path, fp);
    throw new OptimizerArmsError(`${ARMS_FILE} 格式无效，已备份`);
  }
  return raw;
}

/** @deprecated 第 96 批登记：async 路径改用 saveArmsLedgerAsync；
 * 同步版保留兼容。 */
function saveArmsLedger(home: string, ledger: ArmsLedger): void {
  saveJsonAtomic(home, ARMS_FILE, ledger);
}

export function totalPulls(arms: OptimizerArm[]): number {
  return arms.reduce((n, a) => n + a.pulls, 0);
}

/**
 * UCB1 分数：均值 + C·sqrt(ln(总拉动 + 1) / 拉动)。
 * 没拉过的臂回 +Infinity（先各试一次）；总拉动为 0 时所有臂都是 +Infinity。
 */
export function ucbScore(arm: OptimizerArm, total: number, exploration: number = UCB_EXPLORATION): number {
  if (arm.pulls <= 0) return Number.POSITIVE_INFINITY;
  const mean = arm.rewards / arm.pulls;
  return mean + exploration * Math.sqrt(Math.log(total + 1) / arm.pulls);
}

/** 按 UCB 分数从高到低排；分数相等时按 key 升序（确定性，不靠插入顺序）。 */
export function rankArms(arms: OptimizerArm[]): OptimizerArm[] {
  const total = totalPulls(arms);
  return [...arms].sort((a, b) => {
    const d = ucbScore(b, total) - ucbScore(a, total);
    if (d !== 0) return d;
    return a.key.localeCompare(b.key);
  });
}

/** 取一条臂（不存在就新建，pulls/rewards 均为 0）。
 * @deprecated 第 96 批登记：async 路径改用 ensureArmAsync；同步版保留兼容。 */
export function ensureArm(home: string, key: string, meta: { category: string; checkId: string }): OptimizerArm {
  const ledger = loadArmsLedger(home);
  let arm = ledger.arms.find((a) => a.key === key);
  if (!arm) {
    arm = { key, category: meta.category, checkId: meta.checkId, pulls: 0, rewards: 0, createdAt: nowIso(), lastTriedAt: null };
    ledger.arms.push(arm);
    saveArmsLedger(home, ledger);
  }
  return arm;
}

/**
 * 记一次拉动结果：verify 放行记奖励 1，失败记 0。
 * 臂不存在时先建（category/checkId 从 key 里拆，key 形如 <类别>:<验收项>）。
 * @deprecated 第 96 批登记：async 路径改用 recordArmRewardAsync；同步版保留兼容。
 */
export function recordArmReward(home: string, key: string, reward: 0 | 1): OptimizerArm {
  const ledger = loadArmsLedger(home);
  let arm = ledger.arms.find((a) => a.key === key);
  if (!arm) {
    const [category, ...rest] = key.split(":");
    arm = { key, category: category || "unknown", checkId: rest.join(":") || "no-checks", pulls: 0, rewards: 0, createdAt: nowIso(), lastTriedAt: null };
    ledger.arms.push(arm);
  }
  arm.pulls += 1;
  arm.rewards += reward;
  arm.lastTriedAt = nowIso();
  saveArmsLedger(home, ledger);
  return arm;
}

/** 记一轮 loop 的运行记录（只留最近 20 轮）。
 * @deprecated 第 96 批登记：async 路径改用 recordLoopRunAsync；同步版保留兼容。 */
export function recordLoopRun(home: string, run: EvalLoopRunRecord): void {
  const ledger = loadArmsLedger(home);
  ledger.runs.unshift(run);
  if (ledger.runs.length > MAX_RUNS_KEPT) ledger.runs.length = MAX_RUNS_KEPT;
  saveArmsLedger(home, ledger);
}

// ---- 第 96 批：UCB 臂账本整表读写 async 双生（自 optimizer.ts 迁回）----
// 整表读写走 fs/promises 真 async IO；校验判定与同步版共用
// isArmsLedger，文案/fail-closed 口径逐字一致：不存在回空账、符号
// 链接拒绝、损坏/格式无效先备份再抛错（OptimizerArmsError）、原子写 0600。

async function backupCorruptAsync(path: string, fp: string): Promise<void> {
  try {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    await copyCorruptIfUnchangedAsync(path, `${path}.corrupt-${stamp}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp);
  } catch { /* ignore */ }
}

/** saveJsonAtomic 的 async 等价（第 96 批迁回）：原子写 0600、符号
 * 链接拒绝抛 OptimizerArmsError，口径同同步版。 */
async function saveJsonAtomicAsync(home: string, file: string, data: unknown): Promise<void> {
  const path = join(resolveHome(home), file);
  await mkdirAsync(dirname(path), { recursive: true });
  let symlinkError: Error | null = null;
  try {
    if ((await lstatAsync(path)).isSymbolicLink()) {
      symlinkError = new OptimizerArmsError(`${file} 不能是符号链接`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
  }
  if (symlinkError) throw symlinkError;
  const tmp = join(dirname(path), `.${file}-${process.pid}-${randomBytes(4).toString("hex")}`);
  const fh = await openAsync(tmp, "w", 0o600);
  try {
    await fh.writeFile(JSON.stringify(data, null, 2) + "\n", "utf-8");
    await fh.sync();
  } finally {
    await fh.close();
  }
  try {
    await renameRetryAsync(tmp, path);
  } catch (err) {
    try { await rmAsync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

/** loadArmsLedger 的 async 等价（第 95 批、第 96 批迁回）：不存在返回
 * 空账；符号链接拒绝；损坏/格式无效先备份再抛错，文案/错误类与同步版逐字一致。 */
export async function loadArmsLedgerAsync(home: string): Promise<ArmsLedger> {
  const path = join(resolveHome(home), ARMS_FILE);
  let st;
  try {
    st = await lstatAsync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { version: 1, arms: [], runs: [] };
    }
    throw err;
  }
  if (st.isSymbolicLink()) throw new OptimizerArmsError(`${ARMS_FILE} 不能是符号链接`);
  let raw: unknown;
  const fp = await fileFingerprintAsync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(await readFileAsync(path, "utf-8"));
  } catch {
    await backupCorruptAsync(path, fp);
    throw new OptimizerArmsError(`${ARMS_FILE} 损坏，已备份，请检查后恢复`);
  }
  if (!isArmsLedger(raw)) {
    await backupCorruptAsync(path, fp);
    throw new OptimizerArmsError(`${ARMS_FILE} 格式无效，已备份`);
  }
  return raw;
}

/** saveArmsLedger 的 async 等价（第 95 批、第 96 批迁回）：整表原子写
 * 0600，符号链接拒绝抛 OptimizerArmsError，口径同同步版。 */
async function saveArmsLedgerAsync(home: string, ledger: ArmsLedger): Promise<void> {
  await saveJsonAtomicAsync(home, ARMS_FILE, ledger);
}

/** ensureArm 的 async 等价（第 95 批、第 96 批迁回）：臂不存在才新建
 * 并落盘，已存在不写盘，口径同同步版。 */
export async function ensureArmAsync(
  home: string, key: string, meta: { category: string; checkId: string },
): Promise<OptimizerArm> {
  const ledger = await loadArmsLedgerAsync(home);
  let arm = ledger.arms.find((a) => a.key === key);
  if (!arm) {
    arm = { key, category: meta.category, checkId: meta.checkId, pulls: 0, rewards: 0, createdAt: nowIso(), lastTriedAt: null };
    ledger.arms.push(arm);
    await saveArmsLedgerAsync(home, ledger);
  }
  return arm;
}

/** recordArmReward 的 async 等价（第 95 批、第 96 批迁回）：臂不存在
 * 先建（类别/验收项从 key 拆），拉动/奖励回填口径同同步版。 */
export async function recordArmRewardAsync(
  home: string, key: string, reward: 0 | 1,
): Promise<OptimizerArm> {
  const ledger = await loadArmsLedgerAsync(home);
  let arm = ledger.arms.find((a) => a.key === key);
  if (!arm) {
    const [category, ...rest] = key.split(":");
    arm = { key, category: category || "unknown", checkId: rest.join(":") || "no-checks", pulls: 0, rewards: 0, createdAt: nowIso(), lastTriedAt: null };
    ledger.arms.push(arm);
  }
  arm.pulls += 1;
  arm.rewards += reward;
  arm.lastTriedAt = nowIso();
  await saveArmsLedgerAsync(home, ledger);
  return arm;
}

/** recordLoopRun 的 async 等价（第 95 批、第 96 批迁回）：只留最近
 * 20 轮，口径同同步版。 */
export async function recordLoopRunAsync(home: string, run: EvalLoopRunRecord): Promise<void> {
  const ledger = await loadArmsLedgerAsync(home);
  ledger.runs.unshift(run);
  if (ledger.runs.length > MAX_RUNS_KEPT) ledger.runs.length = MAX_RUNS_KEPT;
  await saveArmsLedgerAsync(home, ledger);
}
