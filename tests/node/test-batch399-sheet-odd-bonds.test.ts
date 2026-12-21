// 第 399 批守卫：电子表格不规则首/末期债券函数（本地
// 假表）。覆盖 ODDFPRICE/ODDLPRICE/ODDFYIELD/ODDLYIELD
// 的短/长首期、短/长末期、准付息期分段、单利折现、求逆
// 往返与参数域。期望值取 Excel 文档例并独立复算核定。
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

describe("batch399 不规则首/末期债券函数", () => {
  test("ODDFPRICE 短首期（Excel 文档例，实际/实际）", () => {
    const r = run(formulas({
      D1: "ODDFPRICE(DATE(2008,11,11),DATE(2021,3,1),DATE(2008,10,15),DATE(2009,3,1),7.85%,6.25%,100,2,1)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(113.597717474079, 9);
  });

  test("ODDFYIELD 短首期（Excel 文档例，30/360）", () => {
    const r = run(formulas({
      D1: "ODDFYIELD(DATE(2008,11,11),DATE(2021,3,1),DATE(2008,10,15),DATE(2009,3,1),5.75%,84.5,100,2,0)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.07724554159781741, 12);
  });

  test("ODDFPRICE 长首期（结算在准付息日边界）", () => {
    // 首期 9 个月付息额 4.5，结算在准付息日、距首期付息
    // 整一期，应计 1.5；现金流 4.5/3/103 按 2% 折现。
    const r = run(formulas({
      D1: "ODDFPRICE(DATE(2024,4,15),DATE(2025,10,15),DATE(2024,1,15),DATE(2024,10,15),6%,4%,100,2,0)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(102.85447150794188, 10);
  });

  test("ODDFPRICE 长首期（结算在首个准付息段内）", () => {
    const r = run(formulas({
      D1: "ODDFPRICE(DATE(2024,2,15),DATE(2025,10,15),DATE(2024,1,15),DATE(2024,10,15),6%,4%,100,2,0)",
      // 求逆往返：长首期价格喂回 ODDFYIELD 应还原收益率。
      D2: "ODDFYIELD(DATE(2024,2,15),DATE(2025,10,15),DATE(2024,1,15),DATE(2024,10,15),6%,D1,100,2,0)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(103.16790905556269, 10);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.04, 10);
  });

  test("ODDFPRICE 季付短首期与赎回价非 100", () => {
    const r = run(formulas({
      D1: "ODDFPRICE(DATE(2024,3,15),DATE(2025,4,15),DATE(2024,2,15),DATE(2024,4,15),8%,6%,100,4,0)",
      D2: "ODDFPRICE(DATE(2024,3,15),DATE(2025,7,15),DATE(2024,2,15),DATE(2024,7,15),5%,5%,105,2,4)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(102.08265989641511, 10);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(104.68132401038726, 10);
  });

  test("ODDLPRICE 长末期（Excel 文档例，单利折现）", () => {
    const r = run(formulas({
      D1: "ODDLPRICE(DATE(2008,2,7),DATE(2008,6,15),DATE(2007,10,15),3.75%,4.05%,100,2,0)",
      D2: "ODDLYIELD(DATE(2008,2,7),DATE(2008,6,15),DATE(2007,10,15),3.75%,D1,100,2,0)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(99.87828601472134, 10);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.0405, 10);
  });

  test("ODDLPRICE 短末期与恰一整期", () => {
    const r = run(formulas({
      D1: "ODDLPRICE(DATE(2024,3,15),DATE(2024,5,15),DATE(2024,1,15),6%,4%,100,2,0)",
      // 末期恰一整期照常计算（与首期口径不同）。
      D2: "ODDLPRICE(DATE(2024,3,15),DATE(2024,7,15),DATE(2024,1,15),6%,4%,100,2,0)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(100.32450331125828, 10);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(100.64473684210526, 10);
  });

  test("ODDLPRICE 长末期实际/实际分段", () => {
    const r = run(formulas({
      D1: "ODDLPRICE(DATE(2024,6,15),DATE(2024,10,15),DATE(2024,1,15),6%,4%,100,2,1)",
      D2: "ODDLYIELD(DATE(2024,6,15),DATE(2024,10,15),DATE(2024,1,15),6%,D1,100,2,1)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(100.62323339820357, 10);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.04, 10);
  });

  test("日期顺序与首期口径错误", () => {
    const r = run(formulas({
      // 结算不晚于发行。
      D1: "ODDFPRICE(DATE(2024,1,15),DATE(2025,10,15),DATE(2024,1,15),DATE(2024,10,15),6%,4%,100,2,0)",
      // 结算已过首期付息日。
      D2: "ODDFPRICE(DATE(2024,10,15),DATE(2025,10,15),DATE(2024,1,15),DATE(2024,10,15),6%,4%,100,2,0)",
      // 首期恰一整期，请用 PRICE。
      D3: "ODDFPRICE(DATE(2024,6,15),DATE(2025,10,15),DATE(2024,4,15),DATE(2024,10,15),6%,4%,100,2,0)",
      // 首期付息日不在到期日付息表上。
      D4: "ODDFPRICE(DATE(2024,2,15),DATE(2025,11,15),DATE(2024,1,15),DATE(2024,10,15),6%,4%,100,2,0)",
      // 结算不晚于末期付息日。
      D5: "ODDLPRICE(DATE(2024,1,15),DATE(2024,10,15),DATE(2024,1,15),6%,4%,100,2,0)",
      // 结算已到到期日。
      D6: "ODDLPRICE(DATE(2024,10,15),DATE(2024,10,15),DATE(2024,1,15),6%,4%,100,2,0)",
    }));
    for (const ref of ["D1", "D2", "D3", "D4", "D5", "D6"]) {
      expect(valueOf(r, ref)?.error).toBe("#NUM!");
    }
  });

  test("参数域与个数错误", () => {
    const r = run(formulas({
      D1: "ODDFPRICE(DATE(2024,2,15),DATE(2025,10,15),DATE(2024,1,15),DATE(2024,10,15),-6%,4%,100,2,0)",
      D2: "ODDFPRICE(DATE(2024,2,15),DATE(2025,10,15),DATE(2024,1,15),DATE(2024,10,15),6%,-4%,100,2,0)",
      D3: "ODDFYIELD(DATE(2024,2,15),DATE(2025,10,15),DATE(2024,1,15),DATE(2024,10,15),6%,0,100,2,0)",
      D4: "ODDLPRICE(DATE(2024,3,15),DATE(2024,10,15),DATE(2024,1,15),6%,4%,0,2,0)",
      D5: "ODDLPRICE(DATE(2024,3,15),DATE(2024,10,15),DATE(2024,1,15),6%,4%,100,3,0)",
      D6: "ODDLYIELD(DATE(2024,3,15),DATE(2024,10,15),DATE(2024,1,15),6%,100,100,2,5)",
      D7: "ODDFPRICE(DATE(2024,2,15),DATE(2025,10,15),DATE(2024,1,15),DATE(2024,10,15),6%,4%,100)",
      D8: "ODDLPRICE(DATE(2024,3,15),DATE(2024,10,15),DATE(2024,1,15),6%,4%,100)",
    }));
    for (const ref of ["D1", "D2", "D3", "D4", "D5", "D6"]) {
      expect(valueOf(r, ref)?.error).toBe("#NUM!");
    }
    expect(valueOf(r, "D7")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D8")?.error).toBe("#VALUE!");
  });
});
