// tests/node/test-batch58-ledgers.test.ts — 第 58 批守卫（实现 A）：
// 状态账本 P0 保留压缩（dry-runs / approval-cards / inbox /
// memory-proposals）、memory-tidy 崩溃安全、runs 启动清扫、
// 分段读者漏接。假 home 造账本、env 注入，不断墙钟。
import { test, expect } from "bun:test";
import {
  appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compactDryRuns, decideDryRun, listDryRuns, recordDryRun,
} from "../../src/governance.ts";
import {
  compactApprovalCards, createApprovalCard, decideApprovalCard, readApprovalCards,
} from "../../src/approval.ts";
import {
  appendInbox, compactInbox, loadInbox, markInboxRead,
} from "../../src/tasks.ts";
import {
  addProposalDrafts, readMemoryProposals, rejectMemoryProposal,
} from "../../src/memoryProposals.ts";
import { listGateRejections, rememberMemoryEntry } from "../../src/memoryGate.ts";
import { applyTidy, listTidyChanges, proposeTidy } from "../../src/memoryTidy.ts";
import { readScheduleReturns } from "../../src/scheduler.ts";
import { retentionStartupSweep } from "../../src/retention.ts";
import { RunStore } from "../../src/runs.ts";

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** vars 里 undefined = 删掉该 env。 */
function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const prev = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    prev.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of prev) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function expectMode600(path: string): void {
  if (process.platform === "win32") return; // Windows 无 POSIX 权限位
  expect(statSync(path).mode & 0o777).toBe(0o600);
}

const iso = (minute: number): string =>
  new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

// ---------------------------------------------------------------- dry-runs

function dryRow(i: number, status: string, pad = 0): string {
  return JSON.stringify({
    id: `dr_${String(i).padStart(4, "0")}`,
    at: iso(i), agent: "bot", kind: "task", action: `a${i}`, target: `t${i}`,
    reason: "r", estimatedCostUsd: null, status,
    decidedBy: status === "recorded" ? null : "cli",
    decidedAt: status === "recorded" ? null : iso(100 + i),
    ...(pad ? { pad: "x".repeat(pad) } : {}),
  });
}

test("Batch58.test_dry_runs_compact_keeps_recorded_bad_and_newest_terminal", () => {
  const home = tmp("nyra58-dry-");
  const lines: string[] = [];
  for (let i = 0; i < 15; i++) lines.push(dryRow(i, i % 2 ? "promoted" : "discarded"));
  for (let i = 20; i < 23; i++) lines.push(dryRow(i, "recorded"));
  lines.push("{坏行不是 JSON");
  lines.push(JSON.stringify({ status: "promoted", note: "无 id 行" }));
  lines.push(dryRow(30, "mystery")); // 未知 status 按非终态保留
  writeFileSync(join(home, "dry-runs.jsonl"), lines.join("\n") + "\n", { mode: 0o644 });

  const removed = withEnv({ NYRA_LIMIT_DRY_RUNS_KEEP: "10" }, () => compactDryRuns(home));
  expect(removed).toBe(5);
  const rows = listDryRuns(home);
  const terminal = rows.filter((r) => r.status === "promoted" || r.status === "discarded");
  expect(terminal.length).toBe(10);
  expect(terminal.map((r) => r.id)).toContain("dr_0014"); // 最新终态留
  expect(terminal.map((r) => r.id)).not.toContain("dr_0000"); // 最旧终态删
  expect(rows.filter((r) => r.status === "recorded").length).toBe(3); // recorded 全留
  const raw = readFileSync(join(home, "dry-runs.jsonl"), "utf-8");
  expect(raw).toContain("{坏行不是 JSON"); // 坏行不静默抹掉
  expect(raw).toContain("无 id 行");
  expect(raw).toContain("dr_0030"); // 未知 status 不删
  expectMode600(join(home, "dry-runs.jsonl"));
});

