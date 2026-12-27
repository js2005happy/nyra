// 第 528 批守卫：代码图谱跨语言第一百
// 三十八步 JFlex（本地假仓库）。覆
// 盖：基名 function、宏名 const、
// 状态名 type、宏展开/状态前缀/状
// 态组/yybegin 引用、YYINITIAL 内
// 建不计与重声明后照计、用户代码/
// 代码块/动作 Java/字符串/字符类/
// 注释（可嵌套）不误报、选项参数不
// 登记、%include 导入边、无 %% 或
// 无声明只登记基名、同名同 kind 只
// 首个（含与基名同名）、落穿/前瞻/
// 同行状态组、损坏/任意文本/空/
// CRLF/BOM 容忍、纯数字基名与非
// ASCII 名不登记、跨文件定义与无
// 定义引用不断链、状态往返、
// inspect code 收 .jflex、.tx 与通
// 用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 计算器风格 JFlex 定义：用户代码、
// 选项、代码块、状态、宏、include
// 与规则（含状态组与 <<EOF>>）。
const MAIN = [
  "package org.example;", // 1
  "import java.util.List;", // 2
  "%%", // 3
  "%class Lexer", // 4
  "%public", // 5
  "%unicode", // 6
  "%line", // 7
  "%column", // 8
  "%type Symbol", // 9
  "%implements Scanner", // 10
  "%extends BaseLexer", // 11
  "%function nextToken", // 12
  "%cup", // 13
  "%{", // 14
  "  private int helperField;", // 15
  "  void helperMethod() { yybegin(GHOST); }", // 16
  "%}", // 17
  "%init{", // 18
  "  yybegin(GHOSTINIT);", // 19
  "%init}", // 20
  "%state NORMAL", // 21
  "%xstate STRING, COMMENT", // 22
  "%s INCLUSIVE", // 23
  "%x EXCLUSIVE", // 24
  "Digit = [0-9]", // 25
  "Letter = [a-zA-Z_]", // 26
  "Ident = {Letter}({Letter}|{Digit})*", // 27
  "WhiteSpace = [ \\t\\f]", // 28
  "Number = {Digit}+(\\.{Digit}+)?", // 29
  "CommentStart = \"/*\"", // 30
  "FakeMacro = \"{NotReal}\"", // 31
  "%include \"shared.jflex\"", // 32
  "%%", // 33
  "<YYINITIAL> {Ident} { return symbol(sym.IDENT); }", // 34
  "<YYINITIAL, NORMAL> {Number} { yybegin(STRING); return num(); }", // 35
  "\\\" { yybegin(STRING); }", // 36
  "<STRING> {", // 37
  "  \\\" { yybegin(YYINITIAL); }", // 38
  "  [^\"\\\\]+ { append(yytext()); }", // 39
  "  \\\\. { append(yytext()); }", // 40
  "}", // 41
  "<COMMENT> \"*/\" { yybegin(NORMAL); }", // 42
  "{WhiteSpace}+ { /* ignore {Fake} yybegin(GHOST2) */ }", // 43
  "\"//\" .* { return comment(); }", // 44
  "<<EOF>> { return eof(); }", // 45
  "[^] { throw new Error(\"bad {Fake} yybegin(GHOST3)\"); }", // 46
].join("\n");

const SINGLE = [
  "%%",
  "%class Single",
  "%unicode",
  "Word = [a-z]+",
  "%%",
  "{Word} { return word(); }",
].join("\n");

