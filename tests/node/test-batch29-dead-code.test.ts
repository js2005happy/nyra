// tests/node/test-batch29-dead-code.test.ts — 第 29 批：死代码审计守卫。
//
// 背景：全仓扫描 src/ 6513 个导出符号在 src+tests+scripts+desktop
// 的引用，2403 个无外部引用（绝大多数是模块内部使用的类型/常量，
// export 只是多余、保留不动）；其中 92 个连本文件内都零引用。90 个
// 真死代码已删，2 个保留（grantToolTarget 是文档写明的调用方 API、
// MERGE_CHECKLIST 是公开检查清单）。另清 91 个未用 import 与 37 个
// 未用局部/私有字段，tsconfig 开 noUnusedLocals 防回潮（未用参数
// 26 个多为接口/回调签名，未开 noUnusedParameters）。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");

test("tsconfig 开着 noUnusedLocals", () => {
  const cfg = JSON.parse(readFileSync(join(root, "tsconfig.json"), "utf8"));
  expect(cfg.compilerOptions.noUnusedLocals).toBe(true);
});

test("第 29 批删掉的死导出不回潮（抽样）", () => {
  const gone: [string, string][] = [
    ["src/hub.ts", "HUB_REQUEST_TIMEOUT_MS"],
    ["src/bot/types.ts", "BotAction"],
    ["src/voice.ts", "handleVoiceCommand"],
    ["src/tools.ts", "disconnectBrowser"],
    ["src/a2a.ts", "A2A_AGENT_NAME"],
  ];
  for (const [file, name] of gone) {
    const text = readFileSync(join(root, file), "utf8");
    expect(new RegExp(`\\b${name}\\b`).test(text)).toBe(false);
  }
});

test("保留的两个公共面还在", () => {
  expect(readFileSync(join(root, "src/tools.ts"), "utf8")).toContain("export function grantToolTarget(");
  expect(readFileSync(join(root, "src/merge.ts"), "utf8")).toContain("export const MERGE_CHECKLIST");
});
