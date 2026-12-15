// tests/node/test-batch44-delivery.test.ts — 第 44 批任务簇 5：
// 消息投递静默丢失。假发送/假适配器/假 fetch，不联网、不用真实 token。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApprovalBridge, approvalArgsHash } from "../../src/bot/approvalBridge.ts";
import { BotRunner } from "../../src/bot/index.ts";
import { BotNotifier, type NotifierState } from "../../src/bot/notifier.ts";
import { DiscordAdapter } from "../../src/bot/channels/discord.ts";
import { SlackAdapter } from "../../src/bot/channels/slack.ts";
import { TelegramAdapter } from "../../src/bot/channels/telegram.ts";
import { WhatsAppAdapter } from "../../src/bot/channels/whatsapp.ts";
import { botPolicyFromConfig, DEFAULT_NOTIFIER_POLICY, type BotNotifierPolicy, type ChannelAdapter, type InboundMessage, type OutgoingMessage } from "../../src/bot/types.ts";

function tempHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function baseState(over: Partial<NotifierState> = {}): NotifierState {
  return { dailySpentUsd: 0, dailyBudgetUsd: null, pendingApprovals: 0, oldestPendingApprovalMs: null, queueDepth: 0, ...over };
}

test("notifier：push 失败记审计 notify_failed 带 target+error，冷却未消费、下一轮重推", async () => {
  const home = tempHome("nyra-b44-ntf-");
  try {
    let fail = true;
    const sent: string[] = [];
    const audited: { outcome: string; extra: Record<string, unknown> }[] = [];
    const policy: BotNotifierPolicy = { ...DEFAULT_NOTIFIER_POLICY, enabled: true, targetChatId: "123" };
    const notifier = new BotNotifier({
      home,
      policy,
      owner: "123",
      send: async (_chatId, _threadId, text) => {
        if (fail) throw new Error("network down");
        sent.push(text);
        return "1";
      },
      audit: (outcome, extra) => { audited.push({ outcome, extra }); },
      state: () => baseState({ queueDepth: 99 }),
      now: () => 1_000_000,
    });
    expect(await notifier.tick()).toEqual([]);
    const failed = audited.find((a) => a.outcome === "notify_failed:heartbeat");
    expect(failed).toBeDefined();
    expect(failed!.extra.target_chat_id).toBe("123");
    expect(String(failed!.extra.error)).toContain("network down");
    // 冷却没被失败消费：同一时刻恢复发送，下一轮照样推。
    fail = false;
    const pushed = await notifier.tick();
    expect(pushed.length).toBe(1);
    expect(sent.length).toBe(1);
    // 成功后冷却落盘：冷却期内不再推。
    expect(await notifier.tick()).toEqual([]);
    expect(sent.length).toBe(1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("notifier watch：push 失败不推进基线，下一 tick 重推同一变化", async () => {
  const home = tempHome("nyra-b44-watch-");
  const dir = mkdtempSync(join(tmpdir(), "nyra-b44-watchfile-"));
  try {
    const file = join(dir, "status.txt");
    writeFileSync(file, "v1\n");
    let fail = false;
    const sent: string[] = [];
    const audited: string[] = [];
    const notifier = new BotNotifier({
      home,
      policy: { ...DEFAULT_NOTIFIER_POLICY, enabled: true, targetChatId: "123", watches: [{ id: "w1", label: "状态文件", file }] },
      owner: "123",
      send: async (_chatId, _threadId, text) => {
        if (fail) throw new Error("send boom");
        sent.push(text);
        return "1";
      },
      audit: (outcome) => { audited.push(outcome); },
      now: () => 1_000_000,
    });
    expect(await notifier.tick()).toEqual([]); // 基线
    writeFileSync(file, "v2\n");
    fail = true;
    expect(await notifier.tick()).toEqual([]);
    expect(audited).toContain("notify_failed:watch");
    // 基线没推进：恢复后同一变化重推一次，之后不再推。
    fail = false;
    expect((await notifier.tick()).length).toBe(1);
    expect(sent.length).toBe(1);
    expect(await notifier.tick()).toEqual([]);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeBridge(home: string, opts: {
  approvalChatId?: string;
  send: (chatId: string, threadId: string | null, text: string, buttons?: { text: string; callbackData: string }[][]) => Promise<string>;
  edit?: (chatId: string, messageId: string, text: string) => Promise<void>;
}) {
  const policy = botPolicyFromConfig({ bot: { owner: "1", approval_chat_id: opts.approvalChatId, approval_timeout_ms: 60000 } });
  const audit: { outcome: string; extra: Record<string, unknown> }[] = [];
  const bridge = new ApprovalBridge({
    home,
    policy,
    send: opts.send,
    edit: opts.edit ?? (async () => {}),
    audit: (outcome, extra) => { audit.push({ outcome, extra }); },
  });
  return { bridge, audit };
}

function approvalInput() {
  return {
    sessionKey: "telegram:7",
    chatId: "7",
    threadId: null,
    tool: "write_file",
    summary: "写文件",
    argsHash: approvalArgsHash({ tool: "write_file", fileTarget: "/tmp/x" }),
    requestedBy: "7",
    requestedByRole: "member" as const,
  };
}

test("approvalBridge：提示发送失败审计 approval:prompt-failed，prompt_delivered=false，仍可批（fail-closed 不变）", async () => {
  const home = tempHome("nyra-b44-appr1-");
  try {
    const { bridge, audit } = makeBridge(home, {
      send: async () => { throw new Error("chat not found"); },
    });
    const item = await bridge.requestApproval(approvalInput());
    const failed = audit.find((a) => a.outcome === "approval:prompt-failed");
    expect(failed).toBeDefined();
    expect(failed!.extra.target_chat_id).toBe("7");
    expect(String(failed!.extra.error)).toContain("chat not found");
    expect(failed!.extra.prompt_delivered).toBe(false);
    const requested = audit.find((a) => a.outcome === "approval:requested");
    expect(requested!.extra.prompt_delivered).toBe(false);
    // 挂起项照常存在、照常能批。
    expect(bridge.pending(item.id)?.status).toBe("pending");
    const res = await bridge.decide(item.id, true, "1", "command");
    expect(res.ok).toBe(true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("approvalBridge：投递目标发失败回落发起会话补发纯文本（含 id 与 /approve 用法），结论编辑去发起会话", async () => {
  const home = tempHome("nyra-b44-appr2-");
  try {
    const sent: { chatId: string; text: string; buttons?: unknown }[] = [];
    const edited: { chatId: string; messageId: string; text: string }[] = [];
    const { bridge, audit } = makeBridge(home, {
      approvalChatId: "999",
      send: async (chatId, _threadId, text, buttons) => {
        if (chatId === "999") throw new Error("bot was blocked");
        sent.push({ chatId, text, buttons });
        return "m-fallback";
      },
      edit: async (chatId, messageId, text) => { edited.push({ chatId, messageId, text }); },
    });
    const item = await bridge.requestApproval(approvalInput());
    expect(sent.length).toBe(1);
    expect(sent[0]!.chatId).toBe("7");
    expect(sent[0]!.text).toContain(item.id);
    expect(sent[0]!.text).toContain(`/approve ${item.id}`);
    expect(sent[0]!.buttons).toBeUndefined();
    const failed = audit.find((a) => a.outcome === "approval:prompt-failed");
    expect(failed!.extra.target_chat_id).toBe("999");
    expect(failed!.extra.fallback_delivered).toBe(true);
    expect(failed!.extra.prompt_delivered).toBe(true);
    const res = await bridge.decide(item.id, true, "1", "command");
    expect(res.ok).toBe(true);
    expect(edited.length).toBe(1);
    expect(edited[0]!.chatId).toBe("7");
    expect(edited[0]!.messageId).toBe("m-fallback");
    expect(edited[0]!.text).toContain("已批准");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("approvalBridge：editPrompt 失败用 sendFn 补发结论一次并审计", async () => {
  const home = tempHome("nyra-b44-appr3-");
  try {
    const sent: { chatId: string; text: string }[] = [];
    const { bridge, audit } = makeBridge(home, {
      send: async (chatId, _threadId, text) => {
        sent.push({ chatId, text });
        return "m1";
      },
      edit: async () => { throw new Error("message to edit not found"); },
    });
    const item = await bridge.requestApproval(approvalInput());
    expect(sent.length).toBe(1); // 提示
    const res = await bridge.decide(item.id, false, "1", "command");
    expect(res.ok).toBe(true);
    // 结论补发一次（提示之外只多一条）。
    expect(sent.length).toBe(2);
    expect(sent[1]!.text).toContain("已拒绝");
    const failed = audit.find((a) => a.outcome === "approval:prompt-edit-failed");
    expect(failed).toBeDefined();
    expect(String(failed!.extra.error)).toContain("message to edit not found");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

class FakeAdapter implements ChannelAdapter {
  readonly channel = "telegram" as const;
  botUsername: string | null = "FakeBot";
  sent: { chatId: string; text: string; id: string }[] = [];
  edited: { chatId: string; messageId: string; text: string }[] = [];
  editFails = false;
  sendFailsWhen: ((text: string) => boolean) | null = null;
  private nextId = 1;

  async getMe(): Promise<{ id: number; username: string | null }> {
    return { id: 1, username: "FakeBot" };
  }
  async pollOnce(): Promise<InboundMessage[]> {
    return [];
  }
  async sendText(msg: OutgoingMessage): Promise<string> {
    if (this.sendFailsWhen?.(msg.text)) throw new Error("send boom");
    const id = String(this.nextId++);
    this.sent.push({ chatId: msg.chatId, text: msg.text, id });
    return id;
  }
  async editText(chatId: string, messageId: string, text: string): Promise<void> {
    if (this.editFails) throw new Error("edit boom");
    this.edited.push({ chatId, messageId, text });
  }
}

function makeMsg(over: Partial<InboundMessage> = {}): InboundMessage {
  return {
    channel: "telegram", chatId: "7", threadId: null, senderId: "7",
    senderRole: "member", isMentioned: false, messageId: "1", text: "你好",
    attachments: [], chatType: "private", timestamp: Date.now(), ...over,
  };
}

function readAudit(home: string): Record<string, unknown>[] {
  try {
    return readFileSync(join(home, "bot-audit.jsonl"), "utf-8").split("\n").filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  } catch {
    return [];
  }
}

test("主回复：edit 失败 sendText 回落全部 chunks，审计 ok 不误报 agent 失败", async () => {
  const home = tempHome("nyra-b44-deliver1-");
  try {
    const adapter = new FakeAdapter();
    adapter.editFails = true;
    const long = "甲".repeat(4500); // 超 4000 分片上限 → 2 片
    const runner = new BotRunner({
      home, workdir: home, config: {}, adapter,
      agentRun: async () => ({ text: long, promptTokens: 0, completionTokens: 0, spentUsd: null }),
    });
    await runner.handleMessage(makeMsg());
    // 占位 1 条 + 回落的全部 chunks 2 条；拼起来是完整回复。
    expect(adapter.sent.length).toBe(3);
    expect(adapter.sent[0]!.text).toBe("处理中…");
    expect(adapter.sent.slice(1).map((s) => s.text).join("")).toBe(long);
    const outcomes = readAudit(home).map((r) => r.outcome);
    expect(outcomes).toContain("ok");
    expect(outcomes).not.toContain("error:agent");
    expect(outcomes).not.toContain("error:deliver");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("主回复：分片中途失败审计 error:deliver 带已送达片数，不覆盖已送达分片", async () => {
  const home = tempHome("nyra-b44-deliver2-");
  try {
    const adapter = new FakeAdapter();
    adapter.sendFailsWhen = (text) => text.includes("乙");
    const long = `${"甲".repeat(4000)}${"乙".repeat(500)}`;
    const runner = new BotRunner({
      home, workdir: home, config: {}, adapter,
      agentRun: async () => ({ text: long, promptTokens: 0, completionTokens: 0, spentUsd: null }),
    });
    await runner.handleMessage(makeMsg());
    // 第一片已编辑送达，第二片发送失败；没有「处理失败」覆盖编辑。
    expect(adapter.edited.length).toBe(1);
    expect(adapter.edited[0]!.text).not.toContain("处理失败");
    const rec = readAudit(home).find((r) => r.outcome === "error:deliver");
    expect(rec).toBeDefined();
    expect(rec!.delivered_chunks).toBe(1);
    expect(rec!.total_chunks).toBe(2);
    expect(String(rec!.error)).toContain("send boom");
    expect(readAudit(home).map((r) => r.outcome)).not.toContain("error:agent");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("handleCommand：reply 发送失败审计 error:reply 后再抛", async () => {
  const home = tempHome("nyra-b44-cmd-");
  try {
    const adapter = new FakeAdapter();
    adapter.sendFailsWhen = () => true;
    const runner = new BotRunner({
      home, workdir: home, config: {}, adapter,
      agentRun: async () => ({ text: "ok", promptTokens: 0, completionTokens: 0, spentUsd: null }),
    });
    await expect(runner.handleMessage(makeMsg({ text: "/help" }))).rejects.toThrow("send boom");
    const rec = readAudit(home).find((r) => r.outcome === "error:reply");
    expect(rec).toBeDefined();
    expect(String(rec!.error)).toContain("send boom");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("whatsapp：2xx 无消息 id 抛错；Graph 错误带 error.code 且不带 token", async () => {
  const noId = new WhatsAppAdapter({
    token: "wa-secret-token",
    phoneNumberId: "123456",
    fetchImpl: (async () => new Response(JSON.stringify({ messages: [] }), { status: 200 })) as unknown as typeof fetch,
  });
  await expect(noId.sendText({ chatId: "5511", threadId: null, text: "hi" })).rejects.toThrow("WhatsApp 未返回消息 id");

  const graphErr = new WhatsAppAdapter({
    token: "wa-secret-token",
    phoneNumberId: "123456",
    fetchImpl: (async () => new Response(
      JSON.stringify({ error: { code: 131047, message: "Re-engagement message" } }),
      { status: 400 },
    )) as unknown as typeof fetch,
  });
  const err = await graphErr.sendText({ chatId: "5511", threadId: null, text: "hi" }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(Error);
  expect((err as Error).message).toContain("131047");
  expect((err as Error).message).not.toContain("wa-secret-token");
});

test("telegram/discord：2xx 无消息 id 抛错（照 Slack 口径）", async () => {
  const tg = new TelegramAdapter({
    token: "tg-token",
    fetchImpl: (async () => new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 })) as unknown as typeof fetch,
  });
  await expect(tg.sendText({ chatId: "7", threadId: null, text: "hi" })).rejects.toThrow("Telegram 未返回消息 id");

  const dc = new DiscordAdapter({
    token: "dc-token",
    fetchImpl: (async () => new Response(JSON.stringify({}), { status: 200 })) as unknown as typeof fetch,
    autoReconnect: false,
  });
  await expect(dc.sendText({ chatId: "ch-1", threadId: null, text: "hi" })).rejects.toThrow("Discord 未返回消息 id");
});

test("slack：answerCallback 连接不可用时抛错，不静默吞", async () => {
  const adapter = new SlackAdapter({ appToken: "xapp-x", botToken: "xoxb-x", autoReconnect: false });
  await expect(adapter.answerCallback("trig-1", "已批准")).rejects.toThrow("Slack 回应按钮点击失败");
  adapter.close();
});
