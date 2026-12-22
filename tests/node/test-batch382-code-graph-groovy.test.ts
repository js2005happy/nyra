// 第 382 批守卫：代码图谱跨语言第二十四步 Groovy（本地假仓库）。
// 覆盖：class/interface/trait/enum/@interface、def 与类型方法、
// 构造器、闭包赋值、顶层/绑定变量与 final 字段定义与默认
// public 导出判定、import/as/static/通配导入边、三引号/
// GString/slashy 字符串不误报、成员/命名参数/注解名引用口径、
// 命令式调用、inspect code 收 .groovy/.gvy、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "package com.example.app",
  "import com.example.lib.Gadget as Gizmo",
  "import static com.example.lib.Util.assist",
  "import com.example.lib.*",
  "def limit = 3",
  "bindingCount = 1",
  "def helper(name) {",
  "  return assist(name)",
  "}",
  "def shout = { String s -> s.toUpperCase() }",
  "class Base {",
  "}",
  "trait Renderable {",
  "  abstract String render()",
  "}",
  "enum Color {",
  "  RED, GREEN",
  "}",
  "class Widget extends Base implements Renderable {",
  "  static final int MAX = 10",
  "  String title",
  "  private int count",
  "  Widget(String title) {",
  "    this.title = title",
  "  }",
  "  String render() {",
  "    return helper(title)",
  "  }",
  "  private def secret() {",
  "    return limit",
  "  }",
  "  def run() {",
  "    def local = helper('x')",
  "    def w = new Widget('a')",
  "    def g = new Gizmo()",
  "    def items = [limit: 1, other: limit]",
  "    helper 'cmd'",
  "    this.render()",
  "    w.render()",
  "    w?.render()",
  "    def ptr = this.&render",
  "    def ptr2 = w.&render",
  '    def s = "helper ${limit} in gstring"',
  "    def t = 'helper in string'",
  "    // helper comment",
  "    def re = /helper \\d+/",
  "    def div = 10 / 2",
  "    shout('hi')",
  "    return local",
  "  }",
  "}",
  "helper('top')",
  "println limit",
].join("\n");

