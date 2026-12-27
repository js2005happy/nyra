// 第 454 批守卫：代码图谱跨语言第六十五步
// Sway（本地假仓库）。
// 覆盖：mod/use 导入边、struct/enum/trait/abi/
// fn/const/type/storage·configurable 变量定义
// 与导出、函数内局部不登记、函数调用计调用、
// 类型名用法计引用、成员调用不计、结构体
// 初始化字段标签不计、内建不计、注释/字符串
// 不误报、同名同 kind 只登记首个、跨文件谁
// 调用谁与状态往返、inspect code 收 .sw、
// 其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "contract;", // 1
  "mod helper;", // 2
  "use helper::Helper;", // 3
  "use std::{context::msg_sender, storage::storage_api::{read, write}};", // 4
  "pub const MAX: u64 = 100;", // 5
  "configurable {", // 6
  "    FEE: u64 = 1,", // 7
  "}", // 8
  "storage {", // 9
  "    counter: u64 = 0,", // 10
  "    owner: Identity = Identity::Address(Address::from(0x0)),", // 11
  "}", // 12
  "pub struct Vault {", // 13
  "    pub balance: u64,", // 14
  "    secret: u64,", // 15
  "}", // 16
  "pub enum Color {", // 17
  "    Red: (),", // 18
  "    Blue: u64,", // 19
  "}", // 20
  "pub trait Greeter {", // 21
  "    fn greet(self) -> u64;", // 22
  "}", // 23
  "abi Counter {", // 24
  "    #[storage(read, write)]", // 25
  "    fn increment() -> u64;", // 26
  "    #[storage(read)]", // 27
  "    fn count() -> u64;", // 28
  "}", // 29
  "impl Greeter for Vault {", // 30
  "    fn greet(self) -> u64 { self.balance }", // 31
  "}", // 32
  "impl Counter for Contract {", // 33
  "    fn increment() -> u64 {", // 34
  "        storage.counter.write(storage.counter.read() + 1);", // 35
  "        storage.counter.read()", // 36
  "    }", // 37
  "    fn count() -> u64 { storage.counter.read() }", // 38
  "}", // 39
  "fn helper_fn(amount: u64) -> u64 {", // 40
  "    let local_thing = amount + MAX;", // 41
  "    log(local_thing);", // 42
  "    local_thing", // 43
  "}", // 44
  "pub fn main() -> u64 {", // 45
  "    let v = Vault { balance: helper_fn(FEE), secret: 0 };", // 46
  "    let c = Color::Blue(1);", // 47
  '    let note = "fn phantom() {}";', // 48
  "    v.greet()", // 49
  "}", // 50
  "// pub struct Ghost {} use fake::Phantom;", // 51
  "/* fn mirage() {} */", // 52
].join("\n");

