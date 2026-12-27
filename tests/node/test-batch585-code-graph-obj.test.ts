// 第 585 批守卫：代码图谱跨语言第一百九十五步
// Wavefront OBJ（.obj，本地假仓库）。
// 覆盖：o 对象名 class、g 组名
// const（一行多名）、usemtl/
// usemap 引用、mtllib/maplib/
// shadow_obj/trace_obj/call
// 导入边（多文件、同 specifier
// 只首条）、v/vt/vn/vp 与
// p/l/f 索引（含 /vt/vn 与负
// 索引）、自由曲面与渲染语句、
// 注释/数值/csh/未知行不误报、
// 通用名/关键词未重定义不计/
// 重定义照计、无特征/无 ASCII
// 定义只基名（引用与导入边
// 丢弃）、同名/跨 kind/基名
// 口径、非 ASCII/纯数字/含
// 空格名不登记、损坏/任意
// 文本/空/CRLF/BOM/截断/续行
// 容忍、纯数字基名不登记、
// 大写 .OBJ 与连字符基名照收、
// 语句头只认小写、跨文件定义
// 与无定义引用不断链、状态
// 往返、inspect code 收 .obj、
// .spd（光谱功率分布文件形）
// 与通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 Wavefront 公开 OBJ 规范自拟。
const GEOM = [
  "v 0 0 0",
  "v 1 0 0",
  "v 0 1 0",
  "vt 0 0",
  "vn 0 0 1",
  "f 1/1/1 2/1/1 -1//1",
];

const MAIN = [
  "# bracket mesh GhostComment",
  "mtllib materials.mtl shared.mtl",
  "mtllib materials.mtl",
  "o Bracket-A",
  "g Front_Group Shared_Group",
  "usemtl Steel-Blue",
  "s 1",
  ...GEOM,
  "o Cover_B",
  "g Front_Group",
  "usemtl UNDEF_MAT",
  "shadow_obj shadow\\cast_shadow.obj",
  "trace_obj refs/reflect.obj",
  "call parts/inner.obj 1",
  "maplib maps.mtl",
  "usemap Marble_Map",
  ...GEOM,
  "o Bracket-A",
  "g Shared_Group",
].join("\n");

const SINGLE = [
  "mtllib single.mtl",
  "o Only_Part",
  "g Only_Group",
  "usemtl Only_Mat",
  ...GEOM,
].join("\n");

