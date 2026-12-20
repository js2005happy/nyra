// tests/node/test-batch120-audit-modelswitch-async.test.ts — 第 120 批守卫：
// audit export/verify/handleAudit async 双生与同步版逐字等价；governance/gateway
// async 面切双生；cli/modelsCli modelSwitch 切双生。临时 home，不联网。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportAudit, exportAuditAsync, verifyAuditFile, verifyAuditFileAsync, handleAuditAsync } from "../../src/costCaps.ts";

function tmpHome(): string { return mkdtempSync(join(tmpdir(), "nyra-b120-")); }
function seed(home: string): void {
  writeFileSync(join(home, "governance-audit.jsonl"),
    JSON.stringify({ at: "2026-12-01T10:00:00.000Z", action: "policy_created", actor: "owner", api_key: "sk-secret" }) + "\n" +
    "坏行\n", { mode: 0o600 });
}
function rows(text: string): Record<string, unknown>[] {
  return text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
}

test("120 exportAuditAsync 与同步版等价（脱敏/坏行/自审计）", async () => {
  const h1 = tmpHome(); seed(h1);
  const sync = exportAudit(h1, {});
  const h2 = tmpHome(); seed(h2);
  const asyncRes = await exportAuditAsync(h2, {});
  expect(asyncRes.lines).toBe(sync.lines);
  const a = rows(asyncRes.text); const b = rows(sync.text);
  expect(a.length).toBe(b.length);
  expect(a[1]!["api_key"]).toBe("<redacted>");
  const header = a[0]!["sources"] as { file: string; skippedBad: number }[];
  expect(header.find((s) => s.file === "governance-audit.jsonl")!.skippedBad).toBe(1);
  // 自审计已追加
  expect(readFileSync(join(h2, "governance-audit.jsonl"), "utf-8")).toContain("audit_exported");
  // 落盘 + 已存在拒绝 + force
  const out = join(h2, "exp.jsonl");
  const r = await exportAuditAsync(h2, { out });
  expect(existsSync(out)).toBe(true);
  expect(r.outPath).toBe(out);
  await expect(exportAuditAsync(h2, { out })).rejects.toThrow("导出目标已存在");
  await expect(exportAuditAsync(h2, { sources: ["nope"] })).rejects.toThrow("审计来源无效");
});

test("120 verifyAuditFileAsync 与同步版等价（通过/篡改/读不到）", async () => {
  const home = tmpHome(); seed(home);
  const out = join(home, "exp.jsonl");
  await exportAuditAsync(home, { out });
  const vAsync = await verifyAuditFileAsync(home, out);
  const vSync = verifyAuditFile(home, out);
  expect(vAsync.ok).toBe(true);
  expect(vAsync.lines).toBe(vSync.lines);
  expect(vAsync.sourceWarnings).toEqual(vSync.sourceWarnings);
  expect(vAsync.sourceWarnings.join()).toContain("损坏被跳过");
  const bad = join(home, "bad.jsonl");
  writeFileSync(bad, readFileSync(out, "utf-8").replace("policy_created", "policy_hacked"));
  const vb = await verifyAuditFileAsync(home, bad);
  expect(vb.ok).toBe(false);
  expect(vb.firstError).toContain("hash 对不上");
  expect((await verifyAuditFileAsync(home, join(home, "none.jsonl"))).firstError).toContain("读不到导出文件");
});

test("120 handleAuditAsync 退出码与文案面", async () => {
  const home = tmpHome(); seed(home);
  const out = join(home, "exp.jsonl");
  expect(await handleAuditAsync(["export", "--out", out], home)).toBe(0);
  expect(await handleAuditAsync(["verify", out], home)).toBe(0);
  expect(await handleAuditAsync([], home)).toBe(0);
  await expect(handleAuditAsync(["verify"], home)).rejects.toThrow("用法");
  await expect(handleAuditAsync(["bogus"], home)).rejects.toThrow("用法");
});

test("120 调用方切双生（源码钉）", () => {
  const read = (p: string) => readFileSync(join(import.meta.dir, "../..", p), "utf-8");
  const gov = read("src/governance.ts");
  const govAsync = gov.slice(gov.indexOf("export async function handleGovernanceAsync"),
    gov.indexOf("export function handleGovernance("));
  expect(govAsync).toContain("return handleAuditAsync(rest, home); // 120");
  expect(govAsync).not.toContain("return handleAudit(rest, home)");
  const gw = read("src/gateway.ts");
  expect(gw).toContain("await exportAuditAsync(this.home");
  expect(gw).not.toContain("exportAudit(this.home");
  const cli = read("src/cli.ts");
  expect(cli).toContain("await modelSwitchSummaryLineAsync(home)");
  expect(cli).not.toContain("modelSwitchSummaryLine(home)");
  const models = read("src/modelsCli.ts");
  expect(models).toContain("await summarizeModelSwitchesAsync(home)");
  expect(models).toContain("await modelSwitchSummaryLineAsync(home)");
  expect(models).not.toContain("summarizeModelSwitches(home)");
  const caps = read("src/costCaps.ts");
  for (const n of ["exportAuditAsync", "verifyAuditFileAsync", "handleAuditAsync", "readLedgerAllLinesAsync", "appendCostCapsAuditAsync"]) {
    expect(caps, n).toContain(n);
  }
});
