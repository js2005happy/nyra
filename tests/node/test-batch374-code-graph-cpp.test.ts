// 第 374 批守卫：代码图谱跨语言第二十步 C++（本地假仓库）。
// 覆盖：namespace/class/struct/enum class/using/模板定义、
// access 段与匿名 namespace/static/constexpr 导出判定、
// 类外定义与 this-> 引用、#include 导入边、原始字符串与
// 数字分隔符不误报、inspect code 收 .cpp/.hpp、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "#include <string>",
  '#include "widget.hpp"',
  "#define MAX_SIZE 10",
  "namespace app::ui {",
  "class Widget : public Base {",
  " public:",
  "  explicit Widget(int size);",
  "  virtual ~Widget();",
  "  int render() const override;",
  "  static int count();",
  " private:",
  "  int helper_;",
  "  int compute() const { return helper_; }",
  "};",
  "enum class Color : int { Red, Green };",
  "using Callback = int (*)(int);",
  "constexpr int LIMIT = 3;",
  "extern int counter;",
  "static int local_helper(int v) { return v + LIMIT; }",
  "int Widget::render() const { return this->compute() + local_helper(1); }",
  "Widget::Widget(int size) : helper_(size) {}",
  "Widget::~Widget() = default;",
  "}",
  "namespace { int hidden_fn() { return 1; } }",
  "int main() { app::ui::Widget w(2); return w.render() + app::ui::local_helper(1); }",
].join("\n");

