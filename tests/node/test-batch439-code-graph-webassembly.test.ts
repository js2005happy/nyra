// 第 439 批守卫：代码图谱跨语言第五十三步
// WebAssembly（本地假仓库）。覆盖：模块层定义
// （module/func/type/memory/table/global/tag/
// elem/data，内联 export 与 export 清单导出）、
// import 两种形态导入边、call/return_call 计
// 调用、ref.func/global.get/type 用法/start/elem
// 计引用、参数/局部/块标签不登记、;; 与 (; ;)
// 嵌套块注释和字符串不误报、同名只登记首个、
// 跨文件谁调用谁与状态往返、inspect code 收
// .wat、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "(module $app", // 1
  '  (import "env" "log" (func $log (param i32)))', // 2
  '  (memory $mem (export "memory") 1)', // 3
  "  (global $counter (mut i32) (i32.const 0))", // 4
  "  (type $sig (func (param i32) (result i32)))", // 5
  '  (func $helper (export "helper") (param $x i32) (result i32)', // 6
  "    local.get $x", // 7
  "    call $log", // 8
  "    i32.const 1", // 9
  "    i32.add)", // 10
  "  (func $main (type $sig)", // 11
  "    (call $helper (i32.const 41))", // 12
  "    global.get $counter", // 13
  "    drop", // 14
  "    ref.func $helper", // 15
  "    drop)", // 16
  '  (export "run" (func $main))', // 17
  "  (start $main)", // 18
  "  (elem (i32.const 0) func $helper $main)", // 19
  "  ;; call $ghost", // 20
  ")", // 21
].join("\n");

