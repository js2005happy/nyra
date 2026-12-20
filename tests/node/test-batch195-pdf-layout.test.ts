// 第 195 批守卫：pdfText 文本版面行重建（本地构造假 PDF）。
// 覆盖：Tm 逐行绝对定位判换行、同 y 大间隔判空格/小间隔粘连、
// Td 纵移换行横移空格、T* 连续折叠、'/" 换行在文本之前、
// BT 文本块分隔与 Tm 同 y 改判、移动在首段前/末段后不产生
// 首尾空行。不假装表格/分栏/阅读顺序已通。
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

describe("batch195 pdf layout line reconstruction", () => {
  test("Tm absolute positioning per line breaks lines", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf 1 0 0 1 72 720 Tm (Line one) Tj "
      + "1 0 0 1 72 700 Tm (Line two) Tj "
      + "1 0 0 1 72 680 Tm (Line three) Tj ET",
    ));
    expect(r.text).toBe("Line one\nLine two\nLine three");
    expect(r.layoutLineBreaks).toBe(2);
  });

  test("Tm same y: wide gap is space, narrow fragment stays glued", () => {
    const cols = extractPdfText(fakePdf(
      "BT /F1 12 Tf 1 0 0 1 72 720 Tm (Name) Tj 1 0 0 1 300 720 Tm (Value) Tj ET",
    ));
    expect(cols.text).toBe("Name Value");
    expect(cols.layoutLineBreaks).toBe(0);
    const frag = extractPdfText(fakePdf(
      "BT /F1 12 Tf 1 0 0 1 72 720 Tm (Hel) Tj 1 0 0 1 95 720 Tm (lo) Tj ET",
    ));
    expect(frag.text).toBe("Hello");
  });

  test("Td vertical breaks, horizontal gap spaces, small shift glues", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf 72 720 Td (A) Tj 0 -14 Td (B) Tj 60 0 Td (C) Tj 5 0 Td (D) Tj ET",
    ));
    expect(r.text).toBe("A\nB CD");
    expect(r.layoutLineBreaks).toBe(1);
  });

  test("T* breaks and consecutive moves collapse to one break", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf 14 TL (A) Tj T* (B) Tj T* T* (C) Tj ET",
    ));
    expect(r.text).toBe("A\nB\nC");
    expect(r.layoutLineBreaks).toBe(2);
  });

  test("quote operators break before the shown text", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf (A) Tj (B) ' 1 2 (C) \" ET",
    ));
    expect(r.text).toBe("A\nB\nC");
    expect(r.layoutLineBreaks).toBe(2);
    const only = extractPdfText(fakePdf("BT /F1 12 Tf 1 2 (only) \" ET"));
    expect(only.text).toBe("only");
  });

  test("BT blocks separate lines unless Tm says same y; no edge blank lines", () => {
    const blocks = extractPdfText(fakePdf("BT (one) Tj ET BT (two) Tj ET"));
    expect(blocks.text).toBe("one\ntwo");
    const sameY = extractPdfText(fakePdf(
      "BT /F1 12 Tf 1 0 0 1 72 720 Tm (left) Tj ET "
      + "BT /F1 12 Tf 1 0 0 1 300 720 Tm (right) Tj ET",
    ));
    expect(sameY.text).toBe("left right");
    const edges = extractPdfText(fakePdf("BT /F1 12 Tf 0 -14 Td (A) Tj 0 -14 Td ET"));
    expect(edges.text).toBe("A");
    expect(edges.layoutLineBreaks).toBe(0);
  });
});
