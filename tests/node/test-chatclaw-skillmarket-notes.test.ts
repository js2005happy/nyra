// tests/node/test-chatclaw-skillmarket-notes.test.ts — ChatClaw 对标序列第 3 件：
// 技能市场模型工具（skill_market_install，复用 nyra market 的三道门与安装账本）
// 与本地笔记库（Obsidian 双向兼容：注册表、就地搜索、标签、双向链接、CLI 与模型工具）。
// 全部本地临时 home，不连真实服务、不调模型、不克隆远程仓库。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync, mkdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  attachNoteLibrary, detachNoteLibrary, loadNoteLibraries, defaultNoteLibrary,
  listNoteFiles, parseNoteFrontmatter, extractNoteTags, extractNoteLinks,
  searchNotes, findNoteFile, sanitizeNoteFilename, writeNoteFile, noteBacklinks,
  notesMain, notesRegistryPath,
} from "../../src/notes.ts";
import {
  addMarketSourceAsync, verifyMarketplaceEntryAsync, resolveMarketEntry, listInstalled,
} from "../../src/marketplace.ts";
import { executeTool, newToolContext, type ToolContext } from "../../src/tools.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function fullCtx(workdir: string, home: string): ToolContext {
  return newToolContext({ workdir, mode: "full", interactive: false, home });
}

function makeVault(root: string): string {
  const vault = join(root, "vault");
  mkdirSync(join(vault, "读书笔记"), { recursive: true });
  mkdirSync(join(vault, ".obsidian"), { recursive: true });
  writeFileSync(join(vault, "读书笔记", "机器人入门.md"), [
    "---",
    "title: 机器人入门",
    "tags: [机器人, 学习]",
    "---",
    "",
    "# 机器人入门",
    "",
    "工业机器人调试要先学 PLC 与伺服驱动。#机器人 #入门",
    "",
    "相关：[[伺服驱动笔记]]、[[PLC 学习]]。",
    "",
  ].join("\n"), "utf-8");
  writeFileSync(join(vault, "伺服驱动笔记.md"), [
    "# 伺服驱动笔记",
    "",
    "伺服驱动器调参：先设刚性，再调增益。#机器人",
    "",
    "```",
    "#代码块里的标签不算",
    "```",
    "",
    "回链：[[机器人入门]]。",
    "",
  ].join("\n"), "utf-8");
  writeFileSync(join(vault, ".obsidian", "config"), "ignore me\n", "utf-8");
  writeFileSync(join(vault, "不是笔记.txt"), "txt 不算笔记\n", "utf-8");
  // macOS 上 /var 是到 /private/var 的软链：attachNoteLibrary 存的是
  // realpath 后的规范路径，测试用的 vault 也取规范路径再比。
  return realpathSync(vault);
}

test("NotesTest.test_attach_list_detach_registry", () => {
  const home = tmpHome("notes-home-");
  const vault = makeVault(home);
  expect(loadNoteLibraries(home)).toEqual([]);
  expect(defaultNoteLibrary(home)).toBeNull();
  const lib = attachNoteLibrary(home, vault, "我的笔记");
  expect(lib.name).toBe("我的笔记");
  expect(lib.path).toBe(vault);
  // 注册表 0600、原子写（先写临时文件再改名，不留 .tmp 残留）。
  // Windows 没有 Unix 文件权限位，0600 断言只在非 Windows 上验。
  if (process.platform !== "win32") expect(statSync(notesRegistryPath(home)).mode & 0o777).toBe(0o600);
  expect(loadNoteLibraries(home).length).toBe(1);
  expect(defaultNoteLibrary(home)?.name).toBe("我的笔记");
  // 同名、同文件夹重复挂接都拒绝。
  expect(() => attachNoteLibrary(home, vault, "我的笔记")).toThrow("已挂接");
  expect(() => attachNoteLibrary(home, vault, "另一个名")).toThrow("已挂接");
  expect(() => attachNoteLibrary(home, join(home, "不存在"), "空")).toThrow("不存在");
  expect(detachNoteLibrary(home, "没有这个库")).toBe(false);
  expect(detachNoteLibrary(home, "我的笔记")).toBe(true);
  expect(loadNoteLibraries(home)).toEqual([]);
  // 取消挂接只删注册记录，文件夹里的笔记原样不动。
  expect(existsSync(join(vault, "伺服驱动笔记.md"))).toBe(true);
});

