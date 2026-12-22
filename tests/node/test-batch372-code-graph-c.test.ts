// 第 372 批守卫：代码图谱跨语言第十九步 C（本地假仓库）。
// 覆盖：函数定义/原型同名只登记首个、struct/union/enum/
// typedef/宏/全局变量定义、static 与头文件导出判定、
// #include 导入边、引用与谁调用谁（成员/指定初始化/标签/
// 声明符名不计）、注释/字符串/字符不误报、多行签名与
// 条件编译块内定义、inspect code 收 .c/.h、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "#include <stdio.h>",
  '#include "helper.h"',
  "#define MAX_SIZE 10",
  "#define SQUARE(x) ((x) * (x))",
  "struct Widget {",
  "  int size;",
  "  int helper;",
  "  struct Widget *next;",
  "};",
  "typedef struct {",
  "  int count;",
  "} Gadget;",
  "enum Color { RED, GREEN };",
  "typedef int (*Callback)(int value);",
  "typedef unsigned long size_alias;",
  "static int helper(int size) {",
  "  return size + MAX_SIZE;",
  "}",
  "int make_widget(int size);",
  "int make_widget(int size) {",
  "  struct Widget w = { .size = helper(size), .helper = 1 };",
  "  return SQUARE(w.size) + w.helper;",
  "}",
  "static const int LIMIT = 3;",
  "int counter = 0, total;",
  "int (*handler)(int) = helper;",
  "char *dup_label(const char *label) {",
  "  return label ? helper(1) : 0;",
  "}",
  "int main(void) {",
  "  goto helper;",
  "  counter = make_widget(2);",
  " helper:",
  "  return counter + LIMIT + handler(1);",
  "}",
  "// helper in comment",
  'const char *caption = "helper in string";',
].join("\n");

