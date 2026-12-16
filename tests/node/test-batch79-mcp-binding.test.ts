// tests/node/test-batch79-mcp-binding.test.ts — 第 79 批子任务 D：
// mcp.ts 只读集编译期绑定（78 批残余登记根治）。78 批把叶模块
// src/mcpReadTools.ts 内部绑死（元组 + satisfies 穷尽），但
// src/mcp.ts 的 MCP_SERVER_TOOLS 仍是 name: string，在 mcp.ts
// 新增只读工具漏登记叶表 tsc 看不见、靠运行时守卫 fail-closed。
// 本批 mcp.ts 改引叶模块：只读/写拆判别联合（只读 name 只能是
// McpReadTool），定义表以 as const 字面量元组 + satisfies 写，
// 表后穷尽断言要求只读 name 元组与 MCP_READ_TOOLS 逐项同序
// 相等。本测试三层：
// 1) 运行时值逐字钉死（工具名/顺序/write/action + 全表 JSON
//    哈希，绑定改动前后字节不变）；
// 2) 源码接线钉死（mcp.ts 引叶、判别联合与断言在位，叶仍零
//    依赖不成环）；
// 3) tsc 变异实证：把 mcp.ts 的工具定义块原样抽出、配叶模块
//    拷贝逐个改坏——新增只读漏登记/只读改名/删只读定义/重复
//    登记/换序/只读翻写/写翻只读/删叶登记/叶改名 9 种必须
//    tsc 报错；原样、新增写工具、新增只读且正确登记叶表
//    3 种必须过（写工具不受影响、正当扩展不被堵）。
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MCP_SERVER_TOOLS } from "../../src/mcp.ts";
import { MCP_READ_TOOLS, mcpReadToolsForScopes } from "../../src/mcpReadTools.ts";

const ROOT = join(import.meta.dir, "../..");

test("Batch79.test_server_tools_bytes_unchanged", () => {
  expect(MCP_SERVER_TOOLS.map((t) => [t.name, t.write, t.action])).toEqual([
    ["search_memory", false, null],
    ["query_evidence", false, null],
    ["answer_question", false, null],
    ["add_memory", true, "mcp_server_add_memory"],
    ["forget_session", true, "mcp_server_forget_session"],
    ["dispatch_task", true, "mcp_server_dispatch_task"],
  ]);
  // 只读集与叶表逐项同序（运行时第二道，batch77/78 同口径）。
  expect(MCP_SERVER_TOOLS.filter((t) => !t.write).map((t) => t.name)).toEqual([...MCP_READ_TOOLS]);
  // 全表 JSON（name/description/inputSchema/write/action）哈希：
  // 第 79 批只改类型形态，改动前后逐字节一致；将来改描述或
  // schema 须有意识地同步这里。
  const digest = createHash("sha256").update(JSON.stringify(MCP_SERVER_TOOLS)).digest("hex");
  expect(digest).toBe("248fa51e33bede986c5090ab171ae8d6595a5006da7748ed4dbb6c0faf658430");
  // grant fail-closed 口径不变：粗 scope = 全部只读，未知回空。
  expect(mcpReadToolsForScopes(["mcp:read"])).toEqual([...MCP_READ_TOOLS]);
  expect(mcpReadToolsForScopes(["mcp:read:list", "add_memory"])).toEqual([]);
});

test("Batch79.test_mcp_ts_wiring_pinned", () => {
  const mcpSrc = readFileSync(join(ROOT, "src/mcp.ts"), "utf-8");
  const leafSrc = readFileSync(join(ROOT, "src/mcpReadTools.ts"), "utf-8");
  // mcp.ts 引叶模块（值 + 类型），只读 name 按 McpReadTool 标注。
  expect(mcpSrc).toContain('import { MCP_READ_TOOLS, type McpReadTool } from "./mcpReadTools.ts";');
  // 第 82 批起字段 readonly（导出类型 readonly 形态，见 batch82）。
  expect(mcpSrc).toContain("export interface McpServerReadToolDef extends McpServerToolDefBase {\n  readonly name: McpReadTool;\n  readonly write: false;\n  readonly action: null;\n}");
  expect(mcpSrc).toContain("export type McpServerToolDef = McpServerReadToolDef | McpServerWriteToolDef;");
  // 定义表字面量元组 + satisfies + 穷尽断言 + readonly 导出形态。
  expect(mcpSrc).toContain("const MCP_SERVER_TOOL_DEFS = [");
  expect(mcpSrc).toContain("] as const satisfies readonly McpServerToolDef[];");
  expect(mcpSrc).toContain("const assertMcpReadToolsExhaustive: McpTypeEqual<");
  expect(mcpSrc).toContain("export const MCP_SERVER_TOOLS: readonly McpServerToolDef[] = [...MCP_SERVER_TOOL_DEFS];");
  // 叶仍零依赖（mcp.ts 引它不成环、不拉重图）。
  expect(leafSrc).not.toMatch(/^import /m);
});

