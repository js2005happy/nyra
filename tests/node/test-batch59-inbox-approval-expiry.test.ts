// tests/node/test-batch59-inbox-approval-expiry.test.ts — 第 59 批守卫（子任务 C）：
// inbox unread 上限（超限明示拒绝、不删旧 unread、不静默丢新条目）
// 与 approval-cards pending 过期（超 TTL 标 expired、过期不得批准）。
// 假 home + env 注入 + 时钟注入，不断墙钟。
import { test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  approvalCardExpiresAtMs, compactApprovalCards, createApprovalCard,
  decideApprovalCard, isApprovalCardExpired, pendingApprovalCards,
  readApprovalCards, sweepExpiredApprovalCards, type ApprovalCard,
} from "../../src/approval.ts";
import { appendInbox, formatUnreadInbox, loadInbox, markInboxRead } from "../../src/tasks.ts";
import { approvalCardTtlMs, inboxUnreadMax } from "../../src/resourceLimits.ts";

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

const T0 = Date.UTC(2026, 0, 1, 0, 0, 0);

// ---------------------------------------------------------------- inbox unread 上限

test("Batch59.inbox_unread_limit_rejects_explicitly_keeps_old_and_audits", () => {
  const home = tmp("nyra59-inbox-");
  withEnv({ NYRA_LIMIT_INBOX_UNREAD_MAX: "10" }, () => {
    for (let i = 0; i < 10; i++) {
      const r = appendInbox(`run-${i}`, "ok", `条目 ${i}`, home);
      expect(r.appended).toBe(true);
      expect(r.unread).toBe(i + 1);
      expect(r.limit).toBe(10);
      expect(r.overflowTotal).toBe(0);
    }
    // 第 11 条超限：明示拒绝，旧 unread 一条不删。
    const rejected = appendInbox("run-new", "failed", "新失败条目", home);
    expect(rejected.appended).toBe(false);
    expect(rejected.unread).toBe(10);
    expect(rejected.overflowTotal).toBe(1);
    const unread = loadInbox(home, true);
    expect(unread).toHaveLength(10);
    expect(unread.map((x) => x.run_id)).toEqual(
      Array.from({ length: 10 }, (_, i) => `run-${i}`),
    );
    // 不静默丢：账本内 overflow 审计行保原 run_id/原 status/摘要。
    const overflow = loadInbox(home).filter((x) => x.status === "inbox_overflow");
    expect(overflow).toHaveLength(1);
    expect(overflow[0]!.run_id).toBe("run-new");
    expect(overflow[0]!.read).toBe(true);
    expect(String(overflow[0]!.summary)).toContain("failed");
    expect(String(overflow[0]!.summary)).toContain("新失败条目");
    expect((overflow[0]!.overflow as Record<string, unknown>).rejected_status).toBe("failed");
    // 计数可见：未读列表尾行报被拒数。
    expect(formatUnreadInbox(home)).toContain("另有 1 条通知因未读上限被拒");
    // 再拒一条计数递增；标记已读后恢复入账。
    expect(appendInbox("run-new2", "ok", "又一条", home).overflowTotal).toBe(2);
    expect(markInboxRead(home)).toBe(10);
    const after = appendInbox("run-after", "ok", "恢复", home);
    expect(after.appended).toBe(true);
    expect(after.unread).toBe(1);
  });
});

test("Batch59.inbox_unread_limit_env_clamp_and_default", () => {
  withEnv({ NYRA_LIMIT_INBOX_UNREAD_MAX: undefined }, () => {
    expect(inboxUnreadMax()).toBe(1000);
  });
  // 写坏回默认、越界钳区间（resourceLimits 口径）。
  withEnv({ NYRA_LIMIT_INBOX_UNREAD_MAX: "abc" }, () => expect(inboxUnreadMax()).toBe(1000));
  withEnv({ NYRA_LIMIT_INBOX_UNREAD_MAX: "1" }, () => expect(inboxUnreadMax()).toBe(10));
  withEnv({ NYRA_LIMIT_INBOX_UNREAD_MAX: "99999999" }, () => expect(inboxUnreadMax()).toBe(10_000_000));
});

