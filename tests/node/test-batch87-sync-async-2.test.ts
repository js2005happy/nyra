// tests/node/test-batch87-sync-async-2.test.ts — 第 87 批子任务 B 守卫。
//
// 86 批登记残余的同步调用方迁移：groupSession providerForBot、
// cli（群命令/vault/连接器/bot 绑定与 notifier）、connectors
// （gmail/shopify/slack 凭证面 + flows）、bot（token 解析/电脑绑定）、
// writeGate 全套 async 等价面。同步版保留兼容（清单外同步调用方
// tools/gateway/mailInbox/tasks/channels/team/agent/BotRunner 构造器/
// handleBotStatus 同步显示未切，残余在守卫里钉死），文案/口径逐字不变。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GroupStore } from "../../src/groups.ts";
import { createGroupSession, createGroupSessionAsync, getGroupSession } from "../../src/groupSession.ts";
import { Vault, vaultPath } from "../../src/vault.ts";
import {
  createGmailTransportAsync, getGmailStatus, getGmailStatusAsync, hasGmailTokensEntryAsync,
  loadGmailClientAsync, loadGmailTokens, loadGmailTokensAsync, persistGmailTokensAsync,
  GMAIL_VAULT_CLIENT_ENTRY, GMAIL_VAULT_TOKENS_ENTRY,
} from "../../src/connectors/gmail.ts";
import {
  createShopifyClientAsync, getShopifyStatusAsync, hasShopifyCredentialsEntryAsync,
  loadShopifyCredentialsAsync, SHOPIFY_VAULT_CREDENTIALS_ENTRY,
} from "../../src/connectors/shopify.ts";
import {
  createSlackClientAsync, getSlackStatusAsync, hasSlackCredentialsEntryAsync,
  loadSlackCredentialsAsync, SLACK_VAULT_CREDENTIALS_ENTRY,
} from "../../src/connectors/slack.ts";
import { resolveTelegramToken, resolveTelegramTokenAsync } from "../../src/bot/telegramToken.ts";
import {
  buildNotifierFromConfigAsync, resolveDiscordToken, resolveDiscordTokenAsync,
  resolveSlackTokens, resolveSlackTokensAsync, resolveWhatsAppCredentials,
  resolveWhatsAppCredentialsAsync,
} from "../../src/bot/index.ts";
import { resolveAgentWorkdirAsync, resolveBotComputerAsync } from "../../src/bot/binding.ts";
import { createComputerAsync, getComputerCredentialAsync } from "../../src/bot/computer.ts";
import { defaultSoul, saveSoul, setCharter } from "../../src/soul.ts";
import { createTeam } from "../../src/team.ts";
import {
  acquireWriteLease, acquireWriteLeaseAsync, checkWriteGate, checkWriteGateAsync,
  listWriteLeases, listWriteLeasesAsync, loadWriteGateStoreAsync, releaseAllWriterLeasesAsync,
  releaseWriteLeaseAsync, transferWriteLeaseAsync,
} from "../../src/writeGate.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

async function withEnv<T>(vars: Record<string, string | null>, fn: () => Promise<T>): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    saved.set(k, process.env[k]);
    if (v === null) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function makeVault(home: string, entries: Record<string, string>): Promise<void> {
  const vault = new Vault(vaultPath(home));
  await vault.initAsync("password87");
  for (const [name, value] of Object.entries(entries)) await vault.addAsync(name, value, true);
}

// ---- groupSession ----

test("batch87: createGroupSessionAsync 与同步版等价、旧会话暂停、缺房文案不变", async () => {
  const home = tmpHome("nyra-b87-gs-");
  const store = await GroupStore.openAsync(join(home, "groups"), { home });
  await store.createAsync("room-1", "测试房间", ["bot-a", "bot-b"].map((id) => ({
    id, name: id, role: "群聊成员", instructions: `你是 ${id}`,
  })));
  const first = await createGroupSessionAsync(home, "room-1");
  expect(first.session.status).toBe("open");
  expect(first.session.members.filter((m) => m.kind === "bot").map((m) => m.id)).toEqual(["bot-a", "bot-b"]);
  expect(first.pausedPrevious).toEqual([]);
  const second = await createGroupSessionAsync(home, "room-1", { store });
  expect(second.pausedPrevious).toEqual([first.session.id]);
  expect(getGroupSession(home, first.session.id).status).toBe("paused");
  await expect(createGroupSessionAsync(home, "no-such-room", { store })).rejects.toThrow("群 no-such-room 不存在");
  await expect(createGroupSessionAsync(home, "room-1", { store, circle: "nope" })).rejects.toThrow("没有这个信任圈：nope");
  // 同步版保留兼容且行为不变。
  expect(createGroupSession(home, "room-1", { store }).session.status).toBe("open");
});

