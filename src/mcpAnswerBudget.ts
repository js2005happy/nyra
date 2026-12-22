// src/mcpAnswerBudget.ts — 第 70 批：answer_question 每日预算闸。
//
// 此前 answer_question 只有速率/并发闸（120/min、并发 2），没有总量
// 闸：grant 好友可持续约 720 次/小时、每次最多 4 次模型调用，花机主
// token 无日上限。本模块按「次/本地自然日」计数（不按美元/token：
// 美元闸依赖 opt-in 单价、runner 不回 token 数；每次成本已被
// maxTurns=4 + 问题 2000 字 + 回答 4000 字界定，次×4 即模型调用上界）。
//
// 分档：owner 默认不限（env opt-in 才限，0=停用）；device 每台
// 100/日；grant 每好友 20/日（多 grant 同好友共用，不叠加）；
// 非 owner 全局 200/日（防多好友/多设备叠加，owner 不受影响）。
// env 每次调用现读，改了下一调用生效。
//
// 账本 mcp-answer-budget.json 持久计数（进程重启不清零、多网关进程
// 共用）：fileLock 内读-判-增-原子写 0600，符号链接拒绝；损坏时
// 非 owner fail-closed（备份 .corrupt-<时间戳> 后拒绝并明示修复），
// owner 无上限时不读账本、损坏不伤 owner。只保留最近 35 天。
// 计数点：参数校验后、runner 启动前（准入即计数）；普通失败不退
// （模型可能已调用花钱），唯一退款是 AgentGateBusyError（peer 闸满、
// 模型调用根本没发出，由调用方 releaseAnswer）。
//
// 第 71 批：三写工具（add_memory / forget_session / dispatch_task）
// 进同一预算闸——共用同一账本、同一分档、同一额度池，按权重扣单位
// （1 单位 = 1 次 answer 的成本上界，即最多 4 次模型调用）：
// add_memory / forget_session 只花 1 次审查模型调用，权重 1 是保守
// 高估（还兼作写操作频率闸）；dispatch_task 花 1 次审查 + 入队任务
// 最长 20 轮（addTask 默认 maxTurns），约 21 次模型调用 ≈ 5 单位，
// 权重 5。权重 env 可调（0 = 机主显式豁免该工具，不计数不读账本）。
// 写工具计数点同口径：参数校验后、审查前准入计数；审查 BLOCK 已花
// 审查 token 照常计数，普通失败不退。两个确定没花 token 的拒绝不
// 计数：审查层未开启（reviewWrite 直接 BLOCK、不调模型）与
// dispatch_task 队列已满的入队前预检（见 mcp.ts）。grant 只读到不
// 了写工具，写面实际受闸的是 device（与 answer 混合调用共用额度，
// 不能靠换工具绕开日上限）。
import {
  closeSync, existsSync, fsyncSync, lstatSync, mkdirSync,
  openSync, readFileSync, writeSync,
} from "node:fs";
import { renameRetrySync } from "./leafLock.ts"; // 447 批：远程漏推此文件，rename 走退避重试防 Windows 占用 EPERM
import { copyCorruptIfUnchangedSync, fileFingerprintSync } from "./corruptBackup.ts";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { resolveNyraHome } from "./memory.ts";
import { withFileLock } from "./fileLock.ts";
import { limitFromEnv, optInLimitFromEnv } from "./resourceLimits.ts";
import { localDateString } from "./usageLedger.ts";

export type McpAnswerTier = "owner" | "device" | "grant";

export const MCP_ANSWER_BUDGET_FILE = "mcp-answer-budget.json";
const GLOBAL_BUCKET = "__global_nonowner__";
const KEEP_DAYS = 35;

export interface McpAnswerBudgetLimits {
  owner: number | null;
  device: number;
  grant: number;
  global: number;
}

export function answerBudgetLimits(): McpAnswerBudgetLimits {
  return {
    owner: optInLimitFromEnv("MCP_ANSWER_OWNER_PER_DAY", 0, 1_000_000),
    device: limitFromEnv("MCP_ANSWER_DEVICE_PER_DAY", 100, 0, 1_000_000),
    grant: limitFromEnv("MCP_ANSWER_GRANT_PER_DAY", 20, 0, 1_000_000),
    global: limitFromEnv("MCP_ANSWER_GLOBAL_PER_DAY", 200, 0, 1_000_000),
  };
}