describe("第372批 code graph C", () => {
  test("顶层定义与 static/头文件导出判定", () => {
    const f = parseFileSymbols("widget.c", WIDGET);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("MAX_SIZE")).toMatchObject({ kind: "const", exported: false });
    expect(byName.get("SQUARE")).toMatchObject({ kind: "function", exported: false });
    expect(byName.get("Widget")).toMatchObject({ kind: "class", exported: false });
    expect(byName.get("Gadget")).toMatchObject({ kind: "class", exported: false });
    expect(byName.get("Color")).toMatchObject({ kind: "enum", exported: false });
    expect(byName.get("Callback")).toMatchObject({ kind: "type", exported: false });
    expect(byName.get("size_alias")).toMatchObject({ kind: "type", exported: false });
    expect(byName.get("helper")).toMatchObject({ kind: "function", exported: false });
    // 原型与定义同名只登记首个（原型行）。
    expect(byName.get("make_widget")).toMatchObject({ kind: "function", exported: true, line: 19 });
    expect(f.defs.filter((d) => d.name === "make_widget")).toHaveLength(1);
    expect(byName.get("LIMIT")).toMatchObject({ kind: "const", exported: false });
    expect(byName.get("counter")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("total")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("handler")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("dup_label")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("main")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("caption")).toMatchObject({ kind: "const", exported: true });
    // 结构体字段/枚举值/局部变量不登记。
    expect(byName.get("size")).toBeUndefined();
    expect(byName.get("count")).toBeUndefined();
    expect(byName.get("RED")).toBeUndefined();
    expect(byName.get("w")).toBeUndefined();
  });

  test("头文件：include guard/前向声明/原型/extern 导出", () => {
    const f = parseFileSymbols("widget.h", [
      "#ifndef WIDGET_H",
      "#define WIDGET_H",
      "struct Widget;",
      "typedef struct Gadget Gadget;",
      "int make_widget(int size);",
      "extern int counter;",
      "#define MAX_SIZE 10",
      "#endif",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("WIDGET_H")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("Widget")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("Gadget")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("make_widget")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("counter")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("MAX_SIZE")).toMatchObject({ kind: "const", exported: true });
    // #ifndef 的 guard 名计引用。
    expect(f.refs.filter((r) => r.name === "WIDGET_H")).toHaveLength(1);
  });

  test("#include 导入边：尖括号 external、引号相对解析", () => {
    const f = parseFileSymbols("src/widget.c", [
      "#include <stdio.h>",
      "#include <sys/types.h>",
      '#include "helper.h"',
      '#include "sub/extra.h"',
      '#include "../common.h"',
      "#include CONFIG_H",
      '// #include "fake.h"',
      "/*",
      '#include "fake2.h"',
      "*/",
      'const char *s = "#include <fake3.h>";',
    ].join("\n"));
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(f.imports.map((i) => i.specifier))
      .toEqual(["stdio.h", "sys/types.h", "helper.h", "sub/extra.h", "../common.h"]);
    expect(bySpec.get("stdio.h")).toMatchObject({ external: true, resolvedFile: null });
    expect(bySpec.get("helper.h")).toMatchObject({ external: false, resolvedFile: "src/helper.h" });
    expect(bySpec.get("sub/extra.h")).toMatchObject({ external: false, resolvedFile: "src/sub/extra.h" });
    expect(bySpec.get("../common.h")).toMatchObject({ external: false, resolvedFile: "common.h" });
  });

  test("多行签名/union/多行 enum/数组初始化/条件编译块内定义", () => {
    const f = parseFileSymbols("a.c", [
      "typedef struct Widget Widget;",
      "union Value { int i; double d; };",
      "enum Mode {",
      "  MODE_OFF,",
      "  MODE_ON = 2,",
      "};",
      "static int table[] = {",
      "  1, 2,",
      "  3,",
      "};",
      "int compute(",
      "    int value,",
      "    int scale)",
      "{",
      "  return value * scale;",
      "}",
      "int (*handler)(int) = compute;",
      "int call_it(void) { return (*handler)(3) + handler(4); }",
      "#ifdef FEATURE_X",
      "int feature_fn(void) { return 1; }",
      "#endif",
      "unsigned long total_count;",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Widget")).toMatchObject({ kind: "class" });
    expect(byName.get("Value")).toMatchObject({ kind: "class" });
    expect(byName.get("Mode")).toMatchObject({ kind: "enum" });
    expect(byName.get("MODE_OFF")).toBeUndefined();
    expect(byName.get("table")).toMatchObject({ kind: "const", exported: false });
    expect(byName.get("compute")).toMatchObject({ kind: "function", exported: true, line: 11 });
    expect(byName.get("handler")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("call_it")).toMatchObject({ kind: "function", exported: true });
    // 条件编译不求值，块内定义照登记。
    expect(byName.get("feature_fn")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("total_count")).toMatchObject({ kind: "const", exported: true });
    // 函数指针两种调用形态都计引用。
    const handlerRefs = f.refs.filter((r) => r.name === "handler");
    expect(handlerRefs).toHaveLength(2);
    expect(handlerRefs.filter((r) => r.call)).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "compute")).toHaveLength(1);
  });

  test("引用：成员/指定初始化/标签/字段名不计", () => {
    const f = parseFileSymbols("widget.c", WIDGET);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    // helper：make_widget 内直调、handler 初始化取值、
    // dup_label 内直调共三次；字段/指定初始化/w.helper/
    // goto 与标签/注释/字符串里的同名不算。
    expect(refs("helper")).toHaveLength(3);
    expect(refs("helper").filter((r) => r.call)).toHaveLength(2);
    // Widget：struct 内 next 字段类型 + make_widget 局部声明。
    expect(refs("Widget")).toHaveLength(2);
    expect(refs("MAX_SIZE")).toHaveLength(1);
    expect(refs("SQUARE")).toHaveLength(1);
    expect(refs("SQUARE")[0]?.call).toBe(true);
    expect(refs("make_widget")).toHaveLength(1);
    expect(refs("make_widget")[0]?.call).toBe(true);
    // counter：main 内赋值 + 返回读取。
    expect(refs("counter")).toHaveLength(2);
    expect(refs("LIMIT")).toHaveLength(1);
    expect(refs("handler")).toHaveLength(1);
    expect(refs("handler")[0]?.call).toBe(true);
  });

  test("箭头成员/局部声明符名不计引用", () => {
    const f = parseFileSymbols("a.c", [
      "struct Widget { int helper; };",
      "static int helper(void) { return 1; }",
      "int run(struct Widget *w) {",
      "  int value = helper();",
      "  w->helper = value;",
      "  return w->helper;",
      "}",
    ].join("\n"));
    const refs = f.refs.filter((r) => r.name === "helper");
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ line: 4, call: true });
    expect(f.refs.filter((r) => r.name === "Widget")).toHaveLength(1);
  });

  test("块注释/字符串/字符字面量不误报", () => {
    const f = parseFileSymbols("a.c", [
      "static int helper(void) { return 1; }",
      "/* helper() in block",
      "   helper() still comment */",
      'const char *s = "helper() in string";',
      "char ch = 'h';",
      "int run(void) { return helper(); } // helper()",
    ].join("\n"));
    const refs = f.refs.filter((r) => r.name === "helper");
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ line: 6, call: true });
  });

  test("谁调用谁与引号 include 索引内解析", () => {
    const graph = new CodeGraph();
    graph.upsertFile("widget.c", WIDGET);
    graph.upsertFile("helper.h", "int assist(int value);");
    const callers = graph.callersOf("helper").map((c) => c.enclosing);
    expect(callers).toContain("make_widget");
    expect(callers).toContain("dup_label");
    const edge = graph.importsOf("widget.c").find((i) => i.specifier === "helper.h");
    expect(edge?.inIndex).toBe("helper.h");
    expect(graph.importersOf("helper.h")).toHaveLength(1);
    const angle = graph.importsOf("widget.c").find((i) => i.specifier === "stdio.h");
    expect(angle?.inIndex).toBeNull();
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "class A {};")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "class A {};"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .c/.h 文件、状态往返含 C 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-c-"));
    try {
      writeFileSync(join(dir, "widget.c"), WIDGET);
      writeFileSync(join(dir, "helper.h"), "int assist(int value);");
      const out = await inspectCode(dir, "make_widget");
      expect(out).toContain("make_widget");
      expect(out).toContain("widget.c");
      const graph = new CodeGraph();
      graph.upsertFile("widget.c", WIDGET);
      graph.upsertFile("helper.h", "int assist(int value);");
      const restored = CodeGraph.fromState(graph.toState());
      expect(restored.definitionsOf("make_widget")).toHaveLength(1);
      expect(restored.definitionsOf("assist")).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
