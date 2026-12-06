// tests/node/test-skill-library.test.ts — 十年清单第 8 项「Voyager 式技能库沉淀」专项：
// 三层组织（layer 解析/保存/默认）、检索复用（关键词 + 用量加成 + 分层 tiebreak）、
// 原子组合（findAtomicCover / composeSkillSkeleton）、起草分层、验证门、每日入库上限、
// 免疫体检技能库两项检查、CLI（verify/search/layers）。全部 mock-only，不连真实服务、不调模型。
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseSkillText, saveSkillFile, layerOf, skillsByLayer,
  retrieveSkillsForTask, scoreSkillForTask, findAtomicCover, composeSkillSkeleton,
  type Skill,
} from "../../src/skills.ts";
import {
  draftSkillFromRun, verifyDraft, approveDraft, admittedTodayCount,
} from "../../src/skillDrafts.ts";
import { recordSkillUse } from "../../src/skillUsage.ts";
import { RunStore } from "../../src/runs.ts";
import { runImmuneChecks } from "../../src/immune.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeSkill(name: string, opts: { description?: string; keywords?: string[]; layer?: string; path?: string } = {}): Skill {
  return {
    name,
    description: opts.description ?? "",
    when: "",
    keywords: opts.keywords ?? [],
    ...(opts.layer ? { layer: opts.layer as Skill["layer"] } : {}),
    instructions: "按技能做事。",
    path: opts.path ?? `${name}.md`,
  };
}

/** 造一条运行记录：状态 + 若干工具调用事件 + 改动文件。 */
function makeRun(home: string, opts: {
  task: string; status: string;
  toolCalls: { name: string; ok: boolean }[];
  changedFiles?: string[]; verifyCmd?: string | null; verifyPassed?: boolean | null;
}): { store: RunStore; runId: string } {
  const store = new RunStore(join(home, "runs"));
  const state = store.create(opts.task, "sess-test", home, "auto", 10, "running", opts.verifyCmd ?? null);
  opts.toolCalls.forEach((tc, i) => {
    store.appendEvent(state.run_id, "tool_start", { id: `c${i}`, name: tc.name, args_hash: `h${i}` });
    store.appendEvent(state.run_id, "tool_result", { id: `c${i}`, name: tc.name, ok: tc.ok, args_hash: `h${i}` });
  });
  if (opts.changedFiles?.length) store.update(state.run_id, { changed_files: opts.changedFiles });
  if (opts.verifyPassed !== undefined && opts.verifyPassed !== null) {
    store.update(state.run_id, { verify_result: { passed: opts.verifyPassed, exit_code: opts.verifyPassed ? 0 : 1 } });
  }
  store.setStatus(state.run_id, opts.status);
  return { store, runId: state.run_id };
}

function okCalls(n: number, name = "write_file"): { name: string; ok: boolean }[] {
  return Array.from({ length: n }, () => ({ name, ok: true }));
}

const KNOWN_TOOLS = ["write_file", "read_file", "shell", "edit_file"];

// ---- 三层 ----

test("SkillLibraryTest.test_layer_parse_save_default", () => {
  const composite = parseSkillText("---\nname: release-flow\ndescription: 发版\nwhen: 发版时\nkeywords: release\nlayer: composite\n---\n发版步骤。\n", "release-flow.md");
  expect(composite.layer).toBe("composite");
  expect(layerOf(composite)).toBe("composite");
  const pattern = parseSkillText("---\nname: bot-onboard\ndescription: 上线\nwhen: 上线时\nkeywords: onboard\nlayer: pattern\n---\n上线步骤。\n", "bot-onboard.md");
  expect(layerOf(pattern)).toBe("pattern");
  // 没写 layer 的旧技能默认按 atomic 计；写错的值当没写，不抛错。
  const plain = parseSkillText("---\nname: plain\ndescription: 旧技能\nwhen: 以前\nkeywords: x\n---\n做法。\n", "plain.md");
  expect(plain.layer).toBeUndefined();
  expect(layerOf(plain)).toBe("atomic");
  const bad = parseSkillText("---\nname: bad\ndescription: 写错层\nwhen: 以前\nkeywords: x\nlayer: mega\n---\n做法。\n", "bad.md");
  expect(bad.layer).toBeUndefined();
  expect(layerOf(bad)).toBe("atomic");
  // 保存时写 layer 行；不传时不写。
  const home = tmpHome("nyra-lib-layer-");
  const path = saveSkillFile(join(home, "skills"), "release-flow", "发版", "发版时", ["release"], "发版步骤。\n", "composite");
  expect(readFileSync(path, "utf-8")).toContain("layer: composite");
  const path2 = saveSkillFile(join(home, "skills"), "plain2", "旧", "以前", ["x"], "做法。\n");
  expect(readFileSync(path2, "utf-8")).not.toContain("layer:");
});

