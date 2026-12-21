// 第 354 批守卫：sheetCalc TEXT 格式码与 FIXED/DOLLAR（本地假表）。
// 覆盖：四段选择、0/#/? 占位、千分位与尾随逗号缩放、百分号、
// 科学计数、引号字面量与颜色/货币方括号、日期/时间码（含
// m 分钟/月消歧、AM/PM、[h]/[m]/[s] 累计时长、小数秒）、
// 不支持格式码明示 #VALUE!、FIXED/DOLLAR。
import { describe, expect, test } from "bun:test";
import { evaluateWorkbook, type SheetInput } from "../../src/sheetCalc.ts";

function run(formulas: string[]) {
  const cells: SheetInput["cells"] = formulas.map((formula, i) => ({
    ref: `K${i + 1}`, value: null, formula,
  }));
  const r = evaluateWorkbook([{ name: "表1", cells }]);
  return formulas.map((_, i) =>
    r.sheets[0]?.cells.find((c) => c.ref === `K${i + 1}`));
}

describe("batch354 sheetCalc TEXT 格式码", () => {
  test("数值占位与千分位", () => {
    const r = run([
      'TEXT(1234.567,"#,##0.00")',
      'TEXT(5,"000")',
      'TEXT(0.5,"#.##")',
      'TEXT(1.5,"0.??")',
      'TEXT(1,"0.##")',
      'TEXT(2.675,"0.00")',
      'TEXT(1234567,"#,##0,")',
      'TEXT(1234567890,"#,##0,,")',
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "1,234.57", "005", ".5", "1.5 ", "1.", "2.68", "1,235", "1,235",
    ]);
  });

  test("百分号与科学计数", () => {
    const r = run([
      'TEXT(0.1234,"0.0%")',
      'TEXT(1,"0%")',
      'TEXT(12345,"0.00E+00")',
      'TEXT(0.000123,"0.00E-00")',
      'TEXT(9999,"0.0E+00")',
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "12.3%", "100%", "1.23E+04", "1.23E-04", "1.0E+04",
    ]);
  });

  test("四段选择与文本段", () => {
    const r = run([
      'TEXT(1234.5,"#,##0.00;[Red](#,##0.00)")',
      'TEXT(-1234.5,"#,##0.00;[Red](#,##0.00)")',
      'TEXT(0,"0.00;-0.00;""zero""")',
      'TEXT("abc","0.00;-0.00;0;""got ""@")',
      'TEXT("abc","0.00")',
      'TEXT(-5,"0.00")',
      'TEXT(5,"General")',
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "1,234.50", "(1,234.50)", "zero", "got abc", "abc", "-5.00", "5",
    ]);
  });

  test("字面量、转义与货币", () => {
    const r = run([
      'TEXT(1234.5,"$#,##0.00")',
      'TEXT(1234.5,"""¥""#,##0")',
      'TEXT(1234.5,"[$¥-804]#,##0")',
      'TEXT(5,"0""元""")',
      'TEXT(1234.5,"#,##0_);(#,##0)")',
      'TEXT(-1234.5,"#,##0_);(#,##0)")',
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "$1,234.50", "¥1,235", "¥1,235", "5元", "1,235 ", "(1,235)",
    ]);
  });

  test("日期码", () => {
    const r = run([
      'TEXT(45292,"yyyy-mm-dd")',
      'TEXT(45292,"yyyy/m/d")',
      'TEXT(45292,"dddd, mmmm d, yyyy")',
      'TEXT(45292,"mmm yy")',
      'TEXT(60,"yyyy-mm-dd")',
      'TEXT(0,"yyyy-mm-dd")',
      'TEXT(-1,"yyyy-mm-dd")',
      'TEXT(45292,"yyyy年m月d日")',
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "2024-01-01", "2024/1/1", "Monday, January 1, 2024", "Jan 24",
      "1900-02-29", "1900-01-00", "########", "2024年1月1日",
    ]);
  });

  test("时间码与 AM/PM、m 消歧", () => {
    const r = run([
      'TEXT(0.75,"h:mm:ss AM/PM")',
      'TEXT(0.5,"h:mm")',
      'TEXT(TIME(13,5,9),"hh:mm:ss")',
      'TEXT(TIME(13,5,9),"h:mm:ss.000")',
      // mm 在 h 后是分钟、单独出现是月份。
      'TEXT(45292.5,"yyyy-mm-dd hh:mm")',
      'TEXT(45292,"mm")',
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "6:00:00 PM", "12:00", "13:05:09", "13:05:09.000",
      "2024-01-01 12:00", "01",
    ]);
  });

  test("累计时长 [h]/[m]/[s]", () => {
    const r = run([
      'TEXT(1.5,"[h]:mm:ss")',
      'TEXT(1.5,"[m]")',
      'TEXT(90/86400,"[s]")',
      'TEXT(2.25,"[hh]:mm")',
    ]);
    expect(r.map((c) => c?.value)).toEqual(["36:00:00", "2160", "90", "54:00"]);
  });

  test("文本/数值强转", () => {
    const r = run([
      'TEXT("1234.5","#,##0.00")',
      'TEXT("2024-01-31","yyyy/mm/dd")',
      'TEXT(TRUE,"0.00;-0.00;0;@")',
    ]);
    expect(r.map((c) => c?.value)).toEqual(["1,234.50", "2024/01/31", "TRUE"]);
  });

  test("不支持格式码明示报错", () => {
    const r = run([
      'TEXT(5,"[>abc]0;0")',
      'TEXT(0.5,"# ? ?/?")',
      'TEXT(5,"[DBNum1]0")',
      'TEXT(5,"0.00;0.00;0.00;@;extra")',
      'TEXT(5)',
    ]);
    expect(r.map((c) => c?.error)).toEqual([
      "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!",
    ]);
  });

  test("FIXED 与 DOLLAR", () => {
    const r = run([
      "FIXED(1234.567,2)",
      "FIXED(1234.567,2,TRUE)",
      "FIXED(1234.567,-2)",
      "FIXED(-1234.567,1)",
      "DOLLAR(1234.5)",
      "DOLLAR(-1234.5)",
      "DOLLAR(1234.567,0)",
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "1,234.57", "1234.57", "1,200", "-1,234.6",
      "$1,234.50", "-$1,234.50", "$1,235",
    ]);
  });
});
