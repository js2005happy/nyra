// tests/node/test-batch90-botscreen-async.test.ts — 第 90 批子任务 B 守卫。
//
// 89 批登记残余（botScreen 时间线与接管账本/kanban 同步小段）处置：
//   - takeoverLedger 补 Async 双生（共用解码核，文案/损坏备份逐字一致），
//     同步版标 @deprecated；接管/交还查-改-写整段进 .takeover-ledger.lock
//     （同步/async 同一把，拿不到锁超时 fail-closed）。
//   - kanban 全面补 Async 双生（共用解码/校验/变更核心），同步版标
//     @deprecated；变更临界区进 .kanban-ledger.lock（同步/async 同一把）。
//   - timeline 补 buildTimelineAsync（共用组装核），botScreen 活动列表
//     时间线段与 screenStatus 接管账本读切 async，整链无同步小段；
//     botTakeover async 整链切任务板/接管账本 Async 面。
//   - 残余：外部生产 async 调用方（agent/fanout/goal/heartbeat/
//     reconciler/resume/roster/costCaps/governance/cli 的 kanban 调用、
//     cli/regression 的 buildTimeline）不在本批所有权内，待切；
//     handleKanbanAsync 的 tick dispatch（tasks.addTask）与 sweep
//     listTasks 无 async 原语，仍同步小段；exportTimelineMarkdown
//     无 async 双生。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunStore } from "../../src/runs.ts";
import { defaultSoul, saveSoul } from "../../src/soul.ts";
import { createComputer } from "../../src/bot/computer.ts";
import {
  completeKanbanTaskAsync, createKanbanTask, createKanbanTaskAsync,
  decideKanbanReviewAsync, failKanbanTaskAsync, getKanbanTask,
  getKanbanTaskAsync, handleKanbanAsync, kanbanPath, kanbanTickAsync,
  listKanbanTasksAsync, loadKanbanStore, loadKanbanStoreAsync,
  pauseKanbanTaskAsync, removeKanbanTaskAsync, requestKanbanReviewAsync,
  resetKanbanTaskAsync, resumeKanbanTaskAsync, saveKanbanStoreAsync,
  startKanbanTaskAsync, sweepStaleWorkingAsync, verifyKanbanTaskAsync,
  blockKanbanTaskAsync,
} from "../../src/kanban.ts";
import {
  getActiveTakeover, getActiveTakeoverAsync, getActiveTakeoverForAgentAsync,
  listTakeovers, listTakeoversAsync, loadTakeoverLedger,
  loadTakeoverLedgerAsync, saveTakeoverLedger, saveTakeoverLedgerAsync,
  takeoverLedgerPath, type TakeoverRecord,
} from "../../src/takeoverLedger.ts";
import { buildTimeline, buildTimelineAsync } from "../../src/timeline.ts";
import { listScreenActivity, listScreenActivityAsync, screenStatus, screenStatusAsync } from "../../src/botScreen.ts";
import {
  handoverComputerAsync, takeoverComputer, takeoverComputerAsync,
  takeoverStatus, takeoverStatusAsync,
} from "../../src/botTakeover.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const count = (s: string, name: string) =>
  s.match(new RegExp(`\\b${name}\\(`, "g"))?.length ?? 0;

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function setupComputer(home: string): string {
  saveSoul(home, defaultSoul("nyra"));
  return createComputer(home, { agent: "nyra" }).id;
}

function takeoverRecord(id: string, computerId: string): TakeoverRecord {
  return {
    id, computerId, agent: "nyra", takenBy: "owner", reason: "测试",
    at: "2026-01-01T00:00:00.000Z", status: "active", pausedTaskIds: [],
    handedBackAt: null, handedBackBy: null, did: null, resumeFrom: null,
    resumedTaskIds: [],
  };
}

// ---- takeoverLedger Async 双生 ----

