// 第 535 批守卫：代码图谱跨语言第一百四十五步
// GOLD Parser（.grm，本地假仓库）。覆盖：
// 参数段（双引号名、Start Symbol 非终结符
// 值）、字符集定义 {Name} = {Set} + [字面
// 集] - [x]、终结符正则与 @= 属性形、特殊
// 终结符 Comment Start/End/Line 多词名、
// 规则 <Name> ::= 裸名/字符串终结符、含空
// 格名不登记但整体消费、预定义字符集与内
// 建终结符未定义不计/重定义照计、终结符右
// 侧裸名仅同名已定义才计引用、无
// include/import 机制不登记导入边、注释/
// 字符串/字面集/属性块不误报、无定义只登
// 记基名、同名同 kind 只首个、与基名同名
// 只基名、损坏/任意文本/空/CRLF/BOM 容
// 忍、纯数字基名与非 ASCII 名不登记、跨文
// 件定义（gabc [em1] 命中 m1.grm）与无定
// 义引用不断链、状态往返、inspect code
// 收 .grm、.step 与通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：参数 + 字符集 + 终结符 + 规则，
// 仿官方 Simple 文法骨架自拟。
const MAIN = [
  "\"Name\" = 'Simple'", // 1
  "\"Author\" = 'Ghost Author'", // 2
  "\"Version\" = '2.1'", // 3
  "\"About\" = 'A test <Ghost> grammar'", // 4
  "\"Case Sensitive\" = 'True'", // 5
  "\"Start Symbol\" = <Statements>", // 6
  "{String Ch 1} = {Printable} - ['']", // 7
  "{Hex} = {Digit} + [ABCDEF]", // 8
  "{Vowels} = [aeiou]", // 9
  "Identifier = {Letter} ({AlphaNumeric} | '_')*", // 10
  "StringLiteral = '' {String Ch 1}* ''", // 11
  "NumberLiteral = {Number}+ ('.' {Number}+)?", // 12
  "HexLiteral = {Hex}+", // 13
  "Comment Start = '/*'", // 14
  "Comment End = '*/'", // 15
  "Comment Line = '//'", // 16
  "IgnoreMe = '--' {Letter}+", // 17
  "IgnoreMe @= { Type = Noise }", // 18
  "IndentInc @= { Source = Virtual }", // 19
  "! a comment <Ghost> Identifier", // 20
  "!* block <Ghost2>", // 21
  "   still comment *!", // 22
  "<Statements> ::= <Statements> <Statement> | <Statement>", // 23
  "<Statement> ::= display <Expression> | assign Identifier '=' <Expression> | while <Expression> do <Statements> end", // 24
  "<Expression> ::= <Expression> '+' <Add Exp> | <Value>", // 25
  "<Add Exp> ::= <Value>", // 26
  "<Value> ::= Identifier | NumberLiteral | StringLiteral | '(' <Expression> ')'", // 27
].join("\n");

const SINGLE = [
  "\"Start Symbol\" = <Main>",
  "<Main> ::= 'x'",
].join("\n");

