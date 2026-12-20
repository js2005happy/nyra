// 第 163 批守卫：内容级近似去重（146/162 批残余）。
// 文本 shingle Jaccard 只报告分组；二进制/过大/词太少明示跳过。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  findNearDuplicates, previewNearDuplicatesMarkdown, scanFiles,
} from "../../src/fileBatch.ts";

function fixture(): string {
  return mkdtempSync(join(tmpdir(), "nyra-batch163-"));
}

const BASE = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");

describe("batch163 近似去重", () => {
  test("改几处词的近似副本同组，完全不同文件不进组", () => {
    const root = fixture();
    writeFileSync(join(root, "a.txt"), BASE);
    const edited = BASE.replace("word10", "changed").replace("word40", "altered");
    writeFileSync(join(root, "b.txt"), edited);
    writeFileSync(join(root, "c.txt"),
      Array.from({ length: 60 }, (_, i) => `other${i}`).join(" "));
    const result = findNearDuplicates(scanFiles(root).files, { threshold: 0.7 });
    expect(result.comparedFiles).toBe(3);
    expect(result.groups.length).toBe(1);
    expect(result.groups[0]?.files.map((f) => f.rel)).toEqual(["a.txt", "b.txt"]);
    const pair = result.groups[0]?.pairs[0];
    expect(pair?.similarity).toBeGreaterThan(0.7);
    expect(pair?.similarity).toBeLessThan(1);
    expect(pair?.exact).toBe(false);
  });

  test("字节完全相同标 exact，相似度 1", () => {
    const root = fixture();
    writeFileSync(join(root, "a.txt"), BASE);
    writeFileSync(join(root, "copy.txt"), BASE);
    const result = findNearDuplicates(scanFiles(root).files);
    expect(result.groups.length).toBe(1);
    expect(result.groups[0]?.pairs[0]?.similarity).toBe(1);
    expect(result.groups[0]?.pairs[0]?.exact).toBe(true);
  });

  test("中文按单字分词也能比对", () => {
    const root = fixture();
    const text = "工业机器人技术专业学生毕业设计说明书第一章绪论研究背景与意义分析";
    writeFileSync(join(root, "甲.txt"), text);
    writeFileSync(join(root, "乙.txt"), text.replace("绪论", "引言"));
    const result = findNearDuplicates(scanFiles(root).files, { threshold: 0.7 });
    expect(result.groups.length).toBe(1);
    expect(result.groups[0]?.files.length).toBe(2);
  });

  test("二进制/空/词太少明示跳过，不静默", () => {
    const root = fixture();
    writeFileSync(join(root, "img.bin"), Buffer.from([0x89, 0x50, 0x00, 0x01, 0x02]));
    writeFileSync(join(root, "empty.txt"), "");
    writeFileSync(join(root, "tiny.txt"), "only two");
    writeFileSync(join(root, "ok.txt"), BASE);
    const result = findNearDuplicates(scanFiles(root).files);
    expect(result.comparedFiles).toBe(1);
    expect(result.groups).toEqual([]);
    const reasons = Object.fromEntries(result.skipped.map((s) => [s.rel, s.reason]));
    expect(reasons["img.bin"]).toContain("二进制");
    expect(reasons["empty.txt"]).toContain("空文件");
    expect(reasons["tiny.txt"]).toContain("词数不足");
  });

  test("阈值非法拒绝；高阈值下近似副本不进组；预览明示仅报告", () => {
    const root = fixture();
    writeFileSync(join(root, "a.txt"), BASE);
    writeFileSync(join(root, "b.txt"), BASE.replace("word10", "changed"));
    const files = scanFiles(root).files;
    expect(() => findNearDuplicates(files, { threshold: 0 })).toThrow("阈值");
    expect(() => findNearDuplicates(files, { threshold: 1.5 })).toThrow("阈值");
    const strict = findNearDuplicates(files, { threshold: 0.99 });
    expect(strict.groups).toEqual([]);
    const md = previewNearDuplicatesMarkdown(findNearDuplicates(files));
    expect(md).toContain("a.txt ~ b.txt");
    expect(md).toContain("不自动删除");
  });
});
