// 第 379 批守卫：电子表格财务函数（本地假表）。
// 覆盖：年金 PV/FV/PMT/IPMT/PPMT/CUMIPMT/CUMPRINC/NPER/
// RATE、现金流 NPV/IRR/MIRR/XNPV/XIRR、EFFECT/NOMINAL、
// 折旧 SLN/SYD/DDB/DB/VDB、FVSCHEDULE、DOLLARDE/FR、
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

function column(col: string, values: (number | string)[]): SheetInput["cells"] {
  return values.map((value, i) => ({ ref: `${col}${i + 1}`, value }));
}

describe("batch379 财务函数", () => {
  test("PMT/PV/FV、期初付与零利率", () => {
    const r = run(formulas({
      D1: "PMT(8%/12,10,10000)",
      D2: "PV(8%/12,10,-1037.0320893591636)",
      D3: "FV(6%/12,10,-200)",
      D4: "FV(6%/12,10,-200,0,1)",
      D5: "PMT(0,10,1000)",
      D6: "PV(0,10,-100,500)",
      D7: "FV(0,10,-200,1000)",
      D8: "PMT(8%/12,10.9,10000)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(-1037.0320893591636, 9);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(10000, 6);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(2045.605281631584, 9);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(2055.8333080397415, 9);
    expect(valueOf(r, "D5")?.value).toBe(-100);
    expect(valueOf(r, "D6")?.value).toBe(500);
    expect(valueOf(r, "D7")?.value).toBe(1000);
    // nper 向零截断。
    expect(valueOf(r, "D8")?.value).toBeCloseTo(-1037.0320893591636, 9);
  });

  test("IPMT/PPMT 与 CUMIPMT/CUMPRINC", () => {
    const r = run(formulas({
      D1: "IPMT(10%/12,1,36,8000)",
      D2: "IPMT(10%/12,2,36,8000)",
      D3: "PPMT(10%/12,1,36,8000)",
      D4: "IPMT(10%/12,1,36,8000,0,1)",
      D5: "CUMIPMT(9%/12,360,125000,13,24,0)",
      D6: "CUMPRINC(9%/12,360,125000,13,24,0)",
      D7: "CUMIPMT(1%,12,1200,1,12,1)",
      D8: "CUMPRINC(1%,12,1200,1,12,1)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(-66.66666666666667, 9);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(-65.0710764092997, 9);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(-191.47083088403394, 9);
    // 期初付首期利息为 0。
    expect(valueOf(r, "D4")?.value).toBe(0);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(-11135.232130750874, 6);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(-934.1071234208495, 6);
    expect(valueOf(r, "D7")?.value).toBeCloseTo(-66.75500689912936, 9);
    expect(valueOf(r, "D8")?.value).toBeCloseTo(-1200, 6);
  });

  test("NPER/RATE 求解与无解", () => {
    const r = run(formulas({
      D1: "NPER(12%/12,-100,-1000,10000,1)",
      D2: "NPER(0,-100,1000)",
      D3: "RATE(48,-200,8000)",
      D4: "RATE(10,-1037.0320893591636,10000)",
      D5: "RATE(10,100,1000)",
      D6: "NPER(1%,100,1000,20000)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(59.6738656742946, 9);
    expect(valueOf(r, "D2")?.value).toBe(10);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(0.00770147248820204, 12);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(0.08 / 12, 12);
    expect(valueOf(r, "D5")?.error).toBe("#NUM!");
    expect(valueOf(r, "D6")?.error).toBe("#NUM!");
  });

  test("NPV/IRR/MIRR 现金流区域", () => {
    const r = run([
      ...column("A", [-70000, 12000, 15000, 18000, 21000, 26000]),
      ...column("B", [-120000, 39000, 30000, 21000, 37000, 46000]),
      ...formulas({
        D1: "NPV(10%,10000,3000,4200,6800)",
        D2: "IRR(A1:A6)",
        D3: "IRR(B1:B6,0.1)",
        D4: "MIRR(B1:B6,10%,12%)",
        D5: "NPV(10%,A2:A6)",
      }),
    ]);
    expect(valueOf(r, "D1")?.value).toBeCloseTo(19370.261594153402, 6);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.0866309480365316, 12);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(0.130735539470838, 12);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(0.1260941303659051, 12);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(
      12000 / 1.1 + 15000 / 1.1 ** 2 + 18000 / 1.1 ** 3
      + 21000 / 1.1 ** 4 + 26000 / 1.1 ** 5, 6,
    );
  });

  test("XNPV/XIRR 日期配对与日期域错误", () => {
    const r = run([
      ...column("A", [-10000, 2750, 4250, 3250, 2750]),
      ...formulas({
        B1: "DATE(2008,1,1)",
        B2: "DATE(2008,3,1)",
        B3: "DATE(2008,10,30)",
        B4: "DATE(2009,2,15)",
        B5: "DATE(2009,4,1)",
        C1: "DATE(2009,4,1)",
        C2: "DATE(2008,1,1)",
        C3: "DATE(2008,3,1)",
        C4: "DATE(2008,10,30)",
        C5: "DATE(2009,2,15)",
        D1: "XNPV(9%,A1:A5,B1:B5)",
        D2: "XIRR(A1:A5,B1:B5)",
        D3: "_xlfn.XIRR(A1:A5,B1:B5,0.1)",
        D4: "XNPV(9%,A1:A5,C1:C5)",
        D5: "XNPV(9%,A1:A4,B1:B5)",
      }),
    ]);
    expect(valueOf(r, "D1")?.value).toBeCloseTo(2086.6476020315354, 6);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.373362533518832, 12);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(0.373362533518832, 12);
    // 首个日期改晚后其余日期早于首日。
    expect(valueOf(r, "D4")?.error).toBe("#NUM!");
    expect(valueOf(r, "D5")?.error).toBe("#VALUE!");
  });

  test("EFFECT/NOMINAL、DOLLARDE/FR 与 FVSCHEDULE", () => {
    const r = run([
      ...column("A", [0.09, 0.11, 0.1]),
      ...formulas({
        D1: "EFFECT(5.25%,4)",
        D2: "NOMINAL(5.354266737075819%,4)",
        D3: "DOLLARDE(1.02,16)",
        D4: "DOLLARFR(1.125,16)",
        D5: "FVSCHEDULE(1000,A1:A3)",
        D6: "DOLLARDE(-1.02,16)",
      }),
    ]);
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.05354266737075819, 12);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.0525, 12);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(1.125, 12);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(1.02, 12);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(1330.89, 9);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(-1.125, 12);
  });

  test("SLN/SYD/DDB 折旧", () => {
    const r = run(formulas({
      D1: "SLN(30000,7500,10)",
      D2: "SYD(30000,7500,10,1)",
      D3: "SYD(30000,7500,10,10)",
      D4: "DDB(2400,300,10,1)",
      D5: "DDB(2400,300,10,2)",
      D6: "DDB(2400,300,10,10)",
      D7: "DDB(2400,300,10,1,1.5)",
    }));
    expect(valueOf(r, "D1")?.value).toBe(2250);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(4090.909090909091, 9);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(409.09090909090907, 9);
    expect(valueOf(r, "D4")?.value).toBe(480);
    expect(valueOf(r, "D5")?.value).toBe(384);
    // 末期折到残值封顶。
    expect(valueOf(r, "D6")?.value).toBeCloseTo(22.1225472, 9);
    expect(valueOf(r, "D7")?.value).toBe(360);
  });

  test("DB 固定余额与 VDB 切换直线法", () => {
    const r = run(formulas({
      D1: "DB(1000000,100000,6,1,7)",
      D2: "DB(1000000,100000,6,2,7)",
      D3: "DB(1000000,100000,6,7,7)",
      D4: "VDB(2400,300,10,0,1)",
      D5: "VDB(2400,300,10,0,0.875,1.5)",
      D6: "VDB(2400,300,10,0,5)",
      D7: "VDB(10000,1000,10,8,10)",
      D8: "VDB(10000,1000,10,8,10,2,TRUE)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(186083.33333333334, 6);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(259639.41666666666, 6);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(15845.098473848082, 6);
    expect(valueOf(r, "D4")?.value).toBe(480);
    expect(valueOf(r, "D5")?.value).toBe(315);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(1613.568, 9);
    // 第 9 期直线法大于双倍余额，切换后两年各折一半剩余。
    expect(valueOf(r, "D7")?.value).toBeCloseTo(677.7216, 9);
    expect(valueOf(r, "D8")?.value).toBeCloseTo(603.979776, 9);
  });

  test("参数域错误明示", () => {
    const r = run([
      ...column("A", [100, 200, 300]),
      ...formulas({
        D1: "IRR(A1:A3)",
        D2: "MIRR(A1:A3,10%,12%)",
        D3: "EFFECT(0,4)",
        D4: "DOLLARDE(1.02,0)",
        D5: "SYD(30000,7500,10,11)",
        D6: "CUMIPMT(0,360,125000,13,24,0)",
        D7: "IPMT(10%/12,37,36,8000)",
        D8: "NPV(-1,100)",
        D9: "DB(1000000,100000,6,7,12)",
        D10: "VDB(2400,300,10,0,11)",
      }),
    ]);
    expect(valueOf(r, "D1")?.error).toBe("#NUM!");
    expect(valueOf(r, "D2")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "D3")?.error).toBe("#NUM!");
    expect(valueOf(r, "D4")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "D5")?.error).toBe("#NUM!");
    expect(valueOf(r, "D6")?.error).toBe("#NUM!");
    expect(valueOf(r, "D7")?.error).toBe("#NUM!");
    expect(valueOf(r, "D8")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "D9")?.error).toBe("#NUM!");
    expect(valueOf(r, "D10")?.error).toBe("#NUM!");
  });

  test("参数个数与未知财务函数", () => {
    const r = run(formulas({
      D1: "PV(0.1,10)",
      D2: "IRR()",
      D3: "CUMIPMT(9%/12,360,125000,13,24)",
      D4: "ODDFPRICE(DATE(2024,1,1),DATE(2025,1,1),DATE(2024,7,1),5%,5%,100,2)",
    }));
    expect(valueOf(r, "D1")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D2")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D3")?.error).toBe("#VALUE!");
    // 不规则首期债券第 399 批已支持，此处参数不足 #VALUE!。
    expect(valueOf(r, "D4")?.error).toBe("#VALUE!");
  });
});
