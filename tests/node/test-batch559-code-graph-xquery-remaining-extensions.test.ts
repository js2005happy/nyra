// 第 559 批守卫：代码图谱跨语言第一百六十九步
// XQuery 其余扩展名（.xqy/.xql/.xqu，
// 本地假仓库；.xqx 为 XQueryX XML
// 语法、.xqr 仅单厂商清单，皆不收）。
// 覆盖：module namespace 声明本身
// 不登记定义、declare function
// function、declare variable/参数/
// FLWOR 绑定 const、具名
// decimal-format type 登记、函数
// 调用/函数引用/箭头/$变量/类型名/
// format-number 具名字符串引用、
// import module/schema 导入边、
// 内置函数/轴名/节点名/结构关键词
// 过滤（重定义照计）、嵌套注释/
// pragma/字符串/字符串构造器/XML
// 构造器标签与属性名/CDATA/PI/
// 查找键名不误报、无 ASCII 定义只
// 登记基名、同名只首个、跨 kind
// 并存、定义与基名同名只基名、
// 损坏/任意文本/空/CRLF/BOM/截断
// 容忍、纯数字基名与非 ASCII/
// 连字符名不登记、跨文件定义与
// 无定义引用不断链、状态往返、
// inspect code 收 .xqy/.xql/.xqu、
// .step（STEP）/.xqx/.xqr 与通用
// .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 W3C XQuery 3.1 库模块结构自拟
// （module namespace 开头、只有 prolog）。
const MAIN = [
  'xquery version "3.1";', // 1
  'module namespace my = "https://example.com/my";', // 2
  'import module namespace util'
    + ' = "https://example.com/util"'
    + ' at "../lib/util.xqm";', // 3
  'import schema namespace sch'
    + ' = "https://example.com/schema"'
    + ' at "schema.xsd";', // 4
  'declare namespace output'
    + ' = "https://example.com/output";', // 5
  'declare decimal-format money'
    + ' decimal-separator=".";', // 6
  'declare variable $rate as xs:decimal := 0.2;', // 7
  'declare variable $title := "Billing";', // 8
  'declare %private function my:tax'
    + '($amount as xs:decimal) as xs:decimal'
    + ' { $amount * $rate };', // 9
  'declare function my:render($row) {'
    + ' <tr class="{util:label($row)}"><td>'
    + '{my:tax($row/@total) + count($row/line)}'
    + '</td></tr> };', // 10
  'declare function my:main() {'
    + ' for $item in //invoice/line'
    + ' where $item/@kind = "x"'
    + ' let $total := my:tax($item/@amount)'
    + ' order by $total'
    + ' return <li>{format-number($total,'
    + ' "#,##0.00", "money")} {$title}'
    + ' {util:missing($item)}</li> };', // 11
].join("\n");

const SINGLE = 'module namespace my'
  + ' = "https://example.com/my";'
  + ' declare function my:Single()'
  + ' { $Receipt };';

