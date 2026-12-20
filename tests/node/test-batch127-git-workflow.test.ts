// tests/node/test-batch127-git-workflow.test.ts — 第 127 批：Git 工作流
// 本地闭环（冲突预检/diff 摘要/PR 草稿/分支命名）。临时假仓库，不调模型、
// 不连 GitHub。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildPrDraft, checkMergeConflicts, checkMergeConflictsAsync, diffSummary,
  diffSummaryAsync, parseMergeTree, parseNumstat, taskBranchName,
} from "../../src/gitWorkflow.ts";
import {
  createForeignWorktree, getForeignBranch, mergeForeignBranch, recordForeignBranch,
} from "../../src/foreignBranch.ts";

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} 失败：${r.stderr}`);
  return r.stdout;
}

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "nyra-gitwf-"));
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "core.autocrlf", "false");
  writeFileSync(join(dir, "a.txt"), "base\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "init");
  return dir;
}

test("Batch127.task_branch_name", () => {
  expect(taskBranchName("fix-1")).toBe("nyra/task/fix-1");
  expect(taskBranchName("fix-1", "foreign")).toBe("nyra/foreign/fix-1");
  expect(() => taskBranchName("../evil")).toThrow();
  expect(() => taskBranchName("-x")).toThrow();
});

test("Batch127.parse_helpers", () => {
  expect(parseMergeTree(0, "oid\n", "").clean).toBe(true);
  const c = parseMergeTree(1, "oid\na.txt\nb.txt\n\nCONFLICT\n", "");
  expect(c.clean).toBe(false);
  expect(c.conflictedFiles).toEqual(["a.txt", "b.txt"]);
  expect(parseMergeTree(null, "", "boom").clean).toBe(false);
  expect(parseNumstat("3\t1\ta.txt\n-\t-\timg.png\n")).toEqual([
    { path: "a.txt", insertions: 3, deletions: 1 },
    { path: "img.png", insertions: null, deletions: null },
  ]);
});

test("Batch127.clean_diff_and_draft", async () => {
  const repo = makeRepo();
  try {
    const base = git(repo, "rev-parse", "HEAD").trim();
    git(repo, "checkout", "-qb", taskBranchName("feat1"));
    writeFileSync(join(repo, "b.txt"), "one\ntwo\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "add b");
    const check = checkMergeConflicts(repo, base, "nyra/task/feat1");
    expect(check.clean).toBe(true);
    expect((await checkMergeConflictsAsync(repo, base, "nyra/task/feat1")).clean).toBe(true);
    const summary = diffSummary(repo, base, "nyra/task/feat1");
    expect(summary.commits.length).toBe(1);
    expect(summary.files).toEqual([{ path: "b.txt", insertions: 2, deletions: 0 }]);
    expect(summary.totalInsertions).toBe(2);
    expect((await diffSummaryAsync(repo, base, "nyra/task/feat1")).totalInsertions).toBe(2);
    const draft = buildPrDraft({
      title: "加 b", task: "feat1", branch: "nyra/task/feat1", base: "main",
      summary, merge: check, tests: "全量通过",
    });
    expect(draft).toContain("可干净合入");
    expect(draft).toContain("b.txt");
    expect(draft).toContain("未推送、未创建 PR");
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test("Batch127.conflict_precheck_and_foreign_merge_blocked", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-gitwf-home-"));
  const repo = makeRepo();
  try {
    const wt = createForeignWorktree(repo, "conflict1");
    recordForeignBranch(home, { taskId: "conflict1", peer: "alice", branch: wt.branch, worktree: wt.worktree, workdir: repo });
    writeFileSync(join(wt.worktree, "a.txt"), "foreign\n");
    git(wt.worktree, "add", ".");
    git(wt.worktree, "commit", "-qm", "foreign change");
    // 主仓同文件同行改动 → 冲突
    writeFileSync(join(repo, "a.txt"), "main\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "main change");
    const check = checkMergeConflicts(repo, "HEAD", wt.branch);
    expect(check.clean).toBe(false);
    expect(check.conflictedFiles).toContain("a.txt");
    const merged = mergeForeignBranch(home, "conflict1");
    expect(merged.ok).toBe(false);
    expect(merged.output).toContain("预检冲突");
    // 未进 merge 中状态、工作区干净、分支保持 open
    expect(existsSync(join(repo, ".git", "MERGE_HEAD"))).toBe(false);
    expect(readFileSync(join(repo, "a.txt"), "utf-8")).toBe("main\n");
    expect(getForeignBranch(home, "conflict1")?.status).toBe("open");
    const draft = buildPrDraft({
      title: "x", task: "conflict1", branch: wt.branch, base: "main",
      summary: diffSummary(repo, "HEAD", wt.branch), merge: check,
    });
    expect(draft).toContain("不可合入");
    expect(draft).toContain("a.txt");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});

test("Batch127.bad_ref_rejected", () => {
  const repo = makeRepo();
  try {
    expect(() => checkMergeConflicts(repo, "--upload-pack=x", "HEAD")).toThrow();
    expect(() => diffSummary(repo, "HEAD", "a..b")).toThrow();
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
