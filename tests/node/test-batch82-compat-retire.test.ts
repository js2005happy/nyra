// tests/node/test-batch82-compat-retire.test.ts — 第 82 批子任务 D 守卫：
// 第 75 批登记的其余 10 个同步 compat 导出全部退役。审计口径：
// 生产调用方只有 marketplace/plugins 内部同步链互调（外部生产
// 调用方为零），拆链后删除同步导出与同步专属辅助
// （resolveSource/checkoutPinnedCommitSync/assertPrepared 同步版/
// installBotEntrySync），测试全迁 async 双生版。pin/哈希复核/
// 拒绝口径在 async 版逐字保留，本批不放松。
// 守卫：已删名字全 src 禁回潮（词边界，含注释）、async 双生版
// 仍在且功能冒烟、marketplace/plugins 无 @deprecated 同步登记残留。
import { test, expect } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as plugins from "../../src/plugins.ts";
import * as marketplace from "../../src/marketplace.ts";

const ROOT = resolve(import.meta.dir, "../..");

const RETIRED: Array<{ sync: string; asyncTwin: string }> = [
  { sync: "addMarketSource", asyncTwin: "addMarketSourceAsync" },
  { sync: "listMarketEntries", asyncTwin: "listMarketEntriesAsync" },
  { sync: "resolveMarketSourceCommit", asyncTwin: "resolveMarketSourceCommitAsync" },
  { sync: "verifyMarketplaceEntry", asyncTwin: "verifyMarketplaceEntryAsync" },
  { sync: "computeBotReadyForDir", asyncTwin: "computeBotReadyForDirAsync" },
  { sync: "executeMarketplaceInstall", asyncTwin: "executeMarketplaceInstallAsync" },
  { sync: "executeMarketplaceUpdate", asyncTwin: "executeMarketplaceUpdateAsync" },
  { sync: "listMarketplacePublic", asyncTwin: "listMarketplacePublicAsync" },
  { sync: "gitHeadCommit", asyncTwin: "gitHeadCommitAsync" },
  { sync: "installPlugin", asyncTwin: "installPluginAsync" },
];

test("Batch82CompatRetire.test_retired_sync_names_absent_from_all_src", () => {
  const srcDir = join(ROOT, "src");
  const files = readdirSync(srcDir).filter((f) => f.endsWith(".ts"));
  expect(files.length).toBeGreaterThan(0);
  for (const { sync } of RETIRED) {
    const re = new RegExp(`\\b${sync}\\b(?!Async)`);
    for (const file of files) {
      const text = readFileSync(join(srcDir, file), "utf-8");
      expect(re.test(text), `${sync} 回潮于 src/${file}`).toBe(false);
    }
    expect(sync in marketplace).toBe(false);
    expect(sync in plugins).toBe(false);
  }
});

test("Batch82CompatRetire.test_async_twins_remain_and_no_deprecated_registry_left", () => {
  for (const { asyncTwin } of RETIRED) {
    const inMarket = typeof (marketplace as Record<string, unknown>)[asyncTwin] === "function";
    const inPlugins = typeof (plugins as Record<string, unknown>)[asyncTwin] === "function";
    expect(inMarket || inPlugins, `${asyncTwin} 缺失`).toBe(true);
  }
  for (const file of ["src/marketplace.ts", "src/plugins.ts"]) {
    const text = readFileSync(join(ROOT, file), "utf-8");
    // 第97批：marketplace uninstall 同步版 @deprecated 登记 1 处；
    // 第98批：plugins loadLock/pluginSkillDirs 同步版登记 2 处（82批退役面不在其中）；
    // 第99批：plugins verifyPlugin/auditPlugins 同步版登记 +2 处（共 4 处）；
    // 第100批：plugins saveLock/refreshLifecycle 同步版登记 +2 处（共 6 处）。
    // 第101批：plugins sha256File/listPlugins 同步版登记 +2 处（共 8 处）。
    // 第102批：plugins readManifest/listPluginFiles/validateSkillFiles/
    // uninstallPlugin 同步版登记 +4 处（共 12 处）。
    // 第103批：plugins 同步-only 五件登记 +5 处（共 17 处）；
    // marketplace 安装账本四件登记 +4 处（共 5 处）。
    expect(text.split("@deprecated").length - 1).toBe(file === "src/marketplace.ts" ? 5 : 17);
    expect(text).not.toContain("execFileSync");
  }
});

test("Batch82CompatRetire.test_async_twins_functional_after_retirement", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b82-retire-home-"));
  try {
    // 非 git 目录解析不出 pin 回 null（fail-closed 口径不变）。
    expect(await plugins.gitHeadCommitAsync(home)).toBeNull();
    // 空市场公开列表/条目列表为空，不带绝对路径。
    expect(await marketplace.listMarketEntriesAsync(home)).toEqual([]);
    const pub = await marketplace.listMarketplacePublicAsync(home);
    expect(pub.entries).toEqual([]);
    expect(JSON.stringify(pub)).not.toContain(home);
    // 空来源安装 fail-closed 拒绝。
    await expect(plugins.installPluginAsync(home, "")).rejects.toThrow(/来源不能为空/);
    await expect(marketplace.addMarketSourceAsync(home, "")).rejects.toThrow(/不能为空/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
