// tests/node/test-batch119-async-twins.test.ts — 第 119 批。
// 钉住：gateway sessionView/settingsView budget 走 async 双生、
// caps 其余子命令双生（handleCapsAsync 全走 async 面）、governance
// 其余组双生（handleGovernanceAsync 全组走 async，audit export/verify
// 仍委托 handleAudit 残余）、modelSwitch 双生与 stats/cost async 面
// 切换（118 残余关闭）；同步版保留不删，文案/退出码/账本逐字一致。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  modelSwitchSummaryLine, modelSwitchSummaryLineAsync,
  readModelSwitchAudit, readModelSwitchAuditAsync,
  summarizeModelSwitches, summarizeModelSwitchesAsync,
} from "../../src/modelSwitch.ts";
import { handleStats, handleStatsAsync } from "../../src/statsCli.ts";
import { handleCost, handleCostAsync } from "../../src/costCli.ts";
import {
  assignTeamAsync, discardPauseAsync, getCap, getCapAsync, handleCaps, handleCapsAsync,
  listRelaxations, listRelaxationsAsync, setCapAsync,
} from "../../src/costCaps.ts";
import {
  appendDeploymentAudit, appendDeploymentAuditAsync, decideDryRunAsync,
  getAgentMode, getAgentModeAsync, getCurrentPolicy, getCurrentPolicyAsync,
  getMandateAsync, handleGovernance, handleGovernanceAsync, issueMandateAsync,
  listDeploymentAudit, listDeploymentAuditAsync, listDryRuns, listDryRunsAsync,
  listMandatesAsync, loadMandateStore, loadMandateStoreAsync, loadModeStoreAsync,
  loadPolicyStore, loadPolicyStoreAsync, publishPolicyAsync, recordDryRun,
  revalidateMandateAsync, revokeMandateAsync, setAgentModeAsync,
} from "../../src/governance.ts";
import { Gateway } from "../../src/gateway.ts";
import { UsageLedger } from "../../src/usageLedger.ts";
import { McpCostTracker } from "../../src/mcpCost.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (tag: string) => mkdtempSync(join(tmpdir(), `nyra-b119-${tag}-`));

async function capture(fn: () => number | Promise<number>): Promise<{ code: number; out: string }> {
  const orig = process.stdout.write.bind(process.stdout);
  const origLog = console.log;
  let out = "";
  process.stdout.write = ((chunk: string) => { out += chunk; return true; }) as typeof process.stdout.write;
  console.log = (...args: unknown[]) => { out += args.map(String).join(" ") + "\n"; };
  try {
    return { code: await fn(), out };
  } finally {
    process.stdout.write = orig;
    console.log = origLog;
  }
}

/** 归一随机 id 与时间戳后对照 sync/async 输出与账本。 */
function norm(text: string): string {
  return text
    .replace(/\b(?:md|cp|cr|dr)_[0-9a-f]{12}\b/g, "<id>")
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, "<ts>");
}

function auditActions(home: string): string[] {
  const path = join(home, "governance-audit.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf-8").trim().split("\n").filter(Boolean)
    .map((l) => String((JSON.parse(l) as Record<string, unknown>)["action"]));
}

