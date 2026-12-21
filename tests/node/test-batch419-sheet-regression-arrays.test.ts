// 第 419 批守卫：电子表格回归数组函数 TREND/GROWTH/
// LINEST/LOGEST。多元最小二乘，known_y 单列/单行定自变量
// 方向，known_x 省略按 1..n，const/stats 口径同 Excel，
// 共线明示 #NUM!；结果保留行列尺寸供 INDEX 对齐，聚合
// 扁平收集，裸公式格无溢出明示 #VALUE!。
// 期望值手算核定（stats 例：y=3,5,8,9 对 x=1..4，斜率
// 2.1、截距 1、ssreg 22.05、ssresid 0.7、F 63）。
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
) {
  return evaluateWorkbook([{ name: "表1", cells }], definedNames, []);
}

function formulas(map: Record<string, string>): SheetInput["cells"] {
  return Object.entries(map).map(([ref, formula]) => ({
    ref, value: 0, formula,
  }));
}

const DATA: SheetInput["cells"] = [
  { ref: "B1", value: 1 }, { ref: "B2", value: 2 },
  { ref: "B3", value: 3 }, { ref: "B4", value: 4 },
  { ref: "C1", value: 3 }, { ref: "C2", value: 5 },
  { ref: "C3", value: 7 }, { ref: "C4", value: 9 },
];

