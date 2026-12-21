// 第 367 批守卫：xlsx 共享公式展开（手工拼 xlsx）。
// 覆盖：纵向/横向平移、绝对与混合引用、区域与整列整行、
// 表名限定与字符串/函数名/定义名不平移、越界 #REF!、
// 从属格先于主格、缺 si/重复主公式/缺主公式明示抛错、
// 结构化引用原样、透视接线与普通公式回归。
import { describe, expect, test } from "bun:test";
import { createZip } from "../../src/office.ts";
import {
  evaluateXlsxBuffer,
  inspectOfficeBuffer,
  pivotXlsxBuffer,
} from "../../src/officeEdit.ts";
import { evaluateWorkbook } from "../../src/sheetCalc.ts";

function book(sheetXml: string, extraSheets: [string, string][] = []): Buffer {
  const sheets: [string, string][] = [["表1", sheetXml], ...extraSheets];
  const sheetTags = sheets.map(([name], i) =>
    `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("");
  const relTags = sheets.map((_, i) =>
    `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("");
  return createZip([
    {
      name: "xl/workbook.xml",
      data: `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetTags}</sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relTags}</Relationships>`,
    },
    ...sheets.map(([, xml], i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${xml}</sheetData></worksheet>`,
    })),
  ]);
}

function valueOf(
  r: ReturnType<typeof evaluateXlsxBuffer>, ref: string, sheetName = "表1",
) {
  return r.sheets.find((s) => s.name === sheetName)?.cells.find((c) => c.ref === ref);
}

function formulaOf(buf: Buffer, ref: string, sheetName = "表1") {
  return inspectOfficeBuffer(buf).sheets
    .find((s) => s.name === sheetName)?.cells.find((c) => c.ref === ref)?.formula;
}

describe("batch367 共享公式展开", () => {
  test("纵向平移重算不信缓存，inspect 出展开公式", () => {
    const buf = book(
      `<row r="1"><c r="A1"><v>10</v></c><c r="B1"><f t="shared" ref="B1:B3" si="0">A1*2</f><v>999</v></c></row>`
      + `<row r="2"><c r="A2"><v>20</v></c><c r="B2"><f t="shared" si="0"/><v>999</v></c></row>`
      + `<row r="3"><c r="A3"><v>30</v></c><c r="B3"><f t="shared" si="0"/><v>999</v></c></row>`,
    );
    const r = evaluateXlsxBuffer(buf);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "B1")?.value).toBe(20);
    expect(valueOf(r, "B2")?.value).toBe(40);
    expect(valueOf(r, "B3")?.value).toBe(60);
    expect(formulaOf(buf, "B3")).toBe("A3*2");
  });

  test("横向平移与绝对/混合引用", () => {
    const buf = book(
      `<row r="1"><c r="A1"><v>3</v></c><c r="B1"><v>4</v></c><c r="C1"><v>5</v></c></row>`
      + `<row r="2"><c r="A2"><f t="shared" ref="A2:C2" si="0">A$1+$A1+$A$1</f><v>0</v></c>`
      + `<c r="B2"><f t="shared" si="0"/><v>0</v></c>`
      + `<c r="C2"><f t="shared" si="0"/><v>0</v></c></row>`,
    );
    const r = evaluateXlsxBuffer(buf);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A2")?.value).toBe(9);
    expect(valueOf(r, "B2")?.value).toBe(10);
    expect(valueOf(r, "C2")?.value).toBe(11);
    expect(formulaOf(buf, "C2")).toBe("C$1+$A1+$A$1");
  });

  test("区域平移，整列/整行只平移相对端（inspect 文本）", () => {
    const buf = book(
      `<row r="1"><c r="A1"><v>1</v></c><c r="A2"><v>2</v></c></row>`
      + `<row r="3"><c r="B3"><f t="shared" ref="B3:B4" si="0">SUM(A1:A2)</f><v>0</v></c></row>`
      + `<row r="4"><c r="B4"><f t="shared" si="0"/><v>0</v></c></row>`
      + `<row r="5"><c r="B5"><f t="shared" ref="B5:C5" si="1">SUM(A:A)+SUM($1:$1)</f><v>0</v></c>`
      + `<c r="C5"><f t="shared" si="1"/><v>0</v></c></row>`,
    );
    const r = evaluateXlsxBuffer(buf);
    expect(valueOf(r, "B3")?.value).toBe(3);
    expect(valueOf(r, "B4")?.value).toBe(2);
    expect(formulaOf(buf, "B4")).toBe("SUM(A2:A3)");
    expect(formulaOf(buf, "C5")).toBe("SUM(B:B)+SUM($1:$1)");
  });

  test("表名限定平移，字符串/函数名/定义名/科学计数不平移", () => {
    const buf = book(
      `<row r="1"><c r="A1"><v>100</v></c>`
      + `<c r="B1"><f t="shared" ref="B1:B2" si="0">'数据 表'!A1+LOG10(A1)+1E2&amp;"A1"</f><v>0</v></c></row>`
      + `<row r="2"><c r="A2"><v>1000</v></c><c r="B2"><f t="shared" si="0"/><v>0</v></c></row>`,
      [["数据 表", `<row r="1"><c r="A1"><v>7</v></c></row><row r="2"><c r="A2"><v>8</v></c></row>`]],
    );
    expect(formulaOf(buf, "B2")).toBe(`'数据 表'!A2+LOG10(A2)+1E2&"A1"`);
    // 函数名未被平移成 LOG11（第 383 批起 LOG10 已支持）：
    // 8 + LOG10(1000) + 100 拼 "A1"。
    const r = evaluateXlsxBuffer(buf);
    expect(valueOf(r, "B2")?.value).toBe("111A1");
  });

  test("平移越界整引用 #REF!，IFERROR 可接住", () => {
    const buf = book(
      `<row r="1"><c r="B1"><f t="shared" ref="B1:A1" si="0">A1+1</f><v>0</v></c>`
      + `<c r="A1"><f t="shared" si="0"/><v>0</v></c></row>`
      + `<row r="2"><c r="B2"><f t="shared" ref="B2:A2" si="1">IFERROR(A2,42)</f><v>0</v></c>`
      + `<c r="A2"><f t="shared" si="1"/><v>0</v></c></row>`,
    );
    expect(formulaOf(buf, "A1")).toBe("#REF!+1");
    const r = evaluateXlsxBuffer(buf);
    expect(valueOf(r, "A1")?.error).toBe("#REF!");
    expect(valueOf(r, "A2")?.value).toBe(42);
  });

  test("错误字面量按原码求值（裸表公式）", () => {
    const r = evaluateWorkbook([{
      name: "表1",
      cells: [
        { ref: "A1", value: 0, formula: "#N/A" },
        { ref: "A2", value: 0, formula: "IFNA(#N/A,5)" },
        { ref: "A3", value: 0, formula: "1+#DIV/0!" },
      ],
    }]);
    const cell = (ref: string) => r.sheets[0]?.cells.find((c) => c.ref === ref);
    expect(cell("A1")?.error).toBe("#N/A");
    expect(cell("A2")?.value).toBe(5);
    expect(cell("A3")?.error).toBe("#DIV/0!");
  });

  test("从属格在 XML 中先于主格也能展开", () => {
    const buf = book(
      `<row r="1"><c r="A1"><v>1</v></c><c r="B1"><f t="shared" si="0"/><v>0</v></c></row>`
      + `<row r="2"><c r="A2"><v>2</v></c><c r="B2"><f t="shared" ref="B1:B2" si="0">A2*10</f><v>0</v></c></row>`,
    );
    const r = evaluateXlsxBuffer(buf);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "B1")?.value).toBe(10);
    expect(valueOf(r, "B2")?.value).toBe(20);
  });

  test("缺 si/重复主公式/缺主公式明示抛错，不静默用缓存", () => {
    expect(() => evaluateXlsxBuffer(book(
      `<row r="1"><c r="B1"><f t="shared">A1</f><v>0</v></c></row>`,
    ))).toThrow("缺少 si");
    expect(() => evaluateXlsxBuffer(book(
      `<row r="1"><c r="B1"><f t="shared" si="0">A1</f><v>0</v></c>`
      + `<c r="B2"><f t="shared" si="0">A2</f><v>0</v></c></row>`,
    ))).toThrow("多个主公式");
    expect(() => evaluateXlsxBuffer(book(
      `<row r="1"><c r="B1"><f t="shared" si="3"/><v>123</v></c></row>`,
    ))).toThrow("找不到主公式");
  });

  test("结构化引用与外部方括号原样保留不平移", () => {
    const buf = book(
      `<row r="1"><c r="B1"><f t="shared" ref="B1:B2" si="0">SUM(销售表[金额])+A1</f><v>0</v></c></row>`
      + `<row r="2"><c r="B2"><f t="shared" si="0"/><v>0</v></c></row>`,
    );
    expect(formulaOf(buf, "B2")).toBe("SUM(销售表[金额])+A2");
  });

  test("透视先重算共享公式列，普通公式不受影响", () => {
    const buf = book(
      `<row r="1"><c r="A1" t="str"><v>区域</v></c><c r="B1" t="str"><v>数量</v></c><c r="C1" t="str"><v>双倍</v></c></row>`
      + `<row r="2"><c r="A2" t="str"><v>华东</v></c><c r="B2"><v>10</v></c>`
      + `<c r="C2"><f t="shared" ref="C2:C3" si="0">B2*2</f><v>0</v></c></row>`
      + `<row r="3"><c r="A3" t="str"><v>华东</v></c><c r="B3"><v>30</v></c>`
      + `<c r="C3"><f t="shared" si="0"/><v>0</v></c>`
      + `<c r="D3"><f>B3+1</f><v>0</v></c></row>`,
    );
    const p = pivotXlsxBuffer(buf, "表1", { rowField: "区域", valueField: "双倍", agg: "sum" });
    expect(p.rowTotals[p.rowKeys.indexOf("华东")]).toBe(80);
    expect(valueOf(evaluateXlsxBuffer(buf), "D3")?.value).toBe(31);
  });
});
