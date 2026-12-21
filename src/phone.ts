// src/phone.ts — Mika 想法批第 1 批（手机操作的地基）：操作协议。
//
// 只定数据形态 + 校验，不执行、不连真机。手机端（Kotlin 无障碍服务、
// Capacitor 插件桥）与真机联调都不在本批；`nyra phone screen` 在真机
// 通道接好之前一律报“手机未连接”，绝不拿假桥当真屏。
//
// 协议要点（映射 Mika，见 research_notes/nyra-mika-parity-20261208.md）：
//   - 屏幕分两块：main（用户自己的屏）与 background（后台屏，Mika 的
//     做法；实现是手机端的事，本批只定字段）。
//   - 坐标只来自快照里的元素 bounds 或视觉模型，不凭空猜。
//   - type 动作只记文本长度，不记原文；快照截图只记 SHA-256 指纹。
//   - 一个任务同时只持一把 App 锁，换 App 先放旧锁——互相等不会发生。
//   - 登录 / 验证码 / 支付一律交回用户（交接请求），Nyra 不读短信验证码。
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { renameRetrySync } from "./leafLock.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withFileLock } from "./fileLock.ts";

export type PhoneDisplay = "main" | "background";

export type PhoneActionKind = "tap" | "swipe" | "type" | "key" | "open-app" | "screenshot";

export type HandoverReason = "login" | "verification-code" | "payment" | "user-choice" | "permission";

export const PHONE_ACTION_KINDS: readonly PhoneActionKind[] = ["tap", "swipe", "type", "key", "open-app", "screenshot"];

export const PHONE_KEYS: readonly string[] = ["back", "home", "recent", "volume-up", "volume-down"];

export const SWIPE_DIRECTIONS: readonly string[] = ["up", "down", "left", "right"];

export const MAX_ELEMENTS_PER_SCREEN = 500;
export const MAX_TEXT_LEN = 500;

export type PhoneElementKind = "text" | "button" | "input" | "password" | "image" | "other";

export const PHONE_ELEMENT_KINDS: readonly PhoneElementKind[] = ["text", "button", "input", "password", "image", "other"];

export interface PhoneBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 快照里的一个界面元素：bounds 是物理像素，文字已清洗（见 phoneScreen.ts）。 */
export interface PhoneElement {
  id: string;
  text: string;
  bounds: PhoneBounds;
  clickable: boolean;
  kind: PhoneElementKind;
}

export interface PhoneScreenSnapshot {
  schema_version: 1;
  app: { package: string; name: string };
  display: PhoneDisplay;
  screenWidth: number;
  screenHeight: number;
  elements: PhoneElement[];
  /** 截图只记 SHA-256 指纹，不记图本身。 */
  screenshotSha256: string | null;
  at: string;
}

export type SnapshotValidation =
  | { ok: true; snapshot: PhoneScreenSnapshot }
  | { ok: false; errors: string[] };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isInt(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v);
}

