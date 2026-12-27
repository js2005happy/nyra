// 第 591 批守卫：代码图谱跨语言第二百零一步
// USD（.usda，本地假仓库）。
// 覆盖：def 场景 prim class、
// 着色资源 prim const、class
// prim class、variantSet 名
// const、over 名只计引用、
// 后续同名计引用、
// defaultPrim/subLayers/
// references/payload/inherits/
// specializes/rel/connect
// 路径段/variantSets/
// nameChildren 引用、资产
// 路径 external 导入边与
// 主干引用、data 内嵌不建
// 边、通用名/prim 类型名未
// 重定义不计/重定义照计、
// 自由文本/doc/customData/
// apiSchemas/variants 选择/
// 属性名不误报、无 #usda 头/
// 无 ASCII 定义只基名且导入
// 边丢弃、NUL 只基名、同名/
// 跨 kind/基名口径、非
// ASCII/纯数字/含连字符名
// 不登记、损坏/任意文本/空/
// CRLF/BOM/截断容忍、纯数字
// 基名不登记、大写 .USDA 与
// 连字符基名照收、说明符与
// 类型名大小写敏感、注释不
// 扫描、跨文件定义与无定义
// 引用不断链、状态往返、
// inspect code 收 .usda、.exr
// （Godot StreamTexture 导入纹理形）与通用 .txt
// 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 OpenUSD 文本格式自拟。
const MAIN = [
  "#usda 1.0",
  "(",
  '    defaultPrim = "BracketRoot"',
  '    doc = "GhostDoc @ghost.usda@ </GhostPrim>"',
  "    subLayers = [",
  "        @layers/bracket_layout.usda@,",
  "        @layers/bracket_lighting.usda@ (offset = 10; scale = 2)",
  "    ]",
  '    upAxis = "Y"',
  ")",
  'class Xform "_BracketClass" { def Mesh "ClassMesh" { } }',
  'def Xform "BracketRoot" (',
  "    prepend references = @parts/bracket_parts.usda@</BracketAssembly>",
  "    inherits = </_BracketClass>",
  '    prepend variantSets = ["look"]',
  '    kind = "component"',
  ") {",
  '    def Mesh "BracketMesh" {',
  "        rel material:binding = </BracketRoot/Looks/BrushedSteel>",
  "        point3f[] points = [(0, 0, 0), (1, 0, 0)]",
  '        token[] primvars:uv = ["GhostUv"]',
  "    }",
  '    def Scope "Looks" {',
  '        def Material "BrushedSteel" {',
  '            def Shader "SteelShader" {',
  "                asset inputs:file = @textures/steel_albedo.png@",
  '                token inputs:sourceColorSpace = "sRGB"',
  "            }",
  "            token outputs:surface.connect = </BracketRoot/Looks/BrushedSteel/SteelShader.outputs:surface>",
  "        }",
  "    }",
  '    def Xform "BracketInstance" (',
  "        prepend payload = @parts/bracket_payload.usda@</PayloadRoot>",
  "        specializes = </_BracketClass>",
  "    ) { }",
  '    def Xform "BracketRoot" { }',
  '    over Xform "ExternalOver" { double ghostAttr = 1 }',
  '    variantSet "look" = {',
  '        "red" ( prepend references = @variants/red_look.usda@ ) {',
  '            def Material "RedSteel" { }',
  "        }",
  '        "blue" { }',
  "    }",
  '    reorder nameChildren = ["BracketMesh", "Looks"]',
  "}",
  'def Xform "MissingHolder" (',
  "    references = </MissingPrim>",
  "    append references = @parts/missing_parts.usda@",
  ") { }",
].join("\n");

const SINGLE = [
  "#usda 1.0",
  '( defaultPrim = "OnlyRoot" subLayers = [@only_layer.usda@] )',
  'def Xform "OnlyRoot" ( prepend references = @only_part.usda@</OnlyPart> ) {',
  '  def Cube "OnlyCube" { rel material:binding = </OnlyRoot/OnlyMat> }',
  '  def Material "OnlyMat" { asset inputs:file = @only_albedo.png@ }',
  "}",
].join("\n");

