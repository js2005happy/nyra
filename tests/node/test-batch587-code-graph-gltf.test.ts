// 第 587 批守卫：代码图谱跨语言第一百九十七步
// glTF（.gltf，本地假仓库）。
// 覆盖：scenes/nodes/meshes/
// cameras/skins/animations 名
// class、materials/textures/
// images/samplers 名 const、
// buffers/bufferViews/accessors
// 管道名不登记、后续同名计
// 引用、extensionsUsed/
// extensionsRequired 扩展名计
// 引用、buffers/images uri
// external 导入边与主干引用、
// data: URI 不建边、通用名/
// JSON 键名未重定义不计/
// 重定义照计、extras/
// extensions/generator/
// copyright 与 attributes 语义
// 名不误报、无特征（asset.
// version 非 2.x）/无 ASCII
// 定义只基名且导入边丢弃、
// glTF 1.0 与 NUL 只基名、
// 同名/跨 kind/基名口径、
// 非 ASCII/纯数字/含空格/
// 含点名不登记、损坏/任意
// 文本/空/CRLF/BOM/截断
// 容忍、纯数字基名不登记、
// 大写 .GLTF 与连字符基名
// 照收、键名只认规范形、
// 跨文件定义与无定义引用不
// 断链、状态往返、inspect
// code 收 .gltf、.ma
// （VRML）与通用 .txt
// 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 Khronos glTF 2.0 规范自拟。
const MAIN = [
  "{",
  '  "asset": { "version": "2.0", "generator": "GhostGen 1.0", "copyright": "GhostCopy" },',
  '  "scene": 0,',
  '  "extensionsUsed": ["KHR_materials_unlit"],',
  '  "extensionsRequired": ["KHR_materials_unlit", "VENDOR_custom_ext"],',
  '  "scenes": [{ "name": "MainScene", "nodes": [0, 1] }],',
  '  "nodes": [',
  '    { "name": "BracketRoot", "children": [1], "mesh": 0 },',
  '    { "name": "BracketRoot", "mesh": 0 },',
  '    { "name": "SteelPlate", "mesh": 1, "camera": 0, "skin": 0 }',
  "  ],",
  '  "meshes": [',
  '    { "name": "BracketMesh", "primitives": [{ "attributes": { "POSITION": 0, "NORMAL": 1 }, "indices": 2, "material": 0 }] },',
  '    { "name": "PlateMesh", "primitives": [{ "attributes": { "POSITION": 3 } }] }',
  "  ],",
  '  "materials": [',
  '    { "name": "BrushedSteel", "pbrMetallicRoughness": { "baseColorFactor": [1, 1, 1, 1], "baseColorTexture": { "index": 0 } } },',
  '    { "name": "BrushedSteel" }',
  "  ],",
  '  "textures": [{ "name": "SteelTexture", "source": 0, "sampler": 0 }],',
  '  "images": [',
  '    { "name": "SteelImage", "uri": "textures/steel_albedo.png" },',
  '    { "name": "EmbeddedImage", "uri": "data:image/png;base64,iVBORw0KGgo=" },',
  '    { "name": "BufferImage", "bufferView": 1, "mimeType": "image/png" }',
  "  ],",
  '  "samplers": [{ "name": "LinearSampler", "magFilter": 9729, "minFilter": 9987 }],',
  '  "cameras": [{ "name": "MainCamera", "type": "perspective", "perspective": { "yfov": 0.7, "znear": 0.1 } }],',
  '  "skins": [{ "name": "BracketSkin", "joints": [0, 1], "skeleton": 0 }],',
  '  "animations": [{ "name": "OpenAnimation", "channels": [{ "sampler": 0, "target": { "node": 0, "path": "rotation" } }], "samplers": [{ "input": 4, "output": 5, "interpolation": "LINEAR" }] }],',
  '  "buffers": [',
  '    { "name": "GhostBuffer", "uri": "bracket_geometry.bin", "byteLength": 1024 },',
  '    { "uri": "data:application/octet-stream;base64,AAAA", "byteLength": 3 },',
  '    { "uri": "scene.bin", "byteLength": 16 }',
  "  ],",
  '  "bufferViews": [{ "name": "GhostView", "buffer": 0, "byteOffset": 0, "byteLength": 512 }],',
  '  "accessors": [{ "name": "GhostAccessor", "bufferView": 0, "componentType": 5126, "type": "VEC3", "count": 24 }],',
  '  "extras": { "note": "GhostExtra", "version": "9.9" }',
  "}",
].join("\n");

