// tests/node/test-batch76-multimodel-reviewer-gate.test.ts — 第 76 批子任务 C
// 守卫：66 批登记清扫剩余自主项两件——
// ① multi_model provider 调用全局信号量（68 批登记：树内 5 并行
//    无跨树总顶）；
// ② reviewer/judge/smart 评审树外入口中央入 agentGate（68 批登记
//    「树外 reviewer 入口穿线」；74 批借格语义使树内包闸安全）。
// 全部 mock-only，不调真模型。无新墙钟上界断言（等待超时用例只断言
// 结果形态，不断言耗时）。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentGate, withGateSlot } from "../../src/agentGate.ts";
import { multiModelCallStats, research } from "../../src/multiModel.ts";
import { reviewToolCall } from "../../src/reviewer.ts";
import { judgeToolCall } from "../../src/toolJudge.ts";
import { decideSmartApproval } from "../../src/smartApprovals.ts";
import { verifyOutput } from "../../src/verifier.ts";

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

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

function blockingFactory(state: { inFlight: number; maxInFlight: number; started: number }, gate: Promise<void>) {
  return (name: string, model: string | null) => ({
    name, model: model ?? "default", baseUrl: "https://fake.invalid",
    hasCredentials: () => true,
    listModels: async () => [],
    redact: (t: string) => t,
    chat: async () => {
      state.inFlight += 1;
      state.started += 1;
      state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
      try {
        await gate;
        return { choices: [{ message: { content: `${name} 的回答`, tool_calls: [] } }] };
      } finally {
        state.inFlight -= 1;
      }
    },
  });
}

test("batch76 multi_model 全局信号量封顶跨 research 在途调用", async () => {
  await withEnv({ NYRA_LIMIT_MULTI_MODEL_CALLS: "2", NYRA_LIMIT_MULTI_MODEL_QUEUE: "40" }, async () => {
    const state = { inFlight: 0, maxInFlight: 0, started: 0 };
    const gate = deferred<void>();
    const factory = blockingFactory(state, gate.promise);
    const runs = [0, 1, 2].map(() =>
      research(["a", "b"], "问题", { providerFactory: factory as never, timeout: 30 }));
    await tick(); await tick();
    // 3 次 research × 2 模型 = 6 个调用，只许 2 个在途，其余排队。
    expect(state.started).toBe(2);
    expect(multiModelCallStats()).toMatchObject({ active: 2, queued: 4, cap: 2 });
    gate.resolve();
    const reports = await Promise.all(runs);
    expect(state.maxInFlight).toBe(2);
    for (const report of reports) {
      expect(report.results.every((r) => r.error === null && r.answer !== null)).toBe(true);
    }
    expect(multiModelCallStats()).toMatchObject({ active: 0, queued: 0 });
  });
});

test("batch76 multi_model 排队满只记该模型失败、不拖垮其他模型", async () => {
  await withEnv({ NYRA_LIMIT_MULTI_MODEL_CALLS: "1", NYRA_LIMIT_MULTI_MODEL_QUEUE: "0" }, async () => {
    const state = { inFlight: 0, maxInFlight: 0, started: 0 };
    const gate = deferred<void>();
    const factory = blockingFactory(state, gate.promise);
    const run = research(["a", "b"], "问题", { providerFactory: factory as never, timeout: 30 });
    await tick(); await tick();
    gate.resolve();
    const report = await run;
    const ok = report.results.filter((r) => r.error === null);
    const failed = report.results.filter((r) => r.error !== null);
    expect(ok.length).toBe(1);
    expect(failed.length).toBe(1);
    expect(failed[0]!.error).toContain("多模型并发排队已满");
    expect(failed[0]!.error).toContain("NYRA_LIMIT_MULTI_MODEL_QUEUE");
  });
});

