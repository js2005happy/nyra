// tests/node/test-batch84-sync-contract.test.ts — 第 84 批守卫。
//
// hitl/chiefGroup/groups 同步契约真拆前置（双轨）：
//   - hitl async 面与同步面逐条等价：空账本不静默、pending/active
//     静默、损坏 fail-closed 静默且先备份、单读门不撕裂；
//   - chiefGroup async 读与同步读等价：排序/过滤、损坏备份、
//     符号链接拒绝抛 ChiefError；
//   - GroupStore.openAsync 与构造器等价且零 IO（不建目录）；
//   - gateway 生产 async 调用方已切 sendAsync/sessionsViewAsync，
//     同步 send/sessionsView 保留兼容，静态 import 不翻动态
//     （拆边是后续机械步，本批不引入未预载竞态）。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  activeHandoffForSession, activeHandoffForSessionAsync,
  hitlGateForSessionAsync, isBotMutedForSession, isBotMutedAsync,
  readHitlLedger, readHitlLedgerAsync, startHandoff, takeoverHandoff,
  handbackHandoff, HITL_LEDGER_NAME,
} from "../../src/hitl.ts";
import {
  ChiefError, getChiefRun, getChiefRunAsync, listChiefRuns, listChiefRunsAsync,
  CHIEF_RUNS_FILE,
} from "../../src/chiefGroup.ts";
import { GroupStore } from "../../src/groups.ts";
import { Gateway } from "../../src/gateway.ts";
import { saveSession } from "../../src/memory.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

class FakeProvider {
  name = "fake"; model = "fake-1"; baseUrl = "https://fake.invalid";
  calls: Record<string, unknown>[][] = [];
  constructor(private script: Record<string, unknown>[]) {}
  hasCredentials() { return true; }
  redact(t: string) { return t; }
  async listModels() { return ["fake-1"]; }
  async chat(messages: Record<string, unknown>[]): Promise<Record<string, unknown>> {
    this.calls.push(messages);
    return this.script[0]!;
  }
}
const textReply = (text: string) => ({ choices: [{ message: { content: text, tool_calls: [] } }] });

async function waitDone(run: { status: string }): Promise<void> {
  const deadline = Date.now() + 15000;
  while (run.status === "running" && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
  }
}

// ---- hitl 双轨等价 ----

test("batch84: hitl async 面与同步面等价（空/pending/active/接回）", async () => {
  const home = tmpHome("nyra-b84-hitl-");
  expect(await isBotMutedAsync(home, "s1")).toBe(isBotMutedForSession(home, "s1"));
  expect(await hitlGateForSessionAsync(home, "s1")).toEqual({ muted: false, handoff: null });
  expect(await hitlGateForSessionAsync(home, "")).toEqual({ muted: false, handoff: null });

  const h = startHandoff(home, { sessionId: "s1", by: "a@b.c" });
  expect(await isBotMutedAsync(home, "s1")).toBe(true);
  expect((await activeHandoffForSessionAsync(home, "s1"))?.id).toBe(h.id);
  const gate = await hitlGateForSessionAsync(home, "s1");
  expect(gate.muted).toBe(true);
  expect(gate.handoff?.id).toBe(h.id);
  // 别的会话不受影响。
  expect(await hitlGateForSessionAsync(home, "s2")).toEqual({ muted: false, handoff: null });

  takeoverHandoff(home, h.id, "human@example.com");
  expect((await hitlGateForSessionAsync(home, "s1")).muted).toBe(true);
  handbackHandoff(home, h.id, "human@example.com");
  expect(await hitlGateForSessionAsync(home, "s1")).toEqual({ muted: false, handoff: null });
  expect(await readHitlLedgerAsync(home)).toEqual(readHitlLedger(home));
});

test("batch84: hitl 账本损坏 async 仍 fail-closed 静默且先备份", async () => {
  const home = tmpHome("nyra-b84-hitl-corrupt-");
  writeFileSync(join(home, HITL_LEDGER_NAME), "{不是 json");
  const gate = await hitlGateForSessionAsync(home, "s1");
  expect(gate).toEqual({ muted: true, handoff: null });
  expect(await isBotMutedAsync(home, "s1")).toBe(true);
  expect(await activeHandoffForSessionAsync(home, "s1")).toBeNull();
  // 备份已落、原文件未移走（corrupt 持续成立，与同步版第 42 批同口径）。
  expect(readdirSync(home).some((f) => f.startsWith(`${HITL_LEDGER_NAME}.bak-`))).toBe(true);
  expect(existsSync(join(home, HITL_LEDGER_NAME))).toBe(true);
  expect((await readHitlLedgerAsync(home)).corrupt).toBe(true);
});

