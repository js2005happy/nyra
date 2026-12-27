// tests/node/test-batch74-cli-count-async.test.ts — 第 74 批子任务 B。
// 1) cli 非 git 回退递归数文件改 async fs（fs/promises、信号量有界
//    并发、祖先链 realpath 软链环防护、计数/错误口径与旧同步版对齐）。
// 2) cli 静态图低频重模块懒加载：bot/index（独占约 540KiB/23 模块）、
//    mcp（约 141KiB）、configExplain（约 89KiB）、eigenflux+policy
//    （约 57KiB）退出静态闭包（181 模块/4879KiB → 149/4073KiB）。
// 全部本地临时目录，不联网；子进程冒烟走 src/cli.ts 本体。
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { collectGroupPlanWorktreeChanges } from "../../src/cli.ts";

const ROOT = join(import.meta.dir, "../..");
const SRC = join(ROOT, "src");

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function write(root: string, rel: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), "x\n");
}

test("Batch74.test_walk_counts_nested_hidden_and_skips_dotgit_any_depth", async () => {
  const dir = tmp("nyra-b74-walk-");
  try {
    write(dir, "a.txt");
    write(dir, ".hidden");
    write(dir, "sub/b.txt");
    write(dir, "sub/deep/c.txt");
    write(dir, ".git/config");
    write(dir, "sub/.git/HEAD");
    mkdirSync(join(dir, "empty"), { recursive: true });
    const { changedFiles, diffStat } = await collectGroupPlanWorktreeChanges(dir);
    expect([...changedFiles].sort()).toEqual(
      [".hidden", "a.txt", "sub/b.txt", "sub/deep/c.txt"],
    );
    expect(diffStat).toBeNull();
    // DFS 序：sub 的后代在结果中连续成段（占位槽保序，不随并发漂移）。
    const subIdx = changedFiles
      .map((f, i) => (f.startsWith("sub/") ? i : -1)).filter((i) => i >= 0);
    expect(subIdx.length).toBe(2);
    expect(subIdx[1]! - subIdx[0]!).toBe(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

test("Batch74.test_walk_symlink_diamond_counts_twice_and_cycle_skips", async () => {
  if (process.platform === "win32") return;
  const dir = tmp("nyra-b74-link-");
  try {
    write(dir, "real/f.txt");
    write(dir, "other/g.txt");
    // 兄弟菱形：同一目录两个入口，旧同步版重复计，新版保持。
    symlinkSync(join(dir, "real"), join(dir, "alias"));
    // 软链到文件按文件计。
    symlinkSync(join(dir, "other/g.txt"), join(dir, "g-link.txt"));
    // 环：real/loop 指回根、other/self 指回自身——跳过该分支，
    // 不无限递归、不整单空交（旧版会递归到路径超长后整单空交）。
    symlinkSync(dir, join(dir, "real/loop"));
    symlinkSync(join(dir, "other"), join(dir, "other/self"));
    const { changedFiles } = await collectGroupPlanWorktreeChanges(dir);
    expect([...changedFiles].sort()).toEqual([
      "alias/f.txt", "g-link.txt", "other/g.txt", "real/f.txt",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

test("Batch74.test_walk_broken_symlink_and_bad_root_empty_like_sync", async () => {
  if (process.platform === "win32") return;
  const dir = tmp("nyra-b74-broken-");
  try {
    write(dir, "a.txt");
    // 坏链：stat 抛错整单空交，与旧同步版口径一致（不部分交）。
    symlinkSync(join(dir, "no-such-target"), join(dir, "broken"));
    expect(await collectGroupPlanWorktreeChanges(dir))
      .toEqual({ changedFiles: [], diffStat: null });
    rmSync(join(dir, "broken"));
    // 名为 .git 的坏链先跳过不 stat，不报错（旧版同序）。
    symlinkSync(join(dir, "no-such-target"), join(dir, ".git"));
    expect((await collectGroupPlanWorktreeChanges(dir)).changedFiles)
      .toEqual(["a.txt"]);
    // 根不存在 / 根是文件：空交（旧版 readdir 抛错同口径）。
    expect(await collectGroupPlanWorktreeChanges(join(dir, "no-such")))
      .toEqual({ changedFiles: [], diffStat: null });
    expect(await collectGroupPlanWorktreeChanges(join(dir, "a.txt")))
      .toEqual({ changedFiles: [], diffStat: null });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

test("Batch74.test_walk_fifo_counts_as_file", async () => {
  if (process.platform === "win32") return;
  const dir = tmp("nyra-b74-fifo-");
  try {
    write(dir, "a.txt");
    const r = spawnSync("mkfifo", [join(dir, "pipe")]);
    if (r.status !== 0) return; // 环境无 mkfifo 就不硬测
    const { changedFiles } = await collectGroupPlanWorktreeChanges(dir);
    expect([...changedFiles].sort()).toEqual(["a.txt", "pipe"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

test("Batch74.test_walk_deep_and_wide_tree", async () => {
  const dir = tmp("nyra-b74-wide-");
  try {
    // 深链 80 层：迭代拍平 + async 展开不爆栈。
    const deep = Array.from({ length: 80 }, (_, i) => `d${i}`).join("/");
    write(dir, `${deep}/leaf.txt`);
    // 宽树 40 目录 × 25 文件：有界并发下计数不丢不重。
    const expected = [`${deep}/leaf.txt`];
    for (let d = 0; d < 40; d++) {
      for (let f = 0; f < 25; f++) {
        const rel = `w${d}/f${f}.txt`;
        write(dir, rel);
        expected.push(rel);
      }
    }
    const { changedFiles } = await collectGroupPlanWorktreeChanges(dir);
    expect(changedFiles.length).toBe(expected.length);
    expect([...changedFiles].sort()).toEqual([...expected].sort());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60000);

test("Batch74.test_walk_source_is_async_bounded", () => {
  const src = readFileSync(join(SRC, "cli.ts"), "utf-8");
  const start = src.indexOf("async function walkWorktreeFilesAsync");
  const end = src.indexOf("export async function collectGroupPlanWorktreeChanges");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const body = src.slice(start, end);
  // 回退路径无同步 fs、走 fs/promises 三件套 + 信号量上限在案。
  // 第 78 批读目录改流式 opendir（名字数组保留数被单目录上限
  // 罩住），守卫同步改口径：钉 opendirAsync 且不许 readdirAsync
  // 一次性分配回潮。
  expect(body).not.toContain("readdirSync(");
  expect(body).not.toContain("statSync(");
  expect(body).not.toContain("readdirAsync(");
  expect(body).toContain("opendirAsync(");
  expect(body).toContain("statAsync(");
  expect(body).toContain("realpathAsync(");
  expect(src).toContain("const WORKTREE_WALK_CONCURRENCY = 32;");
  expect(src).toContain("await walkWorktreeFilesAsync(workdir)");
});

// cli 静态传递闭包（逐行解析 import/export from，type import 不算）。
function staticGraph(entry: string): Map<string, number> {
  const seen = new Map<string, number>();
  const stack = [entry];
  while (stack.length) {
    const p = stack.pop()!;
    if (seen.has(p) || !existsSync(p)) continue;
    seen.set(p, statSync(p).size);
    let s: string;
    try { s = readFileSync(p, "utf-8"); } catch { continue; }
    let buf = "";
    for (const line of s.split("\n")) {
      if (buf) {
        buf += " " + line.trim();
        if (line.includes(";")) {
          const m = buf.match(/from\s+"(\.[^"]+)"/);
          if (m) stack.push(normalize(join(dirname(p), m[1]!)));
          buf = "";
        }
        continue;
      }
      if (/^import\s+type\b/.test(line)) continue;
      if (/^import\s/.test(line) || /^export\s[^;]*\bfrom\s/.test(line)) {
        const m = line.match(/from\s+"(\.[^"]+)"/)
          ?? line.match(/^import\s+"(\.[^"]+)"/);
        if (m) stack.push(normalize(join(dirname(p), m[1]!)));
        else if (!line.includes(";")) buf = line.trim();
      }
    }
  }
  return seen;
}

test("Batch74.test_cli_lazy_modules_exit_static_graph", () => {
  const graph = staticGraph(join(SRC, "cli.ts"));
  const bytes = [...graph.values()].reduce((a, b) => a + b, 0);
  // 74 批实测 149 模块 / 4073KiB（改前 181 / 4879KiB）；上限留约
  // 7% 余量，防低频重模块被静态 import 拉回常驻图。440 批 CI 修复
  // （锁 rename 重试/释放兜底、codeGraph 路径归一，常驻图内必需）
  // 实测 4455676B，上限 4350→4360→4370KiB（Nyra CI 对账）。
  expect(graph.size).toBeLessThanOrEqual(160);
  // 2026-12-27 CI 对账：main 实测 4487010B（4381.8KiB），超 4370 上限 11.8KiB。
  // 增长来自 441-443 批把 cli.ts 的 rename 改走 leafLock.ts（需要 rename 重试），
  // 模块数断言（<=160）仍通过，属常驻图内必需模块。上限同步到 4390 KiB（留 ~8KiB 余量）。
  expect(bytes).toBeLessThanOrEqual(4390 * 1024);
  for (const mod of [
    "bot/index.ts", "peer.ts", "peerCard.ts", "mcp.ts",
    "configExplain.ts", "watch.ts", "reconciler.ts",
    "eigenflux.ts", "eigenfluxPolicy.ts",
  ]) {
    expect(graph.has(join(SRC, mod))).toBe(false);
  }
  const src = readFileSync(join(SRC, "cli.ts"), "utf-8");
  // 懒加载接线在案：四处动态 import，bot 只留 type import。
  expect(src).toContain('await import("./bot/index.ts")');
  expect(src).toContain('import type { BotNotifier } from "./bot/index.ts";');
  expect(src).toContain('await import("./mcp.ts")');
  expect(src).toContain('await import("./configExplain.ts")');
  expect(src).toContain('await import("./eigenflux.ts")');
  expect(src).toContain('await import("./eigenfluxPolicy.ts")');
});

test("Batch74.test_lazy_subcommands_still_run", async () => {
  const home = tmp("nyra-b74-home-");
  const workdir = tmp("nyra-b74-work-");
  const runCli = async (argv: string[]) => {
    const proc = Bun.spawn({
      cmd: [process.execPath, join(SRC, "cli.ts"), ...argv],
      cwd: workdir,
      env: { ...process.env, NYRA_HOME: home },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    return { code: await proc.exited, stdout, stderr };
  };
  try {
    const explain = await runCli(["config", "explain"]);
    expect(explain.code).toBe(0);
    expect(explain.stdout.length).toBeGreaterThan(0);
    const eigen = await runCli(["eigenflux", "--help"]);
    expect(eigen.code).toBe(0);
    expect(eigen.stdout).toContain("nyra eigenflux");
    const bot = await runCli(["bot", "telegram", "status"]);
    expect(bot.code).toBe(0);
    const mcp = await runCli(["--list-mcp"]);
    expect(mcp.code).toBe(0);
    expect(mcp.stdout.length).toBeGreaterThan(0);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(workdir, { recursive: true, force: true });
  }
}, 120000);
