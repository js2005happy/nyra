// 第 201 批守卫：pdfText 五至六栏阅读顺序重排（假 PDF）。
// 覆盖：五栏/六栏行交错按栏序重排（每栏 ≥4 行、x 带段落
// 缩进散布）、五栏只有 3 行不猜、一栏不足 4 行不猜、已是
// 栏序不重排、七栏只有 4 行不猜（208 批起七栏须 ≥5 行）、
// 短单元格整齐对齐仍先认无框线
// 表格不冒充栏。不假装跨页栏续排已通。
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

const FIVE: Array<[string, number]> = [["A", 24], ["B", 144], ["C", 264], ["D", 384], ["E", 504]];

describe("batch201 pdf five/six-column reading order", () => {
  test("row-interleaved five columns with four rows reorder", () => {
    const r = extractPdfText(fakePdf(interleaved(FIVE, 4)));
    expect(r.text).toBe(
      "A1\nA2\nA3\nA4\nB1\nB2\nB3\nB4\nC1\nC2\nC3\nC4\nD1\nD2\nD3\nD4\nE1\nE2\nE3\nE4",
    );
    expect(r.layoutColumns).toBe(5);
    expect(r.layoutLineBreaks).toBe(19);
  });

  test("row-interleaved six columns with four rows reorder", () => {
    const six: Array<[string, number]> = [["A", 24], ["B", 120], ["C", 216], ["D", 312], ["E", 408], ["F", 504]];
    const r = extractPdfText(fakePdf(interleaved(six, 4)));
    expect(r.text).toBe(
      "A1\nA2\nA3\nA4\nB1\nB2\nB3\nB4\nC1\nC2\nC3\nC4\nD1\nD2\nD3\nD4\nE1\nE2\nE3\nE4\nF1\nF2\nF3\nF4",
    );
    expect(r.layoutColumns).toBe(6);
  });

  test("five columns with only three rows are not enough evidence", () => {
    const r = extractPdfText(fakePdf(interleaved(FIVE, 3)));
    expect(r.layoutColumns).toBe(0);
    expect(r.text).toContain("A1 B1 C1 D1 E1");
  });

  test("one column short of four rows blocks the reorder", () => {
    const r = extractPdfText(fakePdf(
      interleaved(FIVE, 4, 18, (col, row) => col === "E" && row === 4),
    ));
    expect(r.layoutColumns).toBe(0);
  });

  test("already column-major five columns stays untouched", () => {
    let body = "BT /F1 12 Tf ";
    for (const [col, x] of FIVE) {
      for (let row = 1; row <= 4; row++) {
        body += at(x + (row % 2 === 0 ? 18 : 0), 740 - row * 20, `${col}${row}`);
      }
    }
    const r = extractPdfText(fakePdf(body + "ET"));
    expect(r.layoutColumns).toBe(0);
    expect(r.text.startsWith("A1\nA2\nA3\nA4")).toBe(true);
  });

  test("seven columns with only four rows are not enough evidence", () => {
    const seven: Array<[string, number]> = [
      ["A", 24], ["B", 108], ["C", 192], ["D", 276], ["E", 360], ["F", 444], ["G", 528],
    ];
    const r = extractPdfText(fakePdf(interleaved(seven, 4)));
    expect(r.layoutColumns).toBe(0);
  });

  test("aligned short cells still read as borderless table, not columns", () => {
    const r = extractPdfText(fakePdf(interleaved(FIVE, 4, 0)));
    expect(r.layoutColumns).toBe(0);
    expect(r.layoutBorderlessTables).toBe(1);
    expect(r.text).toContain("A1\tB1\tC1\tD1\tE1");
  });
});
