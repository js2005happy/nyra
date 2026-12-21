// 第 371 批守卫：电子表格统计函数（本地假表）。
// 覆盖：PRODUCT/SUMSQ、MEDIAN/MODE、样本/总体 STDEV/VAR、
// DEVSQ/AVEDEV/GEOMEAN/HARMEAN/TRIMMEAN、LARGE/SMALL、
// PERCENTILE/QUARTILE INC·EXC、RANK.EQ·AVG、SKEW/KURT、
// SUMPRODUCT 尺寸与非数值口径、空数据与旧名/_xlfn. 前缀。
import { describe, expect, test } from "bun:test";
import { evaluateWorkbook, type SheetInput } from "../../src/sheetCalc.ts";

function valueOf(
  r: ReturnType<typeof evaluateWorkbook>, ref: string, sheetName = "表1",
) {
  return r.sheets.find((s) => s.name === sheetName)?.cells.find((c) => c.ref === ref);
}

// 经典样本：均值 5、总体方差 4、总体标准差 2、离差平方和 32。
const classic: SheetInput = {
  name: "表1",
  cells: [2, 4, 4, 4, 5, 5, 7, 9].map((v, i) => ({
    ref: `A${i + 1}`, value: v,
  })),
};

function run(formulas: Record<string, string>, extra: SheetInput[] = []) {
  return evaluateWorkbook([{
    name: "表1",
    cells: [
      ...classic.cells,
      ...Object.entries(formulas).map(([ref, formula]) => ({
        ref, value: 0, formula,
      })),
    ],
  }, ...extra]);
}

