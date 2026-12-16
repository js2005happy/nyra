// tests/node/test-batch84-walk-win32.test.ts — 第 84 批子任务 C 守卫：
// walk 残余收尾（81 批登记）：
// 1) win32 未配对代理（surrogate）名：NTFS 名是 UTF-16，未配对
//    代理不是合法 Unicode 标量、无法准确列出。本地无 windows，
//    判定抽纯函数（hasUnpairedSurrogate /
//    decodeWorktreeWalkEntryName 注入 platform="win32" 模拟
//    win32 形态）：字符串形态含未配对代理、buffer 原始字节是
//    代理 CESU-8 编码（ED A0–BF 80–BF），均整单明示失败
//    reason=unpaired-surrogate-name；合法配对代理（星平面）、
//    合法 U+FFFD、U+D7FF（ED 9F BF）不误伤；非 win32 同字节
//    仍 invalid-utf8-name（81 批口径不变）。
// 2) OS 拒长路径：realpath/opendir/stat 抛 ENAMETOOLONG 映射
//    reason=os-path-too-long 整单明示失败（collect 带标记），
//    不再无标记空交。只认 ENAMETOOLONG 确定码，ENOENT/EINVAL
//    等与真缺失/非法名同码不猜判（纯判定守卫钉住）。
// 全部本地临时目录，不联网。
import { test, expect } from "bun:test";
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  collectGroupPlanWorktreeChanges,
  decodeWorktreeWalkEntryName,
  hasUnpairedSurrogate,
  mapWorktreeWalkOsPathTooLong,
  walkWorktreeFilesAsync,
  WorktreeWalkLimitError,
} from "../../src/cli.ts";

const ROOT = join(import.meta.dir, "../..");

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function expectDecodeFail(
  raw: Buffer | string, platform: string,
): WorktreeWalkLimitError {
  try {
    decodeWorktreeWalkEntryName(raw, platform);
  } catch (err) {
    expect(err).toBeInstanceOf(WorktreeWalkLimitError);
    return err as WorktreeWalkLimitError;
  }
  throw new Error("expected decodeWorktreeWalkEntryName to throw");
}

test("Batch84Walk.test_has_unpaired_surrogate_table", () => {
  // 未配对：孤高、孤低、高后跟 BMP、低高倒置、串尾孤高。
  expect(hasUnpairedSurrogate("\uD800")).toBe(true);
  expect(hasUnpairedSurrogate("\uDC00")).toBe(true);
  expect(hasUnpairedSurrogate("a\uD800.txt")).toBe(true);
  expect(hasUnpairedSurrogate("\uDC00\uD800")).toBe(true);
  expect(hasUnpairedSurrogate("ok\uDBFF")).toBe(true);
  expect(hasUnpairedSurrogate("\uD800\uD800\uDC00")).toBe(true);
  // 合法不误伤：配对星平面、连续配对、BMP、U+FFFD、空串。
  expect(hasUnpairedSurrogate("\uD83D\uDE00.txt")).toBe(false); // 😀
  expect(hasUnpairedSurrogate("\uD834\uDD1E\uD83D\uDE00")).toBe(false);
  expect(hasUnpairedSurrogate("中文.txt")).toBe(false);
  expect(hasUnpairedSurrogate("�.txt")).toBe(false);
  expect(hasUnpairedSurrogate("")).toBe(false);
});

test("Batch84Walk.test_win32_string_unpaired_surrogate_fails_closed", () => {
  const err = expectDecodeFail("a\uD800.txt", "win32");
  expect(err.reason).toBe("unpaired-surrogate-name");
  expect(err.limit).toBe(0);
  expect(err.visited).toBe(8); // a + 替换字符 3 字节 + .txt
  expect(err.message).toContain("未配对代理字符文件名");
  expect(err.message).toContain("不交部分清单");
  expect(err.message).not.toContain("非法 UTF-8");
  const low = expectDecodeFail("\uDFFF.txt", "win32");
  expect(low.reason).toBe("unpaired-surrogate-name");
  // 合法名 win32 形态照常解出，字节数确数。
  expect(decodeWorktreeWalkEntryName("\uD83D\uDE00.txt", "win32"))
    .toEqual({ name: "😀.txt", nameBytes: 8 });
  expect(decodeWorktreeWalkEntryName("�.txt", "win32"))
    .toEqual({ name: "�.txt", nameBytes: 7 });
  expect(decodeWorktreeWalkEntryName("中文.txt", "win32"))
    .toEqual({ name: "中文.txt", nameBytes: 10 });
});

