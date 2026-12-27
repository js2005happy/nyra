// 第 590 批守卫：代码图谱跨语言第二百步
// VRML（.wrl，本地假仓库）。
// 覆盖：DEF 场景图节点 class、
// 外观资源节点 const、PROTO/
// EXTERNPROTO 名 class、后续
// 同名计引用、USE/ROUTE
// fromNode/toNode/原型实例
// 类型名引用、Inline/
// EXTERNPROTO/ImageTexture/
// AudioClip/MovieTexture/Script
// url MFString 多值与单值
// external 导入边与片段/主干
// 引用、data/javascript 内嵌
// 不建边、通用名/节点类型名
// 未重定义不计/重定义照计、
// 自由文本/Script 源码/接口
// 声明/IS/字段名/事件字段名/
// Anchor url 不误报、无
// #VRML 头/无 ASCII 定义只
// 基名且导入边丢弃、NUL 只
// 基名、同名/跨 kind/基名
// 口径、非 ASCII/纯数字/含
// 点名不登记、损坏/任意
// 文本/空/CRLF/BOM/截断容忍、
// 纯数字基名不登记、大写 .WRL
// 与连字符基名照收、节点类型
// 名大小写敏感、注释不扫描、
// 跨文件定义与无定义引用不
// 断链、状态往返、inspect
// code 收 .wrl、.exr
// （Godot StreamTexture 导入纹理形）与通用 .txt
// 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 VRML97 规范自拟。
const MAIN = [
  "#VRML V2.0 utf8 Bracket scene GhostHeader",
  "PROTO BracketProto [ field SFFloat ghostField 0 exposedField SFVec3f offset 0 0 0 ] { DEF ProtoRoot Transform { children [ Shape { geometry Box { size 1 1 1 } } ] } }",
  'EXTERNPROTO ExternalProto [ exposedField SFVec3f offset ] [ "protos/external_proto.wrl" "https://example.com/protos/mirror_proto.wrl#MirrorProto" ]',
  "DEF BracketRoot Transform {",
  "  children [",
  '    DEF BracketShape Shape { appearance DEF SteelAppearance Appearance { material DEF BrushedSteel Material { diffuseColor 0.8 0.8 0.8 } texture DEF SteelTexture ImageTexture { url [ "textures/steel_albedo.png" "textures/steel_fallback.png" ] } } geometry Box { size 1 1 1 } }',
  "    Shape { appearance USE SteelAppearance geometry Sphere { radius 0.5 } }",
  "    DEF BracketRoot Transform { children [ USE BracketShape ] }",
  "    DEF BracketInstance BracketProto { offset 0 1 0 }",
  "    BracketProto { }",
  "    ExternalProto { }",
  "    MissingProto { }",
  '    DEF ExternalScene Inline { url [ "parts/external_parts.wrl" ] }',
  "    DEF OpenTimer TimeSensor { cycleInterval 2 }",
  "    DEF OpenPath PositionInterpolator { key [ 0 1 ] keyValue [ 0 0 0 0 1 0 ] }",
  '    DEF LogicScript Script { url [ "scripts/logic.js" "javascript:function GhostFn() { return BracketRoot; }" ] field SFString ghostLabel "GhostText" eventIn SFTime ghostTouch }',
  '    Sound { source DEF ClickClip AudioClip { url [ "sounds/click.wav" ] } }',
  '    Shape { appearance Appearance { texture DEF PanelMovie MovieTexture { url [ "movies/panel.mp4" ] } } }',
  '    Text { string [ "GhostText" "BracketRoot" ] fontStyle DEF LabelFont FontStyle { family "SANS" } }',
  "  ]",
  "}",
  "ROUTE OpenTimer.fraction_changed TO OpenPath.set_fraction",
  "ROUTE ExternalScene.translation_changed TO BracketRoot.set_translation",
].join("\n");

const SINGLE = [
  "#VRML V2.0 utf8",
  'DEF OnlyInline Inline { url "only_part.wrl" }',
  'DEF OnlyNode Transform { children [ DEF OnlyShape Shape { appearance Appearance { material DEF OnlyMat Material { } texture ImageTexture { url [ "only_albedo.png" ] } } geometry Box { } } ] }',
  "OnlyProto { }",
].join("\n");

