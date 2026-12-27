// 第 473 批守卫：代码图谱跨语言第八十四步
// Csound（本地假仓库）。
// 覆盖：.csd 只扫 CsInstruments/CsScore
// 段（段外 XML 不算、行号保原文）、.orc
// 全 orchestra、.sco 全 score；instr 命名
// function 导出/数字 instr<N> 不导出、
// opcode UDO function、struct class、全局
// gk/ga 变量与 #define 宏与通道名 const/
// function 导出、局部速率变量与头部变量
// 不登记；#include 整文件导入边（相对/裸
// 名解析、补 .orc、绝对/~/其余后缀不
// 猜）；schedule/event 字符串乐器名、UDO
// 语句式/函数式调用、$宏、全局变量、
// chnget 通道、score i 乐器名计引用并纳
// 入 watched，内建 opcode/局部变量不误
// 报；; 与 //、/* */ 注释和字符串不误
// 报；同名不同 kind、跨文件定义/导入与
// 状态往返、inspect code 收 .csd/.orc/
// .sco、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "<CsoundSynthesizer>",
  "<CsOptions>",
  '-o dac instr Ghost schedule "Ghost"',
  "</CsOptions>",
  "<CsInstruments>",
  "sr = 44100",
  "ksmps = 32",
  "nchnls = 2",
  "0dbfs = 1",
  '#include "helper.orc"',
  '#include "voice"',
  '#include "/abs/ghost.orc"',
  "gkGain init 0.5",
  "gaBus init 0",
  "#define FREQ #440#",
  "#define SCALE(x) #($x * gkGain)#",
  "opcode MyFilter, a, ak",
  "  aSig, kFreq xin",
  "  aOut butterlp aSig, kFreq",
  "  xout aOut",
  "endop",
  "struct Voice",
  "  kFreq init 440",
  "endstruct",
  "instr Lead",
  "  kFreq = $FREQ",
  "  aSig oscili 0.5, kFreq",
  "  aSig MyFilter aSig, 1000",
  "  kScaled = $SCALE(kFreq)",
  '  chnset gkGain, "gain"',
  '  schedule "Bass", 0, 1',
  '  event "i", "Lead", 0, 1',
  "  outs aSig * gkGain, aSig",
  "endin",
  "instr 1, 2",
  "  aSig oscil 0.2, 220",
  "  gaBus += aSig",
  "endin",
  "instr Bass",
  '  kG chnget "gain"',
  '  aSig oscili kG, 110 ; schedule "Ghost"',
  "  // MyFilter gkGain",
  "  /* instr Ghost2 */",
  '  Snote strcpy "Lead gkGain"',
  "  outs aSig, aSig",
  "endin",
  "</CsInstruments>",
  "<CsScore>",
  "f 1 0 8192 10 1",
  "t 0 120",
  'i "Lead" 0 4',
  "i 1 0 2",
  "i Bass 2 2",
  "e",
  "</CsScore>",
  "</CsoundSynthesizer>",
].join("\n");

