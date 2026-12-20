// tests/node/test-batch115-saveconfig-twins.test.ts — 第 115 批。
// 钉住：budgetMain/handleReconciler/gateway.applySettings async 双生
// （98 残余关闭，114 后最后三处），cli/路由切 async、同步版保留。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { budgetMainAsync } from "../../src/budgetCli.ts";
import { handleReconcilerAsync } from "../../src/reconciler.ts";
import { loadConfig } from "../../src/config.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");

test("batch115: budgetMainAsync strict 落盘、退出码同口径", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b115-"));
  try {
    expect(await budgetMainAsync(["strict"], home)).toBe(0);
    expect(await budgetMainAsync(["strict", "--off"], home)).toBe(1);
    expect(await budgetMainAsync(["strict", "--off", "--yes"], home)).toBe(0);
    expect((loadConfig(home)["budget"] as Record<string, unknown>)["strict_unknown_amount"]).toBe(false);
    expect(await budgetMainAsync(["strict", "--on", "--off", "--yes"], home)).toBe(1);
    expect(await budgetMainAsync(["list"], home)).toBe(0);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch115: handleReconcilerAsync enable/config/status/settle 落盘同口径", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b115-"));
  try {
    expect(await handleReconcilerAsync([], home)).toBe(2);
    expect(await handleReconcilerAsync(["enable"], home)).toBe(0);
    let rec = loadConfig(home)["reconciler"] as Record<string, unknown>;
    expect(rec["enabled"]).toBe(true);
    expect(await handleReconcilerAsync(["config", "--max-retries", "3"], home)).toBe(0);
    rec = loadConfig(home)["reconciler"] as Record<string, unknown>;
    expect(rec["max_retries"]).toBe(3);
    expect(rec["enabled"]).toBe(true);
    expect(await handleReconcilerAsync(["config", "--max-retries", "9"], home)).toBe(2);
    expect(await handleReconcilerAsync(["status", "--json"], home)).toBe(0);
    expect(await handleReconcilerAsync(["settle", "run_nope"], home)).toBe(0);
    expect(await handleReconcilerAsync(["bogus"], home)).toBe(2);
    expect(await handleReconcilerAsync(["disable"], home)).toBe(0);
    expect((loadConfig(home)["reconciler"] as Record<string, unknown>)["enabled"]).toBe(false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch115: cli/网关路由切 async、同步版保留、校验核共用", () => {
  const cli = readSrc("src/cli.ts");
  expect(cli).toContain("return budgetMainAsync(args.subArgs ?? [], home);");
  expect(cli).toContain("return handleReconcilerAsync(args.subArgs ?? [], home);");
  const gw = readSrc("src/gateway.ts");
  expect(gw).toContain("await this.applySettingsAsync(body)");
  expect(gw).toContain("applySettings(body: Record<string, unknown>): Record<string, unknown> {");
  expect(gw).toContain("async applySettingsAsync(body: Record<string, unknown>): Promise<Record<string, unknown>> {");
  expect(gw).toContain("await saveConfigAsync(this.home, patch);");
  expect(readSrc("src/budgetCli.ts")).toContain("export function budgetMain(args: string[], home: string): number {");
  expect(readSrc("src/reconciler.ts")).toContain("export function handleReconciler(argv: string[], home: string): number {");
});