/** 校验桥回来的快照（手机侧是不可信输入，不合法就拒收、不猜）。 */
export function validateSnapshot(input: unknown): SnapshotValidation {
  const errors: string[] = [];
  if (!isRecord(input)) return { ok: false, errors: ["快照不是对象"] };
  if (input["schema_version"] !== 1) errors.push("schema_version 必须是 1");
  if (!isRecord(input["app"])) {
    errors.push("app 缺失");
  } else {
    if (typeof input["app"]["package"] !== "string" || input["app"]["package"].length === 0 || input["app"]["package"].length > 200) errors.push("app.package 非法");
    if (typeof input["app"]["name"] !== "string" || input["app"]["name"].length > 200) errors.push("app.name 非法");
  }
  if (input["display"] !== "main" && input["display"] !== "background") errors.push("display 必须是 main 或 background");
  if (!isInt(input["screenWidth"]) || (input["screenWidth"] as number) <= 0 || (input["screenWidth"] as number) > 10000) errors.push("screenWidth 非法");
  if (!isInt(input["screenHeight"]) || (input["screenHeight"] as number) <= 0 || (input["screenHeight"] as number) > 10000) errors.push("screenHeight 非法");
  if (typeof input["at"] !== "string" || !Number.isFinite(Date.parse(input["at"]))) errors.push("at 不是合法时间");
  if (input["screenshotSha256"] !== null && (typeof input["screenshotSha256"] !== "string" || !/^[0-9a-f]{64}$/.test(input["screenshotSha256"]))) {
    errors.push("screenshotSha256 必须是 null 或 64 位十六进制");
  }
  if (!Array.isArray(input["elements"])) {
    errors.push("elements 不是数组");
  } else {
    if (input["elements"].length > MAX_ELEMENTS_PER_SCREEN) errors.push(`elements 超过 ${MAX_ELEMENTS_PER_SCREEN} 个`);
    const w = typeof input["screenWidth"] === "number" ? input["screenWidth"] : 0;
    const h = typeof input["screenHeight"] === "number" ? input["screenHeight"] : 0;
    input["elements"].forEach((el, i) => {
      if (!isRecord(el)) { errors.push(`elements[${i}] 不是对象`); return; }
      if (typeof el["id"] !== "string" || el["id"].length === 0 || el["id"].length > 100) errors.push(`elements[${i}].id 非法`);
      if (typeof el["text"] !== "string" || el["text"].length > MAX_TEXT_LEN) errors.push(`elements[${i}].text 非法`);
      if (typeof el["clickable"] !== "boolean") errors.push(`elements[${i}].clickable 非法`);
      if (!PHONE_ELEMENT_KINDS.includes(el["kind"] as PhoneElementKind)) errors.push(`elements[${i}].kind 非法`);
      if (!isRecord(el["bounds"])) { errors.push(`elements[${i}].bounds 缺失`); return; }
      const b = el["bounds"] as Record<string, unknown>;
      if (!isInt(b["left"]) || !isInt(b["top"]) || !isInt(b["right"]) || !isInt(b["bottom"])) {
        errors.push(`elements[${i}].bounds 不是整数`);
      } else if ((b["left"] as number) < 0 || (b["top"] as number) < 0 || (b["right"] as number) <= (b["left"] as number) || (b["bottom"] as number) <= (b["top"] as number) || (b["right"] as number) > w || (b["bottom"] as number) > h) {
        errors.push(`elements[${i}].bounds 超出屏幕`);
      }
    });
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, snapshot: input as unknown as PhoneScreenSnapshot };
}

/** 动作意向：只做数据类型 + 校验，不执行。执行是 M2 的事。 */
export interface PhoneActionIntent {
  /** 幂等键：同一 action_id 只执行一次（M2 接线时凭它去重）。 */
  action_id: string;
  kind: PhoneActionKind;
  /** 目标 App 包名。 */
  app: string;
  /** tap：点哪个元素，或点哪个坐标（坐标必须来自快照或视觉模型）。 */
  target?: { element_id: string } | { x: number; y: number };
  /** type：只记要输的文本长度，不记原文。 */
  textLength?: number;
  /** key：back / home / recent / volume-up / volume-down。 */
  key?: string;
  /** swipe：up / down / left / right。 */
  direction?: string;
  /** 审批引用（M2 时必填，本批只留字段）。 */
  approvalRef?: string | null;
}

export type ActionValidation =
  | { ok: true; intent: PhoneActionIntent }
  | { ok: false; errors: string[] };

export function validateActionIntent(input: unknown): ActionValidation {
  const errors: string[] = [];
  if (!isRecord(input)) return { ok: false, errors: ["动作不是对象"] };
  if (typeof input["action_id"] !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(input["action_id"])) errors.push("action_id 非法（只许字母/数字/_/-，1–100 字符）");
  if (!PHONE_ACTION_KINDS.includes(input["kind"] as PhoneActionKind)) errors.push("kind 非法");
  if (typeof input["app"] !== "string" || input["app"].length === 0 || input["app"].length > 200) errors.push("app 非法");
  const kind = input["kind"] as PhoneActionKind;
  if (kind === "tap") {
    if (!isRecord(input["target"])) {
      errors.push("tap 须给 target（元素 id 或坐标）");
    } else if (typeof input["target"]["element_id"] === "string") {
      if (input["target"]["element_id"].length === 0 || input["target"]["element_id"].length > 100) errors.push("target.element_id 非法");
    } else if (isInt(input["target"]["x"]) && isInt(input["target"]["y"])) {
      if ((input["target"]["x"] as number) < 0 || (input["target"]["y"] as number) < 0) errors.push("target 坐标不能为负");
    } else {
      errors.push("target 须是元素 id 或坐标");
    }
  }
  if (kind === "type") {
    if (!isInt(input["textLength"]) || (input["textLength"] as number) < 0) errors.push("type 须给 textLength（≥0 的整数）");
    // 原文不进协议：调用方传了 text 字段就拒绝，不静默丢掉。
    if (typeof input["text"] === "string") errors.push("type 动作不带原文，只记长度（textLength）");
  }
  if (kind === "key" && !PHONE_KEYS.includes(input["key"] as string)) errors.push("key 非法");
  if (kind === "swipe" && !SWIPE_DIRECTIONS.includes(input["direction"] as string)) errors.push("direction 非法");
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, intent: input as unknown as PhoneActionIntent };
}

