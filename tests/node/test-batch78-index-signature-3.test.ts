// tests/node/test-batch78-index-signature-3.test.ts — 第 78 批子任务 A 守卫：
// noPropertyAccessFromIndexSignature 再推进一档（八文件）。
//
// 背景：第 77 批后全仓余 4957 处 TS4111 / 216 文件（本子任务基底 bdcc2cd
// 实测；任务书登记 4954，以实测为准）。
// 本档按 tsc 诊断位置机械改八个文件（真属性不动）：
//   src/mcp.ts 122、src/editorBridge.ts 93、src/phone.ts 90、
//   src/office.ts 90、src/eval/benchmarks.ts 86、src/acp.ts 84、
//   src/bot/types.ts 79、src/teamPack.ts 72，合计 716 处
// （含可选链形态 ?.["x"]：office 1 处）。
// 子任务 A 单独实测：八文件该类错误各清零，全仓 4957 → 4241
// （正好 -716）/ 208 文件；同批其他子任务并入后残余另计。
// 未全清，tsconfig 不开该选项（第 76 批守卫已锁，此处不重复）。
// 零语义证据：改前/改后双侧归一化（["x"] → .x、?.["x"] → ?.x）
// 逐字相等，且每文件括号形态增量与改处数逐一吻合。
//
// 守卫构造：不跑 tsc，锁源码形态计数下限——八文件接收者名多为
// input / raw / params 等通用名，同文件内具名类型点访问合法，
// 不能按变量名禁点访问；改锁括号形态计数：任一处回潮成点访问，
// 计数即跌破下限变红。新增读取只增不减；删减读取须有意识地
// 同步改这里的下限。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");

// [文件, 全部 ["标识符"] 形态下限, 标识符接收者形态下限, 主接收者锚点]
// 计数含既有括号访问与数组字面量（["x"]），下限为第 78 批 A 改后实测值。
const FILES: Array<[string, number, number, RegExp, number]> = [
  ["src/mcp.ts", 128, 109, /\bmsg\["/g, 17],
  ["src/editorBridge.ts", 95, 94, /\bs\["/g, 42],
  ["src/phone.ts", 90, 78, /\binput\["/g, 55],
  ["src/office.ts", 91, 91, /\bv\["/g, 47],
  ["src/eval/benchmarks.ts", 86, 86, /\braw\["/g, 53],
  ["src/acp.ts", 84, 78, /\bdata\["/g, 25],
  ["src/bot/types.ts", 79, 75, /\bb\["/g, 39],
  ["src/teamPack.ts", 72, 72, /\br\["/g, 30],
];

test("八文件索引签名访问全走括号（第 78 批 A 共 716 处清零）", () => {
  for (const [file, allMin, recvMin, anchor, anchorMin] of FILES) {
    const src = readFileSync(join(root, file), "utf8");
    const all = src.match(/\["[A-Za-z_$][A-Za-z0-9_$]*"\]/g)?.length ?? 0;
    const recv =
      src.match(
        /\b[A-Za-z_$][A-Za-z0-9_$]*(?:\?\.)?\["[A-Za-z_$][A-Za-z0-9_$]*"\]/g,
      )?.length ?? 0;
    expect(all, file).toBeGreaterThanOrEqual(allMin);
    expect(recv, file).toBeGreaterThanOrEqual(recvMin);
    expect(src.match(anchor)?.length ?? 0, file).toBeGreaterThanOrEqual(anchorMin);
  }
});

test("代表性转换锚点在位（点形态回潮即红）", () => {
  // 锚点选点形态在全文件已绝迹的属性（同名具名类型点访问合法
  // 存在，不能拿来当锚点）。
  const mcp = readFileSync(join(root, "src", "mcp.ts"), "utf8");
  expect(mcp).toContain('config["max_cost_usd"]');
  expect(mcp).not.toMatch(/\bconfig\.max_cost_usd\b/);
  const phone = readFileSync(join(root, "src", "phone.ts"), "utf8");
  expect(phone).toContain('input["screenshotSha256"]');
  expect(phone).not.toMatch(/\binput\.screenshotSha256\b/);
  const office = readFileSync(join(root, "src", "office.ts"), "utf8");
  expect(office).toContain('config?.["office"]');
  expect(office).not.toMatch(/\bconfig\?\.office\b/);
  expect(office).toContain('raw["max_bytes"]');
  expect(office).not.toMatch(/\braw\.max_bytes\b/);
  const acp = readFileSync(join(root, "src", "acp.ts"), "utf8");
  expect(acp).toContain('params["sessionId"]');
  expect(acp).not.toMatch(/\bparams\.sessionId\b/);
});
