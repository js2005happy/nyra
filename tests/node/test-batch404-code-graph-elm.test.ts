// 第 404 批守卫：代码图谱跨语言第三十五步 Elm（本地假仓库）。
// 覆盖：module/type alias/type/port/方程定义、exposing 导出
// 清单、import as/exposing 导入边、注释/字符串/三引号不误报、
// 记录字段/限定成员引用口径、应用与管道调用、inspect code
// 收 .elm、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "port module App.Widget exposing (Model, Msg(..), init, update, sendMessage)", // 1
  "", // 2
  "import Html exposing (Html, text)", // 3
  "import Html.Attributes as Attr", // 4
  "import Json.Decode as Decode exposing (Decoder)", // 5
  "", // 6
  "type alias Model =", // 7
  "    { count : Int", // 8
  "    , label : String", // 9
  "    }", // 10
  "", // 11
  "type Msg", // 12
  "    = Increment", // 13
  "    | SetCount Int", // 14
  "    | Reset", // 15
  "", // 16
  "port sendMessage : String -> Cmd msg", // 17
  "", // 18
  "limit : Int", // 19
  "limit = 3", // 20
  "", // 21
  "init : Model", // 22
  "init =", // 23
  '    { count = limit, label = "x" }', // 24
  "", // 25
  "double : Int -> Int", // 26
  "double x = x * 2", // 27
  "", // 28
  "helper = \\x -> x + limit", // 29
  "", // 30
  "update : Msg -> Model -> Model", // 31
  "update msg model =", // 32
  "    case msg of", // 33
  "        Increment ->", // 34
  "            { model | count = double model.count }", // 35
  "", // 36
  "        SetCount n ->", // 37
  "            { model | count = n }", // 38
  "", // 39
  "        Reset ->", // 40
  "            init", // 41
  "", // 42
  "view : Model -> Html Msg", // 43
  "view model =", // 44
  '    Html.div [ Attr.class "box" ] [ text model.label ]', // 45
  "", // 46
  "run : Int -> Int", // 47
  "run x = x |> double |> helper", // 48
  "", // 49
  "secret = 42", // 50
].join("\n");

