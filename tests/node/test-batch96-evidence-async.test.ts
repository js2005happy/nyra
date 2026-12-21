// tests/node/test-batch96-evidence-async.test.ts — 第 96 批面 B 守卫。
//
// EvidenceStore.createAsync/listAsync/readAsync 补齐（构造器/list/read
// 同步版 @deprecated 保留），同步 helper 中介的证据点切 async；
// 校验/序号续排/符号链接拒绝口径与同步版逐字一致，损坏
// fail-closed：读不了抛错，不伪装成「没有证据」。
import { test, expect } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { EvidenceStore } from "../../src/evidence.ts";

const root = join(import.meta.dir, "..", "..");
const readSrc = (p: string) => readFileSync(join(root, p), "utf-8");
const tmpHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const cleanup = (dir: string) => rmSync(dir, { recursive: true, force: true });

test("batch96: EvidenceStore Async 面与 helper 中介证据点已切 async（源码守卫）", () => {
  const evidence = readSrc("src/evidence.ts");
  expect(evidence).toContain("static async createAsync(");
  expect(evidence).toContain("async listAsync(");
  expect(evidence).toContain("async readAsync(");
  expect(evidence).toContain("@deprecated 第 96 批登记：async 路径改用 listAsync");
  expect(evidence).toContain("@deprecated 第 96 批登记：async 路径改用 readAsync");
  // 同步构造器/list/read 保留不删。
  expect(evidence).toContain("constructor(baseDir: string, sessionId: string");
  expect(evidence).toContain("list(): string[]");
  expect(evidence).toContain("read(name: string): string | null");

  // 同步 helper 中介的证据点改走 createAsync+saveAsync（代表性钉点）。
  for (const f of [
    "src/activeMemory.ts", "src/bot/approvalBridge.ts", "src/dream.ts",
    "src/eval/recordedReplay.ts", "src/eval/shadowRun.ts", "src/hitlCli.ts",
    "src/knowledge.ts", "src/proactivity.ts", "src/responsibilities.ts",
    "src/reviewQueue.ts", "src/sessionSearch.ts", "src/soul.ts",
    "src/templates.ts",
  ]) {
    expect(readSrc(f), f).toContain("EvidenceStore.createAsync(");
  }
});

test("batch96: createAsync 既有序号续排、listAsync/readAsync 与同步版等价", async () => {
  const home = tmpHome("nyra-b96-ev-");
  try {
    const base = join(home, "evidence");
    mkdirSync(join(base, "sess1"), { recursive: true });
    writeFileSync(join(base, "sess1", "002_fetch_a.md"), "# 证据 2\n旧二", "utf-8");
    writeFileSync(join(base, "sess1", "005_fetch_b.md"), "# 证据 5\n旧五", "utf-8");
    writeFileSync(join(base, "sess1", "notes.txt"), "非证据", "utf-8");

    const store = await EvidenceStore.createAsync(base, "sess1");
    if (process.platform !== "win32") {
      expect(statSync(store.dir).mode & 0o777).toBe(0o700);
    }
    // 续排从最大序号之后，不回退覆盖既有证据。
    const p = await store.saveAsync("fetch", "https://example.com/c", "新正文");
    expect(basename(p)).toContain("006_fetch_");
    expect(readFileSync(join(base, "sess1", "005_fetch_b.md"), "utf-8")).toContain("旧五");

    expect(await store.listAsync()).toEqual(store.list());
    expect((await store.listAsync()).map((f) => basename(f))).toEqual([
      "002_fetch_a.md", "005_fetch_b.md", basename(p),
    ]);
    expect(await store.readAsync("005_fetch_b.md")).toContain("旧五");
    expect(await store.readAsync(basename(p))).toContain("新正文");
    expect(await store.readAsync("999_fetch_nope.md")).toBeNull();
    // 名字净化口径同同步版：路径分隔符被替换，不越出证据目录。
    expect(await store.readAsync("../005_fetch_b.md")).toBeNull();
  } finally {
    cleanup(home);
  }
});

test("batch96: createAsync 校验/符号链接/dir 是文件 fail-closed", async () => {
  const home = tmpHome("nyra-b96-ev-fail-");
  try {
    const base = join(home, "evidence");
    await expect(EvidenceStore.createAsync(base, "../../x"))
      .rejects.toThrow("证据会话 id 无效：../../x");
    expect(() => new EvidenceStore(base, "../../x")).toThrow("证据会话 id 无效");

    // dir 是普通文件：抛错，绝不返回 index/count 没扫全的半成品。
    mkdirSync(base, { recursive: true });
    writeFileSync(join(base, "sess-file"), "占位", "utf-8");
    await expect(EvidenceStore.createAsync(base, "sess-file")).rejects.toThrow();
    expect(readFileSync(join(base, "sess-file"), "utf-8")).toBe("占位");

    // dir 是符号链接：拒绝，文案同同步版，不跟随建/写目标。
    const target = join(home, "elsewhere");
    mkdirSync(target, { recursive: true });
    try {
      symlinkSync(target, join(base, "sess-link"), "dir");
    } catch {
      return; // 无符号链接权限的平台跳过（Windows CI）
    }
    await expect(EvidenceStore.createAsync(base, "sess-link"))
      .rejects.toThrow("拒绝操作符号链接路径");
    expect(() => new EvidenceStore(base, "sess-link"))
      .toThrow("拒绝操作符号链接路径");
  } finally {
    cleanup(home);
  }
});

test("batch96: listAsync/readAsync 损坏 fail-closed（不存在回空、读不了抛错）", async () => {
  const home = tmpHome("nyra-b96-ev-list-");
  try {
    const store = await EvidenceStore.createAsync(join(home, "evidence"), "sess1");
    const p = await store.saveAsync("fetch", "https://example.com/a", "正文");
    expect(await store.readAsync(basename(p))).toContain("正文");

    // 证据名是目录：readAsync 抛错，不回 null 冒充没有这条证据。
    mkdirSync(join(store.dir, "007_fetch_dir.md"));
    await expect(store.readAsync("007_fetch_dir.md")).rejects.toThrow();

    // 证据文件是符号链接：回 null，绝不跟随读区外内容。
    const outside = join(home, "outside.md");
    writeFileSync(outside, "区外内容", "utf-8");
    try {
      symlinkSync(outside, join(store.dir, "008_fetch_link.md"));
      expect(await store.readAsync("008_fetch_link.md")).toBeNull();
      expect(store.read("008_fetch_link.md")).toBeNull();
    } catch { /* 无符号链接权限的平台跳过这一段 */ }

    // 目录不存在：listAsync 回 []（与同步版一致）。
    rmSync(store.dir, { recursive: true, force: true });
    expect(await store.listAsync()).toEqual([]);
    expect(store.list()).toEqual([]);

    // 目录被换成普通文件：listAsync 抛错，不把读不了伪装成没有证据。
    writeFileSync(store.dir, "占位", "utf-8");
    expect(existsSync(store.dir)).toBe(true);
    await expect(store.listAsync()).rejects.toThrow();
  } finally {
    cleanup(home);
  }
});
