// tests/node/test-batch44-marker-order.test.ts — 第 44 批任务簇 1
// 「标记先推进后落盘」：标记只在真落盘/真发送后推进，失败回滚重试。
// 全部临时 home + 注入失败（目录占位/符号链接/发送桩），不断墙钟。
import { test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UsageLedger } from "../../src/usageLedger.ts";
import type { UsageSnapshot } from "../../src/usage.ts";
import { findCallLedgerEntry, syncCallLedger } from "../../src/callLedger.ts";
import {
  addCheckScript, addHeartbeatMonitor, confirmCommitment, listCommitments,
  listHeartbeatMonitors, loadHeartbeatSeen, proposeCommitment,
  remindDueCommitments, runHeartbeatAsync,
} from "../../src/heartbeat.ts";
import {
  addThreadCron, createThread, fireDueThreadCrons, listThreadCrons,
} from "../../src/threads.ts";
import { setWorkflowTriggersEnabled } from "../../src/workflowTriggers.ts";
import { importWorkflow, loadWorkflowRegistry, saveWorkflowRegistry } from "../../src/workflow.ts";
import { createHubTask, registerHubDevice, requestHubApproval, updateHubTask } from "../../src/hub.ts";
import { HubSession, parseHubFrame, type HubFrame } from "../../src/hubTransport.ts";
import { RunStore } from "../../src/runs.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function snap(calls: number, total: number): UsageSnapshot {
  return {
    calls, reported_calls: calls, missing_calls: 0,
    prompt_tokens: total, completion_tokens: 0, total_tokens: total,
    prompt_samples: calls, completion_samples: calls, total_samples: calls,
    last_prompt_tokens: total,
  } as UsageSnapshot;
}

