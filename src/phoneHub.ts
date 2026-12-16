// src/phoneHub.ts — 第 11 批：手机端 Android 核心（核心侧接线）。
//
// 电脑 ↔ 手机的操作通道走第 10 批的 hub WebSocket 中继：
//   - 电脑发 phone_request（screen.read / action.run / selfcheck /
//     keepalive.status），手机回 phone_response；
//   - 手机也能主动发 phone_request（pair.confirm / handover.done /
//     service.status），电脑在 `nyra hub connect` 会话里接。
// 帧是 JSON 文本，64 KiB 上限；快照里的元素手机端先截到 150 个以内、
// 文字截到 60 字再发，超了中继直接拒收（不静默丢数据）。
//
// 安全边界（与第 1 批一致）：
//   - type 动作的原文只走这条已配对的局域网通道去手机，绝不进活动
//     账本、运行事件与日志（账本与事件只记动作种类、App 与成没成）；
//   - 密码框输入自动变交接，不替用户输密码（approval.ts 的规则）；
//   - 动作意向先过 phoneGuard（停机、禁碰、禁按、限流），再过同 App
//     串行锁；同一 action_id 只执行一次，重复发直接拒收。
import {
  HubClient,
  readHubRelayConfig,
  type HubFrame,
} from "./hubTransport.ts";
import { findHubDeviceByName, readHubDevices, type HubDevice } from "./hub.ts";
import {
  advancePhoneState,
  buildHandoverRequest,
  buildPhoneEnvelope,
  readPhoneState,
  validateActionIntent,
  validateSnapshot,
  writePhoneState,
  verifyPhonePairCode,
  PhoneAppLock,
  type HandoverRequest,
  type PhoneActionIntent,
  type PhoneScreenSnapshot,
} from "./phone.ts";
import {
  checkPhoneAction,
  isPhoneStopped,
  recordPhoneActivity,
  PhoneGuardError,
} from "./phoneGuard.ts";
import {
  bindApproval,
  checkHandoverTimeout,
  controlsFromSnapshot,
  createHandoverSession,
  markHandoverDone,
  readHandoverDoneSignal,
  typeActionNeedsHandover,
  verifyApprovalBinding,
  waitForHandoverDone,
  writeHandoverDoneSignal,
  type ApprovalBinding,
  type BoundControl,
  type HandoverSession,
} from "./approval.ts";
import { checkTapTarget } from "./hands.ts";
import { containsSensitiveWord } from "./sentinel.ts";
import { recordStandaloneEvent, type RunStore } from "./runs.ts";
import type { PhoneBridge, PhoneBridgeStatus } from "./phoneScreen.ts";
import { trimMapFifo } from "./bounded.ts";

/** 手机操作请求在中继上等回执的上限（读屏/动作/自检都可能慢）。 */
export const PHONE_REQUEST_TIMEOUT_MS = 30 * 1000;
/** 配对确认等手机回码的上限（与配对码 5 分钟有效期一致）。 */
export const PHONE_PAIR_WAIT_MS = 5 * 60 * 1000;
/** 快照帧里最多带多少元素（再多就超 64 KiB 帧上限，手机端先截）。 */
export const PHONE_SNAPSHOT_MAX_ELEMENTS = 150;

export type PhoneRequestKind = "screen.read" | "action.run" | "selfcheck" | "handover.request";
export type PhoneInitiatedKind = "pair.confirm" | "handover.done" | "service.status";

function requestId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * 一次手机请求：连中继、发 phone_request、等同 request_id 的
 * phone_response（30 秒），断开。回执里的 result 是 JSON 字符串。
 * 发不出去、对端不在线、回执超时都如实返回，不假装已送达。
 */
export async function sendPhoneRequest(
  home: string,
  opts: { url: string; device: HubDevice; targetName: string; kind: PhoneRequestKind; payload: Record<string, unknown>; timeoutMs?: number | undefined },
): Promise<{ ok: true; result: string } | { ok: false; reason: string }> {
  const timeoutMs = opts.timeoutMs ?? PHONE_REQUEST_TIMEOUT_MS;
  const client = new HubClient(home, { url: opts.url, device: opts.device });
  try {
    await client.connect();
  } catch (err: unknown) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
  const id = requestId();
  try {
    const sent = client.send({
      type: "phone_request", from: opts.device.name, to: opts.targetName,
      request_id: id, kind: opts.kind, payload: JSON.stringify(opts.payload),
    });
    if (!sent) return { ok: false, reason: "连接已断开，帧没发出去" };
    const reply = await client.waitForFrame(
      (f) => (f.type === "phone_response" && f.request_id === id) || f.type === "error",
      timeoutMs,
    );
    if (reply?.type === "phone_response") {
      if (!reply.ok) return { ok: false, reason: reply.result || "手机拒绝了这次请求" };
      return { ok: true, result: reply.result };
    }
    return { ok: false, reason: reply?.type === "error" ? reply.message : "30 秒内没等到手机回执（手机可能不在线或无障碍服务已停）" };
  } finally {
    client.close();
  }
}

