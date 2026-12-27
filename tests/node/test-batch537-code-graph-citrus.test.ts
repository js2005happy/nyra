// 第 537 批守卫：代码图谱跨语言第一百四十七步
// Citrus（.citrus，本地假仓库）。覆盖：
// require 跳过不登记、grammar 名 type（常数
// 链叶名、与基名同名并存）、include 常数链
// external 导入边（叶名、resolvedFile
// null）、root 入口规则名引用、rule 名
// function（连字符名、空规则）、规则体引用
// （选择/序列/重复/前瞻/但谓词/标签后表达
// 式）、字符串/反引号串/正则/字符类/注释/
// 语义块 Ruby 代码/标签名/扩展模块名/super
// 不误报、无定义只登记基名（引用与导入边丢
// 弃）、同名同 kind 只首个、rule 与基名同名
// 只基名、损坏/任意文本/空/CRLF/BOM 容
// 忍、纯数字基名与非 ASCII 名不登记、跨文
// 件定义（gabc [em1] 命中 m1.citrus）与无
// 定义引用不断链、状态往返、inspect code
// 收 .citrus、.step 与通用 .txt 拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：require + grammar + include +
// root + 规则，仿官方文档骨架自拟。
const MAIN = [
  "require 'ghost_stuff'", // 1
  "# a comment ghost_rule", // 2
  "grammar Calc", // 3
  "  include Shared::Helpers", // 4
  "  include PlainModule", // 5
  "  root expr", // 6
  "  rule expr", // 7
  "    term (('+' | '-') term)* <ExprNode>", // 8
  "  end", // 9
  "  rule term", // 10
  "    factor (('*' | '/') factor)* { def value; factor.value; end }", // 11
  "  end", // 12
  "  rule factor", // 13
  "    number | '(' expr ')' | ghost-ref", // 14
  "  end", // 15
  "  rule number", // 16
  "    [0-9]+ ('.' [0-9]+)?", // 17
  "  end", // 18
  "  rule labeled", // 19
  "    first:[a-z] rest:(',' letter:[a-z])* &'end' !'x' ~'y' `AbC` /reGhost/i .", // 20
  "  end", // 21
  "  rule empty", // 22
  "  end", // 23
  "end", // 24
].join("\n");

const SINGLE = [
  "grammar Single",
  "  rule main",
  "    'x'",
  "  end",
  "end",
].join("\n");

