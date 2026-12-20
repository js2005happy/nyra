// tests/node/test-batch103-marketplace-uninstall-async.test.ts — 第 103 批面2：
// marketplace 卸载核同步段切 async（账本双生、extras async、事件 async、
// endSessionAsync），skill/plugin/template 三类 async 卸载与同步一致。
// 全部 mock-only，不连真实服务、不调模型。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addMarketSourceAsync, executeMarketplaceInstallAsync, prepareMarketplaceInstall,
  uninstallMarketplaceEntry, uninstallMarketplaceEntryAsync,
  loadInstalledLedger, loadInstalledLedgerAsync, saveInstalledLedgerAsync,
  listInstalled, listInstalledAsync, findInstalledAsync,
} from "../../src/marketplace.ts";
import { BUILTIN_TEMPLATE_SHOP_ORDER, listTemplates } from "../../src/templates.ts";
import { storedAgentDeclPath } from "../../src/agentDecl.ts";
import { createSession, endSessionAsync, loadSessionBook } from "../../src/session.ts";
import { RunStore } from "../../src/runs.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function skillMd(name: string): string {
  return [
    "---",
    `name: ${name}`,
    "description: 一个干净的测试技能",
    "when: 测试时用",
    "keywords: test",
    "---",
    "",
    "# 做法",
    "",
    "先读文件，再动手。",
    "",
  ].join("\n");
}

/** 建一个含技能 + 机器人 + 模板的市场源目录（不登记，登记按 home 分别做）。 */
function seedSource(): string {
  const dir = tmpHome("nyra-b103-src-");
  mkdirSync(join(dir, "skills"), { recursive: true });
  writeFileSync(join(dir, "skills", "good-skill.md"), skillMd("good-skill"));
  const botDir = join(dir, "bots", "demo-bot");
  mkdirSync(join(botDir, "skills"), { recursive: true });
  writeFileSync(join(botDir, "bot.json"), JSON.stringify({
    name: "demo-bot",
    version: "0.2.0",
    description: "测试机器人",
    author: "tester",
    license: "MIT",
    homepage: "https://example.com/demo-bot",
    skills: ["demo-bot-skill"],
    tools: ["read_file"],
    permissions: ["fs:read-workspace"],
    mode: "readonly",
  }, null, 2));
  writeFileSync(join(botDir, "skills", "demo-bot-skill.md"), skillMd("demo-bot-skill"));
  writeFileSync(join(botDir, "routines.json"), JSON.stringify([
    { name: "daily-check", kind: "schedule", schedule: "0 9 * * *", task: "检查一下工作目录", mode: "readonly" },
  ], null, 2));
  writeFileSync(join(dir, "shop_order_followup.yaml"), BUILTIN_TEMPLATE_SHOP_ORDER);
  const index = {
    version: 1,
    name: "test-market-b103",
    entries: [
      { id: "good-skill", kind: "skill", name: "good-skill", version: "0.1.0", description: "干净技能", author: "tester", license: "MIT", path: "skills/good-skill.md" },
      { id: "demo-bot", kind: "bot", name: "demo-bot", version: "0.2.0", description: "测试机器人", author: "tester", license: "MIT", path: "bots/demo-bot", tools: ["read_file"], permissions: ["fs:read-workspace"], mode: "readonly" },
      { id: "shop_order_followup", kind: "template", name: "shop_order_followup", version: "1.0.0", description: "店铺订单异常跟进", author: "tester", license: "MIT", path: "shop_order_followup.yaml" },
    ],
  };
  writeFileSync(join(dir, "index.json"), JSON.stringify(index, null, 2));
  return dir;
}

async function installAll(home: string, src: string): Promise<void> {
  await addMarketSourceAsync(home, src);
  for (const name of ["good-skill", "demo-bot", "shop_order_followup"]) {
    const prepared = await prepareMarketplaceInstall(home, name, { config: {} });
    await executeMarketplaceInstallAsync(home, prepared, {});
  }
}

/** 会话 id 每 home 不同，比对前归一。 */
function normalize(out: { removed: string[]; kept: string[]; kind: string; warnings?: string[] }) {
  const scrub = (xs: string[]) => xs.map((x) => x.replace(/ses-[0-9a-f]{8}/g, "ses-XXXXXXXX"));
  return {
    removed: scrub(out.removed),
    kept: scrub(out.kept),
    kind: out.kind,
    ...(out.warnings ? { warnings: scrub(out.warnings) } : {}),
  };
}

