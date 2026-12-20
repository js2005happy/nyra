// tests/node/test-batch154-market-permissions.test.ts — 第 154 批：
// 市场条目权限词表与插件同口径（138 批残余）。索引/bot.json/队伍包
// 三处声明面解析期拒绝词表外/重复/none 矛盾，合法声明归一保留。
// 全部本地假条目，不联网。
import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadMarketIndex, parseBotManifest } from "../../src/marketplace.ts";
import { parseTeamPack } from "../../src/teamPack.ts";

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeIndex(dir: string, permissions: unknown): void {
  writeFileSync(join(dir, "index.json"), JSON.stringify({
    version: 1,
    entries: [{
      id: "demo-bot", kind: "bot", name: "demo-bot", version: "0.1.0",
      path: "bots/demo-bot", permissions,
    }],
  }) + "\n", "utf-8");
}

test("市场索引 permissions：合法归一，词表外/重复/矛盾/非数组拒绝", () => {
  const dir = tmp("nyra-b154-index-");
  writeIndex(dir, [" fs:read-workspace ", "network:none", "connector:gmail"]);
  expect(loadMarketIndex(dir).entries[0]!.permissions)
    .toEqual(["fs:read-workspace", "network:none", "connector:gmail"]);
  writeIndex(dir, ["network:everything"]);
  expect(() => loadMarketIndex(dir)).toThrow("permissions 无效");
  writeIndex(dir, ["shell:exec", "shell:exec"]);
  expect(() => loadMarketIndex(dir)).toThrow("重复");
  writeIndex(dir, ["shell:none", "shell:exec"]);
  expect(() => loadMarketIndex(dir)).toThrow("矛盾");
  writeIndex(dir, "fs:read-workspace");
  expect(() => loadMarketIndex(dir)).toThrow("非空字符串数组");
  writeIndex(dir, undefined);
  expect(loadMarketIndex(dir).entries[0]!.permissions).toBeUndefined();
});

test("bot.json permissions：合法归一，词表外拒绝", () => {
  const dir = tmp("nyra-b154-bot-");
  const write = (permissions: unknown) => writeFileSync(join(dir, "bot.json"), JSON.stringify({
    name: "demo-bot", version: "0.1.0", skills: ["alpha"], permissions,
  }) + "\n", "utf-8");
  write(["network:none", "fs:write-workspace"]);
  expect(parseBotManifest(dir).permissions).toEqual(["network:none", "fs:write-workspace"]);
  write(["fs:everything"]);
  expect(() => parseBotManifest(dir)).toThrow("permissions 无效");
  write(["env:read", "env:read"]);
  expect(() => parseBotManifest(dir)).toThrow("重复");
});

test("队伍包 permissions：合法保留，词表外/矛盾拒绝", () => {
  const pack = (perms: string) => `---
team: demo-squad
version: 0.1.0
chief: lead
bots:
  - name: lead
    role: 队长
    instructions: 你是队长。
    skills: [triage]
    permissions: [${perms}]
  - name: helper
    role: 助手
    instructions: 你是助手。
    skills: [research]
---

# demo
`;
  expect(parseTeamPack(pack("fs:read-workspace, network:none")).bots[0]!.permissions)
    .toEqual(["fs:read-workspace", "network:none"]);
  expect(() => parseTeamPack(pack("network:everything"))).toThrow("permissions 无效");
  expect(() => parseTeamPack(pack("network:none, network:https"))).toThrow("矛盾");
});
