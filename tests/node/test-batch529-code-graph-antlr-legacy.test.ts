// 第 529 批守卫：代码图谱跨语言第一百三十九步
// ANTLR 2/3（.g，本地假仓库）。覆盖：
// ANTLR3 grammar 头/options/import/
// tokens{;}/scope/@具名动作、parser
// rule function、lexer rule const、
// fragment 非导出、改写 -> ^(..) 与
// template(..) 不误报；ANTLR2 header/
// 文件级 options/class extends Parser/
// Lexer/TreeParser 多段、protected 非
// 导出、裸成员块、exception catch；
// tree/lexer grammar、EOF 重定义照计；
// 无文法头只登记基名（.g 通用扩展名
// 保守门控）、同名同 kind 只首个；
// 字符串/字符集/注释/动作/标签/元素
// 与子规则选项/options 不误报、EOF/
// HIDDEN 内建不计；损坏/任意文本/空/
// CRLF/BOM 容忍、纯数字基名与非
// ASCII 名不登记、跨文件定义（gabc
// [em1] 命中 m1.g）与无定义引用不断
// 链、状态往返、inspect code 收 .g、
// .exr 与通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// ANTLR3 组合文法形：options/import/
// tokens/scope/@具名动作 + 规则。
const MAIN = [
  "grammar Expr;", // 1
  "options { output=AST; tokenVocab=ExprLexer; }", // 2
  "import CommonLexer, Helpers;", // 3
  "tokens { INDENT; DEDENT; PLUS='+'; }", // 4
  "scope Symbols { int ghostfield; }", // 5
  "@header { package ghostpkg; }", // 6
  "@lexer::members { int ghostlex; }", // 7
  "prog scope Symbols; : stat+ EOF -> ^(PROG stat);", // 8
  "stat: expr NEWLINE | ID '=' expr NEWLINE;", // 9
  "expr[int depth] returns [int v] throws BadExpr", // 10
  "     @init { ghostinit(); }", // 11
  "     : left=expr ('*'|'/') right=expr { ghostact(); }", // 12
  "     | INT -> template(name={ghosttpl})", // 13
  "     | ID", // 14
  "     ;", // 15
  "     catch[BadExpr e] { ghostcatch(); }", // 16
  "fragment DIGIT: '0'..'9';", // 17
  "INT: DIGIT+;", // 18
  "ID: ('a'..'z'|'A'..'Z'|'_')+;", // 19
  "NEWLINE: '\\r'? '\\n' { $channel=HIDDEN; };", // 20
  "WS: (' '|'\\t')+ { $channel=HIDDEN; };", // 21
].join("\n");

// ANTLR2 形：header/文件级 options +
// Parser/Lexer/TreeParser 三段。
const V2 = [
  "header { package ghostpkg; }", // 1
  "options { language=\"Java\"; }", // 2
  "class CalcParser extends Parser;", // 3
  "options { buildAST=true; importVocab=Calc; }", // 4
  "tokens { EXPR; DECL; }", // 5
  "{ int ghostfield; }", // 6
  "stmt: expr SEMI!;", // 7
  "expr: mexpr (PLUS^ mexpr)*;", // 8
  "atom: INT | LPAREN! expr RPAREN!;", // 9
  "class CalcLexer extends Lexer;", // 10
  "options { charVocabulary='\\u0000'..'\\uFFFE'; }", // 11
  "protected DIGIT: '0'..'9';", // 12
  "INT: (DIGIT)+;", // 13
  "WS: (' '|'\\t'|'\\n' { newline(); }) { $setType(Token.SKIP); };", // 14
  "class CalcTreeWalker extends TreeParser;", // 15
  "treeExpr returns [float r] { float a; }", // 16
  "  : #(PLUS a=treeExpr b=treeExpr) { r=a; }", // 17
  "  | i:INT { r=1; }", // 18
  "  ;", // 19
  "  exception catch[RecognitionException e] { ghost(); }", // 20
].join("\n");

const SINGLE = [
  "grammar Calc;",
  "prog: INT EOF;",
  "INT: '0'..'9'+;",
].join("\n");

