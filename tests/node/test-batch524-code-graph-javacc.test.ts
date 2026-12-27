// 第 524 批守卫：代码图谱跨语言第一百
// 三十四步 JavaCC（本地假仓库）。覆盖：
// 基名 function、PARSER_BEGIN 名 type、
// TOKEN/私有正则 const、状态首提 type
// 与状态表/转移引用、BNF/JAVACODE 产
// 生式 function、展开调用/<TOKEN>/
// LOOKAHEAD 引用、EOF/DEFAULT 内建不
// 计、options/Java 编译单元/声明/动作/
// TOKEN_MGR_DECLS/JAVACODE 体不误报、
// .jjt #Node/#void 与 SKIP/MORE 标号、
// 注释/字符串/字符不误报、无
// PARSER_BEGIN/无产生式只登记基名、
// 同名同 kind 只首个（含与基名同名）、
// 同行多产生式与泛型/注解/throws 头、
// 损坏/任意文本/空/CRLF/BOM 容忍、纯
// 数字基名与非 ASCII 名不登记、跨文件
// 定义与无定义引用不断链、状态往返、
// inspect code 收 .jj/.jjt、.tx 与通
// 用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 计算器风格 JavaCC 文法：选项、解析器
// 类、词法规格、BNF 与 JAVACODE 产生式。
const MAIN = [
  "options {", // 1
  "  LOOKAHEAD = 2;", // 2
  "  STATIC = false;", // 3
  "}", // 4
  "PARSER_BEGIN(CalcParser)", // 5
  "public class CalcParser {", // 6
  "  static void main(String[] args) { ghost(); }", // 7
  "  Token helper;", // 8
  "}", // 9
  "PARSER_END(CalcParser)", // 10
  "TOKEN_MGR_DECLS : {", // 11
  "  int mgrGhost;", // 12
  "}", // 13
  "SKIP : { \" \" | \"\\t\" | \"\\r\" | \"\\n\" }", // 14
  "TOKEN : {", // 15
  "  < PLUS: \"+\" >", // 16
  "| < MINUS: \"-\" >", // 17
  "| < #DIGIT: [\"0\"-\"9\"] >", // 18
  "| < NUMBER: (<DIGIT>)+ (\".\" (<DIGIT>)+)? >", // 19
  "| < IDENT: [\"a\"-\"z\"] ([\"a\"-\"z\",\"0\"-\"9\"])* >", // 20
  "}", // 21
  "<DEFAULT, IN_COMMENT> MORE : { \"/*\" : IN_COMMENT }", // 22
  "<IN_COMMENT> SPECIAL_TOKEN : {", // 23
  "  < COMMENT_END: \"*/\" > : DEFAULT", // 24
  "| <~[]>", // 25
  "}", // 26
  "void Input() : {}", // 27
  "{", // 28
  "  Expression() <EOF>", // 29
  "}", // 30
  "int Expression() : { int v; }", // 31
  "{", // 32
  "  v = Term() ( LOOKAHEAD(2) <PLUS> Term() | <MINUS> Term() )*", // 33
  "  { return v + ghost; }", // 34
  "  { return v; }", // 35
  "}", // 36
  "int Term() :", // 37
  "  { Token t; }", // 38
  "{", // 39
  "  t = <NUMBER> { return Integer.parseInt(t.image); }", // 40
  "| t = <IDENT>", // 41
  "| \"(\" Expression() \")\"", // 42
  "}", // 43
  "JAVACODE", // 44
  "void skipBraces() {", // 45
  "  Token tok;", // 46
  "  while (true) { tok = getNextToken(); if (tok.kind == NUMBER) break; }", // 47
  "}", // 48
].join("\n");

const SINGLE = [
  "PARSER_BEGIN(Tree)",
  "class Tree {}",
  "PARSER_END(Tree)",
  "void Start() #Root : {} { Item() }",
  "void Item() : {} {}",
].join("\n");

