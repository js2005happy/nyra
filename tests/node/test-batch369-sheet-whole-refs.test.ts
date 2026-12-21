// 第 369 批守卫：电子表格整列/整行引用求值（本地假表）。
// 覆盖：整列/整行聚合、跨表与引号表名、条件聚合与查找、
// INDEX/VLOOKUP 越过已用范围回空格、COUNTBLANK 全尺寸、
// 定义名整列、越界与混合端明示、空表与循环引用。
import { describe, expect, test } from "bun:test";
import { evaluateWorkbook, type SheetInput } from "../../src/sheetCalc.ts";

function valueOf(
  r: ReturnType<typeof evaluateWorkbook>, ref: string, sheetName = "表1",
) {
  return r.sheets.find((s) => s.name === sheetName)?.cells.find((c) => c.ref === ref);
}

const sales: SheetInput = {
  name: "表1",
  cells: [
    { ref: "A1", value: "华东" }, { ref: "B1", value: 100 },
    { ref: "A2", value: "华北" }, { ref: "B2", value: 200 },
    { ref: "A3", value: "华东" }, { ref: "B3", value: 300 },
  ],
};

describe("batch369 整列/整行引用", () => {
  test("整列聚合：SUM/COUNT/COUNTA/AVERAGE/MIN/MAX 与 $ 形态", () => {
    const r = evaluateWorkbook([{
      name: "表1",
      cells: [
        ...sales.cells,
        { ref: "D1", value: 0, formula: "SUM(B:B)" },
        { ref: "D2", value: 0, formula: "SUM($B:$B)" },
        { ref: "D3", value: 0, formula: "COUNT(B:B)+COUNTA(A:A)" },
        { ref: "D4", value: 0, formula: "AVERAGE(B:B)" },
        { ref: "D5", value: 0, formula: "MIN(B:B)+MAX(B:B)" },
        { ref: "D6", value: 0, formula: "SUM(A:B)" },
      ],
    }]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "D1")?.value).toBe(600);
    expect(valueOf(r, "D2")?.value).toBe(600);
    expect(valueOf(r, "D3")?.value).toBe(6);
    expect(valueOf(r, "D4")?.value).toBe(200);
    expect(valueOf(r, "D5")?.value).toBe(400);
    expect(valueOf(r, "D6")?.value).toBe(600);
  });

  test("整行聚合与反向端点", () => {
    const r = evaluateWorkbook([{
      name: "表1",
      cells: [
        { ref: "A1", value: 1 }, { ref: "B1", value: 2 }, { ref: "C1", value: 3 },
        { ref: "A2", value: 10 }, { ref: "B2", value: 20 },
        { ref: "E4", value: 0, formula: "SUM(1:1)" },
        { ref: "E5", value: 0, formula: "SUM($1:$2)" },
        { ref: "E6", value: 0, formula: "SUM(2:1)" },
        { ref: "E7", value: 0, formula: "SUM(C:A)" },
      ],
    }]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "E4")?.value).toBe(6);
    expect(valueOf(r, "E5")?.value).toBe(36);
    expect(valueOf(r, "E6")?.value).toBe(36);
    expect(valueOf(r, "E7")?.value).toBe(36);
  });

  test("跨表与引号表名整列/整行，缺表 #REF!", () => {
    const r = evaluateWorkbook([
      sales,
      {
        name: "汇总 表",
        cells: [
          { ref: "A1", value: 0, formula: "SUM(表1!B:B)" },
          { ref: "A2", value: 0, formula: "SUM('汇总 表'!1:1)" },
          { ref: "A3", value: 0, formula: "SUM(不存在!B:B)" },
        ],
      },
    ]);
    expect(valueOf(r, "A1", "汇总 表")?.value).toBe(600);
    expect(valueOf(r, "A2", "汇总 表")?.value).toBe(600);
    expect(valueOf(r, "A3", "汇总 表")?.error).toBe("#REF!");
  });

  test("条件聚合整列：SUMIF/COUNTIF/COUNTIFS 尺寸对齐", () => {
    const r = evaluateWorkbook([{
      name: "表1",
      cells: [
        ...sales.cells,
        { ref: "D1", value: 0, formula: 'SUMIF(A:A,"华东",B:B)' },
        { ref: "D2", value: 0, formula: 'COUNTIF(B:B,">150")' },
        { ref: "D3", value: 0, formula: 'COUNTIFS(A:A,"华东",B:B,">150")' },
        { ref: "D4", value: 0, formula: 'SUMIF(A:A,"华东")' },
      ],
    }]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "D1")?.value).toBe(400);
    expect(valueOf(r, "D2")?.value).toBe(2);
    expect(valueOf(r, "D3")?.value).toBe(1);
    expect(valueOf(r, "D4")?.value).toBe(0);
  });

  test("查找整列/整行：MATCH/VLOOKUP/XLOOKUP/INDEX", () => {
    const r = evaluateWorkbook([{
      name: "表1",
      cells: [
        ...sales.cells,
        { ref: "D1", value: 0, formula: 'MATCH("华北",A:A,0)' },
        { ref: "D2", value: 0, formula: 'VLOOKUP("华北",A:B,2,FALSE)' },
        { ref: "D3", value: 0, formula: 'XLOOKUP("华北",A:A,B:B)' },
        { ref: "D4", value: 0, formula: "INDEX(B:B,3)" },
        { ref: "D5", value: 0, formula: "INDEX(1:1,2)" },
        { ref: "D6", value: 0, formula: 'HLOOKUP(100,1:3,3,FALSE)' },
      ],
    }]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "D1")?.value).toBe(2);
    expect(valueOf(r, "D2")?.value).toBe(200);
    expect(valueOf(r, "D3")?.value).toBe(200);
    expect(valueOf(r, "D4")?.value).toBe(300);
    expect(valueOf(r, "D5")?.value).toBe(100);
    // HLOOKUP 在首行找 100（B1），回第 3 行同列 B3=300。
    expect(valueOf(r, "D6")?.value).toBe(300);
  });

  test("INDEX/VLOOKUP 越过已用范围回空格 0，越 Excel 边界 #REF!", () => {
    const r = evaluateWorkbook([{
      name: "表1",
      cells: [
        ...sales.cells,
        { ref: "D1", value: 0, formula: "INDEX(B:B,500000)" },
        { ref: "D2", value: 0, formula: "INDEX(1:1,10000)" },
        { ref: "D3", value: 0, formula: "INDEX(B:B,1048577)" },
        { ref: "D4", value: 0, formula: 'VLOOKUP("华北",A:B,100,FALSE)' },
        { ref: "D5", value: 0, formula: 'VLOOKUP("华北",1:3,16385,FALSE)' },
      ],
    }]);
    expect(valueOf(r, "D1")?.value).toBe(0);
    expect(valueOf(r, "D2")?.value).toBe(0);
    expect(valueOf(r, "D3")?.error).toBe("#REF!");
    // A:B 只有两列，序号 100 越列数且非整行引用，#REF!。
    expect(valueOf(r, "D4")?.error).toBe("#REF!");
    // 1:3 整行引用序号越过已用列但未越 16384 回空格；
    // 16385 越界 #REF!。查找值在首行找不到先报 #N/A，
    // 故 D5 用数值查找另测见下。
    expect(valueOf(r, "D5")?.error).toBe("#REF!");
  });

  test("COUNTBLANK 整列/整行按全尺寸算", () => {
    const r = evaluateWorkbook([{
      name: "表1",
      cells: [
        ...sales.cells,
        { ref: "D1", value: 0, formula: "COUNTBLANK(B:B)" },
        { ref: "D2", value: 0, formula: "COUNTBLANK(A:B)" },
        { ref: "D3", value: 0, formula: "COUNTBLANK(1:1)" },
        { ref: "D4", value: 0, formula: "COUNTBLANK(B1:B3)" },
      ],
    }]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "D1")?.value).toBe(1048576 - 3);
    expect(valueOf(r, "D2")?.value).toBe(2 * 1048576 - 6);
    // 首行非空格 A1/B1 加公式格 D3 本身共 3 个。
    expect(valueOf(r, "D3")?.value).toBe(16384 - 3);
    expect(valueOf(r, "D4")?.value).toBe(0);
  });

  test("定义名指向整列，聚合与 INDEX 尺寸保留", () => {
    const r = evaluateWorkbook([{
      name: "表1",
      cells: [
        ...sales.cells,
        { ref: "D1", value: 0, formula: "SUM(金额列)" },
        { ref: "D2", value: 0, formula: "INDEX(金额列,2)" },
      ],
    }], [{ name: "金额列", formula: "表1!B:B" }]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "D1")?.value).toBe(600);
    expect(valueOf(r, "D2")?.value).toBe(200);
  });

  test("越界与混合端明示：XFE 列、0 行、超上限行、A1:B", () => {
    const r = evaluateWorkbook([{
      name: "表1",
      cells: [
        ...sales.cells,
        { ref: "D1", value: 0, formula: "SUM(XFE:XFE)" },
        { ref: "D2", value: 0, formula: "SUM(0:0)" },
        { ref: "D3", value: 0, formula: "SUM(1048577:1048577)" },
        { ref: "D4", value: 0, formula: "SUM(A1:B)" },
        { ref: "D5", value: 0, formula: "SUM(XFD:XFD)" },
      ],
    }]);
    expect(valueOf(r, "D1")?.error).toBe("#REF!");
    expect(valueOf(r, "D2")?.error).toBe("#REF!");
    expect(valueOf(r, "D3")?.error).toBe("#REF!");
    expect(valueOf(r, "D4")?.error).toBe("#REF!");
    expect(valueOf(r, "D5")?.value).toBe(0);
  });

  test("空表整列回 0、INDEX 回空格；同列自引用循环", () => {
    const r = evaluateWorkbook([
      {
        name: "空表",
        cells: [
          { ref: "A1", value: 0, formula: "SUM(B:B)" },
          { ref: "A2", value: 0, formula: "INDEX(B:B,10)" },
          { ref: "A3", value: 0, formula: "COUNTBLANK(B:B)" },
        ],
      },
      {
        name: "表1",
        cells: [
          { ref: "B1", value: 5 },
          { ref: "B2", value: 0, formula: "SUM(B:B)" },
        ],
      },
    ]);
    expect(valueOf(r, "A1", "空表")?.value).toBe(0);
    expect(valueOf(r, "A2", "空表")?.value).toBe(0);
    expect(valueOf(r, "A3", "空表")?.value).toBe(1048576);
    expect(valueOf(r, "B2")?.error).toBe("#CYCLE!");
  });
});
