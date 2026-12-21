// src/foreignBranch.ts — G-P1-8：外来 agent 先在隔离分支干活（借 Cline
// 的“先在隔离分支改、合入须人批”做法）。
//
// 外来 agent（好友机器人、外部 agent 派来的子任务）一律走隔离分支：
// - 委派时 foreign: true → 强制 worktree 隔离（isolation 哪怕传了 none
//   也会被改成 worktree），且 worktree 建在具名分支 nyra/foreign/<task>
//   上（不是 detached——具名分支才能按名合并、按名删除）；
// - 分支登记进 ~/.nyra/foreign-branches.json（原子写 0600）：谁派的、
//   哪个任务、什么状态（open/merged/dropped）、改了哪些文件；
// - 合入必须机主显式批（nyra peer branch merge <task> --yes）：
//   git merge --no-ff <分支>，成了才删 worktree + 删分支 + 标 merged；
//   冲突时合并失败、分支保持 open，机主自己手动解决，不自动强行合入；
// - 不要了就 drop（删 worktree + 删分支 + 标 dropped）；
// - 没改动文件的任务：worktree 清理时分支一并删掉、标 dropped（无改动）。
// 本机 agent 的委派不受影响：foreign 不传时行为与以前完全一致。
import { spawn, spawnSync } from "node:child_process";
import { renameRetrySync } from "./leafLock.ts";
import { copyCorruptIfUnchangedSync, fileFingerprintSync } from "./corruptBackup.ts";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, closeSync, writeSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { resolveNyraHome } from "./memory.ts";
import { RunStore } from "./runs.ts";
import { killProcessTree, killProcessTreeEscalating, registerTrackedProcessTree, treeSpawnOptions } from "./procTree.ts";
import { checkMergeConflicts, checkMergeConflictsAsync } from "./gitWorkflow.ts";

export const FOREIGN_BRANCHES_FILE = "foreign-branches.json";
export type ForeignBranchStatus = "open" | "merged" | "dropped";

export interface ForeignBranch {
  task_id: string;
  peer: string;
  branch: string;
  worktree: string;
  workdir: string;
  status: ForeignBranchStatus;
  changed_files: string[];
  diff_stat: string | null;
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
  note: string | null;
}

export interface ForeignBranchStore {
  version: 1;
  branches: ForeignBranch[];
}

export class ForeignBranchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ForeignBranchError";
  }
}

export function foreignBranchesPath(home: string): string {
  return join(resolveNyraHome(home), FOREIGN_BRANCHES_FILE);
}

function nowIso(): string {
  return new Date().toISOString();
}

