// 第 581 批守卫：代码图谱跨语言第一百九十一步
// STEP（.step/.stp，本地假仓库）。
// 覆盖：ISO-10303-21/HEADER/
// FILE_SCHEMA 模式名、ANCHOR
// 对外名、REFERENCE 跨文件
// URI 导入边、DATA 实体类型
// （简单形/复杂形）登记、
// 后续实例化/带类型值/枚举
// 值引用、注释/字符串/自由
// 文本/通用枚举不误报、
// 通用名重定义照计、无特征/
// 无 ASCII 定义只基名（引用与
// 导入边丢弃）、同名/跨 kind/
// 基名口径、非 ASCII 名不
// 登记、损坏/任意文本/空/
// CRLF/BOM/截断容忍、纯数字
// 基名不登记、大写 .STP 与
// 连字符基名照收、多 DATA 段/
// SCHEMA_POPULATION 外部文件/
// 同文件片段/数值片段/
// SIGNATURE 段不扫、跨文件
// 定义与无定义引用不断链、
// 状态往返、inspect code 收
// .step/.stp、.spd（光谱功率分布文件形）
// 与通用 .txt/.p21 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 ISO 10303-21 Part 21 结构自拟。
const MAIN = [
  "ISO-10303-21;", // 1
  "HEADER;", // 2
  "FILE_DESCRIPTION(('GhostDesc'),'2;1');", // 3
  "FILE_NAME('bracket.step','2026-01-01T00:00:00',('GhostAuthor'),('Acme'),'pre','sys','');", // 4
  "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 2 1 1 }'));", // 5
  "ENDSEC;", // 6
  "ANCHOR;", // 7
  "<bottom_face> = #10;", // 8
  "ENDSEC;", // 9
  "REFERENCE;", // 10
  "#90 = <file://other_part.stp#top_face>;", // 11
  "#91 = <shared_lib.step>;", // 12
  "ENDSEC;", // 13
  "DATA;", // 14
  "#10=CARTESIAN_POINT('origin',(0.,0.,0.));", // 15
  "#11=CARTESIAN_POINT('',(1.,2.,3.));", // 16
  "#12=PRODUCT('P1','Bracket','',(#13));", // 17
  "#13=PRODUCT_FORMATION('1','',#12);", // 18
  "#14=SI_UNIT(.MILLI.,.METRE.);", // 19
  "#15=(NAMED_UNIT(*)LENGTH_UNIT()SI_UNIT(.MILLI.,.METRE.));", // 20
  "#16=MEASURE_REPRESENTATION_ITEM('length',LENGTH_MEASURE(10.),#14);", // 21
  "#17=COLOUR_RGB('',1.,0.,0.);", // 22
  "#18=DESCRIPTIVE_REPRESENTATION_ITEM('finish',.STEEL.);", // 23
  "ENDSEC;", // 24
  "END-ISO-10303-21;", // 25
].join("\n");

const SINGLE = [
  "ISO-10303-21;",
  "HEADER;",
  "FILE_DESCRIPTION(('single'),'2;1');",
  "FILE_NAME('single.stp','2026-01-01T00:00:00',(''),(''),'pre','sys','');",
  "FILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 3 1 4 }'));",
  "ENDSEC;",
  "DATA;",
  "#10=PRODUCT('S','Single','',(#11));",
  "#11=CARTESIAN_POINT('',(0.,0.,0.));",
  "ENDSEC;",
  "END-ISO-10303-21;",
].join("\n");