test("SkillLibraryTest.test_skills_by_layer", () => {
  const grouped = skillsByLayer([
    makeSkill("a-atom", { layer: "atomic" }),
    makeSkill("b-comp", { layer: "composite" }),
    makeSkill("c-pat", { layer: "pattern" }),
    makeSkill("d-plain"),
  ]);
  expect(grouped.atomic.map((s) => s.name)).toEqual(["a-atom", "d-plain"]);
  expect(grouped.composite.map((s) => s.name)).toEqual(["b-comp"]);
  expect(grouped.pattern.map((s) => s.name)).toEqual(["c-pat"]);
});

// ---- 检索复用 ----

test("SkillLibraryTest.test_retrieve_keyword_ranking", () => {
  const skills = [
    makeSkill("debugging", { description: "调试 bug", keywords: ["debug", "bug"] }),
    makeSkill("docs-guide", { description: "写文档", keywords: ["docs"] }),
  ];
  expect(retrieveSkillsForTask("这个 bug 怎么复现和调试", skills, {}, 2).map((s) => s.name)).toEqual(["debugging"]);
  expect(retrieveSkillsForTask("完全不相关的话题天气", skills, {}, 2)).toEqual([]);
  expect(retrieveSkillsForTask("", skills, {}, 2)).toEqual([]);
  expect(retrieveSkillsForTask("bug", skills, {}, 1).map((s) => s.name)).toEqual(["debugging"]);
});

test("SkillLibraryTest.test_retrieve_usage_boost", () => {
  const a = makeSkill("skill-a", { description: "机器人示教", keywords: ["robot"] });
  const b = makeSkill("skill-b", { description: "机器人示教", keywords: ["robot"] });
  // 分数相同（关键词分一样）时，用过的排前面。
  expect(retrieveSkillsForTask("机器人示教", [a, b], {}, 2).map((s) => s.name)).toEqual(["skill-a", "skill-b"]);
  expect(retrieveSkillsForTask("机器人示教", [a, b], { "skill-b": { uses: 3 } }, 2).map((s) => s.name)).toEqual(["skill-b", "skill-a"]);
  // 用量加成上限 +2：用过 10 次的比只用过 1 次的多 1 分。
  expect(scoreSkillForTask("robot", a, 0)).toBe(1);
  expect(scoreSkillForTask("robot", a, 1)).toBe(2);
  expect(scoreSkillForTask("robot", a, 10)).toBe(3);
});

test("SkillLibraryTest.test_retrieve_layer_tiebreak", () => {
  const atom = makeSkill("atom-x", { description: "机器人示教", keywords: ["robot"], layer: "atomic" });
  const comp = makeSkill("comp-x", { description: "机器人示教", keywords: ["robot"], layer: "composite" });
  const pat = makeSkill("pat-x", { description: "机器人示教", keywords: ["robot"], layer: "pattern" });
  // 分数相同：任务模式 > 组合流程 > 原子能力。
  expect(retrieveSkillsForTask("机器人示教", [atom, comp, pat], {}, 3).map((s) => s.name)).toEqual(["pat-x", "comp-x", "atom-x"]);
  // 关键词分压过分层：原子技能关键词分更高时仍排前面。
  const strongAtom = makeSkill("atom-strong", { description: "机器人示教机器人", keywords: ["robot", "示教", "机器人"], layer: "atomic" });
  expect(retrieveSkillsForTask("机器人示教", [strongAtom, pat], {}, 2).map((s) => s.name)).toEqual(["atom-strong", "pat-x"]);
});

// ---- 原子组合 ----

