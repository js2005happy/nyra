// tests/node/test-batch105-notes-memory-async.test.ts — 第 105 批。
// 钉住：notes search/backlinks/attach/detach/read Async 双生与同步版
// 等价、notesMain 子命令全 async、tools notes 面切 async（守卫读源）；
// memoryBrowser replaceMemory 入 index_busy 门（在飞拒、文件不改、
// 飞行后同 revision 重试）；网关 index_busy 专用码 409+code（守卫读源）。
import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  attachNoteLibraryAsync, detachNoteLibraryAsync, loadNoteLibrariesAsync,
  noteBacklinks, noteBacklinksAsync, notesMain, readNoteText, readNoteTextAsync,
  searchNotes, searchNotesAsync,
} from "../../src/notes.ts";
import { listMemoryEntriesAsync, MemoryDeleteError } from "../../src/memory.ts";
import { inspectMemory, replaceMemory } from "../../src/memoryBrowser.ts";

const root = join(import.meta.dir, "..", "..");
const tmpHome = (tag: string) => mkdtempSync(join(tmpdir(), `nyra-b105-${tag}-`));

async function seedNotes(home: string): Promise<string> {
  const libDir = join(home, "vault");
  mkdirSync(libDir, { recursive: true });
  writeFileSync(join(libDir, "甲.md"), "# 甲\n标签 #机器人\n链接 [[乙]]\n正文机器人调试\n", "utf-8");
  writeFileSync(join(libDir, "乙.md"), "# 乙\n回链 [[甲]]\n普通正文\n", "utf-8");
  const lib = await attachNoteLibraryAsync(home, libDir, "库");
  expect(lib.name).toBe("库");
  return libDir;
}

test("batch105: notes Async 双生与同步版等价", async () => {
  const home = tmpHome("notes");
  await seedNotes(home);
  expect(await loadNoteLibrariesAsync(home)).toHaveLength(1);
  if (process.platform !== "win32") expect(statSync(join(home, ".nyra", "notes.json")).mode & 0o777).toBe(0o600); // Windows 无 POSIX 权限位（mode 恒 0o666）
  expect(await searchNotesAsync(home, "机器人")).toEqual(searchNotes(home, "机器人"));
  expect(await noteBacklinksAsync(home, "甲")).toEqual(noteBacklinks(home, "甲"));
  const abs = join(home, "vault", "甲.md");
  expect(await readNoteTextAsync(abs)).toBe(readNoteText(abs));
  await expect(searchNotesAsync(home, "  ")).rejects.toThrow("搜索关键词不能为空");
  expect(await detachNoteLibraryAsync(home, "库")).toBe(true);
  expect(await detachNoteLibraryAsync(home, "库")).toBe(false);
});

test("batch105: notesMain 子命令全 async 可跑", async () => {
  const home = tmpHome("main");
  const libDir = join(home, "vault");
  mkdirSync(libDir, { recursive: true });
  writeFileSync(join(libDir, "甲.md"), "# 甲\n#标签\n[[乙]]\n", "utf-8");
  writeFileSync(join(libDir, "乙.md"), "# 乙\n[[甲]]\n", "utf-8");
  expect(await notesMain(["attach", libDir, "--name", "库"], home)).toBe(0);
  expect(await notesMain(["list"], home)).toBe(0);
  expect(await notesMain(["search", "甲"], home)).toBe(0);
  expect(await notesMain(["tags"], home)).toBe(0);
  expect(await notesMain(["links", "甲"], home)).toBe(0);
  expect(await notesMain(["read", "甲"], home)).toBe(0);
  expect(await notesMain(["detach", "库"], home)).toBe(0);
});

test("batch105: replaceMemory 入 index_busy 门", async () => {
  const home = tmpHome("mem");
  const path = join(home, "MEMORY.md");
  writeFileSync(path, "- 第一条记忆。\n", "utf-8");
  const before = inspectMemory(path);
  const flight = listMemoryEntriesAsync(path, home);
  let caught: unknown = null;
  try {
    replaceMemory(path, before.revision, "- 改写。\n");
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(MemoryDeleteError);
  expect((caught as MemoryDeleteError).reason).toBe("index_busy");
  expect(readFileSync(path, "utf-8")).toBe("- 第一条记忆。\n");
  await flight;
  const after = replaceMemory(path, before.revision, "- 改写。\n");
  expect(after.content).toContain("改写");
});

test("batch105: tools notes 面与网关专用码守卫", () => {
  const tools = readFileSync(join(root, "src/tools.ts"), "utf-8");
  expect(tools).toContain("searchNotesAsync");
  expect(tools).toContain("findNoteFileAsync");
  expect(tools).toContain("writeNoteFileAsync");
  expect(tools).not.toContain("const hits = searchNotes(");
  const gateway = readFileSync(join(root, "src/gateway.ts"), "utf-8");
  expect(gateway.match(/code: "index_busy"|"index_busy"\)/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  expect(gateway).toContain('err.reason === "index_busy"');
});