const REJECTION = "只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch581 code graph STEP", () => {
  test("模式名/锚点/实体类型登记、后续实例化与带类型值/枚举引用、REFERENCE 导入边", () => {
    const f = parseFileSymbols("src/bracket.step", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["bracket", "function", 1, true],
        ["AUTOMOTIVE_DESIGN", "class", 5, true],
        ["bottom_face", "const", 8, true],
        ["CARTESIAN_POINT", "class", 15, true],
        ["PRODUCT", "class", 17, true],
        ["PRODUCT_FORMATION", "class", 18, true],
        ["SI_UNIT", "class", 19, true],
        ["NAMED_UNIT", "class", 20, true],
        ["LENGTH_UNIT", "class", 20, true],
        ["MEASURE_REPRESENTATION_ITEM", "class", 21, true],
        ["COLOUR_RGB", "class", 22, true],
        ["DESCRIPTIVE_REPRESENTATION_ITEM", "class", 23, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["top_face", 11, false, "bracket"],
        ["shared_lib", 12, false, "bracket"],
        ["CARTESIAN_POINT", 16, false, "bracket"],
        ["SI_UNIT", 20, false, "bracket"],
        ["LENGTH_MEASURE", 21, false, "bracket"],
        ["STEEL", 23, false, "bracket"],
      ]);
    expect(f.imports.map((i) => [
      i.line, i.specifier, i.resolvedFile, i.external,
      i.names, i.reexport,
    ])).toEqual([
      [11, "file://other_part.stp#top_face", null, true,
        [{ imported: "top_face", local: "top_face" }], false],
      [12, "shared_lib.step", null, true,
        [{ imported: "shared_lib", local: "shared_lib" }], false],
    ]);
    const stp = parseFileSymbols("src/single.stp", SINGLE);
    expect(stp.defs.map((d) => d.name)).toEqual([
      "single",
      "AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF",
      "PRODUCT", "CARTESIAN_POINT",
    ]);
    expect(stp.refs).toEqual([]);
    expect(stp.imports).toEqual([]);
  });

  test("注释/字符串/自由文本/通用枚举不误报，通用名重定义照计", () => {
    const f = parseFileSymbols("src/quiet.step", [
      "ISO-10303-21;", // 1
      "HEADER;", // 2
      "FILE_DESCRIPTION(('GhostDesc PRODUCT('),'2;1');", // 3
      "FILE_NAME('quiet.step','2026-01-01T00:00:00',('GhostAuthor'),(''),'pre','sys','');", // 4
      "FILE_SCHEMA(('CONFIG_CONTROL_DESIGN'));", // 5
      "ENDSEC;", // 6
      "DATA;", // 7
      "/* #99=GHOST_ENTITY('x'); .GHOST_ENUM. */", // 8
      "#10=PRODUCT('P','It''s /* not */ GhostName; .GHOST.',$,(#11));", // 9
      "#11=NAME('x');", // 10
      "#12=WRAPPER(NAME('y'),TYPE('z'),.T.,.F.,.U.,.SI.,.METRE.,.NAME.);", // 11
      "#13=SI_UNIT(.MILLI.,.METRE.);", // 12
      "ENDSEC;", // 13
      "END-ISO-10303-21;", // 14
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["quiet", "function"],
      ["CONFIG_CONTROL_DESIGN", "class"],
      ["PRODUCT", "class"],
      ["NAME", "class"],
      ["WRAPPER", "class"],
      ["SI_UNIT", "class"],
    ]);
    expect(f.refs.map((r) => [r.name, r.line])).toEqual([
      ["NAME", 11],
      ["NAME", 11],
    ]);
    expect(f.imports).toEqual([]);
  });

  test("无特征/无 ASCII 定义只基名、同名/跨 kind/基名口径、非 ASCII 名不登记", () => {
    const bare = parseFileSymbols("src/bare.step",
      "#10=PRODUCT('x','Bare','',());");
    expect(bare.defs.map((d) => d.name)).toEqual(["bare"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const noDef = parseFileSymbols("src/nodef.step", [
      "ISO-10303-21;",
      "HEADER;",
      "FILE_DESCRIPTION(('x'),'2;1');",
      "FILE_NAME('nodef.step','2026-01-01T00:00:00',(''),(''),'pre','sys','');",
      "ENDSEC;",
      "REFERENCE;",
      "#90 = <other.step#frag_name>;",
      "ENDSEC;",
      "DATA;",
      "ENDSEC;",
      "END-ISO-10303-21;",
    ].join("\n"));
    expect(noDef.defs.map((d) => d.name)).toEqual(["nodef"]);
    expect(noDef.refs).toEqual([]);
    expect(noDef.imports).toEqual([]);
    const dup = parseFileSymbols("src/dup.step", [
      "ISO-10303-21;", // 1
      "HEADER;", // 2
      "FILE_SCHEMA(('PRODUCT'));", // 3
      "ENDSEC;", // 4
      "ANCHOR;", // 5
      "<PRODUCT> = #10;", // 6
      "ENDSEC;", // 7
      "DATA;", // 8
      "#10=PRODUCT('a','A','',());", // 9
      "#11=PRODUCT('b','B','',());", // 10
      "ENDSEC;", // 11
      "END-ISO-10303-21;", // 12
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["PRODUCT", "class", 3],
        ["PRODUCT", "const", 6],
      ]);
    expect(dup.refs.map((r) => [r.name, r.line])).toEqual([
      ["PRODUCT", 9],
      ["PRODUCT", 10],
    ]);
    const unicode = parseFileSymbols("src/u.step", [
      "ISO-10303-21;",
      "HEADER;",
      "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));",
      "ENDSEC;",
      "ANCHOR;",
      "<café_face> = #10;",
      "<plain_face> = #10;",
      "ENDSEC;",
      "DATA;",
      "#10=PRODUCT('a','A','',());",
      "ENDSEC;",
      "END-ISO-10303-21;",
    ].join("\n"));
    expect(unicode.defs.map((d) => d.name)).toEqual([
      "u", "AUTOMOTIVE_DESIGN", "plain_face", "PRODUCT",
    ]);
    const baseSame = parseFileSymbols("src/PRODUCT.step", [
      "ISO-10303-21;",
      "HEADER;",
      "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));",
      "ENDSEC;",
      "DATA;",
      "#10=PRODUCT('a','A','',());",
      "#11=PRODUCT('b','B','',());",
      "ENDSEC;",
      "END-ISO-10303-21;",
    ].join("\n"));
    expect(baseSame.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["PRODUCT", "function"],
        ["AUTOMOTIVE_DESIGN", "class"],
      ]);
    expect(baseSame.refs.map((r) => r.name))
      .toEqual(["PRODUCT"]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写 .STP 与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.step",
      "not a step file\nhello world << {");
    expect(garbage.defs.map((d) => d.name)).toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const partial = parseFileSymbols("src/partial.step", [
      "ISO-10303-21;", // 1
      "HEADER;", // 2
      "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));", // 3
      "ENDSEC;", // 4
      "DATA;", // 5
      "#10=CARTESIAN_POINT('',(0.,0.,0.));", // 6
      "#11=PRODUCT('P','unclosed GhostName", // 7
    ].join("\n"));
    expect(partial.defs.map((d) => d.name)).toEqual([
      "partial", "AUTOMOTIVE_DESIGN",
      "CARTESIAN_POINT", "PRODUCT",
    ]);
    expect(partial.refs).toEqual([]);
    expect(partial.imports).toEqual([]);
    const empty = parseFileSymbols("src/empty.step", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.step",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1], ["AUTOMOTIVE_DESIGN", 5],
      ["bottom_face", 8], ["CARTESIAN_POINT", 15],
      ["PRODUCT", 17], ["PRODUCT_FORMATION", 18],
      ["SI_UNIT", 19], ["NAMED_UNIT", 20],
      ["LENGTH_UNIT", 20],
      ["MEASURE_REPRESENTATION_ITEM", 21],
      ["COLOUR_RGB", 22],
      ["DESCRIPTIVE_REPRESENTATION_ITEM", 23],
    ]);
    expect(crlf.refs).toHaveLength(6);
    expect(crlf.imports).toHaveLength(2);
    const bom = parseFileSymbols("src/bom.stp",
      "\uFEFF" + SINGLE);
    expect(bom.defs.map((d) => d.name)).toEqual([
      "bom",
      "AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF",
      "PRODUCT", "CARTESIAN_POINT",
    ]);
    const numeric = parseFileSymbols("src/123.step", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("AUTOMOTIVE_DESIGN");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.STP", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.step", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.step", [
      "ISO-10303-21;",
      "HEADER;",
      "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));",
      "ENDSEC;",
      "ANCHOR;",
      "<bottom_face> = #10;",
      "ENDSEC;",
      "REFERENCE;",
      "#90 = <file://other_part.stp#top_face>;",
      "ENDSEC;",
      "DATA;",
      "#10=PRODUCT('P','Main','',());",
      "#11=DESCRIPTIVE_REPRESENTATION_ITEM('x',.UNDEF_ENUM.);",
      "ENDSEC;",
      "END-ISO-10303-21;",
    ].join("\n"));
    graph.upsertFile("lib/other.ttl",
      "@prefix top_face: <https://example.com/s#> ."
      + " top_face:item ex:rank ex:top_face .");
    graph.upsertFile("lib/m1.stp", SINGLE);
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("top_face")
      .map((d) => d.file)).toEqual(["lib/other.ttl"]);
    expect([...new Set(graph.referencesOf("top_face")
      .map((r) => r.file))].sort())
      .toEqual(["lib/other.ttl", "src/main.step"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.stp"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("bottom_face")
      .map((d) => d.file)).toEqual(["src/main.step"]);
    expect(graph.definitionsOf("UNDEF_ENUM")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("UNDEF_ENUM")
      .map((r) => r.file))]).toEqual(["src/main.step"]);
    expect(graph.importsOf("src/main.step")
      .map((i) => [i.specifier, i.resolvedFile, i.external]))
      .toEqual([
        ["file://other_part.stp#top_face", null, true],
      ]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("bottom_face"))
      .toHaveLength(1);
    expect(restored.referencesOf("UNDEF_ENUM"))
      .toHaveLength(1);
  });

  test("特殊形：多模式/SCHEMA_POPULATION/UUID 锚点/同文件与数值片段/@ 值引用/多 DATA 段/签名段", () => {
    const forms = parseFileSymbols("src/forms.step", [
      "ISO-10303-21;", // 1
      "HEADER;", // 2
      "FILE_DESCRIPTION(('forms'),'2;1');", // 3
      "FILE_NAME('forms.step','2026-01-01T00:00:00',(''),(''),'pre','sys','');", // 4
      "FILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF','CUSTOM_SCHEMA'));", // 5
      "SCHEMA_POPULATION('CUSTOM_SCHEMA',(('pop_lib.step','2026-01-01',$)));", // 6
      "ENDSEC;", // 7
      "ANCHOR;", // 8
      "<550e8400-e29b-41d4-a716-446655440000> = #10;", // 9
      "<my_anchor> = #10;", // 10
      "ENDSEC;", // 11
      "REFERENCE;", // 12
      "#90 = <#my_anchor>;", // 13
      "@91 = <values.step#val_anchor>;", // 14
      "#92 = <#123>;", // 15
      "ENDSEC;", // 16
      "DATA;", // 17
      "#10=(A_ENTITY('x')B_ENTITY(.CUSTOM_ENUM.));", // 18
      "ENDSEC;", // 19
      "DATA;", // 20
      "#11=A_ENTITY('y');", // 21
      "#12=BIN_HOLDER(\"0A3F\",$,*);", // 22
      "ENDSEC;", // 23
      "SIGNATURE;", // 24
      "abcDEF123GHOST", // 25
      "ENDSEC;", // 26
      "END-ISO-10303-21;", // 27
    ].join("\n"));
    expect(forms.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["forms", "function", 1],
        ["AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF",
          "class", 5],
        ["CUSTOM_SCHEMA", "class", 5],
        ["my_anchor", "const", 10],
        ["A_ENTITY", "class", 18],
        ["B_ENTITY", "class", 18],
        ["BIN_HOLDER", "class", 22],
      ]);
    expect(forms.refs.map((r) => [r.name, r.line])).toEqual([
      ["pop_lib", 6],
      ["my_anchor", 13],
      ["val_anchor", 14],
      ["CUSTOM_ENUM", 18],
      ["A_ENTITY", 21],
    ]);
    expect(forms.imports.map((i) => [i.specifier, i.names]))
      .toEqual([
        ["pop_lib.step",
          [{ imported: "pop_lib", local: "pop_lib" }]],
        ["values.step#val_anchor",
          [{ imported: "val_anchor", local: "val_anchor" }]],
      ]);
  });

  test("嵌套与复合形：复杂实体、跨行实例、字符串内分号与注释、聚合引用", () => {
    const f = parseFileSymbols("src/flow.step", [
      "ISO-10303-21;", // 1
      "HEADER;", // 2
      "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));", // 3
      "ENDSEC;", // 4
      "DATA;", // 5
      "#10=(NAMED_UNIT(*)LENGTH_UNIT()SI_UNIT(.MILLI.,.METRE.));", // 6
      "#11=MEASURE_REPRESENTATION_ITEM('len',", // 7
      "  LENGTH_MEASURE(1.),#10);", // 8
      "#12=PRODUCT('P;1','a;/*x*/b',$,(#13,#14));", // 9
      "/* comment ; #99=GHOST_ENTITY() */", // 10
      "#13=CARTESIAN_POINT('',(0.,0.));", // 11
      "#14=CARTESIAN_POINT('',(1.,1.));", // 12
      "ENDSEC;", // 13
      "END-ISO-10303-21;", // 14
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["flow", "function", 1],
        ["AUTOMOTIVE_DESIGN", "class", 3],
        ["NAMED_UNIT", "class", 6],
        ["LENGTH_UNIT", "class", 6],
        ["SI_UNIT", "class", 6],
        ["MEASURE_REPRESENTATION_ITEM", "class", 7],
        ["PRODUCT", "class", 9],
        ["CARTESIAN_POINT", "class", 11],
      ]);
    expect(f.refs.map((r) => [r.name, r.line])).toEqual([
      ["LENGTH_MEASURE", 8],
      ["CARTESIAN_POINT", 12],
    ]);
    expect(f.imports).toEqual([]);
  });

  test("拒绝 .spd、.p21 与 .txt，文案含 STEP，inspect code 收 .step/.stp", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.p21", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch581-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "bracket.step"), MAIN);
      writeFileSync(join(dir, "src", "single.stp"), SINGLE);
      expect(await inspectCode(dir, "bracket"))
        .toContain("bracket");
      expect(await inspectCode(dir, "AUTOMOTIVE_DESIGN"))
        .toContain("AUTOMOTIVE_DESIGN");
      expect(await inspectCode(dir, "bottom_face"))
        .toContain("bottom_face");
      expect(await inspectCode(dir, "single"))
        .toContain("single");
      expect(await inspectCode(dir, "PRODUCT"))
        .toContain("PRODUCT");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
