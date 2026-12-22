// 第 386 批守卫：代码图谱跨语言第二十六步 Nim（本地假仓库）。
// 覆盖：proc/func/method/type 段/const·var 定义与 * 导出
// 判定、import/from/include/export 导入边与相对模块解析、
// 段条目与各类 proc、注释/块注释/三引号/原始串/反引号
// 不误报、成员/标签/pragma 引用口径与命令式调用、
// inspect code 收 .nim、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "import std/[strutils, tables]", // 1
  "import ./helper", // 2
  "from ./gadget import assist, limit as cap", // 3
  "import ../util as u", // 4
  "export helper", // 5
  "const limit* = 3", // 6
  "var counter* = 0", // 7
  "type", // 8
  "  Color* = enum", // 9
  "    red, green", // 10
  "  Widget* = object", // 11
  "    title*: string", // 12
  "    count: int", // 13
  "  Handler* = proc (x: int): int", // 14
  "  Shape* = ref object of RootObj", // 15
  "proc render*(w: Widget): string =", // 16
  "  result = helper.assist(w.title)", // 17
  "  discard assist(limit)", // 18
  "method draw*(w: Widget) =", // 19
  "  echo render(w)", // 20
  "  counter += limit", // 21
  "proc run*() =", // 22
  '  var w = Widget(title: "x", count: limit)', // 23
  "  echo w.render()", // 24
  "  render w", // 25
  "  let local = assist2(limit = 1)", // 26
  "  echo Color.red", // 27
  '  echo strutils.split("a,b")', // 28
  "proc assist2(n: int): int {.inline.} = n + limit", // 29
].join("\n");