/** 交接请求：登录 / 验证码 / 支付等只该用户做的事，App 移到主屏幕请用户做完再交还。 */
export interface HandoverRequest {
  reason: HandoverReason;
  app: string;
  /** 人话，不含敏感内容（不含验证码数字、密码、卡号）。 */
  detail: string;
  /** 交还后复核点：回到哪一步继续。 */
  resumeCheckpoint: string;
  at: string;
}

export function buildHandoverRequest(input: { reason: HandoverReason; app: string; detail: string; resumeCheckpoint: string }): HandoverRequest {
  return { ...input, at: new Date().toISOString() };
}

// —— 同 App 串行锁（Mika 的做法：两个任务要用同一个 App 时后一个等前一个） ——

/** 锁过期：持有超过 5 分钟没放，视为持有方已死，下次申请时自动放掉。 */
export const PHONE_APP_LOCK_TTL_MS = 5 * 60 * 1000;
/** 等锁上限：等超过 3 分钟直接拒绝，不无限等。 */
export const PHONE_APP_LOCK_MAX_WAIT_MS = 3 * 60 * 1000;

export type LockResult =
  | { ok: true }
  | { ok: false; reason: "held-by-other" | "already-holding"; holder?: string };

/**
 * 同 App 串行锁（内存版；跨进程/跨设备的锁等守护进程落地后再做）。
 * 规则：一个任务同时只持一把锁，换 App 先放旧锁——互相等不会发生；
 * 锁过期自动放；等锁上限由调用方按 PHONE_APP_LOCK_MAX_WAIT_MS 卡。
 */
export class PhoneAppLock {
  private holders = new Map<string, { taskId: string; since: number }>();
  private heldByTask = new Map<string, string>();

  acquire(app: string, taskId: string, now = Date.now()): LockResult {
    const held = this.heldByTask.get(taskId);
    if (held !== undefined && held !== app) {
      return { ok: false, reason: "already-holding", holder: held };
    }
    const cur = this.holders.get(app);
    if (cur) {
      if (now - cur.since > PHONE_APP_LOCK_TTL_MS) {
        this.holders.delete(app);
        this.heldByTask.delete(cur.taskId);
      } else if (cur.taskId === taskId) {
        return { ok: true };
      } else {
        return { ok: false, reason: "held-by-other", holder: cur.taskId };
      }
    }
    this.holders.set(app, { taskId, since: now });
    this.heldByTask.set(taskId, app);
    return { ok: true };
  }

  release(app: string, taskId: string): boolean {
    const cur = this.holders.get(app);
    if (!cur || cur.taskId !== taskId) return false;
    this.holders.delete(app);
    this.heldByTask.delete(taskId);
    return true;
  }

  holder(app: string, now = Date.now()): string | null {
    const cur = this.holders.get(app);
    if (!cur) return null;
    if (now - cur.since > PHONE_APP_LOCK_TTL_MS) return null;
    return cur.taskId;
  }
}

// —— 信封：请求 / 响应 JSON 形态（电脑交办、手机执行时走这个包） ——

export type PhoneEnvelopeType = "screen.read" | "action.run" | "handover.request" | "stop";

export interface PhoneEnvelope {
  schema_version: 1;
  type: PhoneEnvelopeType;
  request_id: string;
  at: string;
  payload: Record<string, unknown>;
}

