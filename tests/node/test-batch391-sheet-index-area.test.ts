// 第 391 批守卫：电子表格 INDEX area_num 与联合引用
// （本地假表）。覆盖：联合引用聚合扁平收集（含重叠重复
// 计）、INDEX 联合按区序选区与缺省区、三维引用按表序
// 选表（端点反序按工作簿表序）、area_num 越界/截断、
// 定义名指向联合/三维、整列联合与 COUNTBLANK 全尺寸、
// 联合区非引用明示、需要行列尺寸的函数对联合明示、
// TYPE/ISREF/ISFORMULA 口径、未选中区不求值与嵌套联合。
// 期望值按 Excel INDEX area_num / 联合引用口径核定。
import { describe, expect, test } from "bun:test";
import {
  evaluateWorkbook, type SheetInput,
} from "../../src/sheetCalc.ts";

function valueOf(
  r: ReturnType<typeof evaluateWorkbook>, ref: string, sheetName = "汇总",
) {
  return r.sheets.find((s) => s.name === sheetName)
    ?.cells.find((c) => c.ref === ref);
}

function book(formulas: Record<string, string>) {
  const sheets: SheetInput[] = [
    {
      name: "一月",
      cells: [
        { ref: "A1", value: 1 }, { ref: "A2", value: 2 },
        { ref: "B1", value: 10 }, { ref: "B2", value: 20 },
        { ref: "C1", value: 100 }, { ref: "C2", value: 200 },
      ],
    },
    {
      name: "二月",
      cells: [
        { ref: "A1", value: 3 }, { ref: "A2", value: 4 },
        { ref: "B1", value: 30 }, { ref: "B2", value: 40 },
      ],
    },
    {
      name: "三月",
      cells: [
        { ref: "A1", value: 5 }, { ref: "A2", value: 6 },
        { ref: "B1", value: 50 }, { ref: "B2", value: 60 },
      ],
    },
    {
      name: "汇总",
      cells: Object.entries(formulas).map(([ref, formula]) => ({
        ref, value: 0, formula,
      })),
    },
  ];
  return evaluateWorkbook(sheets);
}

