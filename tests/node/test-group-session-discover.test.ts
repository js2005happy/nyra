// tests/node/test-group-session-discover.test.ts — 群内名片发现 + 一键加好友批。
// 全部用临时 home 与假 fetch/假账本，不调真实模型、不联网。
import { test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GroupStore } from "../../src/groups.ts";
import {
  createGroupSession,
  discoverAndInviteToSession,
  getGroupSession,
  inviteToSession,
} from "../../src/groupSession.ts";
import { generateSigningKeypair, signAgentCard } from "../../src/cardSignature.ts";
import { loadPeerDiscovery } from "../../src/peerDiscovery.ts";
import { createCircle, inviteToCircle } from "../../src/circles.ts";
import { loadFriendBook, saveFriendBook, type FriendBook } from "../../src/peerCard.ts";
import { TOOL_SCHEMAS } from "../../src/tools.ts";

function tmpHome(): string {
  return mkdtempSync(join(tmpdir(), "nyra-group-session-discover-"));
}

function makeRoom(home: string, bots = ["bot-a", "bot-b"], roomId = "room-1"): GroupStore {
  const store = new GroupStore(join(home, "groups"), { home });
  store.create(roomId, "测试房间", bots.map((id) => ({
    id,
    name: id,
    role: "测试",
    instructions: `你是测试机器人 ${id}。`,
  })));
  return store;
}

/** 一张签好的测试名片（JSON 文本）。 */
function signedCardText(name: string, opts: { description?: string; skills?: Array<{ id: string; name: string; description: string }> } = {}): string {
  const keypair = generateSigningKeypair();
  const card = {
    name,
    description: opts.description ?? "受邀测试机器人",
    url: "http://127.0.0.1:9/mcp",
    version: "1.0",
    skills: opts.skills ?? [],
    authentication: { schemes: ["bearer"] },
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ["text"],
    defaultOutputModes: ["text"],
    endpoints: { mcp: "http://127.0.0.1:9/mcp" },
  };
  const sig = signAgentCard(card, keypair);
  return JSON.stringify({ ...card, signature: sig.jws, public_key: sig.publicKey });
}

/** 没签名的同款名片（JSON 文本）。 */
function unsignedCardText(name: string): string {
  return JSON.stringify({
    name,
    description: "受邀测试机器人",
    url: "http://127.0.0.1:9/mcp",
    version: "1.0",
    skills: [],
    authentication: { schemes: ["bearer"] },
    endpoints: { mcp: "http://127.0.0.1:9/mcp" },
  });
}

function fetchDepsFor(text: string) {
  return {
    fetchFn: async () => ({ ok: true, status: 200, text: async () => text }),
  };
}

/** 直接写好友账本 seeding（抄 test-circles-34 的套路，不走带审计的 invite）。 */
function seedFriend(home: string, name: string): void {
  const now = new Date().toISOString();
  let book: FriendBook;
  try {
    book = loadFriendBook(home);
  } catch {
    book = { version: 1, friends: [], circles: [{ name: "default", created_at: now }] };
  }
  book.friends.push({
    name,
    url: "http://127.0.0.1:9/mcp",
    card_hash: "seed",
    circle: "default",
    tier: "readonly",
    outbound: "accepted",
    inbound: "accepted",
    blocked: false,
    code_hash: null,
    created_at: now,
    updated_at: now,
  });
  saveFriendBook(home, book);
}

