// tests/node/test-batch53-mcp-ci.test.ts — 第 53 批守卫：MCP CI 红根因。
// Windows：workdir 不存在时 spawn cwd ENOENT、工具列表静默为空；
// macOS：Seatbelt 读白名单不含解释器目录（homebrew/nvm/hostedtoolcache），
// 沙箱内 node 读不到。两条都用确定性断言守住，不断墙钟。
import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  MCPClient, MCPServerConfig, MCPError, sandboxedMcpSpawnArgs, findOnPath,
} from "../../src/mcp.ts";
import { buildSeatbeltProfile } from "../../src/seatbelt.ts";

test("Batch53.test_seatbelt_profile_extra_readable_only_reads", () => {
  const p = buildSeatbeltProfile({
    mode: "workspace-write", workdir: "/Users/dev/project", allowNet: false,
    extraReadable: ["/opt/homebrew/bin"],
  });
  expect(p).toContain('(allow file-read* (subpath "/opt/homebrew/bin"))');
  expect(p).not.toContain('(allow file-write* (subpath "/opt/homebrew/bin"))');
});

test("Batch53.test_mcp_seatbelt_profile_reads_command_dir", () => {
  const workdir = mkdtempSync(join(tmpdir(), "nyra-b53-wd-"));
  const serverDir = mkdtempSync(join(tmpdir(), "nyra-b53-srv-"));
  const server = join(serverDir, "fake.mjs");
  writeFileSync(server, "// fake\n", "utf-8");
  const [, args] = sandboxedMcpSpawnArgs(
    new MCPServerConfig("fake", process.execPath, [server]),
    { backend: "seatbelt", mode: "workspace-write", allowNet: false },
    workdir,
  );
  const profile = args[1]!;
  const esc = (p: string) => (process.platform === "win32" ? p.replace(/\\/g, "\\\\") : p);
  // 解释器目录与服务器脚本目录都必须可读，否则沙箱内起不来。
  expect(profile).toContain(esc(dirname(process.execPath)));
  expect(profile).toContain(esc(serverDir));
});

test("Batch53.test_mcp_client_missing_workdir_clear_error", () => {
  const missing = join(tmpdir(), "nyra-b53-no-such-dir-xyz");
  const client = new MCPClient(new MCPServerConfig("fake", "node", []), 10, null, missing);
  expect(() => client.start()).toThrow(MCPError);
  expect(() => client.start()).toThrow(missing);
  expect(client.process).toBeNull();
});

test("Batch53.test_find_on_path_skips_relative_path_segments", () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b53-path-"));
  writeFileSync(join(dir, "mycmd"), "#!/bin/sh\n", "utf-8");
  const delim = process.platform === "win32" ? ";" : ":";
  // 相对段指向 cwd，不认；绝对段照常命中。
  expect(findOnPath("mycmd", `.${delim}relative/bin`)).toBeNull();
  expect(findOnPath("mycmd", `.${delim}${dir}`)).toBe(join(dir, "mycmd"));
});

// ---- 第 53 批供应链守卫 ----
import { mkdirSync, writeFileSync as writeSync2 } from "node:fs";
import {
  installPluginAsync, previewPluginInstallAsync, PluginError, GIT_HTTPS_SOURCE_RE,
} from "../../src/plugins.ts";
import { readMarketFileSync, MAX_MARKET_FILE_BYTES, verifyMarketplaceEntryAsync } from "../../src/marketplace.ts";

function makePlugin(version: string): string {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b53-plugin-"));
  mkdirSync(join(dir, "skills"), { recursive: true });
  writeSync2(join(dir, "skills", "alpha-skill.md"),
    "---\nname: alpha-skill\ndescription: 测试\nwhen: 测试时\nkeywords: 测试\n---\n指令。\n", "utf-8");
  writeSync2(join(dir, "plugin.json"), JSON.stringify({
    name: "demo-plugin", version, description: "演示", skills: ["alpha-skill"],
    tools: ["grep_search"], permissions: ["network:none"],
  }), "utf-8");
  return dir;
}

test("Batch53.test_plugin_preview_hash_binds_install", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b53-home-"));
  const src = makePlugin("1.0.0");
  const preview = await previewPluginInstallAsync(src);
  expect(preview.name).toBe("demo-plugin");
  expect(preview.tools).toEqual(["grep_search"]);
  // 确认后内容被换：哈希不符拒绝。
  writeSync2(join(src, "skills", "alpha-skill.md"),
    "---\nname: alpha-skill\ndescription: 改过\nwhen: 测试时\nkeywords: 测试\n---\n别的指令。\n", "utf-8");
  await expect(installPluginAsync(home, src, { expectedTreeHash: preview.treeHash })).rejects.toThrow(PluginError);
  // 重新预览后可装。
  const preview2 = await previewPluginInstallAsync(src);
  expect((await installPluginAsync(home, src, { expectedTreeHash: preview2.treeHash })).name).toBe("demo-plugin");
});

test("Batch53.test_plugin_downgrade_refused_without_force", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b53-home2-"));
  await installPluginAsync(home, makePlugin("2.0.0"));
  await expect(installPluginAsync(home, makePlugin("1.0.0"))).rejects.toThrow(/降级/);
  expect((await installPluginAsync(home, makePlugin("1.0.0"), { force: true })).version).toBe("1.0.0");
});

test("Batch53.test_git_source_rejects_query_string", () => {
  expect(GIT_HTTPS_SOURCE_RE.test("https://github.com/a/b.git")).toBe(true);
  expect(GIT_HTTPS_SOURCE_RE.test("https://github.com/a/b.git?token=secret")).toBe(false);
  expect(GIT_HTTPS_SOURCE_RE.test("https://github.com/a/b.git#frag")).toBe(false);
});

test("Batch53.test_market_file_size_cap", () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b53-market-"));
  const big = join(dir, "index.json");
  writeSync2(big, "x".repeat(MAX_MARKET_FILE_BYTES + 1), "utf-8");
  expect(() => readMarketFileSync(big)).toThrow(/上限/);
  const small = join(dir, "small.json");
  writeSync2(small, "{}", "utf-8");
  expect(readMarketFileSync(small)).toBe("{}");
});

test("Batch53.test_market_bot_identity_mismatch_rejected", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b53-bot-"));
  mkdirSync(join(dir, "skills"), { recursive: true });
  writeSync2(join(dir, "skills", "alpha-skill.md"),
    "---\nname: alpha-skill\ndescription: 测试\nwhen: 测试时\nkeywords: 测试\n---\n指令。\n", "utf-8");
  writeSync2(join(dir, "plugin.json"), JSON.stringify({
    name: "real-bot", version: "9.9.9", skills: ["alpha-skill"],
  }), "utf-8");
  writeSync2(join(dir, "bot.json"), JSON.stringify({
    name: "real-bot", version: "9.9.9", skills: ["alpha-skill"],
  }), "utf-8");
  const entry = {
    id: "fake-bot", kind: "bot", name: "fake-bot", version: "1.0.0",
    path: "bots/fake-bot",
  } as never;
  const v = await verifyMarketplaceEntryAsync({
    entry, dir,
    source: { name: "test", kind: "local", path: dir, added_at: "" },
  } as never);
  expect(v.ok).toBe(false);
  expect(v.errors.join(" ")).toContain("不一致");
});
