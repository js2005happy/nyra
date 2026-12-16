// src/phoneSelfcheck.ts — 第 11 批：手机兼容性自检（Mika P9 的 Nyra 版）。
//
// 只动自己的测试页和系统设置页，试一遍读屏、点按、打字、滚动和返回，
// 不碰用户的其他 App，不改设置，不联网。报告只含机型、系统版本和每项
// 结果。手机端（Kotlin）在自己的 Nyra 测试页里跑这些动作，核心侧只
// 校验结果的形状：结果里出现 Nyra 测试页（dev.nyra.mobile）与系统设置
// （com.android.settings）之外的包名就拒收，不猜、不记。
import type { PhoneRequestBridge } from "./phoneHub.ts";
import { recordStandaloneEvent } from "./runs.ts";

/** 自检只能碰这两个包：Nyra 自己的测试页与系统设置。 */
export const SELFCHECK_ALLOWED_PACKAGES: readonly string[] = ["dev.nyra.mobile", "com.android.settings"];

export interface SelfcheckItemSpec {
  id: string;
  title: string;
  /** 在哪测：自己的测试页 / 系统设置页。 */
  where: "own-test-page" | "system-settings";
}

export const PHONE_SELFCHECK_ITEMS: readonly SelfcheckItemSpec[] = [
  { id: "read-screen", title: "读屏：读出自己测试页的元素树", where: "own-test-page" },
  { id: "tap", title: "点按：点测试页上的按钮有反应", where: "own-test-page" },
  { id: "type", title: "打字：在测试页输入框里输字", where: "own-test-page" },
  { id: "scroll", title: "滚动：测试页能上下滑", where: "own-test-page" },
  { id: "back-key", title: "返回键：能回上一页", where: "own-test-page" },
  { id: "settings-page", title: "系统设置页：能打开并读出设置页元素", where: "system-settings" },
];

export interface SelfcheckItemResult {
  id: string;
  ok: boolean;
  detail: string;
}

export interface PhoneSelfcheckResult {
  model: string;
  os: string;
  passed: number;
  total: number;
  items: SelfcheckItemResult[];
}

export type SelfcheckValidation =
  | { ok: true; result: PhoneSelfcheckResult }
  | { ok: false; errors: string[] };

/** 校验手机报回的自检结果：项 id 必须在规约里、包名只能是那两个。 */
export function validateSelfcheckResult(input: unknown): SelfcheckValidation {
  const errors: string[] = [];
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, errors: ["自检结果不是对象"] };
  }
  const obj = input as Record<string, unknown>;
  if (typeof obj["model"] !== "string" || obj["model"].length === 0 || obj["model"].length > 100) errors.push("model 非法");
  if (typeof obj["os"] !== "string" || obj["os"].length === 0 || obj["os"].length > 100) errors.push("os 非法");
  if (!Array.isArray(obj["items"])) {
    errors.push("items 不是数组");
  } else {
    const known = new Set(PHONE_SELFCHECK_ITEMS.map((i) => i.id));
    for (const item of obj["items"] as unknown[]) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) { errors.push("自检项不是对象"); continue; }
      const it = item as Record<string, unknown>;
      if (typeof it["id"] !== "string" || !known.has(it["id"])) errors.push(`未知的自检项：${String(it["id"]).slice(0, 50)}`);
      if (typeof it["ok"] !== "boolean") errors.push(`自检项 ${String(it["id"])} 没有 ok`);
      if (typeof it["detail"] !== "string" || it["detail"].length > 200) errors.push(`自检项 ${String(it["id"])} 的 detail 非法`);
      if (it["app"] !== undefined && (typeof it["app"] !== "string" || !SELFCHECK_ALLOWED_PACKAGES.includes(it["app"]))) {
        errors.push(`自检碰了不该碰的 App：${String(it["app"]).slice(0, 100)}（只许自己的测试页与系统设置）`);
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  const items = (obj["items"] as SelfcheckItemResult[]).map((i) => ({ id: i.id, ok: i.ok, detail: i.detail }));
  return {
    ok: true,
    result: {
      model: obj["model"] as string,
      os: obj["os"] as string,
      passed: items.filter((i) => i.ok).length,
      total: items.length,
      items,
    },
  };
}

/** 跑一次自检：发给手机、校验结果、记 phone_selfcheck_done 事件。 */
export async function runPhoneSelfcheck(home: string, bridge: PhoneRequestBridge): Promise<PhoneSelfcheckResult> {
  const raw = await bridge.request("selfcheck", { items: PHONE_SELFCHECK_ITEMS.map((i) => i.id) });
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error("手机回的自检结果不是 JSON");
  }
  const validated = validateSelfcheckResult(parsed);
  if (!validated.ok) throw new Error(`手机回的自检结果不合法：${validated.errors.join("；")}`);
  const result = validated.result;
  recordStandaloneEvent(home, "phone_selfcheck_done", {
    model: result.model, passed: result.passed, total: result.total,
  });
  return result;
}

/** 自检结果的展示行（CLI 用）。 */
export function formatSelfcheckResult(result: PhoneSelfcheckResult): string {
  const lines = [`自检：${result.model}（${result.os}）——${result.passed}/${result.total} 项通过`];
  for (const item of result.items) {
    const spec = PHONE_SELFCHECK_ITEMS.find((s) => s.id === item.id);
    lines.push(`  [${item.ok ? "通过" : "失败"}] ${spec?.title ?? item.id}：${item.detail}`);
  }
  if (result.passed < result.total) {
    lines.push("有失败项：先在手机上按 nyra phone setup 的清单逐项核对（无障碍开了没、保活四项做了没），再跑一次。");
  }
  return lines.join("\n");
}
