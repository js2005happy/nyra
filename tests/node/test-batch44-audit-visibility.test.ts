// tests/node/test-batch44-audit-visibility.test.ts — 第 44 批任务簇 2：
// 审计追加可见性。审计丢了要当场可见（stderr 带账本名）、证据链缺失/
// 坏行判不完整、账本坏行并入 incomplete / fail-closed、重写保坏行。
// 全部用临时 home，不调模型、不联网、不断墙钟。
import { test, expect } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunStore, computeRunStats, verifyEvidenceChain } from "../../src/runs.ts";
import { appendGovernanceAudit, decideDryRun, listDryRuns, recordDryRun } from "../../src/governance.ts";
import { appendBotAudit } from "../../src/bot/index.ts";
import { recordAdmission } from "../../src/admission.ts";
import { UsageLedger, monthKeyString } from "../../src/usageLedger.ts";
import { McpCostTracker } from "../../src/mcpCost.ts";
import { countRecentActivity } from "../../src/computerGuard.ts";
import { countRecentPhoneActivity } from "../../src/phoneGuard.ts";
import { exportAudit, verifyAuditFile } from "../../src/costCaps.ts";
import { loadFriendBook, saveFriendBook } from "../../src/peerCard.ts";
import { issueFriendGrant, revokeFriendGrant, verifyFriendGrant } from "../../src/friendGrants.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** 捕获 fn 期间写到 stderr 的文本（审计警告走 stderr）。 */
function captureStderr<T>(fn: () => T): { result: T; stderr: string } {
  const original = process.stderr.write.bind(process.stderr);
  let buf = "";
  process.stderr.write = ((chunk: unknown) => { buf += String(chunk); return true; }) as typeof process.stderr.write;
  try {
    return { result: fn(), stderr: buf };
  } finally {
    process.stderr.write = original;
  }
}

function makeVerifiedRun(home: string, workdir: string) {
  const store = new RunStore(join(home, "runs"));
  const state = store.create("只读任务", "sess-1", workdir, "auto", 5, "running", "true");
  store.appendEvent(state.run_id, "tool_start", { id: "c1", name: "read_file" });
  store.appendEvent(state.run_id, "tool_result", { id: "c1", name: "read_file", ok: true });
  store.update(state.run_id, {
    verify_result: { exit_code: 0, passed: true, attempt: 1, tests_modified: false },
  });
  store.setStatus(state.run_id, "verified");
  return { store, runId: state.run_id, eventsPath: join(home, "runs", state.run_id, "events.jsonl") };
}

test("Batch44Audit.test_events_missing_fails_evidence_chain", () => {
  const home = tmpHome("nyra-b44-ev-");
  const workdir = tmpHome("nyra-b44-wd-");
  try {
    const { store, runId, eventsPath } = makeVerifiedRun(home, workdir);
    expect(verifyEvidenceChain(store, runId).passed).toBe(true);
    rmSync(eventsPath);
    const r = verifyEvidenceChain(store, runId);
    expect(r.passed).toBe(false);
    const c = r.checks.find((x) => x.name === "events-present");
    expect(c?.ok).toBe(false);
    expect(c?.detail).toContain("缺失");
    expect(store.readEventsWithMeta(runId)).toEqual({ events: [], missing: true, skipped: 0 });
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(workdir, { recursive: true, force: true });
  }
});

test("Batch44Audit.test_events_bad_line_fails_evidence_chain", () => {
  const home = tmpHome("nyra-b44-ev-");
  const workdir = tmpHome("nyra-b44-wd-");
  try {
    const { store, runId, eventsPath } = makeVerifiedRun(home, workdir);
    appendFileSync(eventsPath, "这不是 JSON\n{\"no_type\":true}\n");
    const r = verifyEvidenceChain(store, runId);
    expect(r.passed).toBe(false);
    const c = r.checks.find((x) => x.name === "events-present");
    expect(c?.ok).toBe(false);
    expect(c?.detail).toContain("2 行损坏");
    // 剩下的行本身仍闭合——失败来自不完整，不是配对。
    expect(r.checks.find((x) => x.name === "tool-calls-closed")?.ok).toBe(true);
    expect(store.readEventsWithMeta(runId).skipped).toBe(2);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(workdir, { recursive: true, force: true });
  }
});