describe("batch391 INDEX area_num 与联合引用", () => {
  test("联合引用聚合扁平收集、重叠重复计", () => {
    const r = book({
      D1: "SUM((一月!A1:A2,一月!C1:C2))",
      D2: "COUNT((一月!A1:B2,一月!C1:C2))",
      D3: "MAX((一月!A1:A2,一月!B1:B2))",
      D4: "SUM((一月!A1:A2,一月!A2:B2))",
      D5: "AVERAGE((一月!A1,一月!C2))",
    });
    expect(valueOf(r, "D1")?.value).toBe(303);
    expect(valueOf(r, "D2")?.value).toBe(6);
    expect(valueOf(r, "D3")?.value).toBe(20);
    // A2 在两区都出现，按 Excel 联合口径重复计。
    expect(valueOf(r, "D4")?.value).toBe(1 + 2 + 2 + 20);
    expect(valueOf(r, "D5")?.value).toBe(100.5);
  });

  test("INDEX 联合按区序选区、缺省第一区", () => {
    const r = book({
      D1: "INDEX((一月!A1:B2,一月!C1:C2),2,1,2)",
      D2: "INDEX((一月!A1:B2,一月!C1:C2),2,2)",
      D3: "INDEX((一月!A1,一月!B2,一月!C2),1,1,3)",
      D4: "INDEX((一月!A1:A2,一月!C1:C2),2,1,1)",
      D5: "INDEX((一月!A1:B2,二月!A1:B2),1,2,2)",
    });
    expect(valueOf(r, "D1")?.value).toBe(200);
    expect(valueOf(r, "D2")?.value).toBe(20);
    expect(valueOf(r, "D3")?.value).toBe(200);
    expect(valueOf(r, "D4")?.value).toBe(2);
    expect(valueOf(r, "D5")?.value).toBe(30);
  });

  test("INDEX 三维引用按表序选表", () => {
    const r = book({
      D1: "INDEX(一月:三月!A1:B2,2,2,2)",
      D2: "INDEX(一月:三月!A1:B2,1,1)",
      D3: "INDEX(三月:一月!A1:B2,1,1,3)",
      D4: "INDEX(一月:三月!B1,1,1,3)",
      D5: "INDEX(一月!A1:三月!B2,2,1,2)",
    });
    expect(valueOf(r, "D1")?.value).toBe(40);
    expect(valueOf(r, "D2")?.value).toBe(1);
    // 端点反序按工作簿表序展开，第三区仍是三月。
    expect(valueOf(r, "D3")?.value).toBe(5);
    expect(valueOf(r, "D4")?.value).toBe(50);
    expect(valueOf(r, "D5")?.value).toBe(4);
  });

  test("area_num 越界 #REF!、小数截断", () => {
    const r = book({
      D1: "INDEX((一月!A1:B2,一月!C1:C2),1,1,3)",
      D2: "INDEX((一月!A1:B2,一月!C1:C2),1,1,0)",
      D3: "INDEX(一月:三月!A1:B2,1,1,4)",
      D4: "INDEX(一月!A1:B2,1,1,2)",
      D5: "INDEX((一月!A1:B2,一月!C1:C2),1,1,1.9)",
      D6: "INDEX((一月!A1:B2,一月!C1:C2),1,1,-1)",
    });
    for (const ref of ["D1", "D2", "D3", "D4", "D6"]) {
      expect(valueOf(r, ref)?.error).toBe("#REF!");
    }
    expect(valueOf(r, "D5")?.value).toBe(1);
  });

  test("定义名指向联合/三维，INDEX 按区选", () => {
    const sheets: SheetInput[] = [
      { name: "一月", cells: [{ ref: "A1", value: 1 }, { ref: "B1", value: 10 }] },
      { name: "二月", cells: [{ ref: "A1", value: 2 }, { ref: "B1", value: 20 }] },
      {
        name: "汇总",
        cells: [
          { ref: "D1", value: 0, formula: "SUM(两区)" },
          { ref: "D2", value: 0, formula: "INDEX(两区,1,1,2)" },
          { ref: "D3", value: 0, formula: "INDEX(全年,1,2,2)" },
          { ref: "D4", value: 0, formula: "SUM(全年)" },
        ],
      },
    ];
    const r = evaluateWorkbook(sheets, [
      { name: "两区", formula: "(一月!A1:B1,二月!A1:B1)" },
      { name: "全年", formula: "一月:二月!A1:B1" },
    ]);
    expect(valueOf(r, "D1")?.value).toBe(33);
    expect(valueOf(r, "D2")?.value).toBe(2);
    expect(valueOf(r, "D3")?.value).toBe(20);
    expect(valueOf(r, "D4")?.value).toBe(33);
  });

  test("整列联合聚合、COUNTBLANK 全尺寸、INDEX 整列选区", () => {
    const r = book({
      D1: "SUM((一月!A:A,一月!C:C))",
      D2: "COUNTBLANK((一月!A:A,一月!C:C))",
      D3: "INDEX((一月!A:A,一月!C:C),2,1,2)",
      D4: "INDEX(一月:三月!A:A,2,1,3)",
      D5: "COUNTBLANK((一月!A1:B2,一月!C1:C2))",
    });
    expect(valueOf(r, "D1")?.value).toBe(303);
    expect(valueOf(r, "D2")?.value).toBe(2 * 1048576 - 4);
    expect(valueOf(r, "D3")?.value).toBe(200);
    expect(valueOf(r, "D4")?.value).toBe(6);
    expect(valueOf(r, "D5")?.value).toBe(0);
  });

  test("联合区非引用明示 #VALUE!", () => {
    const r = book({
      D1: "SUM((一月!A1:A2,5))",
      D2: "INDEX((一月!A1:B2,5),1,1,2)",
      D3: "SUM((一月!A1:A2,\"x\"))",
      D4: "(一月!A1,一月!B1)+1",
    });
    for (const ref of ["D1", "D2", "D3", "D4"]) {
      expect(valueOf(r, ref)?.error).toBe("#VALUE!");
    }
  });

  test("需要行列尺寸的函数对联合明示不支持", () => {
    const r = book({
      D1: "COUNTIF((一月!A1:A2,一月!C1:C2),\">1\")",
      D2: "VLOOKUP(1,(一月!A1:B2,一月!C1:C2),2)",
      D3: "SUMPRODUCT((一月!A1:A2,一月!C1:C2))",
      D4: "MATCH(100,(一月!A1:A2,一月!C1:C2),0)",
    });
    for (const ref of ["D1", "D2", "D3", "D4"]) {
      expect(valueOf(r, ref)?.error).toBe("#VALUE!");
      expect(valueOf(r, ref)?.detail).toContain("联合引用");
    }
  });

  test("TYPE/ISREF/ISFORMULA 联合口径", () => {
    const r = book({
      D1: "TYPE((一月!A1:A2,一月!C1:C2))",
      D2: "ISREF((一月!A1,一月!B1))",
      D3: "ISREF((一月!A1,5))",
      D4: "ISFORMULA((一月!A1,一月!B1))",
      D5: "ISREF(5)",
    });
    expect(valueOf(r, "D1")?.value).toBe(64);
    expect(valueOf(r, "D2")?.value).toBe(true);
    expect(valueOf(r, "D3")?.value).toBe(false);
    expect(valueOf(r, "D4")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D5")?.value).toBe(false);
  });

  test("未选中区不求值、嵌套联合扁平", () => {
    const sheets: SheetInput[] = [
      {
        name: "一月",
        cells: [
          { ref: "A1", value: 1 }, { ref: "A2", value: 2 },
          { ref: "C1", value: 0, formula: "1/0" },
          { ref: "E1", value: 1000 },
        ],
      },
      {
        name: "汇总",
        cells: [
          { ref: "D1", value: 0, formula: "INDEX((一月!A1:A2,一月!C1),1,1,1)" },
          { ref: "D2", value: 0, formula: "SUM((一月!A1:A2,一月!C1))" },
          { ref: "D3", value: 0, formula: "SUM(((一月!A1:A2,一月!E1),一月!A1))" },
          { ref: "D4", value: 0, formula: "INDEX(((一月!A1:A2,一月!E1),一月!A1),1,1,2)" },
        ],
      },
    ];
    const r = evaluateWorkbook(sheets);
    expect(valueOf(r, "D1")?.value).toBe(1);
    expect(valueOf(r, "D2")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "D3")?.value).toBe(1004);
    expect(valueOf(r, "D4")?.value).toBe(1000);
  });
});
