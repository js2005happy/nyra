// 第 236 批守卫：PDF 挂页批注外观流绘制位置与内嵌图
// （假 PDF，只读列明不导出）。外观流 Do 位置记到
// annotation 图片条目（基变换为外观 Matrix 后平移到
// 批注 Rect 左下），BI/EI 内嵌图带 annotation 标记
// 归页；同流同 Rect 只扫一次、同流不同 Rect 逐处记；
// 外观无 Resources 时 Do 不拿页资源定位；Rect 形状
// 不合明示、按外观坐标列。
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
  pagesExtra?: string[];
  contents?: string;
  extraObjects?: string;
} = {}): Buffer {
  let body = "%PDF-1.7\n"
    + streamObj(50, "", opts.contents ?? "BT (page text) Tj ET")
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R"
    + `${opts.pagesExtra?.[0] ?? ""}>>endobj\n`;
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

const IMG60 = streamObj(60,
  "/Type/XObject/Subtype/Image/Width 8/Height 4"
  + "/BitsPerComponent 8/ColorSpace/DeviceRGB/Filter/FlateDecode",
  "img (fake) Tj bytes");

function appearanceObj(
  num: number, content: string, dictExtra = "",
): string {
  return streamObj(num, "/Type/XObject/Subtype/Form/BBox[0 0 100 20]"
    + `/Resources<</XObject<</Im1 60 0 R>>>>${dictExtra}`, content);
}

function annotObj(num: number, ap: string, rect = "[100 200 200 220]"): string {
  return `${num} 0 obj<</Type/Annot/Subtype/Stamp/Rect${rect}`
    + `/AP<<${ap}>>>>endobj\n`;
}

describe("batch236 pdf annotation appearance draws", () => {
  test("appearance Do placement translated by annotation Rect", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Annots[70 0 R]"],
      extraObjects: IMG60
        + appearanceObj(61, "q 40 0 0 20 5 6 cm /Im1 Do Q")
        + annotObj(70, "/N 61 0 R"),
    }));
    expect(r.images).toHaveLength(1);
    expect(r.images[0]?.annotation).toBe(true);
    expect(r.images[0]?.placements).toEqual([{
      page: 1, x: 105, y: 206, widthPt: 40, heightPt: 20,
      matrix: [40, 0, 0, 20, 105, 206],
    }]);
    expect(r.text).toBe("page text");
  });

  test("appearance Matrix composes before Rect translation", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Annots[70 0 R]"],
      extraObjects: IMG60
        + appearanceObj(61, "/Im1 Do", "/Matrix[2 0 0 2 10 10]")
        + annotObj(70, "/N 61 0 R"),
    }));
    expect(r.images[0]?.placements).toEqual([{
      page: 1, x: 110, y: 210, widthPt: 2, heightPt: 2,
      matrix: [2, 0, 0, 2, 110, 210],
    }]);
  });

  test("inline image in appearance listed with annotation mark", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Annots[70 0 R]"],
      extraObjects: appearanceObj(61,
        "q 30 0 0 10 1 2 cm BI /W 2 /H 1 /CS /RGB /BPC 8 ID abcdef EI Q")
        + annotObj(70, "/N 61 0 R"),
    }));
    expect(r.images).toHaveLength(1);
    const im = r.images[0];
    expect(im?.inline).toBe(true);
    expect(im?.annotation).toBe(true);
    expect(im?.page).toBe(1);
    expect(im?.width).toBe(2);
    expect(im?.colorSpace).toBe("DeviceRGB");
    expect(im?.placements).toEqual([{
      page: 1, x: 101, y: 202, widthPt: 30, heightPt: 10,
      matrix: [30, 0, 0, 10, 101, 202],
    }]);
    expect(r.text).toBe("page text");
  });

  test("same stream same Rect scanned once across N/R/D and annots", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Annots[70 0 R 71 0 R]"],
      extraObjects: IMG60
        + appearanceObj(61, "q 40 0 0 20 0 0 cm /Im1 Do Q")
        + annotObj(70, "/N 61 0 R/R 61 0 R/D 61 0 R")
        + annotObj(71, "/N 61 0 R"),
    }));
    expect(r.images).toHaveLength(1);
    expect(r.images[0]?.placements).toHaveLength(1);
  });

  test("same stream at different Rects records each placement", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Annots[70 0 R 71 0 R]"],
      extraObjects: IMG60
        + appearanceObj(61, "q 40 0 0 20 0 0 cm /Im1 Do Q")
        + annotObj(70, "/N 61 0 R", "[100 200 200 220]")
        + annotObj(71, "/N 61 0 R", "[300 400 400 420]"),
    }));
    expect(r.images).toHaveLength(1);
    expect(r.images[0]?.placements?.map((p) => [p.x, p.y]))
      .toEqual([[100, 200], [300, 400]]);
  });

  test("page and annotation placements stay with their own entries", () => {
    const r = extractPdfText(makePdf({
      contents: "q 40 0 0 20 10 30 cm /Im1 Do Q BT (page text) Tj ET",
      pagesExtra: ["/Resources<</XObject<</Im1 60 0 R>>>>/Annots[70 0 R]"],
      extraObjects: IMG60
        + appearanceObj(61, "q 40 0 0 20 0 0 cm /Im1 Do Q")
        + annotObj(70, "/N 61 0 R"),
    }));
    expect(r.images).toHaveLength(2);
    const pageImg = r.images.find((im) => !im.annotation);
    const annotImg = r.images.find((im) => im.annotation);
    expect(pageImg?.placements?.map((p) => [p.x, p.y])).toEqual([[10, 30]]);
    expect(annotImg?.placements?.map((p) => [p.x, p.y]))
      .toEqual([[100, 200]]);
  });

  test("appearance without Resources does not borrow page resources", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Resources<</XObject<</Im1 60 0 R>>>>/Annots[70 0 R]"],
      extraObjects: IMG60
        + streamObj(61, "/Type/XObject/Subtype/Form/BBox[0 0 100 20]",
          "/Im1 Do")
        + annotObj(70, "/N 61 0 R"),
    }));
    expect(r.images).toHaveLength(1);
    expect(r.images[0]?.annotation).toBeUndefined();
    expect(r.images[0]?.placements).toBeUndefined();
    expect(r.warnings.some((w) => w.includes(
      "第 1 页批注外观 Do /Im1 未在资源中定位"))).toBe(true);
  });

  test("bad Rect warns and placement uses appearance coordinates", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Annots[70 0 R]"],
      extraObjects: IMG60
        + appearanceObj(61, "q 40 0 0 20 5 6 cm /Im1 Do Q")
        + annotObj(70, "/N 61 0 R", "[/x 0 100 20]"),
    }));
    expect(r.images[0]?.placements?.map((p) => [p.x, p.y]))
      .toEqual([[5, 6]]);
    expect(r.warnings.some((w) => w.includes(
      "第 1 页批注 /Rect 形状不合"))).toBe(true);
  });

  test("form nested in appearance records placement", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Annots[70 0 R]"],
      extraObjects: IMG60
        + streamObj(64, "/Type/XObject/Subtype/Form/BBox[0 0 50 10]"
          + "/Matrix[1 0 0 1 3 4]"
          + "/Resources<</XObject<</Im1 60 0 R>>>>",
          "q 20 0 0 10 0 0 cm /Im1 Do Q")
        + streamObj(61, "/Type/XObject/Subtype/Form/BBox[0 0 100 20]"
          + "/Resources<</XObject<</Fm1 64 0 R>>>>", "/Fm1 Do")
        + annotObj(70, "/N 61 0 R"),
    }));
    expect(r.images).toHaveLength(1);
    expect(r.images[0]?.annotation).toBe(true);
    expect(r.images[0]?.placements?.map((p) => [p.x, p.y, p.widthPt]))
      .toEqual([[103, 204, 20]]);
  });

  test("inspect pdf shows annotation placement", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch236-"));
    const file = join(dir, "annot-draw.pdf");
    writeFileSync(file, makePdf({
      pagesExtra: ["/Annots[70 0 R]"],
      extraObjects: IMG60
        + appearanceObj(61, "q 40 0 0 20 5 6 cm /Im1 Do Q")
        + annotObj(70, "/N 61 0 R"),
    }));
    const out = await inspectPdf(file);
    expect(out).toContain("批注外观 1 张");
    expect(out).toContain("绘制 1 处");
    expect(out).toContain("第 1 页批注外观 /Im1 8×4");
    expect(out).toContain("x=105 y=206 40×20 pt");
  });
});
