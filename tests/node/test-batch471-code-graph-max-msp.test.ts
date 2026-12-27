// 第 471 批守卫：代码图谱跨语言第八十二步
// Max/MSP（本地假仓库）。
// 覆盖：文件基名抽象名、子补丁 p name 定义
// 与顶层/嵌套导出口径、接收端 r/receive~/
// catch~/delwrite~ 与 buffer~/table/coll/
// dict/v/value const 导出、发送端 s/send~/
// throw~ 与 buffer/延迟读取端计引用、抽象
// 对象名导入边（同目录/相对解析、补
// .maxpat、路径末段计调用）、poly~/pfft~
// 与 bpatcher name 导入、绝对/~/ 不猜、
// #/$/--- 参数名不登记、comment/message/
// UI 对象与内建/运算符不误报、损坏 JSON
// 容忍、重复抽象每处一条导入边、跨文件谁
// 调用谁与状态往返、inspect code 收
// .maxpat、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const box = (id: string, maxclass: string, text?: string,
  extra: Record<string, unknown> = {}) =>
  ({ box: { id, maxclass, ...(text ? { text } : {}), ...extra } });
const patch = (boxes: unknown[]) =>
  JSON.stringify({ patcher: { boxes, lines: [] } }, null, 2);
// 行号断言按源码里 box id 的真实行核对。
const lineOfId = (source: string, id: string) =>
  source.split("\n").findIndex((l) => l.includes(`"id": "${id}"`)) + 1;

const MAIN = patch([
  box("obj-1", "newobj", "acme-voice 440"),
  box("obj-2", "newobj", "dir/acme-filter~"),
  box("obj-3", "newobj", "cycle~ 440"),
  box("obj-4", "newobj", "r acmeBus"),
  box("obj-5", "newobj", "s acmeBus"),
  box("obj-6", "newobj", "buffer~ acmeBuf"),
  box("obj-7", "newobj", "groove~ acmeBuf"),
  box("obj-8", "comment", "acme-voice acmeBus"),
  box("obj-9", "message", "acme-voice 1"),
  box("obj-10", "newobj", "p acmeSub", { patcher: { boxes: [
    box("obj-11", "newobj", "inlet"),
    box("obj-12", "newobj", "r acmeBus"),
    box("obj-13", "newobj", "p acmeInner", { patcher: { boxes: [
      box("obj-14", "newobj", "inlet"),
    ] } }),
  ] } }),
  box("obj-15", "newobj", "dac~"),
]);