describe("batch529 code graph antlr legacy", () => {
  test("ANTLR3：基名/grammar type/tokens const/scope type/parser function/lexer const/fragment 非导出，规则体与改写引用，import 边", () => {
    const f = parseFileSymbols("src/Expr.g", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["Expr", "function", 1, true],
        ["Expr", "type", 1, true],
        ["INDENT", "const", 4, true],
        ["DEDENT", "const", 4, true],
        ["PLUS", "const", 4, true],
        ["Symbols", "type", 5, true],
        ["prog", "function", 8, true],
        ["stat", "function", 9, true],
        ["expr", "function", 10, true],
        ["DIGIT", "function", 17, false],
        ["INT", "const", 18, true],
        ["ID", "const", 19, true],
        ["NEWLINE", "const", 20, true],
        ["WS", "const", 21, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["stat", 8, false, "Expr"],
        ["PROG", 8, false, "Expr"],
        ["stat", 8, false, "Expr"],
        ["expr", 9, false, "Expr"],
        ["NEWLINE", 9, false, "Expr"],
        ["ID", 9, false, "Expr"],
        ["expr", 9, false, "Expr"],
        ["NEWLINE", 9, false, "Expr"],
        ["expr", 12, false, "Expr"],
        ["expr", 12, false, "Expr"],
        ["INT", 13, false, "Expr"],
        ["ID", 14, false, "Expr"],
        ["DIGIT", 18, false, "Expr"],
      ]);
    expect(f.imports).toEqual([
      {
        file: "src/Expr.g", line: 3,
        specifier: "CommonLexer",
        resolvedFile: null, external: true,
        names: [{ imported: "CommonLexer", local: "CommonLexer" }],
        reexport: false,
      },
      {
        file: "src/Expr.g", line: 3,
        specifier: "Helpers",
        resolvedFile: null, external: true,
        names: [{ imported: "Helpers", local: "Helpers" }],
        reexport: false,
      },
    ]);
  });

  test("ANTLR2：class 三段 type、tokens const、protected 非导出、tree 形与标签引用，header/options/成员块不误报", () => {
    const f = parseFileSymbols("src/Calc.g", V2);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["Calc", "function", 1, true],
        ["CalcParser", "type", 3, true],
        ["EXPR", "const", 5, true],
        ["DECL", "const", 5, true],
        ["stmt", "function", 7, true],
        ["expr", "function", 8, true],
        ["atom", "function", 9, true],
        ["CalcLexer", "type", 10, true],
        ["DIGIT", "function", 12, false],
        ["INT", "const", 13, true],
        ["WS", "const", 14, true],
        ["CalcTreeWalker", "type", 15, true],
        ["treeExpr", "function", 16, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["expr", 7], ["SEMI", 7],
        ["mexpr", 8], ["PLUS", 8], ["mexpr", 8],
        ["INT", 9], ["LPAREN", 9],
        ["expr", 9], ["RPAREN", 9],
        ["DIGIT", 13],
        ["PLUS", 17], ["treeExpr", 17],
        ["treeExpr", 17], ["INT", 18],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("tree/lexer grammar 头、限定名引用、EOF 重定义照计、public/private 修饰", () => {
    const tree = parseFileSymbols("src/Walk.g", [
      "tree grammar Walk;", // 1
      "options { tokenVocab=Expr; ASTLabelType=CommonTree; }", // 2
      "import BaseWalk;", // 3
      "prog: ^(PROG stat+);", // 4
      "stat: BaseWalk.stat | ID;", // 5
    ].join("\n"));
    expect(tree.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["Walk", "function"], ["Walk", "type"],
        ["prog", "function"], ["stat", "function"],
      ]);
    expect(tree.refs.map((r) => r.name))
      .toEqual(["PROG", "stat", "BaseWalk", "stat", "ID"]);
    expect(tree.imports.map((i) => i.specifier))
      .toEqual(["BaseWalk"]);
    const lex = parseFileSymbols("src/Lex.g", [
      "lexer grammar Lex;",
      "fragment LETTER: 'a'..'z';",
      "ID: LETTER+;",
    ].join("\n"));
    expect(lex.defs.map((d) => [d.name, d.kind, d.exported]))
      .toEqual([
        ["Lex", "function", true],
        ["Lex", "type", true],
        ["LETTER", "function", false],
        ["ID", "const", true],
      ]);
    expect(lex.refs.map((r) => r.name)).toEqual(["LETTER"]);
    const eof = parseFileSymbols("src/e.g",
      "grammar e;\ntokens { EOF; }\nprog: EOF;");
    expect(eof.refs.map((r) => r.name)).toEqual(["EOF"]);
    const mods = parseFileSymbols("src/mods.g", [
      "grammar mods;",
      "public prog: helper;",
      "private helper: INT;",
      "INT: 'x';",
    ].join("\n"));
    expect(mods.defs.map((d) => [d.name, d.exported]))
      .toEqual([
        ["mods", true], ["mods", true],
        ["prog", true], ["helper", false],
        ["INT", true],
      ]);
    expect(mods.refs.map((r) => r.name))
      .toEqual(["helper", "INT"]);
  });

  test("无文法头只登记基名（通用 .g 保守门控），同名同 kind 只首个", () => {
    const bare = parseFileSymbols("src/bare.g", [
      "import CommonLexer;",
      "prog: stat EOF;",
      "INT: '0'..'9'+;",
    ].join("\n"));
    expect(bare.defs.map((d) => d.name)).toEqual(["bare"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const arbitrary = parseFileSymbols("src/notes.g",
      "class Foo extends Bar { void ghost() { } }\nhello: world;");
    expect(arbitrary.defs.map((d) => d.name)).toEqual(["notes"]);
    expect(arbitrary.refs).toEqual([]);
    const headerOnly = parseFileSymbols("src/h.g",
      "header { package ghostpkg; }\noptions { language=\"Java\"; }");
    expect(headerOnly.defs.map((d) => d.name)).toEqual(["h"]);
    const dup = parseFileSymbols("src/dup.g", [
      "grammar dup;",
      "tokens { TOK; TOK; }",
      "thing: TOK;",
      "thing: TOK;",
      "TOK: 'x';",
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["dup", "type", 1],
        ["TOK", "const", 2],
        ["thing", "function", 3],
      ]);
    expect(dup.refs.map((r) => r.name)).toEqual(["TOK", "TOK"]);
  });

  test("注释/字符串/字符集/动作/@具名动作/options/标签/元素与子规则选项不误报，EOF/HIDDEN 内建不计", () => {
    const f = parseFileSymbols("src/quiet.g", [
      "/* grammar Ghost1; */", // 1
      "grammar quiet;", // 2
      "// prog: GHOST2;", // 3
      "@members { int ghostfield; void ghostm() { } }", // 4
      "options { tokenVocab=GhostLexer; }", // 5
      "prog: items+=item <assoc=right> 'literalghost' EOF;", // 6
      "item: (options {greedy=true;} : INT)* { ghostpred(); }?", // 7
      "    | INT { if (x) { ghosta(); } String s = \"} ghostb\"; }", // 8
      "    ;", // 9
      "INT: '0'..'9'+ { $channel=HIDDEN; };", // 10
      "WS: [ \\t'\"]+ { $channel=HIDDEN; };", // 11
    ].join("\n"));
    expect(f.defs.map((d) => d.name))
      .toEqual(["quiet", "quiet", "prog", "item", "INT", "WS"]);
    expect(f.refs.map((r) => r.name)).toEqual(["item", "INT", "INT"]);
    expect(f.imports).toEqual([]);
  });

  test("损坏/任意文本/空/CRLF/BOM 容忍，纯数字基名与非 ASCII 名不登记，大写扩展名与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.g",
      "not an antlr file\nhello world");
    expect(garbage.defs.map((d) => d.name)).toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    const partial = parseFileSymbols("src/partial.g",
      "grammar partial;\nexpr: INT { ghost(");
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "partial", "expr"]);
    expect(partial.refs.map((r) => r.name)).toEqual(["INT"]);
    const empty = parseFileSymbols("src/empty.g", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    const crlf = parseFileSymbols("src/Crlf.g",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1], ["Expr", 1], ["INDENT", 4],
      ["DEDENT", 4], ["PLUS", 4], ["Symbols", 5],
      ["prog", 8], ["stat", 9], ["expr", 10],
      ["DIGIT", 17], ["INT", 18], ["ID", 19],
      ["NEWLINE", 20], ["WS", 21],
    ]);
    expect(crlf.refs).toHaveLength(13);
    const bom = parseFileSymbols("src/bom.g",
      "\uFEFFgrammar bom;\nexpr: INT;\nINT: 'x';");
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "bom", "expr", "INT"]);
    expect(bom.refs.map((r) => r.name)).toEqual(["INT"]);
    const numeric = parseFileSymbols("src/123.g", MAIN);
    expect(numeric.defs.map((d) => d.name)).not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("Expr");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.G", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.g", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
    const unicode = parseFileSymbols("src/u.g",
      "grammar u;\nrègle: INT;\n2rule: INT;\nprog: règle INT;\nINT: 'x';");
    expect(unicode.defs.map((d) => d.name))
      .toEqual(["u", "u", "prog", "INT"]);
    expect(unicode.refs.map((r) => r.name)).toEqual(["INT", "INT"]);
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/Main.g",
      "grammar Main;\nprog: SHAREDTOK UNDEFTOK;");
    graph.upsertFile("lib/Other.g",
      "lexer grammar Other;\nSHAREDTOK: 'x';");
    graph.upsertFile("lib/m1.g",
      "grammar m1;\nm1rule: SHAREDTOK;");
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("SHAREDTOK")
      .map((d) => d.file)).toEqual(["lib/Other.g"]);
    expect([...new Set(graph.referencesOf("SHAREDTOK")
      .map((r) => r.file))]).toEqual([
        "lib/m1.g", "src/Main.g",
      ]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.g", "lib/m1.g"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("UNDEFTOK")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("UNDEFTOK")
      .map((r) => r.file))]).toEqual(["src/Main.g"]);
    expect(graph.importsOf("src/Main.g")).toHaveLength(0);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("SHAREDTOK")).toHaveLength(1);
    expect(restored.referencesOf("UNDEFTOK")).toHaveLength(1);
  });

  test("拒绝 .tm21 与 .txt，文案含 ANTLR 2/3，inspect code 收 .g", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch529-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "Expr.g"), MAIN);
      writeFileSync(join(dir, "src", "Calc.g"), SINGLE);
      expect(await inspectCode(dir, "Expr")).toContain("Expr");
      expect(await inspectCode(dir, "Calc")).toContain("Calc");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
