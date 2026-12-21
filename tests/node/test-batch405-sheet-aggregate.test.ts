// 第 405 批守卫：AGGREGATE（403/404 批残余）。覆盖：
// function_num 1–13 基本口径、样本/总体统计、options 忽略
// 错误值（循环不吞）、options 忽略嵌套 SUBTOTAL/AGGREGATE、
// LARGE/SMALL 的 k、PERCENTILE/QUARTILE 的 INC/EXC、
// 14–19 与 options 组合、编号/options 不合、多引用/联合/
// 定义名/直接标量、无数值口径。
import { describe, expect, test } from "bun:test";
import {
  evaluateWorkbook,
  type DefinedNameInput,
  type SheetInput,
} from "../../src/sheetCalc.ts";

const base: SheetInput = {
  name: "表",
  cells: [
    { ref: "A1", value: 10 }, { ref: "A2", value: 20 },
    { ref: "A3", value: 30 }, { ref: "A4", value: 20 },
    { ref: "B1", value: "文本" }, { ref: "B2", value: 5 },
    // E 列：数值夹一个错误格。
    { ref: "E1", value: 5 },
    { ref: "E2", value: 0, formula: "1/0" },
    { ref: "E3", value: 7 },
    // F 列：数值夹嵌套 SUBTOTAL 与嵌套 AGGREGATE。
    { ref: "F1", value: 100 },
    { ref: "F2", value: 0, formula: "SUBTOTAL(9,A1:A2)" },
    { ref: "F3", value: 0, formula: "AGGREGATE(9,4,A1:A2)" },
    { ref: "F4", value: 1 },
    // G 列：嵌套小计本身出错。
    { ref: "G1", value: 0, formula: "SUBTOTAL(9,1/0)" },
    { ref: "G2", value: 5 },
    // H 列：布尔格与数值格。
    { ref: "H1", value: 0, formula: "TRUE()" },
    { ref: "H2", value: 3 },
  ],
};

function run(
  formulas: Record<string, string>, definedNames: DefinedNameInput[] = [],
) {
  const cells = Object.entries(formulas).map(([ref, formula]) => ({
    ref, value: 0, formula,
  }));
  const r = evaluateWorkbook(
    [{ name: base.name, cells: [...base.cells, ...cells] }], definedNames,
  );
  const cell = (ref: string) =>
    r.sheets[0]?.cells.find((c) => c.ref === ref);
  return { r, cell };
}

