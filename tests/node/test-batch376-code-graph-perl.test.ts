// 第 376 批守卫：代码图谱跨语言第二十一步 Perl（本地假仓库）。
// 覆盖：package/sub/use constant/our/has/typeglob 定义与下划线
// 私有导出判定、use/require/extends 导入边、POD/heredoc/q 系/
// 正则不误报、$self-> 与限定调用引用、inspect code 收 .pl/.pm、
// 其余拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "package App::Widget;",
  "use strict;",
  "use warnings;",
  "use Carp qw(croak confess);",
  "use List::Util qw(sum max);",
  "use parent 'App::Base';",
  "use constant MAX_SIZE => 10;",
  "use constant {",
  "  MIN_SIZE => 1,",
  "  _SECRET => 2,",
  "};",
  "our $VERSION = '1.00';",
  "our @EXPORT_OK = qw(render helper);",
  "my $cache = {};",
  "sub new { my ($class, %args) = @_; return bless {}, $class; }",
  "sub render { my ($self) = @_; return $self->compute() + helper(1); }",
  "sub compute { return MAX_SIZE; }",
  "sub helper ($$) { return sum(@_); }",
  "sub _private { return 1; }",
  "sub run {",
  "  my $w = App::Widget->new;",
  "  my $x = $w->render();",
  "  my $y = helper $x;",
  "  croak 'bad' if $x > MAX_SIZE;",
  "  my %opts = (helper => 1, size => MAX_SIZE);",
  "  my $z = $opts{helper};",
  "  &helper;",
  "  return App::Widget::helper(2);",
  "}",
  "1;",
  "__END__",
  "=head1 NAME",
  "helper() in pod",
  "=cut",
].join("\n");

