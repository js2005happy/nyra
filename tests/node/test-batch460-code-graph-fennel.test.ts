// 第 460 批守卫：代码图谱跨语言第七十一步
// Fennel（本地假仓库）。
// 覆盖：末尾导出表简写/键值导出、global 与
// 多重符号字段定义导出、require 关键字/字符串
// 与解构绑定、import-macros/include/
// require-macros 导入边、fn/lambda/macro/
// local/var/global/解构定义、缩进定义不登记、
// 函数调用计调用、多重符号基名计引用不算
// 调用、关键字/引号符号不计、内建不计、
// 注释/字符串/长字符串不误报、同名同 kind
// 只登记首个、跨文件谁调用谁与状态往返、
// inspect code 收 .fnl、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "(local util (require :acme.util))", // 1
  "(local {: helper} (require :acme.helper))", // 2
  '(local plain (require "plain-lib"))', // 3
  "(import-macros {: with-acme} :acme.macros)", // 4
  "(local M {})", // 5
  "(local acme-size 10)", // 6
  "(var acme-counter 0)", // 7
  "(fn acme-increment [amount] (set acme-counter (+ acme-counter amount)))", // 8
  "(fn M.render [widget] (acme-increment acme-size) (helper widget))", // 9
  "(local acme-run (fn [] (acme-increment acme-counter) (util.setup) (M.render {}) :acme-increment 'acme-increment (print acme-size)))", // 10
  "(macro acme-twice [x] `(do ,x ,x))", // 11
  '(global acme-version "1.0")', // 12
  "; (fn ghost [] 1)", // 13
  '(local acme-label "(fn phantom [] 2)")', // 14
  "{: acme-increment : acme-run :size acme-size}", // 15
].join("\n");

