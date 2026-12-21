// tests/node/test-batch104-pathguard-async.test.ts — 第 104 批子任务 C 守卫。
// 口径：同步版调用计数 = /\b<name>\(/ 命中数（Async 双生名带 Async 后缀、
// import 行与注释不带括号，均不计入），与第 103 批守卫同口径。
// 本批结第 103 批 pathGuard 同步契约残余中归本面的两处：
// - notes.ts：findNoteFile / resolveNoteWriteTarget / writeNoteFile 加
//   Async 双生（containment 走 isWithinCanonicalAsync、末段软链走
//   assertNotSymlinkAsync，注册表/扫描/写入全 async），同步版
//   @deprecated 保留兼容，同步守卫计数冻结（assertNotSymlink ×1、
//   isWithinCanonical ×1）；notesMain 的 read/new/write 切 Async 双生。
// - reviewQueue.ts：Async 双生核第 98 批已在、生产 async 调用方已切，
//   第 104 批复核登记，同步核守卫计数冻结（assertNotSymlink ×1、
//   isWithinCanonical ×2），同步版 applyReviewItem @deprecated 不变。
// 其余两处不在本面：templates loadTemplateDefinition 另有人做；
// teamPack 第 103 批已全切 Async 守卫（其守卫在第 103 批测试里）。
// 判定文案 sync/async 逐字一致，下方行为抽测逐条比对。
import { test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  attachNoteLibrary, findNoteFile, findNoteFileAsync,
  resolveNoteWriteTarget, resolveNoteWriteTargetAsync,
  writeNoteFile, writeNoteFileAsync,
} from "../../src/notes.ts";
import {
  applyReviewItem, applyReviewItemAsync, decideReviewItem,
  enqueueReviewItem, getReviewItem,
} from "../../src/reviewQueue.ts";

const root = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf-8");
const countCalls = (src: string, name: string): number =>
  (src.match(new RegExp(`\\b${name}\\(`, "g")) ?? []).length;
const tmp = (tag: string) => mkdtempSync(join(tmpdir(), `nyra-b104-${tag}-`));

/** 挂一个空库 + 库外目录，返回 home/库路径/库外路径。 */
function seedLibrary(): { home: string; lib: string; outside: string } {
  const home = tmp("home");
  const lib = tmp("lib");
  const outside = tmp("outside");
  attachNoteLibrary(home, lib, "库");
  return { home, lib, outside };
}

test("batch104: notes Async 双生落地，同步守卫计数冻结、同步版 @deprecated", () => {
  const n = read("src/notes.ts");
  expect(countCalls(n, "assertNotSymlink")).toBe(1);
  expect(countCalls(n, "isWithinCanonical")).toBe(1);
  expect(countCalls(n, "canonicalizePath")).toBe(0);
  expect(countCalls(n, "assertNotSymlinkAsync")).toBe(1);
  expect(countCalls(n, "isWithinCanonicalAsync")).toBe(1);
  // isWithinAsync 定义 ×1 + find/resolve/write 三处调用。
  expect(countCalls(n, "isWithinAsync")).toBe(4);
  for (const fn of ["findNoteFileAsync", "resolveNoteWriteTargetAsync", "writeNoteFileAsync"]) {
    expect(n).toContain(`export async function ${fn}(`);
    expect(n).toContain(`async 路径改用 ${fn}`); // 第106批：105 注释压缩删后缀，守卫随口径
  }
  expect((n.match(/@deprecated 第 104 批登记/g) ?? []).length).toBe(3);
  // notesMain（async 调用方）read/new/write 切 Async 双生。
  expect(n).toContain("await findNoteFileAsync(home, ref,");
  expect(countCalls(n, "writeNoteFileAsync")).toBe(3); // 定义 ×1 + new/write ×2
  expect(n).toContain("await writeNoteFileAsync(home, { library:");
  expect(n).toContain("await writeNoteFileAsync(home, {");
  // 第 103 批残余标记保留（历史登记），且已注明本批结清。
  expect((n.match(/第 103 批残余/g) ?? []).length).toBe(2);
  expect((n.match(/第 103 批残余（第 104 批已结）/g) ?? []).length).toBe(2);
  expect(n).not.toMatch(/angel/i);
});