const REJECTION = "只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch585 code graph Wavefront OBJ", () => {
  test("o/g 登记、usemtl/usemap 引用、多类导入边与同 specifier 只首条", () => {
    const f = parseFileSymbols("src/bracket.obj", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["bracket", "function", 1, true],
        ["Bracket-A", "class", 4, true],
        ["Front_Group", "const", 5, true],
        ["Shared_Group", "const", 5, true],
        ["Cover_B", "class", 14, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["materials", 2, false, "bracket"],
        ["shared", 2, false, "bracket"],
        ["Steel-Blue", 6, false, "bracket"],
        ["Front_Group", 15, false, "bracket"],
        ["UNDEF_MAT", 16, false, "bracket"],
        ["cast_shadow", 17, false, "bracket"],
        ["reflect", 18, false, "bracket"],
        ["inner", 19, false, "bracket"],
        ["maps", 20, false, "bracket"],
        ["Marble_Map", 21, false, "bracket"],
        ["Bracket-A", 28, false, "bracket"],
        ["Shared_Group", 29, false, "bracket"],
      ]);
    expect(f.imports.map((e) => [
      e.specifier, e.line, e.resolvedFile, e.external,
      e.names, e.reexport,
    ])).toEqual([
      ["materials.mtl", 2, null, true,
        [{ imported: "materials", local: "materials" }], false],
      ["shared.mtl", 2, null, true,
        [{ imported: "shared", local: "shared" }], false],
      ["shadow\\cast_shadow.obj", 17, null, true,
        [{ imported: "cast_shadow", local: "cast_shadow" }], false],
      ["refs/reflect.obj", 18, null, true,
        [{ imported: "reflect", local: "reflect" }], false],
      ["parts/inner.obj", 19, null, true,
        [{ imported: "inner", local: "inner" }], false],
      ["maps.mtl", 20, null, true,
        [{ imported: "maps", local: "maps" }], false],
    ]);
    const single = parseFileSymbols("src/single.obj", SINGLE);
    expect(single.defs.map((d) => d.name)).toEqual([
      "single", "Only_Part", "Only_Group",
    ]);
    expect(single.refs.map((r) => r.name)).toEqual([
      "single", "Only_Mat",
    ]);
    expect(single.imports.map((e) => e.specifier))
      .toEqual(["single.mtl"]);
  });

  test("注释/数值/csh/未知行不误报，通用名未重定义不计、重定义照计", () => {
    const quiet = parseFileSymbols("src/quiet.obj", [
      "o Plain_Part",
      "g Plain_Group",
      "usemtl default",
      "usemap off",
      "s off",
      "bevel on",
      ...GEOM,
      "# GhostComment Plain_Part",
      "v Ghost 0 0",
      "unknown Ghost_Line",
      "csh echo Ghost_Cmd",
    ].join("\n"));
    expect(quiet.defs.map((d) => [d.name, d.kind])).toEqual([
      ["quiet", "function"],
      ["Plain_Part", "class"],
      ["Plain_Group", "const"],
    ]);
    expect(quiet.refs).toEqual([]);
    expect(quiet.imports).toEqual([]);
    const names = [...quiet.defs, ...quiet.refs]
      .map((d) => d.name);
    expect(names.some((n) => n.includes("Ghost"))).toBe(false);
    const redefined = parseFileSymbols("src/kw.obj", [
      "o f",
      "g off default",
      "usemtl default",
      "v 0 0 0",
      "v 1 0 0",
      "v 0 1 0",
      "s off",
      "f 1 2 3",
      "f -3 -2 -1",
    ].join("\n"));
    expect(redefined.defs.map((d) => d.name)).toEqual([
      "kw", "f", "off", "default",
    ]);
    // usemtl default 与 s off 在重定义后照计，
    // 两行 f 语句头在对象名 f 重定义后照计。
    expect(redefined.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["default", 3],
        ["off", 7],
        ["f", 8],
        ["f", 9],
      ]);
  });

  test("无特征/无 ASCII 定义只基名、同名/基名口径、非 ASCII 名不登记", () => {
    const bare = parseFileSymbols("src/bare.obj",
      "not an obj\nv Ghost 0 0\nf a b c\no Ghost_Part");
    expect(bare.defs.map((d) => d.name)).toEqual(["bare"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const lonely = parseFileSymbols("src/lonely.obj", [
      "o Lonely_Part",
      "g Lonely_Group",
      "usemtl Ghost_Mat",
      "mtllib ghost.mtl",
    ].join("\n"));
    expect(lonely.defs.map((d) => d.name)).toEqual(["lonely"]);
    expect(lonely.refs).toEqual([]);
    expect(lonely.imports).toEqual([]);
    const noDef = parseFileSymbols("src/nodef.obj", [
      "mtllib ghost.mtl",
      "usemtl Ghost_Mat",
      ...GEOM,
    ].join("\n"));
    expect(noDef.defs.map((d) => d.name)).toEqual(["nodef"]);
    expect(noDef.refs).toEqual([]);
    expect(noDef.imports).toEqual([]);
    const unicode = parseFileSymbols("src/u.obj", [
      "o café123",
      "g 123Group",
      "o My Part",
      "o PLAIN1",
      ...GEOM,
    ].join("\n"));
    expect(unicode.defs.map((d) => d.name)).toEqual([
      "u", "PLAIN1",
    ]);
    expect(unicode.refs).toEqual([]);
    const baseSame = parseFileSymbols("src/PRODUCT.obj", [
      "o PRODUCT",
      "g PRODUCT",
      "o Other_Part",
      "usemtl PRODUCT",
      ...GEOM,
    ].join("\n"));
    expect(baseSame.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["PRODUCT", "function"],
        ["Other_Part", "class"],
      ]);
    expect(baseSame.refs.map((r) => r.name)).toEqual([
      "PRODUCT",
    ]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断/续行容忍，纯数字基名不登记，大写 .OBJ 与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.obj",
      "not an obj file\nhello world << {");
    expect(garbage.defs.map((d) => d.name)).toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const partial = parseFileSymbols("src/partial.obj", [
      "o Partial_Part",
      "g Partial_Group",
      "v 0 0 0",
    ].join("\n"));
    expect(partial.defs.map((d) => d.name)).toEqual([
      "partial", "Partial_Part", "Partial_Group",
    ]);
    const continued = parseFileSymbols("src/cont.obj", [
      "o Cont_Part # GhostComment",
      "g Cont_Group",
      "v 0 0 0 # vertex",
      "v 1 0 0",
      "v 0 1 0",
      "f 1 2 \\",
      " 3",
    ].join("\n"));
    expect(continued.defs.map((d) => d.name)).toEqual([
      "cont", "Cont_Part", "Cont_Group",
    ]);
    expect(continued.refs).toEqual([]);
    const empty = parseFileSymbols("src/empty.obj", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.obj",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => d.name)).toEqual(
      parseFileSymbols("src/Crlf.obj", MAIN)
        .defs.map((d) => d.name));
    expect(crlf.refs).toHaveLength(12);
    expect(crlf.imports).toHaveLength(6);
    const bom = parseFileSymbols("src/bom.obj",
      "\uFEFF" + SINGLE);
    expect(bom.defs.map((d) => d.name)).toEqual([
      "bom", "Only_Part", "Only_Group",
    ]);
    const numeric = parseFileSymbols("src/123.obj", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("Bracket-A");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.OBJ", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.obj", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
    const upperKw = parseFileSymbols("src/upperkw.obj", [
      "O Upper_Part",
      "V 0 0 0",
      "F 1 1 1",
    ].join("\n"));
    expect(upperKw.defs.map((d) => d.name))
      .toEqual(["upperkw"]);
    expect(upperKw.refs).toEqual([]);
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.obj", [
      "mtllib main.mtl",
      "o Main_Part",
      "g Main_Group",
      "usemtl top_face",
      ...GEOM,
      "usemtl UNDEF_MAT",
    ].join("\n"));
    graph.upsertFile("lib/other.ttl",
      "@prefix top_face: <https://example.com/s#> ."
      + " top_face:item ex:rank ex:top_face .");
    graph.upsertFile("lib/m1.obj", SINGLE);
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("top_face")
      .map((d) => d.file)).toEqual(["lib/other.ttl"]);
    expect([...new Set(graph.referencesOf("top_face")
      .map((r) => r.file))].sort())
      .toEqual(["lib/other.ttl", "src/main.obj"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.obj"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("Main_Part")
      .map((d) => d.file)).toEqual(["src/main.obj"]);
    expect(graph.definitionsOf("Main_Group")
      .map((d) => d.file)).toEqual(["src/main.obj"]);
    expect(graph.definitionsOf("UNDEF_MAT")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("UNDEF_MAT")
      .map((r) => r.file))]).toEqual(["src/main.obj"]);
    expect(graph.importsOf("src/main.obj")
      .map((e) => e.specifier)).toEqual(["main.mtl"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Main_Part")).toHaveLength(1);
    expect(restored.referencesOf("UNDEF_MAT"))
      .toHaveLength(1);
  });

  test("特殊形：跨 kind 同名并存、无名 o/g 与空语句、多词名与非 ASCII 组名不登记", () => {
    const f = parseFileSymbols("src/special.obj", [
      "o Same_Name",
      "g Same_Name Same_Name",
      "o",
      "g",
      "usemtl",
      "mtllib",
      "v 0 0 0",
      "f 1 1 1",
      "l 1 1",
      "p 1",
      "o My Part",
      "usemtl Two Words",
      "g café123 123Group Valid_Group",
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["special", "function", 1],
        ["Same_Name", "class", 1],
        ["Same_Name", "const", 2],
        ["Valid_Group", "const", 13],
      ]);
    // g 行内第二个 Same_Name 同 kind 后续计引用。
    expect(f.refs.map((r) => [r.name, r.line])).toEqual([
      ["Same_Name", 2],
    ]);
    expect(f.imports).toEqual([]);
  });

  test("自由曲面与渲染语句：cstype/deg/surf/parm/trim/end/curv/con 与 lod/mg/插值容忍", () => {
    const f = parseFileSymbols("src/flow.obj", [
      "o Flow_Part",
      "g Flow_Group",
      "cstype rat bspline",
      "deg 3 3",
      "bmat u 1 0 0 1",
      "step 1 1",
      "vp 0 0",
      "vp 1 0",
      "v 0 0 0",
      "v 1 0 0",
      "v 0 1 0",
      "v 1 1 0",
      "surf 0 1 0 1 1 2 \\",
      " 3 4",
      "parm u 0 1",
      "parm v 0 1",
      "trim 0 1 1",
      "hole 0 1 1",
      "scrv 0 1 1",
      "sp 1",
      "end",
      "curv 0 1 1 2",
      "curv2 1 2",
      "con 1 0 1 1 2 0 1 1",
      "ctech cparm 0.5",
      "stech cparma 1 1",
      "lod 50",
      "mg 1 0.5",
      "c_interp on",
      "d_interp off",
      "material Ghost_Material",
    ].join("\n"));
    expect(f.defs.map((d) => d.name)).toEqual([
      "flow", "Flow_Part", "Flow_Group",
    ]);
    expect(f.refs).toEqual([]);
    expect(f.imports).toEqual([]);
    const names = [...f.defs, ...f.refs].map((d) => d.name);
    expect(names.some((n) => n.includes("Ghost")
      || n.includes("GHOST"))).toBe(false);
  });

  test("拒绝 .tm21 与 .txt，文案含 Wavefront OBJ，inspect code 收 .obj", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch585-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "bracket.obj"), MAIN);
      writeFileSync(join(dir, "src", "single.obj"), SINGLE);
      expect(await inspectCode(dir, "bracket"))
        .toContain("bracket");
      expect(await inspectCode(dir, "Bracket-A"))
        .toContain("Bracket-A");
      expect(await inspectCode(dir, "Front_Group"))
        .toContain("Front_Group");
      expect(await inspectCode(dir, "Cover_B"))
        .toContain("Cover_B");
      expect(await inspectCode(dir, "single"))
        .toContain("single");
      expect(await inspectCode(dir, "Only_Part"))
        .toContain("Only_Part");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
