// 第 459 批守卫：代码图谱跨语言第七十步
// Emacs Lisp（本地假仓库）。
// 覆盖：provide 全导出与 feature class 定义、
// 无 provide 时 ;;;###autoload cookie 导出、
// require/load/load-file/autoload 导入边、
// defun/defcustom/defvar/defclass/
// cl-defmethod/define-derived-mode/cl-deftype/
// defalias/defgroup 定义、斜杠名、缩进定义不
// 登记、函数调用计调用、变量与 #'name 计
// 引用、引号符号/关键字/字符字面量不计、
// 内建不计、注释/字符串不误报、同名同 kind
// 只登记首个、跨文件谁调用谁与状态往返、
// inspect code 收 .el、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "(require 'cl-lib)", // 1
  '(require \'acme-util "util")', // 2
  '(load "helper.el")', // 3
  '(load-file "./extra")', // 4
  '(autoload \'acme-remote "remote" "doc" t)', // 5
  "(defgroup acme-group nil \"group\")", // 6
  "(defcustom acme-size 10 \"size\")", // 7
  "(defvar acme--counter 0)", // 8
  "(defun acme/increment (amount) (setq acme--counter (+ acme--counter amount)))", // 9
  "(defclass acme-widget () ((size :initarg :size)))", // 10
  "(cl-defmethod acme-render ((w acme-widget)) (acme/increment acme-size))", // 11
  "(define-derived-mode acme-mode prog-mode \"Acme\")", // 12
  "(cl-deftype acme-id () 'integer)", // 13
  "(defalias 'acme-old #'acme/increment)", // 14
  "(defun acme-run () (funcall #'acme/increment 1) (acme/increment acme--counter) (acme-remote) 'acme/increment :acme/increment (message \"%s\" acme-size))", // 15
  "; (defun ghost () 1)", // 16
  '(defvar acme-label "(defun phantom () 2)")', // 17
  "(provide 'acme)", // 18
].join("\n");