test("batch104: reviewQueue 同步核计数冻结，Async 核与复核登记在位", () => {
  const r = read("src/reviewQueue.ts");
  expect(countCalls(r, "assertNotSymlink")).toBe(1);
  expect(countCalls(r, "isWithinCanonical")).toBe(2);
  expect(countCalls(r, "canonicalizePath")).toBe(0);
  expect(countCalls(r, "assertNotSymlinkAsync")).toBe(1);
  expect(countCalls(r, "isWithinCanonicalAsync")).toBe(2);
  expect(r).toContain("第 103 批残余：本核是同步公开 API applyReviewItem 的同步核");
  expect(r).toContain("第 104 批复核：applyReviewItem 已 @deprecated");
  expect(r).toContain("@deprecated 第 98 批登记：async 路径改用 applyReviewItemAsync；同步版保留兼容。");
  expect(r).toContain("await applyReviewItemAsync(home, id,");
  expect(r).not.toMatch(/angel/i);
});

test("batch104: notes Async 双生写/找/解析与同步版口径一致", async () => {
  const { home, lib } = seedLibrary();
  const created = await writeNoteFileAsync(home, { title: "调试手记", content: "# 调试手记\n\n今天调了伺服。" });
  expect(created.created).toBe(true);
  expect(created.file.rel).toBe("调试手记.md");
  expect(created.file.title).toBe("调试手记");
  expect(readFileSync(join(lib, "调试手记.md"), "utf-8")).toBe("# 调试手记\n\n今天调了伺服。\n");

  const sub = await writeNoteFileAsync(home, { path: "子目录/追加测试", content: "第一行" });
  expect(sub.created).toBe(true);
  const appended = await writeNoteFileAsync(home, { path: "子目录/追加测试", content: "第二行", append: true });
  expect(appended.created).toBe(false);
  expect(readFileSync(join(lib, "子目录", "追加测试.md"), "utf-8")).toBe("第一行\n\n第二行\n");
  const overwritten = await writeNoteFileAsync(home, { path: "子目录/追加测试.md", content: "只剩这行" });
  expect(overwritten.created).toBe(false);
  expect(readFileSync(join(lib, "子目录", "追加测试.md"), "utf-8")).toBe("只剩这行\n");

  // 按路径 / 按标题找，与同步版结果一致。
  expect((await findNoteFileAsync(home, "子目录/追加测试.md"))?.rel).toBe("子目录/追加测试.md");
  expect((await findNoteFileAsync(home, "调试手记"))?.rel).toBe("调试手记.md");
  expect(await findNoteFileAsync(home, "不存在的笔记")).toBeNull();
  expect(findNoteFile(home, "调试手记")?.rel).toBe("调试手记.md");

  // 目标解析：path/title 与同步版同 abs。
  const viaPath = await resolveNoteWriteTargetAsync(home, { path: "子目录/新篇" });
  expect(viaPath.abs).toBe(resolveNoteWriteTarget(home, { path: "子目录/新篇" }).abs);
  const viaTitle = await resolveNoteWriteTargetAsync(home, { title: "新篇" });
  expect(viaTitle.abs).toBe(join(realpathSync(lib), "新篇.md")); // macOS /var→/private/var canonical
});

test("batch104: notes Async 双生报错文案与同步版逐字一致", async () => {
  const { home } = seedLibrary();
  await writeNoteFileAsync(home, { title: "同名", content: "甲" });
  // 重名标题：sync/async 同文案（第二篇放子目录、标题相同）。
  await writeNoteFileAsync(home, { path: "子目录/另一篇", content: "# 同名\n\n乙" });
  let syncMsg = "";
  try { findNoteFile(home, "同名"); } catch (err) { syncMsg = err instanceof Error ? err.message : String(err); }
  let asyncMsg = "";
  try { await findNoteFileAsync(home, "同名"); } catch (err) { asyncMsg = err instanceof Error ? err.message : String(err); }
  expect(syncMsg).toContain("有 2 篇同名笔记");
  expect(asyncMsg).toBe(syncMsg);

  await expect(findNoteFileAsync(home, "  ")).rejects.toThrow("须给笔记路径或标题");
  await expect(findNoteFileAsync(home, "x", "没这个库"))
    .rejects.toThrow("没有名为 没这个库 的笔记库（先 nyra notes list 看看）");
  const emptyHome = tmp("empty");
  await expect(findNoteFileAsync(emptyHome, "x"))
    .rejects.toThrow("还没挂任何笔记库（先 nyra notes attach <文件夹> 挂一个）");
  await expect(resolveNoteWriteTargetAsync(emptyHome, { title: "x" }))
    .rejects.toThrow("还没挂任何笔记库（先 nyra notes attach <文件夹> 挂一个）");
  await expect(resolveNoteWriteTargetAsync(home, { path: "/tmp/绝对路径" }))
    .rejects.toThrow("笔记路径须是库内相对路径：/tmp/绝对路径");
  await expect(resolveNoteWriteTargetAsync(home, {}))
    .rejects.toThrow("写笔记须给 title（标题）或 path（库内相对路径）之一");
  await expect(writeNoteFileAsync(home, { title: "空", content: "   " }))
    .rejects.toThrow("笔记内容不能为空");
});

