// 第 375 批守卫：电子表格分布函数（本地假表）。
// 覆盖：正态 CDF/PDF/逆、T/卡方/F 分布与逆、指数/对数正态、
// 伽马/贝塔/威布尔、二项/泊松/负二项、旧名与参数域错误。
// 期望值取标准分布表数值（与 scipy 对照核定）。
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

describe("batch375 分布函数", () => {
  test("NORM.S.DIST/INV、PHI/GAUSS、旧名与 _xlfn. 前缀", () => {
    const r = run(formulas({
      D1: "NORM.S.DIST(1.96,TRUE)",
      D2: "NORM.S.DIST(0,FALSE)",
      D3: "NORM.S.INV(0.975)",
      D4: "NORMSDIST(-1.96)",
      D5: "NORMSINV(0.5)",
      D6: "PHI(0)",
      D7: "GAUSS(1.96)",
      D8: "_xlfn.NORM.S.DIST(1.96,TRUE)",
      D9: "NORM.S.INV(0)",
      D10: "NORM.S.INV(1)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.9750021048517796, 10);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.3989422804014327, 12);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(1.9599639845400536, 9);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(0.0249978951482204, 10);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(0, 12);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(0.3989422804014327, 12);
    expect(valueOf(r, "D7")?.value).toBeCloseTo(0.4750021048517796, 10);
    expect(valueOf(r, "D8")?.value).toBeCloseTo(0.9750021048517796, 10);
    expect(valueOf(r, "D9")?.error).toBe("#NUM!");
    expect(valueOf(r, "D10")?.error).toBe("#NUM!");
  });

  test("NORM.DIST/INV、STANDARDIZE、标准差域外", () => {
    const r = run(formulas({
      D1: "NORM.DIST(42,40,1.5,TRUE)",
      D2: "NORM.DIST(42,40,1.5,FALSE)",
      D3: "NORM.INV(0.9087887802741321,40,1.5)",
      D4: "STANDARDIZE(42,40,1.5)",
      D5: "NORMDIST(42,40,1.5,TRUE)",
      D6: "NORM.DIST(42,40,0,TRUE)",
      D7: "NORM.INV(0.5,40,-1)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.9087887802741321, 10);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.10934004978399577, 10);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(42, 7);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(4 / 3, 12);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(0.9087887802741321, 10);
    expect(valueOf(r, "D6")?.error).toBe("#NUM!");
    expect(valueOf(r, "D7")?.error).toBe("#NUM!");
  });

  test("T.DIST/RT/2T 与 T.INV/2T、旧名 TDIST/TINV", () => {
    const r = run(formulas({
      D1: "T.DIST(1,10,TRUE)",
      D2: "T.DIST(0,5,FALSE)",
      D3: "T.DIST.RT(1,10)",
      D4: "T.DIST.2T(2.228138852,10)",
      D5: "T.INV(0.975,10)",
      D6: "T.INV.2T(0.05,10)",
      D7: "TDIST(2.228138852,10,2)",
      D8: "TDIST(2.228138852,10,1)",
      D9: "TINV(0.05,10)",
      D10: "T.DIST.2T(-1,10)",
      D11: "T.DIST(1,0,TRUE)",
      D12: "T.INV.2T(1,10)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.82955343384897, 9);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.37960668982249446, 10);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(0.17044656615103, 9);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(0.05, 8);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(2.2281388519649385, 8);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(2.2281388519649385, 8);
    expect(valueOf(r, "D7")?.value).toBeCloseTo(0.05, 8);
    expect(valueOf(r, "D8")?.value).toBeCloseTo(0.025, 8);
    expect(valueOf(r, "D9")?.value).toBeCloseTo(2.2281388519649385, 8);
    expect(valueOf(r, "D10")?.error).toBe("#NUM!");
    expect(valueOf(r, "D11")?.error).toBe("#NUM!");
    expect(valueOf(r, "D12")?.value).toBe(0);
  });

  test("CHISQ.DIST/RT/INV 与旧名、自由度截断", () => {
    const r = run(formulas({
      D1: "CHISQ.DIST(18.30703805,10,TRUE)",
      D2: "CHISQ.DIST.RT(18.30703805,10)",
      D3: "CHISQ.DIST(5,4,FALSE)",
      D4: "CHISQ.INV(0.95,10)",
      D5: "CHISQ.INV.RT(0.05,10)",
      D6: "CHIDIST(18.30703805,10)",
      D7: "CHIINV(0.05,10)",
      D8: "CHISQ.DIST(-1,10,TRUE)",
      D9: "CHISQ.INV(0.95,10.9)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.95, 8);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.05, 8);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(0.1026062482798735, 10);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(18.307038053275146, 7);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(18.307038053275146, 7);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(0.05, 8);
    expect(valueOf(r, "D7")?.value).toBeCloseTo(18.307038053275146, 7);
    expect(valueOf(r, "D8")?.error).toBe("#NUM!");
    expect(valueOf(r, "D9")?.value).toBeCloseTo(18.307038053275146, 7);
  });

  test("F.DIST/RT/INV 与旧名", () => {
    const r = run(formulas({
      D1: "F.DIST(3.32583453,5,10,TRUE)",
      D2: "F.DIST.RT(3.32583453,5,10)",
      D3: "F.DIST(1,5,10,FALSE)",
      D4: "F.INV(0.95,5,10)",
      D5: "F.INV.RT(0.05,5,10)",
      D6: "FDIST(3.32583453,5,10)",
      D7: "FINV(0.05,5,10)",
      D8: "F.DIST(-1,5,10,TRUE)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.95, 8);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.05, 8);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(0.4954797834866378, 9);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(3.3258345304130112, 7);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(3.3258345304130112, 7);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(0.05, 8);
    expect(valueOf(r, "D7")?.value).toBeCloseTo(3.3258345304130112, 7);
    expect(valueOf(r, "D8")?.error).toBe("#NUM!");
  });

  test("EXPON.DIST 与 LOGNORM.DIST/INV、旧名", () => {
    const r = run(formulas({
      D1: "EXPON.DIST(0.2,10,TRUE)",
      D2: "EXPON.DIST(0.2,10,FALSE)",
      D3: "EXPONDIST(0.2,10,TRUE)",
      D4: "LOGNORM.DIST(4,3.5,1.2,TRUE)",
      D5: "LOGNORM.INV(0.9,3.5,1.2)",
      D6: "LOGNORMDIST(4,3.5,1.2)",
      D7: "LOGINV(0.9,3.5,1.2)",
      D8: "EXPON.DIST(-0.2,10,TRUE)",
      D9: "LOGNORM.DIST(0,3.5,1.2,TRUE)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.8646647167633873, 12);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(1.353352832366127, 12);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(0.8646647167633873, 12);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(0.03908355570680047, 10);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(154.14009222255572, 6);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(0.03908355570680047, 10);
    expect(valueOf(r, "D7")?.value).toBeCloseTo(154.14009222255572, 6);
    expect(valueOf(r, "D8")?.error).toBe("#NUM!");
    expect(valueOf(r, "D9")?.error).toBe("#NUM!");
  });

  test("GAMMA.DIST/INV、BETA.DIST/INV（含上下界）、WEIBULL.DIST", () => {
    const r = run(formulas({
      D1: "GAMMA.DIST(10,9,2,TRUE)",
      D2: "GAMMA.INV(0.95,9,2)",
      D3: "GAMMADIST(10,9,2,TRUE)",
      D4: "BETA.DIST(0.4,2,5,TRUE)",
      D5: "BETA.INV(0.9,2,5)",
      D6: "BETA.DIST(0.5,2,2,TRUE)",
      D7: "BETA.DIST(5,2,2,TRUE,0,10)",
      D8: "BETADIST(0.4,2,5)",
      D9: "WEIBULL.DIST(105,20,100,TRUE)",
      D10: "WEIBULL(105,20,100,TRUE)",
      D11: "BETA.DIST(1.5,2,5,TRUE)",
      D12: "GAMMA.DIST(10,0,2,TRUE)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.0680936347218484, 10);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(28.869299430392623, 7);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(0.0680936347218484, 10);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(0.76672, 10);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(0.5103163065514917, 9);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(0.5, 12);
    expect(valueOf(r, "D7")?.value).toBeCloseTo(0.5, 12);
    expect(valueOf(r, "D8")?.value).toBeCloseTo(0.76672, 10);
    expect(valueOf(r, "D9")?.value).toBeCloseTo(0.9295813900692769, 10);
    expect(valueOf(r, "D10")?.value).toBeCloseTo(0.9295813900692769, 10);
    expect(valueOf(r, "D11")?.error).toBe("#NUM!");
    expect(valueOf(r, "D12")?.error).toBe("#NUM!");
  });

  test("BINOM.DIST/INV、POISSON.DIST、NEGBINOM.DIST 与旧名", () => {
    const r = run(formulas({
      D1: "BINOM.DIST(6,10,0.5,FALSE)",
      D2: "BINOM.DIST(6,10,0.5,TRUE)",
      D3: "BINOM.INV(10,0.5,0.828125)",
      D4: "CRITBINOM(10,0.5,0.9)",
      D5: "POISSON.DIST(2,5,FALSE)",
      D6: "POISSON.DIST(2,5,TRUE)",
      D7: "POISSON(2,5,TRUE)",
      D8: "NEGBINOM.DIST(10,5,0.25,FALSE)",
      D9: "NEGBINOM.DIST(10,5,0.25,TRUE)",
      D10: "NEGBINOMDIST(10,5,0.25)",
      D11: "BINOM.DIST(11,10,0.5,TRUE)",
      D12: "POISSON.DIST(-1,5,TRUE)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.205078125, 12);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.828125, 12);
    expect(valueOf(r, "D3")?.value).toBe(6);
    expect(valueOf(r, "D4")?.value).toBe(7);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(0.08422433748856832, 12);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(0.12465201948308108, 12);
    expect(valueOf(r, "D7")?.value).toBeCloseTo(0.12465201948308108, 12);
    expect(valueOf(r, "D8")?.value).toBeCloseTo(0.05504866037517788, 10);
    expect(valueOf(r, "D9")?.value).toBeCloseTo(0.3135140584781766, 10);
    expect(valueOf(r, "D10")?.value).toBeCloseTo(0.05504866037517788, 10);
    expect(valueOf(r, "D11")?.error).toBe("#NUM!");
    expect(valueOf(r, "D12")?.error).toBe("#NUM!");
  });

  test("端点密度与退化参数明示、不回无穷", () => {
    const r = run(formulas({
      D1: "GAMMA.DIST(0,0.5,2,FALSE)",
      D2: "GAMMA.DIST(0,1,2,FALSE)",
      D3: "GAMMA.DIST(0,2,2,FALSE)",
      D4: "CHISQ.DIST(0,2,FALSE)",
      D5: "BINOM.DIST(0,10,0,FALSE)",
      D6: "BINOM.DIST(3,10,0,FALSE)",
      D7: "BINOM.DIST(10,10,1,TRUE)",
      D8: "POISSON.DIST(0,0,FALSE)",
      D9: "POISSON.DIST(2,0,TRUE)",
      D10: "NEGBINOM.DIST(0,5,1,FALSE)",
    }));
    expect(valueOf(r, "D1")?.error).toBe("#NUM!");
    expect(valueOf(r, "D2")?.value).toBe(0.5);
    expect(valueOf(r, "D3")?.value).toBe(0);
    expect(valueOf(r, "D4")?.value).toBe(0.5);
    expect(valueOf(r, "D5")?.value).toBe(1);
    expect(valueOf(r, "D6")?.value).toBe(0);
    expect(valueOf(r, "D7")?.value).toBe(1);
    expect(valueOf(r, "D8")?.value).toBe(1);
    expect(valueOf(r, "D9")?.value).toBe(1);
    expect(valueOf(r, "D10")?.value).toBe(1);
  });

  test("参数个数与未知分布函数", () => {
    const r = run(formulas({
      D1: "NORM.S.DIST(1)",
      D2: "T.DIST(1,10)",
      D3: "MODE.MULT({1,1,2,2})",
      D4: "NORM.S.INV(0.5,1)",
    }));
    expect(valueOf(r, "D1")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D2")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D3")?.error).toBe("#VALUE!"); // 第 417 批数组结果裸格无溢出
    expect(valueOf(r, "D4")?.error).toBe("#VALUE!");
  });
});
