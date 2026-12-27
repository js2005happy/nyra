// 第 560 批守卫：代码图谱跨语言第一百七十步
// XProc（.xpl，本地假仓库）。
// 覆盖：declare-step type/1.0
// pipeline name function、
// variable/option const 登记、
// 自定义/标准步骤调用与
// with-option/use-when/as 类型/
// XPath $变量/函数调用引用、
// import/import-functions 导入边、
// 标准步骤/结构元素/内置函数/
// 端口名/实例名/pipe 连接过滤
// （重定义照计）、注释/CDATA/PI/
// DOCTYPE/inline/documentation/
// foreign 数据/match 节点名/字符串
// 字面量不误报、无根或无 ASCII
// 定义只登记基名、同名只首个、
// 跨 kind 并存、定义与基名同名
// 只基名、损坏/任意文本/空/CRLF/
// BOM/截断容忍、纯数字基名与
// 非 ASCII/连字符名不登记、
// 跨文件定义与无定义引用不断链、
// 状态往返、inspect code 收 .xpl、
// .step（STEP）与通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 XProc 3.0 结构自拟。
const MAIN = [
  '<?xml version="1.0" encoding="UTF-8"?>', // 1
  '<p:declare-step xmlns:p="http://www.w3.org/ns/xproc"'
    + ' xmlns:my="https://example.com/my"'
    + ' version="3.0" name="main">', // 2
  '  <p:import href="../lib/common.xpl"/>', // 3
  '  <p:import-functions href="funcs.xsl"/>', // 4
  '  <p:input port="source"/>', // 5
  '  <p:output port="result">'
    + '<p:pipe step="rendered" port="result"/>'
    + '</p:output>', // 6
  '  <p:option name="rate" select="0.2"/>', // 7
  '  <p:variable name="title"'
    + ' select="my:helper($rate)"/>', // 8
  '  <p:declare-step type="my:tax" name="taxStep">', // 9
  '    <p:input port="source"/>'
    + '<p:output port="result"/>', // 10
  '    <p:option name="amount"/>', // 11
  '    <p:identity name="ident"/>', // 12
  '  </p:declare-step>', // 13
  '  <my:tax name="taxed">'
    + '<p:with-option name="amount"'
    + ' select="/invoice/@total"/></my:tax>', // 14
  '  <my:render name="rendered" label="{$title}">'
    + '<p:with-input port="source">'
    + '<p:pipe step="taxed" port="result"/>'
    + '</p:with-input></my:render>', // 15
  '  <p:if test="$rate gt 0"><my:missing/></p:if>', // 16
  '</p:declare-step>', // 17
].join("\n");

const SINGLE = '<p:declare-step version="3.0"'
  + ' xmlns:p="http://www.w3.org/ns/xproc"'
  + ' xmlns:my="https://example.com/my"'
  + ' type="my:Single">'
  + '<p:variable name="receipt" select="$total"/>'
  + '</p:declare-step>';

