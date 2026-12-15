// tests/node/test-batch65-mac-diagnostics-audit.test.ts — 第 65 批守卫：
// mac 信号死推演修复的 profile 启动面（dyld cache 卷 + 具名 mach
// 服务 + 偏好/socket/ioctl）；handleCommand 非 reply 抛错记
// error:command 审计（44 批留档）。mac 真执行待 CI 实证。
import { test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSeatbeltProfile } from "../../src/seatbelt.ts";
import { BotRunner, type AgentRunResult } from "../../src/bot/index.ts";
import type { ChannelAdapter, InboundMessage, OutgoingMessage } from "../../src/bot/types.ts";

test("Batch65.test_seatbelt_startup_surface_dyld_and_mach", () => {
  const p = buildSeatbeltProfile({
    mode: "workspace-write", workdir: "/Users/dev/project", allowNet: false,
  });
  // dyld shared cache 真身位置（Preboot/Cryptexes 卷）只读放行。
  for (const sub of [
    "/System/Volumes/Preboot", "/private/preboot", "/System/Cryptexes",
    "/private/var/db/dyld", "/var/db/dyld",
  ]) {
    expect(p).toContain(`(subpath "${sub}")`);
  }
  // 具名 mach 服务（不放开 mach-lookup 全面：无裸 (allow mach-lookup)）。
  for (const svc of [
    "com.apple.cfprefsd.daemon", "com.apple.cfprefsd.agent",
    "com.apple.securityd", "com.apple.trustd",
    "com.apple.system.notification_center",
  ]) {
    expect(p).toContain(`(global-name "${svc}")`);
  }
  expect(p).not.toContain("(allow mach-lookup)\n");
  expect(p).toContain("(allow user-preference-read)");
  expect(p).toContain("(allow system-socket)");
  expect(p).toContain('(allow file-ioctl (literal "/dev/null")');
  // 仍默认拒绝、写面不变（不 widen）。
  expect(p).toContain("(deny default)");
  expect(p).not.toContain('(allow file-write* (subpath "/System');
});

class FakeAdapter implements ChannelAdapter {
  readonly channel = "telegram" as const;
  botUsername: string | null = "FakeBot";
  readonly sent: OutgoingMessage[] = [];
  async getMe(): Promise<{ id: number; username: string | null }> {
    return { id: 1, username: "FakeBot" };
  }
  async pollOnce(): Promise<InboundMessage[]> { return []; }
  async sendText(msg: OutgoingMessage): Promise<string> {
    this.sent.push(msg);
    return "1";
  }
  async editText(): Promise<void> {}
  async deleteMessage(): Promise<void> {}
  async answerCallback(): Promise<void> {}
}

test("Batch65.test_handle_command_non_reply_error_audited", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b65-bot-"));
  try {
    // bot-delivery.json 占成目录：setDeliverHere 原子写必抛（非 reply 路径）。
    mkdirSync(join(home, "bot-delivery.json"));
    const adapter = new FakeAdapter();
    const runner = new BotRunner({
      home,
      workdir: home,
      config: { bot: { owner: "1", admins: [] } },
      adapter,
      agentRun: async (): Promise<AgentRunResult> => ({ text: "ok", promptTokens: 0, completionTokens: 0, spentUsd: 0 }),
    });
    const msg: InboundMessage = {
      channel: "telegram", chatId: "100", threadId: null, senderId: "1",
      senderRole: "owner", isMentioned: true, messageId: "m1",
      text: "/deliver-here", attachments: [], chatType: "private",
      timestamp: Date.now(),
    };
    let threw = false;
    try {
      await runner.handleMessage(msg);
    } catch {
      threw = true;
    }
    // 抛错形态不变（上游照旧感知失败），但审计有账。
    expect(threw).toBe(true);
    const audit = readFileSync(join(home, "bot-audit.jsonl"), "utf-8")
      .split("\n").filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    const row = audit.find((r) => r.outcome === "error:command");
    expect(row).toBeDefined();
    expect(typeof row?.error).toBe("string");
    expect((row?.error as string).length).toBeGreaterThan(0);
    // 不重复记 error:reply、不记成功 outcome。
    expect(audit.map((r) => r.outcome)).not.toContain("error:reply");
    expect(audit.map((r) => r.outcome)).not.toContain("command:deliver-here-set");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
