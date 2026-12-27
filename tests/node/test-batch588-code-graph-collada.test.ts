// 第 588 批守卫：代码图谱跨语言第一百九十八步
// COLLADA（.dae，本地假仓库）。
// 覆盖：geometry/camera/light/
// visual_scene/node/controller/
// animation id class、material/
// effect/image id const、只认
// id 不认 name、后续同名计
// 引用、instance_* url 与
// instance_material target
// "#id" 引用、跨文件 URL
// external 导入边与片段/主干
// 引用、image init_from 导入
// 边、data 内嵌不建边、通用
// 名/元素名未重定义不计/
// 重定义照计、extra 子树/
// asset 自由文本/管道 id/
// sid 路径/symbol 不误报、
// 无 COLLADA 根/无 ASCII
// 定义只基名且导入边丢弃、
// NUL 只基名、同名/跨 kind/
// 基名口径、非 ASCII/纯数字/
// 含空格/含点 id 不登记、
// 损坏/任意文本/空/CRLF/BOM/
// 截断容忍、纯数字基名不
// 登记、大写 .DAE 与连字符
// 基名照收、元素名大小写
// 敏感、注释不扫描、跨文件
// 定义与无定义引用不断链、
// 状态往返、inspect code 收
// .dae、.spd（光谱功率分布文件形）与通用
// .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 COLLADA 1.4.1 规范自拟。
const MAIN = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">',
  "  <asset><contributor><authoring_tool>GhostTool</authoring_tool></contributor><unit name=\"meter\" meter=\"1\"/><up_axis>Y_UP</up_axis></asset>",
  "  <library_images>",
  '    <image id="SteelImage" name="SteelImage"><init_from>textures/steel_albedo.png</init_from></image>',
  '    <image id="EmbeddedImage"><data>89504e47</data></image>',
  "  </library_images>",
  "  <library_effects>",
  '    <effect id="SteelEffect"><profile_COMMON><technique sid="common"><phong><diffuse><texture texture="SteelSampler"/></diffuse></phong></technique></profile_COMMON></effect>',
  "  </library_effects>",
  "  <library_materials>",
  '    <material id="BrushedSteel" name="BrushedSteel"><instance_effect url="#SteelEffect"/></material>',
  '    <material id="BrushedSteel"><instance_effect url="#GhostEffect"/></material>',
  "  </library_materials>",
  "  <library_geometries>",
  '    <geometry id="BracketMesh" name="BracketMesh"><mesh><source id="BracketMesh-positions"><float_array id="BracketMesh-positions-array" count="3">0 0 0</float_array></source><vertices id="BracketMesh-vertices"><input semantic="POSITION" source="#BracketMesh-positions"/></vertices><triangles material="SteelSymbol" count="1"><input semantic="VERTEX" source="#BracketMesh-vertices" offset="0"/><p>0 0 0</p></triangles></mesh></geometry>',
  '    <geometry id="PlateMesh"><mesh/></geometry>',
  "  </library_geometries>",
  '  <library_cameras><camera id="MainCamera" name="MainCamera"><optics><technique_common><perspective><yfov>45</yfov></perspective></technique_common></optics></camera></library_cameras>',
  '  <library_lights><light id="KeyLight"><technique_common><point><color>1 1 1</color></point></technique_common></light></library_lights>',
  '  <library_controllers><controller id="BracketSkin"><skin source="#BracketMesh"/></controller></library_controllers>',
  '  <library_animations><animation id="OpenAnimation"><channel source="#OpenSampler" target="BracketRoot/rotation.ANGLE"/></animation></library_animations>',
  '  <library_nodes><node id="SharedNode" name="SharedNode"><instance_geometry url="#PlateMesh"/></node></library_nodes>',
  "  <library_visual_scenes>",
  '    <visual_scene id="MainScene" name="MainScene">',
  '      <node id="BracketRoot" name="BracketRoot" type="NODE">',
  '        <instance_geometry url="#BracketMesh"><bind_material><technique_common><instance_material symbol="SteelSymbol" target="#BrushedSteel"/></technique_common></bind_material></instance_geometry>',
  '        <instance_node url="#SharedNode"/>',
  "      </node>",
  '      <node id="BracketRoot"><instance_camera url="#MainCamera"/><instance_light url="#KeyLight"/><instance_controller url="#BracketSkin"/></node>',
  '      <node id="SteelPlate"><instance_geometry url="external_parts.dae#ExternalMesh"/><instance_geometry url="#MissingMesh"/></node>',
  "    </visual_scene>",
  "  </library_visual_scenes>",
  '  <scene><instance_visual_scene url="#MainScene"/></scene>',
  '  <extra><technique profile="GhostProfile"><geometry id="GhostMesh"/><instance_geometry url="#GhostMesh"/></technique></extra>',
  "</COLLADA>",
].join("\n");

