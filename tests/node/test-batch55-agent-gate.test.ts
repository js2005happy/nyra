// tests/node/test-batch55-agent-gate.test.ts — 第 55 批守卫：
// 全局并发 agent 闸。排队 FIFO、机主保留格、防饿死越队、peer 子顶
// 与直接拒、队列满拒、排队 abort 摘除、release 幂等、任务树借用
// 一格、类别缺省推导、DelegationBudget maxCalls、delegate task
// 超长拒。全部确定性断言（微任务冲刷），不断墙钟。
import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentGate, AgentGateBusyError, agentGate, type GateLease } from "../../src/agentGate.ts";
import { Agent, DelegationBudget } from "../../src/agent.ts";
import { CancelError, isCancelError } from "../../src/cancel.ts";

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

function gate(total: number, queueMax = 32): AgentGate {
  return new AgentGate(() => ({ total, queueMax }));
}

/** 记录放行顺序：lease 到手时把 label 推进 order。 */
function tracked(p: Promise<GateLease>, label: string, order: string[]): Promise<GateLease> {
  return p.then((lease) => { order.push(label); return lease; });
}

async function withEnvAsync<T>(vars: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const prev = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    prev.set(k, process.env[k]);
    process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of prev) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

class FakeProvider {
  name = "fake"; model = "fake-1"; baseUrl = "https://fake.invalid";
  calls = 0;
  script: Record<string, unknown>[];
  idx = 0;
  constructor(script: Record<string, unknown>[]) { this.script = script; }
  hasCredentials() { return true; }
  redact(t: string) { return t; }
  async listModels() { return ["fake-1"]; }
  async chat(): Promise<Record<string, unknown>> {
    this.calls += 1;
    const next = this.script[Math.min(this.idx, this.script.length - 1)];
    this.idx += 1;
    return next!;
  }
}

function textReply(text: string): Record<string, unknown> {
  return { choices: [{ message: { content: text, tool_calls: [] } }] };
}
function toolReply(id: string, name: string, args: Record<string, unknown>): Record<string, unknown> {
  return {
    choices: [{
      message: {
        content: "",
        tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
      },
    }],
  };
}

function setup() {
  const home = mkdtempSync(join(tmpdir(), "nyra-b55-home-"));
  const workdir = mkdtempSync(join(tmpdir(), "nyra-b55-wd-"));
  return { home, workdir };
}

test("Batch55.test_fifo_queue_at_cap", async () => {
  const g = gate(1);
  const order: string[] = [];
  const a = await g.acquire("background");
  const pb = tracked(g.acquire("background"), "b", order);
  const pc = tracked(g.acquire("background"), "c", order);
  await flush();
  expect(order).toEqual([]);
  expect(g.stats()).toMatchObject({ active: 1, queued: 2 });
  a.release();
  const b = await pb;
  await flush();
  expect(order).toEqual(["b"]); // FIFO：先到先得，c 还在等
  expect(g.stats()).toMatchObject({ active: 1, queued: 1 });
  b.release();
  const c = await pc;
  expect(order).toEqual(["b", "c"]);
  c.release();
  expect(g.stats()).toMatchObject({ active: 0, queued: 0 });
});

test("Batch55.test_owner_reserved_slot", async () => {
  const g = gate(3);
  const bg1 = await g.acquire("background");
  const bg2 = await g.acquire("background");
  // 非 owner 已占 total-1=2 格：还有 1 空格但那是机主保留格，
  // background 只能排队，owner 立即进。
  const order: string[] = [];
  const pbg3 = tracked(g.acquire("background"), "bg3", order);
  await flush();
  expect(order).toEqual([]);
  expect(g.stats()).toMatchObject({ active: 2, queued: 1 });
  const owner = await g.acquire("owner");
  expect(g.stats()).toMatchObject({ active: 3, queued: 1 });
  owner.release();
  await flush();
  expect(order).toEqual([]); // 保留格空出来也不给 background
  bg1.release();
  const bg3 = await pbg3;
  expect(order).toEqual(["bg3"]);
  bg2.release();
  bg3.release();
});