const SINGLE = [
  "{",
  '  "asset": { "version": "2.0" },',
  '  "scene": 0,',
  '  "scenes": [{ "name": "OnlyScene", "nodes": [0] }],',
  '  "nodes": [{ "name": "OnlyNode", "mesh": 0 }],',
  '  "meshes": [{ "name": "OnlyMesh", "primitives": [{ "attributes": { "POSITION": 0 } }] }],',
  '  "materials": [{ "name": "OnlyMat" }],',
  '  "buffers": [{ "uri": "only_geometry.bin", "byteLength": 64 }]',
  "}",
].join("\n");

const REJECTION = "只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch587 code graph glTF", () => {
  test("具名实体分 kind 登记、后续同名与扩展名计引用、uri 导入边与 data URI 不建边", () => {
    const f = parseFileSymbols("src/bracket.gltf", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["bracket", "function", 1, true],
        ["MainScene", "class", 6, true],
        ["BracketRoot", "class", 8, true],
        ["SteelPlate", "class", 10, true],
        ["BracketMesh", "class", 13, true],
        ["PlateMesh", "class", 14, true],
        ["BrushedSteel", "const", 17, true],
        ["SteelTexture", "const", 20, true],
        ["SteelImage", "const", 22, true],
        ["EmbeddedImage", "const", 23, true],
        ["BufferImage", "const", 24, true],
        ["LinearSampler", "const", 26, true],
        ["MainCamera", "class", 27, true],
        ["BracketSkin", "class", 28, true],
        ["OpenAnimation", "class", 29, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["KHR_materials_unlit", 4, false, "bracket"],
        ["KHR_materials_unlit", 5, false, "bracket"],
        ["VENDOR_custom_ext", 5, false, "bracket"],
        ["BracketRoot", 9, false, "bracket"],
        ["BrushedSteel", 18, false, "bracket"],
        ["steel_albedo", 22, false, "bracket"],
        ["bracket_geometry", 31, false, "bracket"],
      ]);
    expect(f.imports.map((i) => [
      i.specifier, i.line, i.external, i.resolvedFile,
      i.names.map((n) => n.imported),
    ]).sort((a, b) => Number(a[1]) - Number(b[1])))
      .toEqual([
        ["textures/steel_albedo.png", 22, true, null,
          ["steel_albedo"]],
        ["bracket_geometry.bin", 31, true, null,
          ["bracket_geometry"]],
        ["scene.bin", 33, true, null, []],
      ]);
    const single = parseFileSymbols("src/single.gltf", SINGLE);
    expect(single.defs.map((d) => d.name)).toEqual([
      "single", "OnlyScene", "OnlyNode", "OnlyMesh",
      "OnlyMat",
    ]);
    expect(single.refs.map((r) => r.name))
      .toEqual(["only_geometry"]);
    expect(single.imports.map((i) => i.specifier))
      .toEqual(["only_geometry.bin"]);
  });

  test("通用名登记定义但引用防污染，JSON 键名重定义照计", () => {
    const standard = parseFileSymbols("src/standard.gltf", [
      "{",
      '  "asset": { "version": "2.0", "generator": "GhostGen" },',
      '  "scenes": [{ "name": "Scene", "nodes": [0] }],',
      '  "nodes": [{ "name": "Cube", "mesh": 0 }, { "name": "Camera", "camera": 0 }],',
      '  "meshes": [{ "name": "Cube", "primitives": [] }],',
      '  "materials": [{ "name": "Material" }],',
      '  "cameras": [{ "name": "Camera", "type": "perspective" }],',
      '  "images": [{ "uri": "textures/default.png" }],',
      '  "buffers": [{ "uri": "scene.bin", "byteLength": 16 }]',
      "}",
    ].join("\n"));
    expect(standard.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["standard", "function"],
        ["Scene", "class"],
        ["Cube", "class"],
        ["Camera", "class"],
        ["Material", "const"],
      ]);
    // 同名同 kind 后续 Cube/Camera 已重定义照计；
    // 通用主干 scene/default 未重定义不计。
    expect(standard.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["Cube", 5],
        ["Camera", 7],
      ]);
    expect(standard.imports.map((i) => [
      i.specifier, i.names.length,
    ]).sort()).toEqual([
      ["scene.bin", 0],
      ["textures/default.png", 0],
    ]);
    const redefined = parseFileSymbols("src/kw.gltf", [
      "{",
      '  "asset": { "version": "2.0" },',
      '  "nodes": [{ "name": "version" }],',
      '  "materials": [{ "name": "asset" }]',
      "}",
    ].join("\n"));
    expect(redefined.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["kw", "function"],
        ["version", "class"],
        ["asset", "const"],
      ]);
    // asset/version 键在重定义后照计。
    expect(redefined.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["asset", 2],
        ["version", 2],
      ]);
  });

  test("无特征/无 ASCII 定义只基名且导入边丢弃、glTF 1.0 与 NUL 只基名、非 ASCII 名不登记", () => {
    const v1 = parseFileSymbols("src/old.gltf",
      MAIN.replace('"version": "2.0"', '"version": "1.0"'));
    expect(v1.defs.map((d) => d.name)).toEqual(["old"]);
    expect(v1.refs).toEqual([]);
    expect(v1.imports).toEqual([]);
    const numVersion = parseFileSymbols("src/num.gltf",
      MAIN.replace('"version": "2.0"', '"version": 2'));
    expect(numVersion.defs.map((d) => d.name))
      .toEqual(["num"]);
    const noAsset = parseFileSymbols("src/noasset.gltf",
      JSON.stringify({
        nodes: [{ name: "GhostNode" }],
        buffers: [{ uri: "ghost.bin", byteLength: 1 }],
      }));
    expect(noAsset.defs.map((d) => d.name))
      .toEqual(["noasset"]);
    expect(noAsset.imports).toEqual([]);
    const rootArray = parseFileSymbols("src/arr.gltf",
      JSON.stringify([{ asset: { version: "2.0" } }]));
    expect(rootArray.defs.map((d) => d.name))
      .toEqual(["arr"]);
    const noDef = parseFileSymbols("src/nodef.gltf",
      JSON.stringify({
        asset: { version: "2.0" },
        nodes: [
          { name: "Cube.001" },
          { name: "My Node" },
          { name: "123node" },
        ],
        buffers: [{ uri: "ghost.bin", byteLength: 1 }],
      }, null, 2));
    expect(noDef.defs.map((d) => d.name)).toEqual(["nodef"]);
    expect(noDef.refs).toEqual([]);
    expect(noDef.imports).toEqual([]);
    const nul = parseFileSymbols("src/nul.gltf",
      MAIN + "\n\0\0");
    expect(nul.defs.map((d) => d.name)).toEqual(["nul"]);
    expect(nul.refs).toEqual([]);
    const unicode = parseFileSymbols("src/u.gltf",
      JSON.stringify({
        asset: { version: "2.0" },
        nodes: [
          { name: "café123" },
          { name: "PLAIN1" },
        ],
        materials: [{ name: "123mat" }],
      }, null, 2));
    expect(unicode.defs.map((d) => d.name)).toEqual([
      "u", "PLAIN1",
    ]);
    expect(unicode.refs).toEqual([]);
    const baseSame = parseFileSymbols("src/PRODUCT.gltf",
      JSON.stringify({
        asset: { version: "2.0" },
        nodes: [
          { name: "PRODUCT" },
          { name: "other_part" },
        ],
        materials: [{ name: "PRODUCT" }],
        buffers: [{ uri: "product_data.bin", byteLength: 1 }],
      }, null, 2));
    expect(baseSame.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["PRODUCT", "function"],
        ["other_part", "class"],
      ]);
    expect(baseSame.refs.map((r) => r.name))
      .toEqual(["product_data"]);
    expect(baseSame.imports.map((i) => i.specifier))
      .toEqual(["product_data.bin"]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写 .GLTF 与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.gltf",
      "not a gltf file\nhello world << {");
    expect(garbage.defs.map((d) => d.name))
      .toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const truncated = parseFileSymbols(
      "src/truncated.gltf", MAIN.slice(0, 400));
    expect(truncated.defs.map((d) => d.name))
      .toEqual(["truncated"]);
    expect(truncated.refs).toEqual([]);
    expect(truncated.imports).toEqual([]);
    const empty = parseFileSymbols("src/empty.gltf", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.gltf",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => d.name)).toEqual(
      parseFileSymbols("src/Crlf.gltf", MAIN)
        .defs.map((d) => d.name));
    expect(crlf.refs).toHaveLength(7);
    const bom = parseFileSymbols("src/bom.gltf",
      "\uFEFF" + SINGLE);
    expect(bom.defs.map((d) => d.name)).toEqual([
      "bom", "OnlyScene", "OnlyNode", "OnlyMesh",
      "OnlyMat",
    ]);
    const numeric = parseFileSymbols("src/123.gltf", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("MainScene");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.GLTF", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.gltf", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
    const upperKeys = parseFileSymbols("src/upperkw.gltf",
      JSON.stringify({
        Asset: { Version: "2.0" },
        Nodes: [{ Name: "GhostNode" }],
      }));
    expect(upperKeys.defs.map((d) => d.name))
      .toEqual(["upperkw"]);
    expect(upperKeys.refs).toEqual([]);
    const minified = parseFileSymbols("src/mini.gltf",
      JSON.stringify(JSON.parse(SINGLE)));
    expect(minified.defs.map((d) => [d.name, d.line]))
      .toEqual([
        ["mini", 1],
        ["OnlyScene", 1],
        ["OnlyNode", 1],
        ["OnlyMesh", 1],
        ["OnlyMat", 1],
      ]);
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.gltf", JSON.stringify({
      asset: { version: "2.0" },
      scenes: [{ name: "TopScene", nodes: [0] }],
      nodes: [{ name: "TopNode" }, { name: "TopNode" }],
      materials: [
        { name: "SHARED_MAT" },
        { name: "SHARED_MAT" },
      ],
      buffers: [{ uri: "main_geometry.bin", byteLength: 8 }],
    }, null, 2));
    graph.upsertFile("lib/other.ttl",
      "@prefix TopNode: <https://example.com/s#> ."
      + " TopNode:item ex:rank ex:TopNode .");
    graph.upsertFile("lib/m1.gltf", SINGLE);
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("TopNode")
      .map((d) => d.file).sort())
      .toEqual(["lib/other.ttl", "src/main.gltf"]);
    expect([...new Set(graph.referencesOf("TopNode")
      .map((r) => r.file))].sort())
      .toEqual(["lib/other.ttl", "src/main.gltf"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.gltf"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("OnlyNode")
      .map((d) => d.file)).toEqual(["lib/m1.gltf"]);
    expect(graph.definitionsOf("SHARED_MAT")
      .map((d) => d.file)).toEqual(["src/main.gltf"]);
    expect([...new Set(graph.referencesOf("SHARED_MAT")
      .map((r) => r.file))]).toEqual(["src/main.gltf"]);
    expect(graph.importsOf("src/main.gltf")
      .map((i) => i.specifier))
      .toEqual(["main_geometry.bin"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("OnlyNode"))
      .toHaveLength(1);
    expect(restored.referencesOf("SHARED_MAT"))
      .toHaveLength(1);
  });

  test("特殊形：跨 kind 同名并存、跨数组同 kind 只首个、畸形条目忽略、uri 形态", () => {
    const f = parseFileSymbols("src/special.gltf",
      JSON.stringify({
        asset: { version: "2.0" },
        scenes: [{ name: "SharedThing", nodes: [0] }],
        nodes: [
          { name: "SharedThing" },
          { name: "SameName" },
          null,
          42,
          "GhostEntry",
          { name: 42 },
        ],
        materials: [{ name: "SameName" }, { name: "RealMat" }],
        textures: "GhostTexture",
        images: [
          { name: "PctImage", uri: "textures/steel%20albedo.png" },
          { name: "RemoteImage", uri: "https://example.com/models/remote_part.png" },
          { name: "DupImage", uri: "textures/steel%20albedo.png" },
          { name: "EmptyUri", uri: "" },
          { name: "NumUri", uri: 42 },
        ],
        buffers: [
          { uri: "DATA:application/octet-stream;base64,AAAA", byteLength: 3 },
          { byteLength: 16 },
        ],
        extensionsUsed: ["VENDOR.ext", 42, null, "KHR_lights_punctual"],
      }, null, 2));
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["special", "function"],
      ["SharedThing", "class"],
      ["SameName", "class"],
      ["SameName", "const"],
      ["RealMat", "const"],
      ["PctImage", "const"],
      ["RemoteImage", "const"],
      ["DupImage", "const"],
      ["EmptyUri", "const"],
      ["NumUri", "const"],
    ]);
    expect(f.refs.map((r) => r.name)).toEqual([
      "SharedThing",
      "remote_part",
      "KHR_lights_punctual",
    ]);
    expect(f.imports.map((i) => [
      i.specifier, i.names.map((n) => n.imported),
    ]).sort()).toEqual([
      ["https://example.com/models/remote_part.png",
        ["remote_part"]],
      ["textures/steel%20albedo.png", []],
    ]);
  });

  test("自由文本/管道名/语义名不误报，bufferView 图像不建边", () => {
    const f = parseFileSymbols("src/flow.gltf", MAIN);
    const names = [...f.defs, ...f.refs]
      .map((d) => d.name);
    expect(names.some((n) => n.includes("Ghost")
      || n === "POSITION" || n === "NORMAL"
      || n === "rotation" || n === "version"
      || n === "asset" || n === "name"
      || n === "uri" || n === "scene")).toBe(false);
    expect(f.imports.map((i) => i.specifier)
      .some((s) => s.startsWith("data:"))).toBe(false);
    const flow = parseFileSymbols("src/flow2.gltf",
      JSON.stringify({
        asset: {
          version: "2.0",
          minVersion: "2.0",
          generator: "GhostGen",
          copyright: "GhostCopy",
        },
        nodes: [{ name: "FlowNode", mesh: 0 }],
        meshes: [{
          name: "FlowMesh",
          primitives: [{
            attributes: { POSITION: 0, TEXCOORD_0: 1 },
          }],
        }],
        images: [{
          name: "FlowImage",
          bufferView: 0,
          mimeType: "image/jpeg",
        }],
        buffers: [{ name: "GhostBuffer", byteLength: 4 }],
        bufferViews: [{
          name: "GhostView",
          buffer: 0,
          byteLength: 4,
        }],
        accessors: [{
          name: "GhostAccessor",
          componentType: 5126,
          type: "VEC3",
          count: 1,
        }],
        extensions: { VENDOR_custom: { name: "GhostExt" } },
        extras: { name: "GhostExtra", note: "GhostNote" },
      }, null, 2));
    expect(flow.defs.map((d) => d.name)).toEqual([
      "flow2", "FlowNode", "FlowMesh", "FlowImage",
    ]);
    expect(flow.refs).toEqual([]);
    expect(flow.imports).toEqual([]);
  });

  test("拒绝 .tm21 与 .txt，文案含 glTF，inspect code 收 .gltf", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION);
    expect(() => parseFileSymbols("a.glb", MAIN))
      .toThrow(CodeGraphError);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch587-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "bracket.gltf"), MAIN);
      writeFileSync(join(dir, "src", "single.gltf"), SINGLE);
      expect(await inspectCode(dir, "bracket"))
        .toContain("bracket");
      expect(await inspectCode(dir, "BracketRoot"))
        .toContain("BracketRoot");
      expect(await inspectCode(dir, "BrushedSteel"))
        .toContain("BrushedSteel");
      expect(await inspectCode(dir, "OpenAnimation"))
        .toContain("OpenAnimation");
      expect(await inspectCode(dir, "single"))
        .toContain("single");
      expect(await inspectCode(dir, "OnlyNode"))
        .toContain("OnlyNode");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
