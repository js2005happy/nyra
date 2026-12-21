// 第 431 批守卫：iconFilter formula 阈值与自定义
// cfIcon（425/430 批残余）。A 列数值、条件格式 iconSet
// 规则手工拼，B 列金额取 2 的幂，SUBTOTAL(9,B) 的和
// 即通过行集；109 分手工隐藏。
import { describe, expect, test } from "bun:test";
import { createZip } from "../../src/office.ts";
import { evaluateXlsxBuffer } from "../../src/officeEdit.ts";

interface RowSpec {
  a?: number | string;
  rowAttrs?: string;
}

function evalIcon(
  rows: RowSpec[], criterion: string,
  opts: { cf?: string; extraFilter?: string; extraData?: string } = {},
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
  body += opts.extraData ?? "";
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
  return { sum9: val(`B${last + 1}`), sum109: val(`C${last + 1}`) };
}

const cfRule = (sqref: string, iconSetInner: string, attrs = "") =>
  `<conditionalFormatting sqref="${sqref}">`
  + `<cfRule type="iconSet" priority="1"><iconSet ${attrs}>`
  + `${iconSetInner}</iconSet></cfRule></conditionalFormatting>`;

const PERCENT_3 = `<cfvo type="percent" val="0"/>`
  + `<cfvo type="percent" val="33"/><cfvo type="percent" val="67"/>`;

const x14Rule = (sqref: string, iconSetInner: string) =>
  `<extLst><ext uri="{78C0D931-6437-407d-A8EE-F0AAD7539E65}"`
  + ` xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main">`
  + `<x14:conditionalFormattings>`
  + `<x14:conditionalFormatting`
  + ` xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main">`
  + `<x14:cfRule type="iconSet" priority="1">`
  + `<x14:iconSet iconSet="3TrafficLights1">${iconSetInner}</x14:iconSet>`
  + `</x14:cfRule><xm:sqref>${sqref}</xm:sqref>`
  + `</x14:conditionalFormatting></x14:conditionalFormattings>`
  + `</ext></extLst>`;

const X14_PERCENT_3 = `<x14:cfvo type="percent" val="0"/>`
  + `<x14:cfvo type="percent" val="33"/>`
  + `<x14:cfvo type="percent" val="67"/>`;