describe("batch419 回归数组函数", () => {
  test("LINEST 单变量系数行、TREND 拟合与新 x 预测", () => {
    const r = run([...DATA, ...formulas({
      A1: "INDEX(LINEST(C1:C4,B1:B4),1)",
      A2: "INDEX(LINEST(C1:C4,B1:B4),2)",
      A3: "SUM(TREND(C1:C4,B1:B4))",
      A4: "INDEX(TREND(C1:C4,B1:B4,{5;6}),1)",
      A5: "INDEX(TREND(C1:C4,B1:B4,{5;6}),2)",
    })]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBeCloseTo(2, 12);
    expect(valueOf(r, "A2")?.value).toBeCloseTo(1, 12);
    expect(valueOf(r, "A3")?.value).toBeCloseTo(24, 12);
    expect(valueOf(r, "A4")?.value).toBeCloseTo(11, 12);
    expect(valueOf(r, "A5")?.value).toBeCloseTo(13, 12);
  });

  test("known_x 省略按 1..n、known_y 单行方向", () => {
    const r = run(formulas({
      A1: "INDEX(LINEST({2;4;6;8}),1)",
      A2: "INDEX(LINEST({2;4;6;8}),2)",
      A3: "SUM(TREND({2;4;6;8}))",
      A4: "INDEX(TREND({3,5,7,9},{1,2,3,4},{5,6}),1,2)",
      A5: "INDEX(LINEST({3,5,7,9},{1,2,3,4}),1)",
    }));
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBeCloseTo(2, 12);
    expect(valueOf(r, "A2")?.value).toBeCloseTo(0, 12);
    expect(valueOf(r, "A3")?.value).toBeCloseTo(20, 12);
    expect(valueOf(r, "A4")?.value).toBeCloseTo(13, 12);
    expect(valueOf(r, "A5")?.value).toBeCloseTo(2, 12);
  });

  test("多元回归系数按 m_k..m_1、b 序", () => {
    // y = 1 + 2*x1 + 3*x2。
    const r = run(formulas({
      A1: "INDEX(LINEST({3;5;6;8;10},{1,0;2,0;1,1;2,1;3,1}),1)",
      A2: "INDEX(LINEST({3;5;6;8;10},{1,0;2,0;1,1;2,1;3,1}),2)",
      A3: "INDEX(LINEST({3;5;6;8;10},{1,0;2,0;1,1;2,1;3,1}),3)",
      A4: "INDEX(TREND({3;5;6;8;10},{1,0;2,0;1,1;2,1;3,1},{4,1}),1)",
      A5: "COUNT(LINEST({3;5;6;8;10},{1,0;2,0;1,1;2,1;3,1}))",
    }));
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBeCloseTo(3, 12);
    expect(valueOf(r, "A2")?.value).toBeCloseTo(2, 12);
    expect(valueOf(r, "A3")?.value).toBeCloseTo(1, 12);
    expect(valueOf(r, "A4")?.value).toBeCloseTo(12, 12);
    expect(valueOf(r, "A5")?.value).toBe(3);
  });

  test("LINEST stats 五行口径", () => {
    const r = run(formulas({
      A1: "INDEX(LINEST({3;5;8;9},{1;2;3;4},TRUE,TRUE),1,1)",
      A2: "INDEX(LINEST({3;5;8;9},{1;2;3;4},TRUE,TRUE),2,1)",
      A3: "INDEX(LINEST({3;5;8;9},{1;2;3;4},TRUE,TRUE),2,2)",
      A4: "INDEX(LINEST({3;5;8;9},{1;2;3;4},TRUE,TRUE),3,1)",
      A5: "INDEX(LINEST({3;5;8;9},{1;2;3;4},TRUE,TRUE),3,2)",
      A6: "INDEX(LINEST({3;5;8;9},{1;2;3;4},TRUE,TRUE),4,1)",
      A7: "INDEX(LINEST({3;5;8;9},{1;2;3;4},TRUE,TRUE),4,2)",
      A8: "INDEX(LINEST({3;5;8;9},{1;2;3;4},TRUE,TRUE),5,1)",
      A9: "INDEX(LINEST({3;5;8;9},{1;2;3;4},TRUE,TRUE),5,2)",
    }));
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBeCloseTo(2.1, 12);
    expect(valueOf(r, "A2")?.value).toBeCloseTo(0.2645751311064591, 12);
    expect(valueOf(r, "A3")?.value).toBeCloseTo(0.724568837309472, 12);
    expect(valueOf(r, "A4")?.value).toBeCloseTo(0.9692307692307692, 12);
    expect(valueOf(r, "A5")?.value).toBeCloseTo(0.5916079783099616, 12);
    expect(valueOf(r, "A6")?.value).toBeCloseTo(63, 10);
    expect(valueOf(r, "A7")?.value).toBe(2);
    expect(valueOf(r, "A8")?.value).toBeCloseTo(22.05, 12);
    expect(valueOf(r, "A9")?.value).toBeCloseTo(0.7, 12);
  });

  test("const=FALSE 强制截距 0（指数为 b=1）", () => {
    const r = run(formulas({
      A1: "INDEX(LINEST({2;4;6},{1;2;3},FALSE),1)",
      A2: "INDEX(LINEST({2;4;6},{1;2;3},FALSE),2)",
      A3: "INDEX(TREND({3;6;9},{1;2;3},{4},FALSE),1)",
      A4: "INDEX(GROWTH({2;4;8},{1;2;3},{4},FALSE),1)",
      A5: "INDEX(LOGEST({2;4;8},{1;2;3},FALSE),2)",
    }));
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBeCloseTo(2, 12);
    expect(valueOf(r, "A2")?.value).toBe(0);
    expect(valueOf(r, "A3")?.value).toBeCloseTo(12, 12);
    expect(valueOf(r, "A4")?.value).toBeCloseTo(16, 12);
    expect(valueOf(r, "A5")?.value).toBeCloseTo(1, 12);
  });

  test("GROWTH/LOGEST 指数拟合与 stats", () => {
    const r = run(formulas({
      A1: "INDEX(GROWTH({2;4;8;16},{1;2;3;4},{5}),1)",
      A2: "SUM(GROWTH({2;4;8;16},{1;2;3;4}))",
      A3: "INDEX(LOGEST({2;4;8;16},{1;2;3;4}),1)",
      A4: "INDEX(LOGEST({2;4;8;16},{1;2;3;4}),2)",
      A5: "INDEX(LOGEST({2;4;8;16},{1;2;3;4},TRUE,TRUE),3,1)",
      A6: "INDEX(LOGEST({2;4;8;16},{1;2;3;4},TRUE,TRUE),4,2)",
    }));
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBeCloseTo(32, 10);
    expect(valueOf(r, "A2")?.value).toBeCloseTo(30, 10);
    expect(valueOf(r, "A3")?.value).toBeCloseTo(2, 12);
    expect(valueOf(r, "A4")?.value).toBeCloseTo(1, 12);
    expect(valueOf(r, "A5")?.value).toBeCloseTo(1, 12);
    expect(valueOf(r, "A6")?.value).toBe(2);
  });

  test("非数值观测整行忽略", () => {
    const r = run([
      { ref: "B1", value: 1 }, { ref: "B2", value: 2 },
      { ref: "B3", value: 3 }, { ref: "B4", value: 4 },
      { ref: "C1", value: 3 }, { ref: "C2", value: "x" },
      { ref: "C3", value: 7 }, { ref: "C4", value: 9 },
      ...formulas({
        A1: "INDEX(LINEST(C1:C4,B1:B4),1)",
        A2: "INDEX(LINEST(C1:C4,B1:B4),2)",
        A3: "INDEX(LINEST({3;5;7;9},{1;\"x\";3;4}),1)",
      }),
    ]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBeCloseTo(2, 12);
    expect(valueOf(r, "A2")?.value).toBeCloseTo(1, 12);
    expect(valueOf(r, "A3")?.value).toBeCloseTo(2, 12);
  });

  test("参数域与退化明示报错", () => {
    const r = run(formulas({
      A1: "SUM(LINEST({1;2;3},{1,2;2,4;3,6}))",
      A2: "SUM(GROWTH({2;0;8},{1;2;3}))",
      A3: "SUM(LINEST({1,2;3,4},{1;2}))",
      A4: "SUM(TREND({1;2;3},{1;2}))",
      A5: "SUM(TREND({3;5;7},{1;2;3},{\"x\"}))",
      A6: "SUM(LINEST({3;5},{1;2},TRUE,TRUE))",
      A7: "SUM(LINEST({3},{1,2}))",
      A8: "SUM(TREND({1;2;3},{1;2;3},{1,2}))",
    }));
    expect(valueOf(r, "A1")?.error).toBe("#NUM!");
    expect(valueOf(r, "A2")?.error).toBe("#NUM!");
    expect(valueOf(r, "A3")?.error).toBe("#VALUE!");
    expect(valueOf(r, "A4")?.error).toBe("#N/A");
    expect(valueOf(r, "A5")?.error).toBe("#VALUE!");
    expect(valueOf(r, "A6")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "A7")?.error).toBe("#NUM!");
    expect(valueOf(r, "A8")?.error).toBe("#N/A");
  });

  test("作运算对象、定义名、TYPE 与裸格无溢出", () => {
    const r = run([...DATA, ...formulas({
      A1: "SUM(LINEST(C1:C4,B1:B4)+1)",
      A2: "INDEX(趋势,2)",
      A3: "SUM(趋势)",
      A4: "TYPE(LINEST(C1:C4,B1:B4))",
      A5: "TREND(C1:C4,B1:B4)",
      A6: "COUNTIF(TREND(C1:C4,B1:B4),\">5\")",
    })], [{ name: "趋势", formula: "TREND(C1:C4,B1:B4)" }]);
    expect(valueOf(r, "A1")?.value).toBeCloseTo(5, 12);
    expect(valueOf(r, "A2")?.value).toBeCloseTo(5, 12);
    expect(valueOf(r, "A3")?.value).toBeCloseTo(24, 12);
    expect(valueOf(r, "A4")?.value).toBe(64);
    expect(valueOf(r, "A5")?.error).toBe("#VALUE!");
    expect(valueOf(r, "A6")?.value).toBe(2);
  });

  test("xlsx 公式原文接线", () => {
    const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
<row r="1"><c r="A1"><f>INDEX(LINEST(C1:C3,B1:B3),1)</f><v>0</v></c><c r="B1"><v>1</v></c><c r="C1"><v>3</v></c></row>
<row r="2"><c r="A2"><f>SUM(TREND(C1:C3,B1:B3))</f><v>0</v></c><c r="B2"><v>2</v></c><c r="C2"><v>5</v></c></row>
<row r="3"><c r="B3"><v>3</v></c><c r="C3"><v>7</v></c></row>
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
    expect(valueOf(r, "A1")?.value).toBeCloseTo(2, 12);
    expect(valueOf(r, "A2")?.value).toBeCloseTo(15, 12);
  });
});
