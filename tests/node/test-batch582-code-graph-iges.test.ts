// 第 582 批守卫：代码图谱跨语言第一百九十二步
// IGES（.iges/.igs，本地假仓库）。
// 覆盖：80 列 S/G/D/P/T 段、
// Global 产品/文件主干引用、
// DE 实体类型名/标签登记、
// 同类型/同标签后续引用、
// DE 指针字段与 P 段已知
// 指针位按 DE 序号解析、
// Start/Hollerith/自由文本与
// 通用名不误报、通用名重
// 定义照计、无特征/无 ASCII
// 定义只基名（引用丢弃）、
// Indigo XML .igs 同名保守、
// 同名/跨 kind/基名口径、
// 非 ASCII 标签不登记、损坏/
// 任意文本/空/CRLF/BOM/截断
// 容忍、纯数字基名不登记、
// 大写 .IGS 与连字符基名照
// 收、自定义分隔符/压缩格式/
// 416 外部引用不建导入边/
// 子图指针/P 段补登/DE 指针
// 字段/形式号、多行 P 记录与
// Hollerith 跨行、跨文件定义
// 与无定义引用不断链、状态
// 往返、inspect code 收
// .iges/.igs、.spd（光谱功率分布文件形）与
// 通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 IGES 5.3 固定格式自拟（80 列卡片）。
const card = (data: string, section: string, seq: number) =>
  data.padEnd(72).slice(0, 72) + section
  + String(seq).padStart(7, "0");
const pCard = (data: string, deSeq: number, seq: number) =>
  data.padEnd(64).slice(0, 64) + " "
  + String(deSeq).padStart(7, "0") + "P"
  + String(seq).padStart(7, "0");
const h = (value: string) => `${value.length}H${value}`;
const globalText = (product: string, fileName: string,
  receiver = "") =>
  `,,${h(product)},${h(fileName)},6HGhostS,3H1.0,`
  + "32,38,6,308,15,"
  + (receiver ? h(receiver) : "")
  + ",1.0,2,2HMM,1,0.01,15H20260101.000000,"
  + "0.001,0.0,11HGhostAuthor,4HAcme,11,0,,;";
const globalCards = (text: string) => {
  const cards: string[] = [];
  for (let at = 0; at < text.length; at += 72) {
    cards.push(card(text.slice(at, at + 72),
      "G", cards.length + 1));
  }
  return cards;
};
type EntitySpec = {
  type: number; label?: string; transform?: number;
  view?: number; color?: number; level?: number;
  lineFont?: number; structure?: number; form?: number;
};
const deCards = (entities: EntitySpec[]) => {
  const field = (value: string | number) =>
    String(value).padStart(8, " ");
  const cards: string[] = [];
  entities.forEach((entity, at) => {
    cards.push(card([
      entity.type, at + 1, entity.structure ?? 0,
      entity.lineFont ?? 0, entity.level ?? 0,
      entity.view ?? 0, entity.transform ?? 0, 0,
      "00000000",
    ].map(field).join(""), "D", at * 2 + 1));
    cards.push(card([
      entity.type, 0, entity.color ?? 0, 1,
      entity.form ?? 0, "", "", entity.label ?? "", 0,
    ].map(field).join(""), "D", at * 2 + 2));
  });
  return cards;
};
const assemble = (entities: EntitySpec[],
  pTexts: string[], global: string,
  start = "GhostStart PRODUCT_LINE bracket") => [
  card(start, "S", 1),
  ...globalCards(global),
  ...deCards(entities),
  ...pTexts.map((text, at) => pCard(text, at * 2 + 1, at + 1)),
  card("S0000001G0000002D0000014P0000007", "T", 1),
].join("\n");

const MAIN = assemble([
  { type: 124, label: "XFORM1" },
  { type: 110, label: "EDGE_A", transform: 1 },
  { type: 110, label: "EDGE_B", transform: 1 },
  { type: 100, label: "ARC_A" },
  { type: 102, label: "CHAIN1" },
  { type: 128, label: "SURF_A" },
  { type: 144, label: "FACE_A" },
], [
  "124,1.,0.,0.,0.,0.,1.,0.,0.,0.,0.,1.,0.;",
  "110,0.,0.,0.,1.,1.,1.;",
  "110,1.,1.,1.,2.,2.,2.;",
  "100,0.,0.,0.,1.,0.,0.,1.;",
  "102,2,3,5;",
  "128,1,1,1,1,0,0,0,0,0.;",
  "144,11,1,9,0;",
], globalText("BRACKETX", "other_part.igs"));

