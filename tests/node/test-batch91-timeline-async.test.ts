// tests/node/test-batch91-timeline-async.test.ts — 第 91 批子任务 B 守卫。
//
// 90 批登记残余处置：
//   - timeline 补 exportTimelineMarkdownAsync 双生（与同步版共用
//     timelineExportPlan 正文/父目录判定核心，输出逐字一致），同步版
//     标 @deprecated 保留；
//   - cli 的 timeline/replay 切 buildTimelineAsync，--out 切
//     exportTimelineMarkdownAsync；
//   - regression 补 handleRegressionAsync（precipitate 切
//     buildTimelineAsync，其余子命令与沉淀尾段共用核心），同步版标
//     @deprecated 保留，cli 分发切 Async 面。
//   - 残余：回归账本读写（load/add/remove/status）无 async 双生，
//     handleRegressionAsync 内仍同步小段；本批只切 buildTimeline。
import { test, expect } from "bun:test";
import {
  chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunStore } from "../../src/runs.ts";
import {
  exportTimelineMarkdown, exportTimelineMarkdownAsync,
} from "../../src/timeline.ts";
import {
  handleRegression, handleRegressionAsync, loadRegressionStore,
} from "../../src/regression.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const count = (s: string, name: string) =>
  s.match(new RegExp(`\\b${name}\\(`, "g"))?.length ?? 0;

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** 种子运行：一次工具失败（沉淀/导出都用得上）。 */
function seedFailedRun(home: string): { store: RunStore; runId: string } {
  const store = new RunStore(join(home, "runs"));
  const state = store.create("时间线任务", "sess-1", home, "auto", 10);
  store.appendEvent(state.run_id, "turn", { turn: 1 });
  store.appendEvent(state.run_id, "llm_span", {
    model: "m", ok: true, duration_ms: 5,
    prompt_tokens: 1, completion_tokens: 2, total_tokens: 3,
  });
  store.appendEvent(state.run_id, "tool_start", { id: "c1", name: "read_file", args_hash: "a" });
  store.appendEvent(state.run_id, "tool_result", { id: "c1", name: "read_file", ok: false, args_hash: "a" });
  return { store, runId: state.run_id };
}

async function capture(
  fn: () => number | Promise<number>,
): Promise<{ code: number; out: string; err: string }> {
  const origOut = process.stdout.write;
  const origErr = process.stderr.write;
  let out = "";
  let err = "";
  process.stdout.write = ((chunk: unknown) => { out += String(chunk); return true; }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown) => { err += String(chunk); return true; }) as typeof process.stderr.write;
  try {
    return { code: await fn(), out, err };
  } finally {
    process.stdout.write = origOut;
    process.stderr.write = origErr;
  }
}

// ---- exportTimelineMarkdown Async 双生 ----

test("batch91: exportTimelineMarkdownAsync 与同步版逐字等价（嵌套目录/权限/覆盖）", async () => {
  const home = tmpHome("nyra-b91-export-");
  const { store, runId } = seedFailedRun(home);
  // 坏行：两版都跳过，正文仍一致。
  const eventsPath = join(home, "runs", runId, "events.jsonl");
  writeFileSync(eventsPath, readFileSync(eventsPath, "utf-8") + "{bad\n", "utf-8");

  const syncPath = join(home, "sync", "nested", "report.md");
  const asyncPath = join(home, "async", "nested", "report.md");
  expect(exportTimelineMarkdown(store, runId, syncPath)).toBe(syncPath);
  expect(await exportTimelineMarkdownAsync(store, runId, asyncPath)).toBe(asyncPath);
  const syncMd = readFileSync(syncPath, "utf-8");
  expect(readFileSync(asyncPath, "utf-8")).toBe(syncMd);
  expect(syncMd).toContain(`# 运行时间线 ${runId}`);
  expect(syncMd).toContain("read_file");
  expect(syncMd).toContain("失败");
  if (process.platform !== "win32") {
    expect(statSync(syncPath).mode & 0o777).toBe(0o600);
    expect(statSync(asyncPath).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, "async", "nested")).mode & 0o777).toBe(0o700);
  }

  // 覆盖已存在的宽权限文件：两版都收回 0600、正文不变。
  for (const p of [syncPath, asyncPath]) {
    writeFileSync(p, "旧内容", "utf-8");
    if (process.platform !== "win32") chmodSync(p, 0o644);
  }
  exportTimelineMarkdown(store, runId, syncPath);
  await exportTimelineMarkdownAsync(store, runId, asyncPath);
  expect(readFileSync(asyncPath, "utf-8")).toBe(syncMd);
  expect(readFileSync(syncPath, "utf-8")).toBe(syncMd);
  if (process.platform !== "win32") {
    expect(statSync(asyncPath).mode & 0o777).toBe(0o600);
  }
});