// ---- connectors ----

test("batch87: gmail async 凭证面与同步版等价、错误文案不变", async () => {
  const home = tmpHome("nyra-b87-gmail-");
  const cfg = { connectors: { gmail: { enabled: true } } };
  await withEnv({ NYRA_VAULT_PASSWORD: null }, async () => {
    expect(await loadGmailTokensAsync(home)).toBeNull();
    expect(await hasGmailTokensEntryAsync(home)).toBe(false);
    await expect(createGmailTransportAsync(home, {})).rejects.toThrow(
      "Gmail 连接器未启用：先运行 nyra gmail auth 完成授权（授权成功会自动启用）");
    await expect(createGmailTransportAsync(home, cfg)).rejects.toThrow(
      "Gmail 未授权：密码箱里没有 token，请运行 nyra gmail auth");
  });
  await makeVault(home, {
    [GMAIL_VAULT_TOKENS_ENTRY]: JSON.stringify({
      access_token: "at", refresh_token: "rt", expires_at: 123, email: "a@example.com",
    }),
    [GMAIL_VAULT_CLIENT_ENTRY]: JSON.stringify({ client_id: "cid", client_secret: "cs" }),
  });
  await withEnv({ NYRA_VAULT_PASSWORD: "password87" }, async () => {
    expect(await loadGmailTokensAsync(home)).toEqual(loadGmailTokens(home));
    expect((await loadGmailClientAsync(home))?.client_id).toBe("cid");
    expect(await hasGmailTokensEntryAsync(home)).toBe(true);
    expect(await getGmailStatusAsync(home, cfg)).toEqual(getGmailStatus(home, cfg));
    expect(await persistGmailTokensAsync(home, {
      access_token: "at2", refresh_token: "rt", expires_at: 456,
    })).toBe(true);
    expect((await loadGmailTokensAsync(home))?.access_token).toBe("at2");
  });
  await withEnv({ NYRA_VAULT_PASSWORD: null }, async () => {
    expect(await persistGmailTokensAsync(home, {
      access_token: "at3", refresh_token: "rt", expires_at: 789,
    })).toBe(false);
  });
});

test("batch87: shopify/slack async 凭证面与错误文案不变", async () => {
  const home = tmpHome("nyra-b87-shop-slack-");
  await withEnv({ NYRA_VAULT_PASSWORD: null }, async () => {
    expect(await loadShopifyCredentialsAsync(home)).toBeNull();
    expect(await loadSlackCredentialsAsync(home)).toBeNull();
    expect(await hasShopifyCredentialsEntryAsync(home)).toBe(false);
    expect(await hasSlackCredentialsEntryAsync(home)).toBe(false);
    await expect(createShopifyClientAsync(home, {})).rejects.toThrow(
      "Shopify 连接器未启用：先运行 nyra shopify auth 完成授权（授权成功会自动启用）");
    await expect(createSlackClientAsync(home, { connectors: { slack: { enabled: true } } })).rejects.toThrow(
      "Slack 未授权：密码箱里没有凭证，请运行 nyra slack auth");
  });
  await makeVault(home, {
    [SHOPIFY_VAULT_CREDENTIALS_ENTRY]: JSON.stringify({ shop: "demo", access_token: "shpat_x" }),
    [SLACK_VAULT_CREDENTIALS_ENTRY]: JSON.stringify({ token: "xoxb-x", team: "ws" }),
  });
  await withEnv({ NYRA_VAULT_PASSWORD: "password87" }, async () => {
    expect(await loadShopifyCredentialsAsync(home)).toEqual({ shop: "demo.myshopify.com", accessToken: "shpat_x" });
    expect(await loadSlackCredentialsAsync(home)).toEqual({ token: "xoxb-x", team: "ws" });
    expect((await getShopifyStatusAsync(home, { connectors: { shopify: { enabled: true } } })).shop)
      .toBe("demo.myshopify.com");
    expect((await getSlackStatusAsync(home, { connectors: { slack: { enabled: true } } })).team).toBe("ws");
    expect(await createShopifyClientAsync(home, { connectors: { shopify: { enabled: true } } })).toBeTruthy();
    expect(await createSlackClientAsync(home, { connectors: { slack: { enabled: true } } })).toBeTruthy();
  });
});