test("batch90: 接管账本 Async 双生与同步版等价（空/写入/查询）", async () => {
  const home = tmpHome("nyra-b90-tk-");
  expect(await loadTakeoverLedgerAsync(home)).toEqual(loadTakeoverLedger(home));
  expect(await getActiveTakeoverAsync(home, "c1")).toBeNull();
  const ledger = { version: 1 as const, takeovers: [takeoverRecord("tk_1", "c1")] };
  await saveTakeoverLedgerAsync(home, ledger);
  expect(loadTakeoverLedger(home)).toEqual(ledger);
  expect(await loadTakeoverLedgerAsync(home)).toEqual(ledger);
  expect((await getActiveTakeoverAsync(home, "c1"))?.id).toBe("tk_1");
  expect(getActiveTakeover(home, "c1")?.id).toBe("tk_1");
  expect((await getActiveTakeoverForAgentAsync(home, "nyra"))?.id).toBe("tk_1");
  expect(await listTakeoversAsync(home, "c1")).toEqual(listTakeovers(home, "c1"));
  expect(await listTakeoversAsync(home, "nope")).toEqual([]);
  if (process.platform !== "win32") {
    expect(statSync(takeoverLedgerPath(home)).mode & 0o777).toBe(0o600);
  }
  // 同步写、async 读回一致。
  saveTakeoverLedger(home, { version: 1, takeovers: [] });
  expect(await loadTakeoverLedgerAsync(home)).toEqual({ version: 1, takeovers: [] });
});

test("batch90: 接管账本损坏先备份再抛、结构不对不备份（async 与同步同文案）", async () => {
  for (const mode of ["sync", "async"] as const) {
    const home = tmpHome("nyra-b90-tk-corrupt-");
    writeFileSync(takeoverLedgerPath(home), "{not json", "utf-8");
    const load = mode === "sync"
      ? () => loadTakeoverLedger(home)
      : () => loadTakeoverLedgerAsync(home);
    await expect((async () => load())()).rejects.toThrow(/takeovers\.json 已损坏，已备份到 .*\.corrupt-\d+-\d+-[a-z0-9]+，请检查后再试：/);
    expect(existsSync(takeoverLedgerPath(home))).toBe(false);
    expect(readdirSync(home).some((f) => f.startsWith("takeovers.json.corrupt-"))).toBe(true);

    const home2 = tmpHome("nyra-b90-tk-shape-");
    writeFileSync(takeoverLedgerPath(home2), JSON.stringify({ version: 1 }), "utf-8");
    const load2 = mode === "sync"
      ? () => loadTakeoverLedger(home2)
      : () => loadTakeoverLedgerAsync(home2);
    await expect((async () => load2())()).rejects.toThrow("takeovers.json 结构不对（须含 takeovers 列表）");
    expect(existsSync(takeoverLedgerPath(home2))).toBe(true);
    expect(readdirSync(home2).some((f) => f.includes(".corrupt-"))).toBe(false);
  }
});

// ---- kanban Async 双生 ----

test("batch90: kanban Async 全生命周期与同步口径一致", async () => {
  const home = tmpHome("nyra-b90-kb-");
  const task = await createKanbanTaskAsync(home, { title: "异步任务", agent: "nyra" });
  expect(task.status).toBe("queued");
  expect((await getKanbanTaskAsync(home, task.id)).title).toBe("异步任务");
  expect(getKanbanTask(home, task.id).status).toBe("queued");
  expect((await listKanbanTasksAsync(home, { status: "queued" })).map((t) => t.id)).toEqual([task.id]);

  await startKanbanTaskAsync(home, task.id);
  await expect(completeKanbanTaskAsync(home, task.id)).rejects.toThrow("完成前须附通过的验证证据");
  await requestKanbanReviewAsync(home, task.id, "reviewer", "看看");
  expect((await getKanbanTaskAsync(home, task.id)).status).toBe("review");
  await decideKanbanReviewAsync(home, task.id, "reject", "再改");
  expect((await getKanbanTaskAsync(home, task.id)).status).toBe("queued");
  await startKanbanTaskAsync(home, task.id);
  await verifyKanbanTaskAsync(home, task.id, { method: "bun test", summary: "全绿", passed: true });
  await completeKanbanTaskAsync(home, task.id);
  expect((await getKanbanTaskAsync(home, task.id)).status).toBe("done");

  // fail 熔断 → reset；pause/resume 不动 attempts；block 直接熔断。
  const t2 = await createKanbanTaskAsync(home, { title: "熔断", maxAttempts: 1 });
  await startKanbanTaskAsync(home, t2.id);
  expect((await failKanbanTaskAsync(home, t2.id, "炸了")).status).toBe("blocked");
  expect((await resetKanbanTaskAsync(home, t2.id)).status).toBe("queued");
  await startKanbanTaskAsync(home, t2.id);
  const paused = await pauseKanbanTaskAsync(home, t2.id, "分层成本上限已超");
  expect(paused.status).toBe("paused");
  expect(paused.attempts).toBe(0);
  expect((await resumeKanbanTaskAsync(home, t2.id)).status).toBe("queued");
  await startKanbanTaskAsync(home, t2.id);
  expect((await blockKanbanTaskAsync(home, t2.id, "看门狗停下")).status).toBe("blocked");
  expect(await removeKanbanTaskAsync(home, t2.id)).toBe(true);
  expect(await removeKanbanTaskAsync(home, t2.id)).toBe(false);
  await expect(getKanbanTaskAsync(home, t2.id)).rejects.toThrow(`找不到任务板任务 ${t2.id}`);

  // 校验文案与同步版逐字一致。
  await expect(createKanbanTaskAsync(home, { title: "  " })).rejects.toThrow("任务标题不能为空");
  await expect(createKanbanTaskAsync(home, { title: "x", agent: "Bad" }))
    .rejects.toThrow("agent 必须是小写字母开头的 agent id（小写字母/数字/_/-，最长 32 字）");
  expect(() => createKanbanTask(home, { title: "" })).toThrow("任务标题不能为空");
});

