// tests/node/test-reliability-async-release.test.ts — async 版补偿登记返回时锁必须已经释放。
//
// 由来：main CI 在 Windows 上暴露了真实竞态 ——
//   src/reliability.ts 的 registerCompensationAsync / claimIdempotencyAsync 用的是
//   `await acquireLeafLockAsync(...)`（async 释放函数），但 finally 里写的是
//   `finally { release(); }` —— **没 await**。
//   于是函数返回时锁还在，紧随其后的同步 registerCompensation 抢锁 10 秒超时
//   （test-batch139-reliability.test.ts:61 的 LeafLockError）。
//   在 Linux/macOS 上因 rename/rm 完成得快，没暴露；Windows 上必现（10s 超时）。
//
// 修复：两处改为 `await release()`。本测试用「返回即检查锁目录不存在 + 紧接着同步调用不阻塞」
// 直接锁住这个不变量（不用 10 秒去等超时）。
import { test, expect } from "bun:test";
import { mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  claimIdempotencyAsync,
  registerCompensation,
  registerCompensationAsync,
} from "../../src/reliability.ts";

function makeDir(): string {
  return mkdtempSync(join(tmpdir(), "nyra-rel-lock-"));
}

test("R1 registerCompensationAsync 返回时锁目录已消失（release 被 await）", async () => {
  const d = makeDir();
  try {
    const c = await registerCompensationAsync(d, { id: "c1", runId: "run1", action: "清理" });
    expect(c.status).toBe("pending");
    expect(existsSync(join(d, ".reliability.lock"))).toBe(false);
    // 紧跟同步调用：若锁还占着，这里会等满 10 秒然后抛 LeafLockError
    const c2 = registerCompensation(d, { id: "c2", runId: "run1", action: "退款" });
    expect(c2.status).toBe("pending");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
}, 15000);

test("R2 claimIdempotencyAsync 返回时锁目录已消失（同样被漏掉的 await）", async () => {
  const d = makeDir();
  try {
    const r = await claimIdempotencyAsync(d, "job:1", { ref: "r1", now: 1000, ttlMs: 5000 });
    expect(r.claimed).toBe(true);
    expect(existsSync(join(d, ".reliability.lock"))).toBe(false);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
}, 15000);
