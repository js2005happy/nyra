// 第 580 批守卫：代码图谱跨语言第一百九十步
// NX Menuscript Attachment
// （.abr，本地假仓库）。
// 覆盖：TITLE/VERSION/
// DOCK 头、GROUP/GALLERY/
// DROPDOWN/CASCADE 文件
// 引用与裸 ID 引用、
// BEGIN_GROUP/BEGIN_GALLERY/
// BEGIN_DROPDOWN/BEGIN_CASCADE
// 容器登记、CASCADE_BUTTON/
// BUTTON/TOGGLE_BUTTON/
// APPLICATION_BUTTON
// 登记、含空格按钮名不
// 截首词、MODIFY 内按钮
// 只引用、MENU/HIDE/SHOW
// 引用、ACTION/ACTIONS
// 回调与文件动作、
// LIBRARIES/TOP_DIALOG/
// MENU_FILES/
// VIEW_POPUP_MENU_FILES
// 导入边、注释/自由文本/
// 样式/BITMAP/系统命令
// 不误报、关键字/UG_
// 系统名/通用名过滤、
// 重定义照计、无特征/无
// ASCII 定义（含 CASCADE-only）
// 只基名、同名只首个、跨
// kind 并存、定义与基名
// 同名只基名、损坏/任意
// 文本/空/CRLF/BOM/截断
// 容忍、纯数字基名与非
// ASCII 名不登记、跨文件
// 定义与无定义引用不断
// 链、状态往返、inspect
// code 收 .abr、.ma
// （VRML）与通用 .txt
// 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 Siemens NX Menuscript Attachment 结构自拟。
const MAIN = [
  "! Customer Ribbon Tab", // 1
  "TITLE Customer GhostTitle", // 2
  "VERSION 170", // 3
  "DOCK TOP", // 4
  "GROUP customer_toolbar.tbr", // 5
  "GROUP customer_group.grb", // 6
  "GALLERY customer_gallery.gly", // 7
  "DROPDOWN customer_dropdown.ddb", // 8
  "CASCADE customer_cascade.csb", // 9
  "GROUP SharedGroupId", // 10
  "BEGIN_GROUP MY_RIBBON_GROUP", // 11
  "LABEL My Group", // 12
  "GROUP_STYLE FLOWLAYOUT", // 13
  "CASCADE_BUTTON MY_RIBBON_CASCADE", // 14
  "BUTTON MY_GEN_TOOL", // 15
  "LABEL Generate Tool", // 16
  "RIBBON_STYLE LARGE_IMAGE", // 17
  "BITMAP CAM_Prefs.bmp", // 18
  "ACTION ${UGII_USER_DIR}\\journals\\GenerateToolPath.vb", // 19
  "ACTIONS/PRE pre_callback STANDARD post_callback", // 20
  "TOGGLE_BUTTON /CHECKBOX MY_TOGGLE", // 21
  "VALUE OFF", // 22
  "ACTION Tasks.dll", // 23
  "END_GROUP", // 24
  "BEGIN_DROPDOWN MY_DROPDOWN COLUMN_IN_RIBBON_2 COLUMN_IN_POPUP_2", // 25
  "LABEL Drop-down", // 26
  "DROPDOWN_STYLE AS_POPUP_MENU", // 27
  "BUTTON DropdownButton", // 28
  "END_DROPDOWN", // 29
  "APPLICATION_BUTTON MY_APP", // 30
  "LIBRARIES /APPEND my_library.dll", // 31
  "TOP_DIALOG my_dialog.dlx", // 32
  "MENU_FILES /APPEND custom_simulation.men other_menu.men", // 33
  "VIEW_POPUP_MENU_FILES popup_menu.men", // 34
  "SEPARATOR", // 35
  "BUTTON Reset colori", // 36
  "LABEL Reset colori...", // 37
  "ACTION ${NX_CUSTOM_TOOL_BARS}\\vb\\ColorReset.vb", // 38
  "MODIFY", // 39
  "  BUTTON CustomExisting", // 40
  "  ACTIONS/REPLACE my_app_hello STANDARD my_app_goodbye", // 41
  "END_OF_MODIFY", // 42
  "HIDE MY_TOGGLE", // 43
  "SHOW MissingButton", // 44
  "HIDE", // 45
].join("\n");

