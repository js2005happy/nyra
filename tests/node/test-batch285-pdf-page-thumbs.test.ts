// 第 285 批守卫：每页 /Thumb 缩略图清单（假 PDF）。
// 仅列带 /Thumb 的页：对象号/内嵌/跨页共享/Subtype/
// 尺寸/位深/色彩空间/过滤器/编码字节/ImageMask；
// 缺失/坏形状明示不猜，只列不解码不导出。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function makePdf(objects: string): Buffer {
  return Buffer.from("%PDF-1.7\n" + objects + "%%EOF\n", "latin1");
}

const CATALOG = "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n";

function pages(kids: string, count: number): string {
  return `2 0 obj<</Type/Pages/Kids[${kids}]/Count ${count}>>endobj\n`;
}

const THUMB = "60 0 obj<</Type/XObject/Subtype/Image/Width 64"
  + "/Height 48/BitsPerComponent 8/ColorSpace/DeviceRGB"
  + "/Filter/DCTDecode/Length 1234>>stream\nxxxx\nendstream endobj\n";

describe("batch285 pdf page thumbs", () => {
  test("thumb listed with dimensions and filter", () => {
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R", 1)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Thumb 60 0 R>>endobj\n"
      + THUMB));
    expect(r.pageThumbs).toEqual([{
      page: 1, objectNum: 60, subtype: "Image", width: 64,
      height: 48, bitsPerComponent: 8, colorSpace: "DeviceRGB",
      filters: ["DCTDecode"], encodedBytes: 1234,
    }]);
  });

  test("shared thumb across pages marked, pages without omitted", () => {
    const r = extractPdfText(makePdf(CATALOG
      + pages("3 0 R 4 0 R 5 0 R", 3)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Thumb 60 0 R>>endobj\n"
      + "4 0 obj<</Type/Page/Parent 2 0 R>>endobj\n"
      + "5 0 obj<</Type/Page/Parent 2 0 R/Thumb 60 0 R>>endobj\n"
      + THUMB));
    expect(r.pageThumbs.map((t) => [t.page, t.sharedPages]))
      .toEqual([[1, [1, 3]], [3, [1, 3]]]);
  });

  test("inline dict thumb marked inline with mask", () => {
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R", 1)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Thumb<</Subtype/Image"
      + "/Width 8/Height 8/ImageMask true"
      + "/ColorSpace[/Indexed/DeviceRGB 255 61 0 R]"
      + "/Filter[/ASCII85Decode/FlateDecode]/Length 42>>>>endobj\n"
      + "61 0 obj<</Length 3>>stream\nabc\nendstream endobj\n"));
    expect(r.pageThumbs).toEqual([{
      page: 1, inline: true, subtype: "Image", width: 8,
      height: 8, colorSpace: "Indexed",
      filters: ["ASCII85Decode", "FlateDecode"],
      encodedBytes: 42, imageMask: true,
    }]);
  });

  test("no thumbs is empty list", () => {
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R", 1)
      + "3 0 obj<</Type/Page/Parent 2 0 R>>endobj\n"));
    expect(r.pageThumbs).toEqual([]);
  });

  test("missing thumb object warned, object num kept", () => {
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R", 1)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Thumb 98 0 R>>endobj\n"));
    expect(r.pageThumbs).toEqual([{ page: 1, objectNum: 98 }]);
    expect(r.warnings.some((w) => w.includes(
      "第 1 页 /Thumb 对象 98 不存在"))).toBe(true);
  });

  test("non-image subtype listed as-is with warning", () => {
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R", 1)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Thumb 60 0 R>>endobj\n"
      + "60 0 obj<</Type/XObject/Subtype/Form/BBox[0 0 10 10]"
      + "/Length 4>>stream\nxxxx\nendstream endobj\n"));
    expect(r.pageThumbs).toEqual([
      { page: 1, objectNum: 60, subtype: "Form", encodedBytes: 4 },
    ]);
    expect(r.warnings.some((w) => w.includes(
      "/Thumb /Subtype 是 Form 不是 Image"))).toBe(true);
  });

  test("bad field shapes warned and omitted", () => {
    const r = extractPdfText(makePdf(CATALOG + pages("3 0 R 4 0 R", 2)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Thumb 60 0 R>>endobj\n"
      + "4 0 obj<</Type/Page/Parent 2 0 R/Thumb/Foo>>endobj\n"
      + "60 0 obj<</Subtype/Image/Width -1/Height 2.5"
      + "/ColorSpace 123/Filter[123]/Length -5/ImageMask 1>>endobj\n"));
    expect(r.pageThumbs).toEqual([
      { page: 1, objectNum: 60, subtype: "Image" },
      { page: 2 },
    ]);
    for (const frag of [
      "/Thumb /Width 不是正整数", "/Thumb /Height 不是正整数",
      "/Thumb /ColorSpace 认不出名字", "/Thumb /Filter 不是名字",
      "/Thumb /Length 不是非负整数", "/Thumb /ImageMask 不是布尔",
      "/Thumb 对象 60 无流数据", "第 2 页 /Thumb 不是引用或内嵌字典",
    ]) {
      expect(r.warnings.some((w) => w.includes(frag))).toBe(true);
    }
  });

  test("inspect shows page thumbs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch285-"));
    const file = join(dir, "page-thumbs.pdf");
    writeFileSync(file, makePdf(CATALOG
      + pages("3 0 R 4 0 R", 2)
      + "3 0 obj<</Type/Page/Parent 2 0 R/Thumb 60 0 R>>endobj\n"
      + "4 0 obj<</Type/Page/Parent 2 0 R/Thumb 60 0 R>>endobj\n"
      + THUMB));
    const out = await inspectPdf(file);
    expect(out).toContain("页缩略图 2 个");
    expect(out).toContain(
      "- 第 1 页缩略图 #60 与第 2 页共享 Image 64×48 8 位"
      + " DeviceRGB DCTDecode 1234 字节（只列不解码不导出）");
    expect(out).toContain(
      "- 第 2 页缩略图 #60 与第 1 页共享 Image 64×48 8 位"
      + " DeviceRGB DCTDecode 1234 字节（只列不解码不导出）");
  });
});
