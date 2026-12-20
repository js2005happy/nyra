// 第 228 批守卫：PDF 图片清单（假 PDF，只读列明不导出）。
// 页 Resources（可继承）→/XObject 图片条目、Form 嵌套、
// 缩略图与孤儿图、掩膜不单独列；图片流排除正文抽取；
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

function imageObj(num: number, dictExtra: string, content = "imgbytes"): string {
  return streamObj(num, `/Type/XObject/Subtype/Image${dictExtra}`, content);
}

/** pagesExtra[i] 拼进第 i 页字典，pagesNodeExtra 拼进
 *  /Pages 节点，extraObjects 为附加对象。 */
function makePdf(opts: {
  pageCount?: number;
  pagesExtra?: string[];
  pagesNodeExtra?: string;
  extraObjects?: string;
} = {}): Buffer {
  const count = opts.pageCount ?? 1;
  const kids = Array.from({ length: count }, (_, i) => `${3 + i} 0 R`).join(" ");
  let body = "%PDF-1.7\n"
    + streamObj(50, "", "BT (page text) Tj ET")
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + `2 0 obj<</Type/Pages/Kids[${kids}]/Count ${count}${opts.pagesNodeExtra ?? ""}>>endobj\n`;
  for (let i = 0; i < count; i++) {
    body += `${3 + i} 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R`
      + `${opts.pagesExtra?.[i] ?? ""}>>endobj\n`;
  }
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch228 pdf images", () => {
  test("page resource image fields, smask not listed, stream not text", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Resources<</XObject<</Im1 60 0 R>>>>"],
      extraObjects:
        imageObj(60, "/Width 800/Height 600/BitsPerComponent 8"
          + "/ColorSpace/DeviceRGB/Filter/DCTDecode/SMask 61 0 R",
          "jpeg (fake) Tj bytes")
        + imageObj(61, "/Width 800/Height 600/BitsPerComponent 8"
          + "/ColorSpace/DeviceGray"),
    }));
    expect(r.images).toEqual([{
      page: 1,
      name: "Im1",
      objectNum: 60,
      width: 800,
      height: 600,
      bitsPerComponent: 8,
      colorSpace: "DeviceRGB",
      filters: ["DCTDecode"],
      encodedBytes: "jpeg (fake) Tj bytes".length,
      softMask: true,
    }]);
    // 图片流字节含 Tj 字样也不冒充文本层
    expect(r.text).toBe("page text");
  });

  test("resources inherit and form xobject nesting dedups per page", () => {
    const r = extractPdfText(makePdf({
      pageCount: 2,
      pagesNodeExtra: "/Resources<</XObject<</Shared 60 0 R>>>>",
      pagesExtra: [
        "",
        "/Resources<</XObject<</Fm1 61 0 R/Fm2 61 0 R>>>>",
      ],
      extraObjects:
        imageObj(60, "/Width 10/Height 10/ColorSpace/DeviceGray")
        + streamObj(61, "/Type/XObject/Subtype/Form"
          + "/Resources<</XObject<</Inner 62 0 R>>>>", "q /Inner Do Q")
        + imageObj(62, "/Width 20/Height 30/ColorSpace/DeviceCMYK"),
    }));
    expect(r.images.map((im) => [im.page, im.name, im.width])).toEqual([
      [1, "Shared", 10],
      [2, "Inner", 20],
    ]);
  });

  test("thumbnail marked and orphan image listed without page", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Thumb 60 0 R/Resources<</XObject<</Im1 61 0 R>>>>"],
      extraObjects:
        imageObj(60, "/Width 100/Height 80/ColorSpace/DeviceRGB")
        + imageObj(61, "/Width 400/Height 300/ColorSpace/DeviceRGB")
        + imageObj(62, "/Width 50/Height 50/ColorSpace/DeviceGray"),
    }));
    expect(r.images.map((im) => [im.page, im.name, im.thumbnail])).toEqual([
      [1, "Im1", undefined],
      [1, undefined, true],
      [undefined, undefined, undefined],
    ]);
    expect(r.warnings.some((w) => w.includes("未被页面/批注外观资源引用"))).toBe(true);
  });

  test("indexed colorspace filter array layer intent length ref", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Resources 65 0 R"],
      extraObjects:
        "65 0 obj<</XObject<</Im1 60 0 R>>>>endobj\n"
        + "70 0 obj 1234 endobj\n"
        + "60 0 obj<</Type/XObject/Subtype/Image/Width 64/Height 64"
        + "/BitsPerComponent 8/ColorSpace[/Indexed/DeviceRGB 255<000102>]"
        + "/Filter[/ASCII85Decode/DCTDecode]/Length 70 0 R"
        + "/Interpolate true/Intent/Perceptual"
        + "/OC<</Type/OCG/Name(Background)>> >>stream\ndata\nendstream endobj\n",
    }));
    expect(r.images).toEqual([{
      page: 1,
      name: "Im1",
      objectNum: 60,
      width: 64,
      height: 64,
      bitsPerComponent: 8,
      colorSpace: "Indexed/DeviceRGB",
      filters: ["ASCII85Decode", "DCTDecode"],
      encodedBytes: 1234,
      interpolate: true,
      intent: "Perceptual",
      layer: "Background",
    }]);
  });

  test("bad fields and missing targets warn and omit", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: ["/Resources<</XObject<</Im1 60 0 R/Missing 99 0 R"
        + "/NoSub 62 0 R>>>>"],
      extraObjects:
        imageObj(60, "/Width 0/Height -3/ColorSpace 42/Filter 42")
        + streamObj(62, "/Type/XObject", "whatever"),
    }));
    expect(r.images).toHaveLength(1);
    expect(r.images[0]?.width).toBeUndefined();
    expect(r.images[0]?.height).toBeUndefined();
    expect(r.images[0]?.colorSpace).toBeUndefined();
    expect(r.images[0]?.filters).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("/Width 不是正整数"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/ColorSpace 形状认不出"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/Filter 形状认不出"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/Missing 对象不存在"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/NoSub 缺 /Subtype"))).toBe(true);
  });

  test("no page tree lists orphans and inline image", () => {
    const r = extractPdfText(Buffer.from(
      "%PDF-1.7\n"
      + streamObj(5, "", "BT (scan page) Tj ET BI /W 1/H 1 ID x EI")
      + "1 0 obj<</Type/Catalog>>endobj\n"
      + imageObj(6, "/Width 2480/Height 3508/BitsPerComponent 1"
        + "/ColorSpace/DeviceGray/Filter/CCITTFaxDecode/ImageMask true")
      + "%%EOF\n",
      "latin1",
    ));
    // 第 229 批：内嵌图入清单（页属不明），孤儿图随后。
    expect(r.images).toEqual([
      {
        width: 1,
        height: 1,
        encodedBytes: 1,
        inline: true,
      },
      {
        objectNum: 6,
        width: 2480,
        height: 3508,
        bitsPerComponent: 1,
        colorSpace: "DeviceGray",
        filters: ["CCITTFaxDecode"],
        encodedBytes: "imgbytes".length,
        imageMask: true,
      },
    ]);
    expect(r.warnings.some((w) => w.includes("图片页属不明"))).toBe(true);
  });

  test("inspect pdf shows image summary and section", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch228-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, makePdf({
      pagesExtra: ["/Thumb 61 0 R/Resources<</XObject<</Im1 60 0 R>>>>"],
      extraObjects:
        imageObj(60, "/Width 800/Height 600/BitsPerComponent 8"
          + "/ColorSpace/DeviceRGB/Filter/DCTDecode")
        + imageObj(61, "/Width 100/Height 80/ColorSpace/DeviceRGB"),
    }));
    const out = await inspectPdf(path);
    expect(out).toContain("- 图片：2 张（含缩略图 1 张）");
    expect(out).toContain("## 图片（只列不导出）");
    expect(out).toContain(
      "- 第 1 页 /Im1 800×600 DeviceRGB 8 位/分量 DCTDecode 8 字节");
    expect(out).toContain("- 第 1 页 100×80 DeviceRGB 8 字节（缩略图）");
  });
});
