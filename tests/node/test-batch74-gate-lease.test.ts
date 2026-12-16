// tests/node/test-batch74-gate-lease.test.ts — 第 74 批守卫（子任务 D）：
// ① 同树重入：根格作用域（withGateSlot / runWithGateLease）内
//    acquire 借根格，上限=1 时 workflow 步被根任务同步等待不互等；
//    作用域外同上下文兄弟 acquire 照常排队（不猜父子）。
// ② 跨进程文件租约：默认关（不写文件）；开时两闸实例（模拟两
//    进程）共享租约目录按全局上限互斥，peer 直接拒、owner/background
//    轮询可取消、过期/死 pid 回收、损坏文件 fail-closed 计数、
//    心跳续命、等待超时明示拒绝。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentGate, AgentGateBusyError, agentGate, runWithGateLease, withGateSlot,
  type AgentGateLeaseConfig,
} from "../../src/agentGate.ts";
import { isCancelError } from "../../src/cancel.ts";
import { runWorkflowDefinition } from "../../src/workflow.ts";
import type { WorkflowDefinition, WorkflowRunRequest } from "../../src/workflow.ts";
import type { ProviderLike } from "../../src/providers.ts";

function gate(total: number, queueMax = 32, leaseConfig?: () => AgentGateLeaseConfig | null): AgentGate {
  return new AgentGate(() => ({ total, queueMax }), leaseConfig ? { leaseConfig } : {});
}

function leaseCfg(dir: string, over: Partial<AgentGateLeaseConfig> = {}): () => AgentGateLeaseConfig {
  return () => ({ dir, ttlMs: 30_000, pollMs: 10, waitMs: 0, ...over });
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

/** 竞速兜底：互等回归时快速失败而不是挂到测试超时。 */
async function withTimeout<T>(p: Promise<T>, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_r, reject) => setTimeout(() => reject(new Error(`${label} 超时：疑似互等/漏格`)), 5000)),
  ]);
}

test("Batch74GateTreeTest.test_nested_acquire_borrows_root_slot_at_total_1", async () => {
  const g = gate(1);
  const root = await g.acquire("owner");
  try {
    await runWithGateLease(root, async () => {
      // 上限=1、根格已被占：作用域内 acquire 借格立即返回，不排队。
      const borrowed = await withTimeout(g.acquire("background"), "借格 acquire");
      expect(g.stats()).toMatchObject({ active: 1, queued: 0, borrowed: 1 });
      borrowed.release();
      borrowed.release(); // 幂等
      expect(g.stats()).toMatchObject({ active: 1, borrowed: 0 });
    });
    // 借用 release 不放根格：作用域外 peer 仍被拒。
    await expect(g.acquire("peer")).rejects.toBeInstanceOf(AgentGateBusyError);
  } finally {
    root.release();
  }
  expect(g.stats()).toMatchObject({ active: 0, queued: 0, borrowed: 0 });
});

test("Batch74GateTreeTest.test_sibling_acquire_without_scope_still_queues", async () => {
  const g = gate(1);
  const holder = await g.acquire("owner");
  let granted = false;
  const pending = g.acquire("background").then((lease) => { granted = true; return lease; });
  await flush();
  // 同上下文先后 acquire 是兄弟根任务：不借格，照常排队。
  expect(granted).toBe(false);
  expect(g.stats()).toMatchObject({ active: 1, queued: 1, borrowed: 0 });
  holder.release();
  const lease = await withTimeout(pending, "排队放行");
  expect(granted).toBe(true);
  lease.release();
  expect(g.stats()).toMatchObject({ active: 0, queued: 0 });
});

test("Batch74GateTreeTest.test_borrow_rejects_when_signal_already_aborted", async () => {
  const g = gate(1);
  const root = await g.acquire("owner");
  try {
    await runWithGateLease(root, async () => {
      const controller = new AbortController();
      controller.abort();
      const err = await g.acquire("background", controller.signal).catch((e: unknown) => e);
      expect(isCancelError(err)).toBe(true);
      expect(g.stats().borrowed).toBe(0);
    });
  } finally {
    root.release();
  }
});

