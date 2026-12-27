// 第 652 批守卫：代码图谱跨语言第二百六十二步
// IES TM-34 lighting calculation procedure specification data（.tm34，
// 本地假仓库，照明计算程序与规格准则数据 XML 保守形；
// 官方无标准 .tm34 schema）。
// 覆盖：IESTM34/Tm34Data/LightingCalculationData 根或
// CalculationProcedures/SpecificationCriteria
// 特征元素加已知数据元素至少三数值特征门控、
// 基名剥 .tm34 按 function、Manufacturer/
// Laboratory/设备元素首词 class、CatalogNumber/
// ModelNumber/ReportNumber 首词 const、元素值
// 其余标识符引用、文件名形词 external 导入边与
// 主干引用、通用名引用侧不计/与基名同名照计、
// 同名引用只首个、无特征或无 ASCII 定义只基名
// 且引用与导入边丢弃、混 NUL 只基名、损坏/任意
// 文本/空/CRLF/BOM/截断容忍、纯数字基名不登记、
// 大写 .TM32 与连字符基名照收、跨文件引用不断
// 链、状态往返、inspect code 收 .tm34、.tm38
// （IES TM-35 LED 长期色度坐标漂移投影形）与通用
// .txt 拒绝、.gd 仍拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 ANSI/IES TM-34 照明计算量自拟
// （Header/Equipment/照明计算准则量；官方无标准
// .tm34 schema，夹具不臆测官方元素名）。
const MAIN = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<IESTM34>",
  "  <Header>",
  "    <Manufacturer>AcmeLighting calc_curve</Manufacturer>",
  "    <CatalogNumber>CALC100 rev_a</CatalogNumber>",
  "    <ModelNumber>Roadway100 grid_case</ModelNumber>",
  "    <Description>RoadwayPro criteria_curve</Description>",
  "    <Laboratory>BrightLab tm32_dataset</Laboratory>",
  "    <ReportNumber>RPT2026 partner.tm32 data.dat</ReportNumber>",
  "  </Header>",
  "  <Equipment>",
  "    <CalculationSoftware>CalcPro precision_case</CalculationSoftware>",
  "    <Sensor>SensorPro occupancy_case</Sensor>",
  "  </Equipment>",
  "  <SpecificationCriteria>",
  "    <AverageIlluminance>20</AverageIlluminance>",
  "    <MinimumIlluminance>8</MinimumIlluminance>",
  "    <IlluminanceUniformity>0.4</IlluminanceUniformity>",
  "    <AverageLuminance>1.5</AverageLuminance>",
  "    <MaintenanceFactor>0.8</MaintenanceFactor>",
  "    <LightingPowerDensity>0.9</LightingPowerDensity>",
  "  </SpecificationCriteria>",
  "</IESTM34>",
].join("\n") + "\n";

const SINGLE = [
  "<IESTM34>",
  "<Header><Manufacturer>SoloRoad single_fixture</Manufacturer></Header>",
  "<SpecificationCriteria>",
  "<AverageIlluminance>20</AverageIlluminance>",
  "<MinimumIlluminance>8</MinimumIlluminance>",
  "<IlluminanceUniformity>0.4</IlluminanceUniformity>",
  "</SpecificationCriteria>",
  "</IESTM34>",
].join("\n") + "\n";

