// 第 357 批守卫：代码图谱跨语言第十一步 Lua（本地假仓库）。
// 覆盖：全局/local function、表方法（function T.m / T:m、
// T.m = function）、全大写 const 定义与导出标记、require/
// dofile（无 package.path 解析 external、赋值登记本地名、
// 裸 require 不登记）、引用与谁调用谁（self: 计、w./w: 成员/
// 表构造键/goto 标签不计）、-- 与 --[==[ 长注释、[==[ 长
// 字符串不误报、inspect code 收 .lua、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "local MAX_SIZE <const> = 10",
  "DEFAULT_MODE = \"fast\"",
  "local Widget = {}",
  "local function helper(x)",
  "  return x + MAX_SIZE",
  "end",
  "function Widget.new(size)",
  "  local self = setmetatable({}, { __index = Widget })",
  "  self.size = size",
  "  return self",
  "end",
  "function Widget:render()",
  "  helper(self.size)",
  "  self:helper2()",
  "end",
  "function Widget.helper2() end",
  "Widget.shout = function(self) return helper(1) end",
  "local make = function() return Widget end",
  "makeWidget = function() return make() end",
  "function globalFn() return helper(2) end",
].join("\n");

const MAIN = [
  "local util = require \"foo.util\"",
  "local helper = require(\"src.helper\")",
  "require 'side.effect'",
  "local chunk = loadfile(\"scripts/chunk.lua\")",
  "dofile(\"scripts/boot.lua\")",
  "-- local fake = require \"fake\"",
  "local function main()",
  "  util.run()",
  "  helper()",
  "  chunk()",
  "end",
  "main()",
].join("\n");

describe("batch357 code graph lua", () => {
  test("定义解析：function/表方法/赋值函数/const 与导出标记", () => {
    const f = parseFileSymbols("lib/widget.lua", WIDGET);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ["MAX_SIZE", "const", false],
      ["DEFAULT_MODE", "const", true],
      ["helper", "function", false],
      ["new", "method", true],
      ["render", "method", true],
      ["helper2", "method", true],
      ["shout", "method", true],
      ["make", "function", false],
      ["makeWidget", "function", true],
      ["globalFn", "function", true],
    ]);
  });

  test("导入：require/dofile/loadfile external、赋值登记本地名、裸 require 不登记", () => {
    const f = parseFileSymbols("lib/main.lua", MAIN);
    expect(f.imports.map((i) => [i.specifier, i.resolvedFile, i.external, i.reexport])).toEqual([
      ["foo.util", null, true, false],
      ["src.helper", null, true, false],
      ["side.effect", null, true, false],
      ["scripts/chunk.lua", null, true, false],
      ["scripts/boot.lua", null, true, false],
    ]);
    expect(f.imports[0]!.names).toEqual([{ imported: "util", local: "util" }]);
    expect(f.imports[1]!.names).toEqual([{ imported: "helper", local: "helper" }]);
    expect(f.imports[2]!.names).toEqual([]);
    expect(f.imports[3]!.names).toEqual([{ imported: "chunk", local: "chunk" }]);
  });

  test("引用与谁调用谁：self: 计、成员名不计", () => {
    const f = parseFileSymbols("lib/widget.lua", WIDGET);
    const helperRefs = f.refs.filter((r) => r.name === "helper");
    expect(helperRefs).toHaveLength(3);
    expect(helperRefs.every((r) => r.call)).toBe(true);
    // self:helper2() 计一次，function Widget.helper2 定义行不计。
    expect(f.refs.filter((r) => r.name === "helper2")).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "MAX_SIZE")).toHaveLength(1);
    const g = new CodeGraph();
    g.syncFiles({ "lib/widget.lua": WIDGET });
    expect(g.callersOf("helper")).toHaveLength(3);
    expect(g.calleesOf("lib/widget.lua", "render")).toEqual(["helper", "helper2"]);
  });

  test("点/冒号成员、表构造键与 goto 标签不计，前缀名计引用", () => {
    const src = [
      "local util = require \"foo.util\"",
      "local function render() end",
      "local function main(w)",
      "  w.render()",
      "  w:render()",
      "  util.run()",
      "  local t = { render = 1, other = render }",
      "  goto done",
      "  ::done::",
      "  return t",
      "end",
    ].join("\n");
    const f = parseFileSymbols("lib/main.lua", src);
    // 只有表构造值 render 计一次，键名与成员名不计。
    expect(f.refs.filter((r) => r.name === "render")).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "util")).toHaveLength(1);
  });

  test("长注释、长字符串与行注释不误报", () => {
    const src = [
      "local function helper() end",
      "-- helper()",
      "--[[",
      "helper()",
      "]]",
      "--[==[ helper() ]=] still helper() ]==]",
      "local s = [[helper()]]",
      "local t = [==[helper() ]=] helper()]==]",
      "local u = \"helper()\"",
      "helper()",
    ].join("\n");
    const f = parseFileSymbols("lib/a.lua", src);
    expect(f.defs.map((d) => d.name)).toEqual(["helper"]);
    expect(f.refs.filter((r) => r.name === "helper")).toHaveLength(1);
  });

  test("表构造调用计调用，裸调用不冒充定义", () => {
    const src = [
      "local function helper(opts) return opts end",
      "local function main()",
      "  helper { size = 1 }",
      "  unknownFn()",
      "end",
    ].join("\n");
    const f = parseFileSymbols("lib/a.lua", src);
    expect(f.defs.map((d) => d.name)).toEqual(["helper", "main"]);
    const refs = f.refs.filter((r) => r.name === "helper");
    expect(refs).toHaveLength(1);
    expect(refs[0]!.call).toBe(true);
  });

  test("表构造字段函数与匿名函数不冒充定义", () => {
    const src = [
      "local t = {",
      "  run = function() return 1 end,",
      "}",
      "local callbacks = { function() end }",
      "return t",
    ].join("\n");
    const f = parseFileSymbols("lib/a.lua", src);
    expect(f.defs).toEqual([]);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "main = pure ()")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "main = pure ()"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .lua 文件、状态往返含 Lua 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch357-"));
    try {
      writeFileSync(join(dir, "widget.lua"), WIDGET);
      const out = await inspectCode(dir, "helper");
      expect(out).toContain("helper");
      expect(out).toContain("widget.lua");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const g = new CodeGraph();
    g.syncFiles({ "lib/widget.lua": WIDGET });
    const restored = CodeGraph.fromState(g.toState());
    expect(restored.definitionsOf("helper")).toHaveLength(1);
    expect(restored.stats().files).toBe(1);
  });
});
