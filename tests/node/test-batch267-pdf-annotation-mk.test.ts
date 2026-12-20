// 第 267 批守卫：PDF 批注外观特征 /MK（假 PDF）。
// 此前只读 Screen /MK /CA 标题；现列旋转/边框与背景色/
// 三态标题/标题位置/图标适配/三态图标，只列不应用不
// 渲染，图标流字节含 Tj 字样不冒充页面文本，未挂页
// 图标同样排除，形状不合明示不猜，inspect 展示。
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

function mkPdf(annots: string, extra = ""): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "", "BT (page text) Tj ET")
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R/Annots${annots}>>endobj\n`
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

const ICON = "/Type/XObject/Subtype/Form/BBox[0 0 10 10]";

describe("batch267 pdf annotation appearance characteristics", () => {
  test("full MK listed, icon streams not page text", () => {
    const r = extractPdfText(mkPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Widget/Rect[0 0 10 10]"
      + "/MK<</R 90/BC[1 0 0]/BG[0.9]/CA(Push)/RC(Hover)"
      + "/AC(Down)/TP 1/IF<</SW/B/S/P/A[0.5 0.5]/FB true>>"
      + "/I 20 0 R/RI 21 0 R/IX 22 0 R/Custom 7>>>>endobj\n"
      + streamObj(20, ICON, "BT (icon fake) Tj ET")
      + streamObj(21, ICON, "BT (roll fake) Tj ET")
      + streamObj(22, ICON, "BT (down fake) Tj ET")));
    expect(r.annotations).toEqual([{
      page: 1, subtype: "Widget", rect: [0, 0, 10, 10],
      appearanceCharacteristics: {
        rotation: 90, borderColor: [1, 0, 0], backgroundColor: [0.9],
        caption: "Push", rolloverCaption: "Hover", downCaption: "Down",
        textPosition: 1,
        iconFit: {
          scaleCondition: "B", scaleType: "P",
          leftover: [0.5, 0.5], fitBounds: true,
        },
        normalIcon: { objectNum: 20, encodedBytes: 20 },
        rolloverIcon: { objectNum: 21, encodedBytes: 20 },
        downIcon: { objectNum: 22, encodedBytes: 20 },
        customKeys: ["Custom"],
      },
    }]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("fake");
  });

  test("indirect MK, zero rotation/position and transparent colors kept", () => {
    const r = extractPdfText(mkPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Widget/Rect[0 0 10 10]"
      + "/MK 30 0 R>>endobj\n"
      + "30 0 obj<</R 0/BC[]/BG[]/TP 0>>endobj\n"));
    expect(r.annotations[0]?.appearanceCharacteristics).toEqual({
      rotation: 0, borderColor: [], backgroundColor: [], textPosition: 0,
    });
  });

  test("unknown icon-fit enum listed raw with warning, unknown IF key warned", () => {
    const r = extractPdfText(mkPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Widget/Rect[0 0 10 10]"
      + "/MK<</IF<</SW/Z/S/Q/Extra 1>>>>>>endobj\n"));
    expect(r.annotations[0]?.appearanceCharacteristics?.iconFit).toEqual({
      scaleCondition: "Z", scaleType: "Q",
    });
    expect(r.warnings.some((w) => w.includes("/SW 为未知值 /Z"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/S 为未知值 /Q"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("/IF 含未知键 /Extra"))).toBe(true);
  });

  test("bad shapes warned and defaulted", () => {
    const r = extractPdfText(mkPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Widget/Rect[0 0 10 10]"
      + "/MK<</R 45/BC[2 0]/BG/Red/TP 9"
      + "/IF<</SW 3/A[2 0]/FB yes>>/I 5>>>>endobj\n"));
    const chars = r.annotations[0]?.appearanceCharacteristics;
    expect(chars?.rotation).toBeUndefined();
    expect(chars?.borderColor).toBeUndefined();
    expect(chars?.backgroundColor).toBeUndefined();
    expect(chars?.textPosition).toBeUndefined();
    expect(chars?.iconFit).toBeUndefined();
    expect(chars?.normalIcon).toBeUndefined();
    for (const frag of ["/R 不是 0/90/180/270", "/BC 不是",
      "/BG 不是", "/TP 不是 0..6", "/SW 不是名字",
      "/A 不是两个 0..1 数", "/FB 不是布尔", "/I 不是流字典"]) {
      expect(r.warnings.some((w) => w.includes(frag))).toBe(true);
    }
  });

  test("missing icon object skipped, no-stream icon listed with warning", () => {
    const r = extractPdfText(mkPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Widget/Rect[0 0 10 10]"
      + "/MK<</I 99 0 R/RI 31 0 R>>>>endobj\n"
      + "31 0 obj<</Type/XObject/Subtype/Form/BBox[0 0 5 5]/Length 3>>endobj\n"));
    const chars = r.annotations[0]?.appearanceCharacteristics;
    expect(chars?.normalIcon).toBeUndefined();
    expect(chars?.rolloverIcon).toEqual({ objectNum: 31, encodedBytes: 3 });
    expect(r.warnings.some(
      (w) => w.includes("图标对象 99 不存在"))).toBe(true);
    expect(r.warnings.some(
      (w) => w.includes("图标对象 31 无流数据"))).toBe(true);
  });

  test("orphan widget icon stream excluded, annotation not listed", () => {
    const r = extractPdfText(mkPdf(
      "[]",
      "19 0 obj<</Type/Annot/Subtype/Widget/Rect[0 0 10 10]"
      + "/MK<</I 20 0 R>>>>endobj\n"
      + streamObj(20, ICON, "BT (orphan fake) Tj ET")));
    expect(r.annotations).toEqual([]);
    expect(r.text).toContain("page text");
    expect(r.text).not.toContain("orphan fake");
    expect(r.warnings.some(
      (w) => w.includes("未挂页批注外观流"))).toBe(true);
  });

  test("no MK defaults, non-dict MK warned", () => {
    const plain = extractPdfText(mkPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Text/Rect[0 0 10 10]>>endobj\n"));
    expect(plain.annotations[0]?.appearanceCharacteristics).toBeUndefined();
    const bad = extractPdfText(mkPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Widget/Rect[0 0 10 10]"
      + "/MK 5>>endobj\n"));
    expect(bad.annotations[0]?.appearanceCharacteristics).toBeUndefined();
    expect(bad.warnings.some(
      (w) => w.includes("/MK 不是字典"))).toBe(true);
  });

  test("inspect shows appearance characteristics", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-b267-"));
    const path = join(dir, "mk.pdf");
    writeFileSync(path, mkPdf(
      "[19 0 R]",
      "19 0 obj<</Type/Annot/Subtype/Widget/Rect[0 0 10 10]"
      + "/MK<</R 270/BC[0 0 1]/BG[1 1 1]/CA(Go)/RC(Hovering)"
      + "/TP 5/IF<</SW/A/S/A/FB false>>/I 20 0 R>>>>endobj\n"
      + streamObj(20, ICON, "BT (icon fake) Tj ET")));
    const out = await inspectPdf(path);
    expect(out).toContain("外观特征 旋转 270");
    expect(out).toContain("边框色 0/0/1");
    expect(out).toContain("背景色 1/1/1");
    expect(out).toContain("标题 Go");
    expect(out).toContain("悬停标题 Hovering");
    expect(out).toContain("标题位置 5");
    expect(out).toContain("图标适配 A/A");
    expect(out).toContain("贴合边框 否");
    expect(out).toContain("图标 20 字节（不导出）");
    expect(out).not.toContain("icon fake");
  });
});
