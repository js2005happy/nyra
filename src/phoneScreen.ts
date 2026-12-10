// src/phoneScreen.ts — Mika 想法批第 1 批（手机操作的地基）：M1 只读读屏（核心侧）。
//
// 桥接口 + 假桥（测试用）+ 读屏流程。真机传输以后接；本批 CLI 用的桥
// 永远报“未连接”，绝不拿假桥当真屏。
//
// 流程：总开关检查 → 桥状态 → 桥读屏 → 校验快照 → 守卫检查（禁碰的屏
// 不读）→ 撞上登录/验证码/支付页时不传内容、改发交接请求 → 清洗 → 记
// 活动账本 + 运行事件。密码框只报“有个密码框”，验证码只报“有验证码”，
// 卡号打码；输入文本只记长度，不记内容。
import {
  buildHandoverRequest,
  validateSnapshot,
  type HandoverRequest,
  type HandoverReason,
  type PhoneScreenSnapshot,
} from "./phone.ts";
import {
  PHONE_MAX_TITLE_LEN,
  checkPhoneRead,
  isPhoneStopped,
  recordPhoneActivity,
  PhoneGuardError,
} from "./phoneGuard.ts";
import { redactScreenText } from "./botScreen.ts";
import type { RunStore } from "./runs.ts";

export class PhoneNotConnectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PhoneNotConnectedError";
  }
}

export interface PhoneBridgeStatus {
  connected: boolean;
  reason: string;
}

/** 手机桥：读屏的唯一入口。真机传输以后接，本批只有下面两个实现。 */
export interface PhoneBridge {
  name: string;
  status(): Promise<PhoneBridgeStatus>;
  readScreen(): Promise<PhoneScreenSnapshot>;
  /** 可选：告诉手机“这一步须用户接手”（hub 桥实现；假桥/未接通桥没有）。 */
  notifyHandover?(handover: HandoverRequest): Promise<void>;
}

export const PHONE_NOT_CONNECTED_REASON =
  "手机操作通道尚未接通：手机端还没装操作通道（无障碍服务 + 内置助手），先看 nyra phone setup 的配对清单";

/** 未接通的桥：CLI 默认用的就是它——没接好就明说没接好，不编造屏幕。 */
export class NotConnectedPhoneBridge implements PhoneBridge {
  name = "not-connected";
  async status(): Promise<PhoneBridgeStatus> {
    return { connected: false, reason: PHONE_NOT_CONNECTED_REASON };
  }
  async readScreen(): Promise<PhoneScreenSnapshot> {
    throw new PhoneNotConnectedError(PHONE_NOT_CONNECTED_REASON);
  }
}

function defaultDemoSnapshot(): PhoneScreenSnapshot {
  return {
    schema_version: 1,
    app: { package: "com.example.demo", name: "演示 App" },
    display: "background",
    screenWidth: 1080,
    screenHeight: 2400,
    elements: [
      { id: "e1", text: "演示页", bounds: { left: 0, top: 0, right: 1080, bottom: 200 }, clickable: false, kind: "text" },
      { id: "e2", text: "打开设置", bounds: { left: 100, top: 300, right: 500, bottom: 400 }, clickable: true, kind: "button" },
    ],
    screenshotSha256: null,
    at: new Date().toISOString(),
  };
}

/** 假桥：只给测试用，返回调用方给定的快照（不给就返回演示快照）。 */
export class FakePhoneBridge implements PhoneBridge {
  name = "fake";
  private snapshot: PhoneScreenSnapshot;
  constructor(snapshot?: PhoneScreenSnapshot) {
    this.snapshot = snapshot ?? defaultDemoSnapshot();
  }
  async status(): Promise<PhoneBridgeStatus> {
    return { connected: true, reason: "假桥（测试用）" };
  }
  async readScreen(): Promise<PhoneScreenSnapshot> {
    return JSON.parse(JSON.stringify(this.snapshot)) as PhoneScreenSnapshot;
  }
}

// ---- 清洗：密码框只报“有个密码框”，验证码只报“有验证码” ----

export interface RedactedSnapshot {
  snapshot: PhoneScreenSnapshot;
  redacted: string[];
}

export function redactSnapshot(input: PhoneScreenSnapshot): RedactedSnapshot {
  const kinds = new Set<string>();
  const elements = input.elements.map((el) => {
    if (el.kind === "password") {
      kinds.add("password");
      return { ...el, text: "[密码框]" };
    }
    const r = redactScreenText(el.text);
    for (const k of r.redacted) kinds.add(k);
    return { ...el, text: r.text };
  });
  return { snapshot: { ...input, elements }, redacted: [...kinds].sort() };
}

// ---- 交接检测：撞上只该用户做的页，不传内容、改发交接请求 ----

const HANDOVER_DETAILS: Record<HandoverReason, string> = {
  "payment": "当前页在付钱：请用户自己在主屏幕上完成支付，Nyra 不碰支付。",
  "verification-code": "当前页要填验证码：请用户自己填，Nyra 不读、不代填验证码。",
  "login": "当前页要登录：请用户自己登录，Nyra 不碰账号密码。",
  "user-choice": "当前页要用户自己选：请用户选完再交还。",
  "permission": "当前页要系统授权：请用户自己在系统弹窗里确认。",
};

