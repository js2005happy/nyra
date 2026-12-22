// 第 370 批守卫：代码图谱跨语言第十八步 Julia（本地假仓库）。
// 覆盖：module/export 作用域、struct/abstract/primitive/@enum/
// function/macro/短式/const 定义、同名多方法只登记首个、
// using/import/include 导入、引用与谁调用谁（管道/广播/宏计
// 调用，符号/标签/成员/for 变量不计）、块注释/字符串/字符/
// 转置不误报、inspect code 收 .jl、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "module Widgets",
  "export Widget, make_widget, helper, MAX_SIZE",
  "using LinearAlgebra",
  "import JSON: parse as parse_json",
  "using .Helpers: assist",
  'include("helper.jl")',
  'include(joinpath(@__DIR__, "sub/extra.jl"))',
  "",
  "const MAX_SIZE = 10",
  "abstract type AbstractWidget end",
  "struct Widget <: AbstractWidget",
  "    size::Int",
  "    label::String",
  "    Widget(size) = new(size, helper(size))",
  "end",
  "mutable struct Gadget",
  "    count::Int",
  "end",
  "primitive type Tag 32 end",
  "@enum Color red green blue",
  'helper(size) = "size"',
  "helper(size::Int, label::String) = label",
  "function make_widget(size=MAX_SIZE; label=helper(size))",
  "    local_value = Widget(size)",
  "    return render_widget(local_value)",
  "end",
  "function render_widget(w::Widget)",
  "    x = helper(w.size)",
  "    y = assist(x)",
  "    z = parse_json(x)",
  "    vals = helper.([1, 2])",
  "    piped = w.size |> helper",
  "    sym = :helper",
  "    tagged = format_it(helper = 1)",
  "    member = w.helper",
  "    qualified = Helpers.helper(w.size)",
  "    ch = 'h'",
  "    transposed = matrix' * helper(1)",
  "    return x",
  "end",
  "macro shout(expr)",
  "    return esc(expr)",
  "end",
  "function use_macro()",
  "    @shout helper(1)",
  "end",
  "internal_value = 42",
  "double_it = x -> helper(x)",
  "Base.show(io::IO, w::Widget) = print(io, helper(w.size))",
  "end",
  "# helper in comment",
  'caption = "helper in string"',
].join("\n");

