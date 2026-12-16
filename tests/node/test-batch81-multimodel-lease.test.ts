// tests/node/test-batch81-multimodel-lease.test.ts — 第 81 批子任务 D 守卫：
// multi_model 跨进程租约覆盖（76 批登记「文件租约不覆盖 provider
// 调用层」收尾）：NYRA_LIMIT_AGENT_GATE_LEASE=1 时每次 provider
// 调用在进程内信号量之外再占计数文件租约（租约目录 multi-model
// 子目录），全局在途 ≤ cap；默认关零变化、不写文件。全部
// mock provider，不调真模型；外来租约用预置租约文件模拟他进程。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { multiModelCallStats, research } from "../../src/multiModel.ts";
import { acquireCountingFileLease } from "../../src/agentGateLease.ts";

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

function countingFactory(state: { started: number }) {
  return (name: string, model: string | null) => ({
    name, model: model ?? "default", baseUrl: "https://fake.invalid",
    hasCredentials: () => true,
    listModels: async () => [],
    redact: (t: string) => t,
    chat: async () => {
      state.started += 1;
      return { choices: [{ message: { content: `${name} 的回答`, tool_calls: [] } }] };
    },
  });
}

function seedForeignLease(leaseBase: string, pid: number): string {
  const dir = join(leaseBase, "multi-model");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${pid}-foreigntoken.json`);
  writeFileSync(path, JSON.stringify({
    pid, token: "foreigntoken", cls: "background", createdAt: Date.now(),
  }), "utf-8");
  return path;
}

test("Batch81Lease.test_foreign_lease_at_cap_blocks_call_until_deadline", async () => {
  const leaseBase = mkdtempSync(join(tmpdir(), "nyra-b81-lease-"));
  try {
    // 他进程占满 cap=1：本进程调用轮询到截止记模型失败，不发调用。
    seedForeignLease(leaseBase, process.pid);
    const state = { started: 0 };
    await withEnv({
      NYRA_LIMIT_AGENT_GATE_LEASE: "1",
      NYRA_AGENT_GATE_LEASE_DIR: leaseBase,
      NYRA_LIMIT_AGENT_GATE_LEASE_POLL_MS: "25",
      NYRA_LIMIT_MULTI_MODEL_CALLS: "1",
    }, async () => {
      expect(multiModelCallStats().leaseEnabled).toBe(true);
      const report = await research(["a"], "问题", {
        providerFactory: countingFactory(state) as never, timeout: 0.2,
      });
      expect(state.started).toBe(0);
      expect(report.results[0]!.answer).toBeNull();
      expect(report.results[0]!.error).toContain("跨进程多模型调用并发已满");
      expect(multiModelCallStats()).toMatchObject({ active: 0, queued: 0 });
    });
  } finally {
    rmSync(leaseBase, { recursive: true, force: true });
  }
});

test("Batch81Lease.test_dead_pid_lease_pruned_and_call_proceeds", async () => {
  const leaseBase = mkdtempSync(join(tmpdir(), "nyra-b81-lease-"));
  try {
    const foreign = seedForeignLease(leaseBase, 2_147_483_646);
    const state = { started: 0 };
    await withEnv({
      NYRA_LIMIT_AGENT_GATE_LEASE: "1",
      NYRA_AGENT_GATE_LEASE_DIR: leaseBase,
      NYRA_LIMIT_AGENT_GATE_LEASE_POLL_MS: "25",
      NYRA_LIMIT_MULTI_MODEL_CALLS: "1",
    }, async () => {
      const report = await research(["a", "b"], "问题", {
        providerFactory: countingFactory(state) as never, timeout: 10,
      });
      expect(report.results.every((r) => r.error === null)).toBe(true);
      expect(state.started).toBe(2);
    });
    // 死 pid 租约被回收；自己的租约调用后已释放（目录无残留 .json）。
    expect(existsSync(foreign)).toBe(false);
    const leftovers = readdirSync(join(leaseBase, "multi-model"))
      .filter((n) => n.endsWith(".json"));
    expect(leftovers).toEqual([]);
  } finally {
    rmSync(leaseBase, { recursive: true, force: true });
  }
});

test("Batch81Lease.test_lease_off_by_default_writes_nothing", async () => {
  const leaseBase = mkdtempSync(join(tmpdir(), "nyra-b81-lease-"));
  try {
    seedForeignLease(leaseBase, process.pid);
    const state = { started: 0 };
    await withEnv({
      NYRA_LIMIT_AGENT_GATE_LEASE: "0",
      NYRA_AGENT_GATE_LEASE_DIR: leaseBase,
      NYRA_LIMIT_MULTI_MODEL_CALLS: "1",
    }, async () => {
      expect(multiModelCallStats().leaseEnabled).toBe(false);
      const report = await research(["a"], "问题", {
        providerFactory: countingFactory(state) as never, timeout: 10,
      });
      expect(report.results[0]!.error).toBeNull();
      expect(state.started).toBe(1);
    });
  } finally {
    rmSync(leaseBase, { recursive: true, force: true });
  }
});

test("Batch81Lease.test_counting_lease_cap_and_release", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b81-counting-"));
  try {
    const config = { dir, ttlMs: 30_000, pollMs: 25 };
    const first = await acquireCountingFileLease({
      cap: 1, deadlineMs: Date.now() + 5_000, config, label: "多模型调用",
    });
    // cap=1 已占：第二个到截止抛 Busy，不无限等。
    await expect(acquireCountingFileLease({
      cap: 1, deadlineMs: Date.now() + 100, config, label: "多模型调用",
    })).rejects.toThrow(/跨进程多模型调用并发已满/);
    first.release();
    first.release(); // 幂等
    const second = await acquireCountingFileLease({
      cap: 1, deadlineMs: Date.now() + 5_000, config, label: "多模型调用",
    });
    second.release();
    expect(readdirSync(dir).filter((n) => n.endsWith(".json"))).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
