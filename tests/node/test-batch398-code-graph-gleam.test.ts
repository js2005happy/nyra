// 第 398 批守卫：代码图谱跨语言第三十二步 Gleam（本地假仓库）。
// 覆盖：pub/opaque type、fn、const 定义及 pub 导出判定、
// import/未限定清单/别名导入边、注释/字符串不误报、
// 标签/成员引用口径、管道调用、inspect code 收 .gleam、
// 其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "import gleam/list", // 1
  "import gleam/option.{type Option, Some, None}", // 2
  "import app/util as util", // 3
  "pub const limit = 3", // 4
  "pub type Widget {", // 5
  "  Widget(size: Int, label: String)", // 6
  "  Wobble", // 7
  "}", // 8
  "pub opaque type Secret {", // 9
  "  Secret(value: Int)", // 10
  "}", // 11
  "pub type Alias = List(Widget)", // 12
  "type Hidden {", // 13
  "  Hidden", // 14
  "}", // 15
  "pub fn render(widget w: Widget) -> String {", // 16
  "  let text = assist(w.size)", // 17
  "  text", // 18
  "}", // 19
  "fn assist(value: Int) -> Int {", // 20
  "  value + limit", // 21
  "}", // 22
  "pub fn build() -> Widget {", // 23
  "  let items = list.map([1, 2], assist)", // 24
  '  let maybe = Some(Widget(size: limit, label: "x"))', // 25
  "  let _ = util.help(maybe)", // 26
  "  limit |> assist", // 27
  '  Widget(size: limit, label: "y")', // 28
  "}", // 29
].join("\n");

