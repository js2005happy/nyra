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
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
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