/**
 * 电脑账本里找手机目标：明确给名字就用它；没给时，账本里恰好只有一台
 * kind 是 phone 的设备就用它；没有或多台都让调用方明说（不猜）。
 */
export function resolvePhoneTargetName(home: string, hint?: string): string | null {
  if (hint) {
    const byName = findHubDeviceByName(home, hint);
    if (byName) return byName.name;
    const byId = readHubDevices(home).find((d) => d.id === hint);
    if (byId) return byId.name;
    return null;
  }
  const phones = readHubDevices(home).filter((d) => d.kind === "phone");
  if (phones.length === 1) return phones[0]!.name;
  return null;
}

/** 电脑自己的 hub 设备（hello 报名字用）：按名字找，找不到返回 null。 */
export function ownHubDevice(home: string): HubDevice | null {
  const cfg = readHubRelayConfig(home);
  if (!cfg) return null;
  return findHubDeviceByName(home, cfg.deviceName) ?? null;
}

// ---------------------------------------------------------------- Hub 手机桥

/** 操作循环要用的桥面（HubPhoneBridge 实现它；测试用假桥也照这个面）。 */
export interface PhoneActionBridge {
  readScreen(): Promise<PhoneScreenSnapshot>;
  runAction(intent: PhoneActionIntent, text?: string): Promise<{ ok: boolean; summary: string; handover?: HandoverRequest | undefined }>;
  notifyHandover?(handover: HandoverRequest): Promise<void>;
}

/** 自检要用的桥面（HubPhoneBridge 实现它）。 */
export interface PhoneRequestBridge {
  request(kind: PhoneRequestKind, payload: Record<string, unknown>): Promise<string>;
}

/**
 * 走中继的手机桥：实现 phoneScreen.ts 的 PhoneBridge（status /
 * readScreen），外加 runAction / request（自检、保活核对用）。
 * 每次请求都是“连中继、发一帧、等回执、断开”（第 10 批的一次发送形态）；
 * 长连接会话（`nyra hub connect`）只用来收手机主动发来的帧。
 */
export class HubPhoneBridge implements PhoneBridge, PhoneActionBridge, PhoneRequestBridge {
  readonly name = "hub";
  private device: HubDevice | null = null;
  private targetName: string | null = null;

  constructor(
    private home: string,
    private opts: { targetName?: string | undefined; timeoutMs?: number | undefined } = {},
  ) {}

  private setup(): { url: string; device: HubDevice; targetName: string } | { reason: string } {
    const cfg = readHubRelayConfig(this.home);
    if (!cfg) return { reason: "中继未配：先跑 nyra hub connect <ws://主机:端口> --as <设备名> 连一次" };
    if (!this.device) this.device = findHubDeviceByName(this.home, cfg.deviceName) ?? null;
    if (!this.device) return { reason: `电脑设备“${cfg.deviceName}”在本地账本里找不到（先 nyra hub register 注册）` };
    if (!this.targetName) {
      this.targetName = resolvePhoneTargetName(this.home, this.opts.targetName);
      if (!this.targetName) {
        return { reason: this.opts.targetName
          ? `手机设备“${this.opts.targetName}”在本地账本里找不到（先 nyra hub register <手机名> phone 注册）`
          : "本地账本里没有唯一一台手机设备（先 nyra hub register <手机名> phone 注册，或用 --phone <名字> 指定）" };
      }
    }
    return { url: cfg.url, device: this.device, targetName: this.targetName };
  }

  async status(): Promise<PhoneBridgeStatus> {
    const s = this.setup();
    if ("reason" in s) return { connected: false, reason: s.reason };
    // 真连一次中继问 hello：连上才算通，不只看配置文件在不在。
    const client = new HubClient(this.home, { url: s.url, device: s.device });
    try {
      await client.connect();
      return { connected: true, reason: `已连中继，目标手机 ${s.targetName}` };
    } catch (err: unknown) {
      return { connected: false, reason: err instanceof Error ? err.message : String(err) };
    } finally {
      client.close();
    }
  }