describe("第370批 code graph Julia", () => {
  test("module 内定义与 export 清单导出判定", () => {
    const f = parseFileSymbols("widget.jl", WIDGET);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Widgets")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("MAX_SIZE")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("AbstractWidget")).toMatchObject({ kind: "interface", exported: false });
    expect(byName.get("Widget")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("Gadget")).toMatchObject({ kind: "class", exported: false });
    expect(byName.get("Tag")).toMatchObject({ kind: "type", exported: false });
    expect(byName.get("Color")).toMatchObject({ kind: "enum", exported: false });
    expect(byName.get("helper")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("make_widget")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("render_widget")).toMatchObject({ kind: "function", exported: false });
    expect(byName.get("shout")).toMatchObject({ kind: "function", exported: false });
    expect(byName.get("internal_value")).toMatchObject({ kind: "const", exported: false });
    expect(byName.get("double_it")).toMatchObject({ kind: "function", exported: false });
    expect(byName.get("show")).toMatchObject({ kind: "method", exported: false });
    // struct 字段/@enum 值/局部赋值不登记；同名多方法只登记首个。
    expect(byName.get("size")).toBeUndefined();
    expect(byName.get("label")).toBeUndefined();
    expect(byName.get("red")).toBeUndefined();
    expect(byName.get("local_value")).toBeUndefined();
    expect(f.defs.filter((d) => d.name === "helper")).toHaveLength(1);
    expect(f.defs.filter((d) => d.name === "Widget")).toHaveLength(1);
  });

  test("无 export 清单默认导出/where 短式/泛型声明/运算符不登记", () => {
    const f = parseFileSymbols("a.jl", [
      "helper(x) = x + 1",
      "scale(x::T) where {T} = helper(x)",
      "function generic_op end",
      "generic_op(x) = helper(x)",
      "const LIMIT = 3",
      "Base.:+(a, b) = a",
      "function loop_it(xs)",
      "    total = 0",
      "    for helper in xs",
      "        total += 1",
      "    end",
      "    inner = x -> helper(x)",
      "    return inner(total)",
      "end",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("helper")).toMatchObject({ kind: "function", exported: true, line: 1 });
    expect(byName.get("scale")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("generic_op")).toMatchObject({ kind: "function", line: 3 });
    expect(f.defs.filter((d) => d.name === "generic_op")).toHaveLength(1);
    expect(byName.get("LIMIT")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("loop_it")).toMatchObject({ kind: "function", exported: true });
    // 函数体内局部匿名函数不登记。
    expect(byName.get("inner")).toBeUndefined();
    // helper 引用：scale/generic_op/匿名函数体内三次调用；
    // for 循环变量本身不计。
    const refs = f.refs.filter((r) => r.name === "helper");
    expect(refs).toHaveLength(3);
    expect(refs.filter((r) => r.call)).toHaveLength(3);
  });

  test("using/import/include 导入边", () => {
    const f = parseFileSymbols("widget.jl", WIDGET);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("LinearAlgebra")).toMatchObject({ external: true, resolvedFile: null, line: 3 });
    expect(bySpec.get("LinearAlgebra")?.names).toContainEqual({ imported: "LinearAlgebra", local: "LinearAlgebra" });
    expect(bySpec.get("JSON")).toMatchObject({ external: true, resolvedFile: null });
    expect(bySpec.get("JSON")?.names).toContainEqual({ imported: "parse", local: "parse_json" });
    expect(bySpec.get(".Helpers")).toMatchObject({ external: true, resolvedFile: null });
    expect(bySpec.get(".Helpers")?.names).toContainEqual({ imported: "assist", local: "assist" });
    expect(bySpec.get("helper.jl")).toMatchObject({ external: false, resolvedFile: "helper.jl" });
    expect(bySpec.get("sub/extra.jl")).toMatchObject({ external: false, resolvedFile: "sub/extra.jl" });
  });

  test("多模块 using/相对模块/注释字符串里的 using 不算", () => {
    const f = parseFileSymbols("a.jl", [
      "using Foo, Bar.Baz",
      "using ..Pkg",
      "import Base: show",
      "# using Fake",
      's = "using Fake2"',
      'include("https://example.com/x.jl")',
    ].join("\n"));
    const specs = f.imports.map((i) => i.specifier);
    expect(specs).toEqual(["Foo", "Bar.Baz", "..Pkg", "Base", "https://example.com/x.jl"]);
    expect(f.imports.find((i) => i.specifier === "Bar.Baz")?.names)
      .toContainEqual({ imported: "Baz", local: "Baz" });
    expect(f.imports.find((i) => i.specifier === "Base")?.names)
      .toContainEqual({ imported: "show", local: "show" });
    expect(f.imports.at(-1)).toMatchObject({ external: true, resolvedFile: null });
  });

  test("引用：管道/广播/宏计调用，符号/标签/成员不计", () => {
    const f = parseFileSymbols("widget.jl", WIDGET);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    // helper：内构造器/make_widget 默认值/render_widget 内
    // 直调+广播+管道+转置后直调/use_macro/double_it/Base.show
    // 共九次调用；符号/标签/字段/限定成员/export 行/注释/
    // 字符串里的同名不算。
    expect(refs("helper")).toHaveLength(9);
    expect(refs("helper").filter((r) => r.call)).toHaveLength(9);
    // Widget：make_widget 构造调用 + 两处 ::Widget 标注。
    expect(refs("Widget")).toHaveLength(3);
    expect(refs("Widget").filter((r) => r.call)).toHaveLength(1);
    expect(refs("AbstractWidget")).toHaveLength(1);
    expect(refs("MAX_SIZE")).toHaveLength(1);
    expect(refs("assist")).toHaveLength(1);
    expect(refs("parse_json")).toHaveLength(1);
    expect(refs("render_widget")).toHaveLength(1);
    expect(refs("render_widget")[0]?.call).toBe(true);
    // 宏 @shout 计调用；make_widget 只在 export 与定义行出现。
    expect(refs("shout")).toHaveLength(1);
    expect(refs("shout")[0]?.call).toBe(true);
    expect(refs("make_widget")).toHaveLength(0);
  });

  test("块注释嵌套/三引号字符串/字符字面量不误报", () => {
    const f = parseFileSymbols("a.jl", [
      "helper(x) = x",
      "#= outer helper(1)",
      "   #= inner helper(2) =#",
      "   still comment helper(3) =#",
      'doc = """',
      "helper(4) in triple string",
      '"""',
      "ch = 'x'",
      "val = helper(5) # helper(6)",
    ].join("\n"));
    const refs = f.refs.filter((r) => r.name === "helper");
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ line: 9, call: true });
  });

  test("谁调用谁与 include 相对导入索引内解析", () => {
    const graph = new CodeGraph();
    graph.upsertFile("widget.jl", WIDGET);
    graph.upsertFile("helper.jl", "assist(x) = x");
    const callers = graph.callersOf("helper").map((c) => c.enclosing);
    expect(callers).toContain("make_widget");
    expect(callers).toContain("render_widget");
    expect(callers).toContain("use_macro");
    const edge = graph.importsOf("widget.jl").find((i) => i.specifier === "helper.jl");
    expect(edge?.inIndex).toBe("helper.jl");
    expect(graph.importersOf("helper.jl")).toHaveLength(1);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "int main(void) { return 0; }")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "int main(void) { return 0; }"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .jl 文件、状态往返含 Julia 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-julia-"));
    try {
      writeFileSync(join(dir, "widget.jl"), WIDGET);
      writeFileSync(join(dir, "extra.jl"), "extra_helper(x) = make_widget(x)");
      const out = await inspectCode(dir, "make_widget");
      expect(out).toContain("make_widget");
      expect(out).toContain("widget.jl");
      const graph = new CodeGraph();
      graph.upsertFile("widget.jl", WIDGET);
      const restored = CodeGraph.fromState(graph.toState());
      expect(restored.definitionsOf("make_widget")).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