test("Batch44Audit.test_compute_run_stats_missing_events_null_not_zero", () => {
  const home = tmpHome("nyra-b44-stats-");
  const workdir = tmpHome("nyra-b44-wd-");
  try {
    const store = new RunStore(join(home, "runs"));
    const state = store.create("只读任务", "sess-1", workdir, "auto", 5);
    // 合法只读运行：events.jsonl 存在（只有 run_started），计数是真 0。
    const present = computeRunStats(store, state.run_id, store.load(state.run_id));
    expect(present.toolCalls).toBe(0);
    expect(present.toolErrors).toBe(0);
    expect(present.runErrors).toBe(0);
    rmSync(join(home, "runs", state.run_id, "events.jsonl"));
    const missing = computeRunStats(store, state.run_id, store.load(state.run_id));
    expect(missing.toolCalls).toBeNull();
    expect(missing.toolErrors).toBeNull();
    expect(missing.runErrors).toBeNull();
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(workdir, { recursive: true, force: true });
  }
});

test("Batch44Audit.test_boolean_audit_failure_warns_stderr", () => {
  const home = tmpHome("nyra-b44-audit-");
  try {
    // 账本路径放符号链接：appendGovernanceAudit 拒绝写、回 false。
    const target = join(home, "elsewhere.jsonl");
    writeFileSync(target, "");
    symlinkSync(target, join(home, "governance-audit.jsonl"));
    const { result, stderr } = captureStderr(() =>
      appendGovernanceAudit(home, { action: "policy_created" }));
    expect(result).toBe(false);
    expect(stderr).toContain("审计写入失败（governance-audit.jsonl）");
    expect(readFileSync(target, "utf-8")).toBe("");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("Batch44Audit.test_void_and_entry_null_audit_failures_warn_stderr", () => {
  const home = tmpHome("nyra-b44-audit-");
  try {
    // void 型：bot-audit.jsonl 占成目录，追加必失败。
    mkdirSync(join(home, "bot-audit.jsonl"));
    const bot = captureStderr(() => appendBotAudit(home, {
      ts: new Date().toISOString(), channel: "test", session_key: "s", message_id: "m", outcome: "ok",
    }));
    expect(bot.stderr).toContain("审计写入失败（bot-audit.jsonl）");
    // entry|null 型：admission 账本占成目录，recordAdmission 回 null。
    mkdirSync(join(home, "admission-ledger.jsonl"));
    const adm = captureStderr(() =>
      recordAdmission(home, { kind: "token_issued", actor: "owner", subject: "alice" }));
    expect(adm.result).toBeNull();
    expect(adm.stderr).toContain("审计写入失败（admission-ledger.jsonl）");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("Batch44Audit.test_usage_bad_line_marks_incomplete", () => {
  const home = tmpHome("nyra-b44-usage-");
  try {
    const month = monthKeyString();
    const good = {
      date: `${month}-01`, month, prompt_tokens: 10, completion_tokens: 5,
      total_tokens: 15, calls: 1, spent_usd: 0.5, model: "m", agent: "bot-a", row: null,
    };
    writeFileSync(join(home, "usage_daily.jsonl"), JSON.stringify(good) + "\n坏行一行\n");
    const ledger = new UsageLedger(home);
    expect(ledger.readAllWithMeta().skipped).toBe(1);
    const total = ledger.monthTotal(month);
    expect(total.spentUsd).toBeCloseTo(0.5);
    expect(total.incomplete).toBe(true);
    expect(total.skipped).toBe(1);
    const byAgent = ledger.monthSpendByAgent(month);
    expect(byAgent.incomplete).toBe(true);
    expect(byAgent.skipped).toBe(1);
    expect(ledger.monthAgentTotal(month, "bot-a").incomplete).toBe(true);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("Batch44Audit.test_decide_dry_run_preserves_bad_lines", () => {
  const home = tmpHome("nyra-b44-dry-");
  try {
    const a = recordDryRun(home, { agent: "nyra", kind: "resume", action: "resume", target: "run-1", reason: "观察" });
    const path = join(home, "dry-runs.jsonl");
    appendFileSync(path, "坏行原样保留我\n{\"no_id\":true}\n");
    const decided = decideDryRun(home, a.id, "promoted", "owner");
    expect(decided.status).toBe("promoted");
    const text = readFileSync(path, "utf-8");
    expect(text).toContain("坏行原样保留我");
    expect(text).toContain('{"no_id":true}');
    expect(listDryRuns(home)[0]?.status).toBe("promoted");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("Batch44Audit.test_mcp_cost_bad_line_fail_closed_with_limit", () => {
  const home = tmpHome("nyra-b44-mcp-");
  try {
    const rec = {
      ts: new Date().toISOString(), server: "fake", tool: "echo",
      estimate_usd: 0.01, status: "called", total_usd_after: 0.01,
    };
    writeFileSync(join(home, "mcp_spend.jsonl"), JSON.stringify(rec) + "\n坏行\n");
    const tracker = new McpCostTracker(home);
    expect(tracker.totalUsdWithMeta()).toEqual({ totalUsd: 0.01, skipped: 1, incomplete: true });
    expect(tracker.monthTotalUsdWithMeta(monthKeyString()).incomplete).toBe(true);
    // 设了上限 + 账本坏行 → 无法证明没超上限，不放行。
    const blocked = tracker.checkBeforeCall(
      { mcp_cost_limit_usd: 100, mcp_tool_costs: { "fake.echo": 0.02 } }, "fake", "echo");
    expect(blocked.blocked).toContain("坏");
    expect(blocked.incomplete).toBe(true);
    // 没设上限 → 照常放行，但 stderr 警告。
    const open = captureStderr(() => tracker.checkBeforeCall(
      { mcp_tool_costs: { "fake.echo": 0.02 } }, "fake", "echo"));
    expect(open.result.blocked).toBeNull();
    expect(open.stderr).toContain("损坏");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("Batch44Audit.test_guard_bad_lines_count_toward_limit", () => {
  const home = tmpHome("nyra-b44-guard-");
  try {
    const now = Date.now();
    const old = new Date(now - 3_600_000).toISOString();
    writeFileSync(join(home, "computer-activity.jsonl"),
      JSON.stringify({ time: old, action: "click", result: "ok" }) + "\n坏行\n{\"action\":\"click\"}\n");
    // 窗口外好行不计，2 条坏行计入（fail-closed）。
    expect(countRecentActivity(home, 60_000, now)).toBe(2);
    writeFileSync(join(home, "phone-activity.jsonl"), "坏行\n");
    expect(countRecentPhoneActivity(home, 60_000, now)).toBe(1);
    // 账本存在但读不出来（占成目录）→ 远超上限，判定处拦下。
    rmSync(join(home, "computer-activity.jsonl"));
    mkdirSync(join(home, "computer-activity.jsonl"));
    expect(countRecentActivity(home, 60_000, now)).toBeGreaterThan(1_000_000);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("Batch44Audit.test_verify_audit_file_warns_skipped_bad", () => {
  const home = tmpHome("nyra-b44-verify-");
  try {
    writeFileSync(join(home, "governance-audit.jsonl"),
      JSON.stringify({ at: "2026-11-21T10:00:00.000Z", action: "policy_changed" }) + "\n坏行\n");
    const out = join(home, "audit-export.jsonl");
    exportAudit(home, { out });
    const check = verifyAuditFile(home, out);
    // 哈希链没断仍 ok，但坏行被跳过必须显式警告，不宣称完整。
    expect(check.ok).toBe(true);
    expect(check.sourceWarnings.some((w) => w.includes("governance-audit.jsonl") && w.includes("损坏"))).toBe(true);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("Batch44Audit.test_friend_grant_audit_failure_still_returns_token", () => {
  const home = tmpHome("nyra-b44-grant-");
  try {
    const now = new Date().toISOString();
    saveFriendBook(home, {
      version: 1,
      friends: [{
        name: "alice", url: "http://127.0.0.1:9/mcp", card_hash: "seed", circle: "default",
        tier: "readonly", outbound: "accepted", inbound: "accepted", blocked: false,
        code_hash: null, created_at: now, updated_at: now,
      }],
      circles: [{ name: "default", created_at: now }],
    } as ReturnType<typeof loadFriendBook>);
    // peer 审计账本占成目录：签发主账落盘后审计必失败。
    mkdirSync(join(home, "peer-audit.jsonl"));
    const issued = captureStderr(() => issueFriendGrant(home, "alice", ["card:read"], 30));
    expect(issued.stderr).toContain("审计写入失败（peer-audit.jsonl）");
    // token 照常返回且可用（grant 已落盘，不误判签发失败）。
    expect(verifyFriendGrant(home, issued.result.token)?.peer).toBe("alice");
    const revoked = captureStderr(() => revokeFriendGrant(home, issued.result.grant.id));
    expect(revoked.result.revoked).toBe(true);
    expect(revoked.stderr).toContain("审计写入失败（peer-audit.jsonl）");
    expect(verifyFriendGrant(home, issued.result.token)).toBeNull();
  } finally { rmSync(home, { recursive: true, force: true }); }
});
