// 第 568 批守卫：代码图谱跨语言第一百七十八步
// OWL Manchester syntax
// （.omn，本地假仓库）。
// 覆盖：Prefix:/Ontology:/
// Import:、Class:/Datatype:/
// ObjectProperty:/
// DataProperty:/
// AnnotationProperty:/
// Individual: 帧与 kind、
// Annotations:/SubClassOf:/
// EquivalentTo:/DisjointWith:/
// HasKey:/Domain:/Range:/
// Characteristics:/
// InverseOf:/SubPropertyChain:/
// Types:/Facts:/SameAs:/
// DifferentFrom: 引用、类
// 表达式 and/or/not/some/
// only/value/Self/min/max/
// exactly、{个体}、字面量
// ^^datatype 与 @lang、
// Prefix 命名空间与 Import
// 导入边、注释/字符串/内置
// 词表过滤、重定义照计、
// 无 ASCII 定义只基名、
// 同名只首个、跨 kind 并存、
// 定义与基名同名只基名、
// 损坏/任意文本/空/CRLF/
// BOM/截断容忍、纯数字
// 基名与非 ASCII/连字符名
// 不登记、跨文件定义与无
// 定义引用不断链、状态
// 往返、inspect code 收
// .omn、.step（STEP）与
// 通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 OWL Manchester 结构自拟。
const MAIN = [
  "Prefix: : <https://example.com/people#>", // 1
  "Prefix: ex: <https://example.com/my#>", // 2
  "Ontology: <https://example.com/people>"
    + " <https://example.com/people-v1>", // 3
  "  Import: <https://example.com/other>", // 4
  '  Annotations: rdfs:label "People"@en, ex:note ex:Thing', // 5
  "Class: Person", // 6
  '  Annotations: rdfs:label "Person"', // 7
  "  SubClassOf: Agent, hasParent some Person,"
    + " hasAge exactly 1", // 8
  "  EquivalentTo: Human and (hasParent only Person)", // 9
  "  DisjointWith: ex:Rock", // 10
  "  HasKey: hasSSN", // 11
  "ObjectProperty: hasParent", // 12
  "  Domain: Person", // 13
  "  Range: Person", // 14
  "  Characteristics: Functional, Transitive", // 15
  "  InverseOf: hasChild", // 16
  "  SubPropertyChain: hasParent o hasParent", // 17
  "DataProperty: hasAge", // 18
  "  Domain: Person", // 19
  "  Range: integer", // 20
  "AnnotationProperty: note", // 21
  "  Domain: Person", // 22
  "Datatype: Score", // 23
  "  EquivalentTo: integer[>= 0]", // 24
  "Individual: alice", // 25
  "  Types: Person", // 26
  '  Facts: hasParent bob, hasAge 33, ex:note "x"^^ex:Score', // 27
  "  SameAs: alicia", // 28
  "  DifferentFrom: bob", // 29
  "# Class: Ghost", // 30
].join("\n");

const SINGLE = "Ontology: <https://example.com/single>"
  + "\nClass: MainClass";