test("NotesTest.test_list_files_skips_hidden_and_non_md", () => {
  const home = tmpHome("notes-home-");
  const vault = makeVault(home);
  const lib = attachNoteLibrary(home, vault);
  const files = listNoteFiles(lib);
  expect(files.map((f) => f.rel).sort()).toEqual(["伺服驱动笔记.md", "读书笔记/机器人入门.md"]);
  // 标题：frontmatter title 优先，其次一级标题，最后文件名。
  expect(files.find((f) => f.rel === "读书笔记/机器人入门.md")?.title).toBe("机器人入门");
  expect(files.find((f) => f.rel === "伺服驱动笔记.md")?.title).toBe("伺服驱动笔记");
});

test("NotesTest.test_tags_links", () => {
  const home = tmpHome("notes-home-");
  const vault = makeVault(home);
  attachNoteLibrary(home, vault);
  const intro = readFileSync(join(vault, "读书笔记", "机器人入门.md"), "utf-8");
  const servo = readFileSync(join(vault, "伺服驱动笔记.md"), "utf-8");
  // frontmatter tags + 行内 #tag；中文标点后的标签也算；围栏代码块里的不算。
  expect(parseNoteFrontmatter(intro).tags).toEqual(["机器人", "学习"]);
  expect(extractNoteTags(intro)).toEqual(["入门", "学习", "机器人"]);
  expect(extractNoteTags(servo)).toEqual(["机器人"]);
  // 双向链接：[[目标]] 与 [[目标|别名]] 都只取目标。
  expect(extractNoteLinks(intro)).toEqual(["伺服驱动笔记", "PLC 学习"]);
  expect(extractNoteLinks(servo)).toEqual(["机器人入门"]);
  expect(noteBacklinks(home, "机器人入门").map((f) => f.rel)).toEqual(["伺服驱动笔记.md"]);
  expect(noteBacklinks(home, "伺服驱动笔记").map((f) => f.rel)).toEqual(["读书笔记/机器人入门.md"]);
  expect(noteBacklinks(home, "不存在的笔记")).toEqual([]);
});

test("NotesTest.test_search_scoring", () => {
  const home = tmpHome("notes-home-");
  const vault = makeVault(home);
  attachNoteLibrary(home, vault);
  // 标题 +3、标签 +2、正文 +1：伺服驱动笔记标题含“伺服”得 4 分，机器人入门正文含“伺服”得 1 分。
  const hits = searchNotes(home, "伺服");
  expect(hits.map((h) => h.rel)).toEqual(["伺服驱动笔记.md", "读书笔记/机器人入门.md"]);
  expect(hits[0].score).toBe(4);
  expect(hits[1].score).toBe(1);
  // 标签命中：搜“学习”命中带该标签的机器人入门（标签 +2，正文里的 [[PLC 学习]] 再 +1）。
  const tagHits = searchNotes(home, "学习");
  expect(tagHits.map((h) => h.rel)).toEqual(["读书笔记/机器人入门.md"]);
  expect(tagHits[0].score).toBe(3);
  expect(searchNotes(home, "不存在的词")).toEqual([]);
  expect(searchNotes(home, "伺服", { limit: 1 }).length).toBe(1);
  expect(() => searchNotes(home, "  ")).toThrow("关键词不能为空");
  expect(() => searchNotes(home, "伺服", { library: "没有这个库" })).toThrow("没有名为");
  const home2 = tmpHome("notes-home-");
  expect(() => searchNotes(home2, "伺服")).toThrow("还没挂任何笔记库");
});

