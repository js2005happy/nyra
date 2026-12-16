// tests/node/test-batch91-handler-async.test.ts — 第 91 批子任务 D 守卫。
//
// 90 批登记残余收口：
//   - handleKanbanAsync 的 tick dispatch（tasks.addTask）与 sweep
//     listTasks 同步小段：补 addTaskAsync/listTasksAsync 双生（含
//     loadConfigAsync、resolveVerifyOriginAsync、RunStore.listAsync/
//     markStaleAsync、markTaskOriginAsync/markTaskOrgAsync 依赖面），
//     handler 内切走；同步版保留兼容、标 @deprecated。
//   - handleBotStatusAsync 内 loadConfig/pidfile 同步小读：
//     loadConfigAsync + readPidAsync + 网关 pidfile 异步读切走，
//     文案/损坏口径逐字一致。
// 残余：resolve*Async 内的 getFileKey 文件钥匙同步小读不在本批范围。
import { test, expect } from "bun:test";
import {
  existsSync, mkdtempSync, readFileSync, readdirSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, loadConfigAsync } from "../../src/config.ts";
import { addTask, addTaskAsync, listTasks, listTasksAsync } from "../../src/tasks.ts";
import { RunStore, resolveVerifyOrigin, resolveVerifyOriginAsync } from "../../src/runs.ts";
import { markTaskOrigin, markTaskOriginAsync, readTaskOrigin } from "../../src/taskOrigin.ts";
import { markTaskOrg, markTaskOrgAsync, readTaskOrg } from "../../src/taskOrg.ts";
import {
  createKanbanTaskAsync, getKanbanTaskAsync, handleKanbanAsync,
  listKanbanTasksAsync, startKanbanTaskAsync,
} from "../../src/kanban.ts";
import { handleBotStatus, handleBotStatusAsync } from "../../src/bot/index.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const count = (s: string, name: string) =>
  s.match(new RegExp(`\\b${name}\\(`, "g"))?.length ?? 0;

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function captureStdout(fn: () => number | Promise<number>): Promise<{ code: number; text: string }> {
  const out: string[] = [];
  const orig = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: unknown) => {
    out.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  try {
    const code = await fn();
    return { code, text: out.join("") };
  } finally {
    process.stdout.write = orig;
  }
}

function captureStderrSync<T>(fn: () => T): { value: T; text: string } {
  const out: string[] = [];
  const orig = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: unknown) => {
    out.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    return { value: fn(), text: out.join("") };
  } finally {
    process.stderr.write = orig;
  }
}

async function captureStderr<T>(fn: () => Promise<T>): Promise<{ value: T; text: string }> {
  const out: string[] = [];
  const orig = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: unknown) => {
    out.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    return { value: await fn(), text: out.join("") };
  } finally {
    process.stderr.write = orig;
  }
}

// ---- loadConfigAsync 双生 ----

test("batch91: loadConfigAsync 首写建默认文件、与同步版等价", async () => {
  const homeA = tmpHome("nyra-b91-cfg-a-");
  const homeB = tmpHome("nyra-b91-cfg-b-");
  const syncCfg = loadConfig(homeA);
  const asyncCfg = await loadConfigAsync(homeB);
  expect(asyncCfg).toEqual(syncCfg);
  expect(existsSync(join(homeB, "config.json"))).toBe(true);
  expect(readFileSync(join(homeB, "config.json"), "utf-8"))
    .toBe(readFileSync(join(homeA, "config.json"), "utf-8"));
  // 已存在时读回同一份。
  writeFileSync(join(homeB, "config.json"), JSON.stringify({ provider: "ollama", max_turns: 7 }));
  const reread = await loadConfigAsync(homeB);
  expect(reread["provider"]).toBe("ollama");
  expect(reread["max_turns"]).toBe(7);
  expect(reread).toEqual(loadConfig(homeB));
});

