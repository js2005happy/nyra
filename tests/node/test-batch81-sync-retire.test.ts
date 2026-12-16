// tests/node/test-batch81-sync-retire.test.ts — 第 81 批子任务 D 守卫：
// 12 个同步 compat 导出退役评估落地子集（75 批登记 + 78 批 refresh）：
// 审计口径——生产调用方清零、只剩测试、且 async 双生版已备齐的
// 先退役：previewPluginInstall（plugins）、installStagedPlugin
// （creator）、refreshMarketSource（marketplace，同步版整段
// clone/换入逻辑与 async 版重复）。其余 9 个（+listMarketEntries
// 共 10 个登记项）仍被同步链内部互调或大量测试钉住，继续
// @deprecated 登记保留，退役须先拆同步链（见 governance 登记）。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as plugins from "../../src/plugins.ts";
import * as creator from "../../src/creator.ts";
import * as marketplace from "../../src/marketplace.ts";

const ROOT = resolve(import.meta.dir, "../..");
const read = (f: string): string => readFileSync(join(ROOT, f), "utf-8");

const RETIRED: Array<{ file: string; sync: string; asyncTwin: string }> = [
  { file: "src/plugins.ts", sync: "previewPluginInstall", asyncTwin: "previewPluginInstallAsync" },
  { file: "src/creator.ts", sync: "installStagedPlugin", asyncTwin: "installStagedPluginAsync" },
  { file: "src/marketplace.ts", sync: "refreshMarketSource", asyncTwin: "refreshMarketSourceAsync" },
];

test("Batch81SyncRetire.test_retired_sync_exports_gone_async_twins_remain", () => {
  for (const { file, sync, asyncTwin } of RETIRED) {
    const text = read(file);
    expect(text).not.toContain(`export function ${sync}(`);
    expect(text).toContain(`export async function ${asyncTwin}(`);
    // 退役登记注释在案，不悄悄删。
    expect(text).toContain(`退役同步兼容版 ${sync}`);
  }
  expect("previewPluginInstall" in plugins).toBe(false);
  expect("installStagedPlugin" in creator).toBe(false);
  expect("refreshMarketSource" in marketplace).toBe(false);
  expect(typeof plugins.previewPluginInstallAsync).toBe("function");
  expect(typeof creator.installStagedPluginAsync).toBe("function");
  expect(typeof marketplace.refreshMarketSourceAsync).toBe("function");
});

test("Batch81SyncRetire.test_remaining_sync_compat_still_registered_deprecated", () => {
  // 未退役的登记项仍带 @deprecated 第 75 批登记 + async 双生版，
  // 与 batch75 登记表口径一致（退役两项已从登记表移除）。
  const remaining: Array<{ file: string; sync: string; asyncTwin: string }> = [
    { file: "src/plugins.ts", sync: "gitHeadCommit", asyncTwin: "gitHeadCommitAsync" },
    { file: "src/plugins.ts", sync: "installPlugin", asyncTwin: "installPluginAsync" },
    { file: "src/marketplace.ts", sync: "addMarketSource", asyncTwin: "addMarketSourceAsync" },
    { file: "src/marketplace.ts", sync: "listMarketEntries", asyncTwin: "listMarketEntriesAsync" },
    { file: "src/marketplace.ts", sync: "resolveMarketSourceCommit", asyncTwin: "resolveMarketSourceCommitAsync" },
    { file: "src/marketplace.ts", sync: "verifyMarketplaceEntry", asyncTwin: "verifyMarketplaceEntryAsync" },
    { file: "src/marketplace.ts", sync: "computeBotReadyForDir", asyncTwin: "computeBotReadyForDirAsync" },
    { file: "src/marketplace.ts", sync: "executeMarketplaceInstall", asyncTwin: "executeMarketplaceInstallAsync" },
    { file: "src/marketplace.ts", sync: "executeMarketplaceUpdate", asyncTwin: "executeMarketplaceUpdateAsync" },
    { file: "src/marketplace.ts", sync: "listMarketplacePublic", asyncTwin: "listMarketplacePublicAsync" },
  ];
  for (const { file, sync, asyncTwin } of remaining) {
    const text = read(file);
    const idx = text.indexOf(`export function ${sync}(`);
    expect(idx).toBeGreaterThan(-1);
    expect(text.slice(Math.max(0, idx - 700), idx)).toContain("@deprecated");
    expect(text).toContain(`export async function ${asyncTwin}(`);
  }
});

test("Batch81SyncRetire.test_async_twins_functional_after_retirement", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b81-retire-home-"));
  const work = mkdtempSync(join(tmpdir(), "nyra-b81-retire-work-"));
  try {
    // installStagedPluginAsync 全链仍通（验证 + 安装）。
    const staging = creator.stagingDirFor(work, "pomodoro");
    creator.buildBuiltinPlugin("pomodoro", staging);
    const { install, report } = await creator.installStagedPluginAsync(home, staging);
    expect(report.ok).toBe(true);
    expect(install.name).toBe("pomodoro");
    // previewPluginInstallAsync 对已装 staging 预览同口径。
    const preview = await plugins.previewPluginInstallAsync(staging, home);
    expect(preview.name).toBe("pomodoro");
    expect(preview.treeHash).toBe(install.treeHash);
    // refreshMarketSourceAsync 未知源 fail-closed 明示。
    await expect(
      marketplace.refreshMarketSourceAsync(home, "no-such-source"),
    ).rejects.toThrow(/没有登记的市场源/);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});