describe("第398批 code graph Gleam", () => {
  test("类型/函数/常量定义与 pub 导出判定", () => {
    const f = parseFileSymbols("src/widget.gleam", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("const:limit")).toMatchObject({ exported: true, line: 4 });
    expect(byNameKind.get("class:Widget")).toMatchObject({ exported: true, line: 5 });
    expect(byNameKind.get("class:Secret")).toMatchObject({ exported: true, line: 9 });
    expect(byNameKind.get("type:Alias")).toMatchObject({ exported: true, line: 12 });
    expect(byNameKind.get("class:Hidden")).toMatchObject({ exported: false, line: 13 });
    expect(byNameKind.get("function:render")).toMatchObject({ exported: true, line: 16 });
    // 无 pub 的 assist 不导出。
    expect(byNameKind.get("function:assist")).toMatchObject({ exported: false, line: 20 });
    expect(byNameKind.get("function:build")).toMatchObject({ exported: true, line: 23 });
    // 构造器、字段标签、参数、局部变量不登记定义。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("Wobble");
    expect(names).not.toContain("size");
    expect(names).not.toContain("label");
    expect(names).not.toContain("value");
    expect(names).not.toContain("w");
    expect(names).not.toContain("items");
    expect(names).not.toContain("maybe");
    expect(names).not.toContain("text");
  });

  test("导入边：模块/未限定清单/别名", () => {
    const f = parseFileSymbols("src/widget.gleam", MAIN);
    expect(f.imports).toHaveLength(3);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("gleam/list")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [{ imported: "list", local: "list" }],
    });
    expect(bySpec.get("gleam/option")).toMatchObject({
      external: true, resolvedFile: null,
      names: [
        { imported: "option", local: "option" },
        { imported: "Option", local: "Option" },
        { imported: "Some", local: "Some" },
        { imported: "None", local: "None" },
      ],
    });
    expect(bySpec.get("app/util")).toMatchObject({
      external: true, resolvedFile: null,
      names: [{ imported: "util", local: "util" }],
    });
  });

  test("引用：标签/成员不计，限定段与管道计", () => {
    const f = parseFileSymbols("src/widget.gleam", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("assist")).toEqual([
      expect.objectContaining({ line: 17, call: true, enclosing: "render" }),
      expect.objectContaining({ line: 24, call: false, enclosing: "build" }),
      // 管道 |> assist 计调用。
      expect.objectContaining({ line: 27, call: true, enclosing: "build" }),
    ]);
    // gleam/list 的模块名 list 是合法标识符、照计引用；
    // 成员 map 不计。
    expect(refs("list").map((r) => r.line)).toEqual([24]);
    expect(refs("util").map((r) => r.line)).toEqual([26]);
    expect(refs("Some")).toEqual([
      expect.objectContaining({ line: 25, call: true }),
    ]);
    expect(refs("limit").map((r) => r.line)).toEqual([21, 25, 27, 28]);
    expect(refs("Widget").map((r) => r.line)).toEqual([12, 16, 23, 25, 28]);
    expect(refs("size")).toEqual([]);
    expect(refs("label")).toEqual([]);
    expect(refs("value")).toEqual([]);
  });

  test("变体：属性/泛型类型/常量标注/匿名函数/use/case", () => {
    const f = parseFileSymbols("src/variants.gleam", [
      "import gleam/option.{type Option as Maybe, Some as Just}",
      '@external(erlang, "ffi", "do_thing")',
      "pub fn do_thing(x: Int) -> Int",
      '@deprecated("use assist")',
      "pub fn old() -> Int { assist(1) }",
      "fn assist(value: Int) -> Int { value }",
      "pub type Box(a) {",
      "  Box(inner: a)",
      "}",
      "pub const default_box: Box(Int) = Box(inner: 1)",
      "pub fn run() -> Int {",
      "  let double = fn(x) { x * 2 }",
      "  use y <- assist",
      "  case double(1) {",
      "    _ -> assist(2)",
      "  }",
      "}",
    ].join("\n"));
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    // @external 无函数体的声明照登记，后续声明不受影响。
    expect(byNameKind.get("function:do_thing")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:old")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:assist")).toMatchObject({ exported: false });
    expect(byNameKind.get("class:Box")).toMatchObject({ exported: true });
    expect(byNameKind.get("const:default_box")).toMatchObject({ exported: true });
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("external");
    expect(names).not.toContain("deprecated");
    expect(names).not.toContain("double");
    expect(names).not.toContain("inner");
    // 未限定别名登记本地名。
    expect(f.imports[0]).toMatchObject({
      specifier: "gleam/option",
      names: [
        { imported: "option", local: "option" },
        { imported: "Option", local: "Maybe" },
        { imported: "Some", local: "Just" },
      ],
    });
    // 常量标注与构造器两处 Box 照计引用。
    expect(f.refs.filter((r) => r.name === "Box")).toHaveLength(2);
    expect(f.refs.filter((r) => r.name === "assist")).toHaveLength(3);
  });

  test("注释/字符串不误报", () => {
    const f = parseFileSymbols("src/a.gleam", [
      "pub const limit = 3", // 1
      "fn assist(value: Int) -> Int { value }", // 2
      "pub fn run() -> Int {", // 3
      "  // assist limit comment", // 4
      '  let a = "assist limit"', // 5
      '  let b = "quote \\" assist"', // 6
      "  assist(limit)", // 7
      "}",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ line: 7, call: true, enclosing: "run" }),
    ]);
    expect(f.refs.filter((r) => r.name === "limit").map((r) => r.line))
      .toEqual([7]);
  });

  test("导入变体：注释与字符串不算，清单跨行与模块别名", () => {
    const f = parseFileSymbols("src/main.gleam", [
      "// import fake/one",
      'pub const text = "import fake/two"',
      "import gleam/list.{",
      "  map,",
      "  filter as keep,",
      "}",
      "import gleam/io as console",
      "import app/util.{helper} as util",
    ].join("\n"));
    expect(f.imports).toHaveLength(3);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("gleam/list")).toMatchObject({
      external: true, line: 3,
      names: [
        { imported: "list", local: "list" },
        { imported: "map", local: "map" },
        { imported: "filter", local: "keep" },
      ],
    });
    expect(bySpec.get("gleam/io")).toMatchObject({
      external: true, names: [{ imported: "io", local: "console" }],
    });
    expect(bySpec.get("app/util")).toMatchObject({
      external: true,
      names: [
        { imported: "util", local: "util" },
        { imported: "helper", local: "helper" },
      ],
    });
  });

  test("同名只登记首个，函数内局部不登记", () => {
    const f = parseFileSymbols("src/a.gleam", [
      "fn assist() -> Int { 1 }",
      "fn assist(x: Int) -> Int { x }",
      "pub fn run() -> Int {",
      "  let local_value = assist()",
      "  local_value",
      "}",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "assist")).toHaveLength(1);
    expect(f.defs.map((d) => d.name)).not.toContain("local_value");
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ call: true, enclosing: "run" }),
    ]);
  });

  test("谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/widget.gleam", [
      "import gleam/list",
      "fn assist() -> Int { 1 }",
      "pub fn render() -> Int { assist() }",
    ].join("\n"));
    graph.upsertFile("src/helper.gleam",
      "pub fn assist() -> Int { 2 }");
    const callers = graph.callersOf("assist").map((c) => c.enclosing);
    expect(callers).toContain("render");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("assist")).toHaveLength(2);
    // 无 gleam.toml 包映射：导入边 external，索引内不猜解析。
    expect(restored.importsOf("src/widget.gleam")
      .find((i) => i.specifier === "gleam/list"))
      .toMatchObject({ external: true, resolvedFile: null, inIndex: null });
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "pub fn main() {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "pub fn main() {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .gleam 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-gleam-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "widget.gleam"), MAIN);
      writeFileSync(join(dir, "extra.gleam"),
        "pub fn assist2() -> Int { 1 }");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
      expect(out).toContain("extra.gleam");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
