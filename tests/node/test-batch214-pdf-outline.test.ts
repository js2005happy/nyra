// 第 214 批守卫：PDF 书签大纲提取（假 PDF）。
// Catalog→/Outlines→/First，/Next 同级、/First 子级；目标页
// 只认 Dest/GoTo 数组页引用按页序换算，命名目标不猜页号。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractPdfText } from "../../src/pdfText.ts";
import { inspectPdf } from "../../src/inspectCli.ts";

function streamObj(num: number, content: string): string {
  return `${num} 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n`;
}

/** 两页 + 大纲对象（extra 注入，catalog 带 /Outlines 10 0 R）。 */
function outlinePdf(extra: string, outlines = true): Buffer {
  return Buffer.from(
    "%PDF-1.7\n"
    + streamObj(5, "BT (page one) Tj ET")
    + streamObj(6, "BT (page two) Tj ET")
    + `1 0 obj<</Type/Catalog/Pages 2 0 R${outlines ? "/Outlines 10 0 R" : ""}>>endobj\n`
    + "2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 5 0 R>>endobj\n"
    + "4 0 obj<</Type/Page/Parent 2 0 R/Contents 6 0 R>>endobj\n"
    + extra
    + "%%EOF\n",
    "latin1",
  );
}

const NESTED =
  "10 0 obj<</Type/Outlines/First 11 0 R/Last 12 0 R/Count 3>>endobj\n"
  + "11 0 obj<</Title (Chapter 1)/Parent 10 0 R/Next 12 0 R/First 13 0 R/Last 13 0 R/Count -1/Dest[3 0 R/XYZ null null null]>>endobj\n"
  + "13 0 obj<</Title (Section 1.1)/Parent 11 0 R/A<</S/GoTo/D[4 0 R/Fit]>>>>endobj\n"
  + "12 0 obj<</Title <FEFF004300680061007000740065007200200032>/Parent 10 0 R/Dest /chap2>>endobj\n";

describe("batch214 pdf outline", () => {
  test("nested outline with depth, collapsed flag and dest pages", () => {
    const r = extractPdfText(outlinePdf(NESTED));
    expect(r.outline).toEqual([
      { title: "Chapter 1", depth: 0, objectNum: 11, page: 1,
        count: -1, collapsed: true, destView: "XYZ",
        destParameters: [null, null, null] },
      { title: "Section 1.1", depth: 1, objectNum: 13, page: 2,
        actionType: "GoTo", destView: "Fit", destParameters: [] },
      { title: "Chapter 2", depth: 0, objectNum: 12, destName: "chap2" },
    ]);
  });

  test("named dest does not guess a page number", () => {
    const r = extractPdfText(outlinePdf(NESTED));
    expect(r.outline[2]?.page).toBeUndefined();
  });

  test("no outlines yields empty outline, text unaffected", () => {
    const r = extractPdfText(outlinePdf("", false));
    expect(r.outline).toEqual([]);
    expect(r.text).toContain("page one");
  });

  test("cycle in Next chain is cut with a warning", () => {
    const r = extractPdfText(outlinePdf(
      "10 0 obj<</Type/Outlines/First 11 0 R>>endobj\n"
      + "11 0 obj<</Title (Loop)/Next 11 0 R/Dest[3 0 R/Fit]>>endobj\n",
    ));
    expect(r.outline).toEqual([{ title: "Loop", depth: 0, objectNum: 11, page: 1, destView: "Fit", destParameters: [] }]);
    expect(r.warnings.some((w) => w.includes("大纲条目 11 重复"))).toBe(true);
  });

  test("missing outline root and missing entry are explicit", () => {
    const noRoot = extractPdfText(outlinePdf(""));
    expect(noRoot.outline).toEqual([]);
    expect(noRoot.warnings.some((w) => w.includes("大纲根对象 10 不存在"))).toBe(true);
    const noEntry = extractPdfText(outlinePdf(
      "10 0 obj<</Type/Outlines/First 99 0 R>>endobj\n",
    ));
    expect(noEntry.outline).toEqual([]);
    expect(noEntry.warnings.some((w) => w.includes("大纲条目对象 99 不存在"))).toBe(true);
  });

  test("indirect title string object is read", () => {
    const r = extractPdfText(outlinePdf(
      "10 0 obj<</Type/Outlines/First 11 0 R>>endobj\n"
      + "11 0 obj<</Title 14 0 R/Dest[4 0 R/Fit]>>endobj\n"
      + "14 0 obj(Indirect Title)endobj\n",
    ));
    expect(r.outline).toEqual([{ title: "Indirect Title", depth: 0, objectNum: 11, page: 2, destView: "Fit", destParameters: [] }]);
  });

  test("inspect pdf shows outline section with pages", async () => {
    const d = mkdtempSync(join(tmpdir(), "nyra-outline-"));
    const p = join(d, "book.pdf");
    writeFileSync(p, outlinePdf(NESTED));
    const out = await inspectPdf(p);
    expect(out).toContain("大纲：3 条");
    expect(out).toContain("## 大纲");
    expect(out).toContain("- Chapter 1（第 1 页）（折叠）");
    expect(out).toContain("  - Section 1.1（第 2 页）");
  });
});