test("Batch55.test_cap_one_no_reservation", async () => {
  const g = gate(1);
  // total=1 不保留：background 能占唯一一格，owner 也只能排队。
  const bg = await g.acquire("background");
  const order: string[] = [];
  const powner = tracked(g.acquire("owner"), "owner", order);
  await flush();
  expect(order).toEqual([]);
  bg.release();
  const owner = await powner;
  expect(order).toEqual(["owner"]);
  owner.release();
  // peer 子顶 floor(1/2)=0 抬到至少 1：peer 能占唯一一格。
  const peer = await g.acquire("peer");
  await expect(g.acquire("peer")).rejects.toBeInstanceOf(AgentGateBusyError);
  peer.release();
});

test("Batch55.test_owner_priority_then_anti_starvation", async () => {
  const g = gate(3);
  const bg0 = await g.acquire("background");
  let owners: GateLease[] = [await g.acquire("owner"), await g.acquire("owner")];
  const order: string[] = [];
  const pbgW = tracked(g.acquire("background"), "bgW", order);
  // owner 优先：bgW 先排队，后到的 owner 仍先放行；连越 4 次。
  for (let i = 1; i <= 4; i++) {
    const powner = tracked(g.acquire("owner"), `owner${i}`, order);
    owners[0]!.release();
    owners = [owners[1]!, await powner];
    await flush();
    expect(order).toEqual(Array.from({ length: i }, (_, k) => `owner${k + 1}`));
    expect(g.stats().queued).toBe(1); // bgW 还在等
  }
  // 被越队已达 4 次：下一次放行强制 bgW 先于新 owner。
  const powner5 = tracked(g.acquire("owner"), "owner5", order);
  owners[0]!.release();
  const bgW = await pbgW;
  await flush();
  expect(order[order.length - 1]).toBe("bgW");
  expect(g.stats().queued).toBe(1); // owner5 还在等
  bg0.release();
  const owner5 = await powner5;
  bgW.release();
  owners[1]!.release();
  owner5.release();
  expect(g.stats()).toMatchObject({ active: 0, queued: 0 });
});

test("Batch55.test_peer_subcap_and_direct_reject", async () => {
  const g = gate(4); // peer 子顶 floor(4/2)=2
  const p1 = await g.acquire("peer");
  const p2 = await g.acquire("peer");
  const err = await g.acquire("peer").catch((e: unknown) => e);
  expect(err).toBeInstanceOf(AgentGateBusyError);
  expect((err as Error).message).toContain("2");
  expect((err as Error).message).toContain("NYRA_LIMIT_AGENT_RUNS");
  expect(g.stats().queued).toBe(0); // peer 不排队
  p1.release();
  const p3 = await g.acquire("peer");
  p2.release();
  p3.release();
  // 保留格也挡 peer：total=2、background 占 1（非 owner 已达
  // total-1），空格是机主的，peer 直接拒。
  const g2 = gate(2);
  const bg = await g2.acquire("background");
  await expect(g2.acquire("peer")).rejects.toBeInstanceOf(AgentGateBusyError);
  const owner = await g2.acquire("owner");
  bg.release();
  owner.release();
});

test("Batch55.test_queue_full_rejects", async () => {
  const g = gate(1, 1);
  const a = await g.acquire("owner");
  const pbg = g.acquire("background");
  const err = await g.acquire("background").catch((e: unknown) => e);
  expect(err).toBeInstanceOf(AgentGateBusyError);
  expect((err as Error).message).toContain("NYRA_LIMIT_AGENT_RUN_QUEUE");
  expect((err as Error).message).toContain("1");
  a.release();
  (await pbg).release();
  // queueMax=0：不排队，拿不到直接拒。
  const g0 = gate(1, 0);
  const held = await g0.acquire("owner");
  await expect(g0.acquire("background")).rejects.toBeInstanceOf(AgentGateBusyError);
  held.release();
});