  async readScreen(): Promise<PhoneScreenSnapshot> {
    const s = this.setup();
    if ("reason" in s) throw new Error(s.reason);
    const envelope = buildPhoneEnvelope("screen.read", {});
    const res = await sendPhoneRequest(this.home, {
      url: s.url, device: s.device, targetName: s.targetName,
      kind: "screen.read", payload: envelope as unknown as Record<string, unknown>,
      timeoutMs: this.opts.timeoutMs,
    });
    if (!res.ok) throw new Error(res.reason);
    let parsed: unknown;
    try {
      parsed = JSON.parse(res.result) as unknown;
    } catch {
      throw new Error("手机回的屏幕数据不是 JSON");
    }
    const validated = validateSnapshot(parsed);
    if (!validated.ok) throw new Error(`手机回的屏幕数据不合法：${validated.errors.join("；")}`);
    return validated.snapshot;
  }

  /** 发一个动作意向给手机（原文只在帧里走一趟，不落账本、不记事件）。 */
  async runAction(intent: PhoneActionIntent, text?: string): Promise<{ ok: boolean; summary: string; handover?: HandoverRequest | undefined }> {
    const s = this.setup();
    if ("reason" in s) throw new Error(s.reason);
    const envelope = buildPhoneEnvelope("action.run", { intent, ...(text !== undefined ? { text } : {}) });
    const res = await sendPhoneRequest(this.home, {
      url: s.url, device: s.device, targetName: s.targetName,
      kind: "action.run", payload: envelope as unknown as Record<string, unknown>,
      timeoutMs: this.opts.timeoutMs,
    });
    if (!res.ok) throw new Error(res.reason);
    let parsed: unknown;
    try {
      parsed = JSON.parse(res.result) as unknown;
    } catch {
      throw new Error("手机回的动作结果不是 JSON");
    }
    if (!isRecord(parsed) || typeof parsed["ok"] !== "boolean" || typeof parsed["summary"] !== "string") {
      throw new Error("手机回的动作结果不合法");
    }
    return {
      ok: parsed["ok"],
      summary: parsed["summary"],
      handover: isRecord(parsed["handover"]) && typeof parsed["handover"]["reason"] === "string"
        ? parsed["handover"] as unknown as HandoverRequest
        : undefined,
    };
  }

  /**
   * 告诉手机“这一步须用户接手”：手机在启动器页里弹出横条（原因 + 人话），
   * 用户做完点“我做完了”，手机发 handover.done 回来。发不出去也不抛错——
   * 用户照样能在手机上自己做完这一步，只是 Done 按钮不会出现、交接会超时。
   */
  async notifyHandover(handover: HandoverRequest): Promise<void> {
    const s = this.setup();
    if ("reason" in s) return;
    try {
      await sendPhoneRequest(this.home, {
        url: s.url, device: s.device, targetName: s.targetName,
        kind: "handover.request", payload: handover as unknown as Record<string, unknown>,
        timeoutMs: 10 * 1000,
      });
    } catch {
      // 通知不到手机不破坏本次交接。
    }
  }

  /** 通用请求（自检、交接通知）：回执 result 原样以字符串返回，调用方自校验。 */
  async request(kind: PhoneRequestKind, payload: Record<string, unknown>): Promise<string> {
    const s = this.setup();
    if ("reason" in s) throw new Error(s.reason);
    const res = await sendPhoneRequest(this.home, {
      url: s.url, device: s.device, targetName: s.targetName,
      kind, payload,
      timeoutMs: this.opts.timeoutMs,
    });
    if (!res.ok) throw new Error(res.reason);
    return res.result;
  }
}

// ---------------------------------------------------------------- 操作循环

export const phoneAppLock = new PhoneAppLock();
/** 幂等去重集（进程内）。第 39 批加 FIFO 上限防长驻进程无界增长：
 * 超限淘汰最旧的 id——极旧动作的重复执行防护随之失效，窗口足够大
 * （一万个动作）时实际风险可忽略，换内存有界。 */
export const SEEN_PHONE_ACTION_IDS_MAX = 10_000;
const seenPhoneActionIds = new Set<string>();

function rememberSeenPhoneActionId(seenIds: Set<string>, id: string): void {
  seenIds.add(id);
  while (seenIds.size > SEEN_PHONE_ACTION_IDS_MAX) {
    const oldest = seenIds.values().next().value;
    if (oldest === undefined) break;
    seenIds.delete(oldest);
  }
}

/** 审批回调要看到的东西：工具、App、动作、人话摘要、审批时所见的控件。 */
export interface PhoneApprovalRequest {
  tool: string;
  app: string;
  action: string;
  summary: string;
  controls: BoundControl[];
}

