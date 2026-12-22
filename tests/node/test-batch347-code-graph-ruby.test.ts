// 第 347 批守卫：代码图谱跨语言第七步 Ruby（本地假仓库）。
// 覆盖：类/模块/def/单例方法/常量/attr 定义与默认导出标记、
// require/require_relative/autoload 导入、引用与谁调用谁
// （self. 计、w. 成员/符号/标签/实例变量不计）、heredoc/%w/
// =begin/__END__/# 注释/字符串不误报、class << self 与
// define_method 不冒充定义、inspect code 收 .rb、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "module Example",
  "  MAX_SIZE = 10",
  "  class Widget < Base",
  "    attr_accessor :size, :name",
  "    def initialize(size)",
  "      @size = size",
  "    end",
  "    def render",
  "      helper(@size)",
  "    end",
  "    def valid?",
  "      true",
  "    end",
  "    def self.create",
  "      new(MAX_SIZE)",
  "    end",
  "    private def helper(x)",
  "      x + 1",
  "    end",
  "  end",
  "end",
  "def make_widget",
  "  Example::Widget.new",
  "end",
  "Point = Struct.new(:x)",
].join("\n");

const MAIN = [
  'require "json"',
  'require_relative "widget"',
  'require_relative "./lib/util.rb"',
  'autoload :Runner, "runner"',
  'autoload :Mode, "./mode"',
  "w = Runner.new",
  's = "helper 在字符串里不算"',
  "# helper 在注释里不算",
  "a = w.render",
  "m = Mode.new",
].join("\n");

describe("batch347 code graph ruby", () => {
  test("定义解析：模块/类/def/单例方法/常量/attr 与默认导出标记", () => {
    const f = parseFileSymbols("src/widget.rb", WIDGET);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ["Example", "class", true],
      ["MAX_SIZE", "const", true],
      ["Widget", "class", true],
      ["size", "method", true],
      ["name", "method", true],
      ["initialize", "method", true],
      ["render", "method", true],
      ["valid", "method", true],
      ["create", "method", true],
      ["helper", "method", false],
      ["make_widget", "function", true],
      ["Point", "const", true],
    ]);
  });

  test("require/require_relative/autoload 导入：无 LOAD_PATH 不猜、相对解析候选补 .rb", () => {
    const f = parseFileSymbols("src/main.rb", MAIN);
    expect(f.imports.map((i) => [i.specifier, i.external, i.resolvedFile, i.names])).toEqual([
      ["json", true, null, []],
      ["./widget", false, "src/widget.rb", []],
      ["./lib/util.rb", false, "src/lib/util.rb", []],
      ["runner", true, null, [{ imported: "Runner", local: "Runner" }]],
      ["./mode", false, "src/mode.rb", [{ imported: "Mode", local: "Mode" }]],
    ]);
  });

  test("引用与谁调用谁：裸调用计、命名空间末段计、字符串注释不误报", () => {
    const g = new CodeGraph();
    g.syncFiles({ "src/widget.rb": WIDGET, "src/main.rb": MAIN });
    expect(g.callersOf("helper").map((c) => [c.file, c.enclosing])).toEqual([
      ["src/widget.rb", "render"],
    ]);
    expect(g.calleesOf("src/widget.rb", "render")).toEqual(["helper"]);
    // Example::Widget 只计末段 Widget，Example 段不计。
    expect(g.referencesOf("Widget")).toHaveLength(1);
    expect(g.referencesOf("Example")).toHaveLength(0);
    expect(g.referencesOf("Runner").filter((r) => r.file === "src/main.rb")).toHaveLength(1);
    expect(g.referencesOf("render")).toHaveLength(0);
  });

  test("self. 调用计引用，点方法/符号/标签/实例变量不冒充", () => {
    const src = [
      "class A",
      "  def run",
      "    h = { helper: 1, other: :helper }",
      "    @helper = 2",
      "    self.helper()",
      "    w.helper()",
      "    helper()",
      "  end",
      "  def helper",
      "    1",
      "  end",
      "end",
    ].join("\n");
    const f = parseFileSymbols("src/a.rb", src);
    expect(f.refs.filter((r) => r.name === "helper").map((r) => [r.line, r.call, r.enclosing]))
      .toEqual([[5, true, "run"], [7, true, "run"]]);
  });

  test("attr 登记方法、class << self 内 def 认、define_method 不冒充定义", () => {
    const src = [
      "class A",
      "  attr_reader :size",
      "  class << self",
      "    def create",
      "      new",
      "    end",
      "  end",
      "  define_method(:helper) { 1 }",
      "  def run",
      "    size",
      "  end",
      "end",
    ].join("\n");
    const f = parseFileSymbols("src/a.rb", src);
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["A", "class"],
      ["size", "method"],
      ["create", "method"],
      ["run", "method"],
    ]);
    expect(f.refs.filter((r) => r.name === "size")).toHaveLength(1);
  });

  test("heredoc/%w/=begin/__END__ 不误报，其后定义照常解析", () => {
    const src = [
      "class A",
      "  def run",
      "    q = <<~SQL",
      "      helper 在 heredoc 里不算",
      "    SQL",
      "    words = %w[helper render]",
      "=begin",
      "helper 在块注释里不算",
      "=end",
      "    helper()",
      "  end",
      "  def helper",
      "    1",
      "  end",
      "end",
      "__END__",
      "helper 在 DATA 里不算",
    ].join("\n");
    const f = parseFileSymbols("src/a.rb", src);
    expect(f.defs.map((d) => d.name)).toEqual(["A", "run", "helper"]);
    expect(f.refs.filter((r) => r.name === "helper")).toHaveLength(1);
  });

  test("移位与字符串插值不误剥，裸调用不冒充定义", () => {
    const src = [
      "class A",
      "  def run",
      "    xs = []",
      "    xs << helper()",
      '    s = "值 #{helper} 在插值洞里整段剥离"',
      "    xs",
      "  end",
      "  def helper",
      "    1",
      "  end",
      "end",
    ].join("\n");
    const f = parseFileSymbols("src/a.rb", src);
    expect(f.defs.map((d) => d.name)).toEqual(["A", "run", "helper"]);
    expect(f.refs.filter((r) => r.name === "helper")).toHaveLength(1);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "class A {}")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "class A {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .rb 文件、状态往返含 Ruby 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch347-"));
    try {
      writeFileSync(join(dir, "widget.rb"), WIDGET);
      const out = await inspectCode(dir, "helper");
      expect(out).toContain("helper");
      expect(out).toContain("widget.rb");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const g = new CodeGraph();
    g.syncFiles({ "src/widget.rb": WIDGET });
    const restored = CodeGraph.fromState(g.toState());
    expect(restored.definitionsOf("render")).toHaveLength(1);
    expect(restored.stats().files).toBe(1);
  });
});
