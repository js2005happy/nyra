// 第 435 批守卫：电子表格外部链接（假表 + 手工拼 xlsx）。
// [1]表!A1/'[1]表 名'!A1/[簿名.xlsx]表!A1/路径形态、外部
// 三维、外部定义名（簿级/表级/嵌套）、内部定义名指向外部、
// 无缓存 #REF!、INDEX/COUNTIF/联合/交集/隐式交集、外部格
// 只认缓存值、xlsx externalLinks 部件解析接线。
import { describe, expect, test } from "bun:test";
import { createZip } from "../../src/office.ts";
import { evaluateXlsxBuffer } from "../../src/officeEdit.ts";
import {
  evaluateWorkbook,
  type ExternalBookInput,
  type SheetInput,
} from "../../src/sheetCalc.ts";

function valueOf(
  r: ReturnType<typeof evaluateWorkbook>, ref: string, sheetName = "表1",
) {
  return r.sheets.find((s) => s.name === sheetName)?.cells
    .find((c) => c.ref === ref);
}

const book: ExternalBookInput = {
  name: "预算.xlsx",
  sheets: [
    { name: "一", cells: [{ ref: "B1", value: 1 }] },
    {
      name: "数据",
      cells: [
        { ref: "A1", value: 10 }, { ref: "A2", value: 20 },
        { ref: "A3", value: 30 }, { ref: "B1", value: 2 },
        { ref: "B2", value: 3 }, { ref: "B3", value: 4 },
        { ref: "C1", value: 99, formula: "1/0" },
        { ref: "C2", value: "TRUE" },
      ],
    },
    { name: "三", cells: [{ ref: "B1", value: 4 }] },
  ],
  definedNames: [
    { name: "税率", formula: "数据!A1/100" },
    { name: "含税", formula: "数据!A1*(1+税率)" },
    { name: "本地率", formula: "A2/100", sheet: "数据" },
  ],
};

function evalFormulas(
  formulas: string[],
  opts: {
    definedNames?: Parameters<typeof evaluateWorkbook>[1];
    externalBooks?: ExternalBookInput[];
    extraSheets?: SheetInput[];
  } = {},
) {
  return evaluateWorkbook([
    {
      name: "表1",
      cells: [
        { ref: "B1", value: 5 },
        ...formulas.map((f, i) => ({
          ref: `A${i + 1}`, value: 0, formula: f,
        })),
      ],
    },
    ...(opts.extraSheets ?? []),
  ], opts.definedNames ?? [], [], {
    externalBooks: opts.externalBooks ?? [book],
  });
}

