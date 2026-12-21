// 第 393 批守卫：电子表格交集运算符（空格，本地假表）。
// 覆盖：区域重叠聚合、空交集 #NULL!、整列/整行交集与
// COUNTBLANK 全尺寸、单区交集行列尺寸（INDEX/VLOOKUP/
// COUNTIF）、联合分配多区与 INDEX area_num、三维表集
// 交集、定义名交集与常量名明示、链式/括号交集、普通
// 空白不误认（运算符/逗号/函数调用间隔）、TYPE/ISREF/
// ISFORMULA 口径。期望值按 Excel 交集运算符口径核定。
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
        { ref: "A1", value: 1 }, { ref: "B1", value: 2 },
        { ref: "C1", value: 3 },
        { ref: "A2", value: 4 }, { ref: "B2", value: 5 },
        { ref: "C2", value: 6 },
        { ref: "A3", value: 7 }, { ref: "B3", value: 8 },
        { ref: "C3", value: 9 },
      ],
    },
    {
      name: "二月",
      cells: [
        { ref: "A1", value: 10 }, { ref: "B1", value: 20 },
        { ref: "A2", value: 40 }, { ref: "B2", value: 50 },
      ],
    },
    {
      name: "三月",
      cells: [
        { ref: "A1", value: 100 }, { ref: "B1", value: 200 },
        { ref: "A2", value: 400 }, { ref: "B2", value: 500 },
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

describe("batch393 交集运算符", () => {
  test("区域重叠聚合、单格交集、反序端点", () => {
    const r = book({
      D1: "SUM(一月!A1:C3 一月!B2:C3)",
      D2: "SUM(一月!B2:C3 一月!A1:C3)",
      D3: "SUM(一月!A1:C3 一月!B2)",
      D4: "AVERAGE(一月!A1:B3 一月!A2:C2)",
      D5: "MAX(一月!C3:A1 一月!B2:B3)",
    });
    expect(valueOf(r, "D1")?.value).toBe(5 + 6 + 8 + 9);
    expect(valueOf(r, "D2")?.value).toBe(28);
    expect(valueOf(r, "D3")?.value).toBe(5);
    expect(valueOf(r, "D4")?.value).toBe(4.5);
    expect(valueOf(r, "D5")?.value).toBe(8);
  });

  test("空交集 #NULL!（不重叠、异表、整列不交）", () => {
    const r = book({
      D1: "SUM(一月!A1:B2 一月!C1:D2)",
      D2: "SUM(一月!A1:B2 二月!A1:B2)",
      D3: "SUM(一月!A:A 一月!C:C)",
      D4: "SUM(一月!A1 一月!B1)",
      D5: "IFERROR(SUM(一月!A1 一月!B1),-1)",
    });
    for (const ref of ["D1", "D2", "D3", "D4"]) {
      expect(valueOf(r, ref)?.error).toBe("#NULL!");
    }
    expect(valueOf(r, "D5")?.value).toBe(-1);
  });

  test("整列/整行交集、COUNTBLANK 全尺寸", () => {
    const r = book({
      D1: "SUM(一月!A:C 一月!2:2)",
      D2: "SUM(一月!B:B 一月!A:C)",
      D3: "SUM(一月!1:3 一月!2:4)",
      D4: "COUNTBLANK(一月!A:C 一月!B:B)",
      D5: "COUNTBLANK(一月!A:A 一月!2:2)",
      D6: "SUM(一月!A:C 一月!B2:C3)",
    });
    expect(valueOf(r, "D1")?.value).toBe(4 + 5 + 6);
    expect(valueOf(r, "D2")?.value).toBe(2 + 5 + 8);
    expect(valueOf(r, "D3")?.value).toBe(45 - 6);
    // B 整列 1048576 格、3 格有值。
    expect(valueOf(r, "D4")?.value).toBe(1048576 - 3);
    expect(valueOf(r, "D5")?.value).toBe(0);
    expect(valueOf(r, "D6")?.value).toBe(28);
  });

  test("单区交集保留行列尺寸：INDEX/VLOOKUP/COUNTIF/MATCH", () => {
    const r = book({
      D1: "INDEX(一月!A1:C3 一月!B1:C3,2,2)",
      D2: "VLOOKUP(4,一月!A1:C3 一月!A1:B3,2,FALSE)",
      D3: "COUNTIF(一月!A1:C3 一月!B1:C3,\">5\")",
      D4: "MATCH(8,一月!A1:C3 一月!B1:B3,0)",
      D5: "SUMPRODUCT(一月!A1:B2 一月!A1:B3,一月!A1:B2)",
      D6: "INDEX(一月!A:C 一月!B:B,3,1)",
      D7: "INDEX(一月!A:C 一月!B:B,100,1)",
    });
    expect(valueOf(r, "D1")?.value).toBe(6);
    expect(valueOf(r, "D2")?.value).toBe(5);
    expect(valueOf(r, "D3")?.value).toBe(3);
    expect(valueOf(r, "D4")?.value).toBe(3);
    expect(valueOf(r, "D5")?.value).toBe(1 + 4 + 16 + 25);
    expect(valueOf(r, "D6")?.value).toBe(8);
    // 整列交集越过已用范围回空格 0，同整列引用口径。
    expect(valueOf(r, "D7")?.value).toBe(0);
  });

  test("联合分配：空区丢弃、多区聚合与 INDEX area_num", () => {
    const r = book({
      D1: "SUM((一月!A1:B2,一月!C1:C3) 一月!B2:C2)",
      D2: "INDEX((一月!A1:B2,一月!C1:C3) 一月!B2:C2,1,1,2)",
      D3: "SUM((一月!A1:A1,一月!C3:C3) 一月!B2:B2)",
      D4: "COUNTIF((一月!A1:B2,一月!C1:C3) 一月!B2:C2,\">0\")",
      D5: "SUM(一月!B2:C2 (一月!A1:B2,一月!C1:C3))",
    });
    expect(valueOf(r, "D1")?.value).toBe(5 + 6);
    expect(valueOf(r, "D2")?.value).toBe(6);
    // 两区都与 B2 不交，整体空交集。
    expect(valueOf(r, "D3")?.error).toBe("#NULL!");
    // 多区交集无单一尺寸，条件聚合明示不猜。
    expect(valueOf(r, "D4")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D5")?.value).toBe(11);
  });

  test("三维表集交集：表集取交、INDEX 按表序选区", () => {
    const r = book({
      D1: "SUM(一月:三月!A1:B2 二月:三月!B1:B2)",
      D2: "INDEX(一月:三月!A1:B2 二月:三月!B1:B2,2,1,1)",
      D3: "INDEX(一月:三月!A1:B2 二月:三月!B1:B2,2,1,2)",
      D4: "SUM(一月:二月!A1:B1 三月!A1:B1)",
      D5: "SUM(一月:三月!A1:B2 二月!A2:B2)",
    });
    // 二月 B 列 20+50、三月 B 列 200+500。
    expect(valueOf(r, "D1")?.value).toBe(770);
    expect(valueOf(r, "D2")?.value).toBe(50);
    expect(valueOf(r, "D3")?.value).toBe(500);
    expect(valueOf(r, "D4")?.error).toBe("#NULL!");
    expect(valueOf(r, "D5")?.value).toBe(40 + 50);
  });

  test("定义名交集、定义指向交集、常量名明示", () => {
    const sheets: SheetInput[] = [
      {
        name: "一月",
        cells: [
          { ref: "A1", value: 1 }, { ref: "B1", value: 2 },
          { ref: "A2", value: 4 }, { ref: "B2", value: 5 },
        ],
      },
      {
        name: "汇总",
        cells: [
          { ref: "D1", value: 0, formula: "SUM(全表 一月!B1:B2)" },
          { ref: "D2", value: 0, formula: "SUM(右列)" },
          { ref: "D3", value: 0, formula: "INDEX(右列,2,1)" },
          { ref: "D4", value: 0, formula: "SUM(常数 一月!A1:B2)" },
          { ref: "D5", value: 0, formula: "SUM(全表 右列)" },
        ],
      },
    ];
    const r = evaluateWorkbook(sheets, [
      { name: "全表", formula: "一月!A1:B2" },
      { name: "右列", formula: "一月!A1:B2 一月!B1:B2" },
      { name: "常数", formula: "42" },
    ]);
    expect(valueOf(r, "D1")?.value).toBe(7);
    expect(valueOf(r, "D2")?.value).toBe(7);
    expect(valueOf(r, "D3")?.value).toBe(5);
    expect(valueOf(r, "D4")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D5")?.value).toBe(7);
  });

  test("链式与括号交集、交集结合紧于四则", () => {
    const r = book({
      D1: "SUM(一月!A1:C3 一月!B1:C3 一月!C1:C3)",
      D2: "SUM((一月!A1:C3) (一月!B2:C3))",
      D3: "SUM(一月!A1:B2 一月!B2:C3)+100",
      D4: "SUM(一月!A1:C3 一月!B2:C3 一月!A1:B2)",
      D5: "SUM((一月!A1:C3 一月!B2:C3,一月!A1))",
    });
    expect(valueOf(r, "D1")?.value).toBe(3 + 6 + 9);
    expect(valueOf(r, "D2")?.value).toBe(28);
    expect(valueOf(r, "D3")?.value).toBe(105);
    expect(valueOf(r, "D4")?.value).toBe(5);
    expect(valueOf(r, "D5")?.value).toBe(29);
  });

  test("普通空白不误认交集", () => {
    const r = book({
      D1: "一月!A1 + 一月!B1",
      D2: "SUM( 一月!A1 , 一月!B1 )",
      D3: "SUM(一月!A1:B2) + SUM(一月!C1)",
      D4: "一月!A1 = 1",
      D5: "SUM(一月!A1:B2 5)",
      D6: "SUM(5 一月!A1)",
      D7: "-一月!A1 + 10",
    });
    expect(valueOf(r, "D1")?.value).toBe(3);
    expect(valueOf(r, "D2")?.value).toBe(3);
    expect(valueOf(r, "D3")?.value).toBe(15);
    expect(valueOf(r, "D4")?.value).toBe(true);
    expect(valueOf(r, "D5")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D6")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D7")?.value).toBe(9);
  });

  test("TYPE/ISREF/ISFORMULA 交集口径", () => {
    const sheets: SheetInput[] = [
      {
        name: "一月",
        cells: [
          { ref: "A1", value: 1 },
          { ref: "B2", value: 0, formula: "一月!A1+4" },
          { ref: "C3", value: 9 },
        ],
      },
      {
        name: "汇总",
        cells: [
          { ref: "D1", value: 0, formula: "TYPE(一月!A1:C3 一月!B2:C3)" },
          { ref: "D2", value: 0, formula: "ISREF(一月!A1:C3 一月!B2:C3)" },
          { ref: "D3", value: 0, formula: "ISFORMULA(一月!A1:C3 一月!B2:C3)" },
          { ref: "D4", value: 0, formula: "FORMULATEXT(一月!B1:C3 一月!B2:C3)" },
          { ref: "D5", value: 0, formula: "ISFORMULA(一月!A:C 一月!B:B)" },
          { ref: "D6", value: 0, formula: "ISFORMULA(一月!A1 一月!B2)" },
        ],
      },
    ];
    const r = evaluateWorkbook(sheets);
    expect(valueOf(r, "D1")?.value).toBe(64);
    expect(valueOf(r, "D2")?.value).toBe(true);
    expect(valueOf(r, "D3")?.value).toBe(true);
    expect(valueOf(r, "D4")?.value).toBe("=一月!A1+4");
    expect(valueOf(r, "D5")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D6")?.error).toBe("#NULL!");
  });
});
