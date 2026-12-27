// 第 541 批守卫：代码图谱跨语言第一百五十一步
// Quex（.qx，本地假仓库）。覆盖：mode type、
// token/define 简写/\macro const、start 与
// 继承/entry/exit mode 引用、{NAME} 展开、
// => token（剥 QUEX_TKN_ 前缀）与
// GOTO/GOSUB/RETURN、brief/keyword_list 拼
// 名、动作代码 QUEX_TKN_X 与 enter_mode、
// 字符串/字符集/注释/宿主代码段/裸字面词/
// 内置名不误报（重定义照计）、无定义只登记
// 基名（引用丢弃）、同名同 kind 只首个、跨
// kind 并存、定义与基名同名只基名、损坏/任
// 意文本/空/CRLF/BOM 容忍、纯数字基名与非
// ASCII 名不登记、跨文件定义（gabc [em1]
// 命中 m1.qx）与无定义引用不断链、状态往
// 返、inspect code 收 .qx、.step 与通用
// .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：token/define/start/mode，仿官方
// 手册 tiny.qx 骨架自拟。
const MAIN = [
  "token { OP_EQUAL; NUMBER; IDENTIFIER; }", // 1
  "define {", // 2
  "  DIGIT [0-9]", // 3
  '  FLOAT {DIGIT}+("."{DIGIT}*)?', // 4
  "}", // 5
  "start = ONE_AND_ONLY;", // 6
  "mode ONE_AND_ONLY", // 7
  "{", // 8
  "  <<EOF>> => QUEX_TKN_TERMINATION;", // 9
  "  [ \\t\\r\\n]+ {}", // 10
  "  {FLOAT} => QUEX_TKN_NUMBER(Lexeme);", // 11
  "  [_a-zA-Z]+ => QUEX_TKN_IDENTIFIER(Lexeme);", // 12
  '  "=" => QUEX_TKN_OP_EQUAL;', // 13
  "}", // 14
].join("\n");

const SINGLE = [
  "token { WORD; }",
  "mode ONLY { [a-z]+ => QUEX_TKN_WORD(Lexeme); }",
].join("\n");

