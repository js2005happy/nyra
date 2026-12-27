// 第 790 批守卫：代码图谱跨语言第四百步 IES DG-29
// lighting and control systems commissioning process
// design guide data（.dg29，本地假仓库，为照明与控制
// 系统调试过程设计指南的数据保守形；IES DG-29-11
// 《The Commissioning Process Applied to Lighting and
// Control Systems》真实存在（2011 年 IES 版权、照明
// 调试委员会编制、2011 年 6 月 6 日 IES 董事会批准为
// IES 交易文件，ISBN 978-0-87995-255-6，后由 LP-8-20
// 取代整合）；DG-29 是设计指南文件、不是数据传输格式
// 标准，未核实有官方 .dg29 文件扩展名或官方 XML
// schema，.dg29 只是按标准编号的同族探针形，不臆测
// 官方扩展名，元素名自拟、不臆测官方 schema；拒绝
// 探针轮换到 .dg31（IES DG-31-18《Core Sunlighting
// for Buildings》建筑核心采光设计指南真实存在，待
// 后续顺延解析），DG-24、DG-27、DG-30、DG-32 及
// 以后、DG-5 至 DG-9、DG-11 至 DG-17 未核实跳号
// 不取用）。
// 覆盖：IESDG29/DG29Data/LightingCommissioningData
// 根或特征元素加已知数据元素至少三数值特征门控、
// 基名剥 .dg29 按 function、Manufacturer/Laboratory/
// DocumentCreator/照明调试软件与数据库元素首词
// class、CatalogNumber/UniqueIdentifier/
// ReportNumber/ModelNumber 首词 const、元素值其余
// 标识符引用、文件名形词 external 导入边与主干
// 引用、通用名引用侧不计/与基名同名照计、同名
// 引用只首个、无特征或无 ASCII 定义只基名且引用
// 与导入边丢弃、混 NUL 只基名、损坏/任意文本/空/
// CRLF/BOM/截断容忍、纯数字基名不登记、大写 .DG29
// 与连字符基名照收、跨文件引用不断链、状态往返、
// inspect code 收 .dg29、.dg31（IES DG-31 建筑核心
// 采光设计指南形，IES DG-31 真实存在）与通用
// .txt 拒绝、.gd 仍拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿照明调试设计量自拟
// （Header/CommissioningTools/LightingCommissioningData；
// .dg29 不是官方扩展名，夹具不臆测官方 schema）。
const MAIN = [
  '<?xml version="1.0" encoding="UTF-8"?>', "<IESDG29>", "  <Header>",
  "    <Manufacturer>AcmeCommissioning commissioning_curve</Manufacturer>",
  "    <CatalogNumber>CX100 rev_a</CatalogNumber>",
  "    <ModelNumber>Commissioning100 sample_curve</ModelNumber>",
  "    <Description>CityCommissioning conflict_curve</Description>",
  "    <Laboratory>BrightLab dg28_dataset</Laboratory>",
  "    <ReportNumber>RPT2026 partner.dg29 data.dat</ReportNumber>",
  "    <DocumentCreator>CommissioningDocs creator_case</DocumentCreator>",
  "    <UniqueIdentifier>UID2026 uid_case</UniqueIdentifier>",
  "  </Header>", "  <CommissioningTools>",
  "    <LightingCommissioningSoftware>CommissioningPro pro_case</LightingCommissioningSoftware>",
  "    <LightingCommissioningDatabase>CommissioningBase base_case</LightingCommissioningDatabase>",
  "    <LightingCommissioningEditor>CxEditor editor_case</LightingCommissioningEditor>",
  "  </CommissioningTools>", "  <LightingCommissioningData>",
  "    <CommissioningPhaseCount>4</CommissioningPhaseCount>",
  "    <FunctionalTestCount>17</FunctionalTestCount>",
  "    <ChecklistItemCount>4</ChecklistItemCount>", "    <LuminaireCount>36</LuminaireCount>",
  "    <ZoneCount>8</ZoneCount>", "    <MaintenanceFactor>8</UniformityRatio>",
  "  </LightingCommissioningData>", "</IESDG29>",
].join("\n") + "\n";

