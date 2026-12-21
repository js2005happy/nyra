// 第 365 批守卫：电子表格定义名（本地假表 + 手工拼 xlsx）。
// 覆盖：工作簿级常量/区域/表达式、表级优先与限定引用、
// 区域尺寸（INDEX/VLOOKUP/SUMIF）、嵌套名与循环、不存在/
// 外部链接/不合法与重复明示、xlsx workbook.xml 解析接线。
import { describe, expect, test } from "bun:test";
import { createZip } from "../../src/office.ts";
import { evaluateXlsxBuffer } from "../../src/officeEdit.ts";
import {
  evaluateWorkbook,
  type DefinedNameInput,
  type SheetInput,
} from "../../src/sheetCalc.ts";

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

describe("batch365 定义名", () => {
  test("工作簿级常量/单格/表达式，名字不分大小写", () => {
    const r = evaluateWorkbook([{
      name: "表1",
      cells: [
        { ref: "A1", value: 1000 },
        { ref: "B1", value: 0, formula: "A1*TaxRate" },
        { ref: "B2", value: 0, formula: "taxrate+1" },
        { ref: "B3", value: null, formula: "公司名" },
        { ref: "B4", value: 0, formula: "含税价" },
      ],
    }], [
      { name: "TaxRate", formula: "0.08" },
      { name: "公司名", formula: '"示例公司"' },
      { name: "含税价", formula: "=表1!A1*(1+TaxRate)" },
    ]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "B1")?.value).toBe(80);
    expect(valueOf(r, "B2")?.value).toBeCloseTo(1.08);
    expect(valueOf(r, "B3")?.value).toBe("示例公司");
    expect(valueOf(r, "B4")?.value).toBe(1080);
  });

  test("区域定义供聚合与查找，行列尺寸保留", () => {
    const r = evaluateWorkbook([{
      name: "表1",
      cells: [
        ...sales.cells,
        { ref: "D1", value: 0, formula: "SUM(金额)" },
        { ref: "D2", value: 0, formula: "INDEX(数据表,2,2)" },
        { ref: "D3", value: 0, formula: 'VLOOKUP("华北",数据表,2,FALSE)' },
        { ref: "D4", value: 0, formula: 'SUMIF(区域,"华东",金额)' },
        { ref: "D5", value: 0, formula: "COUNT(金额)" },
      ],
    }], [
      { name: "金额", formula: "表1!$B$1:$B$3" },
      { name: "区域", formula: "表1!$A$1:$A$3" },
      { name: "数据表", formula: "表1!$A$1:$B$3" },
    ]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "D1")?.value).toBe(600);
    expect(valueOf(r, "D2")?.value).toBe(200);
    expect(valueOf(r, "D3")?.value).toBe(200);
    expect(valueOf(r, "D4")?.value).toBe(400);
    expect(valueOf(r, "D5")?.value).toBe(3);
  });

  test("表级优先于工作簿级，限定引用跨表取表级", () => {
    const r = evaluateWorkbook([
      {
        name: "表1",
        cells: [
          { ref: "A1", value: 0, formula: "Rate" },
          { ref: "A2", value: 0, formula: "表2!Rate" },
          { ref: "A3", value: 0, formula: "'表 2'!LocalOnly" },
        ],
      },
      { name: "表2", cells: [{ ref: "A1", value: 0, formula: "Rate" }] },
      { name: "表 2", cells: [{ ref: "A1", value: 7 }] },
    ], [
      { name: "Rate", formula: "0.1" },
      { name: "Rate", formula: "0.2", sheet: "表1" },
      { name: "LocalOnly", formula: "'表 2'!A1*2", sheet: "表 2" },
    ]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(0.2);
    expect(valueOf(r, "A2")?.value).toBe(0.1);
    expect(valueOf(r, "A3")?.value).toBe(14);
    expect(valueOf(r, "A1", "表2")?.value).toBe(0.1);
  });

  test("嵌套名与名指名区域", () => {
    const r = evaluateWorkbook([{
      name: "表1",
      cells: [
        ...sales.cells,
        { ref: "D1", value: 0, formula: "SUM(全部金额)" },
        { ref: "D2", value: 0, formula: "双倍税率" },
      ],
    }], [
      { name: "金额", formula: "表1!$B$1:$B$3" },
      { name: "全部金额", formula: "金额" },
      { name: "TaxRate", formula: "0.08" },
      { name: "双倍税率", formula: "TaxRate*2" },
    ]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "D1")?.value).toBe(600);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.16);
  });

  test("名字循环与名↔格循环报 #CYCLE! 不拖垮整表", () => {
    const r = evaluateWorkbook([{
      name: "表1",
      cells: [
        { ref: "A1", value: 0, formula: "甲" },
        { ref: "A2", value: 0, formula: "自指" },
        { ref: "A3", value: 5 },
      ],
    }], [
      { name: "甲", formula: "乙+1" },
      { name: "乙", formula: "甲+1" },
      { name: "自指", formula: "表1!A2" },
    ]);
    expect(valueOf(r, "A1")?.error).toBe("#CYCLE!");
    expect(valueOf(r, "A1")?.detail).toContain("循环");
    expect(valueOf(r, "A2")?.error).toBe("#CYCLE!");
    expect(valueOf(r, "A3")?.value).toBe(5);
  });

  test("不存在的名字 #NAME?，外部链接 #REF! 明示", () => {
    const r = evaluateWorkbook([{
      name: "表1",
      cells: [
        { ref: "A1", value: 0, formula: "不存在的名字+1" },
        { ref: "A2", value: 0, formula: "外部数据" },
        { ref: "A3", value: 0, formula: "SUM(外部区域)" },
      ],
    }], [
      { name: "外部数据", formula: "[预算.xlsx]表1!$A$1" },
      { name: "外部区域", formula: "'[预算.xlsx]表1'!$A$1:$A$3" },
    ]);
    expect(valueOf(r, "A1")?.error).toBe("#NAME?");
    expect(valueOf(r, "A1")?.detail).toContain("定义名不存在");
    expect(valueOf(r, "A2")?.error).toBe("#REF!");
    expect(valueOf(r, "A2")?.detail).toContain("外部");
    expect(valueOf(r, "A3")?.error).toBe("#REF!");
  });

  test("不合法/重复/作用域表不存在明示抛错", () => {
    const base: SheetInput[] = [{ name: "表1", cells: [] }];
    const bad: DefinedNameInput[][] = [
      [{ name: "A1", formula: "1" }],
      [{ name: "TRUE", formula: "1" }],
      [{ name: "R1C1", formula: "1" }],
      [{ name: "Rate", formula: " " }],
      [{ name: "Rate", formula: "1" }, { name: "RATE", formula: "2" }],
      [{ name: "Rate", formula: "1", sheet: "不存在" }],
    ];
    for (const names of bad) {
      expect(() => evaluateWorkbook(base, names)).toThrow();
    }
    // 同名分属工作簿级与表级不算重复。
    expect(() => evaluateWorkbook(base, [
      { name: "Rate", formula: "1" },
      { name: "Rate", formula: "2", sheet: "表1" },
    ])).not.toThrow();
  });

  test("表达式定义标量 INDEX 认 1×1，区域运算定义第 415 批已做", () => {
    const r = evaluateWorkbook([{
      name: "表1",
      cells: [
        { ref: "A1", value: 0, formula: "INDEX(税额,1)" },
        { ref: "A2", value: 0, formula: "INDEX(双倍区,2,1)" },
        { ref: "B1", value: 3 },
        { ref: "B2", value: 4 },
      ],
    }], [
      { name: "税额", formula: "100*0.08" },
      { name: "双倍区", formula: "表1!$B$1:$B$2*2" },
    ]);
    expect(valueOf(r, "A1")?.value).toBe(8);
    // 数组运算结果保留行列尺寸，INDEX 照常选格。
    expect(valueOf(r, "A2")?.value).toBe(8);
  });

  test("xlsx workbook.xml 定义名接线（_xlnm 跳过、表级 localSheetId）", () => {
    const buf = createZip([
      {
        name: "xl/workbook.xml",
        data: `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="销售" sheetId="1" r:id="rId1"/><sheet name="汇总" sheetId="2" r:id="rId2"/></sheets><definedNames><definedName name="金额">销售!$B$2:$B$3</definedName><definedName name="TaxRate">0.08</definedName><definedName name="Rate" localSheetId="1">0.2</definedName><definedName name="_xlnm.Print_Area" localSheetId="0">销售!$A$1:$B$3</definedName></definedNames></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        data: `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="2"><c r="B2"><v>100</v></c></row><row r="3"><c r="B3"><v>300</v></c></row></sheetData></worksheet>`,
      },
      {
        name: "xl/worksheets/sheet2.xml",
        data: `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><f>SUM(金额)*(1+TaxRate)</f><v>0</v></c><c r="A2"><f>Rate</f><v>0</v></c></row></sheetData></worksheet>`,
      },
    ]);
    const r = evaluateXlsxBuffer(buf);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1", "汇总")?.value).toBeCloseTo(432);
    expect(valueOf(r, "A2", "汇总")?.value).toBe(0.2);
  });

  test("无定义名时裸名仍 #NAME?，函数与布尔不受影响", () => {
    const r = evaluateWorkbook([{
      name: "表1",
      cells: [
        { ref: "A1", value: 0, formula: "SUM(1,2)" },
        { ref: "A2", value: null, formula: "TRUE" },
        { ref: "A3", value: 0, formula: "SomeName" },
      ],
    }]);
    expect(valueOf(r, "A1")?.value).toBe(3);
    expect(valueOf(r, "A2")?.value).toBe(true);
    expect(valueOf(r, "A3")?.error).toBe("#NAME?");
  });
});
