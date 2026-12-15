// tests/node/test-batch70-workflow-signal.test.ts — 第 70 批子任务 3。
// workflow 调用方传 signal：在途 provider.chat 真取消、预取消不执行、
// 触发器/线程 cron 同一信号透传且取消不记连续失败、守护睡眠可中断、
// 各 CLI/daemon/gateway 入口源码接线。
import { test, expect } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installProcessCancelSignal, CancelController } from "../../src/cancel.ts";
import { runWorkflowDefinition, importWorkflow, loadWorkflowRegistry, saveWorkflowRegistry } from "../../src/workflow.ts";
import type { WorkflowDefinition } from "../../src/workflow.ts";
import {
  runDueWorkflowTriggers, fireWorkflowEventTriggers,
  setWorkflowTriggersEnabled, loadWorkflowTriggerState,
} from "../../src/workflowTriggers.ts";
import { createThread, addThreadCron, fireDueThreadCrons, listThreadCrons } from "../../src/threads.ts";
import { runDaemon } from "../../src/scheduler.ts";
import { agentGate } from "../../src/agentGate.ts";
import type { ProviderLike } from "../../src/providers.ts";

const MON_1030 = new Date(2026, 0, 5, 10, 30);

function tempHome(): string {
  const h = mkdtempSync(join(tmpdir(), "nyra-wf70-"));
  mkdirSync(join(h, "workflows"), { recursive: true });
  return h;
}

async function importAndActivate(home: string, def: Record<string, unknown>): Promise<void> {
  const file = join(home, `${String(def.name)}.json`);
  writeFileSync(file, JSON.stringify(def));
  await importWorkflow(home, file);
  const registry = loadWorkflowRegistry(home);
  const entry = registry.workflows.find((w) => w.name === def.name);
  if (!entry) throw new Error("导入后注册表里没有该工作流");
  entry.status = "active";
  saveWorkflowRegistry(home, registry);
}

function triggerDef(name: string, triggers: unknown[]): Record<string, unknown> {
  return {
    name, version: 1, mode: "fixed",
    inputs: { file: "/tmp/x.txt" },
    triggers,
    steps: [{ id: "read", type: "tool", tool: "read_file", args: { path: "{{inputs.file}}" } }],
  };
}

test("Batch70WorkflowSignal.test_process_cancel_helper", () => {
  const proc = new EventEmitter();
  const cancel = installProcessCancelSignal(proc as never);
  expect(proc.listenerCount("SIGINT")).toBe(1);
  expect(proc.listenerCount("SIGTERM")).toBe(1);
  proc.emit("SIGINT");
  expect(cancel.signal.aborted).toBe(true);
  expect(cancel.firedSignal()).toBe("SIGINT");
  cancel.dispose();
  expect(proc.listenerCount("SIGTERM")).toBe(0);
});

test("Batch70WorkflowSignal.test_inflight_provider_chat_cancelled", async () => {
  const home = tempHome();
  const controller = new CancelController();
  let seenSignal: AbortSignal | undefined;
  let chatStarted!: () => void;
  const started = new Promise<void>((r) => { chatStarted = r; });
  const provider: ProviderLike = {
    name: "fake", model: "fake-model", baseUrl: "",
    hasCredentials: () => true,
    chat: (_messages, _tools, _timeout, opts) => new Promise((_resolve, reject) => {
      seenSignal = opts?.signal;
      chatStarted();
      opts?.signal?.addEventListener("abort", () => reject(new Error("aborted-by-test")), { once: true });
    }),
    listModels: async () => ["fake-model"],
    redact: (t: string) => t,
  };
  const def: WorkflowDefinition = {
    name: "取消测试", version: 1, mode: "fixed",
    steps: [{ id: "ask", type: "llm", prompt: "你好" }],
  };
  const running = runWorkflowDefinition(home, def, {}, {
    workdir: home, mode: "normal", interactive: false,
    providerFactory: async () => provider,
    signal: controller.signal,
  });
  await started;
  expect(seenSignal).toBe(controller.signal);
  controller.abort("stop");
  const run = await running;
  expect(run.status).toBe("failed");
  expect(agentGate.stats().active).toBe(0);
}, 30000);

test("Batch70WorkflowSignal.test_preaborted_tool_step_not_executed", async () => {
  const home = tempHome();
  const target = join(home, "should-not-exist.txt");
  const controller = new CancelController();
  controller.abort("stop");
  const def: WorkflowDefinition = {
    name: "预取消", version: 1, mode: "fixed",
    steps: [{ id: "w", type: "tool", tool: "write_file", args: { path: target, content: "x" } }],
  };
  const run = await runWorkflowDefinition(home, def, {}, {
    workdir: home, mode: "auto", interactive: false,
    providerFactory: async () => { throw new Error("不应取 provider"); },
    signal: controller.signal,
  });
  expect(run.status).toBe("failed");
  expect(existsSync(target)).toBe(false);
});

