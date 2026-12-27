// 第 534 批守卫：代码图谱跨语言第一百四十四步
// peg/leg（.peg，本地假仓库）。覆盖：
// leg 形 %{ %} 声明段、name = 规则、|
// 选择、; 收尾、label:Rule 绑定、连字
// 符规则名、单 - 规则不登记、%%
// trailer 不扫描；peg 形 name <- 规则、
// / 选择、&/! 谓词、&{}/!{}/@{}/~{}
// 动作、<...> 捕获、字符类与字面量；
// 无 include/import 机制不登记导入边、
// %value 等非 peg/leg 指令容忍跳过；
// 注释/字符串/字符类/动作 C 代码不误
// 报；无规则只登记基名、同名同 kind
// 只首个、与基名同名只基名；损坏/任意
// 文本/空/CRLF/BOM 容忍、纯数字基名
// 与非 ASCII 名不登记、跨文件定义
// （gabc [em1] 命中 m1.peg）与无定义
// 引用不断链、状态往返、inspect code
// 收 .peg、.step 与通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// leg 组合形：声明段 + label 绑定 +
// 连字符规则 + 单 - 规则 + trailer。
const MAIN = [
  "%{", // 1
  "#include <stdio.h>", // 2
  "int vars[26];", // 3
  "%}", // 4
  "Stmt = - e:Expr EOL { printf(\"%d\\n\", e); }", // 5
  "     | (!EOL .)* EOL { printf(\"error\\n\"); } ;", // 6
  "Expr = i:ID ASSIGN s:Sum { $$ = vars[i] = s; }", // 7
  "     | s:Sum { $$ = s; }", // 8
  "Sum = l:Product (PLUS r:Product { l += r; })* { $$ = l; }", // 9
  "Product = Value (TIMES Value)*", // 10
  "Value = NUMBER | ID !ASSIGN | l-paren Expr r-paren", // 11
  "NUMBER = < [0-9]+ > - { $$ = atoi(yytext); }", // 12
  "ID = < [a-z] > - { $$ = yytext[0] - 'a'; }", // 13
  "ASSIGN = '=' -", // 14
  "PLUS = '+' -", // 15
  "TIMES = '*' -", // 16
  "l-paren = '(' -", // 17
  "r-paren = ')' -", // 18
  "- = [ \\t]*", // 19
  "EOL = '\\n' | '\\r\\n' | ';'", // 20
  "%%", // 21
  "int main() { GhostRule = 1; return yyparse(); }", // 22
].join("\n");

const SINGLE = [
  "start <- \"username\"",
].join("\n");

