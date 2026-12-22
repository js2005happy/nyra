// 第 390 批守卫：代码图谱跨语言第二十八步 D（本地假仓库）。
// 覆盖：module/class/interface/enum/alias/函数/方法/构造器/
// 常量定义与 private 导出判定、import 导入边（选择性/改名/
// public/static）、注释与各类字符串不误报、成员/注解/标签
// 引用口径、inspect code 收 .d、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "module app.main;", // 1
  "import std.stdio;", // 2
  "import std.string : strip, toLower;", // 3
  "import io = std.file;", // 4
  "public import std.conv;", // 5
  "static import std.math;", // 6
  "enum int LIMIT = 3;", // 7
  'immutable string title = "x";', // 8
  "int total;", // 9
  "private int cache;", // 10
  "enum Color : int { Red = 1, Green }", // 11
  "alias Handler = string delegate(string);", // 12
  "interface Shape { double area(); }", // 13
  "class Widget : Shape {", // 14
  "    private string name;", // 15
  "    static int count;", // 16
  "    this(string name) { this.name = name; }", // 17
  "    double area() { return assist(LIMIT); }", // 18
  "    private void secret() { total = LIMIT; }", // 19
  '    void draw() { auto w = new Widget("x"); w.area(); this.area(); }', // 20
  "}", // 21
  "struct Point { int x; int y; }", // 22
  "int assist(int value) { return value + LIMIT; }", // 23
  "private int hidden() { return assist(1); }", // 24
  "void run() {", // 25
  '    auto widget = new Widget("x");', // 26
  "    auto text = strip(title);", // 27
  "    auto n = assist!int(LIMIT);", // 28
  "}", // 29
].join("\n");