test("batch76 multi_model 排队等待计入共享截止时间", async () => {
  await withEnv({ NYRA_LIMIT_MULTI_MODEL_CALLS: "1", NYRA_LIMIT_MULTI_MODEL_QUEUE: "40" }, async () => {
    const state = { inFlight: 0, maxInFlight: 0, started: 0 };
    const gate = deferred<void>();
    const factory = blockingFactory(state, gate.promise);
    const first = research(["a"], "问题一", { providerFactory: factory as never, timeout: 30 });
    await tick(); await tick();
    expect(state.started).toBe(1);
    // 第二次 research 截止 50ms：名额被占满，等到截止记失败，
    // 不无限等、也不在截止后才发调用。
    const second = await research(["b"], "问题二", { providerFactory: factory as never, timeout: 0.05 });
    expect(second.results[0]!.answer).toBeNull();
    expect(second.results[0]!.error).toContain("等待超时");
    expect(state.started).toBe(1);
    gate.resolve();
    const firstReport = await first;
    expect(firstReport.results[0]!.error).toBeNull();
    expect(multiModelCallStats()).toMatchObject({ active: 0, queued: 0 });
  });
});

test("batch76 multi_model 综合调用占名额且与并行段串行复用", async () => {
  await withEnv({ NYRA_LIMIT_MULTI_MODEL_CALLS: "1", NYRA_LIMIT_MULTI_MODEL_QUEUE: "0" }, async () => {
    const factory = (name: string, model: string | null) => ({
      name, model: model ?? "default", baseUrl: "https://fake.invalid",
      hasCredentials: () => true,
      listModels: async () => [],
      redact: (t: string) => t,
      chat: async () => ({ choices: [{ message: { content: "回答", tool_calls: [] } }] }),
    });
    const report = await research(["a"], "问题", {
      providerFactory: factory as never, synthesizer: "a", timeout: 30,
    });
    expect(report.results[0]!.error).toBeNull();
    expect(report.synthesis).toBe("回答");
    expect(report.synthesis_error).toBeNull();
  });
});

function allowReviewer() {
  return {
    calls: 0,
    async chat() {
      this.calls += 1;
      return { choices: [{ message: { content: JSON.stringify({ decision: "ALLOW", reason: "没问题" }) } }] };
    },
  };
}

test("batch76 reviewer 树外入闸：闸满 BLOCK fail-closed 且不调模型", async () => {
  await withEnv({ NYRA_LIMIT_AGENT_RUNS: "1", NYRA_LIMIT_AGENT_RUN_QUEUE: "0" }, async () => {
    expect(agentGate.stats().active).toBe(0);
    const holder = await agentGate.acquire("owner");
    try {
      const runner = allowReviewer();
      const verdict = await reviewToolCall({
        config: { reviewer: { enabled: true } },
        tool: "shell", args: { command: "ls" }, runner,
      });
      expect(verdict.decision).toBe("BLOCK");
      expect(verdict.source).toBe("unavailable");
      expect(verdict.reason).toContain("并发闸已满");
      expect(runner.calls).toBe(0);
    } finally {
      holder.release();
    }
  });
});

test("batch76 reviewer 树内借格：上限=1 不互等", async () => {
  await withEnv({ NYRA_LIMIT_AGENT_RUNS: "1", NYRA_LIMIT_AGENT_RUN_QUEUE: "0" }, async () => {
    const runner = allowReviewer();
    const verdict = await withGateSlot("owner", null, () =>
      reviewToolCall({
        config: { reviewer: { enabled: true } },
        tool: "shell", args: { command: "ls" }, runner,
      }));
    expect(verdict.decision).toBe("ALLOW");
    expect(runner.calls).toBe(1);
    expect(agentGate.stats()).toMatchObject({ active: 0, borrowed: 0 });
  });
});

test("batch76 reviewer peer 档不排队、闸满即 BLOCK", async () => {
  await withEnv({ NYRA_LIMIT_AGENT_RUNS: "2", NYRA_LIMIT_AGENT_RUN_QUEUE: "32" }, async () => {
    const holder = await agentGate.acquire("peer");
    try {
      const runner = allowReviewer();
      const verdict = await reviewToolCall({
        config: { reviewer: { enabled: true } },
        tool: "shell", args: { command: "ls" }, runner, gateClass: "peer",
      });
      expect(verdict.decision).toBe("BLOCK");
      expect(verdict.reason).toContain("并发闸已满");
      expect(runner.calls).toBe(0);
    } finally {
      holder.release();
    }
  });
});

