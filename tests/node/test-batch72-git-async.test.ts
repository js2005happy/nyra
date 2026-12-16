// tests/node/test-batch72-git-async.test.ts — 第 72 批子任务 D。
// git 同步调用清扫：foreignBranch / groupPlan / sideEffects 新增 async
// 版（进程组杀树 + 超时），内部 async 链（runGroupPlan /
// recoverSideEffects）改走 async；同步导出契约保留并补超时；
// shadowSnapshots 同步接口保留登记。全部用临时 home 与临时 git 仓库。
import { test, expect } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createForeignWorktree, createForeignWorktreeAsync,
  dropForeignBranchAsync, getForeignBranch,
  mergeForeignBranchAsync, recordForeignBranch,
} from "../../src/foreignBranch.ts";
import {
  createGroupPlan, getGroupPlan, runGroupPlan,
  startPlanStep, startPlanStepAsync,
} from "../../src/groupPlan.ts";
import {
  buildRecoveryNote, buildRecoveryNoteAsync,
  getSideEffect, recordSideEffect, recoverSideEffects,
} from "../../src/sideEffects.ts";
import { ShadowSnapshotStore } from "../../src/shadowSnapshots.ts";

function tmpDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} 失败：${r.stderr}`);
}

function makeRepo(prefix: string): string {
  const dir = tmpDir(prefix);
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "core.autocrlf", "false");
  writeFileSync(join(dir, "README.md"), "base\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "init");
  return dir;
}

test("Batch72Git.test_foreign_async_create_merge_and_drop", async () => {
  const home = tmpDir("nyra-b72-foreign-home-");
  const repo = makeRepo("nyra-b72-foreign-repo-");
  try {
    const wt = await createForeignWorktreeAsync(repo, "task-async-1");
    expect(wt.branch).toBe("nyra/foreign/task-async-1");
    recordForeignBranch(home, { taskId: "task-async-1", peer: "alice", branch: wt.branch, worktree: wt.worktree, workdir: repo });
    writeFileSync(join(wt.worktree, "feature.txt"), "async 合入\n");
    git(wt.worktree, "add", ".");
    git(wt.worktree, "commit", "-qm", "feature");
    const merged = await mergeForeignBranchAsync(home, "task-async-1");
    expect(merged.ok).toBe(true);
    expect(getForeignBranch(home, "task-async-1")?.status).toBe("merged");
    expect(existsSync(join(repo, "feature.txt"))).toBe(true);
    expect(existsSync(wt.worktree)).toBe(false);

    const wt2 = await createForeignWorktreeAsync(repo, "task-async-2");
    recordForeignBranch(home, { taskId: "task-async-2", peer: "bob", branch: wt2.branch, worktree: wt2.worktree, workdir: repo });
    const dropped = await dropForeignBranchAsync(home, "task-async-2", "owner", "不要了");
    expect(dropped.status).toBe("dropped");
    expect(dropped.note).toBe("不要了");
    expect(existsSync(wt2.worktree)).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
}, 30000);

test("Batch72Git.test_foreign_async_conflict_keeps_open_and_non_repo_throws", async () => {
  const home = tmpDir("nyra-b72-foreign-home-");
  const repo = makeRepo("nyra-b72-foreign-repo-");
  const plain = tmpDir("nyra-b72-foreign-plain-");
  try {
    await expect(createForeignWorktreeAsync(plain, "task-async-3")).rejects.toThrow("不是 git 仓库");
    const wt = await createForeignWorktreeAsync(repo, "task-async-4");
    recordForeignBranch(home, { taskId: "task-async-4", peer: "carol", branch: wt.branch, worktree: wt.worktree, workdir: repo });
    writeFileSync(join(wt.worktree, "README.md"), "外来改动\n");
    git(wt.worktree, "add", ".");
    git(wt.worktree, "commit", "-qm", "foreign change");
    writeFileSync(join(repo, "README.md"), "机主改动\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "owner change");
    const merged = await mergeForeignBranchAsync(home, "task-async-4");
    expect(merged.ok).toBe(false);
    expect(getForeignBranch(home, "task-async-4")?.status).toBe("open");
    // --abort 已跑：主工作区回到机主版本，不留在合并中状态。
    expect(readFileSync(join(repo, "README.md"), "utf-8")).toBe("机主改动\n");
    await dropForeignBranchAsync(home, "task-async-4");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
    rmSync(plain, { recursive: true, force: true });
  }
}, 30000);

test("Batch72Git.test_foreign_async_decision_reentrancy_guard", async () => {
  const home = tmpDir("nyra-b72-foreign-home-");
  const repo = makeRepo("nyra-b72-foreign-repo-");
  try {
    const wt = createForeignWorktree(repo, "task-async-5");
    recordForeignBranch(home, { taskId: "task-async-5", peer: "dave", branch: wt.branch, worktree: wt.worktree, workdir: repo });
    // 同步连发两次 async 合入：第二次在第一次 await git 期间被守卫挡下，
    // 不双 merge / 双删分支。第一次正常合入（无改动分支 merge 仍成功）。
    const first = mergeForeignBranchAsync(home, "task-async-5");
    await expect(mergeForeignBranchAsync(home, "task-async-5")).rejects.toThrow("正在合入或丢弃");
    await expect(dropForeignBranchAsync(home, "task-async-5")).rejects.toThrow("正在合入或丢弃");
    expect((await first).ok).toBe(true);
    expect(getForeignBranch(home, "task-async-5")?.status).toBe("merged");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
}, 30000);

test("Batch72Git.test_group_plan_async_start_and_run_group_plan_git_worktree", async () => {
  const home = tmpDir("nyra-b72-gplan-home-");
  const repo = makeRepo("nyra-b72-gplan-repo-");
  const plain = tmpDir("nyra-b72-gplan-plain-");
  try {
    // 非 git 仓库：async 启动退化空目录，note 文案与同步版一致。
    const planPlain = createGroupPlan(home, {
      roomId: "room-1", title: "空目录计划", workdir: plain,
      steps: [{ title: "第一步", assignee: "bot-a", acceptance: ["产出 a.txt"] }],
    });
    const stepPlain = await startPlanStepAsync(home, planPlain.id, planPlain.steps[0]!.id);
    expect(stepPlain.status).toBe("running");
    expect(stepPlain.worktree_kind).toBe("none");
    expect(stepPlain.note).toContain("不是 git 仓库");

    // git 仓库：runGroupPlan 内部改走 async 启动，步骤拿到真 worktree。
    const plan = createGroupPlan(home, {
      roomId: "room-1", title: "git 计划", workdir: repo,
      steps: [{ title: "第一步", assignee: "bot-a", acceptance: ["产出 a.txt"] }],
    });
    const result = await runGroupPlan(home, plan.id, {
      runStep: async (step, worktree) => {
        expect(step.worktree_kind).toBe("git");
        expect(step.worktree_branch).toBe(`nyra/plan/${plan.id}/${step.id}`);
        expect(existsSync(join(worktree!, "README.md"))).toBe(true);
        writeFileSync(join(worktree!, "a.txt"), "hello\n");
        return {
          summary: "做完了", changedFiles: ["a.txt"], diffStat: "1 file changed",
          checks: [{ checkId: "acc-1", pass: true, evidence: "a.txt 已写" }],
        };
      },
    });
    expect(result.failedStepId).toBeNull();
    expect(getGroupPlan(home, plan.id)?.status).toBe("done");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
    rmSync(plain, { recursive: true, force: true });
  }
}, 30000);

test("Batch72Git.test_group_plan_async_start_reentrancy_guard", async () => {
  const home = tmpDir("nyra-b72-gplan-home-");
  const repo = makeRepo("nyra-b72-gplan-repo-");
  try {
    const plan = createGroupPlan(home, {
      roomId: "room-1", title: "重入计划", workdir: repo,
      steps: [{ title: "第一步", assignee: "bot-a", acceptance: ["产出 a.txt"] }],
    });
    const stepId = plan.steps[0]!.id;
    const first = startPlanStepAsync(home, plan.id, stepId);
    await expect(startPlanStepAsync(home, plan.id, stepId)).rejects.toThrow("正在启动");
    // 同步版混入同样被挡（async 在飞时不双启动）。
    expect(() => startPlanStep(home, plan.id, stepId)).toThrow("正在启动");
    const started = await first;
    expect(started.status).toBe("running");
    expect(started.worktree_kind).toBe("git");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
}, 30000);

test("Batch72Git.test_side_effects_async_note_matches_sync_and_recover_uses_it", async () => {
  const home = tmpDir("nyra-b72-sidefx-home-");
  const repo = makeRepo("nyra-b72-sidefx-repo-");
  const plain = tmpDir("nyra-b72-sidefx-plain-");
  try {
    // async 与同步文案逐字一致（repo / 非 repo / 不存在三形态）。
    expect(await buildRecoveryNoteAsync(repo)).toBe(buildRecoveryNote(repo));
    expect(await buildRecoveryNoteAsync(repo)).toContain("工作区干净");
    expect(await buildRecoveryNoteAsync(plain)).toBe(buildRecoveryNote(plain));
    expect(await buildRecoveryNoteAsync(join(plain, "no-such"))).toBe(buildRecoveryNote(join(plain, "no-such")));

    writeFileSync(join(repo, "dirty.txt"), "未提交\n");
    expect(await buildRecoveryNoteAsync(repo)).toContain("未提交改动 1 个文件");

    const effect = recordSideEffect(home, { description: "发消息" });
    const report = await recoverSideEffects(home, { workdir: repo });
    expect(report.leftPending).toEqual([effect.id]);
    expect(getSideEffect(home, effect.id).recoveryNote).toContain("最近提交：");
    expect(getSideEffect(home, effect.id).recoveryNote).toContain("没有执行器");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
    rmSync(plain, { recursive: true, force: true });
  }
}, 30000);

test("Batch72Git.test_side_effects_async_timeout_kills_term_ignoring_grandchild", async () => {
  if (process.platform === "win32") return;
  const home = tmpDir("nyra-b72-sidefx-home-");
  const binDir = join(home, "bin");
  mkdirSync(binDir, { recursive: true });
  const heartbeat = join(home, "heartbeat.txt");
  // 假 git：log 正常返回；status 忽略 SIGTERM 并起忽略 TERM 的孙进程
  // 写心跳后挂住——只有整组升级杀（TERM→宽限→KILL）能收干净。
  // status 超时保持原 5 秒，本测试实际等约 6 秒，不做墙钟断言。
  writeFileSync(join(binDir, "git"), [
    "#!/bin/sh",
    'if [ "$3" = "log" ]; then echo "abc1234 first"; exit 0; fi',
    "trap '' TERM",
    '( trap "" TERM; while true; do echo x >> "$NYRA_B72_HEARTBEAT"; sleep 0.05; done ) &',
    "sleep 30",
    "",
  ].join("\n"));
  chmodSync(join(binDir, "git"), 0o755);
  const oldPath = process.env.PATH;
  const oldHeartbeat = process.env.NYRA_B72_HEARTBEAT;
  process.env.PATH = `${binDir}:${oldPath ?? ""}`;
  process.env.NYRA_B72_HEARTBEAT = heartbeat;
  try {
    const note = await buildRecoveryNoteAsync(home);
    // log 成功、status 超时：有最近提交行，无干净/改动行（既有文案口径）。
    expect(note).toContain("最近提交：abc1234 first");
    expect(note).not.toContain("工作区干净");
    expect(note).not.toContain("未提交改动");
    expect(existsSync(heartbeat)).toBe(true);
    const size1 = statSync(heartbeat).size;
    await new Promise((r) => setTimeout(r, 700));
    expect(statSync(heartbeat).size).toBe(size1);
  } finally {
    if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
    if (oldHeartbeat === undefined) delete process.env.NYRA_B72_HEARTBEAT; else process.env.NYRA_B72_HEARTBEAT = oldHeartbeat;
    rmSync(home, { recursive: true, force: true });
  }
}, 30000);

test("Batch72Git.test_shadow_snapshot_sync_contract_kept", () => {
  const home = tmpDir("nyra-b72-shadow-home-");
  const workdir = tmpDir("nyra-b72-shadow-wd-");
  try {
    writeFileSync(join(workdir, "a.txt"), "v0\n");
    const store = new ShadowSnapshotStore(home, workdir);
    const notice = store.snapshot("write_file", join(workdir, "a.txt"), "写 a.txt", [], "sess-1", null);
    // 同步契约保留：直接拿到结果对象而非 Promise（tools 钩子依赖）。
    expect(notice).not.toBeInstanceOf(Promise);
    expect(notice.backend).toBe("git");
    writeFileSync(join(workdir, "a.txt"), "v1-bad\n");
    const result = store.restore("1", "files", { triggeredBy: "test" });
    expect(result).not.toBeInstanceOf(Promise);
    expect(readFileSync(join(workdir, "a.txt"), "utf-8")).toBe("v0\n");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(workdir, { recursive: true, force: true });
  }
}, 30000);

test("Batch72Git.test_async_paths_use_tree_kill_and_sync_paths_have_timeouts", () => {
  const read = (name: string) => readFileSync(join(process.cwd(), "src", name), "utf-8");
  for (const name of ["foreignBranch.ts", "groupPlan.ts", "sideEffects.ts"]) {
    const src = read(name);
    expect(src).toContain("treeSpawnOptions()");
    expect(src).toContain("registerTrackedProcessTree(child,");
    expect(src).toContain("killProcessTreeEscalating(child.pid");
    // 保留的同步 git 调用全部带 timeout 封顶（无裸 spawnSync git）。
    for (const line of src.split("\n")) {
      if (line.includes('spawnSync("git"')) expect(line).toContain("timeout");
    }
  }
  // 内部 async 链已接线 async 版。
  expect(read("groupPlan.ts")).toContain("await startPlanStepAsync(home, planId, step.id)");
  expect(read("sideEffects.ts")).toContain("await buildRecoveryNoteAsync(workdir)");
  // shadowSnapshots：第 73 批起 async 版走杀树，同步版保留兼容、30 秒超时不变。
  const shadow = read("shadowSnapshots.ts");
  expect(shadow).toContain("treeSpawnOptions()");
  expect(shadow).toContain("registerTrackedProcessTree(child,");
  expect(shadow).toContain("GIT_TIMEOUT_MS = 30000");
});
