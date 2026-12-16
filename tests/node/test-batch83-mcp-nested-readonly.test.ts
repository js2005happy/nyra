// tests/node/test-batch83-mcp-nested-readonly.test.ts — 第 83 批子任务 C：
// MCP inputSchema 嵌套 readonly（82 批登记关闭）。82 批导出类型
// readonly 只罩到 inputSchema 顶层键，嵌套值是 unknown、靠 81 批
// 运行时深冻结兜底；本批给 schema 结构类型
// （McpServerInputSchema / McpServerInputSchemaProperty），
// properties 各字段、required/enum 数组一并编译期 readonly。
// 只收定义表实际用到的关键字，新增关键字须先扩类型。运行时值/
// 全表哈希逐字不变。本测试三层：
// 1) 运行时值逐字钉死（全表 JSON 哈希与 79/82 批同一口径）+
//    嵌套深冻结仍在；
// 2) 源码形态钉死（结构类型在位、unknown 形态不再出现）；
// 3) tsc 变异实证：抽工具定义块，嵌套篡改写法（改 properties
//    字段/增删 properties 键/改 required/enum/未知关键字）必须
//    tsc 报错，只读消费（读嵌套字段、赋给
//    Readonly<Record<string, unknown>>）必须过；把 schema 类型
//    退回可变形态后嵌套篡改必须放行（证明拦截来自 readonly）。
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MCP_SERVER_TOOLS } from "../../src/mcp.ts";

const ROOT = join(import.meta.dir, "../..");

test("Batch83.test_server_tools_bytes_and_nested_freeze_unchanged", () => {
  // 全表 JSON 哈希与 batch79/82 同一钉子：只改类型形态，字节不变。
  const digest = createHash("sha256").update(JSON.stringify(MCP_SERVER_TOOLS)).digest("hex");
  expect(digest).toBe("248fa51e33bede986c5090ab171ae8d6595a5006da7748ed4dbb6c0faf658430");
  // 81 批深冻结仍在：嵌套 properties/字段/required/enum 一并冻结。
  for (const tool of MCP_SERVER_TOOLS) {
    expect(Object.isFrozen(tool.inputSchema)).toBe(true);
    expect(Object.isFrozen(tool.inputSchema.properties)).toBe(true);
    for (const prop of Object.values(tool.inputSchema.properties)) {
      expect(Object.isFrozen(prop)).toBe(true);
      if (prop.enum) expect(Object.isFrozen(prop.enum)).toBe(true);
    }
    if (tool.inputSchema.required) {
      expect(Object.isFrozen(tool.inputSchema.required)).toBe(true);
    }
  }
  // 嵌套字段值逐字在位（结构类型没改运行时形状）。
  const search = MCP_SERVER_TOOLS[0]!;
  expect(search.inputSchema.type).toBe("object");
  expect(search.inputSchema.properties["query"]).toEqual({ type: "string", maxLength: 2000 });
  expect(search.inputSchema.properties["limit"]).toEqual({
    type: "integer", minimum: 1, maximum: 20,
  });
  expect(search.inputSchema.required).toEqual(["query"]);
  const dispatch = MCP_SERVER_TOOLS[5]!;
  expect(dispatch.inputSchema.properties["mode"]?.enum).toEqual(["readonly", "auto"]);
});

test("Batch83.test_nested_readonly_type_shape_pinned", () => {
  const mcpSrc = readFileSync(join(ROOT, "src/mcp.ts"), "utf-8");
  expect(mcpSrc).toContain(
    "export type McpServerInputSchemaProperty = {\n"
    + "  readonly type: string;\n"
    + "  readonly maxLength?: number;\n"
    + "  readonly minimum?: number;\n"
    + "  readonly maximum?: number;\n"
    + "  readonly enum?: readonly string[];\n"
    + "};",
  );
  expect(mcpSrc).toContain(
    "export type McpServerInputSchema = {\n"
    + "  readonly type: \"object\";\n"
    + "  readonly properties: Readonly<Record<string, McpServerInputSchemaProperty>>;\n"
    + "  readonly required?: readonly string[];\n"
    + "};",
  );
  expect(mcpSrc).toContain("  readonly inputSchema: McpServerInputSchema;");
  // 82 批 unknown 形态不再出现（防悄悄退回）。
  expect(mcpSrc).not.toContain("readonly inputSchema: Readonly<Record<string, unknown>>");
});

