// tests/node/test-batch85-lease-fifo.test.ts — 第 85 批子任务 B
// 守卫：① agent 闸跨进程租约跟进票据 FIFO（84 批登记，复用
// multi_model 票据机制）：owner/background 领票（类别在文件名）、
// 锁内按票序模拟类别准入，后到者不抢空位、cap 并行放行、保留格
// 与 peer 子顶不被类别受限队首堵死、peer 不领票但不抢位、死 pid/
// 过期回收、被回收重排队尾、取消/超时撤票、上限 1024 fail-closed、
// 与 multi-model 目录隔离；② 队首空位闲置优化：目录事件唤醒 +
// 有效队首短轮询（纯函数口径 + 长 pollMs 下释放后不等满轮询的
// 行为守卫，5 秒只是挂死兜底、不是紧墙钟断言）；③ 默认关零变化。
// 外来等待者用预置票据文件模拟。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentGate, agentGate, type GateClass } from "../../src/agentGate.ts";
import {
  acquireAgentGateFileLease, acquireCountingFileLease, fileLeasePollDelayMs,
  type AgentGateFileLease,
} from "../../src/agentGateLease.ts";
import { isCancelError } from "../../src/cancel.ts";

const CFG = (dir: string, over: Partial<{ ttlMs: number; pollMs: number; waitMs: number }> = {}) => ({
  dir, ttlMs: 30_000, pollMs: 25, waitMs: 0, ...over,
});

function acquire(
  dir: string, cls: GateClass, total: number,
  over: Partial<{ ttlMs: number; pollMs: number; waitMs: number }> = {},
  signal?: AbortSignal,
): Promise<AgentGateFileLease> {
  return acquireAgentGateFileLease({
    cls, total, queue: cls !== "peer", signal: signal ?? null, config: CFG(dir, over),
  });
}