// ---- chiefGroup 双轨等价 ----

function writeChiefRuns(home: string): void {
  writeFileSync(join(home, CHIEF_RUNS_FILE), JSON.stringify({
    version: 1,
    runs: [
      { id: "chief_aaaaaaaaaaaa", room_id: "chief-r1", title: "一", members: [], steps: [], status: "done" },
      { id: "chief_bbbbbbbbbbbb", room_id: "chief-r2", title: "二", members: [], steps: [], status: "running" },
    ],
  }));
}

test("batch84: chiefGroup async 读与同步读等价（排序/过滤/单查）", async () => {
  const home = tmpHome("nyra-b84-chief-");
  expect(await listChiefRunsAsync(home)).toEqual([]);
  expect(await getChiefRunAsync(home, "chief_aaaaaaaaaaaa")).toBeNull();
  writeChiefRuns(home);
  expect(await listChiefRunsAsync(home)).toEqual(listChiefRuns(home));
  expect((await listChiefRunsAsync(home)).map((r) => r.id)).toEqual(["chief_bbbbbbbbbbbb", "chief_aaaaaaaaaaaa"]);
  expect(await listChiefRunsAsync(home, "chief-r1")).toEqual(listChiefRuns(home, "chief-r1"));
  expect(await getChiefRunAsync(home, "chief_aaaaaaaaaaaa")).toEqual(getChiefRun(home, "chief_aaaaaaaaaaaa"));
  expect(await getChiefRunAsync(home, "chief_cccccccccccc")).toBeNull();
});

test("batch84: chiefGroup async 损坏备份、符号链接拒绝（与同步版同口径）", async () => {
  const home = tmpHome("nyra-b84-chief-corrupt-");
  writeFileSync(join(home, CHIEF_RUNS_FILE), "坏账本");
  expect(await listChiefRunsAsync(home)).toEqual([]);
  expect(readdirSync(home).some((f) => f.startsWith(`${CHIEF_RUNS_FILE}.corrupt-`))).toBe(true);

  const home2 = tmpHome("nyra-b84-chief-link-");
  const target = join(home2, "elsewhere.json");
  writeFileSync(target, JSON.stringify({ version: 1, runs: [] }));
  symlinkSync(target, join(home2, CHIEF_RUNS_FILE));
  await expect(listChiefRunsAsync(home2)).rejects.toBeInstanceOf(ChiefError);
  expect(() => listChiefRuns(home2)).toThrow(ChiefError);
});

// ---- groups 双轨等价 ----

test("batch84: GroupStore.openAsync 与构造器等价且零 IO", async () => {
  const home = tmpHome("nyra-b84-groups-");
  const rootDir = join(home, "groups");
  const viaAsync = await GroupStore.openAsync(rootDir, { botTimeoutSeconds: 7 });
  const viaSync = new GroupStore(rootDir, { botTimeoutSeconds: 7 });
  expect(viaAsync.root).toBe(viaSync.root);
  expect(viaAsync.home).toBe(viaSync.home);
  expect(viaAsync.botTimeoutSeconds).toBe(7);
  // 构造零 IO：目录不被创建（与同步构造器一致）。
  expect(existsSync(rootDir)).toBe(false);
  expect(viaAsync.listRooms()).toEqual([]);
});

// ---- gateway 双轨 ----

test("batch84: gateway sendAsync 转人工静默（不调模型、记事件与收件箱）", async () => {
  const home = tmpHome("nyra-b84-gw-");
  const provider = new FakeProvider([textReply("bot 答复")]);
  const gw = new Gateway({ home, workdir: home, host: "127.0.0.1", port: 0, config: { mcp_enabled: false }, providerFactory: () => provider as never });
  startHandoff(home, { sessionId: "sess-1", by: "a@b.c" });
  const held = await gw.sendAsync("sess-1", "你好");
  expect(held.status).toBe("done");
  expect(provider.calls).toHaveLength(0);
  expect(held.events.some((e) => (e as Record<string, unknown>)["type"] === "hitl_bot_held")).toBe(true);
  expect(readFileSync(join(home, "inbox.jsonl"), "utf-8")).toContain("hitl-held");
});

