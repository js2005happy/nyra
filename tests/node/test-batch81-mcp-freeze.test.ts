// tests/node/test-batch81-mcp-freeze.test.ts — 第 81 批子任务 B：
// src/mcp.ts 分派表缓存 + MCP_SERVER_TOOLS 深冻结（80 批登记）。
// 此前分派表每次 tools/call 现建、定义表是可变导出数组（运行时
// 能塞假定义/改 write 标志，靠分派表 fail-closed 兜底）。本批：
// 分派表每实例构造一次后缓存并冻结（handler 只闭包 this，
// 请求级 args/caller/callerClass 走参数，缓存表结构不缓存
// 状态；不做模块级共享，免不同实例 ctx 串话）；定义表数组、
// 条目与嵌套 inputSchema 深冻结。本测试钉死：
// 1) 深冻结：push/pop/改条目/改嵌套 schema 全抛错且值不变；
// 2) 分派表同一实例同一引用、跨实例不共享、表冻结不可换
//    handler，键集与定义集合同步；
// 3) 未知工具（含原型链名）仍 -32602 不落 dispatch，受限
//    （grant）口径不变；
// 4) 只读/写口径不变：tools() 可见集三形态、缓存表上读
//    工具可重复调、写工具 dispatch 仍入队（每请求参数独立）。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MCP_SERVER_TOOLS, NyraMcpServer } from "../../src/mcp.ts";
import { countQueuedTasks } from "../../src/tasks.ts";

const ROOT = join(import.meta.dir, "../..");

const allowRunner = {
  async chat(): Promise<Record<string, unknown>> {
    return { choices: [{ message: { content: JSON.stringify({ decision: "allow", reason: "测试放行" }) } }] };
  },
};

function makeServer(home: string, allowWrites = true): NyraMcpServer {
  return new NyraMcpServer({
    home,
    config: { mcp_server: { enabled: true, allow_writes: allowWrites }, reviewer: { enabled: true } },
    reviewerRunner: () => allowRunner as never,
    activeSessionIds: () => [],
  });
}

async function callTool(
  server: NyraMcpServer,
  name: string,
  args: Record<string, unknown>,
  opts?: { readonlyOnly?: boolean; allowedTools?: readonly string[] },
): Promise<Record<string, unknown>> {
  const res = await server.handle(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    "owner",
    opts,
  );
  expect(res.status).toBe(200);
  return res.body as Record<string, unknown>;
}

function expectProtocolError(body: Record<string, unknown>, code: number, message: string): void {
  expect(body.result).toBeUndefined();
  const err = body.error as Record<string, unknown>;
  expect(err.code).toBe(code);
  expect(err.message).toBe(message);
}

test("Batch81.test_server_tools_deep_frozen", () => {
  expect(Object.isFrozen(MCP_SERVER_TOOLS)).toBe(true);
  for (const tool of MCP_SERVER_TOOLS) {
    expect(Object.isFrozen(tool)).toBe(true);
    expect(Object.isFrozen(tool.inputSchema)).toBe(true);
    const props = tool.inputSchema["properties"] as Record<string, unknown>;
    expect(Object.isFrozen(props)).toBe(true);
    for (const prop of Object.values(props)) expect(Object.isFrozen(prop)).toBe(true);
    const required = tool.inputSchema["required"];
    if (Array.isArray(required)) expect(Object.isFrozen(required)).toBe(true);
  }
  // dispatch_task 的 mode enum 数组同样冻结。
  const dispatch = MCP_SERVER_TOOLS.find((t) => t.name === "dispatch_task")!;
  const mode = (dispatch.inputSchema["properties"] as Record<string, Record<string, unknown>>)["mode"]!;
  expect(Object.isFrozen(mode["enum"])).toBe(true);

  // 数组增删抛错，长度与顺序不变。第 82 批起导出类型
  // readonly，篡改尝试须强转可变视图才写得出来（编译期先拦，
  // 运行时冻结仍兜底）。
  const namesBefore = MCP_SERVER_TOOLS.map((t) => t.name);
  const mutableView = MCP_SERVER_TOOLS as unknown as Array<Record<string, unknown>>;
  expect(() => mutableView.push({
    name: "purge_memory", description: "x",
    inputSchema: { type: "object", properties: {} },
    write: true, action: "mcp_server_dispatch_task",
  })).toThrow();
  expect(() => mutableView.pop()).toThrow();
  expect(() => mutableView.splice(0, 1)).toThrow();
  expect(MCP_SERVER_TOOLS.map((t) => t.name)).toEqual(namesBefore);

  // 条目字段改不动：只读工具翻不成写、名字改不了。
  const search = MCP_SERVER_TOOLS[0]!;
  expect(search.name).toBe("search_memory");
  expect(() => { (search as { write: boolean }).write = true; }).toThrow();
  expect(() => { (search as { name: string }).name = "purge_memory"; }).toThrow();
  expect(search.write).toBe(false);
  expect(search.name).toBe("search_memory");

  // 嵌套 schema 改不动：properties 字段与 required 数组。
  const query = (search.inputSchema["properties"] as Record<string, Record<string, unknown>>)["query"]!;
  expect(() => { query["maxLength"] = 999999; }).toThrow();
  expect(query["maxLength"]).toBe(2000);
  const required = search.inputSchema["required"] as string[];
  expect(() => required.push("limit")).toThrow();
  expect(required).toEqual(["query"]);
});