export function detectHandover(snapshot: PhoneScreenSnapshot): HandoverReason | null {
  const texts = snapshot.elements.map((el) => el.text).join("\n");
  if (/支付|付款|转账|\bpay\b|payment/i.test(texts)) return "payment";
  if (/验证码|verification\s*code|\botp\b/i.test(texts)) return "verification-code";
  if (snapshot.elements.some((el) => el.kind === "password") || /登录|登陆|sign\s*in|log\s*in/i.test(texts)) return "login";
  return null;
}

// ---- 读屏流程 ----

export interface ReadPhoneScreenOpts {
  home: string | null;
  bridge: PhoneBridge;
  runStore?: RunStore;
  runId?: string;
  sessionId?: string;
}

export type ReadPhoneScreenResult =
  | { kind: "screen"; snapshot: PhoneScreenSnapshot; redacted: string[] }
  | { kind: "handover"; handover: HandoverRequest };

export async function readPhoneScreen(opts: ReadPhoneScreenOpts): Promise<ReadPhoneScreenResult> {
  const { home, bridge } = opts;
  // 运行事件只在调用方给了 runStore + runId 时才写；写失败不破坏本次操作。
  const emit = (type: string, fields: Record<string, unknown>): void => {
    if (!opts.runStore || !opts.runId) return;
    try { opts.runStore.appendEvent(opts.runId, type, fields); } catch { /* ignore */ }
  };
  if (isPhoneStopped(home)) {
    throw new PhoneGuardError("手机操作已紧急停止，先解除再动手（nyra phone stop clear）");
  }
  const st = await bridge.status();
  if (!st.connected) throw new PhoneNotConnectedError(st.reason);
  const raw = await bridge.readScreen();
  const validated = validateSnapshot(raw);
  if (!validated.ok) throw new Error(`手机回的屏幕数据不合法：${validated.errors.join("；")}`);
  const snapshot = validated.snapshot;
  const title = snapshot.elements.length > 0 ? snapshot.elements[0].text : undefined;
  try {
    checkPhoneRead(home, { appPackage: snapshot.app.package, appName: snapshot.app.name, title, sessionId: opts.sessionId });
  } catch (err) {
    if (err instanceof PhoneGuardError) {
      recordPhoneActivity(home, {
        time: new Date().toISOString(), action: "screen.read", app: snapshot.app.package,
        result: "refused", reason: err.message, session_id: opts.sessionId,
      });
      try { emit("phone_guard_refused", { action: "screen.read", app: snapshot.app.package, reason: err.message }); } catch { /* ignore */ }
    }
    throw err;
  }
  const reason = detectHandover(snapshot);
  if (reason !== null) {
    const handover = buildHandoverRequest({
      reason,
      app: snapshot.app.package,
      detail: HANDOVER_DETAILS[reason],
      resumeCheckpoint: `screen:${snapshot.app.package}`,
    });
    recordPhoneActivity(home, {
      time: new Date().toISOString(), action: "screen.read", app: snapshot.app.package,
      result: "ok", reason: `handover:${reason}`, session_id: opts.sessionId,
    });
    emit("phone_handover_requested", { reason, app: snapshot.app.package });
    try { await bridge.notifyHandover?.(handover); } catch { /* 通知不到手机不破坏本次交接 */ }
    return { kind: "handover", handover };
  }
  const redacted = redactSnapshot(snapshot);
  recordPhoneActivity(home, {
    time: new Date().toISOString(), action: "screen.read", app: snapshot.app.package,
    result: "ok", session_id: opts.sessionId,
  });
  emit("phone_screen_read", {
    app: snapshot.app.package, elements: snapshot.elements.length, redacted: redacted.redacted.join(","),
  });
  return { kind: "screen", snapshot: redacted.snapshot, redacted: redacted.redacted };
}

/** CLI 展示：App + 屏幕 + 元素清单（文字截断 60 字，不含截图本身）。 */
export function formatPhoneScreen(snapshot: PhoneScreenSnapshot): string {
  const lines = [
    `App：${snapshot.app.name}（${snapshot.app.package}）· 屏幕：${snapshot.display === "main" ? "主屏幕" : "后台屏"} · ${snapshot.screenWidth}×${snapshot.screenHeight} · ${snapshot.elements.length} 个元素`,
  ];
  snapshot.elements.forEach((el, i) => {
    const text = el.text.length > PHONE_MAX_TITLE_LEN ? el.text.slice(0, PHONE_MAX_TITLE_LEN) + "…" : el.text;
    const b = el.bounds;
    lines.push(`  ${i + 1}. [${el.kind}] ${text || "(无文字)"} (${b.left},${b.top})-(${b.right},${b.bottom})${el.clickable ? " 可点" : ""}`);
  });
  if (snapshot.screenshotSha256) lines.push(`截图指纹：${snapshot.screenshotSha256.slice(0, 12)}…`);
  return lines.join("\n");
}
