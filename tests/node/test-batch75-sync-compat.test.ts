// tests/node/test-batch75-sync-compat.test.ts — 第 75 批子任务 C。
// 同步兼容路径收尾：listMarketEntries / listMarketplacePublic /
// creator installStagedPlugin 补 async 版，生产 async 链路改走
// async（runCreator 已切换；CLI/工具/网关接线点由协调员改），
// plugins/marketplace/creator 的同步导出逐个登记 @deprecated 兼容。
// 守卫：async 与同步版结果同口径、同步版仍可用、登记注释不丢、
// async 路径源码不回落同步版。全部本地临时目录 + 本地 git 仓库。
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  addMarketSourceAsync, listMarketEntries, listMarketEntriesAsync,
  listMarketplacePublic, listMarketplacePublicAsync,
} from "../../src/marketplace.ts";
import {
  buildBuiltinPlugin, installStagedPlugin, installStagedPluginAsync,
  runCreator, stagingDirFor,
} from "../../src/creator.ts";
import { listPlugins, pluginsDir } from "../../src/plugins.ts";

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function cleanup(...dirs: string[]): void {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
}

function git(dir: string, args: string[]): string {
  const r = spawnSync("git", ["-C", dir, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} 失败：${r.stderr}`);
  return r.stdout.trim();
}

function goodSkillMd(name: string): string {
  return `---\nname: ${name}\ndescription: 一个干净的测试技能\nwhen: 测试时\nkeywords: test\n---\n\n先读文件，再动手。\n`;
}

/** git 仓库根市场源：1 机器人（评分含 rev-parse）+ 1 技能 + 1 模板。 */
function makeGitMarketSource(): string {
  const dir = tmp("nyra-b75-market-src-");
  const botDir = join(dir, "bots", "demo-bot");
  mkdirSync(join(botDir, "skills"), { recursive: true });
  writeFileSync(join(botDir, "bot.json"), JSON.stringify({
    name: "demo-bot", version: "0.2.0", description: "测试机器人", author: "tester",
    license: "MIT", homepage: "https://example.com/demo-bot",
    skills: ["demo-skill"], tools: ["read_file"],
    permissions: ["fs:read-workspace"], mode: "readonly",
  }, null, 2) + "\n", "utf-8");
  writeFileSync(join(botDir, "skills", "demo-skill.md"), goodSkillMd("demo-skill"), "utf-8");
  mkdirSync(join(dir, "skills"), { recursive: true });
  writeFileSync(join(dir, "skills", "good-skill.md"), goodSkillMd("good-skill"), "utf-8");
  mkdirSync(join(dir, "templates"), { recursive: true });
  writeFileSync(join(dir, "templates", "demo-template.md"), "# 模板\n", "utf-8");
  writeFileSync(join(dir, "index.json"), JSON.stringify({
    version: 1, name: "test-market-b75",
    entries: [
      { id: "demo-bot", kind: "bot", name: "demo-bot", version: "0.2.0", description: "测试机器人", author: "tester", license: "MIT", source: "https://example.com/demo-bot", path: "bots/demo-bot", tools: ["read_file"], permissions: ["fs:read-workspace"], mode: "readonly" },
      { id: "good-skill", kind: "skill", name: "good-skill", version: "0.1.0", description: "干净技能", author: "tester", license: "MIT", source: "https://example.com/good-skill", path: "skills/good-skill.md" },
      { id: "demo-template", kind: "template", name: "demo-template", version: "0.1.0", description: "模板", author: "tester", path: "templates/demo-template.md" },
    ],
  }, null, 2) + "\n", "utf-8");
  git(dir, ["init", "-q"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", "market"]);
  return dir;
}

test("Batch75SyncCompat.test_list_entries_async_matches_sync", async () => {
  const home = tmp("nyra-b75-home-");
  const src = makeGitMarketSource();
  try {
    await addMarketSourceAsync(home, src);
    const sync = listMarketEntries(home);
    const asyncList = await listMarketEntriesAsync(home);
    const shape = (l: typeof sync) => l.map((e) => ({
      id: e.entry.id, source: e.source, score: e.botReady.score, missing: e.botReady.missing,
    }));
    expect(shape(asyncList)).toEqual(shape(sync));
    // 排序口径：Bot Ready 高分在前，模板不参与评分垫底。
    expect(asyncList[0]!.entry.id).toBe("demo-bot");
    expect(asyncList[0]!.botReady.score).toBe(100);
    expect(asyncList[asyncList.length - 1]!.entry.id).toBe("demo-template");
    // query / source 过滤同口径。
    expect((await listMarketEntriesAsync(home, { query: "good" })).map((e) => e.entry.id)).toEqual(["good-skill"]);
    expect(await listMarketEntriesAsync(home, { source: "不存在的源" })).toEqual([]);
    expect(listMarketEntries(home, { query: "good" }).map((e) => e.entry.id)).toEqual(["good-skill"]);
  } finally {
    cleanup(home, src);
  }
});

test("Batch75SyncCompat.test_list_public_async_matches_sync", async () => {
  const home = tmp("nyra-b75-home-");
  const src = makeGitMarketSource();
  try {
    await addMarketSourceAsync(home, src);
    const sync = listMarketplacePublic(home);
    const asyncView = await listMarketplacePublicAsync(home);
    expect(asyncView).toEqual(sync);
    expect(asyncView.entries.map((e) => e.id)).toContain("demo-bot");
    // 公开视图不带绝对路径。
    expect(JSON.stringify(asyncView)).not.toContain(src);
  } finally {
    cleanup(home, src);
  }
});

test("Batch75SyncCompat.test_list_entries_async_rejects_path_escape_like_sync", async () => {
  const home = tmp("nyra-b75-home-");
  const src = tmp("nyra-b75-evil-src-");
  try {
    writeFileSync(join(src, "index.json"), JSON.stringify({
      version: 1, name: "evil-market",
      entries: [{ id: "evil", kind: "bot", name: "evil", version: "0.1.0", path: "../../etc" }],
    }, null, 2) + "\n", "utf-8");
    await addMarketSourceAsync(home, src);
    expect(() => listMarketEntries(home)).toThrow("越出市场源目录");
    let caught: unknown = null;
    try {
      await listMarketEntriesAsync(home);
    } catch (err: unknown) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(String((caught as Error).message)).toContain("越出市场源目录");
  } finally {
    cleanup(home, src);
  }
});

test("Batch75SyncCompat.test_creator_install_async_and_sync_compat", async () => {
  const homeAsync = tmp("nyra-b75-creator-home-");
  const homeSync = tmp("nyra-b75-creator-home-");
  const work = tmp("nyra-b75-creator-work-");
  try {
    const staging = stagingDirFor(work, "pomodoro");
    buildBuiltinPlugin("pomodoro", staging);
    const { install, report } = await installStagedPluginAsync(homeAsync, staging);
    expect(report.ok).toBe(true);
    expect(install.name).toBe("pomodoro");
    expect(existsSync(join(pluginsDir(homeAsync), "pomodoro", "panel", "pomodoro.html"))).toBe(true);
    expect(listPlugins(homeAsync).map((p) => p.name)).toEqual(["pomodoro"]);
    // 同步兼容版仍可用、结果同口径。
    const syncResult = installStagedPlugin(homeSync, staging);
    expect(syncResult.install.name).toBe("pomodoro");
    expect(syncResult.install.treeHash).toBe(install.treeHash);
    expect(listPlugins(homeSync).map((p) => p.name)).toEqual(["pomodoro"]);
  } finally {
    cleanup(homeAsync, homeSync, work);
  }
});

test("Batch75SyncCompat.test_creator_install_async_rejects_unverified_like_sync", async () => {
  const home = tmp("nyra-b75-creator-home-");
  const work = tmp("nyra-b75-creator-work-");
  try {
    const staging = stagingDirFor(work, "broken");
    mkdirSync(join(staging, "skills"), { recursive: true });
    writeFileSync(join(staging, "plugin.json"), JSON.stringify({
      name: "broken", version: "0.1.0", skills: ["ghost"], tools: ["read_file"], permissions: ["fs:read-workspace"],
    }), "utf-8");
    expect(() => installStagedPlugin(home, staging)).toThrow("插件验证未通过，拒绝安装");
    let caught: unknown = null;
    try {
      await installStagedPluginAsync(home, staging);
    } catch (err: unknown) {
      caught = err;
    }
    expect(String((caught as Error).message)).toContain("插件验证未通过，拒绝安装");
    expect(listPlugins(home)).toEqual([]);
  } finally {
    cleanup(home, work);
  }
});

test("Batch75SyncCompat.test_run_creator_auto_approve_installs_via_async_chain", async () => {
  const home = tmp("nyra-b75-creator-home-");
  const work = tmp("nyra-b75-creator-work-");
  try {
    const result = await runCreator("做个番茄钟", { home, workdir: work, autoApprove: true });
    expect(result.status).toBe("installed");
    expect(result.install?.name).toBe("pomodoro");
    expect(listPlugins(home).length).toBe(1);
  } finally {
    cleanup(home, work);
  }
});

/** 同步兼容导出登记表：每个同步版须带 @deprecated 登记、且有 async 双生版。 */
const SYNC_COMPAT_REGISTRY: { file: string; sync: string; asyncTwin: string }[] = [
  { file: "src/plugins.ts", sync: "gitHeadCommit", asyncTwin: "gitHeadCommitAsync" },
  { file: "src/plugins.ts", sync: "previewPluginInstall", asyncTwin: "previewPluginInstallAsync" },
  { file: "src/plugins.ts", sync: "installPlugin", asyncTwin: "installPluginAsync" },
  { file: "src/marketplace.ts", sync: "addMarketSource", asyncTwin: "addMarketSourceAsync" },
  { file: "src/marketplace.ts", sync: "listMarketEntries", asyncTwin: "listMarketEntriesAsync" },
  { file: "src/marketplace.ts", sync: "resolveMarketSourceCommit", asyncTwin: "resolveMarketSourceCommitAsync" },
  { file: "src/marketplace.ts", sync: "verifyMarketplaceEntry", asyncTwin: "verifyMarketplaceEntryAsync" },
  { file: "src/marketplace.ts", sync: "computeBotReadyForDir", asyncTwin: "computeBotReadyForDirAsync" },
  { file: "src/marketplace.ts", sync: "executeMarketplaceInstall", asyncTwin: "executeMarketplaceInstallAsync" },
  { file: "src/marketplace.ts", sync: "executeMarketplaceUpdate", asyncTwin: "executeMarketplaceUpdateAsync" },
  { file: "src/marketplace.ts", sync: "listMarketplacePublic", asyncTwin: "listMarketplacePublicAsync" },
  { file: "src/creator.ts", sync: "installStagedPlugin", asyncTwin: "installStagedPluginAsync" },
];

test("Batch75SyncCompat.test_sync_exports_registered_deprecated_with_async_twins", () => {
  const cache = new Map<string, string>();
  const read = (file: string): string => {
    if (!cache.has(file)) cache.set(file, readFileSync(resolve(import.meta.dir, "../..", file), "utf-8"));
    return cache.get(file)!;
  };
  for (const { file, sync, asyncTwin } of SYNC_COMPAT_REGISTRY) {
    const text = read(file);
    const syncIdx = text.indexOf(`export function ${sync}(`);
    expect(syncIdx).toBeGreaterThan(-1);
    // 登记注释紧贴导出之前（注释块内），不许登记丢失或漂移到别处。
    const before = text.slice(Math.max(0, syncIdx - 700), syncIdx);
    expect(before).toContain("@deprecated");
    expect(before).toContain("第 75 批登记");
    expect(text).toContain(`export async function ${asyncTwin}(`);
  }
});

test("Batch75SyncCompat.test_async_paths_do_not_fall_back_to_sync_versions", () => {
  const marketplace = readFileSync(resolve(import.meta.dir, "../../src/marketplace.ts"), "utf-8");
  const creator = readFileSync(resolve(import.meta.dir, "../../src/creator.ts"), "utf-8");
  // listMarketEntriesAsync 函数体只走 async 评分，不回落同步版。
  const listAsyncBody = marketplace.slice(
    marketplace.indexOf("export async function listMarketEntriesAsync("),
    marketplace.indexOf("// ---- 机器人清单"),
  );
  expect(listAsyncBody).toContain("computeBotReadyForDirAsync(");
  expect(listAsyncBody).not.toMatch(/computeBotReadyForDir\(/);
  // listMarketplacePublicAsync 只走 async 列表。
  const publicAsyncBody = marketplace.slice(
    marketplace.indexOf("export async function listMarketplacePublicAsync("),
    marketplace.indexOf("function marketplacePublicView("),
  );
  expect(publicAsyncBody).toContain("listMarketEntriesAsync(");
  expect(publicAsyncBody).not.toMatch(/listMarketEntries\(/);
  // runCreator（async 生产链路）只走 async 安装。
  const runCreatorBody = creator.slice(creator.indexOf("export async function runCreator("));
  expect(runCreatorBody).toContain("await installStagedPluginAsync(");
  expect(runCreatorBody).not.toMatch(/installStagedPlugin\(/);
});