describe("batch431 iconFilter formula 阈值与自定义 cfIcon", () => {
  test("cfIcon 逐档映射显示图标，筛选按显示图标比对", () => {
    // 值 0/50/100 档 0/1/2，cfIcon 倒序 3Arrows
    // 2/1/0：筛 3Arrows 0 过 100 行，筛 2 过 0 行。
    const cf = cfRule("A2:A4",
      `${PERCENT_3}<cfIcon iconSet="3Arrows" iconId="2"/>`
      + `<cfIcon iconSet="3Arrows" iconId="1"/>`
      + `<cfIcon iconSet="3Arrows" iconId="0"/>`,
      `iconSet="3TrafficLights1"`);
    const rows = [{ a: 0 }, { a: 50 }, { a: 100 }];
    expect(evalIcon(rows,
      `<iconFilter iconSet="3Arrows" iconId="0"/>`, { cf }).sum9).toBe(4);
    expect(evalIcon(rows,
      `<iconFilter iconSet="3Arrows" iconId="2"/>`, { cf }).sum9).toBe(1);
  });

  test("cfIcon 跨集混搭，基础集图标未显示时退回", () => {
    const cf = cfRule("A2:A4",
      `${PERCENT_3}<cfIcon iconSet="3Symbols" iconId="0"/>`
      + `<cfIcon iconSet="3Flags" iconId="1"/>`
      + `<cfIcon iconSet="3Stars" iconId="2"/>`,
      `iconSet="3TrafficLights1"`);
    const rows = [{ a: 0 }, { a: 50 }, { a: 100 }];
    expect(evalIcon(rows,
      `<iconFilter iconSet="3Flags" iconId="1"/>`, { cf }).sum9).toBe(2);
    // 3TrafficLights1 图标根本没显示：无匹配规则，
    // 退回 hidden 口径（无 hidden 行，全计）。
    expect(evalIcon(rows,
      `<iconFilter iconSet="3TrafficLights1" iconId="1"/>`,
      { cf }).sum9).toBe(1 + 2 + 4);
  });

  test("reverse 与 cfIcon 同用，档序先反转再查清单", () => {
    // 值 0/50/100 档 0/1/2，reverse 后查清单序
    // 2/1/0，cfIcon 3Arrows 0/1/2：显示 2/1/0。
    const cf = cfRule("A2:A4",
      `${PERCENT_3}<cfIcon iconSet="3Arrows" iconId="0"/>`
      + `<cfIcon iconSet="3Arrows" iconId="1"/>`
      + `<cfIcon iconSet="3Arrows" iconId="2"/>`,
      `iconSet="3TrafficLights1" reverse="1"`);
    expect(evalIcon([{ a: 0 }, { a: 50 }, { a: 100 }],
      `<iconFilter iconSet="3Arrows" iconId="0"/>`, { cf }).sum9).toBe(4);
  });

  test("x14 扩展规则与标准孪生并存，取带 cfIcon 的一条", () => {
    const rows = [{ a: 0 }, { a: 50 }, { a: 100 }];
    const standard = cfRule("A2:A4", PERCENT_3,
      `iconSet="3TrafficLights1"`);
    const ext = x14Rule("A2:A4",
      `${X14_PERCENT_3}<x14:cfIcon iconSet="3Arrows" iconId="0"/>`
      + `<x14:cfIcon iconSet="3Arrows" iconId="1"/>`
      + `<x14:cfIcon iconSet="3Arrows" iconId="2"/>`);
    expect(evalIcon(rows,
      `<iconFilter iconSet="3Arrows" iconId="2"/>`,
      { cf: standard + ext }).sum9).toBe(4);
    // cfIcon 含基础集图标时两条都命中，优先 x14，
    // 结果同为 100 行。
    const ext2 = x14Rule("A2:A4",
      `${X14_PERCENT_3}<x14:cfIcon iconSet="3Arrows" iconId="0"/>`
      + `<x14:cfIcon iconSet="3Arrows" iconId="1"/>`
      + `<x14:cfIcon iconSet="3TrafficLights1" iconId="2"/>`);
    expect(evalIcon(rows,
      `<iconFilter iconSet="3TrafficLights1" iconId="2"/>`,
      { cf: standard + ext2 }).sum9).toBe(4);
  });

  test("formula 阈值认绝对引用格", () => {
    // D2=40，阈值 0/40/90：值 0/50/100 档 0/1/2。
    const cf = cfRule("A2:A4",
      `<cfvo type="num" val="0"/>`
      + `<cfvo type="formula" val="$D$2"/>`
      + `<cfvo type="num" val="90"/>`,
      `iconSet="3TrafficLights1"`);
    const rows = [{ a: 0 }, { a: 50 }, { a: 100 }];
    const extraData = `<row r="2"><c r="D2"><v>40</v></c></row>`;
    expect(evalIcon(rows,
      `<iconFilter iconSet="3TrafficLights1" iconId="1"/>`,
      { cf, extraData }).sum9).toBe(2);
    expect(evalIcon(rows,
      `<iconFilter iconSet="3TrafficLights1" iconId="2"/>`,
      { cf, extraData }).sum9).toBe(4);
  });

  test("formula 阈值认区域函数", () => {
    // AVERAGE(A2:A5)=45，阈值 0/45/80：值
    // 0/30/60/90 档 0/0/1/2。
    const cf = cfRule("A2:A5",
      `<cfvo type="num" val="0"/>`
      + `<cfvo type="formula" val="AVERAGE($A$2:$A$5)"/>`
      + `<cfvo type="num" val="80"/>`,
      `iconSet="3TrafficLights1"`);
    const rows = [{ a: 0 }, { a: 30 }, { a: 60 }, { a: 90 }];
    expect(evalIcon(rows,
      `<iconFilter iconSet="3TrafficLights1" iconId="1"/>`,
      { cf }).sum9).toBe(4);
    expect(evalIcon(rows,
      `<iconFilter iconSet="3TrafficLights1" iconId="0"/>`,
      { cf }).sum9).toBe(1 + 2);
  });

  test("formula 相对引用以 sqref 左上角为锚", () => {
    // 锚 A2，公式 =A3 即锚下一格 =50，阈值
    // 0/50/90：值 0/50/100 档 0/1/2。
    const cf = cfRule("A2:A4",
      `<cfvo type="num" val="0"/>`
      + `<cfvo type="formula" val="=A3"/>`
      + `<cfvo type="num" val="90"/>`,
      `iconSet="3TrafficLights1"`);
    expect(evalIcon([{ a: 0 }, { a: 50 }, { a: 100 }],
      `<iconFilter iconSet="3TrafficLights1" iconId="1"/>`,
      { cf }).sum9).toBe(2);
  });

  test("formula 求值错误或非数值整段退回 hidden 口径", () => {
    // 行 3 hidden：退回口径区内 hidden 按筛选计，
    // SUBTOTAL(9) 只计行 2/4。
    const rows: RowSpec[] = [
      { a: 0 }, { a: 50, rowAttrs: `hidden="1"` }, { a: 100 },
    ];
    const crit = `<iconFilter iconSet="3TrafficLights1" iconId="2"/>`;
    const mk = (formula: string) => cfRule("A2:A4",
      `<cfvo type="num" val="0"/>`
      + `<cfvo type="formula" val="${formula}"/>`
      + `<cfvo type="num" val="90"/>`,
      `iconSet="3TrafficLights1"`);
    expect(evalIcon(rows, crit, { cf: mk("1/0") }).sum9).toBe(1 + 4);
    expect(evalIcon(rows, crit, {
      cf: mk("$D$2"),
      extraData: `<row r="2"><c r="D2" t="inlineStr">`
        + `<is><t>高</t></is></c></row>`,
    }).sum9).toBe(1 + 4);
  });

  test("cfIcon 个数不合/未知集/图标越界整段退回", () => {
    const rows: RowSpec[] = [
      { a: 0 }, { a: 50, rowAttrs: `hidden="1"` }, { a: 100 },
    ];
    const crit = `<iconFilter iconSet="3Arrows" iconId="2"/>`;
    const mk = (icons: string) => cfRule("A2:A4",
      `${PERCENT_3}${icons}`, `iconSet="3TrafficLights1"`);
    // 只有 2 个 cfIcon，档数 3。
    expect(evalIcon(rows, crit, {
      cf: mk(`<cfIcon iconSet="3Arrows" iconId="0"/>`
        + `<cfIcon iconSet="3Arrows" iconId="2"/>`),
    }).sum9).toBe(1 + 4);
    // 未知图标集。
    expect(evalIcon(rows, crit, {
      cf: mk(`<cfIcon iconSet="9Foo" iconId="0"/>`
        + `<cfIcon iconSet="3Arrows" iconId="1"/>`
        + `<cfIcon iconSet="3Arrows" iconId="2"/>`),
    }).sum9).toBe(1 + 4);
    // 3Arrows 只有 0–2，iconId=3 越界。
    expect(evalIcon(rows, crit, {
      cf: mk(`<cfIcon iconSet="3Arrows" iconId="0"/>`
        + `<cfIcon iconSet="3Arrows" iconId="1"/>`
        + `<cfIcon iconSet="3Arrows" iconId="3"/>`),
    }).sum9).toBe(1 + 4);
  });

  test("formula 阈值与另一列条件取与", () => {
    // 阈值 0/40/80，A 值 90/0/30/90 档 2/0/0/2；
    // 图标 2 且 B>=5 只过行 5。
    const cf = cfRule("A2:A5",
      `<cfvo type="num" val="0"/>`
      + `<cfvo type="formula" val="40"/>`
      + `<cfvo type="num" val="80"/>`,
      `iconSet="3TrafficLights1"`);
    expect(evalIcon([{ a: 90 }, { a: 0 }, { a: 30 }, { a: 90 }],
      `<iconFilter iconSet="3TrafficLights1" iconId="2"/>`,
      {
        cf,
        extraFilter: `<filterColumn colId="1"><customFilters>`
          + `<customFilter operator="greaterThanOrEqual" val="5"/>`
          + `</customFilters></filterColumn>`,
      }).sum9).toBe(8);
  });
});
