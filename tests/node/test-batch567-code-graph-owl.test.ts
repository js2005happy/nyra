// 第 567 批守卫：代码图谱跨语言第一百七十七步
// OWL（.owl，本地假仓库）。
// 覆盖：只认 RDF/XML 形
// （rdf:RDF/owl:Ontology/
// Class/ObjectProperty/
// DatatypeProperty/
// AnnotationProperty/
// NamedIndividual、rdfs:
// subClassOf/domain/range、
// owl:imports），其余 OWL
// 语法（Manchester/Turtle/
// OWL/XML/functional）无
// 特征只登记基名；类/属性/
// 个体/本体名登记与 kind、
// 自定义类型元素个体断言、
// rdf:Description 声明形、
// 嵌套类型元素只计引用、
// 引用（resource/datatype/
// 自定义元素与属性本地名）、
// owl:imports 导入边、注释/
// CDATA/文本/内置词表过滤、
// 重定义照计、无特征/无
// ASCII 定义只基名、同名只
// 首个、跨 kind 并存、定义
// 与基名同名只基名、损坏/
// 任意文本/空/CRLF/BOM/
// 截断容忍、纯数字基名与非
// ASCII/连字符名不登记、
// 跨文件定义与无定义引用
// 不断链、状态往返、inspect
// code 收 .owl、.step（STEP）与
// 通用 .txt
// 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const NS = 'xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"'
  + ' xmlns:rdfs="http://www.w3.org/2000/01/rdf-schema#"'
  + ' xmlns:owl="http://www.w3.org/2002/07/owl#"'
  + ' xmlns:ex="https://example.com/my#"';

// 组合形：仿 OWL RDF/XML 结构自拟。
const MAIN = [
  '<?xml version="1.0"?>', // 1
  `<rdf:RDF ${NS}>`, // 2
  '  <owl:Ontology rdf:about="https://example.com/people">', // 3
  '    <owl:imports rdf:resource="https://example.com/other"/>', // 4
  "    <rdfs:label>People</rdfs:label>", // 5
  "  </owl:Ontology>", // 6
  '  <owl:Class rdf:about="#Person">', // 7
  '    <rdfs:subClassOf rdf:resource="#Agent"/>', // 8
  "    <rdfs:label>Person</rdfs:label>", // 9
  "  </owl:Class>", // 10
  '  <owl:ObjectProperty rdf:about="#hasParent">', // 11
  '    <rdfs:domain rdf:resource="#Person"/>', // 12
  '    <rdfs:range rdf:resource="#Person"/>', // 13
  '    <owl:inverseOf rdf:resource="#hasChild"/>', // 14
  "  </owl:ObjectProperty>", // 15
  '  <owl:DatatypeProperty rdf:ID="age">', // 16
  '    <rdfs:domain rdf:resource="#Person"/>', // 17
  "  </owl:DatatypeProperty>", // 18
  '  <owl:AnnotationProperty rdf:about="#note"/>', // 19
  '  <owl:NamedIndividual rdf:about="#alice">', // 20
  '    <rdf:type rdf:resource="#Person"/>', // 21
  '    <ex:hasParent rdf:resource="#bob"/>', // 22
  "  </owl:NamedIndividual>", // 23
  "</rdf:RDF>", // 24
].join("\n");

const SINGLE = `<rdf:RDF ${NS}>`
  + '<owl:Class rdf:about="#MainClass"/></rdf:RDF>';

