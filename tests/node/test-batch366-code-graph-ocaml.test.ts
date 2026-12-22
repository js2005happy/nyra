// 第 366 批守卫：代码图谱跨语言第十六步 OCaml（本地假仓库）。
// 覆盖：module/module type/class 方法/type/exception/let·and/
// external 定义与默认导出、open/open!/include/module 别名导入
// （无 dune/opam 映射 external）、引用与谁调用谁（应用/管道计
// 调用、限定成员名/标签/多态变体/记录键不计）、嵌套注释/引用
// 字符串/字符字面量/属性不误报、inspect code 收 .ml、其余
// 扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "open Example.Helpers",
  "open! Example.Plain",
  "include Example.Extra",
  "module Alias = Example.Deep",
  "",
  "module type Renderable = sig",
  "  val render : int -> string",
  "end",
  "",
  "type widget = { size : int; label : string }",
  "type 'a box = Box of 'a",
  "exception Bad_widget of string",
  "",
  "let max_size = 10",
  "let format_name size = string_of_int size",
  "",
  "let rec make_widget size =",
  "  { size; label = format_name size }",
  "and helper_widget w = make_widget w.size",
  "",
  "class renderer = object",
  "  method render w = format_name w.size",
  "  method private hidden w = w",
  "end",
  "",
  "module Inner = struct",
  "  let inner_value = 1",
  "end",
  "",
  "let render_widget w =",
  "  let local = make_widget w.size in",
  "  ignore (Helpers.format_widget local);",
  "  ignore (Alias.deep local);",
  "  ignore (local |> helper_widget);",
  "  format_name ~size:max_size",
  "",
  "(* make_widget in comment (* nested *) still comment *)",
  'let caption = "make_widget in string"',
  "let quoted = {|make_widget in quoted|}",
  "let ch = 'x'",
  "let variant = `make_widget",
  'external c_helper : int -> int = "c_helper"',
].join("\n");

describe("第366批 code graph OCaml", () => {
  test("module/type/class/let/external 定义与默认导出", () => {
    const f = parseFileSymbols("src/widget.ml", WIDGET);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Renderable")).toMatchObject({ kind: "interface", exported: true });
    expect(byName.get("widget")).toMatchObject({ kind: "type", exported: true });
    expect(byName.get("box")).toMatchObject({ kind: "type", exported: true });
    expect(byName.get("Bad_widget")).toMatchObject({ kind: "type", exported: true });
    expect(byName.get("max_size")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("format_name")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("make_widget")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("helper_widget")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("renderer")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("render")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("hidden")).toMatchObject({ kind: "method", exported: false });
    expect(byName.get("Inner")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("c_helper")).toMatchObject({ kind: "function", exported: true });
    // module struct 内缩进定义与局部 let 不登记（残余口径）。
    expect(byName.get("inner_value")).toBeUndefined();
    expect(byName.get("local")).toBeUndefined();
  });

  test("类型标注/属性/运算符与模式 let 不冒充定义", () => {
    const f = parseFileSymbols("a.ml", [
      "let count : int = 3",
      "let[@inline] double x = x + x",
      "let add (x : int) : int = x",
      "let ( + ) a b = a",
      "let (a, b) = (1, 2)",
      "type ('a, 'b) pair = 'a * 'b",
      "class virtual shape = object",
      "  method virtual area : float",
      "end",
      "(* open Fake.Module *)",
      "let rec even n = odd n",
      "and odd n = even n",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("count")).toMatchObject({ kind: "const" });
    expect(byName.get("double")).toMatchObject({ kind: "function" });
    expect(byName.get("add")).toMatchObject({ kind: "function" });
    expect(byName.get("pair")).toMatchObject({ kind: "type" });
    expect(byName.get("shape")).toMatchObject({ kind: "class" });
    expect(byName.get("area")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("even")).toMatchObject({ kind: "function" });
    expect(byName.get("odd")).toMatchObject({ kind: "function" });
    expect(f.imports).toHaveLength(0);
  });

  test("open/open!/include/module 别名登记 external 边", () => {
    const f = parseFileSymbols("src/widget.ml", WIDGET);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("Example.Helpers")).toMatchObject({ external: true, resolvedFile: null, line: 1 });
    expect(bySpec.get("Example.Helpers")?.names).toContainEqual({ imported: "Helpers", local: "Helpers" });
    expect(bySpec.get("Example.Plain")?.names).toContainEqual({ imported: "Plain", local: "Plain" });
    expect(bySpec.get("Example.Extra")).toMatchObject({ reexport: true });
    expect(bySpec.get("Example.Deep")?.names).toContainEqual({ imported: "Deep", local: "Alias" });
    // module Inner = struct 是定义不是导入边。
    expect(bySpec.get("struct")).toBeUndefined();
  });

  test("引用：应用/管道计调用，成员名/标签/变体/注释字符串不计", () => {
    const f = parseFileSymbols("src/widget.ml", WIDGET);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    // make_widget：helper_widget 与 render_widget 内两次应用；
    // 注释/字符串/引用字符串/多态变体里的同名不算。
    expect(refs("make_widget")).toHaveLength(2);
    expect(refs("make_widget").filter((r) => r.call)).toHaveLength(2);
    expect(refs("format_name")).toHaveLength(3);
    expect(refs("format_name").filter((r) => r.call)).toHaveLength(3);
    expect(refs("Helpers")).toHaveLength(1);
    expect(refs("format_widget")).toHaveLength(0);
    expect(refs("Alias")).toHaveLength(1);
    expect(refs("helper_widget")).toHaveLength(1);
    expect(refs("helper_widget")[0]?.call).toBe(true);
    expect(refs("max_size")).toHaveLength(1);
  });

  test("谁调用谁：helper_widget 与 render_widget 调用 make_widget", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/widget.ml", WIDGET);
    const callers = graph.callersOf("make_widget");
    expect(callers.map((c) => c.enclosing)).toContain("helper_widget");
    expect(callers.map((c) => c.enclosing)).toContain("render_widget");
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "x <- 1")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "x <- 1"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .ml 文件、状态往返含 OCaml 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-ml-"));
    try {
      writeFileSync(join(dir, "widget.ml"), WIDGET);
      const out = await inspectCode(dir, "make_widget");
      expect(out).toContain("make_widget");
      const graph = new CodeGraph();
      graph.upsertFile("widget.ml", WIDGET);
      const restored = CodeGraph.fromState(graph.toState());
      expect(restored.definitionsOf("make_widget")).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
