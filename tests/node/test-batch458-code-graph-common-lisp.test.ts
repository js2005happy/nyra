// 第 458 批守卫：代码图谱跨语言第六十九步
// Common Lisp（本地假仓库）。
// 覆盖：defpackage export 决定导出、quickload
// 外部导入边、load 相对字符串解析本地文件、
// defun/defvar/defclass/defmethod 定义、缩进
// 定义不登记、函数调用计调用、变量计引用、
// #'name 计引用、引号符号与关键字不计、内建
// 不计、注释/块注释/字符串不误报、同名同
// kind 只登记首个、跨文件谁调用谁与状态往
// 返、inspect code 收 .lisp/.lsp、其余扩展
// 名拒绝（.cl 属 OpenCL）。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "(defpackage :acme (:use :cl) (:export :increment #:*counter*))", // 1
  "(in-package :acme)", // 2
  "(ql:quickload :alexandria)", // 3
  '(load "helper.lisp")', // 4
  "(defvar *counter* 0)", // 5
  "(defun increment (amount) (incf *counter* amount))", // 6
  "(defclass widget () ((size :initarg :size)))", // 7
  "(defmethod render ((w widget)) (increment *counter*))", // 8
  "(defun run () (funcall #'increment 1) (increment *counter*) 'increment :increment)", // 9
  "; (defun ghost () 1)", // 10
  '(defparameter *label* "(defun phantom () 2)")', // 11
  "#| (defun blocked () 3) |#", // 12
].join("\n");

describe("batch458 code graph common lisp", () => {
  test("定义与导出（defpackage export 决定）", () => {
    const f = parseFileSymbols("src/main.lisp", MAIN);
    const byName = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byName.get("class:acme")).toMatchObject(
      { line: 1, exported: true });
    expect(byName.get("const:*counter*")).toMatchObject(
      { line: 5, exported: true });
    expect(byName.get("function:increment")).toMatchObject(
      { line: 6, exported: true });
    expect(byName.get("class:widget")).toMatchObject(
      { line: 7, exported: false });
    expect(byName.get("method:render")).toMatchObject(
      { line: 8, exported: false });
    expect(byName.get("function:run")).toMatchObject(
      { line: 9, exported: false });
    for (const n of ["amount", "ghost", "phantom", "blocked"]) {
      expect(f.defs.some((d) => d.name === n)).toBe(false);
    }
  });

  test("quickload/load 导入边", () => {
    const f = parseFileSymbols("src/main.lisp", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 3, specifier: "alexandria",
        resolvedFile: null, external: true, names: [],
      }),
      expect.objectContaining({
        line: 4, specifier: "helper.lisp",
        resolvedFile: "src/helper.lisp", external: false, names: [],
      }),
    ]);
  });

  test("引用口径：调用计调用，变量与 #' 计引用", () => {
    const f = parseFileSymbols("src/main.lisp", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("increment")).toEqual([
      expect.objectContaining({ line: 8, call: true, enclosing: "render" }),
      expect.objectContaining({ line: 9, call: false, enclosing: "run" }),
      expect.objectContaining({ line: 9, call: true, enclosing: "run" }),
    ]);
    expect(ref("*counter*").map((r) => r.line)).toEqual([6, 8, 9]);
    for (const n of ["funcall", "incf", "amount", "alexandria"]) {
      expect(ref(n)).toEqual([]);
    }
  });

  test("export 形式决定导出，无清单不导出", () => {
    const f = parseFileSymbols("src/lib.lsp", [
      "(export '(helper *cap*))",
      "(defun helper () 1)",
      "(defconstant *cap* 10)",
      "(defun hidden () 2)",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("helper")).toMatchObject({ exported: true });
    expect(byName.get("*cap*")).toMatchObject({ exported: true });
    expect(byName.get("hidden")).toMatchObject({ exported: false });
  });

  test("同名同 kind 只登记首个，缩进定义不登记", () => {
    const f = parseFileSymbols("src/dup.lisp", [
      "(defun mint (x) x)",
      "(defun mint (x) x)",
      "(defvar *cap* 10)",
      "(defvar *cap* 20)",
      "(progn",
      "  (defun inner () 1))",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "mint")).toHaveLength(1);
    expect(f.defs.filter((d) => d.name === "*cap*")).toHaveLength(1);
    expect(f.defs.some((d) => d.name === "inner")).toBe(false);
  });

  test("注释与字符串里的导入/定义不算", () => {
    const f = parseFileSymbols("src/noise.lisp", [
      "; (ql:quickload :ghost)",
      '(defvar *note* "(ql:quickload :mirage)")',
      "(require :sb-posix)",
    ].join("\n"));
    expect(f.imports.map((i) => i.specifier)).toEqual(["sb-posix"]);
    expect(f.defs.map((d) => d.name)).toEqual(["*note*"]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.lisp", MAIN);
    graph.upsertFile("src/other.lsp", [
      "(defpackage :other (:import-from :acme :increment))",
      "(defun go () (increment *counter*))",
    ].join("\n"));
    expect(graph.definitionsOf("*counter*")).toHaveLength(1);
    expect([...new Set(graph.callersOf("increment").map((c) => c.file))].sort())
      .toEqual(["src/main.lisp", "src/other.lsp"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("*counter*")).toHaveLength(1);
    expect(restored.importsOf("src/main.lisp")
      .find((i) => i.specifier === "helper.lisp"))
      .toMatchObject({ external: false, resolvedFile: "src/helper.lisp" });
  });

  test("拒绝其余扩展名，inspect code 收 .lisp/.lsp", async () => {
    expect(() => parseFileSymbols("a.carp", "(defun x () 1)"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.carp", "(defun x () 1)"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch458-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.lisp"), MAIN);
      writeFileSync(join(dir, "src", "extra.lsp"), "(defvar *cap* 1)");
      expect(await inspectCode(dir, "increment")).toContain("increment");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
