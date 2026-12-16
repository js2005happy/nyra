// tests/node/test-batch86-chief-vault-async.test.ts — 第 86 批子任务 A 守卫。
//
// 85 批登记残余的生产切 async：
//   - chief 候选同步读 team/soul：team/soul 补 async 读面，
//     chiefCandidatesAsync/propose/create 全链 async，gateway 团队
//     列表/详情/分派计划切 async；
//   - 群 Key 同步 vault：vault 补 async 面（PBKDF2 线程池、目录锁
//     与同步版同一把），groups 加解密整链 async 并切换生产路径；
//   - 同步版登记 @deprecated 保留兼容，文案/失败/fail-closed/
//     损坏处理与 async 版逐字一致。
import { test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSoul, loadSoul, loadSoulAsync, saveSoul, setCharter, soulExists, soulExistsAsync } from "../../src/soul.ts";
import {
  createTeam, getTeam, getTeamAsync, listTeams, listTeamsAsync, loadTeamStore, loadTeamStoreAsync,
  planTeamDispatch, planTeamDispatchAsync, requireCharterAsync,
} from "../../src/team.ts";
import {
  chiefCandidates, chiefCandidatesAsync, createChiefGroupAsync, proposeChiefGroup, proposeChiefGroupAsync,
} from "../../src/chiefGroup.ts";
import { GroupStore, parseBot } from "../../src/groups.ts";
import {
  Vault, deriveKeys, deriveKeysAsync, getCredentialAsync, getCredentialsAsync, vaultExistsAsync,
} from "../../src/vault.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

function charter(own = "负责写周报"): Record<string, unknown> {
  return { own, sources: ["任务板"], output: "以结论开头", approval: "对外发送前须人批", stop: "缺数据时停下问人" };
}

function makeTeam(home: string): void {
  for (const agent of ["chief1", "member1", "member2"]) {
    saveSoul(home, defaultSoul(agent));
    setCharter(home, agent, charter(agent === "member1" ? "负责调研" : "负责执行"));
  }
  createTeam(home, { name: "alpha", chief: "chief1", members: ["member1", "member2"] });
}

async function withVaultPassword<T>(password: string | null, fn: () => Promise<T>): Promise<T> {
  const saved = process.env["NYRA_VAULT_PASSWORD"];
  if (password === null) delete process.env["NYRA_VAULT_PASSWORD"];
  else process.env["NYRA_VAULT_PASSWORD"] = password;
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete process.env["NYRA_VAULT_PASSWORD"];
    else process.env["NYRA_VAULT_PASSWORD"] = saved;
  }
}

// ---- team / soul async 读面 ----

test("batch86: team/soul async 读面与同步版等价、缺失口径一致", async () => {
  const home = tmpHome("nyra-b86-team-");
  expect(await loadTeamStoreAsync(home)).toEqual({ version: 1, teams: [] });
  expect(await listTeamsAsync(home)).toEqual([]);
  expect(await getTeamAsync(home, "alpha")).toBeNull();
  expect(await soulExistsAsync(home, "member1")).toBe(false);
  expect(await loadSoulAsync(home, "member1")).toEqual(loadSoul(home, "member1"));
  expect(existsSync(join(home, "souls"))).toBe(false);

  makeTeam(home);
  expect(await loadTeamStoreAsync(home)).toEqual(loadTeamStore(home));
  expect(await listTeamsAsync(home)).toEqual(listTeams(home));
  expect(await getTeamAsync(home, "alpha")).toEqual(getTeam(home, "alpha"));
  expect(await soulExistsAsync(home, "member1")).toBe(soulExists(home, "member1"));
  expect(await loadSoulAsync(home, "member1")).toEqual(loadSoul(home, "member1"));
  expect((await requireCharterAsync(home, "member1", "分派")).own).toBe("负责调研");
  await expect(requireCharterAsync(home, "ghost1", "分派")).rejects.toThrow("分派：ghost1 还没有 Soul");
});

