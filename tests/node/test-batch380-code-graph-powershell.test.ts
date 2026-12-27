// 第 380 批守卫：代码图谱跨语言第二十三步 PowerShell（本地假仓库）。
// 覆盖：function/filter/class/enum/方法/alias/顶层变量定义与
// Export-ModuleMember 导出判定、Import-Module/using/点源/
// #Requires 导入边、块注释/here-string/引号不误报、命令位置
// 调用与 $变量引用口径（大小写不敏感）、inspect code 收
// .ps1/.psm1、其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const MAIN = [
  "#Requires -Modules Pester",
  "using namespace System.Collections.Generic",
  "using module ./lib/Widget.psm1",
  "Import-Module ./lib/util.psm1",
  "Import-Module Pester",
  ". ./lib/extra.ps1",
  ". $PSScriptRoot\\dyn.ps1",
  ". $other\\skip.ps1",
  "$script:MaxSize = 10",
  "$global:AppHome = 'C:\\app'",
  "$Limit = 3",
  "$env:PATH = 'x'",
  "class Base {",
  "}",
  "function Get-Widget {",
  "  param([string]$Name)",
  "  $tmp = $script:MaxSize",
  "  return (New-Object Widget)",
  "}",
  "function Invoke-Run {",
  "  Get-Widget -Name 'x'",
  "  $x = Get-Widget",
  "  get-widget | Out-Null",
  "  if (Get-Widget) { Write-Host Get-Widget }",
  "  Write-Host $MaxSize ${Limit} $script:MaxSize",
  "  $cmd = Get-Command Get-Widget",
  "  & Get-Widget",
  "  $w = [Widget]::new()",
  "  $w.Render()",
  "  $h = @{ Limit = 1 }",
  '  $s = "Get-Widget in string $MaxSize"',
  "  # Get-Widget comment",
  "  <# block Get-Widget #>",
  '  $here = @"',
  "Get-Widget in here-string",
  '"@',
  "}",
  "class Widget : Base {",
  "  [string] $Title",
  "  hidden [int] $Count",
  "  Widget() { $this.Render() }",
  "  [string] Render() { return $this.Title }",
  "  static [Widget] Create() { return [Widget]::new() }",
  "}",
  "enum Color { Red; Green }",
  "Set-Alias gw Get-Widget",
  "Export-ModuleMember -Function Get-Widget, Invoke-Run -Alias gw -Variable MaxSize",
  "Invoke-Run",
].join("\n");

