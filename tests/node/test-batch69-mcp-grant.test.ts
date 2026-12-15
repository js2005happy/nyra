// tests/node/test-batch69-mcp-grant.test.ts — 第 69 批：grant 接入 /mcp 二期。
// friendGrants 加 mcp:read scope；/mcp Bearer 认 grant，只见/只能调只读
// 工具集（allow_writes 开着也不放大）；无 scope/过期/吊销/拉黑一律拒绝；
// owner 路径不受影响；审计记 grant:<peer>:<id>，不记 token 明文。
// 全部用临时 home + 本地回环网关，不调模型、不联网。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Gateway } from "../../src/gateway.ts";
import { MCP_SERVER_AUDIT_FILE, MCP_SERVER_TOOLS } from "../../src/mcp.ts";
import { appendMemory, resolveNyraHome } from "../../src/memory.ts";
import { loadFriendBook, saveFriendBook } from "../../src/peerCard.ts";
import {
  GRANT_SCOPES,
  friendGrantsPath,
  issueFriendGrant,
  loadFriendGrants,
  revokeFriendGrant,
  saveFriendGrants,
  verifyFriendGrant,
} from "../../src/friendGrants.ts";

const allowRunner = {
  async chat(): Promise<Record<string, unknown>> {
    return { choices: [{ message: { content: JSON.stringify({ decision: "allow", reason: "测试放行" }) } }] };
  },
};

function seedFriend(home: string, name: string, blocked = false): void {
  let book;
  try { book = loadFriendBook(home); } catch {
    book = { version: 1 as const, friends: [], circles: [{ name: "default", created_at: new Date().toISOString() }] };
  }
  const now = new Date().toISOString();
  book.friends.push({
    name, url: "http://127.0.0.1:9/mcp", card_hash: "seed", circle: "default",
    tier: "readonly" as const, outbound: "accepted" as const, inbound: "accepted" as const,
    blocked, code_hash: null, created_at: now, updated_at: now,
  });
  saveFriendBook(home, book);
}

