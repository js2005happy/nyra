// tests/node/test-telegram-pairing.test.ts — 第 5 批：Telegram 配对码 + allowlist。
// 全部用临时 home，不联网、不用真 token。配对码只在内存里比对，不写进断言输出。
import { test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bindTelegramChat,
  consumePairingCode,
  generatePairingCode,
  hasBoundOwner,
  isTelegramChatAllowed,
  issuePairingCode,
  loadTelegramAllowlist,
  readPendingPairingCode,
  telegramCanApprove,
  telegramRoleFor,
  unbindTelegramChat,
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_TTL_MS,
} from "../../src/bot/telegramPairing.ts";
import { botPolicyFromConfig, sessionKeyFor, type ChannelAdapter, type InboundMessage, type OutgoingMessage } from "../../src/bot/types.ts";
import { BotRunner, type AgentRunResult } from "../../src/bot/index.ts";

function tempHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

class FakeAdapter implements ChannelAdapter {
  readonly channel = "telegram" as const;
  botUsername: string | null = "FakeBot";
  sent: string[] = [];
  async getMe(): Promise<{ id: number; username: string | null }> {
    return { id: 1, username: "FakeBot" };
  }
  async pollOnce(): Promise<InboundMessage[]> {
    return [];
  }
  async sendText(msg: OutgoingMessage): Promise<string> {
    this.sent.push(msg.text);
    return String(this.sent.length);
  }
}

test("配对码格式：6 位、只用去歧义字母数字（无 0/O/1/I/L）", () => {
  for (let i = 0; i < 20; i++) {
    const code = generatePairingCode();
    expect(code.length).toBe(6);
    for (const ch of code) expect(PAIRING_CODE_ALPHABET).toContain(ch);
    expect(code).not.toMatch(/[01OIL]/);
  }
});