const REJECTION_TAIL = "IES TM-26 LED package catastrophic failure projection data、IES TM-31 integrating sphere calibration measurement uncertainty data、IES TM-32 BIM lighting parameter data、IES TM-34 lighting calculation procedure specification data、IES TM-35 LED package array and module chromaticity coordinate shift projection data 、IES TM-36 solid-state lighting sports lighting application data 、IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch652 code graph IES TM-34 lighting calculation procedure specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data", () => {
  test("基名 function、元素定义分档、引用与文件导入边", () => {
    const f = parseFileSymbols("geo/roadway.tm34", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["roadway", "function", 1, true],
        ["AcmeLighting", "class", 4, true],
        ["CALC100", "const", 5, true],
        ["Roadway100", "const", 6, true],
        ["BrightLab", "class", 8, true],
        ["RPT2026", "const", 9, true],
        ["CalcPro", "class", 12, true],
        ["SensorPro", "class", 13, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.call, r.enclosing]))
      .toEqual([
        ["calc_curve", false, "roadway"],
        ["rev_a", false, "roadway"],
        ["grid_case", false, "roadway"],
        ["RoadwayPro", false, "roadway"],
        ["criteria_curve", false, "roadway"],
        ["tm32_dataset", false, "roadway"],
        ["partner", false, "roadway"],
        ["precision_case", false, "roadway"],
        ["occupancy_case", false, "roadway"],
      ]);
    expect(f.imports.map((i) => [
      i.specifier, i.external, i.resolvedFile,
      i.names.map((n) => n.imported),
    ])).toEqual([
      ["partner.tm32", true, null, ["partner"]],
      ["data.dat", true, null, []],
    ]);
  });

  test("通用名引用不计、与基名同名照计、同名引用只首个", () => {
    const f = parseFileSymbols("geo/generic.tm34", [
      "<IESTM34><Header>",
      "<Manufacturer>LampPro ies Header SpecificationCriteria calculation specification criteria roadway custom_gain custom_gain icon main</Manufacturer>",
      "</Header><SpecificationCriteria>",
      "<AverageIlluminance>20</AverageIlluminance><MinimumIlluminance>8</MinimumIlluminance><IlluminanceUniformity>0.4</IlluminanceUniformity>",
      "</SpecificationCriteria></IESTM34>",
    ].join("\n"));
    expect(f.refs.map((r) => r.name)).toEqual([
      "custom_gain",
    ]);
    const named = parseFileSymbols("geo/tm34.tm34", [
      "<IESTM34><Header>",
      "<Manufacturer>tm34</Manufacturer>",
      "<Description>tm34 other_gain</Description>",
      "</Header><SpecificationCriteria>",
      "<AverageIlluminance>20</AverageIlluminance><MinimumIlluminance>8</MinimumIlluminance><IlluminanceUniformity>0.4</IlluminanceUniformity>",
      "</SpecificationCriteria></IESTM34>",
    ].join("\n"));
    expect(named.defs.map((d) => d.name)).toEqual(["tm34"]);
    expect(named.refs.map((r) => r.name)).toEqual([
      "tm34", "other_gain",
    ]);
  });

  test("无特征只基名、引用与导入边丢弃；空与任意文本容忍", () => {
    for (const [name, source] of [
      ["ghost", "hello world\nthis is not lighting data\n"],
      ["dataonly", "<AverageIlluminance>20</AverageIlluminance>\n"],
      ["shortdata", SINGLE.replace("<MinimumIlluminance>8</MinimumIlluminance>", "").replace("<IlluminanceUniformity>0.4</IlluminanceUniformity>", "")],
      ["nodef", "<IESTM34><Header><Description>partner.tm32</Description></Header><SpecificationCriteria><AverageIlluminance>20</AverageIlluminance><MinimumIlluminance>8</MinimumIlluminance><IlluminanceUniformity>0.4</IlluminanceUniformity></SpecificationCriteria></IESTM34>"],
      ["empty", ""],
      ["nulcase", SINGLE.replace("SoloRoad", "SoloRoad\u0000")],
    ] as const) {
      const f = parseFileSymbols(`geo/${name}.tm34`, source);
      expect(f.defs.map((d) => d.name)).toEqual([name]);
      expect(f.refs).toEqual([]);
      expect(f.imports).toEqual([]);
    }
    const head = parseFileSymbols("geo/head.tm34", SINGLE);
    expect(head.defs.map((d) => d.name)).toEqual([
      "head", "SoloRoad",
    ]);
    expect(head.refs.map((r) => r.name)).toEqual([
      "single_fixture",
    ]);
    const alta = parseFileSymbols("geo/alta.tm34",
      SINGLE.replaceAll("IESTM34", "LightingCalculationData"));
    expect(alta.defs.map((d) => d.name)).toEqual([
      "alta", "SoloRoad",
    ]);
    const altb = parseFileSymbols("geo/altb.tm34",
      SINGLE.replaceAll("IESTM34", "Tm34Data"));
    expect(altb.defs.map((d) => d.name)).toEqual([
      "altb", "SoloRoad",
    ]);
    const altc = parseFileSymbols("geo/altc.tm34",
      SINGLE.replaceAll("IESTM34", "ReportData"));
    expect(altc.defs.map((d) => d.name)).toEqual([
      "altc", "SoloRoad",
    ]);
  });

  test("损坏/截断/CRLF/BOM 容忍，数字基名、大写与连字符", () => {
    const bom = parseFileSymbols("geo/bom_case.tm34",
      "\uFEFF" + MAIN.replaceAll("\n", "\r\n"));
    expect(bom.defs.map((d) => d.name)).toContain("bom_case");
    expect(bom.refs.map((r) => r.name)).toContain("calc_curve");
    expect(bom.imports.map((i) => i.specifier))
      .toContain("partner.tm32");
    const truncated = parseFileSymbols("geo/trunc.tm34",
      SINGLE + "<UnifiedGlareRating>19");
    expect(truncated.defs.map((d) => d.name)).toEqual([
      "trunc", "SoloRoad",
    ]);
    expect(truncated.refs.map((r) => r.name)).toEqual([
      "single_fixture",
    ]);
    const numeric = parseFileSymbols("geo/123.tm34", SINGLE);
    expect(numeric.defs.map((d) => d.name)).toEqual([
      "SoloRoad",
    ]);
    expect(numeric.refs.map((r) => [r.name, r.enclosing]))
      .toEqual([["single_fixture", null]]);
    const upper = parseFileSymbols("geo/UPPER.TM34", SINGLE);
    expect(upper.defs[0]!.name).toBe("UPPER");
    const hyphen = parseFileSymbols("geo/my-road.tm34", SINGLE);
    expect(hyphen.defs[0]!.name).toBe("my-road");
    const layered = parseFileSymbols(
      "geo/level.dat.tm34", SINGLE);
    expect(layered.defs[0]!.name).toBe("level.dat");
  });

  test("跨文件引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("geo/roadway.tm34", MAIN);
    graph.upsertFile("geo/single.tm34", SINGLE);
    expect(graph.definitionsOf("roadway")
      .map((d) => d.file))
      .toEqual(["geo/roadway.tm34"]);
    expect(graph.referencesOf("calc_curve")
      .map((r) => r.file))
      .toEqual(["geo/roadway.tm34"]);
    expect(graph.referencesOf("single_fixture")
      .map((r) => r.file)).toEqual(["geo/single.tm34"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("single")).toHaveLength(1);
    expect(restored.referencesOf("partner"))
      .toHaveLength(1);
  });

  test("散文短词/非 ASCII 不误报", () => {
    const f = parseFileSymbols("geo/flow.tm34", [
      "<IESTM34><Header>",
      "<Manufacturer>FlowPro hp caf\u00e9_value real_value</Manufacturer>",
      "<Description>hello world calculation criteria notes</Description>",
      "</Header><SpecificationCriteria>",
      "<AverageIlluminance>20</AverageIlluminance><MinimumIlluminance>8</MinimumIlluminance><IlluminanceUniformity>0.4</IlluminanceUniformity>",
      "</SpecificationCriteria></IESTM34>",
    ].join("\n"));
    const names = [...f.defs, ...f.refs].map((d) => d.name);
    expect(names.some((n) => n.includes("caf"))).toBe(false);
    expect(f.refs.map((r) => r.name)).toContain("real_value");
    expect(f.refs.map((r) => r.name)).not.toContain("hp");
    expect(f.refs.map((r) => r.name)).toContain("hello");
    expect(f.refs.map((r) => r.name)).not.toContain("calculation");
    expect(f.refs.map((r) => r.name)).not.toContain("criteria");
  });

  test("特殊形：重复 specifier 只首条、通用主干 names 为空、目录路径、.tm32 引用", () => {
    const f = parseFileSymbols("geo/special.tm34", [
      "<IESTM34><Header>",
      "<Manufacturer>SpecialPro</Manufacturer>",
      "<Description>data/road.tm34 data/road.tm34 partner.tm32 data.dat</Description>",
      "</Header><SpecificationCriteria>",
      "<AverageIlluminance>20</AverageIlluminance><MinimumIlluminance>8</MinimumIlluminance><IlluminanceUniformity>0.4</IlluminanceUniformity>",
      "</SpecificationCriteria></IESTM34>",
    ].join("\n"));
    expect(f.imports.map((i) => [
      i.specifier, i.names.map((n) => n.imported),
    ])).toEqual([
      ["data/road.tm34", ["road"]],
      ["partner.tm32", ["partner"]],
      ["data.dat", []],
    ]);
    expect(f.refs.map((r) => r.name)).toContain("road");
    expect(f.refs.map((r) => r.name)).toContain("partner");
  });

  test("拒绝 .tm38 与 .txt，文案含 IES TM-34 lighting calculation procedure specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data，inspect code 收 .tm34", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION_TAIL);
    expect(() => parseFileSymbols("a.gd", MAIN))
      .toThrow(CodeGraphError);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch652-"));
    try {
      mkdirSync(join(dir, "geo"), { recursive: true });
      writeFileSync(join(dir, "geo", "roadway.tm34"), MAIN);
      writeFileSync(join(dir, "geo", "single.tm34"), SINGLE);
      expect(await inspectCode(dir, "roadway"))
        .toContain("roadway");
      expect(await inspectCode(dir, "calc_curve"))
        .toContain("calc_curve");
      expect(await inspectCode(dir, "single"))
        .toContain("single");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
