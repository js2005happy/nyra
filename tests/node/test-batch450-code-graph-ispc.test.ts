// 第 450 批守卫：代码图谱跨语言第六十一步
// ISPC（本地假仓库）。
// 覆盖：#include 导入边、顶层定义（export 入口/
// task 函数/uniform 全局/struct/static 不导出）、
// 函数调用与 launch 计调用、变量用法计引用、
// 字段/局部/参数不登记、注释不误报、同名只登记
// 首个、跨文件谁调用谁与状态往返、inspect code
// 收 .ispc、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  '#include "common.ispc"', // 1
  "#include <ispc_stdlib>", // 2
  "uniform float coeff[4] = {1.0f, 2.0f, 3.0f, 4.0f};", // 3
  "struct Vec {", // 4
  "  float x;", // 5
  "};", // 6
  "static uniform int hidden;", // 7
  "varying float helper(varying float v) {", // 8
  "  return coeff[0] + v;", // 9
  "}", // 10
  "export void saxpy(uniform float y[], uniform float a) {", // 11
  "  foreach (i = 0 ... 32) {", // 12
  "    y[i] = helper(y[i]) * a + programIndex;", // 13
  "  }", // 14
  "  // saxpy(y, a) 注释不算", // 15
  "}", // 16
  "task void worker(uniform float d[]) {", // 17
  "  saxpy(d, 2.0f);", // 18
  "  d[0] += hidden;", // 19
  "}", // 20
  "export void scale(uniform float d[]) {", // 21
  "  launch [1] worker(d);", // 22
  "  sync;", // 23
  "}", // 24
].join("\n");

describe("batch450 code graph ispc", () => {
  test("顶层定义与导出", () => {
    const f = parseFileSymbols("src/main.ispc", MAIN);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("coeff")).toMatchObject(
      { kind: "const", line: 3, exported: true });
    expect(byName.get("Vec")).toMatchObject(
      { kind: "class", line: 4, exported: false });
    expect(byName.get("hidden")).toMatchObject(
      { kind: "const", line: 7, exported: false });
    expect(byName.get("helper")).toMatchObject(
      { kind: "function", line: 8, exported: true });
    expect(byName.get("saxpy")).toMatchObject(
      { kind: "function", line: 11, exported: true });
    expect(byName.get("worker")).toMatchObject(
      { kind: "function", line: 17, exported: true });
    expect(byName.get("scale")).toMatchObject(
      { kind: "function", line: 21, exported: true });
    expect(byName.has("x")).toBe(false);
    expect(byName.has("v")).toBe(false);
    expect(byName.has("y")).toBe(false);
    expect(byName.has("i")).toBe(false);
  });

  test("include 导入边", () => {
    const f = parseFileSymbols("src/main.ispc", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 1, specifier: "common.ispc",
        resolvedFile: "src/common.ispc", external: false,
      }),
      expect.objectContaining({
        line: 2, specifier: "ispc_stdlib",
        resolvedFile: null, external: true,
      }),
    ]);
  });

  test("引用口径：函数调用计调用，变量计引用", () => {
    const f = parseFileSymbols("src/main.ispc", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("helper")).toEqual([
      expect.objectContaining({ line: 13, call: true, enclosing: "saxpy" }),
    ]);
    expect(ref("saxpy")).toEqual([
      expect.objectContaining({ line: 18, call: true, enclosing: "worker" }),
    ]);
    expect(ref("worker")).toEqual([
      expect.objectContaining({ line: 22, call: true, enclosing: "scale" }),
    ]);
    expect(ref("coeff")).toEqual([
      expect.objectContaining({ line: 9, call: false, enclosing: "helper" }),
    ]);
    expect(ref("hidden")).toEqual([
      expect.objectContaining({ line: 19, call: false, enclosing: "worker" }),
    ]);
  });

  test("同名函数只登记首个", () => {
    const f = parseFileSymbols("src/over.ispc", [
      "varying float pick(varying float x) { return x; }", // 1
      "uniform float pick(uniform float x) { return x; }", // 2
      "export float main2() { return pick(1.0f); }", // 3
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "pick")).toHaveLength(1);
    expect(f.defs.find((d) => d.name === "pick")!.line).toBe(1);
  });

  test("块注释不误报", () => {
    const f = parseFileSymbols("src/noise.ispc", [
      "/* export void ghost(uniform float d[]) {}", // 1
      "   uniform float phantom = 0.0f; */", // 2
      "uniform float gain = 1.0f;", // 3
      "export float main3() { return gain; }", // 4
    ].join("\n"));
    expect(f.defs.map((d) => d.name)).toEqual(["gain", "main3"]);
    expect(f.refs.filter((r) => r.name === "gain")).toEqual([
      expect.objectContaining({ line: 4, call: false }),
    ]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.ispc", MAIN);
    graph.upsertFile("src/common.ispc",
      "export void saxpy(uniform float y[], uniform float a) {}\n");
    expect(graph.definitionsOf("saxpy")).toHaveLength(2);
    expect(graph.callersOf("saxpy").map((c) => c.file))
      .toContain("src/main.ispc");
    expect(graph.calleesOf("src/main.ispc", "worker"))
      .toEqual(["saxpy"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("saxpy")).toHaveLength(2);
  });

  test("拒绝其余扩展名，inspect code 收 .ispc", async () => {
    expect(() => parseFileSymbols("a.cad", "module m() {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.cad", "module m() {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch450-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.ispc"), MAIN);
      expect(await inspectCode(dir, "saxpy")).toContain("saxpy");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
