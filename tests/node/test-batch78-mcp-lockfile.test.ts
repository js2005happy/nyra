// tests/node/test-batch78-mcp-lockfile.test.ts — 第 78 批子任务 D。
// MCP 预置传递依赖锁定：顶层钉版（第 67 批）之外，npx --before /
// uvx --exclude-newer 冻结解析截止日，传递依赖不再随日子漂移；
// 本文件守卫每个 stdio 预置都带同一截止日的冻结标志、标志在包参数
// 之前、resolvePreset 原样透传。skills/checkScript 同步契约收尾（skills
// 同步版第 82 批退役，本文件等价断言改 async 期望值）：
// checkScript 同步版第 83 批退役，这里钉住 async 版判定
// 期望值（原同步版等价口径逐项保留），不改语义。
import { test, expect } from "bun:test";
import {
  MCP_PRESETS, MCP_PRESET_RESOLUTION_CUTOFF, resolvePreset,
} from "../../src/mcpPresets.ts";
import {
  expandInlineCommandsAsync,
  renderSkillAsync,
  renderSkillsWithinBudgetAsync,
  parseSkillText,
} from "../../src/skills.ts";
import {
  runCheckScriptAsync, validateCheckScriptDef,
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

test("Batch78SyncContract.test_skills_async_output_contract", async () => {
  const trusted = { execute: true, trustedRoots: ["/r"] };
  const failCmd = process.platform === "win32"
    ? "echo oops 1>&2 & exit 3" : "echo oops >&2; exit 3";
  // 第 82 批同步版退役：原同步/async 等价断言改 async 期望值
  // （期望文案即退役前两版共同输出，逐字不变）。
  const cases: [string, object, string, string][] = [
    ["分支 !`echo feature-branch` 完", trusted, "/r/s.md", "分支 feature-branch 完"],
    ["!`echo hi`", trusted, "/repo/s.md",
      "（未执行：echo hi —— 项目/插件/市场技能默认不自动执行内联命令；机主审过后把它放到 ~/.nyra/skills 下，或设 NYRA_ALLOW_UNTRUSTED_SKILL_COMMANDS=1）"],
    ["!`echo hi`", { trustedRoots: ["/r"] }, "/r/s.md",
      "（未执行：echo hi —— 计划模式或未开启技能命令执行）"],
    ["没有内联命令", trusted, "/r/s.md", "没有内联命令"],
    ["!`echo a` 与 !`echo b`", trusted, "/r/s.md", "a 与 b"],
  ];
  for (const [text, opts, path, expected] of cases) {
    expect(await expandInlineCommandsAsync(text, "x", opts, path)).toBe(expected);
  }
  expect(await expandInlineCommandsAsync("!`sudo echo hi`", "x", trusted, "/r/s.md"))
    .toContain("已拒绝执行：sudo echo hi");
  const failed = await expandInlineCommandsAsync("!`" + failCmd + "`", "x", trusted, "/r/s.md");
  expect(failed).toContain("命令失败：");
  expect(failed).toContain("oops");
  const skill = parseSkillText(
    "---\nname: demo\ndescription: 演示\n---\n分支 !`echo feature-branch`",
    "/r/demo.md",
  );
  const rendered = await renderSkillAsync(skill, trusted);
  expect(rendered).toContain("## Skill: demo");
  expect(rendered).toContain("分支 feature-branch");
  const asyncBudget = await renderSkillsWithinBudgetAsync([skill], trusted, 100000);
  expect(asyncBudget.text).toBe(rendered);
  expect(asyncBudget.usedChars).toBe(rendered.length);
  expect(asyncBudget.omittedNames).toEqual([]);
}, 60000);

test("Batch78SyncContract.test_check_script_async_judgement", async () => {
  const def = validateCheckScriptDef({ name: "巡检", command: "git --version" });
  const results: SpawnResult[] = [
    { status: 0, stdout: "git version 2.0\n", stderr: "" },
    { status: 0, stdout: "", stderr: "" },
    { status: 2, stdout: "", stderr: "boom" },
    { status: null, stdout: "partial", stderr: "", error: { code: "ETIMEDOUT", message: "t" } },
    { status: null, stdout: "", stderr: "", error: { code: "ENOENT", message: "no" } },
  ];
  const expected: Array<{ outcome: string; exitCode: number | null }> = [
    { outcome: "hit", exitCode: 0 },
    { outcome: "quiet", exitCode: 0 },
    { outcome: "failed", exitCode: 2 },
    { outcome: "failed", exitCode: null },
    { outcome: "failed", exitCode: null },
  ];
  for (let i = 0; i < results.length; i++) {
    const r = results[i]!;
    const asyncOut = await runCheckScriptAsync(def, { spawnFn: async () => r });
    expect(asyncOut.outcome).toBe(expected[i]!.outcome);
    expect(asyncOut.exitCode).toBe(expected[i]!.exitCode);
    expect(asyncOut.stdout).toBe(r.stdout);
  }
  // exit-zero-is-hit 模式判定。
  const def2 = validateCheckScriptDef({
    name: "巡检2", command: "git --version", mode: "exit-zero-is-hit",
  });
  const expected2 = ["hit", "quiet", "failed"];
  for (let i = 0; i < 3; i++) {
    const r: SpawnResult = { status: [0, 1, 3][i]!, stdout: "", stderr: "" };
    const asyncOut = await runCheckScriptAsync(def2, { spawnFn: () => r });
    expect(asyncOut.outcome).toBe(expected2[i]);
  }
  // 命令被改过：fail-closed 拒绝，不执行。
  const tampered = { ...def, command: "git status" };
  let ran = false;
  const asyncOut = await runCheckScriptAsync(tampered, { spawnFn: () => { ran = true; return results[0]!; } });
  expect(asyncOut.outcome).toBe("failed");
  expect(ran).toBe(false);
});
