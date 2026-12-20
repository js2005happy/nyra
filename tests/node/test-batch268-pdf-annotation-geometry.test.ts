// 第 268 批守卫：PDF 批注几何与线条/FreeText 细节（假 PDF）。
// 此前 Line 端点/线端/引线、FreeText 引出线与默认外观/样式、
// 矩形差、Popup 关联、Redact 覆盖文本、Watermark 固定打印
// 整批不可见。现批注条目带 geometry（按 subtype 门控，只列
// 不应用不渲染），形状不合明示不猜，inspect 展示。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function mkPdf(annots: string, extra = ""): Buffer {
  const content = "BT (page text) Tj ET";
  return Buffer.from(
    "%PDF-1.7\n"
    + `5 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n`
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R/Annots${annots}>>endobj\n`
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

describe("batch268 pdf annotation geometry", () => {
  test("line full geometry listed", () => {
    const r = extractPdfText(mkPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Line/Rect[0 0 10 10]"
      + "/L[0 0 10 10]/LE[/ClosedArrow/None]/LL 12/LLE 3"
      + "/CO[2 4]/Cap true/Measure<</S/RL>>/Popup 20 0 R>>endobj\n"
      + "20 0 obj<</Type/Annot/Subtype/Popup/Rect[0 0 5 5]>>endobj\n"));
    expect(r.annotations[0]).toEqual({
      page: 1, subtype: "Line", rect: [0, 0, 10, 10],
      geometry: {
        line: [0, 0, 10, 10],
        lineEndings: ["ClosedArrow", "None"],
        leaderLineLength: 12, leaderLineExtension: 3,
        captionOffset: [2, 4], captionCentered: true,
        measureSubtype: "RL", popupObject: 20,
      },
    });
    expect(r.text).toContain("page text");
  });

  test("freetext callout and default appearance/style", () => {
    const r = extractPdfText(mkPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/FreeText/Rect[0 0 10 10]"
      + "/CL[0 0 5 5 10 10]/LE[/None/OpenArrow]"
      + "/DA(0 0 1 rg /Helv 12 Tf)/Q 1"
      + "/DS(font: Helvetica 12pt)>>endobj\n"));
    expect(r.annotations[0]?.geometry).toEqual({
      lineEndings: ["None", "OpenArrow"],
      callout: [0, 0, 5, 5, 10, 10],
      defaultAppearance: "0 0 1 rg /Helv 12 Tf",
      quadding: 1, defaultStyle: "font: Helvetica 12pt",
    });
  });

  test("redact rect diff, overlay text and repeat", () => {
    const r = extractPdfText(mkPdf(
      "[19 0 R 21 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Redact/Rect[0 0 10 10]"
      + "/RD[1 2 3 4]/DA(1 0 0 rg)/Q 2/OverlayText(GONE)"
      + "/Repeat false>>endobj\n"
      + "21 0 obj<</Type/Annot/Subtype/Square/Rect[0 0 9 9]"
      + "/RD[0.5 0.5 0.5 0.5]>>endobj\n"));
    expect(r.annotations[0]?.geometry).toEqual({
      rectDiff: [1, 2, 3, 4], defaultAppearance: "1 0 0 rg",
      quadding: 2, overlayText: "GONE", repeatOverlay: false,
    });
    expect(r.annotations[1]?.geometry).toEqual({
      rectDiff: [0.5, 0.5, 0.5, 0.5],
    });
  });

  test("popup parent and watermark fixed print", () => {
    const r = extractPdfText(mkPdf(
      "[19 0 R 21 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Popup/Rect[0 0 5 5]"
      + "/Parent 20 0 R>>endobj\n"
      + "20 0 obj<</Type/Annot/Subtype/Text/Rect[0 0 5 5]>>endobj\n"
      + "21 0 obj<</Type/Annot/Subtype/Watermark/Rect[0 0 9 9]"
      + "/FixedPrint<</Type/FixedPrint/Matrix[1 0 0 1 5 6]"
      + "/H 0.5/V 1>>>>endobj\n"));
    expect(r.annotations[0]?.geometry).toEqual({ parentObject: 20 });
    expect(r.annotations[1]?.geometry).toEqual({
      fixedPrint: { matrix: [1, 0, 0, 1, 5, 6], horizontal: 0.5, vertical: 1 },
    });
  });

  test("unknown line ending retained with warning", () => {
    const r = extractPdfText(mkPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/PolyLine/Rect[0 0 10 10]"
      + "/LE[/Fancy/None]>>endobj\n"));
    expect(r.annotations[0]?.geometry).toEqual({
      lineEndings: ["Fancy", "None"],
    });
    expect(r.warnings.some((w) => w.includes("未知线端"))).toBe(true);
  });

  test("bad shapes warned and omitted", () => {
    const r = extractPdfText(mkPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Line/Rect[0 0 10 10]"
      + "/L[0 0 10]/LE[/None]/LL -1/Cap yes"
      + "/Measure<</X 1>>/Popup 99 0 R>>endobj\n"));
    expect(r.annotations[0]?.geometry).toBeUndefined();
    for (const frag of ["/L 不是", "/LE 不是", "/LL 不是",
      "/Cap 不是", "/Measure 无可读", "/Popup 对象 99 不存在"]) {
      expect(r.warnings.some((w) => w.includes(frag))).toBe(true);
    }
  });

  test("widget field parent/DA not mistaken for geometry", () => {
    const r = extractPdfText(mkPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Widget/Rect[0 0 10 10]"
      + "/Parent 20 0 R/DA(0 g)/Q 1>>endobj\n"
      + "20 0 obj<</FT/Tx/T(name)>>endobj\n"));
    expect(r.annotations[0]?.geometry).toBeUndefined();
  });

  test("inspect shows geometry", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-b268-"));
    const file = join(dir, "a.pdf");
    writeFileSync(file, mkPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Line/Rect[0 0 10 10]"
      + "/L[0 0 10 10]/LE[/ClosedArrow/None]/LL 12>>endobj\n"));
    const out = await inspectPdf(file);
    expect(out).toContain("几何 线段 0/0/10/10");
    expect(out).toContain("线端 ClosedArrow/None");
    expect(out).toContain("引线 12");
  });
});
