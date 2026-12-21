// 第 339 批守卫：pdfText 十七至二十栏阅读顺序重排（假 PDF）。
// 覆盖：十七/十八栏每栏 10 行、十九/二十栏每栏 11 行行交错
// 按栏序重排（x 带段落缩进散布）；十七栏只有 9 行、十九栏
// 只有 10 行、一栏不足门槛、二十一栏均不猜；已是栏序绘制
// 不重排。不假装跨页栏续排已通。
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

// 行交错绘制；jitter 给每栏 x 散布（段落缩进），避免被
// 无框线表格判定先认走（其每列散布上限 12）。
function interleaved(
  cols: Array<[string, number]>, rows: number,
  skip?: (col: string, row: number) => boolean,
): string {
  let body = "BT /F1 12 Tf ";
  for (let row = 1; row <= rows; row++) {
    const y = 760 - row * 20;
    for (const [col, x] of cols) {
      if (skip?.(col, row)) continue;
      body += at(x + (row % 2 === 0 ? 18 : 0), y, `${col}${row}`);
    }
  }
  return body + "ET";
}

function columnOrdered(cols: Array<[string, number]>, rows: number): string {
  let body = "BT /F1 12 Tf ";
  for (const [col, x] of cols) {
    for (let row = 1; row <= rows; row++) {
      body += at(x + (row % 2 === 0 ? 18 : 0), 760 - row * 20, `${col}${row}`);
    }
  }
  return body + "ET";
}

const LABELS = "ABCDEFGHIJKLMNOPQRSTU";
const colsOf = (n: number): Array<[string, number]> =>
  Array.from({ length: n }, (_, i) => [LABELS[i] as string, 24 + i * 78]);
const colText = (cols: Array<[string, number]>, rows: number): string =>
  cols.map(([c]) => Array.from({ length: rows }, (_, i) => `${c}${i + 1}`).join("\n")).join("\n");

describe("batch339 pdf seventeen-to-twenty-column reading order", () => {
  test("row-interleaved seventeen columns with ten rows reorder", () => {
    const cols = colsOf(17);
    const r = extractPdfText(fakePdf(interleaved(cols, 10)));
    expect(r.text).toBe(colText(cols, 10));
    expect(r.layoutColumns).toBe(17);
  });

  test("row-interleaved eighteen columns with ten rows reorder", () => {
    const cols = colsOf(18);
    const r = extractPdfText(fakePdf(interleaved(cols, 10)));
    expect(r.text).toBe(colText(cols, 10));
    expect(r.layoutColumns).toBe(18);
  });

  test("row-interleaved nineteen columns with eleven rows reorder", () => {
    const cols = colsOf(19);
    const r = extractPdfText(fakePdf(interleaved(cols, 11)));
    expect(r.text).toBe(colText(cols, 11));
    expect(r.layoutColumns).toBe(19);
  });

  test("row-interleaved twenty columns with eleven rows reorder", () => {
    const cols = colsOf(20);
    const r = extractPdfText(fakePdf(interleaved(cols, 11)));
    expect(r.text).toBe(colText(cols, 11));
    expect(r.layoutColumns).toBe(20);
  });

  test("seventeen columns with only nine rows are not enough evidence", () => {
    const r = extractPdfText(fakePdf(interleaved(colsOf(17), 9)));
    expect(r.layoutColumns).toBe(0);
    expect(r.text).toContain("A1 B1 C1 D1 E1 F1 G1 H1 I1 J1 K1 L1 M1 N1 O1 P1 Q1");
  });

  test("nineteen columns with only ten rows are not enough evidence", () => {
    const r = extractPdfText(fakePdf(interleaved(colsOf(19), 10)));
    expect(r.layoutColumns).toBe(0);
  });

  test("one column short of the row threshold blocks the reorder", () => {
    const r = extractPdfText(fakePdf(
      interleaved(colsOf(17), 10, (col, row) => col === "Q" && row === 10),
    ));
    expect(r.layoutColumns).toBe(0);
  });

  test("twenty-one columns are not guessed", () => {
    const r = extractPdfText(fakePdf(interleaved(colsOf(21), 11)));
    expect(r.layoutColumns).toBe(0);
  });

  test("already column-ordered seventeen columns are not reordered", () => {
    const r = extractPdfText(fakePdf(columnOrdered(colsOf(17), 10)));
    expect(r.layoutColumns).toBe(0);
    expect(r.text).toContain("A1");
  });
});
