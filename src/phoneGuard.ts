// src/phoneGuard.ts — Mika 想法批第 1 批（手机操作的地基）：手机版守卫。
//
// 照 src/computerGuard.ts 的结构改的手机版：禁碰名单、禁按名单、限流、
// 活动账本、紧急停止。读屏（M1）与写动作（M2）都先过这里。
//
// 注意：微信本身不在禁碰名单里——禁的是支付流（标题含“支付/转账/付款”
// 的页）与支付、银行、密码管理器类 App。机主可以往名单里加，不能往外
// 删默认项（删要单独确认，CLI 增删是下一批）。
import {
  accessSync, chmodSync, constants, existsSync, mkdirSync, readFileSync,
  rmSync, statSync, writeFileSync,
} from "node:fs";
import { renameRetrySync } from "./leafLock.ts";
import { join } from "node:path";
import { scheduleCoalescedFsyncAsync } from "./fsyncCoalesce.ts";
import { warnAuditWriteFailure } from "./auditWarn.ts";
import { appendLedgerLine, ledgerSegmentPaths, readLedgerAllLines } from "./resourceLimits.ts";
import { fileFingerprintSync, renameCorruptIfUnchangedSync } from "./corruptBackup.ts";

export const PHONE_GUARD_CONFIG_NAME = "phone-guard.json";
export const PHONE_ACTIVITY_NAME = "phone-activity.jsonl";
/** 紧急停止标志：文件在就拦住所有手机操作，直到 `nyra phone stop clear` 删掉。 */
export const PHONE_STOP_NAME = "phone-stop.json";
export const PHONE_DEFAULT_MAX_ACTIONS_PER_MINUTE = 60;
export const PHONE_MAX_TITLE_LEN = 60;

export class PhoneGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PhoneGuardError";
  }
}

/** 默认禁碰的 App（包名或显示名里的子串，大小写不敏感）：支付、银行、密码管理器。 */
export const DEFAULT_BLOCKED_APPS: readonly string[] = [
  "alipay",
  "支付宝",
  "bank",
  "银行",
  "wallet",
  "钱包",
  "1password",
  "bitwarden",
  "keepass",
  "lastpass",
  "dashlane",
  "enpass",
  "密码",
];

/** 默认禁碰的页面标题子串（大小写不敏感）：锁屏密码、账号安全、恢复出厂。
 * 支付/登录/验证码页不在这里——撞上它们不读内容、改发交接请求（见
 * phoneScreen.ts 的 detectHandover），不是连读都不读。 */
export const DEFAULT_BLOCKED_TITLES: readonly string[] = [
  "锁屏密码",
  "账号与安全",
  "account security",
  "恢复出厂设置",
  "factory reset",
];

/** 默认禁做的动作：关机、重启、恢复出厂、清数据、卸载 Nyra 自己。 */
export const DEFAULT_BLOCKED_ACTIONS: readonly string[] = [
  "power-off",
  "reboot",
  "factory-reset",
  "clear-data",
  "uninstall-nyra",
];

/** 默认禁按的键：电源键（防误关机/误重启）。 */
export const DEFAULT_BLOCKED_KEYS: readonly string[] = ["power"];

export interface PhoneGuardConfig {
  blocked_apps: string[];
  blocked_titles: string[];
  blocked_actions: string[];
  blocked_keys: string[];
  max_actions_per_minute: number;
}

export function defaultPhoneGuardConfig(): PhoneGuardConfig {
  return {
    blocked_apps: [...DEFAULT_BLOCKED_APPS],
    blocked_titles: [...DEFAULT_BLOCKED_TITLES],
    blocked_actions: [...DEFAULT_BLOCKED_ACTIONS],
    blocked_keys: [...DEFAULT_BLOCKED_KEYS],
    max_actions_per_minute: PHONE_DEFAULT_MAX_ACTIONS_PER_MINUTE,
  };
}

function ensureHome(home: string): void {
  mkdirSync(home, { recursive: true });
}

function backupCorrupt(path: string, fp: string): void {
  try {
    renameCorruptIfUnchangedSync(path, `${path}.bak-${Date.now()}`, fp);
  } catch {
    // 备份失败也不拦运行。
  }
}

function writeJsonAtomic(home: string, name: string, data: unknown): void {
  ensureHome(home);
  const path = join(home, name);
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // 部分文件系统不支持 chmod，不拦。
  }
  renameRetrySync(tmp, path);
}

function readJsonFile<T>(home: string, name: string, fallback: T): T {
  const path = join(home, name);
  if (!existsSync(path)) return fallback;
  const fp = fileFingerprintSync(path);
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as T;
  } catch {
    backupCorrupt(path, fp);
    return fallback;
  }
}

/** 是否命中禁碰名单（子串匹配，大小写不敏感；空串不命中）。 */
export function matchesPhoneBlocklist(text: string, list: readonly string[]): boolean {
  const hay = text.trim().toLowerCase();
  if (!hay) return false;
  for (const needle of list) {
    const n = needle.trim().toLowerCase();
    if (n && hay.includes(n)) return true;
  }
  return false;
}

