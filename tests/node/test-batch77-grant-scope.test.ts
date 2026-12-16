// tests/node/test-batch77-grant-scope.test.ts — 第 77 批子任务 C：
// grant mcp:read scope 拆分。旧 mcp:read 向后兼容=全部只读；细
// scope（mcp:read:memory/evidence/answer）只给子集；未知/拼错
// scope fail-closed 不给任何工具；list 只列 scope 内工具；scope 外
// 只读工具与写工具、未知工具名同一模板拒绝（-32602，不泄露原因
// 差异）。全部用临时 home + 本地回环网关，不调模型、不联网。
import { test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Gateway } from "../../src/gateway.ts";
import { MCP_SERVER_TOOLS, NyraMcpServer } from "../../src/mcp.ts";
import { appendMemory } from "../../src/memory.ts";
import { loadFriendBook, saveFriendBook } from "../../src/peerCard.ts";
import {
  GRANT_SCOPES,
  MCP_READ_SCOPE_TOOLS,
  MCP_READ_TOOLS,
  issueFriendGrant,
  loadFriendGrants,
  mcpReadToolsForScopes,
  saveFriendGrants,
  verifyFriendGrant,
} from "../../src/friendGrants.ts";

function seedFriend(home: string, name: string): void {
  let book;
  try { book = loadFriendBook(home); } catch {
    book = { version: 1 as const, friends: [], circles: [{ name: "default", created_at: new Date().toISOString() }] };
  }
  const now = new Date().toISOString();
  book.friends.push({
    name, url: "http://127.0.0.1:9/mcp", card_hash: "seed", circle: "default",
    tier: "readonly" as const, outbound: "accepted" as const, inbound: "accepted" as const,
    blocked: false, code_hash: null, created_at: now, updated_at: now,
  });
  saveFriendBook(home, book);
}

test("Batch77GrantScope.test_scope_mapping_and_fail_closed", () => {
  for (const s of ["mcp:read", "mcp:read:memory", "mcp:read:evidence", "mcp:read:answer"]) {
    expect(GRANT_SCOPES).toContain(s as never);
  }
  // 映射表与 mcp.ts 只读集同步守卫：新增只读工具没登记映射就红
  // （grant 不随只读集自动放大）。
  expect([...MCP_READ_TOOLS]).toEqual(MCP_SERVER_TOOLS.filter((t) => !t.write).map((t) => t.name));
  expect(MCP_READ_SCOPE_TOOLS["mcp:read"]).toEqual([...MCP_READ_TOOLS]);

  // 旧 scope = 全部只读；细 scope = 子集；组合去重、顺序稳定。
  expect(mcpReadToolsForScopes(["mcp:read"])).toEqual([...MCP_READ_TOOLS]);
  expect(mcpReadToolsForScopes(["mcp:read:answer"])).toEqual(["answer_question"]);
  expect(mcpReadToolsForScopes(["mcp:read:answer", "mcp:read:memory"])).toEqual(["search_memory", "answer_question"]);
  expect(mcpReadToolsForScopes(["mcp:read", "mcp:read:memory"])).toEqual([...MCP_READ_TOOLS]);
  // 非 MCP scope 不贡献工具；未知/拼错不贡献工具（混在已知 scope
  // 里也不放大、不清零已知部分）。
  expect(mcpReadToolsForScopes(["card:read", "session:join"])).toEqual([]);
  expect(mcpReadToolsForScopes(["mcp:read:memroy"])).toEqual([]);
  expect(mcpReadToolsForScopes(["mcp:read:memory", "bogus"])).toEqual(["search_memory"]);
  // 账本被手改的形态一律空集。
  expect(mcpReadToolsForScopes([])).toEqual([]);
  expect(mcpReadToolsForScopes(undefined)).toEqual([]);
  expect(mcpReadToolsForScopes("mcp:read")).toEqual([]);
  expect(mcpReadToolsForScopes([42, null, {}])).toEqual([]);
});

