// src/gitWorkflow.ts — 第 127 批：Git 工作流闭环的本地可验证部分。
// 已有：委派/外来任务 worktree 隔离（agent/foreignBranch）、具名
// 分支 nyra/foreign/<task>、机主批后 merge。缺口：合并前冲突预检
// （此前直接 merge、冲突再 --abort）、结构化 diff 摘要、PR 草稿。
// 本模块只做本地 git 只读检查与草稿生成，不推送、不开真 PR
// （GitHub 真闭环须机主账号与授权，登记残余，不假装已通）。
import { spawn, spawnSync } from "node:child_process";
import { killProcessTreeEscalating, registerTrackedProcessTree, treeSpawnOptions } from "./procTree.ts";

export class GitWorkflowError extends Error {
  constructor(message: string) { super(message); this.name = "GitWorkflowError"; }
}

const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const TIMEOUT_MS = 60_000;
const MAX_OUTPUT = 1024 * 1024;

/** 任务分支名：nyra/task/<id>（外来任务沿用 nyra/foreign/<id>）。 */
export function taskBranchName(taskId: string, kind: "task" | "foreign" = "task"): string {
  if (!TASK_ID_RE.test(taskId ?? "")) throw new GitWorkflowError(`任务 id 不合规：${taskId}`);
  return `nyra/${kind}/${taskId}`;
}

function assertRef(ref: string, label: string): void {
  // ref 进 git argv：拒空白/..//开头-，不靠 git 自己报错（同 49 批口径）。
  if (!REF_RE.test(ref ?? "") || ref.includes("..") || ref.endsWith("/") || ref.endsWith(".lock")) {
    throw new GitWorkflowError(`${label}不合规：${ref}`);
  }
}

interface GitResult { status: number | null; stdout: string; stderr: string }

function runSync(args: string[], cwd: string): GitResult {
  const r = spawnSync("git", args, { cwd, encoding: "utf-8", windowsHide: true, timeout: TIMEOUT_MS });
  return { status: r.status, stdout: typeof r.stdout === "string" ? r.stdout : "", stderr: typeof r.stderr === "string" ? r.stderr : "" };
}

function runAsync(args: string[], cwd: string): Promise<GitResult> {
  return new Promise((resolvePromise) => {
    let child: ReturnType<typeof spawn>;
    try { child = spawn("git", args, { cwd, windowsHide: true, ...treeSpawnOptions() }); }
    catch { resolvePromise({ status: null, stdout: "", stderr: "" }); return; }
    registerTrackedProcessTree(child, "git-workflow");
    const out: Buffer[] = []; const err: Buffer[] = [];
    let outBytes = 0; let errBytes = 0; let settled = false; let timedOut = false;
    const finish = (status: number | null): void => {
      if (settled) return; settled = true; clearTimeout(timer);
      resolvePromise({ status: timedOut ? null : status, stdout: Buffer.concat(out).toString("utf-8"), stderr: Buffer.concat(err).toString("utf-8") });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      if (typeof child.pid === "number") killProcessTreeEscalating(child.pid, 1000);
      else killProcessTreeEscalating(child, 1000);
      setTimeout(() => finish(null), 2000);
    }, TIMEOUT_MS);
    const onData = (chunks: Buffer[], isErr: boolean) => (chunk: Buffer): void => {
      const prev = isErr ? errBytes : outBytes;
      if (isErr) errBytes += chunk.length; else outBytes += chunk.length;
      if (prev < MAX_OUTPUT) chunks.push(chunk.subarray(0, MAX_OUTPUT - prev));
    };
    child.stdout?.on("data", onData(out, false));
    child.stderr?.on("data", onData(err, true));
    child.stdin?.on("error", () => { /* EPIPE 不算失败 */ });
    child.stdin?.end();
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code));
  });
}

export interface MergeCheck {
  /** true=可干净合入；false=有冲突或检查失败（detail 说明）。 */
  clean: boolean;
  conflictedFiles: string[];
  detail: string;
}

/** 解析 git merge-tree --write-tree --name-only 输出（纯函数，守卫直测）。 */
export function parseMergeTree(status: number | null, stdout: string, stderr: string): MergeCheck {
  if (status === 0) return { clean: true, conflictedFiles: [], detail: "可干净合入" };
  if (status === 1) {
    // 格式：<tree-oid>\n<冲突文件...>\n\n<冲突说明...>
    const lines = stdout.split("\n");
    const files: string[] = [];
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i] ?? "";
      if (!line.trim()) break;
      files.push(line.trim());
    }
    return { clean: false, conflictedFiles: files, detail: files.length ? `冲突文件 ${files.length} 个` : "存在合并冲突" };
  }
  return { clean: false, conflictedFiles: [], detail: `冲突预检失败：${`${stdout}${stderr}`.trim().slice(0, 300) || "git 不可用或引用不存在"}` };
}

