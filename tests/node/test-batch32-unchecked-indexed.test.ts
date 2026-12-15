// tests/node/test-batch32-unchecked-indexed.test.ts — 第 32 批：
// noUncheckedIndexedAccess 开启。
//
// 背景：第 30 批评估该严格项试开 1129 处，本批复核 1140 处（182 文件）
// 逐处处理后 tsconfig 开启：真守卫（判空/??/?.，越界原 undefined 语义
// 保持）、不变式可证明处非空断言（循环下标界内、长度已验、正则必选
// 捕获组、split 首元、同表枚举取值）、极少数内部类型放宽。运行时
// 行为不变，边缘错误路径仅文案/兜底口径微调（见 docs/governance.md）。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { editDistance, suggestSubcommand } from "../../src/cliTypos.ts";
import { splitCommand } from "../../src/approvalRules.ts";

const root = join(import.meta.dir, "..", "..");

test("tsconfig 开 noUncheckedIndexedAccess（第 32 批）", () => {
  const cfg = JSON.parse(readFileSync(join(root, "tsconfig.json"), "utf8"));
  expect(cfg.compilerOptions.noUncheckedIndexedAccess).toBe(true);
});

test("索引密集路径行为不变（编辑距离矩阵 / 命令拆分守卫）", () => {
  expect(editDistance("kitten", "sitting")).toBe(3);
  expect(editDistance("", "abc")).toBe(3);
  expect(editDistance("abc", "")).toBe(3);
  expect(suggestSubcommand("statsu", ["status", "start"])).toBe("status");
  expect(splitCommand("git status")).toEqual(["git", "status"]);
  expect(splitCommand("")).toBeNull();
});
