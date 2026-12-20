// tests/node/test-batch100-ledger-callers-async.test.ts — 第 100 批子面 D 守卫。
//
// readEvents / appendInbox / atomicWriteJson（bot/dedupAndQuota 导出原语）
// 外部同步调用方 + loadSkillUsage 同步调用方（agent/cli）切 Async 双生：
// 生产 async 路径走 Async 面（同锁、判定核共用、文案/顺序逐字），同步
// 契约钉死处逐处注释登记、同步版保留兼容。plugins/retention/orgSharing
// 属其他子面，本测试不断言。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DedupStore, QuotaStore } from "../../src/bot/dedupAndQuota.ts";
import { ApprovalBridge, BOT_APPROVAL_GRANTS_FILE } from "../../src/bot/approvalBridge.ts";
import {
  consumePairingCodeAsync, issuePairingCodeAsync, loadTelegramAllowlist,
  unbindTelegramChatAsync,
} from "../../src/bot/telegramPairing.ts";
import { clearDeliverHereAsync, getDeliverHere, setDeliverHereAsync } from "../../src/bot/delivery.ts";
import {
  installConnectorAsync, isConnectorInstalled, recordConnectorCallAsync,
  uninstallConnectorAsync, getConnectorUsage,
} from "../../src/connectors/directory.ts";
import {
  ensureConnectorUsableAsync, markConnectorAuthorizedAsync, markConnectorRevokedAsync,
  peekConnectorState,
} from "../../src/connectors/registry.ts";
import { saveTemplateLedgerAsync, TEMPLATES_FILE } from "../../src/templates.ts";
import { RunStore } from "../../src/runs.ts";
import { buildHandoffPackageAsync } from "../../src/peer.ts";
import { showTaskAsync, loadInbox } from "../../src/tasks.ts";
import { deliverReadyBriefingAsync } from "../../src/onboarding.ts";
import type { BotPolicy } from "../../src/bot/types.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (dir: string) => rmSync(dir, { recursive: true, force: true });
const count = (src: string, needle: string) => src.split(needle).length - 1;

test("batch100D: loadSkillUsage agent/cli 已切 Async（源码守卫）", () => {
  const agent = readSrc("src/agent.ts");
  expect(agent).toContain("loadSkillUsageAsync");
  expect(count(agent, "loadSkillUsage(")).toBe(0);
  expect(agent).toContain("await loadSkillUsageAsync(this.home)");
  const cli = readSrc("src/cli.ts");
  expect(cli).toContain("loadSkillUsageAsync");
  expect(count(cli, "loadSkillUsage(")).toBe(0);
  expect(cli).toContain("const usage = await loadSkillUsageAsync(home);");
});

test("batch100D: readEvents 生产 async 路径已切、同步残余已登记（源码守卫）", () => {
  expect(readSrc("src/contract.ts")).toContain("await store.readEventsAsync(runId)");
  expect(readSrc("src/contract.ts")).not.toContain(".readEvents(");
  expect(readSrc("src/eval/live.ts")).toContain("await store.readEventsAsync(recorder.runId)");
  expect(readSrc("src/golden.ts")).toContain("await store.readEventsAsync(runId)");
  expect(readSrc("src/mcp.ts")).toContain("await this.doQueryEvidenceAsync(args)");
  expect(readSrc("src/mcp.ts")).not.toContain(".readEvents(");
  expect(readSrc("src/cli.ts")).toContain("await store.readEventsAsync(recorder.runId)");
  expect(readSrc("src/cli.ts")).toContain("await loadCompletedWriteKeysAsync(store, args.resumeRun)");
  expect(readSrc("src/cli.ts")).toContain("await computeRunStatsAsync(store, runId, state)");
  expect(readSrc("src/cli.ts")).toContain("handleRunsAsync");
  expect(readSrc("src/peer.ts")).toContain("await buildHandoffPackageAsync(home, opts.runId");
  expect(readSrc("src/tasks.ts")).toContain("await showTaskAsync(argv[1] ?? \"\", store)");
  const runs = readSrc("src/runs.ts");
  expect(runs).toContain("await this.store.readEventsAsync(this.runId)");
  expect(runs).toContain("export async function loadCompletedWriteKeysAsync(");
  expect(runs).toContain("export async function computeRunStatsAsync(");
  expect(runs).toContain("export async function runTranscriptTextAsync(");
  // 同步残余逐处登记（同步契约保留兼容，不切）。
  for (const p of ["src/skillDrafts.ts", "src/timeline.ts", "src/briefing.ts", "src/session.ts"]) {
    expect(readSrc(p), p).toContain("第 100 批登记");
  }
  expect(count(readSrc("src/skillDrafts.ts"), "store.readEvents(runId)")).toBe(1);
});

