// tests/node/test-batch43-fail-closed.test.ts — 第 43 批：fail-open 安全项守卫。
// 钩子/permissions/orgs/群白名单/vault 限流判定失败一律 fail-closed。
import { test, expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runHooks } from "../../src/hooks.ts";
import { Vault, vaultPath } from "../../src/vault.ts";
import { currentActorId } from "../../src/orgs.ts";
import { memberToolAllowlist } from "../../src/groupSession.ts";
import { normalizeAllowedTools, NO_TOOLS_ALLOWLIST } from "../../src/groups.ts";

function home(): string {
  return mkdtempSync(join(tmpdir(), "nyra-batch43-home-"));
}

test("钩子配置损坏：阻塞型事件拦截、通知型不拦、无配置放行", async () => {
  const h = home();
  try {
    const ok = await runHooks("PreToolUse", { tool: "shell", home: h, workdir: h });
    expect(ok.blocked).toBe(false);
    writeFileSync(join(h, "config.json"), "{损坏");
    const blocked = await runHooks("PreToolUse", { tool: "shell", home: h, workdir: h });
    expect(blocked.blocked).toBe(true);
    const notify = await runHooks("PostToolUse", { tool: "shell", home: h, workdir: h });
    expect(notify.blocked).toBe(false);
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("vault 限流账本损坏按锁定处理，删主账本仍锁（镜像）", () => {
  const h = home();
  try {
    const v = new Vault(vaultPath(h));
    v.init("correct horse battery");
    expect(new Vault(vaultPath(h)).unlock("correct horse battery")).toBe(true);
    writeFileSync(join(h, "vault.json.attempts.json"), "{损坏");
    writeFileSync(join(h, "vault.json.attempts.mirror.json"), "{损坏");
    expect(new Vault(vaultPath(h)).unlock("correct horse battery")).toBe(false);
    rmSync(join(h, "vault.json.attempts.json"));
    expect(new Vault(vaultPath(h)).unlock("correct horse battery")).toBe(false);
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("orgs：没登录是 owner，账号账本损坏抛错不回落 owner", async () => {
  const h = home();
  try {
    expect(await currentActorId(h)).toBe("owner");
    writeFileSync(join(h, "account-session.json"), "{损坏");
    await expect(currentActorId(h)).rejects.toThrow("不回落机主身份");
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("群白名单：配了技能没命中=无工具，没配技能=不限，空数组归一哨兵", () => {
  const member = { id: "m1", skills: ["不存在的技能"] } as never;
  expect(memberToolAllowlist(member, [])).toEqual([]);
  const plain = { id: "m2" } as never;
  expect(memberToolAllowlist(plain, [])).toBeNull();
  expect(normalizeAllowedTools([])).toEqual([...NO_TOOLS_ALLOWLIST]);
  expect(normalizeAllowedTools(null)).toBeNull();
  expect(normalizeAllowedTools(["read_file"])).toEqual(["read_file"]);
});
