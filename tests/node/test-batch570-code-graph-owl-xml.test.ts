// 第 570 批守卫：代码图谱跨语言第一百八十步
// OWL/XML syntax
// （.owx，本地假仓库）。
// 覆盖：Ontology 根
// （ontologyIRI/versionIRI）、
// Prefix/Import、
// Declaration(Class/Datatype/
// ObjectProperty/DataProperty/
// AnnotationProperty/
// NamedIndividual) 与
// kind、SubClassOf/
// EquivalentClasses/
// DisjointClasses/HasKey/
// ObjectPropertyDomain/Range/
// FunctionalObjectProperty/
// InverseObjectProperties/
// ObjectPropertyChain/
// DataPropertyDomain/Range/
// DatatypeDefinition/
// ClassAssertion/
// ObjectPropertyAssertion/
// DataPropertyAssertion/
// AnnotationAssertion/
// SameIndividual/
// DifferentIndividuals 引用、
// 类表达式 ObjectUnionOf/
// ObjectIntersectionOf/
// ObjectComplementOf/
// ObjectOneOf/
// ObjectSomeValuesFrom/
// ObjectAllValuesFrom/
// ObjectHasValue/ObjectHasSelf、
// 数据范围 DataUnionOf/
// DataComplementOf/DataOneOf/
// DatatypeRestriction 与
// FacetRestriction、Literal
// datatypeIRI 与 xml:lang、
// IRI/AbbreviatedIRI 文本
// 元素、Prefix 命名空间
// 与 Import 导入边、注释/
// CDATA/处理指令/字面量/
// 内置词表过滤、重定义
// 照计、无特征/无 ASCII
// 定义只基名、同名只首个、
// 跨 kind 并存、定义与
// 基名同名只基名、损坏/
// 任意文本/空/CRLF/BOM/
// 截断容忍、纯数字基名与
// 非 ASCII/连字符名不
// 登记、跨文件定义与无
// 定义引用不断链、状态
// 往返、inspect code 收
// .owx、.step（STEP）与
// 通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 OWL/XML syntax 结构自拟。
const MAIN = [
  '<?xml version="1.0" encoding="UTF-8"?>', // 1
  '<Ontology xmlns="http://www.w3.org/2002/07/owl#"'
    + ' xml:base="https://example.com/people"'
    + ' ontologyIRI="https://example.com/people"'
    + ' versionIRI="https://example.com/people-v1">', // 2
  '<Prefix name="" IRI="https://example.com/people#"/>', // 3
  '<Prefix name="ex" IRI="https://example.com/my#"/>', // 4
  "<Import>https://example.com/other</Import>", // 5
  "<Annotation>"
    + '<AnnotationProperty abbreviatedIRI="ex:note"/>'
    + "<AbbreviatedIRI>ex:Thing</AbbreviatedIRI>"
    + "</Annotation>", // 6
  '<Declaration><Class IRI="#Person"/></Declaration>', // 7
  "<Declaration>"
    + '<ObjectProperty IRI="#hasParent"/>'
    + "</Declaration>", // 8
  "<Declaration>"
    + '<DataProperty IRI="#hasAge"/>'
    + "</Declaration>", // 9
  "<Declaration>"
    + '<AnnotationProperty IRI="#note"/>'
    + "</Declaration>", // 10
  '<Declaration><Datatype IRI="#Score"/></Declaration>', // 11
  "<Declaration>"
    + '<NamedIndividual IRI="#alice"/>'
    + "</Declaration>", // 12
  "<SubClassOf>"
    + '<Class IRI="#Person"/><Class IRI="#Agent"/>'
    + "</SubClassOf>", // 13
  "<SubClassOf>"
    + '<Class IRI="#Person"/>'
    + "<ObjectSomeValuesFrom>"
    + '<ObjectProperty IRI="#hasParent"/>'
    + '<Class IRI="#Person"/>'
    + "</ObjectSomeValuesFrom></SubClassOf>", // 14
  "<EquivalentClasses>"
    + '<Class IRI="#Person"/>'
    + "<ObjectIntersectionOf>"
    + '<Class IRI="#Human"/>'
    + "<ObjectAllValuesFrom>"
    + '<ObjectProperty IRI="#hasParent"/>'
    + '<Class IRI="#Person"/>'
    + "</ObjectAllValuesFrom>"
    + "</ObjectIntersectionOf>"
    + "</EquivalentClasses>", // 15
  "<DisjointClasses>"
    + '<Class IRI="#Person"/>'
    + '<Class abbreviatedIRI="ex:Rock"/>'
    + "</DisjointClasses>", // 16
  "<HasKey>"
    + '<Class IRI="#Person"/>'
    + '<DataProperty IRI="#hasSSN"/>'
    + "</HasKey>", // 17
  "<ObjectPropertyDomain>"
    + '<ObjectProperty IRI="#hasParent"/>'
    + '<Class IRI="#Person"/>'
    + "</ObjectPropertyDomain>", // 18
  "<ObjectPropertyRange>"
    + '<ObjectProperty IRI="#hasParent"/>'
    + '<Class IRI="#Person"/>'
    + "</ObjectPropertyRange>", // 19
  "<FunctionalObjectProperty>"
    + '<ObjectProperty IRI="#hasParent"/>'
    + "</FunctionalObjectProperty>", // 20
  "<InverseObjectProperties>"
    + '<ObjectProperty IRI="#hasParent"/>'
    + '<ObjectProperty IRI="#hasChild"/>'
    + "</InverseObjectProperties>", // 21
  "<SubObjectPropertyOf>"
    + "<ObjectPropertyChain>"
    + '<ObjectProperty IRI="#hasParent"/>'
    + '<ObjectProperty IRI="#hasParent"/>'
    + "</ObjectPropertyChain>"
    + '<ObjectProperty IRI="#hasAncestor"/>'
    + "</SubObjectPropertyOf>", // 22
  "<DataPropertyDomain>"
    + '<DataProperty IRI="#hasAge"/>'
    + '<Class IRI="#Person"/>'
    + "</DataPropertyDomain>", // 23
  "<DataPropertyRange>"
    + '<DataProperty IRI="#hasAge"/>'
    + '<Datatype abbreviatedIRI="xsd:integer"/>'
    + "</DataPropertyRange>", // 24
  "<DatatypeDefinition>"
    + '<Datatype IRI="#Score"/>'
    + "<DatatypeRestriction>"
    + '<Datatype abbreviatedIRI="xsd:integer"/>'
    + "<FacetRestriction"
    + ' facet="http://www.w3.org/2001/XMLSchema#minInclusive">'
    + "<Literal"
    + ' datatypeIRI="http://www.w3.org/2001/XMLSchema#integer"'
    + ">0</Literal></FacetRestriction>"
    + "</DatatypeRestriction>"
    + "</DatatypeDefinition>", // 25
  "<ClassAssertion>"
    + '<Class IRI="#Person"/>'
    + '<NamedIndividual IRI="#alice"/>'
    + "</ClassAssertion>", // 26
  "<ObjectPropertyAssertion>"
    + '<ObjectProperty IRI="#hasParent"/>'
    + '<NamedIndividual IRI="#alice"/>'
    + '<NamedIndividual IRI="#bob"/>'
    + "</ObjectPropertyAssertion>", // 27
  "<DataPropertyAssertion>"
    + '<DataProperty IRI="#hasAge"/>'
    + '<NamedIndividual IRI="#alice"/>'
    + "<Literal"
    + ' datatypeIRI="https://example.com/my#Score"'
    + ">33</Literal></DataPropertyAssertion>", // 28
  "<AnnotationAssertion>"
    + '<AnnotationProperty abbreviatedIRI="ex:note"/>'
    + "<AbbreviatedIRI>:alice</AbbreviatedIRI>"
    + "<Literal>x</Literal>"
    + "</AnnotationAssertion>", // 29
  "<SameIndividual>"
    + '<NamedIndividual IRI="#alice"/>'
    + '<NamedIndividual IRI="#alicia"/>'
    + "</SameIndividual>", // 30
  "<DifferentIndividuals>"
    + '<NamedIndividual IRI="#alice"/>'
    + '<NamedIndividual IRI="#bob"/>'
    + "</DifferentIndividuals>", // 31
  '<!-- <Declaration><Class IRI="#Ghost"/>'
    + "</Declaration> -->", // 32
  "</Ontology>",
].join("\n");

