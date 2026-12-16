// tests/node/test-batch78-grant-binding.test.ts — 第 78 批子任务 B：
// grant 映射表编译期绑定。只读集与细 scope 映射的单一真相在叶
// 模块 src/mcpReadTools.ts（satisfies Record<McpReadTool, …> 穷尽
// + distinct 断言），scope 清单与映射表全部派生。本测试三层：
// 1) 运行时派生结果逐项钉死（顺序、配对、fail-closed 不变）；
// 2) tsc 变异实证：把叶文件拷到临时目录逐个改坏（加工具漏登记、
//    映射多写工具、删登记、细 scope 重名、前缀写错），每种都
//    必须 tsc 报错，原文件必须过——绑定是真的，不是注释声称；
// 3) 运行时逐项比对守卫：78 批时 mcp.ts 一侧 tsc 看不见、靠
//    这道守卫 fail-closed；第 79 批 mcp.ts 已改引叶模块编译期
//    绑定（变异实证见 test-batch79-mcp-binding），这道运行时
//    比对保留作第二道。
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MCP_SERVER_TOOLS } from "../../src/mcp.ts";
import {
  GRANT_SCOPES,
  MCP_READ_FINE_SCOPE_BY_TOOL,
  MCP_READ_FINE_SCOPES,
  MCP_READ_SCOPES,
  MCP_READ_SCOPE_TOOLS,
  MCP_READ_TOOLS,
  mcpReadToolsForScopes,
} from "../../src/friendGrants.ts";
import * as leaf from "../../src/mcpReadTools.ts";

const ROOT = join(import.meta.dir, "../..");

test("Batch78.test_derived_scopes_and_mapping_exact", () => {
  // friendGrants 转出的就是叶模块本体（同一引用，不是第二份拷贝）。
  expect(MCP_READ_TOOLS).toBe(leaf.MCP_READ_TOOLS);
  expect(MCP_READ_SCOPE_TOOLS).toBe(leaf.MCP_READ_SCOPE_TOOLS);
  expect(mcpReadToolsForScopes).toBe(leaf.mcpReadToolsForScopes);

  expect([...MCP_READ_TOOLS]).toEqual(["search_memory", "query_evidence", "answer_question"]);
  expect(MCP_READ_FINE_SCOPE_BY_TOOL).toEqual({
    search_memory: "mcp:read:memory",
    query_evidence: "mcp:read:evidence",
    answer_question: "mcp:read:answer",
  });
  expect([...MCP_READ_FINE_SCOPES]).toEqual(["mcp:read:memory", "mcp:read:evidence", "mcp:read:answer"]);
  expect([...MCP_READ_SCOPES]).toEqual(["mcp:read", "mcp:read:memory", "mcp:read:evidence", "mcp:read:answer"]);
  // GRANT_SCOPES 顺序与 77 批逐项一致（已签发 grant 的 scope
  // 字符串不变，清单只是改由派生拼出）。
  expect([...GRANT_SCOPES]).toEqual([
    "card:read", "session:join", "share:receive", "call:video",
    "mcp:read", "mcp:read:memory", "mcp:read:evidence", "mcp:read:answer",
  ]);
  // 映射派生配对：粗 = 全部只读，细 = 各自登记的那一个。
  expect(MCP_READ_SCOPE_TOOLS["mcp:read"]).toEqual([...MCP_READ_TOOLS]);
  expect(MCP_READ_SCOPE_TOOLS["mcp:read:memory"]).toEqual(["search_memory"]);
  expect(MCP_READ_SCOPE_TOOLS["mcp:read:evidence"]).toEqual(["query_evidence"]);
  expect(MCP_READ_SCOPE_TOOLS["mcp:read:answer"]).toEqual(["answer_question"]);
  expect(Object.keys(MCP_READ_SCOPE_TOOLS).sort()).toEqual([...MCP_READ_SCOPES].sort());

  // 消费口径不变：子集、去重保序、未知 fail-closed。
  expect(mcpReadToolsForScopes(["mcp:read:answer", "mcp:read:memory"])).toEqual(["search_memory", "answer_question"]);
  expect(mcpReadToolsForScopes(["mcp:read"])).toEqual([...MCP_READ_TOOLS]);
  expect(mcpReadToolsForScopes(["mcp:read:memroy", "card:read"])).toEqual([]);
  expect(mcpReadToolsForScopes(undefined)).toEqual([]);
});

test("Batch78.test_leaf_matches_mcp_server_read_set_residual_guard", () => {
  // 运行时第二道守卫（第 79 批起 mcp.ts 一侧已有编译期绑定，
  // 见 test-batch79-mcp-binding）：mcp.ts 只读集与叶表逐项同序，
  // 新增只读漏登记叶表这里仍红、grant 不放大。
  expect([...MCP_READ_TOOLS]).toEqual(
    MCP_SERVER_TOOLS.filter((t) => !t.write).map((t) => t.name),
  );
});

test("Batch78.test_tsc_binding_mutations_all_fail", () => {
  const leafSrc = readFileSync(join(ROOT, "src/mcpReadTools.ts"), "utf-8");
  const tscJs = join(ROOT, "node_modules/typescript/bin/tsc");
  const dir = mkdtempSync(join(tmpdir(), "nyra-b78-tsc-"));
  const runTsc = (src: string): { status: number | null; out: string } => {
    const file = join(dir, "mcpReadTools.ts");
    writeFileSync(file, src);
    const r = spawnSync(process.execPath, [
      tscJs, "--ignoreConfig", "--noEmit", "--strict",
      "--target", "ES2022", "--module", "ESNext",
      "--moduleResolution", "bundler", file,
    ], { encoding: "utf-8", timeout: 60_000 });
    return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
  };
  try {
    // 原文件必须过（绑定不是靠把文件写坏蒙混）。
    const base = runTsc(leafSrc);
    expect(base.status).toBe(0);

    const mutations: Array<{ name: string; from: string; to: string; err: string }> = [
      {
        // 只读集加工具、漏登记细 scope → 缺键。
        name: "add-tool-missing-fine-scope",
        from: '"answer_question"] as const',
        to: '"answer_question", "list_things"] as const',
        err: "list_things",
      },
      {
        // 映射多写不存在的工具 → 多余键。
        name: "extra-tool-in-map",
        from: 'answer_question: "mcp:read:answer",',
        to: 'answer_question: "mcp:read:answer",\n  list_things: "mcp:read:list",',
        err: "list_things",
      },
      {
        // 删掉一条登记 → 缺键。
        name: "drop-fine-scope-entry",
        from: '  query_evidence: "mcp:read:evidence",\n',
        to: "",
        err: "query_evidence",
      },
      {
        // 两个工具共用一个细 scope → distinct 断言收成 never。
        name: "duplicate-fine-scope",
        from: '"mcp:read:evidence"',
        to: '"mcp:read:memory"',
        err: "never",
      },
      {
        // 细 scope 前缀写错 → 模板字面量类型不符。
        name: "bad-scope-prefix",
        from: '"mcp:read:answer"',
        to: '"mcp:write:answer"',
        err: "mcp:write:answer",
      },
    ];
    for (const m of mutations) {
      expect(leafSrc).toContain(m.from);
      const mutated = leafSrc.replace(m.from, m.to);
      expect(mutated).not.toBe(leafSrc);
      const r = runTsc(mutated);
      if (r.status === 0) throw new Error(`mutation ${m.name} unexpectedly passed tsc`);
      expect(r.out).toContain(m.err);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 180000);
