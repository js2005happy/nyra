// 第 811 批守卫：代码图谱跨语言第四百二十一步
// OSM o5c binary change geospatial exchange data
// （.o5c，本地假仓库，为 OSM o5c
// OpenStreetMap o5c 二进制变更地理数据文件的
// 数据保守形；.o5c 是 .o5c 的变更文件变体
// （osmconvert 生态），与 .o5c 同为二进制
// 流式数据集形（node/way/relation 数据集、
// varint 打包、delta 编码、字符串引用表），
// 另带变更信息（create/modify/delete 形
// 动作与版本/时间戳等变更元数据），供
// 增量更新与变更应用；未逐项核官方全文
// 与各工具变体细节，header 标记 o5c2 等
// 按文本形自拟保守形，计数与软件/概念类
// 元素名自拟，真实二进制不解码、混 NUL
// 只基名；拒绝探针轮换到 .mvt（Mapbox
// Vector Tile 矢量瓦片地理空间交换文件形，
// .mvt 真实存在、全仓精确匹配零占用、无
// 拒绝夹具占用，待后续顺延解析；.osc 已有
// os.osc 成员访问命中、.kml/.gpx 已有提及
// 命中、.wkt 已有属性访问命中、.dlx 已有
// menuscript 夹具命中、.gd 已被用作
// GDScript 拒绝用例未选））。
// 覆盖：OSM o5c/o5c2/OpenStreetMap/
// O5cData/O5cEntityData 标记加已知 OSM
// 变更实体交换数据元素至少三数值特征门控、
// 基名剥 .o5c 按 function、Manufacturer/
// Laboratory/DocumentCreator/OSM o5c 软件
// 与数据集、OSM o5c 类元素首词 class、
// CatalogNumber/UniqueIdentifier/
// ReportNumber/ModelNumber 首词 const、
// 元素值其余标识符引用、文件名形词
// external 导入边与主干引用、通用名引用
// 侧不计/与基名同名照计、同名引用只首个、
// 无特征或无 ASCII 定义只基名且引用与
// 导入边丢弃、混 NUL 只基名、损坏/任意
// 文本/空/CRLF/BOM/截断容忍、纯数字基名
// 不登记、大写 .O5C 与连字符基名照收、
// 跨文件引用不断链、状态往返、inspect
// code 收 .o5c、.mvt（Mapbox Vector Tile
// 矢量瓦片地理空间交换文件形，.mvt 真实
// 存在）与通用 .txt 拒绝、.gd 仍拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 OSM 变更实体交换量自拟
// （Header/ExchangeTools/O5cData；真实
// .o5c 为二进制流式变更数据集，夹具为
// 文本形、不臆测官方二进制布局全文）。
const MAIN = [
  "{",
  '  "type": "O5cDataset",',
  '  "format": "OSM o5c",',
  '  "metadata": [["name", "city"], ["format", "o5c"]],',
  '  "bbox": [0, 0, 10, 10],',
  '  "Header": {',
  '    "Manufacturer": "AcmeLighting lighting_curve",',
  '    "CatalogNumber": "ARC100 rev_a",',
  '    "ModelNumber": "O5c100 sample_curve",',
  '    "Description": "PackageLighting conflict_curve",',
  '    "Laboratory": "BrightLab shp_dataset",',
  '    "ReportNumber": "RPT2026 partner.o5c data.dat",',
  '    "DocumentCreator": "LightingDocs creator_case",',
  '    "UniqueIdentifier": "UID2026 uid_case"',
  "  },",
  '  "ExchangeTools": {',
  '    "O5cSoftware": "LightingPro pro_case",',
  '    "O5cDataset": "LightingBase base_case",',
  '    "O5cContainer": "ConceptDesk editor_case"',
  "  },",
  '  "transform": { "scale": [0.001, 0.001], "translate": [0, 0] },',
  '  "O5cData": {',
  '    "O5cNodeCount": 2,',
  '    "WayCount": 3,',
  '    "O5cRelationCount": 12,',
  '    "TagCount": 48',
  "  },",
  '  "elements": [["O5cEntityData", "O5cGeospatialData"]]',
  "}",
].join("\n") + "\n";

const SINGLE = [
  "{",
  '  "type": "O5cDataset",',
  '  "entryCount": 3,',
  '  "bbox": [0, 0, 10, 10],',
  '  "Header": { "Manufacturer": "SoloLighting single_class" },',
  '  "transform": { "scale": [0.001, 0.001], "translate": [0, 0] },',
  '  "O5cData": { "O5cNodeCount": 2, "WayCount": 3, "PrimitiveBlockCount": 12 },',
  '  "elements": [["O5cEntityData", "O5cGeospatialData"]]',
  "}",
].join("\n") + "\n";

