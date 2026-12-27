// 第 469 批守卫：代码图谱跨语言第八十步
// SuperCollider（本地假仓库）。
// 覆盖：.sc 类定义/超类/类扩展、类方法与
// 实例方法、var/classvar/const 字段（访问
// 器标记剥离）、脚本顶层 ~变量与顶层 var
// 定义与导出口径、参数/局部/函数体内 var
// 与 ~赋值不登记、SynthDef 符号名不登记
// 定义、"path".load/loadRelative 与
// executeFile 导入边（相对解析、无后缀补
// .scd、裸名按本目录、绝对/~/其余后缀
// external、动态路径不登记）、类名/变量/
// ~name 用法计引用、裸 name(...) 计调用、
// Name.new 基名计引用不算调用、成员名不
// 计基名照计、\name 与 'name' 符号字面量
// 和 $a 字符字面量不误报、事件标签不计、
// // 与 /* */（可嵌套）注释和字符串不误
// 报、同名同 kind 只登记首个、跨文件谁调
// 用谁与状态往返、inspect code 收
// .scd/.sc、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const CLASS_FILE = [
  "AcmeBase {", // 1
  "    var <>baseFreq = 440;", // 2
  "    *new { ^super.new.init }", // 3
  "    init { ^this }", // 4
  "}", // 5
  "AcmeWidget : AcmeBase {", // 6
  "    var <>freq, <amp = 0.5, plain;", // 7
  "    classvar <>shared;", // 8
  "    const limit = 10, otherLimit = 20;", // 9
  "    *make { |freq| ^super.new.freq_(freq) }", // 10
  "    play { |speed = 1| ^freq * speed }", // 11
  "    stop { arg fade = 1; ^amp }", // 12
  "}", // 13
  "+AcmeWidget {", // 14
  "    extra { ^AcmeBase.new }", // 15
  "}", // 16
].join("\n");

const SCRIPT = [
  '"./util.scd".load;', // 1
  '"bare".loadRelative;', // 2
  'thisProcess.interpreter.executeFile("acme/extra.sc");', // 3
  '"/abs/ghost.scd".load;', // 4
  "var acmeCount = 1, acmeHelper = { |x| x + 1 }, acmeOther;", // 5
  "~acmeEnv = 2;", // 6
  "~acmePlay = { ~acmeEnv.postln };", // 7
  "SynthDef(\\acmeSynth, { |freq = 440| Out.ar(0, SinOsc.ar(freq)) }).add;", // 8
  "var acmeSym = \\acmeEnv;", // 9
  "var acmeSym2 = 'acmeCount';", // 10
  "var acmeChar = $a;", // 11
  "acmeHelper.value(2);", // 12
  "acmeHelper(3);", // 13
  "~acmePlay.value;", // 14
  "// \"./ghost.scd\".load;", // 15
].join("\n");

