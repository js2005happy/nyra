// 第 406 批守卫：代码图谱跨语言第三十六步 F#（本地假仓库）。
// 覆盖：namespace/module/type/member/let/val 定义、private
// 导出判定、open 与脚本 #load/#r 导入边、注释/字符串/
// 逐字字符串/属性不误报、记录字段/实例成员引用口径、
// 应用与管道调用、inspect code 收 .fs、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "namespace App", // 1
  "", // 2
  "open System", // 3
  "open System.Collections.Generic", // 4
  "open type System.Math", // 5
  "", // 6
  "module Widget =", // 7
  "    let limit = 3", // 8
  "    let private secret = 42", // 9
  "    let double x = x * 2", // 10
  "    let handler = fun x -> x + limit", // 11
  "    let run x = x |> double |> handler", // 12
  "    let apply xs = List.map double xs", // 13
  "", // 14
  "type Msg =", // 15
  "    | Increment", // 16
  "    | SetCount of int", // 17
  "    | Reset", // 18
  "", // 19
  "type Model = { Count: int; Label: string }", // 20
  "", // 21
  "type Handler = int -> unit", // 22
  "", // 23
  "type IWidget =", // 24
  "    abstract member Render : Model -> string", // 25
  "", // 26
  "type Widget(count: int) =", // 27
  "    let localValue = count + 1", // 28
  "    member this.Count = localValue", // 29
  "    member this.Render(model: Model) =", // 30
  "        let text = model.Label", // 31
  "        text", // 32
  "    member private this.Hide() = ()", // 33
  "    static member Create() = Widget(0)", // 34
  '    override this.ToString() = "widget"', // 35
  "", // 36
  'let init = { Count = 0; Label = "x" }', // 37
  "let update msg model =", // 38
  "    match msg with", // 39
  "    | Increment -> { model with Count = model.Count + 1 }", // 40
  "    | SetCount n -> { model with Count = n }", // 41
  "    | Reset -> init", // 42
  "let view (w: Widget) = w.Render(init)", // 43
  "let make () = Widget.Create()", // 44
].join("\n");