export function buildPhoneEnvelope(type: PhoneEnvelopeType, payload: Record<string, unknown>, requestId?: string): PhoneEnvelope {
  return {
    schema_version: 1,
    type,
    request_id: requestId ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    at: new Date().toISOString(),
    payload,
  };
}

export function validatePhoneEnvelope(input: unknown): { ok: true; envelope: PhoneEnvelope } | { ok: false; errors: string[] } {
  if (!isRecord(input)) return { ok: false, errors: ["信封不是对象"] };
  const errors: string[] = [];
  if (input["schema_version"] !== 1) errors.push("schema_version 必须是 1");
  if (!["screen.read", "action.run", "handover.request", "stop"].includes(input["type"] as string)) errors.push("type 非法");
  if (typeof input["request_id"] !== "string" || input["request_id"].length === 0 || input["request_id"].length > 100) errors.push("request_id 非法");
  if (typeof input["at"] !== "string" || !Number.isFinite(Date.parse(input["at"]))) errors.push("at 不是合法时间");
  if (!isRecord(input["payload"])) errors.push("payload 不是对象");
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, envelope: input as unknown as PhoneEnvelope };
}

// —— 配对状态机（P2）：只读状态文件，写状态是配对批的事 ——

export type PhonePairState = "unpaired" | "code-shown" | "paired" | "helper-connected" | "accessibility-on" | "ready";

export const PHONE_PAIR_STATES: readonly PhonePairState[] = [
  "unpaired", "code-shown", "paired", "helper-connected", "accessibility-on", "ready",
];

export const PHONE_STATE_NAME = "phone.json";

export interface PhoneStateFile {
  schema_version: 1;
  pairState: PhonePairState;
  deviceModel?: string | undefined;
  /** 第 51 批：配对完成时手机报的设备名（hello 身份名）。handover.done /
   * service.status 只认这个发送方；旧状态文件没有这个字段。 */
  pairedDeviceName?: string | undefined;
  lastSeen?: string | null;
  /** vivo 保活四项里用户已亲手确认过的（phoneKeepalive.ts，机主自认）。 */
  keepaliveConfirmed?: string[];
  /** 手机端无障碍服务最近一次上报“还活着”的时间（phoneHub.ts 写）。 */
  lastServiceSeen?: string | null;
}

/** 读配对状态；文件不存在或损坏都返回 null（不编造“已配对”）。 */
export function readPhoneState(home: string | null): PhoneStateFile | null {
  if (home === null) return null;
  const path = join(home, PHONE_STATE_NAME);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
    if (parsed["schema_version"] !== 1) return null;
    if (!PHONE_PAIR_STATES.includes(parsed["pairState"] as PhonePairState)) return null;
    return parsed as unknown as PhoneStateFile;
  } catch {
    return null;
  }
}

/** 配对状态合法流转（只许往下走或回退一档，不许跳档、不许倒着走）。 */
export const PHONE_PAIR_TRANSITIONS: Record<PhonePairState, PhonePairState[]> = {
  "unpaired": ["code-shown"],
  "code-shown": ["paired", "unpaired"],
  "paired": ["helper-connected", "unpaired"],
  "helper-connected": ["accessibility-on", "paired"],
  "accessibility-on": ["ready", "helper-connected"],
  "ready": ["accessibility-on", "unpaired"],
};

/** 写配对状态（原子写，0600；状态文件里不存配对码、token，只存状态）。 */
export function writePhoneState(home: string, state: PhoneStateFile): void {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const path = join(home, PHONE_STATE_NAME);
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  renameRetrySync(tmp, path);
}

/**
 * 按合法流转推进一档；文件缺失或流转不合法返回 null（不写、不编造）。
 * 同一档重复推进返回原状态（幂等，手机重复上报不算错）。
 */
export function advancePhoneState(home: string, next: PhonePairState): PhoneStateFile | null {
  const cur = readPhoneState(home);
  if (!cur) return null;
  if (cur.pairState === next) return cur;
  if (!PHONE_PAIR_TRANSITIONS[cur.pairState].includes(next)) return null;
  const updated: PhoneStateFile = { ...cur, pairState: next, lastSeen: new Date().toISOString() };
  writePhoneState(home, updated);
  return updated;
}

// —— 操作通道配对码（6 位，5 分钟有效，一次用完，错 5 次作废） ——

