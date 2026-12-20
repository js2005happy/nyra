// 第 207 批守卫：pdfText 三行无框线表格（假 PDF）。
// 覆盖：3 行 3 列满格严证据重建、标题脚注、2 列不认、
// 缺格不认、列散布大不认、长单元格不认、多段候选不认。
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
  [56, 720, "Name"], [208, 720, "Qty"], [360, 720, "Price"],
  [56, 694, "Apple"], [208, 694, "3"], [360, 694, "10"],
  [56, 668, "Pear"], [208, 668, "5"], [360, 668, "20"],
];
const BODY = CELLS.map(([x, y, t]) => at(x, y, t)).join("");
const TABLE = "Name\tQty\tPrice\nApple\t3\t10\nPear\t5\t20";

describe("batch207 pdf three-row borderless table", () => {
  test("three full rows of three columns rebuild as table", () => {
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${BODY}ET`));
    expect(r.text).toBe(TABLE);
    expect(r.layoutBorderlessTables).toBe(1);
    expect(r.layoutTables).toBe(1);
    expect(r.layoutColumns).toBe(0);
    expect(r.layoutLineBreaks).toBe(2);
  });

  test("title and footnote stay around three-row table", () => {
    const body = at(48, 780, "Fruit list") + BODY + at(48, 620, "Prices in yuan");
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${body}ET`));
    expect(r.text).toBe(`Fruit list\n${TABLE}\nPrices in yuan`);
    expect(r.layoutBorderlessTables).toBe(1);
  });

  test("three rows of two columns are not enough", () => {
    const body = [720, 694, 668].map((y) => at(56, y, "Key") + at(360, y, "Val")).join("");
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${body}ET`));
    expect(r.layoutBorderlessTables).toBe(0);
  });

  test("missing cell in three-row table is not guessed", () => {
    const body = CELLS.filter(([, , t]) => t !== "5")
      .map(([x, y, t]) => at(x, y, t)).join("");
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${body}ET`));
    expect(r.layoutBorderlessTables).toBe(0);
  });

  test("column scatter over four points is not guessed", () => {
    const body = CELLS.map(([x, y, t]) => at(t === "Pear" ? x + 9 : x, y, t)).join("");
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${body}ET`));
    expect(r.layoutBorderlessTables).toBe(0);
  });

  test("long cell over 32 chars is not guessed", () => {
    const body = CELLS.map(([x, y, t]) => at(x, y, t === "Apple" ? "x".repeat(40) : t)).join("");
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${body}ET`));
    expect(r.layoutBorderlessTables).toBe(0);
  });

  test("all-text three by three stays columns, not a table", () => {
    const body = [720, 700, 680].map((y, r) =>
      at(48, y, `A${r + 1}`) + at(216, y, `B${r + 1}`) + at(384, y, `C${r + 1}`)).join("");
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${body}ET`));
    expect(r.layoutBorderlessTables).toBe(0);
    expect(r.layoutColumns).toBe(3);
  });

  test("two separate three-row candidates are not guessed", () => {
    const second = CELLS.map(([x, y, t]) => at(x, y - 120, t)).join("");
    const body = BODY + at(48, 640, "gap") + second;
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${body}ET`));
    expect(r.layoutBorderlessTables).toBe(0);
  });
});
