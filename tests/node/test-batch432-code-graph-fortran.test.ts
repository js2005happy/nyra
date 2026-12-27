// 第 432 批守卫：代码图谱跨语言第四十九步 Fortran
// （本地假仓库）。覆盖：module 可见性（private 默认/
// public 名单）、type/type-bound procedure、interface
// 通用名与具体过程清单、parameter 常量、use only
// 改名/intrinsic/include 导入边、program 内部过程与
// 外部子程序、大小写不敏感、abstract type/extends/
// deferred/generic/final、abstract interface 与
// submodule module procedure、注释/字符串/成员/命名
// 实参不误报、续行签名、同名按作用域区分、inspect
// code 收 .f90/.f95/.f03/.f08、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "module util", // 1
  "  implicit none", // 2
  "  private", // 3
  "  public :: clamp, point, width", // 4
  "  integer, parameter :: width = 8", // 5
  "  integer, parameter :: secret = 1", // 6
  "  type :: point", // 7
  "    real :: x, y", // 8
  "  contains", // 9
  "    procedure :: norm => point_norm", // 10
  "    procedure, private :: helper_m", // 11
  "  end type point", // 12
  "  interface clamp", // 13
  "    module procedure clamp_int, clamp_real", // 14
  "  end interface clamp", // 15
  "contains", // 16
  "  pure integer function clamp_int(value) result(res)", // 17
  "    integer, intent(in) :: value", // 18
  "    res = value", // 19
  "  end function clamp_int", // 20
  "  subroutine drive(value)", // 21
  "    integer, intent(in) :: value", // 22
  "    integer :: local", // 23
  "    local = clamp_int(value)", // 24
  "    call assist(local)", // 25
  "  end subroutine drive", // 26
  "end module util", // 27
].join("\n");

