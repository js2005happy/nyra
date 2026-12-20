// 第 200 批守卫：pdfText 无框线表格重建（假 PDF）。
// 覆盖：四行三列几何重建、栏序绘制仍按行、标题脚注保留、
// 空位保留、长文本栏不冒充、三行证据不足不猜。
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
  [56, 642, "Plum"], [208, 642, "7"], [360, 642, "30"],
];
const BODY = CELLS.map(([x, y, t]) => at(x, y, t)).join("");
const TABLE = "Name\tQty\tPrice\nApple\t3\t10\nPear\t5\t20\nPlum\t7\t30";

describe("batch200 pdf borderless table rebuild", () => {
  test("four aligned rows rebuild tab-separated without ruling lines", () => {
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${BODY}ET`));
    expect(r.text).toBe(TABLE);
    expect(r.layoutTables).toBe(1);
    expect(r.layoutBorderlessTables).toBe(1);
    expect(r.layoutColumns).toBe(0);
    expect(r.layoutLineBreaks).toBe(3);
  });

  test("column-major drawing still rebuilds rows", () => {
    const order = [0, 3, 6, 9, 1, 4, 7, 10, 2, 5, 8, 11];
    const body = order.map((i) => {
      const [x, y, t] = CELLS[i] as [number, number, string];
      return at(x, y, t);
    }).join("");
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${body}ET`));
    expect(r.text).toBe(TABLE);
    expect(r.layoutBorderlessTables).toBe(1);
  });

  test("title and footnote lines stay around the table", () => {
    const body = at(48, 780, "Fruit list") + BODY + at(48, 600, "Prices in yuan");
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${body}ET`));
    expect(r.text).toBe(`Fruit list\n${TABLE}\nPrices in yuan`);
    expect(r.layoutBorderlessTables).toBe(1);
    expect(r.layoutLineBreaks).toBe(5);
  });

  test("empty cell position is preserved", () => {
    const body = CELLS.filter(([, , t]) => t !== "5")
      .map(([x, y, t]) => at(x, y, t)).join("");
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${body}ET`));
    expect(r.text).toBe("Name\tQty\tPrice\nApple\t3\t10\nPear\t\t20\nPlum\t7\t30");
    expect(r.layoutBorderlessTables).toBe(1);
  });

  test("long text columns are not a table", () => {
    const long = "x".repeat(70);
    const body = [720, 694, 668, 642].map((y) =>
      at(56, y, long) + at(360, y, long)).join("");
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${body}ET`));
    expect(r.layoutBorderlessTables).toBe(0);
    expect(r.layoutTables).toBe(0);
  });

  // 第 207 批：恰 3 行满格 3 列严证据现可认（原「三行不认」
  // 断言同步更新）；严口径细节见 batch207 守卫。
  test("three full rows rebuild under strict evidence", () => {
    const body = CELLS.slice(0, 9).map(([x, y, t]) => at(x, y, t)).join("");
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${body}ET`));
    expect(r.layoutBorderlessTables).toBe(1);
    expect(r.layoutTables).toBe(1);
  });
});