describe("batch371 统计函数", () => {
  test("PRODUCT/SUMSQ：区域只认数值格、空区回 0、直接标量强转", () => {
    const r = run({
      D1: "PRODUCT(A1:A3)", // 2*4*4
      D2: "SUMSQ(A1:A8)", // 4+16*3+25*2+49+81
      D3: "PRODUCT(C1:C3)",
      D4: "SUMSQ(C1:C3)",
      D5: "PRODUCT(2,\"3\",4)",
    });
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "D1")?.value).toBe(32);
    expect(valueOf(r, "D2")?.value).toBe(232);
    expect(valueOf(r, "D3")?.value).toBe(0);
    expect(valueOf(r, "D4")?.value).toBe(0);
    expect(valueOf(r, "D5")?.value).toBe(24);
  });

  test("MEDIAN/MODE.SNGL：奇偶中位、并列众数取先出现、无重复 #N/A", () => {
    const r = run({
      D1: "MEDIAN(A1:A8)", // (4+5)/2
      D2: "MEDIAN(A1:A7)",
      D3: "MODE.SNGL(A1:A8)",
      D4: "MODE(9,9,1,1,2)",
      D5: "MEDIAN(1,\"3\",2)",
      D6: "MODE.SNGL(1,2,3)",
      D7: "MEDIAN(C1:C3)",
    });
    expect(valueOf(r, "D1")?.value).toBe(4.5);
    expect(valueOf(r, "D2")?.value).toBe(4);
    expect(valueOf(r, "D3")?.value).toBe(4);
    expect(valueOf(r, "D4")?.value).toBe(9);
    expect(valueOf(r, "D5")?.value).toBe(2);
    expect(valueOf(r, "D6")?.error).toBe("#N/A");
    expect(valueOf(r, "D7")?.error).toBe("#NUM!");
  });

  test("STDEV/VAR 样本与总体、旧名与 _xlfn. 前缀、单值口径", () => {
    const r = run({
      D1: "STDEV.P(A1:A8)",
      D2: "VAR.P(A1:A8)",
      D3: "VAR.S(A1:A8)",
      D4: "STDEV(A1:A8)",
      D5: "_xlfn.STDEV.S(A1:A8)",
      D6: "STDEVP(A1:A8)+VARP(A1:A8)",
      D7: "STDEV.S(A1)",
      D8: "STDEV.P(A1)",
      D9: "VAR(C1:C3)",
    });
    expect(valueOf(r, "D1")?.value).toBe(2);
    expect(valueOf(r, "D2")?.value).toBe(4);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(32 / 7, 12);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(Math.sqrt(32 / 7), 12);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(Math.sqrt(32 / 7), 12);
    expect(valueOf(r, "D6")?.value).toBe(6);
    expect(valueOf(r, "D7")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "D8")?.value).toBe(0);
    expect(valueOf(r, "D9")?.error).toBe("#DIV/0!");
  });

  test("DEVSQ/AVEDEV/GEOMEAN/HARMEAN/TRIMMEAN", () => {
    const r = run({
      D1: "DEVSQ(A1:A8)",
      D2: "AVEDEV(A1:A8)",
      D3: "GEOMEAN(2,8)",
      D4: "HARMEAN(2,8)",
      D5: "GEOMEAN(2,-8)",
      D6: "TRIMMEAN(A1:A8,0.25)", // 剔除总数向下取偶=2，两端各 1
      D7: "TRIMMEAN(A1:A8,1.5)",
      D8: "DEVSQ(C1:C3)",
    });
    expect(valueOf(r, "D1")?.value).toBe(32);
    expect(valueOf(r, "D2")?.value).toBe(1.5);
    expect(valueOf(r, "D3")?.value).toBe(4);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(3.2, 12);
    expect(valueOf(r, "D5")?.error).toBe("#NUM!");
    // 排序 2,4,4,4,5,5,7,9 去首尾均值 = (4+4+4+5+5+7)/6
    expect(valueOf(r, "D6")?.value).toBeCloseTo(29 / 6, 12);
    expect(valueOf(r, "D7")?.error).toBe("#NUM!");
    expect(valueOf(r, "D8")?.error).toBe("#NUM!");
  });

  test("LARGE/SMALL：名次截断、越界 #NUM!", () => {
    const r = run({
      D1: "LARGE(A1:A8,1)",
      D2: "LARGE(A1:A8,3)",
      D3: "SMALL(A1:A8,2)",
      D4: "SMALL(A1:A8,1.9)",
      D5: "LARGE(A1:A8,9)",
      D6: "SMALL(A1:A8,0)",
    });
    expect(valueOf(r, "D1")?.value).toBe(9);
    expect(valueOf(r, "D2")?.value).toBe(5);
    expect(valueOf(r, "D3")?.value).toBe(4);
    expect(valueOf(r, "D4")?.value).toBe(2);
    expect(valueOf(r, "D5")?.error).toBe("#NUM!");
    expect(valueOf(r, "D6")?.error).toBe("#NUM!");
  });

  test("PERCENTILE/QUARTILE INC 与 EXC 插值和端点", () => {
    const ten: SheetInput = {
      name: "表1",
      cells: [
        ...Array.from({ length: 10 }, (_, i) => ({
          ref: `A${i + 1}`, value: i + 1,
        })),
        { ref: "D1", value: 0, formula: "PERCENTILE.INC(A1:A10,0.25)" },
        { ref: "D2", value: 0, formula: "PERCENTILE.EXC(A1:A10,0.25)" },
        { ref: "D3", value: 0, formula: "PERCENTILE(A1:A10,0)" },
        { ref: "D4", value: 0, formula: "PERCENTILE.INC(A1:A10,1)" },
        { ref: "D5", value: 0, formula: "PERCENTILE.EXC(A1:A10,0)" },
        { ref: "D6", value: 0, formula: "PERCENTILE.EXC(A1:A10,0.05)" },
        { ref: "D7", value: 0, formula: "QUARTILE.INC(A1:A10,1)" },
        { ref: "D8", value: 0, formula: "QUARTILE.EXC(A1:A10,3)" },
        { ref: "D9", value: 0, formula: "QUARTILE(A1:A10,2)" },
        { ref: "E1", value: 0, formula: "QUARTILE.EXC(A1:A10,0)" },
        { ref: "E2", value: 0, formula: "QUARTILE.INC(A1:A10,5)" },
        { ref: "E3", value: 0, formula: "PERCENTILE.INC(A1:A10,1.1)" },
      ],
    };
    const r = evaluateWorkbook([ten]);
    expect(valueOf(r, "D1")?.value).toBeCloseTo(3.25, 12);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(2.75, 12);
    expect(valueOf(r, "D3")?.value).toBe(1);
    expect(valueOf(r, "D4")?.value).toBe(10);
    expect(valueOf(r, "D5")?.error).toBe("#NUM!");
    expect(valueOf(r, "D6")?.error).toBe("#NUM!");
    expect(valueOf(r, "D7")?.value).toBeCloseTo(3.25, 12);
    expect(valueOf(r, "D8")?.value).toBeCloseTo(8.25, 12);
    expect(valueOf(r, "D9")?.value).toBe(5.5);
    expect(valueOf(r, "E1")?.error).toBe("#NUM!");
    expect(valueOf(r, "E2")?.error).toBe("#NUM!");
    expect(valueOf(r, "E3")?.error).toBe("#NUM!");
  });

  test("RANK.EQ/RANK.AVG：并列、升序、不在区域内也排名", () => {
    const r = run({
      D1: "RANK.EQ(5,A1:A8)", // 9,7 在前，5 并列第 3
      D2: "RANK.AVG(5,A1:A8)", // (3+4)/2
      D3: "RANK(4,A1:A8,1)", // 升序：2 在前，4 三个并列第 2
      D4: "RANK.AVG(4,A1:A8,1)",
      D5: "RANK.EQ(6,A1:A8)",
      D6: "RANK.EQ(1,A1:A8,1)",
    });
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "D1")?.value).toBe(3);
    expect(valueOf(r, "D2")?.value).toBe(3.5);
    expect(valueOf(r, "D3")?.value).toBe(2);
    expect(valueOf(r, "D4")?.value).toBe(3);
    expect(valueOf(r, "D5")?.value).toBe(3);
    expect(valueOf(r, "D6")?.value).toBe(1);
  });

  test("SKEW/KURT：对称样本与个数下限", () => {
    const r = run({
      D1: "SKEW(1,2,3,4,5)",
      D2: "KURT(1,2,3,4,5)",
      D3: "SKEW(1,2)",
      D4: "KURT(1,2,3)",
      D5: "SKEW(3,3,3,3)",
    });
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0, 12);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(-1.2, 12);
    expect(valueOf(r, "D3")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "D4")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "D5")?.error).toBe("#DIV/0!");
  });

  test("SUMPRODUCT：逐格相乘、区内文本/布尔按 0、单区求和", () => {
    const r = evaluateWorkbook([{
      name: "表1",
      cells: [
        { ref: "A1", value: 1 }, { ref: "A2", value: 2 }, { ref: "A3", value: 3 },
        { ref: "B1", value: 10 }, { ref: "B2", value: "x" }, { ref: "B3", value: 30 },
        { ref: "C1", value: 1 }, { ref: "C2", value: 1 }, { ref: "C3", value: 1 },
        { ref: "E1", value: 0, formula: "SUMPRODUCT(A1:A3,B1:B3)" },
        { ref: "E2", value: 0, formula: "SUMPRODUCT(A1:A3)" },
        { ref: "E3", value: 0, formula: "SUMPRODUCT(A1:A3,B1:B3,C1:C3)" },
        { ref: "E4", value: 0, formula: "SUMPRODUCT(2,3)" },
        { ref: "E5", value: 0, formula: "SUMPRODUCT(A1:B3)" },
      ],
    }]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "E1")?.value).toBe(100);
    expect(valueOf(r, "E2")?.value).toBe(6);
    expect(valueOf(r, "E3")?.value).toBe(100);
    expect(valueOf(r, "E4")?.value).toBe(6);
    expect(valueOf(r, "E5")?.value).toBe(46);
  });

  test("SUMPRODUCT 尺寸不一致 #VALUE!、整列跨表已用范围不同补空格对齐", () => {
    const r = evaluateWorkbook([
      {
        name: "表1",
        cells: [
          { ref: "A1", value: 1 }, { ref: "A2", value: 2 }, { ref: "A3", value: 3 },
          { ref: "E1", value: 0, formula: "SUMPRODUCT(A1:A3,A1:A2)" },
          { ref: "E2", value: 0, formula: "SUMPRODUCT(A:A,表2!A:A)" },
          { ref: "E3", value: 0, formula: "SUMPRODUCT(A1:A3,B1:B3)" },
        ],
      },
      {
        name: "表2",
        cells: [{ ref: "A1", value: 10 }, { ref: "A2", value: 20 }],
      },
    ]);
    expect(valueOf(r, "E1")?.error).toBe("#VALUE!");
    // 表2 已用范围只有 2 行，第 3 行按空格（0）对齐：1*10+2*20+3*0
    expect(valueOf(r, "E2")?.value).toBe(50);
    expect(valueOf(r, "E3")?.value).toBe(0);
  });
});
