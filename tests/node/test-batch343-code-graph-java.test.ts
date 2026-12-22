// 第 343 批守卫：代码图谱跨语言第三步 Java（本地假仓库）。
// 覆盖：类/接口/枚举/record/@interface/构造器/方法/static final
// 定义与 public 导出标记、import/static import/通配导入、引用与
// 谁调用谁（this 计、点方法不计）、字符串/文本块/注释/char 不
// 误报、注解行方法、裸调用不冒充定义、inspect code 收 .java、
// 其余扩展名仍拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "package com.example;",
  "import java.util.List;",
  "import static java.lang.Math.max;",
  "import java.util.*;",
  "public class Widget {",
  "    public static final int MAX_SIZE = 10;",
  "    private final int size;",
  "    public Widget(int size) { this.size = size; }",
  "    public int render() { return helper(size); }",
  "    private int helper(int x) { return x + 1; }",
  "    public static <T> T identity(T value) { return value; }",
  "    @Override public String toString() { return \"Widget\"; }",
  "}",
  "interface Runner { int run(); }",
  "enum Mode { ON, OFF }",
  "record Point(int x, int y) {}",
  "@interface Marker { String value() default \"\"; }",
].join("\n");

const MAIN = [
  "import com.example.Widget;",
  "import static java.lang.Math.max;",
  "public class Main {",
  "    public static void main(String[] args) {",
  "        Widget w = new Widget(3);",
  '        String s = "helper 在字符串里不算";',
  '        String t = """',
  "            helper 在文本块里也不算",
  '            """;',
  "        char ch = 'h';",
  "        // helper 在注释里不算",
  "        int a = w.render();",
  "        int b = max(1, 2);",
  "    }",
  "}",
].join("\n");

describe("batch343 code graph java", () => {
  test("定义解析：类/接口/枚举/record/@interface/构造器/方法/const 与 public 标记", () => {
    const f = parseFileSymbols("src/Widget.java", WIDGET);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ["Widget", "class", true],
      ["MAX_SIZE", "const", true],
      ["Widget", "method", true],
      ["render", "method", true],
      ["helper", "method", false],
      ["identity", "method", true],
      ["toString", "method", true],
      ["Runner", "interface", false],
      ["Mode", "enum", false],
      ["Point", "class", false],
      ["Marker", "interface", false],
    ]);
  });

  test("import/static import/通配导入：无源码根不猜本地文件", () => {
    const f = parseFileSymbols("src/Widget.java", WIDGET);
    expect(f.imports.map((i) => [i.specifier, i.external, i.resolvedFile, i.names])).toEqual([
      ["java.util.List", true, null, [{ imported: "List", local: "List" }]],
      ["java.lang.Math.max", true, null, [{ imported: "max", local: "max" }]],
      ["java.util.*", true, null, []],
    ]);
  });

  test("引用与谁调用谁：直接调用计、点方法不冒充、字符串文本块注释不误报", () => {
    const g = new CodeGraph();
    g.syncFiles({ "src/Widget.java": WIDGET, "src/Main.java": MAIN });
    expect(g.callersOf("helper").map((c) => [c.file, c.enclosing])).toEqual([
      ["src/Widget.java", "render"],
    ]);
    expect(g.calleesOf("src/Widget.java", "render")).toEqual(["helper"]);
    expect(g.callersOf("max").map((c) => [c.file, c.enclosing])).toEqual([
      ["src/Main.java", "main"],
    ]);
    // new Widget(3) 计构造调用，声明处 Widget 计引用。
    expect(g.referencesOf("Widget").filter((r) => r.file === "src/Main.java")).toHaveLength(2);
  });

  test("this/super 方法调用计引用", () => {
    const src = [
      "class Base {",
      "    int helper() { return 1; }",
      "}",
      "class Sub extends Base {",
      "    int run() { return this.helper() + super.helper(); }",
      "    int helper() { return 2; }",
      "}",
    ].join("\n");
    const f = parseFileSymbols("src/Sub.java", src);
    expect(f.refs.filter((r) => r.name === "helper").map((r) => [r.line, r.call, r.enclosing]))
      .toEqual([[5, true, "run"], [5, true, "run"]]);
  });

  test("裸调用与控制语句不冒充定义", () => {
    const src = [
      "class A {",
      "    void run() {",
      "        helper();",
      "        if (helper() > 0) { return; }",
      "    }",
      "    int helper() { return 1; }",
      "}",
    ].join("\n");
    const f = parseFileSymbols("src/A.java", src);
    expect(f.defs.map((d) => d.name)).toEqual(["A", "run", "helper"]);
    expect(f.refs.filter((r) => r.name === "helper")).toHaveLength(2);
  });

  test("泛型返回与 throws、接口抽象方法", () => {
    const src = [
      "import java.util.List;",
      "interface Store {",
      "    List<String> load() throws Exception;",
      "    default int size() { return load().size(); }",
      "}",
    ].join("\n");
    const f = parseFileSymbols("src/Store.java", src);
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["Store", "interface"],
      ["load", "method"],
      ["size", "method"],
    ]);
  });

  test("文本块含引号不截断、其后定义仍解析", () => {
    const src = [
      "class A {",
      '    String s = """',
      '        "helper" 仍在文本块',
      '        """;',
      "    int real() { return 1; }",
      "}",
    ].join("\n");
    const f = parseFileSymbols("src/A.java", src);
    expect(f.defs.map((d) => d.name)).toEqual(["A", "real"]);
    expect(f.refs).toEqual([]);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "class A {}")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "class A {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .java 文件、状态往返含 Java 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch343-"));
    try {
      writeFileSync(join(dir, "Widget.java"), WIDGET);
      const out = await inspectCode(dir, "helper");
      expect(out).toContain("helper");
      expect(out).toContain("Widget.java");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const g = new CodeGraph();
    g.syncFiles({ "src/Widget.java": WIDGET });
    const restored = CodeGraph.fromState(g.toState());
    expect(restored.definitionsOf("render")).toHaveLength(1);
    expect(restored.stats().files).toBe(1);
  });
});
