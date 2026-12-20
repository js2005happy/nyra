// 第 300 批守卫：PDF 其余 XObject 清单（假 PDF）。
// /Subtype 不是 Form/Image 的 XObject（PostScript /PS、
// 未知子类型、缺 /Subtype）此前整批不可见，流字节含
// Tj 字样还会冒充页面文本，现逐条列摘要，只列不执行
// 不渲染，流排除正文，形状不合明示。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, dict: string, content: string): string {
  return `${num} 0 obj<<${dict}/Length ${content.length}>>stream\n`
    + `${content}\nendstream endobj\n`;
}

function xobjectPdf(resources: string, extra = ""): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "", "BT (page text) Tj ET")
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R"
    + `/Resources<<${resources}>>>>>endobj\n`
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

describe("batch300 pdf other xobjects", () => {
  test("postscript xobject listed and stream excluded", () => {
    const r = extractPdfText(xobjectPdf(
      "/XObject<</PS0 10 0 R>>",
      streamObj(10, "/Type/XObject/Subtype/PS/Level1 true",
        "BT (ps secret) Tj ET")));
    expect(r.otherXObjects).toEqual([{
      page: 1, name: "PS0", objectNum: 10, subtype: "PS",
      type: "XObject", level1: true,
      streamBytes: "BT (ps secret) Tj ET".length,
    }]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("ps secret");
  });

  test("unknown and missing subtype kept with fields", () => {
    const r = extractPdfText(xobjectPdf(
      "/XObject<</U0 10 0 R/M0<</Type/XObject/BBox[0 0 9 9]>>>>",
      streamObj(10, "/Type/XObject/Subtype/Weird"
        + "/Matrix[1 0 0 1 2 3]/OC<</Name(Layer A)>>"
        + "/StructParent 4/CustomKey 7",
        "BT (weird secret) Tj ET")));
    expect(r.otherXObjects).toHaveLength(2);
    expect(r.otherXObjects[0]).toMatchObject({
      page: 1, name: "U0", objectNum: 10, subtype: "Weird",
      matrix: [1, 0, 0, 1, 2, 3], layer: "Layer A",
      structParent: 4, customKeys: ["CustomKey"],
    });
    expect(r.otherXObjects[1]).toEqual({
      page: 1, name: "M0", inline: true, type: "XObject",
      bbox: [0, 0, 9, 9],
    });
    expect(r.warnings.join(" "))
      .toContain("/Subtype /Weird 未识别");
    expect(r.text).not.toContain("weird secret");
  });

  test("nested in form and pattern resources listed", () => {
    const r = extractPdfText(xobjectPdf(
      "/XObject<</Fm0 10 0 R>>/Pattern<</P0 11 0 R>>",
      streamObj(10, "/Type/XObject/Subtype/Form/BBox[0 0 10 10]"
        + "/Resources<</XObject<</PS0 12 0 R>>>>",
        "BT (form text) Tj ET")
      + streamObj(11, "/Type/Pattern/PatternType 1/PaintType 1"
        + "/BBox[0 0 5 5]/XStep 5/YStep 5"
        + "/Resources<</XObject<</PS1 13 0 R>>>>",
        "BT (tile) Tj ET")
      + streamObj(12, "/Type/XObject/Subtype/PS",
        "BT (nested ps) Tj ET")
      + streamObj(13, "/Type/XObject/Subtype/PS/Level1 false",
        "BT (pattern ps) Tj ET")));
    expect(r.otherXObjects.map((e) => e.name)).toEqual(["PS0", "PS1"]);
    expect(r.otherXObjects[1]?.level1).toBe(false);
    expect(r.text).not.toContain("nested ps");
    expect(r.text).not.toContain("pattern ps");
  });

  test("annotation appearance and acroform resources listed", () => {
    const r = extractPdfText(Buffer.from(
      "%PDF-1.7\n"
      + streamObj(5, "", "BT (page text) Tj ET")
      + "1 0 obj<</Type/Catalog/Pages 2 0 R/AcroForm 20 0 R>>endobj\n"
      + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
      + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R"
      + "/Annots[6 0 R]>>endobj\n"
      + "6 0 obj<</Type/Annot/Subtype/Square/Rect[0 0 9 9]"
      + "/AP<</N 7 0 R>>>>endobj\n"
      + streamObj(7, "/Type/XObject/Subtype/Form/BBox[0 0 9 9]"
        + "/Resources<</XObject<</PS0 10 0 R>>>>",
        "BT (appearance) Tj ET")
      + streamObj(10, "/Type/XObject/Subtype/PS",
        "BT (annot ps) Tj ET")
      + "20 0 obj<</Fields[]/DR<</XObject<</PS1 11 0 R>>>>>>endobj\n"
      + streamObj(11, "/Type/XObject/Subtype/PS",
        "BT (acro ps) Tj ET")
      + "%%EOF\n",
      "latin1"));
    expect(r.otherXObjects).toHaveLength(2);
    expect(r.otherXObjects[0]).toMatchObject({
      page: 1, name: "PS0", annotation: true, subtype: "PS",
    });
    expect(r.otherXObjects[1]).toMatchObject({
      name: "PS1", acroForm: true, subtype: "PS",
    });
    expect(r.text).not.toContain("annot ps");
    expect(r.text).not.toContain("acro ps");
  });

  test("orphan ps and unknown type xobjects listed at end", () => {
    const r = extractPdfText(xobjectPdf(
      "/Font<</F1<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>",
      streamObj(10, "/Subtype/PS", "BT (orphan ps) Tj ET")
      + streamObj(11, "/Type/XObject/Subtype/Weird",
        "BT (orphan weird) Tj ET")
      + streamObj(12, "/Type/XObject/Subtype/Form/BBox[0 0 1 1]",
        "BT (orphan form) Tj ET")));
    expect(r.otherXObjects.map((e) => e.objectNum)).toEqual([10, 11]);
    expect(r.otherXObjects[0]?.page).toBeUndefined();
    expect(r.warnings.join(" "))
      .toContain("2 个其余 XObject 未被页面/批注外观资源引用");
    expect(r.text).not.toContain("orphan ps");
    expect(r.text).not.toContain("orphan weird");
  });

  test("external file filters and custom nested stream excluded", () => {
    const r = extractPdfText(xobjectPdf(
      "/XObject<</U0 10 0 R>>",
      "10 0 obj<</Type/XObject/Subtype/Weird/F(secret.ps)"
      + "/FFilter/ASCIIHexDecode/Filter[/FlateDecode]"
      + "/DecodeParms<</Predictor 12>>/CustomKey 11 0 R>>endobj\n"
      + streamObj(11, "", "BT (custom secret) Tj ET")));
    expect(r.otherXObjects[0]).toMatchObject({
      externalFile: true, externalFilters: ["ASCIIHexDecode"],
      filters: ["FlateDecode"], decodeParms: true,
      customKeys: ["CustomKey"],
    });
    expect(JSON.stringify(r.otherXObjects)).not.toContain("secret.ps");
    expect(r.text).not.toContain("custom secret");
  });

  test("bad shapes warned and fields omitted not guessed", () => {
    const r = extractPdfText(xobjectPdf(
      "/XObject<</U0<</Type/Weird/Subtype 42/Level1 (yes)"
      + "/Filter 42/FFilter[42]/BBox[0 0]/Matrix[1 0]"
      + "/Resources 42/OC 42/StructParent -1"
      + "/LastModified 42/PieceInfo 42/AF 42>>>>"));
    const e = r.otherXObjects[0];
    expect(e?.subtype).toBeUndefined();
    expect(e?.type).toBe("Weird");
    expect(e?.level1).toBeUndefined();
    expect(e?.filters).toBeUndefined();
    expect(e?.externalFilters).toBeUndefined();
    expect(e?.bbox).toBeUndefined();
    expect(e?.matrix).toBeUndefined();
    expect(e?.resourceCategories).toBeUndefined();
    expect(e?.structParent).toBeUndefined();
    expect(e?.lastModified).toBeUndefined();
    expect(e?.pieceInfoApps).toBeUndefined();
    expect(e?.associatedFiles).toBeUndefined();
    const w = r.warnings.join(" ");
    expect(w).toContain("/Type /Weird 不是 XObject");
    expect(w).toContain("/Subtype 不是名字");
    expect(w).toContain("/Level1 不是布尔");
    expect(w).toContain("/Filter 过滤器认不出");
    expect(w).toContain("/BBox 不是 4 个数值");
    expect(w).toContain("/Resources 不是字典");
  });

  test("inspect shows other xobjects", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch300-"));
    const path = join(dir, "other-xobject.pdf");
    writeFileSync(path, xobjectPdf(
      "/XObject<</PS0 10 0 R>>",
      streamObj(10, "/Type/XObject/Subtype/PS/Level1 true",
        "BT (ps) Tj ET")));
    const out = await inspectPdf(path);
    expect(out).toContain("其余 XObject：1 个（PostScript 1 个）");
    expect(out).toContain("## 其余 XObject（只列不执行）");
    expect(out).toContain("/PS0 [PS] Level1 是");
  });
});
