// tests/node/test-batch40-unbounded-growth.test.ts — 无界增长守卫（第 40 批）。
// 纪律：长驻进程（Bot/网关/Hub）里按会话/聊天/任务索引的结构必须有上限，
// 超限 FIFO 淘汰且淘汰语义 fail-closed 或可重建；不断墙钟（第 33 批纪律）。
import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trimMapFifo, trimSetFifo } from "../../src/bounded.ts";
import { SessionQueue, SESSION_QUEUE_MAX_QUEUED } from "../../src/bot/sessionQueue.ts";
import { QuotaStore } from "../../src/bot/dedupAndQuota.ts";
import { ApprovalBridge, BOT_APPROVALS_FILE, BOT_APPROVAL_TERMINAL_KEEP } from "../../src/bot/approvalBridge.ts";
import { botPolicyFromConfig } from "../../src/bot/types.ts";
import { FullModeRequests, FULL_MODE_REQUESTS_MAX } from "../../src/fullModeRequests.ts";
import { compactHubLedgers, readHubTasks } from "../../src/hub.ts";
import { UsageLedger } from "../../src/usageLedger.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

test("trimMapFifo/trimSetFifo：最旧先淘汰，keep 护住的跳过", () => {
  const map = new Map([["a", 1], ["b", 2], ["c", 3], ["d", 4]]);
  trimMapFifo(map, 2, (k) => k === "a");
  expect([...map.keys()]).toEqual(["a", "d"]);
  const set = new Set(["a", "b", "c"]);
  trimSetFifo(set, 1);
  expect([...set.values()]).toEqual(["c"]);
  // 全部被护住时宁可超限，也不淘汰在用的。
  const kept = new Map([["x", 1], ["y", 2]]);
  trimMapFifo(kept, 1, () => true);
  expect(kept.size).toBe(2);
});

test("SessionQueue：单会话排队超限直接 full，不无界堆积", async () => {
  const q = new SessionQueue();
  let release!: () => void;
  const blocker = new Promise<void>((r) => { release = r; });
  const first = q.enqueue("s", async () => { await blocker; });
  const queued: Promise<string>[] = [];
  for (let i = 0; i < SESSION_QUEUE_MAX_QUEUED + 10; i++) {
    queued.push(q.enqueue("s", async () => {}));
  }
  expect(q.queuedDepth("s")).toBe(SESSION_QUEUE_MAX_QUEUED);
  release();
  expect(await first).toBe("done");
  const results = await Promise.all(queued);
  // 第 55 批：超限回 "full" 与 /stop 的 "cancelled" 分开，调用方明示排队已满。
  expect(results.filter((r) => r === "full").length).toBe(10);
  expect(results.filter((r) => r === "done").length).toBe(SESSION_QUEUE_MAX_QUEUED);
});

test("FullModeRequests：请求时先扫过期，超限淘汰最旧（fail-closed）", () => {
  let now = 1000;
  const reqs = new FullModeRequests({ ttlSeconds: 600, clock: () => now });
  const first = reqs.request("手机");
  for (let i = 0; i < FULL_MODE_REQUESTS_MAX; i++) reqs.request("手机");
  expect(reqs.list().length).toBe(FULL_MODE_REQUESTS_MAX);
  expect(reqs.decide(first.id, true)).toBeNull(); // 被淘汰 = 不存在，不放行
  now += 601;
  reqs.request("手机"); // 请求时扫掉全部过期
  expect(reqs.list().length).toBe(1);
});

