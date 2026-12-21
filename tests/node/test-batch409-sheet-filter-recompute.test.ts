// 第 409 批守卫：按筛选条件重算隐藏行（407 批残余）。
// 覆盖：filters 值清单（含 hidden 属性过期与筛选区内手工
// 隐藏分开）、文本/空格/不分大小写、customFilters 与/或与
// 通配、top10 项数并列与百分比 floor、dynamicFilter 平均
// 以上/以下、dateGroupItem 日期分组、不支持条件退回 hidden
// 口径、公式格按求值值判筛选、多列条件与、表格 autoFilter
// 重算。
import { describe, expect, test } from "bun:test";
import { createZip } from "../../src/office.ts";
import { evaluateXlsxBuffer } from "../../src/officeEdit.ts";

function evalSheet(body: string) {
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
      data: `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${body}</worksheet>`,
    },
  ]);
  const r = evaluateXlsxBuffer(buf);
  const val = (ref: string) =>
    r.sheets[0]?.cells.find((c) => c.ref === ref)?.value;
  return { r, val };
}

const numRow = (r: number, v: number, hidden = false) =>
  `<row r="${r}"${hidden ? ` hidden="1"` : ""}><c r="A${r}"><v>${v}</v></c></row>`;
const textRow = (r: number, a: string, b: number) =>
  `<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>${a}</t></is></c><c r="B${r}"><v>${b}</v></c></row>`;
const head = `<row r="1"><c r="A1" t="inlineStr"><is><t>金额</t></is></c></row>`;