/** 可插拔的审批回调：问用户批不批，批 true、不批 false；抛错按不批处理。 */
export type PhoneApprovalCallback = (req: PhoneApprovalRequest) => Promise<boolean> | boolean;

/** 审批绑定的 tool 名（绑定表 key 与 approval_bound 事件都用它）。 */
export const PHONE_ACTION_TOOL = "phone_action";

/** 进程内审批绑定表：key 为 `phone_action::<App>::<动作>`，随进程消失。 */
const phoneApprovalBindings = new Map<string, ApprovalBinding>();

function approvalBindingKey(tool: string, app: string, action: string): string {
  return `${tool}::${app}::${action}`;
}

/**
 * 敏感动作的审批门（第 13 批）：目标文字含敏感词时，tap / type 在动手前
 * 先过这一关——有绑定且屏幕没变直接放行；复核失败记
 * approval_recheck_failed、删旧绑定、重新问；没绑定就调审批回调问用户，
 * 批了建绑定、记 approval_bound；没接回调、回调拒绝、回调抛错，一律
 * 拒绝，不自动放行。绑定只记 id/工具/App，不记正文与快照全文。
 */
async function ensurePhoneActionApproval(
  snapshot: PhoneScreenSnapshot,
  req: {
    app: string;
    action: string;
    summary: string;
    approve?: PhoneApprovalCallback | undefined;
    bindings: Map<string, ApprovalBinding>;
    emit: (type: string, fields: Record<string, unknown>) => void;
  },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const controls = controlsFromSnapshot(snapshot);
  const key = approvalBindingKey(PHONE_ACTION_TOOL, req.app, req.action);
  const existing = req.bindings.get(key);
  if (existing) {
    const check = verifyApprovalBinding(existing, { app: req.app, controls });
    if (check.ok) return { ok: true };
    req.bindings.delete(key);
    req.emit("approval_recheck_failed", { approval_id: existing.approvalId, reason: check.reason });
  }
  if (!req.approve) {
    return { ok: false, reason: "目标文字含敏感词，须先问用户：没接审批回调，拒绝执行（不自动放行）" };
  }
  let approved: boolean;
  try {
    approved = await req.approve({
      tool: PHONE_ACTION_TOOL, app: req.app, action: req.action,
      summary: req.summary, controls,
    });
  } catch {
    return { ok: false, reason: "审批回调出错，拒绝执行（不自动放行）" };
  }
  if (!approved) return { ok: false, reason: "用户拒绝了这次敏感动作" };
  const binding = bindApproval({
    tool: PHONE_ACTION_TOOL, app: req.app, action: req.action,
    controls, summary: req.summary,
  });
  req.bindings.set(key, binding);
  // 第 40 批：绑定表按 tool::app::action 索引、组合数有界，仍给上限——
  // 被淘汰的绑定下次敏感动作重新问用户（fail-closed，不放宽）。
  trimMapFifo(req.bindings, 1000);
  req.emit("approval_bound", { approval_id: binding.approvalId, tool: PHONE_ACTION_TOOL, app: req.app });
  return { ok: true };
}

export type RunPhoneActionResult =
  | { kind: "done"; summary: string }
  | { kind: "refused"; reason: string }
  | { kind: "handover"; handover: HandoverRequest }
  | { kind: "error"; reason: string };

export interface RunPhoneActionOpts {
  bridge: PhoneActionBridge;
  /** type 动作要输的原文（只进帧，不进账本与事件；不传就是只记长度）。 */
  text?: string | undefined;
  runStore?: RunStore;
  runId?: string;
  sessionId?: string;
  lock?: PhoneAppLock;
  /** 整任务锁持有者（第 14 批多步循环）：锁已由它持有时本步不重复拿放。 */
  lockHolderId?: string;
  seenIds?: Set<string> | undefined;
  /** 敏感动作的审批回调（没接时敏感动作一律拒绝，不自动放行）。 */
  approvePhoneAction?: PhoneApprovalCallback | undefined;
  /** 进程内审批绑定表（测试注入；不传用模块级表）。 */
  approvalBindings?: Map<string, ApprovalBinding> | undefined;
}

/**
 * 手机操作循环（M2 核心侧）：校验意向 → 守卫（停机/禁碰/禁按/限流）→
 * 同 App 串行锁 → 幂等（同一 action_id 只执行一次）→ 敏感动作审批绑定
 * （第 13 批：目标文字含敏感词先问用户，批了才动手）→ 发给手机 → 记
 * 账本 + 事件。type 动作先读一次屏：目标是密码框就直接变交接，不发。
 */
