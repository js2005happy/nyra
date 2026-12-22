// 第 434 批守卫：代码图谱跨语言第五十步 COBOL
// （本地假仓库）。覆盖：PROGRAM-ID/段落/节/常量/
// typedef/ENTRY、COPY 导入边（裸名/库/相对路径/
// REPLACING 跨行）、嵌套 program COMMON、FUNCTION/
// CLASS/INTERFACE/METHOD-ID、DECLARATIVES 与数字
// 段落名、大小写不敏感与同名按作用域、注释/字符串
// 不误报、数据项不冒充定义、跨文件 CALL 谁调用谁
// 与状态往返、inspect code 收 .cob/.cbl/.cpy、其余
// 拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "       IDENTIFICATION DIVISION.", // 1
  "       PROGRAM-ID. PAYROLL.", // 2
  "       DATA DIVISION.", // 3
  "       WORKING-STORAGE SECTION.", // 4
  "       01  MAX-ROWS CONSTANT AS 100.", // 5
  "       01  MONEY-TYPE IS TYPEDEF STRONG PIC S9(7)V99.", // 6
  "       78  TAX-RATE VALUE 0.2.", // 7
  "       01  WS-TOTAL PIC 9(7).", // 8
  "       PROCEDURE DIVISION.", // 9
  "       MAIN-PARA.", // 10
  "           PERFORM CALC-PARA THRU CALC-EXIT", // 11
  "           CALL \"TAXCALC\" USING WS-TOTAL", // 12
  "           GO TO DONE-PARA.", // 13
  "       CALC-PARA.", // 14
  "           ADD 1 TO WS-TOTAL.", // 15
  "       CALC-EXIT.", // 16
  "           EXIT.", // 17
  "       DONE-PARA.", // 18
  "           STOP RUN.", // 19
  "       END PROGRAM PAYROLL.", // 20
].join("\n");

