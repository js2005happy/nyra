// 第 164 批守卫：inspect files --near 只读接线（163 批残余 CLI 接线）。
// 近似去重报告只读不处置；--threshold 须与 --near 同用，非法值明示拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectFiles } from "../../src/inspectCli.ts";

const BASE = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "nyra-batch164-"));
  writeFileSync(join(root, "a.txt"), BASE);
  writeFileSync(join(root, "b.txt"), BASE.replace("word10", "changed"));
  return root;
}

describe("batch164 inspect files --near", () => {
  test("--near 出近似重复报告且不改文件", async () => {
    const root = fixture();
    const out = await inspectFiles(root, { near: true, threshold: "0.7" });
    expect(out).toContain("近似重复报告");
    expect(out).toContain("a.txt");
    expect(out).toContain("b.txt");
    expect(out).toContain("仅报告，不自动删除");
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe(BASE);
  });

  test("不带 --near 不出近似报告；旧字符串 prefix 签名仍可用", async () => {
    const root = fixture();
    expect(await inspectFiles(root)).not.toContain("近似重复报告");
    expect(await inspectFiles(root, "pre-")).toContain("pre-");
  });

  test("--threshold 无 --near、非数字、越界均明示拒绝", async () => {
    const root = fixture();
    await expect(inspectFiles(root, { threshold: "0.7" })).rejects.toThrow("--near");
    await expect(inspectFiles(root, { near: true, threshold: "abc" })).rejects.toThrow("不是数字");
    await expect(inspectFiles(root, { near: true, threshold: "2" })).rejects.toThrow("阈值");
  });
});
