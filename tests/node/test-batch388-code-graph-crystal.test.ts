// 第 388 批守卫：代码图谱跨语言第二十七步 Crystal（本地假仓库）。
// 覆盖：module/class/struct/enum/alias/record/def/macro/
// getter·property/常量定义与 private 导出判定、require
// 导入边与相对路径解析、注释/heredoc/百分字面量/符号/
// 正则不误报、成员/标签/注解引用口径与命令式调用、
// inspect code 收 .cr、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  'require "json"', // 1
  'require "./helper"', // 2
  'require "../util"', // 3
  'require "./parts/*"', // 4
  "LIMIT = 3", // 5
  "module App", // 6
  "  enum Color", // 7
  "    Red = 1", // 8
  "    Green", // 9
  "  end", // 10
  "  class Widget", // 11
  "    getter title : String", // 12
  "    property count : Int32", // 13
  "    @@total = 0", // 14
  "    def initialize(@title : String, @count = LIMIT)", // 15
  "    end", // 16
  "    def render : String", // 17
  "      assist(title)", // 18
  "    end", // 19
  "    def draw", // 20
  "      puts render", // 21
  "      total = LIMIT + count", // 22
  "    end", // 23
  "    private def secret", // 24
  "      LIMIT", // 25
  "    end", // 26
  "    def self.build : Widget", // 27
  '      new("x", LIMIT)', // 28
  "    end", // 29
  "  end", // 30
  "  struct Point", // 31
  "    getter x : Int32", // 32
  "  end", // 33
  "  alias Handler = Proc(String, String)", // 34
  "  record Size, width : Int32, height : Int32", // 35
  "  def run", // 36
  '    widget = Widget.new("x", LIMIT)', // 37
  "    puts widget.render", // 38
  "    assist LIMIT", // 39
  "    color : Color = Color::Red", // 40
  "    size = Size.new(width: LIMIT, height: 2)", // 41
  "    point = Point.new(1)", // 42
  "    handler = Handler.new { |text| text }", // 43
  "  end", // 44
  "end", // 45
  "def assist(text : String) : String", // 46
  "  text.upcase", // 47
  "end", // 48
  "private def hidden", // 49
  '  assist("x")', // 50
  "end", // 51
].join("\n");

