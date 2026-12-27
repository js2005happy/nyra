// 第 561 批守卫：代码图谱跨语言第一百七十一步
// XSpec（.xspec，本地假仓库）。
// 覆盖：variable/非 call 内 param
// const、shared 场景标识符 label
// function 登记、call function/
// template、call 内 param name、
// context mode、like label、
// expect-* id 与 XPath $变量/函数
// 调用引用、description stylesheet/
// schematron/query-at（优先于
// query）、helper 与 import 导入边、
// 结构元素/预定义变量/内置函数/
// 散文 label/字符串字面量过滤、
// 注释/CDATA/PI/DOCTYPE/context 与
// expect 字面数据不误报、无根或
// 无 ASCII 定义只登记基名、同名
// 只首个、跨 kind 并存、定义与
// 基名同名只基名、损坏/任意文本/
// 空/CRLF/BOM/截断容忍、纯数字
// 基名与非 ASCII/连字符名不登记、
// 跨文件定义与无定义引用不断链、
// 状态往返、inspect code 收
// .xspec、.step（STEP）与通用
// .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 XSpec 结构自拟。
const MAIN = [
  '<?xml version="1.0" encoding="UTF-8"?>', // 1
  '<x:description xmlns:x="http://www.jenitennison.com/xslt/xspec"'
    + ' xmlns:my="https://example.com/my"'
    + ' stylesheet="../lib/prices.xsl">', // 2
  '  <x:import href="shared.xspec"/>', // 3
  '  <x:helper stylesheet="helpers.xsl"/>', // 4
  '  <x:param name="rate" select="0.2"/>', // 5
  '  <x:variable name="title"'
    + ' select="my:assist($rate)"/>', // 6
  '  <x:scenario shared="yes" label="setupData">', // 7
  '    <x:variable name="receipt" select="$title"/>', // 8
  '  </x:scenario>', // 9
  '  <x:scenario label="tax adds vat">', // 10
  '    <x:like label="setupData"/>', // 11
  '    <x:call function="my:tax">'
    + '<x:param select="$receipt"/></x:call>', // 12
  '    <x:expect label="adds vat"'
    + ' test="$x:result = my:expected($rate)"/>', // 13
  '  </x:scenario>', // 14
  '  <x:scenario label="renders invoice">', // 15
  '    <x:call template="my:render">'
    + '<x:param name="amount"'
    + ' select="/invoice/@total"/></x:call>', // 16
  '    <x:context mode="my:detail" select="$receipt"/>', // 17
  '    <x:expect label="shows title">'
    + '<h1>Title</h1></x:expect>', // 18
  '  </x:scenario>', // 19
  '</x:description>', // 20
].join("\n");

const SINGLE = '<x:description'
  + ' xmlns:x="http://www.jenitennison.com/xslt/xspec"'
  + ' stylesheet="single.xsl">'
  + '<x:variable name="receipt" select="$total"/>'
  + '</x:description>';

