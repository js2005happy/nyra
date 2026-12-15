// tests/node/test-batch36-fsync-audit.test.ts — 第 36 批：剩余逐次 fsync
// 全量审计的计数守卫（不断墙钟，遵第 33 批计时纪律）。
//
// 审计结论（docs/governance.md「落盘口径」第 36 批补记）：状态本体整写
// 与裁决/低频写保持逐次 fsync；本批只动三处——技能用量计数由逐次改
// 250ms 合并窗口，bot 去重/配额共用写与网关 presence 此前完全不 fsync、
// 升合并窗口把断电丢失界定在一个窗口内。本文件用待刷计数断言分界：
// 合并档写完必有一次待刷登记，逐次档写完必无。
import { test, expect, beforeEach } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordSkillUse, loadSkillUsage, skillUsagePath } from "../../src/skillUsage.ts";
import { DedupStore, BOT_DEDUP_FILE } from "../../src/bot/dedupAndQuota.ts";
import { recordPresenceHeartbeat, loadGatewayPresence, GATEWAY_PRESENCE_FILE } from "../../src/gatewayPresence.ts";
import { saveHeartbeatStore, heartbeatsPath } from "../../src/heartbeat.ts";
import { flushCoalescedFsync } from "../../src/fsyncCoalesce.ts";

function tmpHome(): string {
  return mkdtempSync(join(tmpdir(), "nyra-b36-"));
}

beforeEach(() => {
  flushCoalescedFsync();
});

test("技能用量计数走合并 fsync：写完有待刷登记，计数立刻可读", () => {
  const home = tmpHome();
  recordSkillUse(home, "demo-skill");
  expect(flushCoalescedFsync(skillUsagePath(home))).toBe(1);
  expect(loadSkillUsage(home)["demo-skill"]?.uses).toBe(1);
});

test("bot 去重写走合并 fsync（此前不 fsync）：标记后有待刷登记", () => {
  const home = tmpHome();
  const dedup = new DedupStore(home);
  expect(dedup.checkAndMark("msg-1")).toBe(false);
  expect(flushCoalescedFsync(join(home, BOT_DEDUP_FILE))).toBe(1);
  // 数据同步 rename 落盘：新实例立刻看得到，不等刷盘。
  expect(new DedupStore(home).has("msg-1")).toBe(true);
});

test("网关 presence 心跳走合并 fsync（此前不 fsync）：写完有待刷登记", () => {
  const home = tmpHome();
  const r = recordPresenceHeartbeat(home, { client: "desktop-1", kind: "owner", source: "heartbeat" });
  expect(r.ok).toBe(true);
  expect(flushCoalescedFsync(join(home, GATEWAY_PRESENCE_FILE))).toBe(1);
  expect(loadGatewayPresence(home).length).toBe(1);
});

test("状态本体整写保持逐次 fsync：heartbeat 配置写完无待刷登记", () => {
  const home = tmpHome();
  saveHeartbeatStore(home, { version: 1, monitors: [] });
  expect(flushCoalescedFsync(heartbeatsPath(home))).toBe(0);
});