test("batch103: skill/plugin/template async 卸载与同步一致（twin home）", async () => {
  const src = seedSource();
  const homeSync = tmpHome("nyra-b103-sync-");
  const homeAsync = tmpHome("nyra-b103-async-");
  try {
    await installAll(homeSync, src);
    await installAll(homeAsync, src);
    const store = new RunStore(join(homeAsync, "runs"));
    const run = store.create("marketplace uninstall demo-bot", "cli", homeAsync, "readonly", 1);
    for (const name of ["good-skill", "demo-bot", "shop_order_followup"]) {
      const syncOut = uninstallMarketplaceEntry(homeSync, name);
      const asyncOut = await uninstallMarketplaceEntryAsync(
        homeAsync, name, name === "demo-bot" ? { store, runId: run.run_id } : undefined,
      );
      expect(normalize(asyncOut)).toEqual(normalize(syncOut));
    }
    // 账本三条都留 uninstalled 记录，async 读与同步读一致。
    expect((await listInstalledAsync(homeAsync)).map((e) => e.status))
      .toEqual(["uninstalled", "uninstalled", "uninstalled"]);
    expect(listInstalled(homeSync).map((e) => e.status))
      .toEqual(["uninstalled", "uninstalled", "uninstalled"]);
    expect(await findInstalledAsync(homeAsync, "demo-bot")).toBeNull();
    // 文件/声明/模板/会话两边都清掉。
    for (const home of [homeSync, homeAsync]) {
      expect(existsSync(join(home, "skills-untrusted", "good-skill.md"))).toBe(false);
      expect(existsSync(join(home, "plugins", "demo-bot", "bot.json"))).toBe(false);
      expect(storedAgentDeclPath(home, "demo-bot")).toBeNull();
      expect(listTemplates(home)).toEqual([]);
      const sessions = loadSessionBook(home).sessions;
      expect(sessions.length).toBe(1);
      expect(sessions[0]!.status).toBe("ended");
    }
    // async 事件走 appendEventAsync 落进证据链。
    const events = store.readEvents(run.run_id);
    expect(events.some((e) => e.type === "marketplace_uninstalled")).toBe(true);
  } finally {
    rmSync(src, { recursive: true, force: true });
    rmSync(homeSync, { recursive: true, force: true });
    rmSync(homeAsync, { recursive: true, force: true });
  }
});

