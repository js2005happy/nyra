// 第 442 批守卫：代码图谱跨语言第五十五步
// HLSL（本地假仓库）。覆盖：顶层定义（struct/
// cbuffer/函数/全局变量与资源/#define，宿主
// 接口面导出）、#include 两种形态导入边、
// 函数调用计调用、变量/类型用法计引用、
// 字段/局部/参数不登记、注释不误报、同名
// 只登记首个、跨文件谁调用谁与状态往返、
// inspect code 收 .hlsl/.hlsli、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  '#include "common.hlsli"', // 1
  "#define MAX_LIGHTS 4", // 2
  "struct Light {", // 3
  "  float3 position;", // 4
  "  float3 color;", // 5
  "};", // 6
  "cbuffer PerFrame : register(b0) {", // 7
  "  float4x4 view;", // 8
  "};", // 9
  "Texture2D albedo : register(t0);", // 10
  "SamplerState linearSampler : register(s0);", // 11
  "uniform Light sun;", // 12
  "static const float exposure = 1.2;", // 13
  "float helper(float x) {", // 14
  "  return x * exposure;", // 15
  "}", // 16
  "float4 PSMain(float2 uv : TEXCOORD0) : SV_Target {", // 17
  "  float3 tint = sun.color;", // 18
  "  float shade = helper(uv.x);", // 19
  "  return albedo.Sample(linearSampler, uv) * shade;", // 20
  "  // helper(0.0) 注释不算", // 21
  "}", // 22
].join("\n");

