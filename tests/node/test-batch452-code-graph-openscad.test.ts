// 第 452 批守卫：代码图谱跨语言第六十三步
// OpenSCAD（本地假仓库）。
// 覆盖：include/use 导入边、顶层与嵌套定义
// （module/function/顶层变量、嵌套不导出、
// $ 特殊变量与参数不登记）、模块例化与函数
// 调用计调用、变量用法计引用、内建不计、
// 注释/字符串不误报、同名同 kind 只登记首个、
// 跨文件谁调用谁与状态往返、inspect code 收
// .scad、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "include <lib/helper.scad>;", // 1
  "use <MCAD/boxes.scad>;", // 2
  "$fn = 64;", // 3
  "wall = 2;", // 4
  "size = wall * 10;", // 5
  "function area(w, h = wall) = w * h + helperFn(w);", // 6
  "function helperFn(x) = x * wall;", // 7
  "module widget(depth = wall) {", // 8
  "  cube([size, wall, area(size, 3)]);", // 9
  "  module inner() { sphere(r = wall); }", // 10
  "  inner();", // 11
  "  children();", // 12
  "}", // 13
  "module assembly() {", // 14
  "  widget(depth = 5);", // 15
  "  translate([wall, 0, 0]) widget();", // 16
  "  for (i = [0:2]) cube(i);", // 17
  "}", // 18
  "assembly();", // 19
  "// module Ghost() {} include <ghost.scad>;", // 20
  "/* function phantom(x) = x; */", // 21
  'label = "module Mirage() {} use <mirage.scad>;";', // 22
  "echo(area(2, 3), sin(30), $fn);", // 23
].join("\n");

