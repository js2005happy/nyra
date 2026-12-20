// tests/node/test-batch110-corrupt-alias-keys.test.ts — 第 110 批。
// 钉住：rename 型 .corrupt 备份全量迁 corruptBackup helper（读前
// 指纹、rename 前复检，换版不误抢、未换正常备份，各家抛错/回空
// 口径不变）；revisionIndex 索引缓存键与 takeoverLedger held
// 集合键改 canonicalPathKey（别名同条目/同持锁识别）。
import { test, expect } from "bun:test";
import {
  existsSync, linkSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fileFingerprintSync, renameCorruptIfUnchangedSync,
} from "../../src/corruptBackup.ts";
import { contractStorePath, loadContractStore } from "../../src/contract.ts";
import { loadTeamStore, loadTeamStoreAsync, teamsPath } from "../../src/team.ts";
import { loadPresetFile } from "../../src/subagentPresets.ts";
import {
  appendRevisionCas, readLatestRevisionRow,
  resetRevisionIndexForTests, revisionIndexStatsForTests,
} from "../../src/revisionIndex.ts";
import {
  loadTakeoverLedger, loadTakeoverLedgerAsync, takeoverLedgerPath,
  withTakeoverLedgerLock, withTakeoverLedgerLockAsync,
} from "../../src/takeoverLedger.ts";

const root = join(import.meta.dir, "..", "..");
const tmpHome = (tag: string) => mkdtempSync(join(tmpdir(), `nyra-b110-${tag}-`));
const src = (name: string) => readFileSync(join(root, "src", name), "utf-8");
const corruptNames = (dir: string, prefix: string) =>
  readdirSync(dir).filter((n) => n.startsWith(`${prefix}.corrupt-`));

test("batch110: 换版不误抢（helper）、未换正常备份（loader 抽样）", async () => {
  const home = tmpHome("corrupt");
  // 换版：指纹记下后好版原子换上，rename 复检不一致不抢。
  const p = join(home, "x.json");
  writeFileSync(p, "{坏", "utf-8");
  const fp = fileFingerprintSync(p);
  writeFileSync(join(home, "tmp"), "{}", "utf-8");
  renameSync(join(home, "tmp"), p);
  expect(renameCorruptIfUnchangedSync(p, `${p}.corrupt-1`, fp)).toBe(false);
  expect(readFileSync(p, "utf-8")).toBe("{}");
  expect(existsSync(`${p}.corrupt-1`)).toBe(false);

  // 未换：sync loader 损坏仍 rename 备份再抛原口径错误。
  const contractPath = contractStorePath(home);
  writeFileSync(contractPath, "{坏", "utf-8");
  expect(() => loadContractStore(home)).toThrow(/契约账本损坏，已备份到/);
  expect(existsSync(contractPath)).toBe(false);
  expect(corruptNames(home, "contracts.json").length).toBe(1);
  // 结构无效同样备份（第二站点共用同一指纹）。
  writeFileSync(contractPath, JSON.stringify({ nope: 1 }), "utf-8");
  expect(() => loadContractStore(home)).toThrow(/契约账本格式无效，已备份到/);
  expect(corruptNames(home, "contracts.json").length).toBe(2);

  // 未换：async loader 同口径。
  const teamPath = teamsPath(home);
  writeFileSync(teamPath, "{坏", "utf-8");
  await expect(loadTeamStoreAsync(home)).rejects.toThrow(/团队账本损坏，已备份到/);
  expect(existsSync(teamPath)).toBe(false);
  writeFileSync(teamPath, "{坏", "utf-8");
  expect(() => loadTeamStore(home)).toThrow(/团队账本损坏，已备份到/);
  expect(existsSync(teamPath)).toBe(false);

  // subagentPresets：损坏回空 + errors 明示备份（口径不变）。
  const presetPath = join(home, "presets.json");
  writeFileSync(presetPath, "{坏", "utf-8");
  const data = loadPresetFile(presetPath, []);
  expect(data.errors.some((e) => e.includes("已损坏，已备份到"))).toBe(true);
  expect(existsSync(presetPath)).toBe(false);
  expect(corruptNames(home, "presets.json").length).toBe(1);
});