describe("batch534 code graph peg/leg", () => {
  test("leg 形基名/规则/连字符名登记、label 绑定引用、单 - 与 trailer 不登记、无导入边", () => {
    const f = parseFileSymbols("src/calc.peg", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["calc", "function", 1, true],
        ["Stmt", "function", 5, true],
        ["Expr", "function", 7, true],
        ["Sum", "function", 9, true],
        ["Product", "function", 10, true],
        ["Value", "function", 11, true],
        ["NUMBER", "function", 12, true],
        ["ID", "function", 13, true],
        ["ASSIGN", "function", 14, true],
        ["PLUS", "function", 15, true],
        ["TIMES", "function", 16, true],
        ["l-paren", "function", 17, true],
        ["r-paren", "function", 18, true],
        ["EOL", "function", 20, true],
      ]);
    // label 左值 e/i/s/l/r 不计、绑定
    // 目标照计；单 - 引用不计；动作与
    // trailer 内 GhostRule/yyparse 不
    // 误报。
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["Expr", 5, false, "calc"],
        ["EOL", 5, false, "calc"],
        ["EOL", 6, false, "calc"],
        ["EOL", 6, false, "calc"],
        ["ID", 7, false, "calc"],
        ["ASSIGN", 7, false, "calc"],
        ["Sum", 7, false, "calc"],
        ["Sum", 8, false, "calc"],
        ["Product", 9, false, "calc"],
        ["PLUS", 9, false, "calc"],
        ["Product", 9, false, "calc"],
        ["Value", 10, false, "calc"],
        ["TIMES", 10, false, "calc"],
        ["Value", 10, false, "calc"],
        ["NUMBER", 11, false, "calc"],
        ["ID", 11, false, "calc"],
        ["ASSIGN", 11, false, "calc"],
        ["l-paren", 11, false, "calc"],
        ["Expr", 11, false, "calc"],
        ["r-paren", 11, false, "calc"],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("peg 形 <- 规则、/ 选择、谓词与四种动作、捕获与字符类", () => {
    const f = parseFileSymbols("src/user.peg", [
      "# leading comment GhostRule <- 'x'", // 1
      "start <- \"username\" { printf(\"%s\", getlogin()); }", // 2
      "       / < . > { putchar(yytext[0]); }", // 3
      "Comment <- '#' (!EndOfLine .)* EndOfLine", // 4
      "Space <- ' ' / '\\t' / EndOfLine", // 5
      "EndOfLine <- '\\r\\n' / '\\n' / '\\r'", // 6
      "EndOfFile <- !.", // 7
      "Ident <- < [a-zA-Z_] [a-zA-Z_0-9]* > Space", // 8
      "Guarded <- &Ident !Comment &{ yytext[0] } !{ ghost() } @{ trace(); } Ident ~{ error(\"bad\"); }", // 9
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["user", "function", 1],
        ["start", "function", 2],
        ["Comment", "function", 4],
        ["Space", "function", 5],
        ["EndOfLine", "function", 6],
        ["EndOfFile", "function", 7],
        ["Ident", "function", 8],
        ["Guarded", "function", 9],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["EndOfLine", 4],
        ["EndOfLine", 4],
        ["EndOfLine", 5],
        ["Space", 8],
        ["Ident", 9],
        ["Comment", 9],
        ["Ident", 9],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("注释与字符串/字符类/动作/声明段内标识符不误报，%value 容忍跳过", () => {
    const f = parseFileSymbols("src/quiet.peg", [
      "%value \"int\"", // 1
      "%{ int GhostDecl; %}", // 2
      "# GhostRule <- Item", // 3
      "Model <- 'ghostword' \"GhostWord\" [a-z] Item { GhostAction(); if (x) { y(); } }", // 4
      "Item <- 'x' # trailing GhostTail", // 5
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["quiet", "function"],
        ["Model", "function"],
        ["Item", "function"],
      ]);
    expect(f.refs.map((r) => r.name)).toEqual(["Item"]);
    expect(f.imports).toEqual([]);
  });

  test("无规则只登记基名，同名同 kind 只首个，与基名同名只基名", () => {
    const bare = parseFileSymbols("src/bare.peg", [
      "%{ int x; %}",
      "hello world",
      "%%",
      "int main() { return 0; }",
    ].join("\n"));
    expect(bare.defs.map((d) => d.name)).toEqual(["bare"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const dup = parseFileSymbols("src/dup.peg", [
      "Thing <- TOK",
      "Thing = TOK ;",
      "TOK <- 'x'",
      "TOK <- 'y'",
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["Thing", "function", 1],
        ["TOK", "function", 3],
      ]);
    expect(dup.refs.map((r) => r.name)).toEqual(["TOK", "TOK"]);
    const sameRule = parseFileSymbols("src/Model.peg", [
      "Model <- Item",
      "Item <- 'x'",
    ].join("\n"));
    expect(sameRule.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["Model", "function"],
        ["Item", "function"],
      ]);
    expect(sameRule.refs.map((r) => r.name)).toEqual(["Item"]);
  });

  test("损坏/任意文本/空/CRLF/BOM 容忍，纯数字基名与非 ASCII 名不登记，大写扩展名与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.peg",
      "not a peg file\nhello world");
    expect(garbage.defs.map((d) => d.name)).toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    const partial = parseFileSymbols("src/partial.peg",
      "Model <- 'unclosed\nItem <- 'x' { unclosed(");
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "Model", "Item"]);
    expect(partial.refs).toEqual([]);
    const empty = parseFileSymbols("src/empty.peg", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    const crlf = parseFileSymbols("src/Crlf.peg",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1], ["Stmt", 5], ["Expr", 7],
      ["Sum", 9], ["Product", 10], ["Value", 11],
      ["NUMBER", 12], ["ID", 13], ["ASSIGN", 14],
      ["PLUS", 15], ["TIMES", 16], ["l-paren", 17],
      ["r-paren", 18], ["EOL", 20],
    ]);
    expect(crlf.refs).toHaveLength(20);
    const bom = parseFileSymbols("src/bom.peg",
      "\uFEFFModel <- Item\nItem <- 'x'");
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "Model", "Item"]);
    expect(bom.refs.map((r) => r.name)).toEqual(["Item"]);
    const numeric = parseFileSymbols("src/123.peg", MAIN);
    expect(numeric.defs.map((d) => d.name)).not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("Stmt");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.PEG", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.peg", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
    const unicode = parseFileSymbols("src/u.peg",
      "Modèle <- Item\nModel <- Modèle Item\nItem <- 'x'");
    expect(unicode.defs.map((d) => d.name))
      .toEqual(["u", "Model", "Item"]);
    expect(unicode.refs.map((r) => r.name)).toEqual(["Item", "Item"]);
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/Main.peg",
      "Model <- SHARED UNDEF");
    graph.upsertFile("lib/Other.peg",
      "Model <- SHARED\nSHARED <- 'x'");
    graph.upsertFile("lib/m1.peg",
      "Model <- m1rule\nm1rule <- SHARED");
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("SHARED")
      .map((d) => d.file)).toEqual(["lib/Other.peg"]);
    expect([...new Set(graph.referencesOf("SHARED")
      .map((r) => r.file))]).toEqual([
        "lib/m1.peg", "lib/Other.peg", "src/Main.peg",
      ]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.peg"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("UNDEF")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("UNDEF")
      .map((r) => r.file))]).toEqual(["src/Main.peg"]);
    expect(graph.importsOf("src/Main.peg")).toHaveLength(0);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("SHARED")).toHaveLength(1);
    expect(restored.referencesOf("UNDEF")).toHaveLength(1);
  });

  test("leg ; 可选收尾与声明段居中、无导入机制", () => {
    const f = parseFileSymbols("src/mixed.peg", [
      "First = Second ;", // 1
      "%{ static int helper; %}", // 2
      "Second = 'x'", // 3
      "Third <- Second", // 4
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.line])).toEqual([
      ["mixed", 1], ["First", 1],
      ["Second", 3], ["Third", 4],
    ]);
    expect(f.refs.map((r) => r.name))
      .toEqual(["Second", "Second"]);
    expect(f.imports).toEqual([]);
  });

  test("拒绝 .tm21 与 .txt，文案含 peg/leg，inspect code 收 .peg", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch534-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "calc.peg"), MAIN);
      writeFileSync(join(dir, "src", "user.peg"), SINGLE);
      expect(await inspectCode(dir, "calc")).toContain("calc");
      expect(await inspectCode(dir, "user")).toContain("user");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
