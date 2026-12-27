// 第 795 批守卫：代码图谱跨语言第四百零五步 IFC Industry
// Foundation Classes building information exchange data
// （.ifc，本地假仓库，为 IFC 建筑信息交换文件的数据
// 保守形；IFC 是 buildingSMART 维护、ISO 16739 著录的
// 开放 BIM 建筑信息交换 schema，常用编码为 STEP
// Part 21（ISO 10303-21）纯文本形，首行
// ISO-10303-21;、HEADER 节 FILE_SCHEMA 著录版本、
// DATA 节逐行编号实体实例，文件以 .ifc 保存；
// 未核实官方 schema 全文细节，不臆测官方 schema，
// 元素名自拟；真实二进制含 NUL 只登记基名，本解析不
// 解码，只对文本形保守登记；拒绝探针轮换到 .bcf（BCF
// BIM Collaboration Format 建筑信息协作文件真实
// 存在，待后续顺延解析；.dlx 已有 menuscript 夹具
// 命中未选））。
// 覆盖：IFC/IfcBuildingData/IndustryFoundationClasses 根或
// 特征元素加已知建筑信息数据元素至少三数值特征
// 门控、基名剥 .ifc 按 function、Manufacturer/
// Laboratory/DocumentCreator/建筑信息软件与数据库元素
// 首词 class、CatalogNumber/UniqueIdentifier/
// ReportNumber/ModelNumber 首词 const、元素值其余
// 标识符引用、文件名形词 external 导入边与主干引用、
// 通用名引用侧不计/与基名同名照计、同名引用只首个、
// 无特征或无 ASCII 定义只基名且引用与导入边丢弃、
// 混 NUL 只基名、损坏/任意文本/空/CRLF/BOM/截断
// 容忍、纯数字基名不登记、大写 .IFC 与连字符基名
// 照收、跨文件引用不断链、状态往返、inspect code 收
// .ifc、.bcf（BCF 建筑信息协作文件形，.bcf 真实
// 存在）与通用 .txt 拒绝、.gd 仍拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿建筑信息交换量自拟
// （Header/ExchangeTools/IfcBuildingData；真实 IFC 为
// STEP Part 21 文本形，夹具为文本形、不臆测官方 schema）。
const MAIN = [
  "ISO-10303-21;", "<IFC>", "  <Header>",
  "    <Manufacturer>AcmeLighting lighting_curve</Manufacturer>",
  "    <CatalogNumber>IFC100 rev_a</CatalogNumber>",
  "    <ModelNumber>Ifc100 sample_curve</ModelNumber>",
  "    <Description>CityLighting conflict_curve</Description>",
  "    <Laboratory>BrightLab gbxml_dataset</Laboratory>",
  "    <ReportNumber>RPT2026 partner.ifc data.dat</ReportNumber>",
  "    <DocumentCreator>LightingDocs creator_case</DocumentCreator>",
  "    <UniqueIdentifier>UID2026 uid_case</UniqueIdentifier>",
  "  </Header>", "  <ExchangeTools>",
  "    <IfcSoftware>LightingPro pro_case</IfcSoftware>",
  "    <IfcDatabase>LightingBase base_case</IfcDatabase>",
  "    <IfcEditor>IfcDesk editor_case</IfcEditor>",
  "  </ExchangeTools>", "  <IfcBuildingData>",
  "    <SiteCount>2</SiteCount>",
  "    <SpaceCount>3</SpaceCount>",
  "    <WallCount>12</WallCount>", "    <WindowCount>48</WindowCount>",
  "    <ElementCount>20</ElementCount>", "    <AverageIlluminance>500</MinimumIlluminance>",
  "  </IfcBuildingData>", "</IFC>",
].join("\n") + "\n";

const SINGLE = [
  "<IFC>",
  "<Header><Manufacturer>SoloLighting single_class</Manufacturer></Header>",
  "<IfcBuildingData>",
  "<SiteCount>2</SiteCount>",
  "<SpaceCount>3</SpaceCount>",
  "<WallCount>12</WallCount>",
  "</IfcBuildingData>",
  "</IFC>",
].join("\n") + "\n";

