// 第 526 批守卫：代码图谱跨语言第一百
// 三十六步 Coco/R（本地假仓库）。覆
// 盖：基名 function、COMPILER 名
// type、CHARACTERS/TOKENS/PRAGMAS/
// NAMES 名 const、产生式 LHS
// function（与 COMPILER 同名两 kind
// 并存）、产生式/TOKENS 右侧字符集/
// CHARACTERS 右侧集合/NAMES 右侧引
// 用、WEAK/SYNC/ANY/IF 与关键字不
// 计、终结符/字符集字面/语义动作/属
// 性/COMMENTS/IGNORE/全局声明不误
// 报、import/using external 边（叶
// 名/别名/*）、手写扫描器 TOKENS 与
// <. .> 属性、嵌套注释与 // 注释不
// 误报、无声明/产生式只登记基名
// （import 边照登、COMPILER 名不登
// 记）、同名同 kind 只首个（含与基
// 名同名）、同行多产生式、损坏/任意
// 文本/空/CRLF/BOM 容忍、纯数字基
// 名与非 ASCII 名不登记、跨文件定义
// 与无定义引用不断链、状态往返、
// inspect code 收 .atg、.tx 与
// 通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 计算器风格 Coco/R 文法：导入、全局
// 声明、字符集、token、NAMES、
// pragma、注释/空白声明与产生式。
const MAIN = [
  "using System;", // 1
  "using IO = System.IO;", // 2
  "import java.util.List;", // 3
  "COMPILER Calc", // 4
  "static int sum; static void Add(int x) { sum = sum + x; }", // 5
  "IGNORECASE", // 6
  "CHARACTERS", // 7
  "digit = '0' .. '9'.", // 8
  "letter = 'A' .. 'Z' + 'a' .. 'z'.", // 9
  "hexDigit = digit + \"ABCDEF\".", // 10
  "noDigit = ANY - digit.", // 11
  "TOKENS", // 12
  "ident = letter { letter | digit | '_' }.", // 13
  "number = digit { digit } [ '.' digit { digit } ] CONTEXT (\"..\").", // 14
  "while = \"while\".", // 15
  "NAMES", // 16
  "period = \".\" .", // 17
  "ellipsis = \"...\" .", // 18
  "PRAGMAS", // 19
  "option = '$' { letter }. (. ghost(); .)", // 20
  "COMMENTS FROM \"/*\" TO \"*/\" NESTED", // 21
  "COMMENTS FROM \"//\" TO eol", // 22
  "IGNORE '\\t' + '\\r' + '\\n'", // 23
  "PRODUCTIONS", // 24
  "Calc (. int x; .) = \"CALC\" Expr<out x> (. Print(x); .) .", // 25
  "Expr<out int x> (. int y; .) = Term<out x> { '+' Term<out y> } SYNC .", // 26
  "Term<out int x> = Factor<out x> { WEAK \"*\" Factor<out x> } .", // 27
  "Factor<out int x> = number (. x = Parse(t.val); .) | '(' Expr<out x> ')' | ANY | IF (IsCast()) ident .", // 28
  "END Calc.", // 29
].join("\n");

const SINGLE = [
  "COMPILER Single",
  "CHARACTERS",
  "letter = 'a' .. 'z'.",
  "TOKENS",
  "ident = letter { letter }.",
  "PRODUCTIONS",
  "Single = ident .",
  "END Single.",
].join("\n");

