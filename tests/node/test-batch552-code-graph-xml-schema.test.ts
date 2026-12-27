// 第 552 批守卫：代码图谱跨语言第一百六十二步
// XML Schema（.xsd，本地假仓库）。
// 覆盖：全局 element/attribute/notation
// const、complexType class、simpleType/
// group/attributeGroup type 登记、type/
// base/ref/substitutionGroup/itemType/
// memberTypes/refer/defaultAttributes
// 引用与 include/import/redefine/
// override 导入边、内置 xs: 类型与
// 结构关键词过滤（重定义/异命名空间
// 照计）、局部名/enumeration/pattern/
// annotation/documentation/注释不误报、
// 无 ASCII 定义只登记基名、同名只首个、
// 跨 kind 并存、定义与基名同名只基名、
// 损坏/任意文本/空/CRLF/BOM/截断容忍、
// 纯数字基名与非 ASCII/连字符名不登记、
// 跨文件定义与无定义引用不断链、状态
// 往返、inspect code 收 .xsd、.sch 与
// 通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 W3C XML Schema 规范示例自拟。
const MAIN = [
  '<?xml version="1.0" encoding="UTF-8"?>', // 1
  '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"'
    + ' xmlns:tns="https://example.com/billing"'
    + ' targetNamespace="https://example.com/billing"'
    + ' elementFormDefault="qualified">', // 2
  '  <xs:import namespace="https://example.com/money"'
    + ' schemaLocation="money.xsd"/>', // 3
  '  <xs:include schemaLocation="../lib/common.xsd"/>', // 4
  '  <xs:import namespace="https://example.com/noloc"/>', // 5
  '  <xs:element name="invoice" type="tns:InvoiceType"'
    + ' substitutionGroup="tns:Document"/>', // 6
  '  <xs:complexType name="InvoiceType">', // 7
  "    <xs:sequence>", // 8
  '      <xs:element name="buyer" type="tns:CustomerType"/>', // 9
  '      <xs:element ref="tns:receipt"/>', // 10
  '      <xs:group ref="tns:LineItems"/>', // 11
  "    </xs:sequence>", // 12
  '    <xs:attribute name="currency" type="xs:string"/>', // 13
  '    <xs:attribute ref="tns:lang"/>', // 14
  '    <xs:attributeGroup ref="tns:MetaAttrs"/>', // 15
  "  </xs:complexType>", // 16
  '  <xs:complexType name="CustomerType">', // 17
  '    <xs:complexContent>'
    + '<xs:extension base="tns:PartyType">', // 18
  "      <xs:sequence>"
    + '<xs:element name="addr" type="AddressType"/>'
    + "</xs:sequence>", // 19
  "    </xs:extension></xs:complexContent>", // 20
  "  </xs:complexType>", // 21
  '  <xs:simpleType name="MoneyType">', // 22
  '    <xs:restriction base="xs:decimal">'
    + '<xs:fractionDigits value="2"/>'
    + "</xs:restriction>", // 23
  "  </xs:simpleType>", // 24
  '  <xs:group name="LineItems"><xs:sequence>'
    + '<xs:element name="line" type="tns:LineType"/>'
    + "</xs:sequence></xs:group>", // 25
  '  <xs:attributeGroup name="MetaAttrs">'
    + '<xs:attribute name="created" type="xs:dateTime"/>'
    + "</xs:attributeGroup>", // 26
  '  <xs:attribute name="lang" type="xs:language"/>', // 27
  '  <xs:notation name="png" public="image/png"/>', // 28
  "</xs:schema>", // 29
].join("\n");

const SINGLE = '<xs:schema xmlns:xs='
  + '"http://www.w3.org/2001/XMLSchema">'
  + '<xs:element name="Single" type="xs:string"/>'
  + "</xs:schema>";