test("batch84: gateway sendAsync 账本损坏 fail-closed、未静默正常跑", async () => {
  const home = tmpHome("nyra-b84-gw-corrupt-");
  const provider = new FakeProvider([textReply("bot 答复")]);
  const gw = new Gateway({ home, workdir: home, host: "127.0.0.1", port: 0, config: { mcp_enabled: false }, providerFactory: () => provider as never });
  writeFileSync(join(home, HITL_LEDGER_NAME), "{损坏");
  const held = await gw.sendAsync("sess-1", "你好");
  expect(held.status).toBe("done");
  expect(provider.calls).toHaveLength(0);

  const home2 = tmpHome("nyra-b84-gw-ok-");
  const provider2 = new FakeProvider([textReply("bot 答复")]);
  const gw2 = new Gateway({ home: home2, workdir: home2, host: "127.0.0.1", port: 0, config: { mcp_enabled: false }, providerFactory: () => provider2 as never });
  const run = await gw2.sendAsync("sess-9", "你好");
  await waitDone(run);
  expect(run.status).toBe("done");
  expect(provider2.calls.length).toBeGreaterThan(0);
});

test("batch84: sessionsViewAsync 与 sessionsView 同形同归组", async () => {
  const home = tmpHome("nyra-b84-sessions-");
  saveSession("20261216-120000-aaaa", [{ role: "user", content: "汇总" }, { role: "assistant", content: "好" }], home);
  saveSession("group-chief-r1-architect", [{ role: "user", content: "内部" }, { role: "assistant", content: "方案" }], home);
  writeFileSync(join(home, CHIEF_RUNS_FILE), JSON.stringify({
    version: 1,
    runs: [{
      id: "chief_53d645d527fb", room_id: "chief-r1", title: "上新", task: "上新", team_id: null,
      members: [{ id: "architect", name: "架构师", role: "r", mascot: "night", permission: "readonly" }],
      steps: [], status: "done",
    }],
  }));
  const gw = new Gateway({ home, workdir: home, port: 0 });
  const syncView = gw.sessionsView() as { sessions: { id: string }[]; member_sessions: Record<string, { member: string }[]> };
  const asyncView = await gw.sessionsViewAsync() as typeof syncView;
  expect(asyncView.sessions.map((s) => s.id)).toEqual(syncView.sessions.map((s) => s.id));
  expect(asyncView.member_sessions).toEqual(syncView.member_sessions);
  expect(asyncView.member_sessions["chief_53d645d527fb"]!.map((x) => x.member)).toEqual(["architect"]);
});

test("batch84: Gateway.createAsync 与同步构造等价", async () => {
  const home = tmpHome("nyra-b84-create-");
  const gw = await Gateway.createAsync({ home, workdir: home, port: 0 });
  expect(gw.groups).toBeInstanceOf(GroupStore);
  expect(gw.groups.root).toBe(join(home, "groups"));
  expect(gw.groups.listRooms()).toEqual([]);
  expect(gw.sessionsView()).toBeDefined();
});

// ---- 契约登记守卫 ----

test("batch84: 生产 async 调用方已切、同步面保留、静态边未翻动态", () => {
  const gw = read("src/gateway.ts");
  // 生产切换点：HTTP 发消息 / 会话列表 / 团队分派 / 执行计划 / chief 路由。
  expect(gw).toContain("await this.sendAsync(sid, text");
  expect(gw).toContain("await this.sessionsViewAsync()");
  expect(gw).toContain("await this.sendAsync(sid, chiefTask");
  expect(gw).toContain("return this.sendAsync(sessionId, approvedExecutionTask(approved)");
  expect(gw).toContain("await listChiefRunsAsync(this.home)");
  expect(gw).toContain("await getChiefRunAsync(this.home");
  expect(gw).toContain("static async createAsync");
  // 门判定抛错 fail-closed，不放行。
  expect(gw).toContain("gate = { muted: true, handoff: null }");
  // 同步公开面保留（83 批守卫同钉），静态 import 不翻动态——拆边另批机械步。
  expect(gw).toContain("send(sessionId: string, text: string");
  expect(gw).toContain("sessionsView(): Record<string, unknown>");
  expect(gw).not.toContain('import("./hitl.ts")');
  expect(gw).not.toContain('import("./chiefGroup.ts")');
  expect(gw).not.toContain('import("./groups.ts")');
  expect(gw).toContain("第 84 批契约双轨");
  // 三模块 async 面在场。
  expect(read("src/hitl.ts")).toContain("export async function hitlGateForSessionAsync");
  expect(read("src/chiefGroup.ts")).toContain("export async function listChiefRunsAsync");
  expect(read("src/groups.ts")).toContain("static async openAsync");
});
