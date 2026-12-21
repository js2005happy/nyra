// 第 387 批守卫：电子表格其余标量函数（本地假表）。
// 覆盖：IFS/SWITCH/CHOOSE 惰性分支、SUBSTITUTE/REPLACE/
// SEARCH 通配、PROPER/CHAR/CODE/UNICHAR/UNICODE/CLEAN、
// NUMBERVALUE 分隔符与百分号、TEXTBEFORE/TEXTAFTER 实例
// 与回退、TYPE/ISNONTEXT/ISREF/ISFORMULA/FORMULATEXT/
// T/N、位运算与 BASE/DECIMAL、DAYS/DAYS360 美式欧式。
// 期望值按 Excel 文档口径核定。
import { describe, expect, test } from "bun:test";
import { evaluateWorkbook, type SheetInput } from "../../src/sheetCalc.ts";

function valueOf(
  r: ReturnType<typeof evaluateWorkbook>, ref: string, sheetName = "表1",
) {
  return r.sheets.find((s) => s.name === sheetName)?.cells.find((c) => c.ref === ref);
}

function run(cells: SheetInput["cells"]) {
  return evaluateWorkbook([{ name: "表1", cells }]);
}

function formulas(map: Record<string, string>): SheetInput["cells"] {
  return Object.entries(map).map(([ref, formula]) => ({
    ref, value: 0, formula,
  }));
}

