// 第 145 批守卫：公式求值子集 + 透视汇总（本地假表）。
// 覆盖：四则/幂/百分/拼接/比较与优先级、引用与区域、
// SUM/AVERAGE/COUNT/IF 惰性、跨表、循环引用明示、错误码、
// 透视 sum/average/count+总计+Markdown、xlsx buffer 接线。
import { describe, expect, test } from "bun:test";
import { buildOffice } from "../../src/office.ts";
import { evaluateXlsxBuffer, pivotXlsxBuffer } from "../../src/officeEdit.ts";
import {
  evaluateWorkbook,
  exportPivotMarkdown,
  pivotWorkbook,
  type SheetInput,
} from "../../src/sheetCalc.ts";

function sheet(cells: SheetInput["cells"], name = "表1"): SheetInput {
  return { name, cells };
}

function valueOf(result: ReturnType<typeof evaluateWorkbook>, ref: string, sheetName = "表1") {
  return result.sheets.find((s) => s.name === sheetName)?.cells.find((c) => c.ref === ref);
}

describe("batch145 公式求值", () => {
  test("四则/幂/百分/拼接/比较与 Excel 优先级", () => {
    const r = evaluateWorkbook([sheet([
      { ref: "A1", value: 10 },
      { ref: "A2", value: 4 },
      { ref: "B1", value: 0, formula: "A1+A2*2" },
      { ref: "B2", value: 0, formula: "(A1+A2)*2" },
      { ref: "B3", value: 0, formula: "-2^2" },
      { ref: "B4", value: 0, formula: "50%+A2" },
      { ref: "B5", value: null, formula: '"合计"&A1&"元"' },
      { ref: "B6", value: null, formula: "A1>A2" },
      { ref: "B7", value: 0, formula: "=A1/A2" },
    ])]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "B1")?.value).toBe(18);
    expect(valueOf(r, "B2")?.value).toBe(28);
    expect(valueOf(r, "B3")?.value).toBe(4);
    expect(valueOf(r, "B4")?.value).toBe(4.5);
    expect(valueOf(r, "B5")?.value).toBe("合计10元");
    expect(valueOf(r, "B6")?.value).toBe(true);
    expect(valueOf(r, "B7")?.value).toBe(2.5);
  });

  test("SUM/AVERAGE/COUNT 区域忽略文本，IF 惰性分支", () => {
    const r = evaluateWorkbook([sheet([
      { ref: "A1", value: 10 },
      { ref: "A2", value: "文本" },
      { ref: "A3", value: 20 },
      { ref: "B1", value: 999, formula: "SUM(A1:A3)" },
      { ref: "B2", value: 0, formula: "AVERAGE(A1:A3)" },
      { ref: "B3", value: 0, formula: "COUNT(A1:A3)" },
      { ref: "B4", value: 0, formula: "COUNTA(A1:A3)" },
      { ref: "B5", value: 0, formula: "IF(FALSE,1/0,42)" },
      { ref: "B6", value: 0, formula: 'IF(A1>5,"大","小")' },
      { ref: "B7", value: 0, formula: "SUM(B1,5)" },
    ])]);
    expect(r.errors).toEqual([]);
    // 缓存值 999 不信，重算为 30；B7 引用公式格也用重算值。
    expect(valueOf(r, "B1")?.value).toBe(30);
    expect(valueOf(r, "B2")?.value).toBe(15);
    expect(valueOf(r, "B3")?.value).toBe(2);
    expect(valueOf(r, "B4")?.value).toBe(3);
    expect(valueOf(r, "B5")?.value).toBe(42);
    expect(valueOf(r, "B6")?.value).toBe("大");
    expect(valueOf(r, "B7")?.value).toBe(35);
  });

  test("跨表引用与循环引用明示", () => {
    const r = evaluateWorkbook([
      sheet([
        { ref: "A1", value: 0, formula: "'销售 表'!B2*2" },
        { ref: "A2", value: 0, formula: "数据!A1+1" },
      ]),
      sheet([{ ref: "B2", value: 21 }], "销售 表"),
      sheet([{ ref: "A1", value: 1 }], "数据"),
    ]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(42);
    expect(valueOf(r, "A2")?.value).toBe(2);

    const cyc = evaluateWorkbook([sheet([
      { ref: "A1", value: 0, formula: "B1+1" },
      { ref: "B1", value: 0, formula: "A1+1" },
      { ref: "C1", value: 7 },
    ])]);
    expect(valueOf(cyc, "A1")?.error).toBe("#CYCLE!");
    expect(valueOf(cyc, "A1")?.detail).toContain("循环引用");
    expect(valueOf(cyc, "B1")?.error).toBe("#CYCLE!");
    expect(valueOf(cyc, "C1")?.value).toBe(7);
    expect(cyc.errors.length).toBe(2);
  });

  test("错误码明示不拖垮整表：除零/未知函数/缺表/文本运算", () => {
    const r = evaluateWorkbook([sheet([
      { ref: "A1", value: "abc" },
      { ref: "B1", value: 0, formula: "1/0" },
      { ref: "B2", value: 0, formula: "INDIRECT(A1)" },
      { ref: "B3", value: 0, formula: "不存在!A1" },
      { ref: "B4", value: 0, formula: "A1+1" },
      { ref: "B5", value: 0, formula: "AVERAGE(C1:C3)" },
      { ref: "B6", value: 5 },
    ])]);
    expect(valueOf(r, "B1")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "B2")?.error).toBe("#NAME?");
    expect(valueOf(r, "B2")?.detail).toContain("INDIRECT");
    expect(valueOf(r, "B3")?.error).toBe("#REF!");
    expect(valueOf(r, "B4")?.error).toBe("#VALUE!");
    expect(valueOf(r, "B5")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "B6")?.value).toBe(5);
    expect(r.errors.length).toBe(5);
  });
});

