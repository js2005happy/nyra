// tests/node/test-batch99-sharing-drafts-async.test.ts — 第 99 批切片 C 守卫。
//
// skillDrafts 内部同步小段收口（loadSkillsAsync / loadSkillUsageAsync /
// RunStore.readEventsAsync）+ orgSharing 自有账本 Async 双生
// （sharing/catalog load/save、readViolations）与生产调用方切换、
// recordIsolationViolationAsync 收件箱切 appendInboxAsync。
// 同锁（org-sharing / org-catalog / inbox）、解析核共用、文案逐字；
// 同步版 @deprecated 保留不删。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSkillUsage, loadSkillUsageAsync, skillUsagePath } from "../../src/skillUsage.ts";
import { ORG_OWNER_IDENTITY, createOrgAsync } from "../../src/orgs.ts";
import {
  ORG_CATALOG_FILE, ORG_SHARING_FILE, ORG_VIOLATIONS_FILE,
  listViolations, loadCatalogBook, loadCatalogBookAsync,
  loadSharingBook, loadSharingBookAsync, publishSharedBot,
  readViolations, readViolationsAsync, recordIsolationViolationAsync,
  saveCatalogBook, saveCatalogBookAsync, saveSharingBook, saveSharingBookAsync,
  submitLearning, listLearnings, reviewLearning, listSharedBots,
} from "../../src/orgSharing.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (dir: string) => rmSync(dir, { recursive: true, force: true });
const count = (src: string, needle: string) => src.split(needle).length - 1;

test("batch99C: skillDrafts/orgSharing async 面与生产调用方已切（源码守卫）", () => {
  const drafts = readSrc("src/skillDrafts.ts");
  expect(count(drafts, "await loadSkillsAsync(canonicalSkillDirs(")).toBe(2);
  expect(drafts).toContain("for (const ev of await store.readEventsAsync(runId))");
  expect(drafts).toContain("const usage = await loadSkillUsageAsync(home);");
  // 同步版保留：同步起草/去重/sweep 仍走同步读（兼容面不删）。
  expect(count(drafts, "loadSkills(canonicalSkillDirs(")).toBe(2);
  expect(count(drafts, "store.readEvents(runId)")).toBe(1);
  expect(count(drafts, "const usage = loadSkillUsage(home);")).toBe(1);

  const usage = readSrc("src/skillUsage.ts");
  expect(usage).toContain("export function loadSkillUsage(");
  expect(usage).toContain("export async function loadSkillUsageAsync(");
  expect(usage).toContain("async 路径改用 loadSkillUsageAsync");

  const sharing = readSrc("src/orgSharing.ts");
  for (const name of ["loadSharingBook", "saveSharingBook", "loadCatalogBook", "saveCatalogBook", "readViolations"]) {
    expect(sharing, name).toContain(`export function ${name}(`);
    expect(sharing, name).toContain(`export async function ${name}Async(`);
    expect(sharing, name).toContain(`async 路径改用 ${name}Async`);
  }
  // 同锁：sync/async save 共用同一把目录锁名。
  expect(count(sharing, '"org-sharing"')).toBeGreaterThanOrEqual(2);
  expect(count(sharing, '"org-catalog"')).toBeGreaterThanOrEqual(2);
  expect(sharing).toContain("withFileLock(resolveNyraHome(home), \"org-sharing\"");
  expect(sharing).toContain("withFileLockAsync(resolveNyraHome(home), \"org-sharing\"");
  expect(sharing).toContain("withFileLock(resolveNyraHome(home), \"org-catalog\"");
  expect(sharing).toContain("withFileLockAsync(resolveNyraHome(home), \"org-catalog\"");
  // 生产调用方不再走同步账本/违规读；同步 appendInbox 只剩同步版一处。
  expect(sharing).not.toContain("const book = loadSharingBook(home);");
  expect(sharing).not.toContain("saveSharingBook(home, book);");
  expect(sharing).not.toContain("const book = loadCatalogBook(home);");
  expect(sharing).not.toContain("saveCatalogBook(home, book);");
  expect(sharing).not.toContain("readViolations(home)");
  expect(count(sharing, "appendInbox(runId,")).toBe(1);
  expect(sharing).toContain("await appendInboxAsync(runId, \"org_isolation_violation\"");
  expect(sharing).toContain("(await readViolationsAsync(home))");
});