describe("batch387 其余标量函数", () => {
  test("IFS 惰性、无真条件 #N/A、参数成对", () => {
    const r = run(formulas({
      D1: 'IFS(FALSE,1/0,TRUE,"b",TRUE,1/0)',
      D2: "IFS(FALSE,1)",
      D3: "IFS(TRUE)",
      D4: "IFS(1>2,\"a\",2>1,\"b\")",
      D5: "IFS(TRUE,1,FALSE)",
    }));
    expect(valueOf(r, "D1")?.value).toBe("b");
    expect(valueOf(r, "D2")?.error).toBe("#N/A");
    expect(valueOf(r, "D3")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D4")?.value).toBe("b");
    expect(valueOf(r, "D5")?.error).toBe("#VALUE!");
  });

  test("SWITCH/CHOOSE 惰性、缺省与越界", () => {
    const r = run(formulas({
      D1: 'SWITCH(2,1,1/0,2,"b",1/0)',
      D2: 'SWITCH(9,1,"a","z")',
      D3: 'SWITCH(9,1,"a")',
      D4: 'SWITCH("A","a","hit")',
      D5: 'CHOOSE(2,1/0,"x",1/0)',
      D6: 'CHOOSE(0,"x")',
      D7: 'CHOOSE(3,"x","y")',
      D8: 'CHOOSE(1.9,"x","y")',
    }));
    expect(valueOf(r, "D1")?.value).toBe("b");
    expect(valueOf(r, "D2")?.value).toBe("z");
    expect(valueOf(r, "D3")?.error).toBe("#N/A");
    expect(valueOf(r, "D4")?.value).toBe("hit");
    expect(valueOf(r, "D5")?.value).toBe("x");
    expect(valueOf(r, "D6")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D7")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D8")?.value).toBe("x");
  });

  test("SUBSTITUTE/REPLACE 实例与边界", () => {
    const r = run(formulas({
      D1: 'SUBSTITUTE("aaa","a","b")',
      D2: 'SUBSTITUTE("aaa","a","b",2)',
      D3: 'SUBSTITUTE("hello","","x")',
      D4: 'SUBSTITUTE("aaa","a","b",0)',
      D5: 'SUBSTITUTE("AaA","a","b")',
      D6: 'REPLACE("abcdef",3,2,"XY")',
      D7: 'REPLACE("abc",5,1,"d")',
      D8: 'REPLACE("abc",0,1,"d")',
      D9: 'REPLACE("你好世界",2,1,"x")',
    }));
    expect(valueOf(r, "D1")?.value).toBe("bbb");
    expect(valueOf(r, "D2")?.value).toBe("aba");
    expect(valueOf(r, "D3")?.value).toBe("hello");
    expect(valueOf(r, "D4")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D5")?.value).toBe("AbA");
    expect(valueOf(r, "D6")?.value).toBe("abXYef");
    expect(valueOf(r, "D7")?.value).toBe("abcd");
    expect(valueOf(r, "D8")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D9")?.value).toBe("你x世界");
  });

  test("SEARCH 通配/转义/不分大小写，PROPER/CLEAN", () => {
    const r = run(formulas({
      D1: 'SEARCH("b?d","aBcD")',
      D2: 'SEARCH("~*","a*b")',
      D3: 'SEARCH("c","abcabc",4)',
      D4: 'SEARCH("x","abc")',
      D5: 'SEARCH("","abc",2)',
      D6: "PROPER(\"this is a TITLE\")",
      D7: "PROPER(\"2-way street\")",
      D8: 'CLEAN("a"&CHAR(7)&CHAR(31)&"b")',
    }));
    expect(valueOf(r, "D1")?.value).toBe(2);
    expect(valueOf(r, "D2")?.value).toBe(2);
    expect(valueOf(r, "D3")?.value).toBe(6);
    expect(valueOf(r, "D4")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D5")?.value).toBe(2);
    expect(valueOf(r, "D6")?.value).toBe("This Is A Title");
    expect(valueOf(r, "D7")?.value).toBe("2-Way Street");
    expect(valueOf(r, "D8")?.value).toBe("ab");
  });

  test("CHAR/CODE ANSI 口径与 UNICHAR/UNICODE", () => {
    const r = run(formulas({
      D1: "CHAR(65)",
      D2: "CHAR(128)",
      D3: "CHAR(0)",
      D4: "CHAR(256)",
      D5: 'CODE("A")',
      D6: 'CODE("€")',
      D7: 'CODE("")',
      D8: "UNICHAR(9731)",
      D9: "UNICHAR(0)",
      D10: 'UNICODE("☃")',
      D11: 'UNICODE("")',
    }));
    expect(valueOf(r, "D1")?.value).toBe("A");
    expect(valueOf(r, "D2")?.value).toBe("€");
    expect(valueOf(r, "D3")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D4")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D5")?.value).toBe(65);
    expect(valueOf(r, "D6")?.value).toBe(128);
    expect(valueOf(r, "D7")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D8")?.value).toBe("☃");
    expect(valueOf(r, "D9")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D10")?.value).toBe(9731);
    expect(valueOf(r, "D11")?.error).toBe("#VALUE!");
  });

  test("NUMBERVALUE 分隔符/百分号/空文本/不合法", () => {
    const r = run(formulas({
      D1: 'NUMBERVALUE("2.500,27",",",".")',
      D2: 'NUMBERVALUE("1,000.5")',
      D3: 'NUMBERVALUE("50%")',
      D4: 'NUMBERVALUE("50%%")',
      D5: 'NUMBERVALUE("")',
      D6: 'NUMBERVALUE("-1,234.5")',
      D7: 'NUMBERVALUE("abc")',
      D8: 'NUMBERVALUE("1.2.3")',
      D9: 'NUMBERVALUE("1,5",",",",")',
    }));
    expect(valueOf(r, "D1")?.value).toBe(2500.27);
    expect(valueOf(r, "D2")?.value).toBe(1000.5);
    expect(valueOf(r, "D3")?.value).toBe(0.5);
    expect(valueOf(r, "D4")?.value).toBe(0.005);
    expect(valueOf(r, "D5")?.value).toBe(0);
    expect(valueOf(r, "D6")?.value).toBe(-1234.5);
    expect(valueOf(r, "D7")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D8")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D9")?.error).toBe("#VALUE!");
  });

  test("TEXTBEFORE/TEXTAFTER 实例/大小写/match_end/回退", () => {
    const r = run(formulas({
      D1: 'TEXTBEFORE("a-b-c","-")',
      D2: 'TEXTBEFORE("a-b-c","-",-1)',
      D3: 'TEXTAFTER("a-b-c","-",2)',
      D4: 'TEXTAFTER("aXbXc","x",1,1)',
      D5: 'TEXTBEFORE("abc","x")',
      D6: 'TEXTBEFORE("abc","x",1,0,0,"none")',
      D7: 'TEXTBEFORE("abc","x",1,0,1)',
      D8: 'TEXTAFTER("abc","x",1,0,1)',
      D9: 'TEXTBEFORE("a-b","-",0)',
      D10: 'TEXTAFTER("a-b","",1)',
    }));
    expect(valueOf(r, "D1")?.value).toBe("a");
    expect(valueOf(r, "D2")?.value).toBe("a-b");
    expect(valueOf(r, "D3")?.value).toBe("c");
    expect(valueOf(r, "D4")?.value).toBe("bXc");
    expect(valueOf(r, "D5")?.error).toBe("#N/A");
    expect(valueOf(r, "D6")?.value).toBe("none");
    expect(valueOf(r, "D7")?.value).toBe("abc");
    expect(valueOf(r, "D8")?.value).toBe("");
    expect(valueOf(r, "D9")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D10")?.value).toBe("a-b");
  });

  test("TYPE/ISNONTEXT/ISREF/ISFORMULA/FORMULATEXT/T/N", () => {
    const r = run([
      { ref: "A1", value: 0, formula: "1+2" },
      { ref: "A2", value: "文本" },
      ...formulas({
        D1: "TYPE(5)",
        D2: 'TYPE("x")',
        D3: "TYPE(TRUE)",
        D4: "TYPE(NA())",
        D5: "TYPE(A1:B2)",
        D6: "TYPE(B9)",
        D7: "ISNONTEXT(5)",
        D8: "ISNONTEXT(A2)",
        D9: "ISREF(A1)",
        D10: "ISREF(5)",
        D11: "ISFORMULA(A1)",
        D12: "ISFORMULA(A2)",
        D13: "FORMULATEXT(A1)",
        D14: "FORMULATEXT(A2)",
        D15: "ISFORMULA(5)",
        D16: 'T("x")',
        D17: "T(5)",
        D18: "N(TRUE)",
        D19: 'N("x")',
        D20: "N(5)",
      }),
    ]);
    expect(valueOf(r, "D1")?.value).toBe(1);
    expect(valueOf(r, "D2")?.value).toBe(2);
    expect(valueOf(r, "D3")?.value).toBe(4);
    expect(valueOf(r, "D4")?.value).toBe(16);
    expect(valueOf(r, "D5")?.value).toBe(64);
    expect(valueOf(r, "D6")?.value).toBe(1);
    expect(valueOf(r, "D7")?.value).toBe(true);
    expect(valueOf(r, "D8")?.value).toBe(false);
    expect(valueOf(r, "D9")?.value).toBe(true);
    expect(valueOf(r, "D10")?.value).toBe(false);
    expect(valueOf(r, "D11")?.value).toBe(true);
    expect(valueOf(r, "D12")?.value).toBe(false);
    expect(valueOf(r, "D13")?.value).toBe("=1+2");
    expect(valueOf(r, "D14")?.error).toBe("#N/A");
    expect(valueOf(r, "D15")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D16")?.value).toBe("x");
    expect(valueOf(r, "D17")?.value).toBe("");
    expect(valueOf(r, "D18")?.value).toBe(1);
    expect(valueOf(r, "D19")?.value).toBe(0);
    expect(valueOf(r, "D20")?.value).toBe(5);
  });

  test("位运算移位反向/越界与 BASE/DECIMAL", () => {
    const r = run(formulas({
      D1: "BITAND(5,3)",
      D2: "BITOR(5,3)",
      D3: "BITXOR(5,3)",
      D4: "BITLSHIFT(1,10)",
      D5: "BITRSHIFT(16,2)",
      D6: "BITLSHIFT(16,-2)",
      D7: "BITRSHIFT(16,-2)",
      D8: "BITAND(-1,3)",
      D9: "BITLSHIFT(1,48)",
      D10: "BASE(255,16)",
      D11: "BASE(255,16,4)",
      D12: "BASE(10,2)",
      D13: 'DECIMAL("FF",16)',
      D14: 'DECIMAL("1010",2)',
      D15: 'DECIMAL("2",2)',
      D16: "BASE(-1,16)",
      D17: "BASE(10,37)",
    }));
    expect(valueOf(r, "D1")?.value).toBe(1);
    expect(valueOf(r, "D2")?.value).toBe(7);
    expect(valueOf(r, "D3")?.value).toBe(6);
    expect(valueOf(r, "D4")?.value).toBe(1024);
    expect(valueOf(r, "D5")?.value).toBe(4);
    expect(valueOf(r, "D6")?.value).toBe(4);
    expect(valueOf(r, "D7")?.value).toBe(64);
    expect(valueOf(r, "D8")?.error).toBe("#NUM!");
    expect(valueOf(r, "D9")?.error).toBe("#NUM!");
    expect(valueOf(r, "D10")?.value).toBe("FF");
    expect(valueOf(r, "D11")?.value).toBe("00FF");
    expect(valueOf(r, "D12")?.value).toBe("1010");
    expect(valueOf(r, "D13")?.value).toBe(255);
    expect(valueOf(r, "D14")?.value).toBe(10);
    expect(valueOf(r, "D15")?.error).toBe("#NUM!");
    expect(valueOf(r, "D16")?.error).toBe("#NUM!");
    expect(valueOf(r, "D17")?.error).toBe("#NUM!");
  });

  test("DAYS 与 DAYS360 美式/欧式/反向", () => {
    const r = run(formulas({
      D1: "DAYS(DATE(2024,2,1),DATE(2024,1,1))",
      D2: "DAYS(DATE(2024,1,1),DATE(2024,2,1))",
      D3: "DAYS360(DATE(2024,1,31),DATE(2024,3,31))",
      D4: "DAYS360(DATE(2024,1,29),DATE(2024,1,31))",
      D5: "DAYS360(DATE(2024,1,29),DATE(2024,1,31),TRUE)",
      D6: "DAYS360(DATE(2023,2,28),DATE(2023,3,31))",
      D7: "DAYS360(DATE(2023,2,28),DATE(2023,3,31),TRUE)",
      D8: "DAYS360(DATE(2024,3,31),DATE(2024,1,31))",
      D9: "DAYS360(DATE(2024,1,1),DATE(2025,1,1))",
    }));
    expect(valueOf(r, "D1")?.value).toBe(31);
    expect(valueOf(r, "D2")?.value).toBe(-31);
    expect(valueOf(r, "D3")?.value).toBe(60);
    expect(valueOf(r, "D4")?.value).toBe(2);
    expect(valueOf(r, "D5")?.value).toBe(1);
    expect(valueOf(r, "D6")?.value).toBe(30);
    expect(valueOf(r, "D7")?.value).toBe(32);
    expect(valueOf(r, "D8")?.value).toBe(-60);
    expect(valueOf(r, "D9")?.value).toBe(360);
  });
});