test("Batch58.test_dry_runs_keep_env_clamped_and_invalid_falls_back", () => {
  const home = tmp("nyra58-dry-clamp-");
  const lines = Array.from({ length: 15 }, (_, i) => dryRow(i, "discarded"));
  writeFileSync(join(home, "dry-runs.jsonl"), lines.join("\n") + "\n");
  // keep 设 1 被下限钳到 10，不把终态史清到只剩 1 条。
  expect(withEnv({ NYRA_LIMIT_DRY_RUNS_KEEP: "1" }, () => compactDryRuns(home))).toBe(5);
  expect(listDryRuns(home).length).toBe(10);
  // 写坏回默认 1000：不再删。
  expect(withEnv({ NYRA_LIMIT_DRY_RUNS_KEEP: "abc" }, () => compactDryRuns(home))).toBe(0);
  expect(listDryRuns(home).length).toBe(10);
});

test("Batch58.test_dry_runs_auto_compact_needs_size_and_saving", () => {
  // 小文件：终态超 keep 也不在 record 时全量重写（未超 1MiB 阈值）。
  const small = tmp("nyra58-dry-small-");
  writeFileSync(join(small, "dry-runs.jsonl"),
    Array.from({ length: 15 }, (_, i) => dryRow(i, "discarded")).join("\n") + "\n");
  withEnv({ NYRA_LIMIT_DRY_RUNS_KEEP: "10" }, () => {
    recordDryRun(small, { agent: "bot", kind: "task", action: "new", target: "x", reason: "r" });
  });
  expect(listDryRuns(small).filter((r) => r.status === "discarded").length).toBe(15);

  // 大文件且节省够：decide 后锁内压缩到 keep。
  const big = tmp("nyra58-dry-big-");
  const bigLines = Array.from({ length: 15 }, (_, i) => dryRow(i, "discarded", 80_000));
  bigLines.push(dryRow(50, "recorded"));
  writeFileSync(join(big, "dry-runs.jsonl"), bigLines.join("\n") + "\n");
  withEnv({ NYRA_LIMIT_DRY_RUNS_KEEP: "10" }, () => {
    decideDryRun(big, "dr_0050", "promoted", "cli");
  });
  const bigRows = listDryRuns(big);
  expect(bigRows.filter((r) => r.status !== "recorded").length).toBe(10);
  expect(bigRows.map((r) => r.id)).toContain("dr_0050"); // 刚决定的最新终态留

  // 大文件但节省不足（体积在 recorded 行上）：decide 不触发重写。
  const fat = tmp("nyra58-dry-fat-");
  const fatLines = Array.from({ length: 11 }, (_, i) => dryRow(i, "discarded"));
  for (let i = 20; i < 35; i++) fatLines.push(dryRow(i, "recorded", 80_000));
  writeFileSync(join(fat, "dry-runs.jsonl"), fatLines.join("\n") + "\n");
  withEnv({ NYRA_LIMIT_DRY_RUNS_KEEP: "10" }, () => {
    decideDryRun(fat, "dr_0020", "discarded", "cli");
  });
  expect(listDryRuns(fat).filter((r) => r.status === "discarded").length).toBe(12);
});

// ---------------------------------------------------------- approval-cards

function cardRow(i: number, status: string): string {
  return JSON.stringify({
    approvalId: `card-${i}`, tool: "shell", summary: `s${i}`, target: null,
    originDevice: "phone", status, createdAt: iso(i),
    decidedAt: status === "pending" ? null : iso(100 + i),
    decidedBy: status === "pending" ? null : "user",
  });
}

function seedCards(home: string, lines: string[]): string {
  const dir = join(home, ".nyra");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "approval-cards.jsonl");
  writeFileSync(path, lines.join("\n") + "\n", { mode: 0o644 });
  return path;
}

test("Batch58.test_approval_cards_compact_dedupes_keeps_pending_bad_newest", () => {
  const home = tmp("nyra58-cards-");
  const lines: string[] = [];
  for (let i = 0; i < 15; i++) {
    lines.push(cardRow(i, "pending")); // 每张终态卡都有一行旧 pending
    lines.push(cardRow(i, "allowed"));
  }
  lines.push(cardRow(20, "pending"));
  lines.push(cardRow(21, "pending"));
  lines.push("{坏行");
  const path = seedCards(home, lines);

  const removed = withEnv({ NYRA_LIMIT_APPROVAL_CARDS_KEEP: "10" }, () => compactApprovalCards(home));
  expect(removed).toBe(20); // 15 行重复 pending + 5 张最旧终态
  const cards = readApprovalCards(home);
  expect(cards.length).toBe(12);
  expect(cards.filter((c) => c.status === "pending").length).toBe(2);
  expect(cards.map((c) => c.approvalId)).toContain("card-14");
  expect(cards.map((c) => c.approvalId)).not.toContain("card-0");
  expect(readFileSync(path, "utf-8")).toContain("{坏行");
  expectMode600(path);
});

