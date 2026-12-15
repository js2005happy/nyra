// tests/node/test-batch37-write-durability.test.ts — 第 37 批：整写耐久
// 口径统一的计数守卫（不断墙钟，遵第 33 批计时纪律）。
//
// 审计结论（docs/governance.md「落盘口径」第 37 批补记）：第 36 批留档的
// 约半数不 fsync 整写 helper 逐个选档——安全/授权/裁决与低频用户配置
// sync（tmp 先刷再 rename），高频进度/检查点/可重建缓存 coalesced
// （250ms 合并窗口），none 只许纯缓存且写明重建路径。本文件用待刷计数
// 断言分界：coalesced 写完必有一次待刷登记，sync/none 写完必无。
import { test, expect, beforeEach } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atomicWriteFileSync, flushCoalescedFsync } from "../../src/fsyncCoalesce.ts";
import { savePolicy, policyPath } from "../../src/policy.ts";
import { recordGatewayRound, GATEWAY_CLIENTS_FILE } from "../../src/gatewayClients.ts";
import { createFileStepCheckpointStore, stepCheckpointFilePath } from "../../src/stepCheckpoints.ts";
import {
  saveMemoryEmbeddingsConfig,
  DEFAULT_MEMORY_EMBEDDINGS_CONFIG,
  MEMORY_EMBEDDINGS_CONFIG_NAME,
} from "../../src/memoryEmbeddings.ts";
import { atomicWrite } from "../../src/checkpoints.ts";

function tmpHome(): string {
  return mkdtempSync(join(tmpdir(), "nyra-b37-"));
}

beforeEach(() => {
  flushCoalescedFsync();
});

test("sync 档：策略本体写完无待刷登记，内容立刻可读", () => {
  const home = tmpHome();
  savePolicy(home, { version: 1, dry_run: false, rules: [] });
  expect(flushCoalescedFsync(policyPath(home))).toBe(0);
  expect(JSON.parse(readFileSync(policyPath(home), "utf-8")).version).toBe(1);
});

test("sync 档：用户配置写完无待刷登记", () => {
  const home = tmpHome();
  saveMemoryEmbeddingsConfig(home, { ...DEFAULT_MEMORY_EMBEDDINGS_CONFIG, enabled: true });
  expect(flushCoalescedFsync(join(home, MEMORY_EMBEDDINGS_CONFIG_NAME))).toBe(0);
});

test("coalesced 档：每回合客户端账本写完有待刷登记", () => {
  const home = tmpHome();
  const ok = recordGatewayRound(home, { sessionId: "s1", client: "desktop-1", kind: "owner", channel: "session" });
  expect(ok).toBe(true);
  expect(flushCoalescedFsync(join(home, GATEWAY_CLIENTS_FILE))).toBe(1);
});

test("coalesced 档：步级检查点写完有待刷登记，立刻可读回", () => {
  const home = tmpHome();
  const store = createFileStepCheckpointStore(home);
  store.saveSync("run-1", []);
  expect(flushCoalescedFsync(stepCheckpointFilePath(home, "run-1"))).toBe(1);
  expect(store.loadSync("run-1")).toEqual([]);
});

test("none 档：纯缓存写完无待刷登记，内容照常落盘", () => {
  const home = tmpHome();
  const path = join(home, "cache.json");
  atomicWriteFileSync(path, "{\"a\":1}", { durability: "none" });
  expect(flushCoalescedFsync(path)).toBe(0);
  expect(readFileSync(path, "utf-8")).toBe("{\"a\":1}");
});

test("checkpoints 整写 sync 且保留既有文件权限位", () => {
  const home = tmpHome();
  const path = join(home, "user.txt");
  writeFileSync(path, "old", "utf-8");
  chmodSync(path, 0o644);
  atomicWrite(path, Buffer.from("new", "utf-8"));
  expect(flushCoalescedFsync(path)).toBe(0);
  expect(readFileSync(path, "utf-8")).toBe("new");
  if (process.platform !== "win32") {
    expect(statSync(path).mode & 0o777).toBe(0o644);
  }
});
