// tests/node/test-batch82-mcp-readonly.test.ts — 第 82 批子任务 B：
// mcp 导出类型 readonly（81 批登记关闭）。81 批把 MCP_SERVER_TOOLS
// 运行时深冻结，但导出类型仍是可变 McpServerToolDef[]、条目字段
// 可写，消费方 push/改 write 标志 tsc 不拦、运行时才抛错。本批
// 类型形态改 readonly：数组 readonly McpServerToolDef[]、条目
// name/write/action/description 字段 readonly、inputSchema
// 顶层 readonly（第 83 批起嵌套结构类型一并 readonly，见
// test-batch83-mcp-nested-readonly）；NyraMcpServer.tools()
// 返回类型同步 readonly。消费方（agentContract / peerCard 只读
// map、gateway 只持 NyraMcpServer 类型）零适配，运行时值/文案/
// 工具清单逐字不变。本测试三层：
// 1) 运行时值逐字钉死（工具名/顺序/write/action + 全表 JSON
//    哈希与 79 批同一口径）+ 深冻结仍在 + tools() 可见集不变；
// 2) 源码形态钉死（readonly 形态在位、可变形态不再出现）；
// 3) tsc 变异实证：抽 mcp.ts 工具定义块原样配叶模块拷贝，
//    消费方篡改写法（push/改字段/改 schema 顶层键/把 readonly
//    数组赋给可变变量）必须 tsc 报错，只读消费（map/filter/
//    find/赋给 readonly 变量）必须过；把导出行退回可变形态后
//    push 写法必须放行（证明拦截来自 readonly 而非别的原因）。
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MCP_SERVER_TOOLS, NyraMcpServer } from "../../src/mcp.ts";

const ROOT = join(import.meta.dir, "../..");

