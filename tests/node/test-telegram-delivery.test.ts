// tests/node/test-telegram-delivery.test.ts — 第 5 批：Deliver here。
// 存储层 + notifier 目标改向 + runner 里的 /deliver-here 命令，全部用
// 临时 home 与假适配器，不联网、不用真 token。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearDeliverHere, getDeliverHere, setDeliverHere } from "../../src/bot/delivery.ts";
import { bindTelegramChat } from "../../src/bot/telegramPairing.ts";
import { BotNotifier } from "../../src/bot/notifier.ts";
import { DEFAULT_NOTIFIER_POLICY } from "../../src/bot/types.ts";
import { BotRunner, type AgentRunResult } from "../../src/bot/index.ts";
import type { ChannelAdapter, InboundMessage, OutgoingMessage } from "../../src/bot/types.ts";

function tempHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

class FakeAdapter implements ChannelAdapter {
  readonly channel = "telegram" as const;
  botUsername: string | null = "FakeBot";
  sent: { chatId: string; text: string }[] = [];

  async getMe(): Promise<{ id: number; username: string | null }> {
    return { id: 1, username: "FakeBot" };
  }

  async pollOnce(): Promise<InboundMessage[]> {
    return [];
  }

  async sendText(msg: OutgoingMessage): Promise<string> {
    this.sent.push({ chatId: msg.chatId, text: msg.text });
    return String(this.sent.length);
  }
}

function makeMsg(over: Partial<InboundMessage>): InboundMessage {
  return {
    channel: "telegram",
    chatId: "7",
    threadId: null,
    senderId: "7",
    senderRole: "member",
    isMentioned: false,
    messageId: "1",
    text: "你好",
    attachments: [],
    chatType: "private",
    timestamp: Date.now(),
    ...over,
  };
}