test("batch86: team/soul 损坏 async 先备份再抛、文案与同步版一致", async () => {
  const syncHome = tmpHome("nyra-b86-corrupt-sync-");
  const asyncHome = tmpHome("nyra-b86-corrupt-async-");
  for (const home of [syncHome, asyncHome]) writeFileSync(join(home, "teams.json"), "{坏 json");
  expect(() => loadTeamStore(syncHome)).toThrow(/团队账本损坏，已备份到 teams\.json\.corrupt-\d+/);
  await expect(loadTeamStoreAsync(asyncHome)).rejects.toThrow(/团队账本损坏，已备份到 teams\.json\.corrupt-\d+/);
  expect(readdirSync(asyncHome).some((f) => f.startsWith("teams.json.corrupt-"))).toBe(true);
  expect(existsSync(join(asyncHome, "teams.json"))).toBe(false);

  for (const home of [syncHome, asyncHome]) {
    mkdirSync(join(home, "souls"), { recursive: true });
    writeFileSync(join(home, "souls", "member1.json"), "{坏 json");
  }
  expect(() => loadSoul(syncHome, "member1")).toThrow(/Soul 文件损坏，已备份到 member1\.json\.corrupt-\d+/);
  await expect(loadSoulAsync(asyncHome, "member1")).rejects.toThrow(/Soul 文件损坏，已备份到 member1\.json\.corrupt-\d+/);
  expect(readdirSync(join(asyncHome, "souls")).some((f) => f.startsWith("member1.json.corrupt-"))).toBe(true);
});

// ---- chief 全链 async ----

test("batch86: chief 候选/提议 async 与同步等价（含团队分工）", async () => {
  const home = tmpHome("nyra-b86-chief-");
  makeTeam(home);
  const asyncOut = await chiefCandidatesAsync(home);
  expect(asyncOut).toEqual(chiefCandidates(home));
  expect(asyncOut.team?.name).toBe("alpha");
  expect(asyncOut.candidates.find((c) => c.id === "member1")?.role).toBe("负责调研");
  expect(await chiefCandidatesAsync(home, "alpha")).toEqual(chiefCandidates(home, "alpha"));
  expect(await proposeChiefGroupAsync(home, "整理资料")).toEqual(proposeChiefGroup(home, "整理资料"));
});

test("batch86: chief 候选损坏回落口径不变（账本坏回默认、soul 坏回空分工）", async () => {
  const syncHome = tmpHome("nyra-b86-chief-bad-sync-");
  const asyncHome = tmpHome("nyra-b86-chief-bad-async-");
  for (const home of [syncHome, asyncHome]) writeFileSync(join(home, "teams.json"), "{坏 json");
  const syncOut = chiefCandidates(syncHome);
  const asyncOut = await chiefCandidatesAsync(asyncHome);
  expect(asyncOut).toEqual(syncOut);
  expect(asyncOut.team).toBeNull();
  expect(asyncOut.candidates.every((c) => c.source === "default")).toBe(true);

  const soulSync = tmpHome("nyra-b86-chief-soul-sync-");
  const soulAsync = tmpHome("nyra-b86-chief-soul-async-");
  for (const home of [soulSync, soulAsync]) {
    makeTeam(home);
    writeFileSync(join(home, "souls", "member1.json"), "{坏 json");
  }
  const a = await chiefCandidatesAsync(soulAsync);
  const s = chiefCandidates(soulSync);
  // 双 home 团队 id/创建时间不同，只比候选与团队名。
  expect(a.candidates).toEqual(s.candidates);
  expect(a.team?.name).toBe(s.team?.name);
  expect(a.candidates.find((c) => c.id === "member1")?.role).toBe("团队成员");
});

