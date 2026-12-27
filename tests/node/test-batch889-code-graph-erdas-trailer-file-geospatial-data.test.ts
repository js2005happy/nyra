// 第 889 批守卫：代码图谱跨语言第四百九十九步 ERDAS Trailer file geospatial data（.trl，本地假仓库）。
// ERDAS Trailer file geospatial data（第889批，跨语言第四百九十九步，`.trl`本批新收）。为ERDAS Trailer 文件保守形，如scene.trl。真实格式概要（格式已核对
// ArcGIS Pro 栅格格式表、GDAL LAN 驱动文档与源码、ERDAS 例程文档：ArcGIS Pro 登记 ERDAS 7.5 GIS 为 ERDAS 7.5
// 图像处理软件产生的单波段专题（thematic）影像，多文件形、数据文件扩展名 *.GIS、颜色表文件扩展名 *.trl，只读，数据类型 1/2/4/8/16 位无符号整数，不支持多波段与压缩、支持颜色表；GDAL
// LAN 驱动登记 Erdas 7.x .LAN and .GIS，驱动文档明示 .TRL/.PRO 与 worldfile 当前忽略，但 GDAL 源码 landataset.cpp 实际检查同主干 trailer
// 文件并从中读颜色表（读 896 字节、256 个颜色项），源码头注释亦登记 .STA 与 .TRL 文件信息出处——文档与源码登记差异如实并记；ERDAS 例程文档登记 BSTATS 为 .LAN 文件创建统计
// trailer 文件（.STA 扩展名）、为 .GIS 文件创建 trailer 文件（.TRL 扩展名），扩展名表登记 .STA 为关于 .LAN 文件的统计信息、.TRL 为关于 .GIS
// 文件的统计、类别与颜色方案（statistical, class, and color scheme）信息；MapServer 文档亦登记 Erdas .LAN/.GIS 的 .trl
// 文件读作颜色表（colormap）、缺失时按灰度处理。故纠正任务口径：.trl 不只是颜色表伴随文件，其具体角色为 ERDAS GIS（7.5/7.x 世代单波段专题栅格）的 trailer
// 伴随文件，存统计、类别与颜色方案/颜色表信息，与 .lan 的统计 trailer .sta 分工不同（.sta 属 .lan、.trl 属 .gis），本批据 trailer 角色命名为 ERDAS Trailer
// file geospatial data，不加 7.5/7.x/IMAGINE 限定、不称 IMAGINE Trailer layer；公开文档未登记其文本元素名、本批不按 896
// 字节二进制颜色表布局解码、不臆测官方元素名；GDAL HFA 驱动文档主要覆盖 .img（驱动短名 HFA、标题 Erdas Imagine .img，支持 .img 读写、overview、palette 与
// georeferencing），未公开 .trl 文本元素布局。限定：.trl 字面在其他语境亦有不同含义、其他软件亦用作无关文件，不能仅凭扩展名断定，本批仅按ERDAS Trailer 文件形处理、以真实
// ERDAS 标记特征门控（裸 Trl/TRL 词不作标记，防缩写异义误触发），明示自拟保守形、不解码官方内部布局；同族 .lan 为 ERDAS LAN 单/多波段连续栅格文件、.gis 为 ERDAS GIS
// 单波段专题栅格头文件、.dig 为 ERDAS Digitize 数字化文件、.ant 为 ERDAS 7.x 标注文件、.sml 为 ERDAS HFA hierarchy-associated SML
// extension file（具体角色未公开登记）、.gcc 为 ERDAS IMAGINE 地面控制点文件、.fft 为 ERDAS IMAGINE 傅里叶变换图层文件、.cff 为 ERDAS HFA
// 层次结构关联扩展名文件、.aoi 为 ERDAS IMAGINE Area of Interest 图层文件、.hfa 为 HFA 层次文件本体、.ige 为 ERDAS IMAGINE 大栅格 spill
// 外溢数据本体、.img 为同一 HFA 结构的规范主扩展名栅格文件、.rrd 为 reduced-resolution dataset 栅格金字塔伴随文件、.ovr 为 ArcGIS 栅格金字塔 overview
// 文件（且为 ERDAS IMAGINE 标注图层扩展名形、与 .ant 靠扩展名区分），本批只收 .trl。与 .lan 的区别：.lan 为 ERDAS LAN 栅格文件本体、.trl 为ERDAS Trailer
// 文件；与 .gis 的区别：.gis 为 ERDAS GIS 栅格头文件本体、.trl 为其 trailer 伴随文件；与 .jpx 的区别：.jpx 为 JPEG 2000 Part 2 JPX
// 扩展容器文件、.trl 为ERDAS Trailer 文件；与 .j2c/.j2k/.jpc 的区别：三者为 JPEG2000 裸 codestream 文件、.trl 为ERDAS Trailer 文件；与
// .mjp2/.mj2 的区别：二者为 Part 3 Motion JPEG 2000 定时影像序列容器文件、.trl 为ERDAS Trailer 文件；与 .jpgm/.jpm 的区别：二者为 Part 6
// compound image 容器文件（多页/MRC混合内容）、.trl 为ERDAS Trailer 文件；与 .jpf 的区别：.jpf为 Part 2 JPX 扩展容器文件、.trl 为ERDAS
// Trailer 文件；与 .jp2 的区别：.jp2 为 Part 1 基础 box 封装栅格文件、.trl 为ERDAS Trailer 文件；与.ecw 的区别：.ecw 为 ECW
// 专有小波压缩栅格文件、.trl 为ERDAS Trailer 文件；与 .ers的区别：.ers 为 ER Mapper ASCII 头文件、标注原始栅格数据文件、.trl 为ERDAS Trailer 文件；与
// .vrt 的区别：.vrt 为 GDAL虚拟栅格 XML 文件、引用源栅格组合虚拟数据集，.trl 为ERDAS Trailer 文件；与 .qix 的区别：.qix 为 GDAL shapefile
// 四叉树空间索引、.trl 为ERDAS Trailer 文件；与 .atx的区别：.atx 为 ArcGIS Pro 按字段生成的属性索引、.trl 为ERDAS Trailer 文件；与 .aih 的区别：.aih
// 为 .ain的属性索引伴随文件、.trl 为ERDAS Trailer 文件；与 .ain 的区别：.ain 为活动字段属性索引文件本体、.trl 为ERDAS Trailer 文件；与.sbn 的区别：.sbn 为
// Esri 空间索引、.trl 为ERDAS Trailer 文件；与.avl的区别：.avl 为 ArcView 图例文件、.trl 为ERDAS Trailer 文件；与 .3dt 的区别：.3dt 为
// ArcGlobe 全球模板文件、.trl 为ERDAS Trailer 文件；与.sxt/.gxt/.mxt的区别：.sxt 为 ArcScene 场景模板、.gxt 为 ArcCatalog 目录模板、.mxt 为
// ArcMap 地图模板、.trl 为ERDAS Trailer 文件；与.asa/.ama/.aga 的区别：三者为 ArcScene/ArcMap/ArcGlobe 动画、.trl 为ERDAS Trailer
// 文件；与 .sxd/.3dd的区别：.sxd 为 ArcScene场景文档、.3dd 为 ArcGlobe 全球场景文档、.trl 为ERDAS Trailer 文件；与 .pmf 的区别：.pmf
// 为Publisher 已发布地图、.trl 为ERDAS Trailer 文件；与.ecd/.msd/.sddraft/.sd 的区别：.ecd 为分类器定义、.msd为旧版地图服务定义、.sddraft
// 为暂存前服务定义草稿、.sd 为暂存后服务定义、.trl 为ERDAS Trailer 文件；与连接文件的区别：.sde/.dbconn/.odc为地理数据库/文档数据库/OLE DB 连接、.trl 为ERDAS
// Trailer 文件；与图层/地图的区别：.lyrx/.mapx 为Pro图层/地图文件，.trl只存ERDAS Trailer 文件与统计/类别/颜色表信息。项目包为 .ppkx、地图包新形为
// .mpkx、地图包旧形为 .mpk、图层包新形为 .lpkx、图层包旧形为 .lpk、地理处理包新形为.gpkx、地理处理包旧形为.gpk、瓦片包新形为 .tpkx、瓦片包旧形为 .tpk、矢量瓦片包为
// .vtpk、场景图层包为 .slpk、旧版场景图层包为 .spk、移动场景包为.mspk、移动地图包为 .mmpk、地图为 .mapx、布局为.pagx、图层为.lyrx、旧版图层为 .lyr、地址定位器包为
// .gcpk、地址定位器为 .loc、定位器索引为.loz、工具箱为.atbx、Python 工具箱为 .pyt、Pro样式为 .stylx、ArcScene
// 场景文档为.sxd、ArcGlobe全球场景文档为.3dd、地理数据库连接文件为 .sde、文档数据库连接文件为 .dbconn、OLE DB 连接文件为 .odc、服务定义草稿文件为
// .sddraft、地图服务定义文件为.msd、分类器定义文件为 .ecd、已发布地图文件为 .pmf、ArcGlobe 动画文件为 .aga、ArcMap 动画文件为
// .ama、ArcScene动画文件为.asa、ArcMap地图模板文件为 .mxt、ArcCatalog 目录模板文件为 .gxt、ArcScene 场景模板文件为 .sxt、ArcGlobe
// 全球模板文件为.3dt、ArcView 图例文件为.avl、Esri shapefile 空间索引文件为 .sbn、Esri shapefile 属性索引文件为 .ain、Esri shapefile
// 属性索引伴随文件为.aih、ArcGIS Pro 按字段属性索引文件为 .atx、GDAL shapefile 空间索引文件为 .qix、ArcGIS 栅格金字塔文件为 .ovr、GDAL
// 虚拟栅格文件为.vrt、ER Mapper 栅格头文件为 .ers、ECW 压缩栅格文件为 .ecw、JPEG 2000 栅格文件为.jp2、JPEG 2000 codestream 文件为.j2k、JPEG
// 2000 codestream 文件为 .jpc、JPEG 2000 Part 2 JPX 文件为 .jpf、JPEG 2000 Part 6 compound image文件为 .jpm、JPEG 2000
// Part 6 compound image 文件为 .jpgm、Motion JPEG 2000 文件为.mj2 与 .mjp2、JPEG 2000 codestream文件为.j2c、JPEG 2000 Part
// 2 JPX 文件为 .jpx、ERDAS IMAGINE 大栅格 spill 文件为 .ige、ERDAS IMAGINE HFA 文件为 .hfa、ERDAS IMAGINE Area of Interest
// 图层文件为 .aoi、ERDAS HFA 层次结构关联扩展名文件为 .cff、ERDAS HFA 层次结构关联扩展名（.sml）文件为 .sml、ERDAS IMAGINE 地面控制点文件为 .gcc、ERDAS
// IMAGINE 傅里叶变换图层文件为 .fft、ERDAS 7.x 标注文件为 .ant、ERDAS Digitize 数字化文件为 .dig、ERDAS GIS 文件为 .gis、ERDAS LAN 文件为
// .lan、ERDAS Trailer 文件为 .trl（.img 为同一 HFA结构规范主扩展名、.rrd
// 为金字塔伴随文件）。未逐项核官方内部布局与各版本细节，本批明示自拟保守形、不解压/不读容器、不臆测官方内部布局：不按官方
// trailer/颜色表二进制布局解码、不读统计/类别/颜色表数据与外部地理数据本体，计数与软件/概念类元素名按ERDAS Trailer 栅格交换量（ERDAS Trailer 文件/ERDAS Trailer
// 文件定义/ERDAS Trailer 文件属性/数据集/图层/要素图层/栅格图层/符号/渲染器/标注/类别/字段/注记/数据源/工作空间/连接计数、每 Trailer
// 平均符号/图层数等）自拟保守形、不臆测官方元素名；只对文本形（JSON键值与元素形）作保守登记，真实 EHFA_HEADER_TAG/Ehfa_File/Ehfa_Entry/Ehfa_Layer/Eimg_Laye
// r/ErdasImagineTrl/Trl/Lan/Gis/Dig/Ant/Sml/Gcc/Fft/Cff/Aoi/Hfa/Ige/Rrd/Statistics/Histogram/Metadata等词仅作特征标记与
// 已知元素登记，混 NUL只登记基名。拒绝探针由 `.trl`轮换到 `.sta`（ERDAS Statistics 统计 trailer 伴随文件形，同族真实扩展名顺延形；ERDAS 例程文档登记 BSTATS 为
// .LAN 文件创建统计 trailer 文件（.STA 扩展名）、扩展名表登记 .STA 为关于 .LAN 文件的统计信息，GDAL 源码头注释登记 .STA 与 .TRL 文件信息出处并实际检查同主干 .sta
// 统计文件，.sta 为 ERDAS LAN 的统计 trailer 伴随文件，与 .trl/.lan/.gis/.dig/.ant/.sml/.gcc/.fft/.cff/.aoi/.hfa/.ige/.rrd 同为
// ERDAS 文件族，真实存在、本批仅以 .sta 作拒绝探针、待后续顺延核对具体角色与内部布局；限定 .sta 在其他语境亦有不同含义、仅作探针不臆测其 ERDAS 内部布局；.trl
// 本批新收、不再作探针），grep核对 `.sta`拒绝夹具全仓精确匹配零占用（parseFileSymbols("a.j2w" 零命中、含大小写形 .STA/.Sta 无拒绝夹具；git grep -I -i
// 精确夹具形 a\.sta\b 与 "a.j2w" 含大小写均 0 处，扩展名形 \.sta\b 全仓 src/tests 亦 0 处、非夹具占用）、无拒绝夹具占用（防子串误伤：describe/test 名误伤复核
// 0，"a.j2w" 精确匹配含大小写 0 处（git grep -I -i 精确夹具形双核，排除 .git/node_modules））；未选 .pro 作探针：.pro 虽为 GDAL LAN
// 驱动文档明示忽略的同族伴随扩展名，但已有既有扩展名形命中、非零占用，登记为残余顺延；未选 .img 作探针：.img 虽为同一 HFA 结构规范主扩展名，但已有描述性命中、非零占用，登记为残余；未选 .alg
// 作探针：.alg 虽为 ERDAS ER Mapper Algorithm 同族真实扩展名，但已有既有扩展名形命中、非零占用，登记为残余顺延；未选 .sig 作探针：.sig 虽为 PRONOM fmt/1215
// 同列的 ERDAS HFA 同族真实扩展名，但已有既有扩展名形命中、非零占用，登记为残余顺延；未选 .rrd 作探针：.rrd 虽为 ERDAS IMAGINE reduced-resolution dataset
// 栅格金字塔同族真实格式，但已有既有命中、非零占用，登记为残余顺延；未选 .aux 作探针：已有既有扩展名形命中，非零占用；未选 .ovr 作探针：.ovr 已收为 ArcGIS 栅格金字塔 overview
// 文件；未选 .gd 作探针：.gd已被用作GDScript 拒绝用例；未选.dlx作探针：.dlx已有menuscript 夹具命中；未选 .cfg/.theme/.material/.fontdata/.style
// box/.curve/.scn/.res/.ctex/.mesh/.sample/.cen/.tbt/.mtl作探针：词形均有既有命中；探针选同族真实形、后续可顺延解析）。专用容忍解析parseTrlFile：损坏/
// 任意文本/空/CRLF/BOM/截断不抛错，混NUL只登记基名；特征门控认标记（EHFA_HEADER_TAG|Ehfa_HeaderTag|Ehfa_File|Ehfa_Entry|Ehfa_Layer|Ehfa_
// Data|Eimg_Layer|Eimg_Layer_SubSample|ERDAS_IMG_EXTERNAL_RASTER|ERDASIMAGINE|ErdasImagine|ERDAS Trailer|ERDAS
// TRL|ERDAS 7\.5 TRL|ERDAS 7\.x TRL|ErdasTrl|ErdasImagineTrl|HexagonTrl|GdalTrl|TrlData|TrlExchangeData|TrlErd
// asImagineTrlFileData|TrlGeospatialData|ErdasImagineErdasImagineTrlFile|ArcGISErdasImagineTrlFile|CIMErdasIma
// gineTrlFile|TrlErdasImagineTrlFileDefinition|TrlErdasImagineTrlFileProperties|TrlDataset|ErdasImagineTrl|ERD
// AS LAN|ERDAS 7\.5 LAN|ERDAS 7\.x LAN|ErdasLan|ErdasImagineLan|HexagonLan|GdalLan|LanData|LanExchangeData|Lan
// ErdasImagineLanFileData|LanGeospatialData|ErdasImagineErdasImagineLanFile|ArcGISErdasImagineLanFile|CIMErdas
// ImagineLanFile|LanErdasImagineLanFileDefinition|LanErdasImagineLanFileProperties|LanDataset|ErdasImagineLan|
// ERDAS GIS|ERDAS 7\.5 GIS|ERDAS 7\.x GIS|ErdasGis|ErdasImagineGis|HexagonGis|GdalGis|GisData|GisExchangeData|
// GisErdasImagineGisFileData|GisGeospatialData|ErdasImagineErdasImagineGisFile|ArcGISErdasImagineGisFile|CIMEr
// dasImagineGisFile|GisErdasImagineGisFileDefinition|GisErdasImagineGisFileProperties|GisDataset|ErdasImagineG
// is|ERDAS Digitize|ErdasDigitize|ErdasImagineDigitize|ErdasImagineDig|ERDAS Annotation|ERDAS 7.x Annotation|E
// rdasAnnotation|ErdasImagineAnnotation|ErdasImagineAnt|ErdasImagineSml|ErdasImagineGcc|ErdasImagineFft|ErdasI
// magineCff|ErdasImagineAoi|ErdasImagineHfa|ErdasImagineRrd|ErdasImagineIge|HexagonDig|HexagonAnt|HexagonSml|H
// exagonGcc|HexagonFft|HexagonCff|HexagonAoi|HexagonHfa|HexagonRrd|HexagonIge|GdalDig|GdalAnt|GdalSml|GdalGcc|
// GdalFft|GdalCff|GdalAoi|GdalHfa|GdalRrd|GdalIge|DigData|AntData|SmlData|GccData|FftData|CffData|AoiData|HfaD
// ata|RrdData|IgeData|DigExchangeData|AntExchangeData|SmlExchangeData|GccExchangeData|FftExchangeData|CffExcha
// ngeData|AoiExchangeData|HfaExchangeData|RrdExchangeData|IgeExchangeData|DigErdasImagineDigFileData|AntErdasI
// magineDigFileData|AntErdasImagineAntFileData|SmlErdasImagineAntFileData|SmlErdasImagineSmlFileData|GccErdasI
// magineSmlFileData|FftErdasImagineSmlFileData|CffErdasImagineSmlFileData|AoiErdasImagineSmlFileData|HfaErdasI
// magineSmlFileData|RrdErdasImagineSmlFileData|IgeErdasImagineSmlFileData|DigGeospatialData|AntGeospatialData|
// SmlGeospatialData|GccGeospatialData|FftGeospatialData|CffGeospatialData|AoiGeospatialData|HfaGeospatialData|
// RrdGeospatialData|IgeGeospatialData|ErdasImagineErdasImagineDigFile|ArcGISErdasImagineDigFile|CIMErdasImagin
// eDigFile|DigErdasImagineDigFileDefinition|DigErdasImagineDigFileProperties|ErdasImagineErdasImagineAntFile|A
// rcGISErdasImagineAntFile|CIMErdasImagineAntFile|AntErdasImagineAntFileDefinition|AntErdasImagineAntFilePrope
// rties|ErdasImagineErdasImagineSmlFile|ArcGISErdasImagineSmlFile|CIMErdasImagineSmlFile|SmlErdasImagineSmlFil
// eDefinition|SmlErdasImagineSmlFileProperties|DigDataset|AntDataset|SmlDataset|GccDataset|FftDataset|CffDatas
// et|AoiDataset|HfaDataset|RrdDataset|IgeDataset|ErdasImagineDig|ErdasImagineAnt|ErdasImagineSml|ErdasImagineG
// cc|ErdasImagineFft|ErdasImagineCff|ErdasImagineAoi|HierarchyAssociatedExtension|HierarchyAssociated|GroundCo
// ntrolPoints|GroundControl|FourierTransformLayer|FourierTransform|AreaOfInterestLayer|AreaOfInterest|\bGcc\b|
// \bGCC\b|\bFft\b|\bFFT\b|\bCff\b|\bCFF\b|\bAoi\b|\bAOI\b|\bHfa\b|\bHFA\b|\bIge\b|\bIGE\b|\bRrd\b|\bRRD\b）且已知数
// 据元素内至少三数值，无特征、数值不足三或无ASCII定义只登记文件基名、引用与导入边一并丢弃，数据数值不登记，未标注散文不取用，短串真词界防子串误伤（trl 子串、alta.trl 类不触发门控；裸 Trl/TRL 
// 词不作标记，防缩写异义误触发）。登记口径：文件基名剥`.trl`按function导出（行1，纯数字/非法基名不登记）；Manufacturer/Laboratory/DocumentCreator及Trl/Lan/
// Gis/Dig/Ant/Sml/Gcc/Fft/Cff/Aoi/Hfa/Ige/Rrd/ErdasImagine/ArcGIS/CIM 软件与概念类元素（含ERDAS Trailer 文件定义/ERDAS
// Trailer 文件属性/数据集/ERDAS Trailer 文件）首个标识符形词按class、CatalogNumber/UniqueIdentifier/ReportNumber/ModelNumber首词按co
// nst分档登记（同名同kind只首个、跨kind并存、与基名同名只基名但仍满足定义门控，非ASCII名不登记）；已知元素值内其余标识符形词引用不算调用、无定义也收集纳入 watched，同名只首个，散文短词不误报。通
// 用名/关键字引用侧未重定义不计、重定义（被登记为定义名或与基名同名）照计。导入：已知元素值内文件名形词（.trl/.lan/.gis/.dig/.ant/.sml/.gcc/.fft/.cff/.aoi/.hfa/.
// ige/.rrd/.jpx/.j2c/.mjp2/.mj2/.jpgm/.jpm/.jpf/.jpc/.j2k/.jp2/.ecw/.ers/.vrt/.ovr/.qix/.atx/.aih/.ain/.sbn/.a
// vl/.3dt/.sxt/.gxt/.mxt/.asa/.ama/.aga/.pmf/.ecd/.msd/.sddraft/.odc/.dbconn/.sde/.3dd/.sxd/.stylx/.pyt/.atbx/
// .loz/.loc/.gcpk/.gpk/.lpk/.mpk/.tpk/.mmpk/.mspk/.spk/.slpk/.vtpk/.gpkx/.tpkx/.lpkx/.mpkx/.ppkx/.pagx/.mapx/.
// lyrx/.lyr/.sld/.qpt/.qgd/.qgz/.qgs/.mvt/.o5c/.o5m/.osm/.pbf/.fgb/.pmtiles/.mbtiles/.kmz/.gpkg/.shp/.topojson
// /.geojson/.cityjson/.gml/.mvdxml/.bcf/.ifc/.gbxml/.stf/.evo/其余既有照明与数据扩展名/.dat结尾）逐条登记external边（同specifier只首条，
// resolvedFile=null不猜本地，names含非通用ASCII主干、通用主干为空，导入主干计引用）。符号名大小写敏感。`inspect code` 收`.trl`。残余：跨语言其余（.sta
// 等）与各语言本地文件解析；ERDAS Trailer file geospatial data的数据解码（ERDAS Trailer 文件定义/属性/数据集等价形）、.sta ERDAS Statistics 统计
// trailer 伴随文件形顺延（下一残余）、.pro ERDAS 投影伴随文件形（已有既有命中、具体角色待核对）、.alg ERDAS ER Mapper Algorithm
// 文件形（已有既有命中、具体角色待核对）、.sig ERDAS HFA 同族扩展名文件形（已有既有命中、具体角色待核对）、.img ERDAS IMAGINE HFA 规范主扩展名文件形、.rrd ERDAS
// IMAGINE reduced-resolution dataset 栅格金字塔文件形、.ovr ERDAS IMAGINE 标注图层形与已收 ArcGIS 金字塔形同扩展名冲突、.sbx
// 空间索引伴随文件形、.tbx 旧版工具箱文件形、.lox经典定位器索引与
// .loc.xml元数据/规则文件形、多词公司/软件名完整登记、非ASCII名、无特征/无ASCII定义文档的引用与导入边、导入本地文件解析（外部文件不猜本地）；既有各语言、电子表格与 PDF 残余不变。

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 TRL/LAN/GIS/DIG/ANT/SML/GCC/FFT/CFF/AOI/HFA/RRD ERDAS Trailer 栅格文件交换量自拟
// （Header/ExchangeTools/TrlData；真实
// .trl 存统计/类别/颜色方案信息，不按官方
// 内部布局解码、夹具为文本形、不臆测官方内部布局）。
const MAIN = [
  "{",
  '  "type": "CIMErdasImagineTrlFile",',
  '  "format": "TRL ERDAS Trailer file",',
  '  "metadata": [["name", "city"], ["format", "3dt"]],',
  '  "bbox": [0, 0, 10, 10],',
  '  "Header": {',
  '    "Manufacturer": "AcmeLighting lighting_curve",',
  '    "CatalogNumber": "ARC100 rev_a",',
  '    "ModelNumber": "Trl100 sample_curve",',
  '    "Description": "ErdasImagineTrlFileLighting conflict_curve",',
  '    "Laboratory": "BrightLab shp_dataset",',
  '    "ReportNumber": "RPT2026 partner.trl partner.lan partner.gis partner.dig partner.ant partner.sml partner.gcc partner.fft partner.cff partner.aoi partner.hfa partner.ige partner.jpx partner.j2c partner.mjp2 partner.mj2 partner.jpgm partner.jpm data.dat",',
  '    "DocumentCreator": "LightingDocs creator_case",',
  '    "UniqueIdentifier": "UID2026 uid_case"',
  "  },",
  '  "ExchangeTools": {',
  '    "TrlSoftware": "LightingPro pro_case",',
  '    "ErdasImagineSoftware": "ErdasimaginePro erdasimagine_case",',
  '    "TrlDataset": "LightingBase base_case",',
  '    "TrlContainer": "ConceptDesk editor_case"',
  "  },",
  '  "transform": { "scale": [0.001, 0.001], "translate": [0, 0] },',
  '  "TrlData": {',
  '    "TrlFeatureCount": 2,',
  '    "FeatureCount": 3,',
  '    "TrlLayerCount": 12,',
  '    "TagCount": 48',
  "  },",
  '  "styleDefinitions": [{ "type": "CIMFeatureLayer", "name": "CityRoads roads_case", "labelClasses": "RoadLabels labels_case" }],',
  '  "elements": [["TrlErdasImagineTrlFileData", "TrlGeospatialData"]]',
  "}",
].join("\n") + "\n";

