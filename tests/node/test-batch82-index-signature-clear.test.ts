// tests/node/test-batch82-index-signature-clear.test.ts — 第 82 批守卫：
// noPropertyAccessFromIndexSignature 七档清零并开启 tsconfig 选项。
//
// 背景：第 81 批后全仓余 1790 处 TS4111 / 176 文件（协调员基底
// fc4e511 实测；登记 1789 差 1 以实测为准）。本批按 tsc 诊断位置
// 机械改全部 1790 处（含可选链 ?.[\"x\"] 45 处），双侧归一化
// （[\"x\"] → .x、?.[\"x\"] → ?.x）逐字相等证零语义；开选项
// tsc 0 错后把选项写进 tsconfig（batch76 守卫同步翻为 true）。
// 此后 tsc 本身即守卫：索引签名点访问回潮直接编译红。
// 本文件锁代表性大文件括号形态计数下限，防有人关选项+回潮双改。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");

// [文件, 全部 ["标识符"] 形态下限]，下限为第 82 批改后实测值。
const FILES: Array<[string, number]> = [
  ["src/subagentPresets.ts", 37],
  ["src/connectors/slack.ts", 36],
  ["src/bot/index.ts", 37],
  ["src/scheduler.ts", 35],
  ["src/cardSignature.ts", 35],
];

test("七档大文件索引签名访问全走括号（第 82 批 1790 处清零）", () => {
  for (const [file, allMin] of FILES) {
    const src = readFileSync(join(root, file), "utf8");
    const all = src.match(/\["[A-Za-z_$][A-Za-z0-9_$]*"\]/g)?.length ?? 0;
    expect(all, file).toBeGreaterThanOrEqual(allMin);
  }
});

test("代表性转换锚点在位", () => {
  const gate = readFileSync(join(root, "src/agentGate.ts"), "utf8");
  expect(gate).toContain('process.env["NYRA_AGENT_GATE_LEASE_DIR"]');
  expect(gate).not.toContain("process.env.NYRA_AGENT_GATE_LEASE_DIR");
});
