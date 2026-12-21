// tests/node/test-batch98-orgs-drafts-async.test.ts — 第 98 批面 C 守卫。
//
// 97 批残余收口：orgs 锁内 mutate async 化（mutateOrgBookAsync 同一把
// orgs 目录锁、锁内重读合并、changed=false 不落盘）、skillDrafts 其余
// 同步调用方切 async（draft/maybeAuto/reject/archive/sweep 双生 +
// cli/runs/immune）、agentDeclCli 同步命令面切 async（agentDecl
// load/list/remove 双生 + cli agent run）、loadModelCache 其余调用方
// 切 async（cli/modelsCli/doctor/refresh 内部；gateway 同步构造器与
// agentDeclCli/marketplace 同步公开面登记残余）。同步版 @deprecated 不删。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync,
  symlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AccountStore } from "../../src/accounts.ts";
import {
  ORG_OWNER_IDENTITY, addMember, assertNonSsoLoginAllowedAsync, createOrg,
  createOrgAsync, deleteOrg, findOrgForEmailDomainAsync, getOrgAsync,
  listOrgsAsync, loadOrgBookAsync, mutateOrgBookAsync, removeMember,
  saveOrgBookAsync, setMemberRole, setOrgSso,
} from "../../src/orgs.ts";
import { handleOrg } from "../../src/orgCli.ts";
import { recordIsolationViolationAsync, readViolations, setOrgWorkspace } from "../../src/orgSharing.ts";
import {
  archiveDraftAsync, draftSkillFromRunAsync, listDraftsAsync,
  maybeAutoDraftAsync, rejectDraftAsync, sweepStaleSkillsAsync,
  uniqueDraftNameAsync, verifyDraftAsync, approveDraftAsync,
} from "../../src/skillDrafts.ts";
import { RunStore } from "../../src/runs.ts";
import { handleAgentDecl } from "../../src/agentDeclCli.ts";
import {
  listStoredAgentDeclsAsync, loadStoredAgentDeclAsync,
  removeStoredAgentDeclAsync,
} from "../../src/agentDecl.ts";
import { loadModelCacheAsync, refreshModelCache } from "../../src/modelCatalog.ts";
import { handleModels } from "../../src/modelsCli.ts";
import { runImmuneChecksAsync } from "../../src/immune.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (dir: string) => rmSync(dir, { recursive: true, force: true });

