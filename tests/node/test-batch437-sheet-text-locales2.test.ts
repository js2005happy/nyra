// 第 437 批守卫：TEXT 表外区域码扩表（本地假表）。
// 新增捷/丹/希/芬/匈/挪/乌/越/印尼/马来十区域与
// de-CH/AT、fr-BE/CA/CH、it-CH、nl-BE、pt-PT、
// zh-HK/MO/SG、en-NZ/IE/ZA 地区变体别名；分隔符随
// 地区（瑞士千分位撇号、法加千分位不换行空格）。
// 2024-01-31 是星期三。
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

const D = "DATE(2024,1,31)";

describe("batch437 sheetCalc TEXT 区域扩表", () => {
  test("捷克与丹麦名字", () => {
    const r = run([
      `TEXT(${D},"[$-405]mmmm dddd")`,
      `TEXT(${D},"[$-405]mmm ddd")`,
      `TEXT(${D},"[$-406]mmmm dddd")`,
      `TEXT(${D},"[$-406]mmm ddd")`,
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "leden středa", "led st", "januar onsdag", "jan ons",
    ]);
  });

  test("希腊名字与上下午", () => {
    const r = run([
      `TEXT(${D},"[$-408]mmmm dddd")`,
      `TEXT(${D},"[$-408]mmm ddd")`,
      'TEXT(0.25,"[$-408]AM/PM h:mm")',
      'TEXT(0.75,"[$-408]AM/PM h:mm")',
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "Ιανουάριος Τετάρτη", "Ιαν Τετ", "π.μ. 6:00", "μ.μ. 6:00",
    ]);
  });

  test("芬兰与匈牙利名字", () => {
    const r = run([
      `TEXT(${D},"[$-40B]mmmm dddd")`,
      `TEXT(${D},"[$-40B]mmm ddd")`,
      `TEXT(${D},"[$-40E]mmmm dddd")`,
      `TEXT(${D},"[$-40E]mmm ddd")`,
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "tammikuu keskiviikko", "tammi ke",
      "január szerda", "jan Sze",
    ]);
  });

  test("挪威与乌克兰名字", () => {
    const r = run([
      `TEXT(${D},"[$-414]mmmm dddd")`,
      `TEXT(${D},"[$-414]mmm ddd")`,
      `TEXT(${D},"[$-422]mmmm dddd")`,
      `TEXT(${D},"[$-422]mmm ddd")`,
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "januar onsdag", "jan ons", "січень середа", "січ ср",
    ]);
  });

  test("越南名字与上下午", () => {
    const r = run([
      `TEXT(${D},"[$-42A]mmmm dddd")`,
      `TEXT(${D},"[$-42A]mmm ddd")`,
      'TEXT(0.75,"[$-42A]AM/PM h:mm")',
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "tháng một Thứ Tư", "thg 1 Th 4", "CH 6:00",
    ]);
  });

  test("印尼与马来名字（Mac/Ogos/Disember 异于印尼）", () => {
    const r = run([
      `TEXT(${D},"[$-421]mmmm dddd")`,
      `TEXT(DATE(2024,8,15),"[$-421]mmmm")`,
      `TEXT(DATE(2024,3,15),"[$-43E]mmmm dddd")`,
      `TEXT(DATE(2024,12,25),"[$-43E]mmmm")`,
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "Januari Rabu", "Agustus", "Mac Jumaat", "Disember",
    ]);
  });

  test("新区域分隔符：小数逗号、千分位点或不换行空格", () => {
    const r = run([
      'TEXT(1234.5,"[$-406]#,##0.00")',
      'TEXT(1234.5,"[$-405]#,##0.00")',
      'TEXT(1234.5,"[$-422]#,##0.00")',
      'TEXT(1234.5,"[$-43E]#,##0.00")',
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "1.234,50", "1\u00a0234,50", "1\u00a0234,50", "1,234.50",
    ]);
  });

  test("瑞士变体千分位撇号，奥地利同德国", () => {
    const r = run([
      'TEXT(1234.5,"[$-807]#,##0.00")',
      'TEXT(1234.5,"[$-810]#,##0.00")',
      'TEXT(1234.5,"[$-C07]#,##0.00")',
      `TEXT(${D},"[$-807]mmmm dddd")`,
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "1'234.50", "1'234.50", "1.234,50", "Januar Mittwoch",
    ]);
  });

  test("法语变体与荷比/葡葡分隔符", () => {
    const r = run([
      'TEXT(1234.5,"[$-C0C]#,##0.00")',
      'TEXT(1234.5,"[$-100C]#,##0.00")',
      'TEXT(1234.5,"[$-813]#,##0.00")',
      'TEXT(1234.5,"[$-816]#,##0.00")',
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "1\u00a0234,50", "1'234,50", "1.234,50", "1\u00a0234,50",
    ]);
  });

  test("中文与英文地区变体，表外码仍明示报错", () => {
    const r = run([
      `TEXT(${D},"[$-C04]ddd")`,
      `TEXT(${D},"[$-1004]ddd")`,
      `TEXT(${D},"[$-1409]mmmm dddd")`,
      `TEXT(${D},"[$-42E]mmmm")`,
    ]);
    expect(r.map((c) => c?.value ?? c?.error)).toEqual([
      "週三", "周三", "January Wednesday", "#VALUE!",
    ]);
  });
});
