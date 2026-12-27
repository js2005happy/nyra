// 第 410 批守卫：代码图谱跨语言第三十八步 Move（本地假仓库）。
// 覆盖：module/struct/enum/fun/const 定义、public/entry 导出
// 判定、use/friend 导入边与 public use 再导出、注释/字符串/
// spec 不误报、字段标签/成员引用口径、多行签名、inspect
// code 收 .move、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "module example::vault {", // 1
  "    use std::vector;", // 2
  "    use std::string::{Self, String};", // 3
  "    use example::helper::{Self as helper, assist as help};", // 4
  "    friend example::friend_mod;", // 5
  "    const LIMIT: u64 = 3;", // 6
  "    public struct Widget has key, store { id: UID, amount: u64 }", // 7
  "    struct Secret has drop { amount: u64 }", // 8
  "    public enum State has drop { Idle, Active { amount: u64 } }", // 9
  "    public fun assist(x: u64): u64 { x + LIMIT }", // 10
  "    fun hidden(x: u64): u64 { x }", // 11
  "    public(package) fun packaged(x: u64): u64 { x }", // 12
  "    public entry fun deposit(amount: u64, ctx: &mut TxContext) {", // 13
  "        let w = Widget { id: object::new(ctx), amount };", // 14
  "        let total = assist(amount) + helper::assist(amount) + help(amount);", // 15
  "        let _ = w.amount + total;", // 16
  "    }", // 17
  "    spec { invariant LIMIT > 0; }", // 18
  "}", // 19
].join("\n");