const TIER_ENV: Record<McpAnswerTier | "global", string> = {
  owner: "NYRA_LIMIT_MCP_ANSWER_OWNER_PER_DAY",
  device: "NYRA_LIMIT_MCP_ANSWER_DEVICE_PER_DAY",
  grant: "NYRA_LIMIT_MCP_ANSWER_GRANT_PER_DAY",
  global: "NYRA_LIMIT_MCP_ANSWER_GLOBAL_PER_DAY",
};

const TIER_LABEL: Record<McpAnswerTier, string> = {
  owner: "owner 机主档",
  device: "device 设备档",
  grant: "grant 好友档",
};

/** 第 71 批：进预算闸的写工具（权重见文件头）。 */
export type McpWriteTool = "add_memory" | "forget_session" | "dispatch_task";

const WRITE_WEIGHT_ENV: Record<McpWriteTool, string> = {
  add_memory: "NYRA_LIMIT_MCP_WRITE_ADD_MEMORY_WEIGHT",
  forget_session: "NYRA_LIMIT_MCP_WRITE_FORGET_SESSION_WEIGHT",
  dispatch_task: "NYRA_LIMIT_MCP_WRITE_DISPATCH_TASK_WEIGHT",
};

const WRITE_WEIGHT_DEFAULT: Record<McpWriteTool, number> = {
  add_memory: 1,
  forget_session: 1,
  dispatch_task: 5,
};

/** 写工具权重（单位/次）：env 每次现读，0 = 豁免不计数。 */
export function writeWeight(tool: McpWriteTool): number {
  return limitFromEnv(`MCP_WRITE_${tool.toUpperCase()}_WEIGHT`, WRITE_WEIGHT_DEFAULT[tool], 0, 1000);
}

export function writeWeightEnv(tool: McpWriteTool): string {
  return WRITE_WEIGHT_ENV[tool];
}

/**
 * 第 71 批：dispatch_task 队列上限（queued 条数）。此前入队无上限，
 * device 可无限派发把队列/磁盘撑爆、worker 永远消化不完。默认
 * 100，env 可调，0 = 禁止经 MCP 派发。对所有分档生效（含 owner：
 * 这是队列容量闸不是花费闸，机主想放宽调 env）。只数 queued：
 * running / awaiting_approval 已被 worker 认领、不占排队位。
 */
export function mcpDispatchQueueLimit(): number {
  return limitFromEnv("MCP_DISPATCH_QUEUE_MAX", 100, 0, 100_000);
}

/** 调用方分档：显式 callerClass 优先；否则按 caller 前缀推导，
 *  不认识的一律 device（fail-closed，不落 owner 不限档）。 */
export function answerTierForCaller(caller: string, callerClass?: McpAnswerTier): McpAnswerTier {
  if (callerClass) return callerClass;
  if (caller === "owner") return "owner";
  if (caller.startsWith("grant:")) return "grant";
  return "device";
}

/** 计数桶：grant 去掉 grantId（同好友多 grant 共用额度）；device
 *  按 device:<id> 分桶；未知 caller 归 device:<caller>。 */
export function bucketKeyForCaller(caller: string, tier: McpAnswerTier): string {
  if (tier === "owner") return "owner";
  if (tier === "grant") {
    const last = caller.lastIndexOf(":");
    return last > "grant:".length ? caller.slice(0, last) : caller;
  }
  return caller.startsWith("device:") ? caller : `device:${caller || "unknown"}`;
}

export class McpAnswerBudgetError extends Error {
  readonly tier: McpAnswerTier;
  readonly scope: "caller" | "global" | "corrupt";
  readonly used: number | null;
  readonly limit: number | null;
  constructor(message: string, tier: McpAnswerTier, scope: "caller" | "global" | "corrupt", used: number | null, limit: number | null) {
    super(message);
    this.name = "McpAnswerBudgetError";
    this.tier = tier;
    this.scope = scope;
    this.used = used;
    this.limit = limit;
  }
}

interface BudgetStore {
  version: 1;
  days: Record<string, Record<string, number>>;
}

function budgetPath(home: string): string {
  return join(resolveNyraHome(home), MCP_ANSWER_BUDGET_FILE);
}

