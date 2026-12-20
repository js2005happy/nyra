// 第 104 批：marketplace 安装账本锁内 mutate（sync/async 同一把目录锁，
// load→改→save 不再跨 await last-writer-wins 丢更新）。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadInstalledLedger, mutateInstalledLedger, mutateInstalledLedgerAsync,
  type InstalledEntry,
} from "../../src/marketplace.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");

function entry(name: string): InstalledEntry {
  return {
    item_id: name, item_name: name, kind: "skill", version: "1.0.0",
    source: "self", installed_at: new Date().toISOString(),
    installed_path: "/tmp/x", files: {}, reviewer_source: "test",
    reviewer_model: null, reviewer_decision: "allow", bot_ready: 100,
    bot_ready_missing: [], status: "installed",
  } as InstalledEntry;
}

test("batch104: 账本 mutate 并发 async 不丢更新、false 不落盘", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b104-ledger-"));
  await Promise.all(Array.from({ length: 8 }, (_, i) =>
    mutateInstalledLedgerAsync(home, async (entries) => {
      await new Promise((r) => setTimeout(r, 5));
      entries.push(entry(`item-${i}`));
    })));
  expect(loadInstalledLedger(home).map((e) => e.item_name).sort())
    .toEqual(Array.from({ length: 8 }, (_, i) => `item-${i}`).sort());
  mutateInstalledLedger(home, (entries) => { entries.push(entry("sync-one")); });
  const before = loadInstalledLedger(home).length;
  await mutateInstalledLedgerAsync(home, () => false);
  expect(loadInstalledLedger(home).length).toBe(before);
  expect(before).toBe(9);
});

test("batch104: 账本 mutate 调用方源码钉", () => {
  const m = read("src/marketplace.ts");
  expect(m).toContain("mutateInstalledLedgerAsync(home, (ledger) => {");
  expect(m).toContain('withFileLockAsync(home, ".marketplace-ledger.lock"');
  expect(m).toContain('withFileLock(home, ".marketplace-ledger.lock"');
  expect(m).toContain("await getTemplateEntryAsync(home, entry.name)");
  expect(m).toContain("await getTemplateEntryAsync(home, name)");
});
