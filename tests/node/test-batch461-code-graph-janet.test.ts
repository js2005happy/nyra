// 第 461 批守卫：代码图谱跨语言第七十二步
// Janet（本地假仓库）。
// 覆盖：默认导出与 - 后缀/:private 不导出、
// import :as/裸模块/use/require 绑定导入边
// 与相对路径解析本地文件、def/var/defn/
// defmacro/defdyn/defglobal/解构定义、缩进
// 定义不登记、函数调用计调用、模块限定
// 基名计引用不算调用、关键字/引号符号不计、
// 内建不计、注释/字符串/长字符串不误报、
// 同名同 kind 只登记首个、跨文件谁调用谁与
// 状态往返、inspect code 收 .janet、其余
// 扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "(import ./helper :as helper)", // 1
  "(import spork/json)", // 2
  "(use ./shared)", // 3
  '(def plain (require "plain-lib"))', // 4
  "(def acme-size 10)", // 5
  "(var acme-counter 0)", // 6
  "(def- acme-secret 42)", // 7
  "(defn acme-increment [amount] (set acme-counter (+ acme-counter amount)))", // 8
  "(defn- acme-hidden [x] (acme-increment x))", // 9
  "(defn acme-run [] (acme-increment acme-size) (helper/run acme-counter) :acme-increment 'acme-increment (print acme-size))", // 10
  "(defmacro acme-twice [x] ~(do ,x ,x))", // 11
  '(def acme-version "1.0")', // 12
  "# (defn ghost [] 1)", // 13
  '(def acme-label "(defn phantom [] 2)")', // 14
  "(def acme-long ```(defn specter [] 3)```)", // 15
].join("\n");