function backupCorrupt(path: string, fp: string): void {
  try {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    copyCorruptIfUnchangedSync(path, `${path}.corrupt-${stamp}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp);
  } catch { /* ignore */ }
}

function loadStore(home: string, tier: McpAnswerTier, subject: string): BudgetStore {
  const path = budgetPath(home);
  if (!existsSync(path)) return { version: 1, days: {} };
  if (lstatSync(path).isSymbolicLink()) {
    throw new McpAnswerBudgetError(
      `${subject} 预算账本 ${MCP_ANSWER_BUDGET_FILE} 是符号链接，已拒绝（fail-closed）；请机主检查并移除符号链接`,
      tier, "corrupt", null, null,
    );
  }
  let raw: unknown;
  const fp = fileFingerprintSync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    backupCorrupt(path, fp);
    throw new McpAnswerBudgetError(
      `${subject} 预算账本 ${MCP_ANSWER_BUDGET_FILE} 损坏，已备份为 .corrupt-* 并拒绝本次调用（fail-closed）；请机主检查后恢复或删除该文件`,
      tier, "corrupt", null, null,
    );
  }
  const store = raw as Partial<BudgetStore> | null;
  if (!store || typeof store !== "object" || store.version !== 1 ||
      !store.days || typeof store.days !== "object" || Array.isArray(store.days)) {
    backupCorrupt(path, fp);
    throw new McpAnswerBudgetError(
      `${subject} 预算账本 ${MCP_ANSWER_BUDGET_FILE} 格式无效，已备份为 .corrupt-* 并拒绝本次调用（fail-closed）；请机主检查后恢复或删除该文件`,
      tier, "corrupt", null, null,
    );
  }
  // 计数必须是有限非负整数；坏计数按损坏处理，不当 0 放行。
  for (const day of Object.values(store.days)) {
    if (!day || typeof day !== "object" || Array.isArray(day)) {
      backupCorrupt(path, fp);
      throw new McpAnswerBudgetError(
        `${subject} 预算账本 ${MCP_ANSWER_BUDGET_FILE} 格式无效，已备份为 .corrupt-* 并拒绝本次调用（fail-closed）；请机主检查后恢复或删除该文件`,
        tier, "corrupt", null, null,
      );
    }
    for (const n of Object.values(day)) {
      if (typeof n !== "number" || !Number.isInteger(n) || n < 0) {
        backupCorrupt(path, fp);
        throw new McpAnswerBudgetError(
          `${subject} 预算账本 ${MCP_ANSWER_BUDGET_FILE} 计数无效，已备份为 .corrupt-* 并拒绝本次调用（fail-closed）；请机主检查后恢复或删除该文件`,
          tier, "corrupt", null, null,
        );
      }
    }
  }
  return store as BudgetStore;
}

function saveStore(home: string, store: BudgetStore, today: string, subject: string): void {
  // 只保留最近 35 天（含今天）：按日期字符串排序裁剪。
  const days = Object.keys(store.days).sort();
  const cutoff = new Date(`${today}T00:00:00`);
  cutoff.setDate(cutoff.getDate() - (KEEP_DAYS - 1));
  const cutoffStr = localDateString(cutoff);
  for (const d of days) {
    if (d < cutoffStr) delete store.days[d];
  }
  const path = budgetPath(home);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) {
    throw new McpAnswerBudgetError(
      `${subject} 预算账本 ${MCP_ANSWER_BUDGET_FILE} 是符号链接，已拒绝写入（fail-closed）`,
      "device", "corrupt", null, null,
    );
  }
  const tmp = join(dirname(path), `.${MCP_ANSWER_BUDGET_FILE}-${process.pid}-${randomBytes(4).toString("hex")}`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(store, null, 2) + "\n", null, "utf-8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameRetrySync(tmp, path);
}

export interface AnswerAdmission {
  tier: McpAnswerTier;
  bucket: string;
  /** 准入后本桶今日已用（含本次）；owner 不限时为 null。 */
  used: number | null;
  limit: number | null;
  /** 本次扣的单位（answer 为 1，写工具为其权重）。 */
  weight: number;
}

/**
 * 准入判定 + 加权计数（原子）：已用 + 本次权重超限抛
 * McpAnswerBudgetError（不计数）；准入则桶与全局（非 owner）各
 * +权重落盘后返回。answer 权重 1 时与第 70 批口径完全一致。
 */
function tryAdmit(
  home: string,
  caller: string,
  tool: "answer_question" | McpWriteTool,
  weight: number,
  opts?: { callerClass?: McpAnswerTier | undefined; now?: Date | undefined },
): AnswerAdmission {
  const tier = answerTierForCaller(caller, opts?.callerClass);
  const bucket = bucketKeyForCaller(caller, tier);
  const limits = answerBudgetLimits();
  const limit = limits[tier];
  // owner 不限 / 权重 0 豁免：不读账本、不落盘，账本损坏也不伤。
  if ((tier === "owner" && limit === null) || weight === 0) {
    return { tier, bucket, used: null, limit: tier === "owner" ? limit : null, weight };
  }
  const unit = tool === "answer_question" ? "次" : "单位";
  const weightHint = tool === "answer_question" ? "" : `，本次权重 ${weight}，与 answer_question 共用每日预算`;
  const weightEnvHint = tool === "answer_question" ? "" : `（额度）或 ${WRITE_WEIGHT_ENV[tool]}（权重）`;
  const today = localDateString(opts?.now ?? new Date());
  const resolved = resolveNyraHome(home);
  return withFileLock(resolved, "mcp-answer-budget", () => {
    const store = loadStore(home, tier, tool);
    const day = store.days[today] ?? {};
    const used = day[bucket] ?? 0;
    if (limit !== null && used + weight > limit) {
      throw new McpAnswerBudgetError(
        `${tool} 今日预算已用完（${TIER_LABEL[tier]}：已用 ${used}/${limit} ${unit}${weightHint}，本地午夜重置）；机主可调 ${TIER_ENV[tier]}${weightEnvHint}`,
        tier, "caller", used, limit,
      );
    }
    if (tier !== "owner") {
      const globalUsed = day[GLOBAL_BUCKET] ?? 0;
      if (globalUsed + weight > limits.global) {
        // 全局满不报已用量，避免泄露其他调用方的活动量。
        throw new McpAnswerBudgetError(
          `${tool} 今日全局预算已用完（非机主调用合计已达上限${weightHint}，本地午夜重置）；机主可调 ${TIER_ENV.global}${weightEnvHint}`,
          tier, "global", null, limits.global,
        );
      }
      day[GLOBAL_BUCKET] = globalUsed + weight;
    }
    day[bucket] = used + weight;
    store.days[today] = day;
    saveStore(home, store, today, tool);
    return { tier, bucket, used: used + weight, limit, weight };
  }, { label: `${tool} 预算账本` });
}

export function tryAdmitAnswer(
  home: string,
  caller: string,
  opts?: { callerClass?: McpAnswerTier | undefined; now?: Date | undefined },
): AnswerAdmission {
  return tryAdmit(home, caller, "answer_question", 1, opts);
}

/** 第 71 批：写工具准入（审查前调用；超限不进审查、不计数）。 */
export function tryAdmitWrite(
  home: string,
  caller: string,
  tool: McpWriteTool,
  opts?: { callerClass?: McpAnswerTier | undefined; now?: Date | undefined },
): AnswerAdmission {
  return tryAdmit(home, caller, tool, writeWeight(tool), opts);
}

/**
 * 退款：仅 AgentGateBusyError（模型调用未发出）时调用。桶与全局
 * 各 -1（不低于 0）；账本损坏/不存在时静默（退款失败不掩盖原错，
 * 多计一次是 fail-closed 方向）。
 */
export function releaseAnswer(
  home: string,
  caller: string,
  opts?: { callerClass?: McpAnswerTier | undefined; now?: Date | undefined },
): void {
  const tier = answerTierForCaller(caller, opts?.callerClass);
  const bucket = bucketKeyForCaller(caller, tier);
  const limits = answerBudgetLimits();
  if (tier === "owner" && limits.owner === null) return;
  const today = localDateString(opts?.now ?? new Date());
  const resolved = resolveNyraHome(home);
  try {
    withFileLock(resolved, "mcp-answer-budget", () => {
      if (!existsSync(budgetPath(home))) return;
      const store = loadStore(home, tier, "answer_question");
      const day = store.days[today];
      if (!day) return;
      if ((day[bucket] ?? 0) > 0) day[bucket] = day[bucket]! - 1;
      if (tier !== "owner" && (day[GLOBAL_BUCKET] ?? 0) > 0) {
        day[GLOBAL_BUCKET] = day[GLOBAL_BUCKET]! - 1;
      }
      saveStore(home, store, today, "answer_question");
    }, { label: "answer_question 预算账本" });
  } catch { /* 退款失败不掩盖原错 */ }
}
