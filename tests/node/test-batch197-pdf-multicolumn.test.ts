// 第 197 批守卫：pdfText 多栏（2–4 栏）阅读顺序重排（假 PDF）。
// 覆盖：三栏/四栏行交错按栏序重排、已是栏序不重排、中间栏
// 不足 3 行不重排、五栏不猜、相邻栏 y 不重叠（上下分段）
// 不重排。不假装表格/跨页栏续排已通。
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

describe("batch197 pdf multi-column reading order", () => {
  test("row-interleaved three columns reorder column by column", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf "
      + at(48, 720, "A1") + at(216, 720, "B1") + at(384, 720, "C1")
      + at(48, 700, "A2") + at(216, 700, "B2") + at(384, 700, "C2")
      + at(48, 680, "A3") + at(216, 680, "B3") + at(384, 680, "C3")
      + "ET",
    ));
    expect(r.text).toBe("A1\nA2\nA3\nB1\nB2\nB3\nC1\nC2\nC3");
    expect(r.layoutColumns).toBe(3);
    expect(r.layoutLineBreaks).toBe(8);
  });

  test("row-interleaved four columns reorder column by column", () => {
    let body = "BT /F1 12 Tf ";
    for (const [row, y] of [[1, 720], [2, 700], [3, 680]] as const) {
      for (const [col, x] of [["A", 36], ["B", 180], ["C", 324], ["D", 468]] as const) {
        body += at(x, y, `${col}${row}`);
      }
    }
    const r = extractPdfText(fakePdf(body + "ET"));
    expect(r.text).toBe("A1\nA2\nA3\nB1\nB2\nB3\nC1\nC2\nC3\nD1\nD2\nD3");
    expect(r.layoutColumns).toBe(4);
  });

  test("already column-major three columns stays untouched", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf "
      + at(48, 720, "A1") + at(48, 700, "A2") + at(48, 680, "A3")
      + at(216, 720, "B1") + at(216, 700, "B2") + at(216, 680, "B3")
      + at(384, 720, "C1") + at(384, 700, "C2") + at(384, 680, "C3")
      + "ET",
    ));
    expect(r.text).toBe("A1\nA2\nA3\nB1\nB2\nB3\nC1\nC2\nC3");
    expect(r.layoutColumns).toBe(0);
  });

  test("middle column with only two rows is not enough evidence", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf "
      + at(48, 720, "A1") + at(216, 720, "B1") + at(384, 720, "C1")
      + at(48, 700, "A2") + at(216, 700, "B2") + at(384, 700, "C2")
      + at(48, 680, "A3") + at(384, 680, "C3")
      + "ET",
    ));
    expect(r.layoutColumns).toBe(0);
    expect(r.text).toContain("A1 B1 C1");
  });

  test("five columns are not guessed", () => {
    let body = "BT /F1 12 Tf ";
    for (const [row, y] of [[1, 720], [2, 700], [3, 680]] as const) {
      for (const [col, x] of [["A", 24], ["B", 144], ["C", 264], ["D", 384], ["E", 504]] as const) {
        body += at(x, y, `${col}${row}`);
      }
    }
    const r = extractPdfText(fakePdf(body + "ET"));
    expect(r.layoutColumns).toBe(0);
    expect(r.text).toContain("A1 B1 C1 D1 E1");
  });

  test("stacked sections without y overlap are not columns", () => {
    const r = extractPdfText(fakePdf(
      "BT /F1 12 Tf "
      + at(48, 720, "A1") + at(216, 620, "B1") + at(384, 520, "C1")
      + at(48, 700, "A2") + at(216, 600, "B2") + at(384, 500, "C2")
      + at(48, 680, "A3") + at(216, 580, "B3") + at(384, 480, "C3")
      + "ET",
    ));
    expect(r.layoutColumns).toBe(0);
  });
});