test("batch90: kanban 账本损坏备份/符号链接拒绝（async 与同步同文案）", async () => {
  const home = tmpHome("nyra-b90-kb-corrupt-");
  writeFileSync(kanbanPath(home), "{bad", "utf-8");
  await expect(loadKanbanStoreAsync(home)).rejects.toThrow("任务板账本损坏，已备份，请检查后恢复");
  expect(readdirSync(home).some((f) => f.startsWith("kanban.json.corrupt-"))).toBe(true);
  writeFileSync(kanbanPath(home), JSON.stringify({ version: 2, tasks: [], history: [] }), "utf-8");
  await expect(loadKanbanStoreAsync(home)).rejects.toThrow("任务板账本格式无效，已备份");
  expect(() => loadKanbanStore(home)).toThrow("任务板账本格式无效，已备份");

  const home2 = tmpHome("nyra-b90-kb-link-");
  const target = join(home2, "elsewhere.json");
  writeFileSync(target, JSON.stringify({ version: 1, tasks: [], history: [] }), "utf-8");
  symlinkSync(target, kanbanPath(home2));
  await expect(loadKanbanStoreAsync(home2)).rejects.toThrow("任务板账本不能是符号链接");
  await expect(saveKanbanStoreAsync(home2, { version: 1, tasks: [], history: [] }))
    .rejects.toThrow("任务板账本不能是符号链接");

  // saveAsync 原子落盘、同步读回一致、0600。
  const home3 = tmpHome("nyra-b90-kb-save-");
  await saveKanbanStoreAsync(home3, { version: 1, tasks: [], history: [] });
  expect(loadKanbanStore(home3)).toEqual({ version: 1, tasks: [], history: [] });
  if (process.platform !== "win32") {
    expect(statSync(kanbanPath(home3)).mode & 0o777).toBe(0o600);
  }
});

test("batch90: kanban tick/sweep Async 双生（接管守卫/派发失败/成本暂停）", async () => {
  const home = tmpHome("nyra-b90-kb-tick-");
  expect(await kanbanTickAsync(home, { dispatch: async () => null }))
    .toEqual({ claimed: 0, dispatched: 0, runId: null, skipped: "队列为空" });
  const t1 = await createKanbanTaskAsync(home, { title: "派发", agent: "nyra" });
  const report = await kanbanTickAsync(home, { dispatch: async () => "20260101-000000-abcdef" });
  expect(report).toEqual({ claimed: 1, dispatched: 1, runId: "20260101-000000-abcdef", skipped: null });
  expect((await getKanbanTaskAsync(home, t1.id)).runId).toBe("20260101-000000-abcdef");

  // sweep：终态失败走 fail，成本上限走 pause。
  const swept = await sweepStaleWorkingAsync(
    home,
    async () => "failed",
    async () => "分层成本上限已超：本月预算",
  );
  expect(swept).toEqual({ swept: 1, failed: [t1.id] });
  expect((await getKanbanTaskAsync(home, t1.id)).status).toBe("paused");

  // 接管期间 tick 跳过、start 拒绝（async 守卫读 async 账本面）。
  const home2 = tmpHome("nyra-b90-kb-guard-");
  const computerId = setupComputer(home2);
  await saveTakeoverLedgerAsync(home2, { version: 1, takeovers: [takeoverRecord("tk_9", computerId)] });
  const t2 = await createKanbanTaskAsync(home2, { title: "被接管挡住", agent: "nyra" });
  await expect(startKanbanTaskAsync(home2, t2.id))
    .rejects.toThrow("Bot 已暂停（接管中），先交还再启动任务：nyra 的电脑正被人接管");
  const tick = await kanbanTickAsync(home2, { dispatch: async () => "x" });
  expect(tick.claimed).toBe(0);
  expect(tick.skipped).toContain("Bot 已暂停（接管中），跳过派发");
});

