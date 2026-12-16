// tests/node/test-batch74-clone-async.test.ts — 第 74 批子任务 A。
// plugins/marketplace 的 git clone/rev-parse 改 async spawn + 进程组
// 升级杀 + 信号登记（runGitAsync，复用 procTree）：同步导出契约保留，
// 新增 async 变体，文件内既有 async 链（prepare*/publish/update 准备）
// 改走 async。超时/封顶/env 口径与同步版对齐，错误语义不吞。
// 全部本地临时目录 + 本地 git 仓库，不联网（clone 失败用例打环回
// 关闭端口，连接立即拒绝）。
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  PluginError, gitHeadCommit, gitHeadCommitAsync, installPluginAsync,
  listPlugins, previewPluginInstallAsync, runGitAsync,
} from "../../src/plugins.ts";
import {
  MarketplaceError, addMarketSource, addMarketSourceAsync,
  executeMarketplaceInstallAsync, executeMarketplaceUpdateAsync,
  findInstalled, loadMarketSources, prepareMarketplaceInstall,
  prepareMarketplaceInstallFromUrl, prepareMarketplaceUpdate,
  resolveMarketEntry, verifyMarketplaceEntry, verifyMarketplaceEntryAsync,
} from "../../src/marketplace.ts";
import { trackedProcessTreeCount } from "../../src/procTree.ts";
import { buildChildEnv } from "../../src/childEnv.ts";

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

