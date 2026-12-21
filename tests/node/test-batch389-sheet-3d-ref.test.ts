// 第 389 批守卫：电子表格三维引用与双端表名（本地假表）。
// 覆盖：Sheet1:Sheet3!A1:B2 跨表聚合、单格三维、端点顺序
// 反了照认、引号表名跨度、双端表名 Sheet1!A1:Sheet3!B2、
// 整列/整行三维与 COUNTBLANK 全尺寸、定义名指向三维、
// 需要行列尺寸的函数明示 #VALUE!、端点表不存在 #REF!、
// 循环引用跨表检出、TYPE/ISREF/ISFORMULA 口径。
// 期望值按 Excel 三维引用口径核定。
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
        { ref: "B1", value: 10 }, { ref: "B2", value: "文本" },
      ],
    },
    {
      name: "二月",
      cells: [
        { ref: "A1", value: 3 }, { ref: "A2", value: 4 },
        { ref: "B1", value: 20 },
      ],
    },
    {
      name: "三月",
      cells: [
        { ref: "A1", value: 5 }, { ref: "A2", value: 6 },
        { ref: "B1", value: 30 }, { ref: "B2", value: 40 },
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

describe("batch389 三维引用", () => {
  test("区域三维聚合跨全部中间表", () => {
    const r = book({
      D1: "SUM(一月:三月!A1:A2)",
      D2: "SUM(一月:三月!A1:B2)",
      D3: "AVERAGE(一月:三月!A1)",
      D4: "COUNT(一月:三月!A1:B2)",
      D5: "COUNTA(一月:三月!A1:B2)",
      D6: "MAX(一月:三月!B1:B2)",
      D7: "MIN(一月:三月!A1:B2)",
    });
    expect(valueOf(r, "D1")?.value).toBe(21);
    expect(valueOf(r, "D2")?.value).toBe(121);
    expect(valueOf(r, "D3")?.value).toBe(3);
    expect(valueOf(r, "D4")?.value).toBe(10);
    expect(valueOf(r, "D5")?.value).toBe(11);
    expect(valueOf(r, "D6")?.value).toBe(40);
    expect(valueOf(r, "D7")?.value).toBe(1);
  });

  test("单格三维与端点顺序反了照认", () => {
    const r = book({
      D1: "SUM(一月:三月!B1)",
      D2: "SUM(三月:一月!A1:A2)",
      D3: "SUM(二月:二月!A1:A2)",
      D4: "SUM(一月:二月!A1)",
    });
    expect(valueOf(r, "D1")?.value).toBe(60);
    expect(valueOf(r, "D2")?.value).toBe(21);
    expect(valueOf(r, "D3")?.value).toBe(7);
    expect(valueOf(r, "D4")?.value).toBe(4);
  });

  test("引号表名跨度与双端表名", () => {
    const sheets: SheetInput[] = [
      { name: "表 1", cells: [{ ref: "A1", value: 1 }] },
      { name: "表 2", cells: [{ ref: "A1", value: 2 }] },
      { name: "表 3", cells: [{ ref: "A1", value: 4 }] },
      {
        name: "汇总",
        cells: [
          { ref: "D1", value: 0, formula: "SUM('表 1:表 3'!A1)" },
          { ref: "D2", value: 0, formula: "SUM('表 1'!A1:'表 3'!A1)" },
          { ref: "D3", value: 0, formula: "SUM('表 3:表 1'!A1)" },
        ],
      },
    ];
    const r = evaluateWorkbook(sheets);
    expect(valueOf(r, "D1")?.value).toBe(7);
    expect(valueOf(r, "D2")?.value).toBe(7);
    expect(valueOf(r, "D3")?.value).toBe(7);
    const r2 = book({
      D1: "SUM(一月!A1:三月!A2)",
      D2: "SUM(一月!A1:一月!A2)",
      D3: "SUM(三月!A2:一月!A1)",
    });
    expect(valueOf(r2, "D1")?.value).toBe(21);
    expect(valueOf(r2, "D2")?.value).toBe(3);
    expect(valueOf(r2, "D3")?.value).toBe(21);
  });

  test("整列/整行三维", () => {
    const r = book({
      D1: "SUM(一月:三月!A:A)",
      D2: "SUM(一月:三月!1:1)",
      D3: "COUNT(一月:三月!B:B)",
      D4: "SUM(一月:三月!$A:$A)",
    });
    expect(valueOf(r, "D1")?.value).toBe(21);
    expect(valueOf(r, "D2")?.value).toBe(69);
    expect(valueOf(r, "D3")?.value).toBe(4);
    expect(valueOf(r, "D4")?.value).toBe(21);
  });

  test("COUNTBLANK 三维整列/整行按表数乘全尺寸", () => {
    const r = book({
      D1: "COUNTBLANK(一月:三月!A:A)",
      D2: "COUNTBLANK(一月:三月!1:1)",
      D3: "COUNTBLANK(一月:三月!A1:B2)",
    });
    // A 列三表各 2 个非空：3*1048576-6。
    expect(valueOf(r, "D1")?.value).toBe(3 * 1048576 - 6);
    // 第 1 行三表各 2 个非空：3*16384-6。
    expect(valueOf(r, "D2")?.value).toBe(3 * 16384 - 6);
    // A1:B2 共 12 格，非空 11（文本算非空）。
    expect(valueOf(r, "D3")?.value).toBe(1);
  });

  test("定义名指向三维区域", () => {
    const sheets: SheetInput[] = [
      { name: "一月", cells: [{ ref: "A1", value: 1 }] },
      { name: "二月", cells: [{ ref: "A1", value: 2 }] },
      {
        name: "汇总",
        cells: [
          { ref: "D1", value: 0, formula: "SUM(全年)" },
          { ref: "D2", value: 0, formula: "INDEX(全年,1,1)" },
        ],
      },
    ];
    const r = evaluateWorkbook(sheets, [
      { name: "全年", formula: "一月:二月!A1" },
    ]);
    expect(valueOf(r, "D1")?.value).toBe(3);
    // 第 391 批起 INDEX 对三维引用按 area_num 选表，
    // 缺省第一区（一月）。
    expect(valueOf(r, "D2")?.value).toBe(1);
  });

  test("需要行列尺寸的函数明示不支持三维", () => {
    const r = book({
      D1: "COUNTIF(一月:三月!A1:A2,\">2\")",
      D2: "VLOOKUP(1,一月:三月!A1:B2,2)",
      D3: "INDEX(一月:三月!A1:B2,1,1)",
      D4: "SUMPRODUCT(一月:三月!A1:A2)",
      D5: "MATCH(3,一月:三月!A1:A2,0)",
      D6: "SUMIF(一月:三月!A1:A2,\">2\")",
    });
    for (const ref of ["D1", "D2", "D4", "D5", "D6"]) {
      expect(valueOf(r, ref)?.error).toBe("#VALUE!");
      expect(valueOf(r, ref)?.detail).toContain("三维引用");
    }
    // INDEX 例外：第 391 批起 area_num 选表，缺省第一区。
    expect(valueOf(r, "D3")?.value).toBe(1);
  });

  test("端点表不存在 #REF!、同表跨度退化普通区域", () => {
    const r = book({
      D1: "SUM(一月:四月!A1)",
      D2: "SUM(四月:三月!A1)",
      D3: "SUM(一月!A1:四月!A2)",
      D4: "COUNTIF(二月:二月!A1:A2,\">3\")",
    });
    expect(valueOf(r, "D1")?.error).toBe("#REF!");
    expect(valueOf(r, "D2")?.error).toBe("#REF!");
    expect(valueOf(r, "D3")?.error).toBe("#REF!");
    // 同一表两端不是跨多表，条件聚合照常。
    expect(valueOf(r, "D4")?.value).toBe(1);
  });

  test("跨表循环引用检出、公式格参与聚合", () => {
    const sheets: SheetInput[] = [
      {
        name: "一月",
        cells: [{ ref: "A1", value: 0, formula: "SUM(一月:二月!A1)" }],
      },
      { name: "二月", cells: [{ ref: "A1", value: 2 }] },
      {
        name: "汇总",
        cells: [{ ref: "D1", value: 0, formula: "SUM(二月:汇总!A1)" }],
      },
    ];
    const r = evaluateWorkbook(sheets);
    expect(valueOf(r, "A1", "一月")?.error).toBe("#CYCLE!");
    // 汇总!A1 为空，二月 A1=2。
    expect(valueOf(r, "D1")?.value).toBe(2);
  });

  test("TYPE/ISREF 认三维、ISFORMULA 明示不认", () => {
    const r = book({
      D1: "TYPE(一月:三月!A1:A2)",
      D2: "ISREF(一月:三月!A1)",
      D3: "ISFORMULA(一月:三月!A1)",
      D4: "FORMULATEXT(一月!A1:三月!A1)",
      D5: "SUM(一月:三月!A1)+SUM(一月!B1:三月!B1)",
    });
    expect(valueOf(r, "D1")?.value).toBe(64);
    expect(valueOf(r, "D2")?.value).toBe(true);
    expect(valueOf(r, "D3")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D4")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D5")?.value).toBe(69);
  });
});