const SINGLE = [
  "<IESDG29>",
  "<Header><Manufacturer>SoloCommissioning single_class</Manufacturer></Header>",
  "<LightingCommissioningData>",
  "<CommissioningPhaseCount>4</CommissioningPhaseCount>",
  "<FunctionalTestCount>17</FunctionalTestCount>",
  "<ChecklistItemCount>4</ChecklistItemCount>",
  "</LightingCommissioningData>",
  "</IESDG29>",
].join("\n") + "\n";

const REJECTION_TAIL = "IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch790 code graph IES DG-29 lighting and control systems commissioning process design guide data", () => {
  test("基名 function、元素定义分档、引用与文件导入边", () => {
    const f = parseFileSymbols("geo/commissioning.dg29", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["commissioning", "function", 1, true],
        ["AcmeCommissioning", "class", 4, true],
        ["CX100", "const", 5, true],
        ["Commissioning100", "const", 6, true],
        ["BrightLab", "class", 8, true],
        ["RPT2026", "const", 9, true],
        ["CommissioningDocs", "class", 10, true],
        ["UID2026", "const", 11, true],
        ["CommissioningPro", "class", 14, true],
        ["CommissioningBase", "class", 15, true],
        ["CxEditor", "class", 16, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.call, r.enclosing]))
      .toEqual([
        ["commissioning_curve", false, "commissioning"],
        ["rev_a", false, "commissioning"],
        ["sample_curve", false, "commissioning"],
        ["CityCommissioning", false, "commissioning"],
        ["conflict_curve", false, "commissioning"],
        ["dg28_dataset", false, "commissioning"],
        ["partner", false, "commissioning"],
        ["creator_case", false, "commissioning"],
        ["uid_case", false, "commissioning"],
        ["pro_case", false, "commissioning"],
        ["base_case", false, "commissioning"],
        ["editor_case", false, "commissioning"],
      ]);
    expect(f.imports.map((i) => [
      i.specifier, i.external, i.resolvedFile,
      i.names.map((n) => n.imported),
    ])).toEqual([
      ["partner.dg29", true, null, ["partner"]],
      ["data.dat", true, null, []],
    ]);
  });

  test("通用名引用不计、与基名同名照计、同名引用只首个", () => {
    const f = parseFileSymbols("geo/generic.dg29", [
      "<IESDG29><Header>",
      "<Manufacturer>CxPro2 ies Header Admin LightingCommissioningData CommissioningPhaseCount FunctionalTestCount commissioning lighting control sensor dimming daylight occupancy checklist testing verification training design custom_gain custom_gain icon main</Manufacturer>",
      "</Header><LightingCommissioningData>",
      "<CommissioningPhaseCount>4</CommissioningPhaseCount><FunctionalTestCount>17</FunctionalTestCount><ChecklistItemCount>4</ChecklistItemCount>",
      "</LightingCommissioningData></IESDG29>",
    ].join("\n"));
    expect(f.refs.map((r) => r.name)).toEqual([
      "custom_gain",
    ]);
    const named = parseFileSymbols("geo/commissioning.dg29", [
      "<IESDG29><Header>",
      "<Manufacturer>commissioning</Manufacturer>",
      "<Description>commissioning other_gain</Description>",
      "</Header><LightingCommissioningData>",
      "<CommissioningPhaseCount>4</CommissioningPhaseCount><FunctionalTestCount>17</FunctionalTestCount><ChecklistItemCount>4</ChecklistItemCount>",
      "</LightingCommissioningData></IESDG29>",
    ].join("\n"));
    expect(named.defs.map((d) => d.name)).toEqual(["commissioning"]);
    expect(named.refs.map((r) => r.name)).toEqual([
      "commissioning", "other_gain",
    ]);
  });

  test("无特征只基名、引用与导入边丢弃；空与任意文本容忍", () => {
    for (const [name, source] of [
      ["ghost", "hello world\nthis is not commissioning data\n"],
      ["dataonly", "<CommissioningPhaseCount>4</CommissioningPhaseCount>\n"],
      ["shortdata", SINGLE.replace("<FunctionalTestCount>17</FunctionalTestCount>", "").replace("<ChecklistItemCount>4</ChecklistItemCount>", "")],
      ["nodef", "<IESDG29><Header><Description>partner.dg29</Description></Header><LightingCommissioningData><CommissioningPhaseCount>4</CommissioningPhaseCount><FunctionalTestCount>17</FunctionalTestCount><ChecklistItemCount>4</ChecklistItemCount></LightingCommissioningData></IESDG29>"],
      ["empty", ""],
      ["nulcase", SINGLE.replace("SoloCommissioning", "SoloCommissioning\u0000")],
    ] as const) {
      const f = parseFileSymbols(`geo/${name}.dg29`, source);
      expect(f.defs.map((d) => d.name)).toEqual([name]);
      expect(f.refs).toEqual([]);
      expect(f.imports).toEqual([]);
    }
    const head = parseFileSymbols("geo/head.dg29", SINGLE);
    expect(head.defs.map((d) => d.name)).toEqual([
      "head", "SoloCommissioning",
    ]);
    expect(head.refs.map((r) => r.name)).toEqual([
      "single_class",
    ]);
    const alta = parseFileSymbols("geo/alta.dg29",
      SINGLE.replaceAll("IESDG29", "LightingCommissioningData"));
    expect(alta.defs.map((d) => d.name)).toEqual([
      "alta", "SoloCommissioning",
    ]);
    const altb = parseFileSymbols("geo/altb.dg29",
      SINGLE.replaceAll("IESDG29", "DG29Data"));
    expect(altb.defs.map((d) => d.name)).toEqual([
      "altb", "SoloCommissioning",
    ]);
    const altc = parseFileSymbols("geo/altc.dg29",
      SINGLE.replaceAll("IESDG29", "ReportData"));
    expect(altc.defs.map((d) => d.name)).toEqual([
      "altc", "SoloCommissioning",
    ]);
  });

  test("损坏/截断/CRLF/BOM 容忍，数字基名、大写与连字符", () => {
    const bom = parseFileSymbols("geo/bom_case.dg29",
      "\uFEFF" + MAIN.replaceAll("\n", "\r\n"));
    expect(bom.defs.map((d) => d.name)).toContain("bom_case");
    expect(bom.refs.map((r) => r.name)).toContain("commissioning_curve");
    expect(bom.imports.map((i) => i.specifier))
      .toContain("partner.dg29");
    const truncated = parseFileSymbols("geo/trunc.dg29",
      SINGLE + "<CommissioningPhaseCount>4");
    expect(truncated.defs.map((d) => d.name)).toEqual([
      "trunc", "SoloCommissioning",
    ]);
    expect(truncated.refs.map((r) => r.name)).toEqual([
      "single_class",
    ]);
    const numeric = parseFileSymbols("geo/123.dg29", SINGLE);
    expect(numeric.defs.map((d) => d.name)).toEqual([
      "SoloCommissioning",
    ]);
    expect(numeric.refs.map((r) => [r.name, r.enclosing]))
      .toEqual([["single_class", null]]);
    const upper = parseFileSymbols("geo/UPPER.DG29", SINGLE);
    expect(upper.defs[0]!.name).toBe("UPPER");
    const hyphen = parseFileSymbols("geo/my-commissioning.dg29", SINGLE);
    expect(hyphen.defs[0]!.name).toBe("my-commissioning");
    const layered = parseFileSymbols(
      "geo/area.dat.dg29", SINGLE);
    expect(layered.defs[0]!.name).toBe("area.dat");
  });

  test("跨文件引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("geo/commissioning.dg29", MAIN);
    graph.upsertFile("geo/single.dg29", SINGLE);
    expect(graph.definitionsOf("commissioning")
      .map((d) => d.file))
      .toEqual(["geo/commissioning.dg29"]);
    expect(graph.referencesOf("commissioning_curve")
      .map((r) => r.file))
      .toEqual(["geo/commissioning.dg29"]);
    expect(graph.referencesOf("single_class")
      .map((r) => r.file)).toEqual(["geo/single.dg29"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("single")).toHaveLength(1);
    expect(restored.referencesOf("partner"))
      .toHaveLength(1);
  });

  test("散文短词/非 ASCII 不误报", () => {
    const f = parseFileSymbols("geo/flow.dg29", [
      "<IESDG29><Header>",
      "<Manufacturer>FlowPro hp caf\u00e9_value real_value</Manufacturer>",
      "<Description>hello world commissioning notes</Description>",
      "</Header><LightingCommissioningData>",
      "<CommissioningPhaseCount>4</CommissioningPhaseCount><FunctionalTestCount>17</FunctionalTestCount><ChecklistItemCount>4</ChecklistItemCount>",
      "</LightingCommissioningData></IESDG29>",
    ].join("\n"));
    const names = [...f.defs, ...f.refs].map((d) => d.name);
    expect(names.some((n) => n.includes("caf"))).toBe(false);
    expect(f.refs.map((r) => r.name)).toContain("real_value");
    expect(f.refs.map((r) => r.name)).not.toContain("hp");
    expect(f.refs.map((r) => r.name)).toContain("hello");
    expect(f.refs.map((r) => r.name)).not.toContain("commissioning");
    expect(f.refs.map((r) => r.name)).toContain("notes");
  });

  test("特殊形：重复 specifier 只首条、通用主干 names 为空、目录路径、.dg28 引用", () => {
    const f = parseFileSymbols("geo/special.dg29", [
      "<IESDG29><Header>",
      "<Manufacturer>SpecialGreen</Manufacturer>",
      "<Description>data/pack.dg29 data/pack.dg29 partner.dg29 partner.dg28 data.dat</Description>",
      "</Header><LightingCommissioningData>",
      "<CommissioningPhaseCount>4</CommissioningPhaseCount><FunctionalTestCount>17</FunctionalTestCount><ChecklistItemCount>4</ChecklistItemCount>",
      "</LightingCommissioningData></IESDG29>",
    ].join("\n"));
    expect(f.imports.map((i) => [
      i.specifier, i.names.map((n) => n.imported),
    ])).toEqual([
      ["data/pack.dg29", ["pack"]],
      ["partner.dg29", ["partner"]],
      ["partner.dg28", ["partner"]],
      ["data.dat", []],
    ]);
    expect(f.refs.map((r) => r.name)).toContain("pack");
    expect(f.refs.map((r) => r.name)).toContain("partner");
  });

  test("拒绝 .tifw 与 .txt，文案含 IES DG-29 lighting and control systems commissioning process design guide data，inspect code 收 .dg29", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION_TAIL);
    expect(() => parseFileSymbols("a.gd", MAIN))
      .toThrow(CodeGraphError);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch790-"));
    try {
      mkdirSync(join(dir, "geo"), { recursive: true });
      writeFileSync(join(dir, "geo", "commissioning.dg29"), MAIN);
      writeFileSync(join(dir, "geo", "single.dg29"), SINGLE);
      expect(await inspectCode(dir, "commissioning"))
        .toContain("commissioning");
      expect(await inspectCode(dir, "commissioning_curve"))
        .toContain("commissioning_curve");
      expect(await inspectCode(dir, "single"))
        .toContain("single");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
