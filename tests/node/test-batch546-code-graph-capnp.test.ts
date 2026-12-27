// 第 546 批守卫：代码图谱跨语言第一百五十六步
// Cap'n Proto（.capnp，本地假仓库）。
// 覆盖：struct/interface class、enum/
// 枚举值 const、方法 function、const、
// annotation/using 别名 type 登记、字段/
// 参数/结果/extends/泛型实参/using 目标/
// annotation 使用/默认值引用、泛型参数
// 遮蔽、内建类型未定义不计、import
// 导入边、注释/字符串/字段名/union/group
// 名/annotation 目标不误报、无定义只登记
// 基名（引用与导入边丢弃）、同名同 kind
// 只首个、跨 kind 并存、定义与基名同名
// 只基名、损坏/任意文本/空/CRLF/BOM
// 容忍、纯数字基名与非 ASCII 名不登记、
// 跨文件定义与无定义引用不断链、状态
// 往返、inspect code 收 .capnp、.sch 与
// 通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 capnproto.org 官方 Schema
// Language 文档示例自拟。
const MAIN = [
  "@0xdbb9ad1f14bf0b36;", // 1
  'using Cxx = import "/capnp/c++.capnp";', // 2
  '$Cxx.namespace("acme::billing");', // 3
  'using Money = import "acme/common/money.capnp".Money;', // 4
  'using import "acme/common/ids.capnp".InvoiceId;', // 5
  "annotation tag(struct, field) :Text;", // 6
  "const maxItems :UInt32 = 100;", // 7
  "const defaultStatus :Status = paid;", // 8
  "enum Status { unknown @0; paid @1; refunded @2; }", // 9
  "struct Map(Key, Value) { entries @0 :List(Entry); struct Entry { key @0 :Key; value @1 :Value; } }", // 10
  'struct Invoice $tag("invoice") {', // 11
  "  id @0 :InvoiceId;", // 12
  "  total @1 :Money;", // 13
  "  buyer @2 :Customer;", // 14
  "  items @3 :List(LineItem);", // 15
  "  byCurrency @4 :Map(Text, Money);", // 16
  "  status @5 :Status = paid;", // 17
  "  payment :union { card @6 :CardPayment; token @7 :Text; }", // 18
  "  address :group { city @8 :Text; geo @9 :GeoPoint; }", // 19
  "  union { unset @10 :Void; note @11 :Text; }", // 20
  "}", // 21
  "interface Billing extends(BaseBilling) {", // 22
  "  get @0 (id :InvoiceId) -> (invoice :Invoice);", // 23
  "  notify @1 (invoice :Invoice) -> ();", // 24
  "  fetch @2 [T] (key :Text) -> (value :Assignable(T));", // 25
  "}", // 26
].join("\n");

const SINGLE = [
  "@0xdbb9ad1f14bf0b36;",
  "struct Single { id @0 :Text; }",
].join("\n");

