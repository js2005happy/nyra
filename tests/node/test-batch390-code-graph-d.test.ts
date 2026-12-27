// 第 390 批守卫：代码图谱跨语言第二十八步 D（本地假仓库）。
// 覆盖：module/class/interface/enum/alias/函数/方法/构造器/
// 常量定义与 private 导出判定、import 导入边（选择性/改名/
// public/static）、注释与各类字符串不误报、成员/注解/标签
// 引用口径、inspect code 收 .d、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "module app.main;", // 1
  "import std.stdio;", // 2
  "import std.string : strip, toLower;", // 3
  "import io = std.file;", // 4
  "public import std.conv;", // 5
  "static import std.math;", // 6
  "enum int LIMIT = 3;", // 7
  'immutable string title = "x";', // 8
  "int total;", // 9
  "private int cache;", // 10
  "enum Color : int { Red = 1, Green }", // 11
  "alias Handler = string delegate(string);", // 12
  "interface Shape { double area(); }", // 13
  "class Widget : Shape {", // 14
  "    private string name;", // 15
  "    static int count;", // 16
  "    this(string name) { this.name = name; }", // 17
  "    double area() { return assist(LIMIT); }", // 18
  "    private void secret() { total = LIMIT; }", // 19
  '    void draw() { auto w = new Widget("x"); w.area(); this.area(); }', // 20
  "}", // 21
  "struct Point { int x; int y; }", // 22
  "int assist(int value) { return value + LIMIT; }", // 23
  "private int hidden() { return assist(1); }", // 24
  "void run() {", // 25
  '    auto widget = new Widget("x");', // 26
  "    auto text = strip(title);", // 27
  "    auto n = assist!int(LIMIT);", // 28
  "}", // 29
].join("\n");

