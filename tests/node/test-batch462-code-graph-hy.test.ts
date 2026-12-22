// 第 462 批守卫：代码图谱跨语言第七十三步
// Hy（本地假仓库）。
// 覆盖：默认导出与下划线不导出、export
// 清单收窄、import 相对/裸模块/:as/方括号
// 清单与 require 导入边、defn/装饰器/
// defmacro/defclass+方法/setv/fn 值/解构
// 定义、缩进定义不登记、函数调用计调用、
// 属性基名计引用不算调用、关键字/引号
// 符号不计、内建不计、注释/字符串/括号
// 字符串不误报、同名同 kind 只登记首个、
// 跨文件谁调用谁与状态往返、inspect code
// 收 .hy、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "(import .helper [acme-helper [acme-other :as other]])", // 1
  "(import acme.util :as util)", // 2
  "(import json)", // 3
  "(require .macros [acme-mac])", // 4
  "(setv acme-size 10)", // 5
  "(setv _acme-secret 42)", // 6
  "(defn acme-increment [amount] (+ amount acme-size))", // 7
  "(defn [acme-deco] acme-run [] (acme-increment acme-size) (util.setup) :acme-size 'acme-size (print acme-size))", // 8
  "(defmacro acme-twice [x] `(do ~x ~x))", // 9
  "(defclass AcmeWidget []", // 10
  "  (defn render [self] (acme-increment acme-size))", // 11
  "  (defn _hidden [self] 1))", // 12
  "; (defn ghost [] 1)", // 13
  '(setv acme-label "(defn phantom [] 2)")', // 14
  "(setv acme-long #[[(defn specter [] 3)]])", // 15
].join("\n");

