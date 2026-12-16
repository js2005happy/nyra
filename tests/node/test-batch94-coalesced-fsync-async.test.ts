// tests/node/test-batch94-coalesced-fsync-async.test.ts — 第 94 批子任务 C。
//
// scheduleCoalescedFsync 同步登记面收口：登记只是排定时器，真正阻塞
// 事件循环的是窗口到期/flush 时的 fsyncSync，且失败被吞、flush 照常
// 计数（假成功）。本批补 async 登记/刷盘面：
//   - scheduleCoalescedFsyncAsync：合并窗口/250ms/断电丢一个窗口口径
//     不变，刷盘走 fs/promises；返回 promise 真刷完才 resolve、失败
//     reject，不 await 时失败走 stderr 警告明示，不崩进程；
//   - flushCoalescedFsyncAsync：真刷成才计数，任一真失败抛
//     AggregateError，不回计数冒充全成（ENOENT 无可刷对象与同步版
//     同口径视为已处置，不误报——目录清理/轮转在窗口内很常见）；
//   - sync/async 共用同一待刷表，同一文件窗口内只刷一次；同步版
//     保留（刷不到不报错、计数口径不变，beforeExit 同步兜底）；
//   - 生产 async 直接调用方 8 处切 Async 面（不 await，登记口径不变）。
// 残余：其余同步调用方（审计同步双生、atomicWriteFileSync coalesced
// 档等）仍走同步登记/到期同步刷盘，同步签名无法 await，保留兼容。
import { test, expect, beforeEach } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  flushCoalescedFsync, flushCoalescedFsyncAsync, pendingCoalescedFsyncCount,
  scheduleCoalescedFsync, scheduleCoalescedFsyncAsync, FSYNC_COALESCE_MS,
} from "../../src/fsyncCoalesce.ts";
import { appendPeerAuditAsync, PEER_AUDIT_FILE } from "../../src/peer.ts";
import { appendTeamAuditAsync, TEAM_AUDIT_FILE } from "../../src/team.ts";
import { appendWriteGateAuditAsync, WRITE_GATE_AUDIT_FILE } from "../../src/writeGate.ts";
import { appendTrustLadderAuditAsync, TRUST_LADDER_AUDIT_FILE } from "../../src/trustLadder.ts";
import { appendCostCapsAuditAsync } from "../../src/costCaps.ts";
import {
  appendHandoverContractAuditAsync, HANDOVER_CONTRACT_AUDIT_FILE,
} from "../../src/handoverContract.ts";
import { RunStore } from "../../src/runs.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function captureStderr<T>(fn: () => Promise<T>): Promise<{ value: T; err: string }> {
  const origErr = process.stderr.write;
  let err = "";
  process.stderr.write = ((chunk: unknown) => { err += String(chunk); return true; }) as typeof process.stderr.write;
  try {
    return { value: await fn(), err };
  } finally {
    process.stderr.write = origErr;
  }
}

beforeEach(async () => {
  await flushCoalescedFsyncAsync().catch(() => { /* 上一测的失败项清掉即可 */ });
  flushCoalescedFsync();
  expect(pendingCoalescedFsyncCount()).toBe(0);
});

test("batch94: async 登记窗口内合并成一次，flushAsync 真刷才计数", async () => {
  const home = tmpHome("nyra-b94-merge-");
  const path = join(home, "a.jsonl");
  writeFileSync(path, "{}\n");
  const first = scheduleCoalescedFsyncAsync(path);
  for (let i = 0; i < 49; i++) {
    expect(scheduleCoalescedFsyncAsync(path)).toBe(first);
  }
  expect(pendingCoalescedFsyncCount()).toBe(1);
  expect(await flushCoalescedFsyncAsync(path)).toBe(1);
  await first; // flushAsync 刷完，登记 promise 同步 resolve
  expect(pendingCoalescedFsyncCount()).toBe(0);
  expect(await flushCoalescedFsyncAsync(path)).toBe(0);
  expect(readFileSync(path, "utf-8")).toBe("{}\n");
});

