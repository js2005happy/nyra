// src/friendGrants.ts — G-P1-6：好友码升级为带 scope、可吊销的 grant
// （借 Hermes 的授权档位思路：授权只认“工具 + 参数指纹”精确匹配的
// 精神，这里认“peer + scope”精确匹配）。
//
// 好友码（NYR-XXXX-XXXX，24 小时）只解决“第一次握手时认出是你”；
// 握手之后的能力（拉名片、进群、收分享）走 grant：
// - 一条 grant 只属于一个 peer（每 peer 独立 token，吊销一家不影响别家）；
// - scope 是能力清单（card:read 拉名片、session:join 进联合会话、
//   share:receive 收分享、call:video 视频通话、mcp:read 经对外 MCP
//   服务调全部只读工具；第 77 批起可只给其中一部分：
//   mcp:read:memory / mcp:read:evidence / mcp:read:answer），
//   调用时精确匹配；
// - token 只在签发时完整出现一次，账本里只记 SHA-256（不记原文）；
// - 默认 30 天过期（可配 1–90 天），过期失效；吊销立即失效。
// 好友码本身不动：新好友仍先走好友码握手，握手通过后再签发 grant。
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { warnAuditWriteFailure } from "./auditWarn.ts";
import { copyFileSync, existsSync, lstatSync, mkdirSync, openSync, closeSync, writeSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveNyraHome } from "./memory.ts";
import { RunStore } from "./runs.ts";
import { appendPeerAudit } from "./peer.ts";
import { recordAdmission } from "./admission.ts";
import { findFriend, isFriend, loadFriendBook } from "./peerCard.ts";

export const FRIEND_GRANTS_FILE = "friend-grants.json";
export const GRANT_TOKEN_PREFIX = "nyra-grant-";
export const GRANT_DEFAULT_TTL_DAYS = 30;
export const GRANT_MAX_TTL_DAYS = 90;

/** grant 能开的能力（精确匹配，不含糊）。 */
export const GRANT_SCOPES = [
  "card:read", "session:join", "share:receive", "call:video",
  "mcp:read", "mcp:read:memory", "mcp:read:evidence", "mcp:read:answer",
] as const;
export type GrantScope = (typeof GRANT_SCOPES)[number];

/**
 * 第 77 批：MCP 只读 scope → 工具映射。旧 `mcp:read` 向后兼容 =
 * 全部只读工具（已签发 grant 不失效）；三个细 scope 各只开一个工具，
 * 机主可只给子集（如只给 answer 不给记忆搜索）。工具名与
 * src/mcp.ts 的 MCP_SERVER_TOOLS 只读集（write=false）一一对应，
 * 新增只读工具时两处同步——没登记进映射的工具 grant 永远调不到
 * （fail-closed，不随只读集自动放大）。
 */
export const MCP_READ_TOOLS = ["search_memory", "query_evidence", "answer_question"] as const;
export const MCP_READ_SCOPE_TOOLS: Readonly<Record<string, readonly string[]>> = {
  "mcp:read": MCP_READ_TOOLS,
  "mcp:read:memory": ["search_memory"],
  "mcp:read:evidence": ["query_evidence"],
  "mcp:read:answer": ["answer_question"],
};

/**
 * 一条 grant 的 scope 清单能调的 MCP 只读工具（按 MCP_READ_TOOLS
 * 顺序去重）。未知/拼错的 scope（账本被手改、未来版本写回等）
 * 不贡献任何工具——fail-closed；scope 不是列表同样回空集。
 * 回空集 = 这条 grant 不能进 /mcp，调用方按无 scope 拒绝。
 */
export function mcpReadToolsForScopes(scopes: unknown): string[] {
  if (!Array.isArray(scopes)) return [];
  const allowed = new Set<string>();
  for (const s of scopes) {
    if (typeof s !== "string") continue;
    for (const tool of MCP_READ_SCOPE_TOOLS[s] ?? []) allowed.add(tool);
  }
  return MCP_READ_TOOLS.filter((t) => allowed.has(t));
}

export interface FriendGrant {
  id: string;
  peer: string;
  scope: GrantScope[];
  /** token 的 SHA-256（只记哈希，原文只在签发时给一次）。 */
  token_hash: string;
  created_at: string;
  expires_at: string;
  revoked: boolean;
  revoked_at: string | null;
}

export interface FriendGrantStore {
  version: 1;
  grants: FriendGrant[];
}

