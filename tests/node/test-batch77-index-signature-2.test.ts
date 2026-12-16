// tests/node/test-batch77-index-signature-2.test.ts — 第 77 批子任务 B 守卫：
// noPropertyAccessFromIndexSignature 再推进一档（六文件）。
//
// 背景：第 76 批 timeline.ts 清零后全仓余 5686 处 TS4111 / 222 文件。
// 本档按 tsc 诊断位置机械改六个文件（真属性不动）：
//   src/runs.ts 165、src/hubTransport.ts 117、src/connectors/gmail.ts 117、
//   src/a2a.ts 113、src/workflow.ts 113、src/marketplace.ts 107，合计 732 处
// （含可选链形态 ?.["x"]：gmail 1 处、workflow 9 处）。
// 子任务 B 单独实测：六文件该类错误各清零，全仓 5686 → 4954
// （正好 -732）/ 216 文件；同批其他子任务并入后残余另计。
// 未全清，tsconfig 不开该选项（第 76 批守卫已锁，此处不重复）。
// 零语义证据：改前/改后双侧归一化（["x"] → .x、?.["x"] → ?.x）
// 逐字相等，且每文件括号形态增量与改处数逐一吻合。
//
// 守卫构造：不跑 tsc，锁源码形态计数下限——六文件接收者名多为
// data / message / config 等通用名，同文件内具名类型点访问合法，
// 不能像 timeline 那样按变量名禁点访问；改锁括号形态计数：
// 任一处回潮成点访问，计数即跌破下限变红。新增读取只增不减；
// 删减读取须有意识地同步改这里的下限。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");

// [文件, 全部 ["标识符"] 形态下限, 标识符接收者形态下限, 主接收者锚点]
// 计数含既有括号访问与数组字面量（["x"]），下限为第 77 批 B 改后实测值。
const FILES: Array<[string, number, number, RegExp, number]> = [
  ["src/runs.ts", 221, 161, /\bstate\["/g, 70],
  ["src/hubTransport.ts", 120, 120, /\bobj\["/g, 116],
  ["src/connectors/gmail.ts", 120, 114, /\bdata\["/g, 50],
  ["src/a2a.ts", 116, 110, /\bparams\["/g, 29],
  ["src/workflow.ts", 115, 93, /\braw\["/g, 40],
  ["src/marketplace.ts", 109, 107, /\br\["/g, 30],
];

test("六文件索引签名访问全走括号（第 77 批 B 共 732 处清零）", () => {
  for (const [file, allMin, recvMin, anchor, anchorMin] of FILES) {
    const src = readFileSync(join(root, file), "utf8");
    const all = src.match(/\["[A-Za-z_$][A-Za-z0-9_$]*"\]/g)?.length ?? 0;
    const recv =
      src.match(/\b[A-Za-z_$][A-Za-z0-9_$]*\??\["[A-Za-z_$][A-Za-z0-9_$]*"\]/g)
        ?.length ?? 0;
    expect(all, file).toBeGreaterThanOrEqual(allMin);
    expect(recv, file).toBeGreaterThanOrEqual(recvMin);
    expect(src.match(anchor)?.length ?? 0, file).toBeGreaterThanOrEqual(anchorMin);
  }
});

test("代表性转换锚点在位（点形态回潮即红）", () => {
  // 锚点选点形态在全文件已绝迹的属性（同名具名类型点访问如
  // runs.ts 的 state.status 合法存在，不能拿来当锚点）。
  const runs = readFileSync(join(root, "src", "runs.ts"), "utf8");
  expect(runs).toContain('state["usage_summary"]');
  expect(runs).not.toMatch(/\bstate\.usage_summary\b/);
  const hub = readFileSync(join(root, "src", "hubTransport.ts"), "utf8");
  expect(hub).toContain('obj["from"]');
  expect(hub).not.toMatch(/\bobj\.from\b/);
  const a2a = readFileSync(join(root, "src", "a2a.ts"), "utf8");
  expect(a2a).toContain('parsed["port"]');
  expect(a2a).not.toMatch(/\bparsed\.port\b/);
});
