// tests/node/test-batch98-agent-async-io.test.ts — 第 98 批子任务 A 守卫。
//
// Agent 构造器其余同步 IO（loadSkills 等）async 化：
// Agent.createAsync 预加载 skills（含 pluginSkillDirsAsync 插件
// 完整性复检）/检查点/影子快照/证据/分类器并注入，同步构造器
// @deprecated 保留、行为/文案不变；生产调用方已切 createAsync
// 自动受益。同步双生（loadSkills/pluginSkillDirs/loadLock/
// classifierFromConfig/CheckpointStore/ShadowSnapshotStore 构造）
// 保留兼容，判定/累积核共用。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "../../src/agent.ts";
import { CheckpointStore } from "../../src/checkpoints.ts";
import {
  installPluginAsync, loadLock, loadLockAsync, pluginSkillDirs, pluginSkillDirsAsync,
  pluginsDir, telemetryPath,
} from "../../src/plugins.ts";
import { clearReadCacheForTests } from "../../src/readCache.ts";
import { ShadowSnapshotStore } from "../../src/shadowSnapshots.ts";
import { canonicalSkillDirs, loadSkills, loadSkillsAsync } from "../../src/skills.ts";
import { classifierFromConfig, classifierFromConfigAsync } from "../../src/tools.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmp = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (dir: string) => rmSync(dir, { recursive: true, force: true });

class FakeProvider {
  name = "fake"; model = "fake-1"; baseUrl = "https://fake.invalid";
  hasCredentials() { return true; }
  redact(t: string) { return t; }
  async listModels() { return ["fake-1"]; }
  async chat(): Promise<Record<string, unknown>> {
    return { choices: [{ message: { content: "ok", tool_calls: [] } }] };
  }
}

function skillFile(name: string, body = `指令：${name}。`): string {
  return `---\nname: ${name}\ndescription: 测试技能 ${name}\nwhen: 测试时\nkeywords: 测试\n---\n${body}\n`;
}