test("Batch58.test_approval_cards_auto_compact_hysteresis_and_decide_once", () => {
  // 终态只超 1 张：create 不全量重写（攒量不足）。
  const home = tmp("nyra58-cards-auto-");
  seedCards(home, Array.from({ length: 11 }, (_, i) => cardRow(i, "denied")));
  withEnv({ NYRA_LIMIT_APPROVAL_CARDS_KEEP: "10" }, () => {
    createApprovalCard(home, { tool: "shell", summary: "新卡", originDevice: "phone" });
  });
  expect(readApprovalCards(home).filter((c) => c.status === "denied").length).toBe(11);

  // 终态超得够多：create 写后压缩到 keep，pending 不受影响。
  const home2 = tmp("nyra58-cards-auto2-");
  seedCards(home2, Array.from({ length: 25 }, (_, i) => cardRow(i, "denied")));
  const card = withEnv({ NYRA_LIMIT_APPROVAL_CARDS_KEEP: "10" }, () =>
    createApprovalCard(home2, { tool: "shell", summary: "新卡", originDevice: "phone" }));
  const cards2 = readApprovalCards(home2);
  expect(cards2.filter((c) => c.status === "denied").length).toBe(10);
  expect(cards2.find((c) => c.approvalId === card.approvalId)?.status).toBe("pending");
  // 决定语义不变：第二次决定返回 null。
  expect(decideApprovalCard(home2, card.approvalId, "allowed")?.status).toBe("allowed");
  expect(decideApprovalCard(home2, card.approvalId, "denied")).toBeNull();
});

// -------------------------------------------------------------------- inbox

function inboxRow(i: number, read: boolean): string {
  return JSON.stringify({ run_id: `run-${i}`, status: "ok", summary: `s${i}`, read, at: iso(i) });
}

test("Batch58.test_inbox_compact_keeps_unread_bad_and_newest_read", () => {
  const home = tmp("nyra58-inbox-");
  const lines = [
    ...Array.from({ length: 15 }, (_, i) => inboxRow(i, true)),
    ...Array.from({ length: 3 }, (_, i) => inboxRow(20 + i, false)),
    "{坏行",
  ];
  const path = join(home, "inbox.jsonl");
  writeFileSync(path, lines.join("\n") + "\n", { mode: 0o644 });

  const removed = withEnv({ NYRA_LIMIT_INBOX_READ_KEEP: "10" }, () => compactInbox(home));
  expect(removed).toBe(5);
  const items = loadInbox(home);
  expect(items.length).toBe(13);
  expect(items.filter((i) => !i.read).length).toBe(3); // unread 全留
  expect(items.map((i) => i.run_id)).toContain("run-14");
  expect(items.map((i) => i.run_id)).not.toContain("run-0");
  expect(readFileSync(path, "utf-8")).toContain("{坏行");
  expectMode600(path);
});

test("Batch58.test_inbox_mark_read_semantics_and_trim", () => {
  const home = tmp("nyra58-inbox-mark-");
  const path = join(home, "inbox.jsonl");
  writeFileSync(path, [
    ...Array.from({ length: 15 }, (_, i) => inboxRow(i, false)),
    "{坏行",
  ].join("\n") + "\n");
  const counted = withEnv({ NYRA_LIMIT_INBOX_READ_KEEP: "10" }, () => markInboxRead(home));
  expect(counted).toBe(15); // 语义不变：返回标了几条
  const items = loadInbox(home);
  expect(items.length).toBe(10); // 标完顺手按 keep 裁 read
  expect(items.every((i) => i.read)).toBe(true);
  expect(items.map((i) => i.run_id)).toContain("run-14");
  expect(readFileSync(path, "utf-8")).toContain("{坏行"); // 坏行不再被整本重写抹掉
  // 无 unread：返回 0 且不重写。
  const before = readFileSync(path, "utf-8");
  expect(markInboxRead(home)).toBe(0);
  expect(readFileSync(path, "utf-8")).toBe(before);
});

