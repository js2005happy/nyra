// tests/node/test-batch61-gateway-lazy-graph.test.ts — 第 61 批守卫：
// gateway 路由专属大模块必须动态 import（首用才载），静态图不许回涨。
// 空闲 RSS 预算 60MB、60 批实测 55.5–55.8MB 余量薄；本批静态图
// 208 模块/5985KB → 155 模块/4254KB，RSS 实测 53.6MB。
import { test, expect } from "bun:test";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, dirname, normalize } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const SRC = join(ROOT, "src");

// 已懒模块：gateway.ts 里只能动态 import，不许静态 from。
const LAZY = [
  "marketplace", "webuiMobile", "webuiDesktop", "webuiPage", "brandMark",
  "learning", "skillDrafts", "threads", "responsibilities", "mailInbox",
  "eventTriggers", "memoryBrowser", "artifacts", "projectMemory",
  "groupPlan", "invites", "mobileExplore", "pairingCrypto", "evidence",
  "gatewayClients", "gatewayPresence", "planMode",
];

function staticGraph(entry: string): Map<string, number> {
  const seen = new Map<string, number>();
  const walk = (p: string) => {
    if (seen.has(p) || !existsSync(p)) return;
    seen.set(p, statSync(p).size);
    let s: string;
    try { s = readFileSync(p, "utf-8"); } catch { return; }
    // 静态边：from "..." 与裸 import "..."，排除 import type 与动态 import(
    const code = s.replace(/^import\s+type\b[^;]*;$/gm, "");
    for (const m of code.matchAll(/^import\s[^;]*?from\s+"(\.[^"]+)";/gm)) {
      walk(normalize(join(dirname(p), m[1]!)));
    }
    for (const m of s.matchAll(/^import\s+"(\.[^"]+)";/gm)) {
      walk(normalize(join(dirname(p), m[1]!)));
    }
  };
  walk(entry);
  return seen;
}

test("Batch61.test_gateway_lazy_modules_not_static", () => {
  const gw = readFileSync(join(SRC, "gateway.ts"), "utf-8");
  const code = gw.replace(/^import\s+type\b[^;]*;$/gm, "");
  for (const mod of LAZY) {
    expect(code).not.toContain(`from "./${mod}.ts"`);
    expect(gw).toContain(`import("./${mod}.ts")`);
  }
  // 群聊页资产同样只许动态载。
  expect(gw).not.toContain('from "./assets/group_ui.html.txt"');
  expect(gw).toContain('import("./assets/group_ui.html.txt"');
});

test("Batch61.test_gateway_static_graph_budget", () => {
  const graph = staticGraph(join(SRC, "gateway.ts"));
  const bytes = [...graph.values()].reduce((a, b) => a + b, 0);
  // 61 批实测 155 模块 / 4254KB；上限留约 8% 余量防小涨无声回潮，
  // 大涨须先懒加载或在治理文档说明并同步改这里。
  expect(graph.size).toBeLessThanOrEqual(168);
  expect(bytes).toBeLessThanOrEqual(4600 * 1024);
  for (const mod of LAZY) {
    // evidence 仍被 knowledge.ts 静态拉入（agent 链），gateway 懒它
    // 只省 gateway 直接边；其余已懒模块必须真退出静态图。
    if (mod === "evidence") continue;
    expect(graph.has(join(SRC, `${mod}.ts`))).toBe(false);
  }
});
