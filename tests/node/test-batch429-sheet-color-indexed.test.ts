// 第 429 批守卫：colorFilter indexed 色板互认（423/427
// 批残余）。indexed 0–63 按 ECMA 默认色板换算 rgb，与
// rgb/theme 互认；styles.xml 的 colors/indexedColors
// 逐项覆盖默认板（短清单尾部仍用默认）；64/65 系统色与
// 越界索引不换算、仍按 indexed 规格全等。B 列金额取
// 2 的幂，SUBTOTAL(9,B) 的和即通过行集。
import { describe, expect, test } from "bun:test";
import { createZip } from "../../src/office.ts";
import { evaluateXlsxBuffer } from "../../src/officeEdit.ts";

// accent1=FF0000，供 theme 填充与 indexed10 互认。
const THEME = `<?xml version="1.0"?>`
  + `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">`
  + `<a:themeElements><a:clrScheme name="T">`
  + `<a:accent1><a:srgbClr val="FF0000"/></a:accent1>`
  + `</a:clrScheme></a:themeElements></a:theme>`;

// fonts 0 默认/1 indexed12(0000FF)/2 rgb 0000FF/3 indexed64；
// fills 0 none/1 gray125/2 indexed10(FF0000)/3 rgb FF0000/
// 4 indexed24(9999FF)/5 rgb 9999FF/6 indexed64/7 rgb 000000/
// 8 indexed8(000000)/9 indexed63(333333)/10 rgb 333333/
// 11 theme4/12 indexed65/13 indexed99/14 indexed2(FF0000)/
// 15 rgb FFFFFF/16 indexed0(000000)。
// cellXfs 与 fills 同序（fontId 0），另 17/18/19 为字体色。
// dxfs 0 rgb FF0000/1 indexed10/2 rgb 9999FF/3 indexed24/
// 4 rgb 000000/5 indexed64/6 indexed12 字体/7 rgb 0000FF 字体/
// 8 indexed99/9 indexed65/10 rgb 00FF00/11 rgb FFFF00/
// 12 rgb 333333/13 rgb FFFFFF（均为填充，6/7 除外）。
const STYLES = `<?xml version="1.0"?>`
  + `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
  + `<fonts count="4"><font><sz val="11"/><name val="Calibri"/></font>`
  + `<font><color indexed="12"/></font>`
  + `<font><color rgb="FF0000FF"/></font>`
  + `<font><color indexed="64"/></font></fonts>`
  + `<fills count="17"><fill><patternFill patternType="none"/></fill>`
  + `<fill><patternFill patternType="gray125"/></fill>`
  + `<fill><patternFill patternType="solid"><fgColor indexed="10"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor rgb="FFFF0000"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor indexed="24"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor rgb="FF9999FF"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor indexed="64"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor rgb="FF000000"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor indexed="8"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor indexed="63"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor rgb="FF333333"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor theme="4"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor indexed="65"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor indexed="99"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor indexed="2"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor rgb="FFFFFFFF"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor indexed="0"/></patternFill></fill></fills>`
  + `<cellXfs count="20">`
  + Array.from({ length: 17 }, (_, i) => `<xf fontId="0" fillId="${i}"/>`).join("")
  + `<xf fontId="1" fillId="0"/><xf fontId="2" fillId="0"/>`
  + `<xf fontId="3" fillId="0"/></cellXfs>`
  + `<dxfs count="14">`
  + `<dxf><fill><patternFill><bgColor rgb="FFFF0000"/></patternFill></fill></dxf>`
  + `<dxf><fill><patternFill><bgColor indexed="10"/></patternFill></fill></dxf>`
  + `<dxf><fill><patternFill><bgColor rgb="FF9999FF"/></patternFill></fill></dxf>`
  + `<dxf><fill><patternFill><bgColor indexed="24"/></patternFill></fill></dxf>`
  + `<dxf><fill><patternFill><bgColor rgb="FF000000"/></patternFill></fill></dxf>`
  + `<dxf><fill><patternFill><bgColor indexed="64"/></patternFill></fill></dxf>`
  + `<dxf><font><color indexed="12"/></font></dxf>`
  + `<dxf><font><color rgb="FF0000FF"/></font></dxf>`
  + `<dxf><fill><patternFill><bgColor indexed="99"/></patternFill></fill></dxf>`
  + `<dxf><fill><patternFill><bgColor indexed="65"/></patternFill></fill></dxf>`
  + `<dxf><fill><patternFill><bgColor rgb="FF00FF00"/></patternFill></fill></dxf>`
  + `<dxf><fill><patternFill><bgColor rgb="FFFFFF00"/></patternFill></fill></dxf>`
  + `<dxf><fill><patternFill><bgColor rgb="FF333333"/></patternFill></fill></dxf>`
  + `<dxf><fill><patternFill><bgColor rgb="FFFFFFFF"/></patternFill></fill></dxf>`
  + `</dxfs></styleSheet>`;

// 自定义色板：indexed10 改绿（前 10 项写默认板原值）。
const CUSTOM10 = STYLES.replace(
  "</styleSheet>",
  `<colors><indexedColors>`
  + ["000000", "FFFFFF", "FF0000", "00FF00", "0000FF",
    "FFFF00", "FF00FF", "00FFFF", "000000", "FFFFFF", "00FF00"]
    .map((c) => `<rgbColor rgb="FF${c}"/>`).join("")
  + `</indexedColors></colors></styleSheet>`,
);

// 自定义色板只写首项：indexed0 改黄，尾部仍默认。
const CUSTOM0 = STYLES.replace(
  "</styleSheet>",
  `<colors><indexedColors><rgbColor rgb="FFFFFF00"/>`
  + `</indexedColors></colors></styleSheet>`,
);

function evalIndexed(
  styles: number[], criterion: string,
  opts: { stylesXml?: string; theme?: boolean } = {},
) {
  let body = `<row r="1"><c r="A1" t="inlineStr"><is><t>标记</t></is></c>`
    + `<c r="B1" t="inlineStr"><is><t>金额</t></is></c></row>`;
  styles.forEach((s, i) => {
    const r = i + 2;
    body += `<row r="${r}"><c r="A${r}" s="${s}"><v>${i}</v></c>`
      + `<c r="B${r}"><v>${2 ** i}</v></c></row>`;
  });
  const last = styles.length + 1;
  body += `<row r="${last + 1}"><c r="B${last + 1}">`
    + `<f>SUBTOTAL(9,B2:B${last})</f><v>0</v></c></row>`;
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
        + `<sheetData>${body}</sheetData>`
        + `<autoFilter ref="A1:B${last}">`
        + `<filterColumn colId="0">${criterion}</filterColumn>`
        + `</autoFilter></worksheet>`,
    },
    { name: "xl/styles.xml", data: opts.stylesXml ?? STYLES },
  ];
  if (opts.theme) parts.push({ name: "xl/theme/theme1.xml", data: THEME });
  const r = evaluateXlsxBuffer(createZip(parts));
  expect(r.errors).toEqual([]);
  return r.sheets[0]?.cells.find((c) => c.ref === `B${last + 1}`)?.value;
}

describe("batch429 colorFilter indexed 色板互认", () => {
  test("indexed 填充格对 rgb dxf 互认", () => {
    // indexed10 / rgb FF0000 / indexed24：前两行过。
    expect(evalIndexed([2, 3, 4], `<colorFilter dxfId="0"/>`)).toBe(1 + 2);
  });

  test("rgb/theme 填充格对 indexed dxf 互认", () => {
    expect(evalIndexed([3, 2, 5], `<colorFilter dxfId="1"/>`)).toBe(1 + 2);
    // theme4=FF0000 填充对 indexed10 dxf 过。
    expect(evalIndexed([11, 5], `<colorFilter dxfId="1"/>`, { theme: true }))
      .toBe(1);
  });

  test("色板中段与末项：24=9999FF、63=333333", () => {
    expect(evalIndexed([4, 5, 2], `<colorFilter dxfId="2"/>`)).toBe(1 + 2);
    expect(evalIndexed([5, 4], `<colorFilter dxfId="3"/>`)).toBe(1 + 2);
    expect(evalIndexed([9, 10, 2], `<colorFilter dxfId="12"/>`)).toBe(1 + 2);
  });

  test("0–7 系统段缺省与 8–15 相同", () => {
    // indexed2=FF0000 对 rgb 红 dxf；indexed8=000000 对黑。
    expect(evalIndexed([14, 2], `<colorFilter dxfId="0"/>`)).toBe(1 + 2);
    expect(evalIndexed([8, 7, 2], `<colorFilter dxfId="4"/>`)).toBe(1 + 2);
    expect(evalIndexed([16], `<colorFilter dxfId="4"/>`)).toBe(1);
  });

  test("64/65 系统色不换算、只认同规格", () => {
    expect(evalIndexed([6], `<colorFilter dxfId="5"/>`)).toBe(1);
    // indexed64 格不对 rgb 黑 dxf，rgb 黑格过。
    expect(evalIndexed([6, 7], `<colorFilter dxfId="4"/>`)).toBe(2);
    expect(evalIndexed([12], `<colorFilter dxfId="9"/>`)).toBe(1);
    // indexed65 格不对 rgb 白 dxf，rgb 白格过。
    expect(evalIndexed([12, 15], `<colorFilter dxfId="13"/>`)).toBe(2);
  });

  test("越界索引不换算、只认同规格", () => {
    expect(evalIndexed([13], `<colorFilter dxfId="8"/>`)).toBe(1);
    expect(evalIndexed([13, 3], `<colorFilter dxfId="0"/>`)).toBe(2);
  });

  test("字体色 indexed 对 rgb 互认（cellColor=0）", () => {
    // s17 indexed12 字体 / s18 rgb 字体 / s2 红填充黑字。
    expect(evalIndexed([17, 18, 2], `<colorFilter dxfId="6" cellColor="0"/>`))
      .toBe(1 + 2);
    expect(evalIndexed([17, 18], `<colorFilter dxfId="7" cellColor="0"/>`))
      .toBe(1 + 2);
    // indexed64 字体不对 rgb 蓝 dxf。
    expect(evalIndexed([19, 18], `<colorFilter dxfId="7" cellColor="0"/>`))
      .toBe(2);
  });

  test("indexedColors 自定义覆盖默认板", () => {
    const opts = { stylesXml: CUSTOM10 };
    // indexed10 已改绿：对红 dxf 不过、对绿 dxf 过；
    // rgb 红格对 indexed10 dxf（现绿）不过。
    expect(evalIndexed([2], `<colorFilter dxfId="0"/>`, opts)).toBe(0);
    expect(evalIndexed([2], `<colorFilter dxfId="10"/>`, opts)).toBe(1);
    expect(evalIndexed([3], `<colorFilter dxfId="1"/>`, opts)).toBe(0);
    // 未覆盖项不变：indexed24 仍 9999FF。
    expect(evalIndexed([4], `<colorFilter dxfId="2"/>`, opts)).toBe(1);
  });

  test("indexedColors 短清单尾部仍用默认板", () => {
    const opts = { stylesXml: CUSTOM0 };
    // indexed0 改黄后对黄 dxf 过；无自定义时对黄不过。
    expect(evalIndexed([16], `<colorFilter dxfId="11"/>`, opts)).toBe(1);
    expect(evalIndexed([16], `<colorFilter dxfId="11"/>`)).toBe(0);
    // indexed8 在清单外，仍默认黑。
    expect(evalIndexed([8], `<colorFilter dxfId="4"/>`, opts)).toBe(1);
  });

  test("表格 autoFilter indexed/rgb 互认同口径", () => {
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
          + `<row r="2"><c r="A2" s="2" t="inlineStr"><is><t>East</t></is></c><c r="B2"><v>100</v></c></row>`
          + `<row r="3"><c r="A3" s="5" t="inlineStr"><is><t>West</t></is></c><c r="B3"><v>300</v></c></row>`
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
    // East 格 indexed10 填充对 rgb 红 dxf 互认通过，West 被筛。
    expect(r.sheets[0]?.cells.find((c) => c.ref === "B4")?.value).toBe(100);
  });
});
