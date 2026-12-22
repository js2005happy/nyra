// 第 392 批守卫：代码图谱跨语言第二十九步 V（本地假仓库）。
// 覆盖：module/struct/interface/enum/type/fn/方法/const
// 定义与 pub 导出判定、import 导入边（别名/选择性）、
// 注释与字符串不误报、成员/字段标签引用口径、
// inspect code 收 .v、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "module main", // 1
  "import os", // 2
  "import net.http as http", // 3
  "import math { sqrt }", // 4
  "pub const limit = 3", // 5
  "const title = 'x'", // 6
  "const (", // 7
  "    base = 10", // 8
  "    scale = 2", // 9
  ")", // 10
  "pub struct Widget {", // 11
  "mut:", // 12
  "    name string", // 13
  "pub:", // 14
  "    count int", // 15
  "}", // 16
  "struct Point {", // 17
  "    x int", // 18
  "    y int", // 19
  "}", // 20
  "enum Color { red green }", // 21
  "pub interface Shape {", // 22
  "    area() f64", // 23
  "}", // 24
  "type Handler = fn (string) string", // 25
  "type Amount = int | string", // 26
  "pub fn (w Widget) area() f64 { return assist(limit) }", // 27
  "fn (mut w Widget) draw() { _ = w.area() }", // 28
  "pub fn assist(value int) int { return value + limit }", // 29
  "fn hidden() int { return assist(1) }", // 30
  "pub fn main() {", // 31
  "    widget := Widget{ name: title, count: limit }", // 32
  "    n := assist(limit)", // 33
  "    r := sqrt(4.0)", // 34
  "    resp := http.get('https://example.com')", // 35
  "    println(widget.count)", // 36
  "}", // 37
].join("\n");

