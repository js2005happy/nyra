// 第 235 批守卫：PDF 挂页批注外观 Resources 图片归页
// （假 PDF，只读列明不导出）。/AP 的 N/R/D 与状态子字典
// 外观流 Resources→/XObject 图片按批注所在页列、
// annotation 标记，同页同名同对象去重；页资源同图各列；
// 外观无 Resources 不冒充、未知键不猜；未挂页批注外观
// 图片第 237 批带标记列；页内容流 Do 只记页资源图（批注图绘制
// 位置第 236 批由外观流记）。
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

function appearanceObj(num: number, xobjectEntries: string): string {
  return streamObj(num, "/Type/XObject/Subtype/Form/BBox[0 0 100 20]"
    + `/Resources<</XObject<<${xobjectEntries}>>>>`, "/Im1 Do");
}

function makePdf(opts: {
  pageCount?: number;
  pagesExtra?: string[];
  contents?: string;
  extraObjects?: string;
} = {}): Buffer {
  const count = opts.pageCount ?? 1;
  const kids = Array.from({ length: count }, (_, i) => `${3 + i} 0 R`).join(" ");
  let body = "%PDF-1.7\n"
    + streamObj(50, "", opts.contents ?? "BT (page text) Tj ET")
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

const IMG60 = streamObj(60,
  "/Type/XObject/Subtype/Image/Width 8/Height 4"
  + "/BitsPerComponent 8/ColorSpace/DeviceRGB/Filter/FlateDecode",
  "img (fake) Tj bytes");

describe("batch235 pdf annotation appearance images", () => {
  test("annotation appearance image listed on its page, not orphan", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Annots[70 0 R]"],
      extraObjects: IMG60
        + appearanceObj(61, "/Im1 60 0 R")
        + "70 0 obj<</Type/Annot/Subtype/Stamp/Rect[0 0 100 20]"
        + "/AP<</N 61 0 R>>>>endobj\n",
    }));
    expect(r.images).toEqual([{
      page: 1,
      name: "Im1",
      objectNum: 60,
      width: 8,
      height: 4,
      bitsPerComponent: 8,
      colorSpace: "DeviceRGB",
      filters: ["FlateDecode"],
      encodedBytes: 19,
      annotation: true,
      placements: [{
        page: 1, x: 0, y: 0, widthPt: 1, heightPt: 1,
        matrix: [1, 0, 0, 1, 0, 0],
      }],
    }]);
    expect(r.warnings.some((w) => w.includes("未被页面/批注外观资源引用")))
      .toBe(false);
    expect(r.text).toBe("page text");
  });

  test("state subdict and rollover/down dedup same name same image", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Annots[70 0 R 71 0 R]"],
      extraObjects: IMG60
        + appearanceObj(61, "/Im1 60 0 R")
        + appearanceObj(62, "/Im1 60 0 R")
        + appearanceObj(63, "/Im1 60 0 R /Im2 60 0 R")
        + "70 0 obj<</Type/Annot/Subtype/Widget/Rect[0 0 100 20]"
        + "/AP<</N<</Off 61 0 R/On 62 0 R>>/R 62 0 R/D 63 0 R>>>>endobj\n"
        + "71 0 obj<</Type/Annot/Subtype/Stamp/Rect[0 0 100 20]"
        + "/AP<</N 61 0 R>>>>endobj\n",
    }));
    // 同名同图只列一次；异名 Im2 引用同一图另列。
    expect(r.images.map((im) => [im.name, im.page, im.annotation]))
      .toEqual([["Im1", 1, true], ["Im2", 1, true]]);
  });

  test("page resource same image listed separately, placements per source", () => {
    const r = extractPdfText(makePdf({
      contents: "q 40 0 0 20 10 30 cm /Im1 Do Q BT (page text) Tj ET",
      pagesExtra: ["/Resources<</XObject<</Im1 60 0 R>>>>/Annots[70 0 R]"],
      extraObjects: IMG60
        + appearanceObj(61, "/Im1 60 0 R")
        + "70 0 obj<</Type/Annot/Subtype/Stamp/Rect[0 0 100 20]"
        + "/AP<</N 61 0 R>>>>endobj\n",
    }));
    expect(r.images).toHaveLength(2);
    const pageImg = r.images.find((im) => !im.annotation);
    const annotImg = r.images.find((im) => im.annotation);
    expect(pageImg?.placements).toHaveLength(1);
    // 批注图位置由外观流 Do 记（第 236 批），不与页图混。
    expect(annotImg?.placements).toHaveLength(1);
  });

  test("indirect Annots array and inline widget dict", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Annots 80 0 R"],
      extraObjects: IMG60
        + appearanceObj(61, "/Im1 60 0 R")
        + "80 0 obj[<</Type/Annot/Subtype/Widget/Rect[0 0 100 20]"
        + "/AP<</N 61 0 R>>>>]endobj\n",
    }));
    expect(r.images).toHaveLength(1);
    expect(r.images[0]?.annotation).toBe(true);
    expect(r.images[0]?.page).toBe(1);
  });

  test("appearance without Resources and unknown AP key not guessed", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Resources<</XObject<</Im1 60 0 R>>>>"
        + "/Annots[70 0 R 71 0 R]"],
      extraObjects: IMG60
        + streamObj(61, "/Type/XObject/Subtype/Form/BBox[0 0 100 20]",
          "/Im1 Do")
        + appearanceObj(62, "/Im1 60 0 R")
        + "70 0 obj<</Type/Annot/Subtype/Stamp/Rect[0 0 100 20]"
        + "/AP<</N 61 0 R>>>>endobj\n"
        + "71 0 obj<</Type/Annot/Subtype/Stamp/Rect[0 0 100 20]"
        + "/AP<</X 62 0 R>>>>endobj\n",
    }));
    // 外观无 Resources 不拿页资源冒充；未知键 X 不读。
    expect(r.images).toHaveLength(1);
    expect(r.images[0]?.annotation).toBeUndefined();
  });

  test("second page attribution and unattached annotation page unknown", () => {
    const r = extractPdfText(makePdf({
      pageCount: 2,
      pagesExtra: ["", "/Annots[70 0 R]"],
      extraObjects: IMG60
        + streamObj(66,
          "/Type/XObject/Subtype/Image/Width 2/Height 2"
          + "/ColorSpace/DeviceGray",
          "orphan bytes")
        + appearanceObj(61, "/Im1 60 0 R")
        + appearanceObj(67, "/Im9 66 0 R")
        + "70 0 obj<</Type/Annot/Subtype/Stamp/Rect[0 0 100 20]"
        + "/AP<</N 61 0 R>>>>endobj\n"
        + "72 0 obj<</Type/Annot/Subtype/Stamp/Rect[0 0 100 20]"
        + "/AP<</N 67 0 R>>>>endobj\n",
    }));
    const attached = r.images.find((im) => im.objectNum === 60);
    expect(attached?.page).toBe(2);
    expect(attached?.annotation).toBe(true);
    const orphan = r.images.find((im) => im.objectNum === 66);
    expect(orphan?.page).toBeUndefined();
    expect(orphan?.name).toBe("Im9");
    expect(orphan?.annotation).toBe(true);
  });

  test("form nested inside appearance resources", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Annots[70 0 R]"],
      extraObjects: IMG60
        + streamObj(64, "/Type/XObject/Subtype/Form/BBox[0 0 50 10]"
          + "/Resources<</XObject<</Im1 60 0 R>>>>", "/Im1 Do")
        + appearanceObj(61, "/Fm1 64 0 R")
        + "70 0 obj<</Type/Annot/Subtype/Stamp/Rect[0 0 100 20]"
        + "/AP<</N 61 0 R>>>>endobj\n",
    }));
    expect(r.images).toHaveLength(1);
    expect(r.images[0]?.name).toBe("Im1");
    expect(r.images[0]?.annotation).toBe(true);
    expect(r.images[0]?.page).toBe(1);
  });

  test("inspect pdf shows annotation image count and label", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch235-"));
    const file = join(dir, "annot-image.pdf");
    writeFileSync(file, makePdf({
      pagesExtra: ["/Annots[70 0 R]"],
      extraObjects: IMG60
        + appearanceObj(61, "/Im1 60 0 R")
        + "70 0 obj<</Type/Annot/Subtype/Stamp/Rect[0 0 100 20]"
        + "/AP<</N 61 0 R>>>>endobj\n",
    }));
    const out = await inspectPdf(file);
    expect(out).toContain("批注外观 1 张");
    expect(out).toContain("第 1 页批注外观 /Im1 8×4");
  });
});