describe("第382批 code graph Groovy", () => {
  test("类/trait/枚举/方法/构造器/闭包/变量定义与默认 public 导出", () => {
    const f = parseFileSymbols("src/main.groovy", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("const:limit")).toMatchObject({ exported: true, line: 5 });
    expect(byNameKind.get("const:bindingCount")).toMatchObject({ exported: true, line: 6 });
    expect(byNameKind.get("function:helper")).toMatchObject({ exported: true, line: 7 });
    expect(byNameKind.get("function:shout")).toMatchObject({ exported: true, line: 10 });
    expect(byNameKind.get("class:Base")).toMatchObject({ exported: true, line: 11 });
    expect(byNameKind.get("interface:Renderable")).toMatchObject({ exported: true, line: 13 });
    expect(byNameKind.get("method:render")).toMatchObject({ exported: true, line: 14 });
    expect(byNameKind.get("enum:Color")).toMatchObject({ exported: true, line: 16 });
    expect(byNameKind.get("class:Widget")).toMatchObject({ exported: true, line: 19 });
    expect(byNameKind.get("const:MAX")).toMatchObject({ exported: true, line: 20 });
    // 构造器与类同名、kind 不同，分别登记。
    expect(byNameKind.get("method:Widget")).toMatchObject({ exported: true, line: 23 });
    expect(byNameKind.get("method:secret")).toMatchObject({ exported: false, line: 29 });
    expect(byNameKind.get("method:run")).toMatchObject({ exported: true, line: 32 });
    // 普通字段、枚举值、局部变量不登记。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("title");
    expect(names).not.toContain("count");
    expect(names).not.toContain("RED");
    expect(names).not.toContain("local");
  });

  test("导入边：as 别名/static 成员登记、通配不登记、package 不算", () => {
    const f = parseFileSymbols("src/main.groovy", MAIN);
    expect(f.imports).toHaveLength(3);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("com.example.lib.Gadget")).toMatchObject({
      external: true, resolvedFile: null,
      names: [{ imported: "Gadget", local: "Gizmo" }],
    });
    expect(bySpec.get("com.example.lib.Util.assist")).toMatchObject({
      external: true, resolvedFile: null,
      names: [{ imported: "assist", local: "assist" }],
    });
    expect(bySpec.get("com.example.lib.*")).toMatchObject({
      external: true, resolvedFile: null, names: [],
    });
  });

  test("引用：成员/安全导航/方法指针/命名键不计，命令式调用计", () => {
    const f = parseFileSymbols("src/main.groovy", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    // helper：方法内直调/局部赋值/命令式/顶层调用计调用；
    // GString、单引号串、注释、slashy 正则里的不计。
    expect(refs("helper").map((r) => r.line)).toEqual([27, 33, 37, 52]);
    expect(refs("helper").every((r) => r.call)).toBe(true);
    expect(refs("helper").find((r) => r.line === 33))
      .toMatchObject({ enclosing: "run" });
    // limit：secret 返回、map 值、println 计；map 键与
    // GString 插值洞不计。
    expect(refs("limit").map((r) => r.line)).toEqual([30, 36, 53]);
    // render：this.render() 与 this.&render 计，
    // w.render()/w?.render()/w.&render 成员名不计。
    expect(refs("render").map((r) => r.line)).toEqual([38, 41]);
    expect(refs("render").find((r) => r.line === 38)).toMatchObject({ call: true });
    expect(refs("render").find((r) => r.line === 41)).toMatchObject({ call: false });
    expect(refs("assist")).toEqual([
      expect.objectContaining({ line: 8, call: true, enclosing: "helper" }),
    ]);
    expect(refs("Widget").map((r) => r.line)).toEqual([34]);
    expect(refs("Gizmo").map((r) => r.line)).toEqual([35]);
    expect(refs("Base").map((r) => r.line)).toEqual([19]);
    expect(refs("Renderable").map((r) => r.line)).toEqual([19]);
    expect(refs("shout")).toEqual([
      expect.objectContaining({ line: 48, call: true, enclosing: "run" }),
    ]);
  });

  test("private/protected 不导出、@interface 与注解行方法", () => {
    const f = parseFileSymbols("a.groovy", [
      "@interface Marker {",
      "  String value() default ''",
      "}",
      "private class Hidden {",
      "}",
      "@Marker",
      "class Shown {",
      "  @Override String toString() { return 'x' }",
      "  protected def guard() { }",
      "  static def make() { return new Shown() }",
      "}",
      "String greet() { return 'hi' }",
      "greet()",
    ].join("\n"));
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("interface:Marker")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:value")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Hidden")).toMatchObject({ exported: false });
    expect(byNameKind.get("class:Shown")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:toString")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:guard")).toMatchObject({ exported: false });
    expect(byNameKind.get("method:make")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:greet")).toMatchObject({ exported: true });
    // 注解名 @Marker 不计引用；new Shown() 计。
    expect(f.refs.filter((r) => r.name === "Marker")).toHaveLength(0);
    expect(f.refs.filter((r) => r.name === "Shown").map((r) => r.line)).toEqual([10]);
    expect(f.refs.filter((r) => r.name === "greet")).toEqual([
      expect.objectContaining({ line: 13, call: true }),
    ]);
  });

  test("三引号/dollar-slashy 整段剥离、除法不误剥", () => {
    const f = parseFileSymbols("a.groovy", [
      "def limit = 4",
      "def helper() { return limit }",
      "def a = '''",
      "helper limit triple single",
      "'''",
      'def b = """',
      "helper ${limit} triple double",
      '"""',
      "def c = $/helper limit/$",
      "def d = limit / 2",
      "def e = 'x' =~ /limit/",
      "helper()",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "helper").map((r) => r.line))
      .toEqual([12]);
    // 除法里的 limit 照计，slashy 正则里的不计。
    expect(f.refs.filter((r) => r.name === "limit").map((r) => r.line))
      .toEqual([2, 10]);
  });

  test("命名参数键不计、展开成员不计、重载同名只登记首个", () => {
    const f = parseFileSymbols("a.groovy", [
      "def limit = 1",
      "def helper(Map opts) { return opts }",
      "def helper(String s) { return s }",
      "class Widget {",
      "  def render() { return 'x' }",
      "  def run(List widgets) {",
      "    widgets*.render()",
      "    return helper(limit: limit)",
      "  }",
      "}",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "helper")).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "render")).toHaveLength(0);
    expect(f.refs.filter((r) => r.name === "limit").map((r) => r.line))
      .toEqual([8]);
    expect(f.refs.filter((r) => r.name === "helper")).toEqual([
      expect.objectContaining({ line: 8, call: true, enclosing: "run" }),
    ]);
  });

  test("注释/字符串里的 import 不算、脚本绑定闭包", () => {
    const f = parseFileSymbols("a.gvy", [
      "// import com.example.Fake",
      "def s = 'import com.example.AlsoFake'",
      "runIt = { x -> x * 2 }",
      "println runIt(21)",
    ].join("\n"));
    expect(f.imports).toHaveLength(0);
    expect(f.defs).toContainEqual(
      expect.objectContaining({ name: "runIt", kind: "function", exported: true }),
    );
    expect(f.refs.filter((r) => r.name === "runIt")).toEqual([
      expect.objectContaining({ line: 4, call: true }),
    ]);
  });

  test("谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.groovy", MAIN);
    graph.upsertFile("src/extra.gvy", "def helper() { }\ndef assist2() { helper('x') }");
    const callers = graph.callersOf("helper").map((c) => c.enclosing);
    expect(callers).toContain("run");
    expect(callers).toContain("assist2");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Widget")).toHaveLength(2);
    expect(restored.definitionsOf("helper")).toHaveLength(2);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "fn helper() void {}")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "fn helper() void {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .groovy/.gvy 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-groovy-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "main.groovy"), MAIN);
      writeFileSync(join(dir, "extra.gvy"), "def assist2() { }");
      const out = await inspectCode(dir, "helper");
      expect(out).toContain("helper");
      expect(out).toContain("main.groovy");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
