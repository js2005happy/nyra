// tests/node/test-batch102-async-guards.test.ts — 第 102 批守卫。
import { test, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  installPluginAsync, listPluginFiles, listPluginFilesAsync, readManifest,
  readManifestAsync, uninstallPluginAsync, validateSkillFilesAsync,
} from "../../src/plugins.ts";
import { hasSymlinkComponent, hasSymlinkComponentAsync } from "../../src/pathGuard.ts";
import { readVectors, readVectorsAsync, writeVectorsAsync } from "../../src/memoryEmbeddings.ts";
import {
  isActiveMemoryEnabledAsync, loadActiveMemoryConfigAsync,
  setActiveMemoryCrossSessionAsync, setActiveMemoryEnabledAsync,
} from "../../src/activeMemory.ts";
import { verifyStagedPluginAsync } from "../../src/creator.ts";
import { addTaskAsync, countQueuedTasksAsync } from "../../src/tasks.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const tmp = (tag: string) => {
  const d = join(tmpdir(), `nyra-b102-${tag}-${process.pid}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(d, { recursive: true });
  return d;
};

function makePluginDir(): string {
  const dir = tmp("src");
  mkdirSync(join(dir, "skills"), { recursive: true });
  writeFileSync(join(dir, "skills", "alpha-skill.md"),
    "---\nname: alpha-skill\ndescription: 测试技能\nwhen: 测试时\nkeywords: 测试\n---\n指令。\n", "utf-8");
  writeFileSync(join(dir, "plugin.json"), JSON.stringify({
    name: "demo-plugin", version: "1.0.0", skills: ["alpha-skill"],
  }, null, 2) + "\n", "utf-8");
  return dir;
}

test("batch102: plugins manifest/skill/files/pathGuard async 面与生产切换", async () => {
  const p = read("src/plugins.ts");
  expect(p).toContain("export async function readManifestAsync(");
  expect(p).toContain("export async function listPluginFilesAsync(");
  expect(p).toContain("export async function validateSkillFilesAsync(");
  expect(p).toContain("await readManifestAsync(resolved.dir)");
  expect(p).toContain("await validateSkillFilesAsync(resolved.dir, manifest)");
  expect(p).toContain("await assertNotSymlinkAsync(");
  expect(p).toContain("await isWithinCanonicalAsync(");
  expect(p).toContain("@deprecated 第 102 批登记");
  expect(p).not.toContain("const manifest = readManifest(");
  const pg = read("src/pathGuard.ts");
  expect(pg).toContain("export async function hasSymlinkComponentAsync(");
  // 功能等价：清单/文件收集/技能校验 sync 与 async 同结果。
  const dir = makePluginDir();
  expect(await readManifestAsync(dir)).toEqual(readManifest(dir));
  expect(await listPluginFilesAsync(dir)).toEqual(listPluginFiles(dir));
  await validateSkillFilesAsync(dir, await readManifestAsync(dir));
  await expect(readManifestAsync(tmp("empty"))).rejects.toThrow("缺少可读的 plugin.json");
  // pathGuard 双生等价（含软链组件）。
  const base = tmp("pg");
  mkdirSync(join(base, "real"), { recursive: true });
  symlinkSync(join(base, "real"), join(base, "link"));
  expect(await hasSymlinkComponentAsync(join(base, "link", "x.txt")))
    .toBe(hasSymlinkComponent(join(base, "link", "x.txt")));
  expect(await hasSymlinkComponentAsync(join(realpathSync(base), "real", "x.txt"))).toBe(false);
  // creator async 验证面 + 生产调用方切换。
  expect((await verifyStagedPluginAsync(dir)).ok).toBe(true);
  expect(read("src/creator.ts")).toContain("await verifyStagedPluginAsync(");
  expect(read("src/cli.ts")).toContain("await verifyStagedPluginAsync(resolve(dir))");
  expect(read("src/marketplace.ts")).toContain("await verifyStagedPluginAsync(staged.dir)");
});

test("batch102: uninstallPluginAsync 双生与 cli/marketplace 切换", async () => {
  const p = read("src/plugins.ts");
  expect(p).toContain("export function uninstallPluginAsync(");
  expect(p).toContain("return serializeInstall(async () => {");
  expect(read("src/cli.ts")).toContain("await uninstallPluginAsync(home, arg)");
  expect(read("src/marketplace.ts")).toContain("await uninstallPluginAsync(home, name)");
  const home = tmp("home");
  const src = makePluginDir();
  await installPluginAsync(home, src);
  const res = await uninstallPluginAsync(home, "demo-plugin");
  expect(res.removed).toContain("plugin.json");
  expect(res.removed).toContain("skills/alpha-skill.md");
  expect(existsSync(join(home, "plugins", "demo-plugin", "plugin.json"))).toBe(false);
  await expect(uninstallPluginAsync(home, "demo-plugin")).rejects.toThrow("未安装插件：demo-plugin");
});

test("batch102: 向量文件双生与 index/recall 切换", async () => {
  const e = read("src/memoryEmbeddings.ts");
  expect(e).toContain("export async function readVectorsAsync(");
  expect(e).toContain("export async function writeVectorsAsync(");
  expect(e).toContain("await readVectorsAsync(home)");
  expect(e).toContain("await writeVectorsAsync(home,");
  expect(e).toContain("await listMemoryGateEntriesAsync(");
  const home = tmp("vec");
  expect(await readVectorsAsync(home)).toEqual([]);
  const vectors = [{
    entryId: "e1", subject: "s", content: "c", model: "m",
    vector: [0.1, 0.2], indexedAt: "2026-12-17T00:00:00.000Z",
  }];
  await writeVectorsAsync(home, vectors);
  expect(await readVectorsAsync(home)).toEqual(vectors);
  expect(readVectors(home)).toEqual(vectors);
});

test("batch102: activeMemory 配置双生与调用方切换", async () => {
  const a = read("src/activeMemory.ts");
  expect(a).toContain("export async function loadActiveMemoryConfigAsync(");
  expect(a).toContain("export function saveActiveMemoryConfigAsync("); // 108 入门改串行链包装
  expect(a).toContain("export async function isActiveMemoryEnabledAsync(");
  expect(a).toContain("await loadActiveMemoryConfigAsync(home)");
  expect(a).toContain("await loadMemoryEmbeddingsConfigAsync(home)");
  expect(read("src/activeMemoryCli.ts")).toContain("await loadActiveMemoryConfigAsync(home)");
  expect(read("src/agent.ts")).toContain("await isActiveMemoryEnabledAsync(this.home, this.sessionId)");
  const home = tmp("am");
  expect((await loadActiveMemoryConfigAsync(home)).enabled).toBe(false);
  await setActiveMemoryEnabledAsync(home, true);
  expect(await isActiveMemoryEnabledAsync(home)).toBe(true);
  await setActiveMemoryEnabledAsync(home, false, "sess-1");
  expect(await isActiveMemoryEnabledAsync(home, "sess-1")).toBe(false);
  expect(await isActiveMemoryEnabledAsync(home, "other")).toBe(true);
  const cfg = await setActiveMemoryCrossSessionAsync(home, true);
  expect(cfg.crossSession).toBe(true);
  // 损坏配置：备份后回默认（与同步版同口径）。
  writeFileSync(join(home, "active-memory.json"), "{bad json", "utf-8");
  expect((await loadActiveMemoryConfigAsync(home)).enabled).toBe(false);
});

test("batch102: 同步 addTask 生产调用方切 async，同步兼容面登记保留", async () => {
  for (const f of ["src/orgSharingCli.ts", "src/heartbeat.ts", "src/responsibilities.ts", "src/watch.ts"]) {
    expect(read(f), f).toContain("await addTaskAsync(");
    expect(read(f), f).not.toContain("= addTask(");
  }
  expect(read("src/tasks.ts")).toContain("await addTaskAsync(task,");
  expect(read("src/tasks.ts")).toContain("export async function countQueuedTasksAsync(");
  const mcp = read("src/mcp.ts");
  expect(mcp).toContain("await withFileLockAsync(resolveNyraHome(this.ctx.home), \"mcp-dispatch-queue\"");
  expect(mcp).toContain("return addTaskAsync(wrappedTask,");
  expect(mcp).not.toContain("= addTask(");
  expect(read("src/gateway.ts")).toContain("await dispatchEventAsync(");
  // 同步兼容面保留：定义仍在（eventTriggers/kanban 同步面内部互调登记）。
  expect(read("src/tasks.ts")).toContain("export function addTask(");
  expect(read("src/eventTriggers.ts")).toContain("const state = addTask(prompt,");
  expect(read("src/kanban.ts")).toContain("const state = addTask(task.title,");
  // countQueuedTasksAsync 功能。
  const home = tmp("tasks");
  expect(await countQueuedTasksAsync(home)).toBe(0);
  await addTaskAsync("测试任务", { home, workdir: home, mode: "readonly" });
  expect(await countQueuedTasksAsync(home)).toBe(1);
});
