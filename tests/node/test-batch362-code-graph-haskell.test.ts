// 第 362 批守卫：代码图谱跨语言第十四步 Haskell（本地假仓库）。
// 覆盖：module 导出清单/data/newtype/type/class 方法/顶格方程
// 定义与导出标记、import 清单/qualified/as/hiding（无包映射
// external）、引用与谁调用谁（应用调用/限定段计、成员名/记录
// 标签/签名首名不计）、注释/块注释/字符串/字符/prime 不误报、
// inspect code 收 .hs、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "module Widget (size, Widget(..), Size, Renderable(..)) where",
  "",
  "import Helpers (helper, format)",
  "",
  "data Widget = Widget { widgetSize :: Int, widgetName :: String }",
  "  deriving (Eq, Show)",
  "",
  "type Size = Int",
  "",
  "newtype Secret = Secret Int",
  "",
  "class Renderable a where",
  "  render :: a -> String",
  "  shout :: a -> String",
  "  shout x = render x",
  "",
  "instance Renderable Widget where",
  "  render w = helper w",
  "",
  "maxSize :: Int",
  "maxSize = 10",
  "",
  "size :: Widget -> Size",
  "size widget = widgetSize widget",
  "",
  "renderWidget :: Widget -> String",
  "renderWidget widget = helper widget ++ format (size widget)",
  "",
  "hidden widget = helper widget",
].join("\n");

const MAIN = [
  "module Main where",
  "",
  "import Data.List (sort, groupBy)",
  "import qualified Data.Map as Map",
  "import Data.Maybe hiding (fromMaybe)",
  "import Helpers",
  "",
  "main :: IO ()",
  "main = print (sort [3, 1])",
].join("\n");

