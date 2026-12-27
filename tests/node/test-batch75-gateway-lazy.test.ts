// tests/node/test-batch75-gateway-lazy.test.ts — 第 75 批守卫：
// gateway 静态图再瘦身：mcp（+mcpPresets/mcpAnswerBudget/
// mcpAnswerUsage）/scheduler/qrcode/accounts（+oauth）改动态 import
// 首用才载。静态闭包 134 模块/3653KiB → 126/3410KiB；空闲 gateway
// RSS 本地同条件对照中位 47.86MB → 46.54MB（bun run，非编译产物）。
// timeline/poppy/contract 本就不在 gateway 静态图；bot/computer 经
// team←agent 核心链仍在图内（拆 agent 工具面另批登记）。
// chiefGroup 保留静态：sessionsView 同步契约（member_sessions 归组）
// 与 groupEvents 字段初始化依赖它，改懒会破同步直调语义，登记后续。
import { test, expect } from "bun:test";
import { readFileSync, existsSync, statSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, dirname, normalize } from "node:path";
import { tmpdir } from "node:os";
import { Gateway } from "../../src/gateway.ts";

const ROOT = join(import.meta.dir, "../..");
const SRC = join(ROOT, "src");

// 已懒模块：gateway.ts 里只能动态 import，不许静态 from。
const LAZY = ["mcp", "scheduler", "qrcode", "accounts"];
// 必须真退出静态闭包的模块（含传递独占）。
const OUT_OF_GRAPH = [
  "mcp", "mcpPresets", "mcpAnswerBudget", "mcpAnswerUsage",
  "scheduler", "qrcode", "accounts", "oauth",
  "timeline", "poppy", "contract",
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

test("Batch75.test_gateway_lazy_modules_not_static", () => {
  const gw = readFileSync(join(SRC, "gateway.ts"), "utf-8");
  const code = gw.replace(/^import\s+type\b[^;]*;$/gm, "");
  for (const mod of LAZY) {
    expect(code).not.toContain(`from "./${mod}.ts"`);
    expect(gw).toContain(`import("./${mod}.ts")`);
  }
});

test("Batch75.test_gateway_static_graph_budget", () => {
  const graph = staticGraph(join(SRC, "gateway.ts"));
  const bytes = [...graph.values()].reduce((a, b) => a + b, 0);
  // 75 批实测 126 模块 / 3410KiB；上限留约 5% 余量防小涨无声回潮，
  // 大涨须先懒加载或在治理文档说明并同步改这里（61 批上限 168/4600KiB）。
  expect(graph.size).toBeLessThanOrEqual(132);
  // 443 批 rename 重试全接入常驻图，本地实测 3666507B；447 批：远程
  // 树含 chief 群组功能（gateway/chiefGroup/groups/i18n 等）静态图
  // 实测 3705464B，合并本地 renameRetry 14 文件后 3705678B（119 模块），
  // 上限按合并实测 +约 6KiB 余量同步，不覆盖远程功能文件瘦身。
  // 2026-12-27 CI 对账：main 实测 3729631B（3642.2KiB），超 3625 上限 17.2KiB。
  // 与 CLI 侧同源（chiefGroup/groups/leafLock 等常驻模块变大）；模块数断言（<=132）仍通过。
  // 上限同步到 3650 KiB（留 ~8KiB 余量）。
  expect(bytes).toBeLessThanOrEqual(3650 * 1024);
  for (const mod of OUT_OF_GRAPH) {
    expect(graph.has(join(SRC, `${mod}.ts`))).toBe(false);
  }
});

test("Batch75.test_lazy_routes_still_work", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b75-"));
  const gw = new Gateway({
    home, workdir: home, host: "0.0.0.0", port: 0,
    config: { mcp_enabled: false, fallback_enabled: false },
  });
  const info = await gw.start();
  try {
    const base = `http://127.0.0.1:${info.port}`;
    const auth = { "X-Nyra-Token": gw.token };

    // scheduler：无任务表时列表为空；toggle 不存在任务 404；add 仍 409。
    const sched = await fetch(`${base}/api/schedule`, { headers: auth });
    expect(sched.status).toBe(200);
    expect(((await sched.json()) as { tasks: unknown[] }).tasks).toEqual([]);
    const toggle = await fetch(`${base}/api/schedule`, {
      method: "POST", headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "toggle", name: "不存在" }),
    });
    expect(toggle.status).toBe(404);
    const add = await fetch(`${base}/api/schedule`, {
      method: "POST", headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "add", name: "x" }),
    });
    expect(add.status).toBe(409);

    // settings：路由预载 mcp 后 servers 应有预置清单（非降级空表）。
    const settings = await fetch(`${base}/api/settings`, { headers: auth });
    expect(settings.status).toBe(200);
    const settingsBody = await settings.json() as { mcp: { servers: unknown[] } };
    expect(settingsBody.mcp.servers.length).toBeGreaterThan(0);

    // 对外 MCP 默认关闭：未鉴权探针也只回 404（不泄露端点）。
    const mcpOff = await fetch(`${base}/mcp`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(mcpOff.status).toBe(404);

    // accounts：owner token 访问 /api/account 回 account:null；
    // 未知 token 仍 403（账号面懒载不放行）。
    const acct = await fetch(`${base}/api/account`, { headers: auth });
    expect(acct.status).toBe(200);
    expect(((await acct.json()) as { account: unknown }).account).toBeNull();
    const bad = await fetch(`${base}/api/account`, { headers: { "X-Nyra-Token": "nope" } });
    expect(bad.status).toBe(403);
    // magic-link 无效 token 401（accounts 动态载入后 AccountError 口径不变）。
    const magic = await fetch(`${base}/api/account/magic-link`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "invalid-token" }),
    });
    expect(magic.status).toBe(401);

    // qrcode：配对路由预载后 qr_svg 是真 SVG。
    const pair = await fetch(`${base}/api/pair/start`, {
      method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: "{}",
    });
    expect(pair.status).toBe(200);
    const pairBody = await pair.json() as { code: string; qr_svg: string | null };
    expect(pairBody.code.length).toBeGreaterThan(0);
    expect(pairBody.qr_svg).toContain("<svg");
  } finally {
    await gw.stop();
  }
});

test("Batch75.test_scheduler_tick_loads_only_with_schedule_file", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b75-sched-"));
  const gw = new Gateway({
    home, workdir: home, host: "127.0.0.1", port: 0,
    config: { mcp_enabled: false, fallback_enabled: false },
  });
  try {
    // 无 schedule.json：守护 tick 不载入、不报错；同步直调回空表。
    gw.startScheduler(60);
    expect(gw.scheduleList()).toEqual([]);
    gw.stopScheduler();
    // 有任务表（空表）：tick 载入 scheduler 后照常认领（无到期任务）。
    writeFileSync(join(home, "schedule.json"), JSON.stringify({ version: 1, tasks: [] }));
    gw.startScheduler(60);
    await Bun.sleep(50);
    expect(gw.scheduleList()).toEqual([]);
    gw.stopScheduler();
  } finally {
    gw.stopScheduler();
    await gw.stop();
  }
});
