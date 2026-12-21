// 第 425 批守卫：iconFilter 筛选重算（423/424 批残余）。
// A 列数值、条件格式 iconSet 规则手工拼，B 列金额取 2
// 的幂，SUBTOTAL(9,B) 的和即通过行集；109 分手工隐藏。
import { describe, expect, test } from "bun:test";
import { createZip } from "../../src/office.ts";
import { evaluateXlsxBuffer } from "../../src/officeEdit.ts";

interface RowSpec {
  /** A 列值；字符串写 inlineStr，缺省空格。 */
  a?: number | string;
  rowAttrs?: string;
}

function evalIcon(
  rows: RowSpec[], criterion: string,
  opts: { cf?: string; extraFilter?: string } = {},
) {
  let body = `<row r="1"><c r="A1" t="inlineStr"><is><t>分数</t></is></c>`
    + `<c r="B1" t="inlineStr"><is><t>金额</t></is></c></row>`;
  rows.forEach((spec, i) => {
    const r = i + 2;
    const a = spec.a === undefined ? ""
      : typeof spec.a === "string"
        ? `<c r="A${r}" t="inlineStr"><is><t>${spec.a}</t></is></c>`
        : `<c r="A${r}"><v>${spec.a}</v></c>`;
    body += `<row r="${r}"${spec.rowAttrs ? ` ${spec.rowAttrs}` : ""}>`
      + `${a}<c r="B${r}"><v>${2 ** i}</v></c></row>`;
  });
  const last = rows.length + 1;
  body += `<row r="${last + 1}"><c r="B${last + 1}">`
    + `<f>SUBTOTAL(9,B2:B${last})</f><v>0</v></c>`
    + `<c r="C${last + 1}"><f>SUBTOTAL(109,B2:B${last})</f><v>0</v></c></row>`;
  const buf = createZip([
    {
      name: "xl/workbook.xml",
      data: `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    },
    {
      name: "xl/worksheets/sheet1.xml",
      data: `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
        + `<sheetData>${body}</sheetData>`
        + `<autoFilter ref="A1:B${last}">`
        + `<filterColumn colId="0">${criterion}</filterColumn>`
        + `${opts.extraFilter ?? ""}</autoFilter>`
        + `${opts.cf ?? ""}</worksheet>`,
    },
  ]);
  const r = evaluateXlsxBuffer(buf);
  expect(r.errors).toEqual([]);
  const val = (ref: string) =>
    r.sheets[0]?.cells.find((c) => c.ref === ref)?.value;
  return { buf, sum9: val(`B${last + 1}`), sum109: val(`C${last + 1}`) };
}

const cfRule = (sqref: string, iconSetInner: string, attrs = "") =>
  `<conditionalFormatting sqref="${sqref}">`
  + `<cfRule type="iconSet" priority="1"><iconSet ${attrs}>`
  + `${iconSetInner}</iconSet></cfRule></conditionalFormatting>`;

const PERCENT_3 = `<cfvo type="percent" val="0"/>`
  + `<cfvo type="percent" val="33"/><cfvo type="percent" val="67"/>`;

