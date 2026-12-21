// 第 377 批守卫：电子表格其余分布与检验函数（本地假表）。
// 覆盖：HYPGEOM.DIST/BINOM.DIST.RANGE/CONFIDENCE.NORM·T/
// Z.TEST/T.TEST（配对/等方差/Welch）/F.TEST/CHISQ.TEST、
// GAMMA/GAMMALN/FISHER、旧名与参数域错误。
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

function column(col: string, values: (number | string)[]): SheetInput["cells"] {
  return values.map((value, i) => ({ ref: `${col}${i + 1}`, value }));
}

const T_A = [3, 4, 5, 8, 9, 1, 2, 4, 5];
const T_B = [6, 19, 3, 2, 14, 4, 5, 17, 1];

describe("batch377 其余分布与检验函数", () => {
  test("HYPGEOM.DIST 概率/累积、旧名与参数域", () => {
    const r = run(formulas({
      D1: "HYPGEOM.DIST(1,4,8,20,FALSE)",
      D2: "HYPGEOM.DIST(1,4,8,20,TRUE)",
      D3: "HYPGEOMDIST(1,4,8,20)",
      D4: "_xlfn.HYPGEOM.DIST(1,4,8,20,TRUE)",
      D5: "HYPGEOM.DIST(0,5,9,10,FALSE)",
      D6: "HYPGEOM.DIST(5,4,8,20,FALSE)",
      D7: "HYPGEOM.DIST(1,21,8,20,FALSE)",
      D8: "HYPGEOM.DIST(0,4,0,20,FALSE)",
      D9: "HYPGEOM.DIST(1.9,4,8,20,FALSE)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.36326109391124867, 10);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.4654282765737874, 10);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(0.36326109391124867, 10);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(0.4654282765737874, 10);
    // 样本成功数低于可行下限：概率为 0，不报错。
    expect(valueOf(r, "D5")?.value).toBe(0);
    expect(valueOf(r, "D6")?.error).toBe("#NUM!");
    expect(valueOf(r, "D7")?.error).toBe("#NUM!");
    expect(valueOf(r, "D8")?.error).toBe("#NUM!");
    // 计数参数向零截断。
    expect(valueOf(r, "D9")?.value).toBeCloseTo(0.36326109391124867, 10);
  });

  test("BINOM.DIST.RANGE 恰等/区间与参数域", () => {
    const r = run(formulas({
      D1: "BINOM.DIST.RANGE(60,0.75,48)",
      D2: "BINOM.DIST.RANGE(60,0.75,45,50)",
      D3: "BINOM.DIST.RANGE(10,0.5,4,6)",
      D4: "BINOM.DIST.RANGE(10,0.5,0,10)",
      D5: "BINOM.DIST.RANGE(10,0.5,6,4)",
      D6: "BINOM.DIST.RANGE(10,0.5,11)",
      D7: "BINOM.DIST.RANGE(10,1.5,5)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.0839749674290382, 10);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.5236297934718878, 10);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(0.65625, 12);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(1, 12);
    expect(valueOf(r, "D5")?.error).toBe("#NUM!");
    expect(valueOf(r, "D6")?.error).toBe("#NUM!");
    expect(valueOf(r, "D7")?.error).toBe("#NUM!");
  });

  test("CONFIDENCE.NORM/T、旧名与参数域", () => {
    const r = run(formulas({
      D1: "CONFIDENCE.NORM(0.05,2.5,50)",
      D2: "CONFIDENCE.T(0.05,2.5,50)",
      D3: "CONFIDENCE(0.05,2.5,50)",
      D4: "CONFIDENCE.NORM(0,2.5,50)",
      D5: "CONFIDENCE.NORM(0.05,0,50)",
      D6: "CONFIDENCE.T(0.05,2.5,1)",
      D7: "CONFIDENCE.NORM(0.05,2.5,0)",
      D8: "CONFIDENCE.NORM(0.05,2.5,50.9)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.6929519121748389, 10);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.7104921378059329, 7);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(0.6929519121748389, 10);
    expect(valueOf(r, "D4")?.error).toBe("#NUM!");
    expect(valueOf(r, "D5")?.error).toBe("#NUM!");
    expect(valueOf(r, "D6")?.error).toBe("#NUM!");
    expect(valueOf(r, "D7")?.error).toBe("#NUM!");
    expect(valueOf(r, "D8")?.value).toBeCloseTo(0.6929519121748389, 10);
  });

  test("GAMMA/GAMMALN/FISHER 与参数域", () => {
    const r = run(formulas({
      D1: "GAMMA(2.5)",
      D2: "GAMMA(-0.5)",
      D3: "GAMMA(0)",
      D4: "GAMMA(-2)",
      D5: "GAMMALN(4)",
      D6: "GAMMALN.PRECISE(4)",
      D7: "GAMMALN(0)",
      D8: "FISHER(0.75)",
      D9: "FISHER(1)",
      D10: "FISHERINV(0.9729550745276566)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(1.3293403881791372, 10);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(-3.544907701811032, 10);
    expect(valueOf(r, "D3")?.error).toBe("#NUM!");
    expect(valueOf(r, "D4")?.error).toBe("#NUM!");
    expect(valueOf(r, "D5")?.value).toBeCloseTo(1.7917594692280554, 10);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(1.7917594692280554, 10);
    expect(valueOf(r, "D7")?.error).toBe("#NUM!");
    expect(valueOf(r, "D8")?.value).toBeCloseTo(0.9729550745276566, 12);
    expect(valueOf(r, "D9")?.error).toBe("#NUM!");
    expect(valueOf(r, "D10")?.value).toBeCloseTo(0.75, 12);
  });

  test("Z.TEST 省略/给定 sigma、旧名与退化", () => {
    const r = run([
      ...column("A", [3, 6, 7, 8, 6, 5, 4, 2, 1, 9]),
      ...formulas({
        D1: "Z.TEST(A1:A10,4)",
        D2: "Z.TEST(A1:A10,4,2)",
        D3: "ZTEST(A1:A10,4)",
        D4: "Z.TEST(A1:A10,4,0)",
        D5: "Z.TEST(C1:C3,4)",
        D6: "Z.TEST(A1:A1,4)",
      }),
    ]);
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.09057419685136381, 10);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.040995160500191474, 10);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(0.09057419685136381, 10);
    expect(valueOf(r, "D4")?.error).toBe("#NUM!");
    expect(valueOf(r, "D5")?.error).toBe("#N/A");
    expect(valueOf(r, "D6")?.error).toBe("#DIV/0!");
  });

  test("T.TEST 配对（type 1）双尾/单尾与旧名", () => {
    const r = run([
      ...column("A", T_A),
      ...column("B", T_B),
      ...formulas({
        D1: "T.TEST(A1:A9,B1:B9,2,1)",
        D2: "T.TEST(A1:A9,B1:B9,1,1)",
        D3: "TTEST(A1:A9,B1:B9,2,1)",
        D4: "T.TEST(A1:A9,B1:B8,2,1)",
      }),
    ]);
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.19601578492528215, 10);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.09800789246264108, 10);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(0.19601578492528215, 10);
    expect(valueOf(r, "D4")?.error).toBe("#N/A");
  });

  test("T.TEST 等方差/Welch（type 2/3）与参数域", () => {
    const r = run([
      ...column("A", T_A),
      ...column("B", T_B),
      ...formulas({
        D1: "T.TEST(A1:A9,B1:B9,2,2)",
        D2: "T.TEST(A1:A9,B1:B9,2,3)",
        D3: "T.TEST(A1:A9,B1:B9,1,3)",
        D4: "T.TEST(A1:A9,B1:B9,3,2)",
        D5: "T.TEST(A1:A9,B1:B9,2,4)",
        D6: "T.TEST(A1:A1,B1:B9,2,2)",
      }),
    ]);
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.19199588676039628, 10);
    // Welch 自由度不取整：与 scipy 连续自由度一致。
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.2022939233686779, 10);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(0.10114696168433895, 10);
    expect(valueOf(r, "D4")?.error).toBe("#NUM!");
    expect(valueOf(r, "D5")?.error).toBe("#NUM!");
    expect(valueOf(r, "D6")?.error).toBe("#DIV/0!");
  });

  test("F.TEST 双尾、旧名与退化", () => {
    const r = run([
      ...column("A", [6, 7, 9, 15, 21]),
      ...column("B", [20, 28, 31, 38, 40]),
      ...column("C", [5, 5, 5]),
      ...column("D", [7, 7, 7]),
      ...formulas({
        F1: "F.TEST(A1:A5,B1:B5)",
        F2: "FTEST(A1:A5,B1:B5)",
        F3: "F.TEST(A1:A5,A1:A5)",
        F4: "F.TEST(C1:C3,D1:D3)",
        F5: "F.TEST(C1:C3,A1:A3)",
      }),
    ]);
    expect(valueOf(r, "F1")?.value).toBeCloseTo(0.6483178467861745, 10);
    expect(valueOf(r, "F2")?.value).toBeCloseTo(0.6483178467861745, 10);
    expect(valueOf(r, "F3")?.value).toBeCloseTo(1, 12);
    expect(valueOf(r, "F4")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "F5")?.value).toBe(0);
  });

  test("CHISQ.TEST 独立性检验、旧名与退化", () => {
    const grid = (col: string, rows: number[][]): SheetInput["cells"] =>
      rows.flatMap((row, ri) =>
        row.map((value, ci) => ({
          ref: `${String.fromCharCode(col.charCodeAt(0) + ci)}${ri + 1}`,
          value,
        })));
    const r = run([
      ...grid("A", [[58, 35], [11, 25], [10, 23]]),
      ...grid("C", [[45.35, 47.65], [17.56, 18.44], [15.09, 17.91]]),
      ...grid("G", [[10, 0], [10, 10]]),
      ...formulas({
        F1: "CHISQ.TEST(A1:B3,C1:D3)",
        F2: "CHITEST(A1:B3,C1:D3)",
        F3: "CHISQ.TEST(A1:B3,C1:D2)",
        F4: "CHISQ.TEST(A1:B1,C1:D1)",
        F5: "CHISQ.TEST(A1:B2,G1:H2)",
      }),
    ]);
    expect(valueOf(r, "F1")?.value).toBeCloseTo(0.0006007247832687691, 12);
    expect(valueOf(r, "F2")?.value).toBeCloseTo(0.0006007247832687691, 12);
    expect(valueOf(r, "F3")?.error).toBe("#N/A");
    expect(valueOf(r, "F4")?.error).toBe("#NUM!");
    expect(valueOf(r, "F5")?.error).toBe("#DIV/0!");
  });

  test("参数个数与未知函数", () => {
    const r = run(formulas({
      D1: "HYPGEOM.DIST(1,4,8,20)",
      D2: "CONFIDENCE.NORM(0.05,2.5)",
      D3: "T.TEST(A1:A3,B1:B3,2)",
      // 第 419 批起 TREND 已支持，未知函数样本改 FORECAST.ETS。
      D4: "FORECAST.ETS(1,A1:A3,B1:B3)",
    }));
    expect(valueOf(r, "D1")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D2")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D3")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D4")?.error).toBe("#NAME?");
  });
});
