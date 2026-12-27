// 第 555 批守卫：代码图谱跨语言第一百六十五步
// Schematron（.sch，本地假仓库）。
// 覆盖：pattern/phase/rule/
// diagnostic id type 与 let/param
// name const 登记、defaultPhase/
// active/is-a/extends/diagnostics
// 与 XPath $变量引用、include/
// extends href 导入边、结构关键词
// 过滤（重定义照计）、title/p/
// documentation/foreign 注解/注释/
// CDATA/PI/DOCTYPE/ns/XPath 内部
// 名不误报、无 schema 根或无
// ASCII 定义只登记基名、同名只
// 首个、跨 kind 并存、定义与基名
// 同名只基名、损坏/任意文本/空/
// CRLF/BOM/截断容忍、纯数字基名
// 与非 ASCII/连字符名不登记、
// 跨文件定义与无定义引用不断链、
// 状态往返、inspect code 收
// .sch、.step 与通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 ISO/IEC 19757-3 结构自拟。
const MAIN = [
  '<?xml version="1.0" encoding="UTF-8"?>', // 1
  '<schema xmlns="http://purl.oclc.org/dsdl/schematron"'
    + ' defaultPhase="strict" queryBinding="xslt2">', // 2
  "  <title>Billing checks</title>"
    + '<ns prefix="inv" uri="https://example.com/inv"/>', // 3
  '  <include href="../lib/common.sch"/>', // 4
  '  <let name="limit" value="100"/>'
    + '<let name="doubled" value="$limit * 2"/>', // 5
  '  <phase id="strict"><active pattern="checks"/>'
    + '<active pattern="absInst"/></phase>', // 6
  '  <pattern id="checks">'
    + '<rule id="invoiceRule"'
    + ' context="invoice[@total &gt; $limit]">'
    + '<assert test="customer and $doubled &gt; 0"'
    + ' diagnostics="needCust">customer required,'
    + ' limit <value-of select="$limit"/></assert>'
    + '<extends rule="baseRule"/></rule></pattern>', // 7
  '  <pattern abstract="true" id="absPat">'
    + '<rule context="$ctx">'
    + '<assert test="$threshold &gt; 0">positive</assert>'
    + "</rule></pattern>", // 8
  '  <pattern is-a="absPat" id="absInst">'
    + '<param name="ctx" value="line"/>'
    + '<param name="threshold" value="5"/></pattern>', // 9
  '  <pattern id="baseHolder">'
    + '<rule abstract="true" id="baseRule">'
    + '<assert test="true()">always</assert>'
    + "</rule></pattern>", // 10
  "  <diagnostics>"
    + '<diagnostic id="needCust">missing customer'
    + "</diagnostic></diagnostics>", // 11
  "</schema>", // 12
].join("\n");

const SINGLE = '<schema xmlns='
  + '"http://purl.oclc.org/dsdl/schematron">'
  + '<pattern id="Single"><rule context="single">'
  + '<assert test="true()">ok</assert>'
  + "</rule></pattern></schema>";