test("NotesTest.test_find_note", () => {
  const home = tmpHome("notes-home-");
  const vault = makeVault(home);
  attachNoteLibrary(home, vault);
  expect(findNoteFile(home, "读书笔记/机器人入门.md")?.title).toBe("机器人入门");
  expect(findNoteFile(home, "机器人入门")?.rel).toBe("读书笔记/机器人入门.md");
  expect(findNoteFile(home, "伺服驱动笔记")?.rel).toBe("伺服驱动笔记.md");
  expect(findNoteFile(home, "不存在的笔记")).toBeNull();
  // 标题重名时报错并列出候选，不瞎猜。
  writeFileSync(join(vault, "机器人入门.md"), "# 机器人入门\n\n另一篇同名笔记。\n", "utf-8");
  expect(() => findNoteFile(home, "机器人入门")).toThrow("同名笔记");
  // 路径仍能精确指明是哪一篇。
  expect(findNoteFile(home, "机器人入门.md")?.rel).toBe("机器人入门.md");
});

test("NotesTest.test_sanitize_filename", () => {
  expect(sanitizeNoteFilename("调试手记")).toBe("调试手记.md");
  expect(sanitizeNoteFilename("a/b:c*d?e")).toBe("a-b-c-d-e.md");
  expect(sanitizeNoteFilename("  带空格  ")).toBe("带空格.md");
  expect(() => sanitizeNoteFilename(".")).toThrow("转不成文件名");
  expect(() => sanitizeNoteFilename("..")).toThrow("转不成文件名");
  expect(() => sanitizeNoteFilename("///")).toThrow("转不成文件名");
});

test("NotesTest.test_write_note", () => {
  const home = tmpHome("notes-home-");
  const vault = makeVault(home);
  attachNoteLibrary(home, vault);
  // 标题进库根目录。
  const created = writeNoteFile(home, { title: "调试手记", content: "# 调试手记\n\n今天调了伺服刚性。" });
  expect(created.created).toBe(true);
  expect(created.file.rel).toBe("调试手记.md");
  expect(existsSync(join(vault, "调试手记.md"))).toBe(true);
  // 路径可带子目录（不存在则建）；.md 后缀可省。
  const sub = writeNoteFile(home, { path: "读书笔记/追加测试", content: "追加一行" });
  expect(sub.file.rel).toBe("读书笔记/追加测试.md");
  // append 追加到末尾；默认覆盖整篇。
  const appended = writeNoteFile(home, { path: "读书笔记/追加测试", content: "第二行", append: true });
  expect(appended.created).toBe(false);
  expect(readFileSync(join(vault, "读书笔记", "追加测试.md"), "utf-8")).toContain("追加一行\n\n第二行");
  const overwritten = writeNoteFile(home, { path: "读书笔记/追加测试", content: "只剩这行" });
  expect(readFileSync(join(vault, "读书笔记", "追加测试.md"), "utf-8")).toBe("只剩这行\n");
  // 越出库的路径、空内容、缺 title/path 都拒绝。
  expect(() => writeNoteFile(home, { path: "../逃逸", content: "x" })).toThrow("越出笔记库");
  expect(() => writeNoteFile(home, { path: "/tmp/绝对路径", content: "x" })).toThrow("库内相对路径");
  expect(() => writeNoteFile(home, { title: "空", content: "   " })).toThrow("内容不能为空");
  expect(() => writeNoteFile(home, { content: "没目标" })).toThrow("title（标题）或 path");
  const home2 = tmpHome("notes-home-");
  expect(() => writeNoteFile(home2, { title: "空库", content: "x" })).toThrow("还没挂任何笔记库");
});

