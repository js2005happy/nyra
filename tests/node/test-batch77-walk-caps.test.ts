// tests/node/test-batch77-walk-caps.test.ts — 第 77 批子任务 D。
// walkWorktreeFilesAsync 单目录条目数与单条路径字节封顶（75 批
// 残余登记）：单目录默认 10_000 条（原始条目数含 .git，readdir
// 后、建占位槽/stat 前查），单条相对路径默认 4096 字节（与
// Linux PATH_MAX 同值，base + 条目名 UTF-8 字节数）。超限同走
// WorktreeWalkLimitError 整单失败不交部分清单，以 reason 区分
// total-entries / directory-entries / path-bytes；collect 带
// walkLimitExceeded + walkLimitReason（总上限缺省不带，保持
// 75 批形态）。不走 env，仅测试注入小上限，非法值 fail-closed。
// 全部本地临时目录，不联网。
import { test, expect } from "bun:test";
import {
  mkdirSync, mkdtempSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  collectGroupPlanWorktreeChanges,
  walkWorktreeFilesAsync,
  WorktreeWalkLimitError,
  WORKTREE_WALK_MAX_DIRECTORY_ENTRIES,
  WORKTREE_WALK_MAX_ENTRIES,
  WORKTREE_WALK_MAX_PATH_BYTES,
} from "../../src/cli.ts";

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