const REJECTION_TAIL = "IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch811 code graph OSM o5c binary change geospatial exchange data", () => {
  test("基名 function、元素定义分档、引用与文件导入边", () => {
    const f = parseFileSymbols("geo/project.o5c", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["project", "function", 1, true],
        ["AcmeLighting", "class", 7, true],
        ["ARC100", "const", 8, true],
        ["O5c100", "const", 9, true],
        ["BrightLab", "class", 11, true],
        ["RPT2026", "const", 12, true],
        ["LightingDocs", "class", 13, true],
        ["UID2026", "const", 14, true],
        ["LightingPro", "class", 17, true],
        ["LightingBase", "class", 18, true],
        ["ConceptDesk", "class", 19, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.call, r.enclosing]))
      .toEqual([
        ["lighting_curve", false, "project"],
        ["rev_a", false, "project"],
        ["sample_curve", false, "project"],
        ["PackageLighting", false, "project"],
        ["conflict_curve", false, "project"],
        ["shp_dataset", false, "project"],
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
      ["partner.o5c", true, null, ["partner"]],
      ["data.dat", true, null, []],
    ]);
  });

  test("通用名引用不计、与基名同名照计、同名引用只首个", () => {
    const f = parseFileSymbols("geo/generic.o5c", [
      "{",
      '  "type": "O5cDataset",',
      '  "Header": { "Manufacturer": "O5cPro2 o5c O5C O5c change changes create modify delete created modified deleted creating modifying deleting O5cData O5cExchangeData O5cEntityData O5cGeospatialData O5cNodeCount o5cnodecount O5cWayCount o5cwaycount O5cRelationCount o5crelationcount ChangeCount changecount CreateCount createcount ModifyCount modifycount DeleteCount deletecount AverageEntitiesPerO5c averageentitiespero5c O5cSoftware o5csoftware O5cDataset o5cdataset O5cEditor o5ceditor O5cTool o5ctool O5cPlanner o5cplanner O5cCalculator o5ccalculator O5cChecker o5cchecker O5cLibrary o5clibrary O5cLibraryManager o5clibrarymanager O5cConsole o5cconsole O5cRack o5crack O5cContainer o5ccontainer O5cEntity o5centity O5cNode o5cnode O5cWay o5cway O5cRelation o5crelation O5cBounds o5cbounds O5cChangeset o5cchangeset O5cHeader o5cheader O5cSync o5csync O5cJump o5cjump O5cReset o5creset O5cChange o5cchange O5cCreate o5ccreate O5cModify o5cmodify O5cDelete o5cdelete o5m O5M O5m openstreetmap OpenStreetMap node way relation nodes ways relations tag tags member members bounds bound changeset changesets header dataset sync jump reset varint delta timestamp visible user uid lat lon role ref action highway building O5mData O5mExchangeData O5mEntityData O5mGeospatialData O5mNodeCount NodeCount O5mWayCount O5mRelationCount TagCount MemberCount BoundsCount ChangesetCount DatasetCount SyncCount JumpCount ResetCount AverageEntitiesPerO5m AverageNodesPerWay AverageMembersPerRelation AverageTagsPerEntity O5mSoftware O5mDataset O5mEditor O5mTool O5mPlanner O5mCalculator O5mChecker O5mLibrary O5mLibraryManager O5mConsole O5mRack O5mContainer OpenStreetMapSoftware O5mEntity O5mNode O5mWay O5mRelation O5mBounds O5mChangeset O5mHeader O5mSync O5mJump O5mReset osm OSM Osm openstreetmap OpenStreetMap node way relation nodes ways relations tag tags member members bounds bound changeset changesets generator version timestamp visible user uid lat lon minlat minlon maxlat maxlon role ref action highway building OsmData OsmExchangeData OsmEntityData OsmGeospatialData OsmNodeCount NodeCount OsmWayCount OsmRelationCount TagCount MemberCount BoundsCount AverageEntitiesPerOsm AverageNodesPerWay AverageMembersPerRelation OsmSoftware OsmDataset OsmEditor OsmTool OsmPlanner OsmCalculator OsmChecker OsmLibrary OsmLibraryManager OsmConsole OsmRack OsmContainer OpenStreetMapSoftware OsmEntity OsmNode OsmWay OsmRelation OsmBounds OsmChangeset pbf PBF Pbf osm OSM Osm openstreetmap OpenStreetMap OSMHeader OSMData blobheader BlobHeader blob Blob primitiveblock PrimitiveBlock primitivegroup PrimitiveGroup densenodes DenseNodes stringtable StringTable headerblock HeaderBlock fileblock node way relation nodes ways relations changeset granularity bbox transform scale translate coordinates Header Admin PbfData PbfNodeCount WayCount vector fgb FGB Fgb flatgeobuf FlatGeobuf header features feature geometry properties columns envelope crs spatial_index hilbert magic signature ends Point MultiPoint LineString MultiLineString Polygon MultiPolygon GeometryCollection Admin FgbData FeatureCount pmtiles PMTiles mbtiles MBTiles kmz KMZ kml bim custom_gain custom_gain icon main" },',
      '  "O5cData": { "O5cNodeCount": 2, "WayCount": 3, "PrimitiveBlockCount": 12 },',
      '  "elements": [["O5cEntityData", "O5cGeospatialData"]],',
      "}",
    ].join("\n"));
    expect(f.refs.map((r) => r.name)).toEqual([
      "custom_gain",
    ]);
    const named = parseFileSymbols("geo/lighting.o5c", [
      "{",
      '  "type": "O5cDataset",',
      '  "Header": { "Manufacturer": "lighting", "Description": "lighting other_gain" },',
      '  "O5cData": { "O5cNodeCount": 2, "WayCount": 3, "PrimitiveBlockCount": 12 },',
      '  "elements": [["O5cEntityData", "O5cGeospatialData"]]',
      "}",
    ].join("\n"));
    expect(named.defs.map((d) => d.name)).toEqual(["lighting"]);
    expect(named.refs.map((r) => r.name)).toEqual([
      "lighting", "other_gain",
    ]);
  });

  test("无特征只基名、引用与导入边丢弃；空与任意文本容忍", () => {
    for (const [name, source] of [
      ["ghost", "hello world\nthis is not lighting data\n"],
      ["dataonly", '{"O5cNodeCount": 2, "WayCount": 3, "O5cRelationCount": 12}\n'],
      ["shortdata", '{"type": "O5cDataset", "format": "OSM o5c", "Manufacturer": "SoloLighting single_class", "O5cNodeCount": 2}\n'],
      ["nodef", '{"type": "O5cDataset", "format": "OSM o5c", "Description": "partner.osm", "O5cData": {"O5cNodeCount": 2, "WayCount": 3, "O5cRelationCount": 12}, "elements": [["O5cEntityData", "O5cGeospatialData"]]}'],
      ["empty", ""],
      ["nulcase", SINGLE.replace("SoloLighting", "SoloLighting\u0000")],
    ] as const) {
      const f = parseFileSymbols(`geo/${name}.o5c`, source);
      expect(f.defs.map((d) => d.name)).toEqual([name]);
      expect(f.refs).toEqual([]);
      expect(f.imports).toEqual([]);
    }
    const head = parseFileSymbols("geo/head.o5c", SINGLE);
    expect(head.defs.map((d) => d.name)).toEqual([
      "head", "SoloLighting",
    ]);
    expect(head.refs.map((r) => r.name)).toEqual([
      "single_class",
    ]);
    const alta = parseFileSymbols("geo/alta.o5c",
      SINGLE.replaceAll("O5cDataset", "ReportContainer"));
    expect(alta.defs.map((d) => d.name)).toEqual([
      "alta", "SoloLighting",
    ]);
    const altb = parseFileSymbols("geo/altb.o5c",
      SINGLE.replaceAll("O5cDataset", "ReportContainer")
        .replaceAll("O5cData", "ReportData"));
    expect(altb.defs.map((d) => d.name)).toEqual([
      "altb", "SoloLighting",
    ]);
    const altc = parseFileSymbols("geo/altc.o5c",
      SINGLE.replaceAll("O5cDataset", "ReportContainer")
        .replaceAll("O5cData", "ReportData")
        .replaceAll('"O5cEntityData"', '"segments"')
        .replaceAll('"O5cGeospatialData"', '"segments"'));
    expect(altc.defs.map((d) => d.name)).toEqual(["altc"]);
    expect(altc.refs).toEqual([]);
    expect(altc.imports).toEqual([]);
  });

  test("损坏/截断/CRLF/BOM 容忍，数字基名、大写与连字符", () => {
    const bom = parseFileSymbols("geo/bom_case.o5c",
      "\uFEFF" + MAIN.replaceAll("\n", "\r\n"));
    expect(bom.defs.map((d) => d.name)).toContain("bom_case");
    expect(bom.refs.map((r) => r.name)).toContain("lighting_curve");
    expect(bom.imports.map((i) => i.specifier))
      .toContain("partner.o5c");
    const truncated = parseFileSymbols("geo/trunc.o5c",
      SINGLE + '"O5cRelationCount": 2');
    expect(truncated.defs.map((d) => d.name)).toEqual([
      "trunc", "SoloLighting",
    ]);
    expect(truncated.refs.map((r) => r.name)).toEqual([
      "single_class",
    ]);
    const numeric = parseFileSymbols("geo/123.o5c", SINGLE);
    expect(numeric.defs.map((d) => d.name)).toEqual([
      "SoloLighting",
    ]);
    expect(numeric.refs.map((r) => [r.name, r.enclosing]))
      .toEqual([["single_class", null]]);
    const upper = parseFileSymbols("geo/UPPER.O5C", SINGLE);
    expect(upper.defs[0]!.name).toBe("UPPER");
    const hyphen = parseFileSymbols("geo/my-project.o5c", SINGLE);
    expect(hyphen.defs[0]!.name).toBe("my-project");
    const layered = parseFileSymbols(
      "geo/city.o5m.o5c", SINGLE);
    expect(layered.defs[0]!.name).toBe("city.o5m");
    const xml = parseFileSymbols("geo/elemform.o5c", [
      "o5c2",
      '  <O5cSoftware>XmlPro xml_case</O5cSoftware>',
      '  <O5cNodeCount>2</O5cNodeCount>',
      '  <WayCount>3</WayCount>',
      '  <O5cRelationCount>12</O5cRelationCount>',
    ].join("\n"));
    expect(xml.defs.map((d) => d.name)).toEqual([
      "elemform", "XmlPro",
    ]);
    expect(xml.refs.map((r) => r.name)).toEqual([
      "xml_case",
    ]);
  });

  test("跨文件引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("geo/project.o5c", MAIN);
    graph.upsertFile("geo/single.o5c", SINGLE);
    expect(graph.definitionsOf("project")
      .map((d) => d.file))
      .toEqual(["geo/project.o5c"]);
    expect(graph.referencesOf("lighting_curve")
      .map((r) => r.file))
      .toEqual(["geo/project.o5c"]);
    expect(graph.referencesOf("single_class")
      .map((r) => r.file)).toEqual(["geo/single.o5c"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("single")).toHaveLength(1);
    expect(restored.referencesOf("partner"))
      .toHaveLength(1);
  });

  test("散文短词/非 ASCII 不误报", () => {
    const f = parseFileSymbols("geo/flow.o5c", [
      "{",
      '  "type": "O5cDataset",',
      '  "Header": { "Manufacturer": "FlowPro hp caf\u00e9_value real_value", "Description": "hello world lighting notes" },',
      '  "O5cData": { "O5cNodeCount": 2, "WayCount": 3, "PrimitiveBlockCount": 12 },',
      '  "elements": [["O5cEntityData", "O5cGeospatialData"]]',
      "}",
    ].join("\n"));
    const names = [...f.defs, ...f.refs].map((d) => d.name);
    expect(names.some((n) => n.includes("caf"))).toBe(false);
    expect(f.refs.map((r) => r.name)).toContain("real_value");
    expect(f.refs.map((r) => r.name)).not.toContain("hp");
    expect(f.refs.map((r) => r.name)).toContain("hello");
    expect(f.refs.map((r) => r.name)).not.toContain("lighting");
    expect(f.refs.map((r) => r.name)).toContain("notes");
  });

  test("特殊形：重复 specifier 只首条、通用主干 names 为空、目录路径、.o5m/.osm 引用", () => {
    const f = parseFileSymbols("geo/special.o5c", [
      "{",
      '  "type": "O5cDataset",',
      '  "Header": { "Manufacturer": "SpecialModel", "Description": "data/pack.o5c data/pack.o5c partner.o5c partner.o5m partner.osm data.dat" },',
      '  "O5cData": { "O5cNodeCount": 2, "WayCount": 3, "PrimitiveBlockCount": 12 },',
      '  "elements": [["O5cEntityData", "O5cGeospatialData"]]',
      "}",
    ].join("\n"));
    expect(f.imports.map((i) => [
      i.specifier, i.names.map((n) => n.imported),
    ])).toEqual([
      ["data/pack.o5c", ["pack"]],
      ["partner.o5c", ["partner"]],
      ["partner.o5m", ["partner"]],
      ["partner.osm", ["partner"]],
      ["data.dat", []],
    ]);
    expect(f.refs.map((r) => r.name)).toContain("pack");
    expect(f.refs.map((r) => r.name)).toContain("partner");
  });

  test("拒绝 .tifw 与 .txt，文案含 OSM o5c binary change geospatial exchange data，inspect code 收 .o5c", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION_TAIL);
    expect(() => parseFileSymbols("a.gd", MAIN))
      .toThrow(CodeGraphError);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch811-"));
    try {
      mkdirSync(join(dir, "geo"), { recursive: true });
      writeFileSync(join(dir, "geo", "project.o5c"), MAIN);
      writeFileSync(join(dir, "geo", "single.o5c"), SINGLE);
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