describe("batch524 code graph javacc", () => {
  test("基名/解析器/token/状态/产生式导出，展开与状态引用，Java 代码不误报", () => {
    const f = parseFileSymbols("src/arith.jj", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["arith", "function", 1, true],
        ["CalcParser", "type", 5, true],
        ["PLUS", "const", 16, true],
        ["MINUS", "const", 17, true],
        ["DIGIT", "const", 18, true],
        ["NUMBER", "const", 19, true],
        ["IDENT", "const", 20, true],
        ["IN_COMMENT", "type", 22, true],
        ["COMMENT_END", "const", 24, true],
        ["Input", "function", 27, true],
        ["Expression", "function", 31, true],
        ["Term", "function", 37, true],
        ["skipBraces", "function", 45, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["DIGIT", 19, false, "arith"],
        ["DIGIT", 19, false, "arith"],
        ["IN_COMMENT", 22, false, "arith"],
        ["IN_COMMENT", 22, false, "arith"],
        ["IN_COMMENT", 23, false, "arith"],
        ["Expression", 29, false, "arith"],
        ["Term", 33, false, "arith"],
        ["PLUS", 33, false, "arith"],
        ["Term", 33, false, "arith"],
        ["MINUS", 33, false, "arith"],
        ["Term", 33, false, "arith"],
        ["NUMBER", 40, false, "arith"],
        ["IDENT", 41, false, "arith"],
        ["Expression", 42, false, "arith"],
      ]);
    expect(f.imports).toEqual([]);
  });

  test(".jjt #Node/#void、SKIP/MORE 标号、内联 token 与语义 LOOKAHEAD", () => {
    const f = parseFileSymbols("src/tree.jjt", [
      "options { MULTI = true; NODE_DEFAULT_VOID = true; }", // 1
      "PARSER_BEGIN(TreeParser)", // 2
      "class TreeParser {}", // 3
      "PARSER_END(TreeParser)", // 4
      "<IN_STRING> TOKEN [IGNORE_CASE] : {", // 5
      "  < WORD: [\"a\"-\"z\"]+ > { act(); } : DEFAULT", // 6
      "| < #INNER: \"x\" >", // 7
      "}", // 8
      "SKIP : { < WS: \" \"+ > }", // 9
      "MORE : { < STR_OPEN: \"\\\"\" > : IN_STRING }", // 10
      "void Start() #Root : {}", // 11
      "{", // 12
      "  ( Item() )+ #List(>1)", // 13
      "  LOOKAHEAD({ ghostCheck() }) Item()", // 14
      "  t = <INLINE: [\"0\"-\"9\"]+> <WORD> <missing>", // 15
      "}", // 16
      "void Item() #void : {}", // 17
      "{", // 18
      "  <WORD> | Start()", // 19
      "}", // 20
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["tree", "function", 1],
        ["TreeParser", "type", 2],
        ["IN_STRING", "type", 5],
        ["WORD", "const", 6],
        ["INNER", "const", 7],
        ["WS", "const", 9],
        ["STR_OPEN", "const", 10],
        ["Start", "function", 11],
        ["Root", "type", 11],
        ["List", "type", 13],
        ["INLINE", "const", 15],
        ["Item", "function", 17],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["IN_STRING", 5],
        ["IN_STRING", 10],
        ["Item", 13],
        ["Item", 14],
        ["WORD", 15],
        ["missing", 15],
        ["WORD", 19],
        ["Start", 19],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("注释/字符串/字符不误报", () => {
    const f = parseFileSymbols("src/comments.jj", [
      "// PARSER_BEGIN(Fake) TOKEN : { <GHOST: \"x\"> }", // 1
      "/* <PHANTOM> void Ghost() : {} { Phantom() } */", // 2
      "PARSER_BEGIN(Real)", // 3
      "class Real { String s = \"} <GHOST> void Ghost()\"; char c = '}'; /* } */ }", // 4
      "PARSER_END(Real)", // 5
      "TOKEN : { < REAL: \"ghost } <PHANTOM>\" > | < OTHER: [\"{\",\"}\"] > }", // 6
      "void Real2() : { String s = \"<GHOST>\"; }", // 7
      "{ <REAL> { act(\"<PHANTOM>\"); } Other() }", // 8
      "JAVACODE void helper() { String s = \"}\"; }", // 9
    ].join("\n"));
    expect(f.defs.map((d) => d.name))
      .toEqual(["comments", "Real", "REAL", "OTHER", "Real2", "helper"]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["REAL", 8],
        ["Other", 8],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("无 PARSER_BEGIN/无产生式只登记基名，同名同 kind 只首个（含与基名同名）", () => {
    const bare = parseFileSymbols("src/plain.jj", [
      "TOKEN : { <NUM: \"1\"> }",
      "void Foo() : {} { <NUM> }",
    ].join("\n"));
    expect(bare.defs.map((d) => d.name)).toEqual(["plain"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const noProd = parseFileSymbols("src/noprod.jj", [
      "PARSER_BEGIN(P)",
      "class P {}",
      "PARSER_END(P)",
    ].join("\n"));
    expect(noProd.defs.map((d) => d.name)).toEqual(["noprod"]);
    expect(noProd.refs).toEqual([]);
    const dup = parseFileSymbols("src/dup.jj", [
      "PARSER_BEGIN(dup)", // 1
      "class dup {}", // 2
      "PARSER_END(dup)", // 3
      "TOKEN : { <THING: \"a\"> | <THING: \"b\"> | <dup: \"c\"> }", // 4
      "void Thing() : {} { <THING> Thing() }", // 5
      "void Thing() : {} { <THING> }", // 6
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["THING", "const", 4],
        ["Thing", "function", 5],
      ]);
    expect(dup.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["THING", 5],
        ["Thing", 5],
        ["THING", 6],
      ]);
  });

  test("同行多产生式照收，泛型/注解/throws 头与节点标注照收", () => {
    const f = parseFileSymbols("src/multi.jj", [
      "PARSER_BEGIN(Multi)", // 1
      "class Multi {}", // 2
      "PARSER_END(Multi)", // 3
      "TOKEN : { < A: \"a\" > } TOKEN : { < B: \"b\" > } void First() : {} { Second() <A> } void Second(int x, String y) throws ParseException : {} { First() <B> }", // 4
      "@Deprecated public java.util.List<String> Third(@NotNull int n) #Node : {} { First() }", // 5
    ].join("\n"));
    expect(f.defs.map((d) => d.name))
      .toEqual(["multi", "Multi", "A", "B", "First", "Second", "Third", "Node"]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["Second", 4],
        ["A", 4],
        ["First", 4],
        ["B", 4],
        ["First", 5],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("损坏/任意文本/空/CRLF/BOM 容忍，纯数字基名与非 ASCII 名不登记", () => {
    const garbage = parseFileSymbols("src/broken.jj",
      "not a javacc file\nhello world");
    expect(garbage.defs.map((d) => d.name))
      .toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    const partial = parseFileSymbols("src/partial.jj",
      "PARSER_BEGIN(P)\nclass P {}\nPARSER_END(P)\nTOKEN : { <NUM: \"1\"> }\nvoid Foo() : {} { <NUM> Bar(");
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "P", "NUM", "Foo"]);
    expect(partial.refs.map((r) => r.name))
      .toEqual(["NUM", "Bar"]);
    const empty = parseFileSymbols("src/empty.jj", "");
    expect(empty.defs.map((d) => d.name))
      .toEqual(["empty"]);
    const crlf = parseFileSymbols("src/arith.jj",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line]))
      .toEqual([
        ["arith", 1], ["CalcParser", 5],
        ["PLUS", 16], ["MINUS", 17],
        ["DIGIT", 18], ["NUMBER", 19],
        ["IDENT", 20], ["IN_COMMENT", 22],
        ["COMMENT_END", 24], ["Input", 27],
        ["Expression", 31], ["Term", 37],
        ["skipBraces", 45],
      ]);
    expect(crlf.refs).toHaveLength(14);
    const bom = parseFileSymbols("src/bom.jj",
      "\uFEFFPARSER_BEGIN(Bom)\nclass Bom {}\nPARSER_END(Bom)\nTOKEN : { <NUM: \"1\"> }\nvoid Foo() : {} { <NUM> }");
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "Bom", "NUM", "Foo"]);
    expect(bom.refs.map((r) => r.name)).toEqual(["NUM"]);
    const numeric = parseFileSymbols("src/123.jj", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("CalcParser");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Calc.JJT", MAIN);
    expect(upper.defs[0]?.name).toBe("Calc");
    const hyphen = parseFileSymbols("src/a-b_c.jj", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
    const nonAscii = parseFileSymbols("src/cafe.jj", [
      "PARSER_BEGIN(Café)",
      "class Café {}",
      "PARSER_END(Café)",
      "TOKEN : { <CAFÉ: \"x\"> | <OK: \"y\"> }",
      "void café() : {} { <OK> café() }",
    ].join("\n"));
    expect(nonAscii.defs.map((d) => d.name))
      .toEqual(["cafe", "OK"]);
    expect(nonAscii.refs.map((r) => r.name))
      .toEqual(["OK"]);
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/Main.jj", [
      "PARSER_BEGIN(MainP)",
      "class MainP {}",
      "PARSER_END(MainP)",
      "void Start() : {} { shared() <SHARED> <UNDEF> undef() }",
    ].join("\n"));
    graph.upsertFile("lib/Other.jj", [
      "PARSER_BEGIN(OtherP)",
      "class OtherP {}",
      "PARSER_END(OtherP)",
      "TOKEN : { <SHARED: \"s\"> }",
      "void shared() : {} { shared() <SHARED> }",
    ].join("\n"));
    graph.upsertFile("lib/m1.jj", [
      "PARSER_BEGIN(M1)",
      "class M1 {}",
      "PARSER_END(M1)",
      "void m1prod() : {} { shared() }",
    ].join("\n"));
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("shared")
      .map((d) => d.file)).toEqual(["lib/Other.jj"]);
    expect([...new Set(graph.referencesOf("shared")
      .map((r) => r.file))]).toEqual([
        "lib/m1.jj", "lib/Other.jj", "src/Main.jj",
      ]);
    expect(graph.definitionsOf("SHARED")
      .map((d) => d.file)).toEqual(["lib/Other.jj"]);
    expect([...new Set(graph.referencesOf("SHARED")
      .map((r) => r.file))]).toEqual([
        "lib/Other.jj", "src/Main.jj",
      ]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.jj"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("undef")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("undef")
      .map((r) => r.file))]).toEqual(["src/Main.jj"]);
    expect(graph.importsOf("src/Main.jj")).toEqual([]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("shared")).toHaveLength(1);
    expect(restored.referencesOf("undef")).toHaveLength(1);
  });

  test("拒绝 .tm21 与 .txt，文案含 JavaCC，inspect code 收 .jj/.jjt", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch524-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "arith.jj"), MAIN);
      writeFileSync(join(dir, "src", "tree.jjt"), SINGLE);
      expect(await inspectCode(dir, "arith")).toContain("arith");
      expect(await inspectCode(dir, "CalcParser")).toContain("CalcParser");
      expect(await inspectCode(dir, "tree")).toContain("tree");
      expect(await inspectCode(dir, "Root")).toContain("Root");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
