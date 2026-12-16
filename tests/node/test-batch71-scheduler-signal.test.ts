// tests/node/test-batch71-scheduler-signal.test.ts — 第 71 批子任务 C。
// 定时任务 agent.run 接守护取消信号：同一信号透传到工厂/agent.run、
// 在途 provider.chat 真取消、取消记 cancelled 不记 error（不计失败）、
// 未轮到/预取消不执行、关停有界宽限落账不等自然落定、认领时刻
// last_run 不再推进、合并清认领标记、cli/gateway 工厂源码接线。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CancelController, CancelError, cancelErrorFromSignal } from "../../src/cancel.ts";
import {
  claimDueScheduleTasks, loadSchedule, mergeScheduleResults, runClaimedScheduleTasks,
  runDaemon, saveSchedule, validateTask, type ScheduleTask,
} from "../../src/scheduler.ts";
import { Agent } from "../../src/agent.ts";

function tmpHome(): string {
  return mkdtempSync(join(tmpdir(), "nyra-sched71-"));
}

function task(name: string): ScheduleTask {
  return validateTask({ name, prompt: "做事", every_seconds: 3600, mode: "auto" });
}

test("Batch71SchedulerSignal.test_signal_passthrough_and_inflight_cancel_not_error", async () => {
  const controller = new CancelController();
  let seen: AbortSignal | null | undefined;
  let started!: () => void;
  const startedP = new Promise<void>((r) => { started = r; });
  const running = runClaimedScheduleTasks([task("晨报")], async (_t, signal) => {
    seen = signal;
    started();
    await new Promise<void>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new CancelError("stop")), { once: true });
    });
    return "不应到达";
  }, new Date(), undefined, { signal: controller.signal, cancelGraceMs: 1000 });
  await startedP;
  expect(seen).toBe(controller.signal);
  controller.abort("stop");
  const results = await running;
  expect(results).toHaveLength(1);
  expect(results[0]?.status).toBe("cancelled");
  expect(results[0]?.summary).toContain("已取消");
});

test("Batch71SchedulerSignal.test_preaborted_and_remaining_tasks_not_executed", async () => {
  const controller = new CancelController();
  let calls = 0;
  const results = await runClaimedScheduleTasks([task("a"), task("b")], async () => {
    calls += 1;
    controller.abort("stop");
    throw new CancelError("stop");
  }, new Date(), undefined, { signal: controller.signal, cancelGraceMs: 1000 });
  // 第一条在途取消，第二条根本不调用工厂，两条都记 cancelled。
  expect(calls).toBe(1);
  expect(results.map((r) => r.status)).toEqual(["cancelled", "cancelled"]);
  expect(results[1]?.summary).toContain("未执行");

  const pre = new CancelController();
  pre.abort("stop");
  let preCalls = 0;
  const preResults = await runClaimedScheduleTasks([task("c")], async () => {
    preCalls += 1;
    return "ok";
  }, new Date(), undefined, { signal: pre.signal });
  expect(preCalls).toBe(0);
  expect(preResults[0]?.status).toBe("cancelled");
});

test("Batch71SchedulerSignal.test_grace_bounds_shutdown_wait", async () => {
  const controller = new CancelController();
  let calls = 0;
  const t0 = Date.now();
  const running = runClaimedScheduleTasks([task("慢任务"), task("下一条")], async () => {
    calls += 1;
    // 工厂无视信号、3000ms 后才落定：关停不等它自然落定。
    await new Promise((r) => setTimeout(r, 3000));
    return "迟到结果";
  }, new Date(), undefined, { signal: controller.signal, cancelGraceMs: 50 });
  setTimeout(() => controller.abort("stop"), 20);
  const results = await running;
  const elapsed = Date.now() - t0;
  expect(elapsed).toBeLessThan(1500);
  expect(calls).toBe(1);
  expect(results.map((r) => r.status)).toEqual(["cancelled", "cancelled"]);
  expect(results[0]?.summary).toContain("宽限");
  // 迟到落定不产生未处理拒绝、不改已落账结果。
  await new Promise((r) => setTimeout(r, 350));
  expect(results[0]?.status).toBe("cancelled");
});

test("Batch71SchedulerSignal.test_generic_error_during_shutdown_is_cancelled_not_error", async () => {
  const controller = new CancelController();
  const running = runClaimedScheduleTasks([task("a")], async (_t, signal) => {
    await new Promise<void>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("aborted-by-provider")), { once: true });
    });
    return "不应到达";
  }, new Date(), undefined, { signal: controller.signal, cancelGraceMs: 1000 });
  setTimeout(() => controller.abort("stop"), 20);
  const results = await running;
  expect(results[0]?.status).toBe("cancelled");
  expect(results[0]?.summary).toContain("aborted-by-provider");
});

test("Batch71SchedulerSignal.test_no_signal_and_genuine_outcomes_unchanged", async () => {
  const ok = await runClaimedScheduleTasks([task("a")], async () => "完成");
  expect(ok[0]?.status).toBe("ok");
  const err = await runClaimedScheduleTasks([task("b")], async () => { throw new Error("炸了"); });
  expect(err[0]?.status).toBe("error");
  expect(err[0]?.summary).toContain("炸了");
  // 宽限内真跑完的记 ok（取消请求没掐断已完成的结果）。
  const controller = new CancelController();
  const running = runClaimedScheduleTasks([task("c")], async () => {
    await new Promise((r) => setTimeout(r, 40));
    return "真完成";
  }, new Date(), undefined, { signal: controller.signal, cancelGraceMs: 1000 });
  setTimeout(() => controller.abort("stop"), 10);
  const done = await running;
  expect(done[0]?.status).toBe("ok");
  expect(done[0]?.summary).toBe("真完成");
});

