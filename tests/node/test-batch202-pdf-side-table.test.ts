// 第 202 批守卫：pdfText 带框线表格侧边栏混排（假 PDF）。
// 覆盖：右栏在表后、左栏在表前、左右栏+标题脚注顺序、
// 单个侧注不猜、贴边不猜、散布过大不猜、左栏估宽侵入不猜。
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

// 网格右移版（竖线 200/352/504/656），给左栏留位置。
const GRID_R = [740, 713, 687, 660].map((y) => `200 ${y} m 656 ${y} l S `).join("")
  + [200, 352, 504, 656].map((x) => `${x} 660 m ${x} 740 l S `).join("");
const BODY_R = CELLS.map(([x, y, t]) => at(x + 152, y, t)).join("");

describe("batch202 pdf side-column table rebuild", () => {
  test("right side column goes after the table", () => {
    const side = at(524, 720, "Note one") + at(524, 694, "Note two") + at(524, 668, "Note three");
    const r = extractPdfText(fakePdf(`${GRID}BT /F1 12 Tf ${side}${BODY}ET`));
    expect(r.text).toBe(`${TABLE}\nNote one\nNote two\nNote three`);
    expect(r.layoutTables).toBe(1);
    expect(r.layoutLineBreaks).toBe(5);
  });

  test("left side column goes before the table", () => {
    const side = at(48, 720, "Intro") + at(48, 694, "More") + at(48, 668, "End");
    const r = extractPdfText(fakePdf(`${GRID_R}BT /F1 12 Tf ${BODY_R}${side}ET`));
    expect(r.text).toBe(`Intro\nMore\nEnd\n${TABLE}`);
    expect(r.layoutTables).toBe(1);
  });

  test("title, left column, table, right column, footnote in order", () => {
    const body = at(676, 694, "Right B") + at(200, 780, "Title")
      + at(48, 720, "Left A") + BODY_R
      + at(676, 720, "Right A") + at(48, 694, "Left B") + at(200, 620, "Foot");
    const r = extractPdfText(fakePdf(`${GRID_R}BT /F1 12 Tf ${body}ET`));
    expect(r.text).toBe(`Title\nLeft A\nLeft B\n${TABLE}\nRight A\nRight B\nFoot`);
    expect(r.layoutTables).toBe(1);
    expect(r.layoutLineBreaks).toBe(8);
  });

  test("single side note is not guessed", () => {
    const r = extractPdfText(fakePdf(`${GRID}BT /F1 12 Tf ${at(524, 720, "Side")}${BODY}ET`));
    expect(r.layoutTables).toBe(0);
    expect(r.text).toContain("Side");
  });

  test("side column too close to the grid is not guessed", () => {
    const side = at(510, 720, "Near one") + at(510, 694, "Near two");
    const r = extractPdfText(fakePdf(`${GRID}BT /F1 12 Tf ${side}${BODY}ET`));
    expect(r.layoutTables).toBe(0);
  });

  test("side fragments with wide x scatter are not a column", () => {
    const side = at(524, 720, "Far one") + at(600, 694, "Far two");
    const r = extractPdfText(fakePdf(`${GRID}BT /F1 12 Tf ${side}${BODY}ET`));
    expect(r.layoutTables).toBe(0);
  });

  test("left text estimated to invade the grid is not guessed", () => {
    const side = at(48, 720, "A very long left line here") + at(48, 694, "Short");
    const r = extractPdfText(fakePdf(`${GRID_R}BT /F1 12 Tf ${side}${BODY_R}ET`));
    expect(r.layoutTables).toBe(0);
  });
});