describe("batch409 按筛选条件重算隐藏行", () => {
  test("filters 值清单：hidden 过期照条件筛，区内手工隐藏分开", () => {
    // 筛选只留 10：行 2 通过但 hidden=1（手工隐藏），行 3
    // 被筛掉且 hidden=1，行 4 被筛掉但 hidden 属性过期没写。
    const { r, val } = evalSheet(
      `<sheetData>${head}${numRow(2, 10, true)}${numRow(3, 20, true)}${numRow(4, 30)}`
      + `<row r="5"><c r="A5"><f>SUBTOTAL(9,A2:A4)</f><v>0</v></c><c r="B5"><f>SUBTOTAL(109,A2:A4)</f><v>0</v></c><c r="C5"><f>AGGREGATE(9,4,A2:A4)</f><v>0</v></c></row></sheetData>`
      + `<autoFilter ref="A1:A4"><filterColumn colId="0"><filters><filter val="10"/></filters></filterColumn></autoFilter>`,
    );
    expect(r.errors).toEqual([]);
    // 9 号照计手工隐藏行 2、忽略筛选行 3/4。
    expect(val("A5")).toBe(10);
    expect(val("B5")).toBe(0);
    expect(val("C5")).toBe(60);
  });

  test("filters 文本不分大小写与 blank 空格", () => {
    const rows = `<row r="1"><c r="A1" t="inlineStr"><is><t>地区</t></is></c><c r="B1" t="inlineStr"><is><t>金额</t></is></c></row>`
      + textRow(2, "East", 100) + textRow(3, "West", 200)
      + `<row r="4"><c r="B4"><v>400</v></c></row>`
      + textRow(5, "EAST", 800)
      + `<row r="6"><c r="B6"><f>SUBTOTAL(9,B2:B5)</f><v>0</v></c></row>`;
    const { r, val } = evalSheet(
      `<sheetData>${rows}</sheetData>`
      + `<autoFilter ref="A1:B5"><filterColumn colId="0"><filters blank="1"><filter val="east"/></filters></filterColumn></autoFilter>`,
    );
    expect(r.errors).toEqual([]);
    expect(val("B6")).toBe(1300);
  });

  test("customFilters 与/或与通配", () => {
    const andSheet = `<sheetData>${head}${numRow(2, 10)}${numRow(3, 20)}${numRow(4, 30)}${numRow(5, 40)}`
      + `<row r="6"><c r="A6"><f>SUBTOTAL(9,A2:A5)</f><v>0</v></c></row></sheetData>`
      + `<autoFilter ref="A1:A5"><filterColumn colId="0"><customFilters and="1"><customFilter operator="greaterThanOrEqual" val="20"/><customFilter operator="lessThan" val="40"/></customFilters></filterColumn></autoFilter>`;
    const a = evalSheet(andSheet);
    expect(a.r.errors).toEqual([]);
    expect(a.val("A6")).toBe(50);

    const orRows = `<row r="1"><c r="A1" t="inlineStr"><is><t>名</t></is></c><c r="B1" t="inlineStr"><is><t>金额</t></is></c></row>`
      + textRow(2, "Apple", 1) + textRow(3, "Banana", 2)
      + textRow(4, "avocado", 4) + textRow(5, "Cherry", 8)
      + `<row r="6"><c r="B6"><f>SUBTOTAL(9,B2:B5)</f><v>0</v></c></row>`;
    const b = evalSheet(
      `<sheetData>${orRows}</sheetData>`
      + `<autoFilter ref="A1:B5"><filterColumn colId="0"><customFilters><customFilter operator="equal" val="A*"/><customFilter operator="equal" val="Cherry"/></customFilters></filterColumn></autoFilter>`,
    );
    expect(b.r.errors).toEqual([]);
    expect(b.val("B6")).toBe(13);
  });

  test("top10 项数截止值并列全保留", () => {
    const { r, val } = evalSheet(
      `<sheetData>${head}${numRow(2, 50)}${numRow(3, 40)}${numRow(4, 40)}${numRow(5, 30)}`
      + `<row r="6"><c r="A6"><f>SUBTOTAL(9,A2:A5)</f><v>0</v></c></row></sheetData>`
      + `<autoFilter ref="A1:A5"><filterColumn colId="0"><top10 top="1" percent="0" val="2"/></filterColumn></autoFilter>`,
    );
    expect(r.errors).toEqual([]);
    expect(val("A6")).toBe(130);
  });

  test("top10 百分比按 floor 且至少 1", () => {
    // 15 个数值 1..15，top 10% → floor(1.5)=1 只留 15；
    // bottom 20% → 3 留 1+2+3。
    let rows = head;
    for (let i = 1; i <= 15; i++) rows += numRow(i + 1, i);
    rows += `<row r="17"><c r="A17"><f>SUBTOTAL(9,A2:A16)</f><v>0</v></c></row>`;
    const top = evalSheet(
      `<sheetData>${rows}</sheetData>`
      + `<autoFilter ref="A1:A16"><filterColumn colId="0"><top10 top="1" percent="1" val="10"/></filterColumn></autoFilter>`,
    );
    expect(top.r.errors).toEqual([]);
    expect(top.val("A17")).toBe(15);
    const bottom = evalSheet(
      `<sheetData>${rows}</sheetData>`
      + `<autoFilter ref="A1:A16"><filterColumn colId="0"><top10 top="0" percent="1" val="20"/></filterColumn></autoFilter>`,
    );
    expect(bottom.val("A17")).toBe(6);
  });

  test("dynamicFilter 平均以上/以下严格比较", () => {
    const body = (type: string) =>
      `<sheetData>${head}${numRow(2, 10)}${numRow(3, 20)}${numRow(4, 30)}`
      + `<row r="5"><c r="A5"><f>SUBTOTAL(9,A2:A4)</f><v>0</v></c></row></sheetData>`
      + `<autoFilter ref="A1:A4"><filterColumn colId="0"><dynamicFilter type="${type}"/></filterColumn></autoFilter>`;
    // 均值 20：above 只留 30，below 只留 10。
    expect(evalSheet(body("aboveAverage")).val("A5")).toBe(30);
    expect(evalSheet(body("belowAverage")).val("A5")).toBe(10);
  });

  test("dateGroupItem 按年月分组", () => {
    // 45306=2024-01-15，45337=2024-02-15，44941=2023-01-15。
    const { r, val } = evalSheet(
      `<sheetData>${head}${numRow(2, 45306)}${numRow(3, 45337)}${numRow(4, 44941)}`
      + `<row r="5"><c r="A5"><f>SUBTOTAL(2,A2:A4)</f><v>0</v></c></row></sheetData>`
      + `<autoFilter ref="A1:A4"><filterColumn colId="0"><filters><dateGroupItem year="2024" month="1" dateTimeGrouping="month"/></filters></filterColumn></autoFilter>`,
    );
    expect(r.errors).toEqual([]);
    expect(val("A5")).toBe(1);
  });

  test("不支持条件退回 hidden 口径", () => {
    // colorFilter 无 styles.xml、dxf 定位不到，退回 407
    // 口径（区内 hidden 按筛选计；第 423 批起有样式时按
    // 颜色重算）。dynamicFilter today 第 421 批起按求值时钟
    // 重算：10/20/30 是 1900 年序列、都不是今天，全被筛掉。
    const body = (criterion: string) =>
      `<sheetData>${head}${numRow(2, 10)}${numRow(3, 20, true)}${numRow(4, 30)}`
      + `<row r="5"><c r="A5"><f>SUBTOTAL(9,A2:A4)</f><v>0</v></c></row></sheetData>`
      + `<autoFilter ref="A1:A4"><filterColumn colId="0">${criterion}</filterColumn></autoFilter>`;
    expect(evalSheet(body(`<dynamicFilter type="today"/>`)).val("A5")).toBe(0);
    expect(evalSheet(body(`<colorFilter dxfId="0"/>`)).val("A5")).toBe(40);
  });

  test("公式格按求值值判筛选、多列条件取与", () => {
    // A 列公式 =B*2（缓存值故意写错），筛选 A 只留 20；
    // B 列 custom 大于等于 10。行 2：A=20/B=10 通过；
    // 行 3：A=40 被 A 筛掉；行 4：A=20 但 B=10… 改 B4=5
    // 则 A=10 被筛。另加行 5：A 公式 =20（常量）B=3 被
    // B 列条件筛掉，验证多列取与。
    const rows = `<row r="1"><c r="A1" t="inlineStr"><is><t>双倍</t></is></c><c r="B1" t="inlineStr"><is><t>基数</t></is></c></row>`
      + `<row r="2"><c r="A2"><f>B2*2</f><v>999</v></c><c r="B2"><v>10</v></c></row>`
      + `<row r="3"><c r="A3"><f>B3*2</f><v>20</v></c><c r="B3"><v>20</v></c></row>`
      + `<row r="4"><c r="A4"><f>B4*2</f><v>20</v></c><c r="B4"><v>5</v></c></row>`
      + `<row r="5"><c r="A5"><f>20</f><v>0</v></c><c r="B5"><v>3</v></c></row>`
      + `<row r="6"><c r="B6"><f>SUBTOTAL(9,B2:B5)</f><v>0</v></c></row>`;
    const { r, val } = evalSheet(
      `<sheetData>${rows}</sheetData>`
      + `<autoFilter ref="A1:B5">`
      + `<filterColumn colId="0"><filters><filter val="20"/></filters></filterColumn>`
      + `<filterColumn colId="1"><customFilters and="1"><customFilter operator="greaterThanOrEqual" val="10"/></customFilters></filterColumn>`
      + `</autoFilter>`,
    );
    expect(r.errors).toEqual([]);
    expect(val("B6")).toBe(10);
  });

  test("表格 autoFilter 按条件重算", () => {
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
          + `<row r="2"><c r="A2" t="inlineStr"><is><t>East</t></is></c><c r="B2"><v>100</v></c></row>`
          + `<row r="3"><c r="A3" t="inlineStr"><is><t>West</t></is></c><c r="B3"><v>300</v></c></row>`
          + `<row r="4"><c r="A4" t="inlineStr"><is><t>Total</t></is></c><c r="B4"><f>SUBTOTAL(109,Sales[Amount])</f><v>0</v></c></row>`
          + `</sheetData><tableParts count="1"><tablePart r:id="rId1"/></tableParts></worksheet>`,
      },
      {
        name: "xl/worksheets/_rels/sheet1.xml.rels",
        data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/></Relationships>`,
      },
      {
        name: "xl/tables/table1.xml",
        data: `<?xml version="1.0"?><table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="Sales" displayName="Sales" ref="A1:B4" totalsRowCount="1"><autoFilter ref="A1:B3"><filterColumn colId="0"><filters><filter val="East"/></filters></filterColumn></autoFilter><tableColumns count="2"><tableColumn id="1" name="Region"/><tableColumn id="2" name="Amount"/></tableColumns></table>`,
      },
    ]);
    const r = evaluateXlsxBuffer(buf);
    expect(r.errors).toEqual([]);
    // West 行 hidden 属性没写，按条件重算后被筛掉。
    expect(r.sheets[0]?.cells.find((c) => c.ref === "B4")?.value).toBe(100);
  });
});
