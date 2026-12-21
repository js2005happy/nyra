// 第 358 批守卫：sheetCalc TEXT 条件段与分数格式（本地假表）。
// 覆盖：段首条件（与颜色方括号任意先后）、两条件 + else + 文本段、
// 条件模式负号须明写、无 else 不命中明示报错、带分数/假分数/
// 固定分母与分母位数逼近、分数混用明示不支持。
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

describe("batch358 sheetCalc TEXT 条件段与分数", () => {
  test("单条件加 else", () => {
    const r = run([
      'TEXT(150,"[>100]#,##0;0.0")',
      'TEXT(50,"[>100]#,##0;0.0")',
      'TEXT(100,"[>=100]#,##0;0.0")',
      'TEXT(0,"[=0]""zero"";0")',
      'TEXT(3,"[<>0]0;""zero""")',
    ]);
    expect(r.map((c) => c?.value)).toEqual(["150", "50.0", "100", "zero", "3"]);
  });

  test("两条件加 else 加文本段", () => {
    const fmt = '"[>=1000]#,##0,""K"";[<0]-#,##0;0.00;""got ""@"';
    const r = run([
      `TEXT(2500,${fmt})`,
      `TEXT(-42,${fmt})`,
      `TEXT(3.14159,${fmt})`,
      `TEXT("abc",${fmt})`,
    ]);
    expect(r.map((c) => c?.value)).toEqual(["3K", "-42", "3.14", "got abc"]);
  });

  test("条件与颜色方括号任意先后", () => {
    const r = run([
      'TEXT(150,"[Red][>100]0;0.0")',
      'TEXT(150,"[>100][Red]0;0.0")',
      'TEXT(50,"[Red][>100]0;0.0")',
    ]);
    expect(r.map((c) => c?.value)).toEqual(["150", "150", "50.0"]);
  });

  test("条件模式负号须明写", () => {
    const r = run([
      'TEXT(-5,"[<0]0;0")',
      'TEXT(-5,"[<0]-0;0")',
      'TEXT(-5,"[>0]0;-0")',
    ]);
    expect(r.map((c) => c?.value)).toEqual(["5", "-5", "-5"]);
  });

  test("条件不合明示报错", () => {
    const r = run([
      'TEXT(5,"[>abc]0;0")',
      'TEXT(5,"[>100]0")',
      'TEXT(5,"[>1]0;[>2]0;[>3]0")',
      'TEXT(5,"[>1][<10]0;0")',
      'TEXT(5,"0[>1];0")',
    ]);
    expect(r.map((c) => c?.error)).toEqual([
      "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!",
    ]);
  });

  test("带分数基本", () => {
    const r = run([
      'TEXT(1.5,"# ?/?")',
      'TEXT(0.5,"# ?/?")',
      'TEXT(2.25,"# ?/?")',
      'TEXT(2,"# ?/?")',
      'TEXT(0,"# ?/?")',
      'TEXT(-1.5,"# ?/?;-# ?/?")',
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "1 1/2", "1/2", "2 1/4", "2", "0", "-1 1/2",
    ]);
  });

  test("分数逼近按分母位数", () => {
    const r = run([
      'TEXT(0.333,"# ?/?")',
      'TEXT(0.142857,"# ??/??")',
      'TEXT(1.333,"# ?/?")',
      'TEXT(0.999,"# ?/?")',
    ]);
    expect(r.map((c) => c?.value)).toEqual(["1/3", " 1/ 7", "1 1/3", "1"]);
  });

  test("假分数与固定分母", () => {
    const r = run([
      'TEXT(1.5,"?/?")',
      'TEXT(1.375,"# ?/8")',
      'TEXT(0.1,"# ?/8")',
      'TEXT(0.0625,"# ??/16")',
      'TEXT(2.5,"# ?/2")',
      'TEXT(0.15,"# ?/10")',
      'TEXT(0.125,"# ??/100")',
    ]);
    expect(r.map((c) => c?.value)).toEqual([
      "3/2", "1 3/8", "1/8", " 1/16", "2 1/2", "2/10", "13/100",
    ]);
  });

  test("分数前后字面量", () => {
    const r = run([
      'TEXT(1.5,"""约""# ?/?""个""")',
      'TEXT(1.5,"# ?/8"" 英寸""")',
    ]);
    expect(r.map((c) => c?.value)).toEqual(["约1 1/2个", "1 4/8 英寸"]);
  });

  test("分数不合明示报错", () => {
    const r = run([
      'TEXT(0.5,"# ? ?/?")',
      'TEXT(0.5,"# ?/?%")',
      'TEXT(0.5,"?/")',
      'TEXT(0.5,"# ?/?/?")',
      'TEXT(0.5,"# ?/x")',
    ]);
    expect(r.map((c) => c?.error)).toEqual([
      "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!",
    ]);
  });
});
