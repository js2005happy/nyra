// 第 583 批守卫：代码图谱跨语言第一百九十三步
// DXF（.dxf，本地假仓库）。
// 覆盖：组码/值成对行与
// HEADER/CLASSES/TABLES/
// BLOCKS/ENTITIES/OBJECTS 段、
// 表条目/块/类/布局/组/属性
// 标签登记、图层/线型/样式/
// 块/标注样式/形/应用引用、
// xref/字体/形文件/图像导入
// 边、自由文本/注释/通用名
// 不误报、通用名异类重定义
// 照计、无特征/无 ASCII 定义/
// 二进制 DXF 只基名（引用与
// 导入丢弃）、同名/跨 kind/
// 基名口径、非 ASCII/匿名/
// xref 依赖名不登记、损坏/
// 任意文本/空/CRLF/BOM/截断
// 容忍、纯数字基名不登记、
// 大写 .DXF 与连字符基名照
// 收、xref 覆盖/形文件条目/
// 词典组与多线样式/未知段与
// 缩略图段忽略/块内嵌套引用、
// 跨文件定义与无定义引用不
// 断链、状态往返、inspect
// code 收 .dxf、.spd（光谱功率分布文件形）与
// 通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 Autodesk DXF Reference 组码对自拟。
const dxf = (...pairs: (string | number)[]) =>
  pairs.join("\n");
const section = (name: string,
  ...body: (string | number)[]) =>
  dxf(0, "SECTION", 2, name, ...body, 0, "ENDSEC");
const table = (name: string,
  ...body: (string | number)[]) =>
  dxf(0, "TABLE", 2, name, 70, 1, ...body, 0, "ENDTAB");

const MAIN = [
  section("HEADER",
    9, "$ACADVER", 1, "AC1032",
    9, "$CLAYER", 8, "A-WALL",
    9, "$CELTYPE", 6, "DASHED",
    9, "$DIMSTYLE", 2, "ARCH_DIM",
    9, "$EXTMIN", 10, "0.0", 20, "0.0"),
  section("CLASSES",
    0, "CLASS", 1, "CUSTOM_ENT",
    2, "AcDbCustomEnt", 3, "MYAPP", 90, 0),
  section("TABLES",
    table("LTYPE",
      0, "LTYPE", 2, "CONTINUOUS", 70, 0,
      3, "Solid line", 72, 65, 73, 0, 40, "0.0",
      0, "LTYPE", 2, "DASHED", 70, 0,
      3, "Dashed GhostDesc", 72, 65, 73, 2,
      40, "0.75", 49, "0.5", 49, "-0.25"),
    table("LAYER",
      0, "LAYER", 2, "0", 70, 0, 62, 7, 6, "CONTINUOUS",
      0, "LAYER", 2, "A-WALL", 70, 0, 62, 1, 6, "DASHED",
      0, "LAYER", 2, "A-DOOR", 70, 0, 62, 2,
      6, "CONTINUOUS"),
    table("STYLE",
      0, "STYLE", 2, "STANDARD", 70, 0,
      40, "0.0", 3, "txt.shx", 4, "",
      0, "STYLE", 2, "TITLE_TXT", 70, 0,
      40, "0.0", 3, "simplex.shx", 4, "bigfont.shx"),
    table("DIMSTYLE",
      0, "DIMSTYLE", 2, "ARCH_DIM", 70, 0,
      3, "GhostPost<>", 40, "1.0"),
    table("BLOCK_RECORD",
      0, "BLOCK_RECORD", 2, "*Model_Space", 70, 0,
      0, "BLOCK_RECORD", 2, "DOOR_BLOCK", 70, 0,
      0, "BLOCK_RECORD", 2, "XREF_BLOCK", 70, 0),
    table("APPID",
      0, "APPID", 2, "MYAPP", 70, 0)),
  section("BLOCKS",
    0, "BLOCK", 8, "0", 2, "*Model_Space", 70, 0,
    10, "0.0", 20, "0.0", 3, "*Model_Space",
    0, "ENDBLK", 8, "0",
    0, "BLOCK", 8, "0", 2, "DOOR_BLOCK", 70, 2,
    10, "0.0", 20, "0.0", 3, "DOOR_BLOCK",
    0, "ATTDEF", 8, "A-DOOR", 10, "0.0", 20, "0.0",
    40, "0.2", 1, "GhostDefault", 3, "GhostPrompt",
    2, "DOOR_TAG", 7, "TITLE_TXT",
    0, "LINE", 8, "A-DOOR", 6, "DASHED",
    10, "0.0", 20, "0.0", 11, "1.0", 21, "1.0",
    0, "ENDBLK", 8, "0",
    0, "BLOCK", 8, "0", 2, "XREF_BLOCK", 70, 4,
    10, "0.0", 20, "0.0", 3, "XREF_BLOCK",
    1, "refs\\site_plan.dwg",
    0, "ENDBLK", 8, "0"),
  section("ENTITIES",
    0, "LINE", 8, "A-WALL", 6, "DASHED",
    10, "0.0", 20, "0.0", 11, "5.0", 21, "0.0",
    0, "INSERT", 8, "A-DOOR", 2, "DOOR_BLOCK",
    10, "1.0", 20, "1.0",
    0, "ATTRIB", 8, "A-DOOR", 10, "1.0", 20, "1.0",
    40, "0.2", 1, "GhostValue", 2, "DOOR_TAG",
    7, "TITLE_TXT",
    0, "INSERT", 8, "A-WALL", 2, "XREF_BLOCK",
    10, "2.0", 20, "2.0",
    0, "TEXT", 8, "A-WALL", 7, "TITLE_TXT",
    10, "0.0", 20, "1.0", 40, "0.3",
    1, "GhostText DOOR_BLOCK",
    0, "MTEXT", 8, "0", 7, "STANDARD",
    10, "0.0", 20, "2.0", 40, "0.3",
    3, "GhostMtext ", 1, "more Ghost",
    999, "GhostComment DOOR_BLOCK",
    0, "DIMENSION", 8, "A-WALL", 2, "*D1",
    10, "0.0", 20, "3.0", 3, "ARCH_DIM", 1, "<>",
    0, "SHAPE", 8, "A-WALL", 2, "ARROW_SHAPE",
    10, "0.0", 20, "4.0",
    0, "CUSTOM_ENT", 8, "A-WALL", 1001, "MYAPP"),
  section("OBJECTS",
    0, "DICTIONARY", 5, "C", 100, "AcDbDictionary",
    3, "ACAD_GROUP", 350, "D", 3, "ACAD_LAYOUT", 350, "E",
    0, "DICTIONARY", 5, "D", 100, "AcDbDictionary",
    3, "WALL_GROUP", 350, "F",
    0, "GROUP", 5, "F", 100, "AcDbGroup",
    300, "GhostGroupDesc", 70, 0, 71, 1, 340, "10",
    0, "LAYOUT", 5, "20", 100, "AcDbLayout",
    1, "Sheet_A", 70, 0, 71, 1,
    0, "IMAGEDEF", 5, "21",
    100, "AcDbRasterImageDef", 90, 0,
    1, "images\\logo_mark.png", 10, "100.0", 20, "50.0"),
  dxf(0, "EOF"),
].join("\n");