describe("第392批 code graph V", () => {
  test("类型/函数/方法/常量定义与 pub 导出判定", () => {
    const f = parseFileSymbols("src/main.v", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("class:main")).toMatchObject({ exported: true, line: 1 });
    expect(byNameKind.get("const:limit")).toMatchObject({ exported: true, line: 5 });
    expect(byNameKind.get("const:title")).toMatchObject({ exported: false, line: 6 });
    expect(byNameKind.get("const:base")).toMatchObject({ exported: false, line: 8 });
    expect(byNameKind.get("const:scale")).toMatchObject({ exported: false, line: 9 });
    expect(byNameKind.get("class:Widget")).toMatchObject({ exported: true, line: 11 });
    expect(byNameKind.get("class:Point")).toMatchObject({ exported: false, line: 17 });
    expect(byNameKind.get("enum:Color")).toMatchObject({ exported: false, line: 21 });
    expect(byNameKind.get("interface:Shape")).toMatchObject({ exported: true, line: 22 });
    expect(byNameKind.get("type:Handler")).toMatchObject({ exported: false, line: 25 });
    expect(byNameKind.get("type:Amount")).toMatchObject({ exported: false, line: 26 });
    expect(byNameKind.get("method:area")).toMatchObject({ exported: true, line: 27 });
    expect(byNameKind.get("method:draw")).toMatchObject({ exported: false, line: 28 });
    expect(byNameKind.get("function:assist")).toMatchObject({ exported: true, line: 29 });
    expect(byNameKind.get("function:hidden")).toMatchObject({ exported: false, line: 30 });
    expect(byNameKind.get("function:main")).toMatchObject({ exported: true, line: 31 });
    // 字段、枚举成员、局部变量不登记定义。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("name");
    expect(names).not.toContain("count");
    expect(names).not.toContain("red");
    expect(names).not.toContain("green");
    expect(names).not.toContain("widget");
    expect(names).not.toContain("value");
  });

  test("导入边：普通/别名/选择性", () => {
    const f = parseFileSymbols("src/main.v", MAIN);
    expect(f.imports).toHaveLength(3);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("os")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [{ imported: "os", local: "os" }],
    });
    expect(bySpec.get("net.http")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [{ imported: "http", local: "http" }],
    });
    expect(bySpec.get("math")).toMatchObject({
      names: [{ imported: "sqrt", local: "sqrt" }],
    });
  });

  test("引用：成员/字段标签不计，限定段与选择性导入计", () => {
    const f = parseFileSymbols("src/main.v", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("limit").map((r) => r.line)).toEqual([27, 29, 32, 33]);
    // area：接口签名、方法定义行、w.area() 成员名都不计。
    expect(refs("area")).toEqual([]);
    expect(refs("assist")).toEqual([
      expect.objectContaining({ line: 27, call: true, enclosing: "area" }),
      expect.objectContaining({ line: 30, call: true, enclosing: "hidden" }),
      expect.objectContaining({ line: 33, call: true, enclosing: "main" }),
    ]);
    expect(refs("Widget").map((r) => r.line)).toEqual([27, 28, 32]);
    expect(refs("title").map((r) => r.line)).toEqual([32]);
    expect(refs("sqrt")).toEqual([
      expect.objectContaining({ line: 34, call: true, enclosing: "main" }),
    ]);
    expect(refs("http").map((r) => r.line)).toEqual([35]);
    expect(refs("count")).toEqual([]);
    expect(refs("name")).toEqual([]);
  });

  test("变体：泛型/union/pub const 块/__global/$if/属性/多行签名", () => {
    const f = parseFileSymbols("src/main.v", [
      "module main",
      "pub struct Box[T] {",
      "    value T",
      "}",
      "pub fn twice[T](value T) T { return value }",
      "union Value {",
      "    i int",
      "    f f64",
      "}",
      "pub const (",
      "    top = 1",
      ")",
      "__global (",
      "    counter int",
      ")",
      "$if linux {",
      "    pub fn posix_only() {}",
      "}",
      "@[deprecated]",
      "pub fn old_fn() {}",
      "pub fn long_fn(",
      "    value int,",
      "    name string,",
      ") int {",
      "    return value",
      "}",
      "struct Holder",
      "{",
      "    Box[int]",
      "pub mut:",
      "    size int",
      "}",
      "fn C.printf(fmt charptr) int",
      "pub fn (a Box[int]) + (b Box[int]) Box[int] { return a }",
      "fn run() {",
      "    local := fn () int { return twice(1) }",
      "    _ = local",
      "    _ = twice[int](2)",
      "}",
    ].join("\n"));
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("class:Box")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:twice")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Value")).toMatchObject({ exported: false });
    expect(byNameKind.get("const:top")).toMatchObject({ exported: true });
    expect(byNameKind.get("const:counter")).toMatchObject({ exported: false });
    expect(byNameKind.get("function:posix_only")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:old_fn")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:long_fn")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Holder")).toMatchObject({ exported: false });
    expect(byNameKind.get("function:run")).toMatchObject({ exported: false });
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("printf");
    expect(names).not.toContain("local");
    expect(names).not.toContain("size");
    // 泛型调用 twice[int]() 计调用。
    expect(f.refs.filter((r) => r.name === "twice")).toEqual([
      expect.objectContaining({ call: true, enclosing: "run" }),
      expect.objectContaining({ call: true, enclosing: "run" }),
    ]);
    // 嵌入字段 Box[int] 计类型引用。
    expect(f.refs.filter((r) => r.name === "Box").length).toBeGreaterThan(0);
  });

  test("注释/嵌套块注释/原始字符串/rune 不误报", () => {
    const f = parseFileSymbols("a.v", [
      "pub const limit = 3", // 1
      "pub fn assist(value int) int { return value }", // 2
      "pub fn main() {", // 3
      "    // assist limit comment", // 4
      "    /* outer /* inner assist */ limit */", // 5
      "    a := 'assist ${limit}'", // 6
      "    b := r'assist\\limit'", // 7
      '    c := "assist"', // 8
      "    d := `x`", // 9
      "    _ = assist(limit)", // 10
      "}", // 11
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ line: 10, call: true, enclosing: "main" }),
    ]);
    expect(f.refs.filter((r) => r.name === "limit").map((r) => r.line))
      .toEqual([10]);
  });

  test("导入变体：选择清单跨行/注释与字符串不算", () => {
    const f = parseFileSymbols("src/main.v", [
      "import math {",
      "    sqrt,",
      "    abs,",
      "}",
      "// import fake.mod",
      "const text = 'import also.fake'",
      "import net.http",
    ].join("\n"));
    expect(f.imports).toHaveLength(2);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("math")).toMatchObject({
      line: 1,
      names: [
        { imported: "sqrt", local: "sqrt" },
        { imported: "abs", local: "abs" },
      ],
    });
    expect(bySpec.get("net.http")).toMatchObject({
      names: [{ imported: "http", local: "http" }],
    });
    expect(bySpec.has("fake.mod")).toBe(false);
    expect(bySpec.has("also.fake")).toBe(false);
  });

  test("同名只登记首个，函数内局部不登记", () => {
    const f = parseFileSymbols("a.v", [
      "pub fn assist(value int) int { return value }",
      "pub fn assist(value string) string { return value }",
      "pub fn main() {",
      "    local_var := assist(1)",
      "    _ = local_var",
      "}",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "assist")).toHaveLength(1);
    expect(f.defs.map((d) => d.name)).not.toContain("local_var");
  });

  test("谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.v", [
      "module main",
      "import helper",
      "pub fn assist2() int { return 1 }",
      "pub fn main() { _ = assist2() }",
    ].join("\n"));
    graph.upsertFile("src/helper.v",
      "module helper\npub fn assist2() int { return 2 }\n"
      + "pub fn assist() int { return assist2() }");
    const callers = graph.callersOf("assist2").map((c) => c.enclosing);
    expect(callers).toContain("main");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("assist2")).toHaveLength(2);
    // 无 v.mod/模块目录映射：导入边 external，索引内不猜解析。
    expect(restored.importsOf("src/main.v")
      .find((i) => i.specifier === "helper"))
      .toMatchObject({ external: true, resolvedFile: null, inIndex: null });
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "main :: proc() {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "main :: proc() {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .v 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-vlang-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "main.v"), MAIN);
      writeFileSync(join(dir, "extra.v"), "pub fn assist2() int { return 1 }");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
      expect(out).toContain("extra.v");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
