// tests/node/test-batch80-index-signature-5a.test.ts — 第 80 批子任务 A 守卫：
// noPropertyAccessFromIndexSignature 五档之一（六文件）。
//
// 背景：第 79 批后全仓余 3288 处 TS4111（本子任务基底 e628af9 实测）。
// 本档按 tsc 诊断位置机械改六文件（真属性不动）：
//   src/soul.ts 66、src/videoCall.ts 65、src/outputSchema.ts 65、
//   src/bot/computer.ts 64、src/lsp.ts 63、src/channels/bindings.ts 63，
//   合计 386 处（含可选链形态 ?.["x"]：soul 1 处、videoCall 3 处）。
// 子任务 A 单独实测：六文件该类错误各清零；同批其他子任务并入后
// 全仓残余另计。未全清，tsconfig 不开该选项（第 76 批守卫已锁，
// 此处不重复）。
// 零语义证据：改前/改后双侧归一化（["x"] → .x、?.["x"] → ?.x）
// 逐字相等，且每文件括号形态增量与改处数逐一吻合
// （soul 0 → 66、videoCall 5 → 70、outputSchema 0 → 65、
//  computer 0 → 64、lsp 0 → 63、bindings 0 → 63）。
//
// 守卫构造：不跑 tsc，锁源码形态计数下限——六文件接收者名多为
// raw / schema / c / r 等通用名，同文件内具名类型点访问合法，
// 不能按变量名禁点访问；改锁括号形态计数：任一处回潮成点访问，
// 计数即跌破下限变红。新增读取只增不减；删减读取须有意识地
// 同步改这里的下限。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");

// [文件, 全部 ["标识符"] 形态下限, 标识符接收者形态下限, 主接收者锚点, 锚点下限]
// 计数含既有括号访问与数组字面量（["x"]），下限为第 80 批 A 改后实测值。
// 接收者形态不含 ")?.["x"]" / ")["x"]" 等括号接收者，故下限低于改处数。
const FILES: Array<[string, number, number, RegExp, number]> = [
  ["src/soul.ts", 66, 59, /\braw\["/g, 46],
  ["src/videoCall.ts", 70, 68, /\bc\["/g, 20],
  ["src/outputSchema.ts", 65, 65, /\bschema\["/g, 65],
  ["src/bot/computer.ts", 64, 64, /\braw\["/g, 49],
  ["src/lsp.ts", 63, 62, /\br\["/g, 21],
  ["src/channels/bindings.ts", 63, 63, /\braw\["/g, 37],
];

test("六文件索引签名访问全走括号（第 80 批 A 共 386 处清零）", () => {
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
  const soul = readFileSync(join(root, "src", "soul.ts"), "utf8");
  expect(soul).toContain('env["NYRA_SOUL_AGENT"]');
  expect(soul).not.toMatch(/\benv\.NYRA_SOUL_AGENT\b/);
  expect(soul).toContain(')?.["soul"]');
  expect(soul).not.toMatch(/\)\?\.soul\b/);
  const videoCall = readFileSync(join(root, "src", "videoCall.ts"), "utf8");
  expect(videoCall).toContain('env["NYRA_TURN_CREDENTIAL"]');
  expect(videoCall).not.toMatch(/\benv\.NYRA_TURN_CREDENTIAL\b/);
  expect(videoCall).toContain('usage?.["prompt_tokens"]');
  expect(videoCall).not.toMatch(/\busage\?\.prompt_tokens\b/);
  const outputSchema = readFileSync(join(root, "src", "outputSchema.ts"), "utf8");
  expect(outputSchema).toContain('schema["additionalProperties"]');
  expect(outputSchema).not.toMatch(/\bschema\.additionalProperties\b/);
  const computer = readFileSync(join(root, "src", "bot", "computer.ts"), "utf8");
  expect(computer).toContain('raw["idleSleepMinutes"]');
  expect(computer).not.toMatch(/\braw\.idleSleepMinutes\b/);
  const lsp = readFileSync(join(root, "src", "lsp.ts"), "utf8");
  expect(lsp).toContain('r["selectionRange"]');
  expect(lsp).not.toMatch(/\br\.selectionRange\b/);
  const bindings = readFileSync(join(root, "src", "channels", "bindings.ts"), "utf8");
  expect(bindings).toContain('input["mentionOnly"]');
  expect(bindings).not.toMatch(/\binput\.mentionOnly\b/);
});
