// tests/node/test-batch58-system-budget.test.ts — 第 58 批守卫：
// system 段总量硬截。超预算按 trimOrder 低→高截非保护段（行边界、
// 保留段头、截断说明计入预算）、保护段完整、摘要数字对账、
// 保护段 alone 超限抛错、不超预算逐字原样。全部确定性断言。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assembleSystemPrompt, systemBudgetChars, SystemBudgetError,
  SYSTEM_BUDGET_ENV_NAME, type SystemPromptSegment,
} from "../../src/systemBudget.ts";
import { Agent, SYSTEM_PROMPT_BASE, MODE_NOTES } from "../../src/agent.ts";
import {
  loadAgentsMd, loadAgentsMdSections, PROJECT_AGENTS_MD_HEADER,
} from "../../src/memory.ts";

function seg(
  id: string, trimOrder: number, text: string, isProtected = false,
): SystemPromptSegment {
  return { id, label: `段${id}`, protected: isProtected, trimOrder, text };
}

/** 段头 + n 行可辨识正文（每行约 45 字）。 */
function body(id: string, lines: number): string {
  const rows = [`## ${id} 段头`];
  for (let i = 0; i < lines; i++) rows.push(`${id}-line-${i}-${"x".repeat(30)}`);
  return rows.join("\n");
}

function withEnv(value: string | undefined, fn: () => void): void {
  const prev = process.env[SYSTEM_BUDGET_ENV_NAME];
  if (value === undefined) delete process.env[SYSTEM_BUDGET_ENV_NAME];
  else process.env[SYSTEM_BUDGET_ENV_NAME] = value;
  try {
    fn();
  } finally {
    if (prev === undefined) delete process.env[SYSTEM_BUDGET_ENV_NAME];
    else process.env[SYSTEM_BUDGET_ENV_NAME] = prev;
  }
}

/** 第 82 批：buildSystemPrompt 同步版退役，agent 集成两测走 async 版。 */
async function withEnvAsync(value: string | undefined, fn: () => Promise<void>): Promise<void> {
  const prev = process.env[SYSTEM_BUDGET_ENV_NAME];
  if (value === undefined) delete process.env[SYSTEM_BUDGET_ENV_NAME];
  else process.env[SYSTEM_BUDGET_ENV_NAME] = value;
  try {
    await fn();
  } finally {
    if (prev === undefined) delete process.env[SYSTEM_BUDGET_ENV_NAME];
    else process.env[SYSTEM_BUDGET_ENV_NAME] = prev;
  }
}

test("Batch58.test_system_budget_env_default_clamp_invalid", () => {
  withEnv(undefined, () => expect(systemBudgetChars()).toBe(131072));
  withEnv("20000", () => expect(systemBudgetChars()).toBe(20000));
  withEnv("100", () => expect(systemBudgetChars()).toBe(16384));
  withEnv("99999999", () => expect(systemBudgetChars()).toBe(1000000));
  withEnv("abc", () => expect(systemBudgetChars()).toBe(131072));
  withEnv("20000.5", () => expect(systemBudgetChars()).toBe(131072));
});

test("Batch58.test_under_budget_verbatim_no_summary", () => {
  const segments = [
    seg("base", Number.POSITIVE_INFINITY, "基础指令第一行\n第二行", true),
    seg("mode", Number.POSITIVE_INFINITY, "", true), // 空段也保留连接符
    seg("style", 10, body("style", 5)),
  ];
  const expected = segments.map((s) => s.text).join("\n\n");
  expect(assembleSystemPrompt(segments, expected.length)).toBe(expected);
  expect(assembleSystemPrompt(segments, expected.length + 1000)).toBe(expected);
  expect(assembleSystemPrompt(segments, expected.length)).not.toContain("预算摘要");
  expect(assembleSystemPrompt([], 100)).toBe("");
});