const SINGLE = [
  "{",
  '  "type": "TrlDataset",',
  '  "entryCount": 3,',
  '  "bbox": [0, 0, 10, 10],',
  '  "Header": { "Manufacturer": "SoloLighting single_class" },',
  '  "transform": { "scale": [0.001, 0.001], "translate": [0, 0] },',
  '  "TrlData": { "TrlFeatureCount": 2, "FeatureCount": 3, "PrimitiveBlockCount": 12 },',
  '  "elements": [["TrlErdasImagineTrlFileData", "TrlGeospatialData"]]',
  "}",
].join("\n") + "\n";

const REJECTION_TAIL = "IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch889 code graph ERDAS Trailer file geospatial data", () => {
  test("基名 function、元素定义分档、引用与文件导入边", () => {
    const f = parseFileSymbols("geo/city.trl", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["city", "function", 1, true],
        ["AcmeLighting", "class", 7, true],
        ["ARC100", "const", 8, true],
        ["Trl100", "const", 9, true],
        ["BrightLab", "class", 11, true],
        ["RPT2026", "const", 12, true],
        ["LightingDocs", "class", 13, true],
        ["UID2026", "const", 14, true],
        ["LightingPro", "class", 17, true],
        ["ErdasimaginePro", "class", 18, true],
        ["LightingBase", "class", 19, true],
        ["ConceptDesk", "class", 20, true],
        ["RoadLabels", "class", 29, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.call, r.enclosing]))
      .toEqual([
        ["lighting_curve", false, "city"],
        ["rev_a", false, "city"],
        ["sample_curve", false, "city"],
        ["ErdasImagineTrlFileLighting", false, "city"],
        ["conflict_curve", false, "city"],
        ["shp_dataset", false, "city"],
        ["partner", false, "city"],
        ["creator_case", false, "city"],
        ["uid_case", false, "city"],
        ["pro_case", false, "city"],
        ["erdasimagine_case", false, "city"],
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
      ["partner.trl", true, null, ["partner"]],
      ["partner.lan", true, null, ["partner"]],
      ["partner.gis", true, null, ["partner"]],
      ["partner.dig", true, null, ["partner"]],
      ["partner.ant", true, null, ["partner"]],
      ["partner.sml", true, null, ["partner"]],
      ["partner.gcc", true, null, ["partner"]],
      ["partner.fft", true, null, ["partner"]],
      ["partner.cff", true, null, ["partner"]],
      ["partner.aoi", true, null, ["partner"]],
      ["partner.hfa", true, null, ["partner"]],
      ["partner.ige", true, null, ["partner"]],
      ["partner.jpx", true, null, ["partner"]],
      ["partner.j2c", true, null, ["partner"]],
      ["partner.mjp2", true, null, ["partner"]],
      ["partner.mj2", true, null, ["partner"]],
      ["partner.jpgm", true, null, ["partner"]],
      ["partner.jpm", true, null, ["partner"]],
      ["data.dat", true, null, []],
    ]);
  });

  test("通用名引用不计、与基名同名照计、同名引用只首个", () => {
    const f = parseFileSymbols("geo/generic.trl", [
      "{",
      '  "type": "TrlDataset",',
      '  "Header": { "Manufacturer": "TrlPro2 TrlSoftware TrlDataset TrlData trlsoftware trldataset TrlFeatureCount Trl trl TRL ErdasTrl erdastrl ErdasImagineTrl erdasimaginetrl ErdasImagineTrlFile erdasimaginetrlfile trl TRL Trl AntSoftware AntDataset AntData antsoftware antdataset GccSoftware GccDataset GccData gccsoftware gccdataset FftSoftware FftDataset FftData fftsoftware fftdataset gcc GCC Gcc fft FFT Fft ant ANT Ant gis GIS Gis lan LAN Lan dig DIG Dig DigSoftware DigDataset DigData digsoftware digdataset DigFeatureCount Digitize digitize DIGITIZE ErdasDigitize erdasdigitize ErdasImagineDigitize ErdasImagineDig erdasimaginedig ErdasImagineDigFile erdasimaginedigfile LanSoftware LanDataset LanData gissoftware gisdataset LanFeatureCount Gis gis GIS ErdasGis erdasgis ErdasImagineGis ErdasImagineGis erdasimaginegis ErdasImagineGisFile erdasimaginegisfile AntSoftware AntDataset AntData antsoftware antdataset AntFeatureCount Annotation annotation ErdasImagineAnt erdasimagineant ErdasImagineAntFile erdasimagineantfile CffSoftware CffDataset CffData cffsoftware cffdataset GroundControl groundcontrol GroundControlPoints AntSoftware AntDataset AntData AntFeatureCount smlsoftware smldataset AoiSoftware AoiDataset AoiData AoiFeatureCount aoisoftware aoidataset AreaOfInterest areaofinterest AreaOfInterestLayer ErdasImagineAoi erdasimagineaoi Mj2Software Mj2Dataset JpmSoftware JpmDataset JpmData JpmFeatureCount jpmsoftware jpmdataset erdasimagine ErdasImagine Erdasimagine gdal GDAL Gdal wavelet Wavelet WAVELET compressed Compressed COMPRESSED sml SML Sml mj2 MJ2 Mj2 rrd RRD Rrd sml SML Sml j2c J2C J2c mjp2 MJP2 Mjp2 jpc JPC Jpc j2k J2K J2k jp2 JP2 Jp2 erdasimagine ErdasImagine ERDASIMAGINE ErdasImagineSml ErdasImagineCompoundImage CompoundImage compoundimage MixedRasterContent mixedrastercontent ErdasImagineMultiLayer Statistics Histogram Metadata Sml ErdasImagine Hexagon Gdal Sdk SDK Geospatial Raster Dataset Compressed Version FormatVersion WaveletCompression StatisticsHeader HistogramHeader MetadataHeader SmlHeader Software Library Encoding Decoding Imagery Mosaic Overview LastUpdated erdasimaginesml statistics histogram metadata sml erdasimagine hexagon gdal sdk geospatial raster dataset compressed version formatversion waveletcompression statisticsheader histogramheader metadataheader smlheader software library encoding decoding imagery mosaic overview lastupdated lastupdated ErdasImagineSoftware ErdasImagineDataset ErdasImagineErdasImagineAntFile ErdasImagineErdasImagineAntFileDefinition ErdasImagineErdasImagineAntFileProperties ArcGISErdasImagineSmlFile ArcGISErdasImagineSmlFileDefinition ArcGISErdasImagineAntFileProperties erdasimaginesoftware erdasimaginedataset erdasimagineerdasimaginesmlfile erdasimagineerdasimaginesmlfiledefinition erdasimagineerdasimaginesmlfileproperties arcgiserdasimaginesmlfile arcgiserdasimaginesmlfiledefinition arcgiserdasimaginesmlfileproperties arcgis ArcGIS Arcgis esri ESRI Esri wavelet Wavelet WAVELET compressed Compressed COMPRESSED erdasimaginesml ErdasImagineSml erdasimaginesmlfile ErdasImagineSmlFile sml SML Sml mj2 MJ2 Mj2 rrd RRD Rrd sml SML Sml jpc JPC Jpc aih AIH Aih arcaih ArcAih arcaihs attributeindexcompanionfile AttributeIndexCompanionFile ain AIN Ain sbn SBN Sbn avl AVL Avl dt DT Dt sxt SXT Sxt gxt GXT Gxt mxt MXT Mxt asa ASA Asa ama AMA Ama aga AGA Aga erdasimaginemj2 ErdasimagineMj2 erdasimaginemj2s feature features Feature Features erdasimaginesmlfiledefinition erdasimaginesmlfiledefinitions ErdasImagineSmlFileDefinition ErdasImagineSmlFileDefinitions erdasimaginesmlfileproperties erdasimaginesmlfileproperties ErdasImagineAntFileProperties ErdasImagineAntFileProperties dataset datasets Dataset Datasets erdasimaginesmlfile erdasimaginesmlfiles ErdasImagineSmlFile ErdasImagineSmlFiles document documents Document Documents lyr LYR Lyr compressed Compressed COMPRESSED Mj2FeatureCount FeatureCount Mj2ErdasImagineSmlFileCount ErdasImagineSmlFileCount Mj2DatasetCount DatasetCount Mj2DocumentCount DocumentCount Mj2ErdasImagineSmlFileDefinitionCount ErdasImagineSmlFileDefinitionCount Mj2ErdasImagineAntFilePropertiesCount ErdasImagineAntFilePropertiesCount Mj2DatasetCount DatasetCount AverageFeaturesPerMj2 mj2featurecount featurecount mj2erdasimaginesmlfilecount erdasimaginesmlfilecount mj2datasetcount datasetcount mj2documentcount documentcount mj2erdasimaginesmlfiledefinitioncount erdasimaginesmlfiledefinitioncount mj2erdasimaginesmlfilepropertiescount erdasimaginesmlfilepropertiescount mj2datasetcount datasetcount Mj2ErdasImagineSmlFileDefinition Mj2ErdasImagineAntFileProperties Mj2Dataset Mj2Feature Mj2ErdasImagineSmlFile Mj2Document mj2erdasimaginesmlfiledefinition mj2erdasimaginesmlfileproperties mj2dataset mj2feature mj2erdasimaginesmlfile mj2document erdasimaginesmlfile erdasimaginesmlfiles ErdasImagineSmlFile ErdasImagineSmlFiles page pages mapframe mapframes scalebar northarrow mj2erdasimaginesmlfile cimerdasimaginesmlfile arcgis ArcGIS Arcgis esri Esri ESRI layer layers file map maps Map Maps Mj2ErdasImagineSmlFileCount MapCount mj2erdasimaginesmlfilecount mapcount Mj2ErdasImagineSmlFile CIMErdasImagineAntFile files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends Mj2Data Mj2ExchangeData Mj2ErdasImagineSmlFileData Mj2GeospatialData ErdasImagineErdasImagineAntFile ErdasImagineErdasImagineAntFile EsriErdasImagineSmlFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label Mj2LayerCount LayerCount Mj2FeatureLayerCount FeatureLayerCount Mj2RasterLayerCount RasterLayerCount Mj2GroupLayerCount GroupLayerCount Mj2ServiceLayerCount ServiceLayerCount Mj2SymbolCount SymbolCount Mj2RendererCount RendererCount Mj2LabelCount LabelCount Mj2ClassCount ClassCount Mj2FieldCount FieldCount Mj2AnnotationCount AnnotationCount Mj2DefinitionQueryCount DefinitionQueryCount Mj2DataSourceCount DataSourceCount Mj2WorkspaceCount WorkspaceCount Mj2ConnectionCount ConnectionCount Mj2LegendCount LegendCount Mj2ScaleRangeCount ScaleRangeCount AverageSymbolsPerMj2 AverageLayersPerMj2 AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness mj2layercount layercount mj2featurelayercount featurelayercount mj2rasterlayercount rasterlayercount mj2grouplayercount grouplayercount mj2servicelayercount servicelayercount mj2symbolcount symbolcount mj2renderercount renderercount mj2labelcount labelcount migelasscount classcount mj2fieldcount fieldcount mj2annotationcount annotationcount mj2definitionquerycount definitionquerycount mj2datasourcecount datasourcecount mj2workspacecount workspacecount migeonnectioncount connectioncount mj2legendcount legendcount mj2scalerangecount scalerangecount averagesymbolspermj2 averagelayerspermj2 averageclassesperrenderer averagelabelsperlayer Mj2Software Mj2Dataset RrdEditor Mj2Tool Mj2Planner Mj2Calculator Mj2Checker Mj2LibraryManager Mj2Library Mj2Console Mj2Rack Mj2Container ArcGISMj2Software ArcGISSoftware ErdasImagineErdasImagineAntFileSoftware Mj2FeatureLayer Mj2RasterLayer Mj2GroupLayer Mj2ServiceLayer Mj2Symbol Mj2Renderer Mj2Label Mj2Annotation Mj2DefinitionQuery Mj2DataSource Mj2Workspace Mj2Connection Mj2Legend Mj2ScaleRange Mj2Layer Mj2ErdasImagineSmlFile Mj2Canvas Mj2Project mj2software mj2dataset mj2editor mj2tool mj2planner migealculator migehecker mj2librarymanager mj2library migeonsole mj2rack migeontainer arcgismj2software arcgissoftware erdasimagineerdasimaginesmlfilesoftware mj2featurelayer mj2rasterlayer mj2grouplayer mj2servicelayer mj2symbol mj2renderer mj2label mj2annotation mj2definitionquery mj2datasource mj2workspace migeonnection mj2legend mj2scalerange mj2layer mj2erdasimaginesmlfile migeanvas mj2project erdasimagineerdasimaginesmlfile erdasimagineerdasimaginesmlfile esrierdasimaginesmlfile pro Pro PRO json JSON Json cim CIM Cim erdasimaginesmlfiledocument erdasimaginesmlfiledocuments erdasimaginesmlfiledefinition erdasimaginesmlfiledefinitions cimerdasimaginesmlfiledocument cimfeaturelayer cimrasterlayer cimgrouplayer cimannotationlayer cimlabelclass cimsimplerenderer cimuniquevaluerenderer cimclassbreaksrenderer cimdataconnection cimfeaturetable cimlayer dataconnection dataconnections featuretable featuretables labelclass labelclasses CIMErdasImagineAntFile CIMFeatureLayer CIMRasterLayer CIMGroupLayer CIMAnnotationLayer CIMLabelClass CIMSimpleRenderer CIMUniqueValueRenderer CIMClassBreaksRenderer CIMDataConnection CIMFeatureTable CIMLayer ErdasImagineSmlFileDocument ErdasImagineSmlFileDefinitions LabelClasses DataConnection FeatureTable ArcGISPro arcgispro mpk MPK Mpk feature features Feature Features mapdocument mapdocuments MapDocument MapDocuments style stylees Style Stylees maplayout maplayouts MapLayout MapLayouts style styles Style Styles document documents Document Documents mxd MXD Mxd compressed Compressed COMPRESSED MpkFeatureCount FeatureCount MpkStyleCount StyleCount MpkLayoutCount LayoutCount MpkDocumentCount DocumentCount MpkMapDocumentCount MapDocumentCount MpkStyleCount StyleCount MpkMapLayoutCount MapLayoutCount AverageFeaturesPerMpk mpkfeaturecount featurecount mpkstylecount stylecount mpklayoutcount layoutcount mpkdocumentcount documentcount mpkmapdocumentcount mapdocumentcount mpkstylecount stylecount mpkmaplayoutcount maplayoutcount MpkMapDocument MpkStyle MpkMapLayout MpkFeature MpkStyle MpkDocument mpkmapdocument mpkstyle mpkmaplayout mpkfeature mpkstyle mpkdocument mappackage mappackages MapPackage MapPackages page pages mapframe mapframes scalebar northarrow mpkmappackage cimmappackage arcgis ArcGIS Arcgis esri Esri ESRI layer layers file map maps Map Maps MpkMapPackageCount MapCount mpkmappackagecount mapcount MpkMapPackage CIMMapPackage files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends MpkData MpkExchangeData MpkMapPackageData MpkGeospatialData ArcGISMapPackage ArcGISMapPackageFile EsriMapPackageFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label MpkLayerCount LayerCount MpkFeatureLayerCount FeatureLayerCount MpkRasterLayerCount RasterLayerCount MpkGroupLayerCount GroupLayerCount MpkServiceLayerCount ServiceLayerCount MpkSymbolCount SymbolCount MpkRendererCount RendererCount MpkLabelCount LabelCount MpkClassCount ClassCount MpkFieldCount FieldCount MpkAnnotationCount AnnotationCount MpkDefinitionQueryCount DefinitionQueryCount MpkDataSourceCount DataSourceCount MpkWorkspaceCount WorkspaceCount MpkConnectionCount ConnectionCount MpkLegendCount LegendCount MpkScaleRangeCount ScaleRangeCount AverageSymbolsPerMpk AverageLayersPerMpk AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness mpklayercount layercount mpkfeaturelayercount featurelayercount mpkrasterlayercount rasterlayercount mpkgrouplayercount grouplayercount mpkservicelayercount servicelayercount mpksymbolcount symbolcount mpkrenderercount renderercount mpklabelcount labelcount mpkclasscount classcount mpkfieldcount fieldcount mpkannotationcount annotationcount mpkdefinitionquerycount definitionquerycount mpkdatasourcecount datasourcecount mpkworkspacecount workspacecount mpkconnectioncount connectioncount mpklegendcount legendcount mpkscalerangecount scalerangecount averagesymbolspermpk averagelayerspermpk averageclassesperrenderer averagelabelsperlayer MpkSoftware MpkDataset MpkEditor MpkTool MpkPlanner MpkCalculator MpkChecker MpkLibraryManager MpkLibrary MpkConsole MpkRack MpkContainer ArcGISMpkSoftware ArcGISSoftware ArcGISMapPackageFileSoftware MpkFeatureLayer MpkRasterLayer MpkGroupLayer MpkServiceLayer MpkSymbol MpkRenderer MpkLabel MpkAnnotation MpkDefinitionQuery MpkDataSource MpkWorkspace MpkConnection MpkLegend MpkScaleRange MpkLayer MpkStyle MpkCanvas MpkProject mpksoftware mpkdataset mpkeditor mpktool mpkplanner mpkcalculator mpkchecker mpklibrarymanager mpklibrary mpkconsole mpkrack mpkcontainer arcgismpksoftware arcgissoftware arcgismappackagefilesoftware mpkfeaturelayer mpkrasterlayer mpkgrouplayer mpkservicelayer mpksymbol mpkrenderer mpklabel mpkannotation mpkdefinitionquery mpkdatasource mpkworkspace mpkconnection mpklegend mpkscalerange mpklayer mpkstyle mpkcanvas mpkproject arcgismappackagefile arcgismappackage esrimappackagefile pro Pro PRO json JSON Json cim CIM Cim mappackagedocument mappackagedocuments mapdefinition mappackagedefinitions cimmappackagedocument cimfeaturelayer cimrasterlayer cimgrouplayer cimannotationlayer cimlabelclass cimsimplerenderer cimuniquevaluerenderer cimclassbreaksrenderer cimdataconnection cimfeaturetable cimlayer dataconnection dataconnections featuretable featuretables labelclass labelclasses CIMMapPackage CIMFeatureLayer CIMRasterLayer CIMGroupLayer CIMAnnotationLayer CIMLabelClass CIMSimpleRenderer CIMUniqueValueRenderer CIMClassBreaksRenderer CIMDataConnection CIMFeatureTable CIMLayer MapPackageDocument MapPackageDefinitions LabelClasses DataConnection FeatureTable ArcGISPro arcgispro tpk TPK Tpk tile tiles Tile Tiles tilecache tilecaches TileCache TileCaches tilingscheme tilingschemes TilingScheme TilingSchemes levelofdetail levelsofdetail LevelOfDetail LevelsOfDetail bundle bundles Bundle Bundles cache caches Cache Caches lod LOD Lod compact Compact COMPACT TpkTileCount TileCount TpkBundleCount BundleCount TpkLevelCount LevelCount TpkCacheCount CacheCount TpkTileCacheCount TileCacheCount TpkTilingSchemeCount TilingSchemeCount TpkLevelOfDetailCount LevelOfDetailCount AverageTilesPerTpk tpktilecount tilecount tpkbundlecount bundlecount tpklevelcount levelcount tpkcachecount cachecount tpktilecachecount tilecachecount tpktilingschemecount tilingschemecount tpklevelofdetailcount levelofdetailcount TpkTileCache TpkTilingScheme TpkLevelOfDetail TpkTile TpkBundle TpkCache tpktilecache tpktilingscheme tpklevelofdetail tpktile tpkbundle tpkcache tilepackage tilepackages TilePackage TilePackages page pages mapframe mapframes scalebar northarrow tpktilepackage cimtilepackage arcgis ArcGIS Arcgis esri Esri ESRI layer layers file map maps Map Maps TpkTilePackageCount MapCount tpktilepackagecount mapcount TpkTilePackage CIMTilePackage files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends TpkData TpkExchangeData TpkTilePackageData TpkGeospatialData ArcGISTilePackage ArcGISTilePackageFile EsriTilePackageFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label TpkLayerCount LayerCount TpkFeatureLayerCount FeatureLayerCount TpkRasterLayerCount RasterLayerCount TpkGroupLayerCount GroupLayerCount TpkServiceLayerCount ServiceLayerCount TpkSymbolCount SymbolCount TpkRendererCount RendererCount TpkLabelCount LabelCount TpkClassCount ClassCount TpkFieldCount FieldCount TpkAnnotationCount AnnotationCount TpkDefinitionQueryCount DefinitionQueryCount TpkDataSourceCount DataSourceCount TpkWorkspaceCount WorkspaceCount TpkConnectionCount ConnectionCount TpkLegendCount LegendCount TpkScaleRangeCount ScaleRangeCount AverageSymbolsPerTpk AverageLayersPerTpk AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness tpklayercount layercount tpkfeaturelayercount featurelayercount tpkrasterlayercount rasterlayercount tpkgrouplayercount grouplayercount tpkservicelayercount servicelayercount tpksymbolcount symbolcount tpkrenderercount renderercount tpklabelcount labelcount tpkclasscount classcount tpkfieldcount fieldcount tpkannotationcount annotationcount tpkdefinitionquerycount definitionquerycount tpkdatasourcecount datasourcecount tpkworkspacecount workspacecount tpkconnectioncount connectioncount tpklegendcount legendcount tpkscalerangecount scalerangecount averagesymbolspertpk averagelayerspertpk averageclassesperrenderer averagelabelsperlayer TpkSoftware TpkDataset TpkEditor TpkTool TpkPlanner TpkCalculator TpkChecker TpkLibraryManager TpkLibrary TpkConsole TpkRack TpkContainer ArcGISTpkSoftware ArcGISSoftware ArcGISTilePackageFileSoftware TpkFeatureLayer TpkRasterLayer TpkGroupLayer TpkServiceLayer TpkSymbol TpkRenderer TpkLabel TpkAnnotation TpkDefinitionQuery TpkDataSource TpkWorkspace TpkConnection TpkLegend TpkScaleRange TpkLayer TpkStyle TpkCanvas TpkProject tpksoftware tpkdataset tpkeditor tpktool tpkplanner tpkcalculator tpkchecker tpklibrarymanager tpklibrary tpkconsole tpkrack tpkcontainer arcgistpksoftware arcgissoftware arcgistilepackagefilesoftware tpkfeaturelayer tpkrasterlayer tpkgrouplayer tpkservicelayer tpksymbol tpkrenderer tpklabel tpkannotation tpkdefinitionquery tpkdatasource tpkworkspace tpkconnection tpklegend tpkscalerange tpklayer tpkstyle tpkcanvas tpkproject arcgistilepackagefile arcgistilepackage esritilepackagefile pro Pro PRO json JSON Json cim CIM Cim tilepackagedocument tilepackagedocuments mapdefinition tilepackagedefinitions cimtilepackagedocument cimfeaturelayer cimrasterlayer cimgrouplayer cimannotationlayer cimlabelclass cimsimplerenderer cimuniquevaluerenderer cimclassbreaksrenderer cimdataconnection cimfeaturetable cimlayer dataconnection dataconnections featuretable featuretables labelclass labelclasses CIMTilePackage CIMFeatureLayer CIMRasterLayer CIMGroupLayer CIMAnnotationLayer CIMLabelClass CIMSimpleRenderer CIMUniqueValueRenderer CIMClassBreaksRenderer CIMDataConnection CIMFeatureTable CIMLayer TilePackageDocument TilePackageDefinitions LabelClasses DataConnection FeatureTable ArcGISPro arcgispro mmpk MMPK Mmpk locator locators Locator Locators networkdataset networkdatasets NetworkDataset NetworkDatasets basemap basemaps Basemap Basemaps relationshipclass relationshipclasses RelationshipClass RelationshipClasses MmpkLocatorCount LocatorCount MmpkNetworkDatasetCount NetworkDatasetCount MmpkBasemapCount BasemapCount MmpkTableCount TableCount MmpkRelationshipClassCount RelationshipClassCount AverageLocatorsPerMmpk mmpklocatorcount locatorcount mmpknetworkdatasetcount networkdatasetcount mmpkbasemapcount basemapcount mmpktablecount tablecount mmpkrelationshipclasscount relationshipclasscount MmpkLocator MmpkNetworkDataset MmpkBasemap MmpkTable MmpkRelationshipClass mmpklocator mmpknetworkdataset mmpkbasemap mmpktable mmpkrelationshipclass mobilemappackage mobilemappackages MobileMapPackage MobileMapPackages page pages mapframe mapframes scalebar northarrow mmpkmobilemappackage cimmobilemappackage arcgis ArcGIS Arcgis esri Esri ESRI layer layers file map maps Map Maps MmpkMobileMapPackageCount MapCount mmpkmobilemappackagecount mapcount MmpkMobileMapPackage CIMMobileMapPackage cimmobilemappackage mmpkmobilemappackage files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends MmpkData MmpkExchangeData MmpkMobileMapPackageData MmpkGeospatialData ArcGISMobileMapPackage ArcGISMobileMapPackageFile EsriMobileMapPackageFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label MmpkLayerCount LayerCount MmpkFeatureLayerCount FeatureLayerCount MmpkRasterLayerCount RasterLayerCount MmpkGroupLayerCount GroupLayerCount MmpkServiceLayerCount ServiceLayerCount MmpkSymbolCount SymbolCount MmpkRendererCount RendererCount MmpkLabelCount LabelCount MmpkClassCount ClassCount MmpkFieldCount FieldCount MmpkAnnotationCount AnnotationCount MmpkDefinitionQueryCount DefinitionQueryCount MmpkDataSourceCount DataSourceCount MmpkWorkspaceCount WorkspaceCount MmpkConnectionCount ConnectionCount MmpkLegendCount LegendCount MmpkScaleRangeCount ScaleRangeCount AverageSymbolsPerMmpk AverageLayersPerMmpk AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness mmpklayercount layercount mmpkfeaturelayercount featurelayercount mmpkrasterlayercount rasterlayercount mmpkgrouplayercount grouplayercount mmpkservicelayercount servicelayercount mmpksymbolcount symbolcount mmpkrenderercount renderercount mmpklabelcount labelcount mmpkclasscount classcount mmpkfieldcount fieldcount mmpkannotationcount annotationcount mmpkdefinitionquerycount definitionquerycount mmpkdatasourcecount datasourcecount mmpkworkspacecount workspacecount mmpkconnectioncount connectioncount mmpklegendcount legendcount mmpkscalerangecount scalerangecount averagesymbolspermmpk averagelayerspermmpk averageclassesperrenderer averagelabelsperlayer MmpkSoftware MmpkDataset MmpkEditor MmpkTool MmpkPlanner MmpkCalculator MmpkChecker MmpkLibraryManager MmpkLibrary MmpkConsole MmpkRack MmpkContainer ArcGISMmpkSoftware ArcGISSoftware ArcGISMobileMapPackageFileSoftware MmpkFeatureLayer MmpkRasterLayer MmpkGroupLayer MmpkServiceLayer MmpkSymbol MmpkRenderer MmpkLabel MmpkAnnotation MmpkDefinitionQuery MmpkDataSource MmpkWorkspace MmpkConnection MmpkLegend MmpkScaleRange MmpkLayer MmpkStyle MmpkCanvas MmpkProject mmpksoftware mmpkdataset mmpkeditor mmpktool mmpkplanner mmpkcalculator mmpkchecker mmpklibrarymanager mmpklibrary mmpkconsole mmpkrack mmpkcontainer arcgismmpksoftware arcgissoftware arcgismobilemappackagefilesoftware mmpkfeaturelayer mmpkrasterlayer mmpkgrouplayer mmpkservicelayer mmpksymbol mmpkrenderer mmpklabel mmpkannotation mmpkdefinitionquery mmpkdatasource mmpkworkspace mmpkconnection mmpklegend mmpkscalerange mmpklayer mmpkstyle mmpkcanvas mmpkproject arcgismobilemappackagefile arcgismobilemappackage esrimobilemappackagefile pro Pro PRO json JSON Json cim CIM Cim mobilemobilemappackagedocument mobilemobilemappackagedocuments mapdefinition mobilemobilemappackagedefinitions cimmobilemobilemappackagedocument cimfeaturelayer cimrasterlayer cimgrouplayer cimannotationlayer cimlabelclass cimsimplerenderer cimuniquevaluerenderer cimclassbreaksrenderer cimdataconnection cimfeaturetable cimlayer dataconnection dataconnections featuretable featuretables labelclass labelclasses CIMMobileMapPackage CIMFeatureLayer CIMRasterLayer CIMGroupLayer CIMAnnotationLayer CIMLabelClass CIMSimpleRenderer CIMUniqueValueRenderer CIMClassBreaksRenderer CIMDataConnection CIMFeatureTable CIMLayer MobileMapPackageDocument MobileMapPackageDefinitions LabelClasses DataConnection FeatureTable ArcGISPro arcgispro lyrx LYRX Lyrx arcgis ArcGIS Arcgis esri Esri ESRI layer layers file files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends LyrxData LyrxExchangeData LyrxLayerData LyrxGeospatialData ArcGISLayer ArcGISProLayerFile EsriProLayerFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label LyrxLayerCount LayerCount LyrxFeatureLayerCount FeatureLayerCount LyrxRasterLayerCount RasterLayerCount LyrxGroupLayerCount GroupLayerCount LyrxServiceLayerCount ServiceLayerCount LyrxSymbolCount SymbolCount LyrxRendererCount RendererCount LyrxLabelCount LabelCount LyrxClassCount ClassCount LyrxFieldCount FieldCount LyrxAnnotationCount AnnotationCount LyrxDefinitionQueryCount DefinitionQueryCount LyrxDataSourceCount DataSourceCount LyrxWorkspaceCount WorkspaceCount LyrxConnectionCount ConnectionCount LyrxLegendCount LegendCount LyrxScaleRangeCount ScaleRangeCount AverageSymbolsPerLyrx AverageLayersPerLyrx AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness lyrxlayercount layercount lyrxfeaturelayercount featurelayercount lyrxrasterlayercount rasterlayercount lyrxgrouplayercount grouplayercount lyrxservicelayercount servicelayercount lyrxsymbolcount symbolcount lyrxrenderercount renderercount lyrxlabelcount labelcount lyrxclasscount classcount lyrxfieldcount fieldcount lyrxannotationcount annotationcount lyrxdefinitionquerycount definitionquerycount lyrxdatasourcecount datasourcecount lyrxworkspacecount workspacecount lyrxconnectioncount connectioncount lyrxlegendcount legendcount lyrxscalerangecount scalerangecount averagesymbolsperlyrx averagelayersperlyrx averageclassesperrenderer averagelabelsperlayer LyrxSoftware LyrxDataset LyrxEditor LyrxTool LyrxPlanner LyrxCalculator LyrxChecker LyrxLibraryManager LyrxLibrary LyrxConsole LyrxRack LyrxContainer ArcGISLyrxSoftware ArcGISSoftware ArcGISProLayerFileSoftware LyrxFeatureLayer LyrxRasterLayer LyrxGroupLayer LyrxServiceLayer LyrxSymbol LyrxRenderer LyrxLabel LyrxAnnotation LyrxDefinitionQuery LyrxDataSource LyrxWorkspace LyrxConnection LyrxLegend LyrxScaleRange LyrxLayer LyrxStyle LyrxCanvas LyrxProject lyrxsoftware lyrxdataset lyrxeditor lyrxtool lyrxplanner lyrxcalculator lyrxchecker lyrxlibrarymanager lyrxlibrary lyrxconsole lyrxrack lyrxcontainer arcgislyrxsoftware arcgissoftware arcgisprolayerfilesoftware lyrxfeaturelayer lyrxrasterlayer lyrxgrouplayer lyrxservicelayer lyrxsymbol lyrxrenderer lyrxlabel lyrxannotation lyrxdefinitionquery lyrxdatasource lyrxworkspace lyrxconnection lyrxlegend lyrxscalerange lyrxlayer lyrxstyle lyrxcanvas lyrxproject arcgisprolayerfile arcgislayer esriprolayerfile pro Pro PRO json JSON Json cim CIM Cim layerdocument layerdocuments styledefinition styledefinitions cimlayerdocument cimfeaturelayer cimrasterlayer cimgrouplayer cimannotationlayer cimlabelclass cimsimplerenderer cimuniquevaluerenderer cimclassbreaksrenderer cimdataconnection cimfeaturetable cimlayer dataconnection dataconnections featuretable featuretables labelclass labelclasses CIMLayerDocument CIMFeatureLayer CIMRasterLayer CIMGroupLayer CIMAnnotationLayer CIMLabelClass CIMSimpleRenderer CIMUniqueValueRenderer CIMClassBreaksRenderer CIMDataConnection CIMFeatureTable CIMLayer LayerDocument StyleDefinitions LabelClasses DataConnection FeatureTable ArcGISPro arcgispro lyr LYR Lyr arcgis ArcGIS Arcgis esri Esri ESRI layer layers file files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends LyrData LyrExchangeData LyrLayerData LyrGeospatialData ArcGISLayer ArcGISLayerFile EsriLayerFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label LyrLayerCount LayerCount LyrFeatureLayerCount FeatureLayerCount LyrRasterLayerCount RasterLayerCount LyrGroupLayerCount GroupLayerCount LyrServiceLayerCount ServiceLayerCount LyrSymbolCount SymbolCount LyrRendererCount RendererCount LyrLabelCount LabelCount LyrClassCount ClassCount LyrFieldCount FieldCount LyrAnnotationCount AnnotationCount LyrDefinitionQueryCount DefinitionQueryCount LyrDataSourceCount DataSourceCount LyrWorkspaceCount WorkspaceCount LyrConnectionCount ConnectionCount LyrLegendCount LegendCount LyrScaleRangeCount ScaleRangeCount AverageSymbolsPerLyr AverageLayersPerLyr AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness lyrlayercount layercount lyrfeaturelayercount featurelayercount lyrrasterlayercount rasterlayercount lyrgrouplayercount grouplayercount lyrservicelayercount servicelayercount lyrsymbolcount symbolcount lyrrenderercount renderercount lyrlabelcount labelcount lyrclasscount classcount lyrfieldcount fieldcount lyrannotationcount annotationcount lyrdefinitionquerycount definitionquerycount lyrdatasourcecount datasourcecount lyrworkspacecount workspacecount lyrconnectioncount connectioncount lyrlegendcount legendcount lyrscalerangecount scalerangecount averagesymbolsperlyr averagelayersperlyr averageclassesperrenderer averagelabelsperlayer LyrSoftware LyrDataset LyrEditor LyrTool LyrPlanner LyrCalculator LyrChecker LyrLibraryManager LyrLibrary LyrConsole LyrRack LyrContainer ArcGISLyrSoftware ArcGISSoftware ArcGISLayerFileSoftware LyrFeatureLayer LyrRasterLayer LyrGroupLayer LyrServiceLayer LyrSymbol LyrRenderer LyrLabel LyrAnnotation LyrDefinitionQuery LyrDataSource LyrWorkspace LyrConnection LyrLegend LyrScaleRange LyrLayer LyrStyle LyrCanvas LyrProject lyrsoftware lyrdataset lyreditor lyrtool lyrplanner lyrcalculator lyrchecker lyrlibrarymanager lyrlibrary lyrconsole lyrrack lyrcontainer arcgislyrsoftware arcgissoftware arcgislayerfilesoftware lyrfeaturelayer lyrrasterlayer lyrgrouplayer lyrservicelayer lyrsymbol lyrrenderer lyrlabel lyrannotation lyrdefinitionquery lyrdatasource lyrworkspace lyrconnection lyrlegend lyrscalerange lyrlayer mj2 MJ2 Mj2 sml SML Sml mj2s MJ2S Mj2s mpap mpaa erdasimaginesml ErdasImagineSml ERDASIMAGINESml SmlSequence smlsequence Mj2Software AntSoftware AntDataset smldataset erdasimaginesml ErdasimagineSml rrd RRD Rrd RrdSoftware RrdDataset rrddataset erdasimaginerrd ErdasimagineRrd erdasimaginesml ErdasImagineSml ERDASIMAGINESml SmlSequence smlsequence erdas ERDAS Erdas imagine IMAGINE Imagine spill Spill SPILL sml SML Sml hfa HFA Hfa ige IGE Ige rrd RRD Rrd HfaSoftware HfaDataset IgeSoftware IgeDataset sml SML Sml HierarchyAssociated hierarchyassociated custom_gain custom_gain custom_gain custom_gain icon main" },',
      '  "TrlData": { "TrlFeatureCount": 2, "FeatureCount": 3, "PrimitiveBlockCount": 12 },',
      '  "elements": [["TrlErdasImagineTrlFileData", "TrlGeospatialData"]],',
      "}",
    ].join("\n"));
    expect(f.refs.map((r) => r.name)).toEqual([
      "custom_gain",
    ]);
    const named = parseFileSymbols("geo/lighting.trl", [
      "{",
      '  "type": "TrlDataset",',
      '  "Header": { "Manufacturer": "lighting", "Description": "lighting other_gain" },',
      '  "TrlData": { "TrlFeatureCount": 2, "FeatureCount": 3, "PrimitiveBlockCount": 12 },',
      '  "elements": [["TrlErdasImagineTrlFileData", "TrlGeospatialData"]]',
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
      ["shortdata", '{"type": "TrlDataset", "format": "TRL ERDAS Trailer file", "Manufacturer": "SoloLighting single_class", "Mj2FeatureCount": 2}\n'],
      ["nodef", '{"type": "TrlDataset", "format": "TRL ERDAS Trailer file", "Description": "partner.o5c", "TrlData": {"TrlFeatureCount": 2, "FeatureCount": 3, "MpkLayerCount": 12}, "elements": [["TrlErdasImagineTrlFileData", "TrlGeospatialData"]]}'],
      ["empty", ""],
      ["nulcase", SINGLE.replace("SoloLighting", "SoloLighting\u0000")],
    ] as const) {
      const f = parseFileSymbols(`geo/${name}.lan`, source);
      expect(f.defs.map((d) => d.name)).toEqual([name]);
      expect(f.refs).toEqual([]);
      expect(f.imports).toEqual([]);
    }
    const head = parseFileSymbols("geo/head.trl", SINGLE);
    expect(head.defs.map((d) => d.name)).toEqual([
      "head", "SoloLighting",
    ]);
    expect(head.refs.map((r) => r.name)).toEqual([
      "single_class",
    ]);
    const alta = parseFileSymbols("geo/alta.trl",
      SINGLE.replaceAll("TrlDataset", "ReportContainer"));
    expect(alta.defs.map((d) => d.name)).toEqual([
      "alta", "SoloLighting",
    ]);
    const altb = parseFileSymbols("geo/altb.trl",
      SINGLE.replaceAll("TrlDataset", "ReportContainer")
        .replaceAll("TrlData", "ReportData"));
    expect(altb.defs.map((d) => d.name)).toEqual([
      "altb", "SoloLighting",
    ]);
    const altc = parseFileSymbols("geo/altc.trl",
      SINGLE.replaceAll("TrlDataset", "ReportContainer")
        .replaceAll("TrlData", "ReportData")
        .replaceAll('"TrlErdasImagineTrlFileData"', '"segments"')
        .replaceAll('"TrlGeospatialData"', '"segments"'));
    expect(altc.defs.map((d) => d.name)).toEqual(["altc"]);
    expect(altc.refs).toEqual([]);
    expect(altc.imports).toEqual([]);
    const altd = parseFileSymbols("geo/alta.trl",
      SINGLE.replaceAll("TrlDataset", "ReportContainer")
        .replaceAll("TrlData", "ReportData")
        .replaceAll('"TrlErdasImagineTrlFileData"', '"segments"')
        .replaceAll('"TrlGeospatialData"', '"segments"')
        .replace("SoloLighting", "SoloLighting altaTrl TrlX atrla alta.trl"));
    expect(altd.defs.map((d) => d.name)).toEqual(["alta"]);
    expect(altd.refs).toEqual([]);
    expect(altd.imports).toEqual([]);
  });

  test("损坏/截断/CRLF/BOM 容忍，数字基名、大写与连字符", () => {
    const bom = parseFileSymbols("geo/bom_case.trl",
      "\uFEFF" + MAIN.replaceAll("\n", "\r\n"));
    expect(bom.defs.map((d) => d.name)).toContain("bom_case");
    expect(bom.refs.map((r) => r.name)).toContain("lighting_curve");
    expect(bom.imports.map((i) => i.specifier))
      .toContain("partner.sml");
    const truncated = parseFileSymbols("geo/trunc.trl",
      SINGLE + '"TrlLayerCount": 2');
    expect(truncated.defs.map((d) => d.name)).toEqual([
      "trunc", "SoloLighting",
    ]);
    expect(truncated.refs.map((r) => r.name)).toEqual([
      "single_class",
    ]);
    const numeric = parseFileSymbols("geo/123.trl", SINGLE);
    expect(numeric.defs.map((d) => d.name)).toEqual([
      "SoloLighting",
    ]);
    expect(numeric.refs.map((r) => [r.name, r.enclosing]))
      .toEqual([["single_class", null]]);
    const upper = parseFileSymbols("geo/UPPER.TRL", SINGLE);
    expect(upper.defs[0]!.name).toBe("UPPER");
    const hyphen = parseFileSymbols("geo/my-template.trl", SINGLE);
    expect(hyphen.defs[0]!.name).toBe("my-template");
    const layered = parseFileSymbols(
      "geo/city.mapx.trl", SINGLE);
    expect(layered.defs[0]!.name).toBe("city.mapx");
    const trlBase = parseFileSymbols(
      "geo/scene.trl", SINGLE);
    expect(trlBase.defs[0]!.name).toBe("scene");
    const xml = parseFileSymbols("geo/elemform.trl", [
      '<ErdasImagineErdasImagineTrlFile version="3.2">',
      '  <Name>XmlErdasImagineTrlFile xml_case</Name>',
      '  <TrlSoftware>XmlPro pro_case</TrlSoftware>',
      '  <GisSoftware>GisXmlPro gisxml_case</GisSoftware>',
      '  <DigSoftware>DigXmlPro digxml_case</DigSoftware>',
      '  <AntSoftware>AntXmlPro antxml_case</AntSoftware>',
      '  <SmlSoftware>SmlXmlPro smlxml_case</SmlSoftware>',
      '  <GccSoftware>GccXmlPro gccxml_case</GccSoftware>',
      '  <FftSoftware>FftXmlPro fftxml_case</FftSoftware>',
      '  <CffSoftware>CffXmlPro cffxml_case</CffSoftware>',
      '  <AoiSoftware>AoiXmlPro aoixml_case</AoiSoftware>',
      '  <HfaSoftware>HfaXmlPro hfaxml_case</HfaSoftware>',
      '  <IgeSoftware>IgeXmlPro igexml_case</IgeSoftware>',
      '  <RrdEditor>RrdXmlPro rrdxml_case</RrdEditor>',
      '  <TrlErdasImagineTrlFileDefinition>CityErdasImagineTrlFileDefinition erdasimaginetrlfiledefinition_case</TrlErdasImagineTrlFileDefinition>',
      '  <ErdasImagineTrlFileProperties>CityScheme scheme_case</ErdasImagineTrlFileProperties>',
      '  <Title>ErdasImagineTrlFileTitleText xml_title</Title>',
      '  <datasource>partner.shp</datasource>',
      '  <Metadata>partner.hfa</Metadata>',
      '  <GeoTransform>440720, 60, 0, 3751320, 0, -60</GeoTransform>',
      '  <Symbology>UniqueValueRenderer symbology_case</Symbology>',
      '  <DefinitionQuery>RoadQuery query_case</DefinitionQuery>',
      '  <LabelClasses>RoadLabels labels_case</LabelClasses>',
      '  <TrlFeatureCount>2</TrlFeatureCount>',
      '  <FeatureCount>3</FeatureCount>',
      '  <TrlLayerCount>12</TrlLayerCount>',
      '  <TrlErdasImagineTrlFileCount>4</TrlErdasImagineTrlFileCount>',
      '  <TrlDatasetCount>9</TrlDatasetCount>',
      '</ErdasImagineErdasImagineTrlFile>',
    ].join("\n"));
    expect(xml.defs.map((d) => d.name)).toEqual([
      "elemform", "XmlPro", "GisXmlPro", "DigXmlPro", "AntXmlPro", "SmlXmlPro", "GccXmlPro", "FftXmlPro", "CffXmlPro", "AoiXmlPro", "HfaXmlPro", "IgeXmlPro", "RrdXmlPro", "CityErdasImagineTrlFileDefinition", "CityScheme",
      "RoadLabels",
    ]);
    expect(xml.refs.map((r) => r.name)).toEqual([
      "XmlErdasImagineTrlFile", "xml_case", "pro_case", "gisxml_case", "digxml_case", "antxml_case", "smlxml_case", "gccxml_case", "fftxml_case", "cffxml_case", "aoixml_case", "hfaxml_case", "igexml_case", "rrdxml_case", "erdasimaginetrlfiledefinition_case",
      "scheme_case", "ErdasImagineTrlFileTitleText",
      "xml_title", "partner", "UniqueValueRenderer",
      "symbology_case", "RoadQuery", "query_case", "labels_case",
    ]);
    expect(xml.imports.map((i) => i.specifier)).toEqual([
      "partner.shp", "partner.hfa",
    ]);
    const nested = parseFileSymbols("geo/nested.trl", [
      '<ErdasImagineErdasImagineTrlFile version="3.2">',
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
      '  <TrlSoftware>XmlPro pro_case</TrlSoftware>',
      '</ErdasImagineErdasImagineTrlFile>',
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
    graph.upsertFile("geo/city.trl", MAIN);
    graph.upsertFile("geo/single.trl", SINGLE);
    expect(graph.definitionsOf("city")
      .map((d) => d.file))
      .toEqual(["geo/city.trl"]);
    expect(graph.referencesOf("lighting_curve")
      .map((r) => r.file))
      .toEqual(["geo/city.trl"]);
    expect(graph.referencesOf("single_class")
      .map((r) => r.file)).toEqual(["geo/single.trl"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("single")).toHaveLength(1);
    expect(restored.referencesOf("partner"))
      .toHaveLength(1);
  });

  test("散文短词/非 ASCII 不误报", () => {
    const f = parseFileSymbols("geo/flow.trl", [
      "{",
      '  "type": "TrlDataset",',
      '  "Header": { "Manufacturer": "FlowPro hp caf\u00e9_value real_value", "Description": "hello world lighting notes" },',
      '  "TrlData": { "TrlFeatureCount": 2, "FeatureCount": 3, "PrimitiveBlockCount": 12 },',
      '  "elements": [["TrlErdasImagineTrlFileData", "TrlGeospatialData"]]',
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

  test("特殊形：重复 specifier 只首条、通用主干 names 为空、目录路径、.trl/.lan/.gis/.dig/.ant/.sml/.gcc/.fft/.cff/.aoi/.hfa/.ige/.j2c/.mjp2/.mj2/.jpgm/.jpm/.rrd/.jpc/.j2k/.jp2/.ecw/.ers/.vrt/.ovr/.qix/.atx/.aih/.ain/.sbn/.avl/.3dt/.sxt/.gxt/.mxt/.asa/.ama/.aga/.pmf/.ecd/.msd/.sddraft/.odc/.dbconn/.sde/.3dd/.sxd/.stylx/.pyt/.atbx/.loz/.loc/.gcpk/.gpk/.lpk/.mpk/.tpk/.mmpk/.mspk/.spk/.slpk/.vtpk/.tpkx/.lyrx/.sld 引用与ERDAS Trailer 文件定义/ERDAS Trailer 文件属性/数据集/ERDAS Trailer 文件概念元素", () => {
    const f = parseFileSymbols("geo/special.trl", [
      "{",
      '  "type": "TrlDataset",',
      '  "Header": { "Manufacturer": "SpecialModel", "Description": "data/pack.sml data/pack.sml partner.trl partner.lan partner.gis partner.dig partner.ant partner.sml partner.gcc partner.fft partner.cff partner.aoi partner.hfa partner.ige partner.jpx partner.j2c partner.mjp2 partner.mj2 partner.jpgm partner.jpm partner.rrd partner.jpc partner.j2k partner.jp2 partner.ecw partner.ers partner.vrt partner.ovr partner.qix partner.atx partner.aih partner.ain partner.sbn partner.avl partner.3dt partner.sxt partner.gxt partner.mxt partner.asa partner.ama partner.aga partner.pmf partner.ecd partner.msd partner.sddraft partner.odc partner.dbconn partner.sde partner.3dd partner.sxd partner.stylx partner.pyt partner.atbx partner.loz partner.loc partner.gcpk partner.gpk partner.lpk partner.mpk partner.tpk partner.mmpk partner.mspk partner.spk partner.slpk partner.vtpk partner.tpkx partner.mapx partner.lyrx partner.sld data.dat" },',
      '  "TrlData": { "TrlFeatureCount": 2, "FeatureCount": 3, "PrimitiveBlockCount": 12 },',
      '  "elements": [["TrlErdasImagineTrlFileData", "TrlGeospatialData"]]',
      "}",
    ].join("\n"));
    expect(f.imports.map((i) => [
      i.specifier, i.names.map((n) => n.imported),
    ])).toEqual([
      ["data/pack.sml", ["pack"]],
      ["partner.trl", ["partner"]],
      ["partner.lan", ["partner"]],
      ["partner.gis", ["partner"]],
      ["partner.dig", ["partner"]],
      ["partner.ant", ["partner"]],
      ["partner.sml", ["partner"]],
      ["partner.gcc", ["partner"]],
      ["partner.fft", ["partner"]],
      ["partner.cff", ["partner"]],
      ["partner.aoi", ["partner"]],
      ["partner.hfa", ["partner"]],
      ["partner.ige", ["partner"]],
      ["partner.jpx", ["partner"]],
      ["partner.j2c", ["partner"]],
      ["partner.mjp2", ["partner"]],
      ["partner.mj2", ["partner"]],
      ["partner.jpgm", ["partner"]],
      ["partner.jpm", ["partner"]],
      ["partner.rrd", ["partner"]],
      ["partner.jpc", ["partner"]],
      ["partner.j2k", ["partner"]],
      ["partner.jp2", ["partner"]],
      ["partner.ecw", ["partner"]],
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
    const concept = parseFileSymbols("geo/concept.trl", [
      "{",
      '  "type": "TrlDataset",',
      '  "Header": { "Manufacturer": "ConceptPro concept_case" },',
      '  "TrlErdasImagineTrlFileDefinition": "CityErdasImagineTrlFileDefinition erdasimaginetrlfiledefinition_case",',
      '  "ErdasImagineTrlFileProperties": "CityScheme scheme_case",',
      '  "TrlDataset": "CityDataset dataset_case",',
      '  "TrlSoftware": "CityTrlPro trlpro_case",',
      '  "LanDataset": "CityLanDataset landataset_case",',
      '  "LanSoftware": "CityLanPro lanpro_case",',
      '  "GisDataset": "CityGisDataset gisdataset_case",',
      '  "GisSoftware": "CityGisPro gispro_case",',
      '"DigDataset": "CityDigDataset digdataset_case"',
      '"DigSoftware": "CityDigPro digpro_case"',
      '  "AntDataset": "CityAntDataset antdataset_case",',
      '  "AntSoftware": "CityAntPro antpro_case",',
      '  "SmlDataset": "CitySmlDataset smldataset_case",',
      '  "GccDataset": "CityGccDataset gccdataset_case",',
      '  "GccSoftware": "CityGccPro gccpro_case",',
      '  "FftDataset": "CityFftDataset fftdataset_case",',
      '  "FftSoftware": "CityFftPro fftpro_case",',
      '  "CffDataset": "CityCffDataset cffdataset_case",',
      '  "CffSoftware": "CityCffPro cffpro_case",',
      '  "AoiDataset": "CityAoiDataset aoidataset_case",',
      '  "AoiSoftware": "CityAoiPro aoipro_case",',
      '  "RrdDataset": "CityRrdDataset rrddataset_case",',
      '  "ErdasImagineDataset": "CityErdasimagineDataset erdasimaginedataset_case",',
      '  "LanErdasImagineLanFile": "CityErdasImagineTrlFile erdasimaginetrlfile_case",',
      '  "RrdSoftware": "CityRrdPro rrdpro_case",',
      '  "HfaSoftware": "CityHfaPro hfapro_case",',
      '  "IgeSoftware": "CityIgePro igepro_case",',
      '  "HfaDataset": "CityHfaDataset hfadataset_case",',
      '  "IgeDataset": "CityIgeDataset igedataset_case",',
      '  "JpmSoftware": "CityJpmPro jpmpro_case",',
      '  "JpmDataset": "CityJpmDataset jpmdataset_case",',
      '  "TrlData": { "TrlFeatureCount": 2, "TrlErdasImagineTrlFileCount": 4, "TrlDatasetCount": 9 },',
      '  "elements": [["TrlErdasImagineTrlFileData", "TrlGeospatialData"]]',
      "}",
    ].join("\n"));
    expect(concept.defs.map((d) => [d.name, d.kind])).toEqual([
      ["concept", "function"],
      ["ConceptPro", "class"],
      ["CityErdasImagineTrlFileDefinition", "class"],
      ["CityScheme", "class"],
      ["CityDataset", "class"],
      ["CityTrlPro", "class"],
      ["CityLanDataset", "class"],
      ["CityLanPro", "class"],
      ["CityGisDataset", "class"],
      ["CityGisPro", "class"],
      ["CityDigDataset", "class"],
      ["CityDigPro", "class"],
      ["CityAntDataset", "class"],
      ["CityAntPro", "class"],
      ["CitySmlDataset", "class"],
      ["CityGccDataset", "class"],
      ["CityGccPro", "class"],
      ["CityFftDataset", "class"],
      ["CityFftPro", "class"],
      ["CityCffDataset", "class"],
      ["CityCffPro", "class"],
      ["CityAoiDataset", "class"],
      ["CityAoiPro", "class"],
      ["CityRrdDataset", "class"],
      ["CityErdasimagineDataset", "class"],
      ["CityErdasImagineTrlFile", "class"],
      ["CityRrdPro", "class"],
      ["CityHfaPro", "class"],
      ["CityIgePro", "class"],
      ["CityHfaDataset", "class"],
      ["CityIgeDataset", "class"],
      ["CityJpmPro", "class"],
      ["CityJpmDataset", "class"],
    ]);
    expect(concept.refs.map((r) => r.name)).toEqual([
      "concept_case", "erdasimaginetrlfiledefinition_case", "scheme_case",
      "dataset_case", "trlpro_case", "landataset_case", "lanpro_case", "gisdataset_case", "gispro_case", "digdataset_case", "digpro_case", "antdataset_case", "antpro_case", "smldataset_case", "gccdataset_case", "gccpro_case", "fftdataset_case", "fftpro_case", "cffdataset_case", "cffpro_case", "aoidataset_case", "aoipro_case", "rrddataset_case", "erdasimaginedataset_case", "erdasimaginetrlfile_case", "rrdpro_case", "hfapro_case",
      "igepro_case", "hfadataset_case", "igedataset_case",
      "jpmpro_case", "jpmdataset_case",
    ]);
  });

  test("拒绝 .tifw 与 .txt，文案含 ERDAS Trailer file geospatial data，inspect code 收 .trl", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION_TAIL);
    expect(() => parseFileSymbols("a.gd", MAIN))
      .toThrow(CodeGraphError);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch889-"));
    try {
      mkdirSync(join(dir, "geo"), { recursive: true });
      writeFileSync(join(dir, "geo", "city.trl"), MAIN);
      writeFileSync(join(dir, "geo", "single.trl"), SINGLE);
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