describe("batch435 外部链接", () => {
  test("序号形态单格/区域/整列/整行，引号表名", () => {
    const r = evalFormulas([
      "[1]数据!A1",
      "SUM('[1]数据'!A1:A3)",
      "SUM([1]数据!A:A)",
      "SUM([1]数据!1:1)",
      "SUM([1]数据!A1:[1]数据!A2)",
    ]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(10);
    expect(valueOf(r, "A2")?.value).toBe(60);
    expect(valueOf(r, "A3")?.value).toBe(60);
    expect(valueOf(r, "A4")?.value).toBe(111);
    expect(valueOf(r, "A5")?.value).toBe(30);
  });

  test("簿名形态不分大小写、路径前缀认", () => {
    const r = evalFormulas([
      "[预算.xlsx]数据!A2",
      "'[预算.XLSX]数据'!A3",
      "'C:\\资料\\[预算.xlsx]数据'!A1",
    ]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(20);
    expect(valueOf(r, "A2")?.value).toBe(30);
    expect(valueOf(r, "A3")?.value).toBe(10);
  });

  test("外部三维按簿表序，内部三维不混入外部表", () => {
    const r = evalFormulas([
      "SUM('[1]一:三'!B1)",
      "SUM([1]一:三!B1)",
      "SUM('[预算.xlsx]一:三'!B1)",
      "SUM(表1:表2!B1)",
    ], { extraSheets: [{ name: "表2", cells: [{ ref: "B1", value: 7 }] }] });
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(7);
    expect(valueOf(r, "A2")?.value).toBe(7);
    expect(valueOf(r, "A3")?.value).toBe(7);
    // 内部表1 B1=5 + 表2 B1=7，外部表不进内部表序。
    expect(valueOf(r, "A4")?.value).toBe(12);
  });

  test("外部定义名簿级/表级/嵌套，裸表名按本簿解析", () => {
    const r = evalFormulas([
      "[1]!税率",
      "[1]!含税",
      "'[1]数据'!本地率",
      "[预算.xlsx]!税率",
    ]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(0.1);
    expect(valueOf(r, "A2")?.value).toBe(11);
    expect(valueOf(r, "A3")?.value).toBe(0.2);
    expect(valueOf(r, "A4")?.value).toBe(0.1);
  });

  test("内部定义名指向外部区域保留尺寸", () => {
    const r = evalFormulas([
      "外部单格",
      "SUM(外部区域)",
      "INDEX(外部区域,2)",
    ], {
      definedNames: [
        { name: "外部单格", formula: "[1]数据!$A$3" },
        { name: "外部区域", formula: "'[预算.xlsx]数据'!$A$1:$A$3" },
      ],
    });
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(30);
    expect(valueOf(r, "A2")?.value).toBe(60);
    expect(valueOf(r, "A3")?.value).toBe(20);
  });

  test("无缓存/表名对不上 #REF!，外部定义名不存在 #NAME?", () => {
    const r = evalFormulas([
      "[9]数据!A1",
      "[1]不存在!A1",
      "[1]!不存在",
      "[别的.xlsx]数据!A1",
    ]);
    expect(valueOf(r, "A1")?.error).toBe("#REF!");
    expect(valueOf(r, "A1")?.detail).toContain("外部");
    expect(valueOf(r, "A2")?.error).toBe("#REF!");
    expect(valueOf(r, "A3")?.error).toBe("#NAME?");
    expect(valueOf(r, "A4")?.error).toBe("#REF!");
    // 完全不给外部缓存同样 #REF! 明示。
    const bare = evalFormulas(["[1]数据!A1"], { externalBooks: [] });
    expect(valueOf(bare, "A1")?.error).toBe("#REF!");
    expect(valueOf(bare, "A1")?.detail).toContain("外部");
  });

  test("INDEX/VLOOKUP/COUNTIF/联合/交集/隐式交集认外部区域", () => {
    const r = evaluateWorkbook([{
      name: "表1",
      cells: [
        { ref: "B1", value: 5 },
        { ref: "A1", value: 0, formula: "INDEX([1]数据!A1:A3,2)" },
        { ref: "A2", value: 0, formula: "@[1]数据!A1:A3" },
        { ref: "A3", value: 0, formula: "VLOOKUP(20,[1]数据!A1:B3,2,FALSE)" },
        { ref: "A4", value: 0, formula: "COUNTIF([1]数据!A1:A3,\">15\")" },
        { ref: "A5", value: 0, formula: "SUM(([1]数据!A1:A2,B1))" },
        { ref: "A6", value: 0, formula: "SUM([1]数据!A1:B2 [1]数据!A2:B3)" },
      ],
    }], [], [], { externalBooks: [book] });
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(20);
    expect(valueOf(r, "A2")?.value).toBe(20);
    expect(valueOf(r, "A3")?.value).toBe(3);
    expect(valueOf(r, "A4")?.value).toBe(2);
    expect(valueOf(r, "A5")?.value).toBe(35);
    expect(valueOf(r, "A6")?.value).toBe(23);
  });

  test("外部格只认缓存值，SUBTOTAL/ISFORMULA 口径", () => {
    const r = evalFormulas([
      "[1]数据!C1",
      "SUBTOTAL(9,[1]数据!A1:A3)",
      "ISFORMULA([1]数据!C1)",
      "[1]数据!C2",
    ]);
    expect(r.errors).toEqual([]);
    // 缓存值 99，外部公式 1/0 不重算。
    expect(valueOf(r, "A1")?.value).toBe(99);
    expect(valueOf(r, "A2")?.value).toBe(60);
    expect(valueOf(r, "A3")?.value).toBe(false);
    expect(valueOf(r, "A4")?.value).toBe("TRUE");
  });

  test("登记校验：簿名/簿内表名重复、外部定义名作用域不存在抛错", () => {
    expect(() => evalFormulas(["1"], {
      externalBooks: [book, { name: "预算.XLSX", sheets: [] }],
    })).toThrow("外部工作簿名重复");
    expect(() => evalFormulas(["1"], {
      externalBooks: [{
        sheets: [
          { name: "数据", cells: [] },
          { name: "数据", cells: [] },
        ],
      }],
    })).toThrow("表名重复");
    expect(() => evalFormulas(["1"], {
      externalBooks: [{
        sheets: [{ name: "数据", cells: [] }],
        definedNames: [{ name: "率", formula: "1", sheet: "不存在" }],
      }],
    })).toThrow("作用域表不存在");
  });

  test("xlsx externalLinks 部件解析接线（两簿/缓存类型/外部定义名）", () => {
    const buf = createZip([
      {
        name: "xl/workbook.xml",
        data: `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
          + `<externalReferences><externalReference r:id="rId2"/><externalReference r:id="rId3"/></externalReferences>`
          + `<sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
          + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>`
          + `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLink" Target="externalLinks/externalLink1.xml"/>`
          + `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLink" Target="externalLinks/externalLink2.xml"/>`
          + `</Relationships>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        data: `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`
          + `<row r="1"><c r="A1"><f>[1]表1!A1</f><v>0</v></c></row>`
          + `<row r="2"><c r="A2"><f>SUM('[1]表1'!A1:A3)</f><v>0</v></c></row>`
          + `<row r="3"><c r="A3"><f>[预算.xlsx]表1!B1</f><v>0</v></c></row>`
          + `<row r="4"><c r="A4"><f>[1]!税率</f><v>0</v></c></row>`
          + `<row r="5"><c r="A5"><f>[2]汇总!A1</f><v>0</v></c></row>`
          + `<row r="6"><c r="A6"><f>'[1]表1'!本地率</f><v>0</v></c></row>`
          + `</sheetData></worksheet>`,
      },
      {
        name: "xl/externalLinks/externalLink1.xml",
        data: `<?xml version="1.0"?><externalLink xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><externalBook>`
          + `<sheetNames><sheetName val="表1"/><sheetName val="表2"/></sheetNames>`
          + `<definedNames><definedName name="税率" refersTo="表1!A1/100"/>`
          + `<definedName name="本地率" refersTo="表1!A2/100" sheetName="表1"/></definedNames>`
          + `<sheetDataSet>`
          + `<sheetData sheetId="0"><row r="1"><cell r="A1"><v>10</v></cell><cell r="B1" t="str"><v>文本</v></cell></row>`
          + `<row r="2"><cell r="A2"><v>20</v></cell></row>`
          + `<row r="3"><cell r="A3" t="b"><v>1</v></cell></row></sheetData>`
          + `<sheetData sheetId="1"><row r="1"><cell r="A1"><v>7</v></cell></row></sheetData>`
          + `</sheetDataSet></externalBook></externalLink>`,
      },
      {
        name: "xl/externalLinks/_rels/externalLink1.xml.rels",
        data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
          + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalBookPath" Target="file:///C:/资料/%E9%A2%84%E7%AE%97.xlsx" TargetMode="External"/>`
          + `</Relationships>`,
      },
      {
        name: "xl/externalLinks/externalLink2.xml",
        data: `<?xml version="1.0"?><externalLink xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><externalBook>`
          + `<sheetNames><sheetName val="汇总"/></sheetNames>`
          + `<sheetDataSet><sheetData sheetId="0"><row r="1"><cell r="A1"><v>42</v></cell></row></sheetData></sheetDataSet>`
          + `</externalBook></externalLink>`,
      },
    ]);
    const r = evaluateXlsxBuffer(buf);
    expect(r.errors).toEqual([]);
    const v = (ref: string) =>
      r.sheets[0]?.cells.find((c) => c.ref === ref)?.value;
    expect(v("A1")).toBe(10);
    // A3 是布尔缓存 TRUE，SUM 忽略文本口径同内部格。
    expect(v("A2")).toBe(30);
    expect(v("A3")).toBe("文本");
    expect(v("A4")).toBe(0.1);
    expect(v("A5")).toBe(42);
    expect(v("A6")).toBe(0.2);
    // options.externalBooks 给定则覆盖文件解析。
    const over = evaluateXlsxBuffer(buf, {
      externalBooks: [{
        sheets: [{ name: "表1", cells: [{ ref: "A1", value: 1 }] }],
      }],
    });
    expect(over.sheets[0]?.cells.find((c) => c.ref === "A1")?.value).toBe(1);
  });
});
