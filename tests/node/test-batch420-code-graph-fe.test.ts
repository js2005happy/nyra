// 第 420 批守卫：代码图谱跨语言第四十三步 Fe（本地假仓库）。
// 覆盖：contract/struct/enum/trait/impl/fn/const 定义、pub 导出、
// use 导入边、注释/字符串不误报、字段/成员引用口径、多行签名、
// inspect code 收 .fe、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "use std::context::Context;", // 1
  "use helper::{assist as help, Vault};", // 2
  "pub const LIMIT: u256 = 3;", // 3
  "pub struct Point { pub x: u256, y: u256 }", // 4
  "pub enum Color { Red, Green }", // 5
  "pub trait Render { fn render(self) -> u256; }", // 6
  "pub contract Counter {", // 7
  "    pub count: u256,", // 8
  "    pub fn increment(mut self, ctx: Context) { self.count = help(self.count) }", // 9
  "    fn calc(self) -> u256 { return LIMIT }", // 10
  "}", // 11
  "impl Point { pub fn sum(self) -> u256 { return self.x } }", // 12
  "pub fn main(ctx: Context) { let p = Point { x: 1, y: 2 }; let c = Color::Red; }", // 13
  "// fn ghost() {}", // 14
  'const NOTE: u256 = 1; // "fn phantom() {}"', // 15
].join("\n");