test("NotesTest.test_notes_cli", async () => {
  const home = tmpHome("notes-home-");
  const vault = makeVault(home);
  const out: string[] = [];
  const err: string[] = [];
  const origOut = process.stdout.write.bind(process.stdout);
  const origErr = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: unknown) => { out.push(String(chunk)); return true; }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown) => { err.push(String(chunk)); return true; }) as typeof process.stderr.write;
  try {
    expect(await notesMain(["attach", vault, "--name", "我的笔记"], home)).toBe(0);
    expect(await notesMain(["list"], home)).toBe(0);
    expect(await notesMain(["search", "伺服"], home)).toBe(0);
    expect(await notesMain(["read", "机器人入门"], home)).toBe(0);
    expect(await notesMain(["tags"], home)).toBe(0);
    expect(await notesMain(["links", "机器人入门"], home)).toBe(0);
    expect(await notesMain(["write", "调试手记", "--content", "今天调了伺服。"], home)).toBe(0);
    expect(await notesMain(["new", "待办清单"], home)).toBe(0);
    expect(await notesMain(["detach", "不存在"], home)).toBe(1);
    expect(await notesMain(["read"], home)).toBe(2);
    expect(await notesMain(["不知道这个命令"], home)).toBe(2);
  } finally {
    process.stdout.write = origOut;
    process.stderr.write = origErr;
  }
  const joined = out.join("");
  expect(joined).toContain("已挂上笔记库 我的笔记");
  expect(joined).toContain("伺服驱动笔记.md");
  expect(joined).toContain("已新建笔记：[我的笔记] 调试手记.md");
  expect(existsSync(join(vault, "调试手记.md"))).toBe(true);
  expect(existsSync(join(vault, "待办清单.md"))).toBe(true);
});

test("NotesTest.test_model_tools_roundtrip", async () => {
  const home = tmpHome("notes-home-");
  const workdir = tmpHome("notes-work-");
  const vault = makeVault(home);
  attachNoteLibrary(home, vault);
  const ctx = fullCtx(workdir, home);
  // 没挂库时报错里带挂接指引（用另一个空 home 验）。
  const emptyCtx = fullCtx(workdir, tmpHome("notes-home-"));
  expect(await executeTool("notes_search", { query: "伺服" }, emptyCtx)).toContain("还没挂任何笔记库");
  // 写 → 搜 → 读 全程走模型工具（不给名时库名默认取文件夹名 vault）。
  const written = await executeTool("notes_write", { title: "调试手记", content: "# 调试手记\n\n今天调了伺服刚性。" }, ctx);
  expect(written).toContain("已新建笔记：[vault] 调试手记.md");
  const found = await executeTool("notes_search", { query: "刚性" }, ctx);
  expect(found).toContain("调试手记.md");
  const read = await executeTool("notes_read", { ref: "调试手记" }, ctx);
  expect(read).toContain("今天调了伺服刚性");
  // 追加与参数校验。
  const appended = await executeTool("notes_write", { path: "调试手记", content: "刚性又调了一档。", append: true }, ctx);
  expect(appended).toContain("已追加到");
  expect(await executeTool("notes_write", { content: "没目标" }, ctx)).toContain("title（标题）或 path");
  expect(await executeTool("notes_write", { title: "a", path: "b", content: "x" }, ctx)).toContain("二选一");
  expect(await executeTool("notes_read", { ref: "不存在的笔记" }, ctx)).toContain("找不到笔记");
  expect(await executeTool("notes_search", { query: "" }, ctx)).toContain("须给 query");
});

