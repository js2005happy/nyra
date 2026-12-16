// tests/node/test-batch81-index-signature-6b.test.ts — 第 81 批子任务 A 守卫：
// noPropertyAccessFromIndexSignature 六档之二（八文件）。
//
// 背景：第 80 批后全仓余 2537 处 TS4111（本子任务基底 ecaaea8 实测）。
// 本档按 tsc 诊断位置机械改八文件（真属性不动）：
//   src/agentDecl.ts 47、src/interventions.ts 46、
//   src/commandBackends.ts 46、src/livekitVoice.ts 45、src/scim.ts 42、
//   src/onboarding.ts 40、src/templates.ts 39、src/jsonMode.ts 39，
//   合计 344 处（含可选链形态 ?.["x"]：commandBackends 1 处、
//   scim 3 处，其余 0 处）。与 6a 合计 748 处。
// 子任务 A 单独实测：八文件该类错误各清零；同批其他子任务并入后
// 全仓残余另计。未全清，tsconfig 不开该选项（第 76 批守卫已锁，
// 此处不重复）。
// 零语义证据：改前/改后双侧归一化（["x"] → .x、?.["x"] → ?.x）
// 逐字相等，且每文件括号形态增量与改处数逐一吻合
// （agentDecl 0 → 47、interventions 0 → 46、commandBackends 0 → 46、
//  livekitVoice 1 → 46、scim 0 → 42、onboarding 0 → 40、
//  templates 0 → 39、jsonMode 0 → 39）。
//
// 守卫构造：不跑 tsc，锁源码形态计数下限——八文件接收者名多为
// value / o / ssh / ev / body / raw / data 等通用名，同文件内
// 具名类型点访问合法，不能按变量名禁点访问；改锁括号形态计数：
// 任一处回潮成点访问，计数即跌破下限变红。新增读取只增不减；
// 删减读取须有意识地同步改这里的下限。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");

// [文件, 全部 ["标识符"] 形态下限, 标识符接收者形态下限, 主接收者锚点, 锚点下限]
// 计数含既有括号访问与数组字面量（["x"]），下限为第 81 批 A 改后实测值。
// 接收者形态不含 ")?.["x"]" / ")["x"]" 等括号接收者，故下限低于改处数。
const FILES: Array<[string, number, number, RegExp, number]> = [
  ["src/agentDecl.ts", 47, 43, /\bvalue\["/g, 30],
  ["src/interventions.ts", 46, 46, /\bo\["/g, 28],
  ["src/commandBackends.ts", 46, 46, /\bssh\["/g, 14],
  ["src/livekitVoice.ts", 46, 43, /\bev\["/g, 13],
  ["src/scim.ts", 42, 34, /\bbody\["/g, 23],
  ["src/onboarding.ts", 40, 40, /\braw\["/g, 24],
  ["src/templates.ts", 39, 35, /\bvalue\["/g, 25],
  ["src/jsonMode.ts", 39, 39, /\bdata\["/g, 39],
];

test("八文件索引签名访问全走括号（第 81 批 A 后半共 344 处清零）", () => {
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
  const agentDecl = readFileSync(join(root, "src", "agentDecl.ts"), "utf8");
  expect(agentDecl).toContain('value["instructions"]');
  expect(agentDecl).not.toMatch(/\bvalue\.instructions\b/);
  expect(agentDecl).toContain('value["workflow"]');
  expect(agentDecl).not.toMatch(/\bvalue\.workflow\b/);
  const interventions = readFileSync(join(root, "src", "interventions.ts"), "utf8");
  expect(interventions).toContain('o["judgeThreshold"]');
  expect(interventions).not.toMatch(/\bo\.judgeThreshold\b/);
  expect(interventions).toContain('rw["replace"]');
  expect(interventions).not.toMatch(/\brw\.replace\b/);
  const commandBackends = readFileSync(join(root, "src", "commandBackends.ts"), "utf8");
  expect(commandBackends).toContain('env["NYRA_COMMAND_BACKEND"]');
  expect(commandBackends).not.toMatch(/\benv\.NYRA_COMMAND_BACKEND\b/);
  expect(commandBackends).toContain('configJson?.["e2b_sandbox_id"]');
  expect(commandBackends).not.toMatch(/\bconfigJson\?\.e2b_sandbox_id\b/);
  const livekitVoice = readFileSync(join(root, "src", "livekitVoice.ts"), "utf8");
  expect(livekitVoice).toContain('env["LIVEKIT_API_SECRET"]');
  expect(livekitVoice).not.toMatch(/\benv\.LIVEKIT_API_SECRET\b/);
  expect(livekitVoice).toContain('livekit["turn_detection"]');
  expect(livekitVoice).not.toMatch(/\blivekit\.turn_detection\b/);
  const scim = readFileSync(join(root, "src", "scim.ts"), "utf8");
  expect(scim).toContain('body["displayName"]');
  expect(scim).not.toMatch(/\bbody\.displayName\b/);
  expect(scim).toContain('headers?.["authorization"]');
  expect(scim).not.toMatch(/\bheaders\?\.authorization\b/);
  const onboarding = readFileSync(join(root, "src", "onboarding.ts"), "utf8");
  expect(onboarding).toContain('raw["permissions_note"]');
  expect(onboarding).not.toMatch(/\braw\.permissions_note\b/);
  expect(onboarding).toContain('parsed["version"]');
  expect(onboarding).not.toMatch(/\bparsed\.version\b/);
  const templates = readFileSync(join(root, "src", "templates.ts"), "utf8");
  expect(templates).toContain('value["approve_actions"]');
  expect(templates).not.toMatch(/\bvalue\.approve_actions\b/);
  expect(templates).toContain('value["never_actions"]');
  expect(templates).not.toMatch(/\bvalue\.never_actions\b/);
  const jsonMode = readFileSync(join(root, "src", "jsonMode.ts"), "utf8");
  expect(jsonMode).toContain('data["total_spent_usd"]');
  expect(jsonMode).not.toMatch(/\bdata\.total_spent_usd\b/);
  expect(jsonMode).toContain('data["max_concurrency"]');
  expect(jsonMode).not.toMatch(/\bdata\.max_concurrency\b/);
});