const SINGLE = [
  section("TABLES",
    table("LAYER",
      0, "LAYER", 2, "ONLY_LAYER", 70, 0,
      62, 7, 6, "CONTINUOUS")),
  section("ENTITIES",
    0, "LINE", 8, "ONLY_LAYER",
    10, "0.0", 20, "0.0", 11, "1.0", 21, "1.0"),
  dxf(0, "EOF"),
].join("\n");

const REJECTION = "只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch583 code graph DXF", () => {
  test("表/块/类/布局/组登记、引用与 xref/字体/图像导入边", () => {
    const f = parseFileSymbols("src/bracket.dxf", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["bracket", "function", 1, true],
        ["CUSTOM_ENT", "class", 36, true],
        ["CONTINUOUS", "const", 58, true],
        ["DASHED", "const", 72, true],
        ["A-WALL", "const", 108, true],
        ["A-DOOR", "const", 118, true],
        ["STANDARD", "const", 136, true],
        ["TITLE_TXT", "const", 148, true],
        ["ARCH_DIM", "const", 168, true],
        ["DOOR_BLOCK", "class", 192, true],
        ["XREF_BLOCK", "class", 198, true],
        ["MYAPP", "const", 212, true],
        ["DOOR_TAG", "const", 270, true],
        ["WALL_GROUP", "const", 456, true],
        ["Sheet_A", "const", 480, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["A-WALL", 12, false, "bracket"],
        ["DASHED", 16, false, "bracket"],
        ["ARCH_DIM", 20, false, "bracket"],
        ["MYAPP", 40, false, "bracket"],
        ["DASHED", 114, false, "bracket"],
        ["simplex", 154, false, "bracket"],
        ["bigfont", 156, false, "bracket"],
        ["A-DOOR", 258, false, "bracket"],
        ["TITLE_TXT", 272, false, "bracket"],
        ["A-DOOR", 276, false, "bracket"],
        ["DASHED", 278, false, "bracket"],
        ["site_plan", 306, false, "bracket"],
        ["A-WALL", 320, false, "bracket"],
        ["DASHED", 322, false, "bracket"],
        ["A-DOOR", 334, false, "bracket"],
        ["DOOR_BLOCK", 336, false, "bracket"],
        ["A-DOOR", 344, false, "bracket"],
        ["TITLE_TXT", 356, false, "bracket"],
        ["DOOR_TAG", 354, false, "bracket"],
        ["A-WALL", 360, false, "bracket"],
        ["XREF_BLOCK", 362, false, "bracket"],
        ["A-WALL", 370, false, "bracket"],
        ["TITLE_TXT", 372, false, "bracket"],
        ["A-WALL", 402, false, "bracket"],
        ["ARCH_DIM", 410, false, "bracket"],
        ["A-WALL", 416, false, "bracket"],
        ["ARROW_SHAPE", 418, false, "bracket"],
        ["A-WALL", 426, false, "bracket"],
        ["MYAPP", 428, false, "bracket"],
        ["logo_mark", 494, false, "bracket"],
      ]);
    expect(f.imports.map((e) => [
      e.specifier, e.line, e.resolvedFile, e.external,
      e.names, e.reexport,
    ])).toEqual([
      ["txt.shx", 142, null, true, [], false],
      ["simplex.shx", 154, null, true,
        [{ imported: "simplex", local: "simplex" }], false],
      ["bigfont.shx", 156, null, true,
        [{ imported: "bigfont", local: "bigfont" }], false],
      ["refs\\site_plan.dwg", 306, null, true,
        [{ imported: "site_plan", local: "site_plan" }], false],
      ["images\\logo_mark.png", 494, null, true,
        [{ imported: "logo_mark", local: "logo_mark" }], false],
    ]);
    const single = parseFileSymbols("src/single.dxf", SINGLE);
    expect(single.defs.map((d) => d.name)).toEqual([
      "single", "ONLY_LAYER",
    ]);
    expect(single.refs.map((r) => r.name)).toEqual([
      "ONLY_LAYER",
    ]);
    expect(single.imports).toEqual([]);
  });

  test("自由文本/注释/通用名不误报，通用名异类重定义照计", () => {
    const f = parseFileSymbols("src/quiet.dxf", [
      section("TABLES",
        table("LTYPE",
          0, "LTYPE", 2, "CONTINUOUS", 70, 0,
          3, "GhostDesc"),
        table("LAYER",
          0, "LAYER", 2, "0", 70, 0, 6, "CONTINUOUS",
          0, "LAYER", 2, "CONTINUOUS", 70, 0,
          6, "CONTINUOUS",
          0, "LAYER", 2, "Defpoints", 70, 0,
          6, "CONTINUOUS"),
        table("STYLE",
          0, "STYLE", 2, "STANDARD", 70, 0, 3, "txt.shx"),
        table("DIMSTYLE",
          0, "DIMSTYLE", 2, "STANDARD", 70, 0,
          3, "GhostPost"),
        table("BLOCK_RECORD",
          0, "BLOCK_RECORD", 2, "LINE", 70, 0),
        table("APPID",
          0, "APPID", 2, "ACAD", 70, 0)),
      section("ENTITIES",
        0, "LINE", 8, "CONTINUOUS", 6, "CONTINUOUS",
        10, "0.0", 20, "0.0", 11, "1.0", 21, "1.0",
        1001, "ACAD",
        0, "TEXT", 8, "0", 7, "STANDARD",
        10, "0.0", 20, "1.0", 40, "0.3",
        1, "GhostText CONTINUOUS STANDARD",
        0, "DIMENSION", 8, "Defpoints", 2, "*D1",
        3, "STANDARD", 1, "GhostDim",
        0, "INSERT", 8, "0", 2, "LINE",
        10, "0.0", 20, "0.0",
        999, "GhostComment LINE"),
      dxf(0, "EOF"),
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["quiet", "function"],
      ["CONTINUOUS", "const"],
      ["Defpoints", "const"],
      ["STANDARD", "const"],
      ["LINE", "class"],
      ["ACAD", "const"],
    ]);
    // LINE 实体类型（块重定义）、CONTINUOUS 图层与线型
    // （图层异类重定义）、INSERT LINE 照计；STANDARD
    // 文字/标注样式、ACAD 应用、Defpoints 图层不计。
    expect(f.refs.map((r) => r.name)).toEqual([
      "CONTINUOUS", "CONTINUOUS", "CONTINUOUS",
      "CONTINUOUS", "LINE", "CONTINUOUS",
      "CONTINUOUS", "LINE",
    ]);
    expect(f.imports.map((e) => e.specifier))
      .toEqual(["txt.shx"]);
    const names = [...f.defs, ...f.refs].map((d) => d.name);
    expect(names.some((n) => n.includes("Ghost"))).toBe(false);
  });

  test("无特征/无 ASCII 定义/二进制只基名、同名/跨 kind/基名口径、非 ASCII 名不登记", () => {
    const bare = parseFileSymbols("src/bare.dxf",
      "not a dxf\n0\nSECTION\n2\nUNKNOWN\n0\nLINE");
    expect(bare.defs.map((d) => d.name)).toEqual(["bare"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const binary = parseFileSymbols("src/packed.dxf",
      "AutoCAD Binary DXF\r\n\u001a\0" + MAIN);
    expect(binary.defs.map((d) => d.name)).toEqual(["packed"]);
    expect(binary.refs).toEqual([]);
    expect(binary.imports).toEqual([]);
    const noDef = parseFileSymbols("src/nodef.dxf", [
      section("ENTITIES",
        0, "LINE", 8, "WALL_A", 6, "DASHED",
        10, "0.0", 20, "0.0", 11, "1.0", 21, "1.0",
        0, "INSERT", 8, "WALL_A", 2, "GHOST_BLOCK",
        10, "0.0", 20, "0.0"),
      dxf(0, "EOF"),
    ].join("\n"));
    expect(noDef.defs.map((d) => d.name)).toEqual(["nodef"]);
    expect(noDef.refs).toEqual([]);
    expect(noDef.imports).toEqual([]);
    const dup = parseFileSymbols("src/dup.dxf", [
      section("TABLES",
        table("LAYER",
          0, "LAYER", 2, "WALL_A", 70, 0, 6, "CONTINUOUS",
          0, "LAYER", 2, "WALL_A", 70, 0, 6, "CONTINUOUS"),
        table("BLOCK_RECORD",
          0, "BLOCK_RECORD", 2, "WALL_A", 70, 0)),
      section("ENTITIES",
        0, "LINE", 8, "WALL_A",
        10, "0.0", 20, "0.0", 11, "1.0", 21, "1.0"),
      dxf(0, "EOF"),
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind])).toEqual([
      ["dup", "function"],
      ["WALL_A", "const"],
      ["WALL_A", "class"],
    ]);
    expect(dup.refs.map((r) => r.name)).toEqual([
      "WALL_A", "WALL_A",
    ]);
    const unicode = parseFileSymbols("src/u.dxf", [
      section("TABLES",
        table("LAYER",
          0, "LAYER", 2, "café123", 70, 0, 6, "CONTINUOUS",
          0, "LAYER", 2, "xref|WALL", 70, 0,
          6, "CONTINUOUS",
          0, "LAYER", 2, "PLAIN1", 70, 0, 6, "CONTINUOUS"),
        table("BLOCK_RECORD",
          0, "BLOCK_RECORD", 2, "*U1", 70, 0)),
      dxf(0, "EOF"),
    ].join("\n"));
    expect(unicode.defs.map((d) => d.name)).toEqual([
      "u", "PLAIN1",
    ]);
    const baseSame = parseFileSymbols("src/PRODUCT.dxf", [
      section("TABLES",
        table("BLOCK_RECORD",
          0, "BLOCK_RECORD", 2, "PRODUCT", 70, 0),
        table("LAYER",
          0, "LAYER", 2, "PRODUCT", 70, 0,
          6, "CONTINUOUS")),
      section("ENTITIES",
        0, "INSERT", 8, "PRODUCT", 2, "PRODUCT",
        10, "0.0", 20, "0.0"),
      dxf(0, "EOF"),
    ].join("\n"));
    expect(baseSame.defs.map((d) => [d.name, d.kind]))
      .toEqual([["PRODUCT", "function"]]);
    expect(baseSame.refs.map((r) => r.name)).toEqual([
      "PRODUCT", "PRODUCT",
    ]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写 .DXF 与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.dxf",
      "not a dxf file\nhello world << {");
    expect(garbage.defs.map((d) => d.name)).toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const partial = parseFileSymbols("src/partial.dxf",
      SINGLE.split("\n").slice(0, -6).join("\n"));
    expect(partial.defs.map((d) => d.name)).toEqual([
      "partial", "ONLY_LAYER",
    ]);
    const resync = parseFileSymbols("src/resync.dxf",
      SINGLE.replace("0\nLINE", "junk line\n0\nLINE"));
    expect(resync.defs.map((d) => d.name)).toEqual([
      "resync", "ONLY_LAYER",
    ]);
    expect(resync.refs.map((r) => r.name)).toEqual([
      "ONLY_LAYER",
    ]);
    const empty = parseFileSymbols("src/empty.dxf", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.dxf",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => d.name)).toEqual(
      parseFileSymbols("src/Crlf.dxf", MAIN)
        .defs.map((d) => d.name));
    expect(crlf.refs).toHaveLength(30);
    expect(crlf.imports).toHaveLength(5);
    const bom = parseFileSymbols("src/bom.dxf",
      "\uFEFF" + SINGLE);
    expect(bom.defs.map((d) => d.name)).toEqual([
      "bom", "ONLY_LAYER",
    ]);
    const numeric = parseFileSymbols("src/123.dxf", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("CUSTOM_ENT");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.DXF", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.dxf", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.dxf", [
      section("TABLES",
        table("LAYER",
          0, "LAYER", 2, "WALL_A", 70, 0, 6, "CONTINUOUS")),
      section("BLOCKS",
        0, "BLOCK", 8, "0", 2, "XREF_A", 70, 4,
        10, "0.0", 20, "0.0", 3, "XREF_A",
        1, "refs\\top_face.dwg",
        0, "ENDBLK", 8, "0"),
      section("ENTITIES",
        0, "INSERT", 8, "WALL_A", 2, "top_face",
        10, "0.0", 20, "0.0",
        0, "INSERT", 8, "WALL_A", 2, "UNDEF_BLOCK",
        10, "1.0", 20, "1.0"),
      dxf(0, "EOF"),
    ].join("\n"));
    graph.upsertFile("lib/other.ttl",
      "@prefix top_face: <https://example.com/s#> ."
      + " top_face:item ex:rank ex:top_face .");
    graph.upsertFile("lib/m1.dxf", SINGLE);
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("top_face")
      .map((d) => d.file)).toEqual(["lib/other.ttl"]);
    expect([...new Set(graph.referencesOf("top_face")
      .map((r) => r.file))].sort())
      .toEqual(["lib/other.ttl", "src/main.dxf"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.dxf"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("WALL_A")
      .map((d) => d.file)).toEqual(["src/main.dxf"]);
    expect(graph.definitionsOf("UNDEF_BLOCK")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("UNDEF_BLOCK")
      .map((r) => r.file))]).toEqual(["src/main.dxf"]);
    expect(graph.importsOf("src/main.dxf")
      .map((e) => [e.specifier, e.resolvedFile, e.external]))
      .toEqual([["refs\\top_face.dwg", null, true]]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("WALL_A")).toHaveLength(1);
    expect(restored.referencesOf("UNDEF_BLOCK"))
      .toHaveLength(1);
  });

  test("特殊形：xref 覆盖/形文件条目/词典多线样式/HEADER 当前样式/标注与形引用", () => {
    const f = parseFileSymbols("src/special.dxf", [
      section("HEADER",
        9, "$CMLSTYLE", 2, "WALL_MLINE",
        9, "$CLAYER", 8, "0"),
      section("TABLES",
        table("STYLE",
          0, "STYLE", 2, "LTYPE_SHAPES", 70, 1,
          40, "0.0", 3, "ltypeshp.shx", 4, ""),
        table("LAYER",
          0, "LAYER", 2, "WALL_A", 70, 0, 6, "CONTINUOUS")),
      section("BLOCKS",
        0, "BLOCK", 8, "0", 2, "OVERLAY_A", 70, 8,
        10, "0.0", 20, "0.0", 3, "OVERLAY_A",
        1, "overlay.dxf",
        0, "ENDBLK", 8, "0"),
      section("ENTITIES",
        0, "MLINE", 8, "WALL_A", 2, "WALL_MLINE",
        10, "0.0", 20, "0.0",
        0, "LEADER", 8, "WALL_A", 3, "ARCH_DIM",
        10, "0.0", 20, "1.0",
        0, "SHAPE", 8, "WALL_A", 2, "ARROW_SHAPE",
        10, "0.0", 20, "2.0"),
      section("OBJECTS",
        0, "DICTIONARY", 5, "C", 100, "AcDbDictionary",
        3, "ACAD_MLINESTYLE", 350, "D",
        0, "DICTIONARY", 5, "D", 100, "AcDbDictionary",
        3, "WALL_MLINE", 350, "E",
        0, "MLINESTYLE", 5, "E", 100, "AcDbMlineStyle",
        2, "WALL_MLINE", 70, 0, 3, "GhostMlineDesc"),
      dxf(0, "EOF"),
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["special", "function"],
      ["LTYPE_SHAPES", "const"],
      ["WALL_A", "const"],
      ["OVERLAY_A", "class"],
      ["WALL_MLINE", "const"],
    ]);
    expect(f.refs.map((r) => r.name)).toEqual([
      "WALL_MLINE", "ltypeshp", "overlay",
      "WALL_A", "WALL_MLINE",
      "WALL_A", "ARCH_DIM",
      "WALL_A", "ARROW_SHAPE",
    ]);
    expect(f.imports.map((e) => e.specifier)).toEqual([
      "ltypeshp.shx", "overlay.dxf",
    ]);
  });

  test("嵌套与复合形：块内 INSERT/属性、未知段与缩略图段忽略、词典未解析键不登记", () => {
    const f = parseFileSymbols("src/flow.dxf", [
      section("TABLES",
        table("LAYER",
          0, "LAYER", 2, "WALL_A", 70, 0, 6, "CONTINUOUS"),
        table("BLOCK_RECORD",
          0, "BLOCK_RECORD", 2, "INNER_A", 70, 0,
          0, "BLOCK_RECORD", 2, "OUTER_A", 70, 0)),
      section("BLOCKS",
        0, "BLOCK", 8, "0", 2, "INNER_A", 70, 0,
        10, "0.0", 20, "0.0", 3, "INNER_A",
        0, "LINE", 8, "WALL_A",
        10, "0.0", 20, "0.0", 11, "1.0", 21, "1.0",
        0, "ENDBLK", 8, "0", 2, "INNER_A",
        0, "BLOCK", 8, "0", 2, "OUTER_A", 70, 2,
        10, "0.0", 20, "0.0", 3, "OUTER_A",
        0, "INSERT", 8, "WALL_A", 2, "INNER_A",
        10, "0.0", 20, "0.0",
        0, "ATTDEF", 8, "WALL_A", 10, "0.0", 20, "0.0",
        40, "0.2", 1, "GhostDefault", 3, "GhostPrompt",
        2, "OUTER_TAG",
        0, "ENDBLK", 8, "0"),
      section("ENTITIES",
        0, "INSERT", 8, "WALL_A", 2, "OUTER_A",
        10, "0.0", 20, "0.0"),
      section("OBJECTS",
        0, "DICTIONARY", 5, "C", 100, "AcDbDictionary",
        3, "GHOST_KEY", 350, "ZZ",
        3, "ACAD_GROUP", 350, "D"),
      section("THUMBNAILIMAGE",
        90, 1234, 310, "474946383961"),
      dxf(0, "SECTION", 2, "UNKNOWN",
        0, "LINE", 8, "GHOST_LAYER", 0, "ENDSEC"),
      dxf(0, "EOF"),
    ].join("\n"));
    expect(f.defs.map((d) => d.name)).toEqual([
      "flow", "WALL_A", "INNER_A", "OUTER_A", "OUTER_TAG",
    ]);
    expect(f.refs.map((r) => r.name)).toEqual([
      "WALL_A", "WALL_A", "INNER_A", "WALL_A",
      "WALL_A", "OUTER_A",
    ]);
    expect(f.imports).toEqual([]);
    const names = [...f.defs, ...f.refs].map((d) => d.name);
    expect(names.some((n) => n.includes("Ghost")
      || n.includes("GHOST"))).toBe(false);
  });

  test("拒绝 .tm21 与 .txt，文案含 DXF，inspect code 收 .dxf", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch583-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "bracket.dxf"), MAIN);
      writeFileSync(join(dir, "src", "single.dxf"), SINGLE);
      expect(await inspectCode(dir, "bracket"))
        .toContain("bracket");
      expect(await inspectCode(dir, "DOOR_BLOCK"))
        .toContain("DOOR_BLOCK");
      expect(await inspectCode(dir, "A-WALL"))
        .toContain("A-WALL");
      expect(await inspectCode(dir, "single"))
        .toContain("single");
      expect(await inspectCode(dir, "ONLY_LAYER"))
        .toContain("ONLY_LAYER");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
