// tests/node/test-batch78-walk-opendir.test.ts — 第 78 批子任务 B：
// walk 流式 opendir（77 批残余登记处置）。读目录从 readdir 一次性
// 名字数组改 opendir 逐条读：只保留前 directoryLimit 个名字，
// 超限继续计数丢弃。钉住不变的语义：DFS 序（读目录序 + 目录就地
// 展开）、三道上限触发/原因/visited（单目录 visited 当时是实际
// 条目数；第 79 批早停后改下界 limit+1，口径同步见下）、整单
// 失败不交部分清单、stat 跟随
// 软链（不用 Dirent 类型信息）、.git 跳过、坏链整单空交。
// 全部本地临时目录，不联网。
import { test, expect } from "bun:test";
import {
  mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  collectGroupPlanWorktreeChanges,
  walkWorktreeFilesAsync,
  WorktreeWalkLimitError,
  WORKTREE_WALK_MAX_ENTRIES,
} from "../../src/cli.ts";

const ROOT = join(import.meta.dir, "../..");

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function write(root: string, rel: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), "x\n");
}

async function expectLimit(p: Promise<string[]>): Promise<WorktreeWalkLimitError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(WorktreeWalkLimitError);
    return err as WorktreeWalkLimitError;
  }
  throw new Error("expected WorktreeWalkLimitError, walk resolved instead");
}

