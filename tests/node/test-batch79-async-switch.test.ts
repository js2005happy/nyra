// tests/node/test-batch79-async-switch.test.ts — 第 79 批子任务 C 守卫。
//
// 1) noPropertyAccessFromIndexSignature：src/agent.ts 实测 96 处
//    TS4111（基底 ed2cda9，tsc --noPropertyAccessFromIndexSignature
//    全仓 3384 处中 agent.ts 占 96），按诊断位置机械改括号形态
//    （含可选链 ?.[ "x" ] 9 处）；改前/改后双侧归一化
//    （["x"] → .x、?.["x"] → ?.x）逐字相等，零语义。选项不进
//    tsconfig（全仓未清）。守卫锁括号形态计数下限：回潮成点访问
//    计数即跌破变红（同第 78 批 A 构造，不跑 tsc）。
// 2) skills/checkScript 生产 async 切换（第 78 批登记）：agent 主
//    循环 buildSystemPromptAsync、路径触发 renderSkillAsync 已切；
//    contextUsageAsync / runHeartbeatAsync / runDueHeartbeatsAsync /
//    handleHeartbeatAsync / readSkillBodyAsync 已备。同步版当时
//    仅兼容并登记 @deprecated；第 82/83 批已全部退役删除
//    （skills 五件 82 批、heartbeat/checkScript 四件 83 批）。
//    守卫锁：生产路径走 async、同步调用清零。
import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "../../src/agent.ts";
import {
  addCheckScript, addHeartbeatMonitor, handleHeartbeatAsync,
  runDueHeartbeatsAsync, runHeartbeatAsync,
} from "../../src/heartbeat.ts";
import { parseSkillText, readSkillBodyAsync } from "../../src/skills.ts";
import type { SpawnResult } from "../../src/checkScript.ts";

const root = join(import.meta.dir, "..", "..");
const read = (f: string) => readFileSync(join(root, f), "utf8");
const count = (src: string, re: RegExp) => src.match(re)?.length ?? 0;

test("agent.ts 索引签名访问全走括号（第 79 批 96 处清零）", () => {
  const src = read("src/agent.ts");
  // 改后实测：全部 ["标识符"] 111（改前 15，+96 与改处数吻合）、
  // 标识符接收者形态 89（其余接收者以 ) / ] 结尾）。
  expect(count(src, /\["[A-Za-z_$][A-Za-z0-9_$]*"\]/g)).toBeGreaterThanOrEqual(111);
  expect(count(src, /\b[A-Za-z_$][A-Za-z0-9_$]*(?:\?\.)?\["[A-Za-z_$][A-Za-z0-9_$]*"\]/g))
    .toBeGreaterThanOrEqual(89);
  // 锚点：点形态在全文件已绝迹的属性。
  expect(src).toContain('env["NYRA_HOME"]');
  expect(src).not.toMatch(/\.NYRA_HOME\b/);
  expect(src).toContain('?.["content"]');
});

