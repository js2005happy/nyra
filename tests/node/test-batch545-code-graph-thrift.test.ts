// 第 545 批守卫：代码图谱跨语言第一百五十五步
// Apache Thrift（.thrift，本地假仓库）。
// 覆盖：struct/union/exception class、
// enum/枚举值 const、service class/函数
// function、typedef type、const 登记、
// 字段/容器/typedef 目标/函数返回与参数
// 与 throws/extends/const 类型与值引用、
// 基础类型与容器未定义不计、include
// 导入边、注释/字符串/namespace/注解/
// cpp_include 不误报、无定义只登记基名
// （引用与导入边丢弃）、同名同 kind 只首个、
// 跨 kind 并存、定义与基名同名只基名、
// 损坏/任意文本/空/CRLF/BOM 容忍、纯数字
// 基名与非 ASCII 名不登记、跨文件定义与
// 无定义引用不断链、状态往返、inspect code
// 收 .thrift、.step 与通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 thrift.apache.org 官方 IDL
// 文档与 tutorial 示例自拟。
const MAIN = [
  'include "acme/common/money.thrift"', // 1
  'include "acme/common/ids.thrift"', // 2
  "namespace py acme.billing", // 3
  "namespace * acme.billing", // 4
  'cpp_include "acme/billing.h"', // 5
  "typedef map<string, Money> MoneyByCurrency", // 6
  "typedef i64 InvoiceId", // 7
  "const i32 MAX_ITEMS = 100", // 8
  "const Status DEFAULT_STATUS = Status.PAID", // 9
  "enum Status { UNKNOWN = 0, PAID = 1, REFUNDED }", // 10
  "struct LineItem { 1: Money price }", // 11
  "struct Invoice {", // 12
  "  1: required InvoiceId id,", // 13
  "  2: money.Money total,", // 14
  "  3: optional Customer buyer,", // 15
  "  4: list<LineItem> items,", // 16
  "  5: MoneyByCurrency by_currency,", // 17
  "  6: Status status = Status.PAID,", // 18
  "  7: set<string> tags,", // 19
  '  8: map<string, list<Money>> grouped (thrift.uri = "x")', // 20
  "}", // 21
  "union Payment { 1: CardPayment card, 2: string token }", // 22
  "exception BillingError { 1: string message, 2: i32 code }", // 23
  "service BaseBilling { Invoice get(1: InvoiceId id) throws (1: BillingError err) }", // 24
  "service Billing extends BaseBilling {", // 25
  "  oneway void notify(1: Invoice invoice),", // 26
  "  list<Invoice> listAll(1: i32 limit) throws (1: BillingError err);", // 27
  "}", // 28
].join("\n");

const SINGLE = [
  "namespace py acme.single",
  "struct Single { 1: string id }",
].join("\n");