export async function runPhoneAction(
  home: string,
  intent: PhoneActionIntent,
  opts: RunPhoneActionOpts,
): Promise<RunPhoneActionResult> {
  const lock = opts.lock ?? phoneAppLock;
  const seenIds = opts.seenIds ?? seenPhoneActionIds;
  const approvalBindings = opts.approvalBindings ?? phoneApprovalBindings;
  const emit = (type: string, fields: Record<string, unknown>): void => {
    if (opts.runStore && opts.runId) {
      try { opts.runStore.appendEvent(opts.runId, type, fields); } catch { /* ignore */ }
    } else {
      recordStandaloneEvent(home, type, fields);
    }
  };
  const validated = validateActionIntent(intent);
  if (!validated.ok) {
    return { kind: "refused", reason: validated.errors.join("；") };
  }
  const clean = validated.intent;
  if (isPhoneStopped(home)) {
    return { kind: "refused", reason: "手机操作已紧急停止，先解除再动手（nyra phone stop clear）" };
  }
  try {
    checkPhoneAction(home, {
      action: clean.kind, appPackage: clean.app, appName: clean.app,
      key: clean.kind === "key" ? clean.key : undefined, sessionId: opts.sessionId,
    });
  } catch (err: unknown) {
    const reason = err instanceof PhoneGuardError ? err.message : String(err);
    recordPhoneActivity(home, { time: new Date().toISOString(), action: `action.${clean.kind}`, app: clean.app, result: "refused", reason, session_id: opts.sessionId });
    return { kind: "refused", reason };
  }
  if (seenIds.has(clean.action_id)) {
    return { kind: "refused", reason: `动作 ${clean.action_id} 已执行过，不重复执行（幂等）` };
  }
  // 整任务持锁（第 14 批）：循环已拿着这把锁时，本步不重复拿放，
  // 两步之间别的任务插不进来；没透传持有者时维持每步拿放的旧口径。
  const holdsTaskLock = opts.lockHolderId !== undefined && lock.holder(clean.app) === opts.lockHolderId;
  if (!holdsTaskLock) {
    const acquired = lock.acquire(clean.app, clean.action_id);
    if (!acquired.ok) {
      const reason = acquired.reason === "already-holding" ? "一个任务同时只持一把 App 锁，换 App 先放旧锁" : `App ${clean.app} 正被另一任务用着，等它用完再试`;
      recordPhoneActivity(home, { time: new Date().toISOString(), action: `action.${clean.kind}`, app: clean.app, result: "refused", reason, session_id: opts.sessionId });
      return { kind: "refused", reason };
    }
  }
  try {
    // type 先读屏：目标是密码框就变交接（Poki secure-field 规则）。
    if (clean.kind === "type" && clean.target && "element_id" in clean.target) {
      const snapshot = await opts.bridge.readScreen();
      if (snapshot.app.package !== clean.app) {
        return { kind: "refused", reason: `目标 App ${clean.app} 不在前台（当前是 ${snapshot.app.package}），不瞎输` };
      }
      if (typeActionNeedsHandover(snapshot, clean.target.element_id)) {
        const handover = buildHandoverRequest({
          reason: "login", app: clean.app,
          detail: "要输的地方是密码框：请用户自己输，Nyra 不碰密码。",
          resumeCheckpoint: `action:${clean.action_id}`,
        });
        recordPhoneActivity(home, { time: new Date().toISOString(), action: "action.type", app: clean.app, result: "ok", reason: "handover:login", session_id: opts.sessionId });
        try { await opts.bridge.notifyHandover?.(handover); } catch { /* 通知不到手机不破坏本次交接 */ }
        return { kind: "handover", handover };
      }
      // type 的目标文字含敏感词也先问（第 13 批）：批了才输，没批不输。
      // 摘要只写要输的字数与目标文字，不写要输的原文。
      const elementId = clean.target.element_id;
      const typeEl = snapshot.elements.find((e) => e.id === elementId);
      const typeWord = typeEl ? containsSensitiveWord(typeEl.text) : null;
      if (typeWord && typeEl) {
        const gate = await ensurePhoneActionApproval(snapshot, {
          app: clean.app, action: "type",
          summary: `在 ${clean.app} 里往“${typeEl.text.slice(0, 20)}”输入 ${clean.textLength ?? 0} 字（含敏感词“${typeWord}”）`,
          approve: opts.approvePhoneAction, bindings: approvalBindings, emit,
        });
        if (!gate.ok) {
          recordPhoneActivity(home, { time: new Date().toISOString(), action: "action.type", app: clean.app, result: "refused", reason: gate.reason, session_id: opts.sessionId });
          return { kind: "refused", reason: gate.reason };
        }
      }
    }
    // tap 先读屏验目标：点按必须有设备上报的元素撑着（Hands 坐标信任）。
    // 目标文字含敏感词先过审批绑定（第 13 批）：批过且屏幕没变直接放行，
    // 没批过（没问到、用户拒绝、没接回调、复核失败）就落回验目标拒绝、
    // 记 hands_tap_refused，不瞎点。
    if (clean.kind === "tap" && clean.target) {
      const snapshot = await opts.bridge.readScreen();
      if (snapshot.app.package !== clean.app) {
        const reason = `目标 App ${clean.app} 不在前台（当前是 ${snapshot.app.package}），不瞎点`;
        recordPhoneActivity(home, { time: new Date().toISOString(), action: "action.tap", app: clean.app, result: "refused", reason, session_id: opts.sessionId });
        return { kind: "refused", reason };
      }
      const target = "element_id" in clean.target
        ? { elementId: clean.target.element_id }
        : { x: clean.target.x, y: clean.target.y };
      // 敏感词目标先问（第 13 批）：问过、绑定还在、屏幕没变才放行；
      // 没批过 / 没接回调 / 回调出错都落回下面的验目标拒绝（目标文字
      // 含敏感词，验不过、记 hands_tap_refused；第 12 批的口径不变）。
      let sensitiveApproved = false;
      let gateReason: string | null = null;
      const tapElementId = "element_id" in clean.target ? clean.target.element_id : undefined;
      const tapEl = tapElementId
        ? snapshot.elements.find((e) => e.id === tapElementId)
        : undefined;
      const tapWord = tapEl ? containsSensitiveWord(tapEl.text) : null;
      if (tapWord && tapEl) {
        const gate = await ensurePhoneActionApproval(snapshot, {
          app: clean.app, action: "tap",
          summary: `在 ${clean.app} 里点按“${tapEl.text.slice(0, 20)}”（含敏感词“${tapWord}”）`,
          approve: opts.approvePhoneAction, bindings: approvalBindings, emit,
        });
        if (gate.ok) sensitiveApproved = true;
        else gateReason = gate.reason;
      }
      const check = checkTapTarget(snapshot, target, { sensitiveApproved });
      if (!check.ok) {
        // 事件仍记验目标的理由（第 12 批口径）；返回给调用方的理由优先用
        // 审批门的（用户拒绝/没接回调），多步循环靠它分清“在问人”与卡住。
        const reason = gateReason ?? check.reason;
        recordPhoneActivity(home, { time: new Date().toISOString(), action: "action.tap", app: clean.app, result: "refused", reason, session_id: opts.sessionId });
        emit("hands_tap_refused", { reason: check.reason, app: clean.app });
        return { kind: "refused", reason };
      }
    }
    const res = await opts.bridge.runAction(clean, opts.text);
    if (res.handover) {
      recordPhoneActivity(home, { time: new Date().toISOString(), action: `action.${clean.kind}`, app: clean.app, result: "ok", reason: `handover:${res.handover.reason}`, session_id: opts.sessionId });
      try { await opts.bridge.notifyHandover?.(res.handover); } catch { /* 通知不到手机不破坏本次交接 */ }
      return { kind: "handover", handover: res.handover };
    }
    rememberSeenPhoneActionId(seenIds, clean.action_id);
    recordPhoneActivity(home, {
      time: new Date().toISOString(), action: `action.${clean.kind}`, app: clean.app,
      result: res.ok ? "ok" : "error", reason: res.summary.slice(0, 60), session_id: opts.sessionId,
    });
    emit("phone_action_run", { action: clean.kind, app: clean.app, result: res.ok ? "ok" : "error" });
    return res.ok ? { kind: "done", summary: res.summary } : { kind: "error", reason: res.summary };
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    recordPhoneActivity(home, { time: new Date().toISOString(), action: `action.${clean.kind}`, app: clean.app, result: "error", reason: reason.slice(0, 60), session_id: opts.sessionId });
    return { kind: "error", reason };
  } finally {
    if (!holdsTaskLock) lock.release(clean.app, clean.action_id);
  }
}