test("batch86: createChiefGroupAsync 团队成员建群、错误文案一致", async () => {
  const home = tmpHome("nyra-b86-chief-create-");
  makeTeam(home);
  const store = new GroupStore(join(home, "groups"));
  const { run, room } = await createChiefGroupAsync(home, store, { task: "整理资料", members: ["member1", "member2"] });
  expect(room.id).toBe(run.room_id);
  expect(run.team_id).not.toBeNull();
  expect(run.members.map((m) => m.id)).toEqual(["member1", "member2"]);
  await expect(createChiefGroupAsync(home, store, { task: "x", members: ["member1", "nobody"] }))
    .rejects.toThrow("不认识这个成员：nobody");
  await expect(createChiefGroupAsync(home, store, { task: "  ", members: ["member1", "member2"] }))
    .rejects.toThrow("先说要做什么");
});

test("batch86: planTeamDispatchAsync 与同步版等价", async () => {
  const home = tmpHome("nyra-b86-plan-");
  makeTeam(home);
  const syncPlan = planTeamDispatch(home, "alpha", " 写周报 ");
  const asyncPlan = await planTeamDispatchAsync(home, "alpha", " 写周报 ");
  expect(asyncPlan.team.id).toBe(syncPlan.team.id);
  expect(asyncPlan.members).toEqual(syncPlan.members);
  expect(asyncPlan.task).toBe(syncPlan.task);
  expect(asyncPlan.cap).toEqual(syncPlan.cap);
  await expect(planTeamDispatchAsync(home, "nope", "任务")).rejects.toThrow("找不到团队 nope");
  await expect(planTeamDispatchAsync(home, "alpha", "  ")).rejects.toThrow("分派须给一句话任务");
});

// ---- vault async 面 ----

test("batch86: deriveKeysAsync 与同步版输出一致", async () => {
  const salt = Buffer.from("0123456789abcdef0123456789abcdef");
  const sync = deriveKeys("master-pass", salt, 100_000);
  const asyncKeys = await deriveKeysAsync("master-pass", salt, 100_000);
  expect(asyncKeys.encKey.equals(sync.encKey)).toBe(true);
  expect(asyncKeys.macKey.equals(sync.macKey)).toBe(true);
});

test("batch86: vault async 全周期与同步面互通、文案一致", async () => {
  const home = tmpHome("nyra-b86-vault-");
  const path = join(home, "vault.json");
  const vault = new Vault(path);
  expect(await vault.existsAsync()).toBe(false);
  expect(await vaultExistsAsync(home)).toBe(false);
  await expect(vault.listNamesAsync()).rejects.toThrow("密码箱不存在");
  await expect(vault.initAsync("short")).rejects.toThrow("主密码至少 8 位");
  await vault.initAsync("master-pass");
  expect(await vault.existsAsync()).toBe(true);
  await expect(new Vault(path).initAsync("master-pass")).rejects.toThrow("密码箱已存在");
  await vault.addAsync("API_KEY", "sk-async-111");
  await expect(vault.addAsync("API_KEY", "sk-other")).rejects.toThrow("已存在：API_KEY");
  await expect(vault.addAsync("bad name!", "x")).rejects.toThrow("名字不合法");
  expect(await vault.getAsync("API_KEY")).toBe("sk-async-111");
  expect(await vault.getAsync("MISSING")).toBeNull();
  expect(await vault.listNamesAsync()).toEqual(["API_KEY"]);

  // 同步面读 async 写的箱；错密码回 false 不留密钥。
  const syncVault = new Vault(path);
  expect(syncVault.unlock("wrong-pass")).toBe(false);
  expect(syncVault.isLocked).toBe(true);
  expect(syncVault.unlock("master-pass")).toBe(true);
  expect(syncVault.get("API_KEY")).toBe("sk-async-111");

  const reopened = new Vault(path);
  expect(await reopened.unlockAsync("wrong-pass")).toBe(false);
  expect(reopened.isLocked).toBe(true);
  expect(await reopened.unlockAsync("master-pass")).toBe(true);
  await reopened.removeAsync("API_KEY");
  await expect(reopened.removeAsync("API_KEY")).rejects.toThrow("没有这条：API_KEY");
  expect(await reopened.listNamesAsync()).toEqual([]);
});