test("batch90: kanban 并发 async 建任务不丢（目录锁串行化）", async () => {
  const home = tmpHome("nyra-b90-kb-conc-");
  const created = await Promise.all(
    Array.from({ length: 8 }, (_, i) => createKanbanTaskAsync(home, { title: `并发 ${i}` })),
  );
  expect(new Set(created.map((t) => t.id)).size).toBe(8);
  expect((await listKanbanTasksAsync(home)).length).toBe(8);
  expect(existsSync(join(home, ".kanban-ledger.lock"))).toBe(false);
}, 90_000); // 同 batch92 锁并发：Windows 慢盘防单测 30s 上限

test("batch90: kanban stale 锁自动回收（死 pid owner）", async () => {
  const home = tmpHome("nyra-b90-kb-stale-");
  const lockDir = join(home, ".kanban-ledger.lock");
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(join(lockDir, "owner.json"), JSON.stringify({ pid: 99999999, createdAt: Date.now(), token: "dead" }), "utf-8");
  const task = await createKanbanTaskAsync(home, { title: "回收后" });
  expect(task.status).toBe("queued");
  expect(existsSync(lockDir)).toBe(false);
});

test("batch90: handleKanbanAsync 端到端（create/list/start/done 守卫）", async () => {
  const home = tmpHome("nyra-b90-kb-cli-");
  expect(await handleKanbanAsync(["create", "CLI 异步任务"], home)).toBe(0);
  const tasks = await listKanbanTasksAsync(home);
  expect(tasks.length).toBe(1);
  expect(await handleKanbanAsync(["start", tasks[0]!.id], home)).toBe(0);
  expect((await getKanbanTaskAsync(home, tasks[0]!.id)).status).toBe("working");
  // 无验证证据 done 被拒，退出码 1。
  expect(await handleKanbanAsync(["done", tasks[0]!.id], home)).toBe(1);
  expect(await handleKanbanAsync(["bogus"], home)).toBe(2);
});

// ---- timeline Async 双生 ----

test("batch90: buildTimelineAsync 与同步版逐字等价（含坏行/缺事件）", async () => {
  const home = tmpHome("nyra-b90-tl-");
  const store = new RunStore(join(home, "runs"));
  const state = store.create("时间线任务", "sess-1", home, "auto", 10);
  store.appendEvent(state.run_id, "turn", { turn: 1 });
  store.appendEvent(state.run_id, "llm_span", { model: "m", ok: true, duration_ms: 5, prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 });
  store.appendEvent(state.run_id, "tool_start", { tool: "read" });
  store.appendEvent(state.run_id, "tool_result", { tool: "read", ok: false });
  // 坏行与无 type 行：两版都跳过。
  const eventsPath = join(home, "runs", state.run_id, "events.jsonl");
  writeFileSync(eventsPath, readFileSync(eventsPath, "utf-8") + "{bad\n{\"nope\":1}\n", "utf-8");
  const sync = buildTimeline(store, state.run_id);
  const asyncTl = await buildTimelineAsync(store, state.run_id);
  expect(asyncTl).toEqual(sync);
  expect(asyncTl.llmCalls).toBe(1);
  expect(asyncTl.toolErrors).toBe(1);

  // events.jsonl 缺失：调用数未知（null 口径经组装后与同步版一致）。
  const state2 = store.create("无事件", "sess-1", home, "auto", 10);
  const { rmSync } = await import("node:fs");
  rmSync(join(home, "runs", state2.run_id, "events.jsonl"), { force: true });
  expect(await buildTimelineAsync(store, state2.run_id)).toEqual(buildTimeline(store, state2.run_id));
});