const REJECTION = "只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch568 code graph OWL Manchester syntax", () => {
  test("帧登记、类表达式/属性/个体引用、Prefix 与 Import 导入边", () => {
    const f = parseFileSymbols("src/people.omn", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["people", "function", 1, true],
        ["Person", "class", 6, true],
        ["hasParent", "const", 12, true],
        ["hasAge", "const", 18, true],
        ["note", "const", 21, true],
        ["Score", "type", 23, true],
        ["alice", "const", 25, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["note", 5, false, "people"],
        ["Agent", 8, false, "people"],
        ["hasParent", 8, false, "people"],
        ["Person", 8, false, "people"],
        ["hasAge", 8, false, "people"],
        ["Human", 9, false, "people"],
        ["hasParent", 9, false, "people"],
        ["Person", 9, false, "people"],
        ["Rock", 10, false, "people"],
        ["hasSSN", 11, false, "people"],
        ["Person", 13, false, "people"],
        ["Person", 14, false, "people"],
        ["hasChild", 16, false, "people"],
        ["hasParent", 17, false, "people"],
        ["hasParent", 17, false, "people"],
        ["Person", 19, false, "people"],
        ["Person", 22, false, "people"],
        ["Person", 26, false, "people"],
        ["hasParent", 27, false, "people"],
        ["bob", 27, false, "people"],
        ["hasAge", 27, false, "people"],
        ["note", 27, false, "people"],
        ["Score", 27, false, "people"],
        ["alicia", 28, false, "people"],
        ["bob", 29, false, "people"],
      ]);
    expect(f.imports.map((i) => [
      i.line, i.specifier, i.resolvedFile, i.external,
      i.names, i.reexport,
    ])).toEqual([
      [1, "https://example.com/people#", null, true,
        [], false],
      [2, "https://example.com/my#", null, true,
        [{ imported: "ex", local: "ex" }], false],
      [4, "https://example.com/other", null, true,
        [{ imported: "people", local: "people" }], false],
    ]);
  });

  test("注释/字符串/语言标签/内置词表不误报，限制/一元集/inverse/Self 与 misc 帧照计引用", () => {
    const f = parseFileSymbols("src/quiet.omn", [
      "Prefix: ex: <https://example.com/my#>", // 1
      "Ontology: <https://example.com/quiet>", // 2
      "# Class: Ghost", // 3
      "Class: Person", // 4
      '  Annotations: rdfs:label "Ghost Person"@en,'
        + ' rdfs:comment "hasParent"', // 5
      "  SubClassOf: owl:Thing that hasParent some Person,"
        + " not hates Self,"
        + " hasAge min 1 integer,"
        + " hasAge max 2,"
        + " likes value alice,"
        + " memberOf only {alice, bob},"
        + " inverse hasChild some Person", // 6
      "  EquivalentTo: Person or Human", // 7
      "ObjectProperty: hasParent", // 8
      "  Characteristics: Functional, Reflexive", // 9
      "DataProperty: hasAge", // 10
      "  Range: string[minLength 1] or not ex:Score", // 11
      "DisjointClasses: Person, Rock, Mineral", // 12
      "SameIndividual: alice, alicia", // 13
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["quiet", "function"],
        ["Person", "class"],
        ["hasParent", "const"],
        ["hasAge", "const"],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["hasParent", 6],
        ["Person", 6],
        ["hates", 6],
        ["hasAge", 6],
        ["hasAge", 6],
        ["likes", 6],
        ["alice", 6],
        ["memberOf", 6],
        ["alice", 6],
        ["bob", 6],
        ["hasChild", 6],
        ["Person", 6],
        ["Person", 7],
        ["Human", 7],
        ["Score", 11],
        ["Person", 12],
        ["Rock", 12],
        ["Mineral", 12],
        ["alice", 13],
        ["alicia", 13],
      ]);
    expect(f.imports.map((i) => i.specifier))
      .toEqual(["https://example.com/my#"]);
  });

  test("无 ASCII 定义只基名、同名/跨 kind/基名/非 ASCII 与连字符口径", () => {
    const bare = parseFileSymbols("src/bare.omn", [
      "Prefix: ex: <https://example.com/my#>",
      "Ontology:",
      "  Import: <https://example.com/other>",
      "  Annotations: ex:note ex:Thing",
    ].join("\n"));
    expect(bare.defs.map((d) => d.name)).toEqual(["bare"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const dup = parseFileSymbols("src/dup.omn", [
      "Ontology: <https://example.com/dup>", // 1
      "Class: Person", // 2
      "Class: Person", // 3
      "ObjectProperty: Person", // 4
      "Class: dup", // 5
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["Person", "class", 2],
        ["Person", "const", 4],
      ]);
    const unicode = parseFileSymbols("src/u.omn", [
      "Ontology: <https://example.com/u>", // 1
      "Class: Modèle", // 2
      "Class: my-class", // 3
      "ObjectProperty: has-parent", // 4
      "Class: Plain", // 5
      "  SubClassOf: my-class, Modèle, Second", // 6
      "Class: Second", // 7
    ].join("\n"));
    expect(unicode.defs.map((d) => d.name))
      .toEqual(["u", "Plain", "Second"]);
    expect(unicode.refs.map((r) => r.name))
      .toEqual(["Second"]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写 .OMN 与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.omn",
      "not owl\nhello world << {");
    expect(garbage.defs.map((d) => d.name))
      .toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const partial = parseFileSymbols("src/partial.omn", [
      "Ontology: <https://example.com/partial>", // 1
      "Class: Person", // 2
      "  SubClassOf: Agent", // 3
      '  Annotations: rdfs:label "Lost', // 4
    ].join("\n"));
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "Person"]);
    expect(partial.refs.map((r) => [r.name, r.line]))
      .toEqual([["Agent", 3]]);
    const empty = parseFileSymbols("src/empty.omn", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.omn",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1], ["people", 3], ["Person", 6],
      ["hasParent", 12], ["hasAge", 18], ["note", 21],
      ["Score", 23], ["alice", 25],
    ]);
    expect(crlf.refs).toHaveLength(25);
    expect(crlf.imports).toHaveLength(3);
    const bom = parseFileSymbols("src/bom.omn",
      "\uFEFF" + SINGLE);
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "single", "MainClass"]);
    expect(bom.refs).toEqual([]);
    const numeric = parseFileSymbols("src/123.omn", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("people");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.OMN", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.omn", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.omn", [
      "Prefix: ex: <https://example.com/my#>",
      "Ontology: <https://example.com/main>",
      "  Import: <https://example.com/other>",
      "Class: Person",
      "  SubClassOf: Shared, Undef",
    ].join("\n"));
    graph.upsertFile("lib/other.ttl",
      "@prefix Shared: <https://example.com/s#> ."
      + " Shared:item ex:rank ex:Shared .");
    graph.upsertFile("lib/m1.omn", SINGLE);
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("Shared")
      .map((d) => d.file)).toEqual(["lib/other.ttl"]);
    expect([...new Set(graph.referencesOf("Shared")
      .map((r) => r.file))].sort())
      .toEqual(["lib/other.ttl", "src/main.omn"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.omn"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("Person")
      .map((d) => d.file)).toEqual(["src/main.omn"]);
    expect(graph.definitionsOf("Undef")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("Undef")
      .map((r) => r.file))]).toEqual(["src/main.omn"]);
    expect(graph.importsOf("src/main.omn")
      .map((i) => [i.specifier, i.resolvedFile, i.external]))
      .toEqual([
        ["https://example.com/my#", null, true],
        ["https://example.com/other", null, true],
      ]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Person")).toHaveLength(1);
    expect(restored.referencesOf("Undef")).toHaveLength(1);
  });

  test("特殊形：限定名/全 IRI 帧名、本体名与版本 IRI、空白节点、重定义通用名、同 specifier 只首条", () => {
    const forms = parseFileSymbols("src/forms.omn", [
      "Prefix: ex: <https://example.com/my#>", // 1
      "Prefix: ex: <https://example.com/my#>", // 2
      "Ontology: <https://example.com/forms>"
        + " <https://example.com/forms-v1>", // 3
      "  Import: <https://example.com/other>", // 4
      "  Import: <https://example.com/other>", // 5
      "Class: ex:Person", // 6
      "  SubClassOf: :Agent, <https://example.com/my#Human>", // 7
      "Class: <https://example.com/my#Agent>", // 8
      "Datatype: ex:Score", // 9
      "  EquivalentTo: integer[>= 0, <= 100]", // 10
      "Individual: _:child1", // 11
      "  Types: Person", // 12
      "  Facts: hasParent alice", // 13
      "Class: label", // 14
      "ObjectProperty: hasParent", // 15
      '  Annotations: rdfs:label "parent", ex:label Person', // 16
      "Datatype: string", // 17
      "DataProperty: hasName", // 18
      "  Range: string", // 19
    ].join("\n"));
    expect(forms.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["forms", "function", 1],
        ["Person", "class", 6],
        ["Agent", "class", 8],
        ["Score", "type", 9],
        ["label", "class", 14],
        ["hasParent", "const", 15],
        ["string", "type", 17],
        ["hasName", "const", 18],
      ]);
    expect(forms.refs.map((r) => [r.name, r.line])).toEqual([
      ["Agent", 7],
      ["Human", 7],
      ["Person", 12],
      ["hasParent", 13],
      ["alice", 13],
      ["label", 16],
      ["label", 16],
      ["Person", 16],
      ["string", 19],
    ]);
    expect(forms.imports.map((i) => [i.specifier, i.names]))
      .toEqual([
        ["https://example.com/my#",
          [{ imported: "ex", local: "ex" }]],
        ["https://example.com/other",
          [{ imported: "forms", local: "forms" }]],
      ]);
  });

  test("嵌套与复合形：不交并集、等价类/属性 misc、属性链、数据范围一元集", () => {
    const f = parseFileSymbols("src/flow.omn", [
      "Ontology: <https://example.com/flow>", // 1
      "Class: Parent", // 2
      "  EquivalentTo: Person and hasChild some Person", // 3
      "  DisjointUnionOf: Mother, Father", // 4
      "ObjectProperty: hasAncestor", // 5
      "  SubPropertyChain: hasParent o hasAncestor", // 6
      "  EquivalentTo: inverse hasDescendant", // 7
      "EquivalentClasses: Parent, Guardian", // 8
      "EquivalentProperties: hasParent, hasGuardian", // 9
      "DifferentIndividuals: alice, bob, carol", // 10
      "Datatype: SmallScore", // 11
      '  EquivalentTo: {1, 2, "x"^^ex:Score}'
        + " or not ex:BigScore", // 12
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["flow", "function", 1],
        ["Parent", "class", 2],
        ["hasAncestor", "const", 5],
        ["SmallScore", "type", 11],
      ]);
    expect(f.refs.map((r) => [r.name, r.line])).toEqual([
      ["Person", 3],
      ["hasChild", 3],
      ["Person", 3],
      ["Mother", 4],
      ["Father", 4],
      ["hasParent", 6],
      ["hasAncestor", 6],
      ["hasDescendant", 7],
      ["Parent", 8],
      ["Guardian", 8],
      ["hasParent", 9],
      ["hasGuardian", 9],
      ["alice", 10],
      ["bob", 10],
      ["carol", 10],
      ["Score", 12],
      ["BigScore", 12],
    ]);
    expect(f.imports).toEqual([]);
  });

  test("拒绝 .tm21 与 .txt，文案含 OWL Manchester syntax，inspect code 收 .omn", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch568-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "people.omn"), MAIN);
      writeFileSync(join(dir, "src", "single.omn"), SINGLE);
      expect(await inspectCode(dir, "people"))
        .toContain("people");
      expect(await inspectCode(dir, "Person"))
        .toContain("Person");
      expect(await inspectCode(dir, "hasParent"))
        .toContain("hasParent");
      expect(await inspectCode(dir, "single"))
        .toContain("single");
      expect(await inspectCode(dir, "MainClass"))
        .toContain("MainClass");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
