// 第 234 批守卫：PDF 挂页批注外观 Resources 字体归页
// （假 PDF，只读列明不导出）。/AP 的 N/R/D 与状态子字典
// 外观流 Resources→/Font 按批注所在页列、annotation 标记，
// 同页同名同对象去重；页资源同字体各列；外观无 Resources
// 不冒充、未知键不猜；未挂页批注外观字体第 237 批带标记列。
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

function appearanceObj(num: number, fontEntries: string): string {
  return streamObj(num, "/Type/XObject/Subtype/Form/BBox[0 0 100 20]"
    + `/Resources<</Font<<${fontEntries}>>>>`, "BT (stamp) Tj ET");
}

function makePdf(opts: {
  pageCount?: number;
  pagesExtra?: string[];
  extraObjects?: string;
} = {}): Buffer {
  const count = opts.pageCount ?? 1;
  const kids = Array.from({ length: count }, (_, i) => `${3 + i} 0 R`).join(" ");
  let body = "%PDF-1.7\n"
    + streamObj(50, "", "BT (page text) Tj ET")
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + `2 0 obj<</Type/Pages/Kids[${kids}]/Count ${count}>>endobj\n`;
  for (let i = 0; i < count; i++) {
    body += `${3 + i} 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R`
      + `${opts.pagesExtra?.[i] ?? ""}>>endobj\n`;
  }
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

const FONT60 = "60 0 obj<</Type/Font/Subtype/TrueType"
  + "/BaseFont/ABCDEF+StampSans/Encoding/WinAnsiEncoding"
  + "/FontDescriptor<</Type/FontDescriptor/FontName/ABCDEF+StampSans"
  + "/FontFile2 65 0 R>>>>endobj\n"
  + streamObj(65, "", "font (fake) Tj bytes");

describe("batch234 pdf annotation appearance fonts", () => {
  test("annotation appearance font listed on its page, not orphan", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Annots[70 0 R]"],
      extraObjects: FONT60
        + appearanceObj(61, "/F1 60 0 R")
        + "70 0 obj<</Type/Annot/Subtype/Stamp/Rect[0 0 100 20]"
        + "/AP<</N 61 0 R>>>>endobj\n",
    }));
    expect(r.fonts).toEqual([{
      page: 1,
      name: "F1",
      objectNum: 60,
      subtype: "TrueType",
      baseFont: "ABCDEF+StampSans",
      subset: true,
      encoding: "WinAnsiEncoding",
      embedded: true,
      fontFileKind: "FontFile2",
      fontFileBytes: 20,
      descriptor: { fontName: "ABCDEF+StampSans" },
      annotation: true,
    }]);
    expect(r.warnings.some((w) => w.includes("未被页面/表单/挂页批注外观资源引用")))
      .toBe(false);
    expect(r.text).toBe("page text");
  });

  test("state subdict and rollover/down dedup same name same font", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Annots[70 0 R 71 0 R]"],
      extraObjects: FONT60
        + appearanceObj(61, "/F1 60 0 R")
        + appearanceObj(62, "/F1 60 0 R")
        + appearanceObj(63, "/F1 60 0 R/F2 60 0 R")
        + "70 0 obj<</Type/Annot/Subtype/Widget/Rect[0 0 100 20]"
        + "/AP<</N<</On 61 0 R/Off 62 0 R>>/R 61 0 R>>>>endobj\n"
        + "71 0 obj<</Type/Annot/Subtype/Widget/Rect[0 30 100 50]"
        + "/AP<</N 63 0 R>>>>endobj\n",
    }));
    // 同页同名同对象只列一次；异名引用同一字体另列
    expect(r.fonts.map((f) => [f.page, f.name, f.annotation])).toEqual([
      [1, "F1", true],
      [1, "F2", true],
    ]);
  });

  test("page resource and annotation same font both listed", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Resources<</Font<</F1 60 0 R>>>>/Annots[70 0 R]"],
      extraObjects: FONT60
        + appearanceObj(61, "/F1 60 0 R")
        + "70 0 obj<</Type/Annot/Subtype/Stamp/Rect[0 0 100 20]"
        + "/AP<</N 61 0 R>>>>endobj\n",
    }));
    expect(r.fonts.map((f) => [f.page, f.name, f.annotation])).toEqual([
      [1, "F1", undefined],
      [1, "F1", true],
    ]);
  });

  test("indirect annots array with direct widget dict", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Annots 70 0 R"],
      extraObjects: FONT60
        + appearanceObj(61, "/Helv 60 0 R")
        + "70 0 obj[<</Type/Annot/Subtype/Widget/Rect[0 0 100 20]"
        + "/AP<</N 61 0 R>>>>]endobj\n",
    }));
    expect(r.fonts.map((f) => [f.page, f.name, f.baseFont, f.annotation]))
      .toEqual([[1, "Helv", "ABCDEF+StampSans", true]]);
  });

  test("appearance without resources and unknown ap key not guessed", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Resources<</Font<</F1 60 0 R>>>>/Annots[70 0 R 71 0 R]"],
      extraObjects: FONT60
        + streamObj(61, "/Type/XObject/Subtype/Form/BBox[0 0 100 20]",
          "BT (stamp) Tj ET")
        + appearanceObj(62, "/F9 63 0 R")
        + "63 0 obj<</Type/Font/Subtype/Type1/BaseFont/Courier>>endobj\n"
        + "70 0 obj<</Type/Annot/Subtype/Stamp/Rect[0 0 100 20]"
        + "/AP<</N 61 0 R/X 62 0 R>>>>endobj\n"
        + "71 0 obj<</Type/Annot/Subtype/Stamp/Rect[0 30 100 50]"
        + "/AP 42>>endobj\n",
    }));
    // 无 Resources 外观不重复列页字体；未知键 /X 的字体不归页、孤儿列
    expect(r.fonts.map((f) => [f.page, f.name, f.baseFont, f.annotation]))
      .toEqual([
        [1, "F1", "ABCDEF+StampSans", undefined],
        [undefined, undefined, "Courier", undefined],
      ]);
    const joined = r.warnings.join("\n");
    expect(joined).toContain("含未知键 /X");
    expect(joined).toContain("未被页面/表单/批注外观资源引用");
  });

  test("second page annotation font on page 2, unattached annotation page unknown", () => {
    const r = extractPdfText(makePdf({
      pageCount: 2,
      pagesExtra: ["", "/Annots[70 0 R]"],
      extraObjects: FONT60
        + appearanceObj(61, "/F1 60 0 R")
        + "70 0 obj<</Type/Annot/Subtype/Stamp/Rect[0 0 100 20]"
        + "/AP<</N 61 0 R>>>>endobj\n"
        + appearanceObj(81, "/F2 82 0 R")
        + "82 0 obj<</Type/Font/Subtype/Type1/BaseFont/Times-Roman>>endobj\n"
        + "80 0 obj<</Type/Annot/Subtype/Stamp/Rect[0 0 100 20]"
        + "/AP<</N 81 0 R>>>>endobj\n",
    }));
    expect(r.fonts.map((f) => [f.page, f.name, f.baseFont, f.annotation]))
      .toEqual([
        [2, "F1", "ABCDEF+StampSans", true],
        [undefined, "F2", "Times-Roman", true],
      ]);
  });

  test("form xobject nested in appearance resources", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Annots[70 0 R]"],
      extraObjects: FONT60
        + "63 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n"
        + streamObj(62, "/Type/XObject/Subtype/Form/BBox[0 0 50 20]"
          + "/Resources<</Font<</Inner 60 0 R>>>>", "BT ET")
        + streamObj(61, "/Type/XObject/Subtype/Form/BBox[0 0 100 20]"
          + "/Resources<</Font<</Outer 63 0 R>>/XObject<</Fm 62 0 R>>>>",
          "BT ET")
        + "70 0 obj<</Type/Annot/Subtype/Stamp/Rect[0 0 100 20]"
        + "/AP<</N 61 0 R>>>>endobj\n",
    }));
    expect(r.fonts.map((f) => [f.page, f.name, f.annotation])).toEqual([
      [1, "Outer", true],
      [1, "Inner", true],
    ]);
  });

  test("inspect pdf shows annotation appearance fonts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch234-"));
    const path = join(dir, "annot-fonts.pdf");
    writeFileSync(path, makePdf({
      pagesExtra: ["/Annots[70 0 R]"],
      extraObjects: FONT60
        + appearanceObj(61, "/F1 60 0 R")
        + "70 0 obj<</Type/Annot/Subtype/Stamp/Rect[0 0 100 20]"
        + "/AP<</N 61 0 R>>>>endobj\n",
    }));
    const out = await inspectPdf(path);
    expect(out).toContain("- 字体：1 个（已嵌入 1 个），批注外观 1 个");
    expect(out).toContain(
      "- 第 1 页批注外观 /F1 ABCDEF+StampSans [TrueType]"
      + " WinAnsiEncoding 已嵌入（FontFile2 20 字节，不导出）（子集）");
  });
});
