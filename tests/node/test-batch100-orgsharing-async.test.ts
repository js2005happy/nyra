// tests/node/test-batch100-orgsharing-async.test.ts — 第 100 批子面 C 守卫。
//
// orgSharing async 路径其余同步 IO async 化（stat/lstat/readFile/
// catalog 文件操作/rememberMemoryEntryAsync/listMemoryGateEntriesAsync/
// RunStore.listAsync）+ sharing/catalog 账本 load→改→save 改同目录
// 锁内 mutate（mutateSharingBookAsync / mutateCatalogBookAsync），
// 消除跨 await last-writer-wins。损坏文案逐字、tmp 0600+fsync+rename
// 不变；同步版保留兼容。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ORG_OWNER_IDENTITY, createOrgAsync } from "../../src/orgs.ts";
import {
  ORG_CATALOG_DIR, ORG_CATALOG_FILE, ORG_SHARING_FILE, OrgSharingError,
  grantCrossAccess, installOrgCatalogTemplate, listLearnings,
  listOrgCatalog, listOrgMemoryEntries, loadCatalogBookAsync,
  loadSharingBookAsync, mutateCatalogBookAsync, mutateSharingBookAsync,
  publishOrgCatalogTemplate, publishSharedBot, readOrgFile,
  removeOrgCatalogTemplate, reviewLearning, revokeCrossAccess,
  setOrgWorkspace, submitLearning,
} from "../../src/orgSharing.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (dir: string) => rmSync(dir, { recursive: true, force: true });
const count = (src: string, needle: string) => src.split(needle).length - 1;

const TEMPLATE = `name: tool_only_test
version: 1.0.0
license: MIT
description: "测试用纯工具模板"
acceptance:
  - "has-changes"
  - "file-exists:out.txt"
trial:
  inputs:
    in_path: "input.txt"
    out_path: "out.txt"
trial_files:
  - path: "input.txt"
    content: "测试输入：三行数据。"
workflow:
  name: tool_only_test
  version: 1
  mode: fixed
  inputs:
    in_path: "input.txt"
    out_path: "out.txt"
  steps:
    - id: read_input
      type: tool
      tool: read_file
      args:
        path: "{in_path}"
    - id: write_output
      type: tool
      tool: write_file
      args:
        path: "{out_path}"
        content: "已处理"
`;

test("batch100C: orgSharing async 路径无同步 IO、写路径全走锁内 mutate（源码守卫）", () => {
  const sharing = readSrc("src/orgSharing.ts");
  // mutate 双生导出 + 同锁名。
  expect(sharing).toContain("export async function mutateSharingBookAsync<");
  expect(sharing).toContain("export async function mutateCatalogBookAsync<");
  // 生产写路径不再 load→改→整本 save（save*Async 只剩定义本身）。
  expect(sharing).not.toContain("saveSharingBookAsync(home, book)");
  expect(sharing).not.toContain("saveCatalogBookAsync(home, book)");
  expect(count(sharing, "await mutateSharingBookAsync(home,")).toBeGreaterThanOrEqual(8);
  expect(sharing).toContain("withFileLockAsync(resolveNyraHome(home), \"org-catalog\"");
  // 其余同步 IO 切 Async 双生。
  expect(sharing).toContain("await rememberMemoryEntryAsync(home, {");
  expect(sharing).not.toContain("rememberMemoryEntry(home, {");
  expect(sharing).toContain("return listMemoryGateEntriesAsync(home,");
  expect(sharing).toContain("(await store.listAsync())");
  expect(sharing).toContain("await statAsync(abs)");
  expect(sharing).toContain("await lstatAsync(abs)");
  expect(sharing).toContain("await readFileAsync(abs, \"utf-8\")");
  expect(sharing).toContain("await lstatAsync(filePath)");
  expect(sharing).toContain("await readFileAsync(filePath, \"utf-8\")");
  expect(sharing).toContain("await writeNewText0600Async(dest, text)");
  expect(sharing).toContain("await rmAsync(join(resolveNyraHome(home), ORG_CATALOG_DIR");
  expect(sharing).not.toContain("writeText0600(dest, text)");
  expect(sharing).not.toContain("statSync(abs)");
  expect(sharing).not.toContain("lstatSync(abs)");
  expect(sharing).not.toContain("readFileSync(abs");
  expect(sharing).not.toContain("existsSync(filePath)");
  expect(sharing).not.toContain("existsSync(dest)");
  expect(sharing).not.toContain("mkdirSync(dir, { recursive: true, mode: 0o700 });\n  const ext");
});

