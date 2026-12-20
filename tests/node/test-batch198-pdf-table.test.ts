// 第 198 批守卫：pdfText 带框线表格行列重建（假 PDF）。
// 覆盖：框线网格按行制表符重建、栏序绘制仍按行、空格保留
// 与同格拼接、无框线不冒充表格、外框矩形证据不足不猜、
// 网格外标题（混排页，第 199 批起重建）。不假装无框线表格已通。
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

// 3 列 × 3 行网格：竖线 x=48/200/352/504，横线 y=660/687/713/740。
const GRID = [740, 713, 687, 660].map((y) => `48 ${y} m 504 ${y} l S `).join("")
  + [48, 200, 352, 504].map((x) => `${x} 660 m ${x} 740 l S `).join("");

const CELLS: Array<[number, number, string]> = [
  [56, 720, "Name"], [208, 720, "Qty"], [360, 720, "Price"],
  [56, 694, "Apple"], [208, 694, "3"], [360, 694, "10"],
  [56, 668, "Pear"], [208, 668, "5"], [360, 668, "20"],
];

describe("batch198 pdf ruled table rebuild", () => {
  test("ruled grid rebuilds tab-separated rows", () => {
    const body = CELLS.map(([x, y, t]) => at(x, y, t)).join("");
    const r = extractPdfText(fakePdf(`${GRID}BT /F1 12 Tf ${body}ET`));
    expect(r.text).toBe("Name\tQty\tPrice\nApple\t3\t10\nPear\t5\t20");
    expect(r.layoutTables).toBe(1);
    expect(r.layoutColumns).toBe(0);
    expect(r.layoutLineBreaks).toBe(2);
  });

  test("column-major drawing still rebuilds rows", () => {
    const order = [0, 3, 6, 1, 4, 7, 2, 5, 8];
    const body = order.map((i) => {
      const [x, y, t] = CELLS[i] as [number, number, string];
      return at(x, y, t);
    }).join("");
    const r = extractPdfText(fakePdf(`${GRID}BT /F1 12 Tf ${body}ET`));
    expect(r.text).toBe("Name\tQty\tPrice\nApple\t3\t10\nPear\t5\t20");
    expect(r.layoutTables).toBe(1);
  });

  test("empty cell preserved and same-cell fragments joined", () => {
    const body = at(56, 720, "Name") + at(360, 720, "Price")
      + at(56, 694, "Green") + at(104, 694, "Apple") + at(208, 694, "3") + at(360, 694, "10")
      + at(56, 668, "Pear") + at(208, 668, "5") + at(360, 668, "20");
    const r = extractPdfText(fakePdf(`${GRID}BT /F1 12 Tf ${body}ET`));
    expect(r.text).toBe("Name\t\tPrice\nGreen Apple\t3\t10\nPear\t5\t20");
    expect(r.layoutTables).toBe(1);
  });

  // 第 207 批：三行满格带数值列的无框线几何现可认表（原
  // 「无框线不认表」断言同步更新）；外框矩形仍不算框线证据，
  // 认表靠的是无框线严口径。
  test("same geometry without ruling lines rebuilds since batch207", () => {
    const body = CELLS.map(([x, y, t]) => at(x, y, t)).join("");
    const r = extractPdfText(fakePdf(`BT /F1 12 Tf ${body}ET`));
    expect(r.layoutTables).toBe(1);
    expect(r.layoutBorderlessTables).toBe(1);
  });

  test("outer rectangle alone still rebuilds via borderless evidence", () => {
    const body = CELLS.map(([x, y, t]) => at(x, y, t)).join("");
    const r = extractPdfText(fakePdf(`48 660 456 80 re S BT /F1 12 Tf ${body}ET`));
    expect(r.layoutTables).toBe(1);
    expect(r.layoutBorderlessTables).toBe(1);
  });

  test("title above the grid is a mixed page, rebuilt since batch199", () => {
    const body = CELLS.map(([x, y, t]) => at(x, y, t)).join("");
    const r = extractPdfText(fakePdf(
      `${GRID}BT /F1 12 Tf ${at(48, 780, "Title")}${body}ET`,
    ));
    expect(r.layoutTables).toBe(1);
    expect(r.text).toBe("Title\nName\tQty\tPrice\nApple\t3\t10\nPear\t5\t20");
  });
});
