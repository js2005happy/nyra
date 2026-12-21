// 第 421 批守卫：dynamicFilter 日期类筛选重算（409/411 批
// 残余）。锚点注入时钟 2026-12-20（周日）15:00 本地时间；
// A 列日期序列、B 列金额取 2 的幂，SUBTOTAL(9,B) 的和即
// 通过行集。覆盖 today/yesterday/tomorrow（含时刻不计、
// 文本/空格不通过）、thisWeek/lastWeek/nextWeek（周日起
// 算）、thisMonth/lastMonth/nextMonth、thisQuarter/
// lastQuarter/nextQuarter、thisYear/lastYear/nextYear、
// yearToDate、Q1–Q4/M1–M12 不限年份、未知 type 退回
// hidden 口径、与另一列条件取与、hidden 过期照条件筛。
import { describe, expect, test } from "bun:test";
import { createZip } from "../../src/office.ts";
import { evaluateXlsxBuffer } from "../../src/officeEdit.ts";

const NOW = new Date(2026, 11, 20, 15, 0, 0);

function evalFilter(
  dates: (number | string | null)[], criterion: string,
  extra = "", hiddenRows: number[] = [],
) {
  let rows = `<row r="1"><c r="A1" t="inlineStr"><is><t>日期</t></is></c>`
    + `<c r="B1" t="inlineStr"><is><t>金额</t></is></c></row>`;
  dates.forEach((d, i) => {
    const r = i + 2;
    const a = d === null ? ""
      : typeof d === "string"
        ? `<c r="A${r}" t="inlineStr"><is><t>${d}</t></is></c>`
        : `<c r="A${r}"><v>${d}</v></c>`;
    rows += `<row r="${r}"${hiddenRows.includes(r) ? ` hidden="1"` : ""}>`
      + `${a}<c r="B${r}"><v>${2 ** i}</v></c></row>`;
  });
  const last = dates.length + 1;
  rows += `<row r="${last + 1}"><c r="B${last + 1}">`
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
        + `<sheetData>${rows}</sheetData>`
        + `<autoFilter ref="A1:B${last}">`
        + `<filterColumn colId="0"><dynamicFilter type="${criterion}"/></filterColumn>`
        + `${extra}</autoFilter></worksheet>`,
    },
  ]);
  const r = evaluateXlsxBuffer(buf, { now: NOW });
  expect(r.errors).toEqual([]);
  return r.sheets[0]?.cells.find((c) => c.ref === `B${last + 1}`)?.value;
}

// 序列对照：46374=2026-12-18，46375=12-19，46376=12-20，
// 46377=12-21，46369=12-13（上周日），46368=12-12，
// 46382=12-26（本周六），46383=12-27（下周日）。
describe("batch421 dynamicFilter 日期类筛选重算", () => {
  test("today/yesterday/tomorrow 只比日期、文本空格不通过", () => {
    const dates = [46375, 46376, 46376.99, 46377, "2026-12-20", null];
    // today：行 3/4（46376 与带时刻 46376.99）→ 2+4。
    expect(evalFilter(dates, "today")).toBe(6);
    expect(evalFilter(dates, "yesterday")).toBe(1);
    expect(evalFilter(dates, "tomorrow")).toBe(8);
  });

  test("thisWeek/lastWeek/nextWeek 周日起算", () => {
    const dates = [46368, 46369, 46376, 46382, 46383];
    // 本周 12-20..12-26：46376/46382 → 4+8。
    expect(evalFilter(dates, "thisWeek")).toBe(12);
    // 上周 12-13..12-19：46369 → 2（46368 是再上周六）。
    expect(evalFilter(dates, "lastWeek")).toBe(2);
    // 下周 12-27..2027-01-02：46383 → 16。
    expect(evalFilter(dates, "nextWeek")).toBe(16);
  });

  test("thisMonth/lastMonth/nextMonth 跨年", () => {
    // 46356=2026-11-30，46357=12-01，46387=12-31，
    // 46388=2027-01-01，46402=2027-01-15。
    const dates = [46356, 46357, 46387, 46388, 46402];
    expect(evalFilter(dates, "thisMonth")).toBe(6);
    expect(evalFilter(dates, "lastMonth")).toBe(1);
    expect(evalFilter(dates, "nextMonth")).toBe(24);
  });

  test("thisQuarter/lastQuarter/nextQuarter", () => {
    // 46295=2026-09-30（Q3 末），46296=10-01（Q4 首），
    // 46387=12-31（Q4 末），46388=2027-01-01（下季首）。
    const dates = [46295, 46296, 46387, 46388];
    expect(evalFilter(dates, "thisQuarter")).toBe(6);
    expect(evalFilter(dates, "lastQuarter")).toBe(1);
    expect(evalFilter(dates, "nextQuarter")).toBe(8);
  });

  test("thisYear/lastYear/nextYear 与 yearToDate", () => {
    // 46022=2025-12-31，46023=2026-01-01，46376=今日，
    // 46377=明日（本年内但 yearToDate 外），46388=2027-01-01。
    const dates = [46022, 46023, 46376, 46377, 46388];
    expect(evalFilter(dates, "thisYear")).toBe(14);
    expect(evalFilter(dates, "lastYear")).toBe(1);
    expect(evalFilter(dates, "nextYear")).toBe(16);
    expect(evalFilter(dates, "yearToDate")).toBe(6);
  });

  test("Q1–Q4 不限年份", () => {
    // 45351=2024-02-29（Q1），46188=2026-06-15（Q2），
    // 46295=2026-09-30（Q3），46011=2025-12-20（Q4）。
    const dates = [45351, 46188, 46295, 46011];
    expect(evalFilter(dates, "Q1")).toBe(1);
    expect(evalFilter(dates, "Q2")).toBe(2);
    expect(evalFilter(dates, "Q3")).toBe(4);
    expect(evalFilter(dates, "Q4")).toBe(8);
  });

  test("M1–M12 不限年份", () => {
    // 46023=2026-01-01，45351=2024-02-29，
    // 46011=2025-12-20，46356=2026-11-30。
    const dates = [46023, 45351, 46011, 46356];
    expect(evalFilter(dates, "M1")).toBe(1);
    expect(evalFilter(dates, "M2")).toBe(2);
    expect(evalFilter(dates, "M12")).toBe(4);
    expect(evalFilter(dates, "M11")).toBe(8);
    expect(evalFilter(dates, "M6")).toBe(0);
  });

  test("未知 type 退回 hidden 口径不猜", () => {
    // type=null 不认：整段退回 407 口径，区内 hidden 行 3
    // 按筛选计，其余照计 → 1+4。
    expect(evalFilter([46376, 46376, 46376], "null", "", [3])).toBe(5);
  });

  test("与另一列条件取与", () => {
    // today 留行 2/3，B 列 custom >=2 再筛掉行 2 → 只剩 2。
    const extra = `<filterColumn colId="1"><customFilters>`
      + `<customFilter operator="greaterThanOrEqual" val="2"/>`
      + `</customFilters></filterColumn>`;
    expect(evalFilter([46376, 46376, 46375], "today", extra)).toBe(2);
  });

  test("hidden 过期照条件筛、通过却 hidden 记手工隐藏", () => {
    // 行 2 今日但 hidden=1（手工隐藏，9 号照计），行 3
    // 昨日没写 hidden（过期，照条件筛掉），行 4 今日通过。
    // SUBTOTAL(9) 只忽略筛选行 → 1+4。
    expect(evalFilter([46376, 46375, 46376], "today", "", [2])).toBe(5);
  });
});