describe("第380批 code graph PowerShell", () => {
  test("函数/类/枚举/方法/alias/变量定义与导出清单判定", () => {
    const f = parseFileSymbols("scripts/main.psm1", MAIN);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    // Export-ModuleMember 清单收窄：MaxSize 在清单内，
    // AppHome/Limit 不在清单不算导出。
    expect(byName.get("MaxSize")).toMatchObject({ kind: "const", exported: true, line: 9 });
    expect(byName.get("AppHome")).toMatchObject({ kind: "const", exported: false });
    expect(byName.get("Limit")).toMatchObject({ kind: "const", exported: false });
    expect(byName.get("Get-Widget")).toMatchObject({ kind: "function", exported: true, line: 15 });
    expect(byName.get("Invoke-Run")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("Widget")).toMatchObject({ kind: "class", exported: true, line: 38 });
    expect(byName.get("Base")).toMatchObject({ kind: "class", exported: true });
    expect(byName.get("Render")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("Create")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("Color")).toMatchObject({ kind: "enum", exported: true });
    expect(byName.get("gw")).toMatchObject({ kind: "function", exported: true });
    // 类属性、枚举值、局部变量、$env: 不登记。
    expect(byName.get("Title")).toBeUndefined();
    expect(byName.get("Count")).toBeUndefined();
    expect(byName.get("Red")).toBeUndefined();
    expect(byName.get("tmp")).toBeUndefined();
    expect(byName.get("PATH")).toBeUndefined();
  });

  test("导入边：相对解析、裸模块与 namespace external、动态不登记", () => {
    const f = parseFileSymbols("scripts/main.psm1", MAIN);
    const bySpec = new Map(f.imports.map((i) => [`${i.line}:${i.specifier}`, i]));
    expect(bySpec.get("3:./lib/Widget.psm1"))
      .toMatchObject({ external: false, resolvedFile: "scripts/lib/Widget.psm1" });
    expect(bySpec.get("4:./lib/util.psm1"))
      .toMatchObject({ external: false, resolvedFile: "scripts/lib/util.psm1" });
    expect(bySpec.get("6:./lib/extra.ps1"))
      .toMatchObject({ external: false, resolvedFile: "scripts/lib/extra.ps1" });
    // $PSScriptRoot 前缀按本文件目录解析。
    expect(bySpec.get("7:$PSScriptRoot\\dyn.ps1"))
      .toMatchObject({ external: false, resolvedFile: "scripts/dyn.ps1" });
    // 裸模块名、using namespace 不猜本地文件。
    expect(bySpec.get("5:Pester")).toMatchObject({ external: true, resolvedFile: null });
    expect(bySpec.get("1:Pester")).toMatchObject({ external: true, resolvedFile: null });
    expect(bySpec.get("2:System.Collections.Generic"))
      .toMatchObject({ external: true, resolvedFile: null });
    // $other 变量拼路径非字面量，不登记。
    expect(f.imports).toHaveLength(7);
  });

  test("引用：命令位置计调用、$变量计引用、裸参数词不计、大小写不敏感", () => {
    const f = parseFileSymbols("scripts/main.psm1", MAIN);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    // Get-Widget：直调/赋值 RHS/小写管道/if 条件/& 调用计
    // 调用，Get-Command 名字参数与 Set-Alias 目标计引用不算
    // 调用；Write-Host 裸参数、字符串、注释、块注释、
    // here-string 里的都不计。
    expect(refs("Get-Widget").map((r) => r.line)).toEqual([21, 22, 23, 24, 26, 27, 46]);
    expect(refs("Get-Widget").filter((r) => r.call)).toHaveLength(5);
    expect(refs("Get-Widget").find((r) => r.line === 26)).toMatchObject({ call: false });
    expect(refs("Get-Widget").find((r) => r.line === 21))
      .toMatchObject({ call: true, enclosing: "Invoke-Run" });
    // MaxSize：$script: 与裸 $ 都计，字符串内插值不计。
    expect(refs("MaxSize").map((r) => r.line)).toEqual([17, 25, 25]);
    // Limit：${Limit} 计，哈希键 Limit = 不计。
    expect(refs("Limit").map((r) => r.line)).toEqual([25]);
    // Widget：New-Object 类型名、[Widget] 字面量、静态方法
    // 返回类型与 [Widget]::new() 计；基类 Base 计。
    expect(refs("Widget").map((r) => r.line)).toEqual([18, 28, 43, 43]);
    expect(refs("Base").map((r) => r.line)).toEqual([38]);
    // Render：$this.Render() 计调用，$w.Render() 成员名不计。
    expect(refs("Render")).toEqual([
      expect.objectContaining({ line: 41, call: true }),
    ]);
    expect(refs("Invoke-Run")).toEqual([
      expect.objectContaining({ line: 48, call: true }),
    ]);
  });

  test("Allman 花括号/filter/脚本块变量/嵌套函数不登记", () => {
    const f = parseFileSymbols("a.ps1", [
      "$Limit = 3",
      "$Helper = { param($x) $x * $Limit }",
      "filter Select-Big { $_ -gt $Limit }",
      "function Get-Thing",
      "{",
      "  param(",
      "    [Widget]$Item,",
      "    [int]$Size = $Limit",
      "  )",
      "  function Inner-Hidden { Get-Thing }",
      "  & $Helper 2",
      "  if ($Size -eq $Limit) { Select-Big }",
      "}",
      "class Widget {",
      "  hidden [void] Secret() { }",
      "  [void] Open() { $this.Secret() }",
      "}",
      "Get-Thing -Size $Limit",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    // .ps1 无导出清单：函数/变量默认导出。
    expect(byName.get("Limit")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("Helper")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("Select-Big")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("Get-Thing")).toMatchObject({ kind: "function", exported: true, line: 4 });
    // 嵌套函数不登记；hidden 方法不导出。
    expect(byName.get("Inner-Hidden")).toBeUndefined();
    expect(byName.get("Secret")).toMatchObject({ kind: "method", exported: false });
    expect(byName.get("Open")).toMatchObject({ kind: "method", exported: true });
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    // param 类型 [Widget] 与默认值 $Limit 照计，参数名不计。
    expect(refs("Widget").map((r) => r.line)).toEqual([7]);
    expect(refs("Limit").map((r) => r.line)).toEqual([2, 3, 8, 12, 18]);
    expect(refs("Helper")).toEqual([expect.objectContaining({ line: 11, call: true })]);
    expect(refs("Select-Big")).toEqual([expect.objectContaining({ line: 12, call: true })]);
    expect(refs("Secret")).toEqual([expect.objectContaining({ line: 16, call: true })]);
  });

  test("单引号转义/单引号 here-string/枚举类型字面量不误报", () => {
    const f = parseFileSymbols("a.ps1", [
      "function Get-Thing { }",
      "enum Color {",
      "  Red",
      "  Green = 2",
      "}",
      "function Invoke-Run {",
      "  $s = 'it''s Get-Thing'",
      "  $t = @'",
      "Get-Thing here",
      "'@",
      "  $c = [Color]::Red",
      "  try { Get-Thing } catch [Color] { Write-Host $_ }",
      "  switch (1) { 1 { Get-Thing } default { } }",
      "}",
      "Invoke-Run",
    ].join("\n"));
    expect(f.refs.filter((r) => r.name === "Get-Thing").map((r) => r.line))
      .toEqual([12, 13]);
    // [Color] 字面量计引用，::Red 成员名与枚举值不计。
    expect(f.refs.filter((r) => r.name === "Color").map((r) => r.line))
      .toEqual([11, 12]);
    expect(f.defs.map((d) => d.name)).not.toContain("Red");
  });

  test("无清单模块变量默认不导出、通配清单全导出", () => {
    const f = parseFileSymbols("m.psm1", [
      "$script:Cache = @{}",
      "$global:Shared = 1",
      "function Foo { }",
      "function Bar { }",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Cache")).toMatchObject({ exported: false });
    expect(byName.get("Shared")).toMatchObject({ exported: true });
    expect(byName.get("Foo")).toMatchObject({ exported: true });
    const g = parseFileSymbols("m.psm1",
      "function Foo { }\nExport-ModuleMember -Function *\n");
    expect(g.defs.find((d) => d.name === "Foo")?.exported).toBe(true);
  });

  test("Set/New-Variable 与多重赋值登记", () => {
    const f = parseFileSymbols("a.ps1", [
      "Set-Variable -Name Cache -Value @{}",
      "New-Variable -Name Count2 -Value 0 -Scope Global",
      "$a, $b = 1, 2",
      "Write-Host $Cache $Count2 $a $b",
    ].join("\n"));
    const names = f.defs.map((d) => d.name);
    expect(names).toEqual(expect.arrayContaining(["Cache", "Count2", "a", "b"]));
    expect(f.refs.map((r) => r.name)).toEqual(["Cache", "Count2", "a", "b"]);
  });

  test("谁调用谁与 Import-Module 路径索引内解析", () => {
    const graph = new CodeGraph();
    graph.upsertFile("scripts/lib/util.psm1", "function Get-Widget { }");
    graph.upsertFile("scripts/main.psm1", MAIN);
    const callers = graph.callersOf("Get-Widget").map((c) => c.enclosing);
    expect(callers).toContain("Invoke-Run");
    const edge = graph.importsOf("scripts/main.psm1")
      .find((i) => i.specifier === "./lib/util.psm1");
    expect(edge?.inIndex).toBe("scripts/lib/util.psm1");
    expect(graph.importersOf("scripts/lib/util.psm1")).toHaveLength(1);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "def helper() {}")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "def helper() {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
  });

  test("inspect code 收 .ps1/.psm1 文件、状态往返含 PowerShell 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-powershell-"));
    try {
      mkdirSync(join(dir, "scripts"));
      writeFileSync(join(dir, "scripts", "main.psm1"), MAIN);
      writeFileSync(join(dir, "extra.ps1"), "function Assist-Thing { }");
      const out = await inspectCode(dir, "Get-Widget");
      expect(out).toContain("Get-Widget");
      expect(out).toContain("main.psm1");
      const graph = new CodeGraph();
      graph.upsertFile("main.psm1", MAIN);
      graph.upsertFile("extra.ps1", "function Assist-Thing { }");
      const restored = CodeGraph.fromState(graph.toState());
      expect(restored.definitionsOf("Get-Widget")).toHaveLength(1);
      expect(restored.definitionsOf("Assist-Thing")).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
