// tests/node/test-batch69-compact-workflow-gate.test.ts — 第 69 批守卫（子任务 3/4）。
// 手动 compact 入闸（闸外根路径整段 withGateSlot owner）+ workflow
// acquire 传 signal（排队等待可取消、已取格释放不泄漏）。
// 闸是进程单例，caps 每次 acquire 现读 env，故测试用
// NYRA_LIMIT_AGENT_RUNS / NYRA_LIMIT_AGENT_RUN_QUEUE 把闸压到
// total=1 来验排队/拒绝/取消，跑完恢复 env 并释放全部格子。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentGate, AgentGateBusyError } from "../../src/agentGate.ts";
import { compactSessionFile } from "../../src/compact.ts";
import { loadSession, saveSession } from "../../src/memory.ts";
import { runWorkflowDefinition } from "../../src/workflow.ts";
import type { WorkflowDefinition, WorkflowRunRequest } from "../../src/workflow.ts";
import type { ProviderLike } from "../../src/providers.ts";

const SRC = join(process.cwd(), "src");
const read = (p: string) => readFileSync(join(SRC, p), "utf-8");

/** 把单例闸压到指定 caps 跑 fn，finally 恢复 env（格子由各测试自己释放）。 */
async function withGateCaps<T>(total: number, queue: number, fn: () => Promise<T>): Promise<T> {
  const prevRuns = process.env.NYRA_LIMIT_AGENT_RUNS;
  const prevQueue = process.env.NYRA_LIMIT_AGENT_RUN_QUEUE;
  process.env.NYRA_LIMIT_AGENT_RUNS = String(total);
  process.env.NYRA_LIMIT_AGENT_RUN_QUEUE = String(queue);
  try {
    expect(agentGate.stats().active).toBe(0);
    expect(agentGate.stats().queued).toBe(0);
    return await fn();
  } finally {
    if (prevRuns === undefined) delete process.env.NYRA_LIMIT_AGENT_RUNS;
    else process.env.NYRA_LIMIT_AGENT_RUNS = prevRuns;
    if (prevQueue === undefined) delete process.env.NYRA_LIMIT_AGENT_RUN_QUEUE;
    else process.env.NYRA_LIMIT_AGENT_RUN_QUEUE = prevQueue;
  }
}

async function waitForQueued(n: number): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (agentGate.stats().queued === n) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`等待闸队列=${n} 超时，实际 queued=${agentGate.stats().queued}`);
}

function compactProvider() {
  return {
    calls: 0,
    async chat(_messages: unknown[], _tools?: unknown, _timeout?: number) {
      this.calls += 1;
      return { choices: [{ message: { content: "会话摘要" } }], usage: {} };
    },
  };
}