function seedTicket(
  dir: string, seq: number, cls: GateClass, pid = process.pid,
  opts?: { corrupt?: boolean; ageMs?: number },
): string {
  const queueDir = join(dir, "queue");
  mkdirSync(queueDir, { recursive: true });
  const path = join(queueDir, `${String(seq).padStart(16, "0")}-${pid}-f00d${seq}-${cls}.json`);
  writeFileSync(path, opts?.corrupt ? "不是 JSON{{{" : JSON.stringify({ pid, token: `f00d${seq}`, seq, cls }), "utf-8");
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

test("Batch85LeaseFifo.test_free_slot_not_stolen_ahead_of_queued_ticket", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b85-fifo-"));
  try {
    // 队首 background 票在排（内容损坏也算，类别在文件名里）、
    // total=1 且空位闲置：后到 owner 不许抢，超时拒绝、撤自己的
    // 票、不建租约，队首票原样保留。
    const head = seedTicket(dir, 1, "background", process.pid, { corrupt: true });
    await expect(acquire(dir, "owner", 1, { waitMs: 200 }))
      .rejects.toThrow(/跨进程 agent 闸等待超时/);
    expect(leaseNames(dir)).toEqual([]);
    expect(ticketNames(dir)).toEqual([head.split("/").pop()!]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch85LeaseFifo.test_waiters_admitted_in_ticket_order", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b85-fifo-"));
  try {
    const holder = await acquire(dir, "owner", 1);
    const order: string[] = [];
    const waiter = (name: string, cls: GateClass) => acquire(dir, cls, 1).then(async (lease) => {
      order.push(name);
      await new Promise((r) => setTimeout(r, 30));
      lease.release();
    });
    // background 先领票、owner 后到：跨进程 FIFO 下 owner 不越队
    // （保留格只保空位、不保插队），严格按票序放行。
    const a = waiter("background", "background");
    await waitFor(() => ticketNames(dir).length === 1, "background 领票");
    const b = waiter("owner", "owner");
    await waitFor(() => ticketNames(dir).length === 2, "owner 领票");
    holder.release();
    await Promise.all([a, b]);
    expect(order).toEqual(["background", "owner"]);
    expect(ticketNames(dir)).toEqual([]);
    expect(leaseNames(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch85LeaseFifo.test_reserve_slot_not_blocked_by_background_head", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b85-fifo-"));
  try {
    // total=2：1 个 background 在跑，只剩机主保留格；background
    // 等待者撞保留格排队首，owner 后到仍能用保留格（模拟跳过
    // 类别受限队首），不被 FIFO 堵死闲置。
    const holder = await acquire(dir, "background", 2);
    let bgGranted = false;
    const bgWaiter = acquire(dir, "background", 2).then((lease) => {
      bgGranted = true;
      return lease;
    });
    await waitFor(() => ticketNames(dir).length === 1, "background 领票");
    const owner = await acquire(dir, "owner", 2);
    expect(bgGranted).toBe(false);
    owner.release();
    holder.release();
    const bg = await bgWaiter;
    expect(bgGranted).toBe(true);
    bg.release();
    expect(ticketNames(dir)).toEqual([]);
    expect(leaseNames(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch85LeaseFifo.test_peer_subcap_head_does_not_block_background", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b85-fifo-"));
  try {
    // total=4、peer 子顶 2：2 个 peer 在跑，peer 票据队首撞子顶，
    // background 后到模拟跳过它占格，不被堵死。
    const p1 = await acquire(dir, "peer", 4);
    const p2 = await acquire(dir, "peer", 4);
    seedTicket(dir, 1, "peer");
    const bg = await acquire(dir, "background", 4);
    bg.release();
    p1.release();
    p2.release();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch85LeaseFifo.test_cap_parallelism_admits_beyond_head", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b85-fifo-"));
  try {
    // total=2、队首 1 张 owner 票：空位 2，后到 background 模拟
    // 队首占 1 格后仍可准入（非 owner 1 < 保留线），不无谓挡住。
    seedTicket(dir, 1, "owner");
    const lease = await acquire(dir, "background", 2);
    lease.release();
    // 队首再加 1 张 background 票：模拟两票占满（含保留线），
    // 后到 background 超时被挡、不建租约。
    seedTicket(dir, 2, "background");
    await expect(acquire(dir, "background", 2, { waitMs: 200 }))
      .rejects.toThrow(/跨进程 agent 闸等待超时/);
    expect(leaseNames(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch85LeaseFifo.test_peer_no_ticket_and_no_steal", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b85-fifo-"));
  try {
    // 空位闲置但 owner 票在队：peer 不领票、直接拒、不抢位，
    // 队列里只有原票一张。
    const head = seedTicket(dir, 1, "owner");
    await expect(acquire(dir, "peer", 1)).rejects.toThrow(/跨进程 agent 闸已满/);
    expect(leaseNames(dir)).toEqual([]);
    expect(ticketNames(dir)).toEqual([head.split("/").pop()!]);
    // 无排队、空位闲置：peer 照常直接占格且不留票据。
    rmSync(head, { force: true });
    const peer = await acquire(dir, "peer", 1);
    expect(ticketNames(dir)).toEqual([]);
    peer.release();
    expect(leaseNames(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch85LeaseFifo.test_dead_pid_and_expired_tickets_pruned", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b85-fifo-"));
  try {
    const dead = seedTicket(dir, 1, "owner", 2_147_483_646);
    const first = await acquire(dir, "background", 1);
    expect(existsSync(dead)).toBe(false);
    first.release();
    // pid 活着但 mtime 早已过票据 TTL（pollMs=25 时 TTL 5s）：回收。
    const stale = seedTicket(dir, 1, "owner", process.pid, { ageMs: 60_000 });
    const second = await acquire(dir, "background", 1);
    expect(existsSync(stale)).toBe(false);
    second.release();
    expect(ticketNames(dir)).toEqual([]);
    expect(leaseNames(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch85LeaseFifo.test_abort_drops_ticket_no_ghost_head", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b85-fifo-"));
  try {
    const holder = await acquire(dir, "owner", 1);
    const controller = new AbortController();
    const waiter = acquire(dir, "background", 1, {}, controller.signal);
    const settled = waiter.catch((err: unknown) => err);
    await waitFor(() => ticketNames(dir).length === 1, "等待者领票");
    controller.abort();
    expect(isCancelError(await settled)).toBe(true);
    // 取消已撤票：无幽灵队首，释放后下一位立即能进。
    expect(ticketNames(dir)).toEqual([]);
    holder.release();
    const next = await acquire(dir, "background", 1, { waitMs: 1_000 });
    next.release();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch85LeaseFifo.test_pruned_waiter_requeues_at_back", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b85-fifo-"));
  try {
    const holder = await acquire(dir, "owner", 1);
    const order: string[] = [];
    const waiter = (name: string) => acquire(dir, "background", 1).then(async (lease) => {
      order.push(name);
      await new Promise((r) => setTimeout(r, 30));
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

test("Batch85LeaseFifo.test_ticket_cap_fail_closed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b85-fifo-"));
  try {
    for (let seq = 1; seq <= 1024; seq++) seedTicket(dir, seq, "background");
    await expect(acquire(dir, "owner", 1, { waitMs: 5_000 }))
      .rejects.toThrow(/跨进程 agent 闸排队已满/);
    expect(leaseNames(dir)).toEqual([]);
    expect(ticketNames(dir).length).toBe(1024); // 自己没领到票、无残留
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch85LeaseFifo.test_queue_dir_unusable_fail_closed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b85-fifo-"));
  try {
    writeFileSync(join(dir, "queue"), "占位文件", "utf-8");
    await expect(acquire(dir, "owner", 1)).rejects.toThrow(/租约目录建不了/);
    expect(leaseNames(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch85LeaseFifo.test_directory_isolated_from_multi_model", async () => {
  const base = mkdtempSync(join(tmpdir(), "nyra-b85-fifo-"));
  try {
    // agent 闸 total=1 占满，multi-model 子目录 cap=1 仍可占：
    // 两条队列目录隔离、互不挡队，释放后都不留票据。
    const gateLease = await acquire(base, "owner", 1);
    const counting = await acquireCountingFileLease({
      cap: 1, deadlineMs: Date.now() + 5_000,
      config: { dir: join(base, "multi-model"), ttlMs: 30_000, pollMs: 25 },
      label: "多模型调用",
    });
    counting.release();
    gateLease.release();
    expect(ticketNames(base)).toEqual([]);
    expect(ticketNames(join(base, "multi-model"))).toEqual([]);
    expect(leaseNames(base)).toEqual([]);
    expect(leaseNames(join(base, "multi-model"))).toEqual([]);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("Batch85LeaseFifo.test_poll_delay_head_short_far_unchanged", () => {
  // 有效队首短轮询（pollMs/10 钳 10–50ms），其余 pollMs 不变，
  // 永不超过 pollMs（唤醒不可用时不比 84 批更慢）。
  expect(fileLeasePollDelayMs(250, 0, 0)).toBe(25);
  expect(fileLeasePollDelayMs(250, 1, 1)).toBe(25); // 下一个空位轮到自己
  expect(fileLeasePollDelayMs(250, 1, 0)).toBe(250);
  expect(fileLeasePollDelayMs(250, 9, 0)).toBe(250);
  expect(fileLeasePollDelayMs(5_000, 0, 0)).toBe(50);
  expect(fileLeasePollDelayMs(25, 0, 0)).toBe(10);
  expect(fileLeasePollDelayMs(10, 0, 0)).toBe(10);
});

test("Batch85LeaseFifo.test_head_wakes_without_waiting_full_poll", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b85-fifo-"));
  try {
    // pollMs 拉到 60s：队首靠目录唤醒/短轮询在释放后进格，
    // 不等满一个轮询间隔（waitFor 的 5s 只是挂死兜底）。
    const holder = await acquire(dir, "owner", 1, { pollMs: 60_000 });
    let granted = false;
    const waiter = acquire(dir, "background", 1, { pollMs: 60_000 }).then((lease) => {
      granted = true;
      return lease;
    });
    await waitFor(() => ticketNames(dir).length === 1, "等待者领票");
    holder.release();
    await waitFor(() => granted, "队首被唤醒进格");
    (await waiter).release();
    expect(ticketNames(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch85LeaseFifo.test_counting_head_wakes_without_waiting_full_poll", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b85-fifo-"));
  try {
    // 计数租约（multi_model）同享闲置优化：长 pollMs 下队首
    // 释放后不等满轮询间隔。
    const cfg = { dir, ttlMs: 30_000, pollMs: 60_000 };
    const holder = await acquireCountingFileLease({
      cap: 1, deadlineMs: Date.now() + 10_000, config: cfg, label: "多模型调用",
    });
    let granted = false;
    const waiter = acquireCountingFileLease({
      cap: 1, deadlineMs: Date.now() + 10_000, config: cfg, label: "多模型调用",
    }).then((lease) => {
      granted = true;
      return lease;
    });
    await waitFor(() => ticketNames(dir).length === 1, "等待者领票");
    holder.release();
    await waitFor(() => granted, "队首被唤醒进格");
    (await waiter).release();
    expect(ticketNames(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch85LeaseFifo.test_gate_integration_peer_rejected_local_slot_returned", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b85-fifo-"));
  try {
    // 两闸实例模拟两进程共享租约目录 total=1：闸一占格后，闸二
    // peer 本地能进、跨进程被拒且本地格归还不漏；闸二 background
    // 领票排队，闸一释放后进格。
    const leaseCfg = () => CFG(dir);
    const g1 = new AgentGate(() => ({ total: 1, queueMax: 4 }), { leaseConfig: leaseCfg });
    const g2 = new AgentGate(() => ({ total: 1, queueMax: 4 }), { leaseConfig: leaseCfg });
    const holder = await g1.acquire("owner");
    await expect(g2.acquire("peer")).rejects.toThrow(/并发 agent 闸已满/);
    expect(g2.stats().active).toBe(0);
    const waiter = g2.acquire("background");
    await waitFor(() => ticketNames(dir).length === 1, "background 领票");
    holder.release();
    const lease = await waiter;
    lease.release();
    expect(ticketNames(dir)).toEqual([]);
    expect(leaseNames(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch85LeaseFifo.test_lease_off_by_default_writes_nothing", async () => {
  const base = mkdtempSync(join(tmpdir(), "nyra-b85-fifo-"));
  const leaseBase = join(base, "never-created");
  const savedLease = process.env["NYRA_LIMIT_AGENT_GATE_LEASE"];
  const savedDir = process.env["NYRA_AGENT_GATE_LEASE_DIR"];
  process.env["NYRA_LIMIT_AGENT_GATE_LEASE"] = "0";
  process.env["NYRA_AGENT_GATE_LEASE_DIR"] = leaseBase;
  try {
    const lease = await agentGate.acquire("owner");
    lease.release();
    // 默认关：租约目录（含 queue 子目录）根本不建，行为零变化。
    expect(existsSync(leaseBase)).toBe(false);
  } finally {
    if (savedLease === undefined) delete process.env["NYRA_LIMIT_AGENT_GATE_LEASE"];
    else process.env["NYRA_LIMIT_AGENT_GATE_LEASE"] = savedLease;
    if (savedDir === undefined) delete process.env["NYRA_AGENT_GATE_LEASE_DIR"];
    else process.env["NYRA_AGENT_GATE_LEASE_DIR"] = savedDir;
    rmSync(base, { recursive: true, force: true });
  }
});
