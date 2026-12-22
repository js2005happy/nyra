// 第 449 批守卫：代码图谱跨语言第六十步
// OpenCL（本地假仓库）+ mac CI pin 修复。
// 覆盖：#include 导入边、顶层定义（__kernel 入口/
// 辅助函数/__constant 全局/struct/static 不导出）、
// 函数调用计调用、变量用法计引用、字段/局部/参数
// 不登记、注释不误报、同名只登记首个、跨文件谁
// 调用谁与状态往返、inspect code 收 .cl、其余
// 扩展名拒绝；gitProcessEnv 透传 DEVELOPER_DIR
// （mac xcrun 垫片）且不漏密钥。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";
import { gitProcessEnv } from "../../src/plugins.ts";

const MAIN = [
  '#include "common.h"', // 1
  "#include <opencl-c.h>", // 2
  "__constant float coeff[4] = {1.0f, 2.0f, 3.0f, 4.0f};", // 3
  "struct Vec {", // 4
  "  float x;", // 5
  "};", // 6
  "static int hidden;", // 7
  "float helper(float v) {", // 8
  "  return coeff[0] + v;", // 9
  "}", // 10
  "__kernel void saxpy(__global float* y, float a) {", // 11
  "  __local float tile[32];", // 12
  "  tile[get_local_id(0)] = helper(y[0]) * a;", // 13
  "  // saxpy(y, a) 注释不算", // 14
  "}", // 15
  "__kernel void scale(__global float* d) {", // 16
  "  saxpy(d, 2.0f);", // 17
  "  d[0] += hidden;", // 18
  "}", // 19
].join("\n");

describe("batch449 code graph opencl", () => {
  test("顶层定义与导出", () => {
    const f = parseFileSymbols("src/main.cl", MAIN);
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
    expect(byName.get("scale")).toMatchObject(
      { kind: "function", line: 16, exported: true });
    expect(byName.has("x")).toBe(false);
    expect(byName.has("v")).toBe(false);
    expect(byName.has("y")).toBe(false);
    expect(byName.has("tile")).toBe(false);
  });

  test("include 导入边", () => {
    const f = parseFileSymbols("src/main.cl", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 1, specifier: "common.h",
        resolvedFile: "src/common.h", external: false,
      }),
      expect.objectContaining({
        line: 2, specifier: "opencl-c.h",
        resolvedFile: null, external: true,
      }),
    ]);
  });

  test("引用口径：函数调用计调用，变量计引用", () => {
    const f = parseFileSymbols("src/main.cl", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("helper")).toEqual([
      expect.objectContaining({ line: 13, call: true, enclosing: "saxpy" }),
    ]);
    expect(ref("saxpy")).toEqual([
      expect.objectContaining({ line: 17, call: true, enclosing: "scale" }),
    ]);
    expect(ref("coeff")).toEqual([
      expect.objectContaining({ line: 9, call: false, enclosing: "helper" }),
    ]);
    expect(ref("hidden")).toEqual([
      expect.objectContaining({ line: 18, call: false, enclosing: "scale" }),
    ]);
    expect(ref("tile")).toEqual([]);
  });

  test("裸 kernel 与 attribute 入口", () => {
    const f = parseFileSymbols("src/attr.cl", [
      "__kernel __attribute__((reqd_work_group_size(64, 1, 1)))", // 1
      "void launch(__global float* d) {}", // 2
      "kernel void bare(__global float* d) {}", // 3
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("launch")).toMatchObject(
      { kind: "function", exported: true });
    expect(byName.get("bare")).toMatchObject(
      { kind: "function", line: 3, exported: true });
  });

  test("同名函数只登记首个", () => {
    const f = parseFileSymbols("src/over.cl", [
      "float pick(float x) { return x; }", // 1
      "float pick(float2 x) { return x.x; }", // 2
      "float main2() { return pick(1.0f); }", // 3
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "pick")).toHaveLength(1);
    expect(f.defs.find((d) => d.name === "pick")!.line).toBe(1);
  });

  test("块注释不误报", () => {
    const f = parseFileSymbols("src/noise.cl", [
      "/* __kernel void ghost(__global float* d) {}", // 1
      "   float phantom = 0.0f; */", // 2
      "__constant float gain = 1.0f;", // 3
      "float main3() { return gain; }", // 4
    ].join("\n"));
    expect(f.defs.map((d) => d.name)).toEqual(["gain", "main3"]);
    expect(f.refs.filter((r) => r.name === "gain")).toEqual([
      expect.objectContaining({ line: 4, call: false }),
    ]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.cl", MAIN);
    graph.upsertFile("src/common.h",
      "__kernel void saxpy(__global float* y, float a) {}\n");
    expect(graph.definitionsOf("saxpy")).toHaveLength(2);
    expect(graph.callersOf("saxpy").map((c) => c.file))
      .toContain("src/main.cl");
    expect(graph.calleesOf("src/main.cl", "scale"))
      .toEqual(["saxpy"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("saxpy")).toHaveLength(2);
  });

  test("拒绝其余扩展名，inspect code 收 .cl", async () => {
    expect(() => parseFileSymbols("a.cad", "void main() {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.cad", "void main() {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch449-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.cl"), MAIN);
      expect(await inspectCode(dir, "saxpy")).toContain("saxpy");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("gitProcessEnv 透传 DEVELOPER_DIR 不漏密钥", () => {
    const saved = {
      DEVELOPER_DIR: process.env.DEVELOPER_DIR,
      NYRA_B449_FAKE_KEY: process.env.NYRA_B449_FAKE_KEY,
    };
    process.env.DEVELOPER_DIR = "/Applications/Xcode.app/Contents/Developer";
    process.env.NYRA_B449_FAKE_KEY = "do-not-leak-b449";
    try {
      const env = gitProcessEnv();
      expect(env.DEVELOPER_DIR)
        .toBe("/Applications/Xcode.app/Contents/Developer");
      expect(JSON.stringify(env)).not.toContain("do-not-leak-b449");
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