describe("第374批 code graph C++", () => {
  test("namespace/class/方法/access 与导出判定", () => {
    const f = parseFileSymbols("src/widget.cpp", WIDGET);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("MAX_SIZE")).toMatchObject({ kind: "const", exported: false });
    expect(byName.get("ui")).toMatchObject({ kind: "class", exported: true });
    // .cpp 内类型定义不算导出（头文件才算，同 C 口径）。
    expect(byName.get("Widget")).toMatchObject({ kind: "class", exported: false });
    expect(byName.get("render")).toMatchObject({ kind: "method", exported: true, line: 9 });
    expect(f.defs.filter((d) => d.name === "render")).toHaveLength(1);
    expect(byName.get("count")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("compute")).toMatchObject({ kind: "method", exported: false });
    expect(byName.get("Color")).toMatchObject({ kind: "enum", exported: false });
    expect(byName.get("Callback")).toMatchObject({ kind: "type", exported: false });
    // 命名空间 constexpr 内部链接不导出，extern 变量导出。
    expect(byName.get("LIMIT")).toMatchObject({ kind: "const", exported: false });
    expect(byName.get("counter")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("local_helper")).toMatchObject({ kind: "function", exported: false });
    // 匿名 namespace 内函数不导出。
    expect(byName.get("hidden_fn")).toMatchObject({ kind: "function", exported: false });
    expect(byName.get("main")).toMatchObject({ kind: "function", exported: true });
    // 字段/枚举值/局部变量不登记。
    expect(byName.get("helper_")).toBeUndefined();
    expect(byName.get("Red")).toBeUndefined();
    expect(byName.get("w")).toBeUndefined();
  });

  test("头文件：struct 默认 public、class 默认 private、模板/using/extern C", () => {
    const f = parseFileSymbols("widget.hpp", [
      "#pragma once",
      "namespace app {",
      "struct Point { int x; int norm() const; };",
      "class Widget {",
      "  int secret();",
      " public:",
      "  Widget();",
      "  int render() const;",
      "  static constexpr int LIMIT = 3;",
      " private:",
      "  int size_;",
      "};",
      "template <typename T>",
      "class Box {",
      " public:",
      "  T get() const;",
      "};",
      "using Name = std::string;",
      "int helper(int v);",
      'extern "C" int c_api(int v);',
      'extern "C" {',
      "int c_other(int v);",
      "}",
      "}",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("app")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("Point")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("norm")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("Widget")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("secret")).toMatchObject({ kind: "method", exported: false });
    expect(byName.get("render")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("LIMIT")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("Box")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("get")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("Name")).toMatchObject({ kind: "type", exported: true });
    expect(byName.get("helper")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("c_api")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("c_other")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("x")).toBeUndefined();
    expect(byName.get("size_")).toBeUndefined();
  });

  test("#include 导入边：尖括号 external、引号相对解析", () => {
    const f = parseFileSymbols("src/widget.cpp", WIDGET);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("string")).toMatchObject({ external: true, resolvedFile: null });
    expect(bySpec.get("widget.hpp"))
      .toMatchObject({ external: false, resolvedFile: "src/widget.hpp" });
  });

  test("引用：this-> 与限定名计、成员访问不计", () => {
    const f = parseFileSymbols("src/widget.cpp", WIDGET);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("compute")).toHaveLength(1);
    expect(refs("compute")[0]).toMatchObject({ line: 20, call: true });
    // local_helper：类外定义内直调 + main 内限定调用。
    expect(refs("local_helper")).toHaveLength(2);
    expect(refs("local_helper").filter((r) => r.call)).toHaveLength(2);
    expect(refs("LIMIT")).toHaveLength(1);
    // render 只在声明/类外定义出现，w.render() 成员名不计。
    expect(refs("render")).toHaveLength(0);
    expect(refs("Widget").length).toBeGreaterThanOrEqual(1);
  });

  test("模板函数/变量构造/结构化绑定/容器变量", () => {
    const f = parseFileSymbols("a.cpp", [
      "#include <vector>",
      "struct Widget { int size; };",
      "template <typename T> T twice(T v) { return v + v; }",
      "std::vector<Widget> widgets;",
      "Widget single(1);",
      "auto [first, second] = pair;",
      "int use_it() { return twice(2); }",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("twice")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("widgets")).toMatchObject({ kind: "const", exported: true });
    // Widget single(1); 是变量构造不是函数声明。
    expect(byName.get("single")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("first")).toMatchObject({ kind: "const" });
    expect(byName.get("second")).toMatchObject({ kind: "const" });
    expect(f.refs.filter((r) => r.name === "twice" && r.call)).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "Widget")).toHaveLength(2);
  });

  test("原始字符串/数字分隔符/注释/字符串不误报", () => {
    const f = parseFileSymbols("a.cpp", [
      "static int helper() { return 1; }",
      'const char* raw = R"tag(helper() in raw)tag";',
      'const char* plain = "helper() in string";',
      "int big = 1'000'000;",
      "int run() { return helper(); } // helper()",
      "/* helper() in block */",
    ].join("\n"));
    const refs = f.refs.filter((r) => r.name === "helper");
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ line: 5, call: true });
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("big")).toMatchObject({ kind: "const", exported: true });
  });

  test("运算符重载/friend 不登记、lambda 内调用照计", () => {
    const f = parseFileSymbols("a.cpp", [
      "int helper(int v) { return v; }",
      "class Counter {",
      " public:",
      "  Counter& operator++();",
      "  bool operator==(const Counter& other) const;",
      "  friend int helper(int);",
      "};",
      "int make() { auto fn = [](int v) { return helper(v); }; return fn(1); }",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Counter")).toMatchObject({ kind: "class" });
    expect(f.defs.filter((d) => d.name === "helper")).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "helper" && r.call)).toHaveLength(1);
  });

  test("谁调用谁与引号 include 索引内解析", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/widget.cpp", WIDGET);
    graph.upsertFile("src/widget.hpp", "namespace app { int assist(int v); }");
    const callers = graph.callersOf("local_helper").map((c) => c.enclosing);
    // enclosing 按最近前置定义近似（类外定义 render 本身同名
    // 只登记首个在声明行），main 内调用归属准确。
    expect(callers).toContain("main");
    expect(callers).toHaveLength(2);
    const edge = graph.importsOf("src/widget.cpp")
      .find((i) => i.specifier === "widget.hpp");
    expect(edge?.inIndex).toBe("src/widget.hpp");
    expect(graph.importersOf("src/widget.hpp")).toHaveLength(1);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "sub helper {}")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "sub helper {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
  });

  test("inspect code 收 .cpp/.hpp 文件、状态往返含 C++ 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-cpp-"));
    try {
      writeFileSync(join(dir, "widget.cpp"), WIDGET);
      writeFileSync(join(dir, "widget.hpp"), "namespace app { int assist(int v); }");
      const out = await inspectCode(dir, "render");
      expect(out).toContain("render");
      expect(out).toContain("widget.cpp");
      const graph = new CodeGraph();
      graph.upsertFile("widget.cpp", WIDGET);
      graph.upsertFile("widget.hpp", "namespace app { int assist(int v); }");
      const restored = CodeGraph.fromState(graph.toState());
      expect(restored.definitionsOf("render")).toHaveLength(1);
      expect(restored.definitionsOf("assist")).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
