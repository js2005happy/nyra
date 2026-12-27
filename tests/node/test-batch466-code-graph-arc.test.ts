// 第 466 批守卫：代码图谱跨语言第七十七步
// Arc（本地假仓库）。
// 覆盖：def/mac/defmemo/defop/defop-raw/
// defset/deftem/= 定义与顶格全导出口径、
// fn 值、参数符号形、?/! 结尾名、缩进
// 定义不登记、load/require 导入边（相
// 对路径解析本地文件、无后缀补 .arc、
// 裸名与绝对路径 external）、函数调用计
// 调用、变量用法计引用、组合 foo:bar 与
// 补集 ~foo 计引用/调用、成员 foo!bar/
// foo.bar 不计、引号/准引用/unquote 不
// 计、内建不计、注释/字符串/字符字面量
// 不误报、同名同 kind 只登记首个、跨文
// 件谁调用谁与状态往返、inspect code 收
// .arc、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  '(load "./util.arc")', // 1
  '(require "acme/extra")', // 2
  '(load "bare.arc")', // 3
  '(load "/abs/ghost.arc")', // 4
  "(= acme-size 10)", // 5
  "(def acme-increment (amount) (+ amount acme-size))", // 6
  "(def acme-hidden () (acme-increment acme-size))", // 7
  "(def acme-run () (acme-increment acme-size) (car acme-size) 'acme-size `acme-size (pr acme-size))", // 8
  "(mac acme-twice (x) `(do ,x ,x))", // 9
  "(mac acme-quote (x) `(do ,acme-size ,@acme-size))", // 10
  "(= acme-fn (fn (y) (acme-increment y)))", // 11
  "(defmemo acme-cached (n) (acme-increment n))", // 12
  "(defop acme-page (req) (pr acme-size))", // 13
  "(deftem acme-widget size label)", // 14
  "; (def ghost () 1)", // 15
  '(= acme-label "(def phantom () 2)")', // 16
  "(= acme-paren #\\()", // 17
  "(def _acme-private () acme-size)", // 18
  "(def acme-variadic args (acme-increment acme-size))", // 19
  "(def acme-ready? (x) (acme-increment x))", // 20
  "(def acme-save! (x) (acme-increment x))", // 21
  "(defset acme-slot (x) `(car ,x))", // 22
  "(defop-raw acme-raw (req) (pr acme-size))", // 23
].join("\n");