// ---- bot token / 绑定 ----

test("batch87: bot token async 解析与同步版等价（三来源顺序不变）", async () => {
  const home = tmpHome("nyra-b87-bot-token-");
  const clear = {
    TELEGRAM_BOT_TOKEN: null, DISCORD_BOT_TOKEN: null,
    SLACK_APP_TOKEN: null, SLACK_BOT_TOKEN: null,
    WHATSAPP_ACCESS_TOKEN: null, WHATSAPP_PHONE_NUMBER_ID: null, WHATSAPP_APP_SECRET: null,
    NYRA_VAULT_PASSWORD: null,
  };
  await withEnv(clear, async () => {
    expect(await resolveTelegramTokenAsync(home)).toEqual(resolveTelegramToken(home));
    expect(await resolveDiscordTokenAsync(home)).toEqual(resolveDiscordToken(home));
    expect(await resolveSlackTokensAsync(home)).toEqual(resolveSlackTokens(home));
    expect(await resolveWhatsAppCredentialsAsync(home)).toEqual(resolveWhatsAppCredentials(home));
  });
  await makeVault(home, {
    TELEGRAM_BOT_TOKEN: "tg-vault", DISCORD_BOT_TOKEN: "dc-vault",
    SLACK_APP_TOKEN: "xapp-v", SLACK_BOT_TOKEN: "xoxb-v",
    WHATSAPP_ACCESS_TOKEN: "wa-v", WHATSAPP_PHONE_NUMBER_ID: "12345",
  });
  await withEnv({ ...clear, NYRA_VAULT_PASSWORD: "password87" }, async () => {
    expect(await resolveTelegramTokenAsync(home)).toEqual({ token: "tg-vault", source: "vault" });
    expect(await resolveDiscordTokenAsync(home)).toEqual({ token: "dc-vault", source: "vault" });
    expect(await resolveSlackTokensAsync(home)).toEqual({ appToken: "xapp-v", botToken: "xoxb-v", source: "vault" });
    const wa = await resolveWhatsAppCredentialsAsync(home);
    expect(wa.token).toBe("wa-v");
    expect(wa.source).toBe("vault");
  });
  await withEnv({ ...clear, TELEGRAM_BOT_TOKEN: "tg-env" }, async () => {
    expect(await resolveTelegramTokenAsync(home)).toEqual({ token: "tg-env", source: "env" });
  });
  // notifier 未开时 async 版同样回 null（不碰连接器来源）。
  expect(await buildNotifierFromConfigAsync(home, {})).toBeNull();
});

test("batch87: 电脑绑定 async 面口径不变（没 Soul 降级、文案不变）", async () => {
  const home = tmpHome("nyra-b87-binding-");
  expect(await resolveBotComputerAsync(home, "ghost1")).toBeNull();
  expect(await resolveAgentWorkdirAsync(home, "ghost1", "/fallback"))
    .toEqual({ workdir: "/fallback", computerId: null });
  expect(await resolveAgentWorkdirAsync(home, null, "/fallback"))
    .toEqual({ workdir: "/fallback", computerId: null });
  await expect(createComputerAsync(home, { agent: "ghost1" })).rejects.toThrow(
    "agent ghost1 还没有 Soul 身份，先 nyra soul init ghost1 建身份，电脑才能挂上去");
  saveSoul(home, defaultSoul("bot1"));
  const binding = await resolveBotComputerAsync(home, "bot1");
  expect(binding?.created).toBe(true);
  const again = await resolveBotComputerAsync(home, "bot1");
  expect(again?.created).toBe(false);
  expect(again?.computer.id).toBe(binding?.computer.id);
  expect(await getComputerCredentialAsync(home, binding!.computer.id, "nope")).toBeNull();
});

// ---- writeGate ----

