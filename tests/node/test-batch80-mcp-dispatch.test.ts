// tests/node/test-batch80-mcp-dispatch.test.ts — 第 80 批子任务 B：
// src/mcp.ts 分派层表驱动 + CLI status 工具清单派生（79 批登记）。
// 此前 tools/call 硬编码 if-else、else 默认落 dispatch_task：
// 新增写工具进定义表却漏分派，会被当 dispatch_task 执行（写工具
// 串话）。本批改 Record<McpServerToolName, handler> 分派表，
// 工具名联合从定义表字面量元组派生，漏分派/多分派 tsc 报错；
// 运行时分派表没有的名字 fail-closed 明确拒绝（与未知工具同一
// -32602 口径），绝不默认落任何写工具。status 清单从
// MCP_SERVER_TOOLS 派生，文案逐字不变。本测试钉死：
// 1) 未知工具拒绝且不落 dispatch（队列不增）；定义表塞无
//    handler 的写工具第 81 批起被冻结挡下（含原型链名
//    toString），假名调用同样拒绝；
//    受限（grant）调用方口径不变；
// 2) 分派表键集与定义集合同步（运行时 + 源码编译期绑定钉子）；
// 3) status 清单派生文案逐字不变（helper 三形态 + CLI 端到端），
//    源码不再有硬编码清单字符串。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MCP_SERVER_TOOLS,
  NyraMcpServer,
  handleMcpServer,
  mcpServerStatusToolsText,
} from "../../src/mcp.ts";
import { saveConfig } from "../../src/config.ts";
import { countQueuedTasks } from "../../src/tasks.ts";

const ROOT = join(import.meta.dir, "../..");

const allowRunner = {
  async chat(): Promise<Record<string, unknown>> {
    return { choices: [{ message: { content: JSON.stringify({ decision: "allow", reason: "测试放行" }) } }] };
  },
};