test("batch91: loadConfigAsync 损坏/顶层非对象/超限口径与同步版逐字一致", async () => {
  const home = tmpHome("nyra-b91-cfg-bad-");
  writeFileSync(join(home, "config.json"), "{not json");
  const syncBad = captureStderrSync(() => loadConfig(home));
  const asyncBad = await captureStderr(() => loadConfigAsync(home));
  expect(asyncBad.value).toEqual(syncBad.value);
  expect(asyncBad.text).toBe(syncBad.text);
  expect(asyncBad.text).toContain("警告：config.json 损坏（");
  expect(readFileSync(join(home, "config.json"), "utf-8")).toBe("{not json");

  writeFileSync(join(home, "config.json"), JSON.stringify([1, 2]));
  const syncArr = captureStderrSync(() => loadConfig(home));
  const asyncArr = await captureStderr(() => loadConfigAsync(home));
  expect(asyncArr.value).toEqual(syncArr.value);
  expect(asyncArr.text).toBe(syncArr.text);
  expect(asyncArr.text).toContain("顶层不是对象");

  writeFileSync(join(home, "config.json"), " ".repeat(1024 * 1024 + 1));
  const syncBig = captureStderrSync(() => loadConfig(home));
  const asyncBig = await captureStderr(() => loadConfigAsync(home));
  expect(asyncBig.value).toEqual(syncBig.value);
  expect(asyncBig.text).toBe(syncBig.text);
  expect(asyncBig.text).toContain("超过 1MB 上限");
});

test("batch91: loadConfigAsync 数值键回落与未知键口径同同步版", async () => {
  const home = tmpHome("nyra-b91-cfg-num-");
  writeFileSync(join(home, "config.json"),
    JSON.stringify({ max_turns: 9999, max_cost_usd: -1, verify_timeout: 0 }));
  const asyncCfg = await captureStderr(() => loadConfigAsync(home));
  const syncCfg = captureStderrSync(() => loadConfig(home));
  expect(asyncCfg.value).toEqual(syncCfg.value);
  expect(asyncCfg.value["max_turns"]).toBe(20);
  expect(asyncCfg.value["max_cost_usd"]).toBeNull();
  expect("verify_timeout" in asyncCfg.value).toBe(false);
});

// ---- addTaskAsync / listTasksAsync 双生 ----

test("batch91: addTaskAsync 建单/来源/组织账本与同步版等价", async () => {
  const home = tmpHome("nyra-b91-task-");
  const workdir = tmpHome("nyra-b91-work-");
  const state = await addTaskAsync("异步任务", { workdir, home, orgId: "org-1", origin: "peer" });
  expect(state.status).toBe("queued");
  expect(state.mode).toBe("auto");
  expect(state.workdir).toBe(workdir);
  expect(readTaskOrigin(home, state.run_id)).toBe("peer");
  expect(readTaskOrg(home, state.run_id)).toBe("org-1");
  const listed = await listTasksAsync(new RunStore(join(home, "tasks")));
  expect(listed.map((s) => s.run_id)).toContain(state.run_id);
  expect(listed).toEqual(listTasks(new RunStore(join(home, "tasks"))));

  const unattended = await addTaskAsync("巡查", { workdir, home, mode: "auto", unattended: true });
  expect(unattended.mode).toBe("readonly");
  expect(unattended.unattended).toBe(true);
  expect(readTaskOrigin(home, unattended.run_id)).toBe("local");
});

test("batch91: addTaskAsync 校验报错文案与同步版逐字一致", async () => {
  const home = tmpHome("nyra-b91-task-err-");
  const workdir = tmpHome("nyra-b91-work-err-");
  const cases: [string, Parameters<typeof addTask>[1]][] = [
    ["", { workdir, home }],
    ["x".repeat(8001), { workdir, home }],
    ["任务", { workdir, home, mode: "full" }],
    ["任务", { workdir: join(workdir, "不存在"), home }],
    ["任务", { workdir, home, maxTurns: 0 }],
  ];
  for (const [task, opts] of cases) {
    let syncMsg = "";
    try { addTask(task, opts); } catch (err) { syncMsg = err instanceof Error ? err.message : String(err); }
    let asyncMsg = "";
    try { await addTaskAsync(task, opts); } catch (err) { asyncMsg = err instanceof Error ? err.message : String(err); }
    expect(asyncMsg).toBe(syncMsg);
    expect(asyncMsg).not.toBe("");
  }
});

