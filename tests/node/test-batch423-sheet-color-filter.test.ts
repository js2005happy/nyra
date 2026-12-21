// 第 423 批守卫：colorFilter 筛选重算（409/421/422 批
// 残余）。styles.xml 手工拼：fonts 0 默认/1 红 rgb/2 蓝
// indexed 12；fills 0 none/1 gray125/2 黄 solid/3 theme4
// solid/4 图案 bg 绿/5 红 solid/6 theme4+tint0.5 solid；
// cellXfs 0 默认/1 黄填充/2 红字体/3 theme 填充/4 图案
// 填充/5 红填充/6 蓝 indexed 字体/7 tint 填充。dxfs
// 0 黄填充/1 红字体/2 theme4 填充/3 绿填充/4 auto 字体/
// 5 蓝 indexed 字体/6 只有边框无颜色。B 列金额取 2 的
// 幂，SUBTOTAL(9,B) 的和即通过行集。
import { describe, expect, test } from "bun:test";
import { createZip } from "../../src/office.ts";
import { evaluateXlsxBuffer } from "../../src/officeEdit.ts";

const STYLES = `<?xml version="1.0"?>`
  + `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
  + `<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font>`
  + `<font><color rgb="FFFF0000"/></font>`
  + `<font><color indexed="12"/></font></fonts>`
  + `<fills count="7"><fill><patternFill patternType="none"/></fill>`
  + `<fill><patternFill patternType="gray125"/></fill>`
  + `<fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/><bgColor indexed="64"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor theme="4"/></patternFill></fill>`
  + `<fill><patternFill patternType="lightGrid"><fgColor rgb="FF000000"/><bgColor rgb="FF00FF00"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor rgb="FFFF0000"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor theme="4" tint="0.5"/></patternFill></fill></fills>`
  + `<cellXfs count="8">`
  + `<xf fontId="0" fillId="0"/><xf fontId="0" fillId="2"/>`
  + `<xf fontId="1" fillId="0"/><xf fontId="0" fillId="3"/>`
  + `<xf fontId="0" fillId="4"/><xf fontId="0" fillId="5"/>`
  + `<xf fontId="2" fillId="0"/><xf fontId="0" fillId="6"/></cellXfs>`
  + `<dxfs count="7">`
  + `<dxf><fill><patternFill><bgColor rgb="FFFFFF00"/></patternFill></fill></dxf>`
  + `<dxf><font><color rgb="ffff0000"/></font></dxf>`
  + `<dxf><fill><patternFill><bgColor theme="4"/></patternFill></fill></dxf>`
  + `<dxf><fill><patternFill><bgColor rgb="FF00FF00"/></patternFill></fill></dxf>`
  + `<dxf><font><color auto="1"/></font></dxf>`
  + `<dxf><font><color indexed="12"/></font></dxf>`
  + `<dxf><border><left style="thin"/></border></dxf></dxfs>`
  + `</styleSheet>`;

interface RowSpec {
  /** A 格样式索引；缺省不写 s。 */
  s?: number;
  /** row 额外属性（如 hidden/customFormat）。 */
  rowAttrs?: string;
  /** B 列值；缺省 2 的幂。 */
  b?: number;
}

function evalColor(
  rows: RowSpec[], criterion: string,
  opts: { styles?: string | null; cols?: string; extraFilter?: string } = {},
) {
  let body = `<row r="1"><c r="A1" t="inlineStr"><is><t>标记</t></is></c>`
    + `<c r="B1" t="inlineStr"><is><t>金额</t></is></c></row>`;
  rows.forEach((spec, i) => {
    const r = i + 2;
    body += `<row r="${r}"${spec.rowAttrs ? ` ${spec.rowAttrs}` : ""}>`
      + `<c r="A${r}"${spec.s !== undefined ? ` s="${spec.s}"` : ""}><v>${i}</v></c>`
      + `<c r="B${r}"><v>${spec.b ?? 2 ** i}</v></c></row>`;
  });
  const last = rows.length + 1;
  body += `<row r="${last + 1}"><c r="B${last + 1}">`
    + `<f>SUBTOTAL(9,B2:B${last})</f><v>0</v></c>`
    + `<c r="C${last + 1}"><f>SUBTOTAL(109,B2:B${last})</f><v>0</v></c></row>`;
  const parts = [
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
        + (opts.cols ? `<cols>${opts.cols}</cols>` : "")
        + `<sheetData>${body}</sheetData>`
        + `<autoFilter ref="A1:B${last}">`
        + `<filterColumn colId="0">${criterion}</filterColumn>`
        + `${opts.extraFilter ?? ""}</autoFilter></worksheet>`,
    },
  ];
  if (opts.styles !== null) {
    parts.push({ name: "xl/styles.xml", data: opts.styles ?? STYLES });
  }
  const r = evaluateXlsxBuffer(createZip(parts));
  expect(r.errors).toEqual([]);
  const val = (ref: string) =>
    r.sheets[0]?.cells.find((c) => c.ref === ref)?.value;
  return { sum9: val(`B${last + 1}`), sum109: val(`C${last + 1}`) };
}

describe("batch423 colorFilter 筛选重算", () => {
  test("cellColor 缺省按填充色，区内手工隐藏分开", () => {
    // 黄/红/无填充/黄(hidden)：通过行 2/5，行 5 手工隐藏。
    const { sum9, sum109 } = evalColor(
      [{ s: 1 }, { s: 5 }, {}, { s: 1, rowAttrs: `hidden="1"` }],
      `<colorFilter dxfId="0"/>`,
    );
    expect(sum9).toBe(1 + 8);
    expect(sum109).toBe(1);
  });

  test("cellColor=0 按字体色，填充色不算", () => {
    // 红字体/黄填充黑字/默认：只行 2 通过。
    const { sum9 } = evalColor(
      [{ s: 2 }, { s: 1 }, {}],
      `<colorFilter dxfId="1" cellColor="0"/>`,
    );
    expect(sum9).toBe(1);
  });

  test("theme 填充同规格才算，tint 不同不算", () => {
    const { sum9 } = evalColor(
      [{ s: 3 }, { s: 7 }, { s: 5 }],
      `<colorFilter dxfId="2"/>`,
    );
    expect(sum9).toBe(1);
  });

  test("图案填充取 bgColor", () => {
    const { sum9 } = evalColor(
      [{ s: 4 }, { s: 1 }, {}],
      `<colorFilter dxfId="3"/>`,
    );
    expect(sum9).toBe(1);
  });

  test("格 s 优先于行 s（customFormat）优先于列 style", () => {
    // 列 style=红填充(5)。行2 格黄通过；行3 行 s=黄
    // customFormat=1、格无 s 通过；行4 行 s=黄但
    // customFormat=0 不生效、落列红不通过；行5 列红。
    const { sum9 } = evalColor(
      [
        { s: 1 },
        { rowAttrs: `s="1" customFormat="1"` },
        { rowAttrs: `s="1" customFormat="0"` },
        {},
      ],
      `<colorFilter dxfId="0"/>`,
      { cols: `<col min="1" max="1" style="5"/>` },
    );
    expect(sum9).toBe(1 + 2);
  });

  test("dxf 定位不到/无 styles/无 iconSet 规则的 iconFilter 退回 hidden 口径", () => {
    // 行 3 hidden：退回口径下区内 hidden 按筛选计，
    // SUBTOTAL(9) 只计行 2/4。
    const rows: RowSpec[] = [{ s: 1 }, { s: 1, rowAttrs: `hidden="1"` }, { s: 1 }];
    expect(evalColor(rows, `<colorFilter dxfId="99"/>`).sum9).toBe(1 + 4);
    expect(evalColor(rows, `<colorFilter dxfId="6"/>`).sum9).toBe(1 + 4);
    expect(evalColor(rows, `<colorFilter dxfId="0"/>`, { styles: null }).sum9)
      .toBe(1 + 4);
    expect(evalColor(rows, `<iconFilter iconSet="3TrafficLights1" iconId="0"/>`).sum9)
      .toBe(1 + 4);
  });

  test("字体 auto：未设字体色与黄填充黑字都算", () => {
    const { sum9 } = evalColor(
      [{}, { s: 2 }, { s: 1 }],
      `<colorFilter dxfId="4" cellColor="0"/>`,
    );
    expect(sum9).toBe(1 + 4);
  });

  test("与另一列条件取与", () => {
    // A 黄且 B>=5：行2（黄/B=10）过，行3（黄/B=1）被
    // B 筛，行4（红/B=10）被颜色筛。金额在 C 不便，
    // 改用 B 本身求和：只剩 10。
    const { sum9 } = evalColor(
      [{ s: 1, b: 10 }, { s: 1, b: 1 }, { s: 5, b: 10 }],
      `<colorFilter dxfId="0"/>`,
      {
        extraFilter: `<filterColumn colId="1"><customFilters>`
          + `<customFilter operator="greaterThanOrEqual" val="5"/>`
          + `</customFilters></filterColumn>`,
      },
    );
    expect(sum9).toBe(10);
  });

  test("表格 autoFilter colorFilter 同口径", () => {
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
          + `<row r="2"><c r="A2" s="1" t="inlineStr"><is><t>East</t></is></c><c r="B2"><v>100</v></c></row>`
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
        data: `<?xml version="1.0"?><table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="Sales" displayName="Sales" ref="A1:B4" totalsRowCount="1"><autoFilter ref="A1:B3"><filterColumn colId="0"><colorFilter dxfId="0"/></filterColumn></autoFilter><tableColumns count="2"><tableColumn id="1" name="Region"/><tableColumn id="2" name="Amount"/></tableColumns></table>`,
      },
      { name: "xl/styles.xml", data: STYLES },
    ]);
    const r = evaluateXlsxBuffer(buf);
    expect(r.errors).toEqual([]);
    // 只有 East 行 A 格黄填充，West 行被筛掉。
    expect(r.sheets[0]?.cells.find((c) => c.ref === "B4")?.value).toBe(100);
  });

  test("indexed 字体色与 rgb 大小写不敏感", () => {
    // dxf5 indexed 12 对 s=6；dxf1 小写 rgb 对 s=2。
    expect(evalColor(
      [{ s: 6 }, { s: 2 }, {}],
      `<colorFilter dxfId="5" cellColor="0"/>`,
    ).sum9).toBe(1);
    expect(evalColor(
      [{ s: 6 }, { s: 2 }, {}],
      `<colorFilter dxfId="1" cellColor="0"/>`,
    ).sum9).toBe(2);
  });
});
