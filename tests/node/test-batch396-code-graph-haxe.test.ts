// 第 396 批守卫：代码图谱跨语言第三十一步 Haxe（本地假仓库）。
// 覆盖：class/interface/enum/abstract/typedef 与成员定义
// 及 public/private 导出判定、import/using 导入边、
// 注释/字符串插值/正则字面量不误报、成员/字段标签
// 引用口径、inspect code 收 .hx、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "package app.ui;", // 1
  "import haxe.ds.StringMap;", // 2
  "import app.util.Helper as Util;", // 3
  "import app.model.*;", // 4
  "using StringTools;", // 5
  "class Widget extends Base implements Renderable {", // 6
  "  public static inline var LIMIT:Int = 3;", // 7
  "  public var size:Int;", // 8
  "  var secret:Int;", // 9
  "  public function new(size:Int) { this.size = size; }", // 10
  "  public function render():String { return assist(size) + Util.help(); }", // 11
  "  function assist(value:Int):Int { return value + LIMIT; }", // 12
  "  public static function build():Widget {", // 13
  "    var w = new Widget(LIMIT);", // 14
  "    w.render();", // 15
  "    return w;", // 16
  "  }", // 17
  "}", // 18
  "enum Color { Red; Green; }", // 19
  "typedef Point = { x:Int, y:Int };", // 20
  "abstract Meters(Float) { public function toFloat():Float return this; }", // 21
  "private class Hidden { public function peek():Int return Widget.LIMIT; }", // 22
].join("\n");