const sales: SheetInput = {
  name: "销售",
  cells: [
    { ref: "A1", value: "区域" }, { ref: "B1", value: "季度" }, { ref: "C1", value: "金额" },
    { ref: "A2", value: "华东" }, { ref: "B2", value: "Q1" }, { ref: "C2", value: 100 },
    { ref: "A3", value: "华东" }, { ref: "B3", value: "Q2" }, { ref: "C3", value: 300 },
    { ref: "A4", value: "华北" }, { ref: "B4", value: "Q1" }, { ref: "C4", value: 200 },
    { ref: "A5", value: "华东" }, { ref: "B5", value: "Q1" }, { ref: "C5", value: 0, formula: "C2*2" },
    { ref: "A6", value: "华北" }, { ref: "B6", value: "Q2" }, { ref: "C6", value: "缺" },
  ],
};

describe("batch145 透视汇总", () => {
  test("行×列 sum 透视：公式格重算、总计、空组 null、Markdown", () => {
    const p = pivotWorkbook([sales], "销售", {
      rowField: "区域", columnField: "季度", valueField: "金额", agg: "sum",
    });
    expect(p.rowKeys).toEqual(["华东", "华北"]);
    expect(p.columnKeys).toEqual(["Q1", "Q2"]);
    // 华东 Q1 = 100 + 公式重算 200；华北 Q2 只有文本 → null。
    expect(p.cells).toEqual([[300, 300], [200, null]]);
    expect(p.rowTotals).toEqual([600, 200]);
    expect(p.columnTotals).toEqual([500, 300]);
    expect(p.grandTotal).toBe(800);
    expect(p.records).toBe(5);
    expect(p.ignoredValues).toBe(1);
    const md = exportPivotMarkdown(p);
    expect(md).toContain("| 华东 | 300 | 300 | 600 |");
    expect(md).toContain("| 总计 | 500 | 300 | 800 |");
  });

  test("average 总计按原始值算、count 数记录、字段对不上明示", () => {
    const avg = pivotWorkbook([sales], "销售", {
      rowField: "区域", valueField: "金额", agg: "average",
    });
    // 华东 (100+300+200)/3=200；总计 (100+300+200+200)/4=200。
    expect(avg.cells).toEqual([[200], [200]]);
    expect(avg.grandTotal).toBe(200);
    const cnt = pivotWorkbook([sales], "销售", { rowField: "A", agg: "count" });
    expect(cnt.cells).toEqual([[3], [2]]);
    expect(cnt.grandTotal).toBe(5);
    expect(() => pivotWorkbook([sales], "销售", {
      rowField: "不存在", valueField: "金额", agg: "sum",
    })).toThrow("对不上表头");
    expect(() => pivotWorkbook([sales], "销售", { rowField: "区域", agg: "sum" }))
      .toThrow("需要 valueField");
  });

  test("xlsx buffer 接线：求值与透视走 inspect 结构", () => {
    const buf = buildOffice({
      format: "xlsx",
      title: "销售表",
      sheets: [{
        name: "销售",
        headers: [{ value: "区域" }, { value: "金额" }],
        rows: [
          [{ value: "华东" }, { value: 100, source: "财报" }],
          [{ value: "华东" }, { value: 300, source: "财报" }],
          [{ value: "合计" }, { value: 999, formula: "SUM(B2:B3)", source: "财报" }],
        ],
      }],
    }).buffer;
    const evaluated = evaluateXlsxBuffer(buf);
    const total = evaluated.sheets[0]?.cells.find((c) => c.formula !== undefined);
    expect(total?.value).toBe(400);
    const p = pivotXlsxBuffer(buf, "销售", { rowField: "区域", valueField: "金额", agg: "sum" });
    expect(p.rowKeys).toContain("华东");
    expect(p.rowTotals[p.rowKeys.indexOf("华东")]).toBe(400);
  });
});
