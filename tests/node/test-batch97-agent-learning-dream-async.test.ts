// tests/node/test-batch97-agent-learning-dream-async.test.ts — 第 97 批面 C 守卫。
//
// 1) Agent 构造器证据 store async 化：Agent.createAsync 工厂双生
//    （EvidenceStore.createAsync 预建 + opts.evidenceStore 注入），
//    公开构造面不变、同步构造保留兼容登记；async 生产入口切工厂，
//    gateway 同步 send 保留（sendAsync 预建注入）。
// 2) learning 同步链切 Async 双生（含下游 skillDrafts/agentDecl/
//    orgs/modelCatalog/agentDeclCli），learningCli 与 gateway
//    只读面切 async；同步版不删。
// 3) dreamCli saveConfig/todo 切 Async 双生（saveConfigAsync、
//    addDreamTodoAsync/completeDreamTodoAsync）；同步版不删。
// 口径逐字不变：校验/状态机/文案/损坏 fail-closed 与同步版一致。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Agent } from "../../src/agent.ts";
import { EvidenceStore } from "../../src/evidence.ts";
import { loadConfig, saveConfigAsync } from "../../src/config.ts";
import {
  addDreamTodoAsync, completeDreamTodoAsync, listDreamTodosAsync,
} from "../../src/dreamHabits.ts";
import { handleDream } from "../../src/dreamCli.ts";
import {
  LEARNING_AUDIT_FILE, approveLearningAsync, getLearningAsync, listLearningAsync,
  loadLearningBookAsync, proposeLearningAsync, publishLearningAsync,
  rejectLearningAsync, removeLearningAsync, scanLearningAsync, shareLearningAsync,
} from "../../src/learning.ts";
import { extractMemoryProposals } from "../../src/memoryProposals.ts";
import { draftSkillFromRun, findDraftAsync } from "../../src/skillDrafts.ts";
import { RunStore } from "../../src/runs.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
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

test("batch97: Agent.createAsync 与生产入口已切 async（源码守卫）", () => {
  const agent = readSrc("src/agent.ts");
  expect(agent).toContain("static async createAsync(");
  expect(agent).toContain("evidenceStore?: EvidenceStore;");
  expect(agent).toContain("opts.evidenceStore ?? new EvidenceStore(");
  // 同步构造保留兼容（公开构造面不变）。
  expect(agent).toContain("constructor(provider: ProviderLike, opts: AgentOptions = {})");
  for (const f of [
    "src/acp.ts", "src/a2a.ts", "src/aguiServer.ts", "src/bot/index.ts",
    "src/cli.ts", "src/eval/live.ts", "src/groupSession.ts", "src/groups.ts",
    "src/tasks.ts", "src/workflow.ts",
  ]) {
    expect(readSrc(f), f).toContain("Agent.createAsync(");
    expect(readSrc(f), f).not.toContain("new Agent(");
  }
  // delegate 子 agent 同切工厂。
  expect(agent).toContain("await Agent.createAsync(provider, {");
  // gateway：定时任务切工厂；sendAsync 预建证据注入，同步 send 保留。
  const gateway = readSrc("src/gateway.ts");
  expect(gateway).toContain("await Agent.createAsync(this.primaryProvider(), {");
  expect(gateway).toContain("EvidenceStoreImpl.createAsync(join(this.home, \"evidence\"), sessionId)");
  expect(gateway).toContain("listLearningAsync(this.home, owner");
  expect(gateway).toContain("listDraftsAsync(this.home)");
  // learning / dream 同步版保留、Async 面齐备、CLI 已切。
  const learning = readSrc("src/learning.ts");
  for (const name of [
    "loadLearningBook", "listLearning", "getLearning", "proposeLearning",
    "scanLearning", "approveLearning", "rejectLearning", "publishLearning",
    "shareLearning", "removeLearning",
  ]) {
    expect(learning, name).toContain(`export function ${name}(`);
    expect(learning, name).toContain(`export async function ${name}Async(`);
    expect(learning, name).toContain(`@deprecated 第 97 批登记：async 路径改用 ${name}Async`);
  }
  const learningCli = readSrc("src/learningCli.ts");
  expect(learningCli).toContain("await listLearningAsync(");
  expect(learningCli).toContain("await publishLearningAsync(");
  expect(learningCli).not.toContain("readFileSync");
  const dreamCli = readSrc("src/dreamCli.ts");
  expect(dreamCli).toContain("await saveConfigAsync(home, {");
  expect(dreamCli).toContain("await addDreamTodoAsync(home,");
  expect(dreamCli).toContain("await completeDreamTodoAsync(home, id)");
  expect(dreamCli).not.toContain("saveConfig(home");
  expect(readSrc("src/config.ts")).toContain("export async function saveConfigAsync(");
  expect(readSrc("src/config.ts")).toContain("export function saveConfig(");
  expect(readSrc("src/dreamHabits.ts")).toContain("export function addDreamTodo(");
  expect(readSrc("src/dreamHabits.ts")).toContain("export async function completeDreamTodoAsync(");
});

