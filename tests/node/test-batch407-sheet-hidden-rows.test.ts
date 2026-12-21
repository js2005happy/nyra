// 第 407 批守卫：隐藏行/筛选元数据（403/405 批残余）。
// 覆盖：SUBTOTAL 1–11 只忽略筛选行、101–111 两者都忽略；
// AGGREGATE 奇数 options 忽略两者、偶数照计；COUNT/COUNTA/
// AVERAGE 口径；被忽略行错误不污染；跨表/定义名/联合；
// 结构化引用汇总行；整列与直接标量；全忽略口径；行号
// 校验；xlsx row hidden + autoFilter（含只有筛选按钮与
// 表格 autoFilter）接线。
import { describe, expect, test } from "bun:test";
import { createZip } from "../../src/office.ts";
import { evaluateXlsxBuffer } from "../../src/officeEdit.ts";
import {
  evaluateWorkbook,
  type DefinedNameInput,
  type SheetInput,
  type TableInput,
} from "../../src/sheetCalc.ts";

// A1:A5 = 10/20/30/40/50；行 2 手工隐藏，行 4 筛选隐藏。
const base: SheetInput = {
  name: "表",
  hiddenRows: [2],
  filteredRows: [4],
  cells: [
    { ref: "A1", value: 10 }, { ref: "A2", value: 20 },
    { ref: "A3", value: 30 }, { ref: "A4", value: 40 },
    { ref: "A5", value: 50 },
    { ref: "B1", value: "甲" }, { ref: "B2", value: "乙" },
    { ref: "B4", value: "丁" },
    // E 列：行 2 手工隐藏的错误格，行 4 筛选隐藏的数值格。
    { ref: "E1", value: 5 },
    { ref: "E2", value: 0, formula: "1/0" },
    { ref: "E3", value: 7 },
    { ref: "E4", value: 100 },
    { ref: "E5", value: 9 },
  ],
};

function run(
  formulas: Record<string, string>,
  opts: {
    sheet?: SheetInput;
    extraSheets?: SheetInput[];
    definedNames?: DefinedNameInput[];
    tables?: TableInput[];
  } = {},
) {
  const sheet = opts.sheet ?? base;
  const cells = Object.entries(formulas).map(([ref, formula]) => ({
    ref, value: 0, formula,
  }));
  const r = evaluateWorkbook(
    [{ ...sheet, cells: [...sheet.cells, ...cells] },
      ...(opts.extraSheets ?? [])],
    opts.definedNames ?? [],
    opts.tables ?? [],
  );
  const cell = (ref: string, sheetName = sheet.name) =>
    r.sheets.find((s) => s.name === sheetName)?.cells
      .find((c) => c.ref === ref);
  return { r, cell };
}