test("batch76 judge 树外入闸：闸满 deny fail-closed 且不调模型", async () => {
  await withEnv({ NYRA_LIMIT_AGENT_RUNS: "1", NYRA_LIMIT_AGENT_RUN_QUEUE: "0" }, async () => {
    const holder = await agentGate.acquire("owner");
    try {
      let calls = 0;
      const runner = {
        async chat() {
          calls += 1;
          return { choices: [{ message: { content: JSON.stringify({ risk_score: 0, evidence: [], reason: "低风险" }) } }] };
        },
      };
      const result = await judgeToolCall({
        config: { judge: { enabled: true } },
        tool: "shell", args: { command: "ls" }, runner,
      });
      expect(result.verdict).toBe("deny");
      expect(result.source).toBe("unavailable");
      expect(result.reason).toContain("并发闸已满");
      expect(calls).toBe(0);
    } finally {
      holder.release();
    }
  });
});

test("batch76 smart 评审闸满 ESCALATE 交人工、绝不自动批准", async () => {
  await withEnv({ NYRA_LIMIT_AGENT_RUNS: "1", NYRA_LIMIT_AGENT_RUN_QUEUE: "0" }, async () => {
    const holder = await agentGate.acquire("owner");
    try {
      let calls = 0;
      const reviewer = {
        async chat() {
          calls += 1;
          return { choices: [{ message: { content: JSON.stringify({ verdict: "APPROVE", reason: "可以" }) } }] };
        },
      };
      const home = mkdtempSync(join(tmpdir(), "nyra-batch76-smart-"));
      const decision = await decideSmartApproval({
        tool: "write_file",
        summary: "写一个文件",
        config: { smart_approvals: { reviewer_enabled: true } },
        reviewer,
        home,
      });
      expect(decision.verdict).toBe("ESCALATE");
      expect(calls).toBe(0);
    } finally {
      holder.release();
    }
  });
});

test("batch76 verifier 验收模型闸满 not-verified fail-closed 且不调模型", async () => {
  await withEnv({ NYRA_LIMIT_AGENT_RUNS: "1", NYRA_LIMIT_AGENT_RUN_QUEUE: "0" }, async () => {
    const holder = await agentGate.acquire("owner");
    try {
      const dir = mkdtempSync(join(tmpdir(), "nyra-batch76-verifier-"));
      writeFileSync(join(dir, "a.txt"), "x\n", "utf-8");
      let calls = 0;
      const runner = {
        async chat() {
          calls += 1;
          return { choices: [{ message: { content: JSON.stringify({ decision: "ALLOW", reason: "好" }) } }] };
        },
      };
      const v = await verifyOutput({
        config: { verifier: { enabled: true } },
        input: {
          title: "改 a.txt", summary: "改了 a.txt，测试通过。", changedFiles: ["a.txt"],
          diffStat: " a.txt | 2 +-\n 1 file changed", worktreePath: dir, workdir: null, spentUsd: 0.01,
        },
        runner,
      });
      expect(v.status).toBe("not-verified");
      expect(v.source).toBe("unavailable");
      expect(v.reason).toContain("并发闸已满");
      expect(calls).toBe(0);
    } finally {
      holder.release();
    }
  });
});

test("batch76 分档接线守卫：peer/MCP/CLI 不回潮到默认档", () => {
  const root = join(import.meta.dir, "..", "..");
  const peer = readFileSync(join(root, "src/peer.ts"), "utf-8");
  expect(peer).toContain('gateClass: "peer"');
  const mcp = readFileSync(join(root, "src/mcp.ts"), "utf-8");
  expect(mcp).toContain('gateClass: callerClass === "owner" ? "owner" : "background"');
  const cli = readFileSync(join(root, "src/cli.ts"), "utf-8");
  expect(cli.match(/gateClass: "owner", \/\/ 第 76 批/g)?.length).toBe(2);
  const reviewer = readFileSync(join(root, "src/reviewer.ts"), "utf-8");
  expect(reviewer).toContain('withGateSlot(opts?.gateClass ?? "background"');
  const multi = readFileSync(join(root, "src/multiModel.ts"), "utf-8");
  expect(multi).toContain("NYRA_LIMIT_MULTI_MODEL_CALLS");
  expect(multi).toContain("NYRA_LIMIT_MULTI_MODEL_QUEUE");
});
