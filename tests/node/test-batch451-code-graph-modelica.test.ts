// 第 451 批守卫：代码图谱跨语言第六十二步
// Modelica（本地假仓库）。
// 覆盖：within/import 导入边、顶层与嵌套定义
// （package/model/function/type 短类定义、
// protected 段不导出）、extends 与组件类型计
// 引用、函数调用计调用、组件/参数不登记、
// 注释/字符串不误报、同名按作用域区分、跨文件
// 谁调用谁与状态往返、inspect code 收 .mo、
// 其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "within Examples;", // 1
  "package Circuit", // 2
  "  import SI = Modelica.SIunits;", // 3
  "  import Modelica.Math.sin;", // 4
  "  type Voltage = Real(unit = \"V\");", // 5
  "  connector Pin", // 6
  "    Voltage v;", // 7
  "    flow Real i;", // 8
  "  end Pin;", // 9
  "  partial model TwoPin", // 10
  "    Pin p, n;", // 11
  "    Voltage v;", // 12
  "  equation", // 13
  "    v = p.v - n.v;", // 14
  "  end TwoPin;", // 15
  "  model Resistor", // 16
  "    extends TwoPin;", // 17
  "    parameter Real R = 1;", // 18
  "  equation", // 19
  "    v = R * p.i;", // 20
  "  end Resistor;", // 21
  "  function wave", // 22
  "    input Real t;", // 23
  "    output Real y;", // 24
  "  algorithm", // 25
  "    y := sin(t) + gain(t);", // 26
  "  end wave;", // 27
  "  function gain", // 28
  "    input Real t;", // 29
  "    output Real y;", // 30
  "  algorithm", // 31
  "    y := 2 * t;", // 32
  "  end gain;", // 33
  "protected", // 34
  "  model Hidden", // 35
  "  end Hidden;", // 36
  "  // model Ghost end Ghost; 注释不算", // 37
  "end Circuit;", // 38
].join("\n");

describe("batch451 code graph modelica", () => {
  test("定义与导出", () => {
    const f = parseFileSymbols("src/Circuit.mo", MAIN);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Circuit")).toMatchObject(
      { kind: "class", line: 2, exported: true });
    expect(byName.get("Voltage")).toMatchObject(
      { kind: "type", line: 5, exported: false });
    expect(byName.get("Pin")).toMatchObject(
      { kind: "class", line: 6, exported: false });
    expect(byName.get("TwoPin")).toMatchObject(
      { kind: "class", line: 10, exported: false });
    expect(byName.get("Resistor")).toMatchObject(
      { kind: "class", line: 16, exported: false });
    expect(byName.get("wave")).toMatchObject(
      { kind: "function", line: 22, exported: false });
    expect(byName.get("gain")).toMatchObject(
      { kind: "function", line: 28, exported: false });
    expect(byName.get("Hidden")).toMatchObject(
      { kind: "class", line: 35, exported: false });
    expect(byName.has("Ghost")).toBe(false);
    expect(byName.has("v")).toBe(false);
    expect(byName.has("p")).toBe(false);
    expect(byName.has("R")).toBe(false);
    expect(byName.has("t")).toBe(false);
  });

  test("import 导入边", () => {
    const f = parseFileSymbols("src/Circuit.mo", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 3, specifier: "Modelica.SIunits",
        resolvedFile: null, external: true,
        names: [{ imported: "SIunits", local: "SI" }],
      }),
      expect.objectContaining({
        line: 4, specifier: "Modelica.Math.sin",
        resolvedFile: null, external: true,
        names: [{ imported: "sin", local: "sin" }],
      }),
    ]);
  });

  test("引用口径：extends/组件类型计引用，函数计调用", () => {
    const f = parseFileSymbols("src/Circuit.mo", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("TwoPin")).toEqual([
      expect.objectContaining({ line: 17, call: false, enclosing: "Resistor" }),
    ]);
    expect(ref("Pin")).toEqual([
      expect.objectContaining({ line: 11, call: false, enclosing: "TwoPin" }),
    ]);
    expect(ref("Voltage")).toEqual([
      expect.objectContaining({ line: 7, call: false, enclosing: "Pin" }),
      expect.objectContaining({ line: 12, call: false, enclosing: "TwoPin" }),
    ]);
    expect(ref("gain")).toEqual([
      expect.objectContaining({ line: 26, call: true, enclosing: "wave" }),
    ]);
    // sin 是导入本地名但同属内建词表，引用不计。
    expect(ref("sin")).toEqual([]);
  });

  test("同名定义按作用域区分，短类定义不入栈", () => {
    const f = parseFileSymbols("src/Nested.mo", [
      "package A", // 1
      "  model M", // 2
      "  end M;", // 3
      "end A;", // 4
      "package B", // 5
      "  model M", // 6
      "  end M;", // 7
      "  model Alias = M;", // 8
      "end B;", // 9
      "model Top", // 10
      "end Top;", // 11
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "M")).toHaveLength(2);
    expect(f.defs.find((d) => d.name === "Alias")).toMatchObject(
      { kind: "class", line: 8, exported: false });
    expect(f.defs.find((d) => d.name === "Top")).toMatchObject(
      { kind: "class", line: 10, exported: true });
  });

  test("块注释与字符串不误报", () => {
    const f = parseFileSymbols("src/Noise.mo", [
      "/* model Phantom", // 1
      "   end Phantom; */", // 2
      "model Real1 \"model Mirage end Mirage;\"", // 3
      "  Real x;", // 4
      "equation", // 5
      "  der(x) = 1;", // 6
      "end Real1;", // 7
    ].join("\n"));
    expect(f.defs.map((d) => d.name)).toEqual(["Real1"]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/Circuit.mo", MAIN);
    graph.upsertFile("src/Other.mo", [
      "import Circuit.gain;",
      "model Other",
      "  Real y;",
      "equation",
      "  y = gain(1);",
      "end Other;",
    ].join("\n"));
    expect(graph.definitionsOf("gain")).toHaveLength(1);
    expect(graph.callersOf("gain").map((c) => c.file).sort())
      .toEqual(["src/Circuit.mo", "src/Other.mo"]);
    expect(graph.calleesOf("src/Circuit.mo", "wave"))
      .toEqual(["gain"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("gain")).toHaveLength(1);
  });

  test("拒绝其余扩展名，inspect code 收 .mo", async () => {
    expect(() => parseFileSymbols("a.cad", "module m() {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.cad", "module m() {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch451-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "Circuit.mo"), MAIN);
      expect(await inspectCode(dir, "gain")).toContain("gain");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