test("Batch77GrantScope.test_issue_and_verify_fine_scope", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b77-"));
  try {
    seedFriend(home, "alice");
    const fine = issueFriendGrant(home, "alice", ["mcp:read:answer"]);
    expect(verifyFriendGrant(home, fine.token, "mcp:read:answer")?.peer).toBe("alice");
    // 细 scope 不冒充粗 scope，也不顺带别的细 scope。
    expect(verifyFriendGrant(home, fine.token, "mcp:read")).toBeNull();
    expect(verifyFriendGrant(home, fine.token, "mcp:read:memory")).toBeNull();
    // 签发口径：拼错 scope 直接拒绝签发（不落账）。
    expect(() => issueFriendGrant(home, "alice", ["mcp:read:memroy"])).toThrow();
    expect(() => issueFriendGrant(home, "alice", ["mcp:read:memory", "bogus"])).toThrow();
    // 旧 scope 照常签发/验证（已签发 grant 不失效）。
    const legacy = issueFriendGrant(home, "alice", ["mcp:read"]);
    expect(verifyFriendGrant(home, legacy.token, "mcp:read")?.peer).toBe("alice");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("Batch77GrantScope.test_server_allowed_tools_subset", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b77-srv-"));
  try {
    appendMemory("第77批种子记忆", undefined, home, undefined, "sess-b77");
    let answerCalls = 0;
    const server = new NyraMcpServer({
      home,
      config: { mcp_server: { enabled: true, allow_writes: true } },
      answerRunner: async () => { answerCalls++; return { text: "第77批回答", runId: "run-b77" }; },
    });
    const rpc = async (method: string, params: Record<string, unknown>, allowedTools: string[]) => {
      const res = await server.handle(
        { jsonrpc: "2.0", id: 1, method, params },
        "grant:alice:g77",
        { readonlyOnly: true, callerClass: "grant", allowedTools },
      );
      return res.body as Record<string, unknown>;
    };
    const listedNames = (body: Record<string, unknown>) =>
      ((body.result as Record<string, unknown>).tools as { name: string }[]).map((t) => t.name);
    const errOf = (body: Record<string, unknown>) => body.error as { code: number; message: string } | undefined;

    // answer-only：list 只见 answer，调用成功；scope 外只读、写工具、
    // 未知工具名同一模板同一错误码拒绝。
    expect(listedNames(await rpc("tools/list", {}, ["answer_question"]))).toEqual(["answer_question"]);
    const ans = await rpc("tools/call", { name: "answer_question", arguments: { question: "问" } }, ["answer_question"]);
    expect(JSON.stringify(ans)).toContain("第77批回答");
    expect(answerCalls).toBe(1);
    const templates = new Set<string>();
    for (const name of ["search_memory", "query_evidence", "add_memory", "dispatch_task", "no_such_tool"]) {
      const r = await rpc("tools/call", { name, arguments: { query: "第77批", question: "问", text: "x", task: "x" } }, ["answer_question"]);
      const err = errOf(r);
      expect(err?.code).toBe(-32602);
      templates.add((err?.message ?? "").replace(name, "<tool>"));
    }
    expect(templates.size).toBe(1);
    // 被拒的 search 没执行、answer 没被误触发。
    expect(answerCalls).toBe(1);

    // 白名单写进写工具名也不给（allow_writes 开着同样 fail-closed）。
    expect(server.tools(false, ["add_memory", "search_memory"]).map((t) => t.name)).toEqual(["search_memory"]);
    // 空白名单 = 一个工具都不可见、调用全拒。
    expect(listedNames(await rpc("tools/list", {}, []))).toEqual([]);
    expect(errOf(await rpc("tools/call", { name: "search_memory", arguments: { query: "第77批" } }, []))?.code).toBe(-32602);
    // 不传 allowedTools 的旧口径不变：readonlyOnly 仍是全部只读。
    expect(server.tools(true).map((t) => t.name)).toEqual([...MCP_READ_TOOLS]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("Batch77GrantScope.test_gateway_fine_scope_and_unknown_scope", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b77-gw-"));
  appendMemory("第77批网关种子记忆：细 scope 检索用", undefined, home, undefined, "sess-b77-gw");
  seedFriend(home, "alice");
  const legacy = issueFriendGrant(home, "alice", ["mcp:read"]);
  const memoryOnly = issueFriendGrant(home, "alice", ["mcp:read:memory"]);
  const evidenceOnly = issueFriendGrant(home, "alice", ["mcp:read:evidence"]);
  const typo = issueFriendGrant(home, "alice", ["mcp:read:memory"]);
  const mixed = issueFriendGrant(home, "alice", ["mcp:read:memory"]);
  // 账本手改：拼错 scope / 已知+未知混排（签发口径进不来，测校验侧）。
  const store = loadFriendGrants(home);
  store.grants.find((g) => g.id === typo.grant.id)!.scope = ["mcp:read:memroy"] as never;
  store.grants.find((g) => g.id === mixed.grant.id)!.scope = ["mcp:read:memory", "bogus"] as never;
  saveFriendGrants(home, store);

  const gw = new Gateway({
    home, workdir: tmpdir(), host: "127.0.0.1", port: 0, mode: "full",
    config: { mcp_server: { enabled: true, allow_writes: true }, reviewer: { enabled: true } },
  });
  const info = await gw.start();
  try {
    const base = `http://127.0.0.1:${info.port}/mcp`;
    const rpc = async (token: string, method: string, params: Record<string, unknown> = {}) => {
      const res = await fetch(base, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      return { status: res.status, body: await res.json() as Record<string, unknown> };
    };
    const listedNames = (body: Record<string, unknown>) =>
      ((body.result as Record<string, unknown>).tools as { name: string }[]).map((t) => t.name);

    // 旧 mcp:read 全通（向后兼容）：list 全部只读、search 成功。
    const legacyList = await rpc(legacy.token, "tools/list");
    expect(legacyList.status).toBe(200);
    expect(listedNames(legacyList.body)).toEqual([...MCP_READ_TOOLS]);
    const legacySearch = await rpc(legacy.token, "tools/call", { name: "search_memory", arguments: { query: "第77批网关种子" } });
    expect(JSON.stringify(legacySearch.body)).toContain("第77批网关种子记忆");

    // memory-only：list 只见 search_memory 且能调；evidence/answer/
    // 写工具同一模板 -32602 拒绝。
    expect(listedNames((await rpc(memoryOnly.token, "tools/list")).body)).toEqual(["search_memory"]);
    const memSearch = await rpc(memoryOnly.token, "tools/call", { name: "search_memory", arguments: { query: "第77批网关种子" } });
    expect(JSON.stringify(memSearch.body)).toContain("第77批网关种子记忆");
    const templates = new Set<string>();
    for (const name of ["query_evidence", "answer_question", "add_memory"]) {
      const r = await rpc(memoryOnly.token, "tools/call", { name, arguments: { run_id: "20261120-120000-abcdef", question: "问", text: "x" } });
      const err = r.body.error as { code: number; message: string } | undefined;
      expect(err?.code).toBe(-32602);
      templates.add((err?.message ?? "").replace(name, "<tool>"));
    }
    expect(templates.size).toBe(1);

    // evidence-only：list 只见 query_evidence 且能调，search 被拒。
    expect(listedNames((await rpc(evidenceOnly.token, "tools/list")).body)).toEqual(["query_evidence"]);
    const ev = await rpc(evidenceOnly.token, "tools/call", { name: "query_evidence", arguments: { run_id: "20261120-120000-abcdef" } });
    expect(ev.body.error).toBeUndefined();
    const evSearch = await rpc(evidenceOnly.token, "tools/call", { name: "search_memory", arguments: { query: "第77批" } });
    expect((evSearch.body.error as { code: number } | undefined)?.code).toBe(-32602);

    // 拼错 scope：工具集为空，入口 403（与无 scope 同口径，不泄露）。
    expect((await rpc(typo.token, "tools/list")).status).toBe(403);
    expect((await rpc(typo.token, "tools/call", { name: "search_memory", arguments: { query: "第77批" } })).status).toBe(403);

    // 已知+未知混排：未知不贡献工具，已知部分照常（只给 memory）。
    expect(listedNames((await rpc(mixed.token, "tools/list")).body)).toEqual(["search_memory"]);
  } finally {
    await gw.stop();
    rmSync(home, { recursive: true, force: true });
  }
});
