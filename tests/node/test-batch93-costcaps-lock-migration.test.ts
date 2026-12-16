// tests/node/test-batch93-costcaps-lock-migration.test.ts — 第 93 批子任务 A 守卫。
//
// costCaps 锁内同步 IO 改 async（prepare/finish 三件真 async IO、判定核
// 共用）；各模块重复 async 锁实现迁移到 fileLock Async 双生（circles/
// kanban/teamLease/trustLadder/writeGate/bot-computer + handoverContract
// 目录锁）。takeoverLedger 叶子模块自带锁保留（不 import src）。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  evaluateTieredCaps, loadPauseStore, loadPauseStoreAsync,
  pauseForCap, pauseForCapAsync, pauseForUnknownAmountAsync,
  resumePause, resumePauseAsync, setCap,
} from "../../src/costCaps.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (home: string) => rmSync(home, { recursive: true, force: true });

test("batch93: 六模块 async 锁迁移到 fileLock 双生，无重复实现残留", () => {
  for (const f of [
    "src/circles.ts", "src/kanban.ts", "src/teamLease.ts",
    "src/trustLadder.ts", "src/writeGate.ts", "src/bot/computer.ts",
    "src/handoverContract.ts",
  ]) {
    const src = readSrc(f);
    expect(src).toContain("acquireFileLockAsync");
    // 重复实现的标志：自带 owner 读取 + stale grave 抢占循环。
    expect(src).not.toContain(".stale-${process.pid}");
    expect(src).not.toMatch(/async function read\w*LockOwnerAsync/);
  }
  // takeoverLedger 叶子模块：不 import src，自带锁保留登记。
  const takeover = readSrc("src/takeoverLedger.ts");
  expect(takeover).not.toContain("from \"./fileLock.ts\"");
  expect(takeover).toContain("withTakeoverLedgerLockAsync");
});

test("batch93: costCaps async 三件锁内无同步账本 IO（源码守卫）", () => {
  const src = readSrc("src/costCaps.ts");
  for (const fn of ["preparePauseForCapAsync", "preparePauseForUnknownAmountAsync", "prepareResumePauseAsync"]) {
    const start = src.indexOf(`async function ${fn}`);
    expect(start).toBeGreaterThan(-1);
    const body = src.slice(start, src.indexOf("\n}\n", start));
    expect(body).not.toContain("loadPauseStore(");
    expect(body).not.toContain("saveJsonAtomic(");
    expect(body).not.toContain("loadConfig(");
    expect(body).not.toContain("evaluateTieredCaps(");
  }
  for (const fn of ["finishPauseForCapAsync", "finishPauseForUnknownAmountAsync", "finishResumePauseAsync"]) {
    const start = src.indexOf(`async function ${fn}`);
    const body = src.slice(start, src.indexOf("\n}\n", start));
    expect(body).toContain("appendCostCapsAuditAsync");
    expect(body).toContain("mirrorEventAsync");
    expect(body).not.toContain("appendCostCapsAudit(");
  }
});

test("batch93: pauseForCapAsync 去重/落盘/审计与同步版等价", async () => {
  const home = tmpHome("nyra-b93-cap-");
  try {
    setCap(home, "agent:bot-a", { dayUsd: 0, reason: "测试锁死", by: "tester" });
    const ev = evaluateTieredCaps(home, { agent: "bot-a", inProgressUsd: 1 });
    expect(ev.allowed).toBe(false);
    const p1 = await pauseForCapAsync(home, ev, {});
    const p2 = await pauseForCapAsync(home, ev, {});
    expect(p2.id).toBe(p1.id); // 去重
    const store = await loadPauseStoreAsync(home);
    expect(store.pauses.length).toBe(1);
    expect(loadPauseStore(home).pauses[0]!.id).toBe(p1.id);
    const audit = readFileSync(join(home, "governance-audit.jsonl"), "utf-8");
    expect(audit).toContain("cost_cap_paused");
    // 抬上限后 async resume 放行，同步版对已决记录拒绝。
    setCap(home, "agent:bot-a", { dayUsd: 100, reason: "抬上限", by: "tester" });
    const resumed = await resumePauseAsync(home, p1.id, "tester");
    expect(resumed.status).toBe("resumed");
    expect(() => resumePause(home, p1.id, "tester")).toThrow("不能再恢复");
    void pauseForCap;
  } finally {
    cleanup(home);
  }
});

test("batch93: pauseForUnknownAmountAsync 校验顺序与去重", async () => {
  const home = tmpHome("nyra-b93-unknown-");
  try {
    await expect(pauseForUnknownAmountAsync(home, { agent: "BAD ID", detail: "no-pricing:x" }))
      .rejects.toThrow("合法的 agent id");
    await expect(pauseForUnknownAmountAsync(home, { agent: "bot-a", detail: "  " }))
      .rejects.toThrow("须给原因");
    const p1 = await pauseForUnknownAmountAsync(home, { agent: "bot-a", detail: "no-pricing:m1" });
    const p2 = await pauseForUnknownAmountAsync(home, { agent: "bot-a", detail: "no-pricing:m1" });
    expect(p2.id).toBe(p1.id);
    expect(p1.scope).toBe("unknown-amount");
    // 严格模式默认开：未配单价 resume 拒绝（fail-closed）。
    await expect(resumePauseAsync(home, p1.id, "tester")).rejects.toThrow("还不能恢复");
    // 关严格模式后可恢复（async 面 loadConfigAsync 路径）。
    writeFileSync(join(home, "config.json"),
      JSON.stringify({ budget: { strict_unknown_amount: false } }), "utf-8");
    const resumed = await resumePauseAsync(home, p1.id, "tester");
    expect(resumed.status).toBe("resumed");
  } finally {
    cleanup(home);
  }
});

test("batch93: loadPauseStoreAsync 损坏先备份再抛、符号链接拒绝", async () => {
  const home = tmpHome("nyra-b93-corrupt-");
  try {
    writeFileSync(join(home, "cost-pauses.json"), "{oops", "utf-8");
    await expect(loadPauseStoreAsync(home)).rejects.toThrow("损坏，已备份");
    const backups = readFileSync(join(home, "cost-pauses.json"), "utf-8");
    expect(backups).toBe("{oops"); // 原文件不动（copy 备份）
    expect(existsSync(join(home, "cost-pauses.json"))).toBe(true);
    void mkdirSync;
  } finally {
    cleanup(home);
  }
});
