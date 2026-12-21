// 第 397 批守卫：电子表格条件聚合整列/整行全尺寸口径
// （本地假表）。覆盖：认空格条件（"="、""、"<>x"）对
// COUNTIF/COUNTIFS 按概念全尺寸计数（整列 1048576 行、
// 整行 16384 列）、跨表整列/整行已用范围不同时短边补
// 空格对齐、SUMIF/AVERAGEIF/SUMIFS 等求和区在条件区已
// 用范围之外的值照常计入、定义名/交集整列、非空格条件
// 不受影响、尺寸不一致仍明示 #VALUE!。
// 期望值按 Excel 整列/整行口径核定。
import { describe, expect, test } from "bun:test";
import {
  evaluateWorkbook, type SheetInput,
} from "../../src/sheetCalc.ts";

function valueOf(
  r: ReturnType<typeof evaluateWorkbook>, ref: string, sheetName = "汇总",
) {
  return r.sheets.find((s) => s.name === sheetName)
    ?.cells.find((c) => c.ref === ref);
}

function book(
  formulas: Record<string, string>,
  names: { name: string; formula: string }[] = [],
) {
  const sheets: SheetInput[] = [
    {
      name: "数据",
      cells: [
        { ref: "A1", value: "华东" }, { ref: "B1", value: 100 },
        { ref: "A2", value: "华北" }, { ref: "B2", value: 200 },
        { ref: "A3", value: "华东" }, { ref: "B3", value: 300 },
      ],
    },
    {
      name: "乙",
      cells: [
        { ref: "A1", value: "x" }, { ref: "B1", value: 10 },
        { ref: "A2", value: "y" }, { ref: "B2", value: 20 },
        { ref: "A3", value: "z" }, { ref: "B3", value: 30 },
        { ref: "A4", value: "w" }, { ref: "B4", value: 40 },
        { ref: "A5", value: "v" }, { ref: "B5", value: 50 },
      ],
    },
    {
      name: "丙",
      cells: [
        { ref: "A1", value: 1 }, { ref: "B1", value: 2 },
        { ref: "C1", value: 3 }, { ref: "D1", value: 4 },
        { ref: "E1", value: 5 },
      ],
    },
    { name: "空", cells: [] },
    {
      name: "汇总",
      cells: Object.entries(formulas).map(([ref, formula]) => ({
        ref, value: 0, formula,
      })),
    },
  ];
  return evaluateWorkbook(sheets, names);
}

