// 第 356 批守卫：sheetCalc LOOKUP 向量/数组式、
// NETWORKDAYS.INTL/WORKDAY.INTL 自定义周末、YEARFRAC 五种
// basis（本地假表）。LOOKUP 一律近似匹配重复取末位；INTL
// 周末认代码 1–7/11–17 与七位 0/1 字符串；YEARFRAC basis1
// 实际/实际按年分段。
import { describe, expect, test } from "bun:test";
import { evaluateWorkbook, type SheetInput } from "../../src/sheetCalc.ts";

const EXTRA: SheetInput["cells"] = [
  { ref: "A1", value: 10 }, { ref: "B1", value: "alpha" },
  { ref: "A2", value: 20 }, { ref: "B2", value: "beta" },
  { ref: "A3", value: 20 }, { ref: "B3", value: "gamma" },
  { ref: "A4", value: 40 }, { ref: "B4", value: "delta" },
  // 宽数组（4 列 2 行）：搜首行、回末行。
  { ref: "A6", value: 1 }, { ref: "B6", value: 2 },
  { ref: "C6", value: 3 }, { ref: "D6", value: 4 },
  { ref: "A7", value: "w" }, { ref: "B7", value: "x" },
  { ref: "C7", value: "y" }, { ref: "D7", value: "z" },
  // 方数组（2×2）：搜首列、回末列。
  { ref: "A9", value: 5 }, { ref: "B9", value: "p" },
  { ref: "A10", value: 15 }, { ref: "B10", value: "q" },
  // 假期：2024-01-01（周一）与 2024-01-08（周一）。
  { ref: "F1", value: 45292 }, { ref: "F2", value: 45299 },
];

function run(formulas: string[]) {
  const cells: SheetInput["cells"] = [
    ...EXTRA,
    ...formulas.map((formula, i) => ({ ref: `K${i + 1}`, value: null, formula })),
  ];
  const r = evaluateWorkbook([{ name: "表1", cells }]);
  return formulas.map((_, i) =>
    r.sheets[0]?.cells.find((c) => c.ref === `K${i + 1}`));
}

