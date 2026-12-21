// 第 415 批守卫：电子表格数组运算。覆盖：四则/幂/百分/
// 一元逐元素、标量与单行/单列广播、区域运算与比较计数
// （-- 经典写法）、拼接、结果行列尺寸（INDEX/VLOOKUP/
// COUNTIF/SUMPRODUCT/成对统计/SUMIF 锚定）、定义名指向
// 数组常量与运算表达式、尺寸对不上 #N/A 与错误整组传播、
// 整列/整行明示 #VALUE! 与标量结果无溢出、结构化引用
// 本行单格标量与整列运算、xlsx 公式原文接线。
import { describe, expect, test } from "bun:test";
import { createZip } from "../../src/office.ts";
import { evaluateXlsxBuffer } from "../../src/officeEdit.ts";
import {
  evaluateWorkbook, type SheetInput,
} from "../../src/sheetCalc.ts";

function valueOf(
  r: ReturnType<typeof evaluateWorkbook>, ref: string, sheetName = "表1",
) {
  return r.sheets.find((s) => s.name === sheetName)?.cells.find((c) => c.ref === ref);
}

function run(
  cells: SheetInput["cells"],
  definedNames: Parameters<typeof evaluateWorkbook>[1] = [],
  tables: Parameters<typeof evaluateWorkbook>[2] = [],
) {
  return evaluateWorkbook([{ name: "表1", cells }], definedNames, tables);
}

function formulas(map: Record<string, string>): SheetInput["cells"] {
  return Object.entries(map).map(([ref, formula]) => ({
    ref, value: 0, formula,
  }));
}