describe("batch397 条件聚合整列/整行全尺寸", () => {
  test("COUNTIF 整列空格条件按全尺寸计数", () => {
    const r = book({
      D1: 'COUNTIF(数据!A:A,"=")',
      D2: 'COUNTIF(数据!A:A,"")',
      D3: 'COUNTIF(数据!A:A,"<>")',
      D4: 'COUNTIF(数据!A:A,"<>华东")',
      D5: 'COUNTIF(数据!A:B,"=")',
    });
    expect(valueOf(r, "D1")?.value).toBe(1048576 - 3);
    expect(valueOf(r, "D2")?.value).toBe(1048576 - 3);
    expect(valueOf(r, "D3")?.value).toBe(3);
    // "<>华东" 含空格在内一切不等于者：全列减 2 个华东。
    expect(valueOf(r, "D4")?.value).toBe(1048576 - 2);
    expect(valueOf(r, "D5")?.value).toBe(2 * 1048576 - 6);
  });

  test("COUNTIF 整行空格条件按全尺寸计数", () => {
    const r = book({
      D1: 'COUNTIF(数据!1:1,"=")',
      D2: 'COUNTIF(数据!1:2,"<>华东")',
      D3: 'COUNTIF(数据!2:2,"<>")',
      D4: 'COUNTIF(丙!1:1,"=")',
    });
    expect(valueOf(r, "D1")?.value).toBe(16384 - 2);
    // 两整行共 32768 格，华东只在 A1。
    expect(valueOf(r, "D2")?.value).toBe(2 * 16384 - 1);
    expect(valueOf(r, "D3")?.value).toBe(2);
    expect(valueOf(r, "D4")?.value).toBe(16384 - 5);
  });

  test("COUNTIFS 空格条件全尺寸与跨表已用范围对齐", () => {
    const r = book({
      D1: 'COUNTIFS(数据!A:A,"=",数据!B:B,"=")',
      D2: 'COUNTIFS(数据!A:A,"=",乙!A:A,"=")',
      D3: 'COUNTIFS(数据!A:A,"<>华东",乙!B:B,"<>10")',
      D4: 'COUNTIFS(数据!A:A,"=",乙!A:A,"x")',
    });
    expect(valueOf(r, "D1")?.value).toBe(1048576 - 3);
    // 两表都空格自第 6 行起（乙已用范围更长）。
    expect(valueOf(r, "D2")?.value).toBe(1048576 - 5);
    // 命中行 2/4/5 与第 6 行起全部空格行。
    expect(valueOf(r, "D3")?.value).toBe(1048576 - 2);
    expect(valueOf(r, "D4")?.value).toBe(0);
  });

  test("SUMIF/AVERAGEIF 求和区在条件区已用范围外的值计入", () => {
    const r = book({
      D1: 'SUMIF(数据!A:A,"=",乙!B:B)',
      D2: 'SUMIF(数据!A:A,"<>华东",乙!B:B)',
      D3: 'AVERAGEIF(数据!A:A,"=",乙!B:B)',
      D4: 'SUMIF(乙!A:A,"=",数据!B:B)',
      D5: 'SUMIF(数据!A:A,"华东",乙!B:B)',
    });
    // 数据 A 列空格在第 4 行起，乙 B4+B5=90。
    expect(valueOf(r, "D1")?.value).toBe(90);
    expect(valueOf(r, "D2")?.value).toBe(20 + 40 + 50);
    expect(valueOf(r, "D3")?.value).toBe(45);
    expect(valueOf(r, "D4")?.value).toBe(0);
    expect(valueOf(r, "D5")?.value).toBe(10 + 30);
  });

  test("SUMIFS/AVERAGEIFS/MINIFS/MAXIFS 跨表整列对齐", () => {
    const r = book({
      D1: 'SUMIFS(乙!B:B,数据!A:A,"=")',
      D2: 'AVERAGEIFS(乙!B:B,数据!A:A,"=")',
      D3: 'MINIFS(乙!B:B,数据!A:A,"=")',
      D4: 'MAXIFS(乙!B:B,数据!A:A,"=")',
      D5: 'SUMIFS(乙!B:B,数据!A:A,"=",乙!A:A,"<>x")',
    });
    expect(valueOf(r, "D1")?.value).toBe(90);
    expect(valueOf(r, "D2")?.value).toBe(45);
    expect(valueOf(r, "D3")?.value).toBe(40);
    expect(valueOf(r, "D4")?.value).toBe(50);
    expect(valueOf(r, "D5")?.value).toBe(90);
  });

  test("整行 SUMIF/AVERAGEIF 跨表已用范围对齐", () => {
    const r = book({
      D1: 'SUMIF(数据!1:1,"=",丙!1:1)',
      D2: 'AVERAGEIF(数据!1:1,"=",丙!1:1)',
      D3: 'SUMIFS(丙!1:1,数据!1:1,"=")',
    });
    // 数据首行空格在 C 列起，丙 C1+D1+E1=12。
    expect(valueOf(r, "D1")?.value).toBe(12);
    expect(valueOf(r, "D2")?.value).toBe(4);
    expect(valueOf(r, "D3")?.value).toBe(12);
  });

  test("定义名与交集整列空格条件", () => {
    const r = book(
      {
        D1: 'COUNTIF(地区列,"=")',
        D2: 'COUNTIF((数据!A:B 数据!B:C),"=")',
        D3: 'COUNTIF((数据!A:A 数据!A1:A10),"=")',
      },
      [{ name: "地区列", formula: "数据!A:A" }],
    );
    expect(valueOf(r, "D1")?.value).toBe(1048576 - 3);
    // 交集为 B:B 整列。
    expect(valueOf(r, "D2")?.value).toBe(1048576 - 3);
    // 交集被显式区域截到 A1:A10，只数区内空格。
    expect(valueOf(r, "D3")?.value).toBe(7);
  });

  test("非空格条件不受全尺寸影响", () => {
    const r = book({
      D1: 'COUNTIF(数据!A:A,"华东")',
      D2: 'COUNTIF(数据!B:B,">150")',
      D3: 'COUNTIF(数据!A:A,"*")',
      D4: 'COUNTIF(数据!A:A,">=0")',
      D5: 'COUNTIFS(数据!A:A,"华东",乙!B:B,">15")',
    });
    expect(valueOf(r, "D1")?.value).toBe(2);
    expect(valueOf(r, "D2")?.value).toBe(2);
    expect(valueOf(r, "D3")?.value).toBe(3);
    expect(valueOf(r, "D4")?.value).toBe(0);
    // 华东在行 1/3，乙 B 行 1 为 10、行 3 为 30。
    expect(valueOf(r, "D5")?.value).toBe(1);
  });

  test("空表整列/整行空格条件", () => {
    const r = book({
      D1: 'COUNTIF(空!A:A,"=")',
      D2: 'COUNTIF(空!1:1,"=")',
      D3: 'COUNTIFS(空!A:A,"=",数据!A:A,"=")',
      D4: 'COUNTIF(空!A:A,"<>")',
    });
    expect(valueOf(r, "D1")?.value).toBe(1048576);
    expect(valueOf(r, "D2")?.value).toBe(16384);
    expect(valueOf(r, "D3")?.value).toBe(1048576 - 3);
    expect(valueOf(r, "D4")?.value).toBe(0);
  });

  test("尺寸不一致仍明示 #VALUE!", () => {
    const r = book({
      D1: 'COUNTIFS(数据!A1:A3,"=",乙!A1:A5,"=")',
      D2: 'COUNTIFS(数据!A:A,"=",乙!A1:A5,"=")',
      D3: 'SUMIFS(乙!B1:B5,数据!A1:A3,"=")',
      D4: 'COUNTIFS(数据!A:A,"=",数据!1:1,"=")',
    });
    expect(valueOf(r, "D1")?.error).toBe("#VALUE!");
    // 整列与显式 5 行概念尺寸不一致。
    expect(valueOf(r, "D2")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D3")?.error).toBe("#VALUE!");
    // 整列与整行概念尺寸不一致。
    expect(valueOf(r, "D4")?.error).toBe("#VALUE!");
  });
});