test("batch104: notes Async 双生软链/越界拒绝与同步版逐字一致", async () => {
  const { home, lib, outside } = seedLibrary();
  writeFileSync(join(outside, "secret.md"), "机密\n", "utf-8");
  symlinkSync(join(outside, "secret.md"), join(lib, "link.md"));
  symlinkSync(join(lib, "不存在.md"), join(lib, "dangle.md"));
  symlinkSync(outside, join(lib, "dirlink"));

  for (const path of ["../逃逸", "link", "dirlink/secret"]) {
    let syncMsg = "";
    try { writeNoteFile(home, { path, content: "x" }); } catch (err) { syncMsg = err instanceof Error ? err.message : String(err); }
    let asyncMsg = "";
    try { await writeNoteFileAsync(home, { path, content: "x" }); } catch (err) { asyncMsg = err instanceof Error ? err.message : String(err); }
    expect(syncMsg, path).toBe(`笔记路径越出笔记库：${path}`);
    expect(asyncMsg, path).toBe(syncMsg);
  }
  // 悬空软链：containment 放行、末段软链拒绝，文案带 abs 且 sync/async 一致。
  let syncMsg = "";
  try { writeNoteFile(home, { path: "dangle", content: "x" }); } catch (err) { syncMsg = err instanceof Error ? err.message : String(err); }
  let asyncMsg = "";
  try { await writeNoteFileAsync(home, { path: "dangle", content: "x" }); } catch (err) { asyncMsg = err instanceof Error ? err.message : String(err); }
  expect(syncMsg).toBe(`拒绝操作符号链接路径：${join(realpathSync(lib), "dangle.md")}`);
  expect(asyncMsg).toBe(syncMsg);
  // 库外文件没被写动。
  expect(readFileSync(join(outside, "secret.md"), "utf-8")).toBe("机密\n");
  // 按路径找软链出库的笔记：不命中。
  expect(await findNoteFileAsync(home, "link.md")).toBeNull();
  expect(findNoteFile(home, "link.md")).toBeNull();
});

test("batch104: reviewQueue apply 软链越界 sync/async 文案一致、状态保持 approved", async () => {
  const setup = () => {
    const home = tmp("rq-home");
    const wt = tmp("rq-wt");
    const wd = tmp("rq-wd");
    const outside = tmp("rq-outside");
    writeFileSync(join(outside, "secret.txt"), "机密\n", "utf-8");
    symlinkSync(outside, join(wt, "sub"));
    const item = enqueueReviewItem(home, {
      source: "parallel", title: "软链越界", workdir: wd, worktreePath: wt,
      changedFiles: ["sub/secret.txt"],
    }).item;
    decideReviewItem(home, item.id, "approved", { by: "cli" });
    return { home, wd, item };
  };
  const syncSide = setup();
  let syncMsg = "";
  try { applyReviewItem(syncSide.home, syncSide.item.id); } catch (err) { syncMsg = err instanceof Error ? err.message : String(err); }
  const asyncSide = setup();
  let asyncMsg = "";
  try { await applyReviewItemAsync(asyncSide.home, asyncSide.item.id); } catch (err) { asyncMsg = err instanceof Error ? err.message : String(err); }
  expect(syncMsg).toContain("改动文件经软链越出 worktree，拒绝应用：sub/secret.txt");
  expect(asyncMsg).toBe(syncMsg);
  expect(getReviewItem(asyncSide.home, asyncSide.item.id).status).toBe("approved");

  // 目标侧目录软链：workdir 内预埋 sub -> 库外，async 核拒绝覆盖区外。
  const home = tmp("rq2-home");
  const wt = tmp("rq2-wt");
  const wd = tmp("rq2-wd");
  const outside = tmp("rq2-outside");
  mkdirSync(join(wt, "sub"), { recursive: true });
  writeFileSync(join(wt, "sub", "ok.txt"), "新内容\n", "utf-8");
  symlinkSync(outside, join(wd, "sub"));
  const item = enqueueReviewItem(home, {
    source: "parallel", title: "目标软链", workdir: wd, worktreePath: wt,
    changedFiles: ["sub/ok.txt"],
  }).item;
  decideReviewItem(home, item.id, "approved", { by: "cli" });
  await expect(applyReviewItemAsync(home, item.id))
    .rejects.toThrow("应用目标经软链越出工作目录，拒绝应用：sub/ok.txt");
  expect(getReviewItem(home, item.id).status).toBe("approved");
});