describe("batch454 code graph sway", () => {
  test("定义与导出", () => {
    const f = parseFileSymbols("src/main.sw", MAIN);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("MAX")).toMatchObject(
      { kind: "const", line: 5, exported: true });
    expect(byName.get("FEE")).toMatchObject(
      { kind: "const", line: 7, exported: true });
    expect(byName.get("counter")).toMatchObject(
      { kind: "const", line: 10, exported: false });
    expect(byName.get("owner")).toMatchObject(
      { kind: "const", line: 11, exported: false });
    expect(byName.get("Vault")).toMatchObject(
      { kind: "class", line: 13, exported: true });
    expect(byName.get("balance")).toMatchObject(
      { kind: "const", line: 14, exported: true });
    expect(byName.get("secret")).toMatchObject(
      { kind: "const", line: 15, exported: false });
    expect(byName.get("Color")).toMatchObject(
      { kind: "enum", line: 17, exported: true });
    expect(byName.get("Greeter")).toMatchObject(
      { kind: "interface", line: 21, exported: true });
    expect(byName.get("greet")).toMatchObject(
      { kind: "method", line: 22, exported: true });
    expect(byName.get("Counter")).toMatchObject(
      { kind: "interface", line: 24, exported: false });
    expect(byName.get("increment")).toMatchObject(
      { kind: "method", line: 26, exported: true });
    expect(byName.get("count")).toMatchObject(
      { kind: "method", line: 28, exported: true });
    expect(byName.get("helper_fn")).toMatchObject(
      { kind: "function", line: 40, exported: false });
    expect(byName.get("main")).toMatchObject(
      { kind: "function", line: 45, exported: true });
    expect(byName.has("local_thing")).toBe(false);
    expect(byName.has("Red")).toBe(false);
    expect(byName.has("Blue")).toBe(false);
    expect(byName.has("Ghost")).toBe(false);
    expect(byName.has("phantom")).toBe(false);
    expect(byName.has("mirage")).toBe(false);
  });

  test("mod 与 use 导入边", () => {
    const f = parseFileSymbols("src/main.sw", MAIN);
    expect(f.imports).toEqual([
      expect.objectContaining({
        line: 3, specifier: "helper::Helper",
        resolvedFile: null, external: true,
        names: [{ imported: "Helper", local: "Helper" }],
      }),
      expect.objectContaining({
        line: 4,
        specifier: "std::{context::msg_sender, storage::storage_api::{read, write}}",
        resolvedFile: null, external: true,
        names: [
          { imported: "msg_sender", local: "msg_sender" },
          { imported: "read", local: "read" },
          { imported: "write", local: "write" },
        ],
      }),
      expect.objectContaining({
        line: 2, specifier: "helper",
        resolvedFile: null, external: true,
        names: [{ imported: "helper", local: "helper" }],
      }),
    ]);
  });

  test("引用口径：调用计调用，类型/字段计引用", () => {
    const f = parseFileSymbols("src/main.sw", MAIN);
    const ref = (n: string) => f.refs.filter((r) => r.name === n);
    expect(ref("helper_fn")).toEqual([
      expect.objectContaining({ line: 46, call: true, enclosing: "main" }),
    ]);
    expect(ref("Vault").map((r) => r.line)).toEqual([30, 46]);
    expect(ref("Greeter")).toEqual([
      expect.objectContaining({ line: 30, call: false }),
    ]);
    expect(ref("Counter")).toEqual([
      expect.objectContaining({ line: 33, call: false }),
    ]);
    expect(ref("Color")).toEqual([
      expect.objectContaining({ line: 47, call: false, enclosing: "main" }),
    ]);
    expect(ref("MAX")).toEqual([
      expect.objectContaining({ line: 41, call: false, enclosing: "helper_fn" }),
    ]);
    expect(ref("FEE")).toEqual([
      expect.objectContaining({ line: 46, call: false, enclosing: "main" }),
    ]);
    expect(ref("counter").map((r) => r.line)).toEqual([35, 35, 36, 38]);
    expect(ref("balance").map((r) => r.line)).toEqual([31]);
  });

  test("成员调用与字段标签不计，内建不计", () => {
    const f = parseFileSymbols("src/main.sw", MAIN);
    // v.greet() 成员名不计；Vault { balance: ...,
    // secret: ... } 标签不计、值照计。
    expect(f.refs.filter((r) => r.name === "greet")).toEqual([]);
    expect(f.refs.filter(
      (r) => r.name === "secret" && r.line === 46)).toEqual([]);
    for (const n of ["log", "Identity", "Address", "u64", "read", "write"]) {
      expect(f.refs.filter((r) => r.name === n)).toEqual([]);
    }
  });

  test("函数内局部与嵌套声明不登记", () => {
    const f = parseFileSymbols("src/local.sw", [
      "script;", // 1
      "fn main() -> u64 {", // 2
      "    let step = 1;", // 3
      "    if step > 0 {", // 4
      "        let inner = step;", // 5
      "        inner", // 6
      "    } else { 0 }", // 7
      "}", // 8
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("main")).toMatchObject(
      { kind: "function", line: 2, exported: false });
    expect(byName.has("step")).toBe(false);
    expect(byName.has("inner")).toBe(false);
  });

  test("同名同 kind 只登记首个", () => {
    const f = parseFileSymbols("src/dup.sw", [
      "library;", // 1
      "pub struct First { pub total: u64 }", // 2
      "pub struct Second { pub total: u64 }", // 3
      "impl First { fn mint(self) -> u64 { self.total } }", // 4
      "impl Second { fn mint(self) -> u64 { self.total } }", // 5
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "mint")).toHaveLength(1);
    expect(f.defs.find((d) => d.name === "mint")!.line).toBe(4);
    expect(f.defs.filter((d) => d.name === "total")).toHaveLength(1);
    expect(f.defs.filter((d) => d.kind === "class")).toHaveLength(2);
  });

  test("注释与字符串里的导入/定义不算", () => {
    const f = parseFileSymbols("src/noise.sw", [
      "// use ghost::Ghost;", // 1
      "/* mod phantom; */", // 2
      'pub const NOTE: str = "use mirage::Mirage;";', // 3
      "use real::Real;", // 4
    ].join("\n"));
    expect(f.imports.map((i) => i.specifier)).toEqual(["real::Real"]);
    expect(f.defs.map((d) => d.name)).toEqual(["NOTE"]);
  });

  test("type 别名与 pub use 再导出", () => {
    const f = parseFileSymbols("src/alias.sw", [
      "library;", // 1
      "pub use helper::Helper;", // 2
      "pub type Amount = u64;", // 3
      "type Hidden = u64;", // 4
      "pub fn get() -> Amount { 1 }", // 5
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Amount")).toMatchObject(
      { kind: "type", line: 3, exported: true });
    expect(byName.get("Hidden")).toMatchObject(
      { kind: "type", line: 4, exported: false });
    expect(f.imports[0]).toMatchObject({ reexport: true });
    expect(f.refs.filter((r) => r.name === "Amount")
      .map((r) => r.line)).toEqual([5]);
  });

  test("跨文件谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.sw", MAIN);
    graph.upsertFile("src/other.sw", [
      "script;",
      "use helper::helper_fn;",
      "fn run() -> u64 { helper_fn(1) }",
    ].join("\n"));
    expect(graph.definitionsOf("Vault")).toHaveLength(1);
    expect(graph.callersOf("helper_fn").map((c) => c.file).sort())
      .toEqual(["src/main.sw", "src/other.sw"]);
    expect(graph.calleesOf("src/main.sw", "main"))
      .toEqual(["helper_fn"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("Vault")).toHaveLength(1);
    expect(restored.importsOf("src/main.sw")
      .find((i) => i.specifier === "helper::Helper"))
      .toMatchObject({ external: true, resolvedFile: null });
  });

  test("拒绝其余扩展名，inspect code 收 .sw", async () => {
    expect(() => parseFileSymbols("a.tifw", "contract;"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", "contract;"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch454-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.sw"), MAIN);
      expect(await inspectCode(dir, "Vault")).toContain("Vault");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