test("发码：10 分钟有效；发新码旧码作废", () => {
  const home = tempHome("nyra-b5-pair-");
  try {
    const first = issuePairingCode(home, 1000);
    expect(first.expiresAt - first.createdAt).toBe(PAIRING_CODE_TTL_MS);
    expect(readPendingPairingCode(home, 2000)?.code).toBe(first.code);
    const second = issuePairingCode(home, 2000);
    expect(second.code).not.toBe(first.code);
    const policy = botPolicyFromConfig({});
    // 旧码已作废：发来的旧码按不匹配处理，不绑定。
    expect(consumePairingCode(home, first.code, "7", "7", policy, 3000)).toEqual({ ok: false, reason: "mismatch" });
    expect(loadTelegramAllowlist(home).chats).toEqual([]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("消费配对码：第一个绑定的 chat 成 owner，之后的是 member；码一次性", () => {
  const home = tempHome("nyra-b5-pair-");
  try {
    const policy = botPolicyFromConfig({});
    const first = issuePairingCode(home, 1000);
    const r1 = consumePairingCode(home, first.code.toLowerCase(), "7", "7", policy, 2000);
    expect(r1).toEqual({ ok: true, role: "owner" });
    expect(hasBoundOwner(home)).toBe(true);
    // 码已作废：再发一次按无码处理。
    expect(consumePairingCode(home, first.code, "7", "7", policy, 3000)).toEqual({ ok: false, reason: "no-code" });
    const second = issuePairingCode(home, 4000);
    const r2 = consumePairingCode(home, ` ${second.code} `, "8", "8", policy, 5000);
    expect(r2).toEqual({ ok: true, role: "member" });
    expect(loadTelegramAllowlist(home).chats.map((c) => [c.chatId, c.role])).toEqual([["7", "owner"], ["8", "member"]]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("消费配对码：过期与错码、无码都不绑定", () => {
  const home = tempHome("nyra-b5-pair-");
  try {
    const policy = botPolicyFromConfig({});
    expect(consumePairingCode(home, "AAAAAA", "7", "7", policy, 1000)).toEqual({ ok: false, reason: "no-code" });
    const issued = issuePairingCode(home, 1000);
    expect(consumePairingCode(home, "ZZZZZZ", "7", "7", policy, 2000)).toEqual({ ok: false, reason: "mismatch" });
    expect(consumePairingCode(home, issued.code, "7", "7", policy, 1000 + PAIRING_CODE_TTL_MS + 1000))
      .toEqual({ ok: false, reason: "expired" });
    expect(loadTelegramAllowlist(home).chats).toEqual([]);
    // 过期后读待用码返回 null。
    expect(readPendingPairingCode(home, 1000 + PAIRING_CODE_TTL_MS + 1000)).toBe(null);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("门：config 里配的 owner/admins/members 不用配对；绑定的 chat 放行；未绑定的拦住", () => {
  const home = tempHome("nyra-b5-pair-");
  try {
    const policy = botPolicyFromConfig({ bot: { owner: "100", admins: ["200"], members: ["300"] } });
    expect(isTelegramChatAllowed(home, "100", "100", policy)).toBe(true);
    expect(isTelegramChatAllowed(home, "999", "200", policy)).toBe(true);
    expect(isTelegramChatAllowed(home, "999", "300", policy)).toBe(true);
    expect(isTelegramChatAllowed(home, "7", "7", policy)).toBe(false);
    bindTelegramChat(home, "7", "member", "cli", "cli");
    expect(isTelegramChatAllowed(home, "7", "7", policy)).toBe(true);
    // config 里配了 owner 时，配对绑定的第一个 chat 不再是 owner。
    const issued = issuePairingCode(home, 1000);
    expect(consumePairingCode(home, issued.code, "8", "8", policy, 2000)).toEqual({ ok: true, role: "member" });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("动态角色：config 优先，再看账本，都没有是 guest", () => {
  const home = tempHome("nyra-b5-pair-");
  try {
    const policy = botPolicyFromConfig({ bot: { owner: "100", admins: ["200"], members: ["300"] } });
    bindTelegramChat(home, "7", "member", "cli", "cli");
    bindTelegramChat(home, "8", "owner", "cli", "cli");
    expect(telegramRoleFor(home, "100", "100", policy)).toBe("owner");
    expect(telegramRoleFor(home, "999", "200", policy)).toBe("admin");
    expect(telegramRoleFor(home, "999", "300", policy)).toBe("member");
    expect(telegramRoleFor(home, "7", "7", policy)).toBe("member");
    expect(telegramRoleFor(home, "8", "8", policy)).toBe("owner");
    expect(telegramRoleFor(home, "9", "9", policy)).toBe("guest");
    // config 优先于账本：chat 绑了 member，但发信人是 config admin。
    expect(telegramRoleFor(home, "7", "200", policy)).toBe("admin");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("审批白名单：私聊里绑定的 owner/admin 能批，member 不能；群聊不认账本角色", () => {
  const home = tempHome("nyra-b5-pair-");
  try {
    const policy = botPolicyFromConfig({ bot: { owner: "100", admins: ["200"] } });
    bindTelegramChat(home, "7", "owner", "cli", "cli");
    bindTelegramChat(home, "8", "member", "cli", "cli");
    expect(telegramCanApprove(home, "7", "7", policy)).toBe(true);
    expect(telegramCanApprove(home, "8", "8", policy)).toBe(false);
    expect(telegramCanApprove(home, "9", "9", policy)).toBe(false);
    // 群聊：chatId 不等于 senderId 时账本角色不算数。
    expect(telegramCanApprove(home, "7", "-100", policy)).toBe(false);
    // 群聊里 config 的 admin 照样能批。
    expect(telegramCanApprove(home, "200", "-100", policy)).toBe(true);
    expect(telegramCanApprove(home, "100", "-100", policy)).toBe(true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("配对门默认不开：直接构造的 runner 不拦未绑定消息；只在直接启动时开", async () => {
  const home = tempHome("nyra-b5-pair-");
  try {
    const msg: InboundMessage = {
      channel: "telegram",
      chatId: "7",
      threadId: null,
      senderId: "7",
      senderRole: "member",
      isMentioned: false,
      messageId: "1",
      text: "/help",
      attachments: [],
      chatType: "private",
      timestamp: Date.now(),
    };
    const agentRun = async (): Promise<AgentRunResult> => ({ text: "x", usage: null, cost: null });
    // 默认不开：未绑定的 chat 发 /help 也能收到帮助回执，不会只剩配对提示。
    const plainAdapter = new FakeAdapter();
    const plain = new BotRunner({ home, workdir: home, config: {}, adapter: plainAdapter, agentRun });
    await plain.handleMessage(msg);
    expect(plainAdapter.sent.some((t) => t.includes("只服务已绑定的对话"))).toBe(false);
    expect(plainAdapter.sent.length).toBeGreaterThan(0);
    // 开了门：同一条消息只剩配对提示。
    const gatedAdapter = new FakeAdapter();
    const gated = new BotRunner({ home, workdir: home, config: {}, adapter: gatedAdapter, agentRun, telegramPairingGate: true });
    await gated.handleMessage({ ...msg, messageId: "2" });
    expect(gatedAdapter.sent).toEqual(["这个 Bot 只服务已绑定的对话。在电脑上跑 nyra bot telegram pair，拿到 6 位配对码发给我即可绑定。"]);
    expect(sessionKeyFor(msg)).toBe("telegram:7");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("CLI 放行与解绑：重复绑定不重复记；解绑后门关上", () => {
  const home = tempHome("nyra-b5-pair-");
  try {
    const policy = botPolicyFromConfig({});
    bindTelegramChat(home, "7", "admin", "cli", "cli");
    bindTelegramChat(home, "7", "member", "cli", "cli");
    const list = loadTelegramAllowlist(home).chats;
    expect(list.length).toBe(1);
    expect(list[0]?.role).toBe("member");
    expect(isTelegramChatAllowed(home, "7", "7", policy)).toBe(true);
    expect(unbindTelegramChat(home, "7")).toBe(true);
    expect(unbindTelegramChat(home, "7")).toBe(false);
    expect(isTelegramChatAllowed(home, "7", "7", policy)).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
