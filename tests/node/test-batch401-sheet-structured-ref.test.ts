// 第 401 批守卫：电子表格结构化引用（本地假表 + 手工拼 xlsx）。
// 覆盖：Table[列] 数据区、#All/#Data/#Headers/#Totals、
// [@列] 与 [[#This Row],[列]] 本行、列区间、裸表名、转义
// 列名、不存在表/列/规格明示、交集/联合/隐式交集与
// TYPE/ISREF/ISFORMULA、定义名指向结构化引用、登记校验、
// 无表头 ColumnN、xlsx tableParts 接线。
import { describe, expect, test } from "bun:test";
import { createZip } from "../../src/office.ts";
import { evaluateXlsxBuffer } from "../../src/officeEdit.ts";
import {
  evaluateWorkbook,
  type SheetInput,
  type TableInput,
} from "../../src/sheetCalc.ts";

function valueOf(
  r: ReturnType<typeof evaluateWorkbook>, ref: string, sheetName = "销售",
) {
  return r.sheets.find((s) => s.name === sheetName)?.cells.find((c) => c.ref === ref);
}

const sales: SheetInput = {
  name: "销售",
  cells: [
    { ref: "A1", value: "区域" }, { ref: "B1", value: "金额" },
    { ref: "C1", value: "数量" },
    { ref: "A2", value: "华东" }, { ref: "B2", value: 100 }, { ref: "C2", value: 2 },
    { ref: "A3", value: "华北" }, { ref: "B3", value: 200 }, { ref: "C3", value: 3 },
    { ref: "A4", value: "华东" }, { ref: "B4", value: 300 }, { ref: "C4", value: 5 },
    { ref: "A5", value: "合计" },
    { ref: "B5", value: 0, formula: "SUM(B2:B4)" },
    { ref: "C5", value: 10 },
  ],
};
const salesTable: TableInput = {
  name: "销售表", sheet: "销售", ref: "A1:C5", totalsRow: true,
};

function run(formulas: Record<string, string>, extra: SheetInput[] = []) {
  const cells = Object.entries(formulas).map(([ref, formula]) => ({
    ref, value: 0, formula,
  }));
  return evaluateWorkbook(
    [{ name: sales.name, cells: [...sales.cells, ...cells] }, ...extra],
    [], [salesTable],
  );
}

