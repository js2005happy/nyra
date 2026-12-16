// tests/node/test-batch83-plugin-pin-eol.test.ts — 第 83 批：
// windows pin-fetch 内容树哈希不一致根治。Windows Git 默认
// core.autocrlf=true，clone/checkout 把 LF 检出成 CRLF：本地目录
// 首装按 LF 记的 tree_hash 与按 pin 临时 clone 拉回的 CRLF 内容
// 对不上，同 commit 被误判内容被换（第 78 批 windows CI 实证）。
// 修复：gitProcessEnv 统一注入 GIT_CONFIG_* 环境配置关行尾
// 转换（autocrlf=false + eol=lf，与 git -c 同优先级），插件/
// 市场全部 clone 与 pinned checkout 都经该入口，检出字节恒
// 等于 blob；哈希口径不归一，内容真变仍拒绝。
// 本地无 windows：用假 HOME/USERPROFILE 的 .gitconfig 模拟
// windows 全局行尾配置（autocrlf=true / eol=crlf+text 属性），
// 真 git 环境（CI 三平台）下未修复代码会检出 CRLF 而失败；
// 另加静态守卫：注入值精确、调用方不可覆盖、clone/checkout
// 站点数与 env 入口不漂移。
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  GIT_NO_EOL_CONVERSION_ENV, gitProcessEnv, installPluginAsync, lockPath,
  pluginTreeHash, pluginsDir,
} from "../../src/plugins.ts";
import {
  executeMarketplaceInstallAsync, prepareMarketplaceInstallFromUrl,
} from "../../src/marketplace.ts";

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

/** 假家目录 + windows 形态全局 git 配置，期间 HOME/USERPROFILE 指向它。 */
async function withFakeGitHome<T>(gitconfig: string, fn: () => Promise<T>): Promise<T> {
  const fakeHome = tmp("nyra-b83-fakehome-");
  writeFileSync(join(fakeHome, ".gitconfig"), gitconfig, "utf-8");
  const savedHome = process.env["HOME"];
  const savedProfile = process.env["USERPROFILE"];
  process.env["HOME"] = fakeHome;
  process.env["USERPROFILE"] = fakeHome;
  try {
    return await fn();
  } finally {
    if (savedHome === undefined) delete process.env["HOME"]; else process.env["HOME"] = savedHome;
    if (savedProfile === undefined) delete process.env["USERPROFILE"]; else process.env["USERPROFILE"] = savedProfile;
    rmSync(fakeHome, { recursive: true, force: true });
  }
}

/**
 * 首装（本地目录 LF 记 tree_hash）→ 上游前进 v2 → 在 windows
 * 行尾全局配置下按 pin 拉回 v1。未修复时临时 clone 检出 CRLF，
 * tree_hash 与 pin 记录不一致被拒；修复后检出 LF，正常装回。
 */
