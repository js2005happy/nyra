// 第 457 批守卫：代码图谱跨语言第六十八步
// Scheme（本地假仓库）。
// 覆盖：import 库名/only/rename/prefix 导入边、
// load 相对字符串解析本地文件、export 与
// rename 决定导出、define 函数/const/lambda、
// define-record-type、define-syntax-rule、
// define-library 定义、let 局部与缩进 define
// 不登记、函数调用计调用、变量计引用、引号
// 符号与字符字面量不计、内建不计、注释/块
// 注释/字符串不误报、同名同 kind 只登记首个、
// 跨文件谁调用谁与状态往返、inspect code 收
// .scm/.ss、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "(import (scheme base)", // 1
  "        (only (srfi 1) fold)", // 2
  "        (rename (acme util) (old-name new-name))", // 3
  "        (prefix (acme text) txt:))", // 4
  '(load "helper.scm")', // 5
  "(export increment counter (rename double twice))", // 6
  "(define counter 0)", // 7
  "(define (increment amount)", // 8
  "  (+ counter amount))", // 9
  "(define double (lambda (x) (* x 2)))", // 10
  "(define-record-type posn (make-posn x y) posn?", // 11
  "  (x posn-x) (y posn-y))", // 12
  "(define-syntax-rule (swap! a b) (set! a b))", // 13
  "(define (run)", // 14
  "  (let ((note (increment counter)))", // 15
  "    (display (fold + 0 (list (new-name note))))", // 16
  "    (double counter)))", // 17
  "; (define (ghost) 1)", // 18
  '(define label "(define (phantom) 2)")', // 19
  "#| (define (blocked) 3) |#", // 20
  "(define sym 'increment)", // 21
  "(define ch #\\a)", // 22
].join("\n");