test("batch91: addTaskAsync verify 来源（AGENTS.md 未确认跳过）同同步版", async () => {
  const home = tmpHome("nyra-b91-verify-");
  const workdir = tmpHome("nyra-b91-verify-work-");
  writeFileSync(join(workdir, "AGENTS.md"), "说明\nverify: bun test\n");
  expect(await resolveVerifyOriginAsync(null, {}, workdir))
    .toEqual(resolveVerifyOrigin(null, {}, workdir));
  expect(await resolveVerifyOriginAsync(" make check ", {}, workdir))
    .toEqual(["make check", "cli"]);
  expect(await resolveVerifyOriginAsync(null, { verify_command: "make verify" }, workdir))
    .toEqual(["make verify", "config"]);

  const state = await addTaskAsync("带校验", { workdir, home });
  expect(state.verify_cmd).toBeNull();
  const listed = await listTasksAsync(new RunStore(join(home, "tasks")));
  const mine = listed.find((s) => s.run_id === state.run_id)!;
  expect(mine.verify_result?.["skip_reason"]).toBeTruthy();

  const trusted = await addTaskAsync("信任校验", { workdir, home, trustAgentsVerify: true });
  expect(trusted.verify_cmd).toBe("bun test");
});

test("batch91: listTasksAsync 空目录与 markStale 中断判定同同步版", async () => {
  const home = tmpHome("nyra-b91-list-");
  expect(await listTasksAsync(new RunStore(join(home, "tasks")))).toEqual([]);
  const store = new RunStore(join(home, "tasks"));
  const state = await store.createAsync("跑着的", "sess", home, "auto", 5, "running");
  // pid 改成几乎不可能存活的值：markStale 应判 interrupted 并落盘。
  await store.updateAsync(state.run_id, { pid: 2147483646 });
  const listed = await listTasksAsync(store);
  expect(listed.find((s) => s.run_id === state.run_id)?.status).toBe("interrupted");
  expect((await store.loadAsync(state.run_id)).status).toBe("interrupted");
});

test("batch91: markTaskOriginAsync/markTaskOrgAsync 损坏与软链口径同同步版", async () => {
  const home = tmpHome("nyra-b91-ledger-");
  await markTaskOriginAsync(home, "run-1", "peer");
  expect(readTaskOrigin(home, "run-1")).toBe("peer");
  markTaskOrigin(home, "run-2", "local");
  expect(readTaskOrigin(home, "run-2")).toBe("local");
  await markTaskOrgAsync(home, "run-1", "org-9");
  expect(readTaskOrg(home, "run-1")).toBe("org-9");
  markTaskOrg(home, "run-2", "org-8");
  expect(readTaskOrg(home, "run-2")).toBe("org-8");

  writeFileSync(join(home, "task-origins.json"), "{broken");
  let asyncMsg = "";
  try { await markTaskOriginAsync(home, "run-3", "local"); } catch (err) {
    asyncMsg = err instanceof Error ? err.message : String(err);
  }
  expect(asyncMsg).toBe("任务来源账本损坏，已备份，请检查后恢复");
  expect(readdirSync(home).some((n) => n.startsWith("task-origins.json.corrupt-"))).toBe(true);

  writeFileSync(join(home, "task-orgs.json"), JSON.stringify({ version: 2, orgs: {} }));
  let orgMsg = "";
  try { await markTaskOrgAsync(home, "run-3", "org-1"); } catch (err) {
    orgMsg = err instanceof Error ? err.message : String(err);
  }
  expect(orgMsg).toBe("任务组织账本格式无效，已备份");

  const home2 = tmpHome("nyra-b91-ledger-link-");
  const target = join(home2, "elsewhere.json");
  writeFileSync(target, JSON.stringify({ version: 1, origins: {} }));
  symlinkSync(target, join(home2, "task-origins.json"));
  let linkMsg = "";
  try { await markTaskOriginAsync(home2, "run-1", "local"); } catch (err) {
    linkMsg = err instanceof Error ? err.message : String(err);
  }
  expect(linkMsg).toBe("任务来源账本不能是符号链接");
});