function workflowProvider(onChat?: () => Promise<Record<string, unknown>>) {
  const state = { calls: 0 };
  const provider: ProviderLike = {
    name: "fake",
    model: "fake-model",
    baseUrl: "",
    hasCredentials: () => true,
    chat: async () => {
      state.calls += 1;
      if (onChat) return onChat();
      return {
        choices: [{ message: { content: "FAKE-REPLY" } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      };
    },
    listModels: async () => ["fake-model"],
    redact: (t: string) => t,
  };
  return { provider, calls: () => state.calls };
}

function reqFor(home: string, provider: ProviderLike, signal?: AbortSignal): WorkflowRunRequest {
  return {
    workdir: home,
    mode: "normal",
    interactive: false,
    providerFactory: async () => provider,
    ...(signal ? { signal } : {}),
  };
}

const LLM_DEF: WorkflowDefinition = {
  name: "问一句", version: 1, mode: "fixed",
  steps: [{ id: "ask", type: "llm", prompt: "你好" }],
};

test("Batch69CompactGateTest.test_gate_full_compact_rejected_explicitly", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b69-compact-"));
  try {
    const messages = [
      { role: "user", content: "一" },
      { role: "assistant", content: "二" },
      { role: "user", content: "三" },
    ];
    saveSession("20261216-000000-b69a", messages, home);
    const provider = compactProvider();
    await withGateCaps(1, 0, async () => {
      const holder = await agentGate.acquire("owner");
      try {
        // 闸满 + 队列 0：明示拒绝（BusyError），不静默、不调模型、不动会话。
        await expect(compactSessionFile("20261216-000000-b69a", provider, 1, undefined, home))
          .rejects.toBeInstanceOf(AgentGateBusyError);
        expect(provider.calls).toBe(0);
        expect(loadSession("20261216-000000-b69a", home)).toEqual(messages);
      } finally {
        holder.release();
      }
      // 格子放开后同一入口正常压缩，且跑完不漏格。
      const info = await compactSessionFile("20261216-000000-b69a", provider, 1, undefined, home);
      expect(info.method).toBe("model");
      expect(provider.calls).toBe(1);
      expect(agentGate.stats().active).toBe(0);
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch69CompactGateTest.test_compact_queues_then_runs_when_slot_frees", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b69-compact-q-"));
  try {
    saveSession("20261216-000000-b69b", [
      { role: "user", content: "一" },
      { role: "assistant", content: "二" },
      { role: "user", content: "三" },
    ], home);
    const provider = compactProvider();
    await withGateCaps(1, 4, async () => {
      const holder = await agentGate.acquire("owner");
      const pending = compactSessionFile("20261216-000000-b69b", provider, 1, undefined, home);
      try {
        // 有界排队（与 68 批 plan 同口径）：排队期间不调模型。
        await waitForQueued(1);
        expect(provider.calls).toBe(0);
      } finally {
        holder.release();
      }
      const info = await pending;
      expect(info.method).toBe("model");
      expect(provider.calls).toBe(1);
      expect(agentGate.stats().active).toBe(0);
      expect(agentGate.stats().queued).toBe(0);
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch69WorkflowGateTest.test_llm_step_queued_cancel_releases_waiter", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b69-wf-"));
  try {
    const fake = workflowProvider();
    await withGateCaps(1, 4, async () => {
      const holder = await agentGate.acquire("owner");
      const controller = new AbortController();
      const pending = runWorkflowDefinition(home, LLM_DEF, {}, reqFor(home, fake.provider, controller.signal));
      try {
        await waitForQueued(1);
        expect(fake.calls()).toBe(0);
        controller.abort();
        const run = await pending;
        // 取消明示落 failed（不静默当成功），模型没被调用，等待者已摘除。
        expect(run.status).toBe("failed");
        expect(run.error ?? "").toContain("已取消");
        expect(fake.calls()).toBe(0);
        expect(agentGate.stats().queued).toBe(0);
        expect(agentGate.stats().active).toBe(1); // 只剩 holder
      } finally {
        holder.release();
      }
      // 不漏格：total=1 下重跑能拿到格并跑完（漏格会排队挂死，竞速兜底）。
      const rerun = await Promise.race([
        runWorkflowDefinition(home, LLM_DEF, {}, reqFor(home, fake.provider)),
        new Promise<never>((_r, reject) => setTimeout(() => reject(new Error("重跑超时：疑似漏格")), 5000)),
      ]);
      expect(rerun.status).toBe("completed");
      expect(fake.calls()).toBe(1);
      expect(agentGate.stats().active).toBe(0);
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch69WorkflowGateTest.test_coordinator_queued_cancel", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b69-wf-coord-"));
  try {
    const fake = workflowProvider(async () => ({
      choices: [{ message: { content: JSON.stringify({ action: "finish", summary: " done " }) } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }));
    const def: WorkflowDefinition = {
      name: "协调问", version: 1, mode: "coordinator", goal: "问一句",
      steps: [{ id: "ask", type: "llm", prompt: "你好" }],
    };
    await withGateCaps(1, 4, async () => {
      const holder = await agentGate.acquire("owner");
      const controller = new AbortController();
      const pending = runWorkflowDefinition(home, def, {}, reqFor(home, fake.provider, controller.signal));
      try {
        await waitForQueued(1);
        controller.abort();
        const run = await pending;
        expect(run.status).toBe("failed");
        expect(run.error ?? "").toContain("已取消");
        expect(fake.calls()).toBe(0);
        expect(agentGate.stats().queued).toBe(0);
      } finally {
        holder.release();
      }
      expect(agentGate.stats().active).toBe(0);
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch69WorkflowGateTest.test_granted_lease_released_on_provider_throw", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b69-wf-throw-"));
  try {
    const fake = workflowProvider(async () => { throw new Error("模型挂了"); });
    await withGateCaps(1, 0, async () => {
      const run = await runWorkflowDefinition(home, LLM_DEF, {}, reqFor(home, fake.provider));
      expect(run.status).toBe("failed");
      expect(fake.calls()).toBe(1);
      // 已取格在 provider 抛错后释放，不泄漏。
      expect(agentGate.stats().active).toBe(0);
      expect(agentGate.stats().queued).toBe(0);
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Batch69GateWiringTest.test_entry_wiring_and_tree_internal_untouched", () => {
  // 手动 compact 两处 CLI 入口 + compactSessionFile 都整段入 owner 格。
  const cli = read("cli.ts");
  expect(cli).toContain('withGateSlot("owner", null, () => agent.compact(4, parsed.focus || undefined))');
  expect(cli).toContain('withGateSlot("owner", null, () => agent.compact())');
  expect(read("compact.ts")).toContain('withGateSlot("owner", null,');
  // workflow 两处 acquire 都传运行级 signal，不留裸 acquire。
  const wf = read("workflow.ts");
  expect(wf.match(/agentGate\.acquire\("background", this\.signal\)/g)?.length).toBe(2);
  expect(wf).not.toContain('agentGate.acquire("background")');
  expect(wf).toContain("cancelSignal: this.signal");
  // 树内 autoCompact（agent.ts maybeAutoCompact 直调 compactMessages、
  // 已借格）绝不入闸：agent.ts 不出现 withGateSlot，防 total=1 死锁。
  expect(read("agent.ts")).not.toContain("withGateSlot");
});
