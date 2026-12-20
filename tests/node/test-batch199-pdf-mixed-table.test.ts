// 第 199 批守卫：pdfText 混排页整表重建（假 PDF）。
// 覆盖：标题在网格上方、脚注在下方、上下都有、侧边文本
// 不猜、网格内片段不足不冒充、标题多片段同行拼接。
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
const BODY = CELLS.map(([x, y, t]) => at(x, y, t)).join("");
const TABLE = "Name\tQty\tPrice\nApple\t3\t10\nPear\t5\t20";

describe("batch199 pdf mixed-page table rebuild", () => {
  test("title above the grid stays before the table", () => {
    const r = extractPdfText(fakePdf(`${GRID}BT /F1 12 Tf ${at(48, 780, "Fruit list")}${BODY}ET`));
    expect(r.text).toBe(`Fruit list\n${TABLE}`);
    expect(r.layoutTables).toBe(1);
    expect(r.layoutLineBreaks).toBe(3);
  });

  test("footnote below the grid stays after the table", () => {
    const r = extractPdfText(fakePdf(`${GRID}BT /F1 12 Tf ${BODY}${at(48, 620, "Prices in yuan")}ET`));
    expect(r.text).toBe(`${TABLE}\nPrices in yuan`);
    expect(r.layoutTables).toBe(1);
  });

  test("title and footnote both kept in reading order", () => {
    const body = at(48, 620, "Note") + BODY + at(48, 780, "Title");
    const r = extractPdfText(fakePdf(`${GRID}BT /F1 12 Tf ${body}ET`));
    expect(r.text).toBe(`Title\n${TABLE}\nNote`);
    expect(r.layoutTables).toBe(1);
    expect(r.layoutLineBreaks).toBe(4);
  });

  test("side text overlapping the grid vertically is not guessed", () => {
    const r = extractPdfText(fakePdf(`${GRID}BT /F1 12 Tf ${at(520, 720, "Side")}${BODY}ET`));
    expect(r.layoutTables).toBe(0);
    expect(r.text).toContain("Side");
  });

  test("too few fragments inside the grid is not a table", () => {
    const body = at(48, 780, "Title") + at(56, 720, "Name") + at(208, 720, "Qty")
      + at(56, 694, "Apple") + at(48, 620, "Note");
    const r = extractPdfText(fakePdf(`${GRID}BT /F1 12 Tf ${body}ET`));
    expect(r.layoutTables).toBe(0);
  });

  test("multi-fragment title line joined left to right", () => {
    const body = at(160, 780, "2026") + at(48, 780, "Fruit") + BODY;
    const r = extractPdfText(fakePdf(`${GRID}BT /F1 12 Tf ${body}ET`));
    expect(r.text).toBe(`Fruit 2026\n${TABLE}`);
    expect(r.layoutTables).toBe(1);
  });
});