test("Batch58.test_inbox_append_auto_compact_hysteresis", () => {
  const home = tmp("nyra58-inbox-append-");
  writeFileSync(join(home, "inbox.jsonl"),
    Array.from({ length: 11 }, (_, i) => inboxRow(i, true)).join("\n") + "\n");
  withEnv({ NYRA_LIMIT_INBOX_READ_KEEP: "10" }, () => appendInbox("run-new", "ok", "新", home));
  expect(loadInbox(home).filter((i) => i.read).length).toBe(11); // 只超 1 条不重写

  const home2 = tmp("nyra58-inbox-append2-");
  writeFileSync(join(home2, "inbox.jsonl"),
    Array.from({ length: 25 }, (_, i) => inboxRow(i, true)).join("\n") + "\n");
  withEnv({ NYRA_LIMIT_INBOX_READ_KEEP: "10" }, () => appendInbox("run-new", "ok", "新", home2));
  const items = loadInbox(home2);
  expect(items.filter((i) => i.read).length).toBe(10);
  expect(items.filter((i) => !i.read).map((i) => i.run_id)).toEqual(["run-new"]);
});

// ---------------------------------------------------------- memory-proposals

function proposalRow(i: number, status: string): Record<string, unknown> {
  return {
    id: `memp_${i.toString(16).padStart(12, "0")}`,
    scope: "user", category: "about_you", subject: `主题${i}`,
    content: `候选正文第${i}条`, evidenceQuotes: [`候选正文第${i}条`],
    evidenceSource: `候选正文第${i}条`, sourceSession: "s1", status,
    createdAt: iso(i), decidedAt: status === "pending" ? null : iso(100 + i),
    decisionReason: null, entryId: null, validUntil: null,
  };
}

function seedProposals(home: string, rows: Record<string, unknown>[]): void {
  writeFileSync(join(home, "memory-proposals.json"), JSON.stringify(rows, null, 2) + "\n");
}

test("Batch58.test_memory_proposals_write_time_trim_keeps_pending", () => {
  const home = tmp("nyra58-proposals-");
  seedProposals(home, [
    ...Array.from({ length: 15 }, (_, i) => proposalRow(i, i % 2 ? "confirmed" : "rejected")),
    ...Array.from({ length: 3 }, (_, i) => proposalRow(20 + i, "pending")),
  ]);
  const result = withEnv({ NYRA_LIMIT_MEMORY_PROPOSALS_KEEP: "10" }, () =>
    addProposalDrafts(home, "s2", [{
      category: "about_you", subject: "新主题", content: "全新的候选正文",
      evidenceQuotes: ["全新的候选正文"], evidenceSource: "全新的候选正文",
    }]));
  expect(result.added).toBe(1);
  expect(result.total).toBe(14); // 10 终态 + 4 pending
  const rows = readMemoryProposals(home);
  expect(rows.filter((p) => p.status === "pending").length).toBe(4);
  expect(rows.filter((p) => p.status !== "pending").length).toBe(10);
  expect(rows.map((p) => p.subject)).toContain("主题14");
  expect(rows.map((p) => p.subject)).not.toContain("主题0");
  expectMode600(join(home, "memory-proposals.json"));
});

test("Batch58.test_memory_proposals_keep_clamp_and_reject_trims", () => {
  const home = tmp("nyra58-proposals-clamp-");
  seedProposals(home, [
    ...Array.from({ length: 15 }, (_, i) => proposalRow(i, "rejected")),
    proposalRow(20, "pending"),
  ]);
  // keep 设 0 被下限钳到 10：拒绝落盘时终态裁到 10，不清光。
  const pendingId = `memp_${(20).toString(16).padStart(12, "0")}`;
  const outcome = withEnv({ NYRA_LIMIT_MEMORY_PROPOSALS_KEEP: "0" }, () =>
    rejectMemoryProposal(home, pendingId, "不要"));
  expect(outcome.ok).toBe(true);
  const rows = readMemoryProposals(home);
  expect(rows.length).toBe(10);
  expect(rows.find((p) => p.id === pendingId)?.status).toBe("rejected"); // 刚决定的最新终态留
});

// --------------------------------------------------------------- memory-tidy