test("Batch84Walk.test_win32_cesu8_surrogate_bytes_fail_closed", () => {
  // 代理码元 U+D800 的 CESU-8 编码 ED A0 80 + ".txt"。
  const raw = Buffer.concat([
    Buffer.from([0xed, 0xa0, 0x80]), Buffer.from(".txt", "utf-8"),
  ]);
  const err = expectDecodeFail(raw, "win32");
  expect(err.reason).toBe("unpaired-surrogate-name");
  expect(err.limit).toBe(0);
  expect(err.visited).toBe(7);
  // 低代理 U+DFFF = ED BF BF，同样判未配对代理。
  const low = expectDecodeFail(Buffer.from([0xed, 0xbf, 0xbf]), "win32");
  expect(low.reason).toBe("unpaired-surrogate-name");
  expect(low.visited).toBe(3);
  // 非 win32 同字节仍是非法 UTF-8（81 批口径不变）。
  expect(expectDecodeFail(raw, "linux").reason).toBe("invalid-utf8-name");
  expect(expectDecodeFail(raw, "darwin").reason).toBe("invalid-utf8-name");
  // win32 下普通非法字节不误判成代理名。
  expect(expectDecodeFail(Buffer.from([0xff, 0xfe]), "win32").reason)
    .toBe("invalid-utf8-name");
  // 合法 U+D7FF（ED 9F BF）紧邻代理区，不误伤。
  expect(decodeWorktreeWalkEntryName(Buffer.from([0xed, 0x9f, 0xbf]), "win32"))
    .toEqual({ name: "\uD7FF", nameBytes: 3 });
  // 合法星平面 UTF-8（😀 F0 9F 98 80）不误伤。
  expect(decodeWorktreeWalkEntryName(Buffer.from("😀.txt", "utf-8"), "win32"))
    .toEqual({ name: "😀.txt", nameBytes: 8 });
});

test("Batch84Walk.test_os_path_too_long_pure_mapping", () => {
  const osErr = Object.assign(new Error("name too long"), {
    code: "ENAMETOOLONG",
  });
  const mapped = mapWorktreeWalkOsPathTooLong(osErr, 5000);
  expect(mapped).toBeInstanceOf(WorktreeWalkLimitError);
  expect(mapped!.reason).toBe("os-path-too-long");
  expect(mapped!.limit).toBe(0);
  expect(mapped!.visited).toBe(5000);
  expect(mapped!.osErrorCode).toBe("ENAMETOOLONG");
  expect(mapped!.visitedIsLowerBound).toBe(false);
  expect(mapped!.message).toContain("操作系统拒绝过长路径");
  expect(mapped!.message).toContain("ENAMETOOLONG");
  expect(mapped!.message).toContain("不交部分清单");
  // 尝试字节数非法值归零，不把 NaN/负数写进文案。
  expect(mapWorktreeWalkOsPathTooLong(osErr, Number.NaN)!.visited).toBe(0);
  expect(mapWorktreeWalkOsPathTooLong(osErr, -3)!.visited).toBe(0);
  // 其余错误不映射、不猜判：真缺失/非法名同码照旧普通失败。
  for (const code of ["ENOENT", "EINVAL", "EACCES", "ENOTDIR", "ELOOP"]) {
    expect(mapWorktreeWalkOsPathTooLong({ code }, 5000)).toBeNull();
  }
  expect(mapWorktreeWalkOsPathTooLong(null, 5000)).toBeNull();
  expect(mapWorktreeWalkOsPathTooLong("ENAMETOOLONG", 5000)).toBeNull();
  expect(mapWorktreeWalkOsPathTooLong(new Error("x"), 5000)).toBeNull();
  // 已是 walk 明示失败不二次映射（原因不被覆盖）。
  expect(mapWorktreeWalkOsPathTooLong(
    new WorktreeWalkLimitError(0, 6, "invalid-utf8-name"), 5000,
  )).toBeNull();
});

test("Batch84Walk.test_new_reason_error_contracts", () => {
  const surrogate = new WorktreeWalkLimitError(0, 7, "unpaired-surrogate-name");
  expect(surrogate.name).toBe("WorktreeWalkLimitError");
  expect(surrogate.code).toBe("WORKTREE_WALK_LIMIT_EXCEEDED");
  expect(surrogate.osErrorCode).toBeUndefined();
  expect(surrogate.message).toContain("未配对代理字符文件名");
  expect(surrogate.message).toContain("原始 7 字节");
  const tooLong = new WorktreeWalkLimitError(
    0, 5000, "os-path-too-long", false, "ENAMETOOLONG",
  );
  expect(tooLong.reason).toBe("os-path-too-long");
  expect(tooLong.osErrorCode).toBe("ENAMETOOLONG");
  expect(tooLong.message).toContain("尝试路径 5000 字节");
});