describe("batch457 code graph scheme", () => {
  test("定义与导出（export 决定）", () => {
    const f = parseFileSymbols("src/main.scm", MAIN);
    const byName = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byName.get("const:counter")).toMatchObject(
      { line: 7, exported: true });
    expect(byName.get("function:increment")).toMatchObject(
      { line: 8, exported: true });
    expect(byName.get("function:double")).toMatchObject(
      { line: 10, exported: true });
    expect(byName.get("class:posn")).toMatchObject(
      { line: 11, exported: false });
    expect(byName.get("function:swap!")).toMatchObject(
      { line: 13, exported: false });
    expect(byName.get("function:run")).toMatchObject(
      { line: 14, exported: false });
    expect(byName.get("const:label")).toMatchObject(
      { line: 19, exported: false });
    for (const n of ["note", "amount", "ghost", "phantom", "blocked"]) {
      expect(f.defs.some((d) => d.name === n)).toBe(false);
    }
  });

  test("import/load 导入边", () => {
    const f = parseFileSymbols("src/main.scm", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 1, specifier: "scheme/base",
        resolvedFile: null, external: true, names: [],
      }),
      expect.objectContaining({
        line: 2, specifier: "srfi/1",
        resolvedFile: null, external: true,
        names: [{ imported: "fold", local: "fold" }],
      }),
      expect.objectContaining({
        line: 3, specifier: "acme/util",
        resolvedFile: null, external: true,
        names: [{ imported: "old-name", local: "new-name" }],
      }),
      expect.objectContaining({
        line: 4, specifier: "acme/text",
        resolvedFile: null, external: true, names: [],
      }),
      expect.objectContaining({
        line: 5, specifier: "helper.scm",
        resolvedFile: "src/helper.scm", external: false, names: [],
      }),
    ]);
  });

  test("引用口径：调用计调用，变量计引用", () => {
    const f = parseFileSymbols("src/main.scm", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("increment")).toEqual([
      expect.objectContaining({ line: 15, call: true, enclosing: "run" }),
    ]);
    expect(ref("double")).toEqual([
      expect.objectContaining({ line: 17, call: true, enclosing: "run" }),
    ]);
    expect(ref("fold")).toEqual([
      expect.objectContaining({ line: 16, call: true, enclosing: "run" }),
    ]);
    expect(ref("new-name")).toEqual([
      expect.objectContaining({ line: 16, call: true, enclosing: "run" }),
    ]);
    expect(ref("counter").map((r) => r.line)).toEqual([9, 15, 17]);
  });

  test("引号符号、字符字面量与内建不计", () => {
    const f = parseFileSymbols("src/main.scm", MAIN);
    expect(f.refs.filter((r) => r.name === "increment")
      .map((r) => r.line)).toEqual([15]);
    for (const n of ["display", "list", "lambda", "let",
      "scheme", "base", "srfi", "a"]) {
      expect(f.refs.filter((r) => r.name === n)).toEqual([]);
    }
  });

  test("define-library 与缩进 export/import，无 export 不导出", () => {
    const lib = parseFileSymbols("src/lib.scm", [
      "(define-library (acme widget)", // 1
      "  (export helper)", // 2
      "  (import (scheme base))", // 3
      "  (begin", // 4
      "    (define (helper) 1)))", // 5
      "(define (helper) 1)", // 6
      "(define cap 10)", // 7
    ].join("\n"));
    const byName = new Map(lib.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byName.get("class:widget")).toMatchObject(
      { line: 1, exported: true });
    expect(byName.get("function:helper")).toMatchObject(
      { line: 6, exported: true });
    expect(byName.get("const:cap")).toMatchObject({ exported: false });
    expect(lib.imports.map((i) => i.specifier)).toEqual(["scheme/base"]);
    const b = parseFileSymbols("src/b.ss", "(define (helper) 1)");
    expect(b.defs[0]).toMatchObject({ exported: false });
  });

  test("同名同 kind 只登记首个，缩进 define 不登记", () => {
    const f = parseFileSymbols("src/dup.scm", [
      "(define (mint x) x)", // 1
      "(define (mint x) x)", // 2
      "(define cap 10)", // 3
      "(define cap 20)", // 4
      "(begin", // 5
      "  (define (inner) 1))", // 6
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "mint")).toHaveLength(1);
    expect(f.defs.filter((d) => d.name === "cap")).toHaveLength(1);
    expect(f.defs.some((d) => d.name === "inner")).toBe(false);
  });

  test("注释与字符串里的导入/定义不算", () => {
    const f = parseFileSymbols("src/noise.scm", [
      "; (import (ghost))", // 1
      '(define note "(import (mirage))")', // 2
      "(import (scheme base))", // 3
    ].join("\n"));
    expect(f.imports.map((i) => i.specifier)).toEqual(["scheme/base"]);
    expect(f.defs.map((d) => d.name)).toEqual(["note"]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.scm", MAIN);
    graph.upsertFile("src/other.ss", [
      "(import (only (acme main) increment counter))",
      "(define (go) (increment counter))",
    ].join("\n"));
    expect(graph.definitionsOf("counter")).toHaveLength(1);
    expect(graph.callersOf("increment").map((c) => c.file).sort())
      .toEqual(["src/main.scm", "src/other.ss"]);
    expect(graph.calleesOf("src/main.scm", "run"))
      .toEqual(["double", "fold", "increment", "new-name"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("counter")).toHaveLength(1);
    expect(restored.importsOf("src/main.scm")
      .find((i) => i.specifier === "helper.scm"))
      .toMatchObject({ external: false, resolvedFile: "src/helper.scm" });
  });

  test("拒绝其余扩展名，inspect code 收 .scm/.ss", async () => {
    expect(() => parseFileSymbols("a.carp", "(defun x () 1)"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.carp", "(defun x () 1)"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch457-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.scm"), MAIN);
      writeFileSync(join(dir, "src", "extra.ss"), "(define cap 1)");
      expect(await inspectCode(dir, "counter")).toContain("counter");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