test("Batch77.test_defaults_and_normal_tree_unaffected", async () => {
  expect(WORKTREE_WALK_MAX_ENTRIES).toBe(100_000);
  expect(WORKTREE_WALK_MAX_DIRECTORY_ENTRIES).toBe(10_000);
  expect(WORKTREE_WALK_MAX_PATH_BYTES).toBe(4096);
  const dir = tmp("nyra-b77-normal-");
  try {
    write(dir, "a.txt");
    write(dir, "sub/b.txt");
    write(dir, "sub/deep/c.txt");
    write(dir, ".git/config");
    const files = await walkWorktreeFilesAsync(dir);
    expect([...files].sort()).toEqual(["a.txt", "sub/b.txt", "sub/deep/c.txt"]);
    const collected = await collectGroupPlanWorktreeChanges(dir);
    expect([...collected.changedFiles].sort())
      .toEqual(["a.txt", "sub/b.txt", "sub/deep/c.txt"]);
    expect(collected.walkLimitExceeded).toBeUndefined();
    expect(collected.walkLimitReason).toBeUndefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

test("Batch77.test_directory_cap_boundary_injected", async () => {
  const dir = tmp("nyra-b77-dircap-");
  try {
    for (let i = 0; i < 5; i++) write(dir, `f${i}.txt`);
    write(dir, ".git/config"); // 原始条目数含 .git：根目录共 6 条
    // 恰好等于上限放行（.git 仍被跳过不进清单），少 1 整单失败。
    const files = await walkWorktreeFilesAsync(
      dir, WORKTREE_WALK_MAX_ENTRIES, { maxDirectoryEntries: 6 },
    );
    expect(files.length).toBe(5);
    const err = await expectLimit(walkWorktreeFilesAsync(
      dir, WORKTREE_WALK_MAX_ENTRIES, { maxDirectoryEntries: 5 },
    ));
    expect(err.code).toBe("WORKTREE_WALK_LIMIT_EXCEEDED");
    expect(err.reason).toBe("directory-entries");
    expect(err.limit).toBe(5);
    expect(err.visited).toBe(6); // 第 79 批早停：visited = 上限+1 下界
    expect(err.visitedIsLowerBound).toBe(true);
    expect(err.message).toContain("5");
    // 子目录超限同样整单失败，不因根目录正常而交部分清单。
    const subOnly = tmp("nyra-b77-subcap-");
    try {
      write(subOnly, "ok.txt");
      for (let i = 0; i < 4; i++) write(subOnly, `sub/g${i}.txt`);
      const e2 = await expectLimit(walkWorktreeFilesAsync(
        subOnly, WORKTREE_WALK_MAX_ENTRIES, { maxDirectoryEntries: 3 },
      ));
      expect(e2.reason).toBe("directory-entries");
      expect(e2.visited).toBe(4); // 上限 3 早停下界
      expect(e2.visitedIsLowerBound).toBe(true);
    } finally {
      rmSync(subOnly, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

test("Batch77.test_directory_cap_at_default", async () => {
  const dir = tmp("nyra-b77-dirdefault-");
  try {
    // 单目录 10_001 条：总上限（100_000）罩得住，单目录封顶必须
    // 独立触发并整单失败，而不是交 10_001 条的完整清单。
    for (let i = 0; i <= WORKTREE_WALK_MAX_DIRECTORY_ENTRIES; i++) {
      writeFileSync(join(dir, `f${i}.txt`), "x\n");
    }
    const err = await expectLimit(walkWorktreeFilesAsync(dir));
    expect(err.reason).toBe("directory-entries");
    expect(err.limit).toBe(10_000);
    expect(err.visited).toBe(10_001); // 上限+1 下界（实际恰 10_001）
    expect(err.visitedIsLowerBound).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120000);

test("Batch77.test_path_byte_cap_boundary_and_utf8", async () => {
  const dir = tmp("nyra-b77-pathcap-");
  try {
    // 中文名按 UTF-8 字节算：4 字 ×3 + ".txt" 4 = 16 字节（字符数 8）。
    write(dir, "中文中文.txt");
    write(dir, "ok.txt");
    const files = await walkWorktreeFilesAsync(
      dir, WORKTREE_WALK_MAX_ENTRIES, { maxPathBytes: 16 },
    );
    expect([...files].sort()).toEqual(["ok.txt", "中文中文.txt"]);
    const err = await expectLimit(walkWorktreeFilesAsync(
      dir, WORKTREE_WALK_MAX_ENTRIES, { maxPathBytes: 15 },
    ));
    expect(err.code).toBe("WORKTREE_WALK_LIMIT_EXCEEDED");
    expect(err.reason).toBe("path-bytes");
    expect(err.limit).toBe(15);
    expect(err.visited).toBe(16); // visited = 超限路径实际字节数
    expect(err.message).toContain("15");
    expect(err.message).not.toContain("中文中文"); // 不把路径本身写进错误
    // 嵌套路径含 base 与斜杠：sub/（4）+ 中文中文.txt（16）= 20。
    const nested = tmp("nyra-b77-pathnested-");
    try {
      write(nested, "sub/中文中文.txt");
      expect(await walkWorktreeFilesAsync(
        nested, WORKTREE_WALK_MAX_ENTRIES, { maxPathBytes: 20 },
      )).toEqual(["sub/中文中文.txt"]);
      const e2 = await expectLimit(walkWorktreeFilesAsync(
        nested, WORKTREE_WALK_MAX_ENTRIES, { maxPathBytes: 19 },
      ));
      expect(e2.reason).toBe("path-bytes");
      expect(e2.visited).toBe(20);
      // 目录条目本身在父级就查：长目录名超限不展开、不交部分清单。
      write(nested, "verylongdirname/f.txt");
      const e3 = await expectLimit(walkWorktreeFilesAsync(
        nested, WORKTREE_WALK_MAX_ENTRIES, { maxPathBytes: 14 },
      ));
      expect(e3.reason).toBe("path-bytes");
    } finally {
      rmSync(nested, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

test("Batch77.test_collect_marks_reason_and_total_keeps_75_shape", async () => {
  const dir = tmp("nyra-b77-collect-");
  try {
    for (let i = 0; i < 5; i++) write(dir, `f${i}.txt`);
    expect(await collectGroupPlanWorktreeChanges(dir, {
      walkLimits: { maxDirectoryEntries: 4 },
    })).toEqual({
      changedFiles: [],
      diffStat: null,
      walkLimitExceeded: true,
      walkLimitReason: "directory-entries",
    });
    expect(await collectGroupPlanWorktreeChanges(dir, {
      walkLimits: { maxPathBytes: 5 }, // f0.txt = 6 字节
    })).toEqual({
      changedFiles: [],
      diffStat: null,
      walkLimitExceeded: true,
      walkLimitReason: "path-bytes",
    });
    // 总上限保持 75 批标记形态：只有 walkLimitExceeded，无 reason 字段。
    expect(await collectGroupPlanWorktreeChanges(dir, {
      walkLimits: { maxEntries: 3 },
    })).toEqual({
      changedFiles: [],
      diffStat: null,
      walkLimitExceeded: true,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

test("Batch77.test_invalid_caps_fail_closed_and_fraction_floors", async () => {
  const dir = tmp("nyra-b77-invalid-");
  try {
    // 空目录也不放行非法配置（开走前即超限），与总上限口径一致。
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const d = await expectLimit(walkWorktreeFilesAsync(
        dir, WORKTREE_WALK_MAX_ENTRIES, { maxDirectoryEntries: bad },
      ));
      expect(d.reason).toBe("directory-entries");
      expect(d.limit).toBe(0);
      const p = await expectLimit(walkWorktreeFilesAsync(
        dir, WORKTREE_WALK_MAX_ENTRIES, { maxPathBytes: bad },
      ));
      expect(p.reason).toBe("path-bytes");
      expect(p.limit).toBe(0);
    }
    // 小数上限向下取整：3.9 按 3，3 条放行、4 条超限。
    for (let i = 0; i < 3; i++) write(dir, `f${i}.txt`);
    expect((await walkWorktreeFilesAsync(
      dir, WORKTREE_WALK_MAX_ENTRIES, { maxDirectoryEntries: 3.9 },
    )).length).toBe(3);
    write(dir, "f3.txt");
    const err = await expectLimit(walkWorktreeFilesAsync(
      dir, WORKTREE_WALK_MAX_ENTRIES, { maxDirectoryEntries: 3.9 },
    ));
    expect(err.limit).toBe(3);
    expect(err.visited).toBe(4);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
