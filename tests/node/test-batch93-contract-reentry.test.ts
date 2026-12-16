// tests/node/test-batch93-contract-reentry.test.ts — 第 93 批子任务 D 守卫。
//
// 契约门闸 async 重入/读侧残余收口：async 重入 ALS 检测立即明示
// （不再排队等满超时）；损坏备份 rename 竞态——指纹比对后才备份，
// 并发写者的新账本不被误 rename；async 目录锁迁移 fileLock 双生。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createHandoverContract, createHandoverContractAsync,
  loadHandoverContractStore, loadHandoverContractStoreAsync,
  saveHandoverContractStoreAsync, withHandoverContractLockAsyncForTests,
} from "../../src/handoverContract.ts";
import { FileLockError } from "../../src/fileLock.ts";

const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (home: string) => rmSync(home, { recursive: true, force: true });

function makeInput(task = "写周报") {
  return {
    from: "worker", to: "chief", task,
    deliverables: [{ id: "report", path: "report.md", description: "周报" }],
    checks: [{ id: "exists", label: "报告存在", checker: "file-exists:report.md" }],
  } as Parameters<typeof createHandoverContract>[1];
}

test("batch93: async 重入立即明示不可重入，不等超时、外层不受影响", async () => {
  const home = tmpHome("nyra-b93-reentry-");
  try {
    const result = await withHandoverContractLockAsyncForTests(home, async () => {
      // 同 home 重入：立即抛 FileLockError。
      await expect(
        saveHandoverContractStoreAsync(home, { version: 1, contracts: [] }),
      ).rejects.toThrow("锁不可重入");
      await expect(
        withHandoverContractLockAsyncForTests(home, async () => "x"),
      ).rejects.toBeInstanceOf(FileLockError);
      return "outer-ok";
    });
    expect(result).toBe("outer-ok");
    // 释放后正常可写。
    const c = await createHandoverContractAsync(home, makeInput());
    expect(c.task).toBe("写周报");
  } finally {
    cleanup(home);
  }
});

test("batch93: async 兄弟并发不误判重入（ALS 上下文隔离）", async () => {
  const home = tmpHome("nyra-b93-siblings-");
  try {
    const [a, b] = await Promise.all([
      createHandoverContractAsync(home, makeInput("甲")),
      createHandoverContractAsync(home, makeInput("乙")),
    ]);
    expect(a.id).not.toBe(b.id);
    const store = await loadHandoverContractStoreAsync(home);
    expect(store.contracts.length).toBe(2);
  } finally {
    cleanup(home);
  }
});

test("batch93: 损坏账本备份口径不变（sync/async）", async () => {
  const home = tmpHome("nyra-b93-corrupt-");
  try {
    mkdirSync(home, { recursive: true });
    const path = join(home, "handover-contracts.json");
    writeFileSync(path, "{bad", "utf-8");
    expect(() => loadHandoverContractStore(home)).toThrow("已备份到");
    expect(readdirSync(home).some((f) => f.includes(".corrupt-"))).toBe(true);
    expect(existsSync(path)).toBe(false); // 已 rename 成备份
    writeFileSync(path, JSON.stringify({ nope: true }), "utf-8");
    await expect(loadHandoverContractStoreAsync(home)).rejects.toThrow("格式无效，已备份到");
    expect(existsSync(path)).toBe(false);
  } finally {
    cleanup(home);
  }
});

test("batch93: 读侧源码守卫——备份前指纹比对", () => {
  const src = readFileSync(join(import.meta.dir, "..", "..", "src/handoverContract.ts"), "utf-8");
  expect(src).toContain("backupCorruptIfUnchangedSync");
  expect(src).toContain("backupCorruptIfUnchangedAsync");
  expect(src).toContain("读取期间已被更新，未备份新账本");
  expect(src).toContain("AsyncLocalStorage");
  // async 目录锁已迁移双生，无自带 stale 抢占循环。
  expect(src).toContain("acquireFileLockAsync");
  expect(src).not.toContain(".stale-${process.pid}");
});