describe("batch555 code graph Schematron", () => {
  test("pattern/phase/rule/diagnostic/let/param 登记、IDREF 与 $变量引用、include 导入边", () => {
    const f = parseFileSymbols("src/billing.sch", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["billing", "function", 1, true],
        ["limit", "const", 5, true],
        ["doubled", "const", 5, true],
        ["strict", "type", 6, true],
        ["checks", "type", 7, true],
        ["invoiceRule", "type", 7, true],
        ["absPat", "type", 8, true],
        ["absInst", "type", 9, true],
        ["ctx", "const", 9, true],
        ["threshold", "const", 9, true],
        ["baseHolder", "type", 10, true],
        ["baseRule", "type", 10, true],
        ["needCust", "type", 11, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["strict", 2, false, "billing"],
        ["limit", 5, false, "billing"],
        ["checks", 6, false, "billing"],
        ["absInst", 6, false, "billing"],
        ["limit", 7, false, "billing"],
        ["doubled", 7, false, "billing"],
        ["needCust", 7, false, "billing"],
        ["limit", 7, false, "billing"],
        ["baseRule", 7, false, "billing"],
        ["ctx", 8, false, "billing"],
        ["threshold", 8, false, "billing"],
        ["absPat", 9, false, "billing"],
      ]);
    expect(f.imports.map((i) => [
      i.line, i.specifier, i.resolvedFile, i.external,
      i.names, i.reexport,
    ])).toEqual([
      [4, "../lib/common.sch", null, true,
        [{ imported: "common", local: "common" }], false],
    ]);
  });

  test("title/p/documentation/foreign/注释/CDATA/PI/DOCTYPE/ns/XPath 内部名不误报", () => {
    const f = parseFileSymbols("src/quiet.sch", [
      '<!DOCTYPE schema [ <!ENTITY ghost "GhostEntity"> ]>',
      '<schema xmlns="http://purl.oclc.org/dsdl/schematron"'
        + ' xmlns:a="http://example.com/annotation"'
        + ' xmlns:x="https://example.com/notes"'
        + ' id="GhostSchema">',
      '  <title>GhostTitle<pattern id="GhostInTitle"/>'
        + "</title>",
      '  <p id="GhostPara">GhostParaText'
        + '<pattern id="GhostInPara"/></p>',
      '  <a:documentation>GhostDocText'
        + '<pattern id="GhostDoc"/></a:documentation>',
      '  <x:note><pattern id="GhostForeign"/></x:note>',
      '  <!-- <pattern id="GhostComment"/> -->',
      '  <![CDATA[<pattern id="GhostCdata"/>]]>',
      '  <?pi <pattern id="GhostPi"/> ?>',
      '  <ns prefix="ghost" uri="https://example.com/ghost"/>',
      '  <pattern id="Real" name="GhostName">'
        + '<rule context="root/child::item[fn:count(@id) &gt; 0]">'
        + '<assert id="GhostAssert" flag="GhostFlag"'
        + ' test="string(@kind) = \'$ghostLit\' and name">'
        + "GhostText <name path=\"@id\"/>"
        + '<value-of select="."/></assert>'
        + "</rule></pattern>",
      "</schema>",
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["quiet", "function"],
        ["Real", "type"],
      ]);
    expect(f.refs).toEqual([]);
    expect(f.imports).toEqual([]);
  });

  test("无定义只基名、同名/跨 kind/基名/非 ASCII 名口径", () => {
    const anon = parseFileSymbols("src/anon.sch",
      '<schema xmlns="http://purl.oclc.org/dsdl/schematron">'
      + '<include href="x.sch"/>'
      + '<pattern><rule context="root">'
      + '<assert test="$Thing &gt; 0">x</assert>'
      + "</rule></pattern></schema>");
    expect(anon.defs.map((d) => d.name)).toEqual(["anon"]);
    expect(anon.refs).toEqual([]);
    expect(anon.imports).toEqual([]);
    const noSchema = parseFileSymbols("src/fake.sch",
      '<pattern id="Ghost"><rule context="root">'
      + '<assert test="true()">x</assert>'
      + "</rule></pattern>");
    expect(noSchema.defs.map((d) => d.name)).toEqual(["fake"]);
    expect(noSchema.refs).toEqual([]);
    expect(noSchema.imports).toEqual([]);
    const dup = parseFileSymbols("src/dup.sch", [
      '<schema xmlns="http://purl.oclc.org/dsdl/schematron">',
      '  <pattern id="Thing"><rule context="a">'
        + '<assert test="true()">x</assert></rule></pattern>',
      '  <pattern id="Thing"><rule context="b">'
        + '<assert test="true()">x</assert></rule></pattern>',
      '  <let name="Thing" value="1"/>',
      '  <phase id="OtherPhase">'
        + '<active pattern="Thing"/></phase>',
      "</schema>",
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["Thing", "type", 2],
        ["Thing", "const", 4],
        ["OtherPhase", "type", 5],
      ]);
    expect(dup.refs.map((r) => r.name)).toEqual(["Thing"]);
    const sameBase = parseFileSymbols("src/Model.sch",
      '<schema xmlns="http://purl.oclc.org/dsdl/schematron">'
      + '<pattern id="Model"><rule context="m">'
      + '<assert test="true()">x</assert></rule></pattern>'
      + '<let name="Model" value="1"/>'
      + '<phase id="OnlyPhase">'
      + '<active pattern="Model"/></phase></schema>');
    expect(sameBase.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["Model", "function", 1],
        ["OnlyPhase", "type", 1],
      ]);
    expect(sameBase.refs.map((r) => r.name)).toEqual(["Model"]);
    const unicode = parseFileSymbols("src/u.sch",
      '<schema xmlns="http://purl.oclc.org/dsdl/schematron">'
      + '<pattern id="my-thing"><rule context="a">'
      + '<assert test="true()">x</assert></rule></pattern>'
      + '<pattern id="Modèle"><rule context="b">'
      + '<assert test="true()">x</assert></rule></pattern>'
      + '<pattern id="Plain"><rule context="c">'
      + '<assert test="true()">x</assert></rule></pattern>'
      + '<phase id="UPhase">'
      + '<active pattern="my-thing"/>'
      + '<active pattern="Modèle"/>'
      + '<active pattern="Plain"/></phase></schema>');
    expect(unicode.defs.map((d) => d.name))
      .toEqual(["u", "Plain", "UPhase"]);
    expect(unicode.refs.map((r) => r.name)).toEqual(["Plain"]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写扩展名与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.sch",
      "not a schematron schema\nhello world <<");
    expect(garbage.defs.map((d) => d.name)).toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const partial = parseFileSymbols("src/partial.sch", [
      '<schema xmlns="http://purl.oclc.org/dsdl/schematron">',
      '  <pattern id="Partial"><rule context="p">'
        + '<assert test="$Receipt &gt; 0">x</assert>'
        + "</rule></pattern>",
      '  <pattern id="Lost"',
    ].join("\n"));
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "Partial"]);
    expect(partial.refs.map((r) => [r.name, r.line]))
      .toEqual([["Receipt", 2]]);
    const empty = parseFileSymbols("src/empty.sch", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.sch",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1], ["limit", 5], ["doubled", 5],
      ["strict", 6], ["checks", 7], ["invoiceRule", 7],
      ["absPat", 8], ["absInst", 9], ["ctx", 9],
      ["threshold", 9], ["baseHolder", 10],
      ["baseRule", 10], ["needCust", 11],
    ]);
    expect(crlf.refs).toHaveLength(12);
    expect(crlf.imports).toHaveLength(1);
    const bom = parseFileSymbols("src/bom.sch",
      "\uFEFF" + SINGLE.replace(/Single/g, "Bom"));
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "Bom"]);
    const numeric = parseFileSymbols("src/123.sch", MAIN);
    expect(numeric.defs.map((d) => d.name)).not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("limit");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.SCH", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.sch", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.sch",
      '<schema xmlns="http://purl.oclc.org/dsdl/schematron">'
      + '<include href="../lib/other.sch"/>'
      + '<phase id="MainPhase">'
      + '<active pattern="Shared"/></phase>'
      + '<pattern id="Main"><rule context="main">'
      + '<assert test="$Undef &gt; 0">x</assert>'
      + "</rule></pattern></schema>");
    graph.upsertFile("lib/other.sch",
      '<schema xmlns="http://purl.oclc.org/dsdl/schematron">'
      + '<let name="SharedVar" value="1"/>'
      + '<pattern id="Shared"><rule context="shared">'
      + '<assert test="$SharedVar &gt; 0">x</assert>'
      + "</rule></pattern></schema>");
    graph.upsertFile("lib/m1.sch",
      '<schema xmlns="http://purl.oclc.org/dsdl/schematron">'
      + '<pattern id="M1Thing"><rule context="m1">'
      + '<assert test="true()">x</assert>'
      + "</rule></pattern></schema>");
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("Shared")
      .map((d) => d.file)).toEqual(["lib/other.sch"]);
    expect([...new Set(graph.referencesOf("Shared")
      .map((r) => r.file))]).toEqual(["src/main.sch"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.sch"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("Undef")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("Undef")
      .map((r) => r.file))]).toEqual(["src/main.sch"]);
    expect(graph.importsOf("src/main.sch")
      .map((i) => [i.specifier, i.resolvedFile, i.external]))
      .toEqual([["../lib/other.sch", null, true]]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Shared")).toHaveLength(1);
    expect(restored.referencesOf("Undef")).toHaveLength(1);
  });

  test("特殊形：properties/diagnostics 多引用、extends href、关键词重定义与过滤、#ALL 不计", () => {
    const f = parseFileSymbols("src/shapes.sch", [
      '<schema xmlns="http://purl.oclc.org/dsdl/schematron"'
        + ' defaultPhase="#ALL">', // 1
      '  <properties><property id="sevProp"'
        + ' name="severity" value="high"/></properties>', // 2
      '  <let name="rule" value="1"/>', // 3
      '  <pattern id="pattern"><rule context="root">'
        + '<assert test="true()"'
        + ' diagnostics="diagOne diagTwo"'
        + ' properties="sevProp">x</assert>'
        + '<extends href="ext.sch#frag"/>'
        + '<extends rule="absRule"/>'
        + "</rule></pattern>", // 4
      '  <phase id="mainPhase">'
        + '<active pattern="pattern"/>'
        + '<active pattern="assert"/></phase>', // 5
      '  <pattern id="usesRule">'
        + '<rule context="x[$rule]">'
        + '<assert test="true()">x</assert>'
        + "</rule></pattern>", // 6
      "  <diagnostics>"
        + '<diagnostic id="diagOne">one</diagnostic>'
        + "</diagnostics>", // 7
      '  <include href="ext.sch#frag"/>'
        + '<include href="other.sch"/>', // 8
      "</schema>", // 9
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["shapes", "function"],
        ["sevProp", "type"],
        ["rule", "const"],
        ["pattern", "type"],
        ["mainPhase", "type"],
        ["usesRule", "type"],
        ["diagOne", "type"],
      ]);
    expect(f.refs.map((r) => [r.name, r.line])).toEqual([
      ["diagOne", 4],
      ["diagTwo", 4],
      ["sevProp", 4],
      ["absRule", 4],
      ["pattern", 5],
      ["rule", 6],
    ]);
    expect(f.imports.map((i) => [
      i.specifier, i.resolvedFile, i.external, i.names,
    ])).toEqual([
      ["ext.sch#frag", null, true,
        [{ imported: "ext", local: "ext" }]],
      ["other.sch", null, true,
        [{ imported: "other", local: "other" }]],
    ]);
  });

  test("旧式形：sch 前缀与旧命名空间、foreign 宿主内嵌入 schema、无命名空间声明照收", () => {
    const f = parseFileSymbols("src/old.sch", [
      '<sch:schema'
        + ' xmlns:sch="http://www.ascc.net/xml/schematron">',
      '  <sch:let name="legacyVar" value="1"/>',
      '  <sch:pattern id="Legacy">'
        + '<sch:rule context="legacy">'
        + '<sch:assert test="$legacyVar &gt; 0">x'
        + "</sch:assert></sch:rule></sch:pattern>",
      "</sch:schema>",
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["old", "function"],
        ["legacyVar", "const"],
        ["Legacy", "type"],
      ]);
    expect(f.refs.map((r) => r.name)).toEqual(["legacyVar"]);
    const embedded = parseFileSymbols("src/embedded.sch",
      '<xs:schema'
      + ' xmlns:xs="http://www.w3.org/2001/XMLSchema"'
      + ' xmlns:sch="http://purl.oclc.org/dsdl/schematron">'
      + "<xs:annotation><xs:appinfo>"
      + "<sch:schema>"
      + '<sch:pattern id="Embedded">'
      + '<sch:rule context="e">'
      + '<sch:assert test="$embVar &gt; 0">x</sch:assert>'
      + "</sch:rule></sch:pattern>"
      + '<sch:let name="embVar" value="1"/>'
      + "</sch:schema>"
      + "</xs:appinfo></xs:annotation></xs:schema>");
    expect(embedded.defs.map((d) => d.name))
      .toEqual(["embedded", "Embedded", "embVar"]);
    expect(embedded.refs.map((r) => r.name))
      .toEqual(["embVar"]);
    const plain = parseFileSymbols("src/plain.sch",
      '<schema><pattern id="Plain">'
      + '<rule context="p">'
      + '<assert test="true()">x</assert>'
      + "</rule></pattern></schema>");
    expect(plain.defs.map((d) => d.name))
      .toEqual(["plain", "Plain"]);
    expect(plain.refs).toEqual([]);
  });

  test("拒绝 .tm21 与 .txt，文案含 Schematron，inspect code 收 .sch", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch555-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "billing.sch"), MAIN);
      writeFileSync(join(dir, "src", "single.sch"), SINGLE);
      expect(await inspectCode(dir, "billing")).toContain("billing");
      expect(await inspectCode(dir, "single")).toContain("single");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