describe("batch459 code graph emacs lisp", () => {
  test("定义与导出（provide 全导出）", () => {
    const f = parseFileSymbols("src/main.el", MAIN);
    const byName = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byName.get("class:acme-group")).toMatchObject(
      { line: 6, exported: true });
    expect(byName.get("const:acme-size")).toMatchObject(
      { line: 7, exported: true });
    expect(byName.get("const:acme--counter")).toMatchObject(
      { line: 8, exported: true });
    expect(byName.get("function:acme/increment")).toMatchObject(
      { line: 9, exported: true });
    expect(byName.get("class:acme-widget")).toMatchObject(
      { line: 10, exported: true });
    expect(byName.get("method:acme-render")).toMatchObject(
      { line: 11, exported: true });
    expect(byName.get("class:acme-mode")).toMatchObject(
      { line: 12, exported: true });
    expect(byName.get("type:acme-id")).toMatchObject(
      { line: 13, exported: true });
    expect(byName.get("function:acme-old")).toMatchObject(
      { line: 14, exported: true });
    expect(byName.get("function:acme-run")).toMatchObject(
      { line: 15, exported: true });
    expect(byName.get("class:acme")).toMatchObject(
      { line: 18, exported: true });
    for (const n of ["amount", "ghost", "phantom", "cl-lib"]) {
      expect(f.defs.some((d) => d.name === n)).toBe(false);
    }
  });

  test("无 provide 时 autoload cookie 决定导出", () => {
    const f = parseFileSymbols("src/lib.el", [
      ";;;###autoload",
      "(defun acme-auto () 1)",
      "(defun acme-hidden () 2)",
      ";;;###autoload",
      "(defcustom acme-opt t \"opt\")",
      "(defvar acme-state nil)",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("acme-auto")).toMatchObject({ exported: true });
    expect(byName.get("acme-hidden")).toMatchObject({ exported: false });
    expect(byName.get("acme-opt")).toMatchObject({ exported: true });
    expect(byName.get("acme-state")).toMatchObject({ exported: false });
  });

  test("require/load/load-file/autoload 导入边", () => {
    const f = parseFileSymbols("src/main.el", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 1, specifier: "cl-lib",
        resolvedFile: null, external: true, names: [],
      }),
      expect.objectContaining({
        line: 2, specifier: "acme-util",
        resolvedFile: "src/util.el", external: false, names: [],
      }),
      expect.objectContaining({
        line: 3, specifier: "helper.el",
        resolvedFile: "src/helper.el", external: false, names: [],
      }),
      expect.objectContaining({
        line: 4, specifier: "./extra",
        resolvedFile: "src/extra.el", external: false, names: [],
      }),
      expect.objectContaining({
        line: 5, specifier: "remote",
        resolvedFile: "src/remote.el", external: false,
        names: [{ imported: "acme-remote", local: "acme-remote" }],
      }),
    ]);
  });

  test("引用口径：调用计调用，变量与 #' 计引用", () => {
    const f = parseFileSymbols("src/main.el", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("acme/increment")).toEqual([
      expect.objectContaining(
        { line: 11, call: true, enclosing: "acme-render" }),
      expect.objectContaining(
        { line: 14, call: false, enclosing: "acme-old" }),
      expect.objectContaining(
        { line: 15, call: false, enclosing: "acme-run" }),
      expect.objectContaining(
        { line: 15, call: true, enclosing: "acme-run" }),
    ]);
    expect(ref("acme--counter").map((r) => r.line)).toEqual([9, 9, 15]);
    expect(ref("acme-size").map((r) => r.line)).toEqual([11, 15]);
    expect(ref("acme-remote")).toEqual([
      expect.objectContaining({ line: 15, call: true }),
    ]);
    for (const n of ["funcall", "setq", "message", "amount", "cl-lib"]) {
      expect(ref(n)).toEqual([]);
    }
  });

  test("引号符号、关键字与字符字面量不计", () => {
    const f = parseFileSymbols("src/chars.el", [
      "(defvar a 0)",
      "(defun use-a () (list a ?a ?\\n :a 'a #'a (lambda (x) x)))",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "a")).toEqual([
      expect.objectContaining({ line: 2, call: false }),
      expect.objectContaining({ line: 2, call: false }),
    ]);
    expect(f.refs.filter((r) => r.name === "lambda")).toEqual([]);
    expect(f.refs.filter((r) => r.name === "list")).toEqual([]);
  });

  test("同名同 kind 只登记首个，缩进定义不登记", () => {
    const f = parseFileSymbols("src/dup.el", [
      "(defun acme-mint (x) x)",
      "(defun acme-mint (x) x)",
      "(defvar acme-cap 10)",
      "(defvar acme-cap 20)",
      "(progn",
      "  (defun acme-inner () 1))",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "acme-mint")).toHaveLength(1);
    expect(f.defs.filter((d) => d.name === "acme-cap")).toHaveLength(1);
    expect(f.defs.some((d) => d.name === "acme-inner")).toBe(false);
  });

  test("注释与字符串里的导入/定义不算", () => {
    const f = parseFileSymbols("src/noise.el", [
      "; (require 'ghost)",
      '(defvar acme-note "(require \'mirage)")',
      "(require 'real)",
    ].join("\n"));
    expect(f.imports.map((i) => i.specifier)).toEqual(["real"]);
    expect(f.defs.map((d) => d.name)).toEqual(["acme-note"]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.el", MAIN);
    graph.upsertFile("src/other.el", [
      "(autoload 'acme/increment \"main\")",
      "(defun other-go () (acme/increment 1))",
      "(provide 'other)",
    ].join("\n"));
    expect(graph.definitionsOf("acme--counter")).toHaveLength(1);
    expect([...new Set(graph.callersOf("acme/increment")
      .map((c) => c.file))].sort())
      .toEqual(["src/main.el", "src/other.el"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("acme--counter")).toHaveLength(1);
    expect(restored.importsOf("src/main.el")
      .find((i) => i.specifier === "helper.el"))
      .toMatchObject({ external: false, resolvedFile: "src/helper.el" });
  });

  test("拒绝其余扩展名，inspect code 收 .el", async () => {
    expect(() => parseFileSymbols("a.carp", "(fn x [] 1)"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.carp", "(fn x [] 1)"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch459-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.el"), MAIN);
      expect(await inspectCode(dir, "acme/increment"))
        .toContain("acme/increment");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