test("SkillLibraryTest.test_find_atomic_cover", () => {
  const skills = [
    makeSkill("read-helper", { keywords: ["read_file"], layer: "atomic" }),
    makeSkill("write-helper", { keywords: ["write_file"], layer: "atomic" }),
    makeSkill("release-flow", { keywords: ["write_file"], layer: "composite" }),
    makeSkill("shell-helper", { keywords: ["shell"], layer: "atomic" }),
  ];
  expect(findAtomicCover(["read_file", "write_file"], skills).map((s) => s.name)).toEqual(["read-helper", "write-helper"]);
  // 组合层技能不进覆盖（只复用原子）；名字命中工具名也算。
  expect(findAtomicCover(["write-helper"], skills).map((s) => s.name)).toEqual(["write-helper"]);
  expect(findAtomicCover([], skills)).toEqual([]);
  expect(findAtomicCover(["no-such-tool"], skills)).toEqual([]);
});

test("SkillLibraryTest.test_compose_skeleton", () => {
  const atoms = [
    makeSkill("read-helper", { description: "读文件" }),
    makeSkill("write-helper", { description: "写文件" }),
  ];
  const text = composeSkillSkeleton(atoms, "my-flow", "读写文件");
  expect(text).toContain("1. 先用技能 read-helper：读文件");
  expect(text).toContain("2. 先用技能 write-helper：写文件");
  expect(text).toContain("组合说明");
});

// ---- 起草分层 ----

test("SkillLibraryTest.test_draft_layer_composite_with_atoms", () => {
  const home = tmpHome("nyra-lib-draft-");
  // 先装一个原子技能，关键词覆盖 write_file。
  const skillsDir = join(home, "skills");
  mkdirSync(skillsDir, { recursive: true });
  writeFileSync(join(skillsDir, "write-helper.md"),
    "---\nname: write-helper\ndescription: 写文件\nwhen: 写文件时\nkeywords: write_file\nlayer: atomic\n---\n写文件。\n", "utf-8");
  const { store, runId } = makeRun(home, {
    task: "Fix login bug and write tests",
    status: "verified",
    toolCalls: [...okCalls(3, "write_file"), ...okCalls(2, "read_file")],
    changedFiles: ["src/login.ts"],
  });
  const { draft } = draftSkillFromRun(store, runId, { home, config: {} });
  expect(draft).not.toBeNull();
  expect(draft!.layer).toBe("composite");
  expect(draft!.atom_skills).toContain("write-helper");
  const md = readFileSync(join(home, "skill-drafts", `${draft!.name}.md`), "utf-8");
  expect(md).toContain("layer: composite");
  expect(md).toContain("## 可复用的原子技能");
  expect(md).toContain("write-helper");
});

test("SkillLibraryTest.test_draft_layer_atomic_single_tool", () => {
  const home = tmpHome("nyra-lib-draft1-");
  const { store, runId } = makeRun(home, {
    task: "Fix login bug",
    status: "verified",
    toolCalls: okCalls(3, "write_file"),
  });
  const { draft } = draftSkillFromRun(store, runId, { home, config: {} });
  expect(draft).not.toBeNull();
  expect(draft!.layer).toBe("atomic");
  expect(draft!.atom_skills).toEqual([]);
  const md = readFileSync(join(home, "skill-drafts", `${draft!.name}.md`), "utf-8");
  expect(md).toContain("layer: atomic");
});

// ---- 验证门 + 批准 + 每日上限 ----

test("SkillLibraryTest.test_verify_unknown_tool_fails", () => {
  const home = tmpHome("nyra-lib-verify-");
  const { store, runId } = makeRun(home, {
    task: "Do something with a fake tool",
    status: "verified",
    toolCalls: okCalls(3, "no_such_tool"),
  });
  const { draft } = draftSkillFromRun(store, runId, { home, config: {} });
  expect(draft).not.toBeNull();
  expect(() => verifyDraft(home, draft!.name, store, { knownTools: KNOWN_TOOLS })).toThrow("不存在");
  expect(() => approveDraft(home, draft!.name, store)).toThrow("还没验证");
});