test("batch100D: appendInbox 生产 async 路径已切（源码守卫）", () => {
  const agent = readSrc("src/agent.ts");
  expect(count(agent, "appendInbox(")).toBe(0);
  expect(count(agent, "await appendInboxAsync(")).toBe(3);
  expect(readSrc("src/parallelDelegate.ts")).toContain("await opts.onThreadDone(results[index])");
  expect(readSrc("src/fanout.ts")).toContain("await notifyFanoutInterruptedAsync(home, record, notified)");
  expect(readSrc("src/gateway.ts")).toContain("await appendInboxAsync(sessionId, \"hitl-held\"");
  expect(readSrc("src/gateway.ts")).toContain("await appendInboxAsync(`schedule-${task.name}`");
  expect(readSrc("src/governance.ts")).toContain("await notifyPolicyPublishedAsync(home, prepared.policy");
  expect(readSrc("src/heartbeat.ts")).toContain("await appendInboxAsync(`heartbeat-${agent}`");
  expect(readSrc("src/heartbeat.ts")).toContain("await remindDueCommitmentsAsync(resolvedHome)");
  expect(readSrc("src/onboarding.ts")).toContain("await deliverReadyBriefingAsync(home, plan)");
  expect(readSrc("src/reconciler.ts")).toContain("return afterFlaggedAsync(home, task, settings, plan.idleSeconds)");
  expect(readSrc("src/responsibilities.ts")).toContain("await appendInboxAsync(final.run_id, final.status");
  const watch = readSrc("src/watch.ts");
  expect(count(watch, "appendInbox(")).toBe(0);
  expect(count(watch, "await appendInboxAsync(")).toBe(4);
  const tasks = readSrc("src/tasks.ts");
  expect(count(tasks, "await appendInboxAsync(final.run_id")).toBe(3);
  // 同步残余登记：briefing 同步收尾、gateway 同步 send 静默分支。
  expect(readSrc("src/briefing.ts")).toContain("appendInbox 同步残余不切");
  expect(readSrc("src/gateway.ts")).toContain("appendInbox 同步残余不切");
});

test("batch100D: atomicWriteJson 导出原语调用方 async 面已切（源码守卫）", () => {
  const dedup = readSrc("src/bot/dedupAndQuota.ts");
  expect(dedup).toContain("export async function withBotFileLockAsync<T>(");
  expect(dedup).toContain("async checkAndMarkAsync(");
  for (const name of ["tryConsumeUser", "refundUser", "recordUser", "tryReserveBudget", "settleBudget", "releaseBudget", "recordSpent"]) {
    expect(dedup, name).toContain(`async ${name}Async(`);
  }
  const botIndex = readSrc("src/bot/index.ts");
  expect(botIndex).toContain("await this.dedup.checkAndMarkAsync(dedupKey)");
  expect(botIndex).toContain("await this.quota.tryConsumeUserAsync(");
  expect(botIndex).toContain("await this.quota.tryReserveBudgetAsync(");
  expect(botIndex).toContain("await this.bridge.revokeGrantAsync(grantId)");
  expect(botIndex).toContain("revoke: revokePairingCodeAsync, bind: bindTelegramChatAsync");
  const bridge = readSrc("src/bot/approvalBridge.ts");
  expect(count(bridge, "await this.saveAsync()")).toBe(5);
  expect(bridge).toContain("await this.addAlwaysGrantAsync(grant)");
  expect(bridge).toContain("async revokeGrantAsync(");
  const notifier = readSrc("src/bot/notifier.ts");
  expect(count(notifier, "await this.commitNotifyAsync(")).toBe(4);
  expect(count(notifier, "await this.saveAsync()")).toBe(3);
  expect(notifier).not.toContain("atomicWriteJson(");
  const pairing = readSrc("src/bot/telegramPairing.ts");
  for (const name of ["saveTelegramAllowlist", "revokePairingCode", "bindTelegramChat"]) {
    expect(pairing, name).toContain(`export async function ${name}Async(`);
  }
  expect(pairing).toContain("await consumePairingCodeCoreAsync(home, text, chatId, senderId, policy, now)");
  expect(readSrc("src/bot/delivery.ts")).toContain("await atomicWriteJsonAsync(home, BOT_DELIVERY_FILE, target)");
  const directory = readSrc("src/connectors/directory.ts");
  expect(directory).toContain("await new ConnectorDirectoryStore(home).setAsync(record)");
  expect(directory).toContain("await new ConnectorDirectoryStore(home).removeAsync(connectorId)");
  expect(directory).toContain("await new ConnectorUsageStore(home).bumpAsync(call.connector, call.operation)");
  const registry = readSrc("src/connectors/registry.ts");
  expect(count(registry, "await new ConnectorAuthStore(home).setAsync(")).toBe(4);
  const templates = readSrc("src/templates.ts");
  expect(templates).toContain("export async function saveTemplateLedgerAsync(");
  expect(count(templates, "await saveTemplateLedgerAsync(home, ledger)")).toBe(5);
  expect(readSrc("src/voiceBridge.ts")).toContain("第 100 批登记");
});

