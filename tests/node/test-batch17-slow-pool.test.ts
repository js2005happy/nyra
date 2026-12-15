// tests/node/test-batch17-slow-pool.test.ts — 第 17 批：剩余慢池定性与修复。
// 根因一：workflow 运行账本 saveWorkflowRun 每节点全量读+整写+fsync，
// 账本上限 200 条，连存 205 次实测 3.4 秒。修法：250ms 窗口合并写
// （同第 16 批口径），同进程 load 立刻看得到待写内容，flush/退出落盘。
// 根因二：runs 事件账 appendEvent 每工具调用一条、逐条 fsync（慢盘
// 约 16–20ms/次）。修法：追加走 fsync 合并，readEvents 本来就跳坏行。
import { test, expect, beforeEach } from "bun:test";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  flushCoalescedFsync, pendingCoalescedFsyncCount,
} from "../../src/fsyncCoalesce.ts";
import {
  saveWorkflowRun, loadWorkflowRuns, getWorkflowRun,
  flushWorkflowRuns, pendingWorkflowRunsCount, workflowRunsPath,
  type WorkflowRun,
} from "../../src/workflow.ts";
import { RunStore } from "../../src/runs.ts";

beforeEach(() => {
  flushCoalescedFsync();
  flushWorkflowRuns();
});

function makeRun(id: string, status = "completed"): WorkflowRun {
  return {
    id, workflow: "x", status, inputs: {},
    definition: { name: "x", steps: [] } as never, nodes: [], spentUsd: 0,
    startedAt: "2026-11-21T12:00:00Z", endedAt: "2026-11-21T12:00:01Z",
    dryRun: false, trial: false, error: null, pendingNodeId: null,
    pendingNodeIndex: null, reviewItemId: null, dryRunPlanHash: null,
    coordinator: null,
  } as WorkflowRun;
}

test("运行账本 205 次连存：只待写一份，上限 200 条，flush 后落盘一致", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b17-wf-"));
  for (let i = 0; i < 205; i++) {
    saveWorkflowRun(home, makeRun(`20261121-120000-${String(i).padStart(6, "0")}`));
  }
  expect(pendingWorkflowRunsCount()).toBe(1);
  // 同进程立刻看得到待写内容，且已截到最近 200 条。
  const loaded = loadWorkflowRuns(home);
  expect(loaded.runs).toHaveLength(200);
  expect(loaded.runs[0].id).toBe("20261121-120000-000005");
  expect(loaded.runs[199].id).toBe("20261121-120000-000204");
  // 外部改动 load 返回的副本不污染待写账本。
  loaded.runs.length = 0;
  expect(loadWorkflowRuns(home).runs).toHaveLength(200);
  expect(flushWorkflowRuns(home)).toBe(1);
  expect(pendingWorkflowRunsCount()).toBe(0);
  const onDisk = JSON.parse(readFileSync(workflowRunsPath(home), "utf-8"));
  expect(onDisk.runs).toHaveLength(200);
  expect(onDisk.runs[199].id).toBe("20261121-120000-000204");
  expect(getWorkflowRun(home, "20261121-120000-000204")?.status).toBe("completed");
});

test("运行账本同 id 更新在窗口内合并，flush 后是最新状态", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b17-wf2-"));
  saveWorkflowRun(home, makeRun("r1", "running"));
  saveWorkflowRun(home, makeRun("r1", "completed"));
  saveWorkflowRun(home, makeRun("r2", "running"));
  expect(pendingWorkflowRunsCount()).toBe(1);
  expect(loadWorkflowRuns(home).runs).toHaveLength(2);
  expect(getWorkflowRun(home, "r1")?.status).toBe("completed");
  expect(flushWorkflowRuns(home)).toBe(1);
  expect(existsSync(workflowRunsPath(home))).toBe(true);
  expect(getWorkflowRun(home, "r1")?.status).toBe("completed");
  expect(flushWorkflowRuns(home)).toBe(0);
});

test("事件账 200 条连追加：只待刷一个文件，读回顺序与内容不变", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b17-runs-"));
  const store = new RunStore(join(home, "runs"));
  const state = store.create("任务", "sess-1", home, "auto", 10);
  flushCoalescedFsync();
  for (let i = 0; i < 200; i++) store.appendEvent(state.run_id, "turn", { turn: i });
  expect(pendingCoalescedFsyncCount()).toBe(1);
  const events = store.readEvents(state.run_id).filter((e) => e.type === "turn");
  expect(events).toHaveLength(200);
  expect(events[0].turn).toBe(0);
  expect(events[199].turn).toBe(199);
  expect(flushCoalescedFsync()).toBe(1);
  expect(pendingCoalescedFsyncCount()).toBe(0);
});
