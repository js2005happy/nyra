// 第 351 批守卫：sheetCalc 条件聚合（本地假表）。
// 覆盖：COUNTIF/SUMIF/AVERAGEIF、COUNTIFS/SUMIFS/AVERAGEIFS/
// MINIFS/MAXIFS、比较符与通配条件、空格条件、SUMIF 求和区
// 锚定扩区、IFS 尺寸不一致与参数个数明示报错。
import { describe, expect, test } from "bun:test";
import { evaluateWorkbook, type SheetInput } from "../../src/sheetCalc.ts";

const EXTRA: SheetInput["cells"] = [
  { ref: "A1", value: "苹果" }, { ref: "B1", value: 10 },
  { ref: "A2", value: "香蕉" }, { ref: "B2", value: 20 },
  { ref: "A3", value: "苹果" }, { ref: "B3", value: 30 },
  { ref: "A4", value: "苹果派" }, { ref: "B4", value: 40 },
  { ref: "A5", value: null }, { ref: "B5", value: 50 },
  { ref: "A6", value: "5" }, { ref: "B6", value: 60 },
  { ref: "A7", value: 8 }, { ref: "B7", value: "文本" },
  { ref: "A8", value: true }, { ref: "B8", value: 70 },
  { ref: "D1", value: "a*b" }, { ref: "D2", value: "axb" },
  { ref: "D3", value: "Apple" }, { ref: "D4", value: "banana" },
  { ref: "E1", value: ">25" },
];

function run(formulas: string[]) {
  const cells: SheetInput["cells"] = [
    ...EXTRA,
    ...formulas.map((formula, i) => ({ ref: `F${i + 1}`, value: null, formula })),
  ];
  const r = evaluateWorkbook([{ name: "表1", cells }]);
  return formulas.map((_, i) =>
    r.sheets[0]?.cells.find((c) => c.ref === `F${i + 1}`));
}

describe("batch351 sheetCalc 条件聚合", () => {
  test("COUNTIF 文本/通配/布尔条件", () => {
    const r = run([
      'COUNTIF(A1:A4,"苹果")',
      'COUNTIF(A1:A4,"苹果*")',
      'COUNTIF(A1:A4,"苹?")',
      'COUNTIF(A1:A8,"TRUE")',
      'COUNTIF(D3:D4,"apple")',
    ]);
    expect(r.map((c) => c?.value)).toEqual([2, 3, 2, 1, 1]);
  });

  test("COUNTIF 数值比较与数值文本格", () => {
    const r = run([
      'COUNTIF(B1:B8,">25")',
      'COUNTIF(B1:B8,">=60")',
      'COUNTIF(A1:A8,"5")',
      "COUNTIF(A1:A8,5)",
      'COUNTIF(A7,">700%")',
      'COUNTIF(A7,"<700%")',
      'COUNTIF(D1:D4,">0")',
    ]);
    // 数值条件只比数值格：D 列全文本回 0；文本 "5" 与数值条件相等。
    expect(r.map((c) => c?.value)).toEqual([5, 2, 1, 1, 1, 0, 0]);
  });

  test("COUNTIF 空格与不等条件", () => {
    const r = run([
      'COUNTIF(A1:A8,"=")',
      'COUNTIF(A1:A8,"<>")',
      'COUNTIF(A1:A8,"")',
      'COUNTIF(A1:A8,"<>苹果")',
      'COUNTIF(B1:B6,"<>10")',
    ]);
    // "<>苹果" 含空格在内一切不等于者。
    expect(r.map((c) => c?.value)).toEqual([1, 7, 1, 6, 5]);
  });

  test("SUMIF/AVERAGEIF 基本与无命中口径", () => {
    const r = run([
      'SUMIF(A1:A4,"苹果",B1:B4)',
      'SUMIF(B1:B4,">15")',
      'AVERAGEIF(A1:A4,"苹果",B1:B4)',
      'SUMIF(A1:A4,"西瓜",B1:B4)',
      'AVERAGEIF(A1:A4,"西瓜",B1:B4)',
    ]);
    expect(r.slice(0, 4).map((c) => c?.value)).toEqual([40, 90, 20, 0]);
    expect(r[4]?.error).toBe("#DIV/0!");
  });

  test("SUMIF 求和区自左上角锚定扩区，标量对多格报错", () => {
    const r = run([
      'SUMIF(A1:A4,"苹果",B1)',
      'SUMIF(A1:A4,"苹果",B2:B3)',
      'SUMIF(A1:A4,"苹果",5)',
    ]);
    // B2:B3 锚定扩到 B2:B5，苹果在第 1/3 行取 B2+B4=60。
    expect(r[0]?.value).toBe(40);
    expect(r[1]?.value).toBe(60);
    expect(r[2]?.error).toBe("#VALUE!");
  });

  test("IFS 多条件与 MINIFS/MAXIFS", () => {
    const r = run([
      'COUNTIFS(A1:A4,"苹果*",B1:B4,">15")',
      'SUMIFS(B1:B4,A1:A4,"苹果",B1:B4,">15")',
      'AVERAGEIFS(B1:B4,A1:A4,"苹果*",B1:B4,">15")',
      'MINIFS(B1:B4,A1:A4,"苹果*")',
      'MAXIFS(B1:B4,A1:A4,"苹果*")',
      'MINIFS(B1:B4,A1:A4,"西瓜")',
      'AVERAGEIFS(B1:B4,A1:A4,"西瓜")',
    ]);
    expect(r.slice(0, 6).map((c) => c?.value)).toEqual([2, 30, 35, 10, 40, 0]);
    expect(r[6]?.error).toBe("#DIV/0!");
  });

  test("IFS 尺寸不一致与参数个数明示报错", () => {
    const r = run([
      'COUNTIFS(A1:A4,"苹果",B1:B3,">0")',
      'SUMIFS(B1:B3,A1:A4,"苹果")',
      'COUNTIFS(A1:A4,"苹果",B1:B4)',
      'SUMIFS(B1:B4,A1:A4)',
      "COUNTIF(A1:A4)",
      'SUMIF(A1:A4,"苹果",B1:B4,B1:B4)',
    ]);
    expect(r.map((c) => c?.error)).toEqual(
      ["#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!"]);
  });

  test("通配转义与文本关系比较", () => {
    const r = run([
      'COUNTIF(D1:D4,"a~*b")',
      'COUNTIF(D1:D4,"a*b")',
      'COUNTIF(D3:D4,">a")',
      'COUNTIF(D3:D4,"<b")',
    ]);
    expect(r.map((c) => c?.value)).toEqual([1, 2, 2, 1]);
  });

  test("条件来自单元格与拼接表达式", () => {
    const r = run([
      "COUNTIF(B1:B8,E1)",
      'COUNTIF(B1:B8,">"&25)',
      'SUMIFS(B1:B4,A1:A4,"苹果")',
      "_xlfn.SUMIFS(B1:B4,A1:A4,\"苹果\")",
    ]);
    expect(r.map((c) => c?.value)).toEqual([5, 5, 40, 40]);
  });

  test("二维区域按行优先对齐", () => {
    const r = run([
      'COUNTIF(A1:B2,">15")',
      'SUMIF(A1:B2,">15",A1:B2)',
      'COUNTIFS(A1:B2,">15",A1:B2,"<25")',
    ]);
    expect(r.map((c) => c?.value)).toEqual([1, 20, 1]);
  });
});