test("batch100C: 并发 mutate 不丢写（sharing/catalog）+ changed=false/抛错不落盘", async () => {
  const home = tmpHome("nyra-b100c-mutate-");
  try {
    await Promise.all(Array.from({ length: 20 }, (_, i) =>
      mutateSharingBookAsync(home, (book) => {
        book.learnings.push({
          id: `olrn_${i}`, org_id: "org_1", bot_id: "sbot_1", proposed_by: "a",
          content: `教学${i}`, status: "pending", created_at: "2026-12-01T00:00:00.000Z",
          reviewed_by: null, reviewed_at: null, memory_entry_id: null,
        });
        return { value: null };
      })));
    const book = await loadSharingBookAsync(home);
    expect(book.learnings).toHaveLength(20);
    expect(new Set(book.learnings.map((l) => l.id)).size).toBe(20);
    if (process.platform !== "win32") {
      expect(statSync(join(home, ORG_SHARING_FILE)).mode & 0o777).toBe(0o600);
    }
    expect(existsSync(join(home, ".org-sharing.lock"))).toBe(false);

    await Promise.all(Array.from({ length: 12 }, (_, i) =>
      mutateCatalogBookAsync(home, (catalog) => {
        catalog.entries.push({
          id: `tpl_${i}`, org_id: "org_1", name: `tpl_${i}`, version: "1.0.0",
          source: "x.yaml", published_by: "a", published_at: "2026-12-01T00:00:00.000Z",
          text_sha256: "0".repeat(64), file: `tpl_${i}.yaml`,
        });
        return { value: null };
      })));
    expect((await loadCatalogBookAsync(home)).entries).toHaveLength(12);
    expect(existsSync(join(home, ".org-catalog.lock"))).toBe(false);

    // changed=false 不落盘；fn 抛错不落盘且锁释放（后续 mutate 照常）。
    const before = readFileSync(join(home, ORG_SHARING_FILE), "utf-8");
    await mutateSharingBookAsync(home, (b) => {
      b.learnings = [];
      return { value: null, changed: false };
    });
    expect(readFileSync(join(home, ORG_SHARING_FILE), "utf-8")).toBe(before);
    await expect(mutateSharingBookAsync(home, (b) => {
      b.learnings = [];
      throw new OrgSharingError("故意失败");
    })).rejects.toThrow("故意失败");
    expect(readFileSync(join(home, ORG_SHARING_FILE), "utf-8")).toBe(before);
    expect((await loadSharingBookAsync(home)).learnings).toHaveLength(20);
  } finally {
    cleanup(home);
  }
});

test("batch100C: mutate 遇损坏账本文案逐字 + 备份（同 load 口径）", async () => {
  const home = tmpHome("nyra-b100c-corrupt-");
  try {
    writeFileSync(join(home, ORG_SHARING_FILE), "{损坏", "utf-8");
    await expect(mutateSharingBookAsync(home, () => ({ value: null })))
      .rejects.toThrow(`${ORG_SHARING_FILE} 已损坏，已备份到`);
    expect(readdirSync(home).some((f) => f.startsWith(`${ORG_SHARING_FILE}.corrupt-`))).toBe(true);
    writeFileSync(join(home, ORG_CATALOG_FILE), JSON.stringify({ entries: "no" }), "utf-8");
    await expect(mutateCatalogBookAsync(home, () => ({ value: null })))
      .rejects.toThrow(`${ORG_CATALOG_FILE} 结构不对（须含 entries 列表）`);
  } finally {
    cleanup(home);
  }
});