function writeSkill(dir: string, name: string, body?: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.md`), skillFile(name, body), "utf-8");
}

test("batch98: createAsync 预加载注入面与同步构造 @deprecated（源码守卫）", () => {
  const agent = readSrc("src/agent.ts");
  expect(agent).toContain("preloadedSkills?: Skill[];");
  expect(agent).toContain("autoClassifier?: ToolContext[\"autoClassifier\"];");
  expect(agent).toContain("await pluginSkillDirsAsync(home)");
  expect(agent).toContain("await loadSkillsAsync(skillsDirs, {");
  expect(agent).toContain("await CheckpointStore.createAsync(");
  expect(agent).toContain("await ShadowSnapshotStore.createAsync(home, workdir)");
  expect(agent).toContain("await EvidenceStore.createAsync(");
  expect(agent).toContain("await classifierFromConfigAsync(home)");
  // 同步构造保留兼容并标 deprecated；注入分支在构造器内。
  expect(agent).toContain("@deprecated 第 98 批登记：async 路径改用 Agent.createAsync");
  expect(agent).toContain("constructor(provider: ProviderLike, opts: AgentOptions = {})");
  expect(agent).toContain("opts.preloadedSkills");
  expect(agent).toContain("opts.autoClassifier !== undefined");
  // async 双生齐备、同步版保留。
  expect(readSrc("src/skills.ts")).toContain("export async function loadSkillsAsync(");
  expect(readSrc("src/skills.ts")).toContain("export function loadSkills(");
  expect(readSrc("src/plugins.ts")).toContain("export async function pluginSkillDirsAsync(");
  expect(readSrc("src/plugins.ts")).toContain("export async function loadLockAsync(");
  expect(readSrc("src/tools.ts")).toContain("export async function classifierFromConfigAsync(");
  expect(readSrc("src/checkpoints.ts")).toContain("static async createAsync(");
  expect(readSrc("src/shadowSnapshots.ts")).toContain("static async createAsync(");
  expect(readSrc("src/readCache.ts")).toContain("export async function readCachedAsync");
});

test("batch98: loadSkillsAsync 与同步版等价（顺序/覆盖/disabled/坏文件/软链/缺目录）", async () => {
  const base = tmp("nyra-b98-skills-");
  try {
    const project = join(base, "project-skills");
    const global = join(base, "global-skills");
    writeSkill(project, "alpha", "项目层 alpha。");
    writeSkill(project, "beta");
    writeSkill(global, "alpha", "全局层 alpha。");
    writeSkill(global, "gamma");
    writeFileSync(join(global, "broken.md"), "没有 frontmatter\n", "utf-8");
    writeFileSync(join(global, "notes.txt"), skillFile("ignored"), "utf-8");
    try { symlinkSync(join(global, "gamma.md"), join(global, "linked.md")); } catch { /* 平台不许建软链时跳过该项 */ }
    const dirs = [project, join(base, "missing-dir"), global];
    clearReadCacheForTests();
    const syncSkills = loadSkills(dirs, { disabled: ["BETA"] });
    clearReadCacheForTests();
    const asyncSkills = await loadSkillsAsync(dirs, { disabled: ["BETA"] });
    expect(asyncSkills).toEqual(syncSkills);
    expect(asyncSkills.map((s) => s.name)).toEqual(["alpha", "gamma"]);
    // 同名先出现者胜 + 被覆盖方明示（shadowed 路径指向全局层）。
    expect(asyncSkills[0]!.instructions).toBe("项目层 alpha。");
    expect(asyncSkills[0]!.shadowed).toEqual([{ path: join(global, "alpha.md") }]);
    // disabled 仍解析但不进结果集；坏文件跳过不抛错（上面已覆盖）。
    expect(await loadSkillsAsync([])).toEqual([]);
    expect(loadSkills([])).toEqual([]);
  } finally {
    cleanup(base);
  }
});

test("batch98: loadSkillsAsync 与同步版共用 readCache（同签名命中同一对象）", async () => {
  const base = tmp("nyra-b98-cache-");
  try {
    writeSkill(base, "solo");
    clearReadCacheForTests();
    const asyncSkills = await loadSkillsAsync([base]);
    const syncSkills = loadSkills([base]);
    expect(syncSkills[0]).toBe(asyncSkills[0]!);
    clearReadCacheForTests();
    const syncFirst = loadSkills([base]);
    const asyncSecond = await loadSkillsAsync([base]);
    expect(asyncSecond[0]).toBe(syncFirst[0]!);
  } finally {
    clearReadCacheForTests();
    cleanup(base);
  }
});

test("batch98: loadSkillsAsync 单文件字节上限与同步版同口径", async () => {
  const base = tmp("nyra-b98-big-");
  const prev = process.env["NYRA_LIMIT_SKILL_FILE_BYTES"];
  try {
    writeSkill(base, "small");
    writeSkill(base, "big", "长".repeat(2000));
    process.env["NYRA_LIMIT_SKILL_FILE_BYTES"] = "1024";
    clearReadCacheForTests();
    expect((await loadSkillsAsync([base])).map((s) => s.name)).toEqual(["small"]);
    clearReadCacheForTests();
    expect(loadSkills([base]).map((s) => s.name)).toEqual(["small"]);
  } finally {
    if (prev === undefined) delete process.env["NYRA_LIMIT_SKILL_FILE_BYTES"];
    else process.env["NYRA_LIMIT_SKILL_FILE_BYTES"] = prev;
    clearReadCacheForTests();
    cleanup(base);
  }
});

async function installDemoPlugin(home: string): Promise<void> {
  const src = tmp("nyra-b98-plugin-src-");
  try {
    writeSkill(join(src, "skills"), "plugin-skill");
    writeFileSync(join(src, "plugin.json"), JSON.stringify({
      name: "demo-plugin", version: "1.0.0", description: "演示插件",
      author: "test", license: "MIT", skills: ["plugin-skill"],
    }, null, 2) + "\n", "utf-8");
    await installPluginAsync(home, src);
  } finally {
    cleanup(src);
  }
}

test("batch98: pluginSkillDirsAsync 正常/篡改 fail-closed/损坏降级与同步版等价", async () => {
  const home = tmp("nyra-b98-plugin-home-");
  try {
    await installDemoPlugin(home);
    const expected = [join(pluginsDir(home), "demo-plugin", "skills")];
    expect(await pluginSkillDirsAsync(home)).toEqual(expected);
    expect(pluginSkillDirs(home)).toEqual(expected);
    // 篡改：async 复检不过 → 不加载 + 遥测审计。
    writeFileSync(
      join(pluginsDir(home), "demo-plugin", "skills", "plugin-skill.md"),
      skillFile("plugin-skill", "被篡改的指令。"), "utf-8",
    );
    expect(await pluginSkillDirsAsync(home)).toEqual([]);
    const telemetry = readFileSync(telemetryPath(home), "utf-8");
    expect(telemetry).toContain("integrity_reject");
    expect(telemetry).toContain("demo-plugin");
  } finally {
    cleanup(home);
  }

  const corruptHome = tmp("nyra-b98-corrupt-home-");
  try {
    mkdirSync(pluginsDir(corruptHome), { recursive: true });
    writeFileSync(join(pluginsDir(corruptHome), "installed.json"), "{坏了", "utf-8");
    // 锁定文件损坏：只降级插件技能、不抛错，.corrupt 备份落盘。
    expect(await pluginSkillDirsAsync(corruptHome)).toEqual([]);
    expect(existsSync(join(pluginsDir(corruptHome), "installed.json.corrupt"))).toBe(true);
    await expect(loadLockAsync(corruptHome)).rejects.toThrow("插件锁定文件 installed.json 已损坏");
    expect(() => loadLock(corruptHome)).toThrow("插件锁定文件 installed.json 已损坏");
    // 不存在回空锁（sync/async 同口径）。
    const emptyHome = tmp("nyra-b98-empty-home-");
    try {
      expect(await loadLockAsync(emptyHome)).toEqual({ version: 1, plugins: {} });
      expect(loadLock(emptyHome)).toEqual({ version: 1, plugins: {} });
      expect(await pluginSkillDirsAsync(emptyHome)).toEqual([]);
    } finally {
      cleanup(emptyHome);
    }
  } finally {
    cleanup(corruptHome);
  }
});

test("batch98: classifierFromConfigAsync 与同步版等价（缺失/off/损坏/有效档位）", async () => {
  const home = tmp("nyra-b98-classifier-");
  try {
    expect(await classifierFromConfigAsync(home)).toBeNull();
    expect(classifierFromConfig(home)).toBeNull();
    expect(await classifierFromConfigAsync(null)).toBeNull();
    writeFileSync(join(home, "config.json"), JSON.stringify({ classifier_tier: "off" }), "utf-8");
    expect(await classifierFromConfigAsync(home)).toBeNull();
    writeFileSync(join(home, "config.json"), "{坏了", "utf-8");
    expect(await classifierFromConfigAsync(home)).toBeNull();
    expect(classifierFromConfig(home)).toBeNull();
    writeFileSync(join(home, "config.json"), JSON.stringify({ classifier_tier: "balanced" }), "utf-8");
    const asyncClassifier = await classifierFromConfigAsync(home);
    expect(asyncClassifier?.tier).toBe("balanced");
    expect(typeof asyncClassifier?.decide).toBe("function");
    expect(classifierFromConfig(home)?.tier).toBe("balanced");
  } finally {
    cleanup(home);
  }
});

test("batch98: Checkpoint/Shadow createAsync 与同步构造等价、workdir 校验 fail-closed", async () => {
  const home = tmp("nyra-b98-stores-home-");
  const workdir = tmp("nyra-b98-stores-wd-");
  try {
    const checkpoint = await CheckpointStore.createAsync(join(home, "checkpoints"), "sess-1", workdir);
    const syncCheckpoint = new CheckpointStore(join(home, "checkpoints"), "sess-1", workdir);
    expect(checkpoint.workdir).toBe(syncCheckpoint.workdir);
    expect(checkpoint.directory).toBe(syncCheckpoint.directory);
    const shadow = await ShadowSnapshotStore.createAsync(home, workdir);
    const syncShadow = new ShadowSnapshotStore(home, workdir);
    expect(shadow.workdir).toBe(syncShadow.workdir);
    expect(shadow.directory).toBe(syncShadow.directory);
    expect(shadow.repoDir).toBe(syncShadow.repoDir);
    // 不存在 / 是文件：文案与同步构造逐字一致。
    const missing = join(workdir, "no-such-dir");
    await expect(CheckpointStore.createAsync(join(home, "checkpoints"), "s", missing))
      .rejects.toThrow("工作目录不存在");
    await expect(ShadowSnapshotStore.createAsync(home, missing)).rejects.toThrow("工作目录不存在");
    const filePath = join(workdir, "a-file.txt");
    writeFileSync(filePath, "x", "utf-8");
    await expect(CheckpointStore.createAsync(join(home, "checkpoints"), "s", filePath))
      .rejects.toThrow("工作目录不存在");
    await expect(ShadowSnapshotStore.createAsync(home, filePath)).rejects.toThrow("工作目录不存在");
  } finally {
    cleanup(home);
    cleanup(workdir);
  }
});

test("batch98: Agent.createAsync 全量预加载（技能/插件/分类器/检查点/影子/证据同源）", async () => {
  const home = tmp("nyra-b98-agent-home-");
  const workdir = tmp("nyra-b98-agent-wd-");
  try {
    writeSkill(join(workdir, "skills"), "project-skill");
    writeSkill(join(home, "skills"), "global-skill");
    writeSkill(join(home, "skills"), "disabled-skill");
    await installDemoPlugin(home);
    writeFileSync(join(home, "config.json"), JSON.stringify({ classifier_tier: "strict" }), "utf-8");
    const agent = await Agent.createAsync(new FakeProvider() as never, {
      workdir, home, mode: "readonly", sessionId: "sess-b98",
      skillsDisabled: ["disabled-skill"],
    });
    expect(agent.skills.map((s) => s.name)).toEqual(["project-skill", "global-skill", "plugin-skill"]);
    expect(agent.skillsDirs).toEqual(canonicalSkillDirs(
      workdir, home, [join(pluginsDir(home), "demo-plugin", "skills")],
    ));
    expect(agent.ctx.autoClassifier?.tier).toBe("strict");
    expect(agent.checkpoints?.directory).toBe(
      new CheckpointStore(join(home, "checkpoints"), "sess-b98", workdir).directory,
    );
    expect(agent.shadowSnapshots?.directory).toBe(new ShadowSnapshotStore(home, workdir).directory);
    expect(agent.evidence.dir).toBe(join(home, "evidence", "sess-b98"));
    expect(agent.ctx.evidence).toBe(agent.evidence);
    // 同步构造兼容：同一 home/workdir 直构结果一致。
    const syncAgent = new Agent(new FakeProvider() as never, {
      workdir, home, mode: "readonly", sessionId: "sess-b98-sync",
      skillsDisabled: ["disabled-skill"],
    });
    expect(syncAgent.skills.map((s) => s.name)).toEqual(agent.skills.map((s) => s.name));
    expect(syncAgent.skillsDirs).toEqual(agent.skillsDirs);
    expect(syncAgent.ctx.autoClassifier?.tier).toBe("strict");
  } finally {
    cleanup(home);
    cleanup(workdir);
  }
});

test("batch98: Agent.createAsync 注入原样用（preloadedSkills/autoClassifier null/显式 null store）", async () => {
  const home = tmp("nyra-b98-inject-home-");
  const workdir = tmp("nyra-b98-inject-wd-");
  try {
    writeSkill(join(home, "skills"), "on-disk-skill");
    writeFileSync(join(home, "config.json"), JSON.stringify({ classifier_tier: "strict" }), "utf-8");
    const preloaded = await loadSkillsAsync([join(home, "skills")]);
    const agent = await Agent.createAsync(new FakeProvider() as never, {
      workdir, home, mode: "readonly", sessionId: "sess-inject",
      skillsDirs: [join(home, "skills")],
      preloadedSkills: preloaded,
      autoClassifier: null,
      checkpointStore: null,
      shadowSnapshotStore: null,
    });
    expect(agent.skills.map((s) => s.name)).toEqual(["on-disk-skill"]);
    // 构造器拷贝数组：改 agent.skills 不回写调用方数组。
    expect(agent.skills).not.toBe(preloaded);
    // 注入 null 分类器 = 已解析 off，不再读 config 的 strict。
    expect(agent.ctx.autoClassifier).toBeNull();
    expect(agent.checkpoints).toBeNull();
    expect(agent.shadowSnapshots).toBeNull();
  } finally {
    cleanup(home);
    cleanup(workdir);
  }
});

test("batch98: Agent.createAsync workdir 不存在 fail-closed 且证据目录未建（顺序对齐同步构造）", async () => {
  const home = tmp("nyra-b98-badwd-home-");
  const workdir = tmp("nyra-b98-badwd-wd-");
  try {
    const missing = join(workdir, "no-such-dir");
    await expect(Agent.createAsync(new FakeProvider() as never, {
      workdir: missing, home, mode: "readonly", sessionId: "sess-badwd", skillsDirs: [],
    })).rejects.toThrow("工作目录不存在");
    expect(existsSync(join(home, "evidence", "sess-badwd"))).toBe(false);
    expect(() => new Agent(new FakeProvider() as never, {
      workdir: missing, home, mode: "readonly", sessionId: "sess-badwd-sync", skillsDirs: [],
    })).toThrow("工作目录不存在");
    // 非本地后端：检查点/影子为 null 且不校验 workdir（同步口径不变）。
    const agent = await Agent.createAsync(new FakeProvider() as never, {
      workdir: missing, home, mode: "readonly", sessionId: "sess-backend",
      skillsDirs: [], backend: {} as never,
    });
    expect(agent.checkpoints).toBeNull();
    expect(agent.shadowSnapshots).toBeNull();
    expect(agent.evidence.dir).toBe(join(home, "evidence", "sess-backend"));
  } finally {
    cleanup(home);
    cleanup(workdir);
  }
});
