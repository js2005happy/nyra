// mobile/src/nyra-phone-plugin.ts — NyraPhone 插件的 TS 定义（第 11 批）。
//
// 对应 mobile/android-src/java/dev/nyra/mobile/NyraPhonePlugin.kt。
// 启动器页里的内联脚本直接用 window.Capacitor.Plugins.NyraPhone 调，
// 这里是给以后写 TS 的页面用的契约：方法名、参数、返回值形状以此为准。
// 快照与动作结果的 JSON 形态见核心侧 src/phone.ts（PhoneScreenSnapshot
// 与 PhoneActionIntent）；text 原文只在这一通调用里进服务，不落盘。
import { registerPlugin } from "@capacitor/core";

export interface NyraPhoneSnapshot {
  schema_version: 1;
  app: { package: string; name: string };
  display: "main" | "background";
  screenWidth: number;
  screenHeight: number;
  elements: {
    id: string;
    text: string;
    bounds: { left: number; top: number; right: number; bottom: number };
    clickable: boolean;
    kind: "text" | "button" | "input" | "password" | "image" | "other";
  }[];
  screenshotSha256: string | null;
  at: string;
}

export interface NyraPhoneActionResult {
  ok: boolean;
  summary: string;
  handover?: { reason: string; app: string; detail: string; resumeCheckpoint: string };
}

export interface NyraPhoneSelfcheckResult {
  model: string;
  os: string;
  passed: number;
  total: number;
  items: { id: string; ok: boolean; detail: string; app?: string }[];
}

export interface NyraPhonePlugin {
  getStatus(): Promise<{ service_on: boolean; model: string; os: string }>;
  readScreen(): Promise<NyraPhoneSnapshot>;
  runAction(options: { action: string }): Promise<NyraPhoneActionResult>;
  runSelfcheck(): Promise<NyraPhoneSelfcheckResult>;
  getKeepaliveStatus(): Promise<{ service_alive: boolean; last_event_at: number }>;
  openAccessibilitySettings(): Promise<void>;
}

export const NyraPhone = registerPlugin<NyraPhonePlugin>("NyraPhone");
