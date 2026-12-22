// 第 360 批守卫：代码图谱跨语言第十三步 Erlang（本地假仓库）。
// 覆盖：-module/-export 函数头（守卫/多子句去重）/-record/-type/
// -define/-callback 定义与导出标记、-import/-behaviour/-include
// 导入（无应用映射 external、相对 include 解析候选）、引用与谁
// 调用谁（本地调用/fun 引用/宏/记录计，裸原子/远程成员/-spec
// 不计）、注释/字符串/字符/引号原子不误报、inspect code 收
// .erl、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "-module(widget).",
  "-export([render/1, size/0]).",
  "-export_type([size/0]).",
  "-record(widget, {size = 0, name}).",
  "-type size() :: non_neg_integer().",
  "-opaque secret() :: atom().",
  "-define(MAX_SIZE, 10).",
  "-import(helpers, [helper/1]).",
  "",
  "-spec render(#widget{}) -> binary().",
  "render(Widget) ->",
  "    helper(Widget#widget.size),",
  "    shout(Widget).",
  "",
  "size() -> ?MAX_SIZE.",
  "",
  "shout(Widget) when is_record(Widget, widget) ->",
  "    helper(?MAX_SIZE);",
  "shout(_) ->",
  "    ok.",
].join("\n");

const MAIN = [
  "-module(main).",
  "-behaviour(gen_server).",
  "-import(helpers, [helper/1, format/2]).",
  "-include(\"widget.hrl\").",
  "-include_lib(\"kernel/include/file.hrl\").",
  "% -import(fake, [nope/1]).",
  "",
  "main(Widget) ->",
  "    helper(Widget),",
  "    widget:render(Widget),",
  "    F = fun helper/1,",
  "    F(Widget).",
].join("\n");

describe("batch360 code graph erlang", () => {
  test("定义解析：模块/函数/记录/类型/宏与导出标记", () => {
    const f = parseFileSymbols("src/widget.erl", WIDGET);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ["widget", "class", true],
      ["widget", "type", false],
      ["size", "type", true],
      ["secret", "type", false],
      ["MAX_SIZE", "const", false],
      ["render", "function", true],
      ["size", "function", true],
      ["shout", "function", false],
    ]);
  });

  test("导入：-import/-behaviour external，-include 相对解析、-include_lib 不猜", () => {
    const f = parseFileSymbols("src/main.erl", MAIN);
    expect(f.imports.map((i) => [i.specifier, i.resolvedFile, i.external, i.reexport])).toEqual([
      ["gen_server", null, true, false],
      ["helpers", null, true, false],
      ["widget.hrl", "src/widget.hrl", false, false],
      ["kernel/include/file.hrl", null, true, false],
    ]);
    expect(f.imports[0]!.names).toEqual([{ imported: "gen_server", local: "gen_server" }]);
    expect(f.imports[1]!.names).toEqual([
      { imported: "helper", local: "helper" },
      { imported: "format", local: "format" },
    ]);
    expect(f.imports[2]!.names).toEqual([]);
  });

  test("引用与谁调用谁：本地调用/宏/记录计，-spec 与子句头不计", () => {
    const f = parseFileSymbols("src/widget.erl", WIDGET);
    const helperRefs = f.refs.filter((r) => r.name === "helper");
    expect(helperRefs).toHaveLength(2);
    expect(helperRefs.every((r) => r.call)).toBe(true);
    // ?MAX_SIZE 两处计引用，-define 行本身不计。
    expect(f.refs.filter((r) => r.name === "MAX_SIZE")).toHaveLength(2);
    // #widget.size 记录名计一次，-record/-spec 行不计。
    expect(f.refs.filter((r) => r.name === "widget")).toHaveLength(1);
    // render 定义/-spec/-export 行均不计；shout 调用一次、
    // 后续子句头不计。
    expect(f.refs.filter((r) => r.name === "render")).toHaveLength(0);
    expect(f.refs.filter((r) => r.name === "shout")).toHaveLength(1);
    const g = new CodeGraph();
    g.syncFiles({ "src/widget.erl": WIDGET });
    expect(g.callersOf("helper")).toHaveLength(2);
    expect(g.calleesOf("src/widget.erl", "render")).toEqual(["helper", "shout"]);
  });

  test("裸原子、远程成员不计，fun 引用计调用", () => {
    const src = [
      "-module(main).",
      "-import(helpers, [helper/1]).",
      "main(Widget) ->",
      "    A = helper,",
      "    B = widget:helper(Widget),",
      "    C = fun helper/1,",
      "    D = fun widget:helper/1,",
      "    {A, B, C, D}.",
    ].join("\n");
    const f = parseFileSymbols("src/main.erl", src);
    const helperRefs = f.refs.filter((r) => r.name === "helper");
    expect(helperRefs).toHaveLength(1);
    expect(helperRefs[0]!.call).toBe(true);
  });

  test("注释、字符串、字符与引号原子不误报", () => {
    const src = [
      "-module(a).",
      "-import(helpers, [helper/1]).",
      "% helper()",
      "main() ->",
      "    A = \"helper()\",",
      "    B = 'helper',",
      "    C = $h,",
      "    {A, B, C, helper()}.",
    ].join("\n");
    const f = parseFileSymbols("src/a.erl", src);
    expect(f.defs.map((d) => d.name)).toEqual(["a", "main"]);
    expect(f.refs.filter((r) => r.name === "helper")).toHaveLength(1);
  });

  test("export_all 全导出，匿名 fun 不冒充定义", () => {
    const src = [
      "-module(a).",
      "-compile(export_all).",
      "main() ->",
      "    F = fun(X) -> helper(X) end,",
      "    F(1).",
      "helper(X) -> X.",
    ].join("\n");
    const f = parseFileSymbols("src/a.erl", src);
    expect(f.defs.map((d) => [d.name, d.exported])).toEqual([
      ["a", true],
      ["main", true],
      ["helper", true],
    ]);
    expect(f.refs.filter((r) => r.name === "helper")).toHaveLength(1);
  });

  test("callback 认导出，记录字段不冒充定义", () => {
    const src = [
      "-module(behaviour_mod).",
      "-record(state, {count = 0, owner}).",
      "-callback handle(term()) -> ok.",
      "-optional_callbacks([handle/1]).",
    ].join("\n");
    const f = parseFileSymbols("src/behaviour_mod.erl", src);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ["behaviour_mod", "class", true],
      ["state", "type", false],
      ["handle", "function", true],
    ]);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "main = pure ()")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "main = pure ()"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .erl 文件、状态往返含 Erlang 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch360-"));
    try {
      writeFileSync(join(dir, "widget.erl"), WIDGET);
      const out = await inspectCode(dir, "render");
      expect(out).toContain("render");
      expect(out).toContain("widget.erl");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const g = new CodeGraph();
    g.syncFiles({ "src/widget.erl": WIDGET });
    const restored = CodeGraph.fromState(g.toState());
    expect(restored.definitionsOf("render")).toHaveLength(1);
    expect(restored.stats().files).toBe(1);
  });
});
