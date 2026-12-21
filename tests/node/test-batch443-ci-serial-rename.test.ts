// tests/node/test-batch443-ci-serial-rename.test.ts — 第 443 批 CI 修复守卫。
// CI #1302：mac 串行顺序被 async 准备段打乱、win voiceBridge
// rename EPERM。钉票据保序与 src 内直 rename 清零。
import { test, expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SessionQueue } from "../../src/bot/sessionQueue.ts";

test("batch443: 票据保序——后取号先入队也不许先跑", async () => {
  const q = new SessionQueue();
  const slowSeq = q.reserve("s");
  const fastSeq = q.reserve("s");
  const order: string[] = [];
  const fast = q.enqueue("s", async () => { order.push("fast"); }, { seq: fastSeq });
  await new Promise((r) => setTimeout(r, 30));
  expect(order).toEqual([]);
  const slow = q.enqueue("s", async () => { order.push("slow"); }, { seq: slowSeq });
  await Promise.all([slow, fast]);
  expect(order).toEqual(["slow", "fast"]);
});

test("batch443: 放号后后一条照常跑", async () => {
  const q = new SessionQueue();
  const dropped = q.reserve("s");
  const seq = q.reserve("s");
  const order: string[] = [];
  const p = q.enqueue("s", async () => { order.push("next"); }, { seq });
  await new Promise((r) => setTimeout(r, 20));
  expect(order).toEqual([]);
  q.releaseTicket("s", dropped);
  await p;
  expect(order).toEqual(["next"]);
});

test("batch443: src 内直 rename 清零（leafLock 本体除外）", () => {
  const root = join(import.meta.dir, "..", "..", "src");
  const bad: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".ts") && !p.endsWith("leafLock.ts")) {
        const s = readFileSync(p, "utf-8");
        if (/\brenameSync\(|\brenameAsync\(|\bawait rename\(/.test(s)) bad.push(p);
      }
    }
  };
  walk(root);
  expect(bad).toEqual([]);
});