test("Batch58.test_trim_lowest_first_others_untouched", () => {
  const base = seg("base", Number.POSITIVE_INFINITY, body("base", 2), true);
  const style = seg("style", 10, body("style", 50));
  const repoMap = seg("repoMap", 20, body("repoMap", 50));
  const memory = seg("memory", 60, body("memory", 50));
  const segments = [base, style, repoMap, memory];
  const originalTotal = segments.map((s) => s.text).join("\n\n").length;
  const budget = originalTotal - 500;
  const out = assembleSystemPrompt(segments, budget);

  expect(out.length).toBeLessThanOrEqual(budget);
  // 保护段与高 trimOrder 段逐字完整，只有最低的 style 被截。
  expect(out).toContain(base.text);
  expect(out).toContain(repoMap.text);
  expect(out).toContain(memory.text);
  expect(out).not.toContain(style.text);
  expect(out).toContain("## style 段头");
  expect(out).toContain("style-line-0-");
  expect(out).not.toContain("style-line-49-");
  // 截断说明明示全文/注入字数与计入预算；注入前缀止于行边界。
  const note = out.match(/已截断：全文(\d+)字，只注入前(\d+)字；本说明计入总量预算 NYRA_LIMIT_SYSTEM_CHARS/);
  expect(note).not.toBeNull();
  const full = Number(note?.[1]);
  const kept = Number(note?.[2]);
  expect(full).toBe(style.text.length);
  expect(kept).toBeLessThan(full);
  expect(out).toContain(style.text.slice(0, kept));
  expect(style.text[kept]).toBe("\n");
});

test("Batch58.test_trim_sacrifices_low_segments_to_header_before_higher", () => {
  const base = seg("base", Number.POSITIVE_INFINITY, body("base", 1), true);
  const style = seg("style", 10, body("style", 30));
  const repoMap = seg("repoMap", 20, body("repoMap", 30));
  const memory = seg("memory", 60, body("memory", 30));
  const out = assembleSystemPrompt([base, style, repoMap, memory], 1600);

  expect(out.length).toBeLessThanOrEqual(1600);
  expect(out).toContain(base.text);
  // style、repoMap 先被截到只剩段头行 + 说明，正文行全没；
  // memory 只被部分截断（早期行还在、晚期行没了）。
  expect(out).toContain("## style 段头");
  expect(out).not.toContain("style-line-0-");
  expect(out).toContain("## repoMap 段头");
  expect(out).not.toContain("repoMap-line-0-");
  expect(out).toContain("## memory 段头");
  expect(out).toContain("memory-line-0-");
  expect(out).not.toContain("memory-line-29-");
});

test("Batch58.test_summary_numbers_reconcile", () => {
  const segments = [
    seg("base", Number.POSITIVE_INFINITY, body("base", 2), true),
    seg("style", 10, body("style", 40)),
    seg("memory", 60, body("memory", 40)),
  ];
  const originalTotal = segments.map((s) => s.text).join("\n\n").length;
  const budget = originalTotal - 800;
  const out = assembleSystemPrompt(segments, budget);
  expect(out.length).toBeLessThanOrEqual(budget);

  const summaryStart = out.indexOf("## 系统提示预算摘要");
  expect(summaryStart).toBeGreaterThan(0);
  const summary = out.slice(summaryStart);
  expect(summary).toContain(`${SYSTEM_BUDGET_ENV_NAME}=${budget}`);
  expect(summary).toContain("本摘要本身计入总量预算");
  // 每段原始→保留：原始与段长一致；保留合计 + 连接符 + 摘要 = 总长。
  const rows = [...summary.matchAll(/^- .+（(\w+)(?:，保护)?）：(\d+) → (\d+) 字$/gm)];
  expect(rows.map((r) => r[1])).toEqual(["base", "style", "memory"]);
  let retainedSum = 0;
  for (const [i, row] of rows.entries()) {
    expect(Number(row[2])).toBe(segments[i]?.text.length);
    retainedSum += Number(row[3]);
  }
  expect(Number(rows[0]?.[3])).toBe(segments[0]?.text.length); // 保护段保留=原始
  expect(Number(rows[1]?.[3])).toBeLessThan(segments[1]?.text.length ?? 0);
  expect(retainedSum + 2 * segments.length + summary.length).toBe(out.length);
  expect(summary).toContain(`- 合计：${originalTotal} → ${out.length} 字（预算 ${budget} 字）`);
});