describe("batch405 AGGREGATE", () => {
  test("function_num 1–6/9/12/13 基本口径与 _xlfn. 前缀", () => {
    const { r, cell } = run({
      J1: "AGGREGATE(1,4,A1:A4)",
      J2: "AGGREGATE(2,4,A1:A4,B1:B2)",
      J3: "AGGREGATE(3,4,A1:A4,B1:B3)",
      J4: "AGGREGATE(4,4,A1:A4)",
      J5: "AGGREGATE(5,4,A1:A4)",
      J6: "AGGREGATE(6,4,A1:A4)",
      J7: "_xlfn.AGGREGATE(9,4,A1:A4)",
      J8: "AGGREGATE(12,4,A1:A4)",
      J9: "AGGREGATE(13,4,A1:A4)",
    });
    expect(r.errors.filter((e) => e.ref.startsWith("J"))).toEqual([]);
    expect(cell("J1")?.value).toBe(20);
    expect(cell("J2")?.value).toBe(5);
    expect(cell("J3")?.value).toBe(6);
    expect(cell("J4")?.value).toBe(30);
    expect(cell("J5")?.value).toBe(10);
    expect(cell("J6")?.value).toBe(120000);
    expect(cell("J7")?.value).toBe(80);
    expect(cell("J8")?.value).toBe(20);
    expect(cell("J9")?.value).toBe(20);
  });

  test("STDEV/VAR 样本与总体口径（7/8/10/11）", () => {
    const { r, cell } = run({
      J1: "AGGREGATE(7,4,A1:A4)",
      J2: "AGGREGATE(8,4,A1:A4)",
      J3: "AGGREGATE(10,4,A1:A4)",
      J4: "AGGREGATE(11,4,A1:A4)",
    });
    expect(r.errors.filter((e) => e.ref.startsWith("J"))).toEqual([]);
    expect(cell("J1")?.value as number).toBeCloseTo(Math.sqrt(200 / 3), 12);
    expect(cell("J2")?.value as number).toBeCloseTo(Math.sqrt(50), 12);
    expect(cell("J3")?.value as number).toBeCloseTo(200 / 3, 12);
    expect(cell("J4")?.value).toBe(50);
  });

  test("options 忽略错误值（2/3/6/7），循环引用不吞", () => {
    const { cell } = run({
      J1: "AGGREGATE(9,6,E1:E3)",
      J2: "AGGREGATE(9,2,E1:E3)",
      J3: "AGGREGATE(9,4,E1:E3)",
      J4: "AGGREGATE(3,6,E1:E3)",
      J5: "AGGREGATE(9,6,NA(),5)",
      J6: "AGGREGATE(9,6,J6)",
      J7: "AGGREGATE(9,7,E1:E3)",
    });
    expect(cell("J1")?.value).toBe(12);
    expect(cell("J2")?.value).toBe(12);
    expect(cell("J3")?.error).toBe("#DIV/0!");
    expect(cell("J4")?.value).toBe(2);
    expect(cell("J5")?.value).toBe(5);
    expect(cell("J6")?.error).toBe("#CYCLE!");
    expect(cell("J7")?.value).toBe(12);
  });

  test("options 0–3 忽略嵌套 SUBTOTAL/AGGREGATE，4–7 照计", () => {
    const { cell } = run({
      J1: "AGGREGATE(9,0,F1:F4)",
      J2: "AGGREGATE(9,3,F1:F4)",
      J3: "AGGREGATE(9,4,F1:F4)",
      J4: "AGGREGATE(9,6,F1:F4)",
      J5: "AGGREGATE(9,0,G1:G2)",
      J6: "AGGREGATE(9,4,G1:G2)",
    });
    expect(cell("J1")?.value).toBe(101);
    expect(cell("J2")?.value).toBe(101);
    expect(cell("J3")?.value).toBe(161);
    expect(cell("J4")?.value).toBe(161);
    // 嵌套小计整格忽略且不求值，其错误不污染外层。
    expect(cell("J5")?.value).toBe(5);
    expect(cell("J6")?.error).toBe("#DIV/0!");
  });

  test("LARGE/SMALL（14/15）与 k 口径", () => {
    const { cell } = run({
      J1: "AGGREGATE(14,4,A1:A4,2)",
      J2: "AGGREGATE(15,4,A1:A4,1)",
      J3: "AGGREGATE(14,4,A1:A4,1.9)",
      J4: "AGGREGATE(14,4,A1:A4,0)",
      J5: "AGGREGATE(15,4,A1:A4,5)",
      J6: "AGGREGATE(14,4,A1:A4)",
      J7: "AGGREGATE(14,4,A1:A4,1,2)",
    });
    expect(cell("J1")?.value).toBe(20);
    expect(cell("J2")?.value).toBe(10);
    expect(cell("J3")?.value).toBe(30);
    expect(cell("J4")?.error).toBe("#NUM!");
    expect(cell("J5")?.error).toBe("#NUM!");
    expect(cell("J6")?.error).toBe("#VALUE!");
    expect(cell("J7")?.error).toBe("#VALUE!");
  });

  test("PERCENTILE/QUARTILE 的 INC/EXC（16–19）", () => {
    const { cell } = run({
      J1: "AGGREGATE(16,4,A1:A4,0.5)",
      J2: "AGGREGATE(16,4,A1:A4,0)",
      J3: "AGGREGATE(17,4,A1:A4,1)",
      J4: "AGGREGATE(18,4,A1:A4,0.5)",
      J5: "AGGREGATE(19,4,A1:A4,3)",
      J6: "AGGREGATE(18,4,A1:A4,0)",
      J7: "AGGREGATE(19,4,A1:A4,4)",
      J8: "AGGREGATE(16,4,A1:A4,1.5)",
      J9: "AGGREGATE(17,4,A1:A4,4)",
    });
    expect(cell("J1")?.value).toBe(20);
    expect(cell("J2")?.value).toBe(10);
    expect(cell("J3")?.value).toBe(17.5);
    expect(cell("J4")?.value).toBe(20);
    expect(cell("J5")?.value).toBe(27.5);
    expect(cell("J6")?.error).toBe("#NUM!");
    expect(cell("J7")?.error).toBe("#NUM!");
    expect(cell("J8")?.error).toBe("#NUM!");
    expect(cell("J9")?.value).toBe(30);
  });

  test("14–19 与 options 组合：忽略错误/嵌套后再排名", () => {
    const { cell } = run({
      J1: "AGGREGATE(14,6,E1:E3,1)",
      J2: "AGGREGATE(14,4,E1:E3,1)",
      J3: "AGGREGATE(14,0,F1:F4,1)",
      J4: "AGGREGATE(14,4,F1:F4,2)",
      J5: "AGGREGATE(15,6,E1:E3,1)",
    });
    expect(cell("J1")?.value).toBe(7);
    expect(cell("J2")?.error).toBe("#DIV/0!");
    expect(cell("J3")?.value).toBe(100);
    expect(cell("J4")?.value).toBe(30);
    expect(cell("J5")?.value).toBe(5);
  });

  test("function_num/options 不合与参数不足明示，编号向零截断", () => {
    const { cell } = run({
      J1: "AGGREGATE(0,4,A1:A4)",
      J2: "AGGREGATE(20,4,A1:A4)",
      J3: "AGGREGATE(9,8,A1:A4)",
      J4: "AGGREGATE(9,-1,A1:A4)",
      J5: "AGGREGATE(9,4)",
      J6: "AGGREGATE(9.9,6.9,E1:E3)",
    });
    expect(cell("J1")?.error).toBe("#VALUE!");
    expect(cell("J2")?.error).toBe("#VALUE!");
    expect(cell("J3")?.error).toBe("#VALUE!");
    expect(cell("J4")?.error).toBe("#VALUE!");
    expect(cell("J5")?.error).toBe("#VALUE!");
    expect(cell("J6")?.value).toBe(12);
  });

  test("多引用/联合/定义名/直接标量与区内非数值口径", () => {
    const { r, cell } = run({
      J1: "AGGREGATE(9,4,A1:A2,A3:A4)",
      J2: "AGGREGATE(9,4,(A1:A2,A4))",
      J3: "AGGREGATE(9,4,金额区)",
      J4: "AGGREGATE(9,4,\"5\",A1)",
      J5: "AGGREGATE(9,4,H1:H2)",
      J6: "AGGREGATE(2,4,H1:H2)",
      J7: "AGGREGATE(3,4,H1:H2)",
    }, [{ name: "金额区", formula: "表!A1:A4" }]);
    expect(r.errors.filter((e) => e.ref.startsWith("J"))).toEqual([]);
    expect(cell("J1")?.value).toBe(80);
    expect(cell("J2")?.value).toBe(50);
    expect(cell("J3")?.value).toBe(80);
    expect(cell("J4")?.value).toBe(15);
    expect(cell("J5")?.value).toBe(3);
    expect(cell("J6")?.value).toBe(1);
    expect(cell("J7")?.value).toBe(2);
  });

  test("无数值口径与 MODE 无重复", () => {
    const { cell } = run({
      J1: "AGGREGATE(9,4,I1:I3)",
      J2: "AGGREGATE(4,4,I1:I3)",
      J3: "AGGREGATE(6,4,I1:I3)",
      J4: "AGGREGATE(1,4,I1:I3)",
      J5: "AGGREGATE(12,4,I1:I3)",
      J6: "AGGREGATE(13,4,A1:A3)",
      J7: "AGGREGATE(8,4,I1:I3)",
      J8: "AGGREGATE(14,4,I1:I3,1)",
      J9: "AGGREGATE(2,4,I1:I3)",
    });
    expect(cell("J1")?.value).toBe(0);
    expect(cell("J2")?.value).toBe(0);
    expect(cell("J3")?.value).toBe(0);
    expect(cell("J4")?.error).toBe("#DIV/0!");
    expect(cell("J5")?.error).toBe("#NUM!");
    expect(cell("J6")?.error).toBe("#N/A");
    expect(cell("J7")?.error).toBe("#DIV/0!");
    expect(cell("J8")?.error).toBe("#NUM!");
    expect(cell("J9")?.value).toBe(0);
  });
});
