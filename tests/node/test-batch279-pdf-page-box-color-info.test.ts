// 第 279 批守卫：页级 /BoxColorInfo 框线信息（假 PDF）。
// CropBox/BleedBox/TrimBox/ArtBox 各框列颜色/线宽/样式/
// 虚线，只列不绘制，形状不合明示，inspect 展示。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string): string {
  return `${num} 0 obj<</Length ${content.length}>>stream\n`
    + `${content}\nendstream endobj\n`;
}

function makePdf(opts: {
  pageExtra?: string;
  page2Extra?: string;
  extraObjects?: string;
} = {}): Buffer {
  const twoPages = opts.page2Extra !== undefined;
  let body = "%PDF-1.7\n"
    + streamObj(50, "BT (page text) Tj ET")
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + `2 0 obj<</Type/Pages/Kids[3 0 R${twoPages ? " 4 0 R" : ""}]`
    + `/Count ${twoPages ? 2 : 1}>>endobj\n`
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R`
    + `${opts.pageExtra ?? ""}>>endobj\n`;
  if (twoPages) {
    body += `4 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R`
      + `${opts.page2Extra}>>endobj\n`;
  }
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

describe("batch279 pdf page box color info", () => {
  test("all fields listed per box in fixed box order", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/BoxColorInfo<</TrimBox<</C[0 0.5 1]/W 2/S/D"
        + "/D[3 2]>>/CropBox<</C[1 0 0]/W 0.5/S/S>>>>",
    }));
    expect(r.pageExtras).toEqual([{
      page: 1,
      boxColorInfo: [
        { box: "CropBox", color: [1, 0, 0], width: 0.5, style: "S" },
        {
          box: "TrimBox", color: [0, 0.5, 1], width: 2,
          style: "D", dash: [3, 2],
        },
      ],
    }]);
  });

  test("indirect BoxColorInfo and box dicts resolved, page 2 only", () => {
    const r = extractPdfText(makePdf({
      page2Extra: "/BoxColorInfo 20 0 R",
      extraObjects: "20 0 obj<</ArtBox 21 0 R>>endobj\n"
        + "21 0 obj<</C[0 1 0]/W 1>>endobj\n",
    }));
    expect(r.pageExtras).toEqual([{
      page: 2,
      boxColorInfo: [{ box: "ArtBox", color: [0, 1, 0], width: 1 }],
    }]);
  });

  test("unknown style listed as-is with warning", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/BoxColorInfo<</BleedBox<</S/X>>>>",
    }));
    expect(r.pageExtras[0]?.boxColorInfo)
      .toEqual([{ box: "BleedBox", style: "X" }]);
    expect(r.warnings.some((w) => w.includes(
      "第 1 页 /BoxColorInfo /BleedBox /S 值 /X 不是已知样式")))
      .toBe(true);
  });

  test("bad color omitted with warning, other fields kept", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/BoxColorInfo<</CropBox<</C[1 2]/W 1>>"
        + "/TrimBox<</C[0 0 9]>>>>",
    }));
    expect(r.pageExtras[0]?.boxColorInfo).toEqual([
      { box: "CropBox", width: 1 },
      { box: "TrimBox" },
    ]);
    expect(r.warnings.filter((w) =>
      w.includes("/C 不是三个 0..1 数")).length).toBe(2);
  });

  test("bad width and dash omitted with warnings", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/BoxColorInfo<</CropBox<</W -1/D[3 -2]/S 7>>>>",
    }));
    expect(r.pageExtras[0]?.boxColorInfo)
      .toEqual([{ box: "CropBox" }]);
    expect(r.warnings.some((w) =>
      w.includes("/W 不是非负数"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/D 不是非负数数组"))).toBe(true);
    expect(r.warnings.some((w) =>
      w.includes("/S 不是名字"))).toBe(true);
  });

  test("unknown top and inner keys go to custom", () => {
    const r = extractPdfText(makePdf({
      pageExtra: "/BoxColorInfo<</CropBox<</W 1/VendorNote(hi)>>"
        + "/MediaBox<</W 9>>/VendorTop 5>>",
    }));
    expect(r.pageExtras[0]?.boxColorInfo).toEqual([
      { box: "CropBox", width: 1, custom: { VendorNote: "hi" } },
    ]);
    expect(r.pageExtras[0]?.boxColorInfoCustom)
      .toEqual({ VendorTop: "5" });
  });

  test("missing or non-dict BoxColorInfo warned, bare page empty", () => {
    const gone = extractPdfText(makePdf({
      pageExtra: "/BoxColorInfo 98 0 R",
    }));
    expect(gone.pageExtras).toEqual([{ page: 1 }]);
    expect(gone.warnings.some((w) => w.includes(
      "第 1 页 /BoxColorInfo 不是字典或引用缺失"))).toBe(true);
    const badBox = extractPdfText(makePdf({
      pageExtra: "/BoxColorInfo<</CropBox 98 0 R>>",
    }));
    expect(badBox.pageExtras[0]?.boxColorInfo).toEqual([]);
    expect(badBox.warnings.some((w) => w.includes(
      "/BoxColorInfo /CropBox 不是字典或引用缺失"))).toBe(true);
    expect(extractPdfText(makePdf()).pageExtras).toEqual([]);
  });

  test("inspect shows box color info", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch279-"));
    const file = join(dir, "box-color.pdf");
    writeFileSync(file, makePdf({
      pageExtra: "/BoxColorInfo<</CropBox<</C[1 0 0]/W 2/S/D"
        + "/D[3 2]>>>>",
    }));
    const out = await inspectPdf(file);
    expect(out).toContain(
      "- 第 1 页其余页键 框线 CropBox 颜色 1,0,0 宽 2 样式 D"
      + " 虚线 3,2（只列不应用）");
  });
});
