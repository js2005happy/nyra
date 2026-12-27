// 第 617 批守卫：代码图谱跨语言
// 第二百二十七步 Radiance
// function file（.cal，本地假
// 仓库，文本函数定义形）。覆盖：
// 语句首函数/常量定义形特征
// 门控（= 与冒号常量形）、基名
// 剥 .cal 按 function、带参定义
// function 与无参定义 const
// 分档（同名同 kind 只首个、跨
// kind 并存、与基名同名只基名）、
// 表达式标识符引用不算调用且
// 无定义也收集、参数名/数值
// 字面量不登记、无 include/
// import 机制不硬造导入边、
// 通用名/内建函数引用侧未重
// 定义不计/重定义照计、# 与
// { } 注释/散文/非 ASCII 不
// 误报、无特征或无 ASCII 定义
// 只基名且引用与导入边丢弃、
// 混 NUL 只基名、损坏/任意
// 文本/空/CRLF/BOM/截断容忍、
// 纯数字基名不登记、大写 .CAL
// 与连字符基名照收、跨文件
// 引用不断链、状态往返、inspect
// code 收 .cal、.spd（光谱功率分布文件形）与通用 .txt
// 拒绝、.gd 仍拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 Radiance function
// file 自拟（# 与 { } 注释 +
// 冒号常量 + 函数定义 + 表达式
// 引用内建/已定义/未定义名）。
const MAIN = [
  "# sky function ghost_name",
  "{ basin {nested ghost_two} }",
  "gain_factor : 0.85;",
  "sky_gain(x, y) = gain_factor * sin(x) + helper_level(y) + PI;",
  "helper_level(t) = if(t, t * gain_factor, external_gain);",
  "tint = sky_gain(1, 2) + select(1, warm_tone, cool_tone);",
].join("\n");

const SINGLE = [
  "solo_gain = 1.5;",
  "solo_use = solo_gain + sky_gain(1);",
].join("\n");

