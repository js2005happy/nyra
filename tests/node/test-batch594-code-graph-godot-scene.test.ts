// 第 594 批守卫：代码图谱跨语言第二百零四步
// Godot Scene（.tscn，本地假仓库）。
// 覆盖：node 场景实体 class、
// ext_resource/sub_resource id
// 资源 const、ExtResource/
// SubResource/parent 路径段/
// connection from/to/method/
// editable/NodePath 引用、
// ext_resource external 导入边与
// 主干引用、data 内嵌不建边、
// 通用名/类型名未重定义不计/
// 重定义照计、自由文本/注释/
// 未知段不误报、无 gd_scene 头/
// 无 ASCII 定义只基名且导入边
// 丢弃、NUL 只基名、同名/跨
// kind/基名口径、非 ASCII/纯
// 数字/含连字符/含空格名不登记
// 定义、损坏/任意文本/空/CRLF/
// BOM/截断容忍、纯数字基名不
// 登记、大写 .TSCN 与连字符基名
// 照收、段名大小写敏感、跨文件
// 定义与无定义引用不断链、状态
// 往返、inspect code 收 .tscn、
// .spd（光谱功率分布文件形）与通用
// .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 Godot Scene 自拟。
const MAIN = [
  '[gd_scene load_steps=7 format=3 uid="uid://bracketmain"]',
  '[ext_resource type="Script" path="res://scripts/bracket_controller.gd" id="1_bracket"]',
  '[ext_resource type="Texture2D" path="res://art/steel_albedo.png" id="2_steel"]',
  '[ext_resource type="PackedScene" path="res://scenes/bracket_part.tscn" id="3_part"]',
  '[sub_resource type="CapsuleShape3D" id="CapsuleShape3D_bracket"]',
  "radius = 0.5",
  '[sub_resource type="StandardMaterial3D" id="StandardMaterial3D_steel"]',
  'albedo_texture = ExtResource("2_steel")',
  '[sub_resource type="Animation" id="Animation_scale"]',
  'resource_name = "scale_down"',
  'tracks/0/path = NodePath("BracketArm:scale")',
  '[sub_resource type="AnimationLibrary" id="AnimationLibrary_main"]',
  "_data = {",
  '"scale_down": SubResource("Animation_scale")',
  "}",
  '[node name="BracketRoot" type="Node3D"]',
  'script = ExtResource("1_bracket")',
  '[node name="BracketArm" type="Node3D" parent="."]',
  '[node name="BracketCollision" type="CollisionShape3D" parent="BracketArm"]',
  'shape = SubResource("CapsuleShape3D_bracket")',
  '[node name="BracketMesh" type="MeshInstance3D" parent="BracketArm"]',
  'surface_material_override/0 = SubResource("StandardMaterial3D_steel")',
  'skeleton = NodePath("../BracketArm")',
  '[node name="BracketInstance" parent="." instance=ExtResource("3_part")]',
  '[node name="StartButton" type="Button" parent="BracketArm" groups=["ghost_group"]]',
  'text = "GhostLabel"',
  '[node name="Controller" type="Node" parent="."]',
  'target = NodePath("BracketArm/BracketMesh:position")',
  '[connection signal="pressed" from="BracketArm/StartButton" to="Controller" method="_on_start_pressed"]',
  '[connection signal="timeout" from="MissingTimer" to="." method="_on_timeout"]',
  '[editable path="BracketInstance/InnerPanel"]',
  '; GhostComment ExtResource("GhostRes")',
].join("\n");

const SINGLE = [
  "[gd_scene load_steps=2 format=3]",
  '[ext_resource type="Script" path="res://scripts/only_controller.gd" id="1_only"]',
  '[node name="OnlyRoot" type="Node3D"]',
  'script = ExtResource("1_only")',
  '[node name="OnlyArm" type="Node3D" parent="."]',
].join("\n");