test("Batch55.test_queued_abort_removes_waiter", async () => {
  const g = gate(1);
  const a = await g.acquire("owner");
  const ctl = new AbortController();
  const pbg = g.acquire("background", ctl.signal);
  await flush();
  expect(g.stats().queued).toBe(1);
  ctl.abort(); // 裸 AbortError 映射 stop
  const err = await pbg.catch((e: unknown) => e);
  expect(isCancelError(err)).toBe(true);
  expect((err as CancelError).reason).toBe("stop");
  expect(g.stats().queued).toBe(0);
  a.release();
  // 死等待者不吞格子：下一位立即拿到。
  const b = await g.acquire("background");
  b.release();
  // 已 abort 的信号：有空格也直接抛，原因原样保留。
  const ctl2 = new AbortController();
  ctl2.abort(new CancelError("timeout"));
  const err2 = await g.acquire("owner", ctl2.signal).catch((e: unknown) => e);
  expect(isCancelError(err2)).toBe(true);
  expect((err2 as CancelError).reason).toBe("timeout");
  expect(g.stats()).toMatchObject({ active: 0, queued: 0 });
});

test("Batch55.test_release_idempotent", async () => {
  const g = gate(1);
  const a = await g.acquire("owner");
  const order: string[] = [];
  const pb = tracked(g.acquire("background"), "b", order);
  const pc = tracked(g.acquire("background"), "c", order);
  a.release();
  a.release(); // 幂等：第二次不放行 c、不把计数打负
  const b = await pb;
  await flush();
  expect(order).toEqual(["b"]);
  expect(g.stats()).toMatchObject({ active: 1, queued: 1 });
  b.release();
  b.release();
  const c = await pc;
  c.release();
  c.release();
  expect(g.stats()).toMatchObject({ active: 0, queued: 0 });
});

test("Batch55.test_singleton_env_read_live", async () => {
  await withEnvAsync({ NYRA_LIMIT_AGENT_RUNS: "1", NYRA_LIMIT_AGENT_RUN_QUEUE: "4" }, async () => {
    const held = await agentGate.acquire("owner");
    const order: string[] = [];
    const pbg = tracked(agentGate.acquire("background"), "bg", order);
    await flush();
    expect(order).toEqual([]);
    // env 现读放宽到 2：下一次 acquire 先泵排队者（bg 先得格），
    // 新到的 owner 不插队、自己排队。
    process.env.NYRA_LIMIT_AGENT_RUNS = "2";
    const powner = tracked(agentGate.acquire("owner"), "owner", order);
    const bg = await pbg;
    await flush();
    expect(order).toEqual(["bg"]);
    held.release();
    const owner = await powner;
    bg.release();
    owner.release();
    expect(agentGate.stats()).toMatchObject({ active: 0, queued: 0 });
  });
});

test("Batch55.test_tree_borrows_one_slot_cap_one", async () => {
  const { home, workdir } = setup();
  await withEnvAsync({ NYRA_LIMIT_AGENT_RUNS: "1", NYRA_LIMIT_AGENT_RUN_QUEUE: "0" }, async () => {
    // cap=1 且不排队：子 agent 若另占一格必然被拒；借用父级格子
    // 才能跑完——跑完即证明整棵树只占一格。
    const provider = new FakeProvider([
      toolReply("c1", "delegate", { task: "数一数", max_turns: 3 }),
      textReply("子任务结果：42"),
      textReply("父级收尾：42"),
    ]);
    const agent = new Agent(provider as never, {
      workdir, home, mode: "full", maxTurns: 5, skillsDirs: [],
    });
    const out = await agent.run("派个子任务数一数");
    expect(out).toContain("父级收尾");
    expect(agentGate.stats()).toMatchObject({ active: 0, queued: 0 });
  });
});

test("Batch55.test_busy_error_not_swallowed_by_cancel_convergence", async () => {
  const { home, workdir } = setup();
  await withEnvAsync({ NYRA_LIMIT_AGENT_RUNS: "1", NYRA_LIMIT_AGENT_RUN_QUEUE: "0" }, async () => {
    const held = await agentGate.acquire("owner");
    try {
      const agent = new Agent(new FakeProvider([textReply("不该跑到")]) as never, {
        workdir, home, mode: "full", skillsDirs: [],
      });
      const err = await agent.run("后台任务").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AgentGateBusyError);
      expect(isCancelError(err)).toBe(false);
    } finally {
      held.release();
    }
  });
});

