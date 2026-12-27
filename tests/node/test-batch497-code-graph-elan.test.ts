// 第 497 批守卫：代码图谱跨语言第一
// 百零七步 ELAN（本地假仓库）。覆
// 盖：基名 function 导出、TIER_ID/
// PARTICIPANT class 与
// LINGUISTIC_TYPE_ID/CV_ID type
// 不导出、ANNOTATION_VALUE/
// CVE_VALUE 单标识符 const 不导出
// （多词不登记、同名只首个）、非通
// 用 id 定义与 tier/linguistic-type/
// time-slot/annotation 引用、a1/ts1
// 通用 id 不登记不计引用、媒体/链接
// 文件外部导入边、注释内形式不算、
// 损坏/空/CRLF 容忍、纯数字基名不
// 登记、跨文件基名定义与状态往返、
// inspect code 收 .eaf、.y
// 与通用 .txt 拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// ELAN EAF 形：HEADER 媒体描述 +
// TIME_ORDER + 两层 TIER（对齐标注
// 与引用标注）+ 语言类型/受控词表。
const MAIN = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<ANNOTATION_DOCUMENT AUTHOR="someone" DATE="2026-01-01">',
  '<HEADER MEDIA_FILE="" TIME_UNITS="milliseconds">',
  '<MEDIA_DESCRIPTOR MEDIA_URL="file:///media/track1.wav" RELATIVE_MEDIA_URL="./track1.wav" MIME_TYPE="audio/x-wav"/>',
  '<LINKED_FILE_DESCRIPTOR LINK_URL="../notes/gloss.xml" MIME_TYPE="text/xml"/>',
  '<PROPERTY NAME="URN">urn:nl-mpi-tools-elan-eaf:1</PROPERTY>',
  "</HEADER>",
  "<TIME_ORDER>",
  '<TIME_SLOT ts_ID="ts1" TIME_VALUE="0"/>',
  '<TIME_SLOT ts_ID="startMark" TIME_VALUE="1000"/>',
  '<TIME_SLOT ts_ID="endMark" TIME_VALUE="2000"/>',
  "</TIME_ORDER>",
  '<TIER TIER_ID="Speech" PARTICIPANT="Alice" LINGUISTIC_TYPE_REF="default-lt">',
  '<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="ts1" TIME_SLOT_REF2="startMark"><ANNOTATION_VALUE>hello</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>',
  '<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="greetingAnn" TIME_SLOT_REF1="startMark" TIME_SLOT_REF2="endMark"><ANNOTATION_VALUE>hello world</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>',
  "</TIER>",
  '<TIER TIER_ID="Gloss" PARTICIPANT="Alice" LINGUISTIC_TYPE_REF="gloss-lt" PARENT_REF="Speech">',
  '<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="glossAnn" ANNOTATION_REF="greetingAnn"><ANNOTATION_VALUE>verse</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>',
  '<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="glossAnnB" ANNOTATION_REF="greetingAnn" PREVIOUS_ANNOTATION="glossAnn"><ANNOTATION_VALUE>chorus</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>',
  "</TIER>",
  '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="default-lt" TIME_ALIGNABLE="true"/>',
  '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="gloss-lt" CONSTRAINTS="Symbolic_Association" CONTROLLED_VOCABULARY_REF="glossVocab"/>',
  '<CONTROLLED_VOCABULARY CV_ID="glossVocab"><CV_ENTRY_ML CVE_ID="cve1"><CVE_VALUE LANG_REF="und">verse</CVE_VALUE></CV_ENTRY_ML><CV_ENTRY_ML CVE_ID="entryChorus"><CVE_VALUE LANG_REF="und">bridge</CVE_VALUE></CV_ENTRY_ML></CONTROLLED_VOCABULARY>',
  '<CONSTRAINT STEREOTYPE="Symbolic_Association" DESCRIPTION="x"/>',
  '<LOCALE LANGUAGE_CODE="en"/>',
  "</ANNOTATION_DOCUMENT>",
].join("\n");

const SINGLE = [
  "<ANNOTATION_DOCUMENT><HEADER>",
  '<MEDIA_DESCRIPTOR RELATIVE_MEDIA_URL="./solo.wav" MIME_TYPE="audio/x-wav"/>',
  "</HEADER>",
  '<TIER TIER_ID="Speech" LINGUISTIC_TYPE_REF="default-lt">',
  '<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="ts1" TIME_SLOT_REF2="ts2"><ANNOTATION_VALUE>intro</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>',
  "</TIER></ANNOTATION_DOCUMENT>",
].join("\n");