export class FriendGrantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FriendGrantError";
  }
}

export function friendGrantsPath(home: string): string {
  return join(resolveNyraHome(home), FRIEND_GRANTS_FILE);
}

function nowIso(): string {
  return new Date().toISOString();
}

function backupCorrupt(path: string): void {
  try { copyFileSync(path, `${path}.corrupt-${Date.now()}`); } catch { /* ignore */ }
}

export function tokenHash(token: string): string {
  return createHash("sha256").update(token, "utf-8").digest("hex");
}

export function loadFriendGrants(home: string): FriendGrantStore {
  const path = friendGrantsPath(home);
  if (!existsSync(path)) return { version: 1, grants: [] };
  if (lstatSync(path).isSymbolicLink()) throw new FriendGrantError("好友授权账本不能是符号链接");
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    backupCorrupt(path);
    throw new FriendGrantError("好友授权账本损坏，已备份，请检查后恢复");
  }
  if (!raw || typeof raw !== "object" || (raw as FriendGrantStore).version !== 1 ||
    !Array.isArray((raw as FriendGrantStore).grants)) {
    backupCorrupt(path);
    throw new FriendGrantError("好友授权账本格式无效，已备份");
  }
  return raw as FriendGrantStore;
}

export function saveFriendGrants(home: string, store: FriendGrantStore): void {
  const path = friendGrantsPath(home);
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new FriendGrantError("好友授权账本不能是符号链接");
  const tmp = join(dirname(path), `.friend-grants-${process.pid}-${Date.now()}`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(store, null, 2), null, "utf-8");
  } finally { closeSync(fd); }
  renameSync(tmp, path);
  try { rmSync(tmp, { force: true }); } catch { /* already renamed */ }
}

function recordGrantEvent(home: string, type: string, fields: Record<string, unknown>): void {
  try {
    const store = new RunStore(join(resolveNyraHome(home), "runs"));
    const state = store.create(`好友授权：${type}`, "friend-grant", process.cwd(), "readonly", 1, "running");
    store.appendEvent(state.run_id, type, fields);
    store.setStatus(state.run_id, "completed_unverified");
  } catch (err) { /* 证据写失败不破坏授权本身，但丢账要可见（第 44 批） */ warnAuditWriteFailure("好友授权证据（runs/events.jsonl）", err); }
}

function parseScopes(raw: unknown): GrantScope[] {
  if (!Array.isArray(raw)) throw new FriendGrantError(`scope 必须是列表（可选：${GRANT_SCOPES.join("、")}）`);
  const out: GrantScope[] = [];
  for (const s of raw) {
    if (typeof s !== "string" || !(GRANT_SCOPES as readonly string[]).includes(s)) {
      throw new FriendGrantError(`scope 不认 ${JSON.stringify(s)}（可选：${GRANT_SCOPES.join("、")}）`);
    }
    if (!out.includes(s as GrantScope)) out.push(s as GrantScope);
  }
  if (!out.length) throw new FriendGrantError("scope 不能为空：至少给一个能力");
  return out;
}

/**
 * 给一名已批准、未拉黑的好友签发 grant（机主操作）。返回 { grant, token }：
 * token 只在这里出现一次，调用方须当场交给对方、不要再存第二份；
 * 账本里只有 token 的哈希。同一 peer 可以有多条 grant（不同 scope 各一
 * 条，吊销时按条吊销，互不影响）。
 */
export function issueFriendGrant(home: string, peer: string, scope: unknown, ttlDays = GRANT_DEFAULT_TTL_DAYS): { grant: FriendGrant; token: string } {
  const scopes = parseScopes(scope);
  if (!Number.isInteger(ttlDays) || ttlDays < 1 || ttlDays > GRANT_MAX_TTL_DAYS) {
    throw new FriendGrantError(`grant 有效期只能是 1–${GRANT_MAX_TTL_DAYS} 天（默认 ${GRANT_DEFAULT_TTL_DAYS} 天）`);
  }
  const book = loadFriendBook(home);
  const entry = findFriend(book, peer);
  if (!entry) throw new FriendGrantError(`好友账本里没有 ${peer}：先加好友再签发授权`);
  if (!isFriend(entry)) throw new FriendGrantError(`${peer} 还不是好友（须先批准对方的请求）：授权只发给已批准、未拉黑的好友`);
  const token = `${GRANT_TOKEN_PREFIX}${randomBytes(24).toString("hex")}`;
  const now = Date.now();
  const grant: FriendGrant = {
    id: `grant_${randomBytes(6).toString("hex")}`,
    peer,
    scope: scopes,
    token_hash: tokenHash(token),
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + ttlDays * 24 * 3600 * 1000).toISOString(),
    revoked: false,
    revoked_at: null,
  };
  const store = loadFriendGrants(home);
  store.grants.push(grant);
  saveFriendGrants(home, store);
  appendPeerAudit(home, { action: "friend_grant_issued", peer, grant: grant.id, scope: scopes.join(",") });
  recordGrantEvent(home, "friend_grant_issued", { peer, grant_id: grant.id, scope: scopes.join(",") });
  // G-P2-2：grant 发放记进统一准入账本（只记 token 指纹，不记原文）。
  recordAdmission(home, { kind: "token_issued", actor: "owner", subject: peer, scope: scopes, token_fingerprint: grant.token_hash.slice(0, 12), detail: `grant ${grant.id}` });
  return { grant, token };
}