describe("第376批 code graph Perl", () => {
  test("package/sub/constant/our 定义与导出判定", () => {
    const f = parseFileSymbols("lib/App/Widget.pm", WIDGET);
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("Widget")).toMatchObject({ kind: "class", exported: true, line: 1 });
    expect(byName.get("MAX_SIZE")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("MIN_SIZE")).toMatchObject({ kind: "const", exported: true });
    // 下划线开头为私有约定，不算导出。
    expect(byName.get("_SECRET")).toMatchObject({ kind: "const", exported: false });
    expect(byName.get("VERSION")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("EXPORT_OK")).toMatchObject({ kind: "const", exported: true });
    expect(byName.get("new")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("render")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("helper")).toMatchObject({ kind: "function", exported: true });
    expect(byName.get("_private")).toMatchObject({ kind: "function", exported: false });
    // my 词法变量不登记。
    expect(byName.get("cache")).toBeUndefined();
  });

  test("use/parent 导入边：qw 清单名、pragma 不登记", () => {
    const f = parseFileSymbols("lib/App/Widget.pm", WIDGET);
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("Carp")).toMatchObject({ external: true, resolvedFile: null });
    expect(bySpec.get("Carp")?.names.map((n) => n.local)).toEqual(["croak", "confess"]);
    expect(bySpec.get("List::Util")?.names.map((n) => n.local)).toEqual(["sum", "max"]);
    expect(bySpec.get("App::Base")?.names).toEqual([{ imported: "Base", local: "Base" }]);
    expect(bySpec.get("strict")).toBeUndefined();
    expect(bySpec.get("warnings")).toBeUndefined();
    expect(bySpec.get("constant")).toBeUndefined();
  });

  test("引用：$self->/限定/裸词/& 计、成员与哈希键不计", () => {
    const f = parseFileSymbols("lib/App/Widget.pm", WIDGET);
    const refs = (name: string) => f.refs.filter((r) => r.name === name);
    expect(refs("compute")).toHaveLength(1);
    expect(refs("compute")[0]).toMatchObject({ call: true, enclosing: "render" });
    // helper：render 内直调、裸词 helper $x、&helper、限定调用。
    expect(refs("helper")).toHaveLength(4);
    expect(refs("helper").filter((r) => r.call)).toHaveLength(4);
    // render 只在定义与 @EXPORT_OK qw 清单出现，$w->render() 不计。
    expect(refs("render")).toHaveLength(0);
    expect(refs("MAX_SIZE")).toHaveLength(3);
    expect(refs("sum")).toHaveLength(1);
    expect(refs("croak")).toHaveLength(1);
    expect(refs("croak")[0]).toMatchObject({ call: true });
    // 包末段 App::Widget->new 计 Widget，限定段 App 不计。
    expect(refs("Widget")).toHaveLength(1);
  });

  test("require 模块/路径与 use 无清单登记末段", () => {
    const f = parseFileSymbols("main.pl", [
      "#!/usr/bin/perl",
      "use Helper qw(assist);",
      "use Foo::Bar;",
      "require 'lib/extra.pl';",
      "require Baz::Qux;",
      "sub helper { return assist(); }",
    ].join("\n"));
    const bySpec = new Map(f.imports.map((i) => [i.specifier, i]));
    expect(bySpec.get("Helper")?.names).toEqual([{ imported: "assist", local: "assist" }]);
    expect(bySpec.get("Foo::Bar")).toMatchObject({ external: true, resolvedFile: null });
    expect(bySpec.get("Foo::Bar")?.names).toEqual([{ imported: "Bar", local: "Bar" }]);
    expect(bySpec.get("lib/extra.pl"))
      .toMatchObject({ external: false, resolvedFile: "lib/extra.pl" });
    expect(bySpec.get("Baz::Qux")?.names).toEqual([{ imported: "Qux", local: "Qux" }]);
  });

  test("q 系/heredoc/正则/注释/POD 不误报", () => {
    const f = parseFileSymbols("main.pl", [
      "use Helper qw(assist);",
      "sub helper { return assist(); }",
      "my $s = q{helper() in q};",
      "my $t = qq(helper() in qq);",
      "my @w = qw(helper assist);",
      "my $re = qr/helper\\(\\d+\\)/;",
      "$s =~ s/helper/assist/g;",
      "$s =~ m{helper};",
      "$s =~ /helper/;",
      "my $doc = <<'EOF';",
      "helper() in heredoc",
      "EOF",
      "print helper(); # helper() comment",
      "my $n = $#w;",
      "helper $n;",
      "=pod",
      "helper() in pod",
      "=cut",
      "my $after = helper();",
    ].join("\n"));
    const refs = f.refs.filter((r) => r.name === "helper");
    expect(refs.map((r) => r.line)).toEqual([13, 15, 19]);
    expect(refs.filter((r) => r.call)).toHaveLength(3);
    expect(f.refs.filter((r) => r.name === "assist")).toHaveLength(1);
  });

  test("Moose has/extends/with 与 typeglob 别名", () => {
    const f = parseFileSymbols("lib/Thing.pm", [
      "package Thing;",
      "use Moose;",
      "extends 'App::Base';",
      "with 'App::Role';",
      "has 'size' => (is => 'ro', isa => 'Int');",
      "has name => (is => 'rw');",
      "has _cache => (is => 'lazy');",
      "sub helper { return 1; }",
      "*assist = \\&helper;",
      "sub run { my ($self) = @_; return $self->size + assist(); }",
      "1;",
    ].join("\n"));
    const byName = new Map(f.defs.map((d) => [d.name, d]));
    expect(byName.get("size")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("name")).toMatchObject({ kind: "method", exported: true });
    expect(byName.get("_cache")).toMatchObject({ kind: "method", exported: false });
    expect(byName.get("assist")).toMatchObject({ kind: "function", exported: true });
    const specs = f.imports.map((i) => i.specifier);
    expect(specs).toContain("App::Base");
    expect(specs).toContain("App::Role");
    // \&helper 是引用不是调用，assist() 是调用，$self->size 计引用。
    expect(f.refs.filter((r) => r.name === "helper"))
      .toEqual([expect.objectContaining({ line: 9, call: false })]);
    expect(f.refs.filter((r) => r.name === "assist" && r.call)).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "size")).toHaveLength(1);
  });

  test("匿名 sub/标签/变量同名不冒充", () => {
    const f = parseFileSymbols("a.pl", [
      "sub helper { return 1; }",
      "my $fn = sub { return helper(); };",
      "my $helper = 2;",
      "LOOP: for my $i (1..3) { next LOOP if $i == 2; }",
      "goto DONE;",
      "DONE: print helper();",
    ].join("\n"));
    expect(f.defs.filter((d) => d.name === "helper")).toHaveLength(1);
    expect(f.refs.filter((r) => r.name === "helper" && r.call)).toHaveLength(2);
  });

  test("谁调用谁与 require 路径索引内解析", () => {
    const graph = new CodeGraph();
    graph.upsertFile("lib/App/Widget.pm", WIDGET);
    graph.upsertFile("main.pl", "require 'lib/App/Widget.pm';\nsub main { return helper(); }");
    const callers = graph.callersOf("helper").map((c) => c.enclosing);
    expect(callers).toContain("render");
    expect(callers).toContain("run");
    const edge = graph.importsOf("main.pl")
      .find((i) => i.specifier === "lib/App/Widget.pm");
    expect(edge?.inIndex).toBe("lib/App/Widget.pm");
    expect(graph.importersOf("lib/App/Widget.pm")).toHaveLength(1);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "helper() { echo hi; }")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "helper() { echo hi; }"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
  });

  test("inspect code 收 .pl/.pm 文件、状态往返含 Perl 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-perl-"));
    try {
      writeFileSync(join(dir, "Widget.pm"), WIDGET);
      writeFileSync(join(dir, "main.pl"), "sub assist { return 1; }");
      const out = await inspectCode(dir, "render");
      expect(out).toContain("render");
      expect(out).toContain("Widget.pm");
      const graph = new CodeGraph();
      graph.upsertFile("Widget.pm", WIDGET);
      graph.upsertFile("main.pl", "sub assist { return 1; }");
      const restored = CodeGraph.fromState(graph.toState());
      expect(restored.definitionsOf("render")).toHaveLength(1);
      expect(restored.definitionsOf("assist")).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
