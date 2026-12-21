// tests/node/test-batch86-sync-compat-inventory.test.ts — 第 86 批子任务 D 守卫。
//
// 同步公开兼容面调用方盘点（85 批登记）：
//   - @deprecated 同步导出只许出现在本批登记文件（chiefGroup/team/
//     soul/vault/groups/gateway/browserUse/browserEgressProxy/cli，
//     其它子任务在改）；81–83 批退役清零的面不回潮到别处。
//     85 批登记的同步面多为未打标的公开兼容契约：gateway send/
//     sessionsView、groups create/get/listRooms、chief 同步三件 +
//     listChiefRuns/getChiefRun、构造器 new GroupStore/new Gateway、
//     gateway groups 公开可赋值字段。定义文件（chiefGroup/groups/
//     gateway/cli 等）本批不动，删除须先确认无外部同步调用方。
//   - 本批把 async 上下文里残留的生产同步调用方迁走：groupChat
//     runGroupChat 的 store.get→getAsync；groupSession inviteToSession/
//     runSessionRound 的 new GroupStore→openAsync、store.get→getAsync；
//     teamPack installTeamPack 的 new GroupStore→openAsync、
//     store.create→createAsync。迁移后生产同步调用方只剩：
//     定义模块内部互调、gateway sessionsView→listChiefRuns、
//     cli 群命令、groupSession createGroupSession（同步导出契约，
//     cli/tools 同步调用）、gateway 构造器与 groups 字段。
//   - 其余 Async 双生的同步版（foreignBranch/groupPlan/mediaIngest/
//     providers/eigenflux/voice/vision/sideEffects/videoCall/hitl/
//     shadowSnapshots/agent 等）均为各批登记的同步导出契约
//     （同步调用方或注入形状在别处），不是 @deprecated 兼容面，
//     本批不删；理由逐项见各文件登记注释。
import { test, expect } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { GroupStore } from "../../src/groups.ts";
import { runGroupChat } from "../../src/groupChat.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");

function srcFiles(dir = join(root, "src")): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...srcFiles(p));
    else if (e.name.endsWith(".ts")) out.push(relative(root, p).split(sep).join("/")); // Windows 反斜杠归一
  }
  return out.sort();
}

/** 含某正则的 src 文件清单（相对路径，排序）。 */
function filesMatching(re: RegExp): string[] {
  return srcFiles().filter((f) => re.test(read(f)));
}