const REJECTION = "只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch561 code graph XSpec", () => {
  test("variable/param/shared label 登记、call/context/like 与 XPath 引用、stylesheet/import/helper 导入边", () => {
    const f = parseFileSymbols("src/prices.xspec", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["prices", "function", 1, true],
        ["rate", "const", 5, true],
        ["title", "const", 6, true],
        ["setupData", "function", 7, true],
        ["receipt", "const", 8, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["rate", 6, false, "prices"],
        ["assist", 6, false, "prices"],
        ["title", 8, false, "prices"],
        ["setupData", 11, false, "prices"],
        ["tax", 12, false, "prices"],
        ["receipt", 12, false, "prices"],
        ["rate", 13, false, "prices"],
        ["expected", 13, false, "prices"],
        ["render", 16, false, "prices"],
        ["amount", 16, false, "prices"],
        ["detail", 17, false, "prices"],
        ["receipt", 17, false, "prices"],
      ]);
    expect(f.imports.map((i) => [
      i.line, i.specifier, i.resolvedFile, i.external,
      i.names, i.reexport,
    ])).toEqual([
      [2, "../lib/prices.xsl", null, true,
        [{ imported: "prices", local: "prices" }], false],
      [3, "shared.xspec", null, true,
        [{ imported: "shared", local: "shared" }], false],
      [4, "helpers.xsl", null, true,
        [{ imported: "helpers", local: "helpers" }], false],
    ]);
  });

  test("注释/CDATA/PI/DOCTYPE/context 与 expect 字面数据/散文 label/字符串字面量不误报", () => {
    const f = parseFileSymbols("src/quiet.xspec", [
      '<?xml version="1.0"?>',
      '<!DOCTYPE x:description [<!ENTITY x "y">]>',
      '<x:description xmlns:x="http://www.jenitennison.com/xslt/xspec"'
        + ' xmlns:my="https://example.com/my"'
        + ' stylesheet="quiet.xsl">',
      '  <!-- <x:variable name="ghost"/> -->',
      '  <?pi <x:variable name="ghost2"/>?>',
      '  <x:variable name="real" select="\'ghostLit\'"/>',
      '  <x:scenario label="some prose label">',
      '    <x:context mode="#default"><catalog>'
        + '<x:variable name="ghost3"/>'
        + '<![CDATA[<x:call function="my:ghost"/>]]>'
        + '</catalog></x:context>',
      '    <x:expect label="ok">'
        + '<x:variable name="ghost4"/></x:expect>',
      '    <x:expect test="count($x:context) = 1 and $real"/>',
      '    <x:call function="my:real"/>',
      '  </x:scenario>',
      '</x:description>',
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["quiet", "function"],
        ["real", "const"],
      ]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["real", 10],
        ["real", 11],
      ]);
    expect(f.imports.map((i) => i.specifier))
      .toEqual(["quiet.xsl"]);
  });

  test("无根/无定义只基名、同名/跨 kind/基名/非 ASCII 与连字符名口径", () => {
    const noRoot = parseFileSymbols("src/anon.xspec",
      '<x:variable name="thing"/>'
      + '<x:call function="my:missing"/>');
    expect(noRoot.defs.map((d) => d.name)).toEqual(["anon"]);
    expect(noRoot.refs).toEqual([]);
    expect(noRoot.imports).toEqual([]);
    const bare = parseFileSymbols("src/bare.xspec",
      '<x:description'
      + ' xmlns:x="http://www.jenitennison.com/xslt/xspec"'
      + ' xmlns:my="https://example.com/my"'
      + ' stylesheet="bare.xsl">'
      + '<x:scenario label="only a call">'
      + '<x:call function="my:missing"/>'
      + '</x:scenario></x:description>');
    expect(bare.defs.map((d) => d.name)).toEqual(["bare"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const dup = parseFileSymbols("src/dup.xspec", [
      '<x:description xmlns:x="http://www.jenitennison.com/xslt/xspec"'
        + ' stylesheet="dup.xsl">',
      '  <x:variable name="Thing" select="1"/>',
      '  <x:variable name="Thing" select="2"/>',
      '  <x:scenario shared="yes" label="Thing">',
      '    <x:variable name="inner" select="3"/>',
      '  </x:scenario>',
      '  <x:scenario label="uses it">'
        + '<x:like label="Thing"/></x:scenario>',
      '</x:description>',
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["Thing", "const", 2],
        ["Thing", "function", 4],
        ["inner", "const", 5],
      ]);
    expect(dup.refs.map((r) => r.name)).toEqual(["Thing"]);
    const sameBase = parseFileSymbols("src/Model.xspec",
      '<x:description'
      + ' xmlns:x="http://www.jenitennison.com/xslt/xspec"'
      + ' stylesheet="model.xsl">'
      + '<x:variable name="Model" select="1"/>'
      + '<x:variable name="Other" select="$Model"/>'
      + '</x:description>');
    expect(sameBase.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["Model", "function", 1],
        ["Other", "const", 1],
      ]);
    expect(sameBase.refs.map((r) => r.name)).toEqual(["Model"]);
    const unicode = parseFileSymbols("src/u.xspec",
      '<x:description'
      + ' xmlns:x="http://www.jenitennison.com/xslt/xspec"'
      + ' xmlns:my="https://example.com/my"'
      + ' stylesheet="u.xsl">'
      + '<x:variable name="my-var" select="1"/>'
      + '<x:variable name="Modèle" select="2"/>'
      + '<x:variable name="Plain" select="3"/>'
      + '<x:scenario label="calls">'
      + '<x:call function="my:my-func"/>'
      + '<x:call function="my:Plain"/>'
      + '</x:scenario></x:description>');
    expect(unicode.defs.map((d) => d.name))
      .toEqual(["u", "Plain"]);
    expect(unicode.refs.map((r) => r.name))
      .toEqual(["Plain"]);
  });

  test("损坏/任意文本/空/CRLF/BOM/截断容忍，纯数字基名不登记，大写 .XSPEC 与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.xspec",
      "not a test suite\nhello world <<");
    expect(garbage.defs.map((d) => d.name))
      .toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    expect(garbage.imports).toEqual([]);
    const partial = parseFileSymbols("src/partial.xspec", [
      '<x:description xmlns:x="http://www.jenitennison.com/xslt/xspec"'
        + ' stylesheet="partial.xsl">',
      '  <x:variable name="kept" select="$Receipt"/>',
      '  <x:variable name="lost" select="',
    ].join("\n"));
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "kept"]);
    expect(partial.refs.map((r) => [r.name, r.line]))
      .toEqual([["Receipt", 2]]);
    const empty = parseFileSymbols("src/empty.xspec", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    expect(empty.refs).toEqual([]);
    const crlf = parseFileSymbols("src/Crlf.xspec",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1], ["rate", 5], ["title", 6],
      ["setupData", 7], ["receipt", 8],
    ]);
    expect(crlf.refs).toHaveLength(12);
    expect(crlf.imports).toHaveLength(3);
    const bom = parseFileSymbols("src/bom.xspec",
      "\uFEFF" + SINGLE);
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "receipt"]);
    expect(bom.refs.map((r) => r.name)).toEqual(["total"]);
    const numeric = parseFileSymbols("src/123.xspec", MAIN);
    expect(numeric.defs.map((d) => d.name))
      .not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("rate");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.XSPEC", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.xspec", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.xspec",
      '<x:description'
      + ' xmlns:x="http://www.jenitennison.com/xslt/xspec"'
      + ' xmlns:util="https://example.com/util"'
      + ' stylesheet="main.xsl">'
      + '<x:import href="../lib/other.xspec"/>'
      + '<x:variable name="kept" select="1"/>'
      + '<x:scenario label="calls">'
      + '<x:call function="util:Shared"/>'
      + '<x:call function="util:Undef"/>'
      + '</x:scenario></x:description>');
    graph.upsertFile("lib/other.xspec",
      '<x:description'
      + ' xmlns:x="http://www.jenitennison.com/xslt/xspec"'
      + ' stylesheet="other.xsl">'
      + '<x:scenario shared="yes" label="Shared">'
      + '<x:variable name="sharedVar" select="1"/>'
      + '</x:scenario></x:description>');
    graph.upsertFile("lib/m1.xspec",
      '<x:description'
      + ' xmlns:x="http://www.jenitennison.com/xslt/xspec"'
      + ' stylesheet="m1.xsl">'
      + '<x:variable name="M1Thing" select="1"/>'
      + '</x:description>');
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("Shared")
      .map((d) => d.file)).toEqual(["lib/other.xspec"]);
    expect([...new Set(graph.referencesOf("Shared")
      .map((r) => r.file))]).toEqual(["src/main.xspec"]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.xspec"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("Undef")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("Undef")
      .map((r) => r.file))]).toEqual(["src/main.xspec"]);
    expect(graph.importsOf("src/main.xspec")
      .map((i) => [i.specifier, i.resolvedFile, i.external]))
      .toEqual([
        ["main.xsl", null, true],
        ["../lib/other.xspec", null, true],
      ]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Shared")).toHaveLength(1);
    expect(restored.referencesOf("Undef")).toHaveLength(1);
  });

  test("特殊形：query-at 优先于 query、helper query、导入去重、schematron 与 expect-assert id、as 类型、无前缀根", () => {
    const query = parseFileSymbols("src/query.xspec", [
      '<x:description xmlns:x="http://www.jenitennison.com/xslt/xspec"'
        + ' xmlns:my="https://example.com/my"'
        + ' query="https://example.com/ns/query"'
        + ' query-at="lib/query.xqm">', // 1
      '  <x:helper query="https://example.com/ns/helper"/>', // 2
      '  <x:import href="base.xspec"/>', // 3
      '  <x:import href="base.xspec"/>', // 4
      '  <x:variable name="debug" as="xs:boolean"'
        + ' select="true()"/>', // 5
      '  <x:variable name="amount" as="my:Price"'
        + ' select="1"/>', // 6
      '</x:description>', // 7
    ].join("\n"));
    expect(query.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["query", "function", 1],
        ["debug", "const", 5],
        ["amount", "const", 6],
      ]);
    expect(query.refs.map((r) => [r.name, r.line])).toEqual([
      ["Price", 6],
    ]);
    expect(query.imports.map((i) => i.specifier)).toEqual([
      "lib/query.xqm",
      "https://example.com/ns/helper",
      "base.xspec",
    ]);
    const sch = parseFileSymbols("src/rules.xspec", [
      '<x:description xmlns:x="http://www.jenitennison.com/xslt/xspec"'
        + ' schematron="rules.sch">',
      '  <x:param name="phase" select="\'full\'"/>',
      '  <x:scenario label="bad total">',
      '    <x:context><invoice/></x:context>',
      '    <x:expect-assert id="checkTotal"/>',
      '    <x:expect-valid/>',
      '  </x:scenario>',
      '</x:description>',
    ].join("\n"));
    expect(sch.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["rules", "function", 1],
        ["phase", "const", 2],
      ]);
    expect(sch.refs.map((r) => r.name)).toEqual(["checkTotal"]);
    expect(sch.imports.map((i) => i.specifier))
      .toEqual(["rules.sch"]);
    const unprefixed = parseFileSymbols("src/plain.xspec",
      '<description stylesheet="plain.xsl">'
      + '<variable name="kept" select="$total"/>'
      + '<scenario label="calls">'
      + '<call function="my:assist"/>'
      + '</scenario></description>');
    expect(unprefixed.defs.map((d) => d.name))
      .toEqual(["plain", "kept"]);
    expect(unprefixed.refs.map((r) => r.name))
      .toEqual(["total", "assist"]);
    const defaultNs = parseFileSymbols("src/defns.xspec",
      '<description'
      + ' xmlns="http://www.jenitennison.com/xslt/xspec"'
      + ' xmlns:my="https://example.com/my"'
      + ' stylesheet="defns.xsl">'
      + '<variable name="kept" select="1"/>'
      + '<scenario label="calls">'
      + '<call function="my:assist"/>'
      + '</scenario></description>');
    expect(defaultNs.defs.map((d) => d.name))
      .toEqual(["defns", "kept"]);
    expect(defaultNs.refs.map((r) => r.name))
      .toEqual(["assist"]);
  });

  test("嵌套与复合形：嵌套 scenario、pending、函数引用名、散文 shared label 不登记", () => {
    const f = parseFileSymbols("src/flow.xspec", [
      '<x:description xmlns:x="http://www.jenitennison.com/xslt/xspec"'
        + ' xmlns:my="https://example.com/my"'
        + ' stylesheet="flow.xsl">', // 1
      '  <x:variable name="mode" select="\'fast\'"/>', // 2
      '  <x:scenario label="outer group">', // 3
      '    <x:scenario label="inner case">', // 4
      '      <x:call function="my:fast">'
        + '<x:param select="$mode"/></x:call>', // 5
      '      <x:expect select="my:label#1"/>', // 6
      '    </x:scenario>', // 7
      '  </x:scenario>', // 8
      '  <x:pending label="later">', // 9
      '    <x:scenario label="pending case">'
        + '<x:call template="my:slow"/></x:scenario>', // 10
      '  </x:pending>', // 11
      '  <x:scenario shared="yes"'
        + ' label="common setup prose">', // 12
      '    <x:variable name="sharedVar" select="1"/>', // 13
      '  </x:scenario>', // 14
      '  <x:scenario label="uses shared">', // 15
      '    <x:like label="common setup prose"/>', // 16
      '    <x:expect test="$sharedVar = $mode"/>', // 17
      '  </x:scenario>', // 18
      '</x:description>', // 19
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["flow", "function", 1],
        ["mode", "const", 2],
        ["sharedVar", "const", 13],
      ]);
    expect(f.refs.map((r) => [r.name, r.line])).toEqual([
      ["fast", 5],
      ["mode", 5],
      ["label", 6],
      ["slow", 10],
      ["sharedVar", 17],
      ["mode", 17],
    ]);
    expect(f.imports.map((i) => i.specifier))
      .toEqual(["flow.xsl"]);
  });

  test("拒绝 .tm21 与 .txt，文案含 XSpec，inspect code 收 .xspec", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch561-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "prices.xspec"), MAIN);
      writeFileSync(join(dir, "src", "single.xspec"), SINGLE);
      expect(await inspectCode(dir, "prices"))
        .toContain("prices");
      expect(await inspectCode(dir, "setupData"))
        .toContain("setupData");
      expect(await inspectCode(dir, "single"))
        .toContain("single");
      expect(await inspectCode(dir, "receipt"))
        .toContain("receipt");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