test("Batch83.test_tsc_nested_mutations_all_fail", () => {
  const mcpSrc = readFileSync(join(ROOT, "src/mcp.ts"), "utf-8");
  const leafSrc = readFileSync(join(ROOT, "src/mcpReadTools.ts"), "utf-8");
  // 与 batch79/82 同法抽工具定义块（写动作类型 → 导出行）。
  const startMarker = "export type McpServerWriteAction";
  const endMarker = "export const MCP_SERVER_TOOLS: readonly McpServerToolDef[] = [...MCP_SERVER_TOOL_DEFS];";
  const start = mcpSrc.indexOf(startMarker);
  const end = mcpSrc.indexOf(endMarker);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  const block = mcpSrc.slice(start, end + endMarker.length);
  expect(block).toContain("export type McpServerInputSchema = {");

  const tscJs = join(ROOT, "node_modules/typescript/bin/tsc");
  const dir = mkdtempSync(join(tmpdir(), "nyra-b83-tsc-"));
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
    // 只读消费必须过：读嵌套字段/required/enum、赋给
    // Readonly<Record<string, unknown>>（既有消费兼容）。
    const readonlyConsumer = [
      "const first = MCP_SERVER_TOOLS[0]!;",
      "const schemaType: \"object\" = first.inputSchema.type;",
      "const maxLen: number | undefined = first.inputSchema.properties[\"query\"]?.maxLength;",
      "const req: readonly string[] | undefined = first.inputSchema.required;",
      "const modeEnum: readonly string[] | undefined = MCP_SERVER_TOOLS[5]!.inputSchema.properties[\"mode\"]?.enum;",
      "const asRecord: Readonly<Record<string, unknown>> | undefined = first.inputSchema;",
      "const propNames: string[] = Object.keys(first.inputSchema.properties);",
      "void schemaType; void maxLen; void req; void modeEnum; void asRecord; void propNames;",
    ].join("\n");
    expect(runTsc(block, readonlyConsumer).status).toBe(0);

    // 嵌套篡改写法必须逐个被 tsc 拦下。
    const negatives: Array<{ name: string; consumer: string; err: string }> = [
      {
        name: "rewrite-schema-type",
        consumer: "MCP_SERVER_TOOLS[0]!.inputSchema.type = \"array\";",
        err: "read-only",
      },
      {
        name: "replace-properties",
        consumer: "MCP_SERVER_TOOLS[0]!.inputSchema.properties = {};",
        err: "read-only",
      },
      {
        name: "add-property-key",
        consumer: "MCP_SERVER_TOOLS[0]!.inputSchema.properties[\"evil\"] = { type: \"string\" };",
        err: "only permits reading",
      },
      {
        name: "mutate-property-field",
        consumer: "MCP_SERVER_TOOLS[0]!.inputSchema.properties[\"query\"]!.maxLength = 999999;",
        err: "read-only",
      },
      {
        name: "mutate-property-type",
        consumer: "MCP_SERVER_TOOLS[0]!.inputSchema.properties[\"query\"]!.type = \"number\";",
        err: "read-only",
      },
      {
        name: "push-required",
        consumer: "MCP_SERVER_TOOLS[0]!.inputSchema.required!.push(\"evil\");",
        err: "push",
      },
      {
        name: "rewrite-required-entry",
        consumer: "MCP_SERVER_TOOLS[0]!.inputSchema.required![0] = \"evil\";",
        err: "only permits reading",
      },
      {
        name: "push-enum",
        consumer: "MCP_SERVER_TOOLS[5]!.inputSchema.properties[\"mode\"]!.enum!.push(\"evil\");",
        err: "push",
      },
      {
        // 注：readonly 索引签名赋给可变 Record 是 TS 已知放行
        // （加键靠运行时深冻结抛错），不在编译期变异清单内；
        // 数组形态的 required/enum 赋值则被拦。
        name: "assign-required-to-mutable",
        consumer: "const mutable: string[] = MCP_SERVER_TOOLS[0]!.inputSchema.required!;\nvoid mutable;",
        err: "readonly",
      },
      {
        name: "assign-enum-to-mutable",
        consumer: "const mutable: string[] = MCP_SERVER_TOOLS[5]!.inputSchema.properties[\"mode\"]!.enum!;\nvoid mutable;",
        err: "readonly",
      },
      {
        name: "unknown-schema-keyword",
        consumer: "const bad: McpServerInputSchema = { type: \"object\", properties: {}, additionalProperties: false };\nvoid bad;",
        err: "additionalProperties",
      },
    ];
    for (const m of negatives) {
      const r = runTsc(block, m.consumer);
      if (r.status === 0) throw new Error(`mutation ${m.name} unexpectedly passed tsc`);
      expect(r.out).toContain(m.err);
    }

    // 对照：把 schema 结构类型退回可变形态，嵌套篡改必须放行
    // ——证明上面的拦截来自 readonly 形态，不是块本身写坏了。
    const schemaStart = block.indexOf("export type McpServerInputSchemaProperty");
    const schemaEnd = block.indexOf("interface McpServerToolDefBase");
    expect(schemaStart).toBeGreaterThanOrEqual(0);
    expect(schemaEnd).toBeGreaterThan(schemaStart);
    const mutableSchema = block.slice(schemaStart, schemaEnd)
      .replaceAll("readonly ", "")
      .replaceAll("Readonly<Record<string, McpServerInputSchemaProperty>>",
        "Record<string, McpServerInputSchemaProperty>");
    const mutableBlock = block.slice(0, schemaStart) + mutableSchema + block.slice(schemaEnd);
    expect(mutableBlock).not.toBe(block);
    const mutableConsumer = [
      "MCP_SERVER_TOOLS[0]!.inputSchema.properties[\"query\"]!.maxLength = 999999;",
      "MCP_SERVER_TOOLS[0]!.inputSchema.required!.push(\"evil\");",
      "MCP_SERVER_TOOLS[0]!.inputSchema.properties[\"evil\"] = { type: \"string\" };",
    ].join("\n");
    expect(runTsc(mutableBlock, mutableConsumer).status).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 180000);