export interface VerifiedGrant {
  grant: FriendGrant;
  peer: string;
  scope: GrantScope[];
}

/**
 * 验一个 grant token：对得上哈希、没吊销、没过期才认。验不过返回 null
 * （不抛错：网关 404 路径上验不过就是“没有”，不值得抛错打断请求）。
 * scope 参数给了时还要精确匹配（没这个能力同样返回 null）。细
 * scope 不冒充粗 scope：只给了 mcp:read:answer 的 grant 按
 * "mcp:read" 验是 null——/mcp 入口不按单个 scope 验，而是验
 * token 后用 mcpReadToolsForScopes 算工具集（空集拒绝）。
 */
export function verifyFriendGrant(home: string, token: string, scope?: GrantScope): VerifiedGrant | null {
  if (typeof token !== "string" || !token.startsWith(GRANT_TOKEN_PREFIX)) return null;
  let store: FriendGrantStore;
  try {
    store = loadFriendGrants(home);
  } catch {
    return null;
  }
  const hash = tokenHash(token);
  // 第 51 批：哈希用 timingSafeEqual 比，且遍历全部 grant 不早退
  // （不泄露命中位置）；账本里哈希长度异常的条目跳过、不抛错。
  const hashBuf = Buffer.from(hash, "utf-8");
  let grant: FriendGrant | undefined;
  for (const g of store.grants) {
    if (typeof g.token_hash !== "string") continue;
    const stored = Buffer.from(g.token_hash, "utf-8");
    if (stored.length === hashBuf.length && timingSafeEqual(stored, hashBuf)) grant = g;
  }
  if (!grant || grant.revoked) return null;
  if (Date.parse(grant.expires_at) <= Date.now()) return null;
  if (scope && !grant.scope.includes(scope)) return null;
  return { grant, peer: grant.peer, scope: grant.scope };
}

/**
 * 吊销一条 grant（机主操作，须 --yes，CLI 层拦）：立即失效，只影响这一
 * 条——同一 peer 的其他 grant 与其他 peer 的 grant 都不受影响。
 */
export function revokeFriendGrant(home: string, grantId: string, by = "owner"): FriendGrant {
  const store = loadFriendGrants(home);
  const grant = store.grants.find((g) => g.id === grantId);
  if (!grant) throw new FriendGrantError(`没有这个授权：${grantId}`);
  if (grant.revoked) throw new FriendGrantError(`授权 ${grantId} 已经吊销过了`);
  grant.revoked = true;
  grant.revoked_at = nowIso();
  saveFriendGrants(home, store);
  appendPeerAudit(home, { action: "friend_grant_revoked", peer: grant.peer, grant: grant.id, by });
  recordGrantEvent(home, "friend_grant_revoked", { peer: grant.peer, grant_id: grant.id });
  // G-P2-2：grant 吊销记进统一准入账本（吊销本身照样立即生效）。
  recordAdmission(home, { kind: "token_revoked", actor: by, subject: grant.peer, token_fingerprint: grant.token_hash.slice(0, 12), detail: `grant ${grant.id}` });
  return grant;
}

export function listFriendGrants(home: string, peer?: string): FriendGrant[] {
  const all = loadFriendGrants(home).grants;
  return peer ? all.filter((g) => g.peer === peer) : all;
}

/** 一条 grant 现在还有效吗（没吊销、没过期）。 */
export function isGrantLive(grant: FriendGrant): boolean {
  return !grant.revoked && Date.parse(grant.expires_at) > Date.now();
}
