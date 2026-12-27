// 第 476 批守卫：代码图谱跨语言第八十
// 七步 Sonic Pi（本地假仓库）。
// 覆盖：.sonicpi define/live_loop 符号
// 名 function、def function/method、顶
// 格 class/module、顶格常量/变量 const
// （lambda/proc/箭头值 function）、set
// 通道 const 登记，顶层默认导出、缩进
// define/live_loop 不导出、私有 def 不
// 导出，同名同 kind 只登记首个，参数/
// 局部/内建同名赋值不登记，符号名可与
// 内建同名（live_loop :tick）；
// require_relative/load_file/run_file/
// eval_file 相对解析（.sonicpi/.rb 后缀
// 认、无后缀补 .sonicpi、其余后缀/绝
// 对/~/URL 不猜）、require external、
// 注释/字符串/成员调用形式不算；命令
// 式/括号调用计调用、变量计引用，
// cue 计调用、sync/sync: 选项/get 通道
// 计引用，候选名纳入 watched，内建/
// Ruby 关键字/成员名/哈希标签/参数名/
// 局部名不误报，符号字面量一般不计；
// # 注释、=begin/=end、字符串与
// heredoc 内容不误报；跨文件定义/导入
// 与状态往返、inspect code 收
// .sonicpi、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  'require_relative "helper"',
  'require_relative "./voice.sonicpi"',
  'load_file "lib/bank.rb"',
  'run_file "../shared/defs"',
  'eval_file "./extra.sonicpi"',
  'require "json"',
  "use_bpm 120",
  "use_synth :tb303",
  "RootNote = 60",
  "notes = (ring 60, 64, 67)",
  "verb = ->(amt) { amt * 2 }",
  "define :helper do |amt|",
  "  play RootNote + amt",
  "end",
  "define :helper do",
  "  play 72",
  "end",
  "def bass_line(root)",
  "  play root - 12",
  "end",
  "live_loop :drums do",
  "  sample :loop_amen",
  "  cue :tick",
  "  sleep 1",
  "end",
  "live_loop :bass, sync: :drums do",
  "  bass_line RootNote",
  "  helper 3",
  "  sync :tick",
  "  sleep 1",
  "end",
  "set :level, 0.8",
  "in_thread do",
  "  play get[:level] * 60",
  "  external_fn notes",
  "end",
  "# helper drums tick level",
  'msg = "helper drums"',
  "with_fx :reverb, room: 0.5 do",
  "  play notes.tick",
  "end",
].join("\n");

