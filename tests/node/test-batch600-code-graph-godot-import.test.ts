// 第 600 批守卫：代码图谱跨语言第二百一十步
// Godot Import（.import，本地假
// 仓库）。覆盖：节名/importer 值/
// type 值 class、键末段 const、
// res:// 源文件与导入产物路径
// external 导入边与主干引用、键
// 前段/构造名通用名未重定义不计/
// 重定义照计、自由文本/注释/未知
// 节/uid:// 不误报、无特征/无
// ASCII 定义只基名且导入边丢弃、
// NUL 只基名、同名/跨 kind/基名
// 口径、非 ASCII 名不登记定义、
// 损坏/任意文本/空/CRLF/BOM/截断
// 容忍、纯数字基名不登记、大写
// .IMPORT 与连字符基名照收、节名
// 大小写敏感、跨文件定义与无定义
// 引用不断链、状态往返、inspect
// code 收 .import、.spd（光谱功率分布文件形）与通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 Godot 纹理导入配置自拟
// （remap/deps/params 三节）。
const MAIN = [
  "[remap]",
  "",
  'importer="texture"',
  'type="CompressedTexture2D"',
  'uid="uid://fancyicon"',
  'path="res://.godot/imported/fancy_icon.svg-abc123.ctex"',
  'metadata={ "vram_texture": false }',
  "",
  "[deps]",
  "",
  'source_file="res://assets/fancy_icon.svg"',
  'dest_files=["res://.godot/imported/fancy_icon.svg-abc123.ctex"]',
  "",
  "[params]",
  "",
  "compress/mode=0",
  "compress/high_quality=false",
  "mipmaps/generate=false",
  "process/fix_alpha_border=true",
  "process/premult_alpha=false",
].join("\n");

const SINGLE = [
  "[remap]",
  'importer="scene"',
  'type="PackedScene"',
  'path="res://.godot/imported/single_level.glb-xyz.scn"',
  "[deps]",
  'source_file="res://levels/single_level.glb"',
  'dest_files=["res://.godot/imported/single_level.glb-xyz.scn"]',
  "[params]",
  'nodes/root_type="Node3D"',
  'nodes/root_name="SingleLevel"',
].join("\n");