describe("batch546 code graph Cap'n Proto", () => {
  test("struct/interface/enum/方法/const/annotation/using 登记，类型引用与导入边", () => {
    const f = parseFileSymbols("src/invoice.capnp", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["invoice", "function", 1, true],
        ["Cxx", "type", 2, true],
        ["Money", "type", 4, true],
        ["InvoiceId", "type", 5, true],
        ["tag", "type", 6, true],
        ["maxItems", "const", 7, true],
        ["defaultStatus", "const", 8, true],
        ["Status", "enum", 9, true],
        ["unknown", "const", 9, true],
        ["paid", "const", 9, true],
        ["refunded", "const", 9, true],
        ["Map", "class", 10, true],
        ["Entry", "class", 10, true],
        ["Invoice", "class", 11, true],
        ["Billing", "class", 22, true],
        ["get", "function", 23, true],
        ["notify", "function", 24, true],
        ["fetch", "function", 25, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["namespace", 3, false, "invoice"],
        ["Money", 4, false, "invoice"],
        ["InvoiceId", 5, false, "invoice"],
        ["Status", 8, false, "invoice"],
        ["paid", 8, false, "invoice"],
        ["Entry", 10, false, "invoice"],
        ["tag", 11, false, "invoice"],
        ["InvoiceId", 12, false, "invoice"],
        ["Money", 13, false, "invoice"],
        ["Customer", 14, false, "invoice"],
        ["LineItem", 15, false, "invoice"],
        ["Map", 16, false, "invoice"],
        ["Money", 16, false, "invoice"],
        ["Status", 17, false, "invoice"],
        ["paid", 17, false, "invoice"],
        ["CardPayment", 18, false, "invoice"],
        ["GeoPoint", 19, false, "invoice"],
        ["BaseBilling", 22, false, "invoice"],
        ["InvoiceId", 23, false, "invoice"],
        ["Invoice", 23, false, "invoice"],
        ["Invoice", 24, false, "invoice"],
        ["Assignable", 25, false, "invoice"],
      ]);
    expect(f.imports.map((i) => [
      i.line, i.specifier, i.resolvedFile, i.external,
      i.names, i.reexport,
    ])).toEqual([
      [2, "/capnp/c++.capnp", null, true,
        [{ imported: "c++", local: "c++" }], false],
      [4, "acme/common/money.capnp", null, true,
        [{ imported: "money", local: "money" }], false],
      [5, "acme/common/ids.capnp", null, true,
        [{ imported: "ids", local: "ids" }], false],
    ]);
  });

  test("注释/字符串/字段名/union/group 名/annotation 目标不误报，聚合值字段名不计", () => {
    const f = parseFileSymbols("src/quiet.capnp", [
      "# struct Ghost { x @0 :GhostField; }", // 1
      'struct Quiet $tag("GhostTag") {', // 2
      '  name @0 :Text = "GhostDefault" $tag("GhostUri");', // 3
      "  count @1 :UInt32 = 2;", // 4
      "  amounts @2 :List(Money);", // 5
      '  payload @3 :Data = 0x"a1 40";', // 6
      "  flags @4 :List(Bool) = [true, false];", // 7
      '  person @5 :Person = (name = "Bob", friend = .defaultFriend);', // 8
      "  status @6 :Status = paid;", // 9
      "}", // 10
      "annotation tag(struct, field) :Text;", // 11
      'const labels :List(Text) = ["ghost", "x"];', // 12
      'const secret :Data = 0x"9f98";', // 13
      'enum Kind { kindUnknown @0 $tag("x"); kindAlias @1; }', // 14
      "using MoneyList = List(Money);", // 15
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["quiet", "function"],
        ["Quiet", "class"],
        ["tag", "type"],
        ["labels", "const"],
        ["secret", "const"],
        ["Kind", "enum"],
        ["kindUnknown", "const"],
        ["kindAlias", "const"],
        ["MoneyList", "type"],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["tag", 2],
        ["tag", 3],
        ["Money", 5],
        ["Person", 8],
        ["defaultFriend", 8],
        ["Status", 9],
        ["paid", 9],
        ["tag", 14],
        ["Money", 15],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("无定义只登记基名，同名同 kind 只首个、跨 kind 并存，与基名同名口径", () => {
    const bare = parseFileSymbols("src/bare.capnp", [
      "@0xdbb9ad1f14bf0b36;",
      '$tag("x");',
    ].join("\n"));
    expect(bare.defs.map((d) => d.name)).toEqual(["bare"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const dup = parseFileSymbols("src/dup.capnp", [
      "struct Thing { id @0 :Text; }", // 1
      "struct Thing { id @0 :Text; }", // 2
      "enum Thing { thingUnknown @0; }", // 3
      "interface Thing { fetch @0 (req :Thing) -> (res :Thing); }", // 4
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["Thing", "class", 1],
        ["Thing", "enum", 3],
        ["thingUnknown", "const", 3],
        ["fetch", "function", 4],
      ]);
    expect(dup.refs.map((r) => r.name))
      .toEqual(["Thing", "Thing"]);
    const sameBase = parseFileSymbols("src/Model.capnp", [
      "struct Model { id @0 :Text; }", // 1
      "struct Other { ref @0 :Model; }", // 2
    ].join("\n"));
    expect(sameBase.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["Model", "function", 1],
        ["Other", "class", 2],
      ]);
    expect(sameBase.refs.map((r) => r.name)).toEqual(["Model"]);
  });

  test("损坏/任意文本/空/CRLF/BOM 容忍，纯数字基名与非 ASCII 名不登记，大写扩展名与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.capnp",
      "not a capnp file\nhello world");
    expect(garbage.defs.map((d) => d.name)).toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const partial = parseFileSymbols("src/partial.capnp", [
      "struct Partial {",
      "  total @0 :Money;",
    ].join("\n"));
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "Partial"]);
    expect(partial.refs.map((r) => r.name)).toEqual(["Money"]);
    const empty = parseFileSymbols("src/empty.capnp", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    const crlf = parseFileSymbols("src/Crlf.capnp",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1], ["Cxx", 2], ["Money", 4],
      ["InvoiceId", 5], ["tag", 6],
      ["maxItems", 7], ["defaultStatus", 8],
      ["Status", 9], ["unknown", 9],
      ["paid", 9], ["refunded", 9],
      ["Map", 10], ["Entry", 10],
      ["Invoice", 11], ["Billing", 22],
      ["get", 23], ["notify", 24],
      ["fetch", 25],
    ]);
    expect(crlf.refs).toHaveLength(22);
    expect(crlf.imports).toHaveLength(3);
    const bom = parseFileSymbols("src/bom.capnp",
      "\uFEFFstruct Bom { total @0 :Money; }");
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "Bom"]);
    expect(bom.refs.map((r) => r.name)).toEqual(["Money"]);
    const numeric = parseFileSymbols("src/123.capnp", MAIN);
    expect(numeric.defs.map((d) => d.name)).not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("Cxx");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.CAPNP", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.capnp", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
    const unicode = parseFileSymbols("src/u.capnp", [
      "struct Modèle { id @0 :Text; }",
      "struct Plain { total @0 :Money; }",
    ].join("\n"));
    expect(unicode.defs.map((d) => d.name))
      .toEqual(["u", "Plain"]);
    expect(unicode.refs.map((r) => r.name)).toEqual(["Money"]);
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.capnp", [
      'using Other = import "lib/other.capnp";',
      "struct Main { shared @0 :Shared; undef @1 :Undef; }",
    ].join("\n"));
    graph.upsertFile("lib/other.capnp", [
      "@0xdbb9ad1f14bf0b36;",
      "struct Shared { id @0 :Text; }",
      "struct Holder { shared @0 :Shared; }",
    ].join("\n"));
    graph.upsertFile("lib/m1.capnp",
      "struct M1Msg { id @0 :Text; }");
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("Shared")
      .map((d) => d.file)).toEqual(["lib/other.capnp"]);
    expect([...new Set(graph.referencesOf("Shared")
      .map((r) => r.file))]).toEqual([
        "lib/other.capnp", "src/main.capnp",
      ]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.capnp"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("Undef")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("Undef")
      .map((r) => r.file))]).toEqual(["src/main.capnp"]);
    expect(graph.importsOf("src/main.capnp")
      .map((i) => [i.specifier, i.resolvedFile, i.reexport]))
      .toEqual([["lib/other.capnp", null, false]]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Shared")).toHaveLength(1);
    expect(restored.referencesOf("Undef")).toHaveLength(1);
  });

  test("特殊形：显式 ID/关键词同形成员/嵌套 const 与 using/泛型嵌套名/内联 import/多继承", () => {
    const f = parseFileSymbols("src/shapes.capnp", [
      'using Cxx = import "/capnp/c++.capnp";', // 1
      "struct Node @0xe130b601260e44b5 {", // 2
      "  using Id = UInt64;", // 3
      "  id @0 :Id;", // 4
      "  union {", // 5
      "    file @6 :Void;", // 6
      "    struct :group { dataWordCount @7 :UInt16; }", // 7
      "    enum :group { type @8 :Kind; }", // 8
      "  }", // 9
      "  const noDiscriminant :UInt16 = 0xffff;", // 10
      "  nested @11 :Map(Text, Person).Entry;", // 11
      '  inline @12 :import "acme/other.capnp".Other;', // 12
      "}", // 13
      "annotation namespace @0xb9c6f99ebf805f2c (file, struct) :Text;", // 14
      "struct Holder { using Foo.Bar; using T = Foo.Baz; bar @0 :Bar; baz @1 :T; }", // 15
      "interface Multi extends(First, Second) { ping @0 () -> (); }", // 16
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["shapes", "function", 1],
        ["Cxx", "type", 1],
        ["Node", "class", 2],
        ["Id", "type", 3],
        ["noDiscriminant", "const", 10],
        ["namespace", "type", 14],
        ["Holder", "class", 15],
        ["Bar", "type", 15],
        ["T", "type", 15],
        ["Multi", "class", 16],
        ["ping", "function", 16],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["Id", 4],
        ["Kind", 8],
        ["Map", 11],
        ["Person", 11],
        ["Entry", 11],
        ["Other", 12],
        ["Bar", 15],
        ["Baz", 15],
        ["Bar", 15],
        ["T", 15],
        ["First", 16],
        ["Second", 16],
      ]);
    expect(f.imports.map((i) => [i.line, i.specifier]))
      .toEqual([
        [1, "/capnp/c++.capnp"],
        [12, "acme/other.capnp"],
      ]);
  });

  test("内建类型未定义不计、重定义照计", () => {
    const f = parseFileSymbols("src/scalars.capnp", [
      "struct Scalars {", // 1
      "  a @0 :Void; b @1 :Bool; c @2 :Int8; d @3 :Int16;", // 2
      "  e @4 :Int32; f @5 :Int64; g @6 :UInt8; h @7 :UInt16;", // 3
      "  i @8 :UInt32; j @9 :UInt64; k @10 :Float32; l @11 :Float64;", // 4
      "  m @12 :Text; n @13 :Data; o @14 :List(List(Text));", // 5
      "  p @15 :AnyPointer; q @16 :AnyStruct; r @17 :AnyList;", // 6
      "  s @18 :Capability;", // 7
      "}", // 8
      "interface ScalarsSvc { ping @0 () -> (result :Bool); }", // 9
    ].join("\n"));
    expect(f.defs.map((d) => d.name))
      .toEqual(["scalars", "Scalars", "ScalarsSvc", "ping"]);
    expect(f.refs).toEqual([]);
    const redefined = parseFileSymbols("src/redef.capnp", [
      "struct Text { value @0 :UInt32; }", // 1
      "struct List { head @0 :Text; }", // 2
      "struct Event { name @0 :Text; names @1 :List(Text); amounts @2 :List(Money); }", // 3
    ].join("\n"));
    expect(redefined.defs.map((d) => d.name))
      .toEqual(["redef", "Text", "List", "Event"]);
    expect(redefined.refs.map((r) => r.name))
      .toEqual(["Text", "Text", "List", "Text", "List", "Money"]);
  });

  test("拒绝 .tm21 与 .txt，文案含 Cap'n Proto，inspect code 收 .capnp", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch546-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "invoice.capnp"), MAIN);
      writeFileSync(join(dir, "src", "single.capnp"), SINGLE);
      expect(await inspectCode(dir, "invoice")).toContain("invoice");
      expect(await inspectCode(dir, "single")).toContain("single");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
