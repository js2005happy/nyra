// tests/node/test-batch81-async-retire.test.ts — 第 81 批子任务 C 守卫。
//
// 80 批登记残余两项：
// 1) tools/workflow 的 read_skill 同步渲染未切。调用链评估：
//    tools.ts toolReadSkill 本就是 async（分派层 await）、
//    workflow.ts 技能步骤在 async 执行器内（前后均 await），
//    无同步契约卡点，本批两处直接 await readSkillBodyAsync。
//    默认不开 execute，内联命令仍只留占位、不执行，文案不变。
// 2) 同步 sessionView/contextUsage 兼容层退役评估：生产调用在
//    第 79/80 批已清零（cli /context、gateway HTTP 路由走
//    async 版，streamEvents 轮询走 sessionRunSlice），全仓只剩
//    两者互调一处；无包导出（package.json 只有 bin）、无动态/
//    字符串引用、desktop/mobile 无引用，文档仅描述性提及
//    （已同步改 async 名），测试可迁 async 版。故能删则删：
//    本批删除同步 sessionView 与 contextUsage，测试同步迁移。
//    同步渲染其余部分（buildSystemPrompt/renderSkill 等）不在
//    本批范围，仍登记 @deprecated 兼容保留。
// 守卫锁：生产代码禁止新同步调用（grep 全 src）、同步方法运行时
// 不存在、read_skill 工具行为（占位不执行/缺名报错）不变。
import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "../../src/agent.ts";
import { Gateway } from "../../src/gateway.ts";
import { executeTool, newToolContext } from "../../src/tools.ts";

const root = join(import.meta.dir, "..", "..");
const read = (f: string) => readFileSync(join(root, f), "utf8");
const count = (src: string, re: RegExp) => src.match(re)?.length ?? 0;

function srcFiles(): string[] {
  return readdirSync(join(root, "src"))
    .filter((f) => f.endsWith(".ts"))
    .map((f) => `src/${f}`);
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

test("read_skill 生产渲染切 async：tools/workflow 无同步调用", () => {
  const tools = read("src/tools.ts");
  expect(tools).toContain("await readSkillBodyAsync(skills, trimmed)");
  expect(count(tools, /\breadSkillBody\(/g)).toBe(0);
  const workflow = read("src/workflow.ts");
  expect(workflow).toContain("await readSkillBodyAsync(skills, step.skill ?? \"\")");
  expect(count(workflow, /\breadSkillBody\(/g)).toBe(0);
  // 全 src 同步 readSkillBody 只剩 skills.ts 的 @deprecated 定义一处，
  // 生产代码禁止新同步调用（新调用会让本断言变红）。
  const hits = srcFiles().filter((f) => /\breadSkillBody\(/.test(read(f)));
  expect(hits).toEqual(["src/skills.ts"]);
  expect(count(read("src/skills.ts"), /\breadSkillBody\(/g)).toBe(1);
});

test("同步 sessionView/contextUsage 退役：生产 grep 清零", () => {
  // 同步 contextUsage 调用/定义全 src 清零（变量名 contextUsage
  // 本身在 cli/banner/consoleUi 仍用，不带 .调用形态）。
  for (const f of srcFiles()) {
    expect(count(read(f), /\.contextUsage\(/g)).toBe(0);
  }
  expect(count(read("src/agent.ts"), /\bcontextUsage\(/g)).toBe(0);
  // 同步 sessionView( 只剩 gatewayClient 的 HTTP 客户端方法定义
  // 与 cli 对它的调用（走 HTTP 取 async 视图，不是同步渲染）。
  const hits = srcFiles().filter((f) => /\bsessionView\(/.test(read(f))).sort();
  expect(hits).toEqual(["src/cli.ts", "src/gatewayClient.ts"]);
  expect(read("src/cli.ts")).toContain("await client.sessionView(id)");
});

test("同步方法运行时不存在，async 版照常工作", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b81-home-"));
  const workdir = mkdtempSync(join(tmpdir(), "nyra-b81-wd-"));
  try {
    const gw = new Gateway({ home, workdir, host: "127.0.0.1", port: 0, config: {} });
    const agent = new Agent(new FakeProvider() as never, { workdir, home, mode: "auto", skillsDirs: [] });
    agent.messages = [{ role: "user", content: "你好世界" }];
    expect((gw as unknown as Record<string, unknown>)["sessionView"]).toBeUndefined();
    expect((agent as unknown as Record<string, unknown>)["contextUsage"]).toBeUndefined();
    const run = gw.getRun("s-ctx");
    run.agent = agent;
    const view = await gw.sessionViewAsync("s-ctx");
    const context = view["context"] as Record<string, unknown>;
    expect(context).not.toBeNull();
    expect(context["totalChars"]).toBe((await agent.contextUsageAsync()).totalChars);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(workdir, { recursive: true, force: true });
  }
});

test("read_skill 工具行为不变：全文/占位不执行/缺名报错", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-b81-skill-"));
  try {
    const dir = join(home, "skills");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "demo.md"),
      "---\nname: demo\ndescription: 演示\n---\n先做事。\n分支: !`echo feature-branch`\n");
    const ctx = newToolContext({ workdir: home, mode: "full", interactive: false, skillsDir: dir });
    const out = await executeTool("read_skill", { name: "demo" }, ctx);
    expect(out).toContain("## Skill: demo");
    expect(out).toContain("先做事。");
    // 默认不开 execute：内联命令只留占位，不真执行。
    expect(out).toContain("未执行：echo feature-branch");
    expect(out).not.toContain("feature-branch\n");
    const missing = await executeTool("read_skill", { name: "no-such-skill" }, ctx);
    expect(missing).toContain("错误：没有名为 no-such-skill 的技能");
    expect(missing).toContain("demo");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