const REJECTION = "只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch600 code graph Godot Import", () => {
  test("实体分 kind、导入主干引用、源文件与产物导入边", () => {
    const f = parseFileSymbols(
      "assets/fancy_icon.svg.import", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["fancy_icon", "function", 1, true],
        ["remap", "class", 1, true],
        ["importer", "const", 3, true],
        ["texture", "class", 3, true],
        ["type", "const", 4, true],
        ["CompressedTexture2D", "class", 4, true],
        ["uid", "const", 5, true],
        ["path", "const", 6, true],
        ["metadata", "const", 7, true],
        ["deps", "class", 9, true],
        ["source_file", "const", 11, true],
        ["dest_files", "const", 12, true],
        ["params", "class", 14, true],
        ["mode", "const", 16, true],
        ["high_quality", "const", 17, true],
        ["generate", "const", 18, true],
        ["fix_alpha_border", "const", 19, true],
        ["premult_alpha", "const", 20, true],
      ]);
    // 键前段（compress/mipmaps/process）
    // 未重定义不计，uid:// 不计，只计
    // 导入主干；dest_files 与 path 同
    // specifier 只首条。
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["fancy_icon", 6, false, "fancy_icon"],
        ["fancy_icon", 11, false, "fancy_icon"],
      ]);
    expect(f.imports.map((i) => [
      i.specifier, i.line, i.external, i.resolvedFile,
      i.names.map((n) => n.imported),
    ])).toEqual([
      ["res://.godot/imported/fancy_icon.svg-abc123.ctex",
        6, true, null, ["fancy_icon"]],
      ["res://assets/fancy_icon.svg", 11, true, null,
        ["fancy_icon"]],
    ]);
    const single = parseFileSymbols(
      "src/single_level.glb.import", SINGLE);
    expect(single.defs.map((d) => d.name)).toEqual([
      "single_level", "remap", "importer", "scene",
      "type", "PackedScene", "path", "deps",
      "source_file", "dest_files", "params",
      "root_type", "root_name",
    ]);
    // 类型形键 root_type 的引号值计引用，
    // root_name 自由文本值不计。
    expect(single.refs.map((r) => r.name)).toEqual([
      "single_level", "single_level", "Node3D",
    ]);
    expect(single.imports).toHaveLength(2);
    const bare = parseFileSymbols(
      "src/bare.import", [
        "[params]",
        "custom/mode_value=MissingValue",
      ].join("\n"));
    expect(bare.defs.map((d) => d.name)).toEqual([
      "bare", "params", "mode_value",
    ]);
    expect(bare.refs.map((r) => r.name)).toEqual([
      "MissingValue",
    ]);
    expect(bare.imports).toEqual([]);
  });

  test("通用名登记定义但引用防污染，重定义照计", () => {
    const standard = parseFileSymbols(
      "src/standard.import", [
        "[remap]",
        'importer="texture"',
        'type="CompressedTexture2D"',
        'path="res://main.ctex"',
        "[deps]",
        'source_file="res://art/texture.png"',
        "[params]",
        "texture/filter_mode=1",
      ].join("\n"));
    expect(standard.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["standard", "function"],
        ["remap", "class"],
        ["importer", "const"],
        ["texture", "class"],
        ["type", "const"],
        ["CompressedTexture2D", "class"],
        ["path", "const"],
        ["deps", "class"],
        ["source_file", "const"],
        ["params", "class"],
        ["filter_mode", "const"],
      ]);
    // 已定义通用名 texture 照计（导入
    // 主干与键前段各一）；通用主干
    // main 未重定义不计、names 为空。
    expect(standard.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["texture", 6],
        ["texture", 8],
      ]);
    expect(standard.imports.map((i) => [
      i.specifier, i.names.map((n) => n.imported),
    ])).toEqual([
      ["res://main.ctex", []],
      ["res://art/texture.png", []],
    ]);
  });

  test("无特征/无 ASCII 定义只基名且导入边丢弃、NUL 只基名、非 ASCII 名不登记", () => {
    const noFeature = parseFileSymbols(
      "src/nofeature.import", [
        "[unknown]",
        'importer="texture"',
        "hello world this is prose",
      ].join("\n"));
    expect(noFeature.defs.map((d) => d.name))
      .toEqual(["nofeature"]);
    expect(noFeature.refs).toEqual([]);
    expect(noFeature.imports).toEqual([]);
    const sectionOnly = parseFileSymbols(
      "src/sectiononly.import", [
        "[params]",
      ].join("\n"));
    // 节名不单独满足定义门控。
    expect(sectionOnly.defs.map((d) => d.name))
      .toEqual(["sectiononly"]);
    expect(sectionOnly.refs).toEqual([]);
    expect(sectionOnly.imports).toEqual([]);
    const unicodeOnly = parseFileSymbols(
      "src/unicodeonly.import", [
        "[remap]",
        'café123="res://art/cafe.png"',
      ].join("\n"));
    expect(unicodeOnly.defs.map((d) => d.name))
      .toEqual(["unicodeonly"]);
    expect(unicodeOnly.refs).toEqual([]);
    expect(unicodeOnly.imports).toEqual([]);
    const nul = parseFileSymbols("src/nul.import",
      MAIN + "\n\0\0");
    expect(nul.defs.map((d) => d.name)).toEqual(["nul"]);
    expect(nul.refs).toEqual([]);
    const unicode = parseFileSymbols("src/u.import", [
      "[remap]",
      'café123="res://art/cafe.png"',
      'importer="fancy_importer"',
      'type="FancyType"',
    ].join("\n"));
    expect(unicode.defs.map((d) => d.name)).toEqual([
      "u", "remap", "importer", "fancy_importer",
      "type", "FancyType",
    ]);
    const baseSame = parseFileSymbols(
      "src/PRODUCT.png.import", [
        "[remap]",
        'importer="PRODUCT"',
        'type="ProductType"',
        'path="res://art/product_main.ctex"',
      ].join("\n"));
    expect(baseSame.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["PRODUCT", "function"],
        ["remap", "class"],
        ["importer", "const"],
        ["type", "const"],
        ["ProductType", "class"],
        ["path", "const"],
      ]);
    expect(baseSame.refs.map((r) => r.name))
      .toEqual(["product_main"]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写 .IMPORT 与连字符基名照收", () => {
    const garbage = parseFileSymbols(
      "src/broken.import",
      "not an import file\nhello world << <");
    expect(garbage.defs.map((d) => d.name))
      .toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const truncated = parseFileSymbols(
      "src/truncated.import", [
        "[remap]",
        'importer="texture"',
        'path="res://art/truncated_main.ctex',
      ].join("\n"));
    expect(truncated.defs.map((d) => d.name)).toEqual([
      "truncated", "remap", "importer", "texture",
      "path",
    ]);
    expect(truncated.refs).toEqual([]);
    expect(truncated.imports).toEqual([]);
    const empty = parseFileSymbols(
      "src/empty.import", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols(
      "src/Crlf.svg.import",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => d.name)).toEqual(
      parseFileSymbols("src/Crlf.svg.import", MAIN)
        .defs.map((d) => d.name));
    expect(crlf.refs).toHaveLength(2);
    const bom = parseFileSymbols(
      "src/bom.glb.import", "\uFEFF" + SINGLE);
    expect(bom.defs.map((d) => d.name)).toEqual([
      "bom", "remap", "importer", "scene", "type",
      "PackedScene", "path", "deps", "source_file",
      "dest_files", "params", "root_type",
      "root_name",
    ]);
    const numeric = parseFileSymbols("src/123.import", [
      "[remap]",
      'importer="texture"',
    ].join("\n"));
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("remap");
    const upper = parseFileSymbols(
      "src/Upper.PNG.IMPORT", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols(
      "src/a-b_c.import", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
    const upperSection = parseFileSymbols(
      "src/uppersection.import", [
        "[Remap]",
        'importer="texture"',
      ].join("\n"));
    // 节名大小写敏感：无特征只基名。
    expect(upperSection.defs.map((d) => d.name)).toEqual([
      "uppersection",
    ]);
    expect(upperSection.refs).toEqual([]);
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("assets/fancy_icon.svg.import", MAIN);
    graph.upsertFile("other/other.png.import", [
      "[remap]",
      'importer="texture"',
      'type="CompressedTexture2D"',
      "[params]",
      "custom/mode_value=MissingValue",
    ].join("\n"));
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("CompressedTexture2D")
      .map((d) => d.file).sort())
      .toEqual([
        "assets/fancy_icon.svg.import",
        "other/other.png.import",
      ]);
    expect(graph.definitionsOf("texture")
      .map((d) => d.file).sort())
      .toEqual([
        "assets/fancy_icon.svg.import",
        "other/other.png.import",
      ]);
    expect(graph.definitionsOf("fancy_icon")
      .map((d) => d.file))
      .toEqual(["assets/fancy_icon.svg.import"]);
    expect(graph.referencesOf("fancy_icon")
      .map((r) => r.file))
      .toEqual([
        "assets/fancy_icon.svg.import",
        "assets/fancy_icon.svg.import",
      ]);
    expect(graph.referencesOf("MissingValue")
      .map((r) => r.file))
      .toEqual(["other/other.png.import"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("texture"))
      .toHaveLength(2);
    expect(restored.definitionsOf("CompressedTexture2D"))
      .toHaveLength(2);
  });

  test("特殊形：跨 kind 同名并存、同 kind 只首个、产物清单、重复 specifier 与片段", () => {
    const f = parseFileSymbols("src/special.import", [
      '; GhostComment importer="ghost"',
      "[remap]",
      'importer="texture"',
      'importer="texture"',
      'type="CompressedTexture2D"',
      "[deps]",
      'source_file="res://art/special_source.png"',
      'dest_files=["res://.godot/imported/special_dest.ctex", "res://.godot/imported/other_dest.ctex#frag"]',
      "[unknown]",
      'GhostKey="res://ghost/ghost_lib.png"',
      "[params]",
      'nodes/root_type="Node3D"',
      "texture=1",
      'editor/description="GhostText MissingThing"',
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["special", "function"],
      ["remap", "class"],
      ["importer", "const"],
      ["texture", "class"],
      ["type", "const"],
      ["CompressedTexture2D", "class"],
      ["deps", "class"],
      ["source_file", "const"],
      ["dest_files", "const"],
      ["params", "class"],
      ["root_type", "const"],
      ["texture", "const"],
      ["description", "const"],
    ]);
    expect(f.refs.map((r) => r.name)).toEqual([
      "importer",
      "texture",
      "special_source",
      "special_dest",
      "other_dest",
      "frag",
      "Node3D",
    ]);
    expect(f.imports.map((i) => [
      i.specifier, i.names.map((n) => n.imported),
    ])).toEqual([
      ["res://art/special_source.png", ["special_source"]],
      ["res://.godot/imported/special_dest.ctex",
        ["special_dest"]],
      ["res://.godot/imported/other_dest.ctex#frag",
        ["other_dest"]],
    ]);
  });

  test("自由文本/注释/未知节/uid:// 不误报", () => {
    const f = parseFileSymbols(
      "assets/fancy_icon.svg.import", MAIN);
    const names = [...f.defs, ...f.refs]
      .map((d) => d.name);
    expect(names.some((n) => n.includes("Ghost")))
      .toBe(false);
    const flow = parseFileSymbols("src/flow.import", [
      "[remap]",
      'importer="texture" ; GhostComment',
      'uid="uid://ghostuid"',
      "[unknown]",
      'GhostKey="res://ghost/ghost_lib.png"',
      "[params]",
      'editor/description="GhostText MissingThing"',
      '# GhostHash importer="ghost"',
    ].join("\n"));
    expect(flow.defs.map((d) => d.name)).toEqual([
      "flow", "remap", "importer", "texture", "uid",
      "params", "description",
    ]);
    expect(flow.refs).toEqual([]);
    expect(flow.imports).toEqual([]);
  });

  test("拒绝 .tm21 与 .txt，文案含 Godot Import，inspect code 收 .import", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION);
    expect(() => parseFileSymbols("a.gd", MAIN))
      .toThrow(CodeGraphError);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch600-"));
    try {
      mkdirSync(join(dir, "assets"), { recursive: true });
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(
        join(dir, "assets", "fancy_icon.svg.import"), MAIN);
      writeFileSync(
        join(dir, "src", "single_level.glb.import"), SINGLE);
      expect(await inspectCode(dir, "fancy_icon"))
        .toContain("fancy_icon");
      expect(await inspectCode(dir, "CompressedTexture2D"))
        .toContain("CompressedTexture2D");
      expect(await inspectCode(dir, "texture"))
        .toContain("texture");
      expect(await inspectCode(dir, "single_level"))
        .toContain("single_level");
      expect(await inspectCode(dir, "PackedScene"))
        .toContain("PackedScene");
      expect(await inspectCode(dir, "source_file"))
        .toContain("source_file");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