test("batch119: modelSwitch 双生等价（坏行跳过/软链回空/聚合与文案）", async () => {
  const home = tmpHome("switch");
  try {
    const now = new Date();
    const iso = (d: Date) => d.toISOString();
    const earlier = new Date(now.getTime() - 60_000);
    const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 15, 12, 0, 0);
    const rows = [
      JSON.stringify({ at: iso(earlier), run_id: null, agent: "bot-a", from: "deepseek", to: "xai", trigger: "quota", kind: "rate_limit", status: 429, error: "boom" }),
      "这不是 JSON 坏行",
      JSON.stringify({ at: iso(now), from: "xai", to: "deepseek", trigger: "server", kind: "http_5xx", status: 500, error: "oops", handoff_id: "hq-1" }),
      JSON.stringify({ at: iso(lastMonth), from: "a", to: "b", trigger: "quota", kind: "rate_limit", status: 429, error: "" }),
      JSON.stringify({ from: "缺 at 的行", to: "b" }),
    ];
    writeFileSync(join(home, "model-switch-audit.jsonl"), rows.join("\n") + "\n");
    expect(await readModelSwitchAuditAsync(home)).toEqual(readModelSwitchAudit(home));
    expect(await readModelSwitchAuditAsync(home)).toHaveLength(3);
    expect(await summarizeModelSwitchesAsync(home, undefined, now))
      .toEqual(summarizeModelSwitches(home, undefined, now));
    expect((await summarizeModelSwitchesAsync(home, undefined, now)).count).toBe(2);
    expect(await modelSwitchSummaryLineAsync(home, now)).toBe(modelSwitchSummaryLine(home, now));
    expect(await modelSwitchSummaryLineAsync(home, now)).not.toBe("");
    // stats/cost async 面已切双生：含切换行时输出与同步逐字一致。
    const syncStats = await capture(() => handleStats(["--json"], home));
    const asyncStats = await capture(() => handleStatsAsync(["--json"], home));
    expect(asyncStats).toEqual(syncStats);
    expect(JSON.parse(asyncStats.out).model_switches.count).toBe(2);
    const syncCost = await capture(() => handleCost(["--show"], {}, "fake-1", { home }));
    const asyncCost = await capture(() => handleCostAsync(["--show"], {}, "fake-1", { home }));
    expect(asyncCost).toEqual(syncCost);
    const syncCostJson = await capture(() => handleCost(["--show", "--json"], {}, "fake-1", { home }));
    const asyncCostJson = await capture(() => handleCostAsync(["--show", "--json"], {}, "fake-1", { home }));
    expect(asyncCostJson).toEqual(syncCostJson);
  } finally { rmSync(home, { recursive: true, force: true }); }

  const empty = tmpHome("switch-empty");
  try {
    expect(await readModelSwitchAuditAsync(empty)).toEqual([]);
    expect(await modelSwitchSummaryLineAsync(empty)).toBe("");
    // 软链回空（与同步版同口径，不跟随）。
    const target = join(empty, "target.jsonl");
    writeFileSync(target, JSON.stringify({ at: new Date().toISOString(), from: "a", to: "b" }) + "\n");
    try {
      symlinkSync(target, join(empty, "model-switch-audit.jsonl"));
      expect(await readModelSwitchAuditAsync(empty)).toEqual([]);
      expect(readModelSwitchAudit(empty)).toEqual([]);
    } catch { /* 平台不支持软链时跳过这一断言 */ }
  } finally { rmSync(empty, { recursive: true, force: true }); }
});

async function capsSequence(home: string, useAsync: boolean): Promise<string[]> {
  const out: string[] = [];
  const run = async (args: string[]) => {
    const r = await capture(() => (useAsync ? handleCapsAsync(args, home) : handleCaps(args, home)));
    out.push(`${r.code}:${norm(r.out)}`);
    return r;
  };
  await run([]);
  await run(["set", "--scope", "agent:bot-a", "--day-usd", "1", "--day-tokens", "1000", "--reason", "测试上限"]);
  await run(["list"]);
  await run(["list", "--json"]);
  await run(["show", "--scope", "agent:bot-a"]);
  await run(["show", "--scope", "agent:bot-a", "--json"]);
  await run(["show", "--scope", "agent:nobody"]);
  await run(["check", "--agent", "bot-a"]);
  await run(["check", "--agent", "bot-a", "--json"]);
  await run(["assign-team", "--agent", "bot-a", "--team", "team-1"]);
  const paused = await run(["pause", "--agent", "bot-a", "--reason", "手动暂停"]);
  const pauseId = /cp_[0-9a-f]{12}/.exec(paused.out)?.[0] ?? "";
  expect(pauseId).not.toBe("");
  await run(["pauses"]);
  await run(["pauses", "--json"]);
  await run(["resume", pauseId]); // 无 --yes 回 2
  await run(["resume", pauseId, "--yes"]);
  const paused2 = await run(["pause", "--agent", "bot-a", "--reason", "再暂停"]);
  const pauseId2 = /cp_[0-9a-f]{12}/.exec(paused2.out)?.[0] ?? "";
  await run(["discard", pauseId2, "--yes"]);
  await run(["assign-team", "--agent", "bot-a", "--clear"]);
  await run(["set", "--scope", "agent:bot-a", "--day-usd", "2", "--reason", "放宽"]); // 放宽进证据链
  await run(["set", "--scope", "agent:bot-a", "--day-usd-null", "--day-tokens-null", "--reason", "删层"]);
  await run(["list"]);
  return out;
}

