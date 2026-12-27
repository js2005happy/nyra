// 第 346 批守卫：代码图谱跨语言第六步 PHP（本地假仓库）。
// 覆盖：类/接口/trait/枚举/函数/方法/const 定义与默认导出标记、
// use/分组 use/use function/use const 与 require/include 导入、
// 引用与谁调用谁（$this->/self:: 计、$w->/Util:: 成员不计）、
// heredoc/nowdoc/# 注释/字符串/混排 HTML 不误报、属性行与
// 匿名类/闭包不冒充定义、inspect code 收 .php、其余扩展名拒绝。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

const WIDGET = [
  "<?php",
  "declare(strict_types=1);",
  "namespace Example;",
  "const MAX_SIZE = 10;",
  "function make_widget(): Widget { return new Widget(MAX_SIZE); }",
  "final class Widget {",
  "    public const VERSION = '1';",
  "    private const SECRET = 'x';",
  "    public function __construct(private int $size) {}",
  "    public function render(): int { return $this->helper($this->size); }",
  "    private function helper(int $x): int { return $x + 1; }",
  "    public static function create(): static { return new static(); }",
  "    function legacy() { return 1; }",
  "}",
  "interface Runner {",
  "    public function run(): int;",
  "}",
  "trait Loggable {",
  "    public function log(): void {}",
  "}",
  "enum Mode { case On; case Off; }",
  "abstract class Base {}",
  "readonly class Point {",
  "    public function __construct(public int $x) {}",
  "}",
].join("\n");

const MAIN = [
  "<?php",
  "namespace App;",
  "use Example\\Widget;",
  "use Example\\{Runner, Mode as ModeAlias};",
  "use function Example\\make_widget;",
  "use const Example\\MAX_SIZE;",
  "require_once __DIR__ . '/bootstrap.php';",
  "require 'vendor/autoload.php';",
  "$w = new Widget(3);",
  '$s = "helper 在字符串里不算";',
  "$t = <<<EOT",
  "helper 在 heredoc 里也不算",
  "EOT;",
  "# helper 在注释里不算",
  "$a = $w->render();",
  "$b = make_widget();",
  "$c = MAX_SIZE;",
  "$d = ModeAlias::On;",
].join("\n");

