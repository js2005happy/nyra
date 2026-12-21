// tests/node/test-batch99-skills-plugin-async.test.ts — 第 99 批切片 A 守卫。
//
// loadSkills/pluginSkillDirs 其余同步调用方（cli/gateway 状态面/
// groupSession/workflow/tools 回落/skillDrafts async 双生内残余）
// 切已有 Async 双生；verifyPlugin 补 Async 双生（+ auditPluginsAsync）
// 并切生产调用方。同步版 @deprecated 保留不删；判定/顺序/文案逐字
// 不变。残余同步点只剩同步兼容面本身（见下方全仓计数钉）。
import { test, expect } from "bun:test";
import {
  mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Gateway } from "../../src/gateway.ts";
import {
  loadMemberToolAllowlist, loadMemberToolAllowlistAsync, type GroupSessionMember,
} from "../../src/groupSession.ts";
import {
  auditPlugins, auditPluginsAsync, installPluginAsync, pluginsDir,
  verifyPlugin, verifyPluginAsync,
} from "../../src/plugins.ts";
import { executeTool, newToolContext } from "../../src/tools.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmp = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (dir: string) => rmSync(dir, { recursive: true, force: true });

function skillFile(name: string, extra = ""): string {
  return `---\nname: ${name}\ndescription: 测试技能 ${name}\nwhen: 测试时\nkeywords: 测试\n${extra}---\n指令：${name}。\n`;
}

