// tests/node/test-batch51-authz.test.ts — 第 51 批鉴权与授权守卫。
// 确定性：纯函数与临时 home，不断墙钟、不连公网。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { policyRoleFor, profileForRole } from "../../src/bot/router.ts";
import type { BotPolicy } from "../../src/bot/types.ts";
import { approvalArgsHash } from "../../src/bot/approvalBridge.ts";
import { registerHubDevice, verifyHubToken, hubTokenHash, readHubDevices } from "../../src/hub.ts";
import { startExecDaemon } from "../../src/execDaemon.ts";
import { issuePhonePairCode, verifyPhonePairCode } from "../../src/phone.ts";

function tmpHome(): string {
  return mkdtempSync(join(tmpdir(), "nyra-batch51-"));
}

const policy = {
  owner: "123456789",
  admins: ["slack:U999"],
  members: ["discord:555"],
} as unknown as BotPolicy;

test("batch51: policy 裸 id 只匹配 telegram，复合键只匹配本渠道", () => {
  expect(policyRoleFor("telegram", "123456789", policy)).toBe("owner");
  // WhatsApp 手机号与 Telegram id 撞号不再冒认 owner
  expect(policyRoleFor("whatsapp", "123456789", policy)).not.toBe("owner");
  expect(policyRoleFor("discord", "123456789", policy)).not.toBe("owner");
  expect(policyRoleFor("slack", "U999", policy)).toBe("admin");
  expect(policyRoleFor("telegram", "U999", policy)).not.toBe("admin");
  expect(policyRoleFor("discord", "555", policy)).toBe("member");
  expect(policyRoleFor("slack", "555", policy)).not.toBe("member");
});

test("batch51: guest/member 工具集不含读文件/记忆/笔记/会话搜索（52批 member 同口径）", () => {
  const guest = profileForRole("guest", policy);
  for (const t of ["read_file", "memory_search", "notes_read", "session_search"]) {
    expect(guest.allowedTools).not.toContain(t);
  }
  const member = profileForRole("member", policy);
  expect(member.allowedTools).not.toContain("read_file");
});

test("batch51: 授权指纹区分完整参数，同路径换内容不同指纹", () => {
  const a = approvalArgsHash({ tool: "write_file", fileTarget: "/x/a.txt", args: { content: "甲" } });
  const b = approvalArgsHash({ tool: "write_file", fileTarget: "/x/a.txt", args: { content: "乙" } });
  expect(a).not.toBe(b);
  // 键序不同同指纹（稳定序列化）
  const c = approvalArgsHash({ tool: "gmail_send", args: { to: "a@b.c", body: "hi" } });
  const d = approvalArgsHash({ tool: "gmail_send", args: { body: "hi", to: "a@b.c" } });
  expect(c).toBe(d);
  const e = approvalArgsHash({ tool: "gmail_send", args: { to: "x@y.z", body: "hi" } });
  expect(c).not.toBe(e);
});

test("batch51: hub 注册只存哈希、token 校验、remoteControl 默认关", () => {
  const home = tmpHome();
  try {
    const dev = registerHubDevice(home, { name: "laptop" });
    expect(dev.token.length).toBeGreaterThanOrEqual(32);
    expect(dev.remoteControl).toBe(false);
    const stored = readHubDevices(home);
    expect(stored[0]?.tokenHash).toBe(hubTokenHash(dev.token));
    const registryText = readFileSync(join(home, ".nyra", "hub-devices.json"), "utf8");
    expect(registryText).not.toContain(dev.token);
    expect(verifyHubToken(stored[0]!.tokenHash!, dev.token)).toBe(true);
    expect(verifyHubToken(stored[0]!.tokenHash!, "wrong-token")).toBe(false);
    expect(verifyHubToken(stored[0]!.tokenHash!, undefined)).toBe(false);
    // 重注册轮换：旧 token 立即失效
    const dev2 = registerHubDevice(home, { name: "laptop" });
    expect(dev2.token).not.toBe(dev.token);
    const stored2 = readHubDevices(home);
    expect(verifyHubToken(stored2[0]!.tokenHash!, dev.token)).toBe(false);
    expect(verifyHubToken(stored2[0]!.tokenHash!, dev2.token)).toBe(true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("batch51: execDaemon 空/短 token 与非回环绑定构造期拒绝", async () => {
  await expect(startExecDaemon({ token: "" })).rejects.toThrow();
  await expect(startExecDaemon({ token: "short" })).rejects.toThrow();
  await expect(startExecDaemon({ token: "x".repeat(32), host: "0.0.0.0" })).rejects.toThrow();
  const daemon = await startExecDaemon({ token: "x".repeat(32) });
  await daemon.close();
});

test("batch51: 手机配对码错 5 次作废，对码也不可再用", () => {
  const home = tmpHome();
  try {
    const code = issuePhonePairCode(home);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) expect(verifyPhonePairCode(home, wrong)).toBe(false);
    expect(verifyPhonePairCode(home, code)).toBe(false);
    // 新码 4 错后对码仍可用、一次用完
    const code2 = issuePhonePairCode(home);
    const wrong2 = code2 === "000000" ? "111111" : "000000";
    for (let i = 0; i < 4; i++) expect(verifyPhonePairCode(home, wrong2)).toBe(false);
    expect(verifyPhonePairCode(home, code2)).toBe(true);
    expect(verifyPhonePairCode(home, code2)).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
