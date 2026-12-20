// 第 208 批守卫：pdfText 七至八栏阅读顺序重排（假 PDF）。
// 覆盖：七栏/八栏行交错按栏序重排（每栏 ≥5 行、x 带段落
// 缩进散布）、七栏只有 4 行不猜、一栏不足 5 行不猜、九栏
// 只有 5 行不猜（210 批起 9 栏须 ≥6 行）、短单元格整齐对齐仍先认无框线表格不冒充栏。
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

const SEVEN: Array<[string, number]> = [
  ["A", 24], ["B", 108], ["C", 192], ["D", 276], ["E", 360], ["F", 444], ["G", 528],
];
const colText = (cols: Array<[string, number]>, rows: number): string =>
  cols.map(([c]) => Array.from({ length: rows }, (_, i) => `${c}${i + 1}`).join("\n")).join("\n");

describe("batch208 pdf seven/eight-column reading order", () => {
  test("row-interleaved seven columns with five rows reorder", () => {
    const r = extractPdfText(fakePdf(interleaved(SEVEN, 5)));
    expect(r.text).toBe(colText(SEVEN, 5));
    expect(r.layoutColumns).toBe(7);
    expect(r.layoutLineBreaks).toBe(34);
  });

  test("row-interleaved eight columns with five rows reorder", () => {
    const eight: Array<[string, number]> = [
      ["A", 24], ["B", 102], ["C", 180], ["D", 258],
      ["E", 336], ["F", 414], ["G", 492], ["H", 570],
    ];
    const r = extractPdfText(fakePdf(interleaved(eight, 5)));
    expect(r.text).toBe(colText(eight, 5));
    expect(r.layoutColumns).toBe(8);
  });

  test("seven columns with only four rows are not enough evidence", () => {
    const r = extractPdfText(fakePdf(interleaved(SEVEN, 4)));
    expect(r.layoutColumns).toBe(0);
    expect(r.text).toContain("A1 B1 C1 D1 E1 F1 G1");
  });

  test("one column short of five rows blocks the reorder", () => {
    const r = extractPdfText(fakePdf(
      interleaved(SEVEN, 5, 18, (col, row) => col === "G" && row === 5),
    ));
    expect(r.layoutColumns).toBe(0);
  });

  test("nine columns with only five rows are not enough evidence", () => {
    const nine: Array<[string, number]> = [
      ["A", 24], ["B", 102], ["C", 180], ["D", 258], ["E", 336],
      ["F", 414], ["G", 492], ["H", 570], ["I", 648],
    ];
    const r = extractPdfText(fakePdf(interleaved(nine, 5)));
    expect(r.layoutColumns).toBe(0);
  });

  test("aligned short cells still read as borderless table, not columns", () => {
    const r = extractPdfText(fakePdf(interleaved(SEVEN, 5, 0)));
    expect(r.layoutColumns).toBe(0);
    expect(r.layoutBorderlessTables).toBe(1);
    expect(r.text).toContain("A1\tB1\tC1\tD1\tE1\tF1\tG1");
  });
});