function backupCorrupt(path: string, fp: string): void {
  try { copyCorruptIfUnchangedSync(path, `${path}.corrupt-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, fp); } catch { /* ignore */ }
}

export function loadForeignBranches(home: string): ForeignBranchStore {
  const path = foreignBranchesPath(home);
  if (!existsSync(path)) return { version: 1, branches: [] };
  if (lstatSync(path).isSymbolicLink()) throw new ForeignBranchError("外来分支账本不能是符号链接");
  let raw: unknown;
  const fp = fileFingerprintSync(path); // 111：诊断读前指纹，备份复检防误标好版
  try {
    raw = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    backupCorrupt(path, fp);
    throw new ForeignBranchError("外来分支账本损坏，已备份，请检查后恢复");
  }
  if (!raw || typeof raw !== "object" || (raw as ForeignBranchStore).version !== 1 ||
    !Array.isArray((raw as ForeignBranchStore).branches)) {
    backupCorrupt(path, fp);
    throw new ForeignBranchError("外来分支账本格式无效，已备份");
  }
  return raw as ForeignBranchStore;
}

export function saveForeignBranches(home: string, store: ForeignBranchStore): void {
  const path = foreignBranchesPath(home);
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new ForeignBranchError("外来分支账本不能是符号链接");
  const tmp = join(dirname(path), `.foreign-branches-${process.pid}-${Date.now()}`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(store, null, 2), null, "utf-8");
  } finally { closeSync(fd); }
  renameRetrySync(tmp, path);
  try { rmSync(tmp, { force: true }); } catch { /* already renamed */ }
}

function recordBranchEvent(home: string, type: string, fields: Record<string, unknown>): void {
  try {
    const store = new RunStore(join(resolveNyraHome(home), "runs"));
    const state = store.create(`外来分支：${type}`, "foreign-branch", process.cwd(), "readonly", 1, "running");
    store.appendEvent(state.run_id, type, fields);
    store.setStatus(state.run_id, "completed_unverified");
  } catch { /* 证据写失败不破坏分支本身 */ }
}

/** 第 49 批：taskId / 账本里的分支名校验——分支名进 git argv，
 * 不合规（含 /、..、空白、以 - 开头等）一律拒绝，不靠 git 自己报错。 */
const FOREIGN_TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const FOREIGN_BRANCH_RE = /^nyra\/foreign\/[A-Za-z0-9][A-Za-z0-9_-]*$/;

function assertForeignBranchRecord(rec: ForeignBranch): void {
  if (!FOREIGN_BRANCH_RE.test(rec.branch ?? "") || !isAbsolute(rec.worktree ?? "") || !isAbsolute(rec.workdir ?? "")) {
    throw new ForeignBranchError("外来分支账本记录不合规（分支名或路径），拒绝执行 git 操作");
  }
}

// ---- 第 72 批：git 调用 async 化 + 超时（口径变化登记） ----
//
// 此前本文件全部 spawnSync 且无超时：git 卡住（钩子挂起、index.lock
// 被占、文件系统无响应）会无限期阻塞事件循环，超时杀也只杀 git 本体、
// 钩子孙进程成孤儿。本批处置：
// - 新增 async 版（createForeignWorktreeAsync / mergeForeignBranchAsync /
//   dropForeignBranchAsync）：async spawn + POSIX 进程组 + 登记信号转发，
//   超时先 TERM 整组、宽限 1 秒后 KILL 整组（传裸 pid，防 git 先退
//   取消宽限放走忽略 TERM 的钩子孙进程，同第 70 批 optimizer 口径），
//   杀后硬截止断管道，不无限等占管道者。
// - 同步版保留：导出同步契约的调用方在本批可改文件之外（agent.ts
//   委派路径、peerCard.ts 的 branch 子命令），直接把签名翻 async 会让
//   未 await 的调用方拿到 Promise 当结果（fb.worktree / res.ok 变
//   undefined）静默坏掉；async 调用方改走 Async 版即可（接线待办）。
//   同步版只补超时封顶阻塞，超时仍只杀 git 本体、不杀树（登记未修）。
// - 超时口径变化：此前无超时，现探活 10 秒 / worktree 建与 merge
//   120 秒（大仓 checkout、merge 钩子要留量）/ worktree 删 60 秒 /
//   删分支 10 秒 / merge --abort 30 秒。超时按既有失败路径走
//   （status=null：建抛错、merge 返回 ok=false 并尝试 --abort、
//   删 worktree/分支仍是尽力而为忽略结果）；merge 被杀可能留下
//   MERGE_HEAD/index.lock，--abort 失败时分支保持 open 待机主处理，
//   与冲突失败同口径，不自动强行合入。
// - 输出口径：stdout/stderr 分开捕获、utf-8，单流存储封顶 1MiB
//   （超限截断存储但继续排空管道，不杀进程；spawnSync 旧口径是
//   超 1MiB 杀进程且 status=null——调用方本就只取前 300/1000 字，
//   截断不影响文案）。启动失败（无 git / cwd 不存在）status=null、
//   输出为空，与 spawnSync 旧口径一致，错误文案不变。stdin 立即 EOF。
const GIT_PROBE_TIMEOUT_MS = 10_000;
const GIT_WORKTREE_ADD_TIMEOUT_MS = 120_000;
const GIT_WORKTREE_REMOVE_TIMEOUT_MS = 60_000;
const GIT_BRANCH_DELETE_TIMEOUT_MS = 10_000;
const GIT_MERGE_TIMEOUT_MS = 120_000;
const GIT_MERGE_ABORT_TIMEOUT_MS = 30_000;
const GIT_KILL_GRACE_MS = 1000;
const GIT_MAX_OUTPUT_BYTES = 1024 * 1024;

interface GitRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runGitSync(args: string[], cwd: string, timeoutMs: number): GitRunResult {
  const r = spawnSync("git", args, { cwd, encoding: "utf-8", windowsHide: true, timeout: timeoutMs });
  return {
    status: r.status,
    stdout: typeof r.stdout === "string" ? r.stdout : "",
    stderr: typeof r.stderr === "string" ? r.stderr : "",
  };
}

function runGitAsync(args: string[], cwd: string, timeoutMs: number): Promise<GitRunResult> {
  return new Promise((resolvePromise) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("git", args, { cwd, windowsHide: true, ...treeSpawnOptions() });
    } catch {
      resolvePromise({ status: null, stdout: "", stderr: "" });
      return;
    }
    registerTrackedProcessTree(child, "foreign-branch-git");
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let settled = false;
    let timedOut = false;
    let hardTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (status: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (hardTimer) clearTimeout(hardTimer);
      resolvePromise({
        // 超时后哪怕 git 抢在信号前以 0 退出，也按失败计（同 spawnSync
        // 超时 status=null 口径），不把半途被杀的 merge 当成功。
        status: timedOut ? null : status,
        stdout: Buffer.concat(outChunks).toString("utf-8"),
        stderr: Buffer.concat(errChunks).toString("utf-8"),
      });
    };
    const timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      if (typeof child.pid === "number") killProcessTreeEscalating(child.pid, GIT_KILL_GRACE_MS);
      else killProcessTreeEscalating(child, GIT_KILL_GRACE_MS);
      hardTimer = setTimeout(() => {
        try { child.stdout?.destroy(); } catch { /* 管道已断 */ }
        try { child.stderr?.destroy(); } catch { /* 管道已断 */ }
        if (typeof child.pid === "number") killProcessTree(child.pid, "SIGKILL");
        finish(null);
      }, GIT_KILL_GRACE_MS + 1000);
    }, timeoutMs);
    const onData = (chunks: Buffer[], isErr: boolean) => (chunk: Buffer): void => {
      const prev = isErr ? errBytes : outBytes;
      if (isErr) errBytes += chunk.length; else outBytes += chunk.length;
      if (prev >= GIT_MAX_OUTPUT_BYTES) return; // 截断存储，继续排空
      chunks.push(chunk.subarray(0, GIT_MAX_OUTPUT_BYTES - prev));
    };
    child.stdout?.on("data", onData(outChunks, false));
    child.stderr?.on("data", onData(errChunks, true));
    child.stdin?.on("error", () => { /* 子进程先退时 EPIPE 不算失败 */ });
    child.stdin?.end();
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code));
  });
}

/**
 * 合入/丢弃的同进程重入守卫：同步版靠阻塞事件循环天然串行，async 版
 * 在 await git 期间可被同任务重复调用（双 merge / merge 与 drop 交错
 * 会双删分支、账本状态互相覆盖），故 claim 后才放行。同步版也查同一
 * 张表，挡住 async 在飞时混入同步调用。跨进程竞态仍是既有边界
 * （账本无文件锁，本批不扩）。
 */
const decidingBranches = new Set<string>();

function claimBranchDecision(home: string, taskId: string): () => void {
  const key = `${home}\0${taskId}`;
  if (decidingBranches.has(key)) {
    throw new ForeignBranchError(`外来分支 ${taskId} 正在合入或丢弃，不能重复操作`);
  }
  decidingBranches.add(key);
  return () => { decidingBranches.delete(key); };
}

/** 外来任务的分支名（具名分支，按名合并、按名删除）。 */
export function foreignBranchName(taskId: string): string {
  if (!FOREIGN_TASK_ID_RE.test(taskId ?? "")) {
    throw new ForeignBranchError(`外来任务 id 不合规：${taskId}`);
  }
  return `nyra/foreign/${taskId}`;
}

/**
 * 给外来任务建隔离 worktree（具名分支）：工作目录不是 git 仓库时直接
 * 抛错（外来任务不许退化成“直接在主工作区干活”——隔离是硬的）。
 */
export function createForeignWorktree(workdir: string, taskId: string): { worktree: string; branch: string } {
  const probe = runGitSync(["rev-parse", "--git-dir"], workdir, GIT_PROBE_TIMEOUT_MS);
  if (probe.status !== 0) {
    throw new ForeignBranchError(`外来任务要求隔离分支，但工作目录不是 git 仓库（${workdir} 不是，或本机没有 git）：外来任务不许直接在主工作区干活`);
  }
  const branch = foreignBranchName(taskId);
  const dir = mkdtempSync(join(tmpdir(), "nyra-foreign-"));
  const add = runGitSync(["worktree", "add", "-b", branch, "--", dir, "HEAD"], workdir, GIT_WORKTREE_ADD_TIMEOUT_MS);
  if (add.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new ForeignBranchError(`外来任务隔离分支创建失败：${`${add.stdout}${add.stderr}`.trim().slice(0, 300)}`);
  }
  return { worktree: dir, branch };
}

/** createForeignWorktree 的 async 版（第 72 批）：语义/文案同同步版，git 走进程组杀树 + 超时。 */
export async function createForeignWorktreeAsync(workdir: string, taskId: string): Promise<{ worktree: string; branch: string }> {
  const probe = await runGitAsync(["rev-parse", "--git-dir"], workdir, GIT_PROBE_TIMEOUT_MS);
  if (probe.status !== 0) {
    throw new ForeignBranchError(`外来任务要求隔离分支，但工作目录不是 git 仓库（${workdir} 不是，或本机没有 git）：外来任务不许直接在主工作区干活`);
  }
  const branch = foreignBranchName(taskId);
  const dir = mkdtempSync(join(tmpdir(), "nyra-foreign-"));
  const add = await runGitAsync(["worktree", "add", "-b", branch, "--", dir, "HEAD"], workdir, GIT_WORKTREE_ADD_TIMEOUT_MS);
  if (add.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new ForeignBranchError(`外来任务隔离分支创建失败：${`${add.stdout}${add.stderr}`.trim().slice(0, 300)}`);
  }
  return { worktree: dir, branch };
}

/** 登记一条外来分支（委派启动时记，状态 open）。 */
export function recordForeignBranch(home: string, opts: {
  taskId: string;
  peer: string;
  branch: string;
  worktree: string;
  workdir: string;
}): ForeignBranch {
  if (!FOREIGN_BRANCH_RE.test(opts.branch ?? "") || !isAbsolute(opts.worktree ?? "") || !isAbsolute(opts.workdir ?? "")) {
    throw new ForeignBranchError("外来分支登记不合规（分支名或路径）");
  }
  const store = loadForeignBranches(home);
  const rec: ForeignBranch = {
    task_id: opts.taskId,
    peer: opts.peer,
    branch: opts.branch,
    worktree: opts.worktree,
    workdir: opts.workdir,
    status: "open",
    changed_files: [],
    diff_stat: null,
    created_at: nowIso(),
    decided_at: null,
    decided_by: null,
    note: null,
  };
  store.branches.push(rec);
  saveForeignBranches(home, store);
  recordBranchEvent(home, "foreign_branch_created", { task_id: opts.taskId, peer: opts.peer, branch: opts.branch });
  return rec;
}

export function getForeignBranch(home: string, taskId: string): ForeignBranch | null {
  return loadForeignBranches(home).branches.find((b) => b.task_id === taskId) ?? null;
}

export function listForeignBranches(home: string, status?: ForeignBranchStatus): ForeignBranch[] {
  const all = loadForeignBranches(home).branches;
  return status ? all.filter((b) => b.status === status) : all;
}

/** 外来任务跑完、改动落盘后，把改动清单记进分支记录（合入时人看得见改了什么）。 */
export function updateForeignBranchResult(home: string, taskId: string, result: { changedFiles: string[]; diffStat: string | null }): ForeignBranch | null {
  const store = loadForeignBranches(home);
  const rec = store.branches.find((b) => b.task_id === taskId);
  if (!rec) return null;
  rec.changed_files = result.changedFiles;
  rec.diff_stat = result.diffStat;
  saveForeignBranches(home, store);
  return rec;
}

function removeWorktreeAndBranch(workdir: string, worktree: string, branch: string): void {
  runGitSync(["worktree", "remove", "--force", "--", worktree], workdir, GIT_WORKTREE_REMOVE_TIMEOUT_MS);
  runGitSync(["branch", "-D", "--", branch], workdir, GIT_BRANCH_DELETE_TIMEOUT_MS);
}

async function removeWorktreeAndBranchAsync(workdir: string, worktree: string, branch: string): Promise<void> {
  await runGitAsync(["worktree", "remove", "--force", "--", worktree], workdir, GIT_WORKTREE_REMOVE_TIMEOUT_MS);
  await runGitAsync(["branch", "-D", "--", branch], workdir, GIT_BRANCH_DELETE_TIMEOUT_MS);
}

/** 合入/丢弃共用的前置校验：账本里有、状态 open、记录合规。 */
function loadOpenBranch(home: string, taskId: string, verb: "合入" | "丢弃"): { store: ForeignBranchStore; rec: ForeignBranch } {
  const store = loadForeignBranches(home);
  const rec = store.branches.find((b) => b.task_id === taskId);
  if (!rec) throw new ForeignBranchError(`没有这个外来分支任务：${taskId}`);
  if (rec.status !== "open") throw new ForeignBranchError(`外来分支 ${taskId} 已是 ${rec.status} 状态，不能再${verb}`);
  assertForeignBranchRecord(rec);
  return { store, rec };
}

export interface MergeResult {
  ok: boolean;
  output: string;
}

/**
 * 合入外来分支（机主操作，须 --yes，CLI 层拦）：git merge --no-ff。
 * 成功：删 worktree + 删分支 + 标 merged；冲突/失败：分支保持 open，
 * 返回失败输出，机主手动解决，不自动强行合入。
 */
function finalizeMerge(home: string, store: ForeignBranchStore, rec: ForeignBranch, taskId: string, by: string, output: string): MergeResult {
  rec.status = "merged";
  rec.decided_at = nowIso();
  rec.decided_by = by;
  saveForeignBranches(home, store);
  recordBranchEvent(home, "foreign_branch_merged", { task_id: taskId, peer: rec.peer, branch: rec.branch });
  return { ok: true, output: output || "已合入" };
}

export function mergeForeignBranch(home: string, taskId: string, by = "owner"): MergeResult {
  const release = claimBranchDecision(home, taskId);
  try {
    const { store, rec } = loadOpenBranch(home, taskId, "合入");
    // 第 127 批：合并前冲突预检（merge-tree 只读），冲突直接返回、
    // 不进 merge 中状态；预检失败不拦（旧 git 无 merge-tree 时
    // 退回原 merge+abort 路径），只拦确证冲突。
    const pre = checkMergeConflicts(rec.workdir, "HEAD", rec.branch);
    if (!pre.clean && pre.conflictedFiles.length) {
      return { ok: false, output: `合并预检冲突（未尝试合入，分支保持 open）：${pre.conflictedFiles.join("、")}` };
    }
    const merged = runGitSync(
      ["merge", "--no-ff", "-m", `合入外来任务 ${taskId}（${rec.peer}）`, "--", rec.branch],
      rec.workdir, GIT_MERGE_TIMEOUT_MS,
    );
    const output = `${merged.stdout}${merged.stderr}`.trim().slice(0, 1000);
    if (merged.status !== 0) {
      // 冲突时 git 可能已进入合并中状态：中止它，保持工作区干净，分支保持 open。
      runGitSync(["merge", "--abort"], rec.workdir, GIT_MERGE_ABORT_TIMEOUT_MS);
      return { ok: false, output: output || "合并失败（未知原因）" };
    }
    removeWorktreeAndBranch(rec.workdir, rec.worktree, rec.branch);
    return finalizeMerge(home, store, rec, taskId, by, output);
  } finally {
    release();
  }
}

/** mergeForeignBranch 的 async 版（第 72 批）：语义/文案同同步版，git 走进程组杀树 + 超时。 */
export async function mergeForeignBranchAsync(home: string, taskId: string, by = "owner"): Promise<MergeResult> {
  const release = claimBranchDecision(home, taskId);
  try {
    const { store, rec } = loadOpenBranch(home, taskId, "合入");
    const pre = await checkMergeConflictsAsync(rec.workdir, "HEAD", rec.branch);
    if (!pre.clean && pre.conflictedFiles.length) {
      return { ok: false, output: `合并预检冲突（未尝试合入，分支保持 open）：${pre.conflictedFiles.join("、")}` };
    }
    const merged = await runGitAsync(
      ["merge", "--no-ff", "-m", `合入外来任务 ${taskId}（${rec.peer}）`, "--", rec.branch],
      rec.workdir, GIT_MERGE_TIMEOUT_MS,
    );
    const output = `${merged.stdout}${merged.stderr}`.trim().slice(0, 1000);
    if (merged.status !== 0) {
      // 冲突/超时时 git 可能已进入合并中状态：中止它，保持工作区干净，分支保持 open。
      await runGitAsync(["merge", "--abort"], rec.workdir, GIT_MERGE_ABORT_TIMEOUT_MS);
      return { ok: false, output: output || "合并失败（未知原因）" };
    }
    await removeWorktreeAndBranchAsync(rec.workdir, rec.worktree, rec.branch);
    return finalizeMerge(home, store, rec, taskId, by, output);
  } finally {
    release();
  }
}

/**
 * 丢弃外来分支（机主操作，须 --yes，CLI 层拦）：删 worktree + 删分支 +
 * 标 dropped。改动直接丢掉，不进主工作区。
 */
function finalizeDrop(home: string, store: ForeignBranchStore, rec: ForeignBranch, taskId: string, by: string, note?: string): ForeignBranch {
  rec.status = "dropped";
  rec.decided_at = nowIso();
  rec.decided_by = by;
  rec.note = note ?? null;
  saveForeignBranches(home, store);
  recordBranchEvent(home, "foreign_branch_dropped", { task_id: taskId, peer: rec.peer, branch: rec.branch });
  return rec;
}

export function dropForeignBranch(home: string, taskId: string, by = "owner", note?: string): ForeignBranch {
  const release = claimBranchDecision(home, taskId);
  try {
    const { store, rec } = loadOpenBranch(home, taskId, "丢弃");
    removeWorktreeAndBranch(rec.workdir, rec.worktree, rec.branch);
    return finalizeDrop(home, store, rec, taskId, by, note);
  } finally {
    release();
  }
}

/** dropForeignBranch 的 async 版（第 72 批）：语义/文案同同步版，git 走进程组杀树 + 超时。 */
export async function dropForeignBranchAsync(home: string, taskId: string, by = "owner", note?: string): Promise<ForeignBranch> {
  const release = claimBranchDecision(home, taskId);
  try {
    const { store, rec } = loadOpenBranch(home, taskId, "丢弃");
    await removeWorktreeAndBranchAsync(rec.workdir, rec.worktree, rec.branch);
    return finalizeDrop(home, store, rec, taskId, by, note);
  } finally {
    release();
  }
}
