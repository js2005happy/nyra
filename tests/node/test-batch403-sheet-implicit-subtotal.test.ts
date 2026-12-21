// 第 403 批守卫：表内隐式结构化引用（[@列]/[列] 无表名前缀）
// 与 SUBTOTAL（401 批残余）。覆盖：本行计算列、汇总行
// SUBTOTAL(109,[列])、段与列区间、表外/跨表/重叠表格明示、
// 定义名里的隐式引用、SUBTOTAL 1–11/101–111、嵌套小计
// 忽略、多引用与直接标量、无数值口径、xlsx 接线。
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
    { ref: "C1", value: "数量" }, { ref: "D1", value: "小计" },
    { ref: "A2", value: "华东" }, { ref: "B2", value: 100 }, { ref: "C2", value: 2 },
    { ref: "A3", value: "华北" }, { ref: "B3", value: 200 }, { ref: "C3", value: 3 },
    { ref: "A4", value: "华东" }, { ref: "B4", value: 300 }, { ref: "C4", value: 5 },
    { ref: "A5", value: "合计" },
  ],
};
const salesTable: TableInput = {
  name: "销售表", sheet: "销售", ref: "A1:D5", totalsRow: true,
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

describe("batch403 表内隐式引用与 SUBTOTAL", () => {
  test("[@列] 本行计算列，[[#This Row],[列]] 同口径", () => {
    const r = run({
      D2: "[@金额]*[@数量]",
      D3: "[[#This Row],[金额]]+1",
      D4: "[@区域]",
    });
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "D2")?.value).toBe(200);
    expect(valueOf(r, "D3")?.value).toBe(201);
    expect(valueOf(r, "D4")?.value).toBe("华东");
  });

  test("汇总行 SUBTOTAL(109,[列]) 与 SUM([列])", () => {
    const r = run({
      B5: "SUBTOTAL(109,[金额])",
      C5: "SUM([数量])",
      D5: "[[#Totals],[金额]]",
      D4: "SUM([[#All],[数量]])",
    });
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "B5")?.value).toBe(600);
    expect(valueOf(r, "C5")?.value).toBe(10);
    expect(valueOf(r, "D5")?.value).toBe(600);
    // #All 含汇总行数量 10，数据区 10，合计 20。
    expect(valueOf(r, "D4")?.value).toBe(20);
  });

  test("列区间与尺寸保留：INDEX/SUMIF/VLOOKUP", () => {
    const r = run({
      D2: "SUM([[金额]:[数量]])",
      D3: "INDEX([金额],2)",
      D4: 'SUMIF([区域],"华东",[金额])',
      B5: 'VLOOKUP("华北",[#Data],2,FALSE)',
    });
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "D2")?.value).toBe(610);
    expect(valueOf(r, "D3")?.value).toBe(200);
    expect(valueOf(r, "D4")?.value).toBe(400);
    expect(valueOf(r, "B5")?.value).toBe(200);
  });

  test("表外/跨表 #REF!，重叠表格 #VALUE! 不猜", () => {
    const r = run(
      { E2: "[@金额]", B5: "[@金额]" },
      [{ name: "汇总", cells: [{ ref: "A2", value: 0, formula: "[@金额]" }] }],
    );
    // E2 在表格列外、汇总表不在销售表：不在任何表格内。
    expect(valueOf(r, "E2")?.error).toBe("#REF!");
    expect(valueOf(r, "A2", "汇总")?.error).toBe("#REF!");
    // B5 在汇总行：隐式表名认得到表，但本行不在数据区。
    expect(valueOf(r, "B5")?.error).toBe("#VALUE!");
    // 两张重叠表格都含公式格：明示不猜取哪张。
    const overlap = evaluateWorkbook(
      [{ name: sales.name, cells: [...sales.cells, { ref: "D2", value: 0, formula: "[@金额]" }] }],
      [], [salesTable, { name: "影表", sheet: "销售", ref: "A1:D4" }],
    );
    expect(valueOf(overlap, "D2")?.error).toBe("#VALUE!");
    expect(valueOf(overlap, "D2")?.detail).toContain("重叠");
    // 列不存在附现有列清单，同带表名口径。
    const bad = run({ D2: "[@利润]" });
    expect(valueOf(bad, "D2")?.error).toBe("#REF!");
    expect(valueOf(bad, "D2")?.detail).toContain("现有列");
  });

  test("定义名里的隐式引用按调用格所在表解析", () => {
    const r = evaluateWorkbook(
      [{ name: sales.name, cells: [...sales.cells,
        { ref: "D2", value: 0, formula: "本行金额" },
        { ref: "D3", value: 0, formula: "本行金额" },
        { ref: "E2", value: 0, formula: "本行金额" }] }],
      // [@金额] 后跟 销售!B2 不是外部工作簿形态，不误认。
      [{ name: "本行金额", formula: "[@金额]+销售!B2" }],
      [salesTable],
    );
    expect(valueOf(r, "D2")?.value).toBe(200);
    expect(valueOf(r, "D3")?.value).toBe(300);
    expect(valueOf(r, "E2")?.error).toBe("#REF!");
  });

  test("SUBTOTAL 1–11 各编号口径", () => {
    const r = run({
      E1: "SUBTOTAL(1,B2:B4)", E2: "SUBTOTAL(2,B2:B4)",
      E3: "SUBTOTAL(3,A2:B4)", E4: "SUBTOTAL(4,B2:B4)",
      E5: "SUBTOTAL(5,B2:B4)", E6: "SUBTOTAL(6,C2:C4)",
      E7: "SUBTOTAL(7,B2:B4)", E8: "SUBTOTAL(8,B2:B4)",
      E9: "SUBTOTAL(9,B2:B4)", E10: "SUBTOTAL(10,B2:B4)",
      E11: "SUBTOTAL(11,B2:B4)",
    });
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "E1")?.value).toBe(200);
    expect(valueOf(r, "E2")?.value).toBe(3);
    expect(valueOf(r, "E3")?.value).toBe(6);
    expect(valueOf(r, "E4")?.value).toBe(300);
    expect(valueOf(r, "E5")?.value).toBe(100);
    expect(valueOf(r, "E6")?.value).toBe(30);
    expect(valueOf(r, "E7")?.value).toBe(100);
    expect(valueOf(r, "E8")?.value).toBeCloseTo(Math.sqrt(20000 / 3));
    expect(valueOf(r, "E9")?.value).toBe(600);
    expect(valueOf(r, "E10")?.value).toBe(10000);
    expect(valueOf(r, "E11")?.value).toBeCloseTo(20000 / 3);
  });

  test("101–111 同口径，编号不合/参数不足明示", () => {
    const r = run({
      E1: "SUBTOTAL(109,B2:B4)",
      E2: "SUBTOTAL(101,B2:B4)",
      E3: "SUBTOTAL(109.9,B2:B4)",
      E4: "SUBTOTAL(12,B2:B4)",
      E5: "SUBTOTAL(0,B2:B4)",
      E6: "SUBTOTAL(112,B2:B4)",
      E7: "SUBTOTAL(9)",
    });
    expect(valueOf(r, "E1")?.value).toBe(600);
    expect(valueOf(r, "E2")?.value).toBe(200);
    // function_num 向零截断，同 Excel 计数类参数口径。
    expect(valueOf(r, "E3")?.value).toBe(600);
    expect(valueOf(r, "E4")?.error).toBe("#VALUE!");
    expect(valueOf(r, "E5")?.error).toBe("#VALUE!");
    expect(valueOf(r, "E6")?.error).toBe("#VALUE!");
    expect(valueOf(r, "E7")?.error).toBe("#VALUE!");
  });

  test("嵌套 SUBTOTAL 格忽略且不求值，表达式结果照计", () => {
    const r = run({
      B5: "SUBTOTAL(109,销售表[金额])",
      D2: "SUBTOTAL(9,B2:B3)",
      D3: "SUBTOTAL(9,1/0)",
      D4: "SUBTOTAL(9,B4)+0",
      E1: "SUBTOTAL(9,B2:B5)",
      E2: "SUBTOTAL(9,D2:D4)",
      E3: "SUBTOTAL(2,B2:B5)",
      E4: "SUBTOTAL(3,B2:B5)",
    });
    // B5/D2/D3 是顶层 SUBTOTAL：E1 只算数据 600 不重复计
    // 汇总 600；E2 只算 D4 的表达式结果 300，D3 的错误
    // 不污染；COUNT/COUNTA 同样不计嵌套小计格。
    expect(valueOf(r, "E1")?.value).toBe(600);
    expect(valueOf(r, "E2")?.value).toBe(300);
    expect(valueOf(r, "E3")?.value).toBe(3);
    expect(valueOf(r, "E4")?.value).toBe(3);
    expect(valueOf(r, "D3")?.error).toBe("#DIV/0!");
  });

  test("多引用/联合/定义名/直接标量，文本空格忽略", () => {
    const r = evaluateWorkbook(
      [{ name: sales.name, cells: [...sales.cells,
        { ref: "E1", value: 0, formula: "SUBTOTAL(9,B2:B3,C2:C3)" },
        { ref: "E2", value: 0, formula: "SUBTOTAL(9,(B2:B3,C2:C3))" },
        { ref: "E3", value: 0, formula: "SUBTOTAL(9,金额区)" },
        { ref: "E4", value: 0, formula: 'SUBTOTAL(9,"5",TRUE,B2)' },
        { ref: "E5", value: 0, formula: "SUBTOTAL(9,A2:B4)" },
        { ref: "E6", value: 0, formula: "SUBTOTAL(109,销售表[金额])" }] }],
      [{ name: "金额区", formula: "销售!B2:B4" }],
      [salesTable],
    );
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "E1")?.value).toBe(305);
    expect(valueOf(r, "E2")?.value).toBe(305);
    expect(valueOf(r, "E3")?.value).toBe(600);
    expect(valueOf(r, "E4")?.value).toBe(106);
    expect(valueOf(r, "E5")?.value).toBe(600);
    expect(valueOf(r, "E6")?.value).toBe(600);
  });

  test("无数值口径与 xlsx 汇总行/计算列接线", () => {
    const r = run({
      E1: "SUBTOTAL(1,A2:A4)", E2: "SUBTOTAL(4,A2:A4)",
      E3: "SUBTOTAL(6,A2:A4)", E4: "SUBTOTAL(7,B2)",
      E5: "SUBTOTAL(8,A2:A4)", E6: "SUBTOTAL(9,A2:A4)",
    });
    expect(valueOf(r, "E1")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "E2")?.value).toBe(0);
    expect(valueOf(r, "E3")?.value).toBe(0);
    expect(valueOf(r, "E4")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "E5")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "E6")?.value).toBe(0);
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
          + `<row r="1"><c r="A1" t="inlineStr"><is><t>Region</t></is></c><c r="B1" t="inlineStr"><is><t>Amount</t></is></c><c r="C1" t="inlineStr"><is><t>Double</t></is></c></row>`
          + `<row r="2"><c r="A2" t="inlineStr"><is><t>East</t></is></c><c r="B2"><v>100</v></c><c r="C2"><f>[@Amount]*2</f><v>0</v></c></row>`
          + `<row r="3"><c r="A3" t="inlineStr"><is><t>West</t></is></c><c r="B3"><v>300</v></c><c r="C3"><f>[@Amount]*2</f><v>0</v></c></row>`
          + `<row r="4"><c r="A4" t="inlineStr"><is><t>Total</t></is></c><c r="B4"><f>SUBTOTAL(109,[Amount])</f><v>0</v></c><c r="C4"><f>SUBTOTAL(109,Sales[Double])</f><v>0</v></c></row>`
          + `<row r="5"><c r="A5"><f>SUBTOTAL(9,B2:B4)</f><v>0</v></c></row>`
          + `</sheetData><tableParts count="1"><tablePart r:id="rId1"/></tableParts></worksheet>`,
      },
      {
        name: "xl/worksheets/_rels/sheet1.xml.rels",
        data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/></Relationships>`,
      },
      {
        name: "xl/tables/table1.xml",
        data: `<?xml version="1.0"?><table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="Sales" displayName="Sales" ref="A1:C4" totalsRowCount="1"><tableColumns count="3"><tableColumn id="1" name="Region"/><tableColumn id="2" name="Amount"/><tableColumn id="3" name="Double"/></tableColumns></table>`,
      },
    ]);
    const x = evaluateXlsxBuffer(buf);
    expect(x.errors).toEqual([]);
    expect(valueOf(x, "C2", "Sales")?.value).toBe(200);
    expect(valueOf(x, "C3", "Sales")?.value).toBe(600);
    expect(valueOf(x, "B4", "Sales")?.value).toBe(400);
    expect(valueOf(x, "C4", "Sales")?.value).toBe(800);
    // A5 对 B2:B4 小计：B4 本身是 SUBTOTAL，嵌套忽略。
    expect(valueOf(x, "A5", "Sales")?.value).toBe(400);
  });
});
