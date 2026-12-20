// tests/node/test-batch137-sdk-acp-mcp.test.ts — 第 137 批：
// MCP resources/prompts + ACP session/list/plan 更新（假对端守卫）。
import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NyraMcpServer } from "../../src/mcp.ts";
import { AcpServer, acpInitializeResponse, createAcpEventMapper } from "../../src/acp.ts";

function makeMcp(): NyraMcpServer {
  const home = mkdtempSync(join(tmpdir(), "nyra-b137-"));
  return new NyraMcpServer({
    home,
    config: { mcp_server: { enabled: true, allow_writes: false } },
    reviewerRunner: () => null,
    activeSessionIds: () => [],
  });
}

async function rpc(server: NyraMcpServer, method: string, params: Record<string, unknown> = {}, opts?: { readonlyOnly?: boolean }) {
  const res = await server.handle({ jsonrpc: "2.0", id: 1, method, params }, "owner", opts);
  return res.body as Record<string, unknown>;
}

test("capabilities 声明 resources/prompts（discover 与 initialize 一致）", async () => {
  const s = makeMcp();
  for (const method of ["server/discover", "initialize"]) {
    const body = await rpc(s, method);
    const caps = (body.result as Record<string, unknown>).capabilities as Record<string, unknown>;
    expect(caps.tools).toBeDefined();
    expect(caps.resources).toBeDefined();
    expect(caps.prompts).toBeDefined();
  }
});

test("resources/list + read 状态/工具清单；未知 uri -32002", async () => {
  const s = makeMcp();
  const list = await rpc(s, "resources/list");
  const resources = (list.result as Record<string, unknown>).resources as { uri: string }[];
  expect(resources.map((r) => r.uri)).toEqual(["nyra://server/status", "nyra://server/tools"]);
  const read = await rpc(s, "resources/read", { uri: "nyra://server/status" });
  const contents = (read.result as Record<string, unknown>).contents as { text: string }[];
  const status = JSON.parse(contents[0]!.text) as Record<string, unknown>;
  expect(status.name).toBe("Nyra");
  expect(status.allowWrites).toBe(false);
  const bad = await rpc(s, "resources/read", { uri: "nyra://memory/all" });
  expect((bad.error as Record<string, unknown>).code).toBe(-32002);
  const tpl = await rpc(s, "resources/templates/list");
  expect((tpl.result as Record<string, unknown>).resourceTemplates).toEqual([]);
});

test("prompts/list + get 模板；缺参/未知模板 -32602", async () => {
  const s = makeMcp();
  const list = await rpc(s, "prompts/list");
  const prompts = (list.result as Record<string, unknown>).prompts as { name: string }[];
  expect(prompts.map((p) => p.name)).toEqual(["ask_nyra", "search_memory"]);
  const got = await rpc(s, "prompts/get", { name: "ask_nyra", arguments: { question: "今天天气" } });
  const messages = (got.result as Record<string, unknown>).messages as { content: { text: string } }[];
  expect(messages[0]!.content.text).toContain("answer_question");
  expect(messages[0]!.content.text).toContain("今天天气");
  const missing = await rpc(s, "prompts/get", { name: "ask_nyra", arguments: {} });
  expect((missing.error as Record<string, unknown>).code).toBe(-32602);
  const unknown = await rpc(s, "prompts/get", { name: "nope", arguments: {} });
  expect((unknown.error as Record<string, unknown>).code).toBe(-32602);
});

test("grant 受限调用方 resources/prompts 一律拒绝", async () => {
  const s = makeMcp();
  for (const method of ["resources/list", "prompts/list"]) {
    const body = await rpc(s, method, {}, { readonlyOnly: true });
    expect((body.error as Record<string, unknown>).code).toBe(-32602);
  }
});

test("ACP session/list 列内存会话 + cwd 过滤；能力声明含 list", async () => {
  const caps = (acpInitializeResponse(1).agentCapabilities as Record<string, unknown>).sessionCapabilities as Record<string, unknown>;
  expect(caps.list).toBeDefined();
  expect(caps.close).toBeDefined();
  const home = mkdtempSync(join(tmpdir(), "nyra-b137-acp-"));
  const lines: string[] = [];
  const server = new AcpServer(home, { emit: (l) => lines.push(l), deps: {} });
  const send = (msg: unknown) => server.handleLine(JSON.stringify(msg));
  await send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } });
  await send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: home, mcpServers: [] } });
  await send({ jsonrpc: "2.0", id: 3, method: "session/list", params: {} });
  await send({ jsonrpc: "2.0", id: 4, method: "session/list", params: { cwd: "/nonexistent-xyz" } });
  const msgs = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  const list = msgs.find((m) => m.id === 3)!.result as Record<string, unknown>;
  const sessions = list.sessions as { sessionId: string; cwd: string }[];
  expect(sessions.length).toBe(1);
  expect(sessions[0]!.cwd).toBe(home);
  const filtered = msgs.find((m) => m.id === 4)!.result as Record<string, unknown>;
  expect(filtered.sessions).toEqual([]);
});

test("ACP plan 工具调用发 plan 更新（pending，不编造进度）", () => {
  const updates: Record<string, unknown>[] = [];
  const mapper = createAcpEventMapper({ sessionId: "s1", sink: (p) => updates.push(p.update as Record<string, unknown>) });
  mapper.onEvent("tool_start", { id: "c1", name: "plan", arguments: JSON.stringify({ title: "t", steps: ["甲", "乙"] }) });
  const plan = updates.find((u) => u.sessionUpdate === "plan")!;
  expect(plan.entries).toEqual([
    { content: "甲", priority: "medium", status: "pending" },
    { content: "乙", priority: "medium", status: "pending" },
  ]);
  // 非 plan 工具不发 plan 更新
  const before = updates.length;
  mapper.onEvent("tool_start", { id: "c2", name: "read_file", arguments: "{}" });
  expect(updates.slice(before).some((u) => u.sessionUpdate === "plan")).toBe(false);
});