describe("第404批 code graph Elm", () => {
  test("类型/port/方程定义与 exposing 导出清单", () => {
    const f = parseFileSymbols("src/App/Widget.elm", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("class:Widget")).toMatchObject({ exported: true, line: 1 });
    expect(byNameKind.get("type:Model")).toMatchObject({ exported: true, line: 7 });
    expect(byNameKind.get("class:Msg")).toMatchObject({ exported: true, line: 12 });
    expect(byNameKind.get("function:sendMessage")).toMatchObject({ exported: true, line: 17 });
    expect(byNameKind.get("const:limit")).toMatchObject({ exported: false, line: 20 });
    expect(byNameKind.get("const:init")).toMatchObject({ exported: true, line: 23 });
    expect(byNameKind.get("function:double")).toMatchObject({ exported: false, line: 27 });
    expect(byNameKind.get("function:helper")).toMatchObject({ exported: false, line: 29 });
    expect(byNameKind.get("function:update")).toMatchObject({ exported: true, line: 32 });
    expect(byNameKind.get("function:view")).toMatchObject({ exported: false, line: 44 });
    expect(byNameKind.get("const:secret")).toMatchObject({ exported: false, line: 50 });
    // 构造器、记录字段、参数不登记定义。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("Increment");
    expect(names).not.toContain("SetCount");
    expect(names).not.toContain("count");
    expect(names).not.toContain("label");
    expect(names).not.toContain("model");
  });

  test("导入边：exposing/as/别名加 exposing", () => {
    const f = parseFileSymbols("src/App/Widget.elm", MAIN);
    expect(f.imports).toHaveLength(3);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("Html")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [
        { imported: "Html", local: "Html" },
        { imported: "text", local: "text" },
      ],
    });
    expect(bySpec.get("Html.Attributes")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [{ imported: "Attributes", local: "Attr" }],
    });
    expect(bySpec.get("Json.Decode")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [
        { imported: "Decode", local: "Decode" },
        { imported: "Decoder", local: "Decoder" },
      ],
    });
  });

  test("引用：限定成员/字段不计，限定段与应用计", () => {
    const f = parseFileSymbols("src/App/Widget.elm", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    // Html.div / Attr.class 成员名不计，限定段计。
    expect(refs("div")).toEqual([]);
    expect(refs("class")).toEqual([]);
    expect(refs("Attr").map((r) => r.line)).toEqual([45]);
    expect(refs("Html")).toEqual([
      expect.objectContaining({ line: 43, call: false }),
      expect.objectContaining({ line: 45, call: false, enclosing: "view" }),
    ]);
    // 构造器与记录字段不算引用，标注行类型名照计不算调用。
    expect(refs("Increment")).toEqual([]);
    expect(refs("count")).toEqual([]);
    expect(refs("label")).toEqual([]);
    expect(refs("double")).toEqual([
      expect.objectContaining({ line: 35, call: true, enclosing: "update" }),
      expect.objectContaining({ line: 48, call: true, enclosing: "run" }),
    ]);
    expect(refs("helper")).toEqual([
      expect.objectContaining({ line: 48, call: true, enclosing: "run" }),
    ]);
    expect(refs("text")).toEqual([
      expect.objectContaining({ line: 45, call: true, enclosing: "view" }),
    ]);
    expect(refs("limit").map((r) => r.line)).toEqual([24, 29]);
    expect(refs("init").map((r) => r.line)).toEqual([41]);
  });

  test("变体：exposing (..) 全导出/无头全导出/头无 exposing 不导出", () => {
    const all = parseFileSymbols("src/A.elm", [
      "module A exposing (..)",
      "assist x = x",
      "limit = 3",
    ].join("\n"));
    expect(all.defs.find((d) => d.name === "assist"))
      .toMatchObject({ exported: true });
    expect(all.defs.find((d) => d.name === "limit"))
      .toMatchObject({ exported: true });
    const bare = parseFileSymbols("src/B.elm", "assist x = x");
    expect(bare.defs.find((d) => d.name === "assist"))
      .toMatchObject({ exported: true });
    const none = parseFileSymbols("src/C.elm", [
      "module C",
      "assist x = x",
    ].join("\n"));
    expect(none.defs.find((d) => d.name === "assist"))
      .toMatchObject({ exported: false });
    expect(none.defs.find((d) => d.name === "C"))
      .toMatchObject({ kind: "class", exported: true });
  });

  test("注释/字符串/三引号/字符不误报", () => {
    const f = parseFileSymbols("src/A.elm", [
      "module A exposing (..)", // 1
      "limit = 3", // 2
      "assist x = x", // 3
      "run x = assist limit", // 4
      "-- assist limit", // 5
      "{- assist limit {- nested assist -} still comment -}", // 6
      'text = "assist limit"', // 7
      'block = """assist', // 8
      'limit"""', // 9
      "ch = 'a'", // 10
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ line: 4, call: true, enclosing: "run" }),
    ]);
    expect(f.refs.filter((r) => r.name === "limit").map((r) => r.line))
      .toEqual([4]);
  });

  test("导入变体：注释不算/跨行 exposing/exposing (..) 不逐名", () => {
    const f = parseFileSymbols("src/Main.elm", [
      "module Main exposing (..)",
      "-- import Fake.Module",
      "import Html",
      "    exposing (Html, text)",
      "import Html.Events exposing (..)",
      "main = text \"hi\"",
    ].join("\n"));
    expect(f.imports).toHaveLength(2);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("Html")).toMatchObject({
      external: true,
      names: [
        { imported: "Html", local: "Html" },
        { imported: "text", local: "text" },
      ],
    });
    expect(bySpec.get("Html.Events")).toMatchObject({
      external: true,
      names: [{ imported: "Events", local: "Events" }],
    });
    // 跨行导入清单行不算引用。
    expect(f.refs.filter((r) => r.name === "Html")).toEqual([]);
  });

  test("let/case 局部与模式不登记", () => {
    const f = parseFileSymbols("src/A.elm", [
      "module A exposing (..)",
      "assist x = x",
      "run x =",
      "    let",
      "        localValue = assist x",
      "    in",
      "    localValue",
    ].join("\n"));
    expect(f.defs.map((d) => d.name)).not.toContain("localValue");
    expect(f.defs.map((d) => d.name)).toContain("run");
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ call: true, enclosing: "run" }),
    ]);
  });

  test("同名只登记首个，标注行不登记，<| 计调用", () => {
    const f = parseFileSymbols("src/A.elm", [
      "module A exposing (..)",
      "assist : Int -> Int",
      "assist x = x",
      "assist x y = x + y",
      "run x = assist <| x",
      "pass x = List.map assist x",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "assist")).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ call: true, enclosing: "run" }),
      expect.objectContaining({ call: false, enclosing: "pass" }),
    ]);
  });

  test("谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/Widget.elm", [
      "module Widget exposing (..)",
      "import Html.Attributes as Attr",
      "assist x = x",
      "render x = assist x",
    ].join("\n"));
    graph.upsertFile("src/Helper.elm",
      "module Helper exposing (..)\nassist x = x");
    const callers = graph.callersOf("assist").map((c) => c.enclosing);
    expect(callers).toContain("render");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("assist")).toHaveLength(2);
    // 无 elm.json 源码目录映射：导入边 external，不猜解析。
    expect(restored.importsOf("src/Widget.elm")
      .find((i) => i.specifier === "Html.Attributes"))
      .toMatchObject({ external: true, resolvedFile: null, inIndex: null });
  });

  test("其余扩展名仍明示拒绝，inspect code 收 .elm", async () => {
    expect(() => parseFileSymbols("a.wasm", "let main = 1"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "let main = 1"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-elm-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "Widget.elm"), MAIN);
      writeFileSync(join(dir, "Extra.elm"),
        "module Extra exposing (..)\nassist2 x = x");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
      expect(out).toContain("Extra.elm");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