test("batch99C: loadSkillUsageAsync 不存在/损坏/坏条目口径同同步版", async () => {
  const home = tmpHome("nyra-b99c-usage-");
  try {
    expect(await loadSkillUsageAsync(home)).toEqual({});
    writeFileSync(skillUsagePath(home), "{损坏", "utf-8");
    expect(await loadSkillUsageAsync(home)).toEqual({});
    expect(loadSkillUsage(home)).toEqual({});
    writeFileSync(skillUsagePath(home), JSON.stringify({
      good: { uses: 3, last_used_at: "2026-12-01T00:00:00.000Z" },
      badUses: { uses: "3", last_used_at: "2026-12-01T00:00:00.000Z" },
      badShape: 42,
    }), "utf-8");
    const expected = { good: { uses: 3, last_used_at: "2026-12-01T00:00:00.000Z" } };
    expect(await loadSkillUsageAsync(home)).toEqual(expected);
    expect(loadSkillUsage(home)).toEqual(expected);
  } finally {
    cleanup(home);
  }
});

test("batch99C: orgSharing 账本双生往返、互读、0600 与并发 save 同锁串行", async () => {
  const home = tmpHome("nyra-b99c-books-");
  try {
    expect(await loadSharingBookAsync(home)).toEqual({
      version: 1, shared_bots: [], write_grants: [], learnings: [], cross_access: [],
    });
    expect(await loadCatalogBookAsync(home)).toEqual({ version: 1, entries: [] });

    const book = await loadSharingBookAsync(home);
    book.learnings.push({
      id: "olrn_test", org_id: "org_1", bot_id: "sbot_1", proposed_by: "a",
      content: "教学", status: "pending", created_at: "2026-12-01T00:00:00.000Z",
      reviewed_by: null, reviewed_at: null, memory_entry_id: null,
    });
    await saveSharingBookAsync(home, book);
    // async 写、同步读互通（同一文件格式）；权限 0600。
    expect(loadSharingBook(home).learnings).toHaveLength(1);
    if (process.platform !== "win32") {
      expect(statSync(join(home, ORG_SHARING_FILE)).mode & 0o777).toBe(0o600);
    }
    // 同步写、async 读互通。
    const syncBook = loadSharingBook(home);
    syncBook.learnings = [];
    saveSharingBook(home, syncBook);
    expect((await loadSharingBookAsync(home)).learnings).toHaveLength(0);

    await saveCatalogBookAsync(home, { version: 1, entries: [] });
    expect(loadCatalogBook(home)).toEqual({ version: 1, entries: [] });
    saveCatalogBook(home, { version: 1, entries: [] });
    expect(await loadCatalogBookAsync(home)).toEqual({ version: 1, entries: [] });
    if (process.platform !== "win32") {
      expect(statSync(join(home, ORG_CATALOG_FILE)).mode & 0o777).toBe(0o600);
    }

    // 并发 async + 同步 save 同锁串行：全部成功、终态是完整可解析账本、锁目录不残留。
    const saves: Promise<void>[] = [];
    for (let i = 0; i < 8; i++) {
      const b = await loadSharingBookAsync(home);
      b.learnings = [];
      saves.push(saveSharingBookAsync(home, b));
    }
    await Promise.all(saves);
    saveSharingBook(home, loadSharingBook(home));
    expect((await loadSharingBookAsync(home)).version).toBe(1);
    expect(existsSync(join(home, ".org-sharing.lock"))).toBe(false);
    expect(existsSync(join(home, ".org-catalog.lock"))).toBe(false);
  } finally {
    cleanup(home);
  }
});