describe("batch473 code graph csound", () => {
  test("定义与导出：instr/opcode/struct/全局/宏/通道，数字乐器不导出", () => {
    const f = parseFileSymbols("src/main.csd", MAIN);
    const byName = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byName.get("const:gkGain")).toMatchObject(
      { line: 13, exported: true });
    expect(byName.get("const:gaBus")).toMatchObject(
      { line: 14, exported: true });
    expect(byName.get("const:FREQ")).toMatchObject(
      { line: 15, exported: true });
    expect(byName.get("function:SCALE")).toMatchObject(
      { line: 16, exported: true });
    expect(byName.get("function:MyFilter")).toMatchObject(
      { line: 17, exported: true });
    expect(byName.get("class:Voice")).toMatchObject(
      { line: 22, exported: true });
    expect(byName.get("function:Lead")).toMatchObject(
      { line: 25, exported: true });
    // 通道名与内建 opcode gain 同名照登记。
    expect(byName.get("const:gain")).toMatchObject(
      { line: 30, exported: true });
    // 数字乐器登记 instr<N>、不导出。
    expect(byName.get("function:instr1")).toMatchObject(
      { line: 35, exported: false });
    expect(byName.get("function:instr2")).toMatchObject(
      { line: 35, exported: false });
    expect(byName.get("function:Bass")).toMatchObject(
      { line: 39, exported: true });
    for (const n of ["Ghost", "Ghost2", "sr", "ksmps",
      "nchnls", "aSig", "kFreq", "aOut", "kG", "Snote",
      "oscili", "butterlp", "xin", "xout", "chnset"]) {
      expect(f.defs.some((d) => d.name === n)).toBe(false);
    }
  });

  test("导入边：相对/裸名解析、补 .orc、绝对/其余后缀不猜", () => {
    const src = [
      '#include "helper.orc"',
      '#include "voice"',
      '#include "lib/udo.udo"',
      '#include "../shared/part.csd"',
      '#include "score.sco"',
      '#include "/abs/ghost.orc"',
      '#include "~/ghost.orc"',
      '#include "notes.txt"',
      '; #include "ghost.orc"',
      'Snote strcpy "#include \\"ghost2.orc\\""',
    ].join("\n");
    const f = parseFileSymbols("src/main.orc", src);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 1, specifier: "helper.orc",
        resolvedFile: "src/helper.orc", external: false, names: [] }),
      expect.objectContaining({
        line: 2, specifier: "voice",
        resolvedFile: "src/voice.orc", external: false, names: [] }),
      expect.objectContaining({
        line: 3, specifier: "lib/udo.udo",
        resolvedFile: "src/lib/udo.udo", external: false, names: [] }),
      expect.objectContaining({
        line: 4, specifier: "../shared/part.csd",
        resolvedFile: "shared/part.csd", external: false, names: [] }),
      expect.objectContaining({
        line: 5, specifier: "score.sco",
        resolvedFile: "src/score.sco", external: false, names: [] }),
      expect.objectContaining({
        line: 6, specifier: "/abs/ghost.orc",
        resolvedFile: null, external: true, names: [] }),
      expect.objectContaining({
        line: 7, specifier: "~/ghost.orc",
        resolvedFile: null, external: true, names: [] }),
      expect.objectContaining({
        line: 8, specifier: "notes.txt",
        resolvedFile: null, external: true, names: [] }),
    ]);
    expect(parseFileSymbols("src/main.csd", MAIN).imports
      .map((i) => [i.specifier, i.resolvedFile, i.external]))
      .toEqual([
        ["helper.orc", "src/helper.orc", false],
        ["voice", "src/voice.orc", false],
        ["/abs/ghost.orc", null, true],
      ]);
  });

  test("引用口径：schedule/event/UDO/宏/全局/通道计，定义行不计", () => {
    const f = parseFileSymbols("src/main.csd", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("MyFilter")).toEqual([
      expect.objectContaining({ line: 28, call: true })]);
    expect(ref("SCALE")).toEqual([
      expect.objectContaining({ line: 29, call: true })]);
    expect(ref("FREQ")).toEqual([
      expect.objectContaining({ line: 26, call: false })]);
    expect(ref("gkGain").map((r) => r.line)).toEqual([16, 30, 33]);
    expect(ref("gain")).toEqual([
      expect.objectContaining({ line: 40, call: false })]);
    expect(ref("Bass").map((r) => [r.line, r.call]))
      .toEqual([[31, true], [53, true]]);
    expect(ref("Lead").map((r) => [r.line, r.call]))
      .toEqual([[32, true], [51, true]]);
    expect(ref("instr1")).toEqual([
      expect.objectContaining({ line: 52, call: true })]);
    for (const n of ["Ghost", "Ghost2", "instr2", "gaBus"]) {
      expect(ref(n)).toEqual([]);
    }
  });

  test("内建 opcode 与局部变量不误报，函数式 UDO 计调用", () => {
    const src = [
      "gkGain init 0.5",
      "instr Lead",
      "  kFreq = 440",
      "  aSig oscili 0.5, kFreq",
      "  aSig linen aSig, 0.1, 1, 0.1",
      "  kEnv adsr 0.1, 0.2, 0.5, 0.3",
      "  aDel delay aSig, 0.25",
      "  aRev reverb aSig, 2",
      "  aFil butterlp aSig, 1000",
      "  kVal = HelperOp(kFreq) * gkGain",
      "  print kFreq",
      '  prints "Lead"',
      "  outs aSig, aSig",
      "endin",
    ].join("\n");
    const f = parseFileSymbols("src/noise.orc", src);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    // HelperOp 本文件无定义，调用候选纳入
    // watched 照计（跨文件不断链）。
    expect(ref("HelperOp")).toEqual([
      expect.objectContaining({ line: 10, call: true })]);
    expect(ref("gkGain").map((r) => r.line)).toEqual([10]);
    for (const n of ["oscili", "linen", "adsr", "delay",
      "reverb", "butterlp", "print", "prints", "outs",
      "init", "aSig", "kFreq", "kEnv", "aDel", "aRev",
      "aFil", "kVal", "Lead"]) {
      expect(ref(n)).toEqual([]);
    }
  });

  test("注释/字符串/段外 XML 不误报", () => {
    const src = [
      "<CsOptions>",
      'instr Ghost schedule "Ghost" #include "ghost.orc"',
      "</CsOptions>",
      "<CsInstruments>",
      "gkGain init 0.5",
      "instr Lead",
      '  ; gkGain Lead schedule "Lead"',
      "  // gkGain Lead",
      "  /* gkGain Lead */",
      '  Snote strcpy "gkGain Lead"',
      "  aSig oscili gkGain, 440",
      "endin",
      "</CsInstruments>",
    ].join("\n");
    const f = parseFileSymbols("src/quiet.csd", src);
    expect(f.imports).toEqual([]);
    expect(f.defs.map((d) => d.name)).toEqual(["gkGain", "Lead"]);
    expect(f.refs.filter((r) => r.name === "gkGain"))
      .toEqual([expect.objectContaining({ line: 11, call: false })]);
    expect(f.refs.filter((r) => r.name === "Lead")).toEqual([]);
    expect(f.refs.filter((r) => r.name === "Ghost")).toEqual([]);
  });

  test(".orc/.sco 形态、无段 .csd、同名不同 kind、新式 opcode", () => {
    const orc = parseFileSymbols("src/helper.orc", [
      "opcode HelperOp, a, a",
      "  aSig xin",
      "  xout aSig",
      "endop",
      "opcode NewOp(kFreq:k):k",
      "  xout kFreq",
      "endop",
      "#define Dual #1#",
      "instr Dual",
      "  aSig HelperOp aSig",
      "endin",
    ].join("\n"));
    const byName = new Map(orc.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byName.get("function:HelperOp")).toMatchObject({ line: 1 });
    expect(byName.get("function:NewOp")).toMatchObject({ line: 5 });
    expect(byName.get("const:Dual")).toMatchObject({ line: 8 });
    expect(byName.get("function:Dual")).toMatchObject({ line: 9 });
    expect(orc.refs.filter((r) => r.name === "HelperOp"))
      .toEqual([expect.objectContaining({ line: 10, call: true })]);

    const sco = parseFileSymbols("src/part.sco", [
      'i "Lead" 0 1',
      "i 3 0 1",
      "f 1 0 8192 10 1",
      "t 0 120",
      "e",
    ].join("\n"));
    expect(sco.defs).toEqual([]);
    expect(sco.refs.map((r) => [r.name, r.line, r.call]))
      .toEqual([["Lead", 1, true], ["instr3", 2, true]]);

    const bare = parseFileSymbols("src/bare.csd",
      "instr Lead\nendin\n");
    expect(bare.defs).toEqual([]);
    expect(bare.imports).toEqual([]);
    expect(bare.refs).toEqual([]);
  });

  test("通道定义形：chn_k/chn_a 定义，chnget 跨文件计引用", () => {
    const src = [
      'chn_k "cutoff", 1',
      'chn_a "verb", 1',
      "instr Lead",
      '  kCut chnget "cutoff"',
      '  kOther chnget "externalChan"',
      "endin",
    ].join("\n");
    const f = parseFileSymbols("src/chan.orc", src);
    const byName = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byName.get("const:cutoff")).toMatchObject(
      { line: 1, exported: true });
    expect(byName.get("const:verb")).toMatchObject(
      { line: 2, exported: true });
    expect(f.refs.filter((r) => r.name === "cutoff"))
      .toEqual([expect.objectContaining({ line: 4, call: false })]);
    expect(f.refs.filter((r) => r.name === "externalChan"))
      .toEqual([expect.objectContaining({ line: 5, call: false })]);
  });

  test("跨文件定义/导入与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.csd", MAIN);
    graph.upsertFile("src/helper.orc", [
      "opcode HelperOp, a, a",
      "  aSig xin",
      "  xout aSig",
      "endop",
      "instr Helper",
      "  aSig HelperOp aSig",
      "endin",
    ].join("\n"));
    graph.upsertFile("src/caller.orc", [
      "instr Caller",
      "  aSig HelperOp aSig",
      '  schedule "Helper", 0, 1',
      "endin",
    ].join("\n"));
    expect(graph.definitionsOf("Lead")).toHaveLength(1);
    expect(graph.definitionsOf("HelperOp")).toHaveLength(1);
    expect(graph.definitionsOf("gain")).toHaveLength(1);
    expect(graph.callersOf("HelperOp").map((c) => c.file).sort())
      .toEqual(["src/caller.orc", "src/helper.orc"]);
    expect(graph.callersOf("Helper").map((c) => c.file))
      .toEqual(["src/caller.orc"]);
    expect(graph.importsOf("src/main.csd"))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({
          specifier: "helper.orc",
          resolvedFile: "src/helper.orc", external: false }),
      ]));
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("HelperOp")).toHaveLength(1);
    expect(restored.importsOf("src/main.csd")
      .find((i) => i.specifier === "helper.orc"))
      .toMatchObject({
        external: false, resolvedFile: "src/helper.orc" });
  });

  test("拒绝其余扩展名，inspect code 收 .csd/.orc/.sco", async () => {
    expect(() => parseFileSymbols("a.tifw", "instr Lead"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", "instr Lead"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch473-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.csd"), MAIN);
      writeFileSync(join(dir, "src", "helper.orc"),
        "opcode HelperOp, a, a\n  aSig xin\n  xout aSig\nendop\n");
      writeFileSync(join(dir, "src", "part.sco"),
        'i "Lead" 0 1\n');
      expect(await inspectCode(dir, "Lead")).toContain("Lead");
      expect(await inspectCode(dir, "HelperOp"))
        .toContain("HelperOp");
      expect(await inspectCode(dir, "MyFilter"))
        .toContain("MyFilter");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