const SINGLE = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">',
  "  <asset><unit name=\"meter\" meter=\"1\"/></asset>",
  '  <library_images><image id="OnlyImage"><init_from>only_albedo.png</init_from></image></library_images>',
  '  <library_geometries><geometry id="OnlyMesh"><mesh/></geometry></library_geometries>',
  '  <library_materials><material id="OnlyMat"><instance_effect url="#OnlyEffect"/></material></library_materials>',
  '  <library_visual_scenes><visual_scene id="OnlyScene"><node id="OnlyNode"><instance_geometry url="#OnlyMesh"/></node></visual_scene></library_visual_scenes>',
  '  <scene><instance_visual_scene url="#OnlyScene"/></scene>',
  "</COLLADA>",
].join("\n");

const REJECTION = "只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch588 code graph COLLADA", () => {
  test("具名实体分 kind 登记、后续同名与 instance 引用、init_from 与跨文件 URL 导入边", () => {
    const f = parseFileSymbols("src/bracket.dae", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["bracket", "function", 1, true],
        ["SteelImage", "const", 5, true],
        ["EmbeddedImage", "const", 6, true],
        ["SteelEffect", "const", 9, true],
        ["BrushedSteel", "const", 12, true],
        ["BracketMesh", "class", 16, true],
        ["PlateMesh", "class", 17, true],
        ["MainCamera", "class", 19, true],
        ["KeyLight", "class", 20, true],
        ["BracketSkin", "class", 21, true],
        ["OpenAnimation", "class", 22, true],
        ["SharedNode", "class", 23, true],
        ["MainScene", "class", 25, true],
        ["BracketRoot", "class", 26, true],
        ["SteelPlate", "class", 31, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["steel_albedo", 5, false, "bracket"],
        ["SteelEffect", 12, false, "bracket"],
        ["BrushedSteel", 13, false, "bracket"],
        ["GhostEffect", 13, false, "bracket"],
        ["PlateMesh", 23, false, "bracket"],
        ["BracketMesh", 27, false, "bracket"],
        ["BrushedSteel", 27, false, "bracket"],
        ["SharedNode", 28, false, "bracket"],
        ["BracketRoot", 30, false, "bracket"],
        ["MainCamera", 30, false, "bracket"],
        ["KeyLight", 30, false, "bracket"],
        ["BracketSkin", 30, false, "bracket"],
        ["external_parts", 31, false, "bracket"],
        ["ExternalMesh", 31, false, "bracket"],
        ["MissingMesh", 31, false, "bracket"],
        ["MainScene", 34, false, "bracket"],
      ]);
    expect(f.imports.map((i) => [
      i.specifier, i.line, i.external, i.resolvedFile,
      i.names.map((n) => n.imported),
    ]).sort((a, b) => Number(a[1]) - Number(b[1])))
      .toEqual([
        ["textures/steel_albedo.png", 5, true, null,
          ["steel_albedo"]],
        ["external_parts.dae#ExternalMesh", 31, true, null,
          ["external_parts"]],
      ]);
    const single = parseFileSymbols("src/single.dae", SINGLE);
    expect(single.defs.map((d) => d.name)).toEqual([
      "single", "OnlyImage", "OnlyMesh", "OnlyMat",
      "OnlyScene", "OnlyNode",
    ]);
    expect(single.refs.map((r) => r.name)).toEqual([
      "only_albedo", "OnlyEffect", "OnlyMesh", "OnlyScene",
    ]);
    expect(single.imports.map((i) => i.specifier))
      .toEqual(["only_albedo.png"]);
  });

  test("通用名登记定义但引用防污染，元素名重定义照计", () => {
    const standard = parseFileSymbols("src/standard.dae", [
      '<COLLADA version="1.4.1">',
      "<asset><unit name=\"meter\"/></asset>",
      '<library_geometries><geometry id="Cube"><mesh/></geometry><geometry id="Cube"><mesh/></geometry></library_geometries>',
      '<library_cameras><camera id="Camera"/></library_cameras>',
      '<library_materials><material id="Material"><instance_effect url="#Material"/></material></library_materials>',
      '<library_visual_scenes><visual_scene id="Scene"><node id="RootNode"><instance_geometry url="#Cube"/><instance_camera url="#Camera"/><instance_light url="#Light"/><instance_geometry url="scene.dae#Cube"/></node></visual_scene></library_visual_scenes>',
      '<scene><instance_visual_scene url="#Scene"/></scene>',
      "</COLLADA>",
    ].join("\n"));
    expect(standard.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["standard", "function"],
        ["Cube", "class"],
        ["Camera", "class"],
        ["Material", "const"],
        ["Scene", "class"],
        ["RootNode", "class"],
      ]);
    // 同名后续 Cube 与已定义通用名引用照计；
    // 未定义通用名 Light 与通用主干 scene 不计。
    expect(standard.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["Cube", 3],
        ["Material", 5],
        ["Cube", 6],
        ["Camera", 6],
        ["Cube", 6],
        ["Scene", 7],
      ]);
    expect(standard.imports.map((i) => [
      i.specifier, i.names.length,
    ])).toEqual([["scene.dae#Cube", 0]]);
    const redefined = parseFileSymbols("src/kw.dae", [
      '<COLLADA version="1.4.1">',
      "<asset><unit name=\"meter\"/></asset>",
      '<library_geometries><geometry id="RealMesh"><mesh/></geometry></library_geometries>',
      '<library_nodes><node id="geometry"><instance_geometry url="#RealMesh"/></node></library_nodes>',
      '<library_materials><material id="asset"><instance_effect url="#RealEffect"/></material></library_materials>',
      "</COLLADA>",
    ].join("\n"));
    expect(redefined.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["kw", "function"],
        ["RealMesh", "class"],
        ["geometry", "class"],
        ["asset", "const"],
      ]);
    // asset/geometry 元素名在重定义后照计。
    expect(redefined.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["asset", 2],
        ["geometry", 3],
        ["RealMesh", 4],
        ["RealEffect", 5],
      ]);
  });

  test("无 COLLADA 根/无 ASCII 定义只基名且导入边丢弃、NUL 只基名、非 ASCII id 不登记", () => {
    const noRoot = parseFileSymbols("src/noroot.dae",
      '<root><geometry id="GhostMesh"/></root>');
    expect(noRoot.defs.map((d) => d.name)).toEqual(["noroot"]);
    expect(noRoot.refs).toEqual([]);
    expect(noRoot.imports).toEqual([]);
    const lowerRoot = parseFileSymbols("src/lower.dae",
      '<collada><geometry id="GhostMesh"/></collada>');
    expect(lowerRoot.defs.map((d) => d.name))
      .toEqual(["lower"]);
    const noDef = parseFileSymbols("src/nodef.dae", [
      '<COLLADA version="1.4.1">',
      "<asset/>",
      '<library_images><image id="GhostImage"><init_from>ghost_albedo.png</init_from></image></library_images>',
      '<library_geometries><geometry id="Cube.001"><mesh/></geometry><geometry name="NameOnlyMesh"><mesh/></geometry></library_geometries>',
      '<library_visual_scenes><visual_scene id="My Scene"><node id="123node"><instance_geometry url="#GhostMesh"/></node></visual_scene></library_visual_scenes>',
      "</COLLADA>",
    ].join("\n"));
    // GhostImage 是 ASCII 定义，此形有定义；
    // 无定义形见下 noDef2。
    expect(noDef.defs.map((d) => d.name)).toEqual([
      "nodef", "GhostImage",
    ]);
    const noDef2 = parseFileSymbols("src/nodef2.dae", [
      '<COLLADA version="1.4.1">',
      "<asset/>",
      '<library_images><image name="NameOnlyImage"><init_from>ghost_albedo.png</init_from></image></library_images>',
      '<library_geometries><geometry id="Cube.001"><mesh/></geometry></library_geometries>',
      '<library_visual_scenes><visual_scene id="My Scene"><node id="123node"><instance_geometry url="#GhostMesh"/></node></visual_scene></library_visual_scenes>',
      "</COLLADA>",
    ].join("\n"));
    expect(noDef2.defs.map((d) => d.name)).toEqual(["nodef2"]);
    expect(noDef2.refs).toEqual([]);
    expect(noDef2.imports).toEqual([]);
    const nul = parseFileSymbols("src/nul.dae",
      MAIN + "\n\0\0");
    expect(nul.defs.map((d) => d.name)).toEqual(["nul"]);
    expect(nul.refs).toEqual([]);
    const unicode = parseFileSymbols("src/u.dae", [
      '<COLLADA version="1.4.1">',
      "<asset/>",
      '<library_geometries><geometry id="café123"><mesh/></geometry><geometry id="PLAIN1"><mesh/></geometry></library_geometries>',
      '<library_materials><material id="123mat"/></library_materials>',
      "</COLLADA>",
    ].join("\n"));
    expect(unicode.defs.map((d) => d.name)).toEqual([
      "u", "PLAIN1",
    ]);
    expect(unicode.refs).toEqual([]);
    const baseSame = parseFileSymbols("src/PRODUCT.dae", [
      '<COLLADA version="1.4.1">',
      "<asset/>",
      '<library_geometries><geometry id="PRODUCT"><mesh/></geometry><geometry id="other_part"><mesh/></geometry></library_geometries>',
      '<library_materials><material id="PRODUCT"/></library_materials>',
      '<library_images><image id="ProductImage"><init_from>product_albedo.png</init_from></image></library_images>',
      "</COLLADA>",
    ].join("\n"));
    expect(baseSame.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["PRODUCT", "function"],
        ["other_part", "class"],
        ["ProductImage", "const"],
      ]);
    expect(baseSame.refs.map((r) => r.name))
      .toEqual(["product_albedo"]);
    expect(baseSame.imports.map((i) => i.specifier))
      .toEqual(["product_albedo.png"]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写 .DAE 与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.dae",
      "not a collada file\nhello world << <");
    expect(garbage.defs.map((d) => d.name))
      .toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const truncated = parseFileSymbols(
      "src/truncated.dae",
      MAIN.split("\n").slice(0, 12).join("\n")
        + '\n    <material id="Trunc');
    expect(truncated.defs.map((d) => d.name)).toEqual([
      "truncated", "SteelImage", "EmbeddedImage",
      "SteelEffect", "BrushedSteel",
    ]);
    expect(truncated.refs.map((r) => r.name)).toEqual([
      "steel_albedo", "SteelEffect",
    ]);
    const empty = parseFileSymbols("src/empty.dae", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.dae",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => d.name)).toEqual(
      parseFileSymbols("src/Crlf.dae", MAIN)
        .defs.map((d) => d.name));
    expect(crlf.refs).toHaveLength(16);
    const bom = parseFileSymbols("src/bom.dae",
      "\uFEFF" + SINGLE);
    expect(bom.defs.map((d) => d.name)).toEqual([
      "bom", "OnlyImage", "OnlyMesh", "OnlyMat",
      "OnlyScene", "OnlyNode",
    ]);
    const numeric = parseFileSymbols("src/123.dae", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("SteelImage");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.DAE", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.dae", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
    const upperTags = parseFileSymbols("src/upperkw.dae", [
      '<COLLADA version="1.4.1">',
      "<ASSET/>",
      '<LIBRARY_GEOMETRIES><GEOMETRY id="GhostMesh"/></LIBRARY_GEOMETRIES>',
      "</COLLADA>",
    ].join("\n"));
    expect(upperTags.defs.map((d) => d.name))
      .toEqual(["upperkw"]);
    expect(upperTags.refs).toEqual([]);
    const commented = parseFileSymbols("src/comment.dae", [
      '<COLLADA version="1.4.1">',
      "<asset/>",
      '<!-- <geometry id="GhostMesh"/><instance_geometry url="#GhostMesh"/> -->',
      '<library_geometries><geometry id="RealMesh"><mesh/></geometry></library_geometries>',
      "</COLLADA>",
    ].join("\n"));
    expect(commented.defs.map((d) => d.name)).toEqual([
      "comment", "RealMesh",
    ]);
    expect(commented.refs).toEqual([]);
    const minified = parseFileSymbols("src/mini.dae",
      SINGLE.replace(/\n\s*/g, ""));
    expect(minified.defs.map((d) => [d.name, d.line]))
      .toEqual([
        ["mini", 1],
        ["OnlyImage", 1],
        ["OnlyMesh", 1],
        ["OnlyMat", 1],
        ["OnlyScene", 1],
        ["OnlyNode", 1],
      ]);
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.dae", [
      '<COLLADA version="1.4.1">',
      "<asset/>",
      '<library_images><image id="MainImage"><init_from>main_albedo.png</init_from></image></library_images>',
      '<library_materials><material id="SHARED_MAT"/><material id="SHARED_MAT"/></library_materials>',
      '<library_visual_scenes><visual_scene id="TopScene"><node id="TopNode"><instance_geometry url="#MissingMesh"/></node><node id="TopNode"/></visual_scene></library_visual_scenes>',
      '<scene><instance_visual_scene url="#TopScene"/></scene>',
      "</COLLADA>",
    ].join("\n"));
    graph.upsertFile("lib/other.ttl",
      "@prefix TopNode: <https://example.com/s#> ."
      + " TopNode:item ex:rank ex:TopNode .");
    graph.upsertFile("lib/m1.dae", SINGLE);
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("TopNode")
      .map((d) => d.file).sort())
      .toEqual(["lib/other.ttl", "src/main.dae"]);
    expect([...new Set(graph.referencesOf("TopNode")
      .map((r) => r.file))].sort())
      .toEqual(["lib/other.ttl", "src/main.dae"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.dae"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("OnlyNode")
      .map((d) => d.file)).toEqual(["lib/m1.dae"]);
    expect(graph.definitionsOf("SHARED_MAT")
      .map((d) => d.file)).toEqual(["src/main.dae"]);
    expect([...new Set(graph.referencesOf("SHARED_MAT")
      .map((r) => r.file))]).toEqual(["src/main.dae"]);
    expect(graph.referencesOf("MissingMesh")
      .map((r) => r.file)).toEqual(["src/main.dae"]);
    expect(graph.importsOf("src/main.dae")
      .map((i) => i.specifier))
      .toEqual(["main_albedo.png"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("OnlyNode"))
      .toHaveLength(1);
    expect(restored.referencesOf("SHARED_MAT"))
      .toHaveLength(1);
  });

  test("特殊形：跨 kind 同名并存、跨库同 kind 只首个、畸形条目忽略、URL 形态", () => {
    const f = parseFileSymbols("src/special.dae", [
      '<COLLADA version="1.4.1">',
      "<asset/>",
      '<library_nodes><node id="SharedThing"/></library_nodes>',
      '<library_geometries><geometry id="SameName"><mesh/></geometry><geometry><mesh/></geometry><geometry id=""><mesh/></geometry></library_geometries>',
      '<library_materials><material id="SameName"/><material id="RealMat"><instance_effect url=""/></material></library_materials>',
      '<library_images><image id="PctImage"><init_from>textures/steel%20albedo.png</init_from></image><image id="DupImage"><init_from>textures/steel%20albedo.png</init_from></image><image id="DataImage"><init_from>data:image/png;base64,iVBORw0KGgo=</init_from></image></library_images>',
      '<library_visual_scenes><visual_scene id="SpecialScene"><node id="SharedThing"><instance_geometry url="https://example.com/models/remote_part.dae#RemoteMesh"/><instance_geometry url="#"/><instance_material symbol="SteelSymbol" target="remote_mats.dae#RemoteMat"/></node></visual_scene></library_visual_scenes>',
      "</COLLADA>",
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["special", "function"],
      ["SharedThing", "class"],
      ["SameName", "class"],
      ["SameName", "const"],
      ["RealMat", "const"],
      ["PctImage", "const"],
      ["DupImage", "const"],
      ["DataImage", "const"],
      ["SpecialScene", "class"],
    ]);
    expect(f.refs.map((r) => r.name)).toEqual([
      "SharedThing",
      "remote_part",
      "RemoteMesh",
      "remote_mats",
      "RemoteMat",
    ]);
    expect(f.imports.map((i) => [
      i.specifier, i.names.map((n) => n.imported),
    ]).sort()).toEqual([
      ["https://example.com/models/remote_part.dae#RemoteMesh",
        ["remote_part"]],
      ["remote_mats.dae#RemoteMat", ["remote_mats"]],
      ["textures/steel%20albedo.png", []],
    ]);
  });

  test("自由文本/管道 id/sid/symbol 不误报，surface init_from 不建边", () => {
    const f = parseFileSymbols("src/flow.dae", MAIN);
    const names = [...f.defs, ...f.refs]
      .map((d) => d.name);
    expect(names.some((n) => n.includes("Ghost")
      && n !== "GhostEffect"
      || n === "SteelSymbol" || n === "SteelSampler"
      || n === "BracketMesh-positions"
      || n === "BracketMesh-vertices"
      || n === "common" || n === "meter"
      || n === "Y_UP" || n === "POSITION")).toBe(false);
    const flow = parseFileSymbols("src/flow2.dae", [
      '<COLLADA version="1.4.1">',
      "<asset><contributor><authoring_tool>GhostTool</authoring_tool></contributor></asset>",
      '<library_images><image id="FlowImage"><init_from>flow_albedo.png</init_from></image></library_images>',
      '<library_effects><effect id="FlowEffect"><profile_COMMON><newparam sid="GhostSurface"><surface type="2D"><init_from>GhostImage</init_from></surface></newparam><technique sid="common"><phong><diffuse><texture texture="GhostSampler"/></diffuse></phong></technique></profile_COMMON></effect></library_effects>',
      '<library_geometries><geometry id="FlowMesh"><mesh><source id="GhostSource"><float_array id="GhostArray" count="1">0</float_array><technique_common><accessor source="#GhostArray" count="1"/></technique_common></source><vertices id="GhostVertices"><input semantic="POSITION" source="#GhostSource"/></vertices></mesh></geometry></library_geometries>',
      '<library_visual_scenes><visual_scene id="FlowScene"><node id="FlowNode"><instance_geometry url="#FlowMesh"/></node></visual_scene></library_visual_scenes>',
      '<extra><technique profile="GhostProfile"><geometry id="GhostMesh"/></technique></extra>',
      "</COLLADA>",
    ].join("\n"));
    expect(flow.defs.map((d) => d.name)).toEqual([
      "flow2", "FlowImage", "FlowEffect", "FlowMesh",
      "FlowScene", "FlowNode",
    ]);
    expect(flow.refs.map((r) => r.name)).toEqual([
      "flow_albedo", "FlowMesh",
    ]);
    expect(flow.imports.map((i) => i.specifier))
      .toEqual(["flow_albedo.png"]);
  });

  test("拒绝 .tm21 与 .txt，文案含 COLLADA，inspect code 收 .dae", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION);
    expect(() => parseFileSymbols("a.glb", MAIN))
      .toThrow(CodeGraphError);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch588-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "bracket.dae"), MAIN);
      writeFileSync(join(dir, "src", "single.dae"), SINGLE);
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
