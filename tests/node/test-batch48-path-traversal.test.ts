// tests/node/test-batch48-path-traversal.test.ts — 第 48 批路径穿越与符号链接守卫。
// 确定性：不读墙钟、不用网络；软链用例在 Windows 无权限时跳过断言主体。
import { test, expect } from "bun:test";
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync,
  symlinkSync, rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
  normalizeRelForMatch, isWindowsReservedSegment, hasReservedSegment,
  isProtectedRelPath, isWithinCanonical, DEFAULT_DENY_READ_GLOBS,
} from "../../src/pathGuard.ts";
import {
  executeTool, newToolContext, workspaceReadPath, workspaceWritePath,
  isDenyReadPath, type ToolContext,
} from "../../src/tools.ts";
import { resolveExtraDirs } from "../../src/extraDirs.ts";
import { EvidenceStore } from "../../src/evidence.ts";
import { KnowledgeBase } from "../../src/knowledge.ts";
import { enqueueReviewItem, decideReviewItem, applyReviewItem } from "../../src/reviewQueue.ts";
import { loadLock } from "../../src/plugins.ts";
import { sessionPath } from "../../src/memory.ts";
import { createArtifact } from "../../src/artifacts.ts";

const canLink = process.platform !== "win32";
function tmp(prefix: string): string { return mkdtempSync(join(tmpdir(), prefix)); }
function ctx(workdir: string, extra: Partial<ToolContext> = {}): ToolContext {
  return newToolContext({ workdir, mode: "full", interactive: false, ...extra });
}

test("pathGuard 归一化：ADS/尾点/大小写/保留名", () => {
  expect(normalizeRelForMatch(".ENV.")).toBe(".env");
  expect(normalizeRelForMatch("a/.env::$DATA")).toBe("a/.env");
  expect(normalizeRelForMatch("AGENTS.md ")).toBe("agents.md");
  expect(isWindowsReservedSegment("con.md")).toBe(true);
  expect(isWindowsReservedSegment("COM1")).toBe(true);
  expect(isWindowsReservedSegment("console")).toBe(false);
  expect(hasReservedSegment("a/nul.txt")).toBe(true);
  expect(isProtectedRelPath("AGENTS.md.")).toBe(true);
  expect(isProtectedRelPath(".GIT/config")).toBe(true);
  expect(isProtectedRelPath("src/index.ts")).toBe(false);
  expect(DEFAULT_DENY_READ_GLOBS.length).toBe(17);
});

test("deny-read 归一化命中 .ENV/.env./ADS，普通文件放行", () => {
  const work = tmp("nyra48-deny-");
  const c = ctx(work);
  expect(isDenyReadPath(c, join(work, ".ENV"))).not.toBeNull();
  expect(isDenyReadPath(c, join(work, ".env."))).not.toBeNull();
  expect(isDenyReadPath(c, join(work, ".env::$DATA"))).not.toBeNull();
  expect(isDenyReadPath(c, join(work, "sub", ".gnupg", "key"))).not.toBeNull();
  expect(isDenyReadPath(c, join(work, "readme.md"))).toBeNull();
  rmSync(work, { recursive: true, force: true });
});

test("workspace 读写拒保留名与受保护尾点变体", () => {
  const work = tmp("nyra48-res-");
  const c = ctx(work);
  expect(() => workspaceWritePath(c, "con.md")).toThrow();
  expect(() => workspaceWritePath(c, "AGENTS.md.")).toThrow();
  expect(() => workspaceReadPath(c, "nul")).toThrow();
  expect(() => workspaceWritePath(c, "../escape.txt")).toThrow();
  rmSync(work, { recursive: true, force: true });
});

