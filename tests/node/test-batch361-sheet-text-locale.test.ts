// 第 361 批守卫：sheetCalc TEXT 区域语言月/星期名（本地假表）。
// 覆盖：[$-804] 中文月/星期/上午下午、货币符号与区域码并存、
// 德/法/日/韩/西/俄名字、[$-x-sysdate] 按英文、认不出与
// 冲突区域码明示 #VALUE!、数值段带区域码不漏码且分隔符
// 随区域（第 363 批）、文本段区域码校验。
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

// 2024-01-31 是星期三。
const D = "DATE(2024,1,31)";

describe("batch361 sheetCalc TEXT 区域语言", () => {
  test("中文区域月与星期名", () => {
    const r = run([
      `TEXT(${D},"[$-804]mmmm dddd")`,
      `TEXT(${D},"[$-804]mmm ddd")`,
      `TEXT(${D},"[$-804]mmmmm")`,
      `TEXT(${D},"[$-404]ddd")`,
      `TEXT(DATE(2024,12,25),"[$-804]mmmm")`,
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "一月 星期三", "1月 周三", "一", "週三", "十二月",
    ]);
  });

  test("中文上午下午", () => {
    const r = run([
      'TEXT(0.25,"[$-804]AM/PM h:mm")',
      'TEXT(0.75,"[$-804]AM/PM h:mm")',
      'TEXT(0.75,"[$-804]A/P h:mm")',
      'TEXT(0.25,"AM/PM h:mm")',
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "上午 6:00", "下午 6:00", "下 6:00", "AM 6:00",
    ]);
  });

  test("货币符号与区域码并存", () => {
    const r = run([
      'TEXT(1234.5,"[$¥-804]#,##0.00")',
      'TEXT(1234.5,"[$€-407]#,##0.00")',
      'TEXT(1234.5,"[$USD ]#,##0")',
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "¥1,234.50", "€1.234,50", "USD1,235",
    ]);
  });

  test("德法名字", () => {
    const r = run([
      `TEXT(${D},"[$-407]mmmm dddd")`,
      `TEXT(${D},"[$-407]mmm ddd")`,
      `TEXT(${D},"[$-40C]mmmm dddd")`,
      `TEXT(${D},"[$-40c]mmm ddd")`,
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "Januar Mittwoch", "Jan Mi", "janvier mercredi", "janv. mer.",
    ]);
  });

  test("日韩名字与午前午後", () => {
    const r = run([
      `TEXT(${D},"[$-411]mmmm dddd")`,
      `TEXT(${D},"[$-411]ddd")`,
      'TEXT(0.75,"[$-411]AM/PM h:mm")',
      `TEXT(${D},"[$-412]mmmm dddd")`,
      'TEXT(0.25,"[$-412]AM/PM h:mm")',
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "1月 水曜日", "水", "午後 6:00", "1월 수요일", "오전 6:00",
    ]);
  });

  test("西俄与英文区域", () => {
    const r = run([
      `TEXT(${D},"[$-C0A]mmmm dddd")`,
      `TEXT(${D},"[$-419]mmmm dddd")`,
      `TEXT(${D},"[$-809]mmmm dddd")`,
      `TEXT(${D},"mmmm dddd")`,
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "enero miércoles", "январь среда",
      "January Wednesday", "January Wednesday",
    ]);
  });

  test("系统区域按英文", () => {
    const r = run([
      `TEXT(${D},"[$-x-sysdate]mmmm dddd")`,
      'TEXT(0.75,"[$-x-systime]AM/PM h:mm")',
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "January Wednesday", "PM 6:00",
    ]);
  });

  test("认不出与冲突区域码明示报错", () => {
    const r = run([
      `TEXT(${D},"[$-42E]mmmm")`,
      `TEXT(${D},"[$-804][$-407]mmmm")`,
      `TEXT(${D},"[$-804][$-804]mmmm")`,
      'TEXT("abc","0;0;0;[$-42E]@")',
    ]);
    expect(r.map((c) => c?.error)).toEqual([
      "#VALUE!", "#VALUE!", undefined, "#VALUE!",
    ]);
    expect(r[2]?.value).toBe("一月");
  });

  test("数值段带区域码不漏码分隔符随区域", () => {
    const r = run([
      'TEXT(1234.5,"[$-407]#,##0.00")',
      'TEXT(0.5,"[$-804]0%")',
      'TEXT(1.5,"[$-804]# ?/?")',
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "1.234,50", "50%", "1 1/2",
    ]);
  });

  test("文本段与条件段带区域码", () => {
    const r = run([
      'TEXT("abc","[$-804]@")',
      `TEXT(${D},"[>0][$-804]mmmm;0")`,
      `TEXT(${D},"[$-804][>0]mmmm;0")`,
    ]);
    expect(r.map((c) => c?.value)).toEqual(["abc", "一月", "一月"]);
  });
});
