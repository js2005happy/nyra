// tests/node/test-batch112-bak-prune-ledger-locks.test.ts — 第 112 批。
// 钉住：middleware/hitl .bak 损坏备份指纹复检；pruneCorruptBackups
// 扩扫 .bak-<时间戳>；taskOrg/taskOrigin mark 进跨进程锁；briefing
// 交付段进跨进程锁。
import { test, expect } from "bun:test";
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, statSync,
  utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadMiddlewareConfig, middlewareConfigPath } from "../../src/middleware.ts";
import { readHitlLedger } from "../../src/hitl.ts";
import { pruneCorruptBackups } from "../../src/resourceLimits.ts";
import { markTaskOrgAsync, readTaskOrg } from "../../src/taskOrg.ts";
import { markTaskOriginAsync, readTaskOrigin } from "../../src/taskOrigin.ts";
import { buildMorningBriefAsync } from "../../src/briefing.ts";

const root = join(import.meta.dir, "..", "..");
const tmpHome = (tag: string) => mkdtempSync(join(tmpdir(), `nyra-b112-${tag}-`));
const src = (name: string) => readFileSync(join(root, "src", name), "utf-8");

test("batch112: middleware/hitl 损坏 .bak 备份走指纹复检", () => {
  const home = tmpHome("bak");
  const mp = middlewareConfigPath(home);
  writeFileSync(mp, "{坏", "utf-8");
  const r = loadMiddlewareConfig(home);
  expect(r.errors.length).toBeGreaterThan(0);
  expect(readdirSync(home).some((n) => n.includes(".bak-"))).toBe(true);
  expect(existsSync(mp)).toBe(true); // copy 型不夺原文件

  const hp = join(home, "hitl.json");
  writeFileSync(hp, "{坏", { mode: 0o644 });
  expect(readHitlLedger(home).corrupt).toBe(true);
  const bak = readdirSync(home).find((n) => n.startsWith("hitl.json.bak-"));
  expect(bak).toBeTruthy();
  if (process.platform !== "win32") {
    expect(statSync(join(home, bak as string)).mode & 0o777).toBe(0o600);
  }
  // 守卫：两处不再裸 copy/重读 write 备份，指纹在诊断读前记。
  const m = src("middleware.ts");
  expect(m).toContain("copyCorruptIfUnchangedSync(path, `${path}.bak-${Date.now()}`, fp)");
  expect(m).not.toContain("copyFileSync");
  const h = src("hitl.ts");
  expect(h).toContain("copyCorruptIfUnchangedSync(path, dest, fp)");
  expect(h).toContain("copyCorruptIfUnchangedAsync(path, dest, fp)");
  expect(h).not.toContain("readFileSync(path))");
});

test("batch112: pruneCorruptBackups 扩扫 .bak-<时间戳>、不碰非数字后缀", () => {
  const home = tmpHome("prune");
  for (let i = 0; i < 5; i++) {
    const p = join(home, `a.json.bak-${1700000000000 + i}`);
    writeFileSync(p, "x", "utf-8");
    utimesSync(p, new Date(1700000000000 + i * 1000), new Date(1700000000000 + i * 1000));
  }
  writeFileSync(join(home, "a.json.bak-备注"), "x", "utf-8");
  writeFileSync(join(home, "b.json.corrupt-1"), "x", "utf-8");
  const removed = pruneCorruptBackups(home, 3);
  expect(removed).toBe(2);
  const names = readdirSync(home);
  expect(names.filter((n) => /^a\.json\.bak-\d+$/.test(n)).length).toBe(3);
  expect(names).toContain("a.json.bak-备注");
  expect(names).toContain("b.json.corrupt-1");
});

test("batch112: taskOrg/taskOrigin 并发 async mark 不丢更新", async () => {
  const home = tmpHome("locks");
  await Promise.all(Array.from({ length: 8 }, (_, i) =>
    markTaskOrgAsync(home, `run_${i}`, `org_${i}`)));
  for (let i = 0; i < 8; i++) expect(readTaskOrg(home, `run_${i}`)).toBe(`org_${i}`);
  await Promise.all(Array.from({ length: 8 }, (_, i) =>
    markTaskOriginAsync(home, `run_${i}`, "peer")));
  for (let i = 0; i < 8; i++) expect(readTaskOrigin(home, `run_${i}`)).toBe("peer");
  // 守卫：sync/async 同锁名、锁基 canonical。
  for (const [f, lock] of [["taskOrg.ts", "task-orgs"], ["taskOrigin.ts", "task-origins"]] as const) {
    const s = src(f);
    expect(s).toContain(`withFileLock(canonicalizePath(resolveNyraHome(home ?? undefined)), "${lock}"`);
    expect(s).toContain(`withFileLockAsync(canonicalizePath(resolveNyraHome(home ?? undefined)), "${lock}"`);
  }
}, 90_000);

test("batch112: briefing 交付段进 briefing 跨进程锁且简报照常落盘", async () => {
  const home = tmpHome("brief");
  const brief = await buildMorningBriefAsync(home);
  expect(brief).toBeTruthy();
  expect(existsSync(join(home, "briefings.json"))).toBe(true);
  const s = src("briefing.ts");
  expect(s).toContain('withFileLock(canonicalizePath(nyraHome(home)), "briefing"');
  expect(s).toContain('withFileLockAsync(canonicalizePath(nyraHome(home)), "briefing"');
  expect(s).not.toContain("跨进程仍无锁");
}, 90_000);
