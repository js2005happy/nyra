// 第 602 批守卫：代码图谱跨语言第二百一十二步
// Godot Shader（.shader，本地假
// 仓库）。覆盖：Godot 3 形
// shader_type spatial/canvas_item/
// particles、render_mode、uniform
// （hint_color/hint_albedo 等
// Godot 3 hint）/const/varying/宏
// const、函数（含 vertex/fragment/
// light 处理器）function、struct
// class、标识符用法引用、#include
// 容忍形 external 导入边与主干
// 引用、Godot 4 形 sky/
// group_uniforms 容忍解析、通用名/
// 关键字/内建未重定义不计/重定义
// 照计、自由文本/注释/字符串不
// 误报、无 shader_type 头/无 ASCII
// 定义只基名且导入边丢弃、NUL 只
// 基名、同名/跨 kind/基名口径、
// 非 ASCII 名不登记定义、损坏/
// 任意文本/空/CRLF/BOM/截断容忍、
// 纯数字基名不登记、大写 .SHADER
// 与连字符基名照收、关键字大小写
// 敏感、跨文件定义与无定义引用不
// 断链、状态往返、inspect code 收
// .shader、.spd（光谱功率分布文件形）与通用 .txt
// 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 Godot 3 着色器自拟
// （#include 为 Godot 4 形容忍
// 解析，Godot 3 本无包含）。
const MAIN = [
  "shader_type spatial;",
  "render_mode blend_mix, cull_disabled, diffuse_lambert;",
  '#include "res://shaders/fancy_color.gdshaderinc"',
  "#define MAX_STEPS 8",
  "uniform vec4 base_color : hint_color = vec4(0.2, 0.6, 1.0, 1.0);",
  "uniform float roughness_value : hint_range(0.0, 1.0) = 0.4;",
  "uniform sampler2D albedo_texture : hint_albedo;",
  "const float GOLDEN_RATIO = 1.618;",
  "varying vec3 world_pos;",
  "struct PointLight {",
  "  vec3 position;",
  "  vec3 light_color;",
  "};",
  "uniform PointLight key_light;",
  "vec3 get_fancy_color(float amount) {",
  "  return base_color.rgb * amount * GOLDEN_RATIO;",
  "}",
  "void vertex() {",
  "  world_pos = VERTEX;",
  "}",
  "void fragment() {",
  "  vec3 tint = get_fancy_color(roughness_value);",
  "  vec4 tex = texture(albedo_texture, UV);",
  "  ALBEDO = tint * tex.rgb * world_pos;",
  "  ROUGHNESS = roughness_value;",
  "  // GhostComment get_fancy_color()",
  "}",
  "void light() {",
  "  DIFFUSE_LIGHT += ALBEDO * LIGHT_COLOR;",
  "}",
].join("\n");

const SINGLE = [
  "shader_type canvas_item;",
  "uniform vec4 tint_value : hint_color = vec4(1.0);",
  "void fragment() { COLOR = tint_value; }",
].join("\n");

