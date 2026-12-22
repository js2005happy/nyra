// 第 402 批守卫：代码图谱跨语言第三十四步 PureScript（本地假仓库）。
// 覆盖：module/data/newtype/type/class/foreign import/方程定义、
// 导出清单、import 清单/as/hiding/再导出导入边、注释/字符串/
// 三引号不误报、记录标签/限定成员引用口径、应用与管道调用、
// inspect code 收 .purs、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "module App.Widget", // 1
  "  ( Widget(..)", // 2
  "  , class Renderable", // 3
  "  , render", // 4
  "  , limit", // 5
  "  , module Data.Maybe", // 6
  "  ) where", // 7
  "", // 8
  "import Prelude", // 9
  "import Data.Maybe (Maybe(..), maybe)", // 10
  "import Data.Map as Map", // 11
  "import Data.Array hiding (length)", // 12
  "", // 13
  "data Widget = MkWidget Int | Empty", // 14
  "", // 15
  "newtype Label = Label String", // 16
  "", // 17
  "type Size = Int", // 18
  "", // 19
  "class Renderable a where", // 20
  "  render :: a -> String", // 21
  "", // 22
  "instance renderableWidget :: Renderable Widget where", // 23
  '  render _ = "widget"', // 24
  "", // 25
  "limit :: Int", // 26
  "limit = 3", // 27
  "", // 28
  "double :: Int -> Int", // 29
  "double x = x * 2", // 30
  "double 0 = 0", // 31
  "", // 32
  "helper = \\x -> x + limit", // 33
  "", // 34
  "build :: Widget -> Int", // 35
  "build w = case w of", // 36
  "  MkWidget size -> double size + limit", // 37
  "  Empty -> maybe 0 double value", // 38
  "", // 39
  "value = 1", // 40
  "", // 41
  "table = Map.empty", // 42
  "", // 43
  "foreign import log :: String -> Unit", // 44
  "", // 45
  "secret :: Int", // 46
  "secret = 42", // 47
].join("\n");

