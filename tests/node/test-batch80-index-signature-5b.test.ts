// tests/node/test-batch80-index-signature-5b.test.ts — 第 80 批子任务 D 守卫：
// noPropertyAccessFromIndexSignature 五档之 D 组（六文件）。
//
// 背景：基底 e628af9 实测全仓 3288 处 TS4111，本组按 tsc 诊断位置
// 机械改六文件（真属性不动）：
//   src/middleware.ts 62、src/automations.ts 62、src/toolStrict.ts 61、
//   src/groupSession.ts 61、src/eventTriggers.ts 60、src/poppy.ts 59，
//   合计 365 处（含可选链形态 ?.["x"]：middleware 1 处、
//   eventTriggers 7 处，其余 0 处）。
// 改后六文件该类错误各清零；未全清，tsconfig 不开该选项。
// 零语义证据：改前/改后双侧归一化（["x"] → .x、?.["x"] → ?.x）
// 逐字相等，且每文件括号形态增量与改处数逐一吻合
// （middleware 3 → 65、automations 3 → 65、toolStrict 0 → 61、
// groupSession 0 → 61、eventTriggers 0 → 60、poppy 0 → 59）。
//
// 守卫构造：不跑 tsc，锁源码形态计数下限——六文件接收者名多为
// raw / r / prop / trigger / data 等通用名，同文件内具名类型点访问
// 合法，不能按变量名禁点访问；改锁括号形态计数：任一处回潮成
// 点访问，计数即跌破下限变红。新增读取只增不减；删减读取须有
// 意识地同步改这里的下限。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");

// [文件, 全部 ["标识符"] 形态下限, 标识符接收者形态下限, 主接收者锚点, 锚点下限]
// 计数含既有括号访问与数组字面量（["x"]），下限为第 80 批 D 改后实测值。
const FILES: Array<[string, number, number, RegExp, number]> = [
  ["src/middleware.ts", 65, 60, /\be\["/g, 22],
  ["src/automations.ts", 65, 65, /\br\["/g, 47],
  ["src/toolStrict.ts", 61, 57, /\bprop\["/g, 16],
  ["src/groupSession.ts", 61, 61, /\braw\["/g, 22],
  ["src/eventTriggers.ts", 60, 58, /\btrigger\["/g, 34],
  ["src/poppy.ts", 59, 59, /\bdata\["/g, 13],
];

test("六文件索引签名访问全走括号（第 80 批 D 共 365 处清零）", () => {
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
  const middleware = readFileSync(join(root, "src", "middleware.ts"), "utf8");
  expect(middleware).toContain('raw["layers"]');
  expect(middleware).not.toMatch(/\braw\.layers\b/);
  expect(middleware).toContain('e["kind"]');
  expect(middleware).not.toMatch(/\be\.kind\b/);
  expect(middleware).toContain('?.["usage"]');
  expect(middleware).not.toMatch(/\?\.usage\b/);
  const automations = readFileSync(join(root, "src", "automations.ts"), "utf8");
  expect(automations).toContain('r["thread_crons"]');
  expect(automations).not.toMatch(/\br\.thread_crons\b/);
  expect(automations).toContain('th["state"]');
  expect(automations).not.toMatch(/\bth\.state\b/);
  const toolStrict = readFileSync(join(root, "src", "toolStrict.ts"), "utf8");
  expect(toolStrict).toContain('prop["enum"]');
  expect(toolStrict).not.toMatch(/\bprop\.enum\b/);
  expect(toolStrict).toContain('node["required"]');
  expect(toolStrict).not.toMatch(/\bnode\.required\b/);
  const groupSession = readFileSync(join(root, "src", "groupSession.ts"), "utf8");
  expect(groupSession).toContain('raw["lastSpeaker"]');
  expect(groupSession).not.toMatch(/\braw\.lastSpeaker\b/);
  expect(groupSession).toContain('m["provider"]');
  expect(groupSession).not.toMatch(/\bm\.provider\b/);
  const eventTriggers = readFileSync(join(root, "src", "eventTriggers.ts"), "utf8");
  expect(eventTriggers).toContain('body["event_id"]');
  expect(eventTriggers).not.toMatch(/\bbody\.event_id\b/);
  expect(eventTriggers).toContain('sender?.["login"]');
  expect(eventTriggers).not.toMatch(/\bsender\?\.login\b/);
  const poppy = readFileSync(join(root, "src", "poppy.ts"), "utf8");
  expect(poppy).toContain('data["protocol_version"]');
  expect(poppy).not.toMatch(/\bdata\.protocol_version\b/);
  expect(poppy).toContain('organization["name"]');
  expect(poppy).not.toMatch(/\borganization\.name\b/);
});
