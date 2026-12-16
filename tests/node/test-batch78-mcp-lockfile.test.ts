// tests/node/test-batch78-mcp-lockfile.test.ts — 第 78 批子任务 D。
// MCP 预置传递依赖锁定：顶层钉版（第 67 批）之外，npx --before /
// uvx --exclude-newer 冻结解析截止日，传递依赖不再随日子漂移；
// 本文件守卫每个 stdio 预置都带同一截止日的冻结标志、标志在包参数
// 之前、resolvePreset 原样透传。skills/checkScript 同步契约收尾：
// 生产切换点在 agent.ts/heartbeat.ts（本批清单外），这里钉住 async
// 变体与同步版输出等价，切换时只需换调用点、不改语义。
import { test, expect } from "bun:test";
import {
  MCP_PRESETS, MCP_PRESET_RESOLUTION_CUTOFF, resolvePreset,
} from "../../src/mcpPresets.ts";
import {
  expandInlineCommands, expandInlineCommandsAsync,
  renderSkill, renderSkillAsync,
  renderSkillsWithinBudget, renderSkillsWithinBudgetAsync,
  parseSkillText,
} from "../../src/skills.ts";
import {
  runCheckScript, runCheckScriptAsync, validateCheckScriptDef,
  type SpawnResult,
} from "../../src/checkScript.ts";

test("Batch78McpLockfile.test_every_stdio_preset_freezes_transitive_resolution", () => {
  expect(MCP_PRESET_RESOLUTION_CUTOFF).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  let stdio = 0;
  for (const [name, preset] of Object.entries(MCP_PRESETS)) {
    if (preset.transport === "http") {
      // http 预置无本地包、无传递依赖，不带冻结标志。
      expect(preset.args.join(" ")).not.toContain("before=");
      expect(preset.args.join(" ")).not.toContain("exclude-newer");
      continue;
    }
    stdio += 1;
    const flag = preset.command === "npx"
      ? `--before=${MCP_PRESET_RESOLUTION_CUTOFF}`
      : `--exclude-newer=${MCP_PRESET_RESOLUTION_CUTOFF}`;
    expect(preset.args, `${name} 缺传递依赖冻结标志`).toContain(flag);
    // 冻结标志必须排在包参数之前，否则会被当成传给服务器的参数。
    const pkgIdx = preset.args.findIndex(
      (a) => !a.startsWith("-") && a !== "mcp==1.30.0",
    );
    expect(preset.args.indexOf(flag), `${name} 冻结标志不在包参数之前`)
      .toBeLessThan(pkgIdx);
    // 全预置同一截止日：不许某一个悄悄用别的日期漂移。
    for (const a of preset.args) {
      const m = a.match(/^--(?:before|exclude-newer)=(.+)$/);
      if (m) expect(m[1]).toBe(MCP_PRESET_RESOLUTION_CUTOFF);
    }
  }
  expect(stdio).toBe(10);
});

test("Batch78McpLockfile.test_resolve_preset_passes_freeze_flag_through", () => {
  const [memory] = resolvePreset("memory", {}, {});
  expect((memory as { args: string[] }).args).toEqual([
    "-y", `--before=${MCP_PRESET_RESOLUTION_CUTOFF}`,
    "@modelcontextprotocol/server-memory@2.2.3",
  ]);
  const [fetchPreset] = resolvePreset("fetch", {}, {});
  expect((fetchPreset as { args: string[] }).args).toEqual([
    `--exclude-newer=${MCP_PRESET_RESOLUTION_CUTOFF}`,
    "mcp-server-fetch@2026.12.11",
  ]);
  // requires_args 的路径仍追加在最后，冻结标志位置不变。
  const [fs] = resolvePreset("filesystem", { filesystem: ["/tmp/docs"] }, {});
  const fsArgs = (fs as { args: string[] }).args;
  expect(fsArgs[1]).toBe(`--before=${MCP_PRESET_RESOLUTION_CUTOFF}`);
  expect(fsArgs[fsArgs.length - 1]).toBe("/tmp/docs");
});

test("Batch78SyncContract.test_skills_async_matches_sync_output", async () => {
  const trusted = { execute: true, trustedRoots: ["/r"] };
  const failCmd = process.platform === "win32"
    ? "echo oops 1>&2 & exit 3" : "echo oops >&2; exit 3";
  const cases: [string, object, string][] = [
    ["分支 !`echo feature-branch` 完", trusted, "/r/s.md"],
    ["!`echo hi`", trusted, "/repo/s.md"],
    ["!`echo hi`", { trustedRoots: ["/r"] }, "/r/s.md"],
    ["!`sudo echo hi`", trusted, "/r/s.md"],
    ["!`" + failCmd + "`", trusted, "/r/s.md"],
    ["没有内联命令", trusted, "/r/s.md"],
    ["!`echo a` 与 !`echo b`", trusted, "/r/s.md"],
  ];
  for (const [text, opts, path] of cases) {
    const sync = expandInlineCommands(text, "x", opts, path);
    const asyncOut = await expandInlineCommandsAsync(text, "x", opts, path);
    expect(asyncOut).toBe(sync);
  }
  const skill = parseSkillText(
    "---\nname: demo\ndescription: 演示\n---\n分支 !`echo feature-branch`",
    "/r/demo.md",
  );
  expect(await renderSkillAsync(skill, trusted)).toBe(renderSkill(skill, trusted));
  const syncBudget = renderSkillsWithinBudget([skill], trusted, 100000);
  const asyncBudget = await renderSkillsWithinBudgetAsync([skill], trusted, 100000);
  expect(asyncBudget).toEqual(syncBudget);
}, 60000);

test("Batch78SyncContract.test_check_script_async_matches_sync_judgement", async () => {
  const def = validateCheckScriptDef({ name: "巡检", command: "git --version" });
  const results: SpawnResult[] = [
    { status: 0, stdout: "git version 2.0\n", stderr: "" },
    { status: 0, stdout: "", stderr: "" },
    { status: 2, stdout: "", stderr: "boom" },
    { status: null, stdout: "partial", stderr: "", error: { code: "ETIMEDOUT", message: "t" } },
    { status: null, stdout: "", stderr: "", error: { code: "ENOENT", message: "no" } },
  ];
  for (const r of results) {
    const sync = runCheckScript(def, { spawnFn: () => r });
    const asyncOut = await runCheckScriptAsync(def, { spawnFn: async () => r });
    expect({ ...asyncOut, durationMs: 0 }).toEqual({ ...sync, durationMs: 0 });
  }
  // exit-zero-is-hit 模式两版同判。
  const def2 = validateCheckScriptDef({
    name: "巡检2", command: "git --version", mode: "exit-zero-is-hit",
  });
  for (const status of [0, 1, 3]) {
    const r: SpawnResult = { status, stdout: "", stderr: "" };
    const sync = runCheckScript(def2, { spawnFn: () => r });
    const asyncOut = await runCheckScriptAsync(def2, { spawnFn: () => r });
    expect(asyncOut.outcome).toBe(sync.outcome);
  }
  // 命令被改过：两版都 fail-closed 拒绝，不执行。
  const tampered = { ...def, command: "git status" };
  let ran = false;
  const sync = runCheckScript(tampered, { spawnFn: () => { ran = true; return results[0]!; } });
  const asyncOut = await runCheckScriptAsync(tampered, { spawnFn: () => { ran = true; return results[0]!; } });
  expect(sync.outcome).toBe("failed");
  expect(asyncOut.outcome).toBe("failed");
  expect(ran).toBe(false);
});