test("batch119: caps async 全子命令与同步输出/账本对照", async () => {
  const homeSync = tmpHome("caps-sync");
  const homeAsync = tmpHome("caps-async");
  try {
    const syncOut = await capsSequence(homeSync, false);
    const asyncOut = await capsSequence(homeAsync, true);
    expect(asyncOut).toEqual(syncOut);
    for (const file of ["cost-caps.json", "cost-pauses.json"]) {
      expect(norm(readFileSync(join(homeAsync, file), "utf-8")))
        .toBe(norm(readFileSync(join(homeSync, file), "utf-8")));
    }
    expect(auditActions(homeAsync)).toEqual(auditActions(homeSync));
    // 直接双生与错误文案。
    expect(await getCapAsync(homeAsync, "agent:bot-a")).toEqual(getCap(homeAsync, "agent:bot-a"));
    expect(await listRelaxationsAsync(homeAsync)).toEqual(listRelaxations(homeAsync));
    expect((await listRelaxationsAsync(homeAsync)).length).toBeGreaterThan(0);
    await expect(setCapAsync(homeAsync, "org", { dayUsd: 1, reason: "x" }))
      .rejects.toThrow("分层上限只剩 agent 层每日上限");
    await expect(setCapAsync(homeAsync, "agent:bot-a", { monthUsd: 1, reason: "x" }))
      .rejects.toThrow("月度上限已移除");
    await expect(setCapAsync(homeAsync, "agent:bot-a", { dayUsd: 1, reason: " " }))
      .rejects.toThrow("设上限须写原因（--reason）");
    await expect(assignTeamAsync(homeAsync, "Bad Agent", "team-1"))
      .rejects.toThrow("agent 必须是小写字母开头的 agent id");
    await expect(discardPauseAsync(homeAsync, "cp_000000000000", "cli"))
      .rejects.toThrow("找不到暂停记录 cp_000000000000");
    // 并发 setCapAsync 同锁串行：两层都落盘、不互相覆盖。
    await Promise.all([
      setCapAsync(homeAsync, "agent:bot-x", { dayUsd: 3, reason: "并发一" }),
      setCapAsync(homeAsync, "agent:bot-y", { dayUsd: 4, reason: "并发二" }),
    ]);
    expect((await getCapAsync(homeAsync, "agent:bot-x"))?.dayUsd).toBe(3);
    expect((await getCapAsync(homeAsync, "agent:bot-y"))?.dayUsd).toBe(4);
    await expect(handleCapsAsync(["bogus"], homeAsync)).rejects.toThrow("用法：nyra governance caps");
  } finally {
    rmSync(homeSync, { recursive: true, force: true });
    rmSync(homeAsync, { recursive: true, force: true });
  }
});