test("batch97: Agent.createAsync 证据目录/session 同源、序号续排、同步构造兼容", async () => {
  const home = tmpHome("nyra-b97-agent-");
  const workdir = tmpHome("nyra-b97-wd-");
  try {
    // 既有证据序号续排（createAsync 预建扫描）。
    mkdirSync(join(home, "evidence", "sess-a"), { recursive: true });
    writeFileSync(join(home, "evidence", "sess-a", "003_fetch_old.md"), "# 证据 3\n旧", "utf-8");
    const agent = await Agent.createAsync(new FakeProvider() as never, {
      workdir, home, mode: "readonly", skillsDirs: [], sessionId: "sess-a",
    });
    expect(agent.sessionId).toBe("sess-a");
    expect(agent.evidence.dir).toBe(join(home, "evidence", "sess-a"));
    expect(agent.ctx.evidence).toBe(agent.evidence);
    const p = await agent.evidence.saveAsync("fetch", "https://example.com/x", "正文");
    expect(basename(p)).toContain("004_fetch_");

    // 不给 sessionId：生成值与证据目录同源（不各生成一份）。
    const agent2 = await Agent.createAsync(new FakeProvider() as never, {
      workdir, home, mode: "readonly", skillsDirs: [],
    });
    expect(basename(agent2.evidence.dir)).toBe(agent2.sessionId);
    expect(existsSync(agent2.evidence.dir)).toBe(true);

    // 已注入 evidenceStore：原样用，不重复初始化。
    const injected = await EvidenceStore.createAsync(join(home, "evidence"), "sess-injected");
    const agent3 = await Agent.createAsync(new FakeProvider() as never, {
      workdir, home, mode: "readonly", skillsDirs: [], sessionId: "sess-injected",
      evidenceStore: injected,
    });
    expect(agent3.evidence).toBe(injected);

    // 损坏 fail-closed：非法 sessionId 在建 Agent 前抛错，文案同同步版。
    await expect(Agent.createAsync(new FakeProvider() as never, {
      workdir, home, mode: "readonly", skillsDirs: [], sessionId: "../../x",
    })).rejects.toThrow("证据会话 id 无效：../../x");

    // 同步构造保留兼容。
    const syncAgent = new Agent(new FakeProvider() as never, {
      workdir, home, mode: "readonly", skillsDirs: [], sessionId: "sess-sync",
    });
    expect(syncAgent.evidence.dir).toBe(join(home, "evidence", "sess-sync"));
    expect(existsSync(syncAgent.evidence.dir)).toBe(true);
  } finally {
    cleanup(home);
    cleanup(workdir);
  }
});

test("batch97: saveConfigAsync 合并口径与损坏拒绝覆盖", async () => {
  const home = tmpHome("nyra-b97-cfg-");
  try {
    await saveConfigAsync(home, { dream: { enabled: true, at: "03:00" } });
    let cfg = loadConfig(home);
    expect((cfg["dream"] as Record<string, unknown>)["enabled"]).toBe(true);
    expect(cfg["provider"]).toBe("deepseek"); // 默认键保留（浅合并）
    await saveConfigAsync(home, { dream: { enabled: false, at: "04:00" } });
    cfg = loadConfig(home);
    expect((cfg["dream"] as Record<string, unknown>)["at"]).toBe("04:00");

    // 损坏：拒绝覆盖、文案逐字、原文件不动。
    const path = join(home, "config.json");
    writeFileSync(path, "{损坏", "utf-8");
    await expect(saveConfigAsync(home, { dream: { enabled: true } }))
      .rejects.toThrow("config.json 已损坏，拒绝覆盖保存（原文件保留）；请修复或删除后重试");
    expect(readFileSync(path, "utf-8")).toBe("{损坏");
  } finally {
    cleanup(home);
  }
});