describe("batch401 结构化引用", () => {
  test("Table[列] 数据区聚合，裸表名回数据区", () => {
    const r = run({
      E1: "SUM(销售表[金额])",
      E2: "AVERAGE(销售表[数量])",
      E3: "COUNT(销售表[金额])",
      E4: "SUM(销售表)",
      E5: "SUM(销售表[#Data])",
    });
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "E1")?.value).toBe(600);
    expect(valueOf(r, "E2")?.value).toBeCloseTo(10 / 3);
    expect(valueOf(r, "E3")?.value).toBe(3);
    // 裸表名只数据区：金额 600 + 数量 10，表头/汇总行不算。
    expect(valueOf(r, "E4")?.value).toBe(610);
    expect(valueOf(r, "E5")?.value).toBe(610);
  });

  test("#All/#Headers/#Totals 整段与段列组合", () => {
    const r = run({
      E1: "SUM(销售表[#All])",
      E2: "COUNTA(销售表[#Headers])",
      E3: "SUM(销售表[[#Totals],[金额]])",
      E4: 'INDEX(销售表[#Headers],2)',
      E5: "SUM(销售表[[#All],[数量]])",
    });
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "E1")?.value).toBe(1220);
    expect(valueOf(r, "E2")?.value).toBe(3);
    expect(valueOf(r, "E3")?.value).toBe(600);
    expect(valueOf(r, "E4")?.value).toBe("金额");
    expect(valueOf(r, "E5")?.value).toBe(20);
  });

  test("[@列] 本行计算列，[[#This Row],[列]] 同口径", () => {
    const r = run({
      D2: "销售表[@金额]*销售表[@数量]",
      D3: "销售表[@金额]*销售表[@数量]",
      D4: "销售表[[#This Row],[金额]]+1",
      E1: "销售表[@金额]",
    }, [{ name: "汇总", cells: [{ ref: "A2", value: 0, formula: "销售表[@金额]" }] }]);
    expect(valueOf(r, "D2")?.value).toBe(200);
    expect(valueOf(r, "D3")?.value).toBe(600);
    expect(valueOf(r, "D4")?.value).toBe(301);
    // 表头行不在数据区、跨表本行都明示 #VALUE!。
    expect(valueOf(r, "E1")?.error).toBe("#VALUE!");
    expect(valueOf(r, "A2", "汇总")?.error).toBe("#VALUE!");
  });

  test("列区间与尺寸保留：VLOOKUP/SUMIF/INDEX", () => {
    const r = run({
      E1: "SUM(销售表[[金额]:[数量]])",
      E2: "SUM(销售表[[数量]:[金额]])",
      E3: 'VLOOKUP("华北",销售表,2,FALSE)',
      E4: 'SUMIF(销售表[区域],"华东",销售表[金额])',
      E5: "INDEX(销售表[金额],2)",
      E6: "SUMPRODUCT(销售表[金额],销售表[数量])",
    });
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "E1")?.value).toBe(610);
    expect(valueOf(r, "E2")?.value).toBe(610);
    expect(valueOf(r, "E3")?.value).toBe(200);
    expect(valueOf(r, "E4")?.value).toBe(400);
    expect(valueOf(r, "E5")?.value).toBe(200);
    expect(valueOf(r, "E6")?.value).toBe(100 * 2 + 200 * 3 + 300 * 5);
  });

  test("列名特殊字符单引号转义", () => {
    const sheet: SheetInput = {
      name: "价目",
      cells: [
        { ref: "A1", value: "单价[元]" }, { ref: "B1", value: "折扣#率" },
        { ref: "C1", value: "a'b" },
        { ref: "A2", value: 10 }, { ref: "B2", value: 1 }, { ref: "C2", value: 100 },
        { ref: "A3", value: 20 }, { ref: "B3", value: 2 }, { ref: "C3", value: 200 },
        { ref: "E1", value: 0, formula: "SUM(价表[单价'[元']])" },
        { ref: "E2", value: 0, formula: "SUM(价表[折扣'#率])" },
        { ref: "E3", value: 0, formula: "SUM(价表[a''b])" },
      ],
    };
    const r = evaluateWorkbook([sheet], [], [
      { name: "价表", sheet: "价目", ref: "A1:C3" },
    ]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "E1", "价目")?.value).toBe(30);
    expect(valueOf(r, "E2", "价目")?.value).toBe(3);
    expect(valueOf(r, "E3", "价目")?.value).toBe(300);
  });

  test("不存在表/列与规格不合明示 #REF!", () => {
    const r = run({
      E1: "SUM(不存在表[金额])",
      E2: "SUM(销售表[利润])",
      E3: "SUM(销售表[])",
      E4: "SUM(销售表[#Foo])",
    });
    expect(valueOf(r, "E1")?.error).toBe("#REF!");
    expect(valueOf(r, "E2")?.error).toBe("#REF!");
    expect(valueOf(r, "E2")?.detail).toContain("现有列");
    expect(valueOf(r, "E3")?.error).toBe("#REF!");
    expect(valueOf(r, "E4")?.error).toBe("#REF!");
    // 无汇总行/无表头时对应段无所指。
    const plain: SheetInput = {
      name: "平表",
      cells: [
        { ref: "A1", value: 1 }, { ref: "A2", value: 2 },
        { ref: "C1", value: 0, formula: "SUM(平表表[#Totals])" },
        { ref: "C2", value: 0, formula: "SUM(无头表[#Headers])" },
      ],
    };
    const r2 = evaluateWorkbook([plain], [], [
      { name: "平表表", sheet: "平表", ref: "A1:A2" },
      { name: "无头表", sheet: "平表", ref: "A1:A2", headerRow: false },
    ]);
    expect(valueOf(r2, "C1", "平表")?.error).toBe("#REF!");
    expect(valueOf(r2, "C2", "平表")?.error).toBe("#REF!");
  });

  test("交集/联合/隐式交集与 TYPE/ISREF/ISFORMULA", () => {
    const r = run({
      E1: "SUM((销售表[金额],销售表[数量]))",
      E2: "SUM(销售表[[#All],[金额]] B2:B3)",
      E3: "@销售表[金额]",
      E4: "TYPE(销售表[金额])",
      E5: "ISREF(销售表[金额])",
      E6: "ISFORMULA(销售表[[#Totals],[金额]])",
      D3: "TYPE(销售表[@金额])",
      E7: "COUNTBLANK(销售表[区域])",
    });
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "E1")?.value).toBe(610);
    expect(valueOf(r, "E2")?.value).toBe(300);
    // E3 在第 3 行，隐式交集取金额列本行 200。
    expect(valueOf(r, "E3")?.value).toBe(200);
    expect(valueOf(r, "E4")?.value).toBe(64);
    expect(valueOf(r, "E5")?.value).toBe(true);
    expect(valueOf(r, "E6")?.value).toBe(true);
    expect(valueOf(r, "D3")?.value).toBe(1);
    expect(valueOf(r, "E7")?.value).toBe(0);
  });

  test("定义名指向结构化引用，登记校验明示抛错", () => {
    const r = evaluateWorkbook(
      [{ name: sales.name, cells: [...sales.cells, { ref: "E1", value: 0, formula: "SUM(金额列)" }] }],
      [{ name: "金额列", formula: "销售表[金额]" }],
      [salesTable],
    );
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "E1")?.value).toBe(600);
    expect(() => evaluateWorkbook([sales], [], [salesTable, salesTable]))
      .toThrow("表格名重复");
    expect(() => evaluateWorkbook([sales], [], [
      { ...salesTable, columns: ["区域"] },
    ])).toThrow("列名个数");
    expect(() => evaluateWorkbook([sales], [], [
      { ...salesTable, columns: ["区域", "区域", "数量"] },
    ])).toThrow("列名重复");
    expect(() => evaluateWorkbook([sales], [], [
      { ...salesTable, sheet: "不存在" },
    ])).toThrow("所在表不存在");
    expect(() => evaluateWorkbook([sales],
      [{ name: "销售表", formula: "1" }], [salesTable])).toThrow("重名");
    expect(() => evaluateWorkbook([sales], [], [
      { name: "小表", sheet: "销售", ref: "A1:C2", totalsRow: true },
    ])).toThrow("没有数据行");
  });

  test("无表头与空表头按 ColumnN", () => {
    const sheet: SheetInput = {
      name: "数据",
      cells: [
        { ref: "A1", value: 1 }, { ref: "B1", value: 10 },
        { ref: "A2", value: 2 }, { ref: "B2", value: 20 },
        { ref: "D1", value: 0, formula: "SUM(无头表[Column2])" },
        { ref: "A4", value: "名称" },
        { ref: "A5", value: "x" }, { ref: "B5", value: 7 },
        { ref: "D2", value: 0, formula: "SUM(空头表[Column2])" },
      ],
    };
    const r = evaluateWorkbook([sheet], [], [
      { name: "无头表", sheet: "数据", ref: "A1:B2", headerRow: false },
      { name: "空头表", sheet: "数据", ref: "A4:B5" },
    ]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "D1", "数据")?.value).toBe(30);
    expect(valueOf(r, "D2", "数据")?.value).toBe(7);
  });

  test("xlsx tableParts 接线（列名/汇总行/列名不分大小写）", () => {
    const buf = createZip([
      {
        name: "xl/workbook.xml",
        data: `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sales" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        data: `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`
          + `<row r="1"><c r="A1" t="inlineStr"><is><t>Region</t></is></c><c r="B1" t="inlineStr"><is><t>Amount</t></is></c></row>`
          + `<row r="2"><c r="A2" t="inlineStr"><is><t>East</t></is></c><c r="B2"><v>100</v></c><c r="D2"><f>Sales[@amount]*2</f><v>0</v></c></row>`
          + `<row r="3"><c r="A3" t="inlineStr"><is><t>West</t></is></c><c r="B3"><v>300</v></c></row>`
          + `<row r="4"><c r="A4" t="inlineStr"><is><t>Total</t></is></c><c r="B4"><f>SUM(Sales[Amount])</f><v>0</v></c></row>`
          + `<row r="5"><c r="A5"><f>SUM(Sales[Amount])</f><v>0</v></c><c r="B5"><f>SUM(Sales[[#Totals],[Amount]])</f><v>0</v></c></row>`
          + `</sheetData><tableParts count="1"><tablePart r:id="rId1"/></tableParts></worksheet>`,
      },
      {
        name: "xl/worksheets/_rels/sheet1.xml.rels",
        data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/></Relationships>`,
      },
      {
        name: "xl/tables/table1.xml",
        data: `<?xml version="1.0"?><table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="Sales" displayName="Sales" ref="A1:B4" totalsRowCount="1"><tableColumns count="2"><tableColumn id="1" name="Region"/><tableColumn id="2" name="Amount"/></tableColumns></table>`,
      },
    ]);
    const r = evaluateXlsxBuffer(buf);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "B4", "Sales")?.value).toBe(400);
    expect(valueOf(r, "D2", "Sales")?.value).toBe(200);
    expect(valueOf(r, "A5", "Sales")?.value).toBe(400);
    expect(valueOf(r, "B5", "Sales")?.value).toBe(400);
  });
});
