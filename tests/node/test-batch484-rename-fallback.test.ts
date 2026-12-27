// tests/node/test-batch484-rename-fallback.test.ts — 第 484 批守卫。
//
// CI #1319 Windows 红根因：resume 注册表 coalesced 档登记 async
// 合并 fsync，句柄开着期间同步 rename 覆盖报 EPERM，且同步重试
// 的 Atomics.wait 堵死事件循环、句柄续体跑不了，重试必然耗尽。
// 本批两处修：leafLock rename 重试耗尽后普通文件原地覆盖兜底；
// resume coalesced 改登记同步合并 fsync。本文件钉这两条口径，
// 注入恒失败 rename + 小重试次数，不真等 1.55s。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renameRetryAsync, renameRetrySync } from "../../src/leafLock.ts";

const root = join(import.meta.dir, "..", "..");

function tmpDir(): string {
  return mkdtempSync(join(tmpdir(), "nyra-b484-"));
}

function codedError(code: string): NodeJS.ErrnoException {
  const err = new Error(`rename failed: ${code}`) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

test("batch484: 同步 rename 恒 EPERM 时普通文件原地覆盖兜底（内容替换、tmp 删除）", () => {
  const dir = tmpDir();
  const from = join(dir, ".subagents-tmp");
  const to = join(dir, "subagents.json");
  writeFileSync(to, "old-content-longer-than-new");
  writeFileSync(from, "new");
  let calls = 0;
  renameRetrySync(from, to, {
    retries: 2,
    renameSyncImpl: () => { calls++; throw codedError("EPERM"); },
  });
  expect(calls).toBe(3); // 首试 + 2 次重试，耗尽才兜底
  expect(readFileSync(to, "utf-8")).toBe("new");
  expect(existsSync(from)).toBe(false);
});

test("batch484: 同步兜底目标不存在时照样落盘", () => {
  const dir = tmpDir();
  const from = join(dir, "tmp");
  const to = join(dir, "target.json");
  writeFileSync(from, "fresh");
  renameRetrySync(from, to, {
    retries: 0,
    renameSyncImpl: () => { throw codedError("EBUSY"); },
  });
  expect(readFileSync(to, "utf-8")).toBe("fresh");
  expect(existsSync(from)).toBe(false);
});

test("batch484: 目录 rename 不兜底、原样抛原错误（锁语义不破）", () => {
  const dir = tmpDir();
  const from = join(dir, ".x.lock");
  const to = join(dir, ".x.lock.rel");
  mkdirSync(from);
  writeFileSync(join(from, "owner.json"), "{}");
  const boom = codedError("EPERM");
  expect(() => renameRetrySync(from, to, {
    retries: 1,
    renameSyncImpl: () => { throw boom; },
  })).toThrow(boom);
  expect(existsSync(join(from, "owner.json"))).toBe(true);
  expect(existsSync(to)).toBe(false);
});

test("batch484: 目标是目录不兜底、原样抛原错误", () => {
  const dir = tmpDir();
  const from = join(dir, "tmp");
  const to = join(dir, "target-dir");
  writeFileSync(from, "data");
  mkdirSync(to);
  const boom = codedError("EACCES");
  expect(() => renameRetrySync(from, to, {
    retries: 1,
    renameSyncImpl: () => { throw boom; },
  })).toThrow(boom);
  expect(readFileSync(from, "utf-8")).toBe("data");
});

test("batch484: 非可重试码不兜底、不重试", () => {
  const dir = tmpDir();
  const from = join(dir, "tmp");
  const to = join(dir, "target.json");
  writeFileSync(from, "data");
  writeFileSync(to, "old");
  let calls = 0;
  const boom = codedError("EXDEV");
  expect(() => renameRetrySync(from, to, {
    retries: 5,
    renameSyncImpl: () => { calls++; throw boom; },
  })).toThrow(boom);
  expect(calls).toBe(1);
  expect(readFileSync(to, "utf-8")).toBe("old");
  expect(existsSync(from)).toBe(true);
});

test("batch484: async rename 恒 EPERM 时普通文件原地覆盖兜底", async () => {
  const dir = tmpDir();
  const from = join(dir, "tmp");
  const to = join(dir, "target.json");
  writeFileSync(to, "old-content-longer-than-new");
  writeFileSync(from, "new");
  let calls = 0;
  await renameRetryAsync(from, to, {
    retries: 2,
    renameAsyncImpl: async () => { calls++; throw codedError("EPERM"); },
  });
  expect(calls).toBe(3);
  expect(readFileSync(to, "utf-8")).toBe("new");
  expect(existsSync(from)).toBe(false);
});

test("batch484: async 目录 rename 不兜底、原样抛原错误", async () => {
  const dir = tmpDir();
  const from = join(dir, ".x.lock");
  const to = join(dir, ".x.lock.rel");
  mkdirSync(from);
  const boom = codedError("EBUSY");
  await expect(renameRetryAsync(from, to, {
    retries: 1,
    renameAsyncImpl: async () => { throw boom; },
  })).rejects.toThrow(boom);
  expect(existsSync(from)).toBe(true);
  expect(existsSync(to)).toBe(false);
});

test("batch484: resume coalesced 登记同步合并 fsync、不再登记 async 面", () => {
  const src = readFileSync(join(root, "src/resume.ts"), "utf-8");
  expect(src).not.toContain("scheduleCoalescedFsyncAsync");
  expect(src).toContain('import { scheduleCoalescedFsync } from "./fsyncCoalesce.ts";');
  expect(src).toContain('if (opts?.fsync === "coalesced") scheduleCoalescedFsync(path);');
});