test("batch99C: orgSharing 账本损坏/结构不对 async 文案同同步版", async () => {
  const home = tmpHome("nyra-b99c-corrupt-");
  try {
    writeFileSync(join(home, ORG_SHARING_FILE), "{损坏", "utf-8");
    await expect(loadSharingBookAsync(home)).rejects.toThrow(`${ORG_SHARING_FILE} 已损坏，已备份到`);
    // 损坏文件已备份移走（同同步版口径），下一次读回空账本。
    expect(existsSync(join(home, ORG_SHARING_FILE))).toBe(false);
    expect(readdirSync(home).some((f) => f.startsWith(`${ORG_SHARING_FILE}.corrupt-`))).toBe(true);
    expect(await loadSharingBookAsync(home)).toEqual({
      version: 1, shared_bots: [], write_grants: [], learnings: [], cross_access: [],
    });

    writeFileSync(join(home, ORG_SHARING_FILE), JSON.stringify({ shared_bots: [] }), "utf-8");
    await expect(loadSharingBookAsync(home))
      .rejects.toThrow(`${ORG_SHARING_FILE} 结构不对（须含 shared_bots / write_grants / learnings / cross_access）`);
    expect(() => loadSharingBook(home))
      .toThrow(`${ORG_SHARING_FILE} 结构不对（须含 shared_bots / write_grants / learnings / cross_access）`);

    writeFileSync(join(home, ORG_CATALOG_FILE), JSON.stringify({ entries: "no" }), "utf-8");
    await expect(loadCatalogBookAsync(home))
      .rejects.toThrow(`${ORG_CATALOG_FILE} 结构不对（须含 entries 列表）`);
    writeFileSync(join(home, ORG_CATALOG_FILE), "{损坏", "utf-8");
    await expect(loadCatalogBookAsync(home)).rejects.toThrow(`${ORG_CATALOG_FILE} 已损坏，已备份到`);
    expect(readdirSync(home).some((f) => f.startsWith(`${ORG_CATALOG_FILE}.corrupt-`))).toBe(true);
  } finally {
    cleanup(home);
  }
});

test("batch99C: readViolationsAsync 坏行/非普通文件口径 + 违规收件箱 async 落点", async () => {
  const home = tmpHome("nyra-b99c-viol-");
  try {
    expect(await readViolationsAsync(home)).toEqual([]);
    const org = await createOrgAsync(home, "违规组", { by: ORG_OWNER_IDENTITY });
    await recordIsolationViolationAsync(home, {
      orgId: org.id, accountId: "ghost", what: "file", detail: "越权读文件",
    });
    // 收件箱告警走 appendInboxAsync 落盘（文案逐字）。
    const inbox = readFileSync(join(home, "inbox.jsonl"), "utf-8");
    expect(inbox).toContain("org_isolation_violation");
    expect(inbox).toContain("组织隔离拦下一次越权访问：越权读文件");

    const rows = await readViolationsAsync(home);
    expect(rows).toHaveLength(1);
    expect(rows).toEqual(readViolations(home));
    expect(await listViolations(home, org.id, ORG_OWNER_IDENTITY)).toHaveLength(1);

    // 坏行跳过（核共用）。
    writeFileSync(join(home, ORG_VIOLATIONS_FILE),
      `不是json\n${JSON.stringify(rows[0])}\n{"org_id":"x"}\n`, "utf-8");
    expect(await readViolationsAsync(home)).toEqual(rows);
  } finally {
    cleanup(home);
  }

  const home2 = tmpHome("nyra-b99c-viol2-");
  try {
    mkdirSync(join(home2, ORG_VIOLATIONS_FILE), { recursive: true });
    await expect(readViolationsAsync(home2)).rejects.toThrow("组织违规账本不是普通文件");
    expect(() => readViolations(home2)).toThrow("组织违规账本不是普通文件");
  } finally {
    cleanup(home2);
  }
});

test("batch99C: orgSharing 生产调用方全链走 async 账本", async () => {
  const home = tmpHome("nyra-b99c-flow-");
  try {
    const org = await createOrgAsync(home, "共享组", { by: ORG_OWNER_IDENTITY });
    const bot = await publishSharedBot(home, org.id, "team-bot", { by: ORG_OWNER_IDENTITY });
    expect(bot.status).toBe("active");
    expect(await listSharedBots(home, org.id, ORG_OWNER_IDENTITY)).toHaveLength(1);
    const learning = await submitLearning(home, org.id, "team-bot", "周五下午发版", { by: ORG_OWNER_IDENTITY });
    expect(await listLearnings(home, org.id, "team-bot", ORG_OWNER_IDENTITY)).toHaveLength(1);
    const reviewed = await reviewLearning(home, learning.id, "reject", { by: ORG_OWNER_IDENTITY });
    expect(reviewed.status).toBe("rejected");
    expect((await loadSharingBookAsync(home)).learnings[0]?.status).toBe("rejected");
  } finally {
    cleanup(home);
  }
});
