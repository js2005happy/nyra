// tests/node/test-batch79-index-signature-4a.test.ts — 第 79 批子任务 A 守卫：
// noPropertyAccessFromIndexSignature 四档之一（tools / gateway 两文件）。
//
// 背景：第 78 批后全仓余 4243 处 TS4111（本子任务基底 ed2cda9 实测）。
// 本档按 tsc 诊断位置机械改两文件（真属性不动）：
//   src/tools.ts 408、src/gateway.ts 266，合计 674 处
// （含可选链形态 ?.["x"]：gateway 5 处，tools 0 处）。
// 子任务 A 单独实测：两文件该类错误各清零；同批其他子任务并入后
// 全仓残余另计。未全清，tsconfig 不开该选项（第 76 批守卫已锁，
// 此处不重复）。
// 零语义证据：改前/改后双侧归一化（["x"] → .x、?.["x"] → ?.x）
// 逐字相等，且每文件括号形态增量与改处数逐一吻合
// （tools 43 → 451、gateway 1 → 267）。
//
// 守卫构造：不跑 tsc，锁源码形态计数下限——两文件接收者名多为
// args / body / raw / cfg 等通用名，同文件内具名类型点访问合法，
// 不能按变量名禁点访问；改锁括号形态计数：任一处回潮成点访问，
// 计数即跌破下限变红。新增读取只增不减；删减读取须有意识地
// 同步改这里的下限。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");

// [文件, 全部 ["标识符"] 形态下限, 标识符接收者形态下限, 主接收者锚点, 锚点下限]
// 计数含既有括号访问与数组字面量（["x"]），下限为第 79 批 A 改后实测值。
const FILES: Array<[string, number, number, RegExp, number]> = [
  ["src/tools.ts", 451, 406, /\bargs\["/g, 361],
  ["src/gateway.ts", 267, 256, /\bbody\["/g, 128],
];

test("两文件索引签名访问全走括号（第 79 批 A 共 674 处清零）", () => {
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
  const tools = readFileSync(join(root, "src", "tools.ts"), "utf8");
  expect(tools).toContain('cfg["classifier_tier"]');
  expect(tools).not.toMatch(/\bcfg\.classifier_tier\b/);
  expect(tools).toContain('args["date_from"]');
  expect(tools).not.toMatch(/\bargs\.date_from\b/);
  expect(tools).toContain('env["NYRA_ALLOW_PROTECTED_WRITES"]');
  expect(tools).not.toMatch(/\benv\.NYRA_ALLOW_PROTECTED_WRITES\b/);
  const gateway = readFileSync(join(root, "src", "gateway.ts"), "utf8");
  expect(gateway).toContain('env["NYRA_APPROVAL_TIMEOUT_S"]');
  expect(gateway).not.toMatch(/\benv\.NYRA_APPROVAL_TIMEOUT_S\b/);
  expect(gateway).toContain('config["auto_compact_enabled"]');
  expect(gateway).not.toMatch(/\bconfig\.auto_compact_enabled\b/);
  expect(gateway).toContain('firstUser?.["content"]');
  expect(gateway).not.toMatch(/\bfirstUser\?\.content\b/);
});