describe("第388批 code graph Crystal", () => {
  test("类型/def/getter/常量定义与 private 导出判定", () => {
    const f = parseFileSymbols("src/main.cr", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("const:LIMIT")).toMatchObject({ exported: true, line: 5 });
    expect(byNameKind.get("class:App")).toMatchObject({ exported: true, line: 6 });
    expect(byNameKind.get("enum:Color")).toMatchObject({ exported: true, line: 7 });
    expect(byNameKind.get("class:Widget")).toMatchObject({ exported: true, line: 11 });
    expect(byNameKind.get("method:title")).toMatchObject({ exported: true, line: 12 });
    expect(byNameKind.get("method:count")).toMatchObject({ exported: true, line: 13 });
    expect(byNameKind.get("method:initialize")).toMatchObject({ exported: true, line: 15 });
    expect(byNameKind.get("method:render")).toMatchObject({ exported: true, line: 17 });
    expect(byNameKind.get("method:secret")).toMatchObject({ exported: false, line: 24 });
    expect(byNameKind.get("method:build")).toMatchObject({ exported: true, line: 27 });
    expect(byNameKind.get("class:Point")).toMatchObject({ exported: true, line: 31 });
    expect(byNameKind.get("type:Handler")).toMatchObject({ exported: true, line: 34 });
    expect(byNameKind.get("class:Size")).toMatchObject({ exported: true, line: 35 });
    expect(byNameKind.get("method:run")).toMatchObject({ exported: true, line: 36 });
    expect(byNameKind.get("function:assist")).toMatchObject({ exported: true, line: 46 });
    expect(byNameKind.get("function:hidden")).toMatchObject({ exported: false, line: 49 });
    // 枚举成员（带值亦然）、类变量、局部变量不登记定义。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("Red");
    expect(names).not.toContain("Green");
    expect(names).not.toContain("total");
    expect(names).not.toContain("widget");
    expect(names).not.toContain("color");
  });

  test("导入边：裸路径 external/相对解析/glob 未展开", () => {
    const f = parseFileSymbols("src/main.cr", MAIN);
    expect(f.imports).toHaveLength(4);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("json")).toMatchObject({
      external: true, resolvedFile: null, reexport: false, names: [],
    });
    expect(bySpec.get("./helper")).toMatchObject({
      external: false, resolvedFile: "src/helper.cr", names: [],
    });
    expect(bySpec.get("../util")).toMatchObject({
      external: false, resolvedFile: "util.cr", names: [],
    });
    expect(bySpec.get("./parts/*")).toMatchObject({
      external: false, resolvedFile: null, names: [],
    });
  });

  test("引用：成员/标签/实例变量不计，限定末段/命令式调用计", () => {
    const f = parseFileSymbols("src/main.cr", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("LIMIT").map((r) => r.line)).toEqual([15, 22, 25, 28, 37, 39, 41]);
    // render：puts render 计引用，widget.render 成员名不计。
    expect(refs("render")).toEqual([
      expect.objectContaining({ line: 21, enclosing: "draw" }),
    ]);
    expect(refs("assist")).toEqual([
      expect.objectContaining({ line: 18, call: true, enclosing: "render" }),
      expect.objectContaining({ line: 39, call: true, enclosing: "run" }),
      expect.objectContaining({ line: 50, call: true, enclosing: "hidden" }),
    ]);
    expect(refs("Widget").map((r) => r.line)).toEqual([27, 37]);
    expect(refs("title").map((r) => r.line)).toEqual([18]);
    expect(refs("count").map((r) => r.line)).toEqual([22]);
    expect(refs("Color").map((r) => r.line)).toEqual([40]);
    expect(refs("Size").map((r) => r.line)).toEqual([41]);
    expect(refs("Point").map((r) => r.line)).toEqual([42]);
    expect(refs("Handler").map((r) => r.line)).toEqual([43]);
  });

  test("变体：abstract/lib/annotation/macro/谓词与 setter/重载只登记首个", () => {
    const f = parseFileSymbols("src/main.cr", [
      "abstract class Shape",
      "  abstract def area : Float64",
      "end",
      "lib LibC",
      "  type TimeT = Int64",
      "  union Value",
      "    int : Int32",
      "  end",
      "  fun helper_c(x : Int32) : Int32",
      "end",
      "annotation Route",
      "end",
      "class Widget",
      "  private getter cache : String",
      "  def ready? : Bool",
      "    true",
      "  end",
      "  def save!",
      "  end",
      "  def limit=(value : Int32)",
      "  end",
      "  def render : String",
      '    "x"',
      "  end",
      "  def render(width : Int32) : String",
      '    "y"',
      "  end",
      "  macro inherited",
      "  end",
      "end",
      "enum Mode; On; Off; end",
      "LIMIT : Int32 = 3",
    ].join("\n"));
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("class:Shape")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:area")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:LibC")).toMatchObject({ exported: true });
    expect(byNameKind.get("type:TimeT")).toMatchObject({ exported: true });
    expect(byNameKind.get("type:Value")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:helper_c")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Route")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:cache")).toMatchObject({ exported: false });
    expect(byNameKind.get("method:ready")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:save")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:limit")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:inherited")).toMatchObject({ exported: true });
    expect(byNameKind.get("enum:Mode")).toMatchObject({ exported: true });
    expect(byNameKind.get("const:LIMIT")).toMatchObject({ exported: true });
    // 重载只登记首个；union 字段不登记。
    expect(f.defs.filter((d) => d.name === "render")).toHaveLength(1);
    expect(f.defs.map((d) => d.name)).not.toContain("int");
    expect(f.defs.map((d) => d.name)).not.toContain("On");
  });

  test("注释/heredoc/百分字面量/符号/正则/插值不误报，除法不误剥", () => {
    const f = parseFileSymbols("a.cr", [
      "LIMIT = 3", // 1
      "def helper", // 2
      "  LIMIT", // 3
      "end", // 4
      "def run", // 5
      "  # helper LIMIT comment", // 6
      '  text = "helper #{LIMIT}"', // 7
      "  words = %w[helper LIMIT]", // 8
      "  sym = :helper", // 9
      "  pattern = /helper|LIMIT/", // 10
      "  ratio = LIMIT / 2", // 11
      "  doc = <<-TEXT", // 12
      "    helper LIMIT", // 13
      "    TEXT", // 14
      "  helper()", // 15
      "  puts LIMIT", // 16
      "end", // 17
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "helper")).toEqual([
      expect.objectContaining({ line: 15, call: true, enclosing: "run" }),
    ]);
    expect(f.refs.filter((r) => r.name === "LIMIT").map((r) => r.line))
      .toEqual([3, 11, 16]);
  });

  test("导入变体：括号/注释与字符串不算/插值不登记", () => {
    const f = parseFileSymbols("src/main.cr", [
      'require("./gadget")',
      '# require "fake"',
      'text = "require \\"alsofake\\""',
      'require "./#{name}"',
      'require "http/server"',
    ].join("\n"));
    expect(f.imports).toHaveLength(2);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("./gadget")).toMatchObject({
      external: false, resolvedFile: "src/gadget.cr",
    });
    expect(bySpec.get("http/server")).toMatchObject({
      external: true, resolvedFile: null,
    });
  });

  test("谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.cr", [
      'require "./helper"',
      "def assist2",
      "end",
      "def run",
      "  assist2()",
      "end",
    ].join("\n"));
    graph.upsertFile("src/helper.cr",
      "def assist2\nend\ndef assist\n  assist2()\nend");
    const callers = graph.callersOf("assist2").map((c) => c.enclosing);
    expect(callers).toContain("run");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("assist2")).toHaveLength(2);
    expect(restored.importsOf("src/main.cr")
      .find((i) => i.specifier === "./helper")?.inIndex)
      .toBe("src/helper.cr");
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "void main() {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "void main() {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .cr 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-crystal-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "main.cr"), MAIN);
      writeFileSync(join(dir, "extra.cr"), "def assist2\nend");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
      expect(out).toContain("extra.cr");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