test("batch100D: dedup/quota Async 双生落盘与判定一致", async () => {
  const home = tmpHome("nyra-b100-quota-");
  try {
    const dedup = new DedupStore(home);
    expect(await dedup.checkAndMarkAsync("k1")).toBe(false);
    expect(await dedup.checkAndMarkAsync("k1")).toBe(true);
    expect(existsSync(join(home, "bot-dedup.json"))).toBe(true);

    const quota = new QuotaStore(home);
    expect(await quota.tryConsumeUserAsync("u1", 1)).toBe(true);
    expect(await quota.tryConsumeUserAsync("u1", 1)).toBe(false);
    await quota.refundUserAsync("u1");
    expect(await quota.tryConsumeUserAsync("u1", 1)).toBe(true);
    const reservation = await quota.tryReserveBudgetAsync(10, { estimateUsd: 2 });
    expect(reservation).not.toBeNull();
    expect(reservation!.id).not.toBeNull();
    await quota.settleBudgetAsync(reservation!, 1.5);
    const second = await quota.tryReserveBudgetAsync(10, { estimateUsd: 2 });
    await quota.releaseBudgetAsync(second!);
    await quota.recordSpentAsync(0.5);
    await quota.recordSpentAsync(null);
    const disk = JSON.parse(readFileSync(join(home, "bot-quota.json"), "utf-8")) as {
      spentUsd: number; reservations: unknown[];
    };
    expect(disk.spentUsd).toBeCloseTo(2.0);
    expect(disk.reservations.length).toBe(0);
  } finally {
    cleanup(home);
  }
});

test("batch100D: approval revokeGrantAsync / telegram 配对 / delivery Async 落盘", async () => {
  const home = tmpHome("nyra-b100-bot-");
  try {
    writeFileSync(join(home, BOT_APPROVAL_GRANTS_FILE), JSON.stringify({
      version: 1,
      grants: { grant_x: { id: "grant_x", scope: "always", tool: "t", argsHash: "h" } },
    }), "utf-8");
    const bridge = new ApprovalBridge({
      home,
      policy: { approvalTimeoutMs: 1000 } as unknown as BotPolicy,
      send: async () => "1",
    });
    expect(await bridge.revokeGrantAsync("grant_x")).toBe(true);
    expect(await bridge.revokeGrantAsync("grant_x")).toBe(false);
    const grants = JSON.parse(readFileSync(join(home, BOT_APPROVAL_GRANTS_FILE), "utf-8")) as {
      grants: Record<string, unknown>;
    };
    expect(Object.keys(grants.grants).length).toBe(0);

    const policy = { owner: null } as unknown as BotPolicy;
    const rec = await issuePairingCodeAsync(home);
    const consumed = await consumePairingCodeAsync(home, rec.code, "12345", "12345", policy);
    expect(consumed).toEqual({ ok: true, role: "owner" });
    expect(loadTelegramAllowlist(home).chats.map((c) => c.chatId)).toEqual(["12345"]);
    // 码已作废，再消费不绑。
    const again = await consumePairingCodeAsync(home, rec.code, "999", "999", policy);
    expect(again.ok).toBe(false);
    expect(await unbindTelegramChatAsync(home, "12345")).toBe(true);
    expect(loadTelegramAllowlist(home).chats.length).toBe(0);

    const target = await setDeliverHereAsync(home, "777", "telegram", "owner-1", 123);
    expect(target.chatId).toBe("777");
    expect(getDeliverHere(home)?.chatId).toBe("777");
    expect(await clearDeliverHereAsync(home)).toBe(true);
    expect(getDeliverHere(home)).toBeNull();
    expect(await clearDeliverHereAsync(home)).toBe(false);
  } finally {
    cleanup(home);
  }
});

