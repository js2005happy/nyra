// 第 394 批守卫：代码图谱跨语言第三十步 Odin（本地假仓库）。
// 覆盖：package/struct/enum/distinct/proc 类型/proc/常量
// 定义与 @(private) 导出判定、import 导入边（集合/别名/
// 相对/foreign）、注释与字符串不误报、成员/字段标签引用
// 口径、inspect code 收 .odin、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "package main", // 1
  'import "core:fmt"', // 2
  'import os "core:os"', // 3
  'import "./sub"', // 4
  "LIMIT :: 3", // 5
  'title :: "x"', // 6
  "counter: int", // 7
  "Widget :: struct {", // 8
  "    name: string,", // 9
  "    count: int,", // 10
  "}", // 11
  "Color :: enum { Red, Green }", // 12
  "Handler :: proc(string) -> string", // 13
  "Amount :: distinct int", // 14
  "@(private)", // 15
  "hidden :: proc() -> int { return assist(LIMIT) }", // 16
  "assist :: proc(value: int) -> int { return value + LIMIT }", // 17
  "main :: proc() {", // 18
  "    w := Widget{name = title, count = LIMIT}", // 19
  "    n := assist(LIMIT)", // 20
  "    fmt.println(w.count, n, sub.thing, os.args)", // 21
  "}", // 22
].join("\n");