describe("batch407 隐藏行/筛选元数据", () => {
  test("SUBTOTAL 9 照计手工隐藏、忽略筛选；109 两者都忽略", () => {
    const { r, cell } = run({
      J1: "SUM(A1:A5)",
      J2: "SUBTOTAL(9,A1:A5)",
      J3: "SUBTOTAL(109,A1:A5)",
    });
    expect(r.errors.filter((e) => e.ref.startsWith("J"))).toEqual([]);
    expect(cell("J1")?.value).toBe(150);
    expect(cell("J2")?.value).toBe(110);
    expect(cell("J3")?.value).toBe(90);
  });

  test("AGGREGATE 偶数 options 照计隐藏行、奇数忽略", () => {
    const { cell } = run({
      J1: "AGGREGATE(9,4,A1:A5)",
      J2: "AGGREGATE(9,0,A1:A5)",
      J3: "AGGREGATE(9,5,A1:A5)",
      J4: "AGGREGATE(9,1,A1:A5)",
      J5: "AGGREGATE(9,6,A1:A5)",
      J6: "AGGREGATE(9,7,A1:A5)",
    });
    expect(cell("J1")?.value).toBe(150);
    expect(cell("J2")?.value).toBe(150);
    expect(cell("J3")?.value).toBe(90);
    expect(cell("J4")?.value).toBe(90);
    expect(cell("J5")?.value).toBe(150);
    expect(cell("J6")?.value).toBe(90);
  });

  test("COUNT/COUNTA/AVERAGE/MAX/MIN 的隐藏口径", () => {
    const { cell } = run({
      J1: "SUBTOTAL(2,A1:A5)", J2: "SUBTOTAL(102,A1:A5)",
      J3: "SUBTOTAL(3,B1:B5)", J4: "SUBTOTAL(103,B1:B5)",
      J5: "SUBTOTAL(1,A1:A5)", J6: "SUBTOTAL(101,A1:A5)",
      J7: "SUBTOTAL(104,A1:A5)", J8: "SUBTOTAL(105,A1:A5)",
    });
    expect(cell("J1")?.value).toBe(4);
    expect(cell("J2")?.value).toBe(3);
    expect(cell("J3")?.value).toBe(2);
    expect(cell("J4")?.value).toBe(1);
    expect(cell("J5")?.value).toBe(27.5);
    expect(cell("J6")?.value).toBe(30);
    expect(cell("J7")?.value).toBe(50);
    expect(cell("J8")?.value).toBe(10);
  });

  test("被忽略行错误不污染；照计行错误照常冒泡", () => {
    const { cell } = run({
      J1: "SUBTOTAL(9,E1:E5)",
      J2: "SUBTOTAL(109,E1:E5)",
      J3: "AGGREGATE(9,6,E1:E5)",
      J4: "AGGREGATE(9,7,E1:E5)",
      J5: "AGGREGATE(9,5,E1:E5)",
    });
    // 行 2 手工隐藏的错误格在 9 号口径下照计、冒泡。
    expect(cell("J1")?.error).toBe("#DIV/0!");
    expect(cell("J2")?.value).toBe(21);
    // options 6 忽略错误但照计隐藏/筛选行：5+7+100+9。
    expect(cell("J3")?.value).toBe(121);
    expect(cell("J4")?.value).toBe(21);
    expect(cell("J5")?.value).toBe(21);
  });

  test("跨表、定义名与联合引用按目标表行可见性", () => {
    const other: SheetInput = {
      name: "二表",
      hiddenRows: [1],
      filteredRows: [3],
      cells: [
        { ref: "A1", value: 1 }, { ref: "A2", value: 2 },
        { ref: "A3", value: 4 },
      ],
    };
    const { cell } = run(
      {
        J1: "SUBTOTAL(9,二表!A1:A3)",
        J2: "SUBTOTAL(109,二表!A1:A3)",
        J3: "SUBTOTAL(109,金额)",
        J4: "SUBTOTAL(109,(A1:A3,A5))",
      },
      {
        extraSheets: [other],
        definedNames: [{ name: "金额", formula: "表!A1:A5" }],
      },
    );
    expect(cell("J1")?.value).toBe(3);
    expect(cell("J2")?.value).toBe(2);
    expect(cell("J3")?.value).toBe(90);
    expect(cell("J4")?.value).toBe(90);
  });

  test("结构化引用汇总行按筛选口径算数据区", () => {
    const sheet: SheetInput = {
      name: "销售",
      hiddenRows: [3],
      filteredRows: [4],
      cells: [
        { ref: "A1", value: "地区" }, { ref: "B1", value: "金额" },
        { ref: "A2", value: "东" }, { ref: "B2", value: 100 },
        { ref: "A3", value: "西" }, { ref: "B3", value: 200 },
        { ref: "A4", value: "南" }, { ref: "B4", value: 400 },
        { ref: "A5", value: "总计" },
        { ref: "B5", value: 0, formula: "SUBTOTAL(109,[金额])" },
        { ref: "C5", value: 0, formula: "SUBTOTAL(9,订单[金额])" },
      ],
    };
    const { r, cell } = run({}, {
      sheet,
      tables: [{
        name: "订单", sheet: "销售", ref: "A1:B5", totalsRow: true,
      }],
    });
    expect(r.errors).toEqual([]);
    expect(cell("B5")?.value).toBe(100);
    expect(cell("C5")?.value).toBe(300);
  });

  test("整列引用认隐藏行；直接标量与表达式照计", () => {
    const { cell } = run({
      J1: "SUBTOTAL(109,A:A)",
      J2: "SUBTOTAL(109,A1:A5,1000)",
      J3: "SUBTOTAL(109,A1:A5,A2+0)",
      J4: "AGGREGATE(14,5,A1:A5,1)",
      J5: "AGGREGATE(14,4,A1:A5,1)",
    });
    expect(cell("J1")?.value).toBe(90);
    expect(cell("J2")?.value).toBe(1090);
    expect(cell("J3")?.value).toBe(110);
    expect(cell("J4")?.value).toBe(50);
    expect(cell("J5")?.value).toBe(50);
  });

  test("全部行被忽略时的无数值口径", () => {
    const sheet: SheetInput = {
      name: "表",
      hiddenRows: [1, 3],
      filteredRows: [2],
      cells: [
        { ref: "A1", value: 10 }, { ref: "A2", value: 20 },
        { ref: "A3", value: 30 },
      ],
    };
    const { cell } = run({
      J1: "SUBTOTAL(109,A1:A3)",
      J2: "SUBTOTAL(101,A1:A3)",
      J3: "SUBTOTAL(102,A1:A3)",
      J4: "AGGREGATE(12,5,A1:A3)",
      J5: "SUBTOTAL(9,A1:A3)",
    }, { sheet });
    expect(cell("J1")?.value).toBe(0);
    expect(cell("J2")?.error).toBe("#DIV/0!");
    expect(cell("J3")?.value).toBe(0);
    expect(cell("J4")?.error).toBe("#NUM!");
    // 9 号只忽略筛选行 2，手工隐藏行 1/3 照计。
    expect(cell("J5")?.value).toBe(40);
  });

  test("行号校验、重复去重与两清单重叠按筛选口径", () => {
    for (const bad of [[0], [-1], [1.5], [1048577]]) {
      expect(() => evaluateWorkbook([{
        name: "表", cells: [], hiddenRows: bad,
      }])).toThrow(/行号不合法/);
      expect(() => evaluateWorkbook([{
        name: "表", cells: [], filteredRows: bad,
      }])).toThrow(/行号不合法/);
    }
    const sheet: SheetInput = {
      name: "表",
      hiddenRows: [2, 2],
      filteredRows: [2],
      cells: [
        { ref: "A1", value: 10 }, { ref: "A2", value: 20 },
        { ref: "A3", value: 30 },
        { ref: "J1", value: 0, formula: "SUBTOTAL(9,A1:A3)" },
      ],
    };
    const r = evaluateWorkbook([sheet]);
    expect(r.sheets[0]?.cells.find((c) => c.ref === "J1")?.value).toBe(40);
  });

  test("xlsx row hidden + autoFilter 接线", () => {
    const workbook = `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/><sheet name="T" sheetId="2" r:id="rId2"/></sheets></workbook>`;
    const rels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`;
    // S 表：autoFilter 已应用筛选，行 3 隐藏在筛选区内按
    // 筛选计；行 7 隐藏在区外按手工计。
    const sheet1 = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`
      + `<row r="1"><c r="A1" t="inlineStr"><is><t>金额</t></is></c></row>`
      + `<row r="2"><c r="A2"><v>10</v></c></row>`
      + `<row r="3" hidden="1"><c r="A3"><v>20</v></c></row>`
      + `<row r="4"><c r="A4"><v>30</v></c></row>`
      + `<row r="5"><c r="A5"><f>SUBTOTAL(9,A2:A4)</f><v>0</v></c><c r="B5"><f>AGGREGATE(9,4,A2:A4)</f><v>0</v></c></row>`
      + `<row r="7" hidden="true"><c r="A7"><v>100</v></c></row>`
      + `<row r="8"><c r="A8"><f>SUBTOTAL(9,A7:A7)</f><v>0</v></c><c r="B8"><f>SUBTOTAL(109,A7:A7)</f><v>0</v></c></row>`
      + `</sheetData><autoFilter ref="A1:A4"><filterColumn colId="0"><filters><filter val="10"/></filters></filterColumn></autoFilter></worksheet>`;
    // T 表：autoFilter 只有筛选按钮（无 filterColumn），
    // 行 3 隐藏按手工计，SUBTOTAL(9) 照计。
    const sheet2 = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`
      + `<row r="1"><c r="A1" t="inlineStr"><is><t>金额</t></is></c></row>`
      + `<row r="2"><c r="A2"><v>10</v></c></row>`
      + `<row r="3" hidden="1"><c r="A3"><v>20</v></c></row>`
      + `<row r="4"><c r="A4"><v>30</v></c></row>`
      + `<row r="5"><c r="A5"><f>SUBTOTAL(9,A2:A4)</f><v>0</v></c><c r="B5"><f>SUBTOTAL(109,A2:A4)</f><v>0</v></c></row>`
      + `</sheetData><autoFilter ref="A1:A4"/></worksheet>`;
    const buf = createZip([
      { name: "xl/workbook.xml", data: workbook },
      { name: "xl/_rels/workbook.xml.rels", data: rels },
      { name: "xl/worksheets/sheet1.xml", data: sheet1 },
      { name: "xl/worksheets/sheet2.xml", data: sheet2 },
    ]);
    const x = evaluateXlsxBuffer(buf);
    const val = (sheet: string, ref: string) =>
      x.sheets.find((s) => s.name === sheet)?.cells
        .find((c) => c.ref === ref)?.value;
    expect(x.errors).toEqual([]);
    // 第 409 批起按筛选条件重算：filters 只留 10，行 4 的
    // 30 虽没写 hidden 也被筛掉，SUBTOTAL(9) 只剩 10。
    expect(val("S", "A5")).toBe(10);
    expect(val("S", "B5")).toBe(60);
    expect(val("S", "A8")).toBe(100);
    expect(val("S", "B8")).toBe(0);
    expect(val("T", "A5")).toBe(60);
    expect(val("T", "B5")).toBe(40);
  });
});