test("batch94: async 登记不阻塞、窗口到期自动刷盘（250ms 语义不变）", async () => {
  expect(FSYNC_COALESCE_MS).toBe(250);
  const home = tmpHome("nyra-b94-window-");
  const path = join(home, "b.jsonl");
  writeFileSync(path, "x\n");
  const started = Date.now();
  const done = scheduleCoalescedFsyncAsync(path); // 登记立刻返回 promise
  expect(pendingCoalescedFsyncCount()).toBe(1);
  // 窗口内事件循环照常跑（定时器 tick 不被刷盘堵住）。
  let ticks = 0;
  const ticker = setInterval(() => { ticks++; }, 10);
  try {
    await done;
  } finally {
    clearInterval(ticker);
  }
  expect(Date.now() - started).toBeGreaterThanOrEqual(200); // 等满合并窗口才刷
  expect(ticks).toBeGreaterThanOrEqual(5);
  expect(pendingCoalescedFsyncCount()).toBe(0);
});

test("batch94: sync/async 混登记同一文件只待刷一次，两面 flush 互通", async () => {
  const home = tmpHome("nyra-b94-mixed-");
  const path = join(home, "c.jsonl");
  writeFileSync(path, "y\n");
  scheduleCoalescedFsync(path);
  const joined = scheduleCoalescedFsyncAsync(path);
  scheduleCoalescedFsync(path);
  expect(pendingCoalescedFsyncCount()).toBe(1);
  expect(flushCoalescedFsync(path)).toBe(1); // 同步 flush 刷 async 登记项
  await joined;
  expect(pendingCoalescedFsyncCount()).toBe(0);

  const again = scheduleCoalescedFsyncAsync(path);
  scheduleCoalescedFsync(path);
  expect(pendingCoalescedFsyncCount()).toBe(1);
  expect(await flushCoalescedFsyncAsync()).toBe(1); // async flush 刷全部
  await again;
  expect(pendingCoalescedFsyncCount()).toBe(0);
});