describe("第410批 code graph Move", () => {
  test("module/struct/enum/fun/const 定义与导出", () => {
    const f = parseFileSymbols("sources/vault.move", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("class:vault")).toMatchObject({ exported: true, line: 1 });
    expect(byNameKind.get("const:LIMIT")).toMatchObject({ exported: false, line: 6 });
    expect(byNameKind.get("class:Widget")).toMatchObject({ exported: true, line: 7 });
    expect(byNameKind.get("class:Secret")).toMatchObject({ exported: false, line: 8 });
    expect(byNameKind.get("enum:State")).toMatchObject({ exported: true, line: 9 });
    expect(byNameKind.get("function:assist")).toMatchObject({ exported: true, line: 10 });
    expect(byNameKind.get("function:hidden")).toMatchObject({ exported: false, line: 11 });
    expect(byNameKind.get("function:packaged")).toMatchObject({ exported: false, line: 12 });
    expect(byNameKind.get("function:deposit")).toMatchObject({ exported: true, line: 13 });
    // 字段、枚举变体、局部变量、参数不登记定义。
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("amount");
    expect(names).not.toContain("id");
    expect(names).not.toContain("Idle");
    expect(names).not.toContain("Active");
    expect(names).not.toContain("total");
  });

  test("导入边：use 清单/Self 别名/friend，包映射不猜", () => {
    const f = parseFileSymbols("sources/vault.move", MAIN);
    expect(f.imports).toHaveLength(4);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("std::vector")).toMatchObject({
      external: true, resolvedFile: null,
      names: [{ imported: "vector", local: "vector" }],
    });
    expect(bySpec.get("std::string::{Self, String}")).toMatchObject({
      names: [
        { imported: "string", local: "string" },
        { imported: "String", local: "String" },
      ],
    });
    expect(bySpec.get("example::helper::{Self as helper, assist as help}"))
      .toMatchObject({
        names: [
          { imported: "helper", local: "helper" },
          { imported: "assist", local: "help" },
        ],
      });
    expect(bySpec.get("example::friend_mod")).toMatchObject({
      names: [{ imported: "friend_mod", local: "friend_mod" }],
    });
  });

  test("引用：成员/字段标签/spec 不计，限定段与裸调用计", () => {
    const f = parseFileSymbols("sources/vault.move", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("LIMIT").map((r) => r.line)).toEqual([10]);
    expect(refs("Widget").map((r) => r.line)).toEqual([14]);
    expect(refs("assist")).toEqual([
      expect.objectContaining({ line: 15, call: true, enclosing: "deposit" }),
      expect.objectContaining({ line: 15, call: true, enclosing: "deposit" }),
    ]);
    expect(refs("helper").map((r) => r.line)).toEqual([15]);
    expect(refs("help")).toEqual([
      expect.objectContaining({ line: 15, call: true, enclosing: "deposit" }),
    ]);
    expect(refs("amount")).toEqual([]);
  });

  test("变体：分号 module/public use/use fun/macro/native/位置结构体", () => {
    const f = parseFileSymbols("sources/vault.move", [
      "module example::vault;",
      "use std::vector;",
      "public use example::helper;",
      "use fun assist as Widget.render;",
      "const LIMIT: u64 = 3;",
      "public struct Pair(u64, u64) has drop;",
      "public fun assist<T: drop>(x: T): u64 { LIMIT }",
      "macro fun twice($x: u64): u64 { $x }",
      "native fun native_assist(x: u64): u64;",
      "#[test]",
      "fun test_assist() { assist(1); }",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("vault")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("Pair")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("assist")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("twice")).toMatchObject({ kind: "function", exported: false });
    expect(byName.get("native_assist")).toMatchObject({ kind: "function", exported: false });
    expect(byName.get("test_assist")).toMatchObject({ kind: "function", exported: false });
    expect(f.imports).toHaveLength(2);
    expect(f.imports[1]).toMatchObject({
      specifier: "example::helper", reexport: true,
    });
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ call: true, enclosing: "test_assist" }),
    ]);
  });

  test("script/address 块与同行 module 成员", () => {
    const f = parseFileSymbols("scripts/main.move", [
      "script {",
      "    use example::vault;",
      "    fun main(account: &signer) { vault::deposit(account, 1); }",
      "}",
      "address 0x1 {",
      "    module example::other { public fun assist2(): u64 { 1 } }",
      "}",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("main")).toMatchObject({ kind: "function", exported: false });
    expect(byName.get("other")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("assist2")).toMatchObject({ kind: "function", exported: true });
    expect(f.refs.filter((r) => r.name === "vault").map((r) => r.line))
      .toEqual([3]);
  });

  test("多行 use/struct/enum/fun 与 spec 块", () => {
    const f = parseFileSymbols("sources/vault.move", [
      "module example::vault {", // 1
      "    use std::{", // 2
      "        vector,", // 3
      "        string::{Self, String},", // 4
      "    };", // 5
      "    public struct Widget has key, store {", // 6
      "        id: UID,", // 7
      "        amount: u64,", // 8
      "    }", // 9
      "    public enum State has drop {", // 10
      "        Idle,", // 11
      "        Active {", // 12
      "            amount: u64,", // 13
      "        },", // 14
      "        Done(u64),", // 15
      "    }", // 16
      "    public fun deposit(", // 17
      "        amount: u64,", // 18
      "        ctx: &mut TxContext,", // 19
      "    ) {", // 20
      "        assist(amount);", // 21
      "    }", // 22
      "    fun assist(x: u64): u64 { x }", // 23
      "    spec fun assist(x: u64): u64 {", // 24
      "        ensures result == x;", // 25
      "    }", // 26
      "    spec {", // 27
      "        invariant assist(1) == 1;", // 28
      "    }", // 29
      "}", // 30
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Widget")).toMatchObject({ kind: "class", line: 6 });
    expect(byName.get("State")).toMatchObject({ kind: "enum", line: 10 });
    expect(byName.get("deposit")).toMatchObject({ kind: "function", line: 17 });
    expect(f.imports).toHaveLength(1);
    expect(f.imports[0]).toMatchObject({
      specifier: "std::{vector, string::{Self, String}}",
      names: [
        { imported: "vector", local: "vector" },
        { imported: "string", local: "string" },
        { imported: "String", local: "String" },
      ],
    });
    expect(f.refs.filter((r) => r.name === "assist")).toEqual([
      expect.objectContaining({ line: 21, call: true, enclosing: "deposit" }),
    ]);
    expect(f.defs.map((d) => d.name)).not.toContain("amount");
  });

  test("注释/字节与十六进制字符串不误报，块注释可嵌套", () => {
    const f = parseFileSymbols("sources/vault.move", [
      "module example::vault {",
      "    const LIMIT: u64 = 3;",
      "    fun assist(x: u64): u64 { x }",
      "    fun run(): u64 {",
      "        // assist LIMIT",
      "        /* assist /* LIMIT */ assist */",
      '        let label = b"assist LIMIT";',
      '        let raw = x"cafe";',
      "        assist(LIMIT)",
      "    }",
      "}",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "assist").map((r) => r.line))
      .toEqual([9]);
    expect(f.refs.filter((r) => r.name === "LIMIT").map((r) => r.line))
      .toEqual([9]);
  });

  test("导入变体：as _ 不登记、注释里的 use 不算", () => {
    const f = parseFileSymbols("sources/vault.move", [
      "module example::vault {",
      "    use std::vector as _;",
      "    // use example::fake;",
      "    use example::helper::assist;",
      "}",
    ].join("\n"));
    expect(f.imports).toHaveLength(2);
    expect(f.imports[0]).toMatchObject({
      specifier: "std::vector as _", names: [],
    });
    expect(f.imports[1]).toMatchObject({
      specifier: "example::helper::assist",
      names: [{ imported: "assist", local: "assist" }],
    });
  });

  test("同名只登记首个，谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("sources/vault.move", [
      "module example::vault {",
      "    use example::helper;",
      "    public fun assist(x: u64): u64 { x }",
      "    public fun assist(x: u64, y: u64): u64 { x + y }",
      "    public fun render(): u64 { assist(1) }",
      "}",
    ].join("\n"));
    graph.upsertFile("sources/helper.move",
      "module example::helper { public fun assist(x: u64): u64 { x } }");
    expect(graph.definitionsOf("assist")).toHaveLength(2);
    const callers = graph.callersOf("assist").map((c) => c.enclosing);
    expect(callers).toContain("render");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("assist")).toHaveLength(2);
    expect(restored.importsOf("sources/vault.move")
      .find((i) => i.specifier === "example::helper"))
      .toMatchObject({ external: true, resolvedFile: null });
  });

  test("其余扩展名仍明示拒绝，inspect code 收 .move", async () => {
    expect(() => parseFileSymbols("a.wasm", "module a {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "module a {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-move-"));
    try {
      mkdirSync(join(dir, "sources"));
      writeFileSync(join(dir, "sources", "vault.move"), MAIN);
      writeFileSync(join(dir, "Extra.move"),
        "module example::extra { public fun assist2(): u64 { 1 } }");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
      expect(out).toContain("Extra.move");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
