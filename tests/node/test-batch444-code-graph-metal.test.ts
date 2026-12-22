// 第 444 批守卫：代码图谱跨语言第五十六步
// Metal（本地假仓库）。覆盖：顶层定义（struct/
// using 别名/函数/kernel·vertex·fragment 入口
// 导出/全局变量与 texture·sampler 资源/#define）、
// #include 两种形态导入边、函数调用计调用、
// 变量/类型用法计引用、字段/局部/参数不登记、
// [[属性]] 与地址空间不误报、注释不误报、
// 同名只登记首个、跨文件谁调用谁与状态往返、
// inspect code 收 .metal、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "#include <metal_stdlib>", // 1
  '#include "common.metal"', // 2
  "using namespace metal;", // 3
  "#define MAX_LIGHTS 4", // 4
  "struct Light {", // 5
  "  float3 position;", // 6
  "  float3 color;", // 7
  "};", // 8
  "struct Uniforms {", // 9
  "  float4x4 view;", // 10
  "};", // 11
  "using Color = float4;", // 12
  "constant Light sun = {};", // 13
  "static const float exposure = 1.2;", // 14
  "constexpr sampler linearSampler(coord::normalized);", // 15
  "float helper(float x) {", // 16
  "  return x * exposure;", // 17
  "}", // 18
  "fragment float4 fragMain(float2 uv [[stage_in]],", // 19
  "    texture2d<float> albedo [[texture(0)]],", // 20
  "    constant Uniforms &uniforms [[buffer(0)]]) {", // 21
  "  float3 tint = sun.color;", // 22
  "  float shade = helper(uv.x);", // 23
  "  return albedo.sample(linearSampler, uv) * shade;", // 24
  "  // helper(0.0) 注释不算", // 25
  "}", // 26
].join("\n");