test("Batch58.test_memory_tidy_rewrite_atomic_preserves_bad_and_old", () => {
  const home = tmp("nyra58-tidy-");
  const content = "铜陵职业技术学院工业机器人技术专业";
  for (let i = 0; i < 3; i++) {
    rememberMemoryEntry(home, {
      scope: "user", subject: `学籍-${i}`, content,
      sourceRefs: ["MEMORY.md"], status: "confirmed", evidenceQuotes: [content],
    }, `请记住：${content}`, { actor: "cli", now: new Date(2026, 11, 1 + i, 10, 0) });
  }
  expect(proposeTidy(home, { by: "cli" }).changes.length).toBe(2);
  // 账本里塞坏行与 20 条旧改动：rewrite 不裁剪、不抹坏行（Undo 依据全留）。
  const path = join(home, "memory-tidy.jsonl");
  const oldLines = Array.from({ length: 20 }, (_, i) => JSON.stringify({
    id: `old-change-${i}`, kind: "merged", entryId: `e${i}`, keptEntryId: "k",
    subject: "旧", before: "b", after: "a", at: iso(i), by: "cli", status: "undone",
  }));
  appendFileSync(path, "{坏行\n" + oldLines.join("\n") + "\n");

  expect(applyTidy(home, { by: "cli" })).toEqual({ applied: 2, skipped: 0 });
  const raw = readFileSync(path, "utf-8");
  expect(raw).toContain("{坏行");
  for (let i = 0; i < 20; i++) expect(raw).toContain(`old-change-${i}`);
  expect(listTidyChanges(home, 100).filter((c) => c.status === "applied").length).toBe(2);
  expectMode600(path);
  // 原子写不留 tmp 残骸。
  expect(readdirSync(home).filter((n) => n.includes(".tmp"))).toEqual([]);
});

// ------------------------------------------------------------- runs 启动清扫

test("Batch58.test_retention_sweep_prunes_terminal_runs_keeps_running", () => {
  const home = tmp("nyra58-retention-");
  const store = new RunStore(join(home, "runs"));
  const ids: string[] = [];
  for (let i = 0; i < 25; i++) {
    const st = store.create(`t${i}`, "s", home, "readonly", 1, "running");
    store.setStatus(st.run_id, "completed_unverified");
    ids.push(st.run_id);
  }
  const running = store.create("live", "s", home, "readonly", 1, "running");
  withEnv({ NYRA_LIMIT_DISK_FREE_MIN_MB: "0", NYRA_LIMIT_RUNS_KEEP: "10" }, () => {
    retentionStartupSweep(home);
  });
  const left = readdirSync(join(home, "runs"));
  expect(left.length).toBe(11); // 10 终态 + 1 running（非终态永不删）
  expect(left).toContain(running.run_id);
  expect(left).toContain(ids[ids.length - 1]);
  expect(left).not.toContain(ids[0]);
});

test("Batch58.test_retention_sweep_failure_never_blocks_startup", () => {
  const dir = tmp("nyra58-retention-bad-");
  const fileHome = join(dir, "not-a-dir");
  writeFileSync(fileHome, "x");
  withEnv({ NYRA_LIMIT_DISK_FREE_MIN_MB: "0" }, () => {
    expect(() => retentionStartupSweep(fileHome)).not.toThrow();
    expect(() => retentionStartupSweep(join(dir, "missing", "deep"))).not.toThrow();
  });
});

// --------------------------------------------------------------- 分段读者漏接

test("Batch58.test_gate_rejections_read_all_segments", () => {
  const home = tmp("nyra58-gate-seg-");
  const seg = join(home, "memory-gate-rejections.jsonl.000001");
  writeFileSync(seg, JSON.stringify({
    at: iso(1), action: "remember", reason: "secret:sk-key",
    detail: "旧段拒绝", subject: "旧", scope: "user",
  }) + "\n");
  // 当前段不存在时归档段仍要读（轮转后旧记录不凭空消失）。
  let rows = listGateRejections(home, 10);
  expect(rows.length).toBe(1);
  expect(rows[0]?.detail).toBe("旧段拒绝");
  writeFileSync(join(home, "memory-gate-rejections.jsonl"), JSON.stringify({
    at: iso(2), action: "remember", reason: "no-evidence",
    detail: "当前段拒绝", subject: "新", scope: "user",
  }) + "\n{坏行\n");
  rows = listGateRejections(home, 10);
  expect(rows.map((r) => r.detail)).toEqual(["当前段拒绝", "旧段拒绝"]); // 新在前，坏行跳过
});

