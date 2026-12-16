// tests/node/test-batch78-plugin-pin-fetch.test.ts — 第 78 批 C：
// 插件按 pin SHA 拉回旧版 + 市场源 refresh（第 72 批登记未修两件）。
// 全部本地临时目录 + 本地 git 仓库，不联网：
//  - 按确切 SHA fetch/checkout 旧版，拉不到/形状不对/哈希不符拒绝，
//    不静默换成来源最新版；不豁免降级守卫；不动用户仓库工作树。
//  - 市场源 refresh 重新拉取清单、与旧快照和已装 pin 核对，漂移
//    明示，refresh 不改已装内容与 pin；清单坏/登记被改拒绝更新。
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decidePinnedFetch, diffMarketIndexPins } from "../../src/pluginPin.ts";
import {
  PluginError, formatPluginInstallPreview, installPluginAsync,
  listPlugins, lockPath, pluginsDir, previewPluginInstallAsync,
} from "../../src/plugins.ts";
import {
  MarketplaceError, addMarketSourceAsync, executeMarketplaceInstallAsync, findInstalled,
  formatMarketSourceRefresh, loadMarketSources, marketplaceSourcesDir,
  prepareMarketplaceInstall, refreshMarketSourceAsync,
  saveMarketSources,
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

function makeGitPlugin(): { dir: string; sha: string } {
  const dir = tmp("nyra-b78-plugin-");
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

test("Batch78PinFetch.test_decide_pinned_fetch_matrix", () => {
  expect(decidePinnedFetch(SHA_A, SHA_A)).toEqual({ action: "ok", commit: SHA_A });
  // 可变引用/短 SHA 不是 pin：形状不对直接拒绝。
  for (const bad of ["main", "HEAD", SHA_A.slice(0, 12), "", null, undefined]) {
    const v = decidePinnedFetch(bad, SHA_A);
    expect(v.action).toBe("reject");
    if (v.action === "reject") expect(v.reason).toContain("确切 commit SHA");
  }
  // checkout 到别的版本（哪怕更新）不冒充 pin 住的旧版。
  const mismatch = decidePinnedFetch(SHA_A, SHA_B);
  expect(mismatch.action).toBe("reject");
  if (mismatch.action === "reject") {
    expect(mismatch.reason).toContain(SHA_A);
    expect(mismatch.reason).toContain(SHA_B);
  }
  expect(decidePinnedFetch(SHA_A, null).action).toBe("reject");
});

test("Batch78PinFetch.test_diff_market_index_pins", () => {
  const diff = diffMarketIndexPins(
    [
      { id: "keep", kind: "bot", version: "1.0.0", path: "bots/keep", commit: SHA_A },
      { id: "gone", kind: "skill", version: "1.0.0", path: "skills/gone.md" },
      { id: "same", kind: "bot", version: "1.0.0", path: "bots/same" },
    ],
    [
      { id: "keep", kind: "bot", version: "1.1.0", path: "bots/keep", commit: SHA_B, sha256: "c".repeat(64) },
      { id: "same", kind: "bot", version: "1.0.0", path: "bots/same" },
      { id: "new-one", kind: "template", version: "0.1.0", path: "templates/new.yaml" },
    ],
  );
  expect(diff.added).toEqual(["new-one"]);
  expect(diff.removed).toEqual(["gone"]);
  expect(diff.changed.length).toBe(1);
  expect(diff.changed[0]!.id).toBe("keep");
  const text = diff.changed[0]!.changes.join("；");
  expect(text).toContain("版本 1.0.0 → 1.1.0");
  expect(text).toContain(`声明 commit ${SHA_A.slice(0, 12)} → ${SHA_B.slice(0, 12)}`);
  expect(text).toContain("声明内容哈希 （未声明） → " + "c".repeat(12));
  // 无变化时三表皆空。
  const none = diffMarketIndexPins(
    [{ id: "x", version: "1.0.0" }],
    [{ id: "x", version: "1.0.0" }],
  );
  expect(none).toEqual({ added: [], removed: [], changed: [] });
});

// ---- 插件按 pin SHA 拉回旧版 ----

test("Batch78PinFetch.test_fetch_pinned_old_version_after_upstream_moves", async () => {
  const home = tmp("nyra-b78-home-");
  const { dir, sha: sha1 } = makeGitPlugin();
  try {
    const first = await installPluginAsync(home, dir);
    expect(first.commit).toBe(sha1);
    // 上游前进到 v2：普通重装撞 pin 不一致拒绝（第 72 批口径不变）。
    const sha2 = commitPluginV2(dir);
    await expect(installPluginAsync(home, dir)).rejects.toThrow(/拒绝静默更新 pin/);
    // 按 pin 拉回旧版：预览看到的是 v1、pin 不更新、摘要明示。
    const preview = await previewPluginInstallAsync(dir, home, { fetchCommit: sha1 });
    expect(preview.version).toBe("1.0.0");
    expect(preview.commit).toBe(sha1);
    expect(preview.fetchCommit).toBe(sha1);
    expect(preview.pinnedCommit).toBe(sha1);
    expect(preview.pinWillUpdate).toBe(false);
    expect(formatPluginInstallPreview(preview)).toContain("按 pin 拉取");
    const res = await installPluginAsync(home, dir, {
      fetchCommit: sha1, expectedTreeHash: preview.treeHash, expectedCommit: preview.commit,
    });
    expect(res.version).toBe("1.0.0");
    expect(res.commit).toBe(sha1);
    expect(res.pinUpdated).toBe(false);
    const installedSkill = readFileSync(join(pluginsDir(home), "demo-plugin", "skills", "alpha-skill.md"), "utf-8");
    expect(installedSkill).not.toContain("第二版补充");
    // 用户自己的仓库工作树没被 checkout 动过：HEAD 与文件仍是 v2。
    expect(git(dir, ["rev-parse", "HEAD"])).toBe(sha2);
    expect(readFileSync(join(dir, "skills", "alpha-skill.md"), "utf-8")).toContain("第二版补充");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch78PinFetch.test_fetch_pinned_async_twin", async () => {
  const home = tmp("nyra-b78-home-");
  const { dir, sha: sha1 } = makeGitPlugin();
  try {
    await installPluginAsync(home, dir);
    commitPluginV2(dir);
    const preview = await previewPluginInstallAsync(dir, home, { fetchCommit: sha1 });
    expect(preview.version).toBe("1.0.0");
    const res = await installPluginAsync(home, dir, { fetchCommit: sha1 });
    expect(res.commit).toBe(sha1);
    expect(listPlugins(home)[0]!.version).toBe("1.0.0");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch78PinFetch.test_fetch_pinned_fail_closed_cases", async () => {
  const home = tmp("nyra-b78-home-");
  const { dir, sha: sha1 } = makeGitPlugin();
  const plain = tmp("nyra-b78-plain-");
  try {
    await installPluginAsync(home, dir);
    commitPluginV2(dir);
    // 仓库里没有的 SHA：拉不到就拒绝，不改装 HEAD，记录不变。
    await expect(installPluginAsync(home, dir, { fetchCommit: SHA_A })).rejects.toThrow(PluginError);
    await expect(installPluginAsync(home, dir, { fetchCommit: SHA_A })).rejects.toThrow(/按 pin 拉取失败/);
    expect(listPlugins(home)[0]!.commit).toBe(sha1);
    expect(listPlugins(home)[0]!.version).toBe("1.0.0");
    // 分支名/短 SHA 不是确切 pin，拉取前拒绝。
    await expect(installPluginAsync(home, dir, { fetchCommit: "main" })).rejects.toThrow(/确切 commit SHA/);
    await expect(previewPluginInstallAsync(dir, home, { fetchCommit: sha1.slice(0, 12) })).rejects.toThrow(/确切 commit SHA/);
    // 非 git 本地目录没有旧版可拉，拒绝拿当前内容冒充。
    writePlugin(plain, "1.0.0");
    await expect(installPluginAsync(home, plain, { fetchCommit: sha1 })).rejects.toThrow(/只支持 git 来源/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
    rmSync(plain, { recursive: true, force: true });
  }
});

test("Batch78PinFetch.test_fetch_pinned_tree_hash_mismatch_rejected", async () => {
  const home = tmp("nyra-b78-home-");
  const { dir, sha: sha1 } = makeGitPlugin();
  try {
    await installPluginAsync(home, dir);
    commitPluginV2(dir);
    // 账本 tree_hash 被改：同 SHA 拉回的内容与 pin 记录对不上，拒绝。
    const lock = JSON.parse(readFileSync(lockPath(home), "utf-8"));
    lock.plugins["demo-plugin"].tree_hash = "d".repeat(64);
    writeFileSync(lockPath(home), JSON.stringify(lock, null, 2), "utf-8");
    await expect(installPluginAsync(home, dir, { fetchCommit: sha1 })).rejects.toThrow(/内容树哈希与 pin 记录不一致/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch78PinFetch.test_fetch_pinned_rollback_still_needs_force_for_downgrade", async () => {
  const home = tmp("nyra-b78-home-");
  const { dir, sha: sha1 } = makeGitPlugin();
  try {
    await installPluginAsync(home, dir);
    const sha2 = commitPluginV2(dir);
    // 显式升级到 v2，pin 跟到 sha2。
    const up = await installPluginAsync(home, dir, { force: true });
    expect(up.commit).toBe(sha2);
    // 回滚旧版是降级：fetchCommit 不豁免守卫，无 --force 拒绝。
    await expect(installPluginAsync(home, dir, { fetchCommit: sha1 })).rejects.toThrow(/降级请加 --force/);
    const back = await installPluginAsync(home, dir, { fetchCommit: sha1, force: true });
    expect(back.version).toBe("1.0.0");
    expect(back.commit).toBe(sha1);
    expect(listPlugins(home)[0]!.pin?.commit).toBe(sha1);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- 市场源 refresh ----

async function seedMarket(home: string): Promise<{ srcDir: string; botDir: string; head: string; name: string }> {
  const srcDir = tmp("nyra-b78-market-");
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
    }],
  }, null, 2));
  git(srcDir, ["init", "-q"]);
  git(srcDir, ["add", "-A"]);
  git(srcDir, ["commit", "-qm", "market v1"]);
  const source = await addMarketSourceAsync(home, srcDir);
  return { srcDir, botDir, head: git(srcDir, ["rev-parse", "HEAD"]), name: source.name };
}

test("Batch78PinFetch.test_market_refresh_reports_drift_without_touching_installed_pin", async () => {
  const home = tmp("nyra-b78-home-");
  const { srcDir, botDir, head: head1, name } = await seedMarket(home);
  try {
    // 登记时存了清单快照与源 commit。
    const registered = loadMarketSources(home)[0]!;
    expect(registered.commit).toBe(head1);
    expect(registered.index_snapshot?.map((e) => e.id)).toEqual(["demo-bot"]);
    const prepared = await prepareMarketplaceInstall(home, "demo-bot", { config: {} });
    await executeMarketplaceInstallAsync(home, prepared);
    const installedBefore = findInstalled(home, "demo-bot")!;
    expect(installedBefore.source_commit).toBe(head1);

    // 源前进：条目升版、内容改动、新增条目，提交新 commit。
    writeFileSync(join(botDir, "skills", "demo-skill.md"), skillFile("demo-skill", "新版内容。"));
    const index = JSON.parse(readFileSync(join(srcDir, "index.json"), "utf-8"));
    index.entries[0].version = "0.2.0";
    index.entries.push({
      id: "extra-skill", kind: "skill", name: "extra-skill", version: "0.1.0",
      path: "skills/extra-skill.md", license: "MIT",
    });
    mkdirSync(join(srcDir, "skills"), { recursive: true });
    writeFileSync(join(srcDir, "skills", "extra-skill.md"), skillFile("extra-skill"));
    writeFileSync(join(srcDir, "index.json"), JSON.stringify(index, null, 2));
    git(srcDir, ["add", "-A"]);
    git(srcDir, ["commit", "-qm", "market v2"]);
    const head2 = git(srcDir, ["rev-parse", "HEAD"]);

    const result = await refreshMarketSourceAsync(home, name);
    expect(result.previousCommit).toBe(head1);
    expect(result.commit).toBe(head2);
    expect(result.commitChanged).toBe(true);
    expect(result.added).toEqual(["extra-skill"]);
    expect(result.removed).toEqual([]);
    expect(result.changed.map((d) => d.id)).toEqual(["demo-bot"]);
    expect(result.changed[0]!.changes.join("；")).toContain("版本 0.1.0 → 0.2.0");
    // 已装漂移明示，但已装 pin 与内容未被 refresh 动过。
    const drift = result.installedDrift.find((d) => d.id === "demo-bot");
    expect(drift).toBeTruthy();
    expect(drift!.changes.join("；")).toContain("清单版本 v0.1.0 → v0.2.0");
    expect(drift!.changes.join("；")).toContain("内容哈希");
    const installedAfter = findInstalled(home, "demo-bot")!;
    expect(installedAfter.source_commit).toBe(installedBefore.source_commit);
    expect(installedAfter.content_hash).toBe(installedBefore.content_hash);
    expect(installedAfter.version).toBe("0.1.0");
    // 登记更新到新 commit/快照/refreshed_at，文案明示不静默更新。
    const refreshed = loadMarketSources(home)[0]!;
    expect(refreshed.commit).toBe(head2);
    expect(refreshed.refreshed_at).toBe(result.refreshedAt);
    expect(refreshed.index_snapshot?.map((e) => e.id).sort()).toEqual(["demo-bot", "extra-skill"]);
    const text = formatMarketSourceRefresh(result);
    expect(text).toContain("已装条目与 pin 核对");
    expect(text).toContain("不更新已装内容");
    // 再 refresh 一次：清单层面无新漂移（快照已更新）。
    const again = await refreshMarketSourceAsync(home, name);
    expect(again.commitChanged).toBe(false);
    expect(again.added).toEqual([]);
    expect(again.removed).toEqual([]);
    expect(again.changed).toEqual([]);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(srcDir, { recursive: true, force: true });
  }
});

test("Batch78PinFetch.test_market_refresh_no_drift_and_unknown_source", async () => {
  const home = tmp("nyra-b78-home-");
  const { srcDir, name } = await seedMarket(home);
  try {
    const result = await refreshMarketSourceAsync(home, name);
    expect(result.commitChanged).toBe(false);
    expect(result.added).toEqual([]);
    expect(result.changed).toEqual([]);
    expect(result.installedDrift).toEqual([]);
    expect(formatMarketSourceRefresh(result)).toContain("清单无漂移");
    await expect(refreshMarketSourceAsync(home, "no-such-source")).rejects.toThrow(MarketplaceError);
    await expect(refreshMarketSourceAsync(home, "no-such-source")).rejects.toThrow(/没有登记的市场源/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(srcDir, { recursive: true, force: true });
  }
});

test("Batch78PinFetch.test_market_refresh_invalid_index_rejected_registry_untouched", async () => {
  const home = tmp("nyra-b78-home-");
  const { srcDir, head: head1, name } = await seedMarket(home);
  try {
    writeFileSync(join(srcDir, "index.json"), "{ 不是合法 json", "utf-8");
    await expect(refreshMarketSourceAsync(home, name)).rejects.toThrow(/清单无效，拒绝更新/);
    const after = loadMarketSources(home)[0]!;
    expect(after.commit).toBe(head1);
    expect(after.refreshed_at).toBeUndefined();
    expect(after.index_snapshot?.map((e) => e.id)).toEqual(["demo-bot"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(srcDir, { recursive: true, force: true });
  }
});

test("Batch78PinFetch.test_market_refresh_tampered_git_registry_rejected", async () => {
  const home = tmp("nyra-b78-home-");
  try {
    // 登记被改成 file:// 地址：refresh 不拉登记外的地址，旧克隆不动。
    const cloneDir = join(marketplaceSourcesDir(home), "evil-market");
    mkdirSync(cloneDir, { recursive: true });
    writeFileSync(join(cloneDir, "index.json"), JSON.stringify({ version: 1, entries: [] }), "utf-8");
    saveMarketSources(home, [{
      name: "evil-market", kind: "git", path: cloneDir,
      url: "file:///tmp/evil", added_at: new Date().toISOString(), commit: SHA_A,
    }]);
    await expect(refreshMarketSourceAsync(home, "evil-market")).rejects.toThrow(/git 地址无效，拒绝 refresh/);
    expect(existsSync(join(cloneDir, "index.json"))).toBe(true);
    // 登记路径指向登记外目录：不搬动它。
    saveMarketSources(home, [{
      name: "evil-market", kind: "git", path: join(home, "elsewhere"),
      url: "https://example.com/market.git", added_at: new Date().toISOString(), commit: SHA_A,
    }]);
    await expect(refreshMarketSourceAsync(home, "evil-market")).rejects.toThrow(/登记路径与口径不一致.*拒绝 refresh/);
    expect(existsSync(join(cloneDir, "index.json"))).toBe(true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch78PinFetch.test_cli_wiring_pinned_and_refresh", () => {
  const src = readFileSync(join(process.cwd(), "src", "cli.ts"), "utf-8");
  expect(src).toContain('"--pinned"');
  expect(src).toContain('"--commit"');
  expect(src).toContain("previewPluginInstallAsync(arg, home, { fetchCommit })");
  expect(src).toContain("refreshMarketSourceAsync(home, name)");
  expect(src).toContain("formatMarketSourceRefresh(result)");
  expect(src).toContain("refresh <源名>");
});