const REJECTION_TAIL = "IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch795 code graph IFC Industry Foundation Classes building information exchange data", () => {
  test("基名 function、元素定义分档、引用与文件导入边", () => {
    const f = parseFileSymbols("geo/project.ifc", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["project", "function", 1, true],
        ["AcmeLighting", "class", 4, true],
        ["IFC100", "const", 5, true],
        ["Ifc100", "const", 6, true],
        ["BrightLab", "class", 8, true],
        ["RPT2026", "const", 9, true],
        ["LightingDocs", "class", 10, true],
        ["UID2026", "const", 11, true],
        ["LightingPro", "class", 14, true],
        ["LightingBase", "class", 15, true],
        ["IfcDesk", "class", 16, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.call, r.enclosing]))
      .toEqual([
        ["lighting_curve", false, "project"],
        ["rev_a", false, "project"],
        ["sample_curve", false, "project"],
        ["CityLighting", false, "project"],
        ["conflict_curve", false, "project"],
        ["gbxml_dataset", false, "project"],
        ["partner", false, "project"],
        ["creator_case", false, "project"],
        ["uid_case", false, "project"],
        ["pro_case", false, "project"],
        ["base_case", false, "project"],
        ["editor_case", false, "project"],
      ]);
    expect(f.imports.map((i) => [
      i.specifier, i.external, i.resolvedFile,
      i.names.map((n) => n.imported),
    ])).toEqual([
      ["partner.ifc", true, null, ["partner"]],
      ["data.dat", true, null, []],
    ]);
  });

  test("通用名引用不计、与基名同名照计、同名引用只首个", () => {
    const f = parseFileSymbols("geo/generic.ifc", [
      "<IFC><Header>",
      "<Manufacturer>IfcPro2 ifc IFC Header Admin IfcBuildingData SiteCount SpaceCount site building storey wall door window space element property classification industry foundation classes bim custom_gain custom_gain icon main</Manufacturer>",
      "</Header><IfcBuildingData>",
      "<SiteCount>2</SiteCount><SpaceCount>3</SpaceCount><WallCount>12</WallCount>",
      "</IfcBuildingData></IFC>",
    ].join("\n"));
    expect(f.refs.map((r) => r.name)).toEqual([
      "custom_gain",
    ]);
    const named = parseFileSymbols("geo/lighting.ifc", [
      "<IFC><Header>",
      "<Manufacturer>lighting</Manufacturer>",
      "<Description>lighting other_gain</Description>",
      "</Header><IfcBuildingData>",
      "<SiteCount>2</SiteCount><SpaceCount>3</SpaceCount><WallCount>12</WallCount>",
      "</IfcBuildingData></IFC>",
    ].join("\n"));
    expect(named.defs.map((d) => d.name)).toEqual(["lighting"]);
    expect(named.refs.map((r) => r.name)).toEqual([
      "lighting", "other_gain",
    ]);
  });

  test("无特征只基名、引用与导入边丢弃；空与任意文本容忍", () => {
    for (const [name, source] of [
      ["ghost", "hello world\nthis is not lighting data\n"],
      ["dataonly", "<SiteCount>2</SiteCount>\n"],
      ["shortdata", SINGLE.replace("<SpaceCount>3</SpaceCount>", "").replace("<WallCount>12</WallCount>", "")],
      ["nodef", "<IFC><Header><Description>partner.ifc</Description></Header><IfcBuildingData><SiteCount>2</SiteCount><SpaceCount>3</SpaceCount><WallCount>12</WallCount></IfcBuildingData></IFC>"],
      ["empty", ""],
      ["nulcase", SINGLE.replace("SoloLighting", "SoloLighting\u0000")],
    ] as const) {
      const f = parseFileSymbols(`geo/${name}.ifc`, source);
      expect(f.defs.map((d) => d.name)).toEqual([name]);
      expect(f.refs).toEqual([]);
      expect(f.imports).toEqual([]);
    }
    const head = parseFileSymbols("geo/head.ifc", SINGLE);
    expect(head.defs.map((d) => d.name)).toEqual([
      "head", "SoloLighting",
    ]);
    expect(head.refs.map((r) => r.name)).toEqual([
      "single_class",
    ]);
    const alta = parseFileSymbols("geo/alta.ifc",
      SINGLE.replaceAll("IFC", "IndustryFoundationClasses"));
    expect(alta.defs.map((d) => d.name)).toEqual([
      "alta", "SoloLighting",
    ]);
    const altb = parseFileSymbols("geo/altb.ifc",
      SINGLE.replaceAll("IfcBuildingData", "BuildingInformationExchangeData")
        .replaceAll("IFC", "ReportData"));
    expect(altb.defs.map((d) => d.name)).toEqual([
      "altb", "SoloLighting",
    ]);
    const altc = parseFileSymbols("geo/altc.ifc",
      SINGLE.replaceAll("IFC", "ReportData"));
    expect(altc.defs.map((d) => d.name)).toEqual([
      "altc", "SoloLighting",
    ]);
  });

  test("损坏/截断/CRLF/BOM 容忍，数字基名、大写与连字符", () => {
    const bom = parseFileSymbols("geo/bom_case.ifc",
      "\uFEFF" + MAIN.replaceAll("\n", "\r\n"));
    expect(bom.defs.map((d) => d.name)).toContain("bom_case");
    expect(bom.refs.map((r) => r.name)).toContain("lighting_curve");
    expect(bom.imports.map((i) => i.specifier))
      .toContain("partner.ifc");
    const truncated = parseFileSymbols("geo/trunc.ifc",
      SINGLE + "<SiteCount>2");
    expect(truncated.defs.map((d) => d.name)).toEqual([
      "trunc", "SoloLighting",
    ]);
    expect(truncated.refs.map((r) => r.name)).toEqual([
      "single_class",
    ]);
    const numeric = parseFileSymbols("geo/123.ifc", SINGLE);
    expect(numeric.defs.map((d) => d.name)).toEqual([
      "SoloLighting",
    ]);
    expect(numeric.refs.map((r) => [r.name, r.enclosing]))
      .toEqual([["single_class", null]]);
    const upper = parseFileSymbols("geo/UPPER.IFC", SINGLE);
    expect(upper.defs[0]!.name).toBe("UPPER");
    const hyphen = parseFileSymbols("geo/my-project.ifc", SINGLE);
    expect(hyphen.defs[0]!.name).toBe("my-project");
    const layered = parseFileSymbols(
      "geo/area.dat.ifc", SINGLE);
    expect(layered.defs[0]!.name).toBe("area.dat");
  });

  test("跨文件引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("geo/project.ifc", MAIN);
    graph.upsertFile("geo/single.ifc", SINGLE);
    expect(graph.definitionsOf("project")
      .map((d) => d.file))
      .toEqual(["geo/project.ifc"]);
    expect(graph.referencesOf("lighting_curve")
      .map((r) => r.file))
      .toEqual(["geo/project.ifc"]);
    expect(graph.referencesOf("single_class")
      .map((r) => r.file)).toEqual(["geo/single.ifc"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("single")).toHaveLength(1);
    expect(restored.referencesOf("partner"))
      .toHaveLength(1);
  });

  test("散文短词/非 ASCII 不误报", () => {
    const f = parseFileSymbols("geo/flow.ifc", [
      "<IFC><Header>",
      "<Manufacturer>FlowPro hp caf\u00e9_value real_value</Manufacturer>",
      "<Description>hello world lighting notes</Description>",
      "</Header><IfcBuildingData>",
      "<SiteCount>2</SiteCount><SpaceCount>3</SpaceCount><WallCount>12</WallCount>",
      "</IfcBuildingData></IFC>",
    ].join("\n"));
    const names = [...f.defs, ...f.refs].map((d) => d.name);
    expect(names.some((n) => n.includes("caf"))).toBe(false);
    expect(f.refs.map((r) => r.name)).toContain("real_value");
    expect(f.refs.map((r) => r.name)).not.toContain("hp");
    expect(f.refs.map((r) => r.name)).toContain("hello");
    expect(f.refs.map((r) => r.name)).not.toContain("lighting");
    expect(f.refs.map((r) => r.name)).toContain("notes");
  });

  test("特殊形：重复 specifier 只首条、通用主干 names 为空、目录路径、.gbxml 引用", () => {
    const f = parseFileSymbols("geo/special.ifc", [
      "<IFC><Header>",
      "<Manufacturer>SpecialModel</Manufacturer>",
      "<Description>data/pack.ifc data/pack.ifc partner.ifc partner.gbxml data.dat</Description>",
      "</Header><IfcBuildingData>",
      "<SiteCount>2</SiteCount><SpaceCount>3</SpaceCount><WallCount>12</WallCount>",
      "</IfcBuildingData></IFC>",
    ].join("\n"));
    expect(f.imports.map((i) => [
      i.specifier, i.names.map((n) => n.imported),
    ])).toEqual([
      ["data/pack.ifc", ["pack"]],
      ["partner.ifc", ["partner"]],
      ["partner.gbxml", ["partner"]],
      ["data.dat", []],
    ]);
    expect(f.refs.map((r) => r.name)).toContain("pack");
    expect(f.refs.map((r) => r.name)).toContain("partner");
  });

  test("拒绝 .tifw 与 .txt，文案含 IFC Industry Foundation Classes building information exchange data，inspect code 收 .ifc", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION_TAIL);
    expect(() => parseFileSymbols("a.gd", MAIN))
      .toThrow(CodeGraphError);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch795-"));
    try {
      mkdirSync(join(dir, "geo"), { recursive: true });
      writeFileSync(join(dir, "geo", "project.ifc"), MAIN);
      writeFileSync(join(dir, "geo", "single.ifc"), SINGLE);
      expect(await inspectCode(dir, "project"))
        .toContain("project");
      expect(await inspectCode(dir, "lighting_curve"))
        .toContain("lighting_curve");
      expect(await inspectCode(dir, "single"))
        .toContain("single");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