describe("batch356 sheetCalc LOOKUP/INTL/YEARFRAC", () => {
  test("LOOKUP 向量式近似匹配、重复取末位", () => {
    const r = run([
      "LOOKUP(25,A1:A4,B1:B4)",
      "LOOKUP(20,A1:A4,B1:B4)",
      "LOOKUP(100,A1:A4,B1:B4)",
      "LOOKUP(20,A1:A4)",
      'LOOKUP("beta",B1:B4,A1:A4)',
      'LOOKUP("bet",B1:B4,A1:A4)',
    ]);
    expect(r.map((c) => c?.value)).toEqual(["gamma", "gamma", "delta", 20, 20, 10]);
  });

  test("LOOKUP 小于全部 #N/A、结果向量尺寸不合 #VALUE!", () => {
    const r = run([
      "LOOKUP(5,A1:A4,B1:B4)",
      "LOOKUP(25,A1:A4,B1:B3)",
      "LOOKUP(25,A1:B4,B1:B4)",
    ]);
    expect(r.map((c) => c?.error)).toEqual(["#N/A", "#VALUE!", "#VALUE!"]);
  });

  test("LOOKUP 数组式宽搜首行、方搜首列", () => {
    const r = run([
      "LOOKUP(2.5,A6:D7)",
      "LOOKUP(4,A6:D7)",
      "LOOKUP(12,A9:B10)",
      "LOOKUP(1,A6:D7)",
    ]);
    expect(r.map((c) => c?.value)).toEqual(["x", "z", "p", "w"]);
  });

  test("NETWORKDAYS.INTL 数字代码周末", () => {
    // 2024-01-01 周一至 01-07 周日。
    const r = run([
      "NETWORKDAYS.INTL(DATE(2024,1,1),DATE(2024,1,7),1)",
      "NETWORKDAYS.INTL(DATE(2024,1,1),DATE(2024,1,7),11)",
      "NETWORKDAYS.INTL(DATE(2024,1,1),DATE(2024,1,7),17)",
      "NETWORKDAYS.INTL(DATE(2024,1,1),DATE(2024,1,7),7)",
      "NETWORKDAYS.INTL(DATE(2024,1,7),DATE(2024,1,1),1)",
    ]);
    expect(r.map((c) => c?.value)).toEqual([5, 6, 6, 5, -5]);
  });

  test("NETWORKDAYS.INTL 字符串周末与假期", () => {
    const r = run([
      'NETWORKDAYS.INTL(DATE(2024,1,1),DATE(2024,1,7),"0000011")',
      'NETWORKDAYS.INTL(DATE(2024,1,1),DATE(2024,1,7),"1000000")',
      'NETWORKDAYS.INTL(DATE(2024,1,1),DATE(2024,1,7),"1111111")',
      "NETWORKDAYS.INTL(DATE(2024,1,1),DATE(2024,1,7),1,F1:F1)",
      "_xlfn.NETWORKDAYS.INTL(DATE(2024,1,1),DATE(2024,1,7),1)",
    ]);
    expect(r.map((c) => c?.value)).toEqual([5, 6, 0, 4, 5]);
  });

  test("INTL 周末参数不合明示 #VALUE!", () => {
    const r = run([
      "NETWORKDAYS.INTL(DATE(2024,1,1),DATE(2024,1,7),8)",
      'NETWORKDAYS.INTL(DATE(2024,1,1),DATE(2024,1,7),"00001")',
      'WORKDAY.INTL(DATE(2024,1,5),1,"00000x1")',
    ]);
    expect(r.map((c) => c?.error)).toEqual(["#VALUE!", "#VALUE!", "#VALUE!"]);
  });

  test("WORKDAY.INTL 自定义周末与假期", () => {
    // 2024-01-05 周五；序列 45297=01-06、45299=01-08、45300=01-09。
    const r = run([
      "WORKDAY.INTL(DATE(2024,1,5),1,1)",
      "WORKDAY.INTL(DATE(2024,1,5),1,11)",
      "WORKDAY.INTL(DATE(2024,1,5),1,1,F2:F2)",
      "WORKDAY.INTL(DATE(2024,1,8),-1,1)",
      "_xlfn.WORKDAY.INTL(DATE(2024,1,5),1,1)",
    ]);
    expect(r.map((c) => c?.value)).toEqual([45299, 45297, 45300, 45296, 45299]);
  });

  test("WORKDAY.INTL 全周周末无工作日 #NUM!", () => {
    const r = run(['WORKDAY.INTL(DATE(2024,1,5),1,"1111111")']);
    expect(r[0]?.error).toBe("#NUM!");
  });

  test("YEARFRAC basis 0/4 的 30/360 调整", () => {
    const r = run([
      "YEARFRAC(DATE(2024,1,1),DATE(2024,7,1))",
      "YEARFRAC(DATE(2024,2,29),DATE(2024,3,31),0)",
      "YEARFRAC(DATE(2024,2,29),DATE(2024,3,31),4)",
      "YEARFRAC(DATE(2024,1,31),DATE(2024,2,29),0)",
    ]);
    expect(r.map((c) => c?.value)).toEqual([0.5, 30 / 360, 31 / 360, 29 / 360]);
  });

  test("YEARFRAC basis 1/2/3 与交换、basis 不合", () => {
    const r = run([
      "YEARFRAC(DATE(2024,1,1),DATE(2025,1,1),1)",
      "YEARFRAC(DATE(2024,1,1),DATE(2024,7,1),1)",
      "YEARFRAC(DATE(2023,7,1),DATE(2024,7,1),1)",
      "YEARFRAC(DATE(2024,1,1),DATE(2024,7,1),2)",
      "YEARFRAC(DATE(2024,1,1),DATE(2024,7,1),3)",
      "YEARFRAC(DATE(2024,7,1),DATE(2024,1,1),2)",
      "YEARFRAC(DATE(2024,1,1),DATE(2024,7,1),5)",
    ]);
    expect(r.slice(0, 6).map((c) => c?.value)).toEqual([
      1, 182 / 366, 184 / 365 + 182 / 366, 182 / 360, 182 / 365, 182 / 360,
    ]);
    expect(r[6]?.error).toBe("#NUM!");
  });
});
