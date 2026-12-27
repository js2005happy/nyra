// tests/node/test-batch95-fsync-callers.test.ts — 第 95 批面 C。
//
// 94 批残余登记：约 60 处同步 scheduleCoalescedFsync 登记调用方。
// 本批 grep 全量分类（src 内同步登记调用点共 60 处，不含函数定义；
// 94 批已切的 8 处 async 登记不在此数内）：
//   - 直接处于 async 函数内 3 处（dreamHabits.atomicWrite0600Async、
//     proactivity.atomicWrite0600Async / appendJsonl0600Async）切
//     void scheduleCoalescedFsyncAsync；
//   - 无 async 双生、被生产 async 链（gateway/agent/bot/守护轮询等
//     长驻进程）共用的同步审计/账本/状态助手 47 处切同款：登记本身
//     只是排定时器、不阻塞，差别在 250ms 窗口到期刷盘走 fs/promises
//     不再 fsyncSync 堵事件循环，刷盘失败由 async 面 stderr 明示
//     （不再静默吞）；合并窗口/断电最多丢一个窗口/beforeExit 同步
//     兜底口径逐字不变，同步签名与返回值不变；
//   - 保留同步登记 10 处并在此登记清单：fsyncCoalesce
//     atomicWriteFileSync 核心同步 API 本身 1 处（async 等价走
//     async 登记），以及已有 async 双生的同步双生 9 处
//     （bot/computer.recordComputerActivity、costCaps/trustLadder/
//     writeGate/peer/team/handoverContract 的 append*Audit 同步版、
//     runs.RunStore.appendEvent、proactivity.appendJsonl0600）——
//     调用方选同步面即保留同步登记口径，async 链应走其 Async 双生。
// 同步版 scheduleCoalescedFsync 本身不删（核心 API + beforeExit
// 兜底 + 同步双生仍用）。
// 第 484 批例外：resume.ts 的 1 处切回同步登记（合计 50→49）。
// 它是同步 rename 整写后登记，async 面刷盘句柄开着期间下一次
// 同步 rename 覆盖在 Windows 上 EPERM 自锁（CI #1319，根因见
// src/resume.ts saveSubagentRegistry 注释）；同步登记同
// atomicWriteFileSync 口径。下方守卫单列断言防再切回 async。
import { test, expect, beforeEach } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  flushCoalescedFsync, flushCoalescedFsyncAsync, pendingCoalescedFsyncCount,
} from "../../src/fsyncCoalesce.ts";
import { appendGovernanceAudit } from "../../src/governance.ts";
import { appendCronIncident, cronIncidentsPath } from "../../src/cronMaturity.ts";
import { UsageLedger, USAGE_LEDGER_FILE } from "../../src/usageLedger.ts";
import { appendWatchAudit, watchAuditPath } from "../../src/watch.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const syncSites = (src: string) =>
  (src.match(/(?<![A-Za-z])scheduleCoalescedFsync\(/g) ?? []).length;
const asyncSites = (src: string) =>
  src.split("void scheduleCoalescedFsyncAsync(").length - 1;

/** 本批切换的文件及每文件切换处数（原合计 50，第 484 批 resume
 * 切回同步登记后合计 49，见文件头例外说明）。 */
const SWITCHED: Record<string, number> = {
  "src/accounts.ts": 1, "src/approval.ts": 1, "src/bot/dedupAndQuota.ts": 1,
  "src/bot/index.ts": 1, "src/businessRedlines.ts": 1, "src/components.ts": 1,
  "src/computerGuard.ts": 1, "src/connectors/registry.ts": 1,
  "src/cronMaturity.ts": 1, "src/dreamHabits.ts": 1,
  "src/gatewayClients.ts": 1, "src/gatewayPresence.ts": 1,
  "src/governance.ts": 1, "src/heartbeat.ts": 1, "src/hub.ts": 2,
  "src/intentVerdict.ts": 1, "src/interventions.ts": 1,
  "src/knowledge.ts": 1, "src/learning.ts": 1, "src/mcp.ts": 1,
  "src/mcpCost.ts": 1, "src/memory.ts": 2, "src/memoryGate.ts": 1,
  "src/memoryTidy.ts": 1, "src/mode.ts": 1, "src/modelSwitch.ts": 1,
  "src/orgSharing.ts": 1, "src/orgs.ts": 1, "src/phoneGuard.ts": 1,
  "src/policy.ts": 1, "src/proactivity.ts": 2,
  "src/scheduler.ts": 1, "src/scriptPreauth.ts": 1,
  "src/shadowSnapshots.ts": 2, "src/skillUsage.ts": 1,
  "src/smartApprovals.ts": 1, "src/soul.ts": 1, "src/sso.ts": 1,
  "src/telemetry.ts": 1, "src/threads.ts": 1, "src/usageLedger.ts": 1,
  "src/videoCall.ts": 1, "src/voiceCall.ts": 1, "src/watch.ts": 1,
  "src/workflowTriggers.ts": 1,
};

/** 保留同步登记的同步双生文件（每文件恰 1 处；proactivity 同步双生
 * 与已切换的 async 助手同文件，单列断言）。 */
const RETAINED_TWINS = [
  "src/bot/computer.ts", "src/costCaps.ts", "src/handoverContract.ts",
  "src/peer.ts", "src/runs.ts", "src/team.ts", "src/trustLadder.ts",
  "src/writeGate.ts",
];

beforeEach(async () => {
  await flushCoalescedFsyncAsync().catch(() => { /* 上一测的失败项清掉即可 */ });
  flushCoalescedFsync();
  expect(pendingCoalescedFsyncCount()).toBe(0);
});

test("batch95: 守卫——49 处已切 async 登记、同步登记只剩登记清单+484 例外", () => {
  let switchedTotal = 0;
  for (const [file, count] of Object.entries(SWITCHED)) {
    const src = readSrc(file);
    // 下限钉：同批其他面可能再给该文件加 async 双生登记，只增不减；
    // 同步登记处数下方精确钉，防切回同步。
    expect(asyncSites(src)).toBeGreaterThanOrEqual(count);
    // proactivity 保留同步双生 appendJsonl0600 的 1 处同步登记。
    expect(syncSites(src)).toBe(file === "src/proactivity.ts" ? 1 : 0);
    switchedTotal += count;
  }
  expect(switchedTotal).toBe(49);

  // 第 484 批例外：resume 同步 rename 整写后只许同步登记。
  const resume = readSrc("src/resume.ts");
  expect(syncSites(resume)).toBe(1);
  expect(asyncSites(resume)).toBe(0);

  for (const file of RETAINED_TWINS) {
    const src = readSrc(file);
    expect(syncSites(src)).toBe(1); // 同步双生保留同步登记
    expect(asyncSites(src)).toBeGreaterThanOrEqual(1); // 其 async 双生 94 批已切
  }

  const core = readSrc("src/fsyncCoalesce.ts");
  // 核心：同步版定义 + atomicWriteFileSync 内 1 处同步登记保留；
  // async 面定义保留（同步版不删）。
  expect(syncSites(core)).toBe(2);
  expect(core).toContain("export function scheduleCoalescedFsync(");
  expect(core).toContain("export function scheduleCoalescedFsyncAsync(");
});

test("batch95: 代表性审计/账本助手落盘且待刷可 async 刷清（窗口口径不变）", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b95-fsync-"));

  expect(appendGovernanceAudit(home, { action: "b95" })).toBe(true);
  expect(readFileSync(join(home, "governance-audit.jsonl"), "utf-8"))
    .toContain("\"b95\"");
  expect(pendingCoalescedFsyncCount()).toBe(1);
  expect(await flushCoalescedFsyncAsync(join(home, "governance-audit.jsonl"))).toBe(1);
  expect(pendingCoalescedFsyncCount()).toBe(0);

  expect(appendCronIncident(home, {
    kind: "missed", source: "workflow", workflow: "b95", count: 1,
  })).toBe(true);
  expect(readFileSync(cronIncidentsPath(home), "utf-8")).toContain("\"b95\"");
  expect(await flushCoalescedFsyncAsync(cronIncidentsPath(home))).toBe(1);

  const ledger = new UsageLedger(home);
  const snap = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, calls: 1 };
  expect(ledger.recordDelta(snap as never, null, null, null, "m")).not.toBeNull();
  expect(readFileSync(join(home, USAGE_LEDGER_FILE), "utf-8")).toContain("\"m\"");
  expect(await flushCoalescedFsyncAsync(join(home, USAGE_LEDGER_FILE))).toBe(1);

  appendWatchAudit(home, "b95", { ok: true });
  expect(readFileSync(watchAuditPath(home), "utf-8")).toContain("\"b95\"");
  expect(pendingCoalescedFsyncCount()).toBe(1);
  expect(await flushCoalescedFsyncAsync(watchAuditPath(home))).toBe(1);
  expect(pendingCoalescedFsyncCount()).toBe(0);
});
