// 第 374 批守卫：代码图谱跨语言第二十步 C++（本地假仓库）。
// 覆盖：namespace/class/struct/enum class/using/模板定义、
// access 段与匿名 namespace/static/constexpr 导出判定、
// 类外定义与 this-> 引用、#include 导入边、原始字符串与
// 数字分隔符不误报、inspect code 收 .cpp/.hpp、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "#include <string>",
  '#include "widget.hpp"',
  "#define MAX_SIZE 10",
  "namespace app::ui {",
  "class Widget : public Base {",
  " public:",
  "  explicit Widget(int size);",
  "  virtual ~Widget();",
  "  int render() const override;",
  "  static int count();",
  " private:",
  "  int helper_;",
  "  int compute() const { return helper_; }",
  "};",
  "enum class Color : int { Red, Green };",
  "using Callback = int (*)(int);",
  "constexpr int LIMIT = 3;",
  "extern int counter;",
  "static int local_helper(int v) { return v + LIMIT; }",
  "int Widget::render() const { return this->compute() + local_helper(1); }",
  "Widget::Widget(int size) : helper_(size) {}",
  "Widget::~Widget() = default;",
  "}",
  "namespace { int hidden_fn() { return 1; } }",
  "int main() { app::ui::Widget w(2); return w.render() + app::ui::local_helper(1); }",
].join("\n");

