// tests/node/test-batch81-index-signature-6a.test.ts — 第 81 批子任务 A 守卫：
// noPropertyAccessFromIndexSignature 六档之一（八文件）。
//
// 背景：第 80 批后全仓余 2537 处 TS4111（本子任务基底 ecaaea8 实测）。
// 本档按 tsc 诊断位置机械改八文件（真属性不动）：
//   src/config.ts 56、src/semanticFacts.ts 51、src/aguiServer.ts 51、
//   src/connectors/shopify.ts 50、src/bughunt.ts 50、src/accounts.ts 50、
//   src/accountsDb.ts 49、src/peerCard.ts 47，
//   合计 404 处（含可选链形态 ?.["x"]：semanticFacts 2 处、
//   shopify 8 处、accountsDb 2 处，其余 0 处）。
// 子任务 A 单独实测：八文件该类错误各清零；同批其他子任务并入后
// 全仓残余另计。未全清，tsconfig 不开该选项（第 76 批守卫已锁，
// 此处不重复）。
// 零语义证据：改前/改后双侧归一化（["x"] → .x、?.["x"] → ?.x）
// 逐字相等，且每文件括号形态增量与改处数逐一吻合
// （config 2 → 58、semanticFacts 0 → 51、aguiServer 0 → 51、
//  shopify 0 → 50、bughunt 1 → 51、accounts 0 → 50、
//  accountsDb 0 → 49、peerCard 8 → 55）。
//
// 守卫构造：不跑 tsc，锁源码形态计数下限——八文件接收者名多为
// cfg / r / data / d / c / row / raw 等通用名，同文件内具名类型
// 点访问合法，不能按变量名禁点访问；改锁括号形态计数：任一处
// 回潮成点访问，计数即跌破下限变红。新增读取只增不减；删减
// 读取须有意识地同步改这里的下限。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");

// [文件, 全部 ["标识符"] 形态下限, 标识符接收者形态下限, 主接收者锚点, 锚点下限]
// 计数含既有括号访问与数组字面量（["x"]），下限为第 81 批 A 改后实测值。
// 接收者形态不含 ")?.["x"]" / ")["x"]" 等括号接收者，故下限低于改处数。
const FILES: Array<[string, number, number, RegExp, number]> = [
  ["src/config.ts", 58, 58, /\bcfg\["/g, 24],
  ["src/semanticFacts.ts", 51, 45, /\br\["/g, 26],
  ["src/aguiServer.ts", 51, 50, /\bdata\["/g, 26],
  ["src/connectors/shopify.ts", 50, 42, /\bd\["/g, 32],
  ["src/bughunt.ts", 51, 51, /\bc\["/g, 23],
  ["src/accounts.ts", 50, 50, /\bd\["/g, 47],
  ["src/accountsDb.ts", 49, 44, /\brow\["/g, 17],
  ["src/peerCard.ts", 55, 47, /\braw\["/g, 28],
];

test("八文件索引签名访问全走括号（第 81 批 A 前半共 404 处清零）", () => {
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
  const config = readFileSync(join(root, "src", "config.ts"), "utf8");
  expect(config).toContain('saved["context_window_tokens"]');
  expect(config).not.toMatch(/\bsaved\.context_window_tokens\b/);
  expect(config).toContain('config["fallback_providers"]');
  expect(config).not.toMatch(/\bconfig\.fallback_providers\b/);
  const semanticFacts = readFileSync(join(root, "src", "semanticFacts.ts"), "utf8");
  expect(semanticFacts).toContain('usage["completion_tokens"]');
  expect(semanticFacts).not.toMatch(/\busage\.completion_tokens\b/);
  expect(semanticFacts).toContain('message?.["content"]');
  expect(semanticFacts).not.toMatch(/\bmessage\?\.content\b/);
  const aguiServer = readFileSync(join(root, "src", "aguiServer.ts"), "utf8");
  expect(aguiServer).toContain('data["proposal_id"]');
  expect(aguiServer).not.toMatch(/\bdata\.proposal_id\b/);
  expect(aguiServer).toContain('config["max_cost_usd"]');
  expect(aguiServer).not.toMatch(/\bconfig\.max_cost_usd\b/);
  const shopify = readFileSync(join(root, "src", "connectors", "shopify.ts"), "utf8");
  expect(shopify).toContain('d["fulfillment_status"]');
  expect(shopify).not.toMatch(/\bd\.fulfillment_status\b/);
  expect(shopify).toContain(')?.["line_items"]');
  expect(shopify).not.toMatch(/\)\?\.line_items\b/);
  const bughunt = readFileSync(join(root, "src", "bughunt.ts"), "utf8");
  expect(bughunt).toContain('c["max_requests_per_second"]');
  expect(bughunt).not.toMatch(/\bc\.max_requests_per_second\b/);
  expect(bughunt).toContain('f["validationPlan"]');
  expect(bughunt).not.toMatch(/\bf\.validationPlan\b/);
  const accounts = readFileSync(join(root, "src", "accounts.ts"), "utf8");
  expect(accounts).toContain('d["verification_uri_complete"]');
  expect(accounts).not.toMatch(/\bd\.verification_uri_complete\b/);
  expect(accounts).toContain('d["access_token"]');
  expect(accounts).not.toMatch(/\bd\.access_token\b/);
  const accountsDb = readFileSync(join(root, "src", "accountsDb.ts"), "utf8");
  expect(accountsDb).toContain('row["suspended_at"]');
  expect(accountsDb).not.toMatch(/\brow\.suspended_at\b/);
  expect(accountsDb).toContain('db?.["url"]');
  expect(accountsDb).not.toMatch(/\bdb\?\.url\b/);
  const peerCard = readFileSync(join(root, "src", "peerCard.ts"), "utf8");
  expect(peerCard).toContain('raw["supportedInterfaces"]');
  expect(peerCard).not.toMatch(/\braw\.supportedInterfaces\b/);
  expect(peerCard).toContain('env["NYRA_VAULT_PASSWORD"]');
  expect(peerCard).not.toMatch(/\benv\.NYRA_VAULT_PASSWORD\b/);
});
