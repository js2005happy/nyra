// tests/node/test-batch84-multimodel-fifo.test.ts — 第 84 批子任务 D
// 守卫：multi_model 跨进程 FIFO 公平（81 批计数租约残余「轮询
// 先到先得、后到进程可抢空位、饥饿无界」收尾）。计数租约先领
// 排队票据（dir/queue，锁内发序号），只有排位 < 空位数的票据能
// 占格；死 pid/过期票据回收防死等，截止撤票不留幽灵队首。
// 默认关零变化、不写任何文件。外来等待者用预置票据文件模拟。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { research } from "../../src/multiModel.ts";
import { acquireCountingFileLease } from "../../src/agentGateLease.ts";

const CONFIG = (dir: string) => ({ dir, ttlMs: 30_000, pollMs: 25 });
const LABEL = "多模型调用";

function seedTicket(dir: string, seq: number, pid: number, opts?: { corrupt?: boolean; ageMs?: number }): string {
  const queueDir = join(dir, "queue");
  mkdirSync(queueDir, { recursive: true });
  const path = join(queueDir, `${String(seq).padStart(16, "0")}-${pid}-f00d${seq}.json`);
  writeFileSync(path, opts?.corrupt ? "不是 JSON{{{" : JSON.stringify({ pid, token: `f00d${seq}`, seq }), "utf-8");
  if (opts?.ageMs) {
    const past = new Date(Date.now() - opts.ageMs);
    utimesSync(path, past, past);
  }
  return path;
}

function ticketNames(dir: string): string[] {
  const queueDir = join(dir, "queue");
  if (!existsSync(queueDir)) return [];
  return readdirSync(queueDir).filter((n) => n.endsWith(".json")).sort();
}

function leaseNames(dir: string): string[] {
  return readdirSync(dir).filter((n) => n.endsWith(".json")).sort();
}