async function governanceSequence(home: string, useAsync: boolean): Promise<string[]> {
  const out: string[] = [];
  const run = async (args: string[]) => {
    const r = await capture(() => (useAsync ? handleGovernanceAsync(args, home) : handleGovernance(args, home)));
    out.push(`${r.code}:${norm(r.out)}`);
    return r;
  };
  await run([]);
  await run(["policy", "show"]);
  await run(["policy", "publish", "--reason", "第一版", "--deny", "Bash(git *)"]);
  await run(["policy", "list"]);
  await run(["policy", "list", "--json"]);
  const issued = await run(["mandate", "issue", "--scope", "agent:bot-a", "--issuer", "cli", "--allow", "Read(*)"]);
  const mandateId = /md_[0-9a-f]{12}/.exec(issued.out)?.[0] ?? "";
  expect(mandateId).not.toBe("");
  await run(["mandate", "list"]);
  await run(["mandate", "show", mandateId]);
  await run(["mandate", "revalidate", mandateId]); // current
  await run(["policy", "publish", "--reason", "第二版", "--deny", "Bash(rm *)"]);
  const renewed = await run(["mandate", "revalidate", mandateId]); // renewed
  const newId = /md_[0-9a-f]{12}/g.exec(renewed.out) ? (renewed.out.match(/md_[0-9a-f]{12}/g)?.[1] ?? "") : "";
  await run(["mode", "show", "--agent", "bot-a"]);
  await run(["mode", "set", "--agent", "bot-a", "auto"]); // 无 --yes 回 2
  await run(["mode", "set", "--agent", "bot-a", "auto", "--yes"]);
  await run(["mode", "show", "--agent", "bot-a", "--json"]);
  const dry = recordDryRun(home, { agent: "bot-a", kind: "task", action: "accept", target: "t1", reason: "评估" });
  await run(["dry-runs", "list"]);
  await run(["dry-runs", "show", dry.id]);
  await run(["dry-runs", "promote", dry.id]); // 无 --yes 回 2
  await run(["dry-runs", "promote", dry.id, "--yes"]);
  await run(["deploy", "上线", "v1", "--kind", "deploy"]);
  await run(["audit", "deployment"]);
  await run(["audit", "deployment", "--json"]);
  await run(["caps", "set", "--scope", "agent:bot-a", "--day-usd", "5", "--reason", "治理内设上限"]);
  await run(["caps", "list"]);
  if (newId) {
    await run(["mandate", "revoke", newId, "--reason", "不用了"]); // 无 --yes 回 2
    await run(["mandate", "revoke", newId, "--reason", "不用了", "--yes"]);
  }
  return out;
}