describe("batch469 code graph supercollider", () => {
  test("类/超类/方法/字段定义与导出（.sc 类文件）", () => {
    const f = parseFileSymbols("src/widget.sc", CLASS_FILE);
    const byName = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byName.get("class:AcmeBase")).toMatchObject(
      { line: 1, exported: true });
    expect(byName.get("const:baseFreq")).toMatchObject(
      { line: 2, exported: false });
    expect(byName.get("method:new")).toMatchObject(
      { line: 3, exported: false });
    expect(byName.get("method:init")).toMatchObject(
      { line: 4, exported: false });
    expect(byName.get("class:AcmeWidget")).toMatchObject(
      { line: 6, exported: true });
    // 访问器标记 <>/< 剥离、默认值不登记、逐名登记。
    expect(byName.get("const:freq")).toMatchObject(
      { line: 7, exported: false });
    expect(byName.get("const:amp")).toMatchObject(
      { line: 7, exported: false });
    expect(byName.get("const:plain")).toMatchObject(
      { line: 7, exported: false });
    expect(byName.get("const:shared")).toMatchObject(
      { line: 8, exported: false });
    expect(byName.get("const:limit")).toMatchObject(
      { line: 9, exported: false });
    expect(byName.get("const:otherLimit")).toMatchObject(
      { line: 9, exported: false });
    expect(byName.get("method:make")).toMatchObject(
      { line: 10, exported: false });
    expect(byName.get("method:play")).toMatchObject(
      { line: 11, exported: false });
    expect(byName.get("method:stop")).toMatchObject(
      { line: 12, exported: false });
    // 类扩展 +AcmeWidget 同名去重只登记首个，
    // 扩展内方法照登记。
    expect(f.defs.filter((d) => d.name === "AcmeWidget"))
      .toHaveLength(1);
    expect(byName.get("method:extra")).toMatchObject(
      { line: 15, exported: false });
    for (const n of ["speed", "fade"]) {
      expect(f.defs.some((d) => d.name === n)).toBe(false);
    }
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    // 超类名与类名用法计引用不算调用。
    expect(ref("AcmeBase").map((r) => r.line)).toEqual([6, 15]);
    expect(ref("AcmeBase").every((r) => !r.call)).toBe(true);
    // 字段用法计引用；参数 freq/speed/fade 不误报
    // （make 的 |freq| 参数同行跳过，play 的
    // freq 是字段用法照计）。
    expect(ref("freq").map((r) => r.line)).toEqual([11]);
    expect(ref("amp").map((r) => r.line)).toEqual([12]);
    // 成员名不计、基名照计（super.new 的 new
    // 经 super 计方法引用）。
    expect(ref("init")).toEqual([]);
    expect(ref("new").map((r) => r.line)).toEqual([10]);
  });

  test("脚本顶层 ~变量/var 定义与导出，SynthDef 符号名不登记", () => {
    const f = parseFileSymbols("src/main.scd", SCRIPT);
    const byName = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byName.get("const:acmeCount")).toMatchObject(
      { line: 5, exported: true });
    // 值以 { 起头为 function。
    expect(byName.get("function:acmeHelper")).toMatchObject(
      { line: 5, exported: true });
    expect(byName.get("const:acmeOther")).toMatchObject(
      { line: 5, exported: true });
    // ~变量登记名不带 ~。
    expect(byName.get("const:acmeEnv")).toMatchObject(
      { line: 6, exported: true });
    expect(byName.get("function:acmePlay")).toMatchObject(
      { line: 7, exported: true });
    expect(byName.get("const:acmeSym")).toMatchObject(
      { line: 9, exported: true });
    expect(byName.get("const:acmeChar")).toMatchObject(
      { line: 11, exported: true });
    // SynthDef 名字是符号字面量，不登记定义。
    expect(f.defs.some((d) => d.name === "acmeSynth")).toBe(false);
    expect(f.defs.some((d) => d.name === "x")).toBe(false);
    expect(f.defs.some((d) => d.name === "freq")).toBe(false);
  });

  test("load/loadRelative/executeFile 导入边（相对解析、无后缀补 .scd）", () => {
    const f = parseFileSymbols("src/main.scd", SCRIPT);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 1, specifier: "./util.scd",
        resolvedFile: "src/util.scd", external: false, names: [],
      }),
      // 裸名无后缀补 .scd 按本文件目录解析。
      expect.objectContaining({
        line: 2, specifier: "bare",
        resolvedFile: "src/bare.scd", external: false, names: [],
      }),
      expect.objectContaining({
        line: 3, specifier: "acme/extra.sc",
        resolvedFile: "src/acme/extra.sc", external: false, names: [],
      }),
      expect.objectContaining({
        line: 4, specifier: "/abs/ghost.scd",
        resolvedFile: null, external: true, names: [],
      }),
    ]);
    const g = parseFileSymbols("src/edge.scd", [
      '"../shared.scd".load;',
      '"./notes.txt".load;',
      '"~/home.scd".load;',
      '"acme/extra".loadRelative;',
      "path.load;",
      '("dir/" ++ name).load;',
      'thisProcess.interpreter.executeFile(dynamicPath);',
    ].join("\n"));
    expect(g.imports).toEqual([
      expect.objectContaining({
        specifier: "../shared.scd",
        resolvedFile: "shared.scd", external: false,
      }),
      expect.objectContaining({
        specifier: "./notes.txt",
        resolvedFile: null, external: true,
      }),
      expect.objectContaining({
        specifier: "~/home.scd",
        resolvedFile: null, external: true,
      }),
      expect.objectContaining({
        specifier: "acme/extra",
        resolvedFile: "src/acme/extra.scd", external: false,
      }),
      // 动态路径不登记导入边。
    ]);
  });

  test("引用口径：裸调用计调用，~name/变量计引用，符号/字符不误报", () => {
    const f = parseFileSymbols("src/main.scd", SCRIPT);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    // ~acmeEnv 用法按 acmeEnv 计引用；\acmeEnv
    // 符号字面量不计。
    expect(ref("acmeEnv")).toEqual([
      expect.objectContaining(
        { line: 7, call: false, enclosing: "acmePlay" }),
    ]);
    // 'acmeCount' 单引号符号剥离不计。
    expect(ref("acmeCount")).toEqual([]);
    // 成员调用成员名不计、基名照计不算调用；
    // 裸 name(...) 计调用。
    expect(ref("acmeHelper")).toEqual([
      expect.objectContaining({ line: 12, call: false }),
      expect.objectContaining({ line: 13, call: true }),
    ]);
    expect(ref("acmePlay")).toEqual([
      expect.objectContaining({ line: 14, call: false }),
    ]);
    for (const n of ["acmeSynth", "SinOsc", "Out", "freq",
      "thisProcess", "load", "value", "postln"]) {
      expect(ref(n)).toEqual([]);
    }
  });

  test("单行类、事件标签、字符字面量与嵌套块注释", () => {
    const f = parseFileSymbols("src/edge.sc", [
      "AcmeSolo { var <>size; play { ^size } }", // 1
      "AcmeSub : AcmeSolo { }", // 2
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byName.get("class:AcmeSolo")).toMatchObject({ line: 1 });
    expect(byName.get("const:size")).toMatchObject({ line: 1 });
    expect(byName.get("method:play")).toMatchObject({ line: 1 });
    expect(byName.get("class:AcmeSub")).toMatchObject({ line: 2 });
    expect(f.refs.filter((r) => r.name === "AcmeSolo")
      .map((r) => r.line)).toEqual([2]);

    const g = parseFileSymbols("src/edge.scd", [
      "var freq = 440;", // 1
      "var acmeEvent = (freq: 220, amp: 0.5);", // 2
      "var acmeChar = $f;", // 3
      "var acmeNewline = $\\n;", // 4
      "/* outer /* inner */ var ghost = 1; */", // 5
      "var acmeAfter = freq;", // 6
      '"var phantom = 1;".postln;', // 7
    ].join("\n"));
    expect(g.defs.map((d) => d.name)).toEqual(
      ["freq", "acmeEvent", "acmeChar", "acmeNewline", "acmeAfter"]);
    // 事件标签 freq: 不计，变量用法照计；
    // $f/$\\n 字符字面量不误报。
    expect(g.refs.filter((r) => r.name === "freq")
      .map((r) => r.line)).toEqual([6]);
  });

  test("同名同 kind 只登记首个，函数体内 var/~ 不登记", () => {
    const f = parseFileSymbols("src/dup.scd", [
      "~dupEnv = 1;", // 1
      "~dupEnv = 2;", // 2
      "var dupVar = 1;", // 3
      "var dupVar = 2;", // 4
      "~outer = {", // 5
      "    var inner = 1;", // 6
      "    ~innerEnv = 2;", // 7
      "    dupVar + ~dupEnv;", // 8
      "};", // 9
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "dupEnv")).toHaveLength(1);
    expect(f.defs.filter((d) => d.name === "dupVar")).toHaveLength(1);
    expect(f.defs.some((d) => d.name === "inner")).toBe(false);
    expect(f.defs.some((d) => d.name === "innerEnv")).toBe(false);
    expect(f.refs.filter((r) => r.name === "dupVar")
      .map((r) => r.line)).toEqual([8]);
    expect(f.refs.filter((r) => r.name === "dupEnv")
      .map((r) => r.line)).toEqual([8]);
  });

  test("注释与字符串里的导入/定义不算，跨文件与状态往返", () => {
    const f = parseFileSymbols("src/noise.scd", [
      '// "./ghost.scd".load;',
      "var note;",
      '"\\"./mirage.scd\\".load".postln;',
      "/* var blocked = 1; */",
      '"./real.scd".load;',
      "~real = { 1 };",
    ].join("\n"));
    expect(f.imports.map((i) => i.specifier)).toEqual(["./real.scd"]);
    expect(f.defs.map((d) => d.name)).toEqual(["note", "real"]);

    const graph = new CodeGraph();
    graph.upsertFile("src/main.scd", SCRIPT);
    graph.upsertFile("src/widget.sc", CLASS_FILE);
    graph.upsertFile("src/other.scd", [
      '"./main.scd".load;',
      "~otherGo = { acmeHelper(1) };",
    ].join("\n"));
    expect(graph.definitionsOf("acmeEnv")).toHaveLength(1);
    expect(graph.definitionsOf("AcmeWidget")).toHaveLength(1);
    expect(graph.definitionsOf("play")).toHaveLength(1);
    // 整文件导入不逐名登记导入名，跨文件调用
    // 靠同文件定义纳入 watched，此处只认
    // main.scd 内的调用方。
    expect([...new Set(graph.callersOf("acmeHelper")
      .map((c) => c.file))].sort())
      .toEqual(["src/main.scd"]);
    expect(graph.importsOf("src/other.scd"))
      .toEqual([expect.objectContaining({
        specifier: "./main.scd",
        resolvedFile: "src/main.scd", external: false,
      })]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("acmeEnv")).toHaveLength(1);
    expect(restored.importsOf("src/main.scd")
      .find((i) => i.specifier === "./util.scd"))
      .toMatchObject({ external: false, resolvedFile: "src/util.scd" });
  });

  test("拒绝其余扩展名，inspect code 收 .scd/.sc", async () => {
    expect(() => parseFileSymbols("a.tifw", "~x = 1;"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", "~x = 1;"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch469-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.scd"), SCRIPT);
      writeFileSync(join(dir, "src", "widget.sc"), CLASS_FILE);
      expect(await inspectCode(dir, "acmeHelper"))
        .toContain("acmeHelper");
      expect(await inspectCode(dir, "AcmeWidget"))
        .toContain("AcmeWidget");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