const SINGLE = '<Ontology'
  + ' ontologyIRI="https://example.com/single">'
  + '<Declaration><Class IRI="#MainClass"/>'
  + "</Declaration></Ontology>";

const REJECTION = "只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch570 code graph OWL/XML syntax", () => {
  test("声明登记、公理/类表达式/属性/个体引用、Prefix 与 Import 导入边", () => {
    const f = parseFileSymbols("src/people.owx", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["people", "function", 1, true],
        ["Person", "class", 7, true],
        ["hasParent", "const", 8, true],
        ["hasAge", "const", 9, true],
        ["note", "const", 10, true],
        ["Score", "type", 11, true],
        ["alice", "const", 12, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["note", 6, false, "people"],
        ["Person", 13, false, "people"],
        ["Agent", 13, false, "people"],
        ["Person", 14, false, "people"],
        ["hasParent", 14, false, "people"],
        ["Person", 14, false, "people"],
        ["Person", 15, false, "people"],
        ["Human", 15, false, "people"],
        ["hasParent", 15, false, "people"],
        ["Person", 15, false, "people"],
        ["Person", 16, false, "people"],
        ["Rock", 16, false, "people"],
        ["Person", 17, false, "people"],
        ["hasSSN", 17, false, "people"],
        ["hasParent", 18, false, "people"],
        ["Person", 18, false, "people"],
        ["hasParent", 19, false, "people"],
        ["Person", 19, false, "people"],
        ["hasParent", 20, false, "people"],
        ["hasParent", 21, false, "people"],
        ["hasChild", 21, false, "people"],
        ["hasParent", 22, false, "people"],
        ["hasParent", 22, false, "people"],
        ["hasAncestor", 22, false, "people"],
        ["hasAge", 23, false, "people"],
        ["Person", 23, false, "people"],
        ["hasAge", 24, false, "people"],
        ["Score", 25, false, "people"],
        ["Person", 26, false, "people"],
        ["alice", 26, false, "people"],
        ["hasParent", 27, false, "people"],
        ["alice", 27, false, "people"],
        ["bob", 27, false, "people"],
        ["hasAge", 28, false, "people"],
        ["alice", 28, false, "people"],
        ["Score", 28, false, "people"],
        ["note", 29, false, "people"],
        ["alice", 29, false, "people"],
        ["alice", 30, false, "people"],
        ["alicia", 30, false, "people"],
        ["alice", 31, false, "people"],
        ["bob", 31, false, "people"],
      ]);
    expect(f.imports.map((i) => [
      i.line, i.specifier, i.resolvedFile, i.external,
      i.names, i.reexport,
    ])).toEqual([
      [3, "https://example.com/people#", null, true,
        [], false],
      [4, "https://example.com/my#", null, true,
        [{ imported: "ex", local: "ex" }], false],
      [5, "https://example.com/other", null, true,
        [{ imported: "people", local: "people" }], false],
    ]);
  });

  test("注释/CDATA/处理指令/字面量/内置词表不误报，限制/一元集/inverse/Self 与数据范围照计引用", () => {
    const f = parseFileSymbols("src/quiet.owx", [
      '<Ontology ontologyIRI="https://example.com/quiet">', // 1
      '<Prefix name="ex" IRI="https://example.com/my#"/>', // 2
      '<!-- <Declaration><Class IRI="#Ghost"/>'
        + "</Declaration> -->", // 3
      '<Declaration><Class IRI="#Person"/></Declaration>', // 4
      "<AnnotationAssertion>"
        + '<AnnotationProperty abbreviatedIRI="rdfs:label"/>'
        + "<AbbreviatedIRI>:Person</AbbreviatedIRI>"
        + '<Literal xml:lang="en">Ghost Person</Literal>'
        + "</AnnotationAssertion>", // 5
      "<SubClassOf>"
        + '<Class IRI="#Person"/>'
        + "<ObjectIntersectionOf>"
        + '<Class abbreviatedIRI="owl:Thing"/>'
        + "<ObjectSomeValuesFrom>"
        + '<ObjectProperty IRI="#hasParent"/>'
        + '<Class IRI="#Person"/>'
        + "</ObjectSomeValuesFrom>"
        + "<ObjectComplementOf><ObjectHasSelf>"
        + '<ObjectProperty IRI="#hates"/>'
        + "</ObjectHasSelf></ObjectComplementOf>"
        + "<DataSomeValuesFrom>"
        + '<DataProperty IRI="#hasAge"/>'
        + '<Datatype abbreviatedIRI="xsd:integer"/>'
        + "</DataSomeValuesFrom>"
        + "<ObjectHasValue>"
        + '<ObjectProperty IRI="#likes"/>'
        + '<NamedIndividual IRI="#alice"/>'
        + "</ObjectHasValue>"
        + "<ObjectAllValuesFrom>"
        + '<ObjectProperty IRI="#memberOf"/>'
        + "<ObjectOneOf>"
        + '<NamedIndividual IRI="#alice"/>'
        + '<NamedIndividual IRI="#bob"/>'
        + '<AnonymousIndividual nodeID="child1"/>'
        + "</ObjectOneOf></ObjectAllValuesFrom>"
        + "<ObjectSomeValuesFrom><ObjectInverseOf>"
        + '<ObjectProperty IRI="#hasChild"/>'
        + "</ObjectInverseOf>"
        + '<Class IRI="#Person"/>'
        + "</ObjectSomeValuesFrom>"
        + "</ObjectIntersectionOf></SubClassOf>", // 6
      "<EquivalentClasses>"
        + '<Class IRI="#Person"/><ObjectUnionOf>'
        + '<Class IRI="#Person"/><Class IRI="#Human"/>'
        + "</ObjectUnionOf></EquivalentClasses>", // 7
      "<Declaration>"
        + '<ObjectProperty IRI="#hasParent"/>'
        + "</Declaration>", // 8
      "<FunctionalObjectProperty>"
        + '<ObjectProperty IRI="#hasParent"/>'
        + "</FunctionalObjectProperty>", // 9
      "<Declaration>"
        + '<DataProperty IRI="#hasAge"/>'
        + "</Declaration>", // 10
      "<DataPropertyRange>"
        + '<DataProperty IRI="#hasAge"/><DataUnionOf>'
        + '<Datatype abbreviatedIRI="xsd:string"/>'
        + "<DataComplementOf>"
        + '<Datatype abbreviatedIRI="ex:Score"/>'
        + "</DataComplementOf></DataUnionOf>"
        + "</DataPropertyRange>", // 11
      "<DisjointClasses>"
        + '<Class IRI="#Person"/><Class IRI="#Rock"/>'
        + '<Class IRI="#Mineral"/></DisjointClasses>', // 12
      "<SameIndividual>"
        + '<NamedIndividual IRI="#alice"/>'
        + '<NamedIndividual IRI="#alicia"/>'
        + "</SameIndividual>", // 13
      "<![CDATA["
        + '<Declaration><Class IRI="#Ghost"/></Declaration>'
        + "]]>", // 14
      "<?pi Ghost?>", // 15
      "</Ontology>", // 16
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
        ["Person", 5],
        ["Person", 6],
        ["hasParent", 6],
        ["Person", 6],
        ["hates", 6],
        ["hasAge", 6],
        ["likes", 6],
        ["alice", 6],
        ["memberOf", 6],
        ["alice", 6],
        ["bob", 6],
        ["hasChild", 6],
        ["Person", 6],
        ["Person", 7],
        ["Person", 7],
        ["Human", 7],
        ["hasParent", 9],
        ["hasAge", 11],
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

  test("无特征/无 ASCII 定义只基名、同名/跨 kind/基名/非 ASCII 与连字符口径", () => {
    const bare = parseFileSymbols("src/bare.owx", [
      "<Ontology>",
      '<Prefix name="ex" IRI="https://example.com/my#"/>',
      "<Import>https://example.com/other</Import>",
      "<Annotation>"
        + '<AnnotationProperty abbreviatedIRI="ex:note"/>'
        + "<AbbreviatedIRI>ex:Thing</AbbreviatedIRI>"
        + "</Annotation>",
      "</Ontology>",
    ].join("\n"));
    expect(bare.defs.map((d) => d.name)).toEqual(["bare"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const noFeature = parseFileSymbols("src/plain.owx",
      '<Declaration><Class IRI="#Person"/></Declaration>');
    expect(noFeature.defs.map((d) => d.name))
      .toEqual(["plain"]);
    expect(noFeature.refs).toEqual([]);
    const dup = parseFileSymbols("src/dup.owx", [
      '<Ontology ontologyIRI="https://example.com/dup">', // 1
      '<Declaration><Class IRI="#Person"/></Declaration>', // 2
      '<Declaration><Class IRI="#Person"/></Declaration>', // 3
      "<Declaration>"
        + '<ObjectProperty IRI="#Person"/>'
        + "</Declaration>", // 4
      '<Declaration><Class IRI="#dup"/></Declaration>', // 5
      "</Ontology>",
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["Person", "class", 2],
        ["Person", "const", 4],
      ]);
    const unicode = parseFileSymbols("src/u.owx", [
      '<Ontology ontologyIRI="https://example.com/u">', // 1
      '<Declaration><Class IRI="#Modèle"/></Declaration>', // 2
      '<Declaration><Class IRI="#my-class"/></Declaration>', // 3
      "<Declaration>"
        + '<ObjectProperty IRI="#has-parent"/>'
        + "</Declaration>", // 4
      '<Declaration><Class IRI="#Plain"/></Declaration>', // 5
      "<SubClassOf>"
        + '<Class IRI="#Plain"/><ObjectUnionOf>'
        + '<Class IRI="#my-class"/>'
        + '<Class IRI="#Modèle"/>'
        + '<Class IRI="#Second"/>'
        + "</ObjectUnionOf></SubClassOf>", // 6
      '<Declaration><Class IRI="#Second"/></Declaration>', // 7
      "</Ontology>",
    ].join("\n"));
    expect(unicode.defs.map((d) => d.name))
      .toEqual(["u", "Plain", "Second"]);
    expect(unicode.refs.map((r) => r.name))
      .toEqual(["Plain", "Second"]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写 .OWX 与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.owx",
      "not owl\nhello world << {");
    expect(garbage.defs.map((d) => d.name))
      .toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const partial = parseFileSymbols("src/partial.owx", [
      '<Ontology ontologyIRI="https://example.com/partial">', // 1
      '<Declaration><Class IRI="#Person"/></Declaration>', // 2
      "<SubClassOf>"
        + '<Class IRI="#Person"/><Class IRI="#Agent"/>'
        + "</SubClassOf>", // 3
      "<Annotation>"
        + '<AnnotationProperty abbreviatedIRI="rdfs:label"/>'
        + "<Literal>Lost", // 4
    ].join("\n"));
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "Person"]);
    expect(partial.refs.map((r) => [r.name, r.line]))
      .toEqual([["Person", 3], ["Agent", 3]]);
    const empty = parseFileSymbols("src/empty.owx", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.owx",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1], ["people", 2], ["Person", 7],
      ["hasParent", 8], ["hasAge", 9], ["note", 10],
      ["Score", 11], ["alice", 12],
    ]);
    expect(crlf.refs).toHaveLength(42);
    expect(crlf.imports).toHaveLength(3);
    const bom = parseFileSymbols("src/bom.owx",
      "\uFEFF" + SINGLE);
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "single", "MainClass"]);
    expect(bom.refs).toEqual([]);
    const numeric = parseFileSymbols("src/123.owx", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("people");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.OWX", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.owx", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.owx", [
      '<Ontology ontologyIRI="https://example.com/main">',
      '<Prefix name="ex" IRI="https://example.com/my#"/>',
      "<Import>https://example.com/other</Import>",
      '<Declaration><Class IRI="#Person"/></Declaration>',
      "<SubClassOf>"
        + '<Class IRI="#Person"/><ObjectUnionOf>'
        + '<Class IRI="#Shared"/><Class IRI="#Undef"/>'
        + "</ObjectUnionOf></SubClassOf>",
      "</Ontology>",
    ].join("\n"));
    graph.upsertFile("lib/other.ttl",
      "@prefix Shared: <https://example.com/s#> ."
      + " Shared:item ex:rank ex:Shared .");
    graph.upsertFile("lib/m1.owx", SINGLE);
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("Shared")
      .map((d) => d.file)).toEqual(["lib/other.ttl"]);
    expect([...new Set(graph.referencesOf("Shared")
      .map((r) => r.file))].sort())
      .toEqual(["lib/other.ttl", "src/main.owx"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.owx"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("Person")
      .map((d) => d.file)).toEqual(["src/main.owx"]);
    expect(graph.definitionsOf("Undef")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("Undef")
      .map((r) => r.file))]).toEqual(["src/main.owx"]);
    expect(graph.importsOf("src/main.owx")
      .map((i) => [i.specifier, i.resolvedFile, i.external]))
      .toEqual([
        ["https://example.com/my#", null, true],
        ["https://example.com/other", null, true],
      ]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Person")).toHaveLength(1);
    expect(restored.referencesOf("Undef")).toHaveLength(1);
  });

  test("特殊形：限定名/全 IRI 声明名、本体名与版本 IRI、空白节点、重定义通用名、同 specifier 只首条", () => {
    const forms = parseFileSymbols("src/forms.owx", [
      '<Ontology ontologyIRI="https://example.com/forms"'
        + ' versionIRI="https://example.com/forms-v1">', // 1
      '<Prefix name="ex" IRI="https://example.com/my#"/>', // 2
      '<Prefix name="ex" IRI="https://example.com/my#"/>', // 3
      "<Import>https://example.com/other</Import>", // 4
      "<Import>https://example.com/other</Import>", // 5
      "<Declaration>"
        + '<Class abbreviatedIRI="ex:Person"/>'
        + "</Declaration>", // 6
      "<SubClassOf>"
        + '<Class abbreviatedIRI=":Agent"/>'
        + '<Class IRI="https://example.com/my#Human"/>'
        + "</SubClassOf>", // 7
      "<Declaration>"
        + '<Class IRI="https://example.com/my#Agent"/>'
        + "</Declaration>", // 8
      "<Declaration>"
        + '<Datatype abbreviatedIRI="ex:Score"/>'
        + "</Declaration>", // 9
      "<DatatypeDefinition>"
        + '<Datatype abbreviatedIRI="ex:Score"/>'
        + "<DatatypeRestriction>"
        + '<Datatype abbreviatedIRI="xsd:integer"/>'
        + "<FacetRestriction"
        + ' facet="http://www.w3.org/2001/XMLSchema#minInclusive">'
        + "<Literal"
        + ' datatypeIRI="http://www.w3.org/2001/XMLSchema#integer"'
        + ">0</Literal></FacetRestriction>"
        + "<FacetRestriction"
        + ' facet="http://www.w3.org/2001/XMLSchema#maxInclusive">'
        + "<Literal"
        + ' datatypeIRI="http://www.w3.org/2001/XMLSchema#integer"'
        + ">100</Literal></FacetRestriction>"
        + "</DatatypeRestriction>"
        + "</DatatypeDefinition>", // 10
      "<Declaration>"
        + '<AnonymousIndividual nodeID="child1"/>'
        + "</Declaration>", // 11
      "<ClassAssertion>"
        + '<Class IRI="#Person"/>'
        + '<AnonymousIndividual nodeID="child1"/>'
        + "</ClassAssertion>", // 12
      "<ObjectPropertyAssertion>"
        + '<ObjectProperty IRI="#hasParent"/>'
        + '<AnonymousIndividual nodeID="child1"/>'
        + '<NamedIndividual IRI="#alice"/>'
        + "</ObjectPropertyAssertion>", // 13
      '<Declaration><Class IRI="#label"/></Declaration>', // 14
      "<Declaration>"
        + '<ObjectProperty IRI="#hasParent"/>'
        + "</Declaration>", // 15
      "<AnnotationAssertion>"
        + '<AnnotationProperty abbreviatedIRI="rdfs:label"/>'
        + "<AbbreviatedIRI>:hasParent</AbbreviatedIRI>"
        + "<Literal>parent</Literal>"
        + "</AnnotationAssertion>"
        + "<AnnotationAssertion>"
        + '<AnnotationProperty abbreviatedIRI="ex:label"/>'
        + "<AbbreviatedIRI>:hasParent</AbbreviatedIRI>"
        + "<AbbreviatedIRI>:Person</AbbreviatedIRI>"
        + "</AnnotationAssertion>", // 16
      '<Declaration><Datatype IRI="#string"/></Declaration>', // 17
      "<Declaration>"
        + '<DataProperty IRI="#hasName"/>'
        + "</Declaration>", // 18
      "<DataPropertyRange>"
        + '<DataProperty IRI="#hasName"/>'
        + '<Datatype IRI="#string"/>'
        + "</DataPropertyRange>", // 19
      "</Ontology>",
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
      ["Score", 10],
      ["Person", 12],
      ["hasParent", 13],
      ["alice", 13],
      ["label", 16],
      ["hasParent", 16],
      ["label", 16],
      ["hasParent", 16],
      ["Person", 16],
      ["hasName", 19],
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

  test("嵌套与复合形：不交并集、等价类/属性、属性链、数据范围一元集", () => {
    const f = parseFileSymbols("src/flow.owx", [
      '<Ontology ontologyIRI="https://example.com/flow">', // 1
      '<Declaration><Class IRI="#Parent"/></Declaration>', // 2
      "<EquivalentClasses>"
        + '<Class IRI="#Parent"/><ObjectIntersectionOf>'
        + '<Class IRI="#Person"/>'
        + "<ObjectSomeValuesFrom>"
        + '<ObjectProperty IRI="#hasChild"/>'
        + '<Class IRI="#Person"/>'
        + "</ObjectSomeValuesFrom>"
        + "</ObjectIntersectionOf>"
        + "</EquivalentClasses>", // 3
      "<DisjointUnion>"
        + '<Class IRI="#Parent"/><Class IRI="#Mother"/>'
        + '<Class IRI="#Father"/></DisjointUnion>', // 4
      "<Declaration>"
        + '<ObjectProperty IRI="#hasAncestor"/>'
        + "</Declaration>", // 5
      "<SubObjectPropertyOf>"
        + "<ObjectPropertyChain>"
        + '<ObjectProperty IRI="#hasParent"/>'
        + '<ObjectProperty IRI="#hasAncestor"/>'
        + "</ObjectPropertyChain>"
        + '<ObjectProperty IRI="#hasAncestor"/>'
        + "</SubObjectPropertyOf>", // 6
      "<InverseObjectProperties>"
        + '<ObjectProperty IRI="#hasAncestor"/>'
        + '<ObjectProperty IRI="#hasDescendant"/>'
        + "</InverseObjectProperties>", // 7
      "<EquivalentClasses>"
        + '<Class IRI="#Parent"/><Class IRI="#Guardian"/>'
        + "</EquivalentClasses>", // 8
      "<EquivalentObjectProperties>"
        + '<ObjectProperty IRI="#hasParent"/>'
        + '<ObjectProperty IRI="#hasGuardian"/>'
        + "</EquivalentObjectProperties>", // 9
      "<DifferentIndividuals>"
        + '<NamedIndividual IRI="#alice"/>'
        + '<NamedIndividual IRI="#bob"/>'
        + '<NamedIndividual IRI="#carol"/>'
        + "</DifferentIndividuals>", // 10
      "<Declaration>"
        + '<Datatype IRI="#SmallScore"/>'
        + "</Declaration>", // 11
      "<DatatypeDefinition>"
        + '<Datatype IRI="#SmallScore"/><DataUnionOf>'
        + "<DataOneOf>"
        + "<Literal"
        + ' datatypeIRI="https://example.com/my#Score"'
        + ">1</Literal>"
        + "<Literal"
        + ' datatypeIRI="http://www.w3.org/2001/XMLSchema#integer"'
        + ">2</Literal></DataOneOf>"
        + "<DataComplementOf>"
        + '<Datatype abbreviatedIRI="ex:BigScore"/>'
        + "</DataComplementOf></DataUnionOf>"
        + "</DatatypeDefinition>", // 12
      "</Ontology>",
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["flow", "function", 1],
        ["Parent", "class", 2],
        ["hasAncestor", "const", 5],
        ["SmallScore", "type", 11],
      ]);
    expect(f.refs.map((r) => [r.name, r.line])).toEqual([
      ["Parent", 3],
      ["Person", 3],
      ["hasChild", 3],
      ["Person", 3],
      ["Parent", 4],
      ["Mother", 4],
      ["Father", 4],
      ["hasParent", 6],
      ["hasAncestor", 6],
      ["hasAncestor", 6],
      ["hasAncestor", 7],
      ["hasDescendant", 7],
      ["Parent", 8],
      ["Guardian", 8],
      ["hasParent", 9],
      ["hasGuardian", 9],
      ["alice", 10],
      ["bob", 10],
      ["carol", 10],
      ["SmallScore", 12],
      ["Score", 12],
      ["BigScore", 12],
    ]);
    expect(f.imports).toEqual([]);
  });

  test("拒绝 .tm21 与 .txt，文案含 OWL/XML syntax，inspect code 收 .owx", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch570-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "people.owx"), MAIN);
      writeFileSync(join(dir, "src", "single.owx"), SINGLE);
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