test("Batch59.inbox_unread_count_matches_load_semantics_bad_lines_kept", () => {
  const home = tmp("nyra59-inbox-bad-");
  // 9 条 unread + 坏行 + read 行：坏行不计数也不被删，read 不占名额。
  const lines: string[] = [];
  for (let i = 0; i < 9; i++) {
    lines.push(JSON.stringify({ run_id: `r${i}`, status: "ok", summary: "s", read: false, at: "2026-01-01T00:00:00Z" }));
  }
  lines.push("{坏行不是 JSON");
  lines.push(JSON.stringify({ run_id: "old", status: "ok", summary: "s", read: true, at: "2026-01-01T00:00:00Z" }));
  writeFileSync(join(home, "inbox.jsonl"), lines.join("\n") + "\n", "utf-8");
  withEnv({ NYRA_LIMIT_INBOX_UNREAD_MAX: "10" }, () => {
    expect(appendInbox("r9", "ok", "第十条", home).appended).toBe(true);
    expect(appendInbox("r10", "ok", "第十一条", home).appended).toBe(false);
  });
  expect(readFileSync(join(home, "inbox.jsonl"), "utf-8")).toContain("{坏行不是 JSON");
  expect(loadInbox(home, true)).toHaveLength(10);
});

// ---------------------------------------------------------------- approval-cards 过期

test("Batch59.approval_card_expires_at_and_ttl_env", () => {
  const home = tmp("nyra59-card-ttl-");
  withEnv({ NYRA_LIMIT_APPROVAL_CARD_TTL_MS: undefined }, () => {
    expect(approvalCardTtlMs()).toBe(15 * 60 * 1000);
    const card = createApprovalCard(home, { tool: "shell", summary: "跑命令", originDevice: "phone", now: T0 });
    expect(card.createdAt).toBe(new Date(T0).toISOString());
    expect(card.expiresAt).toBe(new Date(T0 + 15 * 60 * 1000).toISOString());
    expect(approvalCardExpiresAtMs(card)).toBe(T0 + 15 * 60 * 1000);
    expect(isApprovalCardExpired(card, T0 + 15 * 60 * 1000 - 1)).toBe(false);
    expect(isApprovalCardExpired(card, T0 + 15 * 60 * 1000)).toBe(true);
  });
  withEnv({ NYRA_LIMIT_APPROVAL_CARD_TTL_MS: "60000" }, () => {
    expect(approvalCardTtlMs()).toBe(60_000);
    const card = createApprovalCard(home, { tool: "shell", summary: "一分钟卡", originDevice: "phone", now: T0 });
    expect(card.expiresAt).toBe(new Date(T0 + 60_000).toISOString());
  });
  withEnv({ NYRA_LIMIT_APPROVAL_CARD_TTL_MS: "abc" }, () => expect(approvalCardTtlMs()).toBe(15 * 60 * 1000));
  withEnv({ NYRA_LIMIT_APPROVAL_CARD_TTL_MS: "1" }, () => expect(approvalCardTtlMs()).toBe(1000));
});

test("Batch59.approval_card_expired_cannot_be_decided", () => {
  const home = tmp("nyra59-card-exp-");
  const card = createApprovalCard(home, { tool: "shell", summary: "会过期", originDevice: "phone", now: T0 });
  const afterTtl = T0 + 15 * 60 * 1000;
  // 过期不得批准（也不得拒绝/停止）：decide 返回 null，卡标 expired 落盘。
  expect(decideApprovalCard(home, card.approvalId, "allowed", "user", afterTtl)).toBeNull();
  const stored = readApprovalCards(home).find((c) => c.approvalId === card.approvalId)!;
  expect(stored.status).toBe("expired");
  expect(stored.decidedAt).toBe(new Date(afterTtl).toISOString());
  expect(stored.decidedBy).toBeNull(); // 不冒充用户决定
  // expired 是终态：之后任何 decide 都改不动，pending 列表不含它。
  expect(decideApprovalCard(home, card.approvalId, "denied", "user", afterTtl + 1000)).toBeNull();
  expect(pendingApprovalCards(home, afterTtl + 1000)).toHaveLength(0);
  expect(readApprovalCards(home).find((c) => c.approvalId === card.approvalId)!.status).toBe("expired");
});

test("Batch59.approval_card_decide_before_expiry_still_works", () => {
  const home = tmp("nyra59-card-ok-");
  const card = createApprovalCard(home, { tool: "shell", summary: "未过期", originDevice: "phone", now: T0 });
  const decided = decideApprovalCard(home, card.approvalId, "allowed", "user", T0 + 60_000);
  expect(decided?.status).toBe("allowed");
  expect(decided?.decidedAt).toBe(new Date(T0 + 60_000).toISOString());
  // 终态不可迁出：TTL 之后 sweep 不动它。
  expect(sweepExpiredApprovalCards(home, T0 + 60 * 60 * 1000)).toBe(0);
  expect(readApprovalCards(home)[0]!.status).toBe("allowed");
});

