// 第 427 批守卫：colorFilter 主题色板解析（423/425/426
// 批残余）。theme 索引经 xl/theme/theme1.xml 的 clrScheme
// 换算 rgb（tint 按 HSL 亮度折算），theme 与等值 rgb
// 互认；无主题文件/索引不在色板内仍按 theme 规格全等。
// 色板用 Office 默认 accent1=4472C4（tint 0.4→8FAADC、
// -0.5→203864，Excel 色板值），accent2=ED7D31 改作
// FF0000 验 tint 0.5→FF8080。B 列金额取 2 的幂，
// SUBTOTAL(9,B) 的和即通过行集。
import { describe, expect, test } from "bun:test";
import { createZip } from "../../src/office.ts";
import { evaluateXlsxBuffer } from "../../src/officeEdit.ts";

const THEME = `<?xml version="1.0"?>`
  + `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme">`
  + `<a:themeElements><a:clrScheme name="Office">`
  + `<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>`
  + `<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>`
  + `<a:dk2><a:srgbClr val="44546A"/></a:dk2>`
  + `<a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>`
  + `<a:accent1><a:srgbClr val="4472C4"/></a:accent1>`
  + `<a:accent2><a:srgbClr val="FF0000"/></a:accent2>`
  + `<a:accent3><a:srgbClr val="A5A5A5"/></a:accent3>`
  + `<a:accent4><a:srgbClr val="FFC000"/></a:accent4>`
  + `<a:accent5><a:srgbClr val="5B9BD5"/></a:accent5>`
  + `<a:accent6><a:srgbClr val="70AD47"/></a:accent6>`
  + `<a:hlink><a:srgbClr val="0563C1"/></a:hlink>`
  + `<a:folHlink><a:srgbClr val="954F72"/></a:folHlink>`
  + `</a:clrScheme></a:themeElements></a:theme>`;

// 只写 accent1 的残缺色板：其余索引不在色板内。
const THEME_PARTIAL = `<?xml version="1.0"?>`
  + `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">`
  + `<a:themeElements><a:clrScheme name="Partial">`
  + `<a:accent1><a:srgbClr val="4472C4"/></a:accent1>`
  + `</a:clrScheme></a:themeElements></a:theme>`;