test("batch100C: 并发 submitLearning/publishSharedBot 不丢写、重名只成一个", async () => {
  const home = tmpHome("nyra-b100c-flow-");
  try {
    const org = await createOrgAsync(home, "共享组", { by: ORG_OWNER_IDENTITY });
    await publishSharedBot(home, org.id, "team-bot", { by: ORG_OWNER_IDENTITY });
    await Promise.all(Array.from({ length: 10 }, (_, i) =>
      submitLearning(home, org.id, "team-bot", `教学内容${i}`, { by: ORG_OWNER_IDENTITY })));
    expect(await listLearnings(home, org.id, "team-bot", ORG_OWNER_IDENTITY)).toHaveLength(10);

    const results = await Promise.allSettled([
      publishSharedBot(home, org.id, "dup-bot", { by: ORG_OWNER_IDENTITY }),
      publishSharedBot(home, org.id, "dup-bot", { by: ORG_OWNER_IDENTITY }),
      publishSharedBot(home, org.id, "other-bot", { by: ORG_OWNER_IDENTITY }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    const rejected = results.filter((r) => r.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect(String((rejected[0] as PromiseRejectedResult).reason))
      .toContain("已在 共享组 里共享（先取消再重新发布）");
    const book = await loadSharingBookAsync(home);
    expect(book.shared_bots.filter((b) => b.bot_id === "dup-bot" && b.status === "active")).toHaveLength(1);
    expect(book.learnings).toHaveLength(10);
  } finally {
    cleanup(home);
  }
});

test("batch100C: 并发 reviewLearning approve 只落一条记忆、后到者被拦", async () => {
  const home = tmpHome("nyra-b100c-review-");
  try {
    const org = await createOrgAsync(home, "教学组", { by: ORG_OWNER_IDENTITY });
    await publishSharedBot(home, org.id, "team-bot", { by: ORG_OWNER_IDENTITY });
    const learning = await submitLearning(home, org.id, "team-bot", "周五下午发版", { by: ORG_OWNER_IDENTITY });
    const results = await Promise.allSettled([
      reviewLearning(home, learning.id, "approve", { by: ORG_OWNER_IDENTITY }),
      reviewLearning(home, learning.id, "approve", { by: ORG_OWNER_IDENTITY }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((r) => r.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect(String((rejected[0] as PromiseRejectedResult).reason)).toContain("已是 approved，不能再批");
    const entries = await listOrgMemoryEntries(home, org.id, ORG_OWNER_IDENTITY);
    expect(entries).toHaveLength(1);
    const book = await loadSharingBookAsync(home);
    expect(book.learnings[0]?.status).toBe("approved");
    expect(book.learnings[0]?.memory_entry_id).toBe(entries[0]?.id);
  } finally {
    cleanup(home);
  }
});

test("batch100C: 并发 grantCrossAccess/revokeCrossAccess 同类只成一条", async () => {
  const home = tmpHome("nyra-b100c-cross-");
  try {
    const org = await createOrgAsync(home, "甲组", { by: ORG_OWNER_IDENTITY });
    const other = await createOrgAsync(home, "乙组", { by: ORG_OWNER_IDENTITY });
    const grants = await Promise.allSettled([
      grantCrossAccess(home, org.id, "docs", `org:${other.id}`, { by: ORG_OWNER_IDENTITY }),
      grantCrossAccess(home, org.id, "docs", `org:${other.id}`, { by: ORG_OWNER_IDENTITY }),
    ]);
    expect(grants.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(grants.filter((r) => r.status === "rejected")).toHaveLength(1);
    const book = await loadSharingBookAsync(home);
    const active = book.cross_access.filter((g) => g.status === "active");
    expect(active).toHaveLength(1);

    const revokes = await Promise.allSettled([
      revokeCrossAccess(home, active[0]!.id, { by: ORG_OWNER_IDENTITY }),
      revokeCrossAccess(home, active[0]!.id, { by: ORG_OWNER_IDENTITY }),
    ]);
    expect(revokes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(revokes.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect((await loadSharingBookAsync(home)).cross_access[0]?.status).toBe("revoked");
  } finally {
    cleanup(home);
  }
});

test("batch100C: readOrgFile/setOrgWorkspace async IO 文案（缺文件/符号链接/正常读）", async () => {
  const home = tmpHome("nyra-b100c-file-");
  try {
    const org = await createOrgAsync(home, "文件组", { by: ORG_OWNER_IDENTITY });
    await expect(setOrgWorkspace(home, org.id, join(home, "不存在的目录"), { by: ORG_OWNER_IDENTITY }))
      .rejects.toThrow(`工作区目录不存在：${join(home, "不存在的目录")}`);
    const ws = join(home, "ws");
    mkdirSync(ws, { recursive: true });
    writeFileSync(join(ws, "notes.txt"), "组织产物", "utf-8");
    await setOrgWorkspace(home, org.id, ws, { by: ORG_OWNER_IDENTITY });
    expect((await readOrgFile(home, org.id, ORG_OWNER_IDENTITY, "notes.txt")).content).toBe("组织产物");
    await expect(readOrgFile(home, org.id, ORG_OWNER_IDENTITY, "missing.txt"))
      .rejects.toThrow("的工作区里没有这个文件：missing.txt");
    if (process.platform !== "win32") {
      symlinkSync(join(ws, "notes.txt"), join(ws, "link.txt"));
      await expect(readOrgFile(home, org.id, ORG_OWNER_IDENTITY, "link.txt"))
        .rejects.toThrow("组织工作区里的文件不能是符号链接");
    }
  } finally {
    cleanup(home);
  }
});

test("batch100C: catalog 并发发布同名只成一个、文件 0600、并发移除只成一个、安装走 async 读", async () => {
  const home = tmpHome("nyra-b100c-catalog-");
  try {
    const org = await createOrgAsync(home, "目录组", { by: ORG_OWNER_IDENTITY });
    await expect(publishOrgCatalogTemplate(home, org.id, join(home, "没有.yaml"), { by: ORG_OWNER_IDENTITY }))
      .rejects.toThrow(`模板文件不存在或不安全：${join(home, "没有.yaml")}`);
    const file = join(home, "tool_only_test.yaml");
    writeFileSync(file, TEMPLATE, "utf-8");
    const results = await Promise.allSettled([
      publishOrgCatalogTemplate(home, org.id, file, { by: ORG_OWNER_IDENTITY }),
      publishOrgCatalogTemplate(home, org.id, file, { by: ORG_OWNER_IDENTITY }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((r) => r.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect(String((rejected[0] as PromiseRejectedResult).reason))
      .toContain("的私有目录里已有模板 tool_only_test（先移除再重新发布）");
    expect(await listOrgCatalog(home, org.id, ORG_OWNER_IDENTITY)).toHaveLength(1);
    const dest = join(home, ORG_CATALOG_DIR, org.id, "tool-only-test.yaml");
    expect(readFileSync(dest, "utf-8")).toBe(TEMPLATE);
    if (process.platform !== "win32") {
      expect(statSync(dest).mode & 0o777).toBe(0o600);
    }

    const installed = await installOrgCatalogTemplate(home, org.id, "tool_only_test", { by: ORG_OWNER_IDENTITY });
    expect(installed.name).toBe("tool_only_test");
    expect(installed.status).toBe("draft");

    const removes = await Promise.allSettled([
      removeOrgCatalogTemplate(home, org.id, "tool_only_test", { by: ORG_OWNER_IDENTITY }),
      removeOrgCatalogTemplate(home, org.id, "tool_only_test", { by: ORG_OWNER_IDENTITY }),
    ]);
    expect(removes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(removes.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(await listOrgCatalog(home, org.id, ORG_OWNER_IDENTITY)).toHaveLength(0);
    expect(existsSync(dest)).toBe(false);
  } finally {
    cleanup(home);
  }
});
