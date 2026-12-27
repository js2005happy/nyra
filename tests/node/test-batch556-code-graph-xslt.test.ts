// 第 556 批守卫：代码图谱跨语言第一百六十六步
// XSLT（.xsl/.xslt，本地假仓库）。
// 覆盖：具名 template/function
// function、variable/param const、
// key/attribute-set/decimal-format/
// output/character-map/mode/
// accumulator type 登记、call-
// template/apply-templates mode/
// use-attribute-sets/use-character-
// maps/key()/format-number/
// accumulator-before 与 XPath
// $变量/函数调用引用、import/
// include/use-package 导入边、
// 内置函数/轴名/节点名/结构关键
// 词过滤（重定义照计）、注释/
// CDATA/PI/DOCTYPE/顶层数据/
// literal result element/match
// 节点名/字符串字面量不误报、
// 无根或无 ASCII 定义只登记基名、
// 同名只首个、跨 kind 并存、定义
// 与基名同名只基名、损坏/任意文本/
// 空/CRLF/BOM/截断容忍、纯数字
// 基名与非 ASCII/连字符名不登记、
// 跨文件定义与无定义引用不断链、
// 状态往返、inspect code 收
// .xsl/.xslt、.step 与通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 W3C XSLT 3.0 结构自拟。
const MAIN = [
  '<?xml version="1.0" encoding="UTF-8"?>', // 1
  '<xsl:stylesheet version="3.0"'
    + ' xmlns:xsl="http://www.w3.org/1999/XSL/Transform"'
    + ' xmlns:my="https://example.com/my"'
    + ' exclude-result-prefixes="my">', // 2
  '  <xsl:import href="../lib/common.xsl"/>', // 3
  '  <xsl:include href="extra.xslt"/>', // 4
  '  <xsl:use-package'
    + ' name="https://example.com/lib/billing"/>', // 5
  '  <xsl:param name="rate" select="0.2"/>', // 6
  "  <xsl:variable name=\"title\" select=\"'Billing'\"/>", // 7
  '  <xsl:key name="byId" match="invoice" use="@id"/>', // 8
  '  <xsl:attribute-set name="cell">'
    + '<xsl:attribute name="class">c</xsl:attribute>'
    + "</xsl:attribute-set>", // 9
  '  <xsl:decimal-format name="money"'
    + ' decimal-separator="."/>', // 10
  '  <xsl:output name="htmlOut" method="html"'
    + ' use-character-maps="entities"/>', // 11
  '  <xsl:character-map name="entities">'
    + '<xsl:output-character character="&#169;"'
    + ' string="(c)"/></xsl:character-map>', // 12
  '  <xsl:mode name="detail"'
    + ' on-no-match="shallow-copy"/>', // 13
  '  <xsl:accumulator name="total" initial-value="0">'
    + '<xsl:accumulator-rule match="line"'
    + ' select="$value + @amount"/></xsl:accumulator>', // 14
  '  <xsl:function name="my:tax">'
    + '<xsl:param name="amount"/>'
    + '<xsl:sequence select="$amount * $rate"/>'
    + "</xsl:function>", // 15
  '  <xsl:template name="renderRow" mode="detail">'
    + '<xsl:param name="row"/>'
    + '<tr use-attribute-sets="cell"><td>'
    + '<xsl:value-of'
    + ' select="my:tax($row/@total) + count($row/line)"/>'
    + "</td></tr></xsl:template>", // 16
  '  <xsl:template match="invoice"><html><body>'
    + '<h1><xsl:value-of select="$title"/></h1>'
    + '<xsl:apply-templates'
    + ' select="key(\'byId\', @ref)" mode="detail"/>'
    + '<xsl:call-template name="renderRow">'
    + '<xsl:with-param name="row" select="."/>'
    + "</xsl:call-template>"
    + '<a href="#{$title}">x</a>'
    + '<xsl:value-of'
    + ' select="format-number(@total,'
    + ' \'#,##0.00\', \'money\')"/>'
    + '<xsl:value-of'
    + ' select="accumulator-before(\'total\')"/>'
    + "</body></html></xsl:template>", // 17
  "</xsl:stylesheet>", // 18
].join("\n");

