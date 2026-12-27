// 第 836 批守卫：代码图谱跨语言第四百四十六步 ArcGIS
// locator package geospatial data（.gcpk，本地假仓库，
// 为 ArcGIS 地址定位器包地理空间文件的数据保守形；真实
// 格式概要（先核对真实格式：Esri 官方文档确认 .gcpk 为
// locator package，Package Locator 打包定位器/复合
// 定位器生成的单文件压缩包，含定位器及引用数据，未逐项
// 核官方内部布局）：.gcpk 为 ArcGIS 地址定位器包，
// 单文件压缩封装定位器或复合定位器及其参与定位器
// （定位器文件与所引用参考数据等），可分享地址定位器
// 并在 ArcGIS 中解包使用，解包后得到定位器与所引用
// 数据源。与定位器文件本身的区别：定位器在文件夹中由
// .loc/.loc.xml/.lox 等文件组成，.gcpk 为其压缩打包
// 形。项目包为 .ppkx、地图包新形为 .mpkx、地图包旧形
// 为 .mpk、图层包新形为 .lpkx、图层包旧形为 .lpk、
// 地理处理包新形为 .gpkx、地理处理包旧形为 .gpk、
// 瓦片包新形为 .tpkx、瓦片包旧形为 .tpk、矢量瓦片包
// 为 .vtpk、场景图层包为 .slpk、旧版场景图层包为
// .spk、移动场景包为 .mspk、移动地图包为 .mmpk、
// 地图为 .mapx、布局为 .pagx、图层为 .lyrx、旧版图层
// 为 .lyr、地址定位器包为 .gcpk；不解压、不按官方内部
// 布局解码，自拟保守形、不臆测官方内部布局，混 NUL 只
// 登记基名；拒绝探针轮换到 .loc（ArcGIS address
// locator 地址定位器文件形，.loc 真实存在、全仓精确
// 匹配零占用（.loc.xml 为复合扩展名不计占用）、无拒绝
// 夹具占用，待后续顺延解析；.sd 全仓精确匹配有 CSS
// 类名与 agg.sd 等既有命中、.lpk/.mpk/.tpk/.gpk 均已
// 收为 ArcGIS 包解析、.gd 已被用作 GDScript 拒绝
// 用例、.dlx 已有 menuscript 夹具命中，都未选；
// .cfg/.theme/.material/.fontdata/.stylebox/.curve
// /.scn/.res/.ctex/.mesh/.sample/.cen/.tbt/.mtl/.aprx
// /.mxd/.qlr/.qml 均有既有命中未选）。
// 覆盖：ArcGIS/GcpkData/GcpkLocatorPackageData/
// GcpkGeospatialData/CIMLocatorPackage/
// GcpkLocatorDefinition/GcpkLocatorProperties/
// GcpkDataset 标记加已知 ArcGIS 地址定位器包数据元素
// 至少三数值特征门控、基名剥 .gcpk 按 function、
// Manufacturer/Laboratory/DocumentCreator/Gcpk/
// ArcGIS/CIM 软件与概念类元素（含定位器定义/定位器
// 属性/数据集/定位器包）首词 class、CatalogNumber/
// UniqueIdentifier/ReportNumber/ModelNumber 首词
// const、元素值其余标识符引用、文件名形词 external
// 导入边与主干引用、通用名引用侧不计/与基名同名
// 照计、同名引用只首个、无特征或无 ASCII 定义只
// 基名且引用与导入边丢弃、混 NUL 只基名、损坏/任意
// 文本/空/CRLF/BOM/截断容忍、纯数字基名不登记、
// 大写 .GCPK 与连字符基名照收、跨文件引用不断链、
// 状态往返、inspect code 收 .gcpk、.loc（ArcGIS
// address locator 地址定位器文件形，.loc 真实存在）
// 与通用 .txt 拒绝、.gd 仍拒绝。

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 ArcGIS 地址定位器包交换量自拟
// （Header/ExchangeTools/GcpkData；真实
// .gcpk 为单文件压缩包形（含定位器定义与引用数据），
// 不解压、不按官方内部布局解码、夹具为文本形、
// 不臆测官方内部布局）。
const MAIN = [
  "{",
  '  "type": "CIMLocatorPackage",',
  '  "format": "ArcGIS locator package",',
  '  "metadata": [["name", "city"], ["format", "gcpk"]],',
  '  "bbox": [0, 0, 10, 10],',
  '  "Header": {',
  '    "Manufacturer": "AcmeLighting lighting_curve",',
  '    "CatalogNumber": "ARC100 rev_a",',
  '    "ModelNumber": "Gcpk100 sample_curve",',
  '    "Description": "LocatorPackageLighting conflict_curve",',
  '    "Laboratory": "BrightLab shp_dataset",',
  '    "ReportNumber": "RPT2026 partner.gcpk data.dat",',
  '    "DocumentCreator": "LightingDocs creator_case",',
  '    "UniqueIdentifier": "UID2026 uid_case"',
  "  },",
  '  "ExchangeTools": {',
  '    "GcpkSoftware": "LightingPro pro_case",',
  '    "GcpkDataset": "LightingBase base_case",',
  '    "GcpkContainer": "ConceptDesk editor_case"',
  "  },",
  '  "transform": { "scale": [0.001, 0.001], "translate": [0, 0] },',
  '  "GcpkData": {',
  '    "GcpkFeatureCount": 2,',
  '    "FeatureCount": 3,',
  '    "GcpkLayerCount": 12,',
  '    "TagCount": 48',
  "  },",
  '  "locatorpackageDefinitions": [{ "type": "CIMFeatureLayer", "name": "CityRoads roads_case", "labelClasses": "RoadLabels labels_case" }],',
  '  "elements": [["GcpkLocatorPackageData", "GcpkGeospatialData"]]',
  "}",
].join("\n") + "\n";

const SINGLE = [
  "{",
  '  "type": "GcpkDataset",',
  '  "entryCount": 3,',
  '  "bbox": [0, 0, 10, 10],',
  '  "Header": { "Manufacturer": "SoloLighting single_class" },',
  '  "transform": { "scale": [0.001, 0.001], "translate": [0, 0] },',
  '  "GcpkData": { "GcpkFeatureCount": 2, "FeatureCount": 3, "PrimitiveBlockCount": 12 },',
  '  "elements": [["GcpkLocatorPackageData", "GcpkGeospatialData"]]',
  "}",
].join("\n") + "\n";

