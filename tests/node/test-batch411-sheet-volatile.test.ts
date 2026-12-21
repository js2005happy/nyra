// 第 411 批守卫：电子表格易失函数 TODAY/NOW/RAND/
// RANDBETWEEN（时钟与随机源可注入）。覆盖：注入时钟的
// TODAY/NOW 与年月日时分秒、时钟定格、RAND 独立抽取与
// 同格备忘、RANDBETWEEN 边界与截断、参数个数与域外、
// 注入随机源越界明示、惰性分支不抽取与定义名、缺省
// 系统时钟/随机源、now 不合法抛错与透视接线、xlsx 接线。
import { describe, expect, test } from "bun:test";
import { createZip } from "../../src/office.ts";
import { evaluateXlsxBuffer, pivotXlsxBuffer } from "../../src/officeEdit.ts";
import {
  evaluateWorkbook, pivotWorkbook,
  type SheetEvalOptions, type SheetInput,
} from "../../src/sheetCalc.ts";

function valueOf(
  r: ReturnType<typeof evaluateWorkbook>, ref: string, sheetName = "表1",
) {
  return r.sheets.find((s) => s.name === sheetName)?.cells.find((c) => c.ref === ref);
}

function run(
  cells: SheetInput["cells"], options: SheetEvalOptions = {},
  definedNames: Parameters<typeof evaluateWorkbook>[1] = [],
) {
  return evaluateWorkbook([{ name: "表1", cells }], definedNames, [], options);
}

function formulas(map: Record<string, string>): SheetInput["cells"] {
  return Object.entries(map).map(([ref, formula]) => ({
    ref, value: 0, formula,
  }));
}

/** 按序回放的确定性随机源，抽完再抽抛错（守卫查抽取次数）。 */
function seqRandom(values: number[]): () => number {
  let i = 0;
  return () => {
    if (i >= values.length) throw new Error("随机源抽取次数超出预期");
    return values[i++] as number;
  };
}

// 本地时间构造，时区无关：2026-12-20 13:14:15.400。
const NOW = new Date(2026, 11, 20, 13, 14, 15, 400);

