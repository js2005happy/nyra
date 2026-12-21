// 第 383 批守卫：电子表格数学/三角与工程函数（本地假表）。
// 覆盖：三角/双曲与反函数、角度换算、对数指数、舍入
// （CEILING/FLOOR 旧口径与 PRECISE/MATH、MROUND、TRUNC、
// EVEN/ODD）、GCD/LCM、阶乘与组合排列、级数与成对平方
// 和、进制转换补码与 places、DELTA/GESTEP/ERF/ERFC、
// 参数域与个数错误。期望值取 Excel 文档例并独立复算核定。
import { describe, expect, test } from "bun:test";
import { evaluateWorkbook, type SheetInput } from "../../src/sheetCalc.ts";

function valueOf(
  r: ReturnType<typeof evaluateWorkbook>, ref: string, sheetName = "表1",
) {
  return r.sheets.find((s) => s.name === sheetName)?.cells.find((c) => c.ref === ref);
}

function run(cells: SheetInput["cells"]) {
  return evaluateWorkbook([{ name: "表1", cells }]);
}

function formulas(map: Record<string, string>): SheetInput["cells"] {
  return Object.entries(map).map(([ref, formula]) => ({
    ref, value: 0, formula,
  }));
}

describe("batch383 数学/三角与工程函数", () => {
  test("三角与反三角、角度换算", () => {
    const r = run(formulas({
      D1: "SIN(RADIANS(30))",
      D2: "COS(PI())",
      D3: "TAN(RADIANS(45))",
      D4: "DEGREES(ASIN(0.5))",
      D5: "DEGREES(ACOS(0.5))",
      D6: "DEGREES(ATAN(1))",
      // Excel 参数序 ATAN2(x,y)：x=1,y=1 为 45 度。
      D7: "DEGREES(ATAN2(1,1))",
      D8: "DEGREES(ATAN2(-1,0))",
      D9: "SEC(0)",
      D10: "CSC(RADIANS(30))",
      D11: "COT(RADIANS(45))",
      D12: "DEGREES(ACOT(1))",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.5, 12);
    expect(valueOf(r, "D2")?.value).toBe(-1);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(1, 12);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(30, 10);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(60, 10);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(45, 10);
    expect(valueOf(r, "D7")?.value).toBeCloseTo(45, 10);
    expect(valueOf(r, "D8")?.value).toBeCloseTo(180, 10);
    expect(valueOf(r, "D9")?.value).toBe(1);
    expect(valueOf(r, "D10")?.value).toBeCloseTo(2, 12);
    expect(valueOf(r, "D11")?.value).toBeCloseTo(1, 12);
    expect(valueOf(r, "D12")?.value).toBeCloseTo(45, 10);
  });

  test("双曲与反双曲", () => {
    const r = run(formulas({
      D1: "SINH(0)",
      D2: "COSH(0)",
      D3: "TANH(0)",
      D4: "ASINH(10)",
      D5: "ACOSH(10)",
      D6: "ATANH(0.5)",
      D7: "SECH(0)",
      D8: "COTH(1)",
      D9: "ACOTH(2)",
    }));
    expect(valueOf(r, "D1")?.value).toBe(0);
    expect(valueOf(r, "D2")?.value).toBe(1);
    expect(valueOf(r, "D3")?.value).toBe(0);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(2.9982229502979696, 12);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(2.993222846126381, 12);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(0.5493061443340549, 12);
    expect(valueOf(r, "D7")?.value).toBe(1);
    expect(valueOf(r, "D8")?.value).toBeCloseTo(1.3130352854993315, 12);
    expect(valueOf(r, "D9")?.value).toBeCloseTo(0.5493061443340549, 12);
  });

  test("指数对数与符号", () => {
    const r = run(formulas({
      D1: "EXP(1)",
      D2: "LN(EXP(2))",
      D3: "LOG10(1000)",
      D4: "LOG(8,2)",
      D5: "LOG(100)",
      D6: "SQRTPI(2)",
      D7: "SIGN(-8)",
      D8: "SIGN(0)",
      D9: "QUOTIENT(5,2)",
      D10: "QUOTIENT(-5,2)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(Math.E, 14);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(2, 12);
    expect(valueOf(r, "D3")?.value).toBe(3);
    expect(valueOf(r, "D4")?.value).toBe(3);
    expect(valueOf(r, "D5")?.value).toBe(2);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(2.5066282746310002, 12);
    expect(valueOf(r, "D7")?.value).toBe(-1);
    expect(valueOf(r, "D8")?.value).toBe(0);
    expect(valueOf(r, "D9")?.value).toBe(2);
    expect(valueOf(r, "D10")?.value).toBe(-2);
  });

  test("CEILING/FLOOR 旧口径与 PRECISE/MATH、MROUND", () => {
    const r = run(formulas({
      D1: "CEILING(2.5,1)",
      D2: "CEILING(-2.5,2)",
      D3: "CEILING(-2.5,-2)",
      D4: "FLOOR(3.7,2)",
      D5: "FLOOR(-2.5,2)",
      D6: "FLOOR(-2.5,-2)",
      D7: "CEILING(2.1,0.1)",
      D8: "CEILING.PRECISE(-2.5,2)",
      D9: "FLOOR.PRECISE(-2.5,2)",
      D10: "CEILING.MATH(-5.5,2)",
      D11: "CEILING.MATH(-5.5,2,-1)",
      D12: "FLOOR.MATH(-5.5,2)",
      D13: "FLOOR.MATH(-5.5,2,-1)",
      D14: "CEILING.MATH(6.7)",
      D15: "MROUND(10,3)",
      D16: "MROUND(-10,-3)",
      D17: "MROUND(1.5,1)",
      D18: "CEILING(2.5,0)",
    }));
    expect(valueOf(r, "D1")?.value).toBe(3);
    expect(valueOf(r, "D2")?.value).toBe(-2);
    expect(valueOf(r, "D3")?.value).toBe(-4);
    expect(valueOf(r, "D4")?.value).toBe(2);
    expect(valueOf(r, "D5")?.value).toBe(-4);
    expect(valueOf(r, "D6")?.value).toBe(-2);
    expect(valueOf(r, "D7")?.value).toBeCloseTo(2.1, 12);
    expect(valueOf(r, "D8")?.value).toBe(-2);
    expect(valueOf(r, "D9")?.value).toBe(-4);
    expect(valueOf(r, "D10")?.value).toBe(-4);
    expect(valueOf(r, "D11")?.value).toBe(-6);
    expect(valueOf(r, "D12")?.value).toBe(-6);
    expect(valueOf(r, "D13")?.value).toBe(-4);
    expect(valueOf(r, "D14")?.value).toBe(7);
    expect(valueOf(r, "D15")?.value).toBe(9);
    expect(valueOf(r, "D16")?.value).toBe(-9);
    expect(valueOf(r, "D17")?.value).toBe(2);
    expect(valueOf(r, "D18")?.value).toBe(0);
  });

  test("TRUNC/EVEN/ODD", () => {
    const r = run(formulas({
      D1: "TRUNC(-8.9)",
      D2: "TRUNC(123.456,2)",
      D3: "TRUNC(123.456,-1)",
      D4: "EVEN(1.5)",
      D5: "EVEN(-1)",
      D6: "EVEN(0)",
      D7: "ODD(2)",
      D8: "ODD(-2)",
      D9: "ODD(0)",
      D10: "ODD(3)",
    }));
    expect(valueOf(r, "D1")?.value).toBe(-8);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(123.45, 12);
    expect(valueOf(r, "D3")?.value).toBe(120);
    expect(valueOf(r, "D4")?.value).toBe(2);
    expect(valueOf(r, "D5")?.value).toBe(-2);
    expect(valueOf(r, "D6")?.value).toBe(0);
    expect(valueOf(r, "D7")?.value).toBe(3);
    expect(valueOf(r, "D8")?.value).toBe(-3);
    expect(valueOf(r, "D9")?.value).toBe(1);
    expect(valueOf(r, "D10")?.value).toBe(3);
  });

  test("GCD/LCM（含区域与截断）", () => {
    const r = run([
      { ref: "A1", value: 12 },
      { ref: "A2", value: 18 },
      { ref: "A3", value: "文本" },
      ...formulas({
        D1: "GCD(5,2)",
        D2: "GCD(24,36)",
        D3: "GCD(A1:A3,30)",
        D4: "LCM(5,2)",
        D5: "LCM(24,36)",
        D6: "GCD(5.9,2.9)",
        D7: "LCM(0,5)",
        D8: "GCD(0,0)",
      }),
    ]);
    expect(valueOf(r, "D1")?.value).toBe(1);
    expect(valueOf(r, "D2")?.value).toBe(12);
    expect(valueOf(r, "D3")?.value).toBe(6);
    expect(valueOf(r, "D4")?.value).toBe(10);
    expect(valueOf(r, "D5")?.value).toBe(72);
    expect(valueOf(r, "D6")?.value).toBe(1);
    expect(valueOf(r, "D7")?.value).toBe(0);
    expect(valueOf(r, "D8")?.value).toBe(0);
  });

  test("阶乘、组合与排列", () => {
    const r = run(formulas({
      D1: "FACT(5)",
      D2: "FACT(0)",
      D3: "FACT(5.9)",
      D4: "FACTDOUBLE(6)",
      D5: "FACTDOUBLE(7)",
      D6: "FACTDOUBLE(0)",
      D7: "COMBIN(10,3)",
      D8: "COMBINA(4,3)",
      D9: "PERMUT(10,3)",
      D10: "PERMUTATIONA(3,2)",
      D11: "MULTINOMIAL(3,3,2)",
      D12: "COMBIN(10,0)",
    }));
    expect(valueOf(r, "D1")?.value).toBe(120);
    expect(valueOf(r, "D2")?.value).toBe(1);
    expect(valueOf(r, "D3")?.value).toBe(120);
    expect(valueOf(r, "D4")?.value).toBe(48);
    expect(valueOf(r, "D5")?.value).toBe(105);
    expect(valueOf(r, "D6")?.value).toBe(1);
    expect(valueOf(r, "D7")?.value).toBe(120);
    expect(valueOf(r, "D8")?.value).toBe(20);
    expect(valueOf(r, "D9")?.value).toBe(720);
    expect(valueOf(r, "D10")?.value).toBe(9);
    expect(valueOf(r, "D11")?.value).toBeCloseTo(560, 9);
    expect(valueOf(r, "D12")?.value).toBe(1);
  });

  test("SERIESSUM 与成对平方和", () => {
    const r = run([
      { ref: "A1", value: 1 },
      { ref: "A2", value: 2 },
      { ref: "A3", value: 3 },
      { ref: "A4", value: 4 },
      { ref: "B1", value: 2 },
      { ref: "B2", value: 4 },
      { ref: "B3", value: 6 },
      { ref: "B4", value: 8 },
      ...formulas({
        // 1 + 2*2 + 3*4 + 4*8 = 49。
        D1: "SERIESSUM(2,0,1,A1:A4)",
        D2: "SUMX2MY2(A1:A4,B1:B4)",
        D3: "SUMX2PY2(A1:A4,B1:B4)",
        D4: "SUMXMY2(A1:A4,B1:B4)",
      }),
    ]);
    expect(valueOf(r, "D1")?.value).toBe(49);
    // (1+4+9+16) - (4+16+36+64) = -90；和为 150；差平方和 30。
    expect(valueOf(r, "D2")?.value).toBe(-90);
    expect(valueOf(r, "D3")?.value).toBe(150);
    expect(valueOf(r, "D4")?.value).toBe(30);
  });

  test("进制转换：正数、places 与补码", () => {
    const r = run(formulas({
      D1: "DEC2BIN(9)",
      D2: "DEC2BIN(9,4)",
      D3: "DEC2BIN(-1)",
      D4: "BIN2DEC(\"1111111111\")",
      D5: "BIN2DEC(\"1000000000\")",
      D6: "DEC2HEX(255)",
      D7: "DEC2HEX(-1)",
      D8: "HEX2DEC(\"FFFFFFFFFF\")",
      D9: "DEC2OCT(8)",
      D10: "OCT2DEC(\"7777777777\")",
      D11: "BIN2HEX(\"1111111111\")",
      D12: "HEX2BIN(\"1F\")",
      D13: "OCT2BIN(\"777\")",
      D14: "BIN2OCT(\"1111111111\")",
      D15: "DEC2BIN(9.9)",
      D16: "HEX2OCT(\"FF\")",
    }));
    expect(valueOf(r, "D1")?.value).toBe("1001");
    expect(valueOf(r, "D2")?.value).toBe("1001");
    expect(valueOf(r, "D3")?.value).toBe("1111111111");
    expect(valueOf(r, "D4")?.value).toBe(-1);
    expect(valueOf(r, "D5")?.value).toBe(-512);
    expect(valueOf(r, "D6")?.value).toBe("FF");
    expect(valueOf(r, "D7")?.value).toBe("FFFFFFFFFF");
    expect(valueOf(r, "D8")?.value).toBe(-1);
    expect(valueOf(r, "D9")?.value).toBe("10");
    expect(valueOf(r, "D10")?.value).toBe(-1);
    expect(valueOf(r, "D11")?.value).toBe("FFFFFFFFFF");
    expect(valueOf(r, "D12")?.value).toBe("11111");
    expect(valueOf(r, "D13")?.value).toBe("111111111");
    expect(valueOf(r, "D14")?.value).toBe("7777777777");
    expect(valueOf(r, "D15")?.value).toBe("1001");
    expect(valueOf(r, "D16")?.value).toBe("377");
  });

  test("DELTA/GESTEP/ERF/ERFC 与参数域错误", () => {
    const r = run(formulas({
      D1: "DELTA(5,5)",
      D2: "DELTA(5)",
      D3: "GESTEP(5,4)",
      D4: "GESTEP(-5)",
      D5: "ERF(0.745)",
      D6: "ERF(0.5,1)",
      D7: "ERFC(1)",
      D8: "ASIN(2)",
      D9: "LN(0)",
      D10: "LOG(10,1)",
      D11: "CEILING(2.5,-1)",
      D12: "MROUND(10,-3)",
      D13: "GCD(-5,2)",
      D14: "FACT(-1)",
      D15: "COMBIN(3,5)",
      D16: "DEC2BIN(512)",
      D17: "BIN2DEC(\"102\")",
      D18: "DEC2BIN(9,2)",
      D19: "ATAN2(0,0)",
      D20: "SIN(1,2)",
      D21: "RANDARRAY(1)",
    }));
    expect(valueOf(r, "D1")?.value).toBe(1);
    expect(valueOf(r, "D2")?.value).toBe(0);
    expect(valueOf(r, "D3")?.value).toBe(1);
    expect(valueOf(r, "D4")?.value).toBe(0);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(0.7079289200957377, 12);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(0.3222009151366684, 12);
    expect(valueOf(r, "D7")?.value).toBeCloseTo(0.15729920705028513, 12);
    for (const ref of ["D8", "D9", "D11", "D12", "D13", "D14", "D15", "D16", "D17", "D18"]) {
      expect(valueOf(r, ref)?.error).toBe("#NUM!");
    }
    expect(valueOf(r, "D10")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "D19")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "D20")?.error).toBe("#VALUE!");
    // RAND 第 411 批、RANDARRAY 第 417 批已做（随机源可
    // 注入）；裸公式格无溢出口径明示 #VALUE!。
    expect(valueOf(r, "D21")?.error).toBe("#VALUE!");
  });
});