describe("batch526 code graph coco r", () => {
  test("基名/COMPILER/字符集/token/pragma/LHS 导出，表达式与右侧引用，代码与声明不误报", () => {
    const f = parseFileSymbols("src/calc.atg", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["calc", "function", 1, true],
        ["Calc", "type", 4, true],
        ["digit", "const", 8, true],
        ["letter", "const", 9, true],
        ["hexDigit", "const", 10, true],
        ["noDigit", "const", 11, true],
        ["ident", "const", 13, true],
        ["number", "const", 14, true],
        ["while", "const", 15, true],
        ["period", "const", 17, true],
        ["ellipsis", "const", 18, true],
        ["option", "const", 20, true],
        ["Calc", "function", 25, true],
        ["Expr", "function", 26, true],
        ["Term", "function", 27, true],
        ["Factor", "function", 28, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["digit", 10, false, "calc"],
        ["digit", 11, false, "calc"],
        ["letter", 13, false, "calc"],
        ["letter", 13, false, "calc"],
        ["digit", 13, false, "calc"],
        ["digit", 14, false, "calc"],
        ["digit", 14, false, "calc"],
        ["digit", 14, false, "calc"],
        ["digit", 14, false, "calc"],
        ["letter", 20, false, "calc"],
        ["Expr", 25, false, "calc"],
        ["Term", 26, false, "calc"],
        ["Term", 26, false, "calc"],
        ["Factor", 27, false, "calc"],
        ["Factor", 27, false, "calc"],
        ["number", 28, false, "calc"],
        ["Expr", 28, false, "calc"],
        ["ident", 28, false, "calc"],
      ]);
    expect(f.imports).toEqual([
      {
        file: "src/calc.atg", line: 1,
        specifier: "System",
        resolvedFile: null, external: true,
        names: [{ imported: "System", local: "System" }],
        reexport: false,
      },
      {
        file: "src/calc.atg", line: 2,
        specifier: "System.IO",
        resolvedFile: null, external: true,
        names: [{ imported: "IO", local: "IO" }],
        reexport: false,
      },
      {
        file: "src/calc.atg", line: 3,
        specifier: "java.util.List",
        resolvedFile: null, external: true,
        names: [{ imported: "List", local: "List" }],
        reexport: false,
      },
    ]);
  });

  test("手写扫描器 TOKENS、<. .> 属性、import 星号与 static", () => {
    const f = parseFileSymbols("src/grammar.atg", [
      "import java_cup.runtime.*;", // 1
      "import static java.lang.Math.max;", // 2
      "COMPILER Grammar", // 3
      "TOKENS ident number \"if\"", // 4
      "NAMES semi = \";\" . alias = ident .", // 5
      "PRODUCTIONS", // 6
      "Grammar = ident <. List<String> xs .> Item<. a > b .> .", // 7
      "Item<out int x> = number | \"done\" .", // 8
      "END Grammar.", // 9
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["grammar", "function", 1],
        ["Grammar", "type", 3],
        ["ident", "const", 4],
        ["number", "const", 4],
        ["semi", "const", 5],
        ["alias", "const", 5],
        ["Grammar", "function", 7],
        ["Item", "function", 8],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["ident", 5],
        ["ident", 7],
        ["Item", 7],
        ["number", 8],
      ]);
    expect(f.imports.map((e) => [e.specifier, e.names]))
      .toEqual([
        ["java_cup.runtime.*", []],
        ["java.lang.Math.max",
          [{ imported: "max", local: "max" }]],
      ]);
  });

  test("嵌套注释、// 注释、字符串与语义动作不误报", () => {
    const f = parseFileSymbols("src/comments.atg", [
      "/* outer /* inner TOKENS ghost = letter. */ PRODUCTIONS Ghost = ident. */", // 1
      "// COMPILER Phantom PRODUCTIONS Phantom = ident.", // 2
      "COMPILER Real", // 3
      "CHARACTERS", // 4
      "letter = 'a' .. 'z'.", // 5
      "TOKENS", // 6
      "ident = letter { letter }.", // 7
      "PRODUCTIONS", // 8
      "Real = ident (. act(\"phantom\"); ghost(); .) | \"TOKENS\" missing .", // 9
      "END Real.", // 10
    ].join("\n"));
    expect(f.defs.map((d) => d.name))
      .toEqual(["comments", "Real", "letter", "ident", "Real"]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["letter", 7],
        ["letter", 7],
        ["ident", 9],
        ["missing", 9],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("无声明/产生式只登记基名（import 边照登），同名同 kind 只首个（含与基名同名）", () => {
    const bare = parseFileSymbols("src/plain.atg", [
      "using System;",
      "COMPILER Only",
      "END Only.",
    ].join("\n"));
    expect(bare.defs.map((d) => d.name)).toEqual(["plain"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports.map((e) => e.specifier))
      .toEqual(["System"]);
    const dup = parseFileSymbols("src/dup.atg", [
      "COMPILER dup", // 1
      "CHARACTERS", // 2
      "letter = 'a' .. 'z'.", // 3
      "digit = '0' .. '9'.", // 4
      "TOKENS", // 5
      "thing = letter.", // 6
      "thing = digit.", // 7
      "PRODUCTIONS", // 8
      "dup = thing thing .", // 9
      "thing = thing .", // 10
      "END dup.", // 11
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["letter", "const", 3],
        ["digit", "const", 4],
        ["thing", "const", 6],
        ["thing", "function", 10],
      ]);
    expect(dup.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["letter", 6],
        ["digit", 7],
        ["thing", 9],
        ["thing", 9],
        ["thing", 10],
      ]);
  });

  test("同行多产生式照收，无扫描器段与未声明引用照收", () => {
    const f = parseFileSymbols("src/multi.atg", [
      "COMPILER Multi PRODUCTIONS First = Second ident . Second = First . END Multi.", // 1
    ].join("\n"));
    expect(f.defs.map((d) => d.name))
      .toEqual(["multi", "Multi", "First", "Second"]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["Second", 1],
        ["ident", 1],
        ["First", 1],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("损坏/任意文本/空/CRLF/BOM 容忍，纯数字基名与非 ASCII 名不登记", () => {
    const garbage = parseFileSymbols("src/broken.atg",
      "not a coco file\nhello world");
    expect(garbage.defs.map((d) => d.name))
      .toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    const partial = parseFileSymbols("src/partial.atg",
      "COMPILER P\nTOKENS\nnum = digit.\nPRODUCTIONS\nP = num missing");
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "P", "num", "P"]);
    expect(partial.refs.map((r) => r.name))
      .toEqual(["digit", "num", "missing"]);
    const empty = parseFileSymbols("src/empty.atg", "");
    expect(empty.defs.map((d) => d.name))
      .toEqual(["empty"]);
    const crlf = parseFileSymbols("src/calc.atg",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line]))
      .toEqual([
        ["calc", 1], ["Calc", 4], ["digit", 8],
        ["letter", 9], ["hexDigit", 10],
        ["noDigit", 11], ["ident", 13],
        ["number", 14], ["while", 15],
        ["period", 17], ["ellipsis", 18],
        ["option", 20], ["Calc", 25],
        ["Expr", 26], ["Term", 27],
        ["Factor", 28],
      ]);
    expect(crlf.refs).toHaveLength(18);
    const bom = parseFileSymbols("src/bom.atg",
      "\uFEFFCOMPILER Bom\nTOKENS\nnum = digit.\nPRODUCTIONS\nBom = num .\nEND Bom.");
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "Bom", "num", "Bom"]);
    expect(bom.refs.map((r) => r.name))
      .toEqual(["digit", "num"]);
    const numeric = parseFileSymbols("src/123.atg", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("Calc");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Calc.ATG", MAIN);
    expect(upper.defs[0]?.name).toBe("Calc");
    expect(upper.defs.map((d) => [d.name, d.kind]))
      .not.toContainEqual(["Calc", "type"]);
    const hyphen = parseFileSymbols("src/a-b_c.atg", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
    const nonAscii = parseFileSymbols("src/cafe.atg", [
      "COMPILER Cafe",
      "CHARACTERS",
      "letter = 'a' .. 'z'.",
      "digit = '0' .. '9'.",
      "TOKENS",
      "café = letter.",
      "ok = digit.",
      "PRODUCTIONS",
      "Café = ok café .",
      "END Cafe.",
    ].join("\n"));
    expect(nonAscii.defs.map((d) => d.name))
      .toEqual(["cafe", "Cafe", "letter", "digit", "ok"]);
    expect(nonAscii.refs.map((r) => r.name))
      .toEqual(["letter", "digit", "ok"]);
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/Main.atg", [
      "COMPILER Main",
      "PRODUCTIONS",
      "Main = shared SHARED undef .",
      "END Main.",
    ].join("\n"));
    graph.upsertFile("lib/Other.atg", [
      "COMPILER Other",
      "CHARACTERS",
      "letter = 'a' .. 'z'.",
      "digit = '0' .. '9'.",
      "TOKENS",
      "shared = letter.",
      "SHARED = digit.",
      "PRODUCTIONS",
      "Other = shared SHARED .",
      "END Other.",
    ].join("\n"));
    graph.upsertFile("lib/m1.atg", [
      "COMPILER M1",
      "PRODUCTIONS",
      "M1 = shared .",
      "END M1.",
    ].join("\n"));
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("shared")
      .map((d) => d.file)).toEqual(["lib/Other.atg"]);
    expect([...new Set(graph.referencesOf("shared")
      .map((r) => r.file))]).toEqual([
        "lib/m1.atg", "lib/Other.atg", "src/Main.atg",
      ]);
    expect(graph.definitionsOf("SHARED")
      .map((d) => d.file)).toEqual(["lib/Other.atg"]);
    expect([...new Set(graph.referencesOf("SHARED")
      .map((r) => r.file))]).toEqual([
        "lib/Other.atg", "src/Main.atg",
      ]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.atg"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("undef")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("undef")
      .map((r) => r.file))]).toEqual(["src/Main.atg"]);
    expect(graph.importsOf("src/Main.atg")).toEqual([]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("shared")).toHaveLength(1);
    expect(restored.referencesOf("undef")).toHaveLength(1);
  });

  test("拒绝 .tm21 与 .txt，文案含 Coco/R，inspect code 收 .atg", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch526-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "calc.atg"), MAIN);
      writeFileSync(join(dir, "src", "single.atg"), SINGLE);
      expect(await inspectCode(dir, "calc")).toContain("calc");
      expect(await inspectCode(dir, "Expr")).toContain("Expr");
      expect(await inspectCode(dir, "single")).toContain("single");
      expect(await inspectCode(dir, "Single")).toContain("Single");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