export function readPhoneGuardConfig(home: string | null): PhoneGuardConfig {
  const defaults = defaultPhoneGuardConfig();
  if (home === null) return defaults;
  const raw = readJsonFile<Partial<PhoneGuardConfig>>(home, PHONE_GUARD_CONFIG_NAME, {});
  if (typeof raw !== "object" || raw === null) return defaults;
  const strList = (v: unknown, d: string[]): string[] =>
    Array.isArray(v) ? v.filter((t): t is string => typeof t === "string") : d;
  return {
    blocked_apps: strList(raw.blocked_apps, defaults.blocked_apps),
    blocked_titles: strList(raw.blocked_titles, defaults.blocked_titles),
    blocked_actions: strList(raw.blocked_actions, defaults.blocked_actions),
    blocked_keys: strList(raw.blocked_keys, defaults.blocked_keys),
    max_actions_per_minute: Number.isInteger(raw.max_actions_per_minute) && (raw.max_actions_per_minute as number) > 0
      ? (raw.max_actions_per_minute as number)
      : defaults.max_actions_per_minute,
  };
}

// ---- 紧急停止 ----

export interface PhoneStopRecord {
  stopped_at: string;
  reason?: string | undefined;
  session_id?: string | undefined;
}

export function isPhoneStopped(home: string | null): boolean {
  if (home === null) return false;
  // 第 42 批：停机文件存在即已停机，不解析内容定生死——文件损坏/读不了
  // 不能静默解除紧急停止（旧口径备份移走后回 fallback=false）。
  return existsSync(join(home, PHONE_STOP_NAME));
}

export function readPhoneStop(home: string | null): PhoneStopRecord | null {
  if (home === null) return null;
  // 直读不走 readJsonFile：损坏时它会 rename 移走文件，停机标志不能被读没。
  let raw: Partial<PhoneStopRecord> | null = null;
  try { raw = JSON.parse(readFileSync(join(home, PHONE_STOP_NAME), "utf-8")) as Partial<PhoneStopRecord>; } catch { raw = null; }
  if (!raw || typeof raw.stopped_at !== "string") {
    // 文件在但读坏：仍是已停机，记录给占位说明，不回 null 冒充没停。
    return existsSync(join(home, PHONE_STOP_NAME))
      ? { stopped_at: "未知（停机文件损坏）", reason: "停机文件损坏，仍按已停机处理；解除请删停机文件或重新停机" }
      : null;
  }
  return {
    stopped_at: raw.stopped_at,
    reason: typeof raw.reason === "string" ? raw.reason : undefined,
    session_id: typeof raw.session_id === "string" ? raw.session_id : undefined,
  };
}

/** 写停机标志（0600 原子写）：之后所有手机操作都会被拦住，直到解除。 */
export function setPhoneStop(home: string, opts: { reason?: string | undefined; sessionId?: string } = {}): PhoneStopRecord {
  const record: PhoneStopRecord = {
    stopped_at: new Date().toISOString(),
    reason: opts.reason,
    session_id: opts.sessionId,
  };
  writeJsonAtomic(home, PHONE_STOP_NAME, record);
  return record;
}

/** 解除停机：删标志文件；本来就没停时返回 false。 */
export function clearPhoneStop(home: string): boolean {
  const path = join(home, PHONE_STOP_NAME);
  if (!existsSync(path)) return false;
  try {
    rmSync(path, { force: true });
  } catch {
    return false;
  }
  return true;
}

// ---- 活动账本（0600，append-only；输入文本只记长度，标题截断 60 字） ----

export interface PhoneActivityEntry {
  time: string;
  action: string;
  app: string;
  result: "ok" | "refused" | "error";
  reason?: string;
  session_id?: string | undefined;
}

export function recordPhoneActivity(home: string | null, entry: PhoneActivityEntry): void {
  if (home === null) return;
  try {
    ensureHome(home);
    const path = join(home, PHONE_ACTIVITY_NAME);
    appendLedgerLine(path, JSON.stringify(entry)); // 第 56 批：分段轮转，只分段不删行
    void scheduleCoalescedFsyncAsync(path);
  } catch (err) {
    // 账本写失败不破坏本次操作，但丢账要可见（第 44 批）。
    warnAuditWriteFailure(PHONE_ACTIVITY_NAME, err);
  }
}

export function listPhoneActivity(home: string, limit = 20): PhoneActivityEntry[] {
  const path = join(home, PHONE_ACTIVITY_NAME);
  // 第 56 批：分段后读全部段再取最近 limit 条（轮转瞬间不丢近期记录）。
  const lines = readLedgerAllLines(path).lines;
  const out: PhoneActivityEntry[] = [];
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as PhoneActivityEntry;
      if (parsed && typeof parsed.action === "string" && typeof parsed.time === "string") out.push(parsed);
    } catch {
      // 坏行跳过。
    }
  }
  return out.slice(-Math.max(1, limit)).reverse();
}