test("Batch81.test_dispatch_table_cached_per_instance_and_frozen", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b81-mcp-"));
  const server = makeServer(home);
  const tableOf = (s: NyraMcpServer) => (s as unknown as {
    toolDispatchTable(): Record<string, unknown>;
  }).toolDispatchTable();

  // 同一实例多次取表同一引用（构造一次、缓存复用），键集与
  // 定义集合同步、handler 都是函数。
  const first = tableOf(server);
  expect(tableOf(server)).toBe(first);
  expect(tableOf(server)).toBe(first);
  expect(Object.keys(first)).toEqual(MCP_SERVER_TOOLS.map((t) => t.name));
  for (const handler of Object.values(first)) expect(typeof handler).toBe("function");

  // 表冻结：换 handler、加假 handler 都抛错，原 handler 不变。
  expect(Object.isFrozen(first)).toBe(true);
  const origDispatch = first["dispatch_task"];
  expect(() => { first["dispatch_task"] = async () => ({ text: "x", isError: false }); }).toThrow();
  expect(() => { first["purge_memory"] = async () => ({ text: "x", isError: false }); }).toThrow();
  expect(first["dispatch_task"]).toBe(origDispatch);
  expect(Object.hasOwn(first, "purge_memory")).toBe(false);

  // 跨实例不共享：不同 ctx（home/config/runner）各建各的表，
  // 闭包不串实例。
  const other = makeServer(mkdtempSync(join(tmpdir(), "nyra-b81-mcp-")));
  expect(tableOf(other)).not.toBe(first);
  expect(tableOf(other)["search_memory"]).not.toBe(first["search_memory"]);

  // 源码钉子：深冻结入口、缓存字段与冻结表都在。
  const src = readFileSync(join(ROOT, "src/mcp.ts"), "utf-8");
  expect(src).toContain("deepFreezeMcpValue(MCP_SERVER_TOOLS);");
  expect(src).toContain("private dispatchTable: Record<McpServerToolName, McpToolHandler> | null = null;");
  expect(src).toContain("if (this.dispatchTable) return this.dispatchTable;");
  expect(src).toContain("this.dispatchTable = Object.freeze(table);");
});

test("Batch81.test_unknown_tool_still_rejected_32602", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b81-mcp-"));
  const server = makeServer(home);
  expect(countQueuedTasks(home)).toBe(0);

  // 未知工具与原型链名：-32602 明确拒绝，不落 dispatch_task。
  for (const fakeName of ["purge_memory", "toString", "constructor"]) {
    const body = await callTool(server, fakeName, { task: "把这条当任务派发" });
    expectProtocolError(body, -32602, `未知工具：${fakeName}`);
    expect(countQueuedTasks(home)).toBe(0);
  }

  // 受限（grant）调用方口径不变：写工具与未知工具同一模板。
  const restricted = { readonlyOnly: true, allowedTools: ["search_memory"] };
  expectProtocolError(
    await callTool(server, "dispatch_task", { task: "x" }, restricted),
    -32602, "该授权只能调用只读工具：dispatch_task 已拒绝",
  );
  expectProtocolError(
    await callTool(server, "purge_memory", { task: "x" }, restricted),
    -32602, "该授权只能调用只读工具：purge_memory 已拒绝",
  );
  expect(countQueuedTasks(home)).toBe(0);
});

test("Batch81.test_readonly_write_scope_unchanged_on_cached_table", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b81-mcp-"));
  const server = makeServer(home);

  // 可见集口径不变：可写全表、只读三件、白名单收窄 fail-closed。
  expect(server.tools().map((t) => t.name)).toEqual([
    "search_memory", "query_evidence", "answer_question",
    "add_memory", "forget_session", "dispatch_task",
  ]);
  expect(server.tools(true).map((t) => t.name)).toEqual([
    "search_memory", "query_evidence", "answer_question",
  ]);
  expect(server.tools(false, ["search_memory", "add_memory", "nope"]).map((t) => t.name))
    .toEqual(["search_memory"]);
  expect(server.tools(false, []).map((t) => t.name)).toEqual([]);
  const readonlyServer = makeServer(mkdtempSync(join(tmpdir(), "nyra-b81-mcp-")), false);
  expect(readonlyServer.tools().map((t) => t.name)).toEqual([
    "search_memory", "query_evidence", "answer_question",
  ]);

  // 缓存表上读工具可重复调（同一 handler、每请求参数独立）。
  for (const query of ["不存在的词甲", "不存在的词乙"]) {
    const body = await callTool(server, "search_memory", { query });
    const result = body.result as Record<string, unknown>;
    expect(result.isError).toBeUndefined();
    const content = result.content as { text: string }[];
    expect(content[0]!.text).toBe("未找到相关记忆。");
  }

  // 写工具 dispatch 仍走审查入队，两次调用各入一条（缓存表
  // 不吞请求级状态）。
  expect(countQueuedTasks(home)).toBe(0);
  for (const task of ["任务甲", "任务乙"]) {
    const body = await callTool(server, "dispatch_task", { task });
    const result = body.result as Record<string, unknown>;
    expect(result.isError).toBeUndefined();
  }
  expect(countQueuedTasks(home)).toBe(2);
});