const PHONE_PAIR_CODE_NAME = "phone-pair-code.json";
export const PHONE_PAIR_CODE_TTL_MS = 5 * 60 * 1000;
/** 第 51 批：核对失败上限，达到即作废（防 6 位码被在线穷举）。 */
export const PHONE_PAIR_CODE_MAX_ATTEMPTS = 5;

interface PhonePairCodeFile {
  schema_version: 1;
  /** 只存码的 SHA-256，码本身只在终端上显示一次。 */
  codeSha256: string;
  expiresAt: string;
  used: boolean;
  /** 第 51 批：已失败次数；旧文件没有这个字段，按 0 算。 */
  attempts?: number;
}

function phonePairCodePath(home: string): string {
  return join(home, PHONE_PAIR_CODE_NAME);
}

/** 出一个 6 位配对码：码只返回给调用方（终端显示一次），磁盘只存 hash。 */
export function issuePhonePairCode(home: string): string {
  // 第 51 批：CSPRNG 出码（randomInt），不用 Math.random。
  const code = String(randomInt(100000, 1000000));
  const file: PhonePairCodeFile = {
    schema_version: 1,
    codeSha256: createHash("sha256").update(code, "utf-8").digest("hex"),
    expiresAt: new Date(Date.now() + PHONE_PAIR_CODE_TTL_MS).toISOString(),
    used: false,
    attempts: 0,
  };
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const path = phonePairCodePath(home);
  // 与 verify 同一把锁：出新码与核对旧码不交叉（防核对刚读完、
  // 新码已覆盖，核对把新码标成已用）。
  withFileLock(home, "phone-pair-code", () => {
    const tmp = `${path}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(file, null, 2) + "\n", { mode: 0o600 });
    renameRetrySync(tmp, path);
  }, { label: "手机配对码" });
  // 出新码即回到 code-shown（旧的已配对状态不被新码冲掉：只在未配对/
  // code-shown 时才写；已配对的机器重出码不降级）。
  const cur = readPhoneState(home);
  if (!cur) {
    writePhoneState(home, { schema_version: 1, pairState: "code-shown" });
  } else if (cur.pairState === "unpaired") {
    writePhoneState(home, { ...cur, pairState: "code-shown" });
  }
  return code;
}

/**
 * 核对手机发回的 6 位码：过期、用过/作废、文件损坏、对不上都返回 false。
 * 核对上立即标记已用（一次用完），再拿同一个码来也对不上。
 * 第 51 批：整个读-核对-写在文件锁内做 CAS——两个进程同时拿对的码
 * 来核对，只有一个能消费成功；错码计数也在锁内累加，错满 5 次
 * 作废（used 置真，之后对的码也不认，须重新出码）。非 6 位数字
 * 不计数（不是对码空间的猜测）。
 */
export function verifyPhonePairCode(home: string, code: string): boolean {
  const path = phonePairCodePath(home);
  if (!existsSync(path)) return false;
  if (!/^\d{6}$/.test(code)) return false;
  return withFileLock(home, "phone-pair-code", () => {
    let file: PhonePairCodeFile;
    try {
      file = JSON.parse(readFileSync(path, "utf-8")) as PhonePairCodeFile;
    } catch {
      return false;
    }
    if (file.schema_version !== 1 || file.used) return false;
    if (Date.now() > new Date(file.expiresAt).getTime()) return false;
    const attempts = typeof file.attempts === "number" && file.attempts > 0 ? Math.floor(file.attempts) : 0;
    if (attempts >= PHONE_PAIR_CODE_MAX_ATTEMPTS) return false;
    const a = Buffer.from(createHash("sha256").update(code, "utf-8").digest("hex"), "utf-8");
    const b = Buffer.from(typeof file.codeSha256 === "string" ? file.codeSha256 : "", "utf-8");
    const matched = a.length === b.length && timingSafeEqual(a, b);
    const next: PhonePairCodeFile = matched
      ? { ...file, used: true, attempts }
      : { ...file, attempts: attempts + 1, used: attempts + 1 >= PHONE_PAIR_CODE_MAX_ATTEMPTS };
    try {
      const tmp = `${path}.tmp-${process.pid}`;
      writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
      renameRetrySync(tmp, path);
    } catch {
      return false;
    }
    return matched;
  }, { label: "手机配对码" });
}
