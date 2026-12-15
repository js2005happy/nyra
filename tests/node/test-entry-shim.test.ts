// tests/node/test-entry-shim.test.ts — 第 28 批独立入口 shim 守卫与冒烟。
// 快路径（--help/--version/未知选项/--lang 非法）输出与原入口 cli.ts 逐字
// 一致，且 shim/cliArgs 不许静态拉入 cli.ts 本体与 agent/tools 核心。
import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = join(import.meta.dir, "../..");

function run(entry: string, args: string[], home: string) {
  const r = spawnSync(process.execPath, ["run", join(ROOT, entry), ...args], {
    encoding: "utf-8",
    env: { ...process.env, HOME: home, NYRA_HOME: join(home, ".nyra") },
    timeout: 30000,
  });
  return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", status: r.status };
}

test("EntryShim.test_fast_path_output_matches_cli", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-entry-"));
  for (const args of [
    ["--help"], ["--version"], ["-h"], ["-V"],
    ["--lang", "en", "--help"], ["--lang", "xx", "--help"],
    ["--bogus"], ["--help", "--bogus"], ["a", "b", "--help"],
    ["--version", "--help"],
  ]) {
    const fast = run("src/entry.ts", args, home);
    const slow = run("src/cli.ts", args, home);
    expect(fast.stdout).toBe(slow.stdout);
    expect(fast.stderr).toBe(slow.stderr);
    expect(fast.status).toBe(slow.status);
  }
}, 30000);

test("EntryShim.test_migration_and_lang_before_help", () => {
  // 旧家目录带 language=en：--help 前先迁移，英文帮助且旧目录被清掉。
  const home = mkdtempSync(join(tmpdir(), "nyra-entry-mig-"));
  mkdirSync(join(home, ".angel"), { recursive: true });
  writeFileSync(join(home, ".angel", "config.json"), JSON.stringify({ language: "en" }));
  const r = spawnSync(process.execPath, ["run", join(ROOT, "src/entry.ts"), "--help"], {
    encoding: "utf-8",
    env: { ...process.env, HOME: home },
    timeout: 30000,
  });
  expect(r.status).toBe(0);
  expect(r.stdout).toContain("(Node runtime)");
  expect(existsSync(join(home, ".nyra"))).toBe(true);
  expect(existsSync(join(home, ".angel"))).toBe(false);
}, 30000);

test("EntryShim.test_shim_stays_light", () => {
  const entry = readFileSync(join(ROOT, "src/entry.ts"), "utf-8");
  // 原入口只能动态 import，快路径不解析 cli.ts 本体与核心模块。
  expect(entry).toContain('await import("./cli.ts")');
  for (const mod of ["cli", "agent", "tools", "providers", "runs"]) {
    expect(entry).not.toContain(`from "./${mod}.ts"`);
  }
  // 旧名提示与迁移前奏在 shim 里（与 main 同序，慢路径由 main 自己跑）。
  expect(entry).toContain("isAngelAlias(process.argv[1]");
  expect(entry).toContain("ensureNyraHome()");
  const cliArgs = readFileSync(join(ROOT, "src/cliArgs.ts"), "utf-8");
  const imports = [...cliArgs.matchAll(/^import .* from "(.+)";$/gm)].map((m) => m[1]);
  expect(imports.sort()).toEqual(["./i18n.ts", "./subcommands.ts", "./version.ts"]);
  // 第 60 批：快路径传递依赖守卫——config 不再 import sandbox
  // （SANDBOX_BACKENDS 挪 configSecurity 叶模块），entry 不 import config。
  const config = readFileSync(join(ROOT, "src/config.ts"), "utf-8");
  expect(config).not.toContain('from "./sandbox.ts"');
  expect(entry).not.toContain('from "./config.ts"');
});