describe("batch462 code graph hy", () => {
  test("定义与导出（默认公开，下划线不导出）", () => {
    const f = parseFileSymbols("src/main.hy", MAIN);
    const byName = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byName.get("const:acme-size")).toMatchObject(
      { line: 5, exported: true });
    expect(byName.get("const:_acme-secret")).toMatchObject(
      { line: 6, exported: false });
    expect(byName.get("function:acme-increment")).toMatchObject(
      { line: 7, exported: true });
    expect(byName.get("function:acme-run")).toMatchObject(
      { line: 8, exported: true });
    expect(byName.get("function:acme-twice")).toMatchObject(
      { line: 9, exported: true });
    expect(byName.get("class:AcmeWidget")).toMatchObject(
      { line: 10, exported: true });
    expect(byName.get("method:render")).toMatchObject(
      { line: 11, exported: true });
    expect(byName.get("method:_hidden")).toMatchObject(
      { line: 12, exported: false });
    expect(byName.get("const:acme-label")).toMatchObject(
      { line: 14, exported: true });
    expect(byName.get("const:acme-long")).toMatchObject(
      { line: 15, exported: true });
    for (const n of ["amount", "ghost", "phantom", "specter"]) {
      expect(f.defs.some((d) => d.name === n)).toBe(false);
    }
  });

  test("import/require 导入边与相对路径解析", () => {
    const f = parseFileSymbols("src/main.hy", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 1, specifier: ".helper",
        resolvedFile: "src/helper.hy", external: false,
        names: [
          { imported: "acme-helper", local: "acme-helper" },
          { imported: "acme-other", local: "other" },
        ],
      }),
      expect.objectContaining({
        line: 2, specifier: "acme.util",
        resolvedFile: null, external: true,
        names: [{ imported: "util", local: "util" }],
      }),
      expect.objectContaining({
        line: 3, specifier: "json",
        resolvedFile: null, external: true,
        names: [{ imported: "json", local: "json" }],
      }),
      expect.objectContaining({
        line: 4, specifier: ".macros",
        resolvedFile: "src/macros.hy", external: false,
        names: [{ imported: "acme-mac", local: "acme-mac" }],
      }),
    ]);
    const g = parseFileSymbols("src/sub/edge.hy", [
      "(import ..util [acme-helper])",
      "(import pkg.mod)",
      "(import .sibling *)",
    ].join("\n"));
    expect(g.imports).toEqual([
      expect.objectContaining({
        specifier: "..util",
        resolvedFile: "src/util.hy", external: false,
        names: [{ imported: "acme-helper", local: "acme-helper" }],
      }),
      expect.objectContaining({
        specifier: "pkg.mod",
        resolvedFile: null, external: true,
        names: [{ imported: "mod", local: "pkg" }],
      }),
      expect.objectContaining({
        specifier: ".sibling",
        resolvedFile: "src/sub/sibling.hy", external: false,
        names: [],
      }),
    ]);
  });

  test("引用口径：调用计调用，属性基名计引用", () => {
    const f = parseFileSymbols("src/main.hy", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("acme-increment")).toEqual([
      expect.objectContaining(
        { line: 8, call: true, enclosing: "acme-run" }),
      expect.objectContaining(
        { line: 11, call: true, enclosing: "render" }),
    ]);
    expect(ref("acme-size").map((r) => r.line)).toEqual([7, 8, 8, 11]);
    expect(ref("util")).toEqual([
      expect.objectContaining({ line: 8, call: false }),
    ]);
    for (const n of ["print", "amount", "setup"]) {
      expect(ref(n)).toEqual([]);
    }
  });

  test("export 清单、fn 值、解构与 defn/a", () => {
    const f = parseFileSymbols("src/edge.hy", [
      "(export [acme-open])",
      "(setv acme-open 1)",
      "(setv acme-shut 2)",
      "(setv acme-fn (fn [y] (acme-open y)))",
      "(setv [first second] [1 2])",
      "(defn/a acme-async [x] (await x))",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("acme-open")).toMatchObject(
      { kind: "const", exported: true });
    expect(byName.get("acme-shut")).toMatchObject(
      { kind: "const", exported: false });
    expect(byName.get("acme-fn")).toMatchObject({ kind: "function" });
    for (const n of ["first", "second"]) {
      expect(byName.get(n)).toMatchObject({ kind: "const" });
    }
    expect(byName.get("acme-async")).toMatchObject({ kind: "function" });
    expect(f.refs.filter((r) => r.name === "acme-open")).toEqual([
      expect.objectContaining({ line: 4, call: true, enclosing: "acme-fn" }),
    ]);
  });

  test("同名同 kind 只登记首个，缩进定义不登记", () => {
    const f = parseFileSymbols("src/dup.hy", [
      "(defn acme-mint [x] x)",
      "(defn acme-mint [x] x)",
      "(setv acme-cap 10)",
      "(setv acme-cap 20)",
      "(defn outer []",
      "  (setv acme-inner 1)",
      "  acme-inner)",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "acme-mint")).toHaveLength(1);
    expect(f.defs.filter((d) => d.name === "acme-cap")).toHaveLength(1);
    expect(f.defs.some((d) => d.name === "acme-inner")).toBe(false);
  });

  test("注释与字符串里的导入/定义不算", () => {
    const f = parseFileSymbols("src/noise.hy", [
      "; (import .ghost)",
      '(setv acme-note "(import .mirage)")',
      "(import .real)",
    ].join("\n"));
    expect(f.imports.map((i) => i.specifier)).toEqual([".real"]);
    expect(f.defs.map((d) => d.name)).toEqual(["acme-note"]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.hy", MAIN);
    graph.upsertFile("src/other.hy", [
      "(import .main [acme-increment])",
      "(defn other-go [] (acme-increment 1))",
    ].join("\n"));
    expect(graph.definitionsOf("acme-size")).toHaveLength(1);
    expect([...new Set(graph.callersOf("acme-increment")
      .map((c) => c.file))].sort())
      .toEqual(["src/main.hy", "src/other.hy"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("acme-size")).toHaveLength(1);
    expect(restored.importsOf("src/main.hy")
      .find((i) => i.specifier === ".helper"))
      .toMatchObject({ external: false, resolvedFile: "src/helper.hy" });
  });

  test("拒绝其余扩展名，inspect code 收 .hy", async () => {
    expect(() => parseFileSymbols("a.carp", "(defn x [] 1)"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.carp", "(defn x [] 1)"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch462-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.hy"), MAIN);
      expect(await inspectCode(dir, "acme-increment"))
        .toContain("acme-increment");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
