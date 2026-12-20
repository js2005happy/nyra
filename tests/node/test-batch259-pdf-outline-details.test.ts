// 第 259 批守卫：PDF 大纲条目细节与目标视图（假 PDF）。
// Count/颜色/样式/结构元素/动作类型/目标名/视图参数只列
// 不应用不执行，坏形状明示不猜，非 GoTo 动作不误算本地页。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string): string {
  return `${num} 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n`;
}

function outlinePdf(extra: string, catalogExtra = ""): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "BT (page one) Tj ET")
    + streamObj(6, "BT (page two) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R/Outlines 10 0 R${catalogExtra}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R>>endobj\n"
    + "4 0 obj<</Type/Page/Parent 2 0 R/Contents 6 0 R>>endobj\n"
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

describe("batch259 pdf outline details", () => {
  test("count color style structure element and XYZ view listed", () => {
    const r = extractPdfText(outlinePdf(
      "10 0 obj<</Type/Outlines/First 11 0 R/Count 1>>endobj\n"
      + "11 0 obj<</Title (Chapter)/Count -2/C[1 0.5 0]/F 3/SE 30 0 R"
      + "/Dest[4 0 R/XYZ 72 700 1.5]>>endobj\n"
      + "30 0 obj<</Type/StructElem/S/H1>>endobj\n"));
    expect(r.outline[0]).toEqual({
      title: "Chapter", depth: 0, objectNum: 11, page: 2,
      count: -2, collapsed: true, color: [1, 0.5, 0],
      style: ["italic", "bold"], structureElement: 30,
      destView: "XYZ", destParameters: [72, 700, 1.5],
    });
  });

  test("named dest keeps name and view, unresolved keeps only name", () => {
    const r = extractPdfText(outlinePdf(
      "10 0 obj<</Type/Outlines/First 11 0 R>>endobj\n"
      + "11 0 obj<</Title (Known)/Next 12 0 R/Dest (chap)>>endobj\n"
      + "12 0 obj<</Title (Missing)/Dest /missing>>endobj\n",
      "/Names<</Dests<</Names[(chap)[4 0 R/FitH 700]]>>>>"));
    expect(r.outline[0]).toMatchObject({
      page: 2, destName: "chap", destView: "FitH",
      destParameters: [700],
    });
    expect(r.outline[1]?.destName).toBe("missing");
    expect(r.outline[1]?.page).toBeUndefined();
    expect(r.outline[1]?.destView).toBeUndefined();
  });

  test("GoTo view listed, remote and URI actions do not guess local page", () => {
    const r = extractPdfText(outlinePdf(
      "10 0 obj<</Type/Outlines/First 11 0 R>>endobj\n"
      + "11 0 obj<</Title (Local)/Next 12 0 R"
      + "/A<</S/GoTo/D[3 0 R/FitR 0 0 200 300]>>>>endobj\n"
      + "12 0 obj<</Title (Remote)/Next 13 0 R"
      + "/A<</S/GoToR/F(other.pdf)/D[3 0 R/Fit]>>>>endobj\n"
      + "13 0 obj<</Title (Web)/A<</S/URI/URI(https://example.com)>>>>endobj\n"));
    expect(r.outline[0]).toMatchObject({
      page: 1, actionType: "GoTo", destView: "FitR",
      destParameters: [0, 0, 200, 300],
    });
    expect(r.outline[1]?.actionType).toBe("GoToR");
    expect(r.outline[1]?.page).toBeUndefined();
    expect(r.outline[1]?.destView).toBeUndefined();
    expect(r.outline[2]?.actionType).toBe("URI");
    expect(r.outline[2]?.page).toBeUndefined();
  });

  test("Dest wins over action and both are explicit", () => {
    const r = extractPdfText(outlinePdf(
      "10 0 obj<</Type/Outlines/First 11 0 R>>endobj\n"
      + "11 0 obj<</Title (Both)/Dest[3 0 R/FitB]"
      + "/A<</S/URI/URI(https://example.com)>>>>endobj\n"));
    expect(r.outline[0]).toMatchObject({
      page: 1, actionType: "URI", destView: "FitB",
      destParameters: [],
    });
    expect(r.warnings.join(" ")).toContain("同时有 /Dest 与 /A");
  });

  test("bad detail shapes warned and omitted", () => {
    const r = extractPdfText(outlinePdf(
      "10 0 obj<</Type/Outlines/First 11 0 R>>endobj\n"
      + "11 0 obj<</Title (Bad)/Count 1.5/C[1 0]/F -1/SE 9/A 42"
      + "/Dest[3 0 R/XYZ 10 null]>>endobj\n"));
    const e = r.outline[0];
    expect(e?.page).toBe(1);
    expect(e?.count).toBeUndefined();
    expect(e?.collapsed).toBeUndefined();
    expect(e?.color).toBeUndefined();
    expect(e?.style).toBeUndefined();
    expect(e?.structureElement).toBeUndefined();
    expect(e?.actionType).toBeUndefined();
    expect(e?.destView).toBe("XYZ");
    expect(e?.destParameters).toBeUndefined();
    const w = r.warnings.join(" ");
    expect(w).toContain("/Count 不是整数");
    expect(w).toContain("/C 不是三个 0..1 数");
    expect(w).toContain("/F 不是非负整数");
    expect(w).toContain("/SE 不是引用");
    expect(w).toContain("/A 不是字典");
    expect(w).toContain("目标 /XYZ 参数不是 3 个");
  });

  test("unknown view and style bits preserved, explicit zero style empty", () => {
    const r = extractPdfText(outlinePdf(
      "10 0 obj<</Type/Outlines/First 11 0 R>>endobj\n"
      + "11 0 obj<</Title (Custom)/Next 12 0 R/F 7"
      + "/Dest[4 0 R/Custom 1 2]>>endobj\n"
      + "12 0 obj<</Title (Plain)/F 0/Dest[3 0 R/Fit]>>endobj\n"));
    expect(r.outline[0]?.style).toEqual(["italic", "bold"]);
    expect(r.outline[0]?.styleUnknownBits).toBe(4);
    expect(r.outline[0]?.destView).toBe("Custom");
    expect(r.outline[0]?.destParameters).toBeUndefined();
    expect(r.warnings.join(" ")).toContain("目标视图 /Custom 未识别");
    expect(r.outline[1]?.style).toEqual([]);
  });

  test("indirect detail values and destination array are read", () => {
    const r = extractPdfText(outlinePdf(
      "10 0 obj<</Type/Outlines/First 11 0 R>>endobj\n"
      + "11 0 obj<</Title (Indirect)/Count 20 0 R/C 21 0 R/F 22 0 R"
      + "/Dest 23 0 R>>endobj\n"
      + "20 0 obj 2 endobj\n"
      + "21 0 obj[0 0.25 1]endobj\n"
      + "22 0 obj 2 endobj\n"
      + "23 0 obj[4 0 R/FitV null]endobj\n"));
    expect(r.outline[0]).toMatchObject({
      page: 2, count: 2, color: [0, 0.25, 1], style: ["bold"],
      destView: "FitV", destParameters: [null],
    });
    expect(r.outline[0]?.collapsed).toBeUndefined();
  });

  test("inspect shows outline details and destination view", async () => {
    const d = mkdtempSync(join(tmpdir(), "nyra-outline-details-"));
    const p = join(d, "book.pdf");
    writeFileSync(p, outlinePdf(
      "10 0 obj<</Type/Outlines/First 11 0 R>>endobj\n"
      + "11 0 obj<</Title (Chapter)/Count -1/C[1 0.5 0]/F 3/SE 30 0 R"
      + "/Dest[4 0 R/XYZ 72 700 1.5]>>endobj\n"
      + "30 0 obj<</Type/StructElem/S/H1>>endobj\n"));
    const out = await inspectPdf(p);
    expect(out).toContain("Count -1");
    expect(out).toContain("颜色 1/0.5/0");
    expect(out).toContain("样式 italic、bold");
    expect(out).toContain("视图 XYZ 72/700/1.5");
    expect(out).toContain("结构元素 #30");
  });
});