test("Batch55.test_gate_class_default_derivation", () => {
  const { home, workdir } = setup();
  const mk = (opts: Record<string, unknown>) =>
    new Agent(new FakeProvider([]) as never, { workdir, home, mode: "full", skillsDirs: [], ...opts });
  expect(mk({}).gateClass).toBe("background"); // 绝不缺省 owner
  expect(mk({ origin: "local" }).gateClass).toBe("background");
  expect(mk({ origin: "peer" }).gateClass).toBe("peer");
  expect(mk({ gateClass: "owner" }).gateClass).toBe("owner"); // 显式才给 owner
  expect(mk({ origin: "peer", gateClass: "background" }).gateClass).toBe("background");
});

test("Batch55.test_same_instance_reentry_rejected", async () => {
  const { home, workdir } = setup();
  let releaseChat: (() => void) | null = null;
  const provider = new FakeProvider([textReply("跑完了")]);
  const origChat = provider.chat.bind(provider);
  provider.chat = async () => {
    await new Promise<void>((resolve) => { releaseChat = resolve; });
    return origChat();
  };
  const agent = new Agent(provider as never, { workdir, home, mode: "full", skillsDirs: [] });
  const first = agent.run("第一轮");
  // 第 88 批：run 首轮前有真 async IO（loadSoulAsync 等），微任务
  // 冲刷不够，改宏任务轮询等 chat 被调到（截止 5 秒，断言不变）。
  for (let i = 0; i < 500 && !releaseChat; i++) await new Promise((r) => setTimeout(r, 10));
  expect(releaseChat).not.toBeNull();
  const err = await agent.run("并发第二轮").catch((e: unknown) => e);
  expect(err).toBeInstanceOf(Error);
  expect((err as Error).message).toContain("正在运行中");
  const err2 = await agent.resume("并发续跑").catch((e: unknown) => e);
  expect((err2 as Error).message).toContain("正在运行中");
  releaseChat!();
  expect(await first).toContain("跑完了");
});

test("Batch55.test_delegation_budget_max_calls", () => {
  const custom = new DelegationBudget(3);
  expect(custom.maxCalls).toBe(3);
  expect(custom.remaining()).toBe(3);
  expect(custom.consume()).toBe(true);
  expect(custom.consume()).toBe(true);
  expect(custom.consume(1)).toBe(true); // 每层独立
  expect(custom.consume()).toBe(true);
  expect(custom.consume()).toBe(false);
  expect(custom.remaining()).toBe(0);
  expect(custom.remaining(1)).toBe(2);
  expect(custom.layerUsage()).toEqual([
    { depth: 0, used: 3, remaining: 0 },
    { depth: 1, used: 1, remaining: 2 },
  ]);
  const dflt = new DelegationBudget();
  expect(dflt.maxCalls).toBe(8);
  expect(dflt.remaining()).toBe(8);
});

test("Batch55.test_delegate_task_too_long_rejected_budget_untouched", async () => {
  const { home, workdir } = setup();
  await withEnvAsync({ NYRA_LIMIT_DELEGATE_TASK_CHARS: "256" }, async () => {
    const budget = new DelegationBudget();
    const agent = new Agent(new FakeProvider([textReply("子任务完成")]) as never, {
      workdir, home, mode: "full", skillsDirs: [], delegateBudget: budget,
    });
    const tooLong = await agent.delegateDetailed("x".repeat(257), 3);
    expect(tooLong.ok).toBe(false);
    expect(tooLong.text).toContain("256");
    expect(tooLong.text).toContain("NYRA_LIMIT_DELEGATE_TASK_CHARS");
    expect(budget.remaining()).toBe(8); // 入口拒绝不消费预算
    // 恰好上限不因长度被拒（子任务正常跑完），预算这才消费 1。
    const atCap = await agent.delegateDetailed("y".repeat(256), 3);
    expect(atCap.ok).toBe(true);
    expect(budget.remaining()).toBe(7);
  });
});
