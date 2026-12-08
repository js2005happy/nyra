// tests/node/test-hands.test.ts — 第 3 批 Hands 硬货（nanoMuse 第 2 件）：
// 四档阶梯（API/CLI/MCP → 认证抓取 → 应用内浏览器 → 屏幕最后手段）、
// 独立 Hands 视觉模型行（temperature 0，盲模型绝不读屏）、
// 坐标信任（以设备上报的元素为准）、输入与提交分开。
import { test, expect } from "bun:test";
import {
  canHandsReadScreen,
  checkTapTarget,
  decideHandsRung,
  ladderClimbNote,
  logHandsRung,
  resolveHandsModel,
  splitTypeAndSubmit,
  DEFAULT_HANDS_MODEL_CONFIG,
  HANDS_RUNG_LABEL,
  type TapTarget,
} from "../../src/hands.ts";
import type { PhoneScreenSnapshot } from "../../src/phone.ts";

function snapshot(elements: { id: string; text: string; kind: "button" | "input" | "password" | "text"; bounds?: { left: number; top: number; right: number; bottom: number } }[]): PhoneScreenSnapshot {
  return {
    schema_version: 1,
    app: { package: "com.example", name: "微信" },
    display: "main",
    screenWidth: 1080,
    screenHeight: 2400,
    elements: elements.map((e) => ({
      id: e.id, text: e.text,
      bounds: e.bounds ?? { left: 100, top: 200, right: 300, bottom: 260 },
      clickable: true, kind: e.kind,
    })),
    screenshotSha256: null,
    at: new Date().toISOString(),
  };
}

// —— 四档阶梯 ——

test("N1 阶梯：能用低档就不用高档，屏幕永远是最后手段", () => {
  expect(decideHandsRung({ api: true, fetch: true, inBrowser: true })).toBe("api");
  expect(decideHandsRung({ api: false, fetch: true, inBrowser: true })).toBe("fetch");
  expect(decideHandsRung({ api: false, fetch: false, inBrowser: true })).toBe("in-browser");
  expect(decideHandsRung({ api: false, fetch: false, inBrowser: false })).toBe("screen");
  expect(HANDS_RUNG_LABEL["screen"]).toContain("最后手段");
});

test("N2 爬阶梯前先说明：为什么这一档不够、下一档贵在哪/险在哪", () => {
  const note = ladderClimbNote("fetch", "in-browser", "要登录，抓取拿不到");
  expect(note).toContain("认证抓取");
  expect(note).toContain("应用内浏览器");
  expect(note).toContain("要登录，抓取拿不到");
  const log = logHandsRung("screen", "前面三档都走不通");
  expect(log.rung).toBe("screen");
  expect(log.reason).toBe("前面三档都走不通");
  expect(log.at).not.toBe("");
});

// —— Hands 视觉模型行 ——

test("N3 盲模型绝不读屏：deepseek-flash 看不见图，gpt-4o 能看", () => {
  expect(canHandsReadScreen("deepseek-flash")).toBe(false);
  expect(canHandsReadScreen("gpt-4o")).toBe(true);
  expect(canHandsReadScreen("claude-sonnet-4")).toBe(true);
  expect(canHandsReadScreen("")).toBe(false);
});

test("N4 Hands 模型解析顺序：显式指定 > 聊天模型本身 > 中继推荐的 gui 模型；都看不见就明说读不了", () => {
  // 显式指定能看图的模型。
  const explicit = resolveHandsModel("deepseek-flash", { model: "gpt-4o", temperature: 0, auto: true });
  expect(explicit).toEqual({ model: "gpt-4o", source: "explicit" });
  // 显式指定盲模型：不行，不硬凑。
  expect(resolveHandsModel("deepseek-flash", { model: "deepseek-flash", temperature: 0, auto: true })).toBeNull();
  // 聊天模型本身能看图：直接用。
  expect(resolveHandsModel("gpt-4o", DEFAULT_HANDS_MODEL_CONFIG)).toEqual({ model: "gpt-4o", source: "chat-model" });
  // 聊天模型盲，中继推荐的 gui 模型能看：用推荐的。
  const relay = resolveHandsModel("deepseek-flash", DEFAULT_HANDS_MODEL_CONFIG, "gpt-4o");
  expect(relay).toEqual({ model: "gpt-4o", source: "relay-gui-model" });
  // 都看不见：返回 null，明说读不了。
  expect(resolveHandsModel("deepseek-flash", DEFAULT_HANDS_MODEL_CONFIG)).toBeNull();
  expect(resolveHandsModel("deepseek-flash", DEFAULT_HANDS_MODEL_CONFIG, "deepseek-flash")).toBeNull();
  // auto 关了、又没显式指定：不解析。
  expect(resolveHandsModel("gpt-4o", { model: null, temperature: 0, auto: false })).toBeNull();
  // Hands 固定 temperature 0。
  expect(DEFAULT_HANDS_MODEL_CONFIG.temperature).toBe(0);
});

// —— 坐标信任 ——

test("N5 坐标信任：有元素撑着且坐标在框里才行；只有坐标、坐标在框外、目标含敏感词都先问", () => {
  const snap = snapshot([
    { id: "btn-ok", text: "确定", kind: "button", bounds: { left: 100, top: 200, right: 300, bottom: 260 } },
    { id: "btn-pay", text: "确认支付", kind: "button", bounds: { left: 100, top: 300, right: 300, bottom: 360 } },
  ]);
  // 有元素 + 坐标在框里：行。
  const ok: TapTarget = { elementId: "btn-ok", x: 150, y: 230 };
  expect(checkTapTarget(snap, ok).ok).toBe(true);
  // 有元素但不给坐标：行（按元素点）。
  expect(checkTapTarget(snap, { elementId: "btn-ok" }).ok).toBe(true);
  // 只有坐标、没有元素：不行，先问。
  const noElement = checkTapTarget(snap, { x: 150, y: 230 });
  expect(noElement.ok).toBe(false);
  expect(noElement.reason).toContain("没有元素支撑");
  // 元素不存在：不行。
  expect(checkTapTarget(snap, { elementId: "btn-ghost", x: 150, y: 230 }).ok).toBe(false);
  // 坐标在框外：不行。
  const outside = checkTapTarget(snap, { elementId: "btn-ok", x: 500, y: 230 });
  expect(outside.ok).toBe(false);
  expect(outside.reason).toContain("框外");
  // 目标文字含敏感词（确认支付）：一律先问。
  const sensitive = checkTapTarget(snap, { elementId: "btn-pay", x: 150, y: 330 });
  expect(sensitive.ok).toBe(false);
  expect(sensitive.reason).toContain("敏感词");
});

// —— 输入与提交分开 ——

test("N6 输入与提交分开：type + submit 拆成两步，提交那一步单独再审批", () => {
  const split = splitTypeAndSubmit({ elementId: "input-msg", text: "你好", submit: true });
  expect(split.type).toEqual({ elementId: "input-msg", text: "你好", submit: false });
  expect(split.submit).toEqual({ elementId: "input-msg", text: "", submit: true });
  const noSubmit = splitTypeAndSubmit({ elementId: "input-msg", text: "你好", submit: false });
  expect(noSubmit.type.submit).toBe(false);
  expect(noSubmit.submit).toBeNull();
});
