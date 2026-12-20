// 第 209 批守卫：pdfText 两行无框线表格（假 PDF）。
// 覆盖：2 行 4 列满格严证据重建、标题脚注、3 列不认、
// 缺格不认、列散布大不认、首行带数值不认、次行数值不足不认。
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

const CELLS: Array<[number, number, string]> = [
  [48, 720, "Name"], [168, 720, "Qty"], [288, 720, "Price"], [408, 720, "Total"],
  [48, 694, "Apple"], [168, 694, "3"], [288, 694, "10"], [408, 694, "30"],
];
const BODY = CELLS.map(([x, y, t]) => at(x, y, t)).join("");
const TABLE = "Name\tQty\tPrice\tTotal\nApple\t3\t10\t30";

describe("batch209 pdf two-row borderless table", () => {
  test("two full rows of four columns rebuild as table", () => {
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${BODY}ET`));
    expect(r.text).toBe(TABLE);
    expect(r.layoutBorderlessTables).toBe(1);
    expect(r.layoutTables).toBe(1);
    expect(r.layoutColumns).toBe(0);
    expect(r.layoutLineBreaks).toBe(1);
  });

  test("title and footnote stay around two-row table", () => {
    const body = at(48, 780, "Fruit list") + BODY + at(48, 620, "Prices in yuan");
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${body}ET`));
    expect(r.text).toBe(`Fruit list\n${TABLE}\nPrices in yuan`);
    expect(r.layoutBorderlessTables).toBe(1);
  });

  test("two rows of three columns are not enough", () => {
    const body = CELLS.filter(([x]) => x !== 408)
      .map(([x, y, t]) => at(x, y, t)).join("");
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${body}ET`));
    expect(r.layoutBorderlessTables).toBe(0);
  });

  test("missing cell in two-row table is not guessed", () => {
    const body = CELLS.filter(([, , t]) => t !== "10")
      .map(([x, y, t]) => at(x, y, t)).join("");
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${body}ET`));
    expect(r.layoutBorderlessTables).toBe(0);
  });

  test("column scatter over two points is not guessed", () => {
    const body = CELLS.map(([x, y, t]) => at(t === "Apple" ? x + 5 : x, y, t)).join("");
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${body}ET`));
    expect(r.layoutBorderlessTables).toBe(0);
  });

  test("numeric header row is not a header-data table", () => {
    const body = CELLS.map(([x, y, t]) => at(x, y, t === "Qty" ? "2026" : t)).join("");
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${body}ET`));
    expect(r.layoutBorderlessTables).toBe(0);
  });

  test("data row with under two numeric cells is not guessed", () => {
    const body = CELLS.map(([x, y, t]) =>
      at(x, y, t === "10" ? "ten" : t === "30" ? "thirty" : t)).join("");
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${body}ET`));
    expect(r.layoutBorderlessTables).toBe(0);
  });
});
