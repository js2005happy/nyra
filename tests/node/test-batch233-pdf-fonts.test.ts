// 第 233 批守卫：PDF 字体清单（假 PDF，只读列明不导出）。
// 页 Resources（可继承）→/Font 条目、Form 嵌套、AcroForm
// /DR 默认资源、孤儿字体（Type0 后代不单列）；嵌入状态/
// 编码/ToUnicode/CID/Type3 字段；字体文件流排除正文抽取；
// 形状不合明示警告并缺省，不猜。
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

function makePdf(opts: {
  pageCount?: number;
  pagesExtra?: string[];
  pagesNodeExtra?: string;
  catalogExtra?: string;
  extraObjects?: string;
} = {}): Buffer {
  const count = opts.pageCount ?? 1;
  const kids = Array.from({ length: count }, (_, i) => `${3 + i} 0 R`).join(" ");
  let body = "%PDF-1.7\n"
    + streamObj(50, "", "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`
    + `2 0 obj<</Type/Pages/Kids[${kids}]/Count ${count}${opts.pagesNodeExtra ?? ""}>>endobj\n`;
  for (let i = 0; i < count; i++) {
    body += `${3 + i} 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R`
      + `${opts.pagesExtra?.[i] ?? ""}>>endobj\n`;
  }
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch233 pdf fonts", () => {
  test("page font embedded subset encoding tounicode widths, file not text", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Resources<</Font<</F1 60 0 R>>>>"],
      extraObjects:
        "60 0 obj<</Type/Font/Subtype/TrueType"
        + "/BaseFont/ABCDEF+CustomSans/Encoding/WinAnsiEncoding"
        + "/FirstChar 32/LastChar 34/Widths[500 600 700]"
        + "/FontDescriptor 61 0 R/ToUnicode 62 0 R>>endobj\n"
        + "61 0 obj<</Type/FontDescriptor/FontName/ABCDEF+CustomSans"
        + "/Flags 4/MissingWidth 500/FontFile2 63 0 R>>endobj\n"
        + streamObj(62, "", "/CIDInit begincmap endcmap")
        + streamObj(63, "/Length1 20", "font (fake) Tj bytes"),
    }));
    expect(r.fonts).toEqual([{
      page: 1,
      name: "F1",
      objectNum: 60,
      subtype: "TrueType",
      baseFont: "ABCDEF+CustomSans",
      subset: true,
      encoding: "WinAnsiEncoding",
      toUnicode: true,
      toUnicodeObjectNum: 62,
      toUnicodeBytes: 26,
      toUnicodeCodeSize: 2,
      toUnicodeMappedCodes: 0,
      toUnicodeBfChar: 0,
      toUnicodeBfRange: 0,
      toUnicodeCodespaces: 0,
      embedded: true,
      fontFileKind: "FontFile2",
      fontFileBytes: 20,
      fontFileLength1: 20,
      descriptorFlags: 4,
      descriptor: {
        fontName: "ABCDEF+CustomSans", flagNames: ["symbolic"],
      },
      missingWidth: 500,
      firstChar: 32,
      lastChar: 34,
      widthsCount: 3,
    }]);
    // 字体文件字节含 Tj 字样也不冒充文本层
    expect(r.text).toBe("page text");
  });

  test("resources inherit and form xobject nesting dedups per page", () => {
    const r = extractPdfText(makePdf({
      pageCount: 2,
      pagesNodeExtra: "/Resources<</Font<</Shared 60 0 R>>>>",
      pagesExtra: [
        "",
        "/Resources<</XObject<</Fm1 61 0 R/Fm2 61 0 R>>>>",
      ],
      extraObjects:
        "60 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n"
        + streamObj(61, "/Type/XObject/Subtype/Form"
          + "/Resources<</Font<</Inner 62 0 R>>>>", "BT ET")
        + "62 0 obj<</Type/Font/Subtype/Type1/BaseFont/Courier"
        + "/Encoding/StandardEncoding>>endobj\n",
    }));
    expect(r.fonts.map((f) => [f.page, f.name, f.baseFont])).toEqual([
      [1, "Shared", "Helvetica"],
      [2, "Inner", "Courier"],
    ]);
    // 无 FontDescriptor：嵌入状态缺省不猜
    expect(r.fonts[0]?.embedded).toBeUndefined();
  });

  test("type0 descendant cid info descriptor in descendant", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Resources<</Font<</F0 60 0 R>>>>"],
      extraObjects:
        "60 0 obj<</Type/Font/Subtype/Type0/BaseFont/ABCDEF+SimSun"
        + "/Encoding/Identity-H/DescendantFonts[61 0 R]"
        + "/ToUnicode 63 0 R>>endobj\n"
        + "61 0 obj<</Type/Font/Subtype/CIDFontType2"
        + "/BaseFont/ABCDEF+SimSun/DW 1000"
        + "/CIDSystemInfo<</Registry(Adobe)/Ordering(GB1)/Supplement 5>>"
        + "/FontDescriptor 62 0 R>>endobj\n"
        + "62 0 obj<</Type/FontDescriptor/FontName/ABCDEF+SimSun"
        + "/Flags 6/FontFile3 64 0 R>>endobj\n"
        + streamObj(63, "", "/CIDInit begincmap endcmap")
        + streamObj(64, "/Subtype/OpenType", "cffbytes"),
    }));
    expect(r.fonts).toEqual([{
      page: 1,
      name: "F0",
      objectNum: 60,
      subtype: "Type0",
      baseFont: "ABCDEF+SimSun",
      subset: true,
      encoding: "Identity-H",
      toUnicode: true,
      toUnicodeObjectNum: 63,
      toUnicodeBytes: 26,
      toUnicodeCodeSize: 2,
      toUnicodeMappedCodes: 0,
      toUnicodeBfChar: 0,
      toUnicodeBfRange: 0,
      toUnicodeCodespaces: 0,
      descendantSubtype: "CIDFontType2",
      cidRegistry: "Adobe",
      cidOrdering: "GB1",
      cidSupplement: 5,
      embedded: true,
      fontFileKind: "FontFile3",
      fontFileBytes: 8,
      fontFileSubtype: "OpenType",
      descriptorFlags: 6,
      descriptor: {
        fontName: "ABCDEF+SimSun", flagNames: ["serif", "symbolic"],
      },
      defaultWidth: 1000,
    }]);
  });

  test("encoding dict differences and descriptor without file not embedded", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Resources<</Font<</F1 60 0 R>>>>"],
      extraObjects:
        "60 0 obj<</Type/Font/Subtype/Type1/BaseFont/Custom"
        + "/Encoding<</Type/Encoding/BaseEncoding/WinAnsiEncoding"
        + "/Differences[65/A/B/C]>>"
        + "/FontDescriptor<</Type/FontDescriptor/FontName/Custom/Flags 32>>"
        + ">>endobj\n",
    }));
    expect(r.fonts).toEqual([{
      page: 1,
      name: "F1",
      objectNum: 60,
      subtype: "Type1",
      baseFont: "Custom",
      encoding: "WinAnsiEncoding",
      differences: 3,
      differencesFirstCode: 65,
      differencesLastCode: 67,
      differencesResolved: 3,
      differencesUnresolved: 0,
      embedded: false,
      descriptorFlags: 32,
      descriptor: { fontName: "Custom", flagNames: ["nonsymbolic"] },
    }]);
  });

  test("acroform default resources and orphan font, descendant not orphan", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/AcroForm<</Fields[]/DR<</Font<</Helv 60 0 R>>>>>>",
      extraObjects:
        "60 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica"
        + "/Encoding/WinAnsiEncoding>>endobj\n"
        + "61 0 obj<</Type/Font/Subtype/Type1/BaseFont/Times-Roman>>endobj\n",
    }));
    expect(r.fonts.map((f) => [f.name, f.baseFont, f.acroForm, f.page]))
      .toEqual([
        ["Helv", "Helvetica", true, undefined],
        [undefined, "Times-Roman", undefined, undefined],
      ]);
    expect(r.warnings.some((w) => w.includes("未被页面/表单/批注外观资源引用")))
      .toBe(true);
  });

  test("type3 charprocs counted and glyph streams not text", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Resources<</Font<</T3 60 0 R>>>>"],
      extraObjects:
        "60 0 obj<</Type/Font/Subtype/Type3/Name/T3"
        + "/FontBBox[0 0 1000 1000]/FontMatrix[0.001 0 0 0.001 0 0]"
        + "/CharProcs<</A 61 0 R/B 62 0 R>>"
        + "/Encoding<</Type/Encoding/Differences[65/A/B]>>"
        + "/FirstChar 65/LastChar 66/Widths[500 500]>>endobj\n"
        + streamObj(61, "", "500 0 0 0 1000 1000 d1 (glyph) Tj")
        + streamObj(62, "", "500 0 0 0 1000 1000 d1 (glyph) Tj"),
    }));
    expect(r.fonts).toEqual([{
      page: 1,
      name: "T3",
      objectNum: 60,
      subtype: "Type3",
      encoding: "Differences",
      differences: 2,
      differencesFirstCode: 65,
      differencesLastCode: 66,
      differencesResolved: 2,
      differencesUnresolved: 0,
      firstChar: 65,
      lastChar: 66,
      widthsCount: 2,
      charProcs: 2,
      fontBBox: [0, 0, 1000, 1000],
      fontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    }]);
    expect(r.text).toBe("page text");
  });

  test("bad shapes warn and default, missing font object skipped", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Resources<</Font<</Bad 60 0 R/Gone 99 0 R>>>>"],
      extraObjects:
        "60 0 obj<</Type/Font/Encoding 42/FirstChar -1/Widths 7"
        + "/FontDescriptor 98 0 R>>endobj\n",
    }));
    expect(r.fonts).toEqual([{
      page: 1, name: "Bad", objectNum: 60,
    }]);
    const joined = r.warnings.join("\n");
    expect(joined).toContain("缺 /Subtype");
    expect(joined).toContain("缺 /BaseFont");
    expect(joined).toContain("/Encoding 形状认不出");
    expect(joined).toContain("/FirstChar 不是非负整数");
    expect(joined).toContain("/Widths 不是数组");
    expect(joined).toContain("/FontDescriptor 对象不存在");
    expect(joined).toContain("字体 /Gone 对象不存在");
  });

  test("inspect pdf shows fonts section", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch233-"));
    const path = join(dir, "fonts.pdf");
    writeFileSync(path, makePdf({
      pagesExtra: ["/Resources<</Font<</F1 60 0 R>>>>"],
      extraObjects:
        "60 0 obj<</Type/Font/Subtype/TrueType"
        + "/BaseFont/ABCDEF+CustomSans/Encoding/WinAnsiEncoding"
        + "/FontDescriptor<</Type/FontDescriptor/FontName/X"
        + "/FontFile2 61 0 R>>/ToUnicode 62 0 R>>endobj\n"
        + streamObj(61, "", "fontbytes")
        + streamObj(62, "", "/CIDInit begincmap endcmap"),
    }));
    const out = await inspectPdf(path);
    expect(out).toContain("- 字体：1 个（已嵌入 1 个）");
    expect(out).toContain("## 字体（只列不导出）");
    expect(out).toContain(
      "- 第 1 页 /F1 ABCDEF+CustomSans [TrueType] WinAnsiEncoding"
      + " ToUnicode（2 字节码，映射 0 码，bfchar 0/bfrange 0）"
      + " 已嵌入（FontFile2 9 字节，不导出）（子集）");
  });
});
