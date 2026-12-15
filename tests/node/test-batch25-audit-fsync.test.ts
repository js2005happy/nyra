// tests/node/test-batch25-audit-fsync.test.ts — 第 25 批。
// 第 17 批清单收尾复查：逐条 fsync 的追加只剩保留清单（状态/裁决类，
// 见 docs/governance.md）；真正没收尾的是约 34 处审计/账本追加此前
// 完全不 fsync（断电丢尾窗口无界），本批统一升到 250ms 合并窗口——
// 纯耐久升级，写入内容/顺序/失败口径不变。
import { test, expect, beforeEach } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flushCoalescedFsync, pendingCoalescedFsyncCount } from "../../src/fsyncCoalesce.ts";
import { appendWriteGateAudit, WRITE_GATE_AUDIT_FILE } from "../../src/writeGate.ts";
import { appendModeHistory, modeHistoryPath } from "../../src/mode.ts";
import { appendVoiceCallAudit, VOICE_CALL_AUDIT_FILE } from "../../src/voiceCall.ts";

beforeEach(() => { flushCoalescedFsync(); });

test("此前无 fsync 的审计追加走合并窗口：同文件多条只待刷一次，flush 前可读", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b25-audit-"));
  for (let i = 0; i < 30; i++) {
    expect(appendWriteGateAudit(home, { action: "lease", i })).toBe(true);
  }
  expect(pendingCoalescedFsyncCount()).toBe(1);
  const lines = readFileSync(join(home, WRITE_GATE_AUDIT_FILE), "utf-8").trim().split("\n");
  expect(lines).toHaveLength(30);
  expect(JSON.parse(lines[29]).i).toBe(29);
  expect(flushCoalescedFsync()).toBe(1);
  expect(pendingCoalescedFsyncCount()).toBe(0);
});

test("不同审计文件各自待刷，内容顺序不变", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b25-audit2-"));
  expect(appendModeHistory(home, { from: "auto", to: "full" })).not.toBeNull();
  expect(appendModeHistory(home, { from: "full", to: "auto" })).not.toBeNull();
  expect(appendVoiceCallAudit(home, { action: "call_started" })).toBe(true);
  expect(pendingCoalescedFsyncCount()).toBe(2);
  const rows = readFileSync(modeHistoryPath(home), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
  expect(rows.map((r) => r.to)).toEqual(["full", "auto"]);
  const voice = readFileSync(join(home, VOICE_CALL_AUDIT_FILE), "utf-8").trim().split("\n");
  expect(JSON.parse(voice[0]).action).toBe("call_started");
  expect(flushCoalescedFsync()).toBe(2);
});