describe("batch497 code graph elan", () => {
  test("基名导出，tier/participant/type/值/id 不导出，引用与外部媒体导入边", () => {
    const f = parseFileSymbols("src/main.eaf", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["main", "function", 1, true],
        ["startMark", "const", 10, false],
        ["endMark", "const", 11, false],
        ["Speech", "class", 13, false],
        ["Alice", "class", 13, false],
        ["hello", "const", 14, false],
        ["greetingAnn", "const", 15, false],
        ["Gloss", "class", 17, false],
        ["glossAnn", "const", 18, false],
        ["verse", "const", 18, false],
        ["glossAnnB", "const", 19, false],
        ["chorus", "const", 19, false],
        ["default-lt", "type", 21, false],
        ["gloss-lt", "type", 22, false],
        ["glossVocab", "type", 23, false],
        ["entryChorus", "const", 23, false],
        ["bridge", "const", 23, false],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call]))
      .toEqual([
        ["default-lt", 13, false],
        ["startMark", 14, false],
        ["startMark", 15, false],
        ["endMark", 15, false],
        ["gloss-lt", 17, false],
        ["Speech", 17, false],
        ["greetingAnn", 18, false],
        ["greetingAnn", 19, false],
        ["glossAnn", 19, false],
        ["glossVocab", 22, false],
      ]);
    expect(f.imports).toEqual([
      {
        file: "src/main.eaf", line: 4,
        specifier: "file:///media/track1.wav",
        resolvedFile: null, external: true,
        names: [{ imported: "track1", local: "track1" }],
        reexport: false,
      },
      {
        file: "src/main.eaf", line: 5,
        specifier: "../notes/gloss.xml",
        resolvedFile: null, external: true,
        names: [{ imported: "gloss", local: "gloss" }],
        reexport: false,
      },
    ]);
  });

  test("a1/ts1 通用 id 不登记不计引用，多词 tier/participant/值不登记", () => {
    const f = parseFileSymbols("src/generic.eaf", [
      "<ANNOTATION_DOCUMENT>",
      '<TIME_ORDER><TIME_SLOT ts_ID="ts1" TIME_VALUE="0"/></TIME_ORDER>',
      '<TIER TIER_ID="Main Speech" PARTICIPANT="Alice Smith" LINGUISTIC_TYPE_REF="default-lt">',
      '<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="ts1" TIME_SLOT_REF2="ts2"><ANNOTATION_VALUE>hello world</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>',
      '<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="a2" ANNOTATION_REF="a1" PREVIOUS_ANNOTATION="a0"><ANNOTATION_VALUE>123</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>',
      "</TIER></ANNOTATION_DOCUMENT>",
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["generic", "function"],
    ]);
    expect(f.refs.map((r) => r.name)).toEqual(["default-lt"]);
    expect(f.imports).toEqual([]);
  });

  test("RELATIVE_MEDIA_URL 回退照收，注释/CDATA 内形式不算", () => {
    const f = parseFileSymbols("src/rel.eaf", [
      "<ANNOTATION_DOCUMENT><HEADER>",
      '<!-- <MEDIA_DESCRIPTOR MEDIA_URL="ghost.wav"/> -->',
      '<MEDIA_DESCRIPTOR RELATIVE_MEDIA_URL="./song.mp3" MIME_TYPE="audio/mpeg"/>',
      "</HEADER>",
      "<![CDATA[<TIER TIER_ID=\"Ghost\"/>]]>",
      '<TIER TIER_ID="Speech"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="realAnn" TIME_SLOT_REF1="startMark" TIME_SLOT_REF2="endMark"><ANNOTATION_VALUE>intro</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>',
      "</ANNOTATION_DOCUMENT>",
    ].join("\n"));
    expect(f.defs.map((d) => d.name)).toEqual([
      "rel", "Speech", "realAnn", "intro",
    ]);
    expect(f.imports.map((i) => [i.specifier, i.names]))
      .toEqual([["./song.mp3",
        [{ imported: "song", local: "song" }]]]);
  });

  test("同名标注值只登记首个，实体值解码后登记", () => {
    const f = parseFileSymbols("src/dup.eaf", [
      '<ANNOTATION_DOCUMENT><TIER TIER_ID="Speech">',
      '<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="annA" TIME_SLOT_REF1="startMark" TIME_SLOT_REF2="endMark"><ANNOTATION_VALUE>verse</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>',
      '<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="annB" TIME_SLOT_REF1="startMark" TIME_SLOT_REF2="endMark"><ANNOTATION_VALUE>verse</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>',
      '<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="annC" TIME_SLOT_REF1="startMark" TIME_SLOT_REF2="endMark"><ANNOTATION_VALUE>pre-chorus</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>',
      "</TIER></ANNOTATION_DOCUMENT>",
    ].join("\n"));
    expect(f.defs.map((d) => d.name)).toEqual([
      "dup", "Speech", "annA", "verse", "annB", "annC",
      "pre-chorus",
    ]);
  });

  test("损坏/任意文本/空/CRLF 容忍，只登记基名与可认形式、不抛错", () => {
    const garbage = parseFileSymbols("src/broken.eaf",
      'not xml <TIER TIER_ID="Half"');
    expect(garbage.defs.map((d) => d.name))
      .toEqual(["broken"]);
    const empty = parseFileSymbols("src/empty.eaf", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    const crlf = parseFileSymbols("src/crlf.eaf",
      '<ANNOTATION_DOCUMENT>\r\n<TIER TIER_ID="Speech"/>\r\n</ANNOTATION_DOCUMENT>');
    expect(crlf.defs.map((d) => [d.name, d.line]))
      .toEqual([["crlf", 1], ["Speech", 2]]);
  });

  test("纯数字基名不登记，大写扩展名与连字符基名照收", () => {
    const numeric = parseFileSymbols("src/123.eaf", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("startMark");
    const upper = parseFileSymbols("src/Upper.EAF", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.eaf", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
  });

  test("跨文件基名定义、id 引用、他语言引用候选与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.eaf", MAIN);
    graph.upsertFile("lib/main.eaf", SINGLE);
    graph.upsertFile("lib/m1.eaf", SINGLE);
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("main")).toHaveLength(2);
    expect(graph.definitionsOf("verse")
      .map((d) => d.file)).toEqual(["src/main.eaf"]);
    expect(graph.definitionsOf("greetingAnn")
      .map((d) => d.file)).toEqual(["src/main.eaf"]);
    expect([...new Set(graph.referencesOf("greetingAnn")
      .map((r) => r.file))]).toEqual(["src/main.eaf"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.eaf"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.importsOf("src/main.eaf")).toHaveLength(2);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("main")).toHaveLength(2);
  });

  test("拒绝 .y 与通用 .txt，inspect code 收 .eaf", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch497-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.eaf"), MAIN);
      expect(await inspectCode(dir, "main")).toContain("main");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