describe("batch537 code graph Citrus", () => {
  test("grammar/rule 登记，include 导入边，root 与规则体引用，require 不登记", () => {
    const f = parseFileSymbols("src/calc.citrus", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["calc", "function", 1, true],
        ["Calc", "type", 3, true],
        ["expr", "function", 7, true],
        ["term", "function", 10, true],
        ["factor", "function", 13, true],
        ["number", "function", 16, true],
        ["labeled", "function", 19, true],
        ["empty", "function", 22, true],
      ]);
    // 语义块内 factor、扩展模块
    // ExprNode、标签 first/rest/
    // letter、注释与 require 内
    // 名字不误报；连字符引用名
    // ghost-ref 照计。
    expect(f.refs.map((r) => [r.name, r.line, r.call, r.enclosing]))
      .toEqual([
        ["expr", 6, false, "calc"],
        ["term", 8, false, "calc"],
        ["term", 8, false, "calc"],
        ["factor", 11, false, "calc"],
        ["factor", 11, false, "calc"],
        ["number", 14, false, "calc"],
        ["expr", 14, false, "calc"],
        ["ghost-ref", 14, false, "calc"],
      ]);
    expect(f.imports.map((e) => [
      e.specifier, e.line, e.resolvedFile,
      e.external, e.names,
    ])).toEqual([
      ["Shared::Helpers", 4, null, true,
        [{ imported: "Helpers", local: "Helpers" }]],
      ["PlainModule", 5, null, true,
        [{ imported: "PlainModule", local: "PlainModule" }]],
    ]);
  });

  test("字符串/反引号串/正则/字符类/注释/语义块/扩展模块内标识符不误报，super 不计", () => {
    const f = parseFileSymbols("src/quiet.citrus", [
      "grammar Quiet", // 1
      "  include Base", // 2
      "  rule main", // 3
      "    'ghost word' \"phantom\" `GhOsT` /ghost+/i [a-zGhost] 'x'1*2 sub super <GhostNode> { def m; ghost_call; end }", // 4
      "  end", // 5
      "  rule sub", // 6
      "    'y' # trailing ghost", // 7
      "  end", // 8
      "end", // 9
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind]))
      .toEqual([
        ["quiet", "function"],
        ["Quiet", "type"],
        ["main", "function"],
        ["sub", "function"],
      ]);
    expect(f.refs.map((r) => r.name)).toEqual(["sub"]);
    expect(f.imports.map((e) => e.specifier))
      .toEqual(["Base"]);
  });

  test("无定义只登记基名，同名同 kind 只首个、跨 kind 并存，与基名同名口径", () => {
    const bare = parseFileSymbols("src/bare.citrus", [
      "require 'ghost'",
      "include GhostModule",
      "root ghost_rule",
      "# nothing defined",
    ].join("\n"));
    expect(bare.defs.map((d) => d.name)).toEqual(["bare"]);
    expect(bare.refs).toEqual([]);
    expect(bare.imports).toEqual([]);
    const dup = parseFileSymbols("src/dup.citrus", [
      "grammar Thing", // 1
      "  rule thing", // 2
      "    'a'", // 3
      "  end", // 4
      "  rule thing", // 5
      "    'b'", // 6
      "  end", // 7
      "  rule Thing", // 8
      "    thing", // 9
      "  end", // 10
      "end", // 11
      "grammar Thing", // 12
      "  rule other", // 13
      "    thing", // 14
      "  end", // 15
      "end", // 16
    ].join("\n"));
    expect(dup.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["dup", "function", 1],
        ["Thing", "type", 1],
        ["thing", "function", 2],
        ["Thing", "function", 8],
        ["other", "function", 13],
      ]);
    expect(dup.refs.map((r) => r.name))
      .toEqual(["thing", "thing"]);
    const sameBase = parseFileSymbols("src/Model.citrus", [
      "grammar Model", // 1
      "  rule Model", // 2
      "    'a'", // 3
      "  end", // 4
      "  rule main", // 5
      "    Model", // 6
      "  end", // 7
      "end", // 8
    ].join("\n"));
    // grammar 名与基名同名两条并
    // 存，rule 与基名同名只留基名。
    expect(sameBase.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["Model", "function", 1],
        ["Model", "type", 1],
        ["main", "function", 5],
      ]);
    expect(sameBase.refs.map((r) => r.name)).toEqual(["Model"]);
  });

  test("损坏/任意文本/空/CRLF/BOM 容忍，纯数字基名与非 ASCII 名不登记，大写扩展名与连字符基名照收", () => {
    const garbage = parseFileSymbols("src/broken.citrus",
      "not a citrus file\nhello world");
    expect(garbage.defs.map((d) => d.name)).toEqual(["broken"]);
    expect(garbage.refs).toEqual([]);
    const partial = parseFileSymbols("src/partial.citrus", [
      "grammar Partial",
      "  rule main",
      "    'unclosed",
      "    sub",
      "  end",
      "  rule sub",
      "    'x'",
      "  end",
      "end",
    ].join("\n"));
    expect(partial.defs.map((d) => d.name))
      .toEqual(["partial", "Partial", "main", "sub"]);
    expect(partial.refs.map((r) => r.name)).toEqual(["sub"]);
    const empty = parseFileSymbols("src/empty.citrus", "");
    expect(empty.defs.map((d) => d.name)).toEqual(["empty"]);
    const crlf = parseFileSymbols("src/Crlf.citrus",
      MAIN.replace(/\n/g, "\r\n"));
    expect(crlf.defs.map((d) => [d.name, d.line])).toEqual([
      ["Crlf", 1], ["Calc", 3], ["expr", 7],
      ["term", 10], ["factor", 13], ["number", 16],
      ["labeled", 19], ["empty", 22],
    ]);
    expect(crlf.refs).toHaveLength(8);
    const bom = parseFileSymbols("src/bom.citrus",
      "\uFEFFgrammar Bom\n  rule main\n    sub\n  end\n  rule sub\n    'x'\n  end\nend");
    expect(bom.defs.map((d) => d.name))
      .toEqual(["bom", "Bom", "main", "sub"]);
    expect(bom.refs.map((r) => r.name)).toEqual(["sub"]);
    const numeric = parseFileSymbols("src/123.citrus", MAIN);
    expect(numeric.defs.map((d) => d.name)).not.toContain("123");
    expect(numeric.defs[0]?.name).toBe("Calc");
    expect(numeric.refs[0]?.enclosing).toBeNull();
    const upper = parseFileSymbols("src/Upper.CITRUS", MAIN);
    expect(upper.defs[0]?.name).toBe("Upper");
    const hyphen = parseFileSymbols("src/a-b_c.citrus", MAIN);
    expect(hyphen.defs[0]?.name).toBe("a-b_c");
    const unicode = parseFileSymbols("src/u.citrus", [
      "grammar Modèle",
      "  rule modèle",
      "    main",
      "  end",
      "  rule main",
      "    'x'",
      "  end",
      "end",
    ].join("\n"));
    expect(unicode.defs.map((d) => d.name))
      .toEqual(["u", "main"]);
    expect(unicode.refs.map((r) => r.name)).toEqual(["main"]);
  });

  test("跨文件定义、无定义引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/Main.citrus",
      "grammar Main\n  rule main\n    shared undef_rule\n  end\nend");
    graph.upsertFile("lib/Other.citrus",
      "grammar Other\n  rule shared\n    'x'\n  end\n  rule other\n    shared\n  end\nend");
    graph.upsertFile("lib/m1.citrus",
      "grammar M1\n  rule m1rule\n    'x'\n  end\nend");
    graph.upsertFile("src/chant.gabc",
      "name: Chant;\n%%\nA(g) [em1]");
    expect(graph.definitionsOf("shared")
      .map((d) => d.file)).toEqual(["lib/Other.citrus"]);
    expect([...new Set(graph.referencesOf("shared")
      .map((r) => r.file))]).toEqual([
        "lib/Other.citrus", "src/Main.citrus",
      ]);
    expect(graph.definitionsOf("m1").map((d) => d.file))
      .toEqual(["lib/m1.citrus"]);
    expect([...new Set(graph.referencesOf("m1")
      .map((r) => r.file))]).toEqual(["src/chant.gabc"]);
    expect(graph.definitionsOf("undef_rule")).toHaveLength(0);
    expect([...new Set(graph.referencesOf("undef_rule")
      .map((r) => r.file))]).toEqual(["src/Main.citrus"]);
    expect(graph.importsOf("src/Main.citrus")).toHaveLength(0);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("shared")).toHaveLength(1);
    expect(restored.referencesOf("undef_rule")).toHaveLength(1);
  });

  test(":: 起头常数链与 include 叶名，require 同行跳过，root 引用照计", () => {
    const f = parseFileSymbols("src/wrap.citrus", [
      "require 'ghost/thing' grammar ::Outer::Inner", // 1
      "  include ::A::B::Leaf", // 2
      "  root main", // 3
      "  rule main", // 4
      "    helper", // 5
      "  end", // 6
      "end", // 7
    ].join("\n"));
    expect(f.defs.map((d) => [d.name, d.kind, d.line]))
      .toEqual([
        ["wrap", "function", 1],
        ["Inner", "type", 1],
        ["main", "function", 4],
      ]);
    expect(f.refs.map((r) => r.name))
      .toEqual(["main", "helper"]);
    expect(f.imports.map((e) => [e.specifier, e.names]))
      .toEqual([
        ["::A::B::Leaf",
          [{ imported: "Leaf", local: "Leaf" }]],
      ]);
  });

  test("前瞻/但谓词/重复计数/标签空格形下引用照计，super 不计", () => {
    const f = parseFileSymbols("src/forms.citrus", [
      "grammar Forms", // 1
      "  include Base", // 2
      "  rule main", // 3
      "    &sub !other ~other (sub | other)+ tag : sub 1:sub super ('.' super)?", // 4
      "  end", // 5
      "  rule sub", // 6
      "    'x'2*3", // 7
      "  end", // 8
      "  rule other", // 9
      "    'y'", // 10
      "  end", // 11
      "end", // 12
    ].join("\n"));
    expect(f.defs.map((d) => d.name))
      .toEqual(["forms", "Forms", "main", "sub", "other"]);
    expect(f.refs.map((r) => [r.name, r.line]))
      .toEqual([
        ["sub", 4], ["other", 4], ["other", 4],
        ["sub", 4], ["other", 4], ["sub", 4],
        ["sub", 4],
      ]);
    expect(f.imports.map((e) => e.specifier))
      .toEqual(["Base"]);
  });

  test("拒绝 .tm21 与 .txt，文案含 Citrus，inspect code 收 .citrus", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch537-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "calc.citrus"), MAIN);
      writeFileSync(join(dir, "src", "single.citrus"), SINGLE);
      expect(await inspectCode(dir, "calc")).toContain("calc");
      expect(await inspectCode(dir, "single")).toContain("single");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
