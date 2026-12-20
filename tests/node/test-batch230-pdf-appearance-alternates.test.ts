// 第 230 批守卫：PDF 批注外观与图片备选图（假 PDF）。
// /AP 外观 N/R/D 与状态子字典逐状态列、/AS 当前状态，
// 外观流文字不冒充页面正文；/Alternates 备选图并入
// 主图条目、不单列为孤儿图。形状不合明示不猜。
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

function makePdf(pageExtra: string, extraObjects: string): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(50, "", "BT (page body) Tj ET")
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R${pageExtra}>>endobj\n`
    + extraObjects
    + "%%EOF\n",
    "latin1",
  );
}

const AP_STREAM = streamObj(
  70, "/Type/XObject/Subtype/Form/BBox[0 0 100 20]/Matrix[1 0 0 1 5 6]",
  "BT (appearance words) Tj ET");

describe("batch230 pdf annotation appearance and image alternates", () => {
  test("normal appearance stream listed, its text is not page body", () => {
    const r = extractPdfText(makePdf("/Annots[11 0 R]",
      "11 0 obj<</Type/Annot/Subtype/Stamp/Contents(approved)"
      + "/Rect[0 0 100 20]/AP<</N 70 0 R>>>>endobj\n"
      + AP_STREAM));
    expect(r.annotations).toEqual([{
      page: 1,
      subtype: "Stamp",
      contents: "approved",
      rect: [0, 0, 100, 20],
      appearance: [{
        kind: "normal",
        objectNum: 70,
        bbox: [0, 0, 100, 20],
        matrix: [1, 0, 0, 1, 5, 6],
        encodedBytes: "BT (appearance words) Tj ET".length,
      }],
    }]);
    expect(r.text).toBe("page body");
  });

  test("state subdictionary, rollover/down and current state", () => {
    const r = extractPdfText(makePdf("/Annots[11 0 R]",
      "11 0 obj<</Type/Annot/Subtype/Widget/AS/On"
      + "/AP<</N<</On 70 0 R/Off 71 0 R>>/R 72 0 R/D 73 0 R>>>>endobj\n"
      + streamObj(70, "/Type/XObject/Subtype/Form/BBox[0 0 10 10]", "on")
      + streamObj(71, "/Type/XObject/Subtype/Form/BBox[0 0 10 10]", "off!")
      + streamObj(72, "/Type/XObject/Subtype/Form/BBox[0 0 10 10]", "roll")
      + streamObj(73, "/Type/XObject/Subtype/Form/BBox[0 0 10 10]", "down")));
    expect(r.annotations[0]?.appearanceState).toBe("On");
    expect(r.annotations[0]?.appearance).toEqual([
      { kind: "normal", state: "On", objectNum: 70, bbox: [0, 0, 10, 10], encodedBytes: 2 },
      { kind: "normal", state: "Off", objectNum: 71, bbox: [0, 0, 10, 10], encodedBytes: 4 },
      { kind: "rollover", objectNum: 72, bbox: [0, 0, 10, 10], encodedBytes: 4 },
      { kind: "down", objectNum: 73, bbox: [0, 0, 10, 10], encodedBytes: 4 },
    ]);
  });

  test("bad appearance shapes warn and are not guessed", () => {
    const r = extractPdfText(makePdf("/Annots[11 0 R 12 0 R 13 0 R]",
      "11 0 obj<</Subtype/Text/AP 99 0 R>>endobj\n"
      + "12 0 obj<</Subtype/Text/AP<</N 98 0 R/X 70 0 R>>>>endobj\n"
      + "13 0 obj<</Subtype/Text/AP<</N<<>>>>>>endobj\n"
      + AP_STREAM));
    expect(r.annotations.map((a) => a.appearance)).toEqual([
      undefined, undefined, undefined,
    ]);
    expect(r.warnings.some((w) => w.includes("/AP 不是字典"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("外观对象 98 不存在"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/AP 含未知键 /X"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("外观状态子字典为空"))).toBe(true);
  });

  test("alternates merge into main image, not listed as orphans", () => {
    const r = extractPdfText(makePdf(
      "/Resources<</XObject<</Im1 60 0 R>>>>",
      streamObj(60, "/Type/XObject/Subtype/Image/Width 800/Height 600"
        + "/ColorSpace/DeviceRGB/Alternates["
        + "<</Image 61 0 R/DefaultForPrinting true/OC<</Name(print layer)>>>>"
        + "<</Image 62 0 R>>]",
        "screenbytes")
      + streamObj(61, "/Type/XObject/Subtype/Image/Width 2400/Height 1800"
        + "/BitsPerComponent 8/ColorSpace/DeviceCMYK/Filter/DCTDecode",
        "printbytes!")
      + streamObj(62, "/Type/XObject/Subtype/Image/Width 100/Height 75"
        + "/ColorSpace[/Indexed/DeviceRGB]", "thumb")));
    expect(r.images).toHaveLength(1);
    expect(r.images[0]?.alternates).toEqual([
      {
        objectNum: 61,
        width: 2400,
        height: 1800,
        bitsPerComponent: 8,
        colorSpace: "DeviceCMYK",
        filters: ["DCTDecode"],
        encodedBytes: "printbytes!".length,
        defaultForPrinting: true,
        layer: "print layer",
      },
      {
        objectNum: 62,
        width: 100,
        height: 75,
        colorSpace: "Indexed/DeviceRGB",
        encodedBytes: 5,
      },
    ]);
    expect(r.warnings.some((w) => w.includes("孤儿"))).toBe(false);
    expect(r.text).toBe("page body");
  });

  test("bad alternates shapes warn and are skipped", () => {
    const r = extractPdfText(makePdf(
      "/Resources<</XObject<</Im1 60 0 R/Im2 63 0 R>>>>",
      streamObj(60, "/Type/XObject/Subtype/Image/Width 10/Height 10"
        + "/Alternates[<</Image 99 0 R>><</DefaultForPrinting true>> 5]",
        "main")
      + streamObj(63, "/Type/XObject/Subtype/Image/Width 10/Height 10"
        + "/Alternates 64 0 R", "main2")
      + "64 0 obj<</NotAnArray true>>endobj\n"));
    expect(r.images.map((im) => im.alternates)).toEqual([undefined, undefined]);
    expect(r.warnings.filter((w) => w.includes("备选图 /Image 对象不存在")))
      .toHaveLength(2);
    expect(r.warnings.some((w) => w.includes("备选图条目不是字典"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/Alternates 不是数组"))).toBe(true);
  });

  test("no appearance or alternates stays undefined without warnings", () => {
    const r = extractPdfText(makePdf(
      "/Annots[11 0 R]/Resources<</XObject<</Im1 60 0 R>>>>",
      "11 0 obj<</Subtype/Text/Contents(plain)>>endobj\n"
      + streamObj(60, "/Type/XObject/Subtype/Image/Width 10/Height 10", "img")));
    expect(r.annotations[0]?.appearance).toBeUndefined();
    expect(r.annotations[0]?.appearanceState).toBeUndefined();
    expect(r.images[0]?.alternates).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("外观") || w.includes("备选图")))
      .toBe(false);
  });

  test("inspect pdf shows appearance and alternates summary", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch230-"));
    const path = join(dir, "doc.pdf");
    writeFileSync(path, makePdf(
      "/Annots[11 0 R]/Resources<</XObject<</Im1 60 0 R>>>>",
      "11 0 obj<</Subtype/Widget/AS/On/AP<</N<</On 70 0 R/Off 71 0 R>>>>>>endobj\n"
      + streamObj(70, "/Type/XObject/Subtype/Form/BBox[0 0 10 10]", "on")
      + streamObj(71, "/Type/XObject/Subtype/Form/BBox[0 0 10 10]", "off")
      + streamObj(60, "/Type/XObject/Subtype/Image/Width 800/Height 600"
        + "/Alternates[<</Image 61 0 R/DefaultForPrinting true>>]", "screen")
      + streamObj(61, "/Type/XObject/Subtype/Image/Width 2400/Height 1800",
        "print")));
    const out = await inspectPdf(path);
    expect(out).toContain("- 批注：1 条（带外观 1 条）");
    expect(out).toContain("外观 normal/On、normal/Off（当前状态 On）");
    expect(out).toContain("备选图 1 张");
    expect(out).toContain("备选图 1 张（含打印默认）");
  });
});
