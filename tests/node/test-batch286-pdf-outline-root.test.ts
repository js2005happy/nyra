// 第 286 批守卫：大纲根 /Outlines 清单（假 PDF）。
// 根对象号/内嵌/Type/First/Last/Count 声明与实际条目
// 对照、未识别键只列名；内嵌根字典此前漏读，现同口径；
// 坏形状/对不上明示不猜，只列不应用。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function outlinePdf(extra: string, catalogExtra = "/Outlines 10 0 R"): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${catalogExtra}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R>>endobj\n"
    + "4 0 obj<</Type/Page/Parent 2 0 R>>endobj\n"
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

const ENTRIES =
  "11 0 obj<</Title (One)/Parent 10 0 R/Next 12 0 R"
  + "/First 13 0 R/Last 13 0 R/Count 1/Dest[3 0 R/Fit]>>endobj\n"
  + "12 0 obj<</Title (Two)/Parent 10 0 R/Prev 11 0 R"
  + "/Dest[4 0 R/Fit]>>endobj\n"
  + "13 0 obj<</Title (Sub)/Parent 11 0 R/Dest[3 0 R/Fit]>>endobj\n";

describe("batch286 pdf outline root", () => {
  test("root listed with declared count and actual entries", () => {
    const r = extractPdfText(outlinePdf(
      "10 0 obj<</Type/Outlines/First 11 0 R/Last 12 0 R"
      + "/Count 3>>endobj\n" + ENTRIES));
    expect(r.outlineRoot).toEqual({
      objectNum: 10, type: "Outlines", firstObjectNum: 11,
      lastObjectNum: 12, declaredCount: 3, entryCount: 3,
      topLevelCount: 2, maxDepth: 1,
    });
    expect(r.outline.map((e) => e.title)).toEqual(["One", "Sub", "Two"]);
  });

  test("inline root dict read the same way", () => {
    const r = extractPdfText(outlinePdf(ENTRIES,
      "/Outlines<</Type/Outlines/First 11 0 R/Last 12 0 R/Count 3>>"));
    expect(r.outlineRoot).toEqual({
      inline: true, type: "Outlines", firstObjectNum: 11,
      lastObjectNum: 12, declaredCount: 3, entryCount: 3,
      topLevelCount: 2, maxDepth: 1,
    });
    expect(r.outline.length).toBe(3);
  });

  test("no outlines is undefined root", () => {
    const r = extractPdfText(outlinePdf("", ""));
    expect(r.outlineRoot).toBeUndefined();
    expect(r.outline).toEqual([]);
  });

  test("missing root object keeps object num and warns", () => {
    const r = extractPdfText(outlinePdf(""));
    expect(r.outlineRoot).toEqual({
      objectNum: 10, entryCount: 0, topLevelCount: 0,
    });
    expect(r.warnings.some((w) => w.includes(
      "大纲根对象 10 不存在"))).toBe(true);
  });

  test("declared count beyond actual and last mismatch warned", () => {
    const r = extractPdfText(outlinePdf(
      "10 0 obj<</Type/Outlines/First 11 0 R/Last 13 0 R"
      + "/Count 9>>endobj\n" + ENTRIES));
    expect(r.outlineRoot?.declaredCount).toBe(9);
    expect(r.outlineRoot?.entryCount).toBe(3);
    expect(r.warnings.some((w) => w.includes(
      "大纲根 /Count 声明 9 超过实际条目 3 条"))).toBe(true);
    expect(r.warnings.some((w) => w.includes(
      "大纲根 /Last 对象 13 与末条顶层条目对不上"))).toBe(true);
  });

  test("unknown type and custom keys listed by name only", () => {
    const r = extractPdfText(outlinePdf(
      "10 0 obj<</Type/Foo/First 11 0 R/VendorSecret (hidden)"
      + "/XState 42>>endobj\n" + ENTRIES));
    expect(r.outlineRoot?.type).toBe("Foo");
    expect(r.outlineRoot?.customKeys).toEqual(["VendorSecret", "XState"]);
    expect(JSON.stringify(r.outlineRoot)).not.toContain("hidden");
    expect(r.warnings.some((w) => w.includes(
      "大纲根 /Type 是 Foo 不是 Outlines"))).toBe(true);
  });

  test("bad shapes warned and omitted", () => {
    const r = extractPdfText(outlinePdf(
      "10 0 obj<</Type 7/First/One/Last[12 0 R]/Count 1.5>>endobj\n"
      + ENTRIES));
    expect(r.outlineRoot).toEqual({
      objectNum: 10, entryCount: 0, topLevelCount: 0,
    });
    for (const frag of [
      "大纲根 /Type 不是名字", "大纲根 /First 不是引用",
      "大纲根 /Last 不是引用", "大纲根 /Count 不是整数",
    ]) {
      expect(r.warnings.some((w) => w.includes(frag))).toBe(true);
    }
    const bad = extractPdfText(outlinePdf("", "/Outlines/Foo"));
    expect(bad.outlineRoot).toEqual({ entryCount: 0, topLevelCount: 0 });
    expect(bad.warnings.some((w) => w.includes(
      "Catalog /Outlines 不是引用或内嵌字典"))).toBe(true);
  });

  test("inspect shows outline root", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch286-"));
    const file = join(dir, "outline-root.pdf");
    writeFileSync(file, outlinePdf(
      "10 0 obj<</Type/Outlines/First 11 0 R/Last 12 0 R"
      + "/Count 3>>endobj\n" + ENTRIES));
    const out = await inspectPdf(file);
    expect(out).toContain(
      "- 大纲：3 条（根 #10，声明 Count 3，顶层 2 条，只列不应用）");
    expect(out).toContain(
      "- 大纲根 #10 Outlines First #11 Last #12 声明 Count 3"
      + " 实际 3 条（顶层 2 条，最深 1 层）（只列不应用）");
  });
});
