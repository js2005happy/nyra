// tests/node/test-batch66-approval-hub.test.ts — 第 66 批守卫：
// 审批 id 8→12 hex（三渠道回调兼容 8 位旧卡）+ Hub 明文警告四象限。
// 全部假发送/纯函数，不联网。
import { test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APPROVAL_ID_BYTES, ApprovalBridge, approvalArgsHash } from "../../src/bot/approvalBridge.ts";
import { botPolicyFromConfig } from "../../src/bot/types.ts";
import { TelegramAdapter } from "../../src/bot/channels/telegram.ts";
import { DiscordAdapter } from "../../src/bot/channels/discord.ts";
import { SlackAdapter } from "../../src/bot/channels/slack.ts";
import { hubPlaintextWarning } from "../../src/hubTransport.ts";

const ID12 = "0123456789ab";
const ID8 = "deadbeef";

test("审批 id：6 字节 = 12 位 hex，按钮回调带完整 12 位 id", async () => {
  expect(APPROVAL_ID_BYTES).toBe(6);
  const home = mkdtempSync(join(tmpdir(), "nyra-batch66-"));
  try {
    const buttonsSeen: string[] = [];
    const bridge = new ApprovalBridge({
      home,
      policy: botPolicyFromConfig({ bot: { owner: "1", approval_timeout_ms: 60000 } }),
      send: async (_chatId, _threadId, _text, buttons) => {
        for (const row of buttons ?? []) for (const b of row) buttonsSeen.push(b.callbackData);
        return "1";
      },
      audit: () => {},
    });
    const item = await bridge.requestApproval({
      sessionKey: "telegram:7",
      chatId: "7",
      threadId: null,
      tool: "write_file",
      summary: "写文件 a.txt",
      argsHash: approvalArgsHash({ tool: "write_file", fileTarget: "a.txt" }),
      requestedBy: "1",
      requestedByRole: "owner",
    });
    expect(item.id).toMatch(/^[0-9a-f]{12}$/);
    expect(buttonsSeen.length).toBeGreaterThan(0);
    for (const data of buttonsSeen) {
      expect(data.endsWith(`:${item.id}`)).toBe(true);
      // Telegram callback_data 上限 64 字节，12 位 id 仍够用。
      expect(new TextEncoder().encode(data).length).toBeLessThanOrEqual(64);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("三渠道回调：12 位新卡与 8 位旧卡都认，中间长度不认、不截断", () => {
  const telegram = new TelegramAdapter({ token: "t" });
  const tg = (data: string) => telegram.toCallback({
    id: "q1", data, from: { id: 7 },
    message: { message_id: 5, chat: { id: 7, type: "private" } },
  } as never)?.text ?? null;
  expect(tg(`bot:approve-once:${ID12}`)).toBe(`/approve ${ID12}`);
  expect(tg(`bot:approve-session:${ID12}`)).toBe(`/approve ${ID12} session`);
  expect(tg(`bot:reject:${ID12}`)).toBe(`/reject ${ID12}`);
  expect(tg(`bot:approve-once:${ID8}`)).toBe(`/approve ${ID8}`);
  expect(tg(`bot:approve:${ID8}`)).toBe(`/approve ${ID8}`);
  expect(tg(`bot:approve-once:${ID12}c`)).toBeNull();
  expect(tg("bot:approve-once:012345678")).toBeNull();

  const discord = new DiscordAdapter({ token: "t", autoReconnect: false });
  const dc = (customId: string) => discord.toCallback({
    type: 2, id: "inter-1", token: "itok-1",
    data: { custom_id: customId, component_type: 2 },
    member: { user: { id: "u1", username: "admin" } },
    channel_id: "ch-1", guild_id: "g-1",
  } as never)?.text ?? null;
  expect(dc(`bot:approve-always:${ID12}`)).toBe(`/approve ${ID12} always`);
  expect(dc(`bot:reject:${ID12}`)).toBe(`/reject ${ID12}`);
  expect(dc(`bot:approve-once:${ID8}`)).toBe(`/approve ${ID8}`);
  expect(dc(`bot:approve:${ID8}`)).toBe(`/approve ${ID8}`);
  expect(dc("bot:approve-once:0123456789a")).toBeNull();
  discord.close();

  const slack = new SlackAdapter({ appToken: "xapp-t", botToken: "xoxb-t", autoReconnect: false });
  const sl = (value: string) => slack.toCallback({
    actions: [{ action_id: "nyra_approve", value }],
    channel: { id: "C1" }, user: { id: "U1" }, trigger_id: "trig-1",
  } as never)?.text ?? null;
  expect(sl(`bot:approve-session:${ID12}`)).toBe(`/approve ${ID12} session`);
  expect(sl(`bot:reject:${ID12}`)).toBe(`/reject ${ID12}`);
  expect(sl(`bot:approve-once:${ID8}`)).toBe(`/approve ${ID8}`);
  expect(sl(`bot:approve:${ID8}`)).toBe(`/approve ${ID8}`);
  expect(sl("bot:approve-once:012345678")).toBeNull();
  slack.close();
});

test("hubPlaintextWarning 四象限：只有 ws 非回环才警告", () => {
  // ws + 回环：不警告（含 ::1 与 127/8）。
  expect(hubPlaintextWarning("ws://127.0.0.1:18790")).toBeNull();
  expect(hubPlaintextWarning("ws://127.0.0.2:18790")).toBeNull();
  expect(hubPlaintextWarning("ws://localhost:18790")).toBeNull();
  expect(hubPlaintextWarning("ws://[::1]:18790")).toBeNull();
  // ws + 非回环：警告（relay 绑 0.0.0.0 同口径）。
  const lan = hubPlaintextWarning("ws://192.168.1.10:18790");
  expect(lan).not.toBeNull();
  expect(lan).toContain("明文");
  expect(lan).toContain("ws://192.168.1.10:18790");
  expect(hubPlaintextWarning("ws://relay.example.com:18790")).not.toBeNull();
  expect(hubPlaintextWarning("ws://0.0.0.0:18790")).not.toBeNull();
  expect(hubPlaintextWarning("ws://[2001:db8::1]:18790")).not.toBeNull();
  // wss：有 TLS，回环与否都不警告。
  expect(hubPlaintextWarning("wss://relay.example.com:18790")).toBeNull();
  expect(hubPlaintextWarning("wss://127.0.0.1:18790")).toBeNull();
  // 非 ws / 解析不了：不归本函数管，返回 null。
  expect(hubPlaintextWarning("https://relay.example.com")).toBeNull();
  expect(hubPlaintextWarning("不是地址")).toBeNull();
});
