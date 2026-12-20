// tests/node/test-batch125-run-control.test.ts — 第125批：主运行中途
// 纠正/暂停/恢复/重试闭环。审计结论：子 agent steer（H-2）、stop、
// rewind fork、换模型此前已有；主会话运行中纠正与暂停此前无入口
// （gateway 发送撞 running 直接 409），本批补齐。
import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "../../src/agent.ts";
import { Gateway } from "../../src/gateway.ts";
import { REGISTERED_EVENT_TYPES } from "../../src/runs.ts";

function setup() {
  return {
    home: mkdtempSync(join(tmpdir(), "nyra-b125-home-")),
    workdir: mkdtempSync(join(tmpdir(), "nyra-b125-wd-")),
  };
}

class GatedProvider {
  name = "fake"; model = "fake-1"; baseUrl = "https://fake.invalid";
  calls: Record<string, unknown>[][] = [];
  replies: string[];
  gate: Promise<void> | null = null;
  release: () => void = () => {};
  constructor(replies: string[]) { this.replies = replies; }
  hasCredentials() { return true; }
  redact(t: string) { return t; }
  async listModels() { return ["fake-1"]; }
  arm() { this.gate = new Promise<void>((r) => { this.release = r; }); }
  async chat(messages: Record<string, unknown>[]): Promise<Record<string, unknown>> {
    this.calls.push(messages.map((m) => ({ ...m })));
    if (this.gate) { const g = this.gate; this.gate = null; await g; }
    const text = this.replies[Math.min(this.calls.length - 1, this.replies.length - 1)]!;
    return { choices: [{ message: { content: text, tool_calls: [] } }] };
  }
}

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

test("batch125: 事件登记齐全", () => {
  for (const t of ["run_steer_queued", "run_steer_consumed", "run_paused", "run_resumed"]) {
    expect(REGISTERED_EVENT_TYPES).toContain(t);
  }
});

test("batch125: 最终回复生成期间排队的纠正注入续跑，不结束", async () => {
  const { home, workdir } = setup();
  const provider = new GatedProvider(["第一版答案", "按纠正后的答案"]);
  const agent = new Agent(provider as never, { home, workdir, mode: "full", skillsDirs: [] });
  const events: string[] = [];
  agent.onEvent = (kind) => { events.push(kind); };
  provider.arm();
  const run = agent.run("做一件事");
  await tick();
  expect(agent.isRunning).toBe(true);
  const queued = agent.queueSteer("改成做另一件", "owner");
  expect(queued?.queued).toBe(1);
  provider.release();
  const final = await run;
  expect(final).toBe("按纠正后的答案");
  expect(provider.calls.length).toBe(2);
  const second = JSON.stringify(provider.calls[1]);
  expect(second).toContain("改成做另一件");
  expect(second).toContain("运行中纠正");
  expect(events).toContain("run_steer_queued");
  expect(events).toContain("run_steer_consumed");
  expect(agent.pendingSteers).toBe(0);
});

test("batch125: 暂停在检查点停住，恢复后才结束", async () => {
  const { home, workdir } = setup();
  const provider = new GatedProvider(["答案"]);
  const agent = new Agent(provider as never, { home, workdir, mode: "full", skillsDirs: [] });
  provider.arm();
  let done = false;
  const run = agent.run("任务").then((t) => { done = true; return t; });
  await tick();
  expect(agent.requestPause()).toBe(true);
  expect(agent.requestPause()).toBe(false); // 已暂停幂等
  provider.release();
  await tick(200);
  expect(done).toBe(false);
  expect(agent.isPaused).toBe(true);
  expect(agent.resumeRun()).toBe(true);
  expect(await run).toBe("答案");
  expect(done).toBe(true);
});

test("batch125: 暂停等待中 stop 优先收敛", async () => {
  const { home, workdir } = setup();
  const provider = new GatedProvider(["答案"]);
  const agent = new Agent(provider as never, { home, workdir, mode: "full", skillsDirs: [] });
  provider.arm();
  const run = agent.run("任务");
  await tick();
  agent.requestPause();
  provider.release();
  await tick(150);
  expect(agent.requestStop()).toBe(true);
  const final = await run;
  expect(final).toContain("已取消");
  expect(agent.isPaused).toBe(false);
});

test("batch125: 守卫——不在跑不假排队、空文本拒、队列封顶", async () => {
  const { home, workdir } = setup();
  const provider = new GatedProvider(["答案"]);
  const agent = new Agent(provider as never, { home, workdir, mode: "full", skillsDirs: [] });
  expect(agent.queueSteer("x")).toBeNull();
  expect(agent.requestPause()).toBe(false);
  provider.arm();
  const run = agent.run("任务");
  await tick();
  expect(() => agent.queueSteer("   ")).toThrow("不能为空");
  expect(() => agent.queueSteer("x".repeat(8001))).toThrow("8000");
  for (let i = 0; i < 16; i++) agent.queueSteer(`纠正${i}`);
  expect(() => agent.queueSteer("第17条")).toThrow("已满");
  agent.requestStop();
  provider.release();
  await run;
  expect(agent.pendingSteers).toBe(0); // 结束清队列，不带进下一轮
});

test("batch125: gateway steer/pause/resume/retry 守卫", async () => {
  const { home, workdir } = setup();
  const gw = new Gateway({ home, workdir, host: "127.0.0.1", port: 0, config: {} });
  const sid = gw.newSession();
  // 不在跑：steer/pause 明确报错，retry 无任务报错。
  expect(gw.steerSession(sid, "纠正").ok).toBe(false);
  expect(gw.pauseSession(sid).ok).toBe(false);
  expect(gw.resumeSession(sid).ok).toBe(false);
  await expect(gw.retrySession(sid)).rejects.toThrow("无可重试");
  await expect(gw.retrySession("不存在的会话id")).rejects.toThrow();
});