// ---- handleKanbanAsync tick/sweep ----

test("batch91: handleKanbanAsync tick 派发走 addTaskAsync、空队列口径不变", async () => {
  const home = tmpHome("nyra-b91-kanban-");
  const workdir = tmpHome("nyra-b91-kanban-work-");
  const empty = await captureStdout(() => handleKanbanAsync(["tick"], home));
  expect(empty.code).toBe(0);
  expect(empty.text).toContain("任务板没有 queued 任务");

  const task = await createKanbanTaskAsync(home, { title: "派发我", workdir });
  const ticked = await captureStdout(() => handleKanbanAsync(["tick"], home));
  expect(ticked.code).toBe(0);
  expect(ticked.text).toContain("已派发 1 个任务，运行 ");
  const after = await getKanbanTaskAsync(home, task.id);
  expect(after.status).toBe("working");
  expect(after.runId).toBeTruthy();
  const runs = await listTasksAsync(new RunStore(join(home, "tasks")));
  expect(runs.map((s) => s.run_id)).toContain(after.runId);
  expect(runs.find((s) => s.run_id === after.runId)?.status).toBe("queued");
  expect(readTaskOrigin(home, after.runId!)).toBe("local");
});

test("batch91: handleKanbanAsync sweep 走 listTasksAsync、失败运行走 fail 路径", async () => {
  const home = tmpHome("nyra-b91-sweep-");
  const workdir = tmpHome("nyra-b91-sweep-work-");
  const none = await captureStdout(() => handleKanbanAsync(["sweep"], home));
  expect(none.code).toBe(0);
  expect(none.text).toContain("没有 working 任务绑的运行已失败");

  const store = new RunStore(join(home, "tasks"));
  const run = await store.createAsync("会失败的", "sess", workdir, "auto", 5, "queued");
  await store.setStatusAsync(run.run_id, "failed", { error: "boom" });
  const task = await createKanbanTaskAsync(home, { title: "绑失败运行", workdir });
  await startKanbanTaskAsync(home, task.id, run.run_id);
  const swept = await captureStdout(() => handleKanbanAsync(["sweep"], home));
  expect(swept.code).toBe(0);
  expect(swept.text).toContain("扫荡完成：1 个 working 任务");
  const after = (await listKanbanTasksAsync(home)).find((t) => t.id === task.id)!;
  expect(after.status).toBe("queued");
  expect(after.attempts).toBe(1);
});

// ---- handleBotStatusAsync loadConfig/pidfile ----

test("batch91: handleBotStatusAsync pidfile/网关 pid 与同步版输出逐字一致", async () => {
  const home = tmpHome("nyra-b91-bot-");
  writeFileSync(join(home, "config.json"), JSON.stringify({ bot: { agent: "nyra" } }));
  writeFileSync(join(home, "bot-telegram.pid"), `${process.pid}\n`);
  writeFileSync(join(home, "bot-discord.pid"), "不是数字\n");
  writeFileSync(join(home, "channel-gateway.pid"), `${process.pid}\n`);
  const sync = await captureStdout(() => handleBotStatus(home));
  const asyncOut = await captureStdout(() => handleBotStatusAsync(home));
  expect(asyncOut).toEqual(sync);
  expect(asyncOut.text).toContain(`Telegram Bot：运行中（pid ${process.pid}）`);
  expect(asyncOut.text).toContain("Discord Bot：未运行");
  expect(asyncOut.text).toContain(`渠道网关：运行中（pid ${process.pid}）`);
});

test("batch91: handleBotStatusAsync 损坏 config 回默认口径同同步版", async () => {
  const home = tmpHome("nyra-b91-bot-bad-");
  writeFileSync(join(home, "config.json"), "{broken");
  const syncErr = await captureStderr(async () => captureStdout(() => handleBotStatus(home)));
  const asyncErr = await captureStderr(async () => captureStdout(() => handleBotStatusAsync(home)));
  expect(asyncErr.value).toEqual(syncErr.value);
  expect(asyncErr.text).toBe(syncErr.text);
  expect(asyncErr.text).toContain("警告：config.json 损坏（");
});