test("Batch71SchedulerSignal.test_daemon_shutdown_merges_cancelled_and_clears_claim", async () => {
  const home = tmpHome();
  const path = join(home, "schedule.json");
  saveSchedule({ tasks: [task("晨报")] }, path);
  const controller = new CancelController();
  let started!: () => void;
  const startedP = new Promise<void>((r) => { started = r; });
  let pollerRan = false;
  const daemon = runDaemon(async (_t, signal) => {
    started();
    await new Promise<void>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new CancelError("stop")), { once: true });
    });
    return "不应到达";
  }, {
    interval: 60000, path, signal: controller.signal, cancelGraceMs: 1000,
    pollers: [async () => { pollerRan = true; }],
  });
  await startedP;
  const claimedAt = loadSchedule(path).tasks[0]?.last_run;
  expect(loadSchedule(path).tasks[0]?.last_status).toBe("running");
  controller.abort("stop");
  const rounds = await daemon;
  expect(rounds).toBe(1);
  expect(pollerRan).toBe(false);
  const after = loadSchedule(path).tasks[0];
  expect(after?.last_status).toBe("cancelled");
  // last_run 停在认领时刻，不因取消再推进；认领标记已清。
  expect(after?.last_run).toBe(claimedAt);
  expect(after?.claim_token).toBeUndefined();
  expect(after?.claim_pid).toBeUndefined();
});

test("Batch71SchedulerSignal.test_daemon_preaborted_claims_nothing", async () => {
  const home = tmpHome();
  const path = join(home, "schedule.json");
  saveSchedule({ tasks: [task("晨报")] }, path);
  const controller = new CancelController();
  controller.abort("stop");
  let calls = 0;
  const rounds = await runDaemon(async () => { calls += 1; return "ok"; }, {
    interval: 60000, path, signal: controller.signal,
  });
  expect(rounds).toBe(0);
  expect(calls).toBe(0);
  // 没认领：last_run 不推进、状态不改。
  const after = loadSchedule(path).tasks[0];
  expect(after?.last_run ?? null).toBeNull();
  expect(after?.last_status ?? null).toBeNull();
});

test("Batch71SchedulerSignal.test_claim_merge_roundtrip_cancelled", async () => {
  const home = tmpHome();
  const path = join(home, "schedule.json");
  saveSchedule({ tasks: [task("晨报")] }, path);
  const claimed = claimDueScheduleTasks(path, new Date());
  expect(claimed).toHaveLength(1);
  const controller = new CancelController();
  controller.abort("stop");
  const results = await runClaimedScheduleTasks(claimed, async () => "不应执行",
    new Date(), undefined, { signal: controller.signal });
  expect(mergeScheduleResults(path, results)).toBe(1);
  const after = loadSchedule(path).tasks[0];
  expect(after?.last_status).toBe("cancelled");
  expect(after?.claim_token).toBeUndefined();
});

test("Batch71SchedulerSignal.test_agent_run_inflight_chat_cancelled_via_factory", async () => {
  const home = tmpHome();
  const workdir = tmpHome();
  let chatSignal: AbortSignal | undefined;
  let chatStarted!: () => void;
  const startedP = new Promise<void>((r) => { chatStarted = r; });
  const provider = {
    name: "fake", model: "fake-model", baseUrl: "",
    hasCredentials: () => true,
    redact: (t: string) => t,
    listModels: async () => ["fake-model"],
    chat: async (_m: unknown[], _t?: unknown, _timeout?: number, opts?: { signal?: AbortSignal }) => {
      chatSignal = opts?.signal;
      chatStarted();
      await new Promise<void>((_resolve, reject) => {
        const sig = opts?.signal;
        if (!sig) return;
        if (sig.aborted) { reject(cancelErrorFromSignal(sig, "stop")); return; }
        sig.addEventListener("abort", () => reject(cancelErrorFromSignal(sig, "stop")), { once: true });
      });
      throw new Error("unreachable");
    },
  };
  const controller = new CancelController();
  // 与 cli/gateway 工厂同口径：信号进 agent.run，关停取消转抛。
  const running = runClaimedScheduleTasks([task("晨报")], async (t, signal) => {
    const agent = new Agent(provider as never, {
      workdir, home, mode: "readonly", skillsDirs: [], interactive: false,
    });
    const out = await agent.run(t.prompt, { signal: signal ?? undefined });
    if (signal?.aborted && agent.lastCancelledReason) {
      throw new CancelError(agent.lastCancelledReason);
    }
    return out;
  }, new Date(), undefined, { signal: controller.signal, cancelGraceMs: 2000 });
  await startedP;
  expect(chatSignal?.aborted).toBe(false);
  controller.abort("stop");
  const results = await running;
  expect(chatSignal?.aborted).toBe(true);
  expect(results[0]?.status).toBe("cancelled");
}, 30000);

test("Batch71SchedulerSignal.test_caller_wiring_source", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), "src", p), "utf-8");
  const cli = read("cli.ts");
  expect(cli).toContain("agent.run(task.prompt, { signal: runSignal })");
  expect(cli).not.toContain("agent.run(task.prompt)");
  const gateway = read("gateway.ts");
  expect(gateway).toContain("agent.run(task.prompt, { signal: signal ?? undefined })");
  expect(gateway).not.toContain("agent.run(task.prompt)");
  expect(gateway).toContain("schedulerCancel");
  const scheduler = read("scheduler.ts");
  expect(scheduler).toContain("SCHEDULE_CANCEL_GRACE_MS");
  expect(scheduler).not.toContain("agent.run 本身不接信号");
});
