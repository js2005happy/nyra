// 第 196 批守卫：pdfText 双栏阅读顺序重排（本地构造假 PDF）。
// 覆盖：行交错双栏按左栏再右栏重排、已是栏序不重排、单栏
// 不误判、每栏不足 3 行（表格状）不重排、栏间隔太小不重排、
// 位置未知不重排、栏内缩进散布仍可判定。不假装表格/三栏已通。
import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { extractPdfText } from "../../src/pdfText.ts";

function fakePdf(content: string): Buffer {
  const stream = deflateSync(Buffer.from(content, "latin1"));
  const head = Buffer.from(
    "%PDF-1.7\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    + "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    + "3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R>>endobj\n"
    + `4 0 obj<</Length ${stream.length}/Filter/FlateDecode>>stream\n`,
    "latin1",
  );
  const tail = Buffer.from("\nendstream endobj\n%%EOF\n", "latin1");
  return Buffer.concat([head, stream, tail]);
}

const at = (x: number, y: number, text: string): string =>
  `1 0 0 1 ${x} ${y} Tm (${text}) Tj `;

describe("batch196 pdf two-column reading order", () => {
  test("row-interleaved columns reorder left column then right", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf "
      + at(72, 720, "L1") + at(320, 720, "R1")
      + at(72, 700, "L2") + at(320, 700, "R2")
      + at(72, 680, "L3") + at(320, 680, "R3")
      + "ET",
    ));
    expect(r.text).toBe("L1\nL2\nL3\nR1\nR2\nR3");
    expect(r.layoutColumns).toBe(2);
    expect(r.layoutLineBreaks).toBe(5);
  });

  test("already column-major drawing stays untouched", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf "
      + at(72, 720, "L1") + at(72, 700, "L2") + at(72, 680, "L3")
      + at(320, 720, "R1") + at(320, 700, "R2") + at(320, 680, "R3")
      + "ET",
    ));
    expect(r.text).toBe("L1\nL2\nL3\nR1\nR2\nR3");
    expect(r.layoutColumns).toBe(0);
  });

  test("single column and small-gap layouts are not reordered", () => {
    const single = extractPdfText(fakePdf(
      "BT /F1 12 Tf "
      + at(72, 720, "A") + at(72, 700, "B") + at(72, 680, "C")
      + at(72, 660, "D") + at(72, 640, "E") + at(72, 620, "F")
      + "ET",
    ));
    expect(single.text).toBe("A\nB\nC\nD\nE\nF");
    expect(single.layoutColumns).toBe(0);
    const narrow = extractPdfText(fakePdf(
      "BT /F1 12 Tf "
      + at(72, 720, "L1") + at(110, 720, "R1")
      + at(72, 700, "L2") + at(110, 700, "R2")
      + at(72, 680, "L3") + at(110, 680, "R3")
      + "ET",
    ));
    expect(narrow.layoutColumns).toBe(0);
    expect(narrow.text).toContain("L1 R1");
  });

  test("two rows per side (table-like) is not enough evidence", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf "
      + at(72, 720, "Name") + at(320, 720, "Value")
      + at(72, 700, "Size") + at(320, 700, "Big")
      + "ET",
    ));
    expect(r.layoutColumns).toBe(0);
    expect(r.text).toBe("Name Value\nSize Big");
  });

  test("unknown positions never reorder", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf 14 TL (A) Tj T* (B) Tj T* (C) Tj T* (D) Tj T* (E) Tj T* (F) Tj ET",
    ));
    expect(r.text).toBe("A\nB\nC\nD\nE\nF");
    expect(r.layoutColumns).toBe(0);
  });

  test("indent spread inside a column still detects columns", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf "
      + at(72, 720, "L1") + at(320, 720, "R1")
      + at(90, 700, "L2 indented") + at(338, 700, "R2 indented")
      + at(72, 680, "L3") + at(320, 680, "R3")
      + at(72, 660, "L4") + at(320, 660, "R4")
      + "ET",
    ));
    expect(r.text).toBe("L1\nL2 indented\nL3\nL4\nR1\nR2 indented\nR3\nR4");
    expect(r.layoutColumns).toBe(2);
  });
});