test("Batch58.test_protected_alone_over_budget_throws", () => {
  const segments = [
    seg("base", Number.POSITIVE_INFINITY, body("base", 100), true),
    seg("agentsMdGlobal", Number.POSITIVE_INFINITY, body("agentsMdGlobal", 100), true),
    seg("style", 10, body("style", 5)),
  ];
  let err: unknown = null;
  try {
    assembleSystemPrompt(segments, 1000);
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(SystemBudgetError);
  const message = (err as Error).message;
  expect(message).toContain("保护段 alone");
  expect(message).toContain(SYSTEM_BUDGET_ENV_NAME);
  // 列各段字数。
  for (const s of segments) {
    expect(message).toContain(s.id);
    expect(message).toContain(`${s.text.length} 字`);
  }
});

test("Batch58.test_single_line_segment_hard_cut_fallback", () => {
  // 单行段无行边界：行边界阶段无能为力时极端兜底硬切，总量仍守闸。
  const base = seg("base", Number.POSITIVE_INFINITY, "保护段", true);
  const blob = seg("recall", 30, "y".repeat(5000));
  const out = assembleSystemPrompt([base, blob], 800);
  expect(out.length).toBeLessThanOrEqual(800);
  expect(out).toContain("保护段");
  expect(out).toContain("已截断：全文5000字，只注入前");
  expect(out).toContain("## 系统提示预算摘要");
});

test("Batch58.test_agent_wiring_trim_order_and_protection", () => {
  // 锁 agent.ts 接线：保护集合与非保护 trimOrder 序（第 58 批定版）。
  const src = readFileSync(join(import.meta.dir, "../../src/agent.ts"), "utf-8");
  const found = new Map<string, { isProtected: boolean; trimOrder: string }>();
  for (const m of src.matchAll(/id: "(\w+)", label: "[^"]*", protected: (true|false), trimOrder: ([\d.]+|Number\.POSITIVE_INFINITY)/g)) {
    found.set(m[1] as string, { isProtected: m[2] === "true", trimOrder: m[3] as string });
  }
  // 第 59 批：全局 AGENTS 仍保护，项目 AGENTS 拆为非保护 65
  // （高于记忆 60、低于技能索引 70）。
  const expectedProtected = ["base", "mode", "systemInstructions", "soul", "agentsMdGlobal"];
  for (const id of expectedProtected) {
    expect(found.get(id)?.isProtected).toBe(true);
  }
  const expectedOrder: Record<string, string> = {
    style: "10", repoMap: "20", recall: "30", activeMemory: "40",
    semanticFacts: "50", memory: "60", agentsMdProject: "65",
    skillIndex: "70", skillFull: "80",
    deferred: "90", backend: "100", poppy: "100",
  };
  for (const [id, order] of Object.entries(expectedOrder)) {
    expect(found.get(id)?.isProtected).toBe(false);
    expect(found.get(id)?.trimOrder).toBe(order);
  }
  expect(found.size).toBe(expectedProtected.length + Object.keys(expectedOrder).length);
});

test("Batch58.test_agent_build_system_prompt_budget_integration", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra58-home-"));
  const workdir = mkdtempSync(join(tmpdir(), "nyra58-wd-"));
  const recall = body("recall", 700); // 约 3 万字，顶破最小预算 16384
  const provider = { name: "fake", model: "fake-1" };
  const agent = new Agent(provider as never, {
    workdir, home, mode: "auto", skillsDirs: [], recallNote: recall,
  });
  // 正常预算：无摘要、段序与旧版一致（BASE 与 MODE 逐字打头）。
  await withEnvAsync(undefined, async () => {
    const out = await agent.buildSystemPromptAsync("做点事");
    expect(out.startsWith(`${SYSTEM_PROMPT_BASE}\n\n${MODE_NOTES.auto}`)).toBe(true);
    expect(out).toContain(recall);
    expect(out).not.toContain("系统提示预算摘要");
  });
  // 最小预算：总量守闸、保护段完整、recall 被截并有摘要。
  await withEnvAsync("16384", async () => {
    const out = await agent.buildSystemPromptAsync("做点事");
    expect(out.length).toBeLessThanOrEqual(16384);
    expect(out).toContain(SYSTEM_PROMPT_BASE);
    expect(out).toContain(MODE_NOTES.auto as string);
    expect(out).toContain("## recall 段头");
    expect(out).not.toContain("recall-line-699-");
    expect(out).toContain("已截断：全文");
    expect(out).toContain(`## 系统提示预算摘要（${SYSTEM_BUDGET_ENV_NAME}=16384）`);
    expect(out).toContain("（recall）：");
  });
  // 保护段（独立身份）alone 超最小预算：抛错而非静默截断。
  const guarded = new Agent(provider as never, {
    workdir, home, mode: "auto", skillsDirs: [],
    systemInstructions: "指".repeat(20000),
  });
  await withEnvAsync("16384", async () => {
    await expect(guarded.buildSystemPromptAsync("做点事")).rejects.toThrow(SystemBudgetError);
    await expect(guarded.buildSystemPromptAsync("做点事")).rejects.toThrow(SYSTEM_BUDGET_ENV_NAME);
  });
});