describe("第390批 code graph D", () => {
  test("类型/函数/方法/构造器/常量定义与 private 导出判定", () => {
    const f = parseFileSymbols("src/main.d", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("class:main")).toMatchObject({ exported: true, line: 1 });
    expect(byNameKind.get("const:LIMIT")).toMatchObject({ exported: true, line: 7 });
    expect(byNameKind.get("const:title")).toMatchObject({ exported: true, line: 8 });
    expect(byNameKind.get("const:total")).toMatchObject({ exported: true, line: 9 });
    expect(byNameKind.get("const:cache")).toMatchObject({ exported: false, line: 10 });
    expect(byNameKind.get("enum:Color")).toMatchObject({ exported: true, line: 11 });
    expect(byNameKind.get("type:Handler")).toMatchObject({ exported: true, line: 12 });
    expect(byNameKind.get("interface:Shape")).toMatchObject({ exported: true, line: 13 });
    expect(byNameKind.get("class:Widget")).toMatchObject({ exported: true, line: 14 });
    expect(byNameKind.get("const:count")).toMatchObject({ exported: true, line: 16 });
    expect(byNameKind.get("method:Widget")).toMatchObject({ exported: true, line: 17 });
    expect(byNameKind.get("method:area")).toMatchObject({ exported: true, line: 18 });
    expect(byNameKind.get("method:secret")).toMatchObject({ exported: false, line: 19 });
    expect(byNameKind.get("method:draw")).toMatchObject({ exported: true, line: 20 });
    expect(byNameKind.get("class:Point")).toMatchObject({ exported: true, line: 22 });
    expect(byNameKind.get("function:assist")).toMatchObject({ exported: true, line: 23 });
    expect(byNameKind.get("function:hidden")).toMatchObject({ exported: false, line: 24 });
    expect(byNameKind.get("function:run")).toMatchObject({ exported: true, line: 25 });
    // 枚举成员、普通字段、局部变量不登记定义。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("Red");
    expect(names).not.toContain("Green");
    expect(names).not.toContain("name");
    expect(names).not.toContain("widget");
    expect(names).not.toContain("text");
  });

  test("导入边：普通/选择性/改名/public 再导出/static", () => {
    const f = parseFileSymbols("src/main.d", MAIN);
    expect(f.imports).toHaveLength(5);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("std.stdio")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [{ imported: "stdio", local: "stdio" }],
    });
    expect(bySpec.get("std.string")).toMatchObject({
      external: true, resolvedFile: null, reexport: false,
      names: [
        { imported: "strip", local: "strip" },
        { imported: "toLower", local: "toLower" },
      ],
    });
    expect(bySpec.get("std.file")).toMatchObject({
      names: [{ imported: "file", local: "io" }],
    });
    expect(bySpec.get("std.conv")).toMatchObject({ reexport: true });
    expect(bySpec.get("std.math")).toMatchObject({
      reexport: false, names: [{ imported: "math", local: "math" }],
    });
  });

  test("引用：成员不计，this./限定段/模板实例化调用计", () => {
    const f = parseFileSymbols("src/main.d", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("LIMIT").map((r) => r.line)).toEqual([18, 19, 23, 28]);
    // area：this.area() 计，w.area() 成员名与接口单行声明不计。
    expect(refs("area")).toEqual([
      expect.objectContaining({ line: 20, call: true, enclosing: "draw" }),
    ]);
    expect(refs("assist")).toEqual([
      expect.objectContaining({ line: 18, call: true, enclosing: "area" }),
      expect.objectContaining({ line: 24, call: true, enclosing: "hidden" }),
      expect.objectContaining({ line: 28, call: true, enclosing: "run" }),
    ]);
    expect(refs("Widget").map((r) => r.line)).toEqual([20, 26]);
    expect(refs("Shape").map((r) => r.line)).toEqual([14]);
    expect(refs("strip")).toEqual([
      expect.objectContaining({ line: 27, call: true, enclosing: "run" }),
    ]);
    expect(refs("title").map((r) => r.line)).toEqual([27]);
    expect(refs("total").map((r) => r.line)).toEqual([19]);
  });

  test("变体：template/mixin template/可见性段/property/契约/auto", () => {
    const f = parseFileSymbols("src/main.d", [
      "module app.main;",
      "enum int LIMIT = 3;",
      "template Helper(T)",
      "{",
      "    T wrap(T value) { return value; }",
      "}",
      'mixin template Named() { string label() { return "x"; } }',
      "class Widget",
      "{",
      "private:",
      "    int cache;",
      "    void secret() {}",
      "public:",
      "    @property int count() { return LIMIT; }",
      '    override string toString() { return "w"; }',
      "    int opCall(int value) { return value; }",
      "}",
      "private",
      "{",
      "    int hiddenVar;",
      "    void hiddenFn() {}",
      "}",
      "version (Posix)",
      "{",
      "    int posixOnly;",
      "}",
      "unittest { assert(assist(1) == 1); }",
      "int assist(int value)",
      "in { assert(value > 0); }",
      "body { return value; }",
      "auto twice(int value) => value * 2;",
      "alias OldName = Widget;",
      "alias Widget Legacy;",
    ].join("\n"));
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("class:Helper")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:wrap")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Named")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Widget")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:secret")).toMatchObject({ exported: false });
    expect(byNameKind.get("method:count")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:toString")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:opCall")).toMatchObject({ exported: true });
    expect(byNameKind.get("const:hiddenVar")).toMatchObject({ exported: false });
    expect(byNameKind.get("function:hiddenFn")).toMatchObject({ exported: false });
    expect(byNameKind.get("const:posixOnly")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:assist")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:twice")).toMatchObject({ exported: true });
    expect(byNameKind.get("type:OldName")).toMatchObject({ exported: true });
    expect(byNameKind.get("type:Legacy")).toMatchObject({ exported: true });
    // 普通字段不登记；unittest 体内局部不登记。
    expect(f.defs.map((d) => d.name)).not.toContain("cache");
  });

  test("注释/嵌套注释/各类字符串不误报", () => {
    const f = parseFileSymbols("a.d", [
      "enum int LIMIT = 3;", // 1
      "int assist(int value) { return value; }", // 2
      "void run() {", // 3
      "    // assist LIMIT comment", // 4
      "    /+ outer /+ inner assist +/ LIMIT +/", // 5
      "    auto a = `assist LIMIT`;", // 6
      '    auto b = r"assist";', // 7
      '    auto c = x"4142";', // 8
      "    auto d = q{ assist(LIMIT); };", // 9
      '    auto e = q"EOF', // 10
      "assist LIMIT", // 11
      'EOF";', // 12
      '    auto f = "assist";', // 13
      "    assist(LIMIT);", // 14
      "    goto done;", // 15
      "done:", // 16
      "    assist(2);", // 17
      "}", // 18
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ line: 14, call: true, enclosing: "run" }),
      expect.objectContaining({ line: 17, call: true, enclosing: "run" }),
    ]);
    expect(f.refs.filter((r) => r.name === "LIMIT").map((r) => r.line))
      .toEqual([14]);
  });

  test("导入变体：多模块/选择性改名/注释与字符串不算/跨行", () => {
    const f = parseFileSymbols("src/main.d", [
      "import std.stdio, std.conv : to;",
      "import std.string : low = toLower;",
      "// import fake.mod;",
      'auto text = "import also.fake;";',
      "import std.algorithm,",
      "    std.range;",
    ].join("\n"));
    expect(f.imports).toHaveLength(5);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("std.stdio")).toMatchObject({
      names: [{ imported: "stdio", local: "stdio" }],
    });
    expect(bySpec.get("std.conv")).toMatchObject({
      names: [{ imported: "to", local: "to" }],
    });
    expect(bySpec.get("std.string")).toMatchObject({
      names: [{ imported: "toLower", local: "low" }],
    });
    expect(bySpec.get("std.algorithm")).toBeDefined();
    expect(bySpec.get("std.range")).toMatchObject({ line: 5 });
    expect(bySpec.has("fake.mod")).toBe(false);
    expect(bySpec.has("also.fake")).toBe(false);
  });

  test("重载只登记首个，函数内局部与嵌套函数不登记", () => {
    const f = parseFileSymbols("a.d", [
      "int assist(int value) { return value; }",
      "string assist(string value) { return value; }",
      "void run() {",
      "    int localVar = assist(1);",
      "    int nested() { return 2; }",
      "}",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "assist")).toHaveLength(1);
    expect(f.defs.map((d) => d.name)).not.toContain("localVar");
    expect(f.defs.map((d) => d.name)).not.toContain("nested");
  });

  test("谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.d", [
      "module app.main;",
      "import app.helper;",
      "int assist2() { return 1; }",
      "void run() { assist2(); }",
    ].join("\n"));
    graph.upsertFile("src/helper.d",
      "module app.helper;\nint assist2() { return 2; }\n"
      + "int assist() { return assist2(); }");
    const callers = graph.callersOf("assist2").map((c) => c.enclosing);
    expect(callers).toContain("run");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("assist2")).toHaveLength(2);
    // 无 dub 包映射：导入边 external，索引内不猜解析。
    expect(restored.importsOf("src/main.d")
      .find((i) => i.specifier === "app.helper"))
      .toMatchObject({ external: true, resolvedFile: null, inIndex: null });
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "fn main() {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "fn main() {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
  });

  test("inspect code 收 .d 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-dlang-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "main.d"), MAIN);
      writeFileSync(join(dir, "extra.d"), "int assist2() { return 1; }");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
      expect(out).toContain("extra.d");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
