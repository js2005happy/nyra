// 第 475 批守卫：代码图谱跨语言第八十
// 六步 Strudel（本地假仓库）。
// 覆盖：.strudel const/let/var 绑定
// const、箭头函数赋值/function/class/
// 方法/register 字符串名登记，export/
// export default/export 清单标记导出，
// 解构本地名登记，内建同名与 $: 标签不
// 登记；import/export-from/动态
// import/require 通用 JS 导入边与
// samples/loadSamples 字面量导入边（相
// 对解析、后缀认、无后缀/绝对/~/URL/
// scheme 不猜、对象实参不登记）；调用/
// 变量引用、候选名纳入 watched，内建
// Strudel/JS 关键字/成员名/对象键/参数
// 名不误报；// 与 /* */ 注释、
// mini-notation 字符串与模板字符串内容
// 不误报；跨文件定义/导入与状态往返、
// inspect code 收 .strudel、其余扩展名
// 拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  'import { helper } from "./helper.strudel";',
  'import voice from "./voice.strudel";',
  'import "./side.strudel";',
  'samples("github:tidalcycles/dirt-samples");',
  'samples("./bank.json");',
  'const kick = s("bd sn [hh cp]");',
  'let hats = s("hh*8");',
  'var bass = note("c2 eb2").sound("saw");',
  "const verb = (pat) => pat.room(0.5);",
  "const echo2 = pat => pat.delay(0.25);",
  'export const arpLine = note("c4 e4 g4");',
  "function gain2(n) { return n * 2; }",
  "class Voice {",
  "  render(pat) { return helper(pat); }",
  "}",
  'register("myGain", (amt, pat) => pat.gain(amt));',
  "setcps(0.5);",
  "$: stack(kick, hats).gain(1);",
  "_$: verb(bass);",
  "const combo = stack(kick, externalPat).fast(2);",
  "const applied = helper(3);",
  "const obj = { kick: 1, hats };",
  "export { kick, hats as hatLine };",
  "// kick verb helper",
  '/* kick */ const quiet = note("kick helper bd");',
  "const tpl = `kick ${hats}`;",
  "const { a, b: c } = pair;",
  "const [first, second] = list;",
  'const loaded = await import("./mod.strudel");',
].join("\n");