describe("batch444 code graph metal", () => {
  test("顶层定义与入口导出", () => {
    const f = parseFileSymbols("src/shader.metal", MAIN);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Light")).toMatchObject(
      { kind: "class", line: 5, exported: true });
    expect(byName.get("Uniforms")).toMatchObject(
      { kind: "class", line: 9, exported: true });
    expect(byName.get("Color")).toMatchObject(
      { kind: "type", line: 12, exported: true });
    expect(byName.get("sun")).toMatchObject(
      { kind: "const", line: 13, exported: true });
    expect(byName.get("exposure")).toMatchObject(
      { kind: "const", line: 14, exported: false });
    expect(byName.get("linearSampler")).toMatchObject(
      { kind: "const", line: 15, exported: true });
    expect(byName.get("MAX_LIGHTS")).toMatchObject(
      { kind: "const", line: 4, exported: false });
    expect(byName.get("helper")).toMatchObject(
      { kind: "function", line: 16, exported: false });
    expect(byName.get("fragMain")).toMatchObject(
      { kind: "function", line: 19, exported: true });
    expect(byName.has("position")).toBe(false);
    expect(byName.has("view")).toBe(false);
    expect(byName.has("x")).toBe(false);
    expect(byName.has("uv")).toBe(false);
    expect(byName.has("albedo")).toBe(false);
    expect(byName.has("uniforms")).toBe(false);
    expect(byName.has("tint")).toBe(false);
    expect(byName.has("shade")).toBe(false);
    expect(byName.has("metal")).toBe(false);
  });

  test("导入边：引号相对解析，尖括号 external", () => {
    const f = parseFileSymbols("src/shader.metal", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        specifier: "metal_stdlib", external: true,
        resolvedFile: null, names: [],
      }),
      expect.objectContaining({
        specifier: "common.metal", external: false,
        resolvedFile: "src/common.metal", names: [],
      }),
    ]);
  });

  test("引用口径：调用计调用，变量/类型用法计引用", () => {
    const f = parseFileSymbols("src/shader.metal", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("helper")).toEqual([
      expect.objectContaining({ line: 23, call: true, enclosing: "fragMain" }),
    ]);
    expect(ref("exposure")).toEqual([
      expect.objectContaining({ line: 17, call: false, enclosing: "helper" }),
    ]);
    expect(ref("Light").map((r) => r.line)).toEqual([13]);
    expect(ref("Uniforms").map((r) => r.line)).toEqual([21]);
    expect(ref("sun").map((r) => r.line)).toEqual([22]);
    expect(ref("linearSampler").map((r) => r.line)).toEqual([24]);
    expect(ref("color")).toEqual([]);
    expect(ref("sample")).toEqual([]);
    expect(ref("buffer")).toEqual([]);
    expect(ref("texture")).toEqual([]);
  });

  test("kernel 入口、地址空间指针参数与 threadgroup", () => {
    const f = parseFileSymbols("src/compute.metal", [
      "threadgroup float tile[64];", // 1
      "kernel void computeMain(device float4 *out [[buffer(0)]],", // 2
      "    uint2 id [[thread_position_in_grid]]) {", // 3
      "  out[id.x] = float4(tile[0]);", // 4
      "}", // 5
      "vertex float4 vertMain(uint vid [[vertex_id]]) {", // 6
      "  return float4(0);", // 7
      "}", // 8
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("tile")).toMatchObject(
      { kind: "const", line: 1, exported: true });
    expect(byName.get("computeMain")).toMatchObject(
      { kind: "function", line: 2, exported: true });
    expect(byName.get("vertMain")).toMatchObject(
      { kind: "function", line: 6, exported: true });
    expect(byName.has("out")).toBe(false);
    expect(byName.has("id")).toBe(false);
    expect(byName.has("vid")).toBe(false);
    expect(f.refs.filter((r) => r.name === "tile")).toEqual([
      expect.objectContaining({ line: 4, call: false, enclosing: "computeMain" }),
    ]);
  });

  test("多声明符、typedef 与跨行签名", () => {
    const f = parseFileSymbols("src/vars.metal", [
      "typedef float4 Vec4;", // 1
      "constant float scale = compute(), bias = 1.0;", // 2
      "float compute() { return 2.0; }", // 3
      "float3 shade(float3 base,", // 4
      "             float amount) {", // 5
      "  return base * amount * scale;", // 6
      "}", // 7
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Vec4")).toMatchObject(
      { kind: "type", line: 1, exported: true });
    expect(byName.get("scale")).toMatchObject(
      { kind: "const", line: 2, exported: true });
    expect(byName.get("bias")).toMatchObject(
      { kind: "const", line: 2, exported: true });
    expect(byName.get("shade")).toMatchObject(
      { kind: "function", line: 4 });
    expect(byName.has("base")).toBe(false);
    expect(byName.has("amount")).toBe(false);
    expect(f.refs.filter((r) => r.name === "compute")).toEqual([
      expect.objectContaining({ line: 2, call: true }),
    ]);
    expect(f.refs.filter((r) => r.name === "scale")).toEqual([
      expect.objectContaining({ line: 6, call: false, enclosing: "shade" }),
    ]);
  });

  test("函数原型与定义同名只登记首个，重载不逐个登记", () => {
    const f = parseFileSymbols("src/over.metal", [
      "float pick(float x);", // 1
      "float pick(float x) { return x; }", // 2
      "float pick(float2 p) { return p.x; }", // 3
      "kernel void main() { pick(1.0); }", // 4
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "pick")).toHaveLength(1);
    expect(f.defs.find((d) => d.name === "pick")!.line).toBe(1);
    expect(f.refs.filter((r) => r.name === "pick")).toEqual([
      expect.objectContaining({ line: 4, call: true, enclosing: "main" }),
    ]);
  });

  test("块注释与预处理行不误报", () => {
    const f = parseFileSymbols("src/noise.metal", [
      "/* float3 ghost;", // 1
      "   float phantom() { return 0.0; } */", // 2
      "#pragma clang diagnostic ignored \"-Wunused\"", // 3
      "constant float gain = 1.0;", // 4
      "kernel void main() { float y = gain; }", // 5
    ].join("\n"));
    expect(f.defs.map((d) => d.name)).toEqual(["gain", "main"]);
    expect(f.refs.filter((r) => r.name === "gain")).toEqual([
      expect.objectContaining({ line: 5, call: false }),
    ]);
  });

  test("namespace 内定义与 enum class", () => {
    const f = parseFileSymbols("src/ns.metal", [
      "namespace Lighting {", // 1
      "  struct Fog { float density; };", // 2
      "  float apply(float d) { return d; }", // 3
      "}", // 4
      "enum class Mode : uint { Fast, Slow };", // 5
      "kernel void main() { float d = Lighting::apply(1.0); }", // 6
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Lighting")).toMatchObject(
      { kind: "class", line: 1, exported: true });
    expect(byName.get("Fog")).toMatchObject({ kind: "class", line: 2 });
    expect(byName.get("apply")).toMatchObject(
      { kind: "function", line: 3 });
    expect(byName.get("Mode")).toMatchObject(
      { kind: "enum", line: 5, exported: true });
    expect(byName.has("density")).toBe(false);
    expect(byName.has("Fast")).toBe(false);
    expect(f.refs.filter((r) => r.name === "apply")).toEqual([
      expect.objectContaining({ line: 6, call: true }),
    ]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/shader.metal", MAIN);
    graph.upsertFile("src/common.metal",
      "float helper(float x) { return x; }\n");
    expect(graph.definitionsOf("helper")).toHaveLength(2);
    expect(graph.callersOf("helper").map((c) => c.file))
      .toContain("src/shader.metal");
    expect(graph.calleesOf("src/shader.metal", "fragMain")).toEqual(["helper"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("helper")).toHaveLength(2);
  });

  test("拒绝其余扩展名，inspect code 收 .metal", async () => {
    expect(() => parseFileSymbols("a.cad", "void main() {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.cad", "void main() {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch444-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "shader.metal"), MAIN);
      expect(await inspectCode(dir, "helper")).toContain("helper");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
