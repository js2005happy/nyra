// 第 384 批守卫：代码图谱跨语言第二十五步 Zig（本地假仓库）。
// 覆盖：fn/容器 const（struct/enum/union/opaque/error）/
// const/var 定义与 pub/export 导出判定、@import 相对路径
// 解析与裸包名 external、pub const 再导出、@cInclude、
// 多行字符串/字符/注释不误报、成员/枚举字面量/内建/
// 标签引用口径、inspect code 收 .zig、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  'const std = @import("std");', // 1
  'const helper = @import("helper.zig");', // 2
  'pub const gadget = @import("lib/gadget.zig");', // 3
  'const c = @cImport({ @cInclude("stdio.h") });', // 4
  "pub const limit: u32 = 3;", // 5
  "var counter: u32 = 0;", // 6
  "pub const Color = enum { red, green };", // 7
  "pub const Widget = struct {", // 8
  "    title: []const u8,", // 9
  "    count: u32 = 0,", // 10
  "    pub const max = 10;", // 11
  "    pub fn render(self: *Widget) void {", // 12
  "        _ = helper.assist(self.title);", // 13
  "        self.draw();", // 14
  "    }", // 15
  "    fn draw(self: *Widget) void {", // 16
  "        _ = limit;", // 17
  "        self.render();", // 18
  "    }", // 19
  "    pub fn make(title: []const u8) Widget {", // 20
  "        return .{ .title = title, .count = limit };", // 21
  "    }", // 22
  "};", // 23
  "pub fn run() void {", // 24
  '    var w = Widget.make("x");', // 25
  "    w.render();", // 26
  "    const local = assist2(limit);", // 27
  "    _ = local;", // 28
  "    _ = counter;", // 29
  "    _ = Color.red;", // 30
  '    std.debug.print("{d}", .{limit});', // 31
  "}", // 32
  "fn assist2(n: u32) u32 { return n + limit; }", // 33
  'test "run works" {', // 34
  "    run();", // 35
  "}", // 36
].join("\n");