test("设/读/清：覆盖旧目标；清两次第二次返回 false", () => {
  const home = tempHome("nyra-b5-deliver-");
  try {
    expect(getDeliverHere(home)).toBe(null);
    const t = setDeliverHere(home, "7", "telegram", "7", 1000);
    expect(t.chatId).toBe("7");
    expect(t.channel).toBe("telegram");
    expect(getDeliverHere(home)?.chatId).toBe("7");
    setDeliverHere(home, "8", "telegram", "8", 2000);
    expect(getDeliverHere(home)?.chatId).toBe("8");
    expect(clearDeliverHere(home)).toBe(true);
    expect(getDeliverHere(home)).toBe(null);
    expect(clearDeliverHere(home)).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("损坏的投递文件按没设处理", () => {
  const home = tempHome("nyra-b5-deliver-");
  try {
    writeFileSync(join(home, "bot-delivery.json"), "{not json", "utf-8");
    expect(getDeliverHere(home)).toBe(null);
    expect(clearDeliverHere(home)).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("notifier 目标：Deliver here 优先于 config；没设走 config；都没设是 null", () => {
  const home = tempHome("nyra-b5-deliver-");
  try {
    const sent: string[] = [];
    const policy = { ...DEFAULT_NOTIFIER_POLICY, enabled: true, targetChatId: "111" };
    const notifier = new BotNotifier({
      home,
      policy,
      owner: "100",
      send: async (chatId) => {
        sent.push(chatId);
        return "1";
      },
      deliveryChatId: () => {
        const d = getDeliverHere(home);
        return d && d.channel === "telegram" ? d.chatId : null;
      },
    });
    expect(notifier.deliveryTarget()).toBe("111");
    expect(notifier.enabled()).toBe(true);
    setDeliverHere(home, "222", "telegram", "100");
    expect(notifier.deliveryTarget()).toBe("222");
    clearDeliverHere(home);
    expect(notifier.deliveryTarget()).toBe("111");
    // 覆盖函数抛错时回落到 config 目标，不把推送搞死。
    const broken = new BotNotifier({
      home,
      policy,
      owner: "100",
      send: async () => "1",
      deliveryChatId: () => {
        throw new Error("boom");
      },
    });
    expect(broken.deliveryTarget()).toBe("111");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("notifier 开的条件：没配目标（config 与 Deliver here 都没有）就不开", () => {
  const home = tempHome("nyra-b5-deliver-");
  try {
    const policy = { ...DEFAULT_NOTIFIER_POLICY, enabled: true, targetChatId: null };
    const off = new BotNotifier({
      home,
      policy,
      owner: "100",
      send: async () => "1",
      deliveryChatId: () => null,
    });
    expect(off.enabled()).toBe(false);
    setDeliverHere(home, "222", "telegram", "100");
    const on = new BotNotifier({
      home,
      policy,
      owner: "100",
      send: async () => "1",
      deliveryChatId: () => {
        const d = getDeliverHere(home);
        return d ? d.chatId : null;
      },
    });
    expect(on.enabled()).toBe(true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("/deliver-here 命令：机主能设，路人不能；off 取消", async () => {
  const home = tempHome("nyra-b5-deliver-");
  try {
    const adapter = new FakeAdapter();
    const agentRun = async (): Promise<AgentRunResult> => ({ text: "agent 回复", usage: null, cost: null });
    const runner = new BotRunner({
      home,
      workdir: home,
      config: { bot: { owner: "7" } },
      adapter,
      agentRun,
      // 测的就是直接启动那条路：配对门开着，机主靠 config 直通。
      telegramPairingGate: true,
    });
    await runner.handleMessage(makeMsg({ messageId: "1", text: "/deliver-here" }));
    expect(getDeliverHere(home)?.chatId).toBe("7");
    expect(adapter.sent[adapter.sent.length - 1]?.text).toContain("已设 Deliver here");
    await runner.handleMessage(makeMsg({ messageId: "2", text: "/deliver-here off" }));
    expect(getDeliverHere(home)).toBe(null);
    expect(adapter.sent[adapter.sent.length - 1]?.text).toContain("已取消 Deliver here");
    // 已绑定但只是成员：进得了门，但设不了投递目标。
    bindTelegramChat(home, "9", "member", "cli", "cli");
    const memberAdapter = new FakeAdapter();
    const memberRunner = new BotRunner({
      home,
      workdir: home,
      config: { bot: { owner: "7" } },
      adapter: memberAdapter,
      agentRun,
      telegramPairingGate: true,
    });
    await memberRunner.handleMessage(makeMsg({ messageId: "3", senderId: "9", chatId: "9", text: "/deliver-here" }));
    expect(getDeliverHere(home)).toBe(null);
    expect(memberAdapter.sent[memberAdapter.sent.length - 1]?.text).toContain("只有机主/管理员能在私聊里设投递目标");
    // 没绑定的路人：配对门先拦住，收到的是配对提示，不是命令回执。
    const guestAdapter = new FakeAdapter();
    const guestRunner = new BotRunner({
      home,
      workdir: home,
      config: { bot: { owner: "7" } },
      adapter: guestAdapter,
      agentRun,
      telegramPairingGate: true,
    });
    await guestRunner.handleMessage(makeMsg({ messageId: "4", senderId: "10", chatId: "10", text: "/deliver-here" }));
    expect(getDeliverHere(home)).toBe(null);
    expect(guestAdapter.sent[guestAdapter.sent.length - 1]?.text).toContain("只服务已绑定的对话");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("投递文件只记 chat id 与渠道，不记消息内容", () => {
  const home = tempHome("nyra-b5-deliver-");
  try {
    setDeliverHere(home, "7", "telegram", "7", 1000);
    const raw = readFileSync(join(home, "bot-delivery.json"), "utf-8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    expect(parsed.chatId).toBe("7");
    expect(parsed.channel).toBe("telegram");
    expect(raw).not.toContain("你好");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