test("batch86: vault async 改密码与损坏/限流 fail-closed 口径不变", async () => {
  const home = tmpHome("nyra-b86-vault-pw-");
  const path = join(home, "vault.json");
  const vault = new Vault(path);
  await vault.initAsync("master-pass");
  await vault.addAsync("K1", "v1");
  await expect(vault.changePasswordAsync("wrong-pass", "new-master-pass")).rejects.toThrow("旧主密码错误");
  await vault.changePasswordAsync("master-pass", "new-master-pass");
  const reopened = new Vault(path);
  expect(await reopened.unlockAsync("master-pass")).toBe(false);
  expect(await reopened.unlockAsync("new-master-pass")).toBe(true);
  expect(await reopened.getAsync("K1")).toBe("v1");

  // 损坏文档：async 与同步同一文案。
  const badHome = tmpHome("nyra-b86-vault-bad-");
  writeFileSync(join(badHome, "vault.json"), "{坏 json");
  await expect(new Vault(join(badHome, "vault.json")).unlockAsync("master-pass"))
    .rejects.toThrow("密码箱文件已损坏，无法读取");
  expect(() => new Vault(join(badHome, "vault.json")).unlock("master-pass"))
    .toThrow("密码箱文件已损坏，无法读取");

  // 限流账本损坏：async 同样按锁定处理，解锁直接拒绝不派生。
  const lockHome = tmpHome("nyra-b86-vault-lock-");
  const lockPath = join(lockHome, "vault.json");
  await new Vault(lockPath).initAsync("master-pass");
  writeFileSync(`${lockPath}.attempts.json`, "{坏 json");
  const locked = new Vault(lockPath);
  expect(await locked.lockoutRemainingMsAsync()).toBeGreaterThan(0);
  expect(await locked.unlockAsync("master-pass")).toBe(false);
});

test("batch86: vault async 并发 add 不丢条目（目录锁互斥）", async () => {
  const home = tmpHome("nyra-b86-vault-conc-");
  const path = join(home, "vault.json");
  const vault = new Vault(path);
  await vault.initAsync("master-pass");
  await Promise.all(Array.from({ length: 8 }, (_, i) => vault.addAsync(`KEY_${i}`, `v${i}`)));
  expect(await vault.listNamesAsync()).toEqual(Array.from({ length: 8 }, (_, i) => `KEY_${i}`));
  for (let i = 0; i < 8; i++) expect(await vault.getAsync(`KEY_${i}`)).toBe(`v${i}`);
}, 90_000); // 同 batch92 锁并发：Windows 慢盘防单测 30s 上限

test("batch86: getCredentialsAsync 静默回 null 口径不变", async () => {
  const home = tmpHome("nyra-b86-cred-");
  const vault = new Vault(join(home, "vault.json"));
  await vault.initAsync("master-pass");
  await vault.addAsync("TOKEN_A", "aaa");
  await withVaultPassword(null, async () => {
    expect(await getCredentialsAsync(["TOKEN_A"], home)).toEqual([null]);
  });
  await withVaultPassword("wrong-pass", async () => {
    expect(await getCredentialsAsync(["TOKEN_A", "TOKEN_B"], home)).toEqual([null, null]);
  });
  await withVaultPassword("master-pass", async () => {
    expect(await getCredentialsAsync(["TOKEN_A", "TOKEN_B"], home)).toEqual(["aaa", null]);
    expect(await getCredentialAsync("TOKEN_A", home)).toBe("aaa");
  });
});

// ---- groups 群 Key async 链 ----