test("SkillLibraryTest.test_verify_then_approve_installs_with_layer", () => {
  const home = tmpHome("nyra-lib-verify2-");
  const { store, runId } = makeRun(home, {
    task: "Fix login bug and write tests",
    status: "verified",
    toolCalls: [...okCalls(3, "write_file"), ...okCalls(2, "read_file")],
    changedFiles: ["src/login.ts"],
  });
  const { draft } = draftSkillFromRun(store, runId, { home, config: {} });
  const verified = verifyDraft(home, draft!.name, store, { knownTools: KNOWN_TOOLS });
  expect(verified.method).toBe("tools-resolved");
  expect(verified.toolsChecked).toBe(2);
  expect(verified.runVerified).toBeNull();
  const { installedPath } = approveDraft(home, draft!.name, store);
  expect(existsSync(installedPath)).toBe(true);
  expect(readFileSync(installedPath, "utf-8")).toContain("layer: composite");
  const events = store.readEvents(runId);
  expect(events.some((e) => e.type === "skill_draft_verified")).toBe(true);
  const approved = events.find((e) => e.type === "skill_draft_approved");
  expect(approved).toBeTruthy();
  expect(approved!.draft_name).toBe(draft!.name);
});

test("SkillLibraryTest.test_verify_run_verified_method", () => {
  const home = tmpHome("nyra-lib-verify3-");
  const { store, runId } = makeRun(home, {
    task: "Fix login bug and write tests",
    status: "verified",
    toolCalls: okCalls(5, "write_file"),
    verifyCmd: "bun test",
    verifyPassed: true,
  });
  const { draft } = draftSkillFromRun(store, runId, { home, config: {} });
  const verified = verifyDraft(home, draft!.name, store, { knownTools: KNOWN_TOOLS });
  expect(verified.method).toBe("tools-resolved+run-verified");
  expect(verified.runVerified).toBe(true);
});

test("SkillLibraryTest.test_approve_without_verify_throws", () => {
  const home = tmpHome("nyra-lib-verify4-");
  const { store, runId } = makeRun(home, {
    task: "Fix login bug",
    status: "verified",
    toolCalls: okCalls(3, "write_file"),
  });
  const { draft } = draftSkillFromRun(store, runId, { home, config: {} });
  expect(() => approveDraft(home, draft!.name, store)).toThrow("还没验证");
});

test("SkillLibraryTest.test_daily_admit_cap", () => {
  const home = tmpHome("nyra-lib-cap-");
  const config = { skill_sedimentation: { max_admits_per_day: 2 } };
  const approveOne = (task: string): string => {
    const { store, runId } = makeRun(home, { task, status: "verified", toolCalls: okCalls(3, "write_file") });
    const { draft } = draftSkillFromRun(store, runId, { home, config: {} });
    verifyDraft(home, draft!.name, store, { knownTools: KNOWN_TOOLS });
    approveDraft(home, draft!.name, store, { config });
    return runId;
  };
  approveOne("Fix login bug one");
  approveOne("Fix login bug two");
  expect(admittedTodayCount(home)).toBe(2);
  // 第三个：验证能过，批准撞上限。
  const { store, runId } = makeRun(home, { task: "Fix login bug three", status: "verified", toolCalls: okCalls(3, "write_file") });
  const { draft } = draftSkillFromRun(store, runId, { home, config: {} });
  verifyDraft(home, draft!.name, store, { knownTools: KNOWN_TOOLS });
  expect(() => approveDraft(home, draft!.name, store, { config })).toThrow("每天上限");
  expect(store.readEvents(runId).some((e) => e.type === "skill_admit_capped")).toBe(true);
  const capped = store.readEvents(runId).find((e) => e.type === "skill_admit_capped");
  expect(capped!.limit).toBe(2);
  expect(capped!.admitted_today).toBe(2);
});

// ---- 免疫体检技能库检查 ----

test("SkillLibraryTest.test_immune_corrupt_drafts_ledger_fails", () => {
  const home = tmpHome("nyra-lib-immune-");
  writeFileSync(join(home, "skill-drafts.json"), "{not json", "utf-8");
  const report = runImmuneChecks(home);
  const ledger = report.checks.find((c) => c.id === "skill-drafts-ledger");
  expect(ledger).toBeTruthy();
  expect(ledger!.ok).toBe(false);
  expect(report.allOk).toBe(false);
  const audit = report.checks.find((c) => c.id === "skill-admission-audit");
  expect(audit).toBeTruthy();
  expect(audit!.ok).toBe(false);
  // 损坏的账本已被备份（加载器 fail-closed），原文件不在了。
  expect(existsSync(join(home, "skill-drafts.json"))).toBe(false);
});

