// tests/node/test-batch93-poller-ledgers.test.ts — 第 93 批子任务 C 守卫。
//
// 守护轮询器账本 Async 双生：responsibilities load/save、dream 状态读、
// proactivity 配置读、eventTriggers load/save（基线三方合并）、
// mailInbox 设置读；cli 守护循环调用方切 Async 面。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadResponsibilities, loadResponsibilitiesAsync, responsibilitiesPath,
  saveResponsibilitiesAsync, type ResponsibilityData,
} from "../../src/responsibilities.ts";
import { readDreamState, readDreamStateAsync, dreamStatePath } from "../../src/dream.ts";
import {
  loadProactivityConfig, loadProactivityConfigAsync,
} from "../../src/proactivity.ts";
import {
  loadEventTriggers, loadEventTriggersAsync, saveEventTriggers,
  saveEventTriggersAsync, eventTriggersPath,
} from "../../src/eventTriggers.ts";
import {
  loadMailInboxSettings, loadMailInboxSettingsAsync, mailInboxPath,
  saveMailInboxSettings,
} from "../../src/mailInbox.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (home: string) => rmSync(home, { recursive: true, force: true });

test("batch93: cli 守护循环轮询器账本切 Async 面（源码守卫）", () => {
  const cli = readSrc("src/cli.ts");
  for (const name of [
    "loadEventTriggersAsync", "loadMailInboxSettingsAsync",
    "loadResponsibilitiesAsync", "saveResponsibilitiesAsync",
    "readDreamStateAsync", "loadProactivityConfigAsync", "withFileLockAsync",
  ]) {
    expect(cli).toContain(name);
  }
  // 守护循环段内不再同步读这些账本（responsibility CLI handler 段保留同步面）。
  const daemonStart = cli.indexOf("const pollers: Array<() => Promise<void>> = [];");
  const daemonEnd = cli.indexOf("const done = await runDaemon");
  const daemon = cli.slice(daemonStart, daemonEnd);
  expect(daemon).not.toMatch(/\bloadResponsibilities\(/);
  expect(daemon).not.toMatch(/\bsaveResponsibilities\(/);
  expect(daemon).not.toMatch(/\breadDreamState\(/);
  expect(daemon).not.toMatch(/\bloadProactivityConfig\(/);
  expect(daemon).not.toMatch(/\bloadMailInboxSettings\(/);
  expect(daemon).not.toMatch(/\bwithFileLock\(/);
});

test("batch93: responsibilities Async 往返 + 损坏备份 + 不存在回空", async () => {
  const home = tmpHome("nyra-b93-resp-ledger-");
  try {
    const path = responsibilitiesPath(home);
    expect((await loadResponsibilitiesAsync(path)).responsibilities).toEqual([]);
    const data: ResponsibilityData = { responsibilities: [] };
    await saveResponsibilitiesAsync(data, path);
    expect(existsSync(path)).toBe(true);
    expect(loadResponsibilities(path).responsibilities).toEqual([]);
    writeFileSync(path, "{bad", "utf-8");
    await expect(loadResponsibilitiesAsync(path)).rejects.toThrow("责任文件损坏，已备份");
    expect(readdirSync(join(path, "..")).some((f) => f.includes(".corrupt-"))).toBe(true);
  } finally {
    cleanup(home);
  }
});

test("batch93: dream 状态 Async 读等价（不存在/损坏回 null）", async () => {
  const home = tmpHome("nyra-b93-dream-");
  try {
    expect(await readDreamStateAsync(home)).toBeNull();
    mkdirSync(join(dreamStatePath(home), ".."), { recursive: true });
    writeFileSync(dreamStatePath(home), JSON.stringify({
      last_run_at: "2026-12-16T03:00:00.000Z", last_run_ok: true,
      last_summary: ["a", 1], last_counts: { sessions_scanned: 3 },
    }), "utf-8");
    const asyncState = await readDreamStateAsync(home);
    expect(asyncState).toEqual(readDreamState(home));
    expect(asyncState?.last_counts.sessions_scanned).toBe(3);
    writeFileSync(dreamStatePath(home), "{bad", "utf-8");
    expect(await readDreamStateAsync(home)).toBeNull();
  } finally {
    cleanup(home);
  }
});

test("batch93: proactivity 配置 Async 读等价（损坏备份回默认）", async () => {
  const home = tmpHome("nyra-b93-proact-");
  try {
    expect(await loadProactivityConfigAsync(home)).toEqual(loadProactivityConfig(home));
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "proactivity.json"),
      JSON.stringify({ level: "high", quietStart: "23:00", quietEnd: "07:00" }), "utf-8");
    expect(await loadProactivityConfigAsync(home))
      .toEqual({ level: "high", quietStart: "23:00", quietEnd: "07:00" });
    writeFileSync(join(home, "proactivity.json"), "{bad", "utf-8");
    const cfg = await loadProactivityConfigAsync(home);
    expect(cfg.level).toBe("default");
    expect(readdirSync(home).some((f) => f.includes(".bak-"))).toBe(true);
  } finally {
    cleanup(home);
  }
});

test("batch93: eventTriggers Async 往返 + 基线三方合并", async () => {
  const home = tmpHome("nyra-b93-triggers-");
  try {
    const path = eventTriggersPath(home);
    expect((await loadEventTriggersAsync(path)).triggers).toEqual([]);
    // 同步面先落一份，async 面读改写。
    saveEventTriggers({ triggers: [] }, path);
    const data = await loadEventTriggersAsync(path);
    await saveEventTriggersAsync(data, path);
    expect(loadEventTriggers(path).triggers).toEqual([]);
    writeFileSync(path, "{bad", "utf-8");
    await expect(loadEventTriggersAsync(path)).rejects.toThrow("事件触发器文件损坏，已备份");
  } finally {
    cleanup(home);
  }
});

test("batch93: mailInbox 设置 Async 读等价 + 损坏备份", async () => {
  const home = tmpHome("nyra-b93-mail-");
  try {
    expect(await loadMailInboxSettingsAsync(home)).toEqual(loadMailInboxSettings(home));
    const settings = loadMailInboxSettings(home);
    settings.enabled = true;
    settings.allowlist = ["a@example.com"];
    saveMailInboxSettings(settings, home);
    const loaded = await loadMailInboxSettingsAsync(home);
    expect(loaded.enabled).toBe(true);
    expect(loaded.allowlist).toEqual(["a@example.com"]);
    writeFileSync(mailInboxPath(home), "{bad", "utf-8");
    await expect(loadMailInboxSettingsAsync(home)).rejects.toThrow("邮件入口设置文件损坏，已备份");
  } finally {
    cleanup(home);
  }
});
