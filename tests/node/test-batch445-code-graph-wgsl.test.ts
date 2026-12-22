// 第 445 批守卫：代码图谱跨语言第五十七步
// WGSL（本地假仓库）。覆盖：顶层定义（struct/
// alias/fn 入口导出/const·override·var 绑定）、
// 无导入边与 enable 指令行、函数调用计调用、
// 变量/类型用法计引用、字段/局部/参数不登记、
// @属性独立成行与同行、嵌套块注释不误报、
// 同名只登记首个、跨文件谁调用谁与状态往返、
// inspect code 收 .wgsl、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "enable f16;", // 1
  "struct Uniforms {", // 2
  "  view: mat4x4<f32>,", // 3
  "  tint: vec4<f32>,", // 4
  "}", // 5
  "alias Color = vec4<f32>;", // 6
  "@group(0) @binding(0) var<uniform> uniforms: Uniforms;", // 7
  "@group(0) @binding(1) var albedo: texture_2d<f32>;", // 8
  "var<workgroup> tile: array<f32, 64>;", // 9
  "const exposure: f32 = 1.2;", // 10
  "override scale: f32 = 2.0;", // 11
  "fn helper(x: f32) -> f32 {", // 12
  "  return x * exposure * scale;", // 13
  "}", // 14
  "@fragment", // 15
  "fn fragMain(@location(0) uv: vec2<f32>) -> @location(0) Color {", // 16
  "  let shade = helper(uv.x);", // 17
  "  return uniforms.tint * shade;", // 18
  "  // helper(0.0) 注释不算", // 19
  "}", // 20
].join("\n");