describe("第434批 code graph COBOL", () => {
  test("定义与导出：program/段落/常量/typedef，PERFORM/CALL/GO TO 计调用", () => {
    const f = parseFileSymbols("src/payroll.cob", MAIN);
    const byKey = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byKey.get("class:PAYROLL:2")).toMatchObject({ exported: true });
    expect(byKey.get("const:MAX-ROWS:5")).toMatchObject({ exported: false });
    expect(byKey.get("type:MONEY-TYPE:6")).toMatchObject({ exported: false });
    expect(byKey.get("const:TAX-RATE:7")).toMatchObject({ exported: false });
    expect(byKey.get("function:MAIN-PARA:10")).toMatchObject({ exported: false });
    expect(byKey.get("function:CALC-PARA:14")).toMatchObject({ exported: false });
    expect(f.defs.map((d) => d.name)).not.toContain("WS-TOTAL");
    expect(f.refs.filter((r) => r.name === "CALC-PARA")).toEqual([
      expect.objectContaining({ line: 11, call: true, enclosing: "MAIN-PARA" }),
    ]);
    expect(f.refs.filter((r) => r.name === "CALC-EXIT")).toEqual([
      expect.objectContaining({ line: 11, call: true, enclosing: "MAIN-PARA" }),
    ]);
    expect(f.refs.filter((r) => r.name === "TAXCALC")).toEqual([
      expect.objectContaining({ line: 12, call: true, enclosing: "MAIN-PARA" }),
    ]);
    expect(f.refs.filter((r) => r.name === "DONE-PARA")).toEqual([
      expect.objectContaining({ line: 13, call: true, enclosing: "MAIN-PARA" }),
    ]);
    expect(f.refs.filter((r) => r.name === "PAYROLL")).toEqual([]);
  });

  test("导入：COPY 裸名/库/相对路径/REPLACING 跨行，注释不算", () => {
    const f = parseFileSymbols("src/main.cob", [
      "       IDENTIFICATION DIVISION.",
      "       PROGRAM-ID. MAINPROG.",
      "       DATA DIVISION.",
      "       WORKING-STORAGE SECTION.",
      "           COPY EMP-COPY.",
      "           COPY PAY-COPY IN PAYLIB.",
      "           COPY \"./defs.cpy\".",
      "           COPY",
      "               TAX-COPY",
      "               REPLACING ==:TAG:== BY ==EMP==.",
      "      *> COPY GHOST-COPY.",
      "       PROCEDURE DIVISION.",
      "       MAIN-PARA.",
      "           STOP RUN.",
      "       END PROGRAM MAINPROG.",
    ].join("\n"));
    expect(f.imports).toEqual([
      expect.objectContaining({
        specifier: "EMP-COPY", line: 5, external: true,
        resolvedFile: null, names: [],
      }),
      expect.objectContaining({
        specifier: "PAY-COPY", line: 6, external: true,
        resolvedFile: null, names: [],
      }),
      expect.objectContaining({
        specifier: "./defs.cpy", line: 7, external: false,
        resolvedFile: "src/defs.cpy", names: [],
      }),
      expect.objectContaining({
        specifier: "TAX-COPY", line: 8, external: true,
        resolvedFile: null, names: [],
      }),
    ]);
  });

  test("嵌套 program COMMON 导出、ENTRY 入口", () => {
    const f = parseFileSymbols("src/outer.cob", [
      "       IDENTIFICATION DIVISION.", // 1
      "       PROGRAM-ID. OUTER.", // 2
      "       PROCEDURE DIVISION.", // 3
      "       MAIN-PARA.", // 4
      "           CALL \"INNER\"", // 5
      "           STOP RUN.", // 6
      "       IDENTIFICATION DIVISION.", // 7
      "       PROGRAM-ID. INNER.", // 8
      "       PROCEDURE DIVISION.", // 9
      "       INNER-PARA.", // 10
      "           EXIT PROGRAM.", // 11
      "       ENTRY \"ALT-ENTRY\".", // 12
      "           EXIT PROGRAM.", // 13
      "       END PROGRAM INNER.", // 14
      "       IDENTIFICATION DIVISION.", // 15
      "       PROGRAM-ID. SHARED IS COMMON.", // 16
      "       PROCEDURE DIVISION.", // 17
      "       SHARED-PARA.", // 18
      "           EXIT PROGRAM.", // 19
      "       END PROGRAM SHARED.", // 20
      "       END PROGRAM OUTER.", // 21
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("OUTER")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("INNER")).toMatchObject({ kind: "class", exported: false });
    expect(byName.get("SHARED")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("ALT-ENTRY")).toMatchObject({ kind: "function", exported: true, line: 12 });
    expect(f.refs.filter((r) => r.name === "INNER")).toEqual([
      expect.objectContaining({ line: 5, call: true, enclosing: "MAIN-PARA" }),
    ]);
  });

  test("FUNCTION/CLASS/INTERFACE/METHOD-ID", () => {
    const f = parseFileSymbols("src/oo.cob", [
      "       IDENTIFICATION DIVISION.", // 1
      "       INTERFACE-ID. BASE-CLASS.", // 2
      "       END INTERFACE BASE-CLASS.", // 3
      "       IDENTIFICATION DIVISION.", // 4
      "       CLASS-ID. ACCOUNT INHERITS BASE-CLASS.", // 5
      "       IDENTIFICATION DIVISION.", // 6
      "       METHOD-ID. DEPOSIT.", // 7
      "       PROCEDURE DIVISION.", // 8
      "       DEPOSIT-PARA.", // 9
      "           EXIT METHOD.", // 10
      "       END METHOD DEPOSIT.", // 11
      "       END CLASS ACCOUNT.", // 12
      "       IDENTIFICATION DIVISION.", // 13
      "       FUNCTION-ID. TAXFUNC.", // 14
      "       PROCEDURE DIVISION.", // 15
      "       TAX-PARA.", // 16
      "           EXIT FUNCTION.", // 17
      "       END FUNCTION TAXFUNC.", // 18
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("BASE-CLASS")).toMatchObject({ kind: "interface", exported: true });
    expect(byName.get("ACCOUNT")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("DEPOSIT")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("TAXFUNC")).toMatchObject({ kind: "function", exported: true });
    expect(f.refs.filter((r) => r.name === "BASE-CLASS").map((r) => r.line))
      .toEqual([5]);
  });

  test("节/DECLARATIVES/数字段落名/限定 PERFORM", () => {
    const f = parseFileSymbols("src/sec.cob", [
      "       IDENTIFICATION DIVISION.", // 1
      "       PROGRAM-ID. SECPROG.", // 2
      "       PROCEDURE DIVISION.", // 3
      "       DECLARATIVES.", // 4
      "       ERR-SECTION SECTION.", // 5
      "           USE AFTER STANDARD ERROR PROCEDURE ON EMP-FILE.", // 6
      "       ERR-PARA.", // 7
      "           DISPLAY \"E\".", // 8
      "       END DECLARATIVES.", // 9
      "       MAIN-SECTION SECTION.", // 10
      "       1000-START.", // 11
      "           PERFORM ERR-PARA OF ERR-SECTION", // 12
      "           STOP RUN.", // 13
      "       END PROGRAM SECPROG.", // 14
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("ERR-SECTION")).toMatchObject({ kind: "function", exported: false, line: 5 });
    expect(byName.get("MAIN-SECTION")).toMatchObject({ kind: "function", exported: false, line: 10 });
    expect(byName.get("1000-START")).toMatchObject({ kind: "function", exported: false, line: 11 });
    expect(byName.has("DECLARATIVES")).toBe(false);
    expect(f.refs.filter((r) => r.name === "ERR-PARA")).toEqual([
      expect.objectContaining({ line: 12, call: true, enclosing: "1000-START" }),
    ]);
    expect(f.refs.filter((r) => r.name === "ERR-SECTION").map((r) => r.line))
      .toEqual([12]);
  });

  test("大小写不敏感归一、同名段落按 program 区分只登记首个", () => {
    const f = parseFileSymbols("src/two.cob", [
      "       identification division.", // 1
      "       program-id. first-prog.", // 2
      "       procedure division.", // 3
      "       main-para.", // 4
      "           perform helper-para", // 5
      "           stop run.", // 6
      "       helper-para.", // 7
      "           exit.", // 8
      "       helper-para.", // 9
      "           exit.", // 10
      "       end program first-prog.", // 11
      "       IDENTIFICATION DIVISION.", // 12
      "       PROGRAM-ID. SECOND-PROG.", // 13
      "       PROCEDURE DIVISION.", // 14
      "       HELPER-PARA.", // 15
      "           STOP RUN.", // 16
      "       END PROGRAM SECOND-PROG.", // 17
    ].join("\n"));
    expect(f.defs.filter((d) => d.name.toLowerCase() === "helper-para")
      .map((d) => d.line)).toEqual([7, 15]);
    expect(f.refs.filter((r) => r.name === "helper-para")).toEqual([
      expect.objectContaining({ line: 5, call: true, enclosing: "main-para" }),
    ]);
  });

  test("注释/字符串不误报", () => {
    const f = parseFileSymbols("src/cmt.cob", [
      "       IDENTIFICATION DIVISION.", // 1
      "       PROGRAM-ID. CMTPROG.", // 2
      "       PROCEDURE DIVISION.", // 3
      "       MAIN-PARA.", // 4
      "           DISPLAY \"PERFORM GHOST-PARA *> still string\"", // 5
      "           DISPLAY 'it''s GHOST-PARA'", // 6
      "      *> PERFORM GHOST-PARA", // 7
      "      * PERFORM GHOST-PARA", // 8
      "           PERFORM REAL-PARA *> trailing comment", // 9
      "           STOP RUN.", // 10
      "       GHOST-PARA.", // 11
      "           EXIT.", // 12
      "       REAL-PARA.", // 13
      "           EXIT.", // 14
      "       END PROGRAM CMTPROG.", // 15
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "GHOST-PARA")).toEqual([]);
    expect(f.refs.filter((r) => r.name === "REAL-PARA")).toEqual([
      expect.objectContaining({ line: 9, call: true, enclosing: "MAIN-PARA" }),
    ]);
  });

  test("数据项/文件不冒充定义，USING 参数名不算引用", () => {
    const f = parseFileSymbols("src/data.cob", [
      "       IDENTIFICATION DIVISION.", // 1
      "       PROGRAM-ID. DATAPROG.", // 2
      "       ENVIRONMENT DIVISION.", // 3
      "       INPUT-OUTPUT SECTION.", // 4
      "       FILE-CONTROL.", // 5
      "           SELECT EMP-FILE ASSIGN TO EMPDATA.", // 6
      "       DATA DIVISION.", // 7
      "       FILE SECTION.", // 8
      "       FD  EMP-FILE.", // 9
      "       01  EMP-RECORD.", // 10
      "           05  EMP-NAME PIC X(20).", // 11
      "           88  EMP-OK VALUE \"Y\".", // 12
      "       LINKAGE SECTION.", // 13
      "       01  CALC-PARA PIC 9(4).", // 14
      "       PROCEDURE DIVISION USING CALC-PARA.", // 15
      "       MAIN-PARA.", // 16
      "           PERFORM CALC-PARA", // 17
      "           STOP RUN.", // 18
      "       CALC-PARA.", // 19
      "           EXIT.", // 20
      "       END PROGRAM DATAPROG.", // 21
    ].join("\n"));
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("EMP-FILE");
    expect(names).not.toContain("EMP-RECORD");
    expect(names).not.toContain("EMP-NAME");
    expect(names).not.toContain("EMP-OK");
    expect(f.refs.filter((r) => r.name === "CALC-PARA")).toEqual([
      expect.objectContaining({ line: 17, call: true, enclosing: "MAIN-PARA" }),
    ]);
  });

  test("跨文件 CALL 谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/payroll.cob", MAIN);
    graph.upsertFile("src/taxcalc.cbl", [
      "       IDENTIFICATION DIVISION.",
      "       PROGRAM-ID. TAXCALC.",
      "       PROCEDURE DIVISION.",
      "       TAX-PARA.",
      "           EXIT PROGRAM.",
      "       END PROGRAM TAXCALC.",
    ].join("\n"));
    expect(graph.definitionsOf("TAXCALC")).toHaveLength(1);
    expect(graph.callersOf("TAXCALC").map((c) => c.enclosing))
      .toContain("MAIN-PARA");
    expect(graph.calleesOf("src/payroll.cob", "MAIN-PARA"))
      .toEqual(expect.arrayContaining(["CALC-EXIT", "CALC-PARA", "DONE-PARA", "TAXCALC"]));
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("TAXCALC")).toHaveLength(1);
  });

  test("拒绝其余扩展名，inspect code 收 .cob/.cbl/.cpy", async () => {
    expect(() => parseFileSymbols("a.wasm", "program A; begin end."))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "program A; begin end."))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch434-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "payroll.cob"), MAIN);
      writeFileSync(join(dir, "taxcalc.cbl"), [
        "       IDENTIFICATION DIVISION.",
        "       PROGRAM-ID. TAXCALC.",
        "       PROCEDURE DIVISION.",
        "       TAX-PARA.",
        "           EXIT PROGRAM.",
        "       END PROGRAM TAXCALC.",
      ].join("\n"));
      writeFileSync(join(dir, "defs.cpy"), [
        "       01  COPY-CONST CONSTANT AS 42.",
      ].join("\n"));
      expect(await inspectCode(dir, "TAXCALC")).toContain("TAXCALC");
      expect(await inspectCode(dir, "COPY-CONST")).toContain("COPY-CONST");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