function writeSkill(dir: string, name: string, extra = ""): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.md`), skillFile(name, extra), "utf-8");
}

async function installPlugin(home: string, name: string): Promise<void> {
  const src = tmp("nyra-b99-plugin-src-");
  try {
    writeSkill(join(src, "skills"), `${name}-skill`);
    writeFileSync(join(src, "plugin.json"), JSON.stringify({
      name, version: "1.0.0", description: "演示插件",
      author: "test", license: "MIT", skills: [`${name}-skill`],
    }, null, 2) + "\n", "utf-8");
    await installPluginAsync(home, src);
  } finally {
    cleanup(src);
  }
}

test("batch99: 同步调用残余只剩兼容面（全仓计数钉）", () => {
  // 每文件 loadSkills(/pluginSkillDirs(/verifyPlugin( 出现次数钉死：
  // 定义本身 + @deprecated 同步兼容面内部互调；生产 async 路径为零。
  // skills.ts 的 pluginSkillDirs( 1 处是注释里的调用形态说明。
  const expected: Record<string, [number, number, number]> = {
    "src/agent.ts": [1, 1, 0], // 同步构造器兼容面（createAsync 已切）
    "src/gateway.ts": [1, 1, 0], // info() 同步兼容面
    "src/groupSession.ts": [1, 1, 0], // loadMemberToolAllowlist 同步兼容面
    "src/plugins.ts": [0, 1, 2], // pluginSkillDirs 定义；verifyPlugin 定义 + auditPlugins 同步面
    "src/skillDrafts.ts": [2, 0, 0], // uniqueDraftName/draftSkillFromRun 同步兼容面
    "src/skills.ts": [1, 1, 0], // loadSkills 定义 + 注释说明
  };
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))
    .filter((p) => p.endsWith(".ts"));
  const count = (text: string, name: string) =>
    (text.match(new RegExp(`\\b${name}\\(`, "g")) ?? []).length;
  for (const file of walk(join(root, "src"))) {
    const rel = relative(root, file).replaceAll("\\", "/"); // Windows relative 反斜杠归一
    const text = readFileSync(file, "utf-8");
    const got: [number, number, number] = [
      count(text, "loadSkills"), count(text, "pluginSkillDirs"), count(text, "verifyPlugin"),
    ];
    expect(got, `${rel} 同步调用计数`).toEqual(expected[rel] ?? [0, 0, 0]);
  }
  // 生产调用方已切 Async 双生（接线在案）。
  const cli = readSrc("src/cli.ts");
  expect(cli).toContain("await loadSkillsAsync(canonicalSkillDirs(process.cwd(), home))");
  expect(cli).toContain("await pluginSkillDirsAsync(home)");
  expect(cli).toContain("await verifyPluginAsync(home, name)");
  expect(cli).toContain("await auditPluginsAsync(home)");
  expect(readSrc("src/gateway.ts")).toContain("await this.infoAsync()");
  expect(readSrc("src/gateway.ts")).toContain("await this.setupViewAsync()");
  expect(readSrc("src/groupSession.ts")).toContain("await loadMemberToolAllowlistAsync(member, h, workdir)");
  expect(readSrc("src/workflow.ts")).toContain("await loadSkillsAsync(canonicalSkillDirs(this.workdir, this.home))");
  expect(readSrc("src/tools.ts")).toContain("await loadSkillsAsync([ctx.skillsDir])");
  expect(readSrc("src/skillDrafts.ts")).toContain("await loadSkillsAsync(canonicalSkillDirs(workdir, home))");
  expect(readSrc("src/skillDrafts.ts")).toContain("await loadSkillsAsync(canonicalSkillDirs(state.workdir, home))");
  // 同步版保留并登记 deprecated；Async 双生齐备。
  expect(readSrc("src/plugins.ts")).toContain("export async function verifyPluginAsync(");
  expect(readSrc("src/plugins.ts")).toContain("export async function auditPluginsAsync(");
  expect(readSrc("src/plugins.ts")).toContain("@deprecated 第 99 批登记：async 路径改用 verifyPluginAsync");
  expect(readSrc("src/gateway.ts")).toContain("async infoAsync()");
  expect(readSrc("src/gateway.ts")).toContain("async setupViewAsync()");
  expect(readSrc("src/groupSession.ts")).toContain("export async function loadMemberToolAllowlistAsync(");
});

test("batch99: verifyPluginAsync/auditPluginsAsync 与同步版等价（正常/篡改/未安装）", async () => {
  const home = tmp("nyra-b99-plugin-home-");
  try {
    await installPlugin(home, "demo-plugin");
    await installPlugin(home, "alpha-plugin");
    expect(await verifyPluginAsync(home, "demo-plugin")).toEqual(verifyPlugin(home, "demo-plugin"));
    expect((await verifyPluginAsync(home, "demo-plugin")).ok).toBe(true);
    // audit：顺序按插件名、staleNow 与 verified 口径与同步版一致。
    const asyncAudit = await auditPluginsAsync(home);
    expect(asyncAudit.staleNow).toEqual([]);
    expect(asyncAudit.verified.map((v) => v.name)).toEqual(["alpha-plugin", "demo-plugin"]);
    expect(asyncAudit).toEqual(auditPlugins(home));
    // 篡改：async 复检不过，files 明细与同步版逐字一致。
    writeFileSync(
      join(pluginsDir(home), "demo-plugin", "skills", "demo-plugin-skill.md"),
      skillFile("demo-plugin-skill") + "被篡改。\n", "utf-8",
    );
    const tampered = await verifyPluginAsync(home, "demo-plugin");
    expect(tampered.ok).toBe(false);
    expect(tampered).toEqual(verifyPlugin(home, "demo-plugin"));
    expect((await auditPluginsAsync(home)).verified.find((v) => v.name === "demo-plugin")?.ok).toBe(false);
    // 未安装/非法名：文案与同步版一致（fail-closed 不放松）。
    await expect(verifyPluginAsync(home, "no-such-plugin")).rejects.toThrow("未安装插件：no-such-plugin");
    expect(() => verifyPlugin(home, "no-such-plugin")).toThrow("未安装插件：no-such-plugin");
    await expect(verifyPluginAsync(home, "../escape")).rejects.toThrow();
    expect(() => verifyPlugin(home, "../escape")).toThrow();
  } finally {
    cleanup(home);
  }
});

test("batch99: loadMemberToolAllowlistAsync 与同步版等价（命中/无技能/未命中）", async () => {
  const home = tmp("nyra-b99-group-home-");
  const workdir = tmp("nyra-b99-group-wd-");
  try {
    writeSkill(join(home, "skills"), "search", "allowed-tools: read_file, grep_search\n");
    const member = (skills?: string[]): GroupSessionMember => ({
      kind: "bot", id: "bot-1", name: "Bot", skills,
      joinedAt: "2026-01-01T00:00:00.000Z", lastActiveAt: "2026-01-01T00:00:00.000Z",
    }) as GroupSessionMember;
    expect(await loadMemberToolAllowlistAsync(member(["search"]), home, workdir))
      .toEqual(["grep_search", "read_file"]);
    expect(await loadMemberToolAllowlistAsync(member(["search"]), home, workdir))
      .toEqual(loadMemberToolAllowlist(member(["search"]), home, workdir));
    // 没配技能不读盘直接 null；配了未命中 fail-closed 空数组。
    expect(await loadMemberToolAllowlistAsync(member(), home, workdir)).toBeNull();
    expect(await loadMemberToolAllowlistAsync(member([]), home, workdir)).toBeNull();
    expect(await loadMemberToolAllowlistAsync(member(["不存在的技能"]), home, workdir)).toEqual([]);
  } finally {
    cleanup(home);
    cleanup(workdir);
  }
});

test("batch99: gateway infoAsync/setupViewAsync 与同步版等价（字段/顺序/skills）", async () => {
  const home = tmp("nyra-b99-gw-home-");
  const workdir = tmp("nyra-b99-gw-wd-");
  try {
    writeSkill(join(workdir, "skills"), "project-skill");
    writeSkill(join(home, "skills"), "global-skill");
    const gw = new Gateway({
      home, workdir, config: { mcp_enabled: false, fallback_enabled: false },
    });
    const asyncInfo = await gw.infoAsync();
    const syncInfo = gw.info();
    expect(Object.keys(asyncInfo)).toEqual(Object.keys(syncInfo));
    expect(asyncInfo["skills"]).toEqual([
      { name: "project-skill", description: "测试技能 project-skill" },
      { name: "global-skill", description: "测试技能 global-skill" },
    ]);
    expect(asyncInfo).toEqual(syncInfo);
    const asyncSetup = await gw.setupViewAsync();
    const syncSetup = gw.setupView();
    expect(Object.keys(asyncSetup)).toEqual(Object.keys(syncSetup));
    expect(asyncSetup["needs_setup"]).toBe(syncSetup["needs_setup"]);
    expect(asyncSetup["provider"]).toBe(syncSetup["provider"]);
    expect(asyncSetup["model"]).toBe(syncSetup["model"]);
  } finally {
    cleanup(home);
    cleanup(workdir);
  }
});

test("batch99: tools read_skill 无 getSkills 回落走 Async 加载（行为不变）", async () => {
  const home = tmp("nyra-b99-tools-home-");
  try {
    const dir = join(home, "skills");
    writeSkill(dir, "demo");
    const ctx = newToolContext({ workdir: home, mode: "full", interactive: false, skillsDir: dir });
    const out = await executeTool("read_skill", { name: "demo" }, ctx);
    expect(out).toContain("## Skill: demo");
    expect(out).toContain("指令：demo。");
    const missing = await executeTool("read_skill", { name: "no-such-skill" }, ctx);
    expect(missing).toContain("错误：没有名为 no-such-skill 的技能；可用技能：demo");
  } finally {
    cleanup(home);
  }
});
