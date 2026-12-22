// 第 348 批守卫：代码图谱跨语言第八步 Swift（本地假仓库）。
// 覆盖：类/结构体/协议/枚举/typealias/func/init/顶层与 static
// let·var 定义与 public/open 导出标记、import/@testable/
// @_exported/限定导入、引用与谁调用谁（self/Self/super 计、
// w. 成员/参数标签/属性名不计）、嵌套块注释/多行与原始字符串
// 不误报、extension 内方法与反引号标识符、inspect code 收
// .swift、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "import Foundation",
  "public typealias Handler = () -> Void",
  "public protocol Renderable {",
  "    func render()",
  "}",
  "public enum Mode {",
  "    case fast",
  "}",
  "open class Widget: Renderable {",
  "    public static let maxSize = 10",
  "    var size = 0",
  "    public init(size: Int) {",
  "        self.size = size",
  "    }",
  "    public func render() {",
  "        helper(size: size)",
  "    }",
  "    private func helper(size: Int) {",
  "    }",
  "    class func make() -> Widget {",
  "        Widget(size: maxSize)",
  "    }",
  "}",
  "struct Point {",
  "    var x = 0",
  "}",
  "public let defaultMode = Mode.fast",
  "func makeWidget() -> Widget {",
  "    Widget.make()",
  "}",
].join("\n");

const MAIN = [
  "import Foundation",
  "@testable import ExampleKit",
  "@_exported import SharedKit",
  "import struct ExampleKit.Runner",
  "// import FakeKit 在注释里不算",
  "let runner = Runner()",
  'let s = "helper 在字符串里不算"',
  "// helper 在注释里不算",
  "let w = Widget(size: 1)",
  "w.render()",
].join("\n");

describe("batch348 code graph swift", () => {
  test("定义解析：typealias/协议/枚举/类/func/init/static 与顶层 let 和导出标记", () => {
    const f = parseFileSymbols("src/Widget.swift", WIDGET);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ["Handler", "type", true],
      ["Renderable", "interface", true],
      ["render", "method", false],
      ["Mode", "enum", true],
      ["Widget", "class", true],
      ["maxSize", "const", true],
      ["init", "method", true],
      ["render", "method", true],
      ["helper", "method", false],
      ["make", "method", false],
      ["Point", "class", false],
      ["defaultMode", "const", true],
      ["makeWidget", "function", false],
    ]);
  });

  test("import/@testable/@_exported/限定导入：无模块映射不猜本地文件", () => {
    const f = parseFileSymbols("src/Main.swift", MAIN);
    expect(f.imports.map((i) => [i.specifier, i.external, i.resolvedFile, i.names, i.reexport])).toEqual([
      ["Foundation", true, null, [{ imported: "Foundation", local: "Foundation" }], false],
      ["ExampleKit", true, null, [{ imported: "ExampleKit", local: "ExampleKit" }], false],
      ["SharedKit", true, null, [{ imported: "SharedKit", local: "SharedKit" }], true],
      ["ExampleKit.Runner", true, null, [{ imported: "Runner", local: "Runner" }], false],
    ]);
  });

  test("引用与谁调用谁：裸调用计、参数标签不计、字符串注释不误报", () => {
    const g = new CodeGraph();
    g.syncFiles({ "src/Widget.swift": WIDGET, "src/Main.swift": MAIN });
    expect(g.callersOf("helper").map((c) => [c.file, c.enclosing])).toEqual([
      ["src/Widget.swift", "render"],
    ]);
    expect(g.calleesOf("src/Widget.swift", "render")).toEqual(["helper"]);
    expect(g.referencesOf("Runner").filter((r) => r.file === "src/Main.swift")).toHaveLength(1);
    expect(g.referencesOf("render").filter((r) => r.file === "src/Main.swift")).toHaveLength(0);
    // size 是实例属性未登记，参数标签 size: 也不冒充引用。
    expect(g.referencesOf("size")).toHaveLength(0);
  });

  test("self/Self/super 调用计引用，点方法/标签/属性名不冒充", () => {
    const src = [
      "class A {",
      "    @MainActor func run() {",
      "        self.helper()",
      "        Self.helper()",
      "        super.helper()",
      "        w.helper()",
      "        helper(size: 1)",
      "        let size = 2",
      "    }",
      "    func helper() {}",
      "    func helper(size: Int) {}",
      "    static func helper() {}",
      "}",
    ].join("\n");
    const f = parseFileSymbols("src/A.swift", src);
    expect(f.refs.filter((r) => r.name === "helper").map((r) => [r.line, r.call, r.enclosing]))
      .toEqual([
        [3, true, "run"], [4, true, "run"], [5, true, "run"], [7, true, "run"],
      ]);
    expect(f.refs.filter((r) => r.name === "size")).toHaveLength(0);
    expect(f.refs.filter((r) => r.name === "MainActor")).toHaveLength(0);
  });

  test("extension 内方法认、反引号标识符按裸名登记、闭包不冒充定义", () => {
    const src = [
      "extension Widget {",
      "    func describe() -> String {",
      '        "widget"',
      "    }",
      "}",
      "func `default`() {}",
      "let block = { helper() }",
      "func helper() {}",
    ].join("\n");
    const f = parseFileSymbols("src/A.swift", src);
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["describe", "method"],
      ["default", "function"],
      ["block", "const"],
      ["helper", "function"],
    ]);
    expect(f.refs.filter((r) => r.name === "Widget")).toHaveLength(0);
    expect(f.refs.filter((r) => r.name === "helper")).toHaveLength(1);
  });

  test("嵌套块注释/多行与原始字符串不误报，其后定义照常解析", () => {
    const src = [
      "class A {",
      "    /* 外层 /* helper 在嵌套注释里 */ 仍在注释 helper */",
      "    func run() {",
      '        let a = """',
      "        helper 在多行字符串里不算",
      '        """',
      '        let b = #"helper 在原始字符串里不算"#',
      '        let c = "值 \\(helper) 在插值洞里整段剥离"',
      "        helper()",
      "    }",
      "    func helper() {}",
      "}",
    ].join("\n");
    const f = parseFileSymbols("src/A.swift", src);
    expect(f.defs.map((d) => d.name)).toEqual(["A", "run", "helper"]);
    expect(f.refs.filter((r) => r.name === "helper")).toHaveLength(1);
  });

  test("actor 与泛型 func 认，运算符函数与枚举 case 不冒充定义", () => {
    const src = [
      "public actor Store {",
      "    func load<T>(value: T) {}",
      "}",
      "enum Mode {",
      "    case fast",
      "}",
      "func == (lhs: Int, rhs: Int) -> Bool { true }",
    ].join("\n");
    const f = parseFileSymbols("src/A.swift", src);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ["Store", "class", true],
      ["load", "method", false],
      ["Mode", "enum", false],
    ]);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "class A {}")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "class A {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .swift 文件、状态往返含 Swift 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch348-"));
    try {
      writeFileSync(join(dir, "Widget.swift"), WIDGET);
      const out = await inspectCode(dir, "helper");
      expect(out).toContain("helper");
      expect(out).toContain("Widget.swift");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const g = new CodeGraph();
    g.syncFiles({ "src/Widget.swift": WIDGET });
    const restored = CodeGraph.fromState(g.toState());
    expect(restored.definitionsOf("render")).toHaveLength(2);
    expect(restored.stats().files).toBe(1);
  });
});