test("Batch58.test_schedule_returns_read_all_segments", () => {
  const home = tmp("nyra58-sched-seg-");
  const dir = join(home, ".nyra");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "schedule-returns.jsonl.000001"), JSON.stringify({
    task: "旧任务", conversation_id: "c1", status: "ok", summary: "旧回执", at: iso(1),
  }) + "\n");
  // 当前段不存在时归档段仍要读。
  expect(readScheduleReturns(home).map((r) => r.task)).toEqual(["旧任务"]);
  writeFileSync(join(dir, "schedule-returns.jsonl"), JSON.stringify({
    task: "新任务", conversation_id: "c1", status: "ok", summary: "新回执", at: iso(2),
  }) + "\n{坏行\n");
  expect(readScheduleReturns(home).map((r) => r.task)).toEqual(["旧任务", "新任务"]);
});

// ------------------------------------------------------------------- 锁守卫

test("Batch58.test_ledger_writers_share_one_lock_each", () => {
  const src = (name: string): string =>
    readFileSync(join(import.meta.dir, "..", "..", "src", name), "utf-8");
  const count = (text: string, needle: string): number => text.split(needle).length - 1;

  // dry-runs：record/decide/compact 同一把 governance 锁。
  const governance = src("governance.ts");
  expect(count(governance, 'withFileLock(home, "governance"')).toBeGreaterThanOrEqual(3);
  expect(governance).toContain("compactDryRunsLocked(home, true)");
  expect(governance).toContain('limitFromEnv("DRY_RUNS_KEEP", 1000, 10,');

  // approval-cards：create/decide/compact 同一把 approval-cards 锁
  // （第 59 批 sweep/pending 过期收尾同锁，调用点 3→5）。
  const approval = src("approval.ts");
  expect(count(approval, "withApprovalCardsLock(home,")).toBe(5);
  expect(approval).toContain('withFileLock(join(home, ".nyra"), "approval-cards"');
  expect(approval).toContain('limitFromEnv("APPROVAL_CARDS_KEEP", 1000, 10,');

  // inbox：append/markRead/compact 同一把 inbox 锁。
  const tasks = src("tasks.ts");
  expect(count(tasks, 'withFileLock(h, "inbox"')).toBe(3);
  expect(tasks).toContain('limitFromEnv("INBOX_READ_KEEP", 1000, 10,');

  // memory-proposals：add/approve/reject 整段同锁 + 写时裁剪。
  const proposals = src("memoryProposals.ts");
  expect(count(proposals, "withProposalsLock(home,")).toBe(3);
  expect(proposals).toContain('"memory-proposals"');
  expect(proposals).toContain('limitFromEnv("MEMORY_PROPOSALS_KEEP", 1000, 10,');

  // memory-tidy：rewriteLedger 套锁 + atomicWriteFileSync sync 档，不开裁剪。
  const tidy = src("memoryTidy.ts");
  expect(tidy).toContain('withFileLock(resolveNyraHome(home), "memory-tidy"');
  expect(tidy).toContain("atomicWriteFileSync(path, mergeLedgerLines(raw, changes)");
  expect(tidy).toContain('durability: "sync"');
  expect(tidy).not.toContain("writeFileSync(path");

  // retention：启动清扫调用既有 pruneTerminalRuns。
  expect(src("retention.ts")).toContain("pruneTerminalRuns()");

  // 分段读者改读全部段。
  expect(src("memoryGate.ts")).toContain("readLedgerAllLines(path).lines");
  expect(src("scheduler.ts")).toContain("readLedgerAllLines(path).lines");

  // 本批触及文件不引入旧品牌子串（用户可见文字口径）。
  for (const name of [
    "governance.ts", "approval.ts", "tasks.ts", "memoryProposals.ts",
    "memoryTidy.ts", "retention.ts", "memoryGate.ts", "scheduler.ts",
  ]) {
    const added = src(name).split("\n").filter((l) => l.includes("第 58 批")).join("\n");
    expect(added.toLowerCase()).not.toContain("angel");
  }
  expect(existsSync(join(import.meta.dir, "test-batch58-ledgers.test.ts"))).toBe(true);
});
