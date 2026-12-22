// 第 448 批守卫：代码图谱跨语言第五十九步
// CUDA（本地假仓库）。覆盖：#include 导入边、
// 顶层定义（__global__ kernel/__device__ 函数/
// __constant__ 全局/struct/static 不导出）、
// kernel 启动 <<<>>> 计调用、变量用法计引用、
// 字段/局部/参数不登记、注释不误报、同名只
// 登记首个、跨文件谁调用谁与状态往返、
// inspect code 收 .cu/.cuh、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  '#include "kernels.cuh"', // 1
  "#include <cuda_runtime.h>", // 2
  "__constant__ float coeff[4];", // 3
  "struct Vec {", // 4
  "  float x;", // 5
  "};", // 6
  "static int hidden;", // 7
  "__device__ float helper(float v) {", // 8
  "  return coeff[0] + v;", // 9
  "}", // 10
  "__global__ void __launch_bounds__(256) saxpy(float* y) {", // 11
  "  __shared__ float tile[32];", // 12
  "  tile[threadIdx.x] = helper(y[0]);", // 13
  "  // saxpy<<<1, 1>>>(y) 注释不算", // 14
  "}", // 15
  "int main() {", // 16
  "  saxpy<<<1, 256>>>(nullptr);", // 17
  "  return hidden;", // 18
  "}", // 19
].join("\n");

describe("batch448 code graph cuda", () => {
  test("顶层定义与导出", () => {
    const f = parseFileSymbols("src/main.cu", MAIN);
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
    expect(byName.get("main")).toMatchObject(
      { kind: "function", line: 16, exported: true });
    expect(byName.has("x")).toBe(false);
    expect(byName.has("v")).toBe(false);
    expect(byName.has("y")).toBe(false);
    expect(byName.has("tile")).toBe(false);
  });

  test("include 导入边", () => {
    const f = parseFileSymbols("src/main.cu", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 1, specifier: "kernels.cuh",
        resolvedFile: "src/kernels.cuh", external: false,
      }),
      expect.objectContaining({
        line: 2, specifier: "cuda_runtime.h",
        resolvedFile: null, external: true,
      }),
    ]);
  });

  test("引用口径：kernel 启动与函数调用计调用，变量计引用", () => {
    const f = parseFileSymbols("src/main.cu", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("helper")).toEqual([
      expect.objectContaining({ line: 13, call: true, enclosing: "saxpy" }),
    ]);
    expect(ref("saxpy")).toEqual([
      expect.objectContaining({ line: 17, call: true, enclosing: "main" }),
    ]);
    expect(ref("coeff")).toEqual([
      expect.objectContaining({ line: 9, call: false, enclosing: "helper" }),
    ]);
    expect(ref("hidden")).toEqual([
      expect.objectContaining({ line: 18, call: false, enclosing: "main" }),
    ]);
    expect(ref("tile")).toEqual([]);
  });

  test("头文件 .cuh 类型导出与模板 kernel", () => {
    const f = parseFileSymbols("src/kernels.cuh", [
      "struct Params { float scale; };", // 1
      "template <typename T>", // 2
      "__global__ void scaleKernel(T* data) {}", // 3
      "__host__ __device__ float clampv(float v) { return v; }", // 4
      "void launch(float* d) { scaleKernel<float><<<2, 64>>>(d); }", // 5
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Params")).toMatchObject(
      { kind: "class", line: 1, exported: true });
    expect(byName.get("scaleKernel")).toMatchObject(
      { kind: "function", line: 2, exported: true });
    expect(byName.get("clampv")).toMatchObject(
      { kind: "function", line: 4, exported: true });
    expect(byName.has("scale")).toBe(false);
    expect(f.refs.filter((r) => r.name === "scaleKernel")).toEqual([
      expect.objectContaining({ line: 5, call: true, enclosing: "launch" }),
    ]);
  });

  test("同名函数只登记首个", () => {
    const f = parseFileSymbols("src/over.cu", [
      "__device__ float pick(float x) { return x; }", // 1
      "__device__ float pick(float2 x) { return x.x; }", // 2
      "float main2() { return pick(1.0f); }", // 3
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "pick")).toHaveLength(1);
    expect(f.defs.find((d) => d.name === "pick")!.line).toBe(1);
  });

  test("块注释不误报", () => {
    const f = parseFileSymbols("src/noise.cu", [
      "/* __global__ void ghost() {}", // 1
      "   float phantom = 0.0f; */", // 2
      "__managed__ float gain = 1.0f;", // 3
      "float main3() { return gain; }", // 4
    ].join("\n"));
    expect(f.defs.map((d) => d.name)).toEqual(["gain", "main3"]);
    expect(f.refs.filter((r) => r.name === "gain")).toEqual([
      expect.objectContaining({ line: 4, call: false }),
    ]);
  });

  test("命名空间内定义同收", () => {
    const f = parseFileSymbols("src/ns.cu", [
      "namespace fx {", // 1
      "__device__ float boost(float x) { return x * 2.0f; }", // 2
      "}", // 3
      "float main4() { return fx::boost(1.0f); }", // 4
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("fx")).toMatchObject({ kind: "class", line: 1 });
    expect(byName.get("boost")).toMatchObject(
      { kind: "function", line: 2 });
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.cu", MAIN);
    graph.upsertFile("src/kernels.cuh",
      "__global__ void saxpy(float* y) {}\n");
    expect(graph.definitionsOf("saxpy")).toHaveLength(2);
    expect(graph.callersOf("saxpy").map((c) => c.file))
      .toContain("src/main.cu");
    expect(graph.calleesOf("src/main.cu", "main"))
      .toEqual(["saxpy"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("saxpy")).toHaveLength(2);
  });

  test("拒绝其余扩展名，inspect code 收 .cu", async () => {
    expect(() => parseFileSymbols("a.cad", "void main() {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.cad", "void main() {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch448-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.cu"), MAIN);
      expect(await inspectCode(dir, "saxpy")).toContain("saxpy");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
