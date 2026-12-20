// 第 229 批守卫：PDF 图片绘制位置与内嵌图片（假 PDF）。
// 内容流 q/Q/cm/Do 追踪 CTM，Form 按 Matrix/Resources
// 递归；BI/EI 内嵌图按缩写字典入清单，数据不冒充文本。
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

function imageObj(num: number, dictExtra: string): string {
  return streamObj(num, `/Type/XObject/Subtype/Image${dictExtra}`, "imgbytes");
}

function makePdf(content: string, pagesExtra = "", extraObjects = ""): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(50, "", content)
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R${pagesExtra}>>endobj\n`
    + extraObjects
    + "%%EOF\n",
    "latin1",
  );
}

const RES = "/Resources<</XObject<</Im1 60 0 R/Im2 61 0 R>>>>";
const IMAGES = imageObj(60, "/Width 800/Height 600/ColorSpace/DeviceRGB")
  + imageObj(61, "/Width 10/Height 10/ColorSpace/DeviceGray");

describe("batch229 pdf image placements", () => {
  test("cm placement, q/Q restore, undrawn image has none", () => {
    const r = extractPdfText(makePdf(
      "q 200 0 0 100 50 60 cm /Im1 Do Q /Im1 Do BT (t) Tj ET",
      RES, IMAGES));
    expect(r.images[0]?.placements).toEqual([
      {
        page: 1, x: 50, y: 60, widthPt: 200, heightPt: 100,
        matrix: [200, 0, 0, 100, 50, 60],
      },
      {
        page: 1, x: 0, y: 0, widthPt: 1, heightPt: 1,
        matrix: [1, 0, 0, 1, 0, 0],
      },
    ]);
    expect(r.images[1]?.placements).toBeUndefined();
  });

  test("nested cm composes and rotation bbox from corners", () => {
    const r = extractPdfText(makePdf(
      "q 1 0 0 1 10 20 cm 50 0 0 50 0 0 cm /Im1 Do Q "
      + "q 0 100 -50 0 200 300 cm /Im1 Do Q",
      RES, IMAGES));
    expect(r.images[0]?.placements).toEqual([
      {
        page: 1, x: 10, y: 20, widthPt: 50, heightPt: 50,
        matrix: [50, 0, 0, 50, 10, 20],
      },
      {
        page: 1, x: 150, y: 300, widthPt: 50, heightPt: 100,
        matrix: [0, 100, -50, 0, 200, 300],
      },
    ]);
  });

  test("form matrix and resources recurse, reuse draws twice", () => {
    const r = extractPdfText(makePdf(
      "q 2 0 0 2 0 0 cm /Fm1 Do Q /Fm1 Do",
      "/Resources<</XObject<</Fm1 61 0 R>>>>",
      streamObj(61, "/Type/XObject/Subtype/Form/Matrix[1 0 0 1 100 200]"
        + "/Resources<</XObject<</Inner 60 0 R>>>>",
        "q 50 0 0 50 5 5 cm /Inner Do Q")
      + imageObj(60, "/Width 20/Height 30/ColorSpace/DeviceCMYK")));
    expect(r.images).toHaveLength(1);
    expect(r.images[0]?.placements).toEqual([
      {
        page: 1, x: 210, y: 410, widthPt: 100, heightPt: 100,
        matrix: [100, 0, 0, 100, 210, 410],
      },
      {
        page: 1, x: 105, y: 205, widthPt: 50, heightPt: 50,
        matrix: [50, 0, 0, 50, 105, 205],
      },
    ]);
  });

  test("form self recursion warns and inner image still placed", () => {
    const r = extractPdfText(makePdf(
      "/Fm1 Do",
      "/Resources<</XObject<</Fm1 61 0 R>>>>",
      streamObj(61, "/Type/XObject/Subtype/Form"
        + "/Resources<</XObject<</FmSelf 61 0 R/Inner 60 0 R>>>>",
        "/FmSelf Do q 10 0 0 10 1 2 cm /Inner Do Q")
      + imageObj(60, "/Width 20/Height 30/ColorSpace/DeviceRGB")));
    expect(r.images[0]?.placements).toEqual([{
      page: 1, x: 1, y: 2, widthPt: 10, heightPt: 10,
      matrix: [10, 0, 0, 10, 1, 2],
    }]);
    expect(r.warnings.some((w) => w.includes("递归引用自身"))).toBe(true);
  });

  test("inline image abbreviations, placement, data not text", () => {
    const r = extractPdfText(makePdf(
      "q 120 0 0 80 10 20 cm BI /W 2 /H 2 /BPC 8 /CS /RGB /F /Fl "
      + "ID abc (fake) Tj xyz EI Q BT (real) Tj ET"));
    expect(r.images).toEqual([{
      page: 1,
      width: 2,
      height: 2,
      bitsPerComponent: 8,
      colorSpace: "DeviceRGB",
      filters: ["FlateDecode"],
      encodedBytes: 17,
      inline: true,
      placements: [{
        page: 1, x: 10, y: 20, widthPt: 120, heightPt: 80,
        matrix: [120, 0, 0, 80, 10, 20],
      }],
    }]);
    expect(r.text).toBe("real");
  });

  test("inline full names and truncated EI warns", () => {
    const r = extractPdfText(makePdf(
      "BI /Width 4 /Height 4 /ColorSpace [/Indexed /DeviceRGB] "
      + "/Filter [/A85 /DCT] /ImageMask true ID abc"));
    expect(r.images[0]?.colorSpace).toBe("Indexed/DeviceRGB");
    expect(r.images[0]?.filters).toEqual(["ASCII85Decode", "DCTDecode"]);
    expect(r.images[0]?.imageMask).toBe(true);
    expect(r.images[0]?.encodedBytes).toBe(3);
    expect(r.warnings.some((w) => w.includes("内嵌图片 BI/EI 不完整")))
      .toBe(true);
  });

  test("unknown Do and bad cm warn, string contents not operators", () => {
    const r = extractPdfText(makePdf(
      "BT (/Im1 Do) Tj ET /Nope Do 1 2 cm /Im1 Do",
      RES, IMAGES));
    expect(r.images[0]?.placements).toEqual([{
      page: 1, x: 0, y: 0, widthPt: 1, heightPt: 1,
      matrix: [1, 0, 0, 1, 0, 0],
    }]);
    expect(r.warnings.some((w) => w.includes("Do /Nope 未在资源中定位")))
      .toBe(true);
    expect(r.warnings.some((w) => w.includes("cm 操作数不是 6 个")))
      .toBe(true);
  });

  test("inspect pdf shows inline and placement summary", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch229-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, makePdf(
      "q 200 0 0 100 50 60 cm /Im1 Do Q "
      + "BI /W 1 /H 1 /CS /G ID x EI",
      RES, IMAGES));
    const out = await inspectPdf(path);
    expect(out).toContain("- 图片：3 张（含内嵌图 1 张），绘制 2 处");
    expect(out).toContain(
      "绘制 1 处（首处第 1 页 x=50 y=60 200×100 pt）");
    expect(out).toContain("（内嵌图）");
  });
});
