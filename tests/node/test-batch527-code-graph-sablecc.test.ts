// 第 527 批守卫：代码图谱跨语言第一百
// 三十七步 SableCC（本地假仓库）。覆
// 盖：基名 function、Package 叶名
// type、Helpers/Tokens 名 const、
// States 名 type、Productions LHS
// function、Abstract Syntax Tree
// LHS 与备选名 type（同名多 kind 并
// 存）、右侧 helper/状态限定/Ignored
// Tokens/元素/T./P./变换引用、元素
// 名与 .类型后缀不计、字符串/字符集
// 字面/注释不误报、-> 裸变换形与前
// 瞻、无声明只登记基名（Package 名
// 不登记）、同名同 kind 只首个（含
// 与基名同名）、同行多产生式、损坏/
// 任意文本/空/CRLF/BOM 容忍、纯数
// 字基名与非 ASCII 名不登记、跨文件
// 定义与无定义引用不断链、状态往
// 返、inspect code 收 .sablecc、
// .exr 与通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 计算器风格 SableCC 文法：包、
// helper、状态、token、忽略表、
// 产生式（含变换）与 AST 段。
const MAIN = [
  "Package org.example.calc;", // 1
  "Helpers", // 2
  "digit = ['0' .. '9'];", // 3
  "letter = ['a' .. 'z'] + ['A' .. 'Z'];", // 4
  "tab = 9;", // 5
  "blank_char = ' ' | tab;", // 6
  "States", // 7
  "normal, comment;", // 8
  "Tokens", // 9
  "{normal} number = digit+;", // 10
  "{normal->comment} comment_begin = '/*';", // 11
  "{comment->normal} comment_end = '*/';", // 12
  "plus = '+';", // 13
  "l_par = '(';", // 14
  "r_par = ')';", // 15
  "semi = ';';", // 16
  "ident = letter (letter | digit)*;", // 17
  "blank = blank_char+;", // 18
  "Ignored Tokens", // 19
  "blank;", // 20
  "Productions", // 21
  "grammar {-> grammar} = exp semi {-> New grammar(exp.exp)};", // 22
  "exp {-> exp} =", // 23
  "{plus} [l]:exp plus [r]:factor {-> New exp.plus(l.exp, r.exp)} |", // 24
  "{factor} factor {-> factor.exp};", // 25
  "factor = {number} number | {parens} l_par exp r_par | {name} T.ident P.exp;", // 26
  "Abstract Syntax Tree", // 27
  "grammar = exp*;", // 28
  "exp = {plus} [l]:exp [r]:exp | {number} number | {name} ident;", // 29
].join("\n");

const SINGLE = [
  "Package single;",
  "Helpers",
  "letter = ['a' .. 'z'];",
  "Tokens",
  "ident = letter+;",
  "Productions",
  "single = ident;",
].join("\n");