test("batch119: governance async 全组与同步输出/账本对照", async () => {
  const homeSync = tmpHome("gov-sync");
  const homeAsync = tmpHome("gov-async");
  try {
    const syncOut = await governanceSequence(homeSync, false);
    const asyncOut = await governanceSequence(homeAsync, true);
    expect(asyncOut).toEqual(syncOut);
    for (const file of ["governance-policy.json", "governance-mandates.json", "governance-modes.json", "dry-runs.jsonl", "cost-caps.json"]) {
      expect(norm(readFileSync(join(homeAsync, file), "utf-8")), file)
        .toBe(norm(readFileSync(join(homeSync, file), "utf-8")));
    }
    expect(auditActions(homeAsync)).toEqual(auditActions(homeSync));
    // 直接双生等价。
    expect(await loadPolicyStoreAsync(homeAsync)).toEqual(loadPolicyStore(homeAsync));
    expect(await loadMandateStoreAsync(homeAsync)).toEqual(loadMandateStore(homeAsync));
    expect((await loadModeStoreAsync(homeAsync)).modes["bot-a"]?.mode).toBe("auto");
    expect(await getCurrentPolicyAsync(homeAsync)).toEqual(getCurrentPolicy(homeAsync));
    expect(await getAgentModeAsync(homeAsync, "bot-a")).toBe(getAgentMode(homeAsync, "bot-a"));
    expect(await listDryRunsAsync(homeAsync)).toEqual(listDryRuns(homeAsync));
    expect(await listDeploymentAuditAsync(homeAsync)).toEqual(listDeploymentAudit(homeAsync));
    const mandates = await listMandatesAsync(homeAsync);
    expect(mandates.length).toBeGreaterThan(0);
    expect(await getMandateAsync(homeAsync, mandates[0]!.id)).toEqual(mandates[0]);
    await expect(getMandateAsync(homeAsync, "md_000000000000")).rejects.toThrow("找不到授权 md_000000000000");
    await expect(decideDryRunAsync(homeAsync, "dr_000000000000", "promoted", "cli"))
      .rejects.toThrow("找不到干跑记录 dr_000000000000");
    expect(await appendDeploymentAuditAsync(homeAsync, { action: "upgrade", note: "升级一笔" })).toBe(true);
    expect(appendDeploymentAudit(homeAsync, { action: "upgrade", note: "  " })).toBe(false);
    expect(await appendDeploymentAuditAsync(homeAsync, { action: "upgrade", note: "  " })).toBe(false);
    // publish 锁内 async：版本号递增、受影响授权集照常算。
    const issued = await issueMandateAsync(homeAsync, { scope: "global", issuer: "cli" });
    const published = await publishPolicyAsync(homeAsync, { reason: "第三版" });
    expect(published.policy.version).toBe(4);
    expect(published.affectedMandates).toContain(issued.id);
    const outcome = await revalidateMandateAsync(homeAsync, issued.id);
    expect(outcome.result).toBe("renewed");
    await expect(revokeMandateAsync(homeAsync, outcome.mandate.id, "")).rejects.toThrow("撤销授权须写原因");
    expect((await revokeMandateAsync(homeAsync, outcome.mandate.id, "收尾")).status).toBe("revoked");
    await expect(revalidateMandateAsync(homeAsync, outcome.mandate.id)).rejects.toThrow("已撤销");
    expect(await setAgentModeAsync(homeAsync, "bot-a", "observe", "cli")).toBe("observe");
    await expect(handleGovernanceAsync(["bogus"], homeAsync)).rejects.toThrow("用法：nyra governance");
  } finally {
    rmSync(homeSync, { recursive: true, force: true });
    rmSync(homeAsync, { recursive: true, force: true });
  }
});