describe("batch545 code graph Apache Thrift", () => {
  test("struct/union/exception/enum/service/函数/typedef/const 登记，类型引用与导入边", () => {
    const f = parseFileSymbols("src/invoice.thrift", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["invoice", "function", 1, true],
        ["MoneyByCurrency", "type", 6, true],
        ["InvoiceId", "type", 7, true],
        ["MAX_ITEMS", "const", 8, true],
        ["DEFAULT_STATUS", "const", 9, true],
        ["Status", "enum", 10, true],
        ["UNKNOWN", "const", 10, true],
        ["PAID", "const", 10, true],
        ["REFUNDED", "const", 10, true],
        ["LineItem", "class", 11, true],
        ["Invoice", "class", 12, true],
        ["Payment", "class", 22, true],
        ["BillingError", "class", 23, true],
        ["BaseBilling", "class", 24, true],
        ["get", "function", 24, true],
        ["Billing", "class", 25, true],
        ["notify", "function", 26, true],
        ["listAll", "function", 27, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["Money", 6, false, "invoice"],
        ["Status", 9, false, "invoice"],
        ["PAID", 9, false, "invoice"],
        ["Money", 11, false, "invoice"],
        ["InvoiceId", 13, false, "invoice"],
        ["Money", 14, false, "invoice"],
        ["Customer", 15, false, "invoice"],
        ["LineItem", 16, false, "invoice"],
        ["MoneyByCurrency", 17, false, "invoice"],
        ["Status", 18, false, "invoice"],
        ["PAID", 18, false, "invoice"],
        ["Money", 20, false, "invoice"],
        ["CardPayment", 22, false, "invoice"],
        ["Invoice", 24, false, "invoice"],
        ["InvoiceId", 24, false, "invoice"],
        ["BillingError", 24, false, "invoice"],
        ["BaseBilling", 25, false, "invoice"],
        ["Invoice", 26, false, "invoice"],
        ["Invoice", 27, false, "invoice"],
        ["BillingError", 27, false, "invoice"],
      ]);
    expect(f.imports.map((i) => [
      i.line, i.specifier, i.resolvedFile, i.external,
      i.names, i.reexport,
    ])).toEqual([
      [1, "acme/common/money.thrift", null, true,
        [{ imported: "money", local: "money" }], false],
      [2, "acme/common/ids.thrift", null, true,
        [{ imported: "ids", local: "ids" }], false],
    ]);
  });

  test("注释/字符串/namespace/注解/cpp_include/字段名不误报，容器类型照计", () => {
    const f = parseFileSymbols("src/quiet.thrift", [
      "# struct Ghost { 1: GhostField x }", // 1
      "// enum GhostEnum { GHOST = 0 }", // 2
      "/* service GhostSvc { void ping() } */", // 3
      "namespace java com.example.ghost", // 4
      'cpp_include "ghost.h"', // 5
      "struct Quiet {", // 6
      '  1: required string name = "GhostDefault" (thrift.uri = "GhostUri", other.key = "x"),', // 7
      "  2: optional i32 count = 2,", // 8
      '  3: list<Money> amounts (cpp.template = "std::vector")', // 9
      '} (thrift.uri = "acme/Quiet")', // 10
      'const map<string, string> LABELS = {"ghost": "GhostValue", "other": "x"}', // 11
      "const list<i32> NUMBERS = [1, 2, 3]", // 12
      'enum Kind { KIND_UNKNOWN = 0 (thrift.uri = "x"), KIND_ALIAS }', // 13
      'typedef list cpp_type "std::vector<Money>" <Money> MoneyList', // 14
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["quiet", "function"],
        ["Quiet", "class"],
        ["LABELS", "const"],
        ["NUMBERS", "const"],
        ["Kind", "enum"],
        ["KIND_UNKNOWN", "const"],
        ["KIND_ALIAS", "const"],
        ["MoneyList", "type"],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["Money", 9],
        ["Money", 14],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("无定义只登记基名，同名同 kind 只首个、跨 kind 并存，与基名同名口径", () => {
    const bare = parseFileSymbols("src/bare.thrift", [
      'include "other.thrift"',
      "namespace py acme.bare",
    ].join("\n"));
    expect(bare.defs.map((d) => d.name)).toEqual(["bare"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const dup = parseFileSymbols("src/dup.thrift", [
      "struct Thing { 1: string id }", // 1
      "struct Thing { 1: string id }", // 2
      "enum Thing { THING_UNKNOWN = 0 }", // 3
      "service Thing { Thing fetch(1: Thing req) }", // 4
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["Thing", "class", 1],
        ["Thing", "enum", 3],
        ["THING_UNKNOWN", "const", 3],
        ["fetch", "function", 4],
      ]);
    expect(dup.refs.map((r) => r.name))
      .toEqual(["Thing", "Thing"]);
    const sameBase = parseFileSymbols("src/Model.thrift", [
      "struct Model { 1: string id }", // 1
      "struct Other { 1: Model ref }", // 2
    ].join("\n"));
    expect(sameBase.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["Model", "function", 1],
        ["Other", "class", 2],
      ]);
    expect(sameBase.refs.map((r) => r.name)).toEqual(["Model"]);
  });

  test("损坏/任意文本/空/CRLF/BOM 容忍，纯数字基名与非 ASCII 名不登记，大写扩展名与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.thrift",
      "not a thrift file\nhello world");
    expect(garbage.defs.map((d) => d.name)).toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const partial = parseFileSymbols("src/partial.thrift", [
      "struct Partial {",
      "  1: Money total",
    ].join("\n"));
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "Partial"]);
    expect(partial.refs.map((r) => r.name)).toEqual(["Money"]);
    const empty = parseFileSymbols("src/empty.thrift", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    const crlf = parseFileSymbols("src/Crlf.thrift",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1], ["MoneyByCurrency", 6],
      ["InvoiceId", 7], ["MAX_ITEMS", 8],
      ["DEFAULT_STATUS", 9], ["Status", 10],
      ["UNKNOWN", 10], ["PAID", 10],
      ["REFUNDED", 10], ["LineItem", 11],
      ["Invoice", 12], ["Payment", 22],
      ["BillingError", 23], ["BaseBilling", 24],
      ["get", 24], ["Billing", 25],
      ["notify", 26], ["listAll", 27],
    ]);
    expect(crlf.refs).toHaveLength(20);
    expect(crlf.imports).toHaveLength(2);
    const bom = parseFileSymbols("src/bom.thrift",
      "\uFEFFstruct Bom { 1: Money total }");
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "Bom"]);
    expect(bom.refs.map((r) => r.name)).toEqual(["Money"]);
    const numeric = parseFileSymbols("src/123.thrift", MAIN);
    expect(numeric.defs.map((d) => d.name)).not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("MoneyByCurrency");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.THRIFT", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.thrift", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
    const unicode = parseFileSymbols("src/u.thrift", [
      "struct Modèle { 1: string id }",
      "struct Plain { 1: Money total }",
    ].join("\n"));
    expect(unicode.defs.map((d) => d.name))
      .toEqual(["u", "Plain"]);
    expect(unicode.refs.map((r) => r.name)).toEqual(["Money"]);
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.thrift", [
      'include "lib/other.thrift"',
      "struct Main { 1: Shared shared, 2: Undef undef }",
    ].join("\n"));
    graph.upsertFile("lib/other.thrift", [
      "namespace py acme.other",
      "struct Shared { 1: string id }",
      "struct Holder { 1: Shared shared }",
    ].join("\n"));
    graph.upsertFile("lib/m1.thrift",
      "struct M1Msg { 1: string id }");
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("Shared")
      .map((d) => d.file)).toEqual(["lib/other.thrift"]);
    expect([...new Set(graph.referencesOf("Shared")
      .map((r) => r.file))]).toEqual([
        "lib/other.thrift", "src/main.thrift",
      ]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.thrift"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("Undef")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("Undef")
      .map((r) => r.file))]).toEqual(["src/main.thrift"]);
    expect(graph.importsOf("src/main.thrift")
      .map((i) => [i.specifier, i.resolvedFile, i.reexport]))
      .toEqual([["lib/other.thrift", null, false]]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Shared")).toHaveLength(1);
    expect(restored.referencesOf("Undef")).toHaveLength(1);
  });

  test("旧式形：senum/xsd_all/xsd_attrs/php_namespace/smalltalk.category 照计", () => {
    const f = parseFileSymbols("src/legacy.thrift", [
      'php_namespace "acme.billing"', // 1
      "namespace smalltalk.category Thrift.Tutorial", // 2
      'senum Color { "red", "green" }', // 3
      "struct Legacy xsd_all {", // 4
      "  string name xsd_optional,", // 5
      "  Money total xsd_attrs { 1: string currency }", // 6
      "}", // 7
      "typedef Money Amount", // 8
      "const Amount DEFAULT_AMOUNT = FALLBACK_AMOUNT", // 9
      "enum Sign { NEGATIVE; ZERO; }", // 10
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["legacy", "function", 1],
        ["Color", "enum", 3],
        ["Legacy", "class", 4],
        ["Amount", "type", 8],
        ["DEFAULT_AMOUNT", "const", 9],
        ["Sign", "enum", 10],
        ["NEGATIVE", "const", 10],
        ["ZERO", "const", 10],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["Money", 6],
        ["Money", 8],
        ["Amount", 9],
        ["FALLBACK_AMOUNT", 9],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("基础类型与容器未定义不计、重定义照计", () => {
    const f = parseFileSymbols("src/scalars.thrift", [
      "struct Scalars {", // 1
      "  1: bool a, 2: byte b, 3: i8 c, 4: i16 d, 5: i32 e,", // 2
      "  6: i64 f, 7: double g, 8: string h, 9: binary i, 10: uuid j,", // 3
      "  11: list<i32> k, 12: set<string> l, 13: map<string, i64> m", // 4
      "}", // 5
      "service ScalarsSvc { void ping() }", // 6
    ].join("\n"));
    expect(f.defs.map((d) => d.name))
      .toEqual(["scalars", "Scalars", "ScalarsSvc", "ping"]);
    expect(f.refs).toEqual([]);
    const redefined = parseFileSymbols("src/redef.thrift", [
      "struct string { 1: i32 x }", // 1
      "struct list { 1: i32 x }", // 2
      "struct Event { 1: string name, 2: list<string> names, 3: list<Money> amounts }", // 3
    ].join("\n"));
    expect(redefined.defs.map((d) => d.name))
      .toEqual(["redef", "string", "list", "Event"]);
    expect(redefined.refs.map((r) => r.name))
      .toEqual(["string", "list", "string", "list", "Money"]);
  });

  test("拒绝 .tm21 与 .txt，文案含 Apache Thrift，inspect code 收 .thrift", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch545-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "invoice.thrift"), MAIN);
      writeFileSync(join(dir, "src", "single.thrift"), SINGLE);
      expect(await inspectCode(dir, "invoice")).toContain("invoice");
      expect(await inspectCode(dir, "single")).toContain("single");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