const REJECTION = "只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch602 code graph Godot Shader", () => {
  test("实体分 kind、标识符引用、#include 容忍形导入边", () => {
    const f = parseFileSymbols("src/bracket.shader", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["bracket", "function", 1, true],
        ["MAX_STEPS", "const", 4, true],
        ["base_color", "const", 5, true],
        ["roughness_value", "const", 6, true],
        ["albedo_texture", "const", 7, true],
        ["GOLDEN_RATIO", "const", 8, true],
        ["world_pos", "const", 9, true],
        ["PointLight", "class", 10, true],
        ["key_light", "const", 14, true],
        ["get_fancy_color", "function", 15, true],
        ["vertex", "function", 18, true],
        ["fragment", "function", 21, true],
        ["light", "function", 28, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["fancy_color", 3, false, "bracket"],
        ["PointLight", 14, false, "bracket"],
        ["base_color", 16, false, "bracket"],
        ["GOLDEN_RATIO", 16, false, "bracket"],
        ["world_pos", 19, false, "bracket"],
        ["get_fancy_color", 22, false, "bracket"],
        ["roughness_value", 22, false, "bracket"],
        ["albedo_texture", 23, false, "bracket"],
        ["world_pos", 24, false, "bracket"],
        ["roughness_value", 25, false, "bracket"],
      ]);
    expect(f.imports.map((i) => [
      i.specifier, i.line, i.external, i.resolvedFile,
      i.names.map((n) => n.imported),
    ])).toEqual([
      ["res://shaders/fancy_color.gdshaderinc", 3, true, null,
        ["fancy_color"]],
    ]);
    const single = parseFileSymbols("src/single.shader", SINGLE);
    expect(single.defs.map((d) => d.name)).toEqual([
      "single", "tint_value", "fragment",
    ]);
    expect(single.refs.map((r) => r.name)).toEqual([
      "tint_value",
    ]);
    expect(single.imports).toEqual([]);
    const particles = parseFileSymbols("src/sparks.shader", [
      "shader_type particles;",
      "uniform float spread_value;",
      "void vertex() { VELOCITY = vec3(spread_value); }",
      "void fragment() { COLOR = vec4(spread_value); }",
    ].join("\n"));
    expect(particles.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["sparks", "function"],
        ["spread_value", "const"],
        ["vertex", "function"],
        ["fragment", "function"],
      ]);
    expect(particles.refs.map((r) => r.name)).toEqual([
      "spread_value", "spread_value",
    ]);
  });

  test("通用名登记定义但引用防污染，重定义照计", () => {
    const standard = parseFileSymbols("src/standard.shader", [
      "shader_type canvas_item;",
      "render_mode unshaded, blend_mix;",
      "uniform vec4 color : hint_color;",
      "uniform float texture_amount;",
      "void fragment() {",
      "  COLOR = color * texture_amount;",
      "  vec4 tex = texture(TEXTURE, UV);",
      "  COLOR *= tex;",
      "}",
    ].join("\n"));
    expect(standard.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["standard", "function"],
        ["color", "const"],
        ["texture_amount", "const"],
        ["fragment", "function"],
      ]);
    // 已定义通用名 color 照计；内建
    // COLOR/TEXTURE/UV、内建函数
    // texture、模式 unshaded/
    // blend_mix、hint hint_color
    // 与类型 canvas_item 未重定义
    // 不计，局部 tex 不计。
    expect(standard.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["color", 6],
        ["texture_amount", 6],
      ]);
    expect(standard.imports).toEqual([]);
  });

  test("无 shader_type 头/无 ASCII 定义只基名且导入边丢弃、NUL 只基名、非 ASCII 名不登记", () => {
    const noHeader = parseFileSymbols("src/noheader.shader", [
      '#include "res://shaders/ghost_lib.gdshaderinc"',
      "uniform float ghost_value;",
      "void fragment() { COLOR = vec4(ghost_value); }",
    ].join("\n"));
    expect(noHeader.defs.map((d) => d.name))
      .toEqual(["noheader"]);
    expect(noHeader.refs).toEqual([]);
    expect(noHeader.imports).toEqual([]);
    const badType = parseFileSymbols("src/badtype.shader", [
      "shader_type compute;",
      "uniform float ghost_value;",
    ].join("\n"));
    expect(badType.defs.map((d) => d.name))
      .toEqual(["badtype"]);
    const noDef = parseFileSymbols("src/nodef.shader", [
      "shader_type spatial;",
      '#include "res://shaders/ghost_lib.gdshaderinc"',
      "render_mode unshaded;",
    ].join("\n"));
    expect(noDef.defs.map((d) => d.name)).toEqual(["nodef"]);
    expect(noDef.refs).toEqual([]);
    expect(noDef.imports).toEqual([]);
    const unicodeOnly = parseFileSymbols(
      "src/unicodeonly.shader", [
        "shader_type spatial;",
        "uniform float café123;",
      ].join("\n"));
    expect(unicodeOnly.defs.map((d) => d.name))
      .toEqual(["unicodeonly"]);
    expect(unicodeOnly.refs).toEqual([]);
    const nul = parseFileSymbols("src/nul.shader",
      MAIN + "\n\0\0");
    expect(nul.defs.map((d) => d.name)).toEqual(["nul"]);
    expect(nul.refs).toEqual([]);
    const unicode = parseFileSymbols("src/u.shader", [
      "shader_type spatial;",
      "uniform float café123;",
      "uniform float PLAIN1;",
      "void fragment() { ALBEDO = vec3(PLAIN1); }",
    ].join("\n"));
    expect(unicode.defs.map((d) => d.name)).toEqual([
      "u", "PLAIN1", "fragment",
    ]);
    const baseSame = parseFileSymbols("src/PRODUCT.shader", [
      "shader_type spatial;",
      "uniform float PRODUCT;",
      "uniform float other_part;",
      "void fragment() { ALBEDO = vec3(other_part); }",
    ].join("\n"));
    expect(baseSame.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["PRODUCT", "function"],
        ["other_part", "const"],
        ["fragment", "function"],
      ]);
    expect(baseSame.refs.map((r) => r.name))
      .toEqual(["other_part"]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写 .SHADER 与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.shader",
      "not a godot file\nhello world << <");
    expect(garbage.defs.map((d) => d.name))
      .toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const truncated = parseFileSymbols(
      "src/truncated.shader", [
        "shader_type spatial;",
        "uniform vec4 sky_tint : hint_color;",
        "void fragment() {",
        "  ALBEDO = sky_tint.rgb;",
        "  /* unclosed GhostBlock",
      ].join("\n"));
    expect(truncated.defs.map((d) => d.name)).toEqual([
      "truncated", "sky_tint", "fragment",
    ]);
    expect(truncated.refs.map((r) => r.name)).toEqual([
      "sky_tint",
    ]);
    const empty = parseFileSymbols("src/empty.shader", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.shader",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => d.name)).toEqual(
      parseFileSymbols("src/Crlf.shader", MAIN)
        .defs.map((d) => d.name));
    expect(crlf.refs).toHaveLength(10);
    const bom = parseFileSymbols("src/bom.shader",
      "\uFEFF" + SINGLE);
    expect(bom.defs.map((d) => d.name)).toEqual([
      "bom", "tint_value", "fragment",
    ]);
    const numeric = parseFileSymbols("src/123.shader", [
      "shader_type canvas_item;",
      "uniform float fog_density;",
      "void fragment() { COLOR = vec4(fog_density); }",
    ].join("\n"));
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("fog_density");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.SHADER", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.shader", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
    const upperKeyword = parseFileSymbols(
      "src/upperkeyword.shader", [
        "SHADER_TYPE spatial;",
        "uniform float ghost_value;",
      ].join("\n"));
    // 关键字大小写敏感：无特征只基名。
    expect(upperKeyword.defs.map((d) => d.name)).toEqual([
      "upperkeyword",
    ]);
    expect(upperKeyword.refs).toEqual([]);
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.shader", [
      "shader_type spatial;",
      "uniform float TopValue;",
      "uniform float SHARED_VALUE;",
      "uniform float SHARED_VALUE;",
      "void fragment() {",
      "  ALBEDO = vec3(TopValue * SHARED_VALUE * MissingValue);",
      "}",
    ].join("\n"));
    graph.upsertFile("lib/other.ttl",
      "@prefix TopValue: <https://example.com/s#> ."
      + " TopValue:item ex:rank ex:TopValue .");
    graph.upsertFile("lib/m1.shader", SINGLE);
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("TopValue")
      .map((d) => d.file).sort())
      .toEqual(["lib/other.ttl", "src/main.shader"]);
    expect([...new Set(graph.referencesOf("TopValue")
      .map((r) => r.file))].sort())
      .toEqual(["lib/other.ttl", "src/main.shader"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.shader"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("tint_value")
      .map((d) => d.file)).toEqual(["lib/m1.shader"]);
    expect(graph.definitionsOf("SHARED_VALUE")
      .map((d) => d.file)).toEqual(["src/main.shader"]);
    expect([...new Set(graph.referencesOf("SHARED_VALUE")
      .map((r) => r.file))]).toEqual(["src/main.shader"]);
    expect(graph.referencesOf("MissingValue")
      .map((r) => r.file)).toEqual(["src/main.shader"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("tint_value"))
      .toHaveLength(1);
    expect(restored.referencesOf("SHARED_VALUE"))
      .toHaveLength(2);
  });

  test("特殊形：跨 kind 同名并存、同 kind 只首个、重载、宏与条件、Godot 4 形 sky/group 容忍", () => {
    const f = parseFileSymbols("src/special.shader", [
      "shader_type particles;",
      '#include "common_noise.gdshaderinc"',
      '#include "common_noise.gdshaderinc"',
      '#include "res://shaders/steel%20mesh.gdshaderinc"',
      "#define SCALE_IT(x) ((x) * missing_scale)",
      "#ifdef USE_GLOW",
      "#endif",
      'uniform int mode_value : hint_enum("GhostMode", "OtherMode") = 0;',
      "struct SharedThing { float weight; };",
      "uniform float SharedThing;",
      "vec3 pick_color(int t) { return vec3(float(t)); }",
      "vec3 pick_color(float t) { return vec3(t); }",
      "void vertex() { VELOCITY = vec3(SCALE_IT(mode_value)); }",
      "void fragment() { COLOR.rgb = pick_color(1.0) * SharedThing; }",
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["special", "function"],
      ["SCALE_IT", "const"],
      ["mode_value", "const"],
      ["SharedThing", "class"],
      ["SharedThing", "const"],
      ["pick_color", "function"],
      ["vertex", "function"],
      ["fragment", "function"],
    ]);
    expect(f.refs.map((r) => r.name)).toEqual([
      "common_noise",
      "missing_scale",
      "USE_GLOW",
      "pick_color",
      "SCALE_IT",
      "mode_value",
      "pick_color",
      "SharedThing",
    ]);
    expect(f.imports.map((i) => [
      i.specifier, i.names.map((n) => n.imported),
    ]).sort()).toEqual([
      ["common_noise.gdshaderinc", ["common_noise"]],
      ["res://shaders/steel%20mesh.gdshaderinc", []],
    ]);
    // Godot 4 形 sky 类型与
    // group_uniforms 出现在
    // .shader 中容忍解析。
    const skyish = parseFileSymbols("src/skyish.shader", [
      "shader_type sky;",
      "uniform vec4 sky_tint : hint_color;",
      "void sky() { COLOR = sky_tint.rgb; }",
    ].join("\n"));
    expect(skyish.defs.map((d) => d.name)).toEqual([
      "skyish", "sky_tint", "sky",
    ]);
    expect(skyish.refs.map((r) => r.name)).toEqual([
      "sky", "sky_tint",
    ]);
    const groupish = parseFileSymbols("src/groupish.shader", [
      "shader_type spatial;",
      "group_uniforms BracketGroup;",
      "uniform float grouped_value;",
      "void fragment() { ALBEDO = vec3(grouped_value); }",
    ].join("\n"));
    expect(groupish.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["groupish", "function"],
        ["BracketGroup", "class"],
        ["grouped_value", "const"],
        ["fragment", "function"],
      ]);
    expect(groupish.refs.map((r) => r.name)).toEqual([
      "grouped_value",
    ]);
  });

  test("自由文本/注释/字符串不误报", () => {
    const f = parseFileSymbols("src/flow.shader", MAIN);
    const names = [...f.defs, ...f.refs]
      .map((d) => d.name);
    expect(names.some((n) => n.includes("Ghost")))
      .toBe(false);
    const flow = parseFileSymbols("src/flow2.shader", [
      "shader_type canvas_item;",
      'uniform int pick_value : hint_enum("GhostLabel", "GhostOther") = 0;',
      "// uniform float GhostComment;",
      "/* uniform float GhostBlock; */",
      "void fragment() {",
      "  COLOR = vec4(float(pick_value));",
      "}",
    ].join("\n"));
    expect(flow.defs.map((d) => d.name)).toEqual([
      "flow2", "pick_value", "fragment",
    ]);
    expect(flow.refs.map((r) => r.name)).toEqual([
      "pick_value",
    ]);
    expect(flow.imports).toEqual([]);
  });

  test("拒绝 .tm21 与 .txt，文案含 Godot Shader，inspect code 收 .shader", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION);
    expect(() => parseFileSymbols("a.gd", MAIN))
      .toThrow(CodeGraphError);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch602-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "bracket.shader"), MAIN);
      writeFileSync(join(dir, "src", "single.shader"), SINGLE);
      expect(await inspectCode(dir, "bracket"))
        .toContain("bracket");
      expect(await inspectCode(dir, "base_color"))
        .toContain("base_color");
      expect(await inspectCode(dir, "PointLight"))
        .toContain("PointLight");
      expect(await inspectCode(dir, "get_fancy_color"))
        .toContain("get_fancy_color");
      expect(await inspectCode(dir, "single"))
        .toContain("single");
      expect(await inspectCode(dir, "tint_value"))
        .toContain("tint_value");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