test("QuotaStore 群聊分钟窗口：超限淘汰最旧，计数清零有界", () => {
  const home = tmpHome("nyra-b40-quota-");
  try {
    const quota = new QuotaStore(home);
    expect(quota.chatMinuteAllowed("chat-a", 1)).toBe(true);
    expect(quota.chatMinuteAllowed("chat-a", 1)).toBe(false);
    for (let i = 0; i < 10_001; i++) quota.chatMinuteAllowed(`chat-${i}`, 1);
    // chat-a 已被 FIFO 淘汰：本分钟计数清零（多放行一个窗口，写明在案）。
    expect(quota.chatMinuteAllowed("chat-a", 1)).toBe(true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("ApprovalBridge：终态项只留最新上限条，pending 永不淘汰", () => {
  const home = tmpHome("nyra-b40-approvals-");
  try {
    const approvals: Record<string, unknown> = {};
    for (let i = 0; i < BOT_APPROVAL_TERMINAL_KEEP + 5; i++) {
      approvals[`appr_${i}`] = {
        id: `appr_${i}`, sessionKey: "telegram:7", chatId: "7", threadId: null,
        tool: "write_file", summary: "写文件", argsHash: "abc",
        requestedBy: "1", requestedByRole: "owner", promptMessageId: null,
        createdAt: i, expiresAt: i + 60_000, status: "approved", decidedAt: i,
      };
    }
    approvals["appr_pending"] = {
      id: "appr_pending", sessionKey: "telegram:7", chatId: "7", threadId: null,
      tool: "write_file", summary: "写文件", argsHash: "abc",
      requestedBy: "1", requestedByRole: "owner", promptMessageId: null,
      createdAt: 0, expiresAt: Date.now() + 60_000, status: "pending",
    };
    writeFileSync(join(home, BOT_APPROVALS_FILE), JSON.stringify({ version: 1, approvals }), "utf-8");
    const policy = botPolicyFromConfig({ bot: { owner: "1", admins: ["2"], approval_timeout_ms: 60000 } });
    const bridge = new ApprovalBridge({ home, policy, send: async () => "1", audit: () => {} });
    bridge.sweepExpired();
    const saved = JSON.parse(readFileSync(join(home, BOT_APPROVALS_FILE), "utf-8")) as {
      approvals: Record<string, { status: string }>;
    };
    const items = Object.values(saved.approvals);
    expect(items.filter((i) => i.status !== "pending").length).toBe(BOT_APPROVAL_TERMINAL_KEEP);
    expect(saved.approvals["appr_pending"]?.status).toBe("pending");
    expect(saved.approvals["appr_0"]).toBeUndefined();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("compactHubLedgers：超阈值压缩，非终态全留、终态只留最新 N 条", () => {
  const home = tmpHome("nyra-b40-hub-");
  try {
    const dir = join(home, ".nyra");
    mkdirSync(dir, { recursive: true });
    const pad = "x".repeat(4096);
    const lines: string[] = [];
    for (let i = 0; i < 1200; i++) {
      lines.push(JSON.stringify({
        taskId: `task_${i}`, conversationId: "c", turnId: `t${i}`, targetDevice: "d",
        text: pad, startApp: null, fromDevice: null,
        createdAt: "2026-12-15T00:00:00.000Z", deadlineAt: "2026-12-15T00:15:00.000Z",
        status: "done", resultSummary: "ok", returnTo: null,
      }));
    }
    lines.push(JSON.stringify({
      taskId: "task_live", conversationId: "c", turnId: "tlive", targetDevice: "d",
      text: "还活着", startApp: null, fromDevice: null,
      createdAt: "2026-12-15T00:00:00.000Z", deadlineAt: "2026-12-15T00:15:00.000Z",
      status: "running", resultSummary: null, returnTo: null,
    }));
    writeFileSync(join(dir, "hub-tasks.jsonl"), lines.join("\n") + "\n", "utf-8");
    expect(compactHubLedgers(home, 10)).toBe(true);
    const tasks = readHubTasks(home);
    expect(tasks.length).toBe(11);
    expect(tasks.some((t) => t.taskId === "task_live" && t.status === "running")).toBe(true);
    expect(tasks.some((t) => t.taskId === "task_1199")).toBe(true);
    expect(tasks.some((t) => t.taskId === "task_0")).toBe(false);
    // 压完低于阈值：再调是 no-op。
    expect(compactHubLedgers(home, 10)).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("UsageLedger readAll 签名缓存：外部追加后下一次读见新行", () => {
  const home = tmpHome("nyra-b40-usage-");
  try {
    const ledger = new UsageLedger(home);
    const snap = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, calls: 1 };
    ledger.recordDelta(snap as never, null, null, null, "m");
    expect(ledger.readAll().length).toBe(1);
    expect(ledger.readAll().length).toBe(1);
    const today = new Date();
    const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    const month = date.slice(0, 7);
    const extra = JSON.stringify({
      date, month, prompt_tokens: 1, completion_tokens: 1, total_tokens: 2,
      calls: 1, spent_usd: null, model: "m", agent: null, row: null,
    });
    writeFileSync(ledger.file, readFileSync(ledger.file, "utf-8") + extra + "\n", "utf-8");
    expect(ledger.readAll().length).toBe(2);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
