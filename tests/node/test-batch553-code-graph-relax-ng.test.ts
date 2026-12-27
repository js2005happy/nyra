// 第 553 批守卫：代码图谱跨语言第一百六十三步
// RELAX NG（.rng，本地假仓库）。
// 覆盖：define type 登记（div/include
// 覆盖/嵌套 grammar 内 define 照登记、
// start 无名不登记）、ref/parentRef
// 引用与 include/externalRef 导入边、
// 内置 datatype 名与结构关键词过滤
// （重定义照计）、element/attribute
// 名/nameClass/param/value/
// documentation/foreign 注解/注释
// 不误报、无 grammar 根或无 ASCII
// define 只登记基名、同名只首个、
// 定义与基名同名只基名、损坏/任意
// 文本/空/CRLF/BOM/截断容忍、纯
// 数字基名与非 ASCII/连字符名不
// 登记、跨文件定义与无定义引用不
// 断链、状态往返、inspect code 收
// .rng、.step 与通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 OASIS RELAX NG 规范示例自拟。
const MAIN = [
  '<?xml version="1.0" encoding="UTF-8"?>', // 1
  '<grammar xmlns="http://relaxng.org/ns/structure/1.0"'
    + ' xmlns:a="http://relaxng.org/ns/annotation/1.0"'
    + ' datatypeLibrary='
    + '"http://www.w3.org/2001/XMLSchema-datatypes"'
    + ' ns="https://example.com/billing">', // 2
  '  <include href="../lib/common.rng"/>', // 3
  '  <start><ref name="Invoice"/></start>', // 4
  '  <define name="Invoice"><element name="invoice">'
    + "<group><ref name=\"Customer\"/>"
    + '<zeroOrMore><ref name="LineItem"/></zeroOrMore>'
    + '<optional><externalRef href="receipt.rng"/>'
    + "</optional></group></element></define>", // 5
  '  <define name="Customer">'
    + '<element name="customer">'
    + '<attribute name="id"><data type="ID"/></attribute>'
    + '<element name="name"><data type="string">'
    + '<param name="maxLength">80</param></data>'
    + "</element></element></define>", // 6
  '  <define name="LineItem" combine="choice">'
    + '<element name="line">'
    + '<attribute name="sku"><text/></attribute>'
    + '<element name="amount"><ref name="Money"/>'
    + "</element></element></define>", // 7
  '  <define name="Money"><data type="decimal">'
    + '<param name="totalDigits">12</param>'
    + "</data></define>", // 8
  '  <div><define name="Meta">'
    + '<attribute name="created">'
    + '<data type="dateTime"/></attribute>'
    + "</define></div>", // 9
  "</grammar>", // 10
].join("\n");

const SINGLE = '<grammar xmlns='
  + '"http://relaxng.org/ns/structure/1.0">'
  + '<start><ref name="Single"/></start>'
  + '<define name="Single">'
  + '<element name="single"><text/></element>'
  + "</define></grammar>";