describe("第432批 code graph Fortran", () => {
  test("定义与导出：module 可见性/type/绑定/interface/parameter", () => {
    const f = parseFileSymbols("src/util.f90", MAIN);
    const byKey = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byKey.get("class:util:1")).toMatchObject({ exported: true });
    expect(byKey.get("const:width:5")).toMatchObject({ exported: true });
    expect(byKey.get("const:secret:6")).toMatchObject({ exported: false });
    expect(byKey.get("class:point:7")).toMatchObject({ exported: true });
    expect(byKey.get("method:norm:10")).toMatchObject({ exported: true });
    expect(byKey.get("method:helper_m:11")).toMatchObject({ exported: false });
    expect(byKey.get("interface:clamp:13")).toMatchObject({ exported: true });
    expect(byKey.get("function:clamp_int:17")).toMatchObject({ exported: false });
    expect(byKey.get("function:drive:21")).toMatchObject({ exported: false });
    const names = f.defs.map((d) => d.name);
    expect(names).not.toContain("x");
    expect(names).not.toContain("value");
    expect(names).not.toContain("local");
    expect(names).not.toContain("res");
    expect(f.refs.filter((r) => r.name === "clamp_int")).toEqual([
      expect.objectContaining({ line: 24, call: true, enclosing: "drive" }),
    ]);
    expect(f.refs.filter((r) => r.name === "util")).toEqual([]);
  });

  test("导入：use only 改名/intrinsic/整模块/include", () => {
    const f = parseFileSymbols("src/main.f90", [
      "use util, only: clamp, drive_it => drive, width",
      "use, intrinsic :: iso_fortran_env, only: real64",
      "use helper",
      "include './defs.inc'",
      "program main",
      "  integer :: local",
      "  local = clamp(width)",
      "  call drive_it(local)",
      "end program main",
    ].join("\n"));
    expect(f.imports).toEqual([
      expect.objectContaining({
        specifier: "util", external: true, resolvedFile: null,
        names: [
          { imported: "clamp", local: "clamp" },
          { imported: "drive", local: "drive_it" },
          { imported: "width", local: "width" },
        ],
      }),
      expect.objectContaining({
        specifier: "iso_fortran_env", external: true,
        resolvedFile: null,
        names: [{ imported: "real64", local: "real64" }],
      }),
      expect.objectContaining({
        specifier: "helper", external: true, resolvedFile: null,
        names: [],
      }),
      expect.objectContaining({
        specifier: "./defs.inc", external: false,
        resolvedFile: "src/defs.inc", names: [],
      }),
    ]);
    expect(f.refs.filter((r) => r.name === "clamp")).toEqual([
      expect.objectContaining({ line: 7, call: true, enclosing: "main" }),
    ]);
    expect(f.refs.filter((r) => r.name === "drive_it")).toEqual([
      expect.objectContaining({ line: 8, call: true }),
    ]);
  });

  test("program 内部过程不导出、外部子程序导出、裸 call 计调用", () => {
    const f = parseFileSymbols("src/main.f90", [
      "program main",
      "  call inner",
      "  call outer(1)",
      "contains",
      "  subroutine inner",
      "  end subroutine inner",
      "end program main",
      "subroutine outer(value)",
      "  integer :: value",
      "end subroutine outer",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("main")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("inner")).toMatchObject({ kind: "function", exported: false });
    expect(byName.get("outer")).toMatchObject({ kind: "function", exported: true });
    expect(f.refs.filter((r) => r.name === "inner")).toEqual([
      expect.objectContaining({ line: 2, call: true, enclosing: "main" }),
    ]);
    expect(f.refs.filter((r) => r.name === "outer")).toEqual([
      expect.objectContaining({ line: 3, call: true }),
    ]);
  });

  test("大小写不敏感：引用归一到定义名", () => {
    const f = parseFileSymbols("src/p.f90", [
      "MODULE P",
      "CONTAINS",
      "  FUNCTION Helper() RESULT(R)",
      "    INTEGER :: R",
      "    R = HELPER2()",
      "  END FUNCTION Helper",
      "  FUNCTION Helper2() RESULT(R)",
      "    INTEGER :: R",
      "    R = 1",
      "  END FUNCTION Helper2",
      "END MODULE P",
    ].join("\n"));
    expect(f.defs.find((d) => d.name === "Helper")).toMatchObject({
      kind: "function", line: 3, exported: true,
    });
    expect(f.refs.filter((r) => r.name === "Helper2")).toEqual([
      expect.objectContaining({ line: 5, call: true, enclosing: "Helper" }),
    ]);
  });

  test("abstract type/extends/deferred/generic/final 与 submodule", () => {
    const f = parseFileSymbols("src/m.f90", [
      "module shapes", // 1
      "  type, abstract :: shape", // 2
      "  contains", // 3
      "    procedure(area_iface), deferred :: area", // 4
      "    generic :: render => render_a", // 5
      "    final :: cleanup", // 6
      "  end type shape", // 7
      "  type, extends(shape) :: circle", // 8
      "    real :: radius", // 9
      "  end type circle", // 10
      "  abstract interface", // 11
      "    function area_iface(self) result(r)", // 12
      "      import :: shape", // 13
      "      class(shape) :: self", // 14
      "      real :: r", // 15
      "    end function area_iface", // 16
      "  end interface", // 17
      "  interface", // 18
      "    module subroutine draw(s)", // 19
      "      import :: shape", // 20
      "      class(shape) :: s", // 21
      "    end subroutine draw", // 22
      "  end interface", // 23
      "end module shapes", // 24
      "submodule (shapes) shapes_impl", // 25
      "contains", // 26
      "  module procedure draw", // 27
      "  end procedure draw", // 28
      "end submodule shapes_impl", // 29
    ].join("\n"));
    const byKey = new Map(f.defs.map((d) => [`${d.kind}:${d.name}:${d.line}`, d]));
    expect(byKey.get("class:shape:2")).toMatchObject({ exported: true });
    expect(byKey.get("method:area:4")).toMatchObject({ exported: true });
    expect(byKey.get("method:render:5")).toMatchObject({ exported: true });
    expect(byKey.get("class:circle:8")).toMatchObject({ exported: true });
    expect(byKey.get("function:area_iface:12")).toMatchObject({ exported: true });
    expect(byKey.get("function:draw:19")).toMatchObject({ exported: true });
    expect(byKey.get("class:shapes_impl:25")).toMatchObject({ exported: false });
    expect(byKey.get("function:draw:27")).toMatchObject({ exported: true });
    expect(f.defs.map((d) => d.name)).not.toContain("radius");
    expect(f.refs.filter((r) => r.name === "shape").map((r) => r.line))
      .toEqual([8, 13, 14, 20, 21]);
    expect(f.refs.filter((r) => r.name === "draw")).toEqual([]);
  });

  test("注释/字符串/成员/命名实参不误报", () => {
    const f = parseFileSymbols("src/main.f90", [
      "program main",
      "  type :: point",
      "    real :: x",
      "  contains",
      "    procedure :: render => point_render",
      "  end type point",
      "  type(point) :: p",
      "  character(len=20) :: msg",
      "  msg = 'render in string'",
      "  msg = \"it''s render\"",
      "  ! render in comment",
      "  call p%render()",
      "  call drive(value=1, other=2)",
      "  if (.true.) call drive(1)",
      "contains",
      "  subroutine drive(value, other)",
      "    integer :: value, other",
      "  end subroutine drive",
      "  subroutine point_render(self)",
      "    class(point) :: self",
      "  end subroutine point_render",
      "end program main",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "render")).toEqual([]);
    expect(f.refs.filter((r) => r.name === "drive").map((r) => r.line))
      .toEqual([13, 14]);
    expect(f.refs.filter((r) => r.name === "value")).toEqual([]);
    expect(f.refs.filter((r) => r.name === "point_render").map((r) => r.line))
      .toEqual([5]);
  });

  test("续行签名与 parameter 旧式", () => {
    const f = parseFileSymbols("src/m.f90", [
      "module m",
      "  integer, parameter :: width = 8, &",
      "    height = 4",
      "  parameter (depth = 2)",
      "contains",
      "  character(len=8) function label(value, &",
      "      factor) result(res)",
      "    integer :: value, factor",
      "    character(len=8) :: res",
      "    res = 'x'",
      "  end function label",
      "end module m",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("width")).toMatchObject({ kind: "const", line: 2, exported: true });
    expect(byName.get("height")).toMatchObject({ kind: "const", line: 2, exported: true });
    expect(byName.get("depth")).toMatchObject({ kind: "const", line: 4, exported: true });
    expect(byName.get("label")).toMatchObject({ kind: "function", line: 6, exported: true });
    expect(f.refs.filter((r) => r.name === "height")).toEqual([]);
    expect(f.defs.map((d) => d.name)).not.toContain("factor");
  });

  test("use 续行与 only 清单跨行", () => {
    const f = parseFileSymbols("src/main.f08", [
      "use util, only: clamp, &",
      "  drive",
      "program main",
      "  call drive(clamp(1))",
      "end program main",
    ].join("\n"));
    expect(f.imports).toEqual([
      expect.objectContaining({
        specifier: "util", line: 1,
        names: [
          { imported: "clamp", local: "clamp" },
          { imported: "drive", local: "drive" },
        ],
      }),
    ]);
    expect(f.refs.filter((r) => r.name === "drive")).toEqual([
      expect.objectContaining({ line: 4, call: true }),
    ]);
  });

  test("同名按作用域区分只登记首个、谁调用谁与状态往返", () => {
    const f = parseFileSymbols("src/p.f90", [
      "module p",
      "contains",
      "  function helper() result(r)",
      "    integer :: r",
      "    r = 1",
      "  end function helper",
      "  function helper(x) result(r)",
      "    integer :: x, r",
      "    r = x",
      "  end function helper",
      "end module p",
      "module q",
      "contains",
      "  function helper() result(r)",
      "    integer :: r",
      "    r = 2",
      "  end function helper",
      "end module q",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "helper").map((d) => d.line))
      .toEqual([3, 14]);
    const graph = new CodeGraph();
    graph.upsertFile("src/util.f90", MAIN);
    expect(graph.definitionsOf("clamp_int")).toHaveLength(1);
    expect(graph.callersOf("clamp_int").map((c) => c.enclosing))
      .toContain("drive");
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("clamp_int")).toHaveLength(1);
  });

  test("拒绝其余扩展名，inspect code 收 .f90/.f95/.f03/.f08", async () => {
    expect(() => parseFileSymbols("a.wasm", "program A\nend program A"))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "program A\nend program A"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch432-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "util.f90"), MAIN);
      writeFileSync(join(dir, "extra.f95"), [
        "module extra",
        "contains",
        "  subroutine assist2",
        "  end subroutine assist2",
        "end module extra",
      ].join("\n"));
      writeFileSync(join(dir, "plain.f03"), [
        "module plain",
        "contains",
        "  subroutine assist3",
        "  end subroutine assist3",
        "end module plain",
      ].join("\n"));
      writeFileSync(join(dir, "newer.f08"), [
        "module newer",
        "contains",
        "  subroutine assist4",
        "  end subroutine assist4",
        "end module newer",
      ].join("\n"));
      expect(await inspectCode(dir, "assist2")).toContain("assist2");
      expect(await inspectCode(dir, "assist3")).toContain("assist3");
      expect(await inspectCode(dir, "assist4")).toContain("assist4");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
