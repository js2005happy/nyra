// TIFF world file geospatial data（第903批，跨语言第五百一十三步，`.tfwx`本批新收）。为TIFF 世界文件 x 后缀保守形，如scene.tfwx（与同主干 TIF
// F 栅格本体scene.tif 配对）。真实格式概要（格式已核对 Esri ArcGIS Pro world files for raster datasets 文档：世界文件与影像同主干，命名或原扩展
// 名后加 w（如 mytown.tif 的世界文件为 mytown.tifw、redlands.jpg 为 redlands.jpgw）或首末字母加 w（如 mytown.tif 为 mytown.tfw
// 、redlands.jpg 为 redlands.jgw）；变换不能以普通 world file 表达时，变换信息写入 .aux.xml，且世界文件写近似仿射变换、扩展名末加 x，如 TIFF 影像的近
// 似仿射世界文件扩展名为 .tfwx，Esri 明示这不是精确变换、只是近似；特殊情形：对已含地图坐标的栅格数据集使用 Save 选项时，写出扩展名带 x 的文本文件、其中含真仿射变换，如对已含地图坐标的
//  TIFF 影像做地理配准后生成含真仿射变换的 .tfwx。通用 world file 为 Esri 引入的六行纯文本 sidecar，六参数按 A、D、B、E、C、F 顺序逐行登记（x 方向像元尺寸、
// y 旋转项、x 旋转项、负 y 方向像元尺寸、左上像元中心 x 地图坐标、左上像元中心 y 地图坐标），构成六参数仿射变换 x'=Ax+By+C、y'=Dx+Ey+F，世界文件本身不登记坐标系）。任务口
// 径无误、无需纠正：.tfwx 为 TIFF 世界文件 x 后缀形（.tfw 末加 x），常态为近似仿射、特殊情形为真仿射，Esri 明文登记，与 .tfw/.tifw 同主干配对同一 TIFF 本体；命
// 名确认 TIFF world file geospatial data（拒绝文案尾部追加同名并列条目，与 .tfw 既有 TIFF world file 条目以追加位置区分、本条对应 .tfwx）。公开
// 登记已给出六参数文本布局与 x 后缀角色、本批如实登记，但代码图谱不解码六参数数值、不按仿射参数登记定义、不区分近似与真仿射，真实六行数值文件无ASCII 定义时保守只登记文件基名；TfwxSoftwa
// re/TfwxDataset 等文本元素名为自拟保守形、不臆测官方元素名。限定：.tfwx 字面在其他语境亦有不同含义，不能仅凭扩展名断定，本批仅按 TIFF world file x 后缀世界文件形处
// 理、以真实世界文件相关标记特征门控（裸 Tfwx/TFWX、裸 tiff/TIFF 词不作标记，防词根与缩写异义误触发，alta.tfwx类子串不触发门控、真词界防子串误伤），明示自拟保守形、不解码六参
// 数数值；同族 .jpegw 为 JPEG 世界文件原扩展名加 w 形（902 批已收）、.j2w 为 JPEG 2000 世界文件首末字母加 w 形（901 批已收）、.jgw 为 JPEG 世界文件首
// 末字母加 w 形（900 批已收）、.jpgw 为 JPEG 世界文件原扩展名加 w 形（899 批已收）、.wld 为 generic world file通用世界文件、.sdw 为 MrSID wo
// rld file 世界文件、.bpw 为 BMP world file 世界文件、.gfw 为 GIF world file 世界文件、.pgw 为 PNG world file 世界文件、.tfw 为
//  TIFF world file 世界文件（893 批已收）、.igw 为 ERDAS IMAGINE world file 世界文件、.rnb 为 ERDAS color scheme颜色方案文件、.
// sta 为 ERDAS Statistics trailer 统计 trailer 伴随文件、.trl 为 ERDAS Trailer 统计/类别/颜色方案 trailer 伴随文件、.lan 为ERD
// AS LAN 单/多波段连续栅格文件、.gis 为 ERDAS GIS 单波段专题栅格头文件、.dig 为 ERDAS Digitize 数字化文件、.ant 为 ERDAS 7.x 标注文件、.sml
//  为ERDAS HFA hierarchy-associated SML extension file（具体角色未公开登记）、.gcc 为 ERDAS IMAGINE 地面控制点文件、.fft 为 ER
// DAS IMAGINE 傅里叶变换图层文件、.cff 为 ERDAS HFA 层次结构关联扩展名文件、.aoi 为 ERDAS IMAGINE Area of Interest 图层文件、.hfa 为 
// HFA层次文件本体、.ige 为 ERDAS IMAGINE 大栅格 spill 外溢数据本体、.img 为同一 HFA 结构的规范主扩展名栅格文件、.rrd 为 reduced-resolution 
// dataset栅格金字塔伴随文件、.ovr 为 ArcGIS 栅格金字塔 overview 文件，本批只收 .tfwx。与 .tfw 的区别：同为 TIFF 栅格六参数文本世界文件形、服务同一 TIFF
//  本体，.tfwx 为 x 后缀形（近似仿射为常态、特殊情形真仿射）、.tfw 为首末字母加 w 的普通世界文件形；与 .jpegw/.jgw/.jpgw 的区别：分别为 JPEG 栅格的原扩展名加 w
// /首末字母加 w 世界文件、.tfwx 为 TIFF 栅格世界文件 x 形；与 .j2w 的区别：.j2w 绑定 JPEG 2000 栅格（.jp2 本体）、.tfwx 绑定 TIFF 栅格（.tif 
// 本体），同为六参数文本形；与 .wld 的区别：.wld 为不绑定单一栅格格式的通用世界文件、.tfwx 绑定 TIFF 栅格，同为六参数文本形；与.sdw/.igw/.pgw/.gfw/.bpw 的区
// 别：分别为 MrSID/ERDAS IMAGINE/PNG/GIF/BMP 栅格的世界文件、.tfwx 为 TIFF 栅格的世界文件 x 形；与.rnb 的区别：.rnb 为 ERDAS color s
// cheme 颜色方案文件、.tfwx 为世界文件；与 .sta/.trl 的区别：二者为 ERDAS trailer伴随文件（存统计/类别/颜色方案）、.tfwx 为世界文件；与 .vrt 的区别：.v
// rt 为 GDAL 虚拟栅格 XML 文件、引用源栅格组合虚拟数据集，.tfwx 为六参数仿射文本；与.qix/.atx/.aih/.ain/.sbn/.avl 的区别：分别为空间/属性索引与图例文件、
// .tfwx 为世界文件；与 .ecw/.ers/.jp2 等栅格本体的区别：本体存像元数据、.tfwx只存地理配准仿射参数。项目包为 .ppkx、地图包新形为 .mpkx、地图包旧形为 .mpk、图层包
// 新形为 .lpkx、图层包旧形为 .lpk、地理处理包新形为 .gpkx、地理处理包旧形为 .gpk、瓦片包新形为.tpkx、瓦片包旧形为 .tpk、矢量瓦片包为 .vtpk、场景图层包为 .slpk、
// 旧版场景图层包为 .spk、移动场景包为 .mspk、移动地图包为 .mmpk、地图为 .mapx、布局为 .pagx、图层为.lyrx、旧版图层为 .lyr、地址定位器包为 .gcpk、地址定位器为 
// .loc、定位器索引为 .loz、工具箱为 .atbx、Python 工具箱为 .pyt、Pro 样式为 .stylx、ArcScene场景文档为 .sxd、ArcGlobe 全球场景文档为 .3dd、
// 地理数据库连接文件为 .sde、文档数据库连接文件为 .dbconn、OLE DB 连接文件为 .odc、服务定义草稿文件为.sddraft、地图服务定义文件为 .msd、分类器定义文件为 .ecd、已
// 发布地图文件为 .pmf、ArcGlobe 动画文件为 .aga、ArcMap 动画文件为.ama、ArcScene 动画文件为.asa、ArcMap 地图模板文件为 .mxt、ArcCatalog 目
// 录模板文件为 .gxt、ArcScene 场景模板文件为 .sxt、ArcGlobe 全球模板文件为 .3dt、ArcView 图例文件为.avl、Esri shapefile 空间索引文件为 .sbn
// 、Esri shapefile 属性索引文件为 .ain、Esri shapefile 属性索引伴随文件为 .aih、ArcGIS Pro按字段属性索引文件为 .atx、GDAL shapefile 空
// 间索引文件为 .qix、ArcGIS 栅格金字塔文件为 .ovr、GDAL 虚拟栅格文件为 .vrt、ER Mapper 栅格头文件为 .ers、ECW压缩栅格文件为 .ecw、JPEG 2000 栅格
// 文件为 .jp2、ERDAS IMAGINE 大栅格 spill 文件为 .ige、ERDAS IMAGINE HFA 文件为 .hfa、ERDAS IMAGINE Area of Interest 图
// 层文件为 .aoi、ERDAS HFA 层次结构关联扩展名文件为 .cff、ERDAS HFA 层次结构关联扩展名（.sml）文件为 .sml、ERDAS IMAGINE地面控制点文件为 .gcc、ER
// DAS IMAGINE 傅里叶变换图层文件为 .fft、ERDAS 7.x 标注文件为 .ant、ERDAS Digitize 数字化文件为 .dig、ERDAS GIS 文件为.gis、ERDAS L
// AN 文件为 .lan、TIFF world file 文件为 .tfwx、JPEG world file 文件为 .jpegw、JPEG 2000 world file 文件为 .j2w、JPEG w
// orld file 文件为 .jgw、JPEG world file 文件为 .jpgw、generic world file 文件为 .wld、MrSID world file 文件为 .sdw、BM
// P world file 文件为 .bpw、GIF world file 文件为 .gfw、PNG world file 文件为 .pgw、TIFF world file 文件为 .tfw、ERDAS 
// IMAGINE world file 文件为 .igw、ERDAS color scheme 文件为 .rnb、ERDAS Statistics trailer 文件为 .sta、ERDAS Trail
// er 文件为 .trl（.img为同一 HFA 结构规范主扩展名、.rrd 为金字塔伴随文件）。未逐项核各版本细节，本批明示自拟保守形：不解码六参数仿射数值、不读 TIFF 像元与外部地理数据本体，计数
// 与软件/概念类元素名按 TIFF world file 栅格交换量（TIFF world file 文件/文件定义/文件属性/数据集/图层/要素图层/栅格图层/符号/渲染器/标注/类别/字段/注记/数据
// 源/工作空间/连接计数、每 world file平均符号/图层数等）自拟保守形、不臆测官方元素名；只对文本形（JSON 键值与元素形）作保守登记，真实 TIFF/TiffTfwx/Tfwx/JPEG/J
// pegJpegw/Jpegw/JPEG 2000/Jpeg2000J2w/J2w/JpegJgw/Jgw/JpegJpgw/Jpgw/generic/GenericWld/Wld/MrSID/SidSd
// w/Sdw/GIF/GifGfw/Gfw/PNG/PngPgw/Pgw/TIFF/GeoTIFF/TiffTfw/Tfw/Igw/Rnb/Sta/Trl/Lan/Gis/Dig/Ant/Sml/Gcc/
// Fft/Cff/Aoi/Hfa/Ige/Rrd/WorldFile/Affine 等词仅作特征标记与已知元素登记，混 NUL 只登记基名。拒绝探针由 `.tfwx` 轮换到 `.tifw`（Esri 登
// 记的 TIFF 世界文件原扩展名加 w 形：mytown.tif 的世界文件为 mytown.tifw，与 .tfw 首末字母加 w 形并列登记；与 .tfwx/.jpegw/.j2w/.jgw/.jp
// gw/.wld/.sdw/.bpw/.gfw/.pgw/.tfw/.igw/.rnb/.sta/.trl/.lan/.gis/.dig/.ant/.sml/.gcc/.fft/.cff/.aoi/.hf
// a/.ige/.rrd 同为栅格文件族；限定：.tifw 为 TIFF 世界文件原扩展名加 w 形真实登记、本批仅作拒绝探针、登记残余待后续核对具体角色与内部布局，不臆测其内部布局；.tfwx 本批不再
// 作探针、已收为 TIFF world file x 后缀形），grep 核对 `.tifw` 拒绝夹具全仓精确匹配零占用（parseFileSymbols("a.tifw" 零命中、含大小写形 .TIF
// W/.Tifw 无拒绝夹具；git grep -I -i 精确夹具形 a\.tifw 描述性命中 0 处/0 文件，扩展名形 \.tifw\b 描述性命中 0 处/0 文件）、无拒绝夹具占用（防子串误伤
// ：describe/test 名误伤复核 0，"a.tifw" 精确匹配含大小写 0 处（git grep -I -i 精确夹具形双核，排除 .git/node_modules））；未选 .ecww 作
// 探针：拒绝夹具虽零占用，但扩展名形已有描述性提及且 ECW 世界文件具体角色登记较弱，登记为残余待核；未选 .jp2w 作探针：拒绝夹具与扩展名形均已有既有命中（901 批探针与残余描述），非零占用；未
// 选 .prj/.pro/.img/.alg/.sig/.rrd/.aux 作探针：均已有既有扩展名形命中、非零占用，登记为残余顺延；未选 .ovr 作探针：.ovr 已收为 ArcGIS 栅格金字塔 o
// verview 文件；未选 .gd 作探针：.gd 已被用作 GDScript 拒绝用例；未选 .dlx 作探针：.dlx 已有 menuscript 夹具命中；未选 .cfg/.theme/.mate
// rial/.fontdata/.stylebox/.curve/.scn/.res/.ctex/.mesh/.sample/.cen/.tbt/.mtl 作探针：词形均有既有命中；探针选同族真实形、后续
// 可顺延核对）。专用容忍解析 parseTfwxFile：损坏/任意文本/空/CRLF/BOM/截断不抛错，混 NUL 只登记基名；特征门控认标记（TIFF world file|TIFF World F
// ile|TIFF TFWX|TiffTfwx|TiffWorldFile|GdalTfwx|HexagonTfwx|TfwxData|TfwxExchangeData|TfwxTiffTfwxFileD
// ata|TfwxGeospatialData|TfwxDataset|JPEG world file|JPEG World File|JPEG JPEGW|JpegJpegw|JpegWorldFile
// |GdalJpegw|HexagonJpegw|JpegwData|JpegwExch angeData|JpegwJpegJpegwFileData|JpegwGeospatialData|Jpegw
// Dataset|JPEG 2000 world file|JPEG 2000 World File|JPEG 2000 J2W|Jpeg2000J2w|Jpeg2000WorldFile|GdalJ2w
// |HexagonJ2w|J2wData|J2wExchangeData|J2wJpeg2000J 2wFileData|J2wGeospatialData|J2wDataset|JPEG world f
// ile|JPEG World File|JPEG JGW|JpegJgw|JpegWorldFile|G dalJgw|HexagonJgw|JgwData|JgwExchangeData|JgwJpe
// gJgwFileData|JgwGeospatialData|JgwDataset|JPEG JPGW|Jpeg Jpgw|JpegWorldFile|GdalJpgw|HexagonJpgw|Jpgw
// Data|JpgwExchangeData|JpgwJpegJpgwFileData|JpgwGeospatialDat a|JpgwDataset|generic world file|generic
//  World File|generic WLD|GenericWld|GenericWld|GenericWorldFile|G dalWld|HexagonWld|WldData|WldExchang
// eData|WldGenericWldFileData|WldGeospatialData|WldDataset|MrSID world file|MrSID World File|MrSID SDW|
// SidSdw|MrSidSdw|SidWorldFile|GdalSdw|HexagonSdw|SdwData|SdwExchangeData| SdwSidSdwFileData|SdwGeospat
// ialData|SdwDataset|BMP world file|BMP World File|BMP BPW|BmpBpw|BmpWorldFile |GdalBpw|HexagonBpw|BpwD
// ata|BpwExchangeData|BpwBmpBpwFileData|BpwGeospatialData|BpwDataset|GIF world file|GIF World File|GIF 
// GFW|GifGfw|GifWorldFile|GdalGfw|HexagonGfw|GfwData|GfwExchangeData|GfwGifGfwFile Data|GfwGeospatialDa
// ta|GfwDataset|PNG world file|PNG World File|PNG PGW|PngPgw|PngWorldFile|GdalPgw|Hexa gonPgw|PgwData|P
// gwExchangeData|PgwPngPgwFileData|PgwGeospatialData|PgwDataset|TIFF world file|TIFF World File|TIFF TF
// W|TiffTfw|TiffWorldFile|GeoTIFF|GeoTiff|GdalTfw|HexagonTfw|TfwData|TfwExchangeData|TfwTiffTf wFileDat
// a|TfwGeospatialData|TfwDataset|EHFA_HEADER_TAG|Ehfa_HeaderTag|Ehfa_File|Ehfa_Entry|Ehfa_Layer|Eh fa_D
// ata|Eimg_Layer|Eimg_Layer_SubSample|ERDAS_IMG_EXTERNAL_RASTER|ERDASIMAGINE|ErdasImagine|ERDAS color s
// cheme|ERDAS RNB|ErdasRnb|ErdasImagineRnb|WorldFile|world file|AffineTransform|ERDAS world file|ERDAS 
// World File|ERDAS IGW|ERDAS 7\.5 IGW|ERDAS 7\.x IGW|ErdasIgw|ErdasImagineIgw|HexagonIgw|GdalIgw|IgwDat
// a|I gwExchangeData|IgwErdasImagineIgwFileData|IgwGeospatialData|ErdasImagineErdasImagineIgwFile|ArcGI
// SErdasI magineIgwFile|CIMErdasImagineIgwFile|IgwErdasImagineIgwFileDefinition|IgwErdasImagineIgwFileP
// roperties|I gwDataset|ErdasImagineIgw|WorldFile|world file|ERDAS Statistics Trailer|ERDAS Statistics|
// ERDAS STA|ERDAS 7\.5 STA|ERDAS 7\.x STA|ErdasSta|ErdasImagineSta|HexagonSta|GdalSta|StaData|StaExchan
// geData|StaErdasImag ineStaFileData|StaGeospatialData|ErdasImagineErdasImagineStaFile|ArcGISErdasImagi
// neStaFile|CIMErdasImagi neStaFile|StaErdasImagineStaFileDefinition|StaErdasImagineStaFileProperties|S
// taDataset|ErdasImagineSta|E RDAS Trailer|ERDAS TRL|ERDAS 7\.5 TRL|ERDAS 7\.x TRL|ErdasTrl|ErdasImagin
// eTrl|HexagonTrl|GdalTrl|TrlData |TrlExchangeData|TrlErdasImagineTrlFileData|TrlGeospatialData|ErdasIm
// agineErdasImagineTrlFile|ArcGISErda sImagineTrlFile|CIMErdasImagineTrlFile|TrlErdasImagineTrlFileDefi
// nition|TrlErdasImagineTrlFileProperties |TrlDataset|ErdasImagineTrl|ERDAS LAN|ERDAS 7\.5 LAN|ERDAS 7\
// .x LAN|ErdasLan|ErdasImagineLan|HexagonLan| GdalLan|LanData|LanExchangeData|LanErdasImagineLanFileDat
// a|LanGeospatialData|ErdasImagineErdasImagineLan File|ArcGISErdasImagineLanFile|CIMErdasImagineLanFile
// |LanErdasImagineLanFileDefinition|LanErdasImagineLa nFileProperties|LanDataset|ErdasImagineLan|ERDAS 
// GIS|ERDAS 7\.5 GIS|ERDAS 7\.x GIS|ErdasGis|ErdasImagine Gis|HexagonGis|GdalGis|GisData|GisExchangeDat
// a|GisErdasImagineGisFileData|GisGeospatialData|ErdasImagine ErdasImagineGisFile|ArcGISErdasImagineGis
// File|CIMErdasImagineGisFile|GisErdasImagineGisFileDefinition|Gi sErdasImagineGisFileProperties|GisDat
// aset|ErdasImagineGis|ERDAS Digitize|ErdasDigitize|ErdasImagineDigitize|ErdasImagineDig|ERDAS Annotati
// on|ERDAS 7\.x Annotation|Erdas Annotation|ErdasImagineAnnotation|ErdasImagineAnt|ErdasImagineSml|Erda
// sImagineGcc|ErdasImagineFft|ErdasI magineCff|ErdasImagineAoi|ErdasImagineHfa|ErdasImagineRrd|ErdasIma
// gineIge|HexagonDig|HexagonAnt|HexagonS ml|HexagonGcc|HexagonFft|HexagonCff|HexagonAoi|HexagonHfa|Hexa
// gonRrd|HexagonIge|GdalDig|GdalAnt|GdalSml| GdalGcc|GdalFft|GdalCff|GdalAoi|GdalHfa|GdalRrd|GdalIge|Di
// gData|AntData|SmlData|GccData|FftData|CffData| AoiData|HfaData|RrdData|IgeData|DigExchangeData|AntExc
// hangeData|SmlExchangeData|GccExchangeData|FftExcha ngeData|CffExchangeData|AoiExchangeData|HfaExchang
// eData|RrdExchangeData|IgeExchangeData|DigErdasImagineD igFileData|AntErdasImagineDigFileData|AntErdas
// ImagineAntFileData|SmlErdasImagineAntFileData|SmlErdasImag ineSmlFileData|GccErdasImagineSmlFileData|
// FftErdasImagineSmlFileData|CffErdasImagineSmlFileData|AoiErdas ImagineSmlFileData|HfaErdasImagineSmlF
// ileData|RrdErdasImagineSmlFileData|IgeErdasImagineSmlFileData|DigG eospatialData|AntGeospatialData|Sm
// lGeospatialData|GccGeospatialData|FftGeospatialData|CffGeospatialData| AoiGeospatialData|HfaGeospatia
// lData|RrdGeospatialData|IgeGeospatialData|ErdasImagineErdasImagineDigFile| ArcGISErdasImagineDigFile|
// CIMErdasImagineDigFile|DigErdasImagineDigFileDefinition|DigErdasImagineDigFile Properties|ErdasImagin
// eErdasImagineAntFile|ArcGISErdasImagineAntFile|CIMErdasImagineAntFile|AntErdasImag ineAntFileDefiniti
// on|AntErdasImagineAntFileProperties|ErdasImagineErdasImagineSmlFile|ArcGISErdasImagine SmlFile|CIMErd
// asImagineSmlFile|SmlErdasImagineSmlFileDefinition|SmlErdasImagineSmlFileProperties|DigData set|AntDat
// aset|SmlDataset|GccDataset|FftDataset|CffDataset|AoiDataset|HfaDataset|RrdDataset|IgeDataset|E rdasIm
// agineDig|ErdasImagineAnt|ErdasImagineSml|ErdasImagineGcc|ErdasImagineFft|ErdasImagineCff|ErdasImag in
// eAoi|HierarchyAssociatedExtension|HierarchyAssociated|GroundControlPoints|GroundControl|FourierTransf
// o rmLayer|FourierTransform|AreaOfInterestLayer|AreaOfInterest|\bGcc\b|\bGCC\b|\bFft\b|\bFFT\b|\bCff\b
// |\bCF F\b|\bAoi\b|\bAOI\b|\bHfa\b|\bHFA\b|\bIge\b|\bIGE\b|\bRrd\b|\bRRD\b）且已知数据元素内至少三数值，无特征、数值不足三或无 A
// SCII 定义只登记文件基名、引用与导入边一并丢弃，数据数值不登记，未标注散文不取用，短串真词界防子串误伤（tfwx/tiff子串、alta.tfwx 类不触发门控；裸 Tfwx/TFWX、裸 tiff
// /TIFF 词不作标记，防词根与缩写异义误触发）。登记口径：文件基名剥 `.tfwx` 按 function 导出（行1，纯数字/非法基名不登记）；Manufacturer/Laboratory/Doc
// umentCreator 及 Tfwx/Jpegw/J2w/Jgw/Jpgw/Wld/Sdw/Bpw/Gfw/Pgw/Tfw/Igw/Rnb/Sta/Trl/Lan/Gis/Dig/Ant/Sml/Gc
// c/Fft/Cff/Aoi/Hfa/Ige/Rrd/Jpeg2000/Jpeg/Generic/Bmp/Gif/Png/Tiff/ErdasImagine/ArcGIS/CIM 软件与概念类元素（含TI
// FF world file 文件定义/TIFF world file 文件属性/数据集/TIFF world file 文件）首个标识符形词按class、CatalogNumber/UniqueIden
// tifier/ReportNumber/ModelNumber 首词按 const 分档登记（同名同 kind 只首个、跨 kind并存、与基名同名只基名但仍满足定义门控，非 ASCII 名不登记）；已
// 知元素值内其余标识符形词引用不算调用、无定义也收集纳入 watched，同名只首个，散文短词不误报。通用名/关键字引用侧未重定义不计、重定义（被登记为定义名或与基名同名）照计。导入：已知元素值内文件名形
// 词（.tfwx/.jpegw/.j2w/.jgw/.jpgw/.wld/.sdw/.bpw/.gfw/.pgw/.tfw/.igw/.rnb/.st a/.trl/.lan/.gis/.dig/.ant
// /.sml/.gcc/.fft/.cff/.aoi/.hfa/.ige/.rrd/.jpx/.j2c/.mjp2/.mj2/.jpgm/.jpm/.jpf/ .jpc/.j2k/.jp2/.ecw/.e
// rs/.vrt/.ovr/.qix/.atx/.aih/.ain/.sbn/.avl/.3dt/.sxt/.gxt/.mxt/.asa/.ama/.aga/.pmf /.ecd/.msd/.sddraf
// t/.odc/.dbconn/.sde/.3dd/.sxd/.stylx/.pyt/.atbx/.loz/.loc/.gcpk/.gpk/.lpk/.mpk/.tpk/.m mpk/.mspk/.spk
// /.slpk/.vtpk/.gpkx/.tpkx/.lpkx/.mpkx/.ppkx/.pagx/.mapx/.lyrx/.lyr/.sld/.qpt/.qgd/.qgz/.qgs /.mvt/.o5c
// /.o5m/.osm/.pbf/.fgb/.pmtiles/.mbtiles/.kmz/.gpkg/.shp/.topojson/.geojson/.cityjson/.gml/.mvdx ml/.bc
// f/.ifc/.gbxml/.stf/.evo/其余既有照明与数据扩展名/.dat 结尾）逐条登记external 边（同 specifier 只首条，resolvedFile=null 不猜本地，na
// mes 含非通用 ASCII 主干、通用主干为空，导入主干计引用）。符号名大小写敏感。`inspect code`收 `.tfwx`。残余：跨语言其余（.tifw 等）与各语言本地文件解析；TIFF w
// orld file geospatial data 的数据解码（六参数仿射数值/文件定义/属性/数据集等价形）、.tifw TIFF world file 原扩展名加 w 形顺延（下一残余，Esri 明
// 文登记 mytown.tif→mytown.tifw、具体角色待核对）、.jp2w JPEG 2000 world file 原扩展名加 w 推得形（901 批拒绝探针，公开登记未见明文登记、具体角色待
// 核对）、.ecww ECW world file 形（已有描述性提及、具体角色待核对）、.prj 投影伴随文件形（已有既有命中、具体角色待核对）、.pro ERDAS投影伴随文件形（已有既有命中、具体角
// 色待核对）、.alg ERDAS ER Mapper Algorithm 文件形（已有既有命中、具体角色待核对）、.sig ERDAS HFA同族扩展名文件形（已有既有命中、具体角色待核对）、.img 
// ERDAS IMAGINE HFA 规范主扩展名文件形、.rrd ERDAS IMAGINE reduced-resolution dataset栅格金字塔文件形、.ovr ERDAS IMAGINE 
// 标注图层形与已收 ArcGIS 金字塔形同扩展名冲突、.sbx 空间索引伴随文件形、.tbx 旧版工具箱文件形、.lox 经典定位器索引与 .loc.xml元数据/规则文件形、多词公司/软件名完整登记、
// 非 ASCII 名、无特征/无 ASCII 定义文档的引用与导入边、导入本地文件解析（外部文件不猜本地）；既有各语言、电子表格与 PDF 残余不变。

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeGraph, CodeGraphError, parseFileSymbols } from "../../src/codeGraph.ts";
import { inspectCode } from "../../src/inspectCli.ts";