describe("第394批 code graph Odin", () => {
  test("类型/proc/常量定义与 @(private) 导出判定", () => {
    const f = parseFileSymbols("src/main.odin", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("class:main")).toMatchObject({ exported: true, line: 1 });
    expect(byNameKind.get("const:LIMIT")).toMatchObject({ exported: true, line: 5 });
    expect(byNameKind.get("const:title")).toMatchObject({ exported: true, line: 6 });
    expect(byNameKind.get("const:counter")).toMatchObject({ exported: true, line: 7 });
    expect(byNameKind.get("class:Widget")).toMatchObject({ exported: true, line: 8 });
    expect(byNameKind.get("enum:Color")).toMatchObject({ exported: true, line: 12 });
    expect(byNameKind.get("type:Handler")).toMatchObject({ exported: true, line: 13 });
    expect(byNameKind.get("type:Amount")).toMatchObject({ exported: true, line: 14 });
    expect(byNameKind.get("function:hidden")).toMatchObject({ exported: false, line: 16 });
    expect(byNameKind.get("function:assist")).toMatchObject({ exported: true, line: 17 });
    expect(byNameKind.get("function:main")).toMatchObject({ exported: true, line: 18 });
    // 字段、枚举成员、局部变量、参数不登记定义。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("name");
    expect(names).not.toContain("count");
    expect(names).not.toContain("Red");
    expect(names).not.toContain("Green");
    expect(names).not.toContain("w");
    expect(names).not.toContain("value");
  });

  test("导入边：集合/别名/相对", () => {
    const f = parseFileSymbols("src/main.odin", MAIN);
    expect(f.imports).toHaveLength(3);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("core:fmt")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [{ imported: "fmt", local: "fmt" }],
    });
    expect(bySpec.get("core:os")).toMatchObject({
      external: true, resolvedFile: null,
      names: [{ imported: "os", local: "os" }],
    });
    expect(bySpec.get("./sub")).toMatchObject({
      external: false, resolvedFile: "src/sub",
      names: [{ imported: "sub", local: "sub" }],
    });
  });

  test("引用：成员/字段标签不计，限定段计", () => {
    const f = parseFileSymbols("src/main.odin", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("LIMIT").map((r) => r.line)).toEqual([16, 17, 19, 20]);
    expect(refs("assist")).toEqual([
      expect.objectContaining({ line: 16, call: true, enclosing: "hidden" }),
      expect.objectContaining({ line: 20, call: true, enclosing: "main" }),
    ]);
    expect(refs("Widget").map((r) => r.line)).toEqual([19]);
    expect(refs("title").map((r) => r.line)).toEqual([19]);
    expect(refs("fmt").map((r) => r.line)).toEqual([21]);
    expect(refs("sub").map((r) => r.line)).toEqual([21]);
    expect(refs("os").map((r) => r.line)).toEqual([21]);
    expect(refs("count")).toEqual([]);
    expect(refs("name")).toEqual([]);
    expect(refs("value")).toEqual([]);
  });

  test("变体：union/bit_set/proc 组/foreign/when/同行 private", () => {
    const f = parseFileSymbols("src/main.odin", [
      "package main",
      "Value :: union { int, string }",
      "Flags :: bit_set[Color]",
      "Widget :: struct { count: int }",
      "draw_widget :: proc(w: Widget) {}",
      "draw :: proc { draw_widget }",
      'foreign import lib "system:foo"',
      "foreign lib {",
      "    ext_fn :: proc(x: int) -> int ---",
      "}",
      "when ODIN_OS == .Linux {",
      "    posix_only :: proc() {}",
      "}",
      "@(private = \"file\") secret :: 1",
      "long_fn :: proc(",
      "    value: int,",
      ") -> int {",
      "    return value",
      "}",
      "Holder :: struct {",
      "    using base: Widget,",
      "    size: int,",
      "}",
    ].join("\n"));
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("class:Value")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Flags")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:draw")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:ext_fn")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:posix_only")).toMatchObject({ exported: true });
    expect(byNameKind.get("const:secret")).toMatchObject({ exported: false });
    expect(byNameKind.get("function:long_fn")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Holder")).toMatchObject({ exported: true });
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("base");
    expect(names).not.toContain("size");
    // proc 组成员照计引用；foreign import 登记导入边。
    expect(f.refs.filter((r) => r.name === "draw_widget")).toHaveLength(1);
    expect(f.imports.find((i) => i.specifier === "system:foo"))
      .toMatchObject({
        external: true, resolvedFile: null,
        names: [{ imported: "foo", local: "lib" }],
      });
    // using 嵌入字段的被嵌类型照计。
    expect(f.refs.filter((r) => r.name === "Widget")).toHaveLength(2);
  });

  test("注释/嵌套块注释/原始字符串/rune 不误报", () => {
    const f = parseFileSymbols("a.odin", [
      "LIMIT :: 3", // 1
      "assist :: proc(value: int) -> int { return value }", // 2
      "main :: proc() {", // 3
      "    // assist LIMIT comment", // 4
      "    /* outer /* inner assist */ LIMIT */", // 5
      '    a := "assist LIMIT"', // 6
      "    b := `assist", // 7
      "LIMIT`", // 8
      "    c := 'x'", // 9
      "    _ = assist(LIMIT)", // 10
      "}", // 11
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ line: 10, call: true, enclosing: "main" }),
    ]);
    expect(f.refs.filter((r) => r.name === "LIMIT").map((r) => r.line))
      .toEqual([10]);
  });

  test("导入变体：注释与字符串不算，裸相对路径解析候选", () => {
    const f = parseFileSymbols("src/main.odin", [
      '// import "core:fake"',
      'text :: "import also.fake"',
      'import "core:strings"',
      'import "shared/helper"',
    ].join("\n"));
    expect(f.imports).toHaveLength(2);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("core:strings")).toMatchObject({
      external: true, names: [{ imported: "strings", local: "strings" }],
    });
    expect(bySpec.get("shared/helper")).toMatchObject({
      external: false, resolvedFile: "src/shared/helper",
      names: [{ imported: "helper", local: "helper" }],
    });
  });

  test("同名只登记首个，函数内局部不登记", () => {
    const f = parseFileSymbols("a.odin", [
      "assist :: proc(value: int) -> int { return value }",
      "assist :: proc(value: string) -> string { return value }",
      "main :: proc() {",
      "    local_var := assist(1)",
      "    _ = local_var",
      "}",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "assist")).toHaveLength(1);
    expect(f.defs.map((d) => d.name)).not.toContain("local_var");
  });

  test("谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.odin", [
      "package main",
      'import "core:fmt"',
      "assist2 :: proc() -> int { return 1 }",
      "main :: proc() { _ = assist2() }",
    ].join("\n"));
    graph.upsertFile("src/helper.odin",
      "package helper\nassist2 :: proc() -> int { return 2 }\n"
      + "assist :: proc() -> int { return assist2() }");
    const callers = graph.callersOf("assist2").map((c) => c.enclosing);
    expect(callers).toContain("main");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("assist2")).toHaveLength(2);
    // 集合路径无映射：导入边 external，索引内不猜解析。
    expect(restored.importsOf("src/main.odin")
      .find((i) => i.specifier === "core:fmt"))
      .toMatchObject({ external: true, resolvedFile: null, inIndex: null });
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "class A {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "class A {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .odin 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-odin-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "main.odin"), MAIN);
      writeFileSync(join(dir, "extra.odin"),
        "package extra\nassist2 :: proc() -> int { return 1 }");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
      expect(out).toContain("extra.odin");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