describe("batch471 code graph max/msp", () => {
  test("基名/子补丁/接收端/buffer 定义与导出", () => {
    const f = parseFileSymbols("src/main.maxpat", MAIN);
    const byName = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    // 文件基名是抽象名，function 导出、行 1。
    expect(byName.get("function:main")).toMatchObject(
      { line: 1, exported: true });
    // 接收端与 buffer 定义 const 导出。
    expect(byName.get("const:acmeBus")).toMatchObject(
      { line: lineOfId(MAIN, "obj-4"), exported: true });
    expect(byName.get("const:acmeBuf")).toMatchObject(
      { line: lineOfId(MAIN, "obj-6"), exported: true });
    expect(f.defs.filter((d) => d.name === "acmeBus"))
      .toHaveLength(1);
    // 顶层子补丁导出、嵌套子补丁不导出。
    expect(byName.get("function:acmeSub")).toMatchObject(
      { line: lineOfId(MAIN, "obj-10"), exported: true });
    expect(byName.get("function:acmeInner")).toMatchObject(
      { line: lineOfId(MAIN, "obj-13"), exported: false });
    for (const n of ["cycle~", "dac~", "inlet"]) {
      expect(f.defs.some((d) => d.name === n)).toBe(false);
    }
  });

  test("抽象/poly~/pfft~/bpatcher 导入边与相对/绝对解析", () => {
    const f = parseFileSymbols("src/main.maxpat", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: lineOfId(MAIN, "obj-1"), specifier: "acme-voice",
        resolvedFile: "src/acme-voice.maxpat", external: false,
        names: [{ imported: "acme-voice", local: "acme-voice" }],
      }),
      expect.objectContaining({
        line: lineOfId(MAIN, "obj-2"), specifier: "dir/acme-filter~",
        resolvedFile: "src/dir/acme-filter~.maxpat", external: false,
        names: [{ imported: "acme-filter~", local: "acme-filter~" }],
      }),
    ]);
    const edge = patch([
      box("obj-1", "newobj", "../shared/acme-voice.maxpat"),
      box("obj-2", "newobj", "./acme-local"),
      box("obj-3", "newobj", "/abs/ghost"),
      box("obj-4", "newobj", "~/ghost"),
      box("obj-5", "newobj", "poly~ acme-voice 4"),
      box("obj-6", "newobj", "pfft~ acme-fft 1024 4"),
      box("obj-7", "bpatcher", undefined,
        { name: "acme-panel.maxpat" }),
      box("obj-8", "newobj", "#1-voice"),
      box("obj-9", "newobj", "$1-voice"),
    ]);
    const g = parseFileSymbols("src/edge.maxpat", edge);
    expect(g.imports).toEqual([
      expect.objectContaining({
        specifier: "../shared/acme-voice.maxpat",
        resolvedFile: "shared/acme-voice.maxpat", external: false,
        names: [{ imported: "acme-voice", local: "acme-voice" }],
      }),
      expect.objectContaining({
        specifier: "./acme-local",
        resolvedFile: "src/acme-local.maxpat", external: false,
      }),
      expect.objectContaining({
        specifier: "/abs/ghost",
        resolvedFile: null, external: true,
      }),
      expect.objectContaining({
        specifier: "~/ghost",
        resolvedFile: null, external: true,
      }),
      expect.objectContaining({
        specifier: "acme-voice",
        resolvedFile: "src/acme-voice.maxpat", external: false,
      }),
      expect.objectContaining({
        specifier: "acme-fft",
        resolvedFile: "src/acme-fft.maxpat", external: false,
      }),
      // bpatcher 是实例化：name 文件名导入、
      // 去后缀末段计 call 引用。
      expect.objectContaining({
        specifier: "acme-panel.maxpat",
        resolvedFile: "src/acme-panel.maxpat", external: false,
        names: [{ imported: "acme-panel", local: "acme-panel" }],
      }),
      // #/$ 参数对象名不登记导入边。
    ]);
    expect(g.refs.filter((r) => r.name === "acme-panel"))
      .toEqual([expect.objectContaining({
        line: lineOfId(edge, "obj-7"), call: true })]);
    expect(g.refs.filter((r) => r.name === "acme-fft"))
      .toEqual([expect.objectContaining({
        line: lineOfId(edge, "obj-6"), call: true })]);
  });

  test("引用口径：抽象计调用，总线/buffer 计引用，comment/message 不误报", () => {
    const f = parseFileSymbols("src/main.maxpat", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("acme-voice")).toEqual([
      expect.objectContaining(
        { line: lineOfId(MAIN, "obj-1"), call: true }),
    ]);
    expect(ref("acme-filter~")).toEqual([
      expect.objectContaining(
        { line: lineOfId(MAIN, "obj-2"), call: true }),
    ]);
    // 发送端计引用；子补丁内重复接收端是定义
    // 行不计；comment/message 里的名字不计。
    expect(ref("acmeBus")).toEqual([
      expect.objectContaining(
        { line: lineOfId(MAIN, "obj-5"), call: false }),
    ]);
    expect(ref("acmeBuf")).toEqual([
      expect.objectContaining(
        { line: lineOfId(MAIN, "obj-7"), call: false }),
    ]);
    for (const n of ["cycle~", "dac~", "acmeSub", "acmeInner"]) {
      expect(ref(n)).toEqual([]);
    }
  });

  test("receive~/catch~/delwrite~/table/coll/dict/v/value 定义与发送/读取引用", () => {
    const src = patch([
      box("obj-1", "newobj", "receive~ acmeSig"),
      box("obj-2", "newobj", "send~ acmeSig"),
      box("obj-3", "newobj", "catch~ acmeThrow"),
      box("obj-4", "newobj", "throw~ acmeThrow"),
      box("obj-5", "newobj", "delwrite~ acmeDelay 1000"),
      box("obj-6", "newobj", "vd~ acmeDelay"),
      box("obj-7", "newobj", "table acmeTable"),
      box("obj-8", "newobj", "peek~ acmeTable"),
      box("obj-9", "newobj", "coll acmeColl"),
      box("obj-10", "newobj", "dict acmeDict"),
      box("obj-11", "newobj", "v acmeValue"),
      box("obj-12", "newobj", "value acmeShared"),
      box("obj-13", "newobj", "send acmeRemote"),
      box("obj-14", "newobj", "delread~ acmeDelay"),
    ]);
    const f = parseFileSymbols("src/bus.maxpat", src);
    const byName = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    for (const [name, id] of [
      ["acmeSig", "obj-1"], ["acmeThrow", "obj-3"],
      ["acmeDelay", "obj-5"], ["acmeTable", "obj-7"],
      ["acmeColl", "obj-9"], ["acmeDict", "obj-10"],
      ["acmeValue", "obj-11"], ["acmeShared", "obj-12"],
    ] as const) {
      expect(byName.get(`const:${name}`)).toMatchObject(
        { line: lineOfId(src, id), exported: true });
    }
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("acmeSig").map((r) => r.line))
      .toEqual([lineOfId(src, "obj-2")]);
    expect(ref("acmeThrow").map((r) => r.line))
      .toEqual([lineOfId(src, "obj-4")]);
    expect(ref("acmeDelay").map((r) => r.line))
      .toEqual([lineOfId(src, "obj-6"), lineOfId(src, "obj-14")]);
    expect(ref("acmeTable").map((r) => r.line))
      .toEqual([lineOfId(src, "obj-8")]);
    // 本文件无接收端的发送名也计引用（跨文件
    // 总线靠收集名纳入 watched）。
    expect(ref("acmeRemote")).toEqual([
      expect.objectContaining(
        { line: lineOfId(src, "obj-13"), call: false }),
    ]);
  });

  test("同名只登记首个，#/$/--- 参数名不登记，重复抽象每处一条边", () => {
    const src = patch([
      box("obj-1", "newobj", "r dupBus"),
      box("obj-2", "newobj", "r dupBus"),
      box("obj-3", "newobj", "buffer~ dupBuf"),
      box("obj-4", "newobj", "buffer~ dupBuf"),
      box("obj-5", "newobj", "r #1-bus"),
      box("obj-6", "newobj", "s #1-bus"),
      box("obj-7", "newobj", "r ---localBus"),
      box("obj-8", "newobj", "s ---localBus"),
      box("obj-9", "newobj", "buffer~ $1-buf"),
      box("obj-10", "newobj", "dup-abs"),
      box("obj-11", "newobj", "dup-abs 220"),
    ]);
    const f = parseFileSymbols("src/dup.maxpat", src);
    expect(f.defs.filter((d) => d.name === "dupBus"))
      .toHaveLength(1);
    expect(f.defs.filter((d) => d.name === "dupBuf"))
      .toHaveLength(1);
    for (const n of ["localBus", "bus", "buf"]) {
      expect(f.defs.some((d) => d.name === n)).toBe(false);
      expect(f.refs.some((r) => r.name === n)).toBe(false);
    }
    // 重复抽象每处一条导入边、每处计调用
    // （仿 Pure Data 口径）。
    expect(f.imports.map((i) => i.specifier))
      .toEqual(["dup-abs", "dup-abs"]);
    expect(f.refs.filter((r) => r.name === "dup-abs"))
      .toHaveLength(2);
  });

  test("UI 对象与内建/运算符不误报，裸 patcher 容忍", () => {
    const src = patch([
      box("obj-1", "comment", "acme-voice is not a call"),
      box("obj-2", "message", "acme-voice 1"),
      box("obj-3", "slider", "acme-voice"),
      box("obj-4", "toggle"),
      box("obj-5", "newobj", "metro 500"),
      box("obj-6", "newobj", "+ 1"),
      box("obj-7", "newobj", "*~ 0.5"),
      box("obj-8", "newobj", "440"),
      box("obj-9", "newobj", "jit.matrix acmeMat"),
      box("obj-10", "newobj", "gen~ acmeGen"),
      box("obj-11", "newobj", "loadbang"),
      box("obj-12", "newobj", "acme-voice"),
    ]);
    const f = parseFileSymbols("src/noise.maxpat", src);
    expect(f.refs.filter((r) => r.name === "acme-voice"))
      .toEqual([expect.objectContaining(
        { line: lineOfId(src, "obj-12"), call: true })]);
    expect(f.imports.map((i) => i.specifier))
      .toEqual(["acme-voice"]);
    // 裸 patcher 对象（顶层含 boxes）同样解析。
    const bare = JSON.stringify({ boxes: [
      box("obj-1", "newobj", "r bareBus"),
    ] }, null, 2);
    const g = parseFileSymbols("src/bare.maxpat", bare);
    expect(g.defs.some((d) => d.name === "bareBus")).toBe(true);
    expect(g.defs.some((d) => d.name === "bare")).toBe(true);
  });

  test("损坏 JSON 与结构不符容忍，只登记基名", () => {
    for (const src of ["{not json", "{}", "[]", "\"text\"",
      "{\"patcher\":{\"boxes\":\"nope\"}}"]) {
      const f = parseFileSymbols("src/broken.maxpat", src);
      expect(f.defs).toEqual([expect.objectContaining(
        { name: "broken", kind: "function", line: 1,
          exported: true })]);
      expect(f.imports).toEqual([]);
      expect(f.refs).toEqual([]);
    }
  });

  test("跨文件调用/定义与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.maxpat", MAIN);
    graph.upsertFile("src/acme-voice.maxpat", patch([
      box("obj-1", "newobj", "inlet~"),
      box("obj-2", "newobj", "s acmeBus"),
      box("obj-3", "newobj", "outlet~"),
    ]));
    graph.upsertFile("src/other.maxpat", patch([
      box("obj-1", "newobj", "acme-voice 220"),
      box("obj-2", "newobj", "s acmeBus"),
    ]));
    expect(graph.definitionsOf("acme-voice")).toHaveLength(1);
    expect(graph.definitionsOf("acmeSub")).toHaveLength(1);
    expect(graph.definitionsOf("acmeBus")).toHaveLength(1);
    expect([...new Set(graph.callersOf("acme-voice")
      .map((c) => c.file))].sort())
      .toEqual(["src/main.maxpat", "src/other.maxpat"]);
    expect(graph.importsOf("src/other.maxpat"))
      .toEqual([expect.objectContaining({
        specifier: "acme-voice",
        resolvedFile: "src/acme-voice.maxpat", external: false,
      })]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("acme-voice")).toHaveLength(1);
    expect(restored.importsOf("src/main.maxpat")
      .find((i) => i.specifier === "acme-voice"))
      .toMatchObject({
        external: false, resolvedFile: "src/acme-voice.maxpat",
      });
  });

  test("拒绝其余扩展名，inspect code 收 .maxpat", async () => {
    expect(() => parseFileSymbols("a.tifw", "{}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", "{}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch471-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.maxpat"), MAIN);
      writeFileSync(join(dir, "src", "acme-voice.maxpat"), patch([
        box("obj-1", "newobj", "inlet~"),
      ]));
      expect(await inspectCode(dir, "acme-voice"))
        .toContain("acme-voice");
      expect(await inspectCode(dir, "acmeSub"))
        .toContain("acmeSub");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
