// 第 352 批守卫：sheetCalc 查找引用（本地假表）。
// 覆盖：INDEX/MATCH/VLOOKUP/HLOOKUP/XLOOKUP/XMATCH、精确
// 同类型与通配、近似最接近与重复末位、命中空格回 0、
// 越界/未找到/模式不合明示报错、XLOOKUP 回退惰性。
import { describe, expect, test } from "bun:test";
import { evaluateWorkbook, type SheetInput } from "../../src/sheetCalc.ts";

const EXTRA: SheetInput["cells"] = [
  { ref: "A1", value: "苹果" }, { ref: "B1", value: 10 }, { ref: "C1", value: "红" },
  { ref: "A2", value: "香蕉" }, { ref: "B2", value: 20 }, { ref: "C2", value: "黄" },
  { ref: "A3", value: "苹果" }, { ref: "B3", value: 30 }, { ref: "C3", value: null },
  { ref: "A4", value: "苹果派" }, { ref: "B4", value: 40 }, { ref: "C4", value: "棕" },
  { ref: "E1", value: 10 }, { ref: "E2", value: 20 }, { ref: "E3", value: 20 },
  { ref: "E4", value: 40 }, { ref: "E5", value: "5" },
  { ref: "G1", value: "x" }, { ref: "H1", value: "y" }, { ref: "I1", value: "z" },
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

describe("batch352 sheetCalc 查找引用", () => {
  test("INDEX 二维/单行/单列/空格回 0", () => {
    const r = run([
      "INDEX(A1:C4,2,3)",
      "INDEX(G1:I1,2)",
      "INDEX(A1:A4,4)",
      "INDEX(A1:C4,3,3)",
      "INDEX(A1:C4,1,2,1)",
    ]);
    expect(r.map((c) => c?.value)).toEqual(["黄", "y", "苹果派", 0, 10]);
  });

  test("INDEX 越界/整行/多区域明示报错", () => {
    const r = run([
      "INDEX(A1:C4,5,1)",
      "INDEX(A1:C4,0,1)",
      "INDEX(A1:C4,2)",
      "INDEX(A1:C4,1,1,2)",
    ]);
    expect(r.map((c) => c?.error)).toEqual(["#REF!", "#VALUE!", "#VALUE!", "#REF!"]);
  });

  test("MATCH 精确/通配/同类型", () => {
    const r = run([
      'MATCH("香蕉",A1:A4,0)',
      'MATCH("苹果*",A1:A4,0)',
      'MATCH("APPLE",A1:A4,0)',
      "MATCH(5,E1:E5,0)",
      'MATCH("5",E1:E5,0)',
    ]);
    expect(r.slice(0, 2).map((c) => c?.value)).toEqual([2, 1]);
    expect(r[2]?.error).toBe("#N/A");
    // 数值 5 不等于文本 "5"；文本 "5" 命中第 5 位。
    expect(r[3]?.error).toBe("#N/A");
    expect(r[4]?.value).toBe(5);
  });

  test("MATCH 近似最接近/重复末位/降序", () => {
    const r = run([
      "MATCH(25,E1:E4,1)",
      "MATCH(20,E1:E4,1)",
      "MATCH(25,E1:E4)",
      "MATCH(5,E1:E4,1)",
      "MATCH(25,E4:E1,-1)",
    ]);
    // E4:E1 区域按行序仍是 10,20,20,40，-1 找 >=25 的最小值 40 在第 4 位。
    expect(r.slice(0, 3).map((c) => c?.value)).toEqual([3, 3, 3]);
    expect(r[3]?.error).toBe("#N/A");
    expect(r[4]?.value).toBe(4);
  });

  test("VLOOKUP 精确/近似/通配/空格回 0", () => {
    const r = run([
      'VLOOKUP("香蕉",A1:C4,3,FALSE)',
      'VLOOKUP("苹果",A1:C4,2,FALSE)',
      'VLOOKUP("苹果*",A1:C4,2,FALSE)',
      "VLOOKUP(25,E1:E4,1,TRUE)",
      'VLOOKUP("苹果",C1:C4,1,FALSE)',
    ]);
    expect(r.slice(0, 4).map((c) => c?.value)).toEqual(["黄", 10, 10, 20]);
    expect(r[4]?.error).toBe("#N/A");
  });

  test("VLOOKUP/HLOOKUP 序号越界与未找到", () => {
    const r = run([
      'VLOOKUP("香蕉",A1:C4,4,FALSE)',
      'VLOOKUP("香蕉",A1:C4,0,FALSE)',
      'VLOOKUP("西瓜",A1:C4,2,FALSE)',
      'HLOOKUP("y",G1:I1,1,FALSE)',
      'HLOOKUP("y",G1:I1,2,FALSE)',
    ]);
    expect(r.map((c) => c?.error)).toEqual(["#REF!", "#VALUE!", "#N/A", undefined, "#REF!"]);
    expect(r[3]?.value).toBe("y");
  });

  test("XLOOKUP 精确/回退惰性/通配模式", () => {
    const r = run([
      'XLOOKUP("香蕉",A1:A4,B1:B4)',
      'XLOOKUP("西瓜",A1:A4,B1:B4,"无")',
      'XLOOKUP("香蕉",A1:A4,B1:B4,1/0)',
      'XLOOKUP("苹果*",A1:A4,B1:B4,"无",2)',
      'XLOOKUP("苹果*",A1:A4,B1:B4,"无",0)',
    ]);
    expect(r.map((c) => c?.value)).toEqual([20, "无", 20, 10, "无"]);
  });

  test("XLOOKUP 下一个较小/较大与反向搜索", () => {
    const r = run([
      "XLOOKUP(25,E1:E4,E1:E4,\"无\",-1)",
      "XLOOKUP(25,E1:E4,E1:E4,\"无\",1)",
      'XLOOKUP("苹果",A1:A4,B1:B4,"无",0,-1)',
      'XLOOKUP("苹果",A1:A4,B1:B4,"无",0,1)',
    ]);
    expect(r.map((c) => c?.value)).toEqual([20, 40, 30, 10]);
  });

  test("XLOOKUP 尺寸不一致/多列返回/模式不合", () => {
    const r = run([
      'XLOOKUP("香蕉",A1:A4,B1:B3)',
      'XLOOKUP("香蕉",A1:A4,B1:C4)',
      'XLOOKUP("香蕉",A1:A4,B1:B4,"无",3)',
      'XLOOKUP("香蕉",A1:B4,B1:B4)',
    ]);
    expect(r.map((c) => c?.error)).toEqual(["#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!"]);
  });

  test("XMATCH 模式与 INDEX+MATCH 组合", () => {
    const r = run([
      'XMATCH("香蕉",A1:A4)',
      'XMATCH("苹果",A1:A4,0,-1)',
      "XMATCH(25,E1:E4,-1)",
      'INDEX(B1:B4,MATCH("苹果派",A1:A4,0))',
      'XMATCH("香蕉",A1:A4,0,3)',
    ]);
    expect(r.slice(0, 4).map((c) => c?.value)).toEqual([2, 3, 2, 40]);
    expect(r[4]?.error).toBe("#VALUE!");
  });
});