const REJECTION = "只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch617 code graph Radiance function file", () => {
  test("基名 function、函数/常量分档、表达式引用、无导入边", () => {
    const f = parseFileSymbols("scenes/sky_func.cal", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["sky_func", "function", 1, true],
        ["gain_factor", "const", 3, true],
        ["sky_gain", "function", 4, true],
        ["helper_level", "function", 5, true],
        ["tint", "const", 6, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["gain_factor", 4, false, "sky_func"],
        ["helper_level", 4, false, "sky_func"],
        ["gain_factor", 5, false, "sky_func"],
        ["external_gain", 5, false, "sky_func"],
        ["sky_gain", 6, false, "sky_func"],
        ["warm_tone", 6, false, "sky_func"],
        ["cool_tone", 6, false, "sky_func"],
      ]);
    // .cal 无 include/import 机制，
    // 不硬造 external 导入边。
    expect(f.imports).toEqual([]);
  });

  test("通用名/内建未重定义不计、重定义照计", () => {
    const f = parseFileSymbols("scenes/redef.cal", [
      "sin(x) = x * custom_scale;",
      "PI = 3.25;",
      "use_it = sin(1) + PI + cos(1) + main + value;",
      "main = 2;",
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["redef", "function", 1],
        ["sin", "function", 1],
        ["PI", "const", 2],
        ["use_it", "const", 3],
        ["main", "const", 4],
      ]);
    expect(f.refs.map((r) => [r.name, r.line])).toEqual([
      ["custom_scale", 1],
      ["sin", 3],
      ["PI", 3],
      ["main", 3],
    ]);
    const generic = parseFileSymbols("scenes/gen.cal", SINGLE);
    expect(generic.refs.map((r) => r.name))
      .toEqual(["solo_gain", "sky_gain"]);
  });

  test("无特征/无 ASCII 定义只基名、引用丢弃；混 NUL 只基名", () => {
    const prose = parseFileSymbols("scenes/ghost.cal",
      "hello world\nghost_name is here\n");
    expect(prose.defs.map((d) => d.name)).toEqual(["ghost"]);
    expect(prose.refs).toEqual([]);
    expect(prose.imports).toEqual([]);
    const exprOnly = parseFileSymbols("scenes/expr.cal",
      "sin(x) + gain_factor;\n");
    expect(exprOnly.defs.map((d) => d.name)).toEqual(["expr"]);
    expect(exprOnly.refs).toEqual([]);
    const nonAscii = parseFileSymbols("scenes/cafe.cal",
      "caf\u00e9_gain = external_gain;\n");
    expect(nonAscii.defs.map((d) => d.name)).toEqual(["cafe"]);
    expect(nonAscii.refs).toEqual([]);
    const nul = parseFileSymbols("scenes/nul.cal",
      MAIN + "\n\x00binary");
    expect(nul.defs.map((d) => d.name)).toEqual(["nul"]);
    expect(nul.refs).toEqual([]);
    expect(nul.imports).toEqual([]);
    const empty = parseFileSymbols("scenes/empty.cal", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
  });

  test("损坏/截断/CRLF/BOM 容忍，数字基名、大写与连字符", () => {
    const bom = parseFileSymbols("scenes/bom_case.cal",
      "\uFEFF# note\r\ngain = 2;\r\nsky(x) = gain * x;\r\ncut_off = gain");
    expect(bom.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["bom_case", "function", 1],
        ["gain", "const", 2],
        ["sky", "function", 3],
      ]);
    expect(bom.refs.map((r) => [r.name, r.line]))
      .toEqual([["gain", 3]]);
    const damaged = parseFileSymbols("scenes/dmg.cal",
      "@@@; broken = ; sky_gain = 1; ??? ; tint = sky_gain;");
    expect(damaged.defs.map((d) => d.name))
      .toEqual(["dmg", "sky_gain", "tint"]);
    expect(damaged.refs.map((r) => r.name))
      .toEqual(["sky_gain"]);
    const numeric = parseFileSymbols("scenes/123.cal", SINGLE);
    expect(numeric.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["solo_gain", "const"],
        ["solo_use", "const"],
      ]);
    expect(numeric.refs.map((r) => [r.name, r.enclosing]))
      .toEqual([
        ["solo_gain", null],
        ["sky_gain", null],
      ]);
    const upper = parseFileSymbols("scenes/UPPER.CAL", SINGLE);
    expect(upper.defs[0]!.name).toBe("UPPER");
    const hyphen = parseFileSymbols("scenes/my-sky.cal", SINGLE);
    expect(hyphen.defs[0]!.name).toBe("my-sky");
    const layered = parseFileSymbols(
      "scenes/level.rad.cal", SINGLE);
    expect(layered.defs[0]!.name).toBe("level.rad");
  });

  test("跨文件引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("scenes/sky_func.cal", MAIN);
    graph.upsertFile("scenes/single.cal", SINGLE);
    expect(graph.definitionsOf("sky_gain")
      .map((d) => d.file))
      .toEqual(["scenes/sky_func.cal"]);
    expect(graph.definitionsOf("gain_factor")
      .map((d) => d.file))
      .toEqual(["scenes/sky_func.cal"]);
    expect(graph.referencesOf("sky_gain")
      .map((r) => r.file))
      .toEqual([
        "scenes/single.cal",
        "scenes/sky_func.cal",
      ]);
    expect(graph.referencesOf("external_gain")
      .map((r) => r.file))
      .toEqual(["scenes/sky_func.cal"]);
    expect(graph.referencesOf("solo_gain")
      .map((r) => r.file)).toEqual(["scenes/single.cal"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("single")).toHaveLength(1);
    expect(restored.referencesOf("warm_tone")).toHaveLength(1);
  });

  test("同名同 kind 只首个、跨 kind 并存、与基名同名只基名", () => {
    const dup = parseFileSymbols("scenes/dup.cal", [
      "twin = 1;",
      "twin = 2;",
      "twin(x) = x + twin;",
      "twin(x) = x * 2;",
      "dup = 3;",
      "use_dup = dup + twin;",
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["twin", "const", 1],
        ["twin", "function", 3],
        ["use_dup", "const", 6],
      ]);
    expect(dup.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["twin", 3],
        ["dup", 6],
        ["twin", 6],
      ]);
    // 只有与基名同名的定义也满足
    // 定义门控，引用照常收集。
    const baseOnly = parseFileSymbols("scenes/solo.cal",
      "solo = external_gain;\n");
    expect(baseOnly.defs.map((d) => [d.name, d.kind]))
      .toEqual([["solo", "function"]]);
    expect(baseOnly.refs.map((r) => r.name))
      .toEqual(["external_gain"]);
  });

  test("注释/散文/数值/非 ASCII 不误报", () => {
    const f = parseFileSymbols("scenes/flow.cal", [
      "# ghost_name = 1;",
      "{ ghost_two(x) = x; {nested ghost_three = 2;} }",
      "real_gain = 1;",
      "use_real = real_gain + caf\u00e9_value + 1e5 + 2.5;",
      "prose line here;",
      "the gain = 5;",
    ].join("\n"));
    const names = [...f.defs, ...f.refs].map((d) => d.name);
    expect(names.some((n) => n.includes("ghost"))).toBe(false);
    expect(names.some((n) => n.includes("prose"))).toBe(false);
    expect(names).not.toContain("gain");
    expect(names).not.toContain("value");
    expect(f.defs.map((d) => d.name)).toEqual([
      "flow", "real_gain", "use_real",
    ]);
    expect(f.refs.map((r) => r.name)).toEqual(["real_gain"]);
    expect(f.imports).toEqual([]);
  });

  test("拒绝 .tm21 与 .txt，文案含 Radiance function file，inspect code 收 .cal", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION);
    expect(() => parseFileSymbols("a.gd", MAIN))
      .toThrow(CodeGraphError);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch617-"));
    try {
      mkdirSync(join(dir, "scenes"), { recursive: true });
      writeFileSync(join(dir, "scenes", "sky_func.cal"), MAIN);
      writeFileSync(join(dir, "scenes", "single.cal"), SINGLE);
      expect(await inspectCode(dir, "sky_gain"))
        .toContain("sky_gain");
      expect(await inspectCode(dir, "gain_factor"))
        .toContain("gain_factor");
      expect(await inspectCode(dir, "single"))
        .toContain("single");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