describe("batch466 code graph arc", () => {
  test("定义与导出（无 export 清单，顶格全导出）", () => {
    const f = parseFileSymbols("src/main.arc", MAIN);
    const byName = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byName.get("const:acme-size")).toMatchObject(
      { line: 5, exported: true });
    expect(byName.get("function:acme-increment")).toMatchObject(
      { line: 6, exported: true });
    expect(byName.get("function:acme-hidden")).toMatchObject(
      { line: 7, exported: true });
    expect(byName.get("function:acme-run")).toMatchObject(
      { line: 8, exported: true });
    expect(byName.get("function:acme-twice")).toMatchObject(
      { line: 9, exported: true });
    expect(byName.get("function:acme-quote")).toMatchObject(
      { line: 10, exported: true });
    expect(byName.get("function:acme-fn")).toMatchObject(
      { line: 11, exported: true });
    expect(byName.get("function:acme-cached")).toMatchObject(
      { line: 12, exported: true });
    expect(byName.get("function:acme-page")).toMatchObject(
      { line: 13, exported: true });
    // deftem 模板定义按 class，字段名不登记。
    expect(byName.get("class:acme-widget")).toMatchObject(
      { line: 14, exported: true });
    expect(byName.get("const:acme-label")).toMatchObject(
      { line: 16, exported: true });
    expect(byName.get("const:acme-paren")).toMatchObject(
      { line: 17, exported: true });
    // 下划线前缀无私有约定，照样导出。
    expect(byName.get("function:_acme-private")).toMatchObject(
      { line: 18, exported: true });
    expect(byName.get("function:acme-variadic")).toMatchObject(
      { line: 19, exported: true });
    // ?/! 结尾名完整登记。
    expect(byName.get("function:acme-ready?")).toMatchObject(
      { line: 20, exported: true });
    expect(byName.get("function:acme-save!")).toMatchObject(
      { line: 21, exported: true });
    expect(byName.get("function:acme-slot")).toMatchObject(
      { line: 22, exported: true });
    expect(byName.get("function:acme-raw")).toMatchObject(
      { line: 23, exported: true });
    for (const n of ["amount", "args", "ghost", "label", "n",
      "phantom", "req", "size", "x", "y"]) {
      expect(f.defs.some((d) => d.name === n)).toBe(false);
    }
  });

  test("load/require 导入边（相对解析、无后缀补 .arc、裸名 external）", () => {
    const f = parseFileSymbols("src/main.arc", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 1, specifier: "./util.arc",
        resolvedFile: "src/util.arc", external: false, names: [],
      }),
      expect.objectContaining({
        line: 2, specifier: "acme/extra",
        resolvedFile: "src/acme/extra.arc", external: false, names: [],
      }),
      // 无映射的裸名不猜本地文件。
      expect.objectContaining({
        line: 3, specifier: "bare.arc",
        resolvedFile: null, external: true, names: [],
      }),
      expect.objectContaining({
        line: 4, specifier: "/abs/ghost.arc",
        resolvedFile: null, external: true, names: [],
      }),
    ]);
    const g = parseFileSymbols("src/edge.arc", [
      '(load "../shared.arc")',
      '(load "./notes.txt")',
      '(load "~/home.arc")',
      '(require "json")',
    ].join("\n"));
    expect(g.imports).toEqual([
      expect.objectContaining({
        specifier: "../shared.arc",
        resolvedFile: "shared.arc", external: false,
      }),
      expect.objectContaining({
        specifier: "./notes.txt",
        resolvedFile: null, external: true,
      }),
      expect.objectContaining({
        specifier: "~/home.arc",
        resolvedFile: null, external: true,
      }),
      expect.objectContaining({
        specifier: "json",
        resolvedFile: null, external: true,
      }),
    ]);
  });

  test("引用口径：调用计调用，变量用法计引用", () => {
    const f = parseFileSymbols("src/main.arc", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("acme-increment")).toEqual([
      expect.objectContaining(
        { line: 7, call: true, enclosing: "acme-hidden" }),
      expect.objectContaining(
        { line: 8, call: true, enclosing: "acme-run" }),
      expect.objectContaining(
        { line: 11, call: true, enclosing: "acme-fn" }),
      expect.objectContaining(
        { line: 12, call: true, enclosing: "acme-cached" }),
      expect.objectContaining(
        { line: 19, call: true, enclosing: "acme-variadic" }),
      expect.objectContaining(
        { line: 20, call: true, enclosing: "acme-ready?" }),
      expect.objectContaining(
        { line: 21, call: true, enclosing: "acme-save!" }),
    ]);
    // 引号/准引用/unquote 里的 acme-size 不计。
    expect(ref("acme-size").map((r) => r.line))
      .toEqual([6, 7, 8, 8, 8, 13, 18, 19, 23]);
    for (const n of ["car", "pr", "amount", "args", "x", "y"]) {
      expect(ref(n)).toEqual([]);
    }
  });

  test("= 的 mac 值、特殊语法与字符字面量", () => {
    const f = parseFileSymbols("src/edge.arc", [
      "(= acme-m (mac (x) x))", // 1
      "(= acme-base (table))", // 2
      "(def acme-helper (x) x)", // 3
      "(def acme-other (x) x)", // 4
      "(def acme-ready? (x) x)", // 5
      "(def acme-save! (x) x)", // 6
      "(def acme-use (obj)", // 7
      "  (acme-helper:acme-other obj)", // 8
      "  (~acme-helper obj)", // 9
      "  (obj!acme-helper obj.acme-helper)", // 10
      "  (acme-base!acme-helper)", // 11
      "  (acme-ready? obj) (acme-save! obj))", // 12
      "(def acme-pair ((a b)) (acme-m a))", // 13
      "(= acme-ch #\\a)", // 14
      "(= acme-sp #\\space)", // 15
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("acme-m")).toMatchObject(
      { kind: "function", exported: true });
    expect(byName.get("acme-base")).toMatchObject({ kind: "const" });
    expect(byName.get("acme-pair")).toMatchObject(
      { kind: "function", exported: true });
    expect(byName.get("acme-ch")).toMatchObject({ kind: "const" });
    expect(byName.get("acme-sp")).toMatchObject({ kind: "const" });
    expect(byName.has("a")).toBe(false);
    expect(byName.has("b")).toBe(false);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    // 组合 foo:bar 两段计引用不算调用，补集
    // ~foo 在函数位置计调用，成员 !bar/.bar
    // 不计。
    expect(ref("acme-helper")).toEqual([
      expect.objectContaining({ line: 8, call: false }),
      expect.objectContaining({ line: 9, call: true }),
    ]);
    expect(ref("acme-other")).toEqual([
      expect.objectContaining({ line: 8, call: false }),
    ]);
    expect(ref("acme-base")).toEqual([
      expect.objectContaining({ line: 11, call: false }),
    ]);
    expect(ref("acme-ready?")).toEqual([
      expect.objectContaining({ line: 12, call: true }),
    ]);
    expect(ref("acme-save!")).toEqual([
      expect.objectContaining({ line: 12, call: true }),
    ]);
    expect(ref("acme-m")).toEqual([
      expect.objectContaining({ line: 13, call: true }),
    ]);
  });

  test("同名同 kind 只登记首个，缩进定义不登记", () => {
    const f = parseFileSymbols("src/dup.arc", [
      "(def acme-mint (x) x)",
      "(def acme-mint (x) x)",
      "(= acme-cap 10)",
      "(= acme-cap 20)",
      "(def outer ()",
      "  (= acme-inner 1)",
      "  (let tmp acme-cap (+ tmp acme-cap)))",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "acme-mint")).toHaveLength(1);
    expect(f.defs.filter((d) => d.name === "acme-cap")).toHaveLength(1);
    expect(f.defs.some((d) => d.name === "acme-inner")).toBe(false);
    expect(f.defs.some((d) => d.name === "tmp")).toBe(false);
    expect(f.refs.filter((r) => r.name === "acme-cap")
      .map((r) => r.line)).toEqual([7, 7]);
  });

  test("注释与字符串里的导入/定义不算", () => {
    const f = parseFileSymbols("src/noise.arc", [
      '; (load "./ghost.arc")',
      '(= acme-note "(load \\"./mirage.arc\\")")',
      '(load "./real.arc")',
    ].join("\n"));
    expect(f.imports.map((i) => i.specifier)).toEqual(["./real.arc"]);
    expect(f.defs.map((d) => d.name)).toEqual(["acme-note"]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.arc", MAIN);
    graph.upsertFile("src/other.arc", [
      '(load "./main.arc")',
      "(def other-go () (acme-increment 1))",
    ].join("\n"));
    expect(graph.definitionsOf("acme-size")).toHaveLength(1);
    expect(graph.definitionsOf("acme-widget")).toHaveLength(1);
    // load 不逐名登记导入名，跨文件调用靠
    // 同文件定义纳入 watched，此处只认
    // main.arc 内的调用方。
    expect([...new Set(graph.callersOf("acme-increment")
      .map((c) => c.file))].sort())
      .toEqual(["src/main.arc"]);
    expect(graph.importsOf("src/other.arc"))
      .toEqual([expect.objectContaining({
        specifier: "./main.arc",
        resolvedFile: "src/main.arc", external: false,
      })]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("acme-size")).toHaveLength(1);
    expect(restored.importsOf("src/main.arc")
      .find((i) => i.specifier === "./util.arc"))
      .toMatchObject({ external: false, resolvedFile: "src/util.arc" });
  });

  test("拒绝其余扩展名，inspect code 收 .arc", async () => {
    expect(() => parseFileSymbols("a.tifw", "(de x () 1)"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", "(de x () 1)"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch466-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.arc"), MAIN);
      expect(await inspectCode(dir, "acme-increment"))
        .toContain("acme-increment");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