// ---------------------------------------------------------------- 交接跟踪

/**
 * 交接跟踪（第 8 批留下的 handover_done / handover_timeout 终于有了
 * 运行时调用方）：交接请求建会话；等用户在手机上点 Done（手机发
 * handover.done 帧，`nyra hub connect` 会话写信号文件）；Done 了就
 * 记 handover_done，10 分钟没点就记 handover_timeout。
 */
export class PhoneHandoverTracker {
  private sessions = new Map<string, HandoverSession>();

  request(handover: HandoverRequest, deadlineMs?: number): HandoverSession {
    const session = createHandoverSession({ app: handover.app, reason: handover.reason, detail: handover.detail });
    // 测试用：把 deadline 改短，不用等满 10 分钟才看到 timeout。
    if (deadlineMs !== undefined) {
      session.deadlineAt = new Date(Date.now() + deadlineMs).toISOString();
    }
    this.sessions.set(session.handoverId, session);
    return session;
  }

  async waitForDone(home: string, handoverId: string): Promise<"done" | "timeout"> {
    const session = this.sessions.get(handoverId);
    if (!session) return "timeout";
    // 终态会话不再重发：第二次等同一个已 Done/已超时的交接，直接回
    // 已有的结果，不重复记事件（第 12 批修的重复发出）。
    if (session.status === "done") return "done";
    if (session.status === "timeout") return "timeout";
    const outcome = await waitForHandoverDone(session, () => readHandoverDoneSignal(home, handoverId));
    if (outcome === "done") {
      const done = markHandoverDone(session);
      this.sessions.set(handoverId, done);
      recordStandaloneEvent(home, "handover_done", { handover_id: handoverId, app: session.app });
    } else {
      const timedOut = checkHandoverTimeout(session);
      this.sessions.set(handoverId, timedOut);
      recordStandaloneEvent(home, "handover_timeout", { handover_id: handoverId, app: session.app });
    }
    return outcome;
  }
}