test("Batch84Walk.test_walk_os_rejects_long_path_marked", async () => {
  // win32 长路径形态不同（ENOENT/EINVAL 等不猜判），真构造
  // 只在 POSIX 跑：根路径本身超 PATH_MAX，realpath 必
  // ENAMETOOLONG，整单带标记失败而非无标记空交。
  if (process.platform === "win32") return;
  const root = join(tmpdir(), "a".repeat(5000));
  try {
    await walkWorktreeFilesAsync(root);
    throw new Error("expected walk to throw");
  } catch (err) {
    expect(err).toBeInstanceOf(WorktreeWalkLimitError);
    const e = err as WorktreeWalkLimitError;
    expect(e.reason).toBe("os-path-too-long");
    expect(e.osErrorCode).toBe("ENAMETOOLONG");
    expect(e.visited).toBe(Buffer.byteLength(root, "utf-8"));
  }
});

test("Batch84Walk.test_collect_deep_tree_os_long_path_marked", async () => {
  // Linux 真构造：根绝对路径 ~3900 字节（git spawn 与
  // realpath/opendir 都过），子目录 stat 绝对路径 >4096 被
  // OS 拒，相对路径远低于封顶——collect 必须带
  // os-path-too-long 标记空交，不无标记冒充无改动。
  if (process.platform !== "linux") return;
  const base = tmp("nyra-b84-deep-");
  if (base.length > 3800) { rmSync(base, { recursive: true, force: true }); return; }
  const origCwd = process.cwd();
  let root = base;
  const seg = "d".repeat(100);
  const child = "c".repeat(200);
  try {
    while (root.length <= 3900) {
      root = join(root, seg);
      mkdirSync(root);
    }
    process.chdir(root);
    mkdirSync(child);
    writeFileSync(join(child, "f.txt"), "x\n");
    process.chdir(origCwd);
    const collected = await collectGroupPlanWorktreeChanges(root);
    expect(collected.changedFiles).toEqual([]);
    expect(collected.walkLimitExceeded).toBe(true);
    expect(collected.walkLimitReason).toBe("os-path-too-long");
  } finally {
    process.chdir(root);
    rmSync(child, { recursive: true, force: true });
    process.chdir(origCwd);
    rmSync(base, { recursive: true, force: true });
  }
}, 30000);

test("Batch84Walk.test_legal_astral_and_fffd_names_not_flagged", async () => {
  const root = tmp("nyra-b84-legal-");
  try {
    writeFileSync(join(root, "😀.txt"), "x\n");
    writeFileSync(join(root, "�.txt"), "x\n");
    writeFileSync(join(root, "中文.txt"), "x\n");
    mkdirSync(join(root, "sub"));
    writeFileSync(join(root, "sub", "𝄞.txt"), "x\n");
    const files = await walkWorktreeFilesAsync(root);
    expect([...files].sort()).toEqual(
      ["sub/𝄞.txt", "中文.txt", "😀.txt", "�.txt"].sort(),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Batch84Walk.test_source_guards_wiring_and_summary", () => {
  const src = readFileSync(join(ROOT, "src/cli.ts"), "utf8");
  // 两新 reason 在类型与摘要文案里都在案。
  expect(src).toContain('"unpaired-surrogate-name"');
  expect(src).toContain('"os-path-too-long"');
  expect(src).toContain("目录里有未配对代理字符文件名，无法准确列出");
  expect(src).toContain("操作系统拒绝过长路径，无法完整列出");
  // walk 本体走纯判定解码（不是只有纯函数没接线）。
  const start = src.indexOf("async function walkWorktreeFilesAsync");
  const end = src.indexOf("export async function collectGroupPlanWorktreeChanges");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const body = src.slice(start, end);
  expect(body).toContain("decodeWorktreeWalkEntryName(raw)");
  // realpath / opendir / stat 三处 fs 调用都过 OS 长路径映射。
  expect(body.split("mapWorktreeWalkOsPathTooLong(").length - 1).toBe(3);
  expect(body).toContain("realpathAsync(dir)");
  expect(body).toContain("opendirAsync(");
  expect(body).toContain("statAsync(join(dir, e))");
});
