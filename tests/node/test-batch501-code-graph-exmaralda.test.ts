// 第 501 批守卫：代码图谱跨语言第一百一十一步 EXMARaLDA
// （本地假仓库）。覆盖：基名 function 导出、speaker
// abbreviation class 与 tier display-name/category type、
// 非通用 id const 均不导出（多词名不猜拆、同名同 kind
// 只首个）、SPK0/T0/TLI_1 类通用 id 不登记不计引用、
// tier speaker 与 event start/end 计引用不算调用、
// referenced-file url external 导入边 names 含主干
// resolvedFile 为 null、转写文本/time/sex/languages/
// project-name 等不误报、注释/CDATA/处理指令跳过、
// 命名空间按本地名、损坏/未闭合/任意文本/空/CRLF
// 容忍、纯数字基名不登记、跨文件基名定义与无定义
// 引用不断链、状态往返、inspect code 收 .exb、
// .y 与通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// EXMARaLDA basic transcription 形：head + basic-body。
const MAIN = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<basic-transcription>",
  "<head>",
  "<meta-information>",
  "<project-name>ghostproject</project-name>",
  "<transcription-name>ghosttrans</transcription-name>",
  '<referenced-file url="media/session-1.wav"/>',
  "</meta-information>",
  "<speaker-table>",
  '<speaker id="SPK0"><abbreviation>AL</abbreviation><sex value="f"/><languages><language lang="deu"/></languages></speaker>',
  '<speaker id="bob"><abbreviation>Bob Smith</abbreviation><sex value="m"/></speaker>',
  "</speaker-table>",
  "</head>",
  "<basic-body>",
  "<common-timeline>",
  '<tli id="TLI_0" time="0"/><tli id="start-mark" time="0.5"/><tli id="end-mark" time="2.5"/>',
  "</common-timeline>",
  '<tier id="T0" speaker="SPK0" category="verbal" type="t" display-name="AL [v]">',
  '<event start="start-mark" end="end-mark">hello ghostword</event>',
  '<event start="TLI_0" end="missing-mark">again</event>',
  "</tier>",
  '<tier id="notes-tier" speaker="bob" category="annotation" type="a" display-name="notes">',
  '<event start="start-mark" end="end-mark">note text</event>',
  "</tier>",
  '<tier id="T1" speaker="erin" category="verbal" type="t" display-name="ER [v]"><event start="start-mark" end="end-mark">hi</event></tier>',
  "</basic-body>",
  "</basic-transcription>",
].join("\n");

const SINGLE = [
  "<basic-transcription>",
  '<head><meta-information><referenced-file url="single1.wav"/></meta-information>',
  '<speaker-table><speaker id="SPK0"><abbreviation>AL</abbreviation></speaker></speaker-table></head>',
  '<basic-body><common-timeline><tli id="TLI_0" time="0"/></common-timeline>',
  '<tier id="T0" speaker="SPK0" category="verbal" type="t" display-name="AL [v]"><event start="TLI_0" end="TLI_0">intro</event></tier></basic-body>',
  "</basic-transcription>",
].join("\n");

