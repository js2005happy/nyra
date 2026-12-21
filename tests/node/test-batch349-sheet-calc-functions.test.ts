// 第 349 批守卫：sheetCalc 函数子集扩充（本地假表）。
// 覆盖：逻辑、错误处理惰性与循环不吞、数值舍入、文本码点、
// CONCAT/TEXTJOIN、_xlfn. 前缀、参数个数与未知函数明示。
import { describe, expect, test } from "bun:test";
import { evaluateWorkbook, type SheetInput } from "../../src/sheetCalc.ts";

function run(formulas: string[], extra: SheetInput["cells"] = []) {
  const cells: SheetInput["cells"] = [
    ...extra,
    ...formulas.map((formula, i) => ({ ref: `C${i + 1}`, value: null, formula })),
  ];
  const r = evaluateWorkbook([{ name: "表1", cells }]);
  return formulas.map((_, i) =>
    r.sheets[0]?.cells.find((c) => c.ref === `C${i + 1}`));
}

describe("batch349 sheetCalc 函数扩充", () => {
  test("逻辑 AND/OR/NOT/XOR：区域忽略文本与空格，标量强转", () => {
    const extra = [
      { ref: "A1", value: true },
      { ref: "A2", value: "文本" },
      { ref: "A3", value: null },
      { ref: "A4", value: 0 },
    ] as SheetInput["cells"];
    const r = run([
      "AND(TRUE,1,A1:A3)",
      "AND(A1:A4)",
      "OR(FALSE,0,A4)",
      "NOT(A4)",
      "XOR(TRUE,TRUE,TRUE)",
      "XOR(TRUE,TRUE)",
      "TRUE()",
      "FALSE()",
      'AND("true")',
    ], extra);
    expect(r.map((c) => c?.value)).toEqual(
      [true, false, false, true, true, false, true, false, true]);
  });

  test("逻辑无可判断值与标量文本不明示报错", () => {
    const r = run(["AND(A1:A2)", 'AND("也许")', "NOT()"], [
      { ref: "A1", value: "文本" },
      { ref: "A2", value: null },
    ]);
    expect(r.map((c) => c?.error)).toEqual(["#VALUE!", "#VALUE!", "#VALUE!"]);
  });

  test("IFERROR/IFNA 惰性回退，IFNA 只吞 #N/A", () => {
    const r = run([
      "IFERROR(1,1/0)",
      'IFERROR(1/0,"回退")',
      "IFNA(NA(),7)",
      "IFNA(1/0,7)",
      "IFERROR(NA(),8)",
      "NA()",
    ]);
    expect(r[0]?.value).toBe(1);
    expect(r[1]?.value).toBe("回退");
    expect(r[2]?.value).toBe(7);
    expect(r[3]?.error).toBe("#DIV/0!");
    expect(r[4]?.value).toBe(8);
    expect(r[5]?.error).toBe("#N/A");
  });

  test("循环引用不被 IFERROR/ISERROR 吞掉", () => {
    const r = evaluateWorkbook([{ name: "表1", cells: [
      { ref: "A1", value: null, formula: "IFERROR(B1,0)" },
      { ref: "B1", value: null, formula: "A1+1" },
      { ref: "C1", value: null, formula: "ISERROR(A1)" },
    ] }]);
    const cells = r.sheets[0]?.cells ?? [];
    expect(cells.map((c) => c.error)).toEqual(["#CYCLE!", "#CYCLE!", "#CYCLE!"]);
  });

  test("IS 系列与 COUNTBLANK", () => {
    const r = run([
      "ISERROR(1/0)",
      "ISERROR(1)",
      "ISNA(NA())",
      "ISNA(1/0)",
      "ISBLANK(B9)",
      'ISBLANK("")',
      "ISNUMBER(A1)",
      "ISTEXT(A2)",
      "ISLOGICAL(A3)",
      "COUNTBLANK(A1:A5)",
      'COUNTBLANK("")',
    ], [
      { ref: "A1", value: 3 },
      { ref: "A2", value: "x" },
      { ref: "A3", value: true },
      { ref: "A4", value: null },
      { ref: "A5", value: "" },
    ]);
    expect(r.map((c) => c?.value)).toEqual(
      [true, false, true, false, true, false, true, true, true, 2, 1]);
  });

  test("数值 ABS/INT/SQRT/POWER/MOD 符号与错误码", () => {
    const r = run([
      "ABS(-3)",
      "INT(-1.5)",
      "SQRT(9)",
      "SQRT(-1)",
      "POWER(2,10)",
      "POWER(0,-1)",
      "MOD(-3,2)",
      "MOD(3,-2)",
      "MOD(3,0)",
    ]);
    expect(r.slice(0, 3).map((c) => c?.value)).toEqual([3, -2, 3]);
    expect(r[3]?.error).toBe("#NUM!");
    expect(r[4]?.value).toBe(1024);
    expect(r[5]?.error).toBe("#DIV/0!");
    expect(r[6]?.value).toBe(1);
    expect(r[7]?.value).toBe(-1);
    expect(r[8]?.error).toBe("#DIV/0!");
  });

  test("ROUND 十进制舍入：半值远离零、负位数、UP/DOWN", () => {
    const r = run([
      "ROUND(2.675,2)",
      "ROUND(-2.5,0)",
      "ROUND(1234.5,-2)",
      "ROUND(15,-1)",
      "ROUND(0.05,1)",
      "ROUNDUP(3.14159,3)",
      "ROUNDUP(0.001,1)",
      "ROUNDUP(-3.14159,2)",
      "ROUNDDOWN(-3.99,0)",
      "ROUNDDOWN(3.99,1)",
      "ROUND(2.5)",
    ]);
    expect(r.map((c) => c?.value)).toEqual(
      [2.68, -3, 1200, 20, 0.1, 3.142, 0.1, -3.15, -3, 3.9, 3]);
  });

  test("文本按码点：LEN/LEFT/RIGHT/MID/FIND 与大小写/空格", () => {
    const r = run([
      'LEN("a😀中")',
      'LEFT("a😀中b",2)',
      'RIGHT("a😀中b",2)',
      'MID("a😀中b",2,2)',
      'MID("abc",9,2)',
      'FIND("中","a😀中")',
      'FIND("x","abc")',
      'UPPER("aBc")',
      'LOWER("aBc")',
      'TRIM("  a   b  c ")',
      'LEFT("abc",-1)',
      'MID("abc",0,1)',
    ]);
    expect(r.slice(0, 6).map((c) => c?.value)).toEqual([3, "a😀", "中b", "😀中", "", 3]);
    expect(r[6]?.error).toBe("#VALUE!");
    expect(r.slice(7, 10).map((c) => c?.value)).toEqual(["ABC", "abc", "a b c"]);
    expect(r[10]?.error).toBe("#VALUE!");
    expect(r[11]?.error).toBe("#VALUE!");
  });

  test("CONCAT/TEXTJOIN/VALUE/EXACT/REPT", () => {
    const r = run([
      "CONCAT(A1:A3,\"!\")",
      'TEXTJOIN("-",TRUE,A1:A3)',
      'TEXTJOIN("-",FALSE,A1:A3)',
      'VALUE("12.5%")',
      'VALUE("abc")',
      'EXACT("a","A")',
      'EXACT("a","a")',
      'REPT("ab",3)',
      'REPT("ab",20000)',
    ], [
      { ref: "A1", value: "甲" },
      { ref: "A2", value: null },
      { ref: "A3", value: "乙" },
    ]);
    expect(r[0]?.value).toBe("甲乙!");
    expect(r[1]?.value).toBe("甲-乙");
    expect(r[2]?.value).toBe("甲--乙");
    expect(r[3]?.value).toBe(0.125);
    expect(r[4]?.error).toBe("#VALUE!");
    expect(r[5]?.value).toBe(false);
    expect(r[6]?.value).toBe(true);
    expect(r[7]?.value).toBe("ababab");
    expect(r[8]?.error).toBe("#VALUE!");
  });

  test("_xlfn. 前缀认新函数，未知函数与参数个数明示", () => {
    const r = run([
      "_xlfn.IFNA(NA(),9)",
      "_xlfn.TEXTJOIN(\",\",TRUE,\"a\",\"b\")",
      "INDIRECT(\"A1\")",
      "SUM()",
      "ABS(1,2)",
      "IFERROR(1)",
    ]);
    expect(r[0]?.value).toBe(9);
    expect(r[1]?.value).toBe("a,b");
    expect(r[2]?.error).toBe("#NAME?");
    expect(r[2]?.detail).toContain("不支持的函数：INDIRECT");
    expect(r.slice(3).map((c) => c?.error)).toEqual(["#VALUE!", "#VALUE!", "#VALUE!"]);
  });
});
