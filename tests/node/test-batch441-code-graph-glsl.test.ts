// 第 441 批守卫：代码图谱跨语言第五十四步
// GLSL（本地假仓库）。覆盖：顶层定义（struct/
// uniform 块/函数/uniform·in·out 变量/全局/
// #define，宿主接口面导出）、#include 两种
// 形态导入边、函数调用计调用、变量/类型用法
// 计引用、字段/局部/参数不登记、注释不误报、
// 同名只登记首个、跨文件谁调用谁与状态往返、
// inspect code 收 .glsl/.vert/.frag、其余
// 扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "#version 330 core", // 1
  '#include "common.glsl"', // 2
  "#define MAX_LIGHTS 4", // 3
  "struct Light {", // 4
  "  vec3 position;", // 5
  "  vec3 color;", // 6
  "};", // 7
  "layout(std140) uniform Camera {", // 8
  "  mat4 view;", // 9
  "} camera;", // 10
  "uniform sampler2D albedo;", // 11
  "uniform Light sun;", // 12
  "in vec2 vUv;", // 13
  "layout(location = 0) out vec4 fragColor;", // 14
  "const float exposure = 1.2;", // 15
  "float helper(float x) {", // 16
  "  return x * exposure;", // 17
  "}", // 18
  "void main() {", // 19
  "  vec3 tint = sun.color;", // 20
  "  float shade = helper(vUv.x);", // 21
  "  fragColor = texture(albedo, vUv) * shade;", // 22
  "  // helper(0.0) 注释不算", // 23
  "}", // 24
].join("\n");