describe("batch553 code graph RELAX NG", () => {
  test("define 登记、ref 引用与 include/externalRef 导入边", () => {
    const f = parseFileSymbols("src/billing.rng", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["billing", "function", 1, true],
        ["Invoice", "type", 5, true],
        ["Customer", "type", 6, true],
        ["LineItem", "type", 7, true],
        ["Money", "type", 8, true],
        ["Meta", "type", 9, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["Invoice", 4, false, "billing"],
        ["Customer", 5, false, "billing"],
        ["LineItem", 5, false, "billing"],
        ["Money", 7, false, "billing"],
      ]);
    expect(f.imports.map((i) => [
      i.line, i.specifier, i.resolvedFile, i.external,
      i.names, i.reexport,
    ])).toEqual([
      [3, "../lib/common.rng", null, true,
        [{ imported: "common", local: "common" }], false],
      [5, "receipt.rng", null, true,
        [{ imported: "receipt", local: "receipt" }], false],
    ]);
  });

  test("元素/属性名/nameClass/param/value/注解/注释不误报", () => {
    const f = parseFileSymbols("src/quiet.rng", [
      '<grammar xmlns="http://relaxng.org/ns/structure/1.0"'
        + ' xmlns:a="http://relaxng.org/ns/annotation/1.0"'
        + ' xmlns:x="https://example.com/notes">',
      "  <a:documentation>GhostDocText"
        + '<define name="GhostDoc"><ref name="GhostRef"/>'
        + "</define></a:documentation>",
      "  <x:note>"
        + '<define name="GhostForeign"><text/></define>'
        + "</x:note>",
      '  <!-- <define name="GhostComment">'
        + '<ref name="GhostCommentRef"/></define> -->',
      '  <start><ref name="Real"/></start>',
      '  <define name="Real"><element name="root">'
        + "<choice>"
        + "<element><name>ghostName</name><text/></element>"
        + "<element><anyName><except>"
        + "<name>ghostExcept</name></except></anyName>"
        + "<empty/></element>"
        + '<attribute name="kind"><choice>'
        + "<value>GhostValue</value>"
        + '<value type="token">GhostToken</value>'
        + "</choice></attribute>"
        + '<data type="string">'
        + '<param name="GhostParam">3</param></data>'
        + '<ref name="RealChild"/>'
        + "</choice></element></define>",
      "</grammar>",
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["quiet", "function"],
        ["Real", "type"],
      ]);
    expect(f.refs.map((r) => r.name))
      .toEqual(["Real", "RealChild"]);
    expect(f.imports).toEqual([]);
  });

  test("无定义只基名、同名/基名/非 ASCII 名口径", () => {
    const onlyRef = parseFileSymbols("src/only.rng",
      '<grammar xmlns="http://relaxng.org/ns/structure/1.0">'
      + '<include href="x.rng"/>'
      + '<start><ref name="Thing"/></start></grammar>');
    expect(onlyRef.defs.map((d) => d.name)).toEqual(["only"]);
    expect(onlyRef.refs).toEqual([]);
    expect(onlyRef.imports).toEqual([]);
    const noGrammar = parseFileSymbols("src/fake.rng",
      '<element name="root"><ref name="Thing"/></element>'
      + '<define name="Ghost"><text/></define>');
    expect(noGrammar.defs.map((d) => d.name)).toEqual(["fake"]);
    expect(noGrammar.refs).toEqual([]);
    expect(noGrammar.imports).toEqual([]);
    const startOnly = parseFileSymbols("src/local.rng",
      '<grammar xmlns="http://relaxng.org/ns/structure/1.0">'
      + '<start><element name="root"><text/></element>'
      + "</start></grammar>");
    expect(startOnly.defs.map((d) => d.name))
      .toEqual(["local"]);
    expect(startOnly.refs).toEqual([]);
    const dup = parseFileSymbols("src/dup.rng", [
      '<grammar xmlns="http://relaxng.org/ns/structure/1.0">',
      '  <start><ref name="Thing"/></start>',
      '  <define name="Thing"><text/></define>',
      '  <define name="Thing" combine="choice">'
        + "<empty/></define>",
      '  <define name="Other"><ref name="Thing"/></define>',
      "</grammar>",
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["Thing", "type", 3],
        ["Other", "type", 5],
      ]);
    expect(dup.refs.map((r) => r.name))
      .toEqual(["Thing", "Thing"]);
    const sameBase = parseFileSymbols("src/Model.rng",
      '<grammar xmlns="http://relaxng.org/ns/structure/1.0">'
      + '<start><ref name="Other"/></start>'
      + '<define name="Model"><text/></define>'
      + '<define name="Other"><ref name="Model"/></define>'
      + "</grammar>");
    expect(sameBase.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["Model", "function", 1],
        ["Other", "type", 1],
      ]);
    expect(sameBase.refs.map((r) => r.name))
      .toEqual(["Other", "Model"]);
    const unicode = parseFileSymbols("src/u.rng",
      '<grammar xmlns="http://relaxng.org/ns/structure/1.0">'
      + '<start><ref name="Plain"/></start>'
      + '<define name="my-thing"><text/></define>'
      + '<define name="Modèle"><text/></define>'
      + '<define name="Plain"><group>'
      + '<ref name="my-thing"/><ref name="Modèle"/>'
      + "</group></define></grammar>");
    expect(unicode.defs.map((d) => d.name))
      .toEqual(["u", "Plain"]);
    expect(unicode.refs.map((r) => r.name))
      .toEqual(["Plain"]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写扩展名与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.rng",
      "not a relax ng schema\nhello world <<");
    expect(garbage.defs.map((d) => d.name)).toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const partial = parseFileSymbols("src/partial.rng", [
      '<grammar xmlns="http://relaxng.org/ns/structure/1.0">',
      '  <start><ref name="Partial"/></start>',
      '  <define name="Partial"><element name="p">'
        + '<ref name="Receipt"/></element></define>',
      '  <define name="Lost"',
    ].join("\n"));
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "Partial"]);
    expect(partial.refs.map((r) => [r.name, r.line]))
      .toEqual([["Partial", 2], ["Receipt", 3]]);
    const empty = parseFileSymbols("src/empty.rng", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.rng",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1], ["Invoice", 5], ["Customer", 6],
      ["LineItem", 7], ["Money", 8], ["Meta", 9],
    ]);
    expect(crlf.refs).toHaveLength(4);
    expect(crlf.imports).toHaveLength(2);
    const bom = parseFileSymbols("src/bom.rng",
      "\uFEFF" + SINGLE.replace(/Single/g, "Bom"));
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "Bom"]);
    const numeric = parseFileSymbols("src/123.rng", MAIN);
    expect(numeric.defs.map((d) => d.name)).not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("Invoice");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.RNG", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.rng", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.rng",
      '<grammar xmlns="http://relaxng.org/ns/structure/1.0">'
      + '<include href="../lib/other.rng"/>'
      + '<start><ref name="Main"/></start>'
      + '<define name="Main"><element name="main">'
      + '<group><ref name="Shared"/>'
      + '<ref name="Undef"/></group>'
      + "</element></define></grammar>");
    graph.upsertFile("lib/other.rng",
      '<grammar xmlns="http://relaxng.org/ns/structure/1.0">'
      + '<start><ref name="Holder"/></start>'
      + '<define name="Shared"><text/></define>'
      + '<define name="Holder"><element name="holder">'
      + '<ref name="Shared"/></element></define>'
      + "</grammar>");
    graph.upsertFile("lib/m1.rng",
      '<grammar xmlns="http://relaxng.org/ns/structure/1.0">'
      + '<start><ref name="M1Thing"/></start>'
      + '<define name="M1Thing"><text/></define>'
      + "</grammar>");
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("Shared")
      .map((d) => d.file)).toEqual(["lib/other.rng"]);
    expect([...new Set(graph.referencesOf("Shared")
      .map((r) => r.file))]).toEqual([
        "lib/other.rng", "src/main.rng",
      ]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.rng"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("Undef")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("Undef")
      .map((r) => r.file))]).toEqual(["src/main.rng"]);
    expect(graph.importsOf("src/main.rng")
      .map((i) => [i.specifier, i.resolvedFile, i.external]))
      .toEqual([["../lib/other.rng", null, true]]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Shared")).toHaveLength(1);
    expect(restored.referencesOf("Undef")).toHaveLength(1);
  });

  test("特殊形：include 覆盖、嵌套 grammar parentRef、内置重定义与结构关键词过滤", () => {
    const f = parseFileSymbols("src/shapes.rng", [
      '<grammar xmlns="http://relaxng.org/ns/structure/1.0"'
        + ' datatypeLibrary='
        + '"http://www.w3.org/2001/XMLSchema-datatypes">', // 1
      '  <include href="base.rng">'
        + '<start><ref name="Overridden"/></start>'
        + '<define name="Overridden"><ref name="Alpha"/>'
        + "</define></include>", // 2
      '  <define name="string">'
        + '<element name="s"><text/></element></define>', // 3
      '  <define name="Holder"><element name="holder">'
        + "<group>"
        + '<ref name="string"/><ref name="element"/>'
        + '<ref name="token"/>'
        + '<data type="dateTime"/>'
        + "<grammar>"
        + '<start><ref name="Inner"/></start>'
        + '<define name="Inner"><element name="inner">'
        + '<parentRef name="Holder"/>'
        + "</element></define></grammar>"
        + "</group></element></define>", // 4
      '  <define name="Alpha"><text/></define>', // 5
      '  <include href="base.rng"/>', // 6
      "</grammar>", // 7
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["shapes", "function"],
        ["Overridden", "type"],
        ["string", "type"],
        ["Holder", "type"],
        ["Inner", "type"],
        ["Alpha", "type"],
      ]);
    expect(f.refs.map((r) => [r.name, r.line])).toEqual([
      ["Overridden", 2],
      ["Alpha", 2],
      ["string", 4],
      ["Inner", 4],
      ["Holder", 4],
    ]);
    expect(f.imports.map((i) => [
      i.specifier, i.resolvedFile, i.external, i.names,
    ])).toEqual([
      ["base.rng", null, true,
        [{ imported: "base", local: "base" }]],
    ]);
  });

  test("旧式形：rng 前缀与 0.9 命名空间、nameClass 与组合模式、无命名空间声明照收", () => {
    const f = parseFileSymbols("src/old.rng", [
      '<rng:grammar'
        + ' xmlns:rng="http://relaxng.org/ns/structure/0.9">',
      '  <rng:start><rng:ref name="Legacy"/></rng:start>',
      '  <rng:define name="Legacy"><rng:element>'
        + "<rng:choice><rng:name>legacy</rng:name>"
        + '<rng:nsName ns="https://example.com/old">'
        + "<rng:except><rng:name>ghost</rng:name>"
        + "</rng:except></rng:nsName></rng:choice>"
        + "<rng:mixed><rng:interleave>"
        + '<rng:ref name="Part"/>'
        + "<rng:list><rng:oneOrMore>"
        + '<rng:data type="token"/>'
        + "</rng:oneOrMore></rng:list>"
        + "<rng:optional><rng:empty/></rng:optional>"
        + "</rng:interleave></rng:mixed>"
        + "</rng:element></rng:define>",
      '  <rng:define name="Part"><rng:attribute>'
        + "<rng:anyName/><rng:text/>"
        + "</rng:attribute></rng:define>",
      "</rng:grammar>",
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["old", "function"],
        ["Legacy", "type"],
        ["Part", "type"],
      ]);
    expect(f.refs.map((r) => r.name))
      .toEqual(["Legacy", "Part"]);
    const plain = parseFileSymbols("src/plain.rng",
      "<grammar><start><ref name=\"Plain\"/></start>"
      + '<define name="Plain">'
      + '<element name="p"><notAllowed/></element>'
      + "</define></grammar>");
    expect(plain.defs.map((d) => d.name))
      .toEqual(["plain", "Plain"]);
    expect(plain.refs.map((r) => r.name)).toEqual(["Plain"]);
  });

  test("拒绝 .tm21 与 .txt，文案含 RELAX NG，inspect code 收 .rng", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch553-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "billing.rng"), MAIN);
      writeFileSync(join(dir, "src", "single.rng"), SINGLE);
      expect(await inspectCode(dir, "billing")).toContain("billing");
      expect(await inspectCode(dir, "single")).toContain("single");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