test("Batch78.test_over_cap_visited_is_lower_bound_after_early_stop", async () => {
  const dir = tmp("nyra-b78-overcap-");
  try {
    for (let i = 0; i < 50; i++) write(dir, `f${i}.txt`);
    // 实际 50 条、上限 5：第 79 批早停数到 6 即停，visited=6
    // 是下界（visitedIsLowerBound 标记、文案说「至少」），
    // 不冒充实际 50。
    const err = await expectLimit(walkWorktreeFilesAsync(
      dir, WORKTREE_WALK_MAX_ENTRIES, { maxDirectoryEntries: 5 },
    ));
    expect(err.reason).toBe("directory-entries");
    expect(err.limit).toBe(5);
    expect(err.visited).toBe(6);
    expect(err.visitedIsLowerBound).toBe(true);
    expect(err.message).toContain("实际至少 6 个");
    // collect 整单空交带原因标记，不交前 5 条部分清单。
    expect(await collectGroupPlanWorktreeChanges(dir, {
      walkLimits: { maxDirectoryEntries: 5 },
    })).toEqual({
      changedFiles: [],
      diffStat: null,
      walkLimitExceeded: true,
      walkLimitReason: "directory-entries",
    });
    // 子目录超限同样早停：实际 30、上限 10，visited=11 下界。
    const sub = tmp("nyra-b78-subover-");
    try {
      write(sub, "ok.txt");
      for (let i = 0; i < 30; i++) write(sub, `sub/g${i}.txt`);
      const e2 = await expectLimit(walkWorktreeFilesAsync(
        sub, WORKTREE_WALK_MAX_ENTRIES, { maxDirectoryEntries: 10 },
      ));
      expect(e2.reason).toBe("directory-entries");
      expect(e2.visited).toBe(11);
      expect(e2.visitedIsLowerBound).toBe(true);
    } finally { rmSync(sub, { recursive: true, force: true }); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30000);

test("Batch78.test_at_cap_boundary_including_dotgit_and_limit_one", async () => {
  const dir = tmp("nyra-b78-atcap-");
  try {
    for (let i = 0; i < 5; i++) write(dir, `f${i}.txt`);
    write(dir, ".git/config"); // 原始条目 6 含 .git
    const files = await walkWorktreeFilesAsync(
      dir, WORKTREE_WALK_MAX_ENTRIES, { maxDirectoryEntries: 6 },
    );
    expect(files.length).toBe(5);
    expect(files).not.toContain(".git/config");
    const err = await expectLimit(walkWorktreeFilesAsync(
      dir, WORKTREE_WALK_MAX_ENTRIES, { maxDirectoryEntries: 5 },
    ));
    expect(err.visited).toBe(6);
    // 上限 1：单条放行、两条 visited=2 整单失败。
    const one = tmp("nyra-b78-one-");
    try {
      write(one, "only.txt");
      expect(await walkWorktreeFilesAsync(
        one, WORKTREE_WALK_MAX_ENTRIES, { maxDirectoryEntries: 1 },
      )).toEqual(["only.txt"]);
      write(one, "second.txt");
      const e2 = await expectLimit(walkWorktreeFilesAsync(
        one, WORKTREE_WALK_MAX_ENTRIES, { maxDirectoryEntries: 1 },
      ));
      expect(e2.visited).toBe(2);
      // 空目录回空清单。
      const empty = tmp("nyra-b78-empty-");
      try {
        expect(await walkWorktreeFilesAsync(empty)).toEqual([]);
      } finally { rmSync(empty, { recursive: true, force: true }); }
    } finally { rmSync(one, { recursive: true, force: true }); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30000);

test("Batch78.test_dfs_order_matches_directory_order", async () => {
  const dir = tmp("nyra-b78-dfs-");
  try {
    write(dir, "b-dir/b1.txt");
    write(dir, "a.txt");
    write(dir, "b-dir/b2.txt");
    write(dir, "c.txt");
    write(dir, "b-dir/inner/deep.txt");
    write(dir, "d-dir/d1.txt");
    // 独立 oracle：同步 readdir 序递归 DFS（.git 跳过），与
    // opendir 流式序应逐项一致——占位槽保序不随并发漂移。
    const oracle = (abs: string, base: string): string[] => {
      const out: string[] = [];
      for (const name of readdirSync(abs)) {
        if (name === ".git") continue;
        const rel = `${base}${name}`;
        if (statSync(join(abs, name)).isDirectory()) out.push(...oracle(join(abs, name), `${rel}/`));
        else out.push(rel);
      }
      return out;
    };
    expect(await walkWorktreeFilesAsync(dir)).toEqual(oracle(dir, ""));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30000);

test("Batch78.test_symlink_followed_dirent_type_not_used", async () => {
  if (process.platform === "win32") return;
  const dir = tmp("nyra-b78-link-");
  try {
    write(dir, "real/f.txt");
    write(dir, "other/g.txt");
    symlinkSync(join(dir, "real"), join(dir, "alias"));
    symlinkSync(join(dir, "other/g.txt"), join(dir, "g-link.txt"));
    // Dirent 视角 alias 是软链不是目录；计数仍按 stat 跟随展开，
    // 证明流式读只取 name、没拿 Dirent 类型改口径。
    expect([...await walkWorktreeFilesAsync(dir)].sort()).toEqual([
      "alias/f.txt", "g-link.txt", "other/g.txt", "real/f.txt",
    ]);
    // 坏链整单失败（不是 limit 错）；名为 .git 的坏链先跳过。
    symlinkSync(join(dir, "no-such-target"), join(dir, "broken"));
    await expect(walkWorktreeFilesAsync(dir)).rejects.toThrow();
    expect(await collectGroupPlanWorktreeChanges(dir))
      .toEqual({ changedFiles: [], diffStat: null });
    rmSync(join(dir, "broken"));
    symlinkSync(join(dir, "no-such-target"), join(dir, ".git"));
    expect([...await walkWorktreeFilesAsync(dir)].sort()).toEqual([
      "alias/f.txt", "g-link.txt", "other/g.txt", "real/f.txt",
    ]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30000);

test("Batch78.test_bad_root_and_cap_precedence_unchanged", async () => {
  const dir = tmp("nyra-b78-badroot-");
  try {
    write(dir, "a.txt");
    // 根是文件 / 不存在：opendir 抛 ENOTDIR/ENOENT，整单失败，
    // collect 空交无 limit 标记（与 readdir 时代一致）。
    await expect(walkWorktreeFilesAsync(join(dir, "a.txt"))).rejects.toThrow();
    await expect(walkWorktreeFilesAsync(join(dir, "no-such"))).rejects.toThrow();
    expect(await collectGroupPlanWorktreeChanges(join(dir, "a.txt")))
      .toEqual({ changedFiles: [], diffStat: null });
    // 单目录超限与路径字节超限同撞：目录原因先报（检查序不变，
    // 流式计数不提前查路径字节）。
    write(dir, "verylongname.txt");
    write(dir, "b.txt");
    const err = await expectLimit(walkWorktreeFilesAsync(
      dir, WORKTREE_WALK_MAX_ENTRIES,
      { maxDirectoryEntries: 2, maxPathBytes: 4 },
    ));
    expect(err.reason).toBe("directory-entries");
    expect(err.visited).toBe(3);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30000);

test("Batch78.test_many_dirs_no_fd_or_gate_deadlock", async () => {
  const dir = tmp("nyra-b78-many-");
  try {
    // 60 目录 × 20 文件：流式读占信号量槽期间不发 gated 活，
    // 60 个子目录任务排队等槽也不能自锁/耗尽句柄。
    const expected: string[] = [];
    for (let d = 0; d < 60; d++) {
      for (let f = 0; f < 20; f++) {
        const rel = `w${d}/f${f}.txt`;
        write(dir, rel);
        expected.push(rel);
      }
    }
    const files = await walkWorktreeFilesAsync(dir);
    expect(files.length).toBe(expected.length);
    expect([...files].sort()).toEqual([...expected].sort());
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60000);

test("Batch78.test_walk_source_streams_with_bounded_retention", () => {
  const src = readFileSync(join(ROOT, "src/cli.ts"), "utf-8");
  const start = src.indexOf("async function walkWorktreeFilesAsync");
  const end = src.indexOf("export async function collectGroupPlanWorktreeChanges");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const body = src.slice(start, end);
  expect(body).toContain("opendirAsync(");
  expect(body).not.toContain("readdirAsync(");
  // 保留数被单目录上限罩住、超限计数丢弃的形态在案。
  expect(body).toContain("buffered.length < directoryLimit");
  expect(src).toContain("opendir as opendirAsync");
});