function makeServer(home: string): NyraMcpServer {
  return new NyraMcpServer({
    home,
    config: { mcp_server: { enabled: true, allow_writes: true }, reviewer: { enabled: true } },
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

test("Batch80.test_unknown_tool_rejected_never_dispatches", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b80-mcp-"));
  const server = makeServer(home);
  expect(countQueuedTasks(home)).toBe(0);

  // 未知工具名（带 dispatch_task 形态的参数）：-32602 明确拒绝，
  // 不落 dispatch_task、队列不增。
  const unknown = await callTool(server, "purge_memory", { task: "把这条当任务派发" });
  expectProtocolError(unknown, -32602, "未知工具：purge_memory");
  expect(countQueuedTasks(home)).toBe(0);

  // 定义表塞无 handler 的写工具（模拟将来新增工具漏分派、或
  // 运行时篡改）：第 81 批起定义表深冻结，push 直接抛错塞不
  // 进去；假名（含原型链名 toString/constructor）调用仍同一
  // 口径拒绝，绝不默认落 dispatch_task。第 82 批起导出类型
  // readonly，篡改尝试须强转可变视图才写得出来（编译期先拦）。
  for (const fakeName of ["purge_memory", "toString", "constructor"]) {
    expect(() => (MCP_SERVER_TOOLS as unknown as Array<Record<string, unknown>>).push({
      name: fakeName,
      description: "x",
      inputSchema: { type: "object", properties: {} },
      write: true,
      action: "mcp_server_dispatch_task",
    })).toThrow();
    const body = await callTool(server, fakeName, { task: "把这条当任务派发" });
    expectProtocolError(body, -32602, `未知工具：${fakeName}`);
    expect(countQueuedTasks(home)).toBe(0);
  }
  expect(MCP_SERVER_TOOLS.map((t) => t.name)).toEqual([
    "search_memory", "query_evidence", "answer_question",
    "add_memory", "forget_session", "dispatch_task",
  ]);

  // 受限（grant）调用方口径不变：写工具与未知工具同一模板拒绝。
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

test("Batch80.test_dispatch_table_in_sync_with_defs", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b80-mcp-"));
  const server = makeServer(home);
  const table = (server as unknown as {
    toolDispatchTable(): Record<string, unknown>;
  }).toolDispatchTable();
  // 分派表键集与定义集合逐项同序相等，每个 handler 都是函数。
  expect(Object.keys(table)).toEqual(MCP_SERVER_TOOLS.map((t) => t.name));
  for (const handler of Object.values(table)) expect(typeof handler).toBe("function");

  // 编译期绑定源码钉子：工具名联合从定义表派生、分派表按
  // Record<McpServerToolName, …> 写（漏分派/多分派 tsc 报错）、
  // 运行时 hasOwn fail-closed，且旧的 else 默认落 dispatch 已删。
  const src = readFileSync(join(ROOT, "src/mcp.ts"), "utf-8");
  expect(src).toContain('export type McpServerToolName = (typeof MCP_SERVER_TOOL_DEFS)[number]["name"];');
  expect(src).toContain("private toolDispatchTable(): Record<McpServerToolName, McpToolHandler> {");
  expect(src).toContain("Object.hasOwn(dispatchTable, name)");
  expect(src).not.toContain("} else {\n            const out = await this.doDispatchTask");
  expect(src).not.toContain('if (name === "search_memory")');
});

test("Batch80.test_status_tool_list_derived_text_unchanged", async () => {
  // helper 三形态与此前硬编码文案逐字一致。
  expect(mcpServerStatusToolsText({ enabled: true, allow_writes: true }))
    .toBe("search_memory、query_evidence、answer_question、add_memory、forget_session、dispatch_task");
  expect(mcpServerStatusToolsText({ enabled: true, allow_writes: false }))
    .toBe("search_memory、query_evidence、answer_question（只读）");
  expect(mcpServerStatusToolsText({ enabled: false, allow_writes: true }))
    .toBe("（服务未开启）");
  expect(mcpServerStatusToolsText({ enabled: false, allow_writes: false }))
    .toBe("（服务未开启）");
  // 派生而非硬编码：清单等于定义表/只读集现算的结果。
  expect(mcpServerStatusToolsText({ enabled: true, allow_writes: true }))
    .toBe(MCP_SERVER_TOOLS.map((t) => t.name).join("、"));
  expect(mcpServerStatusToolsText({ enabled: true, allow_writes: false }))
    .toBe(MCP_SERVER_TOOLS.filter((t) => !t.write).map((t) => t.name).join("、") + "（只读）");

  // 源码不再有硬编码清单字符串，CLI 行走派生 helper。
  const src = readFileSync(join(ROOT, "src/mcp.ts"), "utf-8");
  expect(src).not.toContain('"search_memory、query_evidence、answer_question、add_memory、forget_session、dispatch_task"');
  expect(src).not.toContain('"search_memory、query_evidence、answer_question（只读）"');
  expect(src).toContain("process.stdout.write(`工具：${mcpServerStatusToolsText(cfg)}\\n`);");

  // CLI 端到端：只读/可写/未开启三形态的「工具：」行逐字不变。
  const captureStatus = async (cfg: { enabled: boolean; allow_writes: boolean }): Promise<string> => {
    const home = mkdtempSync(join(tmpdir(), "nyra-b80-status-"));
    saveConfig(home, { mcp_server: cfg });
    const chunks: string[] = [];
    const orig = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: unknown) => { chunks.push(String(chunk)); return true; }) as typeof process.stdout.write;
    try {
      expect(await handleMcpServer(["server", "status"], home)).toBe(0);
    } finally {
      process.stdout.write = orig;
    }
    const line = chunks.join("").split("\n").find((l) => l.startsWith("工具："));
    expect(line).toBeDefined();
    return line as string;
  };
  expect(await captureStatus({ enabled: true, allow_writes: true }))
    .toBe("工具：search_memory、query_evidence、answer_question、add_memory、forget_session、dispatch_task");
  expect(await captureStatus({ enabled: true, allow_writes: false }))
    .toBe("工具：search_memory、query_evidence、answer_question（只读）");
  expect(await captureStatus({ enabled: false, allow_writes: false }))
    .toBe("工具：（服务未开启）");
});