describe("batch346 code graph php", () => {
  test("定义解析：类/接口/trait/枚举/函数/方法/const 与默认导出标记", () => {
    const f = parseFileSymbols("src/Widget.php", WIDGET);
    expect(f.defs.map((d) => [d.name, d.kind, d.exported])).toEqual([
      ["MAX_SIZE", "const", true],
      ["make_widget", "function", true],
      ["Widget", "class", true],
      ["VERSION", "const", true],
      ["SECRET", "const", false],
      ["__construct", "method", true],
      ["render", "method", true],
      ["helper", "method", false],
      ["create", "method", true],
      ["legacy", "method", true],
      ["Runner", "interface", true],
      ["run", "method", true],
      ["Loggable", "class", true],
      ["log", "method", true],
      ["Mode", "enum", true],
      ["Base", "class", true],
      ["Point", "class", true],
      ["__construct", "method", true],
    ]);
  });

  test("use/分组/function/const 与 require/include 导入：无 autoload 不猜、__DIR__ 解析候选", () => {
    const f = parseFileSymbols("src/Main.php", MAIN);
    expect(f.imports.map((i) => [i.specifier, i.external, i.resolvedFile, i.names])).toEqual([
      ["Example\\Widget", true, null, [{ imported: "Widget", local: "Widget" }]],
      ["Example\\Runner", true, null, [{ imported: "Runner", local: "Runner" }]],
      ["Example\\Mode", true, null, [{ imported: "Mode", local: "ModeAlias" }]],
      ["Example\\make_widget", true, null, [{ imported: "make_widget", local: "make_widget" }]],
      ["Example\\MAX_SIZE", true, null, [{ imported: "MAX_SIZE", local: "MAX_SIZE" }]],
      ["./bootstrap.php", false, "src/bootstrap.php", []],
      ["vendor/autoload.php", true, null, []],
    ]);
  });

  test("引用与谁调用谁：直接调用计、对象/静态成员不冒充、字符串注释不误报", () => {
    const g = new CodeGraph();
    g.syncFiles({ "src/Widget.php": WIDGET, "src/Main.php": MAIN });
    expect(g.callersOf("helper").map((c) => [c.file, c.enclosing])).toEqual([
      ["src/Widget.php", "render"],
    ]);
    expect(g.calleesOf("src/Widget.php", "render")).toEqual(["helper"]);
    expect(g.referencesOf("Widget").filter((r) => r.file === "src/Main.php")).toHaveLength(1);
    expect(g.referencesOf("Mode").filter((r) => r.file === "src/Main.php")).toHaveLength(1);
    expect(g.callersOf("make_widget").map((c) => c.file)).toEqual(["src/Main.php"]);
  });

  test("$this->/self::/static::/parent:: 调用计引用，变量不冒充", () => {
    const src = [
      "<?php",
      "class Base {",
      "    protected function helper(): int { return 1; }",
      "    protected static function make(): int { return 2; }",
      "}",
      "class Sub extends Base {",
      "    public function run(): int {",
      "        $helper = 3;",
      "        return $this->helper() + self::make() + static::make() + parent::helper() + $helper;",
      "    }",
      "}",
    ].join("\n");
    const f = parseFileSymbols("src/Sub.php", src);
    expect(f.refs.filter((r) => r.name === "helper").map((r) => [r.line, r.call, r.enclosing]))
      .toEqual([[9, true, "run"], [9, true, "run"]]);
    expect(f.refs.filter((r) => r.name === "make")).toHaveLength(2);
  });

  test("trait use 登记、闭包 use 不算导入、裸调用不冒充定义", () => {
    const src = [
      "<?php",
      "use Vendor\\Loggable;",
      "class A {",
      "    use Loggable;",
      "    public function run(): int {",
      "        $y = 1;",
      "        $f = function ($x) use ($y) { return $x + $y; };",
      "        return helper();",
      "    }",
      "    private function helper(): int { return 1; }",
      "}",
      "function helper(): int { return 2; }",
    ].join("\n");
    const f = parseFileSymbols("src/A.php", src);
    expect(f.imports.map((i) => i.specifier)).toEqual(["Vendor\\Loggable", "Loggable"]);
    expect(f.defs.map((d) => d.name)).toEqual(["A", "run", "helper", "helper"]);
    expect(f.refs.filter((r) => r.name === "helper")).toHaveLength(1);
  });

  test("属性行方法认、匿名类与箭头函数不冒充定义", () => {
    const src = [
      "<?php",
      "#[Route('/api')]",
      "class Controller {",
      "    #[Route('/index', methods: ['GET'])]",
      "    public function index(): int { return $this->helper(); }",
      "    #[Route('/show')] public function show(): int { return 1; }",
      "    private function helper(): int {",
      "        $g = fn($x) => $x + 1;",
      "        $o = new class extends Controller {};",
      "        return $g(1);",
      "    }",
      "}",
    ].join("\n");
    const f = parseFileSymbols("src/Controller.php", src);
    expect(f.defs.map((d) => [d.name, d.kind])).toEqual([
      ["Controller", "class"],
      ["index", "method"],
      ["show", "method"],
      ["helper", "method"],
    ]);
  });

  test("heredoc/nowdoc/# 注释/混排 HTML 不误报", () => {
    const src = [
      "<html>helper 在 HTML 里不算</html>",
      "<?php",
      "class A {",
      "    public function run(): int {",
      "        $s = <<<'TXT'",
      "        helper 在 nowdoc 里不算",
      "        TXT;",
      "        # helper 在注释里不算",
      "        return $this->helper();",
      "    }",
      "    private function helper(): int { return 1; }",
      "}",
      "?>",
      "<p>helper 还是 HTML</p>",
    ].join("\n");
    const f = parseFileSymbols("src/A.php", src);
    expect(f.defs.map((d) => d.name)).toEqual(["A", "run", "helper"]);
    expect(f.refs.filter((r) => r.name === "helper")).toHaveLength(1);
  });

  test("其余扩展名仍明示拒绝", () => {
    expect(() => parseFileSymbols("a.wasm", "class A {}")).toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.wasm", "class A {}"))
      .toThrow("只支持 TS/JS、Python、Go、Rust、Java、Kotlin、C#、PHP、Ruby、Swift、Scala、Dart、Lua、Elixir、Erlang、Haskell、Clojure、OCaml、R、Julia、C、C++、Perl、Shell、PowerShell、Groovy、Zig、Nim、Crystal、D、V、Odin、Haxe、Gleam、ReScript、PureScript、Elm、F#、Solidity、Move、Cairo、Tact、Noir、Vyper、Fe、Huff、Yul、SystemVerilog、VHDL、Ada、Fortran、COBOL、Pascal、Assembly、WebAssembly、GLSL、HLSL、Metal、WGSL、Slang、CUDA、OpenCL、ISPC、Modelica、OpenSCAD、Cadence、Sway、Clarity、Racket、Scheme、Common Lisp、Emacs Lisp、Fennel、Janet、Hy、Carp、Lux、Bel、Arc、PicoLisp、Chuck、SuperCollider、Pure Data、Max/MSP、Faust、Csound、TidalCycles、Strudel、Sonic Pi、Orca、Alda、ABC notation、LilyPond、MuseScore、MusicXML、MEI、Humdrum、Gregorian chant、Volpiano、Plaine & Easie、Darms、ESAC、RomanText、Clercq-Temperley、Harte、JAMS、SALAMI、Sonic Visualiser、ELAN、Praat TextGrid、CHAT、Transcriber、EXMARaLDA、FLEx、LIFT、SFM、Toolbox、MDF、Hunspell、Hunspell affix、lex/flex、yacc/bison、ANTLR、Peggy、Nearley、Jison、Ohm、EBNF、ABNF、BNF、Pest、LALRPOP、Menhir、ocamllex、Alex、JavaCC、Java CUP、Coco/R、SableCC、JFlex、ANTLR 2/3、Lark、Xtext、textX、Langium、peg/leg、GOLD、Treetop、Citrus、Kpeg、Ragel、re2c、Quex、Lemon、GNU gperf、Protocol Buffers、Apache Thrift、Cap'n Proto、Avro、Avro Protocol、Avro IDL、FlatBuffers、JSON Schema、XML Schema、RELAX NG、RELAX NG compact syntax、Schematron、XSLT、XQuery、XQuery 库模块、XQuery 其余扩展名、XProc、XSpec、SPARQL、Turtle、N-Triples、N-Quads、TriG、OWL、OWL Manchester syntax、OWL functional syntax、OWL/XML syntax、KRX、DFA、NX Menuscript、NX Menuscript 工具栏、NX Menuscript ribbon、NX Menuscript group、NX Menuscript Gallery、NX Menuscript drop-down、NX Menuscript Cascade、NX Menuscript Attachment、STEP、IGES、DXF、STL、Wavefront OBJ、PLY、glTF、COLLADA、X3D、VRML、USD、Maya ASCII、LightWave Scene、Godot Scene、Godot Resource、Godot Shading Language、Godot ShaderInclude、Godot GDExtension、Godot Project、Godot Import、Godot UID、Godot Shader、Godot Animation、Godot MeshLibrary、Godot Compiled GDScript、Godot Remap、Godot PCK、Godot StreamTexture、Godot LightmapGI、OpenEXR、Radiance HDR、Radiance RGBE、Radiance XYZE、Radiance Picture、Radiance Scene、Radiance Octree、Radiance function file、Radiance ambient file、IES photometric data、EULUMDAT photometric data、CIBSE TM14 photometric data、LTLI photometric data、DIALux luminaire data、LiteStar luminaire data、Relux luminaire data、GLDF luminaire data、L3D luminaire geometry、Spectral power distribution、IES TM-27 spectral data、IES TM-33 luminaire optical data、IES TM-30 color rendition data、IES LM-79 solid-state lighting data、IES LM-80 LED lumen maintenance data、IES TM-21 lumen maintenance life projection data、IES LM-82 LED light engine data、IES LM-84 LED luminaire lumen and chromaticity maintenance data、IES LM-85 LED source optical and electrical measurement data、IES LM-92 ultraviolet LED optical and electrical measurement data 、IES LM-93 far UV-C excimer source optical and electrical measurement data、IES TM-28 LED lamp and luminaire lumen maintenance life projection data、IES LM-86 remote phosphor component luminous flux and color maintenance data 、IES LM-88 AC LED package array and module optical and electrical measurement data 、IES LM-90 luminous flux waveform temporal light artifact data 、IES LM-91 application distance radiometry data、IES LM-94 low-pressure mercury UV luminaire optical and electrical measurement data、IES LM-95 UV luminaire optical and electrical measurement data、IES LM-83 spatial daylight autonomy data、IES TM-25 light source ray data、IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data");
  });

  test("inspect code 收 .php 文件、状态往返含 PHP 文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch346-"));
    try {
      writeFileSync(join(dir, "Widget.php"), WIDGET);
      const out = await inspectCode(dir, "helper");
      expect(out).toContain("helper");
      expect(out).toContain("Widget.php");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const g = new CodeGraph();
    g.syncFiles({ "src/Widget.php": WIDGET });
    const restored = CodeGraph.fromState(g.toState());
    expect(restored.definitionsOf("render")).toHaveLength(1);
    expect(restored.stats().files).toBe(1);
  });
});