test("batch97: dream todo Async 与 dreamCli 全链", async () => {
  const home = tmpHome("nyra-b97-dream-");
  try {
    const todo = await addDreamTodoAsync(home, { text: " 给供应商回电话 ", dueAt: Date.now() + 3600_000, sourceApp: null });
    expect(todo.text).toBe("给供应商回电话");
    expect(todo.status).toBe("pending");
    expect(await listDreamTodosAsync(home)).toHaveLength(1);
    const done = await completeDreamTodoAsync(home, todo.id.slice(0, 8));
    expect(done?.status).toBe("done");
    expect(await completeDreamTodoAsync(home, todo.id)).toBeNull(); // 已办回 null
    await expect(addDreamTodoAsync(home, { text: "  ", dueAt: Date.now() }))
      .rejects.toThrow("待办内容不能为空");

    // CLI：enable/set/todo add/list/done 走 Async 面落盘。
    expect(await handleDream(["enable"], home)).toBe(0);
    expect(((loadConfig(home)["dream"]) as Record<string, unknown>)["enabled"]).toBe(true);
    expect(await handleDream(["set", "--at", "02:30"], home)).toBe(0);
    expect(((loadConfig(home)["dream"]) as Record<string, unknown>)["at"]).toBe("02:30");
    expect(await handleDream(["todo", "add", "交周报", "--by", "明天 15:00"], home)).toBe(0);
    const todos = await listDreamTodosAsync(home);
    expect(todos.some((t) => t.text === "交周报" && t.status === "pending")).toBe(true);
    const added = todos.find((t) => t.text === "交周报")!;
    expect(await handleDream(["todo", "done", added.id.slice(0, 8)], home)).toBe(0);
    expect((await listDreamTodosAsync(home)).find((t) => t.id === added.id)?.status).toBe("done");
  } finally {
    cleanup(home);
  }
});

const AGENT_YAML = [
  "version: 1",
  "name: review",
  "description: 只读代码审查员",
  "instructions: 你是代码审查员，只做只读检查。",
  "tools:",
  "  - read_file",
  "  - list_dir",
  "model: deepseek-flash",
  "limits:",
  "  max_turns: 6",
  "  max_cost_usd: 0.5",
  "",
].join("\n");

function makeRun(home: string): { store: RunStore; runId: string } {
  const store = new RunStore(join(home, "runs"));
  const state = store.create("Fix login bug and write tests", "sess-test", home, "auto", 10, "running", "bun test");
  for (let i = 0; i < 4; i++) {
    store.appendEvent(state.run_id, "tool_start", { id: `c${i}`, name: "write_file", args_hash: `h${i}` });
    store.appendEvent(state.run_id, "tool_result", { id: `c${i}`, name: "write_file", ok: true, args_hash: `h${i}` });
  }
  store.appendEvent(state.run_id, "tool_start", { id: "c4", name: "shell", args_hash: "h4" });
  store.appendEvent(state.run_id, "tool_result", { id: "c4", name: "shell", ok: true, args_hash: "h4" });
  store.update(state.run_id, { changed_files: ["src/login.ts"] });
  store.setStatus(state.run_id, "verified");
  return { store, runId: state.run_id };
}

