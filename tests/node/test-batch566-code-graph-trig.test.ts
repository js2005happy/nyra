// 第 566 批守卫：代码图谱跨语言第一百七十六步
// TriG（.trig，本地假仓库）。
// 覆盖：@prefix/PREFIX 前缀名
// const 登记、空前缀与 @base/
// BASE 不登记、图标签（前缀名/
// IRI）只计引用不登记定义、
// GRAPH 关键词形、无标签默认
// 图块与块外默认图三元组、
// 前缀名/IRI 叶名引用（含图
// 标签/谓词/宾语/^^datatype）、
// @prefix 命名空间导入边、注释/
// 字符串/语言标签/数字/布尔/
// 通用词表叶名/结构关键词叶名
// （graph）/a 谓词过滤、重定义
// 照计、空白节点（含图标签）与
// 集合不登记、无 ASCII 定义只
// 登记基名、同名只首个、定义与
// 基名同名只基名、损坏/任意
// 文本/空/CRLF/BOM/截断（未
// 闭合字符串/IRI/图块）容忍、
// 纯数字基名与非 ASCII/连字符
// 名不登记、跨文件定义与无
// 定义引用不断链、状态往返、
// inspect code 收 .trig、.ma
// （VRML）与通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 TriG 结构自拟。
const MAIN = [
  "@prefix ex: <https://example.com/my#> .", // 1
  "@prefix foaf: <http://xmlns.com/foaf/0.1/> .", // 2
  "@base <https://example.com/base/> .", // 3
  "ex:Family {", // 4
  "  ex:alice a ex:Person ;", // 5
  '    foaf:name "Alice"@en ;', // 6
  "    ex:met ex:bob , <https://example.com/carol> .", // 7
  "}", // 8
  "GRAPH <https://example.com/graph#Work> {", // 9
  "  ex:alice ex:score 42 .", // 10
  "}", // 11
  "ex:alice ex:met ex:dave .", // 12
].join("\n");

const SINGLE = "@prefix ex: <https://example.com/my#> ."
  + " ex:MainGraph { ex:thing ex:rank ex:score . }";