describe("第396批 code graph Haxe", () => {
  test("类型/成员定义与 public/private 导出判定", () => {
    const f = parseFileSymbols("src/Widget.hx", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("class:Widget")).toMatchObject({ exported: true, line: 6 });
    expect(byNameKind.get("const:LIMIT")).toMatchObject({ exported: true, line: 7 });
    expect(byNameKind.get("method:render")).toMatchObject({ exported: true, line: 11 });
    // Haxe 成员默认 private：无 public 的 assist 不导出。
    expect(byNameKind.get("method:assist")).toMatchObject({ exported: false, line: 12 });
    expect(byNameKind.get("method:build")).toMatchObject({ exported: true, line: 13 });
    expect(byNameKind.get("enum:Color")).toMatchObject({ exported: true, line: 19 });
    expect(byNameKind.get("type:Point")).toMatchObject({ exported: true, line: 20 });
    expect(byNameKind.get("class:Meters")).toMatchObject({ exported: true, line: 21 });
    expect(byNameKind.get("method:toFloat")).toMatchObject({ exported: true, line: 21 });
    expect(byNameKind.get("class:Hidden")).toMatchObject({ exported: false, line: 22 });
    expect(byNameKind.get("method:peek")).toMatchObject({ exported: true, line: 22 });
    // 字段、枚举构造器、typedef 字段、参数、构造器不登记定义。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("size");
    expect(names).not.toContain("secret");
    expect(names).not.toContain("Red");
    expect(names).not.toContain("Green");
    expect(names).not.toContain("x");
    expect(names).not.toContain("value");
    expect(names).not.toContain("new");
  });

  test("导入边：import/别名/通配/using", () => {
    const f = parseFileSymbols("src/Widget.hx", MAIN);
    expect(f.imports).toHaveLength(4);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("haxe.ds.StringMap")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [{ imported: "StringMap", local: "StringMap" }],
    });
    expect(bySpec.get("app.util.Helper")).toMatchObject({
      external: true, resolvedFile: null,
      names: [{ imported: "Helper", local: "Util" }],
    });
    expect(bySpec.get("app.model.*")).toMatchObject({
      external: true, resolvedFile: null, names: [],
    });
    expect(bySpec.get("StringTools")).toMatchObject({
      external: true, resolvedFile: null,
      names: [{ imported: "StringTools", local: "StringTools" }],
    });
  });

  test("引用：成员不计，限定段与包限定类型计", () => {
    const f = parseFileSymbols("src/Widget.hx", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("assist")).toEqual([
      expect.objectContaining({ line: 11, call: true, enclosing: "render" }),
    ]);
    expect(refs("Util").map((r) => r.line)).toEqual([11]);
    // Widget.LIMIT 的 LIMIT 是成员名不计。
    expect(refs("LIMIT").map((r) => r.line)).toEqual([12, 14]);
    expect(refs("Widget").map((r) => r.line)).toEqual([13, 14, 22]);
    expect(refs("render")).toEqual([]);
    expect(refs("size")).toEqual([]);
    expect(refs("value")).toEqual([]);
    const g = parseFileSymbols("src/Main.hx", [
      "class Main {",
      "  static function main() {",
      "    var m = new haxe.ds.StringMap();",
      "    var p = {size: 1};",
      "  }",
      "}",
      "import haxe.ds.StringMap;",
    ].join("\n"));
    // 包限定类型末段计引用；对象字面量字段标签不计。
    expect(g.refs.filter((r) => r.name === "StringMap")
      .map((r) => r.line)).toEqual([3]);
    expect(g.refs.filter((r) => r.name === "size")).toEqual([]);
  });

  test("变体：interface/enum abstract/extern/final/typedef/元数据/#if", () => {
    const f = parseFileSymbols("src/Variants.hx", [
      "interface Renderable { public function render():String; }",
      "enum abstract Level(Int) { var Low = 0; var High = 1; }",
      "extern class Native { public static function init():Void; }",
      "final class Sealed { }",
      "class Widget { }",
      "typedef Alias = Widget;",
      "@:keep class Kept { }",
      "#if debug",
      "class DebugOnly { public function dump():Void {} }",
      "#end",
      "abstract class Shape { abstract public function area():Float; }",
    ].join("\n"));
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("interface:Renderable")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:render")).toMatchObject({ exported: true });
    expect(byNameKind.get("enum:Level")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Native")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:init")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Sealed")).toMatchObject({ exported: true });
    expect(byNameKind.get("type:Alias")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Kept")).toMatchObject({ exported: true });
    // #if 块内定义照登记、条件不求值。
    expect(byNameKind.get("class:DebugOnly")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:dump")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Shape")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:area")).toMatchObject({ exported: true });
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("Low");
    expect(names).not.toContain("High");
    expect(names).not.toContain("keep");
    expect(names).not.toContain("debug");
    // typedef 别名目标照计引用。
    expect(f.refs.filter((r) => r.name === "Widget")).toHaveLength(1);
  });

  test("注释/字符串插值/正则字面量不误报", () => {
    const f = parseFileSymbols("src/A.hx", [
      "class A {", // 1
      "  public static inline var LIMIT:Int = 3;", // 2
      "  function assist(value:Int):Int { return value; }", // 3
      "  public function run():Int {", // 4
      "    // assist LIMIT comment", // 5
      "    /* assist LIMIT */", // 6
      '    var a = "assist LIMIT";', // 7
      "    var b = 'assist $LIMIT ${assist(1)}';", // 8
      "    var r = ~/assist|LIMIT/gi;", // 9
      "    return assist(LIMIT);", // 10
      "  }",
      "}",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ line: 10, call: true, enclosing: "run" }),
    ]);
    expect(f.refs.filter((r) => r.name === "LIMIT").map((r) => r.line))
      .toEqual([10]);
  });

  test("导入变体：注释与字符串不算，in 别名与 using 通配", () => {
    const f = parseFileSymbols("src/Main.hx", [
      "// import fake.One;",
      'class Main { static var text:String = "import fake.Two;"; }',
      "import app.util.Helper in Util2;",
      "using app.util.*;",
      "import haxe.io.Path;",
    ].join("\n"));
    expect(f.imports).toHaveLength(3);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("app.util.Helper")).toMatchObject({
      external: true, names: [{ imported: "Helper", local: "Util2" }],
    });
    expect(bySpec.get("app.util.*")).toMatchObject({
      external: true, names: [],
    });
    expect(bySpec.get("haxe.io.Path")).toMatchObject({
      external: true, names: [{ imported: "Path", local: "Path" }],
    });
  });

  test("同名只登记首个，函数内局部不登记", () => {
    const f = parseFileSymbols("src/A.hx", [
      "class A {",
      "  public function assist():Int { return 1; }",
      "  public function assist(x:Int):Int { return x; }",
      "  public function run():Int {",
      "    var localVar = assist();",
      "    return localVar;",
      "  }",
      "}",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "assist")).toHaveLength(1);
    expect(f.defs.map((d) => d.name)).not.toContain("localVar");
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ call: true, enclosing: "run" }),
    ]);
  });

  test("谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/Widget.hx", [
      "import haxe.ds.StringMap;",
      "class Widget {",
      "  function assist():Int { return 1; }",
      "  public function render():Int { return assist(); }",
      "}",
    ].join("\n"));
    graph.upsertFile("src/Helper.hx",
      "class Helper { public function assist():Int { return 2; } }");
    const callers = graph.callersOf("assist").map((c) => c.enclosing);
    expect(callers).toContain("render");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("assist")).toHaveLength(2);
    // 无 classpath 映射：导入边 external，索引内不猜解析。
    expect(restored.importsOf("src/Widget.hx")
      .find((i) => i.specifier === "haxe.ds.StringMap"))
      .toMatchObject({ external: true, resolvedFile: null, inIndex: null });
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "class A {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "class A {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .hx 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-haxe-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "Widget.hx"), MAIN);
      writeFileSync(join(dir, "Extra.hx"),
        "class Extra { public function assist2():Int { return 1; } }");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
      expect(out).toContain("Extra.hx");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