function makeMarket(root: string): string {
  const market = join(root, "market");
  mkdirSync(market, { recursive: true });
  writeFileSync(join(market, "index.json"), JSON.stringify({
    version: 1,
    name: "测试市场",
    entries: [
      { id: "good-skill", kind: "skill", name: "good-skill", version: "0.1.0", description: "干净的测试技能", author: "tester", license: "MIT", path: "good-skill.md" },
      { id: "bad-skill", kind: "skill", name: "bad-skill", version: "0.1.0", description: "声明了不存在工具的技能", author: "tester", license: "MIT", path: "bad-skill.md" },
      { id: "test-bot", kind: "bot", name: "test-bot", version: "0.1.0", description: "最小机器人", author: "tester", license: "MIT", path: "test-bot" },
    ],
  }, null, 2), "utf-8");
  writeFileSync(join(market, "good-skill.md"), [
    "---",
    "name: good-skill",
    "description: 干净的测试技能",
    "allowed-tools: read_file",
    "---",
    "",
    "# 做法",
    "",
    "先读文件，再动手。",
    "",
  ].join("\n"), "utf-8");
  writeFileSync(join(market, "bad-skill.md"), [
    "---",
    "name: bad-skill",
    "description: 声明了不存在工具的技能",
    "allowed-tools: no_such_tool_xyz",
    "---",
    "",
    "# 做法",
    "",
    "瞎写。",
    "",
  ].join("\n"), "utf-8");
  mkdirSync(join(market, "test-bot", "skills"), { recursive: true });
  writeFileSync(join(market, "test-bot", "bot.json"), JSON.stringify({
    name: "test-bot", version: "0.1.0", description: "最小机器人",
    skills: ["test-bot-skill"], tools: ["read_file"], mode: "readonly",
  }, null, 2), "utf-8");
  writeFileSync(join(market, "test-bot", "skills", "test-bot-skill.md"), [
    "---",
    "name: test-bot-skill",
    "description: 最小机器人带的技能",
    "---",
    "",
    "# 做法",
    "",
    "先读文件。",
    "",
  ].join("\n"), "utf-8");
  return market;
}

test("SkillMarketTest.test_verify_rejects_unknown_allowed_tools", async () => {
  const home = tmpHome("market-home-");
  const market = makeMarket(home);
  await addMarketSourceAsync(home, market);
  const bad = resolveMarketEntry(home, "bad-skill");
  expect(bad).not.toBeNull();
  const verification = await verifyMarketplaceEntryAsync(bad!);
  expect(verification.ok).toBe(false);
  expect(verification.errors.join("\n")).toContain("no_such_tool_xyz");
  const good = resolveMarketEntry(home, "good-skill");
  expect((await verifyMarketplaceEntryAsync(good!)).ok).toBe(true);
});

test("SkillMarketTest.test_model_tool_install", async () => {
  const home = tmpHome("market-home-");
  const workdir = tmpHome("market-work-");
  const market = makeMarket(home);
  await addMarketSourceAsync(home, market);
  const ctx = fullCtx(workdir, home);
  // 声明了不存在工具的技能：三道门第一道就拒绝，不进审批、不落盘。
  expect(await executeTool("skill_market_install", { entry: "bad-skill" }, ctx)).toContain("no_such_tool_xyz");
  expect(existsSync(join(home, "skills", "bad-skill.md"))).toBe(false);
  // 机器人条目：模型工具只装技能包，拒绝并指去 CLI。
  expect(await executeTool("skill_market_install", { entry: "test-bot" }, ctx)).toContain("只装技能包");
  // 查无此条目。
  expect(await executeTool("skill_market_install", { entry: "no-such-entry" }, ctx)).toContain("市场里没有条目");
  // 正常安装：第 52 批起进 ~/.nyra/skills-untrusted/（未信任区）+ 安装账本。
  const installed = await executeTool("skill_market_install", { entry: "good-skill" }, ctx);
  expect(installed).toContain("已安装技能 good-skill v0.1.0");
  expect(existsSync(join(home, "skills-untrusted", "good-skill.md"))).toBe(true);
  expect(existsSync(join(home, "skills", "good-skill.md"))).toBe(false);
  expect(listInstalled(home).some((e) => e.item_name === "good-skill" && e.status === "installed")).toBe(true);
  // 已装过的不覆盖：审批之前就拦住。
  expect(await executeTool("skill_market_install", { entry: "good-skill" }, ctx)).toContain("已安装在");
  // 按技能名（不是 id）也能找到：id 与 name 相同是常态，这里再验一次名字路径。
  expect(await executeTool("skill_market_install", { entry: "good-skill" }, ctx)).toContain("已安装在");
});
