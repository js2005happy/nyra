// 第 436 批守卫：代码图谱跨语言第五十一步 Pascal
// （本地假仓库）。覆盖：unit interface/implementation
// 导出、type/const 段、class/record/interface/枚举、
// 可见性、uses 导入边（裸名/in 路径/跨行）、{$I}
// 包含、program 与嵌套例程、泛型/helper/前向/过程
// 类型、forward/external、大小写不敏感与同名按作用
// 域、注释/字符串不误报、字段/属性/变量不冒充定义、
// 跨文件谁调用谁与状态往返、inspect code 收
// .pas/.pp/.dpr、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGETS = [
  "unit Widgets;", // 1
  "", // 2
  "interface", // 3
  "", // 4
  "uses", // 5
  "  SysUtils, HelperUnit in 'helperunit.pas', Ns.Other;", // 6
  "", // 7
  "const", // 8
  "  MaxRows = 100;", // 9
  "", // 10
  "type", // 11
  "  TColor = (Red, Green, Blue);", // 12
  "  TWidget = class(TObject)", // 13
  "  private", // 14
  "    FCount: Integer;", // 15
  "    procedure SetCount(Value: Integer);", // 16
  "  public", // 17
  "    constructor Create;", // 18
  "    procedure Render;", // 19
  "    property Count: Integer read FCount write SetCount;", // 20
  "  end;", // 21
  "  TPoint = record", // 22
  "    X, Y: Integer;", // 23
  "    function Length: Double;", // 24
  "  end;", // 25
  "  IRenderer = interface(IUnknown)", // 26
  "    procedure Draw;", // 27
  "  end;", // 28
  "", // 29
  "function MakeWidget: TWidget;", // 30
  "procedure ResetAll;", // 31
  "", // 32
  "implementation", // 33
  "", // 34
  "const", // 35
  "  LocalScale = 2;", // 36
  "", // 37
  "procedure Helper;", // 38
  "begin", // 39
  "  ResetAll;", // 40
  "end;", // 41
  "", // 42
  "constructor TWidget.Create;", // 43
  "begin", // 44
  "  inherited Create;", // 45
  "end;", // 46
  "", // 47
  "procedure TWidget.Render;", // 48
  "var", // 49
  "  W: TWidget;", // 50
  "begin", // 51
  "  W := MakeWidget;", // 52
  "  Helper;", // 53
  "  W.Render;", // 54
  "end;", // 55
  "", // 56
  "function MakeWidget: TWidget;", // 57
  "begin", // 58
  "  Result := TWidget.Create;", // 59
  "end;", // 60
  "", // 61
  "procedure ResetAll;", // 62
  "begin", // 63
  "  Helper;", // 64
  "end;", // 65
  "", // 66
  "end.", // 67
].join("\n");