// ---------------------------------------------------------------- 手机主动帧

/**
 * 处理手机主动发来的 phone_request（`nyra hub connect` 会话里接）：
 * pair.confirm（核对 6 位码 → 配对完成）、handover.done（写 Done
 * 信号文件，等交接的循环去认）、service.status（无障碍开关状态 →
 * 推进配对状态）。返回要回给手机的 phone_response（不回就返回 null）。
 * 坏帧不抛错：回 ok:false，绝不让一次坏帧拖垮整个会话。
 */
export function handlePhoneSessionFrame(
  home: string,
  frame: Extract<HubFrame, { type: "phone_request" }>,
  ownName: string,
): HubFrame | null {
  const reply = (ok: boolean, result: string): HubFrame => ({
    type: "phone_response", from: ownName, to: frame.from,
    request_id: frame.request_id, ok, result,
  });
  // 第 51 批：handover.done / service.status 只认已配对手机的发送方。
  // 期望名字来自配对完成时记下的 pairedDeviceName；旧状态没记的，
  // 回落到注册表里唯一一台 phone 设备的名字；两者都没有（旧安装、
  // 未登记）时放行并警告——下一次配对完成就会记上名字并开始严格校验。
  const pairedSenderOk = (): boolean => {
    const expected = readPhoneState(home)?.pairedDeviceName ??
      (() => {
        const phones = readHubDevices(home).filter((d) => d.kind === "phone");
        return phones.length === 1 ? phones[0]!.name : null;
      })();
    if (!expected) {
      process.stderr.write(`手机主动帧 ${frame.kind}：本机没记已配对手机名，暂放行发送方 ${frame.from}（重新配对一次后将严格校验）\n`);
      return true;
    }
    if (frame.from !== expected) {
      process.stderr.write(`手机主动帧 ${frame.kind} 已拒绝：发送方 ${frame.from} 不是已配对手机 ${expected}\n`);
      return false;
    }
    return true;
  };
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(frame.payload) as Record<string, unknown>;
  } catch {
    return reply(false, "payload 不是 JSON");
  }
  if (!isRecord(payload)) {
    return reply(false, "payload 不是对象");
  }
  // 开关在 frame.kind 上（pair.confirm / handover.done / service.status），
  // payload 只装参数——和手机端客户端、HubPhoneBridge 的发送约定一致。
  try {
    switch (frame.kind as PhoneInitiatedKind) {
      case "pair.confirm": {
        if (typeof payload["code"] !== "string" || !verifyPhonePairCode(home, payload["code"])) {
          return reply(false, "配对码不对或已过期（5 分钟有效，一次用完）；重跑 nyra phone pair 出新码");
        }
        const state = readPhoneState(home);
        const advanced = advancePhoneState(home, "paired");
        if (!advanced) {
          return reply(false, `配对状态不对（当前 ${state?.pairState ?? "未设置"}）：先跑 nyra phone pair`);
        }
        // 第 51 批：记下已配对手机的设备名，后续主动帧按它校验发送方。
        writePhoneState(home, { ...advanced, pairedDeviceName: frame.from });
        const model = typeof payload["model"] === "string" ? payload["model"].slice(0, 100) : "";
        recordStandaloneEvent(home, "phone_pair_completed", { device: frame.from, model });
        return reply(true, JSON.stringify({ paired: true }));
      }
      case "handover.done": {
        if (!pairedSenderOk()) return reply(false, "发送方不是已配对的手机，已拒绝");
        if (typeof payload["handover_id"] !== "string") return reply(false, "handover.done 里没有 handover_id");
        writeHandoverDoneSignal(home, payload["handover_id"]);
        return reply(true, JSON.stringify({ done: true }));
      }
      case "service.status": {
        if (!pairedSenderOk()) return reply(false, "发送方不是已配对的手机，已拒绝");
        const on = payload["accessibility_on"] === true;
        const model = typeof payload["model"] === "string" ? payload["model"].slice(0, 100) : undefined;
        const cur = readPhoneState(home);
        if (cur) {
          writePhoneState(home, { ...cur, deviceModel: model ?? cur.deviceModel, lastServiceSeen: new Date().toISOString() });
        }
        if (on) {
          // paired → helper-connected → accessibility-on：手机连上中继又报
          // 服务开着，两档一起推（重复上报是幂等，不算错）。
          const s1 = advancePhoneState(home, "helper-connected") ?? readPhoneState(home);
          if (s1 && s1.pairState === "helper-connected") {
            const s2 = advancePhoneState(home, "accessibility-on");
            if (s2) recordStandaloneEvent(home, "phone_accessibility_on", { device: frame.from });
          }
        } else if (cur && (cur.pairState === "accessibility-on" || cur.pairState === "ready")) {
          advancePhoneState(home, "helper-connected");
        }
        return reply(true, JSON.stringify({ received: true }));
      }
      default:
        return reply(false, `未知的手机主动帧 kind：${String(frame.kind).slice(0, 100)}`);
    }
  } catch (err: unknown) {
    return reply(false, err instanceof Error ? err.message.slice(0, 200) : "处理失败");
  }
}