const REJECTION = "只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch567 code graph OWL", () => {
  test("类/属性/个体登记、subClassOf/domain/range 引用与 imports 导入边", () => {
    const f = parseFileSymbols("src/people.owl", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["people", "function", 1, true],
        ["Person", "class", 7, true],
        ["hasParent", "const", 11, true],
        ["age", "const", 16, true],
        ["note", "const", 19, true],
        ["alice", "const", 20, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["Agent", 8, false, "people"],
        ["Person", 12, false, "people"],
        ["Person", 13, false, "people"],
        ["hasChild", 14, false, "people"],
        ["Person", 17, false, "people"],
        ["Person", 21, false, "people"],
        ["hasParent", 22, false, "people"],
        ["bob", 22, false, "people"],
      ]);
    expect(f.imports.map((i) => [
      i.line, i.specifier, i.resolvedFile, i.external,
      i.names, i.reexport,
    ])).toEqual([
      [4, "https://example.com/other", null, true,
        [{ imported: "people", local: "people" }], false],
    ]);
  });

  test("注释/CDATA/文本/内置词表不误报，限制与嵌套类照计引用，自定义元素/属性/datatype 照计", () => {
    const f = parseFileSymbols("src/quiet.owl", [
      `<rdf:RDF ${NS}>`, // 1
      '  <!-- <owl:Class rdf:about="#Ghost"/> -->', // 2
      '  <owl:Class rdf:about="#Person">', // 3
      "    <rdfs:label>Ghost label</rdfs:label>", // 4
      "    <rdfs:comment><![CDATA["
        + '<owl:Class rdf:about="#Ghost"/>'
        + "]]></rdfs:comment>", // 5
      "    <rdfs:subClassOf><owl:Restriction>", // 6
      '      <owl:onProperty rdf:resource="#hasParent"/>', // 7
      '      <owl:someValuesFrom rdf:resource="#Person"/>', // 8
      "    </owl:Restriction></rdfs:subClassOf>", // 9
      "    <owl:equivalentClass>"
        + '<owl:Class rdf:about="#Human"/>'
        + "</owl:equivalentClass>", // 10
      "  </owl:Class>", // 11
      '  <owl:DatatypeProperty rdf:about="#score">'
        + "<rdfs:range rdf:resource="
        + '"http://www.w3.org/2001/XMLSchema#integer"/>'
        + "</owl:DatatypeProperty>", // 12
      '  <ex:Person rdf:about="#alice" ex:age="42">', // 13
      '    <ex:note rdf:datatype="https://example.com/my#Score">'
        + "x</ex:note>", // 14
      "  </ex:Person>", // 15
      "</rdf:RDF>", // 16
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["quiet", "function"],
        ["Person", "class"],
        ["score", "const"],
        ["alice", "const"],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["hasParent", 7],
        ["Person", 8],
        ["Human", 10],
        ["Person", 13],
        ["age", 13],
        ["note", 14],
        ["Score", 14],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("其余 OWL 语法无特征只基名、无定义只基名、同名/跨 kind/基名/非 ASCII 与连字符口径", () => {
    const manchester = parseFileSymbols("src/man.owl",
      "Prefix: ex: <https://example.com/my#>\n"
      + "Ontology: <https://example.com/man>\n"
      + "Class: Person\n");
    expect(manchester.defs.map((d) => d.name)).toEqual(["man"]);
    expect(manchester.refs).toEqual([]);
    expect(manchester.imports).toEqual([]);
    const turtle = parseFileSymbols("src/tur.owl",
      "@prefix ex: <https://example.com/my#> ."
      + " @prefix owl: <http://www.w3.org/2002/07/owl#> ."
      + " ex:Person a owl:Class .");
    expect(turtle.defs.map((d) => d.name)).toEqual(["tur"]);
    expect(turtle.refs).toEqual([]);
    const owlXml = parseFileSymbols("src/xml.owl",
      '<Ontology xmlns="http://www.w3.org/2002/07/owl#">'
      + '<Class IRI="#Person"/></Ontology>');
    expect(owlXml.defs.map((d) => d.name)).toEqual(["xml"]);
    expect(owlXml.refs).toEqual([]);
    const functional = parseFileSymbols("src/fun.owl",
      "Ontology(<https://example.com/fun>"
      + " Declaration(Class(<#Person>)))");
    expect(functional.defs.map((d) => d.name)).toEqual(["fun"]);
    expect(functional.refs).toEqual([]);
    const bare = parseFileSymbols("src/bare.owl",
      `<rdf:RDF ${NS}><owl:Ontology rdf:about="">`
      + '<owl:imports rdf:resource="https://example.com/other"/>'
      + "</owl:Ontology></rdf:RDF>");
    expect(bare.defs.map((d) => d.name)).toEqual(["bare"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const dup = parseFileSymbols("src/dup.owl", [
      `<rdf:RDF ${NS}>`, // 1
      '  <owl:Class rdf:about="#Person"/>', // 2
      '  <owl:Class rdf:about="#Person"/>', // 3
      '  <owl:ObjectProperty rdf:about="#Person"/>', // 4
      '  <owl:Class rdf:about="#dup"/>', // 5
      "</rdf:RDF>", // 6
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["Person", "class", 2],
        ["Person", "const", 4],
      ]);
    const unicode = parseFileSymbols("src/u.owl", [
      `<rdf:RDF ${NS}>`, // 1
      '  <owl:Class rdf:about="#Modèle"/>', // 2
      '  <owl:Class rdf:about="#my-class"/>', // 3
      '  <owl:ObjectProperty rdf:about="#has-parent"/>', // 4
      '  <owl:Class rdf:about="#Plain">', // 5
      '    <rdfs:subClassOf rdf:resource="#my-class"/>', // 6
      '    <rdfs:subClassOf rdf:resource="#Modèle"/>', // 7
      '    <rdfs:subClassOf rdf:resource="#Second"/>', // 8
      "  </owl:Class>", // 9
      '  <owl:Class rdf:about="#Second"/>', // 10
      "</rdf:RDF>", // 11
    ].join("\n"));
    expect(unicode.defs.map((d) => d.name))
      .toEqual(["u", "Plain", "Second"]);
    expect(unicode.refs.map((r) => r.name))
      .toEqual(["Second"]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写 .OWL 与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.owl",
      "not owl\nhello world << {");
    expect(garbage.defs.map((d) => d.name))
      .toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const partial = parseFileSymbols("src/partial.owl", [
      `<rdf:RDF ${NS}>`, // 1
      '  <owl:Class rdf:about="#Person">', // 2
      '    <rdfs:subClassOf rdf:resource="#Agent"/>', // 3
      "  </owl:Class>", // 4
      '  <owl:Class rdf:about="#Lost', // 5
    ].join("\n"));
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "Person"]);
    expect(partial.refs.map((r) => [r.name, r.line]))
      .toEqual([["Agent", 3]]);
    const unclosedComment = parseFileSymbols("src/cut.owl",
      `<rdf:RDF ${NS}>`
      + '<owl:Class rdf:about="#Person"/>'
      + '<!-- <owl:Class rdf:about="#Ghost"/>');
    expect(unclosedComment.defs.map((d) => d.name))
      .toEqual(["cut", "Person"]);
    expect(unclosedComment.refs).toEqual([]);
    const empty = parseFileSymbols("src/empty.owl", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.owl",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1], ["people", 3], ["Person", 7],
      ["hasParent", 11], ["age", 16], ["note", 19],
      ["alice", 20],
    ]);
    expect(crlf.refs).toHaveLength(8);
    expect(crlf.imports).toHaveLength(1);
    const bom = parseFileSymbols("src/bom.owl",
      "\uFEFF" + SINGLE);
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "MainClass"]);
    expect(bom.refs).toEqual([]);
    const numeric = parseFileSymbols("src/123.owl", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("people");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.OWL", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.owl", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.owl",
      `<rdf:RDF ${NS}>`
      + '<owl:Ontology rdf:about="https://example.com/main">'
      + '<owl:imports rdf:resource="https://example.com/other"/>'
      + "</owl:Ontology>"
      + '<owl:Class rdf:about="#Person">'
      + '<rdfs:subClassOf rdf:resource="#Shared"/>'
      + '<owl:disjointWith rdf:resource="#Undef"/>'
      + "</owl:Class></rdf:RDF>");
    graph.upsertFile("lib/other.ttl",
      "@prefix Shared: <https://example.com/s#> ."
      + " Shared:item ex:rank ex:Shared .");
    graph.upsertFile("lib/m1.owl", SINGLE);
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("Shared")
      .map((d) => d.file)).toEqual(["lib/other.ttl"]);
    expect([...new Set(graph.referencesOf("Shared")
      .map((r) => r.file))].sort())
      .toEqual(["lib/other.ttl", "src/main.owl"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.owl"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("Person")
      .map((d) => d.file)).toEqual(["src/main.owl"]);
    expect(graph.definitionsOf("Undef")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("Undef")
      .map((r) => r.file))]).toEqual(["src/main.owl"]);
    expect(graph.importsOf("src/main.owl")
      .map((i) => [i.specifier, i.resolvedFile, i.external]))
      .toEqual([
        ["https://example.com/other", null, true],
      ]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Person")).toHaveLength(1);
    expect(restored.referencesOf("Undef")).toHaveLength(1);
  });

  test("特殊形：别名前缀绑定、Description 声明/个体/无 type、rdfs 类与数据类型、嵌套 imports、重定义通用名、同 specifier 只首条", () => {
    const forms = parseFileSymbols("src/forms.owl", [
      '<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"'
        + ' xmlns:o="http://www.w3.org/2002/07/owl#"'
        + ' xmlns:s="http://www.w3.org/2000/01/rdf-schema#"'
        + ' xmlns:ex="https://example.com/my#">', // 1
      '  <o:Ontology r:about="https://example.com/forms">', // 2
      "    <o:imports><r:Description"
        + ' r:about="https://example.com/other"/></o:imports>', // 3
      '    <o:imports r:resource="https://example.com/other"/>', // 4
      "  </o:Ontology>", // 5
      '  <s:Class r:about="#Agent"/>', // 6
      '  <s:Datatype r:about="#Score"/>', // 7
      '  <r:Description r:about="#Person">', // 8
      "    <r:type r:resource="
        + '"http://www.w3.org/2002/07/owl#Class"/>', // 9
      '    <s:subClassOf r:resource="#Agent"/>', // 10
      "  </r:Description>", // 11
      '  <r:Description r:about="#alice">', // 12
      '    <r:type r:resource="#Person"/>', // 13
      "  </r:Description>", // 14
      '  <r:Description r:about="#bob">', // 15
      '    <ex:met r:resource="#alice"/>', // 16
      "  </r:Description>", // 17
      '  <o:Class r:about="#label"/>', // 18
      '  <o:ObjectProperty r:about="#hasParent">', // 19
      "    <s:label>parent</s:label>", // 20
      '    <ex:label r:resource="#Person"/>', // 21
      "  </o:ObjectProperty>", // 22
      "</r:RDF>", // 23
    ].join("\n"));
    expect(forms.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["forms", "function", 1],
        ["Agent", "class", 6],
        ["Score", "type", 7],
        ["Person", "class", 8],
        ["alice", "const", 12],
        ["label", "class", 18],
        ["hasParent", "const", 19],
      ]);
    expect(forms.refs.map((r) => [r.name, r.line])).toEqual([
      ["Agent", 10],
      ["Person", 13],
      ["met", 16],
      ["alice", 16],
      ["bob", 15],
      ["label", 21],
      ["Person", 21],
    ]);
    expect(forms.imports.map((i) => [i.specifier, i.names]))
      .toEqual([
        ["https://example.com/other",
          [{ imported: "forms", local: "forms" }]],
      ]);
  });

  test("嵌套与复合形：交集/不交并集集合、属性链、AllDifferent 成员只计引用", () => {
    const f = parseFileSymbols("src/flow.owl", [
      `<rdf:RDF ${NS}>`, // 1
      '  <owl:Class rdf:about="#Parent">', // 2
      "    <owl:equivalentClass><owl:Class>", // 3
      '      <owl:intersectionOf rdf:parseType="Collection">', // 4
      '        <owl:Class rdf:about="#Person"/>', // 5
      "        <owl:Restriction>", // 6
      '          <owl:onProperty rdf:resource="#hasChild"/>', // 7
      '          <owl:someValuesFrom rdf:resource="#Person"/>', // 8
      "        </owl:Restriction>", // 9
      "      </owl:intersectionOf>", // 10
      "    </owl:Class></owl:equivalentClass>", // 11
      '    <owl:disjointUnionOf rdf:parseType="Collection">', // 12
      '      <owl:Class rdf:about="#Mother"/>', // 13
      '      <owl:Class rdf:about="#Father"/>', // 14
      "    </owl:disjointUnionOf>", // 15
      "  </owl:Class>", // 16
      '  <owl:ObjectProperty rdf:about="#hasAncestor">', // 17
      '    <owl:propertyChainAxiom rdf:parseType="Collection">', // 18
      '      <owl:ObjectProperty rdf:about="#hasParent"/>', // 19
      '      <owl:ObjectProperty rdf:about="#hasAncestor"/>', // 20
      "    </owl:propertyChainAxiom>", // 21
      "  </owl:ObjectProperty>", // 22
      "  <owl:AllDifferent>", // 23
      '    <owl:distinctMembers rdf:parseType="Collection">', // 24
      '      <owl:NamedIndividual rdf:about="#alice"/>', // 25
      '      <owl:NamedIndividual rdf:about="#bob"/>', // 26
      "    </owl:distinctMembers>", // 27
      "  </owl:AllDifferent>", // 28
      "</rdf:RDF>", // 29
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["flow", "function", 1],
        ["Parent", "class", 2],
        ["hasAncestor", "const", 17],
      ]);
    expect(f.refs.map((r) => [r.name, r.line])).toEqual([
      ["Person", 5],
      ["hasChild", 7],
      ["Person", 8],
      ["Mother", 13],
      ["Father", 14],
      ["hasParent", 19],
      ["hasAncestor", 20],
      ["alice", 25],
      ["bob", 26],
    ]);
    expect(f.imports).toEqual([]);
  });

  test("拒绝 .tm21 与 .txt，文案含 OWL，inspect code 收 .owl", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch567-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "people.owl"), MAIN);
      writeFileSync(join(dir, "src", "single.owl"), SINGLE);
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