test("Batch69McpGrant.test_scope_issue_and_verify", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b69-"));
  try {
    expect(GRANT_SCOPES).toContain("mcp:read");
    seedFriend(home, "alice");
    const { token } = issueFriendGrant(home, "alice", ["mcp:read"]);
    expect(verifyFriendGrant(home, token, "mcp:read")?.peer).toBe("alice");
    // scope 精确匹配：mcp:read 不顺带给别的能耐。
    expect(verifyFriendGrant(home, token, "card:read")).toBeNull();
    const cardOnly = issueFriendGrant(home, "alice", ["card:read"]);
    expect(verifyFriendGrant(home, cardOnly.token, "mcp:read")).toBeNull();
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("Batch69McpGrant.test_gateway_grant_readonly_and_rejections", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b69-gw-"));
  appendMemory("第69批种子记忆：grant 只读检索用", undefined, home, undefined, "sess-b69");
  seedFriend(home, "alice");
  seedFriend(home, "mallory");
  const grant = issueFriendGrant(home, "alice", ["mcp:read"]);
  const noScope = issueFriendGrant(home, "alice", ["card:read"]);
  const expired = issueFriendGrant(home, "alice", ["mcp:read"]);
  const revoked = issueFriendGrant(home, "alice", ["mcp:read"]);
  revokeFriendGrant(home, revoked.grant.id);
  const blockedGrant = issueFriendGrant(home, "mallory", ["mcp:read"]).token;
  // 签发后拉黑：grant 本身没吊销，但好友关系断了就该进不来。
  const book = loadFriendBook(home);
  book.friends.find((f) => f.name === "mallory")!.blocked = true;
  saveFriendBook(home, book);
  // 过期：直接改账本 expires_at 到过去（签发口径最小 1 天，测过期只能改账本）。
  const store = loadFriendGrants(home);
  const exp = store.grants.find((g) => g.id === expired.grant.id)!;
  exp.expires_at = new Date(Date.now() - 1000).toISOString();
  saveFriendGrants(home, store);
  expect(readFileSync(friendGrantsPath(home), "utf-8")).not.toContain(grant.token);

  const gw = new Gateway({
    home, workdir: tmpdir(), host: "127.0.0.1", port: 0, mode: "full",
    config: { mcp_server: { enabled: true, allow_writes: true }, reviewer: { enabled: true } },
    reviewerFactory: () => allowRunner as never,
  });
  const info = await gw.start();
  try {
    const base = `http://127.0.0.1:${info.port}/mcp`;
    const rpc = async (headers: Record<string, string>, method: string, params: Record<string, unknown> = {}) => {
      const res = await fetch(base, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      return { status: res.status, body: await res.json() as Record<string, unknown> };
    };
    const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
    const readonlyNames = MCP_SERVER_TOOLS.filter((t) => !t.write).map((t) => t.name);
    const writeNames = MCP_SERVER_TOOLS.filter((t) => t.write).map((t) => t.name);
    expect(readonlyNames.length).toBeGreaterThan(0);
    expect(writeNames.length).toBeGreaterThan(0);

    // grant tools/list：allow_writes 开着也只见只读集。
    const list = await rpc(bearer(grant.token), "tools/list");
    expect(list.status).toBe(200);
    const listed = ((list.body.result as Record<string, unknown>).tools as { name: string }[]).map((t) => t.name);
    expect(listed.sort()).toEqual([...readonlyNames].sort());

    // grant 调只读工具成功。
    const search = await rpc(bearer(grant.token), "tools/call", { name: "search_memory", arguments: { query: "第69批种子" } });
    expect(search.status).toBe(200);
    expect(JSON.stringify(search.body)).toContain("第69批种子记忆");

    // grant 点名每个写工具都被拒（JSON-RPC 错误，不执行）。
    for (const name of writeNames) {
      const r = await rpc(bearer(grant.token), "tools/call", { name, arguments: { text: "x", session_id: "sess-b69", task: "x" } });
      expect(r.status).toBe(200);
      const err = r.body.error as Record<string, unknown> | undefined;
      expect(err?.message).toContain("只能调用只读工具");
    }
    // 写没发生：种子记忆还在。
    const again = await rpc(bearer(grant.token), "tools/call", { name: "search_memory", arguments: { query: "第69批种子" } });
    expect(JSON.stringify(again.body)).toContain("第69批种子记忆");

    // 无 mcp scope / 过期 / 吊销 / 拉黑 / 假 token：一律 403，不泄露原因。
    for (const t of [noScope.token, expired.token, revoked.token, blockedGrant, "nyra-grant-deadbeef"]) {
      const r = await rpc(bearer(t), "tools/list");
      expect(r.status).toBe(403);
    }

    // owner 不受影响：tools/list 含写工具，写工具照常过审查执行。
    const ownerList = await rpc({ "X-Nyra-Token": gw.token }, "tools/list");
    const ownerListed = ((ownerList.body.result as Record<string, unknown>).tools as { name: string }[]).map((t) => t.name);
    for (const name of [...readonlyNames, ...writeNames]) expect(ownerListed).toContain(name);
    const ownerWrite = await rpc({ "X-Nyra-Token": gw.token }, "tools/call", { name: "add_memory", arguments: { text: "第69批 owner 写入" } });
    expect(JSON.stringify(ownerWrite.body)).toContain("已记入长期记忆");

    // 审计：grant 身份具体到 peer+grant id，token 明文绝不落账。
    const audit = readFileSync(join(resolveNyraHome(home), MCP_SERVER_AUDIT_FILE), "utf-8");
    expect(audit).toContain(`grant:alice:${grant.grant.id}`);
    expect(audit).toContain("grant:unknown");
    expect(audit).not.toContain(grant.token);
    expect(audit).not.toContain(noScope.token);
  } finally {
    await gw.stop();
    rmSync(home, { recursive: true, force: true });
  }
});
