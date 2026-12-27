// 第 866 批守卫：代码图谱跨语言第四百七十六步 ER Mapper raster
// header file geospatial data（.ers，本地假仓库）。
// ER Mapper raster header file geospatial data（第866批，跨语言第四百七十六步，`.ers`本批新收）。为ER Mapper 栅格头文件地理空
// 间数据保守形，如elevation.ers（与无扩展名原始栅格数据文件同名同目录的 ASCII 头文件）。真实格式概要（先核对真实格式：GDAL 官方 ERS -- ERMapper .
// ERS 驱动文档载明 GDAL 支持读写带 .ers 头文件的栅格文件（有若干限制），.ers ASCII 格式为 ERMapper 用来标注原始数据文件、提供扩展元数据并为其他格式提供
// 地理配准，.ERS 格式或其变体亦用来存 ERMapper 算法描述、但 GDAL 不支持算法形；头文件中的 PROJ、DATUM、UNITS 值在 ERS 元数据域报告，创建选项含 P
// IXELTYPE（SIGNEDBYTE，GDAL 3.7 起弃用、改用 Int8）、PROJ（如 NUTM11、GEODETIC）、DATUM 与 UNITS（METERS/FEET，默
// 认 METERS）。Esri ArcGIS Pro 栅格格式文档载明 ER Mapper ERS 为 ER Mapper 影像处理软件生成的专有栅格格式、多文件形：头文件扩展名 *.er
// s，数据文件通常与头文件同名而无 *.ers 扩展名、且在头文件中定义，ArcGIS 只读，支持 8/16/32 位有符号与无符号整数及 32 位浮点、多波段，不支持压缩与色彩表。FME
//  ER Mapper ERS Reader/Writer 文档载明 ERS 为用头文件（*.ers）加数据文件（可不同扩展名）的原始格式，头文件含行列数、数据字节序等数据本身信息与地理配
// 准、像元间距、地面控制点等栅格信息，数据文件通常只存纯数据、无头信息，支持 Nodata 值与旋转角，部分 ERS 文件含影像创建与处理算法、FME 不支持。公开真实 .ers 头文件样
// 本为 DatasetHeader Begin … DatasetHeader End 块结构，含 Version、Name（如 "MagLev.ers"）、LastUpdated、Dat
// aSetType（ERStorage 或 Translated）、DataType=Raster、ByteOrder（LSBFirst 或 MSBFirst）、HeaderOffset，
// CoordinateSpace Begin … End 内含 Datum、Projection、CoordinateType、Units、Rotation，RasterInfo Begi
// n … End 内含 CellType（IEEE4ByteReal、Unsigned8BitInteger、Signed16BitInteger 等）、NullCellValue、Cel
// lInfo Begin … End（Xdimension、Ydimension 像元尺寸）、NrOfLines、NrOfCellsPerLine、RegistrationCoord Be
// gin … End（Eastings、Northings）、RegistrationCellX、RegistrationCellY、NrOfBands、BandId Begin … En
// d（Value 波段标识），并可含 RegionInfo；Surfer 文档亦载明 ER Mapper grid 由无后缀二进制数据文件与同名 ASCII 头文件 .ERS 组成、数据文
// 件格式同 .BIL，头文件含行列数与经纬度等信息。`.ers` 为 ASCII 文本形，但本批不按官方块结构逐项校验、不解码官方内部布局，靠特征门控区分，未逐项核各版本细节）：.ers 
// 为 ER Mapper 栅格 ASCII 头文件，存数据集类型、字节序、坐标空间、像元类型与尺寸、行列与波段数、配准坐标等说明而非地理数据本体，像素本体在被标注的原始数据文件中。与 .v
// rt 的区别：.vrt 为 GDAL 虚拟栅格 XML 文件、引用源栅格组合虚拟数据集，.ers 为 ER Mapper ASCII 头文件、标注原始栅格数据文件；与 .ovr 的区别：
// .ovr 为 ArcGIS 栅格金字塔 overview 文件、.ers 为栅格头文件；与 .qix 的区别：.qix 为 GDAL shapefile 四叉树空间索引、.ers 为栅格
// 头文件；与 .atx 的区别：.atx 为 ArcGIS Pro 按字段生成的属性索引、.ers 为栅格头文件；与 .aih 的区别：.aih 为 .ain 的属性索引伴随文件、.ers
//  为栅格头文件；与 .ain 的区别：.ain 为活动字段属性索引文件本体、.ers 为栅格头文件；与 .sbn 的区别：.sbn 为 Esri 空间索引、.ers 为栅格头文件；与 .
// avl 的区别：.avl 为 ArcView 图例文件、.ers 为栅格头文件；与 .3dt 的区别：.3dt 为 ArcGlobe 全球模板文件、.ers 为栅格头文件；与 .sxt/
// .gxt/.mxt 的区别：.sxt 为 ArcScene 场景模板、.gxt 为 ArcCatalog 目录模板、.mxt 为 ArcMap 地图模板、.ers 为栅格头文件；与 .a
// sa/.ama/.aga 的区别：三者为 ArcScene/ArcMap/ArcGlobe 动画、.ers 为栅格头文件；与 .sxd/.3dd 的区别：.sxd 为 ArcScene 
// 场景文档、.3dd 为 ArcGlobe 全球场景文档、.ers 为栅格头文件；与 .pmf 的区别：.pmf 为 Publisher 已发布地图、.ers 为栅格头文件；与 .ecd/
// .msd/.sddraft/.sd 的区别：.ecd 为分类器定义、.msd 为旧版地图服务定义、.sddraft 为暂存前服务定义草稿、.sd 为暂存后服务定义、.ers 为栅格头文件
// ；与连接文件的区别：.sde/.dbconn/.odc 为地理数据库/文档数据库/OLE DB 连接、.ers 为栅格头文件；与图层/地图的区别：.lyrx/.mapx 为Pro图层/地
// 图文件，.ers 只存栅格头信息。项目包为 .ppkx、地图包新形为 .mpkx、地图包旧形为 .mpk、图层包新形为 .lpkx、图层包旧形为 .lpk、地理处理包新形为 .gpkx、
// 地理处理包旧形为 .gpk、瓦片包新形为 .tpkx、瓦片包旧形为 .tpk、矢量瓦片包为 .vtpk、场景图层包为 .slpk、旧版场景图层包为 .spk、移动场景包为 .mspk、移
// 动地图包为 .mmpk、地图为 .mapx、布局为.pagx、图层为 .lyrx、旧版图层为 .lyr、地址定位器包为 .gcpk、地址定位器为 .loc、定位器索引为 .loz、工具箱
// 为 .atbx、Python 工具箱为 .pyt、Pro样式为 .stylx、ArcScene 场景文档为 .sxd、ArcGlobe全球场景文档为 .3dd、地理数据库连接文件为 .s
// de、文档数据库连接文件为 .dbconn、OLE DB 连接文件为 .odc、服务定义草稿文件为 .sddraft、地图服务定义文件为 .msd、分类器定义文件为 .ecd、已发布地图
// 文件为 .pmf、ArcGlobe 动画文件为 .aga、ArcMap 动画文件为 .ama、ArcScene 动画文件为 .asa、ArcMap 地图模板文件为 .mxt、ArcCat
// alog 目录模板文件为 .gxt、ArcScene 场景模板文件为 .sxt、ArcGlobe 全球模板文件为 .3dt、ArcView 图例文件为 .avl、Esri shapefi
// le 空间索引文件为 .sbn、Esri shapefile 属性索引文件为 .ain、Esri shapefile 属性索引伴随文件为 .aih、ArcGIS Pro 按字段属性索引文
// 件为 .atx、GDAL shapefile 空间索引文件为 .qix、ArcGIS 栅格金字塔文件为 .ovr、GDAL 虚拟栅格文件为 .vrt、ER Mapper 栅格头文件为 .
// ers。未逐项核官方内部布局与各版本细节，本批明示自拟保守形、不解压/不读容器、不臆测官方内部布局：不按官方块结构解码、不读容器与外部地理数据本体，计数与软件/概念类元素名按 ER Ma
// pper 栅格头交换量（栅格头文件/栅格头文件定义/栅格头文件属性/数据集/图层/要素图层/栅格图层/符号/渲染器/标注/类别/字段/注记/数据源/工作空间/连接计数、每 ERS 平均符
// 号/图层数等）自拟保守形、不臆测官方元素名；只对文本形（JSON 键值与元素形）作保守登记，真实 DatasetHeader/RasterInfo/CoordinateSpace/Cel
// lType/NrOfLines/NrOfCellsPerLine 等官方块名与键名仅作特征标记与已知元素登记，混 NUL只登记基名。拒绝探针由 `.ers`轮换到 `.ecw`（ECW 
// 压缩栅格文件形，地理交换同族真实扩展名顺延形；.ecw 为 Enhanced Compression Wavelet 压缩栅格文件、最初由 ER Mapper 一系的 Earth Res
// ource Mapping 开发、后归 ERDAS/Hexagon 一系，真实存在、本批仅以 .ecw 作拒绝探针、待后续顺延解析；.ers 本批新收、不再作探针），grep核对 `.e
// cw`拒绝夹具全仓精确匹配零占用（含大小写形 .ECW/.Ecw 无拒绝夹具、a.ecw 零命中；此前全仓无 .ecw 提及、非夹具占用）、无拒绝夹具占用（防子串误伤：describe/
// test 名误伤复核 0，.ecw 等子串命中不算扩展名占用；未选 .rrd 作探针：.rrd 虽为 ERDAS IMAGINE reduced-resolution dataset 栅
// 格金字塔同族真实格式，但全仓精确匹配已有描述性提及、非零占用，登记为残余顺延；未选 .img 作探针：.img 虽为 ERDAS IMAGINE 同族真实格式，但全仓精确匹配已有既有命中
// 、非零占用；未选 .aux.xml 作探针：双扩展名伴随文件形复杂、优先单扩展名真实格式；未选 .bil/.sid/.prj/.shx/.dbf/.dem/.aux 作探针：词形均有既有
// 命中、非零占用；未选 .alg 作探针：.alg 虽为 ER Mapper 算法同族真实格式，但全仓精确匹配已有既有命中、非零占用；未选 .sbx 作探针：.sbx 虽为 shapefi
// le 空间索引伴随同族真实格式，但全仓精确匹配已有描述性提及、非零占用；未选 .fbn/.fbx 作探针：二者虽为只读空间索引同族真实格式，但全仓精确匹配已有描述性提及、非零占用；未选 
// .ixs/.mxs 作探针：二者虽为地理编码索引同族真实格式，但全仓精确匹配已有描述性提及、非零占用；未选 .cpg 作探针：.cpg 虽为 shapefile 代码页同族真实格式，但全
// 仓精确匹配已有描述性提及、非零占用；未选 .apr 作探针：.apr 虽为 ArcView 工程同族真实格式，但全仓精确匹配已有描述性提及、非零占用；未选 .style 作探针：.sty
// le 虽为 ArcGIS 旧版桌面样式同族真实格式，但全仓精确匹配有 .style 属性访问与既有描述性提及、非零占用；未选 .tbx 作探针：.tbx虽为旧版工具箱同族真实格式，但全仓
// 精确匹配已有描述性提及、非零占用；未选 .lox 作探针：.lox 虽为经典定位器索引同族真实格式，但全仓精确匹配已有伴随文件描述性提及、非零占用；未选 .sd 作探针：.sd 全仓精确
// 匹配有 CSS类名与 agg.sd 等既有命中；未选 .ers/.vrt/.ovr/.qix/.atx/.aih/.ain/.sbn/.avl/.3dt/.sxt/.gxt/.mxt/.
// asa/.ama/.aga/.pmf/.ecd/.msd/.sddraft/.odc/.dbconn/.sde/.3dd/.sxd/.stylx/.pyt/.atbx/.loz/.loc
// /.gcpk/.gpk/.lpk/.mpk/.tpk作探针：均已收为 ER Mapper 栅格头/GDAL 虚拟栅格/ArcGIS 栅格金字塔/GDAL shapefile 空间索引/A
// rcGIS Pro 按字段属性索引/Esri shapefile 属性索引伴随/属性索引/空间索引/ArcView 图例/ArcGlobe 全球模板/ArcScene 场景模板/ArcC
// atalog 目录模板/ArcMap 地图模板/ArcScene 动画/ArcMap 动画/ArcGlobe 动画/ArcGIS 已发布地图/Esri 分类器定义/ArcMap 地图服务
// 定义/ArcGIS 服务定义草稿/OLE DB 连接/文档数据库连接/地理数据库连接/全球场景/场景文档/样式/工具箱/包/定位器解析；未选 .gd 作探针：.gd已被用作GDScrip
// t 拒绝用例；未选 .dlx作探针：.dlx已有 menuscript 夹具命中；未选 .cfg/.theme/.material/.fontdata/.stylebox/.curve/
// .scn/.res/.ctex/.mesh/.sample/.cen/.tbt/.mtl/.aprx/.mxd/.qlr/.qml作探针：词形均有既有命中；探针选地理交换形、后续可顺延解
// 析）。专用容忍解析parseErsFile：损坏/任意文本/空/CRLF/BOM/截断不抛错，混NUL只登记基名；特征门控认标记（ERMapper|DatasetHeader|Raste
// rInfo|CoordinateSpace|ErmapperErs|ErsData|ErsExchangeData|ErsRasterHeaderFileData|ErsGeospati
// alData|ERMapperRasterHeaderFile|ArcGISRasterHeaderFile|CIMRasterHeaderFile|ErsRasterHeaderFil
// eDefinition|ErsRasterHeaderFileProperties|ErsDataset|\bErs\b|\bERS\b）且已知数据元素内至少三数值，无特征、数值不足三或
// 无ASCII定义只登记文件基名、引用与导入边一并丢弃，数据数值不登记，未标注散文不取用。登记口径：文件基名剥`.ers`按 function导出（行1，纯数字/非法基名不登记）；Manu
// facturer/Laboratory/DocumentCreator 及Ers/ERMapper/ArcGIS/CIM 软件与概念类元素（含栅格头文件定义/栅格头文件属性/数据集/栅格
// 头文件）首个标识符形词按class、CatalogNumber/UniqueIdentifier/ReportNumber/ModelNumber首词按const分档登记（同名同kind
// 只首个、跨kind并存、与基名同名只基名但仍满足定义门控，非ASCII名不登记）；已知元素值内其余标识符形词引用不算调用、无定义也收集纳入 watched，同名只首个，散文短词不误报。通
// 用名/关键字引用侧未重定义不计、重定义（被登记为定义名或与基名同名）照计。导入：已知元素值内文件名形词（.ers/.vrt/.ovr/.qix/.atx/.aih/.ain/.sbn/.
// avl/.3dt/.sxt/.gxt/.mxt/.asa/.ama/.aga/.pmf/.ecd/.msd/.sddraft/.odc/.dbconn/.sde/.3dd/.sxd/.s
// tylx/.pyt/.atbx/.loz/.loc/.gcpk/.gpk/.lpk/.mpk/.tpk/.mmpk/.mspk/.spk/.slpk/.vtpk/.gpkx/.tpkx/
// .lpkx/.mpkx/.ppkx/.pagx/.mapx/.lyrx/.lyr/.sld/.qpt/.qgd/.qgz/.qgs/.mvt/.o5c/.o5m/.osm/.pbf/.f
// gb/.pmtiles/.mbtiles/.kmz/.gpkg/.shp/.topojson/.geojson/.cityjson/.gml/.mvdxml/.bcf/.ifc/.gbx
// ml/.stf/.evo/其余既有照明与数据扩展名/.dat结尾）逐条登记external边（同specifier只首条，resolvedFile=null不猜本地，names含非通用A
// SCII主干、通用主干为空，导入主干计引用）。符号名大小写敏感。`inspect code` 收 `.ers`。残余：跨语言其余（.ecw 等）与各语言本地文件解析；ER Mapper 
// raster header file geospatial data的数据解码（栅格头文件定义/属性/数据集等价形）、.ecw ECW 压缩栅格文件形顺延（下一残余）、.rrd ERDA
// S IMAGINE reduced-resolution dataset 栅格金字塔文件形、.sbx 空间索引伴随文件形、.tbx 旧版工具箱文件形、.lox 经典定位器索引与 .loc
// .xml 元数据/规则文件形、多词公司/软件名完整登记、非ASCII名、无特征/无ASCII定义文档的引用与导入边、导入本地文件解析（外部文件不猜本地）；既有各语言、电子表格与 PDF 
// 残余不变。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 ER Mapper 栅格头交换量自拟
// （Header/ExchangeTools/ErsData；真实
// .ers 存栅格头说明信息、不含地理数据本体，不按官方
// 内部布局解码、夹具为文本形、不臆测官方内部布局）。
const MAIN = [
  "{",
  '  "type": "CIMRasterHeaderFile",',
  '  "format": "ER Mapper raster header file",',
  '  "metadata": [["name", "city"], ["format", "3dt"]],',
  '  "bbox": [0, 0, 10, 10],',
  '  "Header": {',
  '    "Manufacturer": "AcmeLighting lighting_curve",',
  '    "CatalogNumber": "ARC100 rev_a",',
  '    "ModelNumber": "Ers100 sample_curve",',
  '    "Description": "RasterHeaderFileLighting conflict_curve",',
  '    "Laboratory": "BrightLab shp_dataset",',
  '    "ReportNumber": "RPT2026 partner.ers data.dat",',
  '    "DocumentCreator": "LightingDocs creator_case",',
  '    "UniqueIdentifier": "UID2026 uid_case"',
  "  },",
  '  "ExchangeTools": {',
  '    "ErsSoftware": "LightingPro pro_case",',
  '    "ERMapperSoftware": "ErmapperPro ermapper_case",',
  '    "ErsDataset": "LightingBase base_case",',
  '    "ErsContainer": "ConceptDesk editor_case"',
  "  },",
  '  "transform": { "scale": [0.001, 0.001], "translate": [0, 0] },',
  '  "ErsData": {',
  '    "ErsFeatureCount": 2,',
  '    "FeatureCount": 3,',
  '    "ErsLayerCount": 12,',
  '    "TagCount": 48',
  "  },",
  '  "styleDefinitions": [{ "type": "CIMFeatureLayer", "name": "CityRoads roads_case", "labelClasses": "RoadLabels labels_case" }],',
  '  "elements": [["ErsRasterHeaderFileData", "ErsGeospatialData"]]',
  "}",
].join("\n") + "\n";