describe("第384批 code graph Zig", () => {
  test("fn/容器/const/var 定义与 pub 导出判定", () => {
    const f = parseFileSymbols("src/main.zig", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("const:c")).toMatchObject({ exported: false, line: 4 });
    expect(byNameKind.get("const:limit")).toMatchObject({ exported: true, line: 5 });
    expect(byNameKind.get("const:counter")).toMatchObject({ exported: false, line: 6 });
    expect(byNameKind.get("enum:Color")).toMatchObject({ exported: true, line: 7 });
    expect(byNameKind.get("class:Widget")).toMatchObject({ exported: true, line: 8 });
    expect(byNameKind.get("const:max")).toMatchObject({ exported: true, line: 11 });
    expect(byNameKind.get("method:render")).toMatchObject({ exported: true, line: 12 });
    expect(byNameKind.get("method:draw")).toMatchObject({ exported: false, line: 16 });
    expect(byNameKind.get("method:make")).toMatchObject({ exported: true, line: 20 });
    expect(byNameKind.get("function:run")).toMatchObject({ exported: true, line: 24 });
    expect(byNameKind.get("function:assist2")).toMatchObject({ exported: false, line: 33 });
    // 字段、枚举成员、局部变量、@import 本地名不登记定义。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("title");
    expect(names).not.toContain("count");
    expect(names).not.toContain("red");
    expect(names).not.toContain("local");
    expect(names).not.toContain("w");
    expect(names).not.toContain("std");
    expect(names).not.toContain("helper");
    expect(names).not.toContain("gadget");
  });

  test("导入边：相对路径解析、裸包名 external、pub 再导出、@cInclude", () => {
    const f = parseFileSymbols("src/main.zig", MAIN);
    expect(f.imports).toHaveLength(4);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("std")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [{ imported: "std", local: "std" }],
    });
    expect(bySpec.get("helper.zig")).toMatchObject({
      external: false, resolvedFile: "src/helper.zig", reexport: false,
      names: [{ imported: "helper", local: "helper" }],
    });
    expect(bySpec.get("lib/gadget.zig")).toMatchObject({
      external: false, resolvedFile: "src/lib/gadget.zig", reexport: true,
      names: [{ imported: "gadget", local: "gadget" }],
    });
    expect(bySpec.get("stdio.h")).toMatchObject({
      external: true, resolvedFile: null, names: [],
    });
  });

  test("引用：成员/枚举字面量不计，self 方法与类型名计", () => {
    const f = parseFileSymbols("src/main.zig", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    // limit：draw/make/run/assist2 内计；定义行不计。
    expect(refs("limit").map((r) => r.line)).toEqual([17, 21, 27, 31, 33]);
    // render：self.render() 计，w.render() 成员名不计。
    expect(refs("render")).toEqual([
      expect.objectContaining({ line: 18, call: true, enclosing: "draw" }),
    ]);
    expect(refs("draw")).toEqual([
      expect.objectContaining({ line: 14, call: true, enclosing: "render" }),
    ]);
    // Widget：参数/返回类型与 Widget.make 限定段计；
    // make 成员名不计。
    expect(refs("Widget").map((r) => r.line)).toEqual([12, 16, 20, 25]);
    expect(refs("make")).toHaveLength(0);
    expect(refs("helper").map((r) => r.line)).toEqual([13]);
    expect(refs("assist")).toHaveLength(0);
    expect(refs("counter").map((r) => r.line)).toEqual([29]);
    expect(refs("Color").map((r) => r.line)).toEqual([30]);
    expect(refs("red")).toHaveLength(0);
    expect(refs("std").map((r) => r.line)).toEqual([31]);
    expect(refs("assist2")).toEqual([
      expect.objectContaining({ line: 27, call: true, enclosing: "run" }),
    ]);
    expect(refs("run")).toEqual([
      expect.objectContaining({ line: 35, call: true }),
    ]);
  });

  test("error 集/union/opaque/extern/export/引号标识符/多行字符串", () => {
    const f = parseFileSymbols("a.zig", [
      "pub const Failure = error{ OutOfMemory, Invalid };", // 1
      "pub const Value = union(enum) { int: i64, text: []const u8 };", // 2
      "pub const Handle = opaque {};", // 3
      "extern fn puts(s: [*:0]const u8) c_int;", // 4
      "export fn entry() void { helper(); helper2(); }", // 5
      'pub fn @"helper2"() void {}', // 6
      "fn helper() void {", // 7
      "    const msg =", // 8
      "        \\\\helper limit multiline", // 9
      "        \\\\second line", // 10
      "    ;", // 11
      "    _ = msg;", // 12
      "    const ch = 'x';", // 13
      "    _ = ch;", // 14
      "    // helper comment", // 15
      '    const s = "helper in string";', // 16
      "    _ = s;", // 17
      "    blk: {", // 18
      "        break :blk;", // 19
      "    }", // 20
      "    _ = Failure.OutOfMemory;", // 21
      "}", // 22
    ].join("\n"));
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("type:Failure")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Value")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Handle")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:puts")).toMatchObject({ exported: false });
    expect(byNameKind.get("function:entry")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:helper2")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:helper")).toMatchObject({ exported: false });
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("OutOfMemory");
    expect(names).not.toContain("msg");
    expect(names).not.toContain("int");
    // helper 只在 entry 计调用；多行字符串/注释/普通字符串不计。
    expect(f.refs.filter((r) => r.name === "helper")).toEqual([
      expect.objectContaining({ line: 5, call: true, enclosing: "entry" }),
    ]);
    expect(f.refs.filter((r) => r.name === "helper2")).toEqual([
      expect.objectContaining({ line: 5, call: true }),
    ]);
    expect(f.refs.filter((r) => r.name === "Failure").map((r) => r.line))
      .toEqual([21]);
    expect(f.refs.filter((r) => r.name === "OutOfMemory")).toHaveLength(0);
  });

  test("嵌套容器与局部定义不冒充", () => {
    const f = parseFileSymbols("a.zig", [
      "pub const Outer = struct {",
      "    pub const Inner = struct {",
      "        pub fn ping() void {}",
      "    };",
      "    pub fn run() void {",
      "        const local = 1;",
      "        _ = local;",
      "        Inner.ping();",
      "    }",
      "};",
      "fn top() void {",
      "    const shadow = 2;",
      "    _ = shadow;",
      "}",
    ].join("\n"));
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("class:Outer")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Inner")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:ping")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:run")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:top")).toMatchObject({ exported: false });
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("local");
    expect(names).not.toContain("shadow");
    expect(f.refs.filter((r) => r.name === "Inner").map((r) => r.line))
      .toEqual([8]);
    expect(f.refs.filter((r) => r.name === "ping")).toHaveLength(0);
  });

  test("导入变体：父目录相对/usingnamespace/注释字符串不算", () => {
    const f = parseFileSymbols("src/deep/main.zig", [
      'const root = @import("root");',
      'const util = @import("../util.zig");',
      'const builtin = @import("builtin");',
      'pub usingnamespace @import("exports.zig");',
      '// const fake = @import("fake.zig");',
      'const s = "@import(\\"alsofake.zig\\")";',
      "fn f() void { _ = util; _ = root; _ = s; }",
    ].join("\n"));
    expect(f.imports).toHaveLength(4);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("root")).toMatchObject({
      external: true, resolvedFile: null,
      names: [{ imported: "root", local: "root" }],
    });
    expect(bySpec.get("../util.zig")).toMatchObject({
      external: false, resolvedFile: "src/util.zig",
      names: [{ imported: "util", local: "util" }],
    });
    expect(bySpec.get("builtin")).toMatchObject({
      external: true, resolvedFile: null,
    });
    expect(bySpec.get("exports.zig")).toMatchObject({
      external: false, resolvedFile: "src/deep/exports.zig",
      names: [], reexport: true,
    });
  });

  test("谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.zig", MAIN);
    graph.upsertFile("src/helper.zig",
      "pub fn assist(title: []const u8) void { _ = title; }\n"
      + "pub fn assist2() void { assist(\"x\"); }");
    const callers = graph.callersOf("assist2").map((c) => c.enclosing);
    expect(callers).toContain("run");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Widget")).toHaveLength(1);
    expect(restored.definitionsOf("assist")).toHaveLength(1);
    expect(restored.importsOf("src/main.zig")
      .find((i) => i.specifier === "helper.zig")?.inIndex)
      .toBe("src/helper.zig");
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "proc helper() = discard"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "proc helper() = discard"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .zig 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-zig-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "main.zig"), MAIN);
      writeFileSync(join(dir, "extra.zig"), "pub fn assist2() void {}");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
      expect(out).toContain("main.zig");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
