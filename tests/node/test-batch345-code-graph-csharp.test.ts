// 第 345 批守卫：代码图谱跨语言第五步 C#（本地假仓库）。
// 覆盖：类/接口/枚举/struct/record/delegate/方法/构造器/const
// 定义与 public 导出标记、using/global using/static/别名导入、
// 引用与谁调用谁（this/base 计、点方法不计）、字符串/逐字/
// 原始字符串/char/注释不误报、扩展方法与泛型、裸调用不冒充
// 定义、inspect code 收 .cs、其余扩展名仍拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "using System;",
  "global using System.Text;",
  "using static System.Math;",
  "using IntList = System.Collections.Generic.List<int>;",
  "namespace Example;",
  "public class Widget {",
  "    public const int MaxSize = 10;",
  "    public Widget(int size) { }",
  "    public int Render() => Helper(MaxSize);",
  "    private int Helper(int x) => x + 1;",
  "    public static Widget Create() => new Widget(MaxSize);",
  "}",
  "public interface Runner {",
  "    int Run();",
  "}",
  "public enum Mode { On, Off }",
  "public struct Point { public int X; }",
  "public record Person(string Name);",
  "public delegate int Handler(int x);",
  "internal class Hidden { }",
].join("\n");

const MAIN = [
  "using Example;",
  "using WidgetAlias = Example.Widget;",
  "public class Program {",
  "    public static void Main() {",
  "        var w = new Widget(3);",
  '        var s = "Helper 在字符串里不算";',
  '        var t = @"Helper 在逐字字符串 "" 也不算";',
  '        var u = """',
  "            Helper 在原始字符串里也不算",
  '            """;',
  "        var ch = 'h';",
  "        // Helper 在注释里不算",
  "        var a = w.Render();",
  "        var b = new WidgetAlias(1);",
  "        using var stream = Open();",
  "    }",
  "    private static object Open() => new object();",
  "}",
].join("\n");

describe("batch345 code graph csharp", () => {
  test("定义解析：类/接口/枚举/struct/record/delegate/方法/构造器/const 与 public 标记", () => {
    const f = parseFileSymbols("src/Widget.cs", WIDGET);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ["Widget", "class", true],
      ["MaxSize", "const", true],
      ["Widget", "method", true],
      ["Render", "method", true],
      ["Helper", "method", false],
      ["Create", "method", true],
      ["Runner", "interface", true],
      ["Run", "method", false],
      ["Mode", "enum", true],
      ["Point", "class", true],
      ["Person", "class", true],
      ["Handler", "type", true],
      ["Hidden", "class", false],
    ]);
  });

  test("using/global/static/别名导入：无项目引用不猜本地文件，局部 using 不登记", () => {
    const f = parseFileSymbols("src/Widget.cs", WIDGET);
    expect(f.imports.map((i) => [i.specifier, i.external, i.resolvedFile, i.names])).toEqual([
      ["System", true, null, []],
      ["System.Text", true, null, []],
      ["System.Math", true, null, []],
      ["System.Collections.Generic.List", true, null, [{ imported: "List", local: "IntList" }]],
    ]);
    const main = parseFileSymbols("src/Program.cs", MAIN);
    expect(main.imports.map((i) => i.specifier)).toEqual(["Example", "Example.Widget"]);
  });

  test("引用与谁调用谁：直接调用计、点方法不冒充、字符串注释不误报", () => {
    const g = new CodeGraph();
    g.syncFiles({ "src/Widget.cs": WIDGET, "src/Program.cs": MAIN });
    expect(g.callersOf("Helper").map((c) => [c.file, c.enclosing])).toEqual([
      ["src/Widget.cs", "Render"],
    ]);
    expect(g.calleesOf("src/Widget.cs", "Render")).toEqual(["Helper"]);
    // 别名 WidgetAlias 映射回 Widget。
    // 普通 using 只引命名空间、不登记本地名：直写 Widget 不在
    // 本文件 watched 集内，只计别名 WidgetAlias 映射回的一处。
    expect(g.referencesOf("Widget").filter((r) => r.file === "src/Program.cs")).toHaveLength(1);
  });

  test("this/base 方法调用计引用", () => {
    const src = [
      "public class Base {",
      "    public virtual int Helper() => 1;",
      "}",
      "public class Sub : Base {",
      "    public int Run() => this.Helper() + base.Helper();",
      "    public override int Helper() => 2;",
      "}",
    ].join("\n");
    const f = parseFileSymbols("src/Sub.cs", src);
    expect(f.refs.filter((r) => r.name === "Helper").map((r) => [r.line, r.call, r.enclosing]))
      .toEqual([[5, true, "Run"], [5, true, "Run"]]);
  });

  test("裸调用与控制语句不冒充定义、局部变量不登记", () => {
    const src = [
      "public class A {",
      "    public void Run() {",
      "        var local = Helper();",
      "        if (Helper() > 0) return;",
      "    }",
      "    private int Helper() => 1;",
      "}",
    ].join("\n");
    const f = parseFileSymbols("src/A.cs", src);
    expect(f.defs.map((d) => d.name)).toEqual(["A", "Run", "Helper"]);
    expect(f.refs.filter((r) => r.name === "Helper")).toHaveLength(2);
  });

  test("泛型/异步/扩展方法与特性行", () => {
    const src = [
      "public static class Ext {",
      "    public static string Shout(this string s) => s;",
      "    [Obsolete]",
      "    public static async Task<T> Load<T>() => default;",
      "}",
      "public class Box<T> { }",
    ].join("\n");
    const f = parseFileSymbols("src/Ext.cs", src);
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["Ext", "class"],
      ["Shout", "method"],
      ["Load", "method"],
      ["Box", "class"],
    ]);
  });

  test("逐字标识符按裸名登记、插值字符串整段不误报", () => {
    const src = [
      "public class A {",
      '    private string s = $"Helper {1} 不算";',
      "    public int @class() => 1;",
      "    public int Real() => 2;",
      "}",
    ].join("\n");
    const f = parseFileSymbols("src/A.cs", src);
    expect(f.defs.map((d) => d.name)).toEqual(["A", "class", "Real"]);
    expect(f.refs).toEqual([]);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "class A {}")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "class A {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .cs 文件、状态往返含 C# 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch345-"));
    try {
      writeFileSync(join(dir, "Widget.cs"), WIDGET);
      const out = await inspectCode(dir, "Helper");
      expect(out).toContain("Helper");
      expect(out).toContain("Widget.cs");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const g = new CodeGraph();
    g.syncFiles({ "src/Widget.cs": WIDGET });
    const restored = CodeGraph.fromState(g.toState());
    expect(restored.definitionsOf("Render")).toHaveLength(1);
    expect(restored.stats().files).toBe(1);
  });
});
