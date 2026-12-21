// 第 373 批守卫：电子表格统计第二步（本地假表）。
// 覆盖：A 变体区内文本/布尔口径、PERCENTRANK INC·EXC 与
// significance 截断、CORREL/COVARIANCE 成对口径、回归
// RSQ/SLOPE/INTERCEPT/STEYX/FORECAST、尺寸不一致与空数据。
import { describe, expect, test } from "bun:test";
import { evaluateWorkbook, type SheetInput } from "../../src/sheetCalc.ts";

function valueOf(
  r: ReturnType<typeof evaluateWorkbook>, ref: string, sheetName = "表1",
) {
  return r.sheets.find((s) => s.name === sheetName)?.cells.find((c) => c.ref === ref);
}

function run(cells: SheetInput["cells"], extra: SheetInput[] = []) {
  return evaluateWorkbook([{ name: "表1", cells }, ...extra]);
}

function formulas(map: Record<string, string>): SheetInput["cells"] {
  return Object.entries(map).map(([ref, formula]) => ({
    ref, value: 0, formula,
  }));
}

describe("batch373 统计第二步", () => {
  test("AVERAGEA/MINA/MAXA：区内文本按 0、TRUE 按 1、空格忽略", () => {
    const r = run([
      { ref: "A1", value: 10 }, { ref: "A2", value: "x" },
      { ref: "A3", value: true }, { ref: "A4", value: false },
      { ref: "A6", value: "5" },
      ...formulas({
        D1: "AVERAGEA(A1:A6)", // (10+0+1+0+0)/5，A5 空格忽略
        D2: "AVERAGE(A1:A6)",
        D3: "MINA(A1:A6)",
        D4: "MAXA(A1:A6)",
        D5: "AVERAGEA(\"x\",TRUE,2)",
        D6: "AVERAGEA(C1:C3)",
        D7: "MINA(C1:C3)",
        D8: "MAXA(-5,\"x\")",
      }),
    ]);
    expect(valueOf(r, "D1")?.value).toBeCloseTo(2.2, 12);
    expect(valueOf(r, "D2")?.value).toBe(10);
    expect(valueOf(r, "D3")?.value).toBe(0);
    expect(valueOf(r, "D4")?.value).toBe(10);
    expect(valueOf(r, "D5")?.value).toBe(1);
    expect(valueOf(r, "D6")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "D7")?.value).toBe(0);
    expect(valueOf(r, "D8")?.value).toBe(0);
  });

  test("STDEVA/STDEVPA/VARA/VARPA：文本布尔进样本、单值口径", () => {
    const r = run([
      { ref: "A1", value: 2 }, { ref: "A2", value: 4 },
      { ref: "A3", value: "x" }, { ref: "A4", value: true },
      ...formulas({
        D1: "VARPA(A1:A4)", // 值 2,4,0,1，均值 1.75，离差平方和 8.75
        D2: "VARA(A1:A4)",
        D3: "STDEVPA(A1:A4)",
        D4: "STDEVA(A1:A4)",
        D5: "STDEVA(A3)",
        D6: "STDEVPA(A3)",
        D7: "VARA(C1:C3)",
      }),
    ]);
    expect(valueOf(r, "D1")?.value).toBeCloseTo(8.75 / 4, 12);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(8.75 / 3, 12);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(Math.sqrt(8.75 / 4), 12);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(Math.sqrt(8.75 / 3), 12);
    expect(valueOf(r, "D5")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "D6")?.value).toBe(0);
    expect(valueOf(r, "D7")?.error).toBe("#DIV/0!");
  });

  test("PERCENTRANK.INC：端点、插值、significance 截断不四舍五入", () => {
    const r = run([
      ...Array.from({ length: 10 }, (_, i) => ({
        ref: `A${i + 1}`, value: i + 1,
      })),
      ...formulas({
        D1: "PERCENTRANK.INC(A1:A10,1)",
        D2: "PERCENTRANK.INC(A1:A10,10)",
        D3: "PERCENTRANK.INC(A1:A10,5.5)",
        D4: "PERCENTRANK.INC(A1:A10,3)", // 2/9=0.222… 截断 3 位
        D5: "PERCENTRANK.INC(A1:A10,3,2)",
        D6: "PERCENTRANK(A1:A10,3)",
        D7: "_xlfn.PERCENTRANK.INC(A1:A10,3,5)",
        D8: "PERCENTRANK.INC(A1:A10,3,0)",
        D9: "PERCENTRANK.INC(A1:A10,0)",
        E1: "PERCENTRANK.INC(A1:A10,11)",
      }),
    ]);
    expect(valueOf(r, "D1")?.value).toBe(0);
    expect(valueOf(r, "D2")?.value).toBe(1);
    expect(valueOf(r, "D3")?.value).toBe(0.5);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(0.222, 12);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(0.22, 12);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(0.222, 12);
    expect(valueOf(r, "D7")?.value).toBeCloseTo(0.22222, 12);
    expect(valueOf(r, "D8")?.error).toBe("#NUM!");
    expect(valueOf(r, "D9")?.error).toBe("#N/A");
    expect(valueOf(r, "E1")?.error).toBe("#N/A");
  });

  test("PERCENTRANK.EXC：分母 n+1、重复值取首位、单值口径", () => {
    const r = run([
      ...Array.from({ length: 10 }, (_, i) => ({
        ref: `A${i + 1}`, value: i + 1,
      })),
      { ref: "B1", value: 1 }, { ref: "B2", value: 2 },
      { ref: "B3", value: 2 }, { ref: "B4", value: 3 },
      ...formulas({
        D1: "PERCENTRANK.EXC(A1:A10,1)", // 1/11
        D2: "PERCENTRANK.EXC(A1:A10,10)", // 10/11
        D3: "PERCENTRANK.EXC(A1:A10,5.5)",
        D4: "PERCENTRANK.INC(B1:B4,2)", // 重复取首位：1/3
        D5: "PERCENTRANK.INC(A1,1)",
        D6: "PERCENTRANK.EXC(A1,1)",
        D7: "PERCENTRANK.EXC(C1:C3,1)",
      }),
    ]);
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.09, 12);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.909, 12);
    expect(valueOf(r, "D3")?.value).toBe(0.5);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(0.333, 12);
    expect(valueOf(r, "D5")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "D6")?.value).toBe(0.5);
    expect(valueOf(r, "D7")?.error).toBe("#NUM!");
  });

  test("CORREL/COVARIANCE：经典样本、旧名 COVAR、完全相关", () => {
    const r = run([
      ...[1, 2, 3, 4, 5].map((v, i) => ({ ref: `A${i + 1}`, value: v })),
      ...[2, 4, 5, 4, 5].map((v, i) => ({ ref: `B${i + 1}`, value: v })),
      ...formulas({
        D1: "CORREL(A1:A5,B1:B5)", // sxy=6,sxx=10,syy=6
        D2: "COVARIANCE.P(A1:A5,B1:B5)",
        D3: "COVARIANCE.S(A1:A5,B1:B5)",
        D4: "COVAR(A1:A5,B1:B5)",
        D5: "CORREL(A1:A5,A1:A5)",
        D6: "_xlfn.COVARIANCE.S(A1:A5,B1:B5)",
      }),
    ]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "D1")?.value).toBeCloseTo(6 / Math.sqrt(60), 12);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(1.2, 12);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(1.5, 12);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(1.2, 12);
    expect(valueOf(r, "D5")?.value).toBe(1);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(1.5, 12);
  });

  test("成对口径：非数值对整对忽略、尺寸不一致 #N/A、常数侧 #DIV/0!", () => {
    const r = run([
      { ref: "A1", value: 1 }, { ref: "A2", value: 2 },
      { ref: "A3", value: "x" }, { ref: "A4", value: 4 },
      { ref: "B1", value: 2 }, { ref: "B2", value: 4 },
      { ref: "B3", value: 100 }, { ref: "B4", value: 8 },
      { ref: "C1", value: 7 }, { ref: "C2", value: 7 },
      { ref: "C3", value: 7 }, { ref: "C4", value: 7 },
      ...formulas({
        D1: "CORREL(A1:A4,B1:B4)", // 只剩 (1,2)(2,4)(4,8)
        D2: "CORREL(A1:A4,B1:B3)",
        D3: "CORREL(C1:C4,B1:B4)",
        D4: "COVARIANCE.S(A1,B1)",
        D5: "COVARIANCE.P(A1,B1)",
        D6: "CORREL(E1:E3,F1:F3)",
      }),
    ]);
    expect(valueOf(r, "D1")?.value).toBe(1);
    expect(valueOf(r, "D2")?.error).toBe("#N/A");
    expect(valueOf(r, "D3")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "D4")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "D5")?.value).toBe(0);
    expect(valueOf(r, "D6")?.error).toBe("#DIV/0!");
  });

  test("回归：SLOPE/INTERCEPT/RSQ/STEYX/FORECAST 经典样本", () => {
    const r = run([
      ...[1, 2, 3, 4, 5].map((v, i) => ({ ref: `A${i + 1}`, value: v })),
      ...[2, 4, 5, 4, 5].map((v, i) => ({ ref: `B${i + 1}`, value: v })),
      ...formulas({
        D1: "SLOPE(B1:B5,A1:A5)",
        D2: "INTERCEPT(B1:B5,A1:A5)",
        D3: "RSQ(B1:B5,A1:A5)",
        D4: "STEYX(B1:B5,A1:A5)", // sqrt((6-0.6*6)/3)=sqrt(0.8)
        D5: "FORECAST.LINEAR(6,B1:B5,A1:A5)",
        D6: "FORECAST(6,B1:B5,A1:A5)",
        D7: "_xlfn.FORECAST.LINEAR(0,B1:B5,A1:A5)",
      }),
    ]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.6, 12);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(2.2, 12);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(0.6, 12);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(Math.sqrt(0.8), 12);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(5.8, 12);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(5.8, 12);
    expect(valueOf(r, "D7")?.value).toBeCloseTo(2.2, 12);
  });

  test("回归完全拟合与错误口径", () => {
    const r = run([
      ...[1, 2, 3].map((v, i) => ({ ref: `A${i + 1}`, value: v })),
      ...[3, 5, 7].map((v, i) => ({ ref: `B${i + 1}`, value: v })),
      { ref: "C1", value: 9 }, { ref: "C2", value: 9 },
      { ref: "C3", value: 9 },
      ...formulas({
        D1: "SLOPE(B1:B3,A1:A3)",
        D2: "INTERCEPT(B1:B3,A1:A3)",
        D3: "STEYX(B1:B3,A1:A3)",
        D4: "SLOPE(B1:B3,C1:C3)", // 自变量常数
        D5: "RSQ(C1:C3,A1:A3)", // 因变量常数
        D6: "STEYX(B1:B2,A1:A2)", // 只有 2 对
        D7: "SLOPE(B1:B3,A1:A2)",
        D8: "FORECAST.LINEAR(4,B1:B3,C1:C3)",
        D9: "SLOPE(E1:E3,F1:F3)",
      }),
    ]);
    expect(valueOf(r, "D1")?.value).toBe(2);
    expect(valueOf(r, "D2")?.value).toBe(1);
    expect(valueOf(r, "D3")?.value).toBe(0);
    expect(valueOf(r, "D4")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "D5")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "D6")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "D7")?.error).toBe("#N/A");
    expect(valueOf(r, "D8")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "D9")?.error).toBe("#DIV/0!");
  });

  test("整列成对跨表已用范围不同补空格对齐", () => {
    const r = run(
      [
        { ref: "A1", value: 1 }, { ref: "A2", value: 2 },
        { ref: "A3", value: 3 },
        ...formulas({
          D1: "CORREL(A:A,表2!A:A)",
          D2: "SLOPE(表2!A:A,A:A)",
        }),
      ],
      [{
        name: "表2",
        cells: [{ ref: "A1", value: 2 }, { ref: "A2", value: 4 }],
      }],
    );
    expect(r.errors).toEqual([]);
    // 第 3 行对侧是空格、整对忽略：只剩 (1,2)(2,4)
    expect(valueOf(r, "D1")?.value).toBe(1);
    expect(valueOf(r, "D2")?.value).toBe(2);
  });

  test("参数个数不合 #VALUE!、未知统计函数仍 #NAME?", () => {
    const r = run(formulas({
      D1: "CORREL(A1:A3)",
      D2: "FORECAST.LINEAR(1,A1:A3)",
      D3: "PERCENTRANK.INC(A1:A3,1,3,4)",
      D4: "MODE.MULT({1,1,2,2})",
      D5: "FREQUENCY({1,2},{1})",
      D6: "AVERAGEA()",
    }));
    expect(valueOf(r, "D1")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D2")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D3")?.error).toBe("#VALUE!");
    // MODE.MULT/FREQUENCY 第 417 批已做数组结果；裸公式格
    // 无溢出口径明示 #VALUE!。
    expect(valueOf(r, "D4")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D5")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D6")?.error).toBe("#VALUE!");
  });
});