// ---- botScreen / botTakeover 整链 async ----

test("batch90: botScreen 活动列表时间线段与状态接管读走 async、结果同同步版", async () => {
  const home = tmpHome("nyra-b90-screen-");
  const computerId = setupComputer(home);
  const store = new RunStore(join(home, "runs"));
  const state = store.create("看屏关联运行", "sess-1", home, "auto", 10);
  const syncActivity = listScreenActivity(home, computerId, "owner", { runId: state.run_id });
  const asyncActivity = await listScreenActivityAsync(home, computerId, "owner", { runId: state.run_id });
  expect(asyncActivity.next).toBe(syncActivity.next);
  expect(asyncActivity.nextSource).toBe("timeline");
  expect(asyncActivity.stage).toBe(syncActivity.stage);

  const record = await takeoverComputerAsync(home, computerId, "owner", { confirm: true, reason: "守卫" });
  const asyncStatus = await screenStatusAsync(home, computerId, "owner");
  expect(asyncStatus.takeover).toBe(record.id);
  expect(screenStatus(home, computerId, "owner").takeover).toBe(record.id);
  const asyncTakeoverStatus = await takeoverStatusAsync(home, computerId, "owner");
  expect(asyncTakeoverStatus.active?.id).toBe(record.id);
  expect(takeoverStatus(home, computerId, "owner").active?.id).toBe(record.id);
  await handoverComputerAsync(home, computerId, "owner", { did: "done" });
  expect((await screenStatusAsync(home, computerId, "owner")).takeover).toBeNull();
});

test("batch90: botTakeover async 接管暂停/交还恢复任务板", async () => {
  const home = tmpHome("nyra-b90-takeover-");
  const computerId = setupComputer(home);
  const task = await createKanbanTaskAsync(home, { title: "接管暂停我", agent: "nyra" });
  await startKanbanTaskAsync(home, task.id);
  const record = await takeoverComputerAsync(home, computerId, "owner", { confirm: true, reason: "手动" });
  expect(record.pausedTaskIds).toEqual([task.id]);
  expect((await getKanbanTaskAsync(home, task.id)).status).toBe("paused");
  const handed = await handoverComputerAsync(home, computerId, "owner", { did: "密码：hunter2", resumeFrom: "继续" });
  expect(handed.resumedTaskIds).toEqual([task.id]);
  expect(handed.redacted).toContain("password");
  expect(handed.record.did).not.toContain("hunter2");
  expect((await getKanbanTaskAsync(home, task.id)).status).toBe("queued");
  expect(existsSync(join(home, ".takeover-ledger.lock"))).toBe(false);
});

test("batch90: 并发 async 接管只有一场成功（接管账本锁串行化）", async () => {
  const home = tmpHome("nyra-b90-takeover-conc-");
  const computerId = setupComputer(home);
  const results = await Promise.allSettled([
    takeoverComputerAsync(home, computerId, "owner", { confirm: true, reason: "一" }),
    takeoverComputerAsync(home, computerId, "owner", { confirm: true, reason: "二" }),
  ]);
  expect(results.filter((r) => r.status === "fulfilled").length).toBe(1);
  const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
  expect(String(rejected.reason?.message ?? rejected.reason)).toContain("已经被 owner 接管了");
  expect((await listTakeoversAsync(home, computerId)).length).toBe(1);
  // 同步版在已有接管时同样拒绝（文案不变）。
  expect(() => takeoverComputer(home, computerId, "owner", { confirm: true }))
    .toThrow(/已经被 owner 接管了/);
});

// ---- 静态守卫 ----

