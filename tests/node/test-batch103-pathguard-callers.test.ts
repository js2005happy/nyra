// tests/node/test-batch103-pathguard-callers.test.ts — 第 103 批面 4 守卫。
// 口径：同步版调用计数 = /\b<name>\(/ 命中数（Async 双生名带 Async 后缀、
// import 行与注释不带括号，均不计入）。残余清单（同步契约钉死、已在
// 代码注释登记「第 103 批残余」）：
// - templates.ts：assertNotSymlink ×1（loadTemplateDefinition 同步公开
//   API，无 Async 双生）；isWithinCanonical / canonicalizePath ×0。
// - reviewQueue.ts：assertNotSymlink ×1、isWithinCanonical ×2（同步核
//   applyReviewItemCore，Async 双生核已走 Async 守卫）；canonicalizePath ×0。
// - teamPack.ts：三者 ×0（installTeamPack 已 async，全切 Async 双生）。
// - notes.ts：assertNotSymlink ×1（writeNoteFile 同步公开 API）、
//   isWithinCanonical ×1（isWithin 供同步公开 API 共用）；canonicalizePath ×0。
import { test, expect } from "bun:test";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertNotSymlinkAsync, isWithinCanonicalAsync,
} from "../../src/pathGuard.ts";
import { attachNoteLibrary, writeNoteFile } from "../../src/notes.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const countCalls = (src: string, name: string): number =>
  (src.match(new RegExp(`\\b${name}\\(`, "g")) ?? []).length;
const tmp = (tag: string) => {
  const d = join(tmpdir(), `nyra-b103-${tag}-${process.pid}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(d, { recursive: true });
  return d;
};

test("batch103: templates 试跑物化切 Async 守卫，loadTemplateDefinition 残余登记", () => {
  const t = read("src/templates.ts");
  expect(countCalls(t, "assertNotSymlink")).toBe(1);
  expect(countCalls(t, "isWithinCanonical")).toBe(0);
  expect(countCalls(t, "canonicalizePath")).toBe(0);
  expect(t).toContain("async function materializeTrialFilesAsync(");
  expect(t).not.toContain("function materializeTrialFiles(");
  expect(t).toContain("await materializeTrialFilesAsync(home, def, req.workdir)");
  expect(t).toContain("await assertNotSymlinkAsync(dest, dest)");
  expect(t).toContain("await isWithinCanonicalAsync(workdir, dest)");
  expect(t).toContain("loadTemplateDefinitionAsync"); // 第 104 批已补 Async 双生，103 残余关闭
});

test("batch103: reviewQueue 同步核残余登记，Async 双生核走 Async 守卫", () => {
  const r = read("src/reviewQueue.ts");
  expect(countCalls(r, "assertNotSymlink")).toBe(1);
  expect(countCalls(r, "isWithinCanonical")).toBe(2);
  expect(countCalls(r, "canonicalizePath")).toBe(0);
  expect(r).toContain("await assertNotSymlinkAsync(src, f)");
  expect(countCalls(r, "isWithinCanonicalAsync")).toBe(2);
  expect(r).toContain("第 103 批残余：本核是同步公开 API applyReviewItem 的同步核");
});

test("batch103: teamPack 全切 Async 守卫，notes 同步面残余登记", () => {
  const p = read("src/teamPack.ts");
  expect(countCalls(p, "assertNotSymlink")).toBe(0);
  expect(countCalls(p, "isWithinCanonical")).toBe(0);
  expect(countCalls(p, "canonicalizePath")).toBe(0);
  expect(p).toContain('import { assertNotSymlinkAsync } from "./pathGuard.ts";');
  expect(p).toContain("await assertNotSymlinkAsync(src, src)");
  const n = read("src/notes.ts");
  expect(countCalls(n, "assertNotSymlink")).toBe(1);
  expect(countCalls(n, "isWithinCanonical")).toBe(1);
  expect(countCalls(n, "canonicalizePath")).toBe(0);
  expect((n.match(/第 103 批残余/g) ?? []).length).toBe(2);
  for (const f of ["src/templates.ts", "src/reviewQueue.ts", "src/teamPack.ts", "src/notes.ts"]) {
    expect(read(f), f).not.toMatch(/angel/i);
  }
});

test("batch103: 软链/越界行为抽测（Async 守卫 + notes 同步面口径不变）", async () => {
  const base = tmp("guard");
  const inside = join(base, "inside");
  const outside = join(base, "outside");
  mkdirSync(inside, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "secret.md"), "机密\n", "utf-8");
  symlinkSync(join(outside, "secret.md"), join(inside, "link.md"));
  symlinkSync(join(inside, "不存在.md"), join(inside, "dangle.md"));
  // Async 双生：末段软链（含悬空）拒绝、普通不存在路径放行。
  await expect(assertNotSymlinkAsync(join(inside, "link.md"), "link.md"))
    .rejects.toThrow("拒绝操作符号链接路径：link.md");
  await expect(assertNotSymlinkAsync(join(inside, "dangle.md"), "dangle.md"))
    .rejects.toThrow("拒绝操作符号链接路径：dangle.md");
  await assertNotSymlinkAsync(join(inside, "new.md"), "new.md");
  // Async 双生：软链越界判 false、库内判 true。
  expect(await isWithinCanonicalAsync(inside, join(inside, "link.md"))).toBe(false);
  expect(await isWithinCanonicalAsync(inside, join(inside, "new.md"))).toBe(true);
  // notes 同步面：软链指向库外按越界拒绝，悬空软链按软链拒绝，文案不变。
  const home = tmp("home");
  attachNoteLibrary(home, inside);
  expect(() => writeNoteFile(home, { path: "link", content: "x" })).toThrow("越出笔记库");
  expect(() => writeNoteFile(home, { path: "dangle", content: "x" })).toThrow("拒绝操作符号链接路径");
  expect(() => writeNoteFile(home, { path: "../逃逸", content: "x" })).toThrow("越出笔记库");
});
