// tests/node/test-batch98-saveconfig-async.test.ts — 第 98 批子任务 D 守卫。
//
// saveConfig 同步调用方逐批切 saveConfigAsync（97 批已建双生）：
// async 上下文内 36 处已切（await saveConfigAsync，含 peerCard 闭包与
// watch.writeWatchSettings 一并 async 化）；同步契约钉死的 5 处登记
// 保留（各处注释「第 98 批登记残余」），待其 handler/method 切
// async 后再切。本守卫钉死：同步调用方清单（白名单+计数）、已切
// 文件的 await 计数、残余登记注释与同步签名；新增同步调用方或
// 残余被切掉未更新清单都会红，逼着同步更新登记。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { loadConfig } from "../../src/config.ts";
import { handleModels } from "../../src/modelsCli.ts";
import { handleMode } from "../../src/modeCli.ts";
import { handleWatch } from "../../src/watch.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");

function srcFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...srcFiles(p));
    else if (e.name.endsWith(".ts")) out.push(p);
  }
  return out;
}

/** 逐行数调用（跳过注释行与 config.ts 里的定义行）。 */
function countCalls(text: string, re: RegExp): number {
  let n = 0;
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (t.startsWith("//") || t.startsWith("*")) continue;
    if (t.startsWith("export function saveConfig(")) continue;
    if (t.startsWith("export async function saveConfigAsync(")) continue;
    n += line.match(re)?.length ?? 0;
  }
  return n;
}

// 同步契约钉死残余白名单：文件 -> 同步 saveConfig( 调用数（共 5 处）。
const SYNC_WHITELIST: Record<string, number> = {
  "src/budgetCli.ts": 1, // budgetMain(...): number
  "src/configCli.ts": 1, // handleConfig(...): number
  "src/gateway.ts": 1, // Gateway.applySettings(...): Record
  "src/modeCli.ts": 1, // handleMode(...): number
  "src/reconciler.ts": 1, // writeSettings <- handleReconciler(...): number
};

// 已切 async：文件 -> await saveConfigAsync( 调用数（98 批 36 处 +
// 97 批 dreamCli 2 处 + 114 批 configCli/modeCli 双生 2 处 +
// 115 批 budgetCli/reconciler/gateway 双生 3 处 = 43）。
const ASYNC_PINNED: Record<string, number> = {
  "src/cli.ts": 17,
  "src/budgetCli.ts": 1,
  "src/configCli.ts": 1,
  "src/gateway.ts": 1,
  "src/modeCli.ts": 1,
  "src/reconciler.ts": 1,
  "src/cloudCli.ts": 1,
  "src/dreamCli.ts": 2,
  "src/livekitVoice.ts": 1,
  "src/mcp.ts": 2,
  "src/mediaIngest.ts": 1,
  "src/modelsCli.ts": 2,
  "src/peer.ts": 1,
  "src/peerCard.ts": 1,
  "src/stepCheckpointCli.ts": 1,
  "src/verifier.ts": 5,
  "src/voice.ts": 2,
  "src/watch.ts": 1,
  "src/wizard.ts": 1,
};

test("batch98: 同步 saveConfig 调用方只剩白名单 5 处（清单钉数）", () => {
  const found: Record<string, number> = {};
  for (const file of srcFiles(join(root, "src"))) {
    const n = countCalls(readFileSync(file, "utf-8"), /\bsaveConfig\s*\(/g);
    if (n > 0) found[relative(root, file).replaceAll("\\", "/")] = n;
  }
  expect(found).toEqual(SYNC_WHITELIST);
  expect(Object.values(found).reduce((a, b) => a + b, 0)).toBe(5);
});

test("batch98: async 上下文调用方已切 await saveConfigAsync（计数钉死）", () => {
  const found: Record<string, number> = {};
  for (const file of srcFiles(join(root, "src"))) {
    const n = countCalls(readFileSync(file, "utf-8"), /\bawait saveConfigAsync\s*\(/g);
    if (n > 0) found[relative(root, file).replaceAll("\\", "/")] = n;
  }
  expect(found).toEqual(ASYNC_PINNED);
  expect(Object.values(found).reduce((a, b) => a + b, 0)).toBe(43);
  // 已切文件不得再 import 同步版（五处同步双生保留兼容、仍 import
  // 同步版，114/115 批登记除外）。
  for (const f of Object.keys(ASYNC_PINNED)) {
    if (["src/budgetCli.ts","src/configCli.ts","src/gateway.ts","src/modeCli.ts","src/reconciler.ts"].includes(f)) continue;
    expect(readSrc(f)).not.toMatch(/\bsaveConfig\b(?!Async)/);
  }
});

test("batch98: 残余 5 处均有登记注释且同步签名未动", () => {
  for (const f of Object.keys(SYNC_WHITELIST)) {
    expect(readSrc(f)).toContain("第 98 批登记残余");
  }
  expect(readSrc("src/budgetCli.ts")).toContain("export function budgetMain(args: string[], home: string): number {");
  expect(readSrc("src/configCli.ts")).toContain("export function handleConfig(argv: string[], home: string): number {");
  expect(readSrc("src/modeCli.ts")).toContain("export function handleMode(argv: string[], home: string): number {");
  expect(readSrc("src/reconciler.ts")).toContain("export function handleReconciler(argv: string[], home: string): number {");
  expect(readSrc("src/gateway.ts")).toContain("applySettings(body: Record<string, unknown>): Record<string, unknown> {");
  // peerCard 闭包 / watch helper 已随调用方 async 化。
  expect(readSrc("src/peerCard.ts")).toContain("const writePeerCardSection = async (");
  expect(readSrc("src/watch.ts")).toContain("async function writeWatchSettings(");
  expect(readSrc("src/watch.ts")).toContain("const next = await writeWatchSettings(resolvedHome, patch);");
});

test("batch98: 已切 handler 实写落盘（models preset / watch config）", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b98-"));
  try {
    expect(await handleModels(["preset", "fast"], home)).toBe(0);
    expect(loadConfig(home)["model_preset"]).toBe("fast");
    expect(await handleWatch(["config", "--auto", "on"], home)).toBe(0);
    const watch = loadConfig(home)["watch"] as Record<string, unknown>;
    expect(watch["enabled"]).toBe(true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("batch98: 残余同步 handler 行为不变（mode 同步写）", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b98-"));
  try {
    expect(handleMode(["autonomous"], home)).toBe(0);
    expect(loadConfig(home)["mode"]).toBe("full");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