test("batch91: exportTimelineMarkdownAsync 缺事件等价、未知运行拒绝且不落文件", async () => {
  const home = tmpHome("nyra-b91-export-missing-");
  const store = new RunStore(join(home, "runs"));
  const state = store.create("无事件", "sess-1", home, "auto", 10);
  rmSync(join(home, "runs", state.run_id, "events.jsonl"), { force: true });
  const syncPath = join(home, "sync.md");
  const asyncPath = join(home, "async.md");
  exportTimelineMarkdown(store, state.run_id, syncPath);
  await exportTimelineMarkdownAsync(store, state.run_id, asyncPath);
  expect(readFileSync(asyncPath, "utf-8")).toBe(readFileSync(syncPath, "utf-8"));

  const unknown = "20261120-000000-abcdef";
  expect(() => exportTimelineMarkdown(store, unknown, join(home, "x.md"))).toThrow();
  await expect(exportTimelineMarkdownAsync(store, unknown, join(home, "y.md"))).rejects.toThrow();
  expect(existsSync(join(home, "x.md"))).toBe(false);
  expect(existsSync(join(home, "y.md"))).toBe(false);
});

// ---- regression Async 双生 ----

test("batch91: handleRegressionAsync precipitate 与同步版等价（沉淀/去重）", async () => {
  const homeSync = tmpHome("nyra-b91-reg-sync-");
  const homeAsync = tmpHome("nyra-b91-reg-async-");
  const syncRun = seedFailedRun(homeSync).runId;
  const asyncRun = seedFailedRun(homeAsync).runId;

  const syncFirst = await capture(() =>
    handleRegression(["precipitate", "--run", syncRun], homeSync));
  const asyncFirst = await capture(() =>
    handleRegressionAsync(["precipitate", "--run", asyncRun], homeAsync));
  expect(asyncFirst.code).toBe(0);
  expect(syncFirst.code).toBe(0);
  expect(asyncFirst.out.replaceAll(asyncRun, "<run>"))
    .toBe(syncFirst.out.replaceAll(syncRun, "<run>"));
  expect(asyncFirst.out).toContain("新增 1 条");
  const shape = (home: string) => loadRegressionStore(home).cases
    .map((c) => ({ kind: c.kind, title: c.title, detail: c.detail, status: c.status }));
  expect(shape(homeAsync)).toEqual(shape(homeSync));
  expect(shape(homeAsync)[0]?.kind).toBe("tool-failed");

  // 再沉淀：两版都新增 0、跳过 1。
  const syncSecond = await capture(() =>
    handleRegression(["precipitate", "--run", syncRun], homeSync));
  const asyncSecond = await capture(() =>
    handleRegressionAsync(["precipitate", "--run", asyncRun], homeAsync));
  expect(asyncSecond.code).toBe(0);
  expect(asyncSecond.out.replaceAll(asyncRun, "<run>"))
    .toBe(syncSecond.out.replaceAll(syncRun, "<run>"));
  expect(asyncSecond.out).toContain("新增 0 条，跳过 1 条");
});

test("batch91: handleRegressionAsync 其余子命令与错误口径同旧版", async () => {
  const home = tmpHome("nyra-b91-reg-rest-");
  const { runId } = seedFailedRun(home);
  expect((await capture(() =>
    handleRegressionAsync(["precipitate", "--run", runId], home))).code).toBe(0);

  const list = await capture(() => handleRegressionAsync(["list"], home));
  expect(list.code).toBe(0);
  expect(list.out).toContain("tool-failed");
  const caseId = loadRegressionStore(home).cases[0]!.id;

  const status = await capture(() =>
    handleRegressionAsync(["status", caseId, "verified"], home));
  expect(status).toEqual({ code: 0, out: `用例 ${caseId} 状态已改为 verified。\n`, err: "" });
  const noYes = await capture(() => handleRegressionAsync(["remove", caseId], home));
  expect(noYes.code).toBe(2);
  expect(noYes.err).toContain("删除用例须加 --yes 确认");
  const removed = await capture(() =>
    handleRegressionAsync(["remove", caseId, "--yes"], home));
  expect(removed).toEqual({ code: 0, out: `已删除用例 ${caseId}。\n`, err: "" });
  expect((await capture(() => handleRegressionAsync(["list"], home))).out)
    .toContain("没有回归用例");

  // 错误口径：无动作/未知子命令/缺 --run/未知运行，退出码与文案不变。
  const noAction = await capture(() => handleRegressionAsync([], home));
  expect(noAction.code).toBe(2);
  expect(noAction.out).toContain("用法：nyra regression");
  const bogus = await capture(() => handleRegressionAsync(["bogus"], home));
  expect(bogus.code).toBe(2);
  expect(bogus.err).toContain("错误：未知子命令 regression bogus");
  const noRun = await capture(() => handleRegressionAsync(["precipitate"], home));
  expect(noRun).toEqual({ code: 2, out: "", err: "错误：precipitate 需要 --run <运行 ID>\n" });
  const unknown = await capture(() =>
    handleRegressionAsync(["precipitate", "--run", "no-such-run"], home));
  expect(unknown).toEqual({ code: 2, out: "", err: "找不到运行 no-such-run\n" });

  // 无失败步骤：退出码 0、不建账本文件口径同同步版（已有账本时只看文案）。
  const home2 = tmpHome("nyra-b91-reg-nofail-");
  const store2 = new RunStore(join(home2, "runs"));
  const clean = store2.create("干净运行", "sess-1", home2, "auto", 10);
  const noFail = await capture(() =>
    handleRegressionAsync(["precipitate", "--run", clean.run_id], home2));
  expect(noFail).toEqual({
    code: 0,
    out: `运行 ${clean.run_id} 没有失败步骤，无用例可沉淀。\n`,
    err: "",
  });
});

