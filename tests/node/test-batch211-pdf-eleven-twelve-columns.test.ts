// 第 211 批守卫：pdfText 十一至十二栏阅读顺序重排（假 PDF）。
// 覆盖：十一栏/十二栏行交错按栏序重排（每栏 ≥7 行、x 带
// 段落缩进散布）、十一栏只有 6 行不猜、一栏不足 7 行不猜、
// 十三栏 7 行不足第 338 批 8 行门槛不猜、已是栏序绘制不重排。
// 不假装跨页栏续排已通。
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
  cols: Array<[string, number]>, rows: number, jitter = 18,
  skip?: (col: string, row: number) => boolean,
): string {
  let body = "BT /F1 12 Tf ";
  for (let row = 1; row <= rows; row++) {
    const y = 740 - row * 20;
    for (const [col, x] of cols) {
      if (skip?.(col, row)) continue;
      body += at(x + (row % 2 === 0 ? jitter : 0), y, `${col}${row}`);
    }
  }
  return body + "ET";
}

// 逐栏绘制（已是栏序）：不应重排、layoutColumns 保持 0。
function columnOrdered(cols: Array<[string, number]>, rows: number): string {
  let body = "BT /F1 12 Tf ";
  for (const [col, x] of cols) {
    for (let row = 1; row <= rows; row++) {
      body += at(x + (row % 2 === 0 ? 18 : 0), 740 - row * 20, `${col}${row}`);
    }
  }
  return body + "ET";
}

const ELEVEN: Array<[string, number]> = [
  ["A", 24], ["B", 102], ["C", 180], ["D", 258], ["E", 336],
  ["F", 414], ["G", 492], ["H", 570], ["I", 648], ["J", 726],
  ["K", 804],
];
const colText = (cols: Array<[string, number]>, rows: number): string =>
  cols.map(([c]) => Array.from({ length: rows }, (_, i) => `${c}${i + 1}`).join("\n")).join("\n");

describe("batch211 pdf eleven/twelve-column reading order", () => {
  test("row-interleaved eleven columns with seven rows reorder", () => {
    const r = extractPdfText(fakePdf(interleaved(ELEVEN, 7)));
    expect(r.text).toBe(colText(ELEVEN, 7));
    expect(r.layoutColumns).toBe(11);
    expect(r.layoutLineBreaks).toBe(76);
  });

  test("row-interleaved twelve columns with seven rows reorder", () => {
    const twelve: Array<[string, number]> = [...ELEVEN, ["L", 882]];
    const r = extractPdfText(fakePdf(interleaved(twelve, 7)));
    expect(r.text).toBe(colText(twelve, 7));
    expect(r.layoutColumns).toBe(12);
  });

  test("eleven columns with only six rows are not enough evidence", () => {
    const r = extractPdfText(fakePdf(interleaved(ELEVEN, 6)));
    expect(r.layoutColumns).toBe(0);
    expect(r.text).toContain("A1 B1 C1 D1 E1 F1 G1 H1 I1 J1 K1");
  });

  test("one column short of seven rows blocks the reorder", () => {
    const r = extractPdfText(fakePdf(
      interleaved(ELEVEN, 7, 18, (col, row) => col === "K" && row === 7),
    ));
    expect(r.layoutColumns).toBe(0);
  });

  test("thirteen columns with seven rows are below the batch338 threshold", () => {
    const thirteen: Array<[string, number]> = [...ELEVEN, ["L", 882], ["M", 960]];
    const r = extractPdfText(fakePdf(interleaved(thirteen, 7)));
    expect(r.layoutColumns).toBe(0);
  });

  test("already column-ordered eleven columns are not reordered", () => {
    const r = extractPdfText(fakePdf(columnOrdered(ELEVEN, 7)));
    expect(r.layoutColumns).toBe(0);
    expect(r.text).toContain("A1");
  });
});
