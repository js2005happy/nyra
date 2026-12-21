// 第 417 批守卫：电子表格数组结果/数组参数函数。
// MODE.MULT/FREQUENCY/RANDARRAY 与数组条件 IF：结果保留
// 行列尺寸供 INDEX/条件聚合/SUMPRODUCT 对齐，聚合扁平
// 收集，定义名可指向，作运算对象逐元素照算；裸公式格
// 无溢出口径明示 #VALUE!。RANDARRAY 随机源可注入。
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
  options: Parameters<typeof evaluateWorkbook>[3] = {},
) {
  return evaluateWorkbook([{ name: "表1", cells }], definedNames, [], options);
}

function formulas(map: Record<string, string>): SheetInput["cells"] {
  return Object.entries(map).map(([ref, formula]) => ({
    ref, value: 0, formula,
  }));
}

const DATA: SheetInput["cells"] = [
  { ref: "B1", value: 1 }, { ref: "B2", value: 2 },
  { ref: "B3", value: 2 }, { ref: "B4", value: 3 },
  { ref: "B5", value: 3 }, { ref: "B6", value: "x" },
];

describe("batch417 数组结果/数组参数函数", () => {
  test("MODE.MULT 并列众数首次出现序、INDEX 取行", () => {
    const r = run([...DATA, ...formulas({
      A1: "INDEX(MODE.MULT(B1:B6),1)",
      A2: "INDEX(MODE.MULT(B1:B6),2)",
      A3: "SUM(MODE.MULT(B1:B6))",
      A4: "COUNT(MODE.MULT({5,5,5,1,1}))",
      A5: "INDEX(MODE.MULT({5,5,5,1,1}),1)",
    })]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(2);
    expect(valueOf(r, "A2")?.value).toBe(3);
    expect(valueOf(r, "A3")?.value).toBe(5);
    expect(valueOf(r, "A4")?.value).toBe(1);
    expect(valueOf(r, "A5")?.value).toBe(5);
  });

  test("MODE.MULT 无重复 #N/A、裸格无溢出 #VALUE!", () => {
    const r = run(formulas({
      A1: "SUM(MODE.MULT({1,2,3}))",
      A2: "MODE.MULT({1,1,2,2})",
      A3: "TYPE(MODE.MULT({1,1,2,2}))",
      A4: "ISREF(MODE.MULT({1,1}))",
    }));
    expect(valueOf(r, "A1")?.error).toBe("#N/A");
    expect(valueOf(r, "A2")?.error).toBe("#VALUE!");
    expect(valueOf(r, "A3")?.value).toBe(64);
    expect(valueOf(r, "A4")?.value).toBe(false);
  });

  test("FREQUENCY 分段计数含超界格", () => {
    const r = run([...DATA, ...formulas({
      A1: "INDEX(FREQUENCY(B1:B6,{1,2}),1)",
      A2: "INDEX(FREQUENCY(B1:B6,{1,2}),2)",
      A3: "INDEX(FREQUENCY(B1:B6,{1,2}),3)",
      A4: "SUM(FREQUENCY(B1:B6,{1,2}))",
      A5: "COUNT(FREQUENCY({1,5,9},{3,6}))",
    })]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(1);
    expect(valueOf(r, "A2")?.value).toBe(2);
    expect(valueOf(r, "A3")?.value).toBe(2);
    expect(valueOf(r, "A4")?.value).toBe(5);
    expect(valueOf(r, "A5")?.value).toBe(3);
  });

  test("FREQUENCY bins 未排序不替排序、裸格 #VALUE!", () => {
    const r = run(formulas({
      A1: "INDEX(FREQUENCY({1,2,3},{2,1}),1)",
      A2: "INDEX(FREQUENCY({1,2,3},{2,1}),2)",
      A3: "INDEX(FREQUENCY({1,2,3},{2,1}),3)",
      A4: "FREQUENCY({1,2},{1})",
      A5: "FREQUENCY({1,2})",
    }));
    expect(valueOf(r, "A1")?.value).toBe(2);
    expect(valueOf(r, "A2")?.value).toBe(0);
    // 最后一格数大于最后 bin 者：{2,3} 共 2。
    expect(valueOf(r, "A3")?.value).toBe(2);
    expect(valueOf(r, "A4")?.error).toBe("#VALUE!");
    expect(valueOf(r, "A5")?.error).toBe("#VALUE!");
  });

  test("RANDARRAY 注入随机源矩形与整数", () => {
    const seq = [0.1, 0.2, 0.3, 0.99];
    const r = run(formulas({
      A1: "INDEX(RANDARRAY(2,2,0,10,TRUE),1,1)",
      A2: "SUM(RANDARRAY(1,3,0,1))",
    }), [], { random: () => seq.shift() ?? 0.5 });
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(1);
    // A1 先抽 4 个（2×2），A2 再抽 3 个回退 0.5：合计 1.5。
    expect(valueOf(r, "A2")?.value).toBe(1.5);
  });

  test("RANDARRAY 参数域明示不猜", () => {
    const r = run(formulas({
      A1: "SUM(RANDARRAY(0))",
      A2: "SUM(RANDARRAY(1,1,5,1))",
      A3: "SUM(RANDARRAY(1,1,0.2,0.8,TRUE))",
      A4: "RANDARRAY(1)",
      A5: "SUM(RANDARRAY(2,2))",
    }), [], { random: () => 1 });
    expect(valueOf(r, "A1")?.error).toBe("#VALUE!");
    expect(valueOf(r, "A2")?.error).toBe("#VALUE!");
    expect(valueOf(r, "A3")?.error).toBe("#VALUE!");
    // 裸格先抽随机源，界外回值先于溢出口径报错。
    expect(valueOf(r, "A4")?.error).toBe("#NUM!");
    // 随机源回界外 1 明示 #NUM! 不钳制。
    expect(valueOf(r, "A5")?.error).toBe("#NUM!");
  });

  test("IF 数组条件逐元素选分支", () => {
    const r = run([...DATA, ...formulas({
      A1: "SUM(IF(B1:B5>1,B1:B5,0))",
      A2: "SUM(IF(B1:B5>1,10))",
      A3: "INDEX(IF(B1:B5>2,\"大\",\"小\"),4)",
      A4: "SUMPRODUCT(IF(B1:B5>1,B1:B5,0))",
      A5: "SUM(IF({TRUE,FALSE},{1,2},{10,20}))",
    })]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(10);
    expect(valueOf(r, "A2")?.value).toBe(40);
    expect(valueOf(r, "A3")?.value).toBe("大");
    expect(valueOf(r, "A4")?.value).toBe(10);
    expect(valueOf(r, "A5")?.value).toBe(21);
  });

  test("IF 标量条件惰性不变、分支数组回网格", () => {
    const r = run(formulas({
      A1: "IF(FALSE,1/0,2)",
      A2: "SUM(IF(TRUE,{1,2},0))",
      A3: "SUM(IF(FALSE,{1,2},{10,20}))",
      A4: "IF(TRUE,7)",
      A5: "SUM(IF({TRUE;FALSE},1,{10;20}))",
    }));
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(2);
    expect(valueOf(r, "A2")?.value).toBe(3);
    expect(valueOf(r, "A3")?.value).toBe(30);
    expect(valueOf(r, "A4")?.value).toBe(7);
    expect(valueOf(r, "A5")?.value).toBe(21);
  });

  test("数组结果作运算对象、定义名与条件聚合对齐", () => {
    const r = run([...DATA, ...formulas({
      A1: "SUM(MODE.MULT(B1:B5)+1)",
      A2: "INDEX(众数,2)",
      A3: "SUM(众数)",
      A4: "COUNTIF(FREQUENCY(B1:B5,{1,2}),\">=2\")",
      A5: "SUM(IF(B1:B5>1,B1:B5,0)*2)",
    })], [{ name: "众数", formula: "MODE.MULT(B1:B5)" }]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(7);
    expect(valueOf(r, "A2")?.value).toBe(3);
    expect(valueOf(r, "A3")?.value).toBe(5);
    expect(valueOf(r, "A4")?.value).toBe(2);
    expect(valueOf(r, "A5")?.value).toBe(20);
  });

  test("xlsx 公式原文接线", () => {
    const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
<row r="1"><c r="A1"><f>SUM(IF(B1:B3&gt;1,B1:B3,0))</f><v>0</v></c><c r="B1"><v>1</v></c></row>
<row r="2"><c r="A2"><f>INDEX(MODE.MULT(B1:B3),1)</f><v>0</v></c><c r="B2"><v>5</v></c></row>
<row r="3"><c r="B3"><v>5</v></c></row>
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
    expect(valueOf(r, "A1")?.value).toBe(10);
    expect(valueOf(r, "A2")?.value).toBe(5);
  });
});
