// 第 350 批守卫：代码图谱跨语言第九步 Scala（本地假仓库）。
// 覆盖：类/trait/object/枚举/type/def/given/顶层与 final val
// 定义与默认可见导出标记、import 花括号/别名/通配/given 与
// export 再导出、引用与谁调用谁（this/super 计、w. 成员/
// 命名参数标签/注解名不计）、嵌套块注释/三引号与插值字符串/
// 符号字面量不误报、extension 同行 def 与反引号标识符、
// inspect code 收 .scala、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "package example",
  "type Handler = () => Unit",
  "trait Renderable {",
  "  def render(): Unit",
  "}",
  "enum Mode {",
  "  case Fast, Slow",
  "}",
  "case class Widget(size: Int) extends Renderable {",
  "  final val maxSize: Int = 10",
  "  var count = 0",
  "  def render(): Unit =",
  "    helper(size = size)",
  "  private def helper(size: Int): Unit = ()",
  "}",
  "object Widget {",
  "  def make(): Widget = Widget(10)",
  "}",
  "given defaultMode: Mode = Mode.Fast",
  "val defaultWidget: Widget = Widget.make()",
  "def makeWidget(): Widget =",
  "  Widget.make()",
].join("\n");

const MAIN = [
  "import scala.collection.mutable",
  "import example.{Widget, Mode => M, Hidden => _, given}",
  "import example.util.*",
  "import example.Runner as Run",
  "export example.Shared",
  "// import example.Fake 在注释里不算",
  "val runner = Run()",
  'val s = "helper 在字符串里不算"',
  "// helper 在注释里不算",
  "val w = Widget(1)",
  "val m = M.Fast",
  "w.render()",
].join("\n");

describe("batch350 code graph scala", () => {
  test("定义解析：type/trait/枚举/类/def/given/顶层与 final val 和导出标记", () => {
    const f = parseFileSymbols("src/Widget.scala", WIDGET);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ["Handler", "type", true],
      ["Renderable", "interface", true],
      ["render", "method", true],
      ["Mode", "enum", true],
      ["Widget", "class", true],
      ["maxSize", "const", true],
      ["render", "method", true],
      ["helper", "method", false],
      ["Widget", "class", true],
      ["make", "method", true],
      ["defaultMode", "const", true],
      ["defaultWidget", "const", true],
      ["makeWidget", "function", true],
    ]);
  });

  test("import 花括号/别名/通配/given 与 export：无包映射不猜本地文件", () => {
    const f = parseFileSymbols("src/Main.scala", MAIN);
    expect(f.imports.map((i) => [i.specifier, i.external, i.resolvedFile, i.names, i.reexport])).toEqual([
      ["scala.collection.mutable", true, null, [{ imported: "mutable", local: "mutable" }], false],
      ["example.{Widget, Mode => M, Hidden => _, given}", true, null,
        [{ imported: "Widget", local: "Widget" }, { imported: "Mode", local: "M" }], false],
      ["example.util.*", true, null, [], false],
      ["example.Runner as Run", true, null, [{ imported: "Runner", local: "Run" }], false],
      ["example.Shared", true, null, [{ imported: "Shared", local: "Shared" }], true],
    ]);
  });

  test("引用与谁调用谁：裸调用计、命名参数标签不计、字符串注释不误报", () => {
    const g = new CodeGraph();
    g.syncFiles({ "src/Widget.scala": WIDGET, "src/Main.scala": MAIN });
    expect(g.callersOf("helper").map((c) => [c.file, c.enclosing])).toEqual([
      ["src/Widget.scala", "render"],
    ]);
    expect(g.calleesOf("src/Widget.scala", "render")).toEqual(["helper"]);
    expect(g.referencesOf("Run").filter((r) => r.file === "src/Main.scala")).toHaveLength(1);
    expect(g.referencesOf("render").filter((r) => r.file === "src/Main.scala")).toHaveLength(0);
    // size 是构造器参数未登记，命名参数标签 size = 也不冒充引用。
    expect(g.referencesOf("size")).toHaveLength(0);
  });

  test("this/super 调用计引用，点方法/标签/注解名不冒充", () => {
    const src = [
      "class A {",
      "  @deprecated def run(): Unit = {",
      "    this.helper()",
      "    super.helper()",
      "    w.helper()",
      "    helper(size = 1)",
      "    val size = 2",
      "  }",
      "  def helper(): Unit = ()",
      "  def helper(size: Int): Unit = ()",
      "}",
    ].join("\n");
    const f = parseFileSymbols("src/A.scala", src);
    expect(f.refs.filter((r) => r.name === "helper").map((r) => [r.line, r.call, r.enclosing]))
      .toEqual([
        [3, true, "run"], [4, true, "run"], [6, true, "run"],
      ]);
    expect(f.refs.filter((r) => r.name === "size")).toHaveLength(0);
    expect(f.refs.filter((r) => r.name === "deprecated")).toHaveLength(0);
  });

  test("extension 同行 def 认、反引号标识符按裸名登记、运算符 def 不冒充", () => {
    const src = [
      "extension (w: Widget) def describe: String = helper()",
      "def `type`(): Unit = ()",
      "def +(other: Int): Int = other",
      "def helper(): String = \"x\"",
    ].join("\n");
    const f = parseFileSymbols("src/A.scala", src);
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["describe", "method"],
      ["type", "function"],
      ["helper", "function"],
    ]);
    expect(f.refs.filter((r) => r.name === "helper")).toHaveLength(1);
  });

  test("嵌套块注释/三引号与插值字符串/符号字面量不误报", () => {
    const src = [
      "class A {",
      "  /* 外层 /* helper 在嵌套注释里 */ 仍在注释 helper */",
      "  def run(): Unit = {",
      '    val a = """',
      "    helper 在三引号字符串里不算",
      '    """',
      '    val b = s"值 $helper 在插值洞里整段剥离"',
      "    val c = 'helper",
      "    val d = 'x'",
      "    helper()",
      "  }",
      "  def helper(): Unit = ()",
      "}",
    ].join("\n");
    const f = parseFileSymbols("src/A.scala", src);
    expect(f.defs.map((d) => d.name)).toEqual(["A", "run", "helper"]);
    expect(f.refs.filter((r) => r.name === "helper")).toHaveLength(1);
  });

  test("sealed trait/opaque type/protected 作用域限定认，枚举 case 不冒充", () => {
    const src = [
      "sealed trait Shape",
      "opaque type Meters = Double",
      "class A {",
      "  protected[example] def hidden(): Unit = ()",
      "  private[this] val secret: Int = 1",
      "}",
      "enum Mode {",
      "  case Fast",
      "}",
    ].join("\n");
    const f = parseFileSymbols("src/A.scala", src);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ["Shape", "interface", true],
      ["Meters", "type", true],
      ["A", "class", true],
      ["hidden", "method", false],
      ["Mode", "enum", true],
    ]);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "class A {}")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "class A {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .scala 文件、状态往返含 Scala 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch350-"));
    try {
      writeFileSync(join(dir, "Widget.scala"), WIDGET);
      const out = await inspectCode(dir, "helper");
      expect(out).toContain("helper");
      expect(out).toContain("Widget.scala");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const g = new CodeGraph();
    g.syncFiles({ "src/Widget.scala": WIDGET });
    const restored = CodeGraph.fromState(g.toState());
    expect(restored.definitionsOf("render")).toHaveLength(2);
    expect(restored.stats().files).toBe(1);
  });
});