describe("batch439 code graph webassembly", () => {
  test("模块层定义与导出：内联 export 与 export 清单", () => {
    const f = parseFileSymbols("src/app.wat", MAIN);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("app")).toMatchObject(
      { kind: "class", line: 1, exported: false });
    expect(byName.get("helper")).toMatchObject(
      { kind: "function", line: 6, exported: true });
    expect(byName.get("main")).toMatchObject(
      { kind: "function", line: 11, exported: true });
    expect(byName.get("mem")).toMatchObject(
      { kind: "const", line: 3, exported: true });
    expect(byName.get("counter")).toMatchObject(
      { kind: "const", line: 4, exported: false });
    expect(byName.get("sig")).toMatchObject(
      { kind: "class", line: 5, exported: false });
    expect(byName.has("log")).toBe(false);
    expect(byName.has("x")).toBe(false);
    expect(byName.has("ghost")).toBe(false);
  });

  test("导入边：import 形态登记模块.名与本地名", () => {
    const f = parseFileSymbols("src/app.wat", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        specifier: "env.log", resolvedFile: null, external: true,
        names: [{ imported: "log", local: "log" }],
      }),
    ]);
  });

  test("引用口径：call 计调用，ref.func/global/type/start/elem 计引用", () => {
    const f = parseFileSymbols("src/app.wat", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("log")).toEqual([
      expect.objectContaining({ line: 8, call: true, enclosing: "helper" }),
    ]);
    expect(ref("helper").map((r) => [r.line, r.call])).toEqual([
      [12, true], [15, false], [19, false],
    ]);
    expect(ref("counter")[0]).toMatchObject({ line: 13, call: false });
    expect(ref("sig")[0]).toMatchObject({ line: 11, call: false });
    expect(ref("main").map((r) => r.line)).toEqual([18, 19]);
    expect(ref("ghost")).toEqual([]);
    expect(ref("x")).toEqual([]);
  });

  test("内联 import 与 table/tag/elem/data 定义", () => {
    const f = parseFileSymbols("src/inline.wat", [
      "(module", // 1
      '  (func $now (import "env" "now") (result i32))', // 2
      "  (table $tbl 1 funcref)", // 3
      "  (tag $err (param i32))", // 4
      "  (elem $seg (i32.const 0) func $now)", // 5
      '  (data $msg (i32.const 0) "hi $now")', // 6
      "  (func $run (result i32) call $now)", // 7
      ")", // 8
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("now")).toMatchObject({ kind: "function", line: 2 });
    expect(byName.get("tbl")).toMatchObject({ kind: "const", line: 3 });
    expect(byName.get("err")).toMatchObject({ kind: "const", line: 4 });
    expect(byName.get("seg")).toMatchObject({ kind: "const", line: 5 });
    expect(byName.get("msg")).toMatchObject({ kind: "const", line: 6 });
    expect(f.imports).toEqual([
      expect.objectContaining({
        specifier: "env.now",
        names: [{ imported: "now", local: "now" }],
      }),
    ]);
    expect(f.refs.filter((r) => r.name === "now")
      .map((r) => [r.line, r.call])).toEqual([[5, false], [7, true]]);
  });

  test("无模块包裹的裸字段与 return_call", () => {
    const f = parseFileSymbols("src/bare.wat", [
      "(func $leaf (result i32) i32.const 7)", // 1
      "(func $top (result i32) return_call $leaf)", // 2
    ].join("\n"));
    expect(f.defs.map((d) => d.name)).toEqual(["leaf", "top"]);
    expect(f.refs.filter((r) => r.name === "leaf")).toEqual([
      expect.objectContaining({ line: 2, call: true, enclosing: "top" }),
    ]);
  });

  test("块标签与局部变量不登记，br 目标不冒充引用", () => {
    const f = parseFileSymbols("src/labels.wat", [
      "(module", // 1
      "  (func $worker (local $tmp i32)", // 2
      "    (block $done", // 3
      "      i32.const 1", // 4
      "      local.set $tmp", // 5
      "      br $done)", // 6
      "    call $worker)", // 7
      ")", // 8
    ].join("\n"));
    expect(f.defs.map((d) => d.name)).toEqual(["worker"]);
    expect(f.refs.map((r) => [r.name, r.line, r.call])).toEqual([
      ["worker", 7, true],
    ]);
  });

  test("注释与字符串不误报，嵌套块注释整段剥离", () => {
    const f = parseFileSymbols("src/noise.wat", [
      "(module", // 1
      "  (func $worker", // 2
      "    ;; call $worker", // 3
      "    (; (call $worker) (; nested ;) still comment ;)", // 4
      '    (data (i32.const 0) "call $worker")', // 5
      "    nop)", // 6
      ")", // 7
    ].join("\n"));
    expect(f.defs.map((d) => d.name)).toEqual(["worker"]);
    expect(f.refs.filter((r) => r.name === "worker")).toEqual([]);
  });

  test("同名只登记首个，匿名定义不登记", () => {
    const f = parseFileSymbols("src/dup.wat", [
      "(module", // 1
      "  (func $worker nop)", // 2
      "  (func $worker nop)", // 3
      "  (func nop)", // 4
      "  (func $main call $worker)", // 5
      ")", // 6
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "worker")).toHaveLength(1);
    expect(f.defs.map((d) => d.name)).toEqual(["worker", "main"]);
    expect(f.refs.filter((r) => r.name === "worker")).toEqual([
      expect.objectContaining({ line: 5, call: true }),
    ]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/app.wat", MAIN);
    graph.upsertFile("src/lib.wat", [
      "(module",
      '  (func $log (export "log") (param i32) nop)',
      ")",
    ].join("\n"));
    expect(graph.definitionsOf("log")).toHaveLength(1);
    expect(graph.callersOf("helper").map((c) => c.file))
      .toContain("src/app.wat");
    expect(graph.calleesOf("src/app.wat", "helper")).toEqual(["log"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("log")).toHaveLength(1);
  });

  test("拒绝其余扩展名，inspect code 收 .wat", async () => {
    expect(() => parseFileSymbols("a.wasm", "(module)"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "(module)"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch439-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "app.wat"), MAIN);
      expect(await inspectCode(dir, "helper")).toContain("helper");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
