// tests/node/test-batch82-sync-retire-2.test.ts — 第 82 批子任务 C 守卫。
//
// 同步版退役评估（第 81 批登记残余）：逐个核查生产调用方——
// readSkillBody（tools/workflow 已切 async，生产无调用）、
// buildSystemPrompt（主循环/contextUsageAsync 已切 async，生产
// 无调用）、renderSkillsWithinBudget（只剩同步 buildSystemPrompt
// 一处互调）、renderSkill（只剩同步预算版/readSkillBody 两处
// 互调）、expandInlineCommands（只剩同步 renderSkill 一处互调）。
// 五件 async 双生均齐备、无包导出/动态引用、desktop 无引用，
// 故全部删除、测试迁 async，文案/顺序/预算口径不变。
// heartbeat/checkScript 同步版不在本批范围（第 83 批已退役
// 删除，守卫见 test-batch83-sync-retire-3）。
// 守卫锁：全 src（递归）禁止新同步调用、同步版运行时不存在、
// async 版行为（占位不执行/预算/确定性）不变。
import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "../../src/agent.ts";
import * as skills from "../../src/skills.ts";

const root = join(import.meta.dir, "..", "..");
const read = (f: string) => readFileSync(join(root, f), "utf8");
const count = (src: string, re: RegExp) => src.match(re)?.length ?? 0;

function srcFiles(dir = "src"): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...srcFiles(rel));
    else if (entry.name.endsWith(".ts")) out.push(rel);
  }
  return out;
}

class FakeProvider {
  name = "fake"; model = "fake-1"; baseUrl = "https://fake.invalid";
  hasCredentials() { return true; }
  redact(t: string) { return t; }
  async listModels() { return ["fake-1"]; }
  async chat(): Promise<Record<string, unknown>> {
    return { choices: [{ message: { content: "ok", tool_calls: [] } }] };
  }
}

test("同步渲染五件退役：全 src 同步调用/定义清零", () => {
  const syncCalls = [
    /\breadSkillBody\(/g,
    /\.buildSystemPrompt\(/g,
    /\brenderSkill\(/g,
    /\brenderSkillsWithinBudget\(/g,
    /\bexpandInlineCommands\(/g,
  ];
  for (const f of srcFiles()) {
    for (const re of syncCalls) {
      expect(count(read(f), re), `${f} 出现同步调用 ${re}`).toBe(0);
    }
  }
  // skills.ts 同步渲染五件 @deprecated 兼容定义清零，async 双生都在；
  // 现存 3 处均为后批新登记的同步兼容面（渲染五件不在其中）。
  const skillsSrc = read("src/skills.ts");
  expect(count(skillsSrc, /@deprecated/g)).toBe(3); // 97批 saveSkillFile + 98批 parseSkillFile/loadSkills
  for (const name of [
    "expandInlineCommandsAsync", "renderSkillAsync",
    "renderSkillsWithinBudgetAsync", "readSkillBodyAsync",
  ]) {
    expect(skillsSrc).toContain(`export async function ${name}(`);
  }
  expect(read("src/agent.ts")).toContain("async buildSystemPromptAsync(");
});

test("同步版运行时不存在，async 版照常工作", async () => {
  const mod = skills as unknown as Record<string, unknown>;
  for (const name of [
    "readSkillBody", "renderSkill",
    "renderSkillsWithinBudget", "expandInlineCommands",
  ]) {
    expect(mod[name], `同步版 ${name} 应已删除`).toBeUndefined();
  }
  const home = mkdtempSync(join(tmpdir(), "nyra-b82-home-"));
  const workdir = mkdtempSync(join(tmpdir(), "nyra-b82-wd-"));
  try {
    mkdirSync(join(home, "skills"), { recursive: true });
    writeFileSync(join(home, "skills", "demo.md"),
      "---\nname: demo\ndescription: 演示\nkeywords: demo\n---\n先做事。\n分支: !`echo feature-branch`\n");
    const agent = new Agent(new FakeProvider() as never, { workdir, home, mode: "auto" });
    expect((agent as unknown as Record<string, unknown>)["buildSystemPrompt"]).toBeUndefined();
    const prompt = await agent.buildSystemPromptAsync("demo 做事");
    expect(prompt).toContain("## Skill: demo");
    expect(prompt).toContain("先做事。");
    // 确定性不变：两次构建逐字一致。
    expect(await agent.buildSystemPromptAsync("demo 做事")).toBe(prompt);
    // readSkillBodyAsync 默认不开 execute：占位不执行、缺名 null。
    const loaded = skills.loadSkills([join(home, "skills")]);
    const body = await skills.readSkillBodyAsync(loaded, "demo");
    expect(body).toContain("未执行：echo feature-branch");
    expect(await skills.readSkillBodyAsync(loaded, "不存在")).toBeNull();
    // 预算版口径不变：放得下整段放入，占用=全文长度、无省略。
    const budget = await skills.renderSkillsWithinBudgetAsync(loaded, {}, 100000);
    expect(budget.text).toBe(body as string);
    expect(budget.usedChars).toBe((body as string).length);
    expect(budget.omittedNames).toEqual([]);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(workdir, { recursive: true, force: true });
  }
});
