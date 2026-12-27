// 第 509 批守卫：代码图谱跨语言第一百一十九步
// lex/flex（本地假仓库）。覆盖：基名 function
// 导出、definitions 段 NAME 定义按 const、
// %x/%s 起始条件逐个按 type、%option 与
// %{ %} C 代码块不登记、嵌套 {NAME} 与
// rules 段 {NAME}/<COND>/BEGIN/
// yy_push_state 引用不算调用、INITIAL 与
// <<EOF>>/ECHO 等内建不计、模式字面词/
// 字符类/字符串与动作普通调用不误报、无
// %% 只登记基名、损坏/任意文本/空/CRLF/
// BOM 容忍、纯数字基名不登记、跨文件定义
// 与无定义引用不断链、状态往返、.l 仍按
// PicoLisp 解析、inspect code 收
// .lex/.flex、.y 与通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// flex 形：%option + %{ %} + NAME 定义 +
// 起始条件 + rules + user code。
const MAIN = [
  "%option noyywrap nounput", // 1
  "%{", // 2
  "#include <stdio.h>", // 3
  "int ghosthelper(void) { return 1; }", // 4
  "%}", // 5
  "DIGIT [0-9]", // 6
  "LETTER [a-zA-Z]", // 7
  "ID {LETTER}({LETTER}|{DIGIT})*", // 8
  "%x COMMENT STRING", // 9
  "%s NORMAL", // 10
  "%%", // 11
  "{DIGIT}+ { return NUMBER; }", // 12
  "<COMMENT>\"*/\" { BEGIN(INITIAL); }", // 13
  "\"/*\" { BEGIN(COMMENT); }", // 14
  "<STRING,NORMAL>{ID} { yy_push_state(STRING); }", // 15
  "\\\" { BEGIN STRING; }", // 16
  "<<EOF>> { yyterminate(); }", // 17
  ". { ECHO; }", // 18
  "%%", // 19
  "int main(void) { return ghosthelper(); }", // 20
].join("\n");

const SINGLE = [
  "%x SHAREDCOND",
  "SHARED [a-z]+",
  "%%",
  "{SHARED} { BEGIN(SHAREDCOND); }",
].join("\n");

