// tests/node/test-batch18-durability.test.ts — 第 18 批。
// 一：ConversationStore 慢因是 autocommit 逐条 fsync（建库 DDL 一串、
// record 两条写、每次开库都 INSERT OR REPLACE meta），不是导出拼文本。
// 修法：建库/record 各包一个事务，schema 已齐时开库零写；耐久口径不变。
// 二：低频审计/证据追加（读者跳坏行、状态另有原子整写）走 250ms
// fsync 合并；状态/裁决类追加保留逐条 fsync（清单见 docs/governance.md）。
import { test, expect, beforeEach } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flushCoalescedFsync, pendingCoalescedFsyncCount } from "../../src/fsyncCoalesce.ts";
import { ConversationStore } from "../../src/conversations.ts";
import { appendGovernanceAudit, listDeploymentAudit } from "../../src/governance.ts";
import { appendCostCapsAudit } from "../../src/costCaps.ts";
import { appendWatchAudit, watchAuditPath } from "../../src/watch.ts";
import { appendTrustLadderAudit } from "../../src/trustLadder.ts";

beforeEach(() => { flushCoalescedFsync(); });

test("审计追加走合并 fsync：同文件多条只待刷一次，flush 前同机可读", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b18-audit-"));
  for (let i = 0; i < 50; i++) {
    expect(appendGovernanceAudit(home, { scope: "deployment", action: `a${i}`, note: "n", actor: "t" })).toBe(true);
  }
  // costCaps 审计与治理审计同写 governance-audit.jsonl，共用一次待刷。
  expect(appendCostCapsAudit(home, { action: "cap" })).toBe(true);
  expect(pendingCoalescedFsyncCount()).toBe(1);
  const rows = listDeploymentAudit(home);
  expect(rows).toHaveLength(50);
  expect(rows[49].action).toBe("a49");
  expect(flushCoalescedFsync()).toBe(1);
  expect(pendingCoalescedFsyncCount()).toBe(0);
});

test("watch/trustLadder 审计追加各自待刷，内容顺序不变", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b18-audit2-"));
  appendWatchAudit(home, "seen", { i: 1 });
  appendWatchAudit(home, "seen", { i: 2 });
  expect(appendTrustLadderAudit(home, { action: "up" })).toBe(true);
  expect(pendingCoalescedFsyncCount()).toBe(2);
  const lines = readFileSync(watchAuditPath(home), "utf-8").trim().split("\n");
  expect(lines).toHaveLength(2);
  expect(JSON.parse(lines[1]).i).toBe(2);
  expect(flushCoalescedFsync()).toBe(2);
});

test("ConversationStore 重开零写快路径：数据与元数据都在，record 一事务", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b18-conv-"));
  const s1 = new ConversationStore(home);
  const id = s1.record("sess-1", "user", "工业机器人调试记录", null, 1700000000, { workingDir: home });
  expect(id).not.toBeNull();
  s1.close();
  const s2 = new ConversationStore(home);
  try {
    expect(s2.schemaVersion).toBe(1);
    expect(s2.history("sess-1").map((r) => r.text)).toEqual(["工业机器人调试记录"]);
    expect(s2.getSessionMeta("sess-1")?.working_dir).toBe(home);
    expect(s2.getSessionMeta("sess-1")?.title).toBe("工业机器人调试记录");
  } finally { s2.close(); }
});

test("batchRecord 中途失败整批回滚，不留半批", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b18-conv2-"));
  const s = new ConversationStore(home);
  try {
    expect(() => s.batchRecord([
      { sessionId: "sess-1", role: "user", text: "第一条", createdAt: 1700000000 },
      { sessionId: "sess-1", role: "bogus", text: "第二条", createdAt: 1700000010 },
    ])).toThrow();
    expect(s.history("sess-1")).toHaveLength(0);
    expect(s.getSessionMeta("sess-1")).toBeNull();
  } finally { s.close(); }
});
