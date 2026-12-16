// tests/node/test-batch79-cli-walk.test.ts — 第 79 批子任务 B 守卫：
// 1) noPropertyAccessFromIndexSignature 推进 src/cli.ts：基底
//    ed2cda9 实测 cli.ts 185 处 TS4111（全仓 4243 处），按 tsc
//    诊断位置机械改括号形态（无可选链形态），改后 cli.ts 该类
//    错误清零。未全仓清零，tsconfig 不开该选项。零语义证据：
//    改前/改后双侧归一化（["x"] → .x）逐字相等，括号形态
//    增量正好 185（5 → 190）。
//    守卫构造同第 78 批 A：锁括号形态计数下限，任一处回潮成
//    点访问计数即跌破变红；新增读取只增不减。
// 2) walk 单目录超限早停（78 批残余登记处置）：数到
//    directoryLimit+1 即停读抛错，不再把超限目录数完。
//    visited 改下界口径：visited=上限+1 +
//    visitedIsLowerBound 标记 + 文案「实际至少 N 个」，不冒充
//    实际条目数；collect 标记/runStep 摘要只带原因不带计数，
//    形态不变。触发条件、原因、整单失败不交部分清单、DFS 序、
//    句柄关闭不变。batch74/77/78 walk 守卫口径同步更新。
// 全部本地临时目录，不联网。
import { test, expect } from "bun:test";
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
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

test("Batch79.test_cli_index_signature_access_all_bracketed", () => {
  const src = readFileSync(join(ROOT, "src/cli.ts"), "utf8");
  const all = src.match(/\["[A-Za-z_$][A-Za-z0-9_$]*"\]/g)?.length ?? 0;
  const recv =
    src.match(
      /\b[A-Za-z_$][A-Za-z0-9_$]*(?:\?\.)?\["[A-Za-z_$][A-Za-z0-9_$]*"\]/g,
    )?.length ?? 0;
  // 第 79 批 B 改后实测下限（改前 all=5 / recv=2，+185 处）。
  expect(all).toBeGreaterThanOrEqual(190);
  expect(recv).toBeGreaterThanOrEqual(171);
  expect(src.match(/\bstate\["/g)?.length ?? 0).toBeGreaterThanOrEqual(24);
  expect(src.match(/\bconfig\["/g)?.length ?? 0).toBeGreaterThanOrEqual(16);
  // 代表性锚点：点形态在全文件已绝迹的属性。
  expect(src).toContain('config["skip_workspace_trust"]');
  expect(src).not.toMatch(/\bconfig\.skip_workspace_trust\b/);
  expect(src).toContain('config["max_cost_usd"]');
  expect(src).not.toMatch(/\bconfig\.max_cost_usd\b/);
  expect(src).toContain('(data as Record<string, unknown>)["folders"]');
});

test("Batch79.test_walk_directory_cap_early_stops_with_lower_bound", async () => {
  const dir = tmp("nyra-b79-early-");
  try {
    for (let i = 0; i < 2000; i++) write(dir, `f${i}.txt`);
    // 实际 2000 条、上限 5：早停数到 6 即抛，visited=6 下界，
    // 不是数完的 2000，也不冒充实际数。
    const err = await expectLimit(walkWorktreeFilesAsync(
      dir, WORKTREE_WALK_MAX_ENTRIES, { maxDirectoryEntries: 5 },
    ));
    expect(err.reason).toBe("directory-entries");
    expect(err.limit).toBe(5);
    expect(err.visited).toBe(6);
    expect(err.visitedIsLowerBound).toBe(true);
    expect(err.message).toContain("实际至少 6 个");
    // collect 整单空交带原因标记，形态不变、不带计数。
    expect(await collectGroupPlanWorktreeChanges(dir, {
      walkLimits: { maxDirectoryEntries: 5 },
    })).toEqual({
      changedFiles: [],
      diffStat: null,
      walkLimitExceeded: true,
      walkLimitReason: "directory-entries",
    });
    // 反复早停不漏句柄：50 次超限抛错后正常遍历仍可用。
    for (let i = 0; i < 50; i++) {
      await expectLimit(walkWorktreeFilesAsync(
        dir, WORKTREE_WALK_MAX_ENTRIES, { maxDirectoryEntries: 5 },
      ));
    }
    const ok = tmp("nyra-b79-ok-");
    try {
      write(ok, "a.txt");
      expect(await walkWorktreeFilesAsync(ok)).toEqual(["a.txt"]);
    } finally { rmSync(ok, { recursive: true, force: true }); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60000);

test("Batch79.test_walk_early_stop_boundary_and_other_reasons_exact", async () => {
  const dir = tmp("nyra-b79-bound-");
  try {
    for (let i = 0; i < 5; i++) write(dir, `f${i}.txt`);
    // 恰好等于上限放行（读完不早停误伤）。
    expect((await walkWorktreeFilesAsync(
      dir, WORKTREE_WALK_MAX_ENTRIES, { maxDirectoryEntries: 5 },
    )).length).toBe(5);
    // 实际恰上限+1：visited 数值恰等于实际，但仍标下界、
    // 文案说「至少」（早停时无从知道后面还有没有）。
    write(dir, "f5.txt");
    const err = await expectLimit(walkWorktreeFilesAsync(
      dir, WORKTREE_WALK_MAX_ENTRIES, { maxDirectoryEntries: 5 },
    ));
    expect(err.visited).toBe(6);
    expect(err.visitedIsLowerBound).toBe(true);
    expect(err.message).toContain("实际至少 6 个");
    // 单目录与路径字节同撞：目录原因先报（检查序不变）。
    const both = await expectLimit(walkWorktreeFilesAsync(
      dir, WORKTREE_WALK_MAX_ENTRIES,
      { maxDirectoryEntries: 2, maxPathBytes: 4 },
    ));
    expect(both.reason).toBe("directory-entries");
    expect(both.visited).toBe(3);
    expect(both.visitedIsLowerBound).toBe(true);
    // 总上限 / 路径字节 visited 是确数，不带下界标记。
    const total = await expectLimit(walkWorktreeFilesAsync(dir, 3));
    expect(total.reason).toBe("total-entries");
    expect(total.visitedIsLowerBound).toBe(false);
    expect(total.message).not.toContain("至少");
    const path = await expectLimit(walkWorktreeFilesAsync(
      dir, WORKTREE_WALK_MAX_ENTRIES, { maxPathBytes: 5 },
    ));
    expect(path.reason).toBe("path-bytes");
    expect(path.visited).toBe(6); // f0.txt = 6 字节确数
    expect(path.visitedIsLowerBound).toBe(false);
    expect(path.message).not.toContain("至少");
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30000);

test("Batch79.test_walk_early_stop_source_shape", () => {
  const src = readFileSync(join(ROOT, "src/cli.ts"), "utf-8");
  const start = src.indexOf("async function walkWorktreeFilesAsync");
  const end = src.indexOf("export async function collectGroupPlanWorktreeChanges");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const body = src.slice(start, end);
  // 早停形态在案：流式读、保留数有界、超限即 break。
  expect(body).toContain("opendirAsync(");
  expect(body).not.toContain("readdirAsync(");
  expect(body).toContain("buffered.length < directoryLimit");
  expect(body).toContain("if (count > directoryLimit) break;");
  expect(body).toContain('"directory-entries", true,');
  expect(src).toContain("readonly visitedIsLowerBound");
});
