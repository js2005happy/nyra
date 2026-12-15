// tests/node/test-batch43a-corrupt-no-overwrite.test.ts — 第 43 批子任务 A：
// 「损坏当空账回写」一簇守卫（第 42 批口径：只有 ENOENT 回空；损坏先
// 复制备份再抛错，或本轮跳过且不回写；绝不整表覆盖损坏原文件）。
// 覆盖 cloudSync / gatewayClients / gatewayPresence / plugins /
// phoneSkills / approvalRules / memoryTidy（memoryProposals 与 session
// 的守卫在各自测试文件里）。全部临时 home。
import { test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CloudStateStore } from "../../src/cloudSync.ts";
import { loadGatewayClients, recordGatewayRound } from "../../src/gatewayClients.ts";
import { loadGatewayPresence, recordPresenceHeartbeat } from "../../src/gatewayPresence.ts";
import { loadLock, pluginSkillDirs, saveLock } from "../../src/plugins.ts";
import { newPhoneSkill, readPhoneSkills, savePhoneSkill } from "../../src/phoneSkills.ts";
import { RuleStore } from "../../src/approvalRules.ts";
import { listTidyChanges, proposeTidy } from "../../src/memoryTidy.ts";

function tmpHome(): string {
  return mkdtempSync(join(tmpdir(), "nyra-b43a-"));
}

test("cloudSync：形状损坏备份+抛、原文件保留；不存在回空", () => {
  const home = tmpHome();
  try {
    const store = new CloudStateStore(home);
    expect(store.listAll("acct-1")).toEqual([]);
    writeFileSync(join(home, "cloud-state.json"), JSON.stringify({ records: "nope" }), "utf-8");
    expect(() => store.listAll("acct-1")).toThrow("损坏");
    expect(readFileSync(join(home, "cloud-state.json"), "utf-8")).toContain("nope");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("gatewayClients：损坏抛错+复制备份，记回合跳过不回写", () => {
  const home = tmpHome();
  try {
    expect(loadGatewayClients(home)).toEqual([]);
    writeFileSync(join(home, "gateway-clients.json"), "{bad", "utf-8");
    expect(() => loadGatewayClients(home)).toThrow("已损坏");
    expect(existsSync(join(home, "gateway-clients.json.corrupt"))).toBe(true);
    const ok = recordGatewayRound(home, { sessionId: "s1", client: "owner", kind: "owner", channel: "session" });
    expect(ok).toBe(false);
    expect(readFileSync(join(home, "gateway-clients.json"), "utf-8")).toBe("{bad");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("gatewayPresence：损坏抛错+复制备份，心跳跳过不回写", () => {
  const home = tmpHome();
  try {
    expect(loadGatewayPresence(home)).toEqual([]);
    writeFileSync(join(home, "gateway-presence.json"), JSON.stringify({ clients: 42 }), "utf-8");
    expect(() => loadGatewayPresence(home)).toThrow("已损坏");
    expect(existsSync(join(home, "gateway-presence.json.corrupt"))).toBe(true);
    const out = recordPresenceHeartbeat(home, { client: "owner", kind: "owner", source: "heartbeat" });
    expect(out.ok).toBe(false);
    expect(readFileSync(join(home, "gateway-presence.json"), "utf-8")).toContain("42");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("plugins：锁定文件损坏抛错、saveLock 拒绝覆盖、pluginSkillDirs 降级回空", () => {
  const home = tmpHome();
  try {
    expect(loadLock(home)).toEqual({ version: 1, plugins: {} });
    mkdirSync(join(home, "plugins"), { recursive: true });
    writeFileSync(join(home, "plugins", "installed.json"), "{bad", "utf-8");
    expect(() => loadLock(home)).toThrow("已损坏");
    expect(existsSync(join(home, "plugins", "installed.json.corrupt"))).toBe(true);
    expect(() => saveLock(home, { version: 1, plugins: {} })).toThrow("拒绝覆盖");
    expect(readFileSync(join(home, "plugins", "installed.json"), "utf-8")).toBe("{bad");
    expect(pluginSkillDirs(home)).toEqual([]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("phoneSkills：损坏读抛错、save 跳过不回写、原文件保留", () => {
  const home = tmpHome();
  try {
    expect(readPhoneSkills(home)).toEqual([]);
    mkdirSync(join(home, ".nyra"), { recursive: true });
    writeFileSync(join(home, ".nyra", "phone-skills.json"), "{bad", "utf-8");
    expect(() => readPhoneSkills(home)).toThrow("已损坏");
    expect(savePhoneSkill(home, newPhoneSkill("测试技能", "app"))).toBeNull();
    expect(readFileSync(join(home, ".nyra", "phone-skills.json"), "utf-8")).toBe("{bad");
    expect(existsSync(join(home, ".nyra", "phone-skills.json.corrupt"))).toBe(true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("approvalRules：损坏抛错，add 在 save 前被拦、原文件保留", () => {
  const home = tmpHome();
  try {
    const store = new RuleStore(home);
    expect(store.list(null)).toEqual([]);
    writeFileSync(join(home, "approval_rules.json"), "{bad", "utf-8");
    expect(() => store.list(null)).toThrow("已损坏");
    expect(() => store.add(home, { kind: "edits" })).toThrow("已损坏");
    expect(readFileSync(join(home, "approval_rules.json"), "utf-8")).toBe("{bad");
    expect(existsSync(join(home, "approval_rules.json.corrupt"))).toBe(true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("memoryTidy：账本读错误抛错不回空（坏行仍跳过）", () => {
  const home = tmpHome();
  try {
    expect(listTidyChanges(home)).toEqual([]);
    // 坏行跳过照旧（JSONL 无害吞没口径）。
    writeFileSync(join(home, "memory-tidy.jsonl"), "not json\n", "utf-8");
    expect(listTidyChanges(home)).toEqual([]);
    // 把账本换成目录模拟读错误：抛错而不是回空后被 rewrite 整本覆盖。
    rmSync(join(home, "memory-tidy.jsonl"));
    mkdirSync(join(home, "memory-tidy.jsonl"));
    expect(() => listTidyChanges(home)).toThrow();
    expect(() => proposeTidy(home)).toThrow();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