/**
 * 最近 windowMs 毫秒内的动作条数（限流用，含被拒的尝试）。
 * 第 44 批 fail-closed：与 computerGuard 同款——坏行计入计数，
 * 账本存在但读不出来时回远超上限的数，判定处直接拦下。
 */
export function countRecentPhoneActivity(home: string, windowMs = 60_000, now = Date.now()): number {
  const path = join(home, PHONE_ACTIVITY_NAME);
  let count = 0;
  try {
    // 第 56 批：限流判定必须并入归档段，防轮转瞬间计数清零 fail-open；
    // 缺段=窗口内条数不可证，按读不出来同款 fail-closed 回上限数。
    const { lines, missingSegments } = readLedgerAllLines(path);
    if (missingSegments.length > 0) return Number.MAX_SAFE_INTEGER;
    // 段文件在却读不出来同样不可证（readLedgerAllLines 会吞单段读错）。
    for (const seg of [...ledgerSegmentPaths(path).archived, path]) {
      if (!existsSync(seg)) continue;
      try {
        if (!statSync(seg).isFile()) return Number.MAX_SAFE_INTEGER;
        accessSync(seg, constants.R_OK);
      } catch { return Number.MAX_SAFE_INTEGER; }
    }
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line) as { time?: string };
        const at = typeof parsed.time === "string" ? new Date(parsed.time).getTime() : NaN;
        if (!Number.isFinite(at) || now - at <= windowMs) count += 1;
      } catch {
        count += 1;
      }
    }
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
  return count;
}

// ---- 检查入口 ----

export interface PhoneReadRequest {
  appPackage: string;
  appName: string;
  /** 当前页标题（有就传；禁碰页靠它认）。 */
  title?: string | undefined;
  sessionId?: string | undefined;
}

export interface PhoneGuardDecision {
  foregroundKnown: boolean;
}

/**
 * 读屏检查：停机标志 > 禁碰 App > 禁碰页。禁碰的屏不读（连读都不读，
 * 不是读了再打码）。被拒时调用方记 refused 账本 + phone_guard_refused 事件。
 */
export function checkPhoneRead(home: string | null, req: PhoneReadRequest): PhoneGuardDecision {
  const config = readPhoneGuardConfig(home);
  if (isPhoneStopped(home)) {
    const stop = readPhoneStop(home);
    throw new PhoneGuardError(
      `手机操作已紧急停止${stop?.reason ? `（${stop.reason}）` : ""}，先解除再动手（nyra phone stop clear）`,
    );
  }
  if (matchesPhoneBlocklist(req.appPackage, config.blocked_apps) || matchesPhoneBlocklist(req.appName, config.blocked_apps)) {
    throw new PhoneGuardError(`App“${req.appName.slice(0, PHONE_MAX_TITLE_LEN)}”在禁碰名单里，不读屏`);
  }
  if (req.title !== undefined && matchesPhoneBlocklist(req.title, config.blocked_titles)) {
    throw new PhoneGuardError(`当前页“${req.title.slice(0, PHONE_MAX_TITLE_LEN)}”在禁碰名单里，不读屏`);
  }
  return { foregroundKnown: req.appPackage.length > 0 };
}

export interface PhoneActionRequest {
  action: string;
  appPackage: string;
  appName: string;
  /** key 动作按的键（power 在禁按名单里）。 */
  key?: string | undefined;
  sessionId?: string | undefined;
}

/**
 * 写动作检查（M2 接线时用；M1 只读，本批只有测试调它）：
 * 停机标志 > 禁做的动作 > 禁按的键 > 禁碰 App > 限流。
 */
export function checkPhoneAction(home: string | null, req: PhoneActionRequest): PhoneGuardDecision {
  const config = readPhoneGuardConfig(home);
  if (isPhoneStopped(home)) {
    const stop = readPhoneStop(home);
    throw new PhoneGuardError(
      `手机操作已紧急停止${stop?.reason ? `（${stop.reason}）` : ""}，先解除再动手（nyra phone stop clear）`,
    );
  }
  if (config.blocked_actions.some((a) => a.toLowerCase() === req.action.toLowerCase())) {
    throw new PhoneGuardError(`禁做的动作：${req.action}（在禁做名单里）`);
  }
  if (req.key !== undefined && config.blocked_keys.some((k) => k.toLowerCase() === req.key!.toLowerCase())) {
    throw new PhoneGuardError(`禁按的键：${req.key}（在禁按名单里，防误关机/误重启）`);
  }
  if (matchesPhoneBlocklist(req.appPackage, config.blocked_apps) || matchesPhoneBlocklist(req.appName, config.blocked_apps)) {
    throw new PhoneGuardError(`App“${req.appName.slice(0, PHONE_MAX_TITLE_LEN)}”在禁碰名单里，不动手`);
  }
  if (home !== null && countRecentPhoneActivity(home, 60_000) >= config.max_actions_per_minute) {
    throw new PhoneGuardError(`一分钟内手机操作已满 ${config.max_actions_per_minute} 次，稍后再试`);
  }
  return { foregroundKnown: req.appPackage.length > 0 };
}