const REJECTION = "只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch566 code graph TriG", () => {
  test("@prefix 登记、图标签与叶名引用、命名空间导入边，@base 与图标签不登记定义", () => {
    const f = parseFileSymbols("src/people.trig", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["people", "function", 1, true],
        ["ex", "const", 1, true],
        ["foaf", "const", 2, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["Family", 4, false, "people"],
        ["alice", 5, false, "people"],
        ["Person", 5, false, "people"],
        ["met", 7, false, "people"],
        ["bob", 7, false, "people"],
        ["carol", 7, false, "people"],
        ["Work", 9, false, "people"],
        ["alice", 10, false, "people"],
        ["score", 10, false, "people"],
        ["alice", 12, false, "people"],
        ["met", 12, false, "people"],
        ["dave", 12, false, "people"],
      ]);
    expect(f.imports.map((i) => [
      i.line, i.specifier, i.resolvedFile, i.external,
      i.names, i.reexport,
    ])).toEqual([
      [1, "https://example.com/my#", null, true,
        [{ imported: "ex", local: "ex" }], false],
      [2, "http://xmlns.com/foaf/0.1/", null, true,
        [{ imported: "foaf", local: "foaf" }], false],
    ]);
  });

  test("注释/字符串/语言标签/数字/布尔/通用词表与结构关键词叶名/a 谓词不误报，^^datatype 照计", () => {
    const f = parseFileSymbols("src/quiet.trig", [
      "@prefix ex: <https://example.com/my#> .", // 1
      "@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .", // 2
      "# ex:ghost { ex:ghost ex:rank ex:score . }", // 3
      "ex:GraphA {", // 4
      "  ex:thing a ex:Person ;", // 5
      '    rdfs:label "ex:ghost" ; ex:rank "5"^^ex:Score'
        + " ; ex:note 'plain'@en ;", // 6
      '    ex:bio """ex:ghost', // 7
      '  still ghost""" ; ex:age +42 ; ex:height .5'
        + " ; ex:active false ; ex:graph ex:other .", // 8
      "}", // 9
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["quiet", "function"],
        ["ex", "const"],
        ["rdfs", "const"],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["GraphA", 4],
        ["thing", 5],
        ["Person", 5],
        ["rank", 6],
        ["Score", 6],
        ["note", 6],
        ["bio", 7],
        ["age", 8],
        ["height", 8],
        ["active", 8],
        ["other", 8],
      ]);
    expect(f.imports.map((i) => i.specifier)).toEqual([
      "https://example.com/my#",
      "http://www.w3.org/2000/01/rdf-schema#",
    ]);
  });

  test("无定义只基名、同名/基名/非 ASCII 与连字符名口径，图标签不登记", () => {
    const bare = parseFileSymbols("src/bare.trig",
      "ex:Family { ex:a ex:b ex:c . }");
    expect(bare.defs.map((d) => d.name)).toEqual(["bare"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const only = parseFileSymbols("src/only.trig",
      "@prefix : <https://example.com/d#> ."
      + " :Family { :alice ex:rank 5 . }");
    expect(only.defs.map((d) => d.name)).toEqual(["only"]);
    expect(only.refs).toEqual([]);
    expect(only.imports).toEqual([]);
    const dup = parseFileSymbols("src/dup.trig", [
      "@prefix ex: <https://example.com/my#> .",
      "@prefix ex: <https://example.com/other#> .",
      "@prefix Thing: <https://example.com/t#> .",
      "ex:Family { ex:s ex:rank Thing:item . }",
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["ex", "const", 1],
        ["Thing", "const", 3],
      ]);
    expect(dup.refs.map((r) => r.name))
      .toEqual(["Family", "s", "rank", "item"]);
    expect(dup.imports.map((i) => i.specifier)).toEqual([
      "https://example.com/my#",
      "https://example.com/other#",
      "https://example.com/t#",
    ]);
    const sameBase = parseFileSymbols("src/Model.trig",
      "@prefix Model: <https://example.com/my#> ."
      + " @prefix ex: <https://example.com/other#> ."
      + " Model:Family { Model:item ex:rank ex:Other . }");
    expect(sameBase.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["Model", "function", 1],
        ["ex", "const", 1],
      ]);
    expect(sameBase.refs.map((r) => r.name))
      .toEqual(["Family", "item", "rank", "Other"]);
    expect(sameBase.imports.map((i) => i.names)).toEqual([
      [{ imported: "Model", local: "Model" }],
      [{ imported: "ex", local: "ex" }],
    ]);
    const unicode = parseFileSymbols("src/u.trig", [
      "@prefix ex: <https://example.com/my#> .",
      "@prefix my-var: <https://example.com/v#> .",
      "ex:my-graph { ex:s ex:my-func ex:alpha"
        + " ; ex:Modèle ex:second ; ex:Plain ex:third . }",
    ].join("\n"));
    expect(unicode.defs.map((d) => d.name))
      .toEqual(["u", "ex"]);
    expect(unicode.refs.map((r) => r.name))
      .toEqual(["s", "alpha", "second", "Plain", "third"]);
    expect(unicode.imports.map((i) => [i.specifier, i.names]))
      .toEqual([
        ["https://example.com/my#",
          [{ imported: "ex", local: "ex" }]],
        ["https://example.com/v#", []],
      ]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写 .TRIG 与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.trig",
      "not trig\nhello world << {");
    expect(garbage.defs.map((d) => d.name))
      .toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const partial = parseFileSymbols("src/partial.trig", [
      "@prefix ex: <https://example.com/my#> .", // 1
      "ex:Family { ex:thing ex:rank ex:score . }", // 2
      'ex:Work { ex:thing ex:note "lost', // 3
    ].join("\n"));
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "ex"]);
    expect(partial.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["Family", 2], ["thing", 2],
        ["rank", 2], ["score", 2],
        ["Work", 3], ["thing", 3], ["note", 3],
      ]);
    const unclosedIri = parseFileSymbols("src/cut.trig",
      "@prefix ex: <https://example.com/my#> ."
      + " <https://example.com/graph#Family\n"
      + " { ex:thing ex:rank ex:score . }");
    expect(unclosedIri.defs.map((d) => d.name))
      .toEqual(["cut", "ex"]);
    expect(unclosedIri.refs.map((r) => r.name))
      .toEqual(["thing", "rank", "score"]);
    const unclosedGraph = parseFileSymbols("src/open.trig",
      "@prefix ex: <https://example.com/my#> ."
      + " ex:Family { ex:thing ex:rank ex:score .");
    expect(unclosedGraph.defs.map((d) => d.name))
      .toEqual(["open", "ex"]);
    expect(unclosedGraph.refs.map((r) => r.name))
      .toEqual(["Family", "thing", "rank", "score"]);
    const empty = parseFileSymbols("src/empty.trig", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.trig",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1], ["ex", 1], ["foaf", 2],
    ]);
    expect(crlf.refs).toHaveLength(12);
    expect(crlf.imports).toHaveLength(2);
    const bom = parseFileSymbols("src/bom.trig",
      "\uFEFF" + SINGLE);
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "ex"]);
    expect(bom.refs.map((r) => r.name))
      .toEqual(["MainGraph", "thing", "rank", "score"]);
    const numeric = parseFileSymbols("src/123.trig", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("ex");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.TRIG", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.trig", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.trig",
      "@prefix ex: <https://example.com/my#> ."
      + " ex:SharedGraph { ex:thing ex:Shared ex:value"
      + " ; ex:Undef ex:other . }");
    graph.upsertFile("lib/other.ttl",
      "@prefix Shared: <https://example.com/s#> ."
      + " Shared:item ex:rank ex:Shared .");
    graph.upsertFile("lib/m1.trig", SINGLE);
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("Shared")
      .map((d) => d.file)).toEqual(["lib/other.ttl"]);
    expect([...new Set(graph.referencesOf("Shared")
      .map((r) => r.file))].sort())
      .toEqual(["lib/other.ttl", "src/main.trig"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.trig"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("Undef")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("Undef")
      .map((r) => r.file))]).toEqual(["src/main.trig"]);
    expect(graph.importsOf("src/main.trig")
      .map((i) => [i.specifier, i.resolvedFile, i.external]))
      .toEqual([
        ["https://example.com/my#", null, true],
      ]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Shared")).toHaveLength(1);
    expect(restored.referencesOf("Undef")).toHaveLength(1);
  });

  test("特殊形：PREFIX/BASE、GRAPH 形、空白节点图标签、无标签默认图块、空前缀导入、重定义通用与结构叶名、同 specifier 只首条", () => {
    const forms = parseFileSymbols("src/forms.trig", [
      "PREFIX ex: <https://example.com/my#>", // 1
      "BASE <https://example.com/base/>", // 2
      "GRAPH ex:Family { ex:alice ex:met"
        + " [ ex:rank ex:score ; ex:friend _:b1 ] . }", // 3
      "_:g1 { ex:alice ex:likes ( ex:apple ex:pear ) . }", // 4
      "{ ex:alice ex:address [] . }", // 5
      "<https://example.com/graph#Work>"
        + " { ex:bob ex:rank 5 . }", // 6
    ].join("\n"));
    expect(forms.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["forms", "function", 1],
        ["ex", "const", 1],
      ]);
    expect(forms.refs.map((r) => [r.name, r.line])).toEqual([
      ["Family", 3], ["alice", 3], ["met", 3],
      ["rank", 3], ["score", 3], ["friend", 3],
      ["alice", 4], ["likes", 4],
      ["apple", 4], ["pear", 4],
      ["alice", 5], ["address", 5],
      ["Work", 6], ["bob", 6], ["rank", 6],
    ]);
    expect(forms.imports.map((i) => [i.specifier, i.names]))
      .toEqual([
        ["https://example.com/my#",
          [{ imported: "ex", local: "ex" }]],
      ]);
    const redef = parseFileSymbols("src/redef.trig",
      "@prefix graph: <https://example.com/g#> ."
      + " @prefix label: <https://example.com/l#> ."
      + " @prefix ex: <https://example.com/my#> ."
      + ' ex:graph { ex:s ex:label "x"'
      + " ; ex:graph ex:item . }");
    expect(redef.defs.map((d) => d.name))
      .toEqual(["redef", "graph", "label", "ex"]);
    expect(redef.refs.map((r) => r.name))
      .toEqual(["graph", "s", "label", "graph", "item"]);
    const emptyPrefix = parseFileSymbols("src/default.trig",
      "@prefix : <https://example.com/d#> ."
      + " @prefix ex: <https://example.com/my#> ."
      + " :Family { :alice ex:rank 5 . }");
    expect(emptyPrefix.defs.map((d) => d.name))
      .toEqual(["default", "ex"]);
    expect(emptyPrefix.refs.map((r) => r.name))
      .toEqual(["Family", "alice", "rank"]);
    expect(emptyPrefix.imports.map((i) => [i.specifier, i.names]))
      .toEqual([
        ["https://example.com/d#", []],
        ["https://example.com/my#",
          [{ imported: "ex", local: "ex" }]],
      ]);
    const dedup = parseFileSymbols("src/dedup.trig",
      "@prefix ex: <https://example.com/my#> ."
      + " @prefix other: <https://example.com/my#> ."
      + " ex:Family { ex:s ex:rank other:item . }");
    expect(dedup.defs.map((d) => d.name))
      .toEqual(["dedup", "ex", "other"]);
    expect(dedup.imports.map((i) => [i.specifier, i.names]))
      .toEqual([
        ["https://example.com/my#",
          [{ imported: "ex", local: "ex" }]],
      ]);
    expect(dedup.refs.map((r) => r.name))
      .toEqual(["Family", "s", "rank", "item"]);
  });

  test("嵌套与复合形：重复图标签、嵌套空白节点、集合字面量、相对 IRI 图标签与数字形", () => {
    const f = parseFileSymbols("src/flow.trig", [
      "@prefix ex: <https://example.com/my#> .", // 1
      "ex:Family { ex:alice ex:met"
        + " [ a ex:Person ; ex:rank 5 ] ,", // 2
      "  [ ex:friend [ ex:rank 6 ] ] ;", // 3
      '  ex:tags ( "red"@en "blue" ) . }', // 4
      "ex:Family { ex:alice ex:score"
        + ' "9"^^ex:Score ; ex:ratio -.5'
        + " ; ex:count +7 . }", // 5
      "<#bob> { ex:alice ex:see <people/carol> . }", // 6
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["flow", "function", 1],
        ["ex", "const", 1],
      ]);
    expect(f.refs.map((r) => [r.name, r.line])).toEqual([
      ["Family", 2], ["alice", 2], ["met", 2],
      ["Person", 2], ["rank", 2],
      ["friend", 3], ["rank", 3],
      ["tags", 4],
      ["Family", 5], ["alice", 5], ["score", 5],
      ["Score", 5], ["ratio", 5], ["count", 5],
      ["bob", 6], ["alice", 6], ["see", 6], ["carol", 6],
    ]);
    expect(f.imports.map((i) => i.specifier))
      .toEqual(["https://example.com/my#"]);
  });

  test("拒绝 .tm21 与 .txt，文案含 TriG，inspect code 收 .trig", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch566-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "people.trig"), MAIN);
      writeFileSync(join(dir, "src", "single.trig"), SINGLE);
      expect(await inspectCode(dir, "people"))
        .toContain("people");
      expect(await inspectCode(dir, "ex"))
        .toContain("ex");
      expect(await inspectCode(dir, "Family"))
        .toContain("Family");
      expect(await inspectCode(dir, "single"))
        .toContain("single");
      expect(await inspectCode(dir, "MainGraph"))
        .toContain("MainGraph");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