test("batch98: orgs/skillDrafts/agentDeclCli/modelCatalog async 面与调用方已切（源码守卫）", () => {
  const orgs = readSrc("src/orgs.ts");
  expect(orgs).toContain("export async function mutateOrgBookAsync<");
  expect(orgs).toContain('withFileLockAsync(resolveNyraHome(home), "orgs"');
  expect(orgs).toContain("const book = await loadOrgBookAsync(home);");
  for (const name of [
    "saveOrgBook", "createOrg", "listOrgs", "getOrg",
    "findOrgForEmailDomain", "assertNonSsoLoginAllowed",
    "appendOrgAudit", "recordOrgEvent",
  ]) {
    expect(orgs, name).toContain(`export function ${name}(`);
    expect(orgs, name).toContain(`export async function ${name}Async(`);
    expect(orgs, name).toContain(`async 路径改用 ${name}Async`);
  }
  // orgs 内部 async 写路径不再走同步 mutate/快照/审计/事件。
  expect(orgs).not.toContain("= mutateOrgBook(home, (book) => {\n    const fresh");
  expect(orgs).not.toContain("findOrg(loadOrgBook(home), orgRef)");

  const drafts = readSrc("src/skillDrafts.ts");
  for (const name of [
    "uniqueDraftName", "draftSkillFromRun", "maybeAutoDraft",
    "rejectDraft", "archiveDraft", "sweepStaleSkills",
  ]) {
    expect(drafts, name).toContain(`export function ${name}(`);
    expect(drafts, name).toContain(`export async function ${name}Async(`);
    expect(drafts, name).toContain(`async 路径改用 ${name}Async`);
  }

  const declCli = readSrc("src/agentDeclCli.ts");
  expect(declCli).toContain("await loadAgentDeclAsync(file, await validateOptsAsync(resolvedHome))");
  expect(declCli).toContain("await listStoredAgentDeclsAsync(");
  expect(declCli).toContain("await removeStoredAgentDeclAsync(");
  expect(declCli).not.toContain("readFileSync");
  expect(declCli).not.toContain("validateOpts(resolvedHome)");
  const decl = readSrc("src/agentDecl.ts");
  for (const name of ["loadAgentDecl", "loadStoredAgentDecl", "listStoredAgentDecls", "removeStoredAgentDecl"]) {
    expect(decl, name).toContain(`export function ${name}(`);
    expect(decl, name).toContain(`export async function ${name}Async(`);
  }

  // 调用方已切。
  const cli = readSrc("src/cli.ts");
  expect(cli).toContain("await mod.draftSkillFromRunAsync(");
  expect(cli).toContain("await mod.sweepStaleSkillsAsync(");
  expect(cli).not.toContain("mod.listDrafts(home)");
  expect(cli).not.toContain("mod.verifyDraft(home");
  expect(cli).not.toContain("loadModelCache(home)");
  expect(cli).toContain("await loadStoredAgentDeclAsync(home, name.trim(), await validateOptsAsync(home))");
  expect(readSrc("src/runs.ts")).toContain("await maybeAutoDraftAsync(home, await loadConfigAsync(home)");
  expect(readSrc("src/immune.ts")).toContain("await loadDraftLedgerAsync(resolveNyraHome(home))");
  expect(readSrc("src/modelsCli.ts")).not.toContain("loadModelCache(home)");
  expect(readSrc("src/doctor.ts")).toContain("cache: await loadModelCacheAsync(home)");
  expect(readSrc("src/modelCatalog.ts")).toContain("const old = await loadModelCacheAsync(opts.home);");
  expect(readSrc("src/orgCli.ts")).toContain("await createOrgAsync(home,");
  expect(readSrc("src/orgCli.ts")).not.toContain("getOrg(home,");
  const sharing = readSrc("src/orgSharing.ts");
  expect(sharing).not.toContain("loadOrgBook(home)");
  expect(sharing).not.toContain("saveOrgBook(home");
  expect(sharing).not.toContain("= getOrg(home,");
  expect(sharing).toContain("await mutateOrgBookAsync(home,");
  expect(readSrc("src/accounts.ts")).toContain("await assertNonSsoLoginAllowedAsync(home, opts);");
  expect(readSrc("src/sso.ts")).toContain("await routeSsoForEmailAsync(home, email);");
  // 登记残余：gateway 同步构造器仍同步读模型缓存（改工厂另批）。
  expect(readSrc("src/gateway.ts")).toContain("cache: loadModelCache(this.home),");
});