test("batch103: 账本 async 双生（损坏备份抛错、格式无效、存取往返）", async () => {
  const home = tmpHome("nyra-b103-ledger-");
  try {
    expect(await loadInstalledLedgerAsync(home)).toEqual([]);
    const ledgerPath = join(home, "marketplace-installed.json");
    writeFileSync(ledgerPath, "{ broken");
    await expect(loadInstalledLedgerAsync(home)).rejects.toThrow(/安装账本损坏，已备份到 .*\.corrupt-\d+-\d+-/);
    expect(existsSync(ledgerPath)).toBe(false);
    expect(readdirSync(home).some((f) => /^marketplace-installed\.json\.corrupt-\d+-\d+-/.test(f))).toBe(true);
    writeFileSync(ledgerPath, JSON.stringify({ version: 1 }));
    await expect(loadInstalledLedgerAsync(home)).rejects.toThrow(/安装账本格式无效，已备份到 .*\.corrupt-\d+-\d+-/);
    expect(existsSync(ledgerPath)).toBe(false);
    // save async → sync/async 读回一致。
    const entry = {
      item_id: "good-skill", item_name: "good-skill", kind: "skill" as const, version: "0.1.0",
      source: "test", installed_at: "2026-12-17T00:00:00.000Z",
      installed_path: join(home, "skills-untrusted", "good-skill.md"), files: {},
      reviewer_source: "none", reviewer_model: null, reviewer_decision: "skipped",
      bot_ready: 0, bot_ready_missing: [], status: "installed" as const,
    };
    await saveInstalledLedgerAsync(home, [entry]);
    expect(await loadInstalledLedgerAsync(home)).toEqual([entry]);
    expect(loadInstalledLedger(home)).toEqual([entry]);
    expect((await findInstalledAsync(home, "good-skill"))?.item_name).toBe("good-skill");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("batch103: agent_decl 改过警告 + 常驻会话 async 结束", async () => {
  const src = seedSource();
  const home = tmpHome("nyra-b103-decl-");
  try {
    await addMarketSourceAsync(home, src);
    const prepared = await prepareMarketplaceInstall(home, "demo-bot", { config: {} });
    const result = await executeMarketplaceInstallAsync(home, prepared, {});
    const sessionId = result.installed.agent_session_id!;
    expect(sessionId).toBeDefined();
    // 用户改过声明说明（不再是市场生成前缀）。
    const declPath = storedAgentDeclPath(home, "demo-bot")!;
    const decl = JSON.parse(readFileSync(declPath, "utf-8")) as Record<string, unknown>;
    decl["instructions"] = "我自己改的说明，做事认真，先确认再动手。";
    writeFileSync(declPath, JSON.stringify(decl, null, 2) + "\n");
    const out = await uninstallMarketplaceEntryAsync(home, "demo-bot");
    expect(out.warnings).toEqual(["声明 demo-bot 你改过，本次卸载没动它（nyra agent remove demo-bot 可手动删）"]);
    expect(out.removed).not.toContain("花名册声明 demo-bot");
    expect(storedAgentDeclPath(home, "demo-bot")).not.toBeNull();
    expect(out.removed).toContain(`常驻会话 ${sessionId}`);
    expect(loadSessionBook(home).sessions.find((s) => s.id === sessionId)?.status).toBe("ended");
  } finally {
    rmSync(src, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test("batch103: endSessionAsync 双生（结束/重复结束/非机主文案）", async () => {
  const home = tmpHome("nyra-b103-session-");
  try {
    const session = createSession(home, "测试会话");
    await expect(endSessionAsync(home, session.id, "pilot")).rejects.toThrow("只有机主能结束联合会话");
    const ended = await endSessionAsync(home, session.id);
    expect(ended.status).toBe("ended");
    expect(ended.frames).toEqual([]);
    expect(loadSessionBook(home).sessions.find((s) => s.id === session.id)?.status).toBe("ended");
    await expect(endSessionAsync(home, session.id)).rejects.toThrow(`会话 ${session.id} 已结束`);
    await expect(endSessionAsync(home, "ses-00000000")).rejects.toThrow("没有这个会话：ses-00000000");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("batch103: 未安装 async 报错文案与同步逐字一致 + async 段不再调同步核", async () => {
  const home = tmpHome("nyra-b103-missing-");
  try {
    let syncMsg = "";
    try { uninstallMarketplaceEntry(home, "nope"); } catch (err) { syncMsg = (err as Error).message; }
    let asyncMsg = "";
    try { await uninstallMarketplaceEntryAsync(home, "nope"); } catch (err) { asyncMsg = (err as Error).message; }
    expect(asyncMsg).toBe("没有已安装的市场条目 nope（先 nyra market installed 看看）");
    expect(asyncMsg).toBe(syncMsg);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  const m = read("src/marketplace.ts");
  const asyncBody = m.slice(m.indexOf("export async function uninstallMarketplaceEntryAsync"));
  const body = asyncBody.slice(0, asyncBody.indexOf("// ---- 发布"));
  expect(body).toContain("await findInstalledAsync(home, name)");
  expect(body).toContain("await finishPluginUninstallExtrasAsync(home, name, record, removed, kept, warnings)");
  expect(body).toContain("await mutateInstalledLedgerAsync(home");
  expect(body).not.toContain("await saveInstalledLedgerAsync(home, ledger)"); // 第104批锁内mutate收口
  expect(body).toContain("await recordMarketEventAsync(");
  expect(body).not.toContain("uninstallMarketplaceEntryCore");
  expect(body).not.toContain("findInstalled(home");
  expect(body).not.toContain("loadInstalledLedger(home");
  expect(m).toContain("export async function loadInstalledLedgerAsync(");
  expect(m).toContain("export async function saveInstalledLedgerAsync(");
  expect(m).toContain("export async function listInstalledAsync(");
  expect(m).toContain("export async function findInstalledAsync(");
  expect(m).toContain("@deprecated 第 103 批登记：async 路径改用 loadInstalledLedgerAsync");
  const s = read("src/session.ts");
  expect(s).toContain("export async function endSessionAsync(");
  expect(s).toContain("await mutateSessionBookAsync(home,");
  expect(s).toContain("await appendPeerAuditAsync(home,");
  expect(s).toContain("await recordSessionEventAsync(home,");
  expect(s).toContain("@deprecated 第 103 批登记：async 路径改用 endSessionAsync");
});