describe("batch461 code graph janet", () => {
  test("定义与导出（默认公开，- 后缀不导出）", () => {
    const f = parseFileSymbols("src/main.janet", MAIN);
    const byName = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byName.get("const:plain")).toMatchObject(
      { line: 4, exported: true });
    expect(byName.get("const:acme-size")).toMatchObject(
      { line: 5, exported: true });
    expect(byName.get("const:acme-counter")).toMatchObject(
      { line: 6, exported: true });
    expect(byName.get("const:acme-secret")).toMatchObject(
      { line: 7, exported: false });
    expect(byName.get("function:acme-increment")).toMatchObject(
      { line: 8, exported: true });
    expect(byName.get("function:acme-hidden")).toMatchObject(
      { line: 9, exported: false });
    expect(byName.get("function:acme-run")).toMatchObject(
      { line: 10, exported: true });
    expect(byName.get("function:acme-twice")).toMatchObject(
      { line: 11, exported: true });
    expect(byName.get("const:acme-version")).toMatchObject(
      { line: 12, exported: true });
    for (const n of ["amount", "ghost", "phantom", "specter"]) {
      expect(f.defs.some((d) => d.name === n)).toBe(false);
    }
  });

  test("import/use/require 导入边与相对路径解析", () => {
    const f = parseFileSymbols("src/main.janet", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 1, specifier: "./helper",
        resolvedFile: "src/helper.janet", external: false,
        names: [{ imported: "helper", local: "helper" }],
      }),
      expect.objectContaining({
        line: 2, specifier: "spork/json",
        resolvedFile: null, external: true,
        names: [{ imported: "json", local: "json" }],
      }),
      expect.objectContaining({
        line: 3, specifier: "./shared",
        resolvedFile: "src/shared.janet", external: false,
        names: [],
      }),
      expect.objectContaining({
        line: 4, specifier: "plain-lib",
        resolvedFile: null, external: true,
        names: [{ imported: "plain-lib", local: "plain" }],
      }),
    ]);
    const g = parseFileSymbols("src/sub/edge.janet", [
      "(import ../util :only [acme-helper acme-other])",
      '(import ./prefixed :prefix "")',
      "(dofile \"./boot.janet\")",
    ].join("\n"));
    expect(g.imports).toEqual([
      expect.objectContaining({
        specifier: "../util",
        resolvedFile: "src/util.janet", external: false,
        names: [
          { imported: "acme-helper", local: "acme-helper" },
          { imported: "acme-other", local: "acme-other" },
        ],
      }),
      expect.objectContaining({
        specifier: "./prefixed",
        resolvedFile: "src/sub/prefixed.janet", external: false,
        names: [],
      }),
      expect.objectContaining({
        specifier: "./boot.janet",
        resolvedFile: "src/sub/boot.janet", external: false,
        names: [],
      }),
    ]);
  });

  test("引用口径：调用计调用，模块限定基名计引用", () => {
    const f = parseFileSymbols("src/main.janet", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("acme-increment")).toEqual([
      expect.objectContaining(
        { line: 9, call: true, enclosing: "acme-hidden" }),
      expect.objectContaining(
        { line: 10, call: true, enclosing: "acme-run" }),
    ]);
    expect(ref("acme-counter").map((r) => r.line)).toEqual([8, 8, 10]);
    expect(ref("acme-size").map((r) => r.line)).toEqual([10, 10]);
    expect(ref("helper")).toEqual([
      expect.objectContaining({ line: 10, call: false }),
    ]);
    for (const n of ["set", "print", "amount", "run"]) {
      expect(ref(n)).toEqual([]);
    }
  });

  test("解构、:private、fn 值、短函数与 defdyn/defglobal", () => {
    const f = parseFileSymbols("src/edge.janet", [
      "(def {:alpha a :beta beta} {:alpha 1 :beta 2})",
      "(def [first second] [1 2])",
      "(defn checked :private [x] (assert x) x)",
      "(def acme-fn (fn [y] (checked y)))",
      "(def acme-short |(+ $ 1))",
      "(defdyn *acme-dyn* 1)",
      "(defglobal acme-global 2)",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    for (const n of ["a", "beta", "first", "second"]) {
      expect(byName.get(n)).toMatchObject(
        { kind: "const", exported: true });
    }
    expect(byName.get("checked")).toMatchObject(
      { kind: "function", exported: false });
    expect(byName.get("acme-fn")).toMatchObject({ kind: "function" });
    expect(byName.get("acme-short")).toMatchObject({ kind: "function" });
    expect(byName.get("*acme-dyn*")).toMatchObject({ kind: "const" });
    expect(byName.get("acme-global")).toMatchObject({ kind: "const" });
    expect(f.refs.filter((r) => r.name === "checked")).toEqual([
      expect.objectContaining({ line: 4, call: true, enclosing: "acme-fn" }),
    ]);
  });

  test("同名同 kind 只登记首个，缩进定义不登记", () => {
    const f = parseFileSymbols("src/dup.janet", [
      "(defn acme-mint [x] x)",
      "(defn acme-mint [x] x)",
      "(def acme-cap 10)",
      "(def acme-cap 20)",
      "(defn outer []",
      "  (def acme-inner 1)",
      "  acme-inner)",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "acme-mint")).toHaveLength(1);
    expect(f.defs.filter((d) => d.name === "acme-cap")).toHaveLength(1);
    expect(f.defs.some((d) => d.name === "acme-inner")).toBe(false);
  });

  test("注释与字符串里的导入/定义不算", () => {
    const f = parseFileSymbols("src/noise.janet", [
      "# (import ./ghost)",
      '(def acme-note "(import ./mirage)")',
      "(import ./real)",
    ].join("\n"));
    expect(f.imports.map((i) => i.specifier)).toEqual(["./real"]);
    expect(f.defs.map((d) => d.name)).toEqual(["acme-note"]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.janet", MAIN);
    graph.upsertFile("src/other.janet", [
      "(import ./main :only [acme-increment])",
      "(defn other-go [] (acme-increment 1))",
    ].join("\n"));
    expect(graph.definitionsOf("acme-counter")).toHaveLength(1);
    expect([...new Set(graph.callersOf("acme-increment")
      .map((c) => c.file))].sort())
      .toEqual(["src/main.janet", "src/other.janet"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("acme-counter")).toHaveLength(1);
    expect(restored.importsOf("src/main.janet")
      .find((i) => i.specifier === "./helper"))
      .toMatchObject({ external: false, resolvedFile: "src/helper.janet" });
  });

  test("拒绝其余扩展名，inspect code 收 .janet", async () => {
    expect(() => parseFileSymbols("a.carp", "(defn x [] 1)"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.carp", "(defn x [] 1)"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch461-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.janet"), MAIN);
      expect(await inspectCode(dir, "acme-increment"))
        .toContain("acme-increment");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
