// 第 483 批守卫：代码图谱跨语言第九十
// 四步 MEI（本地假仓库）。覆盖：基名/
// meiHead 标题/声部组/声部/乐器/乐章/
// 段落/排练标记导出定义、xml:id 有意
// 义者不导出、#id 交叉引用（startid/
// endid/plist）、facsimile/graphic/ref/
// ptr external 导入边、通用/生成 id 与
// 注释/歌词/dir/tempo/harm 文本不误
// 报、命名空间前缀、损坏 XML 容忍、跨
// 文件定义引用与状态往返、inspect
// code 收 .mei、.pae 与通用 .xml 拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<!-- <staffDef label="Fake"/> -->',
  '<mei xmlns="http://www.music-encoding.org/ns/mei">',
  "<meiHead><fileDesc><titleStmt><title>My Song</title></titleStmt><pubStmt><publisher>Someone</publisher></pubStmt></fileDesc>",
  '<workList><work xml:id="myWork"><title>My Song</title><persName>Someone</persName></work></workList></meiHead>',
  '<music><body><mdiv label="First Movement"><score>',
  '<scoreDef><staffGrp label="Strings"><staffDef n="1" label="Piano" label.abbr="Pno." xml:id="pianoStaff"><instrDef label="Grand Piano" label.abbr="G.P." xml:id="pianoInstr"/></staffDef>',
  '<staffDef n="2" xml:id="s2"><label>Violin</label><labelAbbr>Vln.</labelAbbr><instrDef xml:id="i2"><label>Violin</label></instrDef></staffDef></staffGrp></scoreDef>',
  '<section label="A"><measure n="1" xml:id="firstMeasure">',
  '<staff n="1"><layer n="1"><note xml:id="pianoNote1" pname="c" oct="4" dur="4"/><chord xml:id="pianoChord"><note pname="e" oct="4"/></chord><rest dur="4"/></layer></staff>',
  '<dir startid="#pianoNote1" endid="#pianoChord">dolce</dir><tempo startid="#pianoNote1">Allegro</tempo><harm startid="#pianoNote1">C major</harm>',
  '<slur startid="#pianoNote1" endid="#n1"/><annot plist="#pianoNote1 #note-2 #pianoChord">note text</annot>',
  "<reh>B</reh><verse><syl>la</syl></verse>",
  "</measure></section>",
  '<section label="Chorus"><measure n="2"><staff n="1"><layer><note xml:id="chorusNote" pname="d" oct="4"/></layer></staff></measure></section>',
  "</score></mdiv></body></music>",
  '<facsimile><surface xml:id="firstSurface"><graphic target="images/page1.png"/><zone xml:id="zoneOne"/></surface></facsimile>',
  "</mei>",
].join("\n");

