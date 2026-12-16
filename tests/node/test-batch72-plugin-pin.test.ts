// tests/node/test-batch72-plugin-pin.test.ts — 第 72 批 B：插件/市场
// commit pin + 内容哈希清单复检（不依赖机主决策部分；真签名信任根
// 未定，只预留字段）。全部本地临时目录 + 本地 git 仓库，不联网。
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  decideCommitPin, normalizeCommitSha, sanitizeSignaturePin,
} from "../../src/pluginPin.ts";
import {
  PluginError, installPluginAsync, previewPluginInstallAsync, listPlugins, verifyPlugin,
  setPluginStatus, pluginSkillDirs, pluginsDir, telemetryPath,
} from "../../src/plugins.ts";
import {
  MarketplaceError, addMarketSourceAsync, prepareMarketplaceInstall,
  prepareMarketplaceInstallFromUrl, executeMarketplaceInstallAsync,
  prepareMarketplaceUpdate, executeMarketplaceUpdateAsync,
  marketEntryContentHash, findInstalled, loadMarketSources,
} from "../../src/marketplace.ts";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function git(dir: string, args: string[]): string {
  const r = spawnSync("git", ["-C", dir, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} 失败：${r.stderr}`);
  return r.stdout.trim();
}

function skillFile(name: string, extra = ""): string {
  return `---\nname: ${name}\ndescription: 测试技能 ${name}\nwhen: 测试时\nkeywords: 测试\n---\n指令：${name}。${extra}\n`;
}

function writePlugin(dir: string, version: string, extra = ""): void {
  mkdirSync(join(dir, "skills"), { recursive: true });
  writeFileSync(join(dir, "skills", "alpha-skill.md"), skillFile("alpha-skill", extra), "utf-8");
  writeFileSync(join(dir, "plugin.json"), JSON.stringify({
    name: "demo-plugin", version, description: "演示插件", author: "test", license: "MIT",
    skills: ["alpha-skill"],
  }, null, 2) + "\n", "utf-8");
}

/** 建一个 git 仓库形态的插件源并提交 v1，返回目录与 commit。 */
function makeGitPlugin(): { dir: string; sha: string } {
  const dir = tmp("nyra-b72-plugin-");
  writePlugin(dir, "1.0.0");
  git(dir, ["init", "-q"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", "v1"]);
  return { dir, sha: git(dir, ["rev-parse", "HEAD"]) };
}

function commitPluginV2(dir: string): string {
  writePlugin(dir, "1.1.0", "第二版补充。");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", "v2"]);
  return git(dir, ["rev-parse", "HEAD"]);
}

// ---- 纯判定层 ----

test("Batch72Pin.test_decide_commit_pin_matrix", () => {
  expect(decideCommitPin(null, SHA_A).action).toBe("record");
  expect(decideCommitPin(null, null).action).toBe("record");
  expect(decideCommitPin(SHA_A, SHA_A).action).toBe("match");
  // 不一致且无显式确认：拒绝（fail-closed），理由写清两个 commit。
  const rej = decideCommitPin(SHA_A, SHA_B);
  expect(rej.action).toBe("reject");
  if (rej.action === "reject") {
    expect(rej.reason).toContain(SHA_A);
    expect(rej.reason).toContain(SHA_B);
  }
  // pin 被悄悄清掉（新来源无 commit）同样拒绝。
  expect(decideCommitPin(SHA_A, null).action).toBe("reject");
  // 三条显式路径放行更新。
  expect(decideCommitPin(SHA_A, SHA_B, { force: true }).action).toBe("update");
  expect(decideCommitPin(SHA_A, SHA_B, { updatePin: true }).action).toBe("update");
  expect(decideCommitPin(SHA_A, SHA_B, { previewConfirmed: true }).action).toBe("update");
  expect(decideCommitPin(SHA_A, null, { force: true }).action).toBe("update");
  // expectedCommit 与实际不一致：force 也拒绝（确认后来源被换）。
  expect(decideCommitPin(SHA_A, SHA_B, { force: true, expectedCommit: SHA_A }).action).toBe("reject");
  expect(decideCommitPin(SHA_A, SHA_B, { expectedCommit: SHA_B, previewConfirmed: true }).action).toBe("update");
  // 畸形 pin 当无 pin，不冒充。
  expect(normalizeCommitSha("not-a-sha")).toBeNull();
  expect(decideCommitPin("not-a-sha", SHA_A).action).toBe("record");
});

test("Batch72Pin.test_signature_reserved_never_trusted", () => {
  const sig = sanitizeSignaturePin({ status: "verified", algorithm: "ed25519", key_id: "k1", signature: "abc" });
  // 账本里写 verified 也强制回预留态：信任根未定之前不许自称已验。
  expect(sig?.status).toBe("reserved-unverified");
  expect(sig?.algorithm).toBe("ed25519");
  expect(sanitizeSignaturePin("junk")).toBeUndefined();
  expect(sanitizeSignaturePin(null)).toBeUndefined();
});

// ---- 插件 commit pin ----

test("Batch72Pin.test_git_plugin_install_records_pin_and_preview_shows_it", async () => {
  const home = tmp("nyra-b72-home-");
  const { dir, sha } = makeGitPlugin();
  const preview = await previewPluginInstallAsync(dir, home);
  expect(preview.commit).toBe(sha);
  expect(preview.pinnedCommit).toBeNull();
  expect(preview.pinWillUpdate).toBe(false);
  const res = await installPluginAsync(home, dir, { expectedTreeHash: preview.treeHash, expectedCommit: preview.commit });
  expect(res.commit).toBe(sha);
  expect(res.pinUpdated).toBe(false);
  const rec = listPlugins(home)[0]!;
  expect(rec.commit).toBe(sha);
  expect(rec.pin?.commit).toBe(sha);
  expect(rec.pin?.source_kind).toBe("local");
  expect(rec.tree_hash).toBe(res.treeHash);
  // 同 commit 重装：match，不算 pin 更新。
  const again = await installPluginAsync(home, dir);
  expect(again.pinUpdated).toBe(false);
});

test("Batch72Pin.test_new_commit_rejected_until_preview_confirm", async () => {
  const home = tmp("nyra-b72-home-");
  const { dir, sha } = makeGitPlugin();
  await installPluginAsync(home, dir);
  const sha2 = commitPluginV2(dir);
  expect(sha2).not.toBe(sha);
  // 直接重装（无预览绑定）：pin 不一致拒绝，旧记录不动。
  await expect(installPluginAsync(home, dir)).rejects.toThrow(PluginError);
  await expect(installPluginAsync(home, dir)).rejects.toThrow(/commit 已变/);
  expect(listPlugins(home)[0]!.version).toBe("1.0.0");
  expect(listPlugins(home)[0]!.commit).toBe(sha);
  // 预览明示 pin 将更新；确认绑定后放行并更新 pin。
  const preview = await previewPluginInstallAsync(dir, home);
  expect(preview.commit).toBe(sha2);
  expect(preview.pinnedCommit).toBe(sha);
  expect(preview.pinWillUpdate).toBe(true);
  const res = await installPluginAsync(home, dir, { expectedTreeHash: preview.treeHash, expectedCommit: preview.commit });
  expect(res.pinUpdated).toBe(true);
  expect(listPlugins(home)[0]!.commit).toBe(sha2);
  expect(listPlugins(home)[0]!.version).toBe("1.1.0");
});

test("Batch72Pin.test_expected_commit_mismatch_rejected_even_with_force", async () => {
  const home = tmp("nyra-b72-home-");
  const { dir } = makeGitPlugin();
  await installPluginAsync(home, dir);
  commitPluginV2(dir);
  await expect(installPluginAsync(home, dir, { force: true, expectedCommit: SHA_A })).rejects.toThrow(/与确认预览时不一致/);
});

test("Batch72Pin.test_pin_cleared_only_with_force", async () => {
  const home = tmp("nyra-b72-home-");
  const { dir, sha } = makeGitPlugin();
  await installPluginAsync(home, dir);
  // 换成本地非 git 目录（同名同版）：pin 会被清掉，默认拒绝。
  const plain = tmp("nyra-b72-plain-");
  writePlugin(plain, "1.0.0");
  await expect(installPluginAsync(home, plain)).rejects.toThrow(/清掉 pin/);
  expect(listPlugins(home)[0]!.commit).toBe(sha);
  const res = await installPluginAsync(home, plain, { force: true });
  expect(res.commit).toBeNull();
  expect(res.pinUpdated).toBe(true);
  expect(listPlugins(home)[0]!.commit).toBeNull();
  expect(listPlugins(home)[0]!.pin).toBeNull();
});

// ---- 加载/启用完整性复检 ----

test("Batch72Pin.test_tampered_plugin_not_loaded_and_cannot_enable", async () => {
  const home = tmp("nyra-b72-home-");
  const { dir } = makeGitPlugin();
  await installPluginAsync(home, dir);
  expect(pluginSkillDirs(home).length).toBe(1);
  const installed = join(pluginsDir(home), "demo-plugin", "skills", "alpha-skill.md");
  writeFileSync(installed, skillFile("alpha-skill", "被篡改的指令。"), "utf-8");
  expect(verifyPlugin(home, "demo-plugin").ok).toBe(false);
  // 加载面 fail-closed：不加载 + 遥测审计留痕。
  expect(pluginSkillDirs(home)).toEqual([]);
  const telemetry = readFileSync(telemetryPath(home), "utf-8");
  expect(telemetry).toContain("integrity_reject");
  expect(telemetry).toContain("demo-plugin");
  // 停用放行，重新启用被拦。
  setPluginStatus(home, "demo-plugin", "disabled");
  expect(() => setPluginStatus(home, "demo-plugin", "active")).toThrow(/完整性复检不过/);
  expect(listPlugins(home)[0]!.status).toBe("disabled");
});

test("Batch72Pin.test_extra_unlisted_skill_file_rejected_at_load", async () => {
  const home = tmp("nyra-b72-home-");
  const { dir } = makeGitPlugin();
  await installPluginAsync(home, dir);
  // 安装目录里塞一个从未确认过的技能文件：verify 报 extra，加载拒绝。
  writeFileSync(join(pluginsDir(home), "demo-plugin", "skills", "sneaky-skill.md"), skillFile("sneaky-skill"), "utf-8");
  const v = verifyPlugin(home, "demo-plugin");
  expect(v.ok).toBe(false);
  expect(v.files.find((f) => f.rel === "skills/sneaky-skill.md")?.state).toBe("extra");
  expect(pluginSkillDirs(home)).toEqual([]);
});

test("Batch72Pin.test_symlink_swap_counts_as_modified", async () => {
  const home = tmp("nyra-b72-home-");
  const { dir } = makeGitPlugin();
  await installPluginAsync(home, dir);
  const installed = join(pluginsDir(home), "demo-plugin", "skills", "alpha-skill.md");
  const outside = join(tmp("nyra-b72-out-"), "alpha-skill.md");
  writeFileSync(outside, skillFile("alpha-skill"), "utf-8"); // 内容相同也不许借道
  rmSync(installed);
  try {
    symlinkSync(outside, installed);
  } catch {
    return; // 平台不许建软链时跳过（Windows 无权限场景）
  }
  const v = verifyPlugin(home, "demo-plugin");
  expect(v.ok).toBe(false);
  expect(v.files.find((f) => f.rel === "skills/alpha-skill.md")?.state).toBe("modified");
  expect(pluginSkillDirs(home)).toEqual([]);
});

test("Batch72Pin.test_held_modified_still_loads", async () => {
  const home = tmp("nyra-b72-home-");
  const v1 = tmp("nyra-b72-plain-");
  writePlugin(v1, "1.0.0");
  await installPluginAsync(home, v1);
  const installed = join(pluginsDir(home), "demo-plugin", "skills", "alpha-skill.md");
  writeFileSync(installed, skillFile("alpha-skill", "用户手改。"), "utf-8");
  const v2 = tmp("nyra-b72-plain-");
  writePlugin(v2, "1.1.0", "第二版。");
  const res = await installPluginAsync(home, v2);
  expect(res.keptModified).toContain("skills/alpha-skill.md");
  // held 是用户自己的改动保留，不是篡改：照常加载。
  expect(verifyPlugin(home, "demo-plugin").ok).toBe(true);
  expect(pluginSkillDirs(home).length).toBe(1);
});

// ---- 市场条目声明一致性 ----

async function seedBotSource(home: string, entryExtra: Record<string, unknown> = {}, opts: { gitRepo?: boolean } = {}): Promise<{ srcDir: string; botDir: string }> {
  const srcDir = tmp("nyra-b72-market-");
  const botDir = join(srcDir, "bots", "demo-bot");
  mkdirSync(join(botDir, "skills"), { recursive: true });
  writeFileSync(join(botDir, "bot.json"), JSON.stringify({
    name: "demo-bot", version: "0.1.0", description: "测试机器人", author: "tester",
    license: "MIT", skills: ["demo-skill"], tools: ["read_file"],
    permissions: ["fs:read-workspace"], mode: "readonly",
  }, null, 2));
  writeFileSync(join(botDir, "skills", "demo-skill.md"), skillFile("demo-skill"));
  writeFileSync(join(srcDir, "index.json"), JSON.stringify({
    version: 1, name: "test-market",
    entries: [{
      id: "demo-bot", kind: "bot", name: "demo-bot", version: "0.1.0",
      description: "测试机器人", author: "tester", license: "MIT",
      path: "bots/demo-bot", tools: ["read_file"], permissions: ["fs:read-workspace"], mode: "readonly",
      ...entryExtra,
    }],
  }, null, 2));
  if (opts.gitRepo) {
    git(srcDir, ["init", "-q"]);
    git(srcDir, ["add", "-A"]);
    git(srcDir, ["commit", "-qm", "market v1"]);
  }
  await addMarketSourceAsync(home, srcDir);
  return { srcDir, botDir };
}

test("Batch72Pin.test_market_declared_commit_and_hash_match_installs_and_pins", async () => {
  const home = tmp("nyra-b72-home-");
  // 先不带声明建源算内容哈希，再把声明写进索引并提交，commit 即 HEAD。
  const { srcDir, botDir } = await seedBotSource(home, {}, { gitRepo: true });
  const contentHash = marketEntryContentHash({
    entry: { id: "demo-bot", kind: "bot", name: "demo-bot", version: "0.1.0", path: "bots/demo-bot" },
    source: { name: "x", kind: "local", path: srcDir, added_at: "" },
    dir: botDir,
  });
  expect(contentHash).toBeTruthy();
  const index = JSON.parse(readFileSync(join(srcDir, "index.json"), "utf-8"));
  index.entries[0].sha256 = contentHash;
  writeFileSync(join(srcDir, "index.json"), JSON.stringify(index, null, 2));
  git(srcDir, ["add", "-A"]);
  git(srcDir, ["commit", "-qm", "declare hash"]);
  const head = git(srcDir, ["rev-parse", "HEAD"]);
  index.entries[0].commit = head;
  writeFileSync(join(srcDir, "index.json"), JSON.stringify(index, null, 2));
  // 索引改动未提交：HEAD 仍是声明的 commit，内容文件未变。
  const prepared = await prepareMarketplaceInstall(home, "demo-bot", { config: {} });
  expect(prepared.sourceCommit).toBe(head);
  expect(prepared.contentHash).toBe(contentHash);
  const res = await executeMarketplaceInstallAsync(home, prepared);
  expect(res.installed.source_commit).toBe(head);
  expect(res.installed.entry_commit).toBe(head);
  expect(res.installed.content_hash).toBe(contentHash);
});

test("Batch72Pin.test_market_declared_commit_mismatch_rejected", async () => {
  const home = tmp("nyra-b72-home-");
  await seedBotSource(home, { commit: SHA_A }, { gitRepo: true });
  await expect(prepareMarketplaceInstall(home, "demo-bot", { config: {} })).rejects.toThrow(/不一致/);
});

test("Batch72Pin.test_market_declared_commit_unverifiable_rejected", async () => {
  const home = tmp("nyra-b72-home-");
  // 源不是 git 仓库却声明 commit：核实不了，fail-closed。
  await seedBotSource(home, { commit: SHA_A });
  await expect(prepareMarketplaceInstall(home, "demo-bot", { config: {} })).rejects.toThrow(/核实不了/);
});

test("Batch72Pin.test_market_declared_hash_mismatch_rejected", async () => {
  const home = tmp("nyra-b72-home-");
  await seedBotSource(home, { sha256: "c".repeat(64) });
  await expect(prepareMarketplaceInstall(home, "demo-bot", { config: {} })).rejects.toThrow(/内容哈希/);
});

test("Batch72Pin.test_market_content_swapped_after_prepare_rejected", async () => {
  const home = tmp("nyra-b72-home-");
  const { botDir } = await seedBotSource(home);
  const prepared = await prepareMarketplaceInstall(home, "demo-bot", { config: {} });
  // 确认后源内容被换：execute 复核拒绝，什么都不装。
  writeFileSync(join(botDir, "skills", "demo-skill.md"), skillFile("demo-skill", "确认后偷换。"));
  await expect(executeMarketplaceInstallAsync(home, prepared)).rejects.toThrow(MarketplaceError);
  await expect(executeMarketplaceInstallAsync(home, prepared)).rejects.toThrow(/与确认时不一致/);
  expect(findInstalled(home, "demo-bot")).toBeNull();
});

test("Batch72Pin.test_market_same_version_drift_needs_confirmed_update", async () => {
  const home = tmp("nyra-b72-home-");
  const { botDir } = await seedBotSource(home);
  const prepared = await prepareMarketplaceInstall(home, "demo-bot", { config: {} });
  await executeMarketplaceInstallAsync(home, prepared);
  const before = findInstalled(home, "demo-bot")!;
  expect(before.content_hash).toBeTruthy();
  // 同版本号、内容漂移：不再静默当最新版，走确认更新 pin。
  writeFileSync(join(botDir, "skills", "demo-skill.md"), skillFile("demo-skill", "同版改内容。"));
  const plan = await prepareMarketplaceUpdate(home, "demo-bot", { config: {} });
  expect(plan.needsUpdate).toBe(true);
  expect(plan.planLines.join("\n")).toContain("版本号没变");
  const res = await executeMarketplaceUpdateAsync(home, plan);
  expect(res.updated).toBe(true);
  const after = findInstalled(home, "demo-bot")!;
  expect(after.content_hash).toBeTruthy();
  expect(after.content_hash).not.toBe(before.content_hash);
  // 更新后内容与源一致，再查更新应为最新。
  const plan2 = await prepareMarketplaceUpdate(home, "demo-bot", { config: {} });
  expect(plan2.needsUpdate).toBe(false);
});

test("Batch72Pin.test_market_local_git_source_records_commit", async () => {
  const home = tmp("nyra-b72-home-");
  const { srcDir } = await seedBotSource(home, {}, { gitRepo: true });
  const head = git(srcDir, ["rev-parse", "HEAD"]);
  expect(loadMarketSources(home)[0]!.commit).toBe(head);
});

test("Batch72Pin.test_market_url_install_pins_cloned_commit", async () => {
  const home = tmp("nyra-b72-home-");
  const repo = tmp("nyra-b72-botrepo-");
  mkdirSync(join(repo, "skills"), { recursive: true });
  writeFileSync(join(repo, "bot.json"), JSON.stringify({
    name: "url-bot", version: "0.1.0", description: "URL 机器人", author: "tester",
    license: "MIT", skills: ["url-skill"], tools: ["read_file"],
    permissions: ["fs:read-workspace"], mode: "readonly",
  }, null, 2));
  writeFileSync(join(repo, "skills", "url-skill.md"), skillFile("url-skill"));
  git(repo, ["init", "-q"]);
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-qm", "url bot v1"]);
  const head = git(repo, ["rev-parse", "HEAD"]);
  const prepared = await prepareMarketplaceInstallFromUrl(home, pathToFileURL(repo).href, { config: {} });
  try {
    expect(prepared.sourceCommit).toBe(head);
    const res = await executeMarketplaceInstallAsync(home, prepared);
    expect(res.installed.source_commit).toBe(head);
    expect(res.installed.content_hash).toBeTruthy();
    expect(existsSync(join(home, "plugins", "url-bot", "bot.json"))).toBe(true);
  } finally {
    prepared.cleanup?.();
  }
});