test("SkillLibraryTest.test_immune_admission_audit_counts", () => {
  const home = tmpHome("nyra-lib-immune2-");
  // 一个经批准入库的技能 + 一个手动放的技能。
  const { store, runId } = makeRun(home, {
    task: "Fix login bug and write tests",
    status: "verified",
    toolCalls: okCalls(5, "write_file"),
    changedFiles: ["src/login.ts"],
  });
  const { draft } = draftSkillFromRun(store, runId, { home, config: {} });
  verifyDraft(home, draft!.name, store, { knownTools: KNOWN_TOOLS });
  approveDraft(home, draft!.name, store);
  const skillsDir = join(home, "skills");
  writeFileSync(join(skillsDir, "manual-skill.md"),
    "---\nname: manual-skill\ndescription: 手动放的\nwhen: 手动\nkeywords: manual\n---\n手动做法。\n", "utf-8");
  const report = runImmuneChecks(home);
  const audit = report.checks.find((c) => c.id === "skill-admission-audit");
  expect(audit).toBeTruthy();
  expect(audit!.ok).toBe(true);
  expect(audit!.detail).toContain("经批准入库 1 个");
  expect(audit!.detail).toContain("其他来源（手动 / save_skill 工具 / 市场安装）1 个");
  expect(audit!.detail).toContain("manual-skill");
  const ledger = report.checks.find((c) => c.id === "skill-drafts-ledger");
  expect(ledger!.ok).toBe(true);
  expect(ledger!.detail).toContain("待批准 0 个");
});

test("SkillLibraryTest.test_immune_clean_home_skill_checks_ok", () => {
  const home = tmpHome("nyra-lib-immune3-");
  const report = runImmuneChecks(home);
  const ledger = report.checks.find((c) => c.id === "skill-drafts-ledger");
  expect(ledger!.ok).toBe(true);
  expect(ledger!.detail).toContain("0 条草稿");
  const audit = report.checks.find((c) => c.id === "skill-admission-audit");
  expect(audit!.ok).toBe(true);
  expect(audit!.detail).toBe("没有已装技能");
});

// ---- CLI ----

test("SkillLibraryTest.test_cli_search_and_layers", () => {
  const home = tmpHome("nyra-lib-cli-");
  const nyraHome = join(home, ".nyra");
  mkdirSync(join(nyraHome, "skills"), { recursive: true });
  writeFileSync(join(nyraHome, "skills", "zqx-helper.md"),
    "---\nname: zqx-helper\ndescription: 机器人示教助手\nwhen: 示教时\nkeywords: zqx-robot\nlayer: atomic\n---\n按示教做事。\n", "utf-8");
  recordSkillUse(nyraHome, "zqx-helper");
  const run = (args: string[]) => spawnSync("bun", ["run", "src/cli.ts", ...args], {
    cwd: process.cwd(),
    env: { ...process.env, HOME: home, NYRA_HOME: nyraHome, NYRA_LANG: "zh" },
    encoding: "utf-8", timeout: 60000,
  });
  const search = run(["skills", "search", "zqx-robot"]);
  expect(search.status).toBe(0);
  expect(search.stdout ?? "").toContain("zqx-helper");
  expect(search.stdout ?? "").toContain("[atomic]");
  const noHit = run(["skills", "search", "完全不相关的词 zzzqqq"]);
  expect(noHit.status).toBe(0);
  expect(noHit.stdout ?? "").toContain("没有匹配");
  const layers = run(["skills", "layers"]);
  expect(layers.status).toBe(0);
  expect(layers.stdout ?? "").toContain("原子能力");
  expect(layers.stdout ?? "").toContain("zqx-helper");
  const status = run(["skills", "status"]);
  expect(status.status).toBe(0);
  expect(status.stdout ?? "").toContain("每天入库上限：5 个");
  expect(status.stdout ?? "").toContain("今日已入库 0 个");
  expect(status.stdout ?? "").toContain("分层：");
  expect(run(["skills", "search"]).status).toBe(2);
  expect(run(["skills", "verify"]).status).toBe(2);
});