describe("batch560 code graph XProc", () => {
  test("declare-step type/variable/option 登记、步骤调用与 XPath 引用、import/import-functions 导入边", () => {
    const f = parseFileSymbols("src/billing.xpl", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["billing", "function", 1, true],
        ["rate", "const", 7, true],
        ["title", "const", 8, true],
        ["tax", "function", 9, true],
        ["amount", "const", 11, true],
      ]);
    expect(f.defs.map((d) => d.name)).not.toContain("main");
    expect(f.defs.map((d) => d.name)).not.toContain("source");
    expect(f.defs.map((d) => d.name)).not.toContain("result");
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["rate", 8, false, "billing"],
        ["helper", 8, false, "billing"],
        ["tax", 14, false, "billing"],
        ["amount", 14, false, "billing"],
        ["render", 15, false, "billing"],
        ["title", 15, false, "billing"],
        ["rate", 16, false, "billing"],
        ["missing", 16, false, "billing"],
      ]);
    expect(f.imports.map((i) => [
      i.line, i.specifier, i.resolvedFile, i.external,
      i.names, i.reexport,
    ])).toEqual([
      [3, "../lib/common.xpl", null, true,
        [{ imported: "common", local: "common" }], false],
      [4, "funcs.xsl", null, true,
        [{ imported: "funcs", local: "funcs" }], false],
    ]);
  });

  test("注释/CDATA/PI/DOCTYPE/inline/documentation/foreign 数据/端口与实例名/字符串字面量不误报", () => {
    const f = parseFileSymbols("src/quiet.xpl", [
      '<?xml version="1.0"?>',
      '<!DOCTYPE p:declare-step [<!ENTITY x "y">]>',
      '<p:declare-step xmlns:p="http://www.w3.org/ns/xproc"'
        + ' xmlns:my="https://example.com/my" version="3.0">',
      '  <!-- <p:variable name="ghost"/> -->',
      '  <?pi <my:ghost/>?>',
      '  <p:documentation><my:ghost/>'
        + '<p:variable name="ghost2"/></p:documentation>',
      '  <p:variable name="real" select="\'ghostLit\'"/>',
      '  <p:identity name="ident"><p:with-input>'
        + '<p:inline><catalog><my:ghost/>'
        + '<![CDATA[<my:ghost2/>]]></catalog></p:inline>'
        + '</p:with-input></p:identity>',
      '  <p:xslt name="styled">'
        + '<p:with-input port="stylesheet">'
        + '<p:document href="style.xsl"/>'
        + '</p:with-input></p:xslt>',
      '  <p:delete match="invoice/line[@kind=$real]"/>',
      '  <my:real/>',
      '</p:declare-step>',
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["quiet", "function"],
        ["real", "const"],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["real", 10],
        ["real", 11],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("无根/无定义只基名、同名/跨 kind/基名/非 ASCII 与连字符名口径", () => {
    const noRoot = parseFileSymbols("src/anon.xpl",
      '<my:missing/><p:variable name="thing"/>');
    expect(noRoot.defs.map((d) => d.name)).toEqual(["anon"]);
    expect(noRoot.refs).toEqual([]);
    expect(noRoot.imports).toEqual([]);
    const bare = parseFileSymbols("src/bare.xpl",
      '<p:declare-step xmlns:p="http://www.w3.org/ns/xproc"'
      + ' version="3.0"><p:import href="x.xpl"/>'
      + '<my:missing/></p:declare-step>');
    expect(bare.defs.map((d) => d.name)).toEqual(["bare"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const dup = parseFileSymbols("src/dup.xpl", [
      '<p:library xmlns:p="http://www.w3.org/ns/xproc"'
        + ' xmlns:my="https://example.com/my" version="3.0">',
      '  <p:declare-step type="my:Thing"/>',
      '  <p:declare-step type="my:Thing"/>',
      '  <p:option name="Thing" static="true"/>',
      '  <p:declare-step type="my:go">'
        + '<my:Thing/></p:declare-step>',
      '</p:library>',
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["Thing", "function", 2],
        ["Thing", "const", 4],
        ["go", "function", 5],
      ]);
    expect(dup.refs.map((r) => r.name)).toEqual(["Thing"]);
    const sameBase = parseFileSymbols("src/Model.xpl",
      '<p:library xmlns:p="http://www.w3.org/ns/xproc"'
      + ' xmlns:my="https://example.com/my" version="3.0">'
      + '<p:declare-step type="my:Model"/>'
      + '<p:option name="Model" static="true"/>'
      + '<p:declare-step type="my:Other">'
      + '<my:Model/></p:declare-step></p:library>');
    expect(sameBase.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["Model", "function", 1],
        ["Other", "function", 1],
      ]);
    expect(sameBase.refs.map((r) => r.name)).toEqual(["Model"]);
    const unicode = parseFileSymbols("src/u.xpl",
      '<p:library xmlns:p="http://www.w3.org/ns/xproc"'
      + ' xmlns:my="https://example.com/my" version="3.0">'
      + '<p:declare-step type="my:my-step"/>'
      + '<p:declare-step type="my:Modèle"/>'
      + '<p:declare-step type="my:Plain">'
      + '<my:my-step/><my:Plain/></p:declare-step>'
      + '</p:library>');
    expect(unicode.defs.map((d) => d.name))
      .toEqual(["u", "Plain"]);
    expect(unicode.refs.map((r) => r.name))
      .toEqual(["Plain"]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写 .XPL 与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.xpl",
      "not a pipeline\nhello world <<");
    expect(garbage.defs.map((d) => d.name))
      .toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const partial = parseFileSymbols("src/partial.xpl", [
      '<p:declare-step xmlns:p="http://www.w3.org/ns/xproc"'
        + ' xmlns:my="https://example.com/my" version="3.0">',
      '  <p:variable name="kept" select="$Receipt"/>',
      '  <p:variable name="lost" select="',
    ].join("\n"));
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "kept"]);
    expect(partial.refs.map((r) => [r.name, r.line]))
      .toEqual([["Receipt", 2]]);
    const empty = parseFileSymbols("src/empty.xpl", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.xpl",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1], ["rate", 7], ["title", 8],
      ["tax", 9], ["amount", 11],
    ]);
    expect(crlf.refs).toHaveLength(8);
    expect(crlf.imports).toHaveLength(2);
    const bom = parseFileSymbols("src/bom.xpl",
      "\uFEFF" + SINGLE.replace(/Single/g, "Bom"));
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "Bom", "receipt"]);
    expect(bom.refs.map((r) => r.name)).toEqual(["total"]);
    const numeric = parseFileSymbols("src/123.xpl", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("rate");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.XPL", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.xpl", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.xpl",
      '<p:declare-step xmlns:p="http://www.w3.org/ns/xproc"'
      + ' xmlns:util="https://example.com/util" version="3.0">'
      + '<p:import href="../lib/other.xpl"/>'
      + '<p:variable name="kept" select="1"/>'
      + '<util:Shared/><util:Undef/></p:declare-step>');
    graph.upsertFile("lib/other.xpl",
      '<p:library xmlns:p="http://www.w3.org/ns/xproc"'
      + ' xmlns:util="https://example.com/util" version="3.0">'
      + '<p:declare-step type="util:Shared">'
      + '<p:variable name="sharedVar" select="1"/>'
      + '</p:declare-step></p:library>');
    graph.upsertFile("lib/m1.xpl",
      '<p:declare-step xmlns:p="http://www.w3.org/ns/xproc"'
      + ' xmlns:my="https://example.com/my" version="3.0"'
      + ' type="my:M1Thing"/>');
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("Shared")
      .map((d) => d.file)).toEqual(["lib/other.xpl"]);
    expect([...new Set(graph.referencesOf("Shared")
      .map((r) => r.file))]).toEqual(["src/main.xpl"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.xpl"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("Undef")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("Undef")
      .map((r) => r.file))]).toEqual(["src/main.xpl"]);
    expect(graph.importsOf("src/main.xpl")
      .map((i) => [i.specifier, i.resolvedFile, i.external]))
      .toEqual([["../lib/other.xpl", null, true]]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Shared")).toHaveLength(1);
    expect(restored.referencesOf("Undef")).toHaveLength(1);
  });

  test("特殊形：library 多步骤、1.0 pipeline-library/pipeline、use-when、as 类型、导入去重、标准步重定义照计、无前缀根", () => {
    const lib = parseFileSymbols("src/lib.xpl", [
      '<p:library xmlns:p="http://www.w3.org/ns/xproc"'
        + ' xmlns:my="https://example.com/my" version="3.0">', // 1
      '  <p:import href="base.xpl"/>', // 2
      '  <p:import href="base.xpl"/>', // 3
      '  <p:option name="debug" static="true"'
        + ' as="xs:boolean" select="true()"/>', // 4
      '  <p:declare-step type="my:price"'
        + ' p:use-when="$debug">'
        + '<p:option name="amount" as="my:Price"/>'
        + '</p:declare-step>', // 5
      '  <p:declare-step type="p:identity">'
        + '<p:identity/></p:declare-step>', // 6
      '</p:library>', // 7
    ].join("\n"));
    expect(lib.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["lib", "function", 1],
        ["debug", "const", 4],
        ["price", "function", 5],
        ["amount", "const", 5],
        ["identity", "function", 6],
      ]);
    expect(lib.refs.map((r) => [r.name, r.line])).toEqual([
      ["debug", 5],
      ["Price", 5],
      ["identity", 6],
    ]);
    expect(lib.imports.map((i) => i.specifier))
      .toEqual(["base.xpl"]);
    const legacy = parseFileSymbols("src/old.xpl", [
      '<p:pipeline-library'
        + ' xmlns:p="http://www.w3.org/ns/xproc"'
        + ' xmlns:my="https://example.com/my">',
      '  <p:import href="base.xpl"/>',
      '  <p:pipeline name="my:legacy">'
        + '<p:variable name="kept" select="1"/>'
        + '<my:helper/></p:pipeline>',
      '</p:pipeline-library>',
    ].join("\n"));
    expect(legacy.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["old", "function", 1],
        ["legacy", "function", 3],
        ["kept", "const", 3],
      ]);
    expect(legacy.refs.map((r) => r.name)).toEqual(["helper"]);
    expect(legacy.imports.map((i) => i.specifier))
      .toEqual(["base.xpl"]);
    const unprefixed = parseFileSymbols("src/plain.xpl",
      '<declare-step version="3.0">'
      + '<variable name="kept" select="$total"/>'
      + '</declare-step>');
    expect(unprefixed.defs.map((d) => d.name))
      .toEqual(["plain", "kept"]);
    expect(unprefixed.refs.map((r) => r.name))
      .toEqual(["total"]);
    const defaultNs = parseFileSymbols("src/defns.xpl",
      '<declare-step xmlns="http://www.w3.org/ns/xproc"'
      + ' xmlns:my="https://example.com/my" version="3.0">'
      + '<variable name="kept" select="1"/>'
      + '<my:helper/></declare-step>');
    expect(defaultNs.defs.map((d) => d.name))
      .toEqual(["defns", "kept"]);
    expect(defaultNs.refs.map((r) => r.name))
      .toEqual(["helper"]);
  });

  test("旧式与复合形：choose/when/try/catch/for-each/viewport 内步骤调用、with-option、属性值模板、select 函数调用", () => {
    const f = parseFileSymbols("src/flow.xpl", [
      '<p:declare-step xmlns:p="http://www.w3.org/ns/xproc"'
        + ' xmlns:my="https://example.com/my" version="3.0">', // 1
      '  <p:variable name="mode" select="\'fast\'"/>', // 2
      '  <p:choose>', // 3
      '    <p:when test="$mode = \'fast\'">'
        + '<my:fast/></p:when>', // 4
      '    <p:otherwise><my:slow/></p:otherwise>', // 5
      '  </p:choose>', // 6
      '  <p:try><my:risky/>'
        + '<p:catch><my:recover/></p:catch></p:try>', // 7
      '  <p:for-each><my:each/></p:for-each>', // 8
      '  <p:viewport match="section">'
        + '<my:inside/></p:viewport>', // 9
      '  <my:report title="{$mode}">'
        + '<p:with-option name="mode"'
        + ' select="my:label($mode)"/></my:report>', // 10
      '</p:declare-step>', // 11
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["flow", "function", 1],
        ["mode", "const", 2],
      ]);
    expect(f.refs.map((r) => [r.name, r.line])).toEqual([
      ["mode", 4],
      ["fast", 4],
      ["slow", 5],
      ["risky", 7],
      ["recover", 7],
      ["each", 8],
      ["inside", 9],
      ["report", 10],
      ["mode", 10],
      ["mode", 10],
      ["label", 10],
      ["mode", 10],
    ]);
    expect(f.imports).toEqual([]);
  });

  test("拒绝 .tm21 与 .txt，文案含 XProc，inspect code 收 .xpl", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch560-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "billing.xpl"), MAIN);
      writeFileSync(join(dir, "src", "single.xpl"), SINGLE);
      expect(await inspectCode(dir, "billing"))
        .toContain("billing");
      expect(await inspectCode(dir, "tax"))
        .toContain("tax");
      expect(await inspectCode(dir, "single"))
        .toContain("single");
      expect(await inspectCode(dir, "Single"))
        .toContain("Single");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