describe("batch441 code graph glsl", () => {
  test("顶层定义与宿主接口面导出", () => {
    const f = parseFileSymbols("src/shader.frag", MAIN);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Light")).toMatchObject(
      { kind: "class", line: 4, exported: true });
    expect(byName.get("Camera")).toMatchObject(
      { kind: "class", line: 8, exported: true });
    expect(byName.get("camera")).toMatchObject(
      { kind: "const", line: 10, exported: true });
    expect(byName.get("albedo")).toMatchObject(
      { kind: "const", line: 11, exported: true });
    expect(byName.get("sun")).toMatchObject(
      { kind: "const", line: 12, exported: true });
    expect(byName.get("vUv")).toMatchObject(
      { kind: "const", line: 13, exported: true });
    expect(byName.get("fragColor")).toMatchObject(
      { kind: "const", line: 14, exported: true });
    expect(byName.get("exposure")).toMatchObject(
      { kind: "const", line: 15, exported: false });
    expect(byName.get("MAX_LIGHTS")).toMatchObject(
      { kind: "const", line: 3, exported: false });
    expect(byName.get("helper")).toMatchObject(
      { kind: "function", line: 16, exported: false });
    expect(byName.get("main")).toMatchObject(
      { kind: "function", line: 19, exported: true });
    expect(byName.has("position")).toBe(false);
    expect(byName.has("view")).toBe(false);
    expect(byName.has("x")).toBe(false);
    expect(byName.has("tint")).toBe(false);
    expect(byName.has("shade")).toBe(false);
  });

  test("导入边：引号相对解析，尖括号 external", () => {
    const f = parseFileSymbols("src/shader.frag", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        specifier: "common.glsl", external: false,
        resolvedFile: "src/common.glsl", names: [],
      }),
    ]);
    const g = parseFileSymbols("src/a.vert", [
      "#include <noise.glsl>",
      "void main() { gl_Position = vec4(0.0); }",
    ].join("\n"));
    expect(g.imports).toEqual([
      expect.objectContaining({
        specifier: "noise.glsl", external: true,
        resolvedFile: null, names: [],
      }),
    ]);
    expect(g.defs.map((d) => d.name)).toEqual(["main"]);
  });

  test("引用口径：调用计调用，变量/类型用法计引用", () => {
    const f = parseFileSymbols("src/shader.frag", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("helper")).toEqual([
      expect.objectContaining({ line: 21, call: true, enclosing: "main" }),
    ]);
    expect(ref("exposure")).toEqual([
      expect.objectContaining({ line: 17, call: false, enclosing: "helper" }),
    ]);
    expect(ref("Light").map((r) => r.line)).toEqual([12]);
    expect(ref("sun").map((r) => r.line)).toEqual([20]);
    expect(ref("vUv").map((r) => r.line)).toEqual([21, 22]);
    expect(ref("albedo").map((r) => r.line)).toEqual([22]);
    expect(ref("fragColor").map((r) => r.line)).toEqual([22]);
    expect(ref("color")).toEqual([]);
    expect(ref("texture")).toEqual([]);
  });

  test("多声明符、数组 uniform 与全局初始化调用", () => {
    const f = parseFileSymbols("src/vars.glsl", [
      "uniform vec3 lights[4], ambient;", // 1
      "float scale = compute();", // 2
      "float compute() { return 2.0; }", // 3
      "vec3 shade(vec3 base,", // 4
      "           float amount) {", // 5
      "  return base * amount * scale;", // 6
      "}", // 7
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("lights")).toMatchObject(
      { kind: "const", line: 1, exported: true });
    expect(byName.get("ambient")).toMatchObject(
      { kind: "const", line: 1, exported: true });
    expect(byName.get("scale")).toMatchObject(
      { kind: "const", line: 2, exported: false });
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
    const f = parseFileSymbols("src/over.glsl", [
      "float pick(float x);", // 1
      "float pick(float x) { return x; }", // 2
      "float pick(vec2 p) { return p.x; }", // 3
      "void main() { pick(1.0); }", // 4
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "pick")).toHaveLength(1);
    expect(f.defs.find((d) => d.name === "pick")!.line).toBe(1);
    expect(f.refs.filter((r) => r.name === "pick")).toEqual([
      expect.objectContaining({ line: 4, call: true, enclosing: "main" }),
    ]);
  });

  test("块注释与预处理行不误报", () => {
    const f = parseFileSymbols("src/noise.glsl", [
      "/* uniform vec3 ghost;", // 1
      "   float phantom() { return 0.0; } */", // 2
      "#extension GL_ARB_separate_shader_objects : enable", // 3
      "precision mediump float;", // 4
      "uniform float gain;", // 5
      "void main() { float y = gain; }", // 6
    ].join("\n"));
    expect(f.defs.map((d) => d.name)).toEqual(["gain", "main"]);
    expect(f.refs.filter((r) => r.name === "gain")).toEqual([
      expect.objectContaining({ line: 6, call: false }),
    ]);
  });

  test("同行 struct 实例与 buffer 块", () => {
    const f = parseFileSymbols("src/blocks.glsl", [
      "struct Fog { float density; } fog;", // 1
      "layout(std430) buffer Particles { vec4 pos[]; } particles;", // 2
      "void main() { float d = fog.density; }", // 3
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Fog")).toMatchObject({ kind: "class", line: 1 });
    expect(byName.get("fog")).toMatchObject({ kind: "const", line: 1 });
    expect(byName.get("Particles")).toMatchObject(
      { kind: "class", line: 2, exported: true });
    expect(byName.get("particles")).toMatchObject(
      { kind: "const", line: 2, exported: true });
    expect(byName.has("density")).toBe(false);
    expect(f.refs.filter((r) => r.name === "fog")).toEqual([
      expect.objectContaining({ line: 3, call: false }),
    ]);
  });

  test("vertex 形态：attribute/varying 与 gl_Position", () => {
    const f = parseFileSymbols("src/mesh.vert", [
      "attribute vec3 position;", // 1
      "varying vec2 uv;", // 2
      "uniform mat4 mvp;", // 3
      "void main() {", // 4
      "  uv = position.xy;", // 5
      "  gl_Position = mvp * vec4(position, 1.0);", // 6
      "}", // 7
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("position")).toMatchObject(
      { kind: "const", line: 1, exported: false });
    expect(byName.get("uv")).toMatchObject({ kind: "const", line: 2 });
    expect(byName.get("mvp")).toMatchObject(
      { kind: "const", line: 3, exported: true });
    expect(f.refs.filter((r) => r.name === "position")
      .map((r) => r.line)).toEqual([5, 6]);
    expect(f.refs.filter((r) => r.name === "mvp")).toEqual([
      expect.objectContaining({ line: 6, call: false, enclosing: "main" }),
    ]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/shader.frag", MAIN);
    graph.upsertFile("src/common.glsl",
      "float helper(float x) { return x; }\n");
    expect(graph.definitionsOf("helper")).toHaveLength(2);
    expect(graph.callersOf("helper").map((c) => c.file))
      .toContain("src/shader.frag");
    expect(graph.calleesOf("src/shader.frag", "main")).toEqual(["helper"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("helper")).toHaveLength(2);
  });

  test("拒绝其余扩展名，inspect code 收 .glsl/.vert/.frag", async () => {
    expect(() => parseFileSymbols("a.cad", "void main() {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.cad", "void main() {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch441-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "shader.frag"), MAIN);
      expect(await inspectCode(dir, "helper")).toContain("helper");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