test("Batch79.test_tsc_binding_mutations_all_fail", () => {
  const mcpSrc = readFileSync(join(ROOT, "src/mcp.ts"), "utf-8");
  const leafSrc = readFileSync(join(ROOT, "src/mcpReadTools.ts"), "utf-8");
  // 抽 mcp.ts 工具定义块原样（写动作类型 → 导出行），它只依赖
  // 叶模块的 MCP_READ_TOOLS / McpReadTool，可独立 tsc 变异。
  const startMarker = "export type McpServerWriteAction";
  const endMarker = "export const MCP_SERVER_TOOLS: readonly McpServerToolDef[] = [...MCP_SERVER_TOOL_DEFS];";
  const start = mcpSrc.indexOf(startMarker);
  const end = mcpSrc.indexOf(endMarker);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  const block = mcpSrc.slice(start, end + endMarker.length);
  for (const name of ["search_memory", "query_evidence", "answer_question", "add_memory", "forget_session", "dispatch_task"]) {
    expect(block).toContain(`name: "${name}",`);
  }

  const tscJs = join(ROOT, "node_modules/typescript/bin/tsc");
  const dir = mkdtempSync(join(tmpdir(), "nyra-b79-tsc-"));
  const runTsc = (leaf: string, blk: string): { status: number | null; out: string } => {
    writeFileSync(join(dir, "mcpReadTools.ts"), leaf);
    writeFileSync(
      join(dir, "main.ts"),
      'import { MCP_READ_TOOLS, type McpReadTool } from "./mcpReadTools.ts";\n' + blk + "\n",
    );
    const r = spawnSync(process.execPath, [
      tscJs, "--ignoreConfig", "--noEmit", "--strict",
      "--target", "ES2022", "--module", "ESNext",
      "--moduleResolution", "bundler", "--allowImportingTsExtensions",
      join(dir, "main.ts"),
    ], { encoding: "utf-8", timeout: 60_000 });
    return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
  };
  // 锚点替换：锚点不在或替换没生效都直接红，不许变异悄悄失效。
  const swap = (src: string, from: string, to: string): string => {
    expect(src).toContain(from);
    const out = src.replace(from, to);
    expect(out).not.toBe(src);
    return out;
  };
  const addMemoryAnchor = '  {\n    name: "add_memory",';
  const listThingsEntry =
    '  {\n    name: "list_things",\n    description: "x",\n' +
    '    inputSchema: { type: "object", properties: {} },\n    write: false, action: null,\n  },\n';
  const queryEvidenceEntry =
    '  {\n    name: "query_evidence",\n' +
    '    description: "读某次运行的事件记录（证据链，只读）。参数：run_id（必填，格式如 20261120-120000-abcdef），limit（默认 20，最多 100）。",\n' +
    '    inputSchema: { type: "object", properties: { run_id: { type: "string", maxLength: 128 }, limit: { type: "integer", minimum: 1, maximum: 100 } }, required: ["run_id"] },\n' +
    "    write: false, action: null,\n  },\n";
  const answerWriteAnchor =
    'properties: { question: { type: "string", maxLength: 2000 } }, required: ["question"] },\n    write: false, action: null,';

  try {
    // 原样必须过（绑定不是靠把文件写坏蒙混）。
    expect(runTsc(leafSrc, block).status).toBe(0);

    const negatives: Array<{ name: string; leaf: string; blk: string; err: string }> = [
      {
        // mcp.ts 新增只读工具、漏登记叶表 → name 对不上 McpReadTool。
        name: "add-read-unregistered",
        leaf: leafSrc,
        blk: swap(block, addMemoryAnchor, listThingsEntry + addMemoryAnchor),
        err: "list_things",
      },
      {
        // 只读工具在 mcp.ts 改名、叶表没跟 → 同上。
        name: "rename-read-in-mcp",
        leaf: leafSrc,
        blk: swap(block, 'name: "search_memory",', 'name: "search_memories",'),
        err: "search_memories",
      },
      {
        // 删只读定义、叶表还在 → 穷尽断言收成 never。
        name: "delete-read-def",
        leaf: leafSrc,
        blk: swap(block, queryEvidenceEntry, ""),
        err: "never",
      },
      {
        // 重复登记同一只读、漏掉另一个 → 穷尽断言收成 never。
        name: "duplicate-read-def",
        leaf: leafSrc,
        blk: swap(block, 'name: "query_evidence",', 'name: "search_memory",'),
        err: "never",
      },
      {
        // 只读名换序 → 与叶表顺序对不上，穷尽断言收成 never。
        name: "reorder-read-names",
        leaf: leafSrc,
        blk: swap(
          swap(swap(block, 'name: "search_memory",', 'name: "__swap__",'),
            'name: "query_evidence",', 'name: "search_memory",'),
          'name: "__swap__",', 'name: "query_evidence",'),
        err: "never",
      },
      {
        // 只读翻成写（grant 会少一个工具）→ 穷尽断言收成 never。
        name: "flip-read-to-write",
        leaf: leafSrc,
        blk: swap(block, answerWriteAnchor,
          answerWriteAnchor.replace("write: false, action: null", 'write: true, action: "mcp_server_add_memory"')),
        err: "never",
      },
      {
        // 写翻成只读（想绕过审查进 grant）→ name 不在叶表。
        name: "flip-write-to-read",
        leaf: leafSrc,
        blk: swap(block, 'write: true, action: "mcp_server_add_memory",', "write: false, action: null,"),
        err: "add_memory",
      },
      {
        // 叶表删登记（元组 + 细 scope 一起删）、mcp.ts 定义还在
        // → name 对不上收缩后的 McpReadTool。
        name: "delete-leaf-registration",
        leaf: swap(
          swap(leafSrc, '"search_memory", "query_evidence", "answer_question"', '"search_memory", "answer_question"'),
          '  query_evidence: "mcp:read:evidence",\n', ""),
        blk: block,
        err: "query_evidence",
      },
      {
        // 叶表改名（元组 + 映射键一起改）、mcp.ts 没跟 → 同上。
        name: "rename-leaf-registration",
        leaf: swap(
          swap(leafSrc, '"search_memory", "query_evidence"', '"search_memories", "query_evidence"'),
          '  search_memory: "mcp:read:memory",', '  search_memories: "mcp:read:memory",'),
        blk: block,
        err: "search_memory",
      },
    ];
    for (const m of negatives) {
      const r = runTsc(m.leaf, m.blk);
      if (r.status === 0) throw new Error(`mutation ${m.name} unexpectedly passed tsc`);
      expect(r.out).toContain(m.err);
    }

    // 正当扩展必须过：新增写工具不进叶表、不受绑定约束。
    const addWrite = swap(block, "] as const satisfies",
      '  {\n    name: "purge_memory",\n    description: "x",\n' +
      '    inputSchema: { type: "object", properties: {} },\n' +
      '    write: true, action: "mcp_server_forget_session",\n  },\n] as const satisfies');
    expect(runTsc(leafSrc, addWrite).status).toBe(0);

    // 正当扩展必须过：新增只读且叶表（元组 + 细 scope）同步登记。
    const leafExtended = swap(
      swap(leafSrc, '"answer_question"] as const', '"answer_question", "list_things"] as const'),
      '  answer_question: "mcp:read:answer",',
      '  answer_question: "mcp:read:answer",\n  list_things: "mcp:read:list",');
    const blockExtended = swap(block, addMemoryAnchor, listThingsEntry + addMemoryAnchor);
    expect(runTsc(leafExtended, blockExtended).status).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 180000);