describe("batch476 code graph sonic pi", () => {
  test("定义与导出：define/live_loop/def/常量/变量/lambda/set，同名同 kind 只登记首个", () => {
    const f = parseFileSymbols("src/main.sonicpi", MAIN);
    const byName = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byName.get("const:RootNote")).toMatchObject(
      { line: 9, exported: true });
    expect(byName.get("const:notes")).toMatchObject(
      { line: 10, exported: true });
    expect(byName.get("function:verb")).toMatchObject(
      { line: 11, exported: true });
    expect(byName.get("function:helper")).toMatchObject(
      { line: 12, exported: true });
    expect(byName.get("function:bass_line")).toMatchObject(
      { line: 18, exported: true });
    expect(byName.get("function:drums")).toMatchObject(
      { line: 21, exported: true });
    expect(byName.get("function:bass")).toMatchObject(
      { line: 26, exported: true });
    expect(byName.get("const:level")).toMatchObject(
      { line: 32, exported: true });
    expect(byName.get("const:msg")).toMatchObject(
      { line: 38, exported: true });
    expect(f.defs.filter((d) => d.name === "helper"))
      .toHaveLength(1);
    for (const n of ["use_bpm", "use_synth", "play",
      "sample", "sleep", "cue", "sync", "set",
      "get", "ring", "with_fx", "in_thread",
      "amt", "root", "tb303", "loop_amen",
      "reverb", "room", "tick"]) {
      expect(f.defs.some((d) => d.name === n)).toBe(false);
    }
  });

  test("导入边：require_relative/load_file/run_file/eval_file 相对解析，require external", () => {
    const src = [
      'require_relative "helper"',
      'require_relative "./voice.sonicpi"',
      'load_file "lib/bank.rb"',
      'run_file "../shared/defs"',
      'eval_file("./extra.sonicpi")',
      'require "json"',
      'require "./local.sonicpi"',
      'require_relative "/abs/x.sonicpi"',
      'load_file "~/x.sonicpi"',
      'run_file "https://example.com/x.sonicpi"',
      'eval_file "./bank.wav"',
      '# require_relative "ghost"',
      's = "load_file ghost2"',
      'obj.load_file "member.sonicpi"',
    ].join("\n");
    const f = parseFileSymbols("src/main.sonicpi", src);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 1, specifier: "helper",
        resolvedFile: "src/helper.sonicpi",
        external: false, names: [] }),
      expect.objectContaining({
        line: 2, specifier: "./voice.sonicpi",
        resolvedFile: "src/voice.sonicpi",
        external: false, names: [] }),
      expect.objectContaining({
        line: 3, specifier: "lib/bank.rb",
        resolvedFile: "src/lib/bank.rb",
        external: false, names: [] }),
      expect.objectContaining({
        line: 4, specifier: "../shared/defs",
        resolvedFile: "shared/defs.sonicpi",
        external: false, names: [] }),
      expect.objectContaining({
        line: 5, specifier: "./extra.sonicpi",
        resolvedFile: "src/extra.sonicpi",
        external: false, names: [] }),
      expect.objectContaining({
        line: 6, specifier: "json",
        resolvedFile: null, external: true,
        names: [] }),
      expect.objectContaining({
        line: 7, specifier: "./local.sonicpi",
        resolvedFile: null, external: true,
        names: [] }),
      expect.objectContaining({
        line: 8, specifier: "/abs/x.sonicpi",
        resolvedFile: null, external: true,
        names: [] }),
      expect.objectContaining({
        line: 9, specifier: "~/x.sonicpi",
        resolvedFile: null, external: true,
        names: [] }),
      expect.objectContaining({
        line: 10,
        specifier: "https://example.com/x.sonicpi",
        resolvedFile: null, external: true,
        names: [] }),
      expect.objectContaining({
        line: 11, specifier: "./bank.wav",
        resolvedFile: null, external: true,
        names: [] }),
    ]);
  });

  test("引用口径：命令式调用/cue 计调用，变量/sync/get 计引用，定义头/导入行不计", () => {
    const f = parseFileSymbols("src/main.sonicpi", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("helper")).toEqual([
      expect.objectContaining({ line: 28, call: true })]);
    expect(ref("bass_line")).toEqual([
      expect.objectContaining({ line: 27, call: true })]);
    expect(ref("RootNote").map((r) => [r.line, r.call]))
      .toEqual([[13, false], [27, false]]);
    expect(ref("notes").map((r) => [r.line, r.call]))
      .toEqual([[35, false], [40, false]]);
    expect(ref("drums")).toEqual([
      expect.objectContaining({ line: 26, call: false })]);
    expect(ref("tick").map((r) => [r.line, r.call]))
      .toEqual([[23, true], [29, false]]);
    expect(ref("level")).toEqual([
      expect.objectContaining({ line: 34, call: false })]);
    expect(ref("external_fn")).toEqual([
      expect.objectContaining({ line: 35, call: true })]);
    for (const n of ["verb", "bass", "msg", "amt",
      "root", "tb303", "loop_amen", "reverb",
      "room"]) {
      expect(ref(n)).toEqual([]);
    }
  });

  test("内建 Sonic Pi/Ruby 不误报，外部候选计调用与引用", () => {
    const src = [
      "use_bpm 120",
      "use_random_seed 42",
      "notes = (scale :c4, :major)",
      "live_loop :drums do",
      "  use_synth :tb303",
      "  play notes.choose, amp: 0.5",
      "  sample :loop_amen, rate: 1",
      "  sleep 1",
      "end",
      "with_fx :reverb do",
      "  play chord(:e3, :minor).choose",
      "end",
      "puts notes.length",
      "out = external_fn(notes)",
      "play external_note",
    ].join("\n");
    const f = parseFileSymbols("src/noise.sonicpi", src);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    // external_fn/external_note 本文件无定
    // 义，候选名纳入 watched 照计（跨文件
    // 不断链）。
    expect(ref("external_fn")).toEqual([
      expect.objectContaining({ line: 14, call: true })]);
    expect(ref("external_note")).toEqual([
      expect.objectContaining({ line: 15, call: false })]);
    expect(ref("notes").map((r) => r.line))
      .toEqual([6, 13, 14]);
    for (const n of ["use_bpm", "use_random_seed",
      "scale", "live_loop", "use_synth", "play",
      "choose", "amp", "sample", "rate",
      "sleep", "with_fx", "chord", "puts",
      "length", "tb303", "loop_amen", "reverb",
      "c4", "major", "e3", "minor", "drums"]) {
      expect(ref(n)).toEqual([]);
    }
  });

  test("注释/=begin/字符串/heredoc 与符号字面量不误报", () => {
    const src = [
      "notes = (ring 60, 64)",
      "# notes helper",
      "=begin",
      "notes helper",
      "=end",
      'msg = "notes helper"',
      "txt = <<~EOS",
      "  notes helper",
      "EOS",
      "use_synth :tb303",
      "play notes.tick",
    ].join("\n");
    const f = parseFileSymbols("src/quiet.sonicpi", src);
    expect(f.imports).toEqual([]);
    expect(f.defs.map((d) => d.name))
      .toEqual(["notes", "msg", "txt"]);
    expect(f.refs.filter((r) => r.name === "notes"))
      .toEqual([expect.objectContaining(
        { line: 11, call: false })]);
    for (const n of ["helper", "tb303", "EOS"]) {
      expect(f.refs.filter((r) => r.name === n))
        .toEqual([]);
    }
  });

  test("缩进 define/method/私有 def/class/lambda/proc/符号名与内建同名/局部不登记", () => {
    const src = [
      "class Voice",
      "  def render(amt)",
      "    play amt",
      "  end",
      "end",
      "private def secret(x)",
      "  play x",
      "end",
      "maker = proc { |n| n * 2 }",
      "maker2 = lambda do |n|",
      "  n + 1",
      "end",
      "play = 60",
      "in_thread do",
      "  define :inner do",
      "    play 60",
      "  end",
      "  local_note = 64",
      "  play local_note",
      "end",
      "live_loop :tick do",
      "  sleep 1",
      "end",
      "set :tick, 1",
      "helper2 = 1",
      "helper2 = 2",
      "define :dup do",
      "end",
      "dup = 3",
    ].join("\n");
    const f = parseFileSymbols("src/local.sonicpi", src);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported]))
      .toEqual([
        ["Voice", "class", true],
        ["render", "method", false],
        ["secret", "function", false],
        ["maker", "function", true],
        ["maker2", "function", true],
        ["inner", "function", false],
        ["tick", "function", true],
        ["tick", "const", true],
        ["helper2", "const", true],
        ["dup", "function", true],
        ["dup", "const", true],
      ]);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    for (const n of ["amt", "x", "n", "local_note",
      "play", "inner", "secret", "render"]) {
      expect(ref(n)).toEqual([]);
    }
  });

  test("跨文件定义/导入与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.sonicpi", MAIN);
    graph.upsertFile("src/helper.sonicpi", [
      "define :external_fn do |notes|",
      "  play notes.first",
      "end",
      "live_loop :tick do",
      "  sleep 1",
      "end",
    ].join("\n"));
    graph.upsertFile("src/caller.sonicpi", [
      'require_relative "helper"',
      "live_loop :watcher, sync: :tick do",
      "  cue :drums",
      "  play get[:level]",
      "  external_fn notes",
      "end",
    ].join("\n"));
    expect(graph.definitionsOf("helper")).toHaveLength(1);
    expect(graph.definitionsOf("external_fn"))
      .toHaveLength(1);
    expect(graph.definitionsOf("tick")).toHaveLength(1);
    expect(graph.callersOf("external_fn")
      .map((c) => c.file))
      .toEqual(expect.arrayContaining([
        "src/main.sonicpi", "src/caller.sonicpi"]));
    expect(graph.callersOf("tick").map((c) => c.file))
      .toContain("src/main.sonicpi");
    expect(graph.referencesOf("drums")
      .map((r) => r.file))
      .toEqual(expect.arrayContaining([
        "src/main.sonicpi", "src/caller.sonicpi"]));
    expect(graph.referencesOf("level")
      .map((r) => r.file))
      .toEqual(expect.arrayContaining([
        "src/main.sonicpi", "src/caller.sonicpi"]));
    expect(graph.importsOf("src/main.sonicpi"))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({
          specifier: "helper",
          resolvedFile: "src/helper.sonicpi",
          external: false }),
        expect.objectContaining({
          specifier: "json",
          resolvedFile: null, external: true }),
      ]));
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("external_fn"))
      .toHaveLength(1);
    expect(restored.importsOf("src/caller.sonicpi")[0])
      .toMatchObject({
        external: false,
        resolvedFile: "src/helper.sonicpi" });
  });

  test("cue/sync/set/get 行符号名口径，成员名不计基名照计", () => {
    const src = [
      "set :level, 0.8",
      "live_loop :drums do",
      "  cue :tick",
      "  sync :tick",
      "  play get[:level]",
      "  play get(:level)",
      "end",
      "notes = (ring 60, 64)",
      "play notes.tick",
      "widget.render notes",
    ].join("\n");
    const f = parseFileSymbols("src/chan.sonicpi", src);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("tick").map((r) => [r.line, r.call]))
      .toEqual([[3, true], [4, false]]);
    expect(ref("level").map((r) => [r.line, r.call]))
      .toEqual([[5, false], [6, false]]);
    expect(ref("notes").map((r) => r.line))
      .toEqual([9, 10]);
    expect(ref("widget")).toEqual([
      expect.objectContaining({ line: 10, call: false })]);
    for (const n of ["render", "drums", "set",
      "cue", "sync", "get"]) {
      expect(ref(n)).toEqual([]);
    }
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["level", "const"],
        ["drums", "function"],
        ["notes", "const"],
      ]);
  });

  test("拒绝其余扩展名，inspect code 收 .sonicpi", async () => {
    expect(() => parseFileSymbols("a.tifw", "live_loop :drums do\nend"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", "live_loop :drums do\nend"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch476-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.sonicpi"), MAIN);
      writeFileSync(join(dir, "src", "helper.sonicpi"),
        "define :external_fn do |notes|\n  play notes.first\nend\n");
      expect(await inspectCode(dir, "helper")).toContain("helper");
      expect(await inspectCode(dir, "external_fn"))
        .toContain("external_fn");
      expect(await inspectCode(dir, "drums")).toContain("drums");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