// ---- 第 59 批：AGENTS.md 全局/项目拆分 ----

test("Batch59.test_load_agents_md_sections_split_and_merged_verbatim", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra59-home-"));
  const workdir = mkdtempSync(join(tmpdir(), "nyra59-wd-"));
  // 两层都在：拆分字段精确，合并版与拆分前逐字一致。
  writeFileSync(join(home, "AGENTS.md"), "全局规则行\n");
  writeFileSync(join(workdir, "AGENTS.md"), "项目规则行\n");
  const both = loadAgentsMdSections(workdir, home);
  expect(both.global).toBe("# 全局说明（~/.nyra/AGENTS.md）\n全局规则行\n");
  expect(both.project).toBe(PROJECT_AGENTS_MD_HEADER + "项目规则行\n");
  expect(loadAgentsMd(workdir, home)).toBe(`${both.global}\n\n${both.project}`);
  // 只有全局 / 只有项目 / 都没有。
  const emptyWd = mkdtempSync(join(tmpdir(), "nyra59-wd2-"));
  expect(loadAgentsMdSections(emptyWd, home)).toEqual({ global: both.global, project: "" });
  expect(loadAgentsMd(emptyWd, home)).toBe(both.global);
  const emptyHome = mkdtempSync(join(tmpdir(), "nyra59-home2-"));
  expect(loadAgentsMdSections(workdir, emptyHome)).toEqual({ global: "", project: both.project });
  expect(loadAgentsMd(workdir, emptyHome)).toBe(both.project);
  expect(loadAgentsMdSections(emptyWd, emptyHome)).toEqual({ global: "", project: "" });
  expect(loadAgentsMd(emptyWd, emptyHome)).toBe("");
  // workdir 与全局目录重合：只算全局层，不重复注入同一文件。
  expect(loadAgentsMdSections(home, home)).toEqual({ global: both.global, project: "" });
  expect(loadAgentsMd(home, home)).toBe(both.global);
});

test("Batch59.test_load_agents_md_sections_symlink_and_cap_stay_in_project", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra59-home-"));
  const workdir = mkdtempSync(join(tmpdir(), "nyra59-wd-"));
  writeFileSync(join(home, "AGENTS.md"), "全局规则行\n");
  // 项目层软链拒载：拒绝说明进 project 字段，指向内容不进任何一层。
  const secret = join(home, "secret.txt");
  writeFileSync(secret, "不应注入的内容\n");
  try {
    symlinkSync(secret, join(workdir, "AGENTS.md"));
  } catch {
    return; // 平台不允许建软链（如 Windows 无权限）：本项跳过
  }
  const linked = loadAgentsMdSections(workdir, home);
  expect(linked.global).toContain("全局规则行");
  expect(linked.project).toContain("已拒绝加载");
  expect(linked.project).not.toContain("不应注入的内容");
  expect(loadAgentsMd(workdir, home)).toBe(`${linked.global}\n\n${linked.project}`);
});

test("Batch59.test_project_cap_applies_to_project_section_only", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra59-home-"));
  const workdir = mkdtempSync(join(tmpdir(), "nyra59-wd-"));
  writeFileSync(join(home, "AGENTS.md"), "全局规则行\n");
  writeFileSync(join(workdir, "AGENTS.md"), "项".repeat(9000));
  const { global, project } = loadAgentsMdSections(workdir, home);
  expect(global).toBe("# 全局说明（~/.nyra/AGENTS.md）\n全局规则行\n");
  expect(project.startsWith(PROJECT_AGENTS_MD_HEADER)).toBe(true);
  expect(project).toContain("项目 AGENTS.md 已截断：全文 9000 字符，只注入前 8000 字符");
  expect(project.length).toBeLessThan(PROJECT_AGENTS_MD_HEADER.length + 8100);
});