function charter(own: string): Record<string, unknown> {
  return { own, sources: ["任务板"], output: "以结论开头", approval: "对外发送前须人批", stop: "缺数据时停下问人" };
}

test("batch87: writeGate async 全套与同步版互通、文案不变", async () => {
  const home = tmpHome("nyra-b87-gate-");
  for (const agent of ["chief1", "member1", "member2"]) {
    saveSoul(home, defaultSoul(agent));
    setCharter(home, agent, charter(agent));
  }
  const team = createTeam(home, { name: "alpha", chief: "chief1", members: ["member1", "member2"] });

  // 查门：参谋长 grantOnWrite、成员拒绝文案逐字一致。
  expect(await checkWriteGateAsync(home, team.id, "out.txt", "chief1"))
    .toEqual({ decision: "allow", holder: "chief1", grantOnWrite: true });
  const deny = await checkWriteGateAsync(home, team.id, "out.txt", "member1");
  expect(deny.decision).toBe("deny");
  if (deny.decision === "deny") {
    expect(deny.reason).toContain("文件 out.txt 的写者名额在参谋长 chief1 手里");
  }
  expect(await checkWriteGateAsync(home, team.id, "../escape.txt", "member1"))
    .toEqual({ decision: "allow", holder: "member1" });
  await expect(checkWriteGateAsync(home, "team_nope", "out.txt", "chief1"))
    .rejects.toThrow("找不到团队 team_nope");

  // async 申请 → 同步查门/列举看得见（同一把锁、同一账本）。
  expect(await acquireWriteLeaseAsync(home, team.id, "out.txt", "chief1", "chief1"))
    .toEqual({ granted: true, holder: "chief1" });
  expect(checkWriteGate(home, team.id, "out.txt", "member1").decision).toBe("deny");
  expect(listWriteLeases(home, team.id).map((l) => l.holder)).toEqual(["chief1"]);
  const conflict = await acquireWriteLeaseAsync(home, team.id, "out.txt", "member1", "chief1");
  expect(conflict).toEqual({ granted: false, holder: "chief1", reason: "文件 out.txt 的写者名额在 chief1 手里" });

  // 移交/归还/全释放 async，同步版互通。
  expect(await transferWriteLeaseAsync(home, team.id, "out.txt", "chief1", "member1", "chief1"))
    .toEqual({ granted: true, holder: "member1" });
  expect((await listWriteLeasesAsync(home, team.id))[0]?.holder).toBe("member1");
  expect(await releaseWriteLeaseAsync(home, team.id, "out.txt", "member2")).toBe(false);
  expect(await releaseWriteLeaseAsync(home, team.id, "out.txt", "member1")).toBe(true);
  expect(acquireWriteLease(home, team.id, "a.txt", "member1", "chief1").granted).toBe(true);
  expect(await releaseAllWriterLeasesAsync(home, team.id, "member1")).toBe(1);
  expect(await listWriteLeasesAsync(home, team.id)).toEqual([]);
  await expect(transferWriteLeaseAsync(home, "team_nope", "x.txt", "a", "b", "chief1"))
    .rejects.toThrow("找不到团队 team_nope");
});

test("batch87: writeGate async 账本损坏先备份再抛、文案不变", async () => {
  const home = tmpHome("nyra-b87-gate-corrupt-");
  writeFileSync(join(home, "write-gate.json"), "{坏 json");
  await expect(loadWriteGateStoreAsync(home)).rejects.toThrow("单写者门账本损坏，已备份，请检查后恢复");
  const home2 = tmpHome("nyra-b87-gate-format-");
  writeFileSync(join(home2, "write-gate.json"), JSON.stringify({ version: 2, leases: [] }));
  await expect(loadWriteGateStoreAsync(home2)).rejects.toThrow("单写者门账本格式无效，已备份");
});

// ---- 生产调用已切 + 残余钉死 ----