describe("batch527 code graph sablecc", () => {
  test("基名/Package/helper/状态/token/LHS/AST/备选导出，右侧与变换引用，字面不误报", () => {
    const f = parseFileSymbols("src/expr.sablecc", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["expr", "function", 1, true],
        ["calc", "type", 1, true],
        ["digit", "const", 3, true],
        ["letter", "const", 4, true],
        ["tab", "const", 5, true],
        ["blank_char", "const", 6, true],
        ["normal", "type", 8, true],
        ["comment", "type", 8, true],
        ["number", "const", 10, true],
        ["comment_begin", "const", 11, true],
        ["comment_end", "const", 12, true],
        ["plus", "const", 13, true],
        ["l_par", "const", 14, true],
        ["r_par", "const", 15, true],
        ["semi", "const", 16, true],
        ["ident", "const", 17, true],
        ["blank", "const", 18, true],
        ["grammar", "function", 22, true],
        ["exp", "function", 23, true],
        ["plus", "type", 24, true],
        ["factor", "type", 25, true],
        ["factor", "function", 26, true],
        ["number", "type", 26, true],
        ["parens", "type", 26, true],
        ["name", "type", 26, true],
        ["grammar", "type", 28, true],
        ["exp", "type", 29, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["tab", 6, false, "expr"],
        ["normal", 10, false, "expr"],
        ["digit", 10, false, "expr"],
        ["normal", 11, false, "expr"],
        ["comment", 11, false, "expr"],
        ["comment", 12, false, "expr"],
        ["normal", 12, false, "expr"],
        ["letter", 17, false, "expr"],
        ["letter", 17, false, "expr"],
        ["digit", 17, false, "expr"],
        ["blank_char", 18, false, "expr"],
        ["blank", 20, false, "expr"],
        ["grammar", 22, false, "expr"],
        ["exp", 22, false, "expr"],
        ["semi", 22, false, "expr"],
        ["grammar", 22, false, "expr"],
        ["exp", 22, false, "expr"],
        ["exp", 23, false, "expr"],
        ["exp", 24, false, "expr"],
        ["plus", 24, false, "expr"],
        ["factor", 24, false, "expr"],
        ["exp", 24, false, "expr"],
        ["plus", 24, false, "expr"],
        ["l", 24, false, "expr"],
        ["r", 24, false, "expr"],
        ["factor", 25, false, "expr"],
        ["factor", 25, false, "expr"],
        ["number", 26, false, "expr"],
        ["l_par", 26, false, "expr"],
        ["exp", 26, false, "expr"],
        ["r_par", 26, false, "expr"],
        ["ident", 26, false, "expr"],
        ["exp", 26, false, "expr"],
        ["exp", 28, false, "expr"],
        ["exp", 29, false, "expr"],
        ["exp", 29, false, "expr"],
        ["number", 29, false, "expr"],
        ["ident", 29, false, "expr"],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("-> 裸变换形、前瞻与 P. 限定", () => {
    const f = parseFileSymbols("src/x.sablecc", [
      "Package tar;", // 1
      "Helpers", // 2
      "letter = ['a' .. 'z'];", // 3
      "Tokens", // 4
      "tar = 'tar';", // 5
      "id = letter+ / letter;", // 6
      "semi = ';';", // 7
      "Productions", // 8
      "grammar = P.tar -> New grammar((P.tar.letter), (P.tar.id));", // 9
      "file_name -> id = tar id -> id;", // 10
      "Abstract Syntax Tree", // 11
      "grammar = letter* id*;", // 12
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["x", "function", 1],
        ["tar", "type", 1],
        ["letter", "const", 3],
        ["tar", "const", 5],
        ["id", "const", 6],
        ["semi", "const", 7],
        ["grammar", "function", 9],
        ["file_name", "function", 10],
        ["grammar", "type", 12],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["letter", 6],
        ["letter", 6],
        ["tar", 9],
        ["grammar", 9],
        ["tar", 9],
        ["tar", 9],
        ["id", 10],
        ["tar", 10],
        ["id", 10],
        ["id", 10],
        ["letter", 12],
        ["id", 12],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("注释、字符串与单引号字面量不误报", () => {
    const f = parseFileSymbols("src/comments.sablecc", [
      "/* Productions Ghost = ident; */", // 1
      "// Tokens ghost = letter;", // 2
      "Package real;", // 3
      "Helpers", // 4
      "letter = ['a' .. 'z'];", // 5
      "Tokens", // 6
      "ident = letter+;", // 7
      "quote = ''';", // 8
      "semi = ';';", // 9
      "Productions", // 10
      "real = ident 'Tokens' missing semi;", // 11
    ].join("\n"));
    expect(f.defs.map((d) => d.name))
      .toEqual([
        "comments", "real", "letter",
        "ident", "quote", "semi", "real",
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["letter", 7],
        ["ident", 11],
        ["missing", 11],
        ["semi", 11],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("无声明只登记基名（Package 名不登记），同名同 kind 只首个（含与基名同名）", () => {
    const bare = parseFileSymbols("src/plain.sablecc",
      "Package only;");
    expect(bare.defs.map((d) => d.name)).toEqual(["plain"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const dup = parseFileSymbols("src/dup.sablecc", [
      "Package dup;", // 1
      "Helpers", // 2
      "letter = ['a' .. 'z'];", // 3
      "digit = ['0' .. '9'];", // 4
      "Tokens", // 5
      "thing = letter;", // 6
      "thing = digit;", // 7
      "Productions", // 8
      "dup = thing thing;", // 9
      "thing = thing;", // 10
      "Abstract Syntax Tree", // 11
      "dup = thing*;", // 12
      "thing = thing;", // 13
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["letter", "const", 3],
        ["digit", "const", 4],
        ["thing", "const", 6],
        ["thing", "function", 10],
        ["thing", "type", 13],
      ]);
    expect(dup.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["letter", 6],
        ["digit", 7],
        ["thing", 9],
        ["thing", 9],
        ["thing", 10],
        ["thing", 12],
        ["thing", 13],
      ]);
  });

  test("同行多产生式照收，无 helper/token 段与未声明引用照收", () => {
    const f = parseFileSymbols("src/multi.sablecc",
      "Package multi; Productions first = second ident; second = first; Abstract Syntax Tree first = second*;");
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["multi", "function"],
        ["first", "function"],
        ["second", "function"],
        ["first", "type"],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["second", 1],
        ["ident", 1],
        ["first", 1],
        ["second", 1],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("损坏/任意文本/空/CRLF/BOM 容忍，纯数字基名与非 ASCII 名不登记", () => {
    const garbage = parseFileSymbols("src/broken.sablecc",
      "not a sablecc file\nhello world");
    expect(garbage.defs.map((d) => d.name))
      .toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    const partial = parseFileSymbols("src/partial.sablecc",
      "Package p;\nTokens\nnum = digit;\nProductions\np = num missing");
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "p", "num", "p"]);
    expect(partial.refs.map((r) => r.name))
      .toEqual(["digit", "num", "missing"]);
    const empty = parseFileSymbols("src/empty.sablecc", "");
    expect(empty.defs.map((d) => d.name))
      .toEqual(["empty"]);
    const crlf = parseFileSymbols("src/expr.sablecc",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line]))
      .toEqual([
        ["expr", 1], ["calc", 1], ["digit", 3],
        ["letter", 4], ["tab", 5],
        ["blank_char", 6], ["normal", 8],
        ["comment", 8], ["number", 10],
        ["comment_begin", 11],
        ["comment_end", 12], ["plus", 13],
        ["l_par", 14], ["r_par", 15],
        ["semi", 16], ["ident", 17],
        ["blank", 18], ["grammar", 22],
        ["exp", 23], ["plus", 24],
        ["factor", 25], ["factor", 26],
        ["number", 26], ["parens", 26],
        ["name", 26], ["grammar", 28],
        ["exp", 29],
      ]);
    expect(crlf.refs).toHaveLength(38);
    const bom = parseFileSymbols("src/bom.sablecc",
      "\uFEFFPackage bom;\nTokens\nnum = digit;\nProductions\nbom = num;");
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "num"]);
    expect(bom.refs.map((r) => r.name))
      .toEqual(["digit", "num"]);
    const numeric = parseFileSymbols("src/123.sablecc", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("calc");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Expr.SABLECC", MAIN);
    expect(upper.defs[0]?.name).toBe("Expr");
    expect(upper.defs.map((d) => d.name))
      .toContain("calc");
    const hyphen = parseFileSymbols("src/a-b_c.sablecc", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
    const nonAscii = parseFileSymbols("src/cafe.sablecc", [
      "Package cafe;",
      "Helpers",
      "letter = ['a' .. 'z'];",
      "digit = ['0' .. '9'];",
      "Tokens",
      "café = letter;",
      "ok = digit;",
      "Productions",
      "café = ok café;",
    ].join("\n"));
    expect(nonAscii.defs.map((d) => d.name))
      .toEqual(["cafe", "letter", "digit", "ok"]);
    expect(nonAscii.refs.map((r) => r.name))
      .toEqual(["letter", "digit", "ok"]);
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/Main.sablecc", [
      "Package main;",
      "Productions",
      "main = shared SHARED undef;",
    ].join("\n"));
    graph.upsertFile("lib/Other.sablecc", [
      "Package other;",
      "Helpers",
      "letter = ['a' .. 'z'];",
      "digit = ['0' .. '9'];",
      "Tokens",
      "shared = letter;",
      "SHARED = digit;",
      "Productions",
      "other = shared SHARED;",
    ].join("\n"));
    graph.upsertFile("lib/m1.sablecc", [
      "Package m1;",
      "Productions",
      "m1 = shared;",
    ].join("\n"));
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("shared")
      .map((d) => d.file)).toEqual(["lib/Other.sablecc"]);
    expect([...new Set(graph.referencesOf("shared")
      .map((r) => r.file))]).toEqual([
        "lib/m1.sablecc", "lib/Other.sablecc",
        "src/Main.sablecc",
      ]);
    expect(graph.definitionsOf("SHARED")
      .map((d) => d.file)).toEqual(["lib/Other.sablecc"]);
    expect([...new Set(graph.referencesOf("SHARED")
      .map((r) => r.file))]).toEqual([
        "lib/Other.sablecc", "src/Main.sablecc",
      ]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.sablecc"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("undef")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("undef")
      .map((r) => r.file))]).toEqual(["src/Main.sablecc"]);
    expect(graph.importsOf("src/Main.sablecc")).toEqual([]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("shared")).toHaveLength(1);
    expect(restored.referencesOf("undef")).toHaveLength(1);
  });

  test("拒绝 .tm21 与 .txt，文案含 SableCC，inspect code 收 .sablecc", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch527-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "expr.sablecc"), MAIN);
      writeFileSync(join(dir, "src", "single.sablecc"), SINGLE);
      expect(await inspectCode(dir, "expr")).toContain("expr");
      expect(await inspectCode(dir, "grammar")).toContain("grammar");
      expect(await inspectCode(dir, "single")).toContain("single");
      expect(await inspectCode(dir, "ident")).toContain("ident");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