test("Batch59.test_split_under_budget_verbatim_and_trim_order_65", () => {
  const base = seg("base", Number.POSITIVE_INFINITY, body("base", 1), true);
  const global = seg("agentsMdGlobal", Number.POSITIVE_INFINITY, body("agentsMdGlobal", 2), true);
  const project = seg("agentsMdProject", 65, body("agentsMdProject", 30));
  const skillIndex = seg("skillIndex", 70, body("skillIndex", 30));
  const memory = seg("memory", 60, body("memory", 30));
  const segments = [base, global, project, skillIndex, memory];
  // 不超预算：与旧合并段（全局+"\n\n"+项目 为一段）逐字一致。
  const merged = seg("agentsMd", Number.POSITIVE_INFINITY, `${global.text}\n\n${project.text}`, true);
  const oldJoin = [base, merged, skillIndex, memory].map((s) => s.text).join("\n\n");
  expect(assembleSystemPrompt(segments, oldJoin.length)).toBe(oldJoin);
  // 超预算：记忆（60）先截到段头，项目层（65）其次部分截断，
  // 全局层（保护）与技能索引（70）逐字完整。
  const out = assembleSystemPrompt(segments, 2800);
  expect(out.length).toBeLessThanOrEqual(2800);
  expect(out).toContain(global.text);
  expect(out).toContain(skillIndex.text);
  expect(out).toContain("## memory 段头");
  expect(out).not.toContain("memory-line-0-");
  expect(out).toContain("## agentsMdProject 段头");
  expect(out).toContain("agentsMdProject-line-0-");
  expect(out).not.toContain("agentsMdProject-line-29-");
  expect(out).toContain("（agentsMdGlobal，保护）：");
  expect(out).toContain("（agentsMdProject）：");
});

test("Batch59.test_agent_project_trimmed_global_kept_and_global_alone_throws", async () => {
  const home = mkdtempSync(join(tmpdir(), "nyra59-home-"));
  const workdir = mkdtempSync(join(tmpdir(), "nyra59-wd-"));
  const globalLines = Array.from({ length: 250 }, (_, i) => `全局规则-${i}-${"g".repeat(30)}`);
  writeFileSync(join(home, "AGENTS.md"), globalLines.join("\n") + "\n");
  const projectLines = Array.from({ length: 400 }, (_, i) => `项目规则-${i}-${"p".repeat(30)}`);
  writeFileSync(join(workdir, "AGENTS.md"), projectLines.join("\n") + "\n");
  const provider = { name: "fake", model: "fake-1" };
  const agent = new Agent(provider as never, {
    workdir, home, mode: "auto", skillsDirs: [], recallNote: body("recall", 700),
  });
  const merged = loadAgentsMd(workdir, home);
  // 正常预算：全局+项目以旧合并形态连续出现（逐字兼容）、无摘要。
  await withEnvAsync(undefined, async () => {
    const out = await agent.buildSystemPromptAsync("做点事");
    expect(out).toContain(merged);
    expect(out).not.toContain("系统提示预算摘要");
  });
  // 最小预算：recall（30）先截、项目层（65）再截，全局层逐字
  // 完整且不抛错——项目层不再占保护额度（旧合并段此时会因保护
  // 段合计超限抛错）。
  await withEnvAsync("16384", async () => {
    const out = await agent.buildSystemPromptAsync("做点事");
    expect(out.length).toBeLessThanOrEqual(16384);
    expect(out).toContain(loadAgentsMdSections(workdir, home).global);
    expect(out).toContain("# 项目说明（AGENTS.md，仓库/项目文件自述）");
    expect(out).not.toContain("项目规则-150-");
    expect(out).toContain("（agentsMdGlobal，保护）：");
    expect(out).toContain("（agentsMdProject）：");
    const globalRow = out.match(/（agentsMdGlobal，保护）：(\d+) → (\d+) 字/);
    expect(globalRow).not.toBeNull();
    expect(globalRow?.[1]).toBe(globalRow?.[2]); // 全局保留=原始
  });
  // 全局层 alone 超最小预算：仍显式抛错，不静默截机主规则。
  writeFileSync(join(home, "AGENTS.md"), "全".repeat(20000));
  await withEnvAsync("16384", async () => {
    await expect(agent.buildSystemPromptAsync("做点事")).rejects.toThrow(SystemBudgetError);
    await expect(agent.buildSystemPromptAsync("做点事")).rejects.toThrow("agentsMdGlobal");
  });
});
