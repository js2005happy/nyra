// 第 237 批守卫：PDF 未挂页/无页树批注外观字体与图片
// （假 PDF，只读列明不导出）。孤儿批注、只在 AcroForm
// /Fields 里的 Widget、无页树时外观 Resources 字体/图片
// 带 annotation 标记、页属不明，外观 Do/BI 绘制位置
// 同样记（placement 页缺省）；挂页批注不重复扫，
// 未知 /AP 键不猜，同名同对象/同流同 Rect 去重。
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
  catalogExtra?: string;
  pagesExtra?: string;
  extraObjects?: string;
} = {}): Buffer {
  let body = "%PDF-1.7\n"
    + streamObj(50, "", "BT (page text) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${opts.catalogExtra ?? ""}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 50 0 R"
    + `${opts.pagesExtra ?? ""}>>endobj\n`;
  body += opts.extraObjects ?? "";
  body += "%%EOF\n";
  return Buffer.from(body, "latin1");
}

const IMG60 = streamObj(60,
  "/Type/XObject/Subtype/Image/Width 8/Height 4"
  + "/BitsPerComponent 8/ColorSpace/DeviceRGB/Filter/FlateDecode",
  "img (fake) Tj bytes");
const FONT63 = "63 0 obj<</Type/Font/Subtype/Type1"
  + "/BaseFont/ABCDEF+StampSans>>endobj\n";

function appearanceObj(
  num: number, content: string, resources?: string,
): string {
  return streamObj(num, "/Type/XObject/Subtype/Form/BBox[0 0 100 20]"
    + (resources
      ?? "/Resources<</XObject<</Im1 60 0 R>>/Font<</F1 63 0 R>>>>"),
    content);
}

function annotObj(num: number, ap: string, rect = "[100 200 200 220]"): string {
  return `${num} 0 obj<</Type/Annot/Subtype/Stamp/Rect${rect}`
    + `/AP<<${ap}>>>>endobj\n`;
}

describe("batch237 pdf orphan annotation appearance", () => {
  test("unattached annotation font/image/placement page unknown", () => {
    const r = extractPdfText(makePdf({
      extraObjects: IMG60 + FONT63
        + appearanceObj(61, "q 40 0 0 20 5 6 cm /Im1 Do Q")
        + annotObj(70, "/N 61 0 R"),
    }));
    expect(r.fonts).toHaveLength(1);
    expect(r.fonts[0]).toMatchObject({
      name: "F1", baseFont: "ABCDEF+StampSans", annotation: true,
    });
    expect(r.fonts[0]?.page).toBeUndefined();
    expect(r.images).toHaveLength(1);
    expect(r.images[0]).toMatchObject({ name: "Im1", annotation: true });
    expect(r.images[0]?.page).toBeUndefined();
    expect(r.images[0]?.placements).toEqual([{
      x: 105, y: 206, widthPt: 40, heightPt: 20,
      matrix: [40, 0, 0, 20, 105, 206],
    }]);
    expect(r.text).toBe("page text");
  });

  test("fields inline widget and referenced widget both read", () => {
    const r = extractPdfText(makePdf({
      catalogExtra: "/AcroForm<</Fields["
        + "<</Type/Annot/Subtype/Widget/Rect[10 20 110 40]"
        + "/AP<</N 61 0 R>>>> 71 0 R]>>",
      extraObjects: IMG60 + FONT63
        + appearanceObj(61, "q 40 0 0 20 0 0 cm /Im1 Do Q")
        + appearanceObj(62, "q 10 0 0 10 0 0 cm /Im2 Do Q",
          "/Resources<</XObject<</Im2 60 0 R>>/Font<</F2 63 0 R>>>>")
        + annotObj(71, "/N 62 0 R", "[300 400 400 420]"),
    }));
    expect(r.fonts.map((f) => [f.name, f.annotation, f.page]))
      .toEqual([["F1", true, undefined], ["F2", true, undefined]]);
    expect(r.images.map((im) => [im.name, im.annotation, im.page]))
      .toEqual([["Im1", true, undefined], ["Im2", true, undefined]]);
    expect(r.images[0]?.placements?.map((p) => [p.page, p.x, p.y]))
      .toEqual([[undefined, 10, 20]]);
    expect(r.images[1]?.placements?.map((p) => [p.page, p.x, p.y]))
      .toEqual([[undefined, 300, 400]]);
  });

  test("no page tree annotation appearance read, inline not duplicated", () => {
    const body = "%PDF-1.7\n"
      + streamObj(50, "", "BT (fallback text) Tj ET")
      + IMG60 + FONT63
      + appearanceObj(61,
        "q 30 0 0 10 1 2 cm BI /W 2 /H 1 /CS /RGB /BPC 8 "
        + "ID abcdef EI Q BT (stamp) Tj ET")
      + annotObj(70, "/N 61 0 R")
      + "%%EOF\n";
    const r = extractPdfText(Buffer.from(body, "latin1"));
    expect(r.fonts).toHaveLength(1);
    expect(r.fonts[0]).toMatchObject({ name: "F1", annotation: true });
    expect(r.fonts[0]?.page).toBeUndefined();
    const inline = r.images.filter((im) => im.inline);
    expect(inline).toHaveLength(1);
    expect(inline[0]?.annotation).toBe(true);
    expect(inline[0]?.placements?.map((p) => [p.page, p.x, p.y]))
      .toEqual([[undefined, 101, 202]]);
    const named = r.images.filter((im) => im.name === "Im1");
    expect(named).toHaveLength(1);
    expect(named[0]?.annotation).toBe(true);
    expect(r.text).toContain("fallback text");
    expect(r.text).not.toContain("stamp");
  });

  test("mounted annotation via indirect Annots not duplicated", () => {
    const r = extractPdfText(makePdf({
      pagesExtra: "/Annots 80 0 R",
      extraObjects: IMG60 + FONT63
        + appearanceObj(61, "q 40 0 0 20 0 0 cm /Im1 Do Q")
        + annotObj(70, "/N 61 0 R")
        + "80 0 obj[70 0 R]endobj\n",
    }));
    expect(r.fonts).toHaveLength(1);
    expect(r.fonts[0]).toMatchObject({ page: 1, annotation: true });
    expect(r.images).toHaveLength(1);
    expect(r.images[0]).toMatchObject({ page: 1, annotation: true });
    expect(r.images[0]?.placements).toHaveLength(1);
  });

  test("unknown AP key on unattached annotation not guessed", () => {
    const r = extractPdfText(makePdf({
      extraObjects: IMG60 + FONT63
        + appearanceObj(61, "/Im1 Do")
        + annotObj(70, "/X 61 0 R"),
    }));
    expect(r.fonts).toHaveLength(1);
    expect(r.fonts[0]?.annotation).toBeUndefined();
    expect(r.fonts[0]?.name).toBeUndefined();
    expect(r.images).toHaveLength(1);
    expect(r.images[0]?.annotation).toBeUndefined();
    expect(r.images[0]?.placements).toBeUndefined();
  });

  test("two unattached annots same stream dedupe, diff Rect two placements", () => {
    const r = extractPdfText(makePdf({
      extraObjects: IMG60 + FONT63
        + appearanceObj(61, "q 40 0 0 20 0 0 cm /Im1 Do Q")
        + annotObj(70, "/N 61 0 R/R 61 0 R")
        + annotObj(71, "/N 61 0 R")
        + annotObj(72, "/N 61 0 R", "[300 400 400 420]"),
    }));
    expect(r.fonts).toHaveLength(1);
    expect(r.images).toHaveLength(1);
    expect(r.images[0]?.placements?.map((p) => [p.x, p.y]))
      .toEqual([[100, 200], [300, 400]]);
  });

  test("bad Rect on unattached annotation warns, appearance coords", () => {
    const r = extractPdfText(makePdf({
      extraObjects: IMG60 + FONT63
        + appearanceObj(61, "q 40 0 0 20 5 6 cm /Im1 Do Q")
        + annotObj(70, "/N 61 0 R", "[/x 0 100 20]"),
    }));
    expect(r.images[0]?.placements?.map((p) => [p.page, p.x, p.y]))
      .toEqual([[undefined, 5, 6]]);
    expect(r.warnings.some((w) => w.includes(
      "未挂页批注 /Rect 形状不合"))).toBe(true);
  });

  test("inspect pdf shows orphan annotation appearance", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch237-"));
    const file = join(dir, "orphan-annot.pdf");
    writeFileSync(file, makePdf({
      extraObjects: IMG60 + FONT63
        + appearanceObj(61, "q 40 0 0 20 5 6 cm /Im1 Do Q")
        + annotObj(70, "/N 61 0 R"),
    }));
    const out = await inspectPdf(file);
    expect(out).toContain("批注外观 1 张");
    expect(out).toContain("批注外观（页属不明） /Im1 8×4");
    expect(out).toContain("绘制 1 处（首处x=105 y=206 40×20 pt）");
    expect(out).toContain("批注外观（页属不明） /F1 ABCDEF+StampSans");
  });
});
