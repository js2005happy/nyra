// 第 433 批守卫：colorFilter 条件格式显示色（423/432
// 批残余）。dxfs 0 红填充/1 蓝字体/2 绿填充/3 黄填充
// +紫字体/4 红字体；cellXfs 1 黄填充/2 红填充（直接
// 样式）。B 列金额取 2 的幂，SUBTOTAL(9,B) 的和即
// 通过行集。
import { describe, expect, test } from "bun:test";
import { createZip } from "../../src/office.ts";
import { evaluateXlsxBuffer } from "../../src/officeEdit.ts";

const STYLES = `<?xml version="1.0"?>`
  + `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
  + `<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>`
  + `<fills count="4"><fill><patternFill patternType="none"/></fill>`
  + `<fill><patternFill patternType="gray125"/></fill>`
  + `<fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill>`
  + `<fill><patternFill patternType="solid"><fgColor rgb="FFFF0000"/></patternFill></fill></fills>`
  + `<cellXfs count="3"><xf fontId="0" fillId="0"/>`
  + `<xf fontId="0" fillId="2"/><xf fontId="0" fillId="3"/></cellXfs>`
  + `<dxfs count="5">`
  + `<dxf><fill><patternFill><bgColor rgb="FFFF0000"/></patternFill></fill></dxf>`
  + `<dxf><font><color rgb="FF0000FF"/></font></dxf>`
  + `<dxf><fill><patternFill><bgColor rgb="FF00FF00"/></patternFill></fill></dxf>`
  + `<dxf><font><color rgb="FFFF00FF"/></font>`
  + `<fill><patternFill><bgColor rgb="FFFFFF00"/></patternFill></fill></dxf>`
  + `<dxf><font><color rgb="FFFF0000"/></font></dxf>`
  + `</dxfs></styleSheet>`;

interface RowSpec {
  a?: number | string;
  s?: number;
  rowAttrs?: string;
}

function evalCf(
  rows: RowSpec[], criterion: string, cf: string,
  opts: { extraData?: string; now?: Date } = {},
) {
  let body = `<row r="1"><c r="A1" t="inlineStr"><is><t>值</t></is></c>`
    + `<c r="B1" t="inlineStr"><is><t>金额</t></is></c></row>`;
  rows.forEach((spec, i) => {
    const r = i + 2;
    const style = spec.s !== undefined ? ` s="${spec.s}"` : "";
    const a = spec.a === undefined ? ""
      : typeof spec.a === "string" && spec.a.startsWith("=")
        ? `<c r="A${r}"${style}><f>${spec.a.slice(1)}</f><v>0</v></c>`
        : typeof spec.a === "string"
          ? `<c r="A${r}"${style} t="inlineStr"><is><t>${spec.a}</t></is></c>`
          : `<c r="A${r}"${style}><v>${spec.a}</v></c>`;
    body += `<row r="${r}"${spec.rowAttrs ? ` ${spec.rowAttrs}` : ""}>`
      + `${a}<c r="B${r}"><v>${2 ** i}</v></c></row>`;
  });
  const last = rows.length + 1;
  body += opts.extraData ?? "";
  body += `<row r="${last + 1}"><c r="B${last + 1}">`
    + `<f>SUBTOTAL(9,B2:B${last})</f><v>0</v></c></row>`;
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
        + `<filterColumn colId="0">${criterion}</filterColumn></autoFilter>`
        + `${cf}</worksheet>`,
    },
    { name: "xl/styles.xml", data: STYLES },
  ]);
  const r = evaluateXlsxBuffer(buf, opts.now ? { now: opts.now } : {});
  // =1/0 样本格的错误是预期内的，其余错误不许有。
  expect(r.errors.filter((e) => e.error !== "#DIV/0!")).toEqual([]);
  return r.sheets[0]?.cells.find((c) => c.ref === `B${last + 1}`)?.value;
}

const cf = (sqref: string, rules: string) =>
  `<conditionalFormatting sqref="${sqref}">${rules}</conditionalFormatting>`;
const RED = `<colorFilter dxfId="0"/>`;
const GREEN = `<colorFilter dxfId="2"/>`;
const BLUE_FONT = `<colorFilter dxfId="1" cellColor="0"/>`;

describe("batch433 colorFilter 条件格式显示色", () => {
  test("cellIs 命中盖过直接样式，未命中仍认直接样式", () => {
    // >50 红填充：60/90 过；10/60 直接黄填充，60 被
    // CF 红盖过，筛黄（dxf3）只过 10。
    const rule = cf("A2:A5",
      `<cfRule type="cellIs" dxfId="0" priority="1" `
      + `operator="greaterThan"><formula>50</formula></cfRule>`);
    const rows: RowSpec[] = [{ a: 10, s: 1 }, { a: 60, s: 1 },
      { a: 90 }, { a: 50 }];
    expect(evalCf(rows, RED, rule)).toBe(2 + 4);
    expect(evalCf(rows, `<colorFilter dxfId="3"/>`, rule)).toBe(1);
  });

  test("priority 合并：填充与字体各自取最高优先级命中", () => {
    // pri1 >=0 蓝字体，pri2 >=50 红填充：60 两色都有。
    const rule = cf("A2:A3",
      `<cfRule type="cellIs" dxfId="1" priority="1" `
      + `operator="greaterThanOrEqual"><formula>0</formula></cfRule>`
      + `<cfRule type="cellIs" dxfId="0" priority="2" `
      + `operator="greaterThanOrEqual"><formula>50</formula></cfRule>`);
    const rows = [{ a: 10 }, { a: 60 }];
    expect(evalCf(rows, BLUE_FONT, rule)).toBe(1 + 2);
    expect(evalCf(rows, RED, rule)).toBe(2);
  });

  test("stopIfTrue 截断低优先级规则", () => {
    const rule = cf("A2:A4",
      `<cfRule type="cellIs" dxfId="2" priority="1" stopIfTrue="1" `
      + `operator="greaterThanOrEqual"><formula>50</formula></cfRule>`
      + `<cfRule type="cellIs" dxfId="0" priority="2" `
      + `operator="greaterThanOrEqual"><formula>0</formula></cfRule>`);
    const rows = [{ a: 10 }, { a: 60 }, { a: 90 }];
    expect(evalCf(rows, RED, rule)).toBe(1);
    expect(evalCf(rows, GREEN, rule)).toBe(2 + 4);
  });

  test("expression 相对引用逐格平移，cellIs between 认公式端点", () => {
    // C 列 5/1/9，公式 $C2>=5 逐行平移：行2/4 红。
    const expr = cf("A2:A4",
      `<cfRule type="expression" dxfId="0" priority="1">`
      + `<formula>$C2&gt;=5</formula></cfRule>`);
    const extraData = `<row r="2"><c r="C2"><v>5</v></c></row>`
      + `<row r="3"><c r="C3"><v>1</v></c></row>`
      + `<row r="4"><c r="C4"><v>9</v></c></row>`;
    expect(evalCf([{ a: 1 }, { a: 2 }, { a: 3 }], RED, expr,
      { extraData })).toBe(1 + 4);
    // between $D$2(=40) 与 90：只 50 过。
    const between = cf("A2:A4",
      `<cfRule type="cellIs" dxfId="0" priority="1" operator="between">`
      + `<formula>$D$2</formula><formula>90</formula></cfRule>`);
    expect(evalCf([{ a: 10 }, { a: 50 }, { a: 100 }], RED, between,
      { extraData: `<row r="2"><c r="D2"><v>40</v></c></row>` })).toBe(2);
  });

  test("containsText 四算子", () => {
    const rows = [{ a: "apple" }, { a: "Banana" }, { a: "berry" }];
    const mk = (op: string, text: string) => cf("A2:A4",
      `<cfRule type="containsText" dxfId="0" priority="1" `
      + `operator="${op}" text="${text}">`
      + `<formula>NOT(ISERROR(SEARCH("${text}",A2)))</formula></cfRule>`);
    expect(evalCf(rows, RED, mk("containsText", "an"))).toBe(2);
    expect(evalCf(rows, RED, mk("beginsWith", "b"))).toBe(2 + 4);
    expect(evalCf(rows, RED, mk("notContains", "an"))).toBe(1 + 4);
    expect(evalCf(rows, RED, mk("endsWith", "Y"))).toBe(4);
  });

  test("duplicateValues/uniqueValues 按规则区计数", () => {
    const rows = [{ a: 5 }, { a: 5 }, { a: 7 }, { a: 7 }, { a: 9 }];
    const dup = cf("A2:A6",
      `<cfRule type="duplicateValues" dxfId="0" priority="1"/>`);
    const uniq = cf("A2:A6",
      `<cfRule type="uniqueValues" dxfId="0" priority="1"/>`);
    expect(evalCf(rows, RED, dup)).toBe(1 + 2 + 4 + 8);
    expect(evalCf(rows, RED, uniq)).toBe(16);
    // 文本不分大小写：A/a 重复，b 唯一。
    const text = [{ a: "A" }, { a: "a" }, { a: "b" }];
    expect(evalCf(text, RED, cf("A2:A4",
      `<cfRule type="duplicateValues" dxfId="0" priority="1"/>`)))
      .toBe(1 + 2);
  });

  test("top10 项数与 bottom 百分比，并列全保留", () => {
    const rows = [{ a: 10 }, { a: 40 }, { a: 70 }, { a: 100 }];
    const top = cf("A2:A5",
      `<cfRule type="top10" dxfId="0" priority="1" rank="2"/>`);
    const bottom = cf("A2:A5",
      `<cfRule type="top10" dxfId="0" priority="1" rank="50" `
      + `percent="1" bottom="1"/>`);
    expect(evalCf(rows, RED, top)).toBe(4 + 8);
    expect(evalCf(rows, RED, bottom)).toBe(1 + 2);
    // 并列：70/70/10 rank1 两格都红。
    expect(evalCf([{ a: 70 }, { a: 70 }, { a: 10 }], RED, cf("A2:A4",
      `<cfRule type="top10" dxfId="0" priority="1" rank="1"/>`)))
      .toBe(1 + 2);
  });

  test("aboveAverage/below/equalAverage", () => {
    const rows = [{ a: 10 }, { a: 20 }, { a: 30 }, { a: 100 }];
    const above = cf("A2:A5",
      `<cfRule type="aboveAverage" dxfId="0" priority="1"/>`);
    const below = cf("A2:A5",
      `<cfRule type="aboveAverage" dxfId="0" priority="1" `
      + `aboveAverage="0"/>`);
    expect(evalCf(rows, RED, above)).toBe(8);
    expect(evalCf(rows, RED, below)).toBe(1 + 2 + 4);
    // 均值 20，equalAverage 含等于均值：20/30 红。
    const equal = cf("A2:A4",
      `<cfRule type="aboveAverage" dxfId="0" priority="1" `
      + `equalAverage="1"/>`);
    expect(evalCf([{ a: 10 }, { a: 20 }, { a: 30 }], RED, equal))
      .toBe(2 + 4);
  });

  test("timePeriod 以求值时钟为锚，blanks/errors 分开认", () => {
    const serial = (d: number) =>
      (Date.UTC(2026, 11, d) - Date.UTC(1899, 11, 31)) / 86400000 + 1;
    const rows = [{ a: serial(20) }, { a: serial(19) },
      { a: serial(21) }];
    const now = new Date(2026, 11, 20);
    const today = cf("A2:A4",
      `<cfRule type="timePeriod" dxfId="0" priority="1" `
      + `timePeriod="today"/>`);
    const last7 = cf("A2:A4",
      `<cfRule type="timePeriod" dxfId="0" priority="1" `
      + `timePeriod="last7Days"/>`);
    expect(evalCf(rows, RED, today, { now })).toBe(1);
    expect(evalCf(rows, RED, last7, { now })).toBe(1 + 2);
    const mixed: RowSpec[] = [{}, { a: "=1/0" }, { a: 5 }];
    const mk = (type: string) => cf("A2:A4",
      `<cfRule type="${type}" dxfId="0" priority="1"/>`);
    expect(evalCf(mixed, RED, mk("containsBlanks"))).toBe(1);
    expect(evalCf(mixed, RED, mk("containsErrors"))).toBe(2);
    expect(evalCf(mixed, RED, mk("notContainsErrors"))).toBe(1 + 4);
  });

  test("colorScale 覆盖筛选列整段退回，不覆盖不挡路", () => {
    const scale = cf("A2:A4",
      `<cfRule type="colorScale" priority="1"><colorScale>`
      + `<cfvo type="min"/><cfvo type="max"/>`
      + `<color rgb="FFF8696B"/><color rgb="FF63BE7B"/>`
      + `</colorScale></cfRule>`);
    // 行3 hidden：退回口径区内 hidden 按筛选计，只计行2/4。
    const rows: RowSpec[] = [{ a: 1, s: 2 },
      { a: 2, s: 2, rowAttrs: `hidden="1"` }, { a: 3, s: 2 }];
    expect(evalCf(rows, RED, scale)).toBe(1 + 4);
    // colorScale 只覆盖 C 列：A 直接红填充照常筛。
    const elsewhere = cf("C2:C4",
      `<cfRule type="colorScale" priority="1"><colorScale>`
      + `<cfvo type="min"/><cfvo type="max"/>`
      + `<color rgb="FFF8696B"/><color rgb="FF63BE7B"/>`
      + `</colorScale></cfRule>`);
    expect(evalCf([{ a: 1, s: 2 }, { a: 2 }, { a: 3, s: 2 }],
      RED, elsewhere)).toBe(1 + 4);
  });
});