test("Batch82.test_server_tools_bytes_and_freeze_unchanged", () => {
  expect(MCP_SERVER_TOOLS.map((t) => [t.name, t.write, t.action])).toEqual([
    ["search_memory", false, null],
    ["query_evidence", false, null],
    ["answer_question", false, null],
    ["add_memory", true, "mcp_server_add_memory"],
    ["forget_session", true, "mcp_server_forget_session"],
    ["dispatch_task", true, "mcp_server_dispatch_task"],
  ]);
  // 全表 JSON 哈希与 batch79 同一钉子：只改类型形态，字节不变。
  const digest = createHash("sha256").update(JSON.stringify(MCP_SERVER_TOOLS)).digest("hex");
  expect(digest).toBe("248fa51e33bede986c5090ab171ae8d6595a5006da7748ed4dbb6c0faf658430");
  // 81 批深冻结仍在：数组、条目、inputSchema 一并冻结。
  expect(Object.isFrozen(MCP_SERVER_TOOLS)).toBe(true);
  for (const tool of MCP_SERVER_TOOLS) {
    expect(Object.isFrozen(tool)).toBe(true);
    expect(Object.isFrozen(tool.inputSchema)).toBe(true);
  }
  // tools() 可见集口径不变（返回 filter 新数组，条目共享冻结）。
  const home = mkdtempSync(join(tmpdir(), "nyra-b82-mcp-"));
  try {
    const server = new NyraMcpServer({ config: {}, home });
    expect(server.tools().map((t) => t.name)).toEqual([
      "search_memory", "query_evidence", "answer_question",
    ]);
    expect(server.tools(true).map((t) => t.name)).toEqual([
      "search_memory", "query_evidence", "answer_question",
    ]);
    const writable = new NyraMcpServer({
      config: { mcp_server: { enabled: true, allow_writes: true } }, home,
    });
    expect(writable.tools().map((t) => t.name)).toEqual(MCP_SERVER_TOOLS.map((t) => t.name));
    // tools() 返回的是自己的 filter 副本：改副本不影响定义表。
    const copy = [...server.tools()];
    copy.pop();
    expect(server.tools().length).toBe(3);
    expect(MCP_SERVER_TOOLS.length).toBe(6);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch82.test_readonly_type_shape_pinned", () => {
  const mcpSrc = readFileSync(join(ROOT, "src/mcp.ts"), "utf-8");
  // 条目字段 readonly（基类 + 只读/写判别联合两支）。
  expect(mcpSrc).toContain(
    "interface McpServerToolDefBase {\n  readonly description: string;\n  readonly inputSchema: McpServerInputSchema;\n}",
  );
  expect(mcpSrc).toContain(
    "export interface McpServerReadToolDef extends McpServerToolDefBase {\n  readonly name: McpReadTool;\n  readonly write: false;\n  readonly action: null;\n}",
  );
  expect(mcpSrc).toContain(
    "export interface McpServerWriteToolDef extends McpServerToolDefBase {\n  readonly name: string;\n  readonly write: true;",
  );
  expect(mcpSrc).toContain("  readonly action: McpServerWriteAction;\n}");
  // 导出数组与 tools() 返回 readonly 形态。
  expect(mcpSrc).toContain(
    "export const MCP_SERVER_TOOLS: readonly McpServerToolDef[] = [...MCP_SERVER_TOOL_DEFS];",
  );
  expect(mcpSrc).toContain(
    "tools(readonlyOnly = false, allowedTools?: readonly string[] | null): readonly McpServerToolDef[] {",
  );
  // 可变形态不再出现（防悄悄退回；字段级只查定义块内，
  // 文件别处同名字段与本批无关）。
  expect(mcpSrc).not.toContain("export const MCP_SERVER_TOOLS: McpServerToolDef[]");
  expect(mcpSrc).not.toContain("): McpServerToolDef[] {");
  const defBlock = mcpSrc.slice(
    mcpSrc.indexOf("interface McpServerToolDefBase"),
    mcpSrc.indexOf("export type McpServerToolDef ="),
  );
  expect(defBlock).not.toMatch(/^ {2}(?:name|write|action|description|inputSchema):/m);
});

test("Batch82.test_tsc_readonly_mutations_all_fail", () => {
  const mcpSrc = readFileSync(join(ROOT, "src/mcp.ts"), "utf-8");
  const leafSrc = readFileSync(join(ROOT, "src/mcpReadTools.ts"), "utf-8");
  // 与 batch79 同法抽工具定义块（写动作类型 → 导出行），只依赖
  // 叶模块，可独立 tsc 变异；消费方写法附在块后。
  const startMarker = "export type McpServerWriteAction";
  const endMarker = "export const MCP_SERVER_TOOLS: readonly McpServerToolDef[] = [...MCP_SERVER_TOOL_DEFS];";
  const start = mcpSrc.indexOf(startMarker);
  const end = mcpSrc.indexOf(endMarker);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  const block = mcpSrc.slice(start, end + endMarker.length);

  const tscJs = join(ROOT, "node_modules/typescript/bin/tsc");
  const dir = mkdtempSync(join(tmpdir(), "nyra-b82-tsc-"));
  const runTsc = (blk: string, consumer: string): { status: number | null; out: string } => {
    writeFileSync(join(dir, "mcpReadTools.ts"), leafSrc);
    writeFileSync(
      join(dir, "main.ts"),
      'import { MCP_READ_TOOLS, type McpReadTool } from "./mcpReadTools.ts";\n' + blk + "\n" + consumer + "\n",
    );
    const r = spawnSync(process.execPath, [
      tscJs, "--ignoreConfig", "--noEmit", "--strict",
      "--target", "ES2022", "--module", "ESNext",
      "--moduleResolution", "bundler", "--allowImportingTsExtensions",
      join(dir, "main.ts"),
    ], { encoding: "utf-8", timeout: 60_000 });
    return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
  };

  try {
    // 只读消费必须过：map/filter/find/赋给 readonly 变量/读字段。
    const readonlyConsumer = [
      "const names: string[] = MCP_SERVER_TOOLS.map((t) => t.name);",
      "const reads: readonly McpServerToolDef[] = MCP_SERVER_TOOLS.filter((t) => !t.write);",
      "const all: readonly McpServerToolDef[] = MCP_SERVER_TOOLS;",
      "const first = MCP_SERVER_TOOLS.find((t) => t.name === \"search_memory\");",
      "const desc: string | undefined = first?.description;",
      "const schema: Readonly<Record<string, unknown>> | undefined = first?.inputSchema;",
      "void names; void reads; void all; void desc; void schema;",
    ].join("\n");
    expect(runTsc(block, readonlyConsumer).status).toBe(0);

    // 篡改写法必须逐个被 tsc 拦下。
    const negatives: Array<{ name: string; consumer: string; err: string }> = [
      {
        name: "push-fake-tool",
        consumer: "MCP_SERVER_TOOLS.push(MCP_SERVER_TOOLS[0]!);",
        err: "push",
      },
      {
        name: "pop-tool",
        consumer: "MCP_SERVER_TOOLS.pop();",
        err: "pop",
      },
      {
        name: "flip-write-flag",
        consumer: "MCP_SERVER_TOOLS[0]!.write = true;",
        err: "read-only",
      },
      {
        name: "rename-tool",
        consumer: "MCP_SERVER_TOOLS[0]!.name = \"purge_memory\";",
        err: "read-only",
      },
      {
        name: "rewrite-description",
        consumer: "MCP_SERVER_TOOLS[0]!.description = \"x\";",
        err: "read-only",
      },
      {
        name: "replace-input-schema",
        consumer: "MCP_SERVER_TOOLS[0]!.inputSchema = {};",
        err: "read-only",
      },
      {
        name: "mutate-schema-top-key",
        consumer: "MCP_SERVER_TOOLS[0]!.inputSchema[\"type\"] = \"array\";",
        err: "read-only",
      },
      {
        name: "assign-to-mutable-array",
        consumer: "const mutable: McpServerToolDef[] = MCP_SERVER_TOOLS;\nvoid mutable;",
        err: "readonly",
      },
    ];
    for (const m of negatives) {
      const r = runTsc(block, m.consumer);
      if (r.status === 0) throw new Error(`mutation ${m.name} unexpectedly passed tsc`);
      expect(r.out).toContain(m.err);
    }

    // 对照：把导出行退回可变形态，push 写法必须放行——证明
    // 上面的拦截来自 readonly 形态，不是块本身写坏了。
    const mutableBlock = block.replace(
      "export const MCP_SERVER_TOOLS: readonly McpServerToolDef[]",
      "export const MCP_SERVER_TOOLS: McpServerToolDef[]",
    );
    expect(mutableBlock).not.toBe(block);
    expect(runTsc(mutableBlock, "MCP_SERVER_TOOLS.push(MCP_SERVER_TOOLS[0]!);").status).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 180000);