test("GroupSessionDiscover.test_discover_and_invite_one_step", async () => {
  const home = tmpHome();
  try {
    const store = makeRoom(home);
    const session = createGroupSession(home, "room-1", { store }).session;
    const { member, discovered } = await discoverAndInviteToSession(home, session.id, "http://127.0.0.1:9/mcp", {
      fetchDeps: fetchDepsFor(signedCardText("Card Bot")),
    });
    expect(member.id).toBe("card-bot");
    expect(member.invited).toBe(true);
    expect(discovered.name).toBe("Card Bot");
    expect(discovered.signature).toBe("verified");
    expect(discovered.key_fp).toBeTruthy();
    expect(getGroupSession(home, session.id).members.map((m) => m.id)).toContain("card-bot");
    // 发现账本里有记录（同一地址只记一条）。
    const ledger = loadPeerDiscovery(home);
    expect(ledger.peers.length).toBe(1);
    expect(ledger.peers[0].url).toBe("http://127.0.0.1:9");
    expect(ledger.peers[0].signature).toBe("verified");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("GroupSessionDiscover.test_unsigned_card_rejected", async () => {
  const home = tmpHome();
  try {
    const store = makeRoom(home);
    const session = createGroupSession(home, "room-1", { store }).session;
    await expect(discoverAndInviteToSession(home, session.id, "http://127.0.0.1:9/mcp", {
      fetchDeps: fetchDepsFor(unsignedCardText("Card Bot")),
    })).rejects.toThrow("没签名");
    // 拒绝不记账、不进会话。
    expect(loadPeerDiscovery(home).peers.length).toBe(0);
    expect(getGroupSession(home, session.id).members.map((m) => m.id)).not.toContain("card-bot");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("GroupSessionDiscover.test_tampered_signature_rejected", async () => {
  const home = tmpHome();
  try {
    const store = makeRoom(home);
    const session = createGroupSession(home, "room-1", { store }).session;
    const tampered = signedCardText("Card Bot").replace("受邀测试机器人", "受邀测试机器人X");
    await expect(discoverAndInviteToSession(home, session.id, "http://127.0.0.1:9/mcp", {
      fetchDeps: fetchDepsFor(tampered),
    })).rejects.toThrow("验不过");
    expect(loadPeerDiscovery(home).peers.length).toBe(0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("GroupSessionDiscover.test_invite_by_url_now_verifies", async () => {
  const home = tmpHome();
  try {
    const store = makeRoom(home);
    const session = createGroupSession(home, "room-1", { store }).session;
    // 无签名 URL 邀请现在拒绝（以前直接抓卡）。
    await expect(inviteToSession(home, session.id, "http://127.0.0.1:9/mcp", {
      fetchDeps: fetchDepsFor(unsignedCardText("Card Bot")),
    })).rejects.toThrow("没签名");
    // 签好的能进，且发现账本里留了记录。
    const member = await inviteToSession(home, session.id, "http://127.0.0.1:9/mcp", {
      fetchDeps: fetchDepsFor(signedCardText("Card Bot")),
    });
    expect(member.id).toBe("card-bot");
    expect(loadPeerDiscovery(home).peers.length).toBe(1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("GroupSessionDiscover.test_circle_admission_friend_in_circle", async () => {
  const home = tmpHome();
  try {
    seedFriend(home, "colleague");
    createCircle(home, "work");
    inviteToCircle(home, { circle: "work", identity: "colleague" });
    const store = makeRoom(home);
    const session = createGroupSession(home, "room-1", { store, circle: "work" }).session;
    // 圈内好友按好友名邀请能进。
    const member = await inviteToSession(home, session.id, "colleague", {
      fetchDeps: fetchDepsFor(signedCardText("Card Bot")),
    });
    expect(member.id).toBe("card-bot");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("GroupSessionDiscover.test_circle_admission_friend_outside_circle", async () => {
  const home = tmpHome();
  try {
    seedFriend(home, "colleague");
    createCircle(home, "work");
    const store = makeRoom(home);
    const session = createGroupSession(home, "room-1", { store, circle: "work" }).session;
    // 圈外好友拒绝，带上可操作指引。
    await expect(inviteToSession(home, session.id, "colleague", {
      fetchDeps: fetchDepsFor(signedCardText("Card Bot")),
    })).rejects.toThrow("nyra circle invite work colleague");
    expect(getGroupSession(home, session.id).members.map((m) => m.id)).not.toContain("card-bot");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("GroupSessionDiscover.test_circle_admission_url_stranger", async () => {
  const home = tmpHome();
  try {
    createCircle(home, "work");
    const store = makeRoom(home);
    const session = createGroupSession(home, "room-1", { store, circle: "work" }).session;
    // URL 陌生人进圈会话拒绝（发现本身已完成，账本留记录；邀请没进）。
    await expect(discoverAndInviteToSession(home, session.id, "http://127.0.0.1:9/mcp", {
      fetchDeps: fetchDepsFor(signedCardText("Card Bot")),
    })).rejects.toThrow("还不是好友");
    expect(loadPeerDiscovery(home).peers.length).toBe(1);
    expect(getGroupSession(home, session.id).members.map((m) => m.id)).not.toContain("card-bot");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("GroupSessionDiscover.test_circle_admission_url_existing_friend_in_circle", async () => {
  const home = tmpHome();
  try {
    seedFriend(home, "colleague");
    createCircle(home, "work");
    inviteToCircle(home, { circle: "work", identity: "colleague" });
    const store = makeRoom(home);
    const session = createGroupSession(home, "room-1", { store, circle: "work" }).session;
    // 已是好友且在圈里：按 URL 邀请也能进（按地址找到好友名再查圈）。
    const member = await inviteToSession(home, session.id, "http://127.0.0.1:9/mcp", {
      fetchDeps: fetchDepsFor(signedCardText("Card Bot")),
    });
    expect(member.id).toBe("card-bot");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("GroupSessionDiscover.test_default_circle_no_check", async () => {
  const home = tmpHome();
  try {
    const store = makeRoom(home);
    const session = createGroupSession(home, "room-1", { store }).session;
    // 默认圈不检查：URL 陌生人直接进。
    const member = await inviteToSession(home, session.id, "http://127.0.0.1:9/mcp", {
      fetchDeps: fetchDepsFor(signedCardText("Card Bot")),
    });
    expect(member.id).toBe("card-bot");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("GroupSessionDiscover.test_discover_cap_refuses_before_ledger", async () => {
  const home = tmpHome();
  try {
    const store = makeRoom(home, ["bot-a", "bot-b", "bot-c", "bot-d", "bot-e", "bot-f"]);
    const session = createGroupSession(home, "room-1", { store }).session;
    await expect(discoverAndInviteToSession(home, session.id, "http://127.0.0.1:9/mcp", {
      fetchDeps: fetchDepsFor(signedCardText("Card Bot")),
    })).rejects.toThrow("到上限了");
    // 上限拒绝在发现之前，不写发现账本。
    expect(loadPeerDiscovery(home).peers.length).toBe(0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("GroupSessionDiscover.test_tool_registered", () => {
  const names = TOOL_SCHEMAS.map((s) => (s.function as { name: string }).name);
  expect(names).toContain("group_session_discover");
  expect(names.length).toBe(64);
});

// ---- CLI 冒烟：discover 只验用法（真发现要联网，CLI 没有假 fetch 注入） ----

const CLI = join(import.meta.dir, "../../src/cli.ts");

async function runCli(args: string[], home: string, workdir: string): Promise<{ code: number; out: string }> {
  const proc = Bun.spawn([process.execPath, CLI, ...args, "--workdir", workdir], {
    env: { ...process.env, NYRA_HOME: home, NYRA_CONFIG: join(home, "config.json"), NYRA_LAZY_TOOLS: "0" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = await new Response(proc.stdout).text();
  const err = await new Response(proc.stderr).text();
  const code = await proc.exited;
  return { code, out: out + err };
}

test("GroupSessionDiscover.test_cli_discover_usage", async () => {
  const home = tmpHome();
  const workdir = tmpHome();
  try {
    let r = await runCli(["group", "session", "--help"], home, workdir);
    expect(r.out).toContain("discover <会话> <地址>");
    // 缺参不走 runCli（它会把 --workdir 追加成位置参数，缺参分支拿不到空 argv）。
    const proc = Bun.spawn([process.execPath, CLI, "group", "session", "discover"], {
      env: { ...process.env, NYRA_HOME: home, NYRA_CONFIG: join(home, "config.json"), NYRA_LAZY_TOOLS: "0" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const out = await new Response(proc.stdout).text();
    const err = await new Response(proc.stderr).text();
    const code = await proc.exited;
    expect(code).toBe(2);
    expect(out + err).toContain("nyra group session discover <会话> <地址>");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(workdir, { recursive: true, force: true });
  }
});
