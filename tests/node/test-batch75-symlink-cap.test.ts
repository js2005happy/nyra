// tests/node/test-batch75-symlink-cap.test.ts — 第 75 批子任务 D。
// walkWorktreeFilesAsync 总上限：菱形软链指数展开 / bind mount 环
// 此前无总上限（74 批登记）。预算按「目录访问 + 非 .git 条目」计，
// 默认 100_000，超限抛 WorktreeWalkLimitError 整单失败（不交部分
// 清单），collect 侧空交并带 walkLimitExceeded 标记。不做真实路径
// 去重，兄弟菱形重复计的既有口径不变。全部本地临时目录，不联网。
import { test, expect } from "bun:test";
import {
  mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  collectGroupPlanWorktreeChanges,
  walkWorktreeFilesAsync,
  WorktreeWalkLimitError,
  WORKTREE_WALK_MAX_ENTRIES,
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

// 菱形链：d0..d<depth>，每层 a/b 两个软链都指向下一层，末层一个
// 文件。无上限时展开 2^depth 条路径；祖先链查不出（每条路径的祖先
// realpath 互不相同），只能靠总上限截停。
function diamondChain(dir: string, depth: number): string {
  for (let i = 0; i <= depth; i++) mkdirSync(join(dir, `d${i}`));
  writeFileSync(join(dir, `d${depth}/f.txt`), "x\n");
  for (let i = 0; i < depth; i++) {
    symlinkSync(join(dir, `d${i + 1}`), join(dir, `d${i}/a`));
    symlinkSync(join(dir, `d${i + 1}`), join(dir, `d${i}/b`));
  }
  return join(dir, "d0");
}

test("Batch75.test_default_cap_and_normal_tree_exact_boundary", async () => {
  expect(WORKTREE_WALK_MAX_ENTRIES).toBe(100_000);
  const dir = tmp("nyra-b75-normal-");
  try {
    write(dir, "a.txt");
    write(dir, "sub/b.txt");
    write(dir, "sub/deep/c.txt");
    write(dir, ".git/config"); // .git 先跳过，不占预算
    // 预算：目录访问 root/sub/deep 共 3 + 条目 root 2、sub 2、deep 1
    // 共 5，合计 8。恰好等于上限放行，少 1 即超限整单失败。
    const files = await walkWorktreeFilesAsync(dir, 8);
    expect([...files].sort()).toEqual(["a.txt", "sub/b.txt", "sub/deep/c.txt"]);
    const err = await expectLimit(walkWorktreeFilesAsync(dir, 7));
    expect(err.code).toBe("WORKTREE_WALK_LIMIT_EXCEEDED");
    expect(err.limit).toBe(7);
    expect(err.visited).toBeLessThanOrEqual(7);
    // 正常树经 collect 无超限标记，口径与 74 批一致。
    const collected = await collectGroupPlanWorktreeChanges(dir);
    expect([...collected.changedFiles].sort())
      .toEqual(["a.txt", "sub/b.txt", "sub/deep/c.txt"]);
    expect(collected.walkLimitExceeded).toBeUndefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

test("Batch75.test_sibling_diamond_still_counts_each_entry_no_dedup", async () => {
  if (process.platform === "win32") return;
  const dir = tmp("nyra-b75-sibling-");
  try {
    write(dir, "real/f.txt");
    symlinkSync(join(dir, "real"), join(dir, "alias"));
    symlinkSync(join(dir, "real"), join(dir, "alias2"));
    // 预算：目录访问 root/real/alias/alias2 共 4 + 条目 root 3、
    // 三个目录各 1 共 6，合计 10。不去重：同一文件三个入口都计。
    const files = await walkWorktreeFilesAsync(dir, 10);
    expect([...files].sort())
      .toEqual(["alias/f.txt", "alias2/f.txt", "real/f.txt"]);
    await expectLimit(walkWorktreeFilesAsync(dir, 9));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

test("Batch75.test_exponential_diamond_stopped_by_injected_cap", async () => {
  if (process.platform === "win32") return;
  const dir = tmp("nyra-b75-diamond-");
  try {
    // 深度 12 无上限会展开 4096 条叶子路径；注入上限 200 必须截停
    // 并整单报错，而不是交一份截断清单冒充完整。
    const root = diamondChain(dir, 12);
    const err = await expectLimit(walkWorktreeFilesAsync(root, 200));
    expect(err.code).toBe("WORKTREE_WALK_LIMIT_EXCEEDED");
    expect(err.limit).toBe(200);
    expect(err.visited).toBeLessThanOrEqual(200);
    expect(err.message).toContain("200");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

test("Batch75.test_collect_marks_limit_exceeded_at_default_cap", async () => {
  if (process.platform === "win32") return;
  const dir = tmp("nyra-b75-collect-");
  try {
    // 深度 17 的菱形展开远超默认上限 100_000：collect 空交（与既有
    // fs 错误口径一致）但带 walkLimitExceeded 标记，可与普通读失败
    // 和「真的没改动」区分；不交部分清单。
    const root = diamondChain(dir, 17);
    expect(await collectGroupPlanWorktreeChanges(root)).toEqual({
      changedFiles: [],
      diffStat: null,
      walkLimitExceeded: true,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120000);

test("Batch75.test_flat_wide_tree_and_invalid_cap_fail_closed", async () => {
  const dir = tmp("nyra-b75-wide-");
  try {
    for (let i = 0; i < 50; i++) write(dir, `f${i}.txt`);
    // 非软链的宽树同样受总上限约束：root 访问 1 + 条目 50。
    expect((await walkWorktreeFilesAsync(dir, 51)).length).toBe(50);
    await expectLimit(walkWorktreeFilesAsync(dir, 50));
    // 非法上限 fail-closed：按 0 处理，第一次认领即超限。
    const zero = await expectLimit(walkWorktreeFilesAsync(dir, 0));
    expect(zero.limit).toBe(0);
    const nan = await expectLimit(walkWorktreeFilesAsync(dir, Number.NaN));
    expect(nan.limit).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