const REJECTION_TAIL = "IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch836 code graph ArcGIS locator package geospatial data", () => {
  test("基名 function、元素定义分档、引用与文件导入边", () => {
    const f = parseFileSymbols("geo/city.gcpk", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["city", "function", 1, true],
        ["AcmeLighting", "class", 7, true],
        ["ARC100", "const", 8, true],
        ["Gcpk100", "const", 9, true],
        ["BrightLab", "class", 11, true],
        ["RPT2026", "const", 12, true],
        ["LightingDocs", "class", 13, true],
        ["UID2026", "const", 14, true],
        ["LightingPro", "class", 17, true],
        ["LightingBase", "class", 18, true],
        ["ConceptDesk", "class", 19, true],
        ["RoadLabels", "class", 28, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.call, r.enclosing]))
      .toEqual([
        ["lighting_curve", false, "city"],
        ["rev_a", false, "city"],
        ["sample_curve", false, "city"],
        ["LocatorPackageLighting", false, "city"],
        ["conflict_curve", false, "city"],
        ["shp_dataset", false, "city"],
        ["partner", false, "city"],
        ["creator_case", false, "city"],
        ["uid_case", false, "city"],
        ["pro_case", false, "city"],
        ["base_case", false, "city"],
        ["editor_case", false, "city"],
        ["CityRoads", false, "city"],
        ["roads_case", false, "city"],
        ["labels_case", false, "city"],
      ]);
    expect(f.imports.map((i) => [
      i.specifier, i.external, i.resolvedFile,
      i.names.map((n) => n.imported),
    ])).toEqual([
      ["partner.gcpk", true, null, ["partner"]],
      ["data.dat", true, null, []],
    ]);
  });

  test("通用名引用不计、与基名同名照计、同名引用只首个", () => {
    const f = parseFileSymbols("geo/generic.gcpk", [
      "{",
      '  "type": "GcpkDataset",',
      '  "Header": { "Manufacturer": "GcpkPro2 gcpk GCPK Gcpk feature features Feature Features locatordefinition locatordefinitions LocatorDefinition LocatorDefinitions locatorproperties locatorproperties LocatorProperties LocatorProperties dataset datasets Dataset Datasets locatorpackage locatorpackages LocatorPackage LocatorPackages document documents Document Documents lyr LYR Lyr compressed Compressed COMPRESSED GcpkFeatureCount FeatureCount GcpkLocatorPackageCount LocatorPackageCount GcpkDatasetCount DatasetCount GcpkDocumentCount DocumentCount GcpkLocatorDefinitionCount LocatorDefinitionCount GcpkLocatorPropertiesCount LocatorPropertiesCount GcpkDatasetCount DatasetCount AverageFeaturesPerGcpk gcpkfeaturecount featurecount gcpklocatorpackagecount locatorpackagecount gcpkdatasetcount datasetcount gcpkdocumentcount documentcount gcpklocatordefinitioncount locatordefinitioncount gcpklocatorpropertiescount locatorpropertiescount gcpkdatasetcount datasetcount GcpkLocatorDefinition GcpkLocatorProperties GcpkDataset GcpkFeature GcpkLocatorPackage GcpkDocument gcpklocatordefinition gcpklocatorproperties gcpkdataset gcpkfeature gcpklocatorpackage gcpkdocument locatorpackage locatorpackages LocatorPackage LocatorPackages page pages mapframe mapframes scalebar northarrow gcpklocatorpackage cimlocatorpackage arcgis ArcGIS Arcgis esri Esri ESRI layer layers file map maps Map Maps GcpkLocatorPackageCount MapCount gcpklocatorpackagecount mapcount GcpkLocatorPackage CIMLocatorPackage files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends GcpkData GcpkExchangeData GcpkLocatorPackageData GcpkGeospatialData ArcGISLocatorPackage ArcGISLocatorPackageFile EsriLocatorPackageFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label GcpkLayerCount LayerCount GcpkFeatureLayerCount FeatureLayerCount GcpkRasterLayerCount RasterLayerCount GcpkGroupLayerCount GroupLayerCount GcpkServiceLayerCount ServiceLayerCount GcpkSymbolCount SymbolCount GcpkRendererCount RendererCount GcpkLabelCount LabelCount GcpkClassCount ClassCount GcpkFieldCount FieldCount GcpkAnnotationCount AnnotationCount GcpkDefinitionQueryCount DefinitionQueryCount GcpkDataSourceCount DataSourceCount GcpkWorkspaceCount WorkspaceCount GcpkConnectionCount ConnectionCount GcpkLegendCount LegendCount GcpkScaleRangeCount ScaleRangeCount AverageSymbolsPerGcpk AverageLayersPerGcpk AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness gcpklayercount layercount gcpkfeaturelayercount featurelayercount gcpkrasterlayercount rasterlayercount gcpkgrouplayercount grouplayercount gcpkservicelayercount servicelayercount gcpksymbolcount symbolcount gcpkrenderercount renderercount gcpklabelcount labelcount gcpkclasscount classcount gcpkfieldcount fieldcount gcpkannotationcount annotationcount gcpkdefinitionquerycount definitionquerycount gcpkdatasourcecount datasourcecount gcpkworkspacecount workspacecount gcpkconnectioncount connectioncount gcpklegendcount legendcount gcpkscalerangecount scalerangecount averagesymbolspergcpk averagelayerspergcpk averageclassesperrenderer averagelabelsperlayer GcpkSoftware GcpkDataset GcpkEditor GcpkTool GcpkPlanner GcpkCalculator GcpkChecker GcpkLibraryManager GcpkLibrary GcpkConsole GcpkRack GcpkContainer ArcGISGcpkSoftware ArcGISSoftware ArcGISLocatorPackageFileSoftware GcpkFeatureLayer GcpkRasterLayer GcpkGroupLayer GcpkServiceLayer GcpkSymbol GcpkRenderer GcpkLabel GcpkAnnotation GcpkDefinitionQuery GcpkDataSource GcpkWorkspace GcpkConnection GcpkLegend GcpkScaleRange GcpkLayer GcpkStyle GcpkCanvas GcpkProject gcpksoftware gcpkdataset gcpkeditor gcpktool gcpkplanner gcpkcalculator gcpkchecker gcpklibrarymanager gcpklibrary gcpkconsole gcpkrack gcpkcontainer arcgisgcpksoftware arcgissoftware arcgislocatorpackagefilesoftware gcpkfeaturelayer gcpkrasterlayer gcpkgrouplayer gcpkservicelayer gcpksymbol gcpkrenderer gcpklabel gcpkannotation gcpkdefinitionquery gcpkdatasource gcpkworkspace gcpkconnection gcpklegend gcpkscalerange gcpklayer gcpkstyle gcpkcanvas gcpkproject arcgislocatorpackagefile arcgislocatorpackage esrilocatorpackagefile pro Pro PRO json JSON Json cim CIM Cim locatorpackagedocument locatorpackagedocuments locatordefinition locatorpackagedefinitions cimlocatorpackagedocument cimfeaturelayer cimrasterlayer cimgrouplayer cimannotationlayer cimlabelclass cimsimplerenderer cimuniquevaluerenderer cimclassbreaksrenderer cimdataconnection cimfeaturetable cimlayer dataconnection dataconnections featuretable featuretables labelclass labelclasses CIMLocatorPackage CIMFeatureLayer CIMRasterLayer CIMGroupLayer CIMAnnotationLayer CIMLabelClass CIMSimpleRenderer CIMUniqueValueRenderer CIMClassBreaksRenderer CIMDataConnection CIMFeatureTable CIMLayer LocatorPackageDocument LocatorPackageDefinitions LabelClasses DataConnection FeatureTable ArcGISPro arcgispro mpk MPK Mpk feature features Feature Features mapdocument mapdocuments MapDocument MapDocuments toolbox toolboxes Toolbox Toolboxes maplayout maplayouts MapLayout MapLayouts locatorpackage locatorpackages LocatorPackage LocatorPackages document documents Document Documents mxd MXD Mxd compressed Compressed COMPRESSED MpkFeatureCount FeatureCount MpkLocatorPackageCount LocatorPackageCount MpkLayoutCount LayoutCount MpkDocumentCount DocumentCount MpkMapDocumentCount MapDocumentCount MpkToolboxCount ToolboxCount MpkMapLayoutCount MapLayoutCount AverageFeaturesPerMpk mpkfeaturecount featurecount mpklocatorpackagecount locatorpackagecount mpklayoutcount layoutcount mpkdocumentcount documentcount mpkmapdocumentcount mapdocumentcount mpktoolboxcount toolboxcount mpkmaplayoutcount maplayoutcount MpkMapDocument MpkToolbox MpkMapLayout MpkFeature MpkLocatorPackage MpkDocument mpkmapdocument mpktoolbox mpkmaplayout mpkfeature mpklocatorpackage mpkdocument mappackage mappackages MapPackage MapPackages page pages mapframe mapframes scalebar northarrow mpkmappackage cimmappackage arcgis ArcGIS Arcgis esri Esri ESRI layer layers file map maps Map Maps MpkMapPackageCount MapCount mpkmappackagecount mapcount MpkMapPackage CIMMapPackage files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends MpkData MpkExchangeData MpkMapPackageData MpkGeospatialData ArcGISMapPackage ArcGISMapPackageFile EsriMapPackageFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label MpkLayerCount LayerCount MpkFeatureLayerCount FeatureLayerCount MpkRasterLayerCount RasterLayerCount MpkGroupLayerCount GroupLayerCount MpkServiceLayerCount ServiceLayerCount MpkSymbolCount SymbolCount MpkRendererCount RendererCount MpkLabelCount LabelCount MpkClassCount ClassCount MpkFieldCount FieldCount MpkAnnotationCount AnnotationCount MpkDefinitionQueryCount DefinitionQueryCount MpkDataSourceCount DataSourceCount MpkWorkspaceCount WorkspaceCount MpkConnectionCount ConnectionCount MpkLegendCount LegendCount MpkScaleRangeCount ScaleRangeCount AverageSymbolsPerMpk AverageLayersPerMpk AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness mpklayercount layercount mpkfeaturelayercount featurelayercount mpkrasterlayercount rasterlayercount mpkgrouplayercount grouplayercount mpkservicelayercount servicelayercount mpksymbolcount symbolcount mpkrenderercount renderercount mpklabelcount labelcount mpkclasscount classcount mpkfieldcount fieldcount mpkannotationcount annotationcount mpkdefinitionquerycount definitionquerycount mpkdatasourcecount datasourcecount mpkworkspacecount workspacecount mpkconnectioncount connectioncount mpklegendcount legendcount mpkscalerangecount scalerangecount averagesymbolspermpk averagelayerspermpk averageclassesperrenderer averagelabelsperlayer MpkSoftware MpkDataset MpkEditor MpkTool MpkPlanner MpkCalculator MpkChecker MpkLibraryManager MpkLibrary MpkConsole MpkRack MpkContainer ArcGISMpkSoftware ArcGISSoftware ArcGISMapPackageFileSoftware MpkFeatureLayer MpkRasterLayer MpkGroupLayer MpkServiceLayer MpkSymbol MpkRenderer MpkLabel MpkAnnotation MpkDefinitionQuery MpkDataSource MpkWorkspace MpkConnection MpkLegend MpkScaleRange MpkLayer MpkStyle MpkCanvas MpkProject mpksoftware mpkdataset mpkeditor mpktool mpkplanner mpkcalculator mpkchecker mpklibrarymanager mpklibrary mpkconsole mpkrack mpkcontainer arcgismpksoftware arcgissoftware arcgismappackagefilesoftware mpkfeaturelayer mpkrasterlayer mpkgrouplayer mpkservicelayer mpksymbol mpkrenderer mpklabel mpkannotation mpkdefinitionquery mpkdatasource mpkworkspace mpkconnection mpklegend mpkscalerange mpklayer mpkstyle mpkcanvas mpkproject arcgismappackagefile arcgismappackage esrimappackagefile pro Pro PRO json JSON Json cim CIM Cim mappackagedocument mappackagedocuments mapdefinition mappackagedefinitions cimmappackagedocument cimfeaturelayer cimrasterlayer cimgrouplayer cimannotationlayer cimlabelclass cimsimplerenderer cimuniquevaluerenderer cimclassbreaksrenderer cimdataconnection cimfeaturetable cimlayer dataconnection dataconnections featuretable featuretables labelclass labelclasses CIMMapPackage CIMFeatureLayer CIMRasterLayer CIMGroupLayer CIMAnnotationLayer CIMLabelClass CIMSimpleRenderer CIMUniqueValueRenderer CIMClassBreaksRenderer CIMDataConnection CIMFeatureTable CIMLayer MapPackageDocument MapPackageDefinitions LabelClasses DataConnection FeatureTable ArcGISPro arcgispro tpk TPK Tpk tile tiles Tile Tiles tilecache tilecaches TileCache TileCaches tilingscheme tilingschemes TilingScheme TilingSchemes levelofdetail levelsofdetail LevelOfDetail LevelsOfDetail bundle bundles Bundle Bundles cache caches Cache Caches lod LOD Lod compact Compact COMPACT TpkTileCount TileCount TpkBundleCount BundleCount TpkLevelCount LevelCount TpkCacheCount CacheCount TpkTileCacheCount TileCacheCount TpkTilingSchemeCount TilingSchemeCount TpkLevelOfDetailCount LevelOfDetailCount AverageTilesPerTpk tpktilecount tilecount tpkbundlecount bundlecount tpklevelcount levelcount tpkcachecount cachecount tpktilecachecount tilecachecount tpktilingschemecount tilingschemecount tpklevelofdetailcount levelofdetailcount TpkTileCache TpkTilingScheme TpkLevelOfDetail TpkTile TpkBundle TpkCache tpktilecache tpktilingscheme tpklevelofdetail tpktile tpkbundle tpkcache tilepackage tilepackages TilePackage TilePackages page pages mapframe mapframes scalebar northarrow tpktilepackage cimtilepackage arcgis ArcGIS Arcgis esri Esri ESRI layer layers file map maps Map Maps TpkTilePackageCount MapCount tpktilepackagecount mapcount TpkTilePackage CIMTilePackage files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends TpkData TpkExchangeData TpkTilePackageData TpkGeospatialData ArcGISTilePackage ArcGISTilePackageFile EsriTilePackageFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label TpkLayerCount LayerCount TpkFeatureLayerCount FeatureLayerCount TpkRasterLayerCount RasterLayerCount TpkGroupLayerCount GroupLayerCount TpkServiceLayerCount ServiceLayerCount TpkSymbolCount SymbolCount TpkRendererCount RendererCount TpkLabelCount LabelCount TpkClassCount ClassCount TpkFieldCount FieldCount TpkAnnotationCount AnnotationCount TpkDefinitionQueryCount DefinitionQueryCount TpkDataSourceCount DataSourceCount TpkWorkspaceCount WorkspaceCount TpkConnectionCount ConnectionCount TpkLegendCount LegendCount TpkScaleRangeCount ScaleRangeCount AverageSymbolsPerTpk AverageLayersPerTpk AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness tpklayercount layercount tpkfeaturelayercount featurelayercount tpkrasterlayercount rasterlayercount tpkgrouplayercount grouplayercount tpkservicelayercount servicelayercount tpksymbolcount symbolcount tpkrenderercount renderercount tpklabelcount labelcount tpkclasscount classcount tpkfieldcount fieldcount tpkannotationcount annotationcount tpkdefinitionquerycount definitionquerycount tpkdatasourcecount datasourcecount tpkworkspacecount workspacecount tpkconnectioncount connectioncount tpklegendcount legendcount tpkscalerangecount scalerangecount averagesymbolspertpk averagelayerspertpk averageclassesperrenderer averagelabelsperlayer TpkSoftware TpkDataset TpkEditor TpkTool TpkPlanner TpkCalculator TpkChecker TpkLibraryManager TpkLibrary TpkConsole TpkRack TpkContainer ArcGISTpkSoftware ArcGISSoftware ArcGISTilePackageFileSoftware TpkFeatureLayer TpkRasterLayer TpkGroupLayer TpkServiceLayer TpkSymbol TpkRenderer TpkLabel TpkAnnotation TpkDefinitionQuery TpkDataSource TpkWorkspace TpkConnection TpkLegend TpkScaleRange TpkLayer TpkStyle TpkCanvas TpkProject tpksoftware tpkdataset tpkeditor tpktool tpkplanner tpkcalculator tpkchecker tpklibrarymanager tpklibrary tpkconsole tpkrack tpkcontainer arcgistpksoftware arcgissoftware arcgistilepackagefilesoftware tpkfeaturelayer tpkrasterlayer tpkgrouplayer tpkservicelayer tpksymbol tpkrenderer tpklabel tpkannotation tpkdefinitionquery tpkdatasource tpkworkspace tpkconnection tpklegend tpkscalerange tpklayer tpkstyle tpkcanvas tpkproject arcgistilepackagefile arcgistilepackage esritilepackagefile pro Pro PRO json JSON Json cim CIM Cim tilepackagedocument tilepackagedocuments mapdefinition tilepackagedefinitions cimtilepackagedocument cimfeaturelayer cimrasterlayer cimgrouplayer cimannotationlayer cimlabelclass cimsimplerenderer cimuniquevaluerenderer cimclassbreaksrenderer cimdataconnection cimfeaturetable cimlayer dataconnection dataconnections featuretable featuretables labelclass labelclasses CIMTilePackage CIMFeatureLayer CIMRasterLayer CIMGroupLayer CIMAnnotationLayer CIMLabelClass CIMSimpleRenderer CIMUniqueValueRenderer CIMClassBreaksRenderer CIMDataConnection CIMFeatureTable CIMLayer TilePackageDocument TilePackageDefinitions LabelClasses DataConnection FeatureTable ArcGISPro arcgispro mmpk MMPK Mmpk locator locators Locator Locators networkdataset networkdatasets NetworkDataset NetworkDatasets basemap basemaps Basemap Basemaps relationshipclass relationshipclasses RelationshipClass RelationshipClasses MmpkLocatorCount LocatorCount MmpkNetworkDatasetCount NetworkDatasetCount MmpkBasemapCount BasemapCount MmpkTableCount TableCount MmpkRelationshipClassCount RelationshipClassCount AverageLocatorsPerMmpk mmpklocatorcount locatorcount mmpknetworkdatasetcount networkdatasetcount mmpkbasemapcount basemapcount mmpktablecount tablecount mmpkrelationshipclasscount relationshipclasscount MmpkLocator MmpkNetworkDataset MmpkBasemap MmpkTable MmpkRelationshipClass mmpklocator mmpknetworkdataset mmpkbasemap mmpktable mmpkrelationshipclass mobilemappackage mobilemappackages MobileMapPackage MobileMapPackages page pages mapframe mapframes scalebar northarrow mmpkmobilemappackage cimmobilemappackage arcgis ArcGIS Arcgis esri Esri ESRI layer layers file map maps Map Maps MmpkMobileMapPackageCount MapCount mmpkmobilemappackagecount mapcount MmpkMobileMapPackage CIMMobileMapPackage cimmobilemappackage mmpkmobilemappackage files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends MmpkData MmpkExchangeData MmpkMobileMapPackageData MmpkGeospatialData ArcGISMobileMapPackage ArcGISMobileMapPackageFile EsriMobileMapPackageFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label MmpkLayerCount LayerCount MmpkFeatureLayerCount FeatureLayerCount MmpkRasterLayerCount RasterLayerCount MmpkGroupLayerCount GroupLayerCount MmpkServiceLayerCount ServiceLayerCount MmpkSymbolCount SymbolCount MmpkRendererCount RendererCount MmpkLabelCount LabelCount MmpkClassCount ClassCount MmpkFieldCount FieldCount MmpkAnnotationCount AnnotationCount MmpkDefinitionQueryCount DefinitionQueryCount MmpkDataSourceCount DataSourceCount MmpkWorkspaceCount WorkspaceCount MmpkConnectionCount ConnectionCount MmpkLegendCount LegendCount MmpkScaleRangeCount ScaleRangeCount AverageSymbolsPerMmpk AverageLayersPerMmpk AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness mmpklayercount layercount mmpkfeaturelayercount featurelayercount mmpkrasterlayercount rasterlayercount mmpkgrouplayercount grouplayercount mmpkservicelayercount servicelayercount mmpksymbolcount symbolcount mmpkrenderercount renderercount mmpklabelcount labelcount mmpkclasscount classcount mmpkfieldcount fieldcount mmpkannotationcount annotationcount mmpkdefinitionquerycount definitionquerycount mmpkdatasourcecount datasourcecount mmpkworkspacecount workspacecount mmpkconnectioncount connectioncount mmpklegendcount legendcount mmpkscalerangecount scalerangecount averagesymbolspermmpk averagelayerspermmpk averageclassesperrenderer averagelabelsperlayer MmpkSoftware MmpkDataset MmpkEditor MmpkTool MmpkPlanner MmpkCalculator MmpkChecker MmpkLibraryManager MmpkLibrary MmpkConsole MmpkRack MmpkContainer ArcGISMmpkSoftware ArcGISSoftware ArcGISMobileMapPackageFileSoftware MmpkFeatureLayer MmpkRasterLayer MmpkGroupLayer MmpkServiceLayer MmpkSymbol MmpkRenderer MmpkLabel MmpkAnnotation MmpkDefinitionQuery MmpkDataSource MmpkWorkspace MmpkConnection MmpkLegend MmpkScaleRange MmpkLayer MmpkStyle MmpkCanvas MmpkProject mmpksoftware mmpkdataset mmpkeditor mmpktool mmpkplanner mmpkcalculator mmpkchecker mmpklibrarymanager mmpklibrary mmpkconsole mmpkrack mmpkcontainer arcgismmpksoftware arcgissoftware arcgismobilemappackagefilesoftware mmpkfeaturelayer mmpkrasterlayer mmpkgrouplayer mmpkservicelayer mmpksymbol mmpkrenderer mmpklabel mmpkannotation mmpkdefinitionquery mmpkdatasource mmpkworkspace mmpkconnection mmpklegend mmpkscalerange mmpklayer mmpkstyle mmpkcanvas mmpkproject arcgismobilemappackagefile arcgismobilemappackage esrimobilemappackagefile pro Pro PRO json JSON Json cim CIM Cim mobilemobilemappackagedocument mobilemobilemappackagedocuments mapdefinition mobilemobilemappackagedefinitions cimmobilemobilemappackagedocument cimfeaturelayer cimrasterlayer cimgrouplayer cimannotationlayer cimlabelclass cimsimplerenderer cimuniquevaluerenderer cimclassbreaksrenderer cimdataconnection cimfeaturetable cimlayer dataconnection dataconnections featuretable featuretables labelclass labelclasses CIMMobileMapPackage CIMFeatureLayer CIMRasterLayer CIMGroupLayer CIMAnnotationLayer CIMLabelClass CIMSimpleRenderer CIMUniqueValueRenderer CIMClassBreaksRenderer CIMDataConnection CIMFeatureTable CIMLayer MobileMapPackageDocument MobileMapPackageDefinitions LabelClasses DataConnection FeatureTable ArcGISPro arcgispro lyrx LYRX Lyrx arcgis ArcGIS Arcgis esri Esri ESRI layer layers file files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends LyrxData LyrxExchangeData LyrxLayerData LyrxGeospatialData ArcGISLayer ArcGISProLayerFile EsriProLayerFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label LyrxLayerCount LayerCount LyrxFeatureLayerCount FeatureLayerCount LyrxRasterLayerCount RasterLayerCount LyrxGroupLayerCount GroupLayerCount LyrxServiceLayerCount ServiceLayerCount LyrxSymbolCount SymbolCount LyrxRendererCount RendererCount LyrxLabelCount LabelCount LyrxClassCount ClassCount LyrxFieldCount FieldCount LyrxAnnotationCount AnnotationCount LyrxDefinitionQueryCount DefinitionQueryCount LyrxDataSourceCount DataSourceCount LyrxWorkspaceCount WorkspaceCount LyrxConnectionCount ConnectionCount LyrxLegendCount LegendCount LyrxScaleRangeCount ScaleRangeCount AverageSymbolsPerLyrx AverageLayersPerLyrx AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness lyrxlayercount layercount lyrxfeaturelayercount featurelayercount lyrxrasterlayercount rasterlayercount lyrxgrouplayercount grouplayercount lyrxservicelayercount servicelayercount lyrxsymbolcount symbolcount lyrxrenderercount renderercount lyrxlabelcount labelcount lyrxclasscount classcount lyrxfieldcount fieldcount lyrxannotationcount annotationcount lyrxdefinitionquerycount definitionquerycount lyrxdatasourcecount datasourcecount lyrxworkspacecount workspacecount lyrxconnectioncount connectioncount lyrxlegendcount legendcount lyrxscalerangecount scalerangecount averagesymbolsperlyrx averagelayersperlyrx averageclassesperrenderer averagelabelsperlayer LyrxSoftware LyrxDataset LyrxEditor LyrxTool LyrxPlanner LyrxCalculator LyrxChecker LyrxLibraryManager LyrxLibrary LyrxConsole LyrxRack LyrxContainer ArcGISLyrxSoftware ArcGISSoftware ArcGISProLayerFileSoftware LyrxFeatureLayer LyrxRasterLayer LyrxGroupLayer LyrxServiceLayer LyrxSymbol LyrxRenderer LyrxLabel LyrxAnnotation LyrxDefinitionQuery LyrxDataSource LyrxWorkspace LyrxConnection LyrxLegend LyrxScaleRange LyrxLayer LyrxStyle LyrxCanvas LyrxProject lyrxsoftware lyrxdataset lyrxeditor lyrxtool lyrxplanner lyrxcalculator lyrxchecker lyrxlibrarymanager lyrxlibrary lyrxconsole lyrxrack lyrxcontainer arcgislyrxsoftware arcgissoftware arcgisprolayerfilesoftware lyrxfeaturelayer lyrxrasterlayer lyrxgrouplayer lyrxservicelayer lyrxsymbol lyrxrenderer lyrxlabel lyrxannotation lyrxdefinitionquery lyrxdatasource lyrxworkspace lyrxconnection lyrxlegend lyrxscalerange lyrxlayer lyrxstyle lyrxcanvas lyrxproject arcgisprolayerfile arcgislayer esriprolayerfile pro Pro PRO json JSON Json cim CIM Cim layerdocument layerdocuments locatordefinition locatordefinitions cimlayerdocument cimfeaturelayer cimrasterlayer cimgrouplayer cimannotationlayer cimlabelclass cimsimplerenderer cimuniquevaluerenderer cimclassbreaksrenderer cimdataconnection cimfeaturetable cimlayer dataconnection dataconnections featuretable featuretables labelclass labelclasses CIMLayerDocument CIMFeatureLayer CIMRasterLayer CIMGroupLayer CIMAnnotationLayer CIMLabelClass CIMSimpleRenderer CIMUniqueValueRenderer CIMClassBreaksRenderer CIMDataConnection CIMFeatureTable CIMLayer LayerDocument LocatorDefinitions LabelClasses DataConnection FeatureTable ArcGISPro arcgispro lyr LYR Lyr arcgis ArcGIS Arcgis esri Esri ESRI layer layers file files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends LyrData LyrExchangeData LyrLayerData LyrGeospatialData ArcGISLayer ArcGISLayerFile EsriLayerFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label LyrLayerCount LayerCount LyrFeatureLayerCount FeatureLayerCount LyrRasterLayerCount RasterLayerCount LyrGroupLayerCount GroupLayerCount LyrServiceLayerCount ServiceLayerCount LyrSymbolCount SymbolCount LyrRendererCount RendererCount LyrLabelCount LabelCount LyrClassCount ClassCount LyrFieldCount FieldCount LyrAnnotationCount AnnotationCount LyrDefinitionQueryCount DefinitionQueryCount LyrDataSourceCount DataSourceCount LyrWorkspaceCount WorkspaceCount LyrConnectionCount ConnectionCount LyrLegendCount LegendCount LyrScaleRangeCount ScaleRangeCount AverageSymbolsPerLyr AverageLayersPerLyr AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness lyrlayercount layercount lyrfeaturelayercount featurelayercount lyrrasterlayercount rasterlayercount lyrgrouplayercount grouplayercount lyrservicelayercount servicelayercount lyrsymbolcount symbolcount lyrrenderercount renderercount lyrlabelcount labelcount lyrclasscount classcount lyrfieldcount fieldcount lyrannotationcount annotationcount lyrdefinitionquerycount definitionquerycount lyrdatasourcecount datasourcecount lyrworkspacecount workspacecount lyrconnectioncount connectioncount lyrlegendcount legendcount lyrscalerangecount scalerangecount averagesymbolsperlyr averagelayersperlyr averageclassesperrenderer averagelabelsperlayer LyrSoftware LyrDataset LyrEditor LyrTool LyrPlanner LyrCalculator LyrChecker LyrLibraryManager LyrLibrary LyrConsole LyrRack LyrContainer ArcGISLyrSoftware ArcGISSoftware ArcGISLayerFileSoftware LyrFeatureLayer LyrRasterLayer LyrGroupLayer LyrServiceLayer LyrSymbol LyrRenderer LyrLabel LyrAnnotation LyrDefinitionQuery LyrDataSource LyrWorkspace LyrConnection LyrLegend LyrScaleRange LyrLayer LyrStyle LyrCanvas LyrProject lyrsoftware lyrdataset lyreditor lyrtool lyrplanner lyrcalculator lyrchecker lyrlibrarymanager lyrlibrary lyrconsole lyrrack lyrcontainer arcgislyrsoftware arcgissoftware arcgislayerfilesoftware lyrfeaturelayer lyrrasterlayer lyrgrouplayer lyrservicelayer lyrsymbol lyrrenderer lyrlabel lyrannotation lyrdefinitionquery lyrdatasource lyrworkspace lyrconnection lyrlegend lyrscalerange lyrlayer custom_gain custom_gain custom_gain custom_gain icon main" },',
      '  "GcpkData": { "GcpkFeatureCount": 2, "FeatureCount": 3, "PrimitiveBlockCount": 12 },',
      '  "elements": [["GcpkLocatorPackageData", "GcpkGeospatialData"]],',
      "}",
    ].join("\n"));
    expect(f.refs.map((r) => r.name)).toEqual([
      "custom_gain",
    ]);
    const named = parseFileSymbols("geo/lighting.gcpk", [
      "{",
      '  "type": "GcpkDataset",',
      '  "Header": { "Manufacturer": "lighting", "Description": "lighting other_gain" },',
      '  "GcpkData": { "GcpkFeatureCount": 2, "FeatureCount": 3, "PrimitiveBlockCount": 12 },',
      '  "elements": [["GcpkLocatorPackageData", "GcpkGeospatialData"]]',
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
      ["dataonly", '{"LayerCount": 2, "FeatureCount": 3, "MapLayerCount": 12}\n'],
      ["shortdata", '{"type": "GcpkDataset", "format": "ArcGIS locator package", "Manufacturer": "SoloLighting single_class", "GcpkFeatureCount": 2}\n'],
      ["nodef", '{"type": "GcpkDataset", "format": "ArcGIS locator package", "Description": "partner.o5c", "GcpkData": {"GcpkFeatureCount": 2, "FeatureCount": 3, "MpkLayerCount": 12}, "elements": [["GcpkLocatorPackageData", "GcpkGeospatialData"]]}'],
      ["empty", ""],
      ["nulcase", SINGLE.replace("SoloLighting", "SoloLighting\u0000")],
    ] as const) {
      const f = parseFileSymbols(`geo/${name}.gcpk`, source);
      expect(f.defs.map((d) => d.name)).toEqual([name]);
      expect(f.refs).toEqual([]);
      expect(f.imports).toEqual([]);
    }
    const head = parseFileSymbols("geo/head.gcpk", SINGLE);
    expect(head.defs.map((d) => d.name)).toEqual([
      "head", "SoloLighting",
    ]);
    expect(head.refs.map((r) => r.name)).toEqual([
      "single_class",
    ]);
    const alta = parseFileSymbols("geo/alta.gcpk",
      SINGLE.replaceAll("GcpkDataset", "ReportContainer"));
    expect(alta.defs.map((d) => d.name)).toEqual([
      "alta", "SoloLighting",
    ]);
    const altb = parseFileSymbols("geo/altb.gcpk",
      SINGLE.replaceAll("GcpkDataset", "ReportContainer")
        .replaceAll("GcpkData", "ReportData"));
    expect(altb.defs.map((d) => d.name)).toEqual([
      "altb", "SoloLighting",
    ]);
    const altc = parseFileSymbols("geo/altc.gcpk",
      SINGLE.replaceAll("GcpkDataset", "ReportContainer")
        .replaceAll("GcpkData", "ReportData")
        .replaceAll('"GcpkLocatorPackageData"', '"segments"')
        .replaceAll('"GcpkGeospatialData"', '"segments"'));
    expect(altc.defs.map((d) => d.name)).toEqual(["altc"]);
    expect(altc.refs).toEqual([]);
    expect(altc.imports).toEqual([]);
  });

  test("损坏/截断/CRLF/BOM 容忍，数字基名、大写与连字符", () => {
    const bom = parseFileSymbols("geo/bom_case.gcpk",
      "\uFEFF" + MAIN.replaceAll("\n", "\r\n"));
    expect(bom.defs.map((d) => d.name)).toContain("bom_case");
    expect(bom.refs.map((r) => r.name)).toContain("lighting_curve");
    expect(bom.imports.map((i) => i.specifier))
      .toContain("partner.gcpk");
    const truncated = parseFileSymbols("geo/trunc.gcpk",
      SINGLE + '"GcpkLayerCount": 2');
    expect(truncated.defs.map((d) => d.name)).toEqual([
      "trunc", "SoloLighting",
    ]);
    expect(truncated.refs.map((r) => r.name)).toEqual([
      "single_class",
    ]);
    const numeric = parseFileSymbols("geo/123.gcpk", SINGLE);
    expect(numeric.defs.map((d) => d.name)).toEqual([
      "SoloLighting",
    ]);
    expect(numeric.refs.map((r) => [r.name, r.enclosing]))
      .toEqual([["single_class", null]]);
    const upper = parseFileSymbols("geo/UPPER.GCPK", SINGLE);
    expect(upper.defs[0]!.name).toBe("UPPER");
    const hyphen = parseFileSymbols("geo/my-locatorpackage.gcpk", SINGLE);
    expect(hyphen.defs[0]!.name).toBe("my-locatorpackage");
    const layered = parseFileSymbols(
      "geo/city.mapx.gcpk", SINGLE);
    expect(layered.defs[0]!.name).toBe("city.mapx");
    const xml = parseFileSymbols("geo/elemform.gcpk", [
      '<ArcGISLocatorPackageFile version="3.2">',
      '  <Name>XmlLocatorPackage xml_case</Name>',
      '  <GcpkSoftware>XmlPro pro_case</GcpkSoftware>',
      '  <GcpkLocatorDefinition>CityLocatorDefinition locatordefinition_case</GcpkLocatorDefinition>',
      '  <LocatorProperties>CityScheme scheme_case</LocatorProperties>',
      '  <Title>LocatorPackageTitleText xml_title</Title>',
      '  <datasource>partner.shp</datasource>',
      '  <Symbology>UniqueValueRenderer symbology_case</Symbology>',
      '  <DefinitionQuery>RoadQuery query_case</DefinitionQuery>',
      '  <LabelClasses>RoadLabels labels_case</LabelClasses>',
      '  <GcpkFeatureCount>2</GcpkFeatureCount>',
      '  <FeatureCount>3</FeatureCount>',
      '  <GcpkLayerCount>12</GcpkLayerCount>',
      '  <GcpkLocatorPackageCount>4</GcpkLocatorPackageCount>',
      '  <GcpkDatasetCount>9</GcpkDatasetCount>',
      '</ArcGISLocatorPackageFile>',
    ].join("\n"));
    expect(xml.defs.map((d) => d.name)).toEqual([
      "elemform", "XmlPro", "CityLocatorDefinition", "CityScheme",
      "RoadLabels",
    ]);
    expect(xml.refs.map((r) => r.name)).toEqual([
      "XmlLocatorPackage", "xml_case", "pro_case", "locatordefinition_case",
      "scheme_case", "LocatorPackageTitleText",
      "xml_title", "partner", "UniqueValueRenderer",
      "symbology_case", "RoadQuery", "query_case", "labels_case",
    ]);
    expect(xml.imports.map((i) => i.specifier)).toEqual([
      "partner.shp",
    ]);
    const nested = parseFileSymbols("geo/nested.gcpk", [
      '<ArcGISLocatorPackageFile version="3.2">',
      '  <GroupLayer>',
      '    <Name>CityGroup</Name>',
      '    <CIMFeatureLayer>',
      '      <Name>CityRoads</Name>',
      '      <Title>RoadLayerTitle</Title>',
      '      <Symbology>',
      '        <Renderer>',
      '          <Label>MajorRoads</Label>',
      '        </Renderer>',
      '      </Symbology>',
      '      <DefinitionQuery>kind_major</DefinitionQuery>',
      '      <MinScale>1000</MinScale>',
      '      <MaxScale>50000</MaxScale>',
      '      <Transparency>25</Transparency>',
      '    </CIMFeatureLayer>',
      '  </GroupLayer>',
      '  <GcpkSoftware>XmlPro pro_case</GcpkSoftware>',
      '</ArcGISLocatorPackageFile>',
    ].join("\n"));
    expect(nested.defs.map((d) => d.name)).toEqual([
      "nested", "XmlPro",
    ]);
    expect(nested.refs.map((r) => r.name)).toEqual([
      "CityGroup", "CityRoads", "RoadLayerTitle",
      "MajorRoads", "kind_major", "pro_case",
    ]);
  });

  test("跨文件引用不断链与状态往返", () => {
    const graph = new CodeGraph();
    graph.upsertFile("geo/city.gcpk", MAIN);
    graph.upsertFile("geo/single.gcpk", SINGLE);
    expect(graph.definitionsOf("city")
      .map((d) => d.file))
      .toEqual(["geo/city.gcpk"]);
    expect(graph.referencesOf("lighting_curve")
      .map((r) => r.file))
      .toEqual(["geo/city.gcpk"]);
    expect(graph.referencesOf("single_class")
      .map((r) => r.file)).toEqual(["geo/single.gcpk"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("single")).toHaveLength(1);
    expect(restored.referencesOf("partner"))
      .toHaveLength(1);
  });

  test("散文短词/非 ASCII 不误报", () => {
    const f = parseFileSymbols("geo/flow.gcpk", [
      "{",
      '  "type": "GcpkDataset",',
      '  "Header": { "Manufacturer": "FlowPro hp caf\u00e9_value real_value", "Description": "hello world lighting notes" },',
      '  "GcpkData": { "GcpkFeatureCount": 2, "FeatureCount": 3, "PrimitiveBlockCount": 12 },',
      '  "elements": [["GcpkLocatorPackageData", "GcpkGeospatialData"]]',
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

  test("特殊形：重复 specifier 只首条、通用主干 names 为空、目录路径、.gpk/.lpk/.mpk/.tpk/.mmpk/.mspk/.spk/.slpk/.vtpk/.tpkx/.lyrx/.sld 引用与定位器定义/定位器属性/数据集/定位器包概念元素", () => {
    const f = parseFileSymbols("geo/special.gcpk", [
      "{",
      '  "type": "GcpkDataset",',
      '  "Header": { "Manufacturer": "SpecialModel", "Description": "data/pack.gcpk data/pack.gcpk partner.gcpk partner.gpk partner.lpk partner.mpk partner.tpk partner.mmpk partner.mspk partner.spk partner.slpk partner.vtpk partner.tpkx partner.mapx partner.lyrx partner.sld data.dat" },',
      '  "GcpkData": { "GcpkFeatureCount": 2, "FeatureCount": 3, "PrimitiveBlockCount": 12 },',
      '  "elements": [["GcpkLocatorPackageData", "GcpkGeospatialData"]]',
      "}",
    ].join("\n"));
    expect(f.imports.map((i) => [
      i.specifier, i.names.map((n) => n.imported),
    ])).toEqual([
      ["data/pack.gcpk", ["pack"]],
      ["partner.gcpk", ["partner"]],
      ["partner.gpk", ["partner"]],
      ["partner.lpk", ["partner"]],
      ["partner.mpk", ["partner"]],
      ["partner.tpk", ["partner"]],
      ["partner.mmpk", ["partner"]],
      ["partner.mspk", ["partner"]],
      ["partner.spk", ["partner"]],
      ["partner.slpk", ["partner"]],
      ["partner.vtpk", ["partner"]],
      ["partner.tpkx", ["partner"]],
      ["partner.mapx", ["partner"]],
      ["partner.lyrx", ["partner"]],
      ["partner.sld", ["partner"]],
      ["data.dat", []],
    ]);
    expect(f.refs.map((r) => r.name)).toContain("pack");
    expect(f.refs.map((r) => r.name)).toContain("partner");
    const concept = parseFileSymbols("geo/concept.gcpk", [
      "{",
      '  "type": "GcpkDataset",',
      '  "Header": { "Manufacturer": "ConceptPro concept_case" },',
      '  "GcpkLocatorDefinition": "CityLocatorDefinition locatordefinition_case",',
      '  "LocatorProperties": "CityScheme scheme_case",',
      '  "GcpkDataset": "CityDataset dataset_case",',
      '  "GcpkLocatorPackage": "CityLocatorPackage locatorpackage_case",',
      '  "GcpkData": { "GcpkFeatureCount": 2, "GcpkLocatorPackageCount": 4, "GcpkDatasetCount": 9 },',
      '  "elements": [["GcpkLocatorPackageData", "GcpkGeospatialData"]]',
      "}",
    ].join("\n"));
    expect(concept.defs.map((d) => [d.name, d.kind])).toEqual([
      ["concept", "function"],
      ["ConceptPro", "class"],
      ["CityLocatorDefinition", "class"],
      ["CityScheme", "class"],
      ["CityDataset", "class"],
      ["CityLocatorPackage", "class"],
    ]);
    expect(concept.refs.map((r) => r.name)).toEqual([
      "concept_case", "locatordefinition_case", "scheme_case",
      "dataset_case", "locatorpackage_case",
    ]);
  });

  test("拒绝 .tifw 与 .txt，文案含 ArcGIS locator package geospatial data，inspect code 收 .gcpk", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION_TAIL);
    expect(() => parseFileSymbols("a.gd", MAIN))
      .toThrow(CodeGraphError);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch836-"));
    try {
      mkdirSync(join(dir, "geo"), { recursive: true });
      writeFileSync(join(dir, "geo", "city.gcpk"), MAIN);
      writeFileSync(join(dir, "geo", "single.gcpk"), SINGLE);
      expect(await inspectCode(dir, "city"))
        .toContain("city");
      expect(await inspectCode(dir, "lighting_curve"))
        .toContain("lighting_curve");
      expect(await inspectCode(dir, "single"))
        .toContain("single");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