test("usageLedger：写失败返回 undefined，与零增量 null 可区分", () => {
  const home = tmpHome("nyra-b44-usage-");
  try {
    const ledger = new UsageLedger(home);
    // 零增量 → null（水位可推进）。
    expect(ledger.recordDelta(snap(0, 0), null, null, null, "m")).toBeNull();
    // 账本文件被目录占位 → 写失败 → undefined（水位不可推进）。
    mkdirSync(join(home, "usage_daily.jsonl"));
    expect(ledger.recordDelta(snap(1, 10), null, 0.01, null, "m")).toBeUndefined();
    // 占位移除后同一增量能补记成功。
    rmSync(join(home, "usage_daily.jsonl"), { recursive: true });
    const rec = ledger.recordDelta(snap(1, 10), null, 0.01, null, "m");
    expect(rec?.total_tokens).toBe(10);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("callLedger：事件写失败不推进 summaryRecorded，恢复后重试成功", () => {
  const home = tmpHome("nyra-b44-call-");
  try {
    writeFileSync(join(home, "voice-calls.json"), JSON.stringify({
      version: 1,
      calls: [{
        id: "v1", agent: "self", peer: "pilot", status: "ended",
        startedAt: "2026-01-01T00:00:00.000Z", endedAt: "2026-01-01T00:02:00.000Z",
        segments: [], sttSeconds: 0, ttsChars: 0, costUsd: 0, costUnpriced: false, runId: null,
      }],
    }));
    // runs 被普通文件占位 → 事件运行建不出来 → 写失败。
    writeFileSync(join(home, "runs"), "占位");
    syncCallLedger(home);
    expect(findCallLedgerEntry(home, "v1")?.summaryRecorded).toBe(false);
    // 恢复后下次同步重试并推进标记。
    rmSync(join(home, "runs"));
    syncCallLedger(home);
    expect(findCallLedgerEntry(home, "v1")?.summaryRecorded).toBe(true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("heartbeat：收件箱落盘失败不记指纹、不推进 lastRunAt，恢复后重试通知", async () => {
  const home = tmpHome("nyra-b44-hb-");
  try {
    addHeartbeatMonitor(home, { agent: "nyra", checks: [] });
    addCheckScript(home, "nyra", { name: "磁盘", command: "df -h /tmp", mode: "non-empty-stdout-is-hit", onHit: "notify" });
    const hit = () => ({ status: 0, stdout: "disk 92%\n", stderr: "" });
    // inbox 是符号链接 → appendInbox 抛错。
    writeFileSync(join(home, "elsewhere.jsonl"), "");
    symlinkSync(join(home, "elsewhere.jsonl"), join(home, "inbox.jsonl"));
    await expect(runHeartbeatAsync(home, "nyra", { force: true, spawnFn: hit })).rejects.toThrow();
    expect(Object.keys(loadHeartbeatSeen(home).seen)).toHaveLength(0);
    expect(listHeartbeatMonitors(home)[0]?.lastRunAt).toBeNull();
    // 恢复后同一异常重新通知并记指纹。
    rmSync(join(home, "inbox.jsonl"));
    const r = await runHeartbeatAsync(home, "nyra", { force: true, spawnFn: hit });
    expect(r.fresh).toBe(1);
    expect(Object.keys(loadHeartbeatSeen(home).seen)).toHaveLength(1);
    expect(listHeartbeatMonitors(home)[0]?.lastRunAt).not.toBeNull();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("heartbeat 承诺：提醒落盘失败状态不推进，恢复后逐条提醒", () => {
  const home = tmpHome("nyra-b44-cm-");
  try {
    const c = proposeCommitment(home, {
      text: "看报价",
      remindAt: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    confirmCommitment(home, c.id);
    writeFileSync(join(home, "elsewhere.jsonl"), "");
    symlinkSync(join(home, "elsewhere.jsonl"), join(home, "inbox.jsonl"));
    expect(remindDueCommitments(home)).toEqual([]);
    expect(listCommitments(home)[0]?.status).toBe("confirmed");
    rmSync(join(home, "inbox.jsonl"));
    expect(remindDueCommitments(home)).toHaveLength(1);
    expect(listCommitments(home)[0]?.status).toBe("reminded");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("threads：last_fired 执行返回后才落盘，同分钟并发不重复跑", async () => {
  const home = tmpHome("nyra-b44-th-");
  try {
    const def = {
      name: "wf-b44", version: 1, mode: "fixed",
      inputs: { file: "/tmp/x.txt" },
      steps: [{ id: "read", type: "tool", tool: "read_file", args: { path: "{{inputs.file}}" } }],
    };
    const file = join(home, "wf-b44.json");
    writeFileSync(file, JSON.stringify(def));
    await importWorkflow(home, file);
    const registry = loadWorkflowRegistry(home);
    registry.workflows.find((w) => w.name === "wf-b44")!.status = "active";
    saveWorkflowRegistry(home, registry);
    setWorkflowTriggersEnabled(home, true);
    const t = createThread(home, "到点跑");
    addThreadCron(home, t.id, "30 10 * * 1", "wf-b44");
    const now = new Date(2026, 0, 5, 10, 30); // 周一 10:30
    let calls = 0;
    let lastFiredDuringRun: string | undefined = "未跑";
    const runFn = async () => {
      calls++;
      lastFiredDuringRun = listThreadCrons(home, t.id)[0]?.last_fired;
      return { id: "run_b44" };
    };
    // 同一分钟并发两轮：进程内登记只让一轮真跑。
    const [r1, r2] = await Promise.all([
      fireDueThreadCrons(home, { now, runFn }),
      fireDueThreadCrons(home, { now, runFn }),
    ]);
    expect(calls).toBe(1);
    expect(r1.fired.length + r2.fired.length).toBe(1);
    // 执行期间 last_fired 还没推进，返回后才落盘。
    expect(lastFiredDuringRun).toBeUndefined();
    expect(listThreadCrons(home, t.id)[0]?.last_fired).toBe("2026-01-05T10:30");
    // 同分钟再来一轮：已落盘锚点去重。
    const r3 = await fireDueThreadCrons(home, { now, runFn });
    expect(r3.fired).toEqual([]);
    expect(calls).toBe(1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

function hubSessionWithStub(home: string, sendOk: { value: boolean }, sent: HubFrame[]) {
  const device = registerHubDevice(home, { name: "电脑A", kind: "computer" });
  const peer = registerHubDevice(home, { name: "手机B", kind: "phone" });
  const session = new HubSession(home, { url: "ws://127.0.0.1:1", device });
  const anySession = session as unknown as Record<string, unknown>;
  anySession.client = {
    isConnected: true,
    send: (frame: HubFrame) => { if (sendOk.value) sent.push(frame); return sendOk.value; },
  };
  return { device, peer, session, anySession };
}

test("hubTransport：发送丢弃/error 回滚任务标记，下一 tick 重排", () => {
  const home = tmpHome("nyra-b44-hub-");
  try {
    const sendOk = { value: false };
    const sent: HubFrame[] = [];
    const { device, session, anySession } = hubSessionWithStub(home, sendOk, sent);
    const task = createHubTask(home, {
      conversationId: "c1", turnId: "t1", targetDevice: device.id,
      text: "做事", fromDevice: "手机B",
    });
    updateHubTask(home, task.taskId, { status: "done", resultSummary: "好了" });
    const taskStatus = anySession.taskStatus as Map<string, string>;
    const pending = anySession.pendingSends as Map<string, unknown>;
    taskStatus.set(task.taskId, "running");
    const tick = () => (anySession.tick as () => void).call(session);
    const flush = () => (anySession.flushPending as () => void).call(session);
    tick();
    expect(pending.size).toBe(1);
    expect(taskStatus.get(task.taskId)).toBe("done");
    // 30 次发不出去 → 丢弃并回滚标记。
    for (let i = 0; i < 31; i++) flush();
    expect(pending.size).toBe(0);
    expect(taskStatus.get(task.taskId)).toBe("running");
    // 下一 tick 重新排队；这次发成功。
    tick();
    expect(pending.size).toBe(1);
    sendOk.value = true;
    flush();
    expect(pending.size).toBe(0);
    expect(sent.some((f) => f.type === "task_result")).toBe(true);
    // 中继回 error（对方不在线）→ 回滚标记，下一 tick 再排。
    (anySession.handleFrame as (f: HubFrame) => void).call(session, {
      type: "error", from: "relay", message: "对方设备不在线",
    });
    expect(taskStatus.get(task.taskId)).toBe("running");
    tick();
    // 重排后立即真发成功（sendOk 仍为 true）：task_result 共发两次。
    expect(sent.filter((f) => f.type === "task_result")).toHaveLength(2);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("hubTransport：hub_approval_sent 真发后才记，丢弃回滚 approvalRequested", () => {
  const home = tmpHome("nyra-b44-hub2-");
  try {
    const sendOk = { value: false };
    const sent: HubFrame[] = [];
    const { device, peer, session, anySession } = hubSessionWithStub(home, sendOk, sent);
    const approval = requestHubApproval(home, {
      taskId: "task1", conversationId: "c1", originDevice: device.id,
      tool: "shell", summary: "跑命令", target: null, notifyDevice: peer.id,
    });
    const requested = anySession.approvalRequested as Set<string>;
    const pending = anySession.pendingSends as Map<string, unknown>;
    const tick = () => (anySession.tick as () => void).call(session);
    const flush = () => (anySession.flushPending as () => void).call(session);
    const sentEvents = () => {
      const store = new RunStore(join(home, "runs"));
      return store.list().flatMap((s) => store.readEvents(s.run_id))
        .filter((e) => e.type === "hub_approval_sent").length;
    };
    tick();
    expect(pending.size).toBe(1);
    expect(requested.has(approval.approvalId)).toBe(true);
    // 还没真发出去：事件不许先记。
    expect(sentEvents()).toBe(0);
    for (let i = 0; i < 31; i++) flush();
    expect(pending.size).toBe(0);
    expect(requested.has(approval.approvalId)).toBe(false);
    expect(sentEvents()).toBe(0);
    // 重排并真发成功后才记事件。
    tick();
    sendOk.value = true;
    flush();
    expect(sent.some((f) => f.type === "approval_request")).toBe(true);
    expect(sentEvents()).toBe(1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("hubTransport：入站落盘失败回带 to 的 error nack，旧形状仍可解析", () => {
  const home = tmpHome("nyra-b44-hub3-");
  try {
    const sendOk = { value: true };
    const sent: HubFrame[] = [];
    const { session, anySession } = hubSessionWithStub(home, sendOk, sent);
    // 任务账本被目录占位 → createHubTask 落盘失败。
    mkdirSync(join(home, ".nyra", "hub-tasks.jsonl"), { recursive: true });
    (anySession.handleFrame as (f: HubFrame) => void).call(session, {
      type: "task", from: "手机B", to: "电脑A", task_id: "task-x",
      conversation_id: "c1", turn_id: "t1", text: "做事",
      start_app: null, created_at: new Date().toISOString(),
    });
    const nack = sent.find((f) => f.type === "error");
    expect(nack).toBeDefined();
    if (nack?.type === "error") {
      expect(nack.to).toBe("手机B");
      expect(nack.from).toBe("电脑A");
    }
    // 协议兼容：不带 to 的旧 error 帧照常解析，带 to 的也能解析。
    expect(parseHubFrame(JSON.stringify({ type: "error", from: "relay", message: "x" })))
      .toEqual({ type: "error", from: "relay", message: "x" });
    expect(parseHubFrame(JSON.stringify({ type: "error", from: "电脑A", to: "手机B", message: "x" })))
      .toEqual({ type: "error", from: "电脑A", message: "x", to: "手机B" });
    expect(existsSync(join(home, ".nyra"))).toBe(true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
