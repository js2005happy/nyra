// 第 344 批守卫：代码图谱跨语言第四步 Kotlin（本地假仓库）。
// 覆盖：类/接口/枚举/object/typealias/函数/方法/顶层 val 与
// const 定义与默认可见导出标记、import/as 别名/通配导入、引用
// 与谁调用谁（this 计、点方法不计）、字符串/原始字符串/嵌套
// 块注释/char 不误报、扩展函数、裸调用不冒充定义、inspect
// code 收 .kt、其余扩展名仍拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "package com.example",
  "import kotlin.math.max",
  "import java.util.List as JList",
  "import java.util.*",
  "const val MAX_SIZE = 10",
  "class Widget(private val size: Int) {",
  "    fun render(): Int = helper(size)",
  "    private fun helper(x: Int): Int = x + 1",
  "    @JvmStatic fun create(): Widget = Widget(MAX_SIZE)",
  "}",
  "interface Runner { fun run(): Int }",
  "enum class Mode { ON, OFF }",
  "data class Point(val x: Int, val y: Int)",
  "object Registry {",
  "    fun lookup(): Int = max(1, 2)",
  "}",
  "typealias Handler = (Int) -> Unit",
  "fun String.shout(): String = this",
  "internal fun hidden(): Int = 0",
].join("\n");

const MAIN = [
  "import com.example.Widget",
  "import kotlin.math.max as bigger",
  "fun main() {",
  "    val w = Widget(3)",
  '    val s = "helper 在字符串里不算"',
  '    val t = """',
  "        helper 在原始字符串里也不算",
  '        """',
  "    val ch = 'h'",
  "    // helper 在注释里不算",
  "    /* 外层 /* helper 嵌套注释 */ 仍在注释 */",
  "    val a = w.render()",
  "    val b = bigger(1, 2)",
  "}",
].join("\n");

describe("batch344 code graph kotlin", () => {
  test("定义解析：类/接口/枚举/object/typealias/函数/方法/const 与默认可见标记", () => {
    const f = parseFileSymbols("src/Widget.kt", WIDGET);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ["MAX_SIZE", "const", true],
      ["Widget", "class", true],
      ["render", "method", true],
      ["helper", "method", false],
      ["create", "method", true],
      ["Runner", "interface", true],
      ["Mode", "enum", true],
      ["Point", "class", true],
      ["Registry", "class", true],
      ["lookup", "method", true],
      ["Handler", "type", true],
      ["shout", "function", true],
      ["hidden", "function", false],
    ]);
  });

  test("import/as 别名/通配导入：无源码根不猜本地文件", () => {
    const f = parseFileSymbols("src/Widget.kt", WIDGET);
    expect(f.imports.map((i) => [i.specifier, i.external, i.resolvedFile, i.names])).toEqual([
      ["kotlin.math.max", true, null, [{ imported: "max", local: "max" }]],
      ["java.util.List", true, null, [{ imported: "List", local: "JList" }]],
      ["java.util.*", true, null, []],
    ]);
  });

  test("引用与谁调用谁：直接调用计、点方法不冒充、字符串注释不误报", () => {
    const g = new CodeGraph();
    g.syncFiles({ "src/Widget.kt": WIDGET, "src/Main.kt": MAIN });
    expect(g.callersOf("helper").map((c) => [c.file, c.enclosing])).toEqual([
      ["src/Widget.kt", "render"],
    ]);
    expect(g.calleesOf("src/Widget.kt", "render")).toEqual(["helper"]);
    // as 别名 bigger 映射回 max。
    expect(g.callersOf("max").map((c) => [c.file, c.enclosing])).toEqual([
      ["src/Main.kt", "main"],
      ["src/Widget.kt", "lookup"],
    ]);
    expect(g.referencesOf("Widget").filter((r) => r.file === "src/Main.kt")).toHaveLength(1);
  });

  test("this/super 方法调用计引用", () => {
    const src = [
      "open class Base {",
      "    open fun helper(): Int = 1",
      "}",
      "class Sub : Base() {",
      "    fun run(): Int = this.helper() + super.helper()",
      "    override fun helper(): Int = 2",
      "}",
    ].join("\n");
    const f = parseFileSymbols("src/Sub.kt", src);
    expect(f.refs.filter((r) => r.name === "helper").map((r) => [r.line, r.call, r.enclosing]))
      .toEqual([[5, true, "run"], [5, true, "run"]]);
  });

  test("裸调用与控制语句不冒充定义、局部 val 不登记", () => {
    const src = [
      "class A {",
      "    fun run() {",
      "        val local = helper()",
      "        if (helper() > 0) return",
      "    }",
      "    fun helper(): Int = 1",
      "}",
    ].join("\n");
    const f = parseFileSymbols("src/A.kt", src);
    expect(f.defs.map((d) => d.name)).toEqual(["A", "run", "helper"]);
    expect(f.refs.filter((r) => r.name === "helper")).toHaveLength(2);
  });

  test("泛型/挂起/密封与 fun interface", () => {
    const src = [
      "sealed interface Shape",
      "fun interface Clicker { fun click() }",
      "suspend fun <T> load(): T? = null",
      "class Box<T>(val value: T)",
    ].join("\n");
    const f = parseFileSymbols("src/Shape.kt", src);
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["Shape", "interface"],
      ["Clicker", "interface"],
      ["load", "function"],
      ["Box", "class"],
    ]);
  });

  test("原始字符串含引号不截断、反引号标识符按裸名登记", () => {
    const src = [
      "class A {",
      '    val s = """',
      '        "helper" 仍在原始字符串',
      '        """',
      "    fun `when`(): Int = 1",
      "    fun real(): Int = 2",
      "}",
    ].join("\n");
    const f = parseFileSymbols("src/A.kt", src);
    expect(f.defs.map((d) => d.name)).toEqual(["A", "when", "real"]);
    expect(f.refs).toEqual([]);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "class A {}")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "class A {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .kt 文件、状态往返含 Kotlin 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch344-"));
    try {
      writeFileSync(join(dir, "Widget.kt"), WIDGET);
      const out = await inspectCode(dir, "helper");
      expect(out).toContain("helper");
      expect(out).toContain("Widget.kt");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const g = new CodeGraph();
    g.syncFiles({ "src/Widget.kt": WIDGET });
    const restored = CodeGraph.fromState(g.toState());
    expect(restored.definitionsOf("render")).toHaveLength(1);
    expect(restored.stats().files).toBe(1);
  });
});