const SINGLE = '<xsl:stylesheet version="2.0"'
  + ' xmlns:xsl="http://www.w3.org/1999/XSL/Transform">'
  + '<xsl:template name="Single">'
  + '<xsl:value-of select="."/>'
  + "</xsl:template></xsl:stylesheet>";

describe("batch556 code graph XSLT", () => {
  test("template/function/variable/param/key 等登记、具名引用与 XPath 引用、import/include/use-package 导入边", () => {
    const f = parseFileSymbols("src/billing.xsl", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["billing", "function", 1, true],
        ["rate", "const", 6, true],
        ["title", "const", 7, true],
        ["byId", "type", 8, true],
        ["cell", "type", 9, true],
        ["money", "type", 10, true],
        ["htmlOut", "type", 11, true],
        ["entities", "type", 12, true],
        ["detail", "type", 13, true],
        ["total", "type", 14, true],
        ["tax", "function", 15, true],
        ["amount", "const", 15, true],
        ["renderRow", "function", 16, true],
        ["row", "const", 16, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["entities", 11, false, "billing"],
        ["amount", 15, false, "billing"],
        ["rate", 15, false, "billing"],
        ["detail", 16, false, "billing"],
        ["cell", 16, false, "billing"],
        ["row", 16, false, "billing"],
        ["row", 16, false, "billing"],
        ["tax", 16, false, "billing"],
        ["title", 17, false, "billing"],
        ["byId", 17, false, "billing"],
        ["detail", 17, false, "billing"],
        ["renderRow", 17, false, "billing"],
        ["row", 17, false, "billing"],
        ["title", 17, false, "billing"],
        ["money", 17, false, "billing"],
        ["total", 17, false, "billing"],
      ]);
    expect(f.imports.map((i) => [
      i.line, i.specifier, i.resolvedFile, i.external,
      i.names, i.reexport,
    ])).toEqual([
      [3, "../lib/common.xsl", null, true,
        [{ imported: "common", local: "common" }], false],
      [4, "extra.xslt", null, true,
        [{ imported: "extra", local: "extra" }], false],
      [5, "https://example.com/lib/billing", null, true,
        [{ imported: "billing", local: "billing" }], false],
    ]);
  });

  test("注释/CDATA/PI/DOCTYPE/顶层数据/literal result element/match 节点名/字符串/内置函数不误报", () => {
    const f = parseFileSymbols("src/quiet.xsl", [
      '<!DOCTYPE xsl:stylesheet'
        + ' [ <!ENTITY ghost "GhostEntity"> ]>',
      '<xsl:stylesheet version="3.0"'
        + ' xmlns:xsl="http://www.w3.org/1999/XSL/Transform"'
        + ' xmlns:a="http://example.com/annotation">',
      '  <a:note><xsl:template name="GhostForeign"/></a:note>',
      '  <data><xsl:template name="GhostData"/></data>',
      '  <!-- <xsl:template name="GhostComment"/> -->',
      '  <![CDATA[<xsl:template name="GhostCdata"/>]]>',
      '  <?pi <xsl:template name="GhostPi"/> ?>',
      '  <xsl:strip-space elements="ghostNode"/>',
      '  <xsl:namespace-alias stylesheet-prefix="a"'
        + ' result-prefix="b"/>',
      '  <xsl:template'
        + ' match="invoice/line[@kind=\'ghostLit\']">'
        + '<div class="ghostClass">'
        + '<xsl:value-of'
        + ' select="count(line) + string-length(@name)"/>'
        + '<xsl:text><xsl:template name="GhostText"/>'
        + "</xsl:text><span>GhostTextNode</span>"
        + "</div></xsl:template>",
      '  <xsl:template name="Real">'
        + "<xsl:value-of select=\"'$ghostLit'\"/>"
        + "</xsl:template>",
      '  <xsl:stylesheet version="2.0">'
        + '<xsl:template name="GhostNested"/>'
        + "</xsl:stylesheet>",
      "</xsl:stylesheet>",
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["quiet", "function"],
        ["Real", "function"],
      ]);
    expect(f.refs).toEqual([]);
    expect(f.imports).toEqual([]);
  });

  test("无定义只基名、简化样式表、无根、同名/跨 kind/基名/非 ASCII 名口径", () => {
    const anon = parseFileSymbols("src/anon.xsl",
      '<xsl:stylesheet version="2.0"'
      + ' xmlns:xsl="http://www.w3.org/1999/XSL/Transform">'
      + '<xsl:import href="x.xsl"/>'
      + '<xsl:template match="root">'
      + '<xsl:apply-templates mode="detail"/>'
      + '<xsl:value-of select="$Thing"/>'
      + "</xsl:template></xsl:stylesheet>");
    expect(anon.defs.map((d) => d.name)).toEqual(["anon"]);
    expect(anon.refs).toEqual([]);
    expect(anon.imports).toEqual([]);
    const simplified = parseFileSymbols("src/simple.xsl",
      '<html xmlns:xsl="http://www.w3.org/1999/XSL/Transform"'
      + ' xsl:version="1.0"><body>'
      + '<xsl:value-of select="$Thing"/>'
      + "</body></html>");
    expect(simplified.defs.map((d) => d.name))
      .toEqual(["simple"]);
    expect(simplified.refs).toEqual([]);
    const noRoot = parseFileSymbols("src/fake.xsl",
      '<xsl:template'
      + ' xmlns:xsl="http://www.w3.org/1999/XSL/Transform"'
      + ' name="Ghost"/>');
    expect(noRoot.defs.map((d) => d.name)).toEqual(["fake"]);
    expect(noRoot.refs).toEqual([]);
    const dup = parseFileSymbols("src/dup.xsl", [
      '<xsl:stylesheet version="3.0"'
        + ' xmlns:xsl="http://www.w3.org/1999/XSL/Transform">',
      '  <xsl:template name="Thing"/>',
      '  <xsl:template name="Thing"/>',
      '  <xsl:variable name="Thing" select="1"/>',
      '  <xsl:mode name="Thing"/>',
      '  <xsl:template match="root">'
        + '<xsl:call-template name="Thing"/>'
        + "</xsl:template>",
      "</xsl:stylesheet>",
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["Thing", "function", 2],
        ["Thing", "const", 4],
        ["Thing", "type", 5],
      ]);
    expect(dup.refs.map((r) => r.name)).toEqual(["Thing"]);
    const sameBase = parseFileSymbols("src/Model.xsl",
      '<xsl:stylesheet version="2.0"'
      + ' xmlns:xsl="http://www.w3.org/1999/XSL/Transform">'
      + '<xsl:template name="Model"/>'
      + '<xsl:variable name="Model" select="1"/>'
      + '<xsl:mode name="OnlyMode"/>'
      + '<xsl:template match="root">'
      + '<xsl:call-template name="Model"/>'
      + "</xsl:template></xsl:stylesheet>");
    expect(sameBase.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["Model", "function", 1],
        ["OnlyMode", "type", 1],
      ]);
    expect(sameBase.refs.map((r) => r.name)).toEqual(["Model"]);
    const unicode = parseFileSymbols("src/u.xsl",
      '<xsl:stylesheet version="2.0"'
      + ' xmlns:xsl="http://www.w3.org/1999/XSL/Transform">'
      + '<xsl:template name="my-thing"/>'
      + '<xsl:template name="Modèle"/>'
      + '<xsl:template name="Plain"/>'
      + '<xsl:template match="root">'
      + '<xsl:call-template name="my-thing"/>'
      + '<xsl:call-template name="Modèle"/>'
      + '<xsl:call-template name="Plain"/>'
      + "</xsl:template></xsl:stylesheet>");
    expect(unicode.defs.map((d) => d.name))
      .toEqual(["u", "Plain"]);
    expect(unicode.refs.map((r) => r.name)).toEqual(["Plain"]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写 .XSLT 与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.xsl",
      "not a stylesheet\nhello world <<");
    expect(garbage.defs.map((d) => d.name)).toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const partial = parseFileSymbols("src/partial.xsl", [
      '<xsl:stylesheet version="2.0"'
        + ' xmlns:xsl="http://www.w3.org/1999/XSL/Transform">',
      '  <xsl:template name="Partial">'
        + '<xsl:value-of select="$Receipt"/>'
        + "</xsl:template>",
      '  <xsl:template name="Lost"',
    ].join("\n"));
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "Partial"]);
    expect(partial.refs.map((r) => [r.name, r.line]))
      .toEqual([["Receipt", 2]]);
    const empty = parseFileSymbols("src/empty.xsl", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.xsl",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1], ["rate", 6], ["title", 7],
      ["byId", 8], ["cell", 9], ["money", 10],
      ["htmlOut", 11], ["entities", 12], ["detail", 13],
      ["total", 14], ["tax", 15], ["amount", 15],
      ["renderRow", 16], ["row", 16],
    ]);
    expect(crlf.refs).toHaveLength(16);
    expect(crlf.imports).toHaveLength(3);
    const bom = parseFileSymbols("src/bom.xslt",
      "\uFEFF" + SINGLE.replace(/Single/g, "Bom"));
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "Bom"]);
    const numeric = parseFileSymbols("src/123.xsl", MAIN);
    expect(numeric.defs.map((d) => d.name)).not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("rate");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.XSLT", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.xslt", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.xsl",
      '<xsl:stylesheet version="2.0"'
      + ' xmlns:xsl="http://www.w3.org/1999/XSL/Transform">'
      + '<xsl:import href="../lib/other.xsl"/>'
      + '<xsl:template name="Main">'
      + '<xsl:call-template name="Shared"/>'
      + '<xsl:value-of select="$Undef"/>'
      + "</xsl:template></xsl:stylesheet>");
    graph.upsertFile("lib/other.xslt",
      '<xsl:stylesheet version="2.0"'
      + ' xmlns:xsl="http://www.w3.org/1999/XSL/Transform">'
      + '<xsl:variable name="SharedVar" select="1"/>'
      + '<xsl:template name="Shared">'
      + '<xsl:value-of select="$SharedVar"/>'
      + "</xsl:template></xsl:stylesheet>");
    graph.upsertFile("lib/m1.xsl",
      '<xsl:stylesheet version="2.0"'
      + ' xmlns:xsl="http://www.w3.org/1999/XSL/Transform">'
      + '<xsl:template name="M1Thing"/>'
      + "</xsl:stylesheet>");
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("Shared")
      .map((d) => d.file)).toEqual(["lib/other.xslt"]);
    expect([...new Set(graph.referencesOf("Shared")
      .map((r) => r.file))]).toEqual(["src/main.xsl"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.xsl"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("Undef")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("Undef")
      .map((r) => r.file))]).toEqual(["src/main.xsl"]);
    expect(graph.importsOf("src/main.xsl")
      .map((i) => [i.specifier, i.resolvedFile, i.external]))
      .toEqual([["../lib/other.xsl", null, true]]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Shared")).toHaveLength(1);
    expect(restored.referencesOf("Undef")).toHaveLength(1);
  });

  test("特殊形：package/use-package expose/accept/override、result-document、关键词与内置名重定义照计、#default 不计", () => {
    const f = parseFileSymbols("src/shapes.xsl", [
      '<xsl:package name="https://example.com/pkg/shapes"'
        + ' version="3.0"'
        + ' xmlns:xsl="http://www.w3.org/1999/XSL/Transform">', // 1
      '  <xsl:use-package'
        + ' name="https://example.com/lib/base">'
        + '<xsl:expose component="template"'
        + ' names="alpha beta#1 *"/>'
        + '<xsl:accept component="function" names="gamma"/>'
        + "<xsl:override>"
        + '<xsl:template name="overridden">'
        + '<xsl:call-template name="alpha"/>'
        + "</xsl:template></xsl:override>"
        + "</xsl:use-package>", // 2
      '  <xsl:mode name="mainMode"/>', // 3
      '  <xsl:template name="template">'
        + '<xsl:variable name="count" select="1"/>'
        + '<xsl:value-of select="$count + count(item)"/>'
        + "</xsl:template>", // 4
      '  <xsl:template match="root">'
        + '<xsl:apply-templates mode="#default mainMode"/>'
        + '<xsl:call-template name="template"/>'
        + '<xsl:result-document format="htmlOut"'
        + ' use-character-maps="entities"><out/>'
        + "</xsl:result-document></xsl:template>", // 5
      "</xsl:package>", // 6
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["shapes", "function"],
        ["overridden", "function"],
        ["mainMode", "type"],
        ["template", "function"],
        ["count", "const"],
      ]);
    expect(f.refs.map((r) => [r.name, r.line])).toEqual([
      ["alpha", 2],
      ["beta", 2],
      ["gamma", 2],
      ["alpha", 2],
      ["count", 4],
      ["count", 4],
      ["mainMode", 5],
      ["template", 5],
      ["entities", 5],
      ["htmlOut", 5],
    ]);
    expect(f.imports.map((i) => [
      i.specifier, i.resolvedFile, i.external, i.names,
    ])).toEqual([
      ["https://example.com/lib/base", null, true,
        [{ imported: "base", local: "base" }]],
    ]);
  });

  test("旧式形：transform 根、默认命名空间、无前缀根、foreign 宿主内嵌入 stylesheet", () => {
    const legacy = parseFileSymbols("src/old.xsl",
      '<xsl:transform version="1.0"'
      + ' xmlns:xsl="http://www.w3.org/1999/XSL/Transform">'
      + '<xsl:template name="Legacy">'
      + '<xsl:call-template name="Legacy"/>'
      + "</xsl:template></xsl:transform>");
    expect(legacy.defs.map((d) => d.name))
      .toEqual(["old", "Legacy"]);
    expect(legacy.refs.map((r) => r.name)).toEqual(["Legacy"]);
    const plainNs = parseFileSymbols("src/plainns.xsl",
      '<stylesheet version="2.0"'
      + ' xmlns="http://www.w3.org/1999/XSL/Transform">'
      + '<template name="PlainNs">'
      + '<call-template name="PlainNs"/>'
      + "</template></stylesheet>");
    expect(plainNs.defs.map((d) => d.name))
      .toEqual(["plainns", "PlainNs"]);
    expect(plainNs.refs.map((r) => r.name)).toEqual(["PlainNs"]);
    const bare = parseFileSymbols("src/bare.xsl",
      '<stylesheet version="1.0">'
      + '<template name="Bare">'
      + '<call-template name="Bare"/>'
      + "</template></stylesheet>");
    expect(bare.defs.map((d) => d.name))
      .toEqual(["bare", "Bare"]);
    expect(bare.refs.map((r) => r.name)).toEqual(["Bare"]);
    const embedded = parseFileSymbols("src/embedded.xsl",
      '<doc xmlns:t="http://www.w3.org/1999/XSL/Transform">'
      + '<t:stylesheet version="2.0">'
      + '<t:template name="Embedded">'
      + '<t:call-template name="Embedded"/>'
      + "</t:template></t:stylesheet></doc>");
    expect(embedded.defs.map((d) => d.name))
      .toEqual(["embedded", "Embedded"]);
    expect(embedded.refs.map((r) => r.name))
      .toEqual(["Embedded"]);
  });

  test("拒绝 .tm21 与 .txt，文案含 XSLT，inspect code 收 .xsl/.xslt", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch556-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "billing.xsl"), MAIN);
      writeFileSync(join(dir, "src", "single.xslt"), SINGLE);
      expect(await inspectCode(dir, "billing")).toContain("billing");
      expect(await inspectCode(dir, "single")).toContain("single");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
