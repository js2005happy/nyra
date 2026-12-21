// 第 162 批守卫：文件批处理跨盘复制校验（146 批残余）。
// forceCopyVerify 强制走复制路径（本机同盘无法真触发 EXDEV，
// EXDEV 分支与强制路径共用 copyVerifiedMove）。
import { describe, expect, test } from "bun:test";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executePlan, planArchive, scanFiles } from "../../src/fileBatch.ts";

function fixture(): string {
  return mkdtempSync(join(tmpdir(), "nyra-batch162-"));
}

describe("batch162 跨盘复制校验", () => {
  test("复制校验移动：内容/权限位保留、源移走、无临时文件残留", () => {
    const root = fixture();
    const body = "x".repeat(200_000) + "tail";
    writeFileSync(join(root, "big.bin"), body);
    chmodSync(join(root, "big.bin"), 0o640);
    const dest = join(root, "archive");
    const plan = planArchive(scanFiles(root), { by: "ext", destDir: dest });
    const done = executePlan(plan, { dryRun: false, forceCopyVerify: true });
    expect(done.verified).toBe(1);
    expect(done.verifyFailures).toEqual([]);
    expect(done.results[0]?.detail).toContain("跨盘复制校验");
    expect(existsSync(join(root, "big.bin"))).toBe(false);
    const landed = join(dest, "bin", "big.bin");
    expect(readFileSync(landed, "utf8")).toBe(body);
    if (process.platform !== "win32") expect(statSync(landed).mode & 0o777).toBe(0o640); // Windows 无 POSIX 权限位（mode 恒 0o666）
    expect(readdirSync(join(dest, "bin")).filter((n) => n.includes(".tmp"))).toEqual([]);
  });

  test("空文件复制校验同样落位", () => {
    const root = fixture();
    writeFileSync(join(root, "empty.txt"), "");
    const dest = join(root, "archive");
    const plan = planArchive(scanFiles(root), { by: "ext", destDir: dest });
    const done = executePlan(plan, { dryRun: false, forceCopyVerify: true });
    expect(done.verified).toBe(1);
    expect(existsSync(join(dest, "txt", "empty.txt"))).toBe(true);
    expect(existsSync(join(root, "empty.txt"))).toBe(false);
  });

  test("计划哈希对不上：中止该项、源不动、目标不产生", () => {
    const root = fixture();
    writeFileSync(join(root, "a.txt"), "hello");
    const dest = join(root, "archive");
    const plan = planArchive(scanFiles(root), { by: "ext", destDir: dest });
    const item = plan.items[0];
    if (!item) throw new Error("fixture 应有条目");
    item.sha256 = "0".repeat(64);
    const done = executePlan(plan, { dryRun: false, forceCopyVerify: true });
    expect(done.results[0]?.status).toBe("failed");
    expect(done.results[0]?.detail).toContain("自计划后变化");
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("hello");
    expect(existsSync(join(dest, "txt", "a.txt"))).toBe(false);
  });

  test("目标执行前被占：不覆盖、源不动", () => {
    const root = fixture();
    writeFileSync(join(root, "a.txt"), "hello");
    const dest = join(root, "archive");
    const plan = planArchive(scanFiles(root), { by: "ext", destDir: dest });
    mkdirSync(join(dest, "txt"), { recursive: true });
    writeFileSync(join(dest, "txt", "a.txt"), "occupant");
    const done = executePlan(plan, { dryRun: false, forceCopyVerify: true });
    expect(done.results[0]?.status).toBe("failed");
    expect(readFileSync(join(dest, "txt", "a.txt"), "utf8")).toBe("occupant");
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("hello");
  });

  test("dry-run 带 forceCopyVerify 仍不改动", () => {
    const root = fixture();
    writeFileSync(join(root, "a.txt"), "hello");
    const plan = planArchive(scanFiles(root), {
      by: "ext", destDir: join(root, "archive"),
    });
    const dry = executePlan(plan, { forceCopyVerify: true });
    expect(dry.dryRun).toBe(true);
    expect(existsSync(join(root, "a.txt"))).toBe(true);
  });
});