test("Batch74GateTreeTest.test_workflow_llm_step_inside_root_scope_at_total_1", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b74-wf-"));
  const prevRuns = process.env.NYRA_LIMIT_AGENT_RUNS;
  const prevQueue = process.env.NYRA_LIMIT_AGENT_RUN_QUEUE;
  process.env.NYRA_LIMIT_AGENT_RUNS = "1";
  process.env.NYRA_LIMIT_AGENT_RUN_QUEUE = "4";
  try {
    expect(agentGate.stats().active).toBe(0);
    let calls = 0;
    const provider: ProviderLike = {
      name: "fake", model: "fake-model", baseUrl: "",
      hasCredentials: () => true,
      chat: async () => {
        calls += 1;
        return { choices: [{ message: { content: "FAKE-REPLY" } }], usage: { prompt_tokens: 10, completion_tokens: 5 } };
      },
      listModels: async () => ["fake-model"],
      redact: (t: string) => t,
    };
    const def: WorkflowDefinition = {
      name: "问一句", version: 1, mode: "fixed",
      steps: [{ id: "ask", type: "llm", prompt: "你好" }],
    };
    const req: WorkflowRunRequest = {
      workdir: home, mode: "normal", interactive: false,
      providerFactory: async () => provider,
    };
    // 根任务占唯一格并同步等 workflow：llm 步借根格跑完，不互等。
    const run = await withTimeout(
      withGateSlot("owner", async () => runWorkflowDefinition(home, def, {}, req)),
      "作用域内 workflow",
    );
    expect(run.status).toBe("completed");
    expect(calls).toBe(1);
    expect(agentGate.stats()).toMatchObject({ active: 0, queued: 0, borrowed: 0 });
  } finally {
    if (prevRuns === undefined) delete process.env.NYRA_LIMIT_AGENT_RUNS;
    else process.env.NYRA_LIMIT_AGENT_RUNS = prevRuns;
    if (prevQueue === undefined) delete process.env.NYRA_LIMIT_AGENT_RUN_QUEUE;
    else process.env.NYRA_LIMIT_AGENT_RUN_QUEUE = prevQueue;
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch74GateLeaseTest.test_lease_off_by_default_writes_nothing", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "nyra-b74-off-")), "leases");
  const prevDir = process.env.NYRA_AGENT_GATE_LEASE_DIR;
  const prevOn = process.env.NYRA_LIMIT_AGENT_GATE_LEASE;
  process.env.NYRA_AGENT_GATE_LEASE_DIR = dir;
  delete process.env.NYRA_LIMIT_AGENT_GATE_LEASE;
  try {
    const lease = await agentGate.acquire("owner");
    lease.release();
    expect(existsSync(dir)).toBe(false);
  } finally {
    if (prevDir === undefined) delete process.env.NYRA_AGENT_GATE_LEASE_DIR;
    else process.env.NYRA_AGENT_GATE_LEASE_DIR = prevDir;
    if (prevOn === undefined) delete process.env.NYRA_LIMIT_AGENT_GATE_LEASE;
    else process.env.NYRA_LIMIT_AGENT_GATE_LEASE = prevOn;
    rmSync(join(dir, ".."), { recursive: true, force: true });
  }
});

test("Batch74GateLeaseTest.test_two_gates_share_global_total_1", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b74-lease-"));
  try {
    // 两个闸实例模拟两个进程：各自进程内上限 1，共享租约目录。
    const a = gate(1, 4, leaseCfg(dir));
    const b = gate(1, 4, leaseCfg(dir));
    const leaseA = await a.acquire("owner");
    let grantedB = false;
    const pendingB = b.acquire("background").then((lease) => { grantedB = true; return lease; });
    await new Promise((r) => setTimeout(r, 60));
    // B 本地闸是空的，但跨进程格被 A 占着：轮询等待，不放行。
    expect(grantedB).toBe(false);
    // peer 不轮询：跨进程格满直接拒。
    await expect(b.acquire("peer")).rejects.toBeInstanceOf(AgentGateBusyError);
    leaseA.release();
    const leaseB = await withTimeout(pendingB, "跨进程放行");
    expect(grantedB).toBe(true);
    leaseB.release();
    expect(a.stats().active).toBe(0);
    expect(b.stats().active).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch74GateLeaseTest.test_lease_wait_is_cancellable_and_releases_local_slot", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b74-cancel-"));
  try {
    const a = gate(1, 4, leaseCfg(dir));
    const b = gate(1, 4, leaseCfg(dir));
    const leaseA = await a.acquire("owner");
    const controller = new AbortController();
    const pendingB = b.acquire("background", controller.signal);
    await new Promise((r) => setTimeout(r, 40));
    controller.abort();
    const err = await pendingB.catch((e: unknown) => e);
    expect(isCancelError(err)).toBe(true);
    // 等租约期间占的本地格已还：B 本地不漏格。
    expect(b.stats()).toMatchObject({ active: 0, queued: 0 });
    leaseA.release();
    const leaseB = await withTimeout(b.acquire("background"), "取消后重取");
    leaseB.release();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch74GateLeaseTest.test_expired_and_dead_pid_leases_reclaimed_corrupt_counts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b74-reclaim-"));
  try {
    const cfg = leaseCfg(dir, { ttlMs: 1000, waitMs: 300 });
    const g = gate(1, 4, cfg);
    // 死 pid 租约（mtime 新鲜）：立即回收。
    writeFileSync(join(dir, "999999-deadbeef.json"),
      JSON.stringify({ pid: 999999, token: "deadbeef", cls: "owner", createdAt: Date.now() }));
    const l1 = await withTimeout(g.acquire("owner"), "死 pid 回收");
    l1.release();
    // 损坏文件（mtime 新鲜）：fail-closed 按占格计数，等待超时明示拒绝。
    const corrupt = join(dir, "corrupt.json");
    writeFileSync(corrupt, "not json");
    await expect(g.acquire("background")).rejects.toBeInstanceOf(AgentGateBusyError);
    expect(g.stats().active).toBe(0); // 本地格已还，不漏
    // 损坏文件 mtime 过期后回收。
    const old = new Date(Date.now() - 5000);
    utimesSync(corrupt, old, old);
    const l2 = await withTimeout(g.acquire("owner"), "过期损坏回收");
    l2.release();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch74GateLeaseTest.test_heartbeat_keeps_lease_alive_past_ttl", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b74-heartbeat-"));
  try {
    const cfg = leaseCfg(dir, { ttlMs: 300 });
    const a = gate(1, 4, cfg);
    const b = gate(1, 4, cfg);
    const leaseA = await a.acquire("owner");
    // 持格超过一个 TTL：心跳续命，B 的 peer 仍被拒（租约没被回收）。
    await new Promise((r) => setTimeout(r, 700));
    await expect(b.acquire("peer")).rejects.toBeInstanceOf(AgentGateBusyError);
    leaseA.release();
    const leaseB = await withTimeout(b.acquire("peer"), "释放后 peer 取格");
    leaseB.release();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