test("grep 不跟随软链到区外、断链不崩", async () => {
  if (!canLink) return;
  const work = tmp("nyra48-grep-");
  const outside = tmp("nyra48-out-");
  writeFileSync(join(outside, "secret.txt"), "TOPSECRET48\n");
  writeFileSync(join(work, "ok.txt"), "hello48\n");
  symlinkSync(join(outside, "secret.txt"), join(work, "link.txt"));
  symlinkSync(join(outside, "nope.txt"), join(work, "broken.txt"));
  symlinkSync(outside, join(work, "linkdir"));
  const out = await executeTool("grep_search", { pattern: "hello48", path: "." }, ctx(work));
  expect(out).toContain("hello48");
  const out2 = await executeTool("grep_search", { pattern: "TOPSECRET48", path: "." }, ctx(work));
  expect(out2).not.toContain("TOPSECRET48");
  rmSync(work, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

test("describe_image 区外路径拒绝", async () => {
  const work = tmp("nyra48-img-");
  const outside = tmp("nyra48-imgout-");
  writeFileSync(join(outside, "x.png"), Buffer.from([0x89, 0x50]));
  const rel = relative(work, join(outside, "x.png"));
  const out = await executeTool("describe_image", { path: rel }, ctx(work));
  expect(out).not.toContain("data:image");
  rmSync(work, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

test("extra-dir 软链指向工作区祖先被拒、额外根内受保护文件被拒", () => {
  if (!canLink) return;
  const base = tmp("nyra48-extra-");
  const work = join(base, "proj", "sub");
  mkdirSync(work, { recursive: true });
  const link = join(base, "link-to-proj");
  symlinkSync(join(base, "proj"), link);
  const r = resolveExtraDirs([link], { workdir: work, checkExists: true });
  expect(r.ok.length).toBe(0);
  const extra = join(base, "extra");
  mkdirSync(extra);
  const c = ctx(work, { extraWriteDirs: [extra] } as Partial<ToolContext>);
  const relAgents = relative(work, join(extra, "AGENTS.md"));
  expect(() => workspaceWritePath(c, relAgents)).toThrow();
  rmSync(base, { recursive: true, force: true });
});

test("evidence sessionId 穿越拒绝且不建目录", () => {
  const base = tmp("nyra48-ev-");
  expect(() => new EvidenceStore(base, "../../evil")).toThrow();
  expect(() => new EvidenceStore(base, "con")).toThrow();
  expect(existsSync(join(base, "..", "evil"))).toBe(false);
  rmSync(base, { recursive: true, force: true });
});

test("knowledge 名字 .. 拒绝", () => {
  const home = tmp("nyra48-kb-");
  const kb = new KnowledgeBase(home);
  expect(() => kb.create("..")).toThrow();
  expect(() => kb.remove("..")).toThrow();
  rmSync(home, { recursive: true, force: true });
});

test("reviewQueue apply 拒 worktree 软链文件", () => {
  if (!canLink) return;
  const home = tmp("nyra48-rq-home-");
  const work = tmp("nyra48-rq-work-");
  const wt = tmp("nyra48-rq-wt-");
  const outside = tmp("nyra48-rq-out-");
  writeFileSync(join(outside, "secret.txt"), "SECRET48");
  symlinkSync(join(outside, "secret.txt"), join(wt, "a.txt"));
  const { item } = enqueueReviewItem(home, {
    source: "delegate", title: "t", changedFiles: ["a.txt"],
    workdir: work, worktreePath: wt,
  } as never);
  decideReviewItem(home, item.id, "approved", { by: "test" });
  expect(() => applyReviewItem(home, item.id)).toThrow();
  expect(existsSync(join(work, "a.txt"))).toBe(false);
  for (const d of [home, work, wt, outside]) rmSync(d, { recursive: true, force: true });
});

test("plugins 锁定文件穿越键被丢弃", () => {
  const home = tmp("nyra48-plug-");
  mkdirSync(join(home, "plugins"), { recursive: true });
  // lockPath 位置以 loadLock 为准：先写候选两处，读回断言
  const lock = {
    version: 1,
    plugins: {
      demo: {
        name: "demo", version: "1", files: {
          "plugin.json": "a", "../../evil.txt": "b", "skills/ok.md": "c",
          "skills/../../evil.md": "d",
        },
      },
    },
  };
  // 找 lock 文件名：与 plugins.ts lockPath 同口径（home 下）
  writeFileSync(join(home, "plugins", "installed.json"), JSON.stringify(lock));
  const loaded = loadLock(home);
  const files = loaded.plugins["demo"]?.files ?? {};
  expect(Object.keys(files).sort()).toEqual(["plugin.json", "skills/ok.md"]);
  rmSync(home, { recursive: true, force: true });
});

test("sessionPath/artifacts 拒保留名与尾点", () => {
  expect(() => sessionPath("con", "/tmp")).toThrow();
  expect(() => sessionPath("abc.", "/tmp")).toThrow();
  const home = tmp("nyra48-art-");
  expect(() => createArtifact("con", "t", "markdown", "x", null, home)).toThrow();
  rmSync(home, { recursive: true, force: true });
});

test("isWithinCanonical 软链父目录判区外", () => {
  if (!canLink) return;
  const work = tmp("nyra48-canon-");
  const outside = tmp("nyra48-canon-out-");
  symlinkSync(outside, join(work, "linkdir"));
  expect(isWithinCanonical(work, join(work, "linkdir", "x.txt"))).toBe(false);
  expect(isWithinCanonical(work, join(work, "real.txt"))).toBe(true);
  rmSync(work, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

test("list_dir 断链不崩", async () => {
  if (!canLink) return;
  const work = tmp("nyra48-list-");
  writeFileSync(join(work, "a.txt"), "x");
  symlinkSync(join(work, "nope.txt"), join(work, "broken.txt"));
  const out = await executeTool("list_dir", { path: "." }, ctx(work));
  expect(out).toContain("a.txt");
  rmSync(work, { recursive: true, force: true });
});