async function pinnedFetchUnderWindowsEol(gitconfig: string, gitattributes?: string): Promise<void> {
  const home = tmp("nyra-b83-home-");
  const dir = tmp("nyra-b83-plugin-");
  try {
    writePlugin(dir, "1.0.0");
    if (gitattributes) writeFileSync(join(dir, ".gitattributes"), gitattributes, "utf-8");
    git(dir, ["init", "-q"]);
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-qm", "v1"]);
    const sha1 = git(dir, ["rev-parse", "HEAD"]);
    const first = await installPluginAsync(home, dir);
    expect(first.commit).toBe(sha1);
    writePlugin(dir, "1.1.0", "第二版补充。");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-qm", "v2"]);
    const res = await withFakeGitHome(gitconfig, () =>
      installPluginAsync(home, dir, { fetchCommit: sha1 }));
    expect(res.version).toBe("1.0.0");
    expect(res.commit).toBe(sha1);
    expect(res.treeHash).toBe(first.treeHash);
    const installed = readFileSync(
      join(pluginsDir(home), "demo-plugin", "skills", "alpha-skill.md"), "utf-8");
    expect(installed).not.toContain("\r");
    expect(installed).not.toContain("第二版补充");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}

test("Batch83PinEol.test_no_eol_conversion_env_exact_and_unoverridable", () => {
  expect({ ...GIT_NO_EOL_CONVERSION_ENV }).toEqual({
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "core.autocrlf",
    GIT_CONFIG_VALUE_0: "false",
    GIT_CONFIG_KEY_1: "core.eol",
    GIT_CONFIG_VALUE_1: "lf",
  });
  const env = gitProcessEnv();
  for (const [k, v] of Object.entries(GIT_NO_EOL_CONVERSION_ENV)) {
    expect(env[k]).toBe(v);
  }
  // 调用方 extra 不得覆盖行尾关闭配置。
  const overridden = gitProcessEnv({
    GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.autocrlf", GIT_CONFIG_VALUE_0: "true",
  });
  expect(overridden["GIT_CONFIG_COUNT"]).toBe("2");
  expect(overridden["GIT_CONFIG_VALUE_0"]).toBe("false");
  expect(overridden["GIT_CONFIG_VALUE_1"]).toBe("lf");
});

test("Batch83PinEol.test_clone_checkout_sites_all_via_git_process_env", () => {
  // 静态守卫：clone/checkout 站点数钉死（新增站点须同步核对
  // env 入口），且两文件里给 git 子进程传 env 的每一处都经
  // gitProcessEnv——行尾关闭配置只在该入口注入，绕过即漏。
  let sites = 0;
  for (const rel of ["src/plugins.ts", "src/marketplace.ts"]) {
    const src = readFileSync(join(process.cwd(), rel), "utf-8");
    for (const line of src.split("\n")) {
      if (line.includes('"clone"') || line.includes('"checkout"')) sites += 1;
      if (/^\s*const env =/.test(line)) expect(line).toContain("gitProcessEnv(");
      // env: 传参处（排除 runGitAsync 的类型声明与 spawn 转发）。
      if (/^\s*env:/.test(line) && !line.includes("Record<") && !line.includes("opts.env")) {
        expect(line).toContain("gitProcessEnv(");
      }
    }
  }
  // 插件远程 clone + 本地 pinned 临时 clone + pinned checkout
  // + 市场登记/refresh/单 Bot URL 三处 clone。
  expect(sites).toBe(6);
});

test("Batch83PinEol.test_pinned_fetch_under_autocrlf_true", async () => {
  await pinnedFetchUnderWindowsEol("[core]\n\tautocrlf = true\n");
});

test("Batch83PinEol.test_pinned_fetch_under_eol_crlf_text_attr", async () => {
  // autocrlf=false 时 text 属性仍按 core.eol 转换（windows native
  // 即 CRLF），只关 autocrlf 不够，eol=lf 必须一并钉住。
  await pinnedFetchUnderWindowsEol(
    "[core]\n\tautocrlf = false\n\teol = crlf\n", "* text=auto\n");
});

test("Batch83PinEol.test_crlf_recorded_tree_hash_still_rejected", async () => {
  // 哈希口径不归一：账本若记的是 CRLF 内容的 tree_hash（旧版
  // windows clone 记下的），按 pin 拉回 LF 内容仍拒绝，不静默
  // 接受行尾差异；出路是走预览确认/--force 非 pinned 重装更新
  // 记录。此项锁住「不放松安全」。
  const home = tmp("nyra-b83-home-");
  const dir = tmp("nyra-b83-plugin-");
  try {
    writePlugin(dir, "1.0.0");
    git(dir, ["init", "-q"]);
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-qm", "v1"]);
    const sha1 = git(dir, ["rev-parse", "HEAD"]);
    await installPluginAsync(home, dir);
    const crlfHash = (rel: string): string => createHash("sha256")
      .update(readFileSync(join(dir, rel), "utf-8").replace(/\n/g, "\r\n"), "utf-8")
      .digest("hex");
    const lock = JSON.parse(readFileSync(lockPath(home), "utf-8"));
    lock.plugins["demo-plugin"].tree_hash = pluginTreeHash({
      "plugin.json": crlfHash("plugin.json"),
      "skills/alpha-skill.md": crlfHash(join("skills", "alpha-skill.md")),
    });
    writeFileSync(lockPath(home), JSON.stringify(lock, null, 2), "utf-8");
    await expect(installPluginAsync(home, dir, { fetchCommit: sha1 }))
      .rejects.toThrow(/内容树哈希与 pin 记录不一致/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch83PinEol.test_market_url_clone_under_autocrlf_true", async () => {
  // 市场单 Bot URL clone 同口径：autocrlf=true 全局下装进来的
  // 文件仍是 blob 原字节（LF），内容哈希跨平台一致。
  const home = tmp("nyra-b83-home-");
  const repo = tmp("nyra-b83-bot-");
  try {
    mkdirSync(join(repo, "skills"), { recursive: true });
    writeFileSync(join(repo, "bot.json"), JSON.stringify({
      name: "demo-bot", version: "0.1.0", description: "测试机器人", author: "tester",
      license: "MIT", skills: ["demo-skill"], tools: ["read_file"],
      permissions: ["fs:read-workspace"], mode: "readonly",
    }, null, 2) + "\n", "utf-8");
    writeFileSync(join(repo, "skills", "demo-skill.md"), skillFile("demo-skill"), "utf-8");
    git(repo, ["init", "-q"]);
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-qm", "bot v1"]);
    await withFakeGitHome("[core]\n\tautocrlf = true\n", async () => {
      const prepared = await prepareMarketplaceInstallFromUrl(
        home, pathToFileURL(repo).href, { config: {} });
      try {
        await executeMarketplaceInstallAsync(home, prepared, {});
      } finally {
        prepared.cleanup?.();
      }
    });
    const installed = readFileSync(
      join(home, "plugins", "demo-bot", "skills", "demo-skill.md"), "utf-8");
    expect(installed).not.toContain("\r");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});