// ---- 静态守卫 ----

test("batch91: 静态守卫——双生存在、同步保留、async 链无同步小段", () => {
  const config = read("src/config.ts");
  expect(config).toContain("export function loadConfig(home?: string)");
  expect(config).toContain("export async function loadConfigAsync(home?: string)");
  expect(config.match(/@deprecated 第 91 批登记/g)).toHaveLength(1);

  const tasks = read("src/tasks.ts");
  for (const name of ["addTask", "listTasks"]) {
    expect(tasks, name).toContain(`export function ${name}(`);
    expect(tasks, `${name}Async`).toContain(`export async function ${name}Async(`);
  }
  expect(tasks.match(/@deprecated 第 91 批登记/g)).toHaveLength(2);
  const addAsync = tasks.slice(
    tasks.indexOf("export async function addTaskAsync("),
    tasks.indexOf("function newSessionIdForTask("),
  );
  for (const name of ["loadConfig", "resolveVerifyOrigin", "markTaskOrigin", "markTaskOrg"]) {
    expect(count(addAsync, name), `addTaskAsync ${name}`).toBe(0);
  }
  expect(addAsync).toContain("await loadConfigAsync(");
  expect(addAsync).toContain("await resolveVerifyOriginAsync(");
  expect(addAsync).toContain("await store.createAsync(");
  expect(addAsync).toContain("await markTaskOriginAsync(");
  expect(addAsync).toContain("await markTaskOrgAsync(");

  const runs = read("src/runs.ts");
  expect(runs).toContain("export function resolveVerifyOrigin(");
  expect(runs).toContain("export async function resolveVerifyOriginAsync(");
  expect(runs).toContain("async listAsync(): Promise<RunState[]>");
  expect(runs).toContain("async markStaleAsync(runId: string): Promise<RunState>");
  expect(runs.match(/@deprecated 第 91 批登记/g)).toHaveLength(3);

  for (const [path, name] of [
    ["src/taskOrigin.ts", "markTaskOrigin"],
    ["src/taskOrg.ts", "markTaskOrg"],
  ] as const) {
    const src = read(path);
    expect(src, name).toContain(`export function ${name}(`);
    expect(src, `${name}Async`).toContain(`export async function ${name}Async(`);
    expect(src.match(/@deprecated 第 91 批登记/g), path).toHaveLength(1);
  }

  const kanban = read("src/kanban.ts");
  const asyncCli = kanban.slice(kanban.indexOf("export async function handleKanbanAsync("));
  expect(asyncCli).toContain("await addTaskAsync(");
  expect(asyncCli).toContain("await listTasksAsync(");
  expect(count(asyncCli, "addTask")).toBe(0);
  expect(count(asyncCli, "listTasks")).toBe(0);
  expect(kanban).not.toContain("仍同步小段");

  const bot = read("src/bot/index.ts");
  const asyncBody = bot.slice(
    bot.indexOf("export async function handleBotStatusAsync("),
    bot.indexOf("export function handleApprovals("),
  );
  expect(asyncBody).toContain("await loadConfigAsync(resolvedHome)");
  expect(asyncBody).toContain("await readPidAsync(resolvedHome, meta.channel)");
  expect(asyncBody).toContain("await readFileAsync(join(resolveNyraHome(resolvedHome), \"channel-gateway.pid\")");
  expect(count(asyncBody, "loadConfig")).toBe(0);
  expect(count(asyncBody, "readPid")).toBe(0);
  expect(asyncBody).not.toContain("readFileSync");
  expect(bot).not.toContain("loadConfig 与 pidfile 仍是同步小读");
  // 同步版保留：loadConfig/readPid/readFileSync 网关读仍在同步 handler 内。
  const syncBody = bot.slice(
    bot.indexOf("export function handleBotStatus("),
    bot.indexOf("export async function handleBotStatusAsync("),
  );
  expect(syncBody).toContain("loadConfig(resolvedHome)");
  expect(syncBody).toContain("readPid(resolvedHome, meta.channel)");
});