const REJECTION = "只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch590 code graph VRML", () => {
  test("DEF 分 kind、PROTO/EXTERNPROTO 登记、USE/ROUTE/原型实例引用、url MFString 导入边", () => {
    const f = parseFileSymbols("src/bracket.wrl", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["bracket", "function", 1, true],
        ["BracketProto", "class", 2, true],
        ["ProtoRoot", "class", 2, true],
        ["ExternalProto", "class", 3, true],
        ["BracketRoot", "class", 4, true],
        ["BracketShape", "class", 6, true],
        ["SteelAppearance", "const", 6, true],
        ["BrushedSteel", "const", 6, true],
        ["SteelTexture", "const", 6, true],
        ["BracketInstance", "class", 9, true],
        ["ExternalScene", "class", 13, true],
        ["OpenTimer", "class", 14, true],
        ["OpenPath", "class", 15, true],
        ["LogicScript", "class", 16, true],
        ["ClickClip", "const", 17, true],
        ["PanelMovie", "const", 18, true],
        ["LabelFont", "const", 19, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["external_proto", 3, false, "bracket"],
        ["mirror_proto", 3, false, "bracket"],
        ["MirrorProto", 3, false, "bracket"],
        ["steel_albedo", 6, false, "bracket"],
        ["steel_fallback", 6, false, "bracket"],
        ["SteelAppearance", 7, false, "bracket"],
        ["BracketRoot", 8, false, "bracket"],
        ["BracketShape", 8, false, "bracket"],
        ["BracketProto", 9, false, "bracket"],
        ["BracketProto", 10, false, "bracket"],
        ["ExternalProto", 11, false, "bracket"],
        ["MissingProto", 12, false, "bracket"],
        ["external_parts", 13, false, "bracket"],
        ["logic", 16, false, "bracket"],
        ["click", 17, false, "bracket"],
        ["panel", 18, false, "bracket"],
        ["OpenTimer", 22, false, "bracket"],
        ["OpenPath", 22, false, "bracket"],
        ["ExternalScene", 23, false, "bracket"],
        ["BracketRoot", 23, false, "bracket"],
      ]);
    expect(f.imports.map((i) => [
      i.specifier, i.line, i.external, i.resolvedFile,
      i.names.map((n) => n.imported),
    ])).toEqual([
      ["protos/external_proto.wrl", 3, true, null,
        ["external_proto"]],
      ["https://example.com/protos/mirror_proto.wrl#MirrorProto",
        3, true, null, ["mirror_proto"]],
      ["textures/steel_albedo.png", 6, true, null,
        ["steel_albedo"]],
      ["textures/steel_fallback.png", 6, true, null,
        ["steel_fallback"]],
      ["parts/external_parts.wrl", 13, true, null,
        ["external_parts"]],
      ["scripts/logic.js", 16, true, null, ["logic"]],
      ["sounds/click.wav", 17, true, null, ["click"]],
      ["movies/panel.mp4", 18, true, null, ["panel"]],
    ]);
    const single = parseFileSymbols("src/single.wrl", SINGLE);
    expect(single.defs.map((d) => d.name)).toEqual([
      "single", "OnlyInline", "OnlyNode", "OnlyShape",
      "OnlyMat",
    ]);
    expect(single.refs.map((r) => r.name)).toEqual([
      "only_part", "only_albedo", "OnlyProto",
    ]);
    expect(single.imports.map((i) => i.specifier))
      .toEqual(["only_part.wrl", "only_albedo.png"]);
  });

  test("通用名登记定义但引用防污染，节点类型名重定义照计", () => {
    const standard = parseFileSymbols("src/standard.wrl", [
      "#VRML V2.0 utf8",
      "DEF Cube Transform { children [ Shape { geometry Box { } } ] }",
      "DEF Cube Transform { children [ USE Cube ] }",
      "Shape { appearance Appearance { material DEF Material Material { } } }",
      "DEF Scene Group { children [ USE Light ] }",
      'DEF SceneInline Inline { url [ "scene.wrl" ] }',
      "ROUTE Cube.translation_changed TO Scene.set_translation",
    ].join("\n"));
    expect(standard.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["standard", "function"],
        ["Cube", "class"],
        ["Material", "const"],
        ["Scene", "class"],
        ["SceneInline", "class"],
      ]);
    // 同名后续 Cube 与已定义通用名引用照计；
    // 未定义通用名 Light 与通用主干 scene 不计；
    // Material 节点类型名在重定义后照计。
    expect(standard.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["Cube", 3],
        ["Cube", 3],
        ["Material", 4],
        ["Cube", 7],
        ["Scene", 7],
      ]);
    expect(standard.imports.map((i) => [
      i.specifier, i.names.length,
    ])).toEqual([["scene.wrl", 0]]);
    const redefined = parseFileSymbols("src/kw.wrl", [
      "#VRML V2.0 utf8",
      "DEF Transform Transform { children [ DEF RealShape Shape { geometry Box { } } ] }",
      "DEF Group Group { children [ USE RealShape ] }",
    ].join("\n"));
    expect(redefined.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["kw", "function"],
        ["Transform", "class"],
        ["RealShape", "class"],
        ["Group", "class"],
      ]);
    // Transform/Group 节点类型名在重定义后照计。
    expect(redefined.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["Transform", 2],
        ["Group", 3],
        ["RealShape", 3],
      ]);
  });

  test("无 #VRML 头/无 ASCII 定义只基名且导入边丢弃、NUL 只基名、非 ASCII 名不登记", () => {
    const noHeader = parseFileSymbols("src/noheader.wrl",
      "DEF GhostNode Transform { }");
    expect(noHeader.defs.map((d) => d.name))
      .toEqual(["noheader"]);
    expect(noHeader.refs).toEqual([]);
    expect(noHeader.imports).toEqual([]);
    const v1 = parseFileSymbols("src/v1.wrl", [
      "#VRML V1.0 ascii",
      "DEF GhostNode Transform { }",
    ].join("\n"));
    expect(v1.defs.map((d) => d.name)).toEqual(["v1"]);
    const lower = parseFileSymbols("src/lower.wrl", [
      "#vrml V2.0 utf8",
      "DEF GhostNode Transform { }",
    ].join("\n"));
    expect(lower.defs.map((d) => d.name)).toEqual(["lower"]);
    const noDef = parseFileSymbols("src/nodef.wrl", [
      "#VRML V2.0 utf8",
      'Shape { appearance Appearance { texture ImageTexture { url [ "ghost_albedo.png" ] } } }',
      "DEF Cube.001 Box { } USE GhostShape",
      "DEF café123 Transform { } DEF 123node Group { }",
    ].join("\n"));
    expect(noDef.defs.map((d) => d.name)).toEqual(["nodef"]);
    expect(noDef.refs).toEqual([]);
    expect(noDef.imports).toEqual([]);
    const nul = parseFileSymbols("src/nul.wrl",
      MAIN + "\n\0\0");
    expect(nul.defs.map((d) => d.name)).toEqual(["nul"]);
    expect(nul.refs).toEqual([]);
    const unicode = parseFileSymbols("src/u.wrl", [
      "#VRML V2.0 utf8",
      "DEF café123 Transform { } DEF PLAIN1 Group { }",
      "Shape { appearance Appearance { material DEF 123mat Material { } } }",
    ].join("\n"));
    expect(unicode.defs.map((d) => d.name)).toEqual([
      "u", "PLAIN1",
    ]);
    expect(unicode.refs).toEqual([]);
    const baseSame = parseFileSymbols("src/PRODUCT.wrl", [
      "#VRML V2.0 utf8",
      "DEF PRODUCT Transform { } DEF other_part Group { }",
      "Shape { appearance Appearance { material DEF PRODUCT Material { } } }",
      'DEF ProductTexture ImageTexture { url [ "product_albedo.png" ] }',
    ].join("\n"));
    expect(baseSame.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["PRODUCT", "function"],
        ["other_part", "class"],
        ["ProductTexture", "const"],
      ]);
    expect(baseSame.refs.map((r) => r.name))
      .toEqual(["product_albedo"]);
    expect(baseSame.imports.map((i) => i.specifier))
      .toEqual(["product_albedo.png"]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写 .WRL 与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.wrl",
      "not a vrml file\nhello world << <");
    expect(garbage.defs.map((d) => d.name))
      .toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const truncated = parseFileSymbols(
      "src/truncated.wrl",
      MAIN.split("\n").slice(0, 6).join("\n")
        + "\n    DEF Trunc");
    expect(truncated.defs.map((d) => d.name)).toEqual([
      "truncated", "BracketProto", "ProtoRoot",
      "ExternalProto", "BracketRoot", "BracketShape",
      "SteelAppearance", "BrushedSteel", "SteelTexture",
    ]);
    expect(truncated.refs.map((r) => r.name)).toEqual([
      "external_proto", "mirror_proto", "MirrorProto",
      "steel_albedo", "steel_fallback",
    ]);
    const empty = parseFileSymbols("src/empty.wrl", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.wrl",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => d.name)).toEqual(
      parseFileSymbols("src/Crlf.wrl", MAIN)
        .defs.map((d) => d.name));
    expect(crlf.refs).toHaveLength(20);
    const bom = parseFileSymbols("src/bom.wrl",
      "\uFEFF" + SINGLE);
    expect(bom.defs.map((d) => d.name)).toEqual([
      "bom", "OnlyInline", "OnlyNode", "OnlyShape",
      "OnlyMat",
    ]);
    const numeric = parseFileSymbols("src/123.wrl", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("BracketProto");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.WRL", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.wrl", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
    const lowerTypes = parseFileSymbols("src/lowerkw.wrl", [
      "#VRML V2.0 utf8",
      "DEF GhostNode transform { }",
    ].join("\n"));
    // 未知小写类型名仍按自定义节点登记 DEF
    // （容忍口径）；规范节点名大小写敏感
    // 只影响 kind 分档与类型名引用。
    expect(lowerTypes.defs.map((d) => d.name)).toEqual([
      "lowerkw", "GhostNode",
    ]);
    expect(lowerTypes.refs).toEqual([]);
    const commented = parseFileSymbols("src/comment.wrl", [
      "#VRML V2.0 utf8",
      "# DEF GhostNode Transform { } USE GhostNode",
      "DEF RealNode Group { }",
    ].join("\n"));
    expect(commented.defs.map((d) => d.name)).toEqual([
      "comment", "RealNode",
    ]);
    expect(commented.refs).toEqual([]);
    const minified = parseFileSymbols("src/mini.wrl",
      "#VRML V2.0 utf8\n"
        + SINGLE.split("\n").slice(1).join(" "));
    expect(minified.defs.map((d) => [d.name, d.line]))
      .toEqual([
        ["mini", 1],
        ["OnlyInline", 2],
        ["OnlyNode", 2],
        ["OnlyShape", 2],
        ["OnlyMat", 2],
      ]);
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.wrl", [
      "#VRML V2.0 utf8",
      'DEF MainInline Inline { url [ "main_part.wrl" ] }',
      "Shape { appearance Appearance { material DEF SHARED_MAT Material { } } }",
      "Shape { appearance Appearance { material DEF SHARED_MAT Material { } } }",
      "DEF TopNode Transform { children [ MissingProto { } ] }",
      "DEF TopNode Transform { }",
    ].join("\n"));
    graph.upsertFile("lib/other.ttl",
      "@prefix TopNode: <https://example.com/s#> ."
      + " TopNode:item ex:rank ex:TopNode .");
    graph.upsertFile("lib/m1.wrl", SINGLE);
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("TopNode")
      .map((d) => d.file).sort())
      .toEqual(["lib/other.ttl", "src/main.wrl"]);
    expect([...new Set(graph.referencesOf("TopNode")
      .map((r) => r.file))].sort())
      .toEqual(["lib/other.ttl", "src/main.wrl"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.wrl"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("OnlyNode")
      .map((d) => d.file)).toEqual(["lib/m1.wrl"]);
    expect(graph.definitionsOf("SHARED_MAT")
      .map((d) => d.file)).toEqual(["src/main.wrl"]);
    expect([...new Set(graph.referencesOf("SHARED_MAT")
      .map((r) => r.file))]).toEqual(["src/main.wrl"]);
    expect(graph.referencesOf("MissingProto")
      .map((r) => r.file)).toEqual(["src/main.wrl"]);
    expect(graph.importsOf("src/main.wrl")
      .map((i) => i.specifier))
      .toEqual(["main_part.wrl"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("OnlyNode"))
      .toHaveLength(1);
    expect(restored.referencesOf("SHARED_MAT"))
      .toHaveLength(1);
  });

  test("特殊形：跨 kind 同名并存、同 kind 只首个、畸形条目忽略、url 形态", () => {
    const f = parseFileSymbols("src/special.wrl", [
      "#VRML V2.0 utf8",
      "DEF SharedThing Transform { }",
      "DEF SameName Group { } Transform { }",
      "Shape { appearance Appearance { material DEF SameName Material { } } }",
      "PROTO SharedThing [ ] { Group { } }",
      'DEF PctTexture ImageTexture { url [ "textures/steel%20albedo.png" ] }',
      'DEF DupTexture ImageTexture { url [ "textures/steel%20albedo.png" ] }',
      'DEF DataTexture ImageTexture { url [ "data:image/png;base64,iVBORw0KGgo=" ] }',
      'DEF PlainInline Inline { url "plain_part.wrl" }',
      'DEF RemoteInline Inline { url [ "https://example.com/models/remote_part.wrl#RemoteRoot" ] }',
      "DEF SharedThing Group { }",
      'EXTERNPROTO ExtThing [ ] "protos/ext_thing.wrl"',
      "DEF Truncated",
      "ROUTE SharedThing.translation_changed TO",
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["special", "function"],
      ["SharedThing", "class"],
      ["SameName", "class"],
      ["SameName", "const"],
      ["PctTexture", "const"],
      ["DupTexture", "const"],
      ["DataTexture", "const"],
      ["PlainInline", "class"],
      ["RemoteInline", "class"],
      ["ExtThing", "class"],
    ]);
    expect(f.refs.map((r) => r.name)).toEqual([
      "SharedThing",
      "plain_part",
      "remote_part",
      "RemoteRoot",
      "SharedThing",
      "ext_thing",
    ]);
    expect(f.imports.map((i) => [
      i.specifier, i.names.map((n) => n.imported),
    ]).sort()).toEqual([
      ["https://example.com/models/remote_part.wrl#RemoteRoot",
        ["remote_part"]],
      ["plain_part.wrl", ["plain_part"]],
      ["protos/ext_thing.wrl", ["ext_thing"]],
      ["textures/steel%20albedo.png", []],
    ]);
  });

  test("自由文本/接口声明/事件字段名/Anchor url 不误报", () => {
    const f = parseFileSymbols("src/flow.wrl", MAIN);
    const names = [...f.defs, ...f.refs]
      .map((d) => d.name);
    expect(names.some((n) => n.includes("Ghost")
      || n === "ghostField"
      || n === "fraction_changed"
      || n === "set_fraction"
      || n === "translation_changed")).toBe(false);
    const flow = parseFileSymbols("src/flow2.wrl", [
      "#VRML V2.0 utf8",
      'WorldInfo { title "GhostWorld" info [ "GhostInfo" ] }',
      'Anchor { url [ "https://example.com/ghost_page.html" ] children [ DEF FlowNode Transform { } ] }',
      'Text { string [ "GhostText" ] fontStyle DEF FlowFont FontStyle { } }',
      'DEF FlowScript Script { url [ "javascript:function GhostFn() { return FlowNode; }" ] field SFString ghostLabel "GhostLabel" }',
      "DEF FlowRoot Transform { children [ USE FlowNode ] }",
      "# DEF GhostComment Group { } USE GhostComment",
    ].join("\n"));
    expect(flow.defs.map((d) => d.name)).toEqual([
      "flow2", "FlowNode", "FlowFont", "FlowScript",
      "FlowRoot",
    ]);
    expect(flow.refs.map((r) => r.name)).toEqual([
      "FlowNode",
    ]);
    expect(flow.imports).toEqual([]);
    const isFlow = parseFileSymbols("src/flow3.wrl", [
      "#VRML V2.0 utf8",
      "PROTO IsProto [ exposedField SFVec3f offset ] { DEF IsRoot Transform { translation IS offset } }",
      "IsProto { }",
    ].join("\n"));
    expect(isFlow.defs.map((d) => d.name)).toEqual([
      "flow3", "IsProto", "IsRoot",
    ]);
    expect(isFlow.refs.map((r) => r.name)).toEqual([
      "IsProto",
    ]);
  });

  test("拒绝 .tm21 与 .txt，文案含 VRML，inspect code 收 .wrl", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION);
    expect(() => parseFileSymbols("a.x3dv", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.x3db", MAIN))
      .toThrow(CodeGraphError);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch590-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "bracket.wrl"), MAIN);
      writeFileSync(join(dir, "src", "single.wrl"), SINGLE);
      expect(await inspectCode(dir, "bracket"))
        .toContain("bracket");
      expect(await inspectCode(dir, "BracketRoot"))
        .toContain("BracketRoot");
      expect(await inspectCode(dir, "BrushedSteel"))
        .toContain("BrushedSteel");
      expect(await inspectCode(dir, "BracketProto"))
        .toContain("BracketProto");
      expect(await inspectCode(dir, "single"))
        .toContain("single");
      expect(await inspectCode(dir, "OnlyNode"))
        .toContain("OnlyNode");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