test("batch98: orgs async 锁内 mutate 并发串行化、changed=false 不落盘", async () => {
  const home = tmpHome("nyra-b98-org-");
  try {
    const boss = await new AccountStore(home).create({ email: "boss@example.com" });
    const alice = await new AccountStore(home).create({ email: "alice@example.com" });
    const org = await createOrgAsync(home, "研发组", { by: boss.id });
    expect(org.members[0]?.role).toBe("admin");
    expect((await getOrgAsync(home, "研发组")).id).toBe(org.id);
    expect(await listOrgsAsync(home)).toHaveLength(1);

    // 并发同名建组织：async 锁串行化，只有一个成功（锁内重读判重）。
    const results = await Promise.allSettled([
      createOrgAsync(home, "并发组", { by: ORG_OWNER_IDENTITY }),
      createOrgAsync(home, "并发组", { by: ORG_OWNER_IDENTITY }),
      createOrgAsync(home, "并发组", { by: ORG_OWNER_IDENTITY }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(2);
    expect((await listOrgsAsync(home)).filter((o) => o.name === "并发组")).toHaveLength(1);

    // 并发 mutate 各改一字段：锁内重读合并，不互相覆盖。
    await Promise.all([
      mutateOrgBookAsync(home, (book) => {
        book.orgs.find((o) => o.id === org.id)!.description = "新描述";
        return { value: null };
      }),
      mutateOrgBookAsync(home, (book) => {
        book.orgs.find((o) => o.id === org.id)!.private_catalog = true;
        return { value: null };
      }),
    ]);
    const merged = await getOrgAsync(home, org.id);
    expect(merged.description).toBe("新描述");
    expect(merged.private_catalog).toBe(true);

    // changed=false 不落盘；fn 抛错不落盘且锁释放（后续写照常）。
    const before = readFileSync(join(home, "orgs.json"), "utf-8");
    await mutateOrgBookAsync(home, (book) => {
      book.orgs[0]!.description = "不该落盘";
      return { value: null, changed: false };
    });
    expect(readFileSync(join(home, "orgs.json"), "utf-8")).toBe(before);
    await expect(mutateOrgBookAsync(home, () => { throw new Error("锁内失败"); }))
      .rejects.toThrow("锁内失败");
    expect(readFileSync(join(home, "orgs.json"), "utf-8")).toBe(before);

    // 成员全链走 async 锁：开通/改角色/回收/删组织。
    await addMember(home, org.id, alice.id, "member", { by: boss.id });
    expect((await setMemberRole(home, org.id, alice.id, "viewer", { by: boss.id })).role).toBe("viewer");
    await removeMember(home, org.id, alice.id, { by: boss.id });
    expect((await getOrgAsync(home, org.id)).members).toHaveLength(1);
    await deleteOrg(home, org.id, { by: boss.id });
    await expect(getOrgAsync(home, org.id)).rejects.toThrow("没有这个组织");

    // saveOrgBookAsync 同一把锁整表写；同步版兼容仍可用。
    const syncOrg = createOrg(home, "同步组", { by: ORG_OWNER_IDENTITY });
    const book = await loadOrgBookAsync(home);
    book.orgs.find((o) => o.id === syncOrg.id)!.description = "async 整表写";
    await saveOrgBookAsync(home, book);
    expect((await getOrgAsync(home, syncOrg.id)).description).toBe("async 整表写");
    if (process.platform !== "win32") {
      expect(statSync(join(home, "orgs.json")).mode & 0o777).toBe(0o600);
    }
  } finally {
    cleanup(home);
  }
});

test("batch98: orgs SSO async 面与 orgCli 全链", async () => {
  const home = tmpHome("nyra-b98-sso-");
  try {
    expect(await handleOrg(["create", "SSO组"], home)).toBe(0);
    expect(await handleOrg(["list"], home)).toBe(0);
    expect(await handleOrg(["show", "SSO组"], home)).toBe(0);
    const org = await setOrgSso(home, "SSO组", {
      require_sso: true, sso_provider: "okta", sso_domains: ["Example.com"],
      by: ORG_OWNER_IDENTITY,
    });
    expect(org.sso_domains).toEqual(["example.com"]);
    expect((await findOrgForEmailDomainAsync(home, "a@example.com"))?.id).toBe(org.id);
    expect(await findOrgForEmailDomainAsync(home, "a@other.com")).toBeNull();
    expect(await findOrgForEmailDomainAsync(home, "不是邮箱")).toBeNull();
    await expect(assertNonSsoLoginAllowedAsync(home, { email: "a@example.com" }))
      .rejects.toThrow("要求 SSO 登录");
    await assertNonSsoLoginAllowedAsync(home, { email: "a@other.com" });
    expect(await handleOrg(["delete", "SSO组", "--yes"], home)).toBe(0);
    expect(await listOrgsAsync(home)).toHaveLength(0);
  } finally {
    cleanup(home);
  }
});

test("batch98: orgSharing 镜像写进 async 锁、工作区 admin 锁内复核、违规 async 记录", async () => {
  const home = tmpHome("nyra-b98-sharing-");
  const ws = tmpHome("nyra-b98-ws-");
  try {
    const org = await createOrgAsync(home, "共享组", { by: ORG_OWNER_IDENTITY });
    const updated = await setOrgWorkspace(home, org.id, ws, { by: ORG_OWNER_IDENTITY });
    expect(updated.workspace_dir).toBe(ws);
    expect((await getOrgAsync(home, org.id)).workspace_dir).toBe(ws);
    await expect(setOrgWorkspace(home, org.id, ws, { by: "ghost" }))
      .rejects.toThrow("不是 共享组 的管理员");

    await recordIsolationViolationAsync(home, {
      orgId: org.id, accountId: "ghost", what: "memory", detail: "越权写记忆",
    });
    await recordIsolationViolationAsync(home, {
      orgId: org.id, accountId: "ghost", what: "file", detail: "越权读文件",
    });
    const rows = readViolations(home);
    expect(rows).toHaveLength(2); // append 不截断
    expect(rows.map((r) => r.what).sort()).toEqual(["file", "memory"]);
  } finally {
    cleanup(home);
    cleanup(ws);
  }
});

function makeRun(home: string, status = "verified"): { store: RunStore; runId: string } {
  const store = new RunStore(join(home, "runs"));
  const state = store.create("Fix login bug and write tests", "sess-test", home, "auto", 10, "running", "bun test");
  for (let i = 0; i < 5; i++) {
    store.appendEvent(state.run_id, "tool_start", { id: `c${i}`, name: "write_file", args_hash: `h${i}` });
    store.appendEvent(state.run_id, "tool_result", { id: `c${i}`, name: "write_file", ok: true, args_hash: `h${i}` });
  }
  store.update(state.run_id, { changed_files: ["src/login.ts"] });
  store.setStatus(state.run_id, status);
  return { store, runId: state.run_id };
}

test("batch98: skillDrafts Async 起草/验证/批准/拒绝/归档/自动钩子", async () => {
  const home = tmpHome("nyra-b98-draft-");
  try {
    const { store, runId } = makeRun(home);
    const { draft, reason } = await draftSkillFromRunAsync(store, runId, { home, config: {} });
    expect(reason).toBe("");
    expect(draft!.status).toBe("pending");
    expect(await uniqueDraftNameAsync(home, home, draft!.name)).toBe(`${draft!.name}-2`);
    expect(await listDraftsAsync(home)).toHaveLength(1);

    const verified = await verifyDraftAsync(home, draft!.name, store, { knownTools: ["write_file"] });
    expect(verified.method).toBe("tools-resolved");
    const approved = await approveDraftAsync(home, draft!.name, store, { config: {} });
    expect(existsSync(approved.installedPath)).toBe(true);
    await expect(rejectDraftAsync(home, draft!.name, store)).rejects.toThrow("只有 pending");

    // 自动钩子：未开启回 null 不起草；开启起草新名不重名。
    expect(await maybeAutoDraftAsync(home, {}, store, runId)).toBeNull();
    const auto = await maybeAutoDraftAsync(
      home, { skill_sedimentation: { enabled: true } }, store, runId,
    );
    expect(auto).not.toBeNull();
    expect(auto!.name).not.toBe(draft!.name);
    const rejected = await rejectDraftAsync(home, auto!.name, store);
    expect(rejected.status).toBe("rejected");
    const archived = await archiveDraftAsync(home, auto!.name, "不要了", store);
    expect(archived.status).toBe("archived");
    expect(archived.archive_reason).toBe("不要了");

    // 不合资格运行回 reason 不写盘。
    const bad = makeRun(home, "failed");
    const noDraft = await draftSkillFromRunAsync(bad.store, bad.runId, { home, config: {} });
    expect(noDraft.draft).toBeNull();
    expect(noDraft.reason).toContain("只有成功");
  } finally {
    cleanup(home);
  }
});

test("batch98: sweepStaleSkillsAsync 归档旧技能、dryRun 不动盘", async () => {
  const home = tmpHome("nyra-b98-sweep-");
  try {
    const skillsDir = join(home, "skills");
    mkdirSync(skillsDir, { recursive: true });
    const oldPath = join(skillsDir, "old-skill.md");
    writeFileSync(oldPath, "---\nname: old-skill\ndescription: 旧技能\n---\n做法。\n", "utf-8");
    const past = new Date(Date.now() - 90 * 24 * 3600 * 1000);
    utimesSync(oldPath, past, past);
    const freshPath = join(skillsDir, "fresh-skill.md");
    writeFileSync(freshPath, "---\nname: fresh-skill\ndescription: 新技能\n---\n做法。\n", "utf-8");

    const dry = await sweepStaleSkillsAsync(home, { config: {}, dryRun: true });
    expect(dry.archived.map((a) => a.name)).toEqual(["old-skill"]);
    expect(dry.kept).toBe(1);
    expect(existsSync(oldPath)).toBe(true);

    const real = await sweepStaleSkillsAsync(home, { config: {} });
    expect(real.archived.map((a) => a.name)).toEqual(["old-skill"]);
    expect(existsSync(oldPath)).toBe(false);
    expect(existsSync(join(home, "skills-archive", "old-skill.md"))).toBe(true);
    expect(existsSync(freshPath)).toBe(true);
    expect(readFileSync(join(home, "skills-archive.jsonl"), "utf-8")).toContain("old-skill");
    // 目录不存在回空结果。
    const empty = await sweepStaleSkillsAsync(join(home, "nope"), { config: {} });
    expect(empty).toEqual({ archived: [], kept: 0, dryRun: false });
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
  "model: deepseek-flash",
  "",
].join("\n");

test("batch98: agentDeclCli 命令面 async 全链 + 符号链接/坏文件口径", async () => {
  const home = tmpHome("nyra-b98-decl-");
  try {
    const file = join(home, "review.yaml");
    writeFileSync(file, AGENT_YAML, "utf-8");
    expect(await handleAgentDecl(["load", file], home)).toBe(0);
    expect(await handleAgentDecl(["load", file], home)).toBe(1); // 同名须 --yes
    expect(await handleAgentDecl(["load", file, "--yes"], home)).toBe(0);
    expect(await handleAgentDecl(["show", "review"], home)).toBe(0);
    expect(await handleAgentDecl(["list", "--json"], home)).toBe(0);
    expect((await loadStoredAgentDeclAsync(home, "review", {
      knownTools: ["read_file"], readOnlyTools: [], knownModels: ["deepseek-flash"], home,
    })).name).toBe("review");

    // 坏文件进 errors 不破坏整表；符号链接跳过。
    const dir = join(home, ".nyra", "agents");
    writeFileSync(join(dir, "broken.yaml"), "version: [", "utf-8");
    if (process.platform !== "win32") {
      symlinkSync(file, join(dir, "linked.yaml"));
    }
    const listed = await listStoredAgentDeclsAsync(home, {
      knownTools: ["read_file"], readOnlyTools: [], knownModels: ["deepseek-flash"], home,
    });
    expect(listed.decls.map((d) => d.name)).toEqual(["review"]);
    expect(listed.errors.some((e) => e.startsWith("broken.yaml"))).toBe(true);
    if (process.platform !== "win32") {
      expect(listed.errors).toContain("linked.yaml 是符号链接，已跳过");
    }

    expect(await handleAgentDecl(["remove", "review"], home)).toBe(2); // 须 --yes
    expect(await handleAgentDecl(["remove", "review", "--yes"], home)).toBe(0);
    expect(await removeStoredAgentDeclAsync(home, "review")).toBe(false);
    await expect(loadStoredAgentDeclAsync(home, "../x", {
      knownTools: [], readOnlyTools: [], knownModels: [], home,
    })).rejects.toThrow("没有这个声明");
  } finally {
    cleanup(home);
  }
});

test("batch98: loadModelCacheAsync 调用方与 refresh 合并旧缓存", async () => {
  const home = tmpHome("nyra-b98-models-");
  try {
    expect(await loadModelCacheAsync(home)).toBeNull();
    expect(await handleModels(["list"], home)).toBe(0);
    expect(await handleModels(["show", "deepseek-flash"], home)).toBe(0);

    // 旧缓存独有模型在 refresh 后保留（合并口径不变，走 async 读）。
    writeFileSync(join(home, "models.json"), JSON.stringify({
      version: 1, fetchedAt: "2026-11-01T00:00:00.000Z", source: "x",
      models: { "old-only-model": { contextWindow: 12345 } },
    }), "utf-8");
    const fetchFn = async () => new Response(JSON.stringify({
      data: [{ id: "new-model", context_length: 99999, pricing: { prompt: "0.000001", completion: "0.000002" }, top_provider: {} }],
    }), { status: 200, headers: { "content-type": "application/json" } });
    const r = await refreshModelCache({ home, fetchFn: fetchFn as typeof fetch });
    expect(r.fetched).toBe(1);
    expect(r.kept).toBe(2);
    const cache = await loadModelCacheAsync(home);
    expect(cache!.models["old-only-model"]!.contextWindow).toBe(12345);
    expect(cache!.models["new-model"]!.contextWindow).toBe(99999);
    expect(await handleModels(["show", "old-only-model"], home)).toBe(0);
  } finally {
    cleanup(home);
  }
});

test("batch98: immune async 预读草稿账本（损坏备份口径一致）", async () => {
  const home = tmpHome("nyra-b98-immune-");
  try {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "skill-drafts.json"), "{损坏", "utf-8");
    const report = await runImmuneChecksAsync(home);
    const check = report.checks.find((c) => c.id === "skill-drafts-ledger");
    expect(check).toBeDefined();
    expect(check!.ok).toBe(false);
    expect(check!.detail).toContain("草稿账本损坏");
    // 加载器已备份移走原文件（同同步版）。
    expect(existsSync(join(home, "skill-drafts.json"))).toBe(false);
  } finally {
    cleanup(home);
  }
});