test("batch87: cli/groupSession/connectors/bot 生产同步调用已切 async", () => {
  const gs = read("src/groupSession.ts");
  expect(gs).toContain("await store.providerForBotAsync(bot)");
  expect(gs).not.toContain(".providerForBot(bot)");
  expect(gs).toContain("export async function createGroupSessionAsync");
  // 同步 createGroupSession 内部仍是唯一 new GroupStore/store.get（兼容面）。
  expect(gs.match(/\bnew GroupStore\(/g)).toHaveLength(1);
  expect(gs.match(/\bstore\.get\(/g)).toHaveLength(1);

  const cli = read("src/cli.ts");
  expect(cli).toContain("await GroupStore.openAsync(");
  expect(cli).not.toContain("new GroupStore(");
  expect(cli).not.toContain("store.listRooms()");
  expect(cli).not.toContain("store.create(roomId");
  expect(cli).not.toContain("store.get(roomId)");
  expect(cli).toContain("await sessMod.createGroupSessionAsync(");
  expect(cli).not.toMatch(/\bvault\.(?:exists|unlock|get|add|remove|init|listNames|changePassword)\(/);
  expect(cli).not.toMatch(/\b(?:getGmailStatus|createGmailTransport|hasGmailTokensEntry|getShopifyStatus|createShopifyClient|getSlackStatus|createSlackClient)\(/);
  expect(cli).toContain("await resolveAgentWorkdirAsync(");
  expect(cli).toContain("await buildNotifierFromConfigAsync(");

  const flows = read("src/connectors/flows.ts");
  expect(flows).toContain("await createGmailTransportAsync(");
  expect(flows).toContain("await createShopifyClientAsync(");

  const tg = read("src/bot/telegramToken.ts");
  // async 解析不再回落同步版（同步版只剩 describe 显示在用）。
  expect(tg.match(/\bresolveTelegramToken\(home\)/g)).toHaveLength(1);
  const botIndex = read("src/bot/index.ts");
  expect(botIndex).toContain("await resolveSlackTokensAsync(resolvedHome)");
  expect(botIndex).toContain("await resolveWhatsAppCredentialsAsync(resolvedHome)");
  expect(botIndex).toContain("await resolveDiscordTokenAsync(resolvedHome)");
});

test("batch87: 同步兼容面保留、残余调用方钉死不回潮", () => {
  // 同步双生都还在（真拆前须确认无外部同步调用方）。
  for (const [file, names] of [
    ["src/connectors/gmail.ts", ["loadGmailTokens", "persistGmailTokens", "hasGmailTokensEntry", "getGmailStatus", "createGmailTransport"]],
    ["src/connectors/shopify.ts", ["loadShopifyCredentials", "hasShopifyCredentialsEntry", "getShopifyStatus", "createShopifyClient"]],
    ["src/connectors/slack.ts", ["loadSlackCredentials", "hasSlackCredentialsEntry", "getSlackStatus", "createSlackClient"]],
    ["src/bot/index.ts", ["resolveDiscordToken", "resolveSlackTokens", "resolveWhatsAppCredentials", "buildNotifierFromConfig"]],
    ["src/bot/binding.ts", ["resolveBotComputer", "resolveAgentWorkdir"]],
    ["src/bot/computer.ts", ["createComputer", "getComputerCredential"]],
    ["src/writeGate.ts", ["acquireWriteLease", "releaseWriteLease", "transferWriteLease", "checkWriteGate", "listWriteLeases", "releaseAllWriterLeases"]],
  ] as const) {
    const src = read(file);
    for (const name of names) {
      expect(src, `${file}:${name}`).toContain(`export function ${name}(`);
      expect(src, `${file}:${name}Async`).toContain(`export async function ${name}Async(`);
    }
  }
  // 残余：BotRunner 构造器同步 getTeam 一处、handleBotStatus 同步显示三处。
  const botIndex = read("src/bot/index.ts");
  expect(botIndex.match(/\bgetTeam\(/g)).toHaveLength(1);
  expect(botIndex.match(/\bresolveSlackTokens\(resolvedHome\)/g)).toHaveLength(1);
  expect(botIndex.match(/\bresolveWhatsAppCredentials\(resolvedHome\)/g)).toHaveLength(1);
  expect(botIndex.match(/\bresolveDiscordToken\(resolvedHome\)/g)).toHaveLength(1);
  // writeGate 同步 getTeam 只剩同步三件内部，async 面走 getTeamAsync。
  const wg = read("src/writeGate.ts");
  expect(wg.match(/\bgetTeam\(home, teamId\)/g)).toHaveLength(3);
  expect(wg.match(/\bgetTeamAsync\(home, teamId\)/g)).toHaveLength(3);
});
