// 第 413 批守卫：电子表格数组常量 {1,2;3,4}。覆盖：
// 聚合扁平收集与元素口径（正负号/百分号/文本/布尔）、
// INDEX/VLOOKUP/HLOOKUP/MATCH/XLOOKUP 行列尺寸、条件
// 聚合与 SUMPRODUCT/成对统计对齐、定义名指向数组常量、
// TYPE/ISREF 与文本拼接、错误元素整组传播与 AGGREGATE
// 忽略错误逐元素收集、形状不合明示（列数不一致/引用/
// 空元素/嵌套/未闭合）、数组运算与标量结果明示不支持、
// 与区域/标量混用、xlsx 公式原文接线。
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
  return evaluateWorkbook([{ name: "表1", cells }], definedNames);
}

function formulas(map: Record<string, string>): SheetInput["cells"] {
  return Object.entries(map).map(([ref, formula]) => ({
    ref, value: 0, formula,
  }));
}

describe("batch413 数组常量", () => {
  test("聚合扁平收集与元素口径", () => {
    const r = run(formulas({
      A1: "SUM({1,2;3,4})",
      A2: "AVERAGE({2,4})",
      A3: "MAX({1;9;3})",
      A4: "SUM({-1,50%;TRUE,\"x\"})",
      A5: "SUM({\"1\",2})",
      A6: "COUNT({1,\"x\";TRUE,2})",
      A7: "COUNTA({1,\"\"})",
      A8: "COUNTBLANK({1,\"\"})",
      A9: "AND({TRUE,TRUE})",
      A10: "SUM({1e2,.5})",
    }));
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(10);
    expect(valueOf(r, "A2")?.value).toBe(3);
    expect(valueOf(r, "A3")?.value).toBe(9);
    // 区域口径：布尔与文本元素在 SUM 里忽略。
    expect(valueOf(r, "A4")?.value).toBe(-0.5);
    expect(valueOf(r, "A5")?.value).toBe(2);
    expect(valueOf(r, "A6")?.value).toBe(2);
    expect(valueOf(r, "A7")?.value).toBe(1);
    expect(valueOf(r, "A8")?.value).toBe(1);
    expect(valueOf(r, "A9")?.value).toBe(true);
    expect(valueOf(r, "A10")?.value).toBe(100.5);
  });

  test("INDEX/VLOOKUP/HLOOKUP/MATCH/XLOOKUP 保留行列尺寸", () => {
    const r = run(formulas({
      A1: "INDEX({1,2;3,4},2,1)",
      A2: "INDEX({10,20,30},2)",
      A3: "INDEX({10;20;30},2)",
      A4: "VLOOKUP(2,{1,\"a\";2,\"b\"},2,FALSE)",
      A5: "HLOOKUP(2,{1,2;\"a\",\"b\"},2,FALSE)",
      A6: "MATCH(\"b\",{\"a\",\"b\"},0)",
      A7: "XLOOKUP(2,{1,2},{\"a\",\"b\"})",
      A8: "LOOKUP(2,{1,2,3;10,20,30})",
      A9: "INDEX({1,2;3,4},3,1)",
    }));
    expect(valueOf(r, "A1")?.value).toBe(3);
    expect(valueOf(r, "A2")?.value).toBe(20);
    expect(valueOf(r, "A3")?.value).toBe(20);
    expect(valueOf(r, "A4")?.value).toBe("b");
    expect(valueOf(r, "A5")?.value).toBe("b");
    expect(valueOf(r, "A6")?.value).toBe(2);
    expect(valueOf(r, "A7")?.value).toBe("b");
    expect(valueOf(r, "A8")?.value).toBe(20);
    expect(valueOf(r, "A9")?.error).toBe("#REF!");
  });

  test("条件聚合与 SUMPRODUCT/成对统计对齐", () => {
    const r = run(formulas({
      A1: "COUNTIF({1,2,2},2)",
      A2: "SUMIFS({10,20,30},{1,2,3},\">1\")",
      A3: "SUMIF({1,2,3},\">1\",{10,20})",
      A4: "SUMPRODUCT({1,2},{3,4})",
      A5: "SUMPRODUCT({1,2;3,4},{1,0;0,1})",
      A6: "CORREL({1,2,3},{2,4,6})",
      A7: "SUMPRODUCT({1,2},{3,4,5})",
    }));
    expect(valueOf(r, "A1")?.value).toBe(2);
    expect(valueOf(r, "A2")?.value).toBe(50);
    // 求和区短于条件区：自左上角锚定，超出位置按空格计。
    expect(valueOf(r, "A3")?.value).toBe(20);
    expect(valueOf(r, "A4")?.value).toBe(11);
    expect(valueOf(r, "A5")?.value).toBe(5);
    expect(valueOf(r, "A6")?.value).toBe(1);
    expect(valueOf(r, "A7")?.error).toBe("#VALUE!");
  });

  test("定义名指向数组常量", () => {
    const r = run(formulas({
      A1: "SUM(常量)",
      A2: "INDEX(常量,2,2)",
      A3: "COUNTIF(常量,\">2\")",
    }), [{ name: "常量", formula: "{1,2;3,4}" }]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(10);
    expect(valueOf(r, "A2")?.value).toBe(4);
    expect(valueOf(r, "A3")?.value).toBe(2);
  });

  test("TYPE/ISREF 与文本拼接", () => {
    const r = run(formulas({
      A1: "TYPE({1,2})",
      A2: "TYPE({1,#N/A})",
      A3: "ISREF({1,2})",
      A4: "TEXTJOIN(\"-\",TRUE,{\"a\",\"b\"})",
      A5: "CONCAT({\"a\",\"b\";\"c\",\"d\"})",
    }));
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(64);
    expect(valueOf(r, "A2")?.value).toBe(64);
    expect(valueOf(r, "A3")?.value).toBe(false);
    expect(valueOf(r, "A4")?.value).toBe("a-b");
    expect(valueOf(r, "A5")?.value).toBe("abcd");
  });

  test("错误元素整组传播，AGGREGATE 忽略错误逐元素收集", () => {
    const r = run(formulas({
      A1: "SUM({1,#N/A})",
      A2: "INDEX({1,#N/A},1)",
      A3: "IFERROR(SUM({1,#DIV/0!}),7)",
      A4: "AGGREGATE(9,6,{1,#N/A,3})",
      A5: "AGGREGATE(9,4,{1,#N/A,3})",
      A6: "AGGREGATE(3,6,{1,#N/A,\"x\"})",
      A7: "SUBTOTAL(9,{1,2,3})",
    }));
    expect(valueOf(r, "A1")?.error).toBe("#N/A");
    // 未做逐元素错误值：选非错误元素同样传播（同区域错误格口径）。
    expect(valueOf(r, "A2")?.error).toBe("#N/A");
    expect(valueOf(r, "A3")?.value).toBe(7);
    expect(valueOf(r, "A4")?.value).toBe(4);
    expect(valueOf(r, "A5")?.error).toBe("#N/A");
    expect(valueOf(r, "A6")?.value).toBe(2);
    expect(valueOf(r, "A7")?.value).toBe(6);
  });

  test("形状不合明示报错不猜", () => {
    const r = run(formulas({
      A1: "SUM({1,2;3})",
      A2: "SUM({A1,2})",
      A3: "SUM({1,,2})",
      A4: "SUM({{1,2}})",
      A5: "SUM({1,2)",
      A6: "SUM({SUM(1),2})",
      A7: "SUM({})",
      A8: "SUM({1;})",
      A9: "SUM({-\"x\"})",
    }));
    for (const ref of ["A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8", "A9"]) {
      expect(valueOf(r, ref)?.error).toBe("#VALUE!");
    }
  });

  test("标量结果明示不支持，数组运算第 415 批已做", () => {
    const r = run(formulas({
      A1: "{1,2}+1",
      A2: "{1,2}",
      A3: "SUM({1,2}*{3,4})",
      A4: "@{1;2;3}",
    }));
    // 数组结果落单格无溢出口径，明示 #VALUE!；聚合内照算。
    for (const ref of ["A1", "A2", "A4"]) {
      expect(valueOf(r, ref)?.error).toBe("#VALUE!");
    }
    expect(valueOf(r, "A3")?.value).toBe(11);
  });

  test("与区域/标量混用、空白不敏感", () => {
    const r = run([
      { ref: "B1", value: 10 },
      { ref: "B2", value: 20 },
      ...formulas({
        A1: "SUM({1,2},B1:B2,5)",
        A2: "SUM( { 1 , 2 ; 3 , 4 } )",
        A3: "SUM({1,2;3,4},5)",
      }),
    ]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(38);
    expect(valueOf(r, "A2")?.value).toBe(10);
    expect(valueOf(r, "A3")?.value).toBe(15);
  });

  test("xlsx 公式原文接线", () => {
    const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
<row r="1"><c r="A1"><f>SUM({1,2;3,4})</f><v>0</v></c><c r="B1"><f>INDEX({1,2;3,4},2,2)</f><v>0</v></c></row>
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
    expect(valueOf(r, "B1")?.value).toBe(4);
  });
});