describe("第390批 code graph D", () => {
  test("类型/函数/方法/构造器/常量定义与 private 导出判定", () => {
    const f = parseFileSymbols("src/main.d", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("class:main")).toMatchObject({ exported: true, line: 1 });
    expect(byNameKind.get("const:LIMIT")).toMatchObject({ exported: true, line: 7 });
    expect(byNameKind.get("const:title")).toMatchObject({ exported: true, line: 8 });
    expect(byNameKind.get("const:total")).toMatchObject({ exported: true, line: 9 });
    expect(byNameKind.get("const:cache")).toMatchObject({ exported: false, line: 10 });
    expect(byNameKind.get("enum:Color")).toMatchObject({ exported: true, line: 11 });
    expect(byNameKind.get("type:Handler")).toMatchObject({ exported: true, line: 12 });
    expect(byNameKind.get("interface:Shape")).toMatchObject({ exported: true, line: 13 });
    expect(byNameKind.get("class:Widget")).toMatchObject({ exported: true, line: 14 });
    expect(byNameKind.get("const:count")).toMatchObject({ exported: true, line: 16 });
    expect(byNameKind.get("method:Widget")).toMatchObject({ exported: true, line: 17 });
    expect(byNameKind.get("method:area")).toMatchObject({ exported: true, line: 18 });
    expect(byNameKind.get("method:secret")).toMatchObject({ exported: false, line: 19 });
    expect(byNameKind.get("method:draw")).toMatchObject({ exported: true, line: 20 });
    expect(byNameKind.get("class:Point")).toMatchObject({ exported: true, line: 22 });
    expect(byNameKind.get("function:assist")).toMatchObject({ exported: true, line: 23 });
    expect(byNameKind.get("function:hidden")).toMatchObject({ exported: false, line: 24 });
    expect(byNameKind.get("function:run")).toMatchObject({ exported: true, line: 25 });
    // 枚举成员、普通字段、局部变量不登记定义。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("Red");
    expect(names).not.toContain("Green");
    expect(names).not.toContain("name");
    expect(names).not.toContain("widget");
    expect(names).not.toContain("text");
  });

  test("导入边：普通/选择性/改名/public 再导出/static", () => {
    const f = parseFileSymbols("src/main.d", MAIN);
    expect(f.imports).toHaveLength(5);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("std.stdio")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [{ imported: "stdio", local: "stdio" }],
    });
    expect(bySpec.get("std.string")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [
        { imported: "strip", local: "strip" },
        { imported: "toLower", local: "toLower" },
      ],
    });
    expect(bySpec.get("std.file")).toMatchObject({
      names: [{ imported: "file", local: "io" }],
    });
    expect(bySpec.get("std.conv")).toMatchObject({ reexport: true });
    expect(bySpec.get("std.math")).toMatchObject({
      reexport: false, names: [{ imported: "math", local: "math" }],
    });
  });

  test("引用：成员不计，this./限定段/模板实例化调用计", () => {
    const f = parseFileSymbols("src/main.d", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("LIMIT").map((r) => r.line)).toEqual([18, 19, 23, 28]);
    // area：this.area() 计，w.area() 成员名与接口单行声明不计。
    expect(refs("area")).toEqual([
      expect.objectContaining({ line: 20, call: true, enclosing: "draw" }),
    ]);
    expect(refs("assist")).toEqual([
      expect.objectContaining({ line: 18, call: true, enclosing: "area" }),
      expect.objectContaining({ line: 24, call: true, enclosing: "hidden" }),
      expect.objectContaining({ line: 28, call: true, enclosing: "run" }),
    ]);
    expect(refs("Widget").map((r) => r.line)).toEqual([20, 26]);
    expect(refs("Shape").map((r) => r.line)).toEqual([14]);
    expect(refs("strip")).toEqual([
      expect.objectContaining({ line: 27, call: true, enclosing: "run" }),
    ]);
    expect(refs("title").map((r) => r.line)).toEqual([27]);
    expect(refs("total").map((r) => r.line)).toEqual([19]);
  });

  test("变体：template/mixin template/可见性段/property/契约/auto", () => {
    const f = parseFileSymbols("src/main.d", [
      "module app.main;",
      "enum int LIMIT = 3;",
      "template Helper(T)",
      "{",
      "    T wrap(T value) { return value; }",
      "}",
      'mixin template Named() { string label() { return "x"; } }',
      "class Widget",
      "{",
      "private:",
      "    int cache;",
      "    void secret() {}",
      "public:",
      "    @property int count() { return LIMIT; }",
      '    override string toString() { return "w"; }',
      "    int opCall(int value) { return value; }",
      "}",
      "private",
      "{",
      "    int hiddenVar;",
      "    void hiddenFn() {}",
      "}",
      "version (Posix)",
      "{",
      "    int posixOnly;",
      "}",
      "unittest { assert(assist(1) == 1); }",
      "int assist(int value)",
      "in { assert(value > 0); }",
      "body { return value; }",
      "auto twice(int value) => value * 2;",
      "alias OldName = Widget;",
      "alias Widget Legacy;",
    ].join("\n"));
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("class:Helper")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:wrap")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Named")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Widget")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:secret")).toMatchObject({ exported: false });
    expect(byNameKind.get("method:count")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:toString")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:opCall")).toMatchObject({ exported: true });
    expect(byNameKind.get("const:hiddenVar")).toMatchObject({ exported: false });
    expect(byNameKind.get("function:hiddenFn")).toMatchObject({ exported: false });
    expect(byNameKind.get("const:posixOnly")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:assist")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:twice")).toMatchObject({ exported: true });
    expect(byNameKind.get("type:OldName")).toMatchObject({ exported: true });
    expect(byNameKind.get("type:Legacy")).toMatchObject({ exported: true });
    // 普通字段不登记；unittest 体内局部不登记。
    expect(f.defs.map((d) => d.name)).not.toContain("cache");
  });

  test("注释/嵌套注释/各类字符串不误报", () => {
    const f = parseFileSymbols("a.d", [
      "enum int LIMIT = 3;", // 1
      "int assist(int value) { return value; }", // 2
      "void run() {", // 3
      "    // assist LIMIT comment", // 4
      "    /+ outer /+ inner assist +/ LIMIT +/", // 5
      "    auto a = `assist LIMIT`;", // 6
      '    auto b = r"assist";', // 7
      '    auto c = x"4142";', // 8
      "    auto d = q{ assist(LIMIT); };", // 9
      '    auto e = q"EOF', // 10
      "assist LIMIT", // 11
      'EOF";', // 12
      '    auto f = "assist";', // 13
      "    assist(LIMIT);", // 14
      "    goto done;", // 15
      "done:", // 16
      "    assist(2);", // 17
      "}", // 18
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ line: 14, call: true, enclosing: "run" }),
      expect.objectContaining({ line: 17, call: true, enclosing: "run" }),
    ]);
    expect(f.refs.filter((r) => r.name === "LIMIT").map((r) => r.line))
      .toEqual([14]);
  });

  test("导入变体：多模块/选择性改名/注释与字符串不算/跨行", () => {
    const f = parseFileSymbols("src/main.d", [
      "import std.stdio, std.conv : to;",
      "import std.string : low = toLower;",
      "// import fake.mod;",
      'auto text = "import also.fake;";',
      "import std.algorithm,",
      "    std.range;",
    ].join("\n"));
    expect(f.imports).toHaveLength(5);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("std.stdio")).toMatchObject({
      names: [{ imported: "stdio", local: "stdio" }],
    });
    expect(bySpec.get("std.conv")).toMatchObject({
      names: [{ imported: "to", local: "to" }],
    });
    expect(bySpec.get("std.string")).toMatchObject({
      names: [{ imported: "toLower", local: "low" }],
    });
    expect(bySpec.get("std.algorithm")).toBeDefined();
    expect(bySpec.get("std.range")).toMatchObject({ line: 5 });
    expect(bySpec.has("fake.mod")).toBe(false);
    expect(bySpec.has("also.fake")).toBe(false);
  });

  test("重载只登记首个，函数内局部与嵌套函数不登记", () => {
    const f = parseFileSymbols("a.d", [
      "int assist(int value) { return value; }",
      "string assist(string value) { return value; }",
      "void run() {",
      "    int localVar = assist(1);",
      "    int nested() { return 2; }",
      "}",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "assist")).toHaveLength(1);
    expect(f.defs.map((d) => d.name)).not.toContain("localVar");
    expect(f.defs.map((d) => d.name)).not.toContain("nested");
  });

  test("谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.d", [
      "module app.main;",
      "import app.helper;",
      "int assist2() { return 1; }",
      "void run() { assist2(); }",
    ].join("\n"));
    graph.upsertFile("src/helper.d",
      "module app.helper;\nint assist2() { return 2; }\n"
      + "int assist() { return assist2(); }");
    const callers = graph.callersOf("assist2").map((c) => c.enclosing);
    expect(callers).toContain("run");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("assist2")).toHaveLength(2);
    // 无 dub 包映射：导入边 external，索引内不猜解析。
    expect(restored.importsOf("src/main.d")
      .find((i) => i.specifier === "app.helper"))
      .toMatchObject({ external: true, resolvedFile: null, inIndex: null });
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "fn main() {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "fn main() {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .d 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-dlang-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "main.d"), MAIN);
      writeFileSync(join(dir, "extra.d"), "int assist2() { return 1; }");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
      expect(out).toContain("extra.d");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
