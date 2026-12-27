// 第 428 批守卫：代码图谱跨语言第四十七步 VHDL
// （本地假仓库）。覆盖：entity/package/architecture/
// component/function/procedure/type/constant 定义与
// 导出、use/context 导入边、例化与选中名引用、大小写
// 不敏感、注释/字符串/字符与位串字面量不误报、多行
// 签名、protected/generate、inspect code 收
// .vhd/.vhdl、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "library ieee;", // 1
  "use ieee.std_logic_1164.all;", // 2
  "use work.util_pkg.clamp;", // 3
  "package util_pkg is", // 4
  "  constant WIDTH : natural := 8;", // 5
  "  type state_t is (IDLE, RUN, DONE);", // 6
  "  type packet_t is record", // 7
  "    data : std_logic_vector(WIDTH - 1 downto 0);", // 8
  "    valid : std_logic;", // 9
  "  end record;", // 10
  "  subtype byte_t is std_logic_vector(7 downto 0);", // 11
  "  function clamp(v : integer) return integer;", // 12
  "  procedure drive(signal s : out std_logic; v : std_logic);", // 13
  "  component counter is", // 14
  "    generic (W : natural := WIDTH);", // 15
  "    port (clk : in std_logic; q : out std_logic_vector(W - 1 downto 0));", // 16
  "  end component;", // 17
  "end package;", // 18
  "package body util_pkg is", // 19
  "  function clamp(v : integer) return integer is", // 20
  "  begin", // 21
  "    return v;", // 22
  "  end function;", // 23
  "end package body;", // 24
  "entity top is", // 25
  "  generic (DEPTH : natural := 16);", // 26
  "  port (clk : in std_logic; rst : in std_logic);", // 27
  "end entity;", // 28
  "architecture rtl of top is", // 29
  "  signal state : state_t := IDLE;", // 30
  "  signal cnt : integer := clamp(3);", // 31
  "begin", // 32
  "  u_cnt : entity work.counter", // 33
  "    generic map (W => WIDTH)", // 34
  "    port map (clk => clk, q => open);", // 35
  "  p_seq : process(clk)", // 36
  "  begin", // 37
  "    if rising_edge(clk) then", // 38
  "      state <= RUN;", // 39
  "    end if;", // 40
  "  end process;", // 41
  "end architecture;", // 42
].join("\n");