test("batch94: flushAsync 失败抛 AggregateError 明示，不假报成功计数", async () => {
  const home = tmpHome("nyra-b94-fail-");
  const good = join(home, "good.jsonl");
  writeFileSync(good, "ok\n");
  const bad = join(home, "bad.jsonl");
  mkdirSync(bad); // 路径是目录：open 追加必失败（真刷盘失败，非 ENOENT）
  const goodDone = scheduleCoalescedFsyncAsync(good);
  const badDone = scheduleCoalescedFsyncAsync(bad);
  expect(pendingCoalescedFsyncCount()).toBe(2);
  const { err } = await captureStderr(async () => {
    let thrown: unknown = null;
    try {
      await flushCoalescedFsyncAsync();
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(AggregateError);
    expect((thrown as AggregateError).errors.length).toBe(1);
    expect(String((thrown as AggregateError).message)).toContain("合并 fsync 刷盘失败");
  });
  // 失败已抛给 flushAsync 调用方明示，不再重复 stderr 警告。
  expect(err).not.toContain("合并 fsync 刷盘失败");
  await goodDone;
  await expect(badDone).rejects.toThrow();
  expect(pendingCoalescedFsyncCount()).toBe(0);
});

test("batch94: async 登记 promise 到期失败 reject + stderr 警告明示", async () => {
  const home = tmpHome("nyra-b94-reject-");
  const bad = join(home, "bad.jsonl");
  mkdirSync(bad);
  const { err } = await captureStderr(async () => {
    const done = scheduleCoalescedFsyncAsync(bad);
    await expect(done).rejects.toThrow();
  });
  expect(err).toContain("合并 fsync 刷盘失败");
  expect(err).toContain("bad.jsonl");
  expect(pendingCoalescedFsyncCount()).toBe(0);
});

test("batch94: fire-and-forget async 登记失败只警告不崩进程", async () => {
  const home = tmpHome("nyra-b94-ff-");
  const bad = join(home, "ff.jsonl");
  mkdirSync(bad);
  const { err } = await captureStderr(async () => {
    void scheduleCoalescedFsyncAsync(bad); // 生产调用方同款不 await
    await new Promise((resolve) => setTimeout(resolve, FSYNC_COALESCE_MS + 200));
  });
  expect(err).toContain("合并 fsync 刷盘失败");
  expect(pendingCoalescedFsyncCount()).toBe(0);
});

test("batch94: ENOENT 无可刷对象与同步版同口径已处置，不误报警告", async () => {
  const home = tmpHome("nyra-b94-enoent-");
  const gone = join(home, "cleaned-up", "gone.jsonl");
  const { err } = await captureStderr(async () => {
    await scheduleCoalescedFsyncAsync(gone); // 目录已被清理：到期 resolve 不 reject
    void scheduleCoalescedFsyncAsync(gone);
    expect(await flushCoalescedFsyncAsync(gone)).toBe(1);
  });
  expect(err).not.toContain("合并 fsync 刷盘失败");
  expect(pendingCoalescedFsyncCount()).toBe(0);
});

test("batch94: 同步版保留——刷不到不报错计数不变，async 等待方仍收到 reject", async () => {
  const home = tmpHome("nyra-b94-sync-");
  const bad = join(home, "sync.jsonl");
  mkdirSync(bad);
  scheduleCoalescedFsync(bad);
  const joined = scheduleCoalescedFsyncAsync(bad);
  const { value: flushed, err } = await captureStderr(async () => flushCoalescedFsync(bad));
  expect(flushed).toBe(1); // 同步计数历史口径保留
  await expect(joined).rejects.toThrow(); // async 面不假成功
  expect(err).toContain("合并 fsync 刷盘失败");
  expect(pendingCoalescedFsyncCount()).toBe(0);
});

test("batch94: 生产 async 审计调用方切 Async 面且落盘、待刷可 async 刷清", async () => {
  const home = tmpHome("nyra-b94-prod-");
  const cases: Array<[string, () => Promise<unknown>]> = [
    [PEER_AUDIT_FILE, () => appendPeerAuditAsync(home, { action: "ask", peer: "alice", ok: true })],
    [TEAM_AUDIT_FILE, () => appendTeamAuditAsync(home, { kind: "b94", team_id: "team_0123456789ab" })],
    [WRITE_GATE_AUDIT_FILE, () => appendWriteGateAuditAsync(home, { op: "b94" })],
    [TRUST_LADDER_AUDIT_FILE, () => appendTrustLadderAuditAsync(home, { op: "b94" })],
    ["governance-audit.jsonl", () => appendCostCapsAuditAsync(home, { op: "b94" })],
    [HANDOVER_CONTRACT_AUDIT_FILE, () => appendHandoverContractAuditAsync(home, { action: "b94" })],
  ];
  for (const [file, append] of cases) {
    await append();
    expect(readFileSync(join(home, file), "utf-8").trim().length).toBeGreaterThan(0);
    expect(pendingCoalescedFsyncCount()).toBeGreaterThanOrEqual(1);
    expect(await flushCoalescedFsyncAsync(join(home, file))).toBe(1);
    expect(pendingCoalescedFsyncCount()).toBe(0);
  }

  const store = new RunStore(join(home, "runs"));
  const state = await store.createAsync("b94 事件", "s94", home, "readonly", 1, "running");
  await flushCoalescedFsyncAsync().catch(() => { /* createAsync 的登记先清 */ });
  flushCoalescedFsync();
  await store.appendEventAsync(state.run_id, "circle_created", { circle: "b94" });
  expect(pendingCoalescedFsyncCount()).toBe(1);
  expect(await flushCoalescedFsyncAsync()).toBe(1);
  expect(readFileSync(join(home, "runs", state.run_id, "events.jsonl"), "utf-8"))
    .toContain("circle_created");
});

test("batch94: 守卫——8 处生产 async 调用方已切、同步双生保留、async 面真 async IO", () => {
  const switched = [
    "src/bot/computer.ts", "src/costCaps.ts", "src/handoverContract.ts",
    "src/peer.ts", "src/runs.ts", "src/team.ts", "src/trustLadder.ts",
    "src/writeGate.ts",
  ];
  for (const file of switched) {
    const src = readSrc(file);
    expect(src.split("void scheduleCoalescedFsyncAsync(").length - 1).toBe(1);
    // 同步双生仍走同步登记（同步签名无法 await，保留兼容）。
    expect(src).toContain("scheduleCoalescedFsync(");
  }
  const core = readSrc("src/fsyncCoalesce.ts");
  expect(core).toContain("export function scheduleCoalescedFsyncAsync(");
  expect(core).toContain("export async function flushCoalescedFsyncAsync(");
  expect(core).toContain("await fh.sync()");
  expect(core).toContain("export function scheduleCoalescedFsync(");
  expect(core).toContain("export function flushCoalescedFsync(");
});