function commitAll(dir: string, message: string): string {
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", message]);
  return git(dir, ["rev-parse", "HEAD"]);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function writePlugin(dir: string, version: string): void {
  mkdirSync(join(dir, "skills"), { recursive: true });
  writeFileSync(join(dir, "skills", "alpha-skill.md"),
    "---\nname: alpha-skill\ndescription: 测试技能\nwhen: 测试时\nkeywords: 测试\n---\n指令：alpha。\n", "utf-8");
  writeFileSync(join(dir, "plugin.json"), JSON.stringify({
    name: "demo-plugin", version, description: "演示插件", author: "test", license: "MIT",
    skills: ["alpha-skill"],
  }, null, 2) + "\n", "utf-8");
}

function makeGitPlugin(): { dir: string; sha: string } {
  const dir = tmp("nyra-b74-plugin-");
  writePlugin(dir, "1.0.0");
  git(dir, ["init", "-q"]);
  return { dir, sha: commitAll(dir, "v1") };
}

function goodSkillMd(name: string): string {
  return `---\nname: ${name}\ndescription: 一个干净的测试技能\nwhen: 测试时\nkeywords: test\n---\n\n先读文件，再动手。\n`;
}

/** 市场源目录（git 仓库根）：index.json + bots/demo-bot，返回目录与 commit。 */
function makeGitMarketSource(version: string): { dir: string; sha: string } {
  const dir = tmp("nyra-b74-market-src-");
  writeBotEntry(dir, version);
  git(dir, ["init", "-q"]);
  return { dir, sha: commitAll(dir, `market ${version}`) };
}

function writeBotEntry(sourceDir: string, version: string): void {
  const botDir = join(sourceDir, "bots", "demo-bot");
  mkdirSync(join(botDir, "skills"), { recursive: true });
  writeFileSync(join(botDir, "bot.json"), JSON.stringify({
    name: "demo-bot", version, description: "测试机器人", author: "tester",
    license: "MIT", homepage: "https://example.com/demo-bot",
    skills: ["demo-bot-skill"], tools: ["read_file"],
    permissions: ["fs:read-workspace"], mode: "readonly",
  }, null, 2) + "\n", "utf-8");
  writeFileSync(join(botDir, "skills", "demo-bot-skill.md"), goodSkillMd("demo-bot-skill"), "utf-8");
  writeFileSync(join(sourceDir, "index.json"), JSON.stringify({
    version: 1, name: "test-market-b74",
    entries: [{
      id: "demo-bot", kind: "bot", name: "demo-bot", version,
      description: "测试机器人", author: "tester", license: "MIT",
      source: "https://example.com/demo-bot", path: "bots/demo-bot",
      tools: ["read_file"], permissions: ["fs:read-workspace"], mode: "readonly",
    }],
  }, null, 2) + "\n", "utf-8");
}

test("Batch74Clone.test_run_git_async_timeout_kills_process_group_and_unregisters", async () => {
  const dir = tmp("nyra-b74-hang-");
  try {
    // 父子都忽略 SIGTERM：超时须 TERM 整组、宽限后 KILL 整组，孙进程不成孤儿。
    const pidFile = join(dir, "grandchild.pid");
    const script = join(dir, "hang.mjs");
    writeFileSync(script, [
      'import { spawn } from "node:child_process";',
      'import { writeFileSync } from "node:fs";',
      'process.on("SIGTERM", () => {});',
      'const child = spawn(process.execPath, ["-e", "process.on(\'SIGTERM\', () => {}); setInterval(() => {}, 1000);"], { stdio: "ignore" });',
      `writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
      "setInterval(() => {}, 1000);",
      "",
    ].join("\n"));
    const trackedBefore = trackedProcessTreeCount();
    const started = Date.now();
    const result = await runGitAsync([script], {
      timeoutMs: 300, env: buildChildEnv(), label: "b74-test-hang", command: process.execPath,
    });
    const elapsed = Date.now() - started;
    expect(result.status).toBeNull();
    expect(result.stderr).toContain("超时");
    expect(elapsed).toBeLessThan(6000);
    // 信号登记随 close 自动注销，不留登记残余。
    expect(trackedProcessTreeCount()).toBe(trackedBefore);
    const grandchildPid = Number(readFileSync(pidFile, "utf-8"));
    expect(Number.isInteger(grandchildPid)).toBe(true);
    let alive = true;
    for (let i = 0; i < 50 && alive; i++) {
      try { process.kill(grandchildPid, 0); } catch { alive = false; }
      if (alive) await sleep(100);
    }
    expect(alive).toBe(false);
  } finally { cleanup(dir); }
}, 30000);

test("Batch74Clone.test_run_git_async_output_cap_and_env", async () => {
  const dir = tmp("nyra-b74-cap-");
  try {
    const script = join(dir, "spew.mjs");
    writeFileSync(script, [
      'process.stdout.write(`marker=${process.env.B74_MARKER ?? "missing"}\\n`);',
      'process.stdout.write("x".repeat(2 * 1024 * 1024));',
      "",
    ].join("\n"));
    const result = await runGitAsync([script], {
      timeoutMs: 10000,
      env: { ...buildChildEnv(), B74_MARKER: "yes" },
      label: "b74-test-cap", command: process.execPath,
    });
    expect(result.status).toBe(0);
    expect(result.stdout.startsWith("marker=yes\n")).toBe(true);
    // 单流存储封顶 1MiB（同 execFileSync 默认 maxBuffer），截断明说不吞。
    expect(Buffer.byteLength(result.stdout, "utf-8")).toBe(1024 * 1024);
    expect(result.stderr).toContain("截断");
  } finally { cleanup(dir); }
}, 30000);

test("Batch74Clone.test_run_git_async_spawn_failure_not_swallowed", async () => {
  const result = await runGitAsync(["clone", "--", "https://example.com/x.git", "/tmp/x"], {
    timeoutMs: 5000, env: buildChildEnv(), label: "b74-test-spawn",
    command: join(tmpdir(), "nyra-b74-no-such-git-binary"),
  });
  expect(result.status).toBeNull();
  expect(result.stderr.length).toBeGreaterThan(0);
}, 30000);

test("Batch74Clone.test_git_head_commit_async_matches_sync", async () => {
  const { dir, sha } = makeGitPlugin();
  const plain = tmp("nyra-b74-plain-");
  try {
    expect(await gitHeadCommitAsync(dir)).toBe(sha);
    expect(await gitHeadCommitAsync(dir)).toBe(gitHeadCommit(dir));
    // 子目录不是仓库根：父仓库 commit 不冒充 pin（同同步版）。
    expect(await gitHeadCommitAsync(join(dir, "skills"))).toBeNull();
    expect(await gitHeadCommitAsync(plain)).toBeNull();
  } finally { cleanup(dir, plain); }
}, 30000);

test("Batch74Clone.test_plugin_preview_and_install_async_local_git", async () => {
  const home = tmp("nyra-b74-plugin-home-");
  const { dir, sha } = makeGitPlugin();
  try {
    const preview = await previewPluginInstallAsync(dir, home);
    expect(preview.name).toBe("demo-plugin");
    expect(preview.commit).toBe(sha);
    const res = await installPluginAsync(home, dir, {
      expectedTreeHash: preview.treeHash, expectedCommit: preview.commit,
    });
    expect(res.name).toBe("demo-plugin");
    expect(res.commit).toBe(sha);
    expect(listPlugins(home).find((p) => p.name === "demo-plugin")?.commit).toBe(sha);
    await expect(previewPluginInstallAsync("http://example.com/plugin.git", home))
      .rejects.toThrow(PluginError);
    await expect(installPluginAsync(home, "ext::sh -c id#.git")).rejects.toThrow(PluginError);
  } finally { cleanup(home, dir); }
}, 30000);

test("Batch74Clone.test_plugin_clone_failure_async_error_semantics", async () => {
  const home = tmp("nyra-b74-clone-fail-home-");
  const prevNoProxy = process.env.NO_PROXY;
  const prevNoProxyLower = process.env.no_proxy;
  process.env.NO_PROXY = "127.0.0.1";
  process.env.no_proxy = "127.0.0.1";
  try {
    // 环回关闭端口：clone 立即失败，错误文案与同步版同形状且带 git stderr。
    const err = await installPluginAsync(home, "https://127.0.0.1:1/demo-plugin.git")
      .then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(PluginError);
    const message = err instanceof Error ? err.message : String(err);
    expect(message).toContain("git 拉取失败：https://127.0.0.1:1/demo-plugin.git");
    expect(message).toContain("Command failed: git clone --depth 1 -- https://127.0.0.1:1/demo-plugin.git");
  } finally {
    if (prevNoProxy === undefined) delete process.env.NO_PROXY; else process.env.NO_PROXY = prevNoProxy;
    if (prevNoProxyLower === undefined) delete process.env.no_proxy; else process.env.no_proxy = prevNoProxyLower;
    cleanup(home);
  }
}, 30000);

test("Batch74Clone.test_add_market_source_async_local_git_and_claim", async () => {
  const home = tmp("nyra-b74-source-home-");
  const home2 = tmp("nyra-b74-source-home2-");
  const { dir, sha } = makeGitMarketSource("0.1.0");
  try {
    const source = await addMarketSourceAsync(home, dir);
    expect(source.kind).toBe("local");
    expect(source.commit).toBe(sha);
    expect(loadMarketSources(home)).toHaveLength(1);
    await expect(addMarketSourceAsync(home, dir)).rejects.toThrow(/已登记/);

    // 并发同名登记：async 在飞时第二个 async 与同步调用都被 claim 挡住。
    const first = addMarketSourceAsync(home2, dir);
    const secondErr = addMarketSourceAsync(home2, dir).then(() => null, (e: unknown) => e);
    expect(() => addMarketSource(home2, dir)).toThrow(/正在登记/);
    const err2 = await secondErr;
    expect(err2).toBeInstanceOf(MarketplaceError);
    expect(err2 instanceof Error ? err2.message : "").toContain("正在登记");
    expect((await first).commit).toBe(sha);
    expect(loadMarketSources(home2)).toHaveLength(1);
  } finally { cleanup(home, home2, dir); }
}, 30000);

test("Batch74Clone.test_marketplace_async_chain_install_and_update", async () => {
  const home = tmp("nyra-b74-market-home-");
  const { dir, sha } = makeGitMarketSource("0.1.0");
  try {
    await addMarketSourceAsync(home, dir);
    const resolved = resolveMarketEntry(home, "demo-bot");
    expect(resolved).not.toBeNull();
    const verification = await verifyMarketplaceEntryAsync(resolved!);
    expect(verification.ok).toBe(true);
    expect(verification.sourceCommit).toBe(sha);
    expect(verification.sourceCommit).toBe(verifyMarketplaceEntry(resolved!).sourceCommit);

    const prepared = await prepareMarketplaceInstall(home, "demo-bot", { config: {} });
    expect(prepared.sourceCommit).toBe(sha);
    const result = await executeMarketplaceInstallAsync(home, prepared, {});
    expect(result.installed.kind).toBe("bot");
    expect(result.installed.source_commit).toBe(sha);
    expect(existsSync(join(home, "plugins", "demo-bot", "bot.json"))).toBe(true);
    expect(findInstalled(home, "demo-bot")?.version).toBe("0.1.0");

    // 并发执行同一条目：claim 挡住第二个，不双写账本。
    const preparedAgain = await prepareMarketplaceInstall(home, "demo-bot", { config: {} });
    const execFirst = executeMarketplaceInstallAsync(home, preparedAgain, { force: true });
    const execSecondErr = executeMarketplaceInstallAsync(home, preparedAgain, { force: true })
      .then(() => null, (e: unknown) => e);
    const execErr = await execSecondErr;
    expect(execErr instanceof Error ? execErr.message : "").toContain("正在安装或更新");
    await execFirst;

    // 更新到 v0.2.0：源 commit 漂移走 async 准备 + async 执行。
    writeBotEntry(dir, "0.2.0");
    const sha2 = commitAll(dir, "market 0.2.0");
    const plan = await prepareMarketplaceUpdate(home, "demo-bot", { config: {} });
    expect(plan.needsUpdate).toBe(true);
    const updated = await executeMarketplaceUpdateAsync(home, plan, {});
    expect(updated.updated).toBe(true);
    expect(updated.version).toBe("0.2.0");
    expect(findInstalled(home, "demo-bot")?.version).toBe("0.2.0");
    expect(findInstalled(home, "demo-bot")?.source_commit).toBe(sha2);
  } finally { cleanup(home, dir); }
}, 30000);

test("Batch74Clone.test_prepare_from_url_clone_async_and_failure_cleanup", async () => {
  const home = tmp("nyra-b74-url-home-");
  const repo = tmp("nyra-b74-url-repo-");
  try {
    // 单个 Bot 仓库根含 bot.json + skills/。
    mkdirSync(join(repo, "skills"), { recursive: true });
    writeFileSync(join(repo, "bot.json"), JSON.stringify({
      name: "demo-bot", version: "0.1.0", description: "测试机器人", author: "tester",
      license: "MIT", homepage: "https://example.com/demo-bot",
      skills: ["demo-bot-skill"], tools: ["read_file"],
      permissions: ["fs:read-workspace"], mode: "readonly",
    }, null, 2) + "\n", "utf-8");
    writeFileSync(join(repo, "skills", "demo-bot-skill.md"), goodSkillMd("demo-bot-skill"), "utf-8");
    git(repo, ["init", "-q"]);
    const sha = commitAll(repo, "bot v0.1.0");
    const url = pathToFileURL(repo).href;

    const prepared = await prepareMarketplaceInstallFromUrl(home, url, { config: {} });
    expect(prepared.entry.name).toBe("demo-bot");
    expect(prepared.sourceCommit).toBe(sha);
    const result = await executeMarketplaceInstallAsync(home, prepared, {});
    prepared.cleanup?.();
    expect(result.installed.source_commit).toBe(sha);
    expect(result.installed.source_url).toBe(url);

    // clone 失败：错误不吞（带 Command failed + git stderr），临时目录清掉。
    const missing = pathToFileURL(join(repo, "no-such-repo")).href;
    const err = await prepareMarketplaceInstallFromUrl(home, missing, { config: {} })
      .then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(MarketplaceError);
    const message = err instanceof Error ? err.message : String(err);
    expect(message).toContain("git 拉取失败");
    expect(message).toContain("Command failed: git clone --depth 1 --");
    const tmpBase = join(home, ".nyra", "marketplace-tmp");
    expect(existsSync(tmpBase) ? readdirSync(tmpBase) : []).toEqual([]);
  } finally { cleanup(home, repo); }
}, 30000);