describe("第436批 code graph Pascal", () => {
  test("定义与导出：unit/常量/枚举/类/记录/接口/例程，interface 与实现同名只登记首个", () => {
    const f = parseFileSymbols("src/widgets.pas", WIDGETS);
    const byKey = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byKey.get("class:Widgets:1")).toMatchObject({ exported: true });
    expect(byKey.get("const:MaxRows:9")).toMatchObject({ exported: true });
    expect(byKey.get("enum:TColor:12")).toMatchObject({ exported: true });
    expect(byKey.get("class:TWidget:13")).toMatchObject({ exported: true });
    expect(byKey.get("method:SetCount:16")).toMatchObject({ exported: false });
    expect(byKey.get("method:Create:18")).toMatchObject({ exported: true });
    expect(byKey.get("method:Render:19")).toMatchObject({ exported: true });
    expect(byKey.get("class:TPoint:22")).toMatchObject({ exported: true });
    expect(byKey.get("method:Length:24")).toMatchObject({ exported: true });
    expect(byKey.get("interface:IRenderer:26")).toMatchObject({ exported: true });
    expect(byKey.get("method:Draw:27")).toMatchObject({ exported: true });
    expect(byKey.get("function:MakeWidget:30")).toMatchObject({ exported: true });
    expect(byKey.get("const:LocalScale:36")).toMatchObject({ exported: false });
    expect(byKey.get("function:Helper:38")).toMatchObject({ exported: false });
    expect(f.defs.filter((d) => d.name === "MakeWidget")).toHaveLength(1);
    expect(f.defs.filter((d) => d.name === "Render")).toHaveLength(1);
    expect(f.defs.map((d) => d.name)).not.toContain("FCount");
    expect(f.defs.map((d) => d.name)).not.toContain("Count");
    expect(f.refs.filter((r) => r.name === "Helper")).toEqual([
      expect.objectContaining({ line: 53, call: true }),
      expect.objectContaining({ line: 64, call: true }),
    ]);
    expect(f.refs.filter((r) => r.name === "MakeWidget")).toEqual([
      expect.objectContaining({ line: 52, call: true }),
    ]);
    // 成员调用 W.Render 不计，限定段 TWidget 照计。
    expect(f.refs.filter((r) => r.name === "Render")).toEqual([]);
    expect(f.refs.filter((r) => r.name === "TWidget").map((r) => r.line))
      .toContain(59);
  });

  test("导入：uses 裸名/in 路径/点分名跨行，{$I} 包含，注释不算", () => {
    const f = parseFileSymbols("src/main.pas", [
      "unit MainUnit;",
      "interface",
      "uses",
      "  SysUtils,",
      "  HelperUnit in 'helperunit.pas',",
      "  Ns.Other;",
      "{$I defs.inc}",
      "// uses GhostUnit;",
      "implementation",
      "end.",
    ].join("\n"));
    expect(f.imports).toEqual([
      expect.objectContaining({
        specifier: "SysUtils", line: 3, external: true,
        resolvedFile: null,
        names: [{ imported: "SysUtils", local: "SysUtils" }],
      }),
      expect.objectContaining({
        specifier: "helperunit.pas", line: 3, external: false,
        resolvedFile: "src/helperunit.pas",
        names: [{ imported: "HelperUnit", local: "HelperUnit" }],
      }),
      expect.objectContaining({
        specifier: "Ns.Other", line: 3, external: true,
        resolvedFile: null,
        names: [{ imported: "Other", local: "Other" }],
      }),
      expect.objectContaining({
        specifier: "defs.inc", line: 7, external: false,
        resolvedFile: "src/defs.inc", names: [],
      }),
    ]);
  });

  test("program 与嵌套例程、try/case 块平衡", () => {
    const f = parseFileSymbols("src/demo.dpr", [
      "program Demo;", // 1
      "procedure Outer;", // 2
      "  procedure Inner;", // 3
      "  begin", // 4
      "  end;", // 5
      "begin", // 6
      "  Inner;", // 7
      "  try", // 8
      "    Outer2;", // 9
      "  except", // 10
      "    Inner;", // 11
      "  end;", // 12
      "  case 1 of", // 13
      "    1: Inner;", // 14
      "  else", // 15
      "    Inner;", // 16
      "  end;", // 17
      "end;", // 18
      "procedure Outer2; forward;", // 19
      "procedure Outer2;", // 20
      "begin", // 21
      "end;", // 22
      "begin", // 23
      "  Outer;", // 24
      "end.", // 25
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Demo")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("Outer")).toMatchObject({ kind: "function", exported: false });
    expect(byName.get("Inner")).toMatchObject({ kind: "function", exported: false, line: 3 });
    expect(f.defs.filter((d) => d.name === "Outer2")).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "Inner").map((r) => [r.line, r.call]))
      .toEqual([[7, true], [11, true], [14, true], [16, true]]);
    expect(f.refs.filter((r) => r.name === "Outer")).toEqual([
      expect.objectContaining({ line: 24, call: true }),
    ]);
  });

  test("泛型/helper/前向声明/过程类型/别名", () => {
    const f = parseFileSymbols("src/gen.pas", [
      "unit Gen;",
      "interface",
      "type",
      "  TBox<T> = class",
      "  public",
      "    procedure Add(Item: T);",
      "  end;",
      "  TWidgetHelper = class helper for TWidget",
      "    procedure Glow;",
      "  end;",
      "  TForward = class;",
      "  THandler = procedure(Sender: TObject) of object;",
      "  TWidgetList = TList<TWidget>;",
      "implementation",
      "end.",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("TBox")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("Add")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("TWidgetHelper")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("Glow")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("TForward")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("THandler")).toMatchObject({ kind: "type", exported: true });
    expect(byName.get("TWidgetList")).toMatchObject({ kind: "type", exported: true });
    expect(f.defs.map((d) => d.name)).not.toContain("Sender");
  });

  test("多行签名累积、定义行号记签名首行，参数名不算引用", () => {
    const f = parseFileSymbols("src/multi.pas", [
      "unit Multi;", // 1
      "interface", // 2
      "type", // 3
      "  TWidget = class", // 4
      "  public", // 5
      "    procedure Configure(Width: Integer;", // 6
      "      Height: Integer);", // 7
      "  end;", // 8
      "function Compute(Value: Integer;", // 9
      "  Scale: Integer): Integer;", // 10
      "implementation", // 11
      "function Compute(Value: Integer; Scale: Integer): Integer;", // 12
      "begin", // 13
      "  Result := Value * Scale;", // 14
      "end;", // 15
      "end.", // 16
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Configure")).toMatchObject({ kind: "method", line: 6 });
    expect(byName.get("Compute")).toMatchObject({ kind: "function", line: 9, exported: true });
    expect(f.defs.filter((d) => d.name === "Compute")).toHaveLength(1);
  });

  test("大小写不敏感归一、同名方法按类区分只登记首个", () => {
    const f = parseFileSymbols("src/two.pas", [
      "unit Two;", // 1
      "interface", // 2
      "type", // 3
      "  TAlpha = class", // 4
      "  public", // 5
      "    procedure Render;", // 6
      "    procedure Render;", // 7
      "  end;", // 8
      "  TBeta = class", // 9
      "  public", // 10
      "    procedure Render;", // 11
      "  end;", // 12
      "procedure RunAll;", // 13
      "implementation", // 14
      "procedure RunAll;", // 15
      "begin", // 16
      "  runall;", // 17
      "end;", // 18
      "end.", // 19
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "Render").map((d) => d.line))
      .toEqual([6, 11]);
    expect(f.refs.filter((r) => r.name === "RunAll")).toEqual([
      expect.objectContaining({ line: 17, call: true }),
    ]);
  });

  test("注释/字符串不误报", () => {
    const f = parseFileSymbols("src/cmt.pas", [
      "program Cmt;", // 1
      "procedure Ghost;", // 2
      "begin", // 3
      "end;", // 4
      "procedure Real;", // 5
      "begin", // 6
      "  WriteLn('Ghost { not comment } // x');", // 7
      "  WriteLn('it''s Ghost');", // 8
      "  { Ghost; }", // 9
      "  (* Ghost; *)", // 10
      "  // Ghost;", // 11
      "  Real; { trailing }", // 12
      "end;", // 13
      "begin", // 14
      "  Real;", // 15
      "end.", // 16
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "Ghost")).toEqual([]);
    expect(f.refs.filter((r) => r.name === "Real").map((r) => r.line))
      .toEqual([12, 15]);
  });

  test("字段/属性/变量/枚举成员不冒充定义，类型名照计", () => {
    const f = parseFileSymbols("src/data.pas", [
      "unit DataUnit;", // 1
      "interface", // 2
      "type", // 3
      "  TColor = (Red, Green);", // 4
      "  TWidget = class", // 5
      "  private", // 6
      "    FColor: TColor;", // 7
      "  public", // 8
      "    property Color: TColor read FColor;", // 9
      "  end;", // 10
      "var", // 11
      "  GlobalWidget: TWidget;", // 12
      "implementation", // 13
      "end.", // 14
    ].join("\n"));
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("Red");
    expect(names).not.toContain("FColor");
    expect(names).not.toContain("Color");
    expect(names).not.toContain("GlobalWidget");
    expect(f.refs.filter((r) => r.name === "TColor").map((r) => r.line))
      .toEqual([7, 9]);
    expect(f.refs.filter((r) => r.name === "TWidget").map((r) => r.line))
      .toEqual([12]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/widgets.pas", WIDGETS);
    graph.upsertFile("src/helperunit.pas", [
      "unit HelperUnit;",
      "interface",
      "procedure DoWork;",
      "implementation",
      "procedure DoWork;",
      "begin",
      "end;",
      "end.",
    ].join("\n"));
    expect(graph.definitionsOf("DoWork")).toHaveLength(1);
    expect(graph.callersOf("Helper").map((c) => c.file))
      .toContain("src/widgets.pas");
    expect(graph.calleesOf("src/widgets.pas", "Helper"))
      .toEqual(expect.arrayContaining(["ResetAll"]));
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("DoWork")).toHaveLength(1);
  });

  test("拒绝其余扩展名，inspect code 收 .pas/.pp/.dpr", async () => {
    expect(() => parseFileSymbols("a.wasm", "mov ax, bx"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "mov ax, bx"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet 与 Hy");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch436-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "widgets.pas"), WIDGETS);
      writeFileSync(join(dir, "helper.pp"), [
        "unit HelperUnit;",
        "interface",
        "procedure DoWork;",
        "implementation",
        "procedure DoWork;",
        "begin",
        "end;",
        "end.",
      ].join("\n"));
      writeFileSync(join(dir, "demo.dpr"), [
        "program Demo;",
        "begin",
        "end.",
      ].join("\n"));
      expect(await inspectCode(dir, "DoWork")).toContain("DoWork");
      expect(await inspectCode(dir, "Demo")).toContain("Demo");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
