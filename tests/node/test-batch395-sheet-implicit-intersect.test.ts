// 第 395 批守卫：电子表格隐式交集 @ 运算符（本地假表）。
// 覆盖：单列按公式行/单行按公式列/二维行列交点、行列
// 落在区域外 #VALUE!、整列/整行、跨表、定义名（指向
// 区域与指向 @）、联合/交集多区命中口径、@ 标量与标量
// 函数透传、@@ 与百分号/一元负号、被引用公式格用自己
// 的行列、自引用 #CYCLE!、TYPE/ISREF/ISFORMULA 口径。
// 期望值按 Excel 隐式交集口径核定。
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

function book(
  formulas: Record<string, string>,
  names: { name: string; formula: string }[] = [],
) {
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
        { ref: "E2", value: 0, formula: "SUM(A1:C1)" },
      ],
    },
    {
      name: "汇总",
      cells: Object.entries(formulas).map(([ref, formula]) => ({
        ref, value: 0, formula,
      })),
    },
  ];
  return evaluateWorkbook(sheets, names);
}

describe("batch395 隐式交集 @", () => {
  test("单列按公式行、单行按公式列、二维交点", () => {
    const r = book({
      D1: "@一月!A1:A3",
      D2: "@一月!A1:A3",
      D3: "@一月!A1:A3",
      A5: "@一月!A1:C1",
      B5: "@一月!A1:C1",
      C5: "@一月!A1:C1",
      B7: "@一月!A1:C3",
      // 二维区域：公式在 B2 时取 B2 本格语义（跨表不自引）
      B2: "@一月!A1:C3",
      // 单格区域即该格，与公式位置无关
      D9: "@一月!B2:B2",
    });
    expect(valueOf(r, "D1")?.value).toBe(1);
    expect(valueOf(r, "D2")?.value).toBe(4);
    expect(valueOf(r, "D3")?.value).toBe(7);
    expect(valueOf(r, "A5")?.value).toBe(1);
    expect(valueOf(r, "B5")?.value).toBe(2);
    expect(valueOf(r, "C5")?.value).toBe(3);
    // B7 行 7 在 A1:C3 外
    expect(valueOf(r, "B7")?.error).toBe("#VALUE!");
    expect(valueOf(r, "B2")?.value).toBe(5);
    expect(valueOf(r, "D9")?.value).toBe(5);
  });

  test("行/列落在区域外 #VALUE!，IFERROR 可接", () => {
    const r = book({
      D5: "@一月!A1:A3",
      E1: "@一月!A1:C1",
      D6: "IFERROR(@一月!A1:A3,-1)",
      A9: "@一月!B1:C3",
    });
    expect(valueOf(r, "D5")?.error).toBe("#VALUE!");
    // E1 列 5 在 A1:C1 外
    expect(valueOf(r, "E1")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D6")?.value).toBe(-1);
    // A9 行列都外
    expect(valueOf(r, "A9")?.error).toBe("#VALUE!");
  });

  test("整列/整行与跨表", () => {
    const r = book({
      D2: "@一月!A:A",
      D3: "@一月!B:B",
      B8: "@一月!2:2",
      C8: "@一月!2:2",
      // 本表整列：公式在 D2 取 D2 自身会循环，改取一月整行
      A8: "@一月!3:3",
    });
    expect(valueOf(r, "D2")?.value).toBe(4);
    expect(valueOf(r, "D3")?.value).toBe(8);
    expect(valueOf(r, "B8")?.value).toBe(5);
    expect(valueOf(r, "C8")?.value).toBe(6);
    expect(valueOf(r, "A8")?.value).toBe(7);
  });

  test("定义名：指向区域、指向 @、常量名透传", () => {
    const r = book(
      {
        D2: "@销售额",
        D3: "销售额2",
        D4: "@税率",
        D5: "@不存在的名字",
      },
      [
        { name: "销售额", formula: "一月!A1:A3" },
        { name: "销售额2", formula: "@一月!A1:A3" },
        { name: "税率", formula: "0.13" },
      ],
    );
    expect(valueOf(r, "D2")?.value).toBe(4);
    // 定义里的 @ 按调用格行（D3 行 3）
    expect(valueOf(r, "D3")?.value).toBe(7);
    expect(valueOf(r, "D4")?.value).toBe(0.13);
    expect(valueOf(r, "D5")?.error).toBe("#NAME?");
  });

  test("联合/交集：单区命中、多区同时命中明示", () => {
    const r = book({
      D2: "@(一月!A1:A3,一月!C1:C3)",
      E2: "@(一月!A1:A3,一月!A1:C1)",
      D3: "@(一月!A1:C3 一月!B1:C3)",
      B3: "@(一月!A1:C3 一月!B1:C3)",
    });
    // D2：A 列区按行取 A2，C 列区按行取 C2，两区都命中
    expect(valueOf(r, "D2")?.error).toBe("#VALUE!");
    // E2：A1:A3 按行取 A2；A1:C1 单行按列，E 列在外，只一区命中
    expect(valueOf(r, "E2")?.value).toBe(4);
    // 交集 B1:C3，公式 D3 行 3 列 4 在外交集外
    expect(valueOf(r, "D3")?.error).toBe("#VALUE!");
    expect(valueOf(r, "B3")?.value).toBe(8);
  });

  test("@ 标量/标量函数透传，@@ 叠写", () => {
    const r = book({
      D1: "@SUM(一月!A1:C1)",
      D2: "@(1+2)",
      D3: "@@一月!A1:A3",
      D4: "@TRUE",
      D5: "@\"文本\"",
    });
    expect(valueOf(r, "D1")?.value).toBe(6);
    expect(valueOf(r, "D2")?.value).toBe(3);
    expect(valueOf(r, "D3")?.value).toBe(7);
    expect(valueOf(r, "D4")?.value).toBe(true);
    expect(valueOf(r, "D5")?.value).toBe("文本");
  });

  test("运算组合：加减、百分号、一元负号、函数参数", () => {
    const r = book({
      D2: "@一月!A1:A3+10",
      D3: "-@一月!A1:A3",
      B6: "@一月!A1:C1%",
      D1: "SUM(@一月!A1:A3,100)",
      D4: "COUNTIF(@一月!A1:A3,\">0\")",
      D5: "INDEX(@一月!A1:A3,1)",
    });
    expect(valueOf(r, "D2")?.value).toBe(14);
    expect(valueOf(r, "D3")?.value).toBe(-7);
    expect(valueOf(r, "B6")?.value).toBe(0.02);
    expect(valueOf(r, "D1")?.value).toBe(101);
    // D4 行 4 在 A1:A3 外，COUNTIF 参数先求 @ 即报错
    expect(valueOf(r, "D4")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D5")?.error).toBe("#VALUE!");
  });

  test("被引用公式格用自己的行列，自引用循环", () => {
    const sheets: SheetInput[] = [
      {
        name: "数据",
        cells: [
          { ref: "A1", value: 10 }, { ref: "A2", value: 20 },
          { ref: "A3", value: 30 },
          { ref: "B2", value: 0, formula: "@A1:A3" },
          { ref: "B3", value: 0, formula: "@B1:B3" },
        ],
      },
      {
        name: "汇总",
        cells: [
          { ref: "D9", value: 0, formula: "数据!B2" },
          { ref: "D10", value: 0, formula: "数据!B3" },
        ],
      },
    ];
    const r = evaluateWorkbook(sheets);
    // B2 的 @ 按 B2 行 2 取 A2，与引用它的 D9 行无关
    expect(valueOf(r, "D9")?.value).toBe(20);
    // B3 的 @B1:B3 取 B3 自身，循环
    expect(valueOf(r, "D10")?.error).toBe("#CYCLE!");
  });

  test("TYPE/ISREF/ISFORMULA/FORMULATEXT/COUNTBLANK 口径", () => {
    const r = book({
      D2: "TYPE(@一月!A1:A3)",
      D3: "ISREF(@一月!A1:A3)",
      D4: "ISREF(@SUM(一月!A1:C1))",
      E2: "ISFORMULA(@一月!E1:E3)",
      E3: "FORMULATEXT(@一月!E1:E3)",
      D6: "COUNTBLANK(@一月!A1:A3)",
      D7: "ISBLANK(@一月!A1:A9)",
    });
    expect(valueOf(r, "D2")?.value).toBe(1);
    expect(valueOf(r, "D3")?.value).toBe(true);
    expect(valueOf(r, "D4")?.value).toBe(false);
    // E2 行 2 取一月 E2，该格有公式 SUM(A1:C1)
    expect(valueOf(r, "E2")?.value).toBe(true);
    // E3 行 3 取一月 E3，无公式
    expect(valueOf(r, "E3")?.error).toBe("#N/A");
    // D6 行 6 在 A1:A3 外
    expect(valueOf(r, "D6")?.error).toBe("#VALUE!");
    // D7 行 7 取 A7 空格
    expect(valueOf(r, "D7")?.value).toBe(true);
  });

  test("空格交点与文本交点", () => {
    const sheets: SheetInput[] = [
      {
        name: "一月",
        cells: [
          { ref: "A1", value: "甲" }, { ref: "A3", value: "丙" },
        ],
      },
      {
        name: "汇总",
        cells: [
          { ref: "D1", value: 0, formula: "@一月!A1:A3" },
          { ref: "D2", value: 0, formula: "@一月!A1:A3+1" },
          { ref: "D3", value: 0, formula: "@一月!A1:A3&\"!\"" },
        ],
      },
    ];
    const r = evaluateWorkbook(sheets);
    expect(valueOf(r, "D1")?.value).toBe("甲");
    // A2 空格按 0 参与运算
    expect(valueOf(r, "D2")?.value).toBe(1);
    expect(valueOf(r, "D3")?.value).toBe("丙!");
  });
});