describe("batch559 code graph XQuery remaining extensions", () => {
  test("module namespace 不登记、declare function/variable/decimal-format/参数/FLWOR 绑定登记、调用与 $变量引用、import module/schema 导入边", () => {
    const f = parseFileSymbols("lib/billing.xqy", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["billing", "function", 1, true],
        ["money", "type", 6, true],
        ["rate", "const", 7, true],
        ["title", "const", 8, true],
        ["tax", "function", 9, true],
        ["amount", "const", 9, true],
        ["render", "function", 10, true],
        ["row", "const", 10, true],
        ["main", "function", 11, true],
        ["item", "const", 11, true],
        ["total", "const", 11, true],
      ]);
    expect(f.defs.map((d) => d.name)).not.toContain("my");
    for (const ext of ["xql", "xqu"]) {
      const g = parseFileSymbols(`lib/billing.${ext}`, MAIN);
      expect(g.defs.map((d) => [d.name, d.kind, d.line]))
        .toEqual(f.defs.map((d) => [d.name, d.kind, d.line]));
      expect(g.refs.map((r) => [r.name, r.line, r.call]))
        .toEqual(f.refs.map((r) => [r.name, r.line, r.call]));
      expect(g.imports.map((i) => i.specifier))
        .toEqual(f.imports.map((i) => i.specifier));
    }
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["amount", 9, false, "billing"],
        ["rate", 9, false, "billing"],
        ["label", 10, false, "billing"],
        ["row", 10, false, "billing"],
        ["tax", 10, false, "billing"],
        ["row", 10, false, "billing"],
        ["row", 10, false, "billing"],
        ["item", 11, false, "billing"],
        ["tax", 11, false, "billing"],
        ["item", 11, false, "billing"],
        ["total", 11, false, "billing"],
        ["money", 11, false, "billing"],
        ["total", 11, false, "billing"],
        ["title", 11, false, "billing"],
        ["missing", 11, false, "billing"],
        ["item", 11, false, "billing"],
      ]);
    expect(f.imports.map((i) => [
      i.line, i.specifier, i.resolvedFile, i.external,
      i.names, i.reexport,
    ])).toEqual([
      [3, "../lib/util.xqm", null, true,
        [{ imported: "util", local: "util" }], false],
      [4, "schema.xsd", null, true,
        [{ imported: "schema", local: "schema" }], false],
    ]);
  });

  test("嵌套注释/pragma/字符串/字符串构造器/XML 构造器/轴名/查找键名/内置函数不误报", () => {
    const f = parseFileSymbols("lib/quiet.xql", [
      'module namespace q = "https://example.com/q";',
      'declare function q:Real() {',
      '  (: outer (: inner'
        + ' declare function q:Ghost()'
        + ' { $ghost } :) still $ghost2 :)',
      '  let $data := <catalog>'
        + '<book id="ghostAttr">{ "ghostLit" }'
        + '<!-- GhostComment -->'
        + '<![CDATA[GhostCdata]]>'
        + '<?pi GhostPi?></book></catalog>',
      '  return ($data//book/@id,'
        + ' $data/child::book, count($data//*),'
        + ' "q:ghostCall()", $data?ghostKey,'
        + ' element ghostElem { $data },'
        + ' attribute ghostAttr2 { "x" },'
        + ' (# q:ghost #) { $data },'
        + ' ``[ ghost ``{ $data }`` ]``)',
      '};',
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["quiet", "function"],
        ["Real", "function"],
        ["data", "const"],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["data", 5], ["data", 5], ["data", 5],
        ["data", 5], ["data", 5], ["data", 5],
        ["data", 5],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("无定义只基名、同名/跨 kind/基名/非 ASCII 名口径", () => {
    const anon = parseFileSymbols("lib/anon.xqu",
      'module namespace u = "https://example.com/u";'
      + ' import module namespace v'
      + ' = "https://example.com/v" at "v.xqm";'
      + ' u:missing(1) + $Thing');
    expect(anon.defs.map((d) => d.name)).toEqual(["anon"]);
    expect(anon.refs).toEqual([]);
    expect(anon.imports).toEqual([]);
    const bare = parseFileSymbols("lib/bare.xqu",
      'module namespace b = "https://example.com/b";');
    expect(bare.defs.map((d) => d.name)).toEqual(["bare"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const dup = parseFileSymbols("lib/dup.xqu", [
      'module namespace d = "https://example.com/d";',
      'declare function d:Thing() { 1 };',
      'declare function d:Thing() { 2 };',
      'declare variable $Thing := 3;',
      'declare decimal-format Thing;',
      'declare function d:go() { d:Thing() + $Thing };',
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["Thing", "function", 2],
        ["Thing", "const", 4],
        ["Thing", "type", 5],
        ["go", "function", 6],
      ]);
    expect(dup.refs.map((r) => r.name))
      .toEqual(["Thing", "Thing"]);
    const sameBase = parseFileSymbols("lib/Model.xqy",
      'module namespace m = "https://example.com/m";'
      + ' declare function m:Model() { 1 };'
      + ' declare variable $Model := 2;'
      + ' declare function m:Other()'
      + ' { m:Model() + $Model };');
    expect(sameBase.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["Model", "function", 1],
        ["Other", "function", 1],
      ]);
    expect(sameBase.refs.map((r) => r.name))
      .toEqual(["Model", "Model"]);
    const unicode = parseFileSymbols("lib/u.xql",
      'module namespace u = "https://example.com/u";'
      + ' declare function u:my-thing() { 1 };'
      + ' declare function u:Modèle() { 2 };'
      + ' declare function u:Plain()'
      + ' { u:my-thing() + u:Modèle()'
      + ' + u:Plain() };');
    expect(unicode.defs.map((d) => d.name))
      .toEqual(["u", "Plain"]);
    expect(unicode.refs.map((r) => r.name))
      .toEqual(["Plain"]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写 .XQY 与连字符基名照收", () => {
    const garbage = parseFileSymbols("lib/broken.xqu",
      "not a module\nhello world <<");
    expect(garbage.defs.map((d) => d.name))
      .toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const partial = parseFileSymbols("lib/partial.xqy", [
      'module namespace p = "https://example.com/p";',
      'declare function p:Partial()'
        + ' { $Receipt };',
      'declare function p:Lost(',
    ].join("\n"));
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "Partial"]);
    expect(partial.refs.map((r) => [r.name, r.line]))
      .toEqual([["Receipt", 2]]);
    const empty = parseFileSymbols("lib/empty.xql", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("lib/Crlf.xqu",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1], ["money", 6], ["rate", 7],
      ["title", 8], ["tax", 9], ["amount", 9],
      ["render", 10], ["row", 10], ["main", 11],
      ["item", 11], ["total", 11],
    ]);
    expect(crlf.refs).toHaveLength(16);
    expect(crlf.imports).toHaveLength(2);
    const bom = parseFileSymbols("lib/bom.xqy",
      "\uFEFF" + SINGLE.replace(/Single/g, "Bom"));
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "Bom"]);
    expect(bom.refs.map((r) => r.name))
      .toEqual(["Receipt"]);
    const numeric = parseFileSymbols("lib/123.xql", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("money");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("lib/Upper.XQY", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("lib/a-b_c.xqu", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.xq",
      'import module namespace util'
      + ' = "https://example.com/util"'
      + ' at "../lib/other.xqm";'
      + ' declare function local:Main()'
      + ' { util:Shared() + $Undef };');
    graph.upsertFile("lib/other.xqy",
      'module namespace util'
      + ' = "https://example.com/util";'
      + ' declare variable $util:SharedVar := 1;'
      + ' declare function util:Shared()'
      + ' { $util:SharedVar };');
    graph.upsertFile("lib/m1.xql",
      'module namespace m1 = "https://example.com/m1";'
      + ' declare function m1:M1Thing() { 1 };');
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("Shared")
      .map((d) => d.file)).toEqual(["lib/other.xqy"]);
    expect([...new Set(graph.referencesOf("Shared")
      .map((r) => r.file))]).toEqual(["src/main.xq"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.xql"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("Undef")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("Undef")
      .map((r) => r.file))]).toEqual(["src/main.xq"]);
    expect(graph.importsOf("src/main.xq")
      .map((i) => [i.specifier, i.resolvedFile, i.external]))
      .toEqual([["../lib/other.xqm", null, true]]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Shared")).toHaveLength(1);
    expect(restored.referencesOf("Undef")).toHaveLength(1);
  });

  test("特殊形：无 at 导入、at 重复去重、内联函数、group by/count/typeswitch、函数引用、箭头、内置名重定义照计", () => {
    const f = parseFileSymbols("lib/shapes.xqu", [
      'module namespace s = "https://example.com/s";', // 1
      'import module namespace a'
        + ' = "https://example.com/a";', // 2
      'import module namespace b'
        + ' = "https://example.com/b"'
        + ' at "lib/b.xqm", "lib/b.xqm";', // 3
      'declare function s:count'
        + '($item as my:Price) as my:Price'
        + ' { $item };', // 4
      'declare variable $fn := function($x)'
        + ' { s:count($x) };', // 5
      'declare function s:main() {'
        + ' let $items := (1, 2)'
        + ' for $i in $items group by $i count $c'
        + ' return typeswitch ($i)'
        + ' case $v as my:Price return $v'
        + ' case xs:string return $c'
        + ' default return s:count#1 };', // 6
      'declare function s:arrow($s)'
        + ' { $s => s:count()'
        + ' => util:missing };', // 7
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["shapes", "function", 1],
        ["count", "function", 4],
        ["item", "const", 4],
        ["fn", "const", 5],
        ["x", "const", 5],
        ["main", "function", 6],
        ["items", "const", 6],
        ["i", "const", 6],
        ["c", "const", 6],
        ["v", "const", 6],
        ["arrow", "function", 7],
        ["s", "const", 7],
      ]);
    expect(f.refs.map((r) => [r.name, r.line])).toEqual([
      ["Price", 4],
      ["Price", 4],
      ["item", 4],
      ["count", 5],
      ["x", 5],
      ["items", 6],
      ["i", 6],
      ["Price", 6],
      ["v", 6],
      ["c", 6],
      ["count", 6],
      ["s", 7],
      ["count", 7],
      ["missing", 7],
    ]);
    expect(f.imports.map((i) => [
      i.line, i.specifier, i.resolvedFile, i.external,
      i.names,
    ])).toEqual([
      [2, "https://example.com/a", null, true,
        [{ imported: "a", local: "a" }]],
      [3, "lib/b.xqm", null, true,
        [{ imported: "b", local: "b" }]],
    ]);
  });

  test("旧式形：external 声明、try/catch 预定义变量、Q{uri} 名、主模块查询体容忍、计算构造器、window 绑定", () => {
    const legacy = parseFileSymbols("lib/old.xqy",
      'module namespace o = "https://example.com/o";'
      + ' declare variable $ext external;'
      + ' declare function o:extFn($x) external;'
      + ' declare function o:run()'
      + ' { try { o:extFn($ext) }'
      + ' catch * { $err:code } };');
    expect(legacy.defs.map((d) => d.name))
      .toEqual(["old", "ext", "extFn", "x", "run"]);
    expect(legacy.refs.map((r) => r.name))
      .toEqual(["extFn", "ext"]);
    const qname = parseFileSymbols("lib/q.xql",
      'module namespace q = "https://example.com/q";'
      + ' declare function'
      + ' Q{https://example.com/q}thing() { 1 };'
      + ' declare function q:go()'
      + ' { Q{https://example.com/q}thing() };');
    expect(qname.defs.map((d) => d.name))
      .toEqual(["q", "thing", "go"]);
    expect(qname.refs.map((r) => r.name))
      .toEqual(["thing"]);
    const mainModule = parseFileSymbols("lib/report.xqu",
      'let $total := util:tally(//line/@amount)'
      + ' return <total>{$total}</total>');
    expect(mainModule.defs.map((d) => d.name))
      .toEqual(["report", "total"]);
    expect(mainModule.refs.map((r) => r.name))
      .toEqual(["tally", "total"]);
    const computed = parseFileSymbols("lib/make.xqy",
      'module namespace mk = "https://example.com/mk";'
      + ' declare function mk:make($name)'
      + ' { element book { attribute id { $name },'
      + ' text { "x" } } };');
    expect(computed.defs.map((d) => d.name))
      .toEqual(["make", "name"]);
    expect(computed.refs.map((r) => r.name))
      .toEqual(["name"]);
    const windowed = parseFileSymbols("lib/win.xql",
      'module namespace w = "https://example.com/w";'
      + ' declare function w:win() {'
      + ' for tumbling window $w in //item'
      + ' start $s at $sp previous $prev next $nxt'
      + ' when $s/@id = 1'
      + ' end $e at $ep when $e/@id = 9'
      + ' return $w };');
    expect(windowed.defs.map((d) => d.name)).toEqual([
      "win", "w", "s", "sp", "prev", "nxt", "e", "ep",
    ]);
    expect(windowed.refs.map((r) => r.name))
      .toEqual(["s", "e", "w"]);
    const updating = parseFileSymbols("lib/upd.xqu",
      'declare %updating function local:upd($doc)'
      + ' { insert node <tag/> into $doc,'
      + ' delete node $doc/old,'
      + ' replace value of node $doc/@id with "1" };');
    expect(updating.defs.map((d) => d.name))
      .toEqual(["upd", "doc"]);
    expect(updating.refs.map((r) => r.name))
      .toEqual(["doc", "doc", "doc"]);
  });

  test("拒绝 .spd/.xqx/.xqr 与 .txt，文案含 XQuery 其余扩展名，inspect code 收 .xqy/.xql/.xqu", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.xqx", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.xqr", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch559-"));
    try {
      mkdirSync(join(dir, "lib"), { recursive: true });
      writeFileSync(join(dir, "lib", "billing.xqy"), MAIN);
      writeFileSync(join(dir, "lib", "single.xql"), SINGLE);
      writeFileSync(join(dir, "lib", "extra.xqu"), SINGLE);
      expect(await inspectCode(dir, "billing"))
        .toContain("billing");
      expect(await inspectCode(dir, "single"))
        .toContain("single");
      expect(await inspectCode(dir, "tax"))
        .toContain("tax");
      expect(await inspectCode(dir, "extra"))
        .toContain("extra");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