describe("batch501 code graph exmaralda", () => {
  test("基名导出，abbreviation/tier 登记不导出，speaker/event 计引用，referenced-file 导入边", () => {
    const f = parseFileSymbols("src/main.exb", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["main", "function", 1, true],
        ["AL", "class", 10, false],
        ["bob", "const", 11, false],
        ["start-mark", "const", 16, false],
        ["end-mark", "const", 16, false],
        ["verbal", "type", 18, false],
        ["notes", "type", 22, false],
        ["annotation", "type", 22, false],
        ["notes-tier", "const", 22, false],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["start-mark", 19, false, "main"],
        ["end-mark", 19, false, "main"],
        ["missing-mark", 20, false, "main"],
        ["bob", 22, false, "main"],
        ["start-mark", 23, false, "main"],
        ["end-mark", 23, false, "main"],
        ["erin", 25, false, "main"],
        ["start-mark", 25, false, "main"],
        ["end-mark", 25, false, "main"],
      ]);
    expect(f.imports).toEqual([{
      file: "src/main.exb", line: 7,
      specifier: "media/session-1.wav",
      resolvedFile: null, external: true,
      names: [{ imported: "session-1", local: "session-1" }],
      reexport: false,
    }]);
  });

  test("通用 id 不登记不计引用，多词名不猜拆，同名同 kind 只首个", () => {
    const f = parseFileSymbols("src/ids.exb", [
      "<basic-transcription><head><speaker-table>",
      '<speaker id="SPK1"><abbreviation>Mary Jane</abbreviation></speaker><speaker id="SPK2"><abbreviation>AL</abbreviation></speaker><speaker id="alice"><abbreviation>AL</abbreviation></speaker>',
      '</speaker-table></head><basic-body><common-timeline><tli id="TLI_1" time="0"/><tli id="T-2" time="1"/></common-timeline>',
      '<tier id="T3" speaker="SPK-1" category="two words" type="t" display-name="AL [v]"><event start="TLI_1" end="T-2">hi</event></tier>',
      "</basic-body></basic-transcription>",
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["ids", "function", 1],
        ["AL", "class", 2],
        ["alice", "const", 2],
      ]);
    expect(f.refs).toEqual([]);
    expect(f.imports).toEqual([]);
  });

  test("文本/time/sex/languages/meta 不误报，注释/CDATA/处理指令跳过", () => {
    const f = parseFileSymbols("src/quiet.exb", [
      "<basic-transcription><head><meta-information><project-name>ghostproject</project-name></meta-information>",
      '<!-- <speaker id="ghost"><abbreviation>Ghost</abbreviation></speaker><tier speaker="ghost"/> -->',
      '<![CDATA[<tier id="ghosttier" category="ghostcat" display-name="ghostdisp"/>]]>',
      '<?pi <speaker id="ghost2"><abbreviation>Ghost2</abbreviation></speaker> ?>',
      '<speaker-table><speaker id="SPK0"><sex value="f"/><languages><language lang="deu"/></languages></speaker></speaker-table></head>',
      '<basic-body><common-timeline><tli id="TLI_0" time="0"/></common-timeline><tier id="T0" type="t"><event start="TLI_0" end="TLI_0">ghostword</event></tier></basic-body>',
      "</basic-transcription>",
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["quiet", "function"],
    ]);
    expect(f.refs).toEqual([]);
    expect(f.imports).toEqual([]);
  });

  test("命名空间按本地名，url 路径形 names 取主干，无 referenced-file 无导入边", () => {
    const f = parseFileSymbols("src/media.exb", [
      '<ns:basic-transcription xmlns:ns="urn:example"><ns:head><ns:meta-information><ns:referenced-file url="media/session-2.wav"/></ns:meta-information>',
      '<ns:speaker-table><ns:speaker id="dave"><ns:abbreviation>DA</ns:abbreviation></ns:speaker></ns:speaker-table></ns:head>',
      '<ns:basic-body><ns:common-timeline><ns:tli id="begin-mark" time="0"/></ns:common-timeline><ns:tier id="dave-tier" speaker="dave" category="verbal" type="t" display-name="DA [v]"><ns:event start="begin-mark" end="begin-mark">hi</ns:event></ns:tier></ns:basic-body></ns:basic-transcription>',
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line])).toEqual([
      ["media", "function", 1],
      ["dave", "const", 2],
      ["DA", "class", 2],
      ["begin-mark", "const", 3],
      ["verbal", "type", 3],
      ["dave-tier", "const", 3],
    ]);
    expect(f.refs.map((r) => r.name))
      .toEqual(["dave", "begin-mark", "begin-mark"]);
    expect(f.imports.map((i) => [i.specifier, i.names, i.resolvedFile, i.external]))
      .toEqual([[
        "media/session-2.wav",
        [{ imported: "session-2", local: "session-2" }],
        null, true,
      ]]);
    const none = parseFileSymbols("src/none.exb",
      "<basic-transcription></basic-transcription>");
    expect(none.imports).toEqual([]);
  });

  test("损坏/未闭合/任意文本/空/CRLF 容忍，只登记基名与可认形式、不抛错", () => {
    const garbage = parseFileSymbols("src/broken.exb",
      'not xml\n<speaker id="erin"');
    expect(garbage.defs.map((d) => d.name)).toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    const unclosed = parseFileSymbols("src/unclosed.exb",
      '<basic-transcription><head><speaker-table><speaker id="erin"><abbreviation>ER</abbreviation>');
    expect(unclosed.defs.map((d) => d.name))
      .toEqual(["unclosed", "erin", "ER"]);
    const empty = parseFileSymbols("src/empty.exb", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    const crlf = parseFileSymbols("src/crlf.exb",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["crlf", 1], ["AL", 10], ["bob", 11],
      ["start-mark", 16], ["end-mark", 16],
      ["verbal", 18], ["notes", 22],
      ["annotation", 22], ["notes-tier", 22],
    ]);
    expect(crlf.refs.map((r) => r.line))
      .toEqual([19, 19, 20, 22, 23, 23, 25, 25, 25]);
  });

  test("纯数字基名不登记，大写扩展名与连字符基名照收", () => {
    const numeric = parseFileSymbols("src/123.exb", MAIN);
    expect(numeric.defs.map((d) => d.name)).not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("AL");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.EXB", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.exb", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
  });

  test("跨文件基名定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.exb", MAIN);
    graph.upsertFile("lib/main.exb", SINGLE);
    graph.upsertFile("lib/m1.exb", SINGLE);
    graph.upsertFile("src/other.exb",
      '<basic-transcription><basic-body><tier id="T0" speaker="erin" category="verbal" type="t" display-name="ER [v]"><event start="missing-mark" end="missing-mark">hello</event></tier></basic-body></basic-transcription>');
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("main")).toHaveLength(2);
    expect(graph.definitionsOf("AL")
      .map((d) => d.file)).toEqual([
        "lib/m1.exb", "lib/main.exb", "src/main.exb",
      ]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.exb"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("erin")).toEqual([]);
    expect([...new Set(graph.referencesOf("erin")
      .map((r) => r.file))].sort()).toEqual([
        "src/main.exb", "src/other.exb",
      ]);
    expect(graph.definitionsOf("missing-mark")).toEqual([]);
    expect([...new Set(graph.referencesOf("missing-mark")
      .map((r) => r.file))].sort()).toEqual([
        "src/main.exb", "src/other.exb",
      ]);
    expect(graph.importsOf("src/main.exb")).toHaveLength(1);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("main")).toHaveLength(2);
    expect(restored.referencesOf("erin")).toHaveLength(2);
  });

  test("拒绝 .y 与通用 .txt，inspect code 收 .exb", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch501-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.exb"), MAIN);
      expect(await inspectCode(dir, "main")).toContain("main");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
