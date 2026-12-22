// 第 364 批守卫：代码图谱跨语言第十五步 Clojure（本地假仓库）。
// 覆盖：ns/defrecord/defprotocol 方法/defn/defmulti/def 定义与
// 私有标记、ns :require/:import 与独立 require（无 classpath
// 映射 external）、引用与谁调用谁（裸调用/限定段/#' 计、成员名/
// 关键字/引号符号不计）、注释/字符串/正则/字符字面量不误报、
// inspect code 收 .clj、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "(ns example.widget",
  "  (:require [example.helpers :as helpers :refer [format-name]]",
  "            [clojure.string :as str]",
  "            example.plain",
  "            [example [deep :as deep] shallow])",
  "  (:import [java.util Date List]",
  "           java.io.File))",
  "",
  "(def max-size 10)",
  "(def ^:private secret 42)",
  "(defonce state (atom nil))",
  "",
  "(defprotocol Renderable",
  "  (render [this])",
  "  (shout [this] [this suffix]))",
  "",
  "(defrecord Widget [size label]",
  "  Renderable",
  "  (render [this] (helpers/format-widget this)))",
  "",
  "(defn make-widget [size]",
  "  (->Widget size (format-name size)))",
  "",
  "(defn- hidden [w] (make-widget (:size w)))",
  "",
  "(defn render-widget [w]",
  "  (str (render w) (helpers/helper w) max-size))",
  "",
  "(defmulti area :shape)",
  "(defmethod area :circle [s] (helpers/helper s))",
  "(defmethod area :square [s] (helpers/helper s))",
  "",
  ";; (make-widget 1) in comment",
  '(def label "make-widget in string")',
  "(def ch \\a)",
  '(def pattern #"make-widget")',
  "(def quoted 'make-widget)",
  "(def var-ref #'make-widget)",
  "(def kw :make-widget)",
].join("\n");

describe("第364批 code graph Clojure", () => {
  test("ns/defrecord/defprotocol/defn/defmulti/def 定义与私有标记", () => {
    const f = parseFileSymbols("src/example/widget.clj", WIDGET);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("widget")).toMatchObject({ kind: "class", line: 1, exported: true });
    expect(byName.get("Widget")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("Renderable")).toMatchObject({ kind: "interface", exported: true });
    expect(byName.get("render")).toMatchObject({ kind: "method", line: 14, exported: true });
    expect(byName.get("shout")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("make-widget")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("hidden")).toMatchObject({ kind: "function", exported: false });
    expect(byName.get("area")).toMatchObject({ kind: "function", exported: true });
    expect(f.defs.filter((d) => d.name === "area")).toHaveLength(1);
    expect(byName.get("max-size")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("secret")).toMatchObject({ kind: "const", exported: false });
    expect(byName.get("state")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("label")).toMatchObject({ kind: "const", exported: true });
  });

  test("^:private 与 {:private true} 的 defn 不导出", () => {
    const f = parseFileSymbols("a.clj", [
      "(ns a)",
      "(defn ^:private one [x] x)",
      "(defn two {:private true} [x] x)",
      "(defmacro three [x] x)",
      "(deftype Thing [x])",
      "(definterface Iface (go []))",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("one")?.exported).toBe(false);
    expect(byName.get("two")?.exported).toBe(false);
    expect(byName.get("three")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("Thing")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("Iface")).toMatchObject({ kind: "interface", exported: true });
  });

  test("ns :require/:import 登记 external 边、别名与 refer 名", () => {
    const f = parseFileSymbols("src/example/widget.clj", WIDGET);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("example.helpers")).toMatchObject({ external: true, resolvedFile: null, line: 2 });
    expect(bySpec.get("example.helpers")?.names).toContainEqual({ imported: "format-name", local: "format-name" });
    expect(bySpec.get("example.helpers")?.names).toContainEqual({ imported: "helpers", local: "helpers" });
    expect(bySpec.get("clojure.string")?.names).toContainEqual({ imported: "string", local: "str" });
    expect(bySpec.get("example.plain")?.names).toContainEqual({ imported: "plain", local: "plain" });
    expect(bySpec.get("example.deep")?.names).toContainEqual({ imported: "deep", local: "deep" });
    expect(bySpec.get("example.shallow")?.names).toContainEqual({ imported: "shallow", local: "shallow" });
    expect(bySpec.get("java.util.Date")?.names).toContainEqual({ imported: "Date", local: "Date" });
    expect(bySpec.get("java.util.List")?.names).toContainEqual({ imported: "List", local: "List" });
    expect(bySpec.get("java.io.File")?.names).toContainEqual({ imported: "File", local: "File" });
  });

  test("独立 require/use/import 形式登记", () => {
    const f = parseFileSymbols("a.clj", [
      "(ns a)",
      "(require '[example.helpers :as helpers] 'example.plain)",
      "(use '[example.more :only [thing]])",
      "(import 'java.util.Date '[java.io File])",
      "(defn run [] (helpers/helper (thing)))",
    ].join("\n"));
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("example.helpers")?.names).toContainEqual({ imported: "helpers", local: "helpers" });
    expect(bySpec.get("example.plain")).toBeDefined();
    expect(bySpec.get("example.more")?.names).toContainEqual({ imported: "thing", local: "thing" });
    expect(bySpec.get("java.util.Date")).toBeDefined();
    expect(bySpec.get("java.io.File")).toBeDefined();
    expect(f.refs.filter((r) => r.name === "thing")).toHaveLength(1);
  });

  test("引用：裸调用/限定段/#' 计，成员名/关键字/引号不计", () => {
    const f = parseFileSymbols("src/example/widget.clj", WIDGET);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    // make-widget：hidden 内调用 + #' 变量引用；注释/字符串/正则/
    // 引号/关键字里的同名不算。
    expect(refs("make-widget")).toHaveLength(2);
    expect(refs("make-widget").filter((r) => r.call)).toHaveLength(1);
    expect(refs("format-name")).toHaveLength(1);
    expect(refs("format-name")[0]?.call).toBe(true);
    expect(refs("helpers").length).toBeGreaterThanOrEqual(3);
    expect(refs("helper")).toHaveLength(0);
    expect(refs("max-size")).toHaveLength(1);
    expect(refs("label")).toHaveLength(0);
  });

  test("谁调用谁：render-widget 调用 render", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/example/widget.clj", WIDGET);
    const callers = graph.callersOf("render");
    expect(callers.map((c) => c.enclosing)).toContain("render-widget");
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "let x = 1")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "let x = 1"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .clj 文件、状态往返含 Clojure 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-clj-"));
    try {
      writeFileSync(join(dir, "widget.clj"), WIDGET);
      const out = await inspectCode(dir, "render-widget");
      expect(out).toContain("render-widget");
      const graph = new CodeGraph();
      graph.upsertFile("widget.clj", WIDGET);
      const restored = CodeGraph.fromState(graph.toState());
      expect(restored.definitionsOf("make-widget")).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