describe("batch445 code graph wgsl", () => {
  test("顶层定义与入口导出", () => {
    const f = parseFileSymbols("src/shader.wgsl", MAIN);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Uniforms")).toMatchObject(
      { kind: "class", line: 2, exported: true });
    expect(byName.get("Color")).toMatchObject(
      { kind: "type", line: 6, exported: true });
    expect(byName.get("uniforms")).toMatchObject(
      { kind: "const", line: 7, exported: true });
    expect(byName.get("albedo")).toMatchObject(
      { kind: "const", line: 8, exported: true });
    expect(byName.get("tile")).toMatchObject(
      { kind: "const", line: 9, exported: false });
    expect(byName.get("exposure")).toMatchObject(
      { kind: "const", line: 10, exported: false });
    expect(byName.get("scale")).toMatchObject(
      { kind: "const", line: 11, exported: true });
    expect(byName.get("helper")).toMatchObject(
      { kind: "function", line: 12, exported: false });
    expect(byName.get("fragMain")).toMatchObject(
      { kind: "function", line: 16, exported: true });
    expect(byName.has("view")).toBe(false);
    expect(byName.has("tint")).toBe(false);
    expect(byName.has("x")).toBe(false);
    expect(byName.has("uv")).toBe(false);
    expect(byName.has("shade")).toBe(false);
    expect(byName.has("f16")).toBe(false);
  });

  test("无导入边，enable 指令行不算引用", () => {
    const f = parseFileSymbols("src/shader.wgsl", MAIN);
    expect(f.imports).toEqual([]);
    expect(f.refs.filter((r) => r.line === 1)).toEqual([]);
  });

  test("引用口径：调用计调用，变量/类型用法计引用", () => {
    const f = parseFileSymbols("src/shader.wgsl", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("helper")).toEqual([
      expect.objectContaining({ line: 17, call: true, enclosing: "fragMain" }),
    ]);
    expect(ref("exposure")).toEqual([
      expect.objectContaining({ line: 13, call: false, enclosing: "helper" }),
    ]);
    expect(ref("scale").map((r) => r.line)).toEqual([13]);
    expect(ref("Uniforms").map((r) => r.line)).toEqual([7]);
    expect(ref("Color").map((r) => r.line)).toEqual([16]);
    expect(ref("uniforms").map((r) => r.line)).toEqual([18]);
    expect(ref("tint")).toEqual([]);
    expect(ref("location")).toEqual([]);
    expect(ref("binding")).toEqual([]);
  });

  test("compute 入口同行属性与 workgroup 变量", () => {
    const f = parseFileSymbols("src/compute.wgsl", [
      "var<storage, read_write> outData: array<vec4<f32>>;", // 1
      "fn helper(x: f32) -> f32 { return x; }", // 2
      "@compute @workgroup_size(64)", // 3
      "fn computeMain(@builtin(global_invocation_id) id: vec3<u32>) {", // 4
      "  outData[id.x] = vec4<f32>(helper(1.0));", // 5
      "}", // 6
      "@vertex fn vertMain(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {", // 7
      "  return vec4<f32>(0.0);", // 8
      "}", // 9
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("outData")).toMatchObject(
      { kind: "const", line: 1, exported: true });
    expect(byName.get("computeMain")).toMatchObject(
      { kind: "function", line: 4, exported: true });
    expect(byName.get("vertMain")).toMatchObject(
      { kind: "function", line: 7, exported: true });
    expect(byName.has("id")).toBe(false);
    expect(byName.has("vid")).toBe(false);
    expect(f.refs.filter((r) => r.name === "outData")).toEqual([
      expect.objectContaining({ line: 5, call: false, enclosing: "computeMain" }),
    ]);
    expect(f.refs.filter((r) => r.name === "helper")).toEqual([
      expect.objectContaining({ line: 5, call: true, enclosing: "computeMain" }),
    ]);
  });

  test("跨行签名与参数类型逗号", () => {
    const f = parseFileSymbols("src/vars.wgsl", [
      "const weights: array<f32, 4> = array<f32, 4>(1.0, 2.0, 3.0, 4.0);", // 1
      "fn shade(base: vec3<f32>,", // 2
      "         amount: f32) -> vec3<f32> {", // 3
      "  return base * amount * weights[0];", // 4
      "}", // 5
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("weights")).toMatchObject(
      { kind: "const", line: 1, exported: false });
    expect(byName.get("shade")).toMatchObject(
      { kind: "function", line: 2 });
    expect(byName.has("base")).toBe(false);
    expect(byName.has("amount")).toBe(false);
    expect(f.refs.filter((r) => r.name === "weights")).toEqual([
      expect.objectContaining({ line: 4, call: false, enclosing: "shade" }),
    ]);
  });

  test("同名函数只登记首个", () => {
    const f = parseFileSymbols("src/over.wgsl", [
      "fn pick(x: f32) -> f32 { return x; }", // 1
      "fn pick(x: vec2<f32>) -> f32 { return x.x; }", // 2
      "@compute @workgroup_size(1) fn main() { _ = pick(1.0); }", // 3
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "pick")).toHaveLength(1);
    expect(f.defs.find((d) => d.name === "pick")!.line).toBe(1);
    expect(f.refs.filter((r) => r.name === "pick")).toEqual([
      expect.objectContaining({ line: 3, call: true, enclosing: "main" }),
    ]);
  });

  test("嵌套块注释不误报", () => {
    const f = parseFileSymbols("src/noise.wgsl", [
      "/* outer /* nested fn ghost() {} */", // 1
      "   const phantom: f32 = 0.0; */", // 2
      "const gain: f32 = 1.0;", // 3
      "@compute @workgroup_size(1) fn main() { let y = gain; }", // 4
    ].join("\n"));
    expect(f.defs.map((d) => d.name)).toEqual(["gain", "main"]);
    expect(f.refs.filter((r) => r.name === "gain")).toEqual([
      expect.objectContaining({ line: 4, call: false }),
    ]);
  });

  test("结构体字段属性与局部变量不登记", () => {
    const f = parseFileSymbols("src/io.wgsl", [
      "struct VertexOut {", // 1
      "  @builtin(position) pos: vec4<f32>,", // 2
      "  @location(0) uv: vec2<f32>,", // 3
      "}", // 4
      "@vertex fn vertMain() -> VertexOut {", // 5
      "  var out: VertexOut;", // 6
      "  out.pos = vec4<f32>(0.0);", // 7
      "  return out;", // 8
      "}", // 9
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("VertexOut")).toMatchObject(
      { kind: "class", line: 1, exported: true });
    expect(byName.get("vertMain")).toMatchObject(
      { kind: "function", line: 5, exported: true });
    expect(byName.has("pos")).toBe(false);
    expect(byName.has("uv")).toBe(false);
    expect(byName.has("out")).toBe(false);
    expect(f.refs.filter((r) => r.name === "VertexOut").map((r) => r.line))
      .toEqual([5, 6]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/shader.wgsl", MAIN);
    graph.upsertFile("src/common.wgsl",
      "fn helper(x: f32) -> f32 { return x; }\n");
    expect(graph.definitionsOf("helper")).toHaveLength(2);
    expect(graph.callersOf("helper").map((c) => c.file))
      .toContain("src/shader.wgsl");
    expect(graph.calleesOf("src/shader.wgsl", "fragMain")).toEqual(["helper"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("helper")).toHaveLength(2);
  });

  test("拒绝其余扩展名，inspect code 收 .wgsl", async () => {
    expect(() => parseFileSymbols("a.cad", "void main() {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.cad", "void main() {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch445-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "shader.wgsl"), MAIN);
      expect(await inspectCode(dir, "helper")).toContain("helper");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