test("生产路径走 async、同步版仅兼容（第 79 批切换守卫）", () => {
  const agent = read("src/agent.ts");
  // 主循环与路径触发已切 async。
  expect(agent).toContain("await this.buildSystemPromptAsync(task, [], this.deferredNote)");
  expect(agent).toContain("await renderSkillAsync(s, renderOpts)");
  expect(agent).toContain("async contextUsageAsync(");
  // 第 82 批：同步渲染兼容包装已全部退役删除（buildSystemPrompt
  // 与 skills 同步版），agent 内同步调用清零。
  expect(count(agent, /\brenderSkillsWithinBudget\(/g)).toBe(0);
  expect(count(agent, /\brenderSkill\(/g)).toBe(0);
  expect(count(agent, /\.buildSystemPrompt\(/g)).toBe(0);

  const heartbeat = read("src/heartbeat.ts");
  expect(heartbeat).toContain("await runCheckScriptAsync(");
  expect(heartbeat).toContain("export async function runHeartbeatAsync(");
  expect(heartbeat).toContain("export async function runDueHeartbeatsAsync(");
  expect(heartbeat).toContain("export async function handleHeartbeatAsync(");
  // 第 83 批：heartbeat/checkScript 同步版已退役，同步调用清零；
  // 第 91 批 runChecks 同步兼容定义标 @deprecated 登记保留（1 处）。
  expect(count(heartbeat, /\brunCheckScript\(/g)).toBe(0);
  expect(count(heartbeat, /\brunHeartbeat\(/g)).toBe(0);
  expect(count(heartbeat, /@deprecated/g)).toBe(2); // 91批 runChecks + 100批 remindDueCommitments

  const skills = read("src/skills.ts");
  expect(skills).toContain("export async function readSkillBodyAsync(");
  // 第 82 批：skills 同步渲染五件 @deprecated 兼容定义已退役清零；
  // 现存 3 处均为后批新登记的同步兼容面（渲染五件不在其中）。
  expect(count(skills, /@deprecated/g)).toBe(3); // 97批 saveSkillFile + 98批 parseSkillFile/loadSkills
  const check = read("src/checkScript.ts");
  expect(check).toContain("export async function runCheckScriptAsync(");
  expect(count(check, /@deprecated/g)).toBe(0);
  expect(count(check, /\bspawnSync\(/g)).toBe(0);
});

class FakeProvider {
  name = "fake"; model = "fake-1"; baseUrl = "https://fake.invalid";
  hasCredentials() { return true; }
  redact(t: string) { return t; }
  async listModels() { return ["fake-1"]; }
  async chat(): Promise<Record<string, unknown>> {
    return { choices: [{ message: { content: "ok", tool_calls: [] } }] };
  }
}

test("buildSystemPromptAsync/contextUsageAsync 输出契约（含内联命令真执行）", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b79-home-"));
  const workdir = mkdtempSync(join(tmpdir(), "nyra-b79-wd-"));
  try {
    mkdirSync(join(home, "skills"), { recursive: true });
    writeFileSync(join(home, "skills", "pr-summary.md"),
      "---\nname: pr-summary\ndescription: 汇总 PR 改动\nkeywords: pr, summary\n---\n分支: !`echo feature-branch`\n请汇总。\n");
    const agent = new Agent(new FakeProvider() as never, { workdir, home, mode: "full" });
    const asyncPrompt = await agent.buildSystemPromptAsync("pr summary 汇总");
    expect(asyncPrompt).toContain("feature-branch");
    // 第 82 批同步版退役：两次 async 构建逐字一致（确定性不变）。
    expect(await agent.buildSystemPromptAsync("pr summary 汇总")).toBe(asyncPrompt);
    // 第 81 批：同步 contextUsage 已退役，async 版断言四部分求和
    // 与技能全文占用（内联命令只读统计不开 execute，不含执行输出）。
    const asyncUsage = await agent.contextUsageAsync("pr summary 汇总");
    expect(asyncUsage.totalChars).toBe(
      asyncUsage.system + asyncUsage.skills + asyncUsage.history + asyncUsage.toolResults,
    );
    expect(asyncUsage.skills).toBeGreaterThan(0);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(workdir, { recursive: true, force: true });
  }
}, 60000);

test("readSkillBodyAsync 输出契约（默认不开 execute）", async () => {
  const skill = parseSkillText(
    "---\nname: demo\ndescription: 演示\n---\n分支 !`echo feature-branch`",
    "/r/demo.md",
  );
  const body = await readSkillBodyAsync([skill], "demo");
  expect(body).toContain("## Skill: demo");
  expect(body).toContain("未执行：echo feature-branch");
  expect(await readSkillBodyAsync([skill], "不存在")).toBeNull();
});

function heartbeatHome(): string {
  const home = mkdtempSync(join(tmpdir(), "nyra-b79-hb-"));
  addHeartbeatMonitor(home, { agent: "nyra", checks: [] });
  addCheckScript(home, "nyra", { name: "版本", command: "git --version" });
  addCheckScript(home, "nyra", { name: "磁盘", command: "df -h /tmp" });
  return home;
}

test("runHeartbeatAsync 判定与脚本逐条顺序执行", async () => {
  const syncHome = heartbeatHome();
  const asyncHome = heartbeatHome();
  try {
    const hit = (): SpawnResult => ({ status: 0, stdout: "disk 92%\n", stderr: "" });
    const sync = await runHeartbeatAsync(syncHome, "nyra", { force: true, spawnFn: hit });
    const order: string[] = [];
    const asyncHit = async (argv: string[]): Promise<SpawnResult> => {
      // 第一支故意慢：顺序执行下完成序仍是定义序，并行则会反。
      await new Promise((r) => setTimeout(r, argv[0] === "git" ? 30 : 0));
      order.push(argv[0]!);
      return hit();
    };
    const asyncOut = await runHeartbeatAsync(asyncHome, "nyra", { force: true, spawnFn: asyncHit });
    expect(order).toEqual(["git", "df"]);
    expect(asyncOut.findings).toEqual(sync.findings);
    expect(asyncOut.fresh).toBe(sync.fresh);
    expect(asyncOut.quiet).toBe(sync.quiet);
    // runDueHeartbeatsAsync：未到间隔全跳过、返回空（同同步口径）。
    expect(await runDueHeartbeatsAsync(asyncHome)).toEqual([]);
  } finally {
    rmSync(syncHome, { recursive: true, force: true });
    rmSync(asyncHome, { recursive: true, force: true });
  }
}, 60000);

test("handleHeartbeatAsync：check-script run 与其余子命令", async () => {
  const home = heartbeatHome();
  try {
    expect(await handleHeartbeatAsync(["check-script", "run", "--agent", "nyra", "--name", "版本"], home)).toBe(0);
    expect(await handleHeartbeatAsync(["check-script", "run", "--agent", "nyra", "--name", "没有"], home)).toBe(1);
    expect(await handleHeartbeatAsync(["list"], home)).toBe(0);
    expect(await handleHeartbeatAsync(["run", "--agent", "nyra", "--force"], home)).toBe(0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 60000);