describe("第386批 code graph Nim", () => {
  test("proc/method/type 段/const·var 定义与 * 导出判定", () => {
    const f = parseFileSymbols("src/main.nim", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("const:limit")).toMatchObject({ exported: true, line: 6 });
    expect(byNameKind.get("const:counter")).toMatchObject({ exported: true, line: 7 });
    expect(byNameKind.get("enum:Color")).toMatchObject({ exported: true, line: 9 });
    expect(byNameKind.get("class:Widget")).toMatchObject({ exported: true, line: 11 });
    expect(byNameKind.get("type:Handler")).toMatchObject({ exported: true, line: 14 });
    expect(byNameKind.get("class:Shape")).toMatchObject({ exported: true, line: 15 });
    expect(byNameKind.get("function:render")).toMatchObject({ exported: true, line: 16 });
    expect(byNameKind.get("method:draw")).toMatchObject({ exported: true, line: 19 });
    expect(byNameKind.get("function:run")).toMatchObject({ exported: true, line: 22 });
    expect(byNameKind.get("function:assist2")).toMatchObject({ exported: false, line: 29 });
    // 字段、枚举值、局部变量不登记定义。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("title");
    expect(names).not.toContain("count");
    expect(names).not.toContain("red");
    expect(names).not.toContain("local");
    expect(names).not.toContain("w");
  });

  test("导入边：括号展开/相对解析/from 名/as 别名/export 再导出", () => {
    const f = parseFileSymbols("src/main.nim", MAIN);
    expect(f.imports).toHaveLength(6);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("std/strutils")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [{ imported: "strutils", local: "strutils" }],
    });
    expect(bySpec.get("std/tables")).toMatchObject({
      external: true, resolvedFile: null,
      names: [{ imported: "tables", local: "tables" }],
    });
    expect(bySpec.get("./helper")).toMatchObject({
      external: false, resolvedFile: "src/helper.nim", reexport: false,
      names: [{ imported: "helper", local: "helper" }],
    });
    expect(bySpec.get("./gadget")).toMatchObject({
      external: false, resolvedFile: "src/gadget.nim",
      names: [
        { imported: "assist", local: "assist" },
        { imported: "limit", local: "cap" },
      ],
    });
    expect(bySpec.get("../util")).toMatchObject({
      external: false, resolvedFile: "util.nim",
      names: [{ imported: "util", local: "u" }],
    });
    expect(bySpec.get("helper")).toMatchObject({
      external: true, resolvedFile: null, reexport: true,
      names: [{ imported: "helper", local: "helper" }],
    });
  });

  test("引用：成员/标签不计，限定段/类型名/命令式调用计", () => {
    const f = parseFileSymbols("src/main.nim", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    // limit：assist 实参/构造字段值/assist2 体计；命名参数
    // 标签 limit = 1（26 行）与定义行不计。
    expect(refs("limit").map((r) => r.line)).toEqual([18, 21, 23, 29]);
    // render：括号调用与命令式 render w 计，w.render()
    // 成员名（UFCS）不计。
    expect(refs("render")).toEqual([
      expect.objectContaining({ line: 20, call: true, enclosing: "draw" }),
      expect.objectContaining({ line: 25, call: true, enclosing: "run" }),
    ]);
    expect(refs("Widget").map((r) => r.line)).toEqual([16, 19, 23]);
    expect(refs("helper").map((r) => r.line)).toEqual([17]);
    expect(refs("assist")).toEqual([
      expect.objectContaining({ line: 18, call: true, enclosing: "render" }),
    ]);
    expect(refs("counter").map((r) => r.line)).toEqual([21]);
    expect(refs("Color").map((r) => r.line)).toEqual([27]);
    expect(refs("red")).toHaveLength(0);
    expect(refs("strutils").map((r) => r.line)).toEqual([28]);
    expect(refs("assist2")).toEqual([
      expect.objectContaining({ line: 26, call: true, enclosing: "run" }),
    ]);
  });

  test("段条目与 func/iterator/template/macro/converter/concept", () => {
    const f = parseFileSymbols("src/main.nim", [
      "const",
      "  limit* = 3",
      "  size = 4",
      "var",
      "  counter*, total: int",
      'let title* = "x"',
      "type Drawable* = concept",
      "  proc draw(w: Self)",
      "type Id* = distinct int",
      "func double*(n: int): int = n * 2",
      "iterator items*(): int = yield limit",
      "template twice*(body: untyped) = body; body",
      "macro build*(): untyped = discard",
      "converter toInt*(s: string): int = limit",
      "proc outer*() =",
      "  proc inner() = discard",
      "  let local = double(limit)",
    ].join("\n"));
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("const:limit")).toMatchObject({ exported: true });
    expect(byNameKind.get("const:size")).toMatchObject({ exported: false });
    expect(byNameKind.get("const:counter")).toMatchObject({ exported: true });
    expect(byNameKind.get("const:total")).toMatchObject({ exported: false });
    expect(byNameKind.get("const:title")).toMatchObject({ exported: true });
    expect(byNameKind.get("interface:Drawable")).toMatchObject({ exported: true });
    expect(byNameKind.get("type:Id")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:double")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:items")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:twice")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:build")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:toInt")).toMatchObject({ exported: true });
    // concept 体签名、嵌套 proc、局部变量不登记。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("draw");
    expect(names).not.toContain("inner");
    expect(names).not.toContain("local");
    expect(f.refs.filter((r) => r.name === "double")).toEqual([
      expect.objectContaining({ line: 17, call: true, enclosing: "outer" }),
    ]);
  });

  test("注释/嵌套块注释/三引号/原始串/反引号/pragma 不误报", () => {
    const f = parseFileSymbols("a.nim", [
      "const limit* = 3", // 1
      "proc helper*() {.limit.} = discard", // 2
      "# helper limit comment", // 3
      "#[ block helper", // 4
      "   #[ nested limit ]#", // 5
      "   still comment helper ]#", // 6
      "proc run*() =", // 7
      '  let a = """helper limit', // 8
      '  helper"""', // 9
      '  let b = r"helper "" limit"', // 10
      "  let c = 'x'", // 11
      "  echo helper()", // 12
      "  echo `helper`()", // 13
      "  echo limit", // 14
    ].join("\n"));
    // helper 只在两处真调用计；pragma/注释/字符串内不计。
    expect(f.refs.filter((r) => r.name === "helper")).toEqual([
      expect.objectContaining({ line: 12, call: true, enclosing: "run" }),
      expect.objectContaining({ line: 13, call: true, enclosing: "run" }),
    ]);
    expect(f.refs.filter((r) => r.name === "limit")).toEqual([
      expect.objectContaining({ line: 14, call: false, enclosing: "run" }),
    ]);
  });

  test("导入变体：跨行括号/except/from nil/include/注释不算", () => {
    const f = parseFileSymbols("src/main.nim", [
      "import std/[",
      "  os,",
      "  strformat",
      "]",
      "import helper except assist",
      "from gadget import nil",
      "include ./part",
      "# import fake",
      'let s = "import alsofake"',
    ].join("\n"));
    expect(f.imports).toHaveLength(5);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("std/os")).toMatchObject({
      line: 1, external: true, resolvedFile: null,
      names: [{ imported: "os", local: "os" }],
    });
    expect(bySpec.get("std/strformat")).toMatchObject({
      line: 1, external: true, resolvedFile: null,
    });
    expect(bySpec.get("helper")).toMatchObject({
      external: true, resolvedFile: null,
      names: [{ imported: "helper", local: "helper" }],
    });
    expect(bySpec.get("gadget")).toMatchObject({
      external: true, resolvedFile: null,
      names: [{ imported: "gadget", local: "gadget" }],
    });
    expect(bySpec.get("./part")).toMatchObject({
      external: false, resolvedFile: "src/part.nim", names: [],
    });
  });

  test("谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.nim", MAIN);
    graph.upsertFile("src/helper.nim",
      "proc assist*(title: string): string = title\n"
      + "proc assist2*() = discard assist(\"x\")");
    const callers = graph.callersOf("assist2").map((c) => c.enclosing);
    expect(callers).toContain("run");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Widget")).toHaveLength(1);
    expect(restored.definitionsOf("assist")).toHaveLength(1);
    expect(restored.importsOf("src/main.nim")
      .find((i) => i.specifier === "./helper")?.inIndex)
      .toBe("src/helper.nim");
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "def helper; end"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "def helper; end"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .nim 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-nim-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "main.nim"), MAIN);
      writeFileSync(join(dir, "extra.nim"), "proc assist2*() = discard");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
      expect(out).toContain("main.nim");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