const SINGLE = assemble([
  { type: 110, label: "ONLY1" },
], [
  "110,0.,0.,0.,1.,1.,1.;",
], globalText("single", "single.igs"));

const REJECTION = "只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch582 code graph IGES", () => {
  test("实体类型/标签登记、Global 与指针引用、无导入边", () => {
    const f = parseFileSymbols("src/bracket.iges", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["bracket", "function", 1, true],
        ["TRANSFORMATION_MATRIX", "class", 4, true],
        ["XFORM1", "const", 5, true],
        ["LINE", "class", 6, true],
        ["EDGE_A", "const", 7, true],
        ["EDGE_B", "const", 9, true],
        ["CIRCULAR_ARC", "class", 10, true],
        ["ARC_A", "const", 11, true],
        ["COMPOSITE_CURVE", "class", 12, true],
        ["CHAIN1", "const", 13, true],
        ["RATIONAL_B_SPLINE_SURFACE", "class", 14, true],
        ["SURF_A", "const", 15, true],
        ["TRIMMED_PARAMETRIC_SURFACE", "class", 16, true],
        ["FACE_A", "const", 17, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["BRACKETX", 2, false, "bracket"],
        ["other_part", 2, false, "bracket"],
        ["XFORM1", 6, false, "bracket"],
        ["TRANSFORMATION_MATRIX", 6, false, "bracket"],
        ["LINE", 8, false, "bracket"],
        ["XFORM1", 8, false, "bracket"],
        ["TRANSFORMATION_MATRIX", 8, false, "bracket"],
        ["EDGE_A", 22, false, "bracket"],
        ["LINE", 22, false, "bracket"],
        ["EDGE_B", 22, false, "bracket"],
        ["LINE", 22, false, "bracket"],
        ["SURF_A", 24, false, "bracket"],
        ["RATIONAL_B_SPLINE_SURFACE", 24, false, "bracket"],
        ["CHAIN1", 24, false, "bracket"],
        ["COMPOSITE_CURVE", 24, false, "bracket"],
      ]);
    expect(f.imports).toEqual([]);
    const igs = parseFileSymbols("src/single.igs", SINGLE);
    expect(igs.defs.map((d) => d.name)).toEqual([
      "single", "LINE", "ONLY1",
    ]);
    expect(igs.refs).toEqual([]);
    expect(igs.imports).toEqual([]);
  });

  test("Start/Hollerith/自由文本/通用名不误报，通用名重定义照计", () => {
    const f = parseFileSymbols("src/quiet.iges", assemble([
      { type: 116, label: "PT_A" },
      { type: 212, label: "NOTE_A" },
      { type: 999, label: "MYSTERY1" },
      { type: 406, label: "LINE" },
      { type: 406, label: "PROP_B" },
      { type: 402, label: "GROUP_A" },
    ], [
      "116,0.,0.,0.;",
      "212,1,10HGhostTextX,0.,0.;",
      "999,1,3;",
      "406,15,1,7HPropNam;",
      "406,15,1,7HPropNam;",
      "402,1,7;",
    ], globalText("LINE", "quiet.iges")));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["quiet", "function", 1],
        ["POINT", "class", 4],
        ["PT_A", "const", 5],
        ["GENERAL_NOTE", "class", 6],
        ["NOTE_A", "const", 7],
        ["MYSTERY1", "const", 9],
        ["PROPERTY", "class", 10],
        ["LINE", "const", 11],
        ["PROP_B", "const", 13],
        ["ASSOCIATIVITY_INSTANCE", "class", 14],
        ["GROUP_A", "const", 15],
      ]);
    expect(f.refs.map((r) => [r.name, r.line])).toEqual([
      ["LINE", 2],
      ["PROPERTY", 12],
      ["LINE", 21],
      ["PROPERTY", 21],
    ]);
    expect(f.imports).toEqual([]);
    const names = [...f.defs, ...f.refs].map((d) => d.name);
    expect(names.some((n) => n.includes("Ghost"))).toBe(false);
    expect(names).not.toContain("PropNam");
  });

  test("无特征/无 ASCII 定义只基名、同名/跨 kind/基名口径、非 ASCII 标签不登记", () => {
    const bare = parseFileSymbols("src/bare.iges",
      "#10=PRODUCT('x','Bare','',());");
    expect(bare.defs.map((d) => d.name)).toEqual(["bare"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const indigo = parseFileSymbols("src/scene.igs",
      "<?xml version=\"1.0\"?><scene><mesh/></scene>");
    expect(indigo.defs.map((d) => d.name)).toEqual(["scene"]);
    expect(indigo.refs).toEqual([]);
    const noDef = parseFileSymbols("src/nodef.iges",
      assemble([{ type: 999 }], ["999,1,3;"],
        globalText("GHOSTPROD", "other.igs")));
    expect(noDef.defs.map((d) => d.name)).toEqual(["nodef"]);
    expect(noDef.refs).toEqual([]);
    expect(noDef.imports).toEqual([]);
    const dup = parseFileSymbols("src/dup.iges", assemble([
      { type: 110, label: "DUP_A" },
      { type: 110, label: "DUP_A" },
      { type: 100, label: "LINE" },
    ], [
      "110,0.,0.,0.,1.,1.,1.;",
      "110,1.,1.,1.,2.,2.,2.;",
      "100,0.,0.,0.,1.,0.,0.,1.;",
    ], globalText("dup", "dup.iges")));
    expect(dup.defs.map((d) => [d.name, d.kind])).toEqual([
      ["dup", "function"],
      ["LINE", "class"],
      ["DUP_A", "const"],
      ["CIRCULAR_ARC", "class"],
      ["LINE", "const"],
    ]);
    expect(dup.refs.map((r) => r.name)).toEqual([
      "LINE", "DUP_A",
    ]);
    const unicode = parseFileSymbols("src/u.iges", assemble([
      { type: 116, label: "café123" },
      { type: 116, label: "PLAIN1" },
    ], [
      "116,0.,0.,0.;",
      "116,1.,1.,1.;",
    ], globalText("u", "u.iges")));
    expect(unicode.defs.map((d) => d.name)).toEqual([
      "u", "POINT", "PLAIN1",
    ]);
    const baseSame = parseFileSymbols("src/PRODUCT.iges",
      assemble([
        { type: 116, label: "PRODUCT" },
        { type: 116, label: "PRODUCT" },
      ], [
        "116,0.,0.,0.;",
        "116,1.,1.,1.;",
      ], globalText("PRODUCT", "PRODUCT.iges")));
    expect(baseSame.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["PRODUCT", "function"],
        ["POINT", "class"],
      ]);
    expect(baseSame.refs.map((r) => r.name)).toEqual([
      "POINT", "PRODUCT",
    ]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写 .IGS 与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.iges",
      "not an iges file\nhello world << {");
    expect(garbage.defs.map((d) => d.name)).toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const partialLines = assemble([
      { type: 110, label: "PART1" },
      { type: 100, label: "PART2" },
    ], [
      "110,0.,0.,0.,1.,1.,1.;",
      "100,0.,",
    ], globalText("partial", "partial.iges"))
      .split("\n").slice(0, -1);
    const partial = parseFileSymbols("src/partial.iges",
      partialLines.join("\n"));
    expect(partial.defs.map((d) => d.name)).toEqual([
      "partial", "LINE", "PART1",
      "CIRCULAR_ARC", "PART2",
    ]);
    expect(partial.refs).toEqual([]);
    expect(partial.imports).toEqual([]);
    const empty = parseFileSymbols("src/empty.iges", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.iges",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1],
      ["TRANSFORMATION_MATRIX", 4], ["XFORM1", 5],
      ["LINE", 6], ["EDGE_A", 7], ["EDGE_B", 9],
      ["CIRCULAR_ARC", 10], ["ARC_A", 11],
      ["COMPOSITE_CURVE", 12], ["CHAIN1", 13],
      ["RATIONAL_B_SPLINE_SURFACE", 14], ["SURF_A", 15],
      ["TRIMMED_PARAMETRIC_SURFACE", 16], ["FACE_A", 17],
    ]);
    expect(crlf.refs).toHaveLength(15);
    expect(crlf.imports).toEqual([]);
    const bom = parseFileSymbols("src/bom.igs",
      "\uFEFF" + SINGLE);
    expect(bom.defs.map((d) => d.name)).toEqual([
      "bom", "LINE", "ONLY1",
    ]);
    const numeric = parseFileSymbols("src/123.iges", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name)
      .toBe("TRANSFORMATION_MATRIX");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.IGS", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.iges", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.iges", assemble([
      { type: 110, label: "EDGE_A" },
    ], [
      "110,0.,0.,0.,1.,1.,1.;",
    ], globalText("top_face", "other_part.igs",
      "UNDEF_PROD")));
    graph.upsertFile("lib/other.ttl",
      "@prefix top_face: <https://example.com/s#> ."
      + " top_face:item ex:rank ex:top_face .");
    graph.upsertFile("lib/m1.igs", SINGLE);
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("top_face")
      .map((d) => d.file)).toEqual(["lib/other.ttl"]);
    expect([...new Set(graph.referencesOf("top_face")
      .map((r) => r.file))].sort())
      .toEqual(["lib/other.ttl", "src/main.iges"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.igs"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("EDGE_A")
      .map((d) => d.file)).toEqual(["src/main.iges"]);
    expect(graph.definitionsOf("UNDEF_PROD")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("UNDEF_PROD")
      .map((r) => r.file))]).toEqual(["src/main.iges"]);
    expect(graph.importsOf("src/main.iges")).toEqual([]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("EDGE_A")).toHaveLength(1);
    expect(restored.referencesOf("UNDEF_PROD"))
      .toHaveLength(1);
  });

  test("特殊形：自定义分隔符/压缩格式/416 不建边/子图指针/P 段补登/DE 指针字段/形式号", () => {
    const customGlobal = "1H*1H#*7HBRACKET*11Hcustom.iges*"
      + "6HGhostS*3H1.0*32*38*6*308*15**1.0*2*2HMM*1*"
      + "0.01*15H20260101.000000*0.001*0.0*"
      + "11HGhostAuthor*4HAcme*11*0**#";
    const custom = parseFileSymbols("src/custom.iges", [
      card("custom", "S", 1),
      ...globalCards(customGlobal),
      ...deCards([
        { type: 110, label: "CUST_A" },
        { type: 102, label: "CUST_B" },
      ]),
      pCard("110*0.*0.*0.*1.*1.*1.#", 1, 1),
      pCard("102*1*1#", 3, 2),
      card("S0000001G0000002D0000004P0000002", "T", 1),
    ].join("\n"));
    expect(custom.defs.map((d) => d.name)).toEqual([
      "custom", "LINE", "CUST_A",
      "COMPOSITE_CURVE", "CUST_B",
    ]);
    expect(custom.refs.map((r) => r.name)).toEqual([
      "BRACKET", "CUST_A", "LINE",
    ]);
    const compressed = parseFileSymbols("src/packed.iges", [
      card("", "C", 1),
      card("packed", "S", 1),
      ...globalCards(globalText("PACKEDX", "packed.iges")),
      card("S0000001G0000002D0000000P0000000", "T", 1),
    ].join("\n"));
    expect(compressed.defs.map((d) => d.name))
      .toEqual(["packed"]);
    expect(compressed.refs).toEqual([]);
    const external = parseFileSymbols("src/extfile.iges",
      assemble([
        { type: 416, label: "EXT_A" },
        { type: 308, label: "SUB_A" },
        { type: 408, label: "INST_A" },
      ], [
        "416,9HGhostLibX,8HGhostSym;",
        "308,0,7HSubName,1,1;",
        "408,3,0.,0.,0.,1.;",
      ], globalText("extfile", "extfile.iges")));
    expect(external.defs.map((d) => d.name)).toEqual([
      "extfile", "EXTERNAL_REFERENCE", "EXT_A",
      "SUBFIGURE_DEFINITION", "SUB_A",
      "SINGULAR_SUBFIGURE_INSTANCE", "INST_A",
    ]);
    expect(external.refs.map((r) => r.name)).toEqual([
      "EXT_A", "EXTERNAL_REFERENCE",
      "SUB_A", "SUBFIGURE_DEFINITION",
    ]);
    expect(external.imports).toEqual([]);
    const pOnly = parseFileSymbols("src/ponly.iges", [
      card("ponly", "S", 1),
      ...globalCards(globalText("ponly", "ponly.iges")),
      ...deCards([{ type: 110, label: "ONLY_A" }]),
      pCard("110,0.,0.,0.,1.,1.,1.;", 1, 1),
      pCard("126,1,1,0,0,0.;", 99, 2),
      pCard("126,1,1,0,0,0.;", 99, 3),
      card("S0000001G0000002D0000002P0000003", "T", 1),
    ].join("\n"));
    expect(pOnly.defs.map((d) => d.name)).toEqual([
      "ponly", "LINE", "ONLY_A",
      "RATIONAL_B_SPLINE_CURVE",
    ]);
    expect(pOnly.refs.map((r) => r.name)).toEqual([
      "RATIONAL_B_SPLINE_CURVE",
    ]);
    const dePointers = parseFileSymbols("src/deptr.iges",
      assemble([
        { type: 314, label: "COLOR_A" },
        { type: 410, label: "VIEW_A" },
        { type: 406, label: "LEVEL_A" },
        { type: 304, label: "FONT_A" },
        {
          type: 110, label: "EDGE_C", color: -1,
          view: 3, level: -5, lineFont: -7, structure: -5,
        },
      ], [
        "314,1.,0.,0.,5HColor;",
        "410,1,1.;",
        "406,1,1,1;",
        "304,1,1;",
        "110,0.,0.,0.,1.,1.,1.;",
      ], globalText("deptr", "deptr.iges")));
    expect(dePointers.refs.map((r) => r.name)).toEqual([
      "LEVEL_A", "PROPERTY",
      "FONT_A", "LINE_FONT_DEFINITION",
      "LEVEL_A", "PROPERTY",
      "VIEW_A", "VIEW",
      "COLOR_A", "COLOR_DEFINITION",
    ]);
    const forms = parseFileSymbols("src/forms.iges",
      assemble([
        { type: 128, label: "SURF_A", form: 0 },
        { type: 128, label: "SURF_B", form: 1 },
      ], [
        "128,1,1,1,1,0,0,0,0,0.;",
        "128,1,1,1,1,0,0,0,0,0.;",
      ], globalText("forms", "forms.iges")));
    expect(forms.defs.map((d) => d.name)).toEqual([
      "forms", "RATIONAL_B_SPLINE_SURFACE",
      "SURF_A", "SURF_B",
    ]);
    expect(forms.refs.map((r) => r.name)).toEqual([
      "RATIONAL_B_SPLINE_SURFACE",
    ]);
  });

  test("嵌套与复合形：多行 P 记录、Hollerith 跨行含分隔符、指针位与数值位区分", () => {
    const noteFirst = ("212,1,59HGhostTextWithSemi;co")
      .padEnd(64, "x");
    const f = parseFileSymbols("src/flow.iges", [
      card("flow", "S", 1),
      ...globalCards(globalText("flow", "flow.iges")),
      ...deCards([
        { type: 110, label: "EDGE_A" },
        { type: 128, label: "SURF_A" },
        { type: 102, label: "CHAIN_A" },
        { type: 144, label: "FACE_A" },
        { type: 212, label: "NOTE_A" },
      ]),
      pCard("110,0.,0.,0.,1.,1.,1.;", 1, 1),
      pCard("128,1,1,1,1,0,0,0,0,0.;", 3, 2),
      pCard("102,1,1;", 5, 3),
      pCard("144,3,1,", 7, 4),
      pCard("5,1,1;", 7, 5),
      pCard(noteFirst, 9, 6),
      pCard("lonX,0.;", 9, 7),
      card("S0000001G0000002D0000010P0000007", "T", 1),
    ].join("\n"));
    expect(f.defs.map((d) => d.name)).toEqual([
      "flow", "LINE", "EDGE_A",
      "RATIONAL_B_SPLINE_SURFACE", "SURF_A",
      "COMPOSITE_CURVE", "CHAIN_A",
      "TRIMMED_PARAMETRIC_SURFACE", "FACE_A",
      "GENERAL_NOTE", "NOTE_A",
    ]);
    expect(f.refs.map((r) => r.name)).toEqual([
      "EDGE_A", "LINE",
      "SURF_A", "RATIONAL_B_SPLINE_SURFACE",
      "CHAIN_A", "COMPOSITE_CURVE",
      "EDGE_A", "LINE",
    ]);
    expect(f.imports).toEqual([]);
    const names = [...f.defs, ...f.refs].map((d) => d.name);
    expect(names.some((n) => n.includes("Ghost"))).toBe(false);
  });

  test("拒绝 .tm21 与 .txt，文案含 IGES，inspect code 收 .iges/.igs", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch582-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "bracket.iges"), MAIN);
      writeFileSync(join(dir, "src", "single.igs"), SINGLE);
      expect(await inspectCode(dir, "bracket"))
        .toContain("bracket");
      expect(await inspectCode(dir, "EDGE_A"))
        .toContain("EDGE_A");
      expect(await inspectCode(dir, "TRANSFORMATION_MATRIX"))
        .toContain("TRANSFORMATION_MATRIX");
      expect(await inspectCode(dir, "single"))
        .toContain("single");
      expect(await inspectCode(dir, "LINE"))
        .toContain("LINE");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