const REJECTION = "只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch594 code graph Godot Scene", () => {
  test("实体分 kind、资源/路径/连接引用、ext_resource 导入边", () => {
    const f = parseFileSymbols("src/bracket.tscn", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["bracket", "function", 1, true],
        ["1_bracket", "const", 2, true],
        ["2_steel", "const", 3, true],
        ["3_part", "const", 4, true],
        ["CapsuleShape3D_bracket", "const", 5, true],
        ["StandardMaterial3D_steel", "const", 7, true],
        ["Animation_scale", "const", 9, true],
        ["AnimationLibrary_main", "const", 12, true],
        ["BracketRoot", "class", 16, true],
        ["BracketArm", "class", 18, true],
        ["BracketCollision", "class", 19, true],
        ["BracketMesh", "class", 21, true],
        ["BracketInstance", "class", 24, true],
        ["StartButton", "class", 25, true],
        ["Controller", "class", 27, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["bracket_controller", 2, false, "bracket"],
        ["steel_albedo", 3, false, "bracket"],
        ["bracket_part", 4, false, "bracket"],
        ["2_steel", 8, false, "bracket"],
        ["BracketArm", 11, false, "bracket"],
        ["Animation_scale", 14, false, "bracket"],
        ["1_bracket", 17, false, "bracket"],
        ["BracketArm", 19, false, "bracket"],
        ["CapsuleShape3D_bracket", 20, false, "bracket"],
        ["BracketArm", 21, false, "bracket"],
        ["StandardMaterial3D_steel", 22, false, "bracket"],
        ["BracketArm", 23, false, "bracket"],
        ["3_part", 24, false, "bracket"],
        ["BracketArm", 25, false, "bracket"],
        ["BracketArm", 28, false, "bracket"],
        ["BracketMesh", 28, false, "bracket"],
        ["BracketArm", 29, false, "bracket"],
        ["StartButton", 29, false, "bracket"],
        ["Controller", 29, false, "bracket"],
        ["_on_start_pressed", 29, false, "bracket"],
        ["MissingTimer", 30, false, "bracket"],
        ["_on_timeout", 30, false, "bracket"],
        ["BracketInstance", 31, false, "bracket"],
        ["InnerPanel", 31, false, "bracket"],
      ]);
    expect(f.imports.map((i) => [
      i.specifier, i.line, i.external, i.resolvedFile,
      i.names.map((n) => n.imported),
    ])).toEqual([
      ["res://scripts/bracket_controller.gd", 2, true, null,
        ["bracket_controller"]],
      ["res://art/steel_albedo.png", 3, true, null,
        ["steel_albedo"]],
      ["res://scenes/bracket_part.tscn", 4, true, null,
        ["bracket_part"]],
    ]);
    const single = parseFileSymbols("src/single.tscn", SINGLE);
    expect(single.defs.map((d) => d.name)).toEqual([
      "single", "1_only", "OnlyRoot", "OnlyArm",
    ]);
    expect(single.refs.map((r) => r.name)).toEqual([
      "only_controller", "1_only",
    ]);
    expect(single.imports.map((i) => i.specifier))
      .toEqual(["res://scripts/only_controller.gd"]);
  });

  test("通用名登记定义但引用防污染，类型名重定义照计", () => {
    const standard = parseFileSymbols("src/standard.tscn", [
      "[gd_scene format=3]",
      '[ext_resource type="Script" path="res://scripts/scene.gd" id="1_script"]',
      '[node name="scene" type="Node3D"]',
      '[node name="Camera3D" type="Camera3D" parent="."]',
      '[node name="Arm" type="Node3D" parent="Camera3D"]',
      '[node name="Mesh" type="MeshInstance3D" parent="MissingParent"]',
      'target = NodePath("Mesh")',
      'other = NodePath("Node3D")',
      '[connection signal="pressed" from="Arm" to="scene" method="_on_arm"]',
    ].join("\n"));
    expect(standard.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["standard", "function"],
        ["1_script", "const"],
        ["scene", "class"],
        ["Camera3D", "class"],
        ["Arm", "class"],
        ["Mesh", "class"],
      ]);
    // 已定义通用名 scene 导入主干
    // 与连接目标照计，类型名
    // Camera3D 重定义后照计，
    // parent/NodePath 的 Camera3D/
    // Mesh 照计；未定义通用名
    // Node3D 不计，通用主干 scene
    // 的导入 names 为空。
    expect(standard.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["scene", 2],
        ["Camera3D", 4],
        ["Camera3D", 5],
        ["MissingParent", 6],
        ["Mesh", 7],
        ["Arm", 9],
        ["scene", 9],
        ["_on_arm", 9],
      ]);
    expect(standard.imports.map((i) => [
      i.specifier, i.names.length,
    ])).toEqual([["res://scripts/scene.gd", 0]]);
  });

  test("无 gd_scene 头/无 ASCII 定义只基名且导入边丢弃、NUL 只基名、非 ASCII 名不登记", () => {
    const noHeader = parseFileSymbols("src/noheader.tscn",
      '[node name="GhostNode" type="Node3D"]');
    expect(noHeader.defs.map((d) => d.name))
      .toEqual(["noheader"]);
    expect(noHeader.refs).toEqual([]);
    expect(noHeader.imports).toEqual([]);
    const resource = parseFileSymbols("src/resource.tscn", [
      '[gd_resource type="StandardMaterial3D" format=3]',
      '[node name="GhostNode" type="Node3D"]',
    ].join("\n"));
    expect(resource.defs.map((d) => d.name))
      .toEqual(["resource"]);
    const lower = parseFileSymbols("src/lowerhead.tscn", [
      "[GD_SCENE format=3]",
      '[node name="GhostNode" type="Node3D"]',
    ].join("\n"));
    expect(lower.defs.map((d) => d.name))
      .toEqual(["lowerhead"]);
    const noDef = parseFileSymbols("src/nodef.tscn", [
      "[gd_scene format=3]",
      '[ext_resource type="Script" path="res://scripts/cafe.gd" id="1"]',
      '[sub_resource type="Animation" id="123"]',
      '[node name="my-node" type="Node3D"]',
      '[node name="café123" type="Node3D" parent="."]',
      '[node name="My Node" type="Node3D" parent="."]',
      '[node name="123node" type="Node3D" parent="."]',
    ].join("\n"));
    expect(noDef.defs.map((d) => d.name)).toEqual(["nodef"]);
    expect(noDef.refs).toEqual([]);
    expect(noDef.imports).toEqual([]);
    const nul = parseFileSymbols("src/nul.tscn",
      MAIN + "\n\0\0");
    expect(nul.defs.map((d) => d.name)).toEqual(["nul"]);
    expect(nul.refs).toEqual([]);
    const unicode = parseFileSymbols("src/u.tscn", [
      "[gd_scene format=3]",
      '[ext_resource type="Script" path="res://scripts/plain.gd" id="9_plain"]',
      '[sub_resource type="Animation" id="hy-phen"]',
      '[node name="café123" type="Node3D"]',
      '[node name="PLAIN1" type="Node3D" parent="."]',
      '[node name="123light" type="Node3D" parent="."]',
    ].join("\n"));
    expect(unicode.defs.map((d) => d.name)).toEqual([
      "u", "9_plain", "PLAIN1",
    ]);
    const baseSame = parseFileSymbols("src/PRODUCT.tscn", [
      "[gd_scene format=3]",
      '[ext_resource type="Script" path="res://scripts/product_part.gd" id="1_part"]',
      '[sub_resource type="Animation" id="PRODUCT"]',
      '[node name="PRODUCT" type="Node3D"]',
      '[node name="other_part" type="Node3D" parent="."]',
    ].join("\n"));
    expect(baseSame.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["PRODUCT", "function"],
        ["1_part", "const"],
        ["other_part", "class"],
      ]);
    expect(baseSame.refs.map((r) => r.name))
      .toEqual(["product_part"]);
    expect(baseSame.imports.map((i) => i.specifier))
      .toEqual(["res://scripts/product_part.gd"]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写 .TSCN 与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.tscn",
      "not a godot file\nhello world << <");
    expect(garbage.defs.map((d) => d.name))
      .toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const truncated = parseFileSymbols(
      "src/truncated.tscn",
      MAIN.split("\n").slice(0, 20).join("\n")
        + '\n[node name="Trunc');
    expect(truncated.defs.map((d) => d.name)).toEqual([
      "truncated", "1_bracket", "2_steel", "3_part",
      "CapsuleShape3D_bracket",
      "StandardMaterial3D_steel", "Animation_scale",
      "AnimationLibrary_main", "BracketRoot",
      "BracketArm", "BracketCollision",
    ]);
    expect(truncated.refs.map((r) => r.name)).toEqual([
      "bracket_controller", "steel_albedo",
      "bracket_part", "2_steel", "BracketArm",
      "Animation_scale", "1_bracket", "BracketArm",
      "CapsuleShape3D_bracket",
    ]);
    const empty = parseFileSymbols("src/empty.tscn", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.tscn",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => d.name)).toEqual(
      parseFileSymbols("src/Crlf.tscn", MAIN)
        .defs.map((d) => d.name));
    expect(crlf.refs).toHaveLength(24);
    const bom = parseFileSymbols("src/bom.tscn",
      "\uFEFF" + SINGLE);
    expect(bom.defs.map((d) => d.name)).toEqual([
      "bom", "1_only", "OnlyRoot", "OnlyArm",
    ]);
    const numeric = parseFileSymbols("src/123.tscn", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("1_bracket");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.TSCN", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.tscn", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
    const lowerSection = parseFileSymbols(
      "src/lowersection.tscn", [
        "[gd_scene format=3]",
        '[Node name="GhostNode" type="Node3D"]',
      ].join("\n"));
    // 段名大小写敏感：Node 不是
    // node，无 ASCII 定义只基名。
    expect(lowerSection.defs.map((d) => d.name)).toEqual([
      "lowersection",
    ]);
    expect(lowerSection.refs).toEqual([]);
    const oldVersion = parseFileSymbols("src/old.tscn", [
      "; old scene",
      "",
      "[gd_scene load_steps=2 format=2]",
      '[ext_resource path="res://scripts/old_script.gd" type="Script" id=1]',
      '[node name="OldRoot" type="Node"]',
      "script = ExtResource(1)",
      '[node name="OldChild" type="Node" parent="."]',
    ].join("\n"));
    expect(oldVersion.defs.map((d) => d.name)).toEqual([
      "old", "OldRoot", "OldChild",
    ]);
    expect(oldVersion.refs.map((r) => r.name)).toEqual([
      "old_script",
    ]);
    expect(oldVersion.imports.map((i) => i.specifier))
      .toEqual(["res://scripts/old_script.gd"]);
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.tscn", [
      "[gd_scene format=3]",
      '[sub_resource type="Animation" id="SHARED_RES"]',
      '[sub_resource type="AnimationLibrary" id="SHARED_RES"]',
      '[node name="TopNode" type="Node3D"]',
      '[node name="TopNode" type="Node3D" parent="."]',
      '[connection signal="pressed" from="MissingNode" to="TopNode" method="_on_top"]',
    ].join("\n"));
    graph.upsertFile("lib/other.ttl",
      "@prefix TopNode: <https://example.com/s#> ."
      + " TopNode:item ex:rank ex:TopNode .");
    graph.upsertFile("lib/m1.tscn", SINGLE);
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("TopNode")
      .map((d) => d.file).sort())
      .toEqual(["lib/other.ttl", "src/main.tscn"]);
    expect([...new Set(graph.referencesOf("TopNode")
      .map((r) => r.file))].sort())
      .toEqual(["lib/other.ttl", "src/main.tscn"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.tscn"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("OnlyArm")
      .map((d) => d.file)).toEqual(["lib/m1.tscn"]);
    expect(graph.definitionsOf("SHARED_RES")
      .map((d) => d.file)).toEqual(["src/main.tscn"]);
    expect([...new Set(graph.referencesOf("SHARED_RES")
      .map((r) => r.file))]).toEqual(["src/main.tscn"]);
    expect(graph.referencesOf("MissingNode")
      .map((r) => r.file)).toEqual(["src/main.tscn"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("OnlyArm"))
      .toHaveLength(1);
    expect(restored.referencesOf("SHARED_RES"))
      .toHaveLength(1);
  });

  test("特殊形：跨 kind 同名并存、同 kind 只首个、畸形条目忽略、引用路径形态", () => {
    const f = parseFileSymbols("src/special.tscn", [
      "[gd_scene format=3]",
      '[ext_resource type="Texture2D" path="res://art/steel%20mesh.png" id="1_a"]',
      '[ext_resource type="Texture2D" path="res://art/steel%20mesh.png" id="1_b"]',
      '[ext_resource type="Texture2D" path="data:image/png;base64,iVBORw0KGgo=" id="2_data"]',
      '[ext_resource type="Script" path="https://example.com/scripts/remote_part.gd" id="3_remote"]',
      '[sub_resource type="Animation" id="SharedThing"]',
      '[node name="SharedThing" type="Node3D"]',
      '[node name="SameName" type="Node3D" parent="."]',
      '[node name="SameName" type="Node3D" parent="."]',
      'a = ExtResource(3)',
      'b = ExtResource("Missing_res")',
      'c = SubResource("SharedThing")',
      '[editable path="My Node/ChildPanel"]',
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["special", "function"],
      ["1_a", "const"],
      ["1_b", "const"],
      ["2_data", "const"],
      ["3_remote", "const"],
      ["SharedThing", "const"],
      ["SharedThing", "class"],
      ["SameName", "class"],
    ]);
    expect(f.refs.map((r) => r.name)).toEqual([
      "remote_part",
      "SameName",
      "Missing_res",
      "SharedThing",
      "ChildPanel",
    ]);
    expect(f.imports.map((i) => [
      i.specifier, i.names.map((n) => n.imported),
    ]).sort()).toEqual([
      ["https://example.com/scripts/remote_part.gd",
        ["remote_part"]],
      ["res://art/steel%20mesh.png", []],
    ]);
  });

  test("自由文本/注释/groups/未知段不误报", () => {
    const f = parseFileSymbols("src/flow.tscn", MAIN);
    const names = [...f.defs, ...f.refs]
      .map((d) => d.name);
    expect(names.some((n) => n.includes("Ghost")
      || n === "ghost_group"
      || n === "scale_down")).toBe(false);
    const flow = parseFileSymbols("src/flow2.tscn", [
      "[gd_scene format=3]",
      '[sub_resource type="Animation" id="Animation_flow"]',
      'resource_name = "GhostAnim"',
      '[node name="FlowRoot" type="Node3D"]',
      'text = "GhostLabel ExtResource(GhostRes)"',
      'metadata/note = "GhostNote"',
      '[node name="FlowButton" type="Button" parent="." groups=["ghost_group"]]',
      '[ghost_section name="GhostNode"]',
      'ghost = ExtResource("GhostUnknown")',
      '[connection signal="ghost_signal" from="FlowButton" to="FlowRoot" method="_on_flow"]',
      '; [node name="GhostComment" type="Node3D"]',
    ].join("\n"));
    expect(flow.defs.map((d) => d.name)).toEqual([
      "flow2", "Animation_flow", "FlowRoot", "FlowButton",
    ]);
    expect(flow.refs.map((r) => r.name)).toEqual([
      "FlowButton", "FlowRoot", "_on_flow",
    ]);
    expect(flow.imports).toEqual([]);
  });

  test("拒绝 .tm21 与 .txt，文案含 Godot Scene，inspect code 收 .tscn", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION);
    expect(() => parseFileSymbols("a.scn", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.escn", MAIN))
      .toThrow(CodeGraphError);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch594-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "bracket.tscn"), MAIN);
      writeFileSync(join(dir, "src", "single.tscn"), SINGLE);
      expect(await inspectCode(dir, "bracket"))
        .toContain("bracket");
      expect(await inspectCode(dir, "BracketRoot"))
        .toContain("BracketRoot");
      expect(await inspectCode(dir, "1_bracket"))
        .toContain("1_bracket");
      expect(await inspectCode(dir, "StartButton"))
        .toContain("StartButton");
      expect(await inspectCode(dir, "single"))
        .toContain("single");
      expect(await inspectCode(dir, "OnlyArm"))
        .toContain("OnlyArm");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