test("batch86: @deprecated 同步导出只在登记文件内、不回潮到别处", () => {
  const allowed = new Set([
    "src/chiefGroup.ts", "src/team.ts", "src/soul.ts", "src/vault.ts",
    "src/groups.ts", "src/gateway.ts", "src/browserUse.ts",
    "src/browserEgressProxy.ts", "src/cli.ts",
    // 第 88 批：circles/电脑账本补 async 双生，同步面标 @deprecated 登记。
    "src/circles.ts", "src/bot/computer.ts",
    // 第 89 批：resolveBotComputer 同步面标 @deprecated 登记。
    "src/bot/binding.ts",
    // 第 90 批：botScreen 时间线/接管账本/kanban 补 async 双生，同步面标 @deprecated 登记。
    "src/botScreen.ts", "src/botTakeover.ts", "src/takeoverLedger.ts",
    "src/kanban.ts", "src/timeline.ts",
    // 第 90 批：handleBotStatus 同步显示面标 @deprecated 登记。
    "src/bot/index.ts",
    // 第 91 批：loadConfig/addTask/listTasks/来源/组织账本/verify 来源/
    // RunStore list/markStale 补 async 双生，同步面标 @deprecated 登记。
    "src/config.ts", "src/tasks.ts", "src/taskOrigin.ts",
    "src/taskOrg.ts", "src/runs.ts",
    // 第 91 批子任务 A：外部 kanban 调用方补 async 双生，同步面标 @deprecated 登记。
    "src/fanout.ts", "src/goal.ts", "src/heartbeat.ts", "src/reconciler.ts",
    "src/resume.ts", "src/roster.ts", "src/costCaps.ts", "src/governance.ts",
    // 第 91 批子任务 B/C：timeline 导出/regression、caps/handoverContract/
    // beads/teamLease 补 async 双生，同步面标 @deprecated 登记。
    "src/regression.ts", "src/handoverContract.ts", "src/beads.ts",
    "src/teamLease.ts",
    // 第 92 批：runChecker/recordEvidence 补 async 双生，同步面标 @deprecated 登记。
    "src/checkers.ts", "src/trustLadder.ts", "src/verifier.ts",
    // 第 93 批：templates 验收补 async 双生，同步面标 @deprecated 登记。
    "src/templates.ts",
    // 第 94 批：optimizer/evalLoop 补 async 双生，同步面标 @deprecated 登记。
    "src/optimizer.ts", "src/evalLoop.ts",
    // 第 102 批：activeMemory 同步面标 @deprecated 登记（2026-12-20 补登记）。
    "src/activeMemory.ts",
      // 2026-12-21：对账——以下文件已带 @deprecated 同步兼容面，补登记。
    "src/agent.ts", "src/agentDecl.ts", "src/agentDeclCli.ts", "src/artifacts.ts", "src/bot/approvalBridge.ts", "src/bot/dedupAndQuota.ts", "src/bot/delivery.ts", "src/bot/telegramPairing.ts", "src/briefing.ts", "src/budget.ts", "src/budgetCli.ts", "src/checkpoints.ts", "src/configCli.ts", "src/connectors/bundle.ts", "src/connectors/directory.ts", "src/connectors/registry.ts", "src/costCli.ts", "src/creator.ts", "src/dream.ts", "src/dreamHabits.ts", "src/evidence.ts", "src/groupSession.ts", "src/hitlCli.ts", "src/immune.ts", "src/knowledge.ts", "src/learning.ts", "src/marketplace.ts", "src/mcpCost.ts", "src/memory.ts", "src/memoryEmbeddings.ts", "src/memoryGate.ts", "src/memoryProposals.ts", "src/memoryTidy.ts", "src/mode.ts", "src/modeCli.ts", "src/modelCatalog.ts", "src/modelSwitch.ts", "src/notes.ts", "src/onboarding.ts", "src/optimizerArms.ts", "src/orgSharing.ts", "src/orgs.ts", "src/pathGuard.ts", "src/peer.ts", "src/phoneSkills.ts", "src/plugins.ts", "src/resourceLimits.ts", "src/retention.ts", "src/reviewQueue.ts", "src/runsCli.ts", "src/semanticFacts.ts", "src/session.ts", "src/shadowSnapshots.ts", "src/skillDrafts.ts", "src/skillUsage.ts", "src/skills.ts", "src/sso.ts", "src/statsCli.ts", "src/tools.ts", "src/usageCli.ts", "src/usageLedger.ts", "src/usageMeter.ts", "src/voiceBridge.ts", "src/watch.ts", "src/workflow.ts",
  ]);
  for (const f of filesMatching(/@deprecated/)) {
    expect(allowed.has(f), `${f} 新增 @deprecated 未登记`).toBe(true);
  }
  // onboarding 的 async 上下文已迁 loadSoulAsync/soulExistsAsync，
  // 不再占 soul 同步兼容面。
  const ob = read("src/onboarding.ts");
  expect(ob).toContain("await soulExistsAsync(home, plan.agent)");
  expect(ob).toContain("await loadSoulAsync(home, record.agent)");
  expect(ob).not.toMatch(/\b(?:loadSoul|soulExists)\(/);
  // doctor/agent 的 async 上下文已迁 vaultExistsAsync/getTeamAsync。
  expect(read("src/doctor.ts")).toContain("await vaultExistsAsync(home)");
  expect(read("src/doctor.ts")).not.toMatch(/\bvaultExists\(/);
  expect(read("src/agent.ts")).toContain("await getTeamAsync(this.home, this.teamId!)");
  expect(read("src/agent.ts")).not.toMatch(/\bgetTeam\(/);
});

test("batch86: chief 同步面生产调用方只剩定义模块与 gateway sessionsView", () => {
  // 同步三件 + getChiefRun：只有 chiefGroup 内部定义/互调。
  for (const name of ["chiefCandidates", "proposeChiefGroup", "createChiefGroup", "getChiefRun"]) {
    expect(filesMatching(new RegExp(`\\b${name}\\(`)), name).toEqual(["src/chiefGroup.ts"]);
  }
  // listChiefRuns：定义模块 + gateway 同步 sessionsView 内部读账本。
  expect(filesMatching(/\blistChiefRuns\(/)).toEqual(["src/chiefGroup.ts", "src/gateway.ts"]);
  // async 双生都在，生产路由走 async（85 批守卫同钉，此处防删）。
  const chief = read("src/chiefGroup.ts");
  for (const name of ["chiefCandidatesAsync", "proposeChiefGroupAsync", "createChiefGroupAsync", "listChiefRunsAsync", "getChiefRunAsync"]) {
    expect(chief).toContain(`export async function ${name}`);
  }
});

test("batch86: gateway send/sessionsView 同步面生产零调用、定义保留", () => {
  // 无 this/gw/gateway .send( / .sessionsView( 生产调用（GroupStore.send
  // 与 socket send 不是本面）；同步定义仍在作公开兼容。
  expect(filesMatching(/\b(?:this|gw|gateway)\.(?:send|sessionsView)\(/)).toEqual([]);
  const gw = read("src/gateway.ts");
  expect(gw).toContain("send(sessionId: string, text: string");
  expect(gw).toContain("sessionsView(): Record<string, unknown>");
  expect(gw).toContain("async sendAsync(sessionId: string, text: string");
  expect(gw).toContain("async sessionsViewAsync(): Promise<Record<string, unknown>>");
  // groups 公开可赋值字段与构造器同步建 store 仍在（删除须改契约）。
  expect(gw).toContain("groups: GroupStore;");
  expect(gw).toContain("this.groups = new GroupStore(");
});

test("batch86: new GroupStore/new Gateway 生产调用方清单钉死", () => {
  // new GroupStore：cli 群命令、gateway 构造器、groupSession 同步
  // createGroupSession、groups openAsync 内部。async 上下文已迁走。
  expect(filesMatching(/\bnew GroupStore\(/)).toEqual([
    "src/gateway.ts", "src/groupSession.ts", "src/groups.ts",
  ]);
  // new Gateway：只剩 Gateway.createAsync 内部（cli 已切 createAsync）。
  expect(filesMatching(/\bnew Gateway\(/)).toEqual(["src/gateway.ts"]);
  const gs = read("src/groupSession.ts");
  expect(gs.match(/\bnew GroupStore\(/g)).toHaveLength(1);
  expect(gs.match(/await GroupStore\.openAsync\(/g)).toHaveLength(3);
});

test("batch86: groups 同步 create/get/listRooms 生产调用方只剩登记处", () => {
  // listRooms() 同步面：87 批 cli 群命令切 async 后生产清零。
  expect(filesMatching(/\bstore\.listRooms\(\)/)).toEqual([]);
  // 本批迁移的三处 async 上下文不再占同步面。
  const gc = read("src/groupChat.ts");
  expect(gc).toContain("await store.getAsync(roomId)");
  expect(gc).not.toContain("store.get(roomId)");
  const tp = read("src/teamPack.ts");
  expect(tp).toContain("await GroupStore.openAsync(");
  expect(tp).toContain("await store.createAsync(");
  expect(tp).not.toContain("new GroupStore(");
  expect(tp).not.toContain("store.create(ch.name");
  const gs = read("src/groupSession.ts");
  expect(gs).toContain("await store.getAsync(session.roomId)");
  expect(gs).not.toContain("store.get(session.roomId)");
  // 残留同步 get 只剩 createGroupSession 一处（同步导出契约）。
  expect(gs.match(/\bstore\.get\(/g)).toHaveLength(1);
  expect(gs).toContain("const room = store.get(roomId);");
  // chief 同步 createChiefGroup 内部 groups.create、cli 群命令同步面保留。
  expect(read("src/chiefGroup.ts")).toContain("groups.create(prep.roomId");
  const cli = read("src/cli.ts");
  expect(cli).toContain("await store.createAsync(roomId, name");
  expect(cli).toContain("await store.listRoomsAsync()");
  // 同步定义与 async 双生都在（删除须先确认无外部同步调用方）。
  const groups = read("src/groups.ts");
  for (const sig of ["create(roomId: string, name: string", "get(roomId: string): PublicRoom", "listRooms(): RoomSummary[]", "async createAsync(", "async getAsync(", "async listRoomsAsync(", "static async openAsync("]) {
    expect(groups).toContain(sig);
  }
});

test("batch86: runGroupChat 经 getAsync 读房、缺房错误文案不变", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b86-groupchat-"));
  const store = await GroupStore.openAsync(join(home, "groups"), { home });
  await expect(runGroupChat(store, "nope")).rejects.toThrow("群 nope 不存在");
});
