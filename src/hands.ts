// src/hands.ts — Hands 硬货（nanoMuse 第 2 件）。
//
// 1. 四档阶梯（从便宜到贵，从安全到冒险）：
//    API/CLI/MCP → 认证抓取 → 应用内浏览器 → 屏幕（最后手段）。
//    爬阶梯前先说明为什么要爬（更贵 / 更不稳 / 更容易点错），
//    用了哪一档、为什么，记进账本。
// 2. 独立 Hands 视觉模型行：Hands 读屏用单独的模型配置，temperature 0；
//    盲模型（看不见图的模型，如 DeepSeek flash）绝不读屏——
//    判定复用 src/vision.ts 的 supportsVision，不硬编码模型名。
// 3. 坐标信任：点按以设备上报的元素为准；只有坐标、没有元素支撑的点按
//    先问；目标文字命中敏感词（支付/转账/提交订单…）一律先问。
// 4. 输入与提交分开：type + submit 是一次输入、一次提交，提交那一步
//    单独再过一遍审批，不把“打字”和“交出去”绑成一个动作。
import { supportsVision } from "./vision.ts";
import { containsSensitiveWord } from "./sentinel.ts";
import type { PhoneScreenSnapshot } from "./phone.ts";

// ---------------------------------------------------------------- 四档阶梯

export type HandsRung = "api" | "fetch" | "in-browser" | "screen";

export const HANDS_RUNGS: HandsRung[] = ["api", "fetch", "in-browser", "screen"];

export const HANDS_RUNG_LABEL: Record<HandsRung, string> = {
  "api": "API/CLI/MCP",
  "fetch": "认证抓取",
  "in-browser": "应用内浏览器",
  "screen": "屏幕（最后手段）",
};

export interface HandsAvailability {
  api: boolean;
  fetch: boolean;
  inBrowser: boolean;
}

/**
 * 选最低可用的档：能用 API 就不用抓取，能抓取就不开浏览器，
 * 能开浏览器就不碰屏幕。屏幕永远是最后手段。
 */
export function decideHandsRung(available: HandsAvailability): HandsRung {
  if (available.api) return "api";
  if (available.fetch) return "fetch";
  if (available.inBrowser) return "in-browser";
  return "screen";
}

/** 爬阶梯前先说明：为什么这一档不够、下一档贵在哪 / 险在哪。 */
export function ladderClimbNote(from: HandsRung, to: HandsRung, reason: string): string {
  return `Hands 阶梯：${HANDS_RUNG_LABEL[from]} 不够用（${reason}），升到 ${HANDS_RUNG_LABEL[to]}；越往上越贵、越不稳、越容易点错。`;
}

export interface HandsLadderLog {
  rung: HandsRung;
  reason: string;
  at: string;
}

export function logHandsRung(rung: HandsRung, reason: string): HandsLadderLog {
  return { rung, reason, at: new Date().toISOString() };
}

// ---------------------------------------------------------------- Hands 视觉模型行

export interface HandsModelConfig {
  /** 显式指定的 Hands 模型（空 = 自动）。 */
  model: string | null;
  /** Hands 读屏固定 temperature 0（nanoMuse Hands 的 temperature 0）。 */
  temperature: 0;
  /** 自动：按顺序找能用的 Hands 模型。 */
  auto: boolean;
}

export const DEFAULT_HANDS_MODEL_CONFIG: HandsModelConfig = {
  model: null,
  temperature: 0,
  auto: true,
};

/** 盲模型能不能读屏：看不见图的模型（supportsVision 为 false）一律不能。 */
export function canHandsReadScreen(model: string): boolean {
  return supportsVision(model);
}

export interface HandsModelResolution {
  model: string;
  /** 从哪来的：显式指定 / 聊天模型本身就能看 / 中继推荐的 gui 模型。 */
  source: "explicit" | "chat-model" | "relay-gui-model";
}

/**
 * Hands 模型解析顺序（nanoMuse 的 auto）：
 * 1. 显式指定的 Hands 模型（必须能看图，否则报错，不硬凑）；
 * 2. 聊天模型本身（能看图就直接用）；
 * 3. 中继推荐的 gui 模型（调用方传进来，没有就报错）。
 * 找不到能看图的模型时返回 null——宁可明说读不了，也不让盲模型猜屏幕。
 */
export function resolveHandsModel(
  chatModel: string,
  config: HandsModelConfig,
  relayGuiModel?: string | null,
): HandsModelResolution | null {
  if (config.model) {
    if (!canHandsReadScreen(config.model)) return null;
    return { model: config.model, source: "explicit" };
  }
  if (!config.auto) return null;
  if (canHandsReadScreen(chatModel)) {
    return { model: chatModel, source: "chat-model" };
  }
  if (relayGuiModel && canHandsReadScreen(relayGuiModel)) {
    return { model: relayGuiModel, source: "relay-gui-model" };
  }
  return null;
}

// ---------------------------------------------------------------- 坐标信任

export interface TapTarget {
  /** 目标元素 id（设备上报的）。 */
  elementId?: string | null;
  /** 点按坐标（设备坐标系）。 */
  x?: number | null;
  y?: number | null;
}

export interface TapCheckResult {
  ok: boolean;
  reason: string;
}

/**
 * 坐标信任判定：点按必须有设备上报的元素撑着。
 * - 只有坐标、没有元素 → 不行，先问（无元素支撑的点按不执行）。
 * - 元素存在，但坐标落在元素框外 → 不行，先问（坐标与元素对不上）。
 * - 目标文字命中敏感词（支付/转账/提交订单…）→ 不行，一律先问。
 *   先问过的例外：调用方已走过审批绑定（问过用户、绑定还在、屏幕没变）
 *   时传 `sensitiveApproved: true`，敏感词这一条放行，其余两条照验。
 */
export function checkTapTarget(snapshot: PhoneScreenSnapshot, target: TapTarget, opts?: { sensitiveApproved?: boolean }): TapCheckResult {
  const el = target.elementId
    ? snapshot.elements.find((e) => e.id === target.elementId)
    : null;
  if (!el) {
    return { ok: false, reason: "点按没有元素支撑（只有坐标、找不到对应控件），须先问" };
  }
  if (target.x !== null && target.x !== undefined && target.y !== null && target.y !== undefined) {
    const b = el.bounds;
    if (b) {
      const inside = target.x >= b.left && target.x <= b.right
        && target.y >= b.top && target.y <= b.bottom;
      if (!inside) {
        return { ok: false, reason: `坐标（${target.x}, ${target.y}）落在控件 ${el.id} 的框外，须先问` };
      }
    }
  }
  const sensitive = containsSensitiveWord(el.text);
  if (sensitive && !opts?.sensitiveApproved) {
    return { ok: false, reason: `目标文字含敏感词“${sensitive}”，一律先问` };
  }
  return { ok: true, reason: "" };
}

// ---------------------------------------------------------------- 输入与提交分开

export interface TypeIntent {
  elementId: string;
  text: string;
  /** 打完字是否顺手提交（回车 / 点提交按钮）。 */
  submit: boolean;
}

/**
 * 输入与提交分开：type + submit 拆成两步——先打字，再单独提交。
 * 提交那一步单独再过一遍审批，不把“打字”和“交出去”绑成一个动作。
 */
export function splitTypeAndSubmit(intent: TypeIntent): { type: TypeIntent; submit: TypeIntent | null } {
  if (!intent.submit) return { type: intent, submit: null };
  return {
    type: { ...intent, submit: false },
    submit: { elementId: intent.elementId, text: "", submit: true },
  };
}