describe("第374批 code graph C++", () => {
  test("namespace/class/方法/access 与导出判定", () => {
    const f = parseFileSymbols("src/widget.cpp", WIDGET);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("MAX_SIZE")).toMatchObject({ kind: "const", exported: false });
    expect(byName.get("ui")).toMatchObject({ kind: "class", exported: true });
    // .cpp 内类型定义不算导出（头文件才算，同 C 口径）。
    expect(byName.get("Widget")).toMatchObject({ kind: "class", exported: false });
    expect(byName.get("render")).toMatchObject({ kind: "method", exported: true, line: 9 });
    expect(f.defs.filter((d) => d.name === "render")).toHaveLength(1);
    expect(byName.get("count")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("compute")).toMatchObject({ kind: "method", exported: false });
    expect(byName.get("Color")).toMatchObject({ kind: "enum", exported: false });
    expect(byName.get("Callback")).toMatchObject({ kind: "type", exported: false });
    // 命名空间 constexpr 内部链接不导出，extern 变量导出。
    expect(byName.get("LIMIT")).toMatchObject({ kind: "const", exported: false });
    expect(byName.get("counter")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("local_helper")).toMatchObject({ kind: "function", exported: false });
    // 匿名 namespace 内函数不导出。
    expect(byName.get("hidden_fn")).toMatchObject({ kind: "function", exported: false });
    expect(byName.get("main")).toMatchObject({ kind: "function", exported: true });
    // 字段/枚举值/局部变量不登记。
    expect(byName.get("helper_")).toBeUndefined();
    expect(byName.get("Red")).toBeUndefined();
    expect(byName.get("w")).toBeUndefined();
  });

  test("头文件：struct 默认 public、class 默认 private、模板/using/extern C", () => {
    const f = parseFileSymbols("widget.hpp", [
      "#pragma once",
      "namespace app {",
      "struct Point { int x; int norm() const; };",
      "class Widget {",
      "  int secret();",
      " public:",
      "  Widget();",
      "  int render() const;",
      "  static constexpr int LIMIT = 3;",
      " private:",
      "  int size_;",
      "};",
      "template <typename T>",
      "class Box {",
      " public:",
      "  T get() const;",
      "};",
      "using Name = std::string;",
      "int helper(int v);",
      'extern "C" int c_api(int v);',
      'extern "C" {',
      "int c_other(int v);",
      "}",
      "}",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("app")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("Point")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("norm")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("Widget")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("secret")).toMatchObject({ kind: "method", exported: false });
    expect(byName.get("render")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("LIMIT")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("Box")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("get")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("Name")).toMatchObject({ kind: "type", exported: true });
    expect(byName.get("helper")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("c_api")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("c_other")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("x")).toBeUndefined();
    expect(byName.get("size_")).toBeUndefined();
  });

  test("#include 导入边：尖括号 external、引号相对解析", () => {
    const f = parseFileSymbols("src/widget.cpp", WIDGET);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("string")).toMatchObject({ external: true, resolvedFile: null });
    expect(bySpec.get("widget.hpp"))
      .toMatchObject({ external: false, resolvedFile: "src/widget.hpp" });
  });

  test("引用：this-> 与限定名计、成员访问不计", () => {
    const f = parseFileSymbols("src/widget.cpp", WIDGET);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("compute")).toHaveLength(1);
    expect(refs("compute")[0]).toMatchObject({ line: 20, call: true });
    // local_helper：类外定义内直调 + main 内限定调用。
    expect(refs("local_helper")).toHaveLength(2);
    expect(refs("local_helper").filter((r) => r.call)).toHaveLength(2);
    expect(refs("LIMIT")).toHaveLength(1);
    // render 只在声明/类外定义出现，w.render() 成员名不计。
    expect(refs("render")).toHaveLength(0);
    expect(refs("Widget").length).toBeGreaterThanOrEqual(1);
  });

  test("模板函数/变量构造/结构化绑定/容器变量", () => {
    const f = parseFileSymbols("a.cpp", [
      "#include <vector>",
      "struct Widget { int size; };",
      "template <typename T> T twice(T v) { return v + v; }",
      "std::vector<Widget> widgets;",
      "Widget single(1);",
      "auto [first, second] = pair;",
      "int use_it() { return twice(2); }",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("twice")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("widgets")).toMatchObject({ kind: "const", exported: true });
    // Widget single(1); 是变量构造不是函数声明。
    expect(byName.get("single")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("first")).toMatchObject({ kind: "const" });
    expect(byName.get("second")).toMatchObject({ kind: "const" });
    expect(f.refs.filter((r) => r.name === "twice" && r.call)).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "Widget")).toHaveLength(2);
  });

  test("原始字符串/数字分隔符/注释/字符串不误报", () => {
    const f = parseFileSymbols("a.cpp", [
      "static int helper() { return 1; }",
      'const char* raw = R"tag(helper() in raw)tag";',
      'const char* plain = "helper() in string";',
      "int big = 1'000'000;",
      "int run() { return helper(); } // helper()",
      "/* helper() in block */",
    ].join("\n"));
    const refs = f.refs.filter((r) => r.name === "helper");
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ line: 5, call: true });
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("big")).toMatchObject({ kind: "const", exported: true });
  });

  test("运算符重载/friend 不登记、lambda 内调用照计", () => {
    const f = parseFileSymbols("a.cpp", [
      "int helper(int v) { return v; }",
      "class Counter {",
      " public:",
      "  Counter& operator++();",
      "  bool operator==(const Counter& other) const;",
      "  friend int helper(int);",
      "};",
      "int make() { auto fn = [](int v) { return helper(v); }; return fn(1); }",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Counter")).toMatchObject({ kind: "class" });
    expect(f.defs.filter((d) => d.name === "helper")).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "helper" && r.call)).toHaveLength(1);
  });

  test("谁调用谁与引号 include 索引内解析", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/widget.cpp", WIDGET);
    graph.upsertFile("src/widget.hpp", "namespace app { int assist(int v); }");
    const callers = graph.callersOf("local_helper").map((c) => c.enclosing);
    // enclosing 按最近前置定义近似（类外定义 render 本身同名
    // 只登记首个在声明行），main 内调用归属准确。
    expect(callers).toContain("main");
    expect(callers).toHaveLength(2);
    const edge = graph.importsOf("src/widget.cpp")
      .find((i) => i.specifier === "widget.hpp");
    expect(edge?.inIndex).toBe("src/widget.hpp");
    expect(graph.importersOf("src/widget.hpp")).toHaveLength(1);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "sub helper {}")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "sub helper {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .cpp/.hpp 文件、状态往返含 C++ 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-cpp-"));
    try {
      writeFileSync(join(dir, "widget.cpp"), WIDGET);
      writeFileSync(join(dir, "widget.hpp"), "namespace app { int assist(int v); }");
      const out = await inspectCode(dir, "render");
      expect(out).toContain("render");
      expect(out).toContain("widget.cpp");
      const graph = new CodeGraph();
      graph.upsertFile("widget.cpp", WIDGET);
      graph.upsertFile("widget.hpp", "namespace app { int assist(int v); }");
      const restored = CodeGraph.fromState(graph.toState());
      expect(restored.definitionsOf("render")).toHaveLength(1);
      expect(restored.definitionsOf("assist")).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