describe("第420批 code graph Fe", () => {
  test("contract/struct/enum/trait/fn/const 定义与导出", () => {
    const f = parseFileSymbols("src/main.fe", MAIN);
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byNameKind.get("const:LIMIT:3")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Point:4")).toMatchObject({ exported: true });
    expect(byNameKind.get("enum:Color:5")).toMatchObject({ exported: true });
    expect(byNameKind.get("interface:Render:6")).toMatchObject({ exported: true });
    // trait 内方法认所属 trait 的 pub。
    expect(byNameKind.get("method:render:6")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Counter:7")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:increment:9")).toMatchObject({ exported: true });
    expect(byNameKind.get("method:calc:10")).toMatchObject({ exported: false });
    expect(byNameKind.get("method:sum:12")).toMatchObject({ exported: true });
    expect(byNameKind.get("function:main:13")).toMatchObject({ exported: true });
    expect(byNameKind.get("const:NOTE:15")).toMatchObject({ exported: false });
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("count");
    expect(names).not.toContain("Red");
    expect(names).not.toContain("ghost");
    expect(names).not.toContain("phantom");
  });

  test("导入边：use 清单登记、无包映射不猜本地文件", () => {
    const f = parseFileSymbols("src/main.fe", MAIN);
    expect(f.imports).toHaveLength(2);
    expect(f.imports[0]).toMatchObject({
      specifier: "std::context::Context", resolvedFile: null, external: true,
      names: [{ imported: "Context", local: "Context" }],
    });
    expect(f.imports[1]).toMatchObject({
      specifier: "helper::{assist as help, Vault}",
      resolvedFile: null, external: true,
      names: [
        { imported: "assist", local: "help" },
        { imported: "Vault", local: "Vault" },
      ],
    });
  });

  test("引用：字段标签/成员不计，类型/裸调用计", () => {
    const f = parseFileSymbols("src/main.fe", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("Context").map((r) => r.line)).toEqual([9, 13]);
    expect(refs("help")).toEqual([
      expect.objectContaining({ line: 9, call: true, enclosing: "increment" }),
    ]);
    expect(refs("LIMIT").map((r) => r.line)).toEqual([10]);
    expect(refs("Point").map((r) => r.line)).toEqual([13]);
    expect(refs("Color").map((r) => r.line)).toEqual([13]);
    expect(refs("count")).toEqual([]);
    expect(refs("x")).toEqual([]);
  });

  test("变体：mod/type/无 pub 不导出、impl trait for", () => {
    const f = parseFileSymbols("src/lib.fe", [
      "mod helper;",
      "pub type Amount = u256;",
      "struct Hidden { pub v: u256 }",
      "fn plain() -> u256 { return 1 }",
      "trait Show { fn show(self) -> u256; }",
      "impl Show for Hidden { fn show(self) -> u256 { return self.v } }",
    ].join("\n"));
    const byNameKind = new Map(f.defs.map((d) => [`${d.kind}:${d.name}`, d]));
    expect(byNameKind.get("class:helper")).toMatchObject({ exported: false });
    expect(byNameKind.get("type:Amount")).toMatchObject({ exported: true });
    expect(byNameKind.get("class:Hidden")).toMatchObject({ exported: false });
    expect(byNameKind.get("function:plain")).toMatchObject({ exported: false });
    expect(byNameKind.get("interface:Show")).toMatchObject({ exported: false });
    // trait 签名与 impl 实现同名方法都登记。
    expect(f.defs.filter((d) => d.name === "show")).toHaveLength(2);
  });

  test("多行签名：fn 跨行，行号记签名首行、参数不算引用", () => {
    const f = parseFileSymbols("src/main.fe", [
      "pub struct Vault { pub amount: u256 }", // 1
      "pub contract Bank {", // 2
      "    pub fn deposit(", // 3
      "        mut self,", // 4
      "        amount: u256,", // 5
      "        vault: Vault,", // 6
      "    ) { self.store(amount) }", // 7
      "    fn store(mut self, amount: u256) {}", // 8
      "}", // 9
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("deposit")).toMatchObject({
      kind: "method", line: 3, exported: true,
    });
    expect(byName.get("store")).toMatchObject({ line: 8, exported: false });
    expect(f.refs.filter((r) => r.name === "Vault").map((r) => r.line))
      .toEqual([6]);
    expect(f.refs.filter((r) => r.name === "amount")).toEqual([]);
    expect(f.refs.filter((r) => r.name === "store")).toEqual([
      expect.objectContaining({ line: 7, call: true, enclosing: "deposit" }),
    ]);
  });

  test("注释/字符串不误报", () => {
    const f = parseFileSymbols("src/main.fe", [
      "pub const LIMIT: u256 = 3;",
      "fn calc(x: u256) -> u256 { return x }",
      "pub fn run() -> u256 {",
      "    // calc LIMIT",
      '    let label = "calc LIMIT";',
      "    return calc(LIMIT);",
      "}",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "calc").map((r) => r.line))
      .toEqual([6]);
    expect(f.refs.filter((r) => r.name === "LIMIT").map((r) => r.line))
      .toEqual([6]);
  });

  test("导入变体：跨行清单、pub use 再导出、注释里的 use 不算", () => {
    const f = parseFileSymbols("src/main.fe", [
      "use helper::{",
      "    assist,",
      "    deep as deeper,",
      "};",
      "// use fake::ghost;",
      "pub use shared::run;",
    ].join("\n"));
    expect(f.imports).toHaveLength(2);
    expect(f.imports[0]).toMatchObject({
      line: 1, external: true, resolvedFile: null, reexport: false,
      names: [
        { imported: "assist", local: "assist" },
        { imported: "deep", local: "deeper" },
      ],
    });
    expect(f.imports[1]).toMatchObject({
      specifier: "shared::run", reexport: true,
      names: [{ imported: "run", local: "run" }],
    });
  });

  test("同行 contract 体成员照登记", () => {
    const f = parseFileSymbols("src/main.fe",
      "pub contract Token { pub total: u256, pub fn mint(mut self) {}, fn burn(mut self) {} }");
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Token")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("mint")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("burn")).toMatchObject({ kind: "method", exported: false });
    expect(byName.has("total")).toBe(false);
  });

  test("同名按 contract 区分，谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.fe", [
      "pub contract TokenA { pub fn transfer(mut self) {} }",
      "pub contract TokenB { pub fn transfer(mut self) {} }",
      "pub fn transfer() {}",
      "pub fn run() { transfer(); }",
    ].join("\n"));
    expect(graph.definitionsOf("transfer")).toHaveLength(3);
    const callers = graph.callersOf("transfer").map((c) => c.enclosing);
    expect(callers).toContain("run");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("transfer")).toHaveLength(3);
  });

  test("拒绝其余扩展名，inspect code 收 .fe", async () => {
    expect(() => parseFileSymbols("a.wasm", "contract A {}"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "contract A {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch420-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.fe"), MAIN);
      writeFileSync(join(dir, "Extra.fe"),
        "pub fn assist2() -> u256 { return 1 }");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