// ---- cli 端到端（timeline/replay/regression 分发切 async） ----

test("batch91: cli timeline/replay/--out/regression 走 async 面端到端", () => {
  const home = tmpHome("nyra-b91-cli-");
  const { runId } = seedFailedRun(home);
  const runCli = (args: string[]) => spawnSync("bun", ["run", "src/cli.ts", ...args], {
    cwd: root,
    encoding: "utf-8",
    env: { ...process.env, HOME: home, NYRA_HOME: home, NYRA_LANG: "zh" },
  });

  const timeline = runCli(["timeline", runId]);
  expect(timeline.status).toBe(0);
  expect(timeline.stdout).toContain(runId);
  const json = runCli(["timeline", runId, "--json"]);
  expect(json.status).toBe(0);
  expect(JSON.parse(json.stdout).runId).toBe(runId);

  const outPath = join(home, "exports", "timeline.md");
  const exported = runCli(["timeline", runId, "--out", outPath]);
  expect(exported.status).toBe(0);
  expect(exported.stdout).toContain(`已导出时间线到 ${outPath}`);
  expect(readFileSync(outPath, "utf-8")).toContain(`# 运行时间线 ${runId}`);
  if (process.platform !== "win32") {
    expect(statSync(outPath).mode & 0o777).toBe(0o600);
  }

  const replay = runCli(["replay", runId]);
  expect(replay.status).toBe(0);
  expect(replay.stdout).toContain("回放结束");

  const unknown = runCli(["timeline", "no-such-run"]);
  expect(unknown.status).toBe(2);
  expect(unknown.stderr).toContain("找不到运行 no-such-run");

  const prec = runCli(["regression", "precipitate", "--run", runId]);
  expect(prec.status).toBe(0);
  expect(prec.stdout).toContain("新增 1 条");
  // 多个 CLI 子进程串行，构造性耗时，显式 30 秒（先例 test-regression-cases）。
}, 30000);

// ---- 静态守卫 ----

test("batch91: 静态守卫——双生存在、同步标 deprecated、cli/regression 同步调用清零", () => {
  const timeline = read("src/timeline.ts");
  expect(timeline).toContain("export function exportTimelineMarkdown(");
  expect(timeline).toContain("export async function exportTimelineMarkdownAsync(");
  expect(timeline.match(/@deprecated 第 91 批登记/g)).toHaveLength(1);
  // 共用核心：定义 + 同步/async 各一处调用。
  expect(count(timeline, "timelineExportPlan")).toBe(3);
  const exportAsync = timeline.slice(
    timeline.indexOf("export async function exportTimelineMarkdownAsync("));
  expect(exportAsync).toContain("await buildTimelineAsync(");
  expect(exportAsync).toContain("await writeFileAsync(");
  expect(count(exportAsync, "buildTimeline")).toBe(0);
  expect(count(exportAsync, "writeFileSync")).toBe(0);
  expect(count(exportAsync, "mkdirSync")).toBe(0);

  const cli = read("src/cli.ts");
  expect(cli).toContain("async function handleTimeline(");
  expect(cli).toContain("async function handleReplay(");
  expect(count(cli, "buildTimeline")).toBe(0);
  expect(count(cli, "exportTimelineMarkdown")).toBe(0);
  expect(cli.match(/await buildTimelineAsync\(/g)).toHaveLength(2);
  expect(cli.match(/await exportTimelineMarkdownAsync\(/g)).toHaveLength(1);
  expect(cli).toContain("handleRegressionAsync");
  expect(count(cli, "handleRegression")).toBe(0);

  const regression = read("src/regression.ts");
  expect(regression).toContain("export function handleRegression(");
  expect(regression).toContain("export async function handleRegressionAsync(");
  expect(regression.match(/@deprecated 第 91 批登记/g)).toHaveLength(1);
  // 同步 buildTimeline 只剩同步 handler 内一处。
  expect(count(regression, "buildTimeline")).toBe(1);
  const regressionAsync = regression.slice(
    regression.indexOf("export async function handleRegressionAsync("));
  expect(regressionAsync).toContain("await buildTimelineAsync(");
  expect(count(regressionAsync, "buildTimeline")).toBe(0);
  // 账本同步小段已于第 92 批切走（Async 双生，守卫见 batch92）。
  expect(regression).not.toContain("回归账本读写仍同步小段");
  expect(regression).toContain("export async function loadRegressionStoreAsync(");

  // 新改文件用户可见文字不含旧名子串（timeline/cli 既有标识符与旧名
  // 提示非本批引入，不整文件钉；regression 整文件钉）。
  expect(regression.toLowerCase()).not.toContain("angel");
});