test("Batch70WorkflowSignal.test_triggers_passthrough_and_preaborted", async () => {
  const home = tempHome();
  await importAndActivate(home, triggerDef("定时读", [
    { type: "schedule", cron: "30 10 * * *" },
    { type: "event", event: "mail:new" },
  ]));
  setWorkflowTriggersEnabled(home, true);

  // 预取消：不跑、不推进 lastFired、不标记 firedEvents。
  const pre = new CancelController();
  pre.abort("stop");
  let calls = 0;
  const runFn = async () => { calls++; return { id: "run-x" }; };
  const r0 = await runDueWorkflowTriggers(home, { now: MON_1030, runFn, signal: pre.signal });
  expect(r0.skipped).toContain("已取消");
  expect(calls).toBe(0);
  expect(loadWorkflowTriggerState(home).lastFired).toEqual({});
  const e0 = await fireWorkflowEventTriggers(home, { type: "mail:new", id: "m1" } as never, { now: MON_1030, runFn, signal: pre.signal });
  expect(e0.skipped).toContain("已取消");
  expect(calls).toBe(0);

  // 同一信号对象透传到 runFn。
  const controller = new CancelController();
  let seen: AbortSignal | null | undefined;
  const r1 = await runDueWorkflowTriggers(home, {
    now: MON_1030,
    signal: controller.signal,
    runFn: async (_h, _n, signal) => { seen = signal; return { id: "run-1" }; },
  });
  expect(r1.fired).toHaveLength(1);
  expect(seen).toBe(controller.signal);
});

test("Batch70WorkflowSignal.test_cancel_does_not_count_as_failure", async () => {
  const home = tempHome();
  await importAndActivate(home, triggerDef("会取消", [{ type: "schedule", cron: "30 10 * * *" }]));
  setWorkflowTriggersEnabled(home, true);
  const controller = new CancelController();
  const r = await runDueWorkflowTriggers(home, {
    now: MON_1030,
    signal: controller.signal,
    runFn: async () => { controller.abort("stop"); throw new Error("cancelled"); },
  });
  expect(r.fired).toHaveLength(1);
  // 取消既不增也不清连续失败计数。
  expect(loadWorkflowTriggerState(home).consecutive_failures ?? {}).toEqual({});
});

test("Batch70WorkflowSignal.test_thread_cron_passthrough_and_preaborted", async () => {
  const home = tempHome();
  const workdir = tempHome();
  await importAndActivate(home, triggerDef("weekly-review", []));
  setWorkflowTriggersEnabled(home, true);
  const t = createThread(home, "每周复盘");
  addThreadCron(home, t.id, "30 10 * * 1", "weekly-review");

  const pre = new CancelController();
  pre.abort("stop");
  let calls = 0;
  const r0 = await fireDueThreadCrons(home, {
    now: MON_1030, workdir, signal: pre.signal,
    runFn: async () => { calls++; return { id: "run-x" }; },
  });
  expect(r0.skipped).toContain("已取消");
  expect(calls).toBe(0);
  expect(listThreadCrons(home, t.id)[0]?.last_fired ?? null).toBeNull();

  const controller = new CancelController();
  let seen: AbortSignal | null | undefined;
  const r1 = await fireDueThreadCrons(home, {
    now: MON_1030, workdir, signal: controller.signal,
    runFn: async (_h, _n, _w, signal) => { seen = signal; return { id: "run-1" }; },
  });
  expect(r1.fired).toHaveLength(1);
  expect(seen).toBe(controller.signal);
});

test("Batch70WorkflowSignal.test_daemon_sleep_interruptible", async () => {
  const controller = new CancelController();
  controller.abort("stop");
  let rounds = 0;
  const code = await runDaemon(async () => { rounds++; return "ok"; }, {
    interval: 60000, signal: controller.signal,
    pollers: [async () => { rounds++; }],
  });
  expect(code).toBe(0);
  expect(rounds).toBe(0);
});

test("Batch70WorkflowSignal.test_caller_wiring_source", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), "src", p), "utf-8");
  const workflow = read("workflow.ts");
  // 两处 provider.chat 都带 signal，不留裸调用。
  expect(workflow.match(/provider\.chat\(messages, null, undefined, \{ signal:/g)?.length).toBe(2);
  expect(workflow).not.toContain("provider.chat(messages)");
  expect(workflow).toContain("installProcessCancelSignal()");
  expect(read("templates.ts")).toContain("installProcessCancelSignal()");
  expect(read("interruptCli.ts")).toContain("installProcessCancelSignal()");
  expect(read("stepCheckpointCli.ts")).toContain("installProcessCancelSignal()");
  expect(read("calendarCli.ts")).toContain("installProcessCancelSignal()");
  const cli = read("cli.ts");
  expect(cli).toContain("installProcessCancelSignal()");
  expect(cli).toContain("pollGmailTriggers");
  const gateway = read("gateway.ts");
  expect(gateway).toContain("workflowTriggerCancels");
  expect(gateway).toContain("fireWorkflowEventTriggers");
});
