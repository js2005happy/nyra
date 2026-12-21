// 第 353 批守卫：sheetCalc 日期/时间（本地假表）。
// 覆盖：Excel 1900 日期系统（含假闰日序列 60）、DATE/TIME
// 滚动与回绕、年月日时分秒拆解、WEEKDAY/WEEKNUM/ISOWEEKNUM、
// EDATE/EOMONTH 月末钳制、DATEDIF 六单位、DATEVALUE 只认
// 年月日在前、TIMEVALUE、NETWORKDAYS/WORKDAY 含假期。
import { describe, expect, test } from "bun:test";
import { evaluateWorkbook, type SheetInput } from "../../src/sheetCalc.ts";

const EXTRA: SheetInput["cells"] = [
  // 假期：2024-01-01（周一）与 2024-01-06（周六，周末不重复扣）。
  { ref: "A1", value: 45292 }, { ref: "A2", value: 45297 },
  { ref: "B1", value: "2024-01-15" },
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

describe("batch353 sheetCalc 日期/时间", () => {
  test("DATE 序列与假闰日", () => {
    const r = run([
      "DATE(2024,1,1)",
      "DATE(1900,1,1)",
      "DATE(1900,2,28)",
      "DATE(1900,2,29)",
      "DATE(1900,3,1)",
      "DATE(9999,12,31)",
      // 0–1899 年加 1900：124 年即 2024 年。
      "DATE(124,1,1)",
      "DATE(2024,13,1)",
      "DATE(2024,1,0)",
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      45292, 1, 59, 60, 61, 2958465, 45292,
      // DATE(2024,13,1) 滚到 2025-01-01；DATE(2024,1,0) 是 2023-12-31。
      45658, 45291,
    ]);
  });

  test("DATE 越界明示报错", () => {
    const r = run(["DATE(10000,1,1)", "DATE(-1,1,1)", "DATE(1900,1,-1)"]);
    expect(r.map((c) => c?.error)).toEqual(["#NUM!", "#NUM!", "#NUM!"]);
  });

  test("TIME 回绕与负数报错", () => {
    const r = run([
      "TIME(12,0,0)",
      "TIME(24,0,0)",
      "TIME(27,30,0)",
      "TIME(0,90,0)",
      "TIME(-1,0,0)",
    ]);
    expect(r.slice(0, 4).map((c) => c?.value)).toEqual([0.5, 0, 0.14583333333333334, 0.0625]);
    expect(r[4]?.error).toBe("#NUM!");
  });

  test("年月日时分秒拆解（含文本强转与序列 60）", () => {
    const r = run([
      "YEAR(DATE(2024,2,29))",
      "MONTH(60)",
      "DAY(60)",
      "YEAR(0)",
      "DAY(0)",
      "HOUR(TIME(13,5,7))",
      "MINUTE(TIME(13,5,7))",
      "SECOND(TIME(13,5,7))",
      'YEAR("2024-02-29")',
      "YEAR(B1)",
      "YEAR(-1)",
    ]);
    expect(r.slice(0, 10).map((c) => c?.value)).toEqual(
      [2024, 2, 29, 1900, 0, 13, 5, 7, 2024, 2024],
    );
    expect(r[10]?.error).toBe("#NUM!");
  });

  test("WEEKDAY 各类型", () => {
    // 2024-01-01 是周一，2024-01-07 是周日。
    const r = run([
      "WEEKDAY(DATE(2024,1,1))",
      "WEEKDAY(DATE(2024,1,1),2)",
      "WEEKDAY(DATE(2024,1,1),3)",
      "WEEKDAY(DATE(2024,1,7),2)",
      "WEEKDAY(DATE(2024,1,7),11)",
      "WEEKDAY(DATE(2024,1,7),17)",
      "WEEKDAY(DATE(2024,1,1),9)",
    ]);
    expect(r.slice(0, 6).map((c) => c?.value)).toEqual([2, 1, 0, 7, 7, 1]);
    expect(r[6]?.error).toBe("#NUM!");
  });

  test("WEEKNUM 与 ISOWEEKNUM", () => {
    const r = run([
      "WEEKNUM(DATE(2024,1,1))",
      "WEEKNUM(DATE(2024,12,31))",
      "ISOWEEKNUM(DATE(2023,1,1))",
      "ISOWEEKNUM(DATE(2024,12,30))",
      "WEEKNUM(DATE(2024,12,30),21)",
    ]);
    expect(r.map((c) => c?.value)).toEqual([1, 53, 52, 1, 1]);
  });

  test("EDATE/EOMONTH 月末钳制与时间保留", () => {
    const r = run([
      "EDATE(DATE(2024,1,31),1)",
      "EDATE(DATE(2023,1,31),1)",
      "EOMONTH(DATE(2024,2,10),0)",
      "EOMONTH(DATE(2024,1,15),-1)",
      "EDATE(DATE(2024,1,15)+TIME(12,0,0),1)-DATE(2024,2,15)",
      "EDATE(DATE(1900,1,15),-1)",
    ]);
    expect(r.slice(0, 5).map((c) => c?.value)).toEqual([
      // 2024-02-29 / 2023-02-28 / 2024-02-29 / 2023-12-31 / 0.5
      45351, 44985, 45351, 45291, 0.5,
    ]);
    expect(r[5]?.error).toBe("#NUM!");
  });

  test("DATEDIF 六单位", () => {
    const r = run([
      'DATEDIF(DATE(2020,2,29),DATE(2024,2,29),"Y")',
      'DATEDIF(DATE(2023,1,31),DATE(2023,3,1),"M")',
      'DATEDIF(DATE(2024,1,1),DATE(2024,1,31),"D")',
      'DATEDIF(DATE(2022,3,15),DATE(2024,6,20),"YM")',
      'DATEDIF(DATE(2022,3,15),DATE(2024,6,20),"YD")',
      'DATEDIF(DATE(2024,1,15),DATE(2024,3,20),"MD")',
      'DATEDIF(DATE(2024,3,1),DATE(2024,1,1),"D")',
      'DATEDIF(DATE(2024,1,1),DATE(2024,3,1),"W")',
    ]);
    expect(r.slice(0, 6).map((c) => c?.value)).toEqual([4, 1, 30, 3, 97, 5]);
    expect(r.slice(6).map((c) => c?.error)).toEqual(["#NUM!", "#NUM!"]);
  });

  test("DATEVALUE/TIMEVALUE 只认无歧义写法", () => {
    const r = run([
      'DATEVALUE("2024-01-31")',
      'DATEVALUE("2024/1/31")',
      'DATEVALUE("2024年1月31日")',
      'DATEVALUE("01/31/2024")',
      'DATEVALUE("2023-02-29")',
      'TIMEVALUE("12:00 PM")',
      'TIMEVALUE("13:30:00")',
      'TIMEVALUE("25:00")',
      'TIMEVALUE("abc")',
    ]);
    expect(r.slice(0, 3).map((c) => c?.value)).toEqual([45322, 45322, 45322]);
    expect(r.slice(3, 5).map((c) => c?.error)).toEqual(["#VALUE!", "#VALUE!"]);
    expect(r.slice(5, 8).map((c) => c?.value)).toEqual([0.5, 0.5625, 1 / 24]);
    expect(r[8]?.error).toBe("#VALUE!");
  });

  test("NETWORKDAYS/WORKDAY 含假期与反向", () => {
    const r = run([
      // 2024 年 1 月工作日 23 天。
      "NETWORKDAYS(DATE(2024,1,1),DATE(2024,1,31))",
      // 扣假期 1 月 1 日；1 月 6 日假期落在周六不重复扣。
      "NETWORKDAYS(DATE(2024,1,1),DATE(2024,1,31),A1:A2)",
      "NETWORKDAYS(DATE(2024,1,31),DATE(2024,1,1))",
      // 周五 2024-01-05 +1 个工作日 = 周一 01-08。
      "WORKDAY(DATE(2024,1,5),1)",
      // 假期含 01-01：2023-12-29（周五）+1 跳过假期与周末到 01-02。
      "WORKDAY(DATE(2023,12,29),1,A1:A2)",
      "WORKDAY(DATE(2024,1,8),-1)",
      "WORKDAY(DATE(2024,1,6),0)",
    ]);
    expect(r.map((c) => c?.value)).toEqual([23, 22, -23, 45299, 45293, 45296, 45297]);
  });
});