describe("batch552 code graph XML Schema", () => {
  test("全局组件登记、类型/组件引用与导入边", () => {
    const f = parseFileSymbols("src/billing.xsd", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["billing", "function", 1, true],
        ["invoice", "const", 6, true],
        ["InvoiceType", "class", 7, true],
        ["CustomerType", "class", 17, true],
        ["MoneyType", "type", 22, true],
        ["LineItems", "type", 25, true],
        ["MetaAttrs", "type", 26, true],
        ["lang", "const", 27, true],
        ["png", "const", 28, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["InvoiceType", 6, false, "billing"],
        ["Document", 6, false, "billing"],
        ["CustomerType", 9, false, "billing"],
        ["receipt", 10, false, "billing"],
        ["LineItems", 11, false, "billing"],
        ["lang", 14, false, "billing"],
        ["MetaAttrs", 15, false, "billing"],
        ["PartyType", 18, false, "billing"],
        ["AddressType", 19, false, "billing"],
        ["LineType", 25, false, "billing"],
      ]);
    expect(f.imports.map((i) => [
      i.line, i.specifier, i.resolvedFile, i.external,
      i.names, i.reexport,
    ])).toEqual([
      [3, "money.xsd", null, true,
        [{ imported: "money", local: "money" }], false],
      [4, "../lib/common.xsd", null, true,
        [{ imported: "common", local: "common" }], false],
    ]);
  });

  test("局部名/enumeration/pattern/annotation/注释不误报", () => {
    const f = parseFileSymbols("src/quiet.xsd", [
      '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"'
        + ' xmlns:tns="https://example.com/quiet">',
      "  <xs:annotation><xs:documentation>GhostDocText"
        + '<xs:element name="GhostDoc" type="GhostType"/>'
        + "</xs:documentation><xs:appinfo>"
        + '<thing name="GhostApp" type="GhostAppType"/>'
        + "</xs:appinfo></xs:annotation>",
      '  <!-- <xs:element name="GhostComment"'
        + ' type="GhostCommentType"/> -->',
      '  <xs:element name="root" type="tns:RealType"'
        + ' default="GhostDefault"/>',
      '  <xs:simpleType name="RealType">'
        + '<xs:restriction base="xs:string">'
        + '<xs:enumeration value="GhostEnum"/>'
        + '<xs:pattern value="GhostPattern"/>'
        + "</xs:restriction></xs:simpleType>",
      '  <xs:complexType name="Holder"><xs:sequence>'
        + '<xs:element name="ghostLocal" type="xs:string"/>'
        + '<xs:element name="dated" type="xs:dateTime"/>'
        + "</xs:sequence>"
        + '<xs:attribute name="ghostAttr" type="xs:int"/>'
        + "</xs:complexType>",
      '  <xs:element name="catalog" type="tns:Holder">'
        + '<xs:key name="GhostKey">'
        + '<xs:selector xpath=".//GhostItem"/>'
        + '<xs:field xpath="@GhostField"/></xs:key>'
        + "</xs:element>",
      "</xs:schema>",
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["quiet", "function"],
        ["root", "const"],
        ["RealType", "type"],
        ["Holder", "class"],
        ["catalog", "const"],
      ]);
    expect(f.refs.map((r) => r.name))
      .toEqual(["RealType", "Holder"]);
    expect(f.imports).toEqual([]);
  });

  test("无定义只基名、同名/跨 kind/基名/非 ASCII 名口径", () => {
    const onlyRef = parseFileSymbols("src/only.xsd",
      '<xs:schema xmlns:xs='
      + '"http://www.w3.org/2001/XMLSchema"'
      + ' xmlns:tns="https://example.com/only">'
      + '<xs:import namespace="https://example.com/x"'
      + ' schemaLocation="x.xsd"/>'
      + '<xs:element ref="tns:Thing"/></xs:schema>');
    expect(onlyRef.defs.map((d) => d.name)).toEqual(["only"]);
    expect(onlyRef.refs).toEqual([]);
    expect(onlyRef.imports).toEqual([]);
    const localOnly = parseFileSymbols("src/local.xsd",
      '<xs:schema xmlns:xs='
      + '"http://www.w3.org/2001/XMLSchema">'
      + "<xs:complexType><xs:sequence>"
      + '<xs:element name="buyer" type="CustomerType"/>'
      + "</xs:sequence></xs:complexType></xs:schema>");
    expect(localOnly.defs.map((d) => d.name))
      .toEqual(["local"]);
    expect(localOnly.refs).toEqual([]);
    const noSchema = parseFileSymbols("src/fake.xsd",
      '<xs:element name="Ghost" type="GhostType"/>');
    expect(noSchema.defs.map((d) => d.name)).toEqual(["fake"]);
    expect(noSchema.refs).toEqual([]);
    const dup = parseFileSymbols("src/dup.xsd", [
      '<xs:schema xmlns:xs='
        + '"http://www.w3.org/2001/XMLSchema">',
      '  <xs:element name="Thing" type="xs:string"/>',
      '  <xs:element name="Thing" type="xs:int"/>',
      '  <xs:complexType name="Thing"/>',
      '  <xs:simpleType name="Thing">'
        + '<xs:restriction base="xs:string"/>'
        + "</xs:simpleType>",
      '  <xs:attribute name="Thing" type="xs:string"/>',
      "</xs:schema>",
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["Thing", "const", 2],
        ["Thing", "class", 4],
        ["Thing", "type", 5],
      ]);
    const sameBase = parseFileSymbols("src/Model.xsd",
      '<xs:schema xmlns:xs='
      + '"http://www.w3.org/2001/XMLSchema">'
      + '<xs:element name="Model" type="xs:string"/>'
      + '<xs:complexType name="Other"><xs:sequence>'
      + '<xs:element ref="Model"/>'
      + "</xs:sequence></xs:complexType></xs:schema>");
    expect(sameBase.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["Model", "function", 1],
        ["Other", "class", 1],
      ]);
    expect(sameBase.refs.map((r) => r.name)).toEqual(["Model"]);
    const unicode = parseFileSymbols("src/u.xsd",
      '<xs:schema xmlns:xs='
      + '"http://www.w3.org/2001/XMLSchema"'
      + ' xmlns:tns="https://example.com/u">'
      + '<xs:element name="my-thing" type="xs:string"/>'
      + '<xs:element name="Modèle" type="xs:string"/>'
      + '<xs:complexType name="Plain"><xs:sequence>'
      + '<xs:element ref="my-thing"/>'
      + '<xs:element name="x" type="tns:Modèle"/>'
      + "</xs:sequence></xs:complexType></xs:schema>");
    expect(unicode.defs.map((d) => d.name))
      .toEqual(["u", "Plain"]);
    expect(unicode.refs).toEqual([]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写扩展名与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.xsd",
      "not an xml schema\nhello world <<");
    expect(garbage.defs.map((d) => d.name)).toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const partial = parseFileSymbols("src/partial.xsd", [
      '<xs:schema xmlns:xs='
        + '"http://www.w3.org/2001/XMLSchema"'
        + ' xmlns:tns="https://example.com/p">',
      '  <xs:element name="Partial" type="tns:Money"/>',
      '  <xs:complexType name="Cut"><xs:sequence>'
        + '<xs:element ref="tns:Receipt"/>',
      '  <xs:element name="Lost" type="tns:Ghost"',
    ].join("\n"));
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "Partial", "Cut"]);
    expect(partial.refs.map((r) => [r.name, r.line]))
      .toEqual([["Money", 2], ["Receipt", 3]]);
    const empty = parseFileSymbols("src/empty.xsd", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.xsd",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1], ["invoice", 6], ["InvoiceType", 7],
      ["CustomerType", 17], ["MoneyType", 22],
      ["LineItems", 25], ["MetaAttrs", 26],
      ["lang", 27], ["png", 28],
    ]);
    expect(crlf.refs).toHaveLength(10);
    expect(crlf.imports).toHaveLength(2);
    const bom = parseFileSymbols("src/bom.xsd",
      "\uFEFF" + SINGLE.replace("Single", "Bom"));
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "Bom"]);
    const numeric = parseFileSymbols("src/123.xsd", MAIN);
    expect(numeric.defs.map((d) => d.name)).not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("invoice");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.XSD", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.xsd", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.xsd",
      '<xs:schema xmlns:xs='
      + '"http://www.w3.org/2001/XMLSchema"'
      + ' xmlns:tns="https://example.com/main">'
      + '<xs:import namespace="https://example.com/other"'
      + ' schemaLocation="../lib/other.xsd"/>'
      + '<xs:element name="main" type="tns:SharedType"/>'
      + '<xs:complexType name="MainType"><xs:sequence>'
      + '<xs:element ref="tns:Undef"/>'
      + "</xs:sequence></xs:complexType></xs:schema>");
    graph.upsertFile("lib/other.xsd",
      '<xs:schema xmlns:xs='
      + '"http://www.w3.org/2001/XMLSchema"'
      + ' xmlns:tns="https://example.com/other">'
      + '<xs:complexType name="SharedType"/>'
      + '<xs:complexType name="Holder"><xs:sequence>'
      + '<xs:element name="x" type="tns:SharedType"/>'
      + "</xs:sequence></xs:complexType></xs:schema>");
    graph.upsertFile("lib/m1.xsd",
      '<xs:schema xmlns:xs='
      + '"http://www.w3.org/2001/XMLSchema">'
      + '<xs:element name="M1Thing" type="xs:string"/>'
      + "</xs:schema>");
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("SharedType")
      .map((d) => d.file)).toEqual(["lib/other.xsd"]);
    expect([...new Set(graph.referencesOf("SharedType")
      .map((r) => r.file))]).toEqual([
        "lib/other.xsd", "src/main.xsd",
      ]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.xsd"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("Undef")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("Undef")
      .map((r) => r.file))]).toEqual(["src/main.xsd"]);
    expect(graph.importsOf("src/main.xsd")
      .map((i) => [i.specifier, i.resolvedFile, i.external]))
      .toEqual([["../lib/other.xsd", null, true]]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("SharedType")).toHaveLength(1);
    expect(restored.referencesOf("Undef")).toHaveLength(1);
  });

  test("特殊形：union/list/keyref/alternative/defaultAttributes、内置重定义与异命名空间同叶名", () => {
    const f = parseFileSymbols("src/shapes.xsd", [
      '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"'
        + ' xmlns:tns="https://example.com/shapes"'
        + ' xmlns:other="https://example.com/other"'
        + ' defaultAttributes="tns:MetaAttrs">', // 1
      '  <xs:simpleType name="string">'
        + '<xs:restriction base="xs:string"/>'
        + "</xs:simpleType>", // 2
      '  <xs:simpleType name="Code"><xs:union'
        + ' memberTypes="tns:Alpha xs:int Beta"/>'
        + "</xs:simpleType>", // 3
      '  <xs:simpleType name="Codes">'
        + '<xs:list itemType="tns:Code"/>'
        + "</xs:simpleType>", // 4
      '  <xs:element name="root" type="other:string"/>', // 5
      '  <xs:element name="plain" type="dateTime"/>', // 6
      '  <xs:element name="keyword" type="xs:element"/>', // 7
      '  <xs:complexType name="Holder"><xs:sequence>'
        + '<xs:element name="item">'
        + '<xs:alternative type="tns:AltType"/>'
        + "</xs:element></xs:sequence>"
        + "</xs:complexType>", // 8
      '  <xs:element name="catalog" type="tns:Holder">'
        + '<xs:keyref name="itemRef" refer="tns:ItemKey">'
        + '<xs:selector xpath=".//item"/>'
        + '<xs:field xpath="@id"/></xs:keyref>'
        + "</xs:element>", // 9
      '  <xs:redefine schemaLocation="base.xsd">'
        + '<xs:complexType name="Redefined">'
        + "<xs:complexContent>"
        + '<xs:extension base="tns:Redefined"/>'
        + "</xs:complexContent></xs:complexType>"
        + "</xs:redefine>", // 10
      '  <xs:include schemaLocation="base.xsd"/>', // 11
      "</xs:schema>", // 12
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["shapes", "function"],
        ["string", "type"],
        ["Code", "type"],
        ["Codes", "type"],
        ["root", "const"],
        ["plain", "const"],
        ["keyword", "const"],
        ["Holder", "class"],
        ["catalog", "const"],
        ["Redefined", "class"],
      ]);
    expect(f.refs.map((r) => [r.name, r.line])).toEqual([
      ["MetaAttrs", 1],
      ["string", 2],
      ["Alpha", 3],
      ["Beta", 3],
      ["Code", 4],
      ["string", 5],
      ["AltType", 8],
      ["Holder", 9],
      ["ItemKey", 9],
      ["Redefined", 10],
    ]);
    expect(f.imports.map((i) => [
      i.specifier, i.resolvedFile, i.external, i.names,
    ])).toEqual([
      ["base.xsd", null, true,
        [{ imported: "base", local: "base" }]],
    ]);
  });

  test("旧式形：默认命名空间无前缀、xsd 前缀与 override、无 schemaLocation 的 import 不登记边", () => {
    const f = parseFileSymbols("src/old.xsd", [
      '<schema xmlns="http://www.w3.org/2001/XMLSchema"'
        + ' xmlns:tns="https://example.com/old">',
      '  <import namespace="https://example.com/noloc"/>',
      '  <override schemaLocation="over.xsd">'
        + '<complexType name="Overridden">'
        + "<complexContent>"
        + '<extension base="tns:Overridden"/>'
        + "</complexContent></complexType></override>",
      '  <element name="legacy" type="tns:LegacyType"/>',
      '  <simpleType name="LegacyType">'
        + '<restriction base="string"/>'
        + "</simpleType>",
      "</schema>",
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["old", "function"],
        ["Overridden", "class"],
        ["legacy", "const"],
        ["LegacyType", "type"],
      ]);
    expect(f.refs.map((r) => r.name))
      .toEqual(["Overridden", "LegacyType"]);
    expect(f.imports.map((i) => [
      i.specifier, i.resolvedFile, i.external, i.names,
    ])).toEqual([
      ["over.xsd", null, true,
        [{ imported: "over", local: "over" }]],
    ]);
    const prefixed = parseFileSymbols("src/pref.xsd",
      '<xsd:schema xmlns:xsd='
      + '"http://www.w3.org/2001/XMLSchema">'
      + '<xsd:element name="Pref" type="xsd:string"/>'
      + "</xsd:schema>");
    expect(prefixed.defs.map((d) => d.name))
      .toEqual(["pref", "Pref"]);
    expect(prefixed.refs).toEqual([]);
  });

  test("拒绝 .tm21 与 .txt，文案含 XML Schema，inspect code 收 .xsd", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch552-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "billing.xsd"), MAIN);
      writeFileSync(join(dir, "src", "single.xsd"), SINGLE);
      expect(await inspectCode(dir, "billing")).toContain("billing");
      expect(await inspectCode(dir, "single")).toContain("single");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
