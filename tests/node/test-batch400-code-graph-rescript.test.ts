// 第 400 批守卫：代码图谱跨语言第三十三步 ReScript（本地假仓库）。
// 覆盖：module/module type/type/exception/let/external 定义、
// open/include/module 别名导入边、注释/字符串/模板不误报、
// 标签/成员/属性引用口径、管道调用、inspect code 收
// .res/.resi、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "open Belt", // 1
  "include Util", // 2
  "module List = Belt.List", // 3
  "let limit = 3", // 4
  "type widget = {size: int, label: string}", // 5
  "type color =", // 6
  "  | Red", // 7
  "  | Blue(int)", // 8
  "module Inner = {", // 9
  "  let assist = (value) => value + limit", // 10
  '  let name = "inner"', // 11
  "}", // 12
  "let double = x => x * 2", // 13
  "let render = (w: widget) => {", // 14
  "  let text = Inner.assist(w.size)", // 15
  "  text", // 16
  "}", // 17
  "let build = () => {", // 18
  "  let items = [1, 2]->List.map(double)", // 19
  "  let c = Blue(limit)", // 20
  "  limit->double", // 21
  "}", // 22
  "exception Bad(string)", // 23
  '@val external log: string => unit = "console.log"', // 24
].join("\n");

describe("第400批 code graph ReScript", () => {
  test("类型/模块/函数/常量定义与默认导出", () => {
    const f = parseFileSymbols("src/Widget.res", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("const:limit")).toMatchObject({ exported: true, line: 4 });
    expect(byNameKind.get("type:widget")).toMatchObject({ exported: true, line: 5 });
    expect(byNameKind.get("type:color")).toMatchObject({ exported: true, line: 6 });
    expect(byNameKind.get("class:Inner")).toMatchObject({ exported: true, line: 9 });
    // module 内声明照登记。
    expect(byNameKind.get("function:assist")).toMatchObject({ exported: true, line: 10 });
    expect(byNameKind.get("const:name")).toMatchObject({ exported: true, line: 11 });
    expect(byNameKind.get("function:double")).toMatchObject({ exported: true, line: 13 });
    expect(byNameKind.get("function:render")).toMatchObject({ exported: true, line: 14 });
    expect(byNameKind.get("function:build")).toMatchObject({ exported: true, line: 18 });
    expect(byNameKind.get("class:Bad")).toMatchObject({ exported: true, line: 23 });
    expect(byNameKind.get("function:log")).toMatchObject({ exported: true, line: 24 });
    // 构造器、字段标签、参数、局部变量不登记定义。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("Red");
    expect(names).not.toContain("Blue");
    expect(names).not.toContain("size");
    expect(names).not.toContain("label");
    expect(names).not.toContain("value");
    expect(names).not.toContain("w");
    expect(names).not.toContain("items");
    expect(names).not.toContain("text");
  });

  test("导入边：open/include/module 别名", () => {
    const f = parseFileSymbols("src/Widget.res", MAIN);
    expect(f.imports).toHaveLength(3);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("Belt")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [{ imported: "Belt", local: "Belt" }],
    });
    expect(bySpec.get("Util")).toMatchObject({
      external: true, resolvedFile: null, reexport: true,
      names: [{ imported: "Util", local: "Util" }],
    });
    expect(bySpec.get("Belt.List")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [{ imported: "List", local: "List" }],
    });
  });

  test("引用：成员/标签不计，限定段与管道计", () => {
    const f = parseFileSymbols("src/Widget.res", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    // Inner.assist 成员名不计，限定段 Inner 计。
    expect(refs("assist")).toEqual([]);
    expect(refs("Inner").map((r) => r.line)).toEqual([15]);
    expect(refs("List").map((r) => r.line)).toEqual([19]);
    expect(refs("double")).toEqual([
      expect.objectContaining({ line: 19, call: false, enclosing: "build" }),
      // 管道 -> double 计调用。
      expect.objectContaining({ line: 21, call: true, enclosing: "build" }),
    ]);
    expect(refs("limit").map((r) => r.line)).toEqual([10, 20, 21]);
    expect(refs("widget").map((r) => r.line)).toEqual([14]);
    expect(refs("size")).toEqual([]);
    expect(refs("label")).toEqual([]);
    expect(refs("Belt")).toEqual([]);
  });

  test("变体：module type/let rec and/属性/标签参数/JSX", () => {
    const f = parseFileSymbols("src/Variants.res", [
      "module type Renderable = {",
      "  let render: widget => string",
      "}",
      "type widget = {size: int}",
      "let rec fact = n => n <= 1 ? 1 : n * fact(n - 1)",
      "and helper = (x) => x + 1",
      "@react.component",
      "let make = (~size, ~label=?) => {",
      "  let total = helper(~size)",
      "  <Widget size={total} label={label} />",
      "}",
      "let shade = #red",
    ].join("\n"));
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("interface:Renderable")).toMatchObject({ exported: true });
    expect(byNameKind.get("type:widget")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:fact")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:helper")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:make")).toMatchObject({ exported: true });
    expect(byNameKind.get("const:shade")).toMatchObject({ exported: true });
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("size");
    expect(names).not.toContain("label");
    expect(names).not.toContain("total");
    // module type 内签名 render 不登记、widget 类型照计引用。
    expect(f.refs.filter((r) => r.name === "widget")).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "helper")).toEqual([
      expect.objectContaining({ call: true, enclosing: "make" }),
    ]);
    // JSX 属性名 size/label 不计引用。
    expect(f.refs.filter((r) => r.name === "size")).toEqual([]);
    expect(f.refs.filter((r) => r.name === "label")).toEqual([]);
  });

  test("注释/字符串/模板不误报", () => {
    const f = parseFileSymbols("src/A.res", [
      "let limit = 3", // 1
      "let assist = (value) => value", // 2
      "let run = () => {", // 3
      "  /* assist limit /* nested assist */ still comment */", // 4
      '  let a = "assist limit"', // 5
      "  let b = `assist ${limit}`", // 6
      "  assist(limit)", // 7
      "}",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ line: 7, call: true, enclosing: "run" }),
    ]);
    expect(f.refs.filter((r) => r.name === "limit").map((r) => r.line))
      .toEqual([7]);
  });

  test("导入变体：注释与字符串不算，open! 与嵌套 open", () => {
    const f = parseFileSymbols("src/Main.res", [
      "/* open Fake */",
      'let text = "open AlsoFake"',
      "open! Belt.Array",
      "module Inner = {",
      "  open Js.Dict",
      "  let value = 1",
      "}",
    ].join("\n"));
    expect(f.imports).toHaveLength(2);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("Belt.Array")).toMatchObject({
      external: true, names: [{ imported: "Array", local: "Array" }],
    });
    expect(bySpec.get("Js.Dict")).toMatchObject({
      external: true, names: [{ imported: "Dict", local: "Dict" }],
    });
    expect(f.defs.map((d) => d.name)).toContain("value");
  });

  test("同名只登记首个，函数内局部不登记", () => {
    const f = parseFileSymbols("src/A.res", [
      "let assist = () => 1",
      "let assist = (x) => x",
      "let run = () => {",
      "  let localValue = assist()",
      "  localValue",
      "}",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "assist")).toHaveLength(1);
    expect(f.defs.map((d) => d.name)).not.toContain("localValue");
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ call: true, enclosing: "run" }),
    ]);
  });

  test(".resi 接口声明照登记", () => {
    const f = parseFileSymbols("src/Widget.resi", [
      "type widget",
      "let limit: int",
      "let render: widget => string",
      "module Inner: {",
      "  let assist: int => int",
      "}",
    ].join("\n"));
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("type:widget")).toMatchObject({ exported: true });
    expect(byNameKind.get("const:limit")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:render")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Inner")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:assist")).toMatchObject({ exported: true });
  });

  test("谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/Widget.res", [
      "open Belt",
      "let assist = () => 1",
      "let render = () => assist()",
    ].join("\n"));
    graph.upsertFile("src/Helper.res", "let assist = () => 2");
    const callers = graph.callersOf("assist").map((c) => c.enclosing);
    expect(callers).toContain("render");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("assist")).toHaveLength(2);
    // 无 bsconfig 源码目录映射：导入边 external，不猜解析。
    expect(restored.importsOf("src/Widget.res")
      .find((i) => i.specifier === "Belt"))
      .toMatchObject({ external: true, resolvedFile: null, inIndex: null });
  });

  test("其余扩展名仍明示拒绝，inspect code 收 .res/.resi", async () => {
    expect(() => parseFileSymbols("a.wasm", "let main = 1"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "let main = 1"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-rescript-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "Widget.res"), MAIN);
      writeFileSync(join(dir, "Extra.resi"), "let assist2: int => int");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
      expect(out).toContain("Extra.resi");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