describe("第402批 code graph PureScript", () => {
  test("类型/class/方程/foreign 定义与导出清单", () => {
    const f = parseFileSymbols("src/App/Widget.purs", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    // module 末段与同名 data 分属不同命名空间，都登记。
    expect(f.defs.filter((d) => d.kind === "class" && d.name === "Widget"))
      .toHaveLength(2);
    expect(byNameKind.get("class:Label")).toMatchObject({ exported: false, line: 16 });
    expect(byNameKind.get("type:Size")).toMatchObject({ exported: false, line: 18 });
    expect(byNameKind.get("interface:Renderable")).toMatchObject({ exported: true, line: 20 });
    expect(byNameKind.get("method:render")).toMatchObject({ exported: true, line: 21 });
    expect(byNameKind.get("const:limit")).toMatchObject({ exported: true, line: 27 });
    expect(byNameKind.get("function:double")).toMatchObject({ exported: false, line: 30 });
    expect(byNameKind.get("function:helper")).toMatchObject({ exported: false, line: 33 });
    expect(byNameKind.get("function:build")).toMatchObject({ exported: false, line: 36 });
    expect(byNameKind.get("const:table")).toMatchObject({ exported: false, line: 42 });
    expect(byNameKind.get("function:log")).toMatchObject({ exported: false, line: 44 });
    expect(byNameKind.get("const:secret")).toMatchObject({ exported: false, line: 47 });
    // 构造器、参数、instance 名不登记定义。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("MkWidget");
    expect(names).not.toContain("Empty");
    expect(names).not.toContain("renderableWidget");
    expect(names).not.toContain("size");
    // 同名多方程只登记首个。
    expect(f.defs.filter((d) => d.name === "double")).toHaveLength(1);
  });

  test("导入边：清单/as/hiding/再导出", () => {
    const f = parseFileSymbols("src/App/Widget.purs", MAIN);
    expect(f.imports).toHaveLength(4);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("Prelude")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [{ imported: "Prelude", local: "Prelude" }],
    });
    expect(bySpec.get("Data.Maybe")).toMatchObject({
      external: true, resolvedFile: null, reexport: true,
      names: [
        { imported: "Maybe", local: "Maybe" },
        { imported: "maybe", local: "maybe" },
      ],
    });
    expect(bySpec.get("Data.Map")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [{ imported: "Map", local: "Map" }],
    });
    expect(bySpec.get("Data.Array")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [{ imported: "Array", local: "Array" }],
    });
  });

  test("引用：限定成员/构造器不计，限定段与应用计", () => {
    const f = parseFileSymbols("src/App/Widget.purs", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    // Map.empty 成员名不计，限定段 Map 计。
    expect(refs("empty")).toEqual([]);
    expect(refs("Map").map((r) => r.line)).toEqual([42]);
    // 构造器定义与模式出现不算引用（未登记 watched）。
    expect(refs("MkWidget")).toEqual([]);
    // instance 方法实现头 render 不算引用。
    expect(refs("render")).toEqual([]);
    expect(refs("double")).toEqual([
      expect.objectContaining({ line: 37, call: true, enclosing: "build" }),
      expect.objectContaining({ line: 38, call: false, enclosing: "build" }),
    ]);
    expect(refs("maybe")).toEqual([
      expect.objectContaining({ line: 38, call: true, enclosing: "build" }),
    ]);
    expect(refs("limit").map((r) => r.line)).toEqual([33, 37]);
    expect(refs("Widget").map((r) => r.line)).toEqual([23, 35]);
    expect(refs("Renderable").map((r) => r.line)).toEqual([23]);
  });

  test("变体：无导出清单全导出/超类约束/foreign data/管道与中缀", () => {
    const f = parseFileSymbols("src/Variants.purs", [
      "module Variants where",
      "foreign import data Effect :: Type -> Type",
      "class Show a <= Renderable a where",
      "  render :: a -> String",
      "type role Widget nominal",
      "data Widget = MkWidget { size :: Int, label :: String }",
      "assist :: Int -> Int",
      "assist x = x + 1",
      "run :: Int -> Int",
      "run x = x # assist",
      "combine :: Int -> Int -> Int",
      "combine a b = a `assist` b",
      "record = { size: 1, label: \"x\" }",
    ].join("\n"));
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("class:Effect")).toMatchObject({ exported: true });
    expect(byNameKind.get("interface:Renderable")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:render")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Widget")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:assist")).toMatchObject({ exported: true });
    expect(byNameKind.get("const:record")).toMatchObject({ exported: true });
    // type role 不登记、记录字段不登记。
    expect(byNameKind.has("type:role")).toBe(false);
    expect(f.defs.map((d) => d.name)).not.toContain("size");
    expect(f.defs.map((d) => d.name)).not.toContain("label");
    // 管道 # 与中缀 `assist` 都计调用；记录标签不计引用。
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ call: true, enclosing: "run" }),
      expect.objectContaining({ call: true, enclosing: "combine" }),
    ]);
    expect(f.refs.filter((r) => r.name === "size")).toEqual([]);
    expect(f.refs.filter((r) => r.name === "label")).toEqual([]);
  });

  test("注释/字符串/三引号/字符不误报", () => {
    const f = parseFileSymbols("src/A.purs", [
      "module A where", // 1
      "limit = 3", // 2
      "assist x = x", // 3
      "run x = assist limit", // 4
      "-- assist limit", // 5
      "{- assist limit {- nested assist -} still comment -}", // 6
      'text = "assist limit"', // 7
      'block = """assist', // 8
      'limit"""', // 9
      "ch = 'a'", // 10
      "arrow = 1 --> 2", // 11
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ line: 4, call: true, enclosing: "run" }),
    ]);
    expect(f.refs.filter((r) => r.name === "limit").map((r) => r.line))
      .toEqual([4]);
  });

  test("导入变体：注释不算/跨行清单/清单加 as 只登记别名", () => {
    const f = parseFileSymbols("src/Main.purs", [
      "module Main where",
      "-- import Fake.Module",
      "import Data.Maybe",
      "  ( Maybe(Just, Nothing)",
      "  , maybe",
      "  )",
      "import Data.Map (lookup) as Map",
      "main = maybe 0 Just 1",
    ].join("\n"));
    expect(f.imports).toHaveLength(2);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("Data.Maybe")).toMatchObject({
      external: true,
      names: [
        { imported: "Maybe", local: "Maybe" },
        { imported: "Just", local: "Just" },
        { imported: "Nothing", local: "Nothing" },
        { imported: "maybe", local: "maybe" },
      ],
    });
    expect(bySpec.get("Data.Map")).toMatchObject({
      external: true,
      names: [{ imported: "Map", local: "Map" }],
    });
    // 跨行导入清单行不算引用。
    expect(f.refs.filter((r) => r.name === "Maybe")).toEqual([]);
    expect(f.refs.filter((r) => r.name === "lookup")).toEqual([]);
  });

  test("守卫方程与 where 局部不登记", () => {
    const f = parseFileSymbols("src/A.purs", [
      "module A where",
      "assist x",
      "  | x > 0 = x",
      "  | otherwise = 0",
      "run = assist localValue",
      "  where",
      "  localValue = 1",
    ].join("\n"));
    // 守卫首行无 = 不猜登记（残余口径同 Haskell）。
    expect(f.defs.map((d) => d.name)).not.toContain("localValue");
    expect(f.defs.map((d) => d.name)).toContain("run");
  });

  test("同名只登记首个，签名行不登记", () => {
    const f = parseFileSymbols("src/A.purs", [
      "module A where",
      "assist :: Int -> Int",
      "assist x = x",
      "assist x y = x + y",
      "run x = assist 1",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "assist")).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ call: true, enclosing: "run" }),
    ]);
  });

  test("谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/Widget.purs", [
      "module Widget where",
      "import Data.Map as Map",
      "assist x = x",
      "render x = assist x",
    ].join("\n"));
    graph.upsertFile("src/Helper.purs", "module Helper where\nassist x = x");
    const callers = graph.callersOf("assist").map((c) => c.enclosing);
    expect(callers).toContain("render");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("assist")).toHaveLength(2);
    // 无 spago 源码目录映射：导入边 external，不猜解析。
    expect(restored.importsOf("src/Widget.purs")
      .find((i) => i.specifier === "Data.Map"))
      .toMatchObject({ external: true, resolvedFile: null, inIndex: null });
  });

  test("其余扩展名仍明示拒绝，inspect code 收 .purs", async () => {
    expect(() => parseFileSymbols("a.wasm", "main = 1"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "main = 1"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-purescript-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "Widget.purs"), MAIN);
      writeFileSync(join(dir, "Extra.purs"),
        "module Extra where\nassist2 x = x");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
      expect(out).toContain("Extra.purs");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