/**
 * `nyra phone pair` 的等码循环：连上中继等手机发 pair.confirm（5 分钟）。
 * 码对上就写 paired、记事件；超时返回 timeout。调用方（CLI）负责出码
 * 与打印，手机那边由用户在 Nyra App 里填码确认。
 */
export async function waitForPhonePair(
  home: string,
  opts: { url: string; device: HubDevice; timeoutMs?: number | undefined },
): Promise<{ outcome: "paired" | "timeout"; device?: string; model?: string }> {
  const timeoutMs = opts.timeoutMs ?? PHONE_PAIR_WAIT_MS;
  const client = new HubClient(home, { url: opts.url, device: opts.device });
  try {
    await client.connect();
  } catch (err: unknown) {
    throw new Error(err instanceof Error ? err.message : String(err));
  }
  try {
    const frame = await client.waitForFrame(
      (f) => f.type === "phone_request" && f.to === opts.device.name,
      timeoutMs,
    );
    if (!frame || frame.type !== "phone_request") return { outcome: "timeout" };
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(frame.payload) as Record<string, unknown>;
    } catch {
      return { outcome: "timeout" };
    }
    if (frame.kind !== "pair.confirm" || typeof payload["code"] !== "string") return { outcome: "timeout" };
    if (!verifyPhonePairCode(home, payload["code"])) {
      client.send({
        type: "phone_response", from: opts.device.name, to: frame.from,
        request_id: frame.request_id, ok: false,
        result: "配对码不对或已过期（5 分钟有效，一次用完）；重跑 nyra phone pair 出新码",
      });
      return { outcome: "timeout" };
    }
    const advanced = advancePhoneState(home, "paired");
    if (!advanced) return { outcome: "timeout" };
    // 第 51 批：记下已配对手机的设备名（同 handlePhoneSessionFrame）。
    writePhoneState(home, { ...advanced, pairedDeviceName: frame.from });
    const model = typeof payload["model"] === "string" ? payload["model"].slice(0, 100) : "";
    recordStandaloneEvent(home, "phone_pair_completed", { device: frame.from, model });
    client.send({
      type: "phone_response", from: opts.device.name, to: frame.from,
      request_id: frame.request_id, ok: true, result: JSON.stringify({ paired: true }),
    });
    return { outcome: "paired", device: frame.from, model };
  } finally {
    client.close();
  }
}

/** 快照发帧前手机端要截到的上限（元素数）；超了中继直接拒收整帧。 */
export function snapshotFitsFrame(snapshot: PhoneScreenSnapshot): boolean {
  return snapshot.elements.length <= PHONE_SNAPSHOT_MAX_ELEMENTS;
}