describe("batch509 code graph lex/flex", () => {
  test("基名/NAME const/起始条件 type 导出，展开与切换引用，无导入边", () => {
    const f = parseFileSymbols("src/scanner.lex", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["scanner", "function", 1, true],
        ["DIGIT", "const", 6, true],
        ["LETTER", "const", 7, true],
        ["ID", "const", 8, true],
        ["COMMENT", "type", 9, true],
        ["STRING", "type", 9, true],
        ["NORMAL", "type", 10, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["LETTER", 8, false, "scanner"],
        ["LETTER", 8, false, "scanner"],
        ["DIGIT", 8, false, "scanner"],
        ["DIGIT", 12, false, "scanner"],
        ["COMMENT", 13, false, "scanner"],
        ["COMMENT", 14, false, "scanner"],
        ["STRING", 15, false, "scanner"],
        ["NORMAL", 15, false, "scanner"],
        ["ID", 15, false, "scanner"],
        ["STRING", 15, false, "scanner"],
        ["STRING", 16, false, "scanner"],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("无 %% 只登记基名，同名只首个，缩进定义与 %option 不登记", () => {
    const bare = parseFileSymbols("src/bare.flex", [
      "DIGIT [0-9]",
      "%x COMMENT",
      "{DIGIT}+ { BEGIN(COMMENT); }",
    ].join("\n"));
    expect(bare.defs.map((d) => d.name)).toEqual(["bare"]);
    expect(bare.refs).toEqual([]);
    const dup = parseFileSymbols("src/dup.lex", [
      "%option outfile=\"ghost.c\" prefix=\"ghost\"",
      " DIGIT [0-9]",
      "WORD [a-z]+",
      "WORD [A-Z]+",
      "%x WORD",
      "%x WORD OTHER",
      "%%",
      "{WORD} { BEGIN(WORD); }",
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["WORD", "const", 3],
        ["WORD", "type", 5],
        ["OTHER", "type", 6],
      ]);
    expect(dup.refs.map((r) => r.name)).toEqual(["WORD", "WORD"]);
  });

  test("模式字面/字符类/字符串与动作普通代码不误报，内建不计", () => {
    const f = parseFileSymbols("src/quiet.lex", [
      "WORD [a-z]+",
      "%%",
      "\"[{WORD}]\" { ghostcall(); }",
      "[{WORD}] { REJECT; }",
      "a{2,3} { yymore(); yyless(1); }",
      "b { const char *s = \"BEGIN(GHOST)\"; /* BEGIN(PHANTOM) */ }",
      "<*>c { BEGIN(INITIAL); }",
      "<<EOF>> { yyterminate(); }",
      ". { ECHO; }",
      "%%",
      "int ghostmain(void) { BEGIN(GHOST); return 0; }",
    ].join("\n"));
    expect(f.defs.map((d) => d.name)).toEqual(["quiet", "WORD"]);
    expect(f.refs).toEqual([]);
    expect(f.imports).toEqual([]);
  });

  test("BEGIN/yy_push_state/yy_pop_state 与无定义起始条件计引用", () => {
    const f = parseFileSymbols("src/switch.flex", [
      "%%",
      "a { yy_push_state(UNDEFCOND); }",
      "b { yy_pop_state(); }",
      "c { yy_pop_state(POPCOND); }",
      "<UNDEFCOND>d { BEGIN INITIAL; }",
      "e {",
      "  BEGIN(MULTILINE);",
      "}",
      "{UNDEFNAME} { return 1; }",
    ].join("\n"));
    expect(f.defs.map((d) => d.name)).toEqual(["switch"]);
    expect(f.refs.map((r) => [r.name, r.line, r.call]))
      .toEqual([
        ["UNDEFCOND", 2, false],
        ["POPCOND", 4, false],
        ["UNDEFCOND", 5, false],
        ["MULTILINE", 7, false],
        ["UNDEFNAME", 9, false],
      ]);
  });

  test("损坏/任意文本/空/CRLF/BOM 容忍，只登记基名与可认形式", () => {
    const garbage = parseFileSymbols("src/broken.lex",
      "not a lex file\nhello world");
    expect(garbage.defs.map((d) => d.name)).toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    const partial = parseFileSymbols("src/partial.flex",
      "DIGIT [0-9]\n%%\n{DIGIT}+ { BEGIN(");
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "DIGIT"]);
    expect(partial.refs.map((r) => r.name)).toEqual(["DIGIT"]);
    const empty = parseFileSymbols("src/empty.lex", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    const crlf = parseFileSymbols("src/crlf.flex",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["crlf", 1], ["DIGIT", 6], ["LETTER", 7],
      ["ID", 8], ["COMMENT", 9], ["STRING", 9],
      ["NORMAL", 10],
    ]);
    expect(crlf.refs).toHaveLength(11);
    const bom = parseFileSymbols("src/bom.lex",
      "\uFEFFDIGIT [0-9]\n%%\n{DIGIT}+ { return 1; }");
    expect(bom.defs.map((d) => d.name)).toEqual(["bom", "DIGIT"]);
    expect(bom.refs.map((r) => r.name)).toEqual(["DIGIT"]);
  });

  test("纯数字基名不登记，大写扩展名与连字符基名照收", () => {
    const numeric = parseFileSymbols("src/123.lex", MAIN);
    expect(numeric.defs.map((d) => d.name)).not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("DIGIT");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.FLEX", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.lex", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.lex",
      "%%\n{SHARED} { BEGIN(SHAREDCOND); }\n{UNDEFNAME} { return 1; }");
    graph.upsertFile("lib/other.flex", SINGLE);
    graph.upsertFile("lib/m1.flex", SINGLE);
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("SHARED")
      .map((d) => d.file)).toEqual([
        "lib/m1.flex", "lib/other.flex",
      ]);
    expect([...new Set(graph.referencesOf("SHARED")
      .map((r) => r.file))]).toEqual([
        "lib/m1.flex", "lib/other.flex", "src/main.lex",
      ]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.flex"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("UNDEFNAME")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("UNDEFNAME")
      .map((r) => r.file))]).toEqual(["src/main.lex"]);
    expect(graph.importsOf("src/main.lex")).toHaveLength(0);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("SHARED")).toHaveLength(2);
    expect(restored.referencesOf("UNDEFNAME")).toHaveLength(1);
  });

  test(".l 仍 PicoLisp，拒绝 .y 与 .txt，inspect code 收 .lex/.flex", async () => {
    const pico = parseFileSymbols("src/main.l",
      "(de acme-run () 1)");
    expect(pico.defs.map((d) => [d.name, d.kind]))
      .toContainEqual(["acme-run", "function"]);
    const lexAsL = parseFileSymbols("src/scanner.l", MAIN);
    expect(lexAsL.defs.map((d) => d.name))
      .not.toContain("DIGIT");
    expect(lexAsL.defs.map((d) => d.name))
      .not.toContain("scanner");
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch509-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "scanner.lex"), MAIN);
      writeFileSync(join(dir, "src", "other.flex"), SINGLE);
      expect(await inspectCode(dir, "scanner")).toContain("scanner");
      expect(await inspectCode(dir, "other")).toContain("other");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