test("batch97: learning Async 记忆/技能/agent 全链与状态机", async () => {
  const home = tmpHome("nyra-b97-learn-");
  try {
    // 记忆：scan 收候选 → approve（证据门）→ publish 进库。
    extractMemoryProposals(home, "sess-1", [{ role: "user", content: "记住，我喜欢深色界面。" }]);
    const { store, runId } = makeRun(home);
    const { draft } = draftSkillFromRun(store, runId, { home, config: {} });
    expect(draft).not.toBeNull();
    const first = await scanLearningAsync(home, "default");
    expect(first.created.map((p) => p.kind).sort()).toEqual(["memory", "skill"]);
    const second = await scanLearningAsync(home, "default");
    expect(second.created).toHaveLength(0); // 已收过不重复
    expect(await listLearningAsync(home, "default")).toHaveLength(2);
    expect(await listLearningAsync(home, "default", { kind: "memory" })).toHaveLength(1);

    const mem = first.created.find((p) => p.kind === "memory")!;
    expect((await getLearningAsync(home, "default", mem.id))?.id).toBe(mem.id);
    expect((await publishLearningAsync(home, "default", mem.id)).ok).toBe(false); // 没批准不能发布
    expect((await approveLearningAsync(home, "default", mem.id)).ok).toBe(true);
    expect((await approveLearningAsync(home, "default", mem.id)).reason).toBe("already-decided");
    const published = await publishLearningAsync(home, "default", mem.id);
    expect(published.ok).toBe(true);
    expect(published.proposal!.published_ref).toMatch(/^memg_/);
    expect((await rejectLearningAsync(home, "default", mem.id)).ok).toBe(false); // 已发布不能拒绝
    expect((await shareLearningAsync(home, "default", mem.id, "不存在的组织")).ok).toBe(false);

    // 技能：approve → publish 安装（verifyDraftAsync/approveDraftAsync 链）。
    const skill = first.created.find((p) => p.kind === "skill")!;
    expect((await approveLearningAsync(home, "default", skill.id)).ok).toBe(true);
    const skillPublished = await publishLearningAsync(home, "default", skill.id);
    expect(skillPublished.ok).toBe(true);
    expect(existsSync(join(home, "skills", `${draft!.name}.md`))).toBe(true);
    expect((await findDraftAsync(home, draft!.name))!.status).toBe("installed");

    // agent：propose → approve（validateOptsAsync）→ publish 落盘。
    const decl = await proposeLearningAsync(home, "default", {
      kind: "agent", title: "只读代码审查员", summary: "帮手声明", source: "review.yaml",
      evidence: [], ref: "review", payload: { text: AGENT_YAML },
    });
    expect((await approveLearningAsync(home, "default", decl.id)).ok).toBe(true);
    expect((await publishLearningAsync(home, "default", decl.id)).ok).toBe(true);
    expect(existsSync(join(home, ".nyra", "agents", "review.yaml"))).toBe(true);

    // reject + remove 状态机。
    const extra = await proposeLearningAsync(home, "default", {
      kind: "memory", title: "另一条", summary: "摘要", source: "会话 x",
      evidence: ["我喜欢深色界面。"], ref: "memp_000000000000",
      payload: { content: "我喜欢深色界面。", evidenceSource: "我喜欢深色界面。" },
    });
    expect((await removeLearningAsync(home, "default", extra.id)).ok).toBe(true); // pending 可删
    const extra2 = await proposeLearningAsync(home, "default", {
      kind: "memory", title: "再一条", summary: "摘要", source: "会话 x",
      evidence: ["我喜欢深色界面。"], ref: "memp_111111111111",
      payload: { content: "我喜欢深色界面。", evidenceSource: "我喜欢深色界面。" },
    });
    expect((await rejectLearningAsync(home, "default", extra2.id)).ok).toBe(true);
    expect((await getLearningAsync(home, "default", extra2.id))?.status).toBe("rejected");

    // 审计只记 id 不记正文。
    const audit = readFileSync(join(home, LEARNING_AUDIT_FILE), "utf-8");
    expect(audit).toContain("learning_published");
    expect(audit).not.toContain("深色界面");
  } finally {
    cleanup(home);
  }
});

test("batch97: learning Async 损坏队列 fail-closed 备份", async () => {
  const home = tmpHome("nyra-b97-learn-corrupt-");
  try {
    mkdirSync(join(home, "learning"), { recursive: true });
    writeFileSync(join(home, "learning", "default.json"), "{损坏", "utf-8");
    await expect(loadLearningBookAsync(home, "default"))
      .rejects.toThrow("学习队列已损坏，已备份到");
    // 原文件被移走备份，不静默重建空队列。
    expect(existsSync(join(home, "learning", "default.json"))).toBe(false);
    expect(readdirSync(join(home, "learning")).some((f) => f.includes(".corrupt-"))).toBe(true);
    // 备份后不存在回空队列（同同步版）。
    expect((await loadLearningBookAsync(home, "default")).proposals).toEqual([]);
  } finally {
    cleanup(home);
  }
});