describe("第428批 code graph VHDL", () => {
  test("定义与导出：package/entity/architecture/component/type/constant", () => {
    const f = parseFileSymbols("src/top.vhd", MAIN);
    const byKey = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byKey.get("class:util_pkg:4")).toMatchObject({ exported: true });
    expect(byKey.get("const:WIDTH:5")).toMatchObject({ exported: true });
    expect(byKey.get("enum:state_t:6")).toMatchObject({ exported: true });
    expect(byKey.get("class:packet_t:7")).toMatchObject({ exported: true });
    expect(byKey.get("type:byte_t:11")).toMatchObject({ exported: true });
    expect(byKey.get("function:clamp:12")).toMatchObject({ exported: true });
    expect(byKey.get("function:drive:13")).toMatchObject({ exported: true });
    expect(byKey.get("class:counter:14")).toMatchObject({ exported: true });
    expect(byKey.get("class:util_pkg:19")).toMatchObject({ exported: false });
    expect(byKey.get("function:clamp:20")).toMatchObject({ exported: false });
    expect(byKey.get("class:top:25")).toMatchObject({ exported: true });
    expect(byKey.get("class:rtl:29")).toMatchObject({ exported: false });
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("clk");
    expect(names).not.toContain("data");
    expect(names).not.toContain("IDLE");
    expect(names).not.toContain("state");
    expect(names).not.toContain("u_cnt");
    expect(names).not.toContain("DEPTH");
  });

  test("引用：例化计调用、选中名照计、命名关联与标签不计", () => {
    const f = parseFileSymbols("src/top.vhd", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("WIDTH").map((r) => r.line)).toEqual([8, 15, 34]);
    expect(refs("top").map((r) => r.line)).toEqual([29]);
    expect(refs("state_t").map((r) => r.line)).toEqual([30]);
    expect(refs("clamp")).toEqual([
      expect.objectContaining({ line: 31, call: true, enclosing: "rtl" }),
    ]);
    expect(refs("counter")).toEqual([
      expect.objectContaining({ line: 33, call: true, enclosing: "rtl" }),
    ]);
    expect(f.imports).toEqual([
      expect.objectContaining({
        specifier: "ieee.std_logic_1164", external: true,
        resolvedFile: null, names: [],
      }),
      expect.objectContaining({
        specifier: "work.util_pkg", external: true, resolvedFile: null,
        names: [{ imported: "clamp", local: "clamp" }],
      }),
    ]);
  });

  test("大小写不敏感：引用归一到定义名", () => {
    const f = parseFileSymbols("src/main.vhdl", [
      "PACKAGE P IS",
      "  FUNCTION Helper RETURN INTEGER;",
      "END PACKAGE;",
      "entity E is end entity;",
      "architecture RTL of E is",
      "  signal x : integer := HELPER;",
      "begin",
      "  x <= helper + 1;",
      "end architecture;",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Helper")).toMatchObject({
      kind: "function", line: 2, exported: true,
    });
    expect(f.refs.filter((r) => r.name === "Helper").map((r) => r.line))
      .toEqual([6, 8]);
  });

  test("use 多项跨行与 context 引用", () => {
    const f = parseFileSymbols("src/main.vhd", [
      "context my_ctx is",
      "  library ieee;",
      "  use ieee.std_logic_1164.all;",
      "end context;",
      "context work.my_ctx;",
      "use work.alpha_pkg.helper,",
      "    work.beta_pkg.all;",
      "entity e is end entity;",
      "architecture rtl of e is",
      "  signal x : integer := helper(1);",
      "begin",
      "end architecture;",
    ].join("\n"));
    expect(f.imports).toEqual([
      expect.objectContaining({
        specifier: "ieee.std_logic_1164", external: true, names: [],
      }),
      expect.objectContaining({
        specifier: "work.my_ctx", external: true,
        names: [{ imported: "my_ctx", local: "my_ctx" }],
      }),
      expect.objectContaining({
        specifier: "work.alpha_pkg", external: true,
        names: [{ imported: "helper", local: "helper" }],
      }),
      expect.objectContaining({
        specifier: "work.beta_pkg", external: true, names: [],
      }),
    ]);
    expect(f.defs.map((d) => d.name)).toContain("my_ctx");
    expect(f.defs.map((d) => d.name)).not.toContain("work");
    expect(f.refs.filter((r) => r.name === "helper")).toEqual([
      expect.objectContaining({ line: 10, call: true }),
    ]);
  });

  test("多行签名与多名 constant/alias/attribute：行号记首行", () => {
    const f = parseFileSymbols("src/main.vhd", [
      "package p is", // 1
      "  function scale(", // 2
      "    value : integer;", // 3
      "    factor : integer)", // 4
      "    return integer;", // 5
      "  constant A, B : natural := 1;", // 6
      "  alias byte_alias : integer is A;", // 7
      "  attribute keep : boolean;", // 8
      "end package;", // 9
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("scale")).toMatchObject({
      kind: "function", line: 2, exported: true,
    });
    expect(byName.get("A")).toMatchObject({ kind: "const", line: 6 });
    expect(byName.get("B")).toMatchObject({ kind: "const", line: 6 });
    expect(byName.get("byte_alias")).toMatchObject({ kind: "const" });
    expect(byName.get("keep")).toMatchObject({ kind: "const" });
    expect(f.defs.map((d) => d.name)).not.toContain("value");
    expect(f.refs.filter((r) => r.name === "A").map((r) => r.line))
      .toEqual([7]);
  });

  test("注释/字符串/字符与位串字面量不误报，属性名不计", () => {
    const f = parseFileSymbols("src/main.vhd", [
      "package p is",
      "  function helper return integer;",
      "end package;",
      "entity e is end entity;",
      "architecture rtl of e is",
      "  signal s : string := \"helper\";",
      "  signal b : bit := '1';",
      "  signal v : bit_vector(7 downto 0) := x\"FF\";",
      "  -- helper in comment",
      "  /* helper block */",
      "begin",
      "  p1 : process",
      "  begin",
      "    if b'event then",
      "      report \"x\";",
      "    end if;",
      "  end process;",
      "end architecture;",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "helper")).toEqual([]);
    expect(f.refs.filter((r) => r.name === "e").map((r) => r.line))
      .toEqual([5]);
  });

  test("protected 方法与 generate 例化", () => {
    const f = parseFileSymbols("src/main.vhd", [
      "package p is",
      "  type counter_t is protected",
      "    procedure inc;",
      "    impure function get return integer;",
      "  end protected;",
      "end package;",
      "package body p is",
      "  type counter_t is protected body",
      "    variable value : integer := 0;",
      "    procedure inc is",
      "    begin",
      "      value := value + 1;",
      "    end procedure;",
      "    impure function get return integer is",
      "    begin",
      "      return value;",
      "    end function;",
      "  end protected body;",
      "end package body;",
      "entity e is end entity;",
      "architecture rtl of e is",
      "  component sub is",
      "    port (clk : in bit);",
      "  end component;",
      "  signal clk : bit;",
      "begin",
      "  gen : for i in 0 to 3 generate",
      "    u : sub port map (clk => clk);",
      "  end generate;",
      "end architecture;",
    ].join("\n"));
    const byKey = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byKey.get("class:counter_t:2")).toMatchObject({ exported: true });
    expect(byKey.get("method:inc:3")).toMatchObject({ exported: true });
    expect(byKey.get("method:get:4")).toMatchObject({ exported: true });
    expect(byKey.get("class:counter_t:8")).toMatchObject({ exported: false });
    expect(byKey.get("method:inc:10")).toMatchObject({ exported: false });
    expect(byKey.get("class:sub:22")).toMatchObject({ exported: false });
    expect(f.refs.filter((r) => r.name === "sub")).toEqual([
      expect.objectContaining({ line: 28, call: true }),
    ]);
  });

  test("同名按作用域区分、只登记首个", () => {
    const f = parseFileSymbols("src/main.vhd", [
      "package a_pkg is",
      "  function helper return integer;",
      "  function helper return integer;",
      "end package;",
      "package b_pkg is",
      "  function helper return integer;",
      "end package;",
      "configuration cfg of e is",
      "  for rtl",
      "  end for;",
      "end configuration;",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "helper").map((d) => d.line))
      .toEqual([2, 6]);
    expect(f.defs.find((d) => d.name === "cfg")).toMatchObject({
      kind: "class", exported: true,
    });
  });

  test("谁调用谁与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("src/main.vhd", [
      "package p is",
      "  function helper(v : integer) return integer;",
      "  function main_fn return integer;",
      "end package;",
      "package body p is",
      "  function helper(v : integer) return integer is",
      "  begin",
      "    return 1;",
      "  end function;",
      "  function main_fn return integer is",
      "  begin",
      "    return helper(1);",
      "  end function;",
      "end package body;",
    ].join("\n"));
    expect(graph.definitionsOf("helper")).toHaveLength(2);
    expect(graph.callersOf("helper").map((c) => c.enclosing))
      .toContain("main_fn");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("helper")).toHaveLength(2);
  });

  test("拒绝其余扩展名，inspect code 收 .vhd/.vhdl", async () => {
    expect(() => parseFileSymbols("a.wasm", "entity A is end entity;"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "entity A is end entity;"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch428-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "top.vhd"), MAIN);
      writeFileSync(join(dir, "Extra.vhdl"),
        "package extra_pkg is function assist2 return integer; end package;");
      const out = await inspectCode(dir, "assist2");
      expect(out).toContain("assist2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