describe("batch411 易失函数 TODAY/NOW/RAND/RANDBETWEEN", () => {
  test("注入时钟：TODAY/NOW 与年月日时分秒", () => {
    const r = run(formulas({
      A1: "TODAY()",
      A2: "TODAY()=DATE(2026,12,20)",
      A3: "YEAR(NOW())",
      A4: "MONTH(NOW())",
      A5: "DAY(NOW())",
      A6: "HOUR(NOW())",
      A7: "MINUTE(NOW())",
      A8: "SECOND(NOW())",
      A9: "NOW()-TODAY()",
      A10: "TEXT(NOW(),\"yyyy-mm-dd hh:mm:ss\")",
    }), { now: NOW });
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A2")?.value).toBe(true);
    expect(valueOf(r, "A3")?.value).toBe(2026);
    expect(valueOf(r, "A4")?.value).toBe(12);
    expect(valueOf(r, "A5")?.value).toBe(20);
    expect(valueOf(r, "A6")?.value).toBe(13);
    expect(valueOf(r, "A7")?.value).toBe(14);
    expect(valueOf(r, "A8")?.value).toBe(15);
    // 序列量级约 4.6 万，double 精度下小数位约 9 位可信。
    expect(valueOf(r, "A9")?.value).toBeCloseTo(
      (13 * 3600 + 14 * 60 + 15.4) / 86400, 9,
    );
    expect(valueOf(r, "A10")?.value).toBe("2026-12-20 13:14:15");
  });

  test("时钟定格：求值途中改原 Date 对象不影响本轮", () => {
    const given = new Date(2026, 11, 20, 8, 0, 0);
    const r = run(formulas({
      A1: "RAND()",
      A2: "YEAR(TODAY())",
      A3: "HOUR(NOW())",
    }), {
      now: given,
      random: () => {
        given.setFullYear(2030);
        given.setHours(23);
        return 0.5;
      },
    });
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(0.5);
    expect(valueOf(r, "A2")?.value).toBe(2026);
    expect(valueOf(r, "A3")?.value).toBe(8);
  });

  test("RAND 独立抽取，同格被引用只抽一次（备忘）", () => {
    const r = run(formulas({
      A1: "RAND()",
      A2: "A1+A1",
      A3: "RAND()+RAND()",
      A4: "_xlfn.RAND()",
    }), { random: seqRandom([0.25, 0.1, 0.2, 0.75]) });
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(0.25);
    // A1 只抽一次，A2 是同一值的两倍。
    expect(valueOf(r, "A2")?.value).toBe(0.5);
    // 同一公式里两次 RAND 各抽一次。
    expect(valueOf(r, "A3")?.value).toBeCloseTo(0.3, 12);
    expect(valueOf(r, "A4")?.value).toBe(0.75);
  });

  test("RANDBETWEEN 边界、负区间与参数截断", () => {
    const r = run(formulas({
      A1: "RANDBETWEEN(1,6)",
      A2: "RANDBETWEEN(1,6)",
      A3: "RANDBETWEEN(-3,-1)",
      A4: "RANDBETWEEN(1.9,5.9)",
      A5: "RANDBETWEEN(7,7)",
    }), { random: seqRandom([0, 0.999999, 0.5, 0.999999, 0.42]) });
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(1);
    expect(valueOf(r, "A2")?.value).toBe(6);
    expect(valueOf(r, "A3")?.value).toBe(-2);
    // 参数向零截断为 1 与 5，抽近 1 得上限 5。
    expect(valueOf(r, "A4")?.value).toBe(5);
    expect(valueOf(r, "A5")?.value).toBe(7);
  });

  test("参数个数不合与下限大于上限", () => {
    const r = run(formulas({
      A1: "TODAY(1)",
      A2: "NOW(1)",
      A3: "RAND(1)",
      A4: "RANDBETWEEN(1)",
      A5: "RANDBETWEEN(1,2,3)",
      A6: "RANDBETWEEN(6,1)",
    }), { now: NOW, random: seqRandom([]) });
    for (const ref of ["A1", "A2", "A3", "A4", "A5"]) {
      expect(valueOf(r, ref)?.error).toBe("#VALUE!");
    }
    expect(valueOf(r, "A6")?.error).toBe("#NUM!");
  });

  test("注入随机源回 [0,1) 之外明示 #NUM! 不钳制", () => {
    for (const bad of [1, -0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const r = run(formulas({ A1: "RAND()", A2: "RANDBETWEEN(1,6)" }), {
        random: () => bad,
      });
      expect(valueOf(r, "A1")?.error).toBe("#NUM!");
      expect(valueOf(r, "A2")?.error).toBe("#NUM!");
    }
  });

  test("惰性分支不抽取，定义名里的易失函数照常", () => {
    const r = run(formulas({
      A1: "IF(FALSE,RAND(),7)",
      A2: "RAND()",
      A3: "抽签",
      A4: "YEAR(今天)",
    }), { now: NOW, random: seqRandom([0.3, 0.6]) }, [
      { name: "抽签", formula: "RANDBETWEEN(10,19)" },
      { name: "今天", formula: "TODAY()" },
    ]);
    expect(r.errors).toEqual([]);
    expect(valueOf(r, "A1")?.value).toBe(7);
    // A1 未抽，A2 拿到序列第一个。
    expect(valueOf(r, "A2")?.value).toBe(0.3);
    expect(valueOf(r, "A3")?.value).toBe(16);
    expect(valueOf(r, "A4")?.value).toBe(2026);
  });

  test("缺省系统时钟与随机源", () => {
    const before = new Date();
    const r = run(formulas({
      A1: "TODAY()",
      A2: "NOW()>=TODAY()",
      A3: "RAND()",
      A4: "RANDBETWEEN(1,6)",
    }));
    const after = new Date();
    expect(r.errors).toEqual([]);
    const today = valueOf(r, "A1")?.value as number;
    // 与求值前后本地日期之一对齐（跨午夜亦然）。
    const serialOf = (d: Date) => run(
      formulas({ A1: `DATE(${d.getFullYear()},${d.getMonth() + 1},${d.getDate()})` }),
    ).sheets[0]?.cells[0]?.value;
    expect([serialOf(before), serialOf(after)]).toContain(today);
    expect(valueOf(r, "A2")?.value).toBe(true);
    const rand = valueOf(r, "A3")?.value as number;
    expect(rand).toBeGreaterThanOrEqual(0);
    expect(rand).toBeLessThan(1);
    const between = valueOf(r, "A4")?.value as number;
    expect(Number.isInteger(between)).toBe(true);
    expect(between).toBeGreaterThanOrEqual(1);
    expect(between).toBeLessThanOrEqual(6);
  });

  test("now 不合法抛错，透视接线认注入时钟", () => {
    expect(() => run(formulas({ A1: "TODAY()" }), {
      now: new Date("不是日期"),
    })).toThrow("now 不是合法日期");
    const p = pivotWorkbook(
      [{
        name: "表1",
        cells: [
          { ref: "A1", value: "类别" },
          { ref: "B1", value: "年份" },
          { ref: "A2", value: "甲" },
          { ref: "B2", value: 0, formula: "YEAR(TODAY())" },
          { ref: "A3", value: "甲" },
          { ref: "B3", value: 0, formula: "RANDBETWEEN(1,1)" },
        ],
      }],
      "表1",
      { rowField: "类别", valueField: "年份", agg: "sum" },
      [], [], { now: NOW, random: seqRandom([0.5]) },
    );
    expect(p.rowKeys).toEqual(["甲"]);
    expect(p.cells).toEqual([[2027]]);
    expect(p.rowTotals).toEqual([2027]);
    expect(p.grandTotal).toBe(2027);
  });

  test("xlsx 接线：evaluateXlsxBuffer/pivotXlsxBuffer 透传选项", () => {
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
        data: `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`
          + `<row r="1"><c r="A1" t="inlineStr"><is><t>类别</t></is></c><c r="B1" t="inlineStr"><is><t>值</t></is></c></row>`
          + `<row r="2"><c r="A2" t="inlineStr"><is><t>甲</t></is></c><c r="B2"><f>YEAR(TODAY())</f><v>0</v></c></row>`
          + `<row r="3"><c r="A3"><f>RAND()</f><v>0</v></c><c r="B3"><f>RANDBETWEEN(10,19)</f><v>0</v></c></row>`
          + `</sheetData></worksheet>`,
      },
    ]);
    const r = evaluateXlsxBuffer(buf, {
      now: NOW, random: seqRandom([0.25, 0.99]),
    });
    expect(r.errors).toEqual([]);
    const val = (ref: string) =>
      r.sheets[0]?.cells.find((c) => c.ref === ref)?.value;
    expect(val("B2")).toBe(2026);
    expect(val("A3")).toBe(0.25);
    expect(val("B3")).toBe(19);
    const p = pivotXlsxBuffer(
      buf, "S",
      { rowField: "类别", valueField: "值", agg: "sum" },
      { now: NOW, random: seqRandom([0.1, 0.2]) },
    );
    // 透视含第 3 行：B3 的 RANDBETWEEN 抽 0.2 得 12，
    // 总计 2026+12，证明选项透传到透视求值。
    expect(p.grandTotal).toBe(2038);
  });
});