const SINGLE = [
  "TITLE Single",
  "VERSION 170",
  "BUTTON SingleButton",
  "RIBBON_STYLE LARGE_IMAGE",
  "ACTION single_callback",
].join("\n");

const REJECTION = "只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch580 code graph NX Menuscript Attachment", () => {
  test("容器/按钮登记、attachment 文件引用、含空格名不登记、回调引用与导入边", () => {
    const f = parseFileSymbols("src/myattachment.abr", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["myattachment", "function", 1, true],
        ["MY_RIBBON_GROUP", "class", 11, true],
        ["MY_RIBBON_CASCADE", "class", 14, true],
        ["MY_GEN_TOOL", "function", 15, true],
        ["MY_TOGGLE", "function", 21, true],
        ["MY_DROPDOWN", "class", 25, true],
        ["DropdownButton", "function", 28, true],
        ["MY_APP", "function", 30, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["customer_toolbar", 5, false, "myattachment"],
        ["customer_group", 6, false, "myattachment"],
        ["customer_gallery", 7, false, "myattachment"],
        ["customer_dropdown", 8, false, "myattachment"],
        ["customer_cascade", 9, false, "myattachment"],
        ["SharedGroupId", 10, false, "myattachment"],
        ["GenerateToolPath", 19, false, "myattachment"],
        ["pre_callback", 20, false, "myattachment"],
        ["post_callback", 20, false, "myattachment"],
        ["Tasks", 23, false, "myattachment"],
        ["my_library", 31, false, "myattachment"],
        ["my_dialog", 32, false, "myattachment"],
        ["custom_simulation", 33, false, "myattachment"],
        ["other_menu", 33, false, "myattachment"],
        ["popup_menu", 34, false, "myattachment"],
        ["ColorReset", 38, false, "myattachment"],
        ["CustomExisting", 40, false, "myattachment"],
        ["my_app_hello", 41, false, "myattachment"],
        ["my_app_goodbye", 41, false, "myattachment"],
        ["MY_TOGGLE", 43, false, "myattachment"],
        ["MissingButton", 44, false, "myattachment"],
      ]);
    expect(f.imports.map((i) => [
      i.line, i.specifier, i.resolvedFile, i.external,
      i.names, i.reexport,
    ])).toEqual([
      [5, "customer_toolbar.tbr", null, true,
        [{ imported: "customer_toolbar", local: "customer_toolbar" }],
        false],
      [6, "customer_group.grb", null, true,
        [{ imported: "customer_group", local: "customer_group" }],
        false],
      [7, "customer_gallery.gly", null, true,
        [{ imported: "customer_gallery", local: "customer_gallery" }],
        false],
      [8, "customer_dropdown.ddb", null, true,
        [{ imported: "customer_dropdown", local: "customer_dropdown" }],
        false],
      [9, "customer_cascade.csb", null, true,
        [{ imported: "customer_cascade", local: "customer_cascade" }],
        false],
      [19, "${UGII_USER_DIR}\\journals\\GenerateToolPath.vb",
        null, true,
        [{ imported: "GenerateToolPath", local: "GenerateToolPath" }],
        false],
      [23, "Tasks.dll", null, true,
        [{ imported: "Tasks", local: "Tasks" }], false],
      [31, "my_library.dll", null, true,
        [{ imported: "my_library", local: "my_library" }], false],
      [32, "my_dialog.dlx", null, true,
        [{ imported: "my_dialog", local: "my_dialog" }], false],
      [33, "custom_simulation.men", null, true,
        [{ imported: "custom_simulation", local: "custom_simulation" }],
        false],
      [33, "other_menu.men", null, true,
        [{ imported: "other_menu", local: "other_menu" }], false],
      [34, "popup_menu.men", null, true,
        [{ imported: "popup_menu", local: "popup_menu" }], false],
      [38, "${NX_CUSTOM_TOOL_BARS}\\vb\\ColorReset.vb",
        null, true,
        [{ imported: "ColorReset", local: "ColorReset" }], false],
    ]);
  });

  test("注释/自由文本/样式/BITMAP/系统命令/系统名不误报，重定义通用名照计", () => {
    const f = parseFileSymbols("src/quiet.abr", [
      "TITLE Quiet GhostTitle", // 1
      "VERSION 170", // 2
      "BEGIN_GROUP HELP", // 3
      "CONTEXT_TITLE GhostContext", // 4
      "GROUP_STYLE DEFAULT", // 5
      "CASCADE_BUTTON HELP", // 6
      "LABEL Help GhostLabel", // 7
      "BUTTON HELP", // 8
      "LABEL Open GhostThing", // 9
      "MESSAGE Runs GhostMessage now", // 10
      "SYNONYMS GhostSyn, OtherSyn", // 11
      "RIBBON_STYLE LARGE_IMAGE", // 12
      "BITMAP GhostBitmap.bmp", // 13
      "ACCELERATOR Ctrl+GhostKey", // 14
      'ACTION "GhostCommand run"', // 15
      "BUTTON RealButton", // 16
      "ACTION RealButtonCallback", // 17
      "END_GROUP", // 18
      "HIDE UG_FILE_OPEN", // 19
      "SHOW HELP", // 20
      "! BUTTON GhostButton", // 21
      "! GROUP GhostGroup.grb", // 22
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["quiet", "function"],
        ["HELP", "class"],
        ["HELP", "function"],
        ["RealButton", "function"],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["RealButtonCallback", 17],
        ["HELP", 20],
      ]);
    expect(f.imports).toEqual([]);
  });

  test("无特征/CASCADE-only/含空格名/MODIFY-only 只基名、同名/跨 kind/基名口径", () => {
    const bare = parseFileSymbols("src/bare.abr",
      "BUTTON BareButton\nACTION bare_callback");
    expect(bare.defs.map((d) => d.name)).toEqual(["bare"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const attachmentOnly = parseFileSymbols("src/attachmentonly.abr", [
      "TITLE Custom",
      "VERSION 170",
      "CASCADE MyCascade.csb",
    ].join("\n"));
    expect(attachmentOnly.defs.map((d) => d.name)).toEqual(["attachmentonly"]);
    expect(attachmentOnly.refs).toEqual([]);
    expect(attachmentOnly.imports).toEqual([]);
    const spaceOnly = parseFileSymbols("src/space.abr", [
      "TITLE Utilita",
      "VERSION 170",
      "BUTTON Reset colori",
      "LABEL Reset colori...",
      "ACTION ColorReset.vb",
    ].join("\n"));
    expect(spaceOnly.defs.map((d) => d.name)).toEqual(["space"]);
    expect(spaceOnly.refs).toEqual([]);
    expect(spaceOnly.imports).toEqual([]);
    const patchOnly = parseFileSymbols("src/patch.abr", [
      "TITLE Patch",
      "VERSION 170",
      "MODIFY",
      "  BUTTON UG_FILE_OPEN",
      "  ACTIONS/REPLACE my_app_hello STANDARD",
      "END_OF_MODIFY",
    ].join("\n"));
    expect(patchOnly.defs.map((d) => d.name)).toEqual(["patch"]);
    expect(patchOnly.refs).toEqual([]);
    expect(patchOnly.imports).toEqual([]);
    const dup = parseFileSymbols("src/dup.abr", [
      "TITLE Dup", // 1
      "VERSION 170", // 2
      "BUTTON Param", // 3
      "BUTTON Param", // 4
      "BEGIN_GROUP Param", // 5
      "END_GROUP", // 6
      "BUTTON dup", // 7
      "HIDE Param", // 8
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["Param", "function", 3],
        ["Param", "class", 5],
      ]);
    expect(dup.refs.map((r) => [r.name, r.line]))
      .toEqual([["Param", 8]]);
    const unicode = parseFileSymbols("src/u.abr", [
      "TITLE U", // 1
      "VERSION 170", // 2
      "BUTTON Boutoné", // 3
      "BUTTON PlainButton", // 4
      "SHOW PlainButton", // 5
      "SHOW MissingButton", // 6
    ].join("\n"));
    expect(unicode.defs.map((d) => d.name))
      .toEqual(["u", "PlainButton"]);
    expect(unicode.refs.map((r) => r.name))
      .toEqual(["PlainButton", "MissingButton"]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写 .ABR 与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.abr",
      "not an attachment\nhello world << {");
    expect(garbage.defs.map((d) => d.name))
      .toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const partial = parseFileSymbols("src/partial.abr", [
      "TITLE Partial", // 1
      "VERSION 170", // 2
      "BEGIN_GROUP PartialGroup", // 3
      "BUTTON KeptButton", // 4
      "ACTION kept_callback", // 5
      'ACTION "unclosed GhostCommand', // 6
    ].join("\n"));
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "PartialGroup", "KeptButton"]);
    expect(partial.refs.map((r) => [r.name, r.line]))
      .toEqual([["kept_callback", 5]]);
    expect(partial.imports).toEqual([]);
    const empty = parseFileSymbols("src/empty.abr", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.abr",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1], ["MY_RIBBON_GROUP", 11],
      ["MY_RIBBON_CASCADE", 14], ["MY_GEN_TOOL", 15],
      ["MY_TOGGLE", 21], ["MY_DROPDOWN", 25],
      ["DropdownButton", 28], ["MY_APP", 30],
    ]);
    expect(crlf.refs).toHaveLength(21);
    expect(crlf.imports).toHaveLength(13);
    const bom = parseFileSymbols("src/bom.abr",
      "\uFEFF" + SINGLE);
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "SingleButton"]);
    expect(bom.refs.map((r) => r.name))
      .toEqual(["single_callback"]);
    const numeric = parseFileSymbols("src/123.abr", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("MY_RIBBON_GROUP");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.ABR", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.abr", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.abr", [
      "TITLE Main",
      "VERSION 170",
      "GROUP Shared.grb",
      "BEGIN_GROUP MainGroup",
      "BUTTON MainButton",
      "ACTION UndefCallback",
      "END_GROUP",
      "HIDE Shared",
    ].join("\n"));
    graph.upsertFile("lib/other.ttl",
      "@prefix Shared: <https://example.com/s#> ."
      + " Shared:item ex:rank ex:Shared .");
    graph.upsertFile("lib/m1.abr", SINGLE);
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("Shared")
      .map((d) => d.file)).toEqual(["lib/other.ttl"]);
    expect([...new Set(graph.referencesOf("Shared")
      .map((r) => r.file))].sort())
      .toEqual(["lib/other.ttl", "src/main.abr"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.abr"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("MainButton")
      .map((d) => d.file)).toEqual(["src/main.abr"]);
    expect(graph.definitionsOf("UndefCallback")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("UndefCallback")
      .map((r) => r.file))]).toEqual(["src/main.abr"]);
    expect(graph.importsOf("src/main.abr")
      .map((i) => [i.specifier, i.resolvedFile, i.external]))
      .toEqual([
        ["Shared.grb", null, true],
      ]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("MainButton")).toHaveLength(1);
    expect(restored.referencesOf("UndefCallback")).toHaveLength(1);
  });

  test("特殊形：DOCK/FOLDED/TOGGLE_APP/PLATFORM 选项/带参动作/裸容器 ID/MENU/AFTER/BEFORE/CREATE/EDIT", () => {
    const forms = parseFileSymbols("src/forms.abr", [
      "TITLE Forms", // 1
      "VERSION 170", // 2
      "DOCK TOP", // 3
      "BUTTON/FOLDED FoldedButton", // 4
      "LABEL Folded", // 5
      "RIBBON_STYLE ALWAYS_MEDIUM_IMAGE_AND_TEXT", // 6
      "TOGGLE_BUTTON /TOGGLE_APP ToggleAppButton", // 7
      "MENU_FILES toggle_app.men", // 8
      "ACTION toggle_callback", // 9
      "BUTTON/PLATFORM=(IX86WNT,X64WNT) PlatformButton", // 10
      'ACTIONS journal_run.py("arg") callback_with_args("x")', // 11
      'ACTION test_with_args("arg1", "arg2")', // 12
      "DROPDOWN BareDropdownId", // 13
      "DROPDOWN UG_DROPDOWN_ID", // 14
      "MENU MyMenu", // 15
      "AFTER AfterButton", // 16
      "BEFORE BeforeButton", // 17
      "CREATE TopName", // 18
      "EDIT EditName", // 19
    ].join("\n"));
    expect(forms.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["forms", "function", 1],
        ["FoldedButton", "function", 4],
        ["ToggleAppButton", "function", 7],
        ["PlatformButton", "function", 10],
      ]);
    expect(forms.refs.map((r) => [r.name, r.line])).toEqual([
      ["toggle_app", 8],
      ["toggle_callback", 9],
      ["journal_run", 11],
      ["callback_with_args", 11],
      ["test_with_args", 12],
      ["BareDropdownId", 13],
      ["MyMenu", 15],
      ["AfterButton", 16],
      ["BeforeButton", 17],
      ["TopName", 18],
      ["EditName", 19],
    ]);
    expect(forms.imports.map((i) => [i.specifier, i.names]))
      .toEqual([
        ["toggle_app.men",
          [{ imported: "toggle_app", local: "toggle_app" }]],
        ["journal_run.py",
          [{ imported: "journal_run", local: "journal_run" }]],
      ]);
  });

  test("嵌套与复合形：下拉/级联容器、MODIFY 应用按钮与既有按钮、分隔与敏感度", () => {
    const f = parseFileSymbols("src/flow.abr", [
      "TITLE Flow", // 1
      "VERSION 170", // 2
      "MODIFY", // 3
      "  APPLICATION_BUTTON UG_APP_SFEM", // 4
      "  MENU_FILES custom_simulation.men", // 5
      "  BUTTON CustomExisting", // 6
      "  LABEL Existing", // 7
      "  ACTION existing_callback", // 8
      "END_OF_MODIFY", // 9
      "BEGIN_DROPDOWN FirstDropdown", // 10
      "  DROPDOWN_STYLE AS_POPUP_MENU", // 11
      "  BUTTON FirstButton", // 12
      "  SEPARATOR", // 13
      "  BUTTON SecondButton", // 14
      "  SENSITIVITY OFF", // 15
      "  ACTION first_callback", // 16
      "END_DROPDOWN", // 17
      "BEGIN_CASCADE FirstCascade", // 18
      "  BUTTON ThirdButton", // 19
      "END_CASCADE", // 20
      "HIDE", // 21
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["flow", "function", 1],
        ["FirstDropdown", "class", 10],
        ["FirstButton", "function", 12],
        ["SecondButton", "function", 14],
        ["FirstCascade", "class", 18],
        ["ThirdButton", "function", 19],
      ]);
    expect(f.refs.map((r) => [r.name, r.line])).toEqual([
      ["custom_simulation", 5],
      ["CustomExisting", 6],
      ["existing_callback", 8],
      ["first_callback", 16],
    ]);
    expect(f.imports.map((i) => i.specifier)).toEqual([
      "custom_simulation.men",
    ]);
  });

  test("拒绝 .tm21 与 .txt，文案含 NX Menuscript Attachment，inspect code 收 .abr", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch580-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "myattachment.abr"), MAIN);
      writeFileSync(join(dir, "src", "single.abr"), SINGLE);
      expect(await inspectCode(dir, "myattachment"))
        .toContain("myattachment");
      expect(await inspectCode(dir, "MY_RIBBON_GROUP"))
        .toContain("MY_RIBBON_GROUP");
      expect(await inspectCode(dir, "MY_GEN_TOOL"))
        .toContain("MY_GEN_TOOL");
      expect(await inspectCode(dir, "single"))
        .toContain("single");
      expect(await inspectCode(dir, "SingleButton"))
        .toContain("SingleButton");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
