// 第 338 批守卫：pdfText 十三至十六栏阅读顺序重排（假 PDF）。
// 覆盖：十三/十四栏每栏 8 行、十五/十六栏每栏 9 行行交错
// 按栏序重排（x 带段落缩进散布）；十三栏只有 7 行、十五栏
// 只有 8 行、一栏不足门槛、十七栏均不猜；已是栏序绘制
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

const LABELS = "ABCDEFGHIJKLMNOPQ";
const colsOf = (n: number): Array<[string, number]> =>
  Array.from({ length: n }, (_, i) => [LABELS[i] as string, 24 + i * 78]);
const colText = (cols: Array<[string, number]>, rows: number): string =>
  cols.map(([c]) => Array.from({ length: rows }, (_, i) => `${c}${i + 1}`).join("\n")).join("\n");

describe("batch338 pdf thirteen-to-sixteen-column reading order", () => {
  test("row-interleaved thirteen columns with eight rows reorder", () => {
    const cols = colsOf(13);
    const r = extractPdfText(fakePdf(interleaved(cols, 8)));
    expect(r.text).toBe(colText(cols, 8));
    expect(r.layoutColumns).toBe(13);
  });

  test("row-interleaved fourteen columns with eight rows reorder", () => {
    const cols = colsOf(14);
    const r = extractPdfText(fakePdf(interleaved(cols, 8)));
    expect(r.text).toBe(colText(cols, 8));
    expect(r.layoutColumns).toBe(14);
  });

  test("row-interleaved fifteen columns with nine rows reorder", () => {
    const cols = colsOf(15);
    const r = extractPdfText(fakePdf(interleaved(cols, 9)));
    expect(r.text).toBe(colText(cols, 9));
    expect(r.layoutColumns).toBe(15);
  });

  test("row-interleaved sixteen columns with nine rows reorder", () => {
    const cols = colsOf(16);
    const r = extractPdfText(fakePdf(interleaved(cols, 9)));
    expect(r.text).toBe(colText(cols, 9));
    expect(r.layoutColumns).toBe(16);
  });

  test("thirteen columns with only seven rows are not enough evidence", () => {
    const r = extractPdfText(fakePdf(interleaved(colsOf(13), 7)));
    expect(r.layoutColumns).toBe(0);
    expect(r.text).toContain("A1 B1 C1 D1 E1 F1 G1 H1 I1 J1 K1 L1 M1");
  });

  test("fifteen columns with only eight rows are not enough evidence", () => {
    const r = extractPdfText(fakePdf(interleaved(colsOf(15), 8)));
    expect(r.layoutColumns).toBe(0);
  });

  test("one column short of the row threshold blocks the reorder", () => {
    const r = extractPdfText(fakePdf(
      interleaved(colsOf(13), 8, (col, row) => col === "M" && row === 8),
    ));
    expect(r.layoutColumns).toBe(0);
  });

  test("seventeen columns are not guessed", () => {
    const r = extractPdfText(fakePdf(interleaved(colsOf(17), 9)));
    expect(r.layoutColumns).toBe(0);
  });

  test("already column-ordered thirteen columns are not reordered", () => {
    const r = extractPdfText(fakePdf(columnOrdered(colsOf(13), 8)));
    expect(r.layoutColumns).toBe(0);
    expect(r.text).toContain("A1");
  });
});