describe("batch362 code graph haskell", () => {
  test("定义解析：module/data/type/class 方法/方程与导出清单", () => {
    const f = parseFileSymbols("src/Widget.hs", WIDGET);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ["Widget", "class", true],
      ["Widget", "class", true],
      ["Size", "type", true],
      ["Secret", "class", false],
      ["Renderable", "interface", true],
      ["render", "method", true],
      ["shout", "method", true],
      ["maxSize", "const", false],
      ["size", "function", true],
      ["renderWidget", "function", false],
      ["hidden", "function", false],
    ]);
  });

  test("导入：清单/qualified as/hiding/裸导入均 external 不猜本地", () => {
    const f = parseFileSymbols("src/Main.hs", MAIN);
    expect(f.imports.map((i) => [i.specifier, i.resolvedFile, i.external, i.reexport])).toEqual([
      ["Data.List", null, true, false],
      ["Data.Map", null, true, false],
      ["Data.Maybe", null, true, false],
      ["Helpers", null, true, false],
    ]);
    expect(f.imports[0]!.names).toEqual([
      { imported: "sort", local: "sort" },
      { imported: "groupBy", local: "groupBy" },
    ]);
    expect(f.imports[1]!.names).toEqual([{ imported: "Map", local: "Map" }]);
    expect(f.imports[2]!.names).toEqual([{ imported: "Maybe", local: "Maybe" }]);
    expect(f.imports[3]!.names).toEqual([{ imported: "Helpers", local: "Helpers" }]);
    // 无 module 清单全导出：main 按 const 登记且导出。
    expect(f.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ["Main", "class", true],
      ["main", "const", true],
    ]);
    expect(f.refs.filter((r) => r.name === "sort")).toHaveLength(1);
    expect(f.refs.find((r) => r.name === "sort")!.call).toBe(true);
  });

  test("引用与谁调用谁：应用调用计，签名首名与 instance 实现不冒充", () => {
    const f = parseFileSymbols("src/Widget.hs", WIDGET);
    const helperRefs = f.refs.filter((r) => r.name === "helper");
    expect(helperRefs).toHaveLength(3);
    expect(helperRefs.every((r) => r.call)).toBe(true);
    expect(f.refs.filter((r) => r.name === "format")).toHaveLength(1);
    // size 签名首名不计、renderWidget 内应用计一次。
    expect(f.refs.filter((r) => r.name === "size")).toHaveLength(1);
    // Widget：size/renderWidget 签名、instance 头各一次；
    // module 头与 data 定义行（含同名构造器）不计。
    expect(f.refs.filter((r) => r.name === "Widget")).toHaveLength(3);
    expect(f.refs.filter((r) => r.name === "Renderable")).toHaveLength(1);
    const g = new CodeGraph();
    g.syncFiles({ "src/Widget.hs": WIDGET });
    expect(g.callersOf("helper")).toHaveLength(3);
    expect(g.calleesOf("src/Widget.hs", "renderWidget")).toEqual(["format", "helper", "size"]);
  });

  test("限定成员名不计、限定段计，作实参传入不算调用", () => {
    const src = [
      "module Main where",
      "import qualified Data.Map as Map",
      "import Helpers (helper)",
      "main = print (Map.lookup \"k\" table)",
      "applyAll xs = map helper xs",
      "direct widget = helper widget",
    ].join("\n");
    const f = parseFileSymbols("src/Main.hs", src);
    expect(f.refs.filter((r) => r.name === "Map")).toHaveLength(1);
    const helperRefs = f.refs.filter((r) => r.name === "helper");
    expect(helperRefs).toHaveLength(2);
    expect(helperRefs.map((r) => r.call)).toEqual([false, true]);
  });

  test("注释、嵌套块注释、字符串、字符与 prime 不误报", () => {
    const src = [
      "{-# LANGUAGE OverloadedStrings #-}",
      "module A where",
      "import Helpers (helper)",
      "-- helper widget",
      "{- outer {- inner helper -} still helper -}",
      "helper' widget = widget",
      "main = helper 'x' ++ \"helper\"",
      "arrow = helper --> helper",
    ].join("\n");
    const f = parseFileSymbols("src/A.hs", src);
    expect(f.defs.map((d) => d.name)).toEqual(["A", "helper'", "main", "arrow"]);
    // main 一次、--> 运算符两侧各一次；helper' 是另一个名字不计。
    expect(f.refs.filter((r) => r.name === "helper")).toHaveLength(3);
  });

  test("多方程去重、守卫式方程与递归调用", () => {
    const src = [
      "module A where",
      "fact 0 = 1",
      "fact n = n * fact (n - 1)",
      "headOr [] fallback = fallback",
      "headOr (x:_) _ = x",
    ].join("\n");
    const f = parseFileSymbols("src/A.hs", src);
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["A", "class"],
      ["fact", "function"],
      ["headOr", "function"],
    ]);
    const factRefs = f.refs.filter((r) => r.name === "fact");
    expect(factRefs).toHaveLength(1);
    expect(factRefs[0]!.call).toBe(true);
  });

  test("记录标签不计引用，访问器应用计调用", () => {
    const src = [
      "module A (make) where",
      "import Helpers (size)",
      "data Widget = Widget { size :: Int }",
      "make = Widget { size = 3 }",
      "readSize widget = size widget",
    ].join("\n");
    const f = parseFileSymbols("src/A.hs", src);
    // 导入的 size 与记录字段同名：记录标签与字段签名不计，
    // 只剩 readSize 内应用一次。
    const sizeRefs = f.refs.filter((r) => r.name === "size");
    expect(sizeRefs).toHaveLength(1);
    expect(sizeRefs[0]!.call).toBe(true);
    expect(f.defs.map((d) => [d.name, d.exported])).toEqual([
      ["A", true],
      ["Widget", false],
      ["make", true],
      ["readSize", false],
    ]);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "let x = 1")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "let x = 1"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
  });

  test("inspect code 收 .hs 文件、状态往返含 Haskell 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch362-"));
    try {
      writeFileSync(join(dir, "Widget.hs"), WIDGET);
      const out = await inspectCode(dir, "renderWidget");
      expect(out).toContain("renderWidget");
      expect(out).toContain("Widget.hs");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const g = new CodeGraph();
    g.syncFiles({ "src/Widget.hs": WIDGET });
    const restored = CodeGraph.fromState(g.toState());
    expect(restored.definitionsOf("renderWidget")).toHaveLength(1);
    expect(restored.stats().files).toBe(1);
  });
});