describe("batch452 code graph openscad", () => {
  test("定义与导出", () => {
    const f = parseFileSymbols("src/main.scad", MAIN);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("wall")).toMatchObject(
      { kind: "const", line: 4, exported: true });
    expect(byName.get("size")).toMatchObject(
      { kind: "const", line: 5, exported: true });
    expect(byName.get("area")).toMatchObject(
      { kind: "function", line: 6, exported: true });
    expect(byName.get("helperFn")).toMatchObject(
      { kind: "function", line: 7, exported: true });
    expect(byName.get("widget")).toMatchObject(
      { kind: "class", line: 8, exported: true });
    expect(byName.get("inner")).toMatchObject(
      { kind: "class", line: 10, exported: false });
    expect(byName.get("assembly")).toMatchObject(
      { kind: "class", line: 14, exported: true });
    expect(byName.get("label")).toMatchObject(
      { kind: "const", line: 22, exported: true });
    expect(byName.has("$fn")).toBe(false);
    expect(byName.has("depth")).toBe(false);
    expect(byName.has("w")).toBe(false);
    expect(byName.has("i")).toBe(false);
    expect(byName.has("Ghost")).toBe(false);
    expect(byName.has("phantom")).toBe(false);
    expect(byName.has("Mirage")).toBe(false);
  });

  test("include/use 导入边", () => {
    const f = parseFileSymbols("src/main.scad", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 1, specifier: "lib/helper.scad",
        resolvedFile: null, external: true, names: [],
      }),
      expect.objectContaining({
        line: 2, specifier: "MCAD/boxes.scad",
        resolvedFile: null, external: true, names: [],
      }),
    ]);
  });

  test("引用口径：例化/函数计调用，变量计引用", () => {
    const f = parseFileSymbols("src/main.scad", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("widget")).toEqual([
      expect.objectContaining({ line: 15, call: true, enclosing: "assembly" }),
      expect.objectContaining({ line: 16, call: true, enclosing: "assembly" }),
    ]);
    expect(ref("area")).toEqual([
      expect.objectContaining({ line: 9, call: true, enclosing: "widget" }),
      expect.objectContaining({ line: 23, call: true }),
    ]);
    expect(ref("helperFn")).toEqual([
      expect.objectContaining({ line: 6, call: true, enclosing: "area" }),
    ]);
    expect(ref("inner")).toEqual([
      expect.objectContaining({ line: 11, call: true }),
    ]);
    expect(ref("assembly")).toEqual([
      expect.objectContaining({ line: 19, call: true }),
    ]);
    expect(ref("wall").map((r) => r.line)).toEqual([5, 6, 7, 8, 9, 10, 16]);
    expect(ref("wall").every((r) => !r.call)).toBe(true);
    expect(ref("size").map((r) => r.line)).toEqual([9, 9]);
  });

  test("内建不计", () => {
    const f = parseFileSymbols("src/main.scad", MAIN);
    for (const n of ["cube", "sphere", "translate", "children",
      "echo", "sin", "for", "$fn"]) {
      expect(f.refs.filter((r) => r.name === n)).toEqual([]);
    }
  });

  test("嵌套 function 不导出，块内赋值不登记", () => {
    const f = parseFileSymbols("src/nested.scad", [
      "module outer() {", // 1
      "  function localFn(x) = x * 2;", // 2
      "  localVar = 3;", // 3
      "  cube(localFn(localVar));", // 4
      "}", // 5
      "top = 1;", // 6
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("outer")).toMatchObject(
      { kind: "class", line: 1, exported: true });
    expect(byName.get("localFn")).toMatchObject(
      { kind: "function", line: 2, exported: false });
    expect(byName.has("localVar")).toBe(false);
    expect(byName.get("top")).toMatchObject(
      { kind: "const", line: 6, exported: true });
  });

  test("同名同 kind 只登记首个", () => {
    const f = parseFileSymbols("src/dup.scad", [
      "module widget() { cube(1); }", // 1
      "module widget() { sphere(1); }", // 2
      "function widget(x) = x;", // 3
      "wall = 1;", // 4
      "wall = 2;", // 5
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "widget" && d.kind === "class"))
      .toHaveLength(1);
    expect(f.defs.filter((d) => d.name === "widget" && d.kind === "function"))
      .toHaveLength(1);
    expect(f.defs.filter((d) => d.name === "wall")).toHaveLength(1);
    expect(f.defs.find((d) => d.name === "wall")!.line).toBe(4);
  });

  test("注释与字符串里的导入不算", () => {
    const f = parseFileSymbols("src/noise.scad", [
      "// include <ghost.scad>;", // 1
      "/* use <phantom.scad>; */", // 2
      'note = "include <mirage.scad>;";', // 3
      "include <real.scad>;", // 4
    ].join("\n"));
    expect(f.imports.map((i) => i.specifier)).toEqual(["real.scad"]);
    expect(f.defs.map((d) => d.name)).toEqual(["note"]);
  });

  test("命名实参标签不计引用", () => {
    const f = parseFileSymbols("src/named.scad", [
      "depth = 4;", // 1
      "module box(depth) {", // 2
      "  cube(depth);", // 3
      "}", // 4
      "box(depth = depth);", // 5
    ].join("\n"));
    // 参数声明与命名实参标签不计；cube(depth) 与
    // 实参值 depth 照计（同名遮蔽残余）。
    expect(f.refs.filter((r) => r.name === "depth").map((r) => r.line))
      .toEqual([3, 5]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.scad", MAIN);
    graph.upsertFile("src/lib/helper.scad",
      "module widget() { cube(1); }\n");
    expect(graph.definitionsOf("widget")).toHaveLength(2);
    expect(graph.callersOf("widget").map((c) => c.file))
      .toEqual(["src/main.scad", "src/main.scad"]);
    expect(graph.calleesOf("src/main.scad", "assembly"))
      .toEqual(["area", "widget"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("widget")).toHaveLength(2);
    expect(restored.importsOf("src/main.scad")
      .find((i) => i.specifier === "lib/helper.scad"))
      .toMatchObject({ external: true, resolvedFile: null, names: [] });
  });

  test("拒绝其余扩展名，inspect code 收 .scad", async () => {
    expect(() => parseFileSymbols("a.cad", "module m() {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.cad", "module m() {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch452-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.scad"), MAIN);
      expect(await inspectCode(dir, "widget")).toContain("widget");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
