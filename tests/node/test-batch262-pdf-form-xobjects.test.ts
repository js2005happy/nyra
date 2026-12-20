// 第 262 批守卫：PDF Form XObject 清单（假 PDF）。
// 页/Form/图案/批注外观/AcroForm Resources 的
// /Subtype/Form 与批注外观流本身只列不渲染，孤儿附
// 末尾，形状不合明示不猜。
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

// 一页，Resources/Annots 由参数给，extra 追加对象。
function formPdf(
  resources: string,
  extra = "",
  annots = "[19 0 R]",
  catalogExtra = "",
): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "", "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${catalogExtra}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R`
    + `/Resources<<${resources}>>/Annots${annots}>>endobj\n`
    + "19 0 obj<</Type/Annot/Subtype/Text/Rect[0 0 10 10]>>endobj\n"
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

describe("batch262 pdf form xobjects", () => {
  test("form fields listed with group layer resources", () => {
    const r = extractPdfText(formPdf(
      "/XObject<</Fm0 10 0 R/Im0 11 0 R>>",
      streamObj(10,
        "/Type/XObject/Subtype/Form/BBox[0 0 100 50]"
        + "/Matrix[2 0 0 2 10 20]"
        + "/Resources<</Font<</F1 12 0 R>>/XObject<</Im1 11 0 R>>"
        + "/ProcSet[/PDF/Text]>>"
        + "/Group<</S/Transparency/CS/DeviceRGB/I true/K false>>"
        + "/OC<</Type/OCG/Name(Watermark)>>"
        + "/StructParents 3/LastModified(D:20261218093000Z)"
        + "/Metadata 13 0 R/PieceInfo<</Illustrator<<>>>>"
        + "/CustomKey 7",
        "BT (form text) Tj ET")
      + streamObj(11,
        "/Type/XObject/Subtype/Image/Width 1/Height 1"
        + "/ColorSpace/DeviceGray/BitsPerComponent 1", "x")
      + "12 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n"
      + streamObj(13, "/Type/Metadata/Subtype/XML", "<x/>")));
    expect(r.formXObjects).toEqual([{
      page: 1, name: "Fm0", objectNum: 10,
      bbox: [0, 0, 100, 50], matrix: [2, 0, 0, 2, 10, 20],
      streamBytes: "BT (form text) Tj ET".length,
      resourceCategories: ["Font", "XObject", "ProcSet"],
      resourceCounts: { Font: 1, XObject: 1 },
      groupSubtype: "Transparency", groupColorSpace: "DeviceRGB",
      groupIsolated: true, groupKnockout: false,
      layer: "Watermark", structParents: 3,
      lastModified: "2026-12-18T09:30:00Z",
      metadata: true, pieceInfoApps: ["Illustrator"],
      customKeys: ["CustomKey"],
    }]);
    expect(r.text).toContain("page text");
  });

  test("nested form and pattern form listed, alias listed again", () => {
    const r = extractPdfText(formPdf(
      "/XObject<</Fm0 10 0 R/FmAlias 10 0 R>>/Pattern<</P0 12 0 R>>",
      streamObj(10,
        "/Type/XObject/Subtype/Form/BBox[0 0 10 10]"
        + "/Resources<</XObject<</Inner 11 0 R>>>>",
        "BT (outer) Tj ET")
      + streamObj(11,
        "/Type/XObject/Subtype/Form/BBox[0 0 5 5]",
        "BT (inner) Tj ET")
      + streamObj(12,
        "/Type/Pattern/PatternType 1/PaintType 1/TilingType 1"
        + "/BBox[0 0 20 20]/XStep 20/YStep 20"
        + "/Resources<</XObject<</InPattern 11 0 R>>>>",
        "BT (pattern) Tj ET")));
    expect(r.formXObjects.map((f) => [f.name, f.objectNum, f.page]))
      .toEqual([
        ["Fm0", 10, 1],
        ["FmAlias", 10, 1],
        ["Inner", 11, 1],
        ["InPattern", 11, 1],
      ]);
  });

  test("self recursive form listed once per reference, no loop", () => {
    const r = extractPdfText(formPdf(
      "/XObject<</Fm0 10 0 R>>",
      streamObj(10,
        "/Type/XObject/Subtype/Form/BBox[0 0 10 10]"
        + "/Resources<</XObject<</Self 10 0 R>>>>",
        "BT (loop) Tj ET")));
    expect(r.formXObjects.map((f) => f.name)).toEqual(["Fm0", "Self"]);
  });

  test("annotation appearance stream and its nested form listed", () => {
    const r = extractPdfText(formPdf(
      "",
      "20 0 obj<</Type/Annot/Subtype/Stamp/Rect[0 0 30 30]"
      + "/AP<</N 21 0 R/R<</On 22 0 R>>>>>>endobj\n"
      + streamObj(21,
        "/Type/XObject/Subtype/Form/BBox[0 0 30 30]"
        + "/Resources<</XObject<</Nested 23 0 R>>>>",
        "BT (stamp) Tj ET")
      + streamObj(22,
        "/Type/XObject/Subtype/Form/BBox[0 0 30 30]",
        "BT (stamp on) Tj ET")
      + streamObj(23,
        "/Type/XObject/Subtype/Form/BBox[0 0 5 5]",
        "BT (nested) Tj ET"),
      "[20 0 R]"));
    expect(r.formXObjects.map((f) => [
      f.objectNum, f.page, f.annotation, f.appearance,
      f.appearanceState, f.name,
    ])).toEqual([
      [21, 1, true, "N", undefined, undefined],
      [23, 1, true, undefined, undefined, "Nested"],
      [22, 1, true, "R", "On", undefined],
    ]);
    expect(r.text).not.toContain("stamp");
  });

  test("orphan annotation and orphan form listed page unknown", () => {
    const r = extractPdfText(formPdf(
      "",
      "30 0 obj<</Type/Annot/Subtype/Stamp/Rect[0 0 9 9]"
      + "/AP<</N 31 0 R>>>>endobj\n"
      + streamObj(31,
        "/Type/XObject/Subtype/Form/BBox[0 0 9 9]",
        "BT (orphan stamp) Tj ET")
      + streamObj(32,
        "/Type/XObject/Subtype/Form/BBox[0 0 7 7]",
        "BT (orphan form) Tj ET")));
    expect(r.formXObjects.map((f) => [
      f.objectNum, f.page, f.annotation, f.appearance,
    ])).toEqual([
      [31, undefined, true, "N"],
      [32, undefined, undefined, undefined],
    ]);
    expect(r.warnings.join(" ")).toContain(
      "1 个 Form XObject 未被页面/批注外观资源引用");
  });

  test("acroform default resources form listed", () => {
    const r = extractPdfText(formPdf(
      "",
      streamObj(10,
        "/Type/XObject/Subtype/Form/BBox[0 0 8 8]",
        "BT (default form) Tj ET"),
      "[19 0 R]",
      "/AcroForm<</Fields[]/DR<</XObject<</FmD 10 0 R>>>>>>"));
    expect(r.formXObjects).toEqual([{
      name: "FmD", objectNum: 10, acroForm: true,
      bbox: [0, 0, 8, 8],
      streamBytes: "BT (default form) Tj ET".length,
    }]);
  });

  test("bad shapes warned and fields omitted", () => {
    const r = extractPdfText(formPdf(
      "/XObject<</Fm0 10 0 R/Fm1 99 0 R>>",
      streamObj(10,
        "/Type/XObject/Subtype/Form/BBox[0 0 10]"
        + "/Matrix[1 0 0]/Group 42/OC 42"
        + "/StructParents -1/LastModified 42/PieceInfo 42",
        "BT (bad form) Tj ET")));
    expect(r.formXObjects).toEqual([{
      page: 1, name: "Fm0", objectNum: 10,
      streamBytes: "BT (bad form) Tj ET".length,
    }]);
    const w = r.warnings.join(" ");
    expect(w).toContain("/BBox 不是 4 个数值");
    expect(w).toContain("/Matrix 不是 6 个数值");
    expect(w).toContain("/Group 不是字典");
    expect(w).toContain("/OC 不是字典");
    expect(w).toContain("/StructParents 不是非负整数");
    expect(w).toContain("/LastModified 不是字符串");
    expect(w).toContain("/PieceInfo 不是字典");
    expect(w).toContain("XObject /Fm1 对象不存在");
  });

  test("inspect shows form xobject section", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch262-"));
    const path = join(dir, "form.pdf");
    writeFileSync(path, formPdf(
      "/XObject<</Fm0 10 0 R>>",
      streamObj(10,
        "/Type/XObject/Subtype/Form/BBox[0 0 100 50]"
        + "/Group<</S/Transparency/CS/DeviceRGB/I true>>"
        + "/OC<</Type/OCG/Name(Watermark)>>",
        "BT (form text) Tj ET")));
    const out = await inspectPdf(path);
    expect(out).toContain("- Form XObject：1 个（只列不渲染）");
    expect(out).toContain("## Form XObject（只列不渲染）");
    expect(out).toContain(
      "- 第 1 页 /Fm0 BBox [0 0 100 50] 组 Transparency/DeviceRGB 孤立 图层 Watermark");
  });
});