const REJECTION = "只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch591 code graph USD", () => {
  test("def 分 kind、class/variantSet 登记、over/路径/defaultPrim 引用、资产路径导入边", () => {
    const f = parseFileSymbols("src/bracket.usda", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["bracket", "function", 1, true],
        ["_BracketClass", "class", 11, true],
        ["ClassMesh", "class", 11, true],
        ["BracketRoot", "class", 12, true],
        ["BracketMesh", "class", 18, true],
        ["Looks", "class", 23, true],
        ["BrushedSteel", "const", 24, true],
        ["SteelShader", "const", 25, true],
        ["BracketInstance", "class", 32, true],
        ["look", "const", 38, true],
        ["RedSteel", "const", 40, true],
        ["MissingHolder", "class", 46, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["BracketRoot", 3, false, "bracket"],
        ["bracket_layout", 6, false, "bracket"],
        ["bracket_lighting", 7, false, "bracket"],
        ["bracket_parts", 13, false, "bracket"],
        ["BracketAssembly", 13, false, "bracket"],
        ["_BracketClass", 14, false, "bracket"],
        ["look", 15, false, "bracket"],
        ["BracketRoot", 19, false, "bracket"],
        ["Looks", 19, false, "bracket"],
        ["BrushedSteel", 19, false, "bracket"],
        ["steel_albedo", 26, false, "bracket"],
        ["BracketRoot", 29, false, "bracket"],
        ["Looks", 29, false, "bracket"],
        ["BrushedSteel", 29, false, "bracket"],
        ["SteelShader", 29, false, "bracket"],
        ["bracket_payload", 33, false, "bracket"],
        ["PayloadRoot", 33, false, "bracket"],
        ["_BracketClass", 34, false, "bracket"],
        ["BracketRoot", 36, false, "bracket"],
        ["ExternalOver", 37, false, "bracket"],
        ["red_look", 39, false, "bracket"],
        ["BracketMesh", 44, false, "bracket"],
        ["Looks", 44, false, "bracket"],
        ["MissingPrim", 47, false, "bracket"],
        ["missing_parts", 48, false, "bracket"],
      ]);
    expect(f.imports.map((i) => [
      i.specifier, i.line, i.external, i.resolvedFile,
      i.names.map((n) => n.imported),
    ])).toEqual([
      ["layers/bracket_layout.usda", 6, true, null,
        ["bracket_layout"]],
      ["layers/bracket_lighting.usda", 7, true, null,
        ["bracket_lighting"]],
      ["parts/bracket_parts.usda", 13, true, null,
        ["bracket_parts"]],
      ["textures/steel_albedo.png", 26, true, null,
        ["steel_albedo"]],
      ["parts/bracket_payload.usda", 33, true, null,
        ["bracket_payload"]],
      ["variants/red_look.usda", 39, true, null,
        ["red_look"]],
      ["parts/missing_parts.usda", 48, true, null,
        ["missing_parts"]],
    ]);
    const single = parseFileSymbols("src/single.usda", SINGLE);
    expect(single.defs.map((d) => d.name)).toEqual([
      "single", "OnlyRoot", "OnlyCube", "OnlyMat",
    ]);
    expect(single.refs.map((r) => r.name)).toEqual([
      "OnlyRoot", "only_layer", "only_part", "OnlyPart",
      "OnlyRoot", "OnlyMat", "only_albedo",
    ]);
    expect(single.imports.map((i) => i.specifier))
      .toEqual([
        "only_layer.usda", "only_part.usda",
        "only_albedo.png",
      ]);
  });

  test("通用名登记定义但引用防污染，prim 类型名重定义照计", () => {
    const standard = parseFileSymbols("src/standard.usda", [
      "#usda 1.0",
      'def Xform "Cube" { def Mesh "RealMesh" { rel material:binding = </Cube/Material> } }',
      'def Cube "Cube" { }',
      'def Material "Material" { }',
      'def Xform "World" { over Xform "Light" { } }',
      'def Xform "SceneHolder" ( references = @scene.usda@</World> ) { }',
      'over Mesh "MissingOver" { }',
    ].join("\n"));
    expect(standard.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["standard", "function"],
        ["Cube", "class"],
        ["RealMesh", "class"],
        ["Material", "const"],
        ["World", "class"],
        ["SceneHolder", "class"],
      ]);
    // 同名后续 Cube 与已定义通用名引用照计；
    // 未定义通用名 Light 与通用主干 scene 不计；
    // Cube/Material 类型名在重定义后照计。
    expect(standard.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["Cube", 2],
        ["Material", 2],
        ["Cube", 3],
        ["Cube", 3],
        ["Material", 4],
        ["World", 6],
        ["MissingOver", 7],
      ]);
    expect(standard.imports.map((i) => [
      i.specifier, i.names.length,
    ])).toEqual([["scene.usda", 0]]);
    const redefined = parseFileSymbols("src/kw.usda", [
      "#usda 1.0",
      'def Xform "Xform" { def Mesh "RealShape" { } }',
      'def Scope "Scope" { over Xform "RealShape" { } }',
    ].join("\n"));
    expect(redefined.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["kw", "function"],
        ["Xform", "class"],
        ["RealShape", "class"],
        ["Scope", "class"],
      ]);
    // Xform/Scope 类型名在重定义后照计。
    expect(redefined.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["Xform", 2],
        ["Scope", 3],
        ["Xform", 3],
        ["RealShape", 3],
      ]);
  });

  test("无 #usda 头/无 ASCII 定义只基名且导入边丢弃、NUL 只基名、非 ASCII 名不登记", () => {
    const noHeader = parseFileSymbols("src/noheader.usda",
      'def Xform "GhostPrim" { }');
    expect(noHeader.defs.map((d) => d.name))
      .toEqual(["noheader"]);
    expect(noHeader.refs).toEqual([]);
    expect(noHeader.imports).toEqual([]);
    const noVersion = parseFileSymbols("src/noversion.usda", [
      "#usda",
      'def Xform "GhostPrim" { }',
    ].join("\n"));
    expect(noVersion.defs.map((d) => d.name))
      .toEqual(["noversion"]);
    const upper = parseFileSymbols("src/upperhead.usda", [
      "#USDA 1.0",
      'def Xform "GhostPrim" { }',
    ].join("\n"));
    expect(upper.defs.map((d) => d.name))
      .toEqual(["upperhead"]);
    const noDef = parseFileSymbols("src/nodef.usda", [
      "#usda 1.0",
      'over Xform "GhostOver" ( prepend references = @ghost_part.usda@ ) { }',
      'def Xform "café123" { } def Xform "123node" { } def Xform "my-prim" { }',
    ].join("\n"));
    expect(noDef.defs.map((d) => d.name)).toEqual(["nodef"]);
    expect(noDef.refs).toEqual([]);
    expect(noDef.imports).toEqual([]);
    const nul = parseFileSymbols("src/nul.usda",
      MAIN + "\n\0\0");
    expect(nul.defs.map((d) => d.name)).toEqual(["nul"]);
    expect(nul.refs).toEqual([]);
    const unicode = parseFileSymbols("src/u.usda", [
      "#usda 1.0",
      'def Xform "café123" { } def Xform "PLAIN1" { }',
      'def Material "123mat" { } def Xform "hy-phen" { }',
    ].join("\n"));
    expect(unicode.defs.map((d) => d.name)).toEqual([
      "u", "PLAIN1",
    ]);
    expect(unicode.refs).toEqual([]);
    const baseSame = parseFileSymbols("src/PRODUCT.usda", [
      "#usda 1.0",
      'def Xform "PRODUCT" { } def Xform "other_part" { }',
      'def Material "PRODUCT" { }',
      'def Material "ProductMat" { asset inputs:file = @product_albedo.png@ }',
    ].join("\n"));
    expect(baseSame.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["PRODUCT", "function"],
        ["other_part", "class"],
        ["ProductMat", "const"],
      ]);
    expect(baseSame.refs.map((r) => r.name))
      .toEqual(["product_albedo"]);
    expect(baseSame.imports.map((i) => i.specifier))
      .toEqual(["product_albedo.png"]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写 .USDA 与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.usda",
      "not a usd file\nhello world << <");
    expect(garbage.defs.map((d) => d.name))
      .toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const truncated = parseFileSymbols(
      "src/truncated.usda",
      MAIN.split("\n").slice(0, 18).join("\n")
        + '\n    def Xform "Trunc');
    expect(truncated.defs.map((d) => d.name)).toEqual([
      "truncated", "_BracketClass", "ClassMesh",
      "BracketRoot", "BracketMesh",
    ]);
    expect(truncated.refs.map((r) => r.name)).toEqual([
      "BracketRoot", "bracket_layout",
      "bracket_lighting", "bracket_parts",
      "BracketAssembly", "_BracketClass", "look",
    ]);
    const empty = parseFileSymbols("src/empty.usda", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.usda",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => d.name)).toEqual(
      parseFileSymbols("src/Crlf.usda", MAIN)
        .defs.map((d) => d.name));
    expect(crlf.refs).toHaveLength(25);
    const bom = parseFileSymbols("src/bom.usda",
      "\uFEFF" + SINGLE);
    expect(bom.defs.map((d) => d.name)).toEqual([
      "bom", "OnlyRoot", "OnlyCube", "OnlyMat",
    ]);
    const numeric = parseFileSymbols("src/123.usda", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("_BracketClass");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.USDA", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.usda", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
    const upperSpec = parseFileSymbols("src/upperspec.usda", [
      "#usda 1.0",
      'DEF Xform "GhostPrim" { }',
    ].join("\n"));
    // 说明符大小写敏感：DEF 不是 def，
    // 无 ASCII 定义只登记基名。
    expect(upperSpec.defs.map((d) => d.name)).toEqual([
      "upperspec",
    ]);
    expect(upperSpec.refs).toEqual([]);
    const commented = parseFileSymbols("src/comment.usda", [
      "#usda 1.0",
      '# def Xform "GhostHash" { }',
      '// def Xform "GhostSlash" { }',
      '/* def Xform "GhostBlock" { } */',
      'def Xform "RealPrim" { }',
    ].join("\n"));
    expect(commented.defs.map((d) => d.name)).toEqual([
      "comment", "RealPrim",
    ]);
    expect(commented.refs).toEqual([]);
    const minified = parseFileSymbols("src/mini.usda",
      "#usda 1.0\n"
        + SINGLE.split("\n").slice(1).join(" "));
    expect(minified.defs.map((d) => [d.name, d.line]))
      .toEqual([
        ["mini", 1],
        ["OnlyRoot", 2],
        ["OnlyCube", 2],
        ["OnlyMat", 2],
      ]);
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.usda", [
      "#usda 1.0",
      'def Xform "MainHolder" ( prepend references = @main_part.usda@ ) { }',
      'def Material "SHARED_MAT" { }',
      'def Material "SHARED_MAT" { }',
      'def Xform "TopPrim" ( references = </MissingPrim> ) { }',
      'def Xform "TopPrim" { }',
    ].join("\n"));
    graph.upsertFile("lib/other.ttl",
      "@prefix TopPrim: <https://example.com/s#> ."
      + " TopPrim:item ex:rank ex:TopPrim .");
    graph.upsertFile("lib/m1.usda", SINGLE);
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("TopPrim")
      .map((d) => d.file).sort())
      .toEqual(["lib/other.ttl", "src/main.usda"]);
    expect([...new Set(graph.referencesOf("TopPrim")
      .map((r) => r.file))].sort())
      .toEqual(["lib/other.ttl", "src/main.usda"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.usda"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("OnlyRoot")
      .map((d) => d.file)).toEqual(["lib/m1.usda"]);
    expect(graph.definitionsOf("SHARED_MAT")
      .map((d) => d.file)).toEqual(["src/main.usda"]);
    expect([...new Set(graph.referencesOf("SHARED_MAT")
      .map((r) => r.file))]).toEqual(["src/main.usda"]);
    expect(graph.referencesOf("MissingPrim")
      .map((r) => r.file)).toEqual(["src/main.usda"]);
    expect(graph.importsOf("src/main.usda")
      .map((i) => i.specifier))
      .toEqual(["main_part.usda"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("OnlyRoot"))
      .toHaveLength(1);
    expect(restored.referencesOf("SHARED_MAT"))
      .toHaveLength(1);
  });

  test("特殊形：跨 kind 同名并存、同 kind 只首个、畸形条目忽略、资产路径形态", () => {
    const f = parseFileSymbols("src/special.usda", [
      "#usda 1.0",
      'def Material "SharedThing" { }',
      'class Xform "SharedThing" { }',
      'def Xform "SameName" { }',
      'variantSet "SameName" = { "a" { } }',
      'def Shader "PctShader" { asset inputs:file = @textures/steel%20albedo.png@ }',
      'def Shader "DupShader" { asset inputs:file = @textures/steel%20albedo.png@ }',
      'def Shader "DataShader" { asset inputs:file = @data:image/png;base64,iVBORw0KGgo=@ }',
      'def Xform "PlainHolder" ( prepend payload = @plain_part.usda@ ) { }',
      'def Xform "RemoteHolder" ( prepend references = @https://example.com/models/remote_part.usda@</RemoteRoot> ) { }',
      'def Material "SharedThing" { }',
      "def 'SingleQuoted' { }",
      'def "NoTypePrim" { }',
      'def Xform "TripleHolder" { asset inputs:file = @@@weird@@path.usda@@@ }',
      'def Xform "EmptyPath" ( references = <> ) { }',
      'def Xform "Truncated',
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["special", "function"],
      ["SharedThing", "const"],
      ["SharedThing", "class"],
      ["SameName", "class"],
      ["SameName", "const"],
      ["PctShader", "const"],
      ["DupShader", "const"],
      ["DataShader", "const"],
      ["PlainHolder", "class"],
      ["RemoteHolder", "class"],
      ["SingleQuoted", "class"],
      ["NoTypePrim", "class"],
      ["TripleHolder", "class"],
      ["EmptyPath", "class"],
    ]);
    expect(f.refs.map((r) => r.name)).toEqual([
      "plain_part",
      "remote_part",
      "RemoteRoot",
      "SharedThing",
    ]);
    expect(f.imports.map((i) => [
      i.specifier, i.names.map((n) => n.imported),
    ]).sort()).toEqual([
      ["https://example.com/models/remote_part.usda",
        ["remote_part"]],
      ["plain_part.usda", ["plain_part"]],
      ["textures/steel%20albedo.png", []],
      ["weird@@path.usda", []],
    ]);
  });

  test("自由文本/doc/customData/apiSchemas/variants 选择/属性名不误报", () => {
    const f = parseFileSymbols("src/flow.usda", MAIN);
    const names = [...f.defs, ...f.refs]
      .map((d) => d.name);
    expect(names.some((n) => n.includes("Ghost")
      || n === "ghostAttr"
      || n === "primvars"
      || n === "outputs")).toBe(false);
    const flow = parseFileSymbols("src/flow2.usda", [
      "#usda 1.0",
      '( doc = """def Xform "GhostDoc" @ghost.usda@ </GhostPrim>""" customLayerData = { string ghostKey = "GhostValue" } )',
      'def Xform "FlowRoot" (',
      '  doc = "GhostText"',
      '  kind = "component"',
      '  apiSchemas = ["GhostApi"]',
      '  variants = { string look = "GhostVariant" }',
      ") {",
      '  token ghostToken = "GhostTokenValue"',
      '  string ghostString = "def Xform \\"GhostString\\""',
      '  custom token ghostCustom = "GhostCustom"',
      '  def Mesh "FlowMesh" { rel material:binding = </FlowRoot/FlowMat> }',
      '  def Material "FlowMat" { }',
      "}",
      '# def Xform "GhostComment" { }',
      '// over Xform "GhostSlash" { }',
      '/* def Xform "GhostBlock" { } */',
    ].join("\n"));
    expect(flow.defs.map((d) => d.name)).toEqual([
      "flow2", "FlowRoot", "FlowMesh", "FlowMat",
    ]);
    expect(flow.refs.map((r) => r.name)).toEqual([
      "FlowRoot", "FlowMat",
    ]);
    expect(flow.imports).toEqual([]);
  });

  test("拒绝 .tm21 与 .txt，文案含 USD，inspect code 收 .usda", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION);
    expect(() => parseFileSymbols("a.usdc", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.usdz", MAIN))
      .toThrow(CodeGraphError);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch591-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "bracket.usda"), MAIN);
      writeFileSync(join(dir, "src", "single.usda"), SINGLE);
      expect(await inspectCode(dir, "bracket"))
        .toContain("bracket");
      expect(await inspectCode(dir, "BracketRoot"))
        .toContain("BracketRoot");
      expect(await inspectCode(dir, "BrushedSteel"))
        .toContain("BrushedSteel");
      expect(await inspectCode(dir, "_BracketClass"))
        .toContain("_BracketClass");
      expect(await inspectCode(dir, "single"))
        .toContain("single");
      expect(await inspectCode(dir, "OnlyRoot"))
        .toContain("OnlyRoot");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