test("Batch59.approval_card_pending_and_create_sweep_expired_legacy_cards", () => {
  const home = tmp("nyra59-card-legacy-");
  // 旧账本卡没有 expiresAt：按 createdAt+TTL 推导过期（Hub 口径）。
  const dir = join(home, ".nyra");
  mkdirSync(dir, { recursive: true });
  const legacy: ApprovalCard = {
    approvalId: "legacy-1", tool: "shell", summary: "旧卡", target: null,
    originDevice: "phone", status: "pending",
    createdAt: new Date(T0).toISOString(), decidedAt: null, decidedBy: null,
  };
  const fresh: ApprovalCard = { ...legacy, approvalId: "legacy-2", createdAt: new Date(T0 + 14 * 60 * 1000).toISOString() };
  writeFileSync(join(dir, "approval-cards.jsonl"), [legacy, fresh].map((c) => JSON.stringify(c)).join("\n") + "\n", "utf-8");
  const now = T0 + 15 * 60 * 1000;
  // pending 列表先收尾：旧卡标 expired 落盘、不出现；未过期卡保留。
  const pending = pendingApprovalCards(home, now);
  expect(pending.map((c) => c.approvalId)).toEqual(["legacy-2"]);
  expect(readApprovalCards(home).find((c) => c.approvalId === "legacy-1")!.status).toBe("expired");
  // create 同锁收尾：legacy-2（T0+14min 建、T0+29min 到期）到期后
  // 建新卡，旧 pending 一并标 expired。
  const later = T0 + 29 * 60 * 1000;
  createApprovalCard(home, { tool: "shell", summary: "新卡", originDevice: "phone", now: later });
  expect(readApprovalCards(home).find((c) => c.approvalId === "legacy-2")!.status).toBe("expired");
  expect(pendingApprovalCards(home, later)).toHaveLength(1);
  // 无账本时 pending/sweep 不建目录、不抛错。
  const empty = tmp("nyra59-card-empty-");
  expect(pendingApprovalCards(empty, now)).toEqual([]);
  expect(sweepExpiredApprovalCards(empty, now)).toBe(0);
  expect(existsSync(join(empty, ".nyra"))).toBe(false);
});

test("Batch59.approval_card_expired_is_terminal_for_compaction", () => {
  const home = tmp("nyra59-card-compact-");
  const dir = join(home, ".nyra");
  mkdirSync(dir, { recursive: true });
  const lines: string[] = [];
  // 12 张 expired 终态（决定时间递增）+ 1 张 pending：keep=10 时
  // expired 按终态只留最新 10，pending 全留（58 批同锁压缩不破坏）。
  for (let i = 0; i < 12; i++) {
    lines.push(JSON.stringify({
      approvalId: `exp-${i}`, tool: "shell", summary: "s", target: null,
      originDevice: "phone", status: "expired",
      createdAt: new Date(T0 + i * 1000).toISOString(),
      expiresAt: new Date(T0 + i * 1000 + 900_000).toISOString(),
      decidedAt: new Date(T0 + i * 1000 + 900_000).toISOString(), decidedBy: null,
    }));
  }
  lines.push(JSON.stringify({
    approvalId: "pend-1", tool: "shell", summary: "s", target: null,
    originDevice: "phone", status: "pending",
    createdAt: new Date(T0).toISOString(),
    expiresAt: new Date(T0 + 900_000).toISOString(),
    decidedAt: null, decidedBy: null,
  }));
  writeFileSync(join(dir, "approval-cards.jsonl"), lines.join("\n") + "\n", "utf-8");
  withEnv({ NYRA_LIMIT_APPROVAL_CARDS_KEEP: "10" }, () => {
    expect(compactApprovalCards(home)).toBe(2);
  });
  const cards = readApprovalCards(home);
  expect(cards.filter((c) => c.status === "expired")).toHaveLength(10);
  expect(cards.filter((c) => c.status === "pending")).toHaveLength(1);
  expect(cards.some((c) => c.approvalId === "exp-0")).toBe(false);
  expect(cards.some((c) => c.approvalId === "exp-11")).toBe(true);
});