describe("batch460 code graph fennel", () => {
  test("定义与导出（末尾导出表/global/多重符号）", () => {
    const f = parseFileSymbols("src/main.fnl", MAIN);
    const byName = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byName.get("const:util")).toMatchObject(
      { line: 1, exported: false });
    expect(byName.get("const:helper")).toMatchObject(
      { line: 2, exported: false });
    expect(byName.get("const:M")).toMatchObject(
      { line: 5, exported: false });
    expect(byName.get("const:acme-size")).toMatchObject(
      { line: 6, exported: true });
    expect(byName.get("const:acme-counter")).toMatchObject(
      { line: 7, exported: false });
    expect(byName.get("function:acme-increment")).toMatchObject(
      { line: 8, exported: true });
    expect(byName.get("function:render")).toMatchObject(
      { line: 9, exported: true });
    expect(byName.get("function:acme-run")).toMatchObject(
      { line: 10, exported: true });
    expect(byName.get("function:acme-twice")).toMatchObject(
      { line: 11, exported: false });
    expect(byName.get("const:acme-version")).toMatchObject(
      { line: 12, exported: true });
    for (const n of ["amount", "widget", "ghost", "phantom"]) {
      expect(f.defs.some((d) => d.name === n)).toBe(false);
    }
  });

  test("require/import-macros 导入边", () => {
    const f = parseFileSymbols("src/main.fnl", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 1, specifier: "acme.util",
        resolvedFile: null, external: true,
        names: [{ imported: "util", local: "util" }],
      }),
      expect.objectContaining({
        line: 2, specifier: "acme.helper",
        resolvedFile: null, external: true,
        names: [{ imported: "helper", local: "helper" }],
      }),
      expect.objectContaining({
        line: 3, specifier: "plain-lib",
        resolvedFile: null, external: true,
        names: [{ imported: "plain-lib", local: "plain" }],
      }),
      expect.objectContaining({
        line: 4, specifier: "acme.macros",
        resolvedFile: null, external: true,
        names: [{ imported: "with-acme", local: "with-acme" }],
      }),
    ]);
    const g = parseFileSymbols("src/edge.fnl", [
      "(include :acme.partial)",
      "(require-macros :acme.more-macros)",
      "(require :bare)",
    ].join("\n"));
    expect(g.imports.map((i) => [i.specifier, i.names])).toEqual([
      ["acme.partial", []],
      ["acme.more-macros", []],
      ["bare", []],
    ]);
  });

  test("引用口径：调用计调用，多重符号基名计引用", () => {
    const f = parseFileSymbols("src/main.fnl", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("acme-increment")).toEqual([
      expect.objectContaining(
        { line: 9, call: true, enclosing: "render" }),
      expect.objectContaining(
        { line: 10, call: true, enclosing: "acme-run" }),
      expect.objectContaining({ line: 15, call: false }),
    ]);
    expect(ref("acme-counter").map((r) => r.line)).toEqual([8, 8, 10]);
    expect(ref("acme-size").map((r) => r.line)).toEqual([9, 10, 15]);
    expect(ref("helper")).toEqual([
      expect.objectContaining({ line: 9, call: true }),
    ]);
    expect(ref("util")).toEqual([
      expect.objectContaining({ line: 10, call: false }),
    ]);
    expect(ref("M")).toEqual([
      expect.objectContaining({ line: 10, call: false }),
    ]);
    for (const n of ["set", "print", "amount", "widget"]) {
      expect(ref(n)).toEqual([]);
    }
  });

  test("解构、lambda、裸模块表导出与长字符串", () => {
    const f = parseFileSymbols("src/edge.fnl", [
      "#!/usr/bin/env fennel",
      "(local [first second & rest] (values 1 2 3))",
      "(local {:alpha a : beta} {:alpha 1 :beta 2})",
      '(lambda checked [x] "doc" (assert x) x)',
      "(local long [[(fn phantom [] 1)]])",
      "(local M {})",
      "(fn M.go [] (checked first))",
      "M",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    for (const n of ["first", "second", "rest", "a", "beta"]) {
      expect(byName.get(n)).toMatchObject({ kind: "const" });
    }
    expect(byName.get("checked")).toMatchObject({ kind: "function" });
    expect(byName.get("M")).toMatchObject({ exported: true });
    expect(byName.get("go")).toMatchObject({ exported: true });
    expect(f.defs.some((d) => d.name === "phantom")).toBe(false);
    expect(f.refs.filter((r) => r.name === "checked")).toEqual([
      expect.objectContaining({ line: 7, call: true, enclosing: "go" }),
    ]);
  });

  test("同名同 kind 只登记首个，缩进定义不登记", () => {
    const f = parseFileSymbols("src/dup.fnl", [
      "(fn acme-mint [x] x)",
      "(fn acme-mint [x] x)",
      "(local acme-cap 10)",
      "(local acme-cap 20)",
      "(fn outer []",
      "  (local acme-inner 1)",
      "  acme-inner)",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "acme-mint")).toHaveLength(1);
    expect(f.defs.filter((d) => d.name === "acme-cap")).toHaveLength(1);
    expect(f.defs.some((d) => d.name === "acme-inner")).toBe(false);
  });

  test("注释与字符串里的导入/定义不算", () => {
    const f = parseFileSymbols("src/noise.fnl", [
      "; (require :ghost)",
      '(local acme-note "(require :mirage)")',
      "(local real (require :real))",
    ].join("\n"));
    expect(f.imports.map((i) => i.specifier)).toEqual(["real"]);
    expect(f.defs.map((d) => d.name)).toEqual(["acme-note", "real"]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.fnl", MAIN);
    graph.upsertFile("src/other.fnl", [
      "(local {: acme-increment} (require :main))",
      "(fn other-go [] (acme-increment 1))",
      "{: other-go}",
    ].join("\n"));
    expect(graph.definitionsOf("acme-counter")).toHaveLength(1);
    expect([...new Set(graph.callersOf("acme-increment")
      .map((c) => c.file))].sort())
      .toEqual(["src/main.fnl", "src/other.fnl"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("acme-counter")).toHaveLength(1);
    expect(restored.importsOf("src/main.fnl")
      .find((i) => i.specifier === "acme.util"))
      .toMatchObject({ external: true, resolvedFile: null });
  });

  test("拒绝其余扩展名，inspect code 收 .fnl", async () => {
    expect(() => parseFileSymbols("a.carp", "(defn x [] 1)"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.carp", "(defn x [] 1)"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch460-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.fnl"), MAIN);
      expect(await inspectCode(dir, "acme-increment"))
        .toContain("acme-increment");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