// 组合形：仿 TFWX/JPGW/WLD/BPW/GFW/TFW/IGW/RNB/STA/TRL/LAN/GIS/DIG/ANT/SML/GCC/FFT/CFF/AOI/HFA/RRD TIFF world file 栅格文件交换量自拟
// （Header/ExchangeTools/TfwxData；真实
// .tfwx 存六参数仿射地理配准信息，不按官方
// 内部布局解码、夹具为文本形、不臆测官方内部布局）。
// 组合形：仿 TFWX/J2W/JGW/JPGW/WLD/BPW/GFW/TFW/IGW/RNB/STA/TRL/LAN/GIS/DIG/ANT/SML/GCC/FFT/CFF/AOI/HFA/RRD TIFF world file 栅格文件交换量自拟
// （Header/ExchangeTools/TfwxData；真实
// .tfwx 存六参数仿射地理配准信息，不按官方
// 内部布局解码、夹具为文本形、不臆测官方内部布局）。
const MAIN = [
  "{",
  '  "type": "CIMTiffTfwxFile",',
  '  "format": "TFWX TIFF world file file",',
  '  "metadata": [["name", "city"], ["format", "3dt"]],',
  '  "bbox": [0, 0, 10, 10],',
  '  "Header": {',
  '    "Manufacturer": "AcmeLighting lighting_curve",',
  '    "CatalogNumber": "ARC100 rev_a",',
  '    "ModelNumber": "Tfwx100 sample_curve",',
  '    "Description": "TiffTfwxFileLighting conflict_curve",',
  '    "Laboratory": "BrightLab shp_dataset",',
  '    "ReportNumber": "RPT2026 partner.tfwx partner.jpegw partner.j2w partner.jgw partner.jpgw partner.wld partner.sdw partner.bpw partner.gfw partner.pgw partner.tfw partner.igw partner.rnb partner.sta partner.trl partner.lan partner.gis partner.dig partner.ant partner.sml partner.gcc partner.fft partner.cff partner.aoi partner.hfa partner.ige partner.jpx partner.j2c partner.mjp2 partner.mj2 partner.jpgm partner.jpm data.dat",',
  '    "DocumentCreator": "LightingDocs creator_case",',
  '    "UniqueIdentifier": "UID2026 uid_case"',
  "  },",
  '  "ExchangeTools": {',
  '    "TfwxSoftware": "LightingPro pro_case",',
  '    "TiffSoftware": "TiffPro tiff_case",',
    '    "WldSoftware": "WldPro wld_case",',
    '    "GenericSoftware": "GenericPro generic_case",',
  '    "SdwSoftware": "SdwPro sdw_case",',
  '    "BpwSoftware": "BpwPro bpw_case",',
    '    "GfwSoftware": "GfwPro gfw_case",',
  '    "PgwSoftware": "PgwPro pgw_case",',
  '    "JpgwDataset": "JpgwBase jpgwbase_case",',
  '    "TfwxDataset": "LightingBase base_case",',
  '    "TfwxContainer": "ConceptDesk editor_case"',
  "  },",
  '  "transform": { "scale": [0.001, 0.001], "translate": [0, 0] },',
  '  "TfwxData": {',
  '    "TfwxFeatureCount": 2,',
  '    "FeatureCount": 3,',
  '    "TfwxLayerCount": 12,',
  '    "TagCount": 48',
  "  },",
  '  "styleDefinitions": [{ "type": "CIMFeatureLayer", "name": "CityRoads roads_case", "labelClasses": "RoadLabels labels_case" }],',
  '  "elements": [["TfwxTiffTfwxFileData", "TfwxGeospatialData"]]',
  "}",
].join("\n") + "\n";