describe("batch442 code graph hlsl", () => {
  test("顶层定义与宿主接口面导出", () => {
    const f = parseFileSymbols("src/shader.hlsl", MAIN);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Light")).toMatchObject(
      { kind: "class", line: 3, exported: true });
    expect(byName.get("PerFrame")).toMatchObject(
      { kind: "class", line: 7, exported: true });
    expect(byName.get("albedo")).toMatchObject(
      { kind: "const", line: 10, exported: true });
    expect(byName.get("linearSampler")).toMatchObject(
      { kind: "const", line: 11, exported: true });
    expect(byName.get("sun")).toMatchObject(
      { kind: "const", line: 12, exported: true });
    expect(byName.get("exposure")).toMatchObject(
      { kind: "const", line: 13, exported: false });
    expect(byName.get("MAX_LIGHTS")).toMatchObject(
      { kind: "const", line: 2, exported: false });
    expect(byName.get("helper")).toMatchObject(
      { kind: "function", line: 14, exported: false });
    expect(byName.get("PSMain")).toMatchObject(
      { kind: "function", line: 17, exported: true });
    expect(byName.has("position")).toBe(false);
    expect(byName.has("view")).toBe(false);
    expect(byName.has("x")).toBe(false);
    expect(byName.has("uv")).toBe(false);
    expect(byName.has("tint")).toBe(false);
    expect(byName.has("shade")).toBe(false);
  });

  test("导入边：引号相对解析，尖括号 external", () => {
    const f = parseFileSymbols("src/shader.hlsl", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        specifier: "common.hlsli", external: false,
        resolvedFile: "src/common.hlsli", names: [],
      }),
    ]);
    const g = parseFileSymbols("src/a.hlsli", [
      "#include <noise.hlsli>",
      "float4 main() : SV_Target { return float4(0, 0, 0, 1); }",
    ].join("\n"));
    expect(g.imports).toEqual([
      expect.objectContaining({
        specifier: "noise.hlsli", external: true,
        resolvedFile: null, names: [],
      }),
    ]);
    expect(g.defs.map((d) => d.name)).toEqual(["main"]);
  });

  test("引用口径：调用计调用，变量/类型用法计引用", () => {
    const f = parseFileSymbols("src/shader.hlsl", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("helper")).toEqual([
      expect.objectContaining({ line: 19, call: true, enclosing: "PSMain" }),
    ]);
    expect(ref("exposure")).toEqual([
      expect.objectContaining({ line: 15, call: false, enclosing: "helper" }),
    ]);
    expect(ref("Light").map((r) => r.line)).toEqual([12]);
    expect(ref("sun").map((r) => r.line)).toEqual([18]);
    expect(ref("albedo").map((r) => r.line)).toEqual([20]);
    expect(ref("linearSampler").map((r) => r.line)).toEqual([20]);
    expect(ref("color")).toEqual([]);
    expect(ref("Sample")).toEqual([]);
  });

  test("多声明符、结构化缓冲与跨行签名", () => {
    const f = parseFileSymbols("src/vars.hlsl", [
      "StructuredBuffer<Light> lights;", // 1
      "float scale = compute(), bias;", // 2
      "float compute() { return 2.0; }", // 3
      "float3 shade(float3 base,", // 4
      "             float amount) {", // 5
      "  return base * amount * scale;", // 6
      "}", // 7
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("lights")).toMatchObject(
      { kind: "const", line: 1, exported: true });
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
    const f = parseFileSymbols("src/over.hlsl", [
      "float pick(float x);", // 1
      "float pick(float x) { return x; }", // 2
      "float pick(float2 p) { return p.x; }", // 3
      "void main() { pick(1.0); }", // 4
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "pick")).toHaveLength(1);
    expect(f.defs.find((d) => d.name === "pick")!.line).toBe(1);
    expect(f.refs.filter((r) => r.name === "pick")).toEqual([
      expect.objectContaining({ line: 4, call: true, enclosing: "main" }),
    ]);
  });

  test("块注释与预处理行不误报", () => {
    const f = parseFileSymbols("src/noise.hlsl", [
      "/* float3 ghost;", // 1
      "   float phantom() { return 0.0; } */", // 2
      "#pragma pack_matrix(row_major)", // 3
      "float gain;", // 4
      "void main() { float y = gain; }", // 5
    ].join("\n"));
    expect(f.defs.map((d) => d.name)).toEqual(["gain", "main"]);
    expect(f.refs.filter((r) => r.name === "gain")).toEqual([
      expect.objectContaining({ line: 5, call: false }),
    ]);
  });

  test("namespace 内定义、typedef 与 tbuffer", () => {
    const f = parseFileSymbols("src/ns.hlsl", [
      "namespace Lighting {", // 1
      "  struct Fog { float density; };", // 2
      "  float apply(float d) { return d; }", // 3
      "}", // 4
      "typedef float4 Color;", // 5
      "tbuffer Bones { float4x4 bones[64]; };", // 6
      "void main() { float d = Lighting::apply(1.0); }", // 7
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Lighting")).toMatchObject(
      { kind: "class", line: 1, exported: true });
    expect(byName.get("Fog")).toMatchObject({ kind: "class", line: 2 });
    expect(byName.get("apply")).toMatchObject(
      { kind: "function", line: 3 });
    expect(byName.get("Color")).toMatchObject(
      { kind: "type", line: 5, exported: true });
    expect(byName.get("Bones")).toMatchObject(
      { kind: "class", line: 6, exported: true });
    expect(byName.has("density")).toBe(false);
    expect(byName.has("bones")).toBe(false);
    expect(f.refs.filter((r) => r.name === "apply")).toEqual([
      expect.objectContaining({ line: 7, call: true }),
    ]);
  });

  test("计算着色器属性与 RW 资源", () => {
    const f = parseFileSymbols("src/compute.hlsl", [
      "RWTexture2D<float4> output;", // 1
      "[numthreads(8, 8, 1)]", // 2
      "void CSMain(uint3 id : SV_DispatchThreadID) {", // 3
      "  output[id.xy] = float4(1, 0, 0, 1);", // 4
      "}", // 5
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("output")).toMatchObject(
      { kind: "const", line: 1, exported: true });
    expect(byName.get("CSMain")).toMatchObject(
      { kind: "function", line: 3, exported: true });
    expect(byName.has("id")).toBe(false);
    expect(f.refs.filter((r) => r.name === "output")).toEqual([
      expect.objectContaining({ line: 4, call: false, enclosing: "CSMain" }),
    ]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/shader.hlsl", MAIN);
    graph.upsertFile("src/common.hlsli",
      "float helper(float x) { return x; }\n");
    expect(graph.definitionsOf("helper")).toHaveLength(2);
    expect(graph.callersOf("helper").map((c) => c.file))
      .toContain("src/shader.hlsl");
    expect(graph.calleesOf("src/shader.hlsl", "PSMain")).toEqual(["helper"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("helper")).toHaveLength(2);
  });

  test("拒绝其余扩展名，inspect code 收 .hlsl/.hlsli", async () => {
    expect(() => parseFileSymbols("a.cad", "void main() {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.cad", "void main() {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch442-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "shader.hlsl"), MAIN);
      expect(await inspectCode(dir, "helper")).toContain("helper");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
