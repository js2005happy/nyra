// 第 355 批守卫：代码图谱跨语言第十步 Dart（本地假仓库）。
// 覆盖：类/mixin/extension/枚举/typedef/函数/方法/构造器/
// getter·setter/顶层与 static const 定义与下划线私有导出标记、
// import/export/part（相对 URI 解析、dart:/package: external、
// as 前缀与 show 登记、hide 不登记）、引用与谁调用谁（this/super
// 计、w. 成员/级联/命名参数标签/注解名不计）、嵌套块注释/
// 原始与三引号字符串不误报、inspect code 收 .dart、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "typedef Handler = void Function();",
  "enum Mode { fast, slow }",
  "abstract interface class Renderable {",
  "  void render();",
  "}",
  "mixin class MixinThing {}",
  "extension StringX on String {",
  "  String shout() => this;",
  "}",
  "sealed class Widget extends Renderable {",
  "  static const int maxSize = 10;",
  "  int count = 0;",
  "  Widget(this.count);",
  "  Widget.named(this.count);",
  "  int get size => count;",
  "  set size(int v) { count = v; }",
  "  @override",
  "  void render() {",
  "    helper(size: size);",
  "    this.helper(size: 1);",
  "  }",
  "  void _helper({int size = 0}) {}",
  "  void helper({int size = 0}) {}",
  "}",
  "const int topMax = 3;",
  "final defaultWidget = Widget(1);",
  "Widget makeWidget() => Widget(2);",
  "class _Private {}",
].join("\n");

const MAIN = [
  "import 'dart:async';",
  "import 'package:foo/foo.dart' as foo;",
  "import 'src/widget.dart' show Widget, Mode hide MixinThing;",
  "import '../util.dart';",
  "export 'src/shared.dart' show Shared;",
  "part 'main.g.dart';",
  "// import 'fake.dart';",
  "void main() {",
  "  final w = Widget(1);",
  "  w.render();",
  "  w..render();",
  "  foo.run();",
  "  final m = Mode.fast;",
  "}",
].join("\n");

describe("batch355 code graph dart", () => {
  test("定义解析：typedef/枚举/类/mixin/extension/方法/构造器/const 与导出标记", () => {
    const f = parseFileSymbols("lib/widget.dart", WIDGET);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ["Handler", "type", true],
      ["Mode", "enum", true],
      ["Renderable", "class", true],
      ["render", "method", true],
      ["MixinThing", "class", true],
      ["StringX", "class", true],
      ["shout", "method", true],
      ["Widget", "class", true],
      ["maxSize", "const", true],
      ["Widget", "method", true],
      ["Widget", "method", true],
      ["size", "method", true],
      ["size", "method", true],
      ["render", "method", true],
      ["_helper", "method", false],
      ["helper", "method", true],
      ["topMax", "const", true],
      ["defaultWidget", "const", true],
      ["makeWidget", "function", true],
      ["_Private", "class", false],
    ]);
  });

  test("导入：相对 URI 解析、dart:/package: external、as/show 登记、export/part", () => {
    const f = parseFileSymbols("lib/main.dart", MAIN);
    expect(f.imports.map((i) => [i.specifier, i.resolvedFile, i.external, i.reexport])).toEqual([
      ["dart:async", null, true, false],
      ["package:foo/foo.dart", null, true, false],
      ["src/widget.dart", "lib/src/widget.dart", false, false],
      ["../util.dart", "util.dart", false, false],
      ["src/shared.dart", "lib/src/shared.dart", false, true],
      ["main.g.dart", "lib/main.g.dart", false, false],
    ]);
    expect(f.imports[1]!.names).toEqual([{ imported: "*", local: "foo" }]);
    expect(f.imports[2]!.names).toEqual([
      { imported: "Widget", local: "Widget" },
      { imported: "Mode", local: "Mode" },
    ]);
    expect(f.imports[4]!.names).toEqual([{ imported: "Shared", local: "Shared" }]);
  });

  test("引用与谁调用谁：this 计、命名参数标签不计", () => {
    const f = parseFileSymbols("lib/widget.dart", WIDGET);
    const helperRefs = f.refs.filter((r) => r.name === "helper");
    expect(helperRefs).toHaveLength(2);
    expect(helperRefs.every((r) => r.call && r.enclosing === "render")).toBe(true);
    // size: 标签不计，值 size 计一次；getter/setter 定义行不计。
    expect(f.refs.filter((r) => r.name === "size")).toHaveLength(1);
    const g = new CodeGraph();
    g.syncFiles({ "lib/widget.dart": WIDGET });
    expect(g.callersOf("helper")).toHaveLength(2);
    expect(g.calleesOf("lib/widget.dart", "render")).toEqual(["helper"]);
  });

  test("点方法与级联成员名不计，前缀名计引用", () => {
    const f = parseFileSymbols("lib/main.dart", MAIN);
    expect(f.refs.filter((r) => r.name === "render")).toHaveLength(0);
    expect(f.refs.filter((r) => r.name === "Widget")).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "foo")).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "Mode")).toHaveLength(1);
  });

  test("嵌套块注释、原始与三引号字符串不误报", () => {
    const src = [
      "class A {",
      "  void run() {",
      "    /* outer /* helper() */ still helper() */",
      "    final a = r'helper() \\n';",
      "    final b = '''helper()",
      "    helper()''';",
      "    // helper()",
      "    helper();",
      "  }",
      "  void helper() {}",
      "}",
    ].join("\n");
    const f = parseFileSymbols("lib/a.dart", src);
    expect(f.defs.map((d) => d.name)).toEqual(["A", "run", "helper"]);
    expect(f.refs.filter((r) => r.name === "helper")).toHaveLength(1);
  });

  test("part of 不登记导入边，deferred as 前缀登记", () => {
    const src = [
      "part of 'main.dart';",
      "import 'src/heavy.dart' deferred as heavy;",
      "void main() { heavy.load(); }",
    ].join("\n");
    const f = parseFileSymbols("lib/part.dart", src);
    expect(f.imports).toHaveLength(1);
    expect(f.imports[0]!.names).toEqual([{ imported: "*", local: "heavy" }]);
    expect(f.refs.filter((r) => r.name === "heavy")).toHaveLength(1);
  });

  test("匿名 extension 与枚举值不冒充定义，裸调用不冒充", () => {
    const src = [
      "extension on int {",
      "  int twice() => this * 2;",
      "}",
      "enum Mode { fast, slow }",
      "void main() {",
      "  helper();",
      "}",
    ].join("\n");
    const f = parseFileSymbols("lib/a.dart", src);
    expect(f.defs.map((d) => d.name)).toEqual(["twice", "Mode", "main"]);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "class A {}")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "class A {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .dart 文件、状态往返含 Dart 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch355-"));
    try {
      writeFileSync(join(dir, "widget.dart"), WIDGET);
      const out = await inspectCode(dir, "helper");
      expect(out).toContain("helper");
      expect(out).toContain("widget.dart");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const g = new CodeGraph();
    g.syncFiles({ "lib/widget.dart": WIDGET });
    const restored = CodeGraph.fromState(g.toState());
    expect(restored.definitionsOf("Widget")).toHaveLength(3);
    expect(restored.stats().files).toBe(1);
  });
});