describe("batch535 code graph GOLD", () => {
  test("参数/字符集/终结符/规则登记，含空格名不登记，Start Symbol 与规则体引用，无导入边", () => {
    const f = parseFileSymbols("src/simple.grm", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["simple", "function", 1, true],
        ["Hex", "const", 8, true],
        ["Vowels", "const", 9, true],
        ["Identifier", "const", 10, true],
        ["StringLiteral", "const", 11, true],
        ["NumberLiteral", "const", 12, true],
        ["HexLiteral", "const", 13, true],
        ["IgnoreMe", "const", 17, true],
        ["IndentInc", "const", 19, true],
        ["Statements", "function", 23, true],
        ["Statement", "function", 24, true],
        ["Expression", "function", 25, true],
        ["Value", "function", 27, true],
      ]);
    // 预定义集 {Digit}/{Letter}/
    // {AlphaNumeric}/{Number}/
    // {Printable} 未定义不计；含空格
    // {String Ch 1} 与 <Add Exp> 整
    // 体消费不计、内中词不误报；参数
    // 字符串与注释内 Ghost 不误报。
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["Statements", 6, false, "simple"],
        ["Hex", 13, false, "simple"],
        ["Statements", 23, false, "simple"],
        ["Statement", 23, false, "simple"],
        ["Statement", 23, false, "simple"],
        ["display", 24, false, "simple"],
        ["Expression", 24, false, "simple"],
        ["assign", 24, false, "simple"],
        ["Identifier", 24, false, "simple"],
        ["Expression", 24, false, "simple"],
        ["while", 24, false, "simple"],
        ["Expression", 24, false, "simple"],
        ["do", 24, false, "simple"],
        ["Statements", 24, false, "simple"],
        ["end", 24, false, "simple"],
        ["Expression", 25, false, "simple"],
        ["Value", 25, false, "simple"],
        ["Value", 26, false, "simple"],
        ["Identifier", 27, false, "simple"],
        ["NumberLiteral", 27, false, "simple"],
        ["StringLiteral", 27, false, "simple"],
        ["Expression", 27, false, "simple"],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("预定义集与内建终结符重定义后照计，终结符右侧裸名字面不计、同名已定义才计", () => {
    const f = parseFileSymbols("src/sets.grm", [
      "{Digit} = [0-9]", // 1
      "{MySet} = {Digit} + {Letter} - [x]", // 2
      "Word = {Letter}+", // 3
      "Num = {Digit}+", // 4
      "ListFn = c[ad]+r", // 5
      "Alias = Word", // 6
      "<Main> ::= Word Num EOF Whitespace <Sub>", // 7
      "<Sub> ::= 'x'", // 8
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["sets", "function", 1],
        ["Digit", "const", 1],
        ["MySet", "const", 2],
        ["Word", "const", 3],
        ["Num", "const", 4],
        ["ListFn", "const", 5],
        ["Alias", "const", 6],
        ["Main", "function", 7],
        ["Sub", "function", 8],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["Digit", 2],
        ["Digit", 4],
        ["Word", 6],
        ["Word", 7],
        ["Num", 7],
        ["Sub", 7],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("参数字符串/注释/字符串终结符/字面集内标识符不误报", () => {
    const f = parseFileSymbols("src/quiet.grm", [
      "\"Name\" = 'Ghost <Phantom> Word'", // 1
      "! comment <Phantom> Word", // 2
      "!* block Word <Phantom> *!", // 3
      "{Quiet} = ['{'] + [\"] - [Ghost]", // 4
      "Model = 'ghostword' {Quiet}", // 5
      "<Main> ::= Model 'Word' <Sub>", // 6
      "<Sub> ::= 'x'", // 7
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["quiet", "function"],
        ["Quiet", "const"],
        ["Model", "const"],
        ["Main", "function"],
        ["Sub", "function"],
      ]);
    expect(f.refs.map((r) => r.name))
      .toEqual(["Quiet", "Model", "Sub"]);
    expect(f.imports).toEqual([]);
  });

  test("无定义只登记基名，同名同 kind 只首个、跨 kind 并存，与基名同名只基名", () => {
    const bare = parseFileSymbols("src/bare.grm", [
      "\"Name\" = 'Only Params'",
      "\"Start Symbol\" = <Ghost>",
      "! nothing defined",
    ].join("\n"));
    expect(bare.defs.map((d) => d.name)).toEqual(["bare"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const dup = parseFileSymbols("src/dup.grm", [
      "{Thing} = [a]",
      "{Thing} = [b]",
      "Tok = {Thing}+",
      "<Thing> ::= Tok",
      "<Thing> ::= Tok",
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["Thing", "const", 1],
        ["Tok", "const", 3],
        ["Thing", "function", 4],
      ]);
    expect(dup.refs.map((r) => r.name))
      .toEqual(["Thing", "Tok", "Tok"]);
    const sameBase = parseFileSymbols("src/Model.grm", [
      "Model = [a]",
      "<Main> ::= Model",
    ].join("\n"));
    expect(sameBase.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["Model", "function"],
        ["Main", "function"],
      ]);
    expect(sameBase.refs.map((r) => r.name)).toEqual(["Model"]);
  });

  test("损坏/任意文本/空/CRLF/BOM 容忍，纯数字基名与非 ASCII 名不登记，大写扩展名与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.grm",
      "not a gold file\nhello world");
    expect(garbage.defs.map((d) => d.name)).toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    const partial = parseFileSymbols("src/partial.grm",
      "Model = 'unclosed\n<Main> ::= Model");
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "Model", "Main"]);
    expect(partial.refs.map((r) => r.name)).toEqual(["Model"]);
    const empty = parseFileSymbols("src/empty.grm", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    const crlf = parseFileSymbols("src/Crlf.grm",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1], ["Hex", 8], ["Vowels", 9],
      ["Identifier", 10], ["StringLiteral", 11],
      ["NumberLiteral", 12], ["HexLiteral", 13],
      ["IgnoreMe", 17], ["IndentInc", 19],
      ["Statements", 23], ["Statement", 24],
      ["Expression", 25], ["Value", 27],
    ]);
    expect(crlf.refs).toHaveLength(22);
    const bom = parseFileSymbols("src/bom.grm",
      "\uFEFF<Main> ::= Tok\nTok = [x]");
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "Main", "Tok"]);
    expect(bom.refs.map((r) => r.name)).toEqual(["Tok"]);
    const numeric = parseFileSymbols("src/123.grm", MAIN);
    expect(numeric.defs.map((d) => d.name)).not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("Hex");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.GRM", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.grm", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
    const unicode = parseFileSymbols("src/u.grm",
      "<Modèle> ::= <Main>\n<Main> ::= <Modèle> Tok\nTok = [x]");
    expect(unicode.defs.map((d) => d.name))
      .toEqual(["u", "Main", "Tok"]);
    expect(unicode.refs.map((r) => r.name)).toEqual(["Main", "Tok"]);
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/Main.grm",
      "<Model> ::= SHARED UNDEF");
    graph.upsertFile("lib/Other.grm",
      "SHARED = [x]\n<Model> ::= SHARED");
    graph.upsertFile("lib/m1.grm",
      "<Model> ::= m1rule\nm1rule = [x]");
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("SHARED")
      .map((d) => d.file)).toEqual(["lib/Other.grm"]);
    expect([...new Set(graph.referencesOf("SHARED")
      .map((r) => r.file))]).toEqual([
        "lib/Other.grm", "src/Main.grm",
      ]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.grm"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("UNDEF")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("UNDEF")
      .map((r) => r.file))]).toEqual(["src/Main.grm"]);
    expect(graph.importsOf("src/Main.grm")).toHaveLength(0);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("SHARED")).toHaveLength(1);
    expect(restored.referencesOf("UNDEF")).toHaveLength(1);
  });

  test("其余参数、组形 Comment Block 与特殊终结符引用已定义终结符", () => {
    const f = parseFileSymbols("src/groups.grm", [
      "\"Character Mapping\" = 'Windows-1252'", // 1
      "\"Auto Whitespace\" = 'False'", // 2
      "\"Virtual Terminals\" = 'IndentInc'", // 3
      "StartTerminal = '{' | '(*'", // 4
      "EndTerminal = '}' | '*)'", // 5
      "Comment Start = StartTerminal", // 6
      "Comment End = EndTerminal", // 7
      "Comment Block @= { Nesting = All, Advance = Character }", // 8
      "Whitespace = {Whitespace}+", // 9
      "<Main> ::= StartTerminal Whitespace", // 10
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["groups", "function", 1],
        ["StartTerminal", "const", 4],
        ["EndTerminal", "const", 5],
        ["Whitespace", "const", 9],
        ["Main", "function", 10],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["StartTerminal", 6],
        ["EndTerminal", 7],
        ["StartTerminal", 10],
        ["Whitespace", 10],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("拒绝 .tm21 与 .txt，文案含 GOLD，inspect code 收 .grm", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch535-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "simple.grm"), MAIN);
      writeFileSync(join(dir, "src", "single.grm"), SINGLE);
      expect(await inspectCode(dir, "simple")).toContain("simple");
      expect(await inspectCode(dir, "single")).toContain("single");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