test("batch119: governance 损坏账本 async 双生 fail-closed（备份+文案）", async () => {
  const home = tmpHome("gov-corrupt");
  try {
    writeFileSync(join(home, "governance-policy.json"), "{坏了");
    await expect(loadPolicyStoreAsync(home)).rejects.toThrow("governance-policy.json 损坏，已备份，请检查后恢复");
    expect(readdirSync(home).some((n) => n.startsWith("governance-policy.json.corrupt-"))).toBe(true);
    writeFileSync(join(home, "governance-mandates.json"), JSON.stringify({ version: 2 }));
    await expect(loadMandateStoreAsync(home)).rejects.toThrow("governance-mandates.json 格式无效，已备份");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch119: gateway settings/session budget async 行为等价", async () => {
  const home = tmpHome("gateway");
  try {
    new UsageLedger(home).recordDelta(
      { prompt_tokens: 100, completion_tokens: 0, total_tokens: 100, calls: 1 } as never,
      null, 0.5, null, "fake-1",
    );
    await new McpCostTracker(home).recordAsync("s", "a", 0.25, "called");
    const gw = new Gateway({ home, workdir: home, host: "127.0.0.1", port: 0, config: {} });
    const syncView = gw.settingsView();
    const asyncView = await gw.settingsViewAsync();
    expect(asyncView).toEqual(syncView);
    expect((asyncView["budget"] as Record<string, unknown>)["monthly_spent_usd"]).toBeCloseTo(0.75);
    const session = await gw.sessionViewAsync("no-such-session");
    expect(session["budget"]).toEqual(await gw.budgetSummaryAsync());
    const applied = await gw.applySettingsAsync({ max_turns: 33 });
    expect((applied["general"] as Record<string, unknown>)["max_turns"]).toBe(33);
    expect(applied["budget"]).toEqual(await gw.budgetSummaryAsync());
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch119: 源码守卫——async 面已切双生、同步版保留、残余登记", () => {
  const gw = readSrc("src/gateway.ts");
  expect(gw).toContain("await this.budgetSummaryAsync())");
  expect(gw).toContain("async settingsViewAsync()");
  expect(gw).toContain("settingsViewWithBudget(budget: Record<string, unknown>)");
  expect(gw).toContain("this.sendJson(res, 200, await this.settingsViewAsync())");
  expect(gw).toContain("const settings = await this.settingsViewAsync()");
  expect(gw).toContain("return this.settingsViewAsync()");
  // 同步契约保留。
  expect(gw).toContain("settingsView(): Record<string, unknown>");
  expect(gw).toContain("budgetSummary(): Record<string, unknown>");

  const caps = readSrc("src/costCaps.ts");
  const capsAsync = caps.slice(caps.indexOf("export async function handleCapsAsync"));
  for (const name of ["setCapAsync", "listCapsAsync", "getCapAsync", "evaluateTieredCapsAsync",
    "assignTeamAsync", "pauseForCapAsync", "resumePauseAsync", "discardPauseAsync", "listPausesAsync"]) {
    expect(capsAsync, name).toContain(name);
  }
  expect(capsAsync).not.toContain("return handleCaps(args, home)");
  expect(caps).toContain('acquireFileLockAsync(home, "cost-caps"');
  expect(caps).toContain('acquireFileLockAsync(home, "cost-pauses"');
  expect(caps).toContain("export function handleCaps(args: string[], home: string): number");

  const gov = readSrc("src/governance.ts");
  const govAsync = gov.slice(gov.indexOf("export async function handleGovernanceAsync"),
    gov.indexOf("export function handleGovernance("));
  for (const name of ["publishPolicyAsync", "getCurrentPolicyAsync", "loadPolicyStoreAsync",
    "issueMandateAsync", "listMandatesAsync", "getMandateAsync", "revalidateMandateAsync",
    "revokeMandateAsync", "getAgentModeAsync", "setAgentModeAsync", "listDryRunsAsync",
    "decideDryRunAsync", "handleDeployAsync", "handleDeploymentAuditAsync", "handleCapsAsync"]) {
    expect(govAsync, name).toContain(name);
  }
  // audit export/verify 第 120 批已切双生（原残余委托）。
  expect(govAsync).toContain("return handleAuditAsync(rest, home); // 120");
  expect(govAsync).not.toContain("return handleGovernance(args, home)");
  // publish 锁内已改 async 版（本批二选一：改 async，非登记残余）。
  expect(gov).toContain("preparePublishPolicyLockedAsync");
  expect(gov).toContain('acquireFileLockAsync(home, "governance"');
  const publishAsync = gov.slice(gov.indexOf("export async function publishPolicyAsync"),
    gov.indexOf("/** 受影响工单筛选核"));
  expect(publishAsync).not.toContain("withFileLock(");
  expect(gov).toContain("export function handleGovernance(args: string[], home: string): number");

  const stats = readSrc("src/statsCli.ts");
  expect(stats).toContain("await modelSwitchSummaryLineAsync(home, now)");
  expect(stats).toContain("await summarizeModelSwitchesAsync(home, month, now)");
  const cost = readSrc("src/costCli.ts");
  expect(cost).toContain("await modelSwitchSummaryLineAsync(home)");
  expect(cost).toContain("await summarizeModelSwitchesAsync(home, month)");
  const ms = readSrc("src/modelSwitch.ts");
  for (const name of ["readModelSwitchAuditAsync", "summarizeModelSwitchesAsync", "modelSwitchSummaryLineAsync"]) {
    expect(ms).toContain(`export async function ${name}`);
  }
  expect(ms).toContain("export function readModelSwitchAudit(home: string)");
});
