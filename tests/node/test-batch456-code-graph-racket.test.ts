// 第 456 批守卫：代码图谱跨语言第六十七步
// Racket（本地假仓库）。
// 覆盖：#lang 跳过、require 模块路径/相对字符串/
// only-in/rename-in/prefix-in 导入边、provide 与
// struct-out 决定导出、define 函数/const/lambda、
// struct、define-syntax-rule 定义、let 局部与
// 缩进 define 不登记、函数调用计调用、变量计
// 引用、引号符号与 #: 关键字不计、内建不计、
// 注释/块注释/字符串不误报、同名同 kind 只
// 登记首个、跨文件谁调用谁与状态往返、
// inspect code 收 .rkt、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "#lang racket/base", // 1
  '(require racket/list "util.rkt"', // 2
  "         (only-in racket/string string-join)", // 3
  '         (rename-in "helper.rkt" [old-name new-name])', // 4
  "         (prefix-in str: racket/string))", // 5
  "(provide increment counter (struct-out posn))", // 6
  "(define counter 0)", // 7
  "(define (increment amount)", // 8
  "  (+ counter amount))", // 9
  "(define double (lambda (x) (* x 2)))", // 10
  "(struct posn (x y) #:transparent)", // 11
  "(define-syntax-rule (twice e) (+ e e))", // 12
  "(define (run)", // 13
  "  (let ([note (increment counter)])", // 14
  "    (displayln (string-join (list (new-name note)))))", // 15
  "    (double counter)))", // 16
  "; (define (ghost) 1)", // 17
  '(define label "(define (phantom) 2)")', // 18
  "#| (define (blocked) 3) |#", // 19
  "(define sym 'increment)", // 20
].join("\n");

describe("batch456 code graph racket", () => {
  test("定义与导出（provide 决定）", () => {
    const f = parseFileSymbols("src/main.rkt", MAIN);
    const byName = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byName.get("const:counter")).toMatchObject(
      { line: 7, exported: true });
    expect(byName.get("function:increment")).toMatchObject(
      { line: 8, exported: true });
    expect(byName.get("function:double")).toMatchObject(
      { line: 10, exported: false });
    expect(byName.get("class:posn")).toMatchObject(
      { line: 11, exported: true });
    expect(byName.get("function:twice")).toMatchObject(
      { line: 12, exported: false });
    expect(byName.get("function:run")).toMatchObject(
      { line: 13, exported: false });
    expect(byName.get("const:label")).toMatchObject(
      { line: 18, exported: false });
    for (const n of ["note", "amount", "ghost", "phantom", "blocked"]) {
      expect(f.defs.some((d) => d.name === n)).toBe(false);
    }
  });

  test("require 导入边", () => {
    const f = parseFileSymbols("src/main.rkt", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 2, specifier: "racket/list",
        resolvedFile: null, external: true, names: [],
      }),
      expect.objectContaining({
        line: 2, specifier: "util.rkt",
        resolvedFile: "src/util.rkt", external: false, names: [],
      }),
      expect.objectContaining({
        line: 3, specifier: "racket/string",
        resolvedFile: null, external: true,
        names: [{ imported: "string-join", local: "string-join" }],
      }),
      expect.objectContaining({
        line: 4, specifier: "helper.rkt",
        resolvedFile: "src/helper.rkt", external: false,
        names: [{ imported: "old-name", local: "new-name" }],
      }),
      expect.objectContaining({
        line: 5, specifier: "racket/string",
        resolvedFile: null, external: true, names: [],
      }),
    ]);
  });

  test("引用口径：调用计调用，变量计引用", () => {
    const f = parseFileSymbols("src/main.rkt", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("increment")).toEqual([
      expect.objectContaining({ line: 14, call: true, enclosing: "run" }),
    ]);
    expect(ref("double")).toEqual([
      expect.objectContaining({ line: 16, call: true, enclosing: "run" }),
    ]);
    expect(ref("string-join")).toEqual([
      expect.objectContaining({ line: 15, call: true, enclosing: "run" }),
    ]);
    expect(ref("new-name")).toEqual([
      expect.objectContaining({ line: 15, call: true, enclosing: "run" }),
    ]);
    expect(ref("counter").map((r) => r.line)).toEqual([9, 14, 16]);
  });

  test("引号符号、关键字与内建不计", () => {
    const f = parseFileSymbols("src/main.rkt", MAIN);
    // 'increment（20 行）不计，increment 只在 14 行计。
    expect(f.refs.filter((r) => r.name === "increment")
      .map((r) => r.line)).toEqual([14]);
    for (const n of ["displayln", "list", "lambda", "let",
      "transparent", "racket", "base"]) {
      expect(f.refs.filter((r) => r.name === n)).toEqual([]);
    }
  });

  test("all-defined-out 全导出，无 provide 不导出", () => {
    const a = parseFileSymbols("src/a.rkt", [
      "#lang racket",
      "(provide (all-defined-out))",
      "(define (helper) 1)",
      "(define cap 10)",
    ].join("\n"));
    expect(a.defs.every((d) => d.exported)).toBe(true);
    const b = parseFileSymbols("src/b.rkt", [
      "#lang racket",
      "(define (helper) 1)",
    ].join("\n"));
    expect(b.defs[0]).toMatchObject({ exported: false });
  });

  test("同名同 kind 只登记首个，缩进 define 不登记", () => {
    const f = parseFileSymbols("src/dup.rkt", [
      "(define (mint x) x)", // 1
      "(define (mint x) x)", // 2
      "(define cap 10)", // 3
      "(define cap 20)", // 4
      "(module+ test", // 5
      "  (define (inner) 1))", // 6
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "mint")).toHaveLength(1);
    expect(f.defs.filter((d) => d.name === "cap")).toHaveLength(1);
    expect(f.defs.some((d) => d.name === "inner")).toBe(false);
  });

  test("注释与字符串里的导入/定义不算", () => {
    const f = parseFileSymbols("src/noise.rkt", [
      "; (require ghost)", // 1
      '(define note "(require mirage)")', // 2
      "(require racket/list)", // 3
    ].join("\n"));
    expect(f.imports.map((i) => i.specifier)).toEqual(["racket/list"]);
    expect(f.defs.map((d) => d.name)).toEqual(["note"]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.rkt", MAIN);
    graph.upsertFile("src/other.rkt", [
      "#lang racket/base",
      '(require (only-in "main.rkt" increment counter))',
      "(define (go) (increment counter))",
    ].join("\n"));
    expect(graph.definitionsOf("counter")).toHaveLength(1);
    expect(graph.callersOf("increment").map((c) => c.file).sort())
      .toEqual(["src/main.rkt", "src/other.rkt"]);
    expect(graph.calleesOf("src/main.rkt", "run"))
      .toEqual(["double", "increment", "new-name", "string-join"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("counter")).toHaveLength(1);
    expect(restored.importsOf("src/main.rkt")
      .find((i) => i.specifier === "util.rkt"))
      .toMatchObject({ external: false, resolvedFile: "src/util.rkt" });
  });

  test("拒绝其余扩展名，inspect code 收 .rkt", async () => {
    expect(() => parseFileSymbols("a.carp", "(define x 1)"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.carp", "(define x 1)"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch456-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.rkt"), MAIN);
      expect(await inspectCode(dir, "counter")).toContain("counter");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
