// tests/node/test-batch116-ledger-twins.test.ts — 第 116 批。
// 钉住：BudgetLedger 全面 async 双生、budgetCli 全命令切 async、
// UsageLedger monthTotalAsync 调用面、load/saveReconcilerLedgerAsync
// 双生与 reconciler async 路径切换（115 残余关闭）；同步版保留。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BudgetLedger, loadBudgetLedger, loadBudgetLedgerAsync } from "../../src/budget.ts";
import { budgetMainAsync } from "../../src/budgetCli.ts";
import {
  loadReconcilerLedger, loadReconcilerLedgerAsync, saveReconcilerLedgerAsync,
} from "../../src/reconciler.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");

test("batch116: BudgetLedger async 双生 reserve/settle/release/prune 与同步同账", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b116-"));
  try {
    const ledger = new BudgetLedger(home);
    expect(await ledger.listAsync()).toEqual([]);
    expect(await ledger.activeReservedUsdAsync()).toBe(0);
    const r1 = await ledger.reserveAsync("run-1", 1.5, { limits: [] });
    expect(r1.ok).toBe(true);
    if (!r1.ok) throw new Error("reserve 应成功");
    // 同步面读到同一本账（同一文件、同一锁名）。
    expect(ledger.activeReservedUsd()).toBe(1.5);
    expect((await ledger.getAsync(r1.reservation.id))?.owner).toBe("run-1");
    expect(await ledger.getAsync("rsv_nope")).toBeNull();
    // 超限拒绝不写盘：记录数不变。
    const denied = await ledger.reserveAsync("run-2", 10, {
      limits: [{ scope: "run", limitUsd: 2, spentUsd: 0 }],
    });
    expect(denied.ok).toBe(false);
    expect((await ledger.listAsync()).length).toBe(1);
    const settled = await ledger.settleAsync(r1.reservation.id, 1.2);
    expect(settled.status).toBe("settled");
    expect(settled.settledUsd).toBe(1.2);
    await expect(ledger.settleAsync(r1.reservation.id, 1)).rejects.toThrow("已结算过");
    await expect(ledger.releaseAsync(r1.reservation.id)).rejects.toThrow("已结算，不能再释放");
    const r2 = await ledger.reserveAsync("run-3", 0.5, { limits: [], ttlMs: 1 });
    expect(r2.ok).toBe(true);
    if (!r2.ok) throw new Error("reserve 应成功");
    const released = await ledger.releaseAsync(r2.reservation.id);
    expect(released.status).toBe("released");
    // 幂等释放不抛错。
    expect((await ledger.releaseAsync(r2.reservation.id)).status).toBe("released");
    expect(await ledger.pruneExpiredAsync()).toBe(0);
    expect(loadBudgetLedger(home).reservations.length).toBe(2);
    expect((await loadBudgetLedgerAsync(home)).reservations.length).toBe(2);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch116: 损坏账本 async 读先备份再抛错、符号链接拒绝（文案同同步版）", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b116-"));
  try {
    writeFileSync(join(home, "budget-ledger.json"), "{坏了");
    await expect(loadBudgetLedgerAsync(home)).rejects.toThrow("budget-ledger.json 损坏，已备份");
    expect(readdirSync(home).some((f) => f.includes(".corrupt-"))).toBe(true);
    writeFileSync(join(home, "reconciler.json"), "{坏了");
    await expect(loadReconcilerLedgerAsync(home)).rejects.toThrow("看门狗账本损坏，已备份");
    expect(readdirSync(home).some((f) => f.startsWith("reconciler.json.corrupt-"))).toBe(true);
  } finally { rmSync(home, { recursive: true, force: true }); }

  const home2 = mkdtempSync(join(tmpdir(), "nyra-b116-"));
  try {
    writeFileSync(join(home2, "real.json"), JSON.stringify({ version: 1, reservations: [] }));
    symlinkSync(join(home2, "real.json"), join(home2, "budget-ledger.json"));
    await expect(loadBudgetLedgerAsync(home2)).rejects.toThrow("不能是符号链接");
    symlinkSync(join(home2, "real.json"), join(home2, "reconciler.json"));
    await expect(loadReconcilerLedgerAsync(home2)).rejects.toThrow("看门狗账本不能是符号链接");
    await expect(saveReconcilerLedgerAsync(home2, { version: 1, lastScanAt: null, notedRunDone: [] }))
      .rejects.toThrow("看门狗账本不能是符号链接");
  } finally { rmSync(home2, { recursive: true, force: true }); }
});

test("batch116: budgetMainAsync 全命令与 reconciler 账本双生落盘", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b116-"));
  try {
    expect(await budgetMainAsync(["list"], home)).toBe(0);
    expect(await budgetMainAsync(["reserve", "2.5"], home)).toBe(0);
    expect(await budgetMainAsync(["show", "--json"], home)).toBe(0);
    const rows = await new BudgetLedger(home).listAsync();
    expect(rows.length).toBe(1);
    expect(await budgetMainAsync(["settle", rows[0]!.id, "2"], home)).toBe(0);
    expect(await budgetMainAsync(["reserve", "abc"], home)).toBe(1);
    expect(await budgetMainAsync(["bogus"], home)).toBe(1);
    // reconciler 账本 async 写、同步读同一本。
    await saveReconcilerLedgerAsync(home, { version: 1, lastScanAt: "2026-12-17T00:00:00.000Z", notedRunDone: ["run-1"] });
    expect(existsSync(join(home, "reconciler.json"))).toBe(true);
    expect(loadReconcilerLedger(home).notedRunDone).toEqual(["run-1"]);
    expect((await loadReconcilerLedgerAsync(home)).lastScanAt).toBe("2026-12-17T00:00:00.000Z");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch116: async 路径切换钉死、同步版保留", () => {
  const cli = readSrc("src/budgetCli.ts");
  expect(cli).toContain("await ledger.reserveAsync(");
  expect(cli).toContain("await ledger.settleAsync(");
  expect(cli).toContain("await ledger.releaseAsync(");
  expect(cli).toContain("monthTotalAsync(month)");
  expect(cli).not.toContain("return budgetMain(args, home);");
  expect(cli).toContain("export function budgetMain(args: string[], home: string): number {");
  const rec = readSrc("src/reconciler.ts");
  expect(rec).toContain("await prepareScanAsync(home, opts)");
  expect(rec).toContain("await dueReconciliationGateAsync(home, opts)");
  expect(rec).toContain("const ledger = await loadReconcilerLedgerAsync(resolvedHome);");
  expect(rec).toContain("export function loadReconcilerLedger(home: string): ReconcilerLedger {");
  const budget = readSrc("src/budget.ts");
  expect(budget).toContain("acquireFileLockAsync(home, \"budget-ledger\"");
  expect(budget).toContain("export class BudgetLedger {");
});