const SINGLE = [
  "{",
  '  "type": "TfwxDataset",',
  '  "entryCount": 3,',
  '  "bbox": [0, 0, 10, 10],',
  '  "Header": { "Manufacturer": "SoloLighting single_class" },',
  '  "transform": { "scale": [0.001, 0.001], "translate": [0, 0] },',
  '  "TfwxData": { "TfwxFeatureCount": 2, "FeatureCount": 3, "PrimitiveBlockCount": 12 },',
  '  "elements": [["TfwxTiffTfwxFileData", "TfwxGeospatialData"]]',
  "}",
].join("\n") + "\n";

const REJECTION_TAIL = "IES TM-37 sky glow data 与 IES TM-38 tunable-white solid-state lighting data、IES TM-39 temporal light modulation visual response data、IES TM-40 correlated color temperature and Planckian locus distance data、IES TM-41 solid-state light output maintenance electronic data transfer data、IES LM-81 skylight and tubular daylighting device photometric data、IES LM-78 integrating sphere total luminous flux measurement data、IES LM-77 digital screen imaging photometry luminaire and lamp intensity distribution data、IES LM-76 fiber optic lighting system photometric data、IES LM-75 goniometer measurements types and photometric coordinate systems data、IES LM-74 luminaire component data electronic transfer data、IES LM-73 entertainment lighting luminaire photometric testing data、IES LM-72 directional positioning of photometric data、IES LM-71 photometric measurement of tunnel lighting installations data、IES LM-70 near-field photometry data、IES LM-69 roadway luminaire photometric report interpretation data、IES LM-68 vehicular traffic control signal head photometric evaluation data、IES LM-67 lighting calculation procedures and criteria specification data、IES LM-66 single-based fluorescent lamp electrical and photometric measurement data、IES LM-65 single-based fluorescent lamp life testing data、IES LM-64 parking area photometric measurement data、IES LM-63 photometric data electronic transfer data、IES LM-62 fluorescent lamp and ballast thermal measurement data、IES LM-61 installed high intensity discharge luminaire operating factor data、IES LM-59 low pressure sodium lamp electrical and photometric measurement data、IES LM-58 spectroradiometric measurement data、IES LM-56 air-cooled heat transfer luminaire photometric and thermal testing data、IES LM-55 ultraviolet radiation from light sources measurement data、IES LM-54 lamp seasoning data、IES LM-51 high intensity discharge lamp electrical and photometric measurement data、IES LM-50 roadway and street lighting installation photometric measurement data、IES LM-49 incandescent filament lamp life testing data、IES LM-48 locking-type photoelectric control device calibration testing data、IES LM-47 high intensity discharge lamp life testing data、IES LM-46 indoor luminaire photometric testing data、IES LM-45 general service incandescent filament lamp electrical and photometric measurement data、IES LM-44 total and diffuse reflectometry data、IES LM-41 indoor fluorescent luminaire photometric testing data、IES LM-40 fluorescent lamp life testing data、IES LM-37 indoor luminaire average luminance determination data、IES LM-35 floodlight photometric testing data、IES LM-31 roadway and area lighting luminaire photometric testing data、IES LM-28 photometric laboratory electrical instrument selection care and use guide data、IES LM-20 reflector type lamp photometry data、IES LM-11 searchlight photometric testing data、IES LM-10 roadway and area lighting fluorescent luminaire photometric testing data、IES LM-9 fluorescent lamp electrical and photometric measurement data、IES LM-5 area and sports lighting photometric measurement guide data、IES LM-16 light source colorimetry practical guide data、IES LM-17 light source stroboscopic effect evaluation data、IES LM-34 maintained illumination calculation procedure data、IES LM-52 roadway sign installation photometric measurement guide data、IES LM-98 solid-state lighting component in-situ temperature measurement data、IES TM-27 spectral data electronic transfer data、IES TM-24 recommended illuminance light source spectrum adjustment optional method data、IES TM-23 lighting control protocol data、IES TM-15 outdoor luminaire classification system data、IES TM-12 mesopic spectral visual performance data、IES TM-16 solid-state lighting source and system data、IES TM-18 light and human health data、IES RP-46 physiological and behavioral effects of lighting data、IES RP-47 landscape lighting data、IES RP-48 lighting power distribution data、IES RP-49 jail and lockup lighting data、IES LP-1 quality lighting for people and buildings data、IES LP-2 quality lighting for people in outdoor environments data、IES LP-3 designing and specifying daylighting for buildings data、IES LP-4 electric light sources properties selection and specification data、IES LP-6 lighting control systems properties selection and specification data、IES LP-7 lighting design and construction process data、IES LP-8 lighting and control systems commissioning process data、IES LP-9 upgrading lighting systems in commercial and industrial facilities data、IES LP-10 sustainable lighting data、IES LP-11 environmental considerations for outdoor lighting data、IES LP-12 iot connected lighting data、IES LP-13 resilient lighting systems data、IES LP-30 color rendition specification guide data、IES LS-1 lighting nomenclature and definitions data、IES LS-2 concepts and language of lighting data、IES LS-3 physics and optics of radiant energy data、IES LS-4 measurement of light the science of photometry data、IES LS-5 color data、IES LS-6 calculation of light and its effects data、IES LS-7 vision eye and brain data、IES LS-8 vision perception and performance data、IES RP-1 lighting office spaces data、IES RP-2 lighting retail spaces data、IES RP-3 lighting educational facilities data、IES RP-4 lighting library spaces data、IES RP-5 daylighting buildings data、IES RP-6 sports and recreational areas lighting data、IES RP-7 industrial facilities lighting data、IES RP-8 roadway and parking facilities lighting data、IES RP-9 hospitality spaces lighting data、IES RP-10 common applications lighting data、IES RP-11 residential interior and exterior lighting data、IES RP-12 marine lighting data、IES RP-14 airport service area lighting data、IES RP-16 illuminating engineering nomenclature and definitions data、IES RP-17 airport road automobile parking area lighting data、IES RP-19 roadway sign lighting data、IES RP-20 parking facilities lighting data、IES RP-22 tunnel lighting data、IES RP-24 lighting offices containing computer visual display terminals data、IES RP-27 photobiological safety for lighting systems data、IES RP-28 lighting and visual environment for older adults and visually impaired data、IES RP-29 hospital and healthcare facilities lighting data、IES RP-30 museum lighting data、IES RP-31 economic analysis of lighting data、IES RP-36 lighting maintenance data、IES RP-37 lighting airport outdoor environments data、IES RP-38 lighting performance videoconferencing rooms data、IES RP-39 off-roadway sign luminance data、IES RP-40 port terminals lighting data、IES RP-41 theaters and worship spaces lighting data、IES RP-42 dimming and control method designations data、IES RP-43 exterior applications lighting data、IES RP-44 ultraviolet germicidal irradiation data、IES RP-45 horticultural lighting data、IES G-1 security lighting for people property and critical infrastructure data、IES G-2 general illumination white light emitting diode technologies data、IES DG-1 color and illumination design guide data、IES DG-3 application of luminaire symbols on lighting design drawings data、IES DG-4 roadway lighting maintenance design guide data、IES DG-2 warehouse lighting design guide data、IES DG-10 choosing light sources for general lighting design guide data、IES DG-18 light and design quality lighting design guide data、IES DG-19 roundabout lighting design guide data、IES DG-20 stage lighting theatre auditorium planning design guide data、IES DG-21 residential street lighting design guide data、IES DG-22 sustainable lighting design guide data、IES DG-23 toll plaza lighting design guide data、IES DG-25 hotel lighting design guide data、IES DG-26 roadway work zone lighting design guide data、IES DG-28 roadway lighting control systems design guide data、IES DG-29 lighting and control systems commissioning process design guide data、IES DG-31 active core sunlighting for buildings design guide data、DIALux evo lighting design project data、DIALux STF Standard Transfer Format room exchange data、gbXML Green Building XML building exchange data、IFC Industry Foundation Classes building information exchange data、BCF BIM Collaboration Format building issue viewpoint collaboration data、mvdXML Model View Definition IFC model view definition exchange data、CityGML/GML Geography Markup Language 3D city model exchange data、CityJSON CityGML data model JSON encoding 3D city model exchange data、GeoJSON RFC 7946 geospatial feature geometry JSON exchange data、TopoJSON topological geospatial JSON exchange data、ESRI Shapefile geospatial vector exchange data、OGC GeoPackage geospatial SQLite exchange data、KMZ KML ZIP packaged geospatial exchange data、MBTiles tile container geospatial exchange data、PMTiles single-file tile archive geospatial exchange data、FlatGeobuf FlatBuffers binary vector geospatial exchange data、OSM PBF Protocolbuffer binary geospatial exchange data、OSM XML geospatial exchange data、OSM o5m binary geospatial exchange data、OSM o5c binary change geospatial exchange data、Mapbox Vector Tile geospatial exchange data、QGIS project geospatial data、QGIS ZIP packaged project geospatial data、QGIS auxiliary SQLite geospatial data、QGIS print layout template geospatial data、OGC Styled Layer Descriptor geospatial data、ArcGIS layer file geospatial data、ArcGIS Pro layer file geospatial data、ArcGIS Pro map file geospatial data、ArcGIS Pro layout file geospatial data、ArcGIS Pro project package geospatial data、ArcGIS Pro map package geospatial data、ArcGIS Pro layer package geospatial data、ArcGIS Pro tile package geospatial data、ArcGIS Pro geoprocessing package geospatial data、ArcGIS vector tile package geospatial data、ArcGIS scene layer package geospatial data、ArcGIS legacy scene layer package geospatial data、ArcGIS mobile scene package geospatial data、ArcGIS mobile map package geospatial data、ArcGIS tile package geospatial data、ArcGIS map package geospatial data、ArcGIS legacy layer package geospatial data、ArcGIS legacy geoprocessing package geospatial data、ArcGIS locator package geospatial data、ArcGIS address locator geospatial data、ArcGIS locator index geospatial data、ArcGIS toolbox geospatial data、ArcGIS Python toolbox geospatial data、ArcGIS Pro style geospatial data、ArcGIS ArcScene geospatial data、ArcGIS ArcGlobe geospatial data、ArcGIS geodatabase connection geospatial data、ArcGIS document database connection geospatial data、ArcGIS OLE DB connection geospatial data、ArcGIS service definition draft geospatial data、ArcMap map service definition geospatial data、Esri classifier definition geospatial data、ArcGIS published map file geospatial data、ArcGlobe animation file geospatial data、ArcMap animation file geospatial data、ArcScene animation file geospatial data、ArcMap map template file geospatial data、ArcCatalog template file geospatial data、ArcScene template file geospatial data、ArcGlobe template file geospatial data、ArcView legend file geospatial data、Esri shapefile spatial index file geospatial data、Esri shapefile attribute index file geospatial data、Esri shapefile attribute index companion file geospatial data、ArcGIS Pro per-field attribute index file geospatial data、GDAL shapefile spatial index file geospatial data、ArcGIS raster pyramid file geospatial data、GDAL virtual raster file geospatial data、ER Mapper raster header file geospatial data、ECW compressed raster file geospatial data、JPEG 2000 raster file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、JPEG 2000 Part 6 compound image file geospatial data、Motion JPEG 2000 file、Motion JPEG 2000 file、JPEG 2000 codestream file geospatial data、JPEG 2000 Part 2 JPX file geospatial data、ERDAS IMAGINE large raster spill file geospatial data、ERDAS IMAGINE HFA file geospatial data、ERDAS IMAGINE Area of Interest layer file geospatial data、ERDAS HFA hierarchy-associated extension file geospatial data、ERDAS IMAGINE Fourier Transform layer file geospatial data、ERDAS IMAGINE Ground Control Points file geospatial data、ERDAS HFA hierarchy-associated SML extension file geospatial data、ERDAS 7.x Annotation file geospatial data、ERDAS Digitize file geospatial data、ERDAS GIS file geospatial data、ERDAS LAN file geospatial data、ERDAS Trailer file geospatial data、ERDAS Statistics trailer file geospatial data、ERDAS color scheme file geospatial data、ERDAS IMAGINE world file geospatial data、TIFF world file geospatial data、PNG world file geospatial data、GIF world file geospatial data、BMP world file geospatial data、MrSID world file geospatial data、generic world file geospatial data、JPEG world file geospatial data、JPEG world file geospatial data、JPEG 2000 world file geospatial data、JPEG world file geospatial data、TIFF world file geospatial data";

