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
//    handleHeartbeatAsync / readSkillBodyAsync 已备。同步版仅兼容
//    并登记 @deprecated：cli /context、gateway sessionView、cli
//    守护轮询与 heartbeat 子命令、tools/workflow 的 read_skill
//    仍同步调用（不在本批清单，改签名破其 tsc/契约）；其中
//    contextUsage 与 readSkillBody 的渲染不开 execute，同步版不
//    执行内联命令。守卫锁：生产路径走 async、同步调用只剩兼容层。
import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "../../src/agent.ts";
import {
  addCheckScript, addHeartbeatMonitor, handleHeartbeatAsync,
  runDueHeartbeatsAsync, runHeartbeat, runHeartbeatAsync,
} from "../../src/heartbeat.ts";
import { parseSkillText, readSkillBody, readSkillBodyAsync } from "../../src/skills.ts";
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
  // 同步渲染只剩 buildSystemPrompt 一个 @deprecated 兼容包装
  // （第 81 批同步 contextUsage 退役删除，计数 2→1）。
  expect(count(agent, /\brenderSkillsWithinBudget\(/g)).toBe(1);
  expect(count(agent, /\brenderSkill\(/g)).toBe(0);
  expect(count(agent, /@deprecated 第 79 批/g)).toBeGreaterThanOrEqual(1);

  const heartbeat = read("src/heartbeat.ts");
  expect(heartbeat).toContain("await runCheckScriptAsync(");
  expect(heartbeat).toContain("export async function runHeartbeatAsync(");
  expect(heartbeat).toContain("export async function runDueHeartbeatsAsync(");
  expect(heartbeat).toContain("export async function handleHeartbeatAsync(");
  // 同步执行只剩兼容层两处（runHeartbeat / handleHeartbeat 的
  // check-script run），cli 切 Async 版后退役。
  expect(count(heartbeat, /\brunCheckScript\(/g)).toBe(2);
  expect(count(heartbeat, /@deprecated 第 79 批/g)).toBeGreaterThanOrEqual(3);

  const skills = read("src/skills.ts");
  expect(skills).toContain("export async function readSkillBodyAsync(");
  expect(count(skills, /@deprecated/g)).toBeGreaterThanOrEqual(4);
  const check = read("src/checkScript.ts");
  expect(check).toContain("@deprecated 第 79 批：同步版仅兼容，新代码用 runCheckScriptAsync");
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

test("buildSystemPromptAsync/contextUsageAsync 与同步版逐字等价（含内联命令真执行）", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b79-home-"));
  const workdir = mkdtempSync(join(tmpdir(), "nyra-b79-wd-"));
  try {
    mkdirSync(join(home, "skills"), { recursive: true });
    writeFileSync(join(home, "skills", "pr-summary.md"),
      "---\nname: pr-summary\ndescription: 汇总 PR 改动\nkeywords: pr, summary\n---\n分支: !`echo feature-branch`\n请汇总。\n");
    const agent = new Agent(new FakeProvider() as never, { workdir, home, mode: "full" });
    const syncPrompt = agent.buildSystemPrompt("pr summary 汇总");
    const asyncPrompt = await agent.buildSystemPromptAsync("pr summary 汇总");
    expect(syncPrompt).toContain("feature-branch");
    expect(asyncPrompt).toBe(syncPrompt);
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

test("readSkillBodyAsync 与同步版等价（默认不开 execute）", async () => {
  const skill = parseSkillText(
    "---\nname: demo\ndescription: 演示\n---\n分支 !`echo feature-branch`",
    "/r/demo.md",
  );
  expect(await readSkillBodyAsync([skill], "demo")).toBe(readSkillBody([skill], "demo"));
  expect(await readSkillBodyAsync([skill], "不存在")).toBeNull();
});

function heartbeatHome(): string {
  const home = mkdtempSync(join(tmpdir(), "nyra-b79-hb-"));
  addHeartbeatMonitor(home, { agent: "nyra", checks: [] });
  addCheckScript(home, "nyra", { name: "版本", command: "git --version" });
  addCheckScript(home, "nyra", { name: "磁盘", command: "df -h /tmp" });
  return home;
}

test("runHeartbeatAsync 与同步版判定等价且脚本逐条顺序执行", async () => {
  const syncHome = heartbeatHome();
  const asyncHome = heartbeatHome();
  try {
    const hit = (): SpawnResult => ({ status: 0, stdout: "disk 92%\n", stderr: "" });
    const sync = runHeartbeat(syncHome, "nyra", { force: true, spawnFn: hit });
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

test("handleHeartbeatAsync：check-script run 走 async、其余委托同步版", async () => {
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