describe("batch475 code graph strudel", () => {
  test("定义与导出：const/let/var/箭头/function/class/register，export 清单翻标记", () => {
    const f = parseFileSymbols("src/main.strudel", MAIN);
    const byName = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byName.get("const:kick")).toMatchObject(
      { line: 6, exported: true });
    expect(byName.get("const:hats")).toMatchObject(
      { line: 7, exported: true });
    expect(byName.get("const:bass")).toMatchObject(
      { line: 8, exported: false });
    expect(byName.get("function:verb")).toMatchObject(
      { line: 9, exported: false });
    expect(byName.get("function:echo2")).toMatchObject(
      { line: 10, exported: false });
    expect(byName.get("const:arpLine")).toMatchObject(
      { line: 11, exported: true });
    expect(byName.get("function:gain2")).toMatchObject(
      { line: 12, exported: false });
    expect(byName.get("class:Voice")).toMatchObject(
      { line: 13, exported: false });
    expect(byName.get("method:render")).toMatchObject(
      { line: 14, exported: false });
    expect(byName.get("function:myGain")).toMatchObject(
      { line: 16, exported: true });
    expect(byName.get("const:a")).toMatchObject(
      { line: 27, exported: false });
    expect(byName.get("const:c")).toMatchObject(
      { line: 27, exported: false });
    expect(byName.get("const:first")).toMatchObject(
      { line: 28, exported: false });
    expect(byName.get("const:second")).toMatchObject(
      { line: 28, exported: false });
    for (const n of ["note", "s", "sound", "stack",
      "gain", "setcps", "pat", "amt", "n",
      "register", "samples", "$", "_$"]) {
      expect(f.defs.some((d) => d.name === n)).toBe(false);
    }
  });

  test("导入边：import/export-from/动态 import/require 与 samples 字面量", () => {
    const src = [
      'import { helper } from "./helper.strudel";',
      'import voice from "./voice.strudel";',
      'import "./side.strudel";',
      'export { kick } from "./kick.strudel";',
      'const loaded = await import("./mod.strudel");',
      'const req = require("./req.strudel");',
      'samples("github:tidalcycles/dirt-samples");',
      'samples("./bank.json");',
      'loadSamples("lib/bank2.json");',
      'samples("https://example.com/bank.json");',
      'samples("bank");',
      'samples("/abs/bank.json");',
      'samples("~/bank.json");',
      'samples({ bd: "bd.wav" });',
      '// samples("./ghost.json")',
      'const str = "samples(./ghost2.json)";',
    ].join("\n");
    const f = parseFileSymbols("src/main.strudel", src);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 1, specifier: "./helper.strudel",
        resolvedFile: "src/helper.strudel", external: false,
        names: [{ imported: "helper", local: "helper" }] }),
      expect.objectContaining({
        line: 2, specifier: "./voice.strudel",
        resolvedFile: "src/voice.strudel", external: false,
        names: [{ imported: "default", local: "voice" }] }),
      expect.objectContaining({
        line: 3, specifier: "./side.strudel",
        resolvedFile: "src/side.strudel", external: false,
        names: [] }),
      expect.objectContaining({
        line: 4, specifier: "./kick.strudel",
        resolvedFile: "src/kick.strudel", external: false,
        reexport: true,
        names: [{ imported: "kick", local: "kick" }] }),
      expect.objectContaining({
        line: 5, specifier: "./mod.strudel",
        resolvedFile: "src/mod.strudel", external: false,
        dynamic: true }),
      expect.objectContaining({
        line: 6, specifier: "./req.strudel",
        resolvedFile: "src/req.strudel", external: false,
        dynamic: true }),
      expect.objectContaining({
        line: 7,
        specifier: "github:tidalcycles/dirt-samples",
        resolvedFile: null, external: true, names: [] }),
      expect.objectContaining({
        line: 8, specifier: "./bank.json",
        resolvedFile: "src/bank.json", external: false,
        names: [] }),
      expect.objectContaining({
        line: 9, specifier: "lib/bank2.json",
        resolvedFile: "src/lib/bank2.json",
        external: false, names: [] }),
      expect.objectContaining({
        line: 10,
        specifier: "https://example.com/bank.json",
        resolvedFile: null, external: true, names: [] }),
      expect.objectContaining({
        line: 11, specifier: "bank",
        resolvedFile: null, external: true, names: [] }),
      expect.objectContaining({
        line: 12, specifier: "/abs/bank.json",
        resolvedFile: null, external: true, names: [] }),
      expect.objectContaining({
        line: 13, specifier: "~/bank.json",
        resolvedFile: null, external: true, names: [] }),
    ]);
  });

  test("引用口径：调用/变量/stack 实参计，对象键/export 清单/定义头不计", () => {
    const f = parseFileSymbols("src/main.strudel", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("kick").map((r) => [r.line, r.call]))
      .toEqual([[18, false], [20, false]]);
    expect(ref("hats").map((r) => [r.line, r.call]))
      .toEqual([[18, false], [22, false]]);
    expect(ref("verb")).toEqual([
      expect.objectContaining({ line: 19, call: true })]);
    expect(ref("bass")).toEqual([
      expect.objectContaining({ line: 19, call: false })]);
    expect(ref("helper").map((r) => [r.line, r.call]))
      .toEqual([[14, true], [21, true]]);
    expect(ref("externalPat")).toEqual([
      expect.objectContaining({ line: 20, call: false })]);
    for (const n of ["pat", "amt", "n", "bd", "sn",
      "hh", "cp", "hatLine", "arpLine", "echo2"]) {
      expect(ref(n)).toEqual([]);
    }
  });

  test("内建 Strudel/JS 不误报，外部候选计调用与引用", () => {
    const src = [
      'const kick = s("bd");',
      "setcps(0.5);",
      "hush();",
      "$: stack(kick, externalPat).gain(1).fast(2);",
      "_$: seq(kick, kick).slow(2);",
      "cat(kick, kick);",
      "all((pat) => pat.gain(1));",
      "const line = note(\"c4\")",
      "  .every(2, (pat) => pat.rev())",
      "  .sound(\"saw\");",
      "const out = externalFn(kick);",
      "console.log(Math.max(1, 2));",
    ].join("\n");
    const f = parseFileSymbols("src/noise.strudel", src);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    // externalPat/externalFn 本文件无定义，
    // 候选名纳入 watched 照计（跨文件不断
    // 链）。
    expect(ref("externalPat")).toEqual([
      expect.objectContaining({ line: 4, call: false })]);
    expect(ref("externalFn")).toEqual([
      expect.objectContaining({ line: 11, call: true })]);
    expect(ref("kick").map((r) => r.line))
      .toEqual([4, 5, 5, 6, 6, 11]);
    for (const n of ["setcps", "hush", "stack",
      "seq", "cat", "all", "every", "rev",
      "note", "s", "sound", "gain", "fast",
      "slow", "cps", "pat", "console", "Math",
      "log", "max", "$", "_$"]) {
      expect(ref(n)).toEqual([]);
    }
  });

  test("注释/块注释/mini-notation 字符串与模板不误报", () => {
    const src = [
      'const kick = s("bd");',
      "// kick helper",
      "/* kick helper */",
      'const strPat = s("kick helper bd sn");',
      "const tpl = `kick ${helper}`;",
      "$: kick; // helper",
    ].join("\n");
    const f = parseFileSymbols("src/quiet.strudel", src);
    expect(f.imports).toEqual([]);
    expect(f.defs.map((d) => d.name))
      .toEqual(["kick", "strPat", "tpl"]);
    expect(f.refs.filter((r) => r.name === "kick"))
      .toEqual([expect.objectContaining(
        { line: 6, call: false })]);
    expect(f.refs.filter((r) => r.name === "helper"))
      .toEqual([]);
  });

  test("export 清单在定义前、赋值形 class/function、内建同名不登记", () => {
    const src = [
      "export { kick, verb as verbLine };",
      'const kick = s("bd");',
      "const verb = (pat) => pat;",
      "const Voice = class {",
      "  render(pat) { return kick; }",
      "};",
      "const maker = function (n) { return n; };",
      'const note = s("bd");',
      "export default function mainPat() { return kick; }",
      "const load = async (pat) => pat;",
      "$: stack(kick, verb(kick));",
    ].join("\n");
    const f = parseFileSymbols("src/local.strudel", src);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported]))
      .toEqual([
        ["kick", "const", true],
        ["verb", "function", true],
        ["Voice", "class", false],
        ["render", "method", false],
        ["maker", "function", false],
        ["mainPat", "function", true],
        ["load", "function", false],
      ]);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("kick").map((r) => r.line))
      .toEqual([5, 9, 11, 11]);
    expect(ref("verb")).toEqual([
      expect.objectContaining({ line: 11, call: true })]);
    for (const n of ["verbLine", "note", "pat", "n"]) {
      expect(ref(n)).toEqual([]);
    }
  });

  test("跨文件定义/导入与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.strudel", MAIN);
    graph.upsertFile("src/helper.strudel", [
      'export const externalPat = s("cp");',
      "export function helper(n) { return n * 2; }",
    ].join("\n"));
    graph.upsertFile("src/caller.strudel", [
      'import { helper } from "./helper.strudel";',
      "$: stack(externalPat, kick).gain(1);",
      "const out = helper(3);",
    ].join("\n"));
    expect(graph.definitionsOf("kick")).toHaveLength(1);
    expect(graph.definitionsOf("externalPat"))
      .toHaveLength(1);
    expect(graph.callersOf("helper").map((c) => c.file))
      .toEqual(expect.arrayContaining([
        "src/main.strudel", "src/caller.strudel"]));
    expect(graph.referencesOf("externalPat")
      .map((r) => r.file))
      .toEqual(expect.arrayContaining([
        "src/main.strudel", "src/caller.strudel"]));
    expect(graph.importsOf("src/main.strudel"))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({
          specifier: "./helper.strudel",
          resolvedFile: "src/helper.strudel",
          external: false }),
        expect.objectContaining({
          specifier: "./bank.json",
          resolvedFile: "src/bank.json",
          external: false }),
      ]));
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("externalPat"))
      .toHaveLength(1);
    expect(restored.importsOf("src/caller.strudel")[0])
      .toMatchObject({
        external: false,
        resolvedFile: "src/helper.strudel" });
  });

  test("samples/register 行不算引用，字符串名不误报", () => {
    const src = [
      'samples("./bank.json");',
      'register("myGain", (amt, pat) => pat.gain(amt));',
      'const kick = s("bd");',
      "$: kick.gain(1);",
    ].join("\n");
    const f = parseFileSymbols("src/reg.strudel", src);
    expect(f.refs.filter((r) => r.name === "kick"))
      .toEqual([expect.objectContaining(
        { line: 4, call: false })]);
    expect(f.refs.filter((r) => r.name === "myGain"))
      .toEqual([]);
    expect(f.imports.map((i) => i.specifier))
      .toEqual(["./bank.json"]);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported]))
      .toEqual([
        ["myGain", "function", true],
        ["kick", "const", false],
      ]);
  });

  test("拒绝其余扩展名，inspect code 收 .strudel", async () => {
    expect(() => parseFileSymbols("a.tifw", 'kick = s("bd")'))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", 'kick = s("bd")'))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch475-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.strudel"), MAIN);
      writeFileSync(join(dir, "src", "helper.strudel"),
        'export const externalPat = s("cp");\n');
      expect(await inspectCode(dir, "kick")).toContain("kick");
      expect(await inspectCode(dir, "externalPat"))
        .toContain("externalPat");
      expect(await inspectCode(dir, "verb")).toContain("verb");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
