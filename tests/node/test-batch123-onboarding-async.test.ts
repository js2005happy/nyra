// tests/node/test-batch123-onboarding-async.test.ts — 第 123 批。
// 钉住：onboarding 账本/技能包/模板包 async 双生，handleInit/
// handleTemplates/handleWake/deliverReadyBriefingAsync 全切双生；
// soul saveSoul/listSoulAgents 与 memory tenet 索引 async 双生；
// 文案/0600/损坏指纹备份与同步版逐字一致；同步版保留不删。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyInitPlanAsync, buildInitPlan, checkSkillsAvailableAsync,
  deliverReadyBriefingAsync, exportRoleTemplateAsync, findRoleTemplate,
  installRoleSkillsAsync, listCustomTemplatesAsync, loadCustomTemplateAsync,
  loadOnboarding, loadOnboardingAsync, onboardingExistsAsync,
  saveCustomTemplateAsync, saveOnboardingAsync,
} from "../../src/onboarding.ts";
import { listSoulAgentsAsync, loadSoulAsync, saveSoulAsync, defaultSoul } from "../../src/soul.ts";
import { buildTenetIndexAsync, findTenetByIdAsync } from "../../src/memory.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const REPO_SKILLS = join(root, "skills");
const tmpHome = (tag: string) => mkdtempSync(join(tmpdir(), `nyra-b123-${tag}-`));

test("batch123: applyInitPlanAsync 写 Soul/技能/账本，缺文件什么都不写", async () => {
  const home = tmpHome("apply");
  const home2 = tmpHome("bad");
  try {
    const plan = buildInitPlan({ name: "阿研", role: "researcher" });
    const { installed } = await applyInitPlanAsync(home, plan, { skillsSrcDir: REPO_SKILLS });
    expect(installed).toEqual(plan.skills);
    expect(await onboardingExistsAsync(home)).toBe(true);
    const record = await loadOnboardingAsync(home);
    expect(record?.role).toBe("researcher");
    expect(loadOnboarding(home)?.agent).toBe("default");
    expect((await loadSoulAsync(home, "default")).identity.name).toBe("阿研");
    if (process.platform !== "win32") {
      expect(statSync(join(home, "onboarding.json")).mode & 0o777).toBe(0o600);
    }
    const bad = { ...buildInitPlan({ role: "assistant" }), skills: ["no-such-skill"] };
    await expect(applyInitPlanAsync(home2, bad, { skillsSrcDir: REPO_SKILLS })).rejects.toThrow("缺文件");
    expect(await onboardingExistsAsync(home2)).toBe(false);
    expect(await checkSkillsAvailableAsync(["no-such-skill"], { skillsSrcDir: REPO_SKILLS })).toEqual(["no-such-skill"]);
    const again = await installRoleSkillsAsync(home, ["web-research"], { skillsSrcDir: REPO_SKILLS });
    expect(again.skipped).toEqual(["web-research"]);
  } finally { rmSync(home, { recursive: true, force: true }); rmSync(home2, { recursive: true, force: true }); }
});

test("batch123: 账本损坏 async 先备份再抛、文案逐字", async () => {
  const home = tmpHome("corrupt");
  try {
    await saveOnboardingAsync(home, {
      version: 1, agent: "default", completed_at: "2026-12-17T00:00:00.000Z",
      name: "Nyra", role: "custom", template_id: null, skills_installed: [],
      skills_skipped: [], briefing_pending: true, briefing_delivered_at: null,
      last_briefing: null, source: "init",
    });
    writeFileSync(join(home, "onboarding.json"), "{bad");
    await expect(loadOnboardingAsync(home)).rejects.toThrow("入职账本损坏");
    expect(readdirSync(home).some((f) => f.includes(".corrupt-"))).toBe(true);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch123: 自定义模板 async 往返 + 导出拒绝覆盖", async () => {
  const home = tmpHome("tpl");
  try {
    const pack = { ...findRoleTemplate("assistant")!, id: "helper3", name: "帮手三号" };
    await saveCustomTemplateAsync(home, pack);
    expect((await listCustomTemplatesAsync(home)).map((c) => c.id)).toContain("helper3");
    expect((await loadCustomTemplateAsync(home, "helper3"))?.name).toBe("帮手三号");
    await expect(saveCustomTemplateAsync(home, pack)).rejects.toThrow("已存在");
    const out = join(home, "out.json");
    expect(await exportRoleTemplateAsync(home, "helper3", out)).toBe(out);
    await expect(exportRoleTemplateAsync(home, "helper3", out)).rejects.toThrow("文件已存在");
    expect(await loadCustomTemplateAsync(home, "nope")).toBeNull();
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch123: soul/tenet async 双生 + 简报 async 收尾", async () => {
  const home = tmpHome("soul");
  try {
    const plan = buildInitPlan({ name: "阿研", role: "researcher" });
    await applyInitPlanAsync(home, plan, { skillsSrcDir: REPO_SKILLS });
    expect(await listSoulAgentsAsync(home)).toEqual(["default"]);
    const idx = await buildTenetIndexAsync(home);
    expect(idx.length).toBe(plan.tenets.length);
    expect((await findTenetByIdAsync(home, idx[0]!.id))?.agent).toBe("default");
    expect(await findTenetByIdAsync(home, "ten_nope")).toBeNull();
    const soul = defaultSoul("second");
    await saveSoulAsync(home, soul);
    expect(await listSoulAgentsAsync(home)).toEqual(["default", "second"]);
    const { text } = await deliverReadyBriefingAsync(home, plan);
    expect(text).toContain("已就绪");
    expect((await loadOnboardingAsync(home))?.briefing_pending).toBe(false);
    expect(existsSync(join(home, "inbox.jsonl"))).toBe(true);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("batch123: 生产 async 路径不再调同步面（源码守卫）", () => {
  const ob = readSrc("src/onboarding.ts");
  for (const name of ["applyInitPlanAsync", "loadOnboardingAsync", "saveOnboardingAsync",
    "installRoleSkillsAsync", "checkSkillsAvailableAsync", "listCustomTemplatesAsync",
    "loadCustomTemplateAsync", "saveCustomTemplateAsync", "exportRoleTemplateAsync",
    "onboardingExistsAsync", "bundledSkillsDirAsync"]) {
    expect(ob, name).toContain(`export async function ${name}(`);
  }
  // handle 段（双生块之后）只走 Async 面
  const tail = ob.slice(ob.indexOf("export async function handleInit"));
  expect(tail).not.toMatch(/\b(?:applyInitPlan|loadOnboarding|listCustomTemplates|loadCustomTemplate|saveCustomTemplate|exportRoleTemplate|recordOnboardingEvent)\(/);
  expect(readSrc("src/soul.ts")).toContain("export async function saveSoulAsync(");
  expect(readSrc("src/memory.ts")).toContain("export async function buildTenetIndexAsync(");
});