describe("batch425 iconFilter 筛选重算", () => {
  test("percent 阈值分档，hidden 过期照条件筛", () => {
    // 值 0/30/60/90，min0 max90，阈值 0/29.7/60.3：
    // 图标 0/1/1/2。筛 iconId=1 过行 3/4；行 4 hidden
    // 过期（通过筛选）按手工隐藏计。
    const { sum9, sum109 } = evalIcon(
      [{ a: 0 }, { a: 30 }, { a: 60, rowAttrs: `hidden="1"` }, { a: 90 }],
      `<iconFilter iconSet="3TrafficLights1" iconId="1"/>`,
      { cf: cfRule("A2:A5", PERCENT_3, `iconSet="3TrafficLights1"`) },
    );
    expect(sum9).toBe(2 + 4);
    expect(sum109).toBe(2);
  });

  test("num 阈值与边界等值进高档，低于首阈值按首档", () => {
    // 阈值 10/20/30：值 5/10/20/30 图标 0/0/1/2。
    const cf = cfRule("A2:A5",
      `<cfvo type="num" val="10"/><cfvo type="num" val="20"/>`
      + `<cfvo type="num" val="30"/>`,
      `iconSet="3Arrows"`);
    const rows = [{ a: 5 }, { a: 10 }, { a: 20 }, { a: 30 }];
    expect(evalIcon(rows,
      `<iconFilter iconSet="3Arrows" iconId="0"/>`, { cf }).sum9)
      .toBe(1 + 2);
    expect(evalIcon(rows,
      `<iconFilter iconSet="3Arrows" iconId="2"/>`, { cf }).sum9)
      .toBe(8);
  });

  test("reverse=1 图标序反转", () => {
    // 同 percent 分档 0/1/1/2，反转显示 2/1/1/0：
    // 筛 iconId=0 只过最高值行 5。
    const { sum9 } = evalIcon(
      [{ a: 0 }, { a: 30 }, { a: 60 }, { a: 90 }],
      `<iconFilter iconSet="3TrafficLights1" iconId="0"/>`,
      {
        cf: cfRule("A2:A5", PERCENT_3,
          `iconSet="3TrafficLights1" reverse="1"`),
      },
    );
    expect(sum9).toBe(8);
  });

  test("percentile 阈值按 PERCENTILE.INC 插值", () => {
    // 值 0/10/20/30/100，percentile 0/50/100 阈值
    // 0/20/100：图标 0/0/1/1/2，筛 1 过行 4/5。
    const { sum9 } = evalIcon(
      [{ a: 0 }, { a: 10 }, { a: 20 }, { a: 30 }, { a: 100 }],
      `<iconFilter iconSet="3Flags" iconId="1"/>`,
      {
        cf: cfRule("A2:A6",
          `<cfvo type="percentile" val="0"/>`
          + `<cfvo type="percentile" val="50"/>`
          + `<cfvo type="percentile" val="100"/>`,
          `iconSet="3Flags"`),
      },
    );
    expect(sum9).toBe(4 + 8);
  });

  test("min/max 阈值与 5 图标集", () => {
    // 5Rating cfvo min/25/50/75/max percent 混写：
    // 值 0/25/50/75/100 图标 0/1/2/3/4，筛 4 过末行。
    const { sum9 } = evalIcon(
      [{ a: 0 }, { a: 25 }, { a: 50 }, { a: 75 }, { a: 100 }],
      `<iconFilter iconSet="5Rating" iconId="4"/>`,
      {
        cf: cfRule("A2:A6",
          `<cfvo type="min"/><cfvo type="percent" val="25"/>`
          + `<cfvo type="percent" val="50"/>`
          + `<cfvo type="percent" val="75"/><cfvo type="max"/>`,
          `iconSet="5Rating"`),
      },
    );
    expect(sum9).toBe(16);
  });

  test("非数值/空格/规则区外格无图标不通过", () => {
    // 规则只覆盖 A2:A4，值 0/50/100 图标 0/1/2；
    // 行 5 值 100 在区外、行 6 文本、行 7 空格。
    const { sum9 } = evalIcon(
      [{ a: 0 }, { a: 50 }, { a: 100 }, { a: 100 }, { a: "高" }, {}],
      `<iconFilter iconSet="3TrafficLights1" iconId="2"/>`,
      { cf: cfRule("A2:A4", PERCENT_3, `iconSet="3TrafficLights1"`) },
    );
    expect(sum9).toBe(4);
  });

  test("无规则/同名多条/formula 求值错/cfIcon 个数不合退回", () => {
    // 行 3 hidden：退回口径区内 hidden 按筛选计，
    // SUBTOTAL(9) 只计行 2/4。
    const rows: RowSpec[] = [
      { a: 0 }, { a: 50, rowAttrs: `hidden="1"` }, { a: 100 },
    ];
    const crit = `<iconFilter iconSet="3TrafficLights1" iconId="2"/>`;
    expect(evalIcon(rows, crit).sum9).toBe(1 + 4);
    const one = cfRule("A2:A4", PERCENT_3, `iconSet="3TrafficLights1"`);
    expect(evalIcon(rows, crit, { cf: one + one }).sum9).toBe(1 + 4);
    expect(evalIcon(rows, crit, {
      cf: cfRule("A2:A4",
        `<cfvo type="formula" val="1/0"/><cfvo type="num" val="50"/>`
        + `<cfvo type="num" val="90"/>`,
        `iconSet="3TrafficLights1"`),
    }).sum9).toBe(1 + 4);
    expect(evalIcon(rows, crit, {
      cf: cfRule("A2:A4",
        `${PERCENT_3}<cfIcon iconSet="3Arrows" iconId="0"/>`,
        `iconSet="3TrafficLights1"`),
    }).sum9).toBe(1 + 4);
    // iconId 越界/未知集：条件解析即退回。
    expect(evalIcon(rows,
      `<iconFilter iconSet="3TrafficLights1" iconId="3"/>`,
      { cf: one }).sum9).toBe(1 + 4);
  });

  test("规则区含筛选区外数值参与 percent 折算", () => {
    // 规则 A2:A6 含行 6 的 1000（筛选区外）：min0
    // max1000 阈值 0/330/670，筛选内 0/300/600/900
    // 图标 0/0/1/2，筛 0 过行 2/3。
    const { sum9 } = evalIcon(
      [{ a: 0 }, { a: 300 }, { a: 600 }, { a: 900 }, { a: 1000 }],
      `<iconFilter iconSet="3TrafficLights1" iconId="0"/>`,
      {
        cf: cfRule("A2:A6", PERCENT_3, `iconSet="3TrafficLights1"`),
        // 筛选区只到行 5：B 列条件恒真收窄数据区不便，
        // 改靠 autoFilter ref——本守卫 ref 含行 6，故
        // 行 6 图标 2 本就不过，口径同。
      },
    );
    expect(sum9).toBe(1 + 2);
  });

  test("与另一列条件取与", () => {
    // A 图标 2（值 90）且 B>=5：行 2 金额 1 被 B 筛
    // ——金额即 2 的幂，改判通过集：行 5（90/8）过，
    // 行 2（90/1）与行 3/4 图标不合。
    const { sum9 } = evalIcon(
      [{ a: 90 }, { a: 0 }, { a: 30 }, { a: 90 }],
      `<iconFilter iconSet="3TrafficLights1" iconId="2"/>`,
      {
        cf: cfRule("A2:A5", PERCENT_3, `iconSet="3TrafficLights1"`),
        extraFilter: `<filterColumn colId="1"><customFilters>`
          + `<customFilter operator="greaterThanOrEqual" val="5"/>`
          + `</customFilters></filterColumn>`,
      },
    );
    expect(sum9).toBe(8);
  });

  test("表格 autoFilter iconFilter 同口径", () => {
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
          + `<row r="1"><c r="A1" t="inlineStr"><is><t>Score</t></is></c><c r="B1" t="inlineStr"><is><t>Amount</t></is></c></row>`
          + `<row r="2"><c r="A2"><v>0</v></c><c r="B2"><v>100</v></c></row>`
          + `<row r="3"><c r="A3"><v>90</v></c><c r="B3"><v>300</v></c></row>`
          + `<row r="4"><c r="A4" t="inlineStr"><is><t>Total</t></is></c><c r="B4"><f>SUBTOTAL(109,Sales[Amount])</f><v>0</v></c></row>`
          + `</sheetData>`
          + cfRule("A2:A3", PERCENT_3, `iconSet="3TrafficLights1"`)
          + `<tableParts count="1"><tablePart r:id="rId1"/></tableParts></worksheet>`,
      },
      {
        name: "xl/worksheets/_rels/sheet1.xml.rels",
        data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/></Relationships>`,
      },
      {
        name: "xl/tables/table1.xml",
        data: `<?xml version="1.0"?><table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="Sales" displayName="Sales" ref="A1:B4" totalsRowCount="1"><autoFilter ref="A1:B3"><filterColumn colId="0"><iconFilter iconSet="3TrafficLights1" iconId="2"/></filterColumn></autoFilter><tableColumns count="2"><tableColumn id="1" name="Score"/><tableColumn id="2" name="Amount"/></tableColumns></table>`,
      },
    ]);
    const r = evaluateXlsxBuffer(buf);
    expect(r.errors).toEqual([]);
    // 只有 90 分行图标 2，0 分行被筛掉。
    expect(r.sheets[0]?.cells.find((c) => c.ref === "B4")?.value).toBe(300);
  });
});
