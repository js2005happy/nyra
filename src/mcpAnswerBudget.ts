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
import {
  closeSync, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync,
  openSync, readFileSync, renameSync, writeSync,
} from "node:fs";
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

function backupCorrupt(path: string): void {
  try {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    copyFileSync(path, `${path}.corrupt-${stamp}`);
  } catch { /* ignore */ }
}

function loadStore(home: string, tier: McpAnswerTier): BudgetStore {
  const path = budgetPath(home);
  if (!existsSync(path)) return { version: 1, days: {} };
  if (lstatSync(path).isSymbolicLink()) {
    throw new McpAnswerBudgetError(
      `answer_question 预算账本 ${MCP_ANSWER_BUDGET_FILE} 是符号链接，已拒绝（fail-closed）；请机主检查并移除符号链接`,
      tier, "corrupt", null, null,
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    backupCorrupt(path);
    throw new McpAnswerBudgetError(
      `answer_question 预算账本 ${MCP_ANSWER_BUDGET_FILE} 损坏，已备份为 .corrupt-* 并拒绝本次调用（fail-closed）；请机主检查后恢复或删除该文件`,
      tier, "corrupt", null, null,
    );
  }
  const store = raw as Partial<BudgetStore> | null;
  if (!store || typeof store !== "object" || store.version !== 1 ||
      !store.days || typeof store.days !== "object" || Array.isArray(store.days)) {
    backupCorrupt(path);
    throw new McpAnswerBudgetError(
      `answer_question 预算账本 ${MCP_ANSWER_BUDGET_FILE} 格式无效，已备份为 .corrupt-* 并拒绝本次调用（fail-closed）；请机主检查后恢复或删除该文件`,
      tier, "corrupt", null, null,
    );
  }
  // 计数必须是有限非负整数；坏计数按损坏处理，不当 0 放行。
  for (const day of Object.values(store.days)) {
    if (!day || typeof day !== "object" || Array.isArray(day)) {
      backupCorrupt(path);
      throw new McpAnswerBudgetError(
        `answer_question 预算账本 ${MCP_ANSWER_BUDGET_FILE} 格式无效，已备份为 .corrupt-* 并拒绝本次调用（fail-closed）；请机主检查后恢复或删除该文件`,
        tier, "corrupt", null, null,
      );
    }
    for (const n of Object.values(day)) {
      if (typeof n !== "number" || !Number.isInteger(n) || n < 0) {
        backupCorrupt(path);
        throw new McpAnswerBudgetError(
          `answer_question 预算账本 ${MCP_ANSWER_BUDGET_FILE} 计数无效，已备份为 .corrupt-* 并拒绝本次调用（fail-closed）；请机主检查后恢复或删除该文件`,
          tier, "corrupt", null, null,
        );
      }
    }
  }
  return store as BudgetStore;
}

function saveStore(home: string, store: BudgetStore, today: string): void {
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
      `answer_question 预算账本 ${MCP_ANSWER_BUDGET_FILE} 是符号链接，已拒绝写入（fail-closed）`,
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
  renameSync(tmp, path);
}

export interface AnswerAdmission {
  tier: McpAnswerTier;
  bucket: string;
  /** 准入后本桶今日已用（含本次）；owner 不限时为 null。 */
  used: number | null;
  limit: number | null;
}

/**
 * 准入判定 + 计数（原子）：超限抛 McpAnswerBudgetError（不计数）；
 * 准入则桶与全局（非 owner）各 +1 落盘后返回。
 */
export function tryAdmitAnswer(
  home: string,
  caller: string,
  opts?: { callerClass?: McpAnswerTier | undefined; now?: Date | undefined },
): AnswerAdmission {
  const tier = answerTierForCaller(caller, opts?.callerClass);
  const bucket = bucketKeyForCaller(caller, tier);
  const limits = answerBudgetLimits();
  const limit = limits[tier];
  // owner 不限：不读账本、不落盘，账本损坏也不伤 owner。
  if (tier === "owner" && limit === null) {
    return { tier, bucket, used: null, limit: null };
  }
  const today = localDateString(opts?.now ?? new Date());
  const resolved = resolveNyraHome(home);
  return withFileLock(resolved, "mcp-answer-budget", () => {
    const store = loadStore(home, tier);
    const day = store.days[today] ?? {};
    const used = day[bucket] ?? 0;
    if (limit !== null && used >= limit) {
      throw new McpAnswerBudgetError(
        `answer_question 今日预算已用完（${TIER_LABEL[tier]}：已用 ${used}/${limit} 次，本地午夜重置）；机主可调 ${TIER_ENV[tier]}`,
        tier, "caller", used, limit,
      );
    }
    if (tier !== "owner") {
      const globalUsed = day[GLOBAL_BUCKET] ?? 0;
      if (globalUsed >= limits.global) {
        // 全局满不报已用量，避免泄露其他调用方的活动量。
        throw new McpAnswerBudgetError(
          `answer_question 今日全局预算已用完（非机主调用合计已达上限，本地午夜重置）；机主可调 ${TIER_ENV.global}`,
          tier, "global", null, limits.global,
        );
      }
      day[GLOBAL_BUCKET] = globalUsed + 1;
    }
    day[bucket] = used + 1;
    store.days[today] = day;
    saveStore(home, store, today);
    return { tier, bucket, used: used + 1, limit };
  }, { label: "answer_question 预算账本" });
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
      const store = loadStore(home, tier);
      const day = store.days[today];
      if (!day) return;
      if ((day[bucket] ?? 0) > 0) day[bucket] = day[bucket]! - 1;
      if (tier !== "owner" && (day[GLOBAL_BUCKET] ?? 0) > 0) {
        day[GLOBAL_BUCKET] = day[GLOBAL_BUCKET]! - 1;
      }
      saveStore(home, store, today);
    }, { label: "answer_question 预算账本" });
  } catch { /* 退款失败不掩盖原错 */ }
}
