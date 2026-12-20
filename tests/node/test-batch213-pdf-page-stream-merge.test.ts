// 第 213 批守卫：同页多内容流合并抽取（假 PDF）。
// /Contents 数组是一条逻辑流：分栏片段拆在两条流里也要能
// 重建；无页树/未引用流仍逐流，不冒充合并。
import { describe, expect, test } from "bun:test";
import { extractPdfText } from "../../src/pdfText.ts";

function streamObj(num: number, content: string): string {
  return `${num} 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n`;
}
const at = (x: number, y: number, t: string): string => `1 0 0 1 ${x} ${y} Tm (${t}) Tj `;
function pagePdf(streams: string[], extra = ""): Buffer {
  const refs = streams.map((_, i) => `${4 + i} 0 R`).join(" ");
  return Buffer.from(
    "%PDF-1.7\n"
    + streams.map((c, i) => streamObj(4 + i, c)).join("")
    + extra
    + "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + `3 0 obj<</Type/Page/Parent 2 0 R/Contents[${refs}]>>endobj\n%%EOF\n`,
    "latin1",
  );
}

describe("batch213 pdf same-page stream merge", () => {
  test("column fragments split across streams reorder as one page", () => {
    const r = extractPdfText(pagePdf([
      "BT /F1 12 Tf " + at(72, 720, "L1") + at(320, 720, "R1") + at(72, 700, "L2"),
      at(320, 700, "R2") + at(72, 680, "L3") + at(320, 680, "R3") + "ET",
    ]));
    expect(r.text).toBe("L1\nL2\nL3\nR1\nR2\nR3");
    expect(r.layoutColumns).toBe(2);
    expect(r.mergedPageContentStreams).toBe(1);
    expect(r.streams).toHaveLength(1);
    expect(r.pageOrderedStreams).toBe(2);
  });

  test("graphics state carries across the stream boundary", () => {
    const r = extractPdfText(pagePdf([
      "BT /F1 12 Tf 1 0 0 1 72 720 Tm (alpha) Tj",
      "0 -20 Td (beta) Tj ET",
    ]));
    expect(r.text).toBe("alpha\nbeta");
    expect(r.mergedPageContentStreams).toBe(1);
  });

  test("single-stream page reports no merge", () => {
    const r = extractPdfText(pagePdf(["BT (only) Tj ET"]));
    expect(r.text).toBe("only");
    expect(r.mergedPageContentStreams).toBe(0);
    expect(r.streams).toHaveLength(1);
  });

  test("unreferenced stream stays separate after merged page", () => {
    const r = extractPdfText(pagePdf(
      ["BT (part A) Tj ET", "BT (part B) Tj ET"],
      streamObj(9, "BT (orphan) Tj ET"),
    ));
    expect(r.mergedPageContentStreams).toBe(1);
    expect(r.streams.map((s) => s.text)).toEqual(["part A\npart B", "orphan"]);
  });

  test("no page tree keeps streams separate", () => {
    const r = extractPdfText(Buffer.from(
      "%PDF-1.7\n" + streamObj(4, "BT (alpha) Tj ET") + streamObj(5, "BT (beta) Tj ET") + "%%EOF\n",
      "latin1",
    ));
    expect(r.mergedPageContentStreams).toBe(0);
    expect(r.streams.map((s) => s.text)).toEqual(["alpha", "beta"]);
  });

  test("three streams on one page merge in reference order", () => {
    const r = extractPdfText(pagePdf([
      "BT (one) Tj ET", "BT (two) Tj ET", "BT (three) Tj ET",
    ]));
    expect(r.text).toBe("one\ntwo\nthree");
    expect(r.mergedPageContentStreams).toBe(1);
    expect(r.pageOrderedStreams).toBe(3);
  });
});