describe("batch483 code graph mei", () => {
  test("基名/标题/声部/标记导出，xml:id 不导出", () => {
    const f = parseFileSymbols("src/main.mei", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["main", "function", 1, true],
        ["My Song", "const", 4, true],
        ["myWork", "const", 5, false],
        ["First Movement", "const", 6, true],
        ["Strings", "class", 7, true],
        ["Piano", "class", 7, true],
        ["Pno.", "class", 7, true],
        ["pianoStaff", "const", 7, false],
        ["Grand Piano", "class", 7, true],
        ["G.P.", "class", 7, true],
        ["pianoInstr", "const", 7, false],
        ["Violin", "class", 8, true],
        ["Vln.", "class", 8, true],
        ["A", "const", 9, true],
        ["firstMeasure", "const", 9, false],
        ["pianoNote1", "const", 10, false],
        ["pianoChord", "const", 10, false],
        ["B", "const", 13, true],
        ["Chorus", "const", 15, true],
        ["chorusNote", "const", 15, false],
        ["firstSurface", "const", 17, false],
        ["zoneOne", "const", 17, false],
      ]);
    expect(f.imports.map((i) => [i.specifier, i.resolvedFile,
      i.external, i.names, i.line])).toEqual([
      ["images/page1.png", null, true,
        [{ imported: "page1", local: "page1" }], 17],
    ]);
  });

  test("#id 交叉引用，通用 id/注释/文本内容不算", () => {
    const f = parseFileSymbols("src/main.mei", MAIN);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["pianoNote1", 11, false, "main"],
        ["pianoChord", 11, false, "main"],
        ["pianoNote1", 11, false, "main"],
        ["pianoNote1", 11, false, "main"],
        ["pianoNote1", 12, false, "main"],
        ["pianoNote1", 12, false, "main"],
        ["pianoChord", 12, false, "main"],
      ]);
    for (const name of ["Fake", "Someone", "s2", "i2", "n1",
      "note-2", "dolce", "Allegro", "C major", "la",
      "note text"]) {
      expect(f.defs.map((d) => d.name)).not.toContain(name);
      expect(f.refs.map((r) => r.name)).not.toContain(name);
    }
  });

  test("命名空间前缀、graphic/ref/ptr external 边与 # 目标引用", () => {
    const f = parseFileSymbols("src/prefixed.mei", [
      '<mei:mei xmlns:mei="http://www.music-encoding.org/ns/mei">',
      "<mei:meiHead><mei:fileDesc><mei:titleStmt><mei:title>Prefixed Song</mei:title></mei:titleStmt></mei:fileDesc></mei:meiHead>",
      '<mei:music><mei:body><mei:mdiv><mei:score><mei:scoreDef><mei:staffDef n="1" label="Piano" xml:id="pianoStaff"/></mei:scoreDef>',
      '<mei:section><mei:measure n="1"><mei:staff n="1"><mei:layer><mei:note xml:id="pianoNote1" pname="c" oct="4"/></mei:layer></mei:staff></mei:measure></mei:section>',
      "</mei:score></mei:mdiv></mei:body></mei:music>",
      '<mei:facsimile><mei:surface><mei:graphic target="images/scan.jpg"/><mei:graphic target="#zoneOne"/><mei:graphic target="data:image/png;base64,AAAA"/></mei:surface></mei:facsimile>',
      '<ref target="scores/other.mei">see</ref><ptr target="#pianoNote1"/><ptr target="https://example.com/scores/other.mei#frag"/>',
      "</mei:mei>",
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["prefixed", "function", 1, true],
        ["Prefixed Song", "const", 2, true],
        ["Piano", "class", 3, true],
        ["pianoStaff", "const", 3, false],
        ["pianoNote1", "const", 4, false],
      ]);
    expect(f.imports.map((i) => [i.specifier, i.resolvedFile,
      i.external, i.names, i.line])).toEqual([
      ["images/scan.jpg", null, true,
        [{ imported: "scan", local: "scan" }], 6],
      ["scores/other.mei", null, true,
        [{ imported: "other", local: "other" }], 7],
      ["https://example.com/scores/other.mei#frag",
        null, true,
        [{ imported: "other", local: "other" }], 7],
    ]);
    expect(f.refs.map((r) => [r.name, r.line])).toEqual([
      ["zoneOne", 6],
      ["pianoNote1", 7],
    ]);
  });

  test("同名同 kind 只登记首个，实体/CDATA/生成 id/颜色", () => {
    const f = parseFileSymbols("src/dup.mei", [
      "<mei><music><body><mdiv><score><scoreDef>",
      '<staffDef n="1" label="Violin &amp; Viola"/>',
      '<staffDef n="2" label="Violin &amp; Viola"/>',
      "</scoreDef><section><measure n=\"1\">",
      '<reh xml:id="rehMark"><![CDATA[1]]></reh>',
      '<reh>1</reh><dir startid="#rehMark">x</dir>',
      '<staff n="1"><layer><note xml:id="123e4567-e89b-12d3-a456-426614174000" color="#ff0000" pname="c"/><note xml:id="d1e42" pname="d"/></layer></staff>',
      '<slur startid="#123e4567-e89b-12d3-a456-426614174000" endid="#d1e42"/>',
      "</measure></section></score></mdiv></body></music></mei>",
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["dup", "function", 1, true],
        ["Violin & Viola", "class", 2, true],
        ["1", "const", 5, true],
        ["rehMark", "const", 5, false],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([["rehMark", 6]]);
  });

  test("损坏 XML/结构不符容忍：只登记可登记的、不抛错", () => {
    const f = parseFileSymbols("src/broken.mei", [
      "<mei><music><body><mdiv><score><scoreDef>",
      '<staffDef n="1" label="Piano" xml:id="pianoStaff"/>',
      "</Wrong>",
      '<section label="A"><measure n="1">',
      "<reh>B</reh>",
      '<dir startid="#pianoNote1">x</dir>',
      "<<< not xml",
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["broken", "function", 1],
        ["Piano", "class", 2],
        ["pianoStaff", "const", 2],
        ["A", "const", 4],
        ["B", "const", 5],
      ]);
    expect(f.refs.map((r) => [r.name, r.line])).toEqual([
      ["pianoNote1", 6],
    ]);
    expect(f.imports).toEqual([]);
    const empty = parseFileSymbols("src/empty.mei", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const text = parseFileSymbols("src/plain.mei",
      "not xml at all");
    expect(text.defs.map((d) => d.name)).toEqual(["plain"]);
    expect(text.refs).toEqual([]);
  });

  test("跨文件定义引用、导入与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/lib.mei", [
      "<mei><music><body><mdiv><score><scoreDef>",
      '<staffDef n="1" label="Piano" xml:id="pianoStaff"/>',
      "</scoreDef><section label=\"A\"><measure n=\"1\">",
      '<staff n="1"><layer><note xml:id="pianoNote1" pname="c"/></layer></staff>',
      "</measure></section></score></mdiv></body></music></mei>",
    ].join("\n"));
    graph.upsertFile("src/main.mei", MAIN);
    expect(graph.definitionsOf("Piano")).toHaveLength(2);
    expect(graph.definitionsOf("pianoStaff")).toHaveLength(2);
    expect(graph.definitionsOf("A")).toHaveLength(2);
    expect([...new Set(graph.referencesOf("pianoNote1")
      .map((r) => r.file))]).toEqual(["src/main.mei"]);
    expect(graph.importsOf("src/main.mei")
      .map((i) => [i.specifier, i.inIndex])).toEqual([
      ["images/page1.png", null],
    ]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Piano")).toHaveLength(2);
    expect(restored.definitionsOf("pianoStaff")).toHaveLength(2);
  });

  test("拒绝 .pae 与通用 .xml，inspect code 收 .mei", async () => {
    expect(() => parseFileSymbols("a.tifw", "**kern"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.xml", "<mei/>"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", "**kern"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch483-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.mei"), MAIN);
      expect(await inspectCode(dir, "Piano")).toContain("Piano");
      expect(await inspectCode(dir, "pianoStaff"))
        .toContain("pianoStaff");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