describe("batch903 code graph TIFF world file geospatial data", () => {
  test("基名 function、元素定义分档、引用与文件导入边", () => {
    const f = parseFileSymbols("geo/city.tfwx", MAIN);
    expect(f.defs.map((d) => [d.name, d.kind, d.line, d.exported]))
      .toEqual([
        ["city", "function", 1, true],
        ["AcmeLighting", "class", 7, true],
        ["ARC100", "const", 8, true],
        ["Tfwx100", "const", 9, true],
        ["BrightLab", "class", 11, true],
        ["RPT2026", "const", 12, true],
        ["LightingDocs", "class", 13, true],
        ["UID2026", "const", 14, true],
        ["LightingPro", "class", 17, true],
        ["TiffPro", "class", 18, true],
        ["WldPro", "class", 19, true],
        ["GenericPro", "class", 20, true],
        ["SdwPro", "class", 21, true],
        ["BpwPro", "class", 22, true],
        ["GfwPro", "class", 23, true],
        ["PgwPro", "class", 24, true],
        ["JpgwBase", "class", 25, true],
        ["LightingBase", "class", 26, true],
        ["ConceptDesk", "class", 27, true],
        ["RoadLabels", "class", 36, true],
      ]);
    expect(f.refs.map((r) => [r.name, r.call, r.enclosing]))
      .toEqual([
        ["lighting_curve", false, "city"],
        ["rev_a", false, "city"],
        ["sample_curve", false, "city"],
        ["TiffTfwxFileLighting", false, "city"],
        ["conflict_curve", false, "city"],
        ["shp_dataset", false, "city"],
        ["partner", false, "city"],
        ["creator_case", false, "city"],
        ["uid_case", false, "city"],
        ["pro_case", false, "city"],
        ["tiff_case", false, "city"],
        ["wld_case", false, "city"],
        ["generic_case", false, "city"],
        ["sdw_case", false, "city"],
        ["bpw_case", false, "city"],
        ["gfw_case", false, "city"],
        ["pgw_case", false, "city"],
        ["jpgwbase_case", false, "city"],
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
      ["partner.tfwx", true, null, ["partner"]],
      ["partner.jpegw", true, null, ["partner"]],
      ["partner.j2w", true, null, ["partner"]],
      ["partner.jgw", true, null, ["partner"]],
      ["partner.jpgw", true, null, ["partner"]],
      ["partner.wld", true, null, ["partner"]],
      ["partner.sdw", true, null, ["partner"]],
      ["partner.bpw", true, null, ["partner"]],
      ["partner.gfw", true, null, ["partner"]],
      ["partner.pgw", true, null, ["partner"]],
      ["partner.tfw", true, null, ["partner"]],
      ["partner.igw", true, null, ["partner"]],
      ["partner.rnb", true, null, ["partner"]],
      ["partner.sta", true, null, ["partner"]],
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
    const f = parseFileSymbols("geo/tiff.tfwx", [
      "{",
      '  "type": "TfwxDataset",',
      '  "Header": { "Manufacturer": "TfwxPro2 tiff TIFF Tiff tfwx TFWX Tfwx TfwxSoftware TfwxDataset jpg JPG Jpg jpeg JPEG Jpeg jpegw JPEGW Jpegw JpegwSoftware JpegwDataset j2w J2W J2w J2wSoftware J2wDataset jgw JGW Jgw JgwSoftware JgwDataset jpeg2000 JPEG2000 Jpeg2000 jp2 JP2 Jp2 JpgwSoftware JpgwDataset TiffSoftware TiffDataset jpgw JPGW Jpgw sdw SDW Sdw SdwSoftware SdwDataset bpw BPW Bpw BpwSoftware BpwDataset BpwData bpwsoftware bpwdataset BpwFeatureCount BpwWorldFileCount BpwColorCount BpwAffineCount BmpBpw bmpbpw BmpBpwFile bmpbpwfile BmpSoftware BmpDataset bmpsoftware bmpdataset BMP Bmp bmp gfw GFW Gfw GfwSoftware GfwDataset GfwData gfwsoftware gfwdataset GfwFeatureCount GfwWorldFileCount GfwColorCount GfwAffineCount GifGfw gifgfw GifGfwFile gifgfwfile GifSoftware GifDataset gifsoftware gifdataset GIF Gif gif pgw PGW Pgw PgwSoftware PgwDataset PgwData pgwsoftware pgwdataset PgwFeatureCount PgwWorldFileCount PgwColorCount PgwAffineCount PngPgw pngpgw PngPgwFile pngpgwfile PngSoftware PngDataset pngsoftware pngdataset PNG Png png tfw TFW Tfw TfwSoftware TfwDataset TfwData tfwsoftware tfwdataset TfwFeatureCount TfwWorldFileCount TfwColorCount TfwAffineCount TiffTfw tifftfw TiffTfwFile tifftfwfile TiffSoftware TiffDataset tiffsoftware tiffdataset TIFF Tiff tiff GeoTIFF GeoTiff geotiff igw IGW Igw JpgwSoftware JpgwDataset JpgwData jpgwsoftware jpgwdataset JpgwFeatureCount JpgwWorldFileCount JpgwColorCount JpgwAffineCount JpegJpgw jpegjpgw JpegJpgwFile jpegjpgwfile TiffSoftware TiffDataset genericsoftware genericdataset generic Generic generic generic Generic bmp rnb RNB Rnb jpgw JPGW Jpgw WorldFile worldfile ColorAffine coloraffine Affine affine JpgwSoftware JpgwDataset JpgwData jpgwsoftware jpgwdataset JpgwFeatureCount JpgwWorldFileCount JpgwColorCount JpgwAffineCount Jpgw jpgw JPGW JpegJpgw jpegjpgw JpegJpgw jpegjpgw JpegJpgwFile jpegjpgwfile jpgw JPGW Jpgw sta STA Sta trl TRL Trl AntSoftware AntDataset AntData antsoftware antdataset GccSoftware GccDataset GccData gccsoftware gccdataset FftSoftware FftDataset FftData fftsoftware fftdataset gcc GCC Gcc fft FFT Fft ant ANT Ant gis GIS Gis lan LAN Lan dig DIG Dig DigSoftware DigDataset DigData digsoftware digdataset DigFeatureCount Digitize digitize DIGITIZE ErdasDigitize erdasdigitize ErdasImagineDigitize ErdasImagineDig erdasimaginedig ErdasImagineDigFile erdasimaginedigfile LanSoftware LanDataset LanData gissoftware gisdataset LanFeatureCount Gis gis GIS ErdasGis erdasgis ErdasImagineGis ErdasImagineGis erdasimaginegis ErdasImagineGisFile erdasimaginegisfile AntSoftware AntDataset AntData antsoftware antdataset AntFeatureCount Annotation annotation ErdasImagineAnt erdasimagineant ErdasImagineAntFile erdasimagineantfile CffSoftware CffDataset CffData cffsoftware cffdataset GroundControl groundcontrol GroundControlPoints AntSoftware AntDataset AntData AntFeatureCount smlsoftware smldataset AoiSoftware AoiDataset AoiData AoiFeatureCount aoisoftware aoidataset AreaOfInterest areaofinterest AreaOfInterestLayer ErdasImagineAoi erdasimagineaoi Mj2Software Mj2Dataset JpmSoftware JpmDataset JpmData JpmFeatureCount jpmsoftware jpmdataset erdasimagine ErdasImagine Erdasimagine gdal GDAL Gdal wavelet Wavelet WAVELET compressed Compressed COMPRESSED sml SML Sml mj2 MJ2 Mj2 rrd RRD Rrd sml SML Sml j2c J2C J2c mjp2 MJP2 Mjp2 jpc JPC Jpc j2k J2K J2k jp2 JP2 Jp2 erdasimagine ErdasImagine ERDASIMAGINE ErdasImagineSml ErdasImagineCompoundImage CompoundImage compoundimage MixedRasterContent mixedrastercontent ErdasImagineMultiLayer Statistics Histogram Metadata Sml ErdasImagine Hexagon Gdal Sdk SDK Geospatial Raster Dataset Compressed Version FormatVersion WaveletCompression StatisticsHeader HistogramHeader MetadataHeader SmlHeader Software Library Encoding Decoding Imagery Mosaic Overview LastUpdated erdasimaginesml statistics histogram metadata sml erdasimagine hexagon gdal sdk geospatial raster dataset compressed version formatversion waveletcompression statisticsheader histogramheader metadataheader smlheader software library encoding decoding imagery mosaic overview lastupdated lastupdated TiffSoftware TiffDataset ErdasImagineErdasImagineAntFile ErdasImagineErdasImagineAntFileDefinition ErdasImagineErdasImagineAntFileProperties ArcGISErdasImagineSmlFile ArcGISErdasImagineSmlFileDefinition ArcGISErdasImagineAntFileProperties erdasimaginesoftware erdasimaginedataset erdasimagineerdasimaginesmlfile erdasimagineerdasimaginesmlfiledefinition erdasimagineerdasimaginesmlfileproperties arcgiserdasimaginesmlfile arcgiserdasimaginesmlfiledefinition arcgiserdasimaginesmlfileproperties arcgis ArcGIS Arcgis esri ESRI Esri wavelet Wavelet WAVELET compressed Compressed COMPRESSED erdasimaginesml ErdasImagineSml erdasimaginesmlfile ErdasImagineSmlFile sml SML Sml mj2 MJ2 Mj2 rrd RRD Rrd sml SML Sml jpc JPC Jpc aih AIH Aih arcaih ArcAih arcaihs attributeindexcompanionfile AttributeIndexCompanionFile ain AIN Ain sbn SBN Sbn avl AVL Avl dt DT Dt sxt SXT Sxt gxt GXT Gxt mxt MXT Mxt asa ASA Asa ama AMA Ama aga AGA Aga erdasimaginemj2 ErdasimagineMj2 erdasimaginemj2s feature features Feature Features erdasimaginesmlfiledefinition erdasimaginesmlfiledefinitions ErdasImagineSmlFileDefinition ErdasImagineSmlFileDefinitions erdasimaginesmlfileproperties erdasimaginesmlfileproperties ErdasImagineAntFileProperties ErdasImagineAntFileProperties dataset datasets Dataset Datasets erdasimaginesmlfile erdasimaginesmlfiles ErdasImagineSmlFile ErdasImagineSmlFiles document documents Document Documents lyr LYR Lyr compressed Compressed COMPRESSED Mj2FeatureCount FeatureCount Mj2ErdasImagineSmlFileCount ErdasImagineSmlFileCount Mj2DatasetCount DatasetCount Mj2DocumentCount DocumentCount Mj2ErdasImagineSmlFileDefinitionCount ErdasImagineSmlFileDefinitionCount Mj2ErdasImagineAntFilePropertiesCount ErdasImagineAntFilePropertiesCount Mj2DatasetCount DatasetCount AverageFeaturesPerMj2 mj2featurecount featurecount mj2erdasimaginesmlfilecount erdasimaginesmlfilecount mj2datasetcount datasetcount mj2documentcount documentcount mj2erdasimaginesmlfiledefinitioncount erdasimaginesmlfiledefinitioncount mj2erdasimaginesmlfilepropertiescount erdasimaginesmlfilepropertiescount mj2datasetcount datasetcount Mj2ErdasImagineSmlFileDefinition Mj2ErdasImagineAntFileProperties Mj2Dataset Mj2Feature Mj2ErdasImagineSmlFile Mj2Document mj2erdasimaginesmlfiledefinition mj2erdasimaginesmlfileproperties mj2dataset mj2feature mj2erdasimaginesmlfile mj2document erdasimaginesmlfile erdasimaginesmlfiles ErdasImagineSmlFile ErdasImagineSmlFiles page pages mapframe mapframes scalebar northarrow mj2erdasimaginesmlfile cimerdasimaginesmlfile arcgis ArcGIS Arcgis esri Esri ESRI layer layers file map maps Map Maps Mj2ErdasImagineSmlFileCount MapCount mj2erdasimaginesmlfilecount mapcount Mj2ErdasImagineSmlFile CIMErdasImagineAntFile files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends Mj2Data Mj2ExchangeData Mj2ErdasImagineSmlFileData Mj2GeospatialData ErdasImagineErdasImagineAntFile ErdasImagineErdasImagineAntFile EsriErdasImagineSmlFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label Mj2LayerCount LayerCount Mj2FeatureLayerCount FeatureLayerCount Mj2RasterLayerCount RasterLayerCount Mj2GroupLayerCount GroupLayerCount Mj2ServiceLayerCount ServiceLayerCount Mj2SymbolCount SymbolCount Mj2RendererCount RendererCount Mj2LabelCount LabelCount Mj2ClassCount ClassCount Mj2FieldCount FieldCount Mj2AnnotationCount AnnotationCount Mj2DefinitionQueryCount DefinitionQueryCount Mj2DataSourceCount DataSourceCount Mj2WorkspaceCount WorkspaceCount Mj2ConnectionCount ConnectionCount Mj2LegendCount LegendCount Mj2ScaleRangeCount ScaleRangeCount AverageSymbolsPerMj2 AverageLayersPerMj2 AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness mj2layercount layercount mj2featurelayercount featurelayercount mj2rasterlayercount rasterlayercount mj2grouplayercount grouplayercount mj2servicelayercount servicelayercount mj2symbolcount symbolcount mj2renderercount renderercount mj2labelcount labelcount migelasscount classcount mj2fieldcount fieldcount mj2annotationcount annotationcount mj2definitionquerycount definitionquerycount mj2datasourcecount datasourcecount mjpegworkspacecount workspacecount migeonnectioncount connectioncount mj2legendcount legendcount mj2scalerangecount scalerangecount averagesymbolspermj2 averagelayerspermj2 averageclassesperrenderer averagelabelsperlayer Mj2Software Mj2Dataset RrdEditor Mj2Tool Mj2Planner Mj2Calculator Mj2Checker Mj2LibraryManager Mj2Library Mj2Console Mj2Rack Mj2Container ArcGISMj2Software ArcGISSoftware ErdasImagineErdasImagineAntFileSoftware Mj2FeatureLayer Mj2RasterLayer Mj2GroupLayer Mj2ServiceLayer Mj2Symbol Mj2Renderer Mj2Label Mj2Annotation Mj2DefinitionQuery Mj2DataSource Mj2Workspace Mj2Connection Mj2Legend Mj2ScaleRange Mj2Layer Mj2ErdasImagineSmlFile Mj2Canvas Mj2Project mj2software mj2dataset mj2editor mj2tool mj2planner migealculator migehecker mj2librarymanager mj2library migeonsole mj2rack migeontainer arcgismj2software arcgissoftware erdasimagineerdasimaginesmlfilesoftware mj2featurelayer mj2rasterlayer mj2grouplayer mj2servicelayer mj2symbol mj2renderer mj2label mj2annotation mj2definitionquery mj2datasource mjpegworkspace migeonnection mj2legend mj2scalerange mj2layer mj2erdasimaginesmlfile migeanvas mj2project erdasimagineerdasimaginesmlfile erdasimagineerdasimaginesmlfile esrierdasimaginesmlfile pro Pro PRO json JSON Json cim CIM Cim erdasimaginesmlfiledocument erdasimaginesmlfiledocuments erdasimaginesmlfiledefinition erdasimaginesmlfiledefinitions cimerdasimaginesmlfiledocument cimfeaturelayer cimrasterlayer cimgrouplayer cimannotationlayer cimlabelclass cimsimplerenderer cimuniquevaluerenderer cimclassbreaksrenderer cimdataconnection cimfeaturetable cimlayer dataconnection dataconnections featuretable featuretables labelclass labelclasses CIMErdasImagineAntFile CIMFeatureLayer CIMRasterLayer CIMGroupLayer CIMAnnotationLayer CIMLabelClass CIMSimpleRenderer CIMUniqueValueRenderer CIMClassBreaksRenderer CIMDataConnection CIMFeatureTable CIMLayer ErdasImagineSmlFileDocument ErdasImagineSmlFileDefinitions LabelClasses DataConnection FeatureTable ArcGISPro arcgispro mpk MPK Mpk feature features Feature Features mapdocument mapdocuments MapDocument MapDocuments style stylees Style Stylees maplayout maplayouts MapLayout MapLayouts style styles Style Styles document documents Document Documents mxd MXD Mxd compressed Compressed COMPRESSED MpkFeatureCount FeatureCount MpkStyleCount StyleCount MpkLayoutCount LayoutCount MpkDocumentCount DocumentCount MpkMapDocumentCount MapDocumentCount MpkStyleCount StyleCount MpkMapLayoutCount MapLayoutCount AverageFeaturesPerMpk mpkfeaturecount featurecount mpkstylecount stylecount mpklayoutcount layoutcount mpkdocumentcount documentcount mpkmapdocumentcount mapdocumentcount mpkstylecount stylecount mpkmaplayoutcount maplayoutcount MpkMapDocument MpkStyle MpkMapLayout MpkFeature MpkStyle MpkDocument mpkmapdocument mpkstyle mpkmaplayout mpkfeature mpkstyle mpkdocument mappackage mappackages MapPackage MapPackages page pages mapframe mapframes scalebar northarrow mpkmappackage cimmappackage arcgis ArcGIS Arcgis esri Esri ESRI layer layers file map maps Map Maps MpkMapPackageCount MapCount mpkmappackagecount mapcount MpkMapPackage CIMMapPackage files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends MpkData MpkExchangeData MpkMapPackageData MpkGeospatialData ArcGISMapPackage ArcGISMapPackageFile EsriMapPackageFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label MpkLayerCount LayerCount MpkFeatureLayerCount FeatureLayerCount MpkRasterLayerCount RasterLayerCount MpkGroupLayerCount GroupLayerCount MpkServiceLayerCount ServiceLayerCount MpkSymbolCount SymbolCount MpkRendererCount RendererCount MpkLabelCount LabelCount MpkClassCount ClassCount MpkFieldCount FieldCount MpkAnnotationCount AnnotationCount MpkDefinitionQueryCount DefinitionQueryCount MpkDataSourceCount DataSourceCount MpkWorkspaceCount WorkspaceCount MpkConnectionCount ConnectionCount MpkLegendCount LegendCount MpkScaleRangeCount ScaleRangeCount AverageSymbolsPerMpk AverageLayersPerMpk AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness mpklayercount layercount mpkfeaturelayercount featurelayercount mpkrasterlayercount rasterlayercount mpkgrouplayercount grouplayercount mpkservicelayercount servicelayercount mpksymbolcount symbolcount mpkrenderercount renderercount mpklabelcount labelcount mpkclasscount classcount mpkfieldcount fieldcount mpkannotationcount annotationcount mpkdefinitionquerycount definitionquerycount mpkdatasourcecount datasourcecount mpkworkspacecount workspacecount mpkconnectioncount connectioncount mpklegendcount legendcount mpkscalerangecount scalerangecount averagesymbolspermpk averagelayerspermpk averageclassesperrenderer averagelabelsperlayer MpkSoftware MpkDataset MpkEditor MpkTool MpkPlanner MpkCalculator MpkChecker MpkLibraryManager MpkLibrary MpkConsole MpkRack MpkContainer ArcGISMpkSoftware ArcGISSoftware ArcGISMapPackageFileSoftware MpkFeatureLayer MpkRasterLayer MpkGroupLayer MpkServiceLayer MpkSymbol MpkRenderer MpkLabel MpkAnnotation MpkDefinitionQuery MpkDataSource MpkWorkspace MpkConnection MpkLegend MpkScaleRange MpkLayer MpkStyle MpkCanvas MpkProject mpksoftware mpkdataset mpkeditor mpktool mpkplanner mpkcalculator mpkchecker mpklibrarymanager mpklibrary mpkconsole mpkrack mpkcontainer arcgismpksoftware arcgissoftware arcgismappackagefilesoftware mpkfeaturelayer mpkrasterlayer mpkgrouplayer mpkservicelayer mpksymbol mpkrenderer mpklabel mpkannotation mpkdefinitionquery mpkdatasource mpkworkspace mpkconnection mpklegend mpkscalerange mpklayer mpkstyle mpkcanvas mpkproject arcgismappackagefile arcgismappackage esrimappackagefile pro Pro PRO json JSON Json cim CIM Cim mappackagedocument mappackagedocuments mapdefinition mappackagedefinitions cimmappackagedocument cimfeaturelayer cimrasterlayer cimgrouplayer cimannotationlayer cimlabelclass cimsimplerenderer cimuniquevaluerenderer cimclassbreaksrenderer cimdataconnection cimfeaturetable cimlayer dataconnection dataconnections featuretable featuretables labelclass labelclasses CIMMapPackage CIMFeatureLayer CIMRasterLayer CIMGroupLayer CIMAnnotationLayer CIMLabelClass CIMSimpleRenderer CIMUniqueValueRenderer CIMClassBreaksRenderer CIMDataConnection CIMFeatureTable CIMLayer MapPackageDocument MapPackageDefinitions LabelClasses DataConnection FeatureTable ArcGISPro arcgispro tpk TPK Tpk tile tiles Tile Tiles tilecache tilecaches TileCache TileCaches tilingscheme tilingschemes TilingScheme TilingSchemes levelofdetail levelsofdetail LevelOfDetail LevelsOfDetail bundle bundles Bundle Bundles cache caches Cache Caches lod LOD Lod compact Compact COMPACT TpkTileCount TileCount TpkBundleCount BundleCount TpkLevelCount LevelCount TpkCacheCount CacheCount TpkTileCacheCount TileCacheCount TpkTilingSchemeCount TilingSchemeCount TpkLevelOfDetailCount LevelOfDetailCount AverageTilesPerTpk tpktilecount tilecount tpkbundlecount bundlecount tpklevelcount levelcount tpkcachecount cachecount tpktilecachecount tilecachecount tpktilingschemecount tilingschemecount tpklevelofdetailcount levelofdetailcount TpkTileCache TpkTilingScheme TpkLevelOfDetail TpkTile TpkBundle TpkCache tpktilecache tpktilingscheme tpklevelofdetail tpktile tpkbundle tpkcache tilepackage tilepackages TilePackage TilePackages page pages mapframe mapframes scalebar northarrow tpktilepackage cimtilepackage arcgis ArcGIS Arcgis esri Esri ESRI layer layers file map maps Map Maps TpkTilePackageCount MapCount tpktilepackagecount mapcount TpkTilePackage CIMTilePackage files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends TpkData TpkExchangeData TpkTilePackageData TpkGeospatialData ArcGISTilePackage ArcGISTilePackageFile EsriTilePackageFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label TpkLayerCount LayerCount TpkFeatureLayerCount FeatureLayerCount TpkRasterLayerCount RasterLayerCount TpkGroupLayerCount GroupLayerCount TpkServiceLayerCount ServiceLayerCount TpkSymbolCount SymbolCount TpkRendererCount RendererCount TpkLabelCount LabelCount TpkClassCount ClassCount TpkFieldCount FieldCount TpkAnnotationCount AnnotationCount TpkDefinitionQueryCount DefinitionQueryCount TpkDataSourceCount DataSourceCount TpkWorkspaceCount WorkspaceCount TpkConnectionCount ConnectionCount TpkLegendCount LegendCount TpkScaleRangeCount ScaleRangeCount AverageSymbolsPerTpk AverageLayersPerTpk AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness tpklayercount layercount tpkfeaturelayercount featurelayercount tpkrasterlayercount rasterlayercount tpkgrouplayercount grouplayercount tpkservicelayercount servicelayercount tpksymbolcount symbolcount tpkrenderercount renderercount tpklabelcount labelcount tpkclasscount classcount tpkfieldcount fieldcount tpkannotationcount annotationcount tpkdefinitionquerycount definitionquerycount tpkdatasourcecount datasourcecount tpkworkspacecount workspacecount tpkconnectioncount connectioncount tpklegendcount legendcount tpkscalerangecount scalerangecount averagesymbolspertpk averagelayerspertpk averageclassesperrenderer averagelabelsperlayer TpkSoftware TpkDataset TpkEditor TpkTool TpkPlanner TpkCalculator TpkChecker TpkLibraryManager TpkLibrary TpkConsole TpkRack TpkContainer ArcGISTpkSoftware ArcGISSoftware ArcGISTilePackageFileSoftware TpkFeatureLayer TpkRasterLayer TpkGroupLayer TpkServiceLayer TpkSymbol TpkRenderer TpkLabel TpkAnnotation TpkDefinitionQuery TpkDataSource TpkWorkspace TpkConnection TpkLegend TpkScaleRange TpkLayer TpkStyle TpkCanvas TpkProject tpksoftware tpkdataset tpkeditor tpktool tpkplanner tpkcalculator tpkchecker tpklibrarymanager tpklibrary tpkconsole tpkrack tpkcontainer arcgistpksoftware arcgissoftware arcgistilepackagefilesoftware tpkfeaturelayer tpkrasterlayer tpkgrouplayer tpkservicelayer tpksymbol tpkrenderer tpklabel tpkannotation tpkdefinitionquery tpkdatasource tpkworkspace tpkconnection tpklegend tpkscalerange tpklayer tpkstyle tpkcanvas tpkproject arcgistilepackagefile arcgistilepackage esritilepackagefile pro Pro PRO json JSON Json cim CIM Cim tilepackagedocument tilepackagedocuments mapdefinition tilepackagedefinitions cimtilepackagedocument cimfeaturelayer cimrasterlayer cimgrouplayer cimannotationlayer cimlabelclass cimsimplerenderer cimuniquevaluerenderer cimclassbreaksrenderer cimdataconnection cimfeaturetable cimlayer dataconnection dataconnections featuretable featuretables labelclass labelclasses CIMTilePackage CIMFeatureLayer CIMRasterLayer CIMGroupLayer CIMAnnotationLayer CIMLabelClass CIMSimpleRenderer CIMUniqueValueRenderer CIMClassBreaksRenderer CIMDataConnection CIMFeatureTable CIMLayer TilePackageDocument TilePackageDefinitions LabelClasses DataConnection FeatureTable ArcGISPro arcgispro mmpk MMPK Mmpk locator locators Locator Locators networkdataset networkdatasets NetworkDataset NetworkDatasets basemap basemaps Basemap Basemaps relationshipclass relationshipclasses RelationshipClass RelationshipClasses MmpkLocatorCount LocatorCount MmpkNetworkDatasetCount NetworkDatasetCount MmpkBasemapCount BasemapCount MmpkTableCount TableCount MmpkRelationshipClassCount RelationshipClassCount AverageLocatorsPerMmpk mmpklocatorcount locatorcount mmpknetworkdatasetcount networkdatasetcount mmpkbasemapcount basemapcount mmpktablecount tablecount mmpkrelationshipclasscount relationshipclasscount MmpkLocator MmpkNetworkDataset MmpkBasemap MmpkTable MmpkRelationshipClass mmpklocator mmpknetworkdataset mmpkbasemap mmpktable mmpkrelationshipclass mobilemappackage mobilemappackages MobileMapPackage MobileMapPackages page pages mapframe mapframes scalebar northarrow mmpkmobilemappackage cimmobilemappackage arcgis ArcGIS Arcgis esri Esri ESRI layer layers file map maps Map Maps MmpkMobileMapPackageCount MapCount mmpkmobilemappackagecount mapcount MmpkMobileMapPackage CIMMobileMapPackage cimmobilemappackage mmpkmobilemappackage files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends MmpkData MmpkExchangeData MmpkMobileMapPackageData MmpkGeospatialData ArcGISMobileMapPackage ArcGISMobileMapPackageFile EsriMobileMapPackageFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label MmpkLayerCount LayerCount MmpkFeatureLayerCount FeatureLayerCount MmpkRasterLayerCount RasterLayerCount MmpkGroupLayerCount GroupLayerCount MmpkServiceLayerCount ServiceLayerCount MmpkSymbolCount SymbolCount MmpkRendererCount RendererCount MmpkLabelCount LabelCount MmpkClassCount ClassCount MmpkFieldCount FieldCount MmpkAnnotationCount AnnotationCount MmpkDefinitionQueryCount DefinitionQueryCount MmpkDataSourceCount DataSourceCount MmpkWorkspaceCount WorkspaceCount MmpkConnectionCount ConnectionCount MmpkLegendCount LegendCount MmpkScaleRangeCount ScaleRangeCount AverageSymbolsPerMmpk AverageLayersPerMmpk AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness mmpklayercount layercount mmpkfeaturelayercount featurelayercount mmpkrasterlayercount rasterlayercount mmpkgrouplayercount grouplayercount mmpkservicelayercount servicelayercount mmpksymbolcount symbolcount mmpkrenderercount renderercount mmpklabelcount labelcount mmpkclasscount classcount mmpkfieldcount fieldcount mmpkannotationcount annotationcount mmpkdefinitionquerycount definitionquerycount mmpkdatasourcecount datasourcecount mmpkworkspacecount workspacecount mmpkconnectioncount connectioncount mmpklegendcount legendcount mmpkscalerangecount scalerangecount averagesymbolspermmpk averagelayerspermmpk averageclassesperrenderer averagelabelsperlayer MmpkSoftware MmpkDataset MmpkEditor MmpkTool MmpkPlanner MmpkCalculator MmpkChecker MmpkLibraryManager MmpkLibrary MmpkConsole MmpkRack MmpkContainer ArcGISMmpkSoftware ArcGISSoftware ArcGISMobileMapPackageFileSoftware MmpkFeatureLayer MmpkRasterLayer MmpkGroupLayer MmpkServiceLayer MmpkSymbol MmpkRenderer MmpkLabel MmpkAnnotation MmpkDefinitionQuery MmpkDataSource MmpkWorkspace MmpkConnection MmpkLegend MmpkScaleRange MmpkLayer MmpkStyle MmpkCanvas MmpkProject mmpksoftware mmpkdataset mmpkeditor mmpktool mmpkplanner mmpkcalculator mmpkchecker mmpklibrarymanager mmpklibrary mmpkconsole mmpkrack mmpkcontainer arcgismmpksoftware arcgissoftware arcgismobilemappackagefilesoftware mmpkfeaturelayer mmpkrasterlayer mmpkgrouplayer mmpkservicelayer mmpksymbol mmpkrenderer mmpklabel mmpkannotation mmpkdefinitionquery mmpkdatasource mmpkworkspace mmpkconnection mmpklegend mmpkscalerange mmpklayer mmpkstyle mmpkcanvas mmpkproject arcgismobilemappackagefile arcgismobilemappackage esrimobilemappackagefile pro Pro PRO json JSON Json cim CIM Cim mobilemobilemappackagedocument mobilemobilemappackagedocuments mapdefinition mobilemobilemappackagedefinitions cimmobilemobilemappackagedocument cimfeaturelayer cimrasterlayer cimgrouplayer cimannotationlayer cimlabelclass cimsimplerenderer cimuniquevaluerenderer cimclassbreaksrenderer cimdataconnection cimfeaturetable cimlayer dataconnection dataconnections featuretable featuretables labelclass labelclasses CIMMobileMapPackage CIMFeatureLayer CIMRasterLayer CIMGroupLayer CIMAnnotationLayer CIMLabelClass CIMSimpleRenderer CIMUniqueValueRenderer CIMClassBreaksRenderer CIMDataConnection CIMFeatureTable CIMLayer MobileMapPackageDocument MobileMapPackageDefinitions LabelClasses DataConnection FeatureTable ArcGISPro arcgispro lyrx LYRX Lyrx arcgis ArcGIS Arcgis esri Esri ESRI layer layers file files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends LyrxData LyrxExchangeData LyrxLayerData LyrxGeospatialData ArcGISLayer ArcGISProLayerFile EsriProLayerFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label LyrxLayerCount LayerCount LyrxFeatureLayerCount FeatureLayerCount LyrxRasterLayerCount RasterLayerCount LyrxGroupLayerCount GroupLayerCount LyrxServiceLayerCount ServiceLayerCount LyrxSymbolCount SymbolCount LyrxRendererCount RendererCount LyrxLabelCount LabelCount LyrxClassCount ClassCount LyrxFieldCount FieldCount LyrxAnnotationCount AnnotationCount LyrxDefinitionQueryCount DefinitionQueryCount LyrxDataSourceCount DataSourceCount LyrxWorkspaceCount WorkspaceCount LyrxConnectionCount ConnectionCount LyrxLegendCount LegendCount LyrxScaleRangeCount ScaleRangeCount AverageSymbolsPerLyrx AverageLayersPerLyrx AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness lyrxlayercount layercount lyrxfeaturelayercount featurelayercount lyrxrasterlayercount rasterlayercount lyrxgrouplayercount grouplayercount lyrxservicelayercount servicelayercount lyrxsymbolcount symbolcount lyrxrenderercount renderercount lyrxlabelcount labelcount lyrxclasscount classcount lyrxfieldcount fieldcount lyrxannotationcount annotationcount lyrxdefinitionquerycount definitionquerycount lyrxdatasourcecount datasourcecount lyrxworkspacecount workspacecount lyrxconnectioncount connectioncount lyrxlegendcount legendcount lyrxscalerangecount scalerangecount averagesymbolsperlyrx averagelayersperlyrx averageclassesperrenderer averagelabelsperlayer LyrxSoftware LyrxDataset LyrxEditor LyrxTool LyrxPlanner LyrxCalculator LyrxChecker LyrxLibraryManager LyrxLibrary LyrxConsole LyrxRack LyrxContainer ArcGISLyrxSoftware ArcGISSoftware ArcGISProLayerFileSoftware LyrxFeatureLayer LyrxRasterLayer LyrxGroupLayer LyrxServiceLayer LyrxSymbol LyrxRenderer LyrxLabel LyrxAnnotation LyrxDefinitionQuery LyrxDataSource LyrxWorkspace LyrxConnection LyrxLegend LyrxScaleRange LyrxLayer LyrxStyle LyrxCanvas LyrxProject lyrxsoftware lyrxdataset lyrxeditor lyrxtool lyrxplanner lyrxcalculator lyrxchecker lyrxlibrarymanager lyrxlibrary lyrxconsole lyrxrack lyrxcontainer arcgislyrxsoftware arcgissoftware arcgisprolayerfilesoftware lyrxfeaturelayer lyrxrasterlayer lyrxgrouplayer lyrxservicelayer lyrxsymbol lyrxrenderer lyrxlabel lyrxannotation lyrxdefinitionquery lyrxdatasource lyrxworkspace lyrxconnection lyrxlegend lyrxscalerange lyrxlayer lyrxstyle lyrxcanvas lyrxproject arcgisprolayerfile arcgislayer esriprolayerfile pro Pro PRO json JSON Json cim CIM Cim layerdocument layerdocuments styledefinition styledefinitions cimlayerdocument cimfeaturelayer cimrasterlayer cimgrouplayer cimannotationlayer cimlabelclass cimsimplerenderer cimuniquevaluerenderer cimclassbreaksrenderer cimdataconnection cimfeaturetable cimlayer dataconnection dataconnections featuretable featuretables labelclass labelclasses CIMLayerDocument CIMFeatureLayer CIMRasterLayer CIMGroupLayer CIMAnnotationLayer CIMLabelClass CIMSimpleRenderer CIMUniqueValueRenderer CIMClassBreaksRenderer CIMDataConnection CIMFeatureTable CIMLayer LayerDocument StyleDefinitions LabelClasses DataConnection FeatureTable ArcGISPro arcgispro lyr LYR Lyr arcgis ArcGIS Arcgis esri Esri ESRI layer layers file files symbology renderer renderers labeling label labels annotation annotations definitionquery definitionqueries datasource datasources workspace workspaces connection connections featurelayer featurelayers rasterlayer rasterlayers grouplayer grouplayers servicelayer servicelayers symbol symbols class classes field fields minscale maxscale transparency brightness contrast legend legends LyrData LyrExchangeData LyrLayerData LyrGeospatialData ArcGISLayer ArcGISLayerFile EsriLayerFile FeatureLayer RasterLayer GroupLayer ServiceLayer Renderer Annotation Symbology Labeling DefinitionQuery DataSource Workspace Connection Legend Label LyrLayerCount LayerCount LyrFeatureLayerCount FeatureLayerCount LyrRasterLayerCount RasterLayerCount LyrGroupLayerCount GroupLayerCount LyrServiceLayerCount ServiceLayerCount LyrSymbolCount SymbolCount LyrRendererCount RendererCount LyrLabelCount LabelCount LyrClassCount ClassCount LyrFieldCount FieldCount LyrAnnotationCount AnnotationCount LyrDefinitionQueryCount DefinitionQueryCount LyrDataSourceCount DataSourceCount LyrWorkspaceCount WorkspaceCount LyrConnectionCount ConnectionCount LyrLegendCount LegendCount LyrScaleRangeCount ScaleRangeCount AverageSymbolsPerLyr AverageLayersPerLyr AverageClassesPerRenderer AverageLabelsPerLayer MinScale MaxScale Transparency Brightness lyrlayercount layercount lyrfeaturelayercount featurelayercount lyrrasterlayercount rasterlayercount lyrgrouplayercount grouplayercount lyrservicelayercount servicelayercount lyrsymbolcount symbolcount lyrrenderercount renderercount lyrlabelcount labelcount lyrclasscount classcount lyrfieldcount fieldcount lyrannotationcount annotationcount lyrdefinitionquerycount definitionquerycount lyrdatasourcecount datasourcecount lyrworkspacecount workspacecount lyrconnectioncount connectioncount lyrlegendcount legendcount lyrscalerangecount scalerangecount averagesymbolsperlyr averagelayersperlyr averageclassesperrenderer averagelabelsperlayer LyrSoftware LyrDataset LyrEditor LyrTool LyrPlanner LyrCalculator LyrChecker LyrLibraryManager LyrLibrary LyrConsole LyrRack LyrContainer ArcGISLyrSoftware ArcGISSoftware ArcGISLayerFileSoftware LyrFeatureLayer LyrRasterLayer LyrGroupLayer LyrServiceLayer LyrSymbol LyrRenderer LyrLabel LyrAnnotation LyrDefinitionQuery LyrDataSource LyrWorkspace LyrConnection LyrLegend LyrScaleRange LyrLayer LyrStyle LyrCanvas LyrProject lyrsoftware lyrdataset lyreditor lyrtool lyrplanner lyrcalculator lyrchecker lyrlibrarymanager lyrlibrary lyrconsole lyrrack lyrcontainer arcgislyrsoftware arcgissoftware arcgislayerfilesoftware lyrfeaturelayer lyrrasterlayer lyrgrouplayer lyrservicelayer lyrsymbol lyrrenderer lyrlabel lyrannotation lyrdefinitionquery lyrdatasource lyrworkspace lyrconnection lyrlegend lyrscalerange lyrlayer mj2 MJ2 Mj2 sml SML Sml mj2s MJ2S Mj2s mpap mpaa erdasimaginesml ErdasImagineSml ERDASIMAGINESml SmlSequence smlsequence Mj2Software AntSoftware AntDataset smldataset erdasimaginesml ErdasimagineSml rrd RRD Rrd RrdSoftware RrdDataset rrddataset erdasimaginerrd ErdasimagineRrd erdasimaginesml ErdasImagineSml ERDASIMAGINESml SmlSequence smlsequence erdas ERDAS Erdas imagine IMAGINE Imagine spill Spill SPILL sml SML Sml hfa HFA Hfa ige IGE Ige rrd RRD Rrd HfaSoftware HfaDataset IgeSoftware IgeDataset sml SML Sml HierarchyAssociated hierarchyassociated custom_gain custom_gain custom_gain custom_gain icon main" },',
      '  "TfwxData": { "TfwxFeatureCount": 2, "FeatureCount": 3, "PrimitiveBlockCount": 12 },',
      '  "elements": [["TfwxTiffTfwxFileData", "TfwxGeospatialData"]],',
      "}",
    ].join("\n"));
    expect(f.refs.map((r) => r.name)).toEqual([
      "tiff", "custom_gain",
    ]);
    const named = parseFileSymbols("geo/lighting.tfwx", [
      "{",
      '  "type": "TfwxDataset",',
      '  "Header": { "Manufacturer": "lighting", "Description": "lighting other_gain" },',
      '  "TfwxData": { "TfwxFeatureCount": 2, "FeatureCount": 3, "PrimitiveBlockCount": 12 },',
      '  "elements": [["TfwxTiffTfwxFileData", "TfwxGeospatialData"]]',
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
      ["shortdata", '{"type": "TfwxDataset", "format": "TFWX TIFF world file file", "Manufacturer": "SoloLighting single_class", "Mj2FeatureCount": 2}\n'],
      ["nodef", '{"type": "TfwxDataset", "format": "TFWX TIFF world file file", "Description": "partner.o5c", "TfwxData": {"TfwxFeatureCount": 2, "FeatureCount": 3, "MpkLayerCount": 12}, "elements": [["TfwxTiffTfwxFileData", "TfwxGeospatialData"]]}'],
      ["worldfile", "20.17541308822119\n0.00000000000000\n0.00000000000000\n-20.17541308822119\n424178.11472601280548\n4313415.90726399607956\n"],
      ["empty", ""],
      ["nulcase", SINGLE.replace("SoloLighting", "SoloLighting\u0000")],
    ] as const) {
      const f = parseFileSymbols(`geo/${name}.tfwx`, source);
      expect(f.defs.map((d) => d.name)).toEqual([name]);
      expect(f.refs).toEqual([]);
      expect(f.imports).toEqual([]);
    }
    const head = parseFileSymbols("geo/head.tfwx", SINGLE);
    expect(head.defs.map((d) => d.name)).toEqual([
      "head", "SoloLighting",
    ]);
    expect(head.refs.map((r) => r.name)).toEqual([
      "single_class",
    ]);
    const alta = parseFileSymbols("geo/alta.tfwx",
      SINGLE.replaceAll("TfwxDataset", "ReportContainer"));
    expect(alta.defs.map((d) => d.name)).toEqual([
      "alta", "SoloLighting",
    ]);
    const altb = parseFileSymbols("geo/altb.tfwx",
      SINGLE.replaceAll("TfwxDataset", "ReportContainer")
        .replaceAll("TfwxData", "ReportData"));
    expect(altb.defs.map((d) => d.name)).toEqual([
      "altb", "SoloLighting",
    ]);
    const altc = parseFileSymbols("geo/altc.tfwx",
      SINGLE.replaceAll("TfwxDataset", "ReportContainer")
        .replaceAll("TfwxData", "ReportData")
        .replaceAll('"TfwxTiffTfwxFileData"', '"segments"')
        .replaceAll('"TfwxGeospatialData"', '"segments"'));
    expect(altc.defs.map((d) => d.name)).toEqual(["altc"]);
    expect(altc.refs).toEqual([]);
    expect(altc.imports).toEqual([]);
    const altd = parseFileSymbols("geo/alta.tfwx",
      SINGLE.replaceAll("TfwxDataset", "ReportContainer")
        .replaceAll("TfwxData", "ReportData")
        .replaceAll('"TfwxTiffTfwxFileData"', '"segments"')
        .replaceAll('"TfwxGeospatialData"', '"segments"')
        .replace("SoloLighting", "SoloLighting altaTfwx TfwxX atfwxa alta.tfwx tif TIFF tiff Tiff"));
    expect(altd.defs.map((d) => d.name)).toEqual(["alta"]);
    expect(altd.refs).toEqual([]);
    expect(altd.imports).toEqual([]);
  });

  test("损坏/截断/CRLF/BOM 容忍，数字基名、大写与连字符", () => {
    const bom = parseFileSymbols("geo/bom_case.tfwx",
      "\uFEFF" + MAIN.replaceAll("\n", "\r\n"));
    expect(bom.defs.map((d) => d.name)).toContain("bom_case");
    expect(bom.refs.map((r) => r.name)).toContain("lighting_curve");
    expect(bom.imports.map((i) => i.specifier))
      .toContain("partner.sml");
    const truncated = parseFileSymbols("geo/trunc.tfwx",
      SINGLE + '"TfwxLayerCount": 2');
    expect(truncated.defs.map((d) => d.name)).toEqual([
      "trunc", "SoloLighting",
    ]);
    expect(truncated.refs.map((r) => r.name)).toEqual([
      "single_class",
    ]);
    const numeric = parseFileSymbols("geo/123.tfwx", SINGLE);
    expect(numeric.defs.map((d) => d.name)).toEqual([
      "SoloLighting",
    ]);
    expect(numeric.refs.map((r) => [r.name, r.enclosing]))
      .toEqual([["single_class", null]]);
    const upper = parseFileSymbols("geo/UPPER.TFWX", SINGLE);
    expect(upper.defs[0]!.name).toBe("UPPER");
    const hyphen = parseFileSymbols("geo/my-template.tfwx", SINGLE);
    expect(hyphen.defs[0]!.name).toBe("my-template");
    const layered = parseFileSymbols(
      "geo/city.mapx.tfwx", SINGLE);
    expect(layered.defs[0]!.name).toBe("city.mapx");
    const tfwxBase = parseFileSymbols(
      "geo/scene.tfwx", SINGLE);
    expect(tfwxBase.defs[0]!.name).toBe("scene");
    const xml = parseFileSymbols("geo/elemform.tfwx", [
      '<TiffTiffTfwxFile version="3.2">',
      '  <Name>XmlTiffTfwxFile xml_case</Name>',
      '<TfwxSoftware>XmlPro pro_case</TfwxSoftware>',
      '<J2wSoftware>J2wXmlPro j2wxml_case</J2wSoftware>',
      '<JgwSoftware>JgwXmlPro jgwxml_case</JgwSoftware>',
      '<JpgwSoftware>JpgwXmlPro jpgwxml_case</JpgwSoftware>',
      '<WldSoftware>WldXmlPro wldxml_case</WldSoftware>',
      '<SdwSoftware>SdwXmlPro sdwxml_case</SdwSoftware>',
      '<BpwSoftware>BpwXmlPro bpwxml_case</BpwSoftware>',
      '<GfwSoftware>GfwXmlPro gfwxml_case</GfwSoftware>',
      '<PgwSoftware>PgwXmlPro pgwxml_case</PgwSoftware>',
      '  <TfwSoftware>TfwXmlPro tfwxml_case</TfwSoftware>',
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
      '  <IgwSoftware>IgwXmlPro igwxml_case</IgwSoftware>',
      '  <TfwxTiffTfwxFileDefinition>CityTiffTfwxFileDefinition tifftfwxfiledefinition_case</TfwxTiffTfwxFileDefinition>',
      '  <TiffTfwxFileProperties>CityScheme scheme_case</TiffTfwxFileProperties>',
      '  <WorldFile>CityWorldFile worldfile_case</WorldFile>',
      '  <Title>TiffTfwxFileTitleText xml_title</Title>',
      '  <datasource>partner.shp</datasource>',
      '  <Metadata>partner.hfa</Metadata>',
      '  <GeoTransform>440720, 60, 0, 3751320, 0, -60</GeoTransform>',
      '  <Symbology>UniqueValueRenderer symbology_case</Symbology>',
      '  <DefinitionQuery>RoadQuery query_case</DefinitionQuery>',
      '  <LabelClasses>RoadLabels labels_case</LabelClasses>',
      '  <TfwxFeatureCount>2</TfwxFeatureCount>',
      '  <FeatureCount>3</FeatureCount>',
      '  <TfwxLayerCount>12</TfwxLayerCount>',
      '  <TfwxTiffTfwxFileCount>4</TfwxTiffTfwxFileCount>',
      '  <TfwxDatasetCount>9</TfwxDatasetCount>',
      '</TiffTiffTfwxFile>',
    ].join("\n"));
    expect(xml.defs.map((d) => d.name)).toEqual([
      "elemform", "XmlPro", "J2wXmlPro", "JgwXmlPro", "JpgwXmlPro", "WldXmlPro", "SdwXmlPro", "BpwXmlPro", "GfwXmlPro", "PgwXmlPro", "TfwXmlPro", "GisXmlPro", "DigXmlPro", "AntXmlPro", "SmlXmlPro", "GccXmlPro", "FftXmlPro", "CffXmlPro", "AoiXmlPro", "HfaXmlPro", "IgeXmlPro", "RrdXmlPro", "IgwXmlPro", "CityTiffTfwxFileDefinition", "CityScheme", "CityWorldFile",
      "RoadLabels",
    ]);
    expect(xml.refs.map((r) => r.name)).toEqual([
      "XmlTiffTfwxFile", "xml_case", "pro_case", "j2wxml_case", "jgwxml_case", "jpgwxml_case", "wldxml_case", "sdwxml_case", "bpwxml_case", "gfwxml_case", "pgwxml_case", "tfwxml_case", "gisxml_case", "digxml_case", "antxml_case", "smlxml_case", "gccxml_case", "fftxml_case", "cffxml_case", "aoixml_case", "hfaxml_case", "igexml_case", "rrdxml_case", "igwxml_case", "tifftfwxfiledefinition_case",
      "scheme_case", "worldfile_case", "TiffTfwxFileTitleText",
      "xml_title", "partner", "UniqueValueRenderer",
      "symbology_case", "RoadQuery", "query_case", "labels_case",
    ]);
    expect(xml.imports.map((i) => i.specifier)).toEqual([
      "partner.shp", "partner.hfa",
    ]);
    const nested = parseFileSymbols("geo/nested.tfwx", [
      '<TiffTiffTfwxFile version="3.2">',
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
      '  <TfwxSoftware>XmlPro pro_case</TfwxSoftware>',
      '</TiffTiffTfwxFile>',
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
    graph.upsertFile("geo/city.tfwx", MAIN);
    graph.upsertFile("geo/single.tfwx", SINGLE);
    expect(graph.definitionsOf("city")
      .map((d) => d.file))
      .toEqual(["geo/city.tfwx"]);
    expect(graph.referencesOf("lighting_curve")
      .map((r) => r.file))
      .toEqual(["geo/city.tfwx"]);
    expect(graph.referencesOf("single_class")
      .map((r) => r.file)).toEqual(["geo/single.tfwx"]);
    const restored = CodeGraph.fromState(graph.toState());
    expect(restored.definitionsOf("single")).toHaveLength(1);
    expect(restored.referencesOf("partner"))
      .toHaveLength(1);
  });

  test("散文短词/非 ASCII 不误报", () => {
    const f = parseFileSymbols("geo/flow.tfwx", [
      "{",
      '  "type": "TfwxDataset",',
      '  "Header": { "Manufacturer": "FlowPro hp caf\u00e9_value real_value", "Description": "hello world lighting notes" },',
      '  "TfwxData": { "TfwxFeatureCount": 2, "FeatureCount": 3, "PrimitiveBlockCount": 12 },',
      '  "elements": [["TfwxTiffTfwxFileData", "TfwxGeospatialData"]]',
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

  test("特殊形：重复 specifier 只首条、通用主干 names 为空、目录路径、.tfwx/.jpegw/.j2w/.jgw/.jpgw/.wld/.sdw/.bpw/.gfw/.pgw/.tfw/.igw/.rnb/.sta/.trl/.lan/.gis/.dig/.ant/.sml/.gcc/.fft/.cff/.aoi/.hfa/.ige/.j2c/.mjp2/.mj2/.jpgm/.jpm/.rrd/.jpc/.j2k/.jp2/.ecw/.ers/.vrt/.ovr/.qix/.atx/.aih/.ain/.sbn/.avl/.3dt/.sxt/.gxt/.mxt/.asa/.ama/.aga/.pmf/.ecd/.msd/.sddraft/.odc/.dbconn/.sde/.3dd/.sxd/.stylx/.pyt/.atbx/.loz/.loc/.gcpk/.gpk/.lpk/.mpk/.tpk/.mmpk/.mspk/.spk/.slpk/.vtpk/.tpkx/.lyrx/.sld 引用与TIFF world file 文件定义/TIFF world file 文件属性/数据集/TIFF world file 文件概念元素", () => {
    const f = parseFileSymbols("geo/special.tfwx", [
      "{",
      '  "type": "TfwxDataset",',
      '  "Header": { "Manufacturer": "SpecialModel", "Description": "data/pack.sml data/pack.sml partner.tfwx partner.jpegw partner.j2w partner.jgw partner.jpgw partner.wld partner.sdw partner.bpw partner.gfw partner.pgw partner.tfw partner.igw partner.rnb partner.sta partner.trl partner.lan partner.gis partner.dig partner.ant partner.sml partner.gcc partner.fft partner.cff partner.aoi partner.hfa partner.ige partner.jpx partner.j2c partner.mjp2 partner.mj2 partner.jpgm partner.jpm partner.rrd partner.jpc partner.j2k partner.jp2 partner.ecw partner.ers partner.vrt partner.ovr partner.qix partner.atx partner.aih partner.ain partner.sbn partner.avl partner.3dt partner.sxt partner.gxt partner.mxt partner.asa partner.ama partner.aga partner.pmf partner.ecd partner.msd partner.sddraft partner.odc partner.dbconn partner.sde partner.3dd partner.sxd partner.stylx partner.pyt partner.atbx partner.loz partner.loc partner.gcpk partner.gpk partner.lpk partner.mpk partner.tpk partner.mmpk partner.mspk partner.spk partner.slpk partner.vtpk partner.tpkx partner.mapx partner.lyrx partner.sld data.dat" },',
      '  "TfwxData": { "TfwxFeatureCount": 2, "FeatureCount": 3, "PrimitiveBlockCount": 12 },',
      '  "elements": [["TfwxTiffTfwxFileData", "TfwxGeospatialData"]]',
      "}",
    ].join("\n"));
    expect(f.imports.map((i) => [
      i.specifier, i.names.map((n) => n.imported),
    ])).toEqual([
      ["data/pack.sml", ["pack"]],
      ["partner.tfwx", ["partner"]],
      ["partner.jpegw", ["partner"]],
      ["partner.j2w", ["partner"]],
      ["partner.jgw", ["partner"]],
      ["partner.jpgw", ["partner"]],
      ["partner.wld", ["partner"]],
      ["partner.sdw", ["partner"]],
      ["partner.bpw", ["partner"]],
      ["partner.gfw", ["partner"]],
      ["partner.pgw", ["partner"]],
      ["partner.tfw", ["partner"]],
      ["partner.igw", ["partner"]],
      ["partner.rnb", ["partner"]],
      ["partner.sta", ["partner"]],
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
    const concept = parseFileSymbols("geo/concept.tfwx", [
      "{",
      '  "type": "TfwxDataset",',
      '  "Header": { "Manufacturer": "ConceptPro concept_case" },',
      '  "TfwxTiffTfwxFileDefinition": "CityTiffTfwxFileDefinition tifftfwxfiledefinition_case",',
      '  "TiffTfwxFileProperties": "CityScheme scheme_case",',
      '  "TfwxDataset": "CityDataset dataset_case",',
      '  "JpgwDataset": "CityJpgwDataset jpgwdataset_case",',
      '  "WorldFile": "CityWorldFile worldfile_case",',
      '  "TfwxSoftware": "CityTfwxPro tfwxpro_case",',
      '  "J2wSoftware": "CityJ2wPro j2wpro_case",',
      '  "JgwSoftware": "CityJgwPro jgwpro_case",',
      '  "JpgwSoftware": "CityJpgwPro jpgwpro_case",',
    '  "WldDataset": "CityWldDataset wlddataset_case",',
    '  "WldSoftware": "CityWldPro wldpro_case",',
      '  "SdwDataset": "CitySdwDataset sdwdataset_case",',
      '  "SdwSoftware": "CitySdwPro sdwpro_case",',
      '  "BpwDataset": "CityBpwDataset bpwdataset_case",',
      '  "BpwSoftware": "CityBpwPro bpwpro_case",',
      '  "GfwDataset": "CityGfwDataset gfwdataset_case",',
      '  "GfwSoftware": "CityGfwPro gfwpro_case",',
      '  "PgwDataset": "CityPgwDataset pgwdataset_case",',
      '  "PgwSoftware": "CityPgwPro pgwpro_case",',
      '  "TfwDataset": "CityTfwDataset tfwdataset_case",',
      '  "TfwSoftware": "CityTfwPro tfwpro_case",',
      '  "StaDataset": "CityStaDataset stadataset_case",',
      '  "StaSoftware": "CityStaPro stapro_case",',
      '  "TrlDataset": "CityTrlDataset trldataset_case",',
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
      '  "JpegDataset": "CityJpegDataset jpegdataset_case",',
    '  "GenericDataset": "CityGenericDataset genericdataset_case",',
      '  "SidDataset": "CitySidDataset siddataset_case",',
      '  "BmpDataset": "CityBmpDataset bmpdataset_case",',
      '  "GifDataset": "CityGifDataset gifdataset_case",',
      '  "PngDataset": "CityPngDataset pngdataset_case",',
      '  "TiffDataset": "CityTiffDataset tiffdataset_case",',
      '  "LanErdasImagineLanFile": "CityTiffTfwxFile tifftfwxfile_case",',
      '  "RrdSoftware": "CityRrdPro rrdpro_case",',
      '  "HfaSoftware": "CityHfaPro hfapro_case",',
      '  "IgeSoftware": "CityIgePro igepro_case",',
      '  "HfaDataset": "CityHfaDataset hfadataset_case",',
      '  "IgeDataset": "CityIgeDataset igedataset_case",',
      '  "JpmSoftware": "CityJpmPro jpmpro_case",',
      '  "JpmDataset": "CityJpmDataset jpmdataset_case",',
      '  "IgwDataset": "CityIgwDataset igwdataset_case",',
      '  "IgwSoftware": "CityIgwPro igwpro_case",',
      '  "ErdasImagineDataset": "CityErdasimagineDataset erdasimaginedataset_case",',
      '  "TfwxData": { "TfwxFeatureCount": 2, "TfwxTiffTfwxFileCount": 4, "TfwxDatasetCount": 9 },',
      '  "elements": [["TfwxTiffTfwxFileData", "TfwxGeospatialData"]]',
      "}",
    ].join("\n"));
    expect(concept.defs.map((d) => [d.name, d.kind])).toEqual([
      ["concept", "function"],
      ["ConceptPro", "class"],
      ["CityTiffTfwxFileDefinition", "class"],
      ["CityScheme", "class"],
      ["CityDataset", "class"],
      ["CityJpgwDataset", "class"],
      ["CityWorldFile", "class"],
      ["CityTfwxPro", "class"],
      ["CityJ2wPro", "class"],
      ["CityJgwPro", "class"],
      ["CityJpgwPro", "class"],
      ["CityWldDataset", "class"],
      ["CityWldPro", "class"],
      ["CitySdwDataset", "class"],
      ["CitySdwPro", "class"],
      ["CityBpwDataset", "class"],
      ["CityBpwPro", "class"],
      ["CityGfwDataset", "class"],
      ["CityGfwPro", "class"],
      ["CityPgwDataset", "class"],
      ["CityPgwPro", "class"],
      ["CityTfwDataset", "class"],
      ["CityTfwPro", "class"],
      ["CityStaDataset", "class"],
      ["CityStaPro", "class"],
      ["CityTrlDataset", "class"],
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
      ["CityJpegDataset", "class"],
      ["CityGenericDataset", "class"],
      ["CitySidDataset", "class"],
      ["CityBmpDataset", "class"],
      ["CityGifDataset", "class"],
      ["CityPngDataset", "class"],
      ["CityTiffDataset", "class"],
      ["CityTiffTfwxFile", "class"],
      ["CityRrdPro", "class"],
      ["CityHfaPro", "class"],
      ["CityIgePro", "class"],
      ["CityHfaDataset", "class"],
      ["CityIgeDataset", "class"],
      ["CityJpmPro", "class"],
      ["CityJpmDataset", "class"],
      ["CityIgwDataset", "class"],
      ["CityIgwPro", "class"],
      ["CityErdasimagineDataset", "class"],
    ]);
    expect(concept.refs.map((r) => r.name)).toEqual([
      "concept_case", "tifftfwxfiledefinition_case", "scheme_case",
      "dataset_case", "jpgwdataset_case", "worldfile_case", "tfwxpro_case", "j2wpro_case", "jgwpro_case", "jpgwpro_case", "wlddataset_case", "wldpro_case", "sdwdataset_case", "sdwpro_case", "bpwdataset_case", "bpwpro_case", "gfwdataset_case", "gfwpro_case", "pgwdataset_case", "pgwpro_case", "tfwdataset_case", "tfwpro_case", "stadataset_case", "stapro_case", "trldataset_case", "trlpro_case", "landataset_case", "lanpro_case", "gisdataset_case", "gispro_case", "digdataset_case", "digpro_case", "antdataset_case", "antpro_case", "smldataset_case", "gccdataset_case", "gccpro_case", "fftdataset_case", "fftpro_case", "cffdataset_case", "cffpro_case", "aoidataset_case", "aoipro_case", "rrddataset_case", "jpegdataset_case", "genericdataset_case", "siddataset_case", "bmpdataset_case", "gifdataset_case", "pngdataset_case", "tiffdataset_case", "tifftfwxfile_case", "rrdpro_case", "hfapro_case",
      "igepro_case", "hfadataset_case", "igedataset_case",
      "jpmpro_case", "jpmdataset_case", "igwdataset_case",
      "igwpro_case", "erdasimaginedataset_case",
    ]);
  });

  test("拒绝 .tifw 与 .txt，文案含 TIFF world file geospatial data，inspect code 收 .tfwx", async () => {
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.txt", MAIN))
      .toThrow(CodeGraphError);
    expect(() => parseFileSymbols("a.tifw", MAIN))
      .toThrow(REJECTION_TAIL);
    expect(() => parseFileSymbols("a.gd", MAIN))
      .toThrow(CodeGraphError);
    const dir = mkdtempSync(join(tmpdir(), "nyra-batch903-"));
    try {
      mkdirSync(join(dir, "geo"), { recursive: true });
      writeFileSync(join(dir, "geo", "city.tfwx"), MAIN);
      writeFileSync(join(dir, "geo", "single.tfwx"), SINGLE);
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