test("batch86: groups 本机密钥 async 链（建群/增删/替换/解不出明示）", async () => {
  const home = tmpHome("nyra-b86-groups-local-");
  await withVaultPassword(null, async () => {
    const store = new GroupStore(join(home, "groups"), { home });
    await store.createAsync("dev", "开发群", [
      { id: "bot1", name: "One", role: "R", instructions: "i", provider: "deepseek", api_keys: ["sk-local-111"] },
      { id: "bot2", name: "Two", role: "R", instructions: "i", provider: "deepseek" },
    ]);
    const text = readFileSync(join(home, "groups", "dev", "room.json"), "utf-8");
    expect(text).not.toContain("sk-local-111");
    const stored = JSON.parse(text) as { bots: Record<string, unknown>[] };
    expect((stored.bots[0]!["api_keys_enc"] as string[])[0]).toMatch(/^v1:local:/);
    expect(await store.resolveBotKeysAsync(parseBot(stored.bots[0]))).toEqual(["sk-local-111"]);

    await store.addApiKey("dev", "bot1", "sk-local-222");
    await store.removeApiKey("dev", "bot1", "sk-local-111");
    const after = JSON.parse(readFileSync(join(home, "groups", "dev", "room.json"), "utf-8")) as { bots: Record<string, unknown>[] };
    expect(await store.resolveBotKeysAsync(parseBot(after.bots[0]))).toEqual(["sk-local-222"]);
    await store.replaceApiKeys("dev", "bot1", null);
    const cleared = JSON.parse(readFileSync(join(home, "groups", "dev", "room.json"), "utf-8")) as { bots: Record<string, unknown>[] };
    expect(cleared.bots[0]!["api_keys_enc"]).toBeNull();

    // 解不出的 Key 不进轮换，providerForBotAsync 明示原因。
    const badBot = parseBot({
      id: "bot9", name: "Nine", role: "R", instructions: "i", provider: "deepseek", model: "deepseek-flash",
      api_keys: null, api_keys_enc: ["v1:local:00:00:00"], mode: "readonly",
    });
    expect(await store.resolveBotKeysAsync(badBot)).toEqual([]);
    await expect(store.providerForBotAsync(badBot)).rejects.toThrow(/无法解密/);
  });
});

test("batch86: groups 密码箱 async 链（建群走 vault、删 Key 删条目）", async () => {
  const home = tmpHome("nyra-b86-groups-vault-");
  const vault = new Vault(join(home, "vault.json"));
  await vault.initAsync("master-pass");
  await withVaultPassword("master-pass", async () => {
    const store = new GroupStore(join(home, "groups"), { home });
    await store.createAsync("dev", "开发群", [
      { id: "bot1", name: "One", role: "R", instructions: "i", provider: "deepseek", api_keys: ["sk-vault-111"] },
      { id: "bot2", name: "Two", role: "R", instructions: "i", provider: "deepseek" },
    ]);
    const text = readFileSync(join(home, "groups", "dev", "room.json"), "utf-8");
    expect(text).not.toContain("sk-vault-111");
    const stored = JSON.parse(text) as { bots: Record<string, unknown>[] };
    expect((stored.bots[0]!["api_keys_enc"] as string[])[0]).toMatch(/^v1:vault:group-/);
    expect(await store.resolveBotKeysAsync(parseBot(stored.bots[0]))).toEqual(["sk-vault-111"]);
    expect((await vault.listNamesAsync()).some((n) => n.startsWith("group-"))).toBe(true);
    await store.removeApiKey("dev", "bot1", "sk-vault-111");
    const reopened = new Vault(join(home, "vault.json"));
    expect(await reopened.unlockAsync("master-pass")).toBe(true);
    expect((await reopened.listNamesAsync()).some((n) => n.startsWith("group-"))).toBe(false);
  });
});

