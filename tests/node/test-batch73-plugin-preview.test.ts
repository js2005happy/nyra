// tests/node/test-batch73-plugin-preview.test.ts — 第 73 批子任务 D。
// 1) plugin install CLI 预览展示 commit/tree_hash（短显同第 72 批
//    shortPin 口径）、传 home 查现有 pin、确认绑定 expectedCommit。
// 2) cli.ts worktree git 同步调用改 async（spawnSync/execSync 清单
//    cli.ts 部分清零）：async spawn + 进程组升级杀 + 信号登记，
//    无同步契约保留。全部本地临时目录 + 本地 git 仓库，不联网。
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  formatPluginInstallPreview, installPluginAsync, listPlugins, previewPluginInstallAsync,
  type PluginInstallPreview,
} from "../../src/plugins.ts";
import { collectGroupPlanWorktreeChanges } from "../../src/cli.ts";

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function git(dir: string, args: string[]): string {
  const r = spawnSync("git", ["-C", dir, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} 失败：${r.stderr}`);
  return r.stdout.trim();
}

function writePlugin(dir: string, version: string, extra = ""): void {
  mkdirSync(join(dir, "skills"), { recursive: true });
  writeFileSync(join(dir, "skills", "alpha-skill.md"),
    `---\nname: alpha-skill\ndescription: 测试技能\nwhen: 测试时\nkeywords: 测试\n---\n指令：alpha。${extra}\n`, "utf-8");
  writeFileSync(join(dir, "plugin.json"), JSON.stringify({
    name: "demo-plugin", version, description: "演示插件", author: "test", license: "MIT",
    skills: ["alpha-skill"],
  }, null, 2) + "\n", "utf-8");
}

function makeGitPlugin(): { dir: string; sha: string } {
  const dir = tmp("nyra-b73-plugin-");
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

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const TREE = "c".repeat(64);

function fakePreview(patch: Partial<PluginInstallPreview>): PluginInstallPreview {
  return {
    name: "demo-plugin", version: "1.0.0", description: "演示插件",
    skills: ["alpha-skill"], tools: [], permissions: [],
    source: "/tmp/demo", treeHash: TREE, fileCount: 2,
    commit: SHA_A, pinnedCommit: null, pinWillUpdate: false,
    ...patch,
  };
}

// ---- 1) 预览文案 ----

test("Batch73Preview.test_format_shows_short_commit_and_tree_hash", () => {
  const text = formatPluginInstallPreview(fakePreview({}));
  // 短显 12 位（同第 72 批 shortPin/事件口径），全长不进摘要。
  expect(text).toContain(`来源 commit：${SHA_A.slice(0, 12)}（确认后按此 pin 记录）`);
  expect(text).toContain(`内容树哈希 tree_hash：${TREE.slice(0, 12)}`);
  expect(text).not.toContain(SHA_A);
  expect(text).not.toContain(TREE);
  // 既有摘要行不丢。
  expect(text).toContain("插件：demo-plugin v1.0.0");
  expect(text).toContain("技能：alpha-skill");
  expect(text).toContain("声明的工具：未声明");
});

test("Batch73Preview.test_format_pin_states", () => {
  // pin 一致。
  expect(formatPluginInstallPreview(fakePreview({ pinnedCommit: SHA_A })))
    .toContain("与现有 pin 一致");
  // pin 将更新：新旧短显都明示。
  const upd = formatPluginInstallPreview(fakePreview({
    commit: SHA_B, pinnedCommit: SHA_A, pinWillUpdate: true,
  }));
  expect(upd).toContain(`来源 commit：${SHA_B.slice(0, 12)}`);
  expect(upd).toContain(`现有 pin ${SHA_A.slice(0, 12)}，确认后更新 pin`);
  // 来源无 commit、pin 将清除。
  const cleared = formatPluginInstallPreview(fakePreview({
    commit: null, pinnedCommit: SHA_A, pinWillUpdate: true,
  }));
  expect(cleared).toContain("来源 commit：无");
  expect(cleared).toContain("确认后将清除 pin");
  // 本地非 git、无 pin：明说不记 pin、以树哈希绑定。
  expect(formatPluginInstallPreview(fakePreview({ commit: null })))
    .toContain("不记 pin；内容以树哈希绑定");
  // 没查现有 pin（pinWillUpdate=null）不断言。
  expect(formatPluginInstallPreview(fakePreview({ pinWillUpdate: null })))
    .toContain("未查现有 pin");
  expect(formatPluginInstallPreview(fakePreview({ commit: null, pinWillUpdate: null })))
    .toContain("未查现有 pin");
});

test("Batch73Preview.test_real_preview_format_and_bound_install", async () => {
  const home = tmp("nyra-b73-home-");
  const { dir, sha } = makeGitPlugin();
  try {
    const preview = await previewPluginInstallAsync(dir, home);
    const text = formatPluginInstallPreview(preview);
    expect(text).toContain(`来源 commit：${sha.slice(0, 12)}`);
    expect(text).toContain(`tree_hash：${preview.treeHash.slice(0, 12)}`);
    await installPluginAsync(home, dir, { expectedTreeHash: preview.treeHash, expectedCommit: preview.commit });
    // v2：预览明示 pin 更新，确认绑定后放行。
    const sha2 = commitPluginV2(dir);
    const preview2 = await previewPluginInstallAsync(dir, home);
    const text2 = formatPluginInstallPreview(preview2);
    expect(text2).toContain(`来源 commit：${sha2.slice(0, 12)}`);
    expect(text2).toContain(`现有 pin ${sha.slice(0, 12)}，确认后更新 pin`);
    const res = await installPluginAsync(home, dir, {
      expectedTreeHash: preview2.treeHash, expectedCommit: preview2.commit,
    });
    expect(res.pinUpdated).toBe(true);
    expect(listPlugins(home)[0]!.commit).toBe(sha2);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch73Preview.test_cli_plugin_install_preview_and_binding_wiring", () => {
  const src = readFileSync(join(process.cwd(), "src", "cli.ts"), "utf-8");
  // 传 home 查现有 pin、摘要走格式化函数、确认双绑定。
  // 第 74 批：cli 改走 async 变体（clone 不阻塞事件循环）。
  expect(src).toContain("previewPluginInstallAsync(arg, home)");
  expect(src).toContain("formatPluginInstallPreview(preview)");
  expect(src).toContain("expectedTreeHash: preview.treeHash");
  expect(src).toContain("expectedCommit: preview.commit");
});

test("Batch73Preview.test_cli_plugin_install_e2e_shows_commit_and_pin_update", () => {
  const home = tmp("nyra-b73-cli-home-");
  const workdir = tmp("nyra-b73-cli-work-");
  const { dir, sha } = makeGitPlugin();
  const runCli = () => spawnSync("bun", ["run", join(process.cwd(), "src/cli.ts"), "plugin", "install", dir, "--yes"], {
    cwd: workdir,
    env: { ...process.env, HOME: home, NYRA_HOME: join(home, ".nyra"), NYRA_LANG: "zh" },
    encoding: "utf-8", timeout: 60000,
  });
  try {
    const first = runCli();
    expect(first.status).toBe(0);
    expect(first.stdout).toContain(`来源 commit：${sha.slice(0, 12)}（确认后按此 pin 记录）`);
    expect(first.stdout).toMatch(/内容树哈希 tree_hash：[0-9a-f]{12}/);
    expect(first.stdout).not.toContain(sha);
    expect(first.stdout).toContain("已安装 demo-plugin 1.0.0");
    // 新 commit 重装：预览明示 pin 更新，确认绑定放行（不加 --force）。
    const sha2 = commitPluginV2(dir);
    const second = runCli();
    expect(second.status).toBe(0);
    expect(second.stdout).toContain(`来源 commit：${sha2.slice(0, 12)}`);
    expect(second.stdout).toContain(`现有 pin ${sha.slice(0, 12)}，确认后更新 pin`);
    expect(second.stdout).toContain("已安装 demo-plugin 1.1.0");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(workdir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}, 120000);

// ---- 2) cli worktree git async ----

test("Batch73Preview.test_worktree_changes_git_repo", async () => {
  const repo = tmp("nyra-b73-wt-repo-");
  try {
    git(repo, ["init", "-q"]);
    writeFileSync(join(repo, "README.md"), "base\n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "init"]);
    writeFileSync(join(repo, "README.md"), "changed\n");
    writeFileSync(join(repo, "new.txt"), "new\n");
    const { changedFiles, diffStat } = await collectGroupPlanWorktreeChanges(repo);
    expect(changedFiles).toContain("README.md");
    expect(changedFiles).toContain("new.txt");
    expect(diffStat).toContain("README.md");
    // 干净仓库：空清单、diffStat 为 null（旧口径 trim 后空串→null）。
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-qm", "second"]);
    const clean = await collectGroupPlanWorktreeChanges(repo);
    expect(clean.changedFiles).toEqual([]);
    expect(clean.diffStat).toBeNull();
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}, 30000);

test("Batch73Preview.test_worktree_changes_non_git_walk_and_missing_dir", async () => {
  const plain = tmp("nyra-b73-wt-plain-");
  try {
    mkdirSync(join(plain, "sub"), { recursive: true });
    mkdirSync(join(plain, ".git"), { recursive: true });
    writeFileSync(join(plain, "a.txt"), "a\n");
    writeFileSync(join(plain, "sub", "b.txt"), "b\n");
    writeFileSync(join(plain, ".git", "config"), "x\n");
    const { changedFiles, diffStat } = await collectGroupPlanWorktreeChanges(plain);
    expect(changedFiles.sort()).toEqual(["a.txt", "sub/b.txt"]);
    expect(diffStat).toBeNull();
    // 目录不存在：读失败按空交（旧 try/catch 口径）。
    expect(await collectGroupPlanWorktreeChanges(join(plain, "no-such")))
      .toEqual({ changedFiles: [], diffStat: null });
  } finally {
    rmSync(plain, { recursive: true, force: true });
  }
}, 30000);

test("Batch73Preview.test_worktree_git_timeout_kills_term_ignoring_grandchild", async () => {
  if (process.platform === "win32") return;
  const home = tmp("nyra-b73-wt-fake-");
  const binDir = join(home, "bin");
  const workdir = join(home, "work");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(workdir, { recursive: true });
  writeFileSync(join(workdir, "a.txt"), "a\n");
  const heartbeat = join(home, "heartbeat.txt");
  // 假 git 忽略 SIGTERM 并起忽略 TERM 的孙进程写心跳后挂住——只有
  // 整组升级杀（TERM→宽限→KILL）能收干净；心跳路径字面写进脚本
  // （子进程环境走白名单，自定义变量进不去）。超时注入 300ms，
  // 宽限 1 秒后 KILL，实际等约 1.3 秒，不做墙钟断言。
  writeFileSync(join(binDir, "git"), [
    "#!/bin/sh",
    "trap '' TERM",
    `( trap "" TERM; while true; do echo x >> "${heartbeat}"; sleep 0.05; done ) &`,
    "sleep 30",
    "",
  ].join("\n"));
  chmodSync(join(binDir, "git"), 0o755);
  const oldPath = process.env.PATH;
  process.env.PATH = `${binDir}:${oldPath ?? ""}`;
  try {
    const { changedFiles, diffStat } = await collectGroupPlanWorktreeChanges(workdir, { timeoutMs: 300 });
    // status 超时按失败计：走数文件回退，diffStat 为 null。
    expect(changedFiles).toEqual(["a.txt"]);
    expect(diffStat).toBeNull();
    expect(existsSync(heartbeat)).toBe(true);
    const size1 = statSync(heartbeat).size;
    await new Promise((r) => setTimeout(r, 700));
    expect(statSync(heartbeat).size).toBe(size1);
  } finally {
    if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
    rmSync(home, { recursive: true, force: true });
  }
}, 30000);

test("Batch73Preview.test_worktree_git_output_overflow_falls_back", async () => {
  if (process.platform === "win32") return;
  const home = tmp("nyra-b73-wt-overflow-");
  const binDir = join(home, "bin");
  const workdir = join(home, "work");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(workdir, { recursive: true });
  writeFileSync(join(workdir, "a.txt"), "a\n");
  // 假 git 输出超过 8MiB 上限：同旧 maxBuffer 口径按失败计、走回退，
  // 不把截断清单冒充完整改动清单。
  writeFileSync(join(binDir, "git"), [
    "#!/bin/sh",
    "head -c 9437184 /dev/zero | tr '\\0' 'x'",
    "echo",
    "",
  ].join("\n"));
  chmodSync(join(binDir, "git"), 0o755);
  const oldPath = process.env.PATH;
  process.env.PATH = `${binDir}:${oldPath ?? ""}`;
  try {
    const { changedFiles, diffStat } = await collectGroupPlanWorktreeChanges(workdir, { timeoutMs: 10000 });
    expect(changedFiles).toEqual(["a.txt"]);
    expect(diffStat).toBeNull();
  } finally {
    if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
    rmSync(home, { recursive: true, force: true });
  }
}, 30000);

test("Batch73Preview.test_cli_has_no_sync_spawn_and_uses_tree_kill", async () => {
  const src = readFileSync(join(process.cwd(), "src", "cli.ts"), "utf-8");
  // cli.ts 部分清零：无同步 spawn 调用（注释提及不带括号）。
  expect(src).not.toContain("spawnSync(");
  expect(src).not.toContain("execSync(");
  expect(src).not.toContain("execFileSync(");
  // async spawn + 进程组 + 信号登记 + 升级杀（裸 pid）接线在案。
  expect(src).toContain("treeSpawnOptions()");
  expect(src).toContain('registerTrackedProcessTree(child, "group-plan-worktree-git")');
  expect(src).toContain("killProcessTreeEscalating(child.pid, WORKTREE_GIT_KILL_GRACE_MS)");
  expect(src).toContain("await collectGroupPlanWorktreeChanges(workdir)");
  // 无同步契约保留的登记理由在案。
  expect(src).toContain("无同步契约要保留");
});