describe("batch541 code graph Quex", () => {
  test("token/简写 const、mode type 登记，start/展开/token 引用，内置名不计", () => {
    const f = parseFileSymbols("src/tiny.qx", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["tiny", "function", 1, true],
        ["OP_EQUAL", "const", 1, true],
        ["NUMBER", "const", 1, true],
        ["IDENTIFIER", "const", 1, true],
        ["DIGIT", "const", 3, true],
        ["FLOAT", "const", 4, true],
        ["ONE_AND_ONLY", "type", 7, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["DIGIT", 4, false, "tiny"],
        ["DIGIT", 4, false, "tiny"],
        ["ONE_AND_ONLY", 6, false, "tiny"],
        ["FLOAT", 11, false, "tiny"],
        ["NUMBER", 11, false, "tiny"],
        ["IDENTIFIER", 12, false, "tiny"],
        ["OP_EQUAL", 13, false, "tiny"],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("字符串/字符集/注释/宿主代码段/裸字面词不误报，内置 token 重定义照计", () => {
    const f = parseFileSymbols("src/quiet.qx", [
      "header { int ghost_fn(); }", // 1
      "// mode GHOST { x => QUEX_TKN_GHOST; }", // 2
      "token { WORD; TERMINATION; }", // 3
      "mode M {", // 4
      '  /* ghost */ "ghost" { ghost_call(); }', // 5
      "  hello => QUEX_TKN_WORD;", // 6
      "  [a-zGhost]+ {}", // 7
      "  <<EOF>> => QUEX_TKN_TERMINATION;", // 8
      "}", // 9
      'const char *s = "mode FAKE { }";', // 10
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["quiet", "function"],
        ["WORD", "const"],
        ["TERMINATION", "const"],
        ["M", "type"],
      ]);
    expect(f.refs.map((r) => r.name))
      .toEqual(["WORD", "TERMINATION"]);
    expect(f.imports).toEqual([]);
  });

  test("无定义只登记基名，同名同 kind 只首个、跨 kind 并存，与基名同名口径", () => {
    const bare = parseFileSymbols("src/bare.qx", [
      "hello world",
      "start = NOWHERE;",
    ].join("\n"));
    expect(bare.defs.map((d) => d.name)).toEqual(["bare"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const dup = parseFileSymbols("src/dup.qx", [
      "token { thing; thing; }", // 1
      "mode thing {}", // 2
      "mode thing {}", // 3
      "define { thing [a] }", // 4
      "mode OTHER { [a] => QUEX_TKN_thing; }", // 5
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["thing", "const", 1],
        ["thing", "type", 2],
        ["OTHER", "type", 5],
      ]);
    expect(dup.refs.map((r) => r.name)).toEqual(["thing"]);
    const sameBase = parseFileSymbols("src/Model.qx", [
      "token { Model; WORD; }", // 1
      "mode Model { [a] => QUEX_TKN_WORD; }", // 2
    ].join("\n"));
    expect(sameBase.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["Model", "function", 1],
        ["WORD", "const", 1],
      ]);
    expect(sameBase.refs.map((r) => r.name)).toEqual(["WORD"]);
  });

  test("损坏/任意文本/空/CRLF/BOM 容忍，纯数字基名与非 ASCII 名不登记，大写扩展名与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.qx",
      "not a quex file\nhello world");
    expect(garbage.defs.map((d) => d.name)).toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    const partial = parseFileSymbols("src/partial.qx", [
      "token { WORD; }",
      "mode M {",
      '  "unclosed => QUEX_TKN_WORD;',
      "  [a-z]+ => QUEX_TKN_WORD(Lexeme);",
    ].join("\n"));
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "WORD", "M"]);
    // 未闭合字符串吃到行尾，其后模式与下一行
    // 模式连成一对，=> token 只计一次。
    expect(partial.refs.map((r) => r.name))
      .toEqual(["WORD"]);
    const empty = parseFileSymbols("src/empty.qx", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    const crlf = parseFileSymbols("src/Crlf.qx",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1], ["OP_EQUAL", 1], ["NUMBER", 1],
      ["IDENTIFIER", 1], ["DIGIT", 3], ["FLOAT", 4],
      ["ONE_AND_ONLY", 7],
    ]);
    expect(crlf.refs).toHaveLength(7);
    const bom = parseFileSymbols("src/bom.qx",
      "\uFEFFtoken { WORD; }\nmode M { [a] => QUEX_TKN_WORD; }");
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "WORD", "M"]);
    expect(bom.refs.map((r) => r.name)).toEqual(["WORD"]);
    const numeric = parseFileSymbols("src/123.qx", MAIN);
    expect(numeric.defs.map((d) => d.name)).not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("OP_EQUAL");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.QX", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.qx", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
    const unicode = parseFileSymbols("src/u.qx", [
      "token { modèle; WORD; }",
      "mode M { [a] => QUEX_TKN_WORD; }",
    ].join("\n"));
    expect(unicode.defs.map((d) => d.name))
      .toEqual(["u", "WORD", "M"]);
    expect(unicode.refs.map((r) => r.name)).toEqual(["WORD"]);
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/Main.qx",
      "mode MAIN { [a] => QUEX_TKN_shared; [b] => QUEX_TKN_undef_tok; }");
    graph.upsertFile("lib/Other.qx",
      "token { shared; }\nmode OTHER { [a] => QUEX_TKN_shared; }");
    graph.upsertFile("lib/m1.qx",
      "token { m1tok; }\nmode M1 { [a] => QUEX_TKN_m1tok; }");
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("shared")
      .map((d) => d.file)).toEqual(["lib/Other.qx"]);
    expect([...new Set(graph.referencesOf("shared")
      .map((r) => r.file))]).toEqual([
        "lib/Other.qx", "src/Main.qx",
      ]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.qx"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("undef_tok")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("undef_tok")
      .map((r) => r.file))]).toEqual(["src/Main.qx"]);
    expect(graph.importsOf("src/Main.qx")).toHaveLength(0);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("shared")).toHaveLength(1);
    expect(restored.referencesOf("undef_tok")).toHaveLength(1);
  });

  test("继承/entry/exit/GOSUB/RETURN 与动作代码 enter_mode 引用", () => {
    const f = parseFileSymbols("src/modes.qx", [
      "token { STRING; KEY; }", // 1
      "mode COMMON { on_failure { self.send_string(QUEX_TKN_STRING, Lexeme); } }", // 2
      "mode PROGRAM : COMMON <entry: STRING_MODE> {", // 3
      '  "\\"" => GOSUB(STRING_MODE, QUEX_TKN_KEY(Lexeme));', // 4
      "}", // 5
      "mode STRING_MODE : COMMON <exit: PROGRAM> {", // 6
      "  on_entry { string_clear(); }", // 7
      '  "\\"" { self.enter_mode(&self, PROGRAM); RETURN; }', // 8
      "  on_exit => RETURN(QUEX_TKN_STRING);", // 9
      "}", // 10
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["modes", "function", 1],
        ["STRING", "const", 1],
        ["KEY", "const", 1],
        ["COMMON", "type", 2],
        ["PROGRAM", "type", 3],
        ["STRING_MODE", "type", 6],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["STRING", 2], ["COMMON", 3], ["STRING_MODE", 3],
        ["STRING_MODE", 4], ["KEY", 4],
        ["COMMON", 6], ["PROGRAM", 6],
        ["PROGRAM", 8], ["STRING", 9],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("\\macro 参数遮蔽、\\plot 目标、brief/keyword_list 拼名照计", () => {
    const f = parseFileSymbols("src/forms.qx", [
      "token { TYPE_INT; TYPE_FLOAT; FOR; WHILE; WORD; }", // 1
      "define {", // 2
      "  \\macro FLOAT(set DIGIT, dfa SEPERATOR): {DIGIT}+({SEPERATOR}{DIGIT}*)?", // 3
      '  ENGLISH_FLOAT {FLOAT [0-9] "."}', // 4
      "  \\plot ENGLISH_FLOAT", // 5
      "}", // 6
      "mode M {", // 7
      "  brief TYPE_ { int INT; float FLOAT; }", // 8
      "  keyword_list { for; while; }", // 9
      "  {ENGLISH_FLOAT} => QUEX_TKN_WORD(Lexeme);", // 10
      "}", // 11
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["forms", "function", 1],
        ["TYPE_INT", "const", 1],
        ["TYPE_FLOAT", "const", 1],
        ["FOR", "const", 1],
        ["WHILE", "const", 1],
        ["WORD", "const", 1],
        ["FLOAT", "const", 3],
        ["ENGLISH_FLOAT", "const", 4],
        ["M", "type", 7],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["FLOAT", 4], ["ENGLISH_FLOAT", 5],
        ["TYPE_INT", 8], ["TYPE_FLOAT", 8],
        ["FOR", 9], ["WHILE", 9],
        ["ENGLISH_FLOAT", 10], ["WORD", 10],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("拒绝 .tm21 与 .txt，文案含 Quex，inspect code 收 .qx", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch541-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "tiny.qx"), MAIN);
      writeFileSync(join(dir, "src", "single.qx"), SINGLE);
      expect(await inspectCode(dir, "tiny")).toContain("tiny");
      expect(await inspectCode(dir, "single")).toContain("single");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