test("batch110: revisionIndex 缓存别名同条目（软链目录+硬链接）", () => {
  resetRevisionIndexForTests();
  const home = tmpHome("revidx");
  const path = join(home, "ledger.jsonl");
  const rev = (id: string, revision: number, content: string) => ({ id, revision, content });
  expect(appendRevisionCas(path, rev("a", 1, "x"))).toEqual({ kind: "appended" });
  expect(appendRevisionCas(path, rev("a", 2, "y"))).toEqual({ kind: "appended" });
  expect(revisionIndexStatsForTests().cachedPaths).toBe(1);
  const parsedBefore = revisionIndexStatsForTests().parsedLines;

  // 软链目录别名：命中同一缓存条目，不新建、不全量重解析。
  const aliasDir = join(home, "alias-dir");
  try {
    symlinkSync(home, aliasDir, "dir");
  } catch {
    return; // 平台不许建软链时靠源码钉死
  }
  const aliasPath = join(aliasDir, "ledger.jsonl");
  const row = readLatestRevisionRow(aliasPath, "a");
  expect(row.kind).toBe("row");
  if (row.kind === "row") expect(row.revision).toBe(2);
  expect(revisionIndexStatsForTests().cachedPaths).toBe(1);
  // 只回读解析当前版一行（全量重建要解析 2 行）。
  expect(revisionIndexStatsForTests().parsedLines - parsedBefore).toBe(1);
  // 别名路径 CAS 追加与真路径同链裁决。
  expect(appendRevisionCas(aliasPath, rev("a", 2, "z")))
    .toEqual({ kind: "conflict", existingRevision: 2 });
  expect(appendRevisionCas(aliasPath, rev("a", 3, "w"))).toEqual({ kind: "appended" });
  expect(revisionIndexStatsForTests().cachedPaths).toBe(1);

  // 硬链接别名（先建链接再首读，nlink>1 走 ino 键）：同条目。
  resetRevisionIndexForTests();
  const hardPath = join(home, "ledger-hard.jsonl");
  try {
    linkSync(path, hardPath);
  } catch {
    return;
  }
  expect(readLatestRevisionRow(path, "a").kind).toBe("row");
  expect(readLatestRevisionRow(hardPath, "a").kind).toBe("row");
  expect(revisionIndexStatsForTests().cachedPaths).toBe(1);
});

test("batch110: takeoverLedger held 别名同键（锁内识别不自死锁）", async () => {
  const home = tmpHome("held");
  const alias = join(home, "alias-home");
  const real = join(home, "real-home");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(real);
  try {
    symlinkSync(real, alias, "dir");
  } catch {
    return;
  }
  // 以别名拿锁、真路径 load 损坏账本：held 识别同键，照常备份。
  const path = takeoverLedgerPath(real);
  writeFileSync(path, "{bad", "utf-8");
  expect(() => withTakeoverLedgerLock(alias, () => loadTakeoverLedger(real)))
    .toThrow("已损坏，已备份到");
  expect(existsSync(path)).toBe(false);
  // 反向：真路径拿锁、别名 load（async 同口径）。
  writeFileSync(path, "{bad2", "utf-8");
  await expect(withTakeoverLedgerLockAsync(real, () => loadTakeoverLedgerAsync(alias)))
    .rejects.toThrow("已损坏，已备份到");
  expect(existsSync(path)).toBe(false);
  expect(corruptNames(real, "takeovers.json").length).toBe(2);
});

test("batch110: 迁移面走 helper、缓存/held 键钉死、无残余裸 rename 备份", () => {
  const migrated = [
    "a2a.ts", "acp.ts", "agui.ts", "aguiServer.ts", "bot/computer.ts",
    "bughunt.ts", "businessRedlines.ts", "callLedger.ts",
    "channels/bindings.ts", "circles.ts", "components.ts", "contract.ts",
    "golden.ts", "learning.ts", "marketplace.ts", "mediaScopes.ts",
    "onboarding.ts", "orgSharing.ts", "peerCard.ts", "regression.ts",
    "skillDrafts.ts", "soul.ts", "subagentPresets.ts", "team.ts",
  ];
  for (const f of migrated) {
    const text = src(f);
    expect(text).toContain("corruptBackup.ts");
    expect(text).toContain("renameCorruptIfUnchangedSync");
    expect(text).toContain("fileFingerprintSync(path)");
    // 裸 rename 到损坏备份不再残留（安装备份/恢复 rename 不在此列）。
    expect(text).not.toContain("renameSync(path, backup)");
    expect(text).not.toContain("renameSync(path, err.backup)");
    expect(text).not.toContain("await renameAsync(path, backup)");
    expect(text).not.toContain("await renameAsync(path, err.backup)");
  }
  // revisionIndex 缓存键全走 canonicalPathKey，无原始路径键残留。
  const rev = src("revisionIndex.ts");
  expect(rev).toContain("cache.get(canonicalPathKey(path))");
  expect(rev).toContain("cache.set(canonicalPathKey(path), index)");
  expect(rev).not.toContain("cache.get(path)");
  expect(rev).not.toContain("cache.set(path");
  expect(rev).not.toContain("cache.delete(path)");
  expect(rev).not.toContain("cache.has(path)");
  // takeoverLedger held 键 canonical，无 resolve(home) 残留。
  const tk = src("takeoverLedger.ts");
  expect(tk).toContain("held.add(canonicalPathKey(home))");
  expect(tk).toContain("heldTakeoverLockHomes().has(canonicalPathKey(home))");
  expect(tk).not.toContain("resolve(home)");
});
