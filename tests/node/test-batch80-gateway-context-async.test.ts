// tests/node/test-batch80-gateway-context-async.test.ts — 第 80 批子任务 C 守卫。
//
// 79 批登记：gateway sessionView 同步取 contextUsage。调用链评估：
// 生产调用方只有 gateway.ts 两处——HTTP GET /api/sessions/:id
// （handle 本就是 async）与 streamEvents 200ms 轮询（只用
// events/next/status/error）；hitl/chiefGroup/groups/team/voice
// 同步契约不经此处。落地形态：新增 sessionViewAsync（context 走
// contextUsageAsync，技能渲染走 async 执行器）供 HTTP 路由；
// streamEvents 改走 sessionRunSlice 事件切片，不再每轮同步渲染
// 技能；同步 sessionView 登记 @deprecated 保留（签名被既有同步
// 调用方与测试钉住，硬改 async 破其契约），context 仍走同步版、
// 失败照旧抛出。async 版 fail-soft 明示：context 取数失败记
// null（与无 live agent 同形），其余字段照常，不拖垮会话视图。
// 守卫锁：字段/顺序逐项等价、fail-soft、同步旧口径、生产调用
// 形态（同步 contextUsage 只剩 deprecated 包装一处）。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "../../src/agent.ts";
import { Gateway } from "../../src/gateway.ts";

const root = join(import.meta.dir, "..", "..");
const count = (src: string, re: RegExp) => src.match(re)?.length ?? 0;

class FakeProvider {
  name = "fake"; model = "fake-1"; baseUrl = "https://fake.invalid";
  hasCredentials() { return true; }
  redact(t: string) { return t; }
  async listModels() { return ["fake-1"]; }
  async chat(): Promise<Record<string, unknown>> {
    return { choices: [{ message: { content: "ok", tool_calls: [] } }] };
  }
}

function setup() {
  const home = mkdtempSync(join(tmpdir(), "nyra-b80-home-"));
  const workdir = mkdtempSync(join(tmpdir(), "nyra-b80-wd-"));
  const gw = new Gateway({ home, workdir, host: "127.0.0.1", port: 0, config: {} });
  const agent = new Agent(new FakeProvider() as never, { workdir, home, mode: "auto", skillsDirs: [] });
  agent.messages = [
    { role: "user", content: "你好世界" },
    { role: "tool", content: "工具结果", tool_call_id: "c1" },
  ];
  const run = gw.getRun("s-ctx");
  run.agent = agent;
  gw.record(run, "tick", { i: 0 });
  gw.record(run, "tick", { i: 1 });
  return { home, workdir, gw, agent, run };
}

test("生产调用形态：HTTP 走 async、轮询走切片、同步取数只剩兼容包装", () => {
  const gw = readFileSync(join(root, "src/gateway.ts"), "utf8");
  expect(gw).toContain("await this.sessionViewAsync(sid, since)");
  expect(gw).toContain("await run.agent.contextUsageAsync()");
  expect(gw).toContain("const slice = this.sessionRunSlice(sid, cursor)");
  expect(gw).toContain("@deprecated 第 80 批");
  // 同步 contextUsage() 在 gateway 只剩 deprecated 包装一处；
  // 生产代码不再有 this.sessionView( 同步调用。
  expect(count(gw, /\.contextUsage\(\)/g)).toBe(1);
  expect(count(gw, /this\.sessionView\(/g)).toBe(0);
});

test("sessionViewAsync 与同步版字段/顺序/取值逐项等价", async () => {
  const { gw, agent } = setup();
  const syncView = gw.sessionView("s-ctx");
  const asyncView = await gw.sessionViewAsync("s-ctx");
  expect(Object.keys(asyncView)).toEqual(Object.keys(syncView));
  expect(asyncView).toEqual(syncView);
  const context = asyncView["context"] as Record<string, unknown>;
  expect(context).not.toBeNull();
  expect(context["totalChars"]).toBe(agent.contextUsage().totalChars);
  expect(context["totalChars"]).toBe((await agent.contextUsageAsync()).totalChars);
  // since 切片口径不变。
  const tail = await gw.sessionViewAsync("s-ctx", 1);
  expect(tail["next"]).toBe(2);
  expect((tail["events"] as unknown[]).length).toBe(1);
  expect(tail["events"]).toEqual(gw.sessionView("s-ctx", 1)["events"]);
});

test("无 live agent：async 版 context 为 null、其余字段与同步版一致", async () => {
  const { gw } = setup();
  const asyncView = await gw.sessionViewAsync("no-such-session");
  expect(asyncView["context"]).toBeNull();
  expect(asyncView).toEqual(gw.sessionView("no-such-session"));
});

test("fail-soft：contextUsageAsync 失败只降 context，不拖垮会话视图", async () => {
  const { gw, agent } = setup();
  agent.contextUsageAsync = async () => { throw new Error("渲染失败"); };
  const view = await gw.sessionViewAsync("s-ctx");
  expect(view["context"]).toBeNull();
  expect(view["id"]).toBe("s-ctx");
  expect(view["status"]).toBe("idle");
  expect((view["messages"] as unknown[]).length).toBe(2);
  expect(view["next"]).toBe(2);
  expect(view["auto_compact_count"]).toBe(0);
});

test("同步版旧口径不变：contextUsage 失败照旧抛出", () => {
  const { gw, agent } = setup();
  agent.contextUsage = () => { throw new Error("渲染失败"); };
  expect(() => gw.sessionView("s-ctx")).toThrow("渲染失败");
});

test("HTTP GET /api/sessions/:id 返回 await 后的完整视图", async () => {
  const { gw, agent } = setup();
  const info = await gw.start();
  try {
    const res = await fetch(`http://127.0.0.1:${info.port}/api/sessions/s-ctx`, {
      headers: { "X-Nyra-Token": gw.token },
    });
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(Object.keys(gw.sessionView("s-ctx")));
    const context = body["context"] as Record<string, unknown>;
    expect(context).not.toBeNull();
    expect(context["totalChars"]).toBe(agent.contextUsage().totalChars);
    expect(body["next"]).toBe(2);
  } finally {
    await gw.stop();
  }
});