async function waitFor(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`等不到：${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

function withEnv(vars: Record<string, string>, fn: () => Promise<void>): Promise<void> {
  const saved = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    saved.set(k, process.env[k]);
    process.env[k] = v;
  }
  return fn().finally(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

test("Batch84Fifo.test_free_slot_not_stolen_ahead_of_queued_ticket", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b84-fifo-"));
  try {
    // 队首票据在排（内容损坏也算，序/pid 在文件名里）、cap=1 且
    // 空位闲置：后到者不许抢，到截止记失败且不建租约、撤自己的票。
    const head = seedTicket(dir, 1, process.pid, { corrupt: true });
    await expect(acquireCountingFileLease({
      cap: 1, deadlineMs: Date.now() + 200, config: CONFIG(dir), label: LABEL,
    })).rejects.toThrow(/跨进程多模型调用并发已满/);
    expect(leaseNames(dir)).toEqual([]);
    expect(ticketNames(dir)).toEqual([basename(head)]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch84Fifo.test_dead_pid_and_expired_tickets_pruned", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b84-fifo-"));
  try {
    const dead = seedTicket(dir, 1, 2_147_483_646);
    const first = await acquireCountingFileLease({
      cap: 1, deadlineMs: Date.now() + 5_000, config: CONFIG(dir), label: LABEL,
    });
    expect(existsSync(dead)).toBe(false);
    first.release();
    // pid 活着但 mtime 早已过票据 TTL（pollMs=25 时 TTL 5s）：回收。
    const stale = seedTicket(dir, 1, process.pid, { ageMs: 60_000 });
    const second = await acquireCountingFileLease({
      cap: 1, deadlineMs: Date.now() + 5_000, config: CONFIG(dir), label: LABEL,
    });
    expect(existsSync(stale)).toBe(false);
    second.release();
    expect(ticketNames(dir)).toEqual([]);
    expect(leaseNames(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch84Fifo.test_waiters_admitted_in_ticket_order", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b84-fifo-"));
  try {
    const holder = await acquireCountingFileLease({
      cap: 1, deadlineMs: Date.now() + 5_000, config: CONFIG(dir), label: LABEL,
    });
    const order: string[] = [];
    const waiter = (name: string) => acquireCountingFileLease({
      cap: 1, deadlineMs: Date.now() + 10_000, config: CONFIG(dir), label: LABEL,
    }).then(async (lease) => {
      order.push(name);
      await new Promise((r) => setTimeout(r, 50));
      lease.release();
    });
    const a = waiter("a");
    await waitFor(() => ticketNames(dir).length === 1, "a 领票");
    const b = waiter("b");
    await waitFor(() => ticketNames(dir).length === 2, "b 领票");
    holder.release();
    await Promise.all([a, b]);
    expect(order).toEqual(["a", "b"]);
    expect(ticketNames(dir)).toEqual([]);
    expect(leaseNames(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch84Fifo.test_cap_parallelism_admits_first_free_ranks_only", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b84-fifo-"));
  try {
    // cap=2、队首 1 张票：空位 2，后到者排位 1 < 2 可占（队首
    // 仍留一个空位），不被无谓挡住。
    seedTicket(dir, 1, process.pid);
    const lease = await acquireCountingFileLease({
      cap: 2, deadlineMs: Date.now() + 5_000, config: CONFIG(dir), label: LABEL,
    });
    lease.release();
    // 队首 2 张票占满 2 个空位排位：后到者排位 2 不 < 2，挡住。
    seedTicket(dir, 2, process.pid);
    await expect(acquireCountingFileLease({
      cap: 2, deadlineMs: Date.now() + 200, config: CONFIG(dir), label: LABEL,
    })).rejects.toThrow(/跨进程多模型调用并发已满/);
    expect(leaseNames(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch84Fifo.test_deadline_drops_ticket_no_ghost_head", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b84-fifo-"));
  try {
    const holder = await acquireCountingFileLease({
      cap: 1, deadlineMs: Date.now() + 5_000, config: CONFIG(dir), label: LABEL,
    });
    await expect(acquireCountingFileLease({
      cap: 1, deadlineMs: Date.now() + 150, config: CONFIG(dir), label: LABEL,
    })).rejects.toThrow(/跨进程多模型调用并发已满/);
    // 截止已撤票：队列无残留，释放后下一位立即能进（无幽灵队首）。
    expect(ticketNames(dir)).toEqual([]);
    holder.release();
    const next = await acquireCountingFileLease({
      cap: 1, deadlineMs: Date.now() + 1_000, config: CONFIG(dir), label: LABEL,
    });
    next.release();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch84Fifo.test_pruned_waiter_requeues_at_back", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b84-fifo-"));
  try {
    const holder = await acquireCountingFileLease({
      cap: 1, deadlineMs: Date.now() + 5_000, config: CONFIG(dir), label: LABEL,
    });
    const order: string[] = [];
    const waiter = (name: string) => acquireCountingFileLease({
      cap: 1, deadlineMs: Date.now() + 10_000, config: CONFIG(dir), label: LABEL,
    }).then(async (lease) => {
      order.push(name);
      await new Promise((r) => setTimeout(r, 50));
      lease.release();
    });
    const a = waiter("a");
    await waitFor(() => ticketNames(dir).length === 1, "a 领票");
    const aTicket = join(dir, "queue", ticketNames(dir)[0]!);
    const b = waiter("b");
    await waitFor(() => ticketNames(dir).length === 2, "b 领票");
    // 模拟 a 的票被当过期回收：a 恢复后重领排队尾，b 先占格。
    rmSync(aTicket, { force: true });
    await waitFor(() => ticketNames(dir).length === 2, "a 重领票");
    holder.release();
    await Promise.all([a, b]);
    expect(order).toEqual(["b", "a"]);
    expect(ticketNames(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch84Fifo.test_lease_off_by_default_writes_nothing", async () => {
  const base = mkdtempSync(join(tmpdir(), "nyra-b84-fifo-"));
  const leaseBase = join(base, "never-created");
  try {
    const factory = (name: string, model: string | null) => ({
      name, model: model ?? "default", baseUrl: "https://fake.invalid",
      hasCredentials: () => true,
      listModels: async () => [],
      redact: (t: string) => t,
      chat: async () => ({ choices: [{ message: { content: `${name} 的回答`, tool_calls: [] } }] }),
    });
    await withEnv({
      NYRA_LIMIT_AGENT_GATE_LEASE: "0",
      NYRA_AGENT_GATE_LEASE_DIR: leaseBase,
    }, async () => {
      const report = await research(["a"], "问题", {
        providerFactory: factory as never, timeout: 10,
      });
      expect(report.results[0]!.error).toBeNull();
    });
    // 默认关：租约目录（含 queue 子目录）根本不建。
    expect(existsSync(leaseBase)).toBe(false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("Batch84Fifo.test_lease_on_research_leaves_no_ticket", async () => {
  const leaseBase = mkdtempSync(join(tmpdir(), "nyra-b84-fifo-"));
  try {
    const factory = (name: string, model: string | null) => ({
      name, model: model ?? "default", baseUrl: "https://fake.invalid",
      hasCredentials: () => true,
      listModels: async () => [],
      redact: (t: string) => t,
      chat: async () => ({ choices: [{ message: { content: `${name} 的回答`, tool_calls: [] } }] }),
    });
    await withEnv({
      NYRA_LIMIT_AGENT_GATE_LEASE: "1",
      NYRA_AGENT_GATE_LEASE_DIR: leaseBase,
      NYRA_LIMIT_AGENT_GATE_LEASE_POLL_MS: "25",
      NYRA_LIMIT_MULTI_MODEL_CALLS: "1",
    }, async () => {
      const report = await research(["a", "b"], "问题", {
        providerFactory: factory as never, timeout: 10,
      });
      expect(report.results.every((r) => r.error === null)).toBe(true);
    });
    const dir = join(leaseBase, "multi-model");
    expect(ticketNames(dir)).toEqual([]);
    expect(leaseNames(dir)).toEqual([]);
  } finally {
    rmSync(leaseBase, { recursive: true, force: true });
  }
});