// fonts 0 默认/1 theme4 字体/2 rgb 4472C4 字体；
// fills 0 none/1 gray125/2 theme4/3 rgb FF4472C4/
// 4 theme4 tint0.4/5 rgb FF8FAADC/6 theme4 tint-0.5/
// 7 rgb FF203864/8 theme0(lt1 白)/9 theme1(dk1 黑)/
// 10 rgb FFFFFFFF/11 rgb FF000000/12 theme5 tint0.5/
// 13 rgb FFFF8080/14 6 位 rgb 4472C4/15 theme9(accent6)。
// cellXfs 与 fills 同序（fontId 0），另 16=theme 字体、
// 17=rgb 字体。dxfs 0 rgb 4472C4 填充/1 theme4 填充/
// 2 rgb 8FAADC/3 theme4 tint-0.5/4 rgb FFFFFF/
// 5 rgb 000000/6 rgb FF8080/7 theme4 字体/
// 8 theme9 填充/9 rgb 70AD47。
const STYLES = `<?xml version="1.0"?>`
  + `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
  + `<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font>`
  + `<font><color theme="4"/></font>`
  + `<font><color rgb="FF4472C4"/></font></fonts>`
  + `<fills count="16"><fill><patternFill patternType="none"/></fill>`
  + `<fill><patternFill patternType="gray125"/></fill>`
  + `<fill><patternFill patternType="solid"><fgColor theme="4"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor rgb="FF4472C4"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor theme="4" tint="0.4"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor rgb="FF8FAADC"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor theme="4" tint="-0.5"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor rgb="FF203864"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor theme="0"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor theme="1"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor rgb="FFFFFFFF"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor rgb="FF000000"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor theme="5" tint="0.5"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor rgb="FFFF8080"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor rgb="4472C4"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor theme="9"/></patternFill></fill></fills>`
  + `<cellXfs count="18">`
  + Array.from({ length: 16 }, (_, i) => `<xf fontId="0" fillId="${i}"/>`).join("")
  + `<xf fontId="1" fillId="0"/><xf fontId="2" fillId="0"/></cellXfs>`
  + `<dxfs count="10">`
  + `<dxf><fill><patternFill><bgColor rgb="FF4472C4"/></patternFill></fill></dxf>`
  + `<dxf><fill><patternFill><bgColor theme="4"/></patternFill></fill></dxf>`
  + `<dxf><fill><patternFill><bgColor rgb="FF8FAADC"/></patternFill></fill></dxf>`
  + `<dxf><fill><patternFill><bgColor theme="4" tint="-0.5"/></patternFill></fill></dxf>`
  + `<dxf><fill><patternFill><bgColor rgb="FFFFFFFF"/></patternFill></fill></dxf>`
  + `<dxf><fill><patternFill><bgColor rgb="FF000000"/></patternFill></fill></dxf>`
  + `<dxf><fill><patternFill><bgColor rgb="FFFF8080"/></patternFill></fill></dxf>`
  + `<dxf><font><color theme="4"/></font></dxf>`
  + `<dxf><fill><patternFill><bgColor theme="9"/></patternFill></fill></dxf>`
  + `<dxf><fill><patternFill><bgColor rgb="FF70AD47"/></patternFill></fill></dxf>`
  + `</dxfs></styleSheet>`;

function evalTheme(
  styles: number[], criterion: string,
  opts: { theme?: string | null } = {},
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
    { name: "xl/styles.xml", data: STYLES },
  ];
  if (opts.theme !== null) {
    parts.push({ name: "xl/theme/theme1.xml", data: opts.theme ?? THEME });
  }
  const r = evaluateXlsxBuffer(createZip(parts));
  expect(r.errors).toEqual([]);
  return r.sheets[0]?.cells.find((c) => c.ref === `B${last + 1}`)?.value;
}

describe("batch427 colorFilter 主题色板解析", () => {
  test("theme 填充格对 rgb dxf 互认", () => {
    // theme4 / rgb 4472C4 / theme4 tint0.4：前两行过。
    expect(evalTheme([2, 3, 4], `<colorFilter dxfId="0"/>`)).toBe(1 + 2);
  });

  test("rgb 填充格对 theme dxf 互认", () => {
    expect(evalTheme([3, 2, 5], `<colorFilter dxfId="1"/>`)).toBe(1 + 2);
  });

  test("tint 正值向白折算：theme4 tint0.4 = 8FAADC", () => {
    expect(evalTheme([4, 5, 2], `<colorFilter dxfId="2"/>`)).toBe(1 + 2);
  });

  test("tint 负值向黑折算：theme4 tint-0.5 = 203864", () => {
    // dxf 本身是 theme+tint，格是 rgb 与 theme 两形。
    expect(evalTheme([7, 6, 2], `<colorFilter dxfId="3"/>`)).toBe(1 + 2);
  });

  test("lt1/dk1 索引映射与 sysClr lastClr", () => {
    // theme0=lt1 白、theme1=dk1 黑（书写序 dk1 在前，
    // 索引 0 仍是 lt1）。
    expect(evalTheme([8, 10, 9], `<colorFilter dxfId="4"/>`)).toBe(1 + 2);
    expect(evalTheme([9, 11, 8], `<colorFilter dxfId="5"/>`)).toBe(1 + 2);
  });

  test("无主题文件时 theme 与 rgb 不互认、theme 同规格仍认", () => {
    expect(evalTheme([2, 3], `<colorFilter dxfId="0"/>`, { theme: null }))
      .toBe(2);
    expect(evalTheme([2, 3], `<colorFilter dxfId="1"/>`, { theme: null }))
      .toBe(1);
  });

  test("残缺色板：板内索引换算、板外索引退回规格全等", () => {
    const opts = { theme: THEME_PARTIAL };
    // accent1 在板内：theme4 格对 rgb dxf 过。
    expect(evalTheme([2, 3], `<colorFilter dxfId="0"/>`, opts)).toBe(1 + 2);
    // accent6 不在板内：theme9 格对 rgb 70AD47 dxf 不过，
    // 对 theme9 dxf 同规格过。
    expect(evalTheme([15], `<colorFilter dxfId="9"/>`, opts)).toBe(0);
    expect(evalTheme([15], `<colorFilter dxfId="8"/>`, opts)).toBe(1);
  });

  test("字体色 theme 对 rgb 互认（cellColor=0）", () => {
    // s16 theme 字体 / s17 rgb 字体 / s2 theme 填充黑字。
    expect(evalTheme([16, 17, 2], `<colorFilter dxfId="7" cellColor="0"/>`))
      .toBe(1 + 2);
  });

  test("纯色 tint 折算与 6 位 rgb 补透明度", () => {
    // theme5=FF0000 tint0.5 → FF8080。
    expect(evalTheme([12, 13, 2], `<colorFilter dxfId="6"/>`)).toBe(1 + 2);
    // 格 rgb 写 6 位 4472C4 与 theme4 dxf 互认。
    expect(evalTheme([14, 2], `<colorFilter dxfId="1"/>`)).toBe(1 + 2);
  });

  test("表格 autoFilter theme/rgb 互认同口径", () => {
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
      { name: "xl/theme/theme1.xml", data: THEME },
    ]);
    const r = evaluateXlsxBuffer(buf);
    expect(r.errors).toEqual([]);
    // East 格 theme4 填充对 rgb dxf 互认通过，West 被筛。
    expect(r.sheets[0]?.cells.find((c) => c.ref === "B4")?.value).toBe(100);
  });
});