test("batch86: groups.key 损坏 async 加密抛同一文案、迁移 async 落盘无明文", async () => {
  const home = tmpHome("nyra-b86-groups-key-");
  await withVaultPassword(null, async () => {
    const store = new GroupStore(join(home, "groups"), { home });
    await store.createAsync("dev", "开发群", [
      { id: "bot1", name: "One", role: "R", instructions: "i", provider: "deepseek" },
      { id: "bot2", name: "Two", role: "R", instructions: "i", provider: "deepseek" },
    ]);
    writeFileSync(join(home, "groups.key"), Buffer.alloc(10));
    await expect(store.addApiKey("dev", "bot1", "sk-new-111")).rejects.toThrow("群聊本机密钥文件已损坏：groups.key");
  });

  const migHome = tmpHome("nyra-b86-groups-mig-");
  await withVaultPassword(null, async () => {
    const dir = join(migHome, "groups", "legacy");
    mkdirSync(dir, { recursive: true });
    const bot = (id: string) => ({
      id, name: id, role: "r", instructions: "i", provider: null, model: null,
      api_keys: ["sk-plain-legacy"], api_keys_enc: null, mode: "readonly",
      fallback_enabled: null, fallback_providers: null,
    });
    writeFileSync(join(dir, "room.json"), JSON.stringify({
      id: "legacy", name: "旧群", bots: [bot("a1"), bot("b1")], messages: [],
      created_at: "2026-01-01T00:00:00+00:00", instance_id: "x",
    }));
    const store = new GroupStore(join(migHome, "groups"), { home: migHome });
    await store.getAsync("legacy");
    const onDisk = readFileSync(join(dir, "room.json"), "utf-8");
    expect(onDisk).not.toContain("sk-plain-legacy");
    const stored = JSON.parse(onDisk) as { bots: Record<string, unknown>[] };
    expect(await store.resolveBotKeysAsync(parseBot(stored.bots[0]))).toEqual(["sk-plain-legacy"]);
  });
});

// ---- 生产切换与登记守卫 ----

test("batch86: 生产路径已切 async、同步版登记 @deprecated", () => {
  const chief = read("src/chiefGroup.ts");
  expect(chief).toContain("await getTeamAsync(home, teamIdOrName)");
  expect(chief).toContain("await listTeamsAsync(home)");
  expect(chief).toContain("await loadSoulAsync(home, agent)");
  expect(chief).toContain("await prepareChiefGroupAsync(home, input)");
  expect(chief).not.toContain("return chiefCandidates(home, teamIdOrName);");
  expect((chief.match(/@deprecated 第 86 批登记/g) ?? []).length).toBeGreaterThanOrEqual(3);

  const gw = read("src/gateway.ts");
  expect(gw).toContain("await listTeamsAsync(this.home)");
  expect(gw).toContain("await getTeamAsync(this.home, idOrName)");
  expect(gw).toContain("await prepareTeamDispatchAsync(this.home, idOrName, task)");
  expect(gw).not.toContain("listTeams(this.home)");
  expect(gw).not.toContain("getTeam(this.home");
  expect(gw).not.toContain("prepareTeamDispatch(this.home");

  const groups = read("src/groups.ts");
  expect(groups).toContain("await this.migratePlainKeysAsync(roomData)");
  expect(groups).toContain("await this.normalizeBotKeysAsync(bot)");
  expect(groups).toContain("await this.resolveBotKeysAsync(bot)");
  expect(groups).toContain("await this.storeBotKeysAsync(bot,");
  expect(groups).toContain("await this.deleteStoredVaultEntriesAsync(removed)");
  expect(groups).toContain("await this.providerForBotAsync(bot)");
  expect(groups).toContain("await vault.unlockAsync(password)");
  expect(groups).toContain("await vault.addAsync(entryName, key)");
  expect((groups.match(/@deprecated 第 86 批登记/g) ?? []).length).toBeGreaterThanOrEqual(3);

  const vault = read("src/vault.ts");
  expect(vault).toContain('join(base, ".vault.lock")');
  expect(vault).toContain("export async function deriveKeysAsync");
  expect(vault).toContain("async unlockAsync(password: string)");
  expect((vault.match(/@deprecated 第 86 批登记/g) ?? []).length).toBeGreaterThanOrEqual(8);

  const team = read("src/team.ts");
  expect(team).toContain("export async function loadTeamStoreAsync");
  expect((team.match(/@deprecated 第 86 批登记/g) ?? []).length).toBeGreaterThanOrEqual(3);
  const soul = read("src/soul.ts");
  expect(soul).toContain("export async function loadSoulAsync");
  expect((soul.match(/@deprecated 第 86 批登记/g) ?? []).length).toBeGreaterThanOrEqual(2);
});