describe("batch415 数组运算", () => {
  test("四则/幂/百分/一元逐元素", () => {
    const r = run(formulas({
      A1: "SUM({1,2}*{3,4})",
      A2: "SUM({1,2}+10)",
      A3: "SUM({2,3}^2)",
      A4: "SUM({50,100}%)",
      A5: "SUM(-{1,-2})",
      A6: "SUM({10,20}/4)",
      A7: "SUM({5,5}-{1,2})",
      A8: "MAX({1,9,3}-1)",
    }));
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(11);
    expect(valueOf(r, "A2")?.value).toBe(23);
    expect(valueOf(r, "A3")?.value).toBe(13);
    expect(valueOf(r, "A4")?.value).toBe(1.5);
    expect(valueOf(r, "A5")?.value).toBe(1);
    expect(valueOf(r, "A6")?.value).toBe(7.5);
    expect(valueOf(r, "A7")?.value).toBe(7);
    expect(valueOf(r, "A8")?.value).toBe(8);
  });

  test("标量与单行/单列广播", () => {
    const r = run([
      { ref: "B1", value: 1 },
      { ref: "B2", value: 2 },
      { ref: "B3", value: 3 },
      ...formulas({
        A1: "SUM({1;2}+{10,20})",
        A2: "INDEX({1;2}+{10,20},2,2)",
        A3: "SUM({1,2;3,4}+{100;200})",
        A4: "SUM(B1:B3+1)",
        A5: "SUM(2*{1,2;3,4})",
      }),
    ]);
    expect(r.errors).toEqual([]);
    // {11,21;12,22} 合计 66。
    expect(valueOf(r, "A1")?.value).toBe(66);
    expect(valueOf(r, "A2")?.value).toBe(22);
    expect(valueOf(r, "A3")?.value).toBe(610);
    expect(valueOf(r, "A4")?.value).toBe(9);
    expect(valueOf(r, "A5")?.value).toBe(20);
  });

  test("区域运算与比较计数", () => {
    const r = run([
      { ref: "B1", value: 1 },
      { ref: "B2", value: 5 },
      { ref: "B3", value: 3 },
      { ref: "C1", value: 10 },
      { ref: "C2", value: 20 },
      { ref: "C3", value: 30 },
      ...formulas({
        A1: "SUMPRODUCT(--(B1:B3>2))",
        A2: "SUM(B1:B3*C1:C3)",
        A3: "SUMPRODUCT((B1:B3>2)*B1:B3)",
        A4: "SUM({1,2}>=2)",
        A5: "SUMPRODUCT(--(B1:B3>=3),C1:C3)",
      }),
    ]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(2);
    expect(valueOf(r, "A2")?.value).toBe(200);
    expect(valueOf(r, "A3")?.value).toBe(8);
    // 布尔元素在 SUM 里按区域口径忽略（同 Excel）。
    expect(valueOf(r, "A4")?.value).toBe(0);
    expect(valueOf(r, "A5")?.value).toBe(50);
  });

  test("拼接与文本比较逐元素", () => {
    const r = run(formulas({
      A1: "TEXTJOIN(\"-\",TRUE,{\"a\",\"b\"}&\"x\")",
      A2: "SUMPRODUCT(--({\"a\",\"b\"}=\"a\"))",
      A3: "INDEX({\"a\";\"b\"}&\"!\",2)",
      A4: "CONCAT({\"a\",\"b\"}&{1,2})",
    }));
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe("ax-bx");
    expect(valueOf(r, "A2")?.value).toBe(1);
    expect(valueOf(r, "A3")?.value).toBe("b!");
    expect(valueOf(r, "A4")?.value).toBe("a1b2");
  });

  test("结果保留行列尺寸供查找/条件聚合对齐", () => {
    const r = run(formulas({
      A1: "INDEX({1,2;3,4}+10,2,1)",
      A2: "VLOOKUP(3,{1,2;3,4}+0,2,FALSE)",
      A3: "COUNTIF({1,2,3}+1,\">2\")",
      A4: "SUMPRODUCT({1,2}+1,{1,1})",
      A5: "CORREL({1,2,3}+1,{2,4,6})",
      A6: "SUMIF({1,2,3},\">1\",{10,20}+5)",
      A7: "MATCH(4,{1,2,3}+1,0)",
    }));
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(13);
    expect(valueOf(r, "A2")?.value).toBe(4);
    expect(valueOf(r, "A3")?.value).toBe(2);
    expect(valueOf(r, "A4")?.value).toBe(5);
    expect(valueOf(r, "A5")?.value).toBe(1);
    // 求和区运算结果短于条件区：自左上角锚定，超出按空格。
    expect(valueOf(r, "A6")?.value).toBe(25);
    expect(valueOf(r, "A7")?.value).toBe(3);
  });

  test("定义名指向数组常量与运算表达式", () => {
    const r = run(formulas({
      A1: "SUM(常量+1)",
      A2: "INDEX(常量*2,2,2)",
      A3: "SUM(增)",
      A4: "INDEX(增,2)",
    }), [
      { name: "常量", formula: "{1,2;3,4}" },
      { name: "增", formula: "{1,2}+10" },
    ]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(14);
    expect(valueOf(r, "A2")?.value).toBe(8);
    expect(valueOf(r, "A3")?.value).toBe(23);
    expect(valueOf(r, "A4")?.value).toBe(12);
  });

  test("尺寸对不上 #N/A，错误整组传播", () => {
    const r = run([
      { ref: "B1", value: 1 },
      { ref: "B2", value: 2 },
      { ref: "B3", value: 3 },
      { ref: "C1", value: 10 },
      { ref: "C2", value: 20 },
      ...formulas({
        A1: "SUM({1,2}+{1,2,3})",
        A2: "SUM(B1:B3*C1:C2)",
        A3: "SUM({1,2}/0)",
        A4: "IFERROR(SUM({1,2}+{1,2,3}),7)",
        A5: "SUM({1,\"x\"}+1)",
      }),
    ]);
    // 超出位置同 Excel 为 #N/A；未做逐元素错误值，整组传播。
    expect(valueOf(r, "A1")?.error).toBe("#N/A");
    expect(valueOf(r, "A2")?.error).toBe("#N/A");
    expect(valueOf(r, "A3")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "A4")?.value).toBe(7);
    expect(valueOf(r, "A5")?.error).toBe("#VALUE!");
  });

  test("整列/整行明示不猜，标量结果无溢出", () => {
    const r = run([
      { ref: "Z1", value: 1 },
      ...formulas({
        A1: "SUM(Z:Z+1)",
        A2: "SUM(9:9+1)",
        A3: "{1,2}+1",
        A4: "TYPE({1,2}+1)",
        A5: "TYPE(1+1)",
        A6: "SUM({1,2}+1,5)",
      }),
    ]);
    // 整列/整行概念尺寸过大，不按已用范围展开猜结果。
    expect(valueOf(r, "A1")?.error).toBe("#VALUE!");
    expect(valueOf(r, "A2")?.error).toBe("#VALUE!");
    expect(valueOf(r, "A3")?.error).toBe("#VALUE!");
    expect(valueOf(r, "A4")?.value).toBe(64);
    expect(valueOf(r, "A5")?.value).toBe(1);
    expect(valueOf(r, "A6")?.value).toBe(10);
  });

  test("结构化引用本行单格标量、整列运算", () => {
    const r = run([
      { ref: "B1", value: "名称" },
      { ref: "C1", value: "值" },
      { ref: "B2", value: "a" },
      { ref: "C2", value: 5 },
      { ref: "B3", value: "b" },
      { ref: "C3", value: 7 },
      ...formulas({
        D2: "表格1[@值]+1",
        A1: "SUM(表格1[值]*2)",
        A2: "SUMPRODUCT(--(表格1[值]>6))",
      }),
    ], [], [{ name: "表格1", sheet: "表1", ref: "B1:C3" }]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "D2")?.value).toBe(6);
    expect(valueOf(r, "A1")?.value).toBe(24);
    expect(valueOf(r, "A2")?.value).toBe(1);
  });

  test("xlsx 公式原文接线", () => {
    const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
<row r="1"><c r="A1"><f>SUM({1,2}*{3,4})</f><v>0</v></c><c r="B1"><v>1</v></c></row>
<row r="2"><c r="A2"><f>SUMPRODUCT(--(B1:B3&gt;2))</f><v>0</v></c><c r="B2"><v>5</v></c></row>
<row r="3"><c r="B3"><v>3</v></c></row>
</sheetData></worksheet>`;
    const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="表1" sheetId="1" r:id="rId1"/></sheets></workbook>`;
    const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
    const buf = createZip([
      { name: "xl/workbook.xml", data: new TextEncoder().encode(workbookXml) },
      { name: "xl/_rels/workbook.xml.rels", data: new TextEncoder().encode(relsXml) },
      { name: "xl/worksheets/sheet1.xml", data: new TextEncoder().encode(sheetXml) },
    ]);
    const r = evaluateXlsxBuffer(buf);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(11);
    expect(valueOf(r, "A2")?.value).toBe(2);
  });
});