describe("第406批 code graph F#", () => {
  test("namespace/module/type/member/let 定义与 private 导出", () => {
    const f = parseFileSymbols("src/Widget.fs", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("class:App")).toMatchObject({ exported: true, line: 1 });
    // module 与 companion type 同名分属不同命名空间，都登记。
    expect(f.defs.filter((d) => d.kind === "class" && d.name === "Widget")
      .map((d) => d.line)).toEqual([7, 27]);
    expect(byNameKind.get("const:limit")).toMatchObject({ exported: true, line: 8 });
    expect(byNameKind.get("const:secret")).toMatchObject({ exported: false, line: 9 });
    expect(byNameKind.get("function:double")).toMatchObject({ exported: true, line: 10 });
    expect(byNameKind.get("function:handler")).toMatchObject({ exported: true, line: 11 });
    expect(byNameKind.get("function:run")).toMatchObject({ exported: true, line: 12 });
    expect(byNameKind.get("class:Msg")).toMatchObject({ exported: true, line: 15 });
    expect(byNameKind.get("class:Model")).toMatchObject({ exported: true, line: 20 });
    expect(byNameKind.get("type:Handler")).toMatchObject({ exported: true, line: 22 });
    expect(byNameKind.get("interface:IWidget")).toMatchObject({ exported: true, line: 24 });
    expect(byNameKind.get("method:Render")).toMatchObject({ exported: true, line: 25 });
    expect(byNameKind.get("method:Count")).toMatchObject({ exported: true, line: 29 });
    expect(byNameKind.get("method:Hide")).toMatchObject({ exported: false, line: 33 });
    expect(byNameKind.get("method:Create")).toMatchObject({ exported: true, line: 34 });
    expect(byNameKind.get("method:ToString")).toMatchObject({ exported: true, line: 35 });
    expect(byNameKind.get("const:init")).toMatchObject({ exported: true, line: 37 });
    expect(byNameKind.get("function:update")).toMatchObject({ exported: true, line: 38 });
    // DU 构造器、记录字段、局部 let、参数不登记定义。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("Increment");
    expect(names).not.toContain("SetCount");
    expect(names).not.toContain("Label");
    expect(names).not.toContain("localValue");
    expect(names).not.toContain("text");
    expect(names).not.toContain("model");
  });

  test("导入边：open/open type 登记末段", () => {
    const f = parseFileSymbols("src/Widget.fs", MAIN);
    expect(f.imports).toHaveLength(3);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("System")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [{ imported: "System", local: "System" }],
    });
    expect(bySpec.get("System.Collections.Generic")).toMatchObject({
      external: true, resolvedFile: null,
      names: [{ imported: "Generic", local: "Generic" }],
    });
    expect(bySpec.get("System.Math")).toMatchObject({
      external: true, resolvedFile: null,
      names: [{ imported: "Math", local: "Math" }],
    });
  });

  test("引用：记录字段/实例成员不计，限定段与应用计", () => {
    const f = parseFileSymbols("src/Widget.fs", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    // 记录字段标签与 model.Count 实例成员不计。
    expect(refs("Count")).toEqual([]);
    expect(refs("Label")).toEqual([]);
    expect(refs("Increment")).toEqual([]);
    // w.Render 实例成员不计，Widget.Create 限定静态成员计。
    expect(refs("Render")).toEqual([]);
    expect(refs("Create")).toEqual([
      expect.objectContaining({ line: 44, call: true, enclosing: "make" }),
    ]);
    expect(refs("double")).toEqual([
      expect.objectContaining({ line: 12, call: true, enclosing: "run" }),
      expect.objectContaining({ line: 13, call: false, enclosing: "apply" }),
    ]);
    expect(refs("handler")).toEqual([
      expect.objectContaining({ line: 12, call: true, enclosing: "run" }),
    ]);
    expect(refs("limit").map((r) => r.line)).toEqual([11]);
    expect(refs("Model").map((r) => r.line)).toEqual([25, 30]);
    expect(refs("init").map((r) => r.line)).toEqual([42, 43]);
  });

  test("变体：签名 val/枚举/exception/and 续行/private module", () => {
    const sig = parseFileSymbols("src/Sig.fsi", [
      "namespace App",
      "module Widget =",
      "    val limit : int",
      "    val assist : int -> int",
    ].join("\n"));
    expect(sig.defs.find((d) => d.name === "limit"))
      .toMatchObject({ kind: "const", exported: true });
    expect(sig.defs.find((d) => d.name === "assist"))
      .toMatchObject({ kind: "function", exported: true });
    const f = parseFileSymbols("src/A.fs", [
      "module App.A",
      "type Color = Red = 0 | Green = 1",
      "exception WidgetError of string",
      "let rec even n = n = 0 || odd (n - 1)",
      "and odd n = n <> 0 && even (n - 1)",
      "type Shape = Circle of float",
      "and Square = { Side: float }",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Color")).toMatchObject({ kind: "enum" });
    expect(byName.get("WidgetError")).toMatchObject({ kind: "class" });
    expect(byName.get("even")).toMatchObject({ kind: "function" });
    expect(byName.get("odd")).toMatchObject({ kind: "function" });
    expect(byName.get("Shape")).toMatchObject({ kind: "class" });
    expect(byName.get("Square")).toMatchObject({ kind: "class" });
    const hidden = parseFileSymbols("src/B.fs", [
      "module private Hidden =",
      "    let assist x = x",
    ].join("\n"));
    expect(hidden.defs.find((d) => d.name === "Hidden"))
      .toMatchObject({ kind: "class", exported: false });
  });

  test("注释/字符串/逐字字符串/属性不误报", () => {
    const f = parseFileSymbols("src/A.fs", [
      "module App.A", // 1
      "let limit = 3", // 2
      "let assist x = x", // 3
      "let run x = assist limit", // 4
      "// assist limit", // 5
      "(* assist (* nested limit *) still comment *)", // 6
      'let text = "assist limit"', // 7
      'let verbatim = @"assist ""limit"""', // 8
      'let block = """assist', // 9
      'limit"""', // 10
      "let ch = 'a'", // 11
      "[<EntryPoint>]", // 12
      "let main argv = assist limit", // 13
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "assist").map((r) => r.line))
      .toEqual([4, 13]);
    expect(f.refs.filter((r) => r.name === "limit").map((r) => r.line))
      .toEqual([4, 13]);
  });

  test("脚本 #load/#r 导入边，注释不算", () => {
    const f = parseFileSymbols("script.fsx", [
      '#load "./Helper.fsx"',
      '#r "nuget: Newtonsoft.Json"',
      '// #load "./Fake.fsx"',
      "open System",
      "let assist x = x",
      "let run y = assist y",
    ].join("\n"));
    expect(f.imports).toHaveLength(3);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("./Helper.fsx")).toMatchObject({
      external: false, resolvedFile: "Helper.fsx", names: [],
    });
    expect(bySpec.get("nuget: Newtonsoft.Json")).toMatchObject({
      external: true, resolvedFile: null, names: [],
    });
    expect(bySpec.get("System")).toMatchObject({ external: true });
  });

  test("类型内 let/static let 与 this. 方法引用", () => {
    const f = parseFileSymbols("src/B.fs", [
      "module App.B",
      "type Widget() =",
      "    member this.Render() = this.Helper()",
      "    member this.Helper() = 1",
      "    static let cached = 3",
      "    member this.Cached = cached",
    ].join("\n"));
    expect(f.defs.find((d) => d.name === "cached"))
      .toMatchObject({ kind: "const", exported: false });
    expect(f.refs.filter((r) => r.name === "Helper")).toEqual([
      expect.objectContaining({ call: true, enclosing: "Render" }),
    ]);
    expect(f.refs.filter((r) => r.name === "cached")).toEqual([
      expect.objectContaining({ call: false, enclosing: "Cached" }),
    ]);
  });

  test("同名只登记首个，<| 计调用", () => {
    const f = parseFileSymbols("src/A.fs", [
      "module App.A",
      "let assist x = x",
      "let assist x y = x + y",
      "let run x = assist <| x",
      "let pass x = List.map assist x",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "assist")).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ call: true, enclosing: "run" }),
      expect.objectContaining({ call: false, enclosing: "pass" }),
    ]);
  });

  test("谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/Widget.fs", [
      "module App.Widget",
      "open System.Collections.Generic",
      "let assist x = x",
      "let render x = assist x",
    ].join("\n"));
    graph.upsertFile("src/Helper.fs",
      "module App.Helper\nlet assist x = x");
    const callers = graph.callersOf("assist").map((c) => c.enclosing);
    expect(callers).toContain("render");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("assist")).toHaveLength(2);
    // 无项目/程序集映射：open 边 external，不猜解析。
    expect(restored.importsOf("src/Widget.fs")
      .find((i) => i.specifier === "System.Collections.Generic"))
      .toMatchObject({ external: true, resolvedFile: null, inIndex: null });
  });

  test("其余扩展名仍明示拒绝，inspect code 收 .fs", async () => {
    expect(() => parseFileSymbols("a.wasm", "let main = 1"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "let main = 1"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-fsharp-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "Widget.fs"), MAIN);
      writeFileSync(join(dir, "Extra.fs"),
        "module App.Extra\nlet assist2 x = x");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
      expect(out).toContain("Extra.fs");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
