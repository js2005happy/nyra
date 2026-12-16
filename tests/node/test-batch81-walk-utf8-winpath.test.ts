// tests/node/test-batch81-walk-utf8-winpath.test.ts — 第 81 批子任务 D 守卫：
// walk 残余收尾（77/78/79 批登记）：
// 1) 非法 UTF-8 文件名：旧口径 opendir 字符串解码成替换字符，
//    stat 必然 ENOENT、collect 无标记空交；现 buffer 编码读原始
//    字节 + fatal 解码，reason=invalid-utf8-name 整单明示失败，
//    collect 带标记、runStep 摘要单独明示。合法 U+FFFD 不误伤。
// 2) Windows 长路径：默认路径字节上限按平台（win32 32767、
//    其余 4096），相对路径 >4096 的合法深树不再被 POSIX 口径
//    提前空交；注入 maxPathBytes 不分平台照注入值。
// 全部本地临时目录，不联网。
import { test, expect } from "bun:test";
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  collectGroupPlanWorktreeChanges,
  walkWorktreeFilesAsync,
  worktreeWalkDefaultMaxPathBytes,
  WorktreeWalkLimitError,
  WORKTREE_WALK_MAX_PATH_BYTES,
  WORKTREE_WALK_MAX_PATH_BYTES_WIN32,
} from "../../src/cli.ts";

const ROOT = join(import.meta.dir, "../..");

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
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

test("Batch81Walk.test_invalid_utf8_name_fails_closed_with_reason", async () => {
  if (process.platform === "win32") return; // win32 文件名是 UTF-16，构造不出非法 UTF-8 名
  const root = tmp("nyra-b81-walk-");
  try {
    writeFileSync(join(root, "ok.txt"), "x\n");
    // 非法 UTF-8 名字：0xff 0xfe + ".txt"（共 6 原始字节）。
    const badPath = Buffer.concat([
      Buffer.from(`${root}/`, "utf-8"),
      Buffer.from([0xff, 0xfe]),
      Buffer.from(".txt", "utf-8"),
    ]);
    writeFileSync(badPath, "x\n");
    const err = await expectLimit(walkWorktreeFilesAsync(root));
    expect(err.reason).toBe("invalid-utf8-name");
    expect(err.limit).toBe(0);
    expect(err.visited).toBe(6);
    expect(err.message).toContain("非法 UTF-8 文件名");
    expect(err.message).toContain("不交部分清单");
    // collect 带标记空交，与普通读失败可区分（非 git 目录走 walk）。
    const collected = await collectGroupPlanWorktreeChanges(root);
    expect(collected.changedFiles).toEqual([]);
    expect(collected.walkLimitExceeded).toBe(true);
    expect(collected.walkLimitReason).toBe("invalid-utf8-name");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Batch81Walk.test_invalid_utf8_in_subdir_also_fails_closed", async () => {
  if (process.platform === "win32") return;
  const root = tmp("nyra-b81-walk-sub-");
  try {
    mkdirSync(join(root, "sub"));
    writeFileSync(join(root, "sub", "ok.txt"), "x\n");
    writeFileSync(
      Buffer.concat([Buffer.from(`${root}/sub/`, "utf-8"), Buffer.from([0x80])]),
      "x\n",
    );
    const err = await expectLimit(walkWorktreeFilesAsync(root));
    expect(err.reason).toBe("invalid-utf8-name");
    expect(err.visited).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Batch81Walk.test_valid_replacement_char_name_not_flagged", async () => {
  const root = tmp("nyra-b81-walk-fffd-");
  try {
    // 合法 U+FFFD（EF BF BD）不是非法 UTF-8，照常列出。
    writeFileSync(join(root, "�.txt"), "x\n");
    writeFileSync(join(root, "中文.txt"), "x\n");
    const files = await walkWorktreeFilesAsync(root);
    expect(files.sort()).toEqual(["中文.txt", "�.txt"].sort());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Batch81Walk.test_path_byte_cap_uses_raw_name_bytes", async () => {
  const root = tmp("nyra-b81-walk-bytes-");
  try {
    writeFileSync(join(root, "中文.txt"), "x\n"); // 名字原始 10 字节（2×3+4）
    const err = await expectLimit(
      walkWorktreeFilesAsync(root, undefined, { maxPathBytes: 9 }),
    );
    expect(err.reason).toBe("path-bytes");
    expect(err.visited).toBe(10);
    const files = await walkWorktreeFilesAsync(root, undefined, { maxPathBytes: 10 });
    expect(files).toEqual(["中文.txt"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Batch81Walk.test_default_path_byte_cap_by_platform", () => {
  expect(WORKTREE_WALK_MAX_PATH_BYTES).toBe(4096);
  expect(WORKTREE_WALK_MAX_PATH_BYTES_WIN32).toBe(32_767);
  expect(worktreeWalkDefaultMaxPathBytes("win32")).toBe(32_767);
  expect(worktreeWalkDefaultMaxPathBytes("linux")).toBe(4096);
  expect(worktreeWalkDefaultMaxPathBytes("darwin")).toBe(4096);
  expect(worktreeWalkDefaultMaxPathBytes()).toBe(
    process.platform === "win32" ? 32_767 : 4096,
  );
});

test("Batch81Walk.test_source_guards_buffer_opendir_and_summary", () => {
  const src = readFileSync(join(ROOT, "src/cli.ts"), "utf8");
  expect(src).toContain('{ encoding: "buffer" }');
  expect(src).toContain('new TextDecoder("utf-8", { fatal: true })');
  expect(src).toContain("worktreeWalkDefaultMaxPathBytes()");
  expect(src).toContain("目录里有非法 UTF-8 文件名，无法准确列出");
});