describe("batch528 code graph jflex", () => {
  test("基名/宏/状态导出，展开/前缀/状态组/yybegin 引用，选项参数与代码块不误报", () => {
    const f = parseFileSymbols("src/lexer.jflex", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["lexer", "function", 1, true],
        ["NORMAL", "type", 21, true],
        ["STRING", "type", 22, true],
        ["COMMENT", "type", 22, true],
        ["INCLUSIVE", "type", 23, true],
        ["EXCLUSIVE", "type", 24, true],
        ["Digit", "const", 25, true],
        ["Letter", "const", 26, true],
        ["Ident", "const", 27, true],
        ["WhiteSpace", "const", 28, true],
        ["Number", "const", 29, true],
        ["CommentStart", "const", 30, true],
        ["FakeMacro", "const", 31, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["Letter", 27, false, "lexer"],
        ["Letter", 27, false, "lexer"],
        ["Digit", 27, false, "lexer"],
        ["Digit", 29, false, "lexer"],
        ["Digit", 29, false, "lexer"],
        ["Ident", 34, false, "lexer"],
        ["NORMAL", 35, false, "lexer"],
        ["Number", 35, false, "lexer"],
        ["STRING", 35, false, "lexer"],
        ["STRING", 36, false, "lexer"],
        ["STRING", 37, false, "lexer"],
        ["COMMENT", 42, false, "lexer"],
        ["NORMAL", 42, false, "lexer"],
        ["WhiteSpace", 43, false, "lexer"],
      ]);
    expect(f.imports).toEqual([{
      file: "src/lexer.jflex",
      line: 32,
      specifier: "shared.jflex",
      resolvedFile: null,
      external: true,
      names: [{ imported: "shared", local: "shared" }],
      reexport: false,
    }]);
  });

  test("选项全表不登记，YYINITIAL 重声明后照计，规则段 %include", () => {
    const f = parseFileSymbols("src/opts.jflex", [
      "%%", // 1
      "%class Foo", // 2
      "%char", // 3
      "%integer", // 4
      "%intwrap", // 5
      "%charwrap", // 6
      "%notunix", // 7
      "%7bit", // 8
      "%caseless", // 9
      "%buffer 1024", // 10
      "%pack", // 11
      "%apiprivate", // 12
      "%debug", // 13
      "%standalone", // 14
      "%scanerror MyError", // 15
      "%warn-unused", // 16
      "%quiet", // 17
      "%verbose", // 18
      "%dump", // 19
      "%time", // 20
      "%noinputstreamctor", // 21
      "%byaccj", // 22
      "%eofclose", // 23
      "%token_size_limit 4096", // 24
      "%cupsym MySym", // 25
      "%initthrow MyInitError", // 26
      "%eofthrow MyEofError", // 27
      "%yylexthrow MyLexError", // 28
      "%eof{ yybegin(GHOSTEOF); %eof}", // 29
      "%state YYINITIAL, A", // 30
      "Macro = \\p{Letter} [:digit:] {Other} [ {Inner} ]", // 31
      "%%", // 32
      "<YYINITIAL> {Macro} { yybegin(A); }", // 33
      "<A> x { yybegin(YYINITIAL); }", // 34
      "%include \"rules.inc\"", // 35
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["opts", "function", 1],
        ["YYINITIAL", "type", 30],
        ["A", "type", 30],
        ["Macro", "const", 31],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["Other", 31],
        ["Inner", 31],
        ["YYINITIAL", 33],
        ["Macro", 33],
        ["A", 33],
        ["A", 34],
        ["YYINITIAL", 34],
      ]);
    expect(f.imports.map((x) => [x.specifier, x.line, x.external]))
      .toEqual([["rules.inc", 35, true]]);
  });

  test("嵌套注释、字符串与字符类不误报", () => {
    const f = parseFileSymbols("src/comments.jflex", [
      "/*", // 1
      "%%", // 2
      "/* nested", // 3
      "%%", // 4
      "*/", // 5
      "%%", // 6
      "*/", // 7
      "package x;", // 8
      "%%", // 9
      "/* %state GHOST", // 10
      "   /* nested */ %xstate GHOST2 */", // 11
      "%state REAL", // 12
      "// %xstate GHOST3", // 13
      "Macro = \"/*\" {Real} // {Ghost}", // 14
      "Fake = [/*] {Real}", // 15
      "%{", // 16
      "  String s = \"{Ghost}\"; void m() { yybegin(GHOST); }", // 17
      "%}", // 18
      "%%", // 19
      "<REAL> \"/*\" { yybegin(REAL); } // yybegin(GHOST)", // 20
      "<REAL> [\"] { }", // 21
      "// <GHOST> {Ghost} { yybegin(GHOST); }", // 22
      "<REAL> {Macro} { String t = \"} yybegin(GHOST)\"; char c = '}'; yybegin(REAL); }", // 23
    ].join("\n"));
    expect(f.defs.map((d) => d.name))
      .toEqual(["comments", "REAL", "Macro", "Fake"]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["Real", 14],
        ["Real", 15],
        ["REAL", 20],
        ["REAL", 20],
        ["REAL", 21],
        ["REAL", 23],
        ["Macro", 23],
        ["REAL", 23],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("无 %% 或无声明只登记基名，同名同 kind 只首个（含与基名同名）", () => {
    const bare = parseFileSymbols("src/plain.jflex",
      "package x;\n%class Foo\n%state GHOST");
    expect(bare.defs.map((d) => d.name)).toEqual(["plain"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const noDecl = parseFileSymbols("src/empty2.jflex",
      "%%\n%class Foo\n%unicode\n%%\n");
    expect(noDecl.defs.map((d) => d.name)).toEqual(["empty2"]);
    expect(noDecl.refs).toEqual([]);
    const garbage = parseFileSymbols("src/junk.jflex",
      "hello world\n%%\nfoo bar baz\n%%\n???\n");
    expect(garbage.defs.map((d) => d.name)).toEqual(["junk"]);
    expect(garbage.refs).toEqual([]);
    const dup = parseFileSymbols("src/dup.jflex", [
      "%%", // 1
      "%state dup, Thing, Thing", // 2
      "Thing = [a]", // 3
      "Thing = [b] {Thing}", // 4
      "dup = [c]", // 5
      "%%", // 6
      "{Thing} { yybegin(Thing); }", // 7
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["Thing", "type", 2],
        ["Thing", "const", 3],
      ]);
    expect(dup.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["Thing", 4],
        ["Thing", 7],
        ["Thing", 7],
      ]);
  });

  test("落穿、前瞻、行首锚、同行状态组与未声明引用照收", () => {
    const f = parseFileSymbols("src/multi.jflex", [
      "%%", // 1
      "%xstate A B", // 2
      "Digit = [0-9]", // 3
      "%%", // 4
      "<A,B> {Digit}+ / {Digit} { yybegin(A); } <B> \"x\" |", // 5
      "<B> \"y\" { yybegin(B); }", // 6
      "^ {Digit} { }", // 7
      "<<EOF>> { }", // 8
      "<A> { {Digit} { yybegin(B); } \"z\" { } }", // 9
      "{Missing} { }", // 10
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["multi", "function"],
        ["A", "type"],
        ["B", "type"],
        ["Digit", "const"],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["A", 5],
        ["B", 5],
        ["Digit", 5],
        ["Digit", 5],
        ["A", 5],
        ["B", 5],
        ["B", 6],
        ["B", 6],
        ["Digit", 7],
        ["A", 9],
        ["Digit", 9],
        ["B", 9],
        ["Missing", 10],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("损坏/任意文本/空/CRLF/BOM 容忍，纯数字基名与非 ASCII 名不登记", () => {
    const partial = parseFileSymbols("src/partial.jflex",
      "%%\n%state A\nMacro = {Missing}\n%%\n<A> {Macro} { yybegin(A);");
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "A", "Macro"]);
    expect(partial.refs.map((r) => r.name))
      .toEqual(["Missing", "A", "Macro", "A"]);
    const empty = parseFileSymbols("src/empty.jflex", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    const crlf = parseFileSymbols("src/lexer.jflex",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line]))
      .toEqual([
        ["lexer", 1], ["NORMAL", 21],
        ["STRING", 22], ["COMMENT", 22],
        ["INCLUSIVE", 23], ["EXCLUSIVE", 24],
        ["Digit", 25], ["Letter", 26],
        ["Ident", 27], ["WhiteSpace", 28],
        ["Number", 29], ["CommentStart", 30],
        ["FakeMacro", 31],
      ]);
    expect(crlf.refs).toHaveLength(14);
    expect(crlf.imports).toHaveLength(1);
    const bom = parseFileSymbols("src/bom.jflex",
      "\uFEFFpackage x;\n%%\n%state A\n%%\n<A> x { yybegin(A); }");
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "A"]);
    expect(bom.refs.map((r) => r.name))
      .toEqual(["A", "A"]);
    const numeric = parseFileSymbols("src/123.jflex", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("NORMAL");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Lexer.JFLEX", MAIN);
    expect(upper.defs[0]?.name).toBe("Lexer");
    expect(upper.defs.map((d) => d.name))
      .toContain("NORMAL");
    const hyphen = parseFileSymbols("src/a-b_c.jflex", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
    const nonAscii = parseFileSymbols("src/cafe.jflex", [
      "%%",
      "%state CAFÉ, REAL2",
      "café = [a]",
      "Ok = [b]",
      "%%",
      "<REAL2> {Ok} { yybegin(REAL2); }",
    ].join("\n"));
    expect(nonAscii.defs.map((d) => d.name))
      .toEqual(["cafe", "REAL2", "Ok"]);
    expect(nonAscii.refs.map((r) => r.name))
      .toEqual(["REAL2", "Ok", "REAL2"]);
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/Main.jflex", [
      "%%",
      "%state LOCAL",
      "%%",
      "<LOCAL> {shared} { yybegin(SHARED); }",
      "{undef} { }",
    ].join("\n"));
    graph.upsertFile("lib/Other.jflex", [
      "%%",
      "%xstate SHARED",
      "shared = [a]",
      "%%",
      "<SHARED> {shared} { }",
    ].join("\n"));
    graph.upsertFile("lib/m1.jflex", [
      "%%",
      "%state M1STATE",
      "%%",
      "<M1STATE> x { }",
    ].join("\n"));
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("shared")
      .map((d) => d.file)).toEqual(["lib/Other.jflex"]);
    expect([...new Set(graph.referencesOf("shared")
      .map((r) => r.file))]).toEqual([
        "lib/Other.jflex", "src/Main.jflex",
      ]);
    expect(graph.definitionsOf("SHARED")
      .map((d) => d.file)).toEqual(["lib/Other.jflex"]);
    expect([...new Set(graph.referencesOf("SHARED")
      .map((r) => r.file))]).toEqual([
        "lib/Other.jflex", "src/Main.jflex",
      ]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.jflex"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("undef")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("undef")
      .map((r) => r.file))]).toEqual(["src/Main.jflex"]);
    expect(graph.importsOf("src/Main.jflex")).toEqual([]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("shared")).toHaveLength(1);
    expect(restored.referencesOf("undef")).toHaveLength(1);
  });

  test("拒绝 .tm21 与 .txt，文案含 JFlex，inspect code 收 .jflex", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch528-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "lexer.jflex"), MAIN);
      writeFileSync(join(dir, "src", "single.jflex"), SINGLE);
      expect(await inspectCode(dir, "lexer")).toContain("lexer");
      expect(await inspectCode(dir, "Ident")).toContain("Ident");
      expect(await inspectCode(dir, "single")).toContain("single");
      expect(await inspectCode(dir, "Word")).toContain("Word");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