test("batch90: 静态守卫——双生存在、同步标 deprecated、async 链无同步小段", () => {
  const ledger = read("src/takeoverLedger.ts");
  for (const name of ["loadTakeoverLedger", "saveTakeoverLedger", "getActiveTakeover",
    "getActiveTakeoverForAgent", "listTakeovers"]) {
    expect(ledger, name).toContain(`export function ${name}(`);
    expect(ledger, `${name}Async`).toContain(`export async function ${name}Async(`);
  }
  expect(ledger.match(/@deprecated 第 90 批登记/g)).toHaveLength(5);
  expect(ledger).toContain(".takeover-ledger.lock");
  // 叶子约束不破：第 94 批锁迁 leafLock 叶子，只许 import 它
  // 与第 110 批 held 别名键的 pathGuard（同为只引 node 内置）。
  expect(ledger).toContain('from "./leafLock.ts"');
  expect(ledger).toContain('from "./pathGuard.ts"');
  expect(ledger.replace('from "./leafLock.ts"', "")
    .replace('from "./pathGuard.ts"', "")).not.toMatch(/from "\.\//);

  const kanban = read("src/kanban.ts");
  for (const name of ["loadKanbanStore", "saveKanbanStore", "createKanbanTask",
    "getKanbanTask", "listKanbanTasks", "startKanbanTask", "failKanbanTask",
    "pauseKanbanTask", "resumeKanbanTask", "requestKanbanReview",
    "decideKanbanReview", "verifyKanbanTask", "completeKanbanTask",
    "resetKanbanTask", "blockKanbanTask", "removeKanbanTask",
    "kanbanTick", "sweepStaleWorking", "handleKanban"]) {
    expect(kanban, name).toContain(`export function ${name}(`);
    expect(kanban, `${name}Async`).toContain(`export async function ${name}Async(`);
  }
  expect(kanban.match(/@deprecated 第 90 批登记/g)).toHaveLength(19);
  expect(kanban).toContain(".kanban-ledger.lock");
  // async handler 内任务板同步调用清零（第 91 批 addTask/listTasks 亦切 async）。
  const asyncCli = kanban.slice(kanban.indexOf("export async function handleKanbanAsync("));
  for (const name of ["createKanbanTask", "listKanbanTasks", "getKanbanTask",
    "startKanbanTask", "failKanbanTask", "pauseKanbanTask", "resumeKanbanTask",
    "requestKanbanReview", "decideKanbanReview", "verifyKanbanTask",
    "completeKanbanTask", "resetKanbanTask", "removeKanbanTask",
    "kanbanTick", "sweepStaleWorking"]) {
    expect(count(asyncCli, name), `handleKanbanAsync ${name}`).toBe(0);
  }
  expect(asyncCli).toContain("await addTaskAsync(");
  expect(asyncCli).toContain("await listTasksAsync(");
  expect(count(asyncCli, "addTask")).toBe(0);
  expect(count(asyncCli, "listTasks")).toBe(0);

  const timeline = read("src/timeline.ts");
  expect(timeline).toContain("export function buildTimeline(");
  expect(timeline).toContain("export async function buildTimelineAsync(");
  expect(timeline.match(/@deprecated 第 90 批登记/g)).toHaveLength(1);

  const screen = read("src/botScreen.ts");
  expect(screen).toContain("await buildTimelineAsync(");
  expect(screen).toContain("await getActiveTakeoverAsync(");
  // 同步 buildTimeline/getActiveTakeover 只剩同步定义内部各一处。
  expect(count(screen, "buildTimeline")).toBe(1);
  expect(count(screen, "getActiveTakeover")).toBe(1);
  expect(screen.match(/@deprecated 第 90 批登记/g)).toHaveLength(4);
  expect(screen).not.toContain("时间线组装仍同步小段");
  expect(screen).not.toContain("接管账本读仍同步小段");

  const takeover = read("src/botTakeover.ts");
  expect(takeover).toContain("withTakeoverLedgerLockAsync");
  expect(takeover).toContain("await pauseKanbanTaskAsync(");
  expect(takeover).toContain("await resumeKanbanTaskAsync(");
  expect(takeover).toContain("await loadTakeoverLedgerAsync(");
  expect(takeover).toContain("await saveTakeoverLedgerAsync(");
  expect(takeover.match(/@deprecated 第 90 批登记/g)).toHaveLength(4);
  expect(takeover).not.toContain("任务板与接管账本仍同步小段");
  expect(takeover).not.toContain("接管账本读仍同步小段");

  // 新改文件用户可见文字不含 angel 子串（timeline.ts 既有标识符
  // changeLabel 含该子串、非用户可见且非本批引入，不整文件钉）。
  for (const p of ["src/botScreen.ts", "src/botTakeover.ts", "src/takeoverLedger.ts",
    "src/kanban.ts"]) {
    expect(read(p).toLowerCase(), p).not.toContain("angel");
  }
});