test("batch100D: connectors/templates Async 落盘与审计顺序面", async () => {
  const home = tmpHome("nyra-b100-conn-");
  try {
    const record = await installConnectorAsync(home, "gmail", "user-1");
    expect(record.connectorId).toBe("gmail");
    expect(isConnectorInstalled(home, "gmail")).toBe(true);
    // 重复安装幂等：同一条记录。
    const again = await installConnectorAsync(home, "gmail", "user-1");
    expect(again.installedAt).toBe(record.installedAt);

    const entry = await recordConnectorCallAsync(home, { connector: "gmail", operation: "list", records: 3 });
    expect(entry?.totalCalls).toBe(1);
    expect(getConnectorUsage(home, "gmail").operations["list"]).toBe(1);
    expect(await recordConnectorCallAsync(home, { connector: "nope", operation: "x" })).toBeNull();

    await markConnectorAuthorizedAsync(home, "gmail", "user-1", { tokenFingerprint: "fp1" });
    expect(peekConnectorState(home, "gmail", "user-1")).toBe("authorized");
    const usable = await ensureConnectorUsableAsync(home, "gmail", "user-1");
    expect(usable.ok).toBe(true);
    await markConnectorRevokedAsync(home, "gmail", "user-1");
    expect(peekConnectorState(home, "gmail", "user-1")).toBe("revoked");

    await uninstallConnectorAsync(home, "gmail", "user-1");
    expect(isConnectorInstalled(home, "gmail")).toBe(false);

    await saveTemplateLedgerAsync(home, { version: 1, templates: [] });
    expect(JSON.parse(readFileSync(join(home, TEMPLATES_FILE), "utf-8"))).toEqual({ version: 1, templates: [] });
  } finally {
    cleanup(home);
  }
});

test("batch100D: buildHandoffPackageAsync / showTaskAsync / deliverReadyBriefingAsync", async () => {
  const home = tmpHome("nyra-b100-runs-");
  try {
    const store = new RunStore(join(home, "runs"));
    const state = await store.createAsync("交接任务", "s", home, "readonly", 1);
    await store.appendEventAsync(state.run_id, "tool_result", { name: "read_file", ok: true });
    const pkg = await buildHandoffPackageAsync(home, state.run_id);
    expect(pkg.run_id).toBe(state.run_id);
    expect(pkg.task).toContain("交接任务");
    expect(pkg.steps).toEqual([{ tool: "read_file", ok: true }]);
    await expect(buildHandoffPackageAsync(home, "20260101-000000-abcdef")).rejects.toThrow("找不到运行");

    const [shownState, events] = await showTaskAsync(state.run_id, store);
    expect(shownState.run_id).toBe(state.run_id);
    expect(events.some((e) => e["type"] === "tool_result")).toBe(true);

    const delivered = await deliverReadyBriefingAsync(home, {
      name: "Nyra", roleName: "助手", goal: "帮忙", skills: [], tenets: [],
      permissions_note: "只读",
    });
    expect(delivered.runId).toBe("onboarding-default");
    expect(loadInbox(home).some((e) => e.run_id === "onboarding-default")).toBe(true);
  } finally {
    cleanup(home);
  }
});