function mergeTreeArgs(base: string, head: string): string[] {
  assertRef(base, "基准引用"); assertRef(head, "待合引用");
  return ["merge-tree", "--write-tree", "--name-only", "--", base, head];
}

/** 合并前冲突预检（只读：merge-tree 不动工作区/index/分支）。 */
export function checkMergeConflicts(workdir: string, base: string, head: string): MergeCheck {
  const r = runSync(mergeTreeArgs(base, head), workdir);
  return parseMergeTree(r.status, r.stdout, r.stderr);
}
export async function checkMergeConflictsAsync(workdir: string, base: string, head: string): Promise<MergeCheck> {
  const r = await runAsync(mergeTreeArgs(base, head), workdir);
  return parseMergeTree(r.status, r.stdout, r.stderr);
}

export interface DiffSummary {
  commits: string[];
  files: { path: string; insertions: number | null; deletions: number | null }[];
  totalInsertions: number;
  totalDeletions: number;
  binaryFiles: number;
}

/** 解析 git diff --numstat 输出（纯函数；二进制文件记 null）。 */
export function parseNumstat(text: string): DiffSummary["files"] {
  const files: DiffSummary["files"] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const [add, del, ...rest] = line.split("\t");
    const path = rest.join("\t");
    if (!path) continue;
    files.push({
      path,
      insertions: add === "-" ? null : Number.parseInt(add ?? "", 10) || 0,
      deletions: del === "-" ? null : Number.parseInt(del ?? "", 10) || 0,
    });
  }
  return files;
}

function buildSummary(commits: string, numstat: string): DiffSummary {
  const files = parseNumstat(numstat);
  return {
    commits: commits.split("\n").map((l) => l.trim()).filter(Boolean),
    files,
    totalInsertions: files.reduce((s, f) => s + (f.insertions ?? 0), 0),
    totalDeletions: files.reduce((s, f) => s + (f.deletions ?? 0), 0),
    binaryFiles: files.filter((f) => f.insertions === null).length,
  };
}

function diffArgs(base: string, head: string): { log: string[]; numstat: string[] } {
  assertRef(base, "基准引用"); assertRef(head, "待合引用");
  const range = `${base}...${head}`;
  return {
    log: ["log", "--oneline", "--no-decorate", range],
    numstat: ["diff", "--numstat", range],
  };
}

/** 结构化 diff 摘要：提交列表 + 文件增删行（base...head 三点口径）。 */
export function diffSummary(workdir: string, base: string, head: string): DiffSummary {
  const a = diffArgs(base, head);
  const log = runSync(a.log, workdir);
  const num = runSync(a.numstat, workdir);
  if (log.status !== 0 || num.status !== 0) {
    throw new GitWorkflowError(`diff 摘要失败：${`${log.stderr}${num.stderr}`.trim().slice(0, 300)}`);
  }
  return buildSummary(log.stdout, num.stdout);
}
export async function diffSummaryAsync(workdir: string, base: string, head: string): Promise<DiffSummary> {
  const a = diffArgs(base, head);
  const log = await runAsync(a.log, workdir);
  const num = await runAsync(a.numstat, workdir);
  if (log.status !== 0 || num.status !== 0) {
    throw new GitWorkflowError(`diff 摘要失败：${`${log.stderr}${num.stderr}`.trim().slice(0, 300)}`);
  }
  return buildSummary(log.stdout, num.stdout);
}

/**
 * PR 草稿（Markdown）：只生成文本，不推送、不开真 PR。冲突未解时
 * 草稿明示不可合入，不假装可发。
 */
export function buildPrDraft(opts: {
  title: string;
  task: string;
  branch: string;
  base: string;
  summary: DiffSummary;
  merge: MergeCheck;
  tests?: string;
}): string {
  const s = opts.summary;
  const lines = [
    `# ${opts.title}`,
    "",
    `任务：${opts.task}`,
    `分支：${opts.branch} → ${opts.base}`,
    opts.merge.clean ? "合并预检：可干净合入" : `合并预检：不可合入（${opts.merge.detail}）`,
    "",
    "## 提交",
    ...(s.commits.length ? s.commits.map((c) => `- ${c}`) : ["- （无提交）"]),
    "",
    `## 改动（${s.files.length} 文件，+${s.totalInsertions} / -${s.totalDeletions}${s.binaryFiles ? `，二进制 ${s.binaryFiles}` : ""}）`,
    ...s.files.map((f) => `- ${f.path}（${f.insertions === null ? "二进制" : `+${f.insertions} / -${f.deletions}`}）`),
    "",
    "## 验证",
    opts.tests?.trim() || "（未填写：合入前补测试结果）",
    "",
    "（草稿：未推送、未创建 PR，须机主确认后走 GitHub 通道。）",
  ];
  if (!opts.merge.clean && opts.merge.conflictedFiles.length) {
    lines.splice(5, 0, `冲突文件：${opts.merge.conflictedFiles.join("、")}`);
  }
  return lines.join("\n");
}
