// 第 165 批守卫：二进制近似去重（163/164 批残余）。
// 8 字节 shingle Jaccard 只报告分组；过小/过大明示跳过；
// inspect --binary 只读接线，--threshold 可与 --binary 同用。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBinaryNearDuplicates, scanFiles } from "../../src/fileBatch.ts";
import { inspectFiles } from "../../src/inspectCli.ts";

function fixture(): string {
  return mkdtempSync(join(tmpdir(), "nyra-batch165-"));
}

/** 确定性伪随机字节（LCG），含 NUL，模拟二进制。 */
function blob(seed: number, n: number): Buffer {
  const buf = Buffer.alloc(n);
  let x = seed >>> 0;
  for (let i = 0; i < n; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    buf[i] = (x >>> 24) & 0xff;
  }
  return buf;
}

describe("batch165 二进制近似去重", () => {
  test("改几处字节的近似副本同组，完全不同不进组", () => {
    const root = fixture();
    const a = blob(42, 4096);
    const b = Buffer.from(a);
    b[100] = ((b[100] as number) + 1) & 0xff;
    b[2000] = ((b[2000] as number) + 1) & 0xff;
    writeFileSync(join(root, "a.bin"), a);
    writeFileSync(join(root, "b.bin"), b);
    writeFileSync(join(root, "c.bin"), blob(7, 4096));
    const result = findBinaryNearDuplicates(scanFiles(root).files);
    expect(result.comparedFiles).toBe(3);
    expect(result.groups.length).toBe(1);
    expect(result.groups[0]?.files.map((f) => f.rel)).toEqual(["a.bin", "b.bin"]);
    expect(result.groups[0]?.pairs[0]?.exact).toBe(false);
    expect(result.groups[0]?.pairs[0]?.similarity).toBeGreaterThan(0.9);
  });

  test("字节完全相同标 exact；过小与过大进 skipped 明示", () => {
    const root = fixture();
    const a = blob(9, 2048);
    writeFileSync(join(root, "x.bin"), a);
    writeFileSync(join(root, "y.bin"), a);
    writeFileSync(join(root, "tiny.bin"), blob(1, 16));
    writeFileSync(join(root, "big.bin"), blob(2, 4096));
    const result = findBinaryNearDuplicates(scanFiles(root).files, { maxBytes: 3000 });
    expect(result.groups.length).toBe(1);
    expect(result.groups[0]?.pairs[0]?.exact).toBe(true);
    const reasons = Object.fromEntries(result.skipped.map((s) => [s.rel, s.reason]));
    expect(reasons["tiny.bin"]).toContain("无法比对");
    expect(reasons["big.bin"]).toContain("上限");
  });

  test("非法阈值明示拒绝", () => {
    const root = fixture();
    writeFileSync(join(root, "a.bin"), blob(3, 512));
    const files = scanFiles(root).files;
    expect(() => findBinaryNearDuplicates(files, { threshold: 0 })).toThrow("阈值");
    expect(() => findBinaryNearDuplicates(files, { threshold: 1.5 })).toThrow("阈值");
  });

  test("inspect --binary 只读报告，--threshold 可同用", async () => {
    const root = fixture();
    const a = blob(42, 4096);
    const b = Buffer.from(a);
    b[500] = ((b[500] as number) + 1) & 0xff;
    writeFileSync(join(root, "a.bin"), a);
    writeFileSync(join(root, "b.bin"), b);
    const out = await inspectFiles(root, { binary: true, threshold: "0.7" });
    expect(out).toContain("二进制近似");
    expect(out).toContain("a.bin");
    expect(out).toContain("仅报告");
    await expect(inspectFiles(root, { threshold: "0.7" })).rejects.toThrow("--binary");
  });
});
