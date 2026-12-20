// 第 265 批守卫：PDF 字体描述符与 CID 宽度细节（假 PDF）。
// 此前只知嵌没嵌入与 Flags 原值；现列字族/粗细/标志
// 解码/度量、字体文件字节、CID /W 与 Type3 度量，
// 只列不应用不导出，形状不合明示不猜，inspect 展示。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, dictExtra: string, content: string): string {
  return `${num} 0 obj<</Length ${content.length}${dictExtra}>>stream\n`
    + `${content}\nendstream endobj\n`;
}

function makePdf(fontRef: string, extraObjects = ""): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(50, "", "BT (page text) Tj ET")
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R`
    + `/Resources<</Font<</F1 ${fontRef}>>>>>>endobj\n`
    + extraObjects
    + "%%EOF\n",
    "latin1",
  );
}

describe("batch265 pdf font descriptor", () => {
  test("descriptor family weight flags metrics and file bytes", () => {
    const r = extractPdfText(makePdf("60 0 R",
      "60 0 obj<</Type/Font/Subtype/TrueType/BaseFont/CustomSans-Bold"
      + "/Encoding/WinAnsiEncoding/FontDescriptor 61 0 R>>endobj\n"
      + "61 0 obj<</Type/FontDescriptor/FontName/CustomSans-Bold"
      + "/FontFamily(Custom Sans)/FontStretch/Condensed/FontWeight 700"
      + "/Flags 262210/FontBBox[-100 -200 1000 900]/ItalicAngle -12"
      + "/Ascent 800/Descent -200/Leading 100/CapHeight 700"
      + "/XHeight 500/StemV 80/StemH 40/AvgWidth 550/MaxWidth 1000"
      + "/MissingWidth 500/CharSet(/A/B/C)/FontFile2 63 0 R>>endobj\n"
      + streamObj(63, "/Length1 20", "font (fake) Tj bytes")));
    expect(r.fonts).toEqual([{
      page: 1, name: "F1", objectNum: 60, subtype: "TrueType",
      baseFont: "CustomSans-Bold", encoding: "WinAnsiEncoding",
      embedded: true, fontFileKind: "FontFile2",
      fontFileBytes: 20, fontFileLength1: 20,
      descriptorFlags: 262210, missingWidth: 500,
      descriptor: {
        fontName: "CustomSans-Bold", fontFamily: "Custom Sans",
        fontStretch: "Condensed", fontWeight: 700,
        flagNames: ["serif", "italic", "forceBold"],
        fontBBox: [-100, -200, 1000, 900], italicAngle: -12,
        ascent: 800, descent: -200, leading: 100, capHeight: 700,
        xHeight: 500, stemV: 80, stemH: 40, avgWidth: 550,
        maxWidth: 1000, charSetGlyphs: 3,
      },
    }]);
    expect(r.text).toBe("page text");
  });

  test("fontfile3 subtype and unknown flag bits kept", () => {
    const r = extractPdfText(makePdf("60 0 R",
      "60 0 obj<</Type/Font/Subtype/Type1C/BaseFont/Serif"
      + "/FontDescriptor<</Type/FontDescriptor/FontName/Serif"
      + "/Flags 1028/FontFile3 63 0 R>>>>endobj\n"
      + streamObj(63, "/Subtype/Type1C", "cff bytes")));
    expect(r.fonts[0]?.fontFileSubtype).toBe("Type1C");
    expect(r.fonts[0]?.fontFileBytes).toBe(9);
    expect(r.fonts[0]?.descriptor).toEqual({
      fontName: "Serif", flagNames: ["symbolic"],
      unknownFlagBits: 1024,
    });
  });

  test("cid widths dw2 and gid map stream excluded from text", () => {
    const r = extractPdfText(makePdf("60 0 R",
      "60 0 obj<</Type/Font/Subtype/Type0/BaseFont/CJK"
      + "/Encoding/Identity-H/DescendantFonts[61 0 R]>>endobj\n"
      + "61 0 obj<</Type/Font/Subtype/CIDFontType2/BaseFont/CJK"
      + "/CIDSystemInfo<</Registry(Adobe)/Ordering(GB1)/Supplement 4>>"
      + "/DW 1000/W[1[500 600] 10 12 700 20[800]]"
      + "/DW2[880 -1000]/CIDToGIDMap 62 0 R"
      + "/FontDescriptor<</Type/FontDescriptor/FontName/CJK"
      + "/Flags 4>>>>endobj\n"
      + streamObj(62, "", "gid (fake) Tj map")));
    expect(r.fonts).toHaveLength(1);
    expect(r.fonts[0]?.cidWidthGroups).toBe(3);
    expect(r.fonts[0]?.cidWidthsSpecified).toBe(6);
    expect(r.fonts[0]?.defaultWidth2).toEqual([880, -1000]);
    expect(r.fonts[0]?.cidToGidMap).toBe("stream");
    expect(r.fonts[0]?.cidToGidMapBytes).toBe(17);
    expect(r.text).toBe("page text");
  });

  test("cidtogidmap identity and non-identity name warned", () => {
    const r = extractPdfText(makePdf("60 0 R",
      "60 0 obj<</Type/Font/Subtype/Type0/BaseFont/CJK"
      + "/DescendantFonts[<</Type/Font/Subtype/CIDFontType0"
      + "/BaseFont/CJK/CIDToGIDMap/Identity>>]>>endobj\n"));
    expect(r.fonts[0]?.cidToGidMap).toBe("Identity");
    const bad = extractPdfText(makePdf("60 0 R",
      "60 0 obj<</Type/Font/Subtype/Type0/BaseFont/CJK"
      + "/DescendantFonts[<</Type/Font/Subtype/CIDFontType0"
      + "/BaseFont/CJK/CIDToGIDMap/CustomMap>>]>>endobj\n"));
    expect(bad.fonts[0]?.cidToGidMap).toBe("CustomMap");
    expect(bad.warnings.some((w) =>
      w.includes("/CIDToGIDMap 名字 /CustomMap 不是 Identity"))).toBe(true);
  });

  test("type3 bbox and matrix listed", () => {
    const r = extractPdfText(makePdf("60 0 R",
      "60 0 obj<</Type/Font/Subtype/Type3/Name/F1"
      + "/FontBBox[0 0 1000 1000]/FontMatrix[0.001 0 0 0.001 0 0]"
      + "/CharProcs<</A 61 0 R>>/Encoding<</Type/Encoding"
      + "/Differences[65/A]>>/FirstChar 65/LastChar 65"
      + "/Widths[500]>>endobj\n"
      + streamObj(61, "", "500 0 0 0 1000 1000 d1")));
    expect(r.fonts[0]?.fontBBox).toEqual([0, 0, 1000, 1000]);
    expect(r.fonts[0]?.fontMatrix).toEqual([0.001, 0, 0, 0.001, 0, 0]);
    expect(r.fonts[0]?.charProcs).toBe(1);
  });

  test("bad descriptor shapes warned, omitted not guessed", () => {
    const r = extractPdfText(makePdf("60 0 R",
      "60 0 obj<</Type/Font/Subtype/TrueType/BaseFont/Bad"
      + "/FontDescriptor<</Type/FontDescriptor/FontFamily 42"
      + "/FontWeight -5/Flags 1.5/FontBBox[0 0 10]/Ascent(x)"
      + "/CharSet 7/FutureKey(kept)>>>>endobj\n"));
    expect(r.fonts[0]?.descriptor).toEqual({
      custom: { FutureKey: "kept" },
    });
    expect(r.fonts[0]?.descriptorFlags).toBeUndefined();
    expect(r.warnings.some((w) =>
      w.includes("描述符 /FontFamily 不是名字或字符串"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("描述符 /FontWeight 不是正数"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("描述符 /Flags 不是整数"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("描述符 /FontBBox 不是四数"))).toBe(true);
  });

  test("bad cid width shapes skipped with warning", () => {
    const r = extractPdfText(makePdf("60 0 R",
      "60 0 obj<</Type/Font/Subtype/Type0/BaseFont/CJK"
      + "/DescendantFonts[<</Type/Font/Subtype/CIDFontType2"
      + "/BaseFont/CJK/W[1[500 x] 9 5 700 3[600]]/DW2[880]"
      + "/CIDToGIDMap 99 0 R>>]>>endobj\n"));
    expect(r.fonts[0]?.cidWidthGroups).toBe(1);
    expect(r.fonts[0]?.cidWidthsSpecified).toBe(1);
    expect(r.fonts[0]?.defaultWidth2).toBeUndefined();
    expect(r.fonts[0]?.cidToGidMap).toBeUndefined();
    expect(r.warnings.some((w) =>
      w.includes("/W 有 2 处形状不合"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/DW2 不是两数"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/CIDToGIDMap 形状认不出或引用缺失"))).toBe(true);
  });

  test("inspect shows family weight flags and cid widths", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch265-"));
    const file = join(dir, "fonts.pdf");
    writeFileSync(file, makePdf("60 0 R",
      "60 0 obj<</Type/Font/Subtype/Type0/BaseFont/CJK"
      + "/DescendantFonts[<</Type/Font/Subtype/CIDFontType2"
      + "/BaseFont/CJK/W[1[500 600]]/CIDToGIDMap/Identity"
      + "/FontDescriptor<</Type/FontDescriptor/FontName/CJK"
      + "/FontFamily(Noto Sans CJK)/FontWeight 400/Flags 6"
      + "/FontFile2 63 0 R>>>>]>>endobj\n"
      + streamObj(63, "", "font bytes here!")));
    const out = await inspectPdf(file);
    expect(out).toContain("已嵌入（FontFile2 16 字节，不导出）");
    expect(out).toContain("字族 Noto Sans CJK 粗细 400 标志 serif/symbolic");
    expect(out).toContain("CID 宽度 1 组/2 个");
    expect(out).toContain("CIDToGIDMap Identity");
  });
});