const SINGLE = [
  "{",
  '  "type": "ErsDataset",',
  '  "entryCount": 3,',
  '  "bbox": [0, 0, 10, 10],',
  '  "Header": { "Manufacturer": "SoloLighting single_class" },',
  '  "transform": { "scale": [0.001, 0.001], "translate": [0, 0] },',
  '  "ErsData": { "ErsFeatureCount": 2, "FeatureCount": 3, "PrimitiveBlockCount": 12 },',
  '  "elements": [["ErsRasterHeaderFileData", "ErsGeospatialData"]]',
  "}",
].join("\n") + "\n";

const REJECTION_TAIL = "IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch866 code graph ER Mapper raster header file geospatial data", () => {
  test("基名 function、元素定义分档、引用与文件导入边", () => {
    const f = parseFileSymbols("geo/city.ers", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["city", "function", 1, true],
        ["AcmeLighting", "class", 7, true],
        ["ARC100", "const", 8, true],
        ["Ers100", "const", 9, true],
        ["BrightLab", "class", 11, true],
        ["RPT2026", "const", 12, true],
        ["LightingDocs", "class", 13, true],
        ["UID2026", "const", 14, true],
        ["LightingPro", "class", 17, true],
        ["ErmapperPro", "class", 18, true],
        ["LightingBase", "class", 19, true],
        ["ConceptDesk", "class", 20, true],
        ["RoadLabels", "class", 29, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.call, r.enclosing]))
      .toEqual([
        ["lighting_curve", false, "city"],
        ["rev_a", false, "city"],
        ["sample_curve", false, "city"],
        ["RasterHeaderFileLighting", false, "city"],
        ["conflict_curve", false, "city"],
        ["shp_dataset", false, "city"],
        ["partner", false, "city"],
        ["creator_case", false, "city"],
        ["uid_case", false, "city"],
        ["pro_case", false, "city"],
        ["ermapper_case", false, "city"],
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
      ["partner.ers", true, null, ["partner"]],
      ["data.dat", true, null, []],
    ]);
  });

  test("通用名引用不计、与基名同名照计、同名引用只首个", () => {
    const f = parseFileSymbols("geo/generic.ers", [
      "{",
      '  "type": "ErsDataset",',
      '  "Header": { "Manufacturer": "ErsPro2 ermapper ERMapper Ermapper gdal GDAL Gdal ascii Ascii ASCII header Header HEADER ers ERS Ers DatasetHeader RasterInfo CoordinateSpace CellType NrOfLines NrOfCellsPerLine NrOfBands RegistrationCoord CellInfo Xdimension Ydimension BandId ByteOrder DataSetType DataType ERStorage HeaderOffset NullCellValue RegistrationCellX RegistrationCellY Eastings Northings Datum Projection CoordinateType Units Rotation RegionInfo LastUpdated datasetheader rasterinfo coordinatespace celltype nroflines nrofcellsperline nrofbands registrationcoord cellinfo xdimension ydimension bandid byteorder datasettype datatype erstorage headeroffset nullcellvalue registrationcellx registrationcelly eastings northings datum projection coordinatetype units rotation regioninfo lastupdated ERMapperSoftware ERMapperDataset ERMapperRasterHeaderFile ERMapperRasterHeaderFileDefinition ERMapperRasterHeaderFileProperties ArcGISRasterHeaderFile ArcGISRasterHeaderFileDefinition ArcGISRasterHeaderFileProperties ermappersoftware ermapperdataset ermapperrasterheaderfile ermapperrasterheaderfiledefinition ermapperrasterheaderfileproperties arcgisrasterheaderfile arcgisrasterheaderfiledefinition arcgisrasterheaderfileproperties arcgis ArcGIS Arcgis esri ESRI Esri ascii Ascii ASCII header Header HEADER rasterheader RasterHeader rasterheaderfile RasterHeaderFile ers ERS Ers aih AIH Aih arcaih ArcAih arcaihs attributeindexcompanionfile AttributeIndexCompanionFile ain AIN Ain sbn SBN Sbn avl AVL Avl dt DT Dt sxt SXT Sxt gxt GXT Gxt mxt MXT Mxt asa ASA Asa ama AMA Ama aga AGA Aga ermapperers ErmapperErs ermappererss feature features Feature Features rasterheaderfiledefinition rasterheaderfiledefinitions RasterHeaderFileDefinition RasterHeaderFileDefinitions rasterheaderfileproperties rasterheaderfileproperties RasterHeaderFileProperties RasterHeaderFileProperties dataset datasets Dataset Datasets rasterheaderfile rasterheaderfiles RasterHeaderFile RasterHeaderFiles document documents Document Documents lyr LYR Lyr compressed Compressed COMPRESSED ErsFeatureCount FeatureCount ErsRasterHeaderFileCount RasterHeaderFileCount ErsDatasetCount DatasetCount ErsDocumentCount DocumentCount ErsRasterHeaderFileDefinitionCount RasterHeaderFileDefinitionCount ErsRasterHeaderFilePropertiesCount RasterHeaderFilePropertiesCount ErsDatasetCount DatasetCount AverageFeaturesPerErs ersfeaturecount featurecount ersrasterheaderfilecount rasterheaderfilecount ersdatasetcount datasetcount ersdocumentcount documentcount ersrasterheaderfiledefinitioncount rasterheaderfiledefinitioncount ersrasterheaderfilepropertiescount rasterheaderfilepropertiescount ersdatasetcount datasetcount ErsRasterHeaderFileDefinition ErsRasterHeaderFileProperties ErsDataset ErsFeature ErsRasterHeaderFile ErsDocument ersrasterheaderfiledefinition ersrasterheaderfileproperties ersdataset ersfeature ersrasterheaderfile ersdocument rasterheaderfile rasterheaderfiles RasterHeaderFile RasterHeaderFiles page pages mapframe mapframes scalebar northarrow ersrasterheaderfile cimrasterheaderfile arcgis ArcGIS Arcgis esri Esri ESRI layer layers file map maps Map Maps ErsRasterHeaderFileCount MapCount ersrasterheaderfilecount mapcount ErsRasterHeaderFile CIMRasterHeaderFile files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends ErsData ErsExchangeData ErsRasterHeaderFileData ErsGeospatialData ERMapperRasterHeaderFile ERMapperRasterHeaderFile EsriRasterHeaderFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label ErsLayerCount LayerCount ErsFeatureLayerCount FeatureLayerCount ErsRasterLayerCount RasterLayerCount ErsGroupLayerCount GroupLayerCount ErsServiceLayerCount ServiceLayerCount ErsSymbolCount SymbolCount ErsRendererCount RendererCount ErsLabelCount LabelCount ErsClassCount ClassCount ErsFieldCount FieldCount ErsAnnotationCount AnnotationCount ErsDefinitionQueryCount DefinitionQueryCount ErsDataSourceCount DataSourceCount ErsWorkspaceCount WorkspaceCount ErsConnectionCount ConnectionCount ErsLegendCount LegendCount ErsScaleRangeCount ScaleRangeCount AverageSymbolsPerErs AverageLayersPerErs AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness erslayercount layercount ersfeaturelayercount featurelayercount ersrasterlayercount rasterlayercount ersgrouplayercount grouplayercount ersservicelayercount servicelayercount erssymbolcount symbolcount ersrenderercount renderercount erslabelcount labelcount ersclasscount classcount ersfieldcount fieldcount ersannotationcount annotationcount ersdefinitionquerycount definitionquerycount ersdatasourcecount datasourcecount ersworkspacecount workspacecount ersconnectioncount connectioncount erslegendcount legendcount ersscalerangecount scalerangecount averagesymbolsperers averagelayersperers averageclassesperrenderer averagelabelsperlayer ErsSoftware ErsDataset ErsEditor ErsTool ErsPlanner ErsCalculator ErsChecker ErsLibraryManager ErsLibrary ErsConsole ErsRack ErsContainer ArcGISErsSoftware ArcGISSoftware ERMapperRasterHeaderFileSoftware ErsFeatureLayer ErsRasterLayer ErsGroupLayer ErsServiceLayer ErsSymbol ErsRenderer ErsLabel ErsAnnotation ErsDefinitionQuery ErsDataSource ErsWorkspace ErsConnection ErsLegend ErsScaleRange ErsLayer ErsRasterHeaderFile ErsCanvas ErsProject erssoftware ersdataset erseditor erstool ersplanner erscalculator erschecker erslibrarymanager erslibrary ersconsole ersrack erscontainer arcgiserssoftware arcgissoftware ermapperrasterheaderfilesoftware ersfeaturelayer ersrasterlayer ersgrouplayer ersservicelayer erssymbol ersrenderer erslabel ersannotation ersdefinitionquery ersdatasource ersworkspace ersconnection erslegend ersscalerange erslayer ersrasterheaderfile erscanvas ersproject ermapperrasterheaderfile ermapperrasterheaderfile esrirasterheaderfile pro Pro PRO json JSON Json cim CIM Cim rasterheaderfiledocument rasterheaderfiledocuments rasterheaderfiledefinition rasterheaderfiledefinitions cimrasterheaderfiledocument cimfeaturelayer cimrasterlayer cimgrouplayer cimannotationlayer cimlabelclass cimsimplerenderer cimuniquevaluerenderer cimclassbreaksrenderer cimdataconnection cimfeaturetable cimlayer dataconnection dataconnections featuretable featuretables labelclass labelclasses CIMRasterHeaderFile CIMFeatureLayer CIMRasterLayer CIMGroupLayer CIMAnnotationLayer CIMLabelClass CIMSimpleRenderer CIMUniqueValueRenderer CIMClassBreaksRenderer CIMDataConnection CIMFeatureTable CIMLayer RasterHeaderFileDocument RasterHeaderFileDefinitions LabelClasses DataConnection FeatureTable ArcGISPro arcgispro mpk MPK Mpk feature features Feature Features mapdocument mapdocuments MapDocument MapDocuments style stylees Style Stylees maplayout maplayouts MapLayout MapLayouts style styles Style Styles document documents Document Documents mxd MXD Mxd compressed Compressed COMPRESSED MpkFeatureCount FeatureCount MpkStyleCount StyleCount MpkLayoutCount LayoutCount MpkDocumentCount DocumentCount MpkMapDocumentCount MapDocumentCount MpkStyleCount StyleCount MpkMapLayoutCount MapLayoutCount AverageFeaturesPerMpk mpkfeaturecount featurecount mpkstylecount stylecount mpklayoutcount layoutcount mpkdocumentcount documentcount mpkmapdocumentcount mapdocumentcount mpkstylecount stylecount mpkmaplayoutcount maplayoutcount MpkMapDocument MpkStyle MpkMapLayout MpkFeature MpkStyle MpkDocument mpkmapdocument mpkstyle mpkmaplayout mpkfeature mpkstyle mpkdocument mappackage mappackages MapPackage MapPackages page pages mapframe mapframes scalebar northarrow mpkmappackage cimmappackage arcgis ArcGIS Arcgis esri Esri ESRI layer layers file map maps Map Maps MpkMapPackageCount MapCount mpkmappackagecount mapcount MpkMapPackage CIMMapPackage files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends MpkData MpkExchangeData MpkMapPackageData MpkGeospatialData ArcGISMapPackage ArcGISMapPackageFile EsriMapPackageFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label MpkLayerCount LayerCount MpkFeatureLayerCount FeatureLayerCount MpkRasterLayerCount RasterLayerCount MpkGroupLayerCount GroupLayerCount MpkServiceLayerCount ServiceLayerCount MpkSymbolCount SymbolCount MpkRendererCount RendererCount MpkLabelCount LabelCount MpkClassCount ClassCount MpkFieldCount FieldCount MpkAnnotationCount AnnotationCount MpkDefinitionQueryCount DefinitionQueryCount MpkDataSourceCount DataSourceCount MpkWorkspaceCount WorkspaceCount MpkConnectionCount ConnectionCount MpkLegendCount LegendCount MpkScaleRangeCount ScaleRangeCount AverageSymbolsPerMpk AverageLayersPerMpk AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness mpklayercount layercount mpkfeaturelayercount featurelayercount mpkrasterlayercount rasterlayercount mpkgrouplayercount grouplayercount mpkservicelayercount servicelayercount mpksymbolcount symbolcount mpkrenderercount renderercount mpklabelcount labelcount mpkclasscount classcount mpkfieldcount fieldcount mpkannotationcount annotationcount mpkdefinitionquerycount definitionquerycount mpkdatasourcecount datasourcecount mpkworkspacecount workspacecount mpkconnectioncount connectioncount mpklegendcount legendcount mpkscalerangecount scalerangecount averagesymbolspermpk averagelayerspermpk averageclassesperrenderer averagelabelsperlayer MpkSoftware MpkDataset MpkEditor MpkTool MpkPlanner MpkCalculator MpkChecker MpkLibraryManager MpkLibrary MpkConsole MpkRack MpkContainer ArcGISMpkSoftware ArcGISSoftware ArcGISMapPackageFileSoftware MpkFeatureLayer MpkRasterLayer MpkGroupLayer MpkServiceLayer MpkSymbol MpkRenderer MpkLabel MpkAnnotation MpkDefinitionQuery MpkDataSource MpkWorkspace MpkConnection MpkLegend MpkScaleRange MpkLayer MpkStyle MpkCanvas MpkProject mpksoftware mpkdataset mpkeditor mpktool mpkplanner mpkcalculator mpkchecker mpklibrarymanager mpklibrary mpkconsole mpkrack mpkcontainer arcgismpksoftware arcgissoftware arcgismappackagefilesoftware mpkfeaturelayer mpkrasterlayer mpkgrouplayer mpkservicelayer mpksymbol mpkrenderer mpklabel mpkannotation mpkdefinitionquery mpkdatasource mpkworkspace mpkconnection mpklegend mpkscalerange mpklayer mpkstyle mpkcanvas mpkproject arcgismappackagefile arcgismappackage esrimappackagefile pro Pro PRO json JSON Json cim CIM Cim mappackagedocument mappackagedocuments mapdefinition mappackagedefinitions cimmappackagedocument cimfeaturelayer cimrasterlayer cimgrouplayer cimannotationlayer cimlabelclass cimsimplerenderer cimuniquevaluerenderer cimclassbreaksrenderer cimdataconnection cimfeaturetable cimlayer dataconnection dataconnections featuretable featuretables labelclass labelclasses CIMMapPackage CIMFeatureLayer CIMRasterLayer CIMGroupLayer CIMAnnotationLayer CIMLabelClass CIMSimpleRenderer CIMUniqueValueRenderer CIMClassBreaksRenderer CIMDataConnection CIMFeatureTable CIMLayer MapPackageDocument MapPackageDefinitions LabelClasses DataConnection FeatureTable ArcGISPro arcgispro tpk TPK Tpk tile tiles Tile Tiles tilecache tilecaches TileCache TileCaches tilingscheme tilingschemes TilingScheme TilingSchemes levelofdetail levelsofdetail LevelOfDetail LevelsOfDetail bundle bundles Bundle Bundles cache caches Cache Caches lod LOD Lod compact Compact COMPACT TpkTileCount TileCount TpkBundleCount BundleCount TpkLevelCount LevelCount TpkCacheCount CacheCount TpkTileCacheCount TileCacheCount TpkTilingSchemeCount TilingSchemeCount TpkLevelOfDetailCount LevelOfDetailCount AverageTilesPerTpk tpktilecount tilecount tpkbundlecount bundlecount tpklevelcount levelcount tpkcachecount cachecount tpktilecachecount tilecachecount tpktilingschemecount tilingschemecount tpklevelofdetailcount levelofdetailcount TpkTileCache TpkTilingScheme TpkLevelOfDetail TpkTile TpkBundle TpkCache tpktilecache tpktilingscheme tpklevelofdetail tpktile tpkbundle tpkcache tilepackage tilepackages TilePackage TilePackages page pages mapframe mapframes scalebar northarrow tpktilepackage cimtilepackage arcgis ArcGIS Arcgis esri Esri ESRI layer layers file map maps Map Maps TpkTilePackageCount MapCount tpktilepackagecount mapcount TpkTilePackage CIMTilePackage files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends TpkData TpkExchangeData TpkTilePackageData TpkGeospatialData ArcGISTilePackage ArcGISTilePackageFile EsriTilePackageFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label TpkLayerCount LayerCount TpkFeatureLayerCount FeatureLayerCount TpkRasterLayerCount RasterLayerCount TpkGroupLayerCount GroupLayerCount TpkServiceLayerCount ServiceLayerCount TpkSymbolCount SymbolCount TpkRendererCount RendererCount TpkLabelCount LabelCount TpkClassCount ClassCount TpkFieldCount FieldCount TpkAnnotationCount AnnotationCount TpkDefinitionQueryCount DefinitionQueryCount TpkDataSourceCount DataSourceCount TpkWorkspaceCount WorkspaceCount TpkConnectionCount ConnectionCount TpkLegendCount LegendCount TpkScaleRangeCount ScaleRangeCount AverageSymbolsPerTpk AverageLayersPerTpk AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness tpklayercount layercount tpkfeaturelayercount featurelayercount tpkrasterlayercount rasterlayercount tpkgrouplayercount grouplayercount tpkservicelayercount servicelayercount tpksymbolcount symbolcount tpkrenderercount renderercount tpklabelcount labelcount tpkclasscount classcount tpkfieldcount fieldcount tpkannotationcount annotationcount tpkdefinitionquerycount definitionquerycount tpkdatasourcecount datasourcecount tpkworkspacecount workspacecount tpkconnectioncount connectioncount tpklegendcount legendcount tpkscalerangecount scalerangecount averagesymbolspertpk averagelayerspertpk averageclassesperrenderer averagelabelsperlayer TpkSoftware TpkDataset TpkEditor TpkTool TpkPlanner TpkCalculator TpkChecker TpkLibraryManager TpkLibrary TpkConsole TpkRack TpkContainer ArcGISTpkSoftware ArcGISSoftware ArcGISTilePackageFileSoftware TpkFeatureLayer TpkRasterLayer TpkGroupLayer TpkServiceLayer TpkSymbol TpkRenderer TpkLabel TpkAnnotation TpkDefinitionQuery TpkDataSource TpkWorkspace TpkConnection TpkLegend TpkScaleRange TpkLayer TpkStyle TpkCanvas TpkProject tpksoftware tpkdataset tpkeditor tpktool tpkplanner tpkcalculator tpkchecker tpklibrarymanager tpklibrary tpkconsole tpkrack tpkcontainer arcgistpksoftware arcgissoftware arcgistilepackagefilesoftware tpkfeaturelayer tpkrasterlayer tpkgrouplayer tpkservicelayer tpksymbol tpkrenderer tpklabel tpkannotation tpkdefinitionquery tpkdatasource tpkworkspace tpkconnection tpklegend tpkscalerange tpklayer tpkstyle tpkcanvas tpkproject arcgistilepackagefile arcgistilepackage esritilepackagefile pro Pro PRO json JSON Json cim CIM Cim tilepackagedocument tilepackagedocuments mapdefinition tilepackagedefinitions cimtilepackagedocument cimfeaturelayer cimrasterlayer cimgrouplayer cimannotationlayer cimlabelclass cimsimplerenderer cimuniquevaluerenderer cimclassbreaksrenderer cimdataconnection cimfeaturetable cimlayer dataconnection dataconnections featuretable featuretables labelclass labelclasses CIMTilePackage CIMFeatureLayer CIMRasterLayer CIMGroupLayer CIMAnnotationLayer CIMLabelClass CIMSimpleRenderer CIMUniqueValueRenderer CIMClassBreaksRenderer CIMDataConnection CIMFeatureTable CIMLayer TilePackageDocument TilePackageDefinitions LabelClasses DataConnection FeatureTable ArcGISPro arcgispro mmpk MMPK Mmpk locator locators Locator Locators networkdataset networkdatasets NetworkDataset NetworkDatasets basemap basemaps Basemap Basemaps relationshipclass relationshipclasses RelationshipClass RelationshipClasses MmpkLocatorCount LocatorCount MmpkNetworkDatasetCount NetworkDatasetCount MmpkBasemapCount BasemapCount MmpkTableCount TableCount MmpkRelationshipClassCount RelationshipClassCount AverageLocatorsPerMmpk mmpklocatorcount locatorcount mmpknetworkdatasetcount networkdatasetcount mmpkbasemapcount basemapcount mmpktablecount tablecount mmpkrelationshipclasscount relationshipclasscount MmpkLocator MmpkNetworkDataset MmpkBasemap MmpkTable MmpkRelationshipClass mmpklocator mmpknetworkdataset mmpkbasemap mmpktable mmpkrelationshipclass mobilemappackage mobilemappackages MobileMapPackage MobileMapPackages page pages mapframe mapframes scalebar northarrow mmpkmobilemappackage cimmobilemappackage arcgis ArcGIS Arcgis esri Esri ESRI layer layers file map maps Map Maps MmpkMobileMapPackageCount MapCount mmpkmobilemappackagecount mapcount MmpkMobileMapPackage CIMMobileMapPackage cimmobilemappackage mmpkmobilemappackage files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends MmpkData MmpkExchangeData MmpkMobileMapPackageData MmpkGeospatialData ArcGISMobileMapPackage ArcGISMobileMapPackageFile EsriMobileMapPackageFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label MmpkLayerCount LayerCount MmpkFeatureLayerCount FeatureLayerCount MmpkRasterLayerCount RasterLayerCount MmpkGroupLayerCount GroupLayerCount MmpkServiceLayerCount ServiceLayerCount MmpkSymbolCount SymbolCount MmpkRendererCount RendererCount MmpkLabelCount LabelCount MmpkClassCount ClassCount MmpkFieldCount FieldCount MmpkAnnotationCount AnnotationCount MmpkDefinitionQueryCount DefinitionQueryCount MmpkDataSourceCount DataSourceCount MmpkWorkspaceCount WorkspaceCount MmpkConnectionCount ConnectionCount MmpkLegendCount LegendCount MmpkScaleRangeCount ScaleRangeCount AverageSymbolsPerMmpk AverageLayersPerMmpk AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness mmpklayercount layercount mmpkfeaturelayercount featurelayercount mmpkrasterlayercount rasterlayercount mmpkgrouplayercount grouplayercount mmpkservicelayercount servicelayercount mmpksymbolcount symbolcount mmpkrenderercount renderercount mmpklabelcount labelcount mmpkclasscount classcount mmpkfieldcount fieldcount mmpkannotationcount annotationcount mmpkdefinitionquerycount definitionquerycount mmpkdatasourcecount datasourcecount mmpkworkspacecount workspacecount mmpkconnectioncount connectioncount mmpklegendcount legendcount mmpkscalerangecount scalerangecount averagesymbolspermmpk averagelayerspermmpk averageclassesperrenderer averagelabelsperlayer MmpkSoftware MmpkDataset MmpkEditor MmpkTool MmpkPlanner MmpkCalculator MmpkChecker MmpkLibraryManager MmpkLibrary MmpkConsole MmpkRack MmpkContainer ArcGISMmpkSoftware ArcGISSoftware ArcGISMobileMapPackageFileSoftware MmpkFeatureLayer MmpkRasterLayer MmpkGroupLayer MmpkServiceLayer MmpkSymbol MmpkRenderer MmpkLabel MmpkAnnotation MmpkDefinitionQuery MmpkDataSource MmpkWorkspace MmpkConnection MmpkLegend MmpkScaleRange MmpkLayer MmpkStyle MmpkCanvas MmpkProject mmpksoftware mmpkdataset mmpkeditor mmpktool mmpkplanner mmpkcalculator mmpkchecker mmpklibrarymanager mmpklibrary mmpkconsole mmpkrack mmpkcontainer arcgismmpksoftware arcgissoftware arcgismobilemappackagefilesoftware mmpkfeaturelayer mmpkrasterlayer mmpkgrouplayer mmpkservicelayer mmpksymbol mmpkrenderer mmpklabel mmpkannotation mmpkdefinitionquery mmpkdatasource mmpkworkspace mmpkconnection mmpklegend mmpkscalerange mmpklayer mmpkstyle mmpkcanvas mmpkproject arcgismobilemappackagefile arcgismobilemappackage esrimobilemappackagefile pro Pro PRO json JSON Json cim CIM Cim mobilemobilemappackagedocument mobilemobilemappackagedocuments mapdefinition mobilemobilemappackagedefinitions cimmobilemobilemappackagedocument cimfeaturelayer cimrasterlayer cimgrouplayer cimannotationlayer cimlabelclass cimsimplerenderer cimuniquevaluerenderer cimclassbreaksrenderer cimdataconnection cimfeaturetable cimlayer dataconnection dataconnections featuretable featuretables labelclass labelclasses CIMMobileMapPackage CIMFeatureLayer CIMRasterLayer CIMGroupLayer CIMAnnotationLayer CIMLabelClass CIMSimpleRenderer CIMUniqueValueRenderer CIMClassBreaksRenderer CIMDataConnection CIMFeatureTable CIMLayer MobileMapPackageDocument MobileMapPackageDefinitions LabelClasses DataConnection FeatureTable ArcGISPro arcgispro lyrx LYRX Lyrx arcgis ArcGIS Arcgis esri Esri ESRI layer layers file files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends LyrxData LyrxExchangeData LyrxLayerData LyrxGeospatialData ArcGISLayer ArcGISProLayerFile EsriProLayerFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label LyrxLayerCount LayerCount LyrxFeatureLayerCount FeatureLayerCount LyrxRasterLayerCount RasterLayerCount LyrxGroupLayerCount GroupLayerCount LyrxServiceLayerCount ServiceLayerCount LyrxSymbolCount SymbolCount LyrxRendererCount RendererCount LyrxLabelCount LabelCount LyrxClassCount ClassCount LyrxFieldCount FieldCount LyrxAnnotationCount AnnotationCount LyrxDefinitionQueryCount DefinitionQueryCount LyrxDataSourceCount DataSourceCount LyrxWorkspaceCount WorkspaceCount LyrxConnectionCount ConnectionCount LyrxLegendCount LegendCount LyrxScaleRangeCount ScaleRangeCount AverageSymbolsPerLyrx AverageLayersPerLyrx AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness lyrxlayercount layercount lyrxfeaturelayercount featurelayercount lyrxrasterlayercount rasterlayercount lyrxgrouplayercount grouplayercount lyrxservicelayercount servicelayercount lyrxsymbolcount symbolcount lyrxrenderercount renderercount lyrxlabelcount labelcount lyrxclasscount classcount lyrxfieldcount fieldcount lyrxannotationcount annotationcount lyrxdefinitionquerycount definitionquerycount lyrxdatasourcecount datasourcecount lyrxworkspacecount workspacecount lyrxconnectioncount connectioncount lyrxlegendcount legendcount lyrxscalerangecount scalerangecount averagesymbolsperlyrx averagelayersperlyrx averageclassesperrenderer averagelabelsperlayer LyrxSoftware LyrxDataset LyrxEditor LyrxTool LyrxPlanner LyrxCalculator LyrxChecker LyrxLibraryManager LyrxLibrary LyrxConsole LyrxRack LyrxContainer ArcGISLyrxSoftware ArcGISSoftware ArcGISProLayerFileSoftware LyrxFeatureLayer LyrxRasterLayer LyrxGroupLayer LyrxServiceLayer LyrxSymbol LyrxRenderer LyrxLabel LyrxAnnotation LyrxDefinitionQuery LyrxDataSource LyrxWorkspace LyrxConnection LyrxLegend LyrxScaleRange LyrxLayer LyrxStyle LyrxCanvas LyrxProject lyrxsoftware lyrxdataset lyrxeditor lyrxtool lyrxplanner lyrxcalculator lyrxchecker lyrxlibrarymanager lyrxlibrary lyrxconsole lyrxrack lyrxcontainer arcgislyrxsoftware arcgissoftware arcgisprolayerfilesoftware lyrxfeaturelayer lyrxrasterlayer lyrxgrouplayer lyrxservicelayer lyrxsymbol lyrxrenderer lyrxlabel lyrxannotation lyrxdefinitionquery lyrxdatasource lyrxworkspace lyrxconnection lyrxlegend lyrxscalerange lyrxlayer lyrxstyle lyrxcanvas lyrxproject arcgisprolayerfile arcgislayer esriprolayerfile pro Pro PRO json JSON Json cim CIM Cim layerdocument layerdocuments styledefinition styledefinitions cimlayerdocument cimfeaturelayer cimrasterlayer cimgrouplayer cimannotationlayer cimlabelclass cimsimplerenderer cimuniquevaluerenderer cimclassbreaksrenderer cimdataconnection cimfeaturetable cimlayer dataconnection dataconnections featuretable featuretables labelclass labelclasses CIMLayerDocument CIMFeatureLayer CIMRasterLayer CIMGroupLayer CIMAnnotationLayer CIMLabelClass CIMSimpleRenderer CIMUniqueValueRenderer CIMClassBreaksRenderer CIMDataConnection CIMFeatureTable CIMLayer LayerDocument StyleDefinitions LabelClasses DataConnection FeatureTable ArcGISPro arcgispro lyr LYR Lyr arcgis ArcGIS Arcgis esri Esri ESRI layer layers file files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends LyrData LyrExchangeData LyrLayerData LyrGeospatialData ArcGISLayer ArcGISLayerFile EsriLayerFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label LyrLayerCount LayerCount LyrFeatureLayerCount FeatureLayerCount LyrRasterLayerCount RasterLayerCount LyrGroupLayerCount GroupLayerCount LyrServiceLayerCount ServiceLayerCount LyrSymbolCount SymbolCount LyrRendererCount RendererCount LyrLabelCount LabelCount LyrClassCount ClassCount LyrFieldCount FieldCount LyrAnnotationCount AnnotationCount LyrDefinitionQueryCount DefinitionQueryCount LyrDataSourceCount DataSourceCount LyrWorkspaceCount WorkspaceCount LyrConnectionCount ConnectionCount LyrLegendCount LegendCount LyrScaleRangeCount ScaleRangeCount AverageSymbolsPerLyr AverageLayersPerLyr AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness lyrlayercount layercount lyrfeaturelayercount featurelayercount lyrrasterlayercount rasterlayercount lyrgrouplayercount grouplayercount lyrservicelayercount servicelayercount lyrsymbolcount symbolcount lyrrenderercount renderercount lyrlabelcount labelcount lyrclasscount classcount lyrfieldcount fieldcount lyrannotationcount annotationcount lyrdefinitionquerycount definitionquerycount lyrdatasourcecount datasourcecount lyrworkspacecount workspacecount lyrconnectioncount connectioncount lyrlegendcount legendcount lyrscalerangecount scalerangecount averagesymbolsperlyr averagelayersperlyr averageclassesperrenderer averagelabelsperlayer LyrSoftware LyrDataset LyrEditor LyrTool LyrPlanner LyrCalculator LyrChecker LyrLibraryManager LyrLibrary LyrConsole LyrRack LyrContainer ArcGISLyrSoftware ArcGISSoftware ArcGISLayerFileSoftware LyrFeatureLayer LyrRasterLayer LyrGroupLayer LyrServiceLayer LyrSymbol LyrRenderer LyrLabel LyrAnnotation LyrDefinitionQuery LyrDataSource LyrWorkspace LyrConnection LyrLegend LyrScaleRange LyrLayer LyrStyle LyrCanvas LyrProject lyrsoftware lyrdataset lyreditor lyrtool lyrplanner lyrcalculator lyrchecker lyrlibrarymanager lyrlibrary lyrconsole lyrrack lyrcontainer arcgislyrsoftware arcgissoftware arcgislayerfilesoftware lyrfeaturelayer lyrrasterlayer lyrgrouplayer lyrservicelayer lyrsymbol lyrrenderer lyrlabel lyrannotation lyrdefinitionquery lyrdatasource lyrworkspace lyrconnection lyrlegend lyrscalerange lyrlayer custom_gain custom_gain custom_gain custom_gain icon main" },',
      '  "ErsData": { "ErsFeatureCount": 2, "FeatureCount": 3, "PrimitiveBlockCount": 12 },',
      '  "elements": [["ErsRasterHeaderFileData", "ErsGeospatialData"]],',
      "}",
    ].join("\n"));
    expect(f.refs.map((r) => r.name)).toEqual([
      "custom_gain",
    ]);
    const named = parseFileSymbols("geo/lighting.ers", [
      "{",
      '  "type": "ErsDataset",',
      '  "Header": { "Manufacturer": "lighting", "Description": "lighting other_gain" },',
      '  "ErsData": { "ErsFeatureCount": 2, "FeatureCount": 3, "PrimitiveBlockCount": 12 },',
      '  "elements": [["ErsRasterHeaderFileData", "ErsGeospatialData"]]',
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
      ["shortdata", '{"type": "ErsDataset", "format": "ER Mapper raster header file", "Manufacturer": "SoloLighting single_class", "ErsFeatureCount": 2}\n'],
      ["nodef", '{"type": "ErsDataset", "format": "ER Mapper raster header file", "Description": "partner.o5c", "ErsData": {"ErsFeatureCount": 2, "FeatureCount": 3, "MpkLayerCount": 12}, "elements": [["ErsRasterHeaderFileData", "ErsGeospatialData"]]}'],
      ["empty", ""],
      ["nulcase", SINGLE.replace("SoloLighting", "SoloLighting\u0000")],
    ] as const) {
      const f = parseFileSymbols(`geo/${name}.ers`, source);
      expect(f.defs.map((d) => d.name)).toEqual([name]);
      expect(f.refs).toEqual([]);
      expect(f.imports).toEqual([]);
    }
    const head = parseFileSymbols("geo/head.ers", SINGLE);
    expect(head.defs.map((d) => d.name)).toEqual([
      "head", "SoloLighting",
    ]);
    expect(head.refs.map((r) => r.name)).toEqual([
      "single_class",
    ]);
    const alta = parseFileSymbols("geo/alta.ers",
      SINGLE.replaceAll("ErsDataset", "ReportContainer"));
    expect(alta.defs.map((d) => d.name)).toEqual([
      "alta", "SoloLighting",
    ]);
    const altb = parseFileSymbols("geo/altb.ers",
      SINGLE.replaceAll("ErsDataset", "ReportContainer")
        .replaceAll("ErsData", "ReportData"));
    expect(altb.defs.map((d) => d.name)).toEqual([
      "altb", "SoloLighting",
    ]);
    const altc = parseFileSymbols("geo/altc.ers",
      SINGLE.replaceAll("ErsDataset", "ReportContainer")
        .replaceAll("ErsData", "ReportData")
        .replaceAll('"ErsRasterHeaderFileData"', '"segments"')
        .replaceAll('"ErsGeospatialData"', '"segments"'));
    expect(altc.defs.map((d) => d.name)).toEqual(["altc"]);
    expect(altc.refs).toEqual([]);
    expect(altc.imports).toEqual([]);
  });

  test("损坏/截断/CRLF/BOM 容忍，数字基名、大写与连字符", () => {
    const bom = parseFileSymbols("geo/bom_case.ers",
      "\uFEFF" + MAIN.replaceAll("\n", "\r\n"));
    expect(bom.defs.map((d) => d.name)).toContain("bom_case");
    expect(bom.refs.map((r) => r.name)).toContain("lighting_curve");
    expect(bom.imports.map((i) => i.specifier))
      .toContain("partner.ers");
    const truncated = parseFileSymbols("geo/trunc.ers",
      SINGLE + '"ErsLayerCount": 2');
    expect(truncated.defs.map((d) => d.name)).toEqual([
      "trunc", "SoloLighting",
    ]);
    expect(truncated.refs.map((r) => r.name)).toEqual([
      "single_class",
    ]);
    const numeric = parseFileSymbols("geo/123.ers", SINGLE);
    expect(numeric.defs.map((d) => d.name)).toEqual([
      "SoloLighting",
    ]);
    expect(numeric.refs.map((r) => [r.name, r.enclosing]))
      .toEqual([["single_class", null]]);
    const upper = parseFileSymbols("geo/UPPER.ERS", SINGLE);
    expect(upper.defs[0]!.name).toBe("UPPER");
    const hyphen = parseFileSymbols("geo/my-template.ers", SINGLE);
    expect(hyphen.defs[0]!.name).toBe("my-template");
    const layered = parseFileSymbols(
      "geo/city.mapx.ers", SINGLE);
    expect(layered.defs[0]!.name).toBe("city.mapx");
    const headerBase = parseFileSymbols(
      "geo/roads.ers", SINGLE);
    expect(headerBase.defs[0]!.name).toBe("roads");
    const xml = parseFileSymbols("geo/elemform.ers", [
      '<ERMapperRasterHeaderFile version="3.2">',
      '  <Name>XmlRasterHeaderFile xml_case</Name>',
      '  <ErsSoftware>XmlPro pro_case</ErsSoftware>',
      '  <ErsRasterHeaderFileDefinition>CityRasterHeaderFileDefinition rasterheaderfiledefinition_case</ErsRasterHeaderFileDefinition>',
      '  <RasterHeaderFileProperties>CityScheme scheme_case</RasterHeaderFileProperties>',
      '  <Title>RasterHeaderFileTitleText xml_title</Title>',
      '  <datasource>partner.shp</datasource>',
      '  <DatasetHeader>partner.ers</DatasetHeader>',
      '  <GeoTransform>440720, 60, 0, 3751320, 0, -60</GeoTransform>',
      '  <Symbology>UniqueValueRenderer symbology_case</Symbology>',
      '  <DefinitionQuery>RoadQuery query_case</DefinitionQuery>',
      '  <LabelClasses>RoadLabels labels_case</LabelClasses>',
      '  <ErsFeatureCount>2</ErsFeatureCount>',
      '  <FeatureCount>3</FeatureCount>',
      '  <ErsLayerCount>12</ErsLayerCount>',
      '  <ErsRasterHeaderFileCount>4</ErsRasterHeaderFileCount>',
      '  <ErsDatasetCount>9</ErsDatasetCount>',
      '</ERMapperRasterHeaderFile>',
    ].join("\n"));
    expect(xml.defs.map((d) => d.name)).toEqual([
      "elemform", "XmlPro", "CityRasterHeaderFileDefinition", "CityScheme",
      "RoadLabels",
    ]);
    expect(xml.refs.map((r) => r.name)).toEqual([
      "XmlRasterHeaderFile", "xml_case", "pro_case", "rasterheaderfiledefinition_case",
      "scheme_case", "RasterHeaderFileTitleText",
      "xml_title", "partner", "UniqueValueRenderer",
      "symbology_case", "RoadQuery", "query_case", "labels_case",
    ]);
    expect(xml.imports.map((i) => i.specifier)).toEqual([
      "partner.shp", "partner.ers",
    ]);
    const nested = parseFileSymbols("geo/nested.ers", [
      '<ERMapperRasterHeaderFile version="3.2">',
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
      '  <ErsSoftware>XmlPro pro_case</ErsSoftware>',
      '</ERMapperRasterHeaderFile>',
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
    graph.upsertFile("geo/city.ers", MAIN);
    graph.upsertFile("geo/single.ers", SINGLE);
    expect(graph.definitionsOf("city")
      .map((d) => d.file))
      .toEqual(["geo/city.ers"]);
    expect(graph.referencesOf("lighting_curve")
      .map((r) => r.file))
      .toEqual(["geo/city.ers"]);
    expect(graph.referencesOf("single_class")
      .map((r) => r.file)).toEqual(["geo/single.ers"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("single")).toHaveLength(1);
    expect(restored.referencesOf("partner"))
      .toHaveLength(1);
  });

  test("散文短词/非 ASCII 不误报", () => {
    const f = parseFileSymbols("geo/flow.ers", [
      "{",
      '  "type": "ErsDataset",',
      '  "Header": { "Manufacturer": "FlowPro hp caf\u00e9_value real_value", "Description": "hello world lighting notes" },',
      '  "ErsData": { "ErsFeatureCount": 2, "FeatureCount": 3, "PrimitiveBlockCount": 12 },',
      '  "elements": [["ErsRasterHeaderFileData", "ErsGeospatialData"]]',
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

  test("特殊形：重复 specifier 只首条、通用主干 names 为空、目录路径、.ers/.vrt/.ovr/.qix/.atx/.aih/.ain/.sbn/.avl/.3dt/.sxt/.gxt/.mxt/.asa/.ama/.aga/.pmf/.ecd/.msd/.sddraft/.odc/.dbconn/.sde/.3dd/.sxd/.stylx/.pyt/.atbx/.loz/.loc/.gcpk/.gpk/.lpk/.mpk/.tpk/.mmpk/.mspk/.spk/.slpk/.vtpk/.tpkx/.lyrx/.sld 引用与栅格头文件定义/栅格头文件属性/数据集/栅格头文件概念元素", () => {
    const f = parseFileSymbols("geo/special.ers", [
      "{",
      '  "type": "ErsDataset",',
      '  "Header": { "Manufacturer": "SpecialModel", "Description": "data/pack.ers data/pack.ers partner.ers partner.vrt partner.ovr partner.qix partner.atx partner.aih partner.ain partner.sbn partner.avl partner.3dt partner.sxt partner.gxt partner.mxt partner.asa partner.ama partner.aga partner.pmf partner.ecd partner.msd partner.sddraft partner.odc partner.dbconn partner.sde partner.3dd partner.sxd partner.stylx partner.pyt partner.atbx partner.loz partner.loc partner.gcpk partner.gpk partner.lpk partner.mpk partner.tpk partner.mmpk partner.mspk partner.spk partner.slpk partner.vtpk partner.tpkx partner.mapx partner.lyrx partner.sld data.dat" },',
      '  "ErsData": { "ErsFeatureCount": 2, "FeatureCount": 3, "PrimitiveBlockCount": 12 },',
      '  "elements": [["ErsRasterHeaderFileData", "ErsGeospatialData"]]',
      "}",
    ].join("\n"));
    expect(f.imports.map((i) => [
      i.specifier, i.names.map((n) => n.imported),
    ])).toEqual([
      ["data/pack.ers", ["pack"]],
      ["partner.ers", ["partner"]],
      ["partner.vrt", ["partner"]],
      ["partner.ovr", ["partner"]],
      ["partner.qix", ["partner"]],
      ["partner.atx", ["partner"]],
      ["partner.aih", ["partner"]],
      ["partner.ain", ["partner"]],
      ["partner.sbn", ["partner"]],
      ["partner.avl", ["partner"]],
      ["partner.3dt", ["partner"]],
      ["partner.sxt", ["partner"]],
      ["partner.gxt", ["partner"]],
      ["partner.mxt", ["partner"]],
      ["partner.asa", ["partner"]],
      ["partner.ama", ["partner"]],
      ["partner.aga", ["partner"]],
      ["partner.pmf", ["partner"]],
      ["partner.ecd", ["partner"]],
      ["partner.msd", ["partner"]],
      ["partner.sddraft", ["partner"]],
      ["partner.odc", ["partner"]],
      ["partner.dbconn", ["partner"]],
      ["partner.sde", ["partner"]],
      ["partner.3dd", ["partner"]],
      ["partner.sxd", ["partner"]],
      ["partner.stylx", ["partner"]],
      ["partner.pyt", ["partner"]],
      ["partner.atbx", ["partner"]],
      ["partner.loz", ["partner"]],
      ["partner.loc", ["partner"]],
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
    const concept = parseFileSymbols("geo/concept.ers", [
      "{",
      '  "type": "ErsDataset",',
      '  "Header": { "Manufacturer": "ConceptPro concept_case" },',
      '  "ErsRasterHeaderFileDefinition": "CityRasterHeaderFileDefinition rasterheaderfiledefinition_case",',
      '  "RasterHeaderFileProperties": "CityScheme scheme_case",',
      '  "ErsDataset": "CityDataset dataset_case",',
      '  "ERMapperDataset": "CityErmapperDataset ermapperdataset_case",',
      '  "ErsRasterHeaderFile": "CityRasterHeaderFile rasterheaderfile_case",',
      '  "ErsData": { "ErsFeatureCount": 2, "ErsRasterHeaderFileCount": 4, "ErsDatasetCount": 9 },',
      '  "elements": [["ErsRasterHeaderFileData", "ErsGeospatialData"]]',
      "}",
    ].join("\n"));
    expect(concept.defs.map((d) => [d.name, d.kind])).toEqual([
      ["concept", "function"],
      ["ConceptPro", "class"],
      ["CityRasterHeaderFileDefinition", "class"],
      ["CityScheme", "class"],
      ["CityDataset", "class"],
      ["CityErmapperDataset", "class"],
      ["CityRasterHeaderFile", "class"],
    ]);
    expect(concept.refs.map((r) => r.name)).toEqual([
      "concept_case", "rasterheaderfiledefinition_case", "scheme_case",
      "dataset_case", "ermapperdataset_case", "rasterheaderfile_case",
    ]);
  });

  test("拒绝 .tifw 与 .txt，文案含 ER Mapper raster header file geospatial data，inspect code 收 .ers", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION_TAIL);
    expect(() => parseFileSymbols("a.gd", MAIN))
      .toThrow(CodeGraphError);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch866-"));
    try {
      mkdirSync(join(dir, "geo"), { recursive: true });
      writeFileSync(join(dir, "geo", "city.ers"), MAIN);
      writeFileSync(join(dir, "geo", "single.ers"), SINGLE);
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
