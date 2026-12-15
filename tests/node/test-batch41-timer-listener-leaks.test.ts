// tests/node/test-batch41-timer-listener-leaks.test.ts — 第 41 批：定时器与监听器泄漏守卫。
// 计数型断言：监听器数回到基线，不断墙钟。
import { test, expect } from "bun:test";
import { getEventListeners } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { combineSignals } from "../../src/cancel.ts";
import { runParallelDelegate } from "../../src/parallelDelegate.ts";
import {
  DEFAULT_VIDEO_CALL_CONFIG, answerVideoCall, endVideoCall, runVideoSession, startVideoCall,
} from "../../src/videoCall.ts";
import {
  answerVoiceCall, endVoiceCall, runVoiceSession, startVoiceCall,
} from "../../src/voiceCall.ts";

function setup(): string {
  return mkdtempSync(join(tmpdir(), "nyra-batch41-home-"));
}

async function until(fn: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("until 超时");
}

test("并行委派：整批信号的 abort 监听落定后摘除，不随子任务累积", async () => {
  const controller = new AbortController();
  const before = getEventListeners(controller.signal, "abort").length;
  const result = await runParallelDelegate(
    async (spec) => ({
      ok: true, summary: spec.task, spentUsd: null, model: null,
      worktreePath: null, changedFiles: [], diffStat: null,
    }),
    [{ task: "一" }, { task: "二" }, { task: "三" }],
    { signal: controller.signal, maxConcurrency: 2 },
  );
  expect(result.results.every((t) => t.status === "ok")).toBe(true);
  expect(getEventListeners(controller.signal, "abort").length).toBe(before);
});

test("combineSignals：任一源 abort 即传播，原因原样", () => {
  const a = new AbortController();
  const b = new AbortController();
  const combined = combineSignals([a.signal, b.signal]);
  expect(combined.aborted).toBe(false);
  const reason = new Error("停");
  b.abort(reason);
  expect(combined.aborted).toBe(true);
  expect(combined.reason).toBe(reason);
  // 已 abort 的源直接带过去
  const c = new AbortController();
  c.abort(reason);
  expect(combineSignals([new AbortController().signal, c.signal]).aborted).toBe(true);
});

test("语音会话：SIGINT 监听随会话摘除，计数回基线", async () => {
  const home = setup();
  const before = process.listenerCount("SIGINT");
  const call = await startVoiceCall(home, {});
  answerVoiceCall(home, call.id);
  const session = runVoiceSession({ home, callId: call.id, pollIntervalMs: 20 });
  await until(() => process.listenerCount("SIGINT") === before + 1);
  endVoiceCall(home, call.id);
  expect(await session).toBe(0);
  expect(process.listenerCount("SIGINT")).toBe(before);
});

test("视频会话：SIGINT 监听随会话摘除，计数回基线", async () => {
  const home = setup();
  const before = process.listenerCount("SIGINT");
  const call = startVideoCall(home, { loopback: true });
  answerVideoCall(home, call.id);
  const session = runVideoSession({
    home, callId: call.id, role: "caller", config: {}, videoCfg: DEFAULT_VIDEO_CALL_CONFIG,
  });
  await until(() => process.listenerCount("SIGINT") === before + 1);
  endVideoCall(home, call.id);
  expect(await session).toBe(0);
  expect(process.listenerCount("SIGINT")).toBe(before);
});
